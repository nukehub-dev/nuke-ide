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
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { parseDataResourceJson } from './notebook-chart-table';
import { inspectedVariableDetailToTable } from './notebook-dataframe-inspector';
import { NotebookTableView } from './notebook-table-view';

function parseFixture(input: unknown) {
    const parsed = parseDataResourceJson(input);
    if (!parsed.ok) {
        throw new Error(parsed.reason);
    }
    return parsed.table;
}

describe('NotebookTableView enhanced markup', () => {
    it('shows dimensions, source, visible range, full focus value, scoped exports and host actions', () => {
        const longText = 'x'.repeat(600);
        const preview = parseFixture({
            schema: {
                fields: [
                    { name: 'label', type: 'string', extDtype: 'str' },
                    { name: 'value', type: 'number' }
                ],
                primaryKey: ['label'],
                pandas_version: '1.4.0'
            },
            data: [
                { label: longText, value: 1.25 },
                { label: 'beta', value: '=SUM(A1)' }
            ]
        });

        const html = renderToStaticMarkup(
            React.createElement(NotebookTableView, {
                table: {
                    ...preview,
                    totalRows: 250,
                    truncated: true,
                    warnings: ['Showing the first 2 of 250 rows.']
                },
                identityKey: 'table-1',
                caption: 'Preview table',
                onExportCsv: vi.fn(),
                onNotice: vi.fn(),
                onOpenInResults: vi.fn(),
                onReturnToCell: vi.fn()
            })
        );
        expect(html).toContain('data-identity="table-1"');
        expect(html).toContain('data-table-source="data-resource"');
        expect(html).toContain('250 rows × 2 columns');
        expect(html).toContain('showing 2 supplied preview rows');
        expect(html).toContain('Source: Notebook output (data resource)');
        expect(html).toContain('nuke-notebook-table-source-badge');
        expect(html).toContain('Notebook output');
        expect(html).toContain('Find');
        expect(html).toContain('aria-label="Search preview rows"');
        expect(html).toContain('Showing the first 2 of 250 rows. Search and sort cover the preview rows only.');
        expect(html).toContain('Nulls sort last.');
        expect(html).toContain('Showing rows 1-2 of 2 supplied preview rows.');
        expect(html).toContain('Filtering is off; search and sort apply only to the 2 supplied preview rows.');
        expect(html).toContain('Showing the first 2 of 250 rows.');
        expect(html).toContain('Export scope');
        expect(html).toContain('Selected cells (1×1)');
        expect(html).toContain('Visible rows (2)');
        expect(html).toContain('All supplied rows (2)');
        expect(html).toContain('Export CSV (raw numeric)');
        expect(html).toContain('Export CSV (spreadsheet-safe)');
        expect(html).toContain('Copy selection (TSV)');
        expect(html).toContain('Open in Results');
        expect(html).toContain('aria-sort="none"');
        expect(html).toContain('Sort by label');
        expect(html).toContain('Sort by value');
        expect(html).toContain('Focused cell: row 1, column 1 (label)');
        expect(html).toContain(longText);
        expect(html).not.toContain(' title=');
        expect(html).not.toContain('<script');
        expect(html).toContain('nuke-notebook-table-index');
        expect(html).toContain('Escape clears selection');
        expect(html).toContain('Enter/Return activates the focused cell');
    });

    it('renders explicit preview plot controls only with a host callback and two numeric columns', () => {
        const table = parseFixture({
            schema: {
                fields: [
                    { name: 'index', type: 'integer' },
                    { name: 'x', type: 'number' },
                    { name: 'y', type: 'number' },
                    { name: 'label', type: 'string' }
                ],
                primaryKey: ['index']
            },
            data: [
                { index: 0, x: 1, y: 2, label: 'a' },
                { index: 1, x: 2, y: null, label: 'b' }
            ]
        });
        const html = renderToStaticMarkup(
            React.createElement(NotebookTableView, {
                table,
                identityKey: 'plot-table',
                onPlotPreview: vi.fn()
            })
        );
        expect(html).toContain('Preview plot columns');
        expect(html).toContain('aria-label="Plot x column"');
        expect(html).toContain('aria-label="Plot y column"');
        expect(html).toContain('Plot preview');
        expect(html).toContain('Preview-based chart uses supplied rows only');
        expect(html).toContain('disabled=""');
        expect(html).not.toContain('>label</option>');

        const withoutCallback = renderToStaticMarkup(React.createElement(NotebookTableView, { table, identityKey: 'no-plot' }));
        expect(withoutCallback).not.toContain('Preview plot columns');
        expect(withoutCallback).not.toContain('Plot preview');
    });

    it('renders live variable snapshot source, timestamp and stale reason distinctly from saved outputs', () => {
        const result = inspectedVariableDetailToTable(
            {
                name: 'frame',
                typeName: 'DataFrame',
                kind: 'table',
                columns: ['a', 'b'],
                rows: [
                    ['1', 2],
                    ['3', null]
                ],
                totalRows: 20,
                totalColumns: 2,
                truncated: true
            },
            {
                inspectedAt: Date.UTC(2026, 11, 23, 10, 30),
                stale: true,
                staleReason: 'The kernel restarted after this snapshot.',
                snapshotSequence: 3,
                targetDisplayName: 'nuke'
            }
        );
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        const html = renderToStaticMarkup(
            React.createElement(NotebookTableView, {
                table: result.table,
                identityKey: 'variable:frame:3',
                caption: 'Live variable table'
            })
        );
        expect(html).toContain('data-table-source="live-variable-snapshot"');
        expect(html).toContain('live-snapshot');
        expect(html).toContain('Live kernel variable snapshot · not a saved output');
        expect(html).toContain('Source: Live kernel variable snapshot: frame (DataFrame)');
        expect(html).toContain('Snapshot captured 2026-12-23 10:30 UTC');
        expect(html).toContain('The kernel restarted after this snapshot.');
        expect(html).toContain('supplies 2 of 20 rows');
        expect(html).not.toContain(' title=');
    });

    it('keeps duplicate column labels separate and disables sorting on rounded numeric columns', () => {
        const duplicate = parseFixture({
            schema: {
                fields: [
                    { name: 'a', title: 'value', type: 'number' },
                    { name: 'b', title: 'value', type: 'number' }
                ]
            },
            data: [
                { a: 1, b: 10 },
                { a: 2, b: 20 }
            ]
        });
        const html = renderToStaticMarkup(React.createElement(NotebookTableView, { table: duplicate, identityKey: 'dup' }));
        expect(html).toContain('Sort by value, column 1');
        expect(html).toContain('Sort by value, column 2');
        expect(html).toContain('>1</td>');
        expect(html).toContain('>10</td>');
        expect(html.match(/role="columnheader"/g)).toHaveLength(2);

        const rounded = parseFixture({
            schema: {
                fields: [
                    { name: 'big', type: 'integer' },
                    { name: 'label', type: 'string' }
                ]
            },
            data: [{ big: 9223372036854775807, label: 'x' }]
        });
        const roundedHtml = renderToStaticMarkup(React.createElement(NotebookTableView, { table: rounded, identityKey: 'rounded' }));
        expect(roundedHtml).toContain('Sort by big is unavailable');
        expect(roundedHtml).toContain('safe integer range');
        expect(roundedHtml).toContain('unavailable');
        expect(roundedHtml).not.toContain(' title=');
    });

    it('keeps complete-data scope wording and hides export controls without a callback', () => {
        const complete = parseFixture({
            schema: { fields: [{ name: 'x', type: 'number' }] },
            data: [{ x: 1 }]
        });
        const html = renderToStaticMarkup(
            React.createElement(NotebookTableView, { table: complete, identityKey: 'complete', compact: true })
        );
        expect(html).toContain('Search and sort cover all 1 row.');
        expect(html).toContain('Search and sort cover all 1 row.');
        expect(html).toContain('Showing rows 1-1 of 1 supplied preview row.');
        expect(html).not.toContain('Export CSV');
        expect(html).toContain('nuke-notebook-table-view compact');
        expect(html).toContain('Focused cell: row 1, column 1 (x)');
    });
});
