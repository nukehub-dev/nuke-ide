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
import { buildSyntheticBinsApplied, buildSyntheticPointApplied, syntheticReferenceSource } from './reference-fixtures.test-support';
import type { Applied, Metric, Row } from './reference-types';
import {
    buildReferenceTableDetailFields,
    planReferenceTableLayout,
    ReferenceTable,
    REFERENCE_TABLE_COMPACT_WIDTH,
    REFERENCE_TABLE_MAX_ROWS
} from './reference-table';
import { formatReferenceNumber, metricLabel } from './reference-export';

function renderTable(applied: Applied, metric: Metric = 'relative'): string {
    return renderToStaticMarkup(React.createElement(ReferenceTable, { applied, metric }));
}

function withRowCount(applied: Applied, count: number): Applied {
    const rows: Row[] = [];
    for (let index = 0; index < count; index += 1) {
        rows.push({
            index,
            delta: { value: 1 },
            relative: index === 1 ? { value: null, reason: 'zero-reference' } : { value: 0.5 },
            ratio: index === 1 ? { value: null, reason: 'zero-reference' } : { value: 1.5 }
        });
    }
    const x = Array.from({ length: count }, (_value, index) => index);
    const referenceValues = Array.from({ length: count }, (_value, index) => (index === 1 ? 0 : 2));
    const calculationValues = Array.from({ length: count }, () => 3);
    return {
        ...applied,
        reference: { ...applied.reference, grid: { kind: 'points', x }, values: referenceValues },
        calculation: { ...applied.calculation, grid: { kind: 'points', x }, values: calculationValues },
        rows
    };
}

describe('ReferenceTable full layout', () => {
    it('leads with full columns, full precision, supplied u and mask reasons', () => {
        const applied = buildSyntheticPointApplied();
        const html = renderTable(applied, 'relative');
        expect(html).toContain('Applied comparison table');
        expect(html).toContain('Time (s)');
        expect(html).toContain('Reference');
        expect(html).toContain('supplied u');
        expect(html).toContain('Calculation');
        expect(html).toContain('Signed residual (V)');
        expect(html).toContain('Relative difference');
        expect(html).toContain('Calculation / reference');
        expect(html).not.toContain('>C/E<');
        expect(html).toContain('Mask reasons');
        expect(html).toContain('0.000001');
        expect(html).toContain('1e-8');
        expect(html).toContain('8e-7');
        expect(formatReferenceNumber(1e-6)).toBe('0.000001');
        expect(formatReferenceNumber(8e-7)).toBe('8e-7');
        expect(html).toContain('not supplied');
        expect(html).toContain('zero reference');
        expect(html).toContain('Relative difference: zero reference');
        expect(html).toContain('Calculation / reference: zero reference');
        expect(html).toContain('4 aligned rows');
        expect(html).toContain('Relative difference 3 shown, 1 masked');
        expect(html).toContain('zero reference');
        expect(html).not.toContain(' title=');
        expect(html).not.toContain('<script');
        const headers = Array.from(html.matchAll(/<th scope="row">([^<]*)<\/th>/g)).map((match) => match[1]);
        expect(headers).toEqual(['0', '1', '2', '3']);
    });

    it('renders bins coordinate bounds with experiment ratio label C/E', () => {
        const base = buildSyntheticBinsApplied();
        const applied: Applied = {
            ...base,
            reference: {
                ...base.reference,
                source: syntheticReferenceSource({
                    digest: '3'.repeat(64),
                    label: 'Synthetic bin reference',
                    evidence: 'experiment',
                    citation: 'Synthetic test citation, table 2'
                })
            }
        };
        const html = renderTable(applied, 'ratio');
        expect(html).toContain('Energy (eV)');
        expect(html).toContain('>1\u20132<');
        expect(html).toContain('>2\u20134<');
        expect(html).toContain('>4\u20138<');
        expect(html).toContain('>C/E<');
        expect(html).not.toContain('Calculation / reference');
        expect(html).toContain('C/E 2 shown, 1 masked');
        expect(html).toContain('zero reference');
    });

    it('keeps every row in original order and caps the preview at 200 rows with a summary', () => {
        const base = buildSyntheticPointApplied();
        const exactly = withRowCount(base, REFERENCE_TABLE_MAX_ROWS);
        const exactHtml = renderTable(exactly, 'delta');
        expect(exactHtml).toContain('200 aligned rows');
        const over = withRowCount(base, REFERENCE_TABLE_MAX_ROWS + 1);
        const overHtml = renderTable(over, 'delta');
        expect(overHtml).toContain('201');
        expect(overHtml).toContain('first 200');
        const rowHeads = Array.from(overHtml.matchAll(/<th scope="row">([^<]*)<\/th>/g));
        expect(rowHeads).toHaveLength(200);
        expect(rowHeads[0][1]).toBe('0');
        expect(rowHeads[199][1]).toBe('199');
    });

    it('shows a complete-mask explanation while retaining all rows', () => {
        const applied = buildSyntheticPointApplied();
        const fullyMasked: Applied = {
            ...applied,
            rows: applied.rows.map((row) => ({
                ...row,
                relative: { value: null, reason: 'nonfinite-result' }
            }))
        };
        const html = renderTable(fullyMasked, 'relative');
        expect(html).toContain('All 4 rows are masked for Relative difference');
        expect(html).toContain('nonfinite result');
        expect(html).toContain('Relative difference: nonfinite result');
        expect(html).toContain('4 aligned rows');
        expect(html).not.toContain('NaN');
    });
});

describe('ReferenceTable compact/expanded plan', () => {
    it('plans compact and expanded detail columns for narrow widths only', () => {
        expect(REFERENCE_TABLE_COMPACT_WIDTH).toBe(600);
        const compact = planReferenceTableLayout(226, false);
        expect(compact).toEqual({
            compact: true,
            expanded: false,
            showFullColumns: false,
            showExpandedDetails: false,
            canExpand: true
        });
        const expanded = planReferenceTableLayout(360, true);
        expect(expanded).toEqual({
            compact: true,
            expanded: true,
            showFullColumns: false,
            showExpandedDetails: true,
            canExpand: true
        });
        expect(planReferenceTableLayout(560, false).compact).toBe(true);
        const wide = planReferenceTableLayout(760, true);
        expect(wide).toEqual({
            compact: false,
            expanded: true,
            showFullColumns: true,
            showExpandedDetails: false,
            canExpand: false
        });
        expect(planReferenceTableLayout(undefined, false)).toEqual({
            compact: false,
            expanded: false,
            showFullColumns: true,
            showExpandedDetails: false,
            canExpand: false
        });
        expect(planReferenceTableLayout(0, false).compact).toBe(false);
        expect(planReferenceTableLayout(-5, false).compact).toBe(false);
    });

    it('uses a roving row tab stop with keyboard-accessible active row semantics', () => {
        const applied = buildSyntheticPointApplied();
        const html = renderToStaticMarkup(
            React.createElement(ReferenceTable, {
                applied,
                metric: 'relative',
                activeRow: 1,
                onRowSelect: vi.fn()
            })
        );
        const rows = html.match(/<tr[^>]*nuke-reference-table-row[^>]*>/g) ?? [];
        expect(rows).toHaveLength(4);
        expect(rows[1]).toContain('tabindex="0"');
        expect(rows[0]).toContain('tabindex="-1"');
        expect(rows[2]).toContain('tabindex="-1"');
        expect(rows[3]).toContain('tabindex="-1"');
        expect(rows[1]).toContain('aria-current="true"');
        expect(rows[0]).not.toContain('aria-current');
        expect(rows[1]).toContain('nuke-reference-table-row-active');
        expect((rows.join('').match(/tabindex="0"/g) ?? []).length).toBe(1);

        const fallbackHtml = renderToStaticMarkup(
            React.createElement(ReferenceTable, {
                applied,
                metric: 'delta',
                onRowSelect: vi.fn()
            })
        );
        const fallbackRows = fallbackHtml.match(/<tr[^>]*nuke-reference-table-row[^>]*>/g) ?? [];
        expect(fallbackRows[0]).toContain('tabindex="0"');
        expect(fallbackRows[1]).toContain('tabindex="-1"');

        const noCallbackHtml = renderTable(applied, 'delta');
        expect(noCallbackHtml).not.toMatch(/<tr[^>]+tabindex="0"/);
        expect(noCallbackHtml).toContain('aria-label="Scrollable aligned data"');
        expect(noCallbackHtml).not.toContain('aria-current');
    });

    it('keeps the active-row cue visible under forced colors', () => {
        const css = fs.readFileSync(path.resolve(__dirname, 'reference-figure.css'), 'utf8');
        const forcedColorsBlock = css.slice(css.indexOf('@media (forced-colors: active)'));
        expect(forcedColorsBlock).toMatch(/\.nuke-reference-table-row-active[\s\S]*outline:\s*2px solid Highlight/);
        expect(forcedColorsBlock).toMatch(/\.nuke-reference-table-row:focus-visible[\s\S]*outline:\s*2px solid Highlight/);
        expect(css).toMatch(/\.nuke-reference-table-row:focus-visible\s*\{[^}]*outline:\s*2px solid/);
    });

    it('builds expanded detail fields with full precision, both sides and mask reasons', () => {
        const applied = buildSyntheticPointApplied();
        const fields = buildReferenceTableDetailFields(applied, 'relative', 1);
        const map = new Map(fields.map((field) => [field.label, field.value]));
        expect(map.get('Reference value (V)')).toContain('0');
        expect(map.get('Reference supplied u (V)')).toContain('0.1');
        expect(map.get('Calculation value (V)')).toContain('1');
        expect(map.get('Calculation supplied u (V)')).toBe('not supplied');
        expect(map.get('Signed residual (V)')).toContain('1');
        expect(map.get('Relative difference')).toContain('Masked: zero reference');
        expect(map.get('Calculation / reference')).toContain('Masked: zero reference');
        expect(map.get('Mask reasons')).toContain('Relative difference: zero reference');
        expect(map.get('Mask reasons')).toContain('Calculation / reference: zero reference');
        const deltaFields = buildReferenceTableDetailFields(applied, 'delta', 3);
        const deltaMap = new Map(deltaFields.map((field) => [field.label, field.value]));
        expect(deltaMap.get('Signed residual (V)')).toBe(formatReferenceNumber(-2e-7));
        expect(deltaMap.get('Relative difference')).toBe('-0.2');
        expect(deltaMap.get('Calculation / reference')).toBe('0.8');
        expect(metricLabel(applied, 'relative')).toBe('Relative difference');
    });
});
