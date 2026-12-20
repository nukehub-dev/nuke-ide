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

import { describe, expect, it } from 'vitest';
import type { TopologyRef } from '../../../common/topology-refs';
import { padDraft, validatePad } from './pad-draft';

describe('Pad draft', () => {
    it('preserves a sketch-normal direction and retains the entered taper for preview and save', () => {
        const draft = padDraft({ length: 3, symmetric: true, angle: -2.5 });
        expect(validatePad(draft)).toEqual({ ok: true, params: { length: 3, symmetric: true, angle: -2.5 } });
        expect(validatePad({ ...draft, axis: 'y', angle: '0', twoSided: true })).toEqual({
            ok: true,
            params: { length: 3, symmetric: true, twoSided: true, axis: 'y' }
        });
    });
    it.each(['', '0', '-5', '1e', '0x2', 'Infinity'])('rejects invalid length %j before checking angle', (length) => {
        expect(validatePad({ ...padDraft(), length, angle: '90' })).toMatchObject({ ok: false, field: 'length' });
    });
    it.each(['90', '-90', '1e', 'no'])('rejects invalid angle %j', (angle) => {
        expect(validatePad({ ...padDraft(), angle })).toMatchObject({ ok: false, field: 'angle' });
    });
    it('keeps inactive end settings out of the geometry until reselected', () => {
        const draft = padDraft({ length: 5, symmetric: true, twoSided: true, end: 'upToFirst', upToBody: 'target' });
        expect(validatePad(draft)).toEqual({ ok: true, params: { end: 'upToFirst', symmetric: false, upToBody: 'target' } });
        expect(validatePad({ ...draft, end: 'throughAll' })).toEqual({ ok: true, params: { end: 'throughAll', symmetric: false } });
        expect(validatePad({ ...draft, end: 'blind' })).toEqual({ ok: true, params: { length: 5, symmetric: true, twoSided: true } });
        expect(validatePad({ ...draft, end: 'upToFace' })).toMatchObject({ ok: false, field: 'face' });
    });
    it('retains a legacy face reference and excludes body limits from face ends', () => {
        const upToFace: TopologyRef = {
            featureId: 'support',
            kind: 'face',
            fingerprint: { surfaceType: 'plane', area: 1, center: [0, 0, 1] }
        };
        expect(validatePad({ ...padDraft({ upToFace }), upToBody: 'target' })).toEqual({
            ok: true,
            params: { end: 'upToFace', upToFace, symmetric: false }
        });
    });
});
