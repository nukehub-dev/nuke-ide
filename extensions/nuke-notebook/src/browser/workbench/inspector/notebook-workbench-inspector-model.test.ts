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
import { parsePlotlyJson } from '../../results/notebook-chart-table';
import type { ParsedChart } from '../../results/notebook-chart-table';
import type { PinnedResult } from '../../results/notebook-results-pins';
import type { NotebookOutputRecord, ResultItemRef, ResultOutputProjection } from '../../results/notebook-results-service';
import type { NavigationCellLike } from '../../ux/notebook-outline-navigation';
import {
    INSPECTOR_COMMANDS,
    buildCompareChoices,
    buildInspectorPinView,
    buildKernelLifecycleActions,
    buildKernelPresentation,
    buildRunPresentation,
    describeOutputOrigin,
    describeTargetKind,
    extractTrailingUnit,
    formatEndpointNumber,
    formatPinTimestamp,
    formatRunElapsed,
    resolveInspectedResult,
    resolveSelectKernelAction,
    resultRefKey,
    summarizeChart,
    summarizeProjection,
    validateCompareSelection
} from './notebook-workbench-inspector-model';

function chartProjection(chart: ParsedChart): ResultOutputProjection {
    return {
        kind: 'chart',
        mime: 'application/vnd.plotly.v1+json',
        chart,
        displayTruncated: false,
        outputLimited: false
    };
}

function parseChart(payload: unknown): ParsedChart {
    const parsed = parsePlotlyJson(payload);
    if (!parsed.ok) {
        throw new Error(`Plotly fixture failed to parse: ${parsed.reason}`);
    }
    return parsed.chart;
}

function shieldingStudyPayload(): Record<string, unknown> {
    const x = Array.from({ length: 101 }, (_unused, index) => (index * 20) / 100);
    const concreteY = x.map((value) => 100 * Math.exp(-0.15 * value));
    const steelY = x.map((value) => 100 * Math.exp(-0.46 * value));
    concreteY[concreteY.length - 1] = 4.978706836786395;
    steelY[steelY.length - 1] = 0.010103940183709324;
    return {
        data: [
            { mode: 'lines', name: 'Concrete', type: 'scatter', x, y: concreteY },
            { mode: 'lines', name: 'Steel', type: 'scatter', x, y: steelY }
        ],
        layout: {
            title: 'Transmission',
            xaxis: { title: 'Thickness (cm)' },
            yaxis: { title: 'Transmission (%)' }
        }
    };
}

function outputRecord(
    overrides: Partial<NotebookOutputRecord> & {
        readonly cellHandle: number;
        readonly outputId: string;
        readonly projection: ResultOutputProjection;
        readonly documentKey?: string;
    }
): NotebookOutputRecord {
    const documentKey = overrides.documentKey ?? 'doc-key';
    return {
        identity: {
            documentKey,
            cellHandle: overrides.cellHandle,
            outputId: overrides.outputId
        },
        documentKey,
        cellHandle: overrides.cellHandle,
        outputId: overrides.outputId,
        cellIndex: overrides.cellIndex ?? 0,
        cellLabel: overrides.cellLabel ?? `Cell ${overrides.cellHandle}`,
        cellKind: overrides.cellKind ?? 2,
        primaryMime: overrides.primaryMime ?? 'text/plain',
        mimeTypes: overrides.mimeTypes ?? ['text/plain'],
        items: overrides.items ?? [],
        bundle: overrides.bundle ?? { items: [] },
        projection: overrides.projection,
        workspaceTrusted: overrides.workspaceTrusted ?? true,
        ...(overrides.runLabel ? { runLabel: overrides.runLabel } : {})
    };
}

function textProjection(text: string): ResultOutputProjection {
    return {
        kind: 'text',
        mime: 'text/plain',
        text,
        byteLength: text.length,
        previewByteLength: text.length,
        displayTruncated: false,
        outputLimited: false
    };
}

function pin(overrides: Partial<PinnedResult> = {}): PinnedResult {
    return {
        pinId: overrides.pinId ?? 'pin-1',
        label: overrides.label ?? 'Cell 5 (plot) · Run 2 · application/vnd.plotly.v1+json',
        pinnedAt: overrides.pinnedAt ?? Date.UTC(2026, 11, 23, 10, 30),
        source: overrides.source ?? { documentKey: 'doc-key', cellHandle: 5, cellId: 'plot', outputId: 'out-1' },
        ...('sourceCellLabel' in overrides
            ? overrides.sourceCellLabel
                ? { sourceCellLabel: overrides.sourceCellLabel }
                : {}
            : { sourceCellLabel: 'Cell 5 (plot)' }),
        outputId: overrides.outputId ?? 'out-1',
        mime: overrides.mime ?? 'application/vnd.plotly.v1+json',
        data: overrides.data ?? { items: [] },
        detached: overrides.detached ?? false,
        ...(overrides.targetDisplayName ? { targetDisplayName: overrides.targetDisplayName } : {}),
        ...(overrides.runLabel ? { runLabel: overrides.runLabel } : {})
    };
}

describe('chart endpoint summary', () => {
    it('summarizes the canonical shielding study without multiplying percentages', () => {
        const chart = parseChart(shieldingStudyPayload());
        const summary = summarizeChart(chart);
        expect(summary.kind).toBe('endpoint');
        if (summary.kind !== 'endpoint') {
            return;
        }
        expect(summary.heading).toBe('At 20 cm');
        expect(summary.xValue).toBe(20);
        expect(summary.xUnit).toBe('cm');
        expect(summary.yUnit).toBe('%');
        expect(summary.rows.map((row) => [row.name, row.displayValue])).toEqual([
            ['Concrete', '4.979%'],
            ['Steel', '0.010%']
        ]);
        expect(summary.rows.map((row) => row.fullValue)).toEqual(['4.978706836786395%', '0.010103940183709324%']);
        expect(summary.shortLabel).toBe('At 20 cm: Concrete 4.979%, Steel 0.010%');
        expect(summary.fullLabel).toBe('At 20 cm: Concrete 4.978706836786395%, Steel 0.010103940183709324%');
        for (const row of summary.rows) {
            expect(row.displayValue.match(/%/g)).toHaveLength(1);
            expect(row.fullValue.match(/%/g)).toHaveLength(1);
        }
        const projection = summarizeProjection(chartProjection(chart));
        expect(projection.kind).toBe('endpoint');
        expect(projection.title).toBe('Transmission');
    });

    it('extracts units only from trailing parentheses or brackets and never invents missing units', () => {
        expect(extractTrailingUnit('Thickness (cm)')).toBe('cm');
        expect(extractTrailingUnit('Distance [m]')).toBe('m');
        expect(extractTrailingUnit('Transmission (%)')).toBe('%');
        expect(extractTrailingUnit('Transmission')).toBeUndefined();
        expect(extractTrailingUnit(undefined)).toBeUndefined();

        const payload = shieldingStudyPayload() as { data: unknown[]; layout: Record<string, unknown> };
        payload.layout = { title: 'Transmission' };
        const summary = summarizeChart(parseChart(payload));
        expect(summary.kind).toBe('endpoint');
        if (summary.kind === 'endpoint') {
            expect(summary.heading).toBe('At 20');
            expect(summary.xUnit).toBeUndefined();
            expect(summary.yUnit).toBeUndefined();
            expect(summary.rows[0].displayValue).toBe('4.979');
            expect(summary.rows[0].fullValue).toBe('4.978706836786395');
        }
    });

    it('supports bracketed axis units and tolerates tiny floating differences in the common last x', () => {
        const chart = parseChart({
            data: [
                { type: 'scatter', name: 'A', x: [0, 20], y: [100, 4.9787], mode: 'lines' },
                { type: 'scatter', name: 'B', x: [0, 20.0000001], y: [100, 0.0101], mode: 'lines' }
            ],
            layout: { xaxis: { title: 'Depth [mm]' }, yaxis: { title: 'Flux [n/cm2-s]' } }
        });
        const summary = summarizeChart(chart);
        expect(summary.kind).toBe('endpoint');
        if (summary.kind === 'endpoint') {
            expect(summary.heading).toBe('At 20 mm');
            expect(summary.rows[0].displayValue).toBe('4.979n/cm2-s');
            expect(summary.rows[1].displayValue).toBe('0.010n/cm2-s');
        }
    });

    it('falls back to series names and sample counts for disjoint grids, heatmaps and non-numeric data', () => {
        const disjoint = summarizeChart(
            parseChart({
                data: [
                    { type: 'scatter', name: 'Concrete', x: [0, 10, 20], y: [100, 20, 5], mode: 'lines' },
                    { type: 'scatter', name: 'Steel', x: [0, 10, 19.8], y: [100, 10, 1], mode: 'lines' }
                ],
                layout: { xaxis: { title: 'Thickness (cm)' }, yaxis: { title: 'Transmission (%)' } }
            })
        );
        expect(disjoint.kind).toBe('series');
        if (disjoint.kind === 'series') {
            expect(disjoint.rows.map((row) => [row.name, row.samples, row.detail])).toEqual([
                ['Concrete', 3, '3 samples'],
                ['Steel', 3, '3 samples']
            ]);
            expect(disjoint.shortLabel).toContain('Concrete (3 samples)');
            expect(disjoint.shortLabel).not.toContain('%');
        }

        const tooFar = summarizeChart(
            parseChart({
                data: [
                    { type: 'scatter', name: 'A', x: [0, 20], y: [1, 2] },
                    { type: 'scatter', name: 'B', x: [0, 19.999], y: [1, 2] }
                ]
            })
        );
        expect(tooFar.kind).toBe('series');

        const heatmap = summarizeChart(
            parseChart({
                data: [
                    {
                        type: 'heatmap',
                        z: [
                            [1, 2],
                            [3, 4]
                        ],
                        x: [0, 1],
                        y: [0, 1]
                    }
                ]
            })
        );
        expect(heatmap.kind).toBe('series');
        if (heatmap.kind === 'series') {
            expect(heatmap.rows).toEqual([]);
        }

        const nonNumeric = summarizeChart(
            parseChart({
                data: [{ type: 'scatter', name: 'A', x: ['a', 'b'], y: [1, 2] }]
            })
        );
        expect(nonNumeric.kind).toBe('series');
        const nullableY = summarizeChart(
            parseChart({
                data: [
                    { type: 'scatter', name: 'A', x: [0, 2], y: [1, 2] },
                    { type: 'scatter', name: 'B', x: [0, 2], y: [1, null] }
                ]
            })
        );
        expect(nullableY.kind).toBe('series');
    });

    it('formats endpoint values compatibly with the reference target and keeps tiny nonzero values readable', () => {
        expect(formatEndpointNumber(4.978706836786395)).toBe('4.979');
        expect(formatEndpointNumber(0.010103940183709324)).toBe('0.010');
        expect(formatEndpointNumber(0)).toBe('0.000');
        expect(formatEndpointNumber(0.000123)).not.toBe('0.000');
        expect(formatEndpointNumber(Number.NaN)).toBe('—');
    });
});

describe('non-chart result summaries', () => {
    it('bounds text previews, table counts, image dimensions and placeholder messages', () => {
        const text = summarizeProjection(textProjection('x'.repeat(400)));
        expect(text.kind).toBe('text');
        if (text.kind === 'text') {
            expect(text.preview.length).toBeLessThanOrEqual(221);
            expect(text.truncated).toBe(true);
            expect(text.compactLabel.length).toBeLessThan(160);
        }

        const table = summarizeProjection({
            kind: 'table',
            mime: 'application/vnd.dataresource+json',
            table: {
                kind: 'table',
                columns: [
                    { name: 'x', type: 'number' },
                    { name: 'y', type: 'number' },
                    { name: 'trace', type: 'string' }
                ],
                rows: [{ x: 1, y: 2, trace: 'A' }],
                totalRows: 202,
                previewRows: 1,
                truncated: true,
                warnings: []
            },
            displayTruncated: false,
            outputLimited: false
        });
        expect(table.kind).toBe('table');
        if (table.kind === 'table') {
            expect(table.detail).toBe('3 columns · 202 rows · preview 1');
            expect(table.columns).toEqual(['x', 'y', 'trace']);
        }

        const image = summarizeProjection({
            kind: 'image',
            mime: 'image/png',
            data: '',
            encoding: 'base64',
            byteLength: 12,
            width: 800,
            height: 600,
            pixels: 480000,
            displayTruncated: false,
            outputLimited: false
        });
        expect(image.kind).toBe('image');
        if (image.kind === 'image') {
            expect(image.detail).toContain('800×600');
        }

        const placeholder = summarizeProjection({
            kind: 'placeholder',
            mime: 'text/html',
            reason: 'untrusted',
            message: 'Active output stays inert until workspace trust is granted.',
            displayTruncated: false,
            outputLimited: false
        });
        expect(placeholder.kind).toBe('placeholder');
        if (placeholder.kind === 'placeholder') {
            expect(placeholder.message).toContain('inert');
        }
    });
});

describe('selected result resolution', () => {
    const outputs = [
        outputRecord({
            cellHandle: 5,
            outputId: 'chart',
            cellLabel: 'Cell 5 (plot)',
            runLabel: 'Run 2',
            projection: textProjection('chart')
        }),
        outputRecord({
            cellHandle: 5,
            outputId: 'text',
            cellLabel: 'Cell 5 (plot)',
            runLabel: 'Run 2',
            projection: textProjection('text')
        }),
        outputRecord({ cellHandle: 7, outputId: 'other', cellLabel: 'Cell 7', projection: textProjection('other') })
    ];

    it('prefers a validated explicit selected output and exposes a chooser for multi-output cells', () => {
        const resolution = resolveInspectedResult({
            outputs,
            currentDocumentKey: 'doc-key',
            selectedOutput: { documentKey: 'doc-key', cellHandle: 5, outputId: 'text' },
            selectedCellHandle: 5
        });
        expect(resolution.result?.source).toBe('selected');
        expect(resolution.result?.label).toBe('Selected result');
        expect(resolution.result?.record.outputId).toBe('text');
        expect(resolution.result?.showChooser).toBe(true);
        expect(resolution.result?.cellOutputs).toHaveLength(2);
    });

    it('uses the single output of the selected cell and reports stale explicit selections', () => {
        const single = resolveInspectedResult({
            outputs,
            currentDocumentKey: 'doc-key',
            selectedCellHandle: 7
        });
        expect(single.result?.source).toBe('cell');
        expect(single.result?.record.outputId).toBe('other');
        expect(single.result?.showChooser).toBe(false);

        const stale = resolveInspectedResult({
            outputs,
            currentDocumentKey: 'doc-key',
            selectedOutput: { documentKey: 'doc-key', cellHandle: 5, outputId: 'cleared' },
            selectedCellHandle: 7
        });
        expect(stale.staleNotice).toBe('The selected output changed or was cleared.');
        expect(stale.result?.record.outputId).toBe('other');

        const otherDocument = resolveInspectedResult({
            outputs,
            currentDocumentKey: 'doc-key',
            selectedOutput: { documentKey: 'other-doc', cellHandle: 5, outputId: 'chart' },
            selectedCellHandle: 7
        });
        expect(otherDocument.staleNotice).toBeUndefined();
        expect(otherDocument.result?.source).toBe('cell');
    });

    it('notes when a selected cell output changed since it was last viewed', () => {
        const resolution = resolveInspectedResult({
            outputs,
            currentDocumentKey: 'doc-key',
            selectedCellHandle: 5,
            lastViewed: { documentKey: 'doc-key', cellHandle: 5, outputId: 'older-run' }
        });
        expect(resolution.result?.source).toBe('cell');
        expect(resolution.result?.record.outputId).toBe('chart');
        expect(resolution.staleNotice).toBe('The cell output changed since it was last viewed.');
    });

    it('labels a last viewed result separately for a heading with no output', () => {
        const resolution = resolveInspectedResult({
            outputs,
            currentDocumentKey: 'doc-key',
            selectedCellHandle: 9,
            selectedCellKind: 1,
            lastViewed: { documentKey: 'doc-key', cellHandle: 5, outputId: 'chart' }
        });
        expect(resolution.result?.source).toBe('last-viewed');
        expect(resolution.result?.label).toBe('Last viewed result');
        expect(resolution.result?.record.cellHandle).toBe(5);
        expect(resolution.emptyMessage).toBeUndefined();
    });

    it('shows a clearly labelled latest-in-notebook result for a selected heading when nothing was viewed yet', () => {
        const resolution = resolveInspectedResult({
            outputs,
            currentDocumentKey: 'doc-key',
            selectedCellHandle: 9,
            selectedCellKind: 1
        });
        expect(resolution.result?.source).toBe('latest');
        expect(resolution.result?.label).toBe('Latest result');
        expect(resolution.result?.record.outputId).toBe('other');
        expect(resolution.result?.showChooser).toBe(false);
        expect(resolution.emptyMessage).toBeUndefined();
    });

    it('reports a stale last viewed output and stays empty without filler when nothing is available', () => {
        const stale = resolveInspectedResult({
            outputs,
            currentDocumentKey: 'doc-key',
            selectedCellHandle: 9,
            selectedCellKind: 1,
            lastViewed: { documentKey: 'doc-key', cellHandle: 5, outputId: 'cleared' }
        });
        expect(stale.result).toBeUndefined();
        expect(stale.staleNotice).toBe('The last viewed result is no longer current; its output changed or was cleared.');

        const none = resolveInspectedResult({
            outputs: [],
            currentDocumentKey: 'doc-key',
            selectedCellHandle: 9,
            selectedCellKind: 1
        });
        expect(none.result).toBeUndefined();
        expect(none.staleNotice).toBeUndefined();
        expect(none.emptyMessage).toBe('This heading has no output. Select a code cell or result to inspect.');
    });

    it('describes saved versus live output origins', () => {
        const record = outputs[0];
        expect(describeOutputOrigin(record, false)).toBe('Cell 5 (plot) · Saved output');
        expect(describeOutputOrigin(record, true)).toBe('Cell 5 (plot) · Run 2 · Live');
        expect(describeOutputOrigin({ cellLabel: 'Cell 7' }, true)).toBe('Cell 7 · Live output');
    });
});

describe('kernel and session presentation', () => {
    it('describes absent, saved-only, idle, running, starting and failed sessions honestly', () => {
        const absent = buildKernelPresentation({ outputsExist: false });
        expect(absent).toMatchObject({
            targetName: 'No kernel selected',
            statusText: 'No session',
            statusTone: 'none',
            live: false,
            savedOutputsOnly: false
        });

        const savedOnly = buildKernelPresentation({ outputsExist: true });
        expect(savedOnly.savedOutputsOnly).toBe(true);

        const idle = buildKernelPresentation({
            sessionState: {
                status: 'ready',
                target: { displayName: 'nuke', pythonVersion: '3.13', kind: 'conda' },
                session: { sessionId: 's', generation: 1 }
            },
            outputsExist: true
        });
        expect(idle).toMatchObject({
            targetName: 'nuke',
            statusText: 'Idle',
            statusTone: 'idle',
            live: true,
            detail: 'Python 3.13 · Local kernel',
            savedOutputsOnly: false
        });

        const running = buildKernelPresentation({
            sessionState: {
                status: 'busy',
                target: { displayName: 'nuke', pythonVersion: 'Python 3.13', kind: 'venv' },
                activeCellHandles: [3]
            },
            outputsExist: true
        });
        expect(running.statusText).toBe('Running');
        expect(running.statusTone).toBe('running');
        expect(running.detail).toBe('Python 3.13 · Local kernel');

        const starting = buildKernelPresentation({
            sessionState: { status: 'starting', target: { displayName: 'nuke', kind: 'custom' } }
        });
        expect(starting.statusText).toBe('Starting');
        expect(starting.detail).toBe('Notebook target');

        const failed = buildKernelPresentation({
            sessionState: {
                status: 'failed',
                target: { displayName: 'nuke', pythonVersion: '3.13', kind: 'system' },
                error: { message: 'Kernel exited unexpectedly' }
            }
        });
        expect(failed).toMatchObject({
            statusText: 'Failed',
            statusTone: 'failed',
            live: false,
            errorMessage: 'Kernel exited unexpectedly'
        });

        expect(describeTargetKind('pyenv')).toBe('Local kernel');
        expect(describeTargetKind('unknown-kind')).toBe('Notebook target');
        expect(describeTargetKind(undefined)).toBeUndefined();
    });

    it('resolves guarded kernel selection and lifecycle command availability', () => {
        const model = { id: 'model' };
        expect(resolveSelectKernelAction({ commandAvailable: (id) => id === INSPECTOR_COMMANDS.chooseEnvironment, model })).toMatchObject({
            commandId: INSPECTOR_COMMANDS.chooseEnvironment,
            mode: 'choose-environment',
            args: [],
            enabled: true
        });
        expect(resolveSelectKernelAction({ commandAvailable: (id) => id === INSPECTOR_COMMANDS.selectKernel, model })).toMatchObject({
            commandId: INSPECTOR_COMMANDS.selectKernel,
            mode: 'stock-kernel',
            args: [model],
            enabled: true
        });
        expect(resolveSelectKernelAction({ commandAvailable: () => false, model })).toMatchObject({
            enabled: false,
            mode: 'unavailable'
        });

        const idleKernel = buildKernelPresentation({
            sessionState: {
                status: 'ready',
                target: { displayName: 'nuke', kind: 'conda' },
                session: { sessionId: 's', generation: 1 }
            }
        });
        const idleActions = buildKernelLifecycleActions({
            kernel: idleKernel,
            sessionState: {
                status: 'ready',
                target: { displayName: 'nuke', kind: 'conda' },
                session: { sessionId: 's', generation: 1 }
            },
            commandAvailable: (id) =>
                id === INSPECTOR_COMMANDS.restart || id === INSPECTOR_COMMANDS.shutdown || id === INSPECTOR_COMMANDS.interrupt
        });
        expect(idleActions.map((action) => [action.id, action.enabled])).toEqual([
            ['restart', true],
            ['interrupt', false],
            ['shutdown', true]
        ]);
        expect(idleActions.find((action) => action.id === 'interrupt')?.reason).toBe('The kernel is not running a cell.');

        const busyActions = buildKernelLifecycleActions({
            kernel: buildKernelPresentation({
                sessionState: {
                    status: 'busy',
                    target: { displayName: 'nuke', kind: 'conda' },
                    session: { sessionId: 's', generation: 1 },
                    activeCellHandles: [2]
                }
            }),
            sessionState: {
                status: 'busy',
                target: { displayName: 'nuke', kind: 'conda' },
                session: { sessionId: 's', generation: 1 },
                activeCellHandles: [2]
            },
            commandAvailable: () => true
        });
        expect(busyActions.find((action) => action.id === 'interrupt')?.enabled).toBe(true);

        const missingCommands = buildKernelLifecycleActions({
            kernel: idleKernel,
            commandAvailable: () => false
        });
        expect(missingCommands.every((action) => !action.enabled)).toBe(true);
        expect(missingCommands[0].reason).toBe('Restart is unavailable in this build.');
    });
});

describe('run context presentation', () => {
    const cells: NavigationCellLike[] = [
        { handle: 1, cellKind: 2, source: 'a = 1', internalMetadata: {} },
        { handle: 2, cellKind: 2, source: 'b = 2', internalMetadata: { runStartTime: 1000 } },
        { handle: 3, cellKind: 2, source: 'c = 3', internalMetadata: { lastRunSuccess: false, runStartTime: 100, runEndTime: 500 } }
    ];

    it('shows running cell number, elapsed time and exact jump handles', () => {
        const presentation = buildRunPresentation({
            cells,
            sessionState: { activeCellHandles: [2], queuedCellHandles: [] },
            selectedHandle: 3,
            now: 3500
        });
        expect(presentation).toMatchObject({
            kind: 'running',
            cellHandle: 2,
            cellNumber: 2,
            statusLabel: 'Running',
            elapsedMs: 2500,
            elapsedLabel: '2.5 s',
            runningHandle: 2,
            failureHandle: 3
        });
        expect(presentation?.actions.map((action) => [action.label, action.handle])).toEqual([
            ['Jump to Running', 2],
            ['Jump to Failure', 3]
        ]);
    });

    it('shows a failed cell and its jump action without a running cell', () => {
        const presentation = buildRunPresentation({
            cells,
            sessionState: { activeCellHandles: [], queuedCellHandles: [] },
            selectedHandle: 1,
            now: 500
        });
        expect(presentation).toMatchObject({
            kind: 'failed',
            cellHandle: 3,
            cellNumber: 3,
            statusLabel: 'Failed',
            elapsedLabel: '0.4 s'
        });
        expect(presentation?.actions).toEqual([{ handle: 3, label: 'Jump to Failure', tone: 'failed' }]);
    });

    it('uses session startedAt when run metadata lacks a start time and supports completed selected runs', () => {
        const running = buildRunPresentation({
            cells: [{ handle: 4, cellKind: 2, source: 'd = 4', internalMetadata: {} }],
            sessionState: { activeCellHandles: [4], startedAt: 2000 },
            now: 6500
        });
        expect(running?.elapsedMs).toBe(4500);
        expect(running?.elapsedLabel).toBe('4.5 s');

        const completed = buildRunPresentation({
            cells: [
                {
                    handle: 5,
                    cellKind: 2,
                    source: 'e = 5',
                    internalMetadata: { lastRunSuccess: true, runStartTime: 100, runEndTime: 600 }
                }
            ],
            selectedHandle: 5,
            now: 9999
        });
        expect(completed).toMatchObject({
            kind: 'completed',
            cellNumber: 1,
            statusLabel: 'Last run succeeded',
            elapsedLabel: '0.5 s'
        });
        expect(completed?.actions).toEqual([]);

        const omitted = buildRunPresentation({
            cells: [{ handle: 6, cellKind: 2, source: 'f = 6', internalMetadata: {} }],
            selectedHandle: 6,
            now: 1000
        });
        expect(omitted).toBeUndefined();
    });

    it('formats elapsed durations compactly', () => {
        expect(formatRunElapsed(300)).toBe('0.3 s');
        expect(formatRunElapsed(65_000)).toBe('1m 5s');
        expect(formatRunElapsed(120_000)).toBe('2m');
        expect(formatRunElapsed(3_660_000)).toBe('1h 1m');
        expect(formatRunElapsed(-1)).toBeUndefined();
    });
});

describe('pins and comparison selection', () => {
    const chart = parseChart(shieldingStudyPayload());
    const projection = chartProjection(chart);

    it('builds a pin view with scope, timestamp, detached state and endpoint summary', () => {
        const mapped = pin({ targetDisplayName: 'nuke', runLabel: 'Run 2' });
        const view = buildInspectorPinView({ pin: mapped, projection });
        expect(view.title).toContain('Cell 5 (plot)');
        expect(view.pinnedAtLabel).toBe('2026-12-23 10:30 UTC');
        expect(view.scopeLabel).toBe('Cell 5 (plot) · Run 2 · nuke');
        expect(view.detached).toBe(false);
        expect(view.summary.kind).toBe('endpoint');
        if (view.summary.kind === 'endpoint') {
            expect(view.summary.endpoint.shortLabel).toBe('At 20 cm: Concrete 4.979%, Steel 0.010%');
        }
        expect(view.ref).toEqual({ kind: 'pin', pinId: 'pin-1' });

        const detached = buildInspectorPinView({
            pin: pin({ detached: true }),
            projection,
            sourceCellExists: false
        });
        expect(detached.detached).toBe(true);
        expect(detached.detachedLabel).toBe('Source detached');
        const missingCell = buildInspectorPinView({ pin: pin(), projection, sourceCellExists: false });
        expect(missingCell.detachedLabel).toBe('Source cell missing');
        expect(formatPinTimestamp(Number.NaN)).toBe('unknown time');
    });

    it('uses the captured user-facing source cell label and never substitutes the internal handle', () => {
        const sweepPin = pin({
            label: 'Sweep thickness = 30 cm · Cell 3 (exec-cell)',
            source: { documentKey: 'doc-key', cellHandle: 2, cellId: 'exec-cell', outputId: 'out-30' },
            sourceCellLabel: 'Cell 3 (exec-cell)',
            runLabel: 'Run 8',
            targetDisplayName: 'nuke'
        });
        const view = buildInspectorPinView({ pin: sweepPin, projection });
        expect(view.title).toContain('Cell 3 (exec-cell)');
        expect(view.scopeLabel).toBe('Cell 3 (exec-cell) · Run 8 · nuke');
        expect(view.scopeLabel).not.toContain('Cell 2');

        const legacy = pin({
            source: { documentKey: 'doc-key', cellHandle: 91, outputId: 'legacy-out' },
            sourceCellLabel: undefined,
            runLabel: 'Run 4',
            targetDisplayName: 'nuke'
        });
        const legacyView = buildInspectorPinView({ pin: legacy, projection });
        expect(legacyView.scopeLabel).toBe('Run 4 · nuke');
        expect(legacyView.scopeLabel).not.toContain('91');
        expect(legacyView.scopeLabel).not.toMatch(/\bCell\b/);
    });

    it('appends the run to pin compare choices once so repeated values stay distinguishable', () => {
        const first = pin({
            pinId: 'pin-30-run-4',
            label: 'Sweep thickness = 30 cm · Cell 3 (exec-cell)',
            source: { documentKey: 'doc-key', cellHandle: 2, cellId: 'exec-cell', outputId: 'out-a' },
            sourceCellLabel: 'Cell 3 (exec-cell)',
            runLabel: 'Run 4',
            outputId: 'out-a'
        });
        const repeated = pin({
            pinId: 'pin-30-run-8',
            label: 'Sweep thickness = 30 cm · Cell 3 (exec-cell)',
            source: { documentKey: 'doc-key', cellHandle: 2, cellId: 'exec-cell', outputId: 'out-b' },
            sourceCellLabel: 'Cell 3 (exec-cell)',
            runLabel: 'Run 8',
            outputId: 'out-b'
        });
        const withRunAlready = pin({
            pinId: 'pin-generic',
            label: 'Cell 5 (plot) · Run 2',
            runLabel: 'Run 2'
        });
        const choices = buildCompareChoices({ pins: [first, repeated, withRunAlready], outputs: [] });
        expect(choices.map((choice) => choice.label)).toEqual([
            'Sweep thickness = 30 cm · Cell 3 (exec-cell) · Run 4',
            'Sweep thickness = 30 cm · Cell 3 (exec-cell) · Run 8',
            'Cell 5 (plot) · Run 2'
        ]);
        expect(new Set(choices.map((choice) => choice.label)).size).toBe(3);
    });

    it('lists pin and current-output choices and validates two distinct refs', () => {
        const outputs = [
            outputRecord({ cellHandle: 5, outputId: 'out-1', cellLabel: 'Cell 5 (plot)', projection }),
            outputRecord({ cellHandle: 7, outputId: 'out-2', cellLabel: 'Cell 7', projection })
        ];
        const choices = buildCompareChoices({ pins: [pin({ pinId: 'pin-a' }), pin({ pinId: 'pin-b' })], outputs });
        expect(choices.map((choice) => [choice.key, choice.group])).toEqual([
            ['pin:pin-a', 'pins'],
            ['pin:pin-b', 'pins'],
            ['output:doc-key:5:out-1', 'outputs'],
            ['output:doc-key:7:out-2', 'outputs']
        ]);
        expect(resultRefKey({ kind: 'pin', pinId: 'pin-a' })).toBe('pin:pin-a');
        expect(resultRefKey({ kind: 'output', documentKey: 'doc-key', cellHandle: 5, outputId: 'out-1' })).toBe('output:doc-key:5:out-1');
        expect(validateCompareSelection(choices, undefined, 'pin:pin-b')).toMatchObject({
            ok: false,
            reason: 'Choose a baseline result.'
        });
        expect(validateCompareSelection(choices, 'pin:pin-a', 'pin:pin-a')).toMatchObject({
            ok: false,
            reason: 'Choose two different results.'
        });
        const valid = validateCompareSelection(choices, 'pin:pin-a', 'output:doc-key:7:out-2');
        expect(valid.ok).toBe(true);
        expect(valid.baseline?.ref).toEqual({ kind: 'pin', pinId: 'pin-a' });
        const latestRef: ResultItemRef = valid.latest?.ref as ResultItemRef;
        expect(latestRef).toEqual({
            kind: 'output',
            documentKey: 'doc-key',
            cellHandle: 7,
            outputId: 'out-2',
            identity: { documentKey: 'doc-key', cellHandle: 7, outputId: 'out-2' }
        });
    });
});
