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
 * Reviewed CAD model-report analysis recipes and the explicit
 * `nuke.cad.analyzeInNotebook` command.
 *
 * The recipe reads a bounded saved `.nuke-cad` JSON document and reports its
 * actual name, units, parameters, bodies, and feature inventory (plus derived
 * solid properties only when the clean active CAD document matches the saved
 * file). The generated Python cell reads an explicitly exported
 * dimensions/properties table when present and otherwise leaves an editable
 * placeholder with a clear warning. No CAD script runs, no model rebuild is
 * triggered, and no document is saved or modified.
 *
 * @module nuke-cad/browser/notebook
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickPickItem, QuickPickService } from '@theia/core/lib/common/quick-pick-service';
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
import { migrateNukeCadDocument, validateNukeCadDocument } from '../../common/cad-document';
import type { NukeCadDocument } from '../../common/cad-document';
import { CadDocumentStore } from '../document/cad-document-store';
import { NukeCadStateManager } from '../state/nuke-cad-state-manager';

/** Stable recipe id registered with Core's analysis recipe registry. */
export const NUKE_CAD_DOCUMENT_RECIPE_ID = 'nuke-cad.document';
/** Stable recipe version written into previews and provenance. */
export const NUKE_CAD_DOCUMENT_RECIPE_VERSION = '1.0.0';
/** Stable artifact kind accepted by the recipe and emitted by the command. */
export const NUKE_CAD_DOCUMENT_ARTIFACT_KIND = 'nuke-cad.document';
/** Alternate artifact kind accepted for neutral callers. */
export const NUKE_CAD_DOCUMENT_ALTERNATE_KIND = 'cad.document';
/** Command id for the explicit Analyze CAD Model in Notebook action. */
export const NUKE_CAD_ANALYZE_IN_NOTEBOOK_COMMAND_ID = 'nuke.cad.analyzeInNotebook';
/** Nuke Notebook's neutral insertion command; nuke-cad never imports nuke-notebook. */
const NOTEBOOK_INSERT_ANALYSIS_COMMAND = 'nuke.notebook.insertAnalysis';

/** Maximum `.nuke-cad` bytes read for an analysis preview. */
export const NUKE_CAD_PREVIEW_MAX_BYTES = 4 * 1024 * 1024;
/** Maximum sibling dimensions/properties table bytes read for preview metadata. */
const NUKE_CAD_TABLE_PREVIEW_MAX_BYTES = 1024 * 1024;
const MAX_WARNINGS = 8;
const MAX_WARNING_LENGTH = 240;
const MAX_LISTED_PARAMETERS = 200;
const MAX_LISTED_BODIES = 100;
const MAX_LISTED_SOLIDS = 50;
const CAD_SELECTION_SCHEME_MESSAGE = 'Choose a saved .nuke-cad workspace document for analysis.';
const CAD_DIRTY_ACTIVE_DOCUMENT_MESSAGE =
    'The active CAD document has unsaved changes. Save it explicitly first so the notebook report reads the saved file snapshot instead of stale contents; nothing was saved or inserted.';

interface ValueQuickPickItem<T> extends QuickPickItem {
    readonly value: T;
}

interface StatLike {
    readonly isFile?: boolean;
    readonly isDirectory?: boolean;
    readonly isSymbolicLink?: boolean;
    readonly size?: number;
    readonly mtime?: number;
    readonly etag?: string;
}

export interface CadTableSummary {
    readonly relativePath: string;
    readonly format: 'csv' | 'json';
    readonly columns: readonly string[];
    readonly rowCount: number;
    readonly keys: readonly string[];
}

interface CadPreviewModel {
    readonly document?: NukeCadDocument;
    readonly originalVersion?: number;
    readonly migratedFrom?: number;
    readonly validationIssues: readonly string[];
    readonly table?: CadTableSummary;
    readonly revision?: string;
    readonly fingerprint?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function boundWarning(text: string): string {
    const trimmed = text.trim();
    return trimmed.length > MAX_WARNING_LENGTH ? `${trimmed.slice(0, MAX_WARNING_LENGTH - 3)}...` : trimmed;
}

function boundFailureMessage(message: string): string {
    return message.length > 240 ? `${message.slice(0, 237)}...` : message;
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

function pathOfArtifactUri(uri: string): string | undefined {
    const raw = typeof uri === 'string' ? uri.trim() : '';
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

function dirname(path: string): string {
    const normalized = normalizePathString(path);
    const index = normalized.lastIndexOf('/');
    return index > 0 ? normalized.slice(0, index) : '/';
}

function stem(path: string): string {
    const name = basename(path);
    const lower = name.toLowerCase();
    return lower.endsWith('.nuke-cad') ? name.slice(0, -'.nuke-cad'.length) : name.replace(/\.[^.]+$/, '');
}

function isPathContained(target: string, root: string): boolean {
    const normalizedTarget = normalizePathString(target);
    const normalizedRoot = normalizePathString(root);
    if (normalizedRoot === '/') {
        return normalizedTarget.startsWith('/');
    }
    return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}/`);
}

function isNukeCadDocumentPath(path: string): boolean {
    return path.toLowerCase().endsWith('.nuke-cad');
}

/** Workspace-relative path for an artifact, or its basename when outside the root. */
export function workspaceRelativeArtifactPath(artifactUri: string, workspaceRoot?: string): string {
    const artifactPath = pathOfArtifactUri(artifactUri);
    if (!artifactPath) {
        return artifactUri.split(/[\\/]/).pop() ?? 'model.nuke-cad';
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
    return [...up, ...targetParts.slice(common)].join('/') || '.';
}

/** Compute a portable notebook-relative path and warn when the notebook is unsaved. */
export function notebookRelativeArtifactPath(
    artifactUri: string,
    workspaceRoot?: string,
    notebookUri?: string
): { relativePath: string; warning?: string } {
    const artifactPath = pathOfArtifactUri(artifactUri);
    if (!artifactPath) {
        return {
            relativePath: workspaceRelativeArtifactPath(artifactUri, workspaceRoot),
            warning: 'The artifact path could not be resolved; review the generated TABLE_PATH before running the cell.'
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
    return {
        relativePath: workspaceRelativeArtifactPath(artifactUri, workspaceRoot),
        warning:
            'The target notebook is unsaved. Paths in the generated cells are relative to the workspace root as a placeholder; save the notebook and adjust them if the notebook lives in another folder.'
    };
}

/** Derive a stable revision token from a Theia file stat. */
export function cadArtifactRevision(stat: unknown): string | undefined {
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

async function buildNukeCadDocumentArtifact(selectedUri: URI, fileService: FileService | undefined): Promise<NukeAnalysisArtifact> {
    if (selectedUri.scheme !== 'file') {
        throw new Error(CAD_SELECTION_SCHEME_MESSAGE);
    }
    const normalizedUri = selectedUri.normalizePath();
    const selectedPath = normalizePathString(normalizedUri.path.toString());
    if (!isNukeCadDocumentPath(selectedPath)) {
        throw new Error('CAD model analysis accepts saved .nuke-cad documents only; model scripts are not run or analyzed.');
    }
    if (!fileService) {
        throw new Error('Workspace file access is unavailable; the selected .nuke-cad document cannot be resolved.');
    }
    let stat: StatLike;
    try {
        stat = (await fileService.resolve(normalizedUri, { resolveMetadata: true })) as unknown as StatLike;
    } catch {
        throw new Error('The selected .nuke-cad document could not be found in the workspace.');
    }
    if (!stat || stat.isSymbolicLink === true || stat.isDirectory === true || stat.isFile === false) {
        throw new Error('The selected .nuke-cad document must be a regular workspace file.');
    }
    if (typeof stat.size === 'number' && stat.size > NUKE_CAD_PREVIEW_MAX_BYTES) {
        throw new Error(`The selected .nuke-cad document is larger than the ${NUKE_CAD_PREVIEW_MAX_BYTES} byte preview limit.`);
    }
    const revision = cadArtifactRevision(stat);
    return {
        uri: normalizedUri.toString(),
        kind: NUKE_CAD_DOCUMENT_ARTIFACT_KIND,
        displayName: normalizedUri.path.base,
        ...(typeof stat.size === 'number' && Number.isFinite(stat.size) ? { size: stat.size } : {}),
        ...(revision ? { revision } : {})
    };
}

function pythonString(value: string): string {
    return JSON.stringify(value)
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

function parseCsvHeaderAndRowCount(text: string): { columns: string[]; rowCount: number } {
    const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length === 0) {
        return { columns: [], rowCount: 0 };
    }
    const firstLine = lines[0];
    const delimiter = firstLine.includes(',') ? ',' : firstLine.includes(';') ? ';' : '\t';
    const split = (line: string): string[] => line.split(delimiter).map((cell) => cell.trim().replace(/^"|"$/g, ''));
    const columns = split(firstLine).map((cell, index) => (index === 0 ? cell.replace(/^\ufeff/, '') : cell));
    return { columns, rowCount: Math.max(0, lines.length - 1) };
}

function parseTableSummary(path: string, relativePath: string, text: string): CadTableSummary {
    const lower = path.toLowerCase();
    if (lower.endsWith('.csv')) {
        const { columns, rowCount } = parseCsvHeaderAndRowCount(text);
        return { relativePath, format: 'csv', columns, rowCount, keys: [] };
    }
    if (lower.endsWith('.json')) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            throw new Error('The sibling dimensions/properties JSON table is not valid JSON.');
        }
        if (Array.isArray(parsed)) {
            const first = parsed.find((entry) => isPlainObject(entry));
            const keys = first && isPlainObject(first) ? Object.keys(first) : [];
            return { relativePath, format: 'json', columns: keys, rowCount: parsed.length, keys };
        }
        if (isPlainObject(parsed)) {
            const keys = Object.keys(parsed);
            const rows = Object.values(parsed).filter((entry) => Array.isArray(entry) || isPlainObject(entry));
            const firstRow = rows.find((entry) => isPlainObject(entry));
            const columns = firstRow && isPlainObject(firstRow) ? Object.keys(firstRow) : [];
            return { relativePath, format: 'json', columns, rowCount: rows.length, keys };
        }
        return { relativePath, format: 'json', columns: [], rowCount: 0, keys: [] };
    }
    return { relativePath, format: 'csv', columns: [], rowCount: 0, keys: [] };
}

function markdownCode(text: string): string {
    return `\`${text.replace(/`/g, "'")}\``;
}

function formatNumber(value: number): string {
    return Number.isFinite(value) ? String(value) : 'not finite';
}

function buildDocumentReport(
    model: CadPreviewModel,
    relativePath: string,
    artifact: NukeAnalysisArtifact,
    propertiesLines: readonly string[],
    tableRelativePath: string,
    tableFound: boolean,
    unsavedNotebook: boolean
): string {
    const lines: string[] = [];
    lines.push('# CAD Model Report');
    lines.push('');
    lines.push(`- **Artifact:** ${markdownCode(relativePath)} (selected .nuke-cad document)`);
    lines.push(`- **Display name:** ${artifact.displayName ?? basename(relativePath)}`);
    lines.push(
        '- **Origin:** saved .nuke-cad JSON snapshot read at preview time. This notebook does not execute CAD scripts, rebuild the model, or modify the document.'
    );
    lines.push(
        '- **Static vs rerunnable:** The report below is a static snapshot of the saved document. The code cells can be re-run to read an exported dimensions/properties table, but they never rebuild geometry or write to the CAD document.'
    );
    if (model.revision) {
        lines.push(`- **Saved snapshot revision:** ${markdownCode(model.revision)} (file fingerprint observed at preview time)`);
    }
    lines.push('');
    const doc = model.document;
    if (!doc) {
        lines.push('## Document');
        lines.push('');
        lines.push(
            'The preview could not read the saved document JSON. The generated table cell still works after you provide an exported dimensions/properties table path; no model information is guessed.'
        );
        lines.push('');
    } else {
        lines.push('## Document');
        lines.push('');
        lines.push(`- **Name:** ${doc.name}`);
        lines.push(
            `- **Schema version:** ${doc.version}${
                model.originalVersion !== undefined && model.originalVersion !== doc.version
                    ? ` (saved file schema ${model.originalVersion}${model.migratedFrom !== undefined ? `, migrated from v${model.migratedFrom} for preview` : ''})`
                    : ''
            }`
        );
        lines.push(`- **Units:** ${doc.units ?? 'not declared (legacy unitless document)'}`);
        lines.push(`- **Parameters:** ${Object.keys(doc.parameters ?? {}).length}`);
        lines.push(`- **Bodies:** ${(doc.bodies ?? []).length}`);
        lines.push(`- **Sketches:** ${(doc.sketches ?? []).length}`);
        lines.push(`- **Features:** ${(doc.features ?? []).length}`);
        lines.push(`- **Datums:** ${(doc.datums ?? []).length}`);
        lines.push(`- **Curves:** ${(doc.curves ?? []).length}`);
        if (doc.assembly) {
            lines.push(
                `- **Assembly:** ${doc.assembly.instances.length} instance(s), ${doc.assembly.mates.length} mate(s), ${doc.assembly.connectors.length} connector(s)`
            );
        }
        if (doc.configurations && doc.configurations.length > 0) {
            lines.push(
                `- **Configurations:** ${doc.configurations.length}${doc.activeConfiguration ? ` (active: ${doc.activeConfiguration})` : ''}`
            );
        }
        if (doc.designStudy) {
            lines.push(
                `- **Design study marker:** present (${doc.designStudy.kind ?? 'recorded'}); simulation exports are gated by the source model.`
            );
        }
        if (model.validationIssues.length > 0) {
            lines.push('');
            lines.push('### Schema validation findings');
            lines.push('');
            for (const issue of model.validationIssues.slice(0, 8)) {
                lines.push(`- ${issue}`);
            }
            if (model.validationIssues.length > 8) {
                lines.push(`- ... and ${model.validationIssues.length - 8} more finding(s).`);
            }
        }
        lines.push('');
        lines.push('## Parameters');
        lines.push('');
        const parameterEntries = Object.entries(doc.parameters ?? {}).sort(([left], [right]) => left.localeCompare(right));
        if (parameterEntries.length === 0) {
            lines.push('No document parameters are declared in the saved document.');
        } else {
            lines.push('| Parameter | Value |');
            lines.push('| --- | --- |');
            for (const [name, value] of parameterEntries.slice(0, MAX_LISTED_PARAMETERS)) {
                lines.push(`| ${markdownCode(name)} | ${typeof value === 'number' ? formatNumber(value) : markdownCode(String(value))} |`);
            }
            if (parameterEntries.length > MAX_LISTED_PARAMETERS) {
                lines.push('');
                lines.push(`Only the first ${MAX_LISTED_PARAMETERS} of ${parameterEntries.length} parameters are shown.`);
            }
        }
        lines.push('');
        lines.push('## Bodies');
        lines.push('');
        if ((doc.bodies ?? []).length === 0) {
            lines.push('No bodies are declared in the saved document.');
        } else {
            for (const body of doc.bodies.slice(0, MAX_LISTED_BODIES)) {
                const details = [
                    `id ${markdownCode(body.id)}`,
                    body.label ? `label ${markdownCode(body.label)}` : undefined,
                    body.material ? `material ${markdownCode(body.material)}` : undefined
                ].filter((entry): entry is string => entry !== undefined);
                lines.push(`- **${body.name}** (${details.join(', ')})`);
            }
            if (doc.bodies.length > MAX_LISTED_BODIES) {
                lines.push(`- ... and ${doc.bodies.length - MAX_LISTED_BODIES} more body/bodies.`);
            }
        }
        lines.push('');
        lines.push('## Feature summary');
        lines.push('');
        const featureTypes = new Map<string, number>();
        for (const feature of doc.features ?? []) {
            featureTypes.set(feature.type, (featureTypes.get(feature.type) ?? 0) + 1);
        }
        if (featureTypes.size === 0) {
            lines.push('No features are declared in the saved document.');
        } else {
            for (const [type, count] of [...featureTypes.entries()].sort(([left], [right]) => left.localeCompare(right))) {
                lines.push(`- ${type}: ${count}`);
            }
            const suppressed = (doc.features ?? []).filter((feature) => feature.suppressed === true).length;
            if (suppressed > 0) {
                lines.push(`- Suppressed features: ${suppressed}`);
            }
        }
        lines.push('');
    }
    lines.push('## Derived geometry properties');
    lines.push('');
    if (propertiesLines.length === 0) {
        lines.push('No derived geometry properties are available for this saved snapshot.');
    } else {
        lines.push(...propertiesLines);
    }
    lines.push('');
    lines.push('## Exported dimensions/properties table');
    lines.push('');
    if (tableFound && model.table) {
        lines.push(`- **Table found at:** ${markdownCode(model.table.relativePath)} (${model.table.format.toUpperCase()})`);
        lines.push(
            `- **Verified structure:** ${model.table.format === 'csv' ? `${model.table.columns.length} column(s), ${model.table.rowCount} data row(s)` : `${model.table.keys.length} top-level key(s), ${model.table.rowCount} array/object entr${model.table.rowCount === 1 ? 'y' : 'ies'}`}`
        );
        if (model.table.columns.length > 0) {
            lines.push(`- **Columns / row keys:** ${model.table.columns.map((column) => markdownCode(column)).join(', ')}`);
        }
        lines.push('- The table is read as stored; no units are inferred beyond what the table itself contains.');
    } else {
        lines.push(
            `- **No dimensions/properties table was found next to the document.** The generated cell uses ${markdownCode(tableRelativePath)} as an editable placeholder path and explains that the file must exist before the reader runs.`
        );
        lines.push(
            '- Export a dimensions/properties CSV or JSON table from your CAD workflow (or edit `TABLE_PATH` in the code cell) and rerun the cell; the preview does not claim that file exists.'
        );
    }
    if (unsavedNotebook) {
        lines.push('');
        lines.push('> The notebook was unsaved at preview time; verify generated relative paths after choosing a save location.');
    }
    return lines.join('\n');
}

function buildTableReaderCell(tableRelativePath: string, table: CadTableSummary | undefined): string {
    const lines: string[] = [
        '# Editable dimensions/properties table reader (standard library only; no model script runs).',
        'from pathlib import Path',
        'import csv',
        'import json',
        ''
    ];
    if (table) {
        lines.push(`# Preview observed this exported table at ${table.relativePath}.`);
        if (table.columns.length > 0) {
            lines.push(`# Columns/keys observed at preview time: ${table.columns.join(', ')}`);
        }
        lines.push('# Edit TABLE_PATH if the exported table moves.');
    } else {
        lines.push('# Placeholder path: no exported dimensions/properties table was found at preview time.');
        lines.push('# Export one or edit TABLE_PATH before running this cell.');
    }
    lines.push(
        `TABLE_PATH = Path(${pythonString(tableRelativePath)})`,
        'if not TABLE_PATH.is_file():',
        '    print(f"Exported dimensions/properties table not found at {TABLE_PATH}. Edit TABLE_PATH or export the table, then rerun this cell.")',
        'else:',
        '    suffix = TABLE_PATH.suffix.lower()',
        '    if suffix == ".csv":',
        '        with TABLE_PATH.open("r", encoding="utf-8-sig", newline="") as handle:',
        '            reader = csv.DictReader(handle)',
        '            print("Columns:", reader.fieldnames or [])',
        '            rows = list(reader)',
        '            print("Rows:", len(rows))',
        '            if rows:',
        '                print("First row:", rows[0])',
        '                print("Last row:", rows[-1])',
        '    elif suffix == ".json":',
        '        payload = json.loads(TABLE_PATH.read_text(encoding="utf-8"))',
        '        print("JSON type:", type(payload).__name__)',
        '        if isinstance(payload, list):',
        '            print("Rows:", len(payload))',
        '            if payload:',
        '                print("First row:", payload[0])',
        '                print("Last row:", payload[-1])',
        '        elif isinstance(payload, dict):',
        '            print("Keys:", list(payload.keys()))',
        '            print("First entries:", dict(list(payload.items())[:3]))',
        '        else:',
        '            print("Value:", payload)',
        '    else:',
        '        print("Unsupported table format; use .csv or .json.")',
        '# Optional: load the same table with pandas/numpy if your analysis needs them.',
        '# They are not required for this reader and are not installed automatically.',
        ''
    );
    return lines.join('\n');
}

function buildProvenance(
    artifact: NukeAnalysisArtifact,
    relativePath: string,
    model: CadPreviewModel,
    dependencies: readonly string[]
): Record<string, unknown> {
    const doc = model.document;
    return {
        nukeNotebook: {
            schemaVersion: 1,
            recipeId: NUKE_CAD_DOCUMENT_RECIPE_ID,
            recipeVersion: NUKE_CAD_DOCUMENT_RECIPE_VERSION,
            artifact: {
                relativePath,
                kind: artifact.kind,
                displayName: artifact.displayName ?? basename(relativePath),
                ...(model.revision ? { revision: model.revision } : {}),
                ...(model.fingerprint ? { fingerprint: model.fingerprint } : {}),
                ...(artifact.size !== undefined ? { size: artifact.size } : {})
            },
            ...(doc
                ? {
                      documentName: doc.name,
                      documentSchemaVersion: doc.version,
                      ...(doc.units ? { units: doc.units } : {}),
                      ...(model.migratedFrom !== undefined ? { readAsVersion: model.migratedFrom } : {})
                  }
                : {}),
            ...(model.table ? { table: { relativePath: model.table.relativePath, format: model.table.format } } : {}),
            packages: [...dependencies],
            capturedAt: new Date().toISOString()
        }
    };
}

async function readCadDocument(
    fileService: FileService | undefined,
    artifact: NukeAnalysisArtifact
): Promise<{
    document?: NukeCadDocument;
    originalVersion?: number;
    migratedFrom?: number;
    validationIssues: readonly string[];
    stat?: StatLike;
}> {
    const path = pathOfArtifactUri(artifact.uri);
    if (!path) {
        throw new Error('The selected CAD document must be an absolute workspace file path.');
    }
    if (!isNukeCadDocumentPath(path)) {
        throw new Error('CAD model reports accept saved .nuke-cad documents only; model scripts are not analyzed or executed.');
    }
    if (!fileService) {
        return { validationIssues: [] };
    }
    const uri = URI.fromFilePath(path);
    let stat: StatLike;
    try {
        stat = (await fileService.resolve(uri, { resolveMetadata: true })) as unknown as StatLike;
    } catch {
        throw new Error('The selected .nuke-cad document could not be found in the workspace.');
    }
    if (!stat || typeof stat !== 'object') {
        throw new Error('The selected .nuke-cad document could not be found in the workspace.');
    }
    if (stat.isSymbolicLink === true) {
        throw new Error('Symbolic links are not accepted as analysis artifacts.');
    }
    if (stat.isDirectory === true || stat.isFile === false) {
        throw new Error('The selected .nuke-cad artifact is not a regular file.');
    }
    if (typeof stat.size === 'number' && stat.size > NUKE_CAD_PREVIEW_MAX_BYTES) {
        throw new Error(`The selected .nuke-cad document is larger than the ${NUKE_CAD_PREVIEW_MAX_BYTES} byte preview limit.`);
    }
    let text: string;
    try {
        const content = await fileService.readFile(uri);
        text = content.value.toString();
    } catch {
        throw new Error('The selected .nuke-cad document could not be read.');
    }
    if (text.length > NUKE_CAD_PREVIEW_MAX_BYTES) {
        throw new Error(`The selected .nuke-cad document is larger than the ${NUKE_CAD_PREVIEW_MAX_BYTES} byte preview limit.`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new Error('The selected .nuke-cad document is not valid JSON.');
    }
    let document: NukeCadDocument;
    let migratedFrom: number | undefined;
    try {
        const migrated = migrateNukeCadDocument(parsed);
        document = migrated.document;
        migratedFrom = migrated.migratedFrom;
    } catch (error) {
        throw new Error(error instanceof Error ? error.message : 'The selected .nuke-cad document could not be migrated for preview.');
    }
    const validation = validateNukeCadDocument(document);
    const validationIssues = validation.valid
        ? []
        : validation.issues.slice(0, 16).map((issue) => `${issue.path || 'document'}: ${issue.message}`);
    const originalVersion = isPlainObject(parsed) && typeof parsed.version === 'number' ? parsed.version : document.version;
    return {
        document,
        originalVersion,
        ...(migratedFrom !== undefined ? { migratedFrom } : {}),
        validationIssues,
        stat
    };
}

async function readSiblingTable(
    fileService: FileService | undefined,
    artifactPath: string,
    workspaceRoot?: string,
    notebookUri?: string
): Promise<{ table?: CadTableSummary; placeholderRelativePath: string }> {
    const directory = dirname(artifactPath);
    const baseStem = stem(artifactPath);
    const candidates = [
        `${directory}/${baseStem}.properties.json`,
        `${directory}/${baseStem}.dimensions.csv`,
        `${directory}/${baseStem}.properties.csv`
    ];
    const placeholderPath = candidates[0];
    if (!fileService) {
        return { placeholderRelativePath: relativeOrWorkspacePath(placeholderPath, workspaceRoot, notebookUri) };
    }
    for (const candidate of candidates) {
        const uri = URI.fromFilePath(candidate);
        let stat: StatLike;
        try {
            stat = (await fileService.resolve(uri, { resolveMetadata: true })) as unknown as StatLike;
        } catch {
            continue;
        }
        if (!stat || stat.isSymbolicLink === true || stat.isDirectory === true || stat.isFile === false) {
            continue;
        }
        if (typeof stat.size === 'number' && stat.size > NUKE_CAD_TABLE_PREVIEW_MAX_BYTES) {
            continue;
        }
        try {
            const content = await fileService.readFile(uri);
            const text = content.value.toString();
            if (text.length > NUKE_CAD_TABLE_PREVIEW_MAX_BYTES) {
                continue;
            }
            const relativePath = relativeOrWorkspacePath(candidate, workspaceRoot, notebookUri);
            return { table: parseTableSummary(candidate, relativePath, text), placeholderRelativePath: relativePath };
        } catch {
            continue;
        }
    }
    return { placeholderRelativePath: relativeOrWorkspacePath(placeholderPath, workspaceRoot, notebookUri) };
}

function relativeOrWorkspacePath(path: string, workspaceRoot?: string, notebookUri?: string): string {
    if (notebookUri) {
        try {
            const notebook = new URI(notebookUri);
            if (notebook.scheme === 'file') {
                const notebookPath = normalizePathString(notebook.path.toString());
                const parent = notebookPath.slice(0, Math.max(0, notebookPath.lastIndexOf('/'))) || '/';
                const relative = relativePathBetween(parent, path);
                if (relative !== '.') {
                    return relative;
                }
            }
        } catch {
            // fall through
        }
    }
    return workspaceRelativeArtifactPath(path, workspaceRoot);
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

function buildActivePropertiesMarkdown(
    artifactPath: string | undefined,
    documentStore: CadDocumentStore | undefined,
    stateManager: NukeCadStateManager | undefined
): { lines: string[]; dirty: boolean } {
    if (!artifactPath) {
        return {
            lines: ['Derived geometry properties were not available because the artifact path could not be resolved.'],
            dirty: false
        };
    }
    const storeUri = documentStore?.uri;
    let activePath: string | undefined;
    if (storeUri) {
        try {
            activePath = normalizePathString(new URI(storeUri).path.toString());
        } catch {
            activePath = undefined;
        }
    }
    const matchesActive = activePath !== undefined && activePath === artifactPath;
    const dirty = matchesActive && documentStore?.dirty === true;
    if (!matchesActive || dirty) {
        const reason = dirty
            ? 'The active CAD document has unsaved edits, so its in-memory build properties are not used for the saved-file report.'
            : 'The CAD document is not the active document, so no in-memory build properties are included.';
        return {
            lines: [reason, 'Derived volume/area values are intentionally omitted rather than estimated from the JSON feature tree.'],
            dirty
        };
    }
    const model = stateManager?.model;
    const result = model?.result;
    const lines: string[] = [];
    if (!result) {
        return {
            lines: ['No completed build result is available for the active CAD document; derived geometry properties are omitted.'],
            dirty: false
        };
    }
    lines.push(`- **Solid count:** ${result.solidCount ?? 'unknown'}`);
    lines.push(`- **Face count:** ${result.faceCount ?? 'unknown'}`);
    lines.push(`- **Triangle count:** ${result.triangleCount ?? 'unknown'}`);
    if (result.boundingBox) {
        lines.push(
            `- **Bounding box (model units):** min [${result.boundingBox.min.join(', ')}], max [${result.boundingBox.max.join(', ')}]`
        );
    }
    if (result.warnings && result.warnings.length > 0) {
        lines.push(`- **Build warnings:** ${result.warnings.length} (first: ${boundWarning(result.warnings[0])})`);
    }
    const summaries = stateManager?.solidSummaries ?? [];
    if (summaries.length > 0) {
        lines.push('');
        lines.push('| Solid | Body | Volume | Area |');
        lines.push('| --- | --- | --- | --- |');
        for (const summary of summaries.slice(0, MAX_LISTED_SOLIDS)) {
            lines.push(
                `| ${summary.solidId} | ${summary.bodyId ? markdownCode(summary.bodyId) : '—'} | ${
                    summary.properties?.volume !== undefined ? formatNumber(summary.properties.volume) : '—'
                } | ${summary.properties?.area !== undefined ? formatNumber(summary.properties.area) : '—'} |`
            );
        }
        if (summaries.length > MAX_LISTED_SOLIDS) {
            lines.push('');
            lines.push(`Only the first ${MAX_LISTED_SOLIDS} of ${summaries.length} solid summaries are shown.`);
        }
    }
    return { lines, dirty: false };
}

/** Reviewed recipe contribution for saved `.nuke-cad` documents. */
@injectable()
export class NukeCadNotebookRecipeContribution implements NukeAnalysisRecipeContribution {
    @inject(FileService)
    @optional()
    protected readonly fileService?: FileService;

    @inject(CadDocumentStore)
    @optional()
    protected readonly documentStore?: CadDocumentStore;

    @inject(NukeCadStateManager)
    @optional()
    protected readonly stateManager?: NukeCadStateManager;

    registerAnalysisRecipes(registry: NukeAnalysisRecipeRegistry): void {
        registry.register(this.createRecipe());
    }

    protected createRecipe(): NukeAnalysisRecipe {
        return {
            id: NUKE_CAD_DOCUMENT_RECIPE_ID,
            version: NUKE_CAD_DOCUMENT_RECIPE_VERSION,
            label: 'CAD Model Report',
            ownerExtension: 'nuke-cad',
            canHandle: (artifact) => {
                if (artifact.kind !== NUKE_CAD_DOCUMENT_ARTIFACT_KIND && artifact.kind !== NUKE_CAD_DOCUMENT_ALTERNATE_KIND) {
                    return false;
                }
                const path = pathOfArtifactUri(artifact.uri);
                return path !== undefined ? isNukeCadDocumentPath(path) : /\.nuke-cad$/i.test(artifact.uri.trim().split(/[?#]/)[0]);
            },
            preview: (request) => this.preview(request),
            revalidate: (artifact, preview) => this.revalidate(artifact, preview),
            resolveArtifact: (selection) => this.resolveArtifact(selection)
        };
    }

    protected async resolveArtifact(selection: NukeAnalysisArtifactSelection): Promise<NukeAnalysisArtifact> {
        if (this.documentStore?.hasDocument === true && this.documentStore.dirty === true) {
            throw new Error(boundFailureMessage(CAD_DIRTY_ACTIVE_DOCUMENT_MESSAGE));
        }
        const raw = typeof selection?.uri === 'string' ? selection.uri.trim() : '';
        if (!raw || !/^file:/i.test(raw)) {
            throw new Error(CAD_SELECTION_SCHEME_MESSAGE);
        }
        let selectedUri: URI;
        try {
            selectedUri = new URI(raw);
        } catch {
            throw new Error(CAD_SELECTION_SCHEME_MESSAGE);
        }
        if (selectedUri.scheme !== 'file') {
            throw new Error(CAD_SELECTION_SCHEME_MESSAGE);
        }
        return buildNukeCadDocumentArtifact(selectedUri, this.fileService);
    }

    async preview(request: NukeAnalysisRecipePreviewRequest): Promise<NukeAnalysisRecipePreview> {
        const artifact = request.artifact;
        const artifactPath = pathOfArtifactUri(artifact.uri);
        if (!artifactPath) {
            throw new Error('The selected CAD document must be an absolute workspace file path.');
        }
        if (!isNukeCadDocumentPath(artifactPath)) {
            throw new Error('CAD model reports accept saved .nuke-cad documents only; model scripts are not analyzed or executed.');
        }
        const read = await readCadDocument(this.fileService, artifact);
        const pathInfo = notebookRelativeArtifactPath(artifact.uri, request.workspaceRoot, request.notebookUri);
        const notebookUnsaved = pathInfo.warning !== undefined && pathInfo.warning.includes('unsaved');
        const tableInfo = await readSiblingTable(this.fileService, artifactPath, request.workspaceRoot, request.notebookUri);
        const tableFound = tableInfo.table !== undefined;
        const warnings: string[] = [];
        if (pathInfo.warning) {
            warnings.push(pathInfo.warning);
        }
        if (read.validationIssues.length > 0) {
            warnings.push(
                `The saved .nuke-cad document reported ${read.validationIssues.length} schema validation finding(s); review them before relying on the report.`
            );
        }
        if (!read.document) {
            warnings.push(
                'Workspace file access was unavailable; the preview does not contain document contents and does not claim any model values.'
            );
        }
        if (!tableFound) {
            warnings.push(
                `No exported dimensions/properties table was found at preview time; TABLE_PATH is a placeholder (${tableInfo.placeholderRelativePath}) and the generated cell explains how to point it at a real export.`
            );
        }
        const observedRevision = cadArtifactRevision(read.stat);
        const revision = artifact.revision ?? observedRevision;
        const model: CadPreviewModel = {
            ...(read.document ? { document: read.document } : {}),
            ...(read.migratedFrom !== undefined ? { migratedFrom: read.migratedFrom } : {}),
            ...(read.originalVersion !== undefined ? { originalVersion: read.originalVersion } : {}),
            validationIssues: read.validationIssues,
            ...(tableFound && tableInfo.table ? { table: tableInfo.table } : {}),
            ...(revision ? { revision } : {}),
            ...(observedRevision ? { fingerprint: observedRevision } : {})
        };
        const activeProperties = buildActivePropertiesMarkdown(artifactPath, this.documentStore, this.stateManager);
        const markdown = buildDocumentReport(
            model,
            pathInfo.relativePath,
            { ...artifact, displayName: artifact.displayName ?? basename(pathInfo.relativePath) },
            activeProperties.lines,
            tableInfo.placeholderRelativePath,
            tableFound,
            notebookUnsaved
        );
        const dependencies: string[] = [];
        const cells: NukeAnalysisRecipeCell[] = [
            { kind: 'markdown', source: markdown },
            { kind: 'code', source: buildTableReaderCell(tableInfo.placeholderRelativePath, tableInfo.table) }
        ];
        const provenance = buildProvenance(artifact, pathInfo.relativePath, model, dependencies);
        const docName = read.document?.name;
        return {
            recipeId: NUKE_CAD_DOCUMENT_RECIPE_ID,
            recipeVersion: NUKE_CAD_DOCUMENT_RECIPE_VERSION,
            title: `CAD model report: ${docName ?? artifact.displayName ?? basename(pathInfo.relativePath)}`,
            origin: `Saved .nuke-cad document · ${pathInfo.relativePath}${docName ? ` · ${docName}` : ''}`,
            artifact: { ...artifact, ...(artifact.displayName ? {} : { displayName: basename(pathInfo.relativePath) }) },
            dependencies,
            cells,
            provenance,
            warnings: [...new Set(warnings)].slice(0, MAX_WARNINGS)
        };
    }

    protected async revalidate(artifact: NukeAnalysisArtifact, preview: NukeAnalysisRecipePreview): Promise<boolean> {
        const path = pathOfArtifactUri(artifact.uri);
        if (!path || !isNukeCadDocumentPath(path)) {
            return false;
        }
        if (!this.fileService) {
            return artifact.revision === undefined && previewRevision(preview) === undefined;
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
        const currentRevision = cadArtifactRevision(stat);
        if (!currentRevision) {
            return false;
        }
        const expected = previewFingerprint(preview) ?? artifact.revision ?? previewRevision(preview);
        return expected === undefined || expected === currentRevision;
    }
}

/** Command contribution for `nuke.cad.analyzeInNotebook`. */
export const NUKE_CAD_ANALYZE_IN_NOTEBOOK_COMMAND: Command = {
    id: NUKE_CAD_ANALYZE_IN_NOTEBOOK_COMMAND_ID,
    label: 'CAD: Analyze Model in Notebook',
    category: 'CAD'
};

export interface NukeCadNotebookCommandOutcome {
    readonly ok: boolean;
    readonly status: 'inserted' | 'cancelled' | 'unavailable' | 'error';
    readonly message?: string;
}

@injectable()
export class NukeCadNotebookCommandContribution implements CommandContribution {
    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(QuickPickService)
    protected readonly quickPickService: QuickPickService;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(CadDocumentStore)
    @optional()
    protected readonly documentStore?: CadDocumentStore;

    @inject(NukeCadStateManager)
    @optional()
    protected readonly stateManager?: NukeCadStateManager;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(NUKE_CAD_ANALYZE_IN_NOTEBOOK_COMMAND, {
            execute: () => this.analyzeInNotebook()
        });
    }

    async analyzeInNotebook(): Promise<NukeCadNotebookCommandOutcome> {
        if (!this.commands.getCommand(NOTEBOOK_INSERT_ANALYSIS_COMMAND)) {
            const message = 'Nuke Notebook is not installed or enabled; the CAD model report was not inserted.';
            await this.messageService.info(message);
            return { ok: false, status: 'unavailable', message };
        }
        if (this.documentStore?.hasDocument === true && this.documentStore.dirty === true) {
            return this.fail(CAD_DIRTY_ACTIVE_DOCUMENT_MESSAGE);
        }
        const roots = this.workspaceRoots();
        if (roots.length === 0) {
            return this.fail('Open a workspace folder before analyzing a CAD document in a notebook.');
        }
        let chosenPath: string | undefined;
        const current = await this.currentDocumentPath(roots);
        if (current) {
            const items: Array<ValueQuickPickItem<string>> = [
                {
                    label: `Active CAD document: ${basename(current)}`,
                    description: workspaceRelativeArtifactPath(current, roots[0]),
                    value: current
                },
                {
                    label: '$(folder-opened) Browse for another .nuke-cad document...',
                    description: 'Choose a saved .nuke-cad file inside the workspace',
                    value: '__browse__'
                }
            ];
            let picked: ValueQuickPickItem<string> | undefined;
            try {
                picked = await this.quickPickService.show<ValueQuickPickItem<string>>(items, {
                    title: 'Analyze CAD Model in Notebook',
                    placeholder: 'Choose the active CAD document or browse'
                });
            } catch {
                return this.fail('The CAD document picker could not be opened.');
            }
            if (!picked) {
                return { ok: false, status: 'cancelled', message: 'CAD model analysis cancelled; nothing was inserted.' };
            }
            if (picked.value !== '__browse__') {
                chosenPath = picked.value;
            }
        }
        if (chosenPath === undefined) {
            let selected: URI | undefined;
            try {
                const picked = await this.fileDialogService.showOpenDialog({
                    title: 'Select CAD Document',
                    openLabel: 'Analyze in Notebook',
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    filters: {
                        'Nuke CAD Documents': ['nuke-cad'],
                        'All Files': ['*']
                    }
                });
                selected = Array.isArray(picked) ? picked[0] : picked;
            } catch {
                return this.fail('The CAD document selection dialog could not be opened.');
            }
            if (!selected) {
                return { ok: false, status: 'cancelled', message: 'CAD model analysis cancelled; nothing was inserted.' };
            }
            const selectedUri = selected instanceof URI ? selected : new URI(String(selected));
            if (selectedUri.scheme !== 'file') {
                return this.fail('Choose a saved .nuke-cad workspace document for analysis.');
            }
            chosenPath = normalizePathString(selectedUri.path.toString());
        }
        if (!isNukeCadDocumentPath(chosenPath)) {
            return this.fail('CAD model analysis accepts saved .nuke-cad documents only; model scripts are not run or analyzed.');
        }
        const containingRoot = roots
            .filter((root) => isPathContained(chosenPath, root))
            .sort((left, right) => right.length - left.length)[0];
        if (!containingRoot) {
            return this.fail('Choose a .nuke-cad document inside the open workspace so notebook insertion can verify it.');
        }
        const selectedUri = URI.fromFilePath(chosenPath).normalizePath();
        let artifact: NukeAnalysisArtifact;
        try {
            artifact = await buildNukeCadDocumentArtifact(selectedUri, this.fileService);
        } catch (error) {
            return this.fail(
                error instanceof Error ? error.message : 'The selected .nuke-cad document could not be resolved for analysis.'
            );
        }
        try {
            await this.commands.executeCommand(NOTEBOOK_INSERT_ANALYSIS_COMMAND, {
                recipeId: NUKE_CAD_DOCUMENT_RECIPE_ID,
                artifact
            });
            return { ok: true, status: 'inserted' };
        } catch {
            return this.fail('The notebook analysis command could not be invoked.');
        }
    }

    protected async currentDocumentPath(roots: readonly string[]): Promise<string | undefined> {
        const store = this.documentStore;
        if (!store || store.hasDocument !== true || store.dirty === true || !store.uri) {
            return undefined;
        }
        let path: string;
        try {
            path = normalizePathString(new URI(store.uri).path.toString());
        } catch {
            return undefined;
        }
        if (!isNukeCadDocumentPath(path) || !roots.some((root) => isPathContained(path, root))) {
            return undefined;
        }
        try {
            const stat = (await this.fileService.resolve(URI.fromFilePath(path), { resolveMetadata: true })) as unknown as StatLike;
            if (!stat || stat.isSymbolicLink === true || stat.isDirectory === true || stat.isFile === false) {
                return undefined;
            }
        } catch {
            return undefined;
        }
        return path;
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

    protected async fail(message: string): Promise<NukeCadNotebookCommandOutcome> {
        const bounded = boundFailureMessage(message);
        await this.messageService.warn(bounded);
        return { ok: false, status: 'error', message: bounded };
    }
}
