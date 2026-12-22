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
 * Theia notebook kernel backed by one opaque Python target revision.
 *
 * The kernel only delegates execution to {@link NotebookSessionService}; the
 * backend owns process launch and connection-scoped session ownership.
 *
 * @module nuke-notebook/browser
 */

import { Emitter, Event, URI } from '@theia/core/lib/common';
import type { NotebookKernel, NotebookKernelChangeEvent } from '@theia/notebook/lib/browser/service/notebook-kernel-service';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import { NOTEBOOK_VIEW_TYPE } from '../../common/nuke-notebook-protocol';
import type { NotebookExecutionTarget } from '../notebook-session-service';

/** Narrow execution host contract implemented by {@link NotebookSessionService}. */
export interface NativeNotebookKernelHost {
    executeCellsFromKernel(uri: URI, handles: number[], kernel?: NotebookExecutionTarget): Promise<void>;
    cancelCellsFromKernel(uri: URI, handles: number[], kernel?: NotebookExecutionTarget): Promise<void>;
    failExecutionRequest(uri: URI, handles: number[], error: unknown): Promise<void>;
}

export interface NativeNotebookKernelOptions {
    /** Path/detail shown only when the display name is ambiguous in the picker. */
    readonly detail?: string;
}

const KERNEL_LANGUAGES = ['python', 'py'];
let nextKernelHandle = -1;

function formatKernelDescription(target: PythonTargetRef): string {
    if (!target.pythonVersion) {
        return 'Python';
    }
    return /^python/i.test(target.pythonVersion) ? target.pythonVersion : `Python ${target.pythonVersion}`;
}

/** Stable target-based kernel id including the exact target revision. */
export function nativeNotebookKernelId(target: Pick<PythonTargetRef, 'id' | 'revision'>): string {
    return `nuke-notebook.python.${target.id}.${target.revision}`;
}

export class NativeNotebookKernel implements NotebookKernel {
    readonly id: string;
    readonly viewType = NOTEBOOK_VIEW_TYPE;
    readonly extensionId = 'nuke-notebook';
    readonly localResourceRoot: URI = new URI('file:///nuke-notebook');
    readonly preloadUris: URI[] = [];
    readonly preloadProvides: string[] = [];
    readonly handle: number;
    readonly target: PythonTargetRef;
    readonly targetId: string;
    readonly targetRevision: string;
    label: string;
    description?: string;
    detail?: string;
    supportedLanguages: string[] = [...KERNEL_LANGUAGES];
    implementsInterrupt = true;
    implementsExecutionOrder = true;

    protected readonly changeEmitter = new Emitter<Readonly<NotebookKernelChangeEvent>>();
    readonly onDidChange: Event<Readonly<NotebookKernelChangeEvent>> = this.changeEmitter.event;
    protected disposed = false;

    constructor(
        target: PythonTargetRef,
        protected readonly host: NativeNotebookKernelHost,
        options?: NativeNotebookKernelOptions
    ) {
        this.target = { ...target };
        this.targetId = target.id;
        this.targetRevision = target.revision;
        this.id = nativeNotebookKernelId(target);
        this.handle = nextKernelHandle--;
        this.label = target.displayName || target.id;
        this.description = formatKernelDescription(target);
        if (options?.detail) {
            this.detail = options.detail;
        }
    }

    /** Update picker identity fields and notify the kernel service. */
    updateIdentity(update: { label?: string; description?: string; detail?: string | null }): void {
        const changed: NotebookKernelChangeEvent = {};
        if (update.label !== undefined && update.label !== this.label) {
            this.label = update.label;
            changed.label = true;
        }
        if (update.description !== undefined && update.description !== this.description) {
            this.description = update.description;
            changed.description = true;
        }
        if (update.detail !== undefined) {
            const nextDetail = update.detail === null ? undefined : update.detail;
            if (nextDetail !== this.detail) {
                this.detail = nextDetail;
                changed.detail = true;
            }
        }
        if (Object.keys(changed).length > 0 && !this.disposed) {
            this.changeEmitter.fire(changed);
        }
    }

    async executeNotebookCellsRequest(uri: URI, cellHandles: number[]): Promise<void> {
        if (this.disposed) {
            return;
        }
        try {
            await this.host.executeCellsFromKernel(uri, [...cellHandles], this);
        } catch (error) {
            console.warn('[NukeNotebook] Native kernel execution request failed:', error);
            try {
                await this.host.failExecutionRequest(uri, [...cellHandles], error);
            } catch (cleanupError) {
                console.warn('[NukeNotebook] Failed to complete pending kernel cells:', cleanupError);
            }
        }
    }

    async cancelNotebookCellExecution(uri: URI, cellHandles: number[]): Promise<void> {
        if (this.disposed) {
            return;
        }
        try {
            await this.host.cancelCellsFromKernel(uri, [...cellHandles], this);
        } catch (error) {
            console.warn('[NukeNotebook] Native kernel cancel request failed:', error);
        }
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.changeEmitter.dispose();
    }
}
