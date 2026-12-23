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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Declared numeric parameter controls for the Workbench inspector.
 *
 * Controls exist only for strictly validated, recipe-owned declarations whose
 * cell source is a dedicated simple numeric assignment. Draft strings stay
 * local, preview the exact literal-only source change and apply as one
 * undoable live-model edit after rechecking the document, cell, declaration
 * and source version. Applying never runs cells.
 *
 * @module nuke-notebook/browser/workbench/inspector
 */

import * as React from '@theia/core/shared/react';
import { CellEditType, type CellData } from '@theia/notebook/lib/common';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import {
    isFloatParameterLiteral,
    isParameterValueOnStep,
    prepareParameterEdit,
    resolveDeclaredParameters,
    type ParameterCellLike,
    type ResolvedDeclaredParameter
} from '../../../common/notebook-parameters';
import {
    formatParameterBoundaryDraft,
    formatParameterChangePreview,
    formatParameterDraft,
    stepParameterDraft,
    validateParameterDraft
} from './notebook-workbench-parameter-controls-model';

export interface NotebookWorkbenchParameterControlsProps {
    readonly model: NotebookModel;
    readonly context: NotebookWorkbenchContext;
}

function parameterCellsForModel(model: NotebookModel): ParameterCellLike[] {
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

function parameterKey(parameter: Pick<ResolvedDeclaredParameter, 'cellId' | 'name'>): string {
    return `${parameter.cellId}:${parameter.name}`;
}

function readLiveCellData(cell: NotebookCellModel): CellData {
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

export const NotebookWorkbenchParameterControls: React.FC<NotebookWorkbenchParameterControlsProps> = ({ model, context }) => {
    const baseId = React.useId().replace(/[^A-Za-z0-9_-]/g, '');
    const resolved = resolveDeclaredParameters(model.metadata, parameterCellsForModel(model));
    const [drafts, setDrafts] = React.useState<Record<string, string>>({});
    const [feedback, setFeedback] = React.useState<{ readonly text: string; readonly warning: boolean } | undefined>(undefined);
    const lastBaselinesRef = React.useRef<Record<string, string>>({});
    const lastModelRef = React.useRef<NotebookModel | undefined>(undefined);
    const applyButtonRefs = React.useRef(new Map<string, HTMLButtonElement>());

    const signature = resolved.parameters
        .map(
            (parameter) =>
                `${parameterKey(parameter)}:${parameter.value}:${parameter.assignment.literal}:${parameter.sourceVersion}:${parameter.cellHandle}`
        )
        .join('|');

    React.useEffect(() => {
        if (lastModelRef.current !== model) {
            lastModelRef.current = model;
            lastBaselinesRef.current = {};
            setDrafts({});
            setFeedback(undefined);
        }
        const seen = lastBaselinesRef.current;
        const updates: Record<string, string> = {};
        let changed = false;
        const currentKeys = new Set<string>();
        for (const parameter of resolved.parameters) {
            const key = parameterKey(parameter);
            currentKeys.add(key);
            const baseline = `${parameter.value}:${parameter.assignment.literal}`;
            if (seen[key] !== baseline) {
                seen[key] = baseline;
                updates[key] = parameter.assignment.literal;
                changed = true;
            }
        }
        for (const key of Object.keys(seen)) {
            if (!currentKeys.has(key)) {
                delete seen[key];
            }
        }
        if (changed) {
            setDrafts((previous) => ({ ...previous, ...updates }));
        }
    }, [model, signature]);

    if (resolved.parameters.length === 0 && resolved.issues.length === 0) {
        return null;
    }

    const setDraft = (key: string, value: string): void => {
        setDrafts((previous) => ({ ...previous, [key]: value }));
    };

    const applyParameter = (parameter: ResolvedDeclaredParameter, value: number): void => {
        const liveModel = context.model;
        if (!liveModel || liveModel !== model) {
            setFeedback({ text: 'The notebook changed before this edit could be applied. Review the value and try again.', warning: true });
            return;
        }
        if (liveModel.readOnly) {
            setFeedback({ text: 'This notebook is read-only.', warning: true });
            return;
        }
        const prepared = prepareParameterEdit(
            liveModel.metadata,
            parameterCellsForModel(liveModel),
            {
                cellId: parameter.cellId,
                name: parameter.name,
                sourceVersion: parameter.sourceVersion,
                cellHandle: parameter.cellHandle,
                expectedValue: parameter.value
            },
            value
        );
        if (!prepared.ok) {
            setFeedback({ text: prepared.issue.message, warning: true });
            return;
        }
        const cellIndex = prepared.edit.parameter.cellIndex;
        const liveCell = liveModel.cells[cellIndex];
        if (!liveCell || liveCell.handle !== prepared.edit.parameter.cellHandle) {
            setFeedback({ text: 'The parameter cell changed before this edit could be applied.', warning: true });
            return;
        }
        const currentData = readLiveCellData(liveCell);
        const updatedCell: CellData = { ...currentData, source: prepared.edit.newSource };
        try {
            liveModel.applyEdits([{ editType: CellEditType.Replace, index: cellIndex, count: 1, cells: [updatedCell] }], true);
        } catch {
            setFeedback({ text: 'The parameter change could not be applied. The notebook was not modified.', warning: true });
            return;
        }
        const key = parameterKey(parameter);
        const restoreApplyFocus = (): void => {
            const button = applyButtonRefs.current.get(key);
            if (!button || !button.isConnected || typeof document === 'undefined') {
                return;
            }
            const active = document.activeElement;
            if (active === button) {
                return;
            }
            if (active instanceof Element && active.closest('.nuke-notebook-workbench-inspector-pane')) {
                return;
            }
            button.focus();
        };
        setDrafts((previous) => ({ ...previous, [key]: prepared.edit.literal }));
        setFeedback({
            text: `Applied ${parameter.name} = ${prepared.edit.literal} ${parameter.unit}. Existing results may be stale; run the section explicitly to refresh.`,
            warning: false
        });
        // Applying a model edit can focus the cell editor; keep the keyboard
        // user on the inspected parameter rather than dropping them in code.
        restoreApplyFocus();
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(restoreApplyFocus);
        }
    };

    const renderParameter = (parameter: ResolvedDeclaredParameter, index: number): React.ReactNode => {
        const key = parameterKey(parameter);
        const inputId = `${baseId}-param-${index}`;
        const errorId = `${baseId}-param-error-${index}`;
        const previewId = `${baseId}-param-preview-${index}`;
        const floatLiteral = isFloatParameterLiteral(parameter.assignment.literal);
        const integerTarget = !floatLiteral;
        const enforceStep = isParameterValueOnStep(parameter.value, parameter.min, parameter.step);
        const currentText = parameter.assignment.literal;
        const draft = drafts[key] ?? currentText;
        const validation = validateParameterDraft(
            draft,
            parameter.min,
            parameter.max,
            parameter.unit,
            integerTarget,
            enforceStep ? parameter.step : undefined
        );
        const changed = validation.ok && validation.value !== parameter.value;
        const readOnlyReason = model.readOnly ? 'This notebook is read-only.' : undefined;
        const applyReason =
            readOnlyReason ?? (!validation.ok ? validation.reason : !changed ? 'Enter a different value to apply.' : undefined);
        const canApply = !applyReason;
        const sliderValue = validation.ok ? validation.value : parameter.value;
        const describedBy = !validation.ok ? errorId : changed ? previewId : undefined;
        const setValue = (value: string): void => setDraft(key, value);

        return (
            <div key={key} className="nuke-notebook-workbench-parameter" data-parameter-name={parameter.name}>
                <div className="nuke-notebook-workbench-parameter-head">
                    <label htmlFor={inputId} className="nuke-notebook-workbench-parameter-label">
                        {parameter.label}
                    </label>
                    <span className="nuke-notebook-workbench-parameter-scope">
                        Cell {parameter.cellIndex + 1} · {parameter.name}
                    </span>
                </div>
                <div className="nuke-notebook-workbench-parameter-field-row">
                    <input
                        id={inputId}
                        type="text"
                        inputMode="decimal"
                        role="spinbutton"
                        className="nuke-notebook-workbench-parameter-input"
                        aria-label={`${parameter.label} (${parameter.unit})`}
                        aria-valuemin={parameter.min}
                        aria-valuemax={parameter.max}
                        aria-valuenow={validation.ok ? validation.value : undefined}
                        aria-valuetext={`${validation.ok ? formatParameterDraft(validation.value, floatLiteral) : draft} ${parameter.unit}`}
                        aria-invalid={!validation.ok}
                        aria-describedby={describedBy}
                        value={draft}
                        onChange={(event) => setValue(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                                event.preventDefault();
                                const next = stepParameterDraft(
                                    draft,
                                    parameter.value,
                                    event.key === 'ArrowUp' ? 1 : -1,
                                    parameter.min,
                                    parameter.max,
                                    parameter.step,
                                    floatLiteral,
                                    integerTarget,
                                    enforceStep
                                );
                                setValue(next);
                            } else if (event.key === 'Home') {
                                event.preventDefault();
                                setValue(
                                    formatParameterBoundaryDraft(
                                        'min',
                                        parameter.min,
                                        parameter.max,
                                        parameter.step,
                                        floatLiteral,
                                        enforceStep
                                    )
                                );
                            } else if (event.key === 'End') {
                                event.preventDefault();
                                setValue(
                                    formatParameterBoundaryDraft(
                                        'max',
                                        parameter.min,
                                        parameter.max,
                                        parameter.step,
                                        floatLiteral,
                                        enforceStep
                                    )
                                );
                            } else if (event.key === 'Escape') {
                                event.preventDefault();
                                event.stopPropagation();
                                setValue(currentText);
                            }
                        }}
                    />
                    <span className="nuke-notebook-workbench-parameter-unit">{parameter.unit}</span>
                </div>
                <input
                    type="range"
                    className="nuke-notebook-workbench-parameter-slider"
                    aria-label={`${parameter.label} slider (${parameter.unit})`}
                    min={parameter.min}
                    max={parameter.max}
                    step={enforceStep ? parameter.step : integerTarget ? 1 : 'any'}
                    value={sliderValue}
                    onChange={(event) => setValue(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                            event.preventDefault();
                            event.stopPropagation();
                            setValue(currentText);
                        }
                    }}
                />
                <div className="nuke-notebook-workbench-parameter-range">
                    <span>
                        Min {formatParameterDraft(parameter.min)} {parameter.unit}
                    </span>
                    <span>
                        Step {formatParameterDraft(parameter.step)} {parameter.unit}
                    </span>
                    <span>
                        Max {formatParameterDraft(parameter.max)} {parameter.unit}
                    </span>
                </div>
                {!validation.ok && (
                    <p id={errorId} className="nuke-notebook-workbench-parameter-error" role="alert">
                        {validation.reason}
                    </p>
                )}
                {changed && validation.ok && (
                    <p id={previewId} className="nuke-notebook-workbench-parameter-preview" role="status">
                        {formatParameterChangePreview(parameter.name, currentText, validation.value, floatLiteral, parameter.unit)}
                        <span className="nuke-notebook-workbench-parameter-preview-scope">
                            {' '}
                            · Cell {parameter.cellIndex + 1} · {resolved.recipeId} v{resolved.recipeVersion}
                        </span>
                    </p>
                )}
                <div className="nuke-notebook-workbench-parameter-actions">
                    <Tooltip content="Reset to the current source value" position="top">
                        <button
                            type="button"
                            className="nuke-notebook-workbench-inspector-action"
                            aria-label={`Reset ${parameter.label}`}
                            aria-disabled={draft === currentText ? 'true' : undefined}
                            onClick={() => {
                                if (draft !== currentText) {
                                    setValue(currentText);
                                }
                            }}
                        >
                            Reset
                        </button>
                    </Tooltip>
                    <Tooltip content={applyReason ?? `Apply ${parameter.name} to the cell source`} position="top">
                        <button
                            ref={(element) => {
                                if (element) {
                                    applyButtonRefs.current.set(key, element);
                                } else {
                                    applyButtonRefs.current.delete(key);
                                }
                            }}
                            type="button"
                            className={`nuke-notebook-workbench-inspector-button nuke-notebook-workbench-parameter-apply${canApply ? '' : ' nuke-notebook-workbench-inspector-disabled'}`}
                            aria-label={`Apply ${parameter.label}`}
                            aria-disabled={canApply ? undefined : 'true'}
                            onClick={() => {
                                if (canApply && validation.ok) {
                                    applyParameter(parameter, validation.value);
                                }
                            }}
                        >
                            Apply
                        </button>
                    </Tooltip>
                </div>
            </div>
        );
    };

    return (
        <section
            className="nuke-notebook-workbench-inspector-section nuke-notebook-workbench-parameter-section"
            aria-label="Declared parameters"
        >
            <h3 className="nuke-notebook-workbench-inspector-label">PARAMETERS</h3>
            <p className="nuke-notebook-workbench-inspector-note">
                Reviewed numeric inputs from recipe metadata. Apply edits only the declared literal; running remains a separate decision.
            </p>
            {resolved.parameters.map(renderParameter)}
            {resolved.issues.length > 0 && (
                <p className="nuke-notebook-workbench-inspector-stale" role="note">
                    Some declared parameters could not be verified because their cell source or declaration changed; edit the cell source
                    directly.
                </p>
            )}
            {feedback && (
                <p
                    className={`nuke-notebook-workbench-inspector-feedback${feedback.warning ? ' nuke-notebook-workbench-parameter-feedback-warning' : ''}`}
                    role="status"
                    aria-live="polite"
                >
                    {feedback.text}
                </p>
            )}
        </section>
    );
};
