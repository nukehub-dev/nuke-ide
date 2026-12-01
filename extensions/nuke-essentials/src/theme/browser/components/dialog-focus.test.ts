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
import { focusWrapIndex } from './dialog-focus';

describe('focusWrapIndex', () => {
    it('keeps native Tab order inside the dialog', () => {
        expect(focusWrapIndex(1, 4, false)).toBeUndefined();
        expect(focusWrapIndex(2, 4, true)).toBeUndefined();
    });

    it('wraps forward from the last control and backward from the first', () => {
        expect(focusWrapIndex(3, 4, false)).toBe(0);
        expect(focusWrapIndex(0, 4, true)).toBe(3);
    });

    it('re-enters at the matching edge when focus sits outside the dialog', () => {
        expect(focusWrapIndex(-1, 4, false)).toBe(0);
        expect(focusWrapIndex(-1, 4, true)).toBe(3);
    });

    it('ignores empty dialogs', () => {
        expect(focusWrapIndex(0, 0, false)).toBeUndefined();
    });
});
