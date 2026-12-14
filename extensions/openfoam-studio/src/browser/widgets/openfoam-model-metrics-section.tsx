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
import type { FfnFinding, FfnModelMetricId, FfnModelRunMetrics, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';
import { savedRunLabel } from './openfoam-results-model';

const FFTF_METRICS = [
    { id: 'coolantInletTemperature', label: 'Coolant inlet temperature', unit: 'K' },
    { id: 'coolantOutletTemperature', label: 'Coolant outlet temperature', unit: 'K' },
    { id: 'coolantTemperatureRise', label: 'Coolant temperature rise', unit: 'K' },
    { id: 'fullCorePower', label: 'Full-core power input', unit: 'W' },
    { id: 'wedgeTargetPower', label: 'Wedge target power', unit: 'W' },
    { id: 'wedgeFuelPinPower', label: 'Wedge fuel-pin power', unit: 'W' }
] as const;

const OFFBEAT_METRICS = [
    { id: 'peakFuelTemperature', label: 'Peak fuel temperature', unit: 'K' },
    { id: 'peakRodDisplacement', label: 'Peak rod displacement magnitude', unit: 'mm' }
] as const;

const WEDGE_METRICS = FFTF_METRICS.filter(({ id }) => id !== 'wedgeFuelPinPower');

const HTGR_METRICS = [...WEDGE_METRICS, { id: 'peakPebbleFuelTemperature', label: 'Peak pebble fuel temperature', unit: 'K' }] as const;

function metricsForTemplate(templateId: string): {
    title: string;
    hint: string;
    definitions: readonly { id: FfnModelMetricId; label: string; unit: string }[];
} {
    if (templateId === '3d-small-esfr') {
        return {
            title: 'SmallESFR coolant and power',
            hint: 'Coolant temperatures are inlet and outlet face-area averages. Fuel-pin power is reported by the solver for the modeled wedge.',
            definitions: FFTF_METRICS
        };
    }
    if (templateId === 'msr') {
        return {
            title: 'MSFR salt and power',
            hint: 'Salt temperatures are inlet and outlet face-area averages. The liquid-fuel templates carry no fuel-pin power summary.',
            definitions: WEDGE_METRICS
        };
    }
    if (templateId === 'htgr') {
        return {
            title: 'HTGR helium and pebble power',
            hint: 'Helium temperatures are inlet and outlet face-area averages. Peak pebble fuel temperature is the largest saved pebble-average fuel temperature.',
            definitions: HTGR_METRICS
        };
    }
    if (templateId === '2d-fftf') {
        return {
            title: 'FFTF coolant and power',
            hint: 'Coolant temperatures are inlet and outlet face-area averages. Fuel-pin power is reported by the solver for the modeled wedge.',
            definitions: FFTF_METRICS
        };
    }
    return {
        title: 'OFFBEAT rod metrics',
        hint: 'Peak temperature uses fuel cells. Peak displacement is the largest vector magnitude across fuel and cladding cells.',
        definitions: OFFBEAT_METRICS
    };
}

const DISPLAY_VALUE = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 8 });
const DISPLAY_DIFFERENCE = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 5, signDisplay: 'exceptZero' });

type MetricsService = Pick<OpenFOAMFrontendService, 'summarizeRunModel'>;

interface Props {
    projectFile: string;
    run: SavedFfnRun;
    runs: readonly SavedFfnRun[];
    service: MetricsService;
    renderFindings: (findings: FfnFinding[], label: string) => React.ReactNode;
    /** Project reference to preselect when it is a compatible attempt. */
    referenceId?: string;
}

function useRunMetrics(
    service: MetricsService,
    projectFile: string,
    runId: string | undefined,
    revision: number
): FfnModelRunMetrics | undefined {
    const [loaded, setLoaded] = React.useState<{ projectFile: string; runId: string; revision: number; result: FfnModelRunMetrics }>();
    React.useEffect(() => {
        if (runId === undefined) {
            return;
        }
        let current = true;
        void service
            .summarizeRunModel({ projectFile, runId })
            .catch((error): FfnModelRunMetrics => ({
                success: false,
                metrics: {},
                findings: [{ code: 'openfoam.model-metrics-failed', severity: 'error', message: String(error) }]
            }))
            .then((result) => {
                if (current) {
                    setLoaded({ projectFile, runId, revision, result });
                }
            });
        return () => {
            current = false;
        };
    }, [service, projectFile, runId, revision]);
    return loaded?.projectFile === projectFile && loaded.runId === runId && loaded.revision === revision ? loaded.result : undefined;
}

function displayMetric(result: FfnModelRunMetrics | undefined, id: FfnModelMetricId): number | undefined {
    const value = result?.metrics[id];
    return value === undefined ? undefined : id === 'peakRodDisplacement' ? value * 1000 : value;
}

function formatMetric(value: number | undefined, formatter = DISPLAY_VALUE): string {
    return value === undefined ? '—' : formatter.format(value);
}

function timeLabel(time: FfnModelRunMetrics['time']): string {
    return time ? time.id + ' ' + time.unit : '—';
}

export function OpenFOAMModelMetricsSection({
    projectFile,
    run,
    runs,
    service,
    renderFindings,
    referenceId: pinnedReferenceId
}: Props): React.ReactElement {
    const { title, hint, definitions } = metricsForTemplate(run.templateId ?? '');
    const [referenceId, setReferenceId] = React.useState(() =>
        pinnedReferenceId !== undefined && pinnedReferenceId !== run.id ? pinnedReferenceId : ''
    );
    const [revision, setRevision] = React.useState(0);
    const references = runs.filter(
        (entry) => entry.id !== run.id && entry.templateId === run.templateId && entry.status === 'succeeded' && entry.caseDirectory
    );
    const reference = references.find((entry) => entry.id === referenceId);
    const selected = useRunMetrics(service, projectFile, run.id, revision);
    const compared = useRunMetrics(service, projectFile, reference?.id, revision);
    const differentTimes = selected?.time && compared?.time && Number(selected.time.id) !== Number(compared.time.id);
    const loading = selected === undefined || (reference !== undefined && compared === undefined);
    return (
        <NukeSection title={title} icon="graph" className="openfoam-section">
            <p className="openfoam-hint">{hint}</p>
            {reference && (
                <p className="openfoam-hint">
                    Selected · {savedRunLabel(run)} · Reference · {savedRunLabel(reference)}
                </p>
            )}
            {references.length > 0 && (
                <NukeFormRow label="Reference run">
                    <NukeSelect
                        ariaLabel="Reference run"
                        value={reference?.id ?? ''}
                        options={[
                            { value: '', label: 'No reference' },
                            ...references.map((entry) => ({
                                value: entry.id,
                                label: savedRunLabel(entry) + (entry.id === pinnedReferenceId ? ' · Pinned reference' : '')
                            }))
                        ]}
                        onChange={setReferenceId}
                    />
                </NukeFormRow>
            )}
            {loading && (
                <p className="openfoam-hint" role="status">
                    {selected === undefined ? 'Reading model metrics…' : 'Reading reference metrics…'}
                </p>
            )}
            {(selected?.time || compared?.time) && (
                <div className="openfoam-table-scroll" tabIndex={0} aria-label="Model metrics">
                    <table className="openfoam-table">
                        <thead>
                            <tr>
                                <th scope="col">Metric</th>
                                <th scope="col">Selected run · {timeLabel(selected?.time)}</th>
                                {reference && <th scope="col">Reference run · {timeLabel(compared?.time)}</th>}
                                {reference && <th scope="col">Difference</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {definitions.map(({ id, label, unit }) => {
                                const value = displayMetric(selected, id);
                                const baseline = displayMetric(compared, id);
                                const delta = value === undefined || baseline === undefined ? undefined : value - baseline;
                                return (
                                    <tr key={id}>
                                        <th scope="row">
                                            {label} ({unit})
                                        </th>
                                        <td>{formatMetric(value)}</td>
                                        {reference && <td>{formatMetric(baseline)}</td>}
                                        {reference && <td>{formatMetric(delta, DISPLAY_DIFFERENCE)}</td>}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
            {differentTimes && <p className="openfoam-hint">The comparison uses each run’s latest written time. These times differ.</p>}
            {renderFindings(selected?.findings ?? [], 'Selected run metric findings')}
            {renderFindings(compared?.findings ?? [], 'Reference run metric findings')}
            <div className="openfoam-form-footer">
                <button className="theia-button secondary" type="button" disabled={loading} onClick={() => setRevision(revision + 1)}>
                    Refresh metrics
                </button>
            </div>
        </NukeSection>
    );
}
