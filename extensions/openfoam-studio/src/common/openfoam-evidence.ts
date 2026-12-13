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
 * Shared evidence primitives for the OpenFOAM Studio review, monitoring, and
 * reporting surfaces.
 *
 * Review findings keep the existing severity, code, and message contract and
 * add a stage, a scope, and a closed set of navigation targets. Evidence that
 * is persisted with a saved attempt stores attempt-relative references only;
 * absolute paths are resolved by the backend that owns the attempt.
 *
 * @module openfoam-studio/common
 */

import type { OpenFOAMFinding, OpenFOAMFindingSeverity } from './openfoam-state-schema';

/** Coarse phase a review finding belongs to. */
export type OpenFOAMReviewStage = 'setup' | 'runtime' | 'mesh' | 'solver';

/** Whether a finding describes the active draft or a saved attempt. */
export type OpenFOAMReviewScope = 'draft' | 'attempt';

/**
 * One closed navigation target for a review finding.
 *
 * - `case-field` focuses a Case form control by dotted path.
 * - `log` opens an owned log at a one-based line number.
 * - `patch` selects a named region/patch in the boundary or field views.
 * - `artifact` opens an attempt-owned mesh, field, log, or evidence file.
 */
export type OpenFOAMFindingLocation =
    | { kind: 'case-field'; path: string }
    | { kind: 'log'; log: string; line: number }
    | { kind: 'patch'; region?: string; patch: string }
    | { kind: 'artifact'; path: string; role: 'mesh' | 'field' | 'log' | 'evidence' };

/** A stable, reviewable finding with an optional navigation target. */
export interface OpenFOAMReviewFinding {
    severity: OpenFOAMFindingSeverity;
    /** Stable machine-readable code (`openfoam.*`). */
    code: string;
    stage: OpenFOAMReviewStage;
    scope: OpenFOAMReviewScope;
    /** Concrete message shown first in a finding row. */
    message: string;
    /** Optional suggested fix owned by the surface that can apply it. */
    suggestion?: string;
    /** Short source label such as `checkMesh` or `system/fvSchemes`. */
    source?: string;
    /** One bounded supporting line, kept separate from the message. */
    evidence?: string;
    /** Navigation target when the producer has concrete evidence. */
    location?: OpenFOAMFindingLocation;
}

/** Outcome of one numerical or process check. */
export type OpenFOAMAssessmentState = 'passed' | 'failed' | 'unavailable' | 'notEvaluated';

/** One independent assessment shown in saved-run evidence. */
export interface OpenFOAMAssessment {
    /** Stable id such as `completion`, `convergence`, `conservation`, or `fields`. */
    id: 'completion' | 'convergence' | 'conservation' | 'fields';
    label: string;
    state: OpenFOAMAssessmentState;
    /** Human-readable detail, including why a check is unavailable. */
    detail?: string;
    /** Criterion actually applied, such as `initial residual < 1e-5`. */
    criterion?: string;
    /** Measurement source such as `log.icoFoam` or the sampled Results budget. */
    source?: string;
    /** Unit of the measured value when the criterion is numerical. */
    unit?: string;
    /** Evaluated sample window in solver time labels. */
    window?: { from: string; to: string };
}

/** Exact OpenFOAM write identity used by charts, viewers, and reports. */
export interface OpenFOAMExactWrite {
    /** Exact written directory name, for example `0.1` or `1e-05`. */
    id: string;
    /** Parsed physical value used for axes and comparisons. */
    value: number;
    /** Native time unit recorded by the solver. */
    unit: 's' | 'h';
}

/** Attempt-relative evidence reference. Absolute paths never enter saved payloads. */
export interface OpenFOAMEvidenceReference {
    /** Attempt-relative path inside the owned saved run. */
    path: string;
    role: 'input' | 'log' | 'mesh' | 'field' | 'report' | 'evidence';
}

/** Current version of the saved-run evidence envelope. */
export const OPENFOAM_RUN_EVIDENCE_VERSION = 1;

/**
 * Additive evidence persisted beside a saved attempt.
 *
 * Older attempts without this file derive what they can from their owned logs
 * and snapshots; readers must treat the file as optional.
 */
export interface OpenFOAMRunEvidence {
    version: typeof OPENFOAM_RUN_EVIDENCE_VERSION;
    runId: string;
    /** ISO timestamp when the evidence was generated. */
    generatedAt: string;
    /** Terminal process status observed by the producer. */
    status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
    assessments: OpenFOAMAssessment[];
    findings?: OpenFOAMReviewFinding[];
    /** Exact writes inspected by the evidence, when known. */
    writes?: OpenFOAMExactWrite[];
    /** Attempt-relative artifacts referenced by findings or assessments. */
    references?: OpenFOAMEvidenceReference[];
}

/** Convert an existing finding into a staged review finding. */
export function reviewFinding(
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
        suggestion: finding.suggestion,
        location
    };
}

/** One-line location summary used by finding rows. */
export function describeFindingLocation(location: OpenFOAMFindingLocation | undefined): string | undefined {
    if (location === undefined) {
        return undefined;
    }
    switch (location.kind) {
        case 'case-field':
            return location.path;
        case 'log':
            return location.line > 0 ? `${location.log}:${location.line}` : location.log;
        case 'patch':
            return location.region ? `${location.region} / ${location.patch}` : location.patch;
        case 'artifact':
            return location.path;
    }
}

/** Blocking findings are errors that prevent the reviewed action. */
export function isBlockingReviewFinding(finding: OpenFOAMReviewFinding): boolean {
    return finding.severity === 'error';
}

/** Deterministic display order: stage, then severity, then stable code. */
export function compareReviewFindings(left: OpenFOAMReviewFinding, right: OpenFOAMReviewFinding): number {
    const stages: readonly OpenFOAMReviewStage[] = ['setup', 'runtime', 'mesh', 'solver'];
    const severities: readonly OpenFOAMFindingSeverity[] = ['error', 'warning', 'info'];
    return (
        stages.indexOf(left.stage) - stages.indexOf(right.stage) ||
        severities.indexOf(left.severity) - severities.indexOf(right.severity) ||
        left.code.localeCompare(right.code) ||
        left.message.localeCompare(right.message)
    );
}

/** True when a persisted assessment is conclusive. */
export function isConclusiveAssessment(assessment: OpenFOAMAssessment): boolean {
    return assessment.state === 'passed' || assessment.state === 'failed';
}
