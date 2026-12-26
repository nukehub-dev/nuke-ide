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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import { createTokenColors, DARK_TOKEN_COLORS, DARK_TOKEN_PALETTE, LIGHT_TOKEN_COLORS, LIGHT_TOKEN_PALETTE } from './token-colors';
import { darkTheme } from './dark';
import { lightTheme } from './light';
import { blueDarkTheme } from './blue-dark';
import { blueLightTheme } from './blue-light';
import { redDarkTheme } from './red-dark';
import { redLightTheme } from './red-light';

describe('NukeIDE editor token colors', () => {
    it('provides distinct readable Python token rules for light and dark themes', () => {
        const scopes = new Set(LIGHT_TOKEN_COLORS.flatMap((rule) => rule.scope));
        for (const expected of [
            'comment',
            'keyword',
            'keyword.operator',
            'string',
            'constant.numeric',
            'constant.language',
            'entity.name.function',
            'support.function.builtin',
            'entity.name.type',
            'variable.parameter',
            'meta.decorator',
            'variable.language'
        ]) {
            expect(scopes.has(expected), expected).toBe(true);
        }
        const lightColors = new Set(LIGHT_TOKEN_COLORS.map((rule) => rule.settings.foreground));
        const darkColors = new Set(DARK_TOKEN_COLORS.map((rule) => rule.settings.foreground));
        expect(lightColors.size).toBeGreaterThanOrEqual(8);
        expect(darkColors.size).toBeGreaterThanOrEqual(8);
        expect(LIGHT_TOKEN_PALETTE.comment).not.toBe(DARK_TOKEN_PALETTE.comment);
        for (const color of [...lightColors, ...darkColors]) {
            expect(color).toMatch(/^#[0-9a-f]{6}$/i);
        }
    });

    it('attaches token rules to all six NukeIDE themes', () => {
        for (const theme of [lightTheme, blueLightTheme, redLightTheme, darkTheme, blueDarkTheme, redDarkTheme]) {
            expect(theme.tokenColors.length).toBeGreaterThan(8);
        }
        expect(createTokenColors(LIGHT_TOKEN_PALETTE)).toEqual(LIGHT_TOKEN_COLORS);
    });
});
