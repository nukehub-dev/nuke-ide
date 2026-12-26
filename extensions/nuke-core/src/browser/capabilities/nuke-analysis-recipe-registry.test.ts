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
import { NukeAnalysisRecipeRegistryImpl, validateAnalysisRecipe } from './nuke-analysis-recipe-registry';
import {
    validateAnalysisArtifactDescriptor,
    type NukeAnalysisRecipe,
    type NukeAnalysisRecipeContribution
} from '../../common/nuke-analysis-recipe-protocol';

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

    it('rejects invalid, duplicate-id and duplicate-kind recipes without blocking later ones', () => {
        const registry = new NukeAnalysisRecipeRegistryImpl(
            {
                getContributions: () => [
                    contribution((r) => {
                        r.register({ ...recipe('bad'), preview: undefined });
                        r.register({ ...recipe('missing-metadata'), ownerExtension: '   ' });
                        r.register({ ...recipe('bad-resolver'), resolveArtifact: 'not-a-function' as any });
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
        expect(validateAnalysisRecipe({ ...recipe('one'), label: ' ' })).toContain('label must be a non-empty string');
        expect(validateAnalysisRecipe({ ...recipe('one'), ownerExtension: '' })).toContain('ownerExtension must be a non-empty string');
        expect(validateAnalysisRecipe({ ...recipe('one'), version: '' })).toContain('version must be a non-empty string');
        expect(validateAnalysisRecipe({ ...recipe('one'), resolveArtifact: 1 as any })).toContain(
            'resolveArtifact must be a function when present'
        );
    });

    it('keeps valid legacy contributions without a resolver and hides throwing predicates', () => {
        const registry = new NukeAnalysisRecipeRegistryImpl(
            {
                getContributions: () => [
                    contribution((r) => {
                        r.register(recipe('legacy', { label: 'Legacy Recipe' }));
                        r.register(
                            recipe('throwing', {
                                canHandle: () => {
                                    throw new Error('boom');
                                }
                            })
                        );
                        r.register(
                            recipe('resolved', {
                                resolveArtifact: async (selection) => ({
                                    uri: selection.uri,
                                    kind: 'openmc.statepoint',
                                    displayName: selection.displayName
                                })
                            })
                        );
                    })
                ]
            } as any,
            logger
        );
        expect(registry.find('legacy')).toMatchObject({ id: 'legacy', label: 'Legacy Recipe' });
        expect(registry.find('legacy')?.resolveArtifact).toBeUndefined();
        expect(registry.find('resolved')?.resolveArtifact).toBeTypeOf('function');
        expect(registry.findByArtifact({ uri: 'x', kind: 'openmc.statepoint' }).map((entry) => entry.id)).toEqual(['legacy', 'resolved']);
    });

    it('validates resolver descriptors strictly and reports invalid shapes', () => {
        expect(validateAnalysisArtifactDescriptor(undefined)).toMatchObject({ ok: false });
        expect(validateAnalysisArtifactDescriptor(null)).toMatchObject({ ok: false });
        expect(validateAnalysisArtifactDescriptor([])).toMatchObject({ ok: false });
        expect(validateAnalysisArtifactDescriptor({ uri: ' ', kind: 'openmc.statepoint' })).toMatchObject({ ok: false });
        expect(validateAnalysisArtifactDescriptor({ uri: 'file:///workspace/a.h5', kind: '' })).toMatchObject({ ok: false });
        expect(validateAnalysisArtifactDescriptor({ uri: 'file:///workspace/a.h5', kind: 'openmc.statepoint', revision: 1 })).toMatchObject(
            { ok: false }
        );
        expect(validateAnalysisArtifactDescriptor({ uri: 'file:///workspace/a.h5', kind: 'openmc.statepoint', size: -1 })).toMatchObject({
            ok: false
        });
        expect(
            validateAnalysisArtifactDescriptor({ uri: 'file:///workspace/a.h5', kind: 'openmc.statepoint', size: Number.NaN })
        ).toMatchObject({ ok: false });
        expect(
            validateAnalysisArtifactDescriptor({
                uri: 'file:///workspace/a.h5',
                kind: 'openmc.statepoint',
                displayName: 42
            })
        ).toMatchObject({ ok: false });
        expect(
            validateAnalysisArtifactDescriptor({
                uri: ' file:///workspace/a.h5 ',
                kind: ' openmc.statepoint ',
                revision: ' rev-1 ',
                size: 12,
                displayName: ' a.h5 '
            })
        ).toEqual({
            ok: true,
            artifact: {
                uri: 'file:///workspace/a.h5',
                kind: 'openmc.statepoint',
                revision: 'rev-1',
                size: 12,
                displayName: 'a.h5'
            }
        });
    });

    it('fires change events until their listener is disposed while a picker is open', () => {
        const registry = new NukeAnalysisRecipeRegistryImpl({ getContributions: () => [] } as any, logger);
        const listener = vi.fn();
        const subscription = registry.onDidChange(listener);
        registry.register(recipe('first'));
        expect(listener).toHaveBeenCalledTimes(1);
        subscription.dispose();
        registry.register(recipe('second'));
        expect(listener).toHaveBeenCalledTimes(1);
        expect(registry.find('second')).toBeDefined();
        expect(registry.find('first')).toBeDefined();
    });
});
