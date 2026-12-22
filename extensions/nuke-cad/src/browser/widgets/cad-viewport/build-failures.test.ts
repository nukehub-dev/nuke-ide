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
import type { FeatureDef } from '../../../common/cad-document';
import { buildFailures } from './build-failures';

const pad: FeatureDef = {
    id: 'pad-a',
    name: 'Fuel',
    type: 'pad',
    body: 'fuel',
    params: { length: 8 },
    suppressed: false,
    dependsOn: []
};

describe('viewport build failures', () => {
    it('shows only failed results in build order, with the imported source limited to reveal', () => {
        const source: FeatureDef = { ...pad, id: 'src', name: 'Housing', type: 'import' };
        expect(
            buildFailures(
                [pad, source],
                [
                    { featureId: 'other', status: 'built' },
                    { featureId: 'src', status: 'failed', error: 'Source file is missing' },
                    { featureId: 'clean', status: 'cached' },
                    { featureId: 'pad-a', status: 'failed', error: 'Invalid extrusion' },
                    { featureId: 'child', status: 'stale' }
                ]
            )
        ).toEqual([
            { label: 'Housing', message: 'Source file is missing', target: { id: 'src', editable: false } },
            { label: 'Fuel', message: 'Invalid extrusion', target: { id: 'pad-a', editable: true } }
        ]);
    });

    it('keeps the details without inferring a target from a name, an obsolete id or the message', () => {
        const failures = buildFailures(
            [pad],
            ['Fuel', 'removed', ''].map((featureId) => ({
                featureId,
                status: 'failed',
                error: 'Cannot fuse pad-a'
            }))
        );
        expect(failures.map((row) => row.label)).toEqual(['Fuel', 'removed', 'Unknown feature']);
        for (const row of failures) {
            expect(row.message).toBe('Cannot fuse pad-a');
            expect(row.target).toBeUndefined();
        }
    });

    it('never offers actions for ambiguous or suppressed features', () => {
        for (const features of [[pad, { ...pad, name: 'Another' }], [{ ...pad, suppressed: true }]]) {
            const [row] = buildFailures(features, [{ featureId: pad.id, status: 'failed' }]);
            expect(row.target).toBeUndefined();
            expect(row.message).toContain('did not provide');
        }
    });
});
