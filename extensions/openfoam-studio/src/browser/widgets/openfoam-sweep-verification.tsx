// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
import { NukeFormRow, NukeSection, NukeSelect } from 'nuke-essentials/lib/theme/browser/components';
import { PlotlyComponent } from 'nuke-visualizer/lib/browser/plotly/plotly-component';
import { OpenFOAMMeshConvergencePanel } from './openfoam-mesh-convergence-panel';
import { meshConvergenceReportEvidence, meshConvergenceStudy } from './openfoam-mesh-convergence';
import type { MeshConvergenceStudyResult, MeshConvergenceStudyRow } from './openfoam-mesh-convergence';
import type { OpenFOAMSample } from '../../common/openfoam-sampling';
import {
    MAX_SWEEP_VERIFICATION_MEASUREMENTS,
    OPENFOAM_SWEEP_PARAMETERS,
    type SweepMeasurementResult,
    type SavedFfnSweep,
    type SweepVerification,
    type SweepVerificationMetric,
    type SweepVerificationRow,
    type SweepVerificationResult
} from '../../common/openfoam-sweep';
import { buildEngineeringReport } from './openfoam-engineering-report';
import { OPENFOAM_ENGINEERING_REPORT_VERSION, type OpenFOAMEngineeringReportPayload } from '../../common/openfoam-benchmark';
import type { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';

const quantityLabels = {
    pressureDrop: 'Pressure drop',
    interfaceHeat: 'Interface heat on the fluid side',
    point: 'Saved point probe'
};

type Point = NonNullable<SweepVerificationMetric['point']>;
type InspectWrite = (metric: SweepVerificationMetric, row: SweepVerificationRow) => Promise<void>;

const verdictLabels = {
    reference: 'Reference',
    within: 'Within tolerance',
    outside: 'Outside tolerance',
    missing: 'Missing measurement',
    incompatible: 'Incompatible units or components'
};

export function OpenFOAMSweepVerification({
    projectFile,
    sweep,
    samples,
    service,
    refresh,
    open,
    inspect,
    running,
    onStudy
}: {
    projectFile: string;
    sweep: SavedFfnSweep;
    samples: readonly OpenFOAMSample[];
    service: Pick<OpenFOAMFrontendService, 'verifySweep' | 'writeEngineeringReport'>;
    refresh(): Promise<void>;
    open(path: string): Promise<void>;
    inspect: InspectWrite;
    running: boolean;
    /** Notify the dashboard when the mesh-convergence study changes. */
    onStudy?(study: MeshConvergenceStudyResult | undefined): void;
}): React.ReactElement {
    const saved = sweep.verification;
    const points = samples.filter((sample): sample is Point => sample.kind === 'point');
    const [metrics, setMetrics] = React.useState<SweepVerificationMetric[]>(
        saved
            ? [{ quantity: saved.quantity, point: saved.point, tolerance: saved.tolerance }, ...(saved.additional ?? [])]
            : [{ quantity: 'pressureDrop' }]
    );
    const [timeId, setTimeId] = React.useState(saved?.timeId ?? String(sweep.targetTime ?? ''));
    const [busy, setBusy] = React.useState(false);
    const [result, setResult] = React.useState<SweepVerificationResult>();
    const [savedMessage, setSavedMessage] = React.useState(false);
    const [engineeringReport, setEngineeringReport] = React.useState<{ html: string; json: string }>();
    const [reportError, setReportError] = React.useState<string>();
    const [first, ...additional] = metrics;
    const definition: SweepVerification = { timeId: timeId.trim(), ...first, ...(additional.length ? { additional } : {}) };
    const compareMetric = ({ quantity, point, tolerance }: SweepVerificationMetric) => [
        quantity,
        quantity === 'point' ? point : undefined,
        tolerance
    ];
    const matches =
        !!saved &&
        saved.timeId === definition.timeId &&
        JSON.stringify([saved, ...(saved.additional ?? [])].map(compareMetric)) === JSON.stringify(metrics.map(compareMetric));
    const [meshStudy, setMeshStudy] = React.useState<MeshConvergenceStudyResult>();
    const [meshBusy, setMeshBusy] = React.useState(false);
    const [meshError, setMeshError] = React.useState<string>();
    const disabled = running || busy || meshBusy;
    const clear = () => {
        setResult(undefined);
        setSavedMessage(false);
        setMeshStudy(undefined);
        setMeshError(undefined);
        setEngineeringReport(undefined);
        setReportError(undefined);
        onStudy?.(undefined);
    };
    const change = (next: SweepVerificationMetric[]) => {
        setMetrics(next);
        clear();
    };
    const execute = async (action: 'save' | 'measure' | 'export') => {
        setBusy(true);
        clear();
        try {
            const response = await service.verifySweep({
                projectFile,
                sweepId: sweep.id,
                action,
                ...(action === 'save' ? { definition } : {})
            });
            setResult(response);
            if (response.success && action === 'save') {
                setSavedMessage(true);
                await refresh();
            }
        } catch (error) {
            setResult({ success: false, findings: [{ code: 'openfoam.study-request', severity: 'error', message: String(error) }] });
        } finally {
            setBusy(false);
        }
    };
    const analyzeMesh = async () => {
        setMeshBusy(true);
        clear();
        try {
            const response = await service.verifySweep({ projectFile, sweepId: sweep.id, action: 'measure' });
            if (!response.success || response.rows === undefined) {
                throw new Error(response.findings[0]?.message ?? 'Measure the three variants before analyzing convergence.');
            }
            setResult(response);
            const rows: MeshConvergenceStudyRow[] = response.rows.map((row) => {
                const measured = row.values?.length === 1 ? row.values[0] : undefined;
                return {
                    index: row.index,
                    ...(row.runId === undefined ? {} : { runId: row.runId }),
                    timeId: row.timeId,
                    ...(row.unit === undefined ? {} : { unit: row.unit }),
                    ...(row.detail === undefined ? {} : { detail: row.detail }),
                    measured: measured ?? Number.NaN,
                    sweepValue: sweep.variants.find((variant) => variant.index === row.index)?.value,
                    ...row.meshConvergence,
                    sampling: first.quantity
                };
            });
            const study = meshConvergenceStudy(sweep, rows, {
                timeId: definition.timeId,
                quantity: quantityLabels[first.quantity],
                ...(response.rows[0]?.unit === undefined ? {} : { unit: response.rows[0].unit }),
                sizeDefinition: { kind: 'cell-count', dimensionality: 3, unit: '1', source: 'saved checkMesh cell counts' }
            });
            setMeshStudy(study);
            onStudy?.(study);
        } catch (error) {
            setMeshError(String(error));
            setMeshStudy(undefined);
            onStudy?.(undefined);
        } finally {
            setMeshBusy(false);
        }
    };
    const measurements =
        result?.measurements ??
        (result?.rows ? [{ metric: first, method: '', rows: result.rows, referenceIndex: result.referenceIndex }] : []);
    const exportEngineering = async () => {
        setBusy(true);
        setReportError(undefined);
        try {
            const response = await service.verifySweep({ projectFile, sweepId: sweep.id, action: 'measure' });
            if (!response.success || !response.measurements || !response.definition) {
                throw new Error(response.findings[0]?.message ?? 'No saved verification evidence is available.');
            }
            setResult(response);
            const chosen =
                meshStudy &&
                response.rows &&
                meshStudy.writeId === response.definition.timeId &&
                response.rows.length === meshStudy.runIds.length &&
                response.rows.every((row) => row.runId && meshStudy.runIds.includes(row.runId))
                    ? meshConvergenceReportEvidence(meshStudy)
                    : undefined;
            const gaps: OpenFOAMEngineeringReportPayload['gaps'] = [
                ...(sweep.parameter === 'meshRefinement' && !chosen
                    ? [
                          {
                              id: 'gci',
                              label: 'Mesh convergence',
                              detail: 'Analyze GCI for the current measured variants before exporting it.'
                          }
                      ]
                    : [])
            ];
            const payload: OpenFOAMEngineeringReportPayload = {
                version: OPENFOAM_ENGINEERING_REPORT_VERSION,
                exportedAt: new Date().toISOString(),
                title: `${sweep.baseName} · sweep verification`,
                case: { name: sweep.baseName, kind: 'sweep', solver: sweep.customSolver },
                runtime: {},
                mesh: { checks: [] },
                assessments: [],
                writes: [{ id: response.definition.timeId, value: Number(response.definition.timeId), unit: 's' }],
                methods: response.measurements.map(({ method, metric }, index) => ({
                    id: `measurement-${index + 1}`,
                    label: quantityLabels[metric.quantity],
                    detail: method
                })),
                tables: response.measurements.map(({ metric, rows }) => ({
                    title: quantityLabels[metric.quantity],
                    columns: ['Variant', 'Saved attempt', 'Measured value', 'Unit', 'Difference', 'Outcome'],
                    rows: rows.map((row) => [
                        String(row.index),
                        row.runId ?? 'Unavailable',
                        row.values?.join(', ') ?? 'Unavailable',
                        row.unit ?? '',
                        row.difference?.join(', ') ?? '',
                        (row.verdict && verdictLabels[row.verdict]) ?? row.detail ?? ''
                    ])
                })),
                ...(chosen
                    ? {
                          meshConvergence: chosen,
                          chart: {
                              title: chosen.quantity + ' by grid size',
                              xLabel: 'Characteristic grid size',
                              yLabel: chosen.unit ?? chosen.quantity,
                              series: [{ name: chosen.quantity, points: chosen.levels.map(({ size, value }) => ({ x: size, y: value })) }]
                          }
                      }
                    : {}),
                gaps
            };
            const artifacts = await service.writeEngineeringReport({ projectFile, sweepId: sweep.id, ...buildEngineeringReport(payload) });
            if (!artifacts.success || !artifacts.htmlPath || !artifacts.jsonPath) {
                throw new Error(artifacts.findings[0]?.message ?? 'The sweep report could not be written.');
            }
            setEngineeringReport({ html: artifacts.htmlPath, json: artifacts.jsonPath });
        } catch (error) {
            setReportError(String(error));
        } finally {
            setBusy(false);
        }
    };
    return (
        <>
            <NukeSection title="Verification study" icon="graph" className="openfoam-section">
                <p className="openfoam-hint">
                    Use an exact written time from Results. Each tolerance is the maximum absolute difference from the finest measured
                    variant, in the measurement's units.
                </p>
                <NukeFormRow label="Written time (s)">
                    <input
                        className="theia-input"
                        aria-label="Verification written time"
                        disabled={disabled}
                        value={timeId}
                        onChange={(event) => {
                            setTimeId(event.target.value);
                            clear();
                        }}
                    />
                </NukeFormRow>
                {metrics.map((metric, index) => (
                    <VerificationMetricEditor
                        key={index}
                        metric={metric}
                        index={index}
                        points={points}
                        conjugate={sweep.customSolver === 'chtMultiRegionFoam'}
                        disabled={disabled}
                        update={(next) => change(metrics.map((prior, item) => (item === index ? next : prior)))}
                        remove={metrics.length > 1 ? () => change(metrics.filter((_, item) => item !== index)) : undefined}
                    />
                ))}
                <div className="openfoam-action-row">
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={disabled || metrics.length >= MAX_SWEEP_VERIFICATION_MEASUREMENTS}
                        onClick={() => change([...metrics, { quantity: 'pressureDrop' }])}
                    >
                        Add measurement
                    </button>
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={disabled || !definition.timeId || metrics.some(({ quantity, point }) => quantity === 'point' && !point)}
                        onClick={() => void execute('save')}
                    >
                        Save verification
                    </button>
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={disabled || !matches}
                        onClick={() => void execute('measure')}
                    >
                        Measure variants
                    </button>
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={disabled || !matches}
                        onClick={() => void execute('export')}
                    >
                        Export verification report
                    </button>
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={disabled || !matches}
                        onClick={() => void exportEngineering()}
                    >
                        Export sweep engineering report
                    </button>
                    {engineeringReport && (
                        <>
                            <button type="button" className="theia-button secondary" onClick={() => void open(engineeringReport.html)}>
                                Open sweep HTML
                            </button>
                            <button type="button" className="theia-button secondary" onClick={() => void open(engineeringReport.json)}>
                                Open sweep JSON
                            </button>
                        </>
                    )}
                    {result?.artifact && (
                        <button type="button" className="theia-button secondary" onClick={() => void open(result.artifact!)}>
                            Open report
                        </button>
                    )}
                </div>
                {reportError && (
                    <p role="alert" className="openfoam-error">
                        {reportError}
                    </p>
                )}
                {savedMessage && (
                    <p className="openfoam-hint" role="status">
                        Verification saved with this sweep.
                    </p>
                )}
                {busy && (
                    <p className="openfoam-hint" role="status">
                        Reading verification study…
                    </p>
                )}
                {result?.findings.map(({ code, message }, index) => (
                    <p className="openfoam-hint" role="status" key={code + '-' + index}>
                        {message}
                    </p>
                ))}
                {measurements.map((measurement, index) => (
                    <VerificationMeasurements key={index} result={measurement} sweep={sweep} inspect={inspect} timeId={definition.timeId} />
                ))}
            </NukeSection>
            <OpenFOAMMeshConvergencePanel
                study={meshStudy}
                quantity={quantityLabels[first.quantity]}
                writeId={definition.timeId}
                busy={meshBusy}
                error={meshError}
                disabledReason={
                    running || busy
                        ? 'Wait for the current sweep operation.'
                        : !matches
                          ? 'Save this exact write and measurement before analyzing convergence.'
                          : first.quantity === 'point' && first.point?.field.components !== 1
                            ? 'Choose a scalar point field for mesh convergence.'
                            : sweep.parameter !== 'meshRefinement'
                              ? 'Mesh convergence applies to a spatial mesh-refinement sweep; time-step studies keep absolute-tolerance verification.'
                              : undefined
                }
                onAnalyze={() => void analyzeMesh()}
            />
        </>
    );
}

function VerificationMetricEditor({
    metric,
    index,
    points,
    conjugate,
    disabled,
    update,
    remove
}: {
    metric: SweepVerificationMetric;
    index: number;
    points: Point[];
    conjugate: boolean;
    disabled: boolean;
    update(next: SweepVerificationMetric): void;
    remove?(): void;
}): React.ReactElement {
    const { quantity, point, tolerance } = metric;
    const suffix = index ? ' ' + (index + 1) : '';
    const pointOptions = point && !points.some(({ id }) => id === point.id) ? [point, ...points] : points;
    return (
        <div className="openfoam-form-grid">
            <NukeFormRow label={'Measurement' + suffix}>
                <NukeSelect
                    ariaLabel={'Verification measurement' + suffix}
                    value={quantity}
                    disabled={disabled}
                    options={[
                        { value: 'pressureDrop', label: quantityLabels.pressureDrop },
                        ...(conjugate ? [{ value: 'interfaceHeat', label: quantityLabels.interfaceHeat }] : []),
                        { value: 'point', label: quantityLabels.point, disabled: !pointOptions.length }
                    ]}
                    onChange={(value) => update({ quantity: value as SweepVerificationMetric['quantity'] })}
                />
            </NukeFormRow>
            {quantity === 'point' && (
                <NukeFormRow label={'Point probe' + suffix}>
                    <NukeSelect
                        ariaLabel={'Verification point probe' + suffix}
                        value={point?.id ?? ''}
                        disabled={disabled}
                        options={[
                            { value: '', label: 'Choose a saved point probe' },
                            ...pointOptions.map(({ id, label }) => ({ value: id, label }))
                        ]}
                        onChange={(id) => update({ ...metric, point: pointOptions.find((sample) => sample.id === id) })}
                    />
                </NukeFormRow>
            )}
            <NukeFormRow label={'Absolute tolerance' + suffix}>
                <input
                    className="theia-input"
                    type="number"
                    step="any"
                    min="0"
                    placeholder="Optional"
                    aria-label={'Verification tolerance' + suffix}
                    value={tolerance ?? ''}
                    disabled={disabled}
                    onChange={(event) => update({ ...metric, tolerance: event.target.value ? event.target.valueAsNumber : undefined })}
                />
            </NukeFormRow>
            {remove && (
                <button type="button" className="theia-button secondary" disabled={disabled} onClick={remove}>
                    Remove measurement {index + 1}
                </button>
            )}
        </div>
    );
}

function VerificationMeasurements({
    result,
    sweep,
    inspect,
    timeId
}: {
    result: SweepMeasurementResult;
    sweep: SavedFfnSweep;
    inspect: InspectWrite;
    timeId: string;
}): React.ReactElement {
    const { metric, referenceIndex, rows } = result;
    const { quantity, point, tolerance } = metric;
    const { label, unit } = OPENFOAM_SWEEP_PARAMETERS[sweep.parameter];
    const quantityLabel = point ? point.label : quantityLabels[quantity];
    const ordered = [...rows].sort((a, b) => a.value - b.value);
    const plotUnit = ordered.find(({ values }) => values)?.unit;
    const plotRows = ordered.filter((row) => !row.values || row.unit === plotUnit);
    const components = point?.field.components === 3 ? ['X', 'Y', 'Z'] : [quantityLabel];
    const format = (values?: number[]) => values?.map((value) => Number(value.toPrecision(7)).toString()).join(' / ') ?? '—';
    return (
        <div>
            <h4>{quantityLabel}</h4>
            <p className="openfoam-hint">
                {rows.filter(({ values }) => values).length} of {rows.length} variants measured at {timeId} s.
                {referenceIndex !== undefined && ` Differences use variant ${referenceIndex}, the finest available resolution.`}
                {tolerance !== undefined && ` Tolerance: ${tolerance}${plotUnit ? ' ' + plotUnit : ''}.`}
            </p>
            {plotUnit && (
                <PlotlyComponent
                    data={components.map((name, index) => ({
                        name,
                        type: 'scatter',
                        mode: 'lines+markers',
                        x: plotRows.map((row) => row.value),
                        y: plotRows.map((row) => row.values?.[index] ?? null),
                        connectgaps: false
                    }))}
                    layout={{
                        xaxis: { title: { text: label + (unit ? ` (${unit})` : '') } },
                        yaxis: { title: { text: `${quantityLabel} (${plotUnit})` } },
                        margin: { t: 12, b: 54, l: 65, r: 18 }
                    }}
                    style={{ width: '100%', height: 248 }}
                />
            )}
            <div className="openfoam-table-scroll">
                <table className="openfoam-table">
                    <caption>{quantityLabel} by variant</caption>
                    <thead>
                        <tr>
                            <th>Variant</th>
                            <th>{label}</th>
                            <th>Written time</th>
                            <th>Value</th>
                            <th>Difference</th>
                            <th>Result</th>
                            <th>Finding</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row.index}>
                                <th scope="row">Variant {row.index}</th>
                                <td>{row.value}</td>
                                <td>{row.timeId} s</td>
                                <td>
                                    {format(row.values)} {row.unit}
                                </td>
                                <td>{format(row.difference)}</td>
                                <td>{row.verdict ? verdictLabels[row.verdict] : '—'}</td>
                                <td>
                                    {row.detail ?? '—'}
                                    {row.runId && row.verdict !== 'missing' && (
                                        <button type="button" className="theia-button secondary" onClick={() => void inspect(metric, row)}>
                                            Inspect variant {row.index} in Visualizer
                                        </button>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
