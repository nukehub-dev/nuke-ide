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
 * Pure request validation and defaults for the 2D Voronoi microstructure
 * generator.
 *
 * The Python service repeats this validation; this module is the UI/backend
 * guard that keeps malformed requests from ever spawning a Python process.
 *
 * @module nuke-cad/common
 */

import type { MicrostructureGenerateRequest } from './nuke-cad-protocol';

/** Default square-domain side length in metres. */
export const MICROSTRUCTURE_DEFAULT_DOMAIN_SIZE = 1.0;
/** Recommended grain count for the teaching case. */
export const MICROSTRUCTURE_DEFAULT_GRAIN_COUNT = 12;
/** Default grain-boundary thickness as a fraction of the domain size. */
export const MICROSTRUCTURE_DEFAULT_GAP_FRACTION = 0.01;
/** Fixed default random seed; every generated artifact is reproducible. */
export const MICROSTRUCTURE_DEFAULT_SEED = 1;
export const MICROSTRUCTURE_MIN_GRAIN_COUNT = 2;
export const MICROSTRUCTURE_MAX_GRAIN_COUNT = 500;
/** Default mesh size: 1/100 of the domain, capped by the grain-boundary thickness. */
export const MICROSTRUCTURE_MESH_DIVISIONS = 100;

/** Emitted volume tags (sorted names, 1-based). */
export const MICROSTRUCTURE_VOLUME_TAGS: Readonly<Record<string, number>> = Object.freeze({
    grain: 1,
    grain_boundary: 2
});

/** Emitted facet tags when top/bottom boundaries are not requested. */
export const MICROSTRUCTURE_FACET_TAGS: Readonly<Record<string, number>> = Object.freeze({
    left: 1,
    right: 2
});

/** Fully resolved request with every optional field filled in. */
export interface ResolvedMicrostructureRequest {
    readonly outputDirectory: string;
    readonly name: string;
    readonly domainSize: number;
    readonly grainCount: number;
    readonly grainBoundaryThickness: number;
    readonly meshSize: number;
    readonly seed: number;
    readonly includeTopBottom: boolean;
}

/** Result of validating a microstructure request. */
export type MicrostructureRequestResult =
    { readonly ok: true; readonly request: ResolvedMicrostructureRequest } | { readonly ok: false; readonly error: string };

/** Result of parsing a command argument object. */
export type MicrostructureArgsResult =
    { readonly ok: true; readonly args: MicrostructureGenerateRequest | undefined } | { readonly ok: false; readonly error: string };

const REQUEST_KEYS = new Set([
    'outputDirectory',
    'name',
    'domainSize',
    'grainCount',
    'grainBoundaryThickness',
    'meshSize',
    'seed',
    'includeTopBottom'
]);

/** True when `value` is a finite number greater than zero. */
export function isPositiveFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** True when `value` is a plain integer (not a boolean or float). */
export function isInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value);
}

/** Stable artifact stem for the requested grain count and seed. */
export function defaultMicrostructureName(grainCount: number, seed: number): string {
    return `microstructure-${grainCount}g-seed${seed}`;
}

/**
 * Validate and resolve a generation request.
 *
 * Defaults mirror the Python service: a 1 m square, 12 grains, a 1% gap, a
 * mesh size of `min(size / 100, gap)`, and seed 1.
 */
export function resolveMicrostructureRequest(input: MicrostructureGenerateRequest): MicrostructureRequestResult {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        return { ok: false, error: 'Microstructure request must be an object.' };
    }
    for (const key of Object.keys(input)) {
        if (!REQUEST_KEYS.has(key)) {
            return { ok: false, error: `Unknown microstructure request field "${key}".` };
        }
    }
    if (typeof input.outputDirectory !== 'string' || input.outputDirectory.trim().length === 0) {
        return { ok: false, error: 'outputDirectory must be a non-empty path.' };
    }

    const domainSize = input.domainSize ?? MICROSTRUCTURE_DEFAULT_DOMAIN_SIZE;
    if (!isPositiveFiniteNumber(domainSize)) {
        return { ok: false, error: 'domainSize must be a finite number greater than 0 (metres).' };
    }

    const grainCount = input.grainCount ?? MICROSTRUCTURE_DEFAULT_GRAIN_COUNT;
    if (!isInteger(grainCount) || grainCount < MICROSTRUCTURE_MIN_GRAIN_COUNT || grainCount > MICROSTRUCTURE_MAX_GRAIN_COUNT) {
        return {
            ok: false,
            error: `grainCount must be an integer between ${MICROSTRUCTURE_MIN_GRAIN_COUNT} and ${MICROSTRUCTURE_MAX_GRAIN_COUNT}.`
        };
    }

    const grainBoundaryThickness = input.grainBoundaryThickness ?? MICROSTRUCTURE_DEFAULT_GAP_FRACTION * domainSize;
    if (!isPositiveFiniteNumber(grainBoundaryThickness)) {
        return { ok: false, error: 'grainBoundaryThickness must be a finite number greater than 0 (metres).' };
    }
    if (grainBoundaryThickness >= domainSize / 2) {
        return { ok: false, error: 'grainBoundaryThickness must be smaller than half the domain size.' };
    }

    const meshSize = input.meshSize ?? Math.min(domainSize / MICROSTRUCTURE_MESH_DIVISIONS, grainBoundaryThickness);
    if (!isPositiveFiniteNumber(meshSize)) {
        return { ok: false, error: 'meshSize must be a finite number greater than 0 (metres).' };
    }

    const seed = input.seed ?? MICROSTRUCTURE_DEFAULT_SEED;
    if (!isInteger(seed) || seed < 0 || seed > 0xffffffff) {
        return { ok: false, error: 'seed must be an integer between 0 and 4294967295.' };
    }

    const includeTopBottom = input.includeTopBottom ?? false;
    if (typeof includeTopBottom !== 'boolean') {
        return { ok: false, error: 'includeTopBottom must be a boolean.' };
    }

    if (input.name !== undefined && (typeof input.name !== 'string' || input.name.trim().length === 0)) {
        return { ok: false, error: 'name must be a non-empty string when provided.' };
    }
    const name = input.name?.trim() ?? defaultMicrostructureName(grainCount, seed);

    return {
        ok: true,
        request: {
            outputDirectory: input.outputDirectory.trim(),
            name,
            domainSize,
            grainCount,
            grainBoundaryThickness,
            meshSize,
            seed,
            includeTopBottom
        }
    };
}

/**
 * Parse the `nuke.cad.generateMicrostructure` command argument.
 *
 * `undefined` means "collect parameters with prompts"; an object runs headless.
 * Unknown or malformed fields are rejected before any Python process starts.
 */
export function readMicrostructureCommandArgs(args: unknown): MicrostructureArgsResult {
    if (args === undefined) {
        return { ok: true, args: undefined };
    }
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
        return { ok: false, error: 'generateMicrostructure arguments must be an object.' };
    }
    const candidate = args as Record<string, unknown>;
    for (const key of Object.keys(candidate)) {
        if (!REQUEST_KEYS.has(key)) {
            return { ok: false, error: `Unknown generateMicrostructure argument "${key}".` };
        }
    }
    if (
        candidate.outputDirectory !== undefined &&
        (typeof candidate.outputDirectory !== 'string' || candidate.outputDirectory.trim().length === 0)
    ) {
        return { ok: false, error: 'generateMicrostructure outputDirectory must be a non-empty path.' };
    }
    if (candidate.domainSize !== undefined && !isPositiveFiniteNumber(candidate.domainSize)) {
        return { ok: false, error: 'generateMicrostructure domainSize must be a finite number greater than 0.' };
    }
    if (candidate.grainCount !== undefined && (!isInteger(candidate.grainCount) || candidate.grainCount < MICROSTRUCTURE_MIN_GRAIN_COUNT)) {
        return {
            ok: false,
            error: `generateMicrostructure grainCount must be an integer of at least ${MICROSTRUCTURE_MIN_GRAIN_COUNT}.`
        };
    }
    if (candidate.grainBoundaryThickness !== undefined && !isPositiveFiniteNumber(candidate.grainBoundaryThickness)) {
        return { ok: false, error: 'generateMicrostructure grainBoundaryThickness must be a finite number greater than 0.' };
    }
    if (candidate.meshSize !== undefined && !isPositiveFiniteNumber(candidate.meshSize)) {
        return { ok: false, error: 'generateMicrostructure meshSize must be a finite number greater than 0.' };
    }
    if (candidate.seed !== undefined && !isInteger(candidate.seed)) {
        return { ok: false, error: 'generateMicrostructure seed must be an integer.' };
    }
    if (candidate.includeTopBottom !== undefined && typeof candidate.includeTopBottom !== 'boolean') {
        return { ok: false, error: 'generateMicrostructure includeTopBottom must be a boolean.' };
    }
    if (candidate.name !== undefined && (typeof candidate.name !== 'string' || candidate.name.trim().length === 0)) {
        return { ok: false, error: 'generateMicrostructure name must be a non-empty string.' };
    }
    return { ok: true, args: candidate as unknown as MicrostructureGenerateRequest };
}
