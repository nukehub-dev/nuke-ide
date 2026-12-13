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

import { describe, expect, it } from 'vitest';
import type { FfnRunFieldsResult } from '../../common/openfoam-studio-protocol';
import {
    buildHistoryWriteIndex,
    createHistoryParserContext,
    downsampleHistorySamples,
    formatHistoryValue,
    historyAxes,
    historySeriesCompatible,
    historySeriesExtents,
    historySeriesGaps,
    historySeriesSegments,
    linkHistorySeriesWrites,
    mergeHistoryCoverage,
    mergeHistorySeriesPages,
    parseHistoryLines,
    resolveHistoryWrite,
    summarizeHistoryCoverage,
    type OpenFOAMHistorySeriesSamples
} from './openfoam-run-history-model';

const RUN = 'run-1';

function parse(lines: string[], context = createHistoryParserContext('s')) {
    return parseHistoryLines(context, lines, { runId: RUN });
}

function seriesNamed(result: ReturnType<typeof parse>, quantity: string, basis: string): OpenFOAMHistorySeriesSamples {
    const found = result.series.find((entry) => entry.series.quantity === quantity && entry.series.basis === basis);
    if (found === undefined) {
        throw new Error(
            `Missing series ${quantity}/${basis}: ${result.series.map((entry) => `${entry.series.quantity}/${entry.series.basis}`).join(', ')}`
        );
    }
    return found;
}

function inventory(): FfnRunFieldsResult {
    return {
        success: true,
        timeUnit: 's',
        findings: [],
        regions: [
            {
                id: 'default',
                label: 'Default',
                times: [
                    { id: '0.1', value: 0.1, fields: [] },
                    { id: '0.2', value: 0.2, fields: [] },
                    { id: '1e-05', value: 0.00001, fields: [] }
                ]
            },
            {
                id: 'solid',
                label: 'Solid',
                times: [{ id: '0.1', value: 0.1, fields: [] }]
            },
            {
                id: 'fluid',
                label: 'Fluid',
                times: [{ id: '0.1', value: 0.1, fields: [] }]
            }
        ]
    };
}

describe('parseHistoryLines', () => {
    it('keeps the first initial residual per step and the last final residual', () => {
        const result = parse([
            'Time = 0.1',
            'deltaT = 0.1',
            'Courant Number mean: 0.001 max: 0.02',
            'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2',
            'smoothSolver:  Solving for Uy, Initial residual = 0.2, Final residual = 2e-05, No Iterations 2',
            'GAMG:  Solving for p, Initial residual = 0.3, Final residual = 3e-05, No Iterations 3',
            'smoothSolver:  Solving for Ux, Initial residual = 0.01, Final residual = 1e-06, No Iterations 1',
            'smoothSolver:  Solving for Uy, Initial residual = 0.02, Final residual = 2e-06, No Iterations 1',
            'Time = 0.2',
            'Courant Number mean: 0.002 max: 0.03',
            'smoothSolver:  Solving for Ux, Initial residual = 0.05, Final residual = 5e-06, No Iterations 2',
            'smoothSolver:  Solving for Uy, Initial residual = 0.06, Final residual = 6e-06, No Iterations 2',
            'GAMG:  Solving for p, Initial residual = 0.07, Final residual = 7e-06, No Iterations 2'
        ]);
        const ux = seriesNamed(result, 'Ux', 'first-per-step');
        expect(ux.samples.map((sample) => sample.value)).toEqual([0.1, 0.05]);
        expect(ux.samples.map((sample) => sample.time)).toEqual(['0.1', '0.2']);
        expect(ux.samples.map((sample) => sample.corrector)).toEqual([1, 1]);
        expect(ux.samples.map((sample) => sample.iteration)).toEqual([1, 2]);
        expect(ux.series.axes).toEqual(['time', 'iteration']);
        expect(ux.series.source).toBe('smoothSolver');
        const uxFinal = seriesNamed(result, 'Ux', 'final-per-step');
        expect(uxFinal.samples.map((sample) => sample.value)).toEqual([1e-6, 5e-6]);
        expect(uxFinal.samples.map((sample) => sample.corrector)).toEqual([2, 1]);
        const pFinal = seriesNamed(result, 'p', 'final-per-step');
        expect(pFinal.samples.map((sample) => sample.value)).toEqual([3e-5, 7e-6]);
        const courant = seriesNamed(result, 'Courant max', 'final-per-step');
        expect(courant.samples.map((sample) => sample.value)).toEqual([0.02, 0.03]);
        expect(courant.series.kind).toBe('courant');
        expect(result.context.deltaT).toBe(0.1);
    });

    it('attributes region-prefixed equations and region markers', () => {
        const result = parse([
            'Time = 1',
            'Solving for fluid region topAir',
            'DILUPBiCGStab:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2',
            'Region: solid',
            'DICPCG:  Solving for h, Initial residual = 0.2, Final residual = 2e-05, No Iterations 3',
            'liquid/Uy:  Solving for Uy, Initial residual = 0.3, Final residual = 3e-05, No Iterations 1'
        ]);
        const fluid = seriesNamed(result, 'Ux', 'first-per-step');
        expect(fluid.series.region).toBe('fluid');
        expect(fluid.series.source).toBe('DILUPBiCGStab');
        const solid = seriesNamed(result, 'h', 'first-per-step');
        expect(solid.series.region).toBe('solid');
        const liquid = seriesNamed(result, 'Uy', 'first-per-step');
        expect(liquid.series.region).toBe('liquid');
    });

    it('joins wrapped residual rows and accepts CRLF', () => {
        const result = parse([
            'Time = 0.5\r',
            'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05,\r',
            'No Iterations 2\r',
            'smoothSolver:  Solving for p, Initial residual =\r',
            '0.3, Final residual = 3e-05, No Iterations 1'
        ]);
        expect(seriesNamed(result, 'Ux', 'first-per-step').samples[0].value).toBeCloseTo(0.1);
        expect(seriesNamed(result, 'p', 'first-per-step').samples[0].value).toBeCloseTo(0.3);
        expect(result.context.pending).toBeUndefined();
    });

    it('keeps OFFBEAT hours distinct from seconds', () => {
        const result = parseHistoryLines(
            createHistoryParserContext('h'),
            ['Time = 1', 'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2'],
            { runId: RUN }
        );
        const ux = seriesNamed(result, 'Ux', 'first-per-step');
        expect(result.context.timeUnit).toBe('h');
        expect(ux.series.timeUnit).toBe('h');
        expect(ux.samples[0].timeUnit).toBe('h');
        expect(ux.samples[0].timeValue).toBe(1);
    });

    it('uses an explicit global iteration when the log proves one', () => {
        const result = parse([
            'Time = 0.1',
            'Iteration = 7',
            'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2'
        ]);
        const ux = seriesNamed(result, 'Ux', 'first-per-step');
        expect(ux.series.iterationBasis).toBe('explicit');
        expect(ux.samples[0].iteration).toBe(7);
    });

    it('turns Courant max into the step maximum and keeps the mean last value', () => {
        const result = parse(['Time = 2', 'Courant Number mean: 0.001 max: 0.5', 'Courant Number mean: 0.002 max: 0.4']);
        expect(seriesNamed(result, 'Courant max', 'final-per-step').samples[0].value).toBe(0.5);
        expect(seriesNamed(result, 'Courant mean', 'final-per-step').samples[0].value).toBe(0.002);
    });
});

describe('mergeHistorySeriesPages', () => {
    it('replaces the open step and keeps every completed step', () => {
        const first = parse([
            'Time = 0.1',
            'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2',
            'Time = 0.2',
            'smoothSolver:  Solving for Ux, Initial residual = 0.05, Final residual = 5e-06, No Iterations 2'
        ]);
        const second = parseHistoryLines(
            first.context,
            ['smoothSolver:  Solving for Ux, Initial residual = 0.001, Final residual = 1e-07, No Iterations 1'],
            { runId: RUN }
        );
        const merged = mergeHistorySeriesPages(first.series, second.series);
        const ux = seriesNamed({ context: second.context, series: merged }, 'Ux', 'first-per-step');
        expect(ux.samples.map((sample) => sample.value)).toEqual([0.1, 0.05]);
        const final = seriesNamed({ context: second.context, series: merged }, 'Ux', 'final-per-step');
        expect(final.samples.map((sample) => sample.value)).toEqual([1e-5, 1e-7]);
    });

    it('deduplicates re-read samples by step', () => {
        const first = parse([
            'Time = 0.1',
            'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2'
        ]);
        const merged = mergeHistorySeriesPages(first.series, first.series);
        expect(seriesNamed({ context: first.context, series: merged }, 'Ux', 'first-per-step').samples).toHaveLength(1);
    });

    it('keeps series from different attempts separate', () => {
        const first = parse([
            'Time = 0.1',
            'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2'
        ]);
        const other = first.series.map((entry) => ({
            series: { ...entry.series, runId: 'run-2' },
            samples: entry.samples.map((sample) => ({ ...sample }))
        }));
        const merged = mergeHistorySeriesPages(first.series, other);
        expect(merged).toHaveLength(first.series.length + other.length);
    });
});

describe('display helpers', () => {
    it('preserves first, last, and both extrema per bucket', () => {
        const samples = Array.from({ length: 1000 }, (_, index) => ({
            cursor: index + 1,
            step: index,
            value: index === 500 ? 1e9 : index === 700 ? -1e9 : Math.sin(index / 10),
            time: String(index),
            timeValue: index,
            timeUnit: 's' as const,
            iteration: index
        }));
        const downsampled = downsampleHistorySamples(samples, 40);
        expect(downsampled.length).toBeLessThanOrEqual(40);
        expect(downsampled[0]).toBe(samples[0]);
        expect(downsampled[downsampled.length - 1]).toBe(samples[999]);
        expect(downsampled.some((sample) => sample.value === 1e9)).toBe(true);
        expect(downsampled.some((sample) => sample.value === -1e9)).toBe(true);
        const extents = historySeriesExtents(samples);
        expect(extents?.minimum).toBe(-1e9);
        expect(extents?.maximum).toBe(1e9);
    });

    it('finds a large x gap and splits drawing segments', () => {
        const samples = [
            { cursor: 1, step: 0, value: 1, timeValue: 0, iteration: 0 },
            { cursor: 2, step: 1, value: 2, timeValue: 1, iteration: 1 },
            { cursor: 3, step: 2, value: 3, timeValue: 100, iteration: 2 },
            { cursor: 4, step: 3, value: 4, timeValue: 101, iteration: 3 }
        ];
        expect(historySeriesGaps(samples, 'time')).toHaveLength(1);
        expect(historySeriesSegments(samples, 'time').map((segment) => segment.length)).toEqual([2, 2]);
        const skippedStep = [
            { cursor: 1, step: 0, value: 1, timeValue: 0, iteration: 1 },
            { cursor: 2, step: 2, value: 2, timeValue: 1, iteration: 3 }
        ];
        expect(historySeriesGaps(skippedStep, 'time')).toHaveLength(1);
        expect(historySeriesGaps(skippedStep, 'iteration')).toHaveLength(1);
        const parsed = parse([
            'Time = 0.1',
            'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 1'
        ]);
        expect(historyAxes(parsed.series)).toEqual(['time', 'iteration']);
    });

    it('keeps skipped history visible after later pages reach the end', () => {
        const first = { state: 'incomplete', reason: 'line-too-long', bytesRead: 400, firstLine: 1 } as const;
        const middle = mergeHistoryCoverage(first, { state: 'incomplete', reason: 'more-available', bytesRead: 800 });
        const final = mergeHistoryCoverage(middle, { state: 'complete', bytesRead: 1000, lastLine: 14 });
        expect(final).toMatchObject({ state: 'incomplete', reason: 'line-too-long', firstLine: 1, lastLine: 14, bytesRead: 1000 });
        expect(
            mergeHistoryCoverage({ state: 'incomplete', reason: 'partial-line', bytesRead: 1 }, { state: 'complete', bytesRead: 2 }).state
        ).toBe('complete');
    });

    it('formats residual values and coverage text', () => {
        expect(formatHistoryValue(1e-7)).toBe('1.00e-7');
        expect(formatHistoryValue(0.1234)).toBe('0.1234');
        expect(summarizeHistoryCoverage({ state: 'complete', bytesRead: 2048, bytesTotal: 4096 })).toContain('Complete history');
        expect(summarizeHistoryCoverage({ state: 'incomplete', reason: 'log-missing', bytesRead: 0 })).toContain('unavailable');
    });
});

describe('exact write linking', () => {
    it('matches exact strings before numeric aliases', () => {
        const index = buildHistoryWriteIndex(inventory());
        const series = seriesNamed(
            parse(['Time = 1e-05', 'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 1']),
            'Ux',
            'first-per-step'
        ).series;
        const resolution = resolveHistoryWrite(
            series,
            { cursor: 2, step: 0, value: 0.1, time: '1e-05', timeValue: 0.00001, timeUnit: 's' },
            index
        );
        expect(resolution.status).toBe('linked');
        expect(resolution.match).toBe('exact');
        expect(resolution.write?.id).toBe('1e-05');
        const page = seriesNamed(
            parse(['Time = 1e-05', 'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 1']),
            'Ux',
            'first-per-step'
        );
        const linked = linkHistorySeriesWrites([page], index);
        expect(linked[0].samples[0].write).toBe('1e-05');
        expect(linked[0].samples[0].writeMatch).toBe('exact');
        expect(page.samples[0].write).toBeUndefined();
    });

    it('accepts a unique numeric alias and rejects an ambiguous one', () => {
        const index = buildHistoryWriteIndex(inventory());
        const series = seriesNamed(
            parse(['Time = 0.1', 'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 1']),
            'Ux',
            'first-per-step'
        ).series;
        expect(
            resolveHistoryWrite(series, { cursor: 2, step: 0, value: 0.1, time: '0.10', timeValue: 0.1, timeUnit: 's' }, index).match
        ).toBe('numeric');
        const ambiguous: FfnRunFieldsResult = {
            ...inventory(),
            regions: [
                {
                    id: 'default',
                    label: 'Default',
                    times: [
                        { id: '0.1', value: 0.1, fields: [] },
                        { id: '1e-01', value: 0.1, fields: [] }
                    ]
                }
            ]
        };
        const duplicate = buildHistoryWriteIndex(ambiguous);
        expect(
            resolveHistoryWrite(series, { cursor: 2, step: 0, value: 0.1, time: '0.10', timeValue: 0.1, timeUnit: 's' }, duplicate).status
        ).toBe('ambiguous');
    });

    it('rejects seconds-to-hours and missing regions', () => {
        const index = buildHistoryWriteIndex({ ...inventory(), timeUnit: 'h' });
        const series = seriesNamed(
            parse(['Time = 0.1', 'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 1']),
            'Ux',
            'first-per-step'
        ).series;
        expect(
            resolveHistoryWrite(series, { cursor: 2, step: 0, value: 0.1, time: '0.1', timeValue: 0.1, timeUnit: 's' }, index).status
        ).toBe('unit-mismatch');
        const solidSeries = { ...series, region: 'solid' };
        expect(
            resolveHistoryWrite(
                solidSeries,
                { cursor: 2, step: 0, value: 0.1, time: '1e-05', timeValue: 0.00001, timeUnit: 's' },
                buildHistoryWriteIndex(inventory())
            ).status
        ).toBe('region-unavailable');
        const fluidSeries = { ...series, region: 'fluid' };
        expect(
            resolveHistoryWrite(
                fluidSeries,
                { cursor: 2, step: 0, value: 0.1, time: '0.1', timeValue: 0.1, timeUnit: 's' },
                buildHistoryWriteIndex(inventory())
            ).status
        ).toBe('linked');
        expect(
            resolveHistoryWrite(
                series,
                { cursor: 2, step: 0, value: 0.1, time: '0.3', timeValue: 0.3, timeUnit: 's' },
                buildHistoryWriteIndex(inventory())
            ).status
        ).toBe('missing');
    });
});

describe('historySeriesCompatible', () => {
    it('requires the same quantity, unit, region, basis, and an axis', () => {
        const base = seriesNamed(
            parse(['Time = 0.1', 'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 1']),
            'Ux',
            'first-per-step'
        ).series;
        expect(historySeriesCompatible(base, { ...base, runId: 'run-2' }).compatible).toBe(true);
        expect(historySeriesCompatible(base, { ...base, unit: 'm/s' }).compatible).toBe(false);
        expect(historySeriesCompatible(base, { ...base, timeUnit: 'h' }).compatible).toBe(false);
        expect(historySeriesCompatible(base, { ...base, region: 'solid' }).compatible).toBe(false);
        expect(historySeriesCompatible(base, { ...base, basis: 'final-per-step' }).compatible).toBe(false);
        expect(historySeriesCompatible(base, { ...base, axes: ['time'] }).compatible).toBe(true);
        expect(historySeriesCompatible(base, { ...base, axes: [] }).compatible).toBe(false);
        expect(
            historySeriesCompatible({ ...base, axes: ['iteration'] }, { ...base, axes: ['iteration'], iterationBasis: 'explicit' })
                .compatible
        ).toBe(false);
    });
});
