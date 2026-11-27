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
 * Pure conservation/balance model for the Results tab.
 *
 * FESTIM's `TotalVolume` derived export is the field integral over a volume
 * subdomain (the inventory `N`, in particles), and `SurfaceFlux` integrates
 * `-D grad(c) . n + c v . n` over a surface with `n` the outward facet normal.
 * A positive `SurfaceFlux` therefore leaves the domain. Results integrates the
 * exported flux over the overlapping time window and compares
 *
 *     residual = N(t_end) - N(t_start) + integral(J_out dt)
 *
 * where `J_out` is the exported outward flux. `checked` requires both exports,
 * complete volume/surface coverage, a positive common window, and no
 * volumetric sources, traps, or reactions that move the selected species.
 * Any missing, malformed, non-finite, or incomplete term is reported
 * explicitly; values are never zero-filled and a partial case is never called
 * conserved.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type { FestimExport, FestimState, FestimSubdomain } from '../../../../common/festim-state-schema';

/** Balance tolerance in percent of the larger exported term. */
export const CONSERVATION_TOLERANCE_PERCENT = 5;

/** Formula shown verbatim by Results, the report, and the tests. */
export const CONSERVATION_FORMULA = 'residual = [N(t_end) - N(t_start)] + integral(J_out dt)';

/** Sign convention of FESTIM's `SurfaceFlux` export. */
export const CONSERVATION_SIGN_CONVENTION =
    'FESTIM SurfaceFlux is positive outward: J_out = -D grad(c) . n + c v . n with n the outward facet normal. ' +
    'A closed, source-free case therefore has residual ~ 0; a negative residual means more inventory left the domain than the exported flux accounts for, and a positive residual means less.';

/** One run CSV artifact read from the working directory. */
export interface FestimConservationCsvSource {
    /** Absolute artifact path used only for matching; never reported. */
    path: string;
    /** Full file text. */
    csv: string;
}

/** Species and optional surface selected in the Conservation card. */
export interface FestimConservationSelection {
    /** Selected species id; defaults to the first species with an exported term. */
    speciesId?: number;
    /** Selected surface id; omit to include every exported surface for the species. */
    surfaceId?: number;
}

/** Status of the balance card. */
export type FestimConservationStatus = 'checked' | 'partial' | 'unavailable';

/** One finite point of a derived CSV column. */
export interface FestimConservationPoint {
    /** Export time (s). */
    t: number;
    /** Finite exported value. */
    value: number;
}

/** One parsed derived-CSV value column. */
export interface FestimConservationSeries {
    /** Finite samples in file order. */
    points: FestimConservationPoint[];
    /** Zero-based selected value column (the time column is not counted). */
    column: number;
    /** Number of value columns in the file. */
    columns: number;
    /** Header cell of the selected column, when the file has a header. */
    header?: string;
}

/** Result of parsing one derived CSV. */
export interface FestimConservationCsvResult {
    /** Parsed series when at least one finite sample exists. */
    series?: FestimConservationSeries;
    /** Explicit malformed, ambiguous, or non-finite data findings. */
    issues: string[];
}

/** Options for {@link parseConservationSeries}. */
export interface FestimConservationCsvOptions {
    /** Zero-based value column; required when the file has more than one value column and no header hint matches. */
    column?: number;
    /** Header substrings (species name, `surface 2`, `volume 1`) used to pick one value column. */
    headerHints?: readonly string[];
}

/** One authored export consumed by the balance. */
export interface FestimConservationExportSummary {
    /** Authoring export id. */
    exportId: number;
    /** Export kind. */
    kind: 'TotalVolume' | 'SurfaceFlux';
    /** CSV basename, when a run artifact matched. */
    filename?: string;
    /** Resolved volume/surface name, otherwise the filename or a label. */
    target?: string;
    /** Finite samples read from the selected column. */
    samples: number;
    /** Whether the series contributed to the computed term. */
    included: boolean;
    /** Per-file data findings. */
    issues: string[];
}

/** One selectable species. */
export interface FestimConservationSpeciesOption {
    id: number;
    name: string;
}

/** One selectable surface. */
export interface FestimConservationSurfaceOption {
    id: number;
    name: string;
}

/** One side of the balance (inventory or surface flux). */
export interface FestimConservationTerm {
    /** Contributing CSV basenames. */
    files: string[];
    /** Finite samples across the contributing series. */
    samples: number;
    /** First contributing time (s). */
    timeStart?: number;
    /** Last contributing time (s). */
    timeEnd?: number;
}

/** Complete balance card model. */
export interface FestimConservationResult {
    /** Card status; only `checked` can carry a tolerance warning. */
    status: FestimConservationStatus;
    /** Selected species, when one has an exported term. */
    species?: FestimConservationSpeciesOption;
    /** Explicitly selected surface; undefined means every exported surface. */
    surface?: FestimConservationSurfaceOption;
    /** Formula with the documented sign convention. */
    formula: string;
    /** Long-form sign convention shown under the formula. */
    signConvention: string;
    /** Common time window used by both terms. */
    window?: { start: number; end: number };
    /** `N(t_end) - N(t_start)` in particles. */
    inventoryDelta?: number;
    /** Trapezoidal integral of the exported outward flux in particles. */
    cumulativeSurface?: number;
    /** `inventoryDelta + cumulativeSurface`. */
    residual?: number;
    /** `residual / max(|inventoryDelta|, |cumulativeSurface|)`; undefined for a zero scale. */
    relativeResidual?: number;
    /** Warning threshold in percent. */
    tolerancePercent: number;
    /** Whether a checked balance exceeds the tolerance. */
    exceedsTolerance: boolean;
    /** Terms that are absent, outside coverage, or change inventory without an export. */
    missingTerms: string[];
    /** Malformed, non-finite, ambiguous, or missing run data. */
    dataIssues: string[];
    /** Windows, summed exports, and zero-flux assumptions worth showing. */
    notes: string[];
    /** Inventory-side export summaries. */
    inventoryExports: FestimConservationExportSummary[];
    /** Surface-side export summaries. */
    surfaceExports: FestimConservationExportSummary[];
    /** Inventory-side contributing term summary. */
    inventory: FestimConservationTerm;
    /** Surface-side contributing term summary. */
    surfaceTerm: FestimConservationTerm;
    /** Species offered by the card. */
    speciesOptions: FestimConservationSpeciesOption[];
    /** Surfaces offered by the card for the selected species. */
    surfaceOptions: FestimConservationSurfaceOption[];
    /** Whether a TotalVolume export exists for the selected species. */
    hasInventoryExport: boolean;
    /** Whether a SurfaceFlux export exists for the selected species. */
    hasSurfaceExport: boolean;
}

const VOLUME_KIND = 'totalvolume';
const SURFACE_KIND = 'surfaceflux';
const THERMAL_BC_KINDS = new Set(['fixed-temperature', 'heat-flux']);

/** Normalize an authored kind for comparisons. */
function normalizeKind(kind: string): string {
    return kind
        .toLowerCase()
        .replace(/[\s_-]+/g, '')
        .trim();
}

/** Basename that tolerates POSIX and Windows separators. */
function basename(value: string): string {
    const normalized = value.replace(/\\/g, '/');
    const index = normalized.lastIndexOf('/');
    return normalized.slice(index + 1);
}

/** Positive integer id, otherwise undefined. */
function integerId(value: number | undefined): number | undefined {
    return value !== undefined && Number.isInteger(value) && value !== 0 ? value : undefined;
}

/** Deduplicate strings while keeping first-seen order. */
function uniqueStrings(values: readonly string[]): string[] {
    return [...new Set(values)];
}

/** Human label for a subdomain. */
function subdomainLabel(subdomain: FestimSubdomain | undefined, id: number): string {
    const name = subdomain?.name?.trim();
    return name !== undefined && name.length > 0 ? `${name} (id ${id})` : `id ${id}`;
}

/** Short display name for a surface option; the id is appended by the consumer. */
function surfaceDisplayName(state: FestimState, id: number): string {
    const name = state.subdomains.find((entry) => entry.id === id)?.name?.trim();
    return name !== undefined && name.length > 0 ? name : `Surface ${id}`;
}

/** Label for an authored export. */
function exportLabel(exportEntry: FestimExport): string {
    const name = exportEntry.name?.trim();
    return name !== undefined && name.length > 0 ? name : `export ${exportEntry.id}`;
}

/** Whether an export uses the canonical kind (aliases included). */
function isKind(exportEntry: FestimExport, kind: typeof VOLUME_KIND | typeof SURFACE_KIND): boolean {
    return normalizeKind(exportEntry.kind) === kind;
}

/** Default and authored CSV basenames for a balance export. */
function exportCsvNames(exportEntry: FestimExport): string[] {
    const filename = exportEntry.filename?.trim();
    if (filename !== undefined && filename.length > 0) {
        return [basename(filename)];
    }
    if (isKind(exportEntry, VOLUME_KIND)) {
        return [`total_volume_${exportEntry.id}.csv`, 'inventory.csv'];
    }
    return [`surface_flux_${exportEntry.id}.csv`, 'surface_flux.csv'];
}

/** Whether a source filename belongs to an authored balance export. */
function matchesExport(exportEntry: FestimExport, sourcePath: string): boolean {
    const filename = basename(sourcePath).toLowerCase();
    return exportCsvNames(exportEntry).some((candidate) => candidate.toLowerCase() === filename);
}

/** Strip a single pair of surrounding CSV quotes. */
function stripQuotes(cell: string): string {
    const trimmed = cell.trim();
    return trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1).trim() : trimmed;
}

/** Split one CSV line with quote support; whitespace is a fallback delimiter. */
function splitCsvLine(line: string, delimiter: string): string[] {
    if (delimiter === ' ') {
        return line.trim().split(/\s+/).map(stripQuotes);
    }
    const cells: string[] = [];
    let cell = '';
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
        const character = line[index];
        if (quoted) {
            if (character === '"') {
                if (line[index + 1] === '"') {
                    cell += '"';
                    index += 1;
                } else {
                    quoted = false;
                }
            } else {
                cell += character;
            }
        } else if (character === '"') {
            quoted = true;
        } else if (character === delimiter) {
            cells.push(stripQuotes(cell));
            cell = '';
        } else {
            cell += character;
        }
    }
    cells.push(stripQuotes(cell));
    return cells;
}

/** Detect the delimiter of the first non-empty line. */
function detectDelimiter(line: string): string {
    if (line.includes(',')) {
        return ',';
    }
    if (line.includes(';')) {
        return ';';
    }
    if (line.includes('\t')) {
        return '\t';
    }
    return ' ';
}

/** Parse a finite number from one cell; empty and non-finite values stay undefined. */
function parseFiniteCell(cell: string): number | undefined {
    if (cell.length === 0) {
        return undefined;
    }
    const value = Number(cell);
    return Number.isFinite(value) ? value : undefined;
}

interface ParsedCsvRow {
    line: number;
    time: number;
    values: Array<number | undefined>;
}

interface ParsedCsvTable {
    header?: string[];
    rows: ParsedCsvRow[];
    issues: string[];
    columnCount: number;
}

/** Parse a derived CSV table without inventing values. */
function parseCsvTable(csv: string): ParsedCsvTable {
    const issues: string[] = [];
    const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/);
    let headerLine: string | undefined;
    let header: string[] | undefined;
    let startIndex = -1;
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index].trim();
        if (line.length > 0) {
            headerLine = line;
            startIndex = index;
            break;
        }
    }
    if (headerLine === undefined || startIndex < 0) {
        return { rows: [], issues: ['CSV is empty.'], columnCount: 0 };
    }
    const delimiter = detectDelimiter(headerLine);
    const firstCells = splitCsvLine(headerLine, delimiter);
    const firstCellNumber = parseFiniteCell(firstCells[0] ?? '');
    if (firstCellNumber === undefined) {
        header = firstCells;
    }
    const headerCount = header !== undefined ? header.length : firstCells.length;
    const rows: ParsedCsvRow[] = [];
    let columnCount = header !== undefined ? Math.max(0, headerCount - 1) : Math.max(0, headerCount - 1);
    for (let index = startIndex; index < lines.length; index += 1) {
        const line = lines[index].trim();
        if (line.length === 0) {
            continue;
        }
        if (headerLine !== undefined && header !== undefined && line === headerLine) {
            // Repeated per-rank headers are a known writer artifact, not data.
            continue;
        }
        const cells = splitCsvLine(line, delimiter);
        const lineNumber = index + 1;
        if (cells.length < 2) {
            issues.push(`line ${lineNumber}: expected a time and at least one value cell.`);
            continue;
        }
        if (header !== undefined && cells.length !== header.length) {
            issues.push(`line ${lineNumber}: found ${cells.length} columns but the header has ${header.length}.`);
            continue;
        }
        if (header === undefined && columnCount === 0) {
            columnCount = cells.length - 1;
        }
        if (header === undefined && cells.length - 1 !== columnCount) {
            issues.push(`line ${lineNumber}: found ${cells.length - 1} value columns but the first row has ${columnCount}.`);
            continue;
        }
        const timeCell = cells[0] ?? '';
        if (timeCell.length === 0) {
            issues.push(`line ${lineNumber}: the time cell is empty.`);
            continue;
        }
        const time = Number(timeCell);
        if (!Number.isFinite(time)) {
            issues.push(`line ${lineNumber}: the time cell "${timeCell}" is not a finite number.`);
            continue;
        }
        const values: Array<number | undefined> = [];
        for (let column = 1; column < cells.length; column += 1) {
            values.push(parseFiniteCell(cells[column] ?? ''));
        }
        rows.push({ line: lineNumber, time, values });
    }
    if (rows.length === 0) {
        issues.push('CSV has no finite data rows.');
    }
    if (columnCount < 1) {
        issues.push('CSV has no value column.');
    }
    return { header, rows, issues, columnCount };
}

/** Match a header against a hint with token boundaries (so `surface 1` does not match `surface 10`). */
function headerMatchesHint(header: string, hint: string): boolean {
    const escaped = hint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(header);
}

/** Pick one value column from a parsed table. */
function selectColumn(table: ParsedCsvTable, options: FestimConservationCsvOptions): { column?: number; issues: string[] } {
    const issues: string[] = [];
    if (table.columnCount < 1) {
        return { issues: ['CSV has no value column.'] };
    }
    if (options.column !== undefined) {
        if (!Number.isInteger(options.column) || options.column < 0 || options.column >= table.columnCount) {
            return { issues: [`column ${options.column} is outside the ${table.columnCount} value column(s) in the CSV.`] };
        }
        return { column: options.column, issues };
    }
    if (table.columnCount === 1) {
        return { column: 0, issues };
    }
    if (table.header === undefined) {
        return { issues: [`CSV has ${table.columnCount} value columns and no header; choose one column explicitly.`] };
    }
    const headers = table.header.slice(1);
    const hints = (options.headerHints ?? []).map((hint) => hint.trim()).filter((hint) => hint.length > 0);
    if (hints.length === 0) {
        return { issues: [`CSV has ${table.columnCount} value columns; choose one column explicitly.`] };
    }
    const scores = headers.map((header) => hints.filter((hint) => headerMatchesHint(header, hint)).length);
    const best = Math.max(...scores);
    if (best === 0) {
        return { issues: [`CSV has ${table.columnCount} value columns and none matches ${hints.join(', ')}.`] };
    }
    const winners = scores.map((score, index) => (score === best ? index : -1)).filter((index) => index >= 0);
    if (winners.length !== 1) {
        return {
            issues: [
                `CSV has ${winners.length} value columns matching ${hints.join(', ')}; choose one column explicitly instead of guessing.`
            ]
        };
    }
    return { column: winners[0], issues };
}

/**
 * Parse one derived CSV value column. The time column must be finite and
 * monotonically non-decreasing. Empty, NaN, and infinite value cells stay
 * undefined and are reported; they are never replaced by zero.
 */
export function parseConservationSeries(csv: string, options: FestimConservationCsvOptions = {}): FestimConservationCsvResult {
    if (typeof csv !== 'string' || csv.trim().length === 0) {
        return { issues: ['CSV is empty.'] };
    }
    const table = parseCsvTable(csv);
    const issues = [...table.issues];
    const selected = selectColumn(table, options);
    issues.push(...selected.issues);
    if (selected.column === undefined) {
        return { issues };
    }
    const column = selected.column;
    const header = table.header?.[column + 1];
    const label = header !== undefined ? `column "${header}"` : `value column ${column + 1}`;
    const points: FestimConservationPoint[] = [];
    const nonFiniteTimes: number[] = [];
    let missingValues = 0;
    for (const row of table.rows) {
        const value = row.values[column];
        if (value === undefined) {
            missingValues += 1;
            nonFiniteTimes.push(row.time);
            continue;
        }
        points.push({ t: row.time, value });
    }
    if (missingValues > 0) {
        const times = nonFiniteTimes
            .slice(0, 4)
            .map((time) => `t=${time}`)
            .join(', ');
        const suffix = nonFiniteTimes.length > 4 ? `, ... (${nonFiniteTimes.length - 4} more)` : '';
        issues.push(
            `${label}: ${missingValues} empty or non-finite value${missingValues === 1 ? '' : 's'} (${times}${suffix}); values are not zero-filled.`
        );
    }
    if (points.length < 2) {
        issues.push(`${label}: needs at least two finite samples to integrate.`);
        return { series: points.length > 0 ? { points, column, columns: table.columnCount, header } : undefined, issues };
    }
    for (let index = 1; index < points.length; index += 1) {
        if (points[index].t <= points[index - 1].t) {
            issues.push(
                `${label}: time does not increase at t=${points[index - 1].t} -> ${points[index].t}; cannot integrate unambiguously.`
            );
            break;
        }
    }
    return { series: { points, column, columns: table.columnCount, header }, issues };
}

/** First and last time of one series. */
function seriesRange(points: readonly FestimConservationPoint[]): { start: number; end: number } | undefined {
    if (points.length < 2) {
        return undefined;
    }
    return { start: points[0].t, end: points[points.length - 1].t };
}

/** Linear interpolation at `t`; exact endpoint values win. */
function interpolate(points: readonly FestimConservationPoint[], t: number): number | undefined {
    if (points.length === 0 || t < points[0].t || t > points[points.length - 1].t) {
        return undefined;
    }
    if (t === points[0].t) {
        return points[0].value;
    }
    const last = points[points.length - 1];
    if (t === last.t) {
        return last.value;
    }
    let low = 0;
    let high = points.length - 1;
    while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (points[middle].t <= t) {
            low = middle;
        } else {
            high = middle;
        }
    }
    const left = points[low];
    const right = points[high];
    const span = right.t - left.t;
    if (span === 0) {
        return left.value;
    }
    return left.value + ((right.value - left.value) * (t - left.t)) / span;
}

/** Trapezoidal integral of one series over `[start, end]`. */
function integrate(points: readonly FestimConservationPoint[], start: number, end: number): number | undefined {
    if (points.length < 2 || end <= start) {
        return undefined;
    }
    let total = 0;
    let previousTime = start;
    let previousValue = interpolate(points, start);
    if (previousValue === undefined) {
        return undefined;
    }
    for (const point of points) {
        if (point.t <= start) {
            continue;
        }
        if (point.t >= end) {
            break;
        }
        total += ((previousValue + point.value) / 2) * (point.t - previousTime);
        previousTime = point.t;
        previousValue = point.value;
    }
    const endValue = interpolate(points, end);
    if (endValue === undefined) {
        return undefined;
    }
    total += ((previousValue + endValue) / 2) * (end - previousTime);
    return total;
}

/** Source bookkeeping while one export is matched to one CSV. */
interface MatchedExport {
    summary: FestimConservationExportSummary;
    series?: FestimConservationSeries;
    issues: string[];
}

/** Choose the first unused source whose basename matches the export. */
function matchSource(
    exportEntry: FestimExport,
    sources: readonly FestimConservationCsvSource[],
    used: Set<number>
): FestimConservationCsvSource | undefined {
    const index = sources.findIndex((source, sourceIndex) => !used.has(sourceIndex) && matchesExport(exportEntry, source.path));
    if (index < 0) {
        return undefined;
    }
    used.add(index);
    return sources[index];
}

/** Header hints for one balance export. */
function headerHintsForExport(state: FestimState, exportEntry: FestimExport): string[] {
    const species = state.species.find((entry) => entry.id === exportEntry.speciesId);
    const hints: string[] = [];
    if (species !== undefined && species.name.trim().length > 0) {
        hints.push(species.name.trim());
    }
    if (isKind(exportEntry, SURFACE_KIND)) {
        const surfaceId = integerId(exportEntry.surfaceId) ?? integerId(exportEntry.subdomainId);
        if (surfaceId !== undefined) {
            hints.push(`surface ${surfaceId}`);
        }
    } else {
        const volumeId = integerId(exportEntry.volumeId) ?? integerId(exportEntry.subdomainId);
        if (volumeId !== undefined) {
            hints.push(`volume ${volumeId}`);
        }
    }
    return hints;
}

/** Match and parse one authored export. */
function readExport(
    state: FestimState,
    exportEntry: FestimExport,
    kind: 'TotalVolume' | 'SurfaceFlux',
    sources: readonly FestimConservationCsvSource[],
    used: Set<number>,
    target?: string
): MatchedExport {
    const source = matchSource(exportEntry, sources, used);
    if (source === undefined) {
        const names = exportCsvNames(exportEntry);
        return {
            summary: { exportId: exportEntry.id, kind, target, samples: 0, included: false, issues: [] },
            issues: [`${exportLabel(exportEntry)}: no run CSV matched ${names.join(' or ')}.`]
        };
    }
    const filename = basename(source.path);
    const parsed = parseConservationSeries(source.csv, { headerHints: headerHintsForExport(state, exportEntry) });
    const issues = parsed.issues.map((issue) => `${filename}: ${issue}`);
    return {
        summary: {
            exportId: exportEntry.id,
            kind,
            filename,
            target,
            samples: parsed.series?.points.length ?? 0,
            included: false,
            issues
        },
        series: parsed.series,
        issues
    };
}

/** Expected volume ids for a selected species. */
function expectedVolumeIds(state: FestimState, speciesId: number): number[] {
    const species = state.species.find((entry) => entry.id === speciesId);
    const restricted = (species?.subdomains ?? []).map((id) => integerId(id)).filter((id): id is number => id !== undefined);
    if (restricted.length > 0) {
        return [...new Set(restricted)];
    }
    return state.subdomains.filter((subdomain) => subdomain.kind === 'volume').map((subdomain) => subdomain.id);
}

/** Expected surface ids: surfaces carrying a particle boundary condition for the species. */
function expectedSurfaceIds(state: FestimState, speciesId: number): number[] {
    const surfaceIds = new Set<number>();
    for (const bc of state.boundaryConditions ?? []) {
        if (THERMAL_BC_KINDS.has(bc.kind)) {
            continue;
        }
        const reactantIds = [...(bc.reactantIds ?? []), ...(bc.speciesIds ?? [])];
        const applies = bc.speciesId === undefined || bc.speciesId === speciesId || reactantIds.includes(speciesId);
        if (!applies) {
            continue;
        }
        const id = integerId(bc.surfaceId) ?? integerId(bc.subdomainId);
        if (id !== undefined) {
            surfaceIds.add(id);
        }
    }
    return [...surfaceIds];
}

/** Volumetric terms that change inventory without an exported balance term. */
function nonConservativeTerms(state: FestimState, speciesId: number): string[] {
    const terms: string[] = [];
    for (const source of state.sources ?? []) {
        if (source.kind !== 'particle') {
            continue;
        }
        const id = integerId(source.speciesId);
        if (id === undefined || id === speciesId) {
            terms.push(`Particle source ${source.name?.trim() || `#${source.id}`} (volumetric source, no exported term)`);
        }
    }
    for (const trap of state.traps ?? []) {
        const id = integerId(trap.mobileSpeciesId);
        if (id === undefined || id === speciesId) {
            terms.push(`Trap ${trap.name?.trim() || `#${trap.id}`} (trap exchange, no exported term)`);
        }
    }
    for (const reaction of state.reactions ?? []) {
        const ids = [
            ...(reaction.reactants ?? []),
            ...(reaction.reactantIds ?? []),
            ...(reaction.products ?? []),
            ...(reaction.productIds ?? []),
            reaction.reactantId,
            reaction.productId,
            ...Object.values(reaction.argToSpecies ?? {})
        ].filter((id): id is number => id !== undefined && Number.isInteger(id));
        if (ids.includes(speciesId)) {
            terms.push(`Reaction ${reaction.name?.trim() || `#${reaction.id}`} (volumetric source/sink, no exported term)`);
        }
    }
    return uniqueStrings(terms);
}

/** Summed samples and time range of one side. */
function termSummary(series: readonly FestimConservationSeries[], files: readonly string[]): FestimConservationTerm {
    const starts: number[] = [];
    const ends: number[] = [];
    let samples = 0;
    for (const entry of series) {
        const range = seriesRange(entry.points);
        if (range !== undefined) {
            starts.push(range.start);
            ends.push(range.end);
        }
        samples += entry.points.length;
    }
    return {
        files: uniqueStrings(files),
        samples,
        ...(starts.length > 0 ? { timeStart: Math.min(...starts) } : {}),
        ...(ends.length > 0 ? { timeEnd: Math.max(...ends) } : {})
    };
}

/**
 * Build the balance model from the authored exports, run CSV sources, and case
 * state. One species is selected at a time; the surface selection is optional
 * and defaults to every exported surface for that species.
 */
export function buildFestimConservation(
    state: FestimState,
    sources: readonly FestimConservationCsvSource[],
    selection: FestimConservationSelection = {}
): FestimConservationResult {
    const volumeExports = state.exports.filter((exportEntry) => isKind(exportEntry, VOLUME_KIND));
    const fluxExports = state.exports.filter((exportEntry) => isKind(exportEntry, SURFACE_KIND));
    const speciesIds = new Set<number>();
    for (const exportEntry of [...volumeExports, ...fluxExports]) {
        if (integerId(exportEntry.speciesId) !== undefined) {
            speciesIds.add(exportEntry.speciesId as number);
        }
    }
    const speciesOptions = state.species
        .filter((species) => speciesIds.has(species.id))
        .map((species) => ({ id: species.id, name: species.name?.trim() || `Species ${species.id}` }));
    const selectedSpecies = speciesOptions.find((species) => species.id === selection.speciesId) ?? speciesOptions[0];
    const selectedSurfaceId = integerId(selection.surfaceId);
    const missingTerms: string[] = [];
    const dataIssues: string[] = [];
    const notes: string[] = [];
    const usedSources = new Set<number>();

    if (selectedSpecies === undefined) {
        return {
            status: 'unavailable',
            formula: CONSERVATION_FORMULA,
            signConvention: CONSERVATION_SIGN_CONVENTION,
            tolerancePercent: CONSERVATION_TOLERANCE_PERCENT,
            exceedsTolerance: false,
            missingTerms: [
                ...(volumeExports.length === 0 ? ['TotalVolume inventory export'] : []),
                ...(fluxExports.length === 0 ? ['SurfaceFlux export'] : [])
            ],
            dataIssues: ['No authored TotalVolume or SurfaceFlux export targets a known species.'],
            notes: [],
            inventoryExports: [],
            surfaceExports: [],
            inventory: { files: [], samples: 0 },
            surfaceTerm: { files: [], samples: 0 },
            speciesOptions,
            surfaceOptions: [],
            hasInventoryExport: false,
            hasSurfaceExport: false
        };
    }

    const selectedVolumeExports = volumeExports.filter((exportEntry) => exportEntry.speciesId === selectedSpecies.id);
    const selectedFluxExports = fluxExports.filter((exportEntry) => exportEntry.speciesId === selectedSpecies.id);
    const hasInventoryExport = selectedVolumeExports.length > 0;
    const hasSurfaceExport = selectedFluxExports.length > 0;
    if (!hasInventoryExport) {
        missingTerms.push(`TotalVolume inventory export for ${selectedSpecies.name}`);
    }
    if (!hasSurfaceExport) {
        missingTerms.push(`SurfaceFlux export for ${selectedSpecies.name}`);
    }

    const expectedVolumes = expectedVolumeIds(state, selectedSpecies.id);
    const expectedSurfaces = expectedSurfaceIds(state, selectedSpecies.id);
    const preferredVolume = expectedVolumes[0];
    const inventoryExports: FestimConservationExportSummary[] = [];
    const inventorySeries: FestimConservationSeries[] = [];
    const inventoryFiles: string[] = [];
    const coveredVolumes = new Set<number>();
    const volumeSeen = new Set<number>();
    for (const exportEntry of selectedVolumeExports) {
        const explicitVolume = integerId(exportEntry.volumeId) ?? integerId(exportEntry.subdomainId);
        const targetVolume = explicitVolume ?? preferredVolume;
        const target =
            targetVolume !== undefined
                ? subdomainLabel(
                      state.subdomains.find((entry) => entry.id === targetVolume),
                      targetVolume
                  )
                : undefined;
        const matched = readExport(state, exportEntry, 'TotalVolume', sources, usedSources, target);
        inventoryExports.push(matched.summary);
        if (targetVolume === undefined) {
            dataIssues.push(`${exportLabel(exportEntry)}: no volume target, so no inventory term can be summed.`);
            continue;
        }
        if (expectedVolumes.length > 0 && !expectedVolumes.includes(targetVolume)) {
            notes.push(`${exportLabel(exportEntry)} targets volume ${targetVolume}, outside this species' volume coverage; ignored.`);
            continue;
        }
        coveredVolumes.add(targetVolume);
        if (volumeSeen.has(targetVolume)) {
            dataIssues.push(`More than one TotalVolume export targets volume ${targetVolume}; the inventory is not double-counted.`);
            continue;
        }
        volumeSeen.add(targetVolume);
        if (matched.issues.length > 0 || matched.series === undefined) {
            dataIssues.push(...matched.issues);
            continue;
        }
        matched.summary.included = true;
        inventorySeries.push(matched.series);
        if (matched.summary.filename !== undefined) {
            inventoryFiles.push(matched.summary.filename);
        }
    }
    for (const volumeId of expectedVolumes) {
        if (!coveredVolumes.has(volumeId)) {
            const label = subdomainLabel(
                state.subdomains.find((entry) => entry.id === volumeId),
                volumeId
            );
            missingTerms.push(`TotalVolume inventory on volume ${label}`);
        }
    }

    const surfaceOptions = selectedFluxExports
        .map((exportEntry) => integerId(exportEntry.surfaceId) ?? integerId(exportEntry.subdomainId))
        .filter((id): id is number => id !== undefined)
        .filter((id, index, ids) => ids.indexOf(id) === index)
        .map((id) => ({
            id,
            name: surfaceDisplayName(state, id)
        }));
    const selectedSurface =
        selectedSurfaceId !== undefined ? surfaceOptions.find((surface) => surface.id === selectedSurfaceId) : undefined;
    const selectedSurfaceLabel =
        selectedSurfaceId !== undefined
            ? subdomainLabel(
                  state.subdomains.find((entry) => entry.id === selectedSurfaceId),
                  selectedSurfaceId
              )
            : undefined;
    const targetSurfaceIds = selectedSurfaceId !== undefined ? [selectedSurfaceId] : surfaceOptions.map((surface) => surface.id);
    const surfaceExports: FestimConservationExportSummary[] = [];
    const surfaceSeries: FestimConservationSeries[] = [];
    const surfaceFiles: string[] = [];
    const coveredSurfaces = new Set<number>();
    const surfaceSeen = new Set<number>();
    for (const exportEntry of selectedFluxExports) {
        const targetSurface = integerId(exportEntry.surfaceId) ?? integerId(exportEntry.subdomainId);
        const target =
            targetSurface !== undefined
                ? subdomainLabel(
                      state.subdomains.find((entry) => entry.id === targetSurface),
                      targetSurface
                  )
                : undefined;
        const matched = readExport(state, exportEntry, 'SurfaceFlux', sources, usedSources, target);
        surfaceExports.push(matched.summary);
        if (targetSurface === undefined) {
            dataIssues.push(`${exportLabel(exportEntry)}: no surface target, so no surface-flux term can be summed.`);
            continue;
        }
        if (!targetSurfaceIds.includes(targetSurface)) {
            continue;
        }
        coveredSurfaces.add(targetSurface);
        if (surfaceSeen.has(targetSurface)) {
            dataIssues.push(`More than one SurfaceFlux export targets surface ${targetSurface}; the flux is not double-counted.`);
            continue;
        }
        surfaceSeen.add(targetSurface);
        if (matched.issues.length > 0 || matched.series === undefined) {
            dataIssues.push(...matched.issues);
            continue;
        }
        matched.summary.included = true;
        surfaceSeries.push(matched.series);
        if (matched.summary.filename !== undefined) {
            surfaceFiles.push(matched.summary.filename);
        }
    }
    for (const surfaceId of expectedSurfaces) {
        if (!coveredSurfaces.has(surfaceId)) {
            const label = subdomainLabel(
                state.subdomains.find((entry) => entry.id === surfaceId),
                surfaceId
            );
            missingTerms.push(`SurfaceFlux on surface ${label}`);
        }
    }
    if (selectedSurfaceId !== undefined && selectedSurface === undefined) {
        missingTerms.push(`SurfaceFlux on the selected surface ${selectedSurfaceLabel ?? `id ${selectedSurfaceId}`}`);
    }
    if (selectedSurfaceId !== undefined && expectedSurfaces.some((id) => id !== selectedSurfaceId)) {
        notes.push('Only the selected surface is included; this is not a whole-boundary balance.');
    }

    const nonConservative = nonConservativeTerms(state, selectedSpecies.id);
    missingTerms.push(...nonConservative);
    if (nonConservative.length === 0 && expectedSurfaces.length === 0) {
        notes.push('No surface carries a particle boundary condition for this species; unexported surfaces are treated as zero flux.');
    }

    const inventoryTerm = termSummary(inventorySeries, inventoryFiles);
    const surfaceTerm = termSummary(surfaceSeries, surfaceFiles);
    let window: { start: number; end: number } | undefined;
    let inventoryDelta: number | undefined;
    let cumulativeSurface: number | undefined;
    let residual: number | undefined;
    let relativeResidual: number | undefined;

    /** Intersection of every series' export range; one-series gaps make it undefined. */
    const commonRange = (series: readonly FestimConservationSeries[]): { start: number; end: number } | undefined => {
        const ranges = series
            .map((entry) => seriesRange(entry.points))
            .filter((range): range is { start: number; end: number } => range !== undefined);
        if (ranges.length !== series.length || ranges.length === 0) {
            return undefined;
        }
        const start = Math.max(...ranges.map((range) => range.start));
        const end = Math.min(...ranges.map((range) => range.end));
        return end > start ? { start, end } : undefined;
    };
    const inventoryRange = commonRange(inventorySeries);
    const surfaceRange = commonRange(surfaceSeries);
    const inventoryDeltaOver = (start: number, end: number): number | undefined => {
        const startValues = inventorySeries.map((entry) => interpolate(entry.points, start));
        const endValues = inventorySeries.map((entry) => interpolate(entry.points, end));
        if (!startValues.every((value) => value !== undefined) || !endValues.every((value) => value !== undefined)) {
            return undefined;
        }
        const startInventory = startValues.reduce<number>((total, value) => total + (value ?? 0), 0);
        const endInventory = endValues.reduce<number>((total, value) => total + (value ?? 0), 0);
        return endInventory - startInventory;
    };
    const cumulativeSurfaceOver = (start: number, end: number): number | undefined => {
        const integrals = surfaceSeries.map((entry) => integrate(entry.points, start, end));
        if (!integrals.every((value) => value !== undefined)) {
            return undefined;
        }
        return integrals.reduce<number>((total, value) => total + (value ?? 0), 0);
    };

    if (inventoryRange !== undefined) {
        inventoryDelta = inventoryDeltaOver(inventoryRange.start, inventoryRange.end);
        if (inventoryDelta === undefined) {
            dataIssues.push('Inventory exports do not cover a common time window.');
        }
    }
    if (surfaceRange !== undefined) {
        cumulativeSurface = cumulativeSurfaceOver(surfaceRange.start, surfaceRange.end);
        if (cumulativeSurface === undefined) {
            dataIssues.push('Surface-flux exports do not cover a common time window.');
        }
    }
    if (inventorySeries.length === 0 && hasInventoryExport) {
        dataIssues.push('No inventory term could be computed from the matched run CSV.');
    }
    if (surfaceSeries.length === 0 && hasSurfaceExport) {
        dataIssues.push('No surface-flux term could be computed from the matched run CSV.');
    }
    if (inventorySeries.length > 0 && surfaceSeries.length > 0) {
        if (inventoryRange === undefined || surfaceRange === undefined) {
            dataIssues.push('A balance term has fewer than two finite samples or no positive time window.');
        } else {
            const start = Math.max(inventoryRange.start, surfaceRange.start);
            const end = Math.min(inventoryRange.end, surfaceRange.end);
            if (!(end > start)) {
                dataIssues.push('Inventory and surface-flux exports do not overlap over a positive time window.');
            } else {
                const commonInventoryDelta = inventoryDeltaOver(start, end);
                const commonSurface = cumulativeSurfaceOver(start, end);
                if (commonInventoryDelta === undefined || commonSurface === undefined) {
                    dataIssues.push('A balance term does not cover the common time window.');
                } else {
                    window = { start, end };
                    inventoryDelta = commonInventoryDelta;
                    cumulativeSurface = commonSurface;
                }
            }
        }
    }
    if (window !== undefined && inventoryDelta !== undefined && cumulativeSurface !== undefined) {
        residual = inventoryDelta + cumulativeSurface;
        const scale = Math.max(Math.abs(inventoryDelta), Math.abs(cumulativeSurface));
        if (scale > 0) {
            relativeResidual = residual / scale;
        }
    } else if (inventoryDelta !== undefined) {
        notes.push('Inventory change is over the inventory export window; no comparable surface-flux window is available.');
    } else if (cumulativeSurface !== undefined) {
        notes.push('Surface flux is over the surface export window; no comparable inventory window is available.');
    }

    const termsReady = inventoryDelta !== undefined && cumulativeSurface !== undefined;
    const status: FestimConservationStatus =
        !hasInventoryExport && !hasSurfaceExport
            ? 'unavailable'
            : missingTerms.length > 0 || dataIssues.length > 0 || !termsReady
              ? 'partial'
              : 'checked';
    const exceedsTolerance =
        status === 'checked' && relativeResidual !== undefined && Math.abs(relativeResidual) * 100 > CONSERVATION_TOLERANCE_PERCENT;

    return {
        status,
        species: selectedSpecies,
        ...(selectedSurface !== undefined ? { surface: selectedSurface } : {}),
        formula: CONSERVATION_FORMULA,
        signConvention: CONSERVATION_SIGN_CONVENTION,
        ...(window !== undefined ? { window } : {}),
        ...(inventoryDelta !== undefined ? { inventoryDelta } : {}),
        ...(cumulativeSurface !== undefined ? { cumulativeSurface } : {}),
        ...(residual !== undefined ? { residual } : {}),
        ...(relativeResidual !== undefined ? { relativeResidual } : {}),
        tolerancePercent: CONSERVATION_TOLERANCE_PERCENT,
        exceedsTolerance,
        missingTerms: uniqueStrings(missingTerms),
        dataIssues: uniqueStrings(dataIssues),
        notes: uniqueStrings(notes),
        inventoryExports,
        surfaceExports,
        inventory: inventoryTerm,
        surfaceTerm,
        speciesOptions,
        surfaceOptions,
        hasInventoryExport,
        hasSurfaceExport
    };
}

/** Short human label for a balance status. */
export function conservationStatusLabel(status: FestimConservationStatus): string {
    switch (status) {
        case 'checked':
            return 'Checked';
        case 'partial':
            return 'Partial';
        case 'unavailable':
            return 'Unavailable';
    }
}
