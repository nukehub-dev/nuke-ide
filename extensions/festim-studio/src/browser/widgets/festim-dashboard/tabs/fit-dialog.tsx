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

/**
 * Results **Fit…** dialog: pick a target export and measured CSV, choose
 * parameters and bounds, run a bounded Nelder-Mead fit, inspect the
 * measured/initial/best curves and objective history, and apply the best
 * values to a new unsaved case copy.
 *
 * The fit writes only run-level artifacts (`fits/<timestamp>/`); the active
 * project state is never mutated by the fit itself. Applying is an explicit
 * second step that deep-copies the case.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { MessageService } from '@theia/core/lib/common/message-service';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { URI } from '@theia/core/lib/common/uri';
import { NukeDialog, NukeFormRow, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState } from '../../../../common/festim-state-schema';
import type { FitCaseProgress, FitCaseResult, FitCaseMode, FitObjective, FitParameterRequest } from '../../../../common/festim-protocol';
import type { FestimFrontendService } from '../../../festim-frontend-service';
import { listFestimFitParameters, buildFestimFitCopy, type FestimFitParameterOption } from './fit-parameters';
import { FitResultPanel, formatFitValue } from './fit-result-panel';
import './fit-dialog.css';

export interface FitDialogProps {
    /** Active project state (never mutated; apply uses a deep copy). */
    state: FestimState;
    /** Saved project directory; the fit writes `fits/<timestamp>/` below it. */
    projectDirectory?: string;
    /** Run artifacts from the current Results session. */
    artifacts: readonly string[];
    /** Interpreter selected in Nuke Core (resolved again in the backend when omitted). */
    pythonCommand?: string;
    frontendService: FestimFrontendService;
    fileService: FileService;
    messageService: MessageService;
    /** Native picker for a measured CSV; returns an absolute path. */
    onBrowseMeasuredCsv?: () => Promise<string | undefined>;
    /** Adopt a best-fit copy as a new unsaved project. */
    onApply: (state: FestimState) => void;
    /** Keep the latest result in the Results session after the dialog closes. */
    onResult?: (result: FitCaseResult) => void;
    onClose: () => void;
}

/** One target export/artifact option. */
interface FitTargetOption {
    value: string;
    label: string;
}

/** Editable bounds/selection for one parameter row. */
interface FitParameterDraft {
    fit: boolean;
    initial: string;
    min: string;
    max: string;
}

/** Build default editable rows from the allow-list. */
function initialDrafts(options: readonly FestimFitParameterOption[]): Record<string, FitParameterDraft> {
    return Object.fromEntries(
        options.map((option) => [
            option.path,
            {
                fit: false,
                initial: String(option.current),
                min: String(option.min),
                max: String(option.max)
            }
        ])
    );
}

/** Parse a numeric input, returning undefined for blanks or invalid text. */
function parseNumber(text: string): number | undefined {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
        return undefined;
    }
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : undefined;
}

/** The Fit… dialog. */
export function FitDialog(props: FitDialogProps): React.ReactElement {
    const options = React.useMemo(() => listFestimFitParameters(props.state), [props.state]);
    const [drafts, setDrafts] = React.useState<Record<string, FitParameterDraft>>(() => initialDrafts(options));
    const targets = React.useMemo<FitTargetOption[]>(() => {
        const artifacts = new Set(props.artifacts.map((file) => file.split(/[\\/]/).filter(Boolean).pop() ?? file));
        const seen = new Set<string>();
        const entries: FitTargetOption[] = [];
        for (const entry of props.state.exports) {
            const filename = entry.filename;
            if (entry.kind === 'Profile1D') {
                // A profile CSV's first column is position, not time/temperature.
                if (filename !== undefined) {
                    seen.add(filename);
                }
                continue;
            }
            if (filename === undefined || !/\.csv$/i.test(filename) || !artifacts.has(filename) || seen.has(filename)) {
                continue;
            }
            seen.add(filename);
            const kind = entry.kind;
            const name = entry.name !== undefined && entry.name.length > 0 ? entry.name : filename;
            entries.push({ value: filename, label: `${kind} · ${name} (${filename})` });
        }
        // Custom/derived CSVs that are not authored exports remain selectable
        // so a derived-series download or another run CSV can be fitted.
        for (const filename of [...artifacts].sort()) {
            if (!/\.csv$/i.test(filename) || seen.has(filename)) {
                continue;
            }
            seen.add(filename);
            entries.push({ value: filename, label: `Run artifact · ${filename}` });
        }
        return entries;
    }, [props.artifacts, props.state.exports]);
    const [targetFilename, setTargetFilename] = React.useState<string>(targets[0]?.value ?? '');
    const [measuredPath, setMeasuredPath] = React.useState('');
    const [measuredCsv, setMeasuredCsv] = React.useState('');
    const [readError, setReadError] = React.useState<string | undefined>(undefined);
    const [mode, setMode] = React.useState<FitCaseMode>('time');
    const [objectiveName, setObjectiveName] = React.useState<FitObjective>('rmse');
    const [maxEvaluations, setMaxEvaluations] = React.useState('40');
    const [fatol, setFatol] = React.useState('');
    const [xatol, setXatol] = React.useState('0.001');
    const [windowMin, setWindowMin] = React.useState('');
    const [windowMax, setWindowMax] = React.useState('');
    const [isRunning, setIsRunning] = React.useState(false);
    const [progress, setProgress] = React.useState<FitCaseProgress | undefined>(undefined);
    const [result, setResult] = React.useState<FitCaseResult | undefined>(undefined);
    const [error, setError] = React.useState<string | undefined>(undefined);
    const [cancelRequested, setCancelRequested] = React.useState(false);
    const jobIdRef = React.useRef<string | undefined>(undefined);
    const pollRef = React.useRef<number | undefined>(undefined);

    React.useEffect(() => {
        if (targetFilename.length === 0 && targets.length > 0) {
            setTargetFilename(targets[0].value);
        }
    }, [targetFilename, targets]);

    React.useEffect(
        () => () => {
            if (pollRef.current !== undefined) {
                window.clearInterval(pollRef.current);
            }
        },
        []
    );

    const updateDraft = (path: string, patch: Partial<FitParameterDraft>): void => {
        setDrafts((previous) => ({ ...previous, [path]: { ...previous[path], ...patch } }));
    };

    const readMeasuredFile = async (path: string): Promise<void> => {
        setReadError(undefined);
        try {
            const content = await props.fileService.readFile(new URI(path));
            setMeasuredCsv(content.value.toString());
            setMeasuredPath(path);
        } catch (readFailure) {
            const message = readFailure instanceof Error ? readFailure.message : String(readFailure);
            setReadError(`Could not read ${path}: ${message}`);
        }
    };

    const browseMeasured = async (): Promise<void> => {
        if (props.onBrowseMeasuredCsv === undefined) {
            return;
        }
        const path = await props.onBrowseMeasuredCsv();
        if (path !== undefined) {
            await readMeasuredFile(path);
        }
    };

    const collectParameterRequests = (): FitParameterRequest[] | undefined => {
        const requests: FitParameterRequest[] = [];
        for (const option of options) {
            const draft = drafts[option.path];
            if (draft === undefined || !draft.fit) {
                continue;
            }
            const initial = parseNumber(draft.initial);
            const min = parseNumber(draft.min);
            const max = parseNumber(draft.max);
            if (initial === undefined || min === undefined || max === undefined) {
                setError(`${option.path} needs finite initial/min/max values.`);
                return undefined;
            }
            if (min > initial || initial > max || min >= max) {
                setError(`${option.path} needs min < max and min ≤ initial ≤ max.`);
                return undefined;
            }
            requests.push({ path: option.path, initial, min, max, fit: true });
        }
        if (requests.length === 0) {
            setError('Select at least one parameter to fit.');
            return undefined;
        }
        return requests;
    };

    const runFit = async (): Promise<void> => {
        setError(undefined);
        setResult(undefined);
        if (props.projectDirectory === undefined) {
            setError('Save the project before fitting; the fit writes artifacts beside the project file.');
            return;
        }
        if (targetFilename.length === 0) {
            setError('Select a target export CSV written by the current run.');
            return;
        }
        if (measuredCsv.trim().length === 0) {
            setError('Choose or paste a measured CSV before running the fit.');
            return;
        }
        const parameters = collectParameterRequests();
        if (parameters === undefined) {
            return;
        }
        const evaluationBudget = parseNumber(maxEvaluations);
        if (evaluationBudget === undefined || evaluationBudget < 2 || evaluationBudget > 500) {
            setError('Maximum evaluations must be between 2 and 500.');
            return;
        }
        const windowMinValue = parseNumber(windowMin);
        const windowMaxValue = parseNumber(windowMax);
        if ((windowMinValue === undefined) !== (windowMaxValue === undefined)) {
            setError('Enter both fit-window bounds or leave both empty.');
            return;
        }
        if (
            windowMinValue !== undefined &&
            windowMaxValue !== undefined &&
            (!(windowMinValue < windowMaxValue) || !Number.isFinite(windowMinValue) || !Number.isFinite(windowMaxValue))
        ) {
            setError('The fit window must satisfy min < max.');
            return;
        }
        const fatolValue = parseNumber(fatol);
        const xatolValue = parseNumber(xatol);
        if (fatol.trim().length > 0 && (fatolValue === undefined || fatolValue <= 0)) {
            setError('fatol must be a positive number or left empty for the automatic default.');
            return;
        }
        if (xatolValue === undefined || xatolValue <= 0) {
            setError('xatol must be a positive number.');
            return;
        }
        const jobId = `festim-fit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        jobIdRef.current = jobId;
        setProgress(undefined);
        setCancelRequested(false);
        setIsRunning(true);
        pollRef.current = window.setInterval(() => {
            void props.frontendService
                .fitCaseProgress({ jobId })
                .then((next) => {
                    if (next.status !== 'unknown') {
                        setProgress(next);
                    }
                })
                .catch(() => undefined);
        }, 700);
        try {
            const next = await props.frontendService.fitCase({
                state: props.state,
                outputDirectory: props.projectDirectory,
                targetFilename,
                measuredCsv,
                mode,
                objective: objectiveName,
                parameters,
                ...(windowMinValue !== undefined && windowMaxValue !== undefined
                    ? { window: { min: windowMinValue, max: windowMaxValue } }
                    : {}),
                maxEvaluations: Math.trunc(evaluationBudget),
                ...(fatolValue !== undefined ? { fatol: fatolValue } : {}),
                xatol: xatolValue,
                ...(props.pythonCommand !== undefined ? { pythonCommand: props.pythonCommand } : {}),
                jobId
            });
            setResult(next);
            props.onResult?.(next);
            setProgress(undefined);
            if (next.status === 'cancelled') {
                props.messageService.info('Fit cancelled; the partial history is kept.', { timeout: 4000 });
            } else if (!next.success) {
                setError(next.error ?? 'The fit did not complete.');
            }
        } catch (failure) {
            const message = failure instanceof Error ? failure.message : String(failure);
            setError(message);
            props.messageService.error(`Fit failed: ${message}`);
        } finally {
            if (pollRef.current !== undefined) {
                window.clearInterval(pollRef.current);
                pollRef.current = undefined;
            }
            setIsRunning(false);
            jobIdRef.current = undefined;
        }
    };

    const cancelFit = async (): Promise<void> => {
        const jobId = jobIdRef.current;
        if (jobId === undefined) {
            return;
        }
        setCancelRequested(true);
        try {
            await props.frontendService.cancelJob({ jobId });
        } catch (failure) {
            const message = failure instanceof Error ? failure.message : String(failure);
            props.messageService.warn(`Could not cancel the fit: ${message}`);
        }
    };

    const applyToCopy = (values: Record<string, number>): void => {
        try {
            const copy = buildFestimFitCopy(props.state, values);
            props.onApply(copy);
            props.onClose();
        } catch (failure) {
            const message = failure instanceof Error ? failure.message : String(failure);
            props.messageService.error(`Could not build the fit copy: ${message}`);
        }
    };

    const fitModeOptions = [
        { value: 'time', label: 'Time — compare value vs t' },
        { value: 'temperature', label: 'Temperature — compare flux vs T(t)' }
    ];
    const objectiveOptions = [
        { value: 'rmse', label: 'RMSE' },
        { value: 'mae', label: 'MAE' }
    ];
    const targetOptions = targets.length > 0 ? targets : [{ value: '', label: 'Run the case to write a CSV export first' }];
    const progressPercent =
        progress !== undefined && progress.maxEvaluations > 0
            ? Math.min(100, Math.round((progress.evaluation / progress.maxEvaluations) * 100))
            : undefined;

    return (
        <NukeDialog
            title="Fit TDS parameters"
            onClose={isRunning ? undefined : props.onClose}
            maxWidth={980}
            className="festim-fit-dialog"
            footer={
                <>
                    {isRunning ? (
                        <button
                            type="button"
                            className="theia-button secondary"
                            onClick={() => void cancelFit()}
                            disabled={cancelRequested}
                        >
                            <i className="codicon codicon-stop" aria-hidden="true" />
                            {cancelRequested ? 'Cancelling…' : 'Cancel fit'}
                        </button>
                    ) : (
                        <button type="button" className="theia-button secondary" onClick={props.onClose}>
                            Close
                        </button>
                    )}
                    <Tooltip content="Fit the selected parameters to the measured CSV with a bounded Nelder-Mead run." position="top">
                        <button
                            type="button"
                            className="theia-button festim-fit-run"
                            onClick={() => void runFit()}
                            disabled={isRunning || targets.length === 0 || measuredCsv.trim().length === 0}
                        >
                            <i className="codicon codicon-run" aria-hidden="true" />
                            {isRunning ? 'Fitting…' : 'Run fit'}
                        </button>
                    </Tooltip>
                </>
            }
        >
            <div className="festim-fit-intro festim-info-banner">
                <i className="codicon codicon-info" aria-hidden="true" />
                <div>
                    <strong>Fit a numeric subset of the active case</strong>
                    <p>
                        Each evaluation runs the generated model serially in a temporary directory. Fitting is a starting point, not a
                        unique material measurement: several parameters can trade off, and the optimizer can stop in a local minimum.
                    </p>
                </div>
            </div>

            <section className="festim-fit-section" aria-labelledby="festim-fit-target-heading">
                <h3 id="festim-fit-target-heading">1. Target and measurement</h3>
                <NukeFormRow label="Target export CSV">
                    <NukeSelect
                        value={targetFilename}
                        onChange={setTargetFilename}
                        options={targetOptions}
                        ariaLabel="Target export CSV"
                        disabled={isRunning || targets.length === 0}
                    />
                </NukeFormRow>
                <NukeFormRow label="Measured CSV">
                    <div className="festim-fit-file-row">
                        <input
                            type="text"
                            className="theia-input festim-fit-measured-path"
                            value={measuredPath}
                            placeholder="/path/to/measured.csv"
                            aria-label="Measured CSV path"
                            onChange={(event) => setMeasuredPath(event.target.value)}
                            disabled={isRunning}
                        />
                        {props.onBrowseMeasuredCsv !== undefined && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() => void browseMeasured()}
                                disabled={isRunning}
                            >
                                Browse…
                            </button>
                        )}
                        <button
                            type="button"
                            className="theia-button secondary"
                            onClick={() => void readMeasuredFile(measuredPath)}
                            disabled={isRunning || measuredPath.trim().length === 0}
                        >
                            Read file
                        </button>
                    </div>
                    <textarea
                        className="theia-input festim-fit-measured-text"
                        value={measuredCsv}
                        placeholder={'t,flux\n0,0\n1,1.2\n...\n\nComma or semicolon; optional third column = weight.'}
                        aria-label="Measured CSV contents"
                        rows={5}
                        onChange={(event) => setMeasuredCsv(event.target.value)}
                        disabled={isRunning}
                    />
                    {readError !== undefined && (
                        <p className="festim-fit-inline-error" role="alert">
                            {readError}
                        </p>
                    )}
                </NukeFormRow>
                <div className="festim-fit-grid-2">
                    <NukeFormRow label="Measurement axis">
                        <NukeSelect
                            value={mode}
                            onChange={(value) => setMode(value === 'temperature' ? 'temperature' : 'time')}
                            options={fitModeOptions}
                            ariaLabel="Measurement axis"
                            disabled={isRunning}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Objective">
                        <NukeSelect
                            value={objectiveName}
                            onChange={(value) => setObjectiveName(value === 'mae' ? 'mae' : 'rmse')}
                            options={objectiveOptions}
                            ariaLabel="Objective"
                            disabled={isRunning}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Window min (optional)" hint={mode === 'temperature' ? 'K' : 's'}>
                        <input
                            type="number"
                            className="theia-input"
                            value={windowMin}
                            onChange={(event) => setWindowMin(event.target.value)}
                            disabled={isRunning}
                            aria-label="Fit window minimum"
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Window max (optional)" hint={mode === 'temperature' ? 'K' : 's'}>
                        <input
                            type="number"
                            className="theia-input"
                            value={windowMax}
                            onChange={(event) => setWindowMax(event.target.value)}
                            disabled={isRunning}
                            aria-label="Fit window maximum"
                        />
                    </NukeFormRow>
                </div>
            </section>

            <section className="festim-fit-section" aria-labelledby="festim-fit-parameters-heading">
                <h3 id="festim-fit-parameters-heading">2. Parameters</h3>
                {options.length === 0 ? (
                    <p className="festim-hint">This case has no numeric allow-listed parameters to fit.</p>
                ) : (
                    <div className="festim-fit-table-scroll">
                        <table className="festim-fit-table festim-fit-parameter-table">
                            <thead>
                                <tr>
                                    <th scope="col">Fit</th>
                                    <th scope="col">Parameter</th>
                                    <th scope="col">Current</th>
                                    <th scope="col">Initial</th>
                                    <th scope="col">Min</th>
                                    <th scope="col">Max</th>
                                </tr>
                            </thead>
                            <tbody>
                                {options.map((option) => {
                                    const draft = drafts[option.path];
                                    return (
                                        <tr key={option.path}>
                                            <td>
                                                <input
                                                    type="checkbox"
                                                    checked={draft?.fit ?? false}
                                                    onChange={(event) => updateDraft(option.path, { fit: event.target.checked })}
                                                    aria-label={`Fit ${option.path}`}
                                                    disabled={isRunning}
                                                />
                                            </td>
                                            <td>
                                                <strong>{option.label}</strong>
                                                <div className="festim-fit-path">
                                                    <code>{option.path}</code>
                                                </div>
                                            </td>
                                            <td>{formatFitValue(option.current)}</td>
                                            <td>
                                                <input
                                                    type="number"
                                                    className="theia-input festim-fit-bound"
                                                    value={draft?.initial ?? ''}
                                                    onChange={(event) => updateDraft(option.path, { initial: event.target.value })}
                                                    aria-label={`Initial value for ${option.path}`}
                                                    disabled={isRunning}
                                                />
                                            </td>
                                            <td>
                                                <input
                                                    type="number"
                                                    className="theia-input festim-fit-bound"
                                                    value={draft?.min ?? ''}
                                                    onChange={(event) => updateDraft(option.path, { min: event.target.value })}
                                                    aria-label={`Minimum for ${option.path}`}
                                                    disabled={isRunning}
                                                />
                                            </td>
                                            <td>
                                                <input
                                                    type="number"
                                                    className="theia-input festim-fit-bound"
                                                    value={draft?.max ?? ''}
                                                    onChange={(event) => updateDraft(option.path, { max: event.target.value })}
                                                    aria-label={`Maximum for ${option.path}`}
                                                    disabled={isRunning}
                                                />
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <section className="festim-fit-section" aria-labelledby="festim-fit-optimizer-heading">
                <h3 id="festim-fit-optimizer-heading">3. Optimizer</h3>
                <div className="festim-fit-grid-2">
                    <NukeFormRow label="Method" hint="Derivative-free; evaluated serially (never MPI).">
                        <input type="text" className="theia-input" value="Nelder-Mead" readOnly aria-label="Optimizer method" />
                    </NukeFormRow>
                    <NukeFormRow label="Max evaluations" hint="2–500; protects runtime.">
                        <input
                            type="number"
                            className="theia-input"
                            value={maxEvaluations}
                            min={2}
                            max={500}
                            onChange={(event) => setMaxEvaluations(event.target.value)}
                            aria-label="Maximum evaluations"
                            disabled={isRunning}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="fatol" hint="Absolute objective tolerance; empty = 1e-6 × initial objective.">
                        <input
                            type="number"
                            className="theia-input"
                            value={fatol}
                            onChange={(event) => setFatol(event.target.value)}
                            aria-label="fatol"
                            disabled={isRunning}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="xatol" hint="Normalized simplex tolerance.">
                        <input
                            type="number"
                            className="theia-input"
                            value={xatol}
                            min={0}
                            onChange={(event) => setXatol(event.target.value)}
                            aria-label="xatol"
                            disabled={isRunning}
                        />
                    </NukeFormRow>
                </div>
            </section>

            {isRunning && (
                <section className="festim-fit-section" aria-labelledby="festim-fit-progress-heading">
                    <h3 id="festim-fit-progress-heading">4. Progress</h3>
                    <div className="progress-bar-container">
                        <div
                            className={`progress-bar${progressPercent === undefined ? ' indeterminate' : ''}`}
                            style={progressPercent === undefined ? undefined : { width: `${progressPercent}%` }}
                            role="progressbar"
                            aria-label="Fit progress"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={progressPercent}
                        ></div>
                    </div>
                    <div className="progress-info" role="status" aria-live="polite">
                        <span>
                            Evaluation {progress?.evaluation ?? 0}
                            {progress !== undefined && progress.maxEvaluations > 0 ? ` / ${progress.maxEvaluations}` : ''}
                        </span>
                        {progress?.bestObjective !== undefined && <span>Best {formatFitValue(progress.bestObjective)}</span>}
                        {progress !== undefined && <span>{progress.elapsedSeconds.toFixed(1)} s</span>}
                    </div>
                    {progress?.latestHistory !== undefined && (
                        <p className="festim-hint">
                            Latest {progress.latestHistory.iteration}: {formatFitValue(progress.latestHistory.objective)}
                        </p>
                    )}
                </section>
            )}

            {error !== undefined && (
                <div className="festim-info-banner festim-fit-inline-error" role="alert">
                    <i className="codicon codicon-error" aria-hidden="true" />
                    <div>
                        <strong>Fit error</strong>
                        <p>{error}</p>
                    </div>
                </div>
            )}

            {result !== undefined && (
                <section className="festim-fit-section" aria-labelledby="festim-fit-result-heading">
                    <h3 id="festim-fit-result-heading">5. Result</h3>
                    <FitResultPanel result={result} onApply={applyToCopy} />
                </section>
            )}
        </NukeDialog>
    );
}
