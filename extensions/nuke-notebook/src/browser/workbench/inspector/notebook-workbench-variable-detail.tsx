// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Bounded, passive preview for one explicitly inspected kernel variable:
 * scalar text, numeric array heatmap or line plot, and DataFrame table preview
 * with optional numeric-column plot. All data comes from the validated detail
 * DTO; nothing is evaluated or modified here.
 */

import * as React from '@theia/core/shared/react';
import type { InspectedVariableDetail } from '../../../common/nuke-notebook-protocol';
import { arrayValueRange, numericSeriesFromTable, numericValuesFromArray } from './notebook-workbench-variables-model';

const PLOT_WIDTH = 240;
const PLOT_HEIGHT = 84;
const PLOT_PADDING = 8;

function heatColor(value: number | null | undefined, range: { readonly min: number; readonly max: number } | undefined): string {
    if (typeof value !== 'number' || !Number.isFinite(value) || !range) {
        return 'var(--nuke-inspector-muted, #6b7280)';
    }
    if (range.max === range.min) {
        return 'hsl(180, 65%, 52%)';
    }
    const fraction = (value - range.min) / (range.max - range.min);
    const hue = 220 - Math.max(0, Math.min(1, fraction)) * 180;
    return `hsl(${Math.round(hue)}, 68%, 52%)`;
}

function linePlotSegments(values: readonly (number | null)[]): string[][] {
    const finite = values
        .map((value, index) => ({ value, index }))
        .filter((entry) => typeof entry.value === 'number' && Number.isFinite(entry.value));
    if (finite.length === 0) {
        return [];
    }
    const min = Math.min(...finite.map((entry) => entry.value as number));
    const max = Math.max(...finite.map((entry) => entry.value as number));
    const width = PLOT_WIDTH - PLOT_PADDING * 2;
    const height = PLOT_HEIGHT - PLOT_PADDING * 2;
    const denominator = Math.max(1, values.length - 1);
    const segments: string[][] = [];
    let current: string[] = [];
    values.forEach((value, index) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            if (current.length > 0) {
                segments.push(current);
                current = [];
            }
            return;
        }
        const x = PLOT_PADDING + (index / denominator) * width;
        const normalized = max === min ? 0.5 : (value - min) / (max - min);
        const y = PLOT_HEIGHT - PLOT_PADDING - normalized * height;
        current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    });
    if (current.length > 0) {
        segments.push(current);
    }
    return segments;
}

const LinePlot: React.FC<{ readonly label: string; readonly values: readonly (number | null)[] }> = ({ label, values }) => {
    const segments = linePlotSegments(values);
    return (
        <svg
            className="nuke-notebook-workbench-inspector-variable-plot"
            viewBox={`0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`}
            role="img"
            aria-label={`${label} line plot`}
        >
            {segments.map((segment, index) => (
                <polyline
                    key={index}
                    points={segment.join(' ')}
                    fill="none"
                    stroke="var(--theia-focusBorder, #3794ff)"
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                />
            ))}
        </svg>
    );
};

export const WorkbenchVariableDetail: React.FC<{ readonly detail: InspectedVariableDetail }> = ({ detail }) => {
    const [showTablePlot, setShowTablePlot] = React.useState(false);
    React.useEffect(() => {
        setShowTablePlot(false);
    }, [detail]);
    const title = detail.typeName ? `${detail.name} · ${detail.typeName}` : detail.name;
    if (detail.kind === 'value' || detail.kind === 'summary') {
        return (
            <section className="nuke-notebook-workbench-inspector-variable-detail" aria-label={`Variable detail ${detail.name}`}>
                <h4 className="nuke-notebook-workbench-inspector-variable-detail-title">{title}</h4>
                <pre className="nuke-notebook-workbench-inspector-variable-value">{detail.text ?? ''}</pre>
                {detail.truncated && (
                    <p className="nuke-notebook-workbench-inspector-note" role="note">
                        Preview truncated; showing a bounded portion of the value.
                    </p>
                )}
            </section>
        );
    }
    if (detail.kind === 'array') {
        const values = numericValuesFromArray(detail);
        const range = arrayValueRange(values);
        const shape = detail.shape?.join(' × ') ?? '';
        const gridRows = Math.max(0, detail.grid?.length ?? 0);
        const gridCols = gridRows > 0 ? Math.max(0, detail.grid?.[0]?.length ?? 0) : 0;
        const cellWidth = gridCols > 0 ? Math.max(4, Math.min(14, Math.floor(220 / gridCols))) : 10;
        const cellHeight = gridRows > 0 ? Math.max(4, Math.min(14, Math.floor(160 / gridRows))) : 10;
        return (
            <section className="nuke-notebook-workbench-inspector-variable-detail" aria-label={`Variable detail ${detail.name}`}>
                <h4 className="nuke-notebook-workbench-inspector-variable-detail-title">{title}</h4>
                <div className="nuke-notebook-workbench-inspector-variable-detail-meta">
                    <span>Shape ({shape})</span>
                    {detail.dtype && <span>{detail.dtype}</span>}
                    {detail.truncated && <span>Preview truncated</span>}
                </div>
                {detail.grid && gridRows > 0 && gridCols > 0 ? (
                    <div className="nuke-notebook-workbench-inspector-variable-plot-wrap">
                        <svg
                            className="nuke-notebook-workbench-inspector-variable-heatmap"
                            width={gridCols * cellWidth}
                            height={gridRows * cellHeight}
                            viewBox={`0 0 ${gridCols * cellWidth} ${gridRows * cellHeight}`}
                            role="img"
                            aria-label={`Heatmap for ${detail.name}: ${gridRows} rows by ${gridCols} columns`}
                        >
                            {detail.grid.map((row, rowIndex) =>
                                row.map((value, columnIndex) => (
                                    <rect
                                        key={`${rowIndex}:${columnIndex}`}
                                        x={columnIndex * cellWidth}
                                        y={rowIndex * cellHeight}
                                        width={cellWidth}
                                        height={cellHeight}
                                        fill={heatColor(value, range)}
                                        stroke="var(--theia-editor-background, #ffffff)"
                                        strokeWidth="0.5"
                                    />
                                ))
                            )}
                        </svg>
                        {range && (
                            <div className="nuke-notebook-workbench-inspector-variable-legend">
                                <span>{range.min}</span>
                                <span>Heatmap</span>
                                <span>{range.max}</span>
                            </div>
                        )}
                    </div>
                ) : detail.values ? (
                    <>
                        <LinePlot label={detail.name} values={detail.values} />
                        <p className="nuke-notebook-workbench-inspector-variable-detail-meta">
                            {detail.values
                                .slice(0, 8)
                                .map((value) => (value === null ? '—' : String(value)))
                                .join(', ')}
                            {detail.values.length > 8 ? '…' : ''}
                        </p>
                    </>
                ) : (
                    <p className="nuke-notebook-workbench-inspector-note">No bounded numeric preview is available for this array.</p>
                )}
            </section>
        );
    }
    if (detail.kind === 'table') {
        const columns = detail.columns ?? [];
        const rows = detail.rows ?? [];
        const totalRows = detail.totalRows ?? rows.length;
        const totalColumns = detail.totalColumns ?? columns.length;
        const dimensionsTruncated = totalRows > rows.length || totalColumns > columns.length;
        const series = numericSeriesFromTable(detail);
        return (
            <section className="nuke-notebook-workbench-inspector-variable-detail" aria-label={`Variable detail ${detail.name}`}>
                <h4 className="nuke-notebook-workbench-inspector-variable-detail-title">{title}</h4>
                <div className="nuke-notebook-workbench-inspector-variable-detail-meta">
                    <span>
                        {totalRows} × {totalColumns}
                    </span>
                    {detail.truncated && <span>Preview truncated</span>}
                </div>
                <div className="nuke-notebook-workbench-inspector-variable-table-wrap">
                    <table
                        className="nuke-notebook-workbench-inspector-variable-table nuke-notebook-workbench-inspector-variable-dataframe"
                        aria-label={`DataFrame preview for ${detail.name}`}
                    >
                        <thead>
                            <tr>
                                {columns.map((column, index) => (
                                    <th key={`${column}:${index}`} scope="col">
                                        {column}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row, rowIndex) => (
                                <tr key={rowIndex}>
                                    {row.map((cell, cellIndex) => (
                                        <td key={cellIndex}>{cell === null || cell === undefined ? '—' : String(cell)}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {dimensionsTruncated && (
                    <p className="nuke-notebook-workbench-inspector-note" role="note">
                        Showing first {rows.length} of {totalRows} rows and first {columns.length} of {totalColumns} columns.
                    </p>
                )}
                {detail.truncated && !dimensionsTruncated && (
                    <p className="nuke-notebook-workbench-inspector-note" role="note">
                        Preview truncated: long cell or column text is shortened.
                    </p>
                )}
                {series && (
                    <>
                        <button
                            type="button"
                            className="nuke-notebook-workbench-inspector-action"
                            aria-expanded={showTablePlot}
                            aria-label={`Plot ${series.label}`}
                            onClick={() => setShowTablePlot((value) => !value)}
                        >
                            {showTablePlot ? 'Hide plot' : 'Plot'}
                        </button>
                        {showTablePlot && <LinePlot label={`${detail.name} · ${series.label}`} values={series.values} />}
                    </>
                )}
            </section>
        );
    }
    return null;
};
