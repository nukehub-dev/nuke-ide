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
 * Bounded OpenMC UI context.
 *
 * The dashboard, CSG builder, DAGMC editor, and tally configurator publish the
 * active tab, focused domain path, selected ids, run state, and validation
 * counts here. The context contribution reads one surface snapshot and never
 * reaches into a widget, so switching between OpenMC surfaces cannot leak a
 * selection from another surface and CAD/FESTIM widgets keep their own context.
 * File contents, full state objects, XML, nuclide lists, and statepoint arrays
 * never enter this service; strings are trimmed and every list is capped.
 *
 * @module openmc-studio/browser/capabilities
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type {
    NukeContextActiveDocument,
    NukeContextActiveTab,
    NukeContextRunState,
    NukeContextSelection,
    NukeContextValidationSummary
} from 'nuke-core/lib/common/nuke-capability-protocol';
import type { SimulationStatusEvent, ValidationIssue } from '../../common/openmc-studio-protocol';
import { OpenMCStateManager } from '../openmc-state-manager';

/** DI symbol for the active-widget provider; bound to Theia's ApplicationShell in the frontend module. */
export const OpenMCActiveWidgetProvider = Symbol('OpenMCActiveWidgetProvider');

/** Minimal active-widget surface used by the OpenMC context contribution. */
export interface OpenMCActiveWidgetProvider {
    readonly activeWidget?: { id: string };
    readonly onDidChangeActiveWidget: Event<unknown>;
}

/** OpenMC surfaces that publish bounded UI context. */
export type OpenMCUiSurface = 'dashboard' | 'csg-builder' | 'dagmc-editor' | 'tally-configurator' | 'comparison';

/** Widget id to surface key. Keep in sync with each widget's `static readonly ID`. */
export const OPENMC_UI_SURFACE_BY_WIDGET_ID: Readonly<Record<string, OpenMCUiSurface>> = Object.freeze({
    'openmc-simulation-dashboard': 'dashboard',
    'openmc-csg-builder': 'csg-builder',
    'openmc-dagmc-editor': 'dagmc-editor',
    'openmc-tally-configurator': 'tally-configurator',
    'openmc-simulation-comparison': 'comparison'
});

/** Document kind published for a loaded OpenMC project. */
export const OPENMC_CONTEXT_DOCUMENT_KIND = 'nuke-openmc';

/** Maximum number of selection entries published by OpenMC. */
export const OPENMC_UI_CONTEXT_MAX_SELECTION = 20;

/** Maximum length of the published domain path. */
export const OPENMC_UI_CONTEXT_MAX_PATH = 512;

/** Maximum length of one selection or tab label. */
export const OPENMC_UI_CONTEXT_MAX_LABEL = 200;

/** Maximum length of one selection kind, tab id, or metadata key. */
export const OPENMC_UI_CONTEXT_MAX_KEY = 64;

/** Maximum length of one selection metadata value. */
export const OPENMC_UI_CONTEXT_MAX_METADATA_VALUE = 128;

/** Maximum number of metadata entries on one selection. */
export const OPENMC_UI_CONTEXT_MAX_METADATA = 8;

/** Accepted run states. */
const RUN_STATES: readonly NukeContextRunState[] = ['idle', 'running', 'succeeded', 'failed', 'cancelled'];

/** Per-surface bounded fields; `activeDocument` follows the loaded project. */
export interface OpenMCUiContextSnapshot {
    readonly activeDocument?: NukeContextActiveDocument;
    readonly activeTab?: NukeContextActiveTab;
    readonly activePath?: string;
    readonly selection?: readonly NukeContextSelection[];
    readonly runState?: NukeContextRunState;
    readonly validationSummary?: NukeContextValidationSummary;
}

/** Fields owned by one surface. */
interface OpenMCUiSurfaceSnapshot {
    readonly activeTab?: NukeContextActiveTab;
    readonly activePath?: string;
    readonly selection?: readonly NukeContextSelection[];
    readonly runState?: NukeContextRunState;
    readonly validationSummary?: NukeContextValidationSummary;
}

/** Resolve the OpenMC surface a widget id belongs to, when any. */
export function openMCUiSurfaceForWidgetId(widgetId: string | undefined): OpenMCUiSurface | undefined {
    return widgetId === undefined ? undefined : OPENMC_UI_SURFACE_BY_WIDGET_ID[widgetId];
}

/** Map a runner status onto the neutral run lifecycle. */
export function runStateForSimulationStatus(status: SimulationStatusEvent['status'] | undefined): NukeContextRunState {
    switch (status) {
        case 'starting':
        case 'running':
        case 'paused':
            return 'running';
        case 'completed':
            return 'succeeded';
        case 'failed':
            return 'failed';
        case 'cancelled':
            return 'cancelled';
        default:
            return 'idle';
    }
}

/** Reduce validation issues to the bounded counts published in the context. */
export function summarizeValidationIssues(issues: readonly ValidationIssue[]): NukeContextValidationSummary {
    const errors = issues.filter((issue) => issue.severity === 'error').length;
    const warnings = issues.filter((issue) => issue.severity === 'warning').length;
    return { errors, warnings, valid: errors === 0 };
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
    const id = sanitizeText(value?.id, OPENMC_UI_CONTEXT_MAX_KEY);
    if (id === undefined) {
        return undefined;
    }
    const label = sanitizeText(value?.label, OPENMC_UI_CONTEXT_MAX_LABEL);
    return { id, ...(label !== undefined ? { label } : {}) };
}

/** Bound one selection entry, dropping metadata that is not a scalar. */
function sanitizeSelectionEntry(entry: NukeContextSelection): NukeContextSelection | undefined {
    const kind = sanitizeText(entry.kind, OPENMC_UI_CONTEXT_MAX_KEY);
    const id =
        typeof entry.id === 'number'
            ? Number.isFinite(entry.id)
                ? entry.id
                : undefined
            : sanitizeText(entry.id, OPENMC_UI_CONTEXT_MAX_METADATA_VALUE);
    if (kind === undefined || id === undefined) {
        return undefined;
    }
    const label = sanitizeText(entry.label, OPENMC_UI_CONTEXT_MAX_LABEL);
    const metadata: Record<string, string | number | boolean> = {};
    if (entry.metadata !== undefined) {
        let count = 0;
        for (const [rawKey, rawValue] of Object.entries(entry.metadata)) {
            if (count >= OPENMC_UI_CONTEXT_MAX_METADATA) {
                break;
            }
            const key = sanitizeText(rawKey, OPENMC_UI_CONTEXT_MAX_KEY);
            if (key === undefined) {
                continue;
            }
            if (typeof rawValue === 'string') {
                const text = sanitizeText(rawValue, OPENMC_UI_CONTEXT_MAX_METADATA_VALUE);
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
        if (result.length >= OPENMC_UI_CONTEXT_MAX_SELECTION) {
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

/** Freeze one surface snapshot and drop absent keys. */
function finalizeSurface(snapshot: OpenMCUiSurfaceSnapshot): OpenMCUiSurfaceSnapshot {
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
    return Object.freeze(frozen) as OpenMCUiSurfaceSnapshot;
}

/** Stable comparison key for a bounded surface snapshot. */
function surfaceKey(snapshot: OpenMCUiSurfaceSnapshot): string {
    return JSON.stringify(snapshot);
}

/**
 * Singleton store for bounded OpenMC UI context. Every setter replaces one
 * field of one surface, clamps oversized input, and fires `onDidChange` only
 * when the published snapshot actually changed.
 */
@injectable()
export class OpenMCUiContextService implements Disposable {
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected readonly surfaces = new Map<OpenMCUiSurface, OpenMCUiSurfaceSnapshot>();
    protected readonly subscriptions: Disposable[] = [];

    /** Fires after a published field or the active project document changes. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    constructor(@inject(OpenMCStateManager) protected readonly stateManager: OpenMCStateManager) {
        this.subscriptions.push(this.stateManager.onProjectPathChange(() => this.onDidChangeEmitter.fire()));
        this.subscriptions.push(this.stateManager.onDirtyChange(() => this.onDidChangeEmitter.fire()));
    }

    /** Current immutable snapshot for one surface. */
    getSnapshot(surface: OpenMCUiSurface): OpenMCUiContextSnapshot {
        const projectPath = this.stateManager.projectPath;
        const activeDocument: NukeContextActiveDocument | undefined =
            typeof projectPath === 'string' && projectPath.trim().length > 0
                ? {
                      kind: OPENMC_CONTEXT_DOCUMENT_KIND,
                      path: projectPath,
                      dirty: this.stateManager.isDirty
                  }
                : undefined;
        return Object.freeze({
            ...(activeDocument !== undefined ? { activeDocument } : {}),
            ...(this.surfaces.get(surface) ?? {})
        });
    }

    /** Publish the active tab of one surface, or clear it. */
    setActiveTab(surface: OpenMCUiSurface, tab: NukeContextActiveTab | undefined): void {
        this.commit(surface, { ...this.current(surface), activeTab: sanitizeActiveTab(tab) });
    }

    /** Publish the stable domain path of one surface's focused item, or clear it. */
    setActivePath(surface: OpenMCUiSurface, activePath: string | undefined): void {
        this.commit(surface, { ...this.current(surface), activePath: sanitizeText(activePath, OPENMC_UI_CONTEXT_MAX_PATH) });
    }

    /** Publish one surface's bounded selection, or clear it. */
    setSelection(surface: OpenMCUiSurface, selection: readonly NukeContextSelection[] | undefined): void {
        this.commit(surface, { ...this.current(surface), selection: sanitizeSelection(selection) });
    }

    /** Publish one surface's run lifecycle, or clear it. */
    setRunState(surface: OpenMCUiSurface, runState: NukeContextRunState | undefined): void {
        const sanitized = RUN_STATES.includes(runState as NukeContextRunState) ? runState : undefined;
        this.commit(surface, { ...this.current(surface), runState: sanitized });
    }

    /** Publish one surface's validation counts, or clear them. */
    setValidationSummary(surface: OpenMCUiSurface, validationSummary: NukeContextValidationSummary | undefined): void {
        this.commit(surface, { ...this.current(surface), validationSummary: sanitizeValidationSummary(validationSummary) });
    }

    /** Clear every published field of one surface. */
    clear(surface: OpenMCUiSurface): void {
        this.commit(surface, {});
    }

    /** Clear every published field of every surface. */
    reset(): void {
        if (this.surfaces.size === 0) {
            return;
        }
        this.surfaces.clear();
        this.onDidChangeEmitter.fire();
    }

    dispose(): void {
        for (const subscription of this.subscriptions) {
            subscription.dispose();
        }
        this.subscriptions.length = 0;
        this.surfaces.clear();
        this.onDidChangeEmitter.dispose();
    }

    /** Current surface snapshot without the project document. */
    protected current(surface: OpenMCUiSurface): OpenMCUiSurfaceSnapshot {
        return this.surfaces.get(surface) ?? {};
    }

    /** Replace one surface snapshot when its bounded form differs. */
    protected commit(surface: OpenMCUiSurface, next: OpenMCUiSurfaceSnapshot): void {
        const finalized = finalizeSurface(next);
        if (surfaceKey(finalized) === surfaceKey(this.current(surface))) {
            return;
        }
        this.surfaces.set(surface, finalized);
        this.onDidChangeEmitter.fire();
    }
}
