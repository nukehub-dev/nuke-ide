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

vi.mock('@theia/core/lib/browser/storage-service', () => ({
    StorageService: Symbol('StorageService')
}));
vi.mock('@theia/workspace/lib/browser', () => ({
    WorkspaceService: class WorkspaceService {}
}));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({
    WorkspaceService: class WorkspaceService {}
}));

import type { StorageService } from '@theia/core/lib/browser/storage-service';
import type { WorkspaceService } from '@theia/workspace/lib/browser';
import {
    MAX_RECENT_MODELS,
    RECENT_MODELS_VERSION,
    canonicalRecentModelUri,
    isSupportedRecentModelUri,
    normalizeRecentModels,
    parseRecentModels,
    promoteRecentModel,
    recentModelFileName,
    recentModelFormat,
    recentModelFormatLabel,
    recentModelParentPath,
    removeRecentModel,
    serializeRecentModels,
    type RecentModelEntry
} from './recent-models';
import { RECENT_MODELS_STORAGE_KEY, RecentModelsService } from './recent-models-service';

describe('canonicalRecentModelUri', () => {
    it('accepts supported model URIs and preserves path case', () => {
        expect(canonicalRecentModelUri('file:///Work/Model.nuke-cad')).toBe('file:///Work/Model.nuke-cad');
        expect(canonicalRecentModelUri('file:///work/Model.STEP')).toBe('file:///work/Model.STEP');
        expect(canonicalRecentModelUri('file:///work/model.stp')).toBe('file:///work/model.stp');
        expect(canonicalRecentModelUri('file:///work/model.brep')).toBe('file:///work/model.brep');
        expect(canonicalRecentModelUri('file:///work/analysis.py')).toBe('file:///work/analysis.py');
        expect(isSupportedRecentModelUri('file:///work/Model.nuke-cad')).toBe(true);
        // File paths are case-sensitive: only the scheme/drive rules are normalized.
        expect(canonicalRecentModelUri('file:///work/model.nuke-cad')).not.toBe(canonicalRecentModelUri('file:///Work/Model.nuke-cad'));
    });

    it('normalizes mixed percent encodings and file hosts', () => {
        expect(canonicalRecentModelUri('file:///work/%41%42.nuke-cad')).toBe('file:///work/AB.nuke-cad');
        expect(canonicalRecentModelUri('file:///work/a%2eb.nuke-cad')).toBe('file:///work/a.b.nuke-cad');
        expect(canonicalRecentModelUri('file:///work/%7euser/Model.nuke-cad')).toBe('file:///work/~user/Model.nuke-cad');
        expect(canonicalRecentModelUri('file:///work/a%2fb.nuke-cad')).toBe('file:///work/a%2Fb.nuke-cad');
        expect(canonicalRecentModelUri('file:///work//nested///Model.nuke-cad')).toBe('file:///work/nested/Model.nuke-cad');
        expect(canonicalRecentModelUri('file:///My%20Model.nuke-cad')).toBe('file:///My%20Model.nuke-cad');
        expect(canonicalRecentModelUri('file://localhost/work/Model.nuke-cad')).toBe('file:///work/Model.nuke-cad');
        expect(canonicalRecentModelUri('FILE:///work/Model.nuke-cad')).toBe('file:///work/Model.nuke-cad');
    });

    it('honors provider case rules without lowercasing paths', () => {
        expect(canonicalRecentModelUri('file:///c:/Work/Model.nuke-cad')).toBe('file:///C:/Work/Model.nuke-cad');
        expect(canonicalRecentModelUri('file:///C:/work/model.nuke-cad')).toBe('file:///C:/work/model.nuke-cad');
        expect(canonicalRecentModelUri('vscode-remote://SSH-Remote+Host/Work/Model.step')).toBe(
            'vscode-remote://ssh-remote+host/Work/Model.step'
        );
        expect(canonicalRecentModelUri('vscode-remote://ssh-remote+host/work/model.step')).toBe(
            'vscode-remote://ssh-remote+host/work/model.step'
        );
    });

    it('rejects unsupported schemes, credentials, queries, fragments, and unsafe values', () => {
        for (const rejected of [
            'http://example.com/Model.nuke-cad',
            'https://example.com/Model.nuke-cad?download=1',
            'untitled:/Model.nuke-cad',
            'jupyter://host/Model.nuke-cad',
            'file://user:pass@localhost/work/Model.nuke-cad',
            'vscode-remote://user@host/work/Model.nuke-cad',
            'file:///work/Model.nuke-cad?x=1',
            'file:///work/Model.nuke-cad#section',
            'file:///work/Model.json',
            'file:///work/Model.txt',
            'file:///work/.step',
            'file:///',
            'file:///work/My Model.nuke-cad',
            'file:///work/\nModel.nuke-cad',
            '',
            42,
            null,
            undefined,
            {}
        ]) {
            expect(canonicalRecentModelUri(rejected), String(rejected)).toBeUndefined();
        }
    });
});

describe('recent model presentation helpers', () => {
    it('reports format, label, decoded file name, and parent path', () => {
        expect(recentModelFormat('file:///work/Model.nuke-cad')).toBe('nuke-cad');
        expect(recentModelFormat('file:///work/Model.STP')).toBe('step');
        expect(recentModelFormat('file:///work/Model.brep')).toBe('brep');
        expect(recentModelFormat('file:///work/analysis.py')).toBe('script');
        expect(recentModelFormat('file:///work/notes.md')).toBeUndefined();
        expect(recentModelFormatLabel('file:///work/Model.nuke-cad')).toBe('Nuke CAD');
        expect(recentModelFormatLabel('file:///work/Model.step')).toBe('STEP');
        expect(recentModelFormatLabel('file:///work/Model.brep')).toBe('BREP');
        expect(recentModelFormatLabel('file:///work/analysis.py')).toBe('Script');
        expect(recentModelFormatLabel('file:///work/Model.txt')).toBeUndefined();
        expect(recentModelFileName('file:///work/My%20Model.nuke-cad')).toBe('My Model.nuke-cad');
        expect(recentModelFileName('file:///work/Model.txt')).toBe('');
        expect(recentModelParentPath('file:///work/My%20Folder/Model.nuke-cad')).toBe('/work/My Folder');
        expect(recentModelParentPath('file:///Model.nuke-cad')).toBe('');
        expect(recentModelParentPath('not a uri')).toBe('');
    });
});

describe('promoteRecentModel / normalizeRecentModels', () => {
    it('bounds the MRU at five entries and keeps newest first', () => {
        let entries: RecentModelEntry[] = [];
        for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
            entries = promoteRecentModel(entries, `file:///work/${name}.nuke-cad`);
        }
        expect(MAX_RECENT_MODELS).toBe(5);
        expect(entries).toHaveLength(MAX_RECENT_MODELS);
        expect(entries.map((entry) => recentModelFileName(entry.uri))).toEqual([
            'f.nuke-cad',
            'e.nuke-cad',
            'd.nuke-cad',
            'c.nuke-cad',
            'b.nuke-cad'
        ]);
    });

    it('deduplicates by canonical identity across encodings and provider rules', () => {
        const existing: RecentModelEntry[] = [
            { uri: 'file:///Work/Model.nuke-cad' },
            { uri: 'file:///work/model.nuke-cad' },
            { uri: 'file:///C:/Data/Part.step' }
        ];
        const promoted = promoteRecentModel(existing, 'file:///c:/Data/Part.step');
        expect(promoted).toEqual([
            { uri: 'file:///C:/Data/Part.step' },
            { uri: 'file:///Work/Model.nuke-cad' },
            { uri: 'file:///work/model.nuke-cad' }
        ]);
        const encoded = promoteRecentModel(promoted, 'file:///Work/%4dodel.nuke-cad');
        expect(encoded).toEqual([
            { uri: 'file:///Work/Model.nuke-cad' },
            { uri: 'file:///C:/Data/Part.step' },
            { uri: 'file:///work/model.nuke-cad' }
        ]);
        const remote = promoteRecentModel(
            [{ uri: 'vscode-remote://host/Work/Model.step' }, { uri: 'vscode-remote://HOST/work/model.step' }],
            'vscode-remote://Host/Work/Model.step'
        );
        expect(remote).toEqual([{ uri: 'vscode-remote://host/Work/Model.step' }, { uri: 'vscode-remote://host/work/model.step' }]);
    });

    it('normalizes mixed entry shapes, drops invalid values, and caps at five', () => {
        expect(
            normalizeRecentModels([
                'file:///work/%41.nuke-cad',
                { uri: 'file:///work/A.nuke-cad' },
                { uri: 'https://example.com/b.nuke-cad' },
                null,
                { uri: 'file:///work/c.step' },
                { uri: 'file:///work/d.brep' },
                { uri: 'file:///work/e.py' },
                { uri: 'file:///work/f.nuke-cad' },
                { uri: 'file:///work/g.nuke-cad' }
            ])
        ).toEqual([
            { uri: 'file:///work/A.nuke-cad' },
            { uri: 'file:///work/c.step' },
            { uri: 'file:///work/d.brep' },
            { uri: 'file:///work/e.py' },
            { uri: 'file:///work/f.nuke-cad' }
        ]);
    });

    it('ignores unsupported promotions and removes by canonical identity', () => {
        const entries = [{ uri: 'file:///work/A.nuke-cad' }, { uri: 'file:///work/B.nuke-cad' }];
        expect(promoteRecentModel(entries, 'https://example.com/C.nuke-cad')).toEqual(entries);
        expect(removeRecentModel(entries, 'file:///work/%41.nuke-cad')).toEqual([{ uri: 'file:///work/B.nuke-cad' }]);
        expect(removeRecentModel(entries, 'not a uri')).toEqual(entries);
    });
});

describe('serializeRecentModels / parseRecentModels', () => {
    it('serializes a versioned canonical snapshot', () => {
        expect(
            serializeRecentModels([
                { uri: 'file:///work/a.nuke-cad' },
                { uri: 'file:///work/%61.nuke-cad' },
                { uri: 'file:///work/b.step' }
            ])
        ).toEqual({
            version: RECENT_MODELS_VERSION,
            entries: [{ uri: 'file:///work/a.nuke-cad' }, { uri: 'file:///work/b.step' }]
        });
    });

    it('parses object and JSON snapshots and rejects malformed or future versions', () => {
        const snapshot = {
            version: 1,
            entries: [
                { uri: 'file:///work/%41.nuke-cad', extra: 'ignored' },
                { uri: 'https://example.com/b.nuke-cad' },
                { uri: 'file:///work/b.step' }
            ]
        };
        expect(parseRecentModels(snapshot)).toEqual([{ uri: 'file:///work/A.nuke-cad' }, { uri: 'file:///work/b.step' }]);
        expect(parseRecentModels(JSON.stringify(snapshot))).toEqual([{ uri: 'file:///work/A.nuke-cad' }, { uri: 'file:///work/b.step' }]);
        expect(parseRecentModels('{not json')).toEqual([]);
        expect(parseRecentModels(null)).toEqual([]);
        expect(parseRecentModels([])).toEqual([]);
        expect(parseRecentModels('file:///work/a.nuke-cad')).toEqual([]);
        expect(parseRecentModels({ version: 2, entries: [{ uri: 'file:///work/a.nuke-cad' }] })).toEqual([]);
        expect(parseRecentModels({ version: '1', entries: [{ uri: 'file:///work/a.nuke-cad' }] })).toEqual([]);
        expect(parseRecentModels({ version: 1, entries: 'file:///work/a.nuke-cad' })).toEqual([]);
        expect(parseRecentModels({ version: 1 })).toEqual([]);
        expect(parseRecentModels(undefined)).toEqual([]);
    });
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

class FakeStorage {
    readonly data = new Map<string, unknown>();
    readonly getCalls: string[] = [];
    readonly setCalls: Array<{ key: string; data: unknown }> = [];
    getImpl?: (key: string) => Promise<unknown>;
    setImpl?: (key: string, data: unknown) => Promise<void>;

    async getData<T>(key: string): Promise<T | undefined> {
        this.getCalls.push(key);
        if (this.getImpl !== undefined) {
            return (await this.getImpl(key)) as T | undefined;
        }
        return this.data.get(key) as T | undefined;
    }

    async setData<T>(key: string, data: T): Promise<void> {
        this.setCalls.push({ key, data });
        if (this.setImpl !== undefined) {
            await this.setImpl(key, data);
        } else {
            this.data.set(key, data);
        }
    }

    asStorageService(): StorageService {
        return this as unknown as StorageService;
    }
}

function createWorkspace(initial: string | undefined): {
    scope: WorkspaceService;
    set(next: string | undefined, notify?: boolean): void;
} {
    let key = initial;
    const listeners = new Set<() => void>();
    const scope = {
        get workspace() {
            return key === undefined ? undefined : { resource: { toString: () => key! } };
        },
        tryGetRoots: () => (key === undefined ? [] : [{ resource: { toString: () => key! } }]),
        onWorkspaceLocationChanged: (listener: () => void) => {
            listeners.add(listener);
            return { dispose: () => listeners.delete(listener) };
        }
    };
    return {
        scope: scope as unknown as WorkspaceService,
        set: (next: string | undefined, notify = true) => {
            key = next;
            if (notify) {
                for (const listener of [...listeners]) {
                    listener();
                }
            }
        }
    };
}

function createService(
    storage: FakeStorage | undefined,
    workspaceKey: string | null = 'file:///workspace-a'
): {
    service: RecentModelsService;
    storage: FakeStorage;
    workspace: ReturnType<typeof createWorkspace>;
} {
    const workspace = createWorkspace(workspaceKey === null ? undefined : workspaceKey);
    const effectiveStorage = storage ?? new FakeStorage();
    const service = new RecentModelsService(effectiveStorage.asStorageService(), workspace.scope);
    return { service, storage: effectiveStorage, workspace };
}

describe('RecentModelsService', () => {
    it('hydrates lazily, notifies listeners, and persists a bounded MRU', async () => {
        const storage = new FakeStorage();
        storage.data.set(RECENT_MODELS_STORAGE_KEY, {
            version: 1,
            entries: [{ uri: 'file:///work/a.nuke-cad' }]
        });
        const { service } = createService(storage);
        const changes = vi.fn();
        service.onChange(changes);

        expect(service.entries).toEqual([]);
        expect(storage.getCalls).toEqual([]);

        await service.hydrate();
        expect(storage.getCalls).toEqual([RECENT_MODELS_STORAGE_KEY]);
        expect(service.entries).toEqual([{ uri: 'file:///work/a.nuke-cad' }]);
        expect(changes).toHaveBeenCalledTimes(1);

        for (const name of ['b', 'c', 'd', 'e', 'f']) {
            await service.record(`file:///work/${name}.nuke-cad`);
        }
        expect(service.entries.map((entry) => recentModelFileName(entry.uri))).toEqual([
            'f.nuke-cad',
            'e.nuke-cad',
            'd.nuke-cad',
            'c.nuke-cad',
            'b.nuke-cad'
        ]);
        expect(storage.data.get(RECENT_MODELS_STORAGE_KEY)).toEqual({
            version: 1,
            entries: service.entries
        });
        expect(storage.setCalls).toHaveLength(5);

        await service.hydrate();
        expect(storage.getCalls).toHaveLength(1);
    });

    it('ignores promotions of unsupported URIs', async () => {
        const storage = new FakeStorage();
        const { service } = createService(storage);
        const changes = vi.fn();
        service.onChange(changes);
        await service.record('https://example.com/model.nuke-cad');
        await service.remove('not a uri');
        expect(service.entries).toEqual([]);
        expect(changes).not.toHaveBeenCalled();
        expect(storage.setCalls).toEqual([]);
    });

    it('replays newer local opens over a late hydration read instead of replacing them', async () => {
        const read = deferred<unknown>();
        const storage = new FakeStorage();
        storage.getImpl = () => read.promise;
        const { service } = createService(storage);

        const hydration = service.hydrate();
        await service.record('file:///work/new.nuke-cad');
        expect(service.entries).toEqual([{ uri: 'file:///work/new.nuke-cad' }]);

        read.resolve({
            version: 1,
            entries: [{ uri: 'file:///work/stored.nuke-cad' }]
        });
        await hydration;

        expect(service.entries).toEqual([{ uri: 'file:///work/new.nuke-cad' }, { uri: 'file:///work/stored.nuke-cad' }]);
        expect(storage.data.get(RECENT_MODELS_STORAGE_KEY)).toEqual({
            version: 1,
            entries: [{ uri: 'file:///work/new.nuke-cad' }, { uri: 'file:///work/stored.nuke-cad' }]
        });
    });

    it('keeps removals made during a slow hydration read', async () => {
        const read = deferred<unknown>();
        const storage = new FakeStorage();
        storage.getImpl = () => read.promise;
        const { service } = createService(storage);

        const hydration = service.hydrate();
        await service.record('file:///work/b.nuke-cad');
        await service.remove('file:///work/b.nuke-cad');
        read.resolve({
            version: 1,
            entries: [{ uri: 'file:///work/a.nuke-cad' }, { uri: 'file:///work/b.nuke-cad' }]
        });
        await hydration;

        expect(service.entries).toEqual([{ uri: 'file:///work/a.nuke-cad' }]);
        expect(storage.data.get(RECENT_MODELS_STORAGE_KEY)).toEqual({
            version: 1,
            entries: [{ uri: 'file:///work/a.nuke-cad' }]
        });
    });

    it('ignores a late hydration read after clear', async () => {
        const read = deferred<unknown>();
        const storage = new FakeStorage();
        storage.getImpl = () => read.promise;
        const { service } = createService(storage);

        const hydration = service.hydrate();
        await service.clear();
        read.resolve({
            version: 1,
            entries: [{ uri: 'file:///work/old.nuke-cad' }]
        });
        await hydration;

        expect(service.entries).toEqual([]);
        expect(storage.data.get(RECENT_MODELS_STORAGE_KEY)).toEqual({ version: 1, entries: [] });
    });

    it('falls back to memory when hydration fails', async () => {
        const storage = new FakeStorage();
        storage.getImpl = async () => {
            throw new Error('read failed');
        };
        const { service } = createService(storage);

        await expect(service.hydrate()).resolves.toBeUndefined();
        expect(service.entries).toEqual([]);
        await expect(service.record('file:///work/a.nuke-cad')).resolves.toBeUndefined();
        expect(service.entries).toEqual([{ uri: 'file:///work/a.nuke-cad' }]);
    });

    it('keeps entries across partial write failures and retries the full snapshot', async () => {
        const storage = new FakeStorage();
        let failures = 1;
        storage.setImpl = async (key, data) => {
            if (failures > 0) {
                failures--;
                throw new Error('quota exceeded');
            }
            storage.data.set(key, data);
        };
        const { service } = createService(storage);

        await expect(service.record('file:///work/a.nuke-cad')).resolves.toBeUndefined();
        expect(service.entries).toEqual([{ uri: 'file:///work/a.nuke-cad' }]);
        expect(storage.data.has(RECENT_MODELS_STORAGE_KEY)).toBe(false);

        await expect(service.record('file:///work/b.nuke-cad')).resolves.toBeUndefined();
        expect(service.entries).toEqual([{ uri: 'file:///work/b.nuke-cad' }, { uri: 'file:///work/a.nuke-cad' }]);
        expect(storage.data.get(RECENT_MODELS_STORAGE_KEY)).toEqual({
            version: 1,
            entries: [{ uri: 'file:///work/b.nuke-cad' }, { uri: 'file:///work/a.nuke-cad' }]
        });
    });

    it('falls back to in-memory state when no workspace is open or storage is absent', async () => {
        const noWorkspaceStorage = new FakeStorage();
        const noWorkspace = createService(noWorkspaceStorage, null);
        await noWorkspace.service.hydrate();
        await noWorkspace.service.record('file:///work/a.nuke-cad');
        await noWorkspace.service.record('file:///work/b.nuke-cad');
        await noWorkspace.service.remove('file:///work/a.nuke-cad');
        expect(noWorkspace.service.entries).toEqual([{ uri: 'file:///work/b.nuke-cad' }]);
        expect(noWorkspaceStorage.getCalls).toEqual([]);
        expect(noWorkspaceStorage.setCalls).toEqual([]);

        const unscopedWorkspace = createWorkspace('file:///workspace-a');
        const noStorage = new RecentModelsService(undefined, unscopedWorkspace.scope);
        await noStorage.hydrate();
        await noStorage.record('file:///work/a.nuke-cad');
        expect(noStorage.entries).toEqual([{ uri: 'file:///work/a.nuke-cad' }]);
    });

    it('serializes clear and reopen writes in order', async () => {
        const storage = new FakeStorage();
        const gate = deferred<void>();
        let writes = 0;
        storage.setImpl = async (key, data) => {
            writes++;
            if (writes === 1) {
                await gate.promise;
            }
            storage.data.set(key, data);
        };
        const { service } = createService(storage);
        await service.hydrate();

        const clearPromise = service.clear();
        const reopenPromise = service.record('file:///work/reopened.nuke-cad');
        expect(service.entries).toEqual([{ uri: 'file:///work/reopened.nuke-cad' }]);
        await Promise.resolve();
        expect(storage.setCalls.map((call) => call.data)).toEqual([{ version: 1, entries: [] }]);

        gate.resolve(undefined);
        await Promise.all([clearPromise, reopenPromise]);
        expect(storage.setCalls.map((call) => call.data)).toEqual([
            { version: 1, entries: [] },
            { version: 1, entries: [{ uri: 'file:///work/reopened.nuke-cad' }] }
        ]);
        expect(storage.data.get(RECENT_MODELS_STORAGE_KEY)).toEqual({
            version: 1,
            entries: [{ uri: 'file:///work/reopened.nuke-cad' }]
        });

        const reopened = createService(storage);
        await reopened.service.hydrate();
        expect(reopened.service.entries).toEqual([{ uri: 'file:///work/reopened.nuke-cad' }]);
    });

    it('clears memory and ignores an old workspace read when the workspace changes', async () => {
        const reads = [deferred<unknown>(), deferred<unknown>()];
        let readIndex = 0;
        const storage = new FakeStorage();
        storage.getImpl = () => reads[readIndex++].promise;
        const { service, workspace } = createService(storage);

        const firstHydration = service.hydrate();
        workspace.set('file:///workspace-b');
        expect(service.entries).toEqual([]);
        const secondHydration = service.hydrate();
        reads[0].resolve({
            version: 1,
            entries: [{ uri: 'file:///workspace-a/model.nuke-cad' }]
        });
        reads[1].resolve({
            version: 1,
            entries: [{ uri: 'file:///workspace-b/model.step' }]
        });
        await Promise.all([firstHydration, secondHydration]);

        expect(service.entries).toEqual([{ uri: 'file:///workspace-b/model.step' }]);
        expect(readIndex).toBe(2);
    });
});
