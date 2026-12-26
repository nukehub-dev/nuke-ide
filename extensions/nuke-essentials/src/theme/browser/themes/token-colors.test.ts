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

function contrastRatio(foreground: string, background: string): number {
    const luminance = (color: string): number => {
        const hex = color.replace('#', '');
        const channels = [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
        const linear = channels.map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    };
    const first = luminance(foreground);
    const second = luminance(background);
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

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

    it('keeps semantic text and interactive color pairs above WCAG AA contrast in all six themes', () => {
        const themes = [
            ['Light', lightTheme],
            ['Blue Light', blueLightTheme],
            ['Red Light', redLightTheme],
            ['Dark', darkTheme],
            ['Blue Dark', blueDarkTheme],
            ['Red Dark', redDarkTheme]
        ] as const;
        for (const [name, theme] of themes) {
            const colors = theme.colors as Record<string, string>;
            const pairs: Array<[string, string, string, number]> = [
                ['button foreground/background', colors['button.foreground'], colors['button.background'], 4.5],
                ['button foreground/hover', colors['button.foreground'], colors['button.hoverBackground'], 4.5],
                ['badge foreground/background', colors['badge.foreground'], colors['badge.background'], 4.5],
                ['secondary button foreground/background', colors['secondaryButton.foreground'], colors['secondaryButton.background'], 4.5],
                ['secondary button foreground/hover', colors['secondaryButton.foreground'], colors['secondaryButton.hoverBackground'], 4.5],
                ['sidebar title/sidebar', colors['sideBarTitle.foreground'], colors['sideBar.background'], 4.5],
                ['picker highlight/input', colors['list.highlightForeground'], colors['quickInput.background'], 4.5],
                ['picker highlight/focus', colors['list.highlightForeground'], colors['quickInputList.focusBackground'], 4.5],
                ['picker group/input', colors['pickerGroup.foreground'], colors['quickInput.background'], 4.5],
                ['welcome switch on thumb/track', colors['button.foreground'], colors['button.background'], 3],
                ['welcome switch off thumb/track', colors['button.secondaryForeground'], colors['button.secondaryBackground'], 3]
            ];
            for (const surface of [
                'editor.background',
                'editorWidget.background',
                'sideBar.background',
                'panel.background',
                'quickInput.background'
            ]) {
                pairs.push([`link/${surface}`, colors['textLink.foreground'], colors[surface], 4.5]);
                pairs.push([`active link/${surface}`, colors['textLink.activeForeground'], colors[surface], 4.5]);
            }
            for (const surface of [
                'editor.background',
                'editorWidget.background',
                'sideBar.background',
                'sideBarSectionHeader.background',
                'statusBar.background',
                'titleBar.activeBackground',
                'panel.background',
                'quickInput.background'
            ]) {
                pairs.push([`description/${surface}`, colors.descriptionForeground, colors[surface], 4.5]);
            }
            for (const [label, foreground, background, minimum] of pairs) {
                expect(contrastRatio(foreground, background), `${name} ${label}: ${foreground} on ${background}`).toBeGreaterThanOrEqual(
                    minimum
                );
            }
        }
    });
});
