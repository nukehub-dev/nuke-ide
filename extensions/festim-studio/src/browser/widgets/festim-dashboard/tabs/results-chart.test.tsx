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

import { describe, expect, it } from 'vitest';
import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FESTIM_CHART_SERIES_COLORS, NativeCsvChart, derivedSeriesChartColor } from './results-chart';

const PRIMARY = [
    { t: 0, value: 1 },
    { t: 1, value: 3 }
];
const DERIVED = [
    { t: 0, value: 11 },
    { t: 1, value: 33 }
];

describe('NativeCsvChart', () => {
    it('keeps the single-series chart free of a legend', () => {
        const html = renderToStaticMarkup(
            <NativeCsvChart series={[{ key: 'primary', label: 'H flux', points: PRIMARY }]} xLabel="t (s)" yLabel="H flux" />
        );
        expect(html).toContain('festim-chart-svg');
        expect(html).toContain('<polyline');
        expect(html).toContain('festim-chart-point');
        expect(html).not.toContain('festim-chart-legend');
        expect(html).toContain('H flux vs t (s) (2 rows)');
    });

    it('renders multiple series with a legend and distinct stable strokes', () => {
        const html = renderToStaticMarkup(
            <NativeCsvChart
                series={[
                    { key: 'primary', label: 'H flux', points: PRIMARY },
                    { key: 'derived-1', label: 'Total flux', color: derivedSeriesChartColor(1), points: DERIVED }
                ]}
                xLabel="t (s)"
                yLabel="value (multiple series)"
            />
        );
        expect(html.match(/<polyline/g)).toHaveLength(2);
        expect(html).toContain('aria-label="Chart series"');
        expect(html).toContain('H flux');
        expect(html).toContain('Total flux');
        expect(html).toContain(`stroke:${FESTIM_CHART_SERIES_COLORS[0]}`);
        expect(html).toContain(`background-color:${FESTIM_CHART_SERIES_COLORS[0]}`);
        expect(html).toContain('2 series · 4 points');
    });

    it('assigns palette colors by saved id and wraps after the palette', () => {
        expect(derivedSeriesChartColor(1)).toBe(FESTIM_CHART_SERIES_COLORS[0]);
        expect(derivedSeriesChartColor(2)).toBe(FESTIM_CHART_SERIES_COLORS[1]);
        expect(derivedSeriesChartColor(1 + FESTIM_CHART_SERIES_COLORS.length)).toBe(FESTIM_CHART_SERIES_COLORS[0]);
        expect(derivedSeriesChartColor(0)).toBe(FESTIM_CHART_SERIES_COLORS[0]);
    });
});
