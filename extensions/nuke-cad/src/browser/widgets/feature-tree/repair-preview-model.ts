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
 * Pure repair-preview interaction model for the Feature Tree.
 *
 * Builds transient highlight requests from current repair candidates, validates
 * stale/stamped results before applying a repair, and owns the rapid-hover-safe
 * request state machine. The viewport coordinator resolves the request against
 * its current tessellation and renders the disposable overlay.
 *
 * @module nuke-cad/browser/widgets/feature-tree
 */

import type { NukeCadDocument } from '../../../common/cad-document';
import type { ReferenceResolutionCandidate, ReferenceResolutionResult } from '../../../common/nuke-cad-protocol';
import type { EdgeFingerprint, FaceFingerprint, TopologyRef } from '../../../common/topology-refs';
import {
    edgeFingerprintsEquivalent,
    faceFingerprintsEquivalent,
    isRepairPreviewProvenance,
    isValidRepairEdgeFingerprint,
    isValidRepairFaceFingerprint,
    readRepairPreviewProvenance,
    repairPreviewProvenanceMatches,
    resolveRepairPreviewCandidate,
    type RepairPreviewProvenance,
    type RepairPreviewResolution,
    type RepairPreviewTarget,
    type RepairPreviewTessellation,
    type RepairReferenceCandidate
} from '../../geometry/repair-preview';

export const REPAIR_PREVIEW_UNAVAILABLE_TEXT = 'Preview unavailable for this build';
export const REPAIR_RESULT_STALE_REASON = 'Reference results are stale. Rebuild geometry before applying a repair.';
export const REPAIR_BUILD_FAILED_REASON = 'The last build failed. Rebuild geometry before applying a repair.';
export const REPAIR_PROVENANCE_UNAVAILABLE_REASON =
    'The current build provenance is unavailable. Rebuild geometry before applying a repair.';
export const REPAIR_MISSING_FINGERPRINT_REASON = 'This candidate has no fingerprint and cannot be applied.';
export const REPAIR_INVALID_FINGERPRINT_REASON = 'This candidate fingerprint is invalid for the reference kind.';
export const REPAIR_REFERENCE_MISSING_REASON = 'The referenced feature or path is no longer available.';
export const REPAIR_REFERENCE_CHANGED_REASON = 'The reference changed. Reopen repair to review the current candidates.';
export const REPAIR_CANDIDATE_STALE_REASON = 'This repair candidate is no longer current. Reopen repair.';
export const REPAIR_NO_DOCUMENT_REASON = 'No CAD document is active.';

/** Epoch/revision observed when the current reference result array was installed. */
export interface RepairReferenceObservation {
    readonly documentEpoch: number;
    readonly revision: number;
}

/** Transient request emitted to the viewport coordinator on candidate hover/focus. */
export interface RepairPreviewRequest {
    readonly ownerToken: number;
    readonly documentEpoch: number;
    readonly revision: number;
    readonly buildGeneration: number;
    readonly meshGeneration: number;
    readonly buildStamp?: string;
    readonly featureId: string;
    readonly path: string;
    readonly kind: 'face' | 'edge';
    readonly sourceFeatureId?: string;
    readonly sourceBodyId?: string;
    readonly candidateId?: string;
    readonly candidateFingerprint: FaceFingerprint | EdgeFingerprint;
    readonly resolution: RepairPreviewResolution;
}

/** Request data before the Feature Tree assigns its monotonically increasing owner token. */
export interface RepairPreviewRequestTemplate {
    readonly featureId: string;
    readonly path: string;
    readonly kind: 'face' | 'edge';
    readonly sourceFeatureId?: string;
    readonly sourceBodyId?: string;
    readonly candidateId?: string;
    readonly candidateFingerprint: FaceFingerprint | EdgeFingerprint;
    readonly provenance: RepairPreviewProvenance;
    readonly resolution: RepairPreviewResolution;
}

export function createRepairPreviewRequest(ownerToken: number, template: RepairPreviewRequestTemplate): RepairPreviewRequest {
    return {
        ownerToken,
        documentEpoch: template.provenance.documentEpoch,
        revision: template.provenance.revision,
        buildGeneration: template.provenance.buildGeneration,
        meshGeneration: template.provenance.meshGeneration,
        ...(template.provenance.buildStamp !== undefined ? { buildStamp: template.provenance.buildStamp } : {}),
        featureId: template.featureId,
        path: template.path,
        kind: template.kind,
        sourceFeatureId: template.sourceFeatureId,
        sourceBodyId: template.sourceBodyId,
        candidateId: template.candidateId,
        candidateFingerprint: template.candidateFingerprint,
        resolution: template.resolution
    };
}

/**
 * Owner-token state for one transient preview highlight.
 *
 * Every `issue` consumes a new token even when it replaces an older owner, so
 * a late leave/blur from the previous row cannot clear the current request.
 */
export class RepairPreviewRequestState {
    private nextToken = 0;
    private activeEntry?: { readonly key: string; readonly request: RepairPreviewRequest };

    get active(): RepairPreviewRequest | undefined {
        return this.activeEntry?.request;
    }

    get activeKey(): string | undefined {
        return this.activeEntry?.key;
    }

    issue(key: string, create: (ownerToken: number) => RepairPreviewRequest | undefined): RepairPreviewRequest | undefined {
        const ownerToken = ++this.nextToken;
        const request = create(ownerToken);
        this.activeEntry = request === undefined ? undefined : { key, request };
        return request;
    }

    release(key: string, ownerToken: number | undefined): boolean {
        if (this.activeEntry === undefined || ownerToken === undefined) {
            return false;
        }
        if (this.activeEntry.key !== key || this.activeEntry.request.ownerToken !== ownerToken) {
            return false;
        }
        this.activeEntry = undefined;
        return true;
    }

    clear(): boolean {
        const hadActive = this.activeEntry !== undefined;
        this.activeEntry = undefined;
        return hadActive;
    }
}

/** Workspace coordinator hooks for preview resolution/rendering. */
export interface CadFeatureTreeRepairPreviewHost {
    /** Current accepted-build/mesh provenance, undefined when unavailable. */
    readonly getCurrentProvenance?: () => RepairPreviewProvenance | undefined;
    /** Current displayed tessellation rows, undefined when no model is shown. */
    readonly getTessellation?: () => RepairPreviewTessellation | undefined;
    /** True when the target must stay hidden in the viewport. */
    readonly isHidden?: (target: RepairPreviewTarget) => boolean;
    /** True when the active section clips the whole target. */
    readonly isSectionClipped?: (target: RepairPreviewTarget) => boolean;
    /** Transient highlight request; undefined clears the current overlay. */
    readonly onRepairPreviewChange?: (request: RepairPreviewRequest | undefined) => void;
}

export interface RepairCandidateAssessmentInput {
    readonly document?: NukeCadDocument;
    readonly result: ReferenceResolutionResult;
    readonly candidate: ReferenceResolutionCandidate;
    readonly documentEpoch: number;
    readonly revision: number;
    readonly observedResults?: RepairReferenceObservation;
    readonly originalReference?: TopologyRef;
    readonly currentProvenance?: RepairPreviewProvenance;
    readonly tessellation?: RepairPreviewTessellation;
    readonly isHidden?: (target: RepairPreviewTarget) => boolean;
    readonly isSectionClipped?: (target: RepairPreviewTarget) => boolean;
}

export interface RepairCandidateAssessment {
    readonly canApply: boolean;
    readonly applyDisabledReason?: string;
    /** Fingerprint from the current result member, used for replacement. */
    readonly applyFingerprint?: FaceFingerprint | EdgeFingerprint;
    readonly resolution: RepairPreviewResolution;
    /** Exact fallback text when current geometry cannot be previewed. */
    readonly previewUnavailableText?: string;
    readonly requestTemplate?: RepairPreviewRequestTemplate;
    readonly originalReference?: TopologyRef;
    readonly sourceFeatureId?: string;
    readonly sourceBodyId?: string;
}

/** Resolve a TopologyRef in the document using the paths replaceTopologyRef supports. */
export function resolveTopologyRefAtPath(document: NukeCadDocument, path: string): TopologyRef | undefined {
    const datumMatch = path.match(/^datum\.([^.]+)\.reference$/);
    if (datumMatch !== null) {
        return document.datums.find((datum) => datum.id === datumMatch[1])?.reference;
    }
    const sketchMatch = path.match(/^sketch\.([^.]+)\.externalRefs\[(\d+)\]$/);
    if (sketchMatch !== null) {
        const sketch = document.sketches.find((item) => item.id === sketchMatch[1]);
        const index = Number(sketchMatch[2]);
        return sketch?.externalRefs?.[index];
    }
    const arrayMatch = path.match(/^feature\.([^.]+)\.params\.(edges|faces)\[(\d+)\]$/);
    if (arrayMatch !== null) {
        const feature = document.features.find((item) => item.id === arrayMatch[1]);
        const params = feature?.params as Record<string, unknown> | undefined;
        const index = Number(arrayMatch[3]);
        const refs = params?.[arrayMatch[2]] as TopologyRef[] | undefined;
        return refs?.[index];
    }
    const faceMatch = path.match(/^feature\.([^.]+)\.params\.(face|upToFace)$/);
    if (faceMatch !== null) {
        const feature = document.features.find((item) => item.id === faceMatch[1]);
        const params = feature?.params as Record<string, unknown> | undefined;
        return params?.[faceMatch[2]] as TopologyRef | undefined;
    }
    return undefined;
}

function deepValueEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) {
        return true;
    }
    if (typeof a === 'number' && typeof b === 'number') {
        return a === b;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
            return false;
        }
        for (let index = 0; index < a.length; index++) {
            if (!deepValueEqual(a[index], b[index])) {
                return false;
            }
        }
        return true;
    }
    if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
        const aRecord = a as Record<string, unknown>;
        const bRecord = b as Record<string, unknown>;
        const aKeys = Object.keys(aRecord).filter((key) => aRecord[key] !== undefined);
        const bKeys = Object.keys(bRecord).filter((key) => bRecord[key] !== undefined);
        if (aKeys.length !== bKeys.length) {
            return false;
        }
        for (const key of aKeys) {
            if (!Object.prototype.hasOwnProperty.call(bRecord, key)) {
                return false;
            }
            if (!deepValueEqual(aRecord[key], bRecord[key])) {
                return false;
            }
        }
        return true;
    }
    return false;
}

/** Exact snapshot equality for the original reference captured when repair opened. */
export function topologyRefSnapshotEqual(a: TopologyRef, b: TopologyRef): boolean {
    return a.featureId === b.featureId && a.kind === b.kind && deepValueEqual(a.fingerprint, b.fingerprint);
}

/** True when two candidate fingerprints identify the same geometry within tight tolerance. */
export function sameRepairFingerprint(
    kind: 'face' | 'edge',
    a: FaceFingerprint | EdgeFingerprint | undefined,
    b: FaceFingerprint | EdgeFingerprint | undefined
): boolean {
    if (a === undefined || b === undefined) {
        return false;
    }
    if (kind === 'face') {
        return isValidRepairFaceFingerprint(a) && isValidRepairFaceFingerprint(b) && faceFingerprintsEquivalent(a, b);
    }
    return isValidRepairEdgeFingerprint(a) && isValidRepairEdgeFingerprint(b) && edgeFingerprintsEquivalent(a, b);
}

function invalidFingerprintReason(kind: 'face' | 'edge', fingerprint: unknown): string | undefined {
    if (fingerprint === undefined) {
        return REPAIR_MISSING_FINGERPRINT_REASON;
    }
    if (kind === 'face') {
        return isValidRepairFaceFingerprint(fingerprint) ? undefined : REPAIR_INVALID_FINGERPRINT_REASON;
    }
    return isValidRepairEdgeFingerprint(fingerprint) ? undefined : REPAIR_INVALID_FINGERPRINT_REASON;
}

function sourceBodyForFeature(document: NukeCadDocument | undefined, featureId: string | undefined): string | undefined {
    if (document === undefined || featureId === undefined) {
        return undefined;
    }
    return document.features.find((feature) => feature.id === featureId)?.body;
}

/**
 * Assess one repair candidate: preview mapping + whether Apply is currently safe.
 *
 * Textual repair stays enabled when the result/candidate are current but
 * geometry cannot be previewed; stale/failed/missing-fingerprint candidates
 * disable Apply with an explicit reason.
 */
export function assessRepairCandidate(input: RepairCandidateAssessmentInput): RepairCandidateAssessment {
    const { document, result, candidate } = input;
    const currentReference = document === undefined ? undefined : resolveTopologyRefAtPath(document, result.path);
    const sourceFeatureId = currentReference?.featureId ?? input.originalReference?.featureId;
    const sourceBodyId = sourceBodyForFeature(document, sourceFeatureId);

    const fingerprint = candidate.fingerprint;
    const fingerprintProblem = invalidFingerprintReason(result.kind, fingerprint);
    let validFingerprint: FaceFingerprint | EdgeFingerprint | undefined;
    if (fingerprintProblem === undefined && fingerprint !== undefined) {
        if (result.kind === 'face') {
            validFingerprint = isValidRepairFaceFingerprint(fingerprint) ? fingerprint : undefined;
        } else {
            validFingerprint = isValidRepairEdgeFingerprint(fingerprint) ? fingerprint : undefined;
        }
    }

    const resultProvenance = readRepairPreviewProvenance(result);
    const hasProvenanceField = typeof result === 'object' && result !== null && Object.prototype.hasOwnProperty.call(result, 'provenance');
    const currentProvenance = input.currentProvenance;
    const currentProvenanceValid = isRepairPreviewProvenance(currentProvenance);

    let applyDisabledReason: string | undefined;
    let provenanceCurrent = false;

    if (fingerprintProblem !== undefined) {
        applyDisabledReason = fingerprintProblem;
    }

    if (hasProvenanceField && resultProvenance === undefined) {
        applyDisabledReason = applyDisabledReason ?? REPAIR_RESULT_STALE_REASON;
    } else if (resultProvenance === undefined) {
        // Legacy result payloads without a stamp remain textually repairable
        // only while the observed epoch/revision still matches the document.
        const observed = input.observedResults;
        const observationCurrent =
            observed !== undefined && observed.documentEpoch === input.documentEpoch && observed.revision === input.revision;
        if (!observationCurrent) {
            applyDisabledReason = applyDisabledReason ?? REPAIR_RESULT_STALE_REASON;
        } else {
            provenanceCurrent = false;
        }
    } else if (!resultProvenance.buildSucceeded) {
        applyDisabledReason = applyDisabledReason ?? REPAIR_BUILD_FAILED_REASON;
    } else if (!currentProvenanceValid || currentProvenance === undefined) {
        applyDisabledReason = applyDisabledReason ?? REPAIR_PROVENANCE_UNAVAILABLE_REASON;
    } else if (!currentProvenance.buildSucceeded) {
        applyDisabledReason = applyDisabledReason ?? REPAIR_BUILD_FAILED_REASON;
    } else if (
        resultProvenance.documentEpoch !== input.documentEpoch ||
        resultProvenance.revision !== input.revision ||
        !repairPreviewProvenanceMatches(resultProvenance, currentProvenance)
    ) {
        applyDisabledReason = applyDisabledReason ?? REPAIR_RESULT_STALE_REASON;
    } else {
        provenanceCurrent = true;
    }

    if (document === undefined) {
        applyDisabledReason = applyDisabledReason ?? REPAIR_NO_DOCUMENT_REASON;
    } else if (currentReference === undefined || currentReference.kind !== result.kind) {
        applyDisabledReason = applyDisabledReason ?? REPAIR_REFERENCE_MISSING_REASON;
    } else if (input.originalReference !== undefined && !topologyRefSnapshotEqual(currentReference, input.originalReference)) {
        applyDisabledReason = applyDisabledReason ?? REPAIR_REFERENCE_CHANGED_REASON;
    }

    let matchedCandidate: ReferenceResolutionCandidate | undefined;
    if (validFingerprint !== undefined && fingerprint !== undefined) {
        matchedCandidate = (result.candidates ?? []).find(
            (entry) => entry.fingerprint !== undefined && sameRepairFingerprint(result.kind, entry.fingerprint, fingerprint)
        );
        if (matchedCandidate === undefined) {
            applyDisabledReason = applyDisabledReason ?? REPAIR_CANDIDATE_STALE_REASON;
        }
    }

    const referenceCandidate: RepairReferenceCandidate = {
        featureId: result.featureId,
        path: result.path,
        sourceFeatureId,
        sourceBodyId,
        kind: result.kind,
        fingerprint: validFingerprint,
        candidateId: candidate.candidateId,
        score: candidate.score,
        provenance: resultProvenance
    };
    const resolution = resolveRepairPreviewCandidate(referenceCandidate, {
        currentProvenance,
        tessellation: input.tessellation,
        visibility: {
            ...(input.isHidden !== undefined ? { isHidden: input.isHidden } : {}),
            ...(input.isSectionClipped !== undefined ? { isSectionClipped: input.isSectionClipped } : {})
        }
    });

    const canApply = applyDisabledReason === undefined;
    const previewUnavailableText =
        canApply && validFingerprint !== undefined && resolution.status !== 'unique' ? REPAIR_PREVIEW_UNAVAILABLE_TEXT : undefined;
    const requestTemplate: RepairPreviewRequestTemplate | undefined =
        canApply && validFingerprint !== undefined && provenanceCurrent && currentProvenance !== undefined
            ? {
                  featureId: result.featureId,
                  path: result.path,
                  kind: result.kind,
                  sourceFeatureId,
                  sourceBodyId,
                  candidateId: candidate.candidateId,
                  candidateFingerprint: validFingerprint,
                  provenance: currentProvenance,
                  resolution
              }
            : undefined;

    return {
        canApply,
        ...(applyDisabledReason !== undefined ? { applyDisabledReason } : {}),
        ...(matchedCandidate?.fingerprint !== undefined ? { applyFingerprint: matchedCandidate.fingerprint } : {}),
        resolution,
        ...(previewUnavailableText !== undefined ? { previewUnavailableText } : {}),
        ...(requestTemplate !== undefined ? { requestTemplate } : {}),
        ...(input.originalReference !== undefined ? { originalReference: input.originalReference } : {}),
        sourceFeatureId,
        sourceBodyId
    };
}

/** Input needed to revalidate and apply one repair candidate. */
export interface RepairApplyRequest {
    readonly featureId: string;
    readonly path: string;
    readonly kind: 'face' | 'edge';
    readonly candidateId: string;
    readonly fingerprint: FaceFingerprint | EdgeFingerprint;
    readonly originalReference?: TopologyRef;
}

export interface RepairApplyOutcome {
    readonly success: boolean;
    readonly error?: string;
}

export function repairApplyDisabledLabel(candidate: ReferenceResolutionCandidate, kind: 'face' | 'edge'): string | undefined {
    return invalidFingerprintReason(kind, candidate.fingerprint);
}
