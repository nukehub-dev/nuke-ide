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
import type { FfnRunPatchMeasurementResult, OpenFOAMCaseOperationResult } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';

const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 7 });

interface Props {
    projectFile: string;
    runId: string;
    region: string;
    timeId: string;
    fieldName: string;
    service: Pick<OpenFOAMFrontendService, 'customCase' | 'measureRunPatch'>;
}

/** Area, area-weighted mean, and signed outward flow on one named patch. */
export function OpenFOAMRunPatchMeasurement({ projectFile, runId, region, timeId, fieldName, service }: Props): React.ReactElement {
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
                name: fieldName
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
                    <NukeSelect ariaLabel="Measurement patch" value={patch} options={options} disabled={busy} onChange={setPatch} />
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
                                {measurements.flux === undefined ? '—' : number.format(measurements.flux)}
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
                </div>
            )}
            {result && !result.success && <p className="openfoam-hint">{result.findings.map(({ message }) => message).join(' ')}</p>}
            {error && <p role="alert">{error}</p>}
        </NukeSection>
    );
}
