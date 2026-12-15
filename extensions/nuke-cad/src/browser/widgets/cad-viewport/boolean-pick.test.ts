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
import { booleanToolPickRequest, resolveBooleanToolPick, toggleBooleanToolBody } from './boolean-pick';

const bodies = [{ id: 'body-1' }, { id: 'body-2' }, { id: 'body-3' }];

describe('booleanToolPickRequest', () => {
    it('carries the boolean feature type', () => {
        expect(booleanToolPickRequest('booleanFuse')).toEqual({ type: 'booleanFuse' });
        expect(booleanToolPickRequest('booleanCut')).toEqual({ type: 'booleanCut' });
        expect(booleanToolPickRequest('booleanCommon')).toEqual({ type: 'booleanCommon' });
    });
});

describe('resolveBooleanToolPick', () => {
    it('resolves a live body id', () => {
        expect(resolveBooleanToolPick(bodies, 'body-2')).toBe('body-2');
    });

    it('guards against deleted, empty, and non-string candidates', () => {
        expect(resolveBooleanToolPick(bodies, 'deleted')).toBeUndefined();
        expect(resolveBooleanToolPick(bodies, undefined)).toBeUndefined();
        expect(resolveBooleanToolPick(bodies, '')).toBeUndefined();
        expect(resolveBooleanToolPick(bodies, 42)).toBeUndefined();
        expect(resolveBooleanToolPick([], 'body-1')).toBeUndefined();
    });
});

describe('toggleBooleanToolBody', () => {
    it('adds a new tool body without duplicates', () => {
        expect(toggleBooleanToolBody([], 'body-2', 'body-1')).toEqual({ ok: true, toolBodies: ['body-2'] });
        expect(toggleBooleanToolBody(['body-2'], 'body-3', 'body-1')).toEqual({ ok: true, toolBodies: ['body-2', 'body-3'] });
    });

    it('removes a tool body clicked again', () => {
        expect(toggleBooleanToolBody(['body-2', 'body-3'], 'body-2', 'body-1')).toEqual({ ok: true, toolBodies: ['body-3'] });
    });

    it('rejects the target body as its own tool', () => {
        expect(toggleBooleanToolBody([], 'body-1', 'body-1')).toEqual({
            ok: false,
            error: 'The target body cannot also be a tool body.'
        });
    });
});
