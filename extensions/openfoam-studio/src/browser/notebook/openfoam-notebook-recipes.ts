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
 * Reviewed OpenFOAM monitored-series analysis recipes and the explicit
 * `nuke.openfoam.analyzeRunInNotebook` command.
 *
 * The preview reads a bounded workspace JSON or CSV monitored-series artifact
 * (an OpenFOAM history page or a simple metadata + series document), keeps
 * only context that is actually present, and emits portable Markdown and
 * standard-library Python cells. Reading a monitored-series artifact never
 * requires OpenFOAM or starts a solver.
 *
 * @module openfoam-studio/browser/notebook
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
export const OPENFOAM_MONITOR_RECIPE_ID = 'openfoam.monitor-series';
/** Stable recipe version written into previews and provenance. */
export const OPENFOAM_MONITOR_RECIPE_VERSION = '1.0.0';
/** Stable artifact kind accepted by the recipe and emitted by the command. */
export const OPENFOAM_MONITOR_ARTIFACT_KIND = 'openfoam.monitorSeries';
/** Command id for the explicit Analyze Run Series in Notebook action. */
export const OPENFOAM_ANALYZE_RUN_COMMAND_ID = 'nuke.openfoam.analyzeRunInNotebook';
/** Nuke Notebook's neutral insertion command; OpenFOAM Studio never imports nuke-notebook. */
const NOTEBOOK_INSERT_ANALYSIS_COMMAND = 'nuke.notebook.insertAnalysis';

/** Maximum monitored-series bytes read for an analysis preview. */
export const OPENFOAM_MONITOR_PREVIEW_MAX_BYTES = 1024 * 1024;
const NUMERIC_SAMPLE_ROWS = 64;
const MAX_WARNINGS = 8;

interface StatLike {
    readonly isFile?: boolean;
    readonly isDirectory?: boolean;
    readonly isSymbolicLink?: boolean;
    readonly size?: number;
    readonly mtime?: number;
    readonly etag?: string;
}

interface MonitorSeriesMetadata {
    readonly variable?: string;
    readonly region?: string;
    readonly units?: string;
    readonly convergence?: string;
    readonly timeUnit?: string;
    readonly case?: string;
    readonly logName?: string;
}

interface HistorySeriesInfo {
    readonly index: number;
    readonly label: string;
    readonly kind?: string;
    readonly quantity?: string;
    readonly region?: string;
    readonly unit?: string;
    readonly timeUnit?: string;
    readonly basis?: string;
    readonly sampleCount: number;
    readonly sampleKeys: readonly string[];
}

interface MonitorPreview {
    readonly format: 'csv' | 'json';
    readonly columns: readonly string[];
    readonly rowCount: number;
    readonly numericColumns: readonly string[];
    readonly xColumn?: string;
    readonly yColumns: readonly string[];
    readonly metadata: MonitorSeriesMetadata;
    readonly completeness: 'complete' | 'incomplete' | 'unknown';
    readonly completenessDetail?: string;
    readonly historySeries: readonly HistorySeriesInfo[];
    readonly historyPlotIndex?: number;
    readonly historyXAxis?: string;
    readonly warnings: readonly string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function boundText(text: string, maxLength: number): string {
    const trimmed = text.trim();
    return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 3)}...` : trimmed;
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

function isPathContained(target: string, root: string): boolean {
    const normalizedTarget = normalizePathString(target);
    const normalizedRoot = normalizePathString(root);
    if (normalizedRoot === '/') {
        return normalizedTarget.startsWith('/');
    }
    return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}/`);
}

function isMonitorExtension(path: string): boolean {
    const lower = path.toLowerCase();
    return lower.endsWith('.json') || lower.endsWith('.csv');
}

/** Workspace-relative path for an artifact, or its basename when outside the root. */
export function workspaceRelativeArtifactPath(artifactUri: string, workspaceRoot?: string): string {
    const artifactPath = pathOfArtifactUri(artifactUri);
    if (!artifactPath) {
        return artifactUri.split(/[\\/]/).pop() ?? 'monitor-series.json';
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
            warning: 'The artifact path could not be resolved; review the generated SERIES_PATH before running the cell.'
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
            'The target notebook is unsaved. The generated cell uses the path relative to the workspace root as a placeholder; save the notebook and adjust SERIES_PATH if the notebook lives in another folder.'
    };
}

/** Derive a stable revision token from a Theia file stat. */
export function openfoamArtifactRevision(stat: unknown): string | undefined {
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

function metadataValue(value: unknown): string | undefined {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed.length > 0 ? boundText(trimmed, 240) : undefined;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    if (typeof value === 'boolean') {
        return String(value);
    }
    if (Array.isArray(value) || isPlainObject(value)) {
        try {
            return boundText(JSON.stringify(value), 240);
        } catch {
            return undefined;
        }
    }
    return undefined;
}

function extractMetadata(record: Record<string, unknown>): MonitorSeriesMetadata {
    const metadataSource = isPlainObject(record.metadata) ? record.metadata : undefined;
    const read = (...keys: string[]): string | undefined => {
        for (const source of [metadataSource, record]) {
            if (!source) {
                continue;
            }
            for (const key of keys) {
                if (source[key] !== undefined) {
                    const value = metadataValue(source[key]);
                    if (value !== undefined) {
                        return value;
                    }
                }
            }
        }
        return undefined;
    };
    const variable = read('variable', 'field', 'quantity');
    const region = read('region');
    const units = read('units', 'unit');
    const convergence = read('convergence');
    const timeUnit = read('timeUnit');
    const caseName = read('case');
    const logName = read('logName');
    return {
        ...(variable ? { variable } : {}),
        ...(region ? { region } : {}),
        ...(units ? { units } : {}),
        ...(convergence ? { convergence } : {}),
        ...(timeUnit ? { timeUnit } : {}),
        ...(caseName ? { case: caseName } : {}),
        ...(logName ? { logName } : {})
    };
}

function parseFiniteNumber(raw: unknown): number | undefined {
    if (typeof raw === 'number') {
        return Number.isFinite(raw) ? raw : undefined;
    }
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim();
    if (!trimmed || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
        return undefined;
    }
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : undefined;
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

function chooseXColumn(columns: readonly string[], numericColumns: readonly string[]): string | undefined {
    const preferred = columns.find(
        (column) =>
            numericColumns.includes(column) &&
            ['time', 't', 'timevalue', 'iteration', 'iter'].includes(column.toLowerCase().replace(/[\s_-]+/g, ''))
    );
    return preferred ?? numericColumns[0];
}

function summarizeCsv(text: string): MonitorPreview {
    const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length === 0) {
        throw new Error('The selected monitor CSV is empty.');
    }
    const delimiter = detectDelimiter(lines[0]);
    const rows = parseCsvRows(text, delimiter);
    if (rows.length === 0) {
        throw new Error('The selected monitor CSV has no readable rows.');
    }
    const columns = rows[0].map((cell, index) => (index === 0 ? cell.replace(/^\ufeff/, '') : cell).trim());
    if (columns.length === 0 || columns.every((name) => name.length === 0)) {
        throw new Error('The selected monitor CSV has no header columns.');
    }
    const dataRows = rows.slice(1);
    const warnings: string[] = [];
    if (columns.some((name) => name.length === 0)) {
        warnings.push('The CSV header has an empty column name; column positions remain visible in the reader.');
    }
    const raggedIndex = dataRows.findIndex((row) => row.length !== columns.length);
    if (raggedIndex >= 0) {
        warnings.push(`CSV data row ${raggedIndex + 1} has ${dataRows[raggedIndex].length} field(s); the header has ${columns.length}.`);
    }
    const sample = dataRows.slice(0, NUMERIC_SAMPLE_ROWS);
    const numericColumns: string[] = [];
    for (let column = 0; column < columns.length; column += 1) {
        const name = columns[column] || `column_${column + 1}`;
        let sawValue = false;
        let allNumeric = true;
        for (const row of sample) {
            const raw = row[column]?.trim() ?? '';
            if (!raw) {
                continue;
            }
            sawValue = true;
            if (parseFiniteNumber(raw) === undefined) {
                allNumeric = false;
                break;
            }
        }
        if (sawValue && allNumeric) {
            numericColumns.push(name);
        }
    }
    if (numericColumns.length < 2) {
        warnings.push('Fewer than two numeric columns were identified in the sampled rows; the optional plot cell was omitted.');
    }
    warnings.push(
        'CSV monitor artifacts carry column names only; variable, region, units, and convergence context are not recorded in the header and are not inferred.'
    );
    const xColumn = chooseXColumn(columns, numericColumns);
    const yColumns = numericColumns.filter((name) => name !== xColumn);
    return {
        format: 'csv',
        columns,
        rowCount: dataRows.length,
        numericColumns,
        ...(xColumn ? { xColumn } : {}),
        yColumns,
        metadata: {},
        completeness: 'unknown',
        completenessDetail: 'CSV monitor artifacts do not record coverage; treat completeness as unverified.',
        historySeries: [],
        warnings
    };
}

function parseHistorySeries(record: Record<string, unknown>): { series: HistorySeriesInfo[]; plot?: { index: number; xAxis: string } } {
    const rawSeries = record.series;
    if (!Array.isArray(rawSeries)) {
        return { series: [] };
    }
    const series: HistorySeriesInfo[] = [];
    let plotIndex: number | undefined;
    let plotXAxis: string | undefined;
    for (let index = 0; index < rawSeries.length; index += 1) {
        const entry = rawSeries[index];
        if (!isPlainObject(entry) || !isPlainObject(entry.series) || !Array.isArray(entry.samples)) {
            continue;
        }
        const meta = entry.series;
        const readString = (key: string): string | undefined => {
            const value = meta[key];
            return typeof value === 'string' && value.trim().length > 0 ? boundText(value.trim(), 120) : undefined;
        };
        const kind = readString('kind');
        const quantity = readString('quantity') ?? readString('name');
        const region = readString('region');
        const unit = readString('unit') ?? readString('units');
        const timeUnit = readString('timeUnit');
        const basis = readString('basis');
        const label =
            [kind, quantity, region ? `(${region})` : undefined].filter((part): part is string => !!part).join(' ') ||
            `series ${index + 1}`;
        const sampleKeys = new Set<string>();
        let numericValueSamples = 0;
        let hasTimeValue = false;
        let hasIteration = false;
        for (const sample of entry.samples) {
            if (!isPlainObject(sample)) {
                continue;
            }
            for (const key of Object.keys(sample)) {
                sampleKeys.add(key);
            }
            if (parseFiniteNumber(sample.value) !== undefined) {
                numericValueSamples += 1;
            }
            if (parseFiniteNumber(sample.timeValue) !== undefined) {
                hasTimeValue = true;
            }
            if (parseFiniteNumber(sample.iteration) !== undefined) {
                hasIteration = true;
            }
        }
        series.push({
            index,
            label,
            ...(kind ? { kind } : {}),
            ...(quantity ? { quantity } : {}),
            ...(region ? { region } : {}),
            ...(unit ? { unit } : {}),
            ...(timeUnit ? { timeUnit } : {}),
            ...(basis ? { basis } : {}),
            sampleCount: entry.samples.length,
            sampleKeys: [...sampleKeys]
        });
        if (plotIndex === undefined && numericValueSamples > 0) {
            plotIndex = index;
            plotXAxis = hasTimeValue ? (timeUnit ? `timeValue (${timeUnit})` : 'timeValue') : hasIteration ? 'iteration' : 'sample index';
        }
    }
    return {
        series,
        ...(plotIndex !== undefined && plotXAxis !== undefined ? { plot: { index: plotIndex, xAxis: plotXAxis } } : {})
    };
}

function tableFromColumns(columns: Record<string, unknown[]>): {
    columns: string[];
    rowCount: number;
    numericColumns: string[];
    xColumn?: string;
    yColumns: string[];
} {
    const names = Object.keys(columns);
    const rowCount = names.reduce((maximum, name) => Math.max(maximum, columns[name].length), 0);
    const numericColumns: string[] = [];
    for (const name of names) {
        const values = columns[name].slice(0, NUMERIC_SAMPLE_ROWS);
        let saw = false;
        let allNumeric = true;
        for (const raw of values) {
            if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim().length === 0)) {
                continue;
            }
            saw = true;
            if (parseFiniteNumber(raw) === undefined) {
                allNumeric = false;
                break;
            }
        }
        if (saw && allNumeric) {
            numericColumns.push(name);
        }
    }
    const xColumn = chooseXColumn(names, numericColumns);
    return {
        columns: names,
        rowCount,
        numericColumns,
        ...(xColumn ? { xColumn } : {}),
        yColumns: numericColumns.filter((name) => name !== xColumn)
    };
}

function recordListToColumns(records: readonly unknown[]): Record<string, unknown[]> {
    const names: string[] = [];
    for (const record of records) {
        if (!isPlainObject(record)) {
            continue;
        }
        for (const key of Object.keys(record)) {
            if (!names.includes(key)) {
                names.push(key);
            }
        }
    }
    const columns: Record<string, unknown[]> = {};
    for (const name of names) {
        columns[name] = records.map((record) => (isPlainObject(record) ? record[name] : undefined));
    }
    return columns;
}

function summarizeJson(text: string): MonitorPreview {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        throw new Error('The selected OpenFOAM monitor artifact is not valid JSON.');
    }
    if (!isPlainObject(raw)) {
        throw new Error('The JSON monitor artifact must be an object containing series data.');
    }
    const metadata = extractMetadata(raw);
    const warnings: string[] = [];
    let completeness: 'complete' | 'incomplete' | 'unknown' = 'unknown';
    let completenessDetail: string | undefined = 'The artifact does not record coverage; treat completeness as unverified.';
    const coverage = raw.coverage;
    if (isPlainObject(coverage)) {
        const state = coverage.state;
        if (state === 'complete') {
            completeness = 'complete';
            completenessDetail = 'Coverage reports complete.';
        } else if (state === 'incomplete') {
            completeness = 'incomplete';
            const reason = typeof coverage.reason === 'string' ? coverage.reason : undefined;
            const detail = typeof coverage.detail === 'string' ? coverage.detail : undefined;
            completenessDetail = `Coverage reports incomplete${reason ? ` (${reason})` : ''}${detail ? `: ${boundText(detail, 160)}` : ''}`;
            warnings.push(`Monitor data is labelled incomplete: ${completenessDetail}`);
        }
    }
    const history = parseHistorySeries(raw);
    if (history.series.length > 0) {
        const columns = [...new Set(history.series.flatMap((entry) => [...entry.sampleKeys]))];
        const rowCount = history.series.reduce((total, entry) => total + entry.sampleCount, 0);
        if (history.series.length > 1) {
            warnings.push(
                `The artifact contains ${history.series.length} monitored series; the optional plot defaults to one explicitly labelled series.`
            );
        }
        if (!history.plot) {
            warnings.push('No numeric sample values were available in the monitored history series; the optional plot cell was omitted.');
        }
        if (Object.keys(metadata).length === 0) {
            warnings.push('No variable/region/units/convergence metadata was present in the artifact; none is inferred.');
        }
        return {
            format: 'json',
            columns,
            rowCount,
            numericColumns: columns.filter((column) => ['value', 'timeValue', 'iteration', 'step', 'corrector'].includes(column)),
            ...(history.plot ? { historyPlotIndex: history.plot.index, historyXAxis: history.plot.xAxis } : {}),
            yColumns: [],
            metadata,
            completeness,
            ...(completenessDetail ? { completenessDetail } : {}),
            historySeries: history.series,
            warnings
        };
    }
    let columns: Record<string, unknown[]> | undefined;
    const seriesValue = raw.series;
    if (Array.isArray(seriesValue)) {
        columns = recordListToColumns(seriesValue);
    } else if (isPlainObject(seriesValue)) {
        const mapping: Record<string, unknown[]> = {};
        let mappingOk = true;
        for (const [key, value] of Object.entries(seriesValue)) {
            if (!Array.isArray(value)) {
                mappingOk = false;
                break;
            }
            mapping[key] = value;
        }
        if (mappingOk) {
            columns = mapping;
        } else if (Array.isArray(seriesValue.values) && Array.isArray(seriesValue.columns)) {
            const names = seriesValue.columns.filter((entry): entry is string => typeof entry === 'string');
            const values = seriesValue.values;
            if (names.length > 0 && values.length > 0 && Array.isArray(values[0])) {
                mappingOk = true;
                for (let index = 0; index < names.length; index += 1) {
                    mapping[names[index]] = values.map((row) => (Array.isArray(row) ? row[index] : undefined));
                }
                columns = mapping;
            }
        }
    } else if (Array.isArray(raw)) {
        columns = recordListToColumns(raw);
    } else {
        const topLevelMapping: Record<string, unknown[]> = {};
        let mappingOk = true;
        for (const [key, value] of Object.entries(raw)) {
            if (key === 'metadata' || key === 'coverage') {
                continue;
            }
            if (!Array.isArray(value)) {
                mappingOk = false;
                break;
            }
            topLevelMapping[key] = value;
        }
        if (mappingOk && Object.keys(topLevelMapping).length > 0) {
            columns = topLevelMapping;
        }
    }
    if (!columns || Object.keys(columns).length === 0) {
        throw new Error('The JSON monitor artifact does not contain a readable series or column table.');
    }
    const table = tableFromColumns(columns);
    if (table.numericColumns.length < 2) {
        warnings.push('Fewer than two numeric columns were identified in the sampled JSON series; the optional plot cell was omitted.');
    }
    if (Object.keys(metadata).length === 0) {
        warnings.push('No variable/region/units/convergence metadata was present in the artifact; none is inferred.');
    }
    return {
        format: 'json',
        columns: table.columns,
        rowCount: table.rowCount,
        numericColumns: table.numericColumns,
        ...(table.xColumn ? { xColumn: table.xColumn } : {}),
        yColumns: table.yColumns,
        metadata,
        completeness,
        ...(completenessDetail ? { completenessDetail } : {}),
        historySeries: [],
        warnings
    };
}

function formatMetadataLines(metadata: MonitorSeriesMetadata): string[] {
    const lines: string[] = [];
    if (metadata.variable) {
        lines.push(`- Variable: ${metadata.variable}`);
    }
    if (metadata.region) {
        lines.push(`- Region: ${metadata.region}`);
    }
    if (metadata.units) {
        lines.push(`- Units: ${metadata.units}`);
    }
    if (metadata.convergence) {
        lines.push(`- Convergence context: ${metadata.convergence}`);
    }
    if (metadata.timeUnit) {
        lines.push(`- Time unit: ${metadata.timeUnit}`);
    }
    if (metadata.case) {
        lines.push(`- Case context: ${metadata.case}`);
    }
    if (metadata.logName) {
        lines.push(`- Log name: ${metadata.logName}`);
    }
    return lines;
}

function formatOriginMarkdown(relativePath: string, artifact: NukeAnalysisArtifact, preview: MonitorPreview, unsaved: boolean): string {
    const lines: string[] = [];
    lines.push('# OpenFOAM Monitored Series Review');
    lines.push('');
    lines.push(`- **Artifact:** \`${relativePath}\` (selected workspace ${preview.format.toUpperCase()} monitor artifact)`);
    lines.push(`- **Display name:** ${artifact.displayName ?? basename(relativePath)}`);
    lines.push(
        '- **Origin:** explicitly selected OpenFOAM monitored-series artifact. Reading it does not require OpenFOAM or the solver and never starts a simulation.'
    );
    lines.push(
        '- **Static vs rerunnable:** The summary below describes the file snapshot at preview time. The code cells can be re-run against the current file at the relative path; nothing runs automatically.'
    );
    lines.push(`- **Data completeness:** ${preview.completenessDetail ?? preview.completeness}`);
    lines.push('');
    lines.push('## Review context');
    lines.push('');
    const metadataLines = formatMetadataLines(preview.metadata);
    if (metadataLines.length > 0) {
        lines.push(...metadataLines);
    } else {
        lines.push('- No variable, region, units, time-unit, or convergence metadata was present in the artifact; none is inferred.');
    }
    if (preview.historySeries.length > 0) {
        lines.push(`- Monitored series (${preview.historySeries.length}):`);
        for (const series of preview.historySeries) {
            const details = [
                series.kind ? `kind=${series.kind}` : undefined,
                series.quantity ? `quantity=${series.quantity}` : undefined,
                series.region ? `region=${series.region}` : undefined,
                series.unit ? `unit=${series.unit}` : undefined,
                series.timeUnit ? `timeUnit=${series.timeUnit}` : undefined,
                series.basis ? `basis=${series.basis}` : undefined,
                `samples=${series.sampleCount}`
            ].filter((entry): entry is string => entry !== undefined);
            lines.push(`  - Series ${series.index}: ${series.label} (${details.join(', ')})`);
        }
    } else {
        lines.push(`- Columns (${preview.columns.length}): ${preview.columns.map((name) => `\`${name || '(empty)'}\``).join(', ')}`);
        lines.push(`- Data rows observed in the bounded read: ${preview.rowCount}`);
        lines.push(
            `- Numeric columns identified from sampled values: ${
                preview.numericColumns.length > 0 ? preview.numericColumns.map((name) => `\`${name}\``).join(', ') : 'none'
            }`
        );
    }
    lines.push('- Values are read as stored; no normalization, unit conversion, or smoothing is applied.');
    if (preview.warnings.length > 0) {
        lines.push('');
        lines.push('## Preview warnings');
        lines.push('');
        for (const warning of preview.warnings) {
            lines.push(`- ${warning}`);
        }
    }
    if (unsaved) {
        lines.push('');
        lines.push('> The notebook was unsaved at preview time; verify `SERIES_PATH` after choosing a save location.');
    }
    return lines.join('\n');
}

function buildInputCheckCell(relativePath: string): string {
    return [
        '# Input check. Reading the monitored series does not require OpenFOAM or start a solver.',
        'from pathlib import Path',
        'import sys',
        '',
        `SERIES_PATH = Path(${pythonString(relativePath)})`,
        'if not SERIES_PATH.is_file():',
        '    raise FileNotFoundError(f"Monitored series artifact not found: {SERIES_PATH}")',
        'print(f"Python: {sys.version.split()[0]}")',
        'print(f"Monitor artifact: {SERIES_PATH}")',
        ''
    ].join('\n');
}

function buildReaderCell(relativePath: string, preview: MonitorPreview): string {
    const lines: string[] = [
        '# Standard-library reader. No solver is run and the file is opened read-only.',
        'from pathlib import Path',
        'import csv',
        'import json',
        '',
        `SERIES_PATH = Path(${pythonString(relativePath)})`,
        'if not SERIES_PATH.is_file():',
        '    raise FileNotFoundError(f"Monitored series artifact not found: {SERIES_PATH}")',
        'suffix = SERIES_PATH.suffix.lower()'
    ];
    if (preview.format === 'csv') {
        lines.push(
            '# Columns observed at preview time: ' + (preview.columns.length > 0 ? preview.columns.join(', ') : '(none)'),
            'if suffix != ".csv":',
            '    raise ValueError("Expected a .csv monitor artifact.")',
            'with SERIES_PATH.open("r", encoding="utf-8-sig", newline="") as handle:',
            '    rows = [row for row in csv.reader(handle) if any(cell.strip() for cell in row)]',
            'if not rows:',
            '    raise ValueError("CSV file is empty.")',
            'header = [cell.strip() for cell in rows[0]]',
            'data_rows = rows[1:]',
            'print("Columns:", header)',
            'print("Data rows:", len(data_rows))',
            'if data_rows:',
            '    print("First sample:", dict(zip(header, data_rows[0])))',
            '    print("Last sample:", dict(zip(header, data_rows[-1])))'
        );
    } else {
        lines.push(
            '# JSON structure observed at preview time:',
            `# columns=${JSON.stringify(preview.columns)} historySeries=${preview.historySeries.length}`,
            'if suffix != ".json":',
            '    raise ValueError("Expected a .json monitor artifact.")',
            'payload = json.loads(SERIES_PATH.read_text(encoding="utf-8"))',
            'print("JSON type:", type(payload).__name__)',
            'if isinstance(payload, dict):',
            '    print("Keys:", list(payload.keys()))',
            '    if isinstance(payload.get("metadata"), dict):',
            '        print("Metadata:", payload["metadata"])',
            '    series = payload.get("series")',
            '    if isinstance(series, list):',
            '        print("Series entries:", len(series))',
            '        if series:',
            '            first = series[0]',
            '            print("First entry keys:", list(first.keys()) if isinstance(first, dict) else type(first).__name__)',
            '            if isinstance(first, dict) and isinstance(first.get("samples"), list):',
            '                samples = first["samples"]',
            '                print("First entry samples:", len(samples))',
            '                if samples:',
            '                    print("First sample:", samples[0])',
            '                    print("Last sample:", samples[-1])',
            '            elif isinstance(first, dict):',
            '                print("First row:", first)',
            '    elif isinstance(series, dict):',
            '        print("Series keys:", list(series.keys()))',
            '        for key, value in series.items():',
            '            if isinstance(value, list):',
            '                print(f"  {key}: {len(value)} entr{1 if len(value) == 1 else \'ies\'}")',
            'elif isinstance(payload, list):',
            '    print("Top-level entries:", len(payload))',
            '    if payload:',
            '        print("First row:", payload[0])',
            '        print("Last row:", payload[-1])'
        );
    }
    lines.push('');
    return lines.join('\n');
}

function buildCsvPlotCell(relativePath: string, preview: MonitorPreview): string {
    const xColumn = preview.xColumn ?? preview.numericColumns[0];
    const yColumns = preview.yColumns.length > 0 ? preview.yColumns : preview.numericColumns.filter((name) => name !== xColumn);
    return [
        '# Optional plot cell. Requires matplotlib; nothing is installed automatically.',
        '# Edit X_COLUMN / Y_COLUMNS to choose other numeric columns observed in the CSV header.',
        'import csv',
        'import math',
        'from pathlib import Path',
        'try:',
        '    import matplotlib.pyplot as plt',
        'except ImportError:',
        '    plt = None',
        '    print("matplotlib is not installed; skipping the optional plot.")',
        '',
        `SERIES_PATH = Path(${pythonString(relativePath)})`,
        `X_COLUMN = ${pythonString(xColumn)}`,
        `Y_COLUMNS = [${yColumns.map((name) => pythonString(name)).join(', ')}]`,
        '',
        'if plt is not None:',
        '    with SERIES_PATH.open("r", encoding="utf-8-sig", newline="") as handle:',
        '        rows = list(csv.DictReader(handle))',
        '    available = list(rows[0].keys()) if rows else []',
        '    if X_COLUMN not in available:',
        '        print(f"X column {X_COLUMN!r} is not present; available columns: {available}")',
        '    else:',
        '        figure, axis = plt.subplots()',
        '        plotted = 0',
        '        for column in Y_COLUMNS:',
        '            if column not in available:',
        '                print(f"Y column {column!r} is not present; skipping.")',
        '                continue',
        '            xs = []',
        '            ys = []',
        '            skipped = 0',
        '            for row in rows:',
        '                try:',
        '                    x = float(row[X_COLUMN])',
        '                    y = float(row[column])',
        '                except (TypeError, ValueError):',
        '                    skipped += 1',
        '                    continue',
        '                if math.isfinite(x) and math.isfinite(y):',
        '                    xs.append(x)',
        '                    ys.append(y)',
        '            if xs:',
        '                axis.plot(xs, ys, marker=".", label=column)',
        '                plotted += 1',
        '            print(f"{column}: plotted {len(xs)} sample(s); skipped {skipped} unparseable row(s).")',
        '        if plotted == 0:',
        '            print("No numeric samples were available for the optional plot.")',
        '        else:',
        '            axis.set_xlabel(X_COLUMN)',
        '            axis.set_ylabel("value")',
        '            axis.set_title("OpenFOAM monitored series")',
        '            axis.legend()',
        '            plt.show()',
        ''
    ].join('\n');
}

function buildJsonPlotCell(relativePath: string, preview: MonitorPreview): string {
    if (preview.historyPlotIndex !== undefined) {
        const series = preview.historySeries.find((entry) => entry.index === preview.historyPlotIndex);
        const label = series?.quantity ?? series?.kind ?? 'value';
        const unitSuffix = series?.unit ? ` (${series.unit})` : '';
        const xLabel = preview.historyXAxis ?? 'sample index';
        return [
            '# Optional plot cell for one monitored history series. Requires matplotlib; nothing is installed automatically.',
            '# Edit SERIES_INDEX to choose another entry from the JSON series list.',
            'import json',
            'import math',
            'from pathlib import Path',
            'try:',
            '    import matplotlib.pyplot as plt',
            'except ImportError:',
            '    plt = None',
            '    print("matplotlib is not installed; skipping the optional plot.")',
            '',
            `SERIES_PATH = Path(${pythonString(relativePath)})`,
            `SERIES_INDEX = ${preview.historyPlotIndex}`,
            `SERIES_LABEL = ${pythonString(label + unitSuffix)}`,
            `X_LABEL = ${pythonString(xLabel)}`,
            '',
            'if plt is not None:',
            '    payload = json.loads(SERIES_PATH.read_text(encoding="utf-8"))',
            '    entries = payload.get("series", []) if isinstance(payload, dict) else []',
            '    if not isinstance(entries, list) or SERIES_INDEX >= len(entries):',
            '        print("Requested SERIES_INDEX is not present in the artifact.")',
            '    else:',
            '        entry = entries[SERIES_INDEX]',
            '        samples = entry.get("samples", []) if isinstance(entry, dict) else []',
            '        xs = []',
            '        ys = []',
            '        skipped = 0',
            '        for index, sample in enumerate(samples if isinstance(samples, list) else []):',
            '            if not isinstance(sample, dict):',
            '                skipped += 1',
            '                continue',
            '            raw_y = sample.get("value")',
            '            raw_x = sample.get("timeValue", sample.get("iteration", index))',
            '            try:',
            '                x = float(raw_x)',
            '                y = float(raw_y)',
            '            except (TypeError, ValueError):',
            '                skipped += 1',
            '                continue',
            '            if math.isfinite(x) and math.isfinite(y):',
            '                xs.append(x)',
            '                ys.append(y)',
            '        if not xs:',
            '            print("No numeric samples were available for the optional plot.")',
            '        else:',
            '            figure, axis = plt.subplots()',
            '            axis.plot(xs, ys, marker=".")',
            '            axis.set_xlabel(X_LABEL)',
            '            axis.set_ylabel(SERIES_LABEL)',
            '            axis.set_title("OpenFOAM monitored series")',
            '            print(f"Plotted {len(xs)} sample(s); skipped {skipped} unparseable sample(s).")',
            '            plt.show()',
            ''
        ].join('\n');
    }
    const xColumn = preview.xColumn ?? preview.numericColumns[0];
    const yColumns = preview.yColumns.length > 0 ? preview.yColumns : preview.numericColumns.filter((name) => name !== xColumn);
    return [
        '# Optional plot cell for JSON series data. Requires matplotlib; nothing is installed automatically.',
        '# Edit X_FIELD / Y_FIELDS to choose other numeric fields observed in the JSON series.',
        'import json',
        'import math',
        'from pathlib import Path',
        'try:',
        '    import matplotlib.pyplot as plt',
        'except ImportError:',
        '    plt = None',
        '    print("matplotlib is not installed; skipping the optional plot.")',
        '',
        `SERIES_PATH = Path(${pythonString(relativePath)})`,
        `X_FIELD = ${pythonString(xColumn)}`,
        `Y_FIELDS = [${yColumns.map((name) => pythonString(name)).join(', ')}]`,
        '',
        'def _load_columns(payload):',
        '    candidate = payload.get("series", payload) if isinstance(payload, dict) else payload',
        '    if isinstance(candidate, dict):',
        '        if candidate and all(isinstance(value, list) for value in candidate.values()):',
        '            return {str(key): list(value) for key, value in candidate.items()}',
        '        return {}',
        '    if isinstance(candidate, list) and candidate:',
        '        keys = []',
        '        for row in candidate:',
        '            if isinstance(row, dict):',
        '                for key in row.keys():',
        '                    if str(key) not in keys:',
        '                        keys.append(str(key))',
        '        return {key: [row.get(key) if isinstance(row, dict) else None for row in candidate] for key in keys}',
        '    return {}',
        '',
        'if plt is not None:',
        '    payload = json.loads(SERIES_PATH.read_text(encoding="utf-8"))',
        '    columns = _load_columns(payload)',
        '    if X_FIELD not in columns:',
        '        print(f"X field {X_FIELD!r} is not present; available fields: {sorted(columns)}")',
        '    else:',
        '        figure, axis = plt.subplots()',
        '        plotted = 0',
        '        for field in Y_FIELDS:',
        '            if field not in columns:',
        '                print(f"Y field {field!r} is not present; skipping.")',
        '                continue',
        '            xs = []',
        '            ys = []',
        '            skipped = 0',
        '            for raw_x, raw_y in zip(columns[X_FIELD], columns[field]):',
        '                try:',
        '                    x = float(raw_x)',
        '                    y = float(raw_y)',
        '                except (TypeError, ValueError):',
        '                    skipped += 1',
        '                    continue',
        '                if math.isfinite(x) and math.isfinite(y):',
        '                    xs.append(x)',
        '                    ys.append(y)',
        '            if xs:',
        '                axis.plot(xs, ys, marker=".", label=field)',
        '                plotted += 1',
        '            print(f"{field}: plotted {len(xs)} sample(s); skipped {skipped} unparseable row(s).")',
        '        if plotted == 0:',
        '            print("No numeric samples were available for the optional plot.")',
        '        else:',
        '            axis.set_xlabel(X_FIELD)',
        '            axis.set_ylabel("value")',
        '            axis.set_title("OpenFOAM monitored series")',
        '            axis.legend()',
        '            plt.show()',
        ''
    ].join('\n');
}

function selectPlotCell(relativePath: string, preview: MonitorPreview): string | undefined {
    if (preview.format === 'csv') {
        if (preview.numericColumns.length >= 2 && preview.xColumn && preview.yColumns.length > 0) {
            return buildCsvPlotCell(relativePath, preview);
        }
        return undefined;
    }
    if (preview.historyPlotIndex !== undefined) {
        return buildJsonPlotCell(relativePath, preview);
    }
    if (preview.numericColumns.length >= 2 && preview.xColumn && preview.yColumns.length > 0) {
        return buildJsonPlotCell(relativePath, preview);
    }
    return undefined;
}

function buildProvenance(
    artifact: NukeAnalysisArtifact,
    relativePath: string,
    preview: MonitorPreview,
    dependencies: readonly string[],
    revision?: string,
    fingerprint?: string
): Record<string, unknown> {
    return {
        nukeNotebook: {
            schemaVersion: 1,
            recipeId: OPENFOAM_MONITOR_RECIPE_ID,
            recipeVersion: OPENFOAM_MONITOR_RECIPE_VERSION,
            artifact: {
                relativePath,
                kind: artifact.kind,
                displayName: artifact.displayName ?? basename(relativePath),
                ...(revision ? { revision } : {}),
                ...(fingerprint ? { fingerprint } : {}),
                ...(artifact.size !== undefined ? { size: artifact.size } : {})
            },
            ...(Object.keys(preview.metadata).length > 0 ? { context: preview.metadata } : {}),
            completeness: preview.completeness,
            ...(preview.columns.length > 0 ? { columns: [...preview.columns] } : {}),
            ...(preview.historySeries.length > 0
                ? { series: preview.historySeries.map((entry) => ({ index: entry.index, label: entry.label, samples: entry.sampleCount })) }
                : {}),
            packages: [...dependencies],
            capturedAt: new Date().toISOString()
        }
    };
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

async function readBoundedMonitor(
    fileService: FileService | undefined,
    artifact: NukeAnalysisArtifact
): Promise<{ text: string; stat: StatLike; format: 'csv' | 'json' }> {
    const path = pathOfArtifactUri(artifact.uri);
    if (!path) {
        throw new Error('The selected monitor artifact must be an absolute workspace JSON or CSV path.');
    }
    if (!isMonitorExtension(path)) {
        throw new Error('OpenFOAM monitored-series recipes accept .json or .csv artifacts only.');
    }
    if (!fileService) {
        throw new Error('Workspace file access is unavailable for this analysis preview.');
    }
    const uri = URI.fromFilePath(path);
    let stat: StatLike;
    try {
        stat = (await fileService.resolve(uri, { resolveMetadata: true })) as unknown as StatLike;
    } catch {
        throw new Error('The selected monitor artifact could not be found in the workspace.');
    }
    if (!stat || typeof stat !== 'object') {
        throw new Error('The selected monitor artifact could not be found in the workspace.');
    }
    if (stat.isSymbolicLink === true) {
        throw new Error('Symbolic links are not accepted as analysis artifacts.');
    }
    if (stat.isDirectory === true || stat.isFile === false) {
        throw new Error('The selected monitor artifact is not a regular file.');
    }
    if (typeof stat.size === 'number' && stat.size > OPENFOAM_MONITOR_PREVIEW_MAX_BYTES) {
        throw new Error(`The selected monitor artifact is larger than the ${OPENFOAM_MONITOR_PREVIEW_MAX_BYTES} byte preview limit.`);
    }
    let text: string;
    try {
        const content = await fileService.readFile(uri);
        text = content.value.toString();
    } catch {
        throw new Error('The selected monitor artifact could not be read.');
    }
    if (text.length > OPENFOAM_MONITOR_PREVIEW_MAX_BYTES) {
        throw new Error(`The selected monitor artifact is larger than the ${OPENFOAM_MONITOR_PREVIEW_MAX_BYTES} byte preview limit.`);
    }
    if (text.trim().length === 0) {
        throw new Error('The selected monitor artifact is empty.');
    }
    return { text, stat, format: path.toLowerCase().endsWith('.csv') ? 'csv' : 'json' };
}

/** Validate an explicitly selected local monitor file and build its analysis artifact descriptor. */
export async function buildOpenFoamMonitorArtifact(selectedUri: URI, fileService: FileService | undefined): Promise<NukeAnalysisArtifact> {
    if (selectedUri.scheme !== 'file') {
        throw new Error('Choose a workspace JSON or CSV monitor artifact for OpenFOAM analysis.');
    }
    const path = normalizePathString(selectedUri.path.toString());
    if (!isMonitorExtension(path)) {
        throw new Error('OpenFOAM monitored-series analysis accepts .json or .csv artifacts only.');
    }
    if (!fileService) {
        throw new Error('Workspace file access is unavailable for this analysis preview.');
    }
    let stat: StatLike;
    try {
        stat = (await fileService.resolve(selectedUri, { resolveMetadata: true })) as unknown as StatLike;
    } catch {
        throw new Error('The selected monitor artifact could not be found in the workspace.');
    }
    if (!stat || typeof stat !== 'object') {
        throw new Error('The selected monitor artifact could not be found in the workspace.');
    }
    if (stat.isSymbolicLink === true || stat.isDirectory === true || stat.isFile === false) {
        throw new Error('The selected monitor artifact must be a regular workspace file.');
    }
    if (typeof stat.size === 'number' && stat.size > OPENFOAM_MONITOR_PREVIEW_MAX_BYTES) {
        throw new Error(
            `The selected monitor artifact is larger than the ${OPENFOAM_MONITOR_PREVIEW_MAX_BYTES} byte analysis preview limit.`
        );
    }
    const revision = openfoamArtifactRevision(stat);
    return {
        uri: selectedUri.normalizePath().toString(),
        kind: OPENFOAM_MONITOR_ARTIFACT_KIND,
        displayName: selectedUri.path.base,
        ...(typeof stat.size === 'number' && Number.isFinite(stat.size) && stat.size >= 0 ? { size: stat.size } : {}),
        ...(revision ? { revision } : {})
    };
}

/** Reviewed recipe contribution for OpenFOAM monitored-series artifacts. */
@injectable()
export class OpenFOAMNotebookRecipeContribution implements NukeAnalysisRecipeContribution {
    @inject(FileService)
    @optional()
    protected readonly fileService?: FileService;

    registerAnalysisRecipes(registry: NukeAnalysisRecipeRegistry): void {
        registry.register(this.createRecipe());
    }

    protected createRecipe(): NukeAnalysisRecipe {
        return {
            id: OPENFOAM_MONITOR_RECIPE_ID,
            version: OPENFOAM_MONITOR_RECIPE_VERSION,
            label: 'OpenFOAM Monitored Series',
            ownerExtension: 'openfoam-studio',
            canHandle: (artifact) => {
                if (artifact.kind !== OPENFOAM_MONITOR_ARTIFACT_KIND) {
                    return false;
                }
                const path = pathOfArtifactUri(artifact.uri);
                return path !== undefined ? isMonitorExtension(path) : /\.(?:json|csv)$/i.test(artifact.uri.trim().split(/[?#]/)[0]);
            },
            preview: (request) => this.preview(request),
            resolveArtifact: (selection) => this.resolveArtifact(selection),
            revalidate: (artifact, preview) => this.revalidate(artifact, preview)
        };
    }

    protected async resolveArtifact(selection: NukeAnalysisArtifactSelection): Promise<NukeAnalysisArtifact> {
        const rawUri = typeof selection?.uri === 'string' ? selection.uri.trim() : '';
        if (!rawUri) {
            throw new Error('Choose a workspace JSON or CSV monitor artifact for OpenFOAM analysis.');
        }
        let selectedUri: URI;
        try {
            selectedUri = new URI(rawUri);
        } catch {
            throw new Error('Choose a workspace JSON or CSV monitor artifact for OpenFOAM analysis.');
        }
        if (selectedUri.scheme !== 'file') {
            throw new Error('Choose a workspace JSON or CSV monitor artifact for OpenFOAM analysis.');
        }
        return buildOpenFoamMonitorArtifact(selectedUri, this.fileService);
    }

    async preview(request: NukeAnalysisRecipePreviewRequest): Promise<NukeAnalysisRecipePreview> {
        const artifact = request.artifact;
        if (artifact.kind !== OPENFOAM_MONITOR_ARTIFACT_KIND) {
            throw new Error('This recipe supports OpenFOAM monitored-series artifacts only.');
        }
        const read = await readBoundedMonitor(this.fileService, artifact);
        const preview = read.format === 'csv' ? summarizeCsv(read.text) : summarizeJson(read.text);
        const pathInfo = notebookRelativeArtifactPath(artifact.uri, request.workspaceRoot, request.notebookUri);
        const notebookUnsaved = pathInfo.warning !== undefined && pathInfo.warning.includes('unsaved');
        const warnings: string[] = [];
        if (pathInfo.warning) {
            warnings.push(pathInfo.warning);
        }
        warnings.push(...preview.warnings);
        const plotSource = selectPlotCell(pathInfo.relativePath, preview);
        const dependencies = plotSource ? ['matplotlib'] : [];
        const observedRevision = openfoamArtifactRevision(read.stat);
        const revision = artifact.revision ?? observedRevision;
        const cells: NukeAnalysisRecipeCell[] = [
            {
                kind: 'markdown',
                source: formatOriginMarkdown(
                    pathInfo.relativePath,
                    { ...artifact, displayName: artifact.displayName ?? basename(pathInfo.relativePath) },
                    preview,
                    notebookUnsaved
                )
            },
            { kind: 'code', source: buildInputCheckCell(pathInfo.relativePath) },
            { kind: 'code', source: buildReaderCell(pathInfo.relativePath, preview) }
        ];
        if (plotSource) {
            cells.push({ kind: 'code', source: plotSource });
        }
        const provenance = buildProvenance(artifact, pathInfo.relativePath, preview, dependencies, revision, observedRevision);
        return {
            recipeId: OPENFOAM_MONITOR_RECIPE_ID,
            recipeVersion: OPENFOAM_MONITOR_RECIPE_VERSION,
            title: `OpenFOAM monitored series: ${artifact.displayName ?? basename(pathInfo.relativePath)}`,
            origin: `OpenFOAM monitored series (${preview.format.toUpperCase()}) · ${pathInfo.relativePath} · ${
                preview.historySeries.length > 0
                    ? `${preview.historySeries.length} series`
                    : `${preview.columns.length} column(s), ${preview.rowCount} row(s)`
            }`,
            artifact: { ...artifact, ...(artifact.displayName ? {} : { displayName: basename(pathInfo.relativePath) }) },
            dependencies,
            cells,
            provenance,
            warnings: [...new Set(warnings)].slice(0, MAX_WARNINGS)
        };
    }

    protected async revalidate(artifact: NukeAnalysisArtifact, preview: NukeAnalysisRecipePreview): Promise<boolean> {
        const path = pathOfArtifactUri(artifact.uri);
        if (!path || !isMonitorExtension(path)) {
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
        const currentRevision = openfoamArtifactRevision(stat);
        if (!currentRevision) {
            return false;
        }
        const expected = previewFingerprint(preview) ?? artifact.revision ?? previewRevision(preview);
        return expected === undefined || expected === currentRevision;
    }
}

/** Command contribution for `nuke.openfoam.analyzeRunInNotebook`. */
export const OPENFOAM_ANALYZE_RUN_COMMAND: Command = {
    id: OPENFOAM_ANALYZE_RUN_COMMAND_ID,
    label: 'OpenFOAM: Analyze Run Series in Notebook',
    category: 'OpenFOAM'
};

export interface OpenFOAMNotebookCommandOutcome {
    readonly ok: boolean;
    readonly status: 'inserted' | 'cancelled' | 'unavailable' | 'error';
    readonly message?: string;
}

@injectable()
export class OpenFOAMNotebookCommandContribution implements CommandContribution {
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
        registry.registerCommand(OPENFOAM_ANALYZE_RUN_COMMAND, {
            execute: () => this.analyzeRunInNotebook()
        });
    }

    async analyzeRunInNotebook(): Promise<OpenFOAMNotebookCommandOutcome> {
        if (!this.commands.getCommand(NOTEBOOK_INSERT_ANALYSIS_COMMAND)) {
            const message = 'Nuke Notebook is not installed or enabled; the OpenFOAM monitored-series analysis was not inserted.';
            await this.messageService.info(message);
            return { ok: false, status: 'unavailable', message };
        }
        const roots = this.workspaceRoots();
        if (roots.length === 0) {
            return this.fail('Open a workspace folder before analyzing an OpenFOAM monitored series in a notebook.');
        }
        let selected: URI | undefined;
        try {
            const picked = await this.fileDialogService.showOpenDialog({
                title: 'Select OpenFOAM Monitored Series Artifact',
                openLabel: 'Analyze in Notebook',
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: {
                    'OpenFOAM Monitor Series': ['json', 'csv'],
                    'JSON Files': ['json'],
                    'CSV Files': ['csv'],
                    'All Files': ['*']
                }
            });
            selected = Array.isArray(picked) ? picked[0] : picked;
        } catch {
            return this.fail('The OpenFOAM monitored-series selection dialog could not be opened.');
        }
        if (!selected) {
            return { ok: false, status: 'cancelled', message: 'OpenFOAM monitored-series analysis cancelled; nothing was inserted.' };
        }
        const selectedUri = selected instanceof URI ? selected : new URI(String(selected));
        if (selectedUri.scheme !== 'file') {
            return this.fail('Choose a workspace JSON or CSV monitor artifact for OpenFOAM analysis.');
        }
        const path = normalizePathString(selectedUri.path.toString());
        if (!isMonitorExtension(path)) {
            return this.fail('OpenFOAM monitored-series analysis accepts .json or .csv artifacts only.');
        }
        const containingRoot = roots.filter((root) => isPathContained(path, root)).sort((left, right) => right.length - left.length)[0];
        if (!containingRoot) {
            return this.fail('Choose a monitor artifact inside the open workspace so notebook insertion can verify it.');
        }
        let artifact: NukeAnalysisArtifact;
        try {
            artifact = await buildOpenFoamMonitorArtifact(selectedUri, this.fileService);
        } catch (error) {
            return this.fail(error instanceof Error ? error.message : 'The selected monitor artifact could not be analyzed.');
        }
        try {
            await this.commands.executeCommand(NOTEBOOK_INSERT_ANALYSIS_COMMAND, {
                recipeId: OPENFOAM_MONITOR_RECIPE_ID,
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

    protected async fail(message: string): Promise<OpenFOAMNotebookCommandOutcome> {
        const bounded = message.length > 240 ? `${message.slice(0, 237)}...` : message;
        await this.messageService.warn(bounded);
        return { ok: false, status: 'error', message: bounded };
    }
}
