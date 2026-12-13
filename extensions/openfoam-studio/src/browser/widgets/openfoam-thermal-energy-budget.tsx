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
import { NukeBadge, NukeEmptyState, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import type { OpenFOAMExactWrite } from '../../common/openfoam-evidence';
import type { OpenFOAMThermalEnergyBudget } from '../../common/openfoam-thermal-integration';
import type { OpenFOAMEngineeringEvidenceSelection } from '../capabilities/openfoam-engineering-evidence-actions-model';
import { OpenFOAMEngineeringEvidenceActions } from './openfoam-engineering-evidence-actions';
import type { OpenFOAMThermalEnergyLinkTarget } from './openfoam-thermal-energy-budget-model';
import {
    thermalEnergyBudgetDisabledReason,
    thermalEnergyBudgetStatus,
    thermalEnergyBudgetSummaryRows,
    thermalEnergyGapRows,
    thermalEnergyInterfaceRows,
    thermalEnergyResidualDetail,
    thermalEnergyTermRows,
    thermalEnergyWriteOptions
} from './openfoam-thermal-energy-budget-model';
import './openfoam-thermal-benchmark.css';

/** Props for the integrated (joules) thermal-energy budget panel. */
export interface OpenFOAMThermalEnergyBudgetPanelProps {
    /** Common exact temperature writes shared by the attempt's regions. */
    writes?: readonly OpenFOAMExactWrite[];
    fromWriteId?: string;
    toWriteId?: string;
    /** Maximum accepted history spacing, in seconds. */
    cadenceSeconds?: number;
    cadenceBasis?: string;
    budget?: OpenFOAMThermalEnergyBudget;
    busy?: boolean;
    error?: string;
    /** Host reason that overrides the model's gate text. */
    disabledReason?: string;
    /** The host loads exact writes on Evaluate, so an empty window is still actionable. */
    canLoadWrites?: boolean;
    onSelectWindow?(fromId: string, toId: string): void;
    onSelectCadence?(seconds: number, basis: string): void;
    onEvaluate?(): void;
    /** Focus the exact patch, source, or history behind one term. */
    onOpenTerm?(target: OpenFOAMThermalEnergyLinkTarget): void;
    /** Focus one named coverage gap in the attempt evidence. */
    onOpenGap?(gapId: string): void;
    /** Term or gap selected for the contextual engineering-evidence action. */
    selectedEvidenceId?: string;
    onSelectEvidence?(kind: 'term' | 'gap', id: string): void;
    evidenceSelection?: OpenFOAMEngineeringEvidenceSelection;
    evidenceAction?: NukeAskAiActionLike;
    onExplainEvidence?(): void;
    onOpenEvidence?(): void;
    evidenceBusy?: boolean;
    evidenceDisabledReason?: string;
}

/**
 * Integrated thermal-energy budget renderer.
 *
 * Every value comes from `OpenFOAMThermalEnergyBudget`; this component only
 * selects a write interval, a documented cadence, and renders the evaluator's
 * terms, coverage, gaps, and residual in joules. It never reads a file or
 * recomputes physics.
 */
export function OpenFOAMThermalEnergyBudgetPanel({
    writes = [],
    fromWriteId,
    toWriteId,
    cadenceSeconds,
    cadenceBasis,
    budget,
    busy = false,
    error,
    disabledReason,
    canLoadWrites = false,
    onSelectWindow,
    onSelectCadence,
    onEvaluate,
    onOpenTerm,
    onOpenGap,
    selectedEvidenceId,
    onSelectEvidence,
    evidenceSelection,
    evidenceAction,
    onExplainEvidence,
    onOpenEvidence,
    evidenceBusy = false,
    evidenceDisabledReason
}: OpenFOAMThermalEnergyBudgetPanelProps): React.ReactElement {
    const writeOptions = thermalEnergyWriteOptions(writes);
    const gateReason =
        disabledReason ??
        thermalEnergyBudgetDisabledReason({
            writes,
            ...(fromWriteId === undefined ? {} : { fromWriteId }),
            ...(toWriteId === undefined ? {} : { toWriteId }),
            ...(cadenceSeconds === undefined ? {} : { cadenceSeconds }),
            ...(cadenceBasis === undefined ? {} : { cadenceBasis }),
            busy,
            canEvaluate: onEvaluate !== undefined,
            canLoadWrites
        });
    const disabled = busy || gateReason !== undefined || !onEvaluate;
    const status = budget === undefined ? undefined : thermalEnergyBudgetStatus(budget);
    const summary = budget === undefined ? [] : thermalEnergyBudgetSummaryRows(budget);
    const terms = budget === undefined ? [] : thermalEnergyTermRows(budget);
    const gaps = budget === undefined ? [] : thermalEnergyGapRows(budget);
    const interfaces = budget === undefined ? [] : thermalEnergyInterfaceRows(budget);
    const updateCadence = (seconds: number, basis: string) => {
        onSelectCadence?.(seconds, basis);
    };
    return (
        <NukeSection title="Integrated energy budget" icon="graph" className="openfoam-section openfoam-thermal-budget-card">
            <p className="openfoam-hint">
                Integrates every counted boundary and source history over one positive interval with the composite trapezoidal rule.
                Boundary heat and sources are positive into a region; the residual is Σ(E_boundary + E_source) − (U_end − U_start) in
                joules. A whole-case pair excludes internal transfer only when both interface sides agree.
            </p>
            {writes.length === 0 ? (
                <NukeEmptyState
                    icon="graph"
                    title={canLoadWrites ? 'Exact writes not loaded yet' : 'No common exact temperature writes'}
                    message={
                        canLoadWrites
                            ? 'Evaluate loads the attempt’s exact temperature writes, selects the latest interval, and reads its history series.'
                            : 'The saved attempt needs two common exact temperature writes before an integrated budget can be evaluated.'
                    }
                />
            ) : (
                <>
                    <div className="openfoam-thermal-budget-controls">
                        <NukeSelect
                            ariaLabel="Integrated budget start write"
                            value={fromWriteId ?? ''}
                            disabled={busy || writeOptions.length === 0}
                            options={writeOptions}
                            onChange={(value) => onSelectWindow?.(value, toWriteId ?? value)}
                        />
                        <NukeSelect
                            ariaLabel="Integrated budget end write"
                            value={toWriteId ?? ''}
                            disabled={busy || writeOptions.length === 0}
                            options={writeOptions}
                            onChange={(value) => onSelectWindow?.(fromWriteId ?? value, value)}
                        />
                    </div>
                    <div className="openfoam-thermal-budget-controls">
                        <label className="openfoam-hint">
                            Maximum step (s){' '}
                            <input
                                type="number"
                                min="0"
                                step="any"
                                aria-label="Maximum integration step in seconds"
                                value={cadenceSeconds ?? ''}
                                disabled={busy}
                                onChange={(event) => {
                                    const value = Number(event.currentTarget.value);
                                    updateCadence(Number.isFinite(value) ? value : Number.NaN, cadenceBasis ?? '');
                                }}
                            />
                        </label>
                        <label className="openfoam-hint">
                            Cadence basis{' '}
                            <input
                                type="text"
                                aria-label="Integration cadence basis"
                                value={cadenceBasis ?? ''}
                                disabled={busy}
                                onChange={(event) => updateCadence(cadenceSeconds ?? Number.NaN, event.currentTarget.value)}
                            />
                        </label>
                    </div>
                </>
            )}
            {error && (
                <p className="openfoam-status is-error" role="alert">
                    {error}
                </p>
            )}
            {busy && (
                <p className="openfoam-status is-info" role="status">
                    Reading boundary, source, and inventory histories…
                </p>
            )}
            <div className="openfoam-action-row openfoam-thermal-actions">
                <Tooltip
                    content={gateReason ?? 'Integrate the selected histories and compare their energy with the endpoint inventories.'}
                    position="bottom"
                >
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={disabled}
                        aria-busy={busy}
                        onClick={() => onEvaluate?.()}
                    >
                        Evaluate integrated budget
                    </button>
                </Tooltip>
            </div>
            {!disabledReason && !onEvaluate && <p className="openfoam-hint">Integrated-budget evaluation is wired by the dashboard.</p>}
            {budget !== undefined && status !== undefined && (
                <div className="openfoam-thermal-evaluation">
                    <div className="openfoam-thermal-verdict" role="status" aria-live="polite">
                        <NukeBadge className={'openfoam-tone-' + status.tone}>{status.label}</NukeBadge>
                        <span className="openfoam-hint">
                            {budget.scope.kind === 'region' ? budget.scope.region : 'Whole case'} · {budget.coverage.method}
                        </span>
                    </div>
                    <p className="openfoam-hint">{thermalEnergyResidualDetail(budget)}</p>
                    <dl className="openfoam-summary-grid openfoam-thermal-budget-summary">
                        {summary.map((row) => (
                            <div className="openfoam-summary-row" key={row.id}>
                                <dt>{row.label}</dt>
                                <dd>{row.value}</dd>
                            </div>
                        ))}
                    </dl>
                    <div className="openfoam-table-scroll" tabIndex={0} aria-label="Integrated energy-budget terms">
                        <table className="openfoam-table openfoam-thermal-budget-table">
                            <caption className="openfoam-table-caption">Integrated energy terms</caption>
                            <thead>
                                <tr>
                                    <th scope="col">Term</th>
                                    <th scope="col">State</th>
                                    <th scope="col">Energy</th>
                                    <th scope="col">Counting</th>
                                    <th scope="col">Coverage</th>
                                    <th scope="col">Method</th>
                                    <th scope="col">Source</th>
                                    <th scope="col">Link</th>
                                </tr>
                            </thead>
                            <tbody>
                                {terms.map((term) => (
                                    <tr key={term.id} className={term.counted === 'Counted' ? undefined : 'openfoam-thermal-context-term'}>
                                        <th scope="row">{term.label}</th>
                                        <td>
                                            <NukeBadge className={'openfoam-tone-' + term.tone}>{term.state}</NukeBadge>
                                        </td>
                                        <td>{term.value}</td>
                                        <td>{term.counted}</td>
                                        <td>{term.coverage}</td>
                                        <td>{term.method}</td>
                                        <td className="openfoam-thermal-source">{term.source}</td>
                                        <td>
                                            {onOpenTerm ? (
                                                <Tooltip
                                                    content={'Open ' + (term.link.patch ?? term.link.region ?? term.label)}
                                                    position="bottom"
                                                >
                                                    <button
                                                        type="button"
                                                        className="openfoam-thermal-term-link"
                                                        onClick={() => onOpenTerm(term.link)}
                                                    >
                                                        Open
                                                    </button>
                                                </Tooltip>
                                            ) : (
                                                '—'
                                            )}
                                            {onSelectEvidence !== undefined && (
                                                <button
                                                    type="button"
                                                    className={`openfoam-thermal-term-link${
                                                        selectedEvidenceId === term.id ? ' is-selected' : ''
                                                    }`}
                                                    aria-pressed={selectedEvidenceId === term.id}
                                                    onClick={() => onSelectEvidence('term', term.id)}
                                                >
                                                    Select
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {interfaces.length > 0 && (
                        <div className="openfoam-table-scroll" tabIndex={0} aria-label="Integrated interface consistency">
                            <table className="openfoam-table openfoam-thermal-table">
                                <caption className="openfoam-table-caption">Paired-interface consistency</caption>
                                <thead>
                                    <tr>
                                        <th scope="col">Pair</th>
                                        <th scope="col">Imbalance</th>
                                        <th scope="col">Tolerance</th>
                                        <th scope="col">Checks</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {interfaces.map((entry) => (
                                        <tr key={entry.pairId}>
                                            <th scope="row">{entry.pairId}</th>
                                            <td>{entry.imbalance}</td>
                                            <td>{entry.tolerance}</td>
                                            <td>
                                                <NukeBadge className={'openfoam-tone-' + entry.tone}>{entry.state}</NukeBadge>
                                                <span className="openfoam-hint"> {entry.detail}</span>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {gaps.length > 0 && (
                        <div className="openfoam-thermal-gaps" role="note" aria-label="Integrated budget gaps">
                            <p className="openfoam-hint">Coverage gaps ({gaps.length})</p>
                            <ul>
                                {gaps.map((gap) => (
                                    <li key={gap.id}>
                                        <NukeBadge className={'openfoam-tone-' + gap.tone}>{gap.label}</NukeBadge>
                                        {onOpenGap ? (
                                            <Tooltip content="Open the named coverage gap" position="bottom">
                                                <button
                                                    type="button"
                                                    className="openfoam-thermal-term-link"
                                                    onClick={() => onOpenGap(gap.id)}
                                                >
                                                    {gap.detail}
                                                </button>
                                            </Tooltip>
                                        ) : (
                                            <span>{gap.detail}</span>
                                        )}
                                        {onSelectEvidence !== undefined && (
                                            <button
                                                type="button"
                                                className={`openfoam-thermal-term-link${
                                                    selectedEvidenceId === gap.id ? ' is-selected' : ''
                                                }`}
                                                aria-pressed={selectedEvidenceId === gap.id}
                                                onClick={() => onSelectEvidence('gap', gap.id)}
                                            >
                                                Select
                                            </button>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {evidenceSelection !== undefined && (
                        <OpenFOAMEngineeringEvidenceActions
                            selection={evidenceSelection}
                            {...(evidenceAction === undefined ? {} : { action: evidenceAction })}
                            {...(onExplainEvidence === undefined ? {} : { onExplain: onExplainEvidence })}
                            {...(onOpenEvidence === undefined ? {} : { onOpen: onOpenEvidence })}
                            busy={evidenceBusy}
                            {...(evidenceDisabledReason === undefined ? {} : { disabledReason: evidenceDisabledReason })}
                        />
                    )}
                </div>
            )}
            {budget === undefined && !busy && (
                <p className="openfoam-hint">
                    No integrated energy budget yet. Choose two exact writes and a documented cadence, then evaluate.
                </p>
            )}
        </NukeSection>
    );
}
