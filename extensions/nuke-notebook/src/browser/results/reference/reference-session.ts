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
 * Portable Reference comparison session state machine and async controller.
 *
 * Reference state is in-memory only. The controller neither reads workspace
 * files nor mutates ordinary Results pins, comparisons, kernels or notebooks.
 * Per-side request tickets and a non-reused session epoch suppress stale file
 * completions across clear, trust loss, workspace changes and disposal.
 *
 * @module nuke-notebook/browser/results/reference
 */

import {
    CALCULATION_EVIDENCE_OPTIONS,
    EVIDENCE_OPTIONS,
    REFERENCE_CSV_LIMITS,
    REFERENCE_TEXT_LIMITS,
    SAMPLING_OPTIONS,
    SPECTRAL_DECLARATION_OPTIONS,
    UNCERTAINTY_TYPE_OPTIONS,
    createEmptyMeaningDraft,
    createEmptySourceDraft,
    isSamplingCompatibleWithGrid
} from './reference-types';
import type {
    Applied,
    CalculationEvidence,
    CalculationSeries,
    CalculationSource,
    Draft,
    Evidence,
    Issue,
    Mapping,
    Meaning,
    MeaningDraft,
    Metric,
    NotebookMapping,
    Outcome,
    ParsedCsv,
    ReferenceSeries,
    ReferenceSource,
    ResolveCalculation,
    Role,
    Row,
    Sampling,
    SelectedRef,
    Series,
    Session,
    SideDraft,
    Source,
    SourceDraft,
    SpectralDeclaration,
    UncertaintyType
} from './reference-types';
import { parseReferenceCsv, mapReferenceSeries } from './reference-csv';
import { isUnsafeReferenceNumber, validateReferenceMeaning, validateReferenceSeries, validateReferenceSource } from './reference-metadata';
import { analyseReference } from './reference-analysis';
import { REFERENCE_DIGEST_UNAVAILABLE_MESSAGE, readReferenceCsv } from './reference-source';
import type { LocalFileLike, ReferenceCsvParser, ReferenceCsvReadOutcome, ReferenceSourceError } from './reference-source';

/** Analysis hooks supplied by the shared CSV/metadata/analysis modules. */
export interface ReferenceAnalysisApi {
    readonly parseCsv: ReferenceCsvParser;
    readonly mapSeries: (parsed: ParsedCsv, mapping: Mapping, source: Source, meaning: Meaning, role: Role) => Outcome<Series>;
    readonly validateMeaning: (meaning: Meaning, role: Role) => Outcome<Meaning>;
    readonly validateSource: (source: Source, role: Role) => Outcome<Source>;
    readonly validateSeries: (series: Series, role: Role) => Outcome<Series>;
    readonly analyse: (reference: ReferenceSeries, calculation: CalculationSeries) => Outcome<readonly Row[]>;
}

export type MappingGridKind = 'points' | 'bins';
export type MappingField = 'x' | 'y' | 'u' | 'low' | 'high';

export interface MappingInputs {
    readonly kind: MappingGridKind;
    readonly x?: number;
    readonly y?: number;
    readonly u?: number;
    readonly low?: number;
    readonly high?: number;
}

export interface CalculationPreview {
    readonly ref: SelectedRef;
    readonly mapping: NotebookMapping;
    readonly label: string;
    readonly run: string;
    readonly x: readonly number[];
    readonly y: readonly number[];
    readonly u?: readonly number[];
    readonly hints: Partial<Meaning>;
    readonly constraints?: Partial<Meaning>;
    readonly hintConflicts: readonly string[];
}

/** Derived read-only view consumed by ReferenceSetup and the composed panel. */
export interface ReferenceSessionView {
    readonly session: Session;
    readonly appliedDraft?: Draft;
    readonly diverged: boolean;
    readonly trusted: boolean;
    readonly disposed: boolean;
    readonly pending: Readonly<Record<Role, boolean>>;
    readonly canApply: boolean;
    readonly validationIssues: readonly Issue[];
    readonly mappingInputs: Readonly<Record<Role, MappingInputs>>;
    readonly calculationPreview?: CalculationPreview;
    readonly calculationConstraints: Partial<Meaning>;
    readonly hintsConflicts: readonly string[];
}

export type ReferenceApplyFailureCode = 'disposed' | 'untrusted' | 'pending' | 'invalid' | 'stale-source' | 'analysis';

export type ReferenceApplyResult =
    | Readonly<{ readonly ok: true; readonly applied: Applied }>
    | Readonly<{
          readonly ok: false;
          readonly code: ReferenceApplyFailureCode;
          readonly issues: readonly Issue[];
          readonly message: string;
      }>;

export interface ReferenceSessionControllerOptions {
    /** Confirmed workspace trust; checked synchronously before reads and publication. */
    readonly isWorkspaceTrusted: () => boolean;
    /** Workspace identity used to detect switches even if the host forgets to call resetWorkspace. */
    readonly workspaceId?: () => string;
    readonly resolveCalculation?: ResolveCalculation;
    readonly now?: () => number;
    readonly nextId?: () => string;
    readonly onNotice?: (message: string, kind: 'info' | 'warning') => void;
    /** Shared parser/validation/analysis hooks; defaults are wired by the session module. */
    readonly analysis?: Partial<ReferenceAnalysisApi>;
}

interface ReadTicket {
    readonly epoch: number;
    readonly role: Role;
    readonly request: number;
    readonly id: string;
}

interface AppliedExtras {
    readonly mappingInputs: Readonly<Record<Role, MappingInputs>>;
    readonly calculationPreview?: CalculationPreview;
    readonly calculationConstraints: Partial<Meaning>;
    readonly hintsConflicts: readonly string[];
}

const REQUIRED_MEANING_FIELDS: readonly (keyof MeaningDraft)[] = [
    'quantity',
    'unit',
    'coordinate',
    'coordinateUnit',
    'sampling',
    'normalization',
    'region',
    'state',
    'spectral'
];
const MEANING_FIELDS: readonly (keyof MeaningDraft)[] = [
    'quantity',
    'unit',
    'coordinate',
    'coordinateUnit',
    'sampling',
    'normalization',
    'region',
    'state',
    'particle',
    'score',
    'spectral',
    'uncertaintyMeaning'
];
const MEANING_CONSTRAINT_KEYS: readonly (keyof MeaningDraft)[] = MEANING_FIELDS;
const SAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const ABSOLUTE_PATH_LIKE = /^(?:file:\/\/|[A-Za-z]:[\\/]|[\\/])/i;

const MEANING_MESSAGES: Readonly<Record<string, string>> = {
    quantity: 'Enter the quantity name.',
    unit: 'Enter the y unit (use 1 for dimensionless).',
    coordinate: 'Enter the coordinate name.',
    coordinateUnit: 'Enter the coordinate unit.',
    sampling: 'Choose the sampling rule.',
    normalization: 'Enter the normalization (use 1 or absolute total where meaningful).',
    region: 'Enter the region (use whole domain where meaningful).',
    state: 'Enter the state (use steady where meaningful).',
    spectral: 'Choose the data type: non-spectral or spectral.'
};

const DEFAULT_ANALYSIS: ReferenceAnalysisApi = {
    parseCsv: parseReferenceCsv,
    mapSeries: (parsed, mapping, source, meaning, role) => mapReferenceSeries(parsed, mapping, source, meaning, role),
    validateMeaning: (meaning, role) => validateReferenceMeaning(meaning, role),
    validateSource: (source, role) => validateReferenceSource(source, role),
    validateSeries: (series) => validateReferenceSeries(series),
    analyse: (reference, calculation) => analyseReference(reference, calculation)
};

function freeze<T>(value: T): T {
    return Object.freeze(value);
}

function deepClonePlain<T>(value: T): T {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item) => deepClonePlain(item)) as unknown as T;
    }
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (entry !== undefined) {
            output[key] = deepClonePlain(entry);
        }
    }
    return output as T;
}

function deepFreeze<T>(value: T): T {
    if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {
        return value;
    }
    Object.freeze(value);
    if (Array.isArray(value)) {
        for (const item of value) {
            deepFreeze(item);
        }
        return value;
    }
    for (const entry of Object.values(value as Record<string, unknown>)) {
        deepFreeze(entry);
    }
    return value;
}

function freezeDraft(draft: Draft): Draft {
    const copy = deepClonePlain(draft) as { reference: SideDraft; calculation: SideDraft };
    const stripPending = (side: SideDraft): SideDraft => {
        if (side.pendingReadId === undefined) {
            return side;
        }
        const { pendingReadId: _dropped, ...rest } = side;
        void _dropped;
        return rest as SideDraft;
    };
    return deepFreeze({
        reference: stripPending(copy.reference),
        calculation: stripPending(copy.calculation)
    });
}

function freezeParsed(parsed: ParsedCsv): ParsedCsv {
    const copy = deepClonePlain(parsed);
    return deepFreeze(copy);
}

function freezeMeaningDraft(meaning: MeaningDraft): MeaningDraft {
    return freeze({ ...meaning });
}

function createEmptySideDraft(): SideDraft {
    return freeze({
        source: freeze({ ...createEmptySourceDraft() }),
        meaning: freezeMeaningDraft(createEmptyMeaningDraft()),
        transformations: '',
        leadingComments: false,
        confirmed: false
    });
}

function createEmptyDraft(): Draft {
    return freeze({
        reference: createEmptySideDraft(),
        calculation: createEmptySideDraft()
    });
}

export function createInitialSession(epoch = 0): Session {
    return freeze({
        epoch,
        draft: createEmptyDraft(),
        activeMetric: 'delta',
        pendingReadIds: freeze([] as string[]),
        issues: freeze([] as Issue[]),
        revision: 0
    });
}

function isMeaningEmpty(meaning: MeaningDraft): boolean {
    return MEANING_FIELDS.every((field) => (meaning[field] ?? '') === '');
}

function isSideEmpty(side: SideDraft): boolean {
    return (
        side.source.kind === '' &&
        side.source.id === '' &&
        side.source.label === '' &&
        side.source.digest === undefined &&
        side.source.run === undefined &&
        side.source.evidence === '' &&
        side.source.citation === '' &&
        side.source.note === '' &&
        side.source.digestAvailable === true &&
        side.parsed === undefined &&
        side.mapping === undefined &&
        isMeaningEmpty(side.meaning) &&
        side.transformations === '' &&
        side.leadingComments === false &&
        side.confirmed === false &&
        side.sourceRef === undefined &&
        side.notebookMapping === undefined &&
        side.pendingReadId === undefined
    );
}

function isDraftEmpty(draft: Draft): boolean {
    return isSideEmpty(draft.reference) && isSideEmpty(draft.calculation);
}

function cloneMapping(mapping: Mapping): Mapping {
    return mapping.kind === 'points'
        ? freeze({
              kind: 'points' as const,
              x: mapping.x,
              y: mapping.y,
              ...(mapping.u !== undefined ? { u: mapping.u } : {})
          })
        : freeze({
              kind: 'bins' as const,
              low: mapping.low,
              high: mapping.high,
              y: mapping.y,
              ...(mapping.u !== undefined ? { u: mapping.u } : {})
          });
}

function cloneNotebookMapping(mapping: NotebookMapping): NotebookMapping {
    return mapping.kind === 'single-chart'
        ? freeze({ kind: 'single-chart' as const })
        : freeze({
              kind: 'table' as const,
              xId: mapping.xId,
              yId: mapping.yId,
              ...(mapping.uId !== undefined ? { uId: mapping.uId } : {})
          });
}

function cloneSelectedRef(ref: SelectedRef): SelectedRef {
    if (ref.kind === 'pin') {
        return freeze({ kind: 'pin' as const, pinId: ref.pinId });
    }
    const identity = ref.identity;
    return freeze({
        kind: 'output' as const,
        documentKey: ref.documentKey,
        cellHandle: ref.cellHandle,
        outputId: ref.outputId,
        identity: freeze({
            documentKey: identity.documentKey,
            cellHandle: identity.cellHandle,
            outputId: identity.outputId,
            ...(identity.cellId !== undefined ? { cellId: identity.cellId } : {}),
            ...(identity.runId !== undefined ? { runId: identity.runId } : {}),
            ...(identity.executionGeneration !== undefined ? { executionGeneration: identity.executionGeneration } : {}),
            ...(identity.revision !== undefined ? { revision: identity.revision } : {}),
            ...(identity.payloadRevision !== undefined ? { payloadRevision: identity.payloadRevision } : {})
        })
    });
}

function mappingEquals(left: Mapping | undefined, right: Mapping | undefined): boolean {
    if (!left || !right || left.kind !== right.kind) {
        return false;
    }
    if (left.kind === 'points' && right.kind === 'points') {
        return left.x === right.x && left.y === right.y && left.u === right.u;
    }
    if (left.kind === 'bins' && right.kind === 'bins') {
        return left.low === right.low && left.high === right.high && left.y === right.y && left.u === right.u;
    }
    return false;
}

function notebookMappingEquals(left: NotebookMapping, right: NotebookMapping): boolean {
    if (left.kind !== right.kind) {
        return false;
    }
    return left.kind === 'single-chart'
        ? true
        : right.kind === 'table' && left.xId === right.xId && left.yId === right.yId && left.uId === right.uId;
}

function selectedRefKey(ref: SelectedRef): string {
    if (ref.kind === 'pin') {
        return `pin:${ref.pinId}`;
    }
    const identity = ref.identity;
    return [
        'output',
        ref.documentKey,
        String(ref.cellHandle),
        ref.outputId,
        identity.documentKey,
        String(identity.cellHandle),
        identity.outputId,
        identity.cellId ?? '',
        identity.runId ?? '',
        identity.executionGeneration ?? '',
        identity.revision ?? '',
        identity.payloadRevision ?? ''
    ].join('|');
}

function sameOptionalArray(left: readonly number[] | undefined, right: readonly number[] | undefined): boolean {
    if (left === undefined || right === undefined) {
        return left === right;
    }
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) {
            return false;
        }
    }
    return true;
}

function samePartialMeaning(left: Partial<Meaning>, right: Partial<Meaning>): boolean {
    for (const field of MEANING_FIELDS) {
        if ((left[field] ?? '') !== (right[field] ?? '')) {
            return false;
        }
    }
    return true;
}

function arraysEqual(left: readonly number[], right: readonly number[]): boolean {
    return sameOptionalArray(left, right);
}

function normalizeKey(value: string): string {
    return value.normalize('NFC').trim();
}

function stripUnsafeChars(value: unknown, fallback: string, maxCodePoints: number): string {
    if (typeof value !== 'string') {
        return fallback;
    }
    const cleaned = value.replace(SAFE_TEXT, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) {
        return fallback;
    }
    const truncated = Array.from(cleaned).slice(0, maxCodePoints).join('');
    return truncated || fallback;
}

function sanitizeDerivedLabel(value: unknown, fallback: string): string {
    if (typeof value !== 'string') {
        return fallback;
    }
    let text = value.replace(SAFE_TEXT, ' ').replace(/\s+/g, ' ').trim();
    if (!text) {
        return fallback;
    }
    // Notebook labels often begin with a root-relative path. Keep the visible
    // file/cell label while ensuring no path separators or path-like prefixes survive.
    const parts = text.split(' · ');
    const head = parts[0];
    if (head.includes('/') || head.includes('\\') || head.startsWith('~') || /^[A-Za-z]:/.test(head) || /^file:/i.test(head)) {
        const normalized = head.replace(/\\/g, '/');
        const base = normalized
            .slice(normalized.lastIndexOf('/') + 1)
            .replace(/^~+/, '')
            .trim();
        parts[0] = base || fallback;
        text = parts.join(' · ');
    }
    text = text.replace(/\//g, '\u2215').replace(/\\/g, '\u2216');
    if (text.startsWith('~')) {
        text = text.slice(1).trim();
    }
    if (/^[A-Za-z]:/.test(text)) {
        text = text.slice(1).trim();
    }
    if (/^file:/i.test(text)) {
        text = fallback;
    }
    return stripUnsafeChars(text, fallback, REFERENCE_TEXT_LIMITS.maxLabel);
}

function codePointLength(value: string): number {
    return Array.from(value).length;
}

function hasUnsafeText(value: string): boolean {
    return SAFE_TEXT.test(value);
}

function looksLikeAbsolutePath(value: string): boolean {
    const trimmed = value.trim();
    return trimmed.length > 0 && ABSOLUTE_PATH_LIKE.test(trimmed);
}

function canonicalDraft(draft: Draft): unknown {
    const side = (entry: SideDraft): unknown => ({
        source: {
            id: entry.source.id,
            kind: entry.source.kind,
            label: entry.source.label,
            digest: entry.source.digest ?? null,
            run: entry.source.run ?? null,
            evidence: entry.source.evidence,
            citation: entry.source.citation,
            note: entry.source.note,
            digestAvailable: entry.source.digestAvailable
        },
        mapping: entry.mapping
            ? entry.mapping.kind === 'points'
                ? { kind: 'points', x: entry.mapping.x, y: entry.mapping.y, u: entry.mapping.u ?? null }
                : {
                      kind: 'bins',
                      low: entry.mapping.low,
                      high: entry.mapping.high,
                      y: entry.mapping.y,
                      u: entry.mapping.u ?? null
                  }
            : null,
        meaning: {
            quantity: entry.meaning.quantity,
            unit: entry.meaning.unit,
            coordinate: entry.meaning.coordinate,
            coordinateUnit: entry.meaning.coordinateUnit,
            sampling: entry.meaning.sampling,
            normalization: entry.meaning.normalization,
            region: entry.meaning.region,
            state: entry.meaning.state,
            particle: entry.meaning.particle,
            score: entry.meaning.score,
            spectral: entry.meaning.spectral,
            uncertaintyMeaning: entry.meaning.uncertaintyMeaning
        },
        transformations: entry.transformations,
        leadingComments: entry.leadingComments,
        confirmed: entry.confirmed,
        sourceRef: entry.sourceRef
            ? entry.sourceRef.kind === 'pin'
                ? { kind: 'pin', pinId: entry.sourceRef.pinId }
                : {
                      kind: 'output',
                      documentKey: entry.sourceRef.documentKey,
                      cellHandle: entry.sourceRef.cellHandle,
                      outputId: entry.sourceRef.outputId,
                      identity: {
                          documentKey: entry.sourceRef.identity.documentKey,
                          cellHandle: entry.sourceRef.identity.cellHandle,
                          outputId: entry.sourceRef.identity.outputId,
                          cellId: entry.sourceRef.identity.cellId ?? null,
                          runId: entry.sourceRef.identity.runId ?? null,
                          executionGeneration: entry.sourceRef.identity.executionGeneration ?? null,
                          revision: entry.sourceRef.identity.revision ?? null,
                          payloadRevision: entry.sourceRef.identity.payloadRevision ?? null
                      }
                  }
            : null,
        notebookMapping: entry.notebookMapping
            ? entry.notebookMapping.kind === 'single-chart'
                ? { kind: 'single-chart' }
                : {
                      kind: 'table',
                      xId: entry.notebookMapping.xId,
                      yId: entry.notebookMapping.yId,
                      uId: entry.notebookMapping.uId ?? null
                  }
            : null
    });
    return {
        version: 1,
        reference: side(draft.reference),
        calculation: side(draft.calculation)
    };
}

/** Exact canonical draft identity used for applied snapshots and divergence checks. */
export function computeDraftFingerprint(draft: Draft): string {
    return JSON.stringify(canonicalDraft(draft));
}

function meaningFromDraft(draft: MeaningDraft): Meaning | undefined {
    const quantity = draft.quantity.normalize('NFC').trim();
    const unit = draft.unit.normalize('NFC').trim();
    const coordinate = draft.coordinate.normalize('NFC').trim();
    const coordinateUnit = draft.coordinateUnit.normalize('NFC').trim();
    const sampling = draft.sampling;
    const normalization = draft.normalization.normalize('NFC').trim();
    const region = draft.region.normalize('NFC').trim();
    const state = draft.state.normalize('NFC').trim();
    const spectral = String(draft.spectral ?? '')
        .normalize('NFC')
        .trim();
    if (
        !quantity ||
        !unit ||
        !coordinate ||
        !coordinateUnit ||
        !sampling ||
        !SAMPLING_OPTIONS.includes(sampling) ||
        !normalization ||
        !region ||
        !state ||
        !SPECTRAL_DECLARATION_OPTIONS.includes(spectral as SpectralDeclaration)
    ) {
        return undefined;
    }
    const rawUncertainty = String(draft.uncertaintyMeaning ?? '')
        .normalize('NFC')
        .trim();
    if (rawUncertainty !== '' && !UNCERTAINTY_TYPE_OPTIONS.includes(rawUncertainty as UncertaintyType)) {
        return undefined;
    }
    const particle = draft.particle.normalize('NFC').trim();
    const score = draft.score.normalize('NFC').trim();
    const uncertaintyMeaning = rawUncertainty === 'absolute-standard' ? 'absolute-standard' : undefined;
    return freeze({
        quantity,
        unit,
        coordinate,
        coordinateUnit,
        sampling: sampling as Sampling,
        normalization,
        region,
        state,
        spectral: spectral as SpectralDeclaration,
        ...(particle ? { particle } : {}),
        ...(score ? { score } : {}),
        ...(uncertaintyMeaning ? { uncertaintyMeaning } : {})
    });
}

function meaningCandidateForValidation(draft: MeaningDraft): Meaning {
    const particle = normalizeKey(draft.particle);
    const score = normalizeKey(draft.score);
    const spectral = normalizeKey(String(draft.spectral ?? '')) as SpectralDeclaration;
    const uncertaintyMeaning = normalizeKey(String(draft.uncertaintyMeaning ?? ''));
    return freeze({
        quantity: normalizeKey(draft.quantity),
        unit: normalizeKey(draft.unit),
        coordinate: normalizeKey(draft.coordinate),
        coordinateUnit: normalizeKey(draft.coordinateUnit),
        sampling: draft.sampling as Sampling,
        normalization: normalizeKey(draft.normalization),
        region: normalizeKey(draft.region),
        state: normalizeKey(draft.state),
        spectral,
        ...(particle ? { particle } : {}),
        ...(score ? { score } : {}),
        ...(uncertaintyMeaning ? { uncertaintyMeaning: uncertaintyMeaning as UncertaintyType } : {})
    });
}

const REQUIRED_MEANING_VALIDATION_CODES: Readonly<Record<string, string>> = {
    quantity: 'meaning-quantity-required',
    unit: 'meaning-unit-required',
    coordinate: 'meaning-coordinate-required',
    coordinateUnit: 'meaning-coordinate-unit-required',
    normalization: 'meaning-normalization-required',
    region: 'meaning-region-required',
    state: 'meaning-state-required',
    spectral: 'meaning-spectral-required'
};

function buildMappingFromInputs(inputs: MappingInputs): Mapping | undefined {
    const valid = (value: number | undefined): boolean => typeof value === 'number' && Number.isInteger(value) && value >= 0;
    if (inputs.kind === 'points') {
        if (!valid(inputs.x) || !valid(inputs.y)) {
            return undefined;
        }
        return cloneMapping({
            kind: 'points',
            x: inputs.x as number,
            y: inputs.y as number,
            ...(valid(inputs.u) ? { u: inputs.u as number } : {})
        });
    }
    if (!valid(inputs.low) || !valid(inputs.high) || !valid(inputs.y)) {
        return undefined;
    }
    return cloneMapping({
        kind: 'bins',
        low: inputs.low as number,
        high: inputs.high as number,
        y: inputs.y as number,
        ...(valid(inputs.u) ? { u: inputs.u as number } : {})
    });
}

function mappingInputsFromMapping(mapping: Mapping | undefined, fallbackKind: MappingGridKind): MappingInputs {
    if (!mapping) {
        return { kind: fallbackKind };
    }
    if (mapping.kind === 'points') {
        return {
            kind: 'points',
            x: mapping.x,
            y: mapping.y,
            ...(mapping.u !== undefined ? { u: mapping.u } : {})
        };
    }
    return {
        kind: 'bins',
        low: mapping.low,
        high: mapping.high,
        y: mapping.y,
        ...(mapping.u !== undefined ? { u: mapping.u } : {})
    };
}

function validateMappingShape(mapping: Mapping, headerCount: number): string[] {
    const problems: string[] = [];
    const columns: number[] = [];
    if (mapping.kind === 'points') {
        columns.push(mapping.x, mapping.y);
        if (mapping.u !== undefined) {
            columns.push(mapping.u);
        }
    } else {
        columns.push(mapping.low, mapping.high, mapping.y);
        if (mapping.u !== undefined) {
            columns.push(mapping.u);
        }
    }
    if (columns.some((column) => !Number.isInteger(column) || column < 0 || column >= headerCount)) {
        problems.push('mapping-invalid');
    }
    if (new Set(columns).size !== columns.length) {
        problems.push('duplicate-columns');
    }
    return problems;
}

function issue(role: Role | undefined, code: string, message: string): Issue {
    return freeze({
        code,
        message,
        ...(role ? { role } : {})
    });
}

function issueFromOutcome(role: Role, failure: { readonly issues: readonly Issue[] }): readonly Issue[] {
    return freeze(
        failure.issues.map((entry) =>
            entry.role
                ? entry
                : freeze({
                      ...entry,
                      role
                  })
        )
    );
}

function sourceErrorIssues(role: Role, error: ReferenceSourceError): readonly Issue[] {
    if (error.issues && error.issues.length > 0) {
        return issueFromOutcome(role, { issues: error.issues });
    }
    return freeze([issue(role, error.code, error.message)]);
}

function validateText(
    role: Role,
    field: 'label' | 'note' | 'citation' | 'transformations',
    value: string,
    codePrefix: string,
    issues: Issue[]
): void {
    const limit = field === 'label' ? REFERENCE_TEXT_LIMITS.maxLabel : REFERENCE_TEXT_LIMITS.maxNote;
    if (codePointLength(value) > limit) {
        issues.push(issue(role, `${codePrefix}-too-long`, `Shorten this field to ${limit} characters or fewer.`));
    }
    if (hasUnsafeText(value)) {
        issues.push(issue(role, `${codePrefix}-invalid`, 'Remove control characters or direction overrides from this field.'));
    }
    if (
        field === 'label' &&
        (looksLikeAbsolutePath(value) || /[\\/]/.test(value) || value.trim().startsWith('~') || /^[A-Za-z]:/.test(value.trim()))
    ) {
        issues.push(issue(role, `${codePrefix}-invalid`, 'Use a display label without path separators, drive prefixes or a leading "~".'));
    }
    if ((field === 'note' || field === 'citation') && value.trim().toLowerCase().startsWith('file://')) {
        issues.push(issue(role, `${codePrefix}-invalid`, 'Do not include file URLs in provenance text.'));
    }
}

function validateConstraints(raw: Partial<Meaning> | undefined): {
    readonly constraints: Partial<Meaning>;
    readonly issue?: string;
} {
    if (!raw) {
        return { constraints: freeze({}) };
    }
    const constraints: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!MEANING_CONSTRAINT_KEYS.includes(key as keyof MeaningDraft) || value === undefined) {
            if (value === undefined) {
                continue;
            }
            return { constraints: freeze({}), issue: `Unsupported source metadata field: ${key}` };
        }
        if (typeof value !== 'string') {
            return { constraints: freeze({}), issue: `Source metadata for ${key} must be text.` };
        }
        const normalized = normalizeKey(value);
        if (!normalized) {
            return { constraints: freeze({}), issue: `Source metadata for ${key} cannot be empty.` };
        }
        if (key === 'sampling' && !SAMPLING_OPTIONS.includes(normalized as Sampling)) {
            return { constraints: freeze({}), issue: `Unsupported sampling value in source metadata: ${normalized}` };
        }
        if (key === 'spectral' && !SPECTRAL_DECLARATION_OPTIONS.includes(normalized as SpectralDeclaration)) {
            return { constraints: freeze({}), issue: `Unsupported data type in source metadata: ${normalized}` };
        }
        if (key === 'uncertaintyMeaning' && !UNCERTAINTY_TYPE_OPTIONS.includes(normalized as UncertaintyType)) {
            return {
                constraints: freeze({}),
                issue:
                    `Unsupported uncertainty type in source metadata: ${normalized}. ` +
                    'Only absolute standard uncertainty in y units is supported'
            };
        }
        constraints[key] = normalized;
    }
    return { constraints: deepFreeze(constraints) as Partial<Meaning> };
}

function validateHints(raw: Partial<Meaning> | undefined): Partial<Meaning> {
    if (!raw) {
        return freeze({});
    }
    const hints: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!MEANING_CONSTRAINT_KEYS.includes(key as keyof MeaningDraft) || typeof value !== 'string') {
            continue;
        }
        const normalized = normalizeKey(value);
        if (!normalized) {
            continue;
        }
        if (key === 'sampling' && !SAMPLING_OPTIONS.includes(normalized as Sampling)) {
            continue;
        }
        if (key === 'spectral' && !SPECTRAL_DECLARATION_OPTIONS.includes(normalized as SpectralDeclaration)) {
            continue;
        }
        if (key === 'uncertaintyMeaning' && !UNCERTAINTY_TYPE_OPTIONS.includes(normalized as UncertaintyType)) {
            continue;
        }
        hints[key] = normalized;
    }
    return freeze(hints) as Partial<Meaning>;
}

function buildMeaningDraftFromResolution(
    constraints: Partial<Meaning>,
    hints: Partial<Meaning>
): { readonly meaning: MeaningDraft; readonly conflicts: readonly string[] } {
    const conflicts: string[] = [];
    const meaning: Record<string, string> = createEmptyMeaningDraft() as unknown as Record<string, string>;
    for (const field of MEANING_FIELDS) {
        const constrained = constraints[field];
        const hinted = hints[field];
        if (typeof constrained === 'string' && constrained.length > 0) {
            meaning[field] = constrained;
            if (typeof hinted === 'string' && hinted.length > 0 && normalizeKey(hinted) !== normalizeKey(constrained)) {
                conflicts.push(field);
            }
        } else if (typeof hinted === 'string' && hinted.length > 0) {
            meaning[field] = hinted;
        }
    }
    return {
        meaning: deepFreeze(meaning) as unknown as MeaningDraft,
        conflicts: freeze(conflicts)
    };
}

function appendUniqueIssues(issues: Issue[], role: Role, incoming: readonly Issue[], skipCodes?: ReadonlySet<string>): void {
    const keys = new Set(
        issues.map((entry) => `${entry.role ?? ''}|${entry.code}|${entry.message}|${entry.row ?? ''}|${entry.column ?? ''}`)
    );
    for (const raw of incoming) {
        if (skipCodes?.has(raw.code)) {
            continue;
        }
        const entry: Issue = raw.role ? raw : freeze({ ...raw, role });
        const key = `${entry.role ?? ''}|${entry.code}|${entry.message}|${entry.row ?? ''}|${entry.column ?? ''}`;
        if (!keys.has(key)) {
            keys.add(key);
            issues.push(entry);
        }
    }
}

function sourceCandidateForValidation(role: Role, side: SideDraft): Source | undefined {
    const source = side.source;
    if (!source.kind) {
        return undefined;
    }
    const citation = source.citation.trim();
    const note = source.note.trim();
    const optional = {
        ...(citation ? { citation } : {}),
        ...(note ? { note } : {})
    };
    if (role === 'reference') {
        if (source.kind !== 'csv') {
            return undefined;
        }
        return freeze({
            id: source.id,
            kind: 'csv' as const,
            label: source.label.trim(),
            digest: source.digest ?? '',
            evidence: source.evidence as Evidence,
            ...optional
        });
    }
    if (source.kind === 'csv') {
        return freeze({
            id: source.id,
            kind: 'csv' as const,
            label: source.label.trim(),
            digest: source.digest ?? '',
            evidence: source.evidence as CalculationEvidence,
            ...optional
        });
    }
    return freeze({
        id: source.id,
        kind: source.kind,
        label: source.label.trim(),
        run: source.run ?? '',
        evidence: source.evidence as CalculationEvidence,
        ...optional
    });
}

function sourceValidationSkipCodes(localCodes: ReadonlySet<string>): ReadonlySet<string> {
    const skip = new Set<string>();
    if (localCodes.has('missing-evidence') || localCodes.has('invalid-evidence')) {
        skip.add('source-evidence-invalid');
    }
    if (localCodes.has('reference-source-kind') || localCodes.has('calculation-source-kind')) {
        skip.add('source-kind-invalid');
    }
    if (localCodes.has('label-required') || localCodes.has('label-too-long') || localCodes.has('label-invalid')) {
        skip.add('source-label-required');
        skip.add('source-label-too-long');
        skip.add('source-label-control');
        skip.add('source-label-path');
    }
    if (localCodes.has('citation-required')) {
        skip.add('source-citation-required');
    }
    if (localCodes.has('citation-too-long') || localCodes.has('citation-invalid')) {
        skip.add('source-citation-too-long');
        skip.add('source-citation-control');
    }
    if (localCodes.has('note-too-long') || localCodes.has('note-invalid')) {
        skip.add('source-note-too-long');
        skip.add('source-note-control');
    }
    if (localCodes.has('digest-unavailable')) {
        skip.add('source-digest-invalid');
    }
    if (localCodes.has('source-run-missing')) {
        skip.add('source-run-required');
    }
    return skip;
}

function validateResolvedShape(resolved: {
    readonly x: readonly number[];
    readonly y: readonly number[];
    readonly u?: readonly number[];
}): string | undefined {
    if (!Array.isArray(resolved.x) || !Array.isArray(resolved.y)) {
        return 'The selected output does not contain numeric x and y series.';
    }
    if (resolved.x.length === 0 || resolved.x.length !== resolved.y.length) {
        return 'The selected output does not contain one complete numeric series. Choose a complete table or local CSV.';
    }
    if (resolved.x.length > REFERENCE_CSV_LIMITS.maxRecords) {
        return `The selected output has more than ${REFERENCE_CSV_LIMITS.maxRecords} rows. Shorten it or choose a local CSV.`;
    }
    for (let index = 0; index < resolved.x.length; index += 1) {
        const xValue = resolved.x[index];
        const yValue = resolved.y[index];
        if (!Number.isFinite(xValue) || !Number.isFinite(yValue)) {
            return 'The selected output contains missing or non-finite values. Choose a complete table or local CSV.';
        }
        if (isUnsafeReferenceNumber(xValue) || isUnsafeReferenceNumber(yValue)) {
            return (
                'The selected output contains an integer magnitude beyond the safe integer range (9007199254740991). ' +
                'Use values within this range or a local CSV file.'
            );
        }
        if (index > 0 && !(xValue > resolved.x[index - 1])) {
            return 'The selected output x coordinates must be finite and strictly increasing without duplicates.';
        }
    }
    if (resolved.u !== undefined) {
        if (!Array.isArray(resolved.u) || resolved.u.length !== resolved.x.length) {
            return 'The selected uncertainty column is incomplete. Choose a complete table mapping or local CSV.';
        }
        for (const value of resolved.u) {
            if (!Number.isFinite(value) || value < 0) {
                return 'The selected uncertainty column must contain finite nonnegative values for every row.';
            }
            if (isUnsafeReferenceNumber(value)) {
                return (
                    'The selected uncertainty column contains an integer magnitude beyond the safe integer range (9007199254740991). ' +
                    'Use values within this range or a local CSV file.'
                );
            }
        }
    }
    return undefined;
}

function buildMappingSummary(
    referenceSide: SideDraft,
    calculationSide: SideDraft,
    calculationPreview: CalculationPreview | undefined
): readonly string[] {
    const line = (roleLabel: string, text: string): string => {
        const bounded = Array.from(text).slice(0, REFERENCE_TEXT_LIMITS.maxMappingSummary).join('');
        return `${roleLabel}: ${bounded}`;
    };
    const csvText = (side: SideDraft): string => {
        const headers = side.parsed?.headers ?? [];
        const mapping = side.mapping;
        if (!mapping) {
            return 'no mapping';
        }
        const header = (index: number): string => headers[index] ?? `column ${index + 1}`;
        if (mapping.kind === 'points') {
            const parts = [`${header(mapping.x)} → x`, `${header(mapping.y)} → y`];
            if (mapping.u !== undefined) {
                parts.push(`${header(mapping.u)} → absolute standard uncertainty`);
            }
            return parts.join(', ');
        }
        const parts = [`${header(mapping.low)} → low`, `${header(mapping.high)} → high`, `${header(mapping.y)} → y`];
        if (mapping.u !== undefined) {
            parts.push(`${header(mapping.u)} → absolute standard uncertainty`);
        }
        return parts.join(', ');
    };
    const parts: string[] = [];
    parts.push(line('Reference', referenceSide.source.kind === 'csv' ? csvText(referenceSide) : 'local CSV'));
    if (calculationSide.source.kind === 'csv') {
        parts.push(line('Calculation', csvText(calculationSide)));
    } else {
        const mapping = calculationPreview?.mapping ?? calculationSide.notebookMapping;
        if (!mapping) {
            parts.push(line('Calculation', 'notebook output or pin'));
        } else if (mapping.kind === 'single-chart') {
            const hasU = calculationPreview?.u !== undefined;
            parts.push(line('Calculation', `single numeric series → x, y${hasU ? ', absolute standard uncertainty' : ''}`));
        } else {
            const fields = [`${mapping.xId} → x`, `${mapping.yId} → y`];
            if (mapping.uId !== undefined) {
                fields.push(`${mapping.uId} → absolute standard uncertainty`);
            }
            parts.push(line('Calculation', fields.join(', ')));
        }
    }
    return freeze(parts);
}

function transformationText(value: string): string {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : 'None';
}

function buildCalculationPreview(
    resolved: {
        readonly label: string;
        readonly run: string;
        readonly x: readonly number[];
        readonly y: readonly number[];
        readonly u?: readonly number[];
        readonly hints: Partial<Meaning>;
        readonly constraints?: Partial<Meaning>;
    },
    ref: SelectedRef,
    mapping: NotebookMapping,
    label: string,
    run: string,
    hints: Partial<Meaning>,
    constraints: Partial<Meaning>,
    conflicts: readonly string[]
): CalculationPreview {
    return freeze({
        ref: cloneSelectedRef(ref),
        mapping: cloneNotebookMapping(mapping),
        label,
        run,
        x: freeze([...resolved.x]),
        y: freeze([...resolved.y]),
        ...(resolved.u !== undefined ? { u: freeze([...resolved.u]) } : {}),
        hints,
        ...(Object.keys(constraints).length > 0 ? { constraints } : {}),
        hintConflicts: conflicts
    });
}

function previewMatches(captured: CalculationPreview, fresh: CalculationPreview): boolean {
    return (
        selectedRefKey(captured.ref) === selectedRefKey(fresh.ref) &&
        notebookMappingEquals(captured.mapping, fresh.mapping) &&
        captured.label === fresh.label &&
        captured.run === fresh.run &&
        arraysEqual(captured.x, fresh.x) &&
        arraysEqual(captured.y, fresh.y) &&
        sameOptionalArray(captured.u, fresh.u) &&
        samePartialMeaning(captured.hints, fresh.hints) &&
        samePartialMeaning(captured.constraints ?? {}, fresh.constraints ?? {})
    );
}

function resolveDisplayRole(role: Role): string {
    return role === 'reference' ? 'reference' : 'calculation';
}

export class ReferenceSessionController {
    private readonly options: ReferenceSessionControllerOptions;
    private readonly analysis: ReferenceAnalysisApi;
    private readonly now: () => number;
    private readonly nextIdFactory: () => string;
    private readonly listeners = new Set<() => void>();
    private readonly activeTickets: Partial<Record<Role, ReadTicket>> = {};
    private readonly requestCounters: Record<Role, number> = { reference: 0, calculation: 0 };

    private session: Session;
    private view: ReferenceSessionView;
    private disposed = false;
    private lastTrusted: boolean;
    private lastWorkspaceId: string | undefined;
    private appliedDraft?: Draft;
    private appliedExtras?: AppliedExtras;
    private mappingInputs: Record<Role, MappingInputs> = {
        reference: { kind: 'points' },
        calculation: { kind: 'points' }
    };
    private calculationPreview?: CalculationPreview;
    private calculationConstraints: Partial<Meaning> = freeze({});
    private hintsConflicts: readonly string[] = freeze([]);
    private sourceCounter = 0;

    constructor(options: ReferenceSessionControllerOptions) {
        this.options = options;
        this.analysis = { ...DEFAULT_ANALYSIS, ...(options.analysis ?? {}) };
        this.now = options.now ?? (() => Date.now());
        this.nextIdFactory = options.nextId ?? (() => `source-${this.now()}-${++this.sourceCounter}`);
        this.session = createInitialSession(0);
        this.lastTrusted = this.readTrusted();
        this.lastWorkspaceId = this.readWorkspaceId();
        this.view = this.computeView();
    }

    getSnapshot(): ReferenceSessionView {
        if (this.syncHostState(false)) {
            // State was cleared during render-time synchronization; the view is already rebuilt.
        }
        return this.view;
    }

    getState(): Session {
        this.getSnapshot();
        return this.session;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    isDisposed(): boolean {
        return this.disposed;
    }

    private emit(): void {
        for (const listener of Array.from(this.listeners)) {
            try {
                listener();
            } catch {
                // Listener errors must not corrupt session state.
            }
        }
    }

    private notifyNotice(message: string, kind: 'info' | 'warning'): void {
        try {
            this.options.onNotice?.(message, kind);
        } catch {
            // Notification failures are non-fatal.
        }
    }

    private readTrusted(): boolean {
        try {
            return this.options.isWorkspaceTrusted() === true;
        } catch {
            return false;
        }
    }

    private readWorkspaceId(): string | undefined {
        try {
            return this.options.workspaceId?.();
        } catch {
            return undefined;
        }
    }

    private syncHostState(notify: boolean): boolean {
        if (this.disposed) {
            return false;
        }
        const trusted = this.readTrusted();
        const workspace = this.readWorkspaceId();
        const workspaceChanged = workspace !== this.lastWorkspaceId;
        const trustLost = this.lastTrusted && !trusted;
        const untrustedWithState = !trusted && !isDraftEmpty(this.session.draft);
        let message: string | undefined;
        if (workspaceChanged) {
            this.lastWorkspaceId = workspace;
            message = 'Workspace changed. Reference selection cleared.';
        }
        if (trustLost) {
            message = 'Workspace trust was lost. Reference selection cleared.';
        } else if (untrustedWithState && !workspaceChanged) {
            message = 'Workspace trust is required for reference comparison. Reference selection cleared.';
        }
        const trustChanged = this.lastTrusted !== trusted;
        this.lastTrusted = trusted;
        if (!workspaceChanged && !trustLost && !untrustedWithState) {
            if (trustChanged) {
                this.refreshView();
                if (notify) {
                    this.emit();
                }
                return true;
            }
            return false;
        }
        this.clearForBoundary(message, notify);
        return true;
    }

    private clearForBoundary(message: string | undefined, notify: boolean): void {
        const hadState = this.hasReferenceState();
        const next: Session = freeze({
            epoch: this.session.epoch + 1,
            draft: createEmptyDraft(),
            activeMetric: this.session.activeMetric,
            pendingReadIds: freeze([] as string[]),
            issues: freeze([] as Issue[]),
            revision: this.session.revision,
            ...(message ? { notice: message } : {})
        });
        this.session = next;
        this.appliedDraft = undefined;
        this.appliedExtras = undefined;
        this.mappingInputs = {
            reference: { kind: 'points' },
            calculation: { kind: 'points' }
        };
        this.calculationPreview = undefined;
        this.calculationConstraints = freeze({});
        this.hintsConflicts = freeze([]);
        delete this.activeTickets.reference;
        delete this.activeTickets.calculation;
        this.refreshView();
        if (notify) {
            this.emit();
            if (message && hadState) {
                this.notifyNotice(message, 'warning');
            }
        }
    }

    private hasReferenceState(): boolean {
        return this.session.applied !== undefined || this.session.pendingReadIds.length > 0 || !isDraftEmpty(this.session.draft);
    }

    private computeView(): ReferenceSessionView {
        const validationIssues = this.computeValidationIssues();
        const applied = this.session.applied;
        const diverged = applied !== undefined && computeDraftFingerprint(this.session.draft) !== applied.draftFingerprint;
        const pending = freeze({
            reference: this.session.draft.reference.pendingReadId !== undefined,
            calculation: this.session.draft.calculation.pendingReadId !== undefined
        });
        const canApply =
            !this.disposed &&
            this.lastTrusted &&
            this.session.pendingReadIds.length === 0 &&
            this.session.draft.reference.pendingReadId === undefined &&
            this.session.draft.calculation.pendingReadId === undefined &&
            validationIssues.length === 0;
        return freeze({
            session: this.session,
            ...(this.appliedDraft ? { appliedDraft: this.appliedDraft } : {}),
            diverged,
            trusted: this.lastTrusted,
            disposed: this.disposed,
            pending,
            canApply,
            validationIssues,
            mappingInputs: freeze({
                reference: freeze({ ...this.mappingInputs.reference }),
                calculation: freeze({ ...this.mappingInputs.calculation })
            }),
            ...(this.calculationPreview ? { calculationPreview: this.calculationPreview } : {}),
            calculationConstraints: this.calculationConstraints,
            hintsConflicts: this.hintsConflicts
        });
    }

    private refreshView(): void {
        this.view = this.computeView();
    }

    private commitSession(nextSession: Session, notify = true): void {
        this.session = nextSession;
        this.refreshView();
        if (notify) {
            this.emit();
        }
    }

    private updateSide(role: Role, updater: (side: SideDraft) => SideDraft, notify = true): void {
        const nextSide = updater(this.session.draft[role]);
        const nextDraft = freeze({
            ...this.session.draft,
            [role]: nextSide
        });
        const nextSession = freeze({
            ...this.session,
            draft: nextDraft
        });
        this.commitSession(nextSession, notify);
    }

    private setIssuesAndNotice(role: Role, issues: readonly Issue[], notice: string | undefined, clearPendingTicket?: string): void {
        const side = this.session.draft[role];
        let nextDraft = this.session.draft;
        if (clearPendingTicket !== undefined && side.pendingReadId === clearPendingTicket) {
            const { pendingReadId: _dropped, ...rest } = side;
            void _dropped;
            nextDraft = freeze({ ...nextDraft, [role]: rest as SideDraft });
        }
        const pendingReadIds = clearPendingTicket
            ? this.session.pendingReadIds.filter((id) => id !== clearPendingTicket)
            : this.session.pendingReadIds;
        const { notice: _oldNotice, ...sessionWithoutNotice } = this.session;
        void _oldNotice;
        const nextSession: Session = freeze({
            ...sessionWithoutNotice,
            draft: nextDraft,
            pendingReadIds: freeze(pendingReadIds),
            issues,
            ...(notice !== undefined ? { notice } : {})
        });
        this.commitSession(nextSession);
    }

    private validationForSide(role: Role, issues: Issue[]): void {
        const side = this.session.draft[role];
        const draftRole = resolveDisplayRole(role);
        const evidence = side.source.evidence;
        const allowedEvidence: readonly string[] = role === 'reference' ? EVIDENCE_OPTIONS : CALCULATION_EVIDENCE_OPTIONS;
        if (!evidence) {
            issues.push(issue(role, 'missing-evidence', `Choose ${draftRole} evidence.`));
        } else if (!allowedEvidence.includes(evidence)) {
            issues.push(issue(role, 'invalid-evidence', `Choose a supported ${draftRole} evidence type.`));
        }
        if (!side.source.kind) {
            issues.push(
                issue(
                    role,
                    'missing-source',
                    role === 'reference' ? 'Choose a local CSV reference file.' : 'Choose a local CSV file or a calculation output or pin.'
                )
            );
        } else if (role === 'reference' && side.source.kind !== 'csv') {
            issues.push(issue(role, 'reference-source-kind', 'Reference data must come from a local CSV file.'));
        } else if (side.source.kind === 'csv') {
            if (!side.parsed) {
                issues.push(issue(role, 'missing-source', 'Choose a local CSV file.'));
            }
            if (side.source.digestAvailable === false || !side.source.digest) {
                issues.push(issue(role, 'digest-unavailable', REFERENCE_DIGEST_UNAVAILABLE_MESSAGE));
            }
            if (side.parsed) {
                const mapping = side.mapping;
                if (!mapping) {
                    issues.push(
                        issue(
                            role,
                            'mapping-missing',
                            this.mappingInputs[role].kind === 'bins' ? 'Map low, high and y columns.' : 'Map x and y columns.'
                        )
                    );
                } else {
                    for (const problem of validateMappingShape(mapping, side.parsed.headers.length)) {
                        issues.push(
                            issue(
                                role,
                                problem,
                                problem === 'duplicate-columns'
                                    ? 'Choose distinct columns for the coordinate, y and uncertainty.'
                                    : 'The selected column mapping is not valid for this CSV header.'
                            )
                        );
                    }
                }
            }
        } else if (role === 'calculation' && (side.source.kind === 'pin' || side.source.kind === 'output')) {
            const preview = this.calculationPreview;
            const ref = side.sourceRef;
            if (!ref || !side.notebookMapping || !preview) {
                issues.push(issue(role, 'calculation-selection-stale', 'Choose the calculation output or pin again.'));
            } else {
                if (ref.kind !== side.source.kind) {
                    issues.push(issue(role, 'calculation-selection-stale', 'Choose the calculation output or pin again.'));
                }
                if (ref.kind === 'output') {
                    const identity = ref.identity;
                    if (
                        !identity ||
                        identity.documentKey !== ref.documentKey ||
                        identity.cellHandle !== ref.cellHandle ||
                        identity.outputId !== ref.outputId
                    ) {
                        issues.push(issue(role, 'missing-identity', 'Choose this output again; a full current identity is required.'));
                    }
                } else if (!ref.pinId) {
                    issues.push(issue(role, 'calculation-selection-stale', 'Choose the calculation pin again.'));
                }
                if (
                    preview &&
                    (!notebookMappingEquals(preview.mapping, side.notebookMapping) || selectedRefKey(preview.ref) !== selectedRefKey(ref))
                ) {
                    issues.push(issue(role, 'calculation-selection-stale', 'Choose the calculation output or pin again.'));
                }
            }
            if (!side.source.run) {
                issues.push(issue(role, 'source-run-missing', 'Choose the calculation output or pin again.'));
            }
        } else if (role === 'calculation') {
            issues.push(issue(role, 'calculation-source-kind', 'Choose a local CSV file or a calculation output or pin.'));
        }

        if (side.source.kind) {
            const label = side.source.label;
            if (!label.trim()) {
                issues.push(issue(role, 'label-required', 'Enter a display label for this source.'));
            } else {
                validateText(role, 'label', label, 'label', issues);
            }
        }
        validateText(role, 'note', side.source.note, 'note', issues);
        validateText(role, 'citation', side.source.citation, 'citation', issues);
        validateText(role, 'transformations', side.transformations, 'transformations', issues);
        if (side.source.kind && (evidence === 'experiment' || evidence === 'published-calculation') && !side.source.citation.trim()) {
            issues.push(
                issue(role, 'citation-required', 'Add a citation, version or table locator for this experiment or published source.')
            );
        }

        const uncertaintyMapped = this.uncertaintyMappedForSide(role);
        for (const field of REQUIRED_MEANING_FIELDS) {
            const value = side.meaning[field];
            if (field === 'sampling') {
                if (!value) {
                    issues.push(issue(role, `missing-meaning-${field}`, MEANING_MESSAGES[field]));
                } else if (!SAMPLING_OPTIONS.includes(value as Sampling)) {
                    issues.push(issue(role, 'invalid-meaning-sampling', 'Choose a supported sampling rule.'));
                }
            } else if (field === 'spectral') {
                if (!String(side.meaning.spectral ?? '').trim()) {
                    issues.push(issue(role, 'missing-meaning-spectral', MEANING_MESSAGES.spectral));
                }
            } else if (!String(value ?? '').trim()) {
                issues.push(issue(role, `missing-meaning-${field}`, MEANING_MESSAGES[field]));
            }
        }
        const rawUncertaintyType = String(side.meaning.uncertaintyMeaning ?? '').trim();
        const uncertaintyTypeSupported =
            rawUncertaintyType !== '' && UNCERTAINTY_TYPE_OPTIONS.includes(rawUncertaintyType as UncertaintyType);
        if (uncertaintyMapped && !rawUncertaintyType) {
            issues.push(
                issue(role, 'uncertainty-meaning-required', 'Choose the uncertainty type: absolute standard uncertainty in y units.')
            );
        } else if (rawUncertaintyType && !uncertaintyTypeSupported) {
            const controlSuffix = hasUnsafeText(rawUncertaintyType) ? ' Remove control characters or direction overrides.' : '';
            issues.push(
                issue(
                    role,
                    'meaning-uncertainty-meaning-invalid',
                    'Only absolute standard uncertainty in y units is supported (uncertaintyMeaning "absolute-standard"); ' +
                        'relative, percent, interval or prose descriptions require correction outside the tool.' +
                        controlSuffix
                )
            );
        }
        if (
            side.source.kind === 'csv' &&
            side.parsed &&
            side.mapping &&
            SAMPLING_OPTIONS.includes(side.meaning.sampling as Sampling) &&
            !isSamplingCompatibleWithGrid(side.meaning.sampling as Sampling, side.mapping.kind)
        ) {
            const sampling = side.meaning.sampling as Sampling;
            const gridKind = side.mapping.kind;
            const message =
                sampling === 'point'
                    ? `Point sampling is not compatible with a ${gridKind} grid; point evaluations require x coordinates. ` +
                      'Choose a points grid or a compatible sampling rule.'
                    : `Sampling ${sampling} is not compatible with a ${gridKind} grid; ` +
                      'bin-integral and bin-density sampling require low/high bounds. Choose a bins grid or a compatible sampling rule.';
            issues.push(issue(role, 'grid-sampling-incompatible', message));
        }
        for (const field of MEANING_FIELDS) {
            const value = side.meaning[field];
            if (typeof value === 'string' && hasUnsafeText(value)) {
                issues.push(issue(role, `meaning-invalid-${field}`, 'Remove control characters or direction overrides.'));
            }
        }
        if (role === 'calculation') {
            for (const [field, constrained] of Object.entries(this.calculationConstraints as Record<string, string>)) {
                if (typeof constrained === 'string' && constrained.length > 0) {
                    const current = side.meaning[field as keyof MeaningDraft] ?? '';
                    if (normalizeKey(current) !== normalizeKey(constrained)) {
                        issues.push(
                            issue(
                                role,
                                'constraint-locked',
                                `Keep the source-fixed ${field} value. Choose a local CSV to enter different metadata.`
                            )
                        );
                    }
                }
            }
        }
        const localCodesBeforeShared = new Set(issues.filter((entry) => !entry.role || entry.role === role).map((entry) => entry.code));
        const meaningOutcome = this.analysis.validateMeaning(meaningCandidateForValidation(side.meaning), role);
        if (!meaningOutcome.ok) {
            const skipMeaning = new Set<string>();
            for (const [field, code] of Object.entries(REQUIRED_MEANING_VALIDATION_CODES)) {
                if (localCodesBeforeShared.has(`missing-meaning-${field}`)) {
                    skipMeaning.add(code);
                }
            }
            if (localCodesBeforeShared.has('missing-meaning-sampling') || localCodesBeforeShared.has('invalid-meaning-sampling')) {
                skipMeaning.add('meaning-sampling-invalid');
            }
            if (localCodesBeforeShared.has('meaning-uncertainty-meaning-invalid')) {
                skipMeaning.add('meaning-uncertainty-meaning-invalid');
            }
            if (localCodesBeforeShared.has('uncertainty-meaning-required') || !uncertaintyMapped) {
                skipMeaning.add('uncertainty-meaning-required');
            }
            appendUniqueIssues(issues, role, meaningOutcome.issues, skipMeaning);
        }
        const sourceForValidation = sourceCandidateForValidation(role, side);
        if (sourceForValidation) {
            const sourceOutcome = this.analysis.validateSource(sourceForValidation, role);
            if (!sourceOutcome.ok) {
                const localCodes = new Set(issues.filter((entry) => !entry.role || entry.role === role).map((entry) => entry.code));
                appendUniqueIssues(issues, role, sourceOutcome.issues, sourceValidationSkipCodes(localCodes));
            }
        }
        if (side.source.kind || side.parsed || side.sourceRef) {
            if (!side.confirmed) {
                issues.push(issue(role, 'confirmation-required', `Confirm the ${draftRole} metadata before comparing.`));
            }
        }
    }

    private computeValidationIssues(): readonly Issue[] {
        const issues: Issue[] = [];
        this.validationForSide('reference', issues);
        this.validationForSide('calculation', issues);
        const reference = this.session.draft.reference;
        const calculation = this.session.draft.calculation;
        if (
            reference.source.kind === 'csv' &&
            calculation.source.kind === 'csv' &&
            reference.mapping &&
            calculation.mapping &&
            reference.source.digest &&
            calculation.source.digest &&
            reference.source.digest === calculation.source.digest &&
            mappingEquals(reference.mapping, calculation.mapping)
        ) {
            issues.unshift(
                issue(
                    undefined,
                    'identical-source',
                    'Reference and calculation use the identical CSV source and mapping. Choose different columns or a different file.'
                )
            );
        }
        return freeze(issues);
    }

    private uncertaintyMappedForSide(role: Role): boolean {
        const side = this.session.draft[role];
        if (side.source.kind === 'csv') {
            return side.mapping?.u !== undefined;
        }
        if (role === 'calculation' && (side.source.kind === 'pin' || side.source.kind === 'output')) {
            return this.calculationPreview?.u !== undefined;
        }
        return false;
    }

    private lockedMeaningField(role: Role, field: keyof MeaningDraft): string | undefined {
        if (role !== 'calculation') {
            return undefined;
        }
        const constrained = (this.calculationConstraints as Partial<Meaning>)[field];
        return typeof constrained === 'string' && constrained.length > 0 ? constrained : undefined;
    }

    private nextSourceId(): string {
        return this.nextIdFactory();
    }

    private clearCalculationExtras(): void {
        this.calculationPreview = undefined;
        this.calculationConstraints = freeze({});
        this.hintsConflicts = freeze([]);
    }

    private cancelPendingTicket(role: Role): string | undefined {
        const ticket = this.activeTickets[role];
        if (!ticket) {
            return undefined;
        }
        delete this.activeTickets[role];
        return ticket.id;
    }

    async chooseCsv(role: Role, file: LocalFileLike, options: { readonly leadingComments?: boolean } = {}): Promise<boolean> {
        this.syncHostState(true);
        if (this.disposed) {
            return false;
        }
        if (!this.lastTrusted) {
            const message = 'Workspace trust is required before reading a local CSV file.';
            this.setIssuesAndNotice(role, freeze([issue(role, 'untrusted', message)]), message);
            this.notifyNotice(message, 'warning');
            return false;
        }
        const side = this.session.draft[role];
        const leading = typeof options.leadingComments === 'boolean' ? options.leadingComments : side.leadingComments;
        this.requestCounters[role] += 1;
        const ticket: ReadTicket = freeze({
            epoch: this.session.epoch,
            role,
            request: this.requestCounters[role],
            id: `${this.session.epoch}:${role}:${this.requestCounters[role]}`
        });
        const previous = this.activeTickets[role];
        this.activeTickets[role] = ticket;
        const pendingIds = [...this.session.pendingReadIds.filter((id) => id !== previous?.id && id !== ticket.id), ticket.id];
        const nextDraft = freeze({
            ...this.session.draft,
            [role]: freeze({ ...side, pendingReadId: ticket.id })
        });
        this.commitSession(
            freeze({
                ...this.session,
                draft: nextDraft,
                pendingReadIds: freeze(pendingIds),
                issues: freeze([])
            })
        );
        let outcome: ReferenceCsvReadOutcome;
        try {
            outcome = await readReferenceCsv(file, {
                workspaceTrusted: this.lastTrusted,
                leadingComments: leading,
                parseCsv: this.analysis.parseCsv
            });
        } catch {
            outcome = {
                ok: false,
                error: {
                    code: 'read-failed',
                    message: 'The selected file could not be read. Choose the file again.'
                }
            };
        }
        this.syncHostState(true);
        if (this.disposed || this.session.epoch !== ticket.epoch || this.activeTickets[role] !== ticket) {
            return false;
        }
        delete this.activeTickets[role];
        const currentSide = this.session.draft[role];
        const remainingPending = this.session.pendingReadIds.filter((id) => id !== ticket.id);
        if (!outcome.ok) {
            const hadPrior = currentSide.source.kind !== '' || currentSide.parsed !== undefined || currentSide.sourceRef !== undefined;
            const baseNotice = outcome.error.message;
            const notice = hadPrior ? `${baseNotice} The previous selection was kept.` : baseNotice;
            const issues = sourceErrorIssues(role, outcome.error);
            const { pendingReadId: _dropped, ...restSide } = currentSide;
            void _dropped;
            const nextSession = freeze({
                ...this.session,
                draft: freeze({ ...this.session.draft, [role]: restSide as SideDraft }),
                pendingReadIds: freeze(remainingPending),
                issues,
                notice
            });
            this.commitSession(nextSession);
            this.notifyNotice(notice, 'warning');
            return false;
        }
        const snapshot = outcome.value;
        const digestAvailable = snapshot.digest.available;
        const digest = snapshot.digest.available ? snapshot.digest.full : undefined;
        const priorSource = currentSide.source;
        const source: SourceDraft = freeze({
            id: this.nextSourceId(),
            kind: 'csv' as const,
            label: snapshot.label,
            ...(digest !== undefined ? { digest } : {}),
            evidence: priorSource.evidence,
            citation: priorSource.citation,
            note: priorSource.note,
            digestAvailable
        });
        const meaning = freezeMeaningDraft(createEmptyMeaningDraft());
        const { pendingReadId: _dropped, ...restSide } = currentSide;
        void _dropped;
        const nextSide: SideDraft = freeze({
            ...restSide,
            source,
            mapping: undefined,
            meaning,
            transformations: '',
            leadingComments: snapshot.leadingComments,
            parsed: freezeParsed(snapshot.parsed),
            sourceRef: undefined,
            notebookMapping: undefined,
            confirmed: false
        });
        this.mappingInputs = {
            ...this.mappingInputs,
            [role]: { kind: 'points' }
        };
        if (role === 'calculation') {
            this.clearCalculationExtras();
        }
        const notice = digestAvailable ? undefined : REFERENCE_DIGEST_UNAVAILABLE_MESSAGE;
        const { notice: _oldNotice, ...sessionWithoutNotice } = this.session;
        void _oldNotice;
        const nextSession: Session = freeze({
            ...sessionWithoutNotice,
            draft: freeze({ ...this.session.draft, [role]: nextSide }),
            pendingReadIds: freeze(remainingPending),
            issues: freeze([]),
            ...(notice ? { notice } : {})
        });
        this.commitSession(nextSession);
        if (notice) {
            this.notifyNotice(notice, 'warning');
        }
        return true;
    }

    selectCalculationRef(ref: SelectedRef, mapping: NotebookMapping): boolean {
        this.syncHostState(true);
        if (this.disposed) {
            return false;
        }
        if (!this.lastTrusted) {
            const message = 'Workspace trust is required before choosing a calculation source.';
            this.setIssuesAndNotice('calculation', freeze([issue('calculation', 'untrusted', message)]), message);
            this.notifyNotice(message, 'warning');
            return false;
        }
        const pendingTicket = this.cancelPendingTicket('calculation');
        const side = this.session.draft.calculation;
        const baseSession = pendingTicket
            ? freeze({
                  ...this.session,
                  draft: freeze({
                      ...this.session.draft,
                      calculation: (() => {
                          const { pendingReadId: _dropped, ...rest } = side;
                          void _dropped;
                          return rest as SideDraft;
                      })()
                  }),
                  pendingReadIds: freeze(this.session.pendingReadIds.filter((id) => id !== pendingTicket))
              })
            : this.session;
        const reject = (code: string, message: string): false => {
            this.session = baseSession;
            this.refreshView();
            this.setIssuesAndNotice('calculation', freeze([issue('calculation', code, message)]), message);
            this.notifyNotice(message, 'warning');
            return false;
        };
        let clonedMapping: NotebookMapping;
        if (mapping.kind === 'single-chart') {
            clonedMapping = cloneNotebookMapping(mapping);
        } else {
            if (
                mapping.kind !== 'table' ||
                typeof mapping.xId !== 'string' ||
                typeof mapping.yId !== 'string' ||
                !mapping.xId ||
                !mapping.yId ||
                mapping.xId === mapping.yId ||
                (mapping.uId !== undefined &&
                    (typeof mapping.uId !== 'string' || !mapping.uId || mapping.uId === mapping.xId || mapping.uId === mapping.yId))
            ) {
                return reject('mapping-invalid', 'Choose distinct x, y and optional uncertainty columns for this output.');
            }
            clonedMapping = cloneNotebookMapping(mapping);
        }
        if (!ref || (ref.kind !== 'pin' && ref.kind !== 'output')) {
            return reject('missing-source', 'Choose a calculation output or pin.');
        }
        if (ref.kind === 'pin') {
            if (typeof ref.pinId !== 'string' || !ref.pinId.trim()) {
                return reject('missing-source', 'Choose a calculation pin again.');
            }
        } else {
            const identity = ref.identity;
            if (
                !identity ||
                typeof identity.documentKey !== 'string' ||
                typeof identity.cellHandle !== 'number' ||
                typeof identity.outputId !== 'string' ||
                identity.documentKey !== ref.documentKey ||
                identity.cellHandle !== ref.cellHandle ||
                identity.outputId !== ref.outputId
            ) {
                return reject('missing-identity', 'Choose this output again; a full current output identity is required for comparison.');
            }
        }
        const resolver = this.options.resolveCalculation;
        if (!resolver) {
            return reject('resolver-unavailable', 'Notebook calculation sources are unavailable. Choose a local CSV calculation instead.');
        }
        const selected = cloneSelectedRef(ref);
        let outcome: Outcome<{
            readonly label: string;
            readonly run: string;
            readonly x: readonly number[];
            readonly y: readonly number[];
            readonly u?: readonly number[];
            readonly hints: Partial<Meaning>;
            readonly constraints?: Partial<Meaning>;
        }>;
        try {
            outcome = resolver(selected, clonedMapping);
        } catch {
            return reject('resolver-error', 'The selected output could not be projected. Choose a complete table or local CSV.');
        }
        if (!outcome.ok) {
            const issues = issueFromOutcome('calculation', outcome);
            const message = issues[0]?.message ?? 'The selected calculation source cannot be used.';
            this.session = baseSession;
            this.refreshView();
            this.setIssuesAndNotice('calculation', issues, message);
            this.notifyNotice(message, 'warning');
            return false;
        }
        const resolved = outcome.value;
        const shapeProblem = validateResolvedShape(resolved);
        if (shapeProblem) {
            return reject('invalid-projection', shapeProblem);
        }
        const constraintResult = validateConstraints(resolved.constraints);
        if (constraintResult.issue) {
            return reject('invalid-constraints', `${constraintResult.issue}. Choose a local CSV and enter the metadata explicitly.`);
        }
        const constraints = constraintResult.constraints;
        const hints = validateHints(resolved.hints);
        const derived = buildMeaningDraftFromResolution(constraints, hints);
        const label = sanitizeDerivedLabel(resolved.label, 'Notebook calculation');
        const run = stripUnsafeChars(resolved.run, 'Run', REFERENCE_TEXT_LIMITS.maxLabel);
        const source: SourceDraft = freeze({
            id: this.nextSourceId(),
            kind: ref.kind,
            label,
            run,
            evidence: side.source.evidence,
            citation: side.source.citation,
            note: side.source.note,
            digestAvailable: true
        });
        const nextSide: SideDraft = freeze({
            source,
            meaning: derived.meaning,
            transformations: '',
            leadingComments: false,
            parsed: undefined,
            mapping: undefined,
            sourceRef: cloneSelectedRef(ref),
            notebookMapping: clonedMapping,
            confirmed: false
        });
        const preview = buildCalculationPreview(resolved, ref, clonedMapping, label, run, hints, constraints, derived.conflicts);
        this.calculationPreview = preview;
        this.calculationConstraints = constraints;
        this.hintsConflicts = derived.conflicts;
        this.mappingInputs = {
            ...this.mappingInputs,
            calculation: { kind: 'points' }
        };
        const notice =
            derived.conflicts.length > 0
                ? 'Some source metadata suggestions conflict with locked source metadata. ' +
                  'Kept the locked values; review and confirm the metadata.'
                : undefined;
        const { notice: _oldNotice, ...baseWithoutNotice } = baseSession;
        void _oldNotice;
        const nextSession: Session = freeze({
            ...baseWithoutNotice,
            draft: freeze({ ...baseSession.draft, calculation: nextSide }),
            pendingReadIds: freeze(baseSession.pendingReadIds.filter((id) => id !== pendingTicket)),
            issues: freeze([]),
            ...(notice ? { notice } : {})
        });
        this.commitSession(nextSession);
        if (notice) {
            this.notifyNotice(notice, 'warning');
        }
        return true;
    }

    selectCalculationCsvRoute(): boolean {
        this.syncHostState(true);
        if (this.disposed) {
            return false;
        }
        if (!this.lastTrusted) {
            return false;
        }
        const side = this.session.draft.calculation;
        if (side.source.kind === '' || side.source.kind === 'csv') {
            return true;
        }
        this.cancelPendingTicket('calculation');
        const pendingIds = this.session.pendingReadIds.filter((id) => !id.startsWith(`${this.session.epoch}:calculation:`));
        const evidence = side.source.evidence;
        const nextSide: SideDraft = freeze({
            source: freeze({ ...createEmptySourceDraft(''), evidence }),
            meaning: freezeMeaningDraft(createEmptyMeaningDraft()),
            transformations: '',
            leadingComments: side.leadingComments,
            confirmed: false
        });
        this.mappingInputs = {
            ...this.mappingInputs,
            calculation: { kind: 'points' }
        };
        this.clearCalculationExtras();
        this.commitSession(
            freeze({
                ...this.session,
                draft: freeze({ ...this.session.draft, calculation: nextSide }),
                pendingReadIds: freeze(pendingIds),
                issues: freeze([])
            })
        );
        return true;
    }

    clearCalculationSource(): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const side = this.session.draft.calculation;
        const ticket = this.cancelPendingTicket('calculation');
        const pendingIds = ticket ? this.session.pendingReadIds.filter((id) => id !== ticket) : this.session.pendingReadIds;
        const nextSide: SideDraft = freeze({
            source: freeze({ ...createEmptySourceDraft(''), evidence: side.source.evidence }),
            meaning: freezeMeaningDraft(createEmptyMeaningDraft()),
            transformations: '',
            leadingComments: side.leadingComments,
            confirmed: false
        });
        this.mappingInputs = {
            ...this.mappingInputs,
            calculation: { kind: 'points' }
        };
        this.clearCalculationExtras();
        this.commitSession(
            freeze({
                ...this.session,
                draft: freeze({ ...this.session.draft, calculation: nextSide }),
                pendingReadIds: freeze(pendingIds),
                issues: freeze([])
            })
        );
        return true;
    }

    setGridKind(role: Role, kind: MappingGridKind): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        if (kind !== 'points' && kind !== 'bins') {
            return false;
        }
        const side = this.session.draft[role];
        if (side.source.kind !== 'csv' || !side.parsed) {
            return false;
        }
        if (this.mappingInputs[role].kind === kind && side.mapping?.kind === kind) {
            return true;
        }
        this.mappingInputs = {
            ...this.mappingInputs,
            [role]: { kind }
        };
        this.updateSide(
            role,
            (current) =>
                freeze({
                    ...current,
                    mapping: undefined,
                    confirmed: false
                }),
            false
        );
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    setMapping(role: Role, mapping: Mapping | undefined): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const side = this.session.draft[role];
        if (side.source.kind !== 'csv' || !side.parsed) {
            return false;
        }
        if (!mapping) {
            this.mappingInputs = {
                ...this.mappingInputs,
                [role]: { kind: this.mappingInputs[role].kind }
            };
            this.updateSide(role, (current) => freeze({ ...current, mapping: undefined, confirmed: false }), false);
            this.setIssuesAndNotice(role, freeze([]), undefined);
            return true;
        }
        const headerCount = side.parsed.headers.length;
        const validIndex = (value: unknown): boolean =>
            typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < headerCount;
        if (mapping.kind === 'points') {
            if (!validIndex(mapping.x) || !validIndex(mapping.y) || (mapping.u !== undefined && !validIndex(mapping.u))) {
                return false;
            }
        } else if (mapping.kind === 'bins') {
            if (
                !validIndex(mapping.low) ||
                !validIndex(mapping.high) ||
                !validIndex(mapping.y) ||
                (mapping.u !== undefined && !validIndex(mapping.u))
            ) {
                return false;
            }
        } else {
            return false;
        }
        const frozenMapping = cloneMapping(mapping);
        this.mappingInputs = {
            ...this.mappingInputs,
            [role]: mappingInputsFromMapping(frozenMapping, this.mappingInputs[role].kind)
        };
        this.updateSide(role, (current) => freeze({ ...current, mapping: frozenMapping, confirmed: false }), false);
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    setMappingField(role: Role, field: MappingField, column: number | undefined): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const side = this.session.draft[role];
        if (side.source.kind !== 'csv' || !side.parsed) {
            return false;
        }
        const inputs = this.mappingInputs[role];
        const allowedFields: readonly MappingField[] = inputs.kind === 'points' ? ['x', 'y', 'u'] : ['low', 'high', 'y', 'u'];
        if (!allowedFields.includes(field)) {
            return false;
        }
        if (column !== undefined) {
            if (!Number.isInteger(column) || column < 0 || column >= side.parsed.headers.length) {
                return false;
            }
        }
        const nextInputs: Record<string, unknown> = { ...inputs, [field]: column };
        const mapping = buildMappingFromInputs(nextInputs as unknown as MappingInputs);
        this.mappingInputs = {
            ...this.mappingInputs,
            [role]: nextInputs as unknown as MappingInputs
        };
        const frozenMapping = mapping ? cloneMapping(mapping) : undefined;
        this.updateSide(
            role,
            (current) =>
                freeze({
                    ...current,
                    ...(frozenMapping ? { mapping: frozenMapping } : { mapping: undefined }),
                    confirmed: false
                }),
            false
        );
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    setMeaning(role: Role, patch: Partial<MeaningDraft>): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const side = this.session.draft[role];
        const next: Record<string, string> = { ...side.meaning } as unknown as Record<string, string>;
        for (const [key, raw] of Object.entries(patch)) {
            if (!MEANING_FIELDS.includes(key as keyof MeaningDraft) || raw === undefined) {
                continue;
            }
            if (typeof raw !== 'string') {
                return false;
            }
            if (key === 'sampling' && raw !== '' && !SAMPLING_OPTIONS.includes(raw as Sampling)) {
                return false;
            }
            const locked = this.lockedMeaningField(role, key as keyof MeaningDraft);
            if (locked !== undefined && normalizeKey(raw) !== normalizeKey(locked)) {
                return false;
            }
            next[key] = raw;
        }
        this.updateSide(
            role,
            (current) =>
                freeze({
                    ...current,
                    meaning: freezeMeaningDraft(next as unknown as MeaningDraft),
                    confirmed: false
                }),
            false
        );
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    setMeaningField(role: Role, field: keyof MeaningDraft, value: string): boolean {
        if (!MEANING_FIELDS.includes(field)) {
            return false;
        }
        return this.setMeaning(role, { [field]: value } as Partial<MeaningDraft>);
    }

    setSampling(role: Role, sampling: Sampling | ''): boolean {
        return this.setMeaningField(role, 'sampling', sampling);
    }

    setEvidence(role: Role, evidence: Evidence | CalculationEvidence | ''): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        if (evidence !== '') {
            const allowed: readonly string[] = role === 'reference' ? EVIDENCE_OPTIONS : CALCULATION_EVIDENCE_OPTIONS;
            if (!allowed.includes(evidence)) {
                return false;
            }
        }
        this.updateSide(
            role,
            (side) =>
                freeze({
                    ...side,
                    source: freeze({ ...side.source, evidence }),
                    confirmed: false
                }),
            false
        );
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    setSourceLabel(role: Role, label: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || typeof label !== 'string') {
            return false;
        }
        if (!this.session.draft[role].source.kind) {
            return false;
        }
        this.updateSide(
            role,
            (side) =>
                freeze({
                    ...side,
                    source: freeze({ ...side.source, label }),
                    confirmed: false
                }),
            false
        );
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    setCitation(role: Role, citation: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || typeof citation !== 'string') {
            return false;
        }
        this.updateSide(
            role,
            (side) =>
                freeze({
                    ...side,
                    source: freeze({ ...side.source, citation }),
                    confirmed: false
                }),
            false
        );
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    setNote(role: Role, note: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || typeof note !== 'string') {
            return false;
        }
        this.updateSide(
            role,
            (side) =>
                freeze({
                    ...side,
                    source: freeze({ ...side.source, note }),
                    confirmed: false
                }),
            false
        );
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    setTransformations(role: Role, transformations: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || typeof transformations !== 'string') {
            return false;
        }
        this.updateSide(role, (side) => freeze({ ...side, transformations, confirmed: false }), false);
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    setLeadingComments(role: Role, enabled: boolean): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const side = this.session.draft[role];
        if (role === 'calculation' && (side.source.kind === 'pin' || side.source.kind === 'output')) {
            return false;
        }
        if (side.pendingReadId !== undefined) {
            return false;
        }
        if (side.source.kind === 'csv' && side.parsed !== undefined) {
            const message = 'Set the leading # comment option before choosing a CSV file.';
            this.setIssuesAndNotice(role, freeze([issue(role, 'leading-comments-locked', message)]), message);
            this.notifyNotice(message, 'warning');
            return false;
        }
        this.updateSide(role, (current) => freeze({ ...current, leadingComments: enabled === true, confirmed: false }), false);
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    confirm(role: Role, confirmed: boolean): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        this.updateSide(role, (side) => freeze({ ...side, confirmed: confirmed === true }), false);
        this.setIssuesAndNotice(role, freeze([]), undefined);
        return true;
    }

    setMetric(metric: Metric): boolean {
        this.syncHostState(true);
        if (this.disposed) {
            return false;
        }
        if (metric !== 'delta' && metric !== 'relative' && metric !== 'ratio') {
            return false;
        }
        if (metric !== this.session.activeMetric) {
            this.commitSession(freeze({ ...this.session, activeMetric: metric }));
        }
        return true;
    }

    revert(): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || !this.session.applied || !this.appliedDraft) {
            return false;
        }
        delete this.activeTickets.reference;
        delete this.activeTickets.calculation;
        const restoredDraft = freezeDraft(this.appliedDraft);
        this.clearCalculationExtras();
        if (this.appliedExtras) {
            this.mappingInputs = {
                reference: { ...this.appliedExtras.mappingInputs.reference },
                calculation: { ...this.appliedExtras.mappingInputs.calculation }
            };
            this.calculationPreview = this.appliedExtras.calculationPreview;
            this.calculationConstraints = this.appliedExtras.calculationConstraints;
            this.hintsConflicts = this.appliedExtras.hintsConflicts;
        } else {
            this.mappingInputs = {
                reference: mappingInputsFromMapping(restoredDraft.reference.mapping, 'points'),
                calculation: mappingInputsFromMapping(restoredDraft.calculation.mapping, 'points')
            };
        }
        const nextSession: Session = freeze({
            ...this.session,
            draft: restoredDraft,
            pendingReadIds: freeze([] as string[]),
            issues: freeze([] as Issue[]),
            notice: 'Reverted to the applied selection.'
        });
        this.commitSession(nextSession);
        return true;
    }

    clearReference(): void {
        this.syncHostState(true);
        if (this.disposed) {
            return;
        }
        this.clearForBoundary('Reference comparison cleared.', true);
    }

    invalidateTrust(): void {
        if (this.disposed) {
            return;
        }
        this.lastTrusted = false;
        this.lastWorkspaceId = this.readWorkspaceId();
        this.clearForBoundary('Workspace trust was lost. Reference selection cleared.', true);
    }

    resetWorkspace(): void {
        if (this.disposed) {
            return;
        }
        this.lastWorkspaceId = this.readWorkspaceId();
        this.lastTrusted = this.readTrusted();
        this.clearForBoundary('Workspace changed. Reference selection cleared.', true);
    }

    refreshAvailability(): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const side = this.session.draft.calculation;
        if (side.source.kind !== 'pin' && side.source.kind !== 'output') {
            return true;
        }
        const preview = this.calculationPreview;
        const ref = side.sourceRef;
        const mapping = side.notebookMapping;
        const resolver = this.options.resolveCalculation;
        const invalidate = (message: string, code: string): false => {
            const ticket = this.cancelPendingTicket('calculation');
            const pendingIds = ticket ? this.session.pendingReadIds.filter((id) => id !== ticket) : this.session.pendingReadIds;
            this.clearCalculationExtras();
            this.mappingInputs = {
                ...this.mappingInputs,
                calculation: { kind: 'points' }
            };
            const nextSide: SideDraft = freeze({
                source: freeze({ ...createEmptySourceDraft(''), evidence: side.source.evidence }),
                meaning: freezeMeaningDraft(createEmptyMeaningDraft()),
                transformations: '',
                leadingComments: side.leadingComments,
                confirmed: false
            });
            this.commitSession(
                freeze({
                    ...this.session,
                    draft: freeze({ ...this.session.draft, calculation: nextSide }),
                    pendingReadIds: freeze(pendingIds),
                    issues: freeze([issue('calculation', code, message)]),
                    notice: message
                })
            );
            this.notifyNotice(message, 'warning');
            return false;
        };
        if (!preview || !ref || !mapping) {
            return invalidate(
                'The selected calculation source is unavailable. The applied comparison remains as a frozen snapshot.',
                'calculation-selection-stale'
            );
        }
        if (!resolver) {
            return invalidate(
                'Notebook calculation sources are unavailable. The applied comparison remains as a frozen snapshot.',
                'resolver-unavailable'
            );
        }
        let outcome: Outcome<{
            readonly label: string;
            readonly run: string;
            readonly x: readonly number[];
            readonly y: readonly number[];
            readonly u?: readonly number[];
            readonly hints: Partial<Meaning>;
            readonly constraints?: Partial<Meaning>;
        }>;
        try {
            outcome = resolver(cloneSelectedRef(ref), cloneNotebookMapping(mapping));
        } catch {
            return invalidate(
                'The selected calculation source could not be revalidated. The applied comparison remains as a frozen snapshot.',
                'stale-source'
            );
        }
        if (!outcome.ok) {
            const issues = issueFromOutcome('calculation', outcome);
            const baseMessage = issues[0]?.message ?? 'The selected calculation source is no longer available.';
            const message = `${baseMessage} The applied comparison remains as a frozen snapshot.`;
            return invalidate(message, issues[0]?.code ?? 'stale-source');
        }
        const resolved = outcome.value;
        const shapeProblem = validateResolvedShape(resolved);
        if (shapeProblem) {
            return invalidate(`${shapeProblem} The applied comparison remains as a frozen snapshot.`, 'invalid-projection');
        }
        const constraintResult = validateConstraints(resolved.constraints);
        if (constraintResult.issue) {
            return invalidate(
                `${constraintResult.issue}. Choose a local CSV and enter the metadata explicitly. ` +
                    'The applied comparison remains as a frozen snapshot.',
                'invalid-constraints'
            );
        }
        const constraints = constraintResult.constraints;
        const hints = validateHints(resolved.hints);
        const label = sanitizeDerivedLabel(resolved.label, 'Notebook calculation');
        const run = stripUnsafeChars(resolved.run, 'Run', REFERENCE_TEXT_LIMITS.maxLabel);
        const derived = buildMeaningDraftFromResolution(constraints, hints);
        const fresh = buildCalculationPreview(resolved, ref, mapping, label, run, hints, constraints, derived.conflicts);
        if (!previewMatches(preview, fresh)) {
            return invalidate(
                'This calculation source changed after it was selected. The applied comparison remains as a frozen snapshot.',
                'stale-output'
            );
        }
        return true;
    }

    apply(): ReferenceApplyResult {
        this.syncHostState(true);
        if (this.disposed) {
            const issues = freeze([issue(undefined, 'disposed', 'The reference session is closed.')]);
            return freeze({
                ok: false as const,
                code: 'disposed' as const,
                issues,
                message: issues[0].message
            });
        }
        if (!this.lastTrusted) {
            const message = 'Workspace trust is required before comparing a reference.';
            const issues = freeze([issue(undefined, 'untrusted', message)]);
            this.setIssuesAndNotice('reference', issues, message);
            this.notifyNotice(message, 'warning');
            return freeze({ ok: false as const, code: 'untrusted' as const, issues, message });
        }
        if (
            this.session.pendingReadIds.length > 0 ||
            this.session.draft.reference.pendingReadId !== undefined ||
            this.session.draft.calculation.pendingReadId !== undefined
        ) {
            const message = 'Wait for the selected CSV file to finish reading before comparing.';
            const issues = freeze([issue(undefined, 'pending-read', message)]);
            this.setIssuesAndNotice('reference', issues, message);
            return freeze({ ok: false as const, code: 'pending' as const, issues, message });
        }
        const validation = this.computeValidationIssues();
        if (validation.length > 0) {
            const message = validation[0].message;
            const nextSession = freeze({
                ...this.session,
                issues: validation,
                notice: message
            });
            this.commitSession(nextSession);
            this.notifyNotice(message, 'warning');
            return freeze({ ok: false as const, code: 'invalid' as const, issues: validation, message });
        }
        const referenceSide = this.session.draft.reference;
        const calculationSide = this.session.draft.calculation;
        const referenceMeaning = meaningFromDraft(referenceSide.meaning);
        const calculationMeaning = meaningFromDraft(calculationSide.meaning);
        if (!referenceMeaning || !calculationMeaning) {
            const issues = freeze([issue(undefined, 'invalid-meaning', 'Complete all required scientific metadata fields.')]);
            this.setIssuesAndNotice('reference', issues, issues[0].message);
            return freeze({ ok: false as const, code: 'invalid' as const, issues, message: issues[0].message });
        }
        const citationText = (value: string): string | undefined => {
            const trimmed = value.trim();
            return trimmed.length > 0 ? trimmed : undefined;
        };
        const transformations = freeze({
            reference: transformationText(referenceSide.transformations),
            calculation: transformationText(calculationSide.transformations)
        });
        const referenceSourceBase: ReferenceSource = freeze({
            id: referenceSide.source.id,
            kind: 'csv' as const,
            label: referenceSide.source.label.trim(),
            digest: referenceSide.source.digest as string,
            evidence: referenceSide.source.evidence as Evidence,
            ...(citationText(referenceSide.source.citation) ? { citation: citationText(referenceSide.source.citation) as string } : {}),
            ...(citationText(referenceSide.source.note) ? { note: citationText(referenceSide.source.note) } : {})
        });
        const calculationIsCsv = calculationSide.source.kind === 'csv';
        const calculationSourceBase: CalculationSource = calculationIsCsv
            ? freeze({
                  id: calculationSide.source.id,
                  kind: 'csv' as const,
                  label: calculationSide.source.label.trim(),
                  digest: calculationSide.source.digest as string,
                  evidence: calculationSide.source.evidence as CalculationEvidence,
                  ...(citationText(calculationSide.source.citation)
                      ? { citation: citationText(calculationSide.source.citation) as string }
                      : {}),
                  ...(citationText(calculationSide.source.note) ? { note: citationText(calculationSide.source.note) } : {})
              })
            : freeze({
                  id: calculationSide.source.id,
                  kind: calculationSide.source.kind as 'pin' | 'output',
                  label: calculationSide.source.label.trim(),
                  run: (calculationSide.source.run ?? 'Run') as string,
                  evidence: calculationSide.source.evidence as CalculationEvidence,
                  ...(citationText(calculationSide.source.citation)
                      ? { citation: citationText(calculationSide.source.citation) as string }
                      : {}),
                  ...(citationText(calculationSide.source.note) ? { note: citationText(calculationSide.source.note) } : {})
              });

        const collected: Issue[] = [];
        const runValidator = <T extends Source | Meaning | Series>(role: Role, outcome: Outcome<T>, fallbackValue?: T): T | undefined => {
            if (outcome.ok) {
                return outcome.value;
            }
            collected.push(...issueFromOutcome(role, outcome));
            return fallbackValue;
        };

        const validatedReferenceMeaning = runValidator(
            'reference',
            this.analysis.validateMeaning(referenceMeaning, 'reference'),
            referenceMeaning
        );
        const validatedCalculationMeaning = runValidator(
            'calculation',
            this.analysis.validateMeaning(calculationMeaning, 'calculation'),
            calculationMeaning
        );
        const validatedReferenceSource = runValidator(
            'reference',
            this.analysis.validateSource(referenceSourceBase, 'reference'),
            referenceSourceBase
        ) as ReferenceSource | undefined;
        const validatedCalculationSource = runValidator(
            'calculation',
            this.analysis.validateSource(calculationSourceBase, 'calculation'),
            calculationSourceBase
        ) as CalculationSource | undefined;
        if (
            !validatedReferenceMeaning ||
            !validatedCalculationMeaning ||
            !validatedReferenceSource ||
            !validatedCalculationSource ||
            collected.length > 0
        ) {
            return this.failApply('invalid', collected);
        }

        let referenceSeries: ReferenceSeries | undefined;
        if (referenceSide.source.kind === 'csv' && referenceSide.parsed && referenceSide.mapping) {
            const mapped = this.analysis.mapSeries(
                referenceSide.parsed,
                referenceSide.mapping,
                validatedReferenceSource,
                validatedReferenceMeaning,
                'reference'
            );
            if (!mapped.ok) {
                collected.push(...issueFromOutcome('reference', mapped));
            } else if (mapped.value.role !== 'reference') {
                collected.push(issue('reference', 'wrong-role', 'The reference series has the wrong role.'));
            } else {
                referenceSeries = mapped.value;
            }
        } else {
            collected.push(issue('reference', 'missing-source', 'Choose a local CSV reference file.'));
        }

        let calculationSeries: CalculationSeries | undefined;
        if (calculationIsCsv) {
            if (calculationSide.parsed && calculationSide.mapping) {
                const mapped = this.analysis.mapSeries(
                    calculationSide.parsed,
                    calculationSide.mapping,
                    validatedCalculationSource,
                    validatedCalculationMeaning,
                    'calculation'
                );
                if (!mapped.ok) {
                    collected.push(...issueFromOutcome('calculation', mapped));
                } else if (mapped.value.role !== 'calculation') {
                    collected.push(issue('calculation', 'wrong-role', 'The calculation series has the wrong role.'));
                } else {
                    calculationSeries = mapped.value;
                }
            } else {
                collected.push(issue('calculation', 'missing-source', 'Choose a local CSV file.'));
            }
        } else {
            const ref = calculationSide.sourceRef;
            const mapping = calculationSide.notebookMapping;
            const preview = this.calculationPreview;
            const resolver = this.options.resolveCalculation;
            if (!ref || !mapping || !preview) {
                collected.push(issue('calculation', 'calculation-selection-stale', 'Choose the calculation output or pin again.'));
            } else if (!resolver) {
                collected.push(
                    issue(
                        'calculation',
                        'resolver-unavailable',
                        'Notebook calculation sources are unavailable. Choose a local CSV calculation instead.'
                    )
                );
            } else {
                let resolvedOutcome: Outcome<{
                    readonly label: string;
                    readonly run: string;
                    readonly x: readonly number[];
                    readonly y: readonly number[];
                    readonly u?: readonly number[];
                    readonly hints: Partial<Meaning>;
                    readonly constraints?: Partial<Meaning>;
                }>;
                try {
                    resolvedOutcome = resolver(cloneSelectedRef(ref), cloneNotebookMapping(mapping));
                } catch {
                    resolvedOutcome = {
                        ok: false,
                        issues: freeze([
                            issue(
                                'calculation',
                                'resolver-error',
                                'The selected output could not be revalidated. Choose it again or use a local CSV.'
                            )
                        ]),
                        omitted: 0
                    };
                }
                const failureMessage = (code: string, message: string): void => {
                    collected.push(issue('calculation', code, message));
                };
                if (!resolvedOutcome.ok) {
                    const issues = issueFromOutcome('calculation', resolvedOutcome);
                    collected.push(
                        ...(issues.length > 0
                            ? issues
                            : [issue('calculation', 'stale-source', 'The selected calculation source is no longer available.')])
                    );
                } else {
                    const resolved = resolvedOutcome.value;
                    const shapeProblem = validateResolvedShape(resolved);
                    if (shapeProblem) {
                        failureMessage('invalid-projection', shapeProblem);
                    } else {
                        const constraintResult = validateConstraints(resolved.constraints);
                        if (constraintResult.issue) {
                            failureMessage(
                                'invalid-constraints',
                                `${constraintResult.issue}. Choose a local CSV and enter the metadata explicitly.`
                            );
                        }
                        const hints = validateHints(resolved.hints);
                        const label = sanitizeDerivedLabel(resolved.label, 'Notebook calculation');
                        const run = stripUnsafeChars(resolved.run, 'Run', REFERENCE_TEXT_LIMITS.maxLabel);
                        const derived = buildMeaningDraftFromResolution(constraintResult.constraints, hints);
                        const fresh = buildCalculationPreview(
                            resolved,
                            ref,
                            mapping,
                            label,
                            run,
                            hints,
                            constraintResult.constraints,
                            derived.conflicts
                        );
                        if (!previewMatches(preview, fresh)) {
                            failureMessage(
                                'stale-output',
                                'This calculation source changed after it was selected. Choose it again; the previous result was kept.'
                            );
                        } else if (collected.length === 0) {
                            const grid = freeze({ kind: 'points' as const, x: fresh.x });
                            calculationSeries = freeze({
                                role: 'calculation' as const,
                                source: validatedCalculationSource,
                                meaning: validatedCalculationMeaning,
                                grid,
                                values: fresh.y,
                                ...(fresh.u !== undefined ? { absoluteStandardUncertainty: fresh.u } : {})
                            }) as CalculationSeries;
                        }
                    }
                }
            }
        }

        if (referenceSeries) {
            const validated = this.analysis.validateSeries(referenceSeries, 'reference');
            if (!validated.ok) {
                collected.push(...issueFromOutcome('reference', validated));
            } else if (validated.value.role !== 'reference') {
                collected.push(issue('reference', 'wrong-role', 'The reference series has the wrong role.'));
            } else {
                referenceSeries = validated.value;
            }
        }
        if (calculationSeries) {
            const validated = this.analysis.validateSeries(calculationSeries, 'calculation');
            if (!validated.ok) {
                collected.push(...issueFromOutcome('calculation', validated));
            } else if (validated.value.role !== 'calculation') {
                collected.push(issue('calculation', 'wrong-role', 'The calculation series has the wrong role.'));
            } else {
                calculationSeries = validated.value;
            }
        }
        if (collected.length > 0 || !referenceSeries || !calculationSeries) {
            if (collected.length === 0) {
                collected.push(issue(undefined, 'analysis', 'The selected reference and calculation could not be compared.'));
            }
            const code = collected.some((entry) => entry.code === 'stale-output' || entry.code === 'stale-source')
                ? 'stale-source'
                : collected.some((entry) => entry.code === 'analysis' || entry.code === 'incompatible')
                  ? 'analysis'
                  : 'invalid';
            return this.failApply(code, collected);
        }
        const analysed = this.analysis.analyse(referenceSeries, calculationSeries);
        if (!analysed.ok) {
            const normalized: readonly Issue[] = freeze(analysed.issues.map((entry) => freeze({ ...entry })));
            return this.failApply(
                'analysis',
                normalized.length > 0 ? normalized : [issue(undefined, 'analysis', 'The selected sources are not directly comparable.')]
            );
        }
        const fingerprint = computeDraftFingerprint(this.session.draft);
        const revision = this.session.revision + 1;
        const appliedBase: Applied = {
            reference: referenceSeries,
            calculation: calculationSeries,
            rows: analysed.value,
            revision,
            mappingSummary: buildMappingSummary(referenceSide, calculationSide, this.calculationPreview),
            transformations,
            draftFingerprint: fingerprint
        };
        const applied = deepFreeze(deepClonePlain(appliedBase)) as Applied;
        this.appliedDraft = freezeDraft(this.session.draft);
        this.appliedExtras = {
            mappingInputs: {
                reference: { ...this.mappingInputs.reference },
                calculation: { ...this.mappingInputs.calculation }
            },
            ...(this.calculationPreview ? { calculationPreview: this.calculationPreview } : {}),
            calculationConstraints: this.calculationConstraints,
            hintsConflicts: this.hintsConflicts
        };
        const nextSession: Session = freeze({
            ...this.session,
            applied,
            revision,
            issues: freeze([] as Issue[]),
            pendingReadIds: freeze([] as string[]),
            notice: `Compared reference and calculation (revision ${revision}).`
        });
        this.commitSession(nextSession);
        this.notifyNotice(`Reference comparison applied (revision ${revision}).`, 'info');
        return freeze({ ok: true as const, applied });
    }

    private failApply(code: ReferenceApplyFailureCode, issues: readonly Issue[]): ReferenceApplyResult {
        const normalized = issues.length > 0 ? issues : [issue(undefined, 'invalid', 'The comparison cannot be applied.')];
        const frozen = freeze(normalized);
        const message = frozen[0].message;
        this.commitSession(
            freeze({
                ...this.session,
                issues: frozen,
                notice: message
            })
        );
        this.notifyNotice(message, 'warning');
        return freeze({
            ok: false as const,
            code,
            issues: frozen,
            message
        });
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.clearForBoundary(undefined, false);
        this.disposed = true;
        this.lastTrusted = false;
        this.refreshView();
        this.listeners.clear();
    }
}

// Re-exported metadata labels/options for the setup component and coordinator composition.
export const REFERENCE_SETUP_MEANING_LABELS: Readonly<Record<keyof MeaningDraft, string>> = freeze({
    quantity: 'Quantity',
    unit: 'y unit',
    coordinate: 'Coordinate',
    coordinateUnit: 'Coordinate unit',
    sampling: 'Sampling rule',
    normalization: 'Normalization',
    region: 'Region',
    state: 'State',
    particle: 'Particle (spectra)',
    score: 'Score (spectra)',
    spectral: 'Data type',
    uncertaintyMeaning: 'Uncertainty type'
});

export const REFERENCE_SAMPLING_LABELS: Readonly<Record<Sampling, string>> = freeze({
    point: 'Point evaluation',
    'cell-average': 'Containing-cell average',
    'bin-integral': 'Bin integral',
    'bin-density': 'Density per coordinate unit'
});

export const REFERENCE_EVIDENCE_LABELS: Readonly<Record<Evidence | CalculationEvidence, string>> = freeze({
    experiment: 'Experiment',
    analytical: 'Analytical',
    regression: 'Regression',
    'published-calculation': 'Published calculation',
    synthetic: 'Synthetic',
    simulation: 'Simulation'
});

export const REFERENCE_DIVERGENCE_COPY = 'Selection changed. Compare reference to update.';
