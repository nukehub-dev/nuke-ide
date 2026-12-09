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
 * Shared Run Review contracts for OpenFOAM Studio.
 *
 * The browser assembles a read-only review from data that is already loaded.
 * Saved attempts persist optional evidence beside the attempt, so an older
 * attempt without evidence still derives what it can from `run.json`, the
 * solver result, and its owned logs.
 *
 * @module openfoam-studio/common
 */

import type { OpenFOAMFinding, OpenFOAMFindingSeverity } from './openfoam-state-schema';
import {
    OPENFOAM_RUN_EVIDENCE_VERSION,
    type OpenFOAMAssessment,
    type OpenFOAMAssessmentState,
    type OpenFOAMEvidenceReference,
    type OpenFOAMExactWrite,
    type OpenFOAMFindingLocation,
    type OpenFOAMReviewFinding,
    type OpenFOAMReviewScope,
    type OpenFOAMReviewStage,
    type OpenFOAMRunEvidence
} from './openfoam-evidence';
import type { FfnResidual, SavedFfnRun } from './openfoam-studio-protocol';

/** How the current inputs relate to the retained build/check. */
export type OpenFOAMReviewState = 'unsaved-draft' | 'built-matching' | 'stale-build' | 'unchecked';

/** Probe that produced a readiness response. */
export type OpenFOAMReviewProbeAction = 'build' | 'local' | 'remote' | 'fields';

/** Runtime target a review was prepared for. */
export type OpenFOAMReviewTargetKind = 'local' | 'remote';

/** A usable estimate value. */
export interface OpenFOAMReviewEstimateAvailable {
    state: 'available';
    value: number;
    unit: string;
    /** Optional qualifier such as `up to` or `fixed step`. */
    detail?: string;
}

/** An estimate that cannot be made from the available evidence. */
export interface OpenFOAMReviewEstimateUnavailable {
    state: 'unavailable';
    /** Honest reason shown instead of a number. */
    reason: string;
}

/** Estimated cells or planned writes from evidence that matches the review. */
export type OpenFOAMReviewEstimate = OpenFOAMReviewEstimateAvailable | OpenFOAMReviewEstimateUnavailable;

/** Revisions captured when a review was assembled. */
export interface OpenFOAMReviewFreshness {
    /** Input revision the review was assembled from. */
    reviewedInputRevision: string;
    /** Runtime revision the review was assembled from. */
    reviewedRuntimeRevision: string;
    /** Input revision known when the review is displayed. */
    currentInputRevision: string;
    /** Runtime revision known when the review is displayed. */
    currentRuntimeRevision: string;
}

/** Revisions compared by {@link isReviewStale}. */
export interface OpenFOAMReviewRevisions {
    inputRevision: string;
    runtimeRevision: string;
}

/** Counted finding severities. */
export interface OpenFOAMReviewCounts {
    error: number;
    warning: number;
    info: number;
}

/** Grid of facts shown above the Run action. */
export interface OpenFOAMReviewSummary {
    /** One-line review outcome, such as `Ready to run`. */
    headline: string;
    /** Optional honest explanation for the outcome. */
    detail?: string;
    /** Case, template, or draft name being reviewed. */
    subject: string;
    /** Project family that supplied the review. */
    caseKind: 'template' | 'custom' | 'external' | 'draft';
    /** Selected solver or an explicit selection prompt. */
    solver: string;
    /** Local or remote launch target. */
    target: { kind: OpenFOAMReviewTargetKind; label: string };
    /** MPI rank count used by the review. */
    ranks: number;
    /** Effective toolchain selection or inherited environment, when known. */
    toolchain?: string;
    /** Retained mesh readiness. */
    mesh: { ready: boolean; label: string; detail?: string };
    /** Time and write controls seen by the review. */
    time: {
        unit: 's';
        endTime?: number;
        deltaT?: number;
        writeInterval?: number;
        writeControl?: string;
        adjustTimeStep?: boolean;
    };
    /** Finding counts across every stage. */
    counts: OpenFOAMReviewCounts;
}

/** Findings for one review stage. */
export interface OpenFOAMReviewGroup {
    stage: OpenFOAMReviewStage;
    label: string;
    findings: OpenFOAMReviewFinding[];
}

/** Base shape for a next action that maps onto an existing Studio surface. */
interface OpenFOAMReviewActionBase {
    /** Sentence-case action label rendered on the primary or row button. */
    label: string;
}

/** Artifact roles a review may open. */
export type OpenFOAMReviewArtifactRole = 'mesh' | 'field' | 'log' | 'evidence';

/**
 * Exactly one primary action proposed by the review.
 *
 * The variants are closed so a caller can map each one to an existing
 * control: a Case field, the environment controls, the Run action, a log line,
 * or an owned artifact. A review never launches a process by itself.
 */
export type OpenFOAMReviewNextAction =
    | { kind: 'none' }
    | (OpenFOAMReviewActionBase & { kind: 'run' })
    | (OpenFOAMReviewActionBase & { kind: 'focus-case-field'; path: string })
    | (OpenFOAMReviewActionBase & { kind: 'choose-python' })
    | (OpenFOAMReviewActionBase & { kind: 'review-source' })
    | (OpenFOAMReviewActionBase & { kind: 'edit-remote-profile' })
    | (OpenFOAMReviewActionBase & { kind: 'test-connection' })
    | (OpenFOAMReviewActionBase & { kind: 'check-again' })
    | (OpenFOAMReviewActionBase & { kind: 'open-log'; log: string; line: number })
    | (OpenFOAMReviewActionBase & { kind: 'open-live-log' })
    | (OpenFOAMReviewActionBase & { kind: 'open-artifact'; path: string; role: OpenFOAMReviewArtifactRole });

/** Stable next-action discriminator. */
export type OpenFOAMReviewActionKind = OpenFOAMReviewNextAction['kind'];

/** A next action that carries a concrete command. */
export type OpenFOAMReviewAction = Exclude<OpenFOAMReviewNextAction, { kind: 'none' }>;

/**
 * Source or provenance shown beside a review.
 *
 * A source never contains a user home path. Runtime selections are summarized
 * by the values the existing runtime editors already display.
 */
export type OpenFOAMReviewSource =
    | { kind: 'validation'; label: string }
    | { kind: 'readiness'; label: string; action: OpenFOAMReviewProbeAction }
    | { kind: 'build'; label: string; buildId?: string }
    | { kind: 'runtime'; label: string; pythonCommand?: string; bashrc?: string; remoteHost?: string }
    | { kind: 'run'; label: string; runId?: string }
    | { kind: 'live-stream'; label: string; jobId?: string };

/** Complete read-only launch review. */
export interface OpenFOAMRunReview {
    /** Relationship between the current inputs and the retained build. */
    state: OpenFOAMReviewState;
    /** True when a newer input or runtime revision arrived after assembly. */
    superseded: boolean;
    summary: OpenFOAMReviewSummary;
    /** Non-empty stages in setup, runtime, mesh, solver order. */
    groups: OpenFOAMReviewGroup[];
    /** Error findings that block the reviewed action. */
    blockers: OpenFOAMReviewFinding[];
    /** Exactly one primary next action, or `none` for an unavailable review. */
    nextAction: OpenFOAMReviewNextAction;
    estimates: { cells: OpenFOAMReviewEstimate; writes: OpenFOAMReviewEstimate };
    freshness: OpenFOAMReviewFreshness;
    /** Evidence sources that contributed to this review. */
    sources: OpenFOAMReviewSource[];
}

/** Human-readable stage labels used by the group headers. */
export const OPENFOAM_REVIEW_STAGE_LABEL: Record<OpenFOAMReviewStage, string> = {
    setup: 'Setup',
    runtime: 'Runtime',
    mesh: 'Mesh',
    solver: 'Solver'
};

/** Action for a row that carries a navigation location. */
export function reviewLocationAction(location: OpenFOAMFindingLocation, label?: string): OpenFOAMReviewAction {
    switch (location.kind) {
        case 'case-field':
            return { kind: 'focus-case-field', label: label ?? `Review ${location.path}`, path: location.path };
        case 'log':
            return { kind: 'open-log', label: label ?? 'Open log', log: location.log, line: location.line };
        case 'patch':
            return { kind: 'focus-case-field', label: label ?? `Review patch ${location.patch}`, path: `patches.${location.patch}` };
        case 'artifact':
            return {
                kind: 'open-artifact',
                label: label ?? `Open ${location.role}`,
                path: location.path,
                role: location.role
            };
    }
}

/** True when the reviewed revisions differ from the supplied current revisions. */
export function isReviewStale(review: Pick<OpenFOAMRunReview, 'freshness'>, current: OpenFOAMReviewRevisions): boolean {
    return (
        review.freshness.reviewedInputRevision !== current.inputRevision ||
        review.freshness.reviewedRuntimeRevision !== current.runtimeRevision
    );
}

/**
 * Mark an older review as superseded by a newer input or runtime revision.
 *
 * Assembly is synchronous, but a probe or other async response can arrive
 * after the case was edited. The returned review keeps its observed details
 * for context while the state and primary action stop implying it is current.
 */
export function supersedeReview(review: OpenFOAMRunReview, current: OpenFOAMReviewRevisions): OpenFOAMRunReview {
    if (!isReviewStale(review, current)) {
        return review;
    }
    return {
        ...review,
        superseded: true,
        freshness: {
            ...review.freshness,
            currentInputRevision: current.inputRevision,
            currentRuntimeRevision: current.runtimeRevision
        },
        summary: {
            ...review.summary,
            headline: 'Review superseded',
            detail: 'The case or runtime changed after this review. Check again before running.'
        },
        nextAction: { kind: 'check-again', label: 'Check again' }
    };
}

/**
 * Validate an attempt-relative evidence path.
 *
 * Absolute paths, drive letters, dot segments, empty segments, and control
 * characters never enter a saved evidence payload.
 */
export function isAttemptRelativePath(value: unknown): value is string {
    if (typeof value !== 'string' || value.length === 0 || value.length > 512 || /[\u0000-\u001f]/.test(value)) {
        return false;
    }
    if (value.startsWith('/') || value.startsWith('\\') || value.includes('\\') || /^[A-Za-z]:/.test(value)) {
        return false;
    }
    return value.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

const REVIEW_STAGES: readonly OpenFOAMReviewStage[] = ['setup', 'runtime', 'mesh', 'solver'];
const REVIEW_SCOPES: readonly OpenFOAMReviewScope[] = ['draft', 'attempt'];
const SEVERITIES: readonly OpenFOAMFindingSeverity[] = ['error', 'warning', 'info'];
const ASSESSMENT_IDS: readonly OpenFOAMAssessment['id'][] = ['completion', 'convergence', 'conservation', 'fields'];
const ASSESSMENT_STATES: readonly OpenFOAMAssessmentState[] = ['passed', 'failed', 'unavailable', 'notEvaluated'];
const EVIDENCE_STATUSES: readonly OpenFOAMRunEvidence['status'][] = ['succeeded', 'failed', 'cancelled', 'interrupted'];
const REFERENCE_ROLES: readonly OpenFOAMEvidenceReference['role'][] = ['input', 'log', 'mesh', 'field', 'report', 'evidence'];
const ARTIFACT_ROLES: readonly OpenFOAMReviewArtifactRole[] = ['mesh', 'field', 'log', 'evidence'];

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
    return values.find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim();
}

function boundedText(value: unknown, max: number): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
    return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function optionalText(value: unknown, max: number): string | undefined {
    return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
        ? value
        : undefined;
}

/** Validate one closed navigation target. */
export function parseFindingLocation(value: unknown): OpenFOAMFindingLocation | undefined {
    if (!isRecord(value) || typeof value.kind !== 'string') {
        return undefined;
    }
    switch (value.kind) {
        case 'case-field':
            return boundedText(value.path, 200) ? { kind: 'case-field', path: value.path } : undefined;
        case 'log':
            return isAttemptRelativePath(value.log) && Number.isInteger(value.line) && (value.line as number) > 0
                ? { kind: 'log', log: value.log, line: value.line as number }
                : undefined;
        case 'patch': {
            if (!boundedText(value.patch, 200)) {
                return undefined;
            }
            const region = optionalText(value.region, 200);
            return { kind: 'patch', patch: value.patch, ...(region === undefined ? {} : { region }) };
        }
        case 'artifact':
            return isAttemptRelativePath(value.path) && oneOf(value.role, ARTIFACT_ROLES)
                ? { kind: 'artifact', path: value.path, role: value.role }
                : undefined;
        default:
            return undefined;
    }
}

function parseReviewFinding(value: unknown): OpenFOAMReviewFinding | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    const { severity, code, stage, scope, message } = value;
    if (
        !oneOf(severity, SEVERITIES) ||
        !boundedText(code, 120) ||
        !oneOf(stage, REVIEW_STAGES) ||
        !oneOf(scope, REVIEW_SCOPES) ||
        !boundedText(message, 2000)
    ) {
        return undefined;
    }
    const finding: OpenFOAMReviewFinding = { severity, code, stage, scope, message };
    const suggestion = optionalText(value.suggestion, 2000);
    if (suggestion !== undefined) {
        finding.suggestion = suggestion;
    }
    const source = optionalText(value.source, 200);
    if (source !== undefined) {
        finding.source = source;
    }
    const evidence = optionalText(value.evidence, 4000);
    if (evidence !== undefined) {
        finding.evidence = evidence;
    }
    const location = parseFindingLocation(value.location);
    if (location !== undefined) {
        finding.location = location;
    }
    return finding;
}

function parseAssessment(value: unknown): OpenFOAMAssessment | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    const { id, label, state } = value;
    if (!oneOf(id, ASSESSMENT_IDS) || !boundedText(label, 120) || !oneOf(state, ASSESSMENT_STATES)) {
        return undefined;
    }
    const assessment: OpenFOAMAssessment = { id, label, state };
    const detail = optionalText(value.detail, 2000);
    if (detail !== undefined) {
        assessment.detail = detail;
    }
    const criterion = optionalText(value.criterion, 400);
    if (criterion !== undefined) {
        assessment.criterion = criterion;
    }
    const source = optionalText(value.source, 200);
    if (source !== undefined) {
        assessment.source = source;
    }
    const unit = optionalText(value.unit, 80);
    if (unit !== undefined) {
        assessment.unit = unit;
    }
    if (isRecord(value.window) && boundedText(value.window.from, 80) && boundedText(value.window.to, 80)) {
        assessment.window = { from: value.window.from, to: value.window.to };
    }
    return assessment;
}

function parseExactWrite(value: unknown): OpenFOAMExactWrite | undefined {
    if (!isRecord(value) || !boundedText(value.id, 80) || typeof value.value !== 'number' || !Number.isFinite(value.value)) {
        return undefined;
    }
    if (value.unit !== 's' && value.unit !== 'h') {
        return undefined;
    }
    return { id: value.id, value: value.value, unit: value.unit };
}

function parseReference(value: unknown): OpenFOAMEvidenceReference | undefined {
    if (!isRecord(value) || !isAttemptRelativePath(value.path) || !oneOf(value.role, REFERENCE_ROLES)) {
        return undefined;
    }
    return { path: value.path, role: value.role };
}

/**
 * Validate optional persisted attempt evidence.
 *
 * Unknown additive fields survive validation so a newer producer can extend
 * the envelope without breaking this reader. A missing, older, or corrupt
 * envelope returns `undefined`; callers derive what they can from the attempt.
 */
export function parseRunEvidence(value: unknown): OpenFOAMRunEvidence | undefined {
    if (!isRecord(value) || value.version !== OPENFOAM_RUN_EVIDENCE_VERSION) {
        return undefined;
    }
    if (!boundedText(value.runId, 100) || !boundedText(value.generatedAt, 64) || !Number.isFinite(Date.parse(value.generatedAt))) {
        return undefined;
    }
    if (!oneOf(value.status, EVIDENCE_STATUSES)) {
        return undefined;
    }
    const assessments = Array.isArray(value.assessments)
        ? value.assessments.map(parseAssessment).filter((entry): entry is OpenFOAMAssessment => entry !== undefined)
        : [];
    const findings = Array.isArray(value.findings)
        ? value.findings.map(parseReviewFinding).filter((entry): entry is OpenFOAMReviewFinding => entry !== undefined)
        : [];
    const writes = Array.isArray(value.writes)
        ? value.writes.map(parseExactWrite).filter((entry): entry is OpenFOAMExactWrite => entry !== undefined)
        : [];
    const references = Array.isArray(value.references)
        ? value.references.map(parseReference).filter((entry): entry is OpenFOAMEvidenceReference => entry !== undefined)
        : [];
    const envelope = value as unknown as OpenFOAMRunEvidence;
    return {
        ...envelope,
        version: OPENFOAM_RUN_EVIDENCE_VERSION,
        runId: value.runId,
        generatedAt: value.generatedAt,
        status: value.status,
        assessments,
        ...(value.findings === undefined ? {} : { findings }),
        ...(value.writes === undefined ? {} : { writes }),
        ...(value.references === undefined ? {} : { references })
    };
}

/** Convert a state-schema finding into a staged review finding without a location. */
export function stagedReviewFinding(
    finding: OpenFOAMFinding,
    stage: OpenFOAMReviewStage,
    scope: OpenFOAMReviewScope,
    location?: OpenFOAMFindingLocation
): OpenFOAMReviewFinding {
    return {
        severity: finding.severity,
        code: finding.code,
        stage,
        scope,
        message: finding.message,
        ...(finding.suggestion === undefined ? {} : { suggestion: finding.suggestion }),
        ...(location === undefined ? {} : { location })
    };
}

/** Signed mass or heat budget supplied by an existing measurement surface. */
export interface OpenFOAMConservationEvidence {
    /** Signed imbalance in `unit`; positive and negative are preserved. */
    imbalance: number;
    /** Reference flow or power used to judge the imbalance. */
    reference?: number;
    /** Absolute tolerance in `unit`. */
    tolerance: number;
    unit: string;
    /** Terms that were measured, such as `inlet enthalpy flux`. */
    terms?: readonly string[];
    /** Terms that are missing from the budget. */
    missingTerms?: readonly string[];
    source?: string;
    window?: { from: string; to: string };
}

/** Locally available written fields for one attempt. */
export interface OpenFOAMFieldAvailability {
    available: boolean;
    /** False when the latest inspected write is incomplete. */
    complete?: boolean;
    regions?: number;
    writes?: number;
    firstWrite?: string;
    lastWrite?: string;
    source?: string;
    detail?: string;
}

/** Optional evidence consumed by {@link deriveRunAssessments}. */
export interface OpenFOAMRunAssessmentEvidence {
    /** Persisted attempt evidence, when `evidence.json` exists and validates. */
    record?: OpenFOAMRunEvidence;
    fields?: OpenFOAMFieldAvailability;
    conservation?: OpenFOAMConservationEvidence;
    /** Override for the documented initial-residual criterion. */
    convergence?: { threshold?: number; criterion?: string };
}

/** Documented initial-residual convergence preset. */
export const OPENFOAM_CONVERGENCE_THRESHOLD = 1e-5;

/** Human-readable criterion for the documented preset. */
export function convergenceCriterion(threshold: number = OPENFOAM_CONVERGENCE_THRESHOLD): string {
    return `every latest initial residual < ${criterionNumber(threshold)}`;
}

function criterionNumber(value: number): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    if (value === 0) {
        return '0';
    }
    const magnitude = Math.abs(value);
    if (magnitude >= 1e-3 && magnitude < 1e6) {
        return String(value);
    }
    return value.toExponential();
}

function persistedAssessment(record: OpenFOAMRunEvidence | undefined, id: OpenFOAMAssessment['id']): OpenFOAMAssessment | undefined {
    return record?.assessments.find((assessment) => assessment.id === id);
}

function writeWindow(record: OpenFOAMRunEvidence | undefined): { from: string; to: string } | undefined {
    const writes = record?.writes;
    if (writes === undefined || writes.length === 0) {
        return undefined;
    }
    const ordered = [...writes].sort((left, right) => left.value - right.value || left.id.localeCompare(right.id));
    return { from: ordered[0].id, to: ordered[ordered.length - 1].id };
}

function completionAssessment(run: SavedFfnRun): OpenFOAMAssessment {
    const base = { id: 'completion' as const, label: 'Completion', source: 'run.json' };
    switch (run.status) {
        case 'running':
            return { ...base, state: 'notEvaluated', detail: 'The solver process is still running.' };
        case 'succeeded':
            return { ...base, state: 'passed', detail: 'The solver process completed successfully.' };
        case 'cancelled':
            return { ...base, state: 'failed', detail: 'The run was cancelled before the solver completed.' };
        case 'interrupted':
            return { ...base, state: 'failed', detail: 'The owning backend stopped before the attempt finished.' };
        case 'failed':
            return {
                ...base,
                state: 'failed',
                detail: firstNonEmpty(run.result?.error) ?? 'The solver process failed.'
            };
    }
}

function convergenceAssessment(run: SavedFfnRun, evidence: OpenFOAMRunAssessmentEvidence): OpenFOAMAssessment {
    const threshold = evidence.convergence?.threshold ?? OPENFOAM_CONVERGENCE_THRESHOLD;
    const criterion = evidence.convergence?.criterion ?? convergenceCriterion(threshold);
    const window = writeWindow(evidence.record);
    const base = {
        id: 'convergence' as const,
        label: 'Convergence',
        criterion,
        source: 'result.residuals',
        unit: 'initial residual',
        ...(window === undefined ? {} : { window })
    };
    const residuals: FfnResidual[] = (run.result?.residuals ?? []).filter(
        (residual) => typeof residual.value === 'number' && Number.isFinite(residual.value)
    );
    if (run.status === 'running') {
        return { ...base, state: 'notEvaluated', detail: 'The run is still solving; final residuals are not available.' };
    }
    if (residuals.length === 0) {
        const persisted = persistedAssessment(evidence.record, 'convergence');
        return (
            persisted ?? {
                ...base,
                state: 'unavailable',
                detail: 'No residual history was recorded for this attempt.'
            }
        );
    }
    const worst = residuals.reduce((largest, residual) => Math.max(largest, residual.value), Number.NEGATIVE_INFINITY);
    const passed = residuals.every((residual) => residual.value < threshold);
    return {
        ...base,
        state: passed ? 'passed' : 'failed',
        detail: `Worst latest initial residual ${criterionNumber(worst)} across ${residuals.length} ${
            residuals.length === 1 ? 'equation' : 'equations'
        }.`
    };
}

function conservationAssessment(run: SavedFfnRun, evidence: OpenFOAMRunAssessmentEvidence): OpenFOAMAssessment {
    const budget = evidence.conservation;
    const base = {
        id: 'conservation' as const,
        label: 'Conservation',
        unit: 'signed imbalance',
        source: 'supplied balance'
    };
    if (budget !== undefined) {
        const missing = [...(budget.missingTerms ?? [])];
        const criterion = `|imbalance| ≤ ${criterionNumber(budget.tolerance)} ${budget.unit}`;
        if (missing.length > 0) {
            return {
                ...base,
                state: 'notEvaluated',
                criterion,
                unit: budget.unit,
                source: firstNonEmpty(budget.source) ?? 'supplied balance',
                detail: `Missing balance terms: ${missing.join(', ')}.`,
                ...(budget.window === undefined ? {} : { window: budget.window })
            };
        }
        if (!Number.isFinite(budget.imbalance) || !Number.isFinite(budget.tolerance) || budget.tolerance < 0) {
            return {
                ...base,
                state: 'unavailable',
                criterion,
                unit: budget.unit,
                detail: 'The supplied conservation evidence is incomplete.'
            };
        }
        const passed = Math.abs(budget.imbalance) <= budget.tolerance;
        const reference = positiveNumber(budget.reference)
            ? ` against a reference of ${criterionNumber(budget.reference)} ${budget.unit}`
            : '';
        const terms = budget.terms !== undefined && budget.terms.length > 0 ? ` Terms: ${budget.terms.join(', ')}.` : '';
        return {
            ...base,
            state: passed ? 'passed' : 'failed',
            criterion,
            unit: budget.unit,
            source: firstNonEmpty(budget.source) ?? 'supplied balance',
            detail: `Signed imbalance ${criterionNumber(budget.imbalance)} ${budget.unit}${reference}.${terms}`,
            ...(budget.window === undefined ? {} : { window: budget.window })
        };
    }
    const persisted = persistedAssessment(evidence.record, 'conservation');
    if (persisted !== undefined) {
        return persisted;
    }
    if (run.status === 'running') {
        return {
            ...base,
            state: 'notEvaluated',
            detail: 'The run is still solving; conservation is checked from a completed write.'
        };
    }
    return {
        ...base,
        state: 'unavailable',
        detail: 'No signed mass or heat balance was supplied. Missing: flow balance and heat balance.'
    };
}

function stopDescription(run: SavedFfnRun): string {
    switch (run.status) {
        case 'cancelled':
            return 'the cancelled run';
        case 'interrupted':
            return 'the interrupted run';
        default:
            return 'the stopped run';
    }
}

function fieldsAssessment(run: SavedFfnRun, evidence: OpenFOAMRunAssessmentEvidence): OpenFOAMAssessment {
    const fields = evidence.fields;
    const base = {
        id: 'fields' as const,
        label: 'Field availability',
        criterion: 'at least one complete local write',
        unit: 'written times',
        source: firstNonEmpty(fields?.source) ?? 'saved attempt case'
    };
    if (fields !== undefined) {
        const count = positiveNumber(fields.writes) ? Math.floor(fields.writes) : 0;
        const regions = positiveNumber(fields.regions) ? Math.floor(fields.regions) : 0;
        if (!fields.available) {
            return {
                ...base,
                state: 'unavailable',
                detail: firstNonEmpty(fields.detail) ?? 'No locally available written fields were found.'
            };
        }
        if (fields.complete === false) {
            return {
                ...base,
                state: 'failed',
                detail: firstNonEmpty(fields.detail) ?? 'The latest inspected write is incomplete.'
            };
        }
        const regionText = regions > 0 ? ` across ${regions} ${regions === 1 ? 'region' : 'regions'}` : '';
        const lastWrite = firstNonEmpty(fields.lastWrite);
        return {
            ...base,
            state: 'passed',
            detail: `${count > 0 ? `${count} ${count === 1 ? 'write' : 'writes'}` : 'A local write'}${regionText}${
                lastWrite === undefined ? '' : `; latest ${lastWrite}`
            }.`
        };
    }
    const persisted = persistedAssessment(evidence.record, 'fields');
    if (persisted !== undefined) {
        return persisted;
    }
    if (run.status === 'running') {
        return { ...base, state: 'notEvaluated', detail: 'The solver is still running; no final write has been inspected.' };
    }
    if (run.caseDirectory !== undefined) {
        return {
            ...base,
            state: 'notEvaluated',
            detail: `${stopDescription(run).charAt(0).toUpperCase() + stopDescription(run).slice(1)} has a local case directory. Open Fields to read its written times.`
        };
    }
    if (run.remote !== undefined) {
        return {
            ...base,
            state: 'unavailable',
            detail: 'The remote attempt has no local field copy. Download a written time in Run.'
        };
    }
    return { ...base, state: 'unavailable', detail: 'The attempt has no readable local fields.' };
}

/**
 * Derive the four independent saved-run assessments.
 *
 * Completion always comes from the process status. Numerical verdicts use the
 * persisted evidence when supplied, and otherwise derive only what the saved
 * result supports. A succeeded process with failed conservation stays
 * `passed` for completion and `failed` for conservation.
 */
export function deriveRunAssessments(run: SavedFfnRun, evidence: OpenFOAMRunAssessmentEvidence = {}): OpenFOAMAssessment[] {
    return [
        completionAssessment(run),
        convergenceAssessment(run, evidence),
        conservationAssessment(run, evidence),
        fieldsAssessment(run, evidence)
    ];
}
