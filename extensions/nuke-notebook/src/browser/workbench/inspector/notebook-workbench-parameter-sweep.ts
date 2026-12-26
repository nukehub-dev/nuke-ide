// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Persistent per-editor parameter sweep controller.
 *
 * Owns sweep configuration, running state, stop-after-current-run handling,
 * results and feedback outside the inspector React tree so switching tabs or
 * hiding the inspector never loses progress/cancellation/concurrency guards.
 * Every iteration resolves the live parameter cell and section handles again
 * after editing (Theia replaces cells with new handles), awaits structured
 * execution outcomes and collects/pins outputs only after a fresh successful
 * run.
 *
 * @module nuke-notebook/browser/workbench/inspector
 */

import { CellEditType, type CellData } from '@theia/notebook/lib/common';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import {
    extractParameterCellId,
    isFloatParameterLiteral,
    isParameterValueOnStep,
    prepareParameterEdit,
    resolveDeclaredParameters,
    type ParameterCellLike,
    type ResolvedNumberParameter
} from '../../../common/notebook-parameters';
import { parseSweepValues } from './notebook-workbench-parameter-controls-model';
import {
    resolveRunSectionHandles,
    toOutlineCells,
    type NavigationCellLike,
    type RunSectionResolution
} from '../../ux/notebook-outline-navigation';
import { buildNotebookOutline, resolveOutlineSection } from '../../results/notebook-outline-model';
import type { NotebookExecutionItemStatus, NotebookExecutionOutcome } from '../../notebook-session-service';
import type { NotebookOutputRecord, PinOutputOverrides } from '../../results/notebook-results-service';
import type { PinResult } from '../../results/notebook-results-pins';

export interface ParameterSweepSessionServiceLike {
    executeCellsWithOutcome(uri: unknown, handles: number[], kernel?: unknown): Promise<NotebookExecutionOutcome>;
}

export interface SweepRevisionProviders {
    getDocumentRevision(model: NotebookModel): number;
    getCellSourceVersion(model: NotebookModel, handle: number): number;
}

export interface ParameterSweepHost extends SweepRevisionProviders {
    getModel(): NotebookModel | undefined;
    getSessionService(): ParameterSweepSessionServiceLike | undefined;
    isWorkspaceTrusted(): boolean;
    getDocumentKey(): string | undefined;
    listOutputs(model: NotebookModel, options: { readonly workspaceTrusted: boolean }): readonly NotebookOutputRecord[];
    pinOutput(record: NotebookOutputRecord, overrides?: PinOutputOverrides): PinResult;
}

export interface ParameterSweepFeedback {
    readonly text: string;
    readonly warning: boolean;
}

export interface ParameterSweepRunResult {
    readonly literal: string;
    readonly status: NotebookExecutionItemStatus;
    readonly outputCount: number;
    readonly pinnedCount: number;
    readonly notice?: string;
}

export interface NotebookParameterSweepState {
    readonly parameterKey: string;
    readonly valuesText: string;
    readonly pinOutputs: boolean;
    readonly running: boolean;
    readonly stopRequested: boolean;
    readonly feedback?: ParameterSweepFeedback;
    readonly results: readonly ParameterSweepRunResult[];
}

export const EMPTY_PARAMETER_SWEEP_STATE: NotebookParameterSweepState = Object.freeze({
    parameterKey: '',
    valuesText: '',
    pinOutputs: true,
    running: false,
    stopRequested: false,
    results: []
});

export function parameterCellsForModel(model: NotebookModel): ParameterCellLike[] {
    return model.cells.map((cell) => {
        const metadata = cell.metadata as Record<string, unknown> | undefined;
        const directId = (cell as unknown as { id?: unknown }).id;
        const source = typeof cell.source === 'string' ? cell.source : ((cell as unknown as { text?: string }).text ?? '');
        return {
            handle: cell.handle,
            ...(typeof directId === 'string' ? { id: directId } : {}),
            source,
            metadata,
            cellKind: cell.cellKind,
            language: cell.language,
            cellType: cell.cellKind === 2 ? 'code' : 'markdown'
        };
    });
}

export function readLiveCellData(cell: NotebookCellModel): CellData {
    const getData = (cell as unknown as { getData?: () => CellData }).getData;
    if (typeof getData === 'function') {
        return getData.call(cell);
    }
    return {
        cellKind: cell.cellKind,
        language: cell.language ?? 'python',
        source: typeof cell.source === 'string' ? cell.source : ((cell as unknown as { text?: string }).text ?? ''),
        outputs: (Array.isArray(cell.outputs) ? cell.outputs : []) as unknown as CellData['outputs'],
        metadata: cell.metadata,
        internalMetadata: cell.internalMetadata
    } as CellData;
}

export function navigationCellsForModel(model: NotebookModel): NavigationCellLike[] {
    return model.cells.map((cell) => {
        const metadata = cell.metadata as Record<string, unknown> | undefined;
        const source = typeof cell.source === 'string' ? cell.source : ((cell as unknown as { text?: string }).text ?? '');
        return {
            handle: cell.handle,
            cellKind: cell.cellKind,
            ...(cell.language ? { language: cell.language } : {}),
            source,
            ...(metadata ? { metadata } : {})
        };
    });
}

export function resolveSectionForModel(
    model: NotebookModel,
    documentKey: string,
    cellHandle: number
): ReturnType<typeof resolveRunSectionHandles> {
    return resolveRunSectionHandles(documentKey, toOutlineCells(navigationCellsForModel(model)), cellHandle);
}

export interface SweepSectionCellSnapshot {
    readonly handle: number;
    readonly cellId?: string;
    readonly source: string;
    readonly cellKind: number;
    readonly language?: string;
    readonly sourceVersion: number;
}

export interface SweepSectionSnapshot {
    readonly parameterHandle: number;
    readonly source: 'section' | 'cell';
    readonly headingKey?: string;
    readonly handles: readonly number[];
    readonly cells: readonly SweepSectionCellSnapshot[];
    readonly documentRevision: number;
}

const SWEEP_SECTION_CHANGED_MESSAGE =
    'The sweep section changed during execution (source edit, cell move, insertion or removal); outputs were not collected or pinned and the sweep stopped.';

/** Explain why a parameter cannot be swept from its current section position. */
export function sweepSectionFirstExecutableIssue(
    parameter: Pick<ResolvedNumberParameter, 'name' | 'cellHandle'>,
    section: Pick<RunSectionResolution, 'handles'>
): string | undefined {
    if (section.handles.length === 0 || section.handles[0] === parameter.cellHandle) {
        return undefined;
    }
    return `Sweep requires ${parameter.name} to be the first executable cell in its section. Move ${parameter.name} above the earlier code cells so they do not run with the previous value.`;
}

function snapshotSectionCell(cell: NotebookCellModel, model: NotebookModel, revisions: SweepRevisionProviders): SweepSectionCellSnapshot {
    const metadata = cell.metadata as Record<string, unknown> | undefined;
    const source = typeof cell.source === 'string' ? cell.source : ((cell as unknown as { text?: string }).text ?? '');
    const cellId = extractParameterCellId({
        handle: cell.handle,
        source,
        metadata,
        cellKind: cell.cellKind,
        language: cell.language
    });
    return {
        handle: cell.handle,
        ...(cellId ? { cellId } : {}),
        source,
        cellKind: cell.cellKind,
        ...(cell.language ? { language: cell.language } : {}),
        sourceVersion: revisions.getCellSourceVersion(model, cell.handle)
    };
}

function sameSectionControls(left: readonly SweepSectionCellSnapshot[], right: readonly SweepSectionCellSnapshot[]): boolean {
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index++) {
        const a = left[index];
        const b = right[index];
        if (
            a.handle !== b.handle ||
            a.cellId !== b.cellId ||
            a.source !== b.source ||
            a.cellKind !== b.cellKind ||
            a.language !== b.language ||
            a.sourceVersion !== b.sourceVersion
        ) {
            return false;
        }
    }
    return true;
}

function sameSectionHandles(left: readonly number[], right: readonly number[]): boolean {
    return left.length === right.length && left.every((handle, index) => handle === right[index]);
}

/**
 * Capture the post-edit section's ordered cell identities, sources, monotonic
 * source versions, document revision and whole region (including non-executable
 * cells) so any later edit, restore, move, insertion or removal during execution
 * invalidates the run before outputs are collected.
 */
export function captureSweepSectionSnapshot(
    model: NotebookModel,
    documentKey: string,
    parameterHandle: number,
    revisions: SweepRevisionProviders,
    section: RunSectionResolution = resolveSectionForModel(model, documentKey, parameterHandle)
): SweepSectionSnapshot | undefined {
    if (section.handles.length === 0 || (section.source !== 'section' && section.source !== 'cell')) {
        return undefined;
    }
    if (!section.handles.includes(parameterHandle)) {
        return undefined;
    }
    const outlineCells = toOutlineCells(navigationCellsForModel(model));
    let startIndex: number;
    let endIndex: number;
    if (section.source === 'section') {
        if (!section.headingKey) {
            return undefined;
        }
        const outline = buildNotebookOutline(documentKey, outlineCells);
        const outlineSection = resolveOutlineSection(outline, section.headingKey, outlineCells);
        if (!outlineSection) {
            return undefined;
        }
        startIndex = outlineSection.startIndex;
        endIndex = outlineSection.endIndex;
    } else {
        const index = model.cells.findIndex((cell) => cell.handle === parameterHandle);
        if (index < 0) {
            return undefined;
        }
        startIndex = index;
        endIndex = index + 1;
    }
    const cells: SweepSectionCellSnapshot[] = [];
    for (let index = startIndex; index < endIndex; index++) {
        const cell = model.cells[index];
        if (!cell) {
            return undefined;
        }
        cells.push(snapshotSectionCell(cell, model, revisions));
    }
    return {
        parameterHandle,
        source: section.source,
        ...(section.headingKey ? { headingKey: section.headingKey } : {}),
        handles: [...section.handles],
        cells,
        documentRevision: revisions.getDocumentRevision(model)
    };
}

/** Verify a captured section snapshot against the live model; returns a warning message on any change. */
export function sweepSectionIntegrityIssue(
    model: NotebookModel,
    documentKey: string,
    snapshot: SweepSectionSnapshot,
    revisions: SweepRevisionProviders
): string | undefined {
    const outlineCells = toOutlineCells(navigationCellsForModel(model));
    if (snapshot.source === 'section') {
        if (!snapshot.headingKey) {
            return SWEEP_SECTION_CHANGED_MESSAGE;
        }
        const outline = buildNotebookOutline(documentKey, outlineCells);
        const outlineSection = resolveOutlineSection(outline, snapshot.headingKey, outlineCells);
        if (!outlineSection || !sameSectionHandles(snapshot.handles, outlineSection.cellHandles)) {
            return SWEEP_SECTION_CHANGED_MESSAGE;
        }
        const currentCells: SweepSectionCellSnapshot[] = [];
        for (let index = outlineSection.startIndex; index < outlineSection.endIndex; index++) {
            const cell = model.cells[index];
            if (!cell) {
                return SWEEP_SECTION_CHANGED_MESSAGE;
            }
            currentCells.push(snapshotSectionCell(cell, model, revisions));
        }
        if (!sameSectionControls(snapshot.cells, currentCells)) {
            return SWEEP_SECTION_CHANGED_MESSAGE;
        }
    } else {
        if (snapshot.handles.length !== 1 || snapshot.handles[0] !== snapshot.parameterHandle) {
            return SWEEP_SECTION_CHANGED_MESSAGE;
        }
        const cell = model.cells.find((candidate) => candidate.handle === snapshot.parameterHandle);
        if (!cell || !sameSectionControls(snapshot.cells, [snapshotSectionCell(cell, model, revisions)])) {
            return SWEEP_SECTION_CHANGED_MESSAGE;
        }
    }
    for (const captured of snapshot.cells) {
        if (revisions.getCellSourceVersion(model, captured.handle) !== captured.sourceVersion) {
            return SWEEP_SECTION_CHANGED_MESSAGE;
        }
    }
    if (revisions.getDocumentRevision(model) !== snapshot.documentRevision) {
        return SWEEP_SECTION_CHANGED_MESSAGE;
    }
    const currentSection = resolveSectionForModel(model, documentKey, snapshot.parameterHandle);
    if (
        currentSection.source !== snapshot.source ||
        currentSection.headingKey !== snapshot.headingKey ||
        !sameSectionHandles(snapshot.handles, currentSection.handles)
    ) {
        return SWEEP_SECTION_CHANGED_MESSAGE;
    }
    return undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function outputRecordText(record: NotebookOutputRecord): string | undefined {
    const projection = record.projection;
    if (projection && typeof projection === 'object' && 'text' in projection && typeof projection.text === 'string') {
        return projection.text;
    }
    const item = record.bundle?.items?.find((candidate) => candidate.mime === 'text/plain' && candidate.encoding === 'utf8');
    return item?.data;
}

/** True for synthetic stale-output notices added by notebook execution, never real calculation output. */
export function isStaleNoticeOutputRecord(record: NotebookOutputRecord): boolean {
    const metadata = record.bundle?.metadata;
    if (isPlainRecord(metadata)) {
        const nukeNotebook = metadata.nukeNotebook;
        if (isPlainRecord(nukeNotebook) && nukeNotebook.stale === true) {
            return true;
        }
    }
    if (typeof record.outputId === 'string' && record.outputId.startsWith('nuke-notebook-notice-')) {
        const text = outputRecordText(record);
        if (typeof text === 'string' && text.startsWith('[Nuke Notebook] This result was produced')) {
            return true;
        }
    }
    return false;
}

function parameterKey(parameter: ResolvedNumberParameter): string {
    return `${parameter.cellId}:${parameter.name}`;
}

function findNumericParameter(model: NotebookModel, cellId: string, name: string): ResolvedNumberParameter | undefined {
    const resolved = resolveDeclaredParameters(model.metadata, parameterCellsForModel(model));
    return resolved.parameters.find(
        (parameter): parameter is ResolvedNumberParameter =>
            parameter.type === 'number' && parameter.cellId === cellId && parameter.name === name
    );
}

function outcomeFailure(
    outcome: NotebookExecutionOutcome | undefined,
    parameterHandle: number
): { readonly status: NotebookExecutionItemStatus; readonly message: string } | undefined {
    if (!outcome || !Array.isArray(outcome.items) || outcome.items.length === 0) {
        return { status: 'failed', message: 'The kernel returned no execution outcome.' };
    }
    const parameterItem = outcome.items.find((item) => item.handle === parameterHandle);
    const failedItem = outcome.items.find((item) => item.status !== 'ok');
    if (!parameterItem || parameterItem.status !== 'ok' || failedItem) {
        const item = failedItem ?? parameterItem;
        const status = item?.status ?? 'failed';
        const detail = item?.error?.message;
        const label = status === 'cancelled' ? 'cancelled/interrupted' : status;
        return {
            status,
            message: detail ? `${label}: ${detail}` : `${label} (cell ${item?.handle ?? parameterHandle})`
        };
    }
    if (!outcome.ok || outcome.status !== 'ok') {
        const status = outcome.status === 'cancelled' ? 'cancelled' : outcome.status === 'skipped' ? 'skipped' : 'failed';
        return { status, message: `section execution ${outcome.status}` };
    }
    return undefined;
}

export class NotebookParameterSweepController {
    private currentState: NotebookParameterSweepState = EMPTY_PARAMETER_SWEEP_STATE;
    private readonly listeners = new Set<() => void>();
    private runToken = 0;
    private disposed = false;

    constructor(protected readonly host: ParameterSweepHost) {}

    get state(): NotebookParameterSweepState {
        return this.currentState;
    }

    subscribe(listener: () => void): { dispose(): void } {
        this.listeners.add(listener);
        return {
            dispose: () => {
                this.listeners.delete(listener);
            }
        };
    }

    setParameterKey(parameterKey: string): void {
        if (this.currentState.running || parameterKey === this.currentState.parameterKey) {
            return;
        }
        this.update({ parameterKey, results: [], feedback: undefined });
    }

    setValuesText(valuesText: string): void {
        if (this.currentState.running || valuesText === this.currentState.valuesText) {
            return;
        }
        this.update({ valuesText, feedback: undefined });
    }

    setPinOutputs(pinOutputs: boolean): void {
        if (this.currentState.running || pinOutputs === this.currentState.pinOutputs) {
            return;
        }
        this.update({ pinOutputs });
    }

    resetForModelChange(): void {
        this.runToken += 1;
        this.currentState = EMPTY_PARAMETER_SWEEP_STATE;
        this.emit();
    }

    dispose(): void {
        this.disposed = true;
        this.runToken += 1;
        this.listeners.clear();
    }

    stopAfterCurrentRun(): void {
        if (!this.currentState.running || this.currentState.stopRequested) {
            return;
        }
        this.update({
            stopRequested: true,
            feedback: { text: 'Stopping after the current run…', warning: false }
        });
    }

    protected update(patch: Partial<NotebookParameterSweepState>): void {
        this.currentState = { ...this.currentState, ...patch };
        this.emit();
    }

    protected updateForToken(token: number, patch: Partial<NotebookParameterSweepState>): boolean {
        if (this.disposed || token !== this.runToken) {
            return false;
        }
        this.update(patch);
        return true;
    }

    protected emit(): void {
        for (const listener of Array.from(this.listeners)) {
            try {
                listener();
            } catch {
                // Listener errors must not break sweep execution or state updates.
            }
        }
    }

    /** Start a sweep with the selected numeric parameter and validated values text. */
    async startSweep(requestedParameterKey?: string): Promise<void> {
        if (this.disposed || this.currentState.running) {
            return;
        }
        const model = this.host.getModel();
        if (!model) {
            this.update({ feedback: { text: 'The notebook is no longer open.', warning: true } });
            return;
        }
        const key = requestedParameterKey || this.currentState.parameterKey;
        const selected = resolveDeclaredParameters(model.metadata, parameterCellsForModel(model)).parameters.find(
            (parameter): parameter is ResolvedNumberParameter => parameter.type === 'number' && parameterKey(parameter) === key
        );
        if (!selected) {
            this.update({ feedback: { text: 'Choose a valid numeric parameter to sweep.', warning: true } });
            return;
        }
        if (model.readOnly) {
            this.update({ feedback: { text: 'This notebook is read-only.', warning: true } });
            return;
        }
        if (!this.host.isWorkspaceTrusted()) {
            this.update({ feedback: { text: 'Trust this workspace before running a sweep.', warning: true } });
            return;
        }
        const service = this.host.getSessionService();
        if (!service || typeof service.executeCellsWithOutcome !== 'function') {
            this.update({ feedback: { text: 'Native notebook execution is unavailable.', warning: true } });
            return;
        }
        const validation = parseSweepValues(this.currentState.valuesText, {
            min: selected.min,
            max: selected.max,
            step: selected.step,
            unit: selected.unit,
            integerTarget: !isFloatParameterLiteral(selected.assignment.literal),
            enforceStep: isParameterValueOnStep(selected.value, selected.min, selected.step)
        });
        if (!validation.ok) {
            this.update({ feedback: { text: validation.reason, warning: true } });
            return;
        }
        const targetCellId = selected.cellId;
        const targetName = selected.name;
        const targetUnit = selected.unit;
        const documentKey =
            this.host.getDocumentKey() ??
            (() => {
                try {
                    return model.uri?.toString?.() ?? 'notebook';
                } catch {
                    return 'notebook';
                }
            })();
        const initialSection = resolveSectionForModel(model, documentKey, selected.cellHandle);
        const initialSectionIssue = sweepSectionFirstExecutableIssue(selected, initialSection);
        if (initialSectionIssue) {
            this.update({ feedback: { text: `${initialSectionIssue} Nothing was run or pinned.`, warning: true } });
            return;
        }
        const pinOutputs = this.currentState.pinOutputs;
        const values = validation.values;
        const token = ++this.runToken;
        const results: ParameterSweepRunResult[] = [];
        this.update({
            parameterKey: key,
            running: true,
            stopRequested: false,
            results: [],
            feedback: {
                text: `Running sweep 1 of ${values.length}: ${targetName} = ${selected.assignment.literal}…`,
                warning: false
            }
        });
        let errorMessage: string | undefined;
        let stopped = false;
        try {
            for (let index = 0; index < values.length; index++) {
                if (this.disposed || token !== this.runToken) {
                    return;
                }
                if (this.currentState.stopRequested) {
                    stopped = true;
                    break;
                }
                const targetValue = values[index];
                const currentModel = this.host.getModel();
                if (!currentModel || currentModel !== model) {
                    errorMessage = 'The notebook changed during the sweep; remaining runs were skipped.';
                    break;
                }
                let currentParameter = findNumericParameter(currentModel, targetCellId, targetName);
                if (!currentParameter) {
                    errorMessage = `${targetName} is no longer valid; sweep stopped.`;
                    break;
                }
                if (currentParameter.value !== targetValue) {
                    const prepared = prepareParameterEdit(
                        currentModel.metadata,
                        parameterCellsForModel(currentModel),
                        {
                            cellId: currentParameter.cellId,
                            name: currentParameter.name,
                            sourceVersion: currentParameter.sourceVersion,
                            cellHandle: currentParameter.cellHandle,
                            expectedValue: currentParameter.value
                        },
                        targetValue
                    );
                    if (!prepared.ok) {
                        errorMessage = prepared.issue.message;
                        break;
                    }
                    const cellIndex = prepared.edit.parameter.cellIndex;
                    const liveCell = currentModel.cells[cellIndex];
                    if (!liveCell || liveCell.handle !== prepared.edit.parameter.cellHandle) {
                        errorMessage = 'The parameter cell changed before a sweep edit could be applied.';
                        break;
                    }
                    const updatedCell = { ...readLiveCellData(liveCell), source: prepared.edit.newSource };
                    try {
                        currentModel.applyEdits(
                            [{ editType: CellEditType.Replace, index: cellIndex, count: 1, cells: [updatedCell] }],
                            true
                        );
                    } catch {
                        errorMessage = 'The parameter change could not be applied; sweep stopped.';
                        break;
                    }
                }
                // Theia replaces edited cells with new handles. Re-resolve both the
                // parameter assignment and the live section handles after every edit.
                const editedParameter = findNumericParameter(currentModel, targetCellId, targetName);
                if (!editedParameter || editedParameter.value !== targetValue) {
                    errorMessage = `The edited parameter ${targetName} could not be verified before running; sweep stopped.`;
                    break;
                }
                const section = resolveSectionForModel(currentModel, documentKey, editedParameter.cellHandle);
                if (section.handles.length === 0) {
                    errorMessage = 'The parameter section has no executable cells; sweep stopped.';
                    break;
                }
                const sectionIssue = sweepSectionFirstExecutableIssue(editedParameter, section);
                if (sectionIssue) {
                    errorMessage = `${sectionIssue} The sweep stopped before running that value.`;
                    break;
                }
                const sectionSnapshot = captureSweepSectionSnapshot(
                    currentModel,
                    documentKey,
                    editedParameter.cellHandle,
                    this.host,
                    section
                );
                if (!sectionSnapshot) {
                    errorMessage = 'The parameter section could not be verified before running; sweep stopped.';
                    break;
                }
                const beforeRunIssue = sweepSectionIntegrityIssue(currentModel, documentKey, sectionSnapshot, this.host);
                if (beforeRunIssue) {
                    errorMessage = beforeRunIssue;
                    break;
                }
                const sectionHandles = [...sectionSnapshot.handles];
                const executedLiteral = editedParameter.assignment.literal;
                this.updateForToken(token, {
                    feedback: {
                        text: `Running sweep ${index + 1} of ${values.length}: ${targetName} = ${executedLiteral}…`,
                        warning: false
                    }
                });
                let outcome: NotebookExecutionOutcome;
                try {
                    outcome = await service.executeCellsWithOutcome(currentModel.uri, sectionHandles);
                } catch (error) {
                    errorMessage = error instanceof Error ? error.message : 'The parameter section could not be run.';
                    break;
                }
                if (this.disposed || token !== this.runToken) {
                    return;
                }
                const liveModelAfterRun = this.host.getModel();
                if (!liveModelAfterRun || liveModelAfterRun !== model) {
                    errorMessage = 'The notebook changed during the sweep; outputs were not collected or pinned.';
                    break;
                }
                const verifiedAfterRun = findNumericParameter(liveModelAfterRun, targetCellId, targetName);
                if (!verifiedAfterRun || verifiedAfterRun.value !== targetValue) {
                    errorMessage = `The parameter ${targetName} no longer matches ${executedLiteral} after execution; outputs were not pinned.`;
                    break;
                }
                const afterRunIssue = sweepSectionIntegrityIssue(liveModelAfterRun, documentKey, sectionSnapshot, this.host);
                if (afterRunIssue) {
                    errorMessage = afterRunIssue;
                    break;
                }
                const failure = outcomeFailure(outcome, verifiedAfterRun.cellHandle);
                if (failure) {
                    const failureResult: ParameterSweepRunResult = {
                        literal: executedLiteral,
                        status: failure.status,
                        outputCount: 0,
                        pinnedCount: 0,
                        notice: failure.message
                    };
                    results.push(failureResult);
                    this.updateForToken(token, { results: [...results] });
                    errorMessage = `Sweep run ${index + 1} ${failure.message}. No outputs were collected or pinned for that run.`;
                    break;
                }
                let outputs: readonly NotebookOutputRecord[] = [];
                try {
                    outputs = this.host
                        .listOutputs(liveModelAfterRun, { workspaceTrusted: this.host.isWorkspaceTrusted() })
                        .filter(
                            (record) =>
                                record.documentKey === documentKey &&
                                sectionHandles.includes(record.cellHandle) &&
                                outcome.items.some((item) => item.handle === record.cellHandle && item.status === 'ok') &&
                                !isStaleNoticeOutputRecord(record)
                        );
                } catch {
                    outputs = [];
                }
                let pinnedCount = 0;
                let notice: string | undefined;
                if (pinOutputs) {
                    for (const record of outputs) {
                        try {
                            const pinResult = this.host.pinOutput(record, {
                                label: `Sweep ${targetName} = ${executedLiteral}${targetUnit ? ` ${targetUnit}` : ''} · ${record.cellLabel}`
                            });
                            if (pinResult.ok) {
                                pinnedCount += 1;
                            } else {
                                notice = pinResult.message;
                            }
                        } catch {
                            notice = 'One or more outputs could not be pinned.';
                        }
                    }
                }
                results.push({
                    literal: executedLiteral,
                    status: 'ok',
                    outputCount: outputs.length,
                    pinnedCount,
                    ...(notice ? { notice } : {})
                });
                this.updateForToken(token, {
                    results: [...results],
                    feedback: {
                        text: `Sweep run ${index + 1} of ${values.length} complete: ${targetName} = ${executedLiteral}, ${outputs.length} ${
                            outputs.length === 1 ? 'output' : 'outputs'
                        }.`,
                        warning: false
                    }
                });
                if (this.currentState.stopRequested) {
                    stopped = true;
                    break;
                }
            }
        } finally {
            if (!this.disposed && token === this.runToken) {
                const feedback: ParameterSweepFeedback = errorMessage
                    ? {
                          text: `${errorMessage}${results.length > 0 ? ` Completed ${results.filter((entry) => entry.status === 'ok').length} of ${values.length} runs.` : ''}`,
                          warning: true
                      }
                    : stopped
                      ? {
                            text: `Sweep stopped after ${results.length} of ${values.length} runs. The last applied value remains in the notebook.`,
                            warning: false
                        }
                      : {
                            text: `Sweep complete: ${results.length} ${results.length === 1 ? 'run' : 'runs'}.${
                                pinOutputs ? ' Pin outputs are available in Pins and Results for comparison.' : ''
                            } The last applied value remains in the notebook.`,
                            warning: false
                        };
                this.update({ running: false, stopRequested: false, feedback });
            }
        }
    }
}
