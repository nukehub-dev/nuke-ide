// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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

/**
 * Result view for the TDS fit dialog: measured/initial/best curves, best
 * parameter deltas, bounded objective history, warnings, and apply-to-copy.
 * Props-only so it can be rendered and tested without the dialog shell.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import type { FitCaseResult, FitParameterResult } from '../../../../common/festim-protocol';
import { FESTIM_CHART_SERIES_COLORS, NativeCsvChart, type FestimChartSeries } from './results-chart';

/** Human label for a fit status. */
export function fitStatusLabel(status: FitCaseResult['status'] | undefined): string {
    switch (status) {
        case 'converged':
            return 'Converged';
        case 'budget-exceeded':
            return 'Budget reached';
        case 'cancelled':
            return 'Cancelled';
        case 'stopped':
            return 'Stopped';
        case 'failed':
            return 'Failed';
        default:
            return 'Not started';
    }
}

/** Format a parameter value with enough significant digits for chemistry. */
export function formatFitValue(value: number | undefined): string {
    if (value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    const magnitude = Math.abs(value);
    if (magnitude !== 0 && (magnitude >= 1e5 || magnitude < 1e-3)) {
        return value.toExponential(4);
    }
    return Number(value.toPrecision(5)).toString();
}

/** Compute a signed relative delta for the parameter table. */
export function formatFitDelta(current: number, best: number): string {
    if (current === 0) {
        return best === 0 ? '0' : 'n/a (zero baseline)';
    }
    const relative = ((best - current) / Math.abs(current)) * 100;
    const sign = relative > 0 ? '+' : '';
    return `${sign}${relative.toFixed(1)}%`;
}

/** Curves for the result chart, in the selected measurement axis. */
export function fitResultChartSeries(result: FitCaseResult): FestimChartSeries[] {
    const series: FestimChartSeries[] = [];
    if (result.measuredCurve !== undefined && result.measuredCurve.length > 0) {
        series.push({
            key: 'measured',
            label: 'Measured',
            points: result.measuredCurve.map((point) => ({ t: point.x, value: point.value }))
        });
    }
    if (result.initialCurve !== undefined && result.initialCurve.length > 0) {
        series.push({
            key: 'initial',
            label: 'Initial',
            color: FESTIM_CHART_SERIES_COLORS[2],
            points: result.initialCurve.map((point) => ({ t: point.x, value: point.value }))
        });
    }
    if (result.bestCurve !== undefined && result.bestCurve.length > 0) {
        series.push({
            key: 'best',
            label: 'Best',
            color: FESTIM_CHART_SERIES_COLORS[1],
            points: result.bestCurve.map((point) => ({ t: point.x, value: point.value }))
        });
    }
    return series;
}

export interface FitResultPanelProps {
    /** Fit result to render (successful or partial). */
    result: FitCaseResult;
    /** Apply the fitted values to a new unsaved copy. */
    onApply?: (values: Record<string, number>) => void;
}

/** Chart + objective history + parameter deltas for one fit result. */
export function FitResultPanel({ result, onApply }: FitResultPanelProps): React.ReactElement {
    const series = fitResultChartSeries(result);
    const xLabel = result.xLabel ?? (result.mode === 'temperature' ? 'T (K)' : 't (s)');
    const fitted = (result.parameters ?? []).filter((entry) => entry.fit);
    const values = Object.fromEntries(fitted.map((entry) => [entry.path, entry.best]));
    const history = result.history ?? [];
    const visibleHistory = history.slice(-40);
    const parameterColumns = fitted.map((entry) => entry.path);
    return (
        <div className="festim-fit-result">
            <div className={`festim-fit-status ${result.success ? 'is-success' : 'is-error'}`} role="status" aria-live="polite">
                <i className={`codicon codicon-${result.success ? 'pass-filled' : 'error'}`} aria-hidden="true" />
                <strong>{fitStatusLabel(result.status)}</strong>
                {result.initialObjective !== undefined && (
                    <span>
                        {result.objective?.toUpperCase() ?? 'RMSE'} {formatFitValue(result.initialObjective)} →{' '}
                        {formatFitValue(result.bestObjective)}
                    </span>
                )}
                {result.elapsedSeconds !== undefined && <span>{result.elapsedSeconds.toFixed(1)} s</span>}
            </div>
            {result.error !== undefined && result.status !== 'cancelled' && (
                <div className="festim-info-banner festim-fit-error" role="alert">
                    <i className="codicon codicon-error" aria-hidden="true" />
                    <div>
                        <strong>Fit did not complete</strong>
                        <p>{result.error}</p>
                        {result.limitation === 'missing-scipy' && (
                            <p className="festim-hint">Install scipy in the selected environment and run the fit again.</p>
                        )}
                    </div>
                </div>
            )}
            {series.length > 0 && (
                <NativeCsvChart
                    series={series}
                    xLabel={xLabel}
                    yLabel={result.mode === 'temperature' ? 'flux (measured vs model)' : 'export value'}
                />
            )}
            {fitted.length > 0 && (
                <div className="festim-fit-parameter-result">
                    <h4>Best parameters</h4>
                    <table className="festim-fit-table">
                        <thead>
                            <tr>
                                <th scope="col">Parameter</th>
                                <th scope="col">Current</th>
                                <th scope="col">Best</th>
                                <th scope="col">Δ</th>
                                <th scope="col">Bounds</th>
                            </tr>
                        </thead>
                        <tbody>
                            {fitted.map((entry: FitParameterResult) => (
                                <tr key={entry.path}>
                                    <td>
                                        <code>{entry.path}</code>
                                    </td>
                                    <td>{formatFitValue(entry.current)}</td>
                                    <td>{formatFitValue(entry.best)}</td>
                                    <td>{formatFitDelta(entry.current, entry.best)}</td>
                                    <td>
                                        {formatFitValue(entry.min)} … {formatFitValue(entry.max)}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {history.length > 0 && (
                <div className="festim-fit-history">
                    <h4>Objective history</h4>
                    <div className="festim-fit-table-scroll">
                        <table className="festim-fit-table">
                            <thead>
                                <tr>
                                    <th scope="col">#</th>
                                    <th scope="col">{result.objective?.toUpperCase() ?? 'Objective'}</th>
                                    {parameterColumns.map((path) => (
                                        <th scope="col" key={path}>
                                            {path}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {visibleHistory.map((point) => (
                                    <tr key={point.iteration}>
                                        <td>{point.iteration}</td>
                                        <td>{formatFitValue(point.objective)}</td>
                                        {parameterColumns.map((path) => (
                                            <td key={path}>{formatFitValue(point.parameters[path])}</td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {history.length > visibleHistory.length && (
                        <p className="festim-hint">
                            Showing the newest {visibleHistory.length} of {history.length} evaluations.
                        </p>
                    )}
                </div>
            )}
            {(result.warnings ?? []).length > 0 && (
                <ul className="festim-fit-warnings">
                    {(result.warnings ?? []).map((warning) => (
                        <li key={warning}>
                            <i className="codicon codicon-warning" aria-hidden="true" /> {warning}
                        </li>
                    ))}
                </ul>
            )}
            {result.artifactDirectory !== undefined && (
                <p className="festim-hint festim-fit-artifacts">
                    Artifacts: <code>{result.artifactDirectory.split(/[\\/]/).filter(Boolean).slice(-2).join('/')}</code> (best, initial,
                    predicted, history, report)
                </p>
            )}
            {onApply !== undefined && fitted.length > 0 && (
                <div className="festim-fit-apply-row">
                    <Tooltip
                        content="Create a new unsaved case with the best values. The active project and its file stay unchanged."
                        position="top"
                    >
                        <button
                            type="button"
                            className="theia-button festim-fit-apply"
                            onClick={() => onApply(values)}
                            disabled={!result.success}
                        >
                            <i className="codicon codicon-copy" aria-hidden="true" />
                            Apply best parameters to a copy
                        </button>
                    </Tooltip>
                </div>
            )}
        </div>
    );
}
