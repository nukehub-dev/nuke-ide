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
import {
    FESTIM_PROJECT_TEMPLATE_DEFINITIONS,
    FESTIM_TEMPLATE_REF,
    buildFestimProjectTemplate,
    createBlankFestimProjectState,
    getFestimProjectTemplate,
    isTemplateValidated,
    listFestimProjectTemplates,
    previewFestimProjectTemplate
} from './project-templates';
import { createDefaultFestimState, validateFestimState } from './festim-state-schema';

describe('FESTIM project templates', () => {
    it('pins the FESTIM source commit', () => {
        expect(FESTIM_TEMPLATE_REF).toMatch(/^festim-dev\/FESTIM@[0-9a-f]{7,40}$/);
    });

    it('ships the five starters', () => {
        expect(FESTIM_PROJECT_TEMPLATE_DEFINITIONS.map((entry) => entry.id)).toEqual([
            'tds-1d',
            'monoblock-permeation',
            'arc-blanket',
            'permeator-probe',
            'cad-component-3d'
        ]);
        expect(listFestimProjectTemplates()).toHaveLength(5);
        for (const template of listFestimProjectTemplates()) {
            expect(template.defaultState).toBeDefined();
            expect(template.whatYouGet.length).toBeGreaterThan(0);
        }
    });

    it('opens every template already validated', () => {
        for (const template of listFestimProjectTemplates()) {
            const result = validateFestimState(template.defaultState);
            expect(result.valid).toBe(true);
            expect(result.summary).toEqual(expect.objectContaining({ errors: 0 }));
            expect(isTemplateValidated(template.id)).toBe(true);
        }
    });

    it('builds the 1D TDS case with one trap and transient inventory', () => {
        const state = buildFestimProjectTemplate('tds-1d', { thicknessMm: 1, temperatureK: 573 });
        expect(state.mesh[0].kind).toBe('mesh1d');
        expect(state.materials[0].name).toBe('Tungsten');
        expect(state.species).toHaveLength(1);
        expect(state.implicitSpecies ?? []).toHaveLength(0);
        expect(state.traps).toHaveLength(1);
        expect(state.settings.transient).toBe(true);
        expect(state.exports.map((entry) => entry.kind)).toContain('TotalVolume');
        expect(state.exports.map((entry) => entry.kind)).toContain('SurfaceFlux');
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the monoblock case with two tiled volumes', () => {
        const state = buildFestimProjectTemplate('monoblock-permeation', { armourMm: 0.5, substrateMm: 1.5, temperatureK: 773 });
        const volumes = state.subdomains.filter((entry) => entry.kind === 'volume');
        expect(volumes).toHaveLength(2);
        expect(volumes.map((entry) => entry.borders)).toEqual([
            [0, 0.0005],
            [0.0005, 0.002]
        ]);
        // The shared material boundary must be an actual mesh vertex; otherwise
        // cells straddle the border and FESTIM leaves them untagged.
        expect(state.mesh[0].vertices).toContain(0.0005);
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the ARC blanket as a cylindrical PbLi annulus', () => {
        const state = buildFestimProjectTemplate('arc-blanket', { innerRadiusMm: 10, outerRadiusMm: 20, temperatureK: 873 });
        expect(state.mesh[0].coordinateSystem).toBe('cylindrical');
        expect(state.materials[0].name).toBe('PbLi');
        expect(state.sources[0].value).toBe(1e18);
        expect(state.exports.map((entry) => entry.kind)).toEqual(['Profile1D', 'SpeciesExport']);
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the permeator probe as a steady spherical pebble', () => {
        const state = buildFestimProjectTemplate('permeator-probe', { radiusMm: 1, temperatureK: 673 });
        expect(state.mesh[0].coordinateSystem).toBe('spherical');
        expect(state.settings.transient).toBe(false);
        expect(state.boundaryConditions[0].kind).toBe('henry');
        expect(state.exports.map((entry) => entry.kind)).toEqual(['Profile1D', 'SpeciesExport']);
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the 3D layered component on the bundled XDMF mesh', () => {
        const state = buildFestimProjectTemplate('cad-component-3d');
        expect(state.mesh[0]).toEqual(
            expect.objectContaining({
                kind: 'xdmf',
                meshDimension: 3,
                volumeFile: 'festim-meshes/cad-component-3d/volume.xdmf',
                facetFile: 'festim-meshes/cad-component-3d/facet.xdmf',
                meshName: 'Grid',
                volumeMeshtagsName: 'Grid',
                surfaceMeshtagsName: 'Grid'
            })
        );
        expect(state.subdomains.filter((entry) => entry.kind === 'volume')).toHaveLength(2);
        expect(state.subdomains.filter((entry) => entry.kind === 'surface')).toHaveLength(2);
        expect(state.boundaryConditions.map((entry) => entry.kind)).toEqual(['fixed-concentration', 'fixed-concentration']);
        expect(state.exports.map((entry) => entry.kind)).toEqual(['SpeciesExport', 'TotalVolume', 'TotalVolume']);
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('clamps out-of-range parameters instead of failing', () => {
        const state = buildFestimProjectTemplate('tds-1d', { thicknessMm: 500, temperatureK: -1 });
        expect(validateFestimState(state).valid).toBe(true);
        const vertices = state.mesh[0].vertices ?? [];
        expect(vertices[vertices.length - 1]).toBeCloseTo(0.005);
    });

    it('previews one line per template', () => {
        for (const template of FESTIM_PROJECT_TEMPLATE_DEFINITIONS) {
            const preview = previewFestimProjectTemplate(template.id);
            expect(preview.length).toBeGreaterThan(0);
            expect(preview).not.toContain('\n');
        }
    });

    it('looks up and falls back cleanly', () => {
        expect(getFestimProjectTemplate('tds-1d')?.id).toBe('tds-1d');
        expect(getFestimProjectTemplate('missing')).toBeUndefined();
        expect(buildFestimProjectTemplate('missing')).toEqual(expect.objectContaining({ mesh: [] }));
        expect(createBlankFestimProjectState()).toEqual(createDefaultFestimState());
    });
});
