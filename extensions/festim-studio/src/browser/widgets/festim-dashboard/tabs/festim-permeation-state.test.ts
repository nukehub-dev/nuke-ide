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
import { formatVertexValue } from './festim-permeation-state';

describe('formatVertexValue', () => {
    it('keeps plain decimals down to 1e-4', () => {
        expect(formatVertexValue(0)).toBe('0');
        expect(formatVertexValue(0.001)).toBe('0.001');
        expect(formatVertexValue(0.00015)).toBe('0.00015');
        expect(formatVertexValue(1.5)).toBe('1.5');
        expect(formatVertexValue(999999)).toBe('999999');
    });

    it('uses scientific notation for very small and very large values', () => {
        expect(formatVertexValue(0.00005)).toBe('5e-5');
        expect(formatVertexValue(1.5e-7)).toBe('1.5e-7');
        expect(formatVertexValue(2.5e21)).toBe('2.5e+21');
        expect(formatVertexValue(-1.25e-9)).toBe('-1.25e-9');
    });

    it('rounds away float residue in plain decimals', () => {
        expect(formatVertexValue(0.00030000000000000003)).toBe('0.0003');
        expect(formatVertexValue(0.0010000000000000002)).toBe('0.001');
    });

    it('leaves non-finite values readable', () => {
        expect(formatVertexValue(Number.NaN)).toBe('NaN');
        expect(formatVertexValue(Number.POSITIVE_INFINITY)).toBe('Infinity');
    });
});
