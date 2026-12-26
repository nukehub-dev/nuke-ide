// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';
import { CellEditType, NotebookCellsChangeType } from '@theia/notebook/lib/common';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { NUKE_NOTEBOOK_PARAMETERS_VERSION, computeParameterSourceVersion } from '../../../common/notebook-parameters';
import { NUKE_NOTEBOOK_METADATA_NAMESPACE } from '../../../common/notebook-file-contract';
import { NotebookDocumentIdentityTracker, type NotebookModelIdentityLike } from '../../notebook-document-identity';
import type { NotebookExecutionOutcome } from '../../notebook-session-service';
import type { NotebookOutputRecord } from '../../results/notebook-results-service';
import { NotebookParameterSweepController } from './notebook-workbench-parameter-sweep';

const PARAMETER_SOURCE = 'thickness = 20\n';

class FakeCellData {
    handle: number;
    cellKind: number;
    language: string;
    source: string;
    metadata: Record<string, unknown>;
    outputs: unknown[] = [];
    internalMetadata: Record<string, unknown> = {};

    constructor(handle: number, data: Record<string, unknown>) {
        this.handle = handle;
        this.cellKind = typeof data.cellKind === 'number' ? data.cellKind : 2;
        this.language = typeof data.language === 'string' ? data.language : 'python';
        this.source = typeof data.source === 'string' ? data.source : '';
        this.metadata = (data.metadata as Record<string, unknown>) ?? {};
        this.outputs = Array.isArray(data.outputs) ? data.outputs : [];
        this.internalMetadata = (data.internalMetadata as Record<string, unknown>) ?? {};
    }

    getData(): Record<string, unknown> {
        return {
            cellKind: this.cellKind,
            language: this.language,
            source: this.source,
            outputs: this.outputs,
            metadata: this.metadata,
            internalMetadata: this.internalMetadata
        };
    }
}

type FakeContentChangeEvent = { readonly kind: number; readonly index?: number };

class ReplacingModel {
    readonly uri = { toString: () => 'file:///workspace/sweep.ipynb' };
    readOnly = false;
    metadata: Record<string, unknown>;
    cells: FakeCellData[];
    nextHandle = 100;
    readonly snapshot: FakeCellData[];
    editCount = 0;
    private readonly contentListeners = new Set<(events: readonly FakeContentChangeEvent[]) => void>();

    constructor(cells: FakeCellData[], metadata: Record<string, unknown>) {
        this.cells = cells;
        this.snapshot = cells;
        this.metadata = metadata;
    }

    onDidChangeContent(listener: (events: readonly FakeContentChangeEvent[]) => void): { dispose(): void } {
        this.contentListeners.add(listener);
        return {
            dispose: () => {
                this.contentListeners.delete(listener);
            }
        };
    }

    emitContentChange(events: readonly FakeContentChangeEvent[]): void {
        for (const listener of [...this.contentListeners]) {
            listener(events);
        }
    }

    setCellSource(index: number, source: string): void {
        const cell = this.cells[index];
        if (!cell) {
            return;
        }
        cell.source = source;
        this.emitContentChange([{ kind: NotebookCellsChangeType.ChangeCellContent, index }]);
    }

    applyEdits(edits: Array<Record<string, unknown>>, _computeUndoRedo: boolean): void {
        let changed = false;
        for (const edit of edits) {
            if (edit.editType === CellEditType.Replace) {
                const index = edit.index as number;
                const count = edit.count as number;
                const replacement = ((edit.cells as Array<Record<string, unknown>>) ?? []).map(
                    (cell) => new FakeCellData(this.nextHandle++, cell)
                );
                this.cells.splice(index, count, ...replacement);
                this.editCount += 1;
                changed = true;
            }
        }
        if (changed) {
            this.emitContentChange([{ kind: NotebookCellsChangeType.ModelChange }]);
        }
    }
}

function createFixture(options: { readonly leadingExecutableSource?: string; readonly markdownBeforeParameter?: boolean } = {}): {
    readonly model: ReplacingModel;
    readonly metadata: Record<string, unknown>;
    readonly executableSource: string;
} {
    const executableSource = 'print("EXECUTED", thickness)';
    const metadata = {
        [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
            version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
            parameters: {
                schemaVersion: 1,
                recipeId: 'sweep-fixture',
                recipeVersion: '1',
                declarations: [
                    {
                        cellId: 'param-cell',
                        name: 'thickness',
                        label: 'Thickness',
                        unit: 'cm',
                        type: 'number',
                        sourceVersion: computeParameterSourceVersion(PARAMETER_SOURCE),
                        min: 5,
                        max: 50,
                        step: 5
                    }
                ]
            }
        }
    };
    const cells: FakeCellData[] = [new FakeCellData(3, { cellKind: 1, language: 'markdown', source: '## Sweep' })];
    if (options.markdownBeforeParameter) {
        cells.push(new FakeCellData(4, { cellKind: 1, language: 'markdown', source: 'Sweep notes' }));
    }
    if (options.leadingExecutableSource !== undefined) {
        cells.push(new FakeCellData(5, { cellKind: 2, language: 'python', source: options.leadingExecutableSource }));
    }
    cells.push(
        new FakeCellData(1, {
            cellKind: 2,
            language: 'python',
            source: PARAMETER_SOURCE,
            metadata: { id: 'param-cell', custom: { keep: true } }
        }),
        new FakeCellData(2, { cellKind: 2, language: 'python', source: executableSource })
    );
    return { model: new ReplacingModel(cells, metadata), metadata, executableSource };
}

function outputRecord(handle: number, outputId: string, label = 'Cell 2 (exec)'): NotebookOutputRecord {
    return {
        identity: { documentKey: 'doc-key', cellHandle: handle, outputId },
        documentKey: 'doc-key',
        cellHandle: handle,
        outputId,
        cellIndex: 2,
        cellLabel: label,
        cellKind: 2,
        primaryMime: 'text/plain',
        mimeTypes: ['text/plain'],
        items: [],
        bundle: { items: [] },
        projection: {
            kind: 'text',
            mime: 'text/plain',
            text: 'EXECUTED',
            byteLength: 8,
            previewByteLength: 8,
            displayTruncated: false,
            outputLimited: false
        },
        workspaceTrusted: true
    };
}

function staleNoticeRecord(handle: number, outputId = 'nuke-notebook-notice-1', includeStaleMetadata = true): NotebookOutputRecord {
    const text = '[Nuke Notebook] This result was produced for an earlier version of the cell. Re-run to refresh.';
    const byteLength = new TextEncoder().encode(text).byteLength;
    const base = outputRecord(handle, outputId);
    return {
        ...base,
        primaryMime: 'text/plain',
        mimeTypes: ['text/plain'],
        projection: {
            kind: 'text',
            mime: 'text/plain',
            text,
            byteLength,
            previewByteLength: byteLength,
            displayTruncated: false,
            outputLimited: false
        },
        bundle: {
            items: [{ mime: 'text/plain', data: text, encoding: 'utf8', byteLength }],
            ...(includeStaleMetadata ? { metadata: { nukeNotebook: { stale: true } } } : {})
        }
    };
}

function parameterValueFromModel(model: ReplacingModel): number | undefined {
    const cell = model.cells.find((candidate) => candidate.metadata?.id === 'param-cell');
    const match = /thickness\s*=\s*([+-]?\d+(?:\.\d+)?)/.exec(cell?.source ?? '');
    if (!match) {
        return undefined;
    }
    return Number(match[1]);
}

function createController(
    model: ReplacingModel,
    options: {
        readonly execute: (
            handles: readonly number[],
            currentModel: ReplacingModel
        ) => Promise<NotebookExecutionOutcome> | NotebookExecutionOutcome;
        readonly outputs?: NotebookOutputRecord[];
        readonly trusted?: boolean;
    }
) {
    const pinLabels: string[] = [];
    const outputs = options.outputs ?? [];
    const execute = vi.fn(options.execute);
    const pinOutput = vi.fn((record: NotebookOutputRecord, overrides?: { label?: string }) => {
        if (overrides?.label) {
            pinLabels.push(overrides.label);
        }
        return { ok: true as const, pin: { ...record, pinId: `pin-${pinLabels.length}` } };
    });
    const service = {
        executeCellsWithOutcome: vi.fn(async (_uri: unknown, handles: number[]) => execute(handles, model))
    };
    const documentIdentity = new NotebookDocumentIdentityTracker();
    const identityModel = model as unknown as NotebookModelIdentityLike;
    documentIdentity.syncModelSources(identityModel);
    model.onDidChangeContent((events) => documentIdentity.applyModelContentEvents(identityModel, events));
    const controller = new NotebookParameterSweepController({
        getModel: () => model as unknown as NotebookModel,
        getSessionService: () => service,
        isWorkspaceTrusted: () => options.trusted ?? true,
        getDocumentKey: () => 'doc-key',
        getDocumentRevision: (currentModel) => documentIdentity.getDocumentRevision(currentModel as unknown as NotebookModelIdentityLike),
        getCellSourceVersion: (currentModel, handle) =>
            documentIdentity.getCellSourceVersion(currentModel as unknown as NotebookModelIdentityLike, handle),
        listOutputs: () => outputs,
        pinOutput: pinOutput as never
    });
    return {
        controller,
        execute,
        pinOutput,
        pinLabels,
        service,
        getDocumentRevision: () => documentIdentity.getDocumentRevision(identityModel),
        getCellSourceVersion: (handle: number) => documentIdentity.getCellSourceVersion(identityModel, handle)
    };
}

describe('NotebookParameterSweepController', () => {
    it('re-resolves live section handles after every edit and pins only fresh successful outputs', async () => {
        const { model } = createFixture();
        const executedValues: number[] = [];
        const executedHandleBatches: number[][] = [];
        const outputs: NotebookOutputRecord[] = [];
        const { controller, pinOutput, pinLabels } = createController(model, {
            outputs,
            execute: (handles, currentModel) => {
                executedHandleBatches.push([...handles]);
                const value = parameterValueFromModel(currentModel);
                if (value === undefined) {
                    return {
                        ok: false,
                        status: 'failed',
                        items: handles.map((handle) => ({ handle, status: 'failed' as const }))
                    };
                }
                executedValues.push(value);
                const executableHandle = handles[handles.length - 1];
                outputs.length = 0;
                outputs.push(outputRecord(executableHandle, `out-${value}`));
                currentModel.emitContentChange([
                    { kind: NotebookCellsChangeType.Output, index: 2 },
                    { kind: NotebookCellsChangeType.OutputItem, index: 2 },
                    { kind: NotebookCellsChangeType.ChangeCellInternalMetadata, index: 2 }
                ]);
                return {
                    ok: true,
                    status: 'ok',
                    items: handles.map((handle) => ({ handle, status: 'ok' as const }))
                };
            }
        });
        controller.setParameterKey('param-cell:thickness');
        controller.setValuesText('25, 30');

        await controller.startSweep('param-cell:thickness');

        expect(executedValues).toEqual([25, 30]);
        expect(model.cells.find((cell) => cell.metadata?.id === 'param-cell')?.source).toBe('thickness = 30\n');
        // Every edit replaces the parameter cell with a new handle; each run must
        // execute the current handle (plus the section's following code cell).
        expect(executedHandleBatches).toHaveLength(2);
        for (const batch of executedHandleBatches) {
            expect(batch).not.toContain(1);
            expect(batch).toHaveLength(2);
            expect(batch[1]).toBe(2);
        }
        expect(executedHandleBatches[0][0]).not.toBe(executedHandleBatches[1][0]);
        expect(controller.state.running).toBe(false);
        expect(controller.state.results).toEqual([
            { literal: '25', status: 'ok', outputCount: 1, pinnedCount: 1 },
            { literal: '30', status: 'ok', outputCount: 1, pinnedCount: 1 }
        ]);
        expect(controller.state.feedback?.warning).toBe(false);
        expect(controller.state.feedback?.text).toContain('Sweep complete: 2 runs');
        expect(pinOutput).toHaveBeenCalledTimes(2);
        expect(pinLabels).toEqual(['Sweep thickness = 25 cm · Cell 2 (exec)', 'Sweep thickness = 30 cm · Cell 2 (exec)']);
    });

    it('reports failed, skipped and cancelled outcomes and never collects or pins their outputs', async () => {
        for (const failureStatus of ['failed', 'skipped', 'cancelled'] as const) {
            const { model } = createFixture();
            const outputs: NotebookOutputRecord[] = [outputRecord(2, 'stale-or-failed')];
            const { controller, execute, pinOutput } = createController(model, {
                outputs,
                execute: (handles) => {
                    const parameterHandle = handles[0];
                    const executableHandle = handles[handles.length - 1];
                    return {
                        ok: false,
                        status: failureStatus,
                        items: [
                            { handle: parameterHandle, status: 'ok' },
                            {
                                handle: executableHandle,
                                status: failureStatus,
                                ...(failureStatus === 'failed'
                                    ? {
                                          error: {
                                              code: 'unsupported' as const,
                                              message: 'ValueError: boom',
                                              retryable: false,
                                              terminal: false
                                          }
                                      }
                                    : {})
                            }
                        ]
                    };
                }
            });
            controller.setParameterKey('param-cell:thickness');
            controller.setValuesText('25, 30');

            await controller.startSweep('param-cell:thickness');

            expect(execute).toHaveBeenCalledTimes(1);
            expect(controller.state.running).toBe(false);
            expect(controller.state.results).toHaveLength(1);
            expect(controller.state.results[0]).toMatchObject({
                literal: '25',
                status: failureStatus,
                outputCount: 0,
                pinnedCount: 0
            });
            expect(controller.state.results[0].notice).toContain(failureStatus === 'failed' ? 'ValueError: boom' : failureStatus);
            expect(controller.state.feedback).toMatchObject({ warning: true });
            expect(controller.state.feedback?.text).toContain('No outputs were collected or pinned');
            expect(pinOutput).not.toHaveBeenCalled();
        }
    });

    it('preserves running state and stops after the current run without losing concurrency protection', async () => {
        const { model } = createFixture();
        let release: (() => void) | undefined;
        const outputs: NotebookOutputRecord[] = [];
        const { controller, execute, pinOutput } = createController(model, {
            outputs,
            execute: async (handles, currentModel) => {
                if (release === undefined) {
                    await new Promise<void>((resolve) => {
                        release = resolve;
                    });
                }
                const value = parameterValueFromModel(currentModel) ?? 0;
                outputs.length = 0;
                outputs.push(outputRecord(handles[handles.length - 1], `out-${value}`));
                return {
                    ok: true,
                    status: 'ok',
                    items: handles.map((handle) => ({ handle, status: 'ok' as const }))
                };
            }
        });
        controller.setParameterKey('param-cell:thickness');
        controller.setValuesText('25, 30');
        const notifications: string[] = [];
        const subscription = controller.subscribe(() => notifications.push(controller.state.feedback?.text ?? 'idle'));

        const running = controller.startSweep('param-cell:thickness');
        await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
        expect(controller.state.running).toBe(true);
        // A remounted inspector sees the same running state/configuration/results.
        expect(controller.state.valuesText).toBe('25, 30');
        expect(controller.state.parameterKey).toBe('param-cell:thickness');
        await controller.startSweep('param-cell:thickness');
        expect(execute).toHaveBeenCalledTimes(1);
        controller.stopAfterCurrentRun();
        expect(controller.state.stopRequested).toBe(true);
        expect(controller.state.feedback?.text).toContain('Stopping after the current run');
        subscription.dispose();
        release!();
        await running;
        expect(controller.state.running).toBe(false);
        expect(controller.state.results).toHaveLength(1);
        expect(controller.state.feedback?.text).toContain('Sweep stopped after 1 of 2 runs');
        expect(pinOutput).toHaveBeenCalledTimes(1);
        expect(notifications.length).toBeGreaterThan(0);
    });

    it('resetForModelChange cancels an in-flight sweep so it cannot pin after the model closes', async () => {
        const { model } = createFixture();
        let release: (() => void) | undefined;
        const outputs: NotebookOutputRecord[] = [];
        const { controller, pinOutput } = createController(model, {
            outputs,
            execute: async (handles) => {
                await new Promise<void>((resolve) => {
                    release = resolve;
                });
                outputs.push(outputRecord(handles[handles.length - 1], 'late-output'));
                return {
                    ok: true,
                    status: 'ok',
                    items: handles.map((handle) => ({ handle, status: 'ok' as const }))
                };
            }
        });
        controller.setParameterKey('param-cell:thickness');
        controller.setValuesText('25');
        const running = controller.startSweep('param-cell:thickness');
        await vi.waitFor(() => expect(release).toBeTypeOf('function'));
        controller.resetForModelChange();
        release!();
        await running;
        expect(controller.state).toMatchObject({ running: false, results: [], valuesText: '' });
        expect(pinOutput).not.toHaveBeenCalled();
    });

    it('refuses to start when an executable cell precedes the parameter in its section', async () => {
        const { model } = createFixture({ leadingExecutableSource: 'prepare()\n' });
        const { controller, execute, pinOutput } = createController(model, {
            execute: () => ({
                ok: true,
                status: 'ok',
                items: []
            })
        });
        controller.setParameterKey('param-cell:thickness');
        controller.setValuesText('25, 30');

        await controller.startSweep('param-cell:thickness');

        expect(execute).not.toHaveBeenCalled();
        expect(pinOutput).not.toHaveBeenCalled();
        expect(controller.state).toMatchObject({ running: false, results: [] });
        expect(controller.state.feedback).toMatchObject({ warning: true });
        expect(controller.state.feedback?.text).toContain('Sweep requires thickness to be the first executable cell in its section');
        expect(controller.state.feedback?.text).toContain('Nothing was run or pinned');
    });

    it('allows markdown cells before the parameter when the parameter is the first executable cell', async () => {
        const { model } = createFixture({ markdownBeforeParameter: true });
        const outputs: NotebookOutputRecord[] = [];
        const { controller, execute, pinOutput } = createController(model, {
            outputs,
            execute: (handles) => {
                outputs.length = 0;
                outputs.push(outputRecord(handles[handles.length - 1], 'out-25'));
                return {
                    ok: true,
                    status: 'ok',
                    items: handles.map((handle) => ({ handle, status: 'ok' as const }))
                };
            }
        });
        controller.setParameterKey('param-cell:thickness');
        controller.setValuesText('25');

        await controller.startSweep('param-cell:thickness');

        expect(execute).toHaveBeenCalledTimes(1);
        expect(pinOutput).toHaveBeenCalledTimes(1);
        expect(controller.state.results).toEqual([{ literal: '25', status: 'ok', outputCount: 1, pinnedCount: 1 }]);
        expect(controller.state.feedback?.warning).toBe(false);
        expect(controller.state.feedback?.text).toContain('Sweep complete: 1 run');
    });

    const expectMutationStopsSweep = async (mutate: (currentModel: ReplacingModel, handles: readonly number[]) => void): Promise<void> => {
        const { model } = createFixture();
        const outputs: NotebookOutputRecord[] = [];
        const { controller, execute, pinOutput } = createController(model, {
            outputs,
            execute: (handles) => {
                mutate(model, handles);
                outputs.push(outputRecord(handles[handles.length - 1], 'mutated-output'));
                return {
                    ok: true,
                    status: 'ok',
                    items: handles.map((handle) => ({ handle, status: 'ok' as const }))
                };
            }
        });
        controller.setParameterKey('param-cell:thickness');
        controller.setValuesText('25, 30');

        await controller.startSweep('param-cell:thickness');

        expect(execute).toHaveBeenCalledTimes(1);
        expect(pinOutput).not.toHaveBeenCalled();
        expect(controller.state).toMatchObject({ running: false, results: [] });
        expect(controller.state.feedback).toMatchObject({ warning: true });
        expect(controller.state.feedback?.text).toContain('The sweep section changed during execution');
        expect(controller.state.feedback?.text).toContain('outputs were not collected or pinned');
        expect(controller.state.feedback?.text).not.toContain('Sweep complete');
    };

    it('stops and pins nothing when a calculation cell source changes during the first run', async () => {
        await expectMutationStopsSweep((currentModel) => {
            currentModel.cells[2].source = 'print("EDITED", thickness)';
        });
    });

    it('stops and pins nothing when a calculation cell source is edited and restored before the first run completes', async () => {
        const { model } = createFixture();
        const outputs: NotebookOutputRecord[] = [];
        let revisionBeforeEdit = 0;
        let revisionAfterRestore = 0;
        let sourceVersionBeforeEdit = 0;
        let sourceVersionAfterRestore = 0;
        let sourceRestored = false;
        const { controller, execute, pinOutput, getDocumentRevision, getCellSourceVersion } = createController(model, {
            outputs,
            execute: (handles) => {
                const calcCell = model.cells[2];
                const originalSource = calcCell.source;
                revisionBeforeEdit = getDocumentRevision();
                sourceVersionBeforeEdit = getCellSourceVersion(calcCell.handle);
                model.setCellSource(2, 'print("TEMPORARY EDIT", thickness)');
                model.setCellSource(2, originalSource);
                revisionAfterRestore = getDocumentRevision();
                sourceVersionAfterRestore = getCellSourceVersion(calcCell.handle);
                sourceRestored = model.cells[2].source === originalSource;
                outputs.push(outputRecord(handles[handles.length - 1], 'mutated-output'));
                return {
                    ok: true,
                    status: 'ok',
                    items: handles.map((handle) => ({ handle, status: 'ok' as const }))
                };
            }
        });
        controller.setParameterKey('param-cell:thickness');
        controller.setValuesText('25, 30');

        await controller.startSweep('param-cell:thickness');

        expect(sourceRestored).toBe(true);
        expect(revisionAfterRestore).toBeGreaterThan(revisionBeforeEdit);
        expect(sourceVersionAfterRestore).toBeGreaterThan(sourceVersionBeforeEdit);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(pinOutput).not.toHaveBeenCalled();
        expect(controller.state).toMatchObject({ running: false, results: [] });
        expect(controller.state.feedback).toMatchObject({ warning: true });
        expect(controller.state.feedback?.text).toContain('The sweep section changed during execution');
        expect(controller.state.feedback?.text).toContain('outputs were not collected or pinned');
        expect(controller.state.feedback?.text).not.toContain('Sweep complete');
    });

    it('stops and pins nothing when a calculation cell is replaced with a new handle during the first run', async () => {
        await expectMutationStopsSweep((currentModel) => {
            const calcCell = currentModel.cells[2];
            currentModel.applyEdits(
                [
                    {
                        editType: CellEditType.Replace,
                        index: 2,
                        count: 1,
                        cells: [{ ...calcCell.getData(), source: 'print("REPLACED", thickness)' }]
                    }
                ],
                true
            );
        });
    });

    it('stops and pins nothing when a section cell moves, is inserted, or is removed during the first run', async () => {
        await expectMutationStopsSweep((currentModel) => {
            const calcCell = currentModel.cells.splice(2, 1)[0];
            currentModel.cells.splice(1, 0, calcCell);
        });
        await expectMutationStopsSweep((currentModel) => {
            currentModel.cells.splice(
                2,
                0,
                new FakeCellData(200, { cellKind: 2, language: 'python', source: 'print("INSERTED", thickness)' })
            );
        });
        await expectMutationStopsSweep((currentModel) => {
            currentModel.cells.splice(2, 1);
        });
    });

    it('excludes stale-output notice records from collected outputs and sweep pins', async () => {
        const { model } = createFixture();
        const fresh = outputRecord(2, 'fresh-output');
        const outputs: NotebookOutputRecord[] = [
            fresh,
            staleNoticeRecord(2, 'nuke-notebook-notice-1', true),
            staleNoticeRecord(2, 'nuke-notebook-notice-2', false)
        ];
        const { controller, pinOutput } = createController(model, {
            outputs,
            execute: (handles) => ({
                ok: true,
                status: 'ok',
                items: handles.map((handle) => ({ handle, status: 'ok' as const }))
            })
        });
        controller.setParameterKey('param-cell:thickness');
        controller.setValuesText('25');

        await controller.startSweep('param-cell:thickness');

        expect(pinOutput).toHaveBeenCalledTimes(1);
        expect(pinOutput.mock.calls[0][0].outputId).toBe('fresh-output');
        expect(controller.state.results).toEqual([{ literal: '25', status: 'ok', outputCount: 1, pinnedCount: 1 }]);
        const pinnedRecord = pinOutput.mock.calls[0][0] as NotebookOutputRecord;
        expect(pinnedRecord.projection.kind === 'text' ? pinnedRecord.projection.text : '').not.toContain('[Nuke Notebook]');
    });
});
