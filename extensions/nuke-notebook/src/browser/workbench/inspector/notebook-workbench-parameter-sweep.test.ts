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
import {
    NotebookParameterSweepController,
    captureSweepSectionSnapshot,
    sweepSectionIntegrityIssue,
    type SweepRevisionProviders
} from './notebook-workbench-parameter-sweep';

const PARAMETER_SOURCE = 'thickness = 20\n';
const DURING_RUN_WARNING =
    'The notebook changed during this run. An edit in any section stops the sweep. No results were collected or pinned for this run.';
const BETWEEN_RUNS_WARNING = 'The notebook changed between runs; remaining runs were skipped.';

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
        readonly getModel?: () => ReplacingModel | undefined;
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
        getModel: () => (options.getModel ? options.getModel() : model) as unknown as NotebookModel | undefined,
        getSessionService: () => service,
        isWorkspaceTrusted: () => options.trusted ?? true,
        getDocumentKey: () => 'doc-key',
        captureSourceVersions: (currentModel, handles) =>
            documentIdentity.captureSourceVersions(currentModel as unknown as NotebookModelIdentityLike, handles),
        listOutputs: () => outputs,
        pinOutput: pinOutput as never
    });
    return {
        controller,
        execute,
        pinOutput,
        pinLabels,
        service,
        documentIdentity,
        identityModel,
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
        expect(controller.state).toMatchObject({
            parameterKey: 'param-cell:thickness',
            parameterLabel: 'Thickness',
            parameterName: 'thickness',
            unit: 'cm',
            totalRuns: 2,
            currentRun: 1,
            currentValue: '25'
        });
        expect(controller.state.resultsContext).toMatchObject({
            parameterKey: 'param-cell:thickness',
            parameterName: 'thickness',
            parameterLabel: 'Thickness',
            unit: 'cm',
            valuesText: '25, 30'
        });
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

        // Edited values or a different selected parameter retain completed rows as a previous sweep.
        controller.setValuesText('30, 35');
        expect(controller.state.valuesText).toBe('30, 35');
        expect(controller.state.results).toEqual([{ literal: '25', status: 'ok', outputCount: 1, pinnedCount: 1 }]);
        expect(controller.state.resultsContext?.valuesText).toBe('25, 30');
        controller.setParameterKey('other:thickness');
        expect(controller.state.parameterKey).toBe('other:thickness');
        expect(controller.state.results).toHaveLength(1);
        expect(controller.state.resultsContext?.parameterKey).toBe('param-cell:thickness');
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

    const expectMutationStopsSweep = async (
        mutate: (currentModel: ReplacingModel, handles: readonly number[]) => void,
        prepare?: (currentModel: ReplacingModel) => void
    ): Promise<void> => {
        const { model } = createFixture();
        prepare?.(model);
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
        expect(controller.state.feedback).toMatchObject({ warning: true, text: DURING_RUN_WARNING });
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
        expect(controller.state.feedback).toMatchObject({ warning: true, text: DURING_RUN_WARNING });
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

    it('uses one synchronization per region read for ten-cell and whole-model sections across sizes', () => {
        for (const total of [100, 500, 1000]) {
            for (const sectionSize of [10, total]) {
                const metadata = createFixture().metadata;
                const cells: FakeCellData[] = [];
                for (let index = 0; index < total; index++) {
                    const handle = 1000 + index;
                    if (index === 0) {
                        cells.push(new FakeCellData(handle, { cellKind: 1, language: 'markdown', source: '## Sweep' }));
                    } else if (sectionSize < total && index === sectionSize) {
                        cells.push(new FakeCellData(handle, { cellKind: 1, language: 'markdown', source: '## Next' }));
                    } else if (index === 1) {
                        cells.push(
                            new FakeCellData(handle, {
                                cellKind: 2,
                                language: 'python',
                                source: PARAMETER_SOURCE,
                                metadata: { id: 'param-cell' }
                            })
                        );
                    } else {
                        cells.push(new FakeCellData(handle, { cellKind: 2, language: 'python', source: `value_${index} = ${index}` }));
                    }
                }
                const bigModel = new ReplacingModel(cells, metadata);
                const identityModel = bigModel as unknown as NotebookModelIdentityLike;
                const tracker = new NotebookDocumentIdentityTracker();
                tracker.syncModelSources(identityModel);
                const syncCounters = { calls: 0, cellsVisited: 0 };
                const originalSync = tracker.syncModelSources.bind(tracker);
                tracker.syncModelSources = (notebook) => {
                    syncCounters.calls += 1;
                    syncCounters.cellsVisited += notebook.cells.length;
                    originalSync(notebook);
                };
                let copiedEntries = 0;
                const provider: SweepRevisionProviders = {
                    captureSourceVersions: (currentModel, handles) => {
                        copiedEntries += handles.length;
                        return tracker.captureSourceVersions(currentModel as unknown as NotebookModelIdentityLike, handles);
                    }
                };
                const documentKey = bigModel.uri.toString();
                const parameterHandle = bigModel.cells.find((cell) => cell.metadata?.id === 'param-cell')!.handle;

                const snapshot = captureSweepSectionSnapshot(bigModel as unknown as NotebookModel, documentKey, parameterHandle, provider);
                expect(snapshot, `${total} cells, section ${sectionSize}`).toBeDefined();
                if (!snapshot) {
                    continue;
                }
                expect(snapshot.cells.length).toBe(sectionSize);
                expect(sweepSectionIntegrityIssue(bigModel as unknown as NotebookModel, documentKey, snapshot, provider)).toBeUndefined();
                expect(sweepSectionIntegrityIssue(bigModel as unknown as NotebookModel, documentKey, snapshot, provider)).toBeUndefined();
                expect(syncCounters.calls).toBe(3);
                expect(syncCounters.cellsVisited).toBe(3 * total);
                expect(copiedEntries).toBe(3 * sectionSize);
            }
        }
    });

    it('stops with the notebook-scoped warning when a second section is edited and restored during a run', async () => {
        const { model } = createFixture();
        model.cells.push(
            new FakeCellData(70, { cellKind: 1, language: 'markdown', source: '## Other' }),
            new FakeCellData(71, { cellKind: 2, language: 'python', source: 'other = 1' })
        );
        const secondSectionOriginal = model.cells[4].source;
        const outputs: NotebookOutputRecord[] = [];
        const { controller, execute, pinOutput, getDocumentRevision, getCellSourceVersion } = createController(model, {
            outputs,
            execute: (handles) => {
                model.setCellSource(4, 'other = 2');
                model.setCellSource(4, secondSectionOriginal);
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
        const revisionBefore = getDocumentRevision();
        const versionBefore = getCellSourceVersion(71);

        await controller.startSweep('param-cell:thickness');

        expect(model.cells[4].source).toBe(secondSectionOriginal);
        expect(getDocumentRevision()).toBeGreaterThan(revisionBefore);
        expect(getCellSourceVersion(71)).toBeGreaterThan(versionBefore);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(pinOutput).not.toHaveBeenCalled();
        expect(controller.state).toMatchObject({ running: false, results: [] });
        expect(controller.state.feedback).toMatchObject({ warning: true, text: DURING_RUN_WARNING });
    });

    it('stops before collection for same-source swaps, heading moves, cell conversion and language changes even without revision events', async () => {
        await expectMutationStopsSweep(
            (currentModel) => {
                [currentModel.cells[2], currentModel.cells[3]] = [currentModel.cells[3], currentModel.cells[2]];
            },
            (currentModel) => {
                currentModel.cells.push(
                    new FakeCellData(60, {
                        cellKind: 2,
                        language: 'python',
                        source: currentModel.cells[2].source
                    })
                );
            }
        );
        await expectMutationStopsSweep((currentModel) => {
            const heading = currentModel.cells.splice(0, 1)[0];
            currentModel.cells.push(heading);
        });
        await expectMutationStopsSweep((currentModel) => {
            currentModel.cells[2].cellKind = 1;
            currentModel.cells[2].language = 'markdown';
            currentModel.cells[2].source = 'not code';
        });
        await expectMutationStopsSweep((currentModel) => {
            currentModel.cells[2].language = 'julia';
        });
    });

    it('continues when only outputs, execution counts and cell metadata change during the run', async () => {
        const { model } = createFixture();
        const outputs: NotebookOutputRecord[] = [];
        const executedValues: number[] = [];
        const { controller, pinOutput } = createController(model, {
            outputs,
            execute: (handles) => {
                const value = parameterValueFromModel(model)!;
                executedValues.push(value);
                model.cells[2].outputs = [{ output_type: 'stream', name: 'stdout', text: [`EXECUTED ${value}\n`] }];
                model.cells[2].metadata = { tags: ['updated'] };
                model.cells[2].internalMetadata = { executionOrder: value, lastRunSuccess: true };
                model.emitContentChange([
                    { kind: NotebookCellsChangeType.Output, index: 2 },
                    { kind: NotebookCellsChangeType.OutputItem, index: 2 },
                    { kind: NotebookCellsChangeType.ChangeCellInternalMetadata, index: 2 },
                    { kind: NotebookCellsChangeType.ChangeCellMetadata, index: 2 }
                ]);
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

        await controller.startSweep('param-cell:thickness');

        expect(executedValues).toEqual([25, 30]);
        expect(pinOutput).toHaveBeenCalledTimes(2);
        expect(controller.state.results).toEqual([
            { literal: '25', status: 'ok', outputCount: 1, pinnedCount: 1 },
            { literal: '30', status: 'ok', outputCount: 1, pinnedCount: 1 }
        ]);
        expect(controller.state.feedback).toMatchObject({ warning: false });
        expect(controller.state.feedback?.text).toContain('Sweep complete: 2 runs');
    });

    it('refuses collection when parameter metadata becomes invalid during a run even when source is unchanged', async () => {
        const { model } = createFixture();
        const outputs: NotebookOutputRecord[] = [];
        const { controller, execute, pinOutput } = createController(model, {
            outputs,
            execute: (handles) => {
                model.metadata = {};
                outputs.push(outputRecord(handles[handles.length - 1], 'out-25'));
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

        expect(model.cells[1].source).toBe('thickness = 25\n');
        expect(execute).toHaveBeenCalledTimes(1);
        expect(pinOutput).not.toHaveBeenCalled();
        expect(controller.state).toMatchObject({ running: false, results: [] });
        expect(controller.state.feedback).toMatchObject({ warning: true });
        expect(controller.state.feedback?.text).toContain('no longer valid');
        expect(controller.state.feedback?.text).not.toContain('Sweep complete');
    });

    it('revalidates the parameter declaration between runs and preserves earlier successful results', async () => {
        const { model } = createFixture();
        const outputs: NotebookOutputRecord[] = [];
        const { controller, execute, pinOutput } = createController(model, {
            outputs,
            execute: (handles) => {
                const value = parameterValueFromModel(model)!;
                outputs.length = 0;
                outputs.push(outputRecord(handles[handles.length - 1], `out-${value}`));
                return {
                    ok: true,
                    status: 'ok',
                    items: handles.map((handle) => ({ handle, status: 'ok' as const }))
                };
            }
        });
        pinOutput.mockImplementationOnce((record) => {
            model.metadata = {};
            return { ok: true as const, pin: { ...record, pinId: 'pin-1' } };
        });
        controller.setParameterKey('param-cell:thickness');
        controller.setValuesText('25, 30');

        await controller.startSweep('param-cell:thickness');

        expect(execute).toHaveBeenCalledTimes(1);
        expect(pinOutput).toHaveBeenCalledTimes(1);
        expect(controller.state.results).toEqual([{ literal: '25', status: 'ok', outputCount: 1, pinnedCount: 1 }]);
        expect(controller.state.feedback).toMatchObject({ warning: true });
        expect(controller.state.feedback?.text).toContain('no longer valid');
        expect(controller.state.feedback?.text).toContain('Completed 1 of 2 runs');
    });

    it('uses shorter wording when the model changes between runs and preserves earlier results', async () => {
        const { model } = createFixture();
        const replacement = createFixture().model;
        let currentModel: ReplacingModel | undefined = model;
        const outputs: NotebookOutputRecord[] = [];
        const { controller, execute, pinOutput } = createController(model, {
            outputs,
            getModel: () => currentModel,
            execute: (handles) => {
                const value = parameterValueFromModel(model)!;
                outputs.length = 0;
                outputs.push(outputRecord(handles[handles.length - 1], `out-${value}`));
                return {
                    ok: true,
                    status: 'ok',
                    items: handles.map((handle) => ({ handle, status: 'ok' as const }))
                };
            }
        });
        pinOutput.mockImplementationOnce((record) => {
            currentModel = replacement;
            return { ok: true as const, pin: { ...record, pinId: 'pin-1' } };
        });
        controller.setParameterKey('param-cell:thickness');
        controller.setValuesText('25, 30');

        await controller.startSweep('param-cell:thickness');

        expect(execute).toHaveBeenCalledTimes(1);
        expect(pinOutput).toHaveBeenCalledTimes(1);
        expect(controller.state.results).toEqual([{ literal: '25', status: 'ok', outputCount: 1, pinnedCount: 1 }]);
        expect(controller.state.feedback).toMatchObject({ warning: true });
        expect(controller.state.feedback?.text).toContain(BETWEEN_RUNS_WARNING);
        expect(controller.state.feedback?.text).toContain('Completed 1 of 2 runs');
        expect(controller.state.feedback?.text).not.toContain(DURING_RUN_WARNING);
    });

    it('keeps the first successful result and stops after a failed or cancelled second run', async () => {
        for (const failureStatus of ['failed', 'cancelled'] as const) {
            const { model } = createFixture();
            const outputs: NotebookOutputRecord[] = [];
            const executedValues: number[] = [];
            const { controller, execute, pinOutput } = createController(model, {
                outputs,
                execute: (handles) => {
                    const value = parameterValueFromModel(model)!;
                    executedValues.push(value);
                    const executableHandle = handles[handles.length - 1];
                    outputs.length = 0;
                    outputs.push(outputRecord(executableHandle, `out-${value}`));
                    if (value === 25) {
                        return {
                            ok: true,
                            status: 'ok',
                            items: handles.map((handle) => ({ handle, status: 'ok' as const }))
                        };
                    }
                    return {
                        ok: false,
                        status: failureStatus,
                        items: [
                            { handle: handles[0], status: 'ok' as const },
                            {
                                handle: executableHandle,
                                status: failureStatus,
                                ...(failureStatus === 'failed'
                                    ? {
                                          error: {
                                              code: 'unsupported' as const,
                                              message: 'RuntimeError: second run failed',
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
            controller.setValuesText('25, 30, 35');

            await controller.startSweep('param-cell:thickness');

            expect(executedValues).toEqual([25, 30]);
            expect(execute).toHaveBeenCalledTimes(2);
            expect(pinOutput).toHaveBeenCalledTimes(1);
            expect(controller.state.results).toHaveLength(2);
            expect(controller.state.results[0]).toEqual({ literal: '25', status: 'ok', outputCount: 1, pinnedCount: 1 });
            expect(controller.state.results[1]).toMatchObject({
                literal: '30',
                status: failureStatus,
                outputCount: 0,
                pinnedCount: 0
            });
            expect(controller.state.feedback).toMatchObject({ warning: true });
            expect(controller.state.feedback?.text).toContain('No outputs were collected or pinned');
            expect(controller.state.feedback?.text).toContain('Completed 1 of 3 runs');
        }
    });

    it('ignores late work after disposal and never pins under a replacement model', async () => {
        {
            const { model } = createFixture();
            let release: (() => void) | undefined;
            const outputs: NotebookOutputRecord[] = [];
            const { controller, execute, pinOutput } = createController(model, {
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
            await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
            controller.dispose();
            release!();
            await running;
            expect(pinOutput).not.toHaveBeenCalled();
        }
        {
            const { model } = createFixture();
            const replacement = createFixture().model;
            let currentModel: ReplacingModel | undefined = model;
            let release: (() => void) | undefined;
            const outputs: NotebookOutputRecord[] = [];
            const { controller, execute, pinOutput } = createController(model, {
                outputs,
                getModel: () => currentModel,
                execute: async (handles) => {
                    await new Promise<void>((resolve) => {
                        release = resolve;
                    });
                    outputs.push(outputRecord(handles[handles.length - 1], 'late-replacement-output'));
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
            await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
            currentModel = replacement;
            release!();
            await running;
            expect(pinOutput).not.toHaveBeenCalled();
            expect(controller.state.results).toEqual([]);
            expect(controller.state.feedback).toMatchObject({ warning: true, text: DURING_RUN_WARNING });
        }
    });

    it('reports session loss or restart distinctly without pinning or implying rolled-back side effects', async () => {
        for (const message of ['Notebook session was closed.', 'Kernel restarted during execution.']) {
            const { model } = createFixture();
            const { controller, execute, pinOutput } = createController(model, {
                execute: async () => {
                    throw new Error(message);
                }
            });
            controller.setParameterKey('param-cell:thickness');
            controller.setValuesText('25, 30');

            await controller.startSweep('param-cell:thickness');

            expect(execute).toHaveBeenCalledTimes(1);
            expect(pinOutput).not.toHaveBeenCalled();
            expect(controller.state.results).toEqual([]);
            expect(controller.state.feedback).toMatchObject({ warning: true });
            expect(controller.state.feedback?.text).toContain(message);
            expect(controller.state.feedback?.text).not.toMatch(/rolled back|reverted|undone/i);
            expect(controller.state.feedback?.text).not.toBe(DURING_RUN_WARNING);
        }
    });

    it('invalidates a snapshot when the model instance is replaced even with matching content', () => {
        const { model } = createFixture();
        const replacement = createFixture().model;
        const identityModel = model as unknown as NotebookModelIdentityLike;
        const tracker = new NotebookDocumentIdentityTracker();
        tracker.syncModelSources(identityModel);
        const provider: SweepRevisionProviders = {
            captureSourceVersions: (currentModel, handles) =>
                tracker.captureSourceVersions(currentModel as unknown as NotebookModelIdentityLike, handles)
        };
        const documentKey = model.uri.toString();
        const parameterHandle = model.cells.find((cell) => cell.metadata?.id === 'param-cell')!.handle;
        const snapshot = captureSweepSectionSnapshot(model as unknown as NotebookModel, documentKey, parameterHandle, provider);
        expect(snapshot).toBeDefined();
        if (!snapshot) {
            return;
        }
        expect(sweepSectionIntegrityIssue(replacement as unknown as NotebookModel, documentKey, snapshot, provider)).toBe(
            DURING_RUN_WARNING
        );
    });

    it('verifies the single-cell fallback with one fresh snapshot per read and rejects source edits', () => {
        const { metadata } = createFixture();
        const cells = [
            new FakeCellData(1, {
                cellKind: 2,
                language: 'python',
                source: PARAMETER_SOURCE,
                metadata: { id: 'param-cell' }
            }),
            new FakeCellData(2, { cellKind: 2, language: 'python', source: 'print(thickness)\n' })
        ];
        const fallbackModel = new ReplacingModel(cells, metadata);
        const identityModel = fallbackModel as unknown as NotebookModelIdentityLike;
        const tracker = new NotebookDocumentIdentityTracker();
        tracker.syncModelSources(identityModel);
        const syncCounters = { calls: 0, cellsVisited: 0 };
        const originalSync = tracker.syncModelSources.bind(tracker);
        tracker.syncModelSources = (notebook) => {
            syncCounters.calls += 1;
            syncCounters.cellsVisited += notebook.cells.length;
            originalSync(notebook);
        };
        let copiedEntries = 0;
        const provider: SweepRevisionProviders = {
            captureSourceVersions: (currentModel, handles) => {
                copiedEntries += handles.length;
                return tracker.captureSourceVersions(currentModel as unknown as NotebookModelIdentityLike, handles);
            }
        };
        const documentKey = fallbackModel.uri.toString();

        const snapshot = captureSweepSectionSnapshot(fallbackModel as unknown as NotebookModel, documentKey, 1, provider);
        expect(snapshot).toMatchObject({ source: 'cell', handles: [1], parameterHandle: 1 });
        if (!snapshot) {
            return;
        }
        expect(snapshot.cells.map((entry) => entry.handle)).toEqual([1]);
        expect(sweepSectionIntegrityIssue(fallbackModel as unknown as NotebookModel, documentKey, snapshot, provider)).toBeUndefined();
        expect(sweepSectionIntegrityIssue(fallbackModel as unknown as NotebookModel, documentKey, snapshot, provider)).toBeUndefined();
        expect(syncCounters).toEqual({ calls: 3, cellsVisited: 6 });
        expect(copiedEntries).toBe(3);

        fallbackModel.setCellSource(0, 'thickness = 25\n');
        expect(sweepSectionIntegrityIssue(fallbackModel as unknown as NotebookModel, documentKey, snapshot, provider)).toBe(
            DURING_RUN_WARNING
        );
    });
});
