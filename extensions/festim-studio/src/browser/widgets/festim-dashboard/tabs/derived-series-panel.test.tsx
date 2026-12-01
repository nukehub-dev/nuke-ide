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

import { describe, expect, it, vi } from 'vitest';
import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { FestimRunHistoryDerivedSeries } from '../../../../common/festim-state-schema';
import { DerivedSeriesPanel } from './derived-series-panel';
import type { FestimDerivedSourceCandidate } from './derived-series';

const SOURCES: FestimDerivedSourceCandidate[] = [
    {
        key: '/run/left.csv::left',
        exportId: 1,
        name: 'left_flux',
        label: 'left flux',
        filename: 'left.csv',
        column: 'left',
        unit: 'particles/m²/s',
        csv: 't(s),left\n0,1\n1,2\n2,3\n'
    },
    {
        key: '/run/right.csv::right',
        exportId: 2,
        name: 'right_flux',
        label: 'right flux',
        filename: 'right.csv',
        column: 'right',
        unit: 'particles/m²/s',
        csv: 't(s),right\n0,10\n1,20\n2,30\n'
    }
];

const SAVED: FestimRunHistoryDerivedSeries[] = [
    {
        id: 1,
        name: 'Total desorption flux',
        unit: 'particles/m²/s',
        expression: 'left_flux + right_flux',
        sources: [
            { exportId: 1, name: 'left_flux', label: 'left flux', column: 'left', filename: 'left.csv' },
            { exportId: 2, name: 'right_flux', label: 'right flux', column: 'right', filename: 'right.csv' }
        ],
        latest: 33,
        min: 11,
        max: 33,
        samples: 3,
        alignment: 'exact'
    }
];

describe('DerivedSeriesPanel', () => {
    it('renders an empty state and a disabled add action without CSV artifacts', () => {
        const html = renderToStaticMarkup(
            <DerivedSeriesPanel sources={[]} saved={[]} editable={false} onSave={vi.fn()} onRemove={vi.fn()} onExportCsv={vi.fn()} />
        );
        expect(html).toContain('Combined CSV series');
        expect(html).toContain('No derived series');
        expect(html).toContain('festim-derived-series-open');
        expect(html).toContain('disabled=""');
        expect(html).toContain('not linked to a successful recorded run');
        expect(html).not.toContain(' title=');
    });

    it('lists saved series with their expression, summary, sources, and actions', () => {
        const html = renderToStaticMarkup(
            <DerivedSeriesPanel sources={SOURCES} saved={SAVED} editable onSave={vi.fn()} onRemove={vi.fn()} onExportCsv={vi.fn()} />
        );
        expect(html).toContain('Total desorption flux');
        expect(html).toContain('left_flux + right_flux');
        expect(html).toContain('particles/m²/s');
        expect(html).toContain('latest 33');
        expect(html).toContain('range 11–33');
        expect(html).toContain('3 samples');
        expect(html).toContain('Sources: left flux · left, right flux · right');
        expect(html).toContain('aria-label="Remove Total desorption flux"');
        expect(html).toContain('aria-label="Download Total desorption flux as CSV"');
        expect(html).not.toContain('festim-derived-series-unavailable');
        expect(html).not.toContain(' title=');
    });

    it('keeps the recorded summary when the run artifacts are no longer loaded', () => {
        const html = renderToStaticMarkup(
            <DerivedSeriesPanel sources={[]} saved={SAVED} editable onSave={vi.fn()} onRemove={vi.fn()} onExportCsv={vi.fn()} />
        );
        expect(html).toContain('latest 33');
        expect(html).toContain('not loaded');
        expect(html).toContain('aria-label="Download Total desorption flux as CSV"');
        expect(html).toContain('disabled=""');
    });

    it('disables edits when the artifact set is not linked to a recorded run', () => {
        const html = renderToStaticMarkup(
            <DerivedSeriesPanel
                sources={SOURCES}
                saved={SAVED}
                editable={false}
                onSave={vi.fn()}
                onRemove={vi.fn()}
                onExportCsv={vi.fn()}
            />
        );
        expect(html).toContain('latest 33');
        expect(html).toContain('aria-label="Remove Total desorption flux"');
        expect(html).toContain('not linked to a successful recorded run');
        expect(html).not.toContain('not loaded');
    });
});
