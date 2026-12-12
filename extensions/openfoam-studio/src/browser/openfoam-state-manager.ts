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

/**
 * OpenFOAM Studio project state manager.
 *
 * Owns the active `.nuke-openfoam` state, its file path, the dirty flag, and
 * the recent-project list. Reads and writes go through the Theia
 * {@link FileService}; there is no project-specific backend RPC. Project files
 * are serialized as `{ version, state }` and every load validates the state
 * before it replaces the active one, so a malformed file becomes a returned
 * finding instead of a crash.
 *
 * @module openfoam-studio/browser
 */

import * as path from 'path';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { injectable, inject } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { PreferenceScope, PreferenceService } from '@theia/core/lib/common/preferences';
import { URI } from '@theia/core/lib/common/uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import {
    createDefaultOpenFOAMState,
    OPENFOAM_PROJECT_SUFFIX,
    OPENFOAM_STATE_SCHEMA_VERSION,
    validateOpenFOAMState
} from '../common/openfoam-state-schema';
import { customProjectFindings, isCustomProject } from '../common/openfoam-custom-state';
import type { OpenFOAMProjectState, OpenFOAMRuntimeProfile } from '../common/openfoam-custom-state';

import type { OpenFOAMCaseState, OpenFOAMFinding } from '../common/openfoam-state-schema';
import { OPENFOAM_MAX_RECENT_PROJECTS } from './openfoam-studio-preferences';

/** Serialized `.nuke-openfoam` document. */
export interface OpenFOAMProjectFile {
    /** State schema version that produced the document. */
    version: string;
    /** Complete project state. */
    state: OpenFOAMProjectState;
}

function validateProject(state: OpenFOAMProjectState): OpenFOAMFinding[] {
    return isCustomProject(state) ? customProjectFindings(state) : validateOpenFOAMState(state);
}

/** Result of reading a project file. */
export type OpenFOAMProjectOpenResult =
    | { ok: true; projectPath: string; state: OpenFOAMProjectState; findings: OpenFOAMFinding[] }
    | { ok: false; error: string; findings: OpenFOAMFinding[] };

/** Result of writing a project file. */
export type OpenFOAMProjectSaveResult = { ok: true; projectPath: string } | { ok: false; error: string; findings: OpenFOAMFinding[] };

/** Deep-clone a project state so callers never share mutable arrays. */
export function cloneOpenFOAMState<T extends OpenFOAMProjectState>(state: T): T {
    return JSON.parse(JSON.stringify(state)) as T;
}

/** Normalize and cap a stored recent-project list. */
export function normalizeRecentProjects(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const seen = new Set<string>();
    const recent: string[] = [];
    for (const entry of value) {
        if (typeof entry !== 'string') {
            continue;
        }
        const trimmed = entry.trim();
        if (trimmed.length === 0 || seen.has(trimmed)) {
            continue;
        }
        seen.add(trimmed);
        recent.push(trimmed);
        if (recent.length === OPENFOAM_MAX_RECENT_PROJECTS) {
            break;
        }
    }
    return recent;
}

/**
 * Parse one project document.
 *
 * Accepts the `{ version, state }` envelope and a bare state object for
 * compatibility with hand-written files. The version must match the shipped
 * schema; an unknown version returns an error finding instead of guessing.
 */
export function parseOpenFOAMProjectFile(
    text: string
): { ok: true; state: OpenFOAMProjectState; findings: OpenFOAMFinding[] } | { ok: false; error: string; findings: OpenFOAMFinding[] } {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
            ok: false,
            error: `The project file is not valid JSON: ${message}`,
            findings: [
                {
                    severity: 'error',
                    code: 'openfoam.invalid-project-json',
                    message: `The project file is not valid JSON: ${message}`
                }
            ]
        };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return {
            ok: false,
            error: 'The project file does not contain an OpenFOAM Studio project.',
            findings: [
                {
                    severity: 'error',
                    code: 'openfoam.invalid-project-file',
                    message: 'The project file does not contain an OpenFOAM Studio project.'
                }
            ]
        };
    }
    const record = parsed as Record<string, unknown>;
    const findings: OpenFOAMFinding[] = [];
    let state: unknown;
    if (typeof record.state === 'object' && record.state !== null) {
        state = record.state;
        const version = typeof record.version === 'string' ? record.version.trim() : '';
        if (version.length === 0) {
            findings.push({
                severity: 'warning',
                code: 'openfoam.missing-project-version',
                message: 'The project file has no schema version; it was read with the current schema.'
            });
        } else if (version !== OPENFOAM_STATE_SCHEMA_VERSION) {
            const message = `Unsupported project schema version '${version}'. This build reads ${OPENFOAM_STATE_SCHEMA_VERSION}.`;
            return {
                ok: false,
                error: message,
                findings: [
                    ...findings,
                    {
                        severity: 'error',
                        code: 'openfoam.unsupported-project-version',
                        message,
                        suggestion: 'Open the project with the IDE build that wrote it.'
                    }
                ]
            };
        }
    } else if (typeof record.metadata === 'object' && record.metadata !== null) {
        state = record;
        findings.push({
            severity: 'warning',
            code: 'openfoam.missing-project-envelope',
            message: 'The project file is a bare state without a version envelope; it was read with the current schema.'
        });
    } else {
        const message = 'The project file does not contain an OpenFOAM Studio state.';
        return {
            ok: false,
            error: message,
            findings: [{ severity: 'error', code: 'openfoam.invalid-project-file', message }]
        };
    }
    const validation = validateProject(state as OpenFOAMProjectState);
    if (validation.length > 0) {
        return {
            ok: false,
            error: validation[0]?.message ?? 'The project state is invalid.',
            findings: [...findings, ...validation]
        };
    }
    return { ok: true, state: state as OpenFOAMProjectState, findings };
}

/** Project state manager shared by the dashboard, commands, and open handler. */
@injectable()
export class OpenFOAMStateManager {
    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(PreferenceService)
    protected readonly preferences: PreferenceService;

    @inject(StorageService)
    protected readonly storage: StorageService;

    /** Tool executable paths are settings local to the IDE, keyed by the saved project path. */
    async getProjectRuntime(projectPath = this.projectPath): Promise<OpenFOAMRuntimeProfile | undefined> {
        return projectPath && this.storage
            ? this.storage.getData<OpenFOAMRuntimeProfile>('openfoam-studio.runtime:' + projectPath)
            : undefined;
    }

    async setProjectRuntime(projectPath: string, runtime: OpenFOAMRuntimeProfile): Promise<void> {
        await this.storage.setData('openfoam-studio.runtime:' + projectPath, runtime);
    }

    /** Internal mutable state — use {@link getState} for a defensive copy. */
    protected currentState: OpenFOAMProjectState = createDefaultOpenFOAMState();

    /** Absolute path of the active project file, if it has been saved. */
    protected currentProjectPath?: string;

    /** Unsaved-change flag. */
    protected currentDirty = false;

    /** Whether the dashboard has an active project (including an unsaved one). */
    protected projectActive = false;

    private readonly onStateChangeEmitter = new Emitter<OpenFOAMProjectState>();
    /** Fires after the active state is replaced or edited through {@link setState}. */
    readonly onStateChange: Event<OpenFOAMProjectState> = this.onStateChangeEmitter.event;

    private readonly onProjectPathChangeEmitter = new Emitter<string | undefined>();
    /** Fires when the project path changes (open, save as, new project). */
    readonly onProjectPathChange: Event<string | undefined> = this.onProjectPathChangeEmitter.event;

    private readonly onDirtyChangeEmitter = new Emitter<boolean>();
    /** Fires when the dirty flag transitions. */
    readonly onDirtyChange: Event<boolean> = this.onDirtyChangeEmitter.event;

    private readonly onRecentProjectsChangeEmitter = new Emitter<string[]>();
    /** Fires when the persisted recent-project list changes. */
    readonly onRecentProjectsChange: Event<string[]> = this.onRecentProjectsChangeEmitter.event;

    /** Current state as a defensive copy. */
    getState(): OpenFOAMProjectState {
        return cloneOpenFOAMState(this.currentState);
    }

    /** Read-only view of the current state. */
    get state(): OpenFOAMProjectState {
        return this.currentState;
    }

    get templateState(): OpenFOAMCaseState | undefined {
        return isCustomProject(this.currentState) ? undefined : this.currentState;
    }

    /** Whether a project is active, including an unsaved new project. */
    get hasProject(): boolean {
        return this.projectActive;
    }

    /** Absolute path of the active project file, or `undefined` when unsaved. */
    get projectPath(): string | undefined {
        return this.currentProjectPath;
    }

    /** Whether the active state has unsaved changes. */
    get dirty(): boolean {
        return this.currentDirty;
    }

    /** Persisted recent project paths, newest first. */
    get recentProjects(): string[] {
        return normalizeRecentProjects(this.preferences.get<string[]>('openfoamStudio.recentProjects', []));
    }

    /**
     * Replace the active state.
     *
     * The state is deep-copied and its modification timestamp is refreshed.
     * The project path is preserved; opening or saving manages it explicitly.
     */
    setState(state: OpenFOAMProjectState, markDirty = true): void {
        this.currentState = cloneOpenFOAMState(state);
        this.currentState.metadata.modified = new Date().toISOString();
        this.projectActive = true;
        if (markDirty) {
            this.markDirty();
        }
        this.onStateChangeEmitter.fire(this.getState());
    }

    /** Start an unsaved project from a prepared state. */
    startProject(state: OpenFOAMProjectState): void {
        this.currentState = cloneOpenFOAMState(state);
        this.currentState.metadata.modified = new Date().toISOString();
        this.projectActive = true;
        this.currentProjectPath = undefined;
        this.setDirty(true);
        this.onProjectPathChangeEmitter.fire(undefined);
        this.onStateChangeEmitter.fire(this.getState());
    }

    /** Reset to the guided default state as a clean, unsaved project. */
    reset(): void {
        this.currentState = createDefaultOpenFOAMState();
        this.projectActive = true;
        this.currentProjectPath = undefined;
        this.setDirty(false);
        this.onProjectPathChangeEmitter.fire(undefined);
        this.onStateChangeEmitter.fire(this.getState());
    }

    /** Create the guided default project without a file path. */
    newProject(): OpenFOAMProjectState {
        this.reset();
        return this.getState();
    }
    /** Return to the empty landing state without an active project. */
    deactivateProject(): void {
        this.currentState = createDefaultOpenFOAMState();
        this.projectActive = false;
        this.currentProjectPath = undefined;
        this.setDirty(false);
        this.onProjectPathChangeEmitter.fire(undefined);
        this.onStateChangeEmitter.fire(this.getState());
    }

    /** Mark the active state as having unsaved changes. */
    markDirty(): void {
        this.setDirty(true);
    }

    /** Clear the unsaved-change flag. */
    markClean(): void {
        this.setDirty(false);
    }

    /** Set the active project path and mark the project active. */
    setProjectPath(projectPath: string): void {
        this.projectActive = true;
        this.currentProjectPath = projectPath;
        this.onProjectPathChangeEmitter.fire(projectPath);
    }

    /**
     * Read, validate, and adopt a `.nuke-openfoam` project.
     *
     * The current project is left untouched when the file cannot be read,
     * parsed, or validated.
     */
    async openProject(projectUri: string | URI): Promise<OpenFOAMProjectOpenResult> {
        const projectPath = this.resolveProjectPath(projectUri);
        let content: string;
        try {
            const file = await this.fileService.readFile(new URI(projectPath));
            content = file.value.toString();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                ok: false,
                error: `Could not read ${path.basename(projectPath)}: ${message}`,
                findings: [
                    {
                        severity: 'error',
                        code: 'openfoam.unreadable-project',
                        message: `Could not read ${projectPath}: ${message}`,
                        path: projectPath
                    }
                ]
            };
        }
        const parsed = parseOpenFOAMProjectFile(content);
        if (!parsed.ok) {
            return parsed;
        }
        this.currentState = cloneOpenFOAMState(parsed.state);
        this.projectActive = true;
        this.currentProjectPath = projectPath;
        this.setDirty(false);
        this.onStateChangeEmitter.fire(this.getState());
        this.onProjectPathChangeEmitter.fire(projectPath);
        await this.addRecentProject(projectPath);
        return { ok: true, projectPath, state: this.getState(), findings: parsed.findings };
    }

    /**
     * Save the active state.
     *
     * Without an argument the current project path is used; a new project has
     * no path and must pass one (Save As). Validation runs before the write so
     * an invalid state is never persisted.
     * A same-path save can preserve the active Results selection.
     */
    async saveProject(projectUri?: string | URI, options?: { preserveContext?: boolean }): Promise<OpenFOAMProjectSaveResult> {
        const target = projectUri === undefined ? this.currentProjectPath : this.resolveProjectPath(projectUri);
        if (target === undefined || target.trim().length === 0) {
            return {
                ok: false,
                error: 'Choose a project file before saving; this project has no path yet.',
                findings: [
                    {
                        severity: 'error',
                        code: 'openfoam.missing-project-path',
                        message: 'Choose a project file before saving.'
                    }
                ]
            };
        }
        const findings = validateProject(this.currentState);
        if (findings.length > 0) {
            return { ok: false, error: findings[0]?.message ?? 'The project state is invalid.', findings };
        }
        const projectFile: OpenFOAMProjectFile = {
            version: OPENFOAM_STATE_SCHEMA_VERSION,
            state: this.getState()
        };
        try {
            await this.fileService.writeFile(new URI(target), BinaryBuffer.fromString(JSON.stringify(projectFile, undefined, 2) + '\n'));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                ok: false,
                error: `Could not write ${path.basename(target)}: ${message}`,
                findings: [
                    {
                        severity: 'error',
                        code: 'openfoam.unwritable-project',
                        message: `Could not write ${target}: ${message}`,
                        path: target
                    }
                ]
            };
        }
        const pathChanged = this.currentProjectPath !== target;
        this.projectActive = true;
        this.currentProjectPath = target;
        this.setDirty(false);
        if (pathChanged || !options?.preserveContext) {
            this.onProjectPathChangeEmitter.fire(target);
        }
        await this.addRecentProject(target);
        return { ok: true, projectPath: target };
    }

    /** Record a project path in the persisted recent list. */
    async addRecentProject(projectPath: string): Promise<void> {
        const next = normalizeRecentProjects([projectPath, ...this.recentProjects]);
        await this.preferences.set('openfoamStudio.recentProjects', next, PreferenceScope.User);
        this.onRecentProjectsChangeEmitter.fire(next);
    }

    /** Drop recent entries whose project files no longer exist. */
    async pruneRecentProjects(): Promise<string[]> {
        const recent = this.recentProjects;
        const existing: string[] = [];
        for (const candidate of recent) {
            try {
                const stat = await this.fileService.resolve(new URI(candidate));
                if (stat.isFile) {
                    existing.push(candidate);
                }
            } catch {
                // A removed or moved project must not stay in the history menu.
            }
        }
        if (existing.length !== recent.length) {
            await this.preferences.set('openfoamStudio.recentProjects', existing, PreferenceScope.User);
            this.onRecentProjectsChangeEmitter.fire(existing);
        }
        return existing;
    }

    /** Clear the persisted recent-project list. */
    async clearRecentProjects(): Promise<void> {
        await this.preferences.set('openfoamStudio.recentProjects', [], PreferenceScope.User);
        this.onRecentProjectsChangeEmitter.fire([]);
    }

    /** Resolve an absolute path or a workspace-relative one. */
    protected resolveProjectPath(projectUri: string | URI): string {
        const raw = (typeof projectUri === 'string' ? projectUri : projectUri.path.toString()).trim();
        if (path.isAbsolute(raw)) {
            return raw;
        }
        const roots = this.workspaceService.tryGetRoots();
        const root = roots.length > 0 ? roots[0].resource.path.toString() : undefined;
        return root === undefined ? raw : path.resolve(root, raw);
    }

    /** Toggle the dirty flag and emit only on a transition. */
    protected setDirty(dirty: boolean): void {
        if (this.currentDirty === dirty) {
            return;
        }
        this.currentDirty = dirty;
        this.onDirtyChangeEmitter.fire(dirty);
    }
}

/** True when a path is an OpenFOAM Studio project file. */
export function isOpenFOAMProjectPath(value: string): boolean {
    return value.trim().toLowerCase().endsWith(OPENFOAM_PROJECT_SUFFIX);
}
