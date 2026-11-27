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
 * Props-only field probe dialog for the XDMF/VTKHDF/VTX viewer.
 *
 * The host owns the backend call (`getFieldProbe`) and the probe result; this
 * card edits point/line form state, renders the temporal table, and exports
 * the full payload as CSV. Sampling is nearest-node (`base.xdmf-probe`), so
 * the dialog never needs the 3D viewport and stays independent of the
 * decimated playback series. No Theia DI, no store, no global state.
 */

import * as React from 'react';
import { codicon } from '@theia/core/lib/browser/widgets/widget';
import { NukeDialog, NukeSelect, Tooltip, type NukeSelectOption } from 'nuke-essentials/lib/theme/browser/components';
import type { FieldProbePoint, FieldProbeResult } from '../../common/base-visualizer-protocol';
import {
    PROBE_SAMPLE_ROW_CAP,
    defaultProbeEndpoints,
    formatProbePoint,
    formatProbeValue,
    parseProbePoint
} from '../viewer-core/probe-model';
import {
    FIELD_PROBE_DEFAULT_SAMPLES,
    FIELD_PROBE_STEP_COLUMNS,
    clampFieldProbeSamples,
    fieldProbeCsv,
    fieldProbeExportFileName,
    pointsAlongLine
} from './field-probe-model';
import './field-probe-dialog.css';

/** What the dialog asks the host to probe. */
export interface FieldProbeRunRequest {
    readonly points: FieldProbePoint[];
    /** Selected point-data array; omitted probes every point array. */
    readonly arrays?: string[];
}

/** Host contract for the field probe dialog. */
export interface FieldProbeDialogProps {
    /** Field export file name (CSV download naming). */
    readonly fileName: string;
    /** Point-data arrays available in the loaded latest step. */
    readonly arrays: readonly string[];
    /** Dataset bounds for default point/line coordinates. */
    readonly bounds?: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
    readonly running: boolean;
    readonly error?: string;
    readonly result?: FieldProbeResult;
    readonly onRun: (request: FieldProbeRunRequest) => void;
    readonly onClear: () => void;
    readonly onClose: () => void;
}

type FieldProbeMode = 'point' | 'line';

function centerOf(
    bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] } | undefined
): [number, number, number] {
    if (bounds === undefined) {
        return [0, 0, 0];
    }
    return [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2, (bounds.min[2] + bounds.max[2]) / 2];
}

function stepLabel(time: number): string {
    return `t=${formatProbeValue(time)}`;
}

function downloadCsv(fileName: string, text: string): void {
    const blob = new Blob([text], { type: 'text/csv' });
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(anchor.href);
}

export const FieldProbeDialog: React.FC<FieldProbeDialogProps> = ({
    fileName,
    arrays,
    bounds,
    running,
    error,
    result,
    onRun,
    onClear,
    onClose
}) => {
    const [mode, setMode] = React.useState<FieldProbeMode>('point');
    const center = centerOf(bounds);
    const [x, setX] = React.useState(() => String(center[0]));
    const [y, setY] = React.useState(() => String(center[1]));
    const [z, setZ] = React.useState(() => String(center[2]));
    const endpoints = defaultProbeEndpoints(bounds);
    const [start, setStart] = React.useState(() => formatProbePoint(endpoints.start));
    const [end, setEnd] = React.useState(() => formatProbePoint(endpoints.end));
    const [sampleCountText, setSampleCountText] = React.useState(String(FIELD_PROBE_DEFAULT_SAMPLES));
    const [selectedArray, setSelectedArray] = React.useState('');
    const [resultArray, setResultArray] = React.useState<string | undefined>(undefined);
    const [stepIndex, setStepIndex] = React.useState(0);
    const [formError, setFormError] = React.useState<string | undefined>(undefined);

    // A new probe result resets the result controls to its first array/step.
    React.useEffect(() => {
        setResultArray(result?.arrays[0]);
        setStepIndex(0);
    }, [result]);

    const arrayOptions = React.useMemo<NukeSelectOption[]>(
        () => [{ value: '', label: 'All point arrays' }, ...arrays.map((name) => ({ value: name, label: name }))],
        [arrays]
    );

    const activeArray =
        result !== undefined && result.arrays.length > 0
            ? resultArray !== undefined && result.arrays.includes(resultArray)
                ? resultArray
                : result.arrays[0]
            : undefined;
    const steps = result?.steps ?? [];
    const showStepColumns = steps.length <= FIELD_PROBE_STEP_COLUMNS;
    const clampedStepIndex = Math.min(stepIndex, Math.max(steps.length - 1, 0));
    const activeStep = steps[clampedStepIndex];
    const visiblePoints = (result?.points ?? []).slice(0, PROBE_SAMPLE_ROW_CAP);
    const stepOptions = React.useMemo<NukeSelectOption[]>(
        () => steps.map((step, index) => ({ value: String(index), label: `Step ${index + 1} · ${stepLabel(step.time)}` })),
        [steps]
    );

    const selectedArrays = selectedArray === '' ? undefined : [selectedArray];
    const hasArrays = arrays.length > 0;
    const errorText = formError ?? error;

    const runProbe = (): void => {
        if (running || !hasArrays) {
            return;
        }
        if (mode === 'point') {
            const point = parseProbePoint(`${x}, ${y}, ${z}`);
            if (point === undefined) {
                setFormError('Enter finite X, Y, and Z coordinates.');
                return;
            }
            setFormError(undefined);
            onRun({ points: [[point[0], point[1], point[2]]], arrays: selectedArrays });
            return;
        }
        const startPoint = parseProbePoint(start);
        const endPoint = parseProbePoint(end);
        if (startPoint === undefined || endPoint === undefined) {
            setFormError('Enter the start and end points as "x, y, z".');
            return;
        }
        const sampleCount = clampFieldProbeSamples(Number(sampleCountText));
        setSampleCountText(String(sampleCount));
        setFormError(undefined);
        onRun({ points: pointsAlongLine(startPoint, endPoint, sampleCount), arrays: selectedArrays });
    };

    const valueAt = (step: (typeof steps)[number] | undefined, pointIndex: number): number | null | undefined => {
        if (step === undefined || activeArray === undefined) {
            return undefined;
        }
        return step.values[activeArray]?.[pointIndex];
    };

    const footer = (
        <>
            <button
                type="button"
                className="theia-button secondary field-probe-clear"
                onClick={onClear}
                disabled={result === undefined && error === undefined}
            >
                Clear
            </button>
            <button
                type="button"
                className="theia-button secondary field-probe-export"
                onClick={() => result !== undefined && downloadCsv(fieldProbeExportFileName(fileName), fieldProbeCsv(result))}
                disabled={result === undefined}
            >
                Export CSV
            </button>
            <button type="button" className="theia-button secondary field-probe-cancel" onClick={onClose}>
                Cancel
            </button>
            <Tooltip content="Sample the full-resolution field at the chosen points for every exported time" position="top">
                <button type="button" className="theia-button field-probe-run" onClick={runProbe} disabled={running || !hasArrays}>
                    {running ? (
                        <>
                            <span className={`${codicon('loading')} codicon-modifier-spin`} aria-hidden="true" />
                            Probing…
                        </>
                    ) : (
                        'Run probe'
                    )}
                </button>
            </Tooltip>
        </>
    );

    return (
        <NukeDialog
            title={
                <>
                    <span className={codicon('pulse')} aria-hidden="true" /> Field probe
                </>
            }
            onClose={onClose}
            maxWidth={600}
            className="field-probe-dialog"
            bodyClassName="field-probe-body"
            footer={footer}
        >
            <div className="field-probe-mode" role="group" aria-label="Probe mode">
                <button
                    type="button"
                    className={`theia-button secondary field-probe-mode-point${mode === 'point' ? ' active' : ''}`}
                    aria-pressed={mode === 'point'}
                    onClick={() => setMode('point')}
                >
                    Point
                </button>
                <button
                    type="button"
                    className={`theia-button secondary field-probe-mode-line${mode === 'line' ? ' active' : ''}`}
                    aria-pressed={mode === 'line'}
                    onClick={() => setMode('line')}
                >
                    Line
                </button>
            </div>
            <div className="field-probe-field">
                <span className="field-probe-label">Array</span>
                <NukeSelect
                    className="field-probe-array"
                    ariaLabel="Probe array"
                    placeholder={hasArrays ? 'All point arrays' : 'No point arrays'}
                    value={selectedArray}
                    options={arrayOptions}
                    onChange={setSelectedArray}
                    disabled={!hasArrays || running}
                />
            </div>
            {!hasArrays && (
                <div className="field-probe-hint">
                    This field has no point-data arrays; probes sample node data only (cell arrays are not supported).
                </div>
            )}
            {mode === 'point' ? (
                <div className="field-probe-coordinates" role="group" aria-label="Probe point">
                    <label className="field-probe-coordinate">
                        <span className="field-probe-label">X</span>
                        <input
                            type="number"
                            step="any"
                            className="field-probe-x"
                            value={x}
                            onChange={(event) => {
                                setX(event.target.value);
                                setFormError(undefined);
                            }}
                            disabled={running}
                        />
                    </label>
                    <label className="field-probe-coordinate">
                        <span className="field-probe-label">Y</span>
                        <input
                            type="number"
                            step="any"
                            className="field-probe-y"
                            value={y}
                            onChange={(event) => {
                                setY(event.target.value);
                                setFormError(undefined);
                            }}
                            disabled={running}
                        />
                    </label>
                    <label className="field-probe-coordinate">
                        <span className="field-probe-label">Z</span>
                        <input
                            type="number"
                            step="any"
                            className="field-probe-z"
                            value={z}
                            onChange={(event) => {
                                setZ(event.target.value);
                                setFormError(undefined);
                            }}
                            disabled={running}
                        />
                    </label>
                </div>
            ) : (
                <>
                    <div className="field-probe-endpoints">
                        <label className="field-probe-endpoint">
                            <span className="field-probe-label">Start</span>
                            <input
                                type="text"
                                className="field-probe-start"
                                placeholder="x, y, z"
                                value={start}
                                onChange={(event) => {
                                    setStart(event.target.value);
                                    setFormError(undefined);
                                }}
                                disabled={running}
                                spellCheck={false}
                                autoComplete="off"
                            />
                        </label>
                        <label className="field-probe-endpoint">
                            <span className="field-probe-label">End</span>
                            <input
                                type="text"
                                className="field-probe-end"
                                placeholder="x, y, z"
                                value={end}
                                onChange={(event) => {
                                    setEnd(event.target.value);
                                    setFormError(undefined);
                                }}
                                disabled={running}
                                spellCheck={false}
                                autoComplete="off"
                            />
                        </label>
                    </div>
                    <label className="field-probe-samples-field">
                        <span className="field-probe-label">Samples</span>
                        <input
                            type="number"
                            className="field-probe-samples"
                            min={2}
                            max={256}
                            step={1}
                            value={sampleCountText}
                            onChange={(event) => setSampleCountText(event.target.value)}
                            disabled={running}
                        />
                    </label>
                </>
            )}
            <div className="field-probe-hint">
                Each point samples its nearest mesh node in the full-resolution field at every exported time.
            </div>
            {errorText !== undefined && errorText !== '' && (
                <div className="field-probe-error" role="alert">
                    <span className={codicon('warning')} aria-hidden="true" />
                    <span>{errorText}</span>
                </div>
            )}
            {result !== undefined && (
                <div className="field-probe-result">
                    <div className="field-probe-result-header">
                        <span className="field-probe-summary">
                            {result.points.length} {result.points.length === 1 ? 'point' : 'points'} · {steps.length}{' '}
                            {steps.length === 1 ? 'step' : 'steps'}
                        </span>
                        {result.arrays.length > 1 && (
                            <div className="field-probe-array-tabs" role="group" aria-label="Result array">
                                {result.arrays.map((name) => (
                                    <button
                                        key={name}
                                        type="button"
                                        className={`theia-button secondary field-probe-array-tab${name === activeArray ? ' active' : ''}`}
                                        aria-pressed={name === activeArray}
                                        onClick={() => setResultArray(name)}
                                    >
                                        {name}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                    {result.findings.length > 0 && (
                        <ul className="field-probe-findings" role="note">
                            {result.findings.map((finding) => (
                                <li key={finding}>{finding}</li>
                            ))}
                        </ul>
                    )}
                    {!showStepColumns && steps.length > 0 && (
                        <div className="field-probe-step-picker">
                            <span className="field-probe-label">Step</span>
                            <NukeSelect
                                ariaLabel="Probe step"
                                value={String(clampedStepIndex)}
                                options={stepOptions}
                                onChange={(value) => setStepIndex(Number(value))}
                            />
                        </div>
                    )}
                    <div className="field-probe-table-wrap">
                        <table className="field-probe-table">
                            <thead>
                                <tr>
                                    <th>Point</th>
                                    <th>X</th>
                                    <th>Y</th>
                                    <th>Z</th>
                                    {showStepColumns ? (
                                        steps.map((step, index) => <th key={index}>{stepLabel(step.time)}</th>)
                                    ) : (
                                        <th>{activeStep !== undefined ? stepLabel(activeStep.time) : 'Value'}</th>
                                    )}
                                </tr>
                            </thead>
                            <tbody>
                                {visiblePoints.map((point, pointIndex) => (
                                    <tr key={pointIndex}>
                                        <td>{pointIndex + 1}</td>
                                        <td>{formatProbeValue(point[0])}</td>
                                        <td>{formatProbeValue(point[1])}</td>
                                        <td>{formatProbeValue(point[2])}</td>
                                        {showStepColumns ? (
                                            steps.map((step, index) => (
                                                <td key={index}>{formatProbeValue(valueAt(step, pointIndex) ?? undefined)}</td>
                                            ))
                                        ) : (
                                            <td>{formatProbeValue(valueAt(activeStep, pointIndex) ?? undefined)}</td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {result.points.length > visiblePoints.length && (
                        <div className="field-probe-row-note">
                            Showing {visiblePoints.length} of {result.points.length} points — Export CSV downloads the full payload.
                        </div>
                    )}
                </div>
            )}
        </NukeDialog>
    );
};
