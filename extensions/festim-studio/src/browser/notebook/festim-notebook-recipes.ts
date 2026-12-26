// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice,
//    this list of conditions and the following disclaimer in the documentation
//    and/or other materials provided with the distribution.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
// AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
// IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
// LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Reviewed FESTIM results-CSV analysis recipes and the explicit
 * `nuke.festim.analyzeRunInNotebook` command.
 *
 * The recipe previews a bounded workspace CSV, preserves the verified header
 * names without inventing units, and emits portable Markdown and Python cells
 * that read the file at a notebook-relative path. Nothing is executed,
 * installed, or sent to a solver, and no model script is rewritten.
 *
 * @module festim-studio/browser/notebook
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { URI } from '@theia/core/lib/common/uri';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import type {
    NukeAnalysisArtifact,
    NukeAnalysisArtifactSelection,
    NukeAnalysisRecipe,
    NukeAnalysisRecipeCell,
    NukeAnalysisRecipeContribution,
    NukeAnalysisRecipePreview,
    NukeAnalysisRecipePreviewRequest,
    NukeAnalysisRecipeRegistry
} from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';

/** Stable recipe id registered with Core's analysis recipe registry. */
export const FESTIM_OUTPUT_CSV_RECIPE_ID = 'festim.output-csv';
/** Stable recipe version written into previews and provenance. */
export const FESTIM_OUTPUT_CSV_RECIPE_VERSION = '1.0.0';
/** Stable artifact kind accepted by the recipe and emitted by the command. */
export const FESTIM_OUTPUT_CSV_ARTIFACT_KIND = 'festim.outputCsv';
/** Command id for the explicit Analyze Run CSV in Notebook action. */
export const FESTIM_ANALYZE_RUN_COMMAND_ID = 'nuke.festim.analyzeRunInNotebook';
/** Nuke Notebook's neutral insertion command; this extension never imports nuke-notebook. */
const NOTEBOOK_INSERT_ANALYSIS_COMMAND = 'nuke.notebook.insertAnalysis';

/** Maximum CSV bytes read for an analysis preview. */
export const FESTIM_CSV_PREVIEW_MAX_BYTES = 1024 * 1024;
/** Maximum data rows sampled to identify numeric columns. */
const NUMERIC_SAMPLE_ROWS = 64;
/** Maximum warning entries or characters in a generated preview. */
const MAX_WARNINGS = 8;
const MAX_WARNING_LENGTH = 240;

/** One parsed CSV preview summary. */
export interface FestimCsvPreviewSummary {
    readonly columns: readonly string[];
    readonly rowCount: number;
    readonly numericColumns: readonly string[];
    readonly delimiter: ',' | ';' | '\t';
    readonly warnings: readonly string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function boundWarning(text: string): string {
    const trimmed = text.trim();
    return trimmed.length > MAX_WARNING_LENGTH ? `${trimmed.slice(0, MAX_WARNING_LENGTH - 3)}...` : trimmed;
}

function normalizePathString(path: string): string {
    const replaced = path.replace(/\\/g, '/');
    const parts: string[] = [];
    for (const segment of replaced.split('/')) {
        if (!segment || segment === '.') {
            continue;
        }
        if (segment === '..') {
            parts.pop();
        } else {
            parts.push(segment);
        }
    }
    return `/${parts.join('/')}`;
}

function pathOfArtifact(artifact: NukeAnalysisArtifact): string | undefined {
    const raw = typeof artifact.uri === 'string' ? artifact.uri.trim() : '';
    if (!raw) {
        return undefined;
    }
    try {
        const parsed = new URI(raw);
        if (parsed.scheme === 'file') {
            return normalizePathString(parsed.path.toString());
        }
        if (parsed.scheme) {
            return undefined;
        }
    } catch {
        // fall through to absolute path handling
    }
    if (raw.startsWith('/') && !raw.startsWith('//')) {
        return normalizePathString(raw);
    }
    return undefined;
}

function basename(path: string): string {
    const normalized = normalizePathString(path);
    const index = normalized.lastIndexOf('/');
    return index >= 0 ? normalized.slice(index + 1) : normalized;
}

function isPathContained(target: string, root: string): boolean {
    const normalizedTarget = normalizePathString(target);
    const normalizedRoot = normalizePathString(root);
    if (normalizedRoot === '/') {
        return normalizedTarget.startsWith('/');
    }
    return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}/`);
}

/** Workspace-relative path for an artifact, or just its basename when outside the root. */
export function workspaceRelativeArtifactPath(artifactUri: string, workspaceRoot?: string): string {
    const artifactPath = pathOfArtifact({ uri: artifactUri, kind: FESTIM_OUTPUT_CSV_ARTIFACT_KIND });
    if (!artifactPath) {
        return artifactUri.split(/[\\/]/).pop() ?? 'artifact.csv';
    }
    if (!workspaceRoot) {
        return basename(artifactPath);
    }
    const normalizedRoot = normalizePathString(workspaceRoot);
    if (!isPathContained(artifactPath, normalizedRoot)) {
        return basename(artifactPath);
    }
    return normalizedRoot === '/' ? artifactPath.replace(/^\/+/, '') : artifactPath.slice(normalizedRoot.length).replace(/^\/+/, '');
}

function relativePathBetween(fromDirectory: string, target: string): string {
    const fromParts = normalizePathString(fromDirectory).split('/').filter(Boolean);
    const targetParts = normalizePathString(target).split('/').filter(Boolean);
    let common = 0;
    while (common < fromParts.length && common < targetParts.length && fromParts[common] === targetParts[common]) {
        common += 1;
    }
    const up = new Array(fromParts.length - common).fill('..');
    const down = targetParts.slice(common);
    const result = [...up, ...down].join('/');
    return result || '.';
}

/** Compute a portable notebook-relative path and warn when the notebook is unsaved. */
export function notebookRelativeArtifactPath(
    artifactUri: string,
    workspaceRoot?: string,
    notebookUri?: string
): { relativePath: string; warning?: string } {
    const artifactPath = pathOfArtifact({ uri: artifactUri, kind: FESTIM_OUTPUT_CSV_ARTIFACT_KIND });
    if (!artifactPath) {
        const fallback = artifactUri.split(/[\\/]/).pop() ?? 'artifact.csv';
        return {
            relativePath: fallback,
            warning: 'The artifact path could not be resolved; review the generated INPUT_PATH before running the cell.'
        };
    }
    if (notebookUri) {
        try {
            const notebook = new URI(notebookUri);
            if (notebook.scheme === 'file') {
                const notebookPath = normalizePathString(notebook.path.toString());
                const parent = notebookPath.slice(0, Math.max(0, notebookPath.lastIndexOf('/'))) || '/';
                const relative = relativePathBetween(parent, artifactPath);
                if (relative !== '.') {
                    return { relativePath: relative };
                }
            }
        } catch {
            // fall through to workspace-relative placeholder below
        }
    }
    const workspaceRelative = workspaceRelativeArtifactPath(artifactUri, workspaceRoot);
    return {
        relativePath: workspaceRelative,
        warning:
            'The target notebook is unsaved. The generated cell uses the path relative to the workspace root as a placeholder; save the notebook and adjust CSV_PATH if the notebook lives in another folder.'
    };
}

/** Derive a stable revision token from a Theia file stat. */
export function festimArtifactRevision(stat: unknown): string | undefined {
    if (!isPlainObject(stat)) {
        return undefined;
    }
    const size = stat.size;
    const mtime = stat.mtime;
    const etag = stat.etag;
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
        return undefined;
    }
    const safeMtime = typeof mtime === 'number' && Number.isFinite(mtime) && mtime >= 0 ? Math.trunc(mtime) : 0;
    return `${Math.trunc(size)}:${safeMtime}:${typeof etag === 'string' ? etag : ''}`;
}

function pythonString(value: string): string {
    return JSON.stringify(value)
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

function detectDelimiter(firstLine: string): ',' | ';' | '\t' {
    let inQuotes = false;
    const counts: Record<',' | ';' | '\t', number> = { ',': 0, ';': 0, '\t': 0 };
    for (const character of firstLine) {
        if (character === '"') {
            inQuotes = !inQuotes;
        } else if (!inQuotes && (character === ',' || character === ';' || character === '\t')) {
            counts[character] += 1;
        }
    }
    if (counts['\t'] > counts[','] && counts['\t'] > counts[';']) {
        return '\t';
    }
    if (counts[';'] > counts[',']) {
        return ';';
    }
    return ',';
}

function parseCsvRows(text: string, delimiter: ',' | ';' | '\t'): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let inQuotes = false;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (inQuotes) {
            if (character === '"') {
                if (text[index + 1] === '"') {
                    field += '"';
                    index += 1;
                } else {
                    inQuotes = false;
                }
            } else {
                field += character;
            }
            continue;
        }
        if (character === '"' && field.length === 0) {
            inQuotes = true;
        } else if (character === delimiter) {
            row.push(field);
            field = '';
        } else if (character === '\n' || character === '\r') {
            if (character === '\r' && text[index + 1] === '\n') {
                index += 1;
            }
            row.push(field);
            rows.push(row);
            row = [];
            field = '';
        } else {
            field += character;
        }
    }
    if (field.length > 0 || row.length > 0) {
        row.push(field);
        rows.push(row);
    }
    return rows.filter((entry) => entry.some((cell) => cell.trim().length > 0));
}

function parseFiniteNumber(raw: string): number | undefined {
    const trimmed = raw.trim();
    if (!trimmed) {
        return undefined;
    }
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
        return undefined;
    }
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : undefined;
}

/** Parse a bounded CSV summary without guessing units or changing values. */
export function summarizeFestimCsv(text: string): FestimCsvPreviewSummary {
    const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length === 0) {
        throw new Error('The selected CSV file is empty.');
    }
    const delimiter = detectDelimiter(lines[0]);
    const rows = parseCsvRows(text, delimiter);
    if (rows.length === 0) {
        throw new Error('The selected CSV file has no readable rows.');
    }
    const header = rows[0].map((cell, index) => {
        const withoutBom = index === 0 ? cell.replace(/^\ufeff/, '') : cell;
        return withoutBom.trim();
    });
    if (header.length === 0 || header.every((name) => name.length === 0)) {
        throw new Error('The selected CSV file has no header columns.');
    }
    const warnings: string[] = [];
    if (header.some((name) => name.length === 0)) {
        warnings.push('The CSV header has an empty column name; the reader prints indices so the column stays identifiable.');
    }
    const duplicateNames = header.filter((name, index) => name.length > 0 && header.indexOf(name) !== index);
    if (duplicateNames.length > 0) {
        warnings.push('The CSV header repeats column names; use column positions in downstream code instead of names.');
    }
    const dataRows = rows.slice(1);
    const raggedRows = dataRows.findIndex((row) => row.length !== header.length);
    if (raggedRows >= 0) {
        warnings.push(`CSV data row ${raggedRows + 1} has ${dataRows[raggedRows].length} field(s); the header has ${header.length}.`);
    }
    const sample = dataRows.slice(0, NUMERIC_SAMPLE_ROWS);
    const numericColumns: string[] = [];
    for (let column = 0; column < header.length; column += 1) {
        const name = header[column] || `column_${column + 1}`;
        let sawValue = false;
        let allFinite = true;
        for (const row of sample) {
            const cell = row[column]?.trim() ?? '';
            if (!cell) {
                continue;
            }
            sawValue = true;
            if (parseFiniteNumber(cell) === undefined) {
                allFinite = false;
                break;
            }
        }
        if (sawValue && allFinite) {
            numericColumns.push(name);
        }
    }
    if (numericColumns.length < 2) {
        warnings.push('Fewer than two numeric columns were identified in the sampled rows; the optional plot cell was omitted.');
    }
    return {
        columns: header,
        rowCount: dataRows.length,
        numericColumns,
        delimiter,
        warnings: warnings.map(boundWarning).slice(0, MAX_WARNINGS)
    };
}

function collectNumericColumnIndices(columns: readonly string[], numericColumns: readonly string[]): number[] {
    const indices: number[] = [];
    for (const name of numericColumns) {
        const index = columns.indexOf(name);
        if (index >= 0 && !indices.includes(index)) {
            indices.push(index);
        }
    }
    return indices;
}

function formatOriginMarkdown(
    relativePath: string,
    summary: FestimCsvPreviewSummary,
    artifact: NukeAnalysisArtifact,
    unsaved: boolean
): string {
    const lines: string[] = [];
    lines.push('# FESTIM Results CSV Analysis');
    lines.push('');
    lines.push(`- **Artifact:** \`${relativePath}\` (selected workspace CSV)`);
    lines.push(`- **Display name:** ${artifact.displayName ?? basename(relativePath)}`);
    lines.push(`- **Kind:** FESTIM result CSV; previewed from a bounded read of the selected file.`);
    lines.push(
        `- **Static vs rerunnable:** The column summary below describes the file snapshot at preview time. The code cells can be re-run later against the current file at the same relative path; nothing runs automatically and FESTIM is not started.`
    );
    lines.push('');
    lines.push('## Preview summary');
    lines.push('');
    lines.push(`- Columns (${summary.columns.length}): ${summary.columns.map((name) => `\`${name || '(empty)'}\``).join(', ')}`);
    lines.push(`- Data rows observed in the bounded read: ${summary.rowCount}`);
    lines.push(
        `- Numeric columns identified from the sampled values: ${
            summary.numericColumns.length > 0 ? summary.numericColumns.map((name) => `\`${name}\``).join(', ') : 'none'
        }`
    );
    lines.push('- Units: no units are recorded in the CSV header or artifact metadata, so none are inferred or applied.');
    lines.push('- Normalization: values are read as stored; no scaling, unit conversion, or normalization is applied.');
    lines.push('- Missing or non-numeric cells are skipped by the optional plot and counted when the cell runs.');
    if (summary.delimiter !== ',') {
        lines.push(`- Delimiter detected in the header: ${summary.delimiter === '\t' ? 'tab' : summary.delimiter}`);
    }
    if (summary.warnings.length > 0) {
        lines.push('');
        lines.push('## Preview warnings');
        lines.push('');
        for (const warning of summary.warnings) {
            lines.push(`- ${warning}`);
        }
    }
    if (unsaved) {
        lines.push('');
        lines.push('> The notebook was unsaved at preview time; verify `CSV_PATH` after choosing a save location.');
    }
    return lines.join('\n');
}

function buildInputCheckCell(relativePath: string): string {
    return [
        '# Input and dependency check. This cell only inspects the workspace file.',
        'from pathlib import Path',
        'import sys',
        '',
        `CSV_PATH = Path(${pythonString(relativePath)})`,
        'if not CSV_PATH.is_file():',
        '    raise FileNotFoundError(f"CSV artifact not found: {CSV_PATH}")',
        'print(f"Python: {sys.version.split()[0]}")',
        'print(f"CSV artifact: {CSV_PATH}")',
        ''
    ].join('\n');
}

function buildReaderCell(): string {
    return [
        '# Editable standard-library CSV reader (no solver is run; the file is opened read-only).',
        '# No units or normalization are assumed; values are printed exactly as stored.',
        'import csv',
        'from pathlib import Path',
        '',
        'CSV_PATH = Path({input_path})',
        'with CSV_PATH.open("r", encoding="utf-8-sig", newline="") as handle:',
        '    rows = [row for row in csv.reader(handle) if any(cell.strip() for cell in row)]',
        'if not rows:',
        '    raise ValueError("CSV file is empty.")',
        'header = [cell.strip() for cell in rows[0]]',
        'data_rows = rows[1:]',
        'print("Columns:", header)',
        'print("Data rows:", len(data_rows))',
        'if data_rows:',
        '    print("First sample:")',
        '    for index, value in enumerate(data_rows[0]):',
        '        label = header[index] if index < len(header) else f"column_{index + 1}"',
        '        print(f"  {label}: {value}")',
        '    print("Last sample:")',
        '    for index, value in enumerate(data_rows[-1]):',
        '        label = header[index] if index < len(header) else f"column_{index + 1}"',
        '        print(f"  {label}: {value}")',
        '    widths = sorted({len(row) for row in data_rows})',
        '    if widths != [len(header)]:',
        '        print("Warning: row width(s) differ from header width:", widths, "vs", len(header))',
        ''
    ].join('\n');
}

function buildPlotCell(columns: readonly string[], numericIndices: readonly number[]): string {
    const xIndex = numericIndices[0];
    const yIndex = numericIndices[1];
    const xLabel = columns[xIndex] || `column_${xIndex + 1}`;
    const yLabel = columns[yIndex] || `column_${yIndex + 1}`;
    return [
        '# Optional plot cell. Requires matplotlib in the selected notebook environment.',
        '# Install matplotlib explicitly if it is missing; nothing is installed automatically.',
        'import csv',
        'from pathlib import Path',
        'try:',
        '    import matplotlib.pyplot as plt',
        'except ImportError:',
        '    plt = None',
        '    print("matplotlib is not installed; skipping the optional plot.")',
        '',
        'if plt is not None:',
        '    CSV_PATH = Path({input_path})',
        '    with CSV_PATH.open("r", encoding="utf-8-sig", newline="") as handle:',
        '        rows = [row for row in csv.reader(handle) if any(cell.strip() for cell in row)]',
        '    if not rows:',
        '        raise ValueError("CSV file is empty.")',
        '    header = [cell.strip() for cell in rows[0]]',
        `    x_index = ${xIndex}`,
        `    y_index = ${yIndex}`,
        `    x_label = ${pythonString(xLabel)}`,
        `    y_label = ${pythonString(yLabel)}`,
        '    x_values = []',
        '    y_values = []',
        '    skipped = 0',
        '    for row in rows[1:]:',
        '        try:',
        '            x_values.append(float(row[x_index]))',
        '            y_values.append(float(row[y_index]))',
        '        except (ValueError, IndexError):',
        '            skipped += 1',
        '    if not x_values:',
        '        print("No numeric samples were available for the optional plot.")',
        '    else:',
        '        figure, axis = plt.subplots()',
        '        axis.plot(x_values, y_values, marker=".")',
        '        axis.set_xlabel(x_label)',
        '        axis.set_ylabel(y_label)',
        '        axis.set_title(f"{y_label} vs {x_label}")',
        '        print(f"Plotted {len(x_values)} sample(s); skipped {skipped} unparseable row(s).")',
        '        plt.show()',
        ''
    ].join('\n');
}

function buildProvenance(
    artifact: NukeAnalysisArtifact,
    relativePath: string,
    summary: FestimCsvPreviewSummary,
    dependencies: readonly string[],
    revision?: string,
    fingerprint?: string
): Record<string, unknown> {
    return {
        nukeNotebook: {
            schemaVersion: 1,
            recipeId: FESTIM_OUTPUT_CSV_RECIPE_ID,
            recipeVersion: FESTIM_OUTPUT_CSV_RECIPE_VERSION,
            artifact: {
                relativePath,
                kind: FESTIM_OUTPUT_CSV_ARTIFACT_KIND,
                displayName: artifact.displayName ?? basename(relativePath),
                ...(revision ? { revision } : {}),
                ...(fingerprint ? { fingerprint } : {}),
                ...(artifact.size !== undefined ? { size: artifact.size } : {})
            },
            columns: [...summary.columns],
            numericColumns: [...summary.numericColumns],
            packages: [...dependencies],
            capturedAt: new Date().toISOString()
        }
    };
}

interface StatLike {
    readonly isFile?: boolean;
    readonly isDirectory?: boolean;
    readonly isSymbolicLink?: boolean;
    readonly size?: number;
    readonly mtime?: number;
    readonly etag?: string;
}

async function readBoundedCsv(
    fileService: FileService | undefined,
    artifact: NukeAnalysisArtifact
): Promise<{ text: string; stat: StatLike; uri: URI }> {
    const path = pathOfArtifact(artifact);
    if (!path) {
        throw new Error('The selected artifact must be an absolute workspace CSV path.');
    }
    if (!path.toLowerCase().endsWith('.csv')) {
        throw new Error('FESTIM analysis recipes accept .csv result artifacts only.');
    }
    if (!fileService) {
        throw new Error('Workspace file access is unavailable for this analysis preview.');
    }
    const uri = URI.fromFilePath(path);
    let stat: StatLike;
    try {
        stat = (await fileService.resolve(uri, { resolveMetadata: true })) as unknown as StatLike;
    } catch {
        throw new Error('The selected CSV artifact could not be found in the workspace.');
    }
    if (!stat || typeof stat !== 'object') {
        throw new Error('The selected CSV artifact could not be found in the workspace.');
    }
    if (stat.isSymbolicLink === true) {
        throw new Error('Symbolic links are not accepted as analysis artifacts.');
    }
    if (stat.isDirectory === true || stat.isFile === false) {
        throw new Error('The selected CSV artifact is not a regular file.');
    }
    if (typeof stat.size === 'number' && stat.size > FESTIM_CSV_PREVIEW_MAX_BYTES) {
        throw new Error(`The selected CSV is larger than the ${FESTIM_CSV_PREVIEW_MAX_BYTES} byte preview limit.`);
    }
    let text: string;
    try {
        const content = await fileService.readFile(uri);
        text = content.value.toString();
    } catch {
        throw new Error('The selected CSV artifact could not be read.');
    }
    if (text.length > FESTIM_CSV_PREVIEW_MAX_BYTES) {
        throw new Error(`The selected CSV is larger than the ${FESTIM_CSV_PREVIEW_MAX_BYTES} byte preview limit.`);
    }
    if (text.trim().length === 0) {
        throw new Error('The selected CSV file is empty.');
    }
    return { text, stat, uri };
}

/** Validate an explicitly selected local CSV and build its analysis artifact descriptor. */
export async function buildFestimCsvArtifact(selectedUri: URI, fileService: FileService | undefined): Promise<NukeAnalysisArtifact> {
    if (selectedUri.scheme !== 'file') {
        throw new Error('Choose a workspace CSV file for FESTIM analysis.');
    }
    const path = normalizePathString(selectedUri.path.toString());
    if (!path.toLowerCase().endsWith('.csv')) {
        throw new Error('FESTIM analysis accepts .csv result artifacts only.');
    }
    if (!fileService) {
        throw new Error('Workspace file access is unavailable for this analysis preview.');
    }
    let stat: StatLike;
    try {
        stat = (await fileService.resolve(selectedUri, { resolveMetadata: true })) as unknown as StatLike;
    } catch {
        throw new Error('The selected CSV file could not be found in the workspace.');
    }
    if (!stat || typeof stat !== 'object') {
        throw new Error('The selected CSV file could not be found in the workspace.');
    }
    if (stat.isSymbolicLink === true || stat.isDirectory === true || stat.isFile === false) {
        throw new Error('The selected CSV must be a regular workspace file.');
    }
    if (typeof stat.size === 'number' && stat.size > FESTIM_CSV_PREVIEW_MAX_BYTES) {
        throw new Error(`The selected CSV is larger than the ${FESTIM_CSV_PREVIEW_MAX_BYTES} byte analysis preview limit.`);
    }
    const revision = festimArtifactRevision(stat);
    return {
        uri: selectedUri.normalizePath().toString(),
        kind: FESTIM_OUTPUT_CSV_ARTIFACT_KIND,
        displayName: selectedUri.path.base,
        ...(typeof stat.size === 'number' && Number.isFinite(stat.size) && stat.size >= 0 ? { size: stat.size } : {}),
        ...(revision ? { revision } : {})
    };
}

/** Reviewed recipe contribution for FESTIM result CSVs. */
@injectable()
export class FestimNotebookRecipeContribution implements NukeAnalysisRecipeContribution {
    @inject(FileService)
    @optional()
    protected readonly fileService?: FileService;

    registerAnalysisRecipes(registry: NukeAnalysisRecipeRegistry): void {
        registry.register(this.createRecipe());
    }

    protected createRecipe(): NukeAnalysisRecipe {
        return {
            id: FESTIM_OUTPUT_CSV_RECIPE_ID,
            version: FESTIM_OUTPUT_CSV_RECIPE_VERSION,
            label: 'FESTIM Results CSV',
            ownerExtension: 'festim-studio',
            canHandle: (artifact) => artifact.kind === FESTIM_OUTPUT_CSV_ARTIFACT_KIND,
            preview: (request) => this.preview(request),
            resolveArtifact: (selection) => this.resolveArtifact(selection),
            revalidate: (artifact, preview) => this.revalidate(artifact, preview)
        };
    }

    protected async resolveArtifact(selection: NukeAnalysisArtifactSelection): Promise<NukeAnalysisArtifact> {
        const rawUri = typeof selection?.uri === 'string' ? selection.uri.trim() : '';
        if (!rawUri) {
            throw new Error('Choose a workspace CSV file for FESTIM analysis.');
        }
        let selectedUri: URI;
        try {
            selectedUri = new URI(rawUri);
        } catch {
            throw new Error('Choose a workspace CSV file for FESTIM analysis.');
        }
        if (selectedUri.scheme !== 'file') {
            throw new Error('Choose a workspace CSV file for FESTIM analysis.');
        }
        return buildFestimCsvArtifact(selectedUri, this.fileService);
    }

    async preview(request: NukeAnalysisRecipePreviewRequest): Promise<NukeAnalysisRecipePreview> {
        const artifact = request.artifact;
        if (artifact.kind !== FESTIM_OUTPUT_CSV_ARTIFACT_KIND) {
            throw new Error('This recipe supports FESTIM results CSV artifacts only.');
        }
        const { text, stat } = await readBoundedCsv(this.fileService, artifact);
        const summary = summarizeFestimCsv(text);
        const pathInfo = notebookRelativeArtifactPath(artifact.uri, request.workspaceRoot, request.notebookUri);
        const notebookUnsaved = pathInfo.warning !== undefined && pathInfo.warning.includes('unsaved');
        const warnings: string[] = [];
        if (pathInfo.warning) {
            warnings.push(pathInfo.warning);
        }
        warnings.push(...summary.warnings);
        const numericIndices = collectNumericColumnIndices(summary.columns, summary.numericColumns);
        const plotCell = numericIndices.length >= 2;
        const dependencies = plotCell ? ['matplotlib'] : [];
        const observedRevision = festimArtifactRevision(stat);
        const revision = artifact.revision ?? observedRevision;
        const cells: NukeAnalysisRecipeCell[] = [
            {
                kind: 'markdown',
                source: formatOriginMarkdown(
                    pathInfo.relativePath,
                    summary,
                    { ...artifact, displayName: artifact.displayName ?? basename(pathInfo.relativePath) },
                    notebookUnsaved
                )
            },
            { kind: 'code', source: buildInputCheckCell(pathInfo.relativePath) },
            { kind: 'code', source: buildReaderCell().replace('{input_path}', pythonString(pathInfo.relativePath)) }
        ];
        if (plotCell) {
            cells.push({
                kind: 'code',
                source: buildPlotCell(summary.columns, numericIndices).replace('{input_path}', pythonString(pathInfo.relativePath))
            });
        }
        const provenance = buildProvenance(artifact, pathInfo.relativePath, summary, dependencies, revision, observedRevision);
        return {
            recipeId: FESTIM_OUTPUT_CSV_RECIPE_ID,
            recipeVersion: FESTIM_OUTPUT_CSV_RECIPE_VERSION,
            title: `FESTIM results CSV: ${artifact.displayName ?? basename(pathInfo.relativePath)}`,
            origin: `FESTIM run CSV · ${pathInfo.relativePath} · ${summary.columns.length} column(s), ${summary.rowCount} data row(s) in preview`,
            artifact: { ...artifact, ...(artifact.displayName ? {} : { displayName: basename(pathInfo.relativePath) }) },
            dependencies,
            cells,
            provenance,
            warnings: [...new Set(warnings)].slice(0, MAX_WARNINGS)
        };
    }

    protected async revalidate(artifact: NukeAnalysisArtifact, preview: NukeAnalysisRecipePreview): Promise<boolean> {
        const path = pathOfArtifact(artifact);
        if (!path || !this.fileService) {
            return false;
        }
        let stat: StatLike;
        try {
            stat = (await this.fileService.resolve(URI.fromFilePath(path), { resolveMetadata: true })) as unknown as StatLike;
        } catch {
            return false;
        }
        if (!stat || stat.isSymbolicLink === true || stat.isDirectory === true || stat.isFile === false) {
            return false;
        }
        const currentRevision = festimArtifactRevision(stat);
        if (!currentRevision) {
            return false;
        }
        const expected = previewFingerprint(preview) ?? artifact.revision ?? previewRevision(preview);
        return expected === undefined || expected === currentRevision;
    }
}

function previewRevision(preview: NukeAnalysisRecipePreview): string | undefined {
    const provenance = preview.provenance;
    if (!isPlainObject(provenance) || !isPlainObject(provenance.nukeNotebook)) {
        return undefined;
    }
    const artifact = provenance.nukeNotebook.artifact;
    if (!isPlainObject(artifact) || typeof artifact.revision !== 'string') {
        return undefined;
    }
    return artifact.revision;
}

function previewFingerprint(preview: NukeAnalysisRecipePreview): string | undefined {
    const provenance = preview.provenance;
    if (!isPlainObject(provenance) || !isPlainObject(provenance.nukeNotebook)) {
        return undefined;
    }
    const artifact = provenance.nukeNotebook.artifact;
    if (!isPlainObject(artifact) || typeof artifact.fingerprint !== 'string') {
        return undefined;
    }
    return artifact.fingerprint;
}

/** Command contribution for `nuke.festim.analyzeRunInNotebook`. */
export const FESTIM_ANALYZE_RUN_COMMAND: Command = {
    id: FESTIM_ANALYZE_RUN_COMMAND_ID,
    label: 'FESTIM: Analyze Run CSV in Notebook',
    category: 'FESTIM'
};

export interface FestimNotebookCommandOutcome {
    readonly ok: boolean;
    readonly status: 'inserted' | 'cancelled' | 'unavailable' | 'error';
    readonly message?: string;
}

@injectable()
export class FestimNotebookCommandContribution implements CommandContribution {
    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(FESTIM_ANALYZE_RUN_COMMAND, {
            execute: () => this.analyzeRunInNotebook()
        });
    }

    async analyzeRunInNotebook(): Promise<FestimNotebookCommandOutcome> {
        if (!this.commands.getCommand(NOTEBOOK_INSERT_ANALYSIS_COMMAND)) {
            const message = 'Nuke Notebook is not installed or enabled; the FESTIM analysis was not inserted.';
            await this.messageService.info(message);
            return { ok: false, status: 'unavailable', message };
        }
        let selected: URI | undefined;
        try {
            const picked = await this.fileDialogService.showOpenDialog({
                title: 'Select FESTIM Run CSV',
                openLabel: 'Analyze in Notebook',
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: {
                    'CSV Files': ['csv'],
                    'All Files': ['*']
                }
            });
            selected = Array.isArray(picked) ? picked[0] : picked;
        } catch {
            return this.fail('The FESTIM CSV selection dialog could not be opened.');
        }
        if (!selected) {
            return { ok: false, status: 'cancelled', message: 'FESTIM CSV selection cancelled; nothing was inserted.' };
        }
        const selectedUri = selected instanceof URI ? selected : new URI(String(selected));
        if (selectedUri.scheme !== 'file') {
            return this.fail('Choose a workspace CSV file for FESTIM analysis.');
        }
        const path = normalizePathString(selectedUri.path.toString());
        if (!path.toLowerCase().endsWith('.csv')) {
            return this.fail('FESTIM analysis accepts .csv result artifacts only.');
        }
        const roots = this.workspaceRoots();
        const containingRoot = roots.filter((root) => isPathContained(path, root)).sort((left, right) => right.length - left.length)[0];
        if (!containingRoot) {
            return this.fail('Choose a CSV file inside the open workspace so notebook insertion can verify it.');
        }
        let artifact: NukeAnalysisArtifact;
        try {
            artifact = await buildFestimCsvArtifact(selectedUri, this.fileService);
        } catch (error) {
            return this.fail(error instanceof Error ? error.message : 'The selected CSV could not be analyzed.');
        }
        try {
            await this.commands.executeCommand(NOTEBOOK_INSERT_ANALYSIS_COMMAND, {
                recipeId: FESTIM_OUTPUT_CSV_RECIPE_ID,
                artifact
            });
            return { ok: true, status: 'inserted' };
        } catch {
            return this.fail('The notebook analysis command could not be invoked.');
        }
    }

    protected workspaceRoots(): string[] {
        try {
            return this.workspaceService
                .tryGetRoots()
                .map((root) => root.resource.path.toString())
                .filter((root) => root.length > 0)
                .map(normalizePathString);
        } catch {
            return [];
        }
    }

    protected async fail(message: string): Promise<FestimNotebookCommandOutcome> {
        const bounded = message.length > 240 ? `${message.slice(0, 237)}...` : message;
        await this.messageService.warn(bounded);
        return { ok: false, status: 'error', message: bounded };
    }
}
