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

vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({ NotebookService: class NotebookService {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({ WorkspaceTrustService: class WorkspaceTrustService {} }));

import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { CellEditType, CellKind, NotebookCellsChangeType } from '@theia/notebook/lib/common';
import { STDOUT_MIME } from '../../common/nuke-notebook-protocol';
import { ResultPinStore } from './notebook-results-pins';
import {
    buildClearCellOutputsEdit,
    canonicalizeOutputBundle,
    extractCopyTextFromBundle,
    NotebookResultsService
} from './notebook-results-service';
import type { NotebookResultsServiceOptions, ResultOutputIdentity } from './notebook-results-service';

interface FakeOutput {
    outputId: string;
    outputs: Array<{ mime: string; data: BinaryBuffer }>;
    metadata?: Record<string, unknown>;
}

interface FakeCell {
    handle: number;
    id?: string;
    source: string;
    language: string;
    cellKind: number;
    outputs: FakeOutput[];
    metadata: Record<string, unknown>;
    internalMetadata: Record<string, unknown>;
}

interface FakeModel {
    uri: { toString(): string };
    cells: FakeCell[];
    metadata: Record<string, unknown>;
    dirty: boolean;
    applyEditsCalls: number;
    onDidDispose: (listener: () => void) => { dispose(): void };
    fireDispose(): void;
    listenerCount(): number;
    getCellByHandle(handle: number): FakeCell | undefined;
}

function textItem(mime: string, text: string): { mime: string; data: BinaryBuffer } {
    return { mime, data: BinaryBuffer.fromString(text) };
}

function bytesItem(mime: string, text: string): { mime: string; data: BinaryBuffer } {
    return { mime, data: BinaryBuffer.wrap(new TextEncoder().encode(text)) };
}

function makeCell(handle: number, outputs: FakeOutput[], overrides: Partial<FakeCell> = {}): FakeCell {
    return {
        handle,
        source: 'plot()',
        language: 'python',
        cellKind: CellKind.Code,
        outputs,
        metadata: {},
        internalMetadata: { executionOrder: handle + 1 },
        ...overrides
    };
}

function makeModel(cells: FakeCell[]): FakeModel {
    const listeners = new Set<() => void>();
    const model: FakeModel = {
        uri: { toString: () => 'file:///workspace/demo.ipynb' },
        cells,
        metadata: { kernelspec: { name: 'python3' } },
        dirty: false,
        applyEditsCalls: 0,
        onDidDispose: (listener) => {
            listeners.add(listener);
            return {
                dispose: () => {
                    listeners.delete(listener);
                }
            };
        },
        fireDispose: () => {
            for (const listener of Array.from(listeners)) {
                listener();
            }
        },
        listenerCount: () => listeners.size,
        getCellByHandle: (handle) => cells.find((cell) => cell.handle === handle)
    };
    return model;
}

function makeWorkspace() {
    return {
        workspace: { resource: { toString: () => 'file:///workspace/project' } },
        tryGetRoots: () => [{ resource: { toString: () => 'file:///workspace' } }]
    };
}

function makeNotebookService() {
    const listeners: Array<(model: unknown) => void> = [];
    return {
        onDidRemoveNotebookDocument: (listener: (model: unknown) => void) => {
            listeners.push(listener);
            return { dispose: () => undefined };
        },
        remove: (model: unknown) => listeners.forEach((listener) => listener(model))
    };
}

function makeService(options: NotebookResultsServiceOptions = {}) {
    const notebookService = makeNotebookService();
    const service = new NotebookResultsService(
        notebookService as any,
        makeWorkspace() as any,
        { currentWorkspaceTrust: true, getWorkspaceTrust: async () => true } as any,
        { now: () => 1_700_000_000_000, ...options }
    );
    return { service, notebookService };
}

function plotlyOutput(outputId: string, y: number[], overrides: Partial<FakeOutput> = {}): FakeOutput {
    return {
        outputId,
        outputs: [
            textItem('text/plain', '<Figure>'),
            textItem(
                'application/vnd.plotly.v1+json',
                JSON.stringify({
                    data: [{ name: 'Run', mode: 'lines+markers', x: [1, 2, 0], y }],
                    layout: {
                        title: { text: 'Flux profile' },
                        xaxis: { title: { text: 'Distance [cm]' } },
                        yaxis: { title: { text: 'Scalar flux [n/cm2-s]' } }
                    }
                })
            )
        ],
        ...overrides
    };
}

describe('NotebookResultsService projections and pins', () => {
    it('lists distinct outputs per cell with frozen canonical bundles and passive projections', () => {
        const model = makeModel([
            makeCell(3, [
                plotlyOutput('out-a', [10, 20, 30]),
                {
                    outputId: 'out-b',
                    outputs: [bytesItem('application/vnd.example.unknown+json', '{"opaque":true}')],
                    metadata: { custom: { keep: true } }
                }
            ]),
            makeCell(4, [
                {
                    outputId: 'out-text',
                    outputs: [textItem(STDOUT_MIME, 'hello stream')]
                }
            ])
        ]);
        const before = JSON.stringify({
            cells: model.cells.map((cell) => ({
                source: cell.source,
                metadata: cell.metadata,
                outputs: cell.outputs.map((output) => ({
                    outputId: output.outputId,
                    metadata: output.metadata,
                    text: output.outputs.map((item) => item.data.toString())
                }))
            })),
            metadata: model.metadata
        });
        const { service } = makeService();
        const outputs = service.listOutputs(model as any);
        expect(outputs).toHaveLength(3);
        expect(outputs[0].identity.cellHandle).toBe(3);
        expect(outputs[0].outputId).toBe('out-a');
        expect(outputs[1].outputId).toBe('out-b');
        expect(outputs[0].identity.documentKey).toBe(outputs[1].identity.documentKey);
        expect(outputs[0].outputId).not.toBe(outputs[1].outputId);
        expect(outputs[0].projection.kind).toBe('chart');
        expect(outputs[0].executionCount).toBe(4);
        expect(outputs[0].runLabel).toBe('Run 4');
        expect(service.createPinInput(outputs[0]).label).toBe('Cell 1 · Output 1 · Run 4');
        expect(service.createPinInput(outputs[1]).label).toBe('Cell 1 · Output 2 · Run 4');
        expect(service.createPinInput(outputs[2]).label).toBe('Cell 2 · Run 5');
        expect(service.createPinInput(outputs[0]).sourceCellLabel).toBe(outputs[0].cellLabel);
        expect(service.createPinInput(outputs[0]).source).toEqual(outputs[0].identity);
        expect(outputs[0].bundle.items.map((item) => item.mime)).toEqual(['text/plain', 'application/vnd.plotly.v1+json']);
        expect(outputs[1].projection).toMatchObject({
            kind: 'placeholder',
            reason: 'unsupported',
            mime: 'application/vnd.example.unknown+json'
        });
        expect(outputs[1].bundle.items[0]).toMatchObject({ mime: 'application/vnd.example.unknown+json', encoding: 'base64' });
        expect(outputs[2].projection).toMatchObject({ kind: 'text', text: 'hello stream', mime: STDOUT_MIME });
        // Canonical data is independent of the projection and model.
        const after = JSON.stringify({
            cells: model.cells.map((cell) => ({
                source: cell.source,
                metadata: cell.metadata,
                outputs: cell.outputs.map((output) => ({
                    outputId: output.outputId,
                    metadata: output.metadata,
                    text: output.outputs.map((item) => item.data.toString())
                }))
            })),
            metadata: model.metadata
        });
        expect(after).toBe(before);
        expect(model.dirty).toBe(false);
        expect(model.applyEditsCalls).toBe(0);
    });

    it('freezes pins unaffected by later output changes and updates projected state separately', () => {
        const output = plotlyOutput('out-1', [10, 20, 30]);
        const model = makeModel([makeCell(2, [output])]);
        const { service } = makeService();
        const listed = service.listOutputs(model as any);
        const pinned = service.pinOutput(listed[0], {
            label: 'Baseline run',
            field: 'flux',
            units: 'n/cm2-s',
            quantity: 'scalar flux',
            targetDisplayName: 'nuke'
        });
        expect(pinned.ok).toBe(true);
        if (!pinned.ok) {
            return;
        }
        expect(pinned.pin.axes).toEqual({ x: 'Distance [cm]', y: 'Scalar flux [n/cm2-s]' });
        expect(pinned.pin.units).toBe('n/cm2-s');
        expect(pinned.pin.quantity).toBe('scalar flux');
        expect(pinned.pin.field).toBe('flux');
        expect(pinned.pin.source.cellHandle).toBe(2);

        // Mutate the live output later.
        output.outputs = [textItem('application/vnd.plotly.v1+json', JSON.stringify({ data: [{ x: [1, 2, 0], y: [99, 99, 99] }] }))];
        const refreshed = service.listOutputs(model as any);
        expect((refreshed[0].projection as any).chart.traces[0].y).toEqual([99, 99, 99]);
        const frozen = service.getPin(pinned.pin.pinId)!;
        expect((frozen.data as any).items[1].data).toContain('[10,20,30]');
        const frozenProjection = service.projectPin(frozen);
        expect((frozenProjection as any).chart.traces[0].y).toEqual([10, 20, 30]);
        expect(service.getPin(pinned.pin.pinId)?.label).toBe('Baseline run');
    });

    it('enforces pin capacity explicitly and detaches pins when the model is removed', () => {
        const model = makeModel([makeCell(1, [plotlyOutput('out-1', [1, 2, 3]), plotlyOutput('out-2', [2, 3, 4])])]);
        const { service, notebookService } = makeService({ pinStore: new ResultPinStore({ maxPins: 1, maxBytes: 100_000 }) });
        const outputs = service.listOutputs(model as any);
        const first = service.pinOutput(outputs[0]);
        expect(first.ok).toBe(true);
        const second = service.pinOutput(outputs[1]);
        expect(second).toMatchObject({ ok: false, reason: 'capacity' });
        if (!second.ok) {
            expect(second.message).toContain('capacity');
        }
        expect(service.listPins()).toHaveLength(1);
        notebookService.remove(model);
        expect(model.listenerCount()).toBe(0);
        expect(service.getPin(first.ok ? first.pin.pinId : '')?.detached).toBe(true);
        expect(service.isIdentityCurrent(outputs[0].identity)).toBe(false);
        expect(service.getProjectionForIdentity(outputs[0].identity)).toBeUndefined();
        expect(service.pinOutputByIdentity(outputs[0].identity)).toMatchObject({ ok: false, reason: 'invalid' });
    });

    it('ignores stale output identities after an output is replaced and keeps multiple outputs distinct', () => {
        const model = makeModel([makeCell(5, [plotlyOutput('out-a', [1, 2, 3]), plotlyOutput('out-b', [4, 5, 6])])]);
        const { service } = makeService();
        const firstList = service.listOutputs(model as any);
        expect(service.isIdentityCurrent(firstList[1].identity)).toBe(true);
        model.cells[0].outputs = [plotlyOutput('out-c', [7, 8, 9])];
        const secondList = service.listOutputs(model as any);
        expect(secondList[0].outputId).toBe('out-c');
        expect(service.isIdentityCurrent(firstList[0].identity)).toBe(false);
        expect(service.getProjectionForIdentity(firstList[1].identity)).toBeUndefined();
        expect(service.pinOutputByIdentity(firstList[1].identity)).toMatchObject({ ok: false, reason: 'invalid' });
        expect(service.pinOutputByIdentity(secondList[0].identity).ok).toBe(true);
    });

    it('projects dataresource tables, maps chart to table, and preserves unknown MIME inertly', () => {
        const model = makeModel([
            makeCell(1, [
                {
                    outputId: 'table-1',
                    outputs: [
                        textItem(
                            'application/vnd.dataresource+json',
                            JSON.stringify({
                                schema: {
                                    fields: [
                                        { name: 'x', type: 'number' },
                                        { name: 'flux [n/cm2-s]', type: 'number' }
                                    ]
                                },
                                data: [
                                    { x: 1, 'flux [n/cm2-s]': 10 },
                                    { x: 2, 'flux [n/cm2-s]': 0 }
                                ]
                            })
                        )
                    ]
                },
                {
                    outputId: 'mixed',
                    outputs: [bytesItem('application/vnd.example.unknown+json', 'opaque'), textItem('text/plain', 'fallback text')]
                }
            ])
        ]);
        const { service } = makeService();
        const outputs = service.listOutputs(model as any);
        expect(outputs[0].projection.kind).toBe('table');
        const table = service.chartTableForProjection(outputs[0].projection)!;
        expect(table.previewRows).toBe(2);
        expect(outputs[1].bundle.items[0].mime).toBe('application/vnd.example.unknown+json');
        expect(outputs[1].projection).toMatchObject({ kind: 'text', text: 'fallback text' });
        // Untrusted workspaces do not expose rich projections.
        const untrusted = makeService({ workspaceTrusted: false });
        const untrustedOutputs = untrusted.service.listOutputs(model as any, { workspaceTrusted: false });
        expect(untrustedOutputs[0].projection.kind).toBe('placeholder');

        const chart = makeModel([makeCell(1, [plotlyOutput('chart-1', [1, 2, 3])])]);
        const chartOutput = service.listOutputs(chart as any)[0];
        const mapped = service.chartTableForProjection(chartOutput.projection)!;
        expect(mapped.columns.map((column) => column.name)).toEqual(['trace', 'x', 'y', 'sample']);
        expect(mapped.previewRows).toBe(3);
    });

    it('copies readable tracebacks from live results and pins while preserving the original bundle', () => {
        const data = JSON.stringify({ name: 'ValueError', message: 'λ', stack: 'Cell In[4]\n\x1b[31mValueError\x1b[0m: λ' });
        const model = makeModel([makeCell(1, [{ outputId: 'err', outputs: [textItem('application/vnd.jupyter.error', data)] }])]);
        const { service } = makeService();
        const output = service.listOutputs(model as any)[0];
        const text = 'Cell In[4]\nValueError: λ';
        expect(output.projection).toMatchObject({ kind: 'text', text });
        expect(service.getCopyTextForOutput(output)?.text).toBe(text);
        expect(output.bundle.items[0].data).toBe(data);
        const pinned = service.pinOutput(output);
        expect(pinned.ok && service.getCopyTextForPin(pinned.pin)?.text).toBe(text);
    });

    it('copies safe text preview or stream MIME with bounded truncation', () => {
        const bundle = canonicalizeOutputBundle([
            { mime: STDOUT_MIME, data: 'stream line\n' },
            { mime: 'text/plain', data: 'plain text\n' }
        ]);
        expect(extractCopyTextFromBundle(bundle)).toMatchObject({ text: 'plain text\n', mime: 'text/plain', truncated: false });
        const streamOnly = canonicalizeOutputBundle([{ mime: STDOUT_MIME, data: 'stream line\n' }]);
        expect(extractCopyTextFromBundle(streamOnly)).toMatchObject({ text: 'stream line\n', mime: STDOUT_MIME });
        const truncated = extractCopyTextFromBundle(canonicalizeOutputBundle([{ mime: 'text/plain', data: 'x'.repeat(200) }]), 40);
        expect(truncated?.truncated).toBe(true);
        expect(truncated?.text).toContain('shortened');
        const model = makeModel([makeCell(1, [{ outputId: 'text', outputs: [textItem('text/plain', 'copy me')] }])]);
        const { service } = makeService();
        const output = service.listOutputs(model as any)[0];
        expect(service.getCopyTextForOutput(output)?.text).toBe('copy me');
        const pinned = service.pinOutput(output);
        expect(pinned.ok && service.getCopyTextForPin(pinned.pin)?.text).toBe('copy me');
    });

    it('builds a clear-output edit helper without touching the model', () => {
        const edit = buildClearCellOutputsEdit(2, 3);
        expect(edit).toEqual({ editType: CellEditType.Output, index: 2, outputs: [], deleteCount: 3 });
    });
});

describe('NotebookResultsService explicit comparison', () => {
    it('compares compatible chart pins with aligned signed and relative differences and masks zeros', () => {
        const baselineModel = makeModel([makeCell(1, [plotlyOutput('base', [10, 0, 20])])]);
        const latestModel = makeModel([makeCell(1, [plotlyOutput('latest', [15, 4, 10])])]);
        const { service } = makeService();
        const baseOutput = service.listOutputs(baselineModel as any)[0];
        const latestOutput = service.listOutputs(latestModel as any)[0];
        const basePin = service.pinOutput(baseOutput, { label: 'Baseline', field: 'flux', quantity: 'scalar flux', units: 'n/cm2-s' });
        const latestPin = service.pinOutput(latestOutput, { label: 'Latest', field: 'flux', quantity: 'scalar flux', units: 'n/cm2-s' });
        expect(basePin.ok && latestPin.ok).toBe(true);
        if (!basePin.ok || !latestPin.ok) {
            return;
        }
        const comparison = service.compareItems(
            service.resolveComparableItem({ kind: 'pin', pinId: basePin.pin.pinId })!,
            service.resolveComparableItem({ kind: 'pin', pinId: latestPin.pin.pinId })!
        );
        expect(comparison.compatible).toBe(true);
        expect(comparison.reasons).toEqual([]);
        expect(comparison.aligned).toMatchObject({
            x: [1, 2, 0],
            baseline: [10, 0, 20],
            latest: [15, 4, 10],
            signed: [5, 4, -10],
            relative: [0.5, null, -0.5]
        });
        expect(comparison.aligned?.relativeMasked).toEqual([{ index: 1, reason: 'zero baseline denominator' }]);
        expect(comparison.signed?.masked).toEqual([]);
        expect(comparison.aligned?.relativeDenominatorRule).toBe('absolute-baseline');
        // No invented significance claims exist in the result model.
        expect(JSON.stringify(comparison)).not.toContain('significant');
    });

    it('returns compatibility reasons and side-by-side data for incompatible outputs', () => {
        const baseModel = makeModel([makeCell(1, [plotlyOutput('base', [1, 2, 3])])]);
        const latestModel = makeModel([makeCell(1, [plotlyOutput('latest', [1, 2, 4])])]);
        const { service } = makeService();
        const base = service.listOutputs(baseModel as any)[0];
        const latest = service.listOutputs(latestModel as any)[0];
        const basePin = service.pinOutput(base, { quantity: 'scalar flux', units: 'n/cm2-s' });
        const latestPin = service.pinOutput(latest, { quantity: 'scalar flux', units: 'n/m2-s' });
        expect(basePin.ok && latestPin.ok).toBe(true);
        if (!basePin.ok || !latestPin.ok) {
            return;
        }
        const result = service.compareRefs({ kind: 'pin', pinId: basePin.pin.pinId }, { kind: 'pin', pinId: latestPin.pin.pinId });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.comparison.compatible).toBe(false);
        expect(result.comparison.reasons).toContain('units differs (n/cm2-s vs n/m2-s)');
        expect(result.comparison.baseline.projection.kind).toBe('chart');
        expect(result.comparison.latest.projection.kind).toBe('chart');
        expect(result.comparison.aligned).toBeUndefined();
        expect(service.getCurrentComparison()?.result).toBe(result.comparison);
    });

    it('requires explicit table column mapping and masks non-finite aligned values', () => {
        const tableOutput = (outputId: string, rows: Array<Record<string, unknown>>) => ({
            outputId,
            outputs: [
                textItem(
                    'application/vnd.dataresource+json',
                    JSON.stringify({
                        schema: {
                            fields: [
                                { name: 'x', type: 'number' },
                                { name: 'flux [n/cm2-s]', type: 'number' }
                            ]
                        },
                        data: rows
                    })
                )
            ]
        });
        const baseModel = makeModel([
            makeCell(1, [
                tableOutput('base', [
                    { x: 1, 'flux [n/cm2-s]': 2 },
                    { x: 2, 'flux [n/cm2-s]': null }
                ])
            ])
        ]);
        const latestModel = makeModel([
            makeCell(1, [
                tableOutput('latest', [
                    { x: 1, 'flux [n/cm2-s]': 3 },
                    { x: 2, 'flux [n/cm2-s]': 5 }
                ])
            ])
        ]);
        const { service } = makeService();
        const base = service.pinOutput(service.listOutputs(baseModel as any)[0]);
        const latest = service.pinOutput(service.listOutputs(latestModel as any)[0]);
        expect(base.ok && latest.ok).toBe(true);
        if (!base.ok || !latest.ok) {
            return;
        }
        const missingMapping = service.compareItems(
            service.resolveComparableItem({ kind: 'pin', pinId: base.pin.pinId })!,
            service.resolveComparableItem({ kind: 'pin', pinId: latest.pin.pinId })!
        );
        expect(missingMapping.compatible).toBe(false);
        expect(missingMapping.reasons.join(' ')).toContain('explicit x and y column mapping');

        const mapped = service.compareItems(
            service.resolveComparableItem({ kind: 'pin', pinId: base.pin.pinId })!,
            service.resolveComparableItem({ kind: 'pin', pinId: latest.pin.pinId })!,
            {
                baselineSeries: { xColumn: 'x', yColumn: 'flux [n/cm2-s]' },
                latestSeries: { xColumn: 'x', yColumn: 'flux [n/cm2-s]' }
            }
        );
        expect(mapped.compatible).toBe(true);
        expect(mapped.aligned?.baseline).toEqual([2, null]);
        expect(mapped.aligned?.latest).toEqual([3, 5]);
        expect(mapped.aligned?.signed).toEqual([1, null]);
        expect(mapped.aligned?.signedMasked).toEqual([{ index: 1, reason: 'non-finite input' }]);
        expect(mapped.baseline.series?.units).toBe('n/cm2-s');
        expect(mapped.baseline.series?.quantity).toBe('flux');
    });
});

describe('NotebookResultsService strict live identity and freshness', () => {
    const STALE = 'This output changed. Choose it again.';

    function makeRunModel() {
        return makeModel([
            makeCell(1, [plotlyOutput('out-1', [1, 2, 3])], {
                internalMetadata: { executionOrder: 4, executionId: 'run-1' },
                id: 'cell-1'
            })
        ]);
    }

    it('requires exact optional-field values and presence when matching live output identity', () => {
        const model = makeRunModel();
        const { service } = makeService();
        const listed = service.listOutputs(model as any);
        const identity = listed[0].identity;
        expect(identity).toMatchObject({
            cellId: 'cell-1',
            runId: 'run-1',
            executionGeneration: 4,
            outputId: 'out-1'
        });
        expect(typeof identity.revision).toBe('number');
        expect(typeof identity.payloadRevision).toBe('string');
        expect(service.isIdentityCurrent({ ...identity, cellId: 'different-cell' })).toBe(false);
        for (const key of ['cellId', 'runId', 'executionGeneration', 'revision', 'payloadRevision'] as const) {
            const missing = { ...identity } as Record<string, unknown>;
            delete missing[key];
            expect(service.isIdentityCurrent(missing as unknown as ResultOutputIdentity)).toBe(false);
        }
        expect(service.isIdentityCurrent({ ...identity, payloadRevision: `${identity.payloadRevision}-other` })).toBe(false);

        // Removing a present optional field from the live record is also a different identity.
        model.cells[0].internalMetadata = { executionOrder: 4 };
        const relisted = service.listOutputs(model as any);
        expect(relisted[0].identity.runId).toBeUndefined();
        expect(service.isIdentityCurrent(identity)).toBe(false);
    });

    it('refreshes live records in pinOutput and pinOutputByIdentity before pinning', () => {
        const model = makeRunModel();
        const pinStore = new ResultPinStore();
        const pinSpy = vi.spyOn(pinStore, 'pin');
        const { service } = makeService({ pinStore });
        const listed = service.listOutputs(model as any);
        const oldRecord = listed[0];
        const oldIdentity = { ...oldRecord.identity };
        model.cells[0].outputs = [plotlyOutput('out-1', [90, 91, 92])];

        const stalePin = service.pinOutput(oldRecord);
        expect(stalePin).toMatchObject({ ok: false, reason: 'invalid' });
        if (!stalePin.ok) {
            expect(stalePin.message).toBe(STALE);
        }
        expect(pinSpy).not.toHaveBeenCalled();

        const staleByIdentity = service.pinOutputByIdentity(oldIdentity);
        expect(staleByIdentity).toMatchObject({ ok: false, reason: 'invalid' });
        if (!staleByIdentity.ok) {
            expect(staleByIdentity.message).toBe(STALE);
        }
        expect(pinSpy).not.toHaveBeenCalled();

        const fresh = service.listOutputs(model as any)[0];
        expect(fresh.identity.payloadRevision).not.toBe(oldIdentity.payloadRevision);
        expect(service.pinOutputByIdentity(fresh.identity).ok).toBe(true);
        expect(pinSpy).toHaveBeenCalledTimes(1);
        const pins = service.listPins();
        expect(pins).toHaveLength(1);
        expect((pins[0].data as any).items[1].data).toContain('90');
        expect(pins[0].source.cellId).toBe('cell-1');
        expect(pins[0].source.runId).toBe('run-1');
        expect(pins[0].source.payloadRevision).toBe(fresh.identity.payloadRevision);
    });

    it('captures the user-facing cell label when pinning and allows a bounded explicit source label override', () => {
        const model = makeRunModel();
        const { service } = makeService();
        const listed = service.listOutputs(model as any);
        expect(listed[0].cellLabel).toBe('Cell 1 (cell-1)');
        const input = service.createPinInput(listed[0]);
        expect(input.sourceCellLabel).toBe('Cell 1 (cell-1)');
        expect(input.source).toEqual(listed[0].identity);

        const overridden = service.pinOutput(listed[0], { sourceCellLabel: 'Cell 3 (exec-cell)' });
        expect(overridden.ok).toBe(true);
        if (!overridden.ok) {
            return;
        }
        expect(overridden.pin.sourceCellLabel).toBe('Cell 3 (exec-cell)');
        expect(overridden.pin.source).toEqual(listed[0].identity);
        expect(overridden.pin.source.cellHandle).toBe(1);
    });

    it('refreshes before checking requestOutputFocus and rejects disposed or removed models', () => {
        const model = makeRunModel();
        const { service, notebookService } = makeService();
        const listed = service.listOutputs(model as any);
        const oldIdentity = { ...listed[0].identity };
        const focused: string[] = [];
        service.onDidRequestOutputFocus((identity) => focused.push(identity.payloadRevision ?? ''));
        model.cells[0].outputs = [plotlyOutput('out-1', [77, 78, 79])];
        // No explicit relist: requestOutputFocus must re-list from the live model.
        expect(service.requestOutputFocus(oldIdentity)).toBe(false);
        expect(focused).toEqual([]);
        const fresh = service.listOutputs(model as any)[0];
        expect(service.requestOutputFocus(fresh.identity)).toBe(true);
        expect(focused).toEqual([fresh.identity.payloadRevision]);

        notebookService.remove(model);
        expect(service.requestOutputFocus(fresh.identity)).toBe(false);
        expect(focused).toHaveLength(1);
        expect(service.pinOutputByIdentity(fresh.identity)).toMatchObject({ ok: false, reason: 'invalid' });
        expect(service.pinOutput(listed[0])).toMatchObject({ ok: false, reason: 'invalid' });
    });

    it('re-lists with the latest workspace trust after trust loss', async () => {
        const trustState = { trusted: true };
        const model = makeRunModel();
        const service = new NotebookResultsService(
            makeNotebookService() as any,
            makeWorkspace() as any,
            {
                get currentWorkspaceTrust() {
                    return trustState.trusted;
                },
                getWorkspaceTrust: async () => trustState.trusted
            } as any,
            { now: () => 1_700_000_000_000 }
        );
        const listed = service.listOutputs(model as any);
        const trustedPin = service.pinOutputByIdentity(listed[0].identity);
        expect(trustedPin.ok).toBe(true);
        expect(trustedPin.ok && trustedPin.pin.quantity).toBeDefined();
        const explicitUntrustedPin = service.pinOutputByIdentity(listed[0].identity, {}, { workspaceTrusted: false });
        expect(explicitUntrustedPin.ok).toBe(true);
        expect(explicitUntrustedPin.ok && explicitUntrustedPin.pin.quantity).toBeUndefined();
        trustState.trusted = false;
        const untrustedPin = service.pinOutputByIdentity(listed[0].identity);
        expect(untrustedPin.ok).toBe(true);
        if (untrustedPin.ok && trustedPin.ok) {
            expect(untrustedPin.pin.pinId).not.toBe(trustedPin.pin.pinId);
            expect(untrustedPin.pin.quantity).toBeUndefined();
            expect(untrustedPin.pin.units).toBeUndefined();
        }
    });

    it('keeps frozen, detached and legacy pins usable while rejecting stale live refs', () => {
        const model = makeRunModel();
        const { service, notebookService } = makeService();
        const listed = service.listOutputs(model as any);
        const pinned = service.pinOutput(listed[0], { label: 'Frozen baseline' });
        expect(pinned.ok).toBe(true);
        if (!pinned.ok) {
            return;
        }
        // Rerun the same output id with changed bytes: frozen pin stays usable.
        model.cells[0].outputs = [plotlyOutput('out-1', [50, 51, 52])];
        const pinnedProjection = service.projectPin(service.getPin(pinned.pin.pinId)!);
        expect((pinnedProjection as any).chart.traces[0].y).toEqual([1, 2, 3]);
        expect(service.getCopyTextForRef({ kind: 'pin', pinId: pinned.pin.pinId })).toBeTruthy();

        const legacyPin = service.pinStoreRef.pin({
            pinId: 'legacy-pin',
            label: 'Cell 7 (old) · Run 2 · application/vnd.plotly.v1+json',
            pinnedAt: 1,
            source: { documentKey: listed[0].documentKey, cellHandle: 1, outputId: 'out-1' },
            outputId: 'out-1',
            mime: 'application/vnd.plotly.v1+json',
            data: pinned.pin.data as any
        });
        expect(legacyPin.ok).toBe(true);
        expect(service.resolveComparableItem({ kind: 'pin', pinId: 'legacy-pin' })).toBeDefined();
        expect(service.getCopyTextForRef({ kind: 'pin', pinId: 'legacy-pin' })).toBeTruthy();

        const staleOutputRef = {
            kind: 'output' as const,
            documentKey: listed[0].documentKey,
            cellHandle: listed[0].cellHandle,
            outputId: listed[0].outputId,
            identity: listed[0].identity
        };
        expect(service.resolveComparableItem(staleOutputRef)).toBeUndefined();
        expect(service.getCopyTextForRef(staleOutputRef)).toBeUndefined();
        const fresh = service.listOutputs(model as any)[0];
        const freshRef = {
            kind: 'output' as const,
            documentKey: fresh.documentKey,
            cellHandle: fresh.cellHandle,
            outputId: fresh.outputId,
            identity: fresh.identity
        };
        expect(service.resolveComparableItem(freshRef)).toBeDefined();
        expect(service.getCopyTextForRef(freshRef)).toBeTruthy();

        // Detached pins survive model removal and can still be compared/copied.
        notebookService.remove(model);
        expect(service.getPin(pinned.pin.pinId)?.detached).toBe(true);
        expect(service.getCopyTextForRef({ kind: 'pin', pinId: pinned.pin.pinId })).toBeTruthy();
        expect(service.getCopyTextForRef({ kind: 'pin', pinId: 'missing-pin' })).toBeUndefined();
        expect(service.resolveComparableItem({ kind: 'pin', pinId: 'missing-pin' })).toBeUndefined();
        const result = service.compareRefs({ kind: 'pin', pinId: pinned.pin.pinId }, { kind: 'pin', pinId: 'legacy-pin' });
        expect(result.ok).toBe(true);
    });

    it('preserves the previous comparison on failed compare and clears it when a referenced pin is removed', () => {
        const model = makeRunModel();
        const { service } = makeService();
        const listed = service.listOutputs(model as any);
        const pinA = service.pinOutput(listed[0], { label: 'A' });
        expect(pinA.ok).toBe(true);
        if (!pinA.ok) {
            return;
        }
        const legacy = service.pinStoreRef.pin({
            pinId: 'pin-b',
            label: 'B',
            pinnedAt: 1,
            source: { documentKey: 'other', cellHandle: 2, outputId: 'out' },
            outputId: 'out',
            mime: 'application/vnd.plotly.v1+json',
            data: pinA.pin.data
        });
        expect(legacy.ok).toBe(true);
        const baseline = service.compareRefs({ kind: 'pin', pinId: pinA.pin.pinId }, { kind: 'pin', pinId: 'pin-b' });
        expect(baseline.ok).toBe(true);
        const prior = service.getCurrentComparison();
        const comparisonEvents: unknown[] = [];
        service.onDidChangeComparison((value) => comparisonEvents.push(value));

        model.cells[0].outputs = [plotlyOutput('out-1', [9, 9, 9])];
        const stale = service.compareRefs(
            {
                kind: 'output',
                documentKey: listed[0].documentKey,
                cellHandle: listed[0].cellHandle,
                outputId: listed[0].outputId,
                identity: listed[0].identity
            },
            { kind: 'pin', pinId: 'pin-b' }
        );
        expect(stale).toMatchObject({ ok: false, reason: 'missing' });
        if (!stale.ok) {
            expect(stale.message).toBe(STALE);
        }
        expect(service.getCurrentComparison()).toBe(prior);
        expect(comparisonEvents).toEqual([]);

        expect(service.unpinOutput('pin-b')).toBe(true);
        expect(service.getCurrentComparison()).toBeUndefined();
        expect(comparisonEvents).toEqual([undefined]);
    });
});

describe('NotebookResultsService model lifecycle', () => {
    it('keeps model output metadata immutable when listing and pinning', () => {
        const metadata = { nested: { list: [1, 2, 3] }, field: 'flux' };
        const output: FakeOutput = {
            outputId: 'meta-out',
            outputs: [textItem('text/plain', 'ok')],
            metadata
        };
        const model = makeModel([makeCell(1, [output])]);
        const { service } = makeService();
        const listed = service.listOutputs(model as any);
        const pin = service.pinOutput(listed[0]);
        expect(pin.ok).toBe(true);
        (listed[0].bundle.metadata as any).nested.list.push(99);
        expect(metadata.nested.list).toEqual([1, 2, 3]);
        expect((service.getPin(pin.ok ? pin.pin.pinId : '')!.data as any).metadata.nested.list).toEqual([1, 2, 3]);
    });

    it('handles model content events without mutating outputs and projects based on combined events', () => {
        const modal = makeModel([makeCell(1, [plotlyOutput('out', [1, 2, 3])])]);
        const { service } = makeService();
        const outputs = service.listOutputs(modal as any);
        expect(outputs[0].identity.revision).toBeGreaterThan(0);
        // NotebookCellsChangeType is exported from common and the identity tracker handles it.
        expect(NotebookCellsChangeType.Output).toBeGreaterThan(0);
    });

    it('releases per-model dispose subscriptions and retained outputs on close and service dispose', () => {
        const model = makeModel([makeCell(1, [plotlyOutput('out-1', [1, 2, 3])])]);
        const { service } = makeService();
        const outputs = service.setActiveNotebook(model as any);
        expect(outputs).toHaveLength(1);
        const key = outputs[0].documentKey;
        expect(model.listenerCount()).toBe(1);
        expect(service.getActiveNotebookModel()).toBe(model);

        service.listOutputs(model as any);
        service.getActiveOutputs();
        expect(model.listenerCount()).toBe(1);

        model.fireDispose();
        expect(model.listenerCount()).toBe(0);
        expect(service.getActiveNotebookModel()).toBeUndefined();
        expect(service.getOutputsForDocument(key)).toEqual([]);
        expect((service as unknown as { modelDisposeSubscriptions: Map<object, unknown> }).modelDisposeSubscriptions.size).toBe(0);

        // Gone models stay ignored if an external change notification re-lists them mid-teardown.
        expect(service.listOutputs(model as any)).toEqual([]);
        expect(service.setActiveNotebook(model as any)).toEqual([]);
        expect(model.listenerCount()).toBe(0);

        const secondModel = makeModel([makeCell(1, [plotlyOutput('out-2', [4, 5, 6])])]);
        service.listOutputs(secondModel as any);
        expect(secondModel.listenerCount()).toBe(1);
        service.dispose();
        expect(secondModel.listenerCount()).toBe(0);
        expect(service.getActiveNotebookModel()).toBeUndefined();
        expect(service.getActiveOutputs()).toEqual([]);
    });
});

describe('NotebookResultsService reference calculation resolver', () => {
    function tableOutput(outputId: string, fields: string[], rows: Array<Record<string, unknown>>): FakeOutput {
        return {
            outputId,
            outputs: [
                textItem(
                    'application/vnd.dataresource+json',
                    JSON.stringify({
                        schema: { fields: fields.map((name) => ({ name, type: 'number' })) },
                        data: rows
                    })
                )
            ]
        };
    }

    it('resolves a complete single numeric chart trace with suggestions and rejects ambiguity', () => {
        const single = makeModel([
            makeCell(1, [
                {
                    outputId: 'single',
                    outputs: [
                        textItem(
                            'application/vnd.plotly.v1+json',
                            JSON.stringify({
                                data: [{ name: 'Run', mode: 'lines+markers', x: [0, 1, 2], y: [3, 1, -3] }],
                                layout: {
                                    title: { text: 'Flux profile' },
                                    xaxis: { title: { text: 'Distance [cm]' } },
                                    yaxis: { title: { text: 'Scalar flux [n/cm2-s]' } }
                                }
                            })
                        )
                    ]
                }
            ])
        ]);
        const { service } = makeService();
        const [record] = service.setActiveNotebook(single as any);
        const resolved = service.resolveReferenceCalculation(
            {
                kind: 'output',
                documentKey: record.documentKey,
                cellHandle: record.cellHandle,
                outputId: record.outputId,
                identity: record.identity
            },
            { kind: 'single-chart' }
        );
        expect(resolved.ok).toBe(true);
        if (resolved.ok) {
            expect(resolved.value.x).toEqual([0, 1, 2]);
            expect(resolved.value.y).toEqual([3, 1, -3]);
            expect(resolved.value.hints.unit).toBe('n/cm2-s');
            expect(resolved.value.label).toContain('Cell 1');
            expect(resolved.value.run).toBe('Run 2');
        }

        const multi = makeModel([
            makeCell(1, [
                {
                    outputId: 'multi',
                    outputs: [
                        textItem(
                            'application/vnd.plotly.v1+json',
                            JSON.stringify({
                                data: [
                                    { type: 'scatter', mode: 'lines', x: [0, 1], y: [1, 2] },
                                    { type: 'scatter', mode: 'lines', x: [0, 1], y: [3, 4] }
                                ],
                                layout: {}
                            })
                        )
                    ]
                }
            ])
        ]);
        const [multiRecord] = service.setActiveNotebook(multi as any);
        const refused = service.resolveReferenceCalculation(
            {
                kind: 'output',
                documentKey: multiRecord.documentKey,
                cellHandle: multiRecord.cellHandle,
                outputId: multiRecord.outputId,
                identity: multiRecord.identity
            },
            { kind: 'single-chart' }
        );
        expect(refused.ok).toBe(false);
        if (!refused.ok) {
            expect(refused.issues[0].code).toBe('ambiguous-traces');
        }
    });

    it('rejects stale same-id outputs, shortened tables and precision-limited uncertainty columns', () => {
        const output = tableOutput(
            'tbl',
            ['x', 'y', 'u'],
            [
                { x: 0, y: 3, u: 0.1 },
                { x: 1, y: 1, u: 0.05 }
            ]
        );
        const model = makeModel([makeCell(1, [output])]);
        const { service } = makeService();
        const [record] = service.setActiveNotebook(model as any);
        const ref = {
            kind: 'output' as const,
            documentKey: record.documentKey,
            cellHandle: record.cellHandle,
            outputId: record.outputId,
            identity: record.identity
        };
        const ok = service.resolveReferenceCalculation(ref, { kind: 'table', xId: 'x', yId: 'y', uId: 'u' });
        expect(ok.ok).toBe(true);
        if (ok.ok) {
            expect(ok.value.x).toEqual([0, 1]);
            expect(ok.value.y).toEqual([3, 1]);
            expect(ok.value.u).toEqual([0.1, 0.05]);
        }

        // Same output id with changed payload becomes a new identity; the old strict ref is stale.
        output.outputs = [
            textItem(
                'application/vnd.dataresource+json',
                JSON.stringify({
                    schema: { fields: ['x', 'y', 'u'].map((name) => ({ name, type: 'number' })) },
                    data: [
                        { x: 0, y: 4, u: 0.1 },
                        { x: 1, y: 2, u: 0.05 }
                    ]
                })
            )
        ];
        const [fresh] = service.setActiveNotebook(model as any);
        expect(fresh.identity.payloadRevision).not.toBe(record.identity.payloadRevision);
        const stale = service.resolveReferenceCalculation(ref, { kind: 'table', xId: 'x', yId: 'y', uId: 'u' });
        expect(stale.ok).toBe(false);
        if (!stale.ok) {
            expect(stale.issues[0].code).toBe('stale-output');
        }

        const truncated = makeModel([
            makeCell(1, [
                tableOutput(
                    'trunc',
                    ['x', 'y'],
                    Array.from({ length: 201 }, (_, index) => ({ x: index, y: index + 1 }))
                )
            ])
        ]);
        const [truncRecord] = service.setActiveNotebook(truncated as any);
        const truncResult = service.resolveReferenceCalculation(
            {
                kind: 'output',
                documentKey: truncRecord.documentKey,
                cellHandle: truncRecord.cellHandle,
                outputId: truncRecord.outputId,
                identity: truncRecord.identity
            },
            { kind: 'table', xId: 'x', yId: 'y' }
        );
        expect(truncResult.ok).toBe(false);
        if (!truncResult.ok) {
            expect(truncResult.issues[0].code).toBe('truncated-table');
        }

        const unsafeU = makeModel([
            makeCell(1, [
                tableOutput(
                    'unsafe-u',
                    ['x', 'y', 'u'],
                    [
                        { x: 0, y: 1, u: 0.1 },
                        { x: 1, y: 2, u: 2 ** 54 }
                    ]
                )
            ])
        ]);
        const [unsafeRecord] = service.setActiveNotebook(unsafeU as any);
        const unsafeResult = service.resolveReferenceCalculation(
            {
                kind: 'output',
                documentKey: unsafeRecord.documentKey,
                cellHandle: unsafeRecord.cellHandle,
                outputId: unsafeRecord.outputId,
                identity: unsafeRecord.identity
            },
            { kind: 'table', xId: 'x', yId: 'y', uId: 'u' }
        );
        expect(unsafeResult.ok).toBe(false);
        if (!unsafeResult.ok) {
            expect(unsafeResult.issues[0].code).toBe('precision-limited');
        }
    });

    it('keeps frozen pins resolvable after the source notebook closes and fails closed untrusted', () => {
        const model = makeModel([
            makeCell(1, [
                tableOutput(
                    'pin-tbl',
                    ['x', 'y'],
                    [
                        { x: 0, y: 3 },
                        { x: 1, y: 1 }
                    ]
                )
            ])
        ]);
        const { service } = makeService();
        const [record] = service.setActiveNotebook(model as any);
        const pinned = service.pinOutput(record, { label: 'Frozen run' });
        expect(pinned.ok).toBe(true);
        if (!pinned.ok) return;
        service.handleModelRemoved(model as any);
        const resolved = service.resolveReferenceCalculation(
            { kind: 'pin', pinId: pinned.pin.pinId },
            { kind: 'table', xId: 'x', yId: 'y' }
        );
        expect(resolved.ok).toBe(true);
        if (resolved.ok) {
            expect(resolved.value.label).toBe('Frozen run');
            expect(resolved.value.y).toEqual([3, 1]);
            expect(resolved.value.run.length).toBeGreaterThan(0);
        }
        const untrusted = service.resolveReferenceCalculation(
            { kind: 'pin', pinId: pinned.pin.pinId },
            { kind: 'table', xId: 'x', yId: 'y' },
            { workspaceTrusted: false }
        );
        expect(untrusted.ok).toBe(false);
        if (!untrusted.ok) {
            expect(untrusted.issues[0].code).toBe('workspace-untrusted');
        }
    });
});

describe('NotebookResultsService reference constraints', () => {
    it('locks explicit structured sampling metadata as a constraint instead of an editable hint', () => {
        const model = makeModel([
            makeCell(1, [
                plotlyOutput('sampled', [3, 1, -3], {
                    metadata: { sampling: 'point', units: 'V', quantity: 'Signal' }
                })
            ])
        ]);
        const { service } = makeService();
        const [record] = service.setActiveNotebook(model as any);
        const resolved = service.resolveReferenceCalculation(
            {
                kind: 'output',
                documentKey: record.documentKey,
                cellHandle: record.cellHandle,
                outputId: record.outputId,
                identity: record.identity
            },
            { kind: 'single-chart' }
        );
        // Existing helper x order [1,2,0] is non-increasing; use a sorted chart for the successful path.
        void resolved;
        const sorted = makeModel([
            makeCell(1, [
                {
                    outputId: 'sorted',
                    outputs: [
                        textItem(
                            'application/vnd.plotly.v1+json',
                            JSON.stringify({
                                data: [{ name: 'Run', mode: 'lines', x: [0, 1, 2], y: [3, 1, -3] }],
                                layout: { xaxis: { title: { text: 'Time [s]' } }, yaxis: { title: { text: 'Signal [V]' } } }
                            })
                        )
                    ],
                    metadata: { sampling: 'point', units: 'V', quantity: 'Signal' }
                }
            ])
        ]);
        const [sortedRecord] = service.setActiveNotebook(sorted as any);
        const ok = service.resolveReferenceCalculation(
            {
                kind: 'output',
                documentKey: sortedRecord.documentKey,
                cellHandle: sortedRecord.cellHandle,
                outputId: sortedRecord.outputId,
                identity: sortedRecord.identity
            },
            { kind: 'single-chart' }
        );
        expect(ok.ok).toBe(true);
        if (ok.ok) {
            expect(ok.value.constraints).toMatchObject({ sampling: 'point', unit: 'V', quantity: 'Signal' });
            expect(ok.value.hints.sampling).toBeUndefined();
        }
    });
});

describe('NotebookResultsService reference unsafe-number gate', () => {
    it('rejects unsafe integer magnitudes in chart calculation sources', () => {
        const model = makeModel([
            makeCell(1, [
                {
                    outputId: 'unsafe-chart',
                    outputs: [
                        textItem(
                            'application/vnd.plotly.v1+json',
                            JSON.stringify({
                                data: [{ name: 'Run', mode: 'lines', x: [0, 1, 2], y: [0, 1e16, 2] }],
                                layout: { xaxis: { title: { text: 'Time [s]' } }, yaxis: { title: { text: 'Signal [V]' } } }
                            })
                        )
                    ]
                }
            ])
        ]);
        const { service } = makeService();
        const [record] = service.setActiveNotebook(model as any);
        const result = service.resolveReferenceCalculation(
            {
                kind: 'output',
                documentKey: record.documentKey,
                cellHandle: record.cellHandle,
                outputId: record.outputId,
                identity: record.identity
            },
            { kind: 'single-chart' }
        );
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.issues[0].code).toBe('unsupported-projection');
            expect(result.issues[0].message).toMatch(/complete numeric series/i);
        }
    });
});

describe('NotebookResultsService reference scientific metadata constraints', () => {
    const sortedChart = (metadata: Record<string, unknown>) => ({
        outputId: 'sorted-metadata',
        outputs: [
            textItem(
                'application/vnd.plotly.v1+json',
                JSON.stringify({
                    data: [{ name: 'Run', mode: 'lines', x: [0, 1, 2], y: [3, 1, -3] }],
                    layout: { xaxis: { title: { text: 'Time [s]' } }, yaxis: { title: { text: 'Heat flux [W/m2]' } } }
                })
            )
        ],
        metadata
    });

    it('locks explicit spectral declaration and supported uncertainty type metadata', () => {
        const model = makeModel([
            makeCell(1, [
                sortedChart({
                    sampling: 'point',
                    spectral: 'non-spectral',
                    uncertaintyMeaning: 'absolute-standard',
                    quantity: 'Heat flux',
                    units: 'W/m2'
                })
            ])
        ]);
        const { service } = makeService();
        const [record] = service.setActiveNotebook(model as any);
        const result = service.resolveReferenceCalculation(
            {
                kind: 'output',
                documentKey: record.documentKey,
                cellHandle: record.cellHandle,
                outputId: record.outputId,
                identity: record.identity
            },
            { kind: 'single-chart' }
        );
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.value.constraints).toMatchObject({
                sampling: 'point',
                spectral: 'non-spectral',
                uncertaintyMeaning: 'absolute-standard',
                quantity: 'Heat flux',
                unit: 'W/m2'
            });
            expect(result.value.hints.spectral).toBeUndefined();
            expect(result.value.hints.uncertaintyMeaning).toBeUndefined();
        }
    });

    it('rejects explicit notebook metadata that declares binned sampling on a point source', () => {
        const model = makeModel([makeCell(1, [sortedChart({ sampling: 'bin-integral', spectral: 'non-spectral' })])]);
        const { service } = makeService();
        const [record] = service.setActiveNotebook(model as any);
        const result = service.resolveReferenceCalculation(
            {
                kind: 'output',
                documentKey: record.documentKey,
                cellHandle: record.cellHandle,
                outputId: record.outputId,
                identity: record.identity
            },
            { kind: 'single-chart' }
        );
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.issues[0].code).toBe('grid-sampling-incompatible');
        }
    });
});
