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
// 3. Neither the name of the copyright holder nor the names of its contributors
//    may be used to endorse or promote products derived from this software
//    without specific prior written permission.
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
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildSyntheticBinsApplied, buildSyntheticPointApplied, syntheticPointSeries } from './reference-fixtures.test-support';
import type { Applied, PlotView, Row } from './reference-types';
import {
    buildReferenceChartScene,
    buildReferenceCsv,
    buildReferenceFigureSvg,
    describeReferenceRow,
    estimateReferenceTextWidth,
    REFERENCE_EXPORT_PADDING,
    referenceUncertaintyWording,
    resolveReferenceUncertaintyDisplayState,
    summarizeReferenceGroupUncertaintyOverlap
} from './reference-export';
import { ReferenceFigure } from './reference-figure';
import {
    applyPlotViewScaleChange,
    applyPlotViewUncertaintyIds,
    collectPlotViewSamples,
    defaultPlotView,
    resetInvalidPlotViewScales
} from './reference-scale';

function positiveApplied(
    overrides: {
        readonly referenceU?: readonly number[];
        readonly calculationU?: readonly number[];
        readonly referenceValues?: readonly number[];
        readonly calculationValues?: readonly number[];
    } = {}
): Applied {
    const base = buildSyntheticPointApplied();
    const x = [1, 2, 4, 8];
    const referenceValues = overrides.referenceValues ?? [2, 4, 6, 8];
    const calculationValues = overrides.calculationValues ?? [2.1, 4.1, 6.1, 8.1];
    const reference = syntheticPointSeries('reference', {
        grid: { kind: 'points', x },
        values: referenceValues,
        absoluteStandardUncertainty: overrides.referenceU
    });
    const calculation = syntheticPointSeries('calculation', {
        grid: { kind: 'points', x },
        values: calculationValues,
        ...(overrides.calculationU !== undefined ? { absoluteStandardUncertainty: overrides.calculationU } : {})
    });
    const rows: Row[] = x.map((_value, index) => ({
        index,
        delta: { value: calculationValues[index] - referenceValues[index] },
        relative: { value: (calculationValues[index] - referenceValues[index]) / referenceValues[index] },
        ratio: { value: calculationValues[index] / referenceValues[index] }
    }));
    return { ...base, reference, calculation, rows };
}

function extractSvgTexts(svg: string): string[] {
    return Array.from(svg.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)).map((match) =>
        match[1]
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
    );
}

function renderFigure(
    applied: Applied,
    metric: 'delta' | 'relative' | 'ratio',
    extra: {
        readonly view?: PlotView;
        readonly onViewChange?: (next: PlotView) => void;
    } = {}
): string {
    return renderToStaticMarkup(
        React.createElement(ReferenceFigure, {
            applied,
            metric,
            onMetricChange: vi.fn(),
            ...extra
        })
    );
}

function csvColumn(csv: string, columnName: string): string[] {
    const lines = csv.trimEnd().split('\r\n');
    const header = lines[0].split(',');
    const index = header.indexOf(columnName);
    expect(index).toBeGreaterThanOrEqual(0);
    return lines.slice(1).map((line) => line.split(',')[index]);
}

function legendMarkup(html: string): string {
    const match = /<ul[^>]*class="nuke-reference-legend"[^>]*>([\s\S]*?)<\/ul>/.exec(html);
    return match?.[1] ?? '';
}

const testMeasure = (text: string, fontSize: number): number => text.length * fontSize * 0.62 + 2;

interface LegendTextBox {
    readonly x: number;
    readonly y: number;
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
    readonly fontSize: number;
    readonly fontWeight: number;
    readonly className: string;
    readonly text: string;
}

function legendTextBoxes(svg: string): LegendTextBox[] {
    const legend = /<g class="nuke-reference-export-legend">([\s\S]*?)<\/g>/.exec(svg)?.[1] ?? '';
    return Array.from(
        legend.matchAll(
            /<text x="([^"]+)" y="([^"]+)" font-size="([^"]+)" font-weight="([^"]+)" fill="[^"]+" text-anchor="start" class="([^"]*)">([^<]*)<\/text>/g
        )
    ).map((match) => {
        const x = Number(match[1]);
        const y = Number(match[2]);
        const fontSize = Number(match[3]);
        const fontWeight = Number(match[4]);
        const className = match[5];
        const text = match[6]
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'");
        const measured = estimateReferenceTextWidth(text, fontSize, fontWeight);
        return {
            x,
            y,
            left: x,
            right: x + measured,
            top: y - fontSize,
            bottom: y + fontSize * 0.25,
            fontSize,
            fontWeight,
            className,
            text
        };
    });
}

function assertLegendLayout(svg: string, width: number): LegendTextBox[] {
    const height = Number(/\bheight="([^"]+)"/.exec(svg)?.[1]);
    expect(Number.isFinite(height)).toBe(true);
    expect(height).toBeGreaterThan(0);
    const boxes = legendTextBoxes(svg);
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) {
        expect(box.left).toBeGreaterThanOrEqual(REFERENCE_EXPORT_PADDING - 1e-6);
        expect(box.right).toBeLessThanOrEqual(width - REFERENCE_EXPORT_PADDING + 1e-6);
        expect(box.top).toBeGreaterThanOrEqual(REFERENCE_EXPORT_PADDING - 1e-6);
        expect(box.bottom).toBeLessThanOrEqual(height - REFERENCE_EXPORT_PADDING + 1e-6);
    }
    for (let leftIndex = 0; leftIndex < boxes.length; leftIndex += 1) {
        const left = boxes[leftIndex];
        for (let rightIndex = leftIndex + 1; rightIndex < boxes.length; rightIndex += 1) {
            const right = boxes[rightIndex];
            const horizontalOverlap = left.left < right.right - 1e-6 && right.left < left.right - 1e-6;
            if (!horizontalOverlap) {
                continue;
            }
            const verticalSeparated = left.top >= right.bottom - 1e-6 || right.top >= left.bottom - 1e-6;
            expect(
                verticalSeparated,
                `Legend lines overlap: "${left.text}" (${left.top.toFixed(2)}..${left.bottom.toFixed(2)}) and "${right.text}" (${right.top.toFixed(2)}..${right.bottom.toFixed(2)})`
            ).toBe(true);
        }
    }
    return boxes;
}

describe('Log and symmetric log scales in scene and exports', () => {
    it('renders log10 and symlog at 226, 509 and 1040 px with consistent SVG, labels and provenance', () => {
        const applied = positiveApplied({ referenceU: [0.1, 0.2, 0.3, 0.4] });
        const view: PlotView = {
            ...defaultPlotView(applied, 'ratio'),
            x: { kind: 'log10' },
            overlay: { kind: 'symlog', constant: 1 },
            derived: { kind: 'log10' }
        };
        for (const width of [226, 509, 1040]) {
            const scene = buildReferenceChartScene(applied, 'ratio', { width, view });
            expect(scene.width).toBe(width);
            expect(Number.isFinite(scene.height)).toBe(true);
            expect(scene.scaleRefusal).toBeUndefined();
            expect(scene.scales).toEqual({ x: view.x, overlay: view.overlay, derived: view.derived });
            expect(scene.notes.some((note) => note.includes('X axis scale: log10'))).toBe(true);
            expect(scene.notes.some((note) => note.includes('Overlay y-axis scale: symlog (c=1)'))).toBe(true);
            expect(scene.notes.some((note) => note.includes('Metric y-axis scale: log10'))).toBe(true);
            const xPositions = scene.rows.map((row) => row.xCenter);
            expect(xPositions[1] - xPositions[0]).toBeCloseTo(xPositions[2] - xPositions[1], 5);
            expect(xPositions[2] - xPositions[1]).toBeCloseTo(xPositions[3] - xPositions[2], 5);
            for (const primitive of scene.primitives) {
                if (primitive.kind === 'line') {
                    expect(Number.isFinite(primitive.x1) && Number.isFinite(primitive.y1)).toBe(true);
                    expect(Number.isFinite(primitive.x2) && Number.isFinite(primitive.y2)).toBe(true);
                } else if (primitive.kind === 'marker') {
                    expect(Number.isFinite(primitive.cx) && Number.isFinite(primitive.cy)).toBe(true);
                } else if (primitive.kind === 'path') {
                    expect(primitive.d).not.toMatch(/NaN|Infinity|undefined/);
                } else {
                    expect(Number.isFinite(primitive.x) && Number.isFinite(primitive.y)).toBe(true);
                }
            }
            const texts = scene.primitives.filter((primitive) => primitive.kind === 'text');
            expect(texts.some((primitive) => primitive.kind === 'text' && primitive.text.includes('Time (s) [log10;'))).toBe(true);
            expect(texts.some((primitive) => primitive.kind === 'text' && primitive.text.includes('[symlog c=1]'))).toBe(true);
            expect(scene.ariaLabel).toContain('Axis scales: X log10');
            expect(scene.ariaLabel).toContain('overlay symlog (c=1)');
            expect(scene.ariaLabel).toContain('metric log10');

            const svg = buildReferenceFigureSvg(applied, 'ratio', { width: 760, view });
            expect(svg).not.toMatch(/NaN|Infinity/);
            const svgText = extractSvgTexts(svg).join(' ');
            expect(svgText).toContain('[log10;');
            expect(svgText).toContain('[symlog c=1]');
            expect(svgText).toContain('Axes: X log10');
            expect(svgText).toContain('overlay Y symlog (c=1)');
            expect(svgText).toContain('metric Y log10');
            expect(svgText).toContain('Displayed uncertainty bars: reference on; calculation off.');
            expect(svg).toContain('aria-label="Reference comparison figure:');
        }
    });

    it('transforms bin low and high edges separately on log x and keeps the bar anchor at the projected midpoint', () => {
        const base = buildSyntheticBinsApplied();
        const applied: Applied = {
            ...base,
            reference: { ...base.reference, values: [2, 4, 6], absoluteStandardUncertainty: [0.1, 0.2, 0.3] },
            calculation: { ...base.calculation, values: [2.2, 4.4, 5.6] },
            rows: [
                { index: 0, delta: { value: 0.2 }, relative: { value: 0.1 }, ratio: { value: 1.1 } },
                { index: 1, delta: { value: 0.4 }, relative: { value: 0.1 }, ratio: { value: 1.1 } },
                { index: 2, delta: { value: -0.4 }, relative: { value: -0.06666666666666667 }, ratio: { value: 0.9333333333333333 } }
            ]
        };
        const view: PlotView = { ...defaultPlotView(applied, 'ratio'), x: { kind: 'log10' } };
        const scene = buildReferenceChartScene(applied, 'ratio', { width: 509, view });
        expect(scene.scaleRefusal).toBeUndefined();
        for (const row of scene.rows) {
            expect(row.xHigh).toBeGreaterThan(row.xLow);
            expect(row.xCenter).toBeCloseTo((row.xLow + row.xHigh) / 2, 10);
        }
        expect(scene.rows[1].xHigh - scene.rows[1].xLow).toBeCloseTo(scene.rows[0].xHigh - scene.rows[0].xLow, 5);
        const metricPath = scene.primitives.find((primitive) => primitive.kind === 'path' && primitive.role === 'metric');
        expect(metricPath?.kind === 'path' ? metricPath.d : '').toContain('H');
        expect(metricPath?.kind === 'path' ? metricPath.d : '').toContain('V');
    });

    it('refuses invalid log scale safely, keeps previous view on proposed change and announces reset', () => {
        const applied = buildSyntheticPointApplied();
        const baseView = defaultPlotView(applied, 'delta');
        const proposed = applyPlotViewScaleChange(
            baseView,
            'overlay',
            { kind: 'log10' },
            collectPlotViewSamples(applied, 'delta', baseView)
        );
        expect(proposed.ok).toBe(false);
        expect(proposed.view).toBe(baseView);
        expect(proposed.refusal?.axis).toBe('overlay');
        expect(proposed.refusal?.firstIncompatible).toMatchObject({ series: 'reference', row: 2, value: 0 });
        expect(proposed.refusal?.message).toMatch(/linear or symlog/i);

        const invalidView: PlotView = {
            ...baseView,
            x: { kind: 'log10' },
            overlay: { kind: 'log10' }
        };
        const reset = resetInvalidPlotViewScales(invalidView, collectPlotViewSamples(applied, 'delta', invalidView));
        expect(reset.refusals.length).toBeGreaterThanOrEqual(1);
        expect(reset.view.x).toEqual({ kind: 'linear' });
        expect(reset.view.overlay).toEqual({ kind: 'linear' });

        const scene = buildReferenceChartScene(applied, 'delta', { width: 509, view: invalidView });
        expect(scene.scaleRefusal).toBeDefined();
        expect(scene.scales?.x).toEqual({ kind: 'linear' });
        expect(scene.scales?.overlay).toEqual({ kind: 'linear' });
        expect(scene.notes.some((note) => note.includes('Display kept linear for that axis'))).toBe(true);
        const csv = buildReferenceCsv(applied);
        const svg = buildReferenceFigureSvg(applied, 'delta', { width: 760, view: invalidView });
        expect(svg).not.toMatch(/NaN|Infinity/);

        const html = renderFigure(applied, 'delta', { view: invalidView });
        expect(html).toContain('nuke-reference-scale-reset');
        expect(html).toMatch(/Reset (X|overlay Y) axis to linear/);
        expect(html).toContain('0.000001');
        expect(buildReferenceCsv(applied)).toBe(csv);
    });

    it('renders independent axis controls, symlog constant input and keeps applied values unchanged', () => {
        const applied = buildSyntheticPointApplied();
        const view: PlotView = {
            ...defaultPlotView(applied, 'delta'),
            x: { kind: 'log10' },
            overlay: { kind: 'symlog', constant: 2.5 },
            derived: { kind: 'linear' }
        };
        const html = renderFigure(applied, 'delta', { view });
        expect(html).toContain('aria-label="Axes"');
        expect(html).toContain('aria-label="X scale"');
        expect(html).toContain('aria-label="Overlay Y scale"');
        expect(html).toContain('aria-label="Metric Y scale"');
        expect(html).toContain('aria-label="Symlog constant"');
        expect(html).toContain('value="2.5"');
        expect(html).toContain('nuke-reference-axes-hint');
        expect(html).toContain('recommend linear or symlog');
        expect(html).toContain('0.000001');
        expect(html).toContain('>Log10</option>');
        expect(html).toContain('>Symlog</option>');
        const csv = buildReferenceCsv(applied);
        const svg = buildReferenceFigureSvg(applied, 'delta', { width: 760, view });
        expect(svgTextIncludes(svg, 'symlog c=2.5')).toBe(true);
        renderFigure(applied, 'relative', { view });
        expect(buildReferenceCsv(applied)).toBe(csv);
    });
});

function svgTextIncludes(svg: string, text: string): boolean {
    return extractSvgTexts(svg).some((entry) => entry.includes(text));
}

describe('Supplied uncertainty display', () => {
    it('draws reference and calculation bars independently with distinct styles, caps and domain effects', () => {
        const applied = positiveApplied({
            referenceU: [0.1, 0.2, 0.3, 0.4],
            calculationU: [1, 1, 1, 1]
        });
        const defaultView = defaultPlotView(applied, 'delta');
        expect(defaultView.uncertaintyIds).toEqual(['reference']);
        const defaultScene = buildReferenceChartScene(applied, 'delta', { width: 509, view: defaultView });
        expect(defaultScene.uncertaintyDisplay).toEqual({ reference: true, calculation: false });
        expect(
            defaultScene.primitives.some(
                (primitive) => primitive.kind === 'line' && primitive.role === 'uncertainty' && primitive.series === 'reference'
            )
        ).toBe(true);
        expect(
            defaultScene.primitives.some(
                (primitive) => primitive.kind === 'line' && primitive.role === 'uncertainty' && primitive.series === 'calculation'
            )
        ).toBe(false);
        expect(defaultScene.overlay.yMax).toBeLessThan(9.1);

        const bothView: PlotView = { ...defaultView, uncertaintyIds: ['reference', 'calculation'] };
        const bothScene = buildReferenceChartScene(applied, 'delta', { width: 509, view: bothView });
        expect(bothScene.uncertaintyDisplay).toEqual({ reference: true, calculation: true });
        const calculationBars = bothScene.primitives.filter(
            (primitive): primitive is Extract<(typeof bothScene.primitives)[number], { kind: 'line' }> =>
                primitive.kind === 'line' && primitive.role === 'uncertainty' && primitive.series === 'calculation'
        );
        expect(calculationBars.length).toBeGreaterThanOrEqual(6);
        expect(calculationBars.some((bar) => bar.className.includes('nuke-reference-uncertainty-calculation'))).toBe(true);
        expect(calculationBars.some((bar) => bar.className.includes('nuke-reference-uncertainty-cap-calculation'))).toBe(true);
        expect(calculationBars.some((bar) => bar.dash === '2 2')).toBe(true);
        expect(bothScene.overlay.yMax).toBeGreaterThanOrEqual(9.1);
        const referenceCaps = bothScene.primitives.filter(
            (primitive): primitive is Extract<(typeof bothScene.primitives)[number], { kind: 'line' }> =>
                primitive.kind === 'line' &&
                primitive.role === 'uncertainty' &&
                primitive.series === 'reference' &&
                primitive.className.includes('cap')
        );
        const calculationCaps = bothScene.primitives.filter(
            (primitive): primitive is Extract<(typeof bothScene.primitives)[number], { kind: 'line' }> =>
                primitive.kind === 'line' &&
                primitive.role === 'uncertainty' &&
                primitive.series === 'calculation' &&
                primitive.className.includes('cap')
        );
        expect(referenceCaps.length).toBeGreaterThanOrEqual(4);
        expect(calculationCaps.length).toBeGreaterThanOrEqual(4);
        expect(Math.abs(calculationCaps[0].x2 - calculationCaps[0].x1)).toBeGreaterThan(
            Math.abs(referenceCaps[0].x2 - referenceCaps[0].x1)
        );
        expect(bothScene.rows.map((row) => row.xCenter)).toEqual(defaultScene.rows.map((row) => row.xCenter));

        const hiddenView: PlotView = { ...defaultView, uncertaintyIds: [] };
        const hiddenScene = buildReferenceChartScene(applied, 'delta', { width: 509, view: hiddenView });
        expect(hiddenScene.primitives.some((primitive) => primitive.kind === 'line' && primitive.role === 'uncertainty')).toBe(false);
        expect(hiddenScene.overlay.yMax).toBeLessThan(9.1);
        expect(csvColumn(buildReferenceCsv(applied), 'calculation_u')).toEqual(['1', '1', '1', '1']);
        expect(csvColumn(buildReferenceCsv(applied), 'reference_u')).toEqual(['0.1', '0.2', '0.3', '0.4']);

        const svg = buildReferenceFigureSvg(applied, 'delta', { width: 760, view: bothView });
        expect(svg).toContain('nuke-reference-uncertainty-calculation');
        expect(svg).toContain('stroke-dasharray="2 2"');
        expect(svg).toContain('Displayed uncertainty bars: reference on; calculation on.');
        const svgDefault = buildReferenceFigureSvg(applied, 'delta', { width: 760, view: defaultView });
        expect(svgDefault).toContain('Displayed uncertainty bars: reference on; calculation off.');
        expect(svgDefault).not.toContain('nuke-reference-uncertainty-calculation');
    });

    it('refuses enabling uncertainty bars that cross zero on a log axis while keeping the previous view', () => {
        const applied = positiveApplied({ referenceU: [0.1, 0.2, 0.3, 0.4], calculationU: [0.5, 2, 0.5, 0.5] });
        const current: PlotView = {
            ...defaultPlotView(applied, 'delta'),
            overlay: { kind: 'log10' },
            uncertaintyIds: ['reference']
        };
        expect(applyPlotViewUncertaintyIds(current, ['reference', 'calculation'], applied, 'delta').ok).toBe(true);
        const crossing: Applied = {
            ...applied,
            calculation: { ...applied.calculation, absoluteStandardUncertainty: [0.5, 4.1, 0.5, 0.5] }
        };
        const refused = applyPlotViewUncertaintyIds(current, ['reference', 'calculation'], crossing, 'delta');
        expect(refused.ok).toBe(false);
        expect(refused.view).toBe(current);
        expect(refused.refusal?.axis).toBe('overlay');
        expect(refused.refusal?.firstIncompatible).toMatchObject({
            axis: 'overlay',
            series: 'calculation',
            row: 2,
            role: 'lower-endpoint',
            value: 0
        });
        expect(refused.refusal?.message).toMatch(/linear or symlog/i);
        // Turning the reference bars off is valid because the remaining endpoints stay positive.
        expect(applyPlotViewUncertaintyIds(current, [], applied, 'delta').ok).toBe(true);
    });

    it('shows zero supplied uncertainty as available, missing as unavailable and ±u in readout/table', () => {
        const withZero = positiveApplied({
            referenceU: [0, 0.2, 0.3, 0.4],
            calculationU: [0, 0.1, 0.2, 0.3]
        });
        const html = renderFigure(withZero, 'delta');
        expect(html).toContain('aria-label="Reference uncertainty bars"');
        expect(html).toContain('aria-label="Calculation uncertainty bars"');
        expect(html).toContain('Isolate reference uncertainty bars');
        expect(html).toContain('Isolate calculation uncertainty bars');
        expect(html).toContain('Reference uncertainty bars');
        expect(html).toContain('Calculation supplied uncertainty values appear in the table and CSV only.');
        expect(html).not.toContain('unavailable: no supplied absolute standard uncertainty');

        const bothView: PlotView = { ...defaultPlotView(withZero, 'delta'), uncertaintyIds: ['reference', 'calculation'] };
        const bothHtml = renderFigure(withZero, 'delta', { view: bothView });
        expect(bothHtml).toContain('Calculation supplied absolute standard uncertainty');
        expect(bothHtml).toContain('bars overlap at 3 row(s)');
        expect(bothHtml).toContain('Calculation uncertainty bars');

        const readout = describeReferenceRow(withZero, 'delta', 0);
        expect(readout.text).toContain('supplied u 0 V');
        expect(readout.text).toContain('y \u00b1 u');
        expect(readout.text).toContain('\u00b1');
        const calcReadout = describeReferenceRow(withZero, 'delta', 1);
        expect(calcReadout.text).toContain('Calculation 4.1 V (supplied u 0.1 V');
        expect(calcReadout.text).toContain('\u00b1');

        const tableHtml = renderFigure(withZero, 'delta');
        expect(tableHtml).toContain('\u00b1');
        expect(tableHtml).toContain('0 (2 \u00b1 0)');
        expect(csvColumn(buildReferenceCsv(withZero), 'reference_u')[0]).toBe('0');
        expect(csvColumn(buildReferenceCsv(withZero), 'calculation_u')[0]).toBe('0');

        const withMissingCalc = positiveApplied({ referenceU: [0.1, 0.2, 0.3, 0.4] });
        const missingHtml = renderFigure(withMissingCalc, 'delta');
        expect(missingHtml).toContain('unavailable: no supplied absolute standard uncertainty');
        expect(missingHtml).toContain('aria-label="Calculation uncertainty bars"');
        const disabledCalc = /<input[^>]*aria-label="Calculation uncertainty bars"[^>]*disabled=""/.test(missingHtml);
        expect(disabledCalc).toBe(true);
        const noUApplied = positiveApplied({ referenceU: undefined, calculationU: undefined });
        const noneReadout = describeReferenceRow(noUApplied, 'delta', 0);
        expect(noneReadout.text).toContain('(no supplied u)');
        expect(noneReadout.text).not.toContain('supplied u 0');

        const zeroReadout = describeReferenceRow(withZero, 'delta', 0);
        expect(zeroReadout.text).toContain('Reference 2 V (supplied u 0 V; y \u00b1 u 2 V \u00b1 0 V)');
        expect(zeroReadout.text).toContain('Calculation 2.1 V (supplied u 0 V; y \u00b1 u 2.1 V \u00b1 0 V)');
        expect(zeroReadout.text).not.toMatch(/\(supplied u[^()]*\(supplied u/);

        const nonzeroReadout = describeReferenceRow(
            positiveApplied({ referenceU: [0.1, 0.2, 0.3, 0.4], calculationU: [0.05, 0.06, 0.07, 0.08] }),
            'delta',
            0
        );
        expect(nonzeroReadout.text).toContain('Reference 2 V (supplied u 0.1 V; y \u00b1 u 2 V \u00b1 0.1 V)');
        expect(nonzeroReadout.text).toContain('Calculation 2.1 V (supplied u 0.05 V; y \u00b1 u 2.1 V \u00b1 0.05 V)');
        expect(nonzeroReadout.text).not.toMatch(/\(supplied u[^()]*\(supplied u/);

        const missingReadout = describeReferenceRow(positiveApplied({ referenceU: undefined, calculationU: undefined }), 'delta', 0);
        expect(missingReadout.text).toContain('Reference 2 V (no supplied u)');
        expect(missingReadout.text).toContain('Calculation 2.1 V (no supplied u)');
        expect(missingReadout.text).not.toContain('supplied u 0');
    });

    it('refuses log bars crossing zero, keeps previous view and preserves hidden bars in CSV', () => {
        const applied = positiveApplied({ referenceU: [0.2, 4, 0.2, 0.2], calculationU: [0.1, 0.1, 0.1, 0.1] });
        const current: PlotView = { ...defaultPlotView(applied, 'delta'), uncertaintyIds: ['reference'] };
        const samples = collectPlotViewSamples(applied, 'delta', current);
        const change = applyPlotViewScaleChange(current, 'overlay', { kind: 'log10' }, samples);
        expect(change.ok).toBe(false);
        expect(change.view).toBe(current);
        expect(change.refusal?.firstIncompatible).toMatchObject({
            axis: 'overlay',
            series: 'reference',
            row: 2,
            role: 'lower-endpoint',
            value: 0
        });

        const hiddenBars: PlotView = { ...defaultPlotView(applied, 'delta'), overlay: { kind: 'log10' }, uncertaintyIds: [] };
        expect(resetInvalidPlotViewScales(hiddenBars, collectPlotViewSamples(applied, 'delta', hiddenBars)).refusals).toHaveLength(0);
        const csv = buildReferenceCsv(applied);
        expect(csvColumn(csv, 'reference_u')[1]).toBe('4');
        expect(csvColumn(csv, 'calculation_u')[1]).toBe('0.1');

        const crossZeroApplied = positiveApplied({ referenceU: [0.2, 0.2, 0.2, 0.2], calculationU: [0.1, 0.1, 0.1, 0.1] });
        const logView: PlotView = {
            ...defaultPlotView(crossZeroApplied, 'delta'),
            overlay: { kind: 'log10' },
            uncertaintyIds: ['reference', 'calculation']
        };
        // Overlay values are positive, endpoints positive except none here; the view is valid.
        expect(resetInvalidPlotViewScales(logView, collectPlotViewSamples(crossZeroApplied, 'delta', logView)).refusals).toHaveLength(0);
    });

    it('never propagates uncertainty to derived metrics and keeps ratio domains and values intact', () => {
        const applied = positiveApplied({ referenceU: [0.1, 0.2, 0.3, 0.4], calculationU: [0.5, 0.6, 0.7, 0.8] });
        const bothView: PlotView = { ...defaultPlotView(applied, 'ratio'), uncertaintyIds: ['reference', 'calculation'] };
        const hiddenView: PlotView = { ...defaultPlotView(applied, 'ratio'), uncertaintyIds: [] };
        const sceneBoth = buildReferenceChartScene(applied, 'ratio', { width: 509, view: bothView });
        const sceneHidden = buildReferenceChartScene(applied, 'ratio', { width: 509, view: hiddenView });
        expect(sceneBoth.metric.yMin).toBeCloseTo(sceneHidden.metric.yMin, 12);
        expect(sceneBoth.metric.yMax).toBeCloseTo(sceneHidden.metric.yMax, 12);
        expect(
            sceneBoth.primitives.some(
                (primitive) => primitive.panel === 'metric' && primitive.kind === 'line' && primitive.role === 'uncertainty'
            )
        ).toBe(false);
        expect(
            sceneBoth.primitives.some(
                (primitive) =>
                    primitive.panel === 'metric' &&
                    (primitive.kind === 'path' || primitive.kind === 'line') &&
                    primitive.series === 'calculation' &&
                    primitive.role === 'uncertainty'
            )
        ).toBe(false);
        expect(sceneBoth.rows.map((row) => row.metricY)).toEqual(sceneHidden.rows.map((row) => row.metricY));
        const csv = buildReferenceCsv(applied);
        expect(csvColumn(csv, 'ratio')).toEqual(applied.rows.map((row) => String(row.ratio.value)).map((value) => value));
    });

    it('keeps nonfinite uncertainty endpoints and extreme values safe without NaN or Infinity', () => {
        const base = positiveApplied({ referenceU: [0.1, 0.2, 0.3, 0.4], calculationU: [0.1, 0.1, 0.1, 0.1] });
        const extreme: Applied = {
            ...base,
            reference: {
                ...base.reference,
                values: [Number.MAX_VALUE, 2, 4, 8],
                absoluteStandardUncertainty: [Number.MAX_VALUE, 0, 0, 0]
            },
            calculation: {
                ...base.calculation,
                values: [Number.MAX_VALUE, 4.1, 6.1, 8.1],
                absoluteStandardUncertainty: [Number.MAX_VALUE, 0, 0, 0]
            },
            rows: base.rows.map((row, index) =>
                index === 0
                    ? {
                          index,
                          delta: { value: 0 },
                          relative: { value: 0 },
                          ratio: { value: 1 }
                      }
                    : row
            )
        };
        const linearView: PlotView = { ...defaultPlotView(extreme, 'delta'), uncertaintyIds: ['reference', 'calculation'] };
        const linearScene = buildReferenceChartScene(extreme, 'delta', { width: 509, view: linearView });
        for (const primitive of linearScene.primitives) {
            if (primitive.kind === 'line') {
                expect(
                    Number.isFinite(primitive.x1) &&
                        Number.isFinite(primitive.y1) &&
                        Number.isFinite(primitive.x2) &&
                        Number.isFinite(primitive.y2)
                ).toBe(true);
            } else if (primitive.kind === 'marker') {
                expect(Number.isFinite(primitive.cx) && Number.isFinite(primitive.cy)).toBe(true);
            } else if (primitive.kind === 'path') {
                expect(primitive.d).not.toMatch(/NaN|Infinity|undefined/);
            } else {
                expect(Number.isFinite(primitive.x) && Number.isFinite(primitive.y)).toBe(true);
            }
        }
        const svg = buildReferenceFigureSvg(extreme, 'delta', { width: 760, view: linearView });
        expect(svg).not.toMatch(/NaN|Infinity/);

        const positiveExtreme = positiveApplied({
            referenceValues: [Number.MAX_VALUE, 2, 4, 8],
            calculationValues: [Number.MAX_VALUE, 4.1, 6.1, 8.1],
            referenceU: [0, 0, 0, 0]
        });
        const logView: PlotView = {
            ...defaultPlotView(positiveExtreme, 'delta'),
            x: { kind: 'log10' },
            overlay: { kind: 'symlog', constant: 1 }
        };
        const logScene = buildReferenceChartScene(positiveExtreme, 'delta', { width: 509, view: logView });
        expect(logScene.scaleRefusal).toBeUndefined();
        expect(
            logScene.primitives.every((primitive) =>
                primitive.kind === 'line'
                    ? [primitive.x1, primitive.y1, primitive.x2, primitive.y2].every(Number.isFinite)
                    : primitive.kind === 'marker'
                      ? [primitive.cx, primitive.cy, primitive.size].every(Number.isFinite)
                      : primitive.kind === 'text'
                        ? [primitive.x, primitive.y].every(Number.isFinite)
                        : !/NaN|Infinity|undefined/.test(primitive.d)
            )
        ).toBe(true);
        expect(buildReferenceFigureSvg(positiveExtreme, 'delta', { width: 760, view: logView })).not.toMatch(/NaN|Infinity/);
    });

    it('contains forced-colors rules with distinct reference and calculation uncertainty styles', () => {
        const css = fs.readFileSync(path.resolve(__dirname, 'reference-figure.css'), 'utf8');
        const forcedColorsBlock = css.slice(css.indexOf('@media (forced-colors: active)'));
        expect(forcedColorsBlock).toContain('.nuke-reference-uncertainty-reference');
        expect(forcedColorsBlock).toContain('.nuke-reference-uncertainty-calculation');
        expect(forcedColorsBlock).toContain('CanvasText');
        expect(forcedColorsBlock).toContain('Highlight');
        expect(forcedColorsBlock).toMatch(/stroke-dasharray:\s*2 2/);
        expect(css).toContain('.nuke-reference-axes');
        expect(css).toContain('.nuke-reference-uncertainty-controls');
        expect(css).toContain('.nuke-reference-uncertainty-swatch-calculation');
        expect(css).toMatch(/\.nuke-reference-symlog-constant input:focus-visible/);
    });
});

describe('Scale and uncertainty regression coverage', () => {
    it('applies the near-unity ratio minimum span before log10 and symlog planning', () => {
        const base = buildSyntheticPointApplied();
        const count = 40;
        const x = Array.from({ length: count }, (_, index) => index);
        const ratioValues = Array.from({ length: count }, (_, index) => 1 + ((index % 3) - 1) * 1e-16);
        const rows: Row[] = ratioValues.map((ratio, index) => ({
            index,
            delta: { value: 1 },
            relative: { value: 0 },
            ratio: { value: ratio }
        }));
        const applied: Applied = {
            ...base,
            reference: {
                ...base.reference,
                grid: { kind: 'points', x },
                values: Array.from({ length: count }, () => 2),
                absoluteStandardUncertainty: undefined
            },
            calculation: {
                ...base.calculation,
                grid: { kind: 'points', x },
                values: ratioValues.map((ratio) => 2 * ratio),
                absoluteStandardUncertainty: undefined
            },
            rows
        };
        for (const derived of [{ kind: 'log10' as const }, { kind: 'symlog' as const, constant: 1 }]) {
            const view: PlotView = { ...defaultPlotView(applied, 'ratio'), derived };
            const scene = buildReferenceChartScene(applied, 'ratio', { width: 509, view });
            expect(scene.scaleRefusal).toBeUndefined();
            expect(scene.scales?.derived).toEqual(derived);
            const span = scene.metric.yMax - scene.metric.yMin;
            expect(span).toBeGreaterThanOrEqual(0.1 - 1e-12);
            expect(span).toBeLessThan(0.11);
            expect(scene.notes.some((note) => note.includes('minimum span of 0.1'))).toBe(true);
            const metricMarkers = scene.primitives.filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'marker' }> =>
                    primitive.kind === 'marker' && primitive.role === 'metric'
            );
            expect(metricMarkers).toHaveLength(count);
            const markerYs = metricMarkers.map((marker) => marker.cy);
            const metricPanelHeight = Math.max(1, scene.metric.bottom - scene.metric.top);
            const noiseFraction = (Math.max(...markerYs) - Math.min(...markerYs)) / metricPanelHeight;
            expect(noiseFraction).toBeLessThan(0.01);
            const svg = buildReferenceFigureSvg(applied, 'ratio', { width: 760, view });
            expect(svg).not.toMatch(/NaN|Infinity/);
            expect(svg).toContain('minimum span of 0.1');
            expect(svg).not.toContain('0.9999999999999998');
        }
    });

    it('keeps measured y-axis tick labels inside the chart at 226, 509, 1040 px and in exported SVG', () => {
        const symlogApplied = positiveApplied({
            referenceValues: [1e-8, 1e-8, 1e8, 1e8],
            calculationValues: [2e-8, 2e-8, 2e8, 2e8],
            referenceU: [0, 0, 0, 0]
        });
        const symlogView: PlotView = { ...defaultPlotView(symlogApplied, 'delta'), overlay: { kind: 'symlog', constant: 1 } };
        const linearTiny = positiveApplied({
            referenceValues: [0, 1e-7, 2e-7, 3e-7],
            calculationValues: [0.5e-7, 1.5e-7, 2.5e-7, 3.5e-7],
            referenceU: [0, 0, 0, 0]
        });
        const cases: readonly { readonly applied: Applied; readonly view?: PlotView }[] = [
            { applied: symlogApplied, view: symlogView },
            { applied: linearTiny }
        ];
        for (const entry of cases) {
            for (const width of [226, 509, 1040]) {
                const scene = buildReferenceChartScene(entry.applied, 'delta', {
                    width,
                    ...(entry.view ? { view: entry.view } : {}),
                    measureText: testMeasure
                });
                expect(scene.scaleRefusal).toBeUndefined();
                const yTicks = scene.primitives.filter(
                    (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'text' }> =>
                        primitive.kind === 'text' && primitive.anchor === 'end' && primitive.className.includes('nuke-reference-svg-tick')
                );
                expect(yTicks.length).toBeGreaterThan(0);
                for (const tick of yTicks) {
                    const tickWidth = testMeasure(tick.text, tick.fontSize);
                    expect(Number.isFinite(tick.x)).toBe(true);
                    expect(tick.x).toBeGreaterThanOrEqual(0);
                    expect(tick.x).toBeLessThanOrEqual(width);
                    expect(tick.x - tickWidth).toBeGreaterThanOrEqual(-1e-6);
                }
                const xTicks = scene.primitives.filter(
                    (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'text' }> =>
                        primitive.kind === 'text' && primitive.className.includes('nuke-reference-svg-xtick')
                );
                for (const tick of xTicks) {
                    const tickWidth = testMeasure(tick.text, tick.fontSize);
                    const left = tick.anchor === 'middle' ? tick.x - tickWidth / 2 : tick.anchor === 'end' ? tick.x - tickWidth : tick.x;
                    expect(left).toBeGreaterThanOrEqual(-1e-6);
                    expect(left + tickWidth).toBeLessThanOrEqual(width + 1e-6);
                }
            }
        }
        const measure = testMeasure;
        const svg = buildReferenceFigureSvg(symlogApplied, 'delta', {
            width: 760,
            view: symlogView,
            measureText: measure
        });
        const yTickRegex =
            /<text x="([^"]+)" y="[^"]+" font-size="([^"]+)" font-weight="[^"]+" fill="[^"]+" text-anchor="end" class="[^"]*nuke-reference-svg-tick[^"]*">([^<]*)<\/text>/g;
        let count = 0;
        for (const match of svg.matchAll(yTickRegex)) {
            count += 1;
            const x = Number(match[1]);
            const fontSize = Number(match[2]);
            const label = match[3]
                .replace(/&amp;/g, '&')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&quot;/g, '"')
                .replace(/&apos;/g, "'");
            expect(x).toBeGreaterThanOrEqual(0);
            expect(x).toBeLessThanOrEqual(760);
            expect(x - measure(label, fontSize)).toBeGreaterThanOrEqual(-1e-6);
        }
        expect(count).toBeGreaterThan(0);
    });

    it('reports uncertainty display states consistently for hidden series, group CSV views and zero-only bars', () => {
        const applied = positiveApplied({ referenceU: [0.1, 0.2, 0.3, 0.4], calculationU: [0.2, 0.3, 0.4, 0.5] });
        const hiddenView: PlotView = {
            ...defaultPlotView(applied, 'delta'),
            uncertaintyIds: ['reference', 'calculation'],
            visibleIds: ['reference']
        };
        expect(resolveReferenceUncertaintyDisplayState(applied, hiddenView).calculation.state).toBe('hidden');
        const hiddenScene = buildReferenceChartScene(applied, 'delta', { width: 509, view: hiddenView });
        expect(hiddenScene.uncertaintyDisplay).toEqual({ reference: true, calculation: false });
        expect(
            hiddenScene.primitives.some(
                (primitive) => primitive.kind === 'line' && primitive.role === 'uncertainty' && primitive.series === 'calculation'
            )
        ).toBe(false);
        const hiddenWording = referenceUncertaintyWording(applied, hiddenView);
        expect(hiddenWording).toContain('Calculation series is hidden');
        expect(hiddenWording).not.toContain('Calculation supplied absolute standard uncertainty');
        expect(summarizeReferenceGroupUncertaintyOverlap(applied, undefined, hiddenView)).toEqual({
            displayedIds: ['reference'],
            overlappingRows: 0,
            bothDisplayed: false
        });
        const hiddenCsv = buildReferenceCsv(applied, hiddenView);
        expect(hiddenCsv).toContain('reference on; calculation hidden (bars not drawn).');
        expect(hiddenCsv).toContain('Visible series: reference shown; calculation hidden.');
        expect(hiddenCsv).not.toContain('calculation on');
        const hiddenHtml = renderFigure(applied, 'delta', { view: hiddenView });
        expect(hiddenHtml).not.toContain('bars overlap at');
        expect(hiddenHtml).toContain('Calculation series is hidden');
        expect(legendMarkup(hiddenHtml)).not.toContain('Calculation uncertainty bars');

        const zeroApplied = positiveApplied({ referenceU: [0, 0, 0, 0], calculationU: [0, 0, 0, 0] });
        const zeroView: PlotView = {
            ...defaultPlotView(zeroApplied, 'delta'),
            uncertaintyIds: ['reference', 'calculation']
        };
        const zeroScene = buildReferenceChartScene(zeroApplied, 'delta', { width: 509, view: zeroView });
        expect(zeroScene.uncertaintyDisplay).toEqual({ reference: false, calculation: false });
        expect(zeroScene.primitives.some((primitive) => primitive.kind === 'line' && primitive.role === 'uncertainty')).toBe(false);
        expect(resolveReferenceUncertaintyDisplayState(zeroApplied, zeroView)).toMatchObject({
            reference: { state: 'zero', drawn: false },
            calculation: { state: 'zero', drawn: false }
        });
        expect(summarizeReferenceGroupUncertaintyOverlap(zeroApplied, undefined, zeroView)).toEqual({
            displayedIds: [],
            overlappingRows: 0,
            bothDisplayed: false
        });
        const zeroWording = referenceUncertaintyWording(zeroApplied, zeroView);
        expect(zeroWording).toContain('reference supplied uncertainty values are zero');
        expect(zeroWording).toContain('Calculation supplied uncertainty values are zero');
        expect(zeroWording).not.toContain('are drawn on the source overlay');
        const zeroCsv = buildReferenceCsv(zeroApplied, zeroView);
        expect(zeroCsv).toContain('reference supplied zero (no bars drawn); calculation supplied zero (no bars drawn).');
        expect(zeroCsv).not.toContain('reference on');
        const zeroHtml = renderFigure(zeroApplied, 'delta', { view: zeroView });
        expect(zeroHtml).toContain('supplied zero (no bars drawn)');
        expect(zeroHtml).not.toContain('bars overlap at');
        expect(legendMarkup(zeroHtml)).not.toContain('uncertainty bars');
        const zeroSvg = buildReferenceFigureSvg(zeroApplied, 'delta', { width: 760, view: zeroView });
        expect(zeroSvg).toContain('Reference uncertainty bars: supplied zero (no bars drawn)');
        expect(zeroSvg).toContain('Calculation uncertainty bars: supplied zero (no bars drawn)');
        expect(zeroSvg).not.toContain('nuke-reference-uncertainty-reference');
    });

    it('refuses unrepresentable symlog extreme ratios in scenes instead of silently dropping markers', () => {
        const extreme = positiveApplied({
            referenceValues: [Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE],
            calculationValues: [Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE],
            referenceU: [0, 0, 0, 0]
        });
        const view: PlotView = { ...defaultPlotView(extreme, 'delta'), overlay: { kind: 'symlog', constant: 1e-300 } };
        const scene = buildReferenceChartScene(extreme, 'delta', { width: 509, view });
        expect(scene.scaleRefusal).toBeDefined();
        expect(scene.scales?.overlay).toEqual({ kind: 'linear' });
        expect(scene.notes.some((note) => note.includes('Display kept linear for that axis'))).toBe(true);
        const referenceMarkers = scene.primitives.filter((primitive) => primitive.kind === 'marker' && primitive.role === 'reference');
        expect(referenceMarkers.length).toBe(4);
        for (const primitive of scene.primitives) {
            if (primitive.kind === 'line') {
                expect(
                    Number.isFinite(primitive.x1) &&
                        Number.isFinite(primitive.y1) &&
                        Number.isFinite(primitive.x2) &&
                        Number.isFinite(primitive.y2)
                ).toBe(true);
            } else if (primitive.kind === 'marker') {
                expect(Number.isFinite(primitive.cx) && Number.isFinite(primitive.cy)).toBe(true);
            } else if (primitive.kind === 'path') {
                expect(primitive.d).not.toMatch(/NaN|Infinity|undefined/);
            } else {
                expect(Number.isFinite(primitive.x) && Number.isFinite(primitive.y)).toBe(true);
            }
        }
        const svg = buildReferenceFigureSvg(extreme, 'delta', { width: 760, view });
        expect(svg).not.toMatch(/NaN|Infinity/);
        expect(svg).toContain('Display kept linear for that axis');
    });

    it('includes uncertainty entries, states, hidden counts and the descriptive note inside exported SVG legends', () => {
        const applied = positiveApplied({ referenceU: [0.1, 0.2, 0.3, 0.4], calculationU: [0.2, 0.3, 0.4, 0.5] });
        const bothView: PlotView = {
            ...defaultPlotView(applied, 'delta'),
            uncertaintyIds: ['reference', 'calculation']
        };
        const svg = buildReferenceFigureSvg(applied, 'delta', { width: 760, view: bothView });
        const legend = /<g class="nuke-reference-export-legend">([\s\S]*?)<\/g>/.exec(svg)?.[1] ?? '';
        expect(legend).toContain('Reference uncertainty bars: on');
        expect(legend).toContain('Calculation uncertainty bars: on');
        expect(legend).toContain('nuke-reference-legend-swatch-uncertainty');
        expect(legend).toContain('Descriptive comparison:');
        expect(legend).toContain('no propagation');
        expect(svg).toContain('Supplied uncertainty:');

        const hiddenView: PlotView = {
            ...defaultPlotView(applied, 'delta'),
            uncertaintyIds: ['reference', 'calculation'],
            visibleIds: ['reference']
        };
        const hiddenSvg = buildReferenceFigureSvg(applied, 'delta', { width: 760, view: hiddenView });
        const hiddenLegend = /<g class="nuke-reference-export-legend">([\s\S]*?)<\/g>/.exec(hiddenSvg)?.[1] ?? '';
        expect(hiddenLegend).toContain('Calculation (hidden)');
        expect(hiddenLegend).toContain('Calculation uncertainty bars: hidden (bars not drawn)');
        expect(hiddenLegend).not.toContain('Calculation uncertainty bars: on');

        const defaultSvg = buildReferenceFigureSvg(applied, 'delta', { width: 760 });
        const defaultLegend = /<g class="nuke-reference-export-legend">([\s\S]*?)<\/g>/.exec(defaultSvg)?.[1] ?? '';
        expect(defaultLegend).toContain('Calculation uncertainty bars: off');
        const noCalculationU = positiveApplied({ referenceU: [0.1, 0.2, 0.3, 0.4] });
        const noCalcUSvg = buildReferenceFigureSvg(noCalculationU, 'delta', { width: 760 });
        const noCalcULegend = /<g class="nuke-reference-export-legend">([\s\S]*?)<\/g>/.exec(noCalcUSvg)?.[1] ?? '';
        expect(noCalcULegend).not.toContain('Calculation uncertainty bars:');

        for (const width of [360, 509, 760]) {
            const narrowSvg = buildReferenceFigureSvg(noCalculationU, 'delta', { width });
            const narrowLegend = /<g class="nuke-reference-export-legend">([\s\S]*?)<\/g>/.exec(narrowSvg)?.[1] ?? '';
            const legendTextPattern =
                /<text x="([^"]+)" y="[^"]+" font-size="([^"]+)" font-weight="[^"]+" fill="[^"]+" text-anchor="start" class="nuke-reference-export-legend-(?:label|note)">([^<]*)<\/text>/g;
            const entries = Array.from(narrowLegend.matchAll(legendTextPattern));
            expect(entries.length).toBeGreaterThan(0);
            for (const entry of entries) {
                const x = Number(entry[1]);
                const fontSize = Number(entry[2]);
                const text = entry[3];
                expect(x).toBeGreaterThanOrEqual(0);
                expect(x).toBeLessThanOrEqual(width);
                expect(x + text.length * fontSize * 0.72 + 2).toBeLessThanOrEqual(width + 1e-6);
            }
            expect(narrowSvg).not.toMatch(/NaN|Infinity/);
        }
    });

    it('places single export legend notes after wrapped rows without overlap at narrow and wide widths', () => {
        const base = buildSyntheticPointApplied();
        const withCalculationU: Applied = {
            ...base,
            calculation: {
                ...base.calculation,
                absoluteStandardUncertainty: [0.05, 0.02, 0.03, 0.01]
            }
        };
        const bothView: PlotView = {
            ...defaultPlotView(withCalculationU, 'delta'),
            uncertaintyIds: ['reference', 'calculation']
        };
        for (const width of [226, 360, 509, 760]) {
            const cases: readonly { readonly applied: Applied; readonly view?: PlotView }[] = [
                { applied: base },
                { applied: withCalculationU, view: bothView }
            ];
            for (const entry of cases) {
                const svg = buildReferenceFigureSvg(entry.applied, 'delta', {
                    width,
                    ...(entry.view ? { view: entry.view } : {})
                });
                expect(svg).not.toMatch(/NaN|Infinity/);
                const boxes = assertLegendLayout(svg, width);
                expect(boxes.some((box) => box.className.includes('nuke-reference-export-legend-note'))).toBe(true);
                if (width === 226 && entry.view === undefined) {
                    const labelBoxes = boxes.filter((box) => box.className.includes('nuke-reference-export-legend-label'));
                    const hasWrappedLabelLines = labelBoxes.some((left, index) =>
                        labelBoxes.some(
                            (right, rightIndex) =>
                                rightIndex > index && Math.abs(left.x - right.x) < 0.01 && right.y > left.y && right.y - left.y < 20
                        )
                    );
                    expect(hasWrappedLabelLines).toBe(true);
                }
            }
        }
    });
});
