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
import type { SampleQuantity } from '../../common/openfoam-sampling';
import type {
    FfnRunPatchMeasurementResult,
    FfnSurfaceHistoryRequest,
    FfnSurfaceHistoryResult,
    FfnSurfaceHistoryRow,
    OpenFOAMCaseOperationResult
} from '../../common/openfoam-studio-protocol';
import type { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';

import type { OpenFOAMMeasurementEvidence } from '../capabilities/openfoam-ui-context-service';

const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 7 });

interface Props {
    projectFile: string;
    runId: string;
    region: string;
    timeId: string;
    field: SampleQuantity;
    service: Pick<OpenFOAMFrontendService, 'customCase' | 'measureRunPatch' | 'measureSurfaceHistory'>;
    open(file: string): Promise<void>;
    explain?(measurement: OpenFOAMMeasurementEvidence): void;
}

/** Area, area-weighted mean, and signed outward flow on one named patch. */
export function OpenFOAMRunPatchMeasurement({
    projectFile,
    runId,
    region,
    timeId,
    field,
    service,
    open,
    explain
}: Props): React.ReactElement {
    const [patches, setPatches] = React.useState<OpenFOAMCaseOperationResult>();
    const [patch, setPatch] = React.useState('');
    const [result, setResult] = React.useState<FfnRunPatchMeasurementResult>();
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');

    React.useEffect(() => {
        let active = true;
        setPatches(undefined);
        setPatch('');
        setResult(undefined);
        setError('');
        void service
            .customCase({ operation: 'casePatches', projectFile, runId, region })
            .then((info) => {
                if (active) {
                    setPatches(info);
                    setPatch(info.patches?.find(({ name }) => /outlet/i.test(name))?.name ?? info.patches?.[0]?.name ?? '');
                }
            })
            .catch((failure) => {
                if (active) {
                    setError(failure instanceof Error ? failure.message : String(failure));
                }
            });
        return () => {
            active = false;
        };
    }, [projectFile, region, runId, service]);

    const measure = async () => {
        if (!patch) {
            return;
        }
        setBusy(true);
        setResult(undefined);
        setError('');
        try {
            const measured = await service.measureRunPatch({
                projectFile,
                runId,
                region,
                patch,
                timeId,
                name: field.name
            });
            setResult(measured);
            if (!measured.success) {
                setError(measured.findings.map(({ message }) => message).join(' ') || 'The patch could not be measured.');
            }
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
        } finally {
            setBusy(false);
        }
    };

    const options = (patches?.patches ?? []).map(({ name }) => ({ value: name, label: name }));
    const measurements = result?.success ? result : undefined;
    const mean =
        measurements?.areaWeightedMean !== undefined
            ? number.format(measurements.areaWeightedMean)
            : (measurements?.componentMeans?.map((value) => number.format(value)).join(', ') ?? '—');
    return (
        <NukeSection title="Named patch measurement" icon="pulse" className="openfoam-section">
            <p className="openfoam-hint">
                Measure the selected field on one named patch. Flow is signed outward from the patch along its face normals.
            </p>
            {!patches && !error && <p role="status">Reading case patches…</p>}
            {patches && options.length === 0 && <p className="openfoam-hint">This region has no readable named patches.</p>}
            {options.length > 0 && (
                <NukeFormRow label="Patch">
                    <NukeSelect
                        ariaLabel="Measurement patch"
                        value={patch}
                        options={options}
                        disabled={busy}
                        onChange={(name) => {
                            setPatch(name);
                            setResult(undefined);
                            setError('');
                        }}
                    />
                </NukeFormRow>
            )}
            <div className="openfoam-form-footer">
                <button
                    type="button"
                    className="theia-button secondary"
                    disabled={busy || !patch || !timeId}
                    onClick={() => void measure()}
                >
                    Measure patch
                </button>
            </div>
            {measurements && (
                <div className="openfoam-note-card" role="region" aria-label="Named patch measurement result">
                    <p className="openfoam-hint">
                        {measurements.timeId} {measurements.timeUnit} · {patch}
                    </p>
                    <div className="openfoam-metrics">
                        <div className="openfoam-metric">
                            <span className="openfoam-metric-label">Area</span>
                            <span className="openfoam-metric-value">{number.format(measurements.area ?? 0)} m²</span>
                        </div>
                        <div className="openfoam-metric">
                            <span className="openfoam-metric-label">Area-weighted mean</span>
                            <span className="openfoam-metric-value">
                                {mean}
                                {measurements.unit ? ` ${measurements.unit}` : ''}
                            </span>
                        </div>
                        <div className="openfoam-metric">
                            <span className="openfoam-metric-label">Outward flow</span>
                            <span className="openfoam-metric-value">
                                {measurements.flux === undefined
                                    ? '—'
                                    : `${number.format(measurements.flux)} ${measurements.fluxUnit ?? ''}`}
                            </span>
                        </div>
                    </div>
                    <p className="openfoam-hint">
                        {measurements.fluxMethod === 'solver-face-flux'
                            ? 'Flow uses the solver-written face flux.'
                            : measurements.fluxMethod === 'velocity-estimate'
                              ? 'Flow is estimated from the written cell velocity because a solver face flux was unavailable.'
                              : 'Flow is unavailable for this patch and field.'}{' '}
                        {measurements.signConvention}
                    </p>
                    {explain && (
                        <button
                            type="button"
                            className="theia-button secondary"
                            onClick={() =>
                                explain({
                                    label: patch,
                                    region,
                                    field: field.name,
                                    unit: field.unit,
                                    timeUnit: measurements.timeUnit,
                                    timeId: measurements.timeId,
                                    values: {
                                        area: measurements.area,
                                        mean: measurements.areaWeightedMean,
                                        components: measurements.componentMeans,
                                        flux: measurements.flux,
                                        fluxUnit: measurements.fluxUnit,
                                        method: measurements.fluxMethod,
                                        signConvention: measurements.signConvention
                                    }
                                })
                            }
                        >
                            Explain this measurement
                        </button>
                    )}
                </div>
            )}
            {patch && (
                <OpenFOAMSurfaceHistory
                    key={patch}
                    request={{ projectFile, runId, surface: { kind: 'patch', patch, region, field } }}
                    service={service}
                    open={open}
                    explain={explain}
                />
            )}
            {error && <p role="alert">{error}</p>}
        </NukeSection>
    );
}

const flowMethods = {
    'solver-face-flux': 'Solver face flux',
    'velocity-estimate': 'Velocity estimate',
    'cell-velocity': 'Cell velocity'
};

const formatted = (value: number | undefined) => (value === undefined ? '—' : number.format(value));

export function OpenFOAMSurfaceHistory({
    request,
    service,
    open,
    explain
}: {
    request: FfnSurfaceHistoryRequest;
    service: Pick<OpenFOAMFrontendService, 'measureSurfaceHistory'>;
    open(file: string): Promise<void>;
    explain?(measurement: OpenFOAMMeasurementEvidence): void;
}): React.ReactElement {
    const [result, setResult] = React.useState<FfnSurfaceHistoryResult>();
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const [metric, setMetric] = React.useState('mean');
    const surface = request.surface;
    const type = surface.kind;
    const rows = result?.rows ?? [];
    const measure = async () => {
        setBusy(true);
        setError('');
        setResult(undefined);
        try {
            const history = await service.measureSurfaceHistory(request);
            if (!history.success) {
                setError(history.findings.map(({ message }) => message).join(' ') || 'Could not measure the surface history.');
                return;
            }
            setResult(history);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
        } finally {
            setBusy(false);
        }
    };
    const options = [
        { value: 'mean', label: `Area-weighted mean (${surface.field.unit})` },
        { value: 'area', label: 'Area (m²)' },
        ...(['m³/s', 'kg/s'] as const)
            .filter((unit) => rows.some((row) => row.fluxUnit === unit))
            .map((unit) => ({ value: unit, label: `Signed flow (${unit})` }))
    ];
    const selected = options.find(({ value }) => value === metric) ?? options[0];
    let series: { name: string; value(row: FfnSurfaceHistoryRow): number | undefined }[];
    if (selected.value === 'area') {
        series = [{ name: 'Area', value: (row) => row.area }];
    } else if (selected.value === 'mean') {
        series =
            surface.field.components === 1
                ? [{ name: surface.field.name, value: (row) => row.areaWeightedMean }]
                : ['X', 'Y', 'Z'].map((component, index) => ({
                      name: `${surface.field.name} ${component}`,
                      value: (row) => row.componentMeans?.[index]
                  }));
    } else {
        series = (Object.keys(flowMethods) as Array<keyof typeof flowMethods>).map((method) => ({
            name: flowMethods[method],
            value: (row) => (row.fluxUnit === selected.value && row.fluxMethod === method ? row.flux : undefined)
        }));
    }
    const traces = series
        .map(({ name, value }) => ({
            type: 'scatter' as const,
            mode: 'lines+markers' as const,
            name,
            x: rows.map(({ time }) => time),
            text: rows.map(({ timeId }) => timeId),
            y: rows.map((row) => value(row) ?? null),
            connectgaps: false
        }))
        .filter(({ y }) => y.some((value) => value !== null));

    return (
        <div
            className="openfoam-note-card"
            role="region"
            aria-label={type === 'plane' ? 'Plane measurement history' : 'Patch measurement history'}
        >
            <div className="openfoam-form-footer">
                <button type="button" className="theia-button secondary" disabled={busy} onClick={() => void measure()}>
                    {type === 'plane' ? 'Measure plane history' : 'Measure patch history'}
                </button>
                {result?.csv && (
                    <button type="button" className="theia-button secondary" onClick={() => void open(result.csv!)}>
                        Open history CSV
                    </button>
                )}
                {explain && result && (
                    <button
                        type="button"
                        className="theia-button secondary"
                        onClick={() =>
                            explain({
                                label: surface.kind === 'patch' ? surface.patch : surface.label,
                                region: surface.region,
                                field: surface.field.name,
                                unit: result.unit,
                                timeUnit: result.timeUnit,
                                rows: result.rows,
                                artifact: result.csv
                            })
                        }
                    >
                        Explain this measurement
                    </button>
                )}
            </div>
            {busy && (
                <p role="status" className="openfoam-hint">
                    Measuring written times…
                </p>
            )}
            {error && <p role="alert">{error}</p>}
            {result && (
                <>
                    <p role="status" className="openfoam-hint">
                        {rows.filter((row) => row.status === 'measured').length} of {rows.length} writes measured.
                    </p>
                    <NukeFormRow label="Surface metric">
                        <NukeSelect ariaLabel="Surface metric" value={selected.value} options={options} onChange={setMetric} />
                    </NukeFormRow>
                    {traces.length > 0 && (
                        <PlotlyComponent
                            data={traces}
                            layout={{
                                xaxis: { title: { text: `Time (${result.timeUnit})` } },
                                yaxis: { title: { text: selected.label } },
                                legend: { orientation: 'h' },
                                margin: { t: 15, r: 20, b: 55, l: 72 }
                            }}
                            style={{ width: '100%', height: 260 }}
                        />
                    )}
                    <details>
                        <summary>Surface values by write</summary>
                        <div className="openfoam-table-scroll">
                            <table className="openfoam-table">
                                <thead>
                                    <tr>
                                        <th>Written time</th>
                                        <th>Area (m²)</th>
                                        <th>Mean ({result.unit})</th>
                                        <th>Signed flow</th>
                                        <th>Finding</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((row) => (
                                        <tr key={row.timeId}>
                                            <td>
                                                {row.timeId} {result.timeUnit}
                                            </td>
                                            <td>{formatted(row.area)}</td>
                                            <td>{row.componentMeans?.map(formatted).join(', ') ?? formatted(row.areaWeightedMean)}</td>
                                            <td>
                                                {row.flux === undefined
                                                    ? '—'
                                                    : `${formatted(row.flux)} ${row.fluxUnit} · ${row.fluxMethod ? flowMethods[row.fluxMethod] : ''}`}
                                            </td>
                                            <td>{row.detail || (row.status === 'unavailable' ? 'Unavailable' : '—')}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </details>
                </>
            )}
        </div>
    );
}
