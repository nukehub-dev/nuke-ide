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

import { describe, expect, it, vi } from 'vitest';
import {
    bindNukePythonPreferences,
    NukePythonPreferenceContribution,
    NukePythonPreferences,
    NukePythonPreferenceSchema
} from './nuke-python-preferences';

describe('NukePythonPreferences', () => {
    it('declares the structured arguments preference with an empty default', () => {
        const prop = NukePythonPreferenceSchema.properties['nuke.python.arguments'];
        expect(prop).toBeDefined();
        expect(prop.type).toBe('array');
        expect(prop.default).toEqual([]);
        expect(prop.items).toEqual({ type: 'string' });
        expect(prop.description).toContain('structured');
    });

    it('declares a user-scope restricted language server path preference', () => {
        const prop = NukePythonPreferenceSchema.properties['nuke.python.basedPyright.serverPath'];
        expect(prop).toBeDefined();
        expect(prop.type).toBe('string');
        expect(prop.default).toBe('');
        expect(prop.scope).toBe(1);
        expect(prop.restricted).toBe(true);
        expect(prop.description).toContain('user scope');
    });

    it('binds the preference schema and proxy', () => {
        const bind = vi.fn((token: unknown) => {
            return {
                toConstantValue: vi.fn(),
                toService: vi.fn(),
                toDynamicValue: vi.fn(() => ({ inSingletonScope: vi.fn() }))
            };
        });
        bindNukePythonPreferences(bind as never);
        expect(bind).toHaveBeenCalledWith(NukePythonPreferenceContribution);
        expect(bind).toHaveBeenCalledWith(NukePythonPreferences);
    });
});
