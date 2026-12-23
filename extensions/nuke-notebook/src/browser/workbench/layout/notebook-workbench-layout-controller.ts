// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice
//    in the documentation and/or other materials provided with the distribution.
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
 * Per-editor layout controller: reducer ownership, coalesced notifications and
 * bounded local preference persistence. Each notification happens only when
 * the effective state or width changed; no notebook data is persisted.
 *
 * @module nuke-notebook/browser/workbench/layout
 */

import {
    WORKBENCH_LAYOUT_LIMITS,
    createDefaultWorkbenchLayoutState,
    deriveWorkbenchLayout,
    reduceWorkbenchLayout,
    resolvePersistedWorkbenchLayout,
    toPersistedWorkbenchLayout
} from './notebook-workbench-layout-model';
import type {
    DerivedWorkbenchLayout,
    PersistedWorkbenchLayout,
    WorkbenchInspectorTab,
    WorkbenchLayoutAction,
    WorkbenchLayoutState,
    WorkbenchPaneId
} from './notebook-workbench-layout-model';

export interface LayoutStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

function defaultStorage(): LayoutStorage | undefined {
    try {
        if (typeof window !== 'undefined' && window.localStorage) {
            return window.localStorage;
        }
    } catch {
        // Storage can be blocked by privacy settings; layout still works in memory.
    }
    return undefined;
}

export function loadPersistedWorkbenchLayout(storage: LayoutStorage | undefined = defaultStorage()): WorkbenchLayoutState {
    if (!storage) {
        return createDefaultWorkbenchLayoutState();
    }
    try {
        const raw = storage.getItem(WORKBENCH_LAYOUT_LIMITS.persistenceKey);
        if (!raw) {
            return createDefaultWorkbenchLayoutState();
        }
        return resolvePersistedWorkbenchLayout(JSON.parse(raw));
    } catch {
        return createDefaultWorkbenchLayoutState();
    }
}

export function savePersistedWorkbenchLayout(
    state: WorkbenchLayoutState,
    storage: LayoutStorage | undefined = defaultStorage()
): PersistedWorkbenchLayout {
    const persisted = toPersistedWorkbenchLayout(state);
    if (!storage) {
        return persisted;
    }
    try {
        storage.setItem(WORKBENCH_LAYOUT_LIMITS.persistenceKey, JSON.stringify(persisted));
    } catch {
        // Quota/privacy failures never block interaction.
    }
    return persisted;
}

export class WorkbenchLayoutController {
    private state: WorkbenchLayoutState;
    private derived: DerivedWorkbenchLayout;
    private readonly listeners = new Set<() => void>();
    private disposed = false;
    private readonly storage?: LayoutStorage;

    constructor(options: { readonly storage?: LayoutStorage | null; readonly initialState?: WorkbenchLayoutState } = {}) {
        if (options.initialState) {
            this.state = options.initialState;
            this.storage = options.storage === null ? undefined : options.storage;
        } else {
            this.storage = options.storage === null ? undefined : (options.storage ?? defaultStorage());
            this.state = loadPersistedWorkbenchLayout(this.storage);
        }
        this.derived = deriveWorkbenchLayout(this.state);
    }

    getState(): WorkbenchLayoutState {
        return this.state;
    }

    getLayout(): DerivedWorkbenchLayout {
        return this.derived;
    }

    subscribe(listener: () => void): () => void {
        if (this.disposed) {
            return () => undefined;
        }
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    dispatch(action: WorkbenchLayoutAction, options: { readonly persist?: boolean } = {}): DerivedWorkbenchLayout {
        if (this.disposed) {
            return this.derived;
        }
        const next = reduceWorkbenchLayout(this.state, action);
        if (next === this.state) {
            return this.derived;
        }
        this.state = next;
        this.derived = deriveWorkbenchLayout(next);
        if (options.persist !== false) {
            const persistenceAction =
                action.type === 'set-editor-width' ||
                action.type === 'begin-resize' ||
                action.type === 'preview-resize' ||
                action.type === 'commit-resize' ||
                action.type === 'cancel-resize';
            if (!persistenceAction) {
                savePersistedWorkbenchLayout(this.state, this.storage);
            } else if (action.type === 'commit-resize') {
                savePersistedWorkbenchLayout(this.state, this.storage);
            }
        }
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch {
                // A failing view must not break controller notifications.
            }
        }
        return this.derived;
    }

    setEditorWidth(width: number): void {
        this.dispatch({ type: 'set-editor-width', width }, { persist: false });
    }

    togglePane(pane: WorkbenchPaneId): void {
        this.dispatch({ type: 'toggle-pane', pane });
    }

    openPane(pane: WorkbenchPaneId): void {
        this.dispatch({ type: 'open-pane', pane });
    }

    closePane(pane: WorkbenchPaneId): void {
        this.dispatch({ type: 'close-pane', pane });
    }

    openInspectorTab(tab: WorkbenchInspectorTab): void {
        this.dispatch({ type: 'open-inspector-tab', tab });
    }

    setActiveInspectorTab(tab: WorkbenchInspectorTab): void {
        this.dispatch({ type: 'set-active-inspector-tab', tab });
    }

    beginResize(pane: WorkbenchPaneId): void {
        this.dispatch({ type: 'begin-resize', pane }, { persist: false });
    }

    previewResize(pane: WorkbenchPaneId, width: number): void {
        this.dispatch({ type: 'preview-resize', pane, width }, { persist: false });
    }

    commitResize(pane: WorkbenchPaneId): void {
        this.dispatch({ type: 'commit-resize', pane });
    }

    cancelResize(): void {
        this.dispatch({ type: 'cancel-resize' }, { persist: false });
    }

    resetWidth(pane: WorkbenchPaneId): void {
        this.dispatch({ type: 'reset-width', pane });
    }

    notifyNotebookChanged(): void {
        this.dispatch({ type: 'notebook-changed' }, { persist: false });
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.listeners.clear();
    }
}
