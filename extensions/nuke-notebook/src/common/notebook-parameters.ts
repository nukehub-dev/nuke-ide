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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Optional, versioned recipe-owned numeric parameter declarations.
 *
 * Metadata is untrusted input. Declarations are accepted only when their
 * schema is exact, their stable cell id resolves to one code cell, and that
 * cell's source is a dedicated simple numeric assignment whose name,
 * structure/source version and bounded value match. The current value always
 * comes from the ordinary Python source; declarations never store a mutable
 * value, never execute source and never scan undeclared notebooks. Applying a
 * value replaces only the numeric literal token, preserving comments,
 * whitespace and line endings.
 *
 * @module nuke-notebook/common
 */

import {
    NUKE_NOTEBOOK_METADATA_NAMESPACE,
    NUKE_NOTEBOOK_PROVENANCE_VERSION,
    isValidCellId,
    snapshotDocument,
    type NotebookDocument
} from './notebook-file-contract';

export const NUKE_NOTEBOOK_PARAMETERS_VERSION = 1;
export const NUKE_NOTEBOOK_PARAMETERS_SCHEMA_VERSION = 2;

export const DECLARED_PARAMETER_LIMITS = {
    maxDeclarations: 8,
    maxLabelLength: 80,
    maxUnitLength: 24,
    maxGroupLength: 40,
    maxOptions: 12,
    maxOptionValueLength: 64,
    maxSourceBytes: 1024 * 1024
} as const;

export type DeclaredParameterType = 'number' | 'choice' | 'boolean';
export type DeclaredNumberScale = 'linear' | 'log';

export type DeclaredParameterIssueCode =
    | 'unsupported-schema'
    | 'invalid-declaration'
    | 'duplicate-name'
    | 'duplicate-cell-id'
    | 'missing-cell'
    | 'ambiguous-cell'
    | 'cell-not-code'
    | 'missing-assignment'
    | 'ambiguous-assignment'
    | 'nonliteral-assignment'
    | 'type-mismatch'
    | 'name-mismatch'
    | 'source-version-mismatch'
    | 'value-out-of-range'
    | 'value-out-of-precision'
    | 'value-not-allowed'
    | 'invalid-value'
    | 'stale-parameter'
    | 'read-only';

export interface DeclaredParameterIssue {
    readonly code: DeclaredParameterIssueCode;
    readonly message: string;
    readonly cellId?: string;
    readonly name?: string;
}

export interface DeclaredParameterBase {
    readonly cellId: string;
    readonly name: string;
    readonly label: string;
    readonly unit?: string;
    readonly group?: string;
    /** Digest of the assignment template with only the literal normalized. */
    readonly sourceVersion: string;
}

export interface DeclaredNumberParameter extends DeclaredParameterBase {
    readonly unit: string;
    readonly type: 'number';
    readonly min: number;
    readonly max: number;
    readonly step: number;
    readonly scale?: DeclaredNumberScale;
}

export interface DeclaredChoiceOption {
    readonly value: string;
    readonly label?: string;
}

export interface DeclaredChoiceParameter extends DeclaredParameterBase {
    readonly type: 'choice';
    readonly options: readonly DeclaredChoiceOption[];
}

export interface DeclaredBooleanParameter extends DeclaredParameterBase {
    readonly type: 'boolean';
    readonly trueLabel?: string;
    readonly falseLabel?: string;
}

export type DeclaredParameter = DeclaredNumberParameter | DeclaredChoiceParameter | DeclaredBooleanParameter;

export type ParameterScalar = number | string | boolean;

export interface DeclaredParameterSet {
    readonly schemaVersion: 1 | 2;
    readonly recipeId: string;
    readonly recipeVersion: string;
    readonly declarations: readonly DeclaredParameter[];
}

export interface ParsedAssignmentBase {
    readonly name: string;
    readonly literal: string;
    readonly literalStart: number;
    readonly literalEnd: number;
    readonly sourceVersion: string;
}

export interface ParsedNumberAssignment extends ParsedAssignmentBase {
    readonly kind: 'number';
    readonly value: number;
}

export interface ParsedStringAssignment extends ParsedAssignmentBase {
    readonly kind: 'string';
    readonly value: string;
    readonly quote: "'" | '"';
}

export interface ParsedBooleanAssignment extends ParsedAssignmentBase {
    readonly kind: 'boolean';
    readonly value: boolean;
}

export type ParsedParameterValueAssignment = ParsedNumberAssignment | ParsedStringAssignment | ParsedBooleanAssignment;
export type ParsedParameterAssignment = ParsedNumberAssignment;

export type ParameterAssignmentParseResult =
    { readonly ok: true; readonly assignment: ParsedNumberAssignment } | { readonly ok: false; readonly issue: DeclaredParameterIssue };

export type ParameterValueAssignmentParseResult =
    | { readonly ok: true; readonly assignment: ParsedParameterValueAssignment }
    | { readonly ok: false; readonly issue: DeclaredParameterIssue };

export interface ParameterCellLike {
    readonly handle: number;
    readonly id?: string;
    readonly source?: string | string[];
    readonly metadata?: Record<string, unknown>;
    readonly cellKind?: number;
    readonly cellType?: string;
    readonly language?: string;
}

interface ResolvedDeclaredBase {
    readonly cellHandle: number;
    readonly cellIndex: number;
    readonly source: string;
}

export type ResolvedDeclaredParameter =
    | (DeclaredNumberParameter &
          ResolvedDeclaredBase & {
              readonly value: number;
              readonly assignment: ParsedNumberAssignment;
          })
    | (DeclaredChoiceParameter &
          ResolvedDeclaredBase & {
              readonly value: string;
              readonly assignment: ParsedStringAssignment;
          })
    | (DeclaredBooleanParameter &
          ResolvedDeclaredBase & {
              readonly value: boolean;
              readonly assignment: ParsedBooleanAssignment;
          });

export type ResolvedNumberParameter = Extract<ResolvedDeclaredParameter, { type: 'number' }>;
export type ResolvedChoiceParameter = Extract<ResolvedDeclaredParameter, { type: 'choice' }>;
export type ResolvedBooleanParameter = Extract<ResolvedDeclaredParameter, { type: 'boolean' }>;

export interface ResolvedParameterSet {
    readonly recipeId?: string;
    readonly recipeVersion?: string;
    readonly parameters: readonly ResolvedDeclaredParameter[];
    readonly issues: readonly DeclaredParameterIssue[];
}

export interface DeclaredParameterEditTarget {
    readonly cellId: string;
    readonly name: string;
    readonly sourceVersion: string;
    readonly cellHandle?: number;
    readonly expectedValue?: ParameterScalar;
}

export interface PreparedParameterEdit {
    readonly parameter: ResolvedDeclaredParameter;
    readonly value: ParameterScalar;
    readonly literal: string;
    readonly newSource: string;
}

export type PrepareParameterEditResult =
    { readonly ok: true; readonly edit: PreparedParameterEdit } | { readonly ok: false; readonly issue: DeclaredParameterIssue };

export interface DeclaredNumberParameterInput {
    readonly type?: 'number';
    readonly cellId: string;
    readonly name: string;
    readonly label: string;
    readonly unit: string;
    readonly min: number;
    readonly max: number;
    readonly step: number;
    readonly scale?: DeclaredNumberScale;
    readonly group?: string;
}

export interface DeclaredChoiceOptionInput {
    readonly value: string;
    readonly label?: string;
}

export interface DeclaredChoiceParameterInput {
    readonly type: 'choice';
    readonly cellId: string;
    readonly name: string;
    readonly label: string;
    readonly unit?: string;
    readonly group?: string;
    readonly options: readonly DeclaredChoiceOptionInput[];
}

export interface DeclaredBooleanParameterInput {
    readonly type: 'boolean';
    readonly cellId: string;
    readonly name: string;
    readonly label: string;
    readonly unit?: string;
    readonly group?: string;
    readonly trueLabel?: string;
    readonly falseLabel?: string;
}

export type DeclaredParameterInput = DeclaredNumberParameterInput | DeclaredChoiceParameterInput | DeclaredBooleanParameterInput;

const PARAMETER_SET_KEYS = new Set(['schemaVersion', 'recipeId', 'recipeVersion', 'declarations']);
const DECLARATION_KEYS_V1 = new Set(['cellId', 'name', 'label', 'unit', 'type', 'sourceVersion', 'min', 'max', 'step']);
const DECLARATION_KEYS_V2_COMMON = new Set(['cellId', 'name', 'label', 'unit', 'type', 'sourceVersion', 'group']);
const DECLARATION_KEYS_V2_NUMBER = new Set([...DECLARATION_KEYS_V2_COMMON, 'min', 'max', 'step', 'scale']);
const DECLARATION_KEYS_V2_CHOICE = new Set([...DECLARATION_KEYS_V2_COMMON, 'options']);
const DECLARATION_KEYS_V2_BOOLEAN = new Set([...DECLARATION_KEYS_V2_COMMON, 'trueLabel', 'falseLabel']);
const OPTION_KEYS = new Set(['value', 'label']);
const CHOICE_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _./:+%()-]{0,63}$/;
const PARAMETER_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const RESERVED_PARAMETER_NAMES = new Set([
    'False',
    'None',
    'True',
    'and',
    'as',
    'assert',
    'async',
    'await',
    'break',
    'class',
    'continue',
    'def',
    'del',
    'elif',
    'else',
    'except',
    'finally',
    'for',
    'from',
    'global',
    'if',
    'import',
    'in',
    'is',
    'lambda',
    'nonlocal',
    'not',
    'or',
    'pass',
    'raise',
    'return',
    'try',
    'while',
    'with',
    'yield',
    '__debug__'
]);
const RECIPE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const RECIPE_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const SOURCE_VERSION_PATTERN = /^v1-[0-9a-f]{16}$/;
const PYTHON_LANGUAGES = new Set(['python', 'py', 'python3']);
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const BLANK_LINE_PATTERN = /^[ \t]*$/;
const COMMENT_LINE_PATTERN = /^[ \t]*#.*$/;
const ASSIGNMENT_LINE_PATTERN =
    /^([ \t]*)([A-Za-z_][A-Za-z0-9_]{0,63})([ \t]*=[ \t]*)([+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)([ \t]*(?:#.*)?[ \t]*)$/;
const NUMERIC_LITERAL_PATTERN = /^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const VALUE_ASSIGNMENT_LINE_PATTERN =
    /^([ \t]*)([A-Za-z_][A-Za-z0-9_]{0,63})([ \t]*=[ \t]*)(True|False|"(?:[^"\\\r\n]*)"|'(?:[^'\\\r\n]*)')([ \t]*(?:#.*)?[ \t]*)$/;

function issue(code: DeclaredParameterIssueCode, message: string, extra?: { cellId?: string; name?: string }): DeclaredParameterIssue {
    return {
        code,
        message,
        ...(extra?.cellId ? { cellId: extra.cellId } : {}),
        ...(extra?.name ? { name: extra.name } : {})
    };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function metadataHost(metadata: unknown): Record<string, unknown> | undefined {
    if (!isPlainObject(metadata)) {
        return undefined;
    }
    // The Theia vscode.ipynb serializer keeps the raw nbformat wrapper in metadata.
    if (typeof metadata.nbformat === 'number' && isPlainObject(metadata.metadata)) {
        return metadata.metadata;
    }
    return metadata;
}

function fnv1a32(text: string, seed: number): number {
    let hash = seed >>> 0;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
}

function sourceTemplateVersion(source: string, literalStart: number, literalEnd: number): string {
    // Normalize line endings so Windows/CRLF serializer round-trips keep the
    // same source version while comments, whitespace and code stay exact.
    const template = `${source.slice(0, literalStart)}<NUKE_PARAMETER_VALUE>${source.slice(literalEnd)}`.replace(/\r\n?/g, '\n');
    const first = fnv1a32(template, 0x811c9dc5);
    const second = fnv1a32(`${template.length}:${template}`, 0x9e3779b9);
    return `v1-${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`;
}

/**
 * Parse a dedicated simple numeric assignment cell without executing source.
 * Blank/comment lines and trailing/leading whitespace are allowed; every other
 * statement, annotation, semicolon, expression, function call or second
 * assignment is rejected.
 */
export function parseParameterAssignment(source: string): ParameterAssignmentParseResult {
    if (typeof source !== 'string' || source.length > DECLARED_PARAMETER_LIMITS.maxSourceBytes) {
        return { ok: false, issue: issue('nonliteral-assignment', 'The parameter cell source is invalid or too large.') };
    }
    let assignment: ParsedParameterAssignment | undefined;
    let offset = 0;
    while (offset <= source.length) {
        let lineEnd = offset;
        while (lineEnd < source.length && source[lineEnd] !== '\n' && source[lineEnd] !== '\r') {
            lineEnd += 1;
        }
        const line = source.slice(offset, lineEnd);
        if (!BLANK_LINE_PATTERN.test(line) && !COMMENT_LINE_PATTERN.test(line)) {
            const match = ASSIGNMENT_LINE_PATTERN.exec(line);
            if (!match) {
                return {
                    ok: false,
                    issue: issue(
                        'nonliteral-assignment',
                        'The parameter cell must contain one simple numeric assignment and comments only.'
                    )
                };
            }
            if (assignment) {
                return {
                    ok: false,
                    issue: issue('ambiguous-assignment', 'The parameter cell contains more than one assignment.')
                };
            }
            const name = match[2];
            const literal = match[4];
            if (RESERVED_PARAMETER_NAMES.has(name)) {
                return {
                    ok: false,
                    issue: issue('invalid-declaration', 'The parameter assignment name is a reserved Python keyword.')
                };
            }
            const value = Number(literal);
            if (!NUMERIC_LITERAL_PATTERN.test(literal) || !Number.isFinite(value)) {
                return { ok: false, issue: issue('nonliteral-assignment', 'The parameter value must be a finite numeric literal.') };
            }
            if (!isFloatParameterLiteral(literal) && isUnsafeIntegerNumber(value)) {
                return {
                    ok: false,
                    issue: issue(
                        'value-out-of-precision',
                        'The parameter integer value is outside the exact range supported by this editor.'
                    )
                };
            }
            const literalStart = offset + match[1].length + match[2].length + match[3].length;
            const literalEnd = literalStart + literal.length;
            assignment = {
                kind: 'number',
                name,
                literal,
                literalStart,
                literalEnd,
                value,
                sourceVersion: sourceTemplateVersion(source, literalStart, literalEnd)
            };
        }
        if (lineEnd >= source.length) {
            break;
        }
        if (source[lineEnd] === '\r' && source[lineEnd + 1] === '\n') {
            offset = lineEnd + 2;
        } else {
            offset = lineEnd + 1;
        }
    }
    if (!assignment) {
        return { ok: false, issue: issue('missing-assignment', 'The parameter cell has no simple numeric assignment.') };
    }
    return { ok: true, assignment };
}

/**
 * Parse a simple boolean (`True`/`False`) or unescaped quoted-string
 * assignment in addition to the numeric literal form. Number-only callers keep
 * using {@link parseParameterAssignment}; declarations opt into this parser
 * for choice and boolean parameters. No source is ever executed.
 */
export function parseParameterValueAssignment(source: string): ParameterValueAssignmentParseResult {
    const numeric = parseParameterAssignment(source);
    if (numeric.ok) {
        return { ok: true, assignment: numeric.assignment };
    }
    if (typeof source !== 'string' || source.length > DECLARED_PARAMETER_LIMITS.maxSourceBytes) {
        return numeric;
    }
    let assignment: ParsedParameterValueAssignment | undefined;
    let offset = 0;
    while (offset <= source.length) {
        let lineEnd = offset;
        while (lineEnd < source.length && source[lineEnd] !== '\n' && source[lineEnd] !== '\r') {
            lineEnd += 1;
        }
        const line = source.slice(offset, lineEnd);
        if (!BLANK_LINE_PATTERN.test(line) && !COMMENT_LINE_PATTERN.test(line)) {
            const match = VALUE_ASSIGNMENT_LINE_PATTERN.exec(line);
            if (!match) {
                return numeric;
            }
            if (assignment) {
                return numeric;
            }
            const name = match[2];
            const literal = match[4];
            if (RESERVED_PARAMETER_NAMES.has(name)) {
                return {
                    ok: false,
                    issue: issue('invalid-declaration', 'The parameter assignment name is a reserved Python keyword.')
                };
            }
            const literalStart = offset + match[1].length + match[2].length + match[3].length;
            const literalEnd = literalStart + literal.length;
            const sourceVersion = sourceTemplateVersion(source, literalStart, literalEnd);
            if (literal === 'True' || literal === 'False') {
                assignment = {
                    kind: 'boolean',
                    name,
                    literal,
                    literalStart,
                    literalEnd,
                    value: literal === 'True',
                    sourceVersion
                };
            } else {
                const quote = literal[0] as "'" | '"';
                assignment = {
                    kind: 'string',
                    name,
                    literal,
                    literalStart,
                    literalEnd,
                    value: literal.slice(1, -1),
                    quote,
                    sourceVersion
                };
            }
        }
        if (lineEnd >= source.length) {
            break;
        }
        if (source[lineEnd] === '\r' && source[lineEnd + 1] === '\n') {
            offset = lineEnd + 2;
        } else {
            offset = lineEnd + 1;
        }
    }
    if (!assignment) {
        return numeric;
    }
    return { ok: true, assignment };
}

/** Compute the stable source-version digest for a valid parameter assignment cell. */
export function computeParameterSourceVersion(source: string): string | undefined {
    const parsed = parseParameterValueAssignment(source);
    return parsed.ok ? parsed.assignment.sourceVersion : undefined;
}

function boundedDisplayText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    if (CONTROL_CHARACTER_PATTERN.test(value)) {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > maxLength) {
        return undefined;
    }
    return trimmed;
}

function validFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isUnsafeIntegerNumber(value: number): boolean {
    return Number.isInteger(value) && !Number.isSafeInteger(value);
}

/** True when the source literal is a Python float literal (`.` or `e`/`E`). */
export function isFloatParameterLiteral(literal: string): boolean {
    return /[.eE]/.test(literal);
}

/** True when a finite value lies on the declared min/step grid (decimal tolerant). */
export function isParameterValueOnStep(value: number, min: number, step: number): boolean {
    if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(step) || !(step > 0)) {
        return false;
    }
    const ratio = (value - min) / step;
    if (!Number.isFinite(ratio)) {
        return false;
    }
    const nearest = Math.round(ratio);
    const tolerance = Math.min(1e-6, Math.max(1e-9, Number.EPSILON * 8 * Math.abs(ratio)));
    return Math.abs(ratio - nearest) <= tolerance;
}

/** Highest value <= max reachable on the declared min/step grid. */
export function highestReachableParameterValue(min: number, max: number, step: number): number {
    if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step) || !(step > 0) || max < min) {
        return max;
    }
    if (isParameterValueOnStep(max, min, step)) {
        return max;
    }
    const steps = Math.floor((max - min) / step + 1e-9);
    return min + Math.max(0, steps) * step;
}

function validateIntegerParameterDeclaration(
    declaration: Pick<DeclaredNumberParameter, 'cellId' | 'name' | 'min' | 'max' | 'step'>,
    assignment: Pick<ParsedNumberAssignment, 'literal'>
): DeclaredParameterIssue | undefined {
    if (isFloatParameterLiteral(assignment.literal)) {
        return undefined;
    }
    if (!Number.isSafeInteger(declaration.min) || !Number.isSafeInteger(declaration.max) || !Number.isSafeInteger(declaration.step)) {
        return issue('invalid-declaration', `The integer parameter '${declaration.name}' requires integer bounds and step.`, {
            cellId: declaration.cellId,
            name: declaration.name
        });
    }
    return undefined;
}

function validateChoiceOptions(raw: unknown): DeclaredChoiceOption[] | undefined {
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > DECLARED_PARAMETER_LIMITS.maxOptions) {
        return undefined;
    }
    const options: DeclaredChoiceOption[] = [];
    const values = new Set<string>();
    for (const candidate of raw) {
        if (!isPlainObject(candidate) || Object.keys(candidate).some((key) => !OPTION_KEYS.has(key))) {
            return undefined;
        }
        if (typeof candidate.value !== 'string' || !CHOICE_VALUE_PATTERN.test(candidate.value) || values.has(candidate.value)) {
            return undefined;
        }
        let label: string | undefined;
        if (candidate.label !== undefined) {
            label = boundedDisplayText(candidate.label, DECLARED_PARAMETER_LIMITS.maxLabelLength);
            if (!label) {
                return undefined;
            }
        }
        values.add(candidate.value);
        options.push({ value: candidate.value, ...(label ? { label } : {}) });
    }
    return options;
}

function validateDeclaredNumberBody(
    raw: Record<string, unknown>,
    identity: {
        readonly cellId: string;
        readonly name: string;
        readonly label: string;
        readonly unit: string;
        readonly sourceVersion: string;
    },
    extra: { readonly group?: string; readonly allowScale: boolean }
): { ok: true; declaration: DeclaredNumberParameter } | { ok: false; issue: DeclaredParameterIssue } {
    const { cellId, name } = identity;
    const min = raw.min;
    const max = raw.max;
    const step = raw.step;
    if (!validFiniteNumber(min) || !validFiniteNumber(max) || !validFiniteNumber(step)) {
        return {
            ok: false,
            issue: issue('invalid-declaration', `The declaration for '${name}' has an invalid range or step.`, { cellId, name })
        };
    }
    if (isUnsafeIntegerNumber(min) || isUnsafeIntegerNumber(max) || isUnsafeIntegerNumber(step)) {
        return {
            ok: false,
            issue: issue('value-out-of-precision', `The declaration for '${name}' uses an integer outside the exact supported range.`, {
                cellId,
                name
            })
        };
    }
    if (!(min < max) || !(step > 0)) {
        return {
            ok: false,
            issue: issue('invalid-declaration', `The declaration for '${name}' has an invalid range or step.`, { cellId, name })
        };
    }
    let scale: DeclaredNumberScale | undefined;
    if (raw.scale !== undefined) {
        if (!extra.allowScale || (raw.scale !== 'linear' && raw.scale !== 'log')) {
            return {
                ok: false,
                issue: issue('invalid-declaration', `The declaration for '${name}' has an unsupported scale.`, { cellId, name })
            };
        }
        scale = raw.scale;
        if (scale === 'log' && !(min > 0)) {
            return {
                ok: false,
                issue: issue('invalid-declaration', `The logarithmic parameter '${name}' requires a positive minimum.`, {
                    cellId,
                    name
                })
            };
        }
    }
    return {
        ok: true,
        declaration: {
            cellId,
            name,
            label: identity.label,
            unit: identity.unit,
            type: 'number',
            sourceVersion: identity.sourceVersion,
            min,
            max,
            step,
            ...(scale ? { scale } : {}),
            ...(extra.group ? { group: extra.group } : {})
        }
    };
}

function validateDeclaredParameter(
    raw: unknown,
    schemaVersion: 1 | 2
): { ok: true; declaration: DeclaredParameter } | { ok: false; issue: DeclaredParameterIssue } {
    if (!isPlainObject(raw)) {
        return { ok: false, issue: issue('invalid-declaration', 'A parameter declaration is malformed.') };
    }
    if (schemaVersion === 1) {
        if (Object.keys(raw).some((key) => !DECLARATION_KEYS_V1.has(key))) {
            return { ok: false, issue: issue('unsupported-schema', 'A parameter declaration contains unsupported fields.') };
        }
        const cellId = typeof raw.cellId === 'string' && isValidCellId(raw.cellId) ? raw.cellId : undefined;
        const name =
            typeof raw.name === 'string' && PARAMETER_NAME_PATTERN.test(raw.name) && !RESERVED_PARAMETER_NAMES.has(raw.name)
                ? raw.name
                : undefined;
        if (!cellId || !name) {
            return { ok: false, issue: issue('invalid-declaration', 'A parameter declaration has an invalid cell id or name.') };
        }
        const label = boundedDisplayText(raw.label, DECLARED_PARAMETER_LIMITS.maxLabelLength);
        const unit = boundedDisplayText(raw.unit, DECLARED_PARAMETER_LIMITS.maxUnitLength);
        const sourceVersion =
            typeof raw.sourceVersion === 'string' && SOURCE_VERSION_PATTERN.test(raw.sourceVersion) ? raw.sourceVersion : undefined;
        if (raw.type !== 'number' || !label || !unit || !sourceVersion) {
            return {
                ok: false,
                issue: issue(
                    'invalid-declaration',
                    `The declaration for '${name}' has an unsupported type, label, unit or source version.`,
                    {
                        cellId,
                        name
                    }
                )
            };
        }
        return validateDeclaredNumberBody(raw, { cellId, name, label, unit, sourceVersion }, { allowScale: false });
    }
    const type = raw.type;
    if (type !== 'number' && type !== 'choice' && type !== 'boolean') {
        return { ok: false, issue: issue('invalid-declaration', 'A parameter declaration has an unsupported type.') };
    }
    const allowedKeys =
        type === 'number' ? DECLARATION_KEYS_V2_NUMBER : type === 'choice' ? DECLARATION_KEYS_V2_CHOICE : DECLARATION_KEYS_V2_BOOLEAN;
    if (Object.keys(raw).some((key) => !allowedKeys.has(key))) {
        return { ok: false, issue: issue('unsupported-schema', 'A parameter declaration contains unsupported fields.') };
    }
    const cellId = typeof raw.cellId === 'string' && isValidCellId(raw.cellId) ? raw.cellId : undefined;
    const name =
        typeof raw.name === 'string' && PARAMETER_NAME_PATTERN.test(raw.name) && !RESERVED_PARAMETER_NAMES.has(raw.name)
            ? raw.name
            : undefined;
    if (!cellId || !name) {
        return { ok: false, issue: issue('invalid-declaration', 'A parameter declaration has an invalid cell id or name.') };
    }
    const label = boundedDisplayText(raw.label, DECLARED_PARAMETER_LIMITS.maxLabelLength);
    const sourceVersion =
        typeof raw.sourceVersion === 'string' && SOURCE_VERSION_PATTERN.test(raw.sourceVersion) ? raw.sourceVersion : undefined;
    if (!label || !sourceVersion) {
        return {
            ok: false,
            issue: issue('invalid-declaration', `The declaration for '${name}' has an invalid label or source version.`, {
                cellId,
                name
            })
        };
    }
    let unit: string | undefined;
    if (type === 'number') {
        unit = boundedDisplayText(raw.unit, DECLARED_PARAMETER_LIMITS.maxUnitLength);
        if (!unit) {
            return {
                ok: false,
                issue: issue('invalid-declaration', `The declaration for '${name}' requires a display unit.`, { cellId, name })
            };
        }
    } else if (raw.unit !== undefined) {
        unit = boundedDisplayText(raw.unit, DECLARED_PARAMETER_LIMITS.maxUnitLength);
        if (!unit) {
            return {
                ok: false,
                issue: issue('invalid-declaration', `The declaration for '${name}' has an invalid unit.`, { cellId, name })
            };
        }
    }
    let group: string | undefined;
    if (raw.group !== undefined) {
        group = boundedDisplayText(raw.group, DECLARED_PARAMETER_LIMITS.maxGroupLength);
        if (!group) {
            return {
                ok: false,
                issue: issue('invalid-declaration', `The declaration for '${name}' has an invalid group.`, { cellId, name })
            };
        }
    }
    if (type === 'number') {
        return validateDeclaredNumberBody(
            raw,
            { cellId, name, label, unit: unit as string, sourceVersion },
            { allowScale: true, ...(group ? { group } : {}) }
        );
    }
    if (type === 'choice') {
        const options = validateChoiceOptions(raw.options);
        if (!options) {
            return {
                ok: false,
                issue: issue('invalid-declaration', `The choice parameter '${name}' has invalid options.`, { cellId, name })
            };
        }
        return {
            ok: true,
            declaration: {
                cellId,
                name,
                label,
                ...(unit ? { unit } : {}),
                ...(group ? { group } : {}),
                type: 'choice',
                options,
                sourceVersion
            }
        };
    }
    let trueLabel: string | undefined;
    let falseLabel: string | undefined;
    if (raw.trueLabel !== undefined) {
        trueLabel = boundedDisplayText(raw.trueLabel, DECLARED_PARAMETER_LIMITS.maxLabelLength);
        if (!trueLabel) {
            return {
                ok: false,
                issue: issue('invalid-declaration', `The boolean parameter '${name}' has an invalid true label.`, { cellId, name })
            };
        }
    }
    if (raw.falseLabel !== undefined) {
        falseLabel = boundedDisplayText(raw.falseLabel, DECLARED_PARAMETER_LIMITS.maxLabelLength);
        if (!falseLabel) {
            return {
                ok: false,
                issue: issue('invalid-declaration', `The boolean parameter '${name}' has an invalid false label.`, { cellId, name })
            };
        }
    }
    return {
        ok: true,
        declaration: {
            cellId,
            name,
            label,
            ...(unit ? { unit } : {}),
            ...(group ? { group } : {}),
            type: 'boolean',
            sourceVersion,
            ...(trueLabel ? { trueLabel } : {}),
            ...(falseLabel ? { falseLabel } : {})
        }
    };
}

/** Parse and strictly validate optional declared parameter metadata. */
export function parseDeclaredParameterMetadata(metadata: unknown): {
    readonly set?: DeclaredParameterSet;
    readonly issues: readonly DeclaredParameterIssue[];
} {
    const host = metadataHost(metadata);
    if (!host) {
        return { issues: [] };
    }
    const namespace = host[NUKE_NOTEBOOK_METADATA_NAMESPACE];
    if (!isPlainObject(namespace) || !Object.prototype.hasOwnProperty.call(namespace, 'parameters')) {
        return { issues: [] };
    }
    if (namespace.version !== undefined && namespace.version !== NUKE_NOTEBOOK_PARAMETERS_VERSION) {
        return { issues: [issue('unsupported-schema', 'Optional notebook metadata uses an unsupported version.')] };
    }
    const raw = namespace.parameters;
    if (!isPlainObject(raw)) {
        return { issues: [issue('unsupported-schema', 'Declared parameters use an unsupported schema.')] };
    }
    const schemaVersion = raw.schemaVersion;
    if (
        Object.keys(raw).some((key) => !PARAMETER_SET_KEYS.has(key)) ||
        (schemaVersion !== 1 && schemaVersion !== NUKE_NOTEBOOK_PARAMETERS_SCHEMA_VERSION)
    ) {
        return { issues: [issue('unsupported-schema', 'Declared parameters use an unsupported schema.')] };
    }
    if (typeof raw.recipeId !== 'string' || !RECIPE_ID_PATTERN.test(raw.recipeId)) {
        return { issues: [issue('invalid-declaration', 'The declared parameter recipe id is invalid.')] };
    }
    if (typeof raw.recipeVersion !== 'string' || !RECIPE_VERSION_PATTERN.test(raw.recipeVersion)) {
        return { issues: [issue('invalid-declaration', 'The declared parameter recipe version is invalid.')] };
    }
    if (
        !Array.isArray(raw.declarations) ||
        raw.declarations.length === 0 ||
        raw.declarations.length > DECLARED_PARAMETER_LIMITS.maxDeclarations
    ) {
        return { issues: [issue('invalid-declaration', 'Declared parameter list is missing or exceeds the supported limit.')] };
    }
    const declarations: DeclaredParameter[] = [];
    const names = new Set<string>();
    const cellIds = new Set<string>();
    for (const candidate of raw.declarations) {
        const validated = validateDeclaredParameter(candidate, schemaVersion);
        if (!validated.ok) {
            return { issues: [validated.issue] };
        }
        if (names.has(validated.declaration.name)) {
            return {
                issues: [
                    issue('duplicate-name', `Declared parameter name '${validated.declaration.name}' is duplicated.`, {
                        name: validated.declaration.name
                    })
                ]
            };
        }
        if (cellIds.has(validated.declaration.cellId)) {
            return {
                issues: [
                    issue('duplicate-cell-id', 'More than one declared parameter references the same cell.', {
                        cellId: validated.declaration.cellId
                    })
                ]
            };
        }
        names.add(validated.declaration.name);
        cellIds.add(validated.declaration.cellId);
        declarations.push(validated.declaration);
    }
    return {
        set: {
            schemaVersion,
            recipeId: raw.recipeId,
            recipeVersion: raw.recipeVersion,
            declarations
        },
        issues: []
    };
}

/** Extract the stable nbformat cell id from live or document cell shapes. */
export function extractParameterCellId(cell: ParameterCellLike): string | undefined {
    if (typeof cell.id === 'string' && cell.id.trim().length > 0) {
        return cell.id.trim();
    }
    const metadata = cell.metadata;
    if (!isPlainObject(metadata)) {
        return undefined;
    }
    for (const key of ['id', 'cellId', 'cell_id']) {
        const value = metadata[key];
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim();
        }
    }
    return undefined;
}

/** Read cell source consistently for live models and `.ipynb` documents. */
export function readParameterCellSource(cell: ParameterCellLike): string {
    if (typeof cell.source === 'string') {
        return cell.source;
    }
    if (Array.isArray(cell.source) && cell.source.every((line) => typeof line === 'string')) {
        return cell.source.join('');
    }
    return '';
}

/**
 * Resolve validated declarations against cells. Invalid/moved/edited cells are
 * rejected with bounded issue codes; no metadata label or raw source is echoed.
 */
export function resolveDeclaredParameters(metadata: unknown, cells: readonly ParameterCellLike[]): ResolvedParameterSet {
    const parsed = parseDeclaredParameterMetadata(metadata);
    if (!parsed.set) {
        return { parameters: [], issues: parsed.issues };
    }
    const cellsById = new Map<string, ParameterCellLike[]>();
    for (const cell of cells) {
        const id = extractParameterCellId(cell);
        if (!id) {
            continue;
        }
        const existing = cellsById.get(id);
        if (existing) {
            existing.push(cell);
        } else {
            cellsById.set(id, [cell]);
        }
    }
    const parameters: ResolvedDeclaredParameter[] = [];
    const issues: DeclaredParameterIssue[] = [];
    for (const declaration of parsed.set.declarations) {
        const matching = cellsById.get(declaration.cellId) ?? [];
        const extra = { cellId: declaration.cellId, name: declaration.name };
        if (matching.length === 0) {
            issues.push(issue('missing-cell', `The cell for '${declaration.name}' is no longer in the notebook.`, extra));
            continue;
        }
        if (matching.length > 1) {
            issues.push(issue('ambiguous-cell', `The cell id for '${declaration.name}' is not unique.`, extra));
            continue;
        }
        const cell = matching[0];
        if (cell.cellType !== undefined && cell.cellType !== 'code') {
            issues.push(issue('cell-not-code', `The declared parameter '${declaration.name}' is not in a code cell.`, extra));
            continue;
        }
        if (cell.cellKind !== undefined && cell.cellKind !== 2) {
            issues.push(issue('cell-not-code', `The declared parameter '${declaration.name}' is not in a code cell.`, extra));
            continue;
        }
        if (cell.language !== undefined && !PYTHON_LANGUAGES.has(cell.language.trim().toLowerCase())) {
            issues.push(issue('cell-not-code', `The declared parameter '${declaration.name}' is not in a Python cell.`, extra));
            continue;
        }
        const source = readParameterCellSource(cell);
        const assignmentResult = declaration.type === 'number' ? parseParameterAssignment(source) : parseParameterValueAssignment(source);
        if (!assignmentResult.ok) {
            const code =
                assignmentResult.issue.code === 'missing-assignment' ||
                assignmentResult.issue.code === 'ambiguous-assignment' ||
                assignmentResult.issue.code === 'value-out-of-precision'
                    ? assignmentResult.issue.code
                    : 'nonliteral-assignment';
            issues.push(issue(code, assignmentResult.issue.message, extra));
            continue;
        }
        const assignment = assignmentResult.assignment;
        if (assignment.name !== declaration.name) {
            issues.push(issue('name-mismatch', `The declaration for '${declaration.name}' does not match the cell assignment.`, extra));
            continue;
        }
        if (assignment.sourceVersion !== declaration.sourceVersion) {
            issues.push(issue('source-version-mismatch', `The source for '${declaration.name}' changed since it was declared.`, extra));
            continue;
        }
        const cellIndex = cells.findIndex((candidate) => candidate === cell);
        const resolvedBase = { cellHandle: cell.handle, cellIndex, source };
        if (declaration.type === 'number') {
            if (assignment.kind !== 'number') {
                issues.push(issue('type-mismatch', `The declared parameter '${declaration.name}' expects a numeric literal.`, extra));
                continue;
            }
            const integerIssue = validateIntegerParameterDeclaration(declaration, assignment);
            if (integerIssue) {
                issues.push(integerIssue);
                continue;
            }
            if (assignment.value < declaration.min || assignment.value > declaration.max) {
                issues.push(
                    issue('value-out-of-range', `The current value of '${declaration.name}' is outside its declared range.`, extra)
                );
                continue;
            }
            parameters.push({ ...declaration, ...resolvedBase, value: assignment.value, assignment });
            continue;
        }
        if (declaration.type === 'choice') {
            if (assignment.kind !== 'string') {
                issues.push(issue('type-mismatch', `The declared parameter '${declaration.name}' expects a quoted string literal.`, extra));
                continue;
            }
            if (!declaration.options.some((option) => option.value === assignment.value)) {
                issues.push(issue('value-not-allowed', `The current value of '${declaration.name}' is not a declared option.`, extra));
                continue;
            }
            parameters.push({ ...declaration, ...resolvedBase, value: assignment.value, assignment });
            continue;
        }
        if (assignment.kind !== 'boolean') {
            issues.push(issue('type-mismatch', `The declared parameter '${declaration.name}' expects True or False.`, extra));
            continue;
        }
        parameters.push({ ...declaration, ...resolvedBase, value: assignment.value, assignment });
    }
    return {
        recipeId: parsed.set.recipeId,
        recipeVersion: parsed.set.recipeVersion,
        parameters,
        issues
    };
}

/** Format a validated numeric value as a finite Python-compatible literal. */
export function formatParameterLiteral(value: number, floatLiteral = false): string {
    if (!Number.isFinite(value)) {
        throw new RangeError('Parameter value must be finite.');
    }
    const text = String(Object.is(value, -0) ? 0 : value);
    if (floatLiteral && !isFloatParameterLiteral(text)) {
        return `${text}.0`;
    }
    return text;
}

/**
 * Build a fresh, single-literal edit after rechecking the declaration, cell
 * identity, source version and current value. Throws never; failures return a
 * bounded stale/invalid issue.
 */
export function prepareParameterEdit(
    metadata: unknown,
    cells: readonly ParameterCellLike[],
    target: DeclaredParameterEditTarget,
    newValue: ParameterScalar
): PrepareParameterEditResult {
    if (typeof newValue === 'number' && !Number.isFinite(newValue)) {
        return { ok: false, issue: issue('invalid-value', 'Enter a finite number.') };
    }
    const resolved = resolveDeclaredParameters(metadata, cells);
    const parameter = resolved.parameters.find((candidate) => candidate.cellId === target.cellId && candidate.name === target.name);
    if (!parameter) {
        const matchingIssue = resolved.issues.find((candidate) => candidate.cellId === target.cellId && candidate.name === target.name);
        return {
            ok: false,
            issue:
                matchingIssue ??
                issue('stale-parameter', 'The declared parameter is no longer present or valid.', {
                    cellId: target.cellId,
                    name: target.name
                })
        };
    }
    if (parameter.sourceVersion !== target.sourceVersion) {
        return {
            ok: false,
            issue: issue('source-version-mismatch', 'The parameter source changed before this edit could be applied.', {
                cellId: target.cellId,
                name: target.name
            })
        };
    }
    if (target.cellHandle !== undefined && parameter.cellHandle !== target.cellHandle) {
        return {
            ok: false,
            issue: issue('stale-parameter', 'The parameter cell was replaced before this edit could be applied.', {
                cellId: target.cellId,
                name: target.name
            })
        };
    }
    if (target.expectedValue !== undefined && parameter.value !== target.expectedValue) {
        return {
            ok: false,
            issue: issue('stale-parameter', 'The current parameter value changed before this edit could be applied.', {
                cellId: target.cellId,
                name: target.name
            })
        };
    }
    let literal: string;
    if (parameter.type === 'number') {
        if (typeof newValue !== 'number' || !Number.isFinite(newValue)) {
            return {
                ok: false,
                issue: issue('invalid-value', 'Enter a finite number.', { cellId: target.cellId, name: target.name })
            };
        }
        const floatLiteral = isFloatParameterLiteral(parameter.assignment.literal);
        if (!floatLiteral) {
            if (!Number.isInteger(newValue)) {
                return {
                    ok: false,
                    issue: issue('invalid-value', 'Enter a whole number for this integer parameter.', {
                        cellId: target.cellId,
                        name: target.name
                    })
                };
            }
            if (!Number.isSafeInteger(newValue)) {
                return {
                    ok: false,
                    issue: issue('value-out-of-precision', 'Enter an exactly representable integer value.', {
                        cellId: target.cellId,
                        name: target.name
                    })
                };
            }
        }
        if (newValue < parameter.min || newValue > parameter.max) {
            return {
                ok: false,
                issue: issue('value-out-of-range', `Value must be between ${parameter.min} and ${parameter.max} ${parameter.unit}.`, {
                    cellId: target.cellId,
                    name: target.name
                })
            };
        }
        if (
            isParameterValueOnStep(parameter.value, parameter.min, parameter.step) &&
            !isParameterValueOnStep(newValue, parameter.min, parameter.step)
        ) {
            return {
                ok: false,
                issue: issue('invalid-value', `Value must align to step ${parameter.step}.`, {
                    cellId: target.cellId,
                    name: target.name
                })
            };
        }
        literal = formatParameterLiteral(newValue, floatLiteral);
    } else if (parameter.type === 'choice') {
        if (typeof newValue !== 'string' || !parameter.options.some((option) => option.value === newValue)) {
            return {
                ok: false,
                issue: issue('value-not-allowed', 'Choose one of the declared options.', {
                    cellId: target.cellId,
                    name: target.name
                })
            };
        }
        literal = `${parameter.assignment.quote}${newValue}${parameter.assignment.quote}`;
    } else {
        if (typeof newValue !== 'boolean') {
            return {
                ok: false,
                issue: issue('invalid-value', 'Enter True or False.', { cellId: target.cellId, name: target.name })
            };
        }
        literal = newValue ? 'True' : 'False';
    }
    const newSource = `${parameter.source.slice(0, parameter.assignment.literalStart)}${literal}${parameter.source.slice(
        parameter.assignment.literalEnd
    )}`;
    const reparsed = parseParameterValueAssignment(newSource);
    if (
        !reparsed.ok ||
        reparsed.assignment.kind !== parameter.assignment.kind ||
        reparsed.assignment.name !== parameter.name ||
        reparsed.assignment.value !== newValue ||
        reparsed.assignment.sourceVersion !== parameter.sourceVersion
    ) {
        return {
            ok: false,
            issue: issue('invalid-declaration', 'The generated parameter source is invalid.', {
                cellId: target.cellId,
                name: target.name
            })
        };
    }
    return { ok: true, edit: { parameter, value: newValue, literal, newSource } };
}

/** Validate and compute declarations for a reviewed notebook document. */
export function createDeclaredParameterSet(
    document: NotebookDocument,
    recipeId: string,
    recipeVersion: string,
    inputs: readonly DeclaredParameterInput[]
): { readonly ok: true; readonly set: DeclaredParameterSet } | { readonly ok: false; readonly issue: DeclaredParameterIssue } {
    if (typeof recipeId !== 'string' || !RECIPE_ID_PATTERN.test(recipeId)) {
        return { ok: false, issue: issue('invalid-declaration', 'The declared parameter recipe id is invalid.') };
    }
    if (typeof recipeVersion !== 'string' || !RECIPE_VERSION_PATTERN.test(recipeVersion)) {
        return { ok: false, issue: issue('invalid-declaration', 'The declared parameter recipe version is invalid.') };
    }
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > DECLARED_PARAMETER_LIMITS.maxDeclarations) {
        return { ok: false, issue: issue('invalid-declaration', 'Declared parameter list is missing or exceeds the supported limit.') };
    }
    const cells: ParameterCellLike[] = document.cells.map((cell, index) => ({
        handle: index,
        id: cell.id,
        source: cell.source,
        metadata: cell.metadata,
        cellType: cell.cell_type
    }));
    const schemaVersion: 1 | 2 = inputs.some((input) => {
        const type = input.type ?? 'number';
        return type !== 'number' || input.group !== undefined || (type === 'number' && input.scale !== undefined);
    })
        ? 2
        : 1;
    const declarations: DeclaredParameter[] = [];
    for (const input of inputs) {
        const type = input.type ?? 'number';
        const common = {
            cellId: input.cellId,
            name: input.name,
            label: input.label,
            sourceVersion: 'v1-0000000000000000',
            ...('group' in input && input.group !== undefined ? { group: input.group } : {}),
            ...(input.unit !== undefined ? { unit: input.unit } : {})
        };
        const rawDeclaration: Record<string, unknown> =
            type === 'choice'
                ? { ...common, type: 'choice', options: 'options' in input ? input.options : undefined }
                : type === 'boolean'
                  ? {
                        ...common,
                        type: 'boolean',
                        ...('trueLabel' in input && input.trueLabel !== undefined ? { trueLabel: input.trueLabel } : {}),
                        ...('falseLabel' in input && input.falseLabel !== undefined ? { falseLabel: input.falseLabel } : {})
                    }
                  : {
                        ...common,
                        type: 'number',
                        min: 'min' in input ? input.min : undefined,
                        max: 'max' in input ? input.max : undefined,
                        step: 'step' in input ? input.step : undefined,
                        ...('scale' in input && input.scale !== undefined ? { scale: input.scale } : {})
                    };
        if (schemaVersion === 1) {
            delete rawDeclaration.group;
            delete rawDeclaration.scale;
        }
        const probe = validateDeclaredParameter(rawDeclaration, schemaVersion);
        if (!probe.ok) {
            return { ok: false, issue: probe.issue };
        }
        if (declarations.some((entry) => entry.name === input.name || entry.cellId === input.cellId)) {
            return {
                ok: false,
                issue: issue(
                    declarations.some((entry) => entry.name === input.name) ? 'duplicate-name' : 'duplicate-cell-id',
                    'Declared parameter names and cells must be unique.',
                    { cellId: input.cellId, name: input.name }
                )
            };
        }
        const cell = cells.find((candidate) => extractParameterCellId(candidate) === input.cellId);
        if (!cell) {
            return {
                ok: false,
                issue: issue('missing-cell', `The cell for '${input.name}' is not present.`, { cellId: input.cellId, name: input.name })
            };
        }
        const parsed = parseParameterValueAssignment(readParameterCellSource(cell));
        if (!parsed.ok) {
            return { ok: false, issue: { ...parsed.issue, cellId: input.cellId, name: input.name } };
        }
        if (parsed.assignment.name !== input.name) {
            return {
                ok: false,
                issue: issue('name-mismatch', `The declaration for '${input.name}' does not match the cell assignment.`, {
                    cellId: input.cellId,
                    name: input.name
                })
            };
        }
        if (probe.declaration.type === 'number') {
            if (parsed.assignment.kind !== 'number') {
                return {
                    ok: false,
                    issue: issue('type-mismatch', `The declaration for '${input.name}' expects a numeric literal.`, {
                        cellId: input.cellId,
                        name: input.name
                    })
                };
            }
            const integerIssue = validateIntegerParameterDeclaration(probe.declaration, parsed.assignment);
            if (integerIssue) {
                return { ok: false, issue: integerIssue };
            }
            if (parsed.assignment.value < probe.declaration.min || parsed.assignment.value > probe.declaration.max) {
                return {
                    ok: false,
                    issue: issue('value-out-of-range', `The current value of '${input.name}' is outside its declared range.`, {
                        cellId: input.cellId,
                        name: input.name
                    })
                };
            }
        } else if (probe.declaration.type === 'choice') {
            if (parsed.assignment.kind !== 'string') {
                return {
                    ok: false,
                    issue: issue('type-mismatch', `The declaration for '${input.name}' expects a quoted string literal.`, {
                        cellId: input.cellId,
                        name: input.name
                    })
                };
            }
            if (!probe.declaration.options.some((option) => option.value === parsed.assignment.value)) {
                return {
                    ok: false,
                    issue: issue('value-not-allowed', `The current value of '${input.name}' is not a declared option.`, {
                        cellId: input.cellId,
                        name: input.name
                    })
                };
            }
        } else if (parsed.assignment.kind !== 'boolean') {
            return {
                ok: false,
                issue: issue('type-mismatch', `The declaration for '${input.name}' expects True or False.`, {
                    cellId: input.cellId,
                    name: input.name
                })
            };
        }
        declarations.push({ ...probe.declaration, sourceVersion: parsed.assignment.sourceVersion });
    }
    const set: DeclaredParameterSet = { schemaVersion, recipeId, recipeVersion, declarations };
    const revalidated = parseDeclaredParameterMetadata({
        [NUKE_NOTEBOOK_METADATA_NAMESPACE]: { version: NUKE_NOTEBOOK_PARAMETERS_VERSION, parameters: set }
    });
    if (!revalidated.set) {
        return { ok: false, issue: revalidated.issues[0] ?? issue('invalid-declaration', 'Declared parameters are invalid.') };
    }
    return { ok: true, set: revalidated.set };
}

/**
 * Inject validated declared parameter metadata while preserving all other
 * notebook/cell content and metadata. Declarations loaded from disk remain
 * optional and removing the namespace leaves ordinary Python source.
 */
export function injectOptionalParameters(document: NotebookDocument, parameterSet: DeclaredParameterSet): NotebookDocument {
    const copy = snapshotDocument(document);
    const validated = parseDeclaredParameterMetadata({
        [NUKE_NOTEBOOK_METADATA_NAMESPACE]: { version: NUKE_NOTEBOOK_PARAMETERS_VERSION, parameters: parameterSet }
    });
    if (!validated.set) {
        return copy;
    }
    const metadata = isPlainObject(copy.metadata) ? copy.metadata : {};
    const existingNamespace = isPlainObject(metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE])
        ? (metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE] as Record<string, unknown>)
        : {};
    copy.metadata = {
        ...metadata,
        [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
            ...existingNamespace,
            version: existingNamespace.version ?? NUKE_NOTEBOOK_PROVENANCE_VERSION,
            parameters: {
                schemaVersion: validated.set.schemaVersion,
                recipeId: validated.set.recipeId,
                recipeVersion: validated.set.recipeVersion,
                declarations: validated.set.declarations.map((declaration) => ({ ...declaration }))
            }
        }
    };
    return copy;
}
