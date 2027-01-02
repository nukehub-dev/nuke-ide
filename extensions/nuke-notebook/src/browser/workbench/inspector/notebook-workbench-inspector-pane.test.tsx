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

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));

import { NUKE_NOTEBOOK_METADATA_NAMESPACE } from '../../../common/notebook-file-contract';
import { NUKE_NOTEBOOK_PARAMETERS_VERSION, computeParameterSourceVersion } from '../../../common/notebook-parameters';
import type { InspectedVariableDetail } from '../../../common/nuke-notebook-protocol';
import type { PinnedResult } from '../../results/notebook-results-pins';
import type { NotebookOutputRecord, ResultOutputProjection } from '../../results/notebook-results-service';
import type { VariableSnapshotView } from '../../notebook-session-service';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import { NotebookWorkbenchInspectorPane } from './notebook-workbench-inspector-pane';
import { WorkbenchVariableDetail } from './notebook-workbench-variable-detail';

function endpointProjection(): ResultOutputProjection {
    return {
        kind: 'chart',
        mime: 'application/vnd.plotly.v1+json',
        displayTruncated: false,
        outputLimited: false,
        chart: {
            kind: 'chart',
            traces: [
                { name: 'Concrete', type: 'scatter', mode: 'lines', x: [0, 20], y: [100, 4.978706836786395], numericX: true },
                { name: 'Steel', type: 'scatter', mode: 'lines', x: [0, 20], y: [100, 0.010103940183709324], numericX: true }
            ],
            title: 'Transmission',
            xTitle: 'Thickness (cm)',
            yTitle: 'Transmission (%)',
            shortened: false,
            warnings: []
        }
    };
}

function chartRecord(overrides: Partial<NotebookOutputRecord> = {}): NotebookOutputRecord {
    const documentKey = overrides.documentKey ?? 'doc-key';
    const outputId = overrides.outputId ?? 'out-chart';
    const projection = overrides.projection ?? endpointProjection();
    return {
        identity: { documentKey, cellHandle: overrides.cellHandle ?? 5, outputId },
        documentKey,
        cellHandle: overrides.cellHandle ?? 5,
        outputId,
        cellIndex: 4,
        cellLabel: overrides.cellLabel ?? 'Cell 5 (plot)',
        cellKind: 2,
        primaryMime: 'application/vnd.plotly.v1+json',
        mimeTypes: ['application/vnd.plotly.v1+json'],
        items: [],
        bundle: { items: [] },
        projection,
        workspaceTrusted: true,
        ...(overrides.runLabel ? { runLabel: overrides.runLabel } : {})
    };
}

function makePin(overrides: Partial<PinnedResult> = {}): PinnedResult {
    return {
        pinId: overrides.pinId ?? 'pin-1',
        label: overrides.label ?? 'Cell 5 (plot) · Run 2 · application/vnd.plotly.v1+json',
        pinnedAt: overrides.pinnedAt ?? Date.UTC(2026, 11, 23, 10, 30),
        source: overrides.source ?? { documentKey: 'doc-key', cellHandle: 5, cellId: 'plot', outputId: 'out-chart' },
        ...('sourceCellLabel' in overrides
            ? overrides.sourceCellLabel
                ? { sourceCellLabel: overrides.sourceCellLabel }
                : {}
            : { sourceCellLabel: 'Cell 5 (plot)' }),
        outputId: overrides.outputId ?? 'out-chart',
        mime: overrides.mime ?? 'application/vnd.plotly.v1+json',
        data: overrides.data ?? { items: [] },
        detached: overrides.detached ?? false,
        ...(overrides.targetDisplayName ? { targetDisplayName: overrides.targetDisplayName } : {}),
        ...(overrides.runLabel ? { runLabel: overrides.runLabel } : {})
    };
}

interface ContextOptions {
    readonly activeTab?: 'session' | 'pins' | 'variables';
    readonly outputs?: readonly NotebookOutputRecord[];
    readonly selectedOutput?: { readonly documentKey: string; readonly cellHandle: number; readonly outputId: string };
    readonly selectedHandle?: number;
    readonly pins?: readonly PinnedResult[];
    readonly sessionState?: Record<string, unknown>;
    readonly selectedKernelLabel?: string;
    readonly trusted?: boolean;
    readonly metadata?: Record<string, unknown>;
    readonly cells?: readonly Record<string, unknown>[];
    readonly readOnly?: boolean;
    readonly variableSnapshot?: VariableSnapshotView;
    readonly inspectingVariables?: boolean;
}

function makeContext(options: ContextOptions = {}): NotebookWorkbenchContext {
    const outputs = options.outputs ?? [chartRecord({ runLabel: 'Run 2' })];
    const pins = options.pins ?? [];
    const selectedCell = { handle: options.selectedHandle ?? 5, cellKind: 2 };
    const model = {
        uri: { path: { base: 'study.ipynb' }, toString: () => 'file:///workspace/study.ipynb' },
        cells: options.cells ?? [{ handle: 5, cellKind: 2, source: 'plot()', outputs: [], internalMetadata: {} }],
        metadata: options.metadata ?? {},
        readOnly: options.readOnly ?? false,
        onDidDispose: () => ({ dispose: () => undefined }),
        onDidChangeContent: () => ({ dispose: () => undefined })
    };
    return {
        model,
        editorNode: undefined,
        viewModel: { selectedCell, onDidChangeSelectedCell: () => ({ dispose: () => undefined }) },
        layout: {
            subscribe: () => () => undefined,
            getLayout: () => ({ mode: 'wide' }),
            getState: () => ({ activeInspectorTab: options.activeTab ?? 'session' })
        },
        resultsService: {
            onDidChange: () => ({ dispose: () => undefined }),
            listPins: () => pins,
            projectPin: () => endpointProjection(),
            getCurrentOutput: () => outputs[0],
            resolveOutputForModel: () => outputs[0],
            requestOutputFocus: () => true
        },
        sessionService: {
            getSessionState: () => options.sessionState,
            getVariableSnapshot: () => options.variableSnapshot,
            isInspectingVariables: () => options.inspectingVariables === true,
            inspectVariables: vi.fn(async () => ({ ok: true })),
            inspectVariableDetail: vi.fn(async () => ({ ok: true })),
            executeCellsFromKernel: vi.fn(async () => undefined),
            executeCellsWithOutcome: vi.fn(async () => ({ ok: true, status: 'ok', items: [] })),
            onDidChangeSessions: () => ({ dispose: () => undefined }),
            onDidChangeVariables: () => ({ dispose: () => undefined })
        },
        executionStateService: {
            getCellExecution: () => undefined,
            onDidChangeExecution: () => ({ dispose: () => undefined })
        },
        kernelService: {
            getSelectedNotebookKernel: () => (options.selectedKernelLabel ? { label: options.selectedKernelLabel } : undefined),
            onDidChangeSelectedKernel: () => ({ dispose: () => undefined })
        },
        trustService: { onDidChangeWorkspaceTrust: () => ({ dispose: () => undefined }) },
        commandRegistry: {
            getCommand: (id: string) =>
                [
                    'nuke.notebook.chooseEnvironment',
                    'notebook.selectKernel',
                    'nuke.notebook.restart',
                    'nuke.notebook.shutdown',
                    'nuke.notebook.interrupt'
                ].includes(id)
                    ? { id, label: id }
                    : undefined,
            executeCommand: vi.fn(async () => undefined)
        },
        selectedOutput: options.selectedOutput,
        getDocumentKey: () => 'doc-key',
        getOutputs: () => outputs,
        isWorkspaceTrusted: () => options.trusted ?? true,
        getTargetDisplayName: () => undefined,
        onDidChangeOutputs: () => ({ dispose: () => undefined }),
        onDidChangeSelection: () => ({ dispose: () => undefined }),
        selectOutput: vi.fn(),
        revealCell: () => true,
        focusNotebook: vi.fn(() => true),
        pinOutput: vi.fn(),
        unpinOutput: vi.fn(() => true),
        notify: vi.fn(),
        openResultsDock: vi.fn(async () => undefined),
        openComparison: vi.fn(async () => true)
    } as unknown as NotebookWorkbenchContext;
}

function renderPane(context: NotebookWorkbenchContext, mode: 'hidden' | 'inline' | 'sheet' = 'inline'): string {
    return renderToStaticMarkup(
        React.createElement(NotebookWorkbenchInspectorPane, {
            context,
            onClose: vi.fn(),
            layoutMode: mode
        })
    );
}

describe('NotebookWorkbenchInspectorPane markup', () => {
    it('renders Session and Pins tabs, live kernel details and the endpoint result summary without placeholder tabs', () => {
        const html = renderPane(
            makeContext({
                selectedOutput: { documentKey: 'doc-key', cellHandle: 5, outputId: 'out-chart' },
                sessionState: {
                    status: 'ready',
                    target: { displayName: 'nuke', pythonVersion: '3.13', kind: 'conda' },
                    session: { sessionId: 's', generation: 1 },
                    activeCellHandles: [],
                    queuedCellHandles: []
                }
            })
        );
        expect(html).toContain('role="tablist"');
        expect(html).toContain('Session');
        expect(html).toContain('Pins · 0');
        expect(html).toContain('Variables');
        expect(html).not.toContain('CELL PARAMETERS');
        expect(html).not.toContain('Max thickness');
        expect(html).toContain('nuke');
        expect(html).toContain('Idle');
        expect(html).toContain('Python 3.13 · Local kernel');
        expect(html).toContain('Select Kernel');
        expect(html).toContain('Kernel actions');
        expect(html).toContain('SELECTED RESULT');
        expect(html).toContain('Transmission');
        expect(html).toContain('Cell 5 (plot) · Run 2 · Live');
        expect(html).toContain('At 20 cm');
        expect(html).toContain('4.979%');
        expect(html).toContain('0.010%');
        expect(html).toContain('4.978706836786395%');
        expect(html).toContain('Full precision');
        expect(html).toContain('Full precision: 4.978706836786395%');
        expect(html).not.toContain('aria-label="Concrete: ');
        expect(html).not.toMatch(/class="nuke-notebook-workbench-inspector-endpoint-value"[^>]*aria-label/);
        expect(html).toContain('Pin');
        expect(html).toContain('Open in Results');
        expect(html).toContain('Jump to Cell');
        expect(html).toContain('aria-label="Close inspector"');
        expect(html).not.toContain('title=');
        // Only the active tab references its mounted panel; closed kernel
        // action menus do not leave dangling aria-controls id references.
        expect(html).toMatch(/role="tab"[^>]*aria-controls="[^"]*panel-session"/);
        expect(html).not.toMatch(/role="tab"[^>]*aria-controls="[^"]*panel-pins"/);
        expect(html).not.toMatch(/role="tab"[^>]*aria-controls="[^"]*panel-variables"/);
        const kernelTrigger = html.match(/<button[^>]*aria-label="Kernel actions"[^>]*>/)?.[0] ?? '';
        expect(kernelTrigger).toContain('aria-expanded="false"');
        expect(kernelTrigger).not.toContain('aria-controls=');
    });

    it('shows an honest no-kernel saved-output state and a multi-output chooser', () => {
        const other = chartRecord({
            outputId: 'out-text',
            projection: {
                kind: 'text',
                mime: 'text/plain',
                text: 'hello',
                byteLength: 5,
                previewByteLength: 5,
                displayTruncated: false,
                outputLimited: false
            }
        });
        const html = renderPane(
            makeContext({
                outputs: [chartRecord(), other],
                selectedHandle: 5
            })
        );
        expect(html).toContain('No kernel selected');
        expect(html).toContain('No session');
        expect(html).toContain('Saved outputs are present, but no live kernel session is connected.');
        expect(html).toContain('Saved output');
        expect(html).toContain('aria-label="Choose output to inspect"');
        expect(html).toContain('Output 1 · Chart');
        expect(html).toContain('Output 2 · Text');
    });

    it('renders the Pins tab with in-memory note, pin summary, actions and comparison controls', () => {
        const pin = makePin({ targetDisplayName: 'nuke', runLabel: 'Run 2' });
        const detached = makePin({
            pinId: 'pin-2',
            label: 'Cell 7 · Saved output',
            source: { documentKey: 'doc-key', cellHandle: 7, outputId: 'out-2' },
            detached: true
        });
        const html = renderPane(
            makeContext({
                activeTab: 'pins',
                pins: [pin, detached],
                outputs: [chartRecord({ runLabel: 'Run 2' })]
            }),
            'sheet'
        );
        expect(html).toContain('Pins · 2');
        expect(html).toContain('in-memory snapshots');
        expect(html).toContain('never modify the notebook');
        expect(html).toContain('At 20 cm: Concrete 4.979%, Steel 0.010%');
        expect(html).toContain('Source detached');
        expect(html).toContain('Inspect');
        expect(html).toContain('Baseline');
        expect(html).toContain('Latest');
        expect(html).toContain('Unpin');
        expect(html).toContain('COMPARE');
        expect(html).toContain('aria-label="Comparison baseline"');
        expect(html).toContain('aria-label="Comparison latest"');
        expect(html).toContain('Compare opens the larger Results panel.');
        expect(html).toContain('Pinned results');
        expect(html).toContain('Current outputs');
        expect(html).not.toContain('title=');
    });

    it('shows consistent captured cell labels and run-distinguished compare choices for repeated sweep values', () => {
        const run4 = makePin({
            pinId: 'pin-30-run-4',
            label: 'Sweep thickness = 30 cm · Cell 3 (exec-cell)',
            source: { documentKey: 'doc-key', cellHandle: 2, cellId: 'exec-cell', outputId: 'out-a' },
            sourceCellLabel: 'Cell 3 (exec-cell)',
            runLabel: 'Run 4',
            targetDisplayName: 'nuke',
            outputId: 'out-a'
        });
        const run8 = makePin({
            pinId: 'pin-30-run-8',
            label: 'Sweep thickness = 30 cm · Cell 3 (exec-cell)',
            source: { documentKey: 'doc-key', cellHandle: 2, cellId: 'exec-cell', outputId: 'out-b' },
            sourceCellLabel: 'Cell 3 (exec-cell)',
            runLabel: 'Run 8',
            targetDisplayName: 'nuke',
            outputId: 'out-b'
        });
        const html = renderPane(makeContext({ activeTab: 'pins', pins: [run4, run8], outputs: [] }));
        expect(html).toContain('Cell 3 (exec-cell) · Run 4 · nuke');
        expect(html).toContain('Cell 3 (exec-cell) · Run 8 · nuke');
        expect(html).not.toContain('Cell 2 (exec-cell)');
        expect(html).toContain('Sweep thickness = 30 cm · Cell 3 (exec-cell) · Run 4');
        expect(html).toContain('Sweep thickness = 30 cm · Cell 3 (exec-cell) · Run 8');
    });

    it('renders a helpful empty Pins state without a Compare control', () => {
        const html = renderPane(makeContext({ activeTab: 'pins', pins: [], outputs: [] }));
        expect(html).toContain('No pinned results yet.');
        expect(html).toContain('never modify the notebook');
        expect(html).not.toContain('COMPARE');
        expect(html).toContain('Pins · 0');
    });

    it('renders declared numeric parameter controls only when validated metadata and source agree', () => {
        const source = '# Maximum shield thickness\nmax_thickness = 20  # cm\n';
        const metadata = {
            [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
                parameters: {
                    schemaVersion: 1,
                    recipeId: 'gamma-shielding-parameterized',
                    recipeVersion: '1',
                    declarations: [
                        {
                            cellId: 'parameter-cell',
                            name: 'max_thickness',
                            label: 'Max thickness',
                            unit: 'cm',
                            type: 'number',
                            sourceVersion: computeParameterSourceVersion(source),
                            min: 5,
                            max: 50,
                            step: 1
                        }
                    ]
                }
            }
        };
        const cells = [
            {
                handle: 11,
                cellKind: 2,
                language: 'python',
                source,
                metadata: { id: 'parameter-cell' },
                outputs: [],
                internalMetadata: {}
            }
        ];
        const html = renderPane(makeContext({ metadata, cells, selectedHandle: 11 }));
        expect(html).toContain('PARAMETERS');
        expect(html).toContain('Max thickness');
        expect(html).toContain('Cell 1 · max_thickness');
        expect(html).toContain('role="spinbutton"');
        expect(html).toContain('aria-label="Max thickness (cm)"');
        expect(html).toContain('aria-valuemin="5"');
        expect(html).toContain('aria-valuemax="50"');
        expect(html).toContain('aria-valuenow="20"');
        expect(html).toContain('type="range"');
        expect(html).toContain('aria-label="Max thickness slider (cm)"');
        expect(html).toContain('Min 5 cm');
        expect(html).toContain('Max 50 cm');
        expect(html).toContain('aria-label="Apply Max thickness"');
        expect(html).toContain('aria-label="Reset Max thickness"');
        expect(html).not.toContain('title=');

        const editedSource = source.replace('# Maximum shield thickness', '# Edited comment');
        const editedHtml = renderPane(
            makeContext({
                metadata,
                cells: [{ ...cells[0], source: editedSource }],
                selectedHandle: 11
            })
        );
        expect(editedHtml).toContain('Some declared parameters could not be verified');
        expect(editedHtml).not.toContain('role="spinbutton"');
        expect(editedHtml).not.toContain('Max thickness');
        expect(editedHtml).not.toContain('title=');

        const floatSource = 'ratio = 1e-3\n';
        const floatMetadata = {
            [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
                parameters: {
                    schemaVersion: 1,
                    recipeId: 'float-recipe',
                    recipeVersion: '1',
                    declarations: [
                        {
                            cellId: 'float-cell',
                            name: 'ratio',
                            label: 'Ratio',
                            unit: 'x',
                            type: 'number',
                            sourceVersion: computeParameterSourceVersion(floatSource),
                            min: 0,
                            max: 1,
                            step: 0.001
                        }
                    ]
                }
            }
        };
        const floatHtml = renderPane(
            makeContext({
                metadata: floatMetadata,
                cells: [
                    {
                        handle: 12,
                        cellKind: 2,
                        language: 'python',
                        source: floatSource,
                        metadata: { id: 'float-cell' },
                        outputs: [],
                        internalMetadata: {}
                    }
                ],
                selectedHandle: 12
            })
        );
        expect(floatHtml).toContain('Ratio');
        expect(floatHtml).toContain('value="1e-3"');
    });

    it('renders grouped choice, boolean, log-number, run-section and sweep controls for validated schema 2 metadata', () => {
        const thicknessSource = '# log\nthickness = 10  # cm\n';
        const materialSource = 'material = "concrete"  # choose\n';
        const reflectSource = 'reflect = False\n';
        const metadata = {
            [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
                parameters: {
                    schemaVersion: 2,
                    recipeId: 'scientific-controls',
                    recipeVersion: '2',
                    declarations: [
                        {
                            cellId: 'thickness-cell',
                            name: 'thickness',
                            label: 'Thickness',
                            unit: 'cm',
                            type: 'number',
                            scale: 'log',
                            group: 'Shield',
                            sourceVersion: computeParameterSourceVersion(thicknessSource),
                            min: 1,
                            max: 100,
                            step: 1
                        },
                        {
                            cellId: 'material-cell',
                            name: 'material',
                            label: 'Material',
                            unit: 'material',
                            type: 'choice',
                            group: 'Shield',
                            sourceVersion: computeParameterSourceVersion(materialSource),
                            options: [
                                { value: 'concrete', label: 'Concrete' },
                                { value: 'steel', label: 'Steel' }
                            ]
                        },
                        {
                            cellId: 'reflect-cell',
                            name: 'reflect',
                            label: 'Reflective boundary',
                            type: 'boolean',
                            group: 'Boundary',
                            trueLabel: 'On',
                            falseLabel: 'Off',
                            sourceVersion: computeParameterSourceVersion(reflectSource)
                        }
                    ]
                }
            }
        };
        const cells = [
            {
                handle: 21,
                cellKind: 2,
                language: 'python',
                source: thicknessSource,
                metadata: { id: 'thickness-cell' },
                outputs: [],
                internalMetadata: {}
            },
            {
                handle: 22,
                cellKind: 2,
                language: 'python',
                source: materialSource,
                metadata: { id: 'material-cell' },
                outputs: [],
                internalMetadata: {}
            },
            {
                handle: 23,
                cellKind: 2,
                language: 'python',
                source: reflectSource,
                metadata: { id: 'reflect-cell' },
                outputs: [],
                internalMetadata: {}
            }
        ];
        const html = renderPane(makeContext({ metadata, cells, selectedHandle: 21 }));
        expect(html).toContain('Shield');
        expect(html).toContain('Boundary');
        expect(html).toContain('Log scale');
        expect(html).toContain('aria-label="Thickness slider (cm)"');
        expect(html).toContain('aria-label="Material (material)"');
        expect(html).toContain('Concrete');
        expect(html).toContain('Steel');
        expect(html).toContain('aria-label="Reflective boundary"');
        expect(html).toContain('type="checkbox"');
        expect(html).toContain('Off');
        expect(html).toContain('aria-label="Run section for Thickness"');
        expect(html).not.toContain('aria-label="Run section for Thickness" aria-disabled="true"');
        expect(html).toContain('aria-label="Parameter sweep"');
        expect(html).toContain('aria-label="Sweep parameter"');
        expect(html).toContain('aria-label="Sweep values"');
        expect(html).toContain('Pin outputs for comparison');
        expect(html).toContain('aria-label="Run sweep"');
        expect(html).not.toContain('title=');
    });

    it('disables sweep with an explanation when an executable cell precedes the parameter, but allows markdown before it', () => {
        const parameterSource = 'thickness = 20\n';
        const metadata = {
            [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
                parameters: {
                    schemaVersion: 1,
                    recipeId: 'sweep-prerequisite',
                    recipeVersion: '1',
                    declarations: [
                        {
                            cellId: 'param-cell',
                            name: 'thickness',
                            label: 'Thickness',
                            unit: 'cm',
                            type: 'number',
                            sourceVersion: computeParameterSourceVersion(parameterSource),
                            min: 5,
                            max: 50,
                            step: 5
                        }
                    ]
                }
            }
        };
        const headingCell = {
            handle: 31,
            cellKind: 1,
            language: 'markdown',
            source: '## Sweep',
            metadata: {},
            outputs: [],
            internalMetadata: {}
        };
        const noteCell = {
            handle: 32,
            cellKind: 1,
            language: 'markdown',
            source: 'Notes before the parameter',
            metadata: {},
            outputs: [],
            internalMetadata: {}
        };
        const leadingCell = {
            handle: 33,
            cellKind: 2,
            language: 'python',
            source: 'prepare()\n',
            metadata: {},
            outputs: [],
            internalMetadata: {}
        };
        const parameterCell = {
            handle: 34,
            cellKind: 2,
            language: 'python',
            source: parameterSource,
            metadata: { id: 'param-cell' },
            outputs: [],
            internalMetadata: {}
        };
        const calcCell = {
            handle: 35,
            cellKind: 2,
            language: 'python',
            source: 'run(thickness)\n',
            metadata: {},
            outputs: [],
            internalMetadata: {}
        };
        const withSweepState = (cells: readonly Record<string, unknown>[]): NotebookWorkbenchContext => {
            const context = makeContext({ metadata, cells, selectedHandle: 34 });
            (context as unknown as { parameterSweep: unknown }).parameterSweep = {
                state: {
                    parameterKey: 'param-cell:thickness',
                    valuesText: '25, 30',
                    pinOutputs: true,
                    running: false,
                    stopRequested: false,
                    results: []
                },
                subscribe: () => ({ dispose: () => undefined })
            };
            return context;
        };

        const blockedHtml = renderPane(withSweepState([headingCell, leadingCell, parameterCell, calcCell]));
        expect(blockedHtml).toContain('Sweep requires thickness to be the first executable cell in its section');
        expect(blockedHtml).toMatch(/<button[^>]*aria-label="Run sweep"[^>]*aria-disabled="true"/);
        expect(blockedHtml).not.toContain('title=');
        expect(blockedHtml).toContain('The parameter must be the first executable cell in its section.');
        expect(blockedHtml).toContain(
            'Editing a cell in any section stops the sweep, even if you undo the edit. Completed pins stay available. The last applied value stays in the notebook.'
        );
        expect(blockedHtml).not.toContain('editing section cells stops the sweep');

        const allowedHtml = renderPane(withSweepState([headingCell, noteCell, parameterCell, calcCell]));
        expect(allowedHtml).not.toContain('Sweep requires thickness to be the first executable cell in its section');
        expect(allowedHtml).not.toMatch(/<button[^>]*aria-label="Run sweep"[^>]*aria-disabled="true"/);
        expect(allowedHtml).toContain('25, 30');

        const previousContext = withSweepState([headingCell, noteCell, parameterCell, calcCell]);
        (previousContext as unknown as { parameterSweep: unknown }).parameterSweep = {
            state: {
                parameterKey: 'param-cell:thickness',
                valuesText: '30, 35',
                pinOutputs: true,
                running: false,
                stopRequested: false,
                results: [{ literal: '25', status: 'ok', outputCount: 1, pinnedCount: 1 }],
                resultsContext: {
                    parameterKey: 'param-cell:thickness',
                    parameterName: 'thickness',
                    parameterLabel: 'Thickness',
                    unit: 'cm',
                    valuesText: '25, 30'
                }
            },
            subscribe: () => ({ dispose: () => undefined })
        };
        const previousHtml = renderPane(previousContext);
        expect(previousHtml).toContain('Previous sweep');
        expect(previousHtml).toContain('aria-label="Previous sweep results"');
        expect(previousHtml).toContain('thickness = 25');

        const currentContext = withSweepState([headingCell, noteCell, parameterCell, calcCell]);
        (currentContext as unknown as { parameterSweep: unknown }).parameterSweep = {
            state: {
                parameterKey: 'param-cell:thickness',
                valuesText: '25, 30',
                pinOutputs: true,
                running: false,
                stopRequested: false,
                results: [{ literal: '25', status: 'ok', outputCount: 1, pinnedCount: 1 }],
                resultsContext: {
                    parameterKey: 'param-cell:thickness',
                    parameterName: 'thickness',
                    parameterLabel: 'Thickness',
                    unit: 'cm',
                    valuesText: '25, 30'
                }
            },
            subscribe: () => ({ dispose: () => undefined })
        };
        const currentHtml = renderPane(currentContext);
        expect(currentHtml).not.toContain('Previous sweep');
        expect(currentHtml).toContain('aria-label="Sweep results"');
    });

    it('renders the Variables tab as an explicit snapshot with availability, stale and bounded-row notes', () => {
        const noSessionContext = makeContext({ activeTab: 'variables' });
        const noSessionHtml = renderPane(noSessionContext);
        expect(noSessionHtml).toContain('aria-selected="true"');
        expect(noSessionHtml).toContain('Variables');
        expect(noSessionHtml).toContain('aria-label="Inspect variables"');
        expect(noSessionHtml).toContain('aria-disabled="true"');
        expect(noSessionHtml).toContain('role="status"');
        expect(noSessionHtml).toContain('No live kernel session.');
        expect(noSessionHtml).toContain('safe bounded previews');
        expect(noSessionHtml).toContain('on-demand array or DataFrame detail preview');
        expect(noSessionHtml).toContain('one fixed silent kernel request');
        expect(noSessionHtml).toContain('does not run notebook cells, add history or emit notebook outputs');
        expect(noSessionHtml).toContain('post_execute may run');
        expect(noSessionHtml).not.toMatch(/read-only|read only/i);
        expect(noSessionHtml).not.toMatch(/side-effect[- ]free|unmodified/i);
        expect(noSessionHtml).not.toContain('Kernel variable snapshot');
        expect(
            (noSessionContext.sessionService as unknown as { inspectVariables: ReturnType<typeof vi.fn> }).inspectVariables
        ).not.toHaveBeenCalled();

        const snapshot: VariableSnapshotView = {
            variables: [
                { name: 'alpha', type: 'int' },
                { name: 'items', type: 'list' }
            ],
            totalCount: 5,
            truncated: true,
            snapshotSequence: 2,
            sessionId: 'sess-1',
            generation: 1,
            targetDisplayName: 'nuke',
            inspectedAt: Date.UTC(2026, 11, 23, 10, 30),
            stale: true,
            staleReason: 'Code ran after this snapshot; refresh to see current variables.'
        };
        const context = makeContext({
            activeTab: 'variables',
            sessionState: {
                status: 'ready',
                target: { displayName: 'nuke', pythonVersion: '3.13', kind: 'conda' },
                session: { sessionId: 'sess-1', generation: 1 },
                activeCellHandles: [],
                queuedCellHandles: []
            },
            variableSnapshot: snapshot
        });
        const html = renderPane(context);
        expect(html).toContain('aria-label="Refresh"');
        expect(html).not.toContain('aria-label="Refresh" aria-disabled');
        expect(html).toContain('Showing 2 of 5 variable names.');
        expect(html).toContain('study.ipynb · Snapshot #2 · nuke · 2026-12-23 10:30 UTC');
        expect(html).toContain('Code ran after this snapshot; refresh to see current variables.');
        expect(html).toContain('one fixed silent kernel request');
        expect(html).toContain('post_execute may run');
        expect(html).toContain('safe bounded previews');
        expect(html).not.toMatch(/read-only|read only/i);
        expect(html).toContain('Kernel variable snapshot');
        expect(html).toContain('aria-label="Search variables"');
        expect(html).toContain('Inspect variable alpha');
        expect(html).toContain('alpha');
        expect(html).toContain('int');
        expect(html).toContain('items');
        expect(html).toContain('list');
        expect(html).toContain('stale snapshots are never reused automatically');
        expect(html).toContain('aria-label="Return to Notebook"');
        expect(html).toContain('Variable snapshot #2 ready: showing 2 of 5 variable names.');
        expect(html.match(/role="status"/g)).toHaveLength(1);
        expect(html).toContain('nuke-notebook-workbench-inspector-sr-only');
        expect(html).not.toContain('title=');
        expect(
            (context.sessionService as unknown as { inspectVariables: ReturnType<typeof vi.fn> }).inspectVariables
        ).not.toHaveBeenCalled();

        const busyHtml = renderPane(
            makeContext({
                activeTab: 'variables',
                sessionState: {
                    status: 'ready',
                    target: { displayName: 'nuke', pythonVersion: '3.13', kind: 'conda' },
                    session: { sessionId: 'sess-1', generation: 1 },
                    activeCellHandles: [5],
                    queuedCellHandles: []
                },
                variableSnapshot: snapshot
            })
        );
        expect(busyHtml).toContain('The kernel is busy.');
        expect(busyHtml).toContain('aria-label="Refresh"');
        expect(busyHtml).toContain('aria-disabled="true"');

        const inspectingHtml = renderPane(
            makeContext({
                activeTab: 'variables',
                inspectingVariables: true,
                sessionState: {
                    status: 'ready',
                    target: { displayName: 'nuke', pythonVersion: '3.13', kind: 'conda' },
                    session: { sessionId: 'sess-1', generation: 1 },
                    activeCellHandles: [],
                    queuedCellHandles: []
                }
            })
        );
        expect(inspectingHtml).toContain('Inspecting…');
        expect(inspectingHtml).toContain('aria-label="Inspecting…"');
        expect(inspectingHtml).toContain('aria-disabled="true"');
    });
});

describe('WorkbenchVariableDetail truncation notices', () => {
    const renderDetail = (detail: InspectedVariableDetail): string =>
        renderToStaticMarkup(React.createElement(WorkbenchVariableDetail, { detail }));

    it('shows a bounded preview notice for truncated scalar and summary details without marking complete ones', () => {
        for (const kind of ['value', 'summary'] as const) {
            const truncated = renderDetail({ name: 'x', typeName: 'str', kind, text: 'abcdef…', truncated: true });
            expect(truncated).toContain('Preview truncated; showing a bounded portion of the value.');
            expect(truncated).toContain('role="note"');

            const complete = renderDetail({ name: 'x', typeName: 'str', kind, text: 'complete', truncated: false });
            expect(complete).not.toContain('Preview truncated');
            expect(complete).not.toContain('role="note"');

            const omitted = renderDetail({ name: 'x', typeName: 'str', kind, text: 'complete' });
            expect(omitted).not.toContain('Preview truncated');
            expect(omitted).not.toContain('role="note"');
        }
    });

    it('distinguishes table row/column truncation from shortened cell or column text', () => {
        const dimensionTruncated = renderDetail({
            name: 'frame',
            typeName: 'DataFrame',
            kind: 'table',
            columns: ['a', 'b'],
            rows: [['1', '2']],
            totalRows: 5,
            totalColumns: 3,
            truncated: true
        });
        expect(dimensionTruncated).toContain('Preview truncated');
        expect(dimensionTruncated).toContain('Showing first 1 of 5 rows and first 2 of 3 columns.');
        expect(dimensionTruncated).not.toContain('long cell or column text');

        const textTruncated = renderDetail({
            name: 'frame',
            typeName: 'DataFrame',
            kind: 'table',
            columns: ['a', 'b'],
            rows: [['short', '2']],
            totalRows: 1,
            totalColumns: 2,
            truncated: true
        });
        expect(textTruncated).toContain('Preview truncated');
        expect(textTruncated).toContain('Preview truncated: long cell or column text is shortened.');
        expect(textTruncated).not.toContain('Showing first');

        const complete = renderDetail({
            name: 'frame',
            typeName: 'DataFrame',
            kind: 'table',
            columns: ['a', 'b'],
            rows: [['short', '2']],
            totalRows: 1,
            totalColumns: 2,
            truncated: false
        });
        expect(complete).not.toContain('Preview truncated');
        expect(complete).not.toContain('role="note"');
    });
});
