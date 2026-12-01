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
 * Bounded FESTIM dashboard UI context.
 *
 * The dashboard owns the active tab; Results owns the selected finding, run
 * state, and validation counts. Keeping those in one small service avoids a
 * React/DI cycle: the context contribution reads a snapshot and never reaches
 * into a widget. File contents, full state objects, and unbounded arrays never
 * enter this service; selection entries are capped and strings are trimmed.
 *
 * @module festim-studio/browser/capabilities
 */

import { injectable } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type {
    NukeContextActiveTab,
    NukeContextRunState,
    NukeContextSelection,
    NukeContextValidationSummary
} from 'nuke-core/lib/common/nuke-capability-protocol';

/** Maximum number of selection entries published by FESTIM. */
export const FESTIM_UI_CONTEXT_MAX_SELECTION = 20;

/** Maximum length of the published domain path. */
export const FESTIM_UI_CONTEXT_MAX_PATH = 512;

/** Maximum length of one selection label. */
export const FESTIM_UI_CONTEXT_MAX_LABEL = 200;

/** Maximum length of one selection kind or metadata key. */
export const FESTIM_UI_CONTEXT_MAX_KEY = 64;

/** Maximum length of one selection metadata value. */
export const FESTIM_UI_CONTEXT_MAX_METADATA_VALUE = 128;

/** Maximum number of metadata entries on one selection. */
export const FESTIM_UI_CONTEXT_MAX_METADATA = 8;

/** Accepted run states. */
const RUN_STATES: readonly NukeContextRunState[] = ['idle', 'running', 'succeeded', 'failed', 'cancelled'];

/** Snapshot published by {@link FestimUiContextService}. */
export interface FestimUiContextSnapshot {
    readonly activeTab?: NukeContextActiveTab;
    readonly activePath?: string;
    readonly selection?: readonly NukeContextSelection[];
    readonly runState?: NukeContextRunState;
    readonly validationSummary?: NukeContextValidationSummary;
}

/** Strip control characters, trim, and bound one value. */
function sanitizeText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const sanitized = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (sanitized.length === 0) {
        return undefined;
    }
    return sanitized.length > maxLength ? sanitized.slice(0, maxLength) : sanitized;
}

/** Keep a finite, non-negative integer count. */
function sanitizeCount(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return undefined;
    }
    return Math.max(0, Math.floor(value));
}

/** Bound one tab descriptor. */
function sanitizeActiveTab(value: NukeContextActiveTab | undefined): NukeContextActiveTab | undefined {
    const id = sanitizeText(value?.id, FESTIM_UI_CONTEXT_MAX_KEY);
    if (id === undefined) {
        return undefined;
    }
    const label = sanitizeText(value?.label, FESTIM_UI_CONTEXT_MAX_LABEL);
    return { id, ...(label !== undefined ? { label } : {}) };
}

/** Bound one selection entry, dropping metadata that is not a scalar. */
function sanitizeSelectionEntry(entry: NukeContextSelection): NukeContextSelection | undefined {
    const kind = sanitizeText(entry.kind, FESTIM_UI_CONTEXT_MAX_KEY);
    const id =
        typeof entry.id === 'number'
            ? Number.isFinite(entry.id)
                ? entry.id
                : undefined
            : sanitizeText(entry.id, FESTIM_UI_CONTEXT_MAX_METADATA_VALUE);
    if (kind === undefined || id === undefined) {
        return undefined;
    }
    const label = sanitizeText(entry.label, FESTIM_UI_CONTEXT_MAX_LABEL);
    const metadata: Record<string, string | number | boolean> = {};
    if (entry.metadata !== undefined) {
        let count = 0;
        for (const [rawKey, rawValue] of Object.entries(entry.metadata)) {
            if (count >= FESTIM_UI_CONTEXT_MAX_METADATA) {
                break;
            }
            const key = sanitizeText(rawKey, FESTIM_UI_CONTEXT_MAX_KEY);
            if (key === undefined) {
                continue;
            }
            if (typeof rawValue === 'string') {
                const text = sanitizeText(rawValue, FESTIM_UI_CONTEXT_MAX_METADATA_VALUE);
                if (text !== undefined) {
                    metadata[key] = text;
                    count += 1;
                }
            } else if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
                metadata[key] = rawValue;
                count += 1;
            } else if (typeof rawValue === 'boolean') {
                metadata[key] = rawValue;
                count += 1;
            }
        }
    }
    return {
        kind,
        id,
        ...(label !== undefined ? { label } : {}),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {})
    };
}

/** Bound the selection list. */
function sanitizeSelection(value: readonly NukeContextSelection[] | undefined): readonly NukeContextSelection[] | undefined {
    if (value === undefined || value.length === 0) {
        return undefined;
    }
    const result: NukeContextSelection[] = [];
    for (const entry of value) {
        if (result.length >= FESTIM_UI_CONTEXT_MAX_SELECTION) {
            break;
        }
        const sanitized = sanitizeSelectionEntry(entry);
        if (sanitized !== undefined) {
            result.push(sanitized);
        }
    }
    return result.length > 0 ? result : undefined;
}

/** Bound the validation summary. */
function sanitizeValidationSummary(value: NukeContextValidationSummary | undefined): NukeContextValidationSummary | undefined {
    if (value === undefined) {
        return undefined;
    }
    const errors = sanitizeCount(value.errors);
    const warnings = sanitizeCount(value.warnings);
    const valid = typeof value.valid === 'boolean' ? value.valid : undefined;
    if (errors === undefined && warnings === undefined && valid === undefined) {
        return undefined;
    }
    return {
        errors: errors ?? 0,
        warnings: warnings ?? 0,
        ...(valid !== undefined ? { valid } : {})
    };
}

/** Drop undefined keys and freeze the snapshot. */
function finalizeSnapshot(snapshot: FestimUiContextSnapshot): FestimUiContextSnapshot {
    const frozen: Record<string, unknown> = {};
    if (snapshot.activeTab !== undefined) {
        frozen.activeTab = Object.freeze({ ...snapshot.activeTab });
    }
    if (snapshot.activePath !== undefined) {
        frozen.activePath = snapshot.activePath;
    }
    if (snapshot.selection !== undefined) {
        frozen.selection = Object.freeze(
            snapshot.selection.map((entry) =>
                Object.freeze({
                    ...entry,
                    ...(entry.metadata !== undefined ? { metadata: Object.freeze({ ...entry.metadata }) } : {})
                })
            )
        );
    }
    if (snapshot.runState !== undefined) {
        frozen.runState = snapshot.runState;
    }
    if (snapshot.validationSummary !== undefined) {
        frozen.validationSummary = Object.freeze({ ...snapshot.validationSummary });
    }
    return Object.freeze(frozen) as FestimUiContextSnapshot;
}

/** Stable comparison key for a bounded snapshot. */
function snapshotKey(snapshot: FestimUiContextSnapshot): string {
    return JSON.stringify(snapshot);
}

/**
 * Singleton store for the bounded FESTIM UI context. Every setter replaces one
 * field, clamps oversized input, and fires `onDidChange` only when the
 * published snapshot actually changed.
 */
@injectable()
export class FestimUiContextService implements Disposable {
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected snapshot: FestimUiContextSnapshot = finalizeSnapshot({});

    /** Fires after a published field changes. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Current immutable snapshot. */
    getSnapshot(): FestimUiContextSnapshot {
        return this.snapshot;
    }

    /** Publish the active dashboard tab, or clear it. */
    setActiveTab(tab: NukeContextActiveTab | undefined): void {
        this.commit({ ...this.snapshot, activeTab: sanitizeActiveTab(tab) });
    }

    /** Publish the stable domain path of the focused item, or clear it. */
    setActivePath(activePath: string | undefined): void {
        this.commit({ ...this.snapshot, activePath: sanitizeText(activePath, FESTIM_UI_CONTEXT_MAX_PATH) });
    }

    /** Publish the bounded selection, or clear it. */
    setSelection(selection: readonly NukeContextSelection[] | undefined): void {
        this.commit({ ...this.snapshot, selection: sanitizeSelection(selection) });
    }

    /** Publish the run lifecycle, or clear it. */
    setRunState(runState: NukeContextRunState | undefined): void {
        this.commit({ ...this.snapshot, runState: RUN_STATES.includes(runState as NukeContextRunState) ? runState : undefined });
    }

    /** Publish validation counts, or clear them. */
    setValidationSummary(validationSummary: NukeContextValidationSummary | undefined): void {
        this.commit({ ...this.snapshot, validationSummary: sanitizeValidationSummary(validationSummary) });
    }

    /** Clear every published field. */
    reset(): void {
        this.commit({});
    }

    dispose(): void {
        this.onDidChangeEmitter.dispose();
    }

    /** Replace the snapshot when its bounded form differs from the current one. */
    protected commit(next: FestimUiContextSnapshot): void {
        const finalized = finalizeSnapshot(next);
        if (snapshotKey(finalized) === snapshotKey(this.snapshot)) {
            return;
        }
        this.snapshot = finalized;
        this.onDidChangeEmitter.fire();
    }
}
