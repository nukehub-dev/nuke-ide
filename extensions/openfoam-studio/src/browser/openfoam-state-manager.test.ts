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

import { isCustomProject, newCustomCase } from '../common/openfoam-custom-state';
import { describe, expect, it, vi } from 'vitest';
import type { FileContent, FileStatWithMetadata } from '@theia/filesystem/lib/common/files';
import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import type { PreferenceService } from '@theia/core/lib/common/preferences';
import type { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { URI } from '@theia/core/lib/common/uri';
import { createDefaultOpenFOAMState, OPENFOAM_STATE_SCHEMA_VERSION } from '../common/openfoam-state-schema';
import { cloneOpenFOAMState, normalizeRecentProjects, OpenFOAMStateManager, parseOpenFOAMProjectFile } from './openfoam-state-manager';

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: Symbol('FileService') }));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: Symbol('WorkspaceService') }));

const PROJECT_PATH = '/workspace/cases/guided.nuke-openfoam';
const SECOND_PATH = '/workspace/cases/guided-copy.nuke-openfoam';

class FakeFileService {
    readonly files = new Map<string, string>();

    readonly readFile = vi.fn(async (uri: URI): Promise<FileContent> => {
        const content = this.files.get(uri.path.toString());
        if (content === undefined) {
            throw new Error(`File not found: ${uri.path.toString()}`);
        }
        return { value: { toString: () => content } } as unknown as FileContent;
    });

    readonly writeFile = vi.fn(async (uri: URI, content: { toString(): string }): Promise<FileStatWithMetadata> => {
        this.files.set(uri.path.toString(), content.toString());
        return {} as FileStatWithMetadata;
    });

    readonly resolve = vi.fn(async (uri: URI): Promise<FileStatWithMetadata> => {
        if (!this.files.has(uri.path.toString())) {
            throw new Error(`File not found: ${uri.path.toString()}`);
        }
        return { isFile: true, isDirectory: false } as FileStatWithMetadata;
    });

    asService(): FileService {
        return this as unknown as FileService;
    }
}

class FakePreferences {
    value: unknown = [];

    readonly get = vi.fn((_name: string, defaultValue?: unknown) => this.value ?? defaultValue);

    readonly set = vi.fn(async (_name: string, value: unknown) => {
        this.value = value;
    });

    asService(): PreferenceService {
        return this as unknown as PreferenceService;
    }
}

class FakeWorkspace {
    readonly tryGetRoots = vi.fn(() => [{ resource: new URI('file:///workspace') }]);

    asService(): WorkspaceService {
        return this as unknown as WorkspaceService;
    }
}

function createManager(): {
    manager: OpenFOAMStateManager;
    fileService: FakeFileService;
    preferences: FakePreferences;
} {
    const manager = new OpenFOAMStateManager();
    const fileService = new FakeFileService();
    const preferences = new FakePreferences();
    const workspace = new FakeWorkspace();
    (manager as unknown as { fileService: FileService }).fileService = fileService.asService();
    (manager as unknown as { preferences: PreferenceService }).preferences = preferences.asService();
    (manager as unknown as { workspaceService: WorkspaceService }).workspaceService = workspace.asService();
    return { manager, fileService, preferences };
}

function stateWithMeshLength(length: number) {
    const state = createDefaultOpenFOAMState();
    state.mesh.length = length;
    return state;
}

describe('OpenFOAMStateManager lifecycle', () => {
    it('starts clean without a path and can save, then reopen the same state', async () => {
        const { manager, fileService } = createManager();
        expect(manager.hasProject).toBe(false);

        manager.newProject();
        expect(manager.hasProject).toBe(true);
        expect(manager.projectPath).toBeUndefined();
        expect(manager.dirty).toBe(false);

        manager.setState(stateWithMeshLength(2.25), true);
        expect(manager.dirty).toBe(true);

        const saved = await manager.saveProject(PROJECT_PATH);
        expect(saved.ok).toBe(true);
        expect(manager.projectPath).toBe(PROJECT_PATH);
        expect(manager.dirty).toBe(false);

        const written = fileService.files.get(PROJECT_PATH);
        expect(written).toBeDefined();
        const parsed = JSON.parse(written as string);
        expect(parsed.version).toBe(OPENFOAM_STATE_SCHEMA_VERSION);
        expect(parsed.state.mesh.length).toBe(2.25);

        const reopened = createManager();
        reopened.fileService.files.set(PROJECT_PATH, written as string);
        const result = await reopened.manager.openProject(PROJECT_PATH);
        expect(result.ok).toBe(true);
        if (!result.ok || isCustomProject(result.state)) {
            return;
        }
        expect(result.projectPath).toBe(PROJECT_PATH);
        expect(result.state.mesh.length).toBe(2.25);
        expect(reopened.manager.dirty).toBe(false);
        expect(reopened.manager.hasProject).toBe(true);
    });

    it('round-trips a blank project without template data or build inputs', async () => {
        const { manager, fileService } = createManager();
        manager.startProject(newCustomCase('Flow study'));
        expect((await manager.saveProject(PROJECT_PATH)).ok).toBe(true);
        const result = parseOpenFOAMProjectFile(fileService.files.get(PROJECT_PATH) as string);
        expect(result).toMatchObject({ ok: true, state: { kind: 'custom', metadata: { name: 'Flow study' } } });
        expect(JSON.parse(fileService.files.get(PROJECT_PATH) as string).state).not.toHaveProperty('templateId');
    });

    it('reopens a Gmsh draft with incomplete assignments and a verified mesh revision', async () => {
        const { manager, fileService } = createManager();
        const draft = {
            ...newCustomCase('Flow study'),
            mesh: { kind: 'gmsh' as const, file: 'channel.msh', revision: 'a'.repeat(64) + ':m' },
            patches: [
                { name: 'feed', faces: 2 },
                { name: 'drain', role: 'outlet' as const, faces: 2, signature: 'b'.repeat(64), review: 'changed' as const }
            ]
        };
        manager.startProject(draft);
        expect(await manager.saveProject(PROJECT_PATH)).toMatchObject({ ok: true });

        const reopened = createManager();
        reopened.fileService.files.set(PROJECT_PATH, fileService.files.get(PROJECT_PATH)!);
        const result = await reopened.manager.openProject(PROJECT_PATH);
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        // Reopening refreshes metadata.modified; only the authored fields are stable.
        expect(result.state).toMatchObject({
            ...draft,
            metadata: { ...draft.metadata, created: expect.any(String), modified: expect.any(String) }
        });
    });

    it('saves as a new path without changing the state and records both paths', async () => {
        const { manager } = createManager();
        manager.startProject(stateWithMeshLength(1.75));
        expect(manager.dirty).toBe(true);

        await manager.saveProject(PROJECT_PATH);
        expect(manager.projectPath).toBe(PROJECT_PATH);
        expect(manager.dirty).toBe(false);

        await manager.saveProject(SECOND_PATH);
        expect(manager.projectPath).toBe(SECOND_PATH);
        expect(manager.recentProjects).toEqual([SECOND_PATH, PROJECT_PATH]);
        expect(manager.templateState?.mesh.length).toBe(1.75);
    });

    it('emits dirty transitions only when the flag changes', () => {
        const { manager } = createManager();
        const transitions: boolean[] = [];
        manager.onDirtyChange((dirty) => transitions.push(dirty));

        manager.newProject();
        manager.setState(stateWithMeshLength(2), true);
        manager.markDirty();
        manager.markClean();
        manager.markClean();

        expect(transitions).toEqual([true, false]);
    });

    it('starts an unsaved project and clears the path', () => {
        const { manager } = createManager();
        manager.setState(stateWithMeshLength(2), false);
        manager.setProjectPath(PROJECT_PATH);
        expect(manager.projectPath).toBe(PROJECT_PATH);

        manager.startProject(stateWithMeshLength(3));
        expect(manager.projectPath).toBeUndefined();
        expect(manager.dirty).toBe(true);
        expect(manager.templateState?.mesh.length).toBe(3);
    });

    it('resets to a clean guided project', () => {
        const { manager } = createManager();
        manager.startProject(stateWithMeshLength(4));
        manager.reset();

        expect(manager.dirty).toBe(false);
        expect(manager.projectPath).toBeUndefined();
        expect(manager.templateState?.templateId).toBe('slab-1d-1g');
        expect(manager.templateState?.mesh.length).toBe(1.5);
    });

    it('preserves buildable template metadata through save and reopen', async () => {
        const { manager, fileService } = createManager();
        manager.newProject();
        const state = createDefaultOpenFOAMState('2d-fftf');
        (state.metadata as unknown as { templateParameters: Record<string, unknown> }).templateParameters = {
            power: 2.5e8,
            transient: true,
            processes: 2
        };
        manager.setState(state, true);
        expect((await manager.saveProject(PROJECT_PATH)).ok).toBe(true);

        const reopened = createManager();
        reopened.fileService.files.set(PROJECT_PATH, fileService.files.get(PROJECT_PATH) as string);
        const result = await reopened.manager.openProject(PROJECT_PATH);
        expect(result.ok).toBe(true);
        if (!result.ok || isCustomProject(result.state)) {
            return;
        }
        expect(result.state.templateId).toBe('2d-fftf');
        expect((result.state.metadata as unknown as { templateParameters: Record<string, unknown> }).templateParameters).toEqual({
            power: 2.5e8,
            transient: true,
            processes: 2
        });
    });

    it('returns findings for unreadable and invalid files without replacing the state', async () => {
        const { manager, fileService } = createManager();
        manager.setState(stateWithMeshLength(9), false);

        const missing = await manager.openProject('/workspace/missing.nuke-openfoam');
        expect(missing.ok).toBe(false);
        expect(missing.findings[0]?.code).toBe('openfoam.unreadable-project');
        expect(manager.templateState?.mesh.length).toBe(9);

        fileService.files.set('/workspace/broken.nuke-openfoam', '{ not json');
        const broken = await manager.openProject('/workspace/broken.nuke-openfoam');
        expect(broken.ok).toBe(false);
        expect(broken.findings[0]?.code).toBe('openfoam.invalid-project-json');
        expect(manager.templateState?.mesh.length).toBe(9);

        const invalidState = createDefaultOpenFOAMState();
        (invalidState as unknown as { mesh: unknown }).mesh = undefined;
        fileService.files.set(
            '/workspace/invalid.nuke-openfoam',
            JSON.stringify({ version: OPENFOAM_STATE_SCHEMA_VERSION, state: invalidState })
        );
        const invalid = await manager.openProject('/workspace/invalid.nuke-openfoam');
        expect(invalid.ok).toBe(false);
        expect(invalid.findings.some((finding) => finding.code === 'openfoam.missing-mesh')).toBe(true);
        expect(manager.templateState?.mesh.length).toBe(9);
        expect(manager.projectPath).toBeUndefined();
    });

    it('refuses to save a state without a path or with validation errors', async () => {
        const { manager } = createManager();
        manager.newProject();
        const unsaved = await manager.saveProject();
        expect(unsaved.ok).toBe(false);
        if (unsaved.ok) {
            return;
        }
        expect(unsaved.findings[0]?.code).toBe('openfoam.missing-project-path');

        const invalid = cloneOpenFOAMState(createDefaultOpenFOAMState());
        (invalid as unknown as { mesh: unknown }).mesh = undefined;
        manager.setState(invalid, false);
        const refused = await manager.saveProject(PROJECT_PATH);
        expect(refused.ok).toBe(false);
        if (refused.ok) {
            return;
        }
        expect(refused.findings.some((finding) => finding.code === 'openfoam.missing-mesh')).toBe(true);
    });
});

describe('recent project list', () => {
    it('keeps eight unique paths, newest first', async () => {
        const { manager, preferences } = createManager();
        for (let index = 0; index < 10; index += 1) {
            await manager.addRecentProject(`/workspace/case-${index}.nuke-openfoam`);
        }
        const recent = manager.recentProjects;
        expect(recent).toHaveLength(8);
        expect(recent[0]).toBe('/workspace/case-9.nuke-openfoam');
        expect(recent[7]).toBe('/workspace/case-2.nuke-openfoam');
        expect(preferences.set).toHaveBeenCalled();
    });

    it('moves an existing path to the front and ignores blanks', async () => {
        const { manager } = createManager();
        await manager.addRecentProject('/workspace/a.nuke-openfoam');
        await manager.addRecentProject('/workspace/b.nuke-openfoam');
        await manager.addRecentProject('/workspace/a.nuke-openfoam');
        await manager.addRecentProject('   ');
        expect(manager.recentProjects).toEqual(['/workspace/a.nuke-openfoam', '/workspace/b.nuke-openfoam']);
    });

    it('clears the persisted list', async () => {
        const { manager, preferences } = createManager();
        await manager.addRecentProject('/workspace/a.nuke-openfoam');
        await manager.clearRecentProjects();
        expect(manager.recentProjects).toEqual([]);
        expect(preferences.set).toHaveBeenLastCalledWith('openfoamStudio.recentProjects', [], expect.anything());
    });

    it('drops entries whose project files no longer exist', async () => {
        const { manager, fileService, preferences } = createManager();
        preferences.value = ['/workspace/gone.nuke-openfoam', '/workspace/kept.nuke-openfoam'];
        fileService.files.set('/workspace/kept.nuke-openfoam', '{}');
        await expect(manager.pruneRecentProjects()).resolves.toEqual(['/workspace/kept.nuke-openfoam']);
        expect(preferences.value).toEqual(['/workspace/kept.nuke-openfoam']);
        expect(preferences.set).toHaveBeenLastCalledWith(
            'openfoamStudio.recentProjects',
            ['/workspace/kept.nuke-openfoam'],
            expect.anything()
        );
    });

    it('normalizes malformed stored values', () => {
        expect(normalizeRecentProjects(undefined)).toEqual([]);
        expect(normalizeRecentProjects([' a ', 'a', '', 4, 'b'])).toEqual(['a', 'b']);
    });
});

describe('parseOpenFOAMProjectFile', () => {
    it('accepts the versioned envelope', () => {
        const state = createDefaultOpenFOAMState();
        const parsed = parseOpenFOAMProjectFile(JSON.stringify({ version: OPENFOAM_STATE_SCHEMA_VERSION, state }));
        expect(parsed.ok).toBe(true);
        if (parsed.ok && !isCustomProject(parsed.state)) {
            expect(parsed.findings).toEqual([]);
            expect(parsed.state.templateId).toBe('slab-1d-1g');
        }
    });

    it('rejects an unknown schema version', () => {
        const parsed = parseOpenFOAMProjectFile(JSON.stringify({ version: '9.9.9', state: createDefaultOpenFOAMState() }));
        expect(parsed.ok).toBe(false);
        expect(parsed.findings[0]?.code).toBe('openfoam.unsupported-project-version');
    });

    it('accepts a bare state with a warning', () => {
        const parsed = parseOpenFOAMProjectFile(JSON.stringify(createDefaultOpenFOAMState()));
        expect(parsed.ok).toBe(true);
        if (parsed.ok && !isCustomProject(parsed.state)) {
            expect(parsed.findings[0]?.code).toBe('openfoam.missing-project-envelope');
        }
    });
});
