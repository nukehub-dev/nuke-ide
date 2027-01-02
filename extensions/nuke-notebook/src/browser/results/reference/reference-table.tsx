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
 * Accessible aligned reference comparison table.
 *
 * Wide layouts show all columns. Compact layouts lead with the coordinate or
 * bin bounds and the active metric, then expose the complete row detail
 * through an explicit Expand table / Collapse table toggle. Values use full
 * binary64 precision; masked cells state their reason and are never zero.
 */

import * as React from '@theia/core/shared/react';
import type { Applied, AppliedGroup, Metric, PlotView, Row } from './reference-types';
import { METRIC_OPTIONS } from './reference-types';
import {
    formatCoordinateLabel,
    formatCoordinateValue,
    formatMaskSummary,
    formatReferenceNumber,
    fullyMaskedMetricExplanation,
    isFiniteReferenceNumber,
    maskReasonLabel,
    maskedRowReason,
    metricHeading,
    metricLabel,
    nextReferenceRowIndex,
    resolveReferenceGroupModel,
    samplingLabel
} from './reference-export';
import './reference-figure.css';

export const REFERENCE_TABLE_COMPACT_WIDTH = 600;
export const REFERENCE_TABLE_MAX_ROWS = 200;

export interface ReferenceTableProps {
    readonly applied: Applied;
    readonly metric: Metric;
    /** Optional frozen applied group; when multi-member, the table shows every applied calculation. */
    readonly group?: AppliedGroup;
    /** Optional plot view used to identify active/visible/uncertainty states for grouped tables. */
    readonly view?: PlotView;
    /** Active row from chart keyboard/pointer inspection; purely a visual alignment. */
    readonly activeRow?: number;
    readonly onRowSelect?: (rowIndex: number) => void;
}

export interface ReferenceTableLayoutPlan {
    readonly compact: boolean;
    readonly expanded: boolean;
    readonly showFullColumns: boolean;
    readonly showExpandedDetails: boolean;
    readonly canExpand: boolean;
}

export function planReferenceTableLayout(width: number | undefined, expanded: boolean): ReferenceTableLayoutPlan {
    const compact = typeof width === 'number' && Number.isFinite(width) && width > 0 && width <= REFERENCE_TABLE_COMPACT_WIDTH;
    const isExpanded = expanded === true;
    return {
        compact,
        expanded: isExpanded,
        showFullColumns: !compact,
        showExpandedDetails: compact && isExpanded,
        canExpand: compact
    };
}

function valueText(value: number | undefined): string {
    return isFiniteReferenceNumber(value) ? formatReferenceNumber(value) : 'unavailable';
}

function suppliedUText(
    series: { readonly absoluteStandardUncertainty?: readonly number[]; readonly values?: readonly number[] },
    rowIndex: number
): string {
    if (!Array.isArray(series.absoluteStandardUncertainty)) {
        return 'not supplied';
    }
    const uncertainty = series.absoluteStandardUncertainty[rowIndex];
    if (!isFiniteReferenceNumber(uncertainty)) {
        return 'not supplied';
    }
    const value = series.values?.[rowIndex];
    if (!isFiniteReferenceNumber(value)) {
        return formatReferenceNumber(uncertainty);
    }
    const lower = value - uncertainty;
    const upper = value + uncertainty;
    if (!Number.isFinite(lower) || !Number.isFinite(upper)) {
        return formatReferenceNumber(uncertainty);
    }
    return `${formatReferenceNumber(uncertainty)} (${formatReferenceNumber(value)} \u00b1 ${formatReferenceNumber(uncertainty)})`;
}

function metricEntryText(applied: Applied, metric: Metric, rowIndex: number): string {
    const entry = applied.rows[rowIndex]?.[metric];
    const reason = maskedRowReason(entry);
    if (reason) {
        return `Masked: ${maskReasonLabel(reason)}`;
    }
    if (entry && entry.value !== null && isFiniteReferenceNumber(entry.value)) {
        return formatReferenceNumber(entry.value);
    }
    return 'unavailable';
}

function maskReasonsText(applied: Applied, rowIndex: number): string {
    const row: Row | undefined = applied.rows[rowIndex];
    if (!row) {
        return '';
    }
    const reasons: string[] = [];
    for (const metric of METRIC_OPTIONS) {
        const reason = maskedRowReason(row[metric]);
        if (reason) {
            reasons.push(`${metricLabel(applied, metric)}: ${maskReasonLabel(reason)}`);
        }
    }
    return reasons.length > 0 ? reasons.join('; ') : 'None';
}

export interface ReferenceTableDetailField {
    readonly label: string;
    readonly value: string;
}

function referenceUnitSuffix(unitValue: string | undefined): string {
    const unit = typeof unitValue === 'string' ? unitValue.trim() : '';
    return unit.length > 0 ? ` (${unit})` : '';
}

export function buildReferenceTableDetailFields(applied: Applied, metric: Metric, rowIndex: number): ReferenceTableDetailField[] {
    const unitSuffix = referenceUnitSuffix(applied.reference.meaning.unit);
    const fields: ReferenceTableDetailField[] = [
        { label: `Reference value${unitSuffix}`, value: valueText(applied.reference.values[rowIndex]) },
        { label: `Reference supplied u${unitSuffix}`, value: suppliedUText(applied.reference, rowIndex) },
        { label: `Calculation value${unitSuffix}`, value: valueText(applied.calculation.values[rowIndex]) },
        { label: `Calculation supplied u${unitSuffix}`, value: suppliedUText(applied.calculation, rowIndex) },
        { label: metricHeading(applied, 'delta'), value: metricEntryText(applied, 'delta', rowIndex) },
        { label: metricLabel(applied, 'relative'), value: metricEntryText(applied, 'relative', rowIndex) },
        { label: metricLabel(applied, 'ratio'), value: metricEntryText(applied, 'ratio', rowIndex) },
        { label: 'Mask reasons', value: maskReasonsText(applied, rowIndex) }
    ];
    void metric;
    return fields;
}

/** Group-aware expanded detail fields; includes every applied member, including hidden ones. */
export function buildReferenceGroupTableDetailFields(
    applied: Applied,
    metric: Metric,
    rowIndex: number,
    group?: AppliedGroup,
    view?: PlotView
): ReferenceTableDetailField[] {
    if (!group) {
        return buildReferenceTableDetailFields(applied, metric, rowIndex);
    }
    const model = resolveReferenceGroupModel(applied, view, group, metric);
    if (!model.multiMember) {
        return buildReferenceTableDetailFields(model.activeApplied, metric, rowIndex);
    }
    const unitSuffix = referenceUnitSuffix(group.reference.meaning.unit);
    const fields: ReferenceTableDetailField[] = [
        { label: `Reference value${unitSuffix}`, value: valueText(model.reference.values[rowIndex]) },
        { label: `Reference supplied u${unitSuffix}`, value: suppliedUText(model.reference, rowIndex) }
    ];
    for (const member of model.members) {
        const label = member.displayLabel;
        const marker = member.active ? ' (active)' : member.visible ? '' : ' (hidden)';
        fields.push({ label: `${label}${marker} value${unitSuffix}`, value: valueText(member.calculation.values[rowIndex]) });
        fields.push({ label: `${label}${marker} supplied u${unitSuffix}`, value: suppliedUText(member.calculation, rowIndex) });
        for (const option of METRIC_OPTIONS) {
            fields.push({
                label: `${label}${marker} ${option === 'delta' ? metricHeading(member.applied, option) : metricLabel(member.applied, option)}`,
                value: metricEntryText(member.applied, option, rowIndex)
            });
        }
        fields.push({ label: `${label}${marker} mask reasons`, value: maskReasonsText(member.applied, rowIndex) });
    }
    fields.push({ label: 'Hidden calculations', value: String(model.hiddenCount) });
    void metric;
    return fields;
}

export function ReferenceTable(props: ReferenceTableProps): React.ReactElement {
    const { applied, metric, activeRow, onRowSelect, group, view } = props;
    const [measuredWidth, setMeasuredWidth] = React.useState<number | undefined>(undefined);
    const [expanded, setExpanded] = React.useState(false);
    const rootRef = React.useRef<HTMLDivElement | null>(null);
    const tableId = `nuke-reference-table-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const groupModel = React.useMemo(
        () => (group ? resolveReferenceGroupModel(applied, view, group, metric) : undefined),
        [applied, group, view, metric]
    );

    React.useEffect(() => {
        const element = rootRef.current;
        if (!element) {
            return undefined;
        }
        const applyWidth = (value: number): void => {
            if (!Number.isFinite(value) || value <= 0) {
                return;
            }
            const bounded = Math.floor(value);
            setMeasuredWidth((previous) => (previous !== undefined && Math.abs(previous - bounded) < 1 ? previous : bounded));
        };
        applyWidth(element.getBoundingClientRect().width);
        if (typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry) {
                applyWidth(entry.contentRect.width);
            }
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    React.useEffect(() => {
        setExpanded(false);
    }, [applied.revision, applied.draftFingerprint, metric, group?.revision, group?.draftFingerprint]);

    const plan = planReferenceTableLayout(measuredWidth, expanded);
    const rowCount = applied.rows.length;
    const shownCount = Math.min(rowCount, REFERENCE_TABLE_MAX_ROWS);
    const shownRows = applied.rows.slice(0, shownCount);
    const shownIndices = shownRows.map((row, shownIndex) => (Number.isFinite(row.index) ? row.index : shownIndex));
    const activeDisplayPosition = activeRow !== undefined ? shownIndices.indexOf(activeRow) : -1;
    const focusDisplayPosition = activeDisplayPosition >= 0 ? activeDisplayPosition : shownIndices.length > 0 ? 0 : -1;
    const focusRowElement = (targetIndex: number): void => {
        const root = rootRef.current;
        if (!root) {
            return;
        }
        const target = root.querySelector(`tr[data-row-index="${targetIndex}"]`) as HTMLElement | null;
        if (target) {
            target.focus({ preventScroll: true });
            const viewport = target.closest('.nuke-reference-table-scroll');
            if (viewport) {
                const rect = target.getBoundingClientRect();
                const bounds = viewport.getBoundingClientRect();
                const top = bounds.top + (viewport.querySelector('thead')?.getBoundingClientRect().height ?? 0);
                if (rect.top < top) {
                    viewport.scrollTop += rect.top - top;
                } else if (rect.bottom > bounds.bottom) {
                    viewport.scrollTop += rect.bottom - bounds.bottom;
                }
            }
        }
    };
    const rowInteractionProps = (index: number, shownIndex: number): React.HTMLAttributes<HTMLTableRowElement> | undefined => {
        if (!onRowSelect) {
            return undefined;
        }
        const active = activeRow === index;
        const handleKeyDown = (event: React.KeyboardEvent<HTMLTableRowElement>): void => {
            if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
                event.preventDefault();
                onRowSelect(index);
                return;
            }
            const nextPosition = nextReferenceRowIndex(shownIndex, event.key, shownIndices.length);
            if (nextPosition === undefined) {
                return;
            }
            event.preventDefault();
            const targetIndex = shownIndices[nextPosition];
            onRowSelect(targetIndex);
            focusRowElement(targetIndex);
        };
        return {
            tabIndex: shownIndex === focusDisplayPosition ? 0 : -1,
            onClick: () => {
                onRowSelect(index);
                focusRowElement(index);
            },
            onKeyDown: handleKeyDown,
            ...(active ? { 'aria-current': 'true' as const } : {})
        };
    };
    if (groupModel?.multiMember) {
        const groupApplied = groupModel.activeApplied;
        const groupRowCount = groupApplied.rows.length;
        const groupShownCount = Math.min(groupRowCount, REFERENCE_TABLE_MAX_ROWS);
        const groupShownRows = groupApplied.rows.slice(0, groupShownCount);
        const groupShownIndices = groupShownRows.map((row, shownIndex) => (Number.isFinite(row.index) ? row.index : shownIndex));
        const groupActiveDisplayPosition = activeRow !== undefined ? groupShownIndices.indexOf(activeRow) : -1;
        const groupFocusDisplayPosition =
            groupActiveDisplayPosition >= 0 ? groupActiveDisplayPosition : groupShownIndices.length > 0 ? 0 : -1;
        const groupRowInteractionProps = (index: number, shownIndex: number): React.HTMLAttributes<HTMLTableRowElement> | undefined => {
            if (!onRowSelect) {
                return undefined;
            }
            const isActive = activeRow === index;
            const handleKeyDown = (event: React.KeyboardEvent<HTMLTableRowElement>): void => {
                if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
                    event.preventDefault();
                    onRowSelect(index);
                    return;
                }
                const nextPosition = nextReferenceRowIndex(shownIndex, event.key, groupShownIndices.length);
                if (nextPosition === undefined) {
                    return;
                }
                event.preventDefault();
                onRowSelect(groupShownIndices[nextPosition]);
                focusRowElement(groupShownIndices[nextPosition]);
            };
            return {
                tabIndex: shownIndex === groupFocusDisplayPosition ? 0 : -1,
                onClick: () => {
                    onRowSelect(index);
                    focusRowElement(index);
                },
                onKeyDown: handleKeyDown,
                ...(isActive ? { 'aria-current': 'true' as const } : {})
            };
        };
        const groupUnitSuffix = groupApplied.reference.meaning.unit ? ` (${groupApplied.reference.meaning.unit})` : '';
        const coordinateHeader = formatCoordinateLabel(groupApplied);
        const activeHeading = metricHeading(groupApplied, metric);
        const activeLabel = groupModel.multiMember ? groupModel.activeMember.displayLabel : 'Calculation';
        const completeMasks = METRIC_OPTIONS.map((option) => fullyMaskedMetricExplanation(groupApplied, option)).filter(
            (entry): entry is string => entry !== undefined
        );
        const groupSummaryText =
            groupRowCount > REFERENCE_TABLE_MAX_ROWS
                ? `Showing the first ${REFERENCE_TABLE_MAX_ROWS} of ${groupRowCount} aligned rows in original order; CSV export includes all ${groupRowCount} rows.`
                : `Showing ${groupRowCount} of ${groupRowCount} aligned rows in original order.`;
        const visibleNames = groupModel.visibleMembers.map((member) => member.displayLabel).join(', ');
        return (
            <div ref={rootRef} className={`nuke-reference-table${plan.compact ? ' nuke-reference-table-compact' : ''}`}>
                <p className="nuke-reference-table-summary" aria-live="polite">
                    {groupSummaryText} Sampling: {samplingLabel(groupApplied.reference.meaning.sampling)}. Active calculation: {activeLabel}
                    . Displayed calculations: {visibleNames || 'none'}. Hidden calculations: {groupModel.hiddenCount}.{' '}
                    {formatMaskSummary(groupApplied)}.
                </p>
                {completeMasks.map((explanation) => (
                    <p key={explanation} className="nuke-reference-table-mask-complete" role="note">
                        {explanation}
                    </p>
                ))}
                {plan.compact && (
                    <div className="nuke-reference-table-compact-bar">
                        <span className="nuke-reference-table-compact-note">
                            {plan.expanded
                                ? 'Showing every aligned field for each row and every applied calculation member.'
                                : `Compact view leads with ${coordinateHeader} and ${activeHeading} for ${activeLabel}.`}
                        </span>
                        {plan.canExpand && (
                            <button
                                type="button"
                                className="nuke-reference-link-button"
                                aria-expanded={plan.expanded}
                                aria-controls={tableId}
                                onClick={() => setExpanded((value) => !value)}
                            >
                                {plan.expanded ? 'Collapse table' : 'Expand table'}
                            </button>
                        )}
                    </div>
                )}
                <div id={tableId} className="nuke-reference-table-scroll" tabIndex={0} role="region" aria-label="Scrollable aligned data">
                    {plan.compact ? (
                        <table className="nuke-reference-table-grid" aria-label="Applied comparison table">
                            <colgroup>
                                <col className="nuke-reference-table-col-coordinate" />
                                <col className="nuke-reference-table-col-metric" />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th scope="col">{coordinateHeader}</th>
                                    <th scope="col">{activeHeading}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {groupShownRows.map((row, shownIndex) => {
                                    const sourceIndex = row.index;
                                    const index = Number.isFinite(sourceIndex) ? sourceIndex : shownIndex;
                                    const isActive = activeRow === index;
                                    return (
                                        <React.Fragment key={`group-compact-row-${index}`}>
                                            <tr
                                                className={`nuke-reference-table-row${isActive ? ' nuke-reference-table-row-active' : ''}`}
                                                data-row-index={index}
                                                {...groupRowInteractionProps(index, shownIndex)}
                                            >
                                                <th scope="row">{formatCoordinateValue(groupApplied, shownIndex)}</th>
                                                <td className="nuke-reference-table-metric-cell">
                                                    {metricEntryText(groupApplied, metric, shownIndex)}
                                                </td>
                                            </tr>
                                            {plan.showExpandedDetails && (
                                                <tr className="nuke-reference-table-detail-row">
                                                    <td colSpan={2}>
                                                        <dl className="nuke-reference-table-detail">
                                                            {buildReferenceGroupTableDetailFields(
                                                                groupApplied,
                                                                metric,
                                                                shownIndex,
                                                                group,
                                                                view
                                                            ).map((field) => (
                                                                <div key={field.label} className="nuke-reference-table-detail-item">
                                                                    <dt>{field.label}</dt>
                                                                    <dd>{field.value}</dd>
                                                                </div>
                                                            ))}
                                                        </dl>
                                                    </td>
                                                </tr>
                                            )}
                                        </React.Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                    ) : (
                        <table className="nuke-reference-table-grid nuke-reference-table-wide" aria-label="Applied comparison table">
                            <colgroup>
                                <col className="nuke-reference-table-col-coordinate" />
                                <col />
                                <col />
                                {groupModel.members.flatMap((member) => [
                                    <col key={`col-${member.ordinal}-v`} />,
                                    <col key={`col-${member.ordinal}-u`} />,
                                    <col key={`col-${member.ordinal}-d`} />,
                                    <col key={`col-${member.ordinal}-r`} />,
                                    <col key={`col-${member.ordinal}-q`} />,
                                    <col key={`col-${member.ordinal}-m`} />
                                ])}
                            </colgroup>
                            <thead>
                                <tr>
                                    <th scope="col">{coordinateHeader}</th>
                                    <th scope="col">Reference{groupUnitSuffix}</th>
                                    <th scope="col">Reference supplied u{groupUnitSuffix}</th>
                                    {groupModel.members.flatMap((member) => {
                                        const label = member.displayLabel;
                                        const deltaLabel = metricHeading(member.applied, 'delta');
                                        const relativeLabel = metricLabel(member.applied, 'relative');
                                        const ratioLabel = metricLabel(member.applied, 'ratio');
                                        return [
                                            <th key={`h-${member.ordinal}-v`} scope="col">
                                                {label}
                                                {member.visible ? '' : ' (hidden)'}
                                                {groupUnitSuffix}
                                            </th>,
                                            <th key={`h-${member.ordinal}-u`} scope="col">
                                                {label} supplied u{groupUnitSuffix}
                                            </th>,
                                            <th key={`h-${member.ordinal}-d`} scope="col">
                                                {label} {deltaLabel}
                                            </th>,
                                            <th key={`h-${member.ordinal}-r`} scope="col">
                                                {label} {relativeLabel}
                                            </th>,
                                            <th key={`h-${member.ordinal}-q`} scope="col">
                                                {label} {ratioLabel}
                                            </th>,
                                            <th key={`h-${member.ordinal}-m`} scope="col">
                                                {label} mask reasons
                                            </th>
                                        ];
                                    })}
                                </tr>
                            </thead>
                            <tbody>
                                {groupShownRows.map((row, shownIndex) => {
                                    const sourceIndex = row.index;
                                    const index = Number.isFinite(sourceIndex) ? sourceIndex : shownIndex;
                                    const isActive = activeRow === index;
                                    return (
                                        <tr
                                            key={`group-wide-row-${index}`}
                                            className={`nuke-reference-table-row${isActive ? ' nuke-reference-table-row-active' : ''}`}
                                            data-row-index={index}
                                            {...groupRowInteractionProps(index, shownIndex)}
                                        >
                                            <th scope="row">{formatCoordinateValue(groupApplied, shownIndex)}</th>
                                            <td>{valueText(groupModel.reference.values[shownIndex])}</td>
                                            <td>{suppliedUText(groupModel.reference, shownIndex)}</td>
                                            {groupModel.members.flatMap((member) => [
                                                <td key={`c-${member.ordinal}-v-${index}`}>
                                                    {valueText(member.calculation.values[shownIndex])}
                                                </td>,
                                                <td key={`c-${member.ordinal}-u-${index}`}>
                                                    {suppliedUText(member.calculation, shownIndex)}
                                                </td>,
                                                <td key={`c-${member.ordinal}-d-${index}`}>
                                                    {metricEntryText(member.applied, 'delta', shownIndex)}
                                                </td>,
                                                <td key={`c-${member.ordinal}-r-${index}`}>
                                                    {metricEntryText(member.applied, 'relative', shownIndex)}
                                                </td>,
                                                <td key={`c-${member.ordinal}-q-${index}`}>
                                                    {metricEntryText(member.applied, 'ratio', shownIndex)}
                                                </td>,
                                                <td key={`c-${member.ordinal}-m-${index}`}>
                                                    {maskReasonsText(member.applied, shownIndex)}
                                                </td>
                                            ])}
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    )}
                </div>
                {groupRowCount === 0 && <p className="nuke-reference-table-empty">No aligned rows are available.</p>}
            </div>
        );
    }

    const unit = applied.reference.meaning.unit;
    const unitSuffix = unit ? ` (${unit})` : '';
    const coordinateHeader = formatCoordinateLabel(applied);
    const deltaLabel = metricHeading(applied, 'delta');
    const relativeLabel = metricLabel(applied, 'relative');
    const ratioLabel = metricLabel(applied, 'ratio');
    const activeHeading = metricHeading(applied, metric);
    const completeMasks = METRIC_OPTIONS.map((option) => fullyMaskedMetricExplanation(applied, option)).filter(
        (entry): entry is string => entry !== undefined
    );
    const summaryText =
        rowCount > REFERENCE_TABLE_MAX_ROWS
            ? `Showing the first ${REFERENCE_TABLE_MAX_ROWS} of ${rowCount} aligned rows in original order; CSV export includes all ${rowCount} rows.`
            : `Showing ${rowCount} of ${rowCount} aligned rows in original order.`;

    return (
        <div ref={rootRef} className={`nuke-reference-table${plan.compact ? ' nuke-reference-table-compact' : ''}`}>
            <p className="nuke-reference-table-summary" aria-live="polite">
                {summaryText} Sampling: {samplingLabel(applied.reference.meaning.sampling)}. {formatMaskSummary(applied)}.
            </p>
            {completeMasks.map((explanation) => (
                <p key={explanation} className="nuke-reference-table-mask-complete" role="note">
                    {explanation}
                </p>
            ))}
            {plan.compact && (
                <div className="nuke-reference-table-compact-bar">
                    <span className="nuke-reference-table-compact-note">
                        {plan.expanded
                            ? 'Showing every aligned field for each row.'
                            : `Compact view leads with ${coordinateHeader} and ${activeHeading}.`}
                    </span>
                    {plan.canExpand && (
                        <button
                            type="button"
                            className="nuke-reference-link-button"
                            aria-expanded={plan.expanded}
                            aria-controls={tableId}
                            onClick={() => setExpanded((value) => !value)}
                        >
                            {plan.expanded ? 'Collapse table' : 'Expand table'}
                        </button>
                    )}
                </div>
            )}
            <div id={tableId} className="nuke-reference-table-scroll" tabIndex={0} role="region" aria-label="Scrollable aligned data">
                {plan.compact ? (
                    <table className="nuke-reference-table-grid" aria-label="Applied comparison table">
                        <colgroup>
                            <col className="nuke-reference-table-col-coordinate" />
                            <col className="nuke-reference-table-col-metric" />
                        </colgroup>
                        <thead>
                            <tr>
                                <th scope="col">{coordinateHeader}</th>
                                <th scope="col">{activeHeading}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shownRows.map((row, shownIndex) => {
                                const sourceIndex = row.index;
                                const index = Number.isFinite(sourceIndex) ? sourceIndex : shownIndex;
                                const active = activeRow === index;
                                return (
                                    <React.Fragment key={`compact-row-${index}`}>
                                        <tr
                                            className={`nuke-reference-table-row${active ? ' nuke-reference-table-row-active' : ''}`}
                                            data-row-index={index}
                                            {...rowInteractionProps(index, shownIndex)}
                                        >
                                            <th scope="row">{formatCoordinateValue(applied, shownIndex)}</th>
                                            <td className="nuke-reference-table-metric-cell">
                                                {metricEntryText(applied, metric, shownIndex)}
                                            </td>
                                        </tr>
                                        {plan.showExpandedDetails && (
                                            <tr className="nuke-reference-table-detail-row">
                                                <td colSpan={2}>
                                                    <dl className="nuke-reference-table-detail">
                                                        {buildReferenceTableDetailFields(applied, metric, shownIndex).map((field) => (
                                                            <div key={field.label} className="nuke-reference-table-detail-item">
                                                                <dt>{field.label}</dt>
                                                                <dd>{field.value}</dd>
                                                            </div>
                                                        ))}
                                                    </dl>
                                                </td>
                                            </tr>
                                        )}
                                    </React.Fragment>
                                );
                            })}
                        </tbody>
                    </table>
                ) : (
                    <table className="nuke-reference-table-grid nuke-reference-table-wide" aria-label="Applied comparison table">
                        <colgroup>
                            <col className="nuke-reference-table-col-coordinate" />
                            <col />
                            <col />
                            <col />
                            <col />
                            <col />
                            <col />
                            <col />
                            <col className="nuke-reference-table-col-reasons" />
                        </colgroup>
                        <thead>
                            <tr>
                                <th scope="col">{coordinateHeader}</th>
                                <th scope="col">Reference{unitSuffix}</th>
                                <th scope="col">Reference supplied u{unitSuffix}</th>
                                <th scope="col">Calculation{unitSuffix}</th>
                                <th scope="col">Calculation supplied u{unitSuffix}</th>
                                <th scope="col">{deltaLabel}</th>
                                <th scope="col">{relativeLabel}</th>
                                <th scope="col">{ratioLabel}</th>
                                <th scope="col">Mask reasons</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shownRows.map((row, shownIndex) => {
                                const sourceIndex = row.index;
                                const index = Number.isFinite(sourceIndex) ? sourceIndex : shownIndex;
                                const active = activeRow === index;
                                return (
                                    <tr
                                        key={`wide-row-${index}`}
                                        className={`nuke-reference-table-row${active ? ' nuke-reference-table-row-active' : ''}`}
                                        data-row-index={index}
                                        {...rowInteractionProps(index, shownIndex)}
                                    >
                                        <th scope="row">{formatCoordinateValue(applied, shownIndex)}</th>
                                        <td>{valueText(applied.reference.values[shownIndex])}</td>
                                        <td>{suppliedUText(applied.reference, shownIndex)}</td>
                                        <td>{valueText(applied.calculation.values[shownIndex])}</td>
                                        <td>{suppliedUText(applied.calculation, shownIndex)}</td>
                                        <td>{metricEntryText(applied, 'delta', shownIndex)}</td>
                                        <td>{metricEntryText(applied, 'relative', shownIndex)}</td>
                                        <td>{metricEntryText(applied, 'ratio', shownIndex)}</td>
                                        <td>{maskReasonsText(applied, shownIndex)}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                )}
            </div>
            {rowCount === 0 && <p className="nuke-reference-table-empty">No aligned rows are available.</p>}
        </div>
    );
}
