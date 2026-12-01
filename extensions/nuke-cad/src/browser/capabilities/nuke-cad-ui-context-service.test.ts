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

import { describe, expect, it } from 'vitest';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type { NukeCadDocument } from '../../common/cad-document';
import type { DocumentSelection } from '../document/cad-document-store';
import type { CadDocumentStore } from '../document/cad-document-store';
import type { CadModel, CadSelection, NukeCadStateManager, SolidSummary } from '../state/nuke-cad-state-manager';
import {
    NukeCadActiveWidgetLike,
    NukeCadActiveWidgetProvider,
    NukeCadUiContextService,
    buildNukeCadActivePath,
    buildNukeCadUiSelection,
    cadRunStateForBuildStatus,
    cadUiSurfaceForWidgetId
} from './nuke-cad-ui-context-service';

const DOCUMENT = {
    bodies: [
        { id: 'body-1', name: 'Fuel' },
        { id: 'body-2', name: 'Clad' }
    ],
    features: [{ id: 'feature-1', name: 'Coolant hole' }]
} as unknown as NukeCadDocument;

const SUMMARIES: readonly SolidSummary[] = [
    { solidId: 1, bodyId: 'body-1', faceCount: 6, edgeCount: 12, triangleCount: 40 },
    { solidId: 2, bodyId: 'body-2', faceCount: 8, edgeCount: 14, triangleCount: 60 }
];

class FakeDocumentStore {
    document?: NukeCadDocument;
    uri?: string;
    dirty = false;
    selection: DocumentSelection = {};
    hasDocument = false;
    private readonly listeners = new Set<() => void>();

    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    emit(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }
}

class FakeStateManager {
    model?: CadModel;
    selection: CadSelection = {};
    solidSummaries: readonly SolidSummary[] = [];
    readonly onModelChange: Event<CadModel | undefined>;
    readonly onSelectionChange: Event<CadSelection>;
    readonly onSolidSummariesChange: Event<readonly SolidSummary[]>;
    private readonly modelEmitter = new Emitter<CadModel | undefined>();
    private readonly selectionEmitter = new Emitter<CadSelection>();
    private readonly summariesEmitter = new Emitter<readonly SolidSummary[]>();

    constructor() {
        this.onModelChange = this.modelEmitter.event;
        this.onSelectionChange = this.selectionEmitter.event;
        this.onSolidSummariesChange = this.summariesEmitter.event;
    }

    get scriptPath(): string | undefined {
        return this.model?.scriptPath;
    }

    emitModel(model: CadModel | undefined): void {
        this.model = model;
        this.modelEmitter.fire(model);
    }

    emitSelection(selection: CadSelection): void {
        this.selection = selection;
        this.selectionEmitter.fire(selection);
    }

    emitSummaries(summaries: readonly SolidSummary[]): void {
        this.solidSummaries = summaries;
        this.summariesEmitter.fire(summaries);
    }
}

class FakeShell implements NukeCadActiveWidgetProvider {
    activeWidget: NukeCadActiveWidgetLike | undefined;
    readonly onDidChangeActiveWidget: Event<NukeCadActiveWidgetLike | undefined>;
    private readonly emitter = new Emitter<NukeCadActiveWidgetLike | undefined>();

    constructor(activeWidget?: NukeCadActiveWidgetLike) {
        this.activeWidget = activeWidget;
        this.onDidChangeActiveWidget = this.emitter.event;
    }

    activate(widget: NukeCadActiveWidgetLike | undefined): void {
        this.activeWidget = widget;
        this.emitter.fire(widget);
    }
}

interface Harness {
    service: NukeCadUiContextService;
    store: FakeDocumentStore;
    state: FakeStateManager;
    shell: FakeShell;
}

function createHarness(activeWidgetId = 'nuke-cad-viewport-widget'): Harness {
    const store = new FakeDocumentStore();
    const state = new FakeStateManager();
    const shell = new FakeShell(activeWidgetId !== undefined ? { id: activeWidgetId } : undefined);
    const service = new NukeCadUiContextService(store as unknown as CadDocumentStore, state as unknown as NukeCadStateManager, shell);
    return { service, store, state, shell };
}

describe('cadUiSurfaceForWidgetId', () => {
    it('maps every CAD widget family and ignores other domains', () => {
        expect(cadUiSurfaceForWidgetId('nuke-cad-viewport-widget')).toBe('viewport');
        expect(cadUiSurfaceForWidgetId('nuke-cad-outline-panel-widget')).toBe('outline');
        expect(cadUiSurfaceForWidgetId('nuke-cad-feature-tree-widget')).toBe('feature-tree');
        expect(cadUiSurfaceForWidgetId('nuke-cad-drawing-widget')).toBe('drawing');
        expect(cadUiSurfaceForWidgetId('festim-dashboard')).toBeUndefined();
        expect(cadUiSurfaceForWidgetId(undefined)).toBeUndefined();
    });

    it('maps the build lifecycle onto the neutral run-state vocabulary', () => {
        expect(cadRunStateForBuildStatus('idle')).toBe('idle');
        expect(cadRunStateForBuildStatus('building')).toBe('running');
        expect(cadRunStateForBuildStatus('succeeded')).toBe('succeeded');
        expect(cadRunStateForBuildStatus('failed')).toBe('failed');
        expect(cadRunStateForBuildStatus(undefined)).toBeUndefined();
    });
});

describe('NukeCadUiContextService', () => {
    it('publishes a saved script model, build counts, and the active tab', () => {
        const harness = createHarness();
        harness.state.emitModel({
            scriptPath: '/workspace/model.py',
            result: {
                success: true,
                solidCount: 2,
                faceCount: 8,
                regionManifest: { version: 1, volumes: [{ selector: 'fuel' }, { selector: 'clad' }], surfaces: [] }
            }
        });

        const snapshot = harness.service.getSnapshot();
        expect(snapshot.activeDocument).toEqual({ kind: 'nuke-cad', path: '/workspace/model.py' });
        expect(snapshot.activeTab).toEqual({ id: 'viewport', label: 'Viewport' });
        expect(snapshot.buildStatus).toBe('succeeded');
        expect(snapshot.counts).toEqual({ solids: 2, faces: 8, regions: 2 });
    });

    it('publishes a dirty GUI document with its file path and bounded selection labels', () => {
        const harness = createHarness('nuke-cad-outline-panel-widget');
        harness.store.document = DOCUMENT;
        harness.store.hasDocument = true;
        harness.store.uri = 'file:///workspace/part.nuke-cad';
        harness.store.dirty = true;
        harness.store.selection = { selectedBodyId: 'body-1', selectedFeatureId: 'feature-1' };
        harness.state.solidSummaries = SUMMARIES;
        harness.store.emit();

        const snapshot = harness.service.getSnapshot();
        expect(snapshot.activeDocument).toEqual({ kind: 'nuke-cad', path: '/workspace/part.nuke-cad', dirty: true });
        expect(snapshot.activeTab).toEqual({ id: 'outline', label: 'Model Outline' });
        expect(snapshot.selection).toEqual([
            { kind: 'feature', id: 'feature-1', label: 'Coolant hole' },
            { kind: 'body', id: 'body-1', label: 'Fuel' }
        ]);
        expect(snapshot.activePath).toBe('cad://feature/feature-1');
    });

    it('omits the path for an unsaved GUI document instead of reusing an old script path', () => {
        const harness = createHarness();
        harness.state.emitModel({ scriptPath: '/workspace/old.py', result: { success: true, solidCount: 1 } });
        harness.store.document = DOCUMENT;
        harness.store.hasDocument = true;
        harness.store.dirty = true;
        harness.store.emit();

        const snapshot = harness.service.getSnapshot();
        expect(snapshot.activeDocument).toEqual({ kind: 'nuke-cad', dirty: true });
        expect(snapshot.activeTab).toEqual({ id: 'viewport', label: 'Viewport' });
    });

    it('prefers a newly loaded script model over a retained GUI document', () => {
        const harness = createHarness();
        harness.store.document = DOCUMENT;
        harness.store.hasDocument = true;
        harness.store.uri = 'file:///workspace/old.nuke-cad';
        harness.store.selection = { selectedFeatureId: 'feature-1' };
        harness.state.emitModel({ scriptPath: '/workspace/new.py', result: { success: true, solidCount: 1 } });

        const snapshot = harness.service.getSnapshot();
        expect(snapshot.activeDocument).toEqual({ kind: 'nuke-cad', path: '/workspace/new.py' });
        expect(snapshot.selection).toBeUndefined();
        expect(snapshot.activePath).toBeUndefined();
    });

    it('publishes solid and face selections with bounded metadata', () => {
        const harness = createHarness();
        harness.store.document = DOCUMENT;
        harness.store.hasDocument = true;
        harness.store.uri = 'file:///workspace/part.nuke-cad';
        harness.state.solidSummaries = SUMMARIES;
        harness.state.emitSelection({ solidId: 1, faceId: 3, solidIds: [1, 2] });

        const snapshot = harness.service.getSnapshot();
        expect(snapshot.selection).toEqual([
            { kind: 'solid', id: 1, label: 'Fuel', metadata: { bodyId: 'body-1' } },
            { kind: 'face', id: 3, metadata: { solidId: 1 } },
            { kind: 'solid', id: 2, label: 'Clad', metadata: { bodyId: 'body-2' } }
        ]);
        expect(snapshot.activePath).toBe('cad://solid/1/face/3');
    });

    it('caps selection at 20 entries, deduplicates ids, and sanitizes metadata', () => {
        const harness = createHarness();
        const entries = Array.from({ length: 25 }, (_, index) => ({
            kind: 'solid',
            id: index + 1,
            label: `Solid ${index + 1}`,
            metadata: { index, nested: { no: true } } as unknown as Record<string, string | number | boolean>
        }));

        harness.service.setSelection([...entries, entries[0]]);

        const selection = harness.service.getSnapshot().selection ?? [];
        expect(selection).toHaveLength(20);
        expect(selection[0]).toEqual({ kind: 'solid', id: 1, label: 'Solid 1', metadata: { index: 0 } });
        expect(selection[19]).toEqual({ kind: 'solid', id: 20, label: 'Solid 20', metadata: { index: 19 } });
    });

    it('keeps building across a model change and accepts the terminal status', () => {
        const harness = createHarness();
        harness.state.emitModel({ scriptPath: '/workspace/model.py', result: { success: true, solidCount: 1 } });
        expect(harness.service.getSnapshot().buildStatus).toBe('succeeded');

        harness.service.setBuildStatus('building');
        harness.state.emitModel({ scriptPath: '/workspace/model.py', result: { success: true, solidCount: 2 } });
        expect(harness.service.getSnapshot().buildStatus).toBe('building');

        harness.service.setBuildStatus('failed');
        expect(harness.service.getSnapshot().buildStatus).toBe('failed');
    });

    it('derives the focused path from the active surface owner', () => {
        const geometry: CadSelection = { solidId: 4 };
        const document: DocumentSelection = { selectedFeatureId: 'feature-1' };
        expect(buildNukeCadActivePath('viewport', geometry, document)).toBe('cad://solid/4');
        expect(buildNukeCadActivePath('outline', geometry, document)).toBe('cad://solid/4');
        expect(buildNukeCadActivePath('feature-tree', geometry, document)).toBe('cad://feature/feature-1');
        expect(buildNukeCadActivePath(undefined, geometry, document)).toBe('cad://solid/4');
        expect(buildNukeCadActivePath(undefined, {}, {})).toBeUndefined();
        expect(buildNukeCadUiSelection(geometry, document, [], DOCUMENT)?.some((entry) => entry.kind === 'feature')).toBe(true);
    });

    it('stops publishing after disposal', () => {
        const harness = createHarness();
        harness.state.emitModel({ scriptPath: '/workspace/model.py', result: { success: true, solidCount: 1 } });
        const before = harness.service.getSnapshot();

        harness.service.dispose();
        harness.store.uri = 'file:///workspace/changed.nuke-cad';
        harness.store.hasDocument = true;
        harness.store.emit();

        expect(harness.service.getSnapshot()).toBe(before);
    });
});
