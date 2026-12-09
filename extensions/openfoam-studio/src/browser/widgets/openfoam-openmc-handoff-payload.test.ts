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
import { createOpenMcHandoffForm } from './openfoam-openmc-handoff-model';
import { parseOpenFoamHandoffPayload } from './openfoam-openmc-handoff-payload';

describe('parseOpenFoamHandoffPayload', () => {
    it('accepts a statepoint with optional model and project paths', () => {
        const parsed = parseOpenFoamHandoffPayload({
            statepointPath: ' /workspace/statepoint.100.h5 ',
            modelDirectory: '/workspace/model',
            projectPath: '/workspace/case.nuke-openfoam'
        });
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
            expect(parsed.payload).toEqual({
                statepointPath: '/workspace/statepoint.100.h5',
                modelDirectory: '/workspace/model',
                projectPath: '/workspace/case.nuke-openfoam'
            });
        }
    });

    it('accepts the minimal payload', () => {
        const parsed = parseOpenFoamHandoffPayload({ statepointPath: '/workspace/statepoint.1.h5' });
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
            expect(parsed.payload.modelDirectory).toBeUndefined();
            expect(parsed.payload.projectPath).toBeUndefined();
        }
    });

    it('never adopts a .nuke-openmc sender project as the OpenFOAM target', () => {
        const parsed = parseOpenFoamHandoffPayload({
            statepointPath: '/workspace/statepoint.100.h5',
            modelDirectory: '/workspace/model',
            projectPath: '/workspace/reactor.nuke-openmc'
        });
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
            expect(parsed.payload.statepointPath).toBe('/workspace/statepoint.100.h5');
            expect(parsed.payload.projectPath).toBeUndefined();
        }
    });

    it('keeps an explicitly provided .nuke-openfoam target', () => {
        const parsed = parseOpenFoamHandoffPayload({
            statepointPath: '/workspace/statepoint.100.h5',
            projectPath: '/workspace/cases/reactor.nuke-openfoam'
        });
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
            expect(parsed.payload.projectPath).toBe('/workspace/cases/reactor.nuke-openfoam');
        }
    });

    it.each([
        [undefined, 'missing'],
        ['statepoint.h5', 'missing'],
        [[], 'missing'],
        [{}, 'no statepoint path'],
        [{ statepointPath: '   ' }, 'no statepoint path'],
        [{ statepointPath: 42 }, 'path string'],
        [{ statepointPath: '/ok.h5', modelDirectory: 3 }, 'path string'],
        [{ statepointPath: '/ok.h5', projectPath: 'bad\u0000path' }, 'control characters']
    ])('reports a finding for %j', (value, message) => {
        const parsed = parseOpenFoamHandoffPayload(value);
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
            expect(parsed.message.toLowerCase()).toContain(message.toLowerCase());
            expect(parsed.findings[0]?.code).toBe('openfoam.invalid-openmc-handoff-payload');
        }
    });
});

describe('createOpenMcHandoffForm prefill', () => {
    it('copies sender source paths without changing defaults', () => {
        const form = createOpenMcHandoffForm('/workspace/case.nuke-openfoam', {
            statepointPath: '/workspace/statepoint.100.h5',
            modelDirectory: '/workspace/model'
        });
        expect(form.projectFile).toBe('/workspace/case.nuke-openfoam');
        expect(form.statepointPath).toBe('/workspace/statepoint.100.h5');
        expect(form.modelDirectory).toBe('/workspace/model');
        expect(form.stateName).toBe('openmc');
        expect(form.zones).toHaveLength(3);
    });

    it('keeps blank defaults without a prefill', () => {
        const form = createOpenMcHandoffForm('/workspace/case.nuke-openfoam');
        expect(form.statepointPath).toBe('');
        expect(form.modelDirectory).toBe('');
    });
});
