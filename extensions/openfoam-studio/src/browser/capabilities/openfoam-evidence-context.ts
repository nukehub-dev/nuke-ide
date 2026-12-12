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
 * Bounded, project- and revision-scoped evidence for the OpenFOAM AI surfaces.
 *
 * A dashboard action captures a review, a study, or a saved-view recipe and
 * keeps only its opaque id. The capability reads that captured entry instead
 * of re-reading unbounded widget state. Entries expire, are capped per kind,
 * and never accept a mismatched project or revision. Finding text, log lines,
 * display names, and patch names stay data: they are sanitized and bounded but
 * never interpreted. Evidence links are attempt-relative; absolute and
 * traversing paths are dropped before they enter a payload.
 *
 * @module openfoam-studio/browser/capabilities
 */

import type { OpenFOAMAssessment, OpenFOAMExactWrite, OpenFOAMReviewFinding, OpenFOAMReviewScope } from '../../common/openfoam-evidence';

/** Maximum number of retained entries per evidence kind. */
export const OPENFOAM_EVIDENCE_LIMIT = 20;

/** Evidence lifetime in milliseconds. */
export const OPENFOAM_EVIDENCE_TTL_MS = 30 * 60 * 1000;

/** Maximum bounded text length in one evidence payload. */
export const OPENFOAM_EVIDENCE_MAX_TEXT = 512;

/** Maximum bounded long text, such as a quoted log excerpt. */
export const OPENFOAM_EVIDENCE_MAX_EXCERPT = 4000;

/** Maximum findings, assessments, writes, or links retained per review. */
export const OPENFOAM_EVIDENCE_MAX_FINDINGS = 20;
export const OPENFOAM_EVIDENCE_MAX_ASSESSMENTS = 12;
export const OPENFOAM_EVIDENCE_MAX_WRITES = 12;
export const OPENFOAM_EVIDENCE_MAX_LINKS = 8;

/** Maximum study rows and definition fields retained. */
export const OPENFOAM_EVIDENCE_MAX_STUDY_ROWS = 12;
export const OPENFOAM_EVIDENCE_MAX_DEFINITION = 16;

/** Maximum field inventory retained for one view recipe. */
export const OPENFOAM_EVIDENCE_MAX_REGIONS = 8;
export const OPENFOAM_EVIDENCE_MAX_REGION_FIELDS = 16;
export const OPENFOAM_EVIDENCE_MAX_COMPARISONS = 4;

/** Stable role labels for attempt-owned links. */
const LINK_ROLES = ['input', 'log', 'mesh', 'field', 'report', 'evidence'] as const;

/** Stable view kinds accepted by the recipe planner. */
export const OPENFOAM_VIEW_KINDS = ['field', 'clip', 'comparison', 'chart'] as const;

/** Stable study kinds accepted by the study evidence store. */
export const OPENFOAM_STUDY_KINDS = ['benchmark', 'sweep', 'mesh-convergence'] as const;

/** Stable study-row verdicts copied from the deterministic evaluator. */
const STUDY_ROW_VERDICTS = ['reference', 'within', 'outside', 'missing', 'incompatible'] as const;

/** Outcome of a captured study. */
export type OpenFOAMStudyVerdict = 'passed' | 'failed' | 'unavailable';

/** One study row verdict, produced by the owning deterministic evaluator. */
export type OpenFOAMStudyRowVerdict = (typeof STUDY_ROW_VERDICTS)[number];

/** One bounded study row. */
export interface OpenFOAMStudyRow {
    readonly id: string;
    readonly label: string;
    readonly value?: number;
    readonly unit?: string;
    readonly write?: OpenFOAMExactWrite;
    readonly measured?: number;
    readonly reference?: number;
    readonly difference?: number;
    readonly verdict: OpenFOAMStudyRowVerdict;
    readonly detail?: string;
}

/** One bounded definition field in a study. */
export interface OpenFOAMStudyDefinitionField {
    readonly key: string;
    readonly value: string | number | boolean;
    readonly unit?: string;
}

/** One attempt-owned link carried by review or study evidence. */
export interface OpenFOAMEvidenceLink {
    readonly label: string;
    readonly path: string;
    readonly role: (typeof LINK_ROLES)[number];
}

/** One bounded run control offered by a captured run plan. */
export interface OpenFOAMRunControl {
    readonly id: string;
    readonly label: string;
    readonly value?: string;
    readonly unit?: string;
    readonly available: boolean;
    readonly detail?: string;
}

/** Where a proposed run would execute. */
export interface OpenFOAMRunTarget {
    readonly kind: 'local' | 'remote';
    readonly label: string;
}

/** Bounded draft-run snapshot carried by a review evidence entry. */
export interface OpenFOAMRunPlanEvidence {
    readonly solver: string;
    readonly target: OpenFOAMRunTarget;
    readonly processes?: number;
    readonly endTime?: number;
    readonly deltaT?: number;
    readonly writeInterval?: number;
    readonly timeUnit: 's' | 'h';
    readonly meshCells?: number;
    readonly blockers: readonly string[];
    readonly controls: readonly OpenFOAMRunControl[];
}

/** Input accepted by {@link OpenFOAMEvidenceContext.captureReview}. */
export interface OpenFOAMReviewEvidenceInput {
    readonly scope: OpenFOAMReviewScope;
    readonly runId?: string;
    readonly attemptName?: string;
    readonly attemptStatus?: string;
    readonly summary: string;
    readonly findings: readonly OpenFOAMReviewFinding[];
    readonly assessments?: readonly OpenFOAMAssessment[];
    readonly writes?: readonly OpenFOAMExactWrite[];
    readonly links?: readonly OpenFOAMEvidenceLink[];
    readonly plan?: OpenFOAMRunPlanEvidence;
}

/** A captured review finding with a stable per-entry id. */
export interface OpenFOAMCapturedReviewFinding extends OpenFOAMReviewFinding {
    readonly id: string;
}

/** Captured review evidence. */
export interface OpenFOAMReviewEvidenceEntry {
    readonly kind: 'review';
    readonly id: string;
    readonly project: string;
    readonly revision: string;
    readonly scope: OpenFOAMReviewScope;
    readonly runId?: string;
    readonly attemptName?: string;
    readonly attemptStatus?: string;
    readonly summary: string;
    readonly findings: readonly OpenFOAMCapturedReviewFinding[];
    readonly assessments: readonly OpenFOAMAssessment[];
    readonly writes: readonly OpenFOAMExactWrite[];
    readonly links: readonly OpenFOAMEvidenceLink[];
    readonly plan?: OpenFOAMRunPlanEvidence;
    readonly truncated: boolean;
    readonly createdAt: number;
}

/** Input accepted by {@link OpenFOAMEvidenceContext.captureStudy}. */
export interface OpenFOAMStudyEvidenceInput {
    readonly studyKind: (typeof OPENFOAM_STUDY_KINDS)[number];
    readonly title: string;
    readonly definition?: Readonly<Record<string, unknown>>;
    readonly rows: readonly {
        readonly id?: string;
        readonly label?: string;
        readonly value?: number;
        readonly unit?: string;
        readonly write?: OpenFOAMExactWrite;
        readonly measured?: number;
        readonly reference?: number;
        readonly difference?: number;
        readonly verdict?: OpenFOAMStudyRowVerdict;
        readonly detail?: string;
    }[];
    readonly unit?: string;
    readonly write?: OpenFOAMExactWrite;
    readonly criterion?: string;
    readonly method: string;
    /** Authoritative outcome and explanation supplied by the engineering evaluator. */
    readonly verdict?: OpenFOAMStudyVerdict;
    readonly verdictDetail?: string;
    readonly report?: OpenFOAMEvidenceLink;
    readonly runs?: readonly { readonly runId: string; readonly revision: string }[];
}

/** Captured study evidence. */
export interface OpenFOAMStudyEvidenceEntry {
    readonly kind: 'study';
    readonly id: string;
    readonly project: string;
    readonly revision: string;
    readonly studyKind: (typeof OPENFOAM_STUDY_KINDS)[number];
    readonly title: string;
    readonly definition: readonly OpenFOAMStudyDefinitionField[];
    readonly rows: readonly OpenFOAMStudyRow[];
    readonly unit?: string;
    readonly write?: OpenFOAMExactWrite;
    readonly criterion?: string;
    readonly method: string;
    readonly verdict: OpenFOAMStudyVerdict;
    readonly verdictDetail: string;
    readonly report?: OpenFOAMEvidenceLink;
    readonly runs: readonly { readonly runId: string; readonly revision: string }[];
    readonly truncated: boolean;
    readonly createdAt: number;
}

/** One field available in a captured view region. */
export interface OpenFOAMViewField {
    readonly name: string;
    readonly label: string;
    readonly unit: string;
    readonly components: 1 | 3;
}

/** One region available in a captured view inventory. */
export interface OpenFOAMViewRegion {
    readonly id: string;
    readonly label: string;
    readonly fields: readonly OpenFOAMViewField[];
}

/** One compatible comparison attempt in a captured view inventory. */
export interface OpenFOAMViewComparison {
    readonly runId: string;
    readonly label: string;
    readonly writes: readonly OpenFOAMExactWrite[];
}

/** The validated viewer inventory captured with a recipe. */
export interface OpenFOAMViewInventory {
    readonly writes: readonly OpenFOAMExactWrite[];
    readonly regions: readonly OpenFOAMViewRegion[];
    readonly comparisons: readonly OpenFOAMViewComparison[];
    readonly supports: { readonly clip: boolean; readonly chart: boolean };
}

/** A clip plane with an explicit origin and normal. */
export interface OpenFOAMViewClip {
    readonly origin: readonly [number, number, number];
    readonly normal: readonly [number, number, number];
}

/** A matching chart option for a recipe. */
export interface OpenFOAMViewChart {
    readonly kind: 'probe' | 'profile' | 'surface';
    readonly label?: string;
}

/** A validated exact view selection. */
export interface OpenFOAMViewSelection {
    readonly write: OpenFOAMExactWrite;
    readonly region: string;
    readonly regionLabel: string;
    readonly field: string;
    readonly fieldLabel: string;
    readonly unit: string;
    readonly component?: number;
    readonly viewKind: (typeof OPENFOAM_VIEW_KINDS)[number];
    readonly clip?: OpenFOAMViewClip;
    readonly comparison?: { readonly runId: string; readonly label: string; readonly write: OpenFOAMExactWrite };
    readonly chart?: OpenFOAMViewChart;
}

/** Overrides accepted by the view-recipe planner. */
export interface OpenFOAMViewSelectionOverrides {
    readonly write?: unknown;
    readonly region?: unknown;
    readonly field?: unknown;
    readonly component?: unknown;
    readonly view?: unknown;
    readonly clip?: unknown;
    readonly comparisonRunId?: unknown;
    readonly chart?: unknown;
}

/** One unavailable target and why the recipe cannot use it. */
export interface OpenFOAMViewUnavailable {
    readonly target: 'write' | 'region' | 'field' | 'component' | 'view' | 'comparison' | 'chart';
    readonly reason: string;
}

/** Result of planning a view recipe. */
export type OpenFOAMViewPlan =
    | { readonly ok: true; readonly selection: OpenFOAMViewSelection; readonly recipe: string }
    | { readonly ok: false; readonly unavailable: readonly OpenFOAMViewUnavailable[] };

/** Input accepted by {@link OpenFOAMEvidenceContext.captureViewRecipe}. */
export interface OpenFOAMViewRecipeInput {
    readonly runId: string;
    readonly attemptName?: string;
    readonly attemptStatus?: string;
    readonly inventory: {
        readonly writes: readonly OpenFOAMExactWrite[];
        readonly regions: readonly {
            readonly id: string;
            readonly label?: string;
            readonly fields: readonly {
                readonly name: string;
                readonly label?: string;
                readonly unit?: string;
                readonly components?: number;
            }[];
        }[];
        readonly comparisons?: readonly {
            readonly runId: string;
            readonly label?: string;
            readonly writes: readonly OpenFOAMExactWrite[];
        }[];
        readonly supports?: { readonly clip?: boolean; readonly chart?: boolean };
    };
    readonly selection: {
        readonly write: unknown;
        readonly region: unknown;
        readonly field: unknown;
        readonly component?: unknown;
        readonly viewKind?: unknown;
        readonly clip?: unknown;
        readonly comparisonRunId?: unknown;
        readonly chart?: unknown;
    };
}

/** Captured saved-view recipe. */
export interface OpenFOAMViewRecipeEntry {
    readonly kind: 'view';
    readonly id: string;
    readonly project: string;
    readonly revision: string;
    readonly runId: string;
    readonly attemptName?: string;
    readonly attemptStatus?: string;
    readonly inventory: OpenFOAMViewInventory;
    readonly selection: OpenFOAMViewSelection;
    readonly recipe: string;
    readonly truncated: boolean;
    readonly createdAt: number;
}

/** Current engineering-evidence envelope version. */
export const OPENFOAM_ENGINEERING_EVIDENCE_VERSION = 1;

/** Captured engineering evidence kind. */
export type OpenFOAMEngineeringEvidenceKind = 'mesh' | 'thermal';

/** Closed mesh check outcomes copied from the retained build. */
const MESH_CHECK_STATUSES = ['passed', 'failed', 'not-checked'] as const;

/** Closed thermal term kinds accepted from either budget evaluator. */
const THERMAL_TERM_KINDS = ['external-boundary', 'interface', 'volumetric-source', 'insulated', 'storage'] as const;

/** Closed thermal term states; `zero` is a recorded value, not missing evidence. */
const THERMAL_TERM_STATES = ['available', 'zero', 'unavailable'] as const;

/** Closed recorded thermal verdicts. */
const THERMAL_VERDICTS = ['passed', 'failed', 'incomplete', 'unavailable'] as const;

/** One stable mesh finding captured with its build and region. */
export interface OpenFOAMEngineeringMeshFinding {
    readonly id: string;
    readonly code: string;
    readonly message: string;
    readonly severity?: 'info' | 'warning' | 'error';
}

/** One verified cell set and its exact membership count. */
export interface OpenFOAMEngineeringMeshSet {
    readonly id: string;
    readonly label: string;
    readonly count: number;
    readonly source: 'checker' | 'gmsh-zone';
}

/** Verified checker membership, or why the finding has no membership. */
export interface OpenFOAMEngineeringMeshMembership {
    readonly state: 'verified' | 'unavailable';
    readonly set?: OpenFOAMEngineeringMeshSet;
    readonly reason?: string;
}

/** Captured mesh finding evidence for one build and region. */
export interface OpenFOAMMeshEngineeringEvidenceEntry {
    readonly version: typeof OPENFOAM_ENGINEERING_EVIDENCE_VERSION;
    readonly kind: 'mesh';
    readonly id: string;
    readonly project: string;
    /** Stable build identity used for stale checks. */
    readonly revision: string;
    readonly buildId: string;
    readonly inputRevision: string;
    readonly regionId: string;
    readonly regionLabel: string;
    readonly meshFingerprint: string;
    readonly artifactBytes?: number;
    readonly checkStatus?: (typeof MESH_CHECK_STATUSES)[number];
    readonly association: 'cell';
    readonly finding: OpenFOAMEngineeringMeshFinding;
    readonly membership: OpenFOAMEngineeringMeshMembership;
    /** Portable owned log reference; never an operator path. */
    readonly logReference?: string;
    readonly logLine?: number;
    /** Internal navigation target; omitted from capability payloads. */
    readonly logFile?: string;
    /** Internal navigation target; omitted from capability payloads. */
    readonly meshArtifact?: string;
    readonly createdAt: number;
    readonly truncated: boolean;
}

/** One bounded review of an exact write or interval. */
export type OpenFOAMEngineeringThermalAudit =
    | { readonly mode: 'write'; readonly write: OpenFOAMExactWrite }
    | { readonly mode: 'interval'; readonly from: OpenFOAMExactWrite; readonly to: OpenFOAMExactWrite; readonly durationS: number };

/** Bounded thermal scope copied from the evaluator. */
export interface OpenFOAMEngineeringThermalScope {
    readonly kind: 'whole-case' | 'region';
    readonly region?: string;
    readonly regions: readonly string[];
}

/** One thermal term with its state, units, method, coverage, and gaps. */
export interface OpenFOAMEngineeringThermalTerm {
    readonly id: string;
    readonly label: string;
    readonly kind: (typeof THERMAL_TERM_KINDS)[number];
    readonly region?: string;
    readonly patch?: string;
    readonly pairId?: string;
    readonly state: (typeof THERMAL_TERM_STATES)[number];
    readonly value?: number;
    readonly unit: 'J' | 'W';
    readonly quantity: 'energy' | 'heatRate';
    readonly method: string;
    readonly source: string;
    readonly counted: boolean;
    readonly coveredFraction?: number;
    readonly sampleCount?: number;
    readonly largestSpacingS?: number;
    readonly zeroBasis?: string;
    readonly gapIds: readonly string[];
    readonly detail?: string;
}

/** One named thermal coverage gap. */
export interface OpenFOAMEngineeringThermalGap {
    readonly id: string;
    readonly label: string;
    readonly detail: string;
    readonly blocksResidual: boolean;
}

/** Recorded thermal verdict and its evaluated tolerance. */
export interface OpenFOAMEngineeringThermalVerdict {
    readonly state: (typeof THERMAL_VERDICTS)[number];
    readonly detail: string;
    readonly unit: 'J' | 'W';
    readonly residual?: number;
    readonly tolerance?: number;
    readonly reference?: number;
}

/** Captured thermal term or gap evidence for one attempt revision. */
export interface OpenFOAMThermalEngineeringEvidenceEntry {
    readonly version: typeof OPENFOAM_ENGINEERING_EVIDENCE_VERSION;
    readonly kind: 'thermal';
    readonly id: string;
    readonly project: string;
    /** Attempt revision fingerprint used for stale checks. */
    readonly revision: string;
    readonly runId: string;
    readonly attemptName?: string;
    readonly attemptStatus?: string;
    readonly audit: OpenFOAMEngineeringThermalAudit;
    readonly scope: OpenFOAMEngineeringThermalScope;
    readonly method: string;
    readonly cadence?: { readonly maxStepS?: number; readonly basis: string };
    readonly selection:
        | { readonly kind: 'term'; readonly term: OpenFOAMEngineeringThermalTerm }
        | { readonly kind: 'gap'; readonly gap: OpenFOAMEngineeringThermalGap };
    readonly verdict: OpenFOAMEngineeringThermalVerdict;
    readonly source?: string;
    readonly createdAt: number;
    readonly truncated: boolean;
}

/** Any captured engineering evidence entry. */
export type OpenFOAMEngineeringEvidenceEntry = OpenFOAMMeshEngineeringEvidenceEntry | OpenFOAMThermalEngineeringEvidenceEntry;

/** Any captured evidence entry. */
export type OpenFOAMCapturedEvidence =
    OpenFOAMReviewEvidenceEntry | OpenFOAMStudyEvidenceEntry | OpenFOAMViewRecipeEntry | OpenFOAMEngineeringEvidenceEntry;

/** Input accepted by {@link OpenFOAMEvidenceContext.captureMeshEngineering}. */
export interface OpenFOAMMeshEngineeringEvidenceInput {
    readonly buildId: string;
    readonly inputRevision: string;
    readonly regionId: string;
    readonly regionLabel?: string;
    readonly meshFingerprint: string;
    readonly meshArtifact?: string;
    readonly artifactBytes?: number;
    readonly checkStatus?: (typeof MESH_CHECK_STATUSES)[number];
    readonly finding: {
        readonly id?: string;
        readonly code: string;
        readonly message: string;
        readonly severity?: 'info' | 'warning' | 'error';
    };
    readonly association?: 'cell';
    readonly setId?: string;
    readonly set?: OpenFOAMEngineeringMeshSet;
    readonly membershipUnavailableReason?: string;
    readonly logFile?: string;
    readonly logReference?: string;
    readonly logLine?: number;
}

/** Input accepted by {@link OpenFOAMEvidenceContext.captureThermalEngineering}. */
export interface OpenFOAMThermalEngineeringEvidenceInput {
    readonly runId: string;
    readonly attemptName?: string;
    readonly attemptStatus?: string;
    readonly audit:
        | { readonly mode: 'write'; readonly write: OpenFOAMExactWrite }
        | { readonly mode: 'interval'; readonly from: OpenFOAMExactWrite; readonly to: OpenFOAMExactWrite };
    readonly scope: { readonly kind: 'whole-case' | 'region'; readonly region?: string; readonly regions: readonly string[] };
    readonly method: string;
    readonly cadence?: { readonly maxStepS?: number; readonly basis: string };
    readonly selection:
        | { readonly kind: 'term'; readonly term: OpenFOAMEngineeringThermalTerm }
        | { readonly kind: 'gap'; readonly gap: OpenFOAMEngineeringThermalGap };
    readonly verdict: {
        readonly state: (typeof THERMAL_VERDICTS)[number];
        readonly detail: string;
        readonly unit?: 'J' | 'W';
        readonly residual?: number;
        readonly tolerance?: number;
        readonly reference?: number;
    };
    readonly source?: string;
}

/** Bounded text plus whether it was shortened. */
interface FitText {
    readonly value?: string;
    readonly truncated: boolean;
}

/** Remove control characters and bound one text value. */
function fitText(value: unknown, maxLength: number): FitText {
    if (typeof value !== 'string') {
        return { truncated: false };
    }
    const sanitized = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (sanitized.length === 0) {
        return { truncated: false };
    }
    if (sanitized.length <= maxLength) {
        return { value: sanitized, truncated: false };
    }
    const marker = ' [truncated]';
    const room = Math.max(1, maxLength - marker.length);
    return { value: sanitized.slice(0, room).trimEnd() + marker.slice(0, Math.min(marker.length, maxLength - 1)), truncated: true };
}

/** Bound a required identifier-like string. */
function fitKey(value: unknown, maxLength = 128): string | undefined {
    const fitted = fitText(value, maxLength);
    return fitted.value;
}

/** Read a finite number. */
function finiteNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Read a plain record. */
function record(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** True for an exact write id that stays a single path segment. */
function isExactWriteId(value: string): boolean {
    return value.length <= 64 && /^[A-Za-z0-9.][A-Za-z0-9_.+-]*$/.test(value) && !value.includes('..');
}

/** Sanitize one exact write. */
function exactWrite(value: unknown): OpenFOAMExactWrite | undefined {
    const input = record(value);
    const id = fitKey(input.id, 64);
    const numeric = finiteNumber(input.value);
    const unit = input.unit === 'h' ? 'h' : input.unit === 's' ? 's' : undefined;
    if (id === undefined || !isExactWriteId(id) || numeric === undefined || unit === undefined) {
        return undefined;
    }
    return Object.freeze({ id, value: numeric, unit });
}

/** Sanitize a list of exact writes, keeping the first appearance of each id. */
function exactWrites(value: unknown, limit = OPENFOAM_EVIDENCE_MAX_WRITES): { writes: readonly OpenFOAMExactWrite[]; truncated: boolean } {
    if (!Array.isArray(value)) {
        return { writes: [], truncated: false };
    }
    const seen = new Set<string>();
    const writes: OpenFOAMExactWrite[] = [];
    let truncated = false;
    for (const entry of value) {
        const write = exactWrite(entry);
        if (write === undefined || seen.has(write.id)) {
            continue;
        }
        if (writes.length >= limit) {
            truncated = true;
            break;
        }
        seen.add(write.id);
        writes.push(write);
    }
    return { writes: Object.freeze(writes), truncated };
}

/** True for a relative path that cannot leave the owned attempt. */
function isRelativeEvidencePath(value: string): boolean {
    if (value.length === 0 || value.length > 512 || /[\u0000-\u001f\u007f\\]/.test(value)) {
        return false;
    }
    if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
        return false;
    }
    return !value.split('/').some((segment) => segment === '..');
}

/** Sanitize one attempt-owned link. */
function evidenceLink(value: unknown): OpenFOAMEvidenceLink | undefined {
    const input = record(value);
    const label = fitKey(input.label, 160);
    const path = fitKey(input.path, 512);
    const role = LINK_ROLES.find((candidate) => candidate === input.role);
    if (label === undefined || path === undefined || !isRelativeEvidencePath(path) || role === undefined) {
        return undefined;
    }
    return Object.freeze({ label, path: path.replace(/^\.\//, ''), role });
}

/** Sanitize a link list, dropping duplicates and non-relative paths. */
function evidenceLinks(
    value: unknown,
    limit = OPENFOAM_EVIDENCE_MAX_LINKS
): { links: readonly OpenFOAMEvidenceLink[]; truncated: boolean } {
    if (!Array.isArray(value)) {
        return { links: [], truncated: false };
    }
    const seen = new Set<string>();
    const links: OpenFOAMEvidenceLink[] = [];
    let truncated = false;
    for (const entry of value) {
        const link = evidenceLink(entry);
        if (link === undefined) {
            truncated = true;
            continue;
        }
        const key = `${link.role}:${link.path}`;
        if (seen.has(key)) {
            continue;
        }
        if (links.length >= limit) {
            truncated = true;
            break;
        }
        seen.add(key);
        links.push(link);
    }
    return { links: Object.freeze(links), truncated };
}

/** Sanitize one finding location, requiring relative artifact paths. */
function findingLocation(value: unknown): OpenFOAMReviewFinding['location'] | undefined {
    const input = record(value);
    switch (input.kind) {
        case 'case-field': {
            const path = fitKey(input.path, 256);
            return path === undefined ? undefined : { kind: 'case-field', path };
        }
        case 'log': {
            const log = fitKey(input.log, 256);
            const line = finiteNumber(input.line);
            return log === undefined ? undefined : { kind: 'log', log, line: line !== undefined && line > 0 ? Math.floor(line) : 0 };
        }
        case 'patch': {
            const patch = fitKey(input.patch, 128);
            const region = fitKey(input.region, 128);
            if (patch === undefined) {
                return undefined;
            }
            return { kind: 'patch', patch, ...(region !== undefined ? { region } : {}) };
        }
        case 'artifact': {
            const path = fitKey(input.path, 512);
            const role = ['mesh', 'field', 'log', 'evidence'].find((candidate) => candidate === input.role) as
                'mesh' | 'field' | 'log' | 'evidence' | undefined;
            return path === undefined || !isRelativeEvidencePath(path) || role === undefined
                ? undefined
                : { kind: 'artifact', path: path.replace(/^\.\//, ''), role };
        }
        default:
            return undefined;
    }
}

/** True for a review stage. */
function isReviewStage(value: unknown): value is OpenFOAMReviewFinding['stage'] {
    return value === 'setup' || value === 'runtime' || value === 'mesh' || value === 'solver';
}

/** Sanitize one review finding and return whether its excerpt was shortened. */
function reviewFinding(value: unknown): { finding?: OpenFOAMReviewFinding; truncated: boolean } {
    const input = record(value);
    const severity = ['error', 'warning', 'info'].find((candidate) => candidate === input.severity) as
        OpenFOAMReviewFinding['severity'] | undefined;
    const code = fitKey(input.code, 160);
    const message = fitText(input.message, OPENFOAM_EVIDENCE_MAX_TEXT);
    const stage = isReviewStage(input.stage) ? input.stage : 'setup';
    const scope = input.scope === 'attempt' ? 'attempt' : 'draft';
    if (severity === undefined || code === undefined || message.value === undefined) {
        return { truncated: false };
    }
    const suggestion = fitText(input.suggestion, OPENFOAM_EVIDENCE_MAX_TEXT);
    const source = fitKey(input.source, 160);
    const excerpt = fitText(input.evidence, OPENFOAM_EVIDENCE_MAX_EXCERPT);
    const location = findingLocation(input.location);
    return {
        finding: {
            severity,
            code,
            stage,
            scope,
            message: message.value,
            ...(suggestion.value !== undefined ? { suggestion: suggestion.value } : {}),
            ...(source !== undefined ? { source } : {}),
            ...(excerpt.value !== undefined ? { evidence: excerpt.value } : {}),
            ...(location !== undefined ? { location } : {})
        },
        truncated: message.truncated || suggestion.truncated || excerpt.truncated
    };
}

/** Sanitize one assessment. */
function assessment(value: unknown): OpenFOAMAssessment | undefined {
    const input = record(value);
    const id = ['completion', 'convergence', 'conservation', 'fields'].find((candidate) => candidate === input.id) as
        OpenFOAMAssessment['id'] | undefined;
    const state = ['passed', 'failed', 'unavailable', 'notEvaluated'].find((candidate) => candidate === input.state) as
        OpenFOAMAssessment['state'] | undefined;
    const label = fitKey(input.label, 120);
    if (id === undefined || state === undefined || label === undefined) {
        return undefined;
    }
    const detail = fitKey(input.detail, OPENFOAM_EVIDENCE_MAX_TEXT);
    const criterion = fitKey(input.criterion, 256);
    const source = fitKey(input.source, 160);
    const unit = fitKey(input.unit, 64);
    const window = record(input.window);
    const from = fitKey(window.from, 64);
    const to = fitKey(window.to, 64);
    return {
        id,
        label,
        state,
        ...(detail !== undefined ? { detail } : {}),
        ...(criterion !== undefined ? { criterion } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(unit !== undefined ? { unit } : {}),
        ...(from !== undefined && to !== undefined ? { window: { from, to } } : {})
    };
}

/** Sanitize a bounded run target. */
function runTarget(value: unknown): OpenFOAMRunTarget | undefined {
    const input = record(value);
    const kind = input.kind === 'remote' ? 'remote' : input.kind === 'local' ? 'local' : undefined;
    const label = fitKey(input.label, 160);
    return kind === undefined || label === undefined ? undefined : Object.freeze({ kind, label });
}

/** Sanitize one run control. */
function runControl(value: unknown): OpenFOAMRunControl | undefined {
    const input = record(value);
    const id = fitKey(input.id, 64);
    const label = fitKey(input.label, 120);
    if (id === undefined || label === undefined) {
        return undefined;
    }
    const text = fitKey(input.value, 120);
    const unit = fitKey(input.unit, 64);
    const detail = fitKey(input.detail, 256);
    return {
        id,
        label,
        ...(text !== undefined ? { value: text } : {}),
        ...(unit !== undefined ? { unit } : {}),
        available: input.available !== false,
        ...(detail !== undefined ? { detail } : {})
    };
}

/** Sanitize a bounded run-plan snapshot. */
function runPlan(value: unknown): OpenFOAMRunPlanEvidence | undefined {
    const input = record(value);
    const solver = fitKey(input.solver, 64);
    const target = runTarget(input.target);
    if (solver === undefined || target === undefined) {
        return undefined;
    }
    const controls: OpenFOAMRunControl[] = [];
    for (const entry of Array.isArray(input.controls) ? input.controls : []) {
        const control = runControl(entry);
        if (control !== undefined && controls.length < 8) {
            controls.push(control);
        }
    }
    const blockers: string[] = [];
    for (const entry of Array.isArray(input.blockers) ? input.blockers : []) {
        const blocker = fitKey(entry, OPENFOAM_EVIDENCE_MAX_TEXT);
        if (blocker !== undefined && blockers.length < 8) {
            blockers.push(blocker);
        }
    }
    const processes = finiteNumber(input.processes);
    const endTime = finiteNumber(input.endTime);
    const deltaT = finiteNumber(input.deltaT);
    const writeInterval = finiteNumber(input.writeInterval);
    const meshCells = finiteNumber(input.meshCells);
    return Object.freeze({
        solver,
        target,
        ...(processes !== undefined && processes >= 1 ? { processes: Math.floor(processes) } : {}),
        ...(endTime !== undefined && endTime > 0 ? { endTime } : {}),
        ...(deltaT !== undefined && deltaT > 0 ? { deltaT } : {}),
        ...(writeInterval !== undefined && writeInterval >= 0 ? { writeInterval } : {}),
        timeUnit: input.timeUnit === 'h' ? 'h' : 's',
        ...(meshCells !== undefined && meshCells >= 0 ? { meshCells: Math.floor(meshCells) } : {}),
        blockers: Object.freeze(blockers),
        controls: Object.freeze(controls)
    });
}

/** Sanitize one definition record into bounded scalar fields. */
function studyDefinition(value: unknown): { definition: readonly OpenFOAMStudyDefinitionField[]; truncated: boolean } {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return { definition: [], truncated: value !== undefined };
    }
    const fields: OpenFOAMStudyDefinitionField[] = [];
    let truncated = false;
    for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>)) {
        if (fields.length >= OPENFOAM_EVIDENCE_MAX_DEFINITION) {
            truncated = true;
            break;
        }
        const key = fitKey(rawKey, 64);
        if (key === undefined) {
            truncated = true;
            continue;
        }
        if (typeof rawValue === 'string') {
            const text = fitKey(rawValue, 160);
            if (text === undefined) {
                truncated = true;
                continue;
            }
            fields.push({ key, value: text });
        } else if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
            fields.push({ key, value: rawValue });
        } else if (typeof rawValue === 'boolean') {
            fields.push({ key, value: rawValue });
        } else {
            truncated = true;
        }
    }
    return { definition: Object.freeze(fields), truncated };
}

/** Derive the study verdict from evaluator-owned row verdicts without guessing. */
export function evaluateStudyVerdict(rows: readonly OpenFOAMStudyRow[]): OpenFOAMStudyVerdict {
    if (rows.length === 0) {
        return 'unavailable';
    }
    if (rows.some((row) => row.verdict === 'outside')) {
        return 'failed';
    }
    if (rows.some((row) => row.verdict === 'incompatible')) {
        return 'unavailable';
    }
    const within = rows.filter((row) => row.verdict === 'within').length;
    if (within > 0 && rows.every((row) => row.verdict === 'reference' || row.verdict === 'within')) {
        return 'passed';
    }
    return 'unavailable';
}

/** Human-readable study verdict that never upgrades missing evidence. */
export function describeStudyVerdict(verdict: OpenFOAMStudyVerdict, rows: readonly OpenFOAMStudyRow[]): string {
    const outside = rows.filter((row) => row.verdict === 'outside').length;
    const missing = rows.filter((row) => row.verdict === 'missing' || row.verdict === 'incompatible').length;
    switch (verdict) {
        case 'passed': {
            const within = rows.filter((row) => row.verdict === 'within').length;
            return `${within} of ${rows.length} captured row${rows.length === 1 ? '' : 's'} met the recorded criterion.`;
        }
        case 'failed':
            return `${outside} of ${rows.length} evaluated row${rows.length === 1 ? '' : 's'} did not meet the recorded criterion.`;
        case 'unavailable':
        default:
            return missing > 0
                ? `${missing} of ${rows.length} row${rows.length === 1 ? '' : 's'} are missing or incompatible; the study is undetermined.`
                : 'The captured study has no conclusive comparison rows.';
    }
}

/** Sanitize one study row; invalid evaluator verdicts become `missing`. */
function studyRow(value: unknown, index: number, fallbackUnit: string | undefined): { row?: OpenFOAMStudyRow; truncated: boolean } {
    const input = record(value);
    const id = fitKey(input.id, 64) ?? `row-${index + 1}`;
    const label = fitKey(input.label, 160) ?? id;
    const verdict = STUDY_ROW_VERDICTS.find((candidate) => candidate === input.verdict) ?? ('missing' as OpenFOAMStudyRowVerdict);
    const unit = fitKey(input.unit, 64) ?? fallbackUnit;
    const detail = fitKey(input.detail, OPENFOAM_EVIDENCE_MAX_TEXT);
    const write = input.write === undefined ? undefined : exactWrite(input.write);
    const measured = finiteNumber(input.measured);
    const reference = finiteNumber(input.reference);
    const explicitDifference = finiteNumber(input.difference);
    const difference =
        explicitDifference ??
        (measured !== undefined && reference !== undefined ? Number((measured - reference).toPrecision(12)) : undefined);
    const numeric = finiteNumber(input.value);
    return {
        row: {
            id,
            label,
            ...(numeric !== undefined ? { value: numeric } : {}),
            ...(unit !== undefined ? { unit } : {}),
            ...(write !== undefined ? { write } : {}),
            ...(measured !== undefined ? { measured } : {}),
            ...(reference !== undefined ? { reference } : {}),
            ...(difference !== undefined ? { difference } : {}),
            verdict,
            ...(detail !== undefined ? { detail } : {})
        },
        truncated: id === `row-${index + 1}` && input.id !== undefined
    };
}

/** True for a study kind. */
function isStudyKind(value: unknown): value is (typeof OPENFOAM_STUDY_KINDS)[number] {
    return OPENFOAM_STUDY_KINDS.some((candidate) => candidate === value);
}

/** True for a view kind. */
function isViewKind(value: unknown): value is (typeof OPENFOAM_VIEW_KINDS)[number] {
    return OPENFOAM_VIEW_KINDS.some((candidate) => candidate === value);
}

/** Sanitize a vector of three finite numbers. */
function vector3(value: unknown): [number, number, number] | undefined {
    if (!Array.isArray(value) || value.length !== 3 || !value.every((entry) => finiteNumber(entry) !== undefined)) {
        return undefined;
    }
    return [value[0] as number, value[1] as number, value[2] as number];
}

/** Sanitize an explicit clip plane; never invent a plane. */
function viewClip(value: unknown): OpenFOAMViewClip | undefined {
    const input = record(value);
    const origin = vector3(input.origin);
    const normal = vector3(input.normal);
    if (origin === undefined || normal === undefined || normal.every((entry) => entry === 0)) {
        return undefined;
    }
    return Object.freeze({ origin: Object.freeze(origin), normal: Object.freeze(normal) });
}

/** Sanitize a chart option. */
function viewChart(value: unknown): OpenFOAMViewChart | undefined {
    const input = record(value);
    const kind = ['probe', 'profile', 'surface'].find((candidate) => candidate === input.kind) as OpenFOAMViewChart['kind'] | undefined;
    if (kind === undefined) {
        return undefined;
    }
    const label = fitKey(input.label, 160);
    return Object.freeze({ kind, ...(label !== undefined ? { label } : {}) });
}

/** Resolve a write by exact id, then by an unambiguous numeric label. */
function resolveWrite(value: unknown, writes: readonly OpenFOAMExactWrite[]): { write?: OpenFOAMExactWrite; reason?: string } {
    const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : fitKey(value, 64);
    if (text === undefined) {
        return { reason: 'Choose an exact written time.' };
    }
    const exact = writes.find((write) => write.id === text);
    if (exact !== undefined) {
        return { write: exact };
    }
    const numeric = Number(text);
    if (Number.isFinite(numeric)) {
        const aliases = writes.filter((write) => write.value === numeric);
        if (aliases.length === 1) {
            return { write: aliases[0] };
        }
        if (aliases.length > 1) {
            return { reason: `The time ${text} matches ${aliases.map((write) => write.id).join(', ')}; choose one exact label.` };
        }
    }
    const labels = writes
        .slice(0, 8)
        .map((write) => write.id)
        .join(', ');
    return { reason: labels.length > 0 ? `Available written times are ${labels}.` : 'This attempt has no readable written times.' };
}

/** Find a region by exact id. */
function resolveRegion(value: unknown, regions: readonly OpenFOAMViewRegion[]): { region?: OpenFOAMViewRegion; reason?: string } {
    const id = fitKey(value, 128);
    if (id === undefined) {
        return { reason: 'Choose a mesh region.' };
    }
    const region = regions.find((candidate) => candidate.id === id);
    if (region !== undefined) {
        return { region };
    }
    const labels = regions
        .slice(0, 8)
        .map((candidate) => candidate.id)
        .join(', ');
    return { reason: labels.length > 0 ? `Available regions are ${labels}.` : 'This attempt has no readable regions.' };
}

/** Find a field by exact name in the selected region. */
function resolveField(value: unknown, region: OpenFOAMViewRegion): { field?: OpenFOAMViewField; reason?: string } {
    const name = fitKey(value, 128);
    if (name === undefined) {
        return { reason: 'Choose a written field.' };
    }
    const field = region.fields.find((candidate) => candidate.name === name);
    if (field !== undefined) {
        return { field };
    }
    const names = region.fields
        .slice(0, 8)
        .map((candidate) => candidate.name)
        .join(', ');
    return {
        reason:
            names.length > 0
                ? `Field ${name} is not written in region ${region.id}; available fields are ${names}.`
                : `Field ${name} is not written in region ${region.id}.`
    };
}

/** Component label for a vector component. */
function componentLabel(component: number | undefined): string {
    return component === undefined ? '' : ` (${['x', 'y', 'z'][component] ?? String(component)})`;
}

/** Build the short readable recipe. */
function describeViewSelection(selection: OpenFOAMViewSelection): string {
    const parts = [
        `Field ${selection.fieldLabel}${componentLabel(selection.component)} [${selection.unit}] in region ${selection.regionLabel} at write ${selection.write.id} ${selection.write.unit}`
    ];
    if (selection.clip !== undefined) {
        parts.push(`clipped through (${selection.clip.origin.join(', ')}) with normal (${selection.clip.normal.join(', ')})`);
    }
    if (selection.comparison !== undefined) {
        parts.push(
            `compared with ${selection.comparison.label} at write ${selection.comparison.write.id} ${selection.comparison.write.unit}`
        );
    }
    if (selection.chart !== undefined) {
        parts.push(`${selection.chart.kind} chart${selection.chart.label !== undefined ? ` ${selection.chart.label}` : ''}`);
    }
    if (selection.viewKind === 'field') {
        parts.push('as a field view');
    }
    return fitText(parts.join(', ') + '.', OPENFOAM_EVIDENCE_MAX_TEXT).value ?? 'View recipe unavailable.';
}

/** Plan one validated view recipe against a captured inventory. */
export function planOpenFOAMViewRecipe(
    inventory: OpenFOAMViewInventory,
    defaults: OpenFOAMViewSelection | undefined,
    overrides: OpenFOAMViewSelectionOverrides = {}
): OpenFOAMViewPlan {
    const unavailable: OpenFOAMViewUnavailable[] = [];
    const writeInput = overrides.write ?? defaults?.write.id;
    const resolvedWrite = resolveWrite(writeInput, inventory.writes);
    if (resolvedWrite.write === undefined) {
        unavailable.push({ target: 'write', reason: resolvedWrite.reason ?? 'The written time is unavailable.' });
    }
    const regionInput = overrides.region ?? defaults?.region;
    const resolvedRegion = resolveRegion(regionInput, inventory.regions);
    if (resolvedRegion.region === undefined) {
        unavailable.push({ target: 'region', reason: resolvedRegion.reason ?? 'The region is unavailable.' });
    }
    let resolvedField: OpenFOAMViewField | undefined;
    if (resolvedRegion.region !== undefined) {
        const fieldInput = overrides.field ?? defaults?.field;
        const field = resolveField(fieldInput, resolvedRegion.region);
        resolvedField = field.field;
        if (resolvedField === undefined) {
            unavailable.push({ target: 'field', reason: field.reason ?? 'The field is unavailable.' });
        }
    }
    let component: number | undefined = overrides.component === undefined ? defaults?.component : finiteNumber(overrides.component);
    if (resolvedField !== undefined) {
        if (resolvedField.components === 3) {
            if (component === undefined) {
                unavailable.push({ target: 'component', reason: `Field ${resolvedField.name} is a vector; choose component 0, 1, or 2.` });
            } else if (!Number.isInteger(component) || component < 0 || component > 2) {
                unavailable.push({ target: 'component', reason: 'Choose vector component 0, 1, or 2.' });
                component = undefined;
            }
        } else if (component !== undefined && component !== 0) {
            unavailable.push({ target: 'component', reason: `Field ${resolvedField.name} is scalar and has no vector component.` });
            component = undefined;
        } else {
            component = undefined;
        }
    }
    const viewInput = overrides.view ?? defaults?.viewKind;
    const viewKind = isViewKind(viewInput) ? viewInput : undefined;
    if (viewKind === undefined) {
        unavailable.push({ target: 'view', reason: 'Choose a field, clip, comparison, or chart view.' });
    }
    let clip: OpenFOAMViewClip | undefined;
    let chart: OpenFOAMViewChart | undefined;
    let comparison: OpenFOAMViewSelection['comparison'];
    if (viewKind === 'clip') {
        if (!inventory.supports.clip) {
            unavailable.push({ target: 'view', reason: 'Clipping is unavailable for this saved field.' });
        } else {
            clip = overrides.clip === undefined ? defaults?.clip : viewClip(overrides.clip);
            if (clip === undefined) {
                unavailable.push({ target: 'view', reason: 'Choose a clip plane origin and normal.' });
            } else if (clip.normal.filter((value) => Math.abs(value) > 1e-12).length !== 1) {
                unavailable.push({ target: 'view', reason: 'Choose an axis-aligned clip plane normal.' });
            }
        }
    } else if (viewKind === 'comparison') {
        const compareId = fitKey(overrides.comparisonRunId, 100) ?? defaults?.comparison?.runId;
        const candidate = inventory.comparisons.find((entry) => entry.runId === compareId);
        if (candidate === undefined) {
            unavailable.push({
                target: 'comparison',
                reason:
                    inventory.comparisons.length === 0
                        ? 'No compatible saved attempt is available for comparison.'
                        : `Choose one of ${inventory.comparisons
                              .map((entry) => entry.runId)
                              .slice(0, 8)
                              .join(', ')}.`
            });
        } else if (resolvedWrite.write !== undefined) {
            const alias = resolveWrite(String(resolvedWrite.write.value), candidate.writes);
            if (alias.write === undefined) {
                unavailable.push({
                    target: 'comparison',
                    reason: `${candidate.label} has no write matching ${resolvedWrite.write.id} ${resolvedWrite.write.unit}.`
                });
            } else {
                comparison = { runId: candidate.runId, label: candidate.label, write: alias.write };
            }
        }
    } else if (viewKind === 'chart') {
        if (!inventory.supports.chart) {
            unavailable.push({ target: 'chart', reason: 'A matching chart is unavailable for this saved field.' });
        } else {
            chart = overrides.chart === undefined ? defaults?.chart : viewChart(overrides.chart);
            if (chart === undefined) {
                unavailable.push({ target: 'chart', reason: 'Choose a probe, profile, or surface chart.' });
            }
        }
    }
    if (unavailable.length > 0) {
        return { ok: false, unavailable };
    }
    const selection: OpenFOAMViewSelection = {
        write: resolvedWrite.write!,
        region: resolvedRegion.region!.id,
        regionLabel: resolvedRegion.region!.label,
        field: resolvedField!.name,
        fieldLabel: resolvedField!.label,
        unit: resolvedField!.unit,
        ...(component !== undefined ? { component } : {}),
        viewKind: viewKind!,
        ...(clip !== undefined ? { clip } : {}),
        ...(comparison !== undefined ? { comparison } : {}),
        ...(chart !== undefined ? { chart } : {})
    };
    return { ok: true, selection, recipe: describeViewSelection(selection) };
}

/** Sanitize and bound a captured view inventory. */
function viewInventory(value: unknown): { inventory: OpenFOAMViewInventory; truncated: boolean } {
    const input = record(value);
    const writes = exactWrites(input.writes, OPENFOAM_EVIDENCE_MAX_WRITES);
    const regions: OpenFOAMViewRegion[] = [];
    let truncated = writes.truncated;
    for (const rawRegion of Array.isArray(input.regions) ? input.regions : []) {
        if (regions.length >= OPENFOAM_EVIDENCE_MAX_REGIONS) {
            truncated = true;
            break;
        }
        const entry = record(rawRegion);
        const id = fitKey(entry.id, 128);
        if (id === undefined) {
            truncated = true;
            continue;
        }
        const fields: OpenFOAMViewField[] = [];
        for (const rawField of Array.isArray(entry.fields) ? entry.fields : []) {
            if (fields.length >= OPENFOAM_EVIDENCE_MAX_REGION_FIELDS) {
                truncated = true;
                break;
            }
            const field = record(rawField);
            const name = fitKey(field.name, 128);
            if (name === undefined) {
                truncated = true;
                continue;
            }
            const label = fitKey(field.label, 160) ?? name;
            const unit = fitKey(field.unit, 64) ?? '';
            const components = field.components === 3 ? 3 : 1;
            fields.push(Object.freeze({ name, label, unit, components }));
        }
        regions.push(
            Object.freeze({
                id,
                label: fitKey(entry.label, 160) ?? id,
                fields: Object.freeze(fields)
            })
        );
    }
    const comparisons: OpenFOAMViewComparison[] = [];
    for (const rawComparison of Array.isArray(input.comparisons) ? input.comparisons : []) {
        if (comparisons.length >= OPENFOAM_EVIDENCE_MAX_COMPARISONS) {
            truncated = true;
            break;
        }
        const entry = record(rawComparison);
        const runId = fitKey(entry.runId, 100);
        if (runId === undefined) {
            truncated = true;
            continue;
        }
        const comparisonWrites = exactWrites(entry.writes, OPENFOAM_EVIDENCE_MAX_WRITES);
        truncated = truncated || comparisonWrites.truncated;
        comparisons.push(
            Object.freeze({
                runId,
                label: fitKey(entry.label, 160) ?? runId,
                writes: comparisonWrites.writes
            })
        );
    }
    const supports = record(input.supports);
    return {
        inventory: Object.freeze({
            writes: writes.writes,
            regions: Object.freeze(regions),
            comparisons: Object.freeze(comparisons),
            supports: Object.freeze({ clip: supports.clip === true, chart: supports.chart === true })
        }),
        truncated
    };
}

/** Seconds represented by one exact write. */
function engineeringWriteSeconds(write: OpenFOAMExactWrite): number {
    return write.unit === 'h' ? write.value * 3600 : write.value;
}

/** Sanitize one thermal audit; intervals stay positive and unit-consistent. */
function engineeringAudit(value: unknown): OpenFOAMEngineeringThermalAudit | undefined {
    const input = record(value);
    if (input.mode === 'write') {
        const write = exactWrite(input.write);
        return write === undefined ? undefined : { mode: 'write', write };
    }
    if (input.mode === 'interval') {
        const from = exactWrite(input.from);
        const to = exactWrite(input.to);
        if (from === undefined || to === undefined || from.unit !== to.unit) {
            return undefined;
        }
        const durationS = engineeringWriteSeconds(to) - engineeringWriteSeconds(from);
        if (!(durationS > 0)) {
            return undefined;
        }
        return { mode: 'interval', from, to, durationS };
    }
    return undefined;
}

/** Sanitize one thermal scope and its bounded region list. */
function engineeringScope(value: unknown): { scope: OpenFOAMEngineeringThermalScope; truncated: boolean } | undefined {
    const input = record(value);
    const kind = input.kind === 'region' ? 'region' : input.kind === 'whole-case' ? 'whole-case' : undefined;
    if (kind === undefined || !Array.isArray(input.regions)) {
        return undefined;
    }
    const seen = new Set<string>();
    const regions: string[] = [];
    let truncated = false;
    for (const rawRegion of input.regions) {
        const region = fitKey(rawRegion, 128);
        if (region === undefined || seen.has(region)) {
            truncated = true;
            continue;
        }
        if (regions.length >= 8) {
            truncated = true;
            break;
        }
        seen.add(region);
        regions.push(region);
    }
    if (regions.length === 0) {
        return undefined;
    }
    const region = kind === 'region' ? fitKey(input.region, 128) : undefined;
    if (kind === 'region' && (region === undefined || !seen.has(region))) {
        return undefined;
    }
    return {
        scope: { kind, ...(region === undefined ? {} : { region }), regions: Object.freeze(regions) },
        truncated
    };
}

/** Sanitize one thermal term, keeping evaluator-owned states and units. */
function engineeringTerm(value: unknown): { term?: OpenFOAMEngineeringThermalTerm; truncated: boolean } {
    const input = record(value);
    const id = fitKey(input.id, 160);
    const label = fitKey(input.label, 160);
    const kind = THERMAL_TERM_KINDS.find((candidate) => candidate === input.kind);
    const state = THERMAL_TERM_STATES.find((candidate) => candidate === input.state);
    const unit = input.unit === 'J' ? 'J' : input.unit === 'W' ? 'W' : undefined;
    const quantity = input.quantity === 'energy' ? 'energy' : input.quantity === 'heatRate' ? 'heatRate' : undefined;
    const method = fitKey(input.method, 160);
    const source = fitText(input.source, OPENFOAM_EVIDENCE_MAX_TEXT);
    if (
        id === undefined ||
        label === undefined ||
        kind === undefined ||
        state === undefined ||
        unit === undefined ||
        quantity === undefined ||
        method === undefined ||
        source.value === undefined
    ) {
        return { truncated: false };
    }
    const value2 = finiteNumber(input.value);
    const region = fitKey(input.region, 128);
    const patch = fitKey(input.patch, 128);
    const pairId = fitKey(input.pairId, 128);
    const coveredFraction = finiteNumber(input.coveredFraction);
    const sampleCount = finiteNumber(input.sampleCount);
    const largestSpacingS = finiteNumber(input.largestSpacingS);
    const zeroBasis = fitKey(input.zeroBasis, 256);
    const detail = fitText(input.detail, OPENFOAM_EVIDENCE_MAX_TEXT);
    const gapIds: string[] = [];
    let truncated = source.truncated || detail.truncated;
    for (const rawGapId of Array.isArray(input.gapIds) ? input.gapIds : []) {
        const gapId = fitKey(rawGapId, 160);
        if (gapId === undefined) {
            truncated = true;
            continue;
        }
        if (gapIds.length >= 8) {
            truncated = true;
            break;
        }
        gapIds.push(gapId);
    }
    return {
        term: Object.freeze({
            id,
            label,
            kind,
            ...(region === undefined ? {} : { region }),
            ...(patch === undefined ? {} : { patch }),
            ...(pairId === undefined ? {} : { pairId }),
            state,
            ...(value2 === undefined ? {} : { value: value2 }),
            unit,
            quantity,
            method,
            source: source.value,
            counted: input.counted !== false,
            ...(coveredFraction !== undefined && coveredFraction >= 0 && coveredFraction <= 1 ? { coveredFraction } : {}),
            ...(sampleCount !== undefined && sampleCount >= 0 ? { sampleCount: Math.floor(sampleCount) } : {}),
            ...(largestSpacingS !== undefined && largestSpacingS >= 0 ? { largestSpacingS } : {}),
            ...(zeroBasis === undefined ? {} : { zeroBasis }),
            gapIds: Object.freeze(gapIds),
            ...(detail.value === undefined ? {} : { detail: detail.value })
        }),
        truncated
    };
}

/** Sanitize one named thermal gap. */
function engineeringGap(value: unknown): { gap?: OpenFOAMEngineeringThermalGap; truncated: boolean } {
    const input = record(value);
    const id = fitKey(input.id, 160);
    const label = fitKey(input.label, 160);
    const detail = fitText(input.detail, OPENFOAM_EVIDENCE_MAX_TEXT);
    if (id === undefined || label === undefined || detail.value === undefined) {
        return { truncated: false };
    }
    return {
        gap: Object.freeze({ id, label, detail: detail.value, blocksResidual: input.blocksResidual !== false }),
        truncated: detail.truncated
    };
}

/** Sanitize the recorded thermal verdict. */
function engineeringVerdict(value: unknown, fallbackUnit: 'J' | 'W'): { verdict?: OpenFOAMEngineeringThermalVerdict; truncated: boolean } {
    const input = record(value);
    const state = THERMAL_VERDICTS.find((candidate) => candidate === input.state);
    const detail = fitText(input.detail, OPENFOAM_EVIDENCE_MAX_TEXT);
    if (state === undefined || detail.value === undefined) {
        return { truncated: false };
    }
    const unit = input.unit === 'J' ? 'J' : input.unit === 'W' ? 'W' : fallbackUnit;
    const residual = finiteNumber(input.residual);
    const tolerance = finiteNumber(input.tolerance);
    const reference = finiteNumber(input.reference);
    return {
        verdict: Object.freeze({
            state,
            detail: detail.value,
            unit,
            ...(residual === undefined ? {} : { residual }),
            ...(tolerance === undefined ? {} : { tolerance }),
            ...(reference === undefined ? {} : { reference })
        }),
        truncated: detail.truncated
    };
}

/** Portable basename for an owned log path. */
function portableLogReference(logFile: string | undefined): string | undefined {
    if (logFile === undefined) {
        return undefined;
    }
    const base = logFile
        .split(/[\\/]/)
        .filter((segment) => segment.length > 0)
        .at(-1);
    return base === undefined ? undefined : fitKey(base, 256);
}

/**
 * Stable identity for one project scope.
 *
 * A saved project uses its path. An unsaved draft uses its creation stamp so
 * two unsaved projects never share captured evidence.
 */
export function openFOAMProjectKey(projectPath: string | undefined, state: unknown): string | undefined {
    const path = fitKey(projectPath, 1024);
    if (path !== undefined) {
        return path;
    }
    const metadata = record(record(state).metadata);
    const created = fitKey(metadata.created, 128);
    return created !== undefined ? `unsaved:${created}` : undefined;
}

/** Canonical JSON used only for revision fingerprints. */
function canonical(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(canonical);
    }
    if (typeof value === 'object' && value !== null) {
        const entries = Object.keys(value as Record<string, unknown>)
            .sort()
            .map((key) => [key, canonical((value as Record<string, unknown>)[key])] as const);
        return Object.fromEntries(entries);
    }
    return value;
}

/** FNV-1a hash for a bounded revision fingerprint. */
function fingerprint(value: unknown): string {
    const text = JSON.stringify(canonical(value)) ?? '';
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return `${(hash >>> 0).toString(16).padStart(8, '0')}-${text.length.toString(16)}`;
}

/** Revision fingerprint of an active OpenFOAM project state. */
export function openFOAMProjectRevision(state: unknown): string {
    return `draft-${fingerprint(state)}`;
}

/** Revision fingerprint of one saved attempt's reviewable outcome. */
export function openFOAMAttemptRevision(attempt: unknown): string {
    const input = record(attempt);
    const result = record(input.result);
    return `attempt-${fingerprint({
        id: input.id,
        status: input.status,
        startedAt: input.startedAt,
        finishedAt: input.finishedAt,
        caseDirectory: input.caseDirectory,
        snapshotFile: input.snapshotFile,
        success: result.success,
        logFile: result.logFile,
        logTail: result.logTail
    })}`;
}

/** Revision fingerprint of a study definition plus its attempt revisions. */
export function openFOAMStudyRevision(
    studyKind: string,
    definition: unknown,
    runs: readonly { readonly runId: string; readonly revision: string }[]
): string {
    return `study-${fingerprint({ studyKind, definition, runs: runs.map(({ runId, revision }) => ({ runId, revision })) })}`;
}

/**
 * Bounded evidence store for review, study, saved-view, and engineering
 * evidence.
 *
 * The store is pure: it has no Theia dependencies, performs no I/O, and never
 * invokes a capability, viewer, or solver. Capture sanitizes and copies its
 * input; read returns the captured immutable entry only for the same project
 * and, when supplied, the same revision. Expired, forged, or foreign ids read
 * as `undefined`.
 */
export class OpenFOAMEvidenceContext {
    private readonly reviews = new Map<string, OpenFOAMReviewEvidenceEntry>();
    private readonly studies = new Map<string, OpenFOAMStudyEvidenceEntry>();
    private readonly views = new Map<string, OpenFOAMViewRecipeEntry>();
    private readonly engineering = new Map<string, OpenFOAMEngineeringEvidenceEntry>();

    /** Capture a mesh finding scoped to one build, region, and project. */
    captureMeshEngineering(project: string, revision: string, input: OpenFOAMMeshEngineeringEvidenceInput): string | undefined {
        if (input === undefined || input === null) {
            return undefined;
        }
        const projectKey = fitKey(project, 1024);
        const buildRevision = fitKey(revision, 128);
        const buildId = fitKey(input.buildId, 200);
        const inputRevision = fitKey(input.inputRevision, 200);
        const regionId = fitKey(input.regionId, 200);
        const meshFingerprint = fitKey(input.meshFingerprint, 200);
        if (
            projectKey === undefined ||
            buildRevision === undefined ||
            buildId === undefined ||
            inputRevision === undefined ||
            regionId === undefined ||
            meshFingerprint === undefined
        ) {
            return undefined;
        }
        const finding = record(input.finding);
        const code = fitKey(finding.code, 200);
        const message = fitText(finding.message, OPENFOAM_EVIDENCE_MAX_TEXT);
        if (code === undefined || message.value === undefined) {
            return undefined;
        }
        if (input.association !== undefined && input.association !== 'cell') {
            return undefined;
        }
        const severity = ['info', 'warning', 'error'].find((candidate) => candidate === finding.severity) as
            'info' | 'warning' | 'error' | undefined;
        const findingId = fitKey(finding.id, 128) ?? 'mesh-finding-1';
        const regionLabel = fitKey(input.regionLabel, 200) ?? regionId;
        const checkStatus = MESH_CHECK_STATUSES.find((candidate) => candidate === input.checkStatus);
        const artifactBytes = finiteNumber(input.artifactBytes);
        let truncated = message.truncated;
        let membership: OpenFOAMEngineeringMeshMembership;
        const setId = fitKey(input.setId, 200);
        const set = input.set === undefined ? undefined : record(input.set);
        const setCount = set === undefined ? undefined : finiteNumber(set.count);
        const setSource = set?.source === 'checker' ? 'checker' : set?.source === 'gmsh-zone' ? 'gmsh-zone' : undefined;
        const setLabel = set === undefined ? undefined : fitKey(set.label, 160);
        if (
            setId !== undefined &&
            setLabel !== undefined &&
            setCount !== undefined &&
            Number.isInteger(setCount) &&
            setCount >= 0 &&
            setSource !== undefined &&
            (set === undefined || set.id === undefined || set.id === setId)
        ) {
            membership = Object.freeze({
                state: 'verified',
                set: Object.freeze({ id: setId, label: setLabel, count: setCount, source: setSource })
            });
        } else {
            membership = Object.freeze({
                state: 'unavailable',
                reason:
                    fitKey(input.membershipUnavailableReason, OPENFOAM_EVIDENCE_MAX_TEXT) ??
                    'No verified cell membership is recorded for this finding.'
            });
            if (input.set !== undefined || input.setId !== undefined) {
                truncated = true;
            }
        }
        const logFile = fitKey(input.logFile, 1024);
        const explicitReference = fitKey(input.logReference, 256);
        const fallbackReference = portableLogReference(logFile);
        const logReference =
            explicitReference !== undefined && isRelativeEvidencePath(explicitReference)
                ? explicitReference
                : fallbackReference !== undefined && isRelativeEvidencePath(fallbackReference)
                  ? fallbackReference
                  : undefined;
        const logLine = finiteNumber(input.logLine);
        const id = `openfoam-engineering-${globalThis.crypto.randomUUID()}`;
        const entry: OpenFOAMMeshEngineeringEvidenceEntry = Object.freeze({
            version: OPENFOAM_ENGINEERING_EVIDENCE_VERSION,
            kind: 'mesh',
            id,
            project: projectKey,
            revision: buildRevision,
            buildId,
            inputRevision,
            regionId,
            regionLabel,
            meshFingerprint,
            ...(artifactBytes !== undefined && artifactBytes >= 0 ? { artifactBytes: Math.floor(artifactBytes) } : {}),
            ...(checkStatus === undefined ? {} : { checkStatus }),
            association: 'cell',
            finding: Object.freeze({
                id: findingId,
                code,
                message: message.value,
                ...(severity === undefined ? {} : { severity })
            }),
            membership,
            ...(logReference === undefined ? {} : { logReference }),
            ...(logLine !== undefined && logLine > 0 ? { logLine: Math.floor(logLine) } : {}),
            ...(logFile === undefined ? {} : { logFile }),
            ...(input.meshArtifact === undefined ? {} : { meshArtifact: fitKey(input.meshArtifact, 1024) }),
            createdAt: this.now(),
            truncated
        });
        this.insert(this.engineering, entry);
        return id;
    }

    /** Capture a thermal term or gap scoped to one attempt revision. */
    captureThermalEngineering(project: string, revision: string, input: OpenFOAMThermalEngineeringEvidenceInput): string | undefined {
        if (input === undefined || input === null) {
            return undefined;
        }
        const projectKey = fitKey(project, 1024);
        const attemptRevision = fitKey(revision, 128);
        const runId = fitKey(input.runId, 100);
        const method = fitKey(input.method, 160);
        if (projectKey === undefined || attemptRevision === undefined || runId === undefined || method === undefined) {
            return undefined;
        }
        const audit = engineeringAudit(input.audit);
        const scope = engineeringScope(input.scope);
        if (audit === undefined || scope === undefined) {
            return undefined;
        }
        let truncated = scope.truncated;
        const selectedTerm =
            input.selection?.kind === 'term' && input.selection.term !== undefined ? engineeringTerm(input.selection.term) : undefined;
        const selectedGap =
            input.selection?.kind === 'gap' && input.selection.gap !== undefined ? engineeringGap(input.selection.gap) : undefined;
        if (
            (selectedTerm?.term === undefined && selectedGap?.gap === undefined) ||
            (selectedTerm !== undefined && selectedGap !== undefined)
        ) {
            return undefined;
        }
        truncated = truncated || (selectedTerm?.truncated ?? selectedGap?.truncated ?? false);
        const fallbackUnit = selectedTerm?.term?.unit ?? 'J';
        const verdict = engineeringVerdict(input.verdict, fallbackUnit);
        if (verdict.verdict === undefined) {
            return undefined;
        }
        truncated = truncated || verdict.truncated;
        let cadence: OpenFOAMThermalEngineeringEvidenceEntry['cadence'];
        if (input.cadence !== undefined) {
            const basis = fitKey(input.cadence.basis, 256);
            const maxStepS = finiteNumber(input.cadence.maxStepS);
            cadence = {
                ...(maxStepS !== undefined && maxStepS > 0 ? { maxStepS } : {}),
                basis: basis ?? ''
            };
        }
        const attemptName = fitKey(input.attemptName, 160);
        const attemptStatus = fitKey(input.attemptStatus, 64);
        const source = fitText(input.source, OPENFOAM_EVIDENCE_MAX_TEXT);
        truncated = truncated || source.truncated;
        const id = `openfoam-engineering-${globalThis.crypto.randomUUID()}`;
        const entry: OpenFOAMThermalEngineeringEvidenceEntry = Object.freeze({
            version: OPENFOAM_ENGINEERING_EVIDENCE_VERSION,
            kind: 'thermal',
            id,
            project: projectKey,
            revision: attemptRevision,
            runId,
            ...(attemptName === undefined ? {} : { attemptName }),
            ...(attemptStatus === undefined ? {} : { attemptStatus }),
            audit,
            scope: scope.scope,
            method,
            ...(cadence === undefined ? {} : { cadence }),
            selection:
                selectedTerm?.term !== undefined
                    ? Object.freeze({ kind: 'term' as const, term: selectedTerm.term })
                    : Object.freeze({ kind: 'gap' as const, gap: selectedGap!.gap! }),
            verdict: verdict.verdict,
            ...(source.value === undefined ? {} : { source: source.value }),
            createdAt: this.now(),
            truncated
        });
        this.insert(this.engineering, entry);
        return id;
    }

    /** Capture bounded review evidence for one project revision. */
    captureReview(project: string, revision: string, input: OpenFOAMReviewEvidenceInput): string | undefined {
        if (input === undefined || input === null) {
            return undefined;
        }
        const projectKey = fitKey(project, 1024);
        const scopeRevision = fitKey(revision, 128);
        const summary = fitText(input.summary, OPENFOAM_EVIDENCE_MAX_TEXT);
        if (projectKey === undefined || scopeRevision === undefined || summary.value === undefined) {
            return undefined;
        }
        const scope: OpenFOAMReviewScope = input.scope === 'attempt' ? 'attempt' : 'draft';
        const runId = scope === 'attempt' ? fitKey(input.runId, 100) : undefined;
        if (scope === 'attempt' && runId === undefined) {
            return undefined;
        }
        const findings: OpenFOAMCapturedReviewFinding[] = [];
        let truncated = summary.truncated;
        const ordered = [...(Array.isArray(input.findings) ? input.findings : [])].sort((left, right) => {
            const leftFinding = reviewFinding(left).finding;
            const rightFinding = reviewFinding(right).finding;
            if (leftFinding === undefined || rightFinding === undefined) {
                return 0;
            }
            return (
                ['setup', 'runtime', 'mesh', 'solver'].indexOf(leftFinding.stage) -
                    ['setup', 'runtime', 'mesh', 'solver'].indexOf(rightFinding.stage) ||
                ['error', 'warning', 'info'].indexOf(leftFinding.severity) - ['error', 'warning', 'info'].indexOf(rightFinding.severity) ||
                leftFinding.code.localeCompare(rightFinding.code) ||
                leftFinding.message.localeCompare(rightFinding.message)
            );
        });
        for (const rawFinding of ordered) {
            if (findings.length >= OPENFOAM_EVIDENCE_MAX_FINDINGS) {
                truncated = true;
                break;
            }
            const parsed = reviewFinding(rawFinding);
            if (parsed.finding === undefined) {
                truncated = true;
                continue;
            }
            truncated = truncated || parsed.truncated;
            findings.push(Object.freeze({ ...parsed.finding, id: `finding-${findings.length + 1}` }));
        }
        const assessments: OpenFOAMAssessment[] = [];
        for (const rawAssessment of Array.isArray(input.assessments) ? input.assessments : []) {
            if (assessments.length >= OPENFOAM_EVIDENCE_MAX_ASSESSMENTS) {
                truncated = true;
                break;
            }
            const parsed = assessment(rawAssessment);
            if (parsed === undefined) {
                truncated = true;
                continue;
            }
            assessments.push(Object.freeze(parsed));
        }
        const writes = exactWrites(input.writes);
        truncated = truncated || writes.truncated;
        const links = evidenceLinks(input.links);
        truncated = truncated || links.truncated;
        const plan = input.plan === undefined ? undefined : runPlan(input.plan);
        if (input.plan !== undefined && plan === undefined) {
            truncated = true;
        }
        const attemptName = fitKey(input.attemptName, 160);
        const attemptStatus = fitKey(input.attemptStatus, 64);
        const id = `openfoam-review-${globalThis.crypto.randomUUID()}`;
        const entry: OpenFOAMReviewEvidenceEntry = Object.freeze({
            kind: 'review',
            id,
            project: projectKey,
            revision: scopeRevision,
            scope,
            ...(runId !== undefined ? { runId } : {}),
            ...(attemptName !== undefined ? { attemptName } : {}),
            ...(attemptStatus !== undefined ? { attemptStatus } : {}),
            summary: summary.value,
            findings: Object.freeze(findings),
            assessments: Object.freeze(assessments),
            writes: writes.writes,
            links: links.links,
            ...(plan !== undefined ? { plan } : {}),
            truncated,
            createdAt: this.now()
        });
        this.insert(this.reviews, entry);
        return id;
    }

    /** Capture bounded study evidence and derive its verdict from the rows. */
    captureStudy(project: string, revision: string, input: OpenFOAMStudyEvidenceInput): string | undefined {
        if (input === undefined || input === null) {
            return undefined;
        }
        const projectKey = fitKey(project, 1024);
        const studyRevision = fitKey(revision, 128);
        const title = fitKey(input.title, 160);
        const method = fitKey(input.method, OPENFOAM_EVIDENCE_MAX_TEXT);
        if (projectKey === undefined || studyRevision === undefined || title === undefined || method === undefined) {
            return undefined;
        }
        if (!isStudyKind(input.studyKind)) {
            return undefined;
        }
        const unit = fitKey(input.unit, 64);
        const definition = studyDefinition(input.definition);
        const rows: OpenFOAMStudyRow[] = [];
        let truncated = definition.truncated;
        for (const rawRow of Array.isArray(input.rows) ? input.rows : []) {
            if (rows.length >= OPENFOAM_EVIDENCE_MAX_STUDY_ROWS) {
                truncated = true;
                break;
            }
            const parsed = studyRow(rawRow, rows.length, unit);
            if (parsed.row === undefined) {
                truncated = true;
                continue;
            }
            truncated = truncated || parsed.truncated;
            rows.push(Object.freeze(parsed.row));
        }
        const write = input.write === undefined ? undefined : exactWrite(input.write);
        if (input.write !== undefined && write === undefined) {
            truncated = true;
        }
        const criterion = fitKey(input.criterion, 256);
        const report = input.report === undefined ? undefined : evidenceLink(input.report);
        if (input.report !== undefined && (report === undefined || report.role !== 'report')) {
            truncated = true;
        }
        const runs: { runId: string; revision: string }[] = [];
        for (const rawRun of Array.isArray(input.runs) ? input.runs : []) {
            const entry = record(rawRun);
            const runId = fitKey(entry.runId, 100);
            const runRevision = fitKey(entry.revision, 128);
            if (runId === undefined || runRevision === undefined) {
                truncated = true;
                continue;
            }
            if (runs.length >= 8) {
                truncated = true;
                break;
            }
            runs.push({ runId, revision: runRevision });
        }
        const verdict = input.verdict ?? evaluateStudyVerdict(rows);
        const id = `openfoam-study-${globalThis.crypto.randomUUID()}`;
        const entry: OpenFOAMStudyEvidenceEntry = Object.freeze({
            kind: 'study',
            id,
            project: projectKey,
            revision: studyRevision,
            studyKind: input.studyKind,
            title,
            definition: definition.definition,
            rows: Object.freeze(rows),
            ...(unit !== undefined ? { unit } : {}),
            ...(write !== undefined ? { write } : {}),
            ...(criterion !== undefined ? { criterion } : {}),
            method,
            verdict,
            verdictDetail: fitKey(input.verdictDetail, OPENFOAM_EVIDENCE_MAX_TEXT) ?? describeStudyVerdict(verdict, rows),
            ...(report !== undefined ? { report: Object.freeze({ ...report, role: 'report' as const }) } : {}),
            runs: Object.freeze(runs),
            truncated,
            createdAt: this.now()
        });
        this.insert(this.studies, entry);
        return id;
    }

    /** Capture one validated saved-view recipe for an attempt revision. */
    captureViewRecipe(project: string, revision: string, input: OpenFOAMViewRecipeInput): string | undefined {
        if (input === undefined || input === null) {
            return undefined;
        }
        const projectKey = fitKey(project, 1024);
        const attemptRevision = fitKey(revision, 128);
        const runId = fitKey(input.runId, 100);
        if (projectKey === undefined || attemptRevision === undefined || runId === undefined) {
            return undefined;
        }
        const { inventory, truncated } = viewInventory(input.inventory);
        if (inventory.writes.length === 0 || inventory.regions.length === 0) {
            return undefined;
        }
        const plan = planOpenFOAMViewRecipe(inventory, undefined, {
            write: input.selection?.write,
            region: input.selection?.region,
            field: input.selection?.field,
            component: input.selection?.component,
            view: input.selection?.viewKind,
            clip: input.selection?.clip,
            comparisonRunId: input.selection?.comparisonRunId,
            chart: input.selection?.chart
        });
        if (!plan.ok) {
            return undefined;
        }
        const attemptName = fitKey(input.attemptName, 160);
        const attemptStatus = fitKey(input.attemptStatus, 64);
        const id = `openfoam-view-${globalThis.crypto.randomUUID()}`;
        const entry: OpenFOAMViewRecipeEntry = Object.freeze({
            kind: 'view',
            id,
            project: projectKey,
            revision: attemptRevision,
            runId,
            ...(attemptName !== undefined ? { attemptName } : {}),
            ...(attemptStatus !== undefined ? { attemptStatus } : {}),
            inventory,
            selection: Object.freeze(plan.selection),
            recipe: plan.recipe,
            truncated,
            createdAt: this.now()
        });
        this.insert(this.views, entry);
        return id;
    }

    /** Read review evidence for the same project and optional revision. */
    readReview(id: string, project: string, revision?: string): OpenFOAMReviewEvidenceEntry | undefined {
        return this.lookup(this.reviews, id, project, revision);
    }

    /** Read study evidence for the same project and optional revision. */
    readStudy(id: string, project: string, revision?: string): OpenFOAMStudyEvidenceEntry | undefined {
        return this.lookup(this.studies, id, project, revision);
    }

    /** Read saved-view evidence for the same project and optional revision. */
    readViewRecipe(id: string, project: string, revision?: string): OpenFOAMViewRecipeEntry | undefined {
        return this.lookup(this.views, id, project, revision);
    }

    /** Read engineering evidence for the same project and optional revision. */
    readEngineering(id: string, project: string, revision?: string): OpenFOAMEngineeringEvidenceEntry | undefined {
        return this.lookup(this.engineering, id, project, revision);
    }

    /** Drop every captured entry; used on project switch and session reset. */
    clear(): void {
        this.reviews.clear();
        this.studies.clear();
        this.views.clear();
        this.engineering.clear();
    }

    /** Current time; overridden by tests for deterministic expiry. */
    protected now(): number {
        return Date.now();
    }

    private insert<T extends { readonly id: string }>(map: Map<string, T>, entry: T): void {
        this.prune();
        while (map.size >= OPENFOAM_EVIDENCE_LIMIT) {
            const oldest = map.keys().next().value as string | undefined;
            if (oldest === undefined) {
                break;
            }
            map.delete(oldest);
        }
        map.set(entry.id, entry);
    }

    private lookup<T extends { readonly project: string; readonly revision: string; readonly createdAt: number }>(
        map: Map<string, T>,
        id: string,
        project: string,
        revision?: string
    ): T | undefined {
        const entry = map.get(id);
        if (entry === undefined) {
            return undefined;
        }
        if (this.now() - entry.createdAt >= OPENFOAM_EVIDENCE_TTL_MS) {
            map.delete(id);
            return undefined;
        }
        if (entry.project !== project) {
            return undefined;
        }
        if (revision !== undefined && entry.revision !== revision) {
            return undefined;
        }
        return entry;
    }

    private prune(): void {
        const now = this.now();
        for (const map of [this.reviews, this.studies, this.views, this.engineering] as const) {
            for (const [id, entry] of map) {
                if (now - entry.createdAt >= OPENFOAM_EVIDENCE_TTL_MS) {
                    map.delete(id);
                }
            }
        }
    }
}
