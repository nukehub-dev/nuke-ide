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
import { computeFestimCoverage, coverageSurfaceTarget, coverageVolumeTarget } from './coverage';
import { createDefaultFestimState, type FestimState } from './festim-state-schema';

/** State with one XDMF mesh, one volume, three surfaces, and region links. */
function coverageState(): FestimState {
    const state = createDefaultFestimState();
    state.mesh.push({ id: 1, kind: 'xdmf', volumeFile: 'volume.xdmf', facetFile: 'facet.xdmf', meshDimension: 3 });
    state.materials.push({ id: 5, name: 'Tungsten' });
    state.subdomains.push(
        { id: 1, kind: 'volume', name: 'tile', materialId: 5, material: 'Tungsten' },
        { id: 1, kind: 'surface', name: 'front' },
        { id: 2, kind: 'surface', name: 'top' },
        { id: 3, kind: 'surface', name: 'bottom' }
    );
    state.regionLinks = [
        { selector: 'bottom', id: 3, kind: 'surface', role: 'symmetry' },
        { selector: 'front', id: 1, kind: 'surface', role: 'plasma' },
        { selector: 'tile', id: 1, kind: 'volume', materialId: 5 },
        { selector: 'top', id: 2, kind: 'surface', role: 'coolant' }
    ];
    state.boundaryConditions.push({ id: 7, kind: 'fixed-concentration', surfaceId: 1, value: 1e20 });
    state.sources.push({ id: 3, kind: 'particle', volumeId: 1 });
    state.initialConditions.push(
        { id: 9, kind: 'concentration', volumeId: 1, value: 0 },
        { id: 4, kind: 'temperature', volumeId: 1, value: 300 }
    );
    return state;
}

describe('computeFestimCoverage surfaces', () => {
    it('marks covered, symmetry no-flux, and unassigned surfaces', () => {
        const report = computeFestimCoverage(coverageState());
        expect(report.surfaces).toEqual([
            {
                id: 1,
                name: 'front',
                selector: 'front',
                role: 'plasma',
                bcIds: [7],
                status: 'covered',
                detail: 'Covered by 1 boundary condition.'
            },
            { id: 2, name: 'top', selector: 'top', role: 'coolant', bcIds: [], status: 'unassigned', detail: expect.any(String) },
            {
                id: 3,
                name: 'bottom',
                selector: 'bottom',
                role: 'symmetry',
                bcIds: [],
                status: 'no-flux',
                detail: 'Symmetry surface; the natural no-flux boundary needs no condition.'
            }
        ]);
        expect(report.counts).toEqual({
            surfaces: 3,
            covered: 1,
            noFlux: 1,
            unassigned: 1,
            volumes: 1,
            missingMaterials: 0
        });
    });

    it('treats wall/boundary roles without a BC as unassigned and normalizes role text', () => {
        const state = coverageState();
        state.regionLinks = [
            { selector: 'bottom', id: 3, kind: 'surface', role: ' Wall ' },
            { selector: 'front', id: 1, kind: 'surface', role: 'Plasma Facing' },
            { selector: 'tile', id: 1, kind: 'volume' },
            { selector: 'top', id: 2, kind: 'surface', role: 'Symmetry' }
        ];
        state.boundaryConditions = [];
        const report = computeFestimCoverage(state);
        expect(report.surfaces.map((surface) => surface.status)).toEqual(['unassigned', 'no-flux', 'unassigned']);
        expect(report.surfaces[0]).toMatchObject({ role: 'Plasma Facing', bcIds: [] });
        expect(report.counts.unassigned).toBe(2);
        expect(report.counts.noFlux).toBe(1);
    });

    it('honors surfaceId over the subdomainId alias when both are set', () => {
        const state = coverageState();
        state.boundaryConditions = [{ id: 2, kind: 'particle-flux', surfaceId: 2, subdomainId: 1, value: 1 }];
        const report = computeFestimCoverage(state);
        expect(report.surfaces.find((surface) => surface.id === 2)?.status).toBe('covered');
        expect(report.surfaces.find((surface) => surface.id === 1)?.status).toBe('unassigned');
    });
});

describe('computeFestimCoverage volumes', () => {
    it('binds materials by id and by authored name and counts sources/ICs', () => {
        const state = coverageState();
        state.subdomains.push({ id: 2, kind: 'volume', name: 'shield', material: 'tungsten' });
        state.regionLinks = [...(state.regionLinks ?? []), { selector: 'shield', id: 2, kind: 'volume' }];
        const report = computeFestimCoverage(state);
        expect(report.volumes).toEqual([
            {
                id: 1,
                name: 'tile',
                selector: 'tile',
                materialId: 5,
                materialName: 'Tungsten',
                sourceIds: [3],
                initialConditionIds: [4, 9],
                status: 'covered',
                detail: 'Tungsten · 1 source · 2 initial conditions'
            },
            {
                id: 2,
                name: 'shield',
                selector: 'shield',
                materialId: 5,
                materialName: 'Tungsten',
                sourceIds: [],
                initialConditionIds: [],
                status: 'covered',
                detail: 'Tungsten · 0 sources · 0 initial conditions'
            }
        ]);
        expect(report.counts.volumes).toBe(2);
        expect(report.counts.missingMaterials).toBe(0);
    });

    it('reports missing-material for an unbound volume and keeps source/IC context', () => {
        const state = coverageState();
        state.subdomains = [
            { id: 1, kind: 'volume', name: 'tile' },
            { id: 2, kind: 'volume', name: 'gap', materialId: 99, material: 'Unknown' }
        ];
        state.regionLinks = [{ selector: 'tile', id: 1, kind: 'volume' }];
        state.sources = [{ id: 2, kind: 'heat', volumeId: 2 }];
        const report = computeFestimCoverage(state);
        expect(report.volumes.map((volume) => volume.status)).toEqual(['missing-material', 'missing-material']);
        expect(report.volumes[1]).toMatchObject({
            materialId: 99,
            materialName: 'Unknown',
            sourceIds: [2],
            detail: 'No material bound · 1 source · 0 initial conditions'
        });
        expect(report.counts.missingMaterials).toBe(2);
    });

    it('keeps volume counts correct in the discontinuous family', () => {
        const state = coverageState();
        state.problemKind = 'discontinuous';
        state.species.push({ id: 1, name: 'H', mobile: true, subdomains: [1] });
        state.subdomains.push({ id: 2, kind: 'volume', name: 'plenum', materialId: 5 });
        state.sources.push({ id: 4, kind: 'particle', volumeId: 2 });
        const report = computeFestimCoverage(state);
        expect(report.volumes).toHaveLength(2);
        expect(report.volumes[1]).toMatchObject({ id: 2, sourceIds: [4], status: 'covered', materialId: 5 });
        expect(report.counts.volumes).toBe(2);
        expect(report.counts.missingMaterials).toBe(0);
    });
});

describe('computeFestimCoverage link advisories', () => {
    it('reports unknown ids, duplicate ids, duplicates, and missing selectors', () => {
        const state = coverageState();
        state.regionLinks = [
            { selector: 'front', id: 9, kind: 'surface', role: 'plasma' },
            { selector: '', id: 1, kind: 'surface' },
            { selector: 'top', id: 2, kind: 'surface' },
            { selector: 'top', id: 2, kind: 'surface' },
            { selector: 'missing_volume', id: 4, kind: 'volume' }
        ];
        const issues = computeFestimCoverage(state).linkIssues;
        expect(issues).toEqual(
            expect.arrayContaining([
                "Region link 'front' points at unknown surface subdomain 9.",
                'Region link 2 has no selector; the CAD binding is missing.',
                "Region link selector 'top' is duplicated.",
                'Region link id 2 is duplicated in the surface namespace.',
                "Region link 'missing_volume' points at unknown volume subdomain 4."
            ])
        );
    });

    it('warns for an exterior fallback without a BC and stays quiet once one exists', () => {
        const state = coverageState();
        state.subdomains = [
            { id: 1, kind: 'volume', name: 'tile', materialId: 5 },
            { id: 1, kind: 'surface', name: 'exterior' }
        ];
        state.regionLinks = [
            { selector: 'exterior', id: 1, kind: 'surface' },
            { selector: 'tile', id: 1, kind: 'volume' }
        ];
        state.boundaryConditions = [];
        expect(computeFestimCoverage(state).linkIssues.some((issue) => issue.includes('exterior fallback'))).toBe(true);
        state.boundaryConditions = [{ id: 1, kind: 'particle-flux', surfaceId: 1, value: 0 }];
        expect(computeFestimCoverage(state).linkIssues.some((issue) => issue.includes('exterior fallback'))).toBe(false);
    });

    it('reports named XDMF surfaces without a region link but not 1D surfaces', () => {
        const xdmf = coverageState();
        xdmf.regionLinks = (xdmf.regionLinks ?? []).filter((link) => link.selector !== 'front');
        expect(computeFestimCoverage(xdmf).linkIssues).toContain(
            "Surface 'front' has no region link; Show in CAD cannot resolve its selector."
        );

        const oneD = coverageState();
        oneD.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 1] }];
        oneD.regionLinks = [];
        expect(computeFestimCoverage(oneD).linkIssues).toEqual([]);
    });
});

describe('coverage focus targets', () => {
    it('focuses the first BC for a covered surface and the subdomain otherwise', () => {
        const report = computeFestimCoverage(coverageState());
        const covered = report.surfaces.find((surface) => surface.id === 1)!;
        const noFlux = report.surfaces.find((surface) => surface.id === 3)!;
        const unassigned = report.surfaces.find((surface) => surface.id === 2)!;
        expect(coverageSurfaceTarget(covered)).toEqual({ tabId: 'boundary-conditions', focusPath: 'boundaryConditions.7' });
        expect(coverageSurfaceTarget(noFlux)).toEqual({ tabId: 'mesh', focusPath: 'subdomains.3' });
        expect(coverageSurfaceTarget(unassigned)).toEqual({ tabId: 'mesh', focusPath: 'subdomains.2' });
    });

    it('focuses the material for a covered volume and the subdomain when missing', () => {
        const report = computeFestimCoverage(coverageState());
        expect(coverageVolumeTarget(report.volumes[0])).toEqual({ tabId: 'materials', focusPath: 'materials.5' });

        const missing = coverageState();
        missing.subdomains[0] = { id: 1, kind: 'volume', name: 'tile' };
        const missingVolume = computeFestimCoverage(missing).volumes[0];
        expect(coverageVolumeTarget(missingVolume)).toEqual({ tabId: 'mesh', focusPath: 'subdomains.1' });
    });
});
