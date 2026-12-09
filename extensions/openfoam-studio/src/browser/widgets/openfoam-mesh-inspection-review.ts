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
 * Bounded Run Review to mesh-inspector handoff.
 *
 * A finding may name one region and one verified cell set, or fall back to the
 * owning log when membership is unavailable. The receiver revalidates the
 * build, region, and fingerprint before selecting anything.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { OpenFOAMMeshInspection } from '../../common/openfoam-mesh-inspection';
import { meshInspectionRegion, meshInspectionRegionFingerprint, meshInspectionSet } from '../../common/openfoam-mesh-inspection';

/** One bounded finding from Run Review. */
export interface MeshInspectionReviewFinding {
    code: string;
    message: string;
    severity?: 'info' | 'warning' | 'error';
}

/** Bounded evidence reference handed from Run Review to the inspector. */
export interface MeshInspectionReviewHandoff {
    projectFile: string;
    buildId: string;
    inputRevision: string;
    regionId: string;
    regionFingerprint: string;
    finding: MeshInspectionReviewFinding;
    /** Present only when membership is verified for this build and region. */
    setId?: string;
    count?: number;
    logFile?: string;
}

/** Receiver-side target; the widget revalidates it against retained evidence. */
export interface MeshInspectionReviewTarget {
    regionId: string;
    fingerprint?: string;
    setId?: string;
    count?: number;
    logFile?: string;
    meshArtifact?: string;
}

function bounded(value: string, maximum: number): string | undefined {
    const text = value.trim();
    return text.length === 0 || text.length > maximum ? undefined : text;
}

/**
 * Build a handoff for one Run Review finding.
 *
 * A checker set is attached only when it exists on the same region and, when a
 * count is supplied, that count matches the verified membership. Otherwise the
 * finding keeps its log reference and no cell selection.
 */
export function createMeshInspectionReviewHandoff(options: {
    projectFile: string;
    evidence: OpenFOAMMeshInspection;
    finding: MeshInspectionReviewFinding;
    regionId: string;
    setId?: string;
    count?: number;
    logFile?: string;
}): MeshInspectionReviewHandoff | undefined {
    const projectFile = bounded(options.projectFile, 4096);
    const buildId = bounded(options.evidence.buildId, 200);
    const inputRevision = bounded(options.evidence.inputRevision, 200);
    const regionId = bounded(options.regionId, 200);
    const code = bounded(options.finding.code, 200);
    const message = bounded(options.finding.message, 2000);
    if (projectFile === undefined || buildId === undefined || inputRevision === undefined || regionId === undefined) {
        return undefined;
    }
    if (code === undefined || message === undefined) {
        return undefined;
    }
    const region = meshInspectionRegion(options.evidence, regionId);
    const fingerprint = meshInspectionRegionFingerprint(options.evidence, regionId);
    const logFile = options.logFile === undefined ? bounded(region?.logFile ?? '', 4096) : bounded(options.logFile, 4096);
    let setId: string | undefined;
    let count: number | undefined;
    if (region !== undefined && region.available && fingerprint !== undefined && options.setId !== undefined) {
        const set = meshInspectionSet(region, options.setId);
        const expected = options.count;
        if (
            set !== undefined &&
            set.source === 'checker' &&
            (expected === undefined || (Number.isInteger(expected) && expected === set.count))
        ) {
            setId = set.id;
            count = set.count;
        }
    }
    if (setId === undefined && logFile === undefined) {
        return undefined;
    }
    return {
        projectFile,
        buildId,
        inputRevision,
        regionId,
        regionFingerprint: fingerprint ?? '',
        finding: {
            code,
            message,
            ...(options.finding.severity === undefined ? {} : { severity: options.finding.severity })
        },
        ...(setId === undefined ? {} : { setId, count }),
        ...(logFile === undefined ? {} : { logFile })
    };
}

/**
 * Revalidate one handoff against retained evidence.
 *
 * Returns `undefined` when the build, region, or fingerprint changed or when a
 * claimed checker set no longer verifies. A log-only finding still returns a
 * target so the owning log stays reachable.
 */
export function meshInspectionTargetFromHandoff(
    handoff: MeshInspectionReviewHandoff,
    evidence: OpenFOAMMeshInspection
): MeshInspectionReviewTarget | undefined {
    if (handoff.buildId !== evidence.buildId || handoff.inputRevision !== evidence.inputRevision) {
        return undefined;
    }
    const region = meshInspectionRegion(evidence, handoff.regionId);
    if (region === undefined) {
        return undefined;
    }
    const fingerprint = meshInspectionRegionFingerprint(evidence, handoff.regionId);
    const hasMembership = handoff.setId !== undefined;
    if (hasMembership) {
        if (!region.available || fingerprint === undefined || fingerprint !== handoff.regionFingerprint) {
            return undefined;
        }
    } else if (handoff.regionFingerprint.length > 0 && fingerprint !== handoff.regionFingerprint) {
        return undefined;
    }
    let setId: string | undefined;
    let count: number | undefined;
    if (hasMembership) {
        const set = meshInspectionSet(region, handoff.setId!);
        if (set === undefined || set.source !== 'checker' || (handoff.count !== undefined && handoff.count !== set.count)) {
            return undefined;
        }
        setId = set.id;
        count = set.count;
    }
    return {
        regionId: region.id,
        ...(fingerprint === undefined ? {} : { fingerprint }),
        ...(setId === undefined ? {} : { setId, count }),
        ...(handoff.logFile === undefined ? {} : { logFile: handoff.logFile }),
        ...(region.artifact === undefined ? {} : { meshArtifact: region.artifact })
    };
}

/** True when a finding's claim is backed by verified checker membership. */
export function meshInspectionHandoffHasMembership(handoff: MeshInspectionReviewHandoff): boolean {
    return handoff.setId !== undefined && handoff.count !== undefined;
}
