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
// 3. Neither the name of the copyright holder nor the names of its
//    contributors may be used to endorse or promote products derived from
//    this software without specific prior written permission.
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
import { createDefaultFestimState } from './festim-state-schema';
import { buildNewProjectState } from './new-project';
import { buildFestimProjectTemplate, getFestimProjectTemplate } from './project-templates';

describe('buildNewProjectState', () => {
    it('builds a blank state and stamps the typed name', () => {
        const state = buildNewProjectState({ templateId: 'blank', name: 'Empty case', parameters: {} });

        expect(state.metadata.name).toBe('Empty case');
        expect(state.mesh).toEqual(createDefaultFestimState().mesh);
        expect(state.materials).toEqual([]);
        expect(state.species).toEqual([]);
    });

    it('forwards template parameters to the starter builder', () => {
        const state = buildNewProjectState({
            templateId: 'tds-1d',
            name: 'Thin wall',
            parameters: { thicknessUm: 50, implantTemperatureK: 700 }
        });
        const vertices = state.mesh[0].vertices ?? [];

        expect(state.metadata.name).toBe('Thin wall');
        expect(vertices[0]).toBe(0);
        expect(vertices[vertices.length - 1]).toBeCloseTo(50e-6, 15);
        expect(state.temperature[0]).toMatchObject({
            kind: 'expression',
            expr: '700 if t <= 450 else 700 + 8 * (t - 450)'
        });
    });

    it('returns fresh template state so the built project never shares defaults', () => {
        const template = getFestimProjectTemplate('tds-1d');
        expect(template).toBeDefined();
        const defaultName = template!.defaultState.metadata.name;

        const first = buildNewProjectState({ templateId: 'tds-1d', name: 'First', parameters: {} });
        first.materials[0].name = 'Mutated';
        first.mesh[0].vertices = [0, 1];

        const second = buildNewProjectState({ templateId: 'tds-1d', name: 'Second', parameters: {} });
        expect(second.materials[0].name).toBe('Tungsten');
        expect(second.mesh[0].vertices?.length).toBe(698);
        expect(getFestimProjectTemplate('tds-1d')!.defaultState.metadata.name).toBe(defaultName);
        expect(getFestimProjectTemplate('tds-1d')!.defaultState.materials[0].name).toBe('Tungsten');
    });

    it('keeps two direct template builds independent', () => {
        const first = buildFestimProjectTemplate('cad-component-3d');
        first.subdomains.push({ id: 9, kind: 'surface', x: 1 });
        const second = buildFestimProjectTemplate('cad-component-3d');

        expect(second.subdomains).toHaveLength(4);
    });
});
