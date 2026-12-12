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
import { NukeSection } from 'nuke-essentials/lib/theme/browser/components';
import type { OpenFOAMCaseOperationResult } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';

export function OpenFOAMInterfaceHistory({
    projectFile,
    runId,
    service
}: {
    projectFile: string;
    runId: string;
    service: OpenFOAMFrontendService;
}): React.ReactElement {
    const [result, setResult] = React.useState<OpenFOAMCaseOperationResult>();
    const [pending, setPending] = React.useState(false);
    const [error, setError] = React.useState('');
    const sample = async () => {
        setPending(true);
        setError('');
        try {
            setResult(await service.customCase({ operation: 'sampleInterface', projectFile, runId }));
        } catch (failure) {
            setError(String(failure));
        } finally {
            setPending(false);
        }
    };
    const rows = result?.interfaceSeries ?? [];
    return (
        <NukeSection title="Fluid–solid interface heat" icon="flame" className="openfoam-section">
            <p className="openfoam-hint">Positive heat flow enters a region. The sum shows the heat imbalance across the interface.</p>
            <button type="button" className="theia-button secondary" disabled={pending} onClick={() => void sample()}>
                {pending ? 'Reading interface heat…' : 'Read interface heat history'}
            </button>
            {error && <p role="alert">{error}</p>}
            {result?.findings.map((finding) => (
                <p key={finding.code} role="alert">
                    {finding.message}
                </p>
            ))}
            {result?.success && !rows.length && <p role="status">This attempt has no paired interface samples.</p>}
            {!!rows.length && (
                <div className="openfoam-table-scroll">
                    <table className="openfoam-table" aria-label="Fluid–solid interface heat history">
                        <thead>
                            <tr>
                                <th scope="col">Time (s)</th>
                                <th scope="col">Into fluid (W)</th>
                                <th scope="col">Into solid (W)</th>
                                <th scope="col">Imbalance (W)</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => (
                                <tr key={row.time}>
                                    <td>{row.time}</td>
                                    <td>{row.fluidWatts.toPrecision(6)}</td>
                                    <td>{row.solidWatts.toPrecision(6)}</td>
                                    <td>{row.imbalanceWatts.toPrecision(4)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </NukeSection>
    );
}
