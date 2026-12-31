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
 * Pure notebook model-instance identity, document/cell references and source
 * revision tracking.
 *
 * Durable references never address cells by array index: cells are addressed
 * by their live handle (plus the document cell id when present) and a source
 * version. A fresh model instance for the same URI always receives a fresh
 * model id, so results from a closed model can never leak into a reopened one.
 *
 * @module nuke-notebook/browser
 */

import { NotebookCellsChangeType } from '@theia/notebook/lib/common';
import type { CellRef, DocumentRef } from '../common/nuke-notebook-protocol';

/** Minimal URI shape needed for document identity. */
export interface NotebookUriLike {
    toString(): string;
}

/** Minimal cell shape needed for identity and source-version tracking. */
export interface NotebookCellIdentityLike {
    readonly handle: number;
    readonly source?: string;
    readonly text?: string;
    readonly metadata?: Record<string, unknown>;
    readonly id?: unknown;
}

/** Minimal notebook model shape needed for identity and source-version tracking. */
export interface NotebookModelIdentityLike {
    readonly uri: NotebookUriLike;
    readonly cells: ReadonlyArray<NotebookCellIdentityLike>;
}

/** Minimal raw change event shape from `NotebookModel.onDidChangeContent`. */
export interface NotebookContentChangeLike {
    readonly kind: number;
    readonly index?: number;
}

interface CellIdentityState {
    version: number;
    source: string;
}

interface ModelIdentityState {
    readonly modelId: string;
    workspaceId?: string;
    uri: string;
    revision: number;
    readonly cells: Map<number, CellIdentityState>;
    synced: boolean;
}

export type CellStaleReason = 'removed' | 'edited';

export type SourceVersionSnapshotFailureReason = 'invalid-handle' | 'duplicate-handle' | 'missing-handle' | 'disposed-handle';

/** Detached, immutable source-version view captured from one model synchronization. */
export interface SourceVersionSnapshot {
    readonly documentRevision: number;
    getCellSourceVersion(handle: number): number | undefined;
}

export type SourceVersionSnapshotResult =
    | ({ readonly ok: true } & SourceVersionSnapshot)
    | { readonly ok: false; readonly reason: SourceVersionSnapshotFailureReason; readonly handle?: number };

let nextModelId = 0;

const modelStates = new WeakMap<object, ModelIdentityState>();

/** Return the stable id for one live model instance, creating a fresh id on first use. */
export function getModelId(model: object): string {
    const existing = modelStates.get(model);
    if (existing) {
        return existing.modelId;
    }
    const state = createState(model);
    modelStates.set(model, state);
    return state.modelId;
}

/** Build a document reference without addressing cells by array index. */
export function createDocumentRef(workspaceId: string, model: NotebookModelIdentityLike): DocumentRef {
    return composeDocumentRef(workspaceId, model);
}

/** Build a cell reference from a live cell and an explicit source version. */
export function createCellRef(cell: NotebookCellIdentityLike, sourceVersion: number): CellRef {
    const cellId = extractCellId(cell);
    return cellId !== undefined ? { cellId, handle: cell.handle, sourceVersion } : { handle: cell.handle, sourceVersion };
}

/** Extract the document cell id from the cell or its metadata when present. */
export function extractCellId(cell: NotebookCellIdentityLike): string | undefined {
    const direct = cell.id;
    if (typeof direct === 'string' && direct.trim().length > 0) {
        return direct.trim();
    }
    const metadata = cell.metadata;
    if (!metadata || typeof metadata !== 'object') {
        return undefined;
    }
    for (const key of ['id', 'cellId', 'cell_id']) {
        const value = metadata[key];
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim();
        }
    }
    return undefined;
}

/** Read the current source text of a cell. */
export function readCellSource(cell: NotebookCellIdentityLike): string {
    if (typeof cell.source === 'string') {
        return cell.source;
    }
    if (typeof cell.text === 'string') {
        return cell.text;
    }
    return '';
}

function createState(model: object): ModelIdentityState {
    const candidate = model as Partial<NotebookModelIdentityLike>;
    return {
        modelId: `notebook-model-${++nextModelId}`,
        uri: candidate.uri ? candidate.uri.toString() : '',
        revision: 1,
        cells: new Map(),
        synced: false
    };
}

function getState(model: NotebookModelIdentityLike): ModelIdentityState {
    let state = modelStates.get(model);
    if (!state) {
        state = createState(model);
        modelStates.set(model, state);
    }
    return state;
}

function composeDocumentRef(workspaceId: string, model: NotebookModelIdentityLike): DocumentRef {
    const state = getState(model);
    const uri = model.uri.toString();
    if (state.workspaceId === undefined) {
        state.workspaceId = workspaceId;
    } else if (state.workspaceId !== workspaceId) {
        state.workspaceId = workspaceId;
        state.revision += 1;
    }
    if (state.uri !== uri) {
        state.uri = uri;
        state.revision += 1;
    }
    return { workspaceId: state.workspaceId, uri: state.uri, modelId: state.modelId, revision: state.revision };
}

/**
 * Tracks per-model source versions and document revisions.
 *
 * The tracker is pure with respect to Theia services: callers feed model
 * objects and content events, and the tracker answers identity and freshness
 * questions. All state is held in a WeakMap keyed by model instance.
 */
export class NotebookDocumentIdentityTracker {
    /** Return (and lazily create) the document reference for a model instance. */
    getDocumentRef(workspaceId: string, model: NotebookModelIdentityLike): DocumentRef {
        return composeDocumentRef(workspaceId, model);
    }

    /** Current document revision for a model instance. */
    getDocumentRevision(model: NotebookModelIdentityLike): number {
        return getState(model).revision;
    }

    /**
     * Reconcile tracked sources with the current model cells. Any changed,
     * added or removed source increments the affected cell version once and
     * advances the document revision once per sync.
     */
    syncModelSources(model: NotebookModelIdentityLike): void {
        const state = getState(model);
        const seen = new Set<number>();
        let changed = false;
        for (const cell of model.cells) {
            const handle = cell.handle;
            seen.add(handle);
            const source = readCellSource(cell);
            const existing = state.cells.get(handle);
            if (!existing) {
                state.cells.set(handle, { version: 1, source });
                if (state.synced) {
                    changed = true;
                }
                continue;
            }
            if (existing.source !== source) {
                existing.version += 1;
                existing.source = source;
                changed = true;
            }
        }
        for (const handle of Array.from(state.cells.keys())) {
            if (!seen.has(handle)) {
                state.cells.delete(handle);
                changed = true;
            }
        }
        if (changed && state.synced) {
            state.revision += 1;
        }
        state.synced = true;
    }

    /**
     * Capture the current monotonic document revision and a detached source
     * version for each requested handle using one model synchronization.
     *
     * Missing, duplicate, invalid or removed/disposed handles fail closed with
     * a controlled integrity result. The returned snapshot owns its copied
     * version lookup and never exposes or share the tracker's mutable state;
     * callers must capture a fresh snapshot for every read across awaits.
     */
    captureSourceVersions(model: NotebookModelIdentityLike, handles: readonly number[]): SourceVersionSnapshotResult {
        const state = getState(model);
        const previouslyTracked = new Set<number>();
        for (const handle of handles) {
            if (isValidCellHandle(handle) && state.cells.has(handle)) {
                previouslyTracked.add(handle);
            }
        }
        this.syncModelSources(model);
        const requested = new Set<number>();
        for (const handle of handles) {
            if (!isValidCellHandle(handle)) {
                return Object.freeze({ ok: false, reason: 'invalid-handle' as const, handle });
            }
            if (requested.has(handle)) {
                return Object.freeze({ ok: false, reason: 'duplicate-handle' as const, handle });
            }
            requested.add(handle);
        }
        const liveCounts = new Map<number, number>();
        for (const cell of model.cells) {
            const handle = cell.handle;
            if (!requested.has(handle)) {
                continue;
            }
            liveCounts.set(handle, (liveCounts.get(handle) ?? 0) + 1);
        }
        const versions = new Map<number, number>();
        for (const handle of requested) {
            const liveCount = liveCounts.get(handle) ?? 0;
            if (liveCount > 1) {
                return Object.freeze({ ok: false, reason: 'duplicate-handle' as const, handle });
            }
            const entry = state.cells.get(handle);
            if (liveCount !== 1 || !entry) {
                return Object.freeze({
                    ok: false,
                    reason: (previouslyTracked.has(handle) ? 'disposed-handle' : 'missing-handle') as SourceVersionSnapshotFailureReason,
                    handle
                });
            }
            versions.set(handle, entry.version);
        }
        const revision = state.revision;
        return Object.freeze({
            ok: true as const,
            documentRevision: revision,
            getCellSourceVersion(handle: number): number | undefined {
                if (!isValidCellHandle(handle)) {
                    return undefined;
                }
                return versions.get(handle);
            }
        });
    }

    /**
     * Apply raw `NotebookModel.onDidChangeContent` events. Output/metadata
     * events never bump source versions; content, language and structural
     * changes do. Source edits are also reconciled from current cell text so
     * missed events still invalidate running cell references.
     */
    applyModelContentEvents(model: NotebookModelIdentityLike, events: readonly NotebookContentChangeLike[]): void {
        const state = getState(model);
        // Seed initial cell versions before applying events so an event on a
        // freshly tracked model does not double-bump a cell.
        if (!state.synced) {
            this.syncModelSources(model);
        }
        for (const event of events) {
            if (event.kind === NotebookCellsChangeType.ChangeCellContent || event.kind === NotebookCellsChangeType.ChangeCellLanguage) {
                const cell = resolveCellByIndex(model, event.index);
                if (cell) {
                    this.bumpCell(state, cell.handle, readCellSource(cell));
                    continue;
                }
            }
            if (
                event.kind === NotebookCellsChangeType.ModelChange ||
                event.kind === NotebookCellsChangeType.Move ||
                event.kind === NotebookCellsChangeType.ChangeCellContent ||
                event.kind === NotebookCellsChangeType.ChangeCellLanguage
            ) {
                state.revision += 1;
            }
        }
        this.syncModelSources(model);
    }

    /** Record an explicit cell source change even if the model text was not updated first. */
    recordCellContentChange(model: NotebookModelIdentityLike, handle: number, newSource?: string): void {
        const state = getState(model);
        if (!state.synced) {
            this.syncModelSources(model);
        }
        const cell = findCellByHandle(model, handle);
        const source = newSource ?? (cell ? readCellSource(cell) : '');
        this.bumpCell(state, handle, source);
    }

    /** Record a non-cell document change (for example a structural edit). */
    recordDocumentChange(model: NotebookModelIdentityLike): void {
        getState(model).revision += 1;
    }

    /** Current tracked source version for a live cell handle, or 0 when unknown/removed. */
    getCellSourceVersion(model: NotebookModelIdentityLike, handle: number): number {
        this.syncModelSources(model);
        return getState(model).cells.get(handle)?.version ?? 0;
    }

    /** Create a fresh CellRef from the current model state. */
    createCellRefForHandle(model: NotebookModelIdentityLike, handle: number): CellRef | undefined {
        this.syncModelSources(model);
        const cell = findCellByHandle(model, handle);
        if (!cell) {
            return undefined;
        }
        const entry = getState(model).cells.get(handle);
        return createCellRef(cell, entry?.version ?? 1);
    }

    /** True when the cell still exists and its source version and id are unchanged. */
    isCellRefCurrent(model: NotebookModelIdentityLike, ref: CellRef): boolean {
        return this.getCellStaleReason(model, ref) === undefined;
    }

    /** True when the cell was removed or edited after the reference was created. */
    isCellRefStale(model: NotebookModelIdentityLike, ref: CellRef): boolean {
        return !this.isCellRefCurrent(model, ref);
    }

    /** Explain why a cell reference is stale, if it is. */
    getCellStaleReason(model: NotebookModelIdentityLike, ref: CellRef): CellStaleReason | undefined {
        this.syncModelSources(model);
        const cell = findCellByHandle(model, ref.handle);
        if (!cell) {
            return 'removed';
        }
        const entry = getState(model).cells.get(ref.handle);
        if (!entry || entry.version !== ref.sourceVersion) {
            return 'edited';
        }
        if (ref.cellId !== undefined && extractCellId(cell) !== ref.cellId) {
            return 'edited';
        }
        if (entry.source !== readCellSource(cell)) {
            return 'edited';
        }
        return undefined;
    }

    /** Drop all tracked state for a model instance (a new instance still gets a fresh id). */
    forget(model: object): void {
        modelStates.delete(model);
    }

    private bumpCell(state: ModelIdentityState, handle: number, source: string): void {
        const existing = state.cells.get(handle);
        if (existing) {
            existing.version += 1;
            existing.source = source;
        } else {
            state.cells.set(handle, { version: 1, source });
        }
        state.revision += 1;
    }
}

/** Shared tracker used by the standalone helpers. */
export const notebookDocumentIdentity = new NotebookDocumentIdentityTracker();

function isValidCellHandle(handle: number): boolean {
    return Number.isSafeInteger(handle) && handle >= 0;
}

function findCellByHandle(model: NotebookModelIdentityLike, handle: number): NotebookCellIdentityLike | undefined {
    return model.cells.find((cell) => cell.handle === handle);
}

function resolveCellByIndex(model: NotebookModelIdentityLike, index: number | undefined): NotebookCellIdentityLike | undefined {
    if (typeof index !== 'number' || index < 0 || index >= model.cells.length) {
        return undefined;
    }
    return model.cells[index];
}
