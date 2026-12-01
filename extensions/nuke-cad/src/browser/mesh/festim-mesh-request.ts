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
 * Validation for the headless FESTIM mesh export request.
 *
 * Shared by the `nuke.cad.meshForFestim` command and capability so both entry
 * points accept the same bounded arguments and produce the same clear errors.
 *
 * @module nuke-cad/browser/mesh
 */

import type { FestimMeshExportOptions } from './festim-mesh-export-service';

/** Headless `nuke.cad.meshForFestim` arguments; no args keeps the dialog flow. */
export interface CadMeshForFestimArgs {
    /** Explicit saved CAD document/script path. */
    uri?: string;
    /** Mesh density, order, and per-volume refinement overrides. */
    options?: FestimMeshExportOptions;
    /** Save a dirty saved document first. Defaults to refusing dirty state. */
    saveDirty?: boolean;
}

/** Result of validating headless mesh export arguments. */
export type CadMeshForFestimArgsReadResult = { ok: true; request: CadMeshForFestimArgs } | { ok: false; error: string };

const MESH_EXPORT_OPTION_KEYS = ['meshSize', 'meshMinSize', 'meshMaxSize', 'meshOrder', 'regionMeshSizes'] as const;

/** True for a finite number greater than zero. */
function isPositiveFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Validate headless mesh export arguments defensively.
 *
 * The command palette calls the command with no arguments, so only an explicit
 * object selects the headless path. Unknown keys and malformed option values
 * are refused rather than partially applied.
 */
export function readCadMeshForFestimArgs(value: unknown): CadMeshForFestimArgsReadResult {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return { ok: false, error: 'meshForFestim arguments must be an object with uri, options, or saveDirty.' };
    }
    const record = value as Record<string, unknown>;
    const unknownKey = Object.keys(record).find((key) => key !== 'uri' && key !== 'options' && key !== 'saveDirty');
    if (unknownKey !== undefined) {
        return { ok: false, error: `Unknown meshForFestim argument "${unknownKey}".` };
    }
    if (record.uri !== undefined && (typeof record.uri !== 'string' || record.uri.trim().length === 0)) {
        return { ok: false, error: 'meshForFestim uri must be a non-empty CAD document path.' };
    }
    if (record.saveDirty !== undefined && typeof record.saveDirty !== 'boolean') {
        return { ok: false, error: 'meshForFestim saveDirty must be a boolean.' };
    }
    let options: FestimMeshExportOptions | undefined;
    if (record.options !== undefined) {
        if (record.options === null || typeof record.options !== 'object' || Array.isArray(record.options)) {
            return { ok: false, error: 'meshForFestim options must be an object.' };
        }
        const raw = record.options as Record<string, unknown>;
        const unknownOption = Object.keys(raw).find((key) => !(MESH_EXPORT_OPTION_KEYS as readonly string[]).includes(key));
        if (unknownOption !== undefined) {
            return { ok: false, error: `Unknown meshForFestim option "${unknownOption}".` };
        }
        for (const key of ['meshSize', 'meshMinSize', 'meshMaxSize'] as const) {
            if (raw[key] !== undefined && !isPositiveFiniteNumber(raw[key])) {
                return { ok: false, error: `meshForFestim options.${key} must be a finite number greater than 0.` };
            }
        }
        if (raw.meshOrder !== undefined && raw.meshOrder !== 1 && raw.meshOrder !== 2) {
            return { ok: false, error: 'meshForFestim options.meshOrder must be 1 or 2.' };
        }
        let regionMeshSizes: Record<string, number> | undefined;
        if (raw.regionMeshSizes !== undefined) {
            if (raw.regionMeshSizes === null || typeof raw.regionMeshSizes !== 'object' || Array.isArray(raw.regionMeshSizes)) {
                return { ok: false, error: 'meshForFestim options.regionMeshSizes must be an object of positive sizes.' };
            }
            regionMeshSizes = {};
            for (const [name, size] of Object.entries(raw.regionMeshSizes as Record<string, unknown>)) {
                if (name.trim().length === 0 || !isPositiveFiniteNumber(size)) {
                    return {
                        ok: false,
                        error: 'meshForFestim options.regionMeshSizes must map non-empty names to finite sizes greater than 0.'
                    };
                }
                regionMeshSizes[name] = size;
            }
        }
        options = {
            ...(raw.meshSize !== undefined ? { meshSize: raw.meshSize as number } : {}),
            ...(raw.meshMinSize !== undefined ? { meshMinSize: raw.meshMinSize as number } : {}),
            ...(raw.meshMaxSize !== undefined ? { meshMaxSize: raw.meshMaxSize as number } : {}),
            ...(raw.meshOrder !== undefined ? { meshOrder: raw.meshOrder as 1 | 2 } : {}),
            ...(regionMeshSizes !== undefined ? { regionMeshSizes } : {})
        };
    }
    return {
        ok: true,
        request: {
            ...(typeof record.uri === 'string' ? { uri: record.uri.trim() } : {}),
            ...(options !== undefined ? { options } : {}),
            ...(typeof record.saveDirty === 'boolean' ? { saveDirty: record.saveDirty } : {})
        }
    };
}
