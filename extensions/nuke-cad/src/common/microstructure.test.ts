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

import { describe, expect, it } from 'vitest';
import {
    MICROSTRUCTURE_DEFAULT_DOMAIN_SIZE,
    MICROSTRUCTURE_DEFAULT_GAP_FRACTION,
    MICROSTRUCTURE_DEFAULT_GRAIN_COUNT,
    MICROSTRUCTURE_DEFAULT_SEED,
    MICROSTRUCTURE_FACET_TAGS,
    MICROSTRUCTURE_VOLUME_TAGS,
    defaultMicrostructureName,
    readMicrostructureCommandArgs,
    resolveMicrostructureRequest
} from './microstructure';

const OUTPUT = '/workspace/project/microstructures';

describe('resolveMicrostructureRequest', () => {
    it('fills the shared defaults', () => {
        const result = resolveMicrostructureRequest({ outputDirectory: OUTPUT });

        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.request.domainSize).toBe(MICROSTRUCTURE_DEFAULT_DOMAIN_SIZE);
        expect(result.request.grainCount).toBe(MICROSTRUCTURE_DEFAULT_GRAIN_COUNT);
        expect(result.request.grainBoundaryThickness).toBeCloseTo(MICROSTRUCTURE_DEFAULT_GAP_FRACTION);
        expect(result.request.meshSize).toBeCloseTo(MICROSTRUCTURE_DEFAULT_GAP_FRACTION);
        expect(result.request.seed).toBe(MICROSTRUCTURE_DEFAULT_SEED);
        expect(result.request.includeTopBottom).toBe(false);
        expect(result.request.name).toBe(defaultMicrostructureName(MICROSTRUCTURE_DEFAULT_GRAIN_COUNT, MICROSTRUCTURE_DEFAULT_SEED));
    });

    it('derives the mesh size from the requested domain and gap', () => {
        const result = resolveMicrostructureRequest({
            outputDirectory: OUTPUT,
            domainSize: 2,
            grainBoundaryThickness: 0.004
        });

        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.request.meshSize).toBeCloseTo(0.004);
    });

    it('keeps explicit values and trims the name', () => {
        const result = resolveMicrostructureRequest({
            outputDirectory: ` ${OUTPUT} `,
            name: ' my microstructure ',
            domainSize: 0.01,
            grainCount: 8,
            grainBoundaryThickness: 0.0001,
            meshSize: 0.00005,
            seed: 42,
            includeTopBottom: true
        });

        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.request).toEqual({
            outputDirectory: OUTPUT,
            name: 'my microstructure',
            domainSize: 0.01,
            grainCount: 8,
            grainBoundaryThickness: 0.0001,
            meshSize: 0.00005,
            seed: 42,
            includeTopBottom: true
        });
    });

    it.each([
        [{}, 'outputDirectory'],
        [{ outputDirectory: OUTPUT, domainSize: 0 }, 'domainSize'],
        [{ outputDirectory: OUTPUT, domainSize: Number.NaN }, 'domainSize'],
        [{ outputDirectory: OUTPUT, grainCount: 1 }, 'grainCount'],
        [{ outputDirectory: OUTPUT, grainCount: 2.5 }, 'grainCount'],
        [{ outputDirectory: OUTPUT, grainBoundaryThickness: 0.6 }, 'smaller than half'],
        [{ outputDirectory: OUTPUT, meshSize: -1 }, 'meshSize'],
        [{ outputDirectory: OUTPUT, seed: -1 }, 'seed'],
        [{ outputDirectory: OUTPUT, seed: 1.5 }, 'seed'],
        [{ outputDirectory: OUTPUT, includeTopBottom: 'yes' }, 'includeTopBottom'],
        [{ outputDirectory: OUTPUT, name: ' ' }, 'name'],
        [{ outputDirectory: OUTPUT, unknown: true }, 'Unknown microstructure request field'],
        [{ outputDirectory: OUTPUT, domainSize: 0, grainCount: 3 } as never, 'domainSize']
    ])('rejects %j', (input, message) => {
        const result = resolveMicrostructureRequest(input as never);

        expect(result.ok).toBe(false);
        if (result.ok) {
            return;
        }
        expect(result.error).toContain(message);
    });

    it('exposes the stable tag contract', () => {
        expect(MICROSTRUCTURE_VOLUME_TAGS).toEqual({ grain: 1, grain_boundary: 2 });
        expect(MICROSTRUCTURE_FACET_TAGS).toEqual({ left: 1, right: 2 });
    });
});

describe('readMicrostructureCommandArgs', () => {
    it('treats no argument as the interactive flow', () => {
        expect(readMicrostructureCommandArgs(undefined)).toEqual({ ok: true, args: undefined });
    });

    it('accepts a headless request object', () => {
        const args = { outputDirectory: OUTPUT, grainCount: 6, seed: 7 };

        expect(readMicrostructureCommandArgs(args)).toEqual({ ok: true, args });
    });

    it.each([
        ['a string', 'nope', 'must be an object'],
        ['an array', [], 'must be an object'],
        ['unknown fields', { outputDirectory: OUTPUT, extra: true }, 'Unknown generateMicrostructure argument "extra"'],
        ['an empty output directory', { outputDirectory: ' ' }, 'outputDirectory'],
        ['a zero domain', { outputDirectory: OUTPUT, domainSize: 0 }, 'domainSize'],
        ['a fractional grain count', { outputDirectory: OUTPUT, grainCount: 2.5 }, 'grainCount'],
        ['a non-boolean top/bottom flag', { outputDirectory: OUTPUT, includeTopBottom: 1 }, 'includeTopBottom']
    ])('rejects %s', (_label, input, message) => {
        const result = readMicrostructureCommandArgs(input);

        expect(result.ok).toBe(false);
        if (result.ok) {
            return;
        }
        expect(result.error).toContain(message);
    });
});
