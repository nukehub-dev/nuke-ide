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
import type { NukeEnvironment } from '../../common/nuke-core-protocol';
import {
    formatEnvironmentDeletionInquiry,
    NukeEnvironmentDeletionRegistry,
    NukeEnvironmentDeletionParticipant
} from './environment-deletion-registry';

const ENV: NukeEnvironment = {
    name: 'project',
    pythonPath: '/workspace/.venv/bin/python',
    envPath: '/workspace/.venv',
    type: 'venv'
};

describe('NukeEnvironmentDeletionRegistry', () => {
    it('collects sorted impacts and treats participant failures as blocking uncertainty', async () => {
        const registry = new NukeEnvironmentDeletionRegistry();
        const notebook: NukeEnvironmentDeletionParticipant = {
            id: 'nuke-notebook',
            getDeletionImpacts: vi.fn(async () => ({
                participantId: 'nuke-notebook',
                summary: '1 running notebook will lose its environment',
                detail: 'analysis.ipynb'
            }))
        };
        const broken: NukeEnvironmentDeletionParticipant = {
            id: 'broken-consumer',
            getDeletionImpacts: vi.fn(async () => {
                throw new Error('boom');
            })
        };
        const clean: NukeEnvironmentDeletionParticipant = {
            id: 'clean-consumer',
            getDeletionImpacts: vi.fn(async () => undefined)
        };
        const disposables = [registry.register(notebook), registry.register(broken), registry.register(clean)];
        expect(registry.registeredIds()).toEqual(['broken-consumer', 'clean-consumer', 'nuke-notebook']);
        const inquiry = await registry.collectImpacts(ENV);
        expect(inquiry.hasBlockingImpact).toBe(true);
        expect(inquiry.impacts).toEqual([
            {
                participantId: 'nuke-notebook',
                summary: '1 running notebook will lose its environment',
                detail: 'analysis.ipynb'
            }
        ]);
        expect(inquiry.errors).toEqual(['Could not check active broken-consumer work.']);
        expect(formatEnvironmentDeletionInquiry(ENV, inquiry)).toContain('analysis.ipynb');
        expect(formatEnvironmentDeletionInquiry(ENV, inquiry)).toContain('does not stop unrelated processes');
        for (const disposable of disposables) {
            disposable.dispose();
        }
        expect(registry.registeredIds()).toEqual([]);
        expect((await registry.collectImpacts(ENV)).hasBlockingImpact).toBe(false);
    });

    it('rejects duplicate and malformed participants', () => {
        const registry = new NukeEnvironmentDeletionRegistry();
        const participant: NukeEnvironmentDeletionParticipant = {
            id: 'consumer',
            getDeletionImpacts: async () => undefined
        };
        registry.register(participant);
        expect(() => registry.register(participant)).toThrow(/already registered/);
        expect(() => registry.register({ id: '', getDeletionImpacts: async () => undefined })).toThrow(/non-empty id/);
    });
});
