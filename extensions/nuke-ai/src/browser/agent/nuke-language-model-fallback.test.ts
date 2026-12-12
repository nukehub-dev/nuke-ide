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
import { AISettingsService, LanguageModelRegistry } from '@theia/ai-core';
import { resolveNukeFallbackModel, resolveReadyModel } from './nuke-language-model-fallback';

interface FakeModel {
    id: string;
    status: { status: string };
}

function model(id: string, status: string = 'ready'): FakeModel {
    return { id, status: { status } };
}

function registryWith(models: FakeModel[], readyById: Record<string, FakeModel | undefined> = {}): LanguageModelRegistry {
    return {
        getLanguageModels: async () => models,
        getLanguageModel: async (id: string) => models.find((entry) => entry.id === id),
        getReadyLanguageModel: async (id: string) => readyById[id]
    } as unknown as LanguageModelRegistry;
}

function settingsWith(pins: Record<string, string>): AISettingsService {
    return {
        getAgentSettings: async (agentId: string) =>
            pins[agentId] === undefined ? undefined : { languageModelRequirements: [{ purpose: 'chat', identifier: pins[agentId] }] }
    } as unknown as AISettingsService;
}

describe('resolveReadyModel', () => {
    it('returns the ready model for an alias through the frontend registry', async () => {
        const ready = model('deepseek/chat');
        const registry = registryWith([ready], { 'default/fast': ready });

        await expect(resolveReadyModel(registry, 'default/fast')).resolves.toBe(ready);
    });

    it('falls back to a ready check when the registry has no alias resolution', async () => {
        const ready = model('ready-model');
        const registry = {
            getLanguageModel: async (id: string) => (id === 'ready-model' ? ready : model(id, 'unavailable'))
        } as unknown as LanguageModelRegistry;

        await expect(resolveReadyModel(registry, 'ready-model')).resolves.toBe(ready);
        await expect(resolveReadyModel(registry, 'off-model')).resolves.toBeUndefined();
    });

    it('returns undefined instead of throwing when the registry fails', async () => {
        const registry = {
            getReadyLanguageModel: async () => {
                throw new Error('registry down');
            }
        } as unknown as LanguageModelRegistry;

        await expect(resolveReadyModel(registry, 'any')).resolves.toBeUndefined();
    });
});

describe('resolveNukeFallbackModel', () => {
    it('prefers a ready sibling pin over other ready models', async () => {
        const pinned = model('pinned-model');
        const other = model('other-ready');
        const registry = registryWith([other, pinned], { 'pinned-model': pinned });

        await expect(
            resolveNukeFallbackModel(registry, settingsWith({ NukeDiagnostics: 'pinned-model' }), 'chat', ['NukeDiagnostics'])
        ).resolves.toBe(pinned);
    });

    it('skips a sibling pin that is not ready and uses the next sibling', async () => {
        const second = model('second-model');
        const firstReady = model('first-ready');
        const registry = registryWith([firstReady, second], { 'second-model': second });

        const resolved = await resolveNukeFallbackModel(
            registry,
            settingsWith({ First: 'missing-model', Second: 'second-model' }),
            'chat',
            ['First', 'Second']
        );

        expect(resolved).toBe(second);
    });

    it('matches the sibling pin by purpose', async () => {
        const registry = registryWith([model('first-ready')]);
        const settings = {
            getAgentSettings: async () => ({ languageModelRequirements: [{ purpose: 'other', identifier: 'pinned-model' }] })
        } as unknown as AISettingsService;

        const resolved = await resolveNukeFallbackModel(registry, settings, 'chat', ['Sibling']);

        expect(resolved?.id).toBe('first-ready');
    });

    it('returns the first ready model when nothing is pinned', async () => {
        const registry = registryWith([model('off-model', 'unavailable'), model('ready-model')]);

        const resolved = await resolveNukeFallbackModel(registry, undefined, 'chat', ['NukeDiagnostics']);

        expect(resolved?.id).toBe('ready-model');
    });

    it('returns undefined when no model is ready or the registry fails', async () => {
        await expect(
            resolveNukeFallbackModel(registryWith([model('off-model', 'unavailable')]), undefined, 'chat', [])
        ).resolves.toBeUndefined();

        const failing = {
            getLanguageModels: async () => {
                throw new Error('registry down');
            }
        } as unknown as LanguageModelRegistry;
        await expect(resolveNukeFallbackModel(failing, undefined, 'chat', [])).resolves.toBeUndefined();
    });
});
