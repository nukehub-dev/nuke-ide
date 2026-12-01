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
 * Nuke Capability Context Service
 *
 * Merges ambient context published by {@link NukeCapabilityContextContribution}s
 * with the current workspace roots and emits one debounced change notification
 * when any source changes.
 *
 * Only the fields declared by {@link NukeCapabilityContext} are copied from a
 * contribution, so an accidental service, model, or circular object never
 * reaches a capability or a prompt. The merged snapshot is bounded to
 * {@link NUKE_CONTEXT_MAX_BYTES}: selection metadata and the optional UI fields
 * are dropped first, then legacy active paths, and only a pathological
 * workspace-root list is capped last. Workspace roots stay authoritative and
 * frozen.
 *
 * @module nuke-core/browser/capabilities
 */

import { injectable, inject, named, postConstruct } from '@theia/core/shared/inversify';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { ILogger } from '@theia/core/lib/common/logger';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import * as path from 'path';
import {
    NUKE_CONTEXT_MAX_BYTES,
    NUKE_CONTEXT_MAX_METADATA,
    NUKE_CONTEXT_MAX_SELECTION,
    NUKE_CONTEXT_MAX_STRING,
    NukeCapabilityContext,
    NukeCapabilityContextContribution,
    NukeCapabilityContextService,
    NukeContextActiveDocument,
    NukeContextActiveTab,
    NukeContextRunState,
    NukeContextSelection,
    NukeContextValidationSummary
} from '../../common/nuke-capability-protocol';

/** Maximum length of a short domain identifier such as an extension id or entity kind. */
const MAX_IDENTIFIER_LENGTH = 64;

/** Maximum length of a selection label or tab label. */
const MAX_LABEL_LENGTH = 200;

/** Maximum length of one selection metadata value. */
const MAX_METADATA_VALUE_LENGTH = 128;

/** Maximum number of workspace roots kept when the snapshot must be shrunk as a last resort. */
const MAX_WORKSPACE_ROOTS = 8;

/** Any context string left after every optional field was dropped. */
const MAX_FALLBACK_STRING_LENGTH = 256;

/** Accepted run states; anything else is discarded. */
const RUN_STATES: readonly NukeContextRunState[] = ['idle', 'running', 'succeeded', 'failed', 'cancelled'];

/** Read one contribution property without letting a throwing getter escape. */
function readProperty(source: object, key: string): unknown {
    try {
        return (source as Record<string, unknown>)[key];
    } catch {
        return undefined;
    }
}

/** True when the contribution owns the key, including an explicit `undefined` clear. */
function hasProperty(source: object, key: string): boolean {
    try {
        return key in source;
    } catch {
        return false;
    }
}

/** Strip control characters, trim, and bound one editor-authored string. */
function sanitizeText(value: unknown, maxLength: number = NUKE_CONTEXT_MAX_STRING): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const sanitized = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (sanitized.length === 0) {
        return undefined;
    }
    return sanitized.length > maxLength ? sanitized.slice(0, maxLength) : sanitized;
}

/** Keep a finite, non-negative integer count; anything else is dropped. */
function sanitizeCount(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return undefined;
    }
    return Math.max(0, Math.floor(value));
}

/** Copy a plain selection metadata bag, bounded by key count and value length. */
function sanitizeMetadata(value: unknown): Record<string, string | number | boolean> | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const result: Record<string, string | number | boolean> = {};
    try {
        let count = 0;
        for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>)) {
            if (count >= NUKE_CONTEXT_MAX_METADATA) {
                break;
            }
            const key = sanitizeText(rawKey, MAX_IDENTIFIER_LENGTH);
            if (!key) {
                continue;
            }
            if (typeof rawValue === 'string') {
                const text = sanitizeText(rawValue, MAX_METADATA_VALUE_LENGTH);
                if (text !== undefined) {
                    result[key] = text;
                    count++;
                }
            } else if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
                result[key] = rawValue;
                count++;
            } else if (typeof rawValue === 'boolean') {
                result[key] = rawValue;
                count++;
            }
        }
    } catch {
        return undefined;
    }
    return Object.keys(result).length > 0 ? result : undefined;
}

/** Copy at most {@link NUKE_CONTEXT_MAX_SELECTION} valid selection entries. */
function sanitizeSelection(value: unknown): NukeContextSelection[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const result: NukeContextSelection[] = [];
    for (const entry of value) {
        if (result.length >= NUKE_CONTEXT_MAX_SELECTION) {
            break;
        }
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
            continue;
        }
        try {
            const kind = sanitizeText(readProperty(entry, 'kind'), MAX_IDENTIFIER_LENGTH);
            const rawId = readProperty(entry, 'id');
            const id =
                typeof rawId === 'number' ? (Number.isFinite(rawId) ? rawId : undefined) : sanitizeText(rawId, MAX_FALLBACK_STRING_LENGTH);
            if (!kind || id === undefined) {
                continue;
            }
            const label = sanitizeText(readProperty(entry, 'label'), MAX_LABEL_LENGTH);
            const metadata = sanitizeMetadata(readProperty(entry, 'metadata'));
            result.push({
                kind,
                id,
                ...(label !== undefined ? { label } : {}),
                ...(metadata !== undefined ? { metadata } : {})
            });
        } catch {
            continue;
        }
    }
    return result.length > 0 ? result : undefined;
}

/** Copy the active document shape, requiring a kind and path. */
function sanitizeActiveDocument(value: unknown): NukeContextActiveDocument | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    try {
        const kind = sanitizeText(readProperty(value, 'kind'), MAX_IDENTIFIER_LENGTH);
        const documentPath = sanitizeText(readProperty(value, 'path'));
        if (!kind || !documentPath) {
            return undefined;
        }
        const dirty = readProperty(value, 'dirty');
        return { kind, path: documentPath, ...(typeof dirty === 'boolean' ? { dirty } : {}) };
    } catch {
        return undefined;
    }
}

/** Copy the active tab shape, requiring an id. */
function sanitizeActiveTab(value: unknown): NukeContextActiveTab | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    try {
        const id = sanitizeText(readProperty(value, 'id'), MAX_FALLBACK_STRING_LENGTH);
        if (!id) {
            return undefined;
        }
        const label = sanitizeText(readProperty(value, 'label'), MAX_LABEL_LENGTH);
        return { id, ...(label !== undefined ? { label } : {}) };
    } catch {
        return undefined;
    }
}

/** Copy validation counts; `valid` alone is enough to keep the summary. */
function sanitizeValidationSummary(value: unknown): NukeContextValidationSummary | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    try {
        const errors = sanitizeCount(readProperty(value, 'errors'));
        const warnings = sanitizeCount(readProperty(value, 'warnings'));
        const valid = readProperty(value, 'valid');
        if (errors === undefined && warnings === undefined && typeof valid !== 'boolean') {
            return undefined;
        }
        return {
            errors: errors ?? 0,
            warnings: warnings ?? 0,
            ...(typeof valid === 'boolean' ? { valid } : {})
        };
    } catch {
        return undefined;
    }
}

/** Sanitize one contribution's partial context; unknown keys are ignored. */
export function sanitizeCapabilityContextContribution(partial: Partial<NukeCapabilityContext>): Partial<NukeCapabilityContext> {
    const sanitized: Record<string, unknown> = {};
    const assignText = (
        key: 'activeCadDocument' | 'activeOpenmcProject' | 'activeFestimCase' | 'activeDataset' | 'activeExtension' | 'activePath'
    ): void => {
        if (hasProperty(partial, key)) {
            const maxLength = key === 'activeExtension' ? MAX_IDENTIFIER_LENGTH : NUKE_CONTEXT_MAX_STRING;
            sanitized[key] = sanitizeText(readProperty(partial, key), maxLength);
        }
    };
    const assignBoolean = (key: 'hasFestimCase' | 'hasDagmcViewer'): void => {
        if (hasProperty(partial, key)) {
            const value = readProperty(partial, key);
            sanitized[key] = typeof value === 'boolean' ? value : undefined;
        }
    };
    try {
        assignText('activeCadDocument');
        assignText('activeOpenmcProject');
        assignText('activeFestimCase');
        assignText('activeDataset');
        assignText('activeExtension');
        assignText('activePath');
        assignBoolean('hasFestimCase');
        assignBoolean('hasDagmcViewer');
        if (hasProperty(partial, 'activeDocument')) {
            sanitized.activeDocument = sanitizeActiveDocument(readProperty(partial, 'activeDocument'));
        }
        if (hasProperty(partial, 'activeTab')) {
            sanitized.activeTab = sanitizeActiveTab(readProperty(partial, 'activeTab'));
        }
        if (hasProperty(partial, 'selection')) {
            sanitized.selection = sanitizeSelection(readProperty(partial, 'selection'));
        }
        if (hasProperty(partial, 'runState')) {
            const runState = readProperty(partial, 'runState');
            sanitized.runState = RUN_STATES.includes(runState as NukeContextRunState) ? (runState as NukeContextRunState) : undefined;
        }
        if (hasProperty(partial, 'validationSummary')) {
            sanitized.validationSummary = sanitizeValidationSummary(readProperty(partial, 'validationSummary'));
        }
        if (hasProperty(partial, 'signal')) {
            const signal = readProperty(partial, 'signal');
            sanitized.signal = signal !== null && typeof signal === 'object' ? (signal as AbortSignal) : undefined;
        }
    } catch {
        return {};
    }
    return sanitized as Partial<NukeCapabilityContext>;
}

/** UTF-8 byte size of a serializable snapshot; non-serializable values count as oversized. */
function snapshotBytes(context: object): number {
    try {
        const serialized = JSON.stringify(context, (key, value) =>
            key === 'signal' && value !== null && typeof value === 'object' ? undefined : value
        );
        return serialized === undefined ? Number.POSITIVE_INFINITY : new TextEncoder().encode(serialized).length;
    } catch {
        return Number.POSITIVE_INFINITY;
    }
}

/**
 * Drop optional data until the snapshot fits {@link NUKE_CONTEXT_MAX_BYTES}.
 *
 * Order, repeated from the top after every step:
 *
 * 1. selection metadata, then selection labels;
 * 2. the active tab label, then the active tab;
 * 3. `validationSummary.valid`, then the summary;
 * 4. `runState`;
 * 5. selection entries (20 → 10 → 5 → omitted);
 * 6. `activePath`;
 * 7. `activeDocument`;
 * 8. `activeExtension`;
 * 9. legacy active paths: dataset, CAD document, OpenMC project, FESTIM case;
 * 10. every remaining non-root string is truncated;
 * 11. workspace roots are capped, never reordered, and stay last.
 */
export function enforceCapabilityContextBudget(context: NukeCapabilityContext): NukeCapabilityContext {
    if (snapshotBytes(context) <= NUKE_CONTEXT_MAX_BYTES) {
        return context;
    }
    const bounded: Record<string, unknown> = { ...context };
    const over = (): boolean => snapshotBytes(bounded) > NUKE_CONTEXT_MAX_BYTES;
    const drop = (key: string): void => {
        delete bounded[key];
    };
    const selection = (): NukeContextSelection[] | undefined =>
        Array.isArray(bounded.selection) ? (bounded.selection as NukeContextSelection[]) : undefined;
    const trimSelection = (limit: number): void => {
        if (selection()) {
            bounded.selection = selection()!.slice(0, limit);
        }
    };

    if (selection()) {
        bounded.selection = selection()!.map(({ metadata: _metadata, ...entry }) => entry);
        if (!over()) {
            return bounded as unknown as NukeCapabilityContext;
        }
        bounded.selection = selection()!.map(({ label: _label, ...entry }) => entry);
        if (!over()) {
            return bounded as unknown as NukeCapabilityContext;
        }
    }
    if (bounded.activeTab && typeof bounded.activeTab === 'object') {
        const tab = { ...(bounded.activeTab as NukeContextActiveTab) };
        delete tab.label;
        bounded.activeTab = tab;
        if (!over()) {
            return bounded as unknown as NukeCapabilityContext;
        }
        drop('activeTab');
        if (!over()) {
            return bounded as unknown as NukeCapabilityContext;
        }
    }
    if (bounded.validationSummary && typeof bounded.validationSummary === 'object') {
        const summary = { ...(bounded.validationSummary as NukeContextValidationSummary) };
        delete summary.valid;
        bounded.validationSummary = summary;
        if (!over()) {
            return bounded as unknown as NukeCapabilityContext;
        }
        drop('validationSummary');
        if (!over()) {
            return bounded as unknown as NukeCapabilityContext;
        }
    }
    if (bounded.runState !== undefined) {
        drop('runState');
        if (!over()) {
            return bounded as unknown as NukeCapabilityContext;
        }
    }
    for (const limit of [10, 5]) {
        if (selection()) {
            trimSelection(limit);
            if (!over()) {
                return bounded as unknown as NukeCapabilityContext;
            }
        }
    }
    if (selection()) {
        drop('selection');
        if (!over()) {
            return bounded as unknown as NukeCapabilityContext;
        }
    }
    for (const key of ['activePath', 'activeDocument', 'activeExtension']) {
        if (bounded[key] !== undefined) {
            drop(key);
            if (!over()) {
                return bounded as unknown as NukeCapabilityContext;
            }
        }
    }
    for (const key of ['activeDataset', 'activeCadDocument', 'activeOpenmcProject', 'activeFestimCase']) {
        if (bounded[key] !== undefined) {
            drop(key);
            if (!over()) {
                return bounded as unknown as NukeCapabilityContext;
            }
        }
    }
    for (const key of [
        'activePath',
        'activeDocument',
        'activeTab',
        'activeExtension',
        'activeCadDocument',
        'activeOpenmcProject',
        'activeFestimCase',
        'activeDataset'
    ]) {
        const value = bounded[key];
        if (typeof value === 'string') {
            bounded[key] = value.slice(0, MAX_FALLBACK_STRING_LENGTH);
        }
    }
    const roots = Array.isArray(bounded.workspaceRoots) ? (bounded.workspaceRoots as readonly string[]) : [];
    bounded.workspaceRoots = roots
        .slice(0, MAX_WORKSPACE_ROOTS)
        .map((root) => (typeof root === 'string' ? root.slice(0, MAX_FALLBACK_STRING_LENGTH) : ''));
    return bounded as unknown as NukeCapabilityContext;
}

/** Freeze the snapshot and its nested boxes so consumers cannot mutate shared state. */
function freezeContext(context: NukeCapabilityContext): NukeCapabilityContext {
    if (context.activeDocument) {
        Object.freeze(context.activeDocument);
    }
    if (context.activeTab) {
        Object.freeze(context.activeTab);
    }
    if (Array.isArray(context.selection)) {
        for (const entry of context.selection) {
            if (entry.metadata) {
                Object.freeze(entry.metadata);
            }
            Object.freeze(entry);
        }
        Object.freeze(context.selection);
    }
    if (context.validationSummary) {
        Object.freeze(context.validationSummary);
    }
    Object.freeze(context.workspaceRoots);
    return Object.freeze(context);
}

/** Merged context implementation with workspace-root ownership and debounced change events. */
@injectable()
export class NukeCapabilityContextServiceImpl implements NukeCapabilityContextService, Disposable {
    protected readonly onDidChangeContextEmitter = new Emitter<void>();
    protected readonly toDispose = new DisposableCollection();
    protected changeScheduled = false;
    protected initialized = false;

    readonly onDidChangeContext: Event<void> = this.onDidChangeContextEmitter.event;

    constructor(
        @inject(ContributionProvider)
        @named(NukeCapabilityContextContribution)
        protected readonly contributions: ContributionProvider<NukeCapabilityContextContribution>,
        @inject(WorkspaceService)
        protected readonly workspaceService: WorkspaceService,
        @inject(ILogger)
        protected readonly logger: ILogger
    ) {}

    /** Subscribe to contribution and workspace change events. Safe to call more than once. */
    @postConstruct()
    initialize(): void {
        if (this.initialized) {
            return;
        }
        this.initialized = true;
        for (const contribution of this.getContributions()) {
            try {
                const event = contribution.onDidChangeContext;
                if (event) {
                    this.toDispose.push(event(() => this.scheduleChange()));
                }
            } catch (error) {
                this.logger.error(
                    `[NukeCapabilityContextService] Failed to subscribe to ${this.describeContribution(contribution)}:`,
                    error
                );
            }
        }
        try {
            this.toDispose.push(this.workspaceService.onWorkspaceChanged(() => this.scheduleChange()));
        } catch (error) {
            this.logger.error('[NukeCapabilityContextService] Failed to subscribe to workspace changes:', error);
        }
    }

    async getContext(): Promise<NukeCapabilityContext> {
        this.initialize();
        const merged: Partial<NukeCapabilityContext> = {};
        for (const contribution of this.getContributions()) {
            try {
                const partial = await contribution.getContext();
                if (partial && typeof partial === 'object') {
                    Object.assign(merged, sanitizeCapabilityContextContribution(partial));
                }
            } catch (error) {
                this.logger.error(
                    `[NukeCapabilityContextService] Context contribution ${this.describeContribution(contribution)} failed:`,
                    error
                );
            }
        }
        const workspaceRoots = Object.freeze(this.readWorkspaceRoots());
        const mergedContext: NukeCapabilityContext = { ...merged, workspaceRoots };
        const bounded = enforceCapabilityContextBudget(mergedContext);
        return freezeContext(bounded);
    }

    dispose(): void {
        this.toDispose.dispose();
        this.onDidChangeContextEmitter.dispose();
    }

    protected getContributions(): readonly NukeCapabilityContextContribution[] {
        try {
            return this.contributions.getContributions();
        } catch (error) {
            this.logger.error('[NukeCapabilityContextService] Failed to collect context contributions:', error);
            return [];
        }
    }

    protected readWorkspaceRoots(): string[] {
        try {
            return this.workspaceService
                .tryGetRoots()
                .map((root) => root.resource.path.toString())
                .filter((root) => root.length > 0 && path.isAbsolute(root));
        } catch (error) {
            this.logger.error('[NukeCapabilityContextService] Failed to read workspace roots:', error);
            return [];
        }
    }

    protected scheduleChange(): void {
        if (this.changeScheduled) {
            return;
        }
        this.changeScheduled = true;
        queueMicrotask(() => {
            this.changeScheduled = false;
            this.onDidChangeContextEmitter.fire();
        });
    }

    protected describeContribution(contribution: NukeCapabilityContextContribution): string {
        const name = (contribution as { constructor?: { name?: string } }).constructor?.name;
        return name ? `contribution ${name}` : 'anonymous contribution';
    }
}
