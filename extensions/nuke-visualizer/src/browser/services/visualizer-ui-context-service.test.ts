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

import { describe, expect, it, vi } from 'vitest';
import { Emitter } from '@theia/core/lib/common/event';
import type { ApplicationShell } from '@theia/core/lib/browser';
import {
    VIZ_UI_MAX_PROBE_POINTS,
    VIZ_UI_MAX_PROBE_SAMPLES,
    VIZ_UI_MAX_SELECTION,
    VIZ_UI_MAX_STRING,
    VisualizerUiContextService
} from './visualizer-ui-context-service';

interface FakeSurface {
    id: string;
    title?: { label?: string };
    getViewerSettingsSnapshot?: () => unknown;
    getViewerState?: () => unknown;
    getProbeSummary?: () => unknown;
    getComparisonView?: () => { sessionId: string; label: string } | undefined;
    joinComparison?: () => void;
    leaveComparison?: () => void;
    syncComparisonCamera?: () => void;
    applyViewerSettings?: () => void;
}

interface FakeShell {
    activeWidget?: FakeSurface;
    currentWidget?: FakeSurface;
    getWidgets: () => FakeSurface[];
    readonly activeEmitter: Emitter<unknown>;
    readonly currentEmitter: Emitter<unknown>;
}

function createShell(active: FakeSurface | undefined, widgets: FakeSurface[] = active ? [active] : []): FakeShell {
    const activeEmitter = new Emitter<unknown>();
    const currentEmitter = new Emitter<unknown>();
    return {
        activeWidget: active,
        currentWidget: active,
        getWidgets: () => widgets,
        activeEmitter,
        currentEmitter
    };
}

function asShell(shell: FakeShell): ApplicationShell {
    return {
        get activeWidget() {
            return shell.activeWidget;
        },
        get currentWidget() {
            return shell.currentWidget;
        },
        getWidgets: () => shell.getWidgets(),
        onDidChangeActiveWidget: shell.activeEmitter.event,
        onDidChangeCurrentWidget: shell.currentEmitter.event
    } as unknown as ApplicationShell;
}

function viewerSurface(
    options: {
        snapshot?: unknown;
        state?: unknown;
        probe?: unknown;
        comparison?: { sessionId: string; label: string };
    } = {}
): FakeSurface {
    return {
        id: 'native-vtk-viewer-widget',
        title: { label: 'VTK Viewer' },
        getViewerSettingsSnapshot: () => options.snapshot,
        getViewerState: () => options.state,
        getProbeSummary: () => options.probe,
        getComparisonView: () => options.comparison,
        joinComparison: () => undefined,
        leaveComparison: () => undefined,
        syncComparisonCamera: () => undefined,
        applyViewerSettings: () => undefined
    };
}

function snapshot(colorBy: string = 'Cell: flux'): unknown {
    return {
        widgetId: 'native-vtk-viewer-widget',
        title: 'VTK Viewer',
        hasDataset: true,
        colorBy: {
            value: colorBy,
            options: [
                { value: 'Solid Color', label: 'Solid Color' },
                { value: 'Cell: flux', label: 'Cell: flux' }
            ]
        }
    };
}

describe('VisualizerUiContextService', () => {
    it('publishes the active dataset, tab, path, field, and selection', () => {
        const surface = viewerSurface({
            snapshot: snapshot(),
            state: { camera: { position: [1.123456789, 2, 3], target: [0, 0, 0] } },
            probe: {
                pointCount: 3,
                lastPoint: { array: 'flux', value: 1.2 },
                line: { array: 'flux', samples: 2, min: 1, max: 2 }
            }
        });
        const shell = createShell(surface);
        const service = new VisualizerUiContextService(
            asShell(shell),
            () => ['/workspace'],
            () => '/workspace/statepoint.100.h5'
        );

        const context = service.getContext();

        expect(context).toEqual({
            activeDataset: '/workspace/statepoint.100.h5',
            activeTab: { id: 'native-vtk-viewer-widget', label: 'VTK Viewer' },
            activePath: 'viz://viewer/native-vtk-viewer-widget',
            selection: [{ kind: 'field', id: 'flux', label: 'Cell: flux' }],
            activeField: 'Cell: flux',
            camera: { position: [1.123457, 2, 3], target: [0, 0, 0] },
            probe: {
                pointCount: 3,
                lastPoint: { array: 'flux', value: 1.2 },
                line: { array: 'flux', samples: 2, min: 1, max: 2 }
            }
        });
        service.dispose();
    });

    it('keeps an externally published tally selection on the statepoint viewer', () => {
        const surface: FakeSurface = { id: 'openmc-statepoint-viewer-widget', title: { label: 'OpenMC Statepoint Viewer' } };
        const shell = createShell(surface);
        const service = new VisualizerUiContextService(asShell(shell));
        service.setSelection([
            { kind: 'tally', id: 1, label: 'Tally 1 (flux)' },
            { kind: 'score', id: 'flux' }
        ]);

        const context = service.getContext();

        expect(context.activeTab).toEqual({ id: 'openmc-statepoint-viewer-widget', label: 'OpenMC Statepoint Viewer' });
        expect(context.activePath).toBe('viz://statepoint/openmc-statepoint-viewer-widget');
        expect(context.selection).toEqual([
            { kind: 'tally', id: 1, label: 'Tally 1 (flux)' },
            { kind: 'score', id: 'flux' }
        ]);
        expect(context.activeField).toBeUndefined();
        service.dispose();
    });

    it('publishes the comparison pane count and active pane label', () => {
        const active = viewerSurface({
            snapshot: snapshot(),
            comparison: { sessionId: 'session-a', label: 'A' }
        });
        const peer = viewerSurface({ comparison: { sessionId: 'session-a', label: 'B' } });
        const unrelated = viewerSurface({ comparison: { sessionId: 'session-b', label: 'A' } });
        const shell = createShell(active, [active, peer, unrelated]);
        const service = new VisualizerUiContextService(asShell(shell));

        expect(service.getContext().comparison).toEqual({ paneCount: 2, activePane: 'A' });
        service.dispose();
    });

    it('bounds selections, labels, probe counts, and comparison panes', () => {
        const shell = createShell({ id: 'openmc-statepoint-viewer-widget' });
        const service = new VisualizerUiContextService(asShell(shell));
        service.setSelection(
            Array.from({ length: VIZ_UI_MAX_SELECTION + 5 }, (_, index) => ({
                kind: 'tally',
                id: index,
                label: 'x'.repeat(VIZ_UI_MAX_STRING + 20)
            }))
        );
        const selection = service.read().selection ?? [];

        expect(selection).toHaveLength(VIZ_UI_MAX_SELECTION);
        expect(selection[0].label).toHaveLength(VIZ_UI_MAX_STRING);

        service.update({
            probe: {
                pointCount: 10_000,
                lastPoint: { array: 'flux', value: Number.NaN },
                line: { array: 'flux', samples: 50_000, min: 1, max: 2 }
            },
            comparison: { paneCount: 9, activePane: 'A'.repeat(40) }
        });
        const context = service.read();

        expect(context.probe?.pointCount).toBe(VIZ_UI_MAX_PROBE_POINTS);
        expect(context.probe?.line?.samples).toBe(VIZ_UI_MAX_PROBE_SAMPLES);
        expect(context.probe?.lastPoint).toBeUndefined();
        expect(context.comparison).toEqual({ paneCount: 4, activePane: 'A'.repeat(16) });
        service.dispose();
    });

    it('drops duplicate and malformed selection entries', () => {
        const service = new VisualizerUiContextService();
        service.update({
            selection: [
                { kind: 'tally', id: 1, label: 'one' },
                { kind: 'tally', id: 1, label: 'duplicate' },
                { kind: '', id: 2 },
                { kind: 'score', id: Number.NaN },
                { kind: 'score', id: 'flux' }
            ]
        });

        expect(service.read().selection).toEqual([
            { kind: 'tally', id: 1, label: 'one' },
            { kind: 'score', id: 'flux' }
        ]);
        service.dispose();
    });

    it('merges, clears, and ignores unchanged updates', () => {
        const service = new VisualizerUiContextService();
        const listener = vi.fn();
        service.onDidChange(listener);

        service.update({ activeDataset: '/workspace/a.vtk' });
        service.update({ activeField: 'flux' });
        expect(service.read()).toMatchObject({ activeDataset: '/workspace/a.vtk', activeField: 'flux' });
        expect(listener).toHaveBeenCalledTimes(2);

        service.update({ activeField: 'flux' });
        expect(listener).toHaveBeenCalledTimes(2);

        service.clear(['activeField']);
        expect(service.read().activeField).toBeUndefined();
        expect(listener).toHaveBeenCalledTimes(3);

        service.update({ selection: [{ kind: 'tally', id: 1 }] });
        service.setSelection([]);
        expect(service.read().selection).toBeUndefined();
        service.dispose();
    });

    it('restricts the dataset to the workspace when roots are known', () => {
        const surface = viewerSurface({ snapshot: snapshot() });
        const shell = createShell(surface);
        const service = new VisualizerUiContextService(
            asShell(shell),
            () => ['/workspace'],
            () => '/elsewhere/statepoint.100.h5'
        );

        expect(service.getContext().activeDataset).toBeUndefined();

        service.update({ activeDataset: '/workspace/sub/statepoint.100.h5' });
        expect(service.read().activeDataset).toBe('/workspace/sub/statepoint.100.h5');
        service.dispose();
    });

    it('clears view fields when no visualizer surface is active', () => {
        const surface = viewerSurface({ snapshot: snapshot() });
        const shell = createShell(surface);
        const service = new VisualizerUiContextService(asShell(shell), () => ['/workspace']);
        expect(service.getContext().activeField).toBe('Cell: flux');

        shell.activeWidget = undefined;
        shell.currentWidget = undefined;
        const context = service.getContext();

        expect(context.activeTab).toBeUndefined();
        expect(context.activePath).toBeUndefined();
        expect(context.activeField).toBeUndefined();
        expect(context.selection).toBeUndefined();
        service.dispose();
    });

    it('refreshes on shell changes and stops after disposal', () => {
        const first = viewerSurface({ snapshot: snapshot('Point: temperature') });
        const second = viewerSurface({ snapshot: snapshot('Cell: flux') });
        const shell = createShell(first, [first, second]);
        const service = new VisualizerUiContextService(asShell(shell));
        const listener = vi.fn();
        service.onDidChange(listener);

        expect(service.getContext().activeField).toBe('Point: temperature');

        shell.activeWidget = second;
        shell.currentWidget = second;
        shell.activeEmitter.fire(undefined);
        expect(service.getContext().activeField).toBe('Cell: flux');

        const fireCount = listener.mock.calls.length;
        service.dispose();
        shell.activeWidget = first;
        shell.activeEmitter.fire(undefined);
        service.update({ activeField: 'ignored' });

        expect(listener).toHaveBeenCalledTimes(fireCount);
        expect(service.read().activeField).toBe('Cell: flux');
    });

    it('omits malformed camera and probe values', () => {
        const surface = viewerSurface({
            snapshot: snapshot(),
            state: { camera: { position: [1, Number.NaN, 3], target: [1e20, 0, 0] } },
            probe: { pointCount: 0 }
        });
        const service = new VisualizerUiContextService(asShell(createShell(surface)));

        const context = service.getContext();

        expect(context.camera).toBeUndefined();
        expect(context.probe).toBeUndefined();
        service.dispose();
    });
});
