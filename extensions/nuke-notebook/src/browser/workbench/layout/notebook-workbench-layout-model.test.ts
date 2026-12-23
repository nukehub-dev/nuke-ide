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

import { describe, expect, it } from 'vitest';
import {
    WORKBENCH_LAYOUT_LIMITS,
    createDefaultWorkbenchLayoutState,
    deriveWorkbenchLayout,
    reduceWorkbenchLayout,
    resolveMaxPaneWidth,
    resolvePersistedWorkbenchLayout,
    resolveResponsiveMode,
    toPersistedWorkbenchLayout
} from './notebook-workbench-layout-model';
import type { WorkbenchLayoutAction, WorkbenchLayoutState } from './notebook-workbench-layout-model';
import { WorkbenchLayoutController, loadPersistedWorkbenchLayout } from './notebook-workbench-layout-controller';
import type { LayoutStorage } from './notebook-workbench-layout-controller';

function apply(state: WorkbenchLayoutState, ...actions: WorkbenchLayoutAction[]): WorkbenchLayoutState {
    return actions.reduce((current, action) => reduceWorkbenchLayout(current, action), state);
}

function atWidth(width: number): WorkbenchLayoutState {
    return apply(createDefaultWorkbenchLayoutState(), { type: 'set-editor-width', width });
}

function memoryStorage(initial?: string): LayoutStorage & { value?: string } {
    return {
        value: initial,
        getItem() {
            return this.value ?? null;
        },
        setItem(_key: string, value: string) {
            this.value = value;
        }
    };
}

describe('workbench layout responsive policy', () => {
    it('shows both panes inline at desktop width with the reference proportions', () => {
        const state = atWidth(1272);
        const layout = deriveWorkbenchLayout(state);
        expect(layout.mode).toBe('wide');
        expect(layout.outlineMode).toBe('inline');
        expect(layout.inspectorMode).toBe('inline');
        expect(layout.outlineWidth).toBe(208);
        expect(layout.inspectorWidth).toBe(284);
        expect(layout.centerWidth).toBe(780);
        expect(layout.canResizeOutline).toBe(true);
        expect(layout.canResizeInspector).toBe(true);
    });

    it('starts both panes requested by default', () => {
        const state = createDefaultWorkbenchLayoutState();
        expect(state.outlineRequested).toBe(true);
        expect(state.inspectorRequested).toBe(true);
        expect(state.activeInspectorTab).toBe('session');
    });

    it('reserves at least 600px for the center when both panes are requested', () => {
        const state = apply(
            atWidth(WORKBENCH_LAYOUT_LIMITS.wideBreakpoint),
            { type: 'reset-width', pane: 'outline' },
            { type: 'begin-resize', pane: 'outline' },
            { type: 'preview-resize', pane: 'outline', width: 280 },
            { type: 'commit-resize', pane: 'outline' },
            { type: 'begin-resize', pane: 'inspector' },
            { type: 'preview-resize', pane: 'inspector', width: 340 },
            { type: 'commit-resize', pane: 'inspector' }
        );
        const layout = deriveWorkbenchLayout(state);
        expect(layout.centerWidth).toBeGreaterThanOrEqual(600);
        expect(layout.outlineWidth + layout.inspectorWidth).toBeLessThanOrEqual(1120 - 600);
    });

    it('keeps one inline pane in medium widths and prefers the last opened pane', () => {
        let state = atWidth(900);
        let layout = deriveWorkbenchLayout(state);
        expect(layout.mode).toBe('medium');
        expect(layout.outlineMode).toBe('inline');
        expect(layout.inspectorMode).toBe('hidden');
        expect(layout.centerWidth).toBeGreaterThanOrEqual(520);

        state = apply(state, { type: 'open-pane', pane: 'inspector' });
        layout = deriveWorkbenchLayout(state);
        expect(layout.outlineMode).toBe('hidden');
        expect(layout.inspectorMode).toBe('inline');
        expect(state.outlineRequested).toBe(true);
        expect(layout.inspectorVisible).toBe(true);
        expect(layout.centerWidth).toBeGreaterThanOrEqual(520);

        // Returning to a wide editor restores both requested panes.
        state = apply(state, { type: 'set-editor-width', width: 1272 });
        layout = deriveWorkbenchLayout(state);
        expect(layout.outlineMode).toBe('inline');
        expect(layout.inspectorMode).toBe('inline');
    });

    it('uses dismissible overlay sheets below 800px without mutating wide intent', () => {
        let state = atWidth(720);
        let layout = deriveWorkbenchLayout(state);
        expect(layout.mode).toBe('narrow');
        expect(layout.outlineMode).toBe('hidden');
        expect(layout.inspectorMode).toBe('hidden');
        expect(layout.centerWidth).toBe(720);

        state = apply(state, { type: 'toggle-pane', pane: 'outline' });
        layout = deriveWorkbenchLayout(state);
        expect(layout.outlineMode).toBe('sheet');
        expect(layout.inspectorMode).toBe('hidden');
        expect(layout.centerWidth).toBe(720);
        expect(layout.sheetFullWidth).toBe(false);

        state = apply(state, { type: 'open-pane', pane: 'inspector' });
        layout = deriveWorkbenchLayout(state);
        expect(layout.outlineMode).toBe('hidden');
        expect(layout.inspectorMode).toBe('sheet');

        state = apply(state, { type: 'toggle-pane', pane: 'inspector' });
        layout = deriveWorkbenchLayout(state);
        expect(layout.inspectorMode).toBe('hidden');

        state = apply(state, { type: 'set-editor-width', width: 1272 });
        layout = deriveWorkbenchLayout(state);
        expect(layout.outlineMode).toBe('inline');
        expect(layout.inspectorMode).toBe('inline');
    });

    it('uses a full-width panel below 480px with a labelled close affordance', () => {
        let state = atWidth(360);
        let layout = deriveWorkbenchLayout(state);
        expect(layout.mode).toBe('compact');
        expect(layout.outlineVisible).toBe(false);
        state = apply(state, { type: 'open-pane', pane: 'inspector' });
        layout = deriveWorkbenchLayout(state);
        expect(layout.inspectorMode).toBe('sheet');
        expect(layout.sheetFullWidth).toBe(true);
        expect(layout.outlineWidth).toBe(0);
    });

    it('ignores a mixed editor width transition transient sheet', () => {
        let state = apply(atWidth(1272), { type: 'set-editor-width', width: 720 }, { type: 'open-pane', pane: 'outline' });
        expect(deriveWorkbenchLayout(state).outlineMode).toBe('sheet');
        state = apply(state, { type: 'set-editor-width', width: 1272 });
        const layout = deriveWorkbenchLayout(state);
        expect(layout.outlineMode).toBe('inline');
        expect(layout.inspectorMode).toBe('inline');
        expect(state.sheetPane).toBeUndefined();
    });

    it('preserves a user-closed pane across a resize', () => {
        let state = apply(atWidth(1272), { type: 'close-pane', pane: 'outline' });
        expect(deriveWorkbenchLayout(state).outlineMode).toBe('hidden');
        state = apply(state, { type: 'set-editor-width', width: 900 });
        expect(deriveWorkbenchLayout(state).outlineMode).toBe('hidden');
        expect(deriveWorkbenchLayout(state).inspectorMode).toBe('inline');
        state = apply(state, { type: 'set-editor-width', width: 1272 });
        expect(deriveWorkbenchLayout(state).outlineMode).toBe('hidden');
        expect(deriveWorkbenchLayout(state).inspectorMode).toBe('inline');
    });

    it('clamps widths, supports preview/cancel and double-click reset', () => {
        let state = apply(atWidth(1272), { type: 'begin-resize', pane: 'outline' });
        state = apply(state, { type: 'preview-resize', pane: 'outline', width: 9999 });
        const max = resolveMaxPaneWidth(state, 'outline');
        expect(deriveWorkbenchLayout(state).outlineWidth).toBe(max);
        expect(max).toBeLessThanOrEqual(280);
        state = apply(state, { type: 'cancel-resize' });
        expect(deriveWorkbenchLayout(state).outlineWidth).toBe(208);
        state = apply(state, { type: 'reset-width', pane: 'outline' });
        expect(deriveWorkbenchLayout(state).outlineWidth).toBe(208);

        state = apply(atWidth(1272), { type: 'begin-resize', pane: 'inspector' });
        state = apply(state, { type: 'preview-resize', pane: 'inspector', width: 320 });
        expect(deriveWorkbenchLayout(state).inspectorWidth).toBe(320);
        state = apply(state, { type: 'commit-resize', pane: 'inspector' });
        expect(state.inspectorWidth).toBe(320);
        expect(state.resizing).toBeUndefined();
    });

    it('does not allow browser-like keyboard resize beyond the center minimum', () => {
        const state = atWidth(1024);
        const max = resolveMaxPaneWidth(state, 'inspector');
        expect(max).toBe(340);
        const resized = apply(
            state,
            { type: 'begin-resize', pane: 'inspector' },
            { type: 'preview-resize', pane: 'inspector', width: 400 },
            { type: 'commit-resize', pane: 'inspector' }
        );
        expect(deriveWorkbenchLayout(resized).inspectorWidth).toBeLessThanOrEqual(340);
        expect(deriveWorkbenchLayout(resized).outlineWidth + deriveWorkbenchLayout(resized).inspectorWidth + 520).toBeLessThanOrEqual(1024);
    });

    it('resolves responsive mode boundaries deterministically', () => {
        expect(resolveResponsiveMode(1120)).toBe('wide');
        expect(resolveResponsiveMode(1119)).toBe('medium');
        expect(resolveResponsiveMode(800)).toBe('medium');
        expect(resolveResponsiveMode(799)).toBe('narrow');
        expect(resolveResponsiveMode(480)).toBe('narrow');
        expect(resolveResponsiveMode(479)).toBe('compact');
    });
});

describe('workbench layout persistence and controller', () => {
    it('persists only safe layout preferences with clamped values', () => {
        const state = apply(
            atWidth(1272),
            { type: 'close-pane', pane: 'inspector' },
            { type: 'open-pane', pane: 'inspector' },
            { type: 'set-active-inspector-tab', tab: 'pins' },
            { type: 'begin-resize', pane: 'outline' },
            { type: 'preview-resize', pane: 'outline', width: 240 },
            { type: 'commit-resize', pane: 'outline' }
        );
        const persisted = toPersistedWorkbenchLayout(state);
        expect(persisted).toEqual({
            outlineRequested: true,
            inspectorRequested: true,
            outlineWidth: 240,
            inspectorWidth: 284,
            activeInspectorTab: 'pins',
            lastOpenedPane: 'inspector'
        });
        expect(JSON.stringify(persisted)).not.toContain('cellHandle');
        expect(JSON.stringify(persisted)).not.toContain('file://');
        const variablesState = apply(state, { type: 'set-active-inspector-tab', tab: 'variables' });
        expect(toPersistedWorkbenchLayout(variablesState).activeInspectorTab).toBe('variables');
        expect(resolvePersistedWorkbenchLayout(toPersistedWorkbenchLayout(variablesState)).activeInspectorTab).toBe('variables');
    });

    it('rejects malformed persisted payloads and clamps out-of-range widths', () => {
        expect(resolvePersistedWorkbenchLayout(null)).toMatchObject({ outlineRequested: true, inspectorRequested: true });
        expect(resolvePersistedWorkbenchLayout([])).toMatchObject({ outlineRequested: true, inspectorRequested: true });
        expect(
            resolvePersistedWorkbenchLayout({
                outlineRequested: false,
                inspectorWidth: 999,
                outlineWidth: -5,
                activeInspectorTab: 'bogus',
                lastOpenedPane: 'bogus'
            })
        ).toMatchObject({
            outlineRequested: false,
            inspectorRequested: true,
            outlineWidth: WORKBENCH_LAYOUT_LIMITS.outline.defaultWidth,
            inspectorWidth: WORKBENCH_LAYOUT_LIMITS.inspector.maxWidth,
            activeInspectorTab: 'session',
            lastOpenedPane: 'outline'
        });
    });

    it('reads and writes through the storage adapter, failing closed on bad JSON', () => {
        const storage = memoryStorage('{broken');
        expect(loadPersistedWorkbenchLayout(storage)).toMatchObject({ outlineRequested: true, inspectorRequested: true });
        const controller = new WorkbenchLayoutController({ storage });
        controller.setEditorWidth(1272);
        controller.closePane('outline');
        const reloaded = loadPersistedWorkbenchLayout(storage);
        expect(reloaded.outlineRequested).toBe(false);
        expect(reloaded.inspectorRequested).toBe(true);
    });

    it('notifies subscribers only on state changes and disposes cleanly', () => {
        const controller = new WorkbenchLayoutController({ storage: null });
        let calls = 0;
        const unsubscribe = controller.subscribe(() => {
            calls += 1;
        });
        controller.setEditorWidth(1272);
        const afterWidth = calls;
        controller.setEditorWidth(1272);
        expect(calls).toBe(afterWidth);
        controller.togglePane('outline');
        expect(calls).toBe(afterWidth + 1);
        unsubscribe();
        controller.closePane('inspector');
        expect(calls).toBe(afterWidth + 1);
        controller.dispose();
        controller.togglePane('outline');
    });
});
