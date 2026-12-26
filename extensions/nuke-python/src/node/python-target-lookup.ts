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
 * Exact-target lookup contract and launch resolution helper shared by the
 * Python backend services. Core owns interpreter discovery; this module only
 * validates the opaque id + revision pair and maps failures to bounded
 * protocol errors.
 *
 * @module nuke-python/node
 */

import type { PythonTargetLaunchRecord, PythonTargetRef, PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import type { PythonToolError } from '../common/nuke-python-protocol';
import { makePythonError, sanitizeEnvironment } from './python-process-utils';

/** Implemented by Core's Python target service. */
export interface PythonTargetLookup {
    resolveExactTarget(targetId: string, revision: string): Promise<PythonTargetResolution>;
}

/** Resolved launch details with sanitized environment. */
export type PythonTargetLaunchResult =
    | {
          ok: true;
          target: PythonTargetRef;
          launch: PythonTargetLaunchRecord & { environment: Record<string, string> };
      }
    | { ok: false; error: PythonToolError };

function sanitizeTargetRef(target: PythonTargetRef): PythonTargetRef {
    const safe: PythonTargetRef = {
        id: String(target.id),
        kind: target.kind,
        displayName: typeof target.displayName === 'string' && target.displayName.length > 0 ? target.displayName : 'Python',
        revision: String(target.revision)
    };
    if (typeof target.displayPath === 'string') {
        safe.displayPath = target.displayPath;
    }
    if (typeof target.pythonVersion === 'string') {
        safe.pythonVersion = target.pythonVersion;
    }
    return safe;
}

/**
 * Resolve an exact target id + revision, returning launch details or a
 * bounded `unavailableTarget`/`staleTarget` error. Never throws.
 */
export async function resolveLaunchOrError(
    lookup: PythonTargetLookup,
    targetId: unknown,
    revision: unknown
): Promise<PythonTargetLaunchResult> {
    if (
        !lookup ||
        typeof lookup.resolveExactTarget !== 'function' ||
        typeof targetId !== 'string' ||
        targetId.length === 0 ||
        typeof revision !== 'string' ||
        revision.length === 0
    ) {
        return { ok: false, error: makePythonError('unavailableTarget') };
    }
    let resolution: PythonTargetResolution;
    try {
        resolution = await lookup.resolveExactTarget(targetId, revision);
    } catch {
        return { ok: false, error: makePythonError('unavailableTarget') };
    }
    if (!resolution || typeof resolution !== 'object') {
        return { ok: false, error: makePythonError('unavailableTarget') };
    }
    if (resolution.error === 'staleTarget') {
        return { ok: false, error: makePythonError('staleTarget', resolution.message) };
    }
    if (resolution.error === 'unavailableTarget' || !resolution.target || !resolution.launch) {
        return { ok: false, error: makePythonError('unavailableTarget', resolution.message) };
    }
    const target = resolution.target;
    const launch = resolution.launch;
    if (target.id !== targetId || target.revision !== revision) {
        return { ok: false, error: makePythonError('staleTarget') };
    }
    if (launch.targetId !== targetId || launch.revision !== revision) {
        return { ok: false, error: makePythonError('staleTarget') };
    }
    const executable = typeof launch.executable === 'string' ? launch.executable.trim() : '';
    if (!executable) {
        return { ok: false, error: makePythonError('unavailableTarget') };
    }
    return {
        ok: true,
        target: sanitizeTargetRef(target),
        launch: {
            ...launch,
            executable,
            environment: sanitizeEnvironment(launch.environment)
        }
    };
}
