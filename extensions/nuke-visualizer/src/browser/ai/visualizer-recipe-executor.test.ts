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
import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityContextService,
    NukeCapabilityRegistry,
    NukeCapabilityResult
} from 'nuke-core/lib/common/nuke-capability-protocol';
import type { ViewerSettingsSnapshot } from '../viewer-settings/viewer-settings-model';
import { VisualizerRecipeExecutor, type VizRecipeComparisonHost } from './visualizer-recipe-executor';

interface FakeViewer {
    id: string;
    isDisposed: boolean;
    applyViewerSettings: ReturnType<typeof vi.fn>;
    fitView: ReturnType<typeof vi.fn>;
    snapViewerTo: ReturnType<typeof vi.fn>;
    openProbeTool: ReturnType<typeof vi.fn>;
    getViewerSettingsSnapshot: () => ViewerSettingsSnapshot | undefined;
    getViewerState: () => unknown;
}

function settings(overrides: Partial<ViewerSettingsSnapshot> = {}): ViewerSettingsSnapshot {
    return {
        widgetId: 'native-vtk-viewer-widget',
        title: 'VTK Viewer',
        hasDataset: true,
        colorBy: {
            value: 'Solid Color',
            options: [
                { value: 'Solid Color', label: 'Solid Color' },
                { value: 'Cell: flux', label: 'Cell: flux' },
                { value: 'Point: temperature', label: 'Point: temperature' }
            ]
        },
        colormap: {
            value: 'viridis',
            options: ['viridis', 'plasma'],
            disabled: false,
            invert: false,
            logScale: { value: false, disabled: false }
        },
        clip: {
            state: {
                X: { enabled: false, fraction: 0.5, invert: false },
                Y: { enabled: true, fraction: 0.25, invert: true },
                Z: { enabled: false, fraction: 0.75, invert: false }
            },
            tab: 'X',
            caps: true
        },
        ...overrides
    };
}

function createViewer(snapshot: ViewerSettingsSnapshot | undefined = settings()): FakeViewer {
    return {
        id: 'native-vtk-viewer-widget',
        isDisposed: false,
        applyViewerSettings: vi.fn(),
        fitView: vi.fn(),
        snapViewerTo: vi.fn(),
        openProbeTool: vi.fn(),
        getViewerSettingsSnapshot: () => snapshot,
        getViewerState: () => undefined
    };
}

function createShell(viewer?: FakeViewer): ApplicationShell {
    return {
        activeWidget: viewer,
        currentWidget: viewer,
        getWidgets: () => (viewer === undefined ? [] : [viewer])
    } as unknown as ApplicationShell;
}

function capability(
    id: string,
    invoke: (input: unknown, context: NukeCapabilityContext) => Promise<NukeCapabilityResult>,
    overrides: Partial<NukeCapability> = {}
): NukeCapability {
    return {
        id,
        title: id,
        description: id,
        category: ['Visualizer'],
        inputSchema: { type: 'object', properties: {} },
        risk: 'read',
        invoke,
        ...overrides
    };
}

function createRegistry(capabilities: NukeCapability[] = []): {
    readonly registry: NukeCapabilityRegistry;
    readonly get: ReturnType<typeof vi.fn>;
} {
    const byId = new Map(capabilities.map((entry) => [entry.id, entry] as const));
    const change = new Emitter<void>();
    const get = vi.fn((id: string) => byId.get(id));
    return {
        registry: {
            register: vi.fn(),
            get,
            getAll: () => [...byId.values()],
            getEnabled: () => [...byId.values()],
            ready: Promise.resolve(),
            onDidChange: change.event
        } as unknown as NukeCapabilityRegistry,
        get
    };
}

function contextService(roots: string[] = ['/workspace']): NukeCapabilityContextService {
    return {
        getContext: async () => ({ workspaceRoots: roots }),
        onDidChangeContext: new Emitter<void>().event
    } as unknown as NukeCapabilityContextService;
}

function executor(
    shell: ApplicationShell,
    capabilities: NukeCapabilityRegistry = createRegistry().registry,
    comparison?: VizRecipeComparisonHost
): VisualizerRecipeExecutor {
    return new VisualizerRecipeExecutor(shell, capabilities, contextService(), comparison);
}

function recipe(steps: unknown[]): { steps: unknown[] } {
    return { steps };
}

describe('VisualizerRecipeExecutor view steps', () => {
    it('applies color-by, camera, clip, and probe without confirmation', async () => {
        const viewer = createViewer();
        const result = await executor(createShell(viewer)).execute(
            recipe([
                { kind: 'colorBy', field: 'flux', palette: 'plasma' },
                { kind: 'camera', preset: 'top', fit: true },
                { kind: 'clip', axis: 'x', position: 0.8, invert: true },
                { kind: 'probe' }
            ])
        );

        expect(result.ok).toBe(true);
        expect(result.steps.map((step) => step.status)).toEqual(['applied', 'applied', 'applied', 'applied']);
        expect(viewer.applyViewerSettings).toHaveBeenNthCalledWith(1, { colorBy: 'Cell: flux', colormap: 'plasma' });
        expect(viewer.fitView).toHaveBeenCalledTimes(1);
        expect(viewer.snapViewerTo).toHaveBeenCalledWith([0, 1, 0]);
        expect(viewer.applyViewerSettings).toHaveBeenNthCalledWith(2, {
            clip: {
                X: { enabled: true, fraction: 0.8, invert: true },
                Y: { enabled: true, fraction: 0.25, invert: true },
                Z: { enabled: false, fraction: 0.75, invert: false }
            },
            clipTab: 'X'
        });
        expect(viewer.openProbeTool).toHaveBeenCalledTimes(1);
    });

    it('resolves an exact color-by value and a palette-free field', async () => {
        const viewer = createViewer();
        const result = await executor(createShell(viewer)).execute(recipe([{ kind: 'colorBy', field: 'Point: temperature' }]));

        expect(result.steps[0].status).toBe('applied');
        expect(viewer.applyViewerSettings).toHaveBeenCalledWith({ colorBy: 'Point: temperature' });
    });

    it('fails a color-by field the active viewer does not expose', async () => {
        const viewer = createViewer();
        const result = await executor(createShell(viewer)).execute(recipe([{ kind: 'colorBy', field: 'missing' }]));

        expect(result.ok).toBe(false);
        expect(result.steps[0]).toMatchObject({ status: 'failed' });
        expect(result.steps[0].message).toContain("Field 'missing' is not available");
        expect(viewer.applyViewerSettings).not.toHaveBeenCalled();
    });

    it('fails a color-by when no 3D viewer or dataset is active', async () => {
        const noViewer = await executor(createShell()).execute(recipe([{ kind: 'colorBy', field: 'flux' }]));
        expect(noViewer.steps[0]).toMatchObject({
            status: 'failed',
            message: 'Open a 3D viewer before applying a color-by step.'
        });

        const viewer = createViewer(settings({ hasDataset: false }));
        const noDataset = await executor(createShell(viewer)).execute(recipe([{ kind: 'colorBy', field: 'flux' }]));
        expect(noDataset.steps[0]).toMatchObject({
            status: 'failed',
            message: 'Load a dataset in the active viewer before applying a color-by step.'
        });
        const camera = await executor(createShell(viewer)).execute(recipe([{ kind: 'camera', fit: true }]));
        expect(camera.steps[0]).toMatchObject({
            status: 'failed',
            message: 'Load a dataset in the active viewer before applying a camera step.'
        });
        const clip = await executor(createShell(viewer)).execute(recipe([{ kind: 'clip', axis: 'x', position: 0.5 }]));
        expect(clip.steps[0]).toMatchObject({
            status: 'failed',
            message: 'Load a dataset in the active viewer before applying a clip step.'
        });
        const probe = await executor(createShell(viewer)).execute(recipe([{ kind: 'probe' }]));
        expect(probe.steps[0]).toMatchObject({
            status: 'failed',
            message: 'Load a dataset in the active viewer before opening the probe tool.'
        });
    });

    it('reports unsupported color-by, palette, camera, clip, and probe APIs truthfully', async () => {
        const noColorBy = createViewer(settings({ colorBy: undefined }));
        expect((await executor(createShell(noColorBy)).execute(recipe([{ kind: 'colorBy', field: 'flux' }]))).steps[0].status).toBe(
            'unsupported'
        );

        const badPalette = createViewer();
        const palette = await executor(createShell(badPalette)).execute(recipe([{ kind: 'colorBy', field: 'flux', palette: 'missing' }]));
        expect(palette.steps[0]).toMatchObject({ status: 'failed' });

        const noSnap = createViewer();
        noSnap.snapViewerTo = undefined as unknown as ReturnType<typeof vi.fn>;
        const camera = await executor(createShell(noSnap)).execute(recipe([{ kind: 'camera', preset: 'iso' }]));
        expect(camera.steps[0].status).toBe('unsupported');

        const noClip = createViewer(settings({ clip: undefined }));
        const clip = await executor(createShell(noClip)).execute(recipe([{ kind: 'clip', axis: 'x', position: 0.5 }]));
        expect(clip.steps[0].status).toBe('unsupported');

        const noProbe = createViewer();
        noProbe.openProbeTool = undefined as unknown as ReturnType<typeof vi.fn>;
        const probe = await executor(createShell(noProbe)).execute(recipe([{ kind: 'probe' }]));
        expect(probe.steps[0].status).toBe('unsupported');
    });

    it('never fakes a programmatic probe point', async () => {
        const viewer = createViewer();
        const result = await executor(createShell(viewer)).execute(recipe([{ kind: 'probe', point: [1, 2, 3] }]));

        expect(result.steps[0]).toMatchObject({ status: 'unsupported' });
        expect(result.steps[0].message).toContain('Programmatic point and line probes are not supported');
        expect(viewer.openProbeTool).not.toHaveBeenCalled();
    });
});

describe('VisualizerRecipeExecutor write steps', () => {
    function openCapability(invoke = vi.fn(async () => ({ ok: true, data: { opened: true } }) as NukeCapabilityResult)) {
        return { capability: capability('nuke.viz.openStatepoint', invoke, { risk: 'write', requiresConfirmation: true }), invoke };
    }

    it('requires confirmation before opening a statepoint', async () => {
        const { capability: open, invoke } = openCapability();
        const result = await executor(createShell(createViewer()), createRegistry([open]).registry).execute(
            recipe([{ kind: 'open', filePath: '/workspace/statepoint.100.h5' }])
        );

        expect(result.ok).toBe(false);
        expect(result.steps[0]).toMatchObject({ status: 'needs-confirmation' });
        expect(invoke).not.toHaveBeenCalled();
    });

    it('opens a statepoint only after the caller confirms', async () => {
        const { capability: open, invoke } = openCapability();
        const confirmWrite = vi.fn(async (_request: unknown) => true);
        const result = await executor(createShell(createViewer()), createRegistry([open]).registry).execute(
            recipe([{ kind: 'open', filePath: '/workspace/statepoint.100.h5' }]),
            { confirmWrite }
        );

        expect(confirmWrite).toHaveBeenCalledTimes(1);
        expect(confirmWrite.mock.calls[0][0]).toMatchObject({
            index: 0,
            step: { kind: 'open', filePath: '/workspace/statepoint.100.h5' },
            summary: { risk: 'confirmed-write' }
        });
        expect(invoke).toHaveBeenCalledWith({ filePath: '/workspace/statepoint.100.h5' }, { workspaceRoots: ['/workspace'] });
        expect(result.ok).toBe(true);
        expect(result.steps[0].status).toBe('applied');
    });

    it('skips a write step when confirmation is declined', async () => {
        const { capability: open, invoke } = openCapability();
        const result = await executor(createShell(createViewer()), createRegistry([open]).registry).execute(
            recipe([{ kind: 'open', filePath: '/workspace/statepoint.100.h5' }]),
            { confirmWrite: () => false }
        );

        expect(invoke).not.toHaveBeenCalled();
        expect(result.steps[0].status).toBe('skipped');
        expect(result.ok).toBe(true);
    });

    it('reports a missing open capability as unsupported', async () => {
        const result = await executor(createShell(createViewer())).execute(
            recipe([{ kind: 'open', filePath: '/workspace/statepoint.100.h5' }]),
            { confirmWrite: () => true }
        );

        expect(result.steps[0]).toMatchObject({ status: 'unsupported' });
    });

    it('delegates comparison to the comparison workspace after confirmation', async () => {
        const compareRecipeFiles = vi.fn(async () => ({ ok: true, paneCount: 2, message: 'Comparing 2 views.' }));
        const comparison: VizRecipeComparisonHost = { compareRecipeFiles };
        const result = await executor(createShell(createViewer()), createRegistry().registry, comparison).execute(
            recipe([{ kind: 'compare', files: ['/workspace/a.vtk', '/workspace/b.vtk'] }]),
            { confirmWrite: () => true }
        );

        expect(compareRecipeFiles).toHaveBeenCalledWith(['/workspace/a.vtk', '/workspace/b.vtk'], undefined);
        expect(result.steps[0]).toMatchObject({ status: 'applied', message: 'Comparing 2 views.' });
    });

    it('reports comparison failures and a missing comparison workspace', async () => {
        const comparison: VizRecipeComparisonHost = {
            compareRecipeFiles: async () => ({ ok: false, paneCount: 0, message: 'Opened 0 comparable viewers.' })
        };
        const failed = await executor(createShell(createViewer()), createRegistry().registry, comparison).execute(
            recipe([{ kind: 'compare', files: ['/workspace/a.vtk', '/workspace/b.vtk'] }]),
            { confirmWrite: () => true }
        );
        expect(failed.steps[0]).toMatchObject({ status: 'failed', message: 'Opened 0 comparable viewers.' });

        const unsupported = await executor(createShell(createViewer())).execute(
            recipe([{ kind: 'compare', files: ['/workspace/a.vtk', '/workspace/b.vtk'] }]),
            { confirmWrite: () => true }
        );
        expect(unsupported.steps[0].status).toBe('unsupported');
    });

    it('returns a truthful capture preview and never claims a saved file', async () => {
        const capture = capability(
            'nuke.viz.captureView',
            async () => ({
                ok: true,
                message: 'Captured the active DAGMC viewport.',
                preview: {
                    kind: 'image',
                    data: 'data:image/png;base64,c2NyZWVuc2hvdA==',
                    mimeType: 'image/png',
                    caption: 'Cutaway',
                    truthful: true,
                    limitations: ['Captures the visible viewport at the current camera and visibility state.']
                }
            }),
            { risk: 'read' }
        );
        const result = await executor(createShell(createViewer()), createRegistry([capture]).registry).execute(
            recipe([{ kind: 'capture', format: 'png', caption: 'Cutaway' }]),
            { confirmWrite: () => true }
        );

        expect(result.steps[0].status).toBe('applied');
        expect(result.steps[0].preview).toMatchObject({ truthful: true, caption: 'Cutaway' });
        expect(result.steps[0].message).toBe('Captured the active DAGMC viewport.');
        expect(result.steps[0].message).not.toContain('saved');
    });

    it('requires confirmation for capture and fails a preview-less capture', async () => {
        const capture = capability('nuke.viz.captureView', async () => ({ ok: true, message: 'Captured.' }));
        const noConfirm = await executor(createShell(createViewer()), createRegistry([capture]).registry).execute(
            recipe([{ kind: 'capture' }])
        );
        expect(noConfirm.steps[0].status).toBe('needs-confirmation');

        const noPreview = await executor(createShell(createViewer()), createRegistry([capture]).registry).execute(
            recipe([{ kind: 'capture' }]),
            { confirmWrite: () => true }
        );
        expect(noPreview.steps[0]).toMatchObject({ status: 'failed', message: 'Capture did not return an image preview.' });
    });
});

describe('VisualizerRecipeExecutor analysis', () => {
    it('diagnoses the loaded statepoint without returning raw arrays', async () => {
        const diagnose = capability('nuke.viz.diagnoseStatepoint', async () => ({
            ok: true,
            data: {
                file: '/workspace/statepoint.100.h5',
                batches: 50,
                nTallies: 2,
                tallyIds: [1, 2],
                issues: [{ severity: 'warning', code: 'few-batches' }]
            }
        }));
        const result = await executor(createShell(createViewer()), createRegistry([diagnose]).registry).execute(
            recipe([{ kind: 'analyze', mode: 'statepoint' }])
        );

        expect(result.steps[0]).toMatchObject({ status: 'applied' });
        expect(result.steps[0].message).toContain('statepoint.100.h5');
        expect(result.steps[0].message).toContain('2 tallies');
        expect(result.steps[0].message).toContain('1 finding');
        expect(JSON.stringify(result)).not.toContain('tallyIds');
        expect(JSON.stringify(result)).not.toContain('[1,2]');
    });

    it('requires explicit series inputs before invoking nuke.viz.analyzeTallySeries', async () => {
        const analyze = capability('nuke.viz.analyzeTallySeries', async () => ({
            ok: true,
            data: { tallyName: 'flux', steps: [{}, {}], warnings: [] }
        }));
        const executorWithSeries = executor(createShell(createViewer()), createRegistry([analyze]).registry);

        const unsupported = await executorWithSeries.execute(recipe([{ kind: 'analyze', mode: 'series' }]));
        expect(unsupported.steps[0]).toMatchObject({ status: 'unsupported' });

        const result = await executorWithSeries.execute(recipe([{ kind: 'analyze', mode: 'series', metric: 'flux' }]), {
            seriesAnalysis: {
                files: ['/workspace/statepoint.100.h5', '/workspace/statepoint.200.h5'],
                tallyId: 1,
                score: 'flux'
            }
        });

        expect(result.steps[0]).toMatchObject({ status: 'applied' });
        expect(result.steps[0].message).toContain('flux');
        expect(result.steps[0].message).toContain('2 steps');
    });

    it('falls back to the loaded statepoint and selected tally for a series step', async () => {
        const invoke = vi.fn(async () => ({
            ok: true,
            data: { tallyName: 'flux', steps: [{}], warnings: [] }
        }));
        const analyze = capability('nuke.viz.analyzeTallySeries', invoke);
        const context: NukeCapabilityContext = {
            workspaceRoots: ['/workspace'],
            activeDataset: '/workspace/statepoint.100.h5',
            selection: [
                { kind: 'tally', id: 3, label: 'Tally 3' },
                { kind: 'score', id: 'flux' }
            ]
        };
        const executorWithContext = new VisualizerRecipeExecutor(createShell(createViewer()), createRegistry([analyze]).registry, {
            getContext: async () => context,
            onDidChangeContext: new Emitter<void>().event
        } as unknown as NukeCapabilityContextService);

        const result = await executorWithContext.execute(recipe([{ kind: 'analyze', mode: 'series', metric: 'flux' }]));

        expect(invoke).toHaveBeenCalledWith({ files: ['/workspace/statepoint.100.h5'], tallyId: 3, score: 'flux' }, context);
        expect(result.steps[0].status).toBe('applied');
    });

    it('reports a missing analysis capability and invalid series input', async () => {
        const missing = await executor(createShell(createViewer())).execute(recipe([{ kind: 'analyze', mode: 'series' }]), {
            seriesAnalysis: { files: ['/workspace/a.h5'], tallyId: 1 }
        });
        expect(missing.steps[0].status).toBe('unsupported');

        const analyze = capability('nuke.viz.analyzeTallySeries', async () => ({ ok: true }));
        const invalid = await executor(createShell(createViewer()), createRegistry([analyze]).registry).execute(
            recipe([{ kind: 'analyze', mode: 'series' }]),
            { seriesAnalysis: { files: [], tallyId: 1 } }
        );
        expect(invalid.steps[0]).toMatchObject({ status: 'failed' });
    });
});

describe('VisualizerRecipeExecutor validation', () => {
    it('rejects an empty or unsafe recipe before touching the viewer', async () => {
        const viewer = createViewer();
        const result = await executor(createShell(viewer)).execute(recipe([]));
        expect(result.ok).toBe(false);
        expect(result.steps).toEqual([]);
        expect(viewer.applyViewerSettings).not.toHaveBeenCalled();

        const unsafe = await executor(createShell(viewer)).execute(recipe([{ kind: 'open', filePath: '/elsewhere/a.h5' }]), {
            confirmWrite: () => true
        });
        expect(unsafe.ok).toBe(false);
        expect(unsafe.steps).toEqual([]);
    });

    it('applies read steps while reporting an unconfirmed write step', async () => {
        const viewer = createViewer();
        const result = await executor(createShell(viewer)).execute(
            recipe([
                { kind: 'open', filePath: '/workspace/statepoint.100.h5' },
                { kind: 'colorBy', field: 'flux' }
            ])
        );

        expect(result.ok).toBe(false);
        expect(result.steps.map((step) => step.status)).toEqual(['needs-confirmation', 'applied']);
        expect(viewer.applyViewerSettings).toHaveBeenCalledOnce();
    });
});
