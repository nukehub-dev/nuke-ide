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
 * Results "Derived series" panel: pick run CSV columns, write a bounded
 * expression, preview the curve, and save the named series with the current
 * run's history entry. Saved rows stay visible after a reload with their
 * recorded summary; charting and CSV export need the run artifacts loaded in
 * this dashboard session.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeEmptyState } from 'nuke-essentials/lib/theme/browser/components/nuke-empty-state';
import { NukeFormRow, NukeSection } from 'nuke-essentials/lib/theme/browser/components/nuke-form';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import type { FestimRunHistoryDerivedSeries } from '../../../../common/festim-state-schema';
import { FESTIM_MAX_RUN_DERIVED_SERIES } from '../../../../common/festim-state-schema';
import {
    evaluateDerivedSeries,
    evaluatePersistedDerivedSeries,
    type FestimDerivedPoint,
    type FestimDerivedSeriesEvaluation,
    type FestimDerivedSeriesEvaluationSeries,
    type FestimDerivedSeriesSourceInput,
    type FestimDerivedSourceCandidate
} from './derived-series';
import { formatSummaryNumber } from './results-summary';
import { NativeCsvChart } from './results-chart';

export interface DerivedSeriesPanelProps {
    /** CSV columns loaded from the current run artifacts. */
    sources: readonly FestimDerivedSourceCandidate[];
    /** Series saved with the active recorded run. */
    saved: readonly FestimRunHistoryDerivedSeries[];
    /** True when the loaded artifacts belong to a successful recorded run. */
    editable: boolean;
    /** Save a newly evaluated series; the host assigns the run-level id. */
    onSave: (series: FestimDerivedSeriesEvaluationSeries) => void;
    /** Remove one saved series from the current run entry. */
    onRemove: (id: number) => void;
    /** Download one evaluated series as CSV. */
    onExportCsv: (series: FestimRunHistoryDerivedSeries, points: readonly FestimDerivedPoint[]) => void;
}

/** Build evaluator inputs from the current artifact candidates. */
function sourceInputs(sources: readonly FestimDerivedSourceCandidate[]): FestimDerivedSeriesSourceInput[] {
    return sources.map((source) => ({
        name: source.name,
        ...(source.label !== undefined ? { label: source.label } : {}),
        ...(source.exportId !== undefined ? { exportId: source.exportId } : {}),
        filename: source.filename,
        ...(source.column !== undefined ? { column: source.column } : {}),
        ...(source.unit !== undefined ? { unit: source.unit } : {}),
        csv: source.csv
    }));
}

/** Compact source summary recorded with one series. */
function sourceSummary(series: FestimRunHistoryDerivedSeries): string {
    return series.sources
        .map((source) => {
            const label = source.label ?? source.name;
            return source.column !== undefined && source.column !== label ? `${label} · ${source.column}` : label;
        })
        .join(', ');
}

/** One saved-series row with its recorded summary and current artifact state. */
function SavedDerivedSeriesRow({
    series,
    evaluation,
    editable,
    onRemove,
    onExportCsv
}: {
    series: FestimRunHistoryDerivedSeries;
    evaluation?: FestimDerivedSeriesEvaluation;
    editable: boolean;
    onRemove: (id: number) => void;
    onExportCsv: (series: FestimRunHistoryDerivedSeries, points: readonly FestimDerivedPoint[]) => void;
}): React.ReactElement {
    const evaluated = evaluation?.ok === true ? evaluation.series : undefined;
    const latest = evaluated?.latest ?? series.latest;
    const min = evaluated?.min ?? series.min;
    const max = evaluated?.max ?? series.max;
    const samples = evaluated?.samples ?? series.samples;
    const alignment = evaluated?.alignment ?? series.alignment;
    const unit = evaluated?.unit ?? series.unit;
    const unavailable = evaluation !== undefined && !evaluation.ok ? evaluation.errors[0] : undefined;
    const range = min !== undefined || max !== undefined ? `${formatSummaryNumber(min)}–${formatSummaryNumber(max)}` : '—';
    return (
        <div className="festim-derived-series-row" role="listitem">
            <div className="festim-derived-series-head">
                <strong>{series.name}</strong>
                <span className="festim-derived-series-kind">Derived</span>
                {unit !== undefined && <span className="festim-derived-series-unit">{unit}</span>}
            </div>
            <code className="festim-derived-series-expression" tabIndex={0} aria-label={`Expression for ${series.name}`}>
                {series.expression}
            </code>
            <span className="festim-derived-series-meta">
                latest {formatSummaryNumber(latest)}
                {unit !== undefined ? ` ${unit}` : ''} · range {range} · {samples} sample{samples === 1 ? '' : 's'}
                {alignment !== undefined ? ` · ${alignment}` : ''}
            </span>
            <span className="festim-derived-series-sources">Sources: {sourceSummary(series)}</span>
            {unavailable !== undefined && (
                <p className="festim-hint festim-derived-series-unavailable" role="status">
                    <i className="codicon codicon-warning" aria-hidden="true" /> {unavailable}
                </p>
            )}
            <div className="festim-inline-controls festim-derived-series-actions">
                <Tooltip
                    content={
                        !editable
                            ? 'This artifact set is not linked to a successful recorded run, so the curve cannot be exported or changed.'
                            : evaluated !== undefined
                              ? `Download ${series.name} as a two-column CSV.`
                              : 'Re-run the case or reopen Results with this run’s CSV artifacts to export the curve.'
                    }
                    position="bottom"
                >
                    <button
                        type="button"
                        className="theia-button secondary small festim-derived-series-export"
                        aria-label={`Download ${series.name} as CSV`}
                        disabled={!editable || evaluated === undefined}
                        onClick={() => {
                            if (editable && evaluated !== undefined) {
                                onExportCsv(series, evaluated.points);
                            }
                        }}
                    >
                        <i className="codicon codicon-export" aria-hidden="true" />
                        Download CSV
                    </button>
                </Tooltip>
                <Tooltip
                    content={
                        editable
                            ? `Remove ${series.name} from this run.`
                            : 'Editing is disabled until the current artifacts belong to a successful recorded run.'
                    }
                    position="bottom"
                >
                    <button
                        type="button"
                        className="theia-button secondary small festim-derived-series-remove"
                        aria-label={`Remove ${series.name}`}
                        disabled={!editable}
                        onClick={() => onRemove(series.id)}
                    >
                        <i className="codicon codicon-trash" aria-hidden="true" />
                        Remove
                    </button>
                </Tooltip>
            </div>
        </div>
    );
}

/** Derived-series panel rendered inside the Results tab. */
export function DerivedSeriesPanel({
    sources,
    saved,
    editable,
    onSave,
    onRemove,
    onExportCsv
}: DerivedSeriesPanelProps): React.ReactElement {
    const [open, setOpen] = React.useState(false);
    const [name, setName] = React.useState('Derived 1');
    const [unit, setUnit] = React.useState('');
    const [expression, setExpression] = React.useState('');
    const expressionRef = React.useRef<HTMLInputElement>(null);
    const inputs = React.useMemo(() => sourceInputs(sources), [sources]);
    const preview = React.useMemo<FestimDerivedSeriesEvaluation | undefined>(() => {
        if (expression.trim().length === 0) {
            return undefined;
        }
        return evaluateDerivedSeries({ name, unit, expression, sources: inputs });
    }, [expression, inputs, name, unit]);
    const savedEvaluations = React.useMemo(
        () =>
            saved.map((series) => ({
                series,
                evaluation: editable ? evaluatePersistedDerivedSeries(series, sources) : undefined
            })),
        [editable, saved, sources]
    );
    const canSave = editable && sources.length > 0 && preview !== undefined && preview.ok;
    const previewPoints = preview !== undefined && preview.ok ? preview.series.points : [];

    React.useEffect(() => {
        if (!editable) {
            setOpen(false);
        }
    }, [editable]);

    const openForm = (): void => {
        if (!editable) {
            return;
        }
        setName(`Derived ${saved.length + 1}`);
        setUnit('');
        setExpression('');
        setOpen(true);
    };

    const insertSource = (identifier: string): void => {
        const field = expressionRef.current;
        const start = field?.selectionStart ?? expression.length;
        const end = field?.selectionEnd ?? start;
        const before = expression.slice(0, start);
        const after = expression.slice(end);
        const spaceBefore = before.length > 0 && !/[\s(+\-*/]$/.test(before) ? ' ' : '';
        const spaceAfter = after.length > 0 && !/^[\s)+\-*/,]/.test(after) ? ' ' : '';
        const inserted = `${spaceBefore}${identifier}${spaceAfter}`;
        const next = `${before}${inserted}${after}`;
        setExpression(next);
        const caret = before.length + inserted.length;
        window.requestAnimationFrame(() => {
            const current = expressionRef.current;
            if (current !== null) {
                current.focus();
                current.setSelectionRange(caret, caret);
            }
        });
    };

    const save = (): void => {
        if (!canSave || preview === undefined || !preview.ok) {
            return;
        }
        onSave(preview.series);
        setOpen(false);
        setExpression('');
        setUnit('');
    };

    return (
        <NukeSection title="Combined CSV series" icon="symbol-operator">
            <p className="festim-hint">
                Combine the run&apos;s exported CSV columns into a named series, for example the TDS total desorption flux{' '}
                <code>left_flux + right_flux</code> or a permeation reduction factor <code>no_barrier / barrier</code>. Expressions support{' '}
                <code>+</code>, <code>-</code>, <code>*</code>, <code>/</code>, parentheses, unary minus, <code>abs</code>, <code>min</code>
                , and <code>max</code>. Series are post-processing only and never change <code>model.py</code>.
            </p>
            <div className="festim-derived-series-toolbar">
                <Tooltip
                    content={
                        !editable
                            ? 'Run the case successfully to record its CSV artifacts before adding a derived series.'
                            : sources.length > 0
                              ? 'Name a derived series and combine the loaded CSV columns.'
                              : 'Run the case to load its CSV exports before adding a derived series.'
                    }
                    position="bottom"
                >
                    <button
                        type="button"
                        className="theia-button secondary festim-action-button festim-derived-series-open"
                        onClick={() => (open ? setOpen(false) : openForm())}
                        disabled={!editable || (!open && sources.length === 0)}
                        aria-expanded={open}
                        aria-controls="festim-derived-series-form"
                    >
                        <i className={`codicon codicon-${open ? 'chevron-up' : 'add'}`} aria-hidden="true" />
                        <span className="festim-action-label">{open ? 'Close form' : 'Add series'}</span>
                    </button>
                </Tooltip>
                <span className="festim-hint festim-derived-series-persistence">
                    {editable
                        ? 'Saved with this run’s history entry (run-level). Up to 4 series per run.'
                        : 'The loaded artifacts are not linked to a successful recorded run; saved definitions stay visible and the run report still includes them.'}
                </span>
            </div>
            {open && (
                <form
                    id="festim-derived-series-form"
                    className="festim-derived-series-form"
                    onSubmit={(event) => {
                        event.preventDefault();
                        save();
                    }}
                >
                    <NukeFormRow label="Name" hint="Shown in the chart legend, saved series list, and run report.">
                        <input
                            type="text"
                            className="theia-input festim-derived-series-name"
                            aria-label="Derived series name"
                            value={name}
                            maxLength={80}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </NukeFormRow>
                    <NukeFormRow
                        label="Unit (optional)"
                        hint={
                            preview !== undefined && preview.ok && preview.series.suggestedUnit !== undefined && unit.trim().length === 0
                                ? `Suggested from the sources: ${preview.series.suggestedUnit}.`
                                : 'Same unit for + and -, none for a ratio. Leave blank to use an unambiguous source unit.'
                        }
                    >
                        <input
                            type="text"
                            className="theia-input festim-derived-series-unit"
                            aria-label="Derived series unit"
                            value={unit}
                            maxLength={64}
                            placeholder="particles/m²/s"
                            onChange={(event) => setUnit(event.target.value)}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Expression" hint="Missing columns, divide-by-zero, and non-finite results are reported inline.">
                        <input
                            ref={expressionRef}
                            type="text"
                            className="theia-input festim-derived-series-expression-input"
                            aria-label="Derived series expression"
                            value={expression}
                            maxLength={400}
                            placeholder="left_flux + right_flux"
                            onChange={(event) => setExpression(event.target.value)}
                        />
                    </NukeFormRow>
                    <div className="festim-derived-series-sources" role="group" aria-label="Derived series sources">
                        <span className="festim-derived-series-sources-label">Sources</span>
                        {sources.length === 0 ? (
                            <span className="festim-hint">No CSV artifacts are loaded; run the case first.</span>
                        ) : (
                            sources.map((source) => (
                                <Tooltip
                                    key={source.key}
                                    content={`${source.label} · ${source.filename}${source.column !== undefined ? ` · ${source.column}` : ''}`}
                                    position="top"
                                >
                                    <button
                                        type="button"
                                        className="theia-button secondary small festim-derived-series-source"
                                        onClick={() => insertSource(source.name)}
                                    >
                                        {source.name}
                                    </button>
                                </Tooltip>
                            ))
                        )}
                    </div>
                    {preview !== undefined && !preview.ok && (
                        <div className="festim-info-banner festim-derived-series-errors" role="alert">
                            <i className="codicon codicon-warning" aria-hidden="true" />
                            <div>
                                <strong>The expression cannot be charted</strong>
                                <ul>
                                    {preview.errors.map((error, index) => (
                                        <li key={`error-${index}`}>{error}</li>
                                    ))}
                                </ul>
                            </div>
                        </div>
                    )}
                    {preview !== undefined && preview.ok && previewPoints.length > 1 && (
                        <div className="festim-derived-series-preview">
                            <NativeCsvChart
                                series={[
                                    {
                                        key: 'preview',
                                        label: preview.series.name,
                                        points: previewPoints.map((point) => ({ t: point.t, value: point.y }))
                                    }
                                ]}
                                xLabel="t (s)"
                                yLabel={
                                    preview.series.unit !== undefined
                                        ? `${preview.series.name} (${preview.series.unit})`
                                        : preview.series.name
                                }
                            />
                        </div>
                    )}
                    {preview !== undefined && preview.ok && preview.warnings.length > 0 && (
                        <ul className="festim-hint festim-derived-series-warnings">
                            {preview.warnings.map((warning, index) => (
                                <li key={`warning-${index}`}>{warning}</li>
                            ))}
                        </ul>
                    )}
                    <div className="festim-inline-controls festim-derived-series-form-actions">
                        <button type="button" className="theia-button secondary" onClick={() => setOpen(false)}>
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className="theia-button primary festim-derived-series-save"
                            disabled={!canSave || saved.length >= FESTIM_MAX_RUN_DERIVED_SERIES}
                        >
                            Save series
                        </button>
                    </div>
                    {saved.length >= FESTIM_MAX_RUN_DERIVED_SERIES && (
                        <p className="festim-hint">
                            This run already holds {FESTIM_MAX_RUN_DERIVED_SERIES} derived series. Remove one before saving another.
                        </p>
                    )}
                </form>
            )}
            {savedEvaluations.length > 0 ? (
                <div className="festim-derived-series-list" role="list" aria-label="Saved derived series">
                    {savedEvaluations.map(({ series, evaluation }) => (
                        <SavedDerivedSeriesRow
                            key={series.id}
                            series={series}
                            {...(evaluation !== undefined ? { evaluation } : {})}
                            editable={editable}
                            onRemove={onRemove}
                            onExportCsv={onExportCsv}
                        />
                    ))}
                </div>
            ) : (
                <NukeEmptyState
                    className="festim-derived-series-empty"
                    icon="symbol-operator"
                    title="No derived series"
                    message="Add a series to chart a sum, difference, or ratio of the run's CSV exports."
                    hint={
                        editable
                            ? 'The chart shows the original CSV plus every saved derived series with a legend.'
                            : 'Run the case successfully to record its CSV artifacts, then add a series.'
                    }
                />
            )}
        </NukeSection>
    );
}
