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
import { buildFestimProjectTemplate, previewFestimProjectTemplate } from '../../../common/project-templates';
import { formatTemplateParameterValue, parseTemplateParameterValue } from './new-project-parameter-format';

describe('formatTemplateParameterValue', () => {
    it('keeps mid-range values plain', () => {
        expect(formatTemplateParameterValue(900)).toBe('900');
        expect(formatTemplateParameterValue(1800)).toBe('1800');
        expect(formatTemplateParameterValue(0)).toBe('0');
        expect(formatTemplateParameterValue(0.001)).toBe('0.001');
    });

    it('uses trimmed scientific notation for large and small magnitudes', () => {
        expect(formatTemplateParameterValue(1e18)).toBe('1e+18');
        expect(formatTemplateParameterValue(2e18)).toBe('2e+18');
        expect(formatTemplateParameterValue(1e6)).toBe('1e+6');
        expect(formatTemplateParameterValue(1e-9)).toBe('1e-9');
    });

    it('renders non-finite values as empty field text', () => {
        expect(formatTemplateParameterValue(Number.NaN)).toBe('');
        expect(formatTemplateParameterValue(Number.POSITIVE_INFINITY)).toBe('');
    });
});

describe('parseTemplateParameterValue', () => {
    it('parses plain and scientific text to the exact stored number', () => {
        expect(parseTemplateParameterValue('900')).toBe(900);
        expect(parseTemplateParameterValue(' 1e+18 ')).toBe(1e18);
        expect(parseTemplateParameterValue('2.5e15')).toBe(2.5e15);
        expect(parseTemplateParameterValue('.5')).toBe(0.5);
        expect(parseTemplateParameterValue(formatTemplateParameterValue(1e18))).toBe(1e18);
    });

    it('rejects empty, partial, grouped, and malformed text', () => {
        expect(parseTemplateParameterValue('')).toBeUndefined();
        expect(parseTemplateParameterValue('   ')).toBeUndefined();
        expect(parseTemplateParameterValue('1e')).toBeUndefined();
        expect(parseTemplateParameterValue('1,000,000,000,000,000,000')).toBeUndefined();
        expect(parseTemplateParameterValue('abc')).toBeUndefined();
        expect(parseTemplateParameterValue('1e999')).toBeUndefined();
    });
});

describe('ARC blanket sector preview', () => {
    it('reads the tritium source in scientific notation, not a bare integer', () => {
        expect(previewFestimProjectTemplate('arc-blanket-sector')).toBe(
            'ARC V3A 10° FLiBe blanket · 1800 s transient · source 1e+18 m^-3 s^-1'
        );
        expect(previewFestimProjectTemplate('arc-blanket-sector', { sourceScale: 2e18 })).toContain('source 2e+18 m^-3 s^-1');
        expect(previewFestimProjectTemplate('arc-blanket-sector')).not.toContain('1000000000000000000');
    });

    it('leaves the stored template source value unchanged', () => {
        expect(buildFestimProjectTemplate('arc-blanket-sector').sources[0].value).toBe(1e18);
    });
});
