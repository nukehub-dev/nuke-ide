// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * Pure export-summary model for the Results tab.
 *
 * A run writes one derived CSV per authoring export. Results reads those
 * artifacts once per run, then renders the latest value, finite range, sample
 * count, units, and surface/volume label for each CSV export beside the chart.
 * Parsing is defensive: variable column counts, repeated headers, blank cells,
 * and non-finite values are skipped, and malformed files resolve to no row.
 * Profile CSVs stay in the chart; they are not summarised.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type { FestimExport, FestimState, FestimSubdomain } from '../../../../common/festim-state-schema';

/** One row of the Results export summary. */
export interface FestimExportSummaryRow {
    /** Authoring export id. */
    exportId: number;
    /** Export kind as authored (`SurfaceFlux`, `TotalVolume`, ...). */
    kind: string;
    /** Human-readable row title: the export name, otherwise the kind label. */
    label: string;
    /** Value unit for the kind, when the kind has a known unit. */
    unit?: string;
    /** Written CSV filename. */
    filename?: string;
    /** Last finite value in the file. */
    latest?: number;
    /** Smallest finite value in the file. */
    min?: number;
    /** Largest finite value in the file. */
    max?: number;
    /** Number of data rows that carry at least one finite value. */
    rows: number;
    /** Resolved surface/volume name, or the filename fallback for an unnamed target. */
    target?: string;
    /** Absolute run artifact path used by the open action. */
    path?: string;
}

/** One run CSV artifact read from the working directory. */
export interface FestimSummaryCsvSource {
    /** Absolute artifact path. */
    path: string;
    /** Full file text; unreadable files are omitted by the caller. */
    csv: string;
}

/** Input for {@link summarizeExportCsv}. */
export interface FestimExportCsvInput {
    exportId: number;
    kind: string;
    filename?: string;
    target?: string;
    csv: string;
}

const SURFACE_TARGET_KINDS = new Set(['surfaceflux', 'totalsurface', 'averagesurface', 'maximumsurface', 'minimumsurface']);

const VOLUME_TARGET_KINDS = new Set([
    'totalvolume',
    'averagevolume',
    'maximumvolume',
    'minimumvolume',
    'customquantity',
    'customfieldexport',
    'reactionrateexport',
    'speciesexport'
]);

const PROFILE_KINDS = new Set(['profile1d', 'profile']);

/** Legacy/run-generator aliases mapped onto the canonical export kinds. */
const KIND_ALIASES: Record<string, string> = {
    maxvolume: 'maximumvolume',
    minvolume: 'minimumvolume',
    maxsurface: 'maximumsurface',
    minsurface: 'minimumsurface',
    custom: 'customquantity',
    customfield: 'customfieldexport',
    reactionrate: 'reactionrateexport',
    species: 'speciesexport',
    gaspressureexport: 'gaspressure'
};

const KIND_LABELS: Record<string, string> = {
    totalvolume: 'Total volume',
    averagevolume: 'Average volume',
    maximumvolume: 'Maximum volume',
    minimumvolume: 'Minimum volume',
    surfaceflux: 'Surface flux',
    totalsurface: 'Total surface',
    averagesurface: 'Average surface',
    maximumsurface: 'Maximum surface',
    minimumsurface: 'Minimum surface',
    customquantity: 'Custom quantity',
    customfieldexport: 'Custom field',
    reactionrateexport: 'Reaction rate',
    speciesexport: 'Species field',
    temperatureexport: 'Temperature field',
    gaspressure: 'Gas pressure',
    profile1d: '1D profile'
};

const KIND_UNITS: Record<string, string> = {
    surfaceflux: 'particles/m²/s',
    totalvolume: 'atoms',
    averagevolume: 'atoms/m³',
    maximumvolume: 'atoms/m³',
    minimumvolume: 'atoms/m³',
    totalsurface: 'atoms (surface integral)',
    averagesurface: 'atoms/m²',
    maximumsurface: 'atoms/m²',
    minimumsurface: 'atoms/m²',
    gaspressure: 'Pa'
};

/** Strip separators and casing so authored kinds compare consistently. */
function normalizeExportKind(kind: string): string {
    const normalized = kind
        .toLowerCase()
        .replace(/[\s_-]+/g, '')
        .trim();
    return KIND_ALIASES[normalized] ?? normalized;
}

/** Whether a kind writes a profile series that the Results chart owns. */
export function isProfileExportKind(kind: string): boolean {
    return PROFILE_KINDS.has(normalizeExportKind(kind));
}

/** Human-readable label for an export kind. */
export function summaryLabelForKind(kind: string): string {
    const normalized = normalizeExportKind(kind);
    const known = KIND_LABELS[normalized];
    if (known !== undefined) {
        return known;
    }
    const spaced = kind
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .trim();
    return spaced.length > 0 ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : kind;
}

/** Value unit for an export kind, or `undefined` for user-defined quantities. */
export function summaryUnitForKind(kind: string): string | undefined {
    return KIND_UNITS[normalizeExportKind(kind)];
}

/**
 * Format a summary value compactly: plain decimals between `1e-3` and `1e4`,
 * trimmed scientific notation outside it. `undefined` renders an em dash.
 */
export function formatSummaryNumber(value: number | undefined): string {
    if (value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    if (value === 0) {
        return '0';
    }
    const magnitude = Math.abs(value);
    if (magnitude >= 1e-3 && magnitude < 1e4) {
        return String(Number(value.toPrecision(3)));
    }
    const [mantissa, exponent] = value.toExponential(2).split('e');
    const trimmed = mantissa.replace(/\.?0+$/, '');
    return `${trimmed === '' || trimmed === '-' ? '0' : trimmed}e${exponent}`;
}

/** Strip quotes and whitespace from one parsed CSV cell. */
function cleanCsvCell(cell: string): string {
    const trimmed = cell.trim();
    return trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1).trim() : trimmed;
}

/** Split a CSV line on comma/semicolon/tab, falling back to whitespace. */
function splitCsvLine(line: string): string[] {
    const cells = line.split(/[,;\t]/);
    if (cells.length > 1) {
        return cells.map(cleanCsvCell);
    }
    return line.trim().split(/\s+/).map(cleanCsvCell);
}

/** Parse the finite value cells of one numeric CSV row. */
function parseCsvRow(line: string): number[] | undefined {
    const cells = splitCsvLine(line);
    if (cells.length < 2) {
        return undefined;
    }
    const time = Number(cells[0]);
    if (!Number.isFinite(time)) {
        return undefined;
    }
    const values: number[] = [];
    for (let index = 1; index < cells.length; index += 1) {
        const cell = cells[index];
        if (cell.length === 0) {
            continue;
        }
        const value = Number(cell);
        if (Number.isFinite(value)) {
            values.push(value);
        }
    }
    return values.length > 0 ? values : undefined;
}

/**
 * Summarise one derived CSV: last finite value, finite range, and data-row
 * count. Headers, blank lines, malformed rows, and non-finite cells are
 * skipped. Returns `undefined` when no finite sample exists.
 */
export function summarizeCsvValues(csv: string): { latest: number; min: number; max: number; rows: number } | undefined {
    if (typeof csv !== 'string' || csv.trim().length === 0) {
        return undefined;
    }
    let latest: number | undefined;
    let min: number | undefined;
    let max: number | undefined;
    let rows = 0;
    for (const rawLine of csv.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line.length === 0) {
            continue;
        }
        const parsed = parseCsvRow(line);
        if (parsed === undefined) {
            continue;
        }
        rows += 1;
        for (const value of parsed) {
            latest = value;
            min = min === undefined ? value : Math.min(min, value);
            max = max === undefined ? value : Math.max(max, value);
        }
    }
    if (latest === undefined || min === undefined || max === undefined || rows === 0) {
        return undefined;
    }
    return { latest, min, max, rows };
}

/**
 * Summarise one export CSV. Profile exports return `undefined` because the
 * chart already renders their series; malformed and empty CSVs do too.
 */
export function summarizeExportCsv(input: FestimExportCsvInput): FestimExportSummaryRow | undefined {
    if (isProfileExportKind(input.kind)) {
        return undefined;
    }
    const stats = summarizeCsvValues(input.csv);
    if (stats === undefined) {
        return undefined;
    }
    return {
        exportId: input.exportId,
        kind: input.kind,
        label: summaryLabelForKind(input.kind),
        unit: summaryUnitForKind(input.kind),
        filename: input.filename,
        latest: stats.latest,
        min: stats.min,
        max: stats.max,
        rows: stats.rows,
        target: input.target
    };
}

/** Read a non-zero integer id from an optional schema field. */
function subdomainId(value: number | undefined): number | undefined {
    return value !== undefined && Number.isInteger(value) && value !== 0 ? value : undefined;
}

/**
 * Resolve the surface/volume name an export targets. Authored ids resolve in
 * their namespace (surface exports may reference a volume id, matching the run
 * generator); without an id the generator's first-subdomain default applies.
 * Returns `undefined` when the target has no authored name.
 */
export function resolveExportTargetName(
    subdomains: readonly FestimSubdomain[],
    exportEntry: Pick<FestimExport, 'kind' | 'volumeId' | 'subdomainId' | 'surfaceId'>
): string | undefined {
    const normalized = normalizeExportKind(exportEntry.kind);
    const volumes = subdomains.filter((subdomain) => subdomain.kind === 'volume');
    const surfaces = subdomains.filter((subdomain) => subdomain.kind === 'surface');
    let target: FestimSubdomain | undefined;
    if (SURFACE_TARGET_KINDS.has(normalized)) {
        const id = subdomainId(exportEntry.surfaceId) ?? subdomainId(exportEntry.subdomainId);
        target =
            id !== undefined
                ? (surfaces.find((subdomain) => subdomain.id === id) ?? volumes.find((subdomain) => subdomain.id === id))
                : (surfaces[0] ?? volumes[0]);
    } else if (VOLUME_TARGET_KINDS.has(normalized)) {
        const id = subdomainId(exportEntry.volumeId) ?? subdomainId(exportEntry.subdomainId);
        target = id !== undefined ? volumes.find((subdomain) => subdomain.id === id) : volumes[0];
    }
    const name = target?.name?.trim();
    return name !== undefined && name.length > 0 ? name : undefined;
}

/** Whether the export kind has a surface/volume target at all. */
function hasTargetNamespace(kind: string): boolean {
    const normalized = normalizeExportKind(kind);
    return SURFACE_TARGET_KINDS.has(normalized) || VOLUME_TARGET_KINDS.has(normalized);
}

/** Basename that tolerates both POSIX and Windows separators. */
function sourceBasename(sourcePath: string): string {
    const normalized = sourcePath.replace(/\\/g, '/');
    const index = normalized.lastIndexOf('/');
    return index >= 0 ? normalized.slice(index + 1) : normalized;
}

/**
 * Default CSV names written when an export does not author a filename. The
 * run-path and preview generators use different defaults, so both are listed.
 */
function defaultExportCsvNames(exportEntry: FestimExport): string[] {
    const id = exportEntry.id;
    switch (normalizeExportKind(exportEntry.kind)) {
        case 'totalvolume':
            return [`total_volume_${id}.csv`, 'inventory.csv'];
        case 'averagevolume':
            return [`average_volume_${id}.csv`, 'average.csv'];
        case 'maximumvolume':
            return [`maximum_volume_${id}.csv`, 'maximum.csv'];
        case 'minimumvolume':
            return [`minimum_volume_${id}.csv`, 'minimum.csv'];
        case 'surfaceflux':
            return [`surface_flux_${id}.csv`, 'surface_flux.csv'];
        case 'totalsurface':
            return [`total_surface_${id}.csv`, 'total_surface.csv'];
        case 'averagesurface':
            return [`average_surface_${id}.csv`, 'average_surface.csv'];
        case 'maximumsurface':
            return [`maximum_surface_${id}.csv`, 'maximum_surface.csv'];
        case 'minimumsurface':
            return [`minimum_surface_${id}.csv`, 'minimum_surface.csv'];
        case 'customquantity':
            return [`custom_quantity_${id}.csv`, 'custom.csv'];
        case 'gaspressure':
            return ['gas_pressure.csv'];
        default:
            return [];
    }
}

/** All basenames a run CSV can use for one export. */
function exportCsvBasenames(exportEntry: FestimExport): string[] {
    const filename = exportEntry.filename?.trim();
    if (filename !== undefined && filename.length > 0) {
        return [sourceBasename(filename)];
    }
    return defaultExportCsvNames(exportEntry);
}

/** Whether a run CSV filename belongs to an authored export. */
function matchesExport(exportEntry: FestimExport, sourcePath: string): boolean {
    const filename = sourceBasename(sourcePath).toLowerCase();
    return exportCsvBasenames(exportEntry).some((candidate) => candidate.toLowerCase() === filename);
}

/** Resolve the authored export that writes one run CSV artifact, if any. */
export function findFestimExportForCsv(exports: readonly FestimExport[], sourcePath: string): FestimExport | undefined {
    return exports.find((exportEntry) => matchesExport(exportEntry, sourcePath));
}

/**
 * Build the Results summary from run CSV sources and the authored exports.
 * Each source is consumed at most once, in export order. Profile CSVs and
 * files without an authored export are ignored, so the chart keeps its own
 * series and unrelated working-directory files never appear. Target names
 * resolve from `state.subdomains`; an unnamed target falls back to the CSV
 * filename. Returns rows in export order.
 */
export function buildFestimExportSummary(
    state: Pick<FestimState, 'subdomains' | 'exports'>,
    sources: readonly FestimSummaryCsvSource[]
): FestimExportSummaryRow[] {
    const remaining = sources.filter(
        (source) => sourceBasename(source.path).toLowerCase().endsWith('.csv') && typeof source.csv === 'string'
    );
    const rows: FestimExportSummaryRow[] = [];
    for (const exportEntry of state.exports) {
        if (isProfileExportKind(exportEntry.kind)) {
            continue;
        }
        const matchIndex = remaining.findIndex((source) => matchesExport(exportEntry, source.path));
        if (matchIndex < 0) {
            continue;
        }
        const source = remaining.splice(matchIndex, 1)[0];
        const filename = sourceBasename(source.path);
        const resolvedTarget = resolveExportTargetName(state.subdomains, exportEntry);
        const target = resolvedTarget ?? (hasTargetNamespace(exportEntry.kind) ? filename : undefined);
        const summary = summarizeExportCsv({
            exportId: exportEntry.id,
            kind: exportEntry.kind,
            filename,
            target,
            csv: source.csv
        });
        if (summary === undefined) {
            continue;
        }
        const name = exportEntry.name?.trim();
        rows.push({
            ...summary,
            label: name !== undefined && name.length > 0 ? name : summary.label,
            path: source.path
        });
    }
    return rows;
}
