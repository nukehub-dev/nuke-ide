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
import { NukeBadge, NukeEmptyState, NukeSection, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { formatGciPercent, meshConvergenceLabel, meshConvergenceTone, type MeshConvergenceStudyResult } from './openfoam-mesh-convergence';
import './openfoam-benchmark.css';

/** Props for the mesh-convergence panel in the Sweeps verification view. */
export interface OpenFOAMMeshConvergencePanelProps {
    /** Eligibility and GCI result for the selected sweep. */
    study?: MeshConvergenceStudyResult;
    /** Quantity and write the dashboard is analyzing, shown before a result exists. */
    quantity?: string;
    writeId?: string;
    busy?: boolean;
    error?: string;
    /** Why analysis is unavailable, shown in the action tooltip. */
    disabledReason?: string;
    onAnalyze?(): void;
}

function levelLabel(index: number): string {
    return index === 0 ? 'Fine' : index === 1 ? 'Medium' : 'Coarse';
}

function number(value: number | undefined, digits = 6): string {
    if (value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    return Number(value.toPrecision(digits)).toString();
}

/**
 * Three-grid mesh-convergence panel.
 *
 * The panel shows realized sizes, refinement ratios, measured values, the
 * observed order, extrapolation, fine-grid GCI, and the asymptotic-range check
 * when supported. Otherwise it shows the bounded eligibility or numerical
 * reason and retains the raw values. Absolute-tolerance verification remains
 * in the existing verification card above it.
 */
export function OpenFOAMMeshConvergencePanel({
    study,
    quantity,
    writeId,
    busy = false,
    error,
    disabledReason,
    onAnalyze
}: OpenFOAMMeshConvergencePanelProps): React.ReactElement {
    const result = study?.result;
    const disabled = busy || disabledReason !== undefined || !onAnalyze;
    return (
        <NukeSection title="Mesh convergence (GCI)" icon="graph" className="openfoam-section openfoam-gci-panel">
            <p className="openfoam-hint">
                Optional three-grid Richardson analysis for a spatial refinement sweep. It uses realized mesh sizes at one exact write and
                the standard 1.25 safety factor. Two-variant and time-step studies keep the absolute-tolerance verification.
            </p>
            {(quantity || writeId) && (
                <p className="openfoam-hint">
                    {quantity ?? 'Selected quantity'}
                    {writeId ? ` at write ${writeId}` : ''}.
                </p>
            )}
            {error && (
                <p className="openfoam-status is-error" role="alert">
                    {error}
                </p>
            )}
            {busy && (
                <p className="openfoam-status is-info" role="status">
                    Reading realized mesh sizes and measurements…
                </p>
            )}
            <div className="openfoam-action-row">
                <Tooltip
                    content={disabledReason ?? 'Require three successful refinements with realized sizes at one exact write.'}
                    position="bottom"
                >
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={disabled}
                        aria-busy={busy}
                        onClick={() => onAnalyze?.()}
                    >
                        Analyze mesh convergence
                    </button>
                </Tooltip>
            </div>
            {!study && !busy && (
                <NukeEmptyState
                    icon="graph"
                    title="No convergence analysis yet"
                    message={
                        disabledReason ?? 'Analyze the saved sweep to check whether three realized refinements support a GCI estimate.'
                    }
                />
            )}
            {study && study.reasons.length > 0 && (
                <ul className="openfoam-benchmark-reasons" aria-label="Mesh convergence eligibility">
                    {study.reasons.map((reason) => (
                        <li key={reason.code + '-' + reason.message}>
                            <NukeBadge className="openfoam-tone-warning">{reason.code}</NukeBadge>
                            <span>{reason.message}</span>
                        </li>
                    ))}
                </ul>
            )}
            {study && study.levels.length > 0 && (
                <>
                    <div className="openfoam-table-scroll" tabIndex={0} aria-label="Mesh convergence levels">
                        <table className="openfoam-table openfoam-benchmark-table">
                            <caption className="openfoam-table-caption">
                                {study.quantity} at write {study.writeId}
                            </caption>
                            <thead>
                                <tr>
                                    <th scope="col">Level</th>
                                    <th scope="col">Realized cells</th>
                                    <th scope="col">Grid size</th>
                                    <th scope="col">Value</th>
                                </tr>
                            </thead>
                            <tbody>
                                {study.levels.map((level, index) => (
                                    <tr key={levelLabel(index) + '-' + level.cells}>
                                        <th scope="row">{levelLabel(index)}</th>
                                        <td>{level.cells}</td>
                                        <td>
                                            {number(level.size)} {level.sizeDefinition.unit === '1' ? '' : level.sizeDefinition.unit}
                                        </td>
                                        <td>
                                            {number(level.value)} {level.unit ?? ''}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {result && (
                        <div className="openfoam-benchmark-gci-summary">
                            <div className="openfoam-benchmark-verdict" role="status" aria-live="polite">
                                <NukeBadge className={'openfoam-tone-' + meshConvergenceTone(result.classification)}>
                                    {meshConvergenceLabel(result.classification)}
                                </NukeBadge>
                                {result.reason && <span className="openfoam-hint">{result.reason}</span>}
                            </div>
                            <dl className="openfoam-summary-grid">
                                <div className="openfoam-summary-row">
                                    <dt>Refinement ratios</dt>
                                    <dd>
                                        {result.raw.ratios
                                            ? `${number(result.raw.ratios.fineMedium)} / ${number(result.raw.ratios.mediumCoarse)}`
                                            : '—'}
                                    </dd>
                                </div>
                                <div className="openfoam-summary-row">
                                    <dt>Observed order</dt>
                                    <dd>{result.observedOrder === undefined ? '—' : number(result.observedOrder)}</dd>
                                </div>
                                <div className="openfoam-summary-row">
                                    <dt>Extrapolated value</dt>
                                    <dd>
                                        {result.extrapolatedValue === undefined
                                            ? '—'
                                            : `${number(result.extrapolatedValue)} ${result.unit ?? ''}`}
                                    </dd>
                                </div>
                                <div className="openfoam-summary-row">
                                    <dt>Fine-grid GCI</dt>
                                    <dd>{formatGciPercent(result.gciFine)}</dd>
                                </div>
                                <div className="openfoam-summary-row">
                                    <dt>Asymptotic ratio</dt>
                                    <dd>
                                        {result.asymptoticRatio === undefined ? '—' : number(result.asymptoticRatio)}
                                        {result.asymptoticInRange === undefined
                                            ? ''
                                            : result.asymptoticInRange
                                              ? ' · in range'
                                              : ' · outside range'}
                                    </dd>
                                </div>
                                <div className="openfoam-summary-row">
                                    <dt>Safety factor</dt>
                                    <dd>{number(result.safetyFactor)}</dd>
                                </div>
                            </dl>
                            <p className="openfoam-hint">
                                GCI is relative to the fine value. The asymptotic check compares the paired GCI estimates; it does not turn
                                the absolute-tolerance verdict into a pass or fail.
                            </p>
                        </div>
                    )}
                </>
            )}
        </NukeSection>
    );
}
