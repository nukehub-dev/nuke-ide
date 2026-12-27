// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import {
    NUKE_NOTEBOOK_SCENE_LIMITS,
    NUKE_NOTEBOOK_SCENE_PROVIDER_VERSION,
    NotebookSceneProvider
} from '../../common/notebook-scene-protocol';
import { NukeNotebookSceneRegistryImpl } from './notebook-scene-registry';

function provider(id = 'test-scene'): NotebookSceneProvider {
    return {
        id,
        label: 'Test scene',
        version: NUKE_NOTEBOOK_SCENE_PROVIDER_VERSION,
        mount: async () => ({
            resize: () => undefined,
            resetView: () => undefined,
            setColorBy: () => false,
            screenshot: async () => undefined,
            dispose: () => undefined
        })
    };
}

function registryWith(providers: NotebookSceneProvider[]): NukeNotebookSceneRegistryImpl {
    const contributions = {
        getContributions: () => [
            {
                registerNotebookScenes: (registry: NukeNotebookSceneRegistryImpl) => {
                    for (const entry of providers) {
                        registry.register(entry);
                    }
                }
            }
        ]
    };
    const logger = { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined, trace: () => undefined };
    const registry = new NukeNotebookSceneRegistryImpl(contributions as never, logger as never);
    (registry as unknown as { initialize(): void }).initialize();
    return registry;
}

describe('NukeNotebookSceneRegistry', () => {
    it('is inert without contributions and validates provider registrations', () => {
        const empty = registryWith([]);
        expect(empty.hasProvider).toBe(false);
        expect(empty.getProvider()).toBeUndefined();
        expect(empty.acquireSceneSlot('editor-a')).toBeDefined();
        expect(() =>
            empty.register({
                id: 'bad id',
                label: 'x',
                version: 1,
                mount: async () => provider().mount({} as never, {} as never, {} as never)
            })
        ).not.toThrow();
        expect(empty.hasProvider).toBe(false);

        const registry = registryWith([provider('alpha')]);
        expect(registry.hasProvider).toBe(true);
        expect(registry.listProviders().map((entry) => entry.id)).toEqual(['alpha']);
        const duplicate = registry.register(provider('alpha'));
        duplicate.dispose();
        expect(registry.listProviders()).toHaveLength(1);
        const wrongVersion = registry.register({ ...provider('beta'), version: 99 });
        expect(wrongVersion).toBeDefined();
        expect(registry.listProviders().map((entry) => entry.id)).toEqual(['alpha']);
    });

    it('enforces per-editor and application-wide active scene budgets and releases idempotently', () => {
        const registry = registryWith([provider()]);
        const a1 = registry.acquireSceneSlot('editor-a')!;
        const a2 = registry.acquireSceneSlot('editor-a')!;
        expect(registry.acquireSceneSlot('editor-a')).toBeUndefined();
        const b1 = registry.acquireSceneSlot('editor-b')!;
        const b2 = registry.acquireSceneSlot('editor-b')!;
        expect(registry.activeSceneCount).toBe(NUKE_NOTEBOOK_SCENE_LIMITS.maxActiveApplicationWide);
        expect(registry.acquireSceneSlot('editor-c')).toBeUndefined();
        a1.dispose();
        a1.dispose();
        expect(registry.activeSceneCount).toBe(3);
        const c1 = registry.acquireSceneSlot('editor-c')!;
        expect(registry.activeSceneCount).toBe(4);
        a2.dispose();
        b1.dispose();
        b2.dispose();
        c1.dispose();
        expect(registry.activeSceneCount).toBe(0);
    });
});
