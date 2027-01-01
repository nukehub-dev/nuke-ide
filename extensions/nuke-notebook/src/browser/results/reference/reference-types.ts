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
 * Shared, frozen data contract for scientific reference comparison.
 *
 * These structures are plain immutable data: no DOM nodes, Theia services,
 * callbacks or private file paths belong in the analysis layer. The Results
 * dock, notebook model and kernel remain read-only; reference state lives in
 * memory only.
 *
 * @module nuke-notebook/browser/results/reference
 */

import type { ResultItemRefOutput, ResultItemRefPin, ResultOutputIdentity, ResultOutputProjection } from '../notebook-results-service';

export type Role = 'reference' | 'calculation';
export type Metric = 'delta' | 'relative' | 'ratio';
export type Evidence = 'experiment' | 'analytical' | 'regression' | 'published-calculation' | 'synthetic';
export type CalculationEvidence = 'simulation' | 'published-calculation' | 'synthetic';
export type Sampling = 'point' | 'cell-average' | 'bin-integral' | 'bin-density';
/** Explicit declaration required so labels never imply spectral meaning. */
export type SpectralDeclaration = 'spectral' | 'non-spectral';
/** Only absolute standard uncertainty in y units is supported; relative/percent/interval data must be corrected outside. */
export type UncertaintyType = 'absolute-standard';
export type SourceKind = 'csv' | 'pin' | 'output';

export const METRIC_OPTIONS: readonly Metric[] = ['delta', 'relative', 'ratio'];
export const EVIDENCE_OPTIONS: readonly Evidence[] = ['experiment', 'analytical', 'regression', 'published-calculation', 'synthetic'];
export const CALCULATION_EVIDENCE_OPTIONS: readonly CalculationEvidence[] = ['simulation', 'published-calculation', 'synthetic'];
export const SAMPLING_OPTIONS: readonly Sampling[] = ['point', 'cell-average', 'bin-integral', 'bin-density'];
export const SPECTRAL_DECLARATION_OPTIONS: readonly SpectralDeclaration[] = ['non-spectral', 'spectral'];
export const SPECTRAL_DECLARATION_LABELS: Readonly<Record<SpectralDeclaration, string>> = {
    'non-spectral': 'Non-spectral',
    spectral: 'Spectral (particle and score required)'
};
export const UNCERTAINTY_TYPE_OPTIONS: readonly UncertaintyType[] = ['absolute-standard'];
export const UNCERTAINTY_TYPE_LABELS: Readonly<Record<UncertaintyType, string>> = {
    'absolute-standard': 'Absolute standard uncertainty in y units'
};

/**
 * Point evaluations require a point grid; bin integrals and densities require
 * bin boundaries; containing-cell averages may use cell-center points or bins.
 */
export function isSamplingCompatibleWithGrid(sampling: Sampling, gridKind: 'points' | 'bins'): boolean {
    if (sampling === 'point') {
        return gridKind === 'points';
    }
    if (sampling === 'cell-average') {
        return true;
    }
    return gridKind === 'bins';
}

/** Input bounds for one CSV file. Size is checked before decoding and again after decoding. */
export const REFERENCE_CSV_LIMITS = {
    maxBytes: 1_048_576,
    maxRecords: 200,
    maxHeaders: 32,
    maxHeaderLength: 128,
    maxFieldLength: 256,
    maxLeadingComments: 32,
    maxIssues: 10
} as const;

/** Display and provenance text bounds. */
export const REFERENCE_TEXT_LIMITS = {
    maxLabel: 120,
    maxNote: 256,
    maxCitation: 256,
    maxMappingSummary: 256,
    shortDigestLength: 12
} as const;

export interface SourceText {
    readonly id: string;
    readonly label: string;
    readonly citation?: string;
    readonly note?: string;
}

/** Reference sources are local CSV files with an evidence class. */
export type ReferenceSource = SourceText &
    Readonly<{
        readonly kind: 'csv';
        readonly digest: string;
        readonly evidence: Evidence;
    }>;

/** Calculation sources are a local CSV or a frozen pin / live output with captured run context. */
export type CalculationSource = SourceText &
    (
        | Readonly<{ readonly kind: 'csv'; readonly digest: string; readonly evidence: CalculationEvidence }>
        | Readonly<{ readonly kind: 'pin' | 'output'; readonly run: string; readonly evidence: CalculationEvidence }>
    );

export type Source = ReferenceSource | CalculationSource;

export interface Meaning {
    readonly quantity: string;
    readonly unit: string;
    readonly coordinate: string;
    readonly coordinateUnit: string;
    readonly sampling: Sampling;
    readonly normalization: string;
    readonly region: string;
    readonly state: string;
    readonly particle?: string;
    readonly score?: string;
    /** Explicit declaration of spectral vs ordinary data; spectral requires particle and score. */
    readonly spectral: SpectralDeclaration;
    /** Explicit supported uncertainty type; required when absolute standard uncertainty values are supplied. */
    readonly uncertaintyMeaning?: UncertaintyType;
}

/** Editable meaning fields; blank strings remain visibly incomplete until the user declares them. */
export interface MeaningDraft {
    readonly quantity: string;
    readonly unit: string;
    readonly coordinate: string;
    readonly coordinateUnit: string;
    readonly sampling: Sampling | '';
    readonly normalization: string;
    readonly region: string;
    readonly state: string;
    readonly particle: string;
    readonly score: string;
    readonly spectral: SpectralDeclaration | '';
    readonly uncertaintyMeaning: UncertaintyType | '';
}

export function createEmptyMeaningDraft(): MeaningDraft {
    return {
        quantity: '',
        unit: '',
        coordinate: '',
        coordinateUnit: '',
        sampling: '',
        normalization: '',
        region: '',
        state: '',
        particle: '',
        score: '',
        spectral: '',
        uncertaintyMeaning: ''
    };
}

export type Grid =
    | Readonly<{ readonly kind: 'points'; readonly x: readonly number[] }>
    | Readonly<{ readonly kind: 'bins'; readonly low: readonly number[]; readonly high: readonly number[] }>;

/**
 * Structured failure. `row` and `column` are one-based physical CSV positions
 * (headers count after leading comments) or result row numbers when applicable.
 */
export interface Issue {
    readonly code: string;
    readonly message: string;
    readonly role?: Role;
    readonly row?: number;
    readonly column?: number;
}

export type Outcome<T> =
    | Readonly<{ readonly ok: true; readonly value: T }>
    | Readonly<{ readonly ok: false; readonly issues: readonly Issue[]; readonly omitted: number }>;

export interface ParsedCsvRecord {
    readonly line: number;
    readonly cells: readonly string[];
}

export interface ParsedCsv {
    /** Trimmed NFC column labels in original order; fields are addressed by zero-based index. */
    readonly headers: readonly string[];
    /** Data records in original order with one-based physical line numbers after leading comments. */
    readonly records: readonly ParsedCsvRecord[];
    readonly commentCount: number;
}

/** Column indices are zero-based positions in ParsedCsv.headers. Mapped columns must be distinct. */
export type Mapping =
    | Readonly<{ readonly kind: 'points'; readonly x: number; readonly y: number; readonly u?: number }>
    | Readonly<{ readonly kind: 'bins'; readonly low: number; readonly high: number; readonly y: number; readonly u?: number }>;

export interface SeriesBase {
    readonly meaning: Meaning;
    readonly grid: Grid;
    readonly values: readonly number[];
    readonly absoluteStandardUncertainty?: readonly number[];
}

export type ReferenceSeries = SeriesBase & Readonly<{ readonly role: 'reference'; readonly source: ReferenceSource }>;
export type CalculationSeries = SeriesBase & Readonly<{ readonly role: 'calculation'; readonly source: CalculationSource }>;
export type Series = ReferenceSeries | CalculationSeries;

export type MaskReason = 'zero-reference' | 'nonfinite-result';
export type Entry =
    Readonly<{ readonly value: number; readonly reason?: never }> | Readonly<{ readonly value: null; readonly reason: MaskReason }>;

export interface Row {
    readonly index: number;
    readonly delta: Entry;
    readonly relative: Entry;
    readonly ratio: Entry;
}

/** One frozen applied comparison snapshot. Later draft edits never mutate this value. */
export interface Applied {
    readonly reference: ReferenceSeries;
    readonly calculation: CalculationSeries;
    readonly rows: readonly Row[];
    readonly revision: number;
    readonly mappingSummary: readonly string[];
    readonly transformations: Readonly<Record<Role, string>>;
    /** Exact draft identity at publication time, used for exact Revert comparison. */
    readonly draftFingerprint: string;
}

/** Private selection identity for live notebook outputs; full identity is mandatory for Reference mode. */
export type SelectedRef = ResultItemRefPin | (ResultItemRefOutput & { readonly identity: ResultOutputIdentity });

/** Explicit mapping passed to the coordinator-owned calculation resolver. */
export type NotebookMapping =
    | Readonly<{ readonly kind: 'single-chart' }>
    | Readonly<{ readonly kind: 'table'; readonly xId: string; readonly yId: string; readonly uId?: string }>;

export interface ResolvedCalculation {
    readonly label: string;
    readonly run: string;
    readonly x: readonly number[];
    readonly y: readonly number[];
    readonly u?: readonly number[];
    readonly hints: Partial<Meaning>;
    readonly constraints?: Partial<Meaning>;
}

export type ResolveCalculation = (selected: SelectedRef, mapping: NotebookMapping) => Outcome<ResolvedCalculation>;

/** One calculation option surfaced by the composed Results panel. */
export interface ReferenceCalculationOption {
    readonly ref: SelectedRef;
    readonly label: string;
    readonly kind: 'pin' | 'output';
    readonly projection: ResultOutputProjection;
    readonly runLabel?: string;
    readonly sourceCellLabel?: string;
}

export interface SourceDraft {
    /** Private per-selection identifier; never a file path or output handle. */
    readonly id: string;
    readonly kind: SourceKind | '';
    readonly label: string;
    readonly digest?: string;
    readonly run?: string;
    readonly evidence: Evidence | 'simulation' | '';
    readonly citation: string;
    readonly note: string;
    /** False when the host SHA-256 API is unavailable; apply must fail closed. */
    readonly digestAvailable: boolean;
}

export function createEmptySourceDraft(id = ''): SourceDraft {
    return {
        id,
        kind: '',
        label: '',
        evidence: '',
        citation: '',
        note: '',
        digestAvailable: true
    };
}

export interface SideDraft {
    readonly source: SourceDraft;
    readonly mapping?: Mapping;
    readonly meaning: MeaningDraft;
    readonly transformations: string;
    readonly leadingComments: boolean;
    /** Parsed CSV only; original File/bytes are discarded after parsing and hashing. */
    readonly parsed?: ParsedCsv;
    /** Full live output or pin identity selected for a notebook calculation source. */
    readonly sourceRef?: SelectedRef;
    readonly notebookMapping?: NotebookMapping;
    readonly pendingReadId?: string;
    /** Explicit confirmation of the declared scientific metadata for this side. */
    readonly confirmed: boolean;
}

export interface Draft {
    readonly reference: SideDraft;
    readonly calculation: SideDraft;
}

export interface Session {
    readonly epoch: number;
    readonly draft: Draft;
    readonly applied?: Applied;
    readonly activeMetric: Metric;
    readonly pendingReadIds: readonly string[];
    readonly issues: readonly Issue[];
    readonly revision: number;
    readonly notice?: string;
    /** Additive group state: one reference plus slot-identified calculations; `draft` remains the active single-pair projection. */
    readonly comparisonDraft?: ComparisonDraft;
    readonly appliedGroup?: AppliedGroup;
    readonly activeSlotId?: string;
    readonly view?: PlotView;
    /** True while the visible applied result is a detached restored portable snapshot. */
    readonly restoredSnapshot?: boolean;
}

/** Frozen props for the applied-result figure/table/export component. Never reads draft state. */
export interface ReferenceFigureProps {
    readonly onExpand?: () => void;
    readonly applied: Applied;
    readonly metric: Metric;
    readonly onMetricChange: (next: Metric) => void;
    /** True when the draft diverged from `applied`; export actions must be labelled Export displayed result. */
    readonly pendingChanges?: boolean;
    /**
     * Synchronous validity guard for queued download callbacks. The host clears
     * this on trust loss, workspace change, Clear reference, disposal or applied
     * revision replacement; exports must abort without downloading or notifying.
     */
    readonly exportGuard?: () => boolean;
    readonly onNotice?: (message: string, kind: 'info' | 'warning') => void;
    /** Optional grouped result; when present the figure renders the visible calculations in the group. */
    readonly group?: AppliedGroup;
    /** Optional plot view (scales, visible/active calculations and uncertainty bars). Defaults to linear/all. */
    readonly view?: PlotView;
    readonly onViewChange?: (next: PlotView) => void;
}

/** Per-axis scale descriptor. `symlog` requires a positive finite constant in axis units. */
export type Scale =
    | Readonly<{ readonly kind: 'linear' }>
    | Readonly<{ readonly kind: 'log10' }>
    | Readonly<{ readonly kind: 'symlog'; readonly constant: number }>;

/** View-only state: changing scales, visibility or selected bars never mutates comparison values. */
export interface PlotView {
    readonly metric: Metric;
    readonly x: Scale;
    readonly overlay: Scale;
    readonly derived: Scale;
    readonly activeId: string;
    readonly visibleIds: readonly string[];
    readonly uncertaintyIds: readonly string[];
}

/** One editable calculation slot in a group draft. Slot IDs are session-private and never reused. */
export interface Candidate {
    readonly slotId: string;
    readonly side: SideDraft;
}

/** Group draft: one reference plus one to three calculation slots. */
export interface ComparisonDraft {
    readonly reference: SideDraft;
    readonly calculations: readonly Candidate[];
}

/** One applied calculation member projected from a frozen applied group. */
export interface AppliedMember {
    readonly slotId: string;
    readonly calculation: CalculationSeries;
    readonly rows: readonly Row[];
    readonly mapping: readonly string[];
    readonly transformations: string;
}

/** One frozen applied multi-calculation comparison snapshot. */
export interface AppliedGroup {
    readonly reference: ReferenceSeries;
    readonly referenceMapping: readonly string[];
    readonly referenceTransformations: string;
    readonly members: readonly AppliedMember[];
    readonly revision: number;
    readonly draftFingerprint: string;
}

export interface ReferenceExportedArtifact {
    readonly filename: string;
    readonly mime: string;
    readonly bytes: Uint8Array;
}
