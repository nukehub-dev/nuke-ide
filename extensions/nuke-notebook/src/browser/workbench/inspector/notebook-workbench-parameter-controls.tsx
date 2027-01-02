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
 * Declared parameter controls for the Workbench inspector.
 *
 * Controls exist only for strictly validated, recipe-owned declarations whose
 * cell source is a dedicated simple literal assignment. Draft strings stay
 * local, preview the exact literal-only source change and apply as one
 * undoable live-model edit after rechecking the document, cell, declaration
 * and source version. Applying never runs cells; Run Section and bounded
 * sweeps are separate explicit actions whose scope is named before running.
 *
 * @module nuke-notebook/browser/workbench/inspector
 */

import * as React from '@theia/core/shared/react';
import { CellEditType, type CellData } from '@theia/notebook/lib/common';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import {
    isFloatParameterLiteral,
    isParameterValueOnStep,
    prepareParameterEdit,
    resolveDeclaredParameters,
    type ParameterScalar,
    type ResolvedDeclaredParameter,
    type ResolvedNumberParameter
} from '../../../common/notebook-parameters';
import {
    formatParameterChangePreview,
    formatParameterDraft,
    formatParameterLiteralChangePreview,
    formatParameterScalar,
    SWEEP_HELP_COPY,
    SWEEP_PREREQUISITE_COPY,
    formatSweepPlanPreview,
    groupDeclaredParameters,
    isPreviousSweepResults,
    parameterDraftFromLogSlider,
    parameterSliderBounds,
    parameterSliderPosition,
    parameterSpinbuttonDraftForKey,
    parseSweepValues,
    validateParameterDraft
} from './notebook-workbench-parameter-controls-model';
import {
    EMPTY_PARAMETER_SWEEP_STATE,
    parameterCellsForModel,
    readLiveCellData,
    resolveSectionForModel,
    sweepSectionFirstExecutableIssue,
    type NotebookParameterSweepController
} from './notebook-workbench-parameter-sweep';

export interface NotebookWorkbenchParameterControlsProps {
    readonly model: NotebookModel;
    readonly context: NotebookWorkbenchContext;
}

type Feedback = { readonly text: string; readonly warning: boolean };

function documentKeyForModel(model: NotebookModel, context: NotebookWorkbenchContext): string {
    try {
        const reader = (context as unknown as { getDocumentKey?: () => string | undefined }).getDocumentKey;
        const value = typeof reader === 'function' ? reader.call(context) : undefined;
        if (typeof value === 'string' && value.length > 0) {
            return value;
        }
    } catch {
        // fall through to the URI
    }
    try {
        return model.uri?.toString?.() ?? 'notebook';
    } catch {
        return 'notebook';
    }
}

function resolveSectionForParameter(model: NotebookModel, context: NotebookWorkbenchContext, cellHandle: number) {
    return resolveSectionForModel(model, documentKeyForModel(model, context), cellHandle);
}

function parameterKey(parameter: Pick<ResolvedDeclaredParameter, 'cellId' | 'name'>): string {
    return `${parameter.cellId}:${parameter.name}`;
}

function parameterDraftFor(parameter: ResolvedDeclaredParameter): string {
    if (parameter.type === 'number') {
        return parameter.assignment.literal;
    }
    if (parameter.type === 'choice') {
        return parameter.value;
    }
    return parameter.value ? 'true' : 'false';
}

function isNumberParameter(parameter: ResolvedDeclaredParameter): parameter is ResolvedNumberParameter {
    return parameter.type === 'number';
}

export const NotebookWorkbenchParameterControls: React.FC<NotebookWorkbenchParameterControlsProps> = ({ model, context }) => {
    const baseId = React.useId().replace(/[^A-Za-z0-9_-]/g, '');
    const resolved = resolveDeclaredParameters(model.metadata, parameterCellsForModel(model));
    const numericParameters = resolved.parameters.filter(isNumberParameter);
    const [drafts, setDrafts] = React.useState<Record<string, string>>({});
    const [feedback, setFeedback] = React.useState<Feedback | undefined>(undefined);
    const lastBaselinesRef = React.useRef<Record<string, string>>({});
    const lastModelRef = React.useRef<NotebookModel | undefined>(undefined);
    const applyButtonRefs = React.useRef(new Map<string, HTMLButtonElement>());
    const [, forceSweepRender] = React.useReducer((value: number) => value + 1, 0);
    const sweepController = (context as unknown as { parameterSweep?: NotebookParameterSweepController }).parameterSweep;
    const sweepState = sweepController?.state ?? EMPTY_PARAMETER_SWEEP_STATE;

    React.useEffect(() => {
        if (!sweepController) {
            return undefined;
        }
        const subscription = sweepController.subscribe(() => forceSweepRender());
        return () => subscription.dispose();
    }, [sweepController]);

    const signature = resolved.parameters
        .map(
            (parameter) =>
                `${parameterKey(parameter)}:${parameter.type}:${formatParameterScalar(parameter.value)}:${parameter.assignment.literal}:${parameter.sourceVersion}:${parameter.cellHandle}`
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
            const baseline = `${parameter.type}:${formatParameterScalar(parameter.value)}:${parameter.assignment.literal}`;
            if (seen[key] !== baseline) {
                seen[key] = baseline;
                updates[key] = parameterDraftFor(parameter);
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

    const trusted = context.isWorkspaceTrusted();
    const sessionService = context.sessionService;
    const executionAvailable = !!sessionService && typeof sessionService.executeCellsFromKernel === 'function';
    const sweepExecutionAvailable =
        !!sessionService &&
        typeof (sessionService as unknown as { executeCellsWithOutcome?: unknown }).executeCellsWithOutcome === 'function';
    const executionReason = !trusted
        ? 'Trust this workspace before running code.'
        : !executionAvailable
          ? 'Native notebook execution is unavailable.'
          : undefined;
    const sweepExecutionReason = !trusted
        ? 'Trust this workspace before running code.'
        : !sweepExecutionAvailable
          ? 'Native notebook execution is unavailable.'
          : undefined;

    const restoreApplyFocus = (key: string): void => {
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

    const applyParameterEdit = (
        parameter: ResolvedDeclaredParameter,
        value: ParameterScalar
    ): { readonly ok: true; readonly literal: string } | { readonly ok: false; readonly message: string } => {
        const liveModel = context.model;
        if (!liveModel || liveModel !== model) {
            return { ok: false, message: 'The notebook changed before this edit could be applied. Review the value and try again.' };
        }
        if (liveModel.readOnly) {
            return { ok: false, message: 'This notebook is read-only.' };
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
            return { ok: false, message: prepared.issue.message };
        }
        const cellIndex = prepared.edit.parameter.cellIndex;
        const liveCell = liveModel.cells[cellIndex];
        if (!liveCell || liveCell.handle !== prepared.edit.parameter.cellHandle) {
            return { ok: false, message: 'The parameter cell changed before this edit could be applied.' };
        }
        const currentData = readLiveCellData(liveCell);
        const updatedCell: CellData = { ...currentData, source: prepared.edit.newSource };
        try {
            liveModel.applyEdits([{ editType: CellEditType.Replace, index: cellIndex, count: 1, cells: [updatedCell] }], true);
        } catch {
            return { ok: false, message: 'The parameter change could not be applied. The notebook was not modified.' };
        }
        return { ok: true, literal: prepared.edit.literal };
    };

    const applyParameter = (parameter: ResolvedDeclaredParameter, value: ParameterScalar): void => {
        const result = applyParameterEdit(parameter, value);
        if (!result.ok) {
            setFeedback({ text: result.message, warning: true });
            return;
        }
        const key = parameterKey(parameter);
        const unitSuffix = parameter.unit ? ` ${parameter.unit}` : '';
        const nextDraft =
            parameter.type === 'number' ? result.literal : parameter.type === 'choice' ? String(value) : value ? 'true' : 'false';
        setDrafts((previous) => ({ ...previous, [key]: nextDraft }));
        setFeedback({
            text: `Applied ${parameter.name} = ${result.literal}${unitSuffix}. Existing results may be stale; run the section explicitly to refresh.`,
            warning: false
        });
        // Applying a model edit can focus the cell editor; keep the keyboard
        // user on the inspected parameter rather than dropping them in code.
        restoreApplyFocus(key);
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => restoreApplyFocus(key));
        }
    };

    const runParameterSection = async (parameter: ResolvedDeclaredParameter): Promise<void> => {
        const liveModel = context.model;
        if (!liveModel || liveModel !== model) {
            setFeedback({ text: 'The notebook changed before the section could run.', warning: true });
            return;
        }
        if (executionReason || !sessionService) {
            setFeedback({ text: executionReason ?? 'Native notebook execution is unavailable.', warning: true });
            return;
        }
        const section = resolveSectionForParameter(liveModel, context, parameter.cellHandle);
        if (section.handles.length === 0) {
            setFeedback({
                text: 'Place the parameter under a Markdown heading or run its cell section from the toolbar.',
                warning: true
            });
            return;
        }
        const scopeName = section.headingTitle ?? `Cell ${parameter.cellIndex + 1}`;
        setFeedback({
            text: `Running ${scopeName} (${section.handles.length} ${section.handles.length === 1 ? 'cell' : 'cells'})…`,
            warning: false
        });
        try {
            await sessionService.executeCellsFromKernel(liveModel.uri, [...section.handles]);
            if (context.model === model) {
                setFeedback({
                    text: `Ran ${scopeName} (${section.handles.length} ${section.handles.length === 1 ? 'cell' : 'cells'}). Results updated in the notebook.`,
                    warning: false
                });
            }
        } catch (error) {
            setFeedback({
                text: error instanceof Error ? error.message : 'The parameter section could not be run.',
                warning: true
            });
        }
    };

    const effectiveSweepKey = numericParameters.some((parameter) => parameterKey(parameter) === sweepState.parameterKey)
        ? sweepState.parameterKey
        : numericParameters[0]
          ? parameterKey(numericParameters[0])
          : '';
    const sweepParameter = numericParameters.find((parameter) => parameterKey(parameter) === effectiveSweepKey);

    const renderParameterActions = (
        parameter: ResolvedDeclaredParameter,
        key: string,
        draft: string,
        currentDraft: string,
        canApply: boolean,
        applyReason: string | undefined,
        changed: boolean
    ): React.ReactNode => {
        const section = resolveSectionForParameter(model, context, parameter.cellHandle);
        const sectionReason =
            executionReason ??
            (section.handles.length === 0
                ? 'Place the parameter under a Markdown heading or run its cell section from the toolbar.'
                : sweepState.running
                  ? 'Stop the sweep before running a section.'
                  : undefined);
        const scopeName = section.headingTitle ?? `Cell ${parameter.cellIndex + 1}`;
        return (
            <div className="nuke-notebook-workbench-parameter-actions">
                <Tooltip content="Reset to the current source value" position="top">
                    <button
                        type="button"
                        className="nuke-notebook-workbench-inspector-action"
                        aria-label={`Reset ${parameter.label}`}
                        aria-disabled={draft === currentDraft ? 'true' : undefined}
                        onClick={() => {
                            if (draft !== currentDraft) {
                                setDraft(key, currentDraft);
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
                            if (!canApply) {
                                return;
                            }
                            if (parameter.type === 'number') {
                                const validation = validateParameterDraft(
                                    draft,
                                    parameter.min,
                                    parameter.max,
                                    parameter.unit,
                                    !isFloatParameterLiteral(parameter.assignment.literal),
                                    isParameterValueOnStep(parameter.value, parameter.min, parameter.step) ? parameter.step : undefined
                                );
                                if (validation.ok && validation.value !== parameter.value) {
                                    applyParameter(parameter, validation.value);
                                }
                            } else if (parameter.type === 'choice') {
                                if (draft !== parameter.value) {
                                    applyParameter(parameter, draft);
                                }
                            } else {
                                const next = draft === 'true';
                                if (next !== parameter.value) {
                                    applyParameter(parameter, next);
                                }
                            }
                        }}
                    >
                        Apply
                    </button>
                </Tooltip>
                <Tooltip content={sectionReason ?? `Run the ${scopeName} section containing ${parameter.name}`} position="top">
                    <button
                        type="button"
                        className="nuke-notebook-workbench-inspector-action nuke-notebook-workbench-parameter-run"
                        aria-label={`Run section for ${parameter.label}`}
                        aria-disabled={sectionReason ? 'true' : undefined}
                        onClick={() => {
                            if (!sectionReason) {
                                void runParameterSection(parameter);
                            }
                        }}
                    >
                        Run section
                    </button>
                </Tooltip>
                {changed && <span className="nuke-notebook-workbench-parameter-unsaved">Draft</span>}
            </div>
        );
    };

    const renderNumberParameter = (parameter: ResolvedNumberParameter, index: number): React.ReactNode => {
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
        const sweepReason = sweepState.running ? 'Stop the sweep before applying changes.' : undefined;
        const applyReason =
            readOnlyReason ??
            sweepReason ??
            (!validation.ok ? validation.reason : !changed ? 'Enter a different value to apply.' : undefined);
        const canApply = !applyReason;
        const logScale = parameter.scale === 'log';
        const sliderBounds = parameterSliderBounds(parameter.min, parameter.max, logScale, parameter.step, integerTarget, enforceStep);
        const sliderValue = logScale
            ? parameterSliderPosition(validation.ok ? validation.value : parameter.value, parameter.min, parameter.max, true)
            : validation.ok
              ? validation.value
              : parameter.value;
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
                            const next = parameterSpinbuttonDraftForKey(event.key, {
                                draft,
                                currentText,
                                value: parameter.value,
                                min: parameter.min,
                                max: parameter.max,
                                step: parameter.step,
                                floatLiteral,
                                integerTarget,
                                enforceStep
                            });
                            if (next === undefined) {
                                return;
                            }
                            event.preventDefault();
                            if (event.key === 'Escape') {
                                event.stopPropagation();
                            }
                            setValue(next);
                        }}
                    />
                    <span className="nuke-notebook-workbench-parameter-unit">{parameter.unit}</span>
                </div>
                <input
                    type="range"
                    className="nuke-notebook-workbench-parameter-slider"
                    aria-label={`${parameter.label} slider (${parameter.unit})`}
                    min={sliderBounds.min}
                    max={sliderBounds.max}
                    step={sliderBounds.step}
                    value={sliderValue}
                    onChange={(event) => {
                        if (logScale) {
                            setValue(
                                parameterDraftFromLogSlider(
                                    Number(event.target.value),
                                    parameter.min,
                                    parameter.max,
                                    parameter.step,
                                    floatLiteral
                                )
                            );
                        } else {
                            setValue(event.target.value);
                        }
                    }}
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
                        {logScale ? 'Log scale · ' : ''}Step {formatParameterDraft(parameter.step)} {parameter.unit}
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
                {renderParameterActions(parameter, key, draft, currentText, canApply, applyReason, changed)}
            </div>
        );
    };

    const renderChoiceParameter = (parameter: Extract<ResolvedDeclaredParameter, { type: 'choice' }>, index: number): React.ReactNode => {
        const key = parameterKey(parameter);
        const inputId = `${baseId}-param-${index}`;
        const previewId = `${baseId}-param-preview-${index}`;
        const currentText = parameter.assignment.literal;
        const currentDraft = parameter.value;
        const draft = drafts[key] ?? currentDraft;
        const changed = draft !== parameter.value;
        const selectedLabel = parameter.options.find((option) => option.value === draft)?.label ?? draft;
        const nextLiteral = `${parameter.assignment.quote}${draft}${parameter.assignment.quote}`;
        const readOnlyReason = model.readOnly ? 'This notebook is read-only.' : undefined;
        const sweepReason = sweepState.running ? 'Stop the sweep before applying changes.' : undefined;
        const applyReason = readOnlyReason ?? sweepReason ?? (!changed ? 'Choose a different option to apply.' : undefined);
        const canApply = !applyReason;
        const unitSuffix = parameter.unit ? ` (${parameter.unit})` : '';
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
                    <select
                        id={inputId}
                        className="nuke-notebook-workbench-parameter-input nuke-notebook-workbench-parameter-select"
                        aria-label={`${parameter.label}${unitSuffix}`}
                        value={draft}
                        onChange={(event) => setDraft(key, event.target.value)}
                    >
                        {parameter.options.map((option) => (
                            <option key={option.value} value={option.value}>
                                {option.label ?? option.value}
                            </option>
                        ))}
                    </select>
                    {parameter.unit && <span className="nuke-notebook-workbench-parameter-unit">{parameter.unit}</span>}
                </div>
                {changed && (
                    <p id={previewId} className="nuke-notebook-workbench-parameter-preview" role="status">
                        {formatParameterLiteralChangePreview(parameter.name, currentText, nextLiteral, parameter.unit)}
                        <span className="nuke-notebook-workbench-parameter-preview-scope">
                            {' '}
                            · Cell {parameter.cellIndex + 1} · {resolved.recipeId} v{resolved.recipeVersion}
                        </span>
                    </p>
                )}
                <p className="nuke-notebook-workbench-parameter-choice-note">
                    Selected: {selectedLabel}
                    {parameter.unit ? ` (${parameter.unit})` : ''}
                </p>
                {renderParameterActions(parameter, key, draft, currentDraft, canApply, applyReason, changed)}
            </div>
        );
    };

    const renderBooleanParameter = (parameter: Extract<ResolvedDeclaredParameter, { type: 'boolean' }>, index: number): React.ReactNode => {
        const key = parameterKey(parameter);
        const inputId = `${baseId}-param-${index}`;
        const previewId = `${baseId}-param-preview-${index}`;
        const currentText = parameter.assignment.literal;
        const currentDraft = parameter.value ? 'true' : 'false';
        const draft = drafts[key] ?? currentDraft;
        const checked = draft === 'true';
        const changed = checked !== parameter.value;
        const nextLiteral = checked ? 'True' : 'False';
        const readOnlyReason = model.readOnly ? 'This notebook is read-only.' : undefined;
        const sweepReason = sweepState.running ? 'Stop the sweep before applying changes.' : undefined;
        const applyReason = readOnlyReason ?? sweepReason ?? (!changed ? 'Toggle the value to apply.' : undefined);
        const canApply = !applyReason;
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
                <div className="nuke-notebook-workbench-parameter-checkbox-row">
                    <input
                        id={inputId}
                        type="checkbox"
                        className="nuke-notebook-workbench-parameter-checkbox"
                        aria-label={parameter.label}
                        checked={checked}
                        onChange={(event) => setDraft(key, event.target.checked ? 'true' : 'false')}
                    />
                    <span className="nuke-notebook-workbench-parameter-checkbox-text">
                        {checked ? (parameter.trueLabel ?? 'True') : (parameter.falseLabel ?? 'False')}
                    </span>
                </div>
                {changed && (
                    <p id={previewId} className="nuke-notebook-workbench-parameter-preview" role="status">
                        {formatParameterLiteralChangePreview(parameter.name, currentText, nextLiteral, parameter.unit)}
                        <span className="nuke-notebook-workbench-parameter-preview-scope">
                            {' '}
                            · Cell {parameter.cellIndex + 1} · {resolved.recipeId} v{resolved.recipeVersion}
                        </span>
                    </p>
                )}
                {renderParameterActions(parameter, key, draft, currentDraft, canApply, applyReason, changed)}
            </div>
        );
    };

    const renderParameter = (parameter: ResolvedDeclaredParameter, index: number): React.ReactNode => {
        if (parameter.type === 'number') {
            return renderNumberParameter(parameter, index);
        }
        if (parameter.type === 'choice') {
            return renderChoiceParameter(parameter, index);
        }
        return renderBooleanParameter(parameter, index);
    };

    const groups = groupDeclaredParameters(resolved.parameters);
    const sweepValidation = sweepParameter
        ? parseSweepValues(sweepState.valuesText, {
              min: sweepParameter.min,
              max: sweepParameter.max,
              step: sweepParameter.step,
              unit: sweepParameter.unit,
              integerTarget: !isFloatParameterLiteral(sweepParameter.assignment.literal),
              enforceStep: isParameterValueOnStep(sweepParameter.value, sweepParameter.min, sweepParameter.step)
          })
        : undefined;
    const sweepSection =
        sweepParameter && sweepExecutionAvailable ? resolveSectionForParameter(model, context, sweepParameter.cellHandle) : undefined;
    const sweepPrerequisiteReason =
        sweepParameter && sweepSection && sweepSection.handles.length > 0
            ? sweepSectionFirstExecutableIssue(sweepParameter, sweepSection)
            : undefined;
    const sweepReason = !sweepParameter
        ? 'No numeric parameters are available.'
        : sweepState.running
          ? 'A sweep is already running.'
          : model.readOnly
            ? 'This notebook is read-only.'
            : sweepExecutionReason
              ? sweepExecutionReason
              : !sweepSection || sweepSection.handles.length === 0
                ? 'Place the parameter under a Markdown heading or run its cell section from the toolbar.'
                : sweepPrerequisiteReason
                  ? sweepPrerequisiteReason
                  : !sweepValidation || !sweepValidation.ok
                    ? (sweepValidation?.reason ?? 'Enter sweep values.')
                    : undefined;
    const canRunSweep = !sweepReason;
    const previousSweep = isPreviousSweepResults({
        resultCount: sweepState.results.length,
        ...(sweepState.resultsContext ? { resultsContext: sweepState.resultsContext } : {}),
        parameterKey: effectiveSweepKey,
        valuesText: sweepState.valuesText
    });
    const resultsParameterName = previousSweep
        ? (sweepState.resultsContext?.parameterName ?? sweepParameter?.name ?? 'parameter')
        : (sweepParameter?.name ?? sweepState.resultsContext?.parameterName ?? 'parameter');
    const sweepValuesId = `${baseId}-sweep-values`;
    const sweepParameterId = `${baseId}-sweep-parameter`;
    const sweepErrorId = `${baseId}-sweep-error`;

    return (
        <section
            className="nuke-notebook-workbench-inspector-section nuke-notebook-workbench-parameter-section"
            aria-label="Declared parameters"
        >
            <h3 className="nuke-notebook-workbench-inspector-label">PARAMETERS</h3>
            <p className="nuke-notebook-workbench-inspector-note">
                Reviewed inputs from recipe metadata. Apply edits only the declared literal; running remains a separate decision.
            </p>
            {groups.map((group, groupIndex) => (
                <div
                    key={group.label ?? `ungrouped-${groupIndex}`}
                    className="nuke-notebook-workbench-parameter-group"
                    role="group"
                    aria-label={group.label ?? 'Parameters'}
                >
                    {group.label && <h4 className="nuke-notebook-workbench-parameter-group-label">{group.label}</h4>}
                    {group.parameters.map((parameter) => renderParameter(parameter, resolved.parameters.indexOf(parameter)))}
                </div>
            ))}
            {resolved.issues.length > 0 && (
                <p className="nuke-notebook-workbench-inspector-stale" role="note">
                    Some declared parameters could not be verified because their cell source or declaration changed; edit the cell source
                    directly.
                </p>
            )}
            {numericParameters.length > 0 && (
                <div className="nuke-notebook-workbench-parameter-sweep" role="group" aria-label="Parameter sweep">
                    <h4 className="nuke-notebook-workbench-parameter-group-label">SWEEP</h4>
                    <div className="nuke-notebook-workbench-parameter-field-row">
                        <label htmlFor={sweepParameterId} className="nuke-notebook-workbench-parameter-label">
                            Parameter
                        </label>
                        <select
                            id={sweepParameterId}
                            className="nuke-notebook-workbench-parameter-input nuke-notebook-workbench-parameter-select"
                            aria-label="Sweep parameter"
                            value={effectiveSweepKey}
                            disabled={sweepState.running}
                            onChange={(event) => sweepController?.setParameterKey(event.target.value)}
                        >
                            {numericParameters.map((parameter) => (
                                <option key={parameterKey(parameter)} value={parameterKey(parameter)}>
                                    {parameter.label}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div className="nuke-notebook-workbench-parameter-field-row">
                        <label htmlFor={sweepValuesId} className="nuke-notebook-workbench-parameter-label">
                            Values
                        </label>
                        <input
                            id={sweepValuesId}
                            type="text"
                            className="nuke-notebook-workbench-parameter-input"
                            aria-label="Sweep values"
                            placeholder="e.g. 10, 20, 30"
                            value={sweepState.valuesText}
                            disabled={sweepState.running}
                            aria-invalid={!!sweepState.valuesText.trim() && !!sweepValidation && !sweepValidation.ok}
                            aria-describedby={
                                sweepValidation && !sweepValidation.ok && sweepState.valuesText.trim() ? sweepErrorId : undefined
                            }
                            onChange={(event) => sweepController?.setValuesText(event.target.value)}
                        />
                    </div>
                    {sweepValidation && !sweepValidation.ok && sweepState.valuesText.trim().length > 0 && (
                        <p id={sweepErrorId} className="nuke-notebook-workbench-parameter-error" role="alert">
                            {sweepValidation.reason}
                        </p>
                    )}
                    {sweepValidation && sweepValidation.ok && sweepParameter && (
                        <p className="nuke-notebook-workbench-parameter-preview" role="status">
                            {formatSweepPlanPreview(sweepParameter.name, sweepValidation.values, sweepParameter.unit)}
                        </p>
                    )}
                    {sweepPrerequisiteReason && !sweepState.running && (
                        <p className="nuke-notebook-workbench-inspector-stale" role="note">
                            {sweepPrerequisiteReason}
                        </p>
                    )}
                    <div className="nuke-notebook-workbench-parameter-actions">
                        <Tooltip content={sweepReason ?? `Run ${sweepParameter?.name ?? 'parameter'} sweep`} position="top">
                            <button
                                type="button"
                                className={`nuke-notebook-workbench-inspector-button nuke-notebook-workbench-parameter-apply${canRunSweep ? '' : ' nuke-notebook-workbench-inspector-disabled'}`}
                                aria-label="Run sweep"
                                aria-disabled={canRunSweep ? undefined : 'true'}
                                onClick={() => {
                                    if (canRunSweep) {
                                        void sweepController?.startSweep(effectiveSweepKey);
                                    }
                                }}
                            >
                                Run sweep
                            </button>
                        </Tooltip>
                        {sweepState.running && (
                            <button
                                type="button"
                                className="nuke-notebook-workbench-inspector-action"
                                aria-label="Stop sweep after current run"
                                onClick={() => sweepController?.stopAfterCurrentRun()}
                            >
                                Stop after current run
                            </button>
                        )}
                    </div>
                    <div className="nuke-notebook-workbench-parameter-checkbox-row">
                        <input
                            id={`${baseId}-sweep-pin`}
                            type="checkbox"
                            className="nuke-notebook-workbench-parameter-checkbox"
                            aria-label="Pin sweep outputs for comparison"
                            checked={sweepState.pinOutputs}
                            disabled={sweepState.running}
                            onChange={(event) => sweepController?.setPinOutputs(event.target.checked)}
                        />
                        <label htmlFor={`${baseId}-sweep-pin`} className="nuke-notebook-workbench-parameter-checkbox-text">
                            Pin outputs for comparison
                        </label>
                    </div>
                    <p className="nuke-notebook-workbench-inspector-note nuke-notebook-workbench-parameter-sweep-help">
                        {SWEEP_PREREQUISITE_COPY} {SWEEP_HELP_COPY}
                    </p>
                    {sweepState.feedback && (
                        <p
                            className={`nuke-notebook-workbench-inspector-feedback${sweepState.feedback.warning ? ' nuke-notebook-workbench-parameter-feedback-warning' : ''}`}
                            role="status"
                            aria-live="polite"
                        >
                            {sweepState.feedback.text}
                        </p>
                    )}
                    {sweepState.results.length > 0 && (
                        <div className="nuke-notebook-workbench-parameter-sweep-history">
                            {previousSweep && <p className="nuke-notebook-workbench-parameter-sweep-results-label">Previous sweep</p>}
                            <ul
                                className="nuke-notebook-workbench-parameter-sweep-results"
                                aria-label={previousSweep ? 'Previous sweep results' : 'Sweep results'}
                            >
                                {sweepState.results.map((result, index) => (
                                    <li key={`${result.literal}:${index}`}>
                                        <code>
                                            {resultsParameterName} = {result.literal}
                                        </code>
                                        :{' '}
                                        {result.status === 'ok' ? (
                                            <>
                                                {result.outputCount} {result.outputCount === 1 ? 'output' : 'outputs'}
                                                {sweepState.pinOutputs ? ` · ${result.pinnedCount} pinned` : ''}
                                            </>
                                        ) : (
                                            <span>{result.status === 'cancelled' ? 'cancelled/interrupted' : result.status}</span>
                                        )}
                                        {result.notice ? ` · ${result.notice}` : ''}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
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
