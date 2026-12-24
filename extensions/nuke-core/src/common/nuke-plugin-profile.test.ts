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
    isNativeNotebookExecutionProfile,
    isNukePythonActionOwnerProfile,
    normalizePluginProfile,
    NUKE_PLUGIN_PROFILES
} from './nuke-plugin-profile';

describe('plugin profile helpers', () => {
    it('defaults unset/empty values to legacy and rejects unknown values with guidance', () => {
        expect(normalizePluginProfile(undefined)).toBe('legacy');
        expect(normalizePluginProfile('')).toBe('legacy');
        expect(normalizePluginProfile('   ')).toBe('legacy');
        expect(normalizePluginProfile(' NATIVE ')).toBe('native');
        for (const variant of ['native', ' NATIVE ', 'bridge', ' Bridge', 'minimal', 'native-with-python']) {
            expect(normalizePluginProfile(variant)).toBe(variant.trim().toLowerCase());
        }
        expect(() => normalizePluginProfile('unknown')).toThrow(
            /Unknown plugin profile "unknown"\. Known profiles: legacy, bridge, native, native-with-python, minimal/
        );
    });

    it('keeps native execution and Nuke Python action ownership independent', () => {
        const expected: Record<string, { nativeExecution: boolean; pythonActionOwner: boolean }> = {
            legacy: { nativeExecution: false, pythonActionOwner: false },
            bridge: { nativeExecution: false, pythonActionOwner: true },
            native: { nativeExecution: true, pythonActionOwner: true },
            'native-with-python': { nativeExecution: true, pythonActionOwner: false },
            minimal: { nativeExecution: false, pythonActionOwner: false }
        };
        expect(Object.keys(expected).sort()).toEqual([...NUKE_PLUGIN_PROFILES].sort());
        for (const profile of NUKE_PLUGIN_PROFILES) {
            expect(isNativeNotebookExecutionProfile(profile), `${profile} native execution`).toBe(expected[profile].nativeExecution);
            expect(isNukePythonActionOwnerProfile(profile), `${profile} Python action owner`).toBe(expected[profile].pythonActionOwner);
        }
    });

    it('returns false for unset and non-owning profiles and rejects unknown values', () => {
        for (const value of [undefined, '', 'minimal']) {
            expect(isNativeNotebookExecutionProfile(value)).toBe(false);
            expect(isNukePythonActionOwnerProfile(value)).toBe(false);
        }
        expect(() => isNativeNotebookExecutionProfile('unknown')).toThrow(/Unknown plugin profile/);
        expect(() => isNukePythonActionOwnerProfile('unknown')).toThrow(/Unknown plugin profile/);
    });
});
