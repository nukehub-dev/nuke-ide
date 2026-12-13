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
import type { OpenFOAMCaseOperationResult } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';

const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 });

interface Props {
    projectFile: string;
    runId: string;
    region: string;
    service: Pick<OpenFOAMFrontendService, 'customCase'>;
    open(file: string): void;
}

function Trace({ name, samples }: { name: string; samples: { time: number; value: number }[] }): React.ReactElement {
    const first = samples[0];
    const last = samples[samples.length - 1];
    const minimum = Math.min(...samples.map((row) => row.value));
    const maximum = Math.max(...samples.map((row) => row.value));
    const point = ({ time, value }: { time: number; value: number }): [number, number] => [
        20 + (last.time === first.time ? 0.5 : (time - first.time) / (last.time - first.time)) * 440,
        20 + (maximum === minimum ? 0.5 : (maximum - value) / (maximum - minimum)) * 90
    ];
    const [lastX, lastY] = point(last);
    return (
        <figure className="openfoam-patch-trace">
            <figcaption>
                {name} · {number.format(last.value)} at {number.format(last.time)} s
            </figcaption>
            <svg role="img" aria-label={name + ' over time'} viewBox="0 0 480 135">
                <path d="M20 12 V115 H460" fill="none" stroke="currentColor" opacity={0.4} />
                <polyline
                    points={samples.map((sample) => point(sample).join(',')).join(' ')}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                />
                <circle cx={lastX} cy={lastY} r={3} fill="currentColor" />
                <text x={20} y={130} fill="currentColor">
                    {number.format(first.time)} s
                </text>
                <text x={460} y={130} textAnchor="end" fill="currentColor">
                    {number.format(last.time)} s
                </text>
            </svg>
        </figure>
    );
}

export function OpenFOAMPatchHistory({ projectFile, runId, region, service, open }: Props): React.ReactElement {
    const [patches, setPatches] = React.useState<OpenFOAMCaseOperationResult>();
    const [result, setResult] = React.useState<OpenFOAMCaseOperationResult>();
    const [inlet, setInlet] = React.useState('');
    const [outlet, setOutlet] = React.useState('');
    const [busy, setBusy] = React.useState(false);

    const fail = (error: unknown): OpenFOAMCaseOperationResult => ({
        success: false,
        findings: [{ severity: 'error', code: 'openfoam.patch-history', message: String(error) }]
    });
    React.useEffect(() => {
        let active = true;
        void service
            .customCase({ operation: 'casePatches', projectFile, runId, region })
            .catch(fail)
            .then((info) => {
                if (active) {
                    setPatches(info);
                    const names = info.patches?.map((patch) => patch.name) ?? [];
                    setInlet(names.find((name) => /inlet/i.test(name)) ?? names[0] ?? '');
                    setOutlet(names.find((name) => /outlet/i.test(name)) ?? names[1] ?? '');
                }
            });
        return () => {
            active = false;
        };
    }, [service, projectFile, runId, region]);
    const sample = async (): Promise<void> => {
        setBusy(true);
        setResult(undefined);
        try {
            setResult(await service.customCase({ operation: 'sampleCase', projectFile, runId, region, inlet, outlet }));
        } catch (error) {
            setResult(fail(error));
        } finally {
            setBusy(false);
        }
    };
    const rows = result?.series ?? [];
    const names = [...new Set(rows.flatMap((row) => Object.keys(row.values)))];
    const options = (patches?.patches ?? []).map((patch) => ({ value: patch.name, label: patch.name }));
    return (
        <NukeSection title="Patch time series" icon="graph-line" className="openfoam-section">
            <p className="openfoam-hint">Pressure and temperature use face-area averages. Flow is signed outward through the outlet.</p>
            {names.includes('Added heat (W)') && (
                <p className="openfoam-hint">
                    {result?.solverFluxSamples
                        ? `Solver face fluxes were available for ${result.solverFluxSamples} of ${rows.length} samples.`
                        : 'The balance estimates boundary flow from written velocity fields.'}{' '}
                    Storage uses successive written times.
                </p>
            )}
            {options.length > 1 && (
                <div className="openfoam-form-grid">
                    <NukeFormRow label="Inlet patch">
                        <NukeSelect
                            ariaLabel="Inlet patch"
                            value={inlet}
                            options={options}
                            disabled={busy}
                            onChange={(value) => {
                                setInlet(value);
                                setResult(undefined);
                            }}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Outlet patch">
                        <NukeSelect
                            ariaLabel="Outlet patch"
                            value={outlet}
                            options={options}
                            disabled={busy}
                            onChange={(value) => {
                                setOutlet(value);
                                setResult(undefined);
                            }}
                        />
                    </NukeFormRow>
                </div>
            )}
            {!patches && <p role="status">Reading case patches…</p>}
            {patches && options.length < 2 && <p className="openfoam-hint">This region needs two readable patches.</p>}
            {[...(patches?.findings ?? []), ...(result?.findings ?? [])].map((finding) => (
                <p className="openfoam-hint" key={finding.code}>
                    {finding.message}
                </p>
            ))}
            <div className="openfoam-form-grid">
                {names.map((name) => (
                    <Trace
                        key={name}
                        name={name}
                        samples={rows.flatMap((row) =>
                            row.values[name] === undefined ? [] : [{ time: row.time, value: row.values[name] }]
                        )}
                    />
                ))}
            </div>
            <div className="openfoam-form-footer">
                {result?.csv && (
                    <button type="button" className="theia-button secondary" onClick={() => open(result.csv!)}>
                        Open CSV
                    </button>
                )}
                <button
                    type="button"
                    className="theia-button primary"
                    onClick={() => void sample()}
                    disabled={busy || !inlet || !outlet || inlet === outlet}
                >
                    {busy ? 'Sampling…' : 'Sample written times'}
                </button>
            </div>
        </NukeSection>
    );
}
