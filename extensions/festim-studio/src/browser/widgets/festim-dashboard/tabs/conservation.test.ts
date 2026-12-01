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
import { createDefaultFestimState, type FestimExport, type FestimState } from '../../../../common/festim-state-schema';
import {
    CONSERVATION_FORMULA,
    CONSERVATION_TOLERANCE_PERCENT,
    buildFestimConservation,
    parseConservationSeries,
    type FestimConservationCsvSource
} from './conservation';

const INVENTORY_CSV = 't(s),Total H volume 1\n0,10\n1,7\n';
const FLUX_CSV = 't(s),H flux surface 2\n0,3\n1,3\n';

function balanceExport(entry: Partial<FestimExport> & Pick<FestimExport, 'id' | 'kind'>): FestimExport {
    return entry as FestimExport;
}

function baseState(): FestimState {
    const state = createDefaultFestimState();
    state.metadata.name = 'balance';
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'bulk' },
        { id: 2, kind: 'surface', name: 'left' }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.exports = [
        balanceExport({ id: 1, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'inventory.csv' }),
        balanceExport({ id: 2, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 2, filename: 'flux.csv' })
    ];
    state.boundaryConditions = [{ id: 1, kind: 'fixed-concentration', speciesId: 1, surfaceId: 2 }];
    return state;
}

function source(path: string, csv: string): FestimConservationCsvSource {
    return { path: `/case/${path}`, csv };
}

function build(state: FestimState, sources: FestimConservationCsvSource[], selection = {}): ReturnType<typeof buildFestimConservation> {
    return buildFestimConservation(state, sources, selection);
}

describe('parseConservationSeries', () => {
    it('reads one value column and keeps the header', () => {
        const parsed = parseConservationSeries('t(s),Total H volume 1\n0,10\n1,9.5\n');
        expect(parsed.issues).toEqual([]);
        expect(parsed.series).toEqual({
            points: [
                { t: 0, value: 10 },
                { t: 1, value: 9.5 }
            ],
            column: 0,
            columns: 1,
            header: 'Total H volume 1'
        });
    });

    it('selects the value column whose header names the species and surface', () => {
        const csv = 't(s),H flux surface 2,H flux surface 10\n0,3,7\n1,4,8\n';
        const parsed = parseConservationSeries(csv, { headerHints: ['H', 'surface 2'] });
        expect(parsed.issues).toEqual([]);
        expect(parsed.series?.header).toBe('H flux surface 2');
        expect(parsed.series?.points.map((point) => point.value)).toEqual([3, 4]);
    });

    it('does not guess between multiple matching value columns', () => {
        const csv = 't(s),H surface 2,H surface 2 copy\n0,3,7\n1,4,8\n';
        const parsed = parseConservationSeries(csv, { headerHints: ['H', 'surface 2'] });
        expect(parsed.series).toBeUndefined();
        expect(parsed.issues.join(' ')).toContain('matching');
    });

    it('accepts an explicit zero-based value column', () => {
        const parsed = parseConservationSeries('t(s),H,D\n0,3,7\n1,4,8\n', { column: 1 });
        expect(parsed.series?.header).toBe('D');
        expect(parsed.series?.points.map((point) => point.value)).toEqual([7, 8]);
    });

    it('reports non-finite and empty values instead of zero-filling them', () => {
        const parsed = parseConservationSeries('t(s),H\n0,3\n1,NaN\n2,\n3,4\n');
        expect(parsed.series?.points).toEqual([
            { t: 0, value: 3 },
            { t: 3, value: 4 }
        ]);
        expect(parsed.issues.join(' ')).toContain('2 empty or non-finite values');
        expect(parsed.issues.join(' ')).toContain('values are not zero-filled');
    });

    it('reports malformed rows and decreasing time', () => {
        const malformed = parseConservationSeries('t(s),H\n0,3\nnope,4\n');
        expect(malformed.issues.join(' ')).toContain('not a finite number');
        const decreasing = parseConservationSeries('t(s),H\n0,3\n2,4\n1,5\n');
        expect(decreasing.issues.join(' ')).toContain('time does not increase');
    });

    it('handles semicolons, tabs, quoted cells, and no header', () => {
        expect(parseConservationSeries('t(s);H\n0;1.5\n1;2.5\n').series?.points).toEqual([
            { t: 0, value: 1.5 },
            { t: 1, value: 2.5 }
        ]);
        expect(parseConservationSeries('t(s)\tH\n0\t1\n1\t2\n').series?.points).toHaveLength(2);
        expect(parseConservationSeries('"t(s)","H"\n"0","1.5"\n"1","2.5"\n').series?.points).toEqual([
            { t: 0, value: 1.5 },
            { t: 1, value: 2.5 }
        ]);
        expect(parseConservationSeries('0,1\n1,2\n').series?.header).toBeUndefined();
    });

    it('reports empty files and single samples', () => {
        expect(parseConservationSeries('').issues).toContain('CSV is empty.');
        expect(parseConservationSeries('t(s),H\n0,1\n').issues.join(' ')).toContain('at least two finite samples');
    });
});

describe('buildFestimConservation', () => {
    it('computes an outward-flux balance with the documented sign convention', () => {
        const result = build(baseState(), [source('inventory.csv', INVENTORY_CSV), source('flux.csv', FLUX_CSV)]);
        expect(result.status).toBe('checked');
        expect(result.formula).toBe(CONSERVATION_FORMULA);
        expect(result.signConvention).toContain('positive outward');
        expect(result.species).toEqual({ id: 1, name: 'H' });
        expect(result.window).toEqual({ start: 0, end: 1 });
        expect(result.inventoryDelta).toBeCloseTo(-3, 12);
        expect(result.cumulativeSurface).toBeCloseTo(3, 12);
        expect(result.residual).toBeCloseTo(0, 12);
        expect(result.relativeResidual).toBeCloseTo(0, 12);
        expect(result.exceedsTolerance).toBe(false);
        expect(result.missingTerms).toEqual([]);
        expect(result.dataIssues).toEqual([]);
    });

    it('treats a negative SurfaceFlux as inward and balances a rising inventory', () => {
        const result = build(baseState(), [
            source('inventory.csv', 't(s),Total H volume 1\n0,7\n1,10\n'),
            source('flux.csv', 't(s),H flux surface 2\n0,-3\n1,-3\n')
        ]);
        expect(result.status).toBe('checked');
        expect(result.inventoryDelta).toBeCloseTo(3, 12);
        expect(result.cumulativeSurface).toBeCloseTo(-3, 12);
        expect(result.residual).toBeCloseTo(0, 12);
    });

    it('warns above the 5 percent tolerance without dropping the checked status', () => {
        const result = build(baseState(), [
            source('inventory.csv', INVENTORY_CSV),
            source('flux.csv', 't(s),H flux surface 2\n0,2.5\n1,2.5\n')
        ]);
        expect(result.status).toBe('checked');
        expect(result.residual).toBeCloseTo(-0.5, 12);
        expect(result.relativeResidual).toBeCloseTo(-0.5 / 3, 12);
        expect(result.tolerancePercent).toBe(CONSERVATION_TOLERANCE_PERCENT);
        expect(result.exceedsTolerance).toBe(true);
    });

    it('reports a missing export as partial and never as conserved', () => {
        const state = baseState();
        state.exports = state.exports.filter((entry) => entry.kind !== 'SurfaceFlux');
        const result = build(state, [source('inventory.csv', INVENTORY_CSV)]);
        expect(result.status).toBe('partial');
        expect(result.hasSurfaceExport).toBe(false);
        expect(result.missingTerms).toContain('SurfaceFlux export for H');
        expect(result.inventoryDelta).toBeCloseTo(-3, 12);
        expect(result.cumulativeSurface).toBeUndefined();
        expect(result.residual).toBeUndefined();
        expect(result.notes.join(' ')).toContain('no comparable surface-flux window');
    });

    it('reports an authored export without a run artifact as partial', () => {
        const result = build(baseState(), [source('inventory.csv', INVENTORY_CSV)]);
        expect(result.status).toBe('partial');
        expect(result.hasSurfaceExport).toBe(true);
        expect(result.dataIssues.join(' ')).toContain('no run CSV matched flux.csv');
        expect(result.inventoryDelta).toBeCloseTo(-3, 12);
        expect(result.cumulativeSurface).toBeUndefined();
        expect(result.residual).toBeUndefined();
    });

    it('keeps a zero baseline checked with no relative residual', () => {
        const result = build(baseState(), [
            source('inventory.csv', 't(s),Total H volume 1\n0,0\n1,0\n'),
            source('flux.csv', 't(s),H flux surface 2\n0,0\n1,0\n')
        ]);
        expect(result.status).toBe('checked');
        expect(result.inventoryDelta).toBe(0);
        expect(result.cumulativeSurface).toBe(0);
        expect(result.residual).toBe(0);
        expect(result.relativeResidual).toBeUndefined();
        expect(result.exceedsTolerance).toBe(false);
    });

    it('marks sources and traps partial even when both terms exist', () => {
        const state = baseState();
        state.sources = [{ id: 1, kind: 'particle', speciesId: 1, value: 1, volumeId: 1 }];
        const withSource = build(state, [source('inventory.csv', INVENTORY_CSV), source('flux.csv', FLUX_CSV)]);
        expect(withSource.status).toBe('partial');
        expect(withSource.missingTerms.join(' ')).toContain('Particle source');
        expect(withSource.inventoryDelta).toBeCloseTo(-3, 12);
        expect(withSource.residual).toBeCloseTo(0, 12);
        expect(withSource.exceedsTolerance).toBe(false);

        const trapped = baseState();
        trapped.traps = [{ id: 1, mobileSpeciesId: 1, n: 1 }];
        const withTrap = build(trapped, [source('inventory.csv', INVENTORY_CSV), source('flux.csv', FLUX_CSV)]);
        expect(withTrap.status).toBe('partial');
        expect(withTrap.missingTerms.join(' ')).toContain('Trap');
    });

    it('reports a reaction that moves the selected species as partial', () => {
        const state = baseState();
        state.reactions = [
            { id: 1, kind: 'generic', reactants: [1], products: [] },
            { id: 2, kind: 'generic', argToSpecies: { c: 1 } }
        ];
        const result = build(state, [source('inventory.csv', INVENTORY_CSV), source('flux.csv', FLUX_CSV)]);
        expect(result.status).toBe('partial');
        expect(result.missingTerms.join(' ')).toContain('Reaction');
        expect(result.missingTerms).toHaveLength(2);
    });

    it('reports malformed flux data explicitly and leaves the term undefined', () => {
        const result = build(baseState(), [
            source('inventory.csv', INVENTORY_CSV),
            source('flux.csv', 't(s),H flux surface 2\n0,3\n1,NaN\n')
        ]);
        expect(result.status).toBe('partial');
        expect(result.inventoryDelta).toBeCloseTo(-3, 12);
        expect(result.cumulativeSurface).toBeUndefined();
        expect(result.residual).toBeUndefined();
        expect(result.dataIssues.join(' ')).toContain('non-finite');
        expect(result.dataIssues.join(' ')).toContain('not zero-filled');
    });

    it('selects one value column from a multi-column CSV', () => {
        const result = build(baseState(), [
            source('inventory.csv', 't(s),Total H volume 1,Total H volume 2\n0,10,99\n1,7,100\n'),
            source('flux.csv', 't(s),H flux surface 2,H flux surface 10\n0,3,7\n1,3,8\n')
        ]);
        expect(result.status).toBe('checked');
        expect(result.inventoryDelta).toBeCloseTo(-3, 12);
        expect(result.cumulativeSurface).toBeCloseTo(3, 12);
    });

    it('requires every volume and participating surface to be covered', () => {
        const state = baseState();
        state.subdomains = [
            { id: 1, kind: 'volume', name: 'bulk' },
            { id: 2, kind: 'volume', name: 'coating' },
            { id: 3, kind: 'surface', name: 'left' },
            { id: 4, kind: 'surface', name: 'right' }
        ];
        state.exports = [
            balanceExport({ id: 1, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'inventory.csv' }),
            balanceExport({ id: 2, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 3, filename: 'flux.csv' })
        ];
        state.boundaryConditions = [
            { id: 1, kind: 'fixed-concentration', speciesId: 1, surfaceId: 3 },
            { id: 2, kind: 'particle-flux', speciesId: 1, surfaceId: 4 }
        ];
        const result = build(state, [source('inventory.csv', INVENTORY_CSV), source('flux.csv', FLUX_CSV)]);
        expect(result.status).toBe('partial');
        expect(result.missingTerms.join(' ')).toContain('volume coating (id 2)');
        expect(result.missingTerms.join(' ')).toContain('surface right (id 4)');
    });

    it('scopes a selected surface and keeps the other boundary visible as missing', () => {
        const state = baseState();
        state.subdomains = [
            { id: 1, kind: 'volume', name: 'bulk' },
            { id: 2, kind: 'surface', name: 'left' },
            { id: 3, kind: 'surface', name: 'right' }
        ];
        state.exports = [
            balanceExport({ id: 1, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'inventory.csv' }),
            balanceExport({ id: 2, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 2, filename: 'left.csv' }),
            balanceExport({ id: 3, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 3, filename: 'right.csv' })
        ];
        state.boundaryConditions = [
            { id: 1, kind: 'fixed-concentration', speciesId: 1, surfaceId: 2 },
            { id: 2, kind: 'particle-flux', speciesId: 1, surfaceId: 3 }
        ];
        const result = build(
            state,
            [
                source('inventory.csv', INVENTORY_CSV),
                source('left.csv', 't(s),H flux surface 2\n0,3\n1,3\n'),
                source('right.csv', 't(s),H flux surface 3\n0,1\n1,1\n')
            ],
            { surfaceId: 2 }
        );
        expect(result.status).toBe('partial');
        expect(result.surface).toEqual({ id: 2, name: 'left' });
        expect(result.cumulativeSurface).toBeCloseTo(3, 12);
        expect(result.missingTerms.join(' ')).toContain('surface right (id 3)');
        expect(result.notes.join(' ')).toContain('not a whole-boundary balance');
    });

    it('integrates over the overlapping time window and interpolates inventory bounds', () => {
        const state = baseState();
        const result = build(state, [
            source('inventory.csv', 't(s),Total H volume 1\n0,10\n10,0\n'),
            source('flux.csv', 't(s),H flux surface 2\n2,1\n8,1\n')
        ]);
        expect(result.status).toBe('checked');
        expect(result.window).toEqual({ start: 2, end: 8 });
        expect(result.inventoryDelta).toBeCloseTo(-6, 12);
        expect(result.cumulativeSurface).toBeCloseTo(6, 12);
        expect(result.residual).toBeCloseTo(0, 12);
    });

    it('reports non-overlapping series as partial', () => {
        const result = build(baseState(), [
            source('inventory.csv', 't(s),Total H volume 1\n0,10\n1,9\n'),
            source('flux.csv', 't(s),H flux surface 2\n2,1\n3,1\n')
        ]);
        expect(result.status).toBe('partial');
        expect(result.dataIssues.join(' ')).toContain('do not overlap');
    });

    it('is unavailable when no balance exports target a species', () => {
        const state = baseState();
        state.exports = [];
        const result = build(state, []);
        expect(result.status).toBe('unavailable');
        expect(result.species).toBeUndefined();
        expect(result.missingTerms).toContain('TotalVolume inventory export');
        expect(result.missingTerms).toContain('SurfaceFlux export');
    });

    it('does not require an inventory export for a volume outside a restricted species', () => {
        const state = baseState();
        state.subdomains = [
            { id: 1, kind: 'volume', name: 'bulk' },
            { id: 2, kind: 'volume', name: 'coating' }
        ];
        state.species = [{ id: 1, name: 'H', mobile: true, subdomains: [1] }];
        state.exports = [
            balanceExport({ id: 1, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'inventory.csv' }),
            balanceExport({ id: 2, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 2, filename: 'flux.csv' })
        ];
        const result = build(state, [source('inventory.csv', INVENTORY_CSV), source('flux.csv', FLUX_CSV)]);
        expect(result.status).toBe('checked');
        expect(result.missingTerms).toEqual([]);
    });
});
