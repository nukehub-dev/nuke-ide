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
 * Shared TextMate token colors for the NukeIDE editor themes.
 *
 * The palette makes Python (and common TextMate grammars) clearer without
 * altering the shell colors: keywords, strings, numbers, builtins, calls,
 * types, parameters, decorators, comments and language constants each get a
 * distinct, theme-appropriate color with AA-readable contrast.
 */

export interface NukeTokenPalette {
    readonly comment: string;
    readonly keyword: string;
    readonly operator: string;
    readonly string: string;
    readonly number: string;
    readonly constant: string;
    readonly function: string;
    readonly type: string;
    readonly builtin: string;
    readonly parameter: string;
    readonly decorator: string;
    readonly language: string;
    readonly invalid: string;
}

export interface NukeTokenColorRule {
    readonly name: string;
    readonly scope: readonly string[];
    readonly settings: {
        readonly foreground?: string;
        readonly fontStyle?: string;
    };
}

export const LIGHT_TOKEN_PALETTE: NukeTokenPalette = {
    comment: '#6f675c',
    keyword: '#8a3d9c',
    operator: '#4b4740',
    string: '#2f7a55',
    number: '#b25709',
    constant: '#0d7490',
    function: '#1d5ea8',
    type: '#6e4aa8',
    builtin: '#0f7a70',
    parameter: '#85552f',
    decorator: '#b45309',
    language: '#9a4b1a',
    invalid: '#c62828'
};

export const DARK_TOKEN_PALETTE: NukeTokenPalette = {
    comment: '#94a38d',
    keyword: '#d896f0',
    operator: '#d4d4d4',
    string: '#9fd08a',
    number: '#f2b27c',
    constant: '#7fd4e8',
    function: '#82c7ff',
    type: '#e5cf8a',
    builtin: '#68d7c1',
    parameter: '#c7c3ff',
    decorator: '#f6a66f',
    language: '#f0a05a',
    invalid: '#f48771'
};

/** Build the token color rules for one base palette (light or dark). */
export function createTokenColors(palette: NukeTokenPalette): NukeTokenColorRule[] {
    return [
        {
            name: 'Comments',
            scope: ['comment', 'punctuation.definition.comment'],
            settings: { foreground: palette.comment, fontStyle: 'italic' }
        },
        {
            name: 'Strings',
            scope: ['string', 'string.quoted', 'string.template', 'punctuation.definition.string'],
            settings: { foreground: palette.string }
        },
        {
            name: 'Numeric constants',
            scope: ['constant.numeric'],
            settings: { foreground: palette.number }
        },
        {
            name: 'Language constants',
            scope: ['constant.language', 'constant.character', 'constant.other'],
            settings: { foreground: palette.constant }
        },
        {
            name: 'Keywords and storage',
            scope: ['keyword', 'keyword.control', 'storage.type', 'storage.modifier', 'storage'],
            settings: { foreground: palette.keyword }
        },
        {
            name: 'Operators',
            scope: ['keyword.operator'],
            settings: { foreground: palette.operator }
        },
        {
            name: 'Function calls and definitions',
            scope: ['entity.name.function', 'meta.function-call.generic', 'support.function.magic', 'support.function.builtin'],
            settings: { foreground: palette.function }
        },
        {
            name: 'Types and classes',
            scope: ['entity.name.type', 'entity.name.class', 'support.type', 'support.class', 'entity.other.inherited-class'],
            settings: { foreground: palette.type }
        },
        {
            name: 'Built-in helpers',
            scope: ['support.function', 'support.function.builtin', 'support.constant'],
            settings: { foreground: palette.builtin }
        },
        {
            name: 'Parameters',
            scope: ['variable.parameter', 'entity.other.attribute-name'],
            settings: { foreground: palette.parameter }
        },
        {
            name: 'Decorators',
            scope: ['entity.name.decorator', 'meta.decorator', 'punctuation.decorator'],
            settings: { foreground: palette.decorator, fontStyle: 'italic' }
        },
        {
            name: 'Language variables',
            scope: ['variable.language'],
            settings: { foreground: palette.language, fontStyle: 'italic' }
        },
        {
            name: 'Invalid or illegal syntax',
            scope: ['invalid', 'invalid.illegal'],
            settings: { foreground: palette.invalid }
        }
    ];
}

export const LIGHT_TOKEN_COLORS = createTokenColors(LIGHT_TOKEN_PALETTE);
export const DARK_TOKEN_COLORS = createTokenColors(DARK_TOKEN_PALETTE);
