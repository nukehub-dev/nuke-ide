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
import type { OpenFOAMExactWrite } from '../../common/openfoam-evidence';
import type { OpenFOAMThermalBenchmarkDefinition, OpenFOAMThermalBenchmarkEvaluation } from '../../common/openfoam-thermal-benchmark';
import { formatThermalNumber } from '../../common/openfoam-thermal-benchmark';
import type { OpenFOAMThermalBudget } from '../../common/openfoam-thermal-budget';
import {
    parseThermalBudgetScope,
    serializeThermalBudgetScope,
    thermalBudgetEvaluationLabel,
    thermalBudgetScopeOptions,
    thermalBudgetSummary,
    thermalBudgetTermTone,
    thermalBudgetTermValueLabel,
    thermalBudgetTermWindowLabel,
    thermalCheckTone,
    thermalReferenceRows,
    thermalRowPositionLabel,
    thermalRowToleranceLabel,
    thermalRowTone,
    thermalVerdictLabel,
    thermalVerdictTone
} from './openfoam-thermal-benchmark-view';
import './openfoam-thermal-benchmark.css';

/** Props for the independent thermal benchmark card. */
export interface OpenFOAMThermalBenchmarkCardProps {
    definitions: readonly OpenFOAMThermalBenchmarkDefinition[];
    selectedId?: string;
    evaluation?: OpenFOAMThermalBenchmarkEvaluation;
    busy?: boolean;
    error?: string;
    /** Why evaluation is unavailable; shown in the action tooltip. */
    disabledReason?: string;
    onSelect?(id: string): void;
    /** Collect the saved attempt's exact write and evaluate it. */
    onEvaluate?(definitionId: string): void;
}

/**
 * Independent thermal benchmark renderer.
 *
 * The card shows reference and measured temperatures at their actual
 * positions, interface temperature, signed hot-to-cold flux, and heat rate.
 * It never starts a solver and never treats an analytic fixture as a solver
 * success.
 */
export function OpenFOAMThermalBenchmarkCard({
    definitions,
    selectedId,
    evaluation,
    busy = false,
    error,
    disabledReason,
    onSelect,
    onEvaluate
}: OpenFOAMThermalBenchmarkCardProps): React.ReactElement {
    const definition = definitions.find((entry) => entry.id === selectedId) ?? definitions[0];
    const disabled = busy || disabledReason !== undefined || !onEvaluate;
    const evaluate = () => {
        if (definition && onEvaluate) {
            onEvaluate(definition.id);
        }
    };
    return (
        <NukeSection title="Thermal benchmark" icon="flame" className="openfoam-section openfoam-thermal-benchmark-card">
            <p className="openfoam-hint">
                Compare one saved two-layer conduction attempt with an independent analytic profile. The frozen reference records its
                geometry, conductivities, outer temperatures, area, sign convention, units, tolerances, exact write, and sources.
            </p>
            {definitions.length === 0 ? (
                <NukeEmptyState
                    icon="flame"
                    title="No thermal benchmark definitions"
                    message="This build does not ship a two-layer conduction reference."
                />
            ) : (
                <>
                    {definitions.length > 1 && (
                        <NukeSelect
                            ariaLabel="Thermal benchmark definition"
                            value={definition?.id ?? ''}
                            disabled={busy}
                            options={definitions.map((entry) => ({ value: entry.id, label: entry.title }))}
                            onChange={(id) => onSelect?.(id)}
                        />
                    )}
                    {definition && (
                        <div className="openfoam-thermal-meta">
                            <NukeBadge className="openfoam-tone-muted">Analytic solution</NukeBadge>
                            <span className="openfoam-hint">
                                {definition.case.solver} · {definition.case.mesh} · {definition.case.geometry.layers.length} layers
                            </span>
                        </div>
                    )}
                    {definition && (
                        <dl className="openfoam-summary-grid openfoam-thermal-definition">
                            <div className="openfoam-summary-row">
                                <dt>Reference</dt>
                                <dd>{definition.reference.method}</dd>
                            </div>
                            <div className="openfoam-summary-row">
                                <dt>Equation</dt>
                                <dd>
                                    <code>{definition.reference.equations.map((entry) => entry.equation).join('  ·  ')}</code>
                                </dd>
                            </div>
                            <div className="openfoam-summary-row">
                                <dt>Reference area</dt>
                                <dd>
                                    {formatThermalNumber(definition.case.geometry.area)} {definition.case.geometry.unit}
                                </dd>
                            </div>
                            <div className="openfoam-summary-row">
                                <dt>Steady window</dt>
                                <dd>
                                    {definition.evaluation.window.from}–{definition.evaluation.window.to}{' '}
                                    {definition.evaluation.window.unit}
                                </dd>
                            </div>
                            <div className="openfoam-summary-row">
                                <dt>Outer temperatures</dt>
                                <dd>
                                    {formatThermalNumber(definition.case.temperatures.hot.value)} K /{' '}
                                    {formatThermalNumber(definition.case.temperatures.cold.value)} K
                                </dd>
                            </div>
                            <div className="openfoam-summary-row">
                                <dt>Sampling</dt>
                                <dd>Cell-centre at actual positions</dd>
                            </div>
                        </dl>
                    )}
                </>
            )}
            {error && (
                <p className="openfoam-status is-error" role="alert">
                    {error}
                </p>
            )}
            {busy && (
                <p className="openfoam-status is-info" role="status">
                    Reading cell-centre temperatures and interface heat…
                </p>
            )}
            <div className="openfoam-action-row openfoam-thermal-actions">
                <Tooltip
                    content={
                        disabledReason ??
                        'Read the active attempt at one exact write and compare its written temperatures and heat terms with the analytic reference.'
                    }
                    position="bottom"
                >
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={disabled || !definition}
                        aria-busy={busy}
                        onClick={evaluate}
                    >
                        Evaluate thermal benchmark
                    </button>
                </Tooltip>
            </div>
            {!disabledReason && !onEvaluate && <p className="openfoam-hint">Thermal evaluation is wired by the dashboard.</p>}
            {evaluation && (
                <div className="openfoam-thermal-evaluation">
                    <div className="openfoam-thermal-verdict" role="status" aria-live="polite">
                        <NukeBadge className={'openfoam-tone-' + thermalVerdictTone(evaluation)}>
                            {thermalVerdictLabel(evaluation)}
                        </NukeBadge>
                        <span className="openfoam-hint">
                            {evaluation.rows.length} comparison rows
                            {evaluation.write
                                ? ` · write ${evaluation.write.id} (${formatThermalNumber(evaluation.write.value)} ${evaluation.write.unit})`
                                : ''}
                        </span>
                    </div>
                    <dl className="openfoam-summary-grid openfoam-thermal-reference">
                        {thermalReferenceRows(evaluation).map((row) => (
                            <div className="openfoam-summary-row" key={row.label}>
                                <dt>{row.label}</dt>
                                <dd>
                                    {row.value} {row.unit}
                                </dd>
                            </div>
                        ))}
                    </dl>
                    <div className="openfoam-table-scroll" tabIndex={0} aria-label="Thermal benchmark comparison">
                        <table className="openfoam-table openfoam-thermal-table">
                            <caption className="openfoam-table-caption">
                                {evaluation.benchmarkTitle} at write {evaluation.write?.id ?? '—'}
                            </caption>
                            <thead>
                                <tr>
                                    <th scope="col">Comparison</th>
                                    <th scope="col">Region</th>
                                    <th scope="col">Position</th>
                                    <th scope="col">Reference</th>
                                    <th scope="col">Measured</th>
                                    <th scope="col">Absolute error</th>
                                    <th scope="col">Relative error</th>
                                    <th scope="col">Tolerance</th>
                                    <th scope="col">Source</th>
                                    <th scope="col">Result</th>
                                </tr>
                            </thead>
                            <tbody>
                                {evaluation.rows.map((row, index) => (
                                    <tr key={row.quantity + '-' + (row.region ?? '') + '-' + index}>
                                        <th scope="row">
                                            {row.label}
                                            <span className="openfoam-thermal-unit">{row.unit}</span>
                                        </th>
                                        <td>{row.region ?? '—'}</td>
                                        <td>{thermalRowPositionLabel(row)}</td>
                                        <td>{formatThermalNumber(row.reference)}</td>
                                        <td>{formatThermalNumber(row.measured)}</td>
                                        <td>{formatThermalNumber(row.absoluteError)}</td>
                                        <td>{row.relativeError === undefined ? '—' : (row.relativeError * 100).toFixed(4) + '%'}</td>
                                        <td>{thermalRowToleranceLabel(row)}</td>
                                        <td className="openfoam-thermal-source">{row.source ?? '—'}</td>
                                        <td>
                                            <NukeBadge className={'openfoam-tone-' + thermalRowTone(row)}>
                                                {row.verdict === 'passed' ? 'Within' : 'Outside'}
                                            </NukeBadge>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {evaluation.checks.length > 0 && (
                        <details className="openfoam-thermal-details">
                            <summary>Checks and evidence</summary>
                            <ul className="openfoam-thermal-checks" aria-label="Thermal benchmark checks">
                                {evaluation.checks.map((entry) => (
                                    <li key={entry.id} className={'openfoam-tone-' + thermalCheckTone(entry.state)}>
                                        <NukeBadge className={'openfoam-tone-' + thermalCheckTone(entry.state)}>{entry.state}</NukeBadge>
                                        <span>
                                            <strong>{entry.label}</strong> {entry.detail}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                    <details className="openfoam-thermal-details">
                        <summary>Reference equations, assumptions, and limitations</summary>
                        <h4>Equations</h4>
                        <ul>
                            {evaluation.reference.equations.map((entry) => (
                                <li key={entry.label}>
                                    <strong>{entry.label}:</strong> <code>{entry.equation}</code>
                                </li>
                            ))}
                        </ul>
                        <h4>Assumptions</h4>
                        <ul>
                            {evaluation.reference.assumptions.map((item) => (
                                <li key={item}>{item}</li>
                            ))}
                        </ul>
                        <h4>Limitations</h4>
                        <ul>
                            {evaluation.reference.limitations.map((item) => (
                                <li key={item}>{item}</li>
                            ))}
                        </ul>
                        <p className="openfoam-hint">{evaluation.reference.provenance}</p>
                        <p className="openfoam-hint">
                            Measured from {evaluation.provenance.kind}
                            {evaluation.provenance.runId ? ' ' + evaluation.provenance.runId : ''}
                            {evaluation.provenance.method ? ' · ' + evaluation.provenance.method : ''}.
                        </p>
                    </details>
                </div>
            )}
            {!evaluation && !busy && definitions.length > 0 && (
                <p className="openfoam-hint">
                    No thermal evaluation yet. The reference is shown above; evaluate a saved attempt to compare it.
                </p>
            )}
        </NukeSection>
    );
}

/** Props for the heat-budget card. */
export interface OpenFOAMThermalBudgetCardProps {
    budget?: OpenFOAMThermalBudget;
    regions: readonly string[];
    scope: { kind: 'whole-case' | 'region'; region?: string };
    mode: 'instant' | 'window';
    writes?: readonly OpenFOAMExactWrite[];
    writeId?: string;
    fromWriteId?: string;
    toWriteId?: string;
    busy?: boolean;
    error?: string;
    disabledReason?: string;
    onSelectScope?(scope: { kind: 'whole-case' | 'region'; region?: string }): void;
    onSelectMode?(mode: 'instant' | 'window'): void;
    onSelectWrite?(id: string): void;
    onSelectWindow?(fromId: string, toId: string): void;
    onEvaluate?(): void;
    /** Focus the named term's patch or measurement history. */
    onOpenTerm?(termId: string): void;
}

/**
 * Typed heat-budget renderer.
 *
 * It keeps the instantaneous read and time-window balance labels separate,
 * shows counted and unavailable terms, and names every missing contribution.
 */
export function OpenFOAMThermalBudgetCard({
    budget,
    regions,
    scope,
    mode,
    writes = [],
    writeId,
    fromWriteId,
    toWriteId,
    busy = false,
    error,
    disabledReason,
    onSelectScope,
    onSelectMode,
    onSelectWrite,
    onSelectWindow,
    onEvaluate,
    onOpenTerm
}: OpenFOAMThermalBudgetCardProps): React.ReactElement {
    const writeOptions = writes.map((write) => ({ value: write.id, label: write.id + ' (' + write.value + ' ' + write.unit + ')' }));
    const scopeValue = serializeThermalBudgetScope(scope);
    const disabled = busy || disabledReason !== undefined || !onEvaluate;
    const summary = budget ? thermalBudgetSummary(budget) : undefined;
    const termValue = (termId: string) => {
        onOpenTerm?.(termId);
    };
    return (
        <NukeSection title="Heat budget" icon="graph" className="openfoam-section openfoam-thermal-budget-card">
            <p className="openfoam-hint">
                Boundary heat is positive into a region; a paired interface is counted once for the whole case; a volumetric source is
                positive; and storage contributes −dU/dt. An instantaneous read excludes storage; a time-window balance adds it from two
                compatible inventory writes.
            </p>
            <div className="openfoam-thermal-budget-controls">
                <NukeSelect
                    ariaLabel="Heat budget scope"
                    value={scopeValue}
                    disabled={busy}
                    options={thermalBudgetScopeOptions(regions)}
                    onChange={(value) => onSelectScope?.(parseThermalBudgetScope(value))}
                />
                <NukeSelect
                    ariaLabel="Heat budget evaluation"
                    value={mode}
                    disabled={busy}
                    options={[
                        { value: 'instant', label: 'Instantaneous read' },
                        { value: 'window', label: 'Time-window balance' }
                    ]}
                    onChange={(value) => onSelectMode?.(value === 'window' ? 'window' : 'instant')}
                />
                {mode === 'instant' ? (
                    <NukeSelect
                        ariaLabel="Heat budget write"
                        value={writeId ?? ''}
                        disabled={busy || writeOptions.length === 0}
                        options={writeOptions}
                        onChange={(value) => onSelectWrite?.(value)}
                    />
                ) : (
                    <>
                        <NukeSelect
                            ariaLabel="Heat budget start write"
                            value={fromWriteId ?? ''}
                            disabled={busy || writeOptions.length === 0}
                            options={writeOptions}
                            onChange={(value) => onSelectWindow?.(value, toWriteId ?? value)}
                        />
                        <NukeSelect
                            ariaLabel="Heat budget end write"
                            value={toWriteId ?? ''}
                            disabled={busy || writeOptions.length === 0}
                            options={writeOptions}
                            onChange={(value) => onSelectWindow?.(fromWriteId ?? value, value)}
                        />
                    </>
                )}
            </div>
            {error && (
                <p className="openfoam-status is-error" role="alert">
                    {error}
                </p>
            )}
            {busy && (
                <p className="openfoam-status is-info" role="status">
                    Reading boundary heat and compatible inventories…
                </p>
            )}
            <div className="openfoam-action-row openfoam-thermal-actions">
                <Tooltip
                    content={disabledReason ?? 'Recompute the selected scope and evaluation from attempt-owned measurements.'}
                    position="bottom"
                >
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={disabled}
                        aria-busy={busy}
                        onClick={() => onEvaluate?.()}
                    >
                        Evaluate heat budget
                    </button>
                </Tooltip>
            </div>
            {!disabledReason && !onEvaluate && <p className="openfoam-hint">Heat-budget evaluation is wired by the dashboard.</p>}
            {budget && summary && (
                <div className="openfoam-thermal-evaluation">
                    <div className="openfoam-thermal-verdict" role="status" aria-live="polite">
                        <NukeBadge className={'openfoam-tone-' + summary.tone}>{summary.label}</NukeBadge>
                        <span className="openfoam-hint">{thermalBudgetEvaluationLabel(budget)}</span>
                    </div>
                    <dl className="openfoam-summary-grid openfoam-thermal-budget-summary">
                        <div className="openfoam-summary-row">
                            <dt>Scope</dt>
                            <dd>{budget.scope.kind === 'region' ? budget.scope.region : 'Whole case'}</dd>
                        </div>
                        <div className="openfoam-summary-row">
                            <dt>Contributions</dt>
                            <dd>
                                {budget.totals.contributionsW.state === 'available'
                                    ? formatThermalNumber(budget.totals.contributionsW.valueW) + ' W'
                                    : 'Incomplete · ' + formatThermalNumber(budget.totals.contributionsW.partialValueW) + ' W counted'}
                            </dd>
                        </div>
                        <div className="openfoam-summary-row">
                            <dt>Storage release</dt>
                            <dd>
                                {budget.totals.storageW === undefined
                                    ? '—'
                                    : budget.totals.storageW.state === 'available'
                                      ? formatThermalNumber(budget.totals.storageW.valueW) + ' W'
                                      : 'Unavailable'}
                            </dd>
                        </div>
                        <div className="openfoam-summary-row">
                            <dt>Residual</dt>
                            <dd>
                                {budget.totals.residualW.state === 'available'
                                    ? formatThermalNumber(budget.totals.residualW.valueW) + ' W'
                                    : 'Incomplete'}
                            </dd>
                        </div>
                        <div className="openfoam-summary-row">
                            <dt>Tolerance</dt>
                            <dd>
                                {budget.totals.residualW.toleranceW === undefined
                                    ? '—'
                                    : formatThermalNumber(budget.totals.residualW.toleranceW) + ' W'}
                            </dd>
                        </div>
                        <div className="openfoam-summary-row">
                            <dt>Inventory ΔU</dt>
                            <dd>
                                {budget.totals.inventoryJ?.state === 'available'
                                    ? formatThermalNumber(budget.totals.inventoryJ.deltaJ) + ' J'
                                    : '—'}
                            </dd>
                        </div>
                    </dl>
                    <p className="openfoam-hint">{budget.totals.residualW.detail}</p>
                    <div className="openfoam-table-scroll" tabIndex={0} aria-label="Heat budget terms">
                        <table className="openfoam-table openfoam-thermal-budget-table">
                            <caption className="openfoam-table-caption">Heat-budget terms</caption>
                            <thead>
                                <tr>
                                    <th scope="col">Term</th>
                                    <th scope="col">State</th>
                                    <th scope="col">Signed value</th>
                                    <th scope="col">Region</th>
                                    <th scope="col">Patch</th>
                                    <th scope="col">Counting</th>
                                    <th scope="col">Write or window</th>
                                    <th scope="col">Source</th>
                                </tr>
                            </thead>
                            <tbody>
                                {budget.terms.map((term) => (
                                    <tr key={term.id} className={term.counted ? undefined : 'openfoam-thermal-context-term'}>
                                        <th scope="row">
                                            {onOpenTerm ? (
                                                <Tooltip content={'Open ' + (term.patch ?? term.region ?? term.label)} position="bottom">
                                                    <button
                                                        type="button"
                                                        className="openfoam-thermal-term-link"
                                                        onClick={() => termValue(term.id)}
                                                    >
                                                        {term.label}
                                                    </button>
                                                </Tooltip>
                                            ) : (
                                                term.label
                                            )}
                                        </th>
                                        <td>
                                            <NukeBadge className={'openfoam-tone-' + thermalBudgetTermTone(term)}>{term.state}</NukeBadge>
                                        </td>
                                        <td>{thermalBudgetTermValueLabel(term)}</td>
                                        <td>{term.region ?? '—'}</td>
                                        <td>{term.patch ?? '—'}</td>
                                        <td>{term.counted ? 'Counted' : 'Context'}</td>
                                        <td>{thermalBudgetTermWindowLabel(term)}</td>
                                        <td className="openfoam-thermal-source">
                                            {term.source}
                                            {term.detail ? ' · ' + term.detail : ''}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {budget.gaps.length > 0 && (
                        <div className="openfoam-thermal-gaps" role="note" aria-label="Heat budget gaps">
                            <p className="openfoam-hint">Unavailable gaps ({budget.gaps.length})</p>
                            <ul>
                                {budget.gaps.map((gap) => (
                                    <li key={gap.id}>
                                        <NukeBadge className={gap.blocksResidual ? 'openfoam-tone-warning' : 'openfoam-tone-muted'}>
                                            {gap.label}
                                        </NukeBadge>
                                        <span>{gap.detail}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            )}
            {!budget && !busy && (
                <p className="openfoam-hint">No heat budget yet. Choose a scope and evaluation, then measure the saved attempt.</p>
            )}
        </NukeSection>
    );
}
