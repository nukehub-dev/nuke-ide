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
import type { FestimExport, FestimSubdomain } from '../../../../common/festim-state-schema';
import {
    buildFestimExportSummary,
    formatSummaryNumber,
    resolveExportTargetName,
    summarizeCsvValues,
    summarizeExportCsv,
    summaryLabelForKind,
    summaryUnitForKind
} from './results-summary';

function exportWith(entry: Partial<FestimExport> & Pick<FestimExport, 'id' | 'kind'>): FestimExport {
    return entry as FestimExport;
}

describe('summarizeCsvValues', () => {
    it('reads the latest value and finite range from a single value column', () => {
        expect(summarizeCsvValues('t(s),H\n0,0\n1,2\n2,1\n')).toEqual({ latest: 1, min: 0, max: 2, rows: 3 });
    });

    it('aggregates every finite value column and counts data rows', () => {
        expect(summarizeCsvValues('t(s),H,D\n0,1,4\n1,3,2\n2,5,NaN\n')).toEqual({
            latest: 5,
            min: 1,
            max: 5,
            rows: 3
        });
    });

    it('uses the last finite value even when the final cells are non-finite', () => {
        expect(summarizeCsvValues('t(s),H,D\n0,1,4\n1,Infinity,NaN\n2,3,nan\n')).toEqual({
            latest: 3,
            min: 1,
            max: 4,
            rows: 2
        });
    });

    it('tolerates whitespace, semicolon, tab, quoted cells, and blank lines', () => {
        expect(summarizeCsvValues('\n0 1\n1 3\n\n')).toEqual({ latest: 3, min: 1, max: 3, rows: 2 });
        expect(summarizeCsvValues('t(s);H\n0;1.5\n1;2.5\n')).toEqual({ latest: 2.5, min: 1.5, max: 2.5, rows: 2 });
        expect(summarizeCsvValues('t(s)\tH\n0\t1\n1\t3\n')).toEqual({ latest: 3, min: 1, max: 3, rows: 2 });
        expect(summarizeCsvValues('"t(s)","H"\n"0","1.5"\n"1","2.5"\n')).toEqual({
            latest: 2.5,
            min: 1.5,
            max: 2.5,
            rows: 2
        });
    });

    it('never crashes on empty or malformed files', () => {
        expect(summarizeCsvValues('')).toBeUndefined();
        expect(summarizeCsvValues('   \n\n')).toBeUndefined();
        expect(summarizeCsvValues('not a csv')).toBeUndefined();
        expect(summarizeCsvValues('t(s),H\n')).toBeUndefined();
        expect(summarizeCsvValues('t(s),H\nrow,1\nzero,NaN\n1,\n')).toBeUndefined();
    });

    it('skips rows whose time cell is not numeric', () => {
        expect(summarizeCsvValues('time,H\nstart,1\n0,2\nend,3\n1,4\n')).toEqual({ latest: 4, min: 2, max: 4, rows: 2 });
    });
});

describe('summarizeExportCsv', () => {
    it('carries kind, label, unit, filename, and target into the summary row', () => {
        const row = summarizeExportCsv({
            exportId: 2,
            kind: 'TotalVolume',
            filename: 'inventory.csv',
            target: 'bulk',
            csv: 't(s),H\n0,0\n1,2\n2,1\n'
        });
        expect(row).toEqual({
            exportId: 2,
            kind: 'TotalVolume',
            label: 'Total volume',
            unit: 'atoms',
            filename: 'inventory.csv',
            latest: 1,
            min: 0,
            max: 2,
            rows: 3,
            target: 'bulk'
        });
    });

    it('skips profile exports so the chart remains the only profile surface', () => {
        expect(summarizeExportCsv({ exportId: 3, kind: 'Profile1D', csv: 't(s),x\n0,1\n1,2\n' })).toBeUndefined();
        expect(summarizeExportCsv({ exportId: 3, kind: 'profile', csv: 't(s),x\n0,1\n1,2\n' })).toBeUndefined();
    });

    it('returns undefined for malformed and empty CSVs', () => {
        expect(summarizeExportCsv({ exportId: 4, kind: 'AverageVolume', csv: '' })).toBeUndefined();
        expect(summarizeExportCsv({ exportId: 4, kind: 'AverageVolume', csv: 't(s),v\n' })).toBeUndefined();
        expect(summarizeExportCsv({ exportId: 4, kind: 'AverageVolume', csv: 'garbage' })).toBeUndefined();
    });
});

describe('export kind units and labels', () => {
    it('uses the authored units per derived kind', () => {
        expect(summaryUnitForKind('SurfaceFlux')).toBe('particles/m²/s');
        expect(summaryUnitForKind('TotalVolume')).toBe('atoms');
        expect(summaryUnitForKind('AverageVolume')).toBe('atoms/m³');
        expect(summaryUnitForKind('MaximumVolume')).toBe('atoms/m³');
        expect(summaryUnitForKind('TotalSurface')).toBe('atoms (surface integral)');
        expect(summaryUnitForKind('AverageSurface')).toBe('atoms/m²');
        expect(summaryUnitForKind('MaximumSurface')).toBe('atoms/m²');
        expect(summaryUnitForKind('MinimumSurface')).toBe('atoms/m²');
        expect(summaryUnitForKind('GasPressure')).toBe('Pa');
        expect(summaryUnitForKind('CustomQuantity')).toBeUndefined();
        expect(summaryUnitForKind('ReactionRateExport')).toBeUndefined();
    });

    it('labels known kinds and humanizes unknown ones', () => {
        expect(summaryLabelForKind('SurfaceFlux')).toBe('Surface flux');
        expect(summaryLabelForKind('total-volume')).toBe('Total volume');
        expect(summaryLabelForKind('maxvolume')).toBe('Maximum volume');
        expect(summaryLabelForKind('custom')).toBe('Custom quantity');
        expect(summaryLabelForKind('MyWeirdKind')).toBe('My Weird Kind');
    });

    it('normalizes legacy separators for units and target resolution', () => {
        expect(summaryUnitForKind('surface_flux')).toBe('particles/m²/s');
        expect(
            resolveExportTargetName(
                [
                    { id: 1, kind: 'volume', name: 'bulk' },
                    { id: 2, kind: 'surface', name: 'outer' }
                ],
                exportWith({ id: 1, kind: 'max-surface', surfaceId: 2 })
            )
        ).toBe('outer');
    });
});

describe('formatSummaryNumber', () => {
    it('formats plain and extreme magnitudes compactly', () => {
        expect(formatSummaryNumber(undefined)).toBe('—');
        expect(formatSummaryNumber(Number.NaN)).toBe('—');
        expect(formatSummaryNumber(0)).toBe('0');
        expect(formatSummaryNumber(0.0015)).toBe('0.0015');
        expect(formatSummaryNumber(1.234)).toBe('1.23');
        expect(formatSummaryNumber(123456)).toBe('1.23e+5');
        expect(formatSummaryNumber(1.5e-7)).toBe('1.5e-7');
        expect(formatSummaryNumber(1e21)).toBe('1e+21');
        expect(formatSummaryNumber(-2.5e-9)).toBe('-2.5e-9');
    });
});

describe('resolveExportTargetName', () => {
    const subdomains: FestimSubdomain[] = [
        { id: 1, kind: 'volume', name: 'bulk' },
        { id: 2, kind: 'volume', name: 'coating' },
        { id: 3, kind: 'surface', name: 'outer' },
        { id: 4, kind: 'surface', name: 'inner' },
        { id: 5, kind: 'volume' }
    ];

    it('resolves volume and surface ids in their own namespace', () => {
        expect(resolveExportTargetName(subdomains, exportWith({ id: 1, kind: 'TotalVolume', volumeId: 2 }))).toBe('coating');
        expect(resolveExportTargetName(subdomains, exportWith({ id: 2, kind: 'TotalVolume', subdomainId: 1 }))).toBe('bulk');
        expect(resolveExportTargetName(subdomains, exportWith({ id: 3, kind: 'SurfaceFlux', surfaceId: 3 }))).toBe('outer');
        expect(resolveExportTargetName(subdomains, exportWith({ id: 4, kind: 'SurfaceFlux', subdomainId: 4 }))).toBe('inner');
    });

    it('matches the run generator when a surface export references a volume id', () => {
        expect(resolveExportTargetName(subdomains, exportWith({ id: 5, kind: 'SurfaceFlux', surfaceId: 1 }))).toBe('bulk');
    });

    it('falls back to the first subdomain only when no target id is authored', () => {
        expect(resolveExportTargetName(subdomains, exportWith({ id: 6, kind: 'TotalVolume' }))).toBe('bulk');
        expect(resolveExportTargetName(subdomains, exportWith({ id: 7, kind: 'SurfaceFlux' }))).toBe('outer');
        expect(resolveExportTargetName(subdomains, exportWith({ id: 8, kind: 'CustomQuantity' }))).toBe('bulk');
        expect(resolveExportTargetName(subdomains, exportWith({ id: 9, kind: 'TotalVolume', volumeId: 0 }))).toBe('bulk');
    });

    it('leaves unknown or unnamed targets unresolved', () => {
        expect(resolveExportTargetName(subdomains, exportWith({ id: 10, kind: 'TotalVolume', volumeId: 99 }))).toBe(undefined);
        expect(resolveExportTargetName(subdomains, exportWith({ id: 11, kind: 'TotalVolume', volumeId: 5 }))).toBe(undefined);
        expect(resolveExportTargetName(subdomains, exportWith({ id: 12, kind: 'GasPressure' }))).toBeUndefined();
        // Temperature field exports carry no volume/species target and must not
        // resolve a subdomain for a heat-only project with no species.
        expect(resolveExportTargetName(subdomains, exportWith({ id: 13, kind: 'TemperatureExport' }))).toBeUndefined();
    });
});

describe('buildFestimExportSummary', () => {
    const subdomains: FestimSubdomain[] = [
        { id: 1, kind: 'volume', name: 'bulk' },
        { id: 3, kind: 'surface', name: 'outer' }
    ];

    it('builds one row per CSV export in export order and ignores profiles and unrelated files', () => {
        const rows = buildFestimExportSummary(
            {
                subdomains,
                exports: [
                    exportWith({
                        id: 11,
                        kind: 'TotalVolume',
                        filename: 'inventory.csv',
                        volumeId: 1,
                        name: 'Hydrogen inventory'
                    }),
                    exportWith({ id: 12, kind: 'SurfaceFlux', filename: 'flux.csv', surfaceId: 3 }),
                    exportWith({ id: 13, kind: 'Profile1D', filename: 'profile.csv', subdomainId: 1 }),
                    exportWith({ id: 14, kind: 'CustomQuantity', filename: 'custom.csv' })
                ]
            },
            [
                { path: '/run/inventory.csv', csv: 't(s),H\n0,1\n1,3\n' },
                { path: '/run/flux.csv', csv: 't(s),J\n0,2\n1,4\n' },
                { path: '/run/profile.csv', csv: 'x,c\n0,1\n' },
                { path: '/run/unrelated.csv', csv: 't(s),v\n0,9\n' }
            ]
        );

        expect(rows.map((row) => row.exportId)).toEqual([11, 12]);
        expect(rows[0]).toMatchObject({
            exportId: 11,
            kind: 'TotalVolume',
            label: 'Hydrogen inventory',
            unit: 'atoms',
            filename: 'inventory.csv',
            latest: 3,
            min: 1,
            max: 3,
            rows: 2,
            target: 'bulk',
            path: '/run/inventory.csv'
        });
        expect(rows[1]).toMatchObject({
            exportId: 12,
            label: 'Surface flux',
            unit: 'particles/m²/s',
            target: 'outer',
            path: '/run/flux.csv'
        });
    });

    it('matches the run-path and preview default filenames', () => {
        const rows = buildFestimExportSummary(
            {
                subdomains,
                exports: [
                    exportWith({ id: 21, kind: 'TotalVolume', volumeId: 1 }),
                    exportWith({ id: 22, kind: 'AverageVolume', volumeId: 1 })
                ]
            },
            [
                { path: '/run/inventory.csv', csv: 't(s),H\n0,1\n' },
                { path: '/run/average_volume_22.csv', csv: 't(s),c\n0,2\n' }
            ]
        );
        expect(rows.map((row) => row.exportId)).toEqual([21, 22]);
        expect(rows[1].filename).toBe('average_volume_22.csv');
    });

    it('matches custom relative and absolute filenames by basename', () => {
        const rows = buildFestimExportSummary(
            {
                subdomains,
                exports: [
                    exportWith({ id: 31, kind: 'SurfaceFlux', filename: '/tmp/reports/Flux.CSV', surfaceId: 3 }),
                    exportWith({ id: 32, kind: 'TotalVolume', filename: 'results\\inventory.csv', volumeId: 1 })
                ]
            },
            [
                { path: '/run/reports/flux.csv', csv: 't(s),J\n0,1\n' },
                { path: '/run/results/inventory.csv', csv: 't(s),H\n0,2\n' }
            ]
        );
        expect(rows.map((row) => row.exportId)).toEqual([31, 32]);
    });

    it('prefers an authored filename over the default names for the same kind', () => {
        const rows = buildFestimExportSummary(
            {
                subdomains,
                exports: [
                    exportWith({ id: 35, kind: 'TotalVolume', filename: 'custom.csv', volumeId: 1 }),
                    exportWith({ id: 36, kind: 'TotalVolume', volumeId: 1 })
                ]
            },
            [
                { path: '/run/inventory.csv', csv: 't(s),H\n0,1\n' },
                { path: '/run/custom.csv', csv: 't(s),H\n0,2\n' }
            ]
        );
        expect(rows.map((row) => [row.exportId, row.filename])).toEqual([
            [35, 'custom.csv'],
            [36, 'inventory.csv']
        ]);
    });

    it('consumes one source at most once and skips empty or malformed CSVs', () => {
        const rows = buildFestimExportSummary(
            {
                subdomains,
                exports: [
                    exportWith({ id: 41, kind: 'TotalVolume', filename: 'inventory.csv', volumeId: 1 }),
                    exportWith({ id: 42, kind: 'TotalVolume', filename: 'inventory.csv', volumeId: 1 }),
                    exportWith({ id: 43, kind: 'SurfaceFlux', filename: 'flux.csv', surfaceId: 3 })
                ]
            },
            [
                { path: '/run/inventory.csv', csv: 't(s),H\n0,1\n' },
                { path: '/run/flux.csv', csv: 't(s),J\n' }
            ]
        );
        expect(rows.map((row) => row.exportId)).toEqual([41]);
    });

    it('falls back to the CSV filename when the resolved target has no authored name', () => {
        const rows = buildFestimExportSummary(
            { subdomains: [{ id: 1, kind: 'volume' }], exports: [exportWith({ id: 51, kind: 'TotalVolume', volumeId: 1 })] },
            [{ path: '/run/inventory.csv', csv: 't(s),H\n0,1\n' }]
        );
        expect(rows[0].target).toBe('inventory.csv');
    });

    it('does not attach a target to exports without a surface or volume target', () => {
        const rows = buildFestimExportSummary(
            { subdomains, exports: [exportWith({ id: 61, kind: 'GasPressure', filename: 'gas_pressure.csv' })] },
            [{ path: '/run/gas_pressure.csv', csv: 't(s),P\n0,101325\n' }]
        );
        expect(rows[0].target).toBeUndefined();
        expect(rows[0].unit).toBe('Pa');
    });
});
