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
 * Read-only conservation loader for saved custom attempts.
 *
 * The loader calls only the existing `sampleInterface` and `sampleCase`
 * operations. It refuses to read a running, stopped, or undownloaded remote
 * attempt, never starts or continues a solver, and returns a bounded reason
 * instead of evidence it could not measure.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { OpenFOAMConservationEvidence } from '../../common/openfoam-review';
import type { OpenFOAMCaseOperation, OpenFOAMCaseOperationResult, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import {
    conservationFromHeatedSeries,
    conservationFromInterfaceSeries,
    type OpenFOAMConservationTolerance
} from './openfoam-conservation-model';

/** Which measured balance a saved solver can supply. */
export type OpenFOAMRunConservationKind = 'interface' | 'heated';

/** Bounded loader outcome. `available` always carries evidence. */
export type OpenFOAMRunConservationStatus = 'available' | 'unsupported' | 'not-ready' | 'unavailable';

/** One read-only conservation attempt. */
export interface OpenFOAMRunConservationResult {
    status: OpenFOAMRunConservationStatus;
    evidence?: OpenFOAMConservationEvidence;
    /** Bounded human-readable reason for every non-available status. */
    reason?: string;
}

/** The narrow service slice this loader needs. */
export interface OpenFOAMRunConservationService {
    customCase(request: OpenFOAMCaseOperation): Promise<OpenFOAMCaseOperationResult>;
}

/** Input for one saved-attempt read. */
export interface OpenFOAMRunConservationRequest {
    projectFile: string;
    saved: SavedFfnRun;
    /** Inlet patch from the attempt's thermal inputs. Omit to resolve `inlet`/`outlet` by patch name. */
    inlet?: string;
    /** Outlet patch from the attempt's thermal inputs. Omit to resolve `inlet`/`outlet` by patch name. */
    outlet?: string;
    tolerance?: OpenFOAMConservationTolerance;
    /** Abort a read that is no longer wanted. */
    signal?: AbortSignal;
    /** Return `not-ready` when the selected attempt changed while a read was in flight. */
    isCurrent?: () => boolean;
}

const MAX_REASON_LENGTH = 240;

function boundedReason(text: string): string {
    return text
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_REASON_LENGTH);
}

function result(status: OpenFOAMRunConservationStatus, reason?: string): OpenFOAMRunConservationResult {
    return reason === undefined ? { status } : { status, reason: boundedReason(reason) };
}

function stale(request: OpenFOAMRunConservationRequest): boolean {
    return request.signal?.aborted === true || request.isCurrent?.() === false;
}

function staleResult(): OpenFOAMRunConservationResult {
    return result('not-ready', 'The selected attempt changed before its conservation sample returned.');
}

function abortedResult(): OpenFOAMRunConservationResult {
    return result('not-ready', 'Conservation sampling was cancelled.');
}

function firstError(resultValue: OpenFOAMCaseOperationResult, fallback: string): string {
    const finding = resultValue.findings.find((entry) => entry.severity === 'error');
    return finding?.message ?? fallback;
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Classify an attempt by its recorded solver.
 *
 * CHT interface heat is available for `chtMultiRegionFoam`. The heated
 * sensible heat balance is produced only for custom `buoyantPimpleFoam`
 * attempts because Node adds the thermal inputs from the attempt snapshot for
 * that family.
 */
export function runConservationKind(saved: SavedFfnRun): OpenFOAMRunConservationKind | undefined {
    if (saved.solver === 'chtMultiRegionFoam') {
        return 'interface';
    }
    if (saved.solver === 'buoyantPimpleFoam' && saved.templateId === 'custom') {
        return 'heated';
    }
    return undefined;
}

/** Evidence to pass into `deriveRunAssessments`, or undefined when no balance was measured. */
export function conservationEvidenceForAssessment(
    loaded: OpenFOAMRunConservationResult | undefined
): OpenFOAMConservationEvidence | undefined {
    return loaded?.status === 'available' ? loaded.evidence : undefined;
}

function notReadyReason(saved: SavedFfnRun): string | undefined {
    if (saved.status === 'running') {
        return 'The solver is still running; conservation is checked after a completed write.';
    }
    if (saved.status !== 'succeeded') {
        return 'The attempt did not complete successfully, so its partial writes are not used as a conservation verdict.';
    }
    if (saved.remote !== undefined && saved.caseDirectory === undefined) {
        return 'The remote attempt has no local case copy. Download a written time in Run.';
    }
    if (saved.caseDirectory === undefined) {
        return 'The saved attempt has no local case directory to sample.';
    }
    return undefined;
}

async function interfaceEvidence(
    service: OpenFOAMRunConservationService,
    request: OpenFOAMRunConservationRequest
): Promise<OpenFOAMRunConservationResult> {
    let sampled: OpenFOAMCaseOperationResult;
    try {
        sampled = await service.customCase({
            operation: 'sampleInterface',
            projectFile: request.projectFile,
            runId: request.saved.id
        });
    } catch (error) {
        return result('unavailable', `The interface heat could not be sampled: ${errorText(error)}`);
    }
    if (stale(request)) {
        return staleResult();
    }
    if (!sampled.success) {
        return result('unavailable', firstError(sampled, 'The attempt interface heat could not be sampled.'));
    }
    const conversion = conservationFromInterfaceSeries(sampled.interfaceSeries, {
        ...(request.tolerance === undefined ? {} : { tolerance: request.tolerance })
    });
    return conversion.state === 'available'
        ? { status: 'available', evidence: conversion.evidence }
        : result('unavailable', conversion.reason);
}

async function resolvePatches(
    service: OpenFOAMRunConservationService,
    request: OpenFOAMRunConservationRequest
): Promise<{ inlet: string; outlet: string } | OpenFOAMRunConservationResult> {
    const providedInlet = request.inlet?.trim();
    const providedOutlet = request.outlet?.trim();
    if (providedInlet && providedOutlet) {
        return providedInlet === providedOutlet
            ? result('unavailable', 'The inlet and outlet patches must be different.')
            : { inlet: providedInlet, outlet: providedOutlet };
    }
    let patches: OpenFOAMCaseOperationResult;
    try {
        patches = await service.customCase({
            operation: 'casePatches',
            projectFile: request.projectFile,
            runId: request.saved.id,
            region: 'default'
        });
    } catch (error) {
        return result('unavailable', `The heated case patches could not be read: ${errorText(error)}`);
    }
    if (stale(request)) {
        return staleResult();
    }
    if (!patches.success) {
        return result('unavailable', firstError(patches, 'The heated case patches could not be read.'));
    }
    const names = (patches.patches ?? []).map((patch) => patch.name).filter((name) => name.length > 0);
    const inlet = providedInlet || names.find((name) => /inlet|feed|supply/i.test(name));
    const outlet = providedOutlet || names.find((name) => /outlet|drain|exit|exhaust/i.test(name));
    return inlet !== undefined && outlet !== undefined && inlet !== outlet
        ? { inlet, outlet }
        : result('unavailable', 'The inlet and outlet patches could not be identified for the heated balance.');
}

async function heatedEvidence(
    service: OpenFOAMRunConservationService,
    request: OpenFOAMRunConservationRequest
): Promise<OpenFOAMRunConservationResult> {
    const patches = await resolvePatches(service, request);
    if ('status' in patches) {
        return patches;
    }
    let sampled: OpenFOAMCaseOperationResult;
    try {
        sampled = await service.customCase({
            operation: 'sampleCase',
            projectFile: request.projectFile,
            runId: request.saved.id,
            region: 'default',
            inlet: patches.inlet,
            outlet: patches.outlet
        });
    } catch (error) {
        return result('unavailable', `The heated balance could not be sampled: ${errorText(error)}`);
    }
    if (stale(request)) {
        return staleResult();
    }
    if (!sampled.success) {
        return result('unavailable', firstError(sampled, 'The heated balance could not be sampled.'));
    }
    const conversion = conservationFromHeatedSeries(sampled.series, {
        ...(request.tolerance === undefined ? {} : { tolerance: request.tolerance })
    });
    return conversion.state === 'available'
        ? { status: 'available', evidence: conversion.evidence }
        : result('unavailable', conversion.reason);
}

/**
 * Read one saved attempt's measured balance without starting a solver.
 *
 * A successful conversion may still list missing terms; the assessment layer
 * turns that into `not evaluated`, never a pass.
 */
export async function loadRunConservation(
    service: OpenFOAMRunConservationService,
    request: OpenFOAMRunConservationRequest
): Promise<OpenFOAMRunConservationResult> {
    if (stale(request)) {
        return request.signal?.aborted === true ? abortedResult() : staleResult();
    }
    if (typeof request.projectFile !== 'string' || request.projectFile.trim().length === 0) {
        return result('unavailable', 'The project file is not available.');
    }
    const kind = runConservationKind(request.saved);
    if (kind === undefined) {
        return result('unsupported', 'Conservation evidence is available only for custom CHT or heated custom attempts.');
    }
    const reason = notReadyReason(request.saved);
    if (reason !== undefined) {
        return result('not-ready', reason);
    }
    if (kind === 'interface') {
        return interfaceEvidence(service, request);
    }
    return heatedEvidence(service, request);
}

/** Per-attempt loader with in-flight deduplication and a usable-result cache. */
export interface OpenFOAMRunConservationLoader {
    load(request: OpenFOAMRunConservationRequest): Promise<OpenFOAMRunConservationResult>;
    /** Cached usable result for one project and attempt, if any. */
    cached(projectFile: string, runId: string): OpenFOAMRunConservationResult | undefined;
    invalidate(projectFile: string, runId: string): void;
    clear(): void;
}

function cacheKey(projectFile: string, runId: string): string {
    return `${projectFile}\u0000${runId}`;
}

/**
 * Wrap {@link loadRunConservation} with a cache keyed by project and attempt.
 *
 * Only usable results are cached: measured evidence and an unsupported solver.
 * A remote or running attempt is re-read after it becomes ready, and a
 * transient RPC failure is retried on the next load.
 */
export function createOpenFOAMRunConservationLoader(service: OpenFOAMRunConservationService): OpenFOAMRunConservationLoader {
    const cached = new Map<string, OpenFOAMRunConservationResult>();
    const pending = new Map<string, Promise<OpenFOAMRunConservationResult>>();
    return {
        load(request) {
            const key = cacheKey(request.projectFile, request.saved.id);
            const done = cached.get(key);
            if (done !== undefined) {
                return Promise.resolve(done);
            }
            const running = pending.get(key);
            if (running !== undefined) {
                return running;
            }
            const read = loadRunConservation(service, request)
                .then((value) => {
                    if (pending.get(key) === read && (value.status === 'available' || value.status === 'unsupported')) {
                        cached.set(key, value);
                    }
                    return value;
                })
                .finally(() => {
                    if (pending.get(key) === read) {
                        pending.delete(key);
                    }
                });
            pending.set(key, read);
            return read;
        },
        cached(projectFile, runId) {
            return cached.get(cacheKey(projectFile, runId));
        },
        invalidate(projectFile, runId) {
            const key = cacheKey(projectFile, runId);
            cached.delete(key);
            pending.delete(key);
        },
        clear() {
            cached.clear();
            pending.clear();
        }
    };
}
