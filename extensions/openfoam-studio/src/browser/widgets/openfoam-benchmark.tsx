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
import type { OpenFOAMBenchmarkDefinition, OpenFOAMBenchmarkEvaluation, OpenFOAMBenchmarkCheck } from '../../common/openfoam-benchmark';
import { OPENFOAM_BENCHMARK_EVIDENCE_LABELS } from '../../common/openfoam-benchmark';
import { benchmarkSamplingLabel, benchmarkVerdictLabel, benchmarkVerdictTone, formatBenchmarkNumber } from './openfoam-benchmark-model';
import './openfoam-benchmark.css';

/** Props for the benchmark library and evaluation card. */
export interface OpenFOAMBenchmarkCardProps {
    /** Versioned definitions available to the active project. */
    definitions: readonly OpenFOAMBenchmarkDefinition[];
    /** Selected definition id; the first definition is used when omitted. */
    selectedId?: string;
    /** Latest evaluation for the selected definition. */
    evaluation?: OpenFOAMBenchmarkEvaluation;
    busy?: boolean;
    error?: string;
    /** Why evaluation is unavailable; shown in the action tooltip. */
    disabledReason?: string;
    onSelect?(id: string): void;
    /** Collect the saved measurement and evaluate it. */
    onEvaluate?(definitionId: string): void;
}

function checkTone(state: OpenFOAMBenchmarkCheck['state']): 'ok' | 'error' | 'muted' {
    return state === 'passed' ? 'ok' : state === 'failed' ? 'error' : 'muted';
}

/**
 * Benchmark library and result card.
 *
 * This is a renderer only. The dashboard resolves a saved attempt's profile,
 * section flow, and gradient, then passes the evaluator result here. The card
 * never starts a solver and never treats a fixture as a solver success.
 */
export function OpenFOAMBenchmarkCard({
    definitions,
    selectedId,
    evaluation,
    busy = false,
    error,
    disabledReason,
    onSelect,
    onEvaluate
}: OpenFOAMBenchmarkCardProps): React.ReactElement {
    const definition = definitions.find((entry) => entry.id === selectedId) ?? definitions[0];
    const disabled = busy || disabledReason !== undefined || !onEvaluate;
    const evaluate = () => {
        if (definition && onEvaluate) {
            onEvaluate(definition.id);
        }
    };
    return (
        <NukeSection title="Benchmark" icon="beaker" className="openfoam-section openfoam-benchmark-card">
            <p className="openfoam-hint">
                Compare one saved attempt with an independent reference. A benchmark is evidence, not a solver assertion: the card names its
                method, assumptions, units, exact write, and limitations.
            </p>
            {definitions.length === 0 ? (
                <NukeEmptyState
                    icon="beaker"
                    title="No benchmark definitions"
                    message="This build does not ship a benchmark definition for the active project."
                />
            ) : (
                <>
                    {definitions.length > 1 && (
                        <NukeSelect
                            ariaLabel="Benchmark definition"
                            value={definition?.id ?? ''}
                            disabled={busy}
                            options={definitions.map((entry) => ({ value: entry.id, label: entry.title }))}
                            onChange={(id) => onSelect?.(id)}
                        />
                    )}
                    {definition && (
                        <div className="openfoam-benchmark-meta">
                            <NukeBadge className="openfoam-tone-muted">
                                {OPENFOAM_BENCHMARK_EVIDENCE_LABELS[definition.evidenceClass]}
                            </NukeBadge>
                            <span className="openfoam-hint">
                                {definition.case.solver} · {definition.case.mesh} · {definition.evaluation.required.join(', ')}
                            </span>
                        </div>
                    )}
                    {definition && (
                        <dl className="openfoam-summary-grid openfoam-benchmark-definition">
                            <div className="openfoam-summary-row">
                                <dt>Reference</dt>
                                <dd>{definition.reference.method}</dd>
                            </div>
                            <div className="openfoam-summary-row">
                                <dt>Equation</dt>
                                <dd>
                                    <code>{definition.reference.equation}</code>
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
                                <dt>Sampling</dt>
                                <dd>{benchmarkSamplingLabel(definition.evaluation.sampling)}</dd>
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
                    Evaluating the saved measurement…
                </p>
            )}
            <div className="openfoam-action-row openfoam-benchmark-actions">
                <Tooltip
                    content={disabledReason ?? 'Read the active attempt at the reviewed write and compare it with the analytic reference.'}
                    position="bottom"
                >
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={disabled || !definition}
                        aria-busy={busy}
                        onClick={evaluate}
                    >
                        Evaluate saved attempt
                    </button>
                </Tooltip>
            </div>
            {!disabledReason && !onEvaluate && <p className="openfoam-hint">Benchmark evaluation is wired by the dashboard.</p>}
            {evaluation && (
                <div className="openfoam-benchmark-evaluation">
                    <div className="openfoam-benchmark-verdict" role="status" aria-live="polite">
                        <NukeBadge className={'openfoam-tone-' + benchmarkVerdictTone(evaluation.verdict)}>
                            {benchmarkVerdictLabel(evaluation.verdict)}
                        </NukeBadge>
                        <span className="openfoam-hint">
                            {evaluation.rows.length} comparison rows
                            {evaluation.write ? ` · write ${evaluation.write.id} (${formatBenchmarkNumber(evaluation.write.value)} s)` : ''}
                        </span>
                    </div>
                    <div className="openfoam-table-scroll" tabIndex={0} aria-label="Benchmark comparison">
                        <table className="openfoam-table openfoam-benchmark-table">
                            <caption className="openfoam-table-caption">
                                {evaluation.benchmarkTitle} at write {evaluation.write?.id ?? '—'}
                            </caption>
                            <thead>
                                <tr>
                                    <th scope="col">Comparison</th>
                                    <th scope="col">Reference</th>
                                    <th scope="col">Measured</th>
                                    <th scope="col">Absolute error</th>
                                    <th scope="col">Relative error</th>
                                    <th scope="col">Result</th>
                                </tr>
                            </thead>
                            <tbody>
                                {evaluation.rows.map((row, index) => (
                                    <tr key={row.quantity + '-' + index}>
                                        <th scope="row">
                                            {row.label}
                                            <span className="openfoam-benchmark-unit">{row.unit}</span>
                                        </th>
                                        <td>{formatBenchmarkNumber(row.reference)}</td>
                                        <td>{formatBenchmarkNumber(row.measured)}</td>
                                        <td>{formatBenchmarkNumber(row.absoluteError)}</td>
                                        <td>{row.relativeError === undefined ? '—' : (row.relativeError * 100).toFixed(3) + '%'}</td>
                                        <td>
                                            <NukeBadge className={'openfoam-tone-' + (row.verdict === 'passed' ? 'ok' : 'error')}>
                                                {row.verdict === 'passed' ? 'Within' : 'Outside'}
                                            </NukeBadge>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {evaluation.checks.length > 0 && (
                        <details className="openfoam-benchmark-details">
                            <summary>Checks and evidence</summary>
                            <ul className="openfoam-benchmark-checks" aria-label="Benchmark checks">
                                {evaluation.checks.map((entry) => (
                                    <li key={entry.id} className={'openfoam-tone-' + checkTone(entry.state)}>
                                        <NukeBadge className={'openfoam-tone-' + checkTone(entry.state)}>{entry.state}</NukeBadge>
                                        <span>
                                            <strong>{entry.label}</strong> {entry.detail}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                    <details className="openfoam-benchmark-details">
                        <summary>Assumptions and limitations</summary>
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
                            {evaluation.provenance.runId ? ' ' + evaluation.provenance.runId : ''}.
                        </p>
                    </details>
                </div>
            )}
            {!evaluation && !busy && definitions.length > 0 && (
                <p className="openfoam-hint">No evaluation yet. The reference is shown above; evaluate a saved attempt to compare it.</p>
            )}
        </NukeSection>
    );
}
