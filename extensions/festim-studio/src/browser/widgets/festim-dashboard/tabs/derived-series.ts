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
 * Pure derived-series evaluator for the Results tab.
 *
 * Run CSVs are parsed into named time/value columns, then a deliberately small
 * expression grammar (`+`, `-`, `*`, `/`, parentheses, unary minus, `abs`,
 * `min`, `max`, numeric literals) combines one or more of those columns into a
 * named series. Nothing is `eval`'d and nothing is emitted into `model.py`;
 * this is post-processing over run artifacts only.
 *
 * Time grids align on the common window and interpolate linearly when the
 * grids differ. Extrapolation is never performed. Missing columns, duplicate
 * or non-monotonic time, division by zero, and non-finite results are reported
 * as clear errors instead of producing a half-charted curve.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type { FestimExport, FestimRunHistoryDerivedSeries, FestimRunHistoryDerivedSource } from '../../../../common/festim-state-schema';
import {
    findFestimExportForCsv,
    formatSummaryNumber,
    isProfileExportKind,
    summaryLabelForKind,
    summaryUnitForKind
} from './results-summary';

/** Maximum expression length accepted by the evaluator. */
export const FESTIM_DERIVED_MAX_EXPRESSION_LENGTH = 400;

/** Maximum distinct source series referenced by one expression. */
export const FESTIM_DERIVED_MAX_SOURCES = 8;

/** Maximum aligned points kept for one derived series (deterministic stride). */
export const FESTIM_DERIVED_MAX_POINTS = 5000;

/** Maximum nesting depth accepted by the parser. */
export const FESTIM_DERIVED_MAX_DEPTH = 32;

/** One evaluated sample of a derived series. */
export interface FestimDerivedPoint {
    /** Time (s) or profile coordinate, depending on the source CSV. */
    t: number;
    /** Evaluated value. */
    y: number;
}

/** One parsed numeric column from a run CSV. */
export interface FestimCsvSeriesColumn {
    /** Header title, or a stable fallback for headerless files. */
    name: string;
    /** Finite samples in strictly increasing time order. */
    points: FestimDerivedPoint[];
}

/** Parsed run CSV columns plus any column-level problems. */
export interface FestimCsvSeriesParse {
    /** Columns that parsed as strictly increasing finite series. */
    columns: FestimCsvSeriesColumn[];
    /** Problems that prevented a column from being used. */
    errors: string[];
}

/**
 * One selectable CSV column for the Results source list. `name` is the
 * expression identifier; `label` is what the UI and run report show.
 */
export interface FestimDerivedSourceCandidate {
    /** Stable key for React lists. */
    key: string;
    /** Authored export id when the CSV belongs to one. */
    exportId?: number;
    /** Identifier inserted into the expression. */
    name: string;
    /** Display label (authored export name, CSV title, or column title). */
    label: string;
    /** CSV basename. */
    filename: string;
    /** Column title inside the CSV. */
    column?: string;
    /** Known unit for the authored export kind. */
    unit?: string;
    /** CSV text used for evaluation. */
    csv: string;
}

/** One source input for {@link evaluateDerivedSeries}. */
export interface FestimDerivedSeriesSourceInput {
    /** Identifier used inside the expression. */
    name: string;
    /** Display label recorded with the series. */
    label?: string;
    /** Authored export id, when known. */
    exportId?: number;
    /** CSV basename. */
    filename: string;
    /** Column title inside a multi-column CSV; defaults to the only column. */
    column?: string;
    /** Known unit for the source, used for unit suggestions. */
    unit?: string;
    /** CSV text. */
    csv: string;
}

/** Request for one derived-series evaluation. */
export interface FestimDerivedSeriesRequest {
    /** User-facing series name. */
    name: string;
    /** Explicit unit; an empty value falls back to {@link FestimDerivedSeriesEvaluationSeries.suggestedUnit}. */
    unit?: string;
    /** Bounded arithmetic expression. */
    expression: string;
    /** Candidate sources; only the referenced identifiers are parsed. */
    sources: readonly FestimDerivedSeriesSourceInput[];
}

/** Successfully evaluated derived series. */
export interface FestimDerivedSeriesEvaluationSeries {
    /** User-facing series name. */
    name: string;
    /** Explicit or suggested unit. */
    unit?: string;
    /** Unit inferred from the sources and operators, when unambiguous. */
    suggestedUnit?: string;
    /** Normalized expression. */
    expression: string;
    /** Sources referenced by the expression, in first-use order. */
    sources: FestimRunHistoryDerivedSource[];
    /** Aligned values. */
    points: FestimDerivedPoint[];
    /** Last evaluated value. */
    latest: number;
    /** Smallest evaluated value. */
    min: number;
    /** Largest evaluated value. */
    max: number;
    /** Number of aligned samples. */
    samples: number;
    /** Whether the source grids matched exactly or required interpolation. */
    alignment: 'exact' | 'interpolated';
}

/** Successful derived-series evaluation. */
export interface FestimDerivedSeriesSuccess {
    ok: true;
    series: FestimDerivedSeriesEvaluationSeries;
    warnings: string[];
}

/** Failed derived-series evaluation. */
export interface FestimDerivedSeriesFailure {
    ok: false;
    errors: string[];
    warnings: string[];
}

/** Evaluation outcome. */
export type FestimDerivedSeriesEvaluation = FestimDerivedSeriesSuccess | FestimDerivedSeriesFailure;

type TokenKind = 'number' | 'name' | 'operator' | 'lparen' | 'rparen' | 'comma';

interface Token {
    kind: TokenKind;
    value: string;
    position: number;
}

type ExpressionNode =
    | { kind: 'number'; value: number }
    | { kind: 'reference'; name: string }
    | { kind: 'unary'; operand: ExpressionNode }
    | { kind: 'binary'; operator: '+' | '-' | '*' | '/'; left: ExpressionNode; right: ExpressionNode }
    | { kind: 'call'; name: 'abs' | 'min' | 'max'; args: ExpressionNode[] };

class DerivedSeriesError extends Error {}

/** Basename that tolerates both POSIX and Windows separators. */
function basename(value: string): string {
    const normalized = value.replace(/\\/g, '/');
    const index = normalized.lastIndexOf('/');
    return index >= 0 ? normalized.slice(index + 1) : normalized;
}

/** Filename without its final extension. */
function fileStem(value: string): string {
    const name = basename(value);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
}

/** Parse one trimmed numeric cell; blank and non-finite cells resolve to `undefined`. */
function numericCell(cell: string): number | undefined {
    const trimmed = cell.trim();
    if (trimmed.length === 0) {
        return undefined;
    }
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : undefined;
}

/** Split one delimited line, honoring double-quoted cells. */
function splitDelimited(line: string, delimiter: string): string[] {
    const cells: string[] = [];
    let current = '';
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
        const character = line[index];
        if (quoted) {
            if (character === '"') {
                if (line[index + 1] === '"') {
                    current += '"';
                    index += 1;
                } else {
                    quoted = false;
                }
            } else {
                current += character;
            }
        } else if (character === '"') {
            quoted = true;
        } else if (character === delimiter) {
            cells.push(current.trim());
            current = '';
        } else {
            current += character;
        }
    }
    cells.push(current.trim());
    return cells;
}

/** Pick the delimiter from the first non-empty line. */
function detectDelimiter(line: string): string | undefined {
    if (line.includes(',')) {
        return ',';
    }
    if (line.includes(';')) {
        return ';';
    }
    if (line.includes('\t')) {
        return '\t';
    }
    return undefined;
}

/** Split one CSV line using the detected delimiter, falling back to whitespace. */
function splitCsvLine(line: string, delimiter: string | undefined): string[] {
    if (delimiter === undefined) {
        return line
            .trim()
            .split(/\s+/)
            .filter((cell) => cell.length > 0);
    }
    return splitDelimited(line, delimiter);
}

/**
 * Parse a run CSV into named columns. FESTIM writes `t(s),<title>` with an
 * optional header; multi-column files carry one title per value column.
 * Headerless files use the provided fallback name. Non-finite cells are
 * skipped, and a column is rejected when it has fewer than two finite samples,
 * a duplicate time, or a non-monotonic time.
 */
export function parseCsvColumns(csv: string, fallbackName = 'value'): FestimCsvSeriesParse {
    const errors: string[] = [];
    if (typeof csv !== 'string' || csv.trim().length === 0) {
        return { columns: [], errors: ['The CSV is empty.'] };
    }
    const rawLines = csv.split(/\r?\n/);
    const nonEmpty: string[] = [];
    rawLines.forEach((text) => {
        if (text.trim().length > 0) {
            nonEmpty.push(text);
        }
    });
    if (nonEmpty.length === 0) {
        return { columns: [], errors: ['The CSV is empty.'] };
    }
    const delimiter = detectDelimiter(nonEmpty[0]);
    const firstCells = splitCsvLine(nonEmpty[0], delimiter);
    const hasHeader = firstCells.length >= 2 && numericCell(firstCells[0]) === undefined;
    let names: string[] = [];
    if (hasHeader) {
        const seen = new Set<string>();
        for (let index = 1; index < firstCells.length; index += 1) {
            const raw = firstCells[index].trim();
            const name = raw.length > 0 ? raw : `value_${index}`;
            if (seen.has(name)) {
                return { columns: [], errors: [`The CSV header repeats the column name "${name}".`] };
            }
            seen.add(name);
            names.push(name);
        }
        if (names.length === 0) {
            return { columns: [], errors: ['The CSV has no value columns.'] };
        }
    }
    const dataRows = hasHeader ? nonEmpty.slice(1) : nonEmpty;
    const parsedRows = dataRows.map((row) => ({ cells: splitCsvLine(row, delimiter) }));
    if (!hasHeader) {
        let columnCount = 0;
        for (const row of parsedRows) {
            columnCount = Math.max(columnCount, row.cells.length - 1);
        }
        if (columnCount < 1) {
            return { columns: [], errors: ['The CSV has no value columns.'] };
        }
        const base = fallbackName.trim().length > 0 ? fallbackName.trim() : 'value';
        names = Array.from({ length: columnCount }, (_, index) => (index === 0 ? base : `${base}_${index + 1}`));
    }
    const pointsByColumn: FestimDerivedPoint[][] = names.map(() => []);
    for (const row of parsedRows) {
        const time = numericCell(row.cells[0] ?? '');
        if (time === undefined) {
            continue;
        }
        for (let index = 0; index < names.length; index += 1) {
            const value = numericCell(row.cells[index + 1] ?? '');
            if (value !== undefined) {
                pointsByColumn[index].push({ t: time, y: value });
            }
        }
    }
    const columns: FestimCsvSeriesColumn[] = [];
    names.forEach((name, index) => {
        const points = pointsByColumn[index];
        if (points.length < 2) {
            errors.push(`Column "${name}" has fewer than two finite samples.`);
            return;
        }
        for (let point = 1; point < points.length; point += 1) {
            const previous = points[point - 1];
            const current = points[point];
            if (current.t === previous.t) {
                errors.push(`Column "${name}" repeats the time sample t = ${formatSummaryNumber(current.t)}.`);
                return;
            }
            if (current.t < previous.t) {
                errors.push(
                    `Column "${name}" is not monotonically increasing at t = ${formatSummaryNumber(current.t)} after t = ${formatSummaryNumber(
                        previous.t
                    )}.`
                );
                return;
            }
        }
        columns.push({ name, points });
    });
    if (columns.length === 0 && errors.length === 0) {
        errors.push('No numeric value columns were found.');
    }
    return { columns, errors };
}

/** Sanitize a display label into an expression identifier. */
export function sanitizeDerivedIdentifier(value: string, fallback = 'series'): string {
    const cleaned = value
        .trim()
        .replace(/[^A-Za-z0-9_]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');
    const candidate = (cleaned.length > 0 ? cleaned : fallback).slice(0, 64);
    return /^[0-9]/.test(candidate) ? `_${candidate.slice(0, 63)}` : candidate;
}

/**
 * Build the selectable source list from the current run CSV artifacts and the
 * authored exports. Multi-column CSVs contribute one candidate per column;
 * identifiers are unique and stable for the artifact set.
 */
export function buildDerivedSourceCandidates(
    exports: readonly FestimExport[],
    artifacts: readonly { path: string; csv: string }[]
): FestimDerivedSourceCandidate[] {
    const candidates: FestimDerivedSourceCandidate[] = [];
    const usedIdentifiers = new Set<string>();
    for (const artifact of artifacts) {
        const filename = basename(artifact.path);
        const exportEntry = findFestimExportForCsv(exports, artifact.path);
        if (exportEntry !== undefined && isProfileExportKind(exportEntry.kind)) {
            continue;
        }
        if (fileStem(artifact.path).toLowerCase().includes('profile')) {
            continue;
        }
        const parsed = parseCsvColumns(artifact.csv, fileStem(artifact.path));
        if (parsed.columns.length === 0) {
            continue;
        }
        const authoredName = exportEntry?.name?.trim();
        const headerLabel = parsed.columns.length === 1 ? parsed.columns[0].name.trim() : '';
        const descriptiveHeader = headerLabel.length > 0 && !/^(value|data|y|f)$/i.test(headerLabel) ? headerLabel : undefined;
        const baseLabel =
            (authoredName !== undefined && authoredName.length > 0 ? authoredName : undefined) ??
            descriptiveHeader ??
            (exportEntry !== undefined ? summaryLabelForKind(exportEntry.kind) : undefined) ??
            fileStem(artifact.path);
        const unit = exportEntry !== undefined ? summaryUnitForKind(exportEntry.kind) : undefined;
        const singleColumn = parsed.columns.length === 1;
        for (const column of parsed.columns) {
            const label = singleColumn ? baseLabel : `${baseLabel} · ${column.name}`;
            const seed = singleColumn ? baseLabel : `${baseLabel}_${column.name}`;
            let identifier = sanitizeDerivedIdentifier(seed, fileStem(artifact.path));
            let suffix = 2;
            while (usedIdentifiers.has(identifier)) {
                identifier = sanitizeDerivedIdentifier(`${seed}_${suffix}`, fileStem(artifact.path));
                suffix += 1;
            }
            usedIdentifiers.add(identifier);
            candidates.push({
                key: `${artifact.path}::${column.name}`,
                ...(exportEntry !== undefined ? { exportId: exportEntry.id } : {}),
                name: identifier,
                label,
                filename,
                column: column.name,
                ...(unit !== undefined ? { unit } : {}),
                csv: artifact.csv
            });
        }
    }
    return candidates;
}

/** Next positive derived-series id for one recorded run. */
export function nextDerivedSeriesId(series: readonly Pick<FestimRunHistoryDerivedSeries, 'id'>[]): number {
    let maximum = 0;
    for (const entry of series) {
        if (Number.isInteger(entry.id) && entry.id > maximum) {
            maximum = entry.id;
        }
    }
    return maximum + 1;
}

/** Build the durable record saved with the run history entry. */
export function derivedSeriesRecord(series: FestimDerivedSeriesEvaluationSeries, id: number): FestimRunHistoryDerivedSeries {
    return {
        id,
        name: series.name,
        ...(series.unit !== undefined ? { unit: series.unit } : {}),
        expression: series.expression,
        sources: series.sources.map((source) => ({ ...source })),
        latest: series.latest,
        min: series.min,
        max: series.max,
        samples: series.samples,
        alignment: series.alignment
    };
}

/** Tokenize a bounded expression; throws {@link DerivedSeriesError} on invalid input. */
function tokenize(expression: string): Token[] {
    const tokens: Token[] = [];
    let index = 0;
    while (index < expression.length) {
        const character = expression[index];
        if (/\s/.test(character)) {
            index += 1;
            continue;
        }
        if (tokens.length >= 512) {
            throw new DerivedSeriesError('The expression is too long; use at most 512 tokens.');
        }
        if (character === '+' || character === '-' || character === '*' || character === '/') {
            tokens.push({ kind: 'operator', value: character, position: index });
            index += 1;
            continue;
        }
        if (character === '(') {
            tokens.push({ kind: 'lparen', value: character, position: index });
            index += 1;
            continue;
        }
        if (character === ')') {
            tokens.push({ kind: 'rparen', value: character, position: index });
            index += 1;
            continue;
        }
        if (character === ',') {
            tokens.push({ kind: 'comma', value: character, position: index });
            index += 1;
            continue;
        }
        const numberMatch = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(expression.slice(index));
        if (numberMatch !== null) {
            tokens.push({ kind: 'number', value: numberMatch[0], position: index });
            index += numberMatch[0].length;
            continue;
        }
        const nameMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(expression.slice(index));
        if (nameMatch !== null) {
            tokens.push({ kind: 'name', value: nameMatch[0], position: index });
            index += nameMatch[0].length;
            continue;
        }
        throw new DerivedSeriesError(`Unexpected character "${character}" at position ${index + 1}.`);
    }
    return tokens;
}

/** Recursive-descent parser over the bounded grammar. */
class ExpressionParser {
    private index = 0;
    private depth = 0;

    constructor(private readonly tokens: readonly Token[]) {}

    parse(): ExpressionNode {
        const node = this.parseAdditive();
        const next = this.peek();
        if (next !== undefined) {
            throw new DerivedSeriesError(`Unexpected "${next.value}" at position ${next.position + 1}.`);
        }
        return node;
    }

    private peek(): Token | undefined {
        return this.tokens[this.index];
    }

    private next(): Token | undefined {
        const token = this.tokens[this.index];
        if (token !== undefined) {
            this.index += 1;
        }
        return token;
    }

    private parseAdditive(): ExpressionNode {
        let node = this.parseMultiplicative();
        for (;;) {
            const token = this.peek();
            if (token === undefined || token.kind !== 'operator' || (token.value !== '+' && token.value !== '-')) {
                return node;
            }
            this.next();
            const right = this.parseMultiplicative();
            node = { kind: 'binary', operator: token.value, left: node, right };
        }
    }

    private parseMultiplicative(): ExpressionNode {
        let node = this.parseUnary();
        for (;;) {
            const token = this.peek();
            if (token === undefined || token.kind !== 'operator' || (token.value !== '*' && token.value !== '/')) {
                return node;
            }
            this.next();
            const right = this.parseUnary();
            node = { kind: 'binary', operator: token.value, left: node, right };
        }
    }

    private parseUnary(): ExpressionNode {
        const token = this.peek();
        if (token !== undefined && token.kind === 'operator' && token.value === '-') {
            this.next();
            this.enter();
            try {
                return { kind: 'unary', operand: this.parseUnary() };
            } finally {
                this.leave();
            }
        }
        if (token !== undefined && token.kind === 'operator' && token.value === '+') {
            this.next();
            return this.parseUnary();
        }
        return this.parsePrimary();
    }

    private parsePrimary(): ExpressionNode {
        const token = this.next();
        if (token === undefined) {
            throw new DerivedSeriesError('The expression ends unexpectedly.');
        }
        if (token.kind === 'number') {
            const value = Number(token.value);
            if (!Number.isFinite(value)) {
                throw new DerivedSeriesError(`Numeric literal "${token.value}" is out of range.`);
            }
            return { kind: 'number', value };
        }
        if (token.kind === 'name') {
            const next = this.peek();
            if (next?.kind === 'lparen') {
                return this.parseCall(token.value);
            }
            return { kind: 'reference', name: token.value };
        }
        if (token.kind === 'lparen') {
            this.enter();
            try {
                const node = this.parseAdditive();
                const closing = this.next();
                if (closing === undefined || closing.kind !== 'rparen') {
                    throw new DerivedSeriesError(`Missing ")" for the group opened at position ${token.position + 1}.`);
                }
                return node;
            } finally {
                this.leave();
            }
        }
        throw new DerivedSeriesError(`Expected a number, series name, or "(" at position ${token.position + 1}.`);
    }

    private parseCall(name: string): ExpressionNode {
        if (name !== 'abs' && name !== 'min' && name !== 'max') {
            throw new DerivedSeriesError(`Unknown function "${name}". Allowed functions: abs, min, max.`);
        }
        const open = this.next();
        if (open === undefined || open.kind !== 'lparen') {
            throw new DerivedSeriesError(`Expected "(" after ${name}.`);
        }
        this.enter();
        try {
            const args: ExpressionNode[] = [];
            if (this.peek()?.kind !== 'rparen') {
                for (;;) {
                    args.push(this.parseAdditive());
                    const separator = this.peek();
                    if (separator?.kind === 'comma') {
                        this.next();
                        continue;
                    }
                    break;
                }
            }
            const closing = this.next();
            if (closing === undefined || closing.kind !== 'rparen') {
                throw new DerivedSeriesError(`Missing ")" after ${name}(...).`);
            }
            if (name === 'abs' && args.length !== 1) {
                throw new DerivedSeriesError('abs(...) takes exactly one argument.');
            }
            if ((name === 'min' || name === 'max') && (args.length < 1 || args.length > FESTIM_DERIVED_MAX_SOURCES)) {
                throw new DerivedSeriesError(`${name}(...) takes between one and ${FESTIM_DERIVED_MAX_SOURCES} arguments.`);
            }
            return { kind: 'call', name, args };
        } finally {
            this.leave();
        }
    }

    private enter(): void {
        this.depth += 1;
        if (this.depth > FESTIM_DERIVED_MAX_DEPTH) {
            throw new DerivedSeriesError(`The expression is nested deeper than ${FESTIM_DERIVED_MAX_DEPTH} levels.`);
        }
    }

    private leave(): void {
        this.depth -= 1;
    }
}

/** Collect referenced identifiers in first-use order. */
function collectReferences(node: ExpressionNode, names: string[]): void {
    switch (node.kind) {
        case 'number':
            return;
        case 'reference':
            if (!names.includes(node.name)) {
                names.push(node.name);
            }
            return;
        case 'unary':
            collectReferences(node.operand, names);
            return;
        case 'binary':
            collectReferences(node.left, names);
            collectReferences(node.right, names);
            return;
        case 'call':
            node.args.forEach((argument) => collectReferences(argument, names));
            return;
    }
}

/** Infer a common unit from the expression tree, when unambiguous. */
function suggestedUnitFor(node: ExpressionNode, units: ReadonlyMap<string, string | undefined>): { unit?: string; dimensionless: boolean } {
    switch (node.kind) {
        case 'number':
            return { dimensionless: true };
        case 'reference': {
            const unit = units.get(node.name);
            return { ...(unit !== undefined ? { unit } : {}), dimensionless: false };
        }
        case 'unary': {
            const inner = suggestedUnitFor(node.operand, units);
            return { ...(inner.unit !== undefined ? { unit: inner.unit } : {}), dimensionless: false };
        }
        case 'call': {
            const parts = node.args.map((argument) => suggestedUnitFor(argument, units));
            const unitsSeen = new Set(parts.map((part) => part.unit).filter((unit): unit is string => unit !== undefined));
            if (unitsSeen.size === 1 && parts.every((part) => part.unit !== undefined || part.dimensionless)) {
                return { unit: [...unitsSeen][0], dimensionless: false };
            }
            return { dimensionless: false };
        }
        case 'binary': {
            const left = suggestedUnitFor(node.left, units);
            const right = suggestedUnitFor(node.right, units);
            if (node.operator === '+' || node.operator === '-') {
                if (left.unit !== undefined && right.unit !== undefined && left.unit === right.unit) {
                    return { unit: left.unit, dimensionless: false };
                }
                if (left.unit !== undefined && right.dimensionless) {
                    return { unit: left.unit, dimensionless: false };
                }
                if (right.unit !== undefined && left.dimensionless) {
                    return { unit: right.unit, dimensionless: false };
                }
                return { dimensionless: false };
            }
            if (node.operator === '*') {
                if (left.unit !== undefined && right.dimensionless) {
                    return { unit: left.unit, dimensionless: false };
                }
                if (right.unit !== undefined && left.dimensionless) {
                    return { unit: right.unit, dimensionless: false };
                }
                return { dimensionless: false };
            }
            if (right.dimensionless && left.unit !== undefined) {
                return { unit: left.unit, dimensionless: false };
            }
            return { dimensionless: true };
        }
    }
}

/** Exact sample or bracketed linear interpolation; never extrapolates. */
function valueAt(points: readonly FestimDerivedPoint[], time: number, label: string): number {
    let low = 0;
    let high = points.length - 1;
    while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        const point = points[middle];
        if (point.t === time) {
            return point.y;
        }
        if (point.t < time) {
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }
    const left = points[low - 1];
    const right = points[low];
    if (left === undefined || right === undefined || right.t === left.t) {
        throw new DerivedSeriesError(`"${label}" has no samples bracketing t = ${formatSummaryNumber(time)}.`);
    }
    const ratio = (time - left.t) / (right.t - left.t);
    const value = left.y + ratio * (right.y - left.y);
    if (!Number.isFinite(value)) {
        throw new DerivedSeriesError(`Interpolating "${label}" produced a non-finite value at t = ${formatSummaryNumber(time)}.`);
    }
    return value;
}

/** Deterministic downsample that keeps the first and last aligned times. */
function reduceTimes(times: readonly number[]): { times: number[]; reduced: boolean } {
    if (times.length <= FESTIM_DERIVED_MAX_POINTS) {
        return { times: [...times], reduced: false };
    }
    const step = (times.length - 1) / (FESTIM_DERIVED_MAX_POINTS - 1);
    const picked: number[] = [];
    for (let index = 0; index < FESTIM_DERIVED_MAX_POINTS; index += 1) {
        picked.push(times[Math.round(index * step)]);
    }
    return { times: [...new Set(picked)], reduced: true };
}

interface AlignedGrid {
    times: number[];
    exact: boolean;
    reduced: boolean;
    sourceSamples: number;
}

/** Align source series on the union of their times inside the common window. */
function alignSeries(series: readonly { name: string; points: readonly FestimDerivedPoint[] }[], warnings: string[]): AlignedGrid {
    const start = Math.max(...series.map((entry) => entry.points[0].t));
    const end = Math.min(...series.map((entry) => entry.points[entry.points.length - 1].t));
    if (!(end > start)) {
        const ranges = series
            .map(
                (entry) =>
                    `${entry.name} ${formatSummaryNumber(entry.points[0].t)}–${formatSummaryNumber(entry.points[entry.points.length - 1].t)} s`
            )
            .join(', ');
        throw new DerivedSeriesError(`The source time ranges share no plotted interval with at least two samples (${ranges}).`);
    }
    const timeSet = new Set<number>();
    for (const entry of series) {
        for (const point of entry.points) {
            if (point.t >= start && point.t <= end) {
                timeSet.add(point.t);
            }
        }
    }
    const union = [...timeSet].sort((left, right) => left - right);
    if (union.length < 2) {
        throw new DerivedSeriesError('The aligned time window contains fewer than two samples.');
    }
    const reduced = reduceTimes(union);
    if (reduced.reduced) {
        warnings.push(`The aligned grid held ${union.length} samples; ${reduced.times.length} evenly spaced samples are charted.`);
    }
    const exactSets = series.map((entry) => new Set(entry.points.map((point) => point.t)));
    const exact = reduced.times.every((time) => exactSets.every((set) => set.has(time)));
    return { times: reduced.times, exact, reduced: reduced.reduced, sourceSamples: union.length };
}

/** Evaluate the parsed AST at one aligned time. */
function evaluateNode(node: ExpressionNode, time: number, values: ReadonlyMap<string, number>): number {
    switch (node.kind) {
        case 'number':
            return node.value;
        case 'reference': {
            const value = values.get(node.name);
            if (value === undefined) {
                throw new DerivedSeriesError(`No value is available for "${node.name}" at t = ${formatSummaryNumber(time)}.`);
            }
            return value;
        }
        case 'unary':
            return -evaluateNode(node.operand, time, values);
        case 'binary': {
            const left = evaluateNode(node.left, time, values);
            const right = evaluateNode(node.right, time, values);
            let value: number;
            if (node.operator === '+') {
                value = left + right;
            } else if (node.operator === '-') {
                value = left - right;
            } else if (node.operator === '*') {
                value = left * right;
            } else {
                if (right === 0) {
                    throw new DerivedSeriesError(
                        `Division by zero at t = ${formatSummaryNumber(time)}. Add a small offset or combine the columns differently.`
                    );
                }
                value = left / right;
            }
            if (!Number.isFinite(value)) {
                throw new DerivedSeriesError(
                    `The expression produced a non-finite value at t = ${formatSummaryNumber(time)} (possible overflow).`
                );
            }
            return value;
        }
        case 'call': {
            const args = node.args.map((argument) => evaluateNode(argument, time, values));
            let value: number;
            if (node.name === 'abs') {
                value = Math.abs(args[0]);
            } else if (node.name === 'min') {
                value = Math.min(...args);
            } else {
                value = Math.max(...args);
            }
            if (!Number.isFinite(value)) {
                throw new DerivedSeriesError(`The ${node.name}(...) result is not finite at t = ${formatSummaryNumber(time)}.`);
            }
            return value;
        }
    }
}

/** Resolve a requested column from a parsed CSV. */
function resolveColumn(parsed: FestimCsvSeriesParse, source: FestimDerivedSeriesSourceInput, filename: string): FestimCsvSeriesColumn {
    if (parsed.columns.length === 1 && (source.column === undefined || source.column.trim().length === 0)) {
        return parsed.columns[0];
    }
    const requested = (source.column ?? source.label ?? source.name).trim();
    const exact = parsed.columns.find((column) => column.name === requested);
    if (exact !== undefined) {
        return exact;
    }
    const insensitive = parsed.columns.filter((column) => column.name.toLowerCase() === requested.toLowerCase());
    if (insensitive.length === 1) {
        return insensitive[0];
    }
    const available = parsed.columns.map((column) => `"${column.name}"`).join(', ');
    const detail = parsed.errors.length > 0 ? ` ${parsed.errors.join(' ')}` : '';
    throw new DerivedSeriesError(
        `Source "${source.name}" is missing column "${requested}" in ${filename}. Available columns: ${available.length > 0 ? available : 'none'}.${detail}`
    );
}

/**
 * Evaluate a bounded derived-series expression over run CSV columns.
 *
 * Only identifiers referenced by the expression are parsed. Time grids align
 * on the common window; missing samples are linearly interpolated, never
 * extrapolated. A division by zero, a non-finite intermediate value, a missing
 * column, or a malformed time column fails the whole series with a message
 * naming the source and sample.
 */
export function evaluateDerivedSeries(request: FestimDerivedSeriesRequest): FestimDerivedSeriesEvaluation {
    const warnings: string[] = [];
    const errors: string[] = [];
    const name = request.name.trim();
    const expression = request.expression.trim();
    if (name.length === 0) {
        errors.push('Give the derived series a name.');
    }
    if (expression.length === 0) {
        errors.push('Enter an expression such as left_flux + right_flux.');
    } else if (expression.length > FESTIM_DERIVED_MAX_EXPRESSION_LENGTH) {
        errors.push(`The expression is longer than ${FESTIM_DERIVED_MAX_EXPRESSION_LENGTH} characters.`);
    }
    if (errors.length > 0) {
        return { ok: false, errors, warnings };
    }
    let ast: ExpressionNode;
    try {
        ast = new ExpressionParser(tokenize(expression)).parse();
    } catch (error) {
        return { ok: false, errors: [error instanceof DerivedSeriesError ? error.message : String(error)], warnings };
    }
    const references: string[] = [];
    collectReferences(ast, references);
    if (references.length === 0) {
        return { ok: false, errors: ['The expression must reference at least one CSV series.'], warnings };
    }
    if (references.length > FESTIM_DERIVED_MAX_SOURCES) {
        return {
            ok: false,
            errors: [`The expression references ${references.length} series; at most ${FESTIM_DERIVED_MAX_SOURCES} are supported.`],
            warnings
        };
    }
    const byName = new Map<string, FestimDerivedSeriesSourceInput>();
    for (const source of request.sources) {
        if (byName.has(source.name)) {
            return { ok: false, errors: [`Source name "${source.name}" is used more than once.`], warnings };
        }
        byName.set(source.name, source);
    }
    const unknown = references.filter((reference) => !byName.has(reference));
    if (unknown.length > 0) {
        const available = [...byName.keys()].sort();
        return {
            ok: false,
            errors: [
                `Unknown series ${unknown.map((entry) => `"${entry}"`).join(', ')}. Available series: ${
                    available.length > 0 ? available.join(', ') : 'none'
                }.`
            ],
            warnings
        };
    }
    const parsedSeries: Array<{ name: string; input: FestimDerivedSeriesSourceInput; points: FestimDerivedPoint[] }> = [];
    try {
        for (const reference of references) {
            const input = byName.get(reference) as FestimDerivedSeriesSourceInput;
            const filename = basename(input.filename);
            const parsed = parseCsvColumns(input.csv, fileStem(input.filename));
            const column = resolveColumn(parsed, input, filename || input.filename);
            parsedSeries.push({ name: reference, input, points: column.points });
        }
    } catch (error) {
        return { ok: false, errors: [error instanceof DerivedSeriesError ? error.message : String(error)], warnings };
    }
    let grid: AlignedGrid;
    try {
        grid = alignSeries(
            parsedSeries.map((entry) => ({ name: entry.name, points: entry.points })),
            warnings
        );
    } catch (error) {
        return { ok: false, errors: [error instanceof DerivedSeriesError ? error.message : String(error)], warnings };
    }
    const points: FestimDerivedPoint[] = [];
    try {
        for (const time of grid.times) {
            const values = new Map<string, number>();
            for (const entry of parsedSeries) {
                values.set(entry.name, valueAt(entry.points, time, entry.name));
            }
            const value = evaluateNode(ast, time, values);
            if (!Number.isFinite(value)) {
                throw new DerivedSeriesError(`The expression is not finite at t = ${formatSummaryNumber(time)}.`);
            }
            points.push({ t: time, y: value });
        }
    } catch (error) {
        return { ok: false, errors: [error instanceof DerivedSeriesError ? error.message : String(error)], warnings };
    }
    if (points.length < 2) {
        return { ok: false, errors: ['The expression produced fewer than two aligned samples.'], warnings };
    }
    const values = points.map((point) => point.y);
    const units = new Map<string, string | undefined>(parsedSeries.map((entry) => [entry.name, entry.input.unit ?? undefined]));
    const suggestion = suggestedUnitFor(ast, units);
    const explicitUnit = request.unit?.trim();
    const suggestedUnit = suggestion.unit;
    const unit = explicitUnit !== undefined && explicitUnit.length > 0 ? explicitUnit : suggestedUnit;
    const latest = values[values.length - 1];
    return {
        ok: true,
        warnings,
        series: {
            name,
            ...(unit !== undefined ? { unit } : {}),
            ...(suggestedUnit !== undefined ? { suggestedUnit } : {}),
            expression,
            sources: parsedSeries.map((entry) => ({
                ...(entry.input.exportId !== undefined ? { exportId: entry.input.exportId } : {}),
                name: entry.name,
                ...(entry.input.label !== undefined ? { label: entry.input.label } : {}),
                ...(entry.input.column !== undefined ? { column: entry.input.column } : {}),
                filename: basename(entry.input.filename)
            })),
            points,
            latest,
            min: Math.min(...values),
            max: Math.max(...values),
            samples: points.length,
            alignment: grid.exact ? 'exact' : 'interpolated'
        }
    };
}

/** Find the current artifact candidate that backs a recorded source. */
function candidateForSource(
    source: FestimRunHistoryDerivedSource,
    candidates: readonly FestimDerivedSourceCandidate[]
): FestimDerivedSourceCandidate | undefined {
    const onFile = candidates.filter((candidate) => candidate.filename === source.filename);
    if (source.exportId !== undefined) {
        const byExport = onFile.filter((candidate) => candidate.exportId === source.exportId);
        if (byExport.length === 1) {
            return byExport[0];
        }
        if (source.column !== undefined) {
            const byColumn = byExport.find((candidate) => candidate.column === source.column);
            if (byColumn !== undefined) {
                return byColumn;
            }
        }
    }
    if (source.column !== undefined) {
        const byColumn = onFile.find((candidate) => candidate.column === source.column);
        if (byColumn !== undefined) {
            return byColumn;
        }
    }
    return onFile.length === 1 ? onFile[0] : undefined;
}

/**
 * Re-evaluate a saved derived series against the current run artifacts. The
 * recorded summary stays available in history when a CSV is no longer loaded;
 * this helper reports the missing source instead of charting a stale curve.
 */
export function evaluatePersistedDerivedSeries(
    series: FestimRunHistoryDerivedSeries,
    candidates: readonly FestimDerivedSourceCandidate[]
): FestimDerivedSeriesEvaluation {
    const missing: string[] = [];
    const sources: FestimDerivedSeriesSourceInput[] = [];
    for (const source of series.sources) {
        const candidate = candidateForSource(source, candidates);
        if (candidate === undefined) {
            missing.push(source.filename);
            continue;
        }
        sources.push({
            name: source.name,
            ...(source.label !== undefined ? { label: source.label } : {}),
            ...(source.exportId !== undefined ? { exportId: source.exportId } : {}),
            filename: source.filename,
            ...(source.column !== undefined ? { column: source.column } : {}),
            ...(candidate.unit !== undefined ? { unit: candidate.unit } : {}),
            csv: candidate.csv
        });
    }
    if (missing.length > 0) {
        return {
            ok: false,
            warnings: [],
            errors: [
                `The run CSV ${missing.map((file) => `"${file}"`).join(', ')} ${
                    missing.length === 1 ? 'is' : 'are'
                } not loaded. Re-run the case or reopen Results with this run's artifacts.`
            ]
        };
    }
    return evaluateDerivedSeries({
        name: series.name,
        ...(series.unit !== undefined ? { unit: series.unit } : {}),
        expression: series.expression,
        sources
    });
}

/** Escape one CSV cell. */
function csvCell(value: string): string {
    return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Format one evaluated series as CSV with a `t(s)` header. */
export function formatDerivedSeriesCsv(
    series: Pick<FestimRunHistoryDerivedSeries, 'name' | 'unit'>,
    points: readonly FestimDerivedPoint[]
): string {
    const label = series.unit !== undefined && series.unit.trim().length > 0 ? `${series.name} (${series.unit})` : series.name;
    const lines = [`t(s),${csvCell(label)}`];
    for (const point of points) {
        if (!Number.isFinite(point.t) || !Number.isFinite(point.y)) {
            continue;
        }
        lines.push(`${point.t},${point.y}`);
    }
    return `${lines.join('\n')}\n`;
}

/** Safe download name for one derived series CSV. */
export function derivedSeriesCsvFileName(name: string): string {
    const cleaned = name
        .trim()
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^[.-]+|[.-]+$/g, '');
    return `${cleaned.length > 0 ? cleaned : 'derived-series'}.csv`;
}
