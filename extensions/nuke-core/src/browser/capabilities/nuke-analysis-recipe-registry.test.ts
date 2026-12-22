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
import { NukeAnalysisRecipeRegistryImpl, validateAnalysisRecipe } from './nuke-analysis-recipe-registry';
import type { NukeAnalysisRecipe, NukeAnalysisRecipeContribution } from '../../common/nuke-analysis-recipe-protocol';

const logger = {
    error: () => undefined,
    warn: () => undefined,
    info: () => undefined,
    debug: () => undefined,
    trace: () => undefined,
    fatal: () => undefined
} as any;

function contribution(register: (registry: any) => void): NukeAnalysisRecipeContribution {
    return { registerAnalysisRecipes: register };
}

function recipe(id: string, overrides: Partial<NukeAnalysisRecipe> = {}): NukeAnalysisRecipe {
    return {
        id,
        version: '1.0.0',
        label: id,
        ownerExtension: 'openmc-studio',
        canHandle: (artifact) => artifact.kind === 'openmc.statepoint',
        preview: async ({ artifact }) => ({
            recipeId: id,
            recipeVersion: '1.0.0',
            title: id,
            origin: artifact.uri,
            artifact,
            dependencies: [],
            cells: [{ kind: 'code', source: 'print(1)' }]
        }),
        ...overrides
    };
}

describe('NukeAnalysisRecipeRegistry', () => {
    it('registers contributed recipes and filters by artifact', () => {
        const registry = new NukeAnalysisRecipeRegistryImpl(
            {
                getContributions: () => [contribution((r) => r.register(recipe('openmc.statepoint', { label: 'OpenMC Statepoint' })))]
            } as any,
            logger
        );
        expect(registry.list().map((entry) => entry.id)).toEqual(['openmc.statepoint']);
        const artifact = { uri: 'statepoint.10.h5', kind: 'openmc.statepoint' };
        expect(registry.findByArtifact(artifact).map((entry) => entry.id)).toEqual(['openmc.statepoint']);
        expect(registry.findByArtifact({ uri: 'x', kind: 'other' })).toEqual([]);
        expect(registry.find('openmc.statepoint')?.label).toBe('OpenMC Statepoint');
    });

    it('rejects invalid and duplicate recipes without blocking later ones', () => {
        const registry = new NukeAnalysisRecipeRegistryImpl(
            {
                getContributions: () => [
                    contribution((r) => {
                        r.register({ ...recipe('bad'), preview: undefined });
                        r.register(recipe('one'));
                        r.register(recipe('one'));
                        r.register(recipe('two'));
                    })
                ]
            } as any,
            logger
        );
        expect(registry.list().map((entry) => entry.id)).toEqual(['one', 'two']);
        expect(validateAnalysisRecipe(recipe('one'))).toEqual([]);
        expect(validateAnalysisRecipe({ ...recipe('one'), id: 'bad id' })).not.toEqual([]);
    });

    it('hides recipes whose canHandle throws', () => {
        const registry = new NukeAnalysisRecipeRegistryImpl(
            {
                getContributions: () => [
                    contribution((r) => {
                        r.register(
                            recipe('throwing', {
                                canHandle: () => {
                                    throw new Error('boom');
                                }
                            })
                        );
                        r.register(recipe('safe'));
                    })
                ]
            } as any,
            logger
        );
        expect(registry.findByArtifact({ uri: 'x', kind: 'openmc.statepoint' }).map((entry) => entry.id)).toEqual(['safe']);
    });
});
