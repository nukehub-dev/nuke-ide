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

/**
 * RPC-facing notebook backend service.
 *
 * One instance is bound per frontend RPC connection so sessions are owned by
 * that connection. The browser submits only opaque target IDs/revisions; this
 * service resolves the exact target through Core, converts the backend launch
 * record into a supervisor start request, and never returns executable paths or
 * environment details in errors.
 *
 * @module nuke-notebook/node
 */

import { randomUUID } from 'crypto';
import {
    ExecuteBatchRequest,
    ExecuteBatchResult,
    InspectVariablesRequest,
    InspectVariablesResult,
    NukeNotebookBackendServiceInterface,
    NukeNotebookClient,
    NotebookServerEvent,
    NotebookFileCreateRequest,
    NotebookFileCreateResult,
    NotebookFileOverwriteRequest,
    NotebookFileOverwriteResult,
    NotebookFileVersionRequest,
    NotebookFileVersionResult,
    RestartSessionResult,
    SessionActionRequest,
    SessionActionResult,
    StartSessionRequest,
    StartSessionResult,
    NotebookRuntimeInfo
} from '../common/nuke-notebook-protocol';
import type { PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import { isNativeNotebookExecutionProfile, normalizePluginProfile, NukePluginProfile } from 'nuke-core/lib/common/nuke-plugin-profile';
import { createNotebookError, NotebookEventEmitter, NotebookSessionSupervisor } from './notebook-session-supervisor';
import { createNotebookFileExclusive, readNotebookFileVersion, replaceNotebookFileConditional } from './notebook-file-writer';

/** Exact-target lookup implemented by Core's Python target service. */
export interface PythonTargetLookup {
    resolveExactTarget(targetId: string, revision: string): Promise<PythonTargetResolution>;
}

function sanitizeEnvironment(environment: unknown): Record<string, string> {
    const result: Record<string, string> = {};
    if (environment && typeof environment === 'object' && !Array.isArray(environment)) {
        for (const [key, value] of Object.entries(environment)) {
            if (typeof value === 'string') {
                result[key] = value;
            }
        }
    }
    return result;
}

export class NotebookConnectionService implements NukeNotebookBackendServiceInterface {
    readonly ownerId: string;

    protected readonly profile: NukePluginProfile;
    protected readonly nativeExecution: boolean;

    constructor(
        private readonly supervisor: NotebookSessionSupervisor,
        private readonly lookup: PythonTargetLookup,
        private readonly client: NukeNotebookClient,
        ownerId?: string,
        options?: { profile?: string; nativeExecution?: boolean }
    ) {
        this.ownerId = ownerId && ownerId.length > 0 ? ownerId : randomUUID();
        // Resolve the profile once per connection so readiness and execution
        // gating can never disagree. The production module passes the resolved
        // profile explicitly; direct construction derives it from the current
        // environment.
        this.profile = normalizePluginProfile(options?.profile ?? process.env.NUKE_PLUGIN_PROFILE);
        this.nativeExecution = options?.nativeExecution ?? isNativeNotebookExecutionProfile(this.profile);
    }

    async getReadiness(): Promise<NotebookRuntimeInfo> {
        const profile = this.profile;
        const nativeExecution = this.nativeExecution;
        if (this.supervisor.isHelperAvailable()) {
            return {
                ready: nativeExecution,
                message: nativeExecution
                    ? 'Local Python helper available'
                    : `Native notebook execution is off in the "${profile}" plugin profile.`,
                profile,
                nativeExecution
            };
        }
        return {
            ready: false,
            message: 'Local Python helper script is unavailable.',
            profile,
            nativeExecution
        };
    }

    async startSession(request: StartSessionRequest): Promise<StartSessionResult> {
        if (!this.nativeExecution) {
            return {
                ok: false,
                error: createNotebookError(
                    'unsupported',
                    'Native notebook execution is disabled in this plugin profile. Use the compatible Jupyter route or start with NUKE_PLUGIN_PROFILE=native or native-with-python.'
                )
            };
        }
        if (!request || request.workspaceTrusted !== true) {
            return { ok: false, error: createNotebookError('denied', 'Notebook execution requires a trusted workspace.') };
        }
        let resolution: PythonTargetResolution;
        try {
            resolution = await this.lookup.resolveExactTarget(request.targetId, request.targetRevision);
        } catch {
            return { ok: false, error: createNotebookError('unavailableTarget') };
        }
        if (!resolution || typeof resolution !== 'object') {
            return { ok: false, error: createNotebookError('unavailableTarget') };
        }
        if (resolution.error === 'staleTarget') {
            return { ok: false, error: createNotebookError('staleTarget') };
        }
        if (resolution.error === 'unavailableTarget' || !resolution.launch || !resolution.target) {
            return { ok: false, error: createNotebookError('unavailableTarget') };
        }
        if (
            resolution.target.id !== request.targetId ||
            resolution.target.revision !== request.targetRevision ||
            resolution.launch.targetId !== request.targetId ||
            resolution.launch.revision !== request.targetRevision
        ) {
            return { ok: false, error: createNotebookError('staleTarget') };
        }
        const executable = typeof resolution.launch.executable === 'string' ? resolution.launch.executable.trim() : '';
        if (!executable) {
            return { ok: false, error: createNotebookError('unavailableTarget') };
        }
        const emit: NotebookEventEmitter = (event: NotebookServerEvent) => {
            try {
                this.client.onEvent(event);
            } catch {
                // Client notification failures must not affect the helper supervisor.
            }
        };
        try {
            return await this.supervisor.startSession(
                this.ownerId,
                {
                    document: request.document,
                    targetId: request.targetId,
                    targetRevision: request.targetRevision,
                    cwd: request.cwd,
                    workspaceTrusted: request.workspaceTrusted,
                    ...(request.workspaceRoot !== undefined ? { workspaceRoot: request.workspaceRoot } : {}),
                    executable,
                    environment: sanitizeEnvironment(resolution.launch.environment),
                    resolution,
                    target: resolution.target
                },
                emit
            );
        } catch {
            return { ok: false, error: createNotebookError('unavailableTarget') };
        }
    }

    async executeBatch(request: ExecuteBatchRequest): Promise<ExecuteBatchResult> {
        return this.supervisor.executeBatch(this.ownerId, request);
    }

    async inspectVariables(request: InspectVariablesRequest): Promise<InspectVariablesResult> {
        return this.supervisor.inspectVariables(this.ownerId, request);
    }

    async interrupt(request: SessionActionRequest): Promise<SessionActionResult> {
        return this.supervisor.interrupt(this.ownerId, request);
    }

    async restart(request: SessionActionRequest): Promise<RestartSessionResult> {
        return this.supervisor.restart(this.ownerId, request);
    }

    async shutdown(request: SessionActionRequest): Promise<SessionActionResult> {
        return this.supervisor.shutdown(this.ownerId, request);
    }

    async createFileExclusive(request: NotebookFileCreateRequest): Promise<NotebookFileCreateResult> {
        return createNotebookFileExclusive(request);
    }

    async readFileVersion(request: NotebookFileVersionRequest): Promise<NotebookFileVersionResult> {
        return readNotebookFileVersion(request);
    }

    async replaceFileConditional(request: NotebookFileOverwriteRequest): Promise<NotebookFileOverwriteResult> {
        return replaceNotebookFileConditional(request);
    }

    async disposeOwner(): Promise<void> {
        await this.supervisor.disposeOwner(this.ownerId);
    }

    /** RPC connection close hook; disposes every session owned by this connection. */
    async onDidClose(): Promise<void> {
        await this.disposeOwner();
    }
}

export function createNotebookConnectionService(
    supervisor: NotebookSessionSupervisor,
    lookup: PythonTargetLookup,
    client: NukeNotebookClient
): { service: NotebookConnectionService; dispose: () => Promise<void> } {
    const service = new NotebookConnectionService(supervisor, lookup, client);
    return {
        service,
        dispose: () => service.disposeOwner()
    };
}
