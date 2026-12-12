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
import { MAX_SAMPLES, validOpenFOAMSamples } from '../../common/openfoam-sampling';
import type { OpenFOAMSample } from '../../common/openfoam-sampling';
import type {
    FfnRunFieldRegion,
    FfnRunLineResult,
    FfnRunSampleRequest,
    FfnRunSampleResult,
    SavedFfnRun
} from '../../common/openfoam-studio-protocol';
import type { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';
import {
    availableSampleFields,
    commonPointSamples,
    convertSampleVector,
    focusedSampleDraft,
    sampleDefinition,
    sampleDraft,
    sampleFieldId,
    sampleTimes
} from './openfoam-sampling-model';
import type { OpenFOAMSampleFocusRequest, SampleDraft } from './openfoam-sampling-model';
import { savedRunLabel } from './openfoam-results-model';
import { OpenFOAMSurfaceHistory } from './openfoam-run-measurements';
import type { OpenFOAMMeasurementEvidence } from '../capabilities/openfoam-ui-context-service';

interface Props {
    projectFile: string;
    runId: string;
    /** Display label for the current attempt. */
    runLabel: string;
    explain?(measurement: OpenFOAMMeasurementEvidence): void;
    definitions: readonly OpenFOAMSample[];
    regions: FfnRunFieldRegion[];
    candidates: SavedFfnRun[];
    service: Pick<OpenFOAMFrontendService, 'sampleRun' | 'profileRun' | 'listRunFields' | 'measureSurfaceHistory'>;
    save(definitions: OpenFOAMSample[]): Promise<boolean>;
    open(file: string): Promise<void>;
    openPlane(sample: Extract<OpenFOAMSample, { kind: 'plane' }>, timeId: string): Promise<void>;
    /** A pick from the 3D viewer. The sample is unsaved until the user names and saves it. */
    placement?: OpenFOAMSample;
    placementTimeId?: string;
    /** The pinned project reference, defaulted for point comparison when it is a candidate. */
    referenceId?: string;
    /**
     * Select one saved sample without saving. The surface scrolls the Saved
     * sample control into view and focuses it.
     */
    focusRequest?: OpenFOAMSampleFocusRequest;
    /** Open the draft's field and region in the viewer with placement armed. */
    place(draft: SampleDraft): void;
    /** Leave placement mode without saving the draft. */
    clearPlacement(): void;
}

const axes = ['X', 'Y', 'Z'] as const;
const statusLabels = {
    sampled: 'Sampled',
    'outside-region': 'Outside selected region',
    'unavailable-field': 'Field unavailable',
    'unavailable-write': 'Write unavailable'
};

function PointHistory({
    result,
    reference,
    sample,
    open,
    currentLabel,
    referenceLabel
}: {
    result: FfnRunSampleResult;
    reference?: FfnRunSampleResult;
    sample: OpenFOAMSample;
    open(file: string): Promise<void>;
    currentLabel: string;
    referenceLabel?: string;
}): React.ReactElement {
    const unit = result.timeUnit ?? 's';
    const chartData = [result, reference].flatMap((history, historyIndex) => {
        if (!history) {
            return [];
        }
        const timeScale = history.timeUnit === unit ? 1 : history.timeUnit === 'h' ? 3600 : 1 / 3600;
        return Array.from({ length: sample.field.components }, (_, index) => {
            const component = sample.field.components === 1 ? sample.field.name : sample.field.name + ' ' + axes[index];
            return {
                type: 'scatter' as const,
                mode: 'lines+markers' as const,
                name: reference
                    ? component + (historyIndex ? ` · Reference (${referenceLabel})` : ` · Current (${currentLabel})`)
                    : component,
                x: history.rows.map((row) => row.time * timeScale),
                y: history.rows.map((row) => row.values?.[index] ?? null),
                text: history.rows.map((row) => row.timeId),
                connectgaps: false
            };
        });
    });
    const compared = reference ? commonPointSamples(result, reference) : [];
    const displayValues = (values?: number[]) => values?.map((value) => Number(value.toPrecision(7))).join(', ') ?? '—';
    return (
        <>
            {chartData.some((trace) => trace.y.some((value) => value !== null)) && (
                <PlotlyComponent
                    data={chartData}
                    layout={{
                        xaxis: { title: { text: `Time (${unit})` } },
                        yaxis: { title: { text: `${sample.field.name} (${sample.field.unit})` } },
                        legend: { orientation: 'h' },
                        margin: { t: 15, r: 20, b: 55, l: 72 }
                    }}
                    style={{ width: '100%', height: 260 }}
                />
            )}
            <p role="status" className="openfoam-hint">
                {result.rows.filter((row) => row.status === 'sampled').length} of {result.rows.length} writes sampled.
                {reference && ` ${compared.length} exact written times with values in both attempts.`}
            </p>
            <details>
                <summary>Written time values</summary>
                <table className="openfoam-table">
                    <thead>
                        <tr>
                            <th>Attempt</th>
                            <th>Written time</th>
                            <th>Status</th>
                            <th>
                                {sample.field.name} ({sample.field.unit})
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {[result, reference].flatMap(
                            (history, index) =>
                                history?.rows.map((row) => (
                                    <tr key={index + ':' + row.timeId}>
                                        <td>
                                            {reference
                                                ? index
                                                    ? `Reference · ${referenceLabel}`
                                                    : `Current · ${currentLabel}`
                                                : 'Current'}
                                        </td>
                                        <td>
                                            {row.timeId} {history.timeUnit}
                                        </td>
                                        <td>{statusLabels[row.status]}</td>
                                        <td>{displayValues(row.values)}</td>
                                    </tr>
                                )) ?? []
                        )}
                    </tbody>
                </table>
            </details>
            {compared.length > 0 && (
                <details>
                    <summary>Point differences</summary>
                    <table className="openfoam-table">
                        <thead>
                            <tr>
                                <th>Current write</th>
                                <th>Reference write</th>
                                <th>Current − reference ({sample.field.unit})</th>
                            </tr>
                        </thead>
                        <tbody>
                            {compared.map((row) => (
                                <tr key={row.current}>
                                    <td>
                                        {row.current} {result.timeUnit}
                                    </td>
                                    <td>
                                        {row.reference} {reference?.timeUnit}
                                    </td>
                                    <td>{displayValues(row.differences)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </details>
            )}
            <div className="openfoam-form-footer">
                {[result, reference].map((history, index) =>
                    history?.csv ? (
                        <button key={index} type="button" className="theia-button secondary" onClick={() => void open(history.csv!)}>
                            {reference ? (index ? 'Open reference CSV' : 'Open current CSV') : 'Open point CSV'}
                        </button>
                    ) : null
                )}
            </div>
        </>
    );
}

const lineNumber = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 7 });
const measureNumber = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 7 });

function SectionMeasurements({ result, timeLabel }: { result: FfnRunSampleResult; timeLabel: string }): React.ReactElement | null {
    const measurements = result.measurements;
    if (!measurements) {
        return null;
    }
    const mean =
        measurements.areaWeightedMean !== undefined
            ? measureNumber.format(measurements.areaWeightedMean)
            : (measurements.componentMeans?.map((value) => measureNumber.format(value)).join(', ') ?? '—');
    return (
        <div className="openfoam-note-card" role="region" aria-label="Cut-plane measurements">
            <p className="openfoam-hint">
                {result.cellCount ?? 0} cut cells at {timeLabel} {result.timeUnit}. Area and mean use the actual intersection triangles;
                flow uses the saved plane normal.
            </p>
            <div className="openfoam-metrics">
                <div className="openfoam-metric">
                    <span className="openfoam-metric-label">Area</span>
                    <span className="openfoam-metric-value">{measureNumber.format(measurements.area ?? 0)} m²</span>
                </div>
                <div className="openfoam-metric">
                    <span className="openfoam-metric-label">Area-weighted mean</span>
                    <span className="openfoam-metric-value">
                        {mean}
                        {measurements.unit ? ` ${measurements.unit}` : ''}
                    </span>
                </div>
                <div className="openfoam-metric">
                    <span className="openfoam-metric-label">Volumetric flow</span>
                    <span className="openfoam-metric-value">
                        {measurements.volumetricFlow === undefined ? '—' : `${measureNumber.format(measurements.volumetricFlow)} m³/s`}
                    </span>
                </div>
            </div>
            <p className="openfoam-hint">
                {measurements.flowMethod === 'cell-velocity'
                    ? 'Flow is derived from the cell velocity written at this time.'
                    : 'Flow is unavailable because this region has no compatible cell velocity.'}{' '}
                {measurements.signConvention}
            </p>
        </div>
    );
}

function lineSeconds(value: number, unit: 's' | 'h'): number {
    return unit === 'h' ? value * 3600 : value;
}

function LineProfile({
    result,
    reference,
    sample,
    open,
    currentLabel,
    referenceLabel
}: {
    result: FfnRunLineResult;
    reference?: FfnRunLineResult;
    sample: Extract<OpenFOAMSample, { kind: 'line' }>;
    open(file: string): Promise<void>;
    currentLabel: string;
    referenceLabel?: string;
}): React.ReactElement {
    const chartData = [result, reference].flatMap((line, historyIndex) => {
        if (!line) {
            return [];
        }
        return Array.from({ length: sample.field.components }, (_, index) => {
            const component = sample.field.components === 1 ? sample.field.name : sample.field.name + ' ' + axes[index];
            return {
                type: 'scatter' as const,
                mode: 'lines+markers' as const,
                name: reference
                    ? component + (historyIndex ? ` · Reference (${referenceLabel})` : ` · Current (${currentLabel})`)
                    : component,
                x: line.rows.map((row) => row.distance),
                y: line.rows.map((row) => row.values?.[index] ?? null),
                text: line.rows.map((row) => row.position.map((value) => lineNumber.format(value)).join(', ')),
                connectgaps: false
            };
        });
    });
    const sampled = (line: FfnRunLineResult) => line.rows.filter((row) => row.status === 'sampled').length;
    const displayValues = (values?: number[]) => values?.map((value) => lineNumber.format(value)).join(', ') ?? '—';
    return (
        <>
            {chartData.some((trace) => trace.y.some((value) => value !== null)) && (
                <PlotlyComponent
                    data={chartData}
                    layout={{
                        xaxis: { title: { text: 'Distance along line (m)' } },
                        yaxis: { title: { text: `${sample.field.name} (${sample.field.unit})` } },
                        legend: { orientation: 'h' },
                        margin: { t: 15, r: 20, b: 55, l: 72 }
                    }}
                    style={{ width: '100%', height: 260 }}
                />
            )}
            <p role="status" className="openfoam-hint">
                {sampled(result)} of {result.rows.length} stations sampled at {result.timeId} {result.timeUnit}.
                {reference &&
                    ` Reference: ${sampled(reference)} of ${reference.rows.length} stations at ${reference.timeId} ${reference.timeUnit}.`}
                {!reference && referenceLabel && ' The reference has no exact common written time.'}
            </p>
            <details>
                <summary>Line stations</summary>
                <table className="openfoam-table">
                    <thead>
                        <tr>
                            <th>Attempt</th>
                            <th>Distance (m)</th>
                            <th>Position (m)</th>
                            <th>Status</th>
                            <th>
                                {sample.field.name} ({sample.field.unit})
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {[result, reference].flatMap((line, index) =>
                            line
                                ? line.rows.map((row) => (
                                      <tr key={index + ':' + row.distance}>
                                          <td>{index ? `Reference · ${referenceLabel}` : `Current · ${currentLabel}`}</td>
                                          <td>{lineNumber.format(row.distance)}</td>
                                          <td>{row.position.map((value) => lineNumber.format(value)).join(', ')}</td>
                                          <td>{statusLabels[row.status]}</td>
                                          <td>{displayValues(row.values)}</td>
                                      </tr>
                                  ))
                                : []
                        )}
                    </tbody>
                </table>
            </details>
            <div className="openfoam-form-footer">
                {[result, reference].map((line, index) =>
                    line?.csv ? (
                        <button key={index} type="button" className="theia-button secondary" onClick={() => void open(line.csv!)}>
                            {reference ? (index ? 'Open reference line CSV' : 'Open current line CSV') : 'Open line CSV'}
                        </button>
                    ) : null
                )}
            </div>
        </>
    );
}

export function OpenFOAMRunSampling({
    projectFile,
    runId,
    runLabel,
    explain,
    definitions,
    regions,
    candidates,
    service,
    save,
    open,
    openPlane,
    placement,
    placementTimeId,
    referenceId: pinnedReferenceId,
    focusRequest,
    place,
    clearPlacement
}: Props): React.ReactElement {
    const [draft, setDraft] = React.useState(() => sampleDraft(placement ?? definitions[0]));
    const [timeId, setTimeId] = React.useState(placement ? (placementTimeId ?? '') : '');
    const [referenceId, setReferenceId] = React.useState(() =>
        candidates.some(({ id }) => id === pinnedReferenceId) ? (pinnedReferenceId ?? '') : ''
    );
    const [busy, setBusy] = React.useState(false);
    const [message, setMessage] = React.useState('');
    const [error, setError] = React.useState('');
    const [history, setHistory] = React.useState<FfnRunSampleResult>();
    const [reference, setReference] = React.useState<FfnRunSampleResult>();
    const [section, setSection] = React.useState<FfnRunSampleResult>();
    const [stations, setStations] = React.useState('50');
    const [line, setLine] = React.useState<FfnRunLineResult>();
    const [lineReference, setLineReference] = React.useState<FfnRunLineResult>();
    const [lineReferenceError, setLineReferenceError] = React.useState('');
    const sampleAnchor = React.useRef<HTMLDivElement>(null);
    const appliedFocus = React.useRef<number | undefined>(undefined);
    const region = regions.find(({ id }) => id === draft.region);
    const fields = availableSampleFields(region);
    const times = sampleTimes(region, draft.field);
    const selectedTime = times.find(({ id }) => id === timeId)?.id ?? times[0]?.id ?? '';
    const stored = definitions.find(({ id }) => id === draft.id);
    const sample = sampleDefinition(draft);
    const referenceRun = candidates.find(({ id }) => id === referenceId);

    const clearResult = () => {
        setHistory(undefined);
        setReference(undefined);
        setSection(undefined);
        setLine(undefined);
        setLineReference(undefined);
        setLineReferenceError('');
        setMessage('');
        setError('');
    };
    React.useEffect(() => {
        if (focusRequest === undefined || appliedFocus.current === focusRequest.token) {
            return;
        }
        const focused = focusedSampleDraft(definitions, focusRequest);
        if (focused === undefined) {
            return;
        }
        appliedFocus.current = focusRequest.token;
        setDraft(focused);
        setTimeId('');
        clearResult();
        setMessage(`Showing saved sample ${focused.label}.`);
        window.requestAnimationFrame(() => {
            sampleAnchor.current?.scrollIntoView({ block: 'nearest' });
            sampleAnchor.current?.querySelector<HTMLButtonElement>('button')?.focus();
        });
    }, [focusRequest, definitions]);
    React.useEffect(() => {
        if (placement) {
            setDraft((previous) => {
                const updated = sampleDraft(placement);
                if (previous.id === placement.id) {
                    const position = convertSampleVector(placement.position, placement.units, previous.units);
                    return {
                        ...updated,
                        label: previous.label,
                        units: previous.units,
                        position: [String(position[0]), String(position[1]), String(position[2])]
                    };
                }
                return updated;
            });
            setTimeId(placementTimeId ?? '');
            clearResult();
        }
    }, [placement, placementTimeId]);
    React.useEffect(() => {
        setReferenceId((current) => {
            if (current && candidates.some(({ id }) => id === current)) {
                return current;
            }
            return candidates.some(({ id }) => id === pinnedReferenceId) ? (pinnedReferenceId ?? '') : '';
        });
    }, [pinnedReferenceId]);
    const update = (change: Partial<typeof draft>) => {
        setDraft((previous) => ({ ...previous, ...change }));
        clearResult();
    };
    const perform = async (operation: () => Promise<void>) => {
        setBusy(true);
        setMessage('');
        setError('');
        try {
            await operation();
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
        } finally {
            setBusy(false);
        }
    };
    const persist = async (remove = false) => {
        if (!remove && !sample) {
            setError(
                'Use letters, numbers, spaces, or ._- in the name. Choose a region and field, enter finite coordinates, use distinct line endpoints, and use a nonzero normal for a cut plane.'
            );
            return;
        }
        const next = definitions.filter(({ id }) => id !== draft.id);
        if (!remove && sample) {
            if (stored) {
                next.splice(definitions.indexOf(stored), 0, sample);
            } else {
                next.push(sample);
            }
        }
        if (!validOpenFOAMSamples(next)) {
            setError(`Save up to ${MAX_SAMPLES} definitions with distinct names.`);
            return;
        }
        if (!(await save(next))) {
            throw new Error('The project could not be saved.');
        }
        if (remove) {
            setDraft(sampleDraft(next[0]));
            clearResult();
        }
        setMessage(remove ? 'Sample removed.' : 'Sample saved in this project.');
    };
    const read = async (definition: OpenFOAMSample, mode: FfnRunSampleRequest['mode'], attempt = runId) => {
        const result = await service.sampleRun({
            projectFile,
            runId: attempt,
            sample: definition,
            mode,
            timeId: mode === 'history' ? undefined : selectedTime
        });
        if (!result.success) {
            throw new Error(result.findings.map(({ message: detail }) => detail).join(' ') || 'Could not sample this attempt.');
        }
        return result;
    };
    const readLine = async (attempt: string, attemptTime: string, definition: Extract<OpenFOAMSample, { kind: 'line' }>) => {
        const count = Number(stations);
        if (!Number.isInteger(count) || count < 2 || count > 500) {
            throw new Error('Use between 2 and 500 line stations.');
        }
        const result = await service.profileRun({
            projectFile,
            runId: attempt,
            region: definition.region,
            timeId: attemptTime,
            name: definition.field.name,
            components: definition.field.components,
            dimensions: definition.field.dimensions,
            start: convertSampleVector(definition.position, definition.units, 'm'),
            end: convertSampleVector(definition.end, definition.units, 'm'),
            stations: count
        });
        if (!result.success) {
            throw new Error(result.findings.map(({ message: detail }) => detail).join(' ') || 'Could not sample this line.');
        }
        return result;
    };
    const sampleLine = async () => {
        if (!sample || sample.kind !== 'line') {
            return;
        }
        clearResult();
        const current = await readLine(runId, selectedTime, sample);
        setLine(current);
        const comparison = referenceRun;
        if (!comparison) {
            return;
        }
        const inventory = await service.listRunFields({ projectFile, runId: comparison.id });
        if (!inventory.success) {
            setLineReferenceError(
                inventory.findings.map(({ message: detail }) => detail).join(' ') || 'The reference fields are unavailable.'
            );
            return;
        }
        const referenceRegion = inventory.regions.find(({ id }) => id === sample.region);
        const referenceUnit = comparison.templateId === 'generic-pwr' ? 'h' : 's';
        const seconds = lineSeconds(current.time, current.timeUnit);
        const referenceTime = referenceRegion?.times.find(({ value }) => lineSeconds(value, referenceUnit) === seconds);
        if (!referenceTime) {
            setLineReferenceError(
                `The reference has no exact written time matching ${current.timeId} ${current.timeUnit} in region ${sample.region}.`
            );
            return;
        }
        setLineReference(await readLine(comparison.id, referenceTime.id, sample));
    };

    return (
        <NukeSection title="Point probes, lines, and cut planes" icon="location" className="openfoam-section">
            <p className="openfoam-hint">
                Choose the region whose cell values you want to read. Coordinates are relative to the saved mesh. Line profiles sample
                evenly spaced stations between their endpoints at one exact written time.
            </p>
            {placement && (
                <p role="status" className="openfoam-hint">
                    Placement received from Visualizer. Name the sample, check the coordinates, and save it in this project.
                </p>
            )}
            <div className="openfoam-form-grid">
                <div ref={sampleAnchor}>
                    <NukeFormRow label="Saved sample">
                        <NukeSelect
                            ariaLabel="Saved sample"
                            value={stored?.id ?? ''}
                            disabled={busy}
                            options={[{ value: '', label: 'New sample' }, ...definitions.map(({ id, label }) => ({ value: id, label }))]}
                            onChange={(id) => {
                                setDraft(sampleDraft(definitions.find((item) => item.id === id)));
                                clearResult();
                            }}
                        />
                    </NukeFormRow>
                </div>
                <NukeFormRow label="Sample type">
                    <NukeSelect
                        ariaLabel="Sample type"
                        value={draft.kind}
                        disabled={busy}
                        options={[
                            { value: 'point', label: 'Point probe' },
                            { value: 'line', label: 'Line profile' },
                            { value: 'plane', label: 'Cut plane' }
                        ]}
                        onChange={(kind) => update({ kind: kind === 'plane' ? 'plane' : kind === 'line' ? 'line' : 'point' })}
                    />
                </NukeFormRow>
                <NukeFormRow label="Sample name">
                    <input
                        className="theia-input"
                        aria-label="Sample name"
                        value={draft.label}
                        maxLength={80}
                        disabled={busy}
                        onChange={(event) => update({ label: event.target.value })}
                    />
                </NukeFormRow>
                <NukeFormRow label="Sample region">
                    <NukeSelect
                        ariaLabel="Sample region"
                        value={draft.region}
                        disabled={busy}
                        options={[{ value: '', label: 'Choose a region' }, ...regions.map(({ id, label }) => ({ value: id, label }))]}
                        onChange={(value) => update({ region: value, field: undefined })}
                    />
                </NukeFormRow>
                <NukeFormRow label="Sample field">
                    <NukeSelect
                        ariaLabel="Sample field"
                        value={draft.field ? sampleFieldId(draft.field) : ''}
                        disabled={busy || !region}
                        options={[
                            { value: '', label: 'Choose a field' },
                            ...fields.map((field) => ({ value: sampleFieldId(field), label: `${field.label} (${field.unit})` })),
                            ...(draft.field && !fields.some((field) => sampleFieldId(field) === sampleFieldId(draft.field!))
                                ? [{ value: sampleFieldId(draft.field), label: `${draft.field.name} (unavailable)` }]
                                : [])
                        ]}
                        onChange={(value) => update({ field: fields.find((field) => sampleFieldId(field) === value) })}
                    />
                </NukeFormRow>
                <NukeFormRow label="Coordinate units">
                    <NukeSelect
                        ariaLabel="Coordinate units"
                        value={draft.units}
                        disabled={busy}
                        options={['m', 'cm', 'mm'].map((unit) => ({ label: unit, value: unit }))}
                        onChange={(value) => {
                            const units = value === 'cm' || value === 'mm' ? value : 'm';
                            const position = draft.position.map((item) => (item.trim() ? Number(item) : NaN));
                            const change: Partial<typeof draft> =
                                position.every(Number.isFinite) && units !== draft.units
                                    ? {
                                          units,
                                          position: convertSampleVector(position as [number, number, number], draft.units, units).map(
                                              (item) => String(Number(item.toPrecision(12)))
                                          ) as [string, string, string]
                                      }
                                    : { units };
                            update(change);
                        }}
                    />
                </NukeFormRow>
                {(draft.kind === 'plane'
                    ? (['position', 'normal'] as const)
                    : draft.kind === 'line'
                      ? (['position', 'end'] as const)
                      : (['position'] as const)
                ).flatMap((key) =>
                    axes.map((axis, index) => {
                        const label =
                            key === 'normal'
                                ? `Normal ${axis}`
                                : key === 'end'
                                  ? `End ${axis}`
                                  : `${draft.kind === 'plane' ? 'Origin' : draft.kind === 'line' ? 'Start' : 'Point'} ${axis}`;
                        return (
                            <NukeFormRow key={label} label={label}>
                                <input
                                    className="theia-input"
                                    aria-label={label}
                                    type="number"
                                    step="any"
                                    disabled={busy}
                                    value={draft[key][index]}
                                    onChange={(event) => {
                                        const components = [...draft[key]] as (typeof draft)[typeof key];
                                        components[index] = event.target.value;
                                        update({ [key]: components });
                                    }}
                                />
                            </NukeFormRow>
                        );
                    })
                )}
                {draft.kind === 'line' && (
                    <NukeFormRow label="Line stations">
                        <input
                            className="theia-input"
                            aria-label="Line stations"
                            type="number"
                            min={2}
                            max={500}
                            step={1}
                            disabled={busy}
                            value={stations}
                            onChange={(event) => {
                                setStations(event.target.value);
                                clearResult();
                            }}
                        />
                    </NukeFormRow>
                )}
                {draft.kind === 'plane' && (
                    <NukeFormRow label="Normal preset">
                        <div className="openfoam-action-row">
                            {axes.map((axis, index) => (
                                <button
                                    key={axis}
                                    type="button"
                                    className="theia-button secondary"
                                    aria-label={`Face cut plane along ${axis}`}
                                    disabled={busy}
                                    onClick={() =>
                                        update({
                                            normal: axes.map((_, componentIndex) => (componentIndex === index ? '1' : '0')) as [
                                                string,
                                                string,
                                                string
                                            ]
                                        })
                                    }
                                >
                                    {axis}
                                </button>
                            ))}
                        </div>
                    </NukeFormRow>
                )}
                <NukeFormRow label="Preview written time">
                    <NukeSelect
                        ariaLabel="Preview written time"
                        value={selectedTime}
                        disabled={busy || !times.length}
                        options={times.map(({ id }) => ({ value: id, label: id }))}
                        onChange={(value) => {
                            setTimeId(value);
                            setSection(undefined);
                            setLine(undefined);
                            setLineReference(undefined);
                            setLineReferenceError('');
                            setError('');
                            setMessage('');
                        }}
                    />
                </NukeFormRow>
                {draft.kind !== 'plane' && candidates.length > 0 && (
                    <NukeFormRow label={draft.kind === 'line' ? 'Compare line with' : 'Compare point with'}>
                        <NukeSelect
                            ariaLabel={draft.kind === 'line' ? 'Compare line with' : 'Compare point with'}
                            value={referenceId}
                            disabled={busy}
                            options={[
                                { value: '', label: 'Current attempt only' },
                                ...candidates.map((run) => ({
                                    value: run.id,
                                    label: savedRunLabel(run) + (run.id === pinnedReferenceId ? ' · Pinned reference' : '')
                                }))
                            ]}
                            onChange={(value) => {
                                setReferenceId(value);
                                clearResult();
                            }}
                        />
                    </NukeFormRow>
                )}
            </div>
            <div className="openfoam-form-footer">
                <button type="button" className="theia-button secondary" disabled={busy} onClick={() => void perform(() => persist())}>
                    Save sample
                </button>
                {stored && (
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={busy}
                        onClick={() => void perform(() => persist(true))}
                    >
                        Remove sample
                    </button>
                )}
                {draft.kind !== 'line' && (
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={busy || !draft.region || !draft.field}
                        onClick={() => place(draft)}
                    >
                        Pick {draft.kind === 'plane' ? 'plane' : 'point'} on mesh
                    </button>
                )}
                {placement && (
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={busy}
                        onClick={() => {
                            setDraft(sampleDraft(definitions[0]));
                            clearResult();
                            clearPlacement();
                        }}
                    >
                        Discard placement
                    </button>
                )}
                {draft.kind === 'point' && (
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={busy || !sample}
                        onClick={() =>
                            void perform(async () => {
                                if (sample) {
                                    clearResult();
                                    setHistory(await read(sample, 'history'));
                                    const comparison = candidates.find(({ id }) => id === referenceId);
                                    if (comparison) {
                                        setReference(await read(sample, 'history', comparison.id));
                                    }
                                }
                            })
                        }
                    >
                        Sample point history
                    </button>
                )}
                {draft.kind === 'line' && (
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={busy || !sample || !selectedTime}
                        onClick={() => void perform(sampleLine)}
                    >
                        Sample line profile
                    </button>
                )}
                {draft.kind !== 'line' && (
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={busy || !sample || !selectedTime}
                        onClick={() =>
                            void perform(async () => {
                                if (!sample) {
                                    return;
                                }
                                if (sample.kind === 'plane') {
                                    await openPlane(sample, selectedTime);
                                } else {
                                    const result = await read(sample, 'preview');
                                    if (result.artifact) {
                                        await open(result.artifact);
                                    }
                                    setMessage(statusLabels[result.rows[0]?.status ?? 'unavailable-write']);
                                }
                            })
                        }
                    >
                        {draft.kind === 'plane' ? 'Open plane in Visualizer' : 'Preview point in Visualizer'}
                    </button>
                )}
                {draft.kind === 'plane' && (
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={busy || !sample || !selectedTime}
                        onClick={() =>
                            void perform(async () => {
                                if (sample) {
                                    setSection(await read(sample, 'section'));
                                }
                            })
                        }
                    >
                        Export plane CSV
                    </button>
                )}
            </div>
            {busy && (
                <p role="status" className="openfoam-hint">
                    Working with the selected attempt…
                </p>
            )}
            {message && (
                <p role="status" className="openfoam-hint">
                    {message}
                </p>
            )}
            {error && <p role="alert">{error}</p>}
            {history && sample && (
                <PointHistory
                    result={history}
                    reference={reference}
                    sample={sample}
                    open={open}
                    currentLabel={runLabel}
                    referenceLabel={referenceRun === undefined ? undefined : savedRunLabel(referenceRun)}
                />
            )}
            {line && sample?.kind === 'line' && (
                <LineProfile
                    result={line}
                    reference={lineReference}
                    sample={sample}
                    open={open}
                    currentLabel={runLabel}
                    referenceLabel={referenceRun === undefined ? undefined : savedRunLabel(referenceRun)}
                />
            )}
            {lineReferenceError && <p className="openfoam-hint">{lineReferenceError}</p>}
            {section && <SectionMeasurements result={section} timeLabel={selectedTime} />}
            {section?.findings.map(({ code, severity, message: detail }) => (
                <p key={code} className="openfoam-hint" role={severity === 'error' ? 'alert' : 'status'}>
                    {detail}
                </p>
            ))}
            {section?.csv && (
                <p className="openfoam-hint">
                    {section.cellCount} cut cells at {selectedTime} {section.timeUnit}.{' '}
                    <button type="button" className="theia-button secondary" onClick={() => void open(section.csv!)}>
                        Open plane CSV
                    </button>
                </p>
            )}
            {explain && sample && (section?.success || line?.success || history?.success) && (
                <button
                    type="button"
                    className="theia-button secondary"
                    onClick={() =>
                        explain({
                            label: sample.label,
                            region: sample.region,
                            field: sample.field.name,
                            unit: sample.field.unit,
                            timeUnit: section?.timeUnit ?? line?.timeUnit ?? history?.timeUnit ?? 's',
                            timeId: line?.timeId ?? (section ? selectedTime : undefined),
                            rows: line?.rows ?? history?.rows,
                            values: section?.measurements,
                            artifact: section?.csv ?? line?.csv ?? history?.csv
                        })
                    }
                >
                    Explain this measurement
                </button>
            )}
            {sample?.kind === 'plane' && (
                <OpenFOAMSurfaceHistory
                    key={JSON.stringify(sample)}
                    request={{ projectFile, runId, surface: sample }}
                    service={service}
                    open={open}
                    explain={explain}
                />
            )}
        </NukeSection>
    );
}
