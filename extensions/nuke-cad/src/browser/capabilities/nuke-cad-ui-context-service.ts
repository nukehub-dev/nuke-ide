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
 * Bounded CAD UI context.
 *
 * The viewport, Model Outline, and Feature Tree already own the active tab and
 * selection; this service collects the neutral, bounded shape the capability
 * context publishes. It never carries BRep data, tessellation arrays, file
 * contents, or CSS selectors: selection entries are ids plus short labels, and
 * every published field is capped before it reaches a consumer.
 *
 * @module nuke-cad/browser/capabilities
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { URI } from '@theia/core/lib/common/uri';
import {
    NUKE_CONTEXT_MAX_SELECTION,
    NukeContextActiveTab,
    NukeContextRunState,
    NukeContextSelection
} from 'nuke-core/lib/common/nuke-capability-protocol';
import type { NukeCadDocument } from '../../common/cad-document';
import { CadDocumentStore, DocumentSelection } from '../document/cad-document-store';
import { CadSelection, NukeCadStateManager, SolidSummary } from '../state/nuke-cad-state-manager';

/** CAD viewport/companion surfaces that can own the active tab. */
export type NukeCadUiSurface = 'viewport' | 'outline' | 'feature-tree' | 'review' | 'bom' | 'drawing' | 'fem' | 'foam';

/** Widget ids that belong to the CAD surface family. */
export const NUKE_CAD_SURFACE_WIDGETS: Readonly<Record<NukeCadUiSurface, readonly string[]>> = {
    viewport: ['nuke-cad-viewport-widget'],
    outline: ['nuke-cad-outline-panel-widget'],
    'feature-tree': ['nuke-cad-feature-tree-widget'],
    review: ['nuke-cad-review-panel-widget'],
    bom: ['nuke-cad-bom-panel-widget'],
    drawing: ['nuke-cad-drawing-widget'],
    fem: ['nuke-cad-fem-panel-widget'],
    foam: ['nuke-cad-foam-panel-widget']
};

/** User-facing labels for the CAD surfaces. */
export const NUKE_CAD_SURFACE_LABELS: Readonly<Record<NukeCadUiSurface, string>> = {
    viewport: 'Viewport',
    outline: 'Model Outline',
    'feature-tree': 'Feature Tree',
    review: 'CAD Edit Review',
    bom: 'Bill of Materials',
    drawing: 'Drawing Sheet',
    fem: 'FEM',
    foam: 'OpenFOAM'
};

/** Maximum length of the published CAD path. */
export const NUKE_CAD_UI_MAX_PATH = 512;

/** Maximum length of one selection label. */
export const NUKE_CAD_UI_MAX_LABEL = 200;

/** Maximum length of one selection kind or metadata key. */
export const NUKE_CAD_UI_MAX_KEY = 64;

/** Maximum length of one selection metadata value. */
export const NUKE_CAD_UI_MAX_METADATA_VALUE = 128;

/** Maximum number of metadata entries on one selection. */
export const NUKE_CAD_UI_MAX_METADATA = 8;

/** CAD build lifecycle exposed by the UI context. */
export type NukeCadBuildStatus = 'idle' | 'building' | 'succeeded' | 'failed';

/** Active CAD document shape; a GUI document may be unsaved, so the path is optional. */
export interface NukeCadUiActiveDocument {
    readonly kind: 'nuke-cad';
    readonly path?: string;
    readonly dirty?: boolean;
}

/** Bounded build counts; omitted entries are unknown rather than zero. */
export interface NukeCadUiCounts {
    readonly solids?: number;
    readonly faces?: number;
    readonly regions?: number;
}

/** Snapshot published by {@link NukeCadUiContextService}. */
export interface NukeCadUiContextSnapshot {
    readonly activeDocument?: NukeCadUiActiveDocument;
    readonly activeTab?: NukeContextActiveTab;
    readonly activePath?: string;
    readonly selection?: readonly NukeContextSelection[];
    readonly buildStatus?: NukeCadBuildStatus;
    readonly counts?: NukeCadUiCounts;
}

/** Active widget shape the UI context needs; never the widget itself. */
export interface NukeCadActiveWidgetLike {
    readonly id: string;
}

/** Narrow shell surface used to gate CAD context without importing the shell. */
export const NukeCadActiveWidgetProvider = Symbol('NukeCadActiveWidgetProvider');
export interface NukeCadActiveWidgetProvider {
    readonly activeWidget: NukeCadActiveWidgetLike | undefined;
    readonly onDidChangeActiveWidget: Event<NukeCadActiveWidgetLike | undefined>;
}

/** Map a widget id to its CAD surface, or `undefined` when it is another domain. */
export function cadUiSurfaceForWidgetId(widgetId: string | undefined): NukeCadUiSurface | undefined {
    if (widgetId === undefined) {
        return undefined;
    }
    for (const [surface, ids] of Object.entries(NUKE_CAD_SURFACE_WIDGETS) as [NukeCadUiSurface, readonly string[]][]) {
        if (ids.includes(widgetId)) {
            return surface;
        }
    }
    return undefined;
}

/** Map the CAD build lifecycle onto the neutral run-state vocabulary. */
export function cadRunStateForBuildStatus(status: NukeCadBuildStatus | undefined): NukeContextRunState | undefined {
    switch (status) {
        case 'building':
            return 'running';
        case 'idle':
        case 'succeeded':
        case 'failed':
            return status;
        default:
            return undefined;
    }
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
    const id = sanitizeText(value?.id, NUKE_CAD_UI_MAX_KEY);
    if (id === undefined) {
        return undefined;
    }
    const label = sanitizeText(value?.label, NUKE_CAD_UI_MAX_LABEL);
    return { id, ...(label !== undefined ? { label } : {}) };
}

/** Bound the active document, keeping an unsaved GUI document without a fake path. */
function sanitizeActiveDocument(value: NukeCadUiActiveDocument | undefined): NukeCadUiActiveDocument | undefined {
    if (value === undefined) {
        return undefined;
    }
    const documentPath = sanitizeText(value.path, NUKE_CAD_UI_MAX_PATH);
    const dirty = typeof value.dirty === 'boolean' ? value.dirty : undefined;
    return {
        kind: 'nuke-cad',
        ...(documentPath !== undefined ? { path: documentPath } : {}),
        ...(dirty !== undefined ? { dirty } : {})
    };
}

/** Bound one selection entry, dropping metadata that is not a scalar. */
function sanitizeSelectionEntry(entry: NukeContextSelection): NukeContextSelection | undefined {
    const kind = sanitizeText(entry.kind, NUKE_CAD_UI_MAX_KEY);
    const id =
        typeof entry.id === 'number'
            ? Number.isFinite(entry.id)
                ? entry.id
                : undefined
            : sanitizeText(entry.id, NUKE_CAD_UI_MAX_METADATA_VALUE);
    if (kind === undefined || id === undefined) {
        return undefined;
    }
    const label = sanitizeText(entry.label, NUKE_CAD_UI_MAX_LABEL);
    const metadata: Record<string, string | number | boolean> = {};
    if (entry.metadata !== undefined) {
        let count = 0;
        for (const [rawKey, rawValue] of Object.entries(entry.metadata)) {
            if (count >= NUKE_CAD_UI_MAX_METADATA) {
                break;
            }
            const key = sanitizeText(rawKey, NUKE_CAD_UI_MAX_KEY);
            if (key === undefined) {
                continue;
            }
            if (typeof rawValue === 'string') {
                const text = sanitizeText(rawValue, NUKE_CAD_UI_MAX_METADATA_VALUE);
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

/** Bound, deduplicate, and cap a selection list. */
function sanitizeSelection(value: readonly NukeContextSelection[] | undefined): readonly NukeContextSelection[] | undefined {
    if (value === undefined || value.length === 0) {
        return undefined;
    }
    const result: NukeContextSelection[] = [];
    const seen = new Set<string>();
    for (const entry of value) {
        if (result.length >= NUKE_CONTEXT_MAX_SELECTION) {
            break;
        }
        const sanitized = sanitizeSelectionEntry(entry);
        if (sanitized === undefined) {
            continue;
        }
        const key = `${sanitized.kind}\u0000${String(sanitized.id)}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        result.push(sanitized);
    }
    return result.length > 0 ? result : undefined;
}

/** Bound the build counts. */
function sanitizeCounts(value: NukeCadUiCounts | undefined): NukeCadUiCounts | undefined {
    if (value === undefined) {
        return undefined;
    }
    const solids = sanitizeCount(value.solids);
    const faces = sanitizeCount(value.faces);
    const regions = sanitizeCount(value.regions);
    if (solids === undefined && faces === undefined && regions === undefined) {
        return undefined;
    }
    return {
        ...(solids !== undefined ? { solids } : {}),
        ...(faces !== undefined ? { faces } : {}),
        ...(regions !== undefined ? { regions } : {})
    };
}

/** Drop undefined keys and freeze the snapshot. */
function finalizeSnapshot(snapshot: NukeCadUiContextSnapshot): NukeCadUiContextSnapshot {
    const frozen: Record<string, unknown> = {};
    if (snapshot.activeDocument !== undefined) {
        frozen.activeDocument = Object.freeze({ ...snapshot.activeDocument });
    }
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
    if (snapshot.buildStatus !== undefined) {
        frozen.buildStatus = snapshot.buildStatus;
    }
    if (snapshot.counts !== undefined) {
        frozen.counts = Object.freeze({ ...snapshot.counts });
    }
    return Object.freeze(frozen) as NukeCadUiContextSnapshot;
}

/** Stable comparison key for a bounded snapshot. */
function snapshotKey(snapshot: NukeCadUiContextSnapshot): string {
    return JSON.stringify(snapshot);
}

/** Look up the display name of a body/feature without copying the document. */
function bodyName(document: NukeCadDocument | undefined, bodyId: string | undefined): string | undefined {
    if (document === undefined || bodyId === undefined) {
        return undefined;
    }
    return document.bodies.find((body) => body.id === bodyId)?.name;
}

/** Look up a feature's authored name. */
function featureName(document: NukeCadDocument | undefined, featureId: string | undefined): string | undefined {
    if (document === undefined || featureId === undefined) {
        return undefined;
    }
    return document.features.find((feature) => feature.id === featureId)?.name;
}

/** Build the bounded neutral selection from the viewport and feature-tree owners. */
export function buildNukeCadUiSelection(
    stateSelection: CadSelection,
    documentSelection: DocumentSelection,
    summaries: readonly SolidSummary[],
    document: NukeCadDocument | undefined
): readonly NukeContextSelection[] | undefined {
    const entries: NukeContextSelection[] = [];
    const seen = new Set<string>();
    const push = (entry: NukeContextSelection): void => {
        const key = `${entry.kind}\u0000${String(entry.id)}`;
        if (!seen.has(key) && entries.length < NUKE_CONTEXT_MAX_SELECTION) {
            seen.add(key);
            entries.push(entry);
        }
    };
    const summary = (solidId: number): SolidSummary | undefined => summaries.find((entry) => entry.solidId === solidId);
    const solidEntry = (solidId: number): NukeContextSelection => {
        const solid = summary(solidId);
        const label = bodyName(document, solid?.bodyId);
        return {
            kind: 'solid',
            id: solidId,
            ...(label !== undefined ? { label } : {}),
            ...(solid?.bodyId !== undefined ? { metadata: { bodyId: solid.bodyId } } : {})
        };
    };

    if (stateSelection.solidId !== undefined) {
        push(solidEntry(stateSelection.solidId));
    }
    if (stateSelection.faceId !== undefined) {
        push({
            kind: 'face',
            id: stateSelection.faceId,
            ...(stateSelection.solidId !== undefined ? { metadata: { solidId: stateSelection.solidId } } : {})
        });
    }
    for (const solidId of stateSelection.solidIds ?? []) {
        if (solidId !== stateSelection.solidId) {
            push(solidEntry(solidId));
        }
    }
    if (documentSelection.selectedFeatureId !== undefined) {
        const label = featureName(document, documentSelection.selectedFeatureId);
        push({
            kind: 'feature',
            id: documentSelection.selectedFeatureId,
            ...(label !== undefined ? { label } : {})
        });
    }
    if (documentSelection.selectedBodyId !== undefined) {
        const label = bodyName(document, documentSelection.selectedBodyId);
        push({
            kind: 'body',
            id: documentSelection.selectedBodyId,
            ...(label !== undefined ? { label } : {})
        });
    }
    return entries.length > 0 ? entries : undefined;
}

/** Derive a stable `cad://` path for the focused item, preferring the active surface's owner. */
export function buildNukeCadActivePath(
    surface: NukeCadUiSurface | undefined,
    stateSelection: CadSelection,
    documentSelection: DocumentSelection
): string | undefined {
    const documentPath = (): string | undefined => {
        if (documentSelection.selectedFeatureId !== undefined) {
            return `cad://feature/${documentSelection.selectedFeatureId}`;
        }
        if (documentSelection.selectedBodyId !== undefined) {
            return `cad://body/${documentSelection.selectedBodyId}`;
        }
        if (documentSelection.selectedSketchId !== undefined) {
            return `cad://sketch/${documentSelection.selectedSketchId}`;
        }
        if (documentSelection.selectedCurveId !== undefined) {
            return `cad://curve/${documentSelection.selectedCurveId}`;
        }
        return undefined;
    };
    const geometryPath = (): string | undefined => {
        if (stateSelection.solidId !== undefined && stateSelection.faceId !== undefined) {
            return `cad://solid/${stateSelection.solidId}/face/${stateSelection.faceId}`;
        }
        if (stateSelection.solidId !== undefined) {
            return `cad://solid/${stateSelection.solidId}`;
        }
        return undefined;
    };
    if (surface === 'feature-tree') {
        return documentPath() ?? geometryPath();
    }
    return geometryPath() ?? documentPath();
}

/** True when the GUI document, not a retained script/STEP model, owns the active geometry. */
function guiDocumentOwnsActiveModel(documentStore: CadDocumentStore, stateManager: NukeCadStateManager): boolean {
    if (!documentStore.hasDocument) {
        return false;
    }
    const uri = documentStore.uri;
    if (uri === undefined) {
        // An unsaved GUI document is active even when an older script model remains loaded.
        return true;
    }
    const scriptPath = stateManager.scriptPath;
    if (scriptPath === undefined) {
        return true;
    }
    try {
        return new URI(uri).path.toString() === scriptPath;
    } catch {
        return true;
    }
}

/** Build the active-document shape from the GUI document or the loaded script model. */
function deriveActiveDocument(
    documentStore: CadDocumentStore,
    stateManager: NukeCadStateManager,
    guiActive: boolean
): NukeCadUiActiveDocument | undefined {
    const fromDocument = (): NukeCadUiActiveDocument => {
        const uri = documentStore.uri;
        let path: string | undefined;
        if (uri !== undefined) {
            try {
                path = new URI(uri).path.toString();
            } catch {
                path = undefined;
            }
        }
        return {
            kind: 'nuke-cad',
            ...(path !== undefined ? { path } : {}),
            dirty: documentStore.dirty
        };
    };
    if (guiActive) {
        return fromDocument();
    }
    if (stateManager.scriptPath !== undefined) {
        return { kind: 'nuke-cad', path: stateManager.scriptPath };
    }
    return documentStore.hasDocument ? fromDocument() : undefined;
}

/** Derive build counts from the latest model result and region manifest. */
function deriveCounts(stateManager: NukeCadStateManager): NukeCadUiCounts | undefined {
    const model = stateManager.model;
    if (model === undefined) {
        return undefined;
    }
    const result = model.result;
    const solids = sanitizeCount(result.solidCount);
    const faces = sanitizeCount(result.faceCount);
    const manifest = model.manifest ?? result.regionManifest;
    const regions = sanitizeCount(manifest?.volumes.length);
    if (solids === undefined && faces === undefined && regions === undefined) {
        return undefined;
    }
    return {
        ...(solids !== undefined ? { solids } : {}),
        ...(faces !== undefined ? { faces } : {}),
        ...(regions !== undefined ? { regions } : {})
    };
}

/** Derive the build lifecycle from the latest model result. */
function deriveBuildStatus(stateManager: NukeCadStateManager): NukeCadBuildStatus {
    const result = stateManager.model?.result;
    if (result === undefined) {
        return 'idle';
    }
    return result.success ? 'succeeded' : 'failed';
}

/**
 * Singleton store for the bounded CAD UI context.
 *
 * The constructor reads the document store, state manager, and active shell
 * widget and subscribes to all three. `buildStatus` stays `building` across
 * model changes until the viewport publishes the terminal state, so a
 * successful rebuild does not flicker back to an old verdict mid-build.
 */
@injectable()
export class NukeCadUiContextService implements Disposable {
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected readonly toDispose = new DisposableCollection();
    protected snapshot: NukeCadUiContextSnapshot = finalizeSnapshot({});

    /** Fires after a published field changes. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    constructor(
        @inject(CadDocumentStore) protected readonly documentStore: CadDocumentStore,
        @inject(NukeCadStateManager) protected readonly stateManager: NukeCadStateManager,
        @inject(NukeCadActiveWidgetProvider) protected readonly shell: NukeCadActiveWidgetProvider
    ) {
        this.refreshFromSources();
        this.toDispose.push(Disposable.create(this.documentStore.onChange(() => this.refreshFromSources())));
        this.toDispose.push(this.stateManager.onModelChange(() => this.refreshFromSources()));
        this.toDispose.push(this.stateManager.onSelectionChange(() => this.refreshFromSources()));
        this.toDispose.push(this.stateManager.onSolidSummariesChange(() => this.refreshFromSources()));
        this.toDispose.push(this.shell.onDidChangeActiveWidget(() => this.refreshFromSources()));
    }

    /** Current immutable snapshot. */
    getSnapshot(): NukeCadUiContextSnapshot {
        return this.snapshot;
    }

    /** Re-read the document store, state manager, and active widget. */
    refreshFromSources(): void {
        const surface = cadUiSurfaceForWidgetId(this.shell.activeWidget?.id);
        const activeTab: NukeContextActiveTab | undefined =
            surface !== undefined ? { id: surface, label: NUKE_CAD_SURFACE_LABELS[surface] } : undefined;
        const guiActive = guiDocumentOwnsActiveModel(this.documentStore, this.stateManager);
        const documentSelection = guiActive ? this.documentStore.selection : {};
        const selection = buildNukeCadUiSelection(
            this.stateManager.selection,
            documentSelection,
            this.stateManager.solidSummaries,
            guiActive ? this.documentStore.document : undefined
        );
        const activePath = buildNukeCadActivePath(surface, this.stateManager.selection, documentSelection);
        const buildStatus = this.snapshot.buildStatus === 'building' ? 'building' : deriveBuildStatus(this.stateManager);
        this.commit({
            activeDocument: deriveActiveDocument(this.documentStore, this.stateManager, guiActive),
            activeTab,
            activePath,
            selection,
            buildStatus,
            counts: deriveCounts(this.stateManager)
        });
    }

    /** Publish the active tab, or clear it. */
    setActiveTab(tab: NukeContextActiveTab | undefined): void {
        this.commit({ ...this.snapshot, activeTab: sanitizeActiveTab(tab) });
    }

    /** Publish the stable focused-item path, or clear it. */
    setActivePath(activePath: string | undefined): void {
        this.commit({ ...this.snapshot, activePath: sanitizeText(activePath, NUKE_CAD_UI_MAX_PATH) });
    }

    /** Publish the bounded selection, or clear it. */
    setSelection(selection: readonly NukeContextSelection[] | undefined): void {
        this.commit({ ...this.snapshot, selection: sanitizeSelection(selection) });
    }

    /** Publish the explicit build lifecycle used by the viewport loading state. */
    setBuildStatus(buildStatus: NukeCadBuildStatus | undefined): void {
        const accepted = buildStatus === 'idle' || buildStatus === 'building' || buildStatus === 'succeeded' || buildStatus === 'failed';
        this.commit({ ...this.snapshot, buildStatus: accepted ? buildStatus : undefined });
    }

    /** Clear every published field. */
    reset(): void {
        this.commit({});
    }

    dispose(): void {
        this.toDispose.dispose();
        this.onDidChangeEmitter.dispose();
    }

    /** Replace the snapshot when its bounded form differs from the current one. */
    protected commit(next: NukeCadUiContextSnapshot): void {
        const finalized = finalizeSnapshot({
            activeDocument: sanitizeActiveDocument(next.activeDocument),
            activeTab: sanitizeActiveTab(next.activeTab),
            activePath: sanitizeText(next.activePath, NUKE_CAD_UI_MAX_PATH),
            selection: sanitizeSelection(next.selection),
            buildStatus: next.buildStatus,
            counts: sanitizeCounts(next.counts)
        });
        if (snapshotKey(finalized) === snapshotKey(this.snapshot)) {
            return;
        }
        this.snapshot = finalized;
        this.onDidChangeEmitter.fire();
    }
}
