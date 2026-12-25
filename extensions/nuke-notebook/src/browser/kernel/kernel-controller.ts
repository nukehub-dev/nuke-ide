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
 * Registers one {@link NativeNotebookKernel} per live Python target revision
 * and exposes explicit kernel selection for notebook commands.
 *
 * @module nuke-notebook/browser
 */

import { injectable, inject, optional, postConstruct } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection, Emitter, Event } from '@theia/core/lib/common';
import { NotebookKernelService } from '@theia/notebook/lib/browser/service/notebook-kernel-service';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { NukeCoreService } from 'nuke-core/lib/browser/services';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import { createNotebookError } from '../../common/notebook-errors';
import {
    NukeNotebookBackendService,
    type NukeNotebookBackendServiceInterface,
    type NotebookError
} from '../../common/nuke-notebook-protocol';
import { NotebookSessionService } from '../notebook-session-service';
import { NativeNotebookKernel, NativeNotebookKernelHost } from './native-notebook-kernel';
import { classifyReadinessResponse, type NotebookKernelReadinessState } from './notebook-readiness';

interface RegisteredKernel {
    readonly target: PythonTargetRef;
    readonly kernel: NativeNotebookKernel;
    readonly registration: Disposable;
}

function sameTargetIdentity(a: PythonTargetRef, b: PythonTargetRef): boolean {
    return (
        a.id === b.id &&
        a.revision === b.revision &&
        a.displayName === b.displayName &&
        a.displayPath === b.displayPath &&
        a.pythonVersion === b.pythonVersion &&
        a.kind === b.kind
    );
}

function targetDetail(target: PythonTargetRef, duplicateLabels: Map<string, number>): string | undefined {
    if ((duplicateLabels.get(target.displayName) ?? 0) > 1) {
        return target.displayPath;
    }
    return undefined;
}

/**
 * Keeps Theia's kernel registry in sync with Core's target list and performs
 * explicit kernel selection through the session service.
 */
@injectable()
export class NotebookKernelController implements Disposable {
    @inject(NotebookKernelService)
    protected readonly notebookKernelService: NotebookKernelService;

    @inject(NotebookSessionService)
    protected readonly notebookSessionService: NotebookSessionService;

    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    @inject(NukeNotebookBackendService)
    @optional()
    protected readonly backendService?: NukeNotebookBackendServiceInterface;

    protected readonly registrations = new Map<string, RegisteredKernel>();
    protected readonly listenerDisposables = new DisposableCollection();
    protected readonly host: NativeNotebookKernelHost;
    protected refreshTask?: Promise<void>;
    protected readinessTask?: Promise<boolean>;
    protected readinessState: NotebookKernelReadinessState = 'unknown';
    protected readonly readinessChangedEmitter = new Emitter<NotebookKernelReadinessState>();
    readonly onDidChangeReadiness: Event<NotebookKernelReadinessState> = this.readinessChangedEmitter.event;
    protected initialized = false;
    protected disposed = false;
    protected nativeExecutionEnabled = true;

    constructor() {
        this.host = {
            executeCellsFromKernel: (uri, handles, kernel) => this.notebookSessionService.executeCellsFromKernel(uri, handles, kernel),
            cancelCellsFromKernel: (uri, handles, kernel) => this.notebookSessionService.cancelCellsFromKernel(uri, handles, kernel),
            failExecutionRequest: (uri, handles, error) => this.notebookSessionService.failExecutionRequest(uri, handles, error)
        };
    }

    @postConstruct()
    protected init(): void {
        if (this.initialized || this.disposed) {
            return;
        }
        this.initialized = true;
        if (this.nukeCore?.onEnvironmentChanged) {
            this.listenerDisposables.push(this.nukeCore.onEnvironmentChanged(() => this.scheduleRefresh()));
        }
        this.initializeFromRuntime();
    }

    /**
     * Register native kernels only when the active plugin profile allows native
     * notebook execution (`native` or `native-with-python`). Legacy/bridge
     * profiles keep the Microsoft Jupyter plugin as the single visible
     * execution owner and minimal prunes optional native tools. Without an
     * injected backend (unit tests or embedded use) the controller keeps its
     * historical eager behavior. With a backend, registration waits for an
     * explicit positive readiness response and fails closed on pending,
     * rejected or disabled readiness.
     */
    protected initializeFromRuntime(): void {
        if (!this.hasRuntimeReadiness()) {
            this.setReadinessState('enabled');
            this.nativeExecutionEnabled = true;
            this.scheduleRefresh();
            return;
        }
        this.setReadinessState('pending');
        this.nativeExecutionEnabled = false;
        void this.loadRuntimeReadiness().then((enabled) => {
            if (enabled && !this.disposed) {
                this.scheduleRefresh();
            }
        });
    }

    protected hasRuntimeReadiness(): boolean {
        return !!this.backendService && typeof this.backendService.getReadiness === 'function';
    }

    /**
     * Query backend readiness once, coalescing concurrent callers. Only an
     * explicit `ready: true` + `nativeExecution: true` response authorizes
     * registration; malformed, contradictory, disabled or unavailable
     * responses and rejections clear existing kernels and disable native
     * execution until a later explicit probe succeeds.
     */
    protected loadRuntimeReadiness(): Promise<boolean> {
        if (this.readinessTask) {
            return this.readinessTask;
        }
        const task = Promise.resolve()
            .then(() => this.backendService?.getReadiness())
            .then((info) => {
                if (this.disposed) {
                    return false;
                }
                const state = classifyReadinessResponse(info);
                if (state === 'error') {
                    console.warn('[NukeNotebook] Invalid native notebook execution readiness response:', info);
                }
                const enabled = state === 'enabled';
                this.nativeExecutionEnabled = enabled;
                this.setReadinessState(state);
                if (!enabled) {
                    this.unregisterAllKernels();
                }
                return enabled;
            })
            .catch((error) => {
                if (!this.disposed) {
                    console.warn('[NukeNotebook] Unable to verify native notebook execution readiness:', error);
                    this.nativeExecutionEnabled = false;
                    this.setReadinessState('error');
                    this.unregisterAllKernels();
                }
                return false;
            })
            .finally(() => {
                if (this.readinessTask === task) {
                    this.readinessTask = undefined;
                }
            });
        this.readinessTask = task;
        return task;
    }

    /** Whether the active profile enables native notebook execution. */
    isNativeExecutionEnabled(): boolean {
        return this.nativeExecutionEnabled;
    }

    /** Current runtime readiness resolution for Workbench status presentation. */
    getReadinessState(): NotebookKernelReadinessState {
        return this.readinessState;
    }

    protected setReadinessState(state: NotebookKernelReadinessState): void {
        if (this.readinessState === state) {
            return;
        }
        this.readinessState = state;
        if (!this.disposed) {
            this.readinessChangedEmitter.fire(state);
        }
    }

    protected scheduleRefresh(): void {
        if (this.disposed || !this.nativeExecutionEnabled) {
            return;
        }
        void this.refreshKernels().catch((error) => {
            console.warn('[NukeNotebook] Failed to refresh notebook kernels:', error);
        });
    }

    /** Refresh registered kernels from Core's current Python target list. */
    refreshKernels(): Promise<void> {
        if (this.refreshTask) {
            return this.refreshTask;
        }
        const task = this.authorizedRefresh().finally(() => {
            if (this.refreshTask === task) {
                this.refreshTask = undefined;
            }
        });
        this.refreshTask = task;
        return task;
    }

    protected async authorizedRefresh(): Promise<void> {
        if (this.disposed) {
            return;
        }
        if (this.hasRuntimeReadiness() && this.readinessState !== 'enabled') {
            const enabled = await this.loadRuntimeReadiness();
            if (!enabled || this.disposed) {
                return;
            }
        }
        await this.doRefreshKernels();
    }

    protected unregisterAllKernels(): void {
        for (const targetId of Array.from(this.registrations.keys())) {
            this.unregisterKernel(targetId);
        }
    }

    protected async doRefreshKernels(): Promise<void> {
        if (this.disposed || (this.hasRuntimeReadiness() && this.readinessState !== 'enabled')) {
            return;
        }
        let listed;
        try {
            listed = await this.nukeCore.listPythonTargets({ searchWorkspace: true });
        } catch (error) {
            // Keep existing kernels when discovery is temporarily unavailable.
            console.warn('[NukeNotebook] Unable to list Python targets for notebook kernels:', error);
            return;
        }
        if (this.disposed || !this.nativeExecutionEnabled || (this.hasRuntimeReadiness() && this.readinessState !== 'enabled')) {
            return;
        }
        const targets = this.normalizeTargets(listed?.targets ?? []);
        const duplicateLabels = new Map<string, number>();
        for (const target of targets) {
            duplicateLabels.set(target.displayName, (duplicateLabels.get(target.displayName) ?? 0) + 1);
        }
        const desired = new Map<string, PythonTargetRef>();
        for (const target of targets) {
            if (!desired.has(target.id)) {
                desired.set(target.id, target);
            }
        }
        for (const [targetId, registered] of Array.from(this.registrations.entries())) {
            const wanted = desired.get(targetId);
            if (!wanted || !sameTargetIdentity(registered.target, wanted)) {
                this.unregisterKernel(targetId);
            }
        }
        for (const target of desired.values()) {
            const existing = this.registrations.get(target.id);
            const detail = targetDetail(target, duplicateLabels);
            if (existing) {
                if (existing.kernel.detail !== detail) {
                    existing.kernel.updateIdentity({ detail: detail ?? null });
                }
                continue;
            }
            this.registerTargetKernel(target, detail);
        }
    }

    protected normalizeTargets(targets: readonly PythonTargetRef[]): PythonTargetRef[] {
        const result: PythonTargetRef[] = [];
        for (const target of targets) {
            if (
                !target ||
                typeof target.id !== 'string' ||
                target.id.length === 0 ||
                typeof target.revision !== 'string' ||
                target.revision.length === 0 ||
                typeof target.displayName !== 'string'
            ) {
                continue;
            }
            result.push({ ...target });
        }
        return result;
    }

    protected registerTargetKernel(target: PythonTargetRef, detail: string | undefined): void {
        const kernel = new NativeNotebookKernel(target, this.host, { detail });
        let registration: Disposable;
        try {
            registration = this.notebookKernelService.registerKernel(kernel);
        } catch (error) {
            kernel.dispose();
            console.warn('[NukeNotebook] Unable to register notebook kernel:', error);
            return;
        }
        this.registrations.set(target.id, { target: { ...target }, kernel, registration });
    }

    protected unregisterKernel(targetId: string): void {
        const registered = this.registrations.get(targetId);
        if (!registered) {
            return;
        }
        this.registrations.delete(targetId);
        try {
            registered.registration.dispose();
        } finally {
            registered.kernel.dispose();
        }
    }

    /** Registered kernels in target order. */
    getRegisteredKernels(): NativeNotebookKernel[] {
        return Array.from(this.registrations.values(), (entry) => entry.kernel);
    }

    /** Registered kernel for one target id, if currently live. */
    getKernelForTarget(targetId: string): NativeNotebookKernel | undefined {
        return this.registrations.get(targetId)?.kernel;
    }

    /**
     * Resolve the registered native kernel Theia would use for this notebook.
     * Target confirmation for a sole auto-suggested kernel is enforced by the
     * session service's first-execution prompt.
     */
    resolveKernelForExecution(model: NotebookModel): NativeNotebookKernel | undefined {
        const service = this.notebookKernelService as unknown as {
            getSelectedNotebookKernel?: (notebook: NotebookModel) => unknown;
            getSelectedOrSuggestedKernel?: (notebook: NotebookModel) => unknown;
        };
        const candidates = [service.getSelectedNotebookKernel?.(model), service.getSelectedOrSuggestedKernel?.(model)];
        for (const candidate of candidates) {
            const kernel = candidate as NativeNotebookKernel | undefined;
            if (kernel && this.registrations.get(kernel.targetId)?.kernel === kernel) {
                return kernel;
            }
        }
        return undefined;
    }

    /**
     * Explicitly select a native kernel for a notebook. This is the entry
     * point for custom kernel pickers/commands; stock Theia picker selection
     * is observed by the session service's selected-kernel listener.
     */
    async selectKernelForNotebook(
        kernel: NativeNotebookKernel,
        model: NotebookModel,
        options?: { confirmSwitch?: boolean }
    ): Promise<{ ok: boolean; error?: NotebookError }> {
        const registered = this.registrations.get(kernel.targetId);
        if (!registered || registered.kernel !== kernel) {
            return {
                ok: false,
                error: createNotebookError('staleTarget', 'The selected Python environment is no longer available.')
            };
        }
        const result = await this.notebookSessionService.selectTargetForNotebook(model.uri, kernel.target, {
            confirmSwitch: options?.confirmSwitch ?? true
        });
        if (result.ok) {
            this.notebookKernelService.selectKernelForNotebook(kernel, model);
        }
        return result;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.listenerDisposables.dispose();
        this.readinessChangedEmitter.dispose();
        for (const targetId of Array.from(this.registrations.keys())) {
            this.unregisterKernel(targetId);
        }
    }
}
