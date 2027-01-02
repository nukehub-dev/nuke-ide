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
    METRIC_OPTIONS,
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
    AppliedGroup,
    AppliedMember,
    CalculationEvidence,
    CalculationSeries,
    CalculationSource,
    Candidate,
    ComparisonDraft,
    Draft,
    Evidence,
    Grid,
    Issue,
    Mapping,
    Meaning,
    MeaningDraft,
    Metric,
    NotebookMapping,
    Outcome,
    ParsedCsv,
    PlotView,
    ReferenceSeries,
    ResolveCalculation,
    Role,
    Row,
    Sampling,
    Scale,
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
import { calculationDisplayName, identicalGroupSourceIssues, pairAt, selectedRefIdentityKey } from './reference-group';
import type { GroupIssue } from './reference-group';
import { REFERENCE_DIGEST_UNAVAILABLE_MESSAGE, readReferenceCsv } from './reference-source';
import type { LocalFileLike, ReferenceCsvParser, ReferenceCsvReadOutcome, ReferenceSourceError } from './reference-source';
import { validatePlotViewScales } from './reference-scale';
import type { PlotScaleSamples, ScaleSample } from './reference-scale';
import { decodeComparisonSession, encodeComparisonSession } from './reference-session-codec';
import type { ComparisonSessionPreview, DecodedComparisonSession } from './reference-session-codec';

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

/** One calculation slot exposed in display order. */
export interface CalculationSlotView {
    readonly slotId: string;
    readonly draft: SideDraft;
    readonly pending: boolean;
}

/** Per-slot UI details isolated from the active single-pair projection. */
export interface CalculationSlotDetails {
    readonly preview?: CalculationPreview;
    readonly constraints: Partial<Meaning>;
    readonly hintsConflicts: readonly string[];
    readonly mappingInputs: MappingInputs;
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
    /** Additive group state. */
    readonly slotIds: readonly string[];
    readonly activeSlotId: string;
    readonly slotPending: Readonly<Record<string, boolean>>;
    readonly slotIssues: Readonly<Record<string, readonly Issue[]>>;
    readonly slotDetails: Readonly<Record<string, CalculationSlotDetails>>;
    readonly comparisonDraft: ComparisonDraft;
    readonly appliedGroup?: AppliedGroup;
    readonly view: PlotView;
    /** True while the displayed applied result is a detached restored portable snapshot. */
    readonly restoredSnapshot: boolean;
}

export type ReferenceApplyFailureCode = 'disposed' | 'untrusted' | 'pending' | 'invalid' | 'stale-source' | 'analysis';

export type ReferenceApplyResult =
    | Readonly<{ readonly ok: true; readonly applied: Applied; readonly group?: AppliedGroup }>
    | Readonly<{
          readonly ok: false;
          readonly code: ReferenceApplyFailureCode;
          readonly issues: readonly Issue[];
          readonly message: string;
      }>;

export interface PlotViewUpdateResult {
    readonly ok: boolean;
    readonly message?: string;
}

export interface PortableSaveCapture {
    readonly group: AppliedGroup;
    readonly view: PlotView;
    readonly stillCurrent: () => boolean;
}

export interface PortableSaveEncoding {
    readonly text: string;
    readonly bytes: number;
    readonly filename: string;
    readonly stillCurrent: () => boolean;
}

export interface PortableImportPreview {
    readonly decoded: DecodedComparisonSession;
    readonly preview: ComparisonSessionPreview;
    readonly commitToken: number;
}

export interface PortableImportCommit {
    readonly group: AppliedGroup;
    readonly view: PlotView;
    readonly revision: number;
}

export interface AddCalculationResult {
    readonly ok: boolean;
    readonly slotId?: string;
    readonly reason?: string;
}

/** Maximum calculation slots in one reference group. */
export const REFERENCE_MAX_CALCULATIONS = 3;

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
    readonly slotId?: string;
}

interface SlotExtras {
    readonly mappingInputs: MappingInputs;
    readonly calculationPreview?: CalculationPreview;
    readonly calculationConstraints: Partial<Meaning>;
    readonly hintsConflicts: readonly string[];
}

interface PortableStateSnapshot {
    readonly epoch: number;
    readonly revision: number;
    readonly draftFingerprint: string;
    readonly pendingReadKey: string;
    readonly applied: Applied | undefined;
    readonly appliedGroup: AppliedGroup | undefined;
    readonly appliedGroupRevision: number | undefined;
    readonly viewKey: string;
    readonly restoredSnapshot: boolean;
    readonly workspaceId: string | undefined;
}

interface PortableImportTicket {
    readonly ticket: number;
    readonly snapshot: PortableStateSnapshot;
}

interface PortableImportCandidate {
    readonly ticket: number;
    readonly commitToken: number;
    readonly decoded: DecodedComparisonSession;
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

function stripPendingSide(side: SideDraft): SideDraft {
    if (side.pendingReadId === undefined) {
        return side;
    }
    const { pendingReadId: _dropped, ...rest } = side;
    void _dropped;
    return rest as SideDraft;
}

function freezeDraft(draft: Draft): Draft {
    const copy = deepClonePlain(draft) as { reference: SideDraft; calculation: SideDraft };
    return deepFreeze({
        reference: stripPendingSide(copy.reference),
        calculation: stripPendingSide(copy.calculation)
    });
}

function freezeComparisonDraft(draft: ComparisonDraft): ComparisonDraft {
    const copy = deepClonePlain(draft) as {
        reference: SideDraft;
        calculations: readonly { readonly slotId: string; readonly side: SideDraft }[];
    };
    return deepFreeze(
        freeze({
            reference: stripPendingSide(copy.reference),
            calculations: freeze(
                copy.calculations.map((candidate) => freeze({ slotId: candidate.slotId, side: stripPendingSide(candidate.side) }))
            )
        })
    );
}

function freezeComparisonDraftShallow(draft: ComparisonDraft): ComparisonDraft {
    return freeze({
        reference: draft.reference,
        calculations: freeze(draft.calculations.map((candidate) => freeze({ slotId: candidate.slotId, side: candidate.side })))
    });
}

function projectDraft(comparison: ComparisonDraft, activeSlotId: string): Draft {
    const active = comparison.calculations.find((candidate) => candidate.slotId === activeSlotId) ?? comparison.calculations[0];
    return freeze({
        reference: comparison.reference,
        calculation: active.side
    });
}

function pendingReadIdsForComparison(comparison: ComparisonDraft): readonly string[] {
    const ids: string[] = [];
    if (comparison.reference.pendingReadId !== undefined) {
        ids.push(comparison.reference.pendingReadId);
    }
    for (const candidate of comparison.calculations) {
        if (candidate.side.pendingReadId !== undefined) {
            ids.push(candidate.side.pendingReadId);
        }
    }
    return freeze(ids);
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

function createEmptyCandidate(slotId: string): Candidate {
    return freeze({
        slotId,
        side: createEmptySideDraft()
    });
}

function createEmptyComparisonDraft(slotId: string): ComparisonDraft {
    return freezeComparisonDraftShallow(
        freeze({
            reference: createEmptySideDraft(),
            calculations: freeze([createEmptyCandidate(slotId)])
        })
    );
}

function createDefaultPlotView(slotId: string, metric: Metric = 'delta'): PlotView {
    return deepFreeze({
        metric,
        x: { kind: 'linear' as const },
        overlay: { kind: 'linear' as const },
        derived: { kind: 'linear' as const },
        activeId: slotId,
        visibleIds: [slotId],
        uncertaintyIds: []
    });
}

export function createInitialSession(epoch = 0, slotId = `calc-${epoch}-1`): Session {
    const comparisonDraft = createEmptyComparisonDraft(slotId);
    return freeze({
        epoch,
        draft: projectDraft(comparisonDraft, slotId),
        activeMetric: 'delta',
        pendingReadIds: freeze([] as string[]),
        issues: freeze([] as Issue[]),
        revision: 0,
        comparisonDraft,
        activeSlotId: slotId,
        view: createDefaultPlotView(slotId)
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

function isComparisonDraftEmpty(draft: ComparisonDraft): boolean {
    return isSideEmpty(draft.reference) && draft.calculations.every((candidate) => isSideEmpty(candidate.side));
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

function notebookMappingEquals(left: NotebookMapping, right: NotebookMapping): boolean {
    if (left.kind !== right.kind) {
        return false;
    }
    return left.kind === 'single-chart'
        ? true
        : right.kind === 'table' && left.xId === right.xId && left.yId === right.yId && left.uId === right.uId;
}

function selectedRefKey(ref: SelectedRef): string {
    return selectedRefIdentityKey(ref);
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

function canonicalSide(entry: SideDraft): unknown {
    return {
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
    };
}

function canonicalDraft(draft: Draft): unknown {
    return {
        version: 1,
        reference: canonicalSide(draft.reference),
        calculation: canonicalSide(draft.calculation)
    };
}

/** Canonical fingerprint for a complete comparison draft (reference + ordered slots). */
export function computeComparisonDraftFingerprint(draft: ComparisonDraft): string {
    if (draft.calculations.length === 1) {
        return JSON.stringify(
            canonicalDraft({
                reference: draft.reference,
                calculation: draft.calculations[0].side
            })
        );
    }
    return JSON.stringify({
        version: 2,
        reference: canonicalSide(draft.reference),
        calculations: draft.calculations.map((candidate) => ({
            slotId: candidate.slotId,
            side: canonicalSide(candidate.side)
        }))
    });
}

/** Alias for callers that describe the full group draft explicitly. */
export function computeGroupDraftFingerprint(draft: ComparisonDraft): string {
    return computeComparisonDraftFingerprint(draft);
}

/** Exact canonical draft identity used for applied snapshots and divergence checks. */
export function computeDraftFingerprint(draft: Draft | ComparisonDraft): string {
    if ('calculations' in draft && Array.isArray(draft.calculations)) {
        return computeComparisonDraftFingerprint(draft as ComparisonDraft);
    }
    return JSON.stringify(canonicalDraft(draft as Draft));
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

const MAPPING_LABEL_BOUND = (roleLabel: string, text: string): string => {
    const bounded = Array.from(text).slice(0, REFERENCE_TEXT_LIMITS.maxMappingSummary).join('');
    return `${roleLabel}: ${bounded}`;
};

const csvMappingText = (side: SideDraft): string => {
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

function buildReferenceMappingLine(referenceSide: SideDraft): string {
    return MAPPING_LABEL_BOUND('Reference', referenceSide.source.kind === 'csv' ? csvMappingText(referenceSide) : 'local CSV');
}

function buildCalculationMappingLine(calculationSide: SideDraft, calculationPreview: CalculationPreview | undefined): string {
    if (calculationSide.source.kind === 'csv') {
        return MAPPING_LABEL_BOUND('Calculation', csvMappingText(calculationSide));
    }
    const mapping = calculationPreview?.mapping ?? calculationSide.notebookMapping;
    if (!mapping) {
        return MAPPING_LABEL_BOUND('Calculation', 'notebook output or pin');
    }
    if (mapping.kind === 'single-chart') {
        const hasU = calculationPreview?.u !== undefined;
        return MAPPING_LABEL_BOUND('Calculation', `single numeric series → x, y${hasU ? ', absolute standard uncertainty' : ''}`);
    }
    const fields = [`${mapping.xId} → x`, `${mapping.yId} → y`];
    if (mapping.uId !== undefined) {
        fields.push(`${mapping.uId} → absolute standard uncertainty`);
    }
    return MAPPING_LABEL_BOUND('Calculation', fields.join(', '));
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

function validateScaleShape(
    scale: unknown,
    axisLabel: string
): { readonly ok: true; readonly value: Scale } | { readonly ok: false; readonly message: string } {
    if (scale === null || typeof scale !== 'object' || Array.isArray(scale)) {
        return { ok: false, message: `${axisLabel} scale must be a scale object.` };
    }
    const record = scale as Record<string, unknown>;
    const kind = record['kind'];
    if (kind === 'linear') {
        return { ok: true, value: freeze({ kind: 'linear' as const }) };
    }
    if (kind === 'log10') {
        return { ok: true, value: freeze({ kind: 'log10' as const }) };
    }
    if (kind === 'symlog') {
        const constant = record['constant'];
        if (typeof constant !== 'number' || !Number.isFinite(constant) || constant <= 0) {
            return { ok: false, message: `${axisLabel} symlog scale requires a positive finite constant.` };
        }
        return { ok: true, value: freeze({ kind: 'symlog' as const, constant }) };
    }
    return { ok: false, message: `${axisLabel} scale must be linear, log10 or symlog.` };
}

function validatePlotViewShape(
    next: unknown,
    slotIds: readonly string[],
    allowedUncertainty: ReadonlySet<string>
): { readonly ok: true; readonly value: PlotView } | { readonly ok: false; readonly message: string } {
    if (next === null || typeof next !== 'object' || Array.isArray(next)) {
        return { ok: false, message: 'Plot view must be an object.' };
    }
    const record = next as Record<string, unknown>;
    const metric = record['metric'];
    if (metric !== 'delta' && metric !== 'relative' && metric !== 'ratio') {
        return { ok: false, message: 'Plot view metric must be delta, relative or ratio.' };
    }
    const x = validateScaleShape(record['x'], 'X');
    if (!x.ok) {
        return x;
    }
    const overlay = validateScaleShape(record['overlay'], 'Overlay Y');
    if (!overlay.ok) {
        return overlay;
    }
    const derived = validateScaleShape(record['derived'], 'Derived Y');
    if (!derived.ok) {
        return derived;
    }
    const activeId = record['activeId'];
    if (typeof activeId !== 'string' || !slotIds.includes(activeId)) {
        return { ok: false, message: 'Plot view activeId must identify a calculation slot in this group.' };
    }
    const visibleIdsRaw = record['visibleIds'];
    if (!Array.isArray(visibleIdsRaw)) {
        return { ok: false, message: 'Plot view visibleIds must be an array of calculation slot ids.' };
    }
    const visibleIds: string[] = [];
    for (const raw of visibleIdsRaw) {
        if (typeof raw !== 'string' || !slotIds.includes(raw)) {
            return { ok: false, message: 'Plot view visibleIds contains an unknown calculation.' };
        }
        if (visibleIds.includes(raw)) {
            return { ok: false, message: 'Plot view visibleIds repeats a calculation.' };
        }
        visibleIds.push(raw);
    }
    if (visibleIds.length === 0) {
        return { ok: false, message: 'Plot view must keep at least one calculation visible.' };
    }
    if (!visibleIds.includes(activeId)) {
        return { ok: false, message: 'Plot view activeId must be included in visibleIds.' };
    }
    const uncertaintyIdsRaw = record['uncertaintyIds'];
    if (!Array.isArray(uncertaintyIdsRaw)) {
        return { ok: false, message: 'Plot view uncertaintyIds must be an array of source ids.' };
    }
    const uncertaintyIds: string[] = [];
    for (const raw of uncertaintyIdsRaw) {
        if (typeof raw !== 'string') {
            return { ok: false, message: 'Plot view uncertaintyIds must contain source ids.' };
        }
        if (raw !== 'reference' && !slotIds.includes(raw)) {
            return { ok: false, message: 'Plot view uncertaintyIds contains an unknown source.' };
        }
        if (!allowedUncertainty.has(raw)) {
            return { ok: false, message: 'Plot view uncertaintyIds includes a source with no supplied absolute standard uncertainty.' };
        }
        if (uncertaintyIds.includes(raw)) {
            return { ok: false, message: 'Plot view uncertaintyIds repeats a source.' };
        }
        uncertaintyIds.push(raw);
    }
    return {
        ok: true,
        value: freeze({
            metric,
            x: x.value,
            overlay: overlay.value,
            derived: derived.value,
            activeId,
            visibleIds: freeze(visibleIds),
            uncertaintyIds: freeze(uncertaintyIds)
        })
    };
}

function sanitizePlotView(
    view: PlotView,
    slotIds: readonly string[],
    allowedUncertainty: ReadonlySet<string>,
    preferredActiveId?: string
): PlotView {
    const metric = view.metric === 'delta' || view.metric === 'relative' || view.metric === 'ratio' ? view.metric : 'delta';
    const axis = (scale: Scale): Scale => {
        const checked = validateScaleShape(scale, 'Axis');
        return checked.ok ? checked.value : freeze({ kind: 'linear' as const });
    };
    const known = new Set(slotIds);
    const visibleIds: string[] = [];
    const rawVisible = Array.isArray(view.visibleIds) ? view.visibleIds : [];
    for (const id of rawVisible) {
        if (typeof id === 'string' && known.has(id) && !visibleIds.includes(id)) {
            visibleIds.push(id);
        }
    }
    const requestedActive = typeof view.activeId === 'string' && known.has(view.activeId) ? view.activeId : undefined;
    const fallbackActive = preferredActiveId !== undefined && known.has(preferredActiveId) ? preferredActiveId : undefined;
    const activeId = requestedActive ?? fallbackActive ?? visibleIds[0] ?? slotIds[0] ?? '';
    if (activeId !== '' && !visibleIds.includes(activeId)) {
        visibleIds.push(activeId);
    }
    if (visibleIds.length === 0 && slotIds.length > 0) {
        visibleIds.push(slotIds[0]);
    }
    const uncertaintyIds: string[] = [];
    const rawUncertainty = Array.isArray(view.uncertaintyIds) ? view.uncertaintyIds : [];
    for (const id of rawUncertainty) {
        if (typeof id === 'string' && allowedUncertainty.has(id) && (id === 'reference' || known.has(id)) && !uncertaintyIds.includes(id)) {
            uncertaintyIds.push(id);
        }
    }
    return freeze({
        metric,
        x: axis(view.x),
        overlay: axis(view.overlay),
        derived: axis(view.derived),
        activeId,
        visibleIds: freeze(visibleIds),
        uncertaintyIds: freeze(uncertaintyIds)
    });
}

function plotViewKey(view: PlotView): string {
    const scaleKey = (scale: Scale): unknown => {
        if (!scale || typeof scale !== 'object') {
            return null;
        }
        return scale.kind === 'symlog' ? ['symlog', scale.constant] : [scale.kind];
    };
    return JSON.stringify([
        view.metric,
        scaleKey(view.x),
        scaleKey(view.overlay),
        scaleKey(view.derived),
        view.activeId,
        Array.isArray(view.visibleIds) ? view.visibleIds : null,
        Array.isArray(view.uncertaintyIds) ? view.uncertaintyIds : null
    ]);
}

/**
 * Translate a frozen applied-figure view update into the session view without
 * discarding a newly added draft-only calculation's visibility, uncertainty
 * selection or active draft card. Scale and explicit focused-member changes
 * from the applied figure are preserved.
 */
export function mergeAppliedFigureView(
    current: PlotView,
    next: PlotView,
    display: PlotView,
    activeSlotId: string,
    draftSlotIds: readonly string[],
    group: AppliedGroup
): PlotView {
    const appliedIds = new Set(group.members.map((member) => member.slotId));
    const draftOnlyIds = draftSlotIds.filter((id) => !appliedIds.has(id));
    if (draftOnlyIds.length === 0) {
        return next;
    }
    const currentActiveIsDraftOnly = draftOnlyIds.includes(activeSlotId) && draftOnlyIds.includes(current.activeId);
    const activeId = currentActiveIsDraftOnly && next.activeId === display.activeId ? current.activeId : next.activeId;
    const visibleIds: string[] = [];
    for (const id of next.visibleIds) {
        if (!visibleIds.includes(id)) {
            visibleIds.push(id);
        }
    }
    for (const id of draftOnlyIds) {
        if (current.visibleIds.includes(id) && !visibleIds.includes(id)) {
            visibleIds.push(id);
        }
    }
    if (activeId && !visibleIds.includes(activeId)) {
        visibleIds.push(activeId);
    }
    const uncertaintyIds: string[] = [];
    for (const id of next.uncertaintyIds) {
        if (!uncertaintyIds.includes(id)) {
            uncertaintyIds.push(id);
        }
    }
    for (const id of draftOnlyIds) {
        if (current.uncertaintyIds.includes(id) && !uncertaintyIds.includes(id)) {
            uncertaintyIds.push(id);
        }
    }
    return freeze({
        metric: next.metric,
        x: next.x,
        overlay: next.overlay,
        derived: next.derived,
        activeId,
        visibleIds: freeze(visibleIds),
        uncertaintyIds: freeze(uncertaintyIds)
    });
}

function groupAllowedUncertaintyIds(group: AppliedGroup): ReadonlySet<string> {
    const ids = new Set<string>();
    if (group.reference.absoluteStandardUncertainty !== undefined) {
        ids.add('reference');
    }
    for (const member of group.members) {
        if (member.calculation.absoluteStandardUncertainty !== undefined) {
            ids.add(member.slotId);
        }
    }
    return ids;
}

function buildAppliedGroupScaleSamples(
    group: AppliedGroup,
    metric: Metric,
    enabledUncertaintyIds: readonly string[] = []
): PlotScaleSamples {
    const x: ScaleSample[] = [];
    const overlay: ScaleSample[] = [];
    const derived: ScaleSample[] = [];
    const enabledUncertainty = new Set(enabledUncertaintyIds);
    const appendGrid = (grid: Grid): void => {
        if (grid.kind === 'points') {
            for (let index = 0; index < grid.x.length; index += 1) {
                x.push({ value: grid.x[index], series: 'coordinate', row: index + 1, role: 'coordinate' });
            }
        } else {
            for (let index = 0; index < grid.low.length; index += 1) {
                x.push({ value: grid.low[index], series: 'coordinate', row: index + 1, role: 'lower-bound' });
                x.push({ value: grid.high[index], series: 'coordinate', row: index + 1, role: 'upper-bound' });
            }
        }
    };
    const appendOverlay = (
        seriesLabel: string,
        values: readonly number[],
        uncertainty: readonly number[] | undefined,
        includeEndpoints: boolean
    ): void => {
        for (let index = 0; index < values.length; index += 1) {
            const row = index + 1;
            const value = values[index];
            overlay.push({ value, series: seriesLabel, row, role: 'value' });
            if (includeEndpoints && uncertainty !== undefined) {
                const magnitude = Math.abs(uncertainty[index]);
                overlay.push({ value: value - magnitude, series: seriesLabel, row, role: 'lower-endpoint' });
                overlay.push({ value: value + magnitude, series: seriesLabel, row, role: 'upper-endpoint' });
            }
        }
    };
    appendGrid(group.reference.grid);
    appendOverlay('reference', group.reference.values, group.reference.absoluteStandardUncertainty, enabledUncertainty.has('reference'));
    for (let memberIndex = 0; memberIndex < group.members.length; memberIndex += 1) {
        const member = group.members[memberIndex];
        appendOverlay(
            `calculation-${memberIndex + 1}`,
            member.calculation.values,
            member.calculation.absoluteStandardUncertainty,
            enabledUncertainty.has(member.slotId)
        );
    }
    for (const member of group.members) {
        for (let rowIndex = 0; rowIndex < member.rows.length; rowIndex += 1) {
            const entry = member.rows[rowIndex][metric];
            if (entry.value !== null && Number.isFinite(entry.value) && entry.reason === undefined) {
                derived.push({
                    value: entry.value,
                    series: 'metric',
                    row: rowIndex + 1,
                    role: 'metric'
                });
            }
        }
    }
    return { x, overlay, derived };
}

function validateAppliedGroupView(group: AppliedGroup | undefined, view: PlotView | undefined): string | undefined {
    if (!group || typeof group !== 'object') {
        return 'Apply a reference comparison before saving a snapshot.';
    }
    if (!group.reference || group.reference.role !== 'reference') {
        return 'The applied reference snapshot is invalid.';
    }
    if (!Array.isArray(group.members) || group.members.length < 1 || group.members.length > REFERENCE_MAX_CALCULATIONS) {
        return `The applied comparison group must contain one reference and 1-${REFERENCE_MAX_CALCULATIONS} calculations.`;
    }
    if (typeof group.revision !== 'number' || !Number.isFinite(group.revision)) {
        return 'The applied snapshot revision is invalid.';
    }
    if (!Array.isArray(group.reference.values) || group.reference.values.length === 0) {
        return 'The applied reference snapshot has no values.';
    }
    const slotIds = new Set<string>();
    for (const member of group.members) {
        if (!member || typeof member.slotId !== 'string' || member.slotId.length === 0) {
            return 'An applied calculation member has no slot identifier.';
        }
        if (slotIds.has(member.slotId)) {
            return 'The applied comparison group repeats a calculation slot identifier.';
        }
        slotIds.add(member.slotId);
        if (!member.calculation || member.calculation.role !== 'calculation') {
            return 'An applied calculation member is invalid.';
        }
        if (!Array.isArray(member.rows) || !Array.isArray(member.calculation.values)) {
            return 'An applied calculation member has invalid rows.';
        }
        if (member.rows.length !== member.calculation.values.length) {
            return 'An applied calculation member has inconsistent row counts.';
        }
    }
    if (!view || typeof view !== 'object') {
        return 'The displayed comparison view is not available.';
    }
    if (!METRIC_OPTIONS.includes(view.metric)) {
        return 'Plot view metric must be delta, relative or ratio.';
    }
    for (const [axisLabel, scale] of [
        ['X', view.x],
        ['Overlay Y', view.overlay],
        ['Derived Y', view.derived]
    ] as const) {
        const checked = validateScaleShape(scale, axisLabel);
        if (!checked.ok) {
            return checked.message;
        }
    }
    if (!Array.isArray(view.visibleIds) || view.visibleIds.length === 0) {
        return 'Plot view must keep at least one calculation visible.';
    }
    const visibleIds: string[] = [];
    for (const id of view.visibleIds) {
        if (typeof id !== 'string' || !slotIds.has(id)) {
            return 'Plot view visibleIds contains an unknown calculation slot id.';
        }
        if (visibleIds.includes(id)) {
            return 'Plot view visibleIds repeats a calculation slot id.';
        }
        visibleIds.push(id);
    }
    if (typeof view.activeId !== 'string' || !slotIds.has(view.activeId)) {
        return 'Plot view activeId must identify a calculation slot in this group.';
    }
    if (!visibleIds.includes(view.activeId)) {
        return 'Plot view activeId must be included in visibleIds.';
    }
    if (!Array.isArray(view.uncertaintyIds)) {
        return 'Plot view uncertaintyIds must be an array of source ids.';
    }
    const allowedUncertainty = groupAllowedUncertaintyIds(group);
    const uncertaintyIds: string[] = [];
    for (const id of view.uncertaintyIds) {
        if (typeof id !== 'string') {
            return 'Plot view uncertaintyIds must contain source ids.';
        }
        if (!allowedUncertainty.has(id)) {
            return 'Plot view uncertaintyIds includes a source with no supplied absolute standard uncertainty.';
        }
        if (uncertaintyIds.includes(id)) {
            return 'Plot view uncertaintyIds repeats a source id.';
        }
        uncertaintyIds.push(id);
    }
    const scaleValidation = validatePlotViewScales(
        { x: view.x, overlay: view.overlay, derived: view.derived },
        buildAppliedGroupScaleSamples(group, view.metric, uncertaintyIds)
    );
    if (!scaleValidation.ok) {
        return scaleValidation.first?.message ?? 'The displayed view scales do not accept the applied data.';
    }
    return undefined;
}

function appliedGroupViewForCapture(group: AppliedGroup, view: PlotView): PlotView | undefined {
    if (!view || typeof view !== 'object' || !Array.isArray(view.visibleIds)) {
        return undefined;
    }
    const memberIds = group.members.map((member) => member.slotId);
    const memberSet = new Set(memberIds);
    const visibleIds: string[] = [];
    for (const id of view.visibleIds) {
        if (typeof id === 'string' && memberSet.has(id) && !visibleIds.includes(id)) {
            visibleIds.push(id);
        }
    }
    const activeId =
        typeof view.activeId === 'string' && memberSet.has(view.activeId) ? view.activeId : (visibleIds[0] ?? memberIds[0] ?? '');
    if (activeId !== '' && !visibleIds.includes(activeId)) {
        visibleIds.push(activeId);
    }
    const uncertaintyIds: string[] = [];
    if (Array.isArray(view.uncertaintyIds)) {
        for (const id of view.uncertaintyIds) {
            if (typeof id === 'string' && (id === 'reference' || memberSet.has(id)) && !uncertaintyIds.includes(id)) {
                uncertaintyIds.push(id);
            }
        }
    }
    return freeze({
        metric: view.metric,
        x: view.x,
        overlay: view.overlay,
        derived: view.derived,
        activeId,
        visibleIds: freeze(visibleIds),
        uncertaintyIds: freeze(uncertaintyIds)
    });
}

function portableOutcomeFailure<T = never>(code: string, message: string): Outcome<T> {
    return freeze({
        ok: false as const,
        issues: freeze([issue(undefined, code, message)]),
        omitted: 0
    });
}

const ISSUE_FIELDS: Readonly<Record<string, string>> = {
    'missing-evidence': 'evidence',
    'invalid-evidence': 'evidence',
    'missing-source': 'source',
    'reference-source-kind': 'source',
    'calculation-source-kind': 'source',
    'digest-unavailable': 'digest',
    'mapping-missing': 'mapping',
    'mapping-invalid': 'mapping',
    'duplicate-columns': 'mapping',
    'grid-sampling-incompatible': 'sampling',
    'confirmation-required': 'confirmed',
    'label-required': 'label',
    'label-too-long': 'label',
    'label-invalid': 'label',
    'citation-required': 'citation',
    'citation-too-long': 'citation',
    'citation-invalid': 'citation',
    'note-too-long': 'note',
    'note-invalid': 'note',
    'transformations-too-long': 'transformations',
    'transformations-invalid': 'transformations',
    'identical-source': 'source+mapping',
    'compare-quantity-mismatch': 'quantity',
    'compare-unit-mismatch': 'unit',
    'compare-coordinate-mismatch': 'coordinate',
    'compare-coordinate-unit-mismatch': 'coordinateUnit',
    'compare-sampling-mismatch': 'sampling',
    'compare-normalization-mismatch': 'normalization',
    'compare-region-mismatch': 'region',
    'compare-state-mismatch': 'state',
    'compare-spectral-mismatch': 'spectral',
    'compare-particle-mismatch': 'particle',
    'compare-score-mismatch': 'score',
    'compare-x-mismatch': 'x',
    'compare-low-mismatch': 'low',
    'compare-high-mismatch': 'high',
    'compare-row-count-mismatch': 'rows',
    'compare-grid-kind-mismatch': 'grid',
    'compare-role-mismatch': 'role',
    'stale-output': 'source',
    'stale-source': 'source',
    'calculation-selection-stale': 'source',
    'resolver-unavailable': 'source',
    'resolver-error': 'source',
    'invalid-projection': 'projection',
    'invalid-constraints': 'constraints',
    'missing-identity': 'identity',
    'source-run-missing': 'run',
    'grid-not-increasing': 'x',
    'grid-bin-width': 'bins',
    'grid-bins-not-ascending': 'bins',
    'grid-bins-not-contiguous': 'bins',
    'uncertainty-meaning-required': 'uncertaintyMeaning'
};

function fieldForIssueCode(code: string): string | undefined {
    if (ISSUE_FIELDS[code] !== undefined) {
        return ISSUE_FIELDS[code];
    }
    if (code.startsWith('missing-meaning-')) {
        return code.slice('missing-meaning-'.length);
    }
    if (code.startsWith('meaning-invalid-')) {
        return code.slice('meaning-invalid-'.length);
    }
    if (code.startsWith('meaning-') && code.endsWith('-required')) {
        return code.slice('meaning-'.length, -'-required'.length);
    }
    if (code.startsWith('value-')) {
        return 'value';
    }
    return undefined;
}

function annotateIssue(
    entry: Issue,
    slotId?: string,
    options: {
        readonly field?: string;
        readonly appendContext?: boolean;
        readonly relatedSlotId?: string;
        readonly displayName?: string;
    } = {}
): GroupIssue {
    const field = options.field ?? fieldForIssueCode(entry.code);
    const contextParts: string[] = [];
    if (options.displayName !== undefined) {
        contextParts.push(options.displayName);
    }
    if (field !== undefined) {
        contextParts.push(`field ${field}`);
    }
    if (entry.row !== undefined) {
        contextParts.push(`row ${entry.row}`);
    }
    const context = contextParts.length > 0 ? ` [${contextParts.join(', ')}]` : '';
    const message =
        options.appendContext === true && slotId !== undefined && context.length > 0 && !entry.message.includes(context)
            ? `${entry.message}${context}`
            : entry.message;
    return freeze({
        ...entry,
        message,
        ...(slotId !== undefined ? { slotId } : {}),
        ...(field !== undefined ? { field } : {}),
        ...(options.relatedSlotId !== undefined ? { relatedSlotId: options.relatedSlotId } : {})
    }) as GroupIssue;
}

function annotateIssues(
    issues: readonly Issue[],
    appendContext = false,
    displayNameForSlot?: (slotId: string) => string | undefined
): readonly GroupIssue[] {
    return freeze(
        issues.map((entry) => {
            const existing = entry as GroupIssue;
            const displayName =
                existing.slotId !== undefined && displayNameForSlot !== undefined ? displayNameForSlot(existing.slotId) : undefined;
            return annotateIssue(entry, existing.slotId, {
                ...(existing.field !== undefined ? { field: existing.field } : {}),
                ...(existing.relatedSlotId !== undefined ? { relatedSlotId: existing.relatedSlotId } : {}),
                ...(displayName !== undefined ? { displayName } : {}),
                appendContext
            });
        })
    );
}

export class ReferenceSessionController {
    private readonly options: ReferenceSessionControllerOptions;
    private readonly analysis: ReferenceAnalysisApi;
    private readonly now: () => number;
    private readonly nextIdFactory: () => string;
    private readonly listeners = new Set<() => void>();
    private readonly calculationTickets = new Map<string, ReadTicket>();
    private readonly requestCounters: Record<Role, number> = { reference: 0, calculation: 0 };
    private activeReferenceTicket?: ReadTicket;
    private slotCounter = 0;

    private session: Session;
    private view: ReferenceSessionView;
    private disposed = false;
    private lastTrusted: boolean;
    private lastWorkspaceId: string | undefined;
    private appliedDraft?: Draft;
    private appliedGroupDraft?: ComparisonDraft;
    private appliedActiveSlotId?: string;
    private appliedSlotExtras?: Map<string, SlotExtras>;
    private appliedReferenceMappingInputs?: MappingInputs;
    private slotExtras = new Map<string, SlotExtras>();
    private referenceMappingInputs: MappingInputs = freeze({ kind: 'points' as const });
    private mappingInputs: Record<Role, MappingInputs> = {
        reference: freeze({ kind: 'points' as const }),
        calculation: freeze({ kind: 'points' as const })
    };
    private calculationPreview?: CalculationPreview;
    private calculationConstraints: Partial<Meaning> = freeze({});
    private hintsConflicts: readonly string[] = freeze([]);
    private sourceCounter = 0;
    private restoredIssuedIds = new Set<string>();
    private portabilityIdCounter = 0;
    private portableTicketCounter = 0;
    private portableCommitCounter = 0;
    private activePortableTicket?: PortableImportTicket;
    private portableCandidate?: PortableImportCandidate;
    private restoredDraftBaselineFingerprint?: string;
    private restoredDraftSlotId?: string;

    constructor(options: ReferenceSessionControllerOptions) {
        this.options = options;
        this.analysis = { ...DEFAULT_ANALYSIS, ...(options.analysis ?? {}) };
        this.now = options.now ?? (() => Date.now());
        this.nextIdFactory = options.nextId ?? (() => `source-${this.now()}-${++this.sourceCounter}`);
        this.lastTrusted = this.readTrusted();
        this.lastWorkspaceId = this.readWorkspaceId();
        const initialSlotId = this.nextSlotId(0);
        this.session = createInitialSession(0, initialSlotId);
        this.slotExtras.set(initialSlotId, this.defaultSlotExtras());
        this.syncLegacyActiveFields();
        this.view = this.computeView();
    }

    private nextSlotId(epoch = this.session?.epoch ?? 0): string {
        let id: string;
        do {
            this.slotCounter += 1;
            id = `calc-${epoch}-${this.slotCounter}`;
        } while (this.restoredIssuedIds.has(id));
        return id;
    }

    private nextFreshRestoredDraftSlotId(restoredGroup?: AppliedGroup): string {
        const avoided = new Set<string>(this.restoredIssuedIds);
        if (restoredGroup) {
            for (const member of restoredGroup.members) {
                avoided.add(member.slotId);
                avoided.add(member.calculation.source.id);
            }
            avoided.add(restoredGroup.reference.source.id);
        }
        let id: string;
        do {
            id = this.nextSlotId();
        } while (avoided.has(id));
        return id;
    }

    private defaultSlotExtras(): SlotExtras {
        return freeze({
            mappingInputs: freeze({ kind: 'points' as const }),
            calculationConstraints: freeze({}),
            hintsConflicts: freeze([] as string[])
        });
    }

    private getSlotExtras(slotId: string): SlotExtras {
        return this.slotExtras.get(slotId) ?? this.defaultSlotExtras();
    }

    private setSlotExtras(slotId: string, extras: SlotExtras): void {
        this.slotExtras.set(
            slotId,
            freeze({
                mappingInputs: freeze({ ...extras.mappingInputs }),
                ...(extras.calculationPreview ? { calculationPreview: extras.calculationPreview } : {}),
                calculationConstraints: extras.calculationConstraints,
                hintsConflicts: extras.hintsConflicts
            })
        );
    }

    private snapshotSlotExtras(): Map<string, SlotExtras> {
        const snapshot = new Map<string, SlotExtras>();
        for (const [slotId, extras] of this.slotExtras.entries()) {
            snapshot.set(slotId, deepFreeze(deepClonePlain(extras)) as SlotExtras);
        }
        return snapshot;
    }

    private currentComparisonDraft(): ComparisonDraft {
        if (this.session.comparisonDraft) {
            return this.session.comparisonDraft;
        }
        const slotId = this.session.activeSlotId ?? `calc-${this.session.epoch}-1`;
        return freezeComparisonDraftShallow(
            freeze({
                reference: this.session.draft.reference,
                calculations: freeze([freeze({ slotId, side: this.session.draft.calculation })])
            })
        );
    }

    private currentActiveSlotId(): string {
        const cd = this.currentComparisonDraft();
        const requested = this.session.activeSlotId;
        if (requested !== undefined && cd.calculations.some((candidate) => candidate.slotId === requested)) {
            return requested;
        }
        return cd.calculations[0]?.slotId ?? '';
    }

    private describeCalculationSlot(slotId: string): string | undefined {
        const cd = this.currentComparisonDraft();
        const index = cd.calculations.findIndex((candidate) => candidate.slotId === slotId);
        if (index < 0) {
            return undefined;
        }
        return calculationDisplayName(index, cd.calculations[index].side);
    }

    private formatIssueNotice(first: GroupIssue): string {
        const name = first.slotId !== undefined ? this.describeCalculationSlot(first.slotId) : undefined;
        if (name === undefined) {
            return first.message;
        }
        const field = first.field !== undefined ? ` (${first.field})` : '';
        const row = first.row !== undefined ? ` row ${first.row}` : '';
        return `${name}${field}${row}: ${first.message}`;
    }

    private findCandidate(slotId: string): Candidate | undefined {
        return this.currentComparisonDraft().calculations.find((candidate) => candidate.slotId === slotId);
    }

    private resolveCalculationSlot(slotId?: string): string | undefined {
        const resolved = slotId ?? this.currentActiveSlotId();
        return this.findCandidate(resolved) ? resolved : undefined;
    }

    private sideFor(role: Role, slotId?: string): SideDraft | undefined {
        const cd = this.currentComparisonDraft();
        if (role === 'reference') {
            return cd.reference;
        }
        const resolved = slotId ?? this.currentActiveSlotId();
        return cd.calculations.find((candidate) => candidate.slotId === resolved)?.side;
    }

    private mappingInputsFor(role: Role, slotId?: string): MappingInputs {
        if (role === 'reference') {
            return this.referenceMappingInputs;
        }
        const resolved = slotId ?? this.currentActiveSlotId();
        return this.getSlotExtras(resolved).mappingInputs;
    }

    private setMappingInputsFor(role: Role, inputs: MappingInputs, slotId?: string): void {
        const frozenInputs = freeze({ ...inputs }) as MappingInputs;
        if (role === 'reference') {
            this.referenceMappingInputs = frozenInputs;
            return;
        }
        const resolved = slotId ?? this.currentActiveSlotId();
        const extras = this.getSlotExtras(resolved);
        this.setSlotExtras(resolved, { ...extras, mappingInputs: frozenInputs });
    }

    private previewFor(slotId: string): CalculationPreview | undefined {
        return this.getSlotExtras(slotId).calculationPreview;
    }

    private constraintsFor(slotId: string): Partial<Meaning> {
        return this.getSlotExtras(slotId).calculationConstraints;
    }

    private syncLegacyActiveFields(): void {
        const active = this.currentActiveSlotId();
        if (active && !this.slotExtras.has(active)) {
            this.slotExtras.set(active, this.defaultSlotExtras());
        }
        const extras = active ? this.getSlotExtras(active) : this.defaultSlotExtras();
        this.calculationPreview = extras.calculationPreview;
        this.calculationConstraints = extras.calculationConstraints;
        this.hintsConflicts = extras.hintsConflicts;
        this.mappingInputs = freeze({
            reference: this.referenceMappingInputs,
            calculation: extras.mappingInputs
        });
    }

    private clearPortableImportState(): void {
        this.activePortableTicket = undefined;
        this.portableCandidate = undefined;
    }

    private nextPortableRestoredId(): string {
        const known = new Set<string>();
        const cd = this.currentComparisonDraft();
        if (cd.reference.source.id) {
            known.add(cd.reference.source.id);
        }
        for (const candidate of cd.calculations) {
            if (candidate.side.source.id) {
                known.add(candidate.side.source.id);
            }
        }
        const appliedGroup = this.session.appliedGroup;
        if (appliedGroup) {
            if (appliedGroup.reference.source.id) {
                known.add(appliedGroup.reference.source.id);
            }
            for (const member of appliedGroup.members) {
                if (member.calculation.source.id) {
                    known.add(member.calculation.source.id);
                }
            }
        }
        let id: string;
        do {
            this.portabilityIdCounter += 1;
            id = `restored-${this.session.epoch}-${this.portabilityIdCounter}`;
        } while (this.restoredIssuedIds.has(id) || known.has(id));
        this.restoredIssuedIds.add(id);
        this.sourceCounter += 1;
        return id;
    }

    private portableStateSnapshot(): PortableStateSnapshot {
        const cd = this.currentComparisonDraft();
        const fallbackSlotId =
            this.session.restoredSnapshot === true
                ? (this.session.appliedGroup?.members[0]?.slotId ?? this.currentActiveSlotId())
                : this.currentActiveSlotId();
        const view = this.session.view ?? createDefaultPlotView(fallbackSlotId, this.session.activeMetric);
        return freeze({
            epoch: this.session.epoch,
            revision: this.session.revision,
            draftFingerprint: computeComparisonDraftFingerprint(cd),
            pendingReadKey: this.session.pendingReadIds.join('|'),
            applied: this.session.applied,
            appliedGroup: this.session.appliedGroup,
            appliedGroupRevision: this.session.appliedGroup?.revision,
            viewKey: plotViewKey(view),
            restoredSnapshot: this.session.restoredSnapshot === true,
            workspaceId: this.readWorkspaceId()
        });
    }

    private portableStateMatches(snapshot: PortableStateSnapshot): boolean {
        if (this.session.epoch !== snapshot.epoch) {
            return false;
        }
        if (this.session.revision !== snapshot.revision) {
            return false;
        }
        const cd = this.currentComparisonDraft();
        if (computeComparisonDraftFingerprint(cd) !== snapshot.draftFingerprint) {
            return false;
        }
        if (this.session.pendingReadIds.join('|') !== snapshot.pendingReadKey) {
            return false;
        }
        if (this.session.applied !== snapshot.applied) {
            return false;
        }
        if (this.session.appliedGroup !== snapshot.appliedGroup) {
            return false;
        }
        if (this.session.appliedGroup?.revision !== snapshot.appliedGroupRevision) {
            return false;
        }
        const fallbackSlotId =
            this.session.restoredSnapshot === true
                ? (this.session.appliedGroup?.members[0]?.slotId ?? this.currentActiveSlotId())
                : this.currentActiveSlotId();
        const view = this.session.view ?? createDefaultPlotView(fallbackSlotId, this.session.activeMetric);
        if (plotViewKey(view) !== snapshot.viewKey) {
            return false;
        }
        if ((this.session.restoredSnapshot === true) !== snapshot.restoredSnapshot) {
            return false;
        }
        if (this.readWorkspaceId() !== snapshot.workspaceId) {
            return false;
        }
        return this.readTrusted();
    }

    private portableTicketIsCurrent(ticket: number): boolean {
        if (this.disposed || !this.lastTrusted || !this.readTrusted()) {
            return false;
        }
        const active = this.activePortableTicket;
        if (!active || active.ticket !== ticket) {
            return false;
        }
        if (this.readWorkspaceId() !== active.snapshot.workspaceId) {
            return false;
        }
        return this.portableStateMatches(active.snapshot);
    }

    private replaceSide(cd: ComparisonDraft, role: Role, side: SideDraft, slotId?: string): ComparisonDraft {
        if (role === 'reference') {
            return freezeComparisonDraftShallow(
                freeze({
                    reference: side,
                    calculations: cd.calculations
                })
            );
        }
        const resolved = slotId ?? this.currentActiveSlotId();
        return freezeComparisonDraftShallow(
            freeze({
                reference: cd.reference,
                calculations: freeze(
                    cd.calculations.map((candidate) =>
                        candidate.slotId === resolved ? freeze({ slotId: candidate.slotId, side }) : candidate
                    )
                )
            })
        );
    }

    private replaceCandidateSide(cd: ComparisonDraft, slotId: string, side: SideDraft): ComparisonDraft {
        return this.replaceSide(cd, 'calculation', side, slotId);
    }

    private suppliedUncertaintyIds(cd: ComparisonDraft): ReadonlySet<string> {
        const ids = new Set<string>();
        const reference = cd.reference;
        if (reference.source.kind === 'csv' && reference.parsed && reference.mapping?.u !== undefined) {
            ids.add('reference');
        }
        for (const candidate of cd.calculations) {
            const side = candidate.side;
            const slotId = candidate.slotId;
            if (side.source.kind === 'csv') {
                if (side.parsed && side.mapping?.u !== undefined) {
                    ids.add(slotId);
                }
            } else if (side.source.kind === 'pin' || side.source.kind === 'output') {
                if (this.getSlotExtras(slotId).calculationPreview?.u !== undefined) {
                    ids.add(slotId);
                }
            }
        }
        return ids;
    }

    private buildSession(input: {
        readonly epoch?: number;
        readonly comparisonDraft: ComparisonDraft;
        readonly activeSlotId?: string;
        readonly applied?: Applied;
        readonly appliedGroup?: AppliedGroup;
        readonly activeMetric?: Metric;
        readonly revision?: number;
        readonly issues: readonly Issue[];
        readonly notice?: string;
        readonly view?: PlotView;
        readonly restoredSnapshot?: boolean;
    }): Session {
        const cd = freezeComparisonDraftShallow(input.comparisonDraft);
        const activeCandidate =
            input.activeSlotId !== undefined ? cd.calculations.find((candidate) => candidate.slotId === input.activeSlotId) : undefined;
        const activeSlotId = activeCandidate?.slotId ?? cd.calculations[0]?.slotId ?? '';
        const draft = projectDraft(cd, activeSlotId);
        const epoch = input.epoch ?? this.session.epoch;
        const activeMetric = input.activeMetric ?? this.session.activeMetric;
        const revision = input.revision ?? this.session.revision;
        const applied = 'applied' in input ? input.applied : this.session.applied;
        const appliedGroup = 'appliedGroup' in input ? input.appliedGroup : this.session.appliedGroup;
        const restoredSnapshot =
            input.restoredSnapshot !== undefined
                ? input.restoredSnapshot
                : this.session.restoredSnapshot === true &&
                  applied !== undefined &&
                  appliedGroup !== undefined &&
                  appliedGroup === this.session.appliedGroup;
        const restored = restoredSnapshot === true && appliedGroup !== undefined && applied !== undefined;
        const draftSlotIds = cd.calculations.map((candidate) => candidate.slotId);
        const appliedSlotIds = appliedGroup ? appliedGroup.members.map((member) => member.slotId) : [];
        const slotIds = restored ? appliedSlotIds : [...draftSlotIds, ...appliedSlotIds.filter((id) => !draftSlotIds.includes(id))];
        const allowedUncertainty = new Set<string>();
        if (restored && appliedGroup) {
            for (const id of groupAllowedUncertaintyIds(appliedGroup)) {
                allowedUncertainty.add(id);
            }
        } else {
            for (const id of this.suppliedUncertaintyIds(cd)) {
                allowedUncertainty.add(id);
            }
            if (appliedGroup) {
                for (const id of groupAllowedUncertaintyIds(appliedGroup)) {
                    allowedUncertainty.add(id);
                }
            }
        }
        const fallbackSlotId = restored ? (slotIds[0] ?? activeSlotId) : activeSlotId;
        const baseView = input.view ?? this.session.view ?? createDefaultPlotView(fallbackSlotId, activeMetric);
        const view = sanitizePlotView(
            { ...baseView, metric: activeMetric },
            slotIds,
            allowedUncertainty,
            restored ? undefined : activeSlotId
        );
        return freeze({
            epoch,
            draft,
            ...(applied !== undefined ? { applied } : {}),
            ...(appliedGroup !== undefined ? { appliedGroup } : {}),
            activeMetric,
            pendingReadIds: pendingReadIdsForComparison(cd),
            issues: freeze([...input.issues]),
            revision,
            ...(input.notice !== undefined ? { notice: input.notice } : {}),
            comparisonDraft: cd,
            activeSlotId,
            view,
            ...(restored ? { restoredSnapshot: true as const } : {})
        });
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
        const untrustedWithState =
            !trusted &&
            (this.session.applied !== undefined ||
                this.session.appliedGroup !== undefined ||
                this.session.restoredSnapshot === true ||
                !isComparisonDraftEmpty(this.currentComparisonDraft()));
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
        const nextEpoch = this.session.epoch + 1;
        const slotId = this.nextSlotId(nextEpoch);
        this.calculationTickets.clear();
        this.activeReferenceTicket = undefined;
        this.clearPortableImportState();
        this.restoredDraftBaselineFingerprint = undefined;
        this.restoredDraftSlotId = undefined;
        this.slotExtras = new Map([[slotId, this.defaultSlotExtras()]]);
        this.referenceMappingInputs = freeze({ kind: 'points' as const });
        this.appliedDraft = undefined;
        this.appliedGroupDraft = undefined;
        this.appliedActiveSlotId = undefined;
        this.appliedSlotExtras = undefined;
        this.appliedReferenceMappingInputs = undefined;
        const comparisonDraft = createEmptyComparisonDraft(slotId);
        const metric = this.session.activeMetric;
        const nextSession = this.buildSession({
            epoch: nextEpoch,
            comparisonDraft,
            activeSlotId: slotId,
            applied: undefined,
            appliedGroup: undefined,
            activeMetric: metric,
            revision: this.session.revision,
            issues: freeze([] as Issue[]),
            ...(message !== undefined ? { notice: message } : {}),
            view: createDefaultPlotView(slotId, metric),
            restoredSnapshot: false
        });
        this.session = nextSession;
        this.syncLegacyActiveFields();
        this.refreshView();
        if (notify) {
            this.emit();
            if (message && hadState) {
                this.notifyNotice(message, 'warning');
            }
        }
    }

    private hasReferenceState(): boolean {
        return (
            this.session.applied !== undefined ||
            this.session.appliedGroup !== undefined ||
            this.session.pendingReadIds.length > 0 ||
            !isComparisonDraftEmpty(this.currentComparisonDraft())
        );
    }

    private computeView(): ReferenceSessionView {
        const validation = this.computeValidationState();
        const validationIssues = validation.issues;
        const cd = this.currentComparisonDraft();
        const activeSlotId = this.currentActiveSlotId();
        const applied = this.session.applied;
        const currentFingerprint =
            this.session.comparisonDraft !== undefined
                ? computeComparisonDraftFingerprint(cd)
                : computeDraftFingerprint(this.session.draft);
        const restoredBaseline =
            this.session.restoredSnapshot === true
                ? (this.restoredDraftBaselineFingerprint ?? applied?.draftFingerprint)
                : applied?.draftFingerprint;
        const diverged = applied !== undefined && restoredBaseline !== undefined && currentFingerprint !== restoredBaseline;
        const pending = freeze({
            reference: cd.reference.pendingReadId !== undefined,
            calculation: cd.calculations.some((candidate) => candidate.side.pendingReadId !== undefined)
        });
        const canApply =
            !this.disposed &&
            this.lastTrusted &&
            this.session.pendingReadIds.length === 0 &&
            cd.reference.pendingReadId === undefined &&
            cd.calculations.every((candidate) => candidate.side.pendingReadId === undefined) &&
            validationIssues.length === 0;
        const slotIds = freeze(cd.calculations.map((candidate) => candidate.slotId));
        const slotPending: Record<string, boolean> = {};
        for (const candidate of cd.calculations) {
            slotPending[candidate.slotId] = candidate.side.pendingReadId !== undefined;
        }
        const mergedSlotIssues: Record<string, readonly Issue[]> = {};
        for (const [slotId, list] of Object.entries(validation.slotIssues)) {
            mergedSlotIssues[slotId] = [...list];
        }
        for (const entry of this.session.issues) {
            const slotId = (entry as GroupIssue).slotId;
            if (slotId === undefined || mergedSlotIssues[slotId] === undefined) {
                continue;
            }
            const list = mergedSlotIssues[slotId] as Issue[];
            if (!list.some((existing) => existing.code === entry.code && existing.row === entry.row && existing.column === entry.column)) {
                list.push(entry);
            }
        }
        const slotIssues: Record<string, readonly Issue[]> = {};
        for (const [slotId, list] of Object.entries(mergedSlotIssues)) {
            slotIssues[slotId] = freeze(list);
        }
        const slotDetails: Record<string, CalculationSlotDetails> = {};
        for (const candidate of cd.calculations) {
            const extras = this.getSlotExtras(candidate.slotId);
            slotDetails[candidate.slotId] = deepFreeze(
                deepClonePlain({
                    ...(extras.calculationPreview ? { preview: extras.calculationPreview } : {}),
                    constraints: extras.calculationConstraints,
                    hintsConflicts: extras.hintsConflicts,
                    mappingInputs: extras.mappingInputs
                })
            ) as CalculationSlotDetails;
        }
        const viewSlotId =
            this.session.restoredSnapshot === true ? (this.session.appliedGroup?.members[0]?.slotId ?? activeSlotId) : activeSlotId;
        const view = this.session.view ?? createDefaultPlotView(viewSlotId, this.session.activeMetric);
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
            hintsConflicts: this.hintsConflicts,
            slotIds,
            activeSlotId,
            slotPending: freeze(slotPending),
            slotIssues: freeze(slotIssues),
            slotDetails: freeze(slotDetails),
            comparisonDraft: cd,
            ...(this.session.appliedGroup ? { appliedGroup: this.session.appliedGroup } : {}),
            view,
            restoredSnapshot: this.session.restoredSnapshot === true
        });
    }

    private refreshView(): void {
        this.view = this.computeView();
    }

    private commitSession(nextSession: Session, notify = true): void {
        this.clearPortableImportState();
        this.session = nextSession;
        this.syncLegacyActiveFields();
        this.refreshView();
        if (notify) {
            this.emit();
        }
    }

    private updateSide(role: Role, updater: (side: SideDraft) => SideDraft, notify = true, slotId?: string): boolean {
        const cd = this.currentComparisonDraft();
        const resolved = role === 'reference' ? undefined : this.resolveCalculationSlot(slotId);
        if (role === 'calculation' && resolved === undefined) {
            return false;
        }
        const current = role === 'reference' ? cd.reference : this.sideFor('calculation', resolved);
        if (!current) {
            return false;
        }
        const nextSide = updater(current);
        const nextDraft = this.replaceSide(cd, role, nextSide, resolved);
        const nextSession = this.buildSession({
            comparisonDraft: nextDraft,
            activeSlotId: this.currentActiveSlotId(),
            issues: this.session.issues
        });
        this.commitSession(nextSession, notify);
        return true;
    }

    private setIssuesAndNotice(
        role: Role,
        issues: readonly Issue[],
        notice: string | undefined,
        clearPendingTicket?: string,
        slotId?: string
    ): void {
        let cd = this.currentComparisonDraft();
        if (clearPendingTicket !== undefined) {
            if (role === 'reference') {
                if (cd.reference.pendingReadId === clearPendingTicket) {
                    cd = this.replaceSide(cd, 'reference', stripPendingSide(cd.reference));
                }
            } else {
                const resolved = this.resolveCalculationSlot(slotId);
                if (resolved !== undefined) {
                    const side = this.sideFor('calculation', resolved);
                    if (side?.pendingReadId === clearPendingTicket) {
                        cd = this.replaceCandidateSide(cd, resolved, stripPendingSide(side));
                    }
                }
            }
        }
        const nextSession = this.buildSession({
            comparisonDraft: cd,
            activeSlotId: this.currentActiveSlotId(),
            issues,
            ...(notice !== undefined ? { notice } : {})
        });
        this.commitSession(nextSession);
    }

    private validationForSide(role: Role, issues: Issue[], slotId?: string): void {
        const side = this.sideFor(role, slotId);
        if (!side) {
            return;
        }
        const resolvedSlot = role === 'calculation' ? (slotId ?? this.currentActiveSlotId()) : undefined;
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
                            this.mappingInputsFor(role, resolvedSlot).kind === 'bins'
                                ? 'Map low, high and y columns.'
                                : 'Map x and y columns.'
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
            const preview = resolvedSlot !== undefined ? this.previewFor(resolvedSlot) : undefined;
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

        const uncertaintyMapped = this.uncertaintyMappedForSide(role, resolvedSlot);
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
        if (role === 'calculation' && resolvedSlot !== undefined) {
            for (const [field, constrained] of Object.entries(this.constraintsFor(resolvedSlot) as Record<string, string>)) {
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

    private computeValidationState(): {
        readonly issues: readonly Issue[];
        readonly slotIssues: Readonly<Record<string, readonly Issue[]>>;
    } {
        const cd = this.currentComparisonDraft();
        const referenceIssues: Issue[] = [];
        this.validationForSide('reference', referenceIssues);
        const duplicates = identicalGroupSourceIssues(cd.reference, cd.calculations).map((entry) => {
            if (entry.slotId === undefined && cd.calculations.length === 1) {
                return annotateIssue(entry, cd.calculations[0].slotId, { appendContext: false });
            }
            return entry;
        });
        const slotIssueLists = new Map<string, Issue[]>();
        for (const candidate of cd.calculations) {
            slotIssueLists.set(candidate.slotId, []);
        }
        const calculationIssues: Issue[] = [];
        for (const candidate of cd.calculations) {
            const raw: Issue[] = [];
            this.validationForSide('calculation', raw, candidate.slotId);
            const tagged = raw.map((entry) => annotateIssue(entry, candidate.slotId, { appendContext: false }));
            slotIssueLists.get(candidate.slotId)?.push(...tagged);
            calculationIssues.push(...tagged);
        }
        for (const duplicate of duplicates) {
            if (duplicate.slotId !== undefined) {
                slotIssueLists.get(duplicate.slotId)?.push(duplicate);
            }
        }
        const combined: Issue[] = [...duplicates, ...referenceIssues, ...calculationIssues];
        const slotIssues: Record<string, readonly Issue[]> = {};
        for (const [slotId, list] of slotIssueLists.entries()) {
            slotIssues[slotId] = freeze(list);
        }
        return {
            issues: freeze(combined),
            slotIssues: freeze(slotIssues)
        };
    }

    private computeValidationIssues(): readonly Issue[] {
        return this.computeValidationState().issues;
    }

    private uncertaintyMappedForSide(role: Role, slotId?: string): boolean {
        const side = this.sideFor(role, slotId);
        if (!side) {
            return false;
        }
        if (side.source.kind === 'csv') {
            return side.mapping?.u !== undefined;
        }
        if (role === 'calculation' && (side.source.kind === 'pin' || side.source.kind === 'output')) {
            const resolved = slotId ?? this.currentActiveSlotId();
            return this.previewFor(resolved)?.u !== undefined;
        }
        return false;
    }

    private lockedMeaningField(role: Role, field: keyof MeaningDraft, slotId?: string): string | undefined {
        if (role !== 'calculation') {
            return undefined;
        }
        const resolved = slotId ?? this.currentActiveSlotId();
        const constrained = (this.constraintsFor(resolved) as Partial<Meaning>)[field];
        return typeof constrained === 'string' && constrained.length > 0 ? constrained : undefined;
    }

    private nextSourceId(): string {
        for (let attempt = 0; attempt < 64; attempt += 1) {
            const id = this.nextIdFactory();
            if (!this.restoredIssuedIds.has(id)) {
                return id;
            }
        }
        this.sourceCounter += 1;
        return `source-${this.now()}-${this.sourceCounter}`;
    }

    private clearCalculationExtras(slotId?: string): void {
        const resolved = slotId ?? this.currentActiveSlotId();
        if (!resolved) {
            return;
        }
        this.slotExtras.set(resolved, this.defaultSlotExtras());
    }

    private cancelReferenceTicket(): string | undefined {
        const ticket = this.activeReferenceTicket;
        if (!ticket) {
            return undefined;
        }
        this.activeReferenceTicket = undefined;
        return ticket.id;
    }

    private cancelCalculationTicket(slotId: string): string | undefined {
        const ticket = this.calculationTickets.get(slotId);
        if (!ticket) {
            return undefined;
        }
        this.calculationTickets.delete(slotId);
        return ticket.id;
    }

    async chooseCsv(
        role: Role,
        file: LocalFileLike,
        options: { readonly leadingComments?: boolean } = {},
        slotId?: string
    ): Promise<boolean> {
        this.syncHostState(true);
        if (this.disposed) {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
            return false;
        }
        if (!this.lastTrusted) {
            const message = 'Workspace trust is required before reading a local CSV file.';
            const issues = freeze([annotateIssue(issue(role, 'untrusted', message), targetSlot)]);
            this.setIssuesAndNotice(role, issues, message, undefined, targetSlot);
            this.notifyNotice(message, 'warning');
            return false;
        }
        const cdBefore = this.currentComparisonDraft();
        const side = role === 'reference' ? cdBefore.reference : this.sideFor('calculation', targetSlot);
        if (!side) {
            return false;
        }
        const leading = typeof options.leadingComments === 'boolean' ? options.leadingComments : side.leadingComments;
        this.requestCounters[role] += 1;
        const ticket: ReadTicket = freeze({
            epoch: this.session.epoch,
            role,
            request: this.requestCounters[role],
            id:
                role === 'reference'
                    ? `${this.session.epoch}:reference:${this.requestCounters.reference}`
                    : `${this.session.epoch}:calculation:${targetSlot}:${this.requestCounters.calculation}`,
            ...(targetSlot !== undefined ? { slotId: targetSlot } : {})
        });
        if (role === 'reference') {
            this.activeReferenceTicket = ticket;
        } else if (targetSlot !== undefined) {
            this.calculationTickets.set(targetSlot, ticket);
        }
        const pendingSide = freeze({ ...stripPendingSide(side), pendingReadId: ticket.id }) as SideDraft;
        const cdPending = this.replaceSide(cdBefore, role, pendingSide, targetSlot);
        this.commitSession(
            this.buildSession({
                comparisonDraft: cdPending,
                activeSlotId: this.currentActiveSlotId(),
                issues: freeze([] as Issue[])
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
        if (this.disposed || this.session.epoch !== ticket.epoch) {
            return false;
        }
        if (role === 'reference') {
            if (this.activeReferenceTicket !== ticket) {
                return false;
            }
            this.activeReferenceTicket = undefined;
        } else if (targetSlot !== undefined) {
            if (this.calculationTickets.get(targetSlot) !== ticket) {
                return false;
            }
            this.calculationTickets.delete(targetSlot);
        }
        const cdAfter = this.currentComparisonDraft();
        const currentSide = role === 'reference' ? cdAfter.reference : this.sideFor('calculation', targetSlot);
        if (!currentSide || currentSide.pendingReadId !== ticket.id) {
            return false;
        }
        if (!outcome.ok) {
            const hadPrior = currentSide.source.kind !== '' || currentSide.parsed !== undefined || currentSide.sourceRef !== undefined;
            const baseNotice = outcome.error.message;
            const notice = hadPrior ? `${baseNotice} The previous selection was kept.` : baseNotice;
            const issues = freeze(
                sourceErrorIssues(role, outcome.error).map((entry) => annotateIssue(entry, targetSlot, { appendContext: false }))
            );
            const cdFailure = this.replaceSide(cdAfter, role, stripPendingSide(currentSide), targetSlot);
            this.commitSession(
                this.buildSession({
                    comparisonDraft: cdFailure,
                    activeSlotId: this.currentActiveSlotId(),
                    issues,
                    notice
                })
            );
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
        const restSide = stripPendingSide(currentSide);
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
        if (role === 'reference') {
            this.referenceMappingInputs = freeze({ kind: 'points' as const });
        } else if (targetSlot !== undefined) {
            this.clearCalculationExtras(targetSlot);
            this.setMappingInputsFor('calculation', freeze({ kind: 'points' as const }), targetSlot);
        }
        const notice = digestAvailable ? undefined : REFERENCE_DIGEST_UNAVAILABLE_MESSAGE;
        const cdSuccess = this.replaceSide(cdAfter, role, nextSide, targetSlot);
        this.commitSession(
            this.buildSession({
                comparisonDraft: cdSuccess,
                activeSlotId: this.currentActiveSlotId(),
                issues: freeze([] as Issue[]),
                ...(notice !== undefined ? { notice } : {})
            })
        );
        if (notice) {
            this.notifyNotice(notice, 'warning');
        }
        return true;
    }

    selectCalculationRef(ref: SelectedRef, mapping: NotebookMapping, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed) {
            return false;
        }
        const targetSlot = this.resolveCalculationSlot(slotId);
        if (targetSlot === undefined) {
            return false;
        }
        if (!this.lastTrusted) {
            const message = 'Workspace trust is required before choosing a calculation source.';
            const issues = freeze([annotateIssue(issue('calculation', 'untrusted', message), targetSlot)]);
            this.setIssuesAndNotice('calculation', issues, message, undefined, targetSlot);
            this.notifyNotice(message, 'warning');
            return false;
        }
        this.cancelCalculationTicket(targetSlot);
        let baseDraft = this.currentComparisonDraft();
        const initialSide = this.sideFor('calculation', targetSlot);
        if (!initialSide) {
            return false;
        }
        baseDraft = this.replaceCandidateSide(baseDraft, targetSlot, stripPendingSide(initialSide));
        const reject = (code: string, message: string): false => {
            const issues = freeze([annotateIssue(issue('calculation', code, message), targetSlot, { appendContext: false })]);
            this.commitSession(
                this.buildSession({
                    comparisonDraft: baseDraft,
                    activeSlotId: this.currentActiveSlotId(),
                    issues,
                    notice: message
                })
            );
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
            const issues = freeze(
                issueFromOutcome('calculation', outcome).map((entry) => annotateIssue(entry, targetSlot, { appendContext: false }))
            );
            const message = issues[0]?.message ?? 'The selected calculation source cannot be used.';
            this.commitSession(
                this.buildSession({
                    comparisonDraft: baseDraft,
                    activeSlotId: this.currentActiveSlotId(),
                    issues,
                    notice: message
                })
            );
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
        const currentSide = this.sideFor('calculation', targetSlot) ?? initialSide;
        const source: SourceDraft = freeze({
            id: this.nextSourceId(),
            kind: ref.kind,
            label,
            run,
            evidence: currentSide.source.evidence,
            citation: currentSide.source.citation,
            note: currentSide.source.note,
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
        this.setSlotExtras(targetSlot, {
            mappingInputs: freeze({ kind: 'points' as const }),
            calculationPreview: preview,
            calculationConstraints: constraints,
            hintsConflicts: derived.conflicts
        });
        const notice =
            derived.conflicts.length > 0
                ? 'Some source metadata suggestions conflict with locked source metadata. ' +
                  'Kept the locked values; review and confirm the metadata.'
                : undefined;
        const nextDraft = this.replaceCandidateSide(baseDraft, targetSlot, nextSide);
        this.commitSession(
            this.buildSession({
                comparisonDraft: nextDraft,
                activeSlotId: this.currentActiveSlotId(),
                issues: freeze([] as Issue[]),
                ...(notice !== undefined ? { notice } : {})
            })
        );
        if (notice) {
            this.notifyNotice(notice, 'warning');
        }
        return true;
    }

    selectCalculationCsvRoute(slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed) {
            return false;
        }
        const targetSlot = this.resolveCalculationSlot(slotId);
        if (targetSlot === undefined) {
            return false;
        }
        if (!this.lastTrusted) {
            return false;
        }
        const side = this.sideFor('calculation', targetSlot);
        if (!side) {
            return false;
        }
        if (side.source.kind === '' || side.source.kind === 'csv') {
            return true;
        }
        this.cancelCalculationTicket(targetSlot);
        const evidence = side.source.evidence;
        const nextSide: SideDraft = freeze({
            source: freeze({ ...createEmptySourceDraft(''), evidence }),
            meaning: freezeMeaningDraft(createEmptyMeaningDraft()),
            transformations: '',
            leadingComments: side.leadingComments,
            confirmed: false
        });
        this.clearCalculationExtras(targetSlot);
        this.setMappingInputsFor('calculation', freeze({ kind: 'points' as const }), targetSlot);
        const nextDraft = this.replaceCandidateSide(this.currentComparisonDraft(), targetSlot, nextSide);
        this.commitSession(
            this.buildSession({
                comparisonDraft: nextDraft,
                activeSlotId: this.currentActiveSlotId(),
                issues: freeze([] as Issue[])
            })
        );
        return true;
    }

    clearCalculationSource(slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const targetSlot = this.resolveCalculationSlot(slotId);
        if (targetSlot === undefined) {
            return false;
        }
        const side = this.sideFor('calculation', targetSlot);
        if (!side) {
            return false;
        }
        this.cancelCalculationTicket(targetSlot);
        const nextSide: SideDraft = freeze({
            source: freeze({ ...createEmptySourceDraft(''), evidence: side.source.evidence }),
            meaning: freezeMeaningDraft(createEmptyMeaningDraft()),
            transformations: '',
            leadingComments: side.leadingComments,
            confirmed: false
        });
        this.clearCalculationExtras(targetSlot);
        this.setMappingInputsFor('calculation', freeze({ kind: 'points' as const }), targetSlot);
        const nextDraft = this.replaceCandidateSide(this.currentComparisonDraft(), targetSlot, nextSide);
        this.commitSession(
            this.buildSession({
                comparisonDraft: nextDraft,
                activeSlotId: this.currentActiveSlotId(),
                issues: freeze([] as Issue[])
            })
        );
        return true;
    }

    setGridKind(role: Role, kind: MappingGridKind, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        if (kind !== 'points' && kind !== 'bins') {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
            return false;
        }
        const side = this.sideFor(role, targetSlot);
        if (!side || side.source.kind !== 'csv' || !side.parsed) {
            return false;
        }
        const inputs = this.mappingInputsFor(role, targetSlot);
        if (inputs.kind === kind && side.mapping?.kind === kind) {
            return true;
        }
        this.setMappingInputsFor(role, freeze({ kind }), targetSlot);
        this.updateSide(role, (current) => freeze({ ...current, mapping: undefined, confirmed: false }), false, targetSlot);
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
        return true;
    }

    setMapping(role: Role, mapping: Mapping | undefined, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
            return false;
        }
        const side = this.sideFor(role, targetSlot);
        if (!side || side.source.kind !== 'csv' || !side.parsed) {
            return false;
        }
        const inputs = this.mappingInputsFor(role, targetSlot);
        if (!mapping) {
            this.setMappingInputsFor(role, freeze({ kind: inputs.kind }), targetSlot);
            this.updateSide(role, (current) => freeze({ ...current, mapping: undefined, confirmed: false }), false, targetSlot);
            this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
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
        this.setMappingInputsFor(role, mappingInputsFromMapping(frozenMapping, inputs.kind), targetSlot);
        this.updateSide(role, (current) => freeze({ ...current, mapping: frozenMapping, confirmed: false }), false, targetSlot);
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
        return true;
    }

    setMappingField(role: Role, field: MappingField, column: number | undefined, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
            return false;
        }
        const side = this.sideFor(role, targetSlot);
        if (!side || side.source.kind !== 'csv' || !side.parsed) {
            return false;
        }
        const inputs = this.mappingInputsFor(role, targetSlot);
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
        this.setMappingInputsFor(role, nextInputs as unknown as MappingInputs, targetSlot);
        const frozenMapping = mapping ? cloneMapping(mapping) : undefined;
        this.updateSide(
            role,
            (current) =>
                freeze({
                    ...current,
                    ...(frozenMapping ? { mapping: frozenMapping } : { mapping: undefined }),
                    confirmed: false
                }),
            false,
            targetSlot
        );
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
        return true;
    }

    setMeaning(role: Role, patch: Partial<MeaningDraft>, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
            return false;
        }
        const side = this.sideFor(role, targetSlot);
        if (!side) {
            return false;
        }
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
            const locked = this.lockedMeaningField(role, key as keyof MeaningDraft, targetSlot);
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
            false,
            targetSlot
        );
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
        return true;
    }

    setMeaningField(role: Role, field: keyof MeaningDraft, value: string, slotId?: string): boolean {
        if (!MEANING_FIELDS.includes(field)) {
            return false;
        }
        return this.setMeaning(role, { [field]: value } as Partial<MeaningDraft>, slotId);
    }

    setSampling(role: Role, sampling: Sampling | '', slotId?: string): boolean {
        return this.setMeaningField(role, 'sampling', sampling, slotId);
    }

    setEvidence(role: Role, evidence: Evidence | CalculationEvidence | '', slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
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
            false,
            targetSlot
        );
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
        return true;
    }

    setSourceLabel(role: Role, label: string, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || typeof label !== 'string') {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
            return false;
        }
        const side = this.sideFor(role, targetSlot);
        if (!side || !side.source.kind) {
            return false;
        }
        this.updateSide(
            role,
            (current) =>
                freeze({
                    ...current,
                    source: freeze({ ...current.source, label }),
                    confirmed: false
                }),
            false,
            targetSlot
        );
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
        return true;
    }

    setCitation(role: Role, citation: string, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || typeof citation !== 'string') {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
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
            false,
            targetSlot
        );
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
        return true;
    }

    setNote(role: Role, note: string, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || typeof note !== 'string') {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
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
            false,
            targetSlot
        );
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
        return true;
    }

    setTransformations(role: Role, transformations: string, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || typeof transformations !== 'string') {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
            return false;
        }
        this.updateSide(role, (side) => freeze({ ...side, transformations, confirmed: false }), false, targetSlot);
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
        return true;
    }

    setLeadingComments(role: Role, enabled: boolean, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
            return false;
        }
        const side = this.sideFor(role, targetSlot);
        if (!side) {
            return false;
        }
        if (role === 'calculation' && (side.source.kind === 'pin' || side.source.kind === 'output')) {
            return false;
        }
        if (side.pendingReadId !== undefined) {
            return false;
        }
        if (side.source.kind === 'csv' && side.parsed !== undefined) {
            const message = 'Set the leading # comment option before choosing a CSV file.';
            this.setIssuesAndNotice(
                role,
                freeze([annotateIssue(issue(role, 'leading-comments-locked', message), targetSlot)]),
                message,
                undefined,
                targetSlot
            );
            this.notifyNotice(message, 'warning');
            return false;
        }
        this.updateSide(role, (current) => freeze({ ...current, leadingComments: enabled === true, confirmed: false }), false, targetSlot);
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
        return true;
    }

    confirm(role: Role, confirmed: boolean, slotId?: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        const targetSlot = role === 'calculation' ? this.resolveCalculationSlot(slotId) : undefined;
        if (role === 'calculation' && targetSlot === undefined) {
            return false;
        }
        this.updateSide(role, (side) => freeze({ ...side, confirmed: confirmed === true }), false, targetSlot);
        this.setIssuesAndNotice(role, freeze([]), undefined, undefined, targetSlot);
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
            const cd = this.currentComparisonDraft();
            const fallbackSlotId =
                this.session.restoredSnapshot === true
                    ? (this.session.appliedGroup?.members[0]?.slotId ?? this.currentActiveSlotId())
                    : this.currentActiveSlotId();
            const currentView = this.session.view ?? createDefaultPlotView(fallbackSlotId, metric);
            this.commitSession(
                this.buildSession({
                    comparisonDraft: cd,
                    activeSlotId: this.currentActiveSlotId(),
                    activeMetric: metric,
                    applied: this.session.applied,
                    appliedGroup: this.session.appliedGroup,
                    issues: this.session.issues,
                    ...(this.session.notice !== undefined ? { notice: this.session.notice } : {}),
                    view: freeze({ ...currentView, metric })
                })
            );
        }
        return true;
    }

    getPlotView(): PlotView {
        this.getSnapshot();
        const active =
            this.session.restoredSnapshot === true
                ? (this.session.appliedGroup?.members[0]?.slotId ?? this.currentActiveSlotId())
                : this.currentActiveSlotId();
        return this.session.view ?? createDefaultPlotView(active, this.session.activeMetric);
    }

    setPlotView(next: PlotView): PlotViewUpdateResult {
        this.syncHostState(true);
        if (this.disposed) {
            return freeze({ ok: false, message: 'The reference session is closed.' });
        }
        if (!this.lastTrusted) {
            return freeze({ ok: false, message: 'Workspace trust is required to change the plot view.' });
        }
        const cd = this.currentComparisonDraft();
        const appliedGroup = this.session.appliedGroup;
        const restoredGroup = this.session.restoredSnapshot === true ? appliedGroup : undefined;
        const draftSlotIds = cd.calculations.map((candidate) => candidate.slotId);
        const appliedSlotIds = appliedGroup ? appliedGroup.members.map((member) => member.slotId) : [];
        const slotIds = restoredGroup ? appliedSlotIds : [...draftSlotIds, ...appliedSlotIds.filter((id) => !draftSlotIds.includes(id))];
        const allowedUncertainty = new Set<string>();
        if (restoredGroup) {
            for (const id of groupAllowedUncertaintyIds(restoredGroup)) {
                allowedUncertainty.add(id);
            }
        } else {
            for (const id of this.suppliedUncertaintyIds(cd)) {
                allowedUncertainty.add(id);
            }
            if (appliedGroup) {
                for (const id of groupAllowedUncertaintyIds(appliedGroup)) {
                    allowedUncertainty.add(id);
                }
            }
        }
        const validation = validatePlotViewShape(next, slotIds, allowedUncertainty);
        if (!validation.ok) {
            return freeze({ ok: false, message: validation.message });
        }
        const validView = validation.value;
        const currentView = this.getPlotView();
        const draftOnlySlotIds = restoredGroup ? [] : draftSlotIds.filter((id) => !appliedSlotIds.includes(id));
        const mergedView: PlotView =
            draftOnlySlotIds.length === 0
                ? validView
                : freeze({
                      ...validView,
                      visibleIds: freeze([
                          ...validView.visibleIds,
                          ...draftOnlySlotIds.filter((id) => currentView.visibleIds.includes(id) && !validView.visibleIds.includes(id))
                      ]),
                      uncertaintyIds: freeze([
                          ...validView.uncertaintyIds,
                          ...draftOnlySlotIds.filter(
                              (id) => currentView.uncertaintyIds.includes(id) && !validView.uncertaintyIds.includes(id)
                          )
                      ])
                  });
        const scaleGroup = restoredGroup ?? appliedGroup;
        if (scaleGroup) {
            const scaleValidation = validatePlotViewScales(
                { x: mergedView.x, overlay: mergedView.overlay, derived: mergedView.derived },
                buildAppliedGroupScaleSamples(scaleGroup, mergedView.metric, mergedView.uncertaintyIds)
            );
            if (!scaleValidation.ok) {
                return freeze({
                    ok: false,
                    message:
                        scaleValidation.first?.message ??
                        (restoredGroup
                            ? 'The plot view scales do not accept the restored data.'
                            : 'The plot view scales do not accept the displayed data.')
                });
            }
        }
        if (plotViewKey(currentView) === plotViewKey(mergedView)) {
            return freeze({ ok: true });
        }
        const draftActiveSlotId = this.currentActiveSlotId();
        const draftActiveIsDraftOnly = !restoredGroup && appliedGroup !== undefined && !appliedSlotIds.includes(draftActiveSlotId);
        const nextActiveSlotId =
            restoredGroup || draftActiveIsDraftOnly
                ? draftActiveSlotId
                : draftSlotIds.includes(mergedView.activeId)
                  ? mergedView.activeId
                  : draftActiveSlotId;
        const activePair = restoredGroup ? (pairAt(restoredGroup, mergedView.activeId) ?? this.session.applied) : this.session.applied;
        this.commitSession(
            this.buildSession({
                comparisonDraft: cd,
                activeSlotId: nextActiveSlotId,
                activeMetric: mergedView.metric,
                applied: activePair,
                appliedGroup: this.session.appliedGroup,
                issues: this.session.issues,
                ...(this.session.notice !== undefined ? { notice: this.session.notice } : {}),
                view: mergedView,
                ...(restoredGroup ? { restoredSnapshot: true } : {})
            })
        );
        return freeze({ ok: true });
    }

    capturePortableSave(): Outcome<PortableSaveCapture> {
        this.syncHostState(true);
        if (this.disposed) {
            return portableOutcomeFailure('disposed', 'The reference session is closed; the displayed comparison cannot be saved.');
        }
        if (!this.lastTrusted) {
            return portableOutcomeFailure('untrusted', 'Workspace trust is required before saving a comparison snapshot.');
        }
        const group = this.session.appliedGroup;
        if (!group || !this.session.applied) {
            return portableOutcomeFailure('portable-save-unavailable', 'Apply a reference comparison before saving a snapshot.');
        }
        const rawView = this.session.view;
        const view = rawView ? appliedGroupViewForCapture(group, rawView) : undefined;
        const problem = validateAppliedGroupView(group, view);
        if (problem || !view) {
            return portableOutcomeFailure('portable-save-unavailable', problem ?? 'The displayed comparison view is not available.');
        }
        const epoch = this.session.epoch;
        const workspaceId = this.lastWorkspaceId;
        const groupRevision = group.revision;
        const viewKey = plotViewKey(view);
        const stillCurrent = (): boolean => {
            try {
                if (this.disposed) {
                    return false;
                }
                if (!this.readTrusted()) {
                    return false;
                }
                if (this.readWorkspaceId() !== workspaceId) {
                    return false;
                }
                if (this.session.epoch !== epoch) {
                    return false;
                }
                if (this.session.appliedGroup !== group || this.session.appliedGroup.revision !== groupRevision) {
                    return false;
                }
                if (this.session.applied === undefined) {
                    return false;
                }
                const currentRawView = this.session.view;
                const currentView = currentRawView ? appliedGroupViewForCapture(group, currentRawView) : undefined;
                if (!currentView || plotViewKey(currentView) !== viewKey) {
                    return false;
                }
                return true;
            } catch {
                return false;
            }
        };
        return freeze({
            ok: true as const,
            value: freeze({ group, view, stillCurrent })
        });
    }

    encodePortableSave(options: { readonly applicationVersion?: string } = {}): Outcome<PortableSaveEncoding> {
        const captured = this.capturePortableSave();
        if (!captured.ok) {
            return captured;
        }
        const encoded = encodeComparisonSession(captured.value.group, captured.value.view, options);
        if (!encoded.ok) {
            return freeze({ ok: false as const, issues: encoded.issues, omitted: encoded.omitted });
        }
        return freeze({
            ok: true as const,
            value: freeze({
                text: encoded.value.text,
                bytes: encoded.value.bytes,
                filename: encoded.value.filename,
                stillCurrent: captured.value.stillCurrent
            })
        });
    }

    beginPortableImport(): Outcome<{ readonly ticket: number }> {
        this.syncHostState(true);
        if (this.disposed) {
            return portableOutcomeFailure('disposed', 'The reference session is closed; comparison snapshots cannot be opened.');
        }
        if (!this.lastTrusted) {
            return portableOutcomeFailure('untrusted', 'Workspace trust is required to open a comparison snapshot.');
        }
        this.portableTicketCounter += 1;
        const ticket = this.portableTicketCounter;
        this.activePortableTicket = freeze({ ticket, snapshot: this.portableStateSnapshot() });
        this.portableCandidate = undefined;
        return freeze({ ok: true as const, value: freeze({ ticket }) });
    }

    cancelPortableImport(ticket?: number): void {
        if (ticket === undefined) {
            this.clearPortableImportState();
            return;
        }
        if (this.activePortableTicket?.ticket === ticket) {
            this.activePortableTicket = undefined;
        }
        if (this.portableCandidate?.ticket === ticket) {
            this.portableCandidate = undefined;
        }
    }

    previewPortableImport(ticket: number, input: string | Uint8Array): Outcome<PortableImportPreview> {
        this.syncHostState(true);
        if (this.disposed) {
            return portableOutcomeFailure('disposed', 'The reference session is closed; comparison snapshots cannot be opened.');
        }
        if (!this.lastTrusted) {
            return portableOutcomeFailure('untrusted', 'Workspace trust is required to open a comparison snapshot.');
        }
        const active = this.activePortableTicket;
        if (!active || active.ticket !== ticket || !this.portableTicketIsCurrent(ticket)) {
            if (active && active.ticket === ticket) {
                this.clearPortableImportState();
            }
            return portableOutcomeFailure(
                'portable-import-stale',
                'The comparison import ticket is stale or cancelled. Choose the file again.'
            );
        }
        if (this.portableCandidate?.ticket === ticket) {
            this.portableCandidate = undefined;
        }
        let decodedOutcome: Outcome<DecodedComparisonSession>;
        try {
            decodedOutcome = decodeComparisonSession(input, {
                nextId: () => this.nextPortableRestoredId(),
                revision: this.session.revision + 1
            });
        } catch {
            return portableOutcomeFailure('portable-import-invalid', 'The comparison file could not be decoded.');
        }
        if (!decodedOutcome.ok) {
            return freeze({ ok: false as const, issues: decodedOutcome.issues, omitted: decodedOutcome.omitted });
        }
        if (!this.portableTicketIsCurrent(ticket)) {
            if (this.activePortableTicket?.ticket === ticket) {
                this.clearPortableImportState();
            }
            return portableOutcomeFailure(
                'portable-import-stale',
                'The comparison session changed while the file was being read. Choose the file again.'
            );
        }
        this.portableCommitCounter += 1;
        const commitToken = this.portableCommitCounter;
        const decoded = decodedOutcome.value;
        this.portableCandidate = freeze({ ticket, commitToken, decoded });
        return freeze({
            ok: true as const,
            value: freeze({ decoded, preview: decoded.preview, commitToken })
        });
    }

    commitPortableImport(ticket: number, commitToken: number): Outcome<PortableImportCommit> {
        this.syncHostState(true);
        if (this.disposed) {
            return portableOutcomeFailure('disposed', 'The reference session is closed; comparison snapshots cannot be opened.');
        }
        if (!this.lastTrusted) {
            return portableOutcomeFailure('untrusted', 'Workspace trust is required to open a comparison snapshot.');
        }
        const active = this.activePortableTicket;
        if (!active || active.ticket !== ticket || !this.portableTicketIsCurrent(ticket)) {
            if (active && active.ticket === ticket) {
                this.clearPortableImportState();
            }
            return portableOutcomeFailure(
                'portable-import-stale',
                'The comparison import ticket is stale or cancelled. Choose the file again.'
            );
        }
        const candidate = this.portableCandidate;
        if (!candidate || candidate.ticket !== ticket || candidate.commitToken !== commitToken) {
            return portableOutcomeFailure(
                'portable-import-stale',
                'The comparison snapshot preview is no longer current. Preview the file again before opening.'
            );
        }
        const decoded = candidate.decoded;
        const revision = this.session.revision + 1;
        const restoredGroup =
            decoded.group.revision === revision
                ? decoded.group
                : (deepFreeze(deepClonePlain({ ...decoded.group, revision })) as AppliedGroup);
        const view = decoded.view;
        const legacyApplied = pairAt(restoredGroup, view.activeId) ?? pairAt(restoredGroup, restoredGroup.members[0].slotId);
        if (!legacyApplied) {
            return portableOutcomeFailure('portable-import-invalid', 'The restored comparison snapshot has no applied calculation.');
        }
        this.cancelReferenceTicket();
        this.calculationTickets.clear();
        this.clearPortableImportState();
        this.slotExtras = new Map();
        this.referenceMappingInputs = freeze({ kind: 'points' as const });
        this.appliedDraft = undefined;
        this.appliedGroupDraft = undefined;
        this.appliedActiveSlotId = undefined;
        this.appliedSlotExtras = undefined;
        this.appliedReferenceMappingInputs = undefined;
        const draftSlotId = this.nextFreshRestoredDraftSlotId(restoredGroup);
        const comparisonDraft = createEmptyComparisonDraft(draftSlotId);
        this.slotExtras.set(draftSlotId, this.defaultSlotExtras());
        this.restoredDraftBaselineFingerprint = computeComparisonDraftFingerprint(comparisonDraft);
        this.restoredDraftSlotId = draftSlotId;
        const notice =
            `Opened restored snapshot (revision ${revision}). The draft is detached; choose local files or outputs and confirm metadata ` +
            'to start a new comparison.';
        const nextSession = this.buildSession({
            epoch: this.session.epoch,
            comparisonDraft,
            activeSlotId: draftSlotId,
            applied: legacyApplied,
            appliedGroup: restoredGroup,
            activeMetric: view.metric,
            revision,
            issues: freeze([] as Issue[]),
            notice,
            view,
            restoredSnapshot: true
        });
        this.commitSession(nextSession);
        return freeze({
            ok: true as const,
            value: freeze({ group: restoredGroup, view: nextSession.view ?? view, revision })
        });
    }

    getCalculationSlots(): readonly CalculationSlotView[] {
        this.getSnapshot();
        const cd = this.currentComparisonDraft();
        return freeze(
            cd.calculations.map((candidate) =>
                freeze({
                    slotId: candidate.slotId,
                    draft: candidate.side,
                    pending: candidate.side.pendingReadId !== undefined
                })
            )
        );
    }

    addCalculation(): AddCalculationResult {
        this.syncHostState(true);
        if (this.disposed) {
            return freeze({ ok: false, reason: 'The reference session is closed.' });
        }
        if (!this.lastTrusted) {
            return freeze({ ok: false, reason: 'Workspace trust is required to add a calculation.' });
        }
        const cd = this.currentComparisonDraft();
        if (cd.calculations.length >= REFERENCE_MAX_CALCULATIONS) {
            return freeze({
                ok: false,
                reason: `At most ${REFERENCE_MAX_CALCULATIONS} calculations can be compared with one reference.`
            });
        }
        const slotId = this.nextSlotId();
        const candidate = createEmptyCandidate(slotId);
        const nextDraft = freezeComparisonDraftShallow(
            freeze({
                reference: cd.reference,
                calculations: freeze([...cd.calculations, candidate])
            })
        );
        this.setSlotExtras(slotId, this.defaultSlotExtras());
        const currentView = this.getPlotView();
        const nextView =
            this.session.restoredSnapshot === true
                ? currentView
                : freeze({
                      ...currentView,
                      activeId: slotId,
                      visibleIds: currentView.visibleIds.includes(slotId)
                          ? currentView.visibleIds
                          : freeze([...currentView.visibleIds, slotId])
                  });
        this.commitSession(
            this.buildSession({
                comparisonDraft: nextDraft,
                activeSlotId: slotId,
                applied: this.session.applied,
                appliedGroup: this.session.appliedGroup,
                activeMetric: this.session.activeMetric,
                issues: freeze([] as Issue[]),
                view: nextView
            })
        );
        return freeze({ ok: true, slotId });
    }

    removeCalculation(slotId: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || typeof slotId !== 'string') {
            return false;
        }
        const cd = this.currentComparisonDraft();
        const index = cd.calculations.findIndex((candidate) => candidate.slotId === slotId);
        if (index < 0 || cd.calculations.length <= 1) {
            return false;
        }
        this.cancelCalculationTicket(slotId);
        const remaining = cd.calculations.filter((candidate) => candidate.slotId !== slotId);
        const nextDraft = freezeComparisonDraftShallow(
            freeze({
                reference: cd.reference,
                calculations: freeze(remaining)
            })
        );
        this.slotExtras.delete(slotId);
        const wasActive = this.currentActiveSlotId() === slotId;
        const activeSlotId = wasActive
            ? (remaining[Math.min(index, remaining.length - 1)]?.slotId ?? remaining[0].slotId)
            : this.currentActiveSlotId();
        const currentView = this.getPlotView();
        const remainingIds = new Set(remaining.map((candidate) => candidate.slotId));
        let nextView: PlotView;
        if (this.session.restoredSnapshot === true || this.session.appliedGroup !== undefined) {
            nextView = currentView;
        } else {
            const visible = currentView.visibleIds.filter((id) => remainingIds.has(id));
            if (!visible.includes(activeSlotId)) {
                visible.push(activeSlotId);
            }
            nextView = freeze({
                ...currentView,
                activeId: activeSlotId,
                visibleIds: freeze(visible)
            });
        }
        this.commitSession(
            this.buildSession({
                comparisonDraft: nextDraft,
                activeSlotId,
                applied: this.session.applied,
                appliedGroup: this.session.appliedGroup,
                activeMetric: this.session.activeMetric,
                issues: freeze([] as Issue[]),
                view: nextView
            })
        );
        return true;
    }

    setActiveCalculation(slotId: string): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || typeof slotId !== 'string') {
            return false;
        }
        if (!this.findCandidate(slotId)) {
            return false;
        }
        const currentView = this.getPlotView();
        const restored = this.session.restoredSnapshot === true;
        if (this.currentActiveSlotId() === slotId && (restored || currentView.activeId === slotId)) {
            return true;
        }
        const nextView = restored ? currentView : freeze({ ...currentView, activeId: slotId });
        this.commitSession(
            this.buildSession({
                comparisonDraft: this.currentComparisonDraft(),
                activeSlotId: slotId,
                applied: this.session.applied,
                appliedGroup: this.session.appliedGroup,
                activeMetric: this.session.activeMetric,
                issues: this.session.issues,
                ...(this.session.notice !== undefined ? { notice: this.session.notice } : {}),
                view: nextView
            })
        );
        return true;
    }

    reorderCalculations(order: readonly string[]): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted || !Array.isArray(order)) {
            return false;
        }
        const cd = this.currentComparisonDraft();
        const currentIds = cd.calculations.map((candidate) => candidate.slotId);
        if (order.length !== currentIds.length || new Set(order).size !== order.length) {
            return false;
        }
        const orderSet = new Set(order);
        if (!currentIds.every((id) => orderSet.has(id))) {
            return false;
        }
        if (currentIds.every((id, index) => id === order[index])) {
            return true;
        }
        const byId = new Map(cd.calculations.map((candidate) => [candidate.slotId, candidate]));
        const reordered = order.map((id) => byId.get(id) as Candidate);
        const nextDraft = freezeComparisonDraftShallow(
            freeze({
                reference: cd.reference,
                calculations: freeze(reordered)
            })
        );
        this.commitSession(
            this.buildSession({
                comparisonDraft: nextDraft,
                activeSlotId: this.currentActiveSlotId(),
                applied: this.session.applied,
                appliedGroup: this.session.appliedGroup,
                activeMetric: this.session.activeMetric,
                issues: this.session.issues,
                ...(this.session.notice !== undefined ? { notice: this.session.notice } : {}),
                view: this.getPlotView()
            })
        );
        return true;
    }

    revert(): boolean {
        this.syncHostState(true);
        if (this.disposed || !this.lastTrusted) {
            return false;
        }
        if (this.session.restoredSnapshot === true) {
            const group = this.session.appliedGroup;
            if (!group || !this.session.applied) {
                return false;
            }
            const currentDraft = this.currentComparisonDraft();
            const baseline = this.restoredDraftBaselineFingerprint;
            if (baseline === undefined || computeComparisonDraftFingerprint(currentDraft) === baseline) {
                return false;
            }
            const slotId =
                this.restoredDraftSlotId !== undefined &&
                !this.restoredIssuedIds.has(this.restoredDraftSlotId) &&
                !group.members.some((member) => member.slotId === this.restoredDraftSlotId)
                    ? this.restoredDraftSlotId
                    : this.nextFreshRestoredDraftSlotId(group);
            this.cancelReferenceTicket();
            this.calculationTickets.clear();
            this.slotExtras = new Map([[slotId, this.defaultSlotExtras()]]);
            this.referenceMappingInputs = freeze({ kind: 'points' as const });
            const comparisonDraft = createEmptyComparisonDraft(slotId);
            const nextSession = this.buildSession({
                comparisonDraft,
                activeSlotId: slotId,
                applied: this.session.applied,
                appliedGroup: group,
                activeMetric: this.session.activeMetric,
                issues: freeze([] as Issue[]),
                view: this.getPlotView(),
                notice: 'Reverted to the empty restored draft.',
                restoredSnapshot: true
            });
            this.restoredDraftBaselineFingerprint = computeComparisonDraftFingerprint(comparisonDraft);
            this.restoredDraftSlotId = slotId;
            this.commitSession(nextSession);
            return true;
        }
        if (!this.session.applied || !this.appliedGroupDraft) {
            return false;
        }
        this.cancelReferenceTicket();
        this.calculationTickets.clear();
        const restoredDraft = this.appliedGroupDraft;
        const activeSlotId =
            this.appliedActiveSlotId !== undefined &&
            restoredDraft.calculations.some((candidate) => candidate.slotId === this.appliedActiveSlotId)
                ? this.appliedActiveSlotId
                : restoredDraft.calculations[0].slotId;
        this.slotExtras = new Map();
        for (const candidate of restoredDraft.calculations) {
            const snapshotExtras = this.appliedSlotExtras?.get(candidate.slotId);
            this.slotExtras.set(
                candidate.slotId,
                snapshotExtras ? (deepFreeze(deepClonePlain(snapshotExtras)) as SlotExtras) : this.defaultSlotExtras()
            );
        }
        this.referenceMappingInputs = this.appliedReferenceMappingInputs
            ? freeze({ ...this.appliedReferenceMappingInputs })
            : mappingInputsFromMapping(restoredDraft.reference.mapping, 'points');
        this.appliedDraft = freezeDraft(projectDraft(restoredDraft, activeSlotId));
        const currentView = this.getPlotView();
        const nextView = freeze({ ...currentView, activeId: activeSlotId });
        const nextSession = this.buildSession({
            comparisonDraft: restoredDraft,
            activeSlotId,
            applied: this.session.applied,
            appliedGroup: this.session.appliedGroup,
            activeMetric: this.session.activeMetric,
            issues: freeze([] as Issue[]),
            view: nextView,
            notice: 'Reverted to the applied selection.'
        });
        this.commitSession(nextSession);
        this.refreshAvailability();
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
        const cd = this.currentComparisonDraft();
        const resolver = this.options.resolveCalculation;
        const issues: GroupIssue[] = [];
        let changed = false;
        let firstMessage: string | undefined;
        const nextCandidates: Candidate[] = [];
        for (const candidate of cd.calculations) {
            const slotId = candidate.slotId;
            const side = candidate.side;
            if (side.source.kind !== 'pin' && side.source.kind !== 'output') {
                nextCandidates.push(candidate);
                continue;
            }
            const preview = this.previewFor(slotId);
            const ref = side.sourceRef;
            const mapping = side.notebookMapping;
            const invalidate = (message: string, code: string): void => {
                this.cancelCalculationTicket(slotId);
                this.clearCalculationExtras(slotId);
                this.setMappingInputsFor('calculation', freeze({ kind: 'points' as const }), slotId);
                const nextSide: SideDraft = freeze({
                    source: freeze({ ...createEmptySourceDraft(''), evidence: side.source.evidence }),
                    meaning: freezeMeaningDraft(createEmptyMeaningDraft()),
                    transformations: '',
                    leadingComments: side.leadingComments,
                    confirmed: false
                });
                nextCandidates.push(freeze({ slotId, side: nextSide }));
                const annotated = annotateIssue(issue('calculation', code, message), slotId, {
                    appendContext: true,
                    field: 'source',
                    ...(this.describeCalculationSlot(slotId) !== undefined ? { displayName: this.describeCalculationSlot(slotId) } : {})
                });
                issues.push(annotated);
                if (firstMessage === undefined) {
                    firstMessage = message;
                }
                changed = true;
            };
            if (!preview || !ref || !mapping) {
                invalidate(
                    'The selected calculation source is unavailable. The applied comparison remains as a frozen snapshot.',
                    'calculation-selection-stale'
                );
                continue;
            }
            if (!resolver) {
                invalidate(
                    'Notebook calculation sources are unavailable. The applied comparison remains as a frozen snapshot.',
                    'resolver-unavailable'
                );
                continue;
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
                invalidate(
                    'The selected calculation source could not be revalidated. The applied comparison remains as a frozen snapshot.',
                    'stale-source'
                );
                continue;
            }
            if (!outcome.ok) {
                const outcomeIssues = issueFromOutcome('calculation', outcome);
                const baseMessage = outcomeIssues[0]?.message ?? 'The selected calculation source is no longer available.';
                const message = `${baseMessage} The applied comparison remains as a frozen snapshot.`;
                invalidate(message, outcomeIssues[0]?.code ?? 'stale-source');
                continue;
            }
            const resolved = outcome.value;
            const shapeProblem = validateResolvedShape(resolved);
            if (shapeProblem) {
                invalidate(`${shapeProblem} The applied comparison remains as a frozen snapshot.`, 'invalid-projection');
                continue;
            }
            const constraintResult = validateConstraints(resolved.constraints);
            if (constraintResult.issue) {
                invalidate(
                    `${constraintResult.issue}. Choose a local CSV and enter the metadata explicitly. ` +
                        'The applied comparison remains as a frozen snapshot.',
                    'invalid-constraints'
                );
                continue;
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
                invalidate(
                    'This calculation source changed after it was selected. The applied comparison remains as a frozen snapshot.',
                    'stale-output'
                );
                continue;
            }
            nextCandidates.push(candidate);
        }
        if (!changed) {
            return true;
        }
        const nextDraft = freezeComparisonDraftShallow(
            freeze({
                reference: cd.reference,
                calculations: freeze(nextCandidates)
            })
        );
        this.commitSession(
            this.buildSession({
                comparisonDraft: nextDraft,
                activeSlotId: this.currentActiveSlotId(),
                applied: this.session.applied,
                appliedGroup: this.session.appliedGroup,
                activeMetric: this.session.activeMetric,
                issues: freeze(issues),
                ...(firstMessage !== undefined ? { notice: firstMessage } : {}),
                view: this.getPlotView()
            })
        );
        if (firstMessage !== undefined) {
            this.notifyNotice(firstMessage, 'warning');
        }
        return false;
    }

    private viewForApplyAfterRestore(
        group: AppliedGroup,
        activeSlotId: string
    ): { readonly view: PlotView; readonly notes: readonly string[] } {
        const metric = this.session.activeMetric;
        const previousGroup = this.session.appliedGroup;
        const previousView = this.session.view ?? createDefaultPlotView(group.members[0]?.slotId ?? activeSlotId, metric);
        const newSlotIds = group.members.map((member) => member.slotId);
        const activeId = newSlotIds.includes(activeSlotId) ? activeSlotId : (newSlotIds[0] ?? activeSlotId);
        const visibleIds = freeze([...newSlotIds]);
        const uncertainty: string[] = [];
        if (previousView.uncertaintyIds.includes('reference') && group.reference.absoluteStandardUncertainty !== undefined) {
            uncertainty.push('reference');
        }
        if (previousGroup) {
            for (let index = 0; index < previousGroup.members.length; index += 1) {
                const previousMember = previousGroup.members[index];
                const nextMember = group.members[index];
                if (
                    previousView.uncertaintyIds.includes(previousMember.slotId) &&
                    nextMember?.calculation.absoluteStandardUncertainty !== undefined &&
                    !uncertainty.includes(nextMember.slotId)
                ) {
                    uncertainty.push(nextMember.slotId);
                }
            }
        }
        const uncertaintyIds = freeze(uncertainty);
        const notes: string[] = [];
        const axisLabel = (axis: 'x' | 'overlay' | 'derived'): string =>
            axis === 'x' ? 'X' : axis === 'overlay' ? 'overlay Y' : 'metric Y';
        const checkedScale = (scale: Scale, axis: 'x' | 'overlay' | 'derived'): Scale => {
            const result = validateScaleShape(scale, axis === 'x' ? 'X' : axis === 'overlay' ? 'Overlay Y' : 'Derived Y');
            if (result.ok) {
                return result.value;
            }
            notes.push(`${result.message} Reset ${axisLabel(axis)} axis to linear.`);
            return freeze({ kind: 'linear' as const });
        };
        let x = checkedScale(previousView.x, 'x');
        let overlay = checkedScale(previousView.overlay, 'overlay');
        let derived = checkedScale(previousView.derived, 'derived');
        const scaleValidation = validatePlotViewScales(
            { x, overlay, derived },
            buildAppliedGroupScaleSamples(group, metric, uncertaintyIds)
        );
        if (!scaleValidation.ok) {
            const resetAxes = new Set(scaleValidation.refusals.map((refusal) => refusal.axis));
            if (resetAxes.has('x')) {
                x = freeze({ kind: 'linear' as const });
            }
            if (resetAxes.has('overlay')) {
                overlay = freeze({ kind: 'linear' as const });
            }
            if (resetAxes.has('derived')) {
                derived = freeze({ kind: 'linear' as const });
            }
            for (const refusal of scaleValidation.refusals) {
                notes.push(
                    `${refusal.message} Reset ${refusal.axis === 'x' ? 'X' : refusal.axis === 'overlay' ? 'overlay Y' : 'metric Y'} axis to linear.`
                );
            }
        }
        const view = freeze({
            metric,
            x,
            overlay,
            derived,
            activeId,
            visibleIds,
            uncertaintyIds
        });
        return { view, notes };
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
        const cd = this.currentComparisonDraft();
        if (
            this.session.pendingReadIds.length > 0 ||
            cd.reference.pendingReadId !== undefined ||
            cd.calculations.some((candidate) => candidate.side.pendingReadId !== undefined)
        ) {
            const message = 'Wait for the selected CSV file to finish reading before comparing.';
            const issues = freeze([issue(undefined, 'pending-read', message)]);
            this.setIssuesAndNotice('reference', issues, message);
            return freeze({ ok: false as const, code: 'pending' as const, issues, message });
        }
        const validation = this.computeValidationIssues();
        if (validation.length > 0) {
            const annotated = annotateIssues(validation, true, (slotId) => this.describeCalculationSlot(slotId));
            const first = annotated[0];
            const message = this.formatIssueNotice(first);
            this.commitSession(
                this.buildSession({
                    comparisonDraft: cd,
                    activeSlotId: this.currentActiveSlotId(),
                    issues: annotated,
                    notice: message
                })
            );
            this.notifyNotice(message, 'warning');
            return freeze({ ok: false as const, code: 'invalid' as const, issues: annotated, message });
        }

        const referenceSide = cd.reference;
        const referenceMeaning = meaningFromDraft(referenceSide.meaning);
        if (!referenceMeaning) {
            const issues = freeze([issue(undefined, 'invalid-meaning', 'Complete all required scientific metadata fields.')]);
            this.setIssuesAndNotice('reference', issues, issues[0].message);
            return freeze({ ok: false as const, code: 'invalid' as const, issues, message: issues[0].message });
        }
        const citationText = (value: string): string | undefined => {
            const trimmed = value.trim();
            return trimmed.length > 0 ? trimmed : undefined;
        };
        const collected: GroupIssue[] = [];
        let analysisFailed = false;
        const addIssues = (slotId: string | undefined, incoming: readonly Issue[]): void => {
            for (const entry of incoming) {
                collected.push(annotateIssue(entry, slotId, { appendContext: false }));
            }
        };
        const validateMeaningAndSource = (
            role: Role,
            side: SideDraft,
            slotId?: string
        ): { readonly meaning?: Meaning; readonly source?: Source } => {
            const meaning = meaningFromDraft(side.meaning);
            if (!meaning) {
                addIssues(slotId, [issue(role, 'invalid-meaning', 'Complete all required scientific metadata fields.')]);
                return {};
            }
            let validatedMeaning: Meaning | undefined;
            const meaningOutcome = this.analysis.validateMeaning(meaning, role);
            if (meaningOutcome.ok) {
                validatedMeaning = meaningOutcome.value;
            } else {
                addIssues(slotId, issueFromOutcome(role, meaningOutcome));
            }
            const citation = citationText(side.source.citation);
            const note = citationText(side.source.note);
            const sourceBase: Source =
                role === 'reference'
                    ? freeze({
                          id: side.source.id,
                          kind: 'csv' as const,
                          label: side.source.label.trim(),
                          digest: side.source.digest as string,
                          evidence: side.source.evidence as Evidence,
                          ...(citation ? { citation } : {}),
                          ...(note ? { note } : {})
                      })
                    : side.source.kind === 'csv'
                      ? freeze({
                            id: side.source.id,
                            kind: 'csv' as const,
                            label: side.source.label.trim(),
                            digest: side.source.digest as string,
                            evidence: side.source.evidence as CalculationEvidence,
                            ...(citation ? { citation } : {}),
                            ...(note ? { note } : {})
                        })
                      : freeze({
                            id: side.source.id,
                            kind: (side.source.kind === 'pin' ? 'pin' : 'output') as 'pin' | 'output',
                            label: side.source.label.trim(),
                            run: (side.source.run ?? 'Run') as string,
                            evidence: side.source.evidence as CalculationEvidence,
                            ...(citation ? { citation } : {}),
                            ...(note ? { note } : {})
                        });
            let validatedSource: Source | undefined;
            const sourceOutcome = this.analysis.validateSource(sourceBase, role);
            if (sourceOutcome.ok) {
                validatedSource = sourceOutcome.value;
            } else {
                addIssues(slotId, issueFromOutcome(role, sourceOutcome));
            }
            return {
                ...(validatedMeaning !== undefined ? { meaning: validatedMeaning } : {}),
                ...(validatedSource !== undefined ? { source: validatedSource } : {})
            };
        };

        const referenceValidated = validateMeaningAndSource('reference', referenceSide);
        if (!referenceValidated.meaning || !referenceValidated.source || referenceValidated.source.kind !== 'csv') {
            if (collected.length === 0) {
                addIssues(undefined, [issue('reference', 'missing-source', 'Choose a local CSV reference file.')]);
            }
        }
        let referenceSeries: ReferenceSeries | undefined;
        if (
            referenceValidated.meaning &&
            referenceValidated.source &&
            referenceValidated.source.kind === 'csv' &&
            referenceSide.source.kind === 'csv' &&
            referenceSide.parsed &&
            referenceSide.mapping
        ) {
            const mapped = this.analysis.mapSeries(
                referenceSide.parsed,
                referenceSide.mapping,
                referenceValidated.source,
                referenceValidated.meaning,
                'reference'
            );
            if (!mapped.ok) {
                addIssues(undefined, issueFromOutcome('reference', mapped));
            } else if (mapped.value.role !== 'reference') {
                addIssues(undefined, [issue('reference', 'wrong-role', 'The reference series has the wrong role.')]);
            } else {
                const validated = this.analysis.validateSeries(mapped.value, 'reference');
                if (!validated.ok) {
                    addIssues(undefined, issueFromOutcome('reference', validated));
                } else if (validated.value.role !== 'reference') {
                    addIssues(undefined, [issue('reference', 'wrong-role', 'The reference series has the wrong role.')]);
                } else {
                    referenceSeries = validated.value;
                }
            }
        } else if (referenceSide.source.kind === 'csv' && referenceSide.parsed && referenceSide.mapping && collected.length === 0) {
            addIssues(undefined, [issue('reference', 'missing-source', 'Choose a local CSV reference file.')]);
        }

        const members: AppliedMember[] = [];
        for (const candidate of cd.calculations) {
            const slotId = candidate.slotId;
            const side = candidate.side;
            const validated = validateMeaningAndSource('calculation', side, slotId);
            if (!validated.meaning || !validated.source) {
                continue;
            }
            const beforeCount = collected.length;
            let calculationSeries: CalculationSeries | undefined;
            if (side.source.kind === 'csv') {
                if (side.parsed && side.mapping) {
                    const mapped = this.analysis.mapSeries(side.parsed, side.mapping, validated.source, validated.meaning, 'calculation');
                    if (!mapped.ok) {
                        addIssues(slotId, issueFromOutcome('calculation', mapped));
                    } else if (mapped.value.role !== 'calculation') {
                        addIssues(slotId, [issue('calculation', 'wrong-role', 'The calculation series has the wrong role.')]);
                    } else {
                        const validatedSeries = this.analysis.validateSeries(mapped.value, 'calculation');
                        if (!validatedSeries.ok) {
                            addIssues(slotId, issueFromOutcome('calculation', validatedSeries));
                        } else if (validatedSeries.value.role !== 'calculation') {
                            addIssues(slotId, [issue('calculation', 'wrong-role', 'The calculation series has the wrong role.')]);
                        } else {
                            calculationSeries = validatedSeries.value;
                        }
                    }
                } else {
                    addIssues(slotId, [issue('calculation', 'missing-source', 'Choose a local CSV file.')]);
                }
            } else {
                const ref = side.sourceRef;
                const mapping = side.notebookMapping;
                const preview = this.previewFor(slotId);
                const resolver = this.options.resolveCalculation;
                if (!ref || !mapping || !preview) {
                    addIssues(slotId, [issue('calculation', 'calculation-selection-stale', 'Choose the calculation output or pin again.')]);
                } else if (!resolver) {
                    addIssues(slotId, [
                        issue(
                            'calculation',
                            'resolver-unavailable',
                            'Notebook calculation sources are unavailable. Choose a local CSV calculation instead.'
                        )
                    ]);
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
                    if (!resolvedOutcome.ok) {
                        const issues = issueFromOutcome('calculation', resolvedOutcome);
                        addIssues(
                            slotId,
                            issues.length > 0
                                ? issues
                                : [issue('calculation', 'stale-source', 'The selected calculation source is no longer available.')]
                        );
                    } else {
                        const resolved = resolvedOutcome.value;
                        const shapeProblem = validateResolvedShape(resolved);
                        if (shapeProblem) {
                            addIssues(slotId, [issue('calculation', 'invalid-projection', shapeProblem)]);
                        } else {
                            const constraintResult = validateConstraints(resolved.constraints);
                            if (constraintResult.issue) {
                                addIssues(slotId, [
                                    issue(
                                        'calculation',
                                        'invalid-constraints',
                                        `${constraintResult.issue}. Choose a local CSV and enter the metadata explicitly.`
                                    )
                                ]);
                            } else {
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
                                    addIssues(slotId, [
                                        issue(
                                            'calculation',
                                            'stale-output',
                                            'This calculation source changed after it was selected. Choose it again; the previous result was kept.'
                                        )
                                    ]);
                                } else {
                                    calculationSeries = freeze({
                                        role: 'calculation' as const,
                                        source: validated.source as CalculationSource,
                                        meaning: validated.meaning,
                                        grid: freeze({ kind: 'points' as const, x: fresh.x }),
                                        values: fresh.y,
                                        ...(fresh.u !== undefined ? { absoluteStandardUncertainty: fresh.u } : {})
                                    }) as CalculationSeries;
                                    const validatedSeries = this.analysis.validateSeries(calculationSeries, 'calculation');
                                    if (!validatedSeries.ok) {
                                        addIssues(slotId, issueFromOutcome('calculation', validatedSeries));
                                        calculationSeries = undefined;
                                    } else if (validatedSeries.value.role !== 'calculation') {
                                        addIssues(slotId, [
                                            issue('calculation', 'wrong-role', 'The calculation series has the wrong role.')
                                        ]);
                                        calculationSeries = undefined;
                                    } else {
                                        calculationSeries = validatedSeries.value;
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if (calculationSeries && referenceSeries && collected.length === beforeCount) {
                const analysed = this.analysis.analyse(referenceSeries, calculationSeries);
                if (!analysed.ok) {
                    analysisFailed = true;
                    if (analysed.issues.length > 0) {
                        addIssues(slotId, analysed.issues);
                    } else {
                        addIssues(slotId, [issue(undefined, 'analysis', 'The selected sources are not directly comparable.')]);
                    }
                } else {
                    members.push(
                        freeze({
                            slotId,
                            calculation: calculationSeries,
                            rows: analysed.value,
                            mapping: freeze([buildCalculationMappingLine(side, this.previewFor(slotId))]),
                            transformations: transformationText(side.transformations)
                        })
                    );
                }
            }
        }

        if (collected.length > 0 || !referenceSeries || members.length !== cd.calculations.length) {
            if (collected.length === 0) {
                collected.push(issue(undefined, 'analysis', 'The selected reference and calculation could not be compared.'));
            }
            const code = collected.some((entry) => entry.code === 'stale-output' || entry.code === 'stale-source')
                ? 'stale-source'
                : analysisFailed || collected.some((entry) => entry.code === 'analysis' || entry.code === 'incompatible')
                  ? 'analysis'
                  : 'invalid';
            return this.failApply(code, collected);
        }

        const fingerprint = computeComparisonDraftFingerprint(cd);
        const revision = this.session.revision + 1;
        const referenceMapping = freeze([buildReferenceMappingLine(referenceSide)]);
        const referenceTransformations = transformationText(referenceSide.transformations);
        const groupBase: AppliedGroup = {
            reference: referenceSeries,
            referenceMapping,
            referenceTransformations,
            members: freeze(members),
            revision,
            draftFingerprint: fingerprint
        };
        const group = deepFreeze(deepClonePlain(groupBase)) as AppliedGroup;
        const activeSlotId = this.currentActiveSlotId();
        const legacyApplied = pairAt(group, activeSlotId) ?? pairAt(group, cd.calculations[0].slotId);
        if (legacyApplied === undefined) {
            return this.failApply('analysis', [
                issue(undefined, 'analysis', 'The selected reference and calculation could not be compared.')
            ]);
        }
        this.appliedDraft = freezeDraft(projectDraft(cd, activeSlotId));
        this.appliedGroupDraft = freezeComparisonDraft(cd);
        this.appliedActiveSlotId = activeSlotId;
        this.appliedSlotExtras = this.snapshotSlotExtras();
        this.appliedReferenceMappingInputs = freeze({ ...this.referenceMappingInputs });
        const wasRestored = this.session.restoredSnapshot === true;
        let nextView: PlotView;
        let resetSuffix = '';
        if (wasRestored) {
            const replacement = this.viewForApplyAfterRestore(group, activeSlotId);
            nextView = replacement.view;
            if (replacement.notes.length > 0) {
                resetSuffix = ` ${replacement.notes.join(' ')}`;
            }
        } else {
            const baseView = this.session.view ?? createDefaultPlotView(activeSlotId, this.session.activeMetric);
            nextView =
                this.session.appliedGroup === undefined &&
                group.reference.absoluteStandardUncertainty !== undefined &&
                baseView.uncertaintyIds.length === 0
                    ? freeze({ ...baseView, uncertaintyIds: freeze(['reference']) })
                    : baseView;
        }
        const notice =
            (cd.calculations.length === 1
                ? `Compared reference and calculation (revision ${revision}).`
                : `Compared reference and ${cd.calculations.length} calculations (revision ${revision}).`) + resetSuffix;
        this.restoredDraftBaselineFingerprint = undefined;
        this.restoredDraftSlotId = undefined;
        const nextSession = this.buildSession({
            comparisonDraft: cd,
            activeSlotId,
            applied: legacyApplied,
            appliedGroup: group,
            activeMetric: this.session.activeMetric,
            revision,
            issues: freeze([] as Issue[]),
            notice,
            view: nextView,
            restoredSnapshot: false
        });
        this.commitSession(nextSession);
        this.notifyNotice(`Reference comparison applied (revision ${revision}).${resetSuffix}`, 'info');
        return freeze({ ok: true as const, applied: legacyApplied, group });
    }

    private failApply(code: ReferenceApplyFailureCode, issues: readonly Issue[]): ReferenceApplyResult {
        const normalized = issues.length > 0 ? issues : [issue(undefined, 'invalid', 'The comparison cannot be applied.')];
        const annotated = annotateIssues(normalized, true, (slotId) => this.describeCalculationSlot(slotId));
        const first = annotated[0];
        const message = this.formatIssueNotice(first);
        this.commitSession(
            this.buildSession({
                comparisonDraft: this.currentComparisonDraft(),
                activeSlotId: this.currentActiveSlotId(),
                applied: this.session.applied,
                appliedGroup: this.session.appliedGroup,
                activeMetric: this.session.activeMetric,
                issues: annotated,
                notice: message
            })
        );
        this.notifyNotice(message, 'warning');
        return freeze({
            ok: false as const,
            code,
            issues: annotated,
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
