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

import * as React from '@theia/core/shared/react';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
    buildSyntheticBinsApplied,
    buildSyntheticPointApplied,
    syntheticCalculationSource,
    syntheticPointSeries,
    syntheticReferenceSource
} from './reference-fixtures.test-support';
import type { Applied, AppliedGroup, CalculationEvidence, Evidence, Metric, PlotView, Row } from './reference-types';
import {
    buildReferenceChartScene,
    buildReferenceFigureSvg,
    describeReferenceRow,
    formatReferenceNumber,
    fullyMaskedMetricExplanation,
    metricLabel,
    nextReferenceRowIndex
} from './reference-export';
import { collectPlotViewSamples, defaultPlotView, updateSymlogConstant } from './reference-scale';
import {
    acceptReferenceSymlogConstant,
    canStartReferenceFigureExport,
    createReferenceSymlogConstantState,
    editReferenceSymlogConstantDraft,
    ReferenceFigure,
    referenceScaleResetDecision,
    referenceSymlogConstantFromView,
    syncReferenceSymlogConstantValue
} from './reference-figure';

function withPointOptions(
    applied: Applied,
    options: {
        referenceEvidence?: Evidence;
        calculationKind?: 'csv' | 'pin' | 'output';
        calculationEvidence?: CalculationEvidence;
    } = {}
): Applied {
    const referenceEvidence = options.referenceEvidence ?? applied.reference.source.evidence;
    const referenceSource = syntheticReferenceSource({
        ...(referenceEvidence === 'experiment' ? { citation: 'Synthetic test citation, table 1' } : {}),
        evidence: referenceEvidence
    });
    const calculationKind = options.calculationKind ?? 'csv';
    const calculationSource = syntheticCalculationSource(calculationKind, {
        evidence: options.calculationEvidence ?? applied.calculation.source.evidence,
        label: applied.calculation.source.label,
        id: applied.calculation.source.id,
        note: applied.calculation.source.note,
        ...(calculationKind === 'csv' ? { digest: '2'.repeat(64) } : { run: 'Run 1' })
    });
    return {
        ...applied,
        reference: { ...applied.reference, source: referenceSource },
        calculation: { ...applied.calculation, source: calculationSource }
    };
}

function buildPoint(options: Parameters<typeof withPointOptions>[1] = {}): Applied {
    return withPointOptions(buildSyntheticPointApplied(), options);
}

function buildBins(referenceEvidence: Evidence = 'synthetic'): Applied {
    const base = buildSyntheticBinsApplied();
    return {
        ...base,
        reference: {
            ...base.reference,
            source: syntheticReferenceSource({
                digest: '3'.repeat(64),
                label: 'Synthetic bin reference',
                evidence: referenceEvidence,
                ...(referenceEvidence === 'experiment' ? { citation: 'Synthetic test citation, table 2' } : {})
            })
        }
    };
}

function renderFigure(
    applied: Applied,
    metric: Metric,
    extra: { pendingChanges?: boolean; onNotice?: (message: string, kind: 'info' | 'warning') => void } = {}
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

describe('ReferenceFigure applied result region', () => {
    it('renders applied pair, provenance, sources, descriptive note and metric options without draft leakage', () => {
        const applied = buildPoint({
            referenceEvidence: 'experiment',
            calculationKind: 'pin',
            calculationEvidence: 'simulation'
        });
        const html = renderFigure(applied, 'ratio');
        expect(html).toContain('role="img"');
        expect(html).toContain('nuke-reference-figure');
        expect(html).toContain('Synthetic reference');
        expect(html).toContain('Synthetic calculation');
        expect(html).not.toContain('ref-synthetic');
        expect(html).not.toContain('calc-synthetic');
        expect(html).not.toContain('Source ID:');
        const visibleText = html.replace(/<[^>]*>/g, ' ');
        expect(visibleText).not.toContain('Source ID');
        expect(visibleText).not.toMatch(/\b(?:source|restored|private|calc)-/i);
        expect(html).toContain('Experiment');
        expect(html).toContain('Simulation');
        expect(html).toContain('Synthetic test citation, table 1');
        expect(html).toContain('Invented for tests');
        expect(html).toContain('Run 1');
        expect(html).toContain('Signal');
        expect(html).toContain('V');
        expect(html).toContain('Time');
        expect(html).toContain('point');
        expect(html).toContain('whole domain');
        expect(html).toContain('steady');
        expect(html).toContain('Data type');
        expect(html).toContain('Non-spectral');
        expect(html).toContain('Uncertainty type');
        expect(html).toContain('Absolute standard uncertainty in y units');
        expect(html).not.toContain('absolute-standard');
        expect(html).toContain('Descriptive comparison');
        expect(html).toContain('no propagation');
        expect(html).toContain('fitting');
        expect(html).toContain('paper replication');
        expect(html).toContain('None');
        expect(html).toContain('x_s');
        expect(html).toContain('reference_V');
        expect(html).toContain('Metric');
        expect(html).toContain('Signed residual');
        expect(html).toContain('Relative difference');
        expect(html).toContain('C/E');
        expect(html).not.toContain('Calculation / reference');
        expect(html).toContain('role="status"');
        expect(html).toContain('tabindex="0"');
        expect(html).toContain('tabindex="-1"');
        expect(html).toContain('aria-current="true"');
        expect(html).not.toContain(' title=');
        expect(html).not.toContain('<script');
        expect(html).not.toContain('validated');
    });

    it('offers log10 X only for positive spectral grids spanning three or more decades', () => {
        const base = buildSyntheticPointApplied();
        function chart(first: number, last: number, spectral: 'spectral' | 'non-spectral') {
            const grid = { kind: 'points' as const, x: [first, 2, 3, last] };
            return renderFigure(
                {
                    ...base,
                    reference: { ...base.reference, grid, meaning: { ...base.reference.meaning, spectral } },
                    calculation: { ...base.calculation, grid, meaning: { ...base.calculation.meaning, spectral } }
                },
                'delta'
            );
        }
        expect(chart(1, 1000, 'spectral')).toContain('Use log10 X');
        expect(chart(1, 999, 'spectral')).not.toContain('Use log10 X');
        expect(chart(0, 1000, 'spectral')).not.toContain('Use log10 X');
        expect(chart(1, 1000, 'non-spectral')).not.toContain('Use log10 X');
    });

    it('uses typed spectral and uncertainty labels and reports missing uncertainty explicitly', () => {
        const applied = buildSyntheticPointApplied();
        const spectralApplied: Applied = {
            ...applied,
            reference: { ...applied.reference, meaning: { ...applied.reference.meaning, spectral: 'spectral' } },
            calculation: {
                ...applied.calculation,
                meaning: { ...applied.calculation.meaning, uncertaintyMeaning: undefined }
            }
        };
        const html = renderFigure(spectralApplied, 'delta');
        expect(html).toContain('Spectral (particle and score required)');
        expect(html).toContain('Not supplied');
        expect(html).toContain('Absolute standard uncertainty in y units');
        expect(html).not.toContain('Reference: spectral');
        expect(html).not.toContain('Reference: non-spectral');
        expect(html).not.toContain('Calculation: absolute-standard');
    });

    it('renders the ratio minimum-span note and offset titles in the figure', () => {
        const base = buildSyntheticPointApplied();
        const count = 12;
        const x = Array.from({ length: count }, (_, index) => 10000 + index * 1e-10);
        const referenceValues = Array.from({ length: count }, () => 1);
        const calculationValues = Array.from({ length: count }, (_, index) => 1 + ((index % 3) - 1) * Number.EPSILON);
        const rows: Row[] = calculationValues.map((calculation, index) => ({
            index,
            delta: { value: calculation - 1 },
            relative: { value: calculation - 1 },
            ratio: { value: calculation }
        }));
        const applied: Applied = {
            ...base,
            reference: {
                ...base.reference,
                grid: { kind: 'points', x },
                values: referenceValues,
                absoluteStandardUncertainty: undefined
            },
            calculation: {
                ...base.calculation,
                grid: { kind: 'points', x },
                values: calculationValues
            },
            rows
        };
        const html = renderFigure(applied, 'ratio');
        expect(html).toContain('Ratio axis uses a minimum span of 0.1 to avoid magnifying floating-point precision differences.');
        expect(html).toContain('[offset +1e4]');
        expect(html).toContain('[offset +1]');
        expect(html).toContain('X axis offset +1e4');
        expect(html).toContain('Metric y-axis offset +1');
        expect(html).toContain('aria-label="Reference comparison overlay');
    });

    it('never labels a regression or synthetic ratio as C/E', () => {
        for (const evidence of ['regression', 'analytical', 'published-calculation', 'synthetic'] as const) {
            const applied = buildPoint({ referenceEvidence: evidence });
            const html = renderFigure(applied, 'ratio');
            expect(html).toContain('Calculation / reference');
            expect(html).not.toContain('>C/E<');
            expect(html).not.toContain('>C/E </option>');
            expect(metricLabel(applied, 'ratio')).toBe('Calculation / reference');
        }
        const experiment = buildPoint({ referenceEvidence: 'experiment' });
        expect(metricLabel(experiment, 'ratio')).toBe('C/E');
        expect(metricLabel(experiment, 'delta')).toBe('Signed residual');
        expect(metricLabel(experiment, 'relative')).toBe('Relative difference');
    });

    it('shows explicit mask reasons, complete-mask explanation and the full table', () => {
        const applied = buildSyntheticPointApplied();
        const relativeHtml = renderFigure(applied, 'relative');
        expect(relativeHtml).toContain('zero reference');
        expect(relativeHtml).toContain('Time 1 s');
        expect(relativeHtml).toContain('Masked');

        const allZeroRows: readonly Row[] = applied.rows.map((row) => ({
            ...row,
            relative: { value: null, reason: 'zero-reference' },
            ratio: { value: null, reason: 'zero-reference' }
        }));
        const fullyMasked: Applied = { ...applied, rows: allZeroRows };
        const html = renderFigure(fullyMasked, 'relative');
        expect(fullyMaskedMetricExplanation(fullyMasked, 'relative')).toContain('All 4 rows are masked');
        expect(fullyMaskedMetricExplanation(fullyMasked, 'relative')).toContain('zero reference');
        expect(html).toContain('All 4 rows are masked');
        expect(html).toContain('zero reference');
        expect(html).toContain('Relative difference');
        expect(html).toContain('>0<');
        expect(html).toContain('>1<');
        expect(html).toContain('>2<');
        expect(html).toContain('>3<');
        expect(html).not.toContain('NaN');
    });

    it('labels pending export actions with the displayed-result wording', () => {
        const applied = buildSyntheticPointApplied();
        const clean = renderFigure(applied, 'delta');
        expect(clean).toContain('>Export PNG<');
        expect(clean).toContain('>Export aligned CSV<');
        expect(clean).not.toContain('Export displayed result');
        const pending = renderFigure(applied, 'delta', { pendingChanges: true });
        expect(pending).toContain('Export displayed result (PNG)');
        expect(pending).toContain('Export displayed result (CSV)');
        expect(pending).toContain('frozen');
        expect(pending).toContain('Synthetic reference');
        expect(pending).not.toContain('>Export PNG<');
    });

    it('renders uncertainty wording once and supplies legend swatches without native titles', () => {
        const applied = buildSyntheticPointApplied();
        const html = renderFigure(applied, 'delta');
        const matches = html.match(/Supplied uncertainty:/g) ?? [];
        expect(matches).toHaveLength(1);
        expect(html).toContain('Chart legend');
        expect(html).toContain('Reference');
        expect(html).toContain('Calculation');
        expect(html).not.toContain(' title=');
    });

    it('omits uncertainty-bars wording where no uncertainty is supplied', () => {
        const applied = buildSyntheticPointApplied();
        const noU: Applied = {
            ...applied,
            reference: {
                ...applied.reference,
                absoluteStandardUncertainty: undefined
            }
        };
        const html = renderFigure(noU, 'delta');
        expect(html).toContain('Supplied uncertainty: none supplied for the reference.');
        expect(html).not.toContain('y ± u bars show');
    });
});

describe('reference chart geometry', () => {
    it('places uncertainty endpoints in the overlay domain and draws reference bars only', () => {
        const applied = buildSyntheticPointApplied();
        const widened: Applied = {
            ...applied,
            reference: {
                ...applied.reference,
                values: Object.freeze([2, 5, -4, 1e-6]),
                absoluteStandardUncertainty: Object.freeze([3, 3, 2, 1e-8])
            }
        };
        const scene = buildReferenceChartScene(widened, 'delta', { width: 509 });
        expect(scene.overlay.yMin).toBeLessThanOrEqual(-6);
        expect(scene.overlay.yMax).toBeGreaterThanOrEqual(8);
        const primitiveSeries = (primitive: (typeof scene.primitives)[number]): string | undefined =>
            primitive.kind === 'marker'
                ? primitive.role
                : primitive.kind === 'line' || primitive.kind === 'path'
                  ? primitive.series
                  : undefined;
        const referenceGroup = scene.primitives.filter((primitive) => primitiveSeries(primitive) === 'reference');
        const calculationGroup = scene.primitives.filter((primitive) => primitiveSeries(primitive) === 'calculation');
        const metricGroup = scene.primitives.filter((primitive) => primitiveSeries(primitive) === 'metric');
        expect(referenceGroup.some((primitive) => primitive.kind === 'line' && primitive.role === 'uncertainty')).toBe(true);
        expect(calculationGroup.some((primitive) => primitive.role === 'uncertainty')).toBe(false);
        expect(metricGroup.some((primitive) => primitive.role === 'uncertainty')).toBe(false);
        const caps = referenceGroup.filter((primitive) => primitive.kind === 'line' && primitive.role === 'uncertainty');
        expect(caps.length).toBeGreaterThanOrEqual(6);
    });

    it('draws point markers at extrema and breaks the metric path across a masked gap', () => {
        const applied = buildSyntheticPointApplied();
        const scene = buildReferenceChartScene(applied, 'relative', { width: 509 });
        const markers = scene.primitives.filter((primitive) => primitive.kind === 'marker');
        const referenceMarkers = markers.filter((primitive) => primitive.role === 'reference');
        const calculationMarkers = markers.filter((primitive) => primitive.role === 'calculation');
        const metricMarkers = markers.filter((primitive) => primitive.role === 'metric');
        expect(referenceMarkers).toHaveLength(4);
        expect(calculationMarkers).toHaveLength(4);
        expect(referenceMarkers.every((marker) => marker.shape === 'circle')).toBe(true);
        expect(calculationMarkers.every((marker) => marker.shape === 'square')).toBe(true);
        expect(metricMarkers.every((marker) => marker.shape === 'diamond')).toBe(true);
        expect(referenceMarkers.map((marker) => marker.rowIndex)).toEqual([0, 1, 2, 3]);
        expect(metricMarkers.map((marker) => marker.rowIndex)).toEqual([0, 2, 3]);
        const metricPaths = scene.primitives.filter((primitive) => primitive.kind === 'path' && primitive.role === 'metric');
        expect(metricPaths).toHaveLength(1);
        const pathText = metricPaths[0].kind === 'path' ? metricPaths[0].d : '';
        expect(pathText).toContain('M');
        const firstRowX = scene.rows[0].xCenter;
        expect(pathText.startsWith('M')).toBe(true);
        expect(pathText).not.toContain(`${Number(firstRowX.toFixed(2))}`);
        expect(scene.guide).toBeUndefined();
        expect(scene.primitives.some((primitive) => primitive.kind === 'line' && primitive.guide !== undefined)).toBe(false);
    });

    it('uses true bin widths, horizontal steps, uneven widths and masked gaps', () => {
        const applied = buildSyntheticBinsApplied();
        const scene = buildReferenceChartScene(applied, 'ratio', { width: 509 });
        const widths = scene.rows.map((row) => row.xHigh - row.xLow);
        expect(widths[1] / widths[0]).toBeCloseTo(2, 1);
        expect(widths[2] / widths[0]).toBeCloseTo(4, 1);
        const ratioPaths = scene.primitives.filter((primitive) => primitive.kind === 'path' && primitive.role === 'metric');
        expect(ratioPaths).toHaveLength(1);
        const ratioPath = ratioPaths[0].kind === 'path' ? ratioPaths[0].d : '';
        expect(ratioPath).toContain('H');
        expect(ratioPath).not.toContain('L');
        expect(ratioPath).not.toContain(`${Number(scene.rows[2].xHigh.toFixed(2))}`);
        const ratioMarkers = scene.primitives.filter(
            (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'marker' }> =>
                primitive.kind === 'marker' && primitive.role === 'metric'
        );
        expect(ratioMarkers.map((marker) => marker.rowIndex)).toEqual([0, 1]);
        expect(scene.guide?.kind).toBe('unity');
        expect(scene.guide?.value).toBe(1);
        const sourcePaths = scene.primitives.filter((primitive) => primitive.kind === 'path' && primitive.role === 'reference');
        expect(sourcePaths).toHaveLength(1);
        const sourcePath = sourcePaths[0].kind === 'path' ? sourcePaths[0].d : '';
        expect(sourcePath).toContain('H');
        expect(sourcePath).toContain('V');
    });

    it('supports a single point with markers instead of invented samples', () => {
        const applied = buildSyntheticPointApplied();
        const single: Applied = {
            ...applied,
            reference: syntheticPointSeries('reference', {
                grid: { kind: 'points', x: [2] },
                values: [4],
                absoluteStandardUncertainty: [0.5]
            }),
            calculation: syntheticPointSeries('calculation', {
                grid: { kind: 'points', x: [2] },
                values: [3]
            }),
            rows: [{ index: 0, delta: { value: -1 }, relative: { value: -0.25 }, ratio: { value: 0.75 } }]
        };
        const scene = buildReferenceChartScene(single, 'delta', { width: 226 });
        const markers = scene.primitives.filter((primitive) => primitive.kind === 'marker');
        expect(markers.some((marker) => marker.role === 'reference')).toBe(true);
        expect(markers.some((marker) => marker.role === 'calculation')).toBe(true);
        expect(markers.some((marker) => marker.role === 'metric')).toBe(true);
        expect(scene.primitives.some((primitive) => primitive.kind === 'path' && primitive.role === 'metric')).toBe(false);
        expect(scene.guide?.kind).toBe('zero');
    });

    it('draws only the metric-appropriate guide', () => {
        const applied = buildSyntheticPointApplied();
        const delta = buildReferenceChartScene(applied, 'delta', { width: 360 });
        expect(delta.guide?.kind).toBe('zero');
        const relative = buildReferenceChartScene(applied, 'relative', { width: 360 });
        expect(relative.guide).toBeUndefined();
        const ratio = buildReferenceChartScene(applied, 'ratio', { width: 360 });
        expect(ratio.guide?.kind).toBe('unity');
    });

    it('skips zero and unity guides when the active metric has no unmasked values', () => {
        const base = buildSyntheticPointApplied();
        for (const metric of ['delta', 'ratio'] as const) {
            const rows: Row[] = base.rows.map((row) => ({
                ...row,
                ...(metric === 'delta'
                    ? { delta: { value: null, reason: 'zero-reference' as const } }
                    : { ratio: { value: null, reason: 'zero-reference' as const } })
            }));
            const masked: Applied = { ...base, rows };
            const scene = buildReferenceChartScene(masked, metric, { width: 360 });
            expect(scene.guide).toBeUndefined();
            expect(scene.primitives.some((primitive) => primitive.kind === 'line' && primitive.role === 'guide')).toBe(false);
            expect(scene.primitives.some((primitive) => primitive.kind === 'path' && primitive.role === 'metric')).toBe(false);
            expect(scene.primitives.some((primitive) => primitive.kind === 'marker' && primitive.role === 'metric')).toBe(false);
            const svg = buildReferenceFigureSvg(masked, metric, { width: 760 });
            expect(svg).not.toContain('data-guide=');
            expect(svg).not.toContain('nuke-reference-guide');
            expect(svg).not.toMatch(/NaN|Infinity/);
        }
    });

    it('keeps overlapping curves distinguishable by marker shape and omits a completely masked metric series', () => {
        const applied = buildSyntheticPointApplied();
        const overlapping: Applied = {
            ...applied,
            calculation: syntheticPointSeries('calculation', { values: [2, 0, -4, 1e-6] })
        };
        const scene = buildReferenceChartScene(overlapping, 'delta', { width: 360 });
        const markers = scene.primitives.filter(
            (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'marker' }> => primitive.kind === 'marker'
        );
        const referenceRow0 = markers.find((marker) => marker.role === 'reference' && marker.rowIndex === 0);
        const calculationRow0 = markers.find((marker) => marker.role === 'calculation' && marker.rowIndex === 0);
        expect(referenceRow0).toBeDefined();
        expect(calculationRow0).toBeDefined();
        expect(referenceRow0?.shape).toBe('circle');
        expect(calculationRow0?.shape).toBe('square');
        expect(referenceRow0?.cx).toBeCloseTo(calculationRow0?.cx ?? -1, 5);
        expect(referenceRow0?.cy).toBeCloseTo(calculationRow0?.cy ?? -1, 5);
        const paths = scene.primitives.filter((primitive) => primitive.kind === 'path');
        const referencePath = paths.find((primitive) => primitive.kind === 'path' && primitive.role === 'reference');
        const calculationPath = paths.find((primitive) => primitive.kind === 'path' && primitive.role === 'calculation');
        expect(referencePath?.kind === 'path' ? referencePath.dash : 'missing').toBeUndefined();
        expect(calculationPath?.kind === 'path' ? calculationPath.dash : '').toBe('6 3');

        const fullyMasked: Applied = {
            ...applied,
            rows: applied.rows.map((row) => ({ ...row, relative: { value: null, reason: 'zero-reference' } }))
        };
        const maskedScene = buildReferenceChartScene(fullyMasked, 'relative', { width: 360 });
        expect(maskedScene.primitives.some((primitive) => primitive.kind === 'path' && primitive.role === 'metric')).toBe(false);
        expect(maskedScene.primitives.some((primitive) => primitive.kind === 'marker' && primitive.role === 'metric')).toBe(false);
        expect(maskedScene.primitives.some((primitive) => primitive.kind === 'line' && primitive.role === 'guide')).toBe(false);
    });

    it('keeps narrow chart text within the measured width', () => {
        const applied = buildSyntheticBinsApplied();
        for (const width of [226, 360, 509]) {
            const scene = buildReferenceChartScene(applied, 'relative', { width });
            expect(scene.width).toBe(width);
            const texts = scene.primitives.filter((primitive) => primitive.kind === 'text');
            expect(texts.length).toBeGreaterThan(0);
            for (const primitive of texts) {
                if (primitive.kind !== 'text') {
                    continue;
                }
                expect(primitive.x).toBeGreaterThanOrEqual(0);
                expect(primitive.x).toBeLessThanOrEqual(width);
                expect(primitive.y).toBeGreaterThan(0);
                expect(primitive.y).toBeLessThanOrEqual(scene.height);
            }
        }
    });
});

describe('reference row inspection helpers', () => {
    it('moves over rows with arrows, Home and End and ignores other keys', () => {
        expect(nextReferenceRowIndex(0, 'ArrowRight', 4)).toBe(1);
        expect(nextReferenceRowIndex(0, 'ArrowDown', 4)).toBe(1);
        expect(nextReferenceRowIndex(1, 'ArrowLeft', 4)).toBe(0);
        expect(nextReferenceRowIndex(1, 'ArrowUp', 4)).toBe(0);
        expect(nextReferenceRowIndex(3, 'ArrowRight', 4)).toBe(3);
        expect(nextReferenceRowIndex(0, 'ArrowLeft', 4)).toBe(0);
        expect(nextReferenceRowIndex(2, 'Home', 4)).toBe(0);
        expect(nextReferenceRowIndex(0, 'End', 4)).toBe(3);
        expect(nextReferenceRowIndex(0, 'Enter', 4)).toBeUndefined();
        expect(nextReferenceRowIndex(0, 'ArrowRight', 0)).toBeUndefined();
    });

    it('announces exact point coordinate, both sides, supplied u and mask reason', () => {
        const applied = buildSyntheticPointApplied();
        const masked = describeReferenceRow(applied, 'relative', 1);
        expect(masked.rowNumber).toBe(2);
        expect(masked.rowCount).toBe(4);
        expect(masked.coordinateText).toContain('Time 1 s');
        expect(masked.metricValue).toBeUndefined();
        expect(masked.maskReason).toBe('zero-reference');
        expect(masked.text).toContain('Row 2 of 4');
        expect(masked.text).toContain('Time 1 s');
        expect(masked.text).toContain(`Reference 0 V`);
        expect(masked.text).toContain(`supplied u 0.1 V`);
        expect(masked.text).toContain(`Calculation 1 V`);
        expect(masked.text).toContain('Relative difference');
        expect(masked.text).toContain('zero reference');
        const value = describeReferenceRow(applied, 'ratio', 0);
        expect(value.metricValue).toBe(1.5);
        expect(value.text).not.toContain('C/E');
        expect(value.text).toContain('Calculation / reference');
        expect(value.text).toContain('1.5');
        const delta = describeReferenceRow(applied, 'delta', 3);
        expect(delta.text).toContain(formatReferenceNumber(-2e-7));
        expect(delta.text).toContain('V');
    });

    it('announces bin bounds and supplied uncertainty', () => {
        const applied = buildBins('experiment');
        const row = describeReferenceRow(applied, 'ratio', 0);
        expect(row.coordinateText).toContain('Energy 1\u20132 eV');
        expect(row.text).toContain('Row 1 of 3');
        expect(row.text).toContain('Reference 10');
        expect(row.text).toContain('supplied u 0.4');
        expect(row.text).toContain('Calculation 9');
        expect(row.text).toContain('C/E');
        expect(row.text).toContain('0.9');
        const masked = describeReferenceRow(applied, 'ratio', 2);
        expect(masked.text).toContain('Energy 4\u20138 eV');
        expect(masked.text).toContain('zero reference');
        expect(masked.text).not.toContain('0.9');
    });

    it('formats readout using reference and calculation uncertainty without inventing absent values', () => {
        const applied = buildSyntheticPointApplied();
        const withCalculationU: Applied = {
            ...applied,
            calculation: syntheticPointSeries('calculation', {
                source: syntheticCalculationSource('csv'),
                absoluteStandardUncertainty: [0.05, 0.02, 0.03, 0.01]
            })
        };
        const row = describeReferenceRow(withCalculationU, 'delta', 0);
        expect(row.text).toContain('Reference 2 V');
        expect(row.text).toContain('supplied u 0.2 V');
        expect(row.text).toContain('Calculation 3 V');
        expect(row.text).toContain('supplied u 0.05 V');
        const none = describeReferenceRow(applied, 'delta', 0);
        expect(none.text).not.toContain('Calculation 3 V (supplied');
    });
});

describe('reference figure controlled symlog constant state', () => {
    it('keeps the accepted constant and editable draft separate across external view changes and refused edits', () => {
        const baseView: PlotView = {
            metric: 'delta',
            x: { kind: 'linear' },
            overlay: { kind: 'symlog', constant: 5 },
            derived: { kind: 'linear' },
            activeId: 'calculation',
            visibleIds: ['reference', 'calculation'],
            uncertaintyIds: []
        };
        let state = createReferenceSymlogConstantState(baseView);
        expect(state).toEqual({ accepted: 5, draft: '5' });
        expect(referenceSymlogConstantFromView(baseView)).toBe(5);
        expect(createReferenceSymlogConstantState(undefined)).toEqual({ accepted: 1, draft: '1' });

        // A rejected edit only changes the draft; the accepted constant stays valid for axis switches.
        state = editReferenceSymlogConstantDraft(state, '0');
        expect(state).toEqual({ accepted: 5, draft: '0' });

        // Controlled restore/external view change updates both accepted constant and draft.
        const restoredView: PlotView = {
            ...baseView,
            x: { kind: 'symlog', constant: 2.5 },
            overlay: { kind: 'linear' }
        };
        expect(referenceSymlogConstantFromView(restoredView)).toBe(2.5);
        state = syncReferenceSymlogConstantValue(state, referenceSymlogConstantFromView(restoredView), true);
        expect(state).toEqual({ accepted: 2.5, draft: '2.5' });

        // A validated commit updates both values; an invalid edit afterwards cannot change accepted.
        state = editReferenceSymlogConstantDraft(state, '3.25');
        state = acceptReferenceSymlogConstant(state, 3.25);
        expect(state).toEqual({ accepted: 3.25, draft: '3.25' });
        const refused = editReferenceSymlogConstantDraft(state, '0');
        expect(refused).toEqual({ accepted: 3.25, draft: '0' });

        // A view with no symlog axis retains the last valid constant as fallback.
        const linearView: PlotView = { ...baseView, overlay: { kind: 'linear' } };
        expect(syncReferenceSymlogConstantValue(refused, referenceSymlogConstantFromView(linearView), false)).toBe(refused);
        expect(referenceSymlogConstantFromView(linearView)).toBeUndefined();

        // A positive constant refused by real scale validation keeps the accepted
        // constant, so a later axis selection to Symlog still uses the last valid value.
        const validationApplied = buildSyntheticPointApplied();
        const validationView: PlotView = {
            ...defaultPlotView(validationApplied, 'delta'),
            overlay: { kind: 'symlog', constant: 5 }
        };
        const validationSamples = collectPlotViewSamples(validationApplied, 'delta', validationView);
        const refusedPositive = updateSymlogConstant(validationView, 1e-310, validationSamples);
        expect(refusedPositive.ok).toBe(false);
        let afterRefusedPositive = editReferenceSymlogConstantDraft(createReferenceSymlogConstantState(validationView), '1e-310');
        if (refusedPositive.ok) {
            afterRefusedPositive = acceptReferenceSymlogConstant(afterRefusedPositive, 1e-310);
        }
        expect(afterRefusedPositive).toEqual({ accepted: 5, draft: '1e-310' });
        const laterAxisSelection = { kind: 'symlog' as const, constant: afterRefusedPositive.accepted };
        expect(laterAxisSelection).toEqual({ kind: 'symlog', constant: 5 });

        const rendered = renderToStaticMarkup(
            React.createElement(ReferenceFigure, {
                applied: buildSyntheticPointApplied(),
                metric: 'delta',
                onMetricChange: vi.fn(),
                view: restoredView
            })
        );
        expect(rendered).toContain('aria-label="Symlog constant"');
        expect(rendered).toContain('value="2.5"');
    });
});

describe('reference figure scale reset dedupe', () => {
    it('announces the same reset note again for a later applied comparison and group revision', () => {
        const first = buildSyntheticPointApplied();
        const second: Applied = {
            ...first,
            revision: first.revision + 1,
            draftFingerprint: 'second-applied-fingerprint'
        };
        const notes = ['Reset metric Y axis to linear.'];
        const firstDecision = referenceScaleResetDecision('', first, undefined, 'delta', notes);
        expect(firstDecision.shouldAnnounce).toBe(true);
        const repeatSameApplied = referenceScaleResetDecision(firstDecision.signature, first, undefined, 'delta', notes);
        expect(repeatSameApplied.shouldAnnounce).toBe(false);
        expect(repeatSameApplied.signature).toBe(firstDecision.signature);
        const laterApplied = referenceScaleResetDecision(firstDecision.signature, second, undefined, 'delta', notes);
        expect(laterApplied.shouldAnnounce).toBe(true);
        expect(laterApplied.signature).not.toBe(firstDecision.signature);

        const member = {
            slotId: 'slot-1',
            calculation: first.calculation,
            rows: first.rows,
            mapping: ['Calculation: x → x, y → y'],
            transformations: 'None'
        };
        const groupA: AppliedGroup = {
            reference: first.reference,
            referenceMapping: ['Reference: x → x, y → y'],
            referenceTransformations: 'None',
            members: [member],
            revision: 1,
            draftFingerprint: 'group-fingerprint-a'
        };
        const groupB: AppliedGroup = { ...groupA, revision: 2, draftFingerprint: 'group-fingerprint-b' };
        const firstGroup = referenceScaleResetDecision('', first, groupA, 'delta', notes);
        expect(firstGroup.shouldAnnounce).toBe(true);
        const repeatGroup = referenceScaleResetDecision(firstGroup.signature, first, groupA, 'delta', notes);
        expect(repeatGroup.shouldAnnounce).toBe(false);
        const laterGroup = referenceScaleResetDecision(firstGroup.signature, first, groupB, 'delta', notes);
        expect(laterGroup.shouldAnnounce).toBe(true);
        expect(referenceScaleResetDecision(firstGroup.signature, first, groupA, 'delta', []).shouldAnnounce).toBe(false);
    });
});

describe('reference figure CSS contract', () => {
    it('scopes theme tokens, narrow layout, focus and forced-colors rules without validation badges', () => {
        const css = fs.readFileSync(path.resolve(__dirname, 'reference-figure.css'), 'utf8');
        expect(css).toContain('.nuke-reference-figure');
        expect(css).toContain('minmax(0, 1fr)');
        expect(css).toContain('--nuke-reference-');
        expect(css).toMatch(/var\(--nuke-reference-[a-z-]+,\s*#[0-9a-f]{3,8}\)/i);
        expect(css).toContain('forced-colors: active');
        expect(css).toContain('font-variant-numeric: tabular-nums');
        expect(css).toContain(':focus-visible');
        expect(css).toMatch(/\.nuke-reference-table-row-active > th,\s*\.nuke-reference-table-row-active > td\s*\{[^}]*border-top:[^}]*\}/);
        const forcedColorsBlock = css.slice(css.indexOf('@media (forced-colors: active)'));
        expect(forcedColorsBlock).toMatch(/\.nuke-reference-table-row-active[\s\S]*outline:\s*2px solid Highlight/);
        expect(forcedColorsBlock).toMatch(/\.nuke-reference-table-row:focus-visible[\s\S]*outline:\s*2px solid Highlight/);
        expect(css).not.toMatch(/\.validated\b|badge-success|#[0-9a-f]{0,2}(00ff00|22c55e|16a34a)/i);
        expect(css).not.toContain('nuke-reference-figure-svg text');
        expect(css).toMatch(/overflow-wrap:\s*anywhere/);
    });

    it('gates queued component exports on mount, busy state, applied identity and host guard', () => {
        const applied = buildSyntheticPointApplied();
        const replacement: Applied = { ...applied, revision: applied.revision + 1 };
        expect(canStartReferenceFigureExport(undefined, true, false, applied, applied)).toBe(true);
        expect(canStartReferenceFigureExport(() => true, true, false, applied, applied)).toBe(true);
        expect(canStartReferenceFigureExport(() => false, true, false, applied, applied)).toBe(false);
        expect(
            canStartReferenceFigureExport(
                () => {
                    throw new Error('invalidated');
                },
                true,
                false,
                applied,
                applied
            )
        ).toBe(false);
        expect(canStartReferenceFigureExport(undefined, false, false, applied, applied)).toBe(false);
        expect(canStartReferenceFigureExport(undefined, true, true, applied, applied)).toBe(false);
        expect(canStartReferenceFigureExport(undefined, true, false, replacement, applied)).toBe(false);
    });
});
