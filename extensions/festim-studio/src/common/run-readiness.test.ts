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

import { describe, it, expect } from 'vitest';
import { createDefaultFestimState } from './festim-state-schema';
import { computeReadiness, computeSetupChecklist } from './run-readiness';
import { buildFestimProjectTemplate } from './project-templates';

describe('FESTIM run readiness', () => {
    it('returns the eight checklist items in codegen order', () => {
        const ids = computeSetupChecklist(createDefaultFestimState()).map((item) => item.id);
        expect(ids).toEqual(['mesh', 'materials', 'species', 'sources', 'boundary-conditions', 'temperature', 'settings', 'exports']);
    });

    it('marks the empty default state not ready except for the defaulted settings', () => {
        const state = createDefaultFestimState();
        const checklist = computeSetupChecklist(state);
        const byId = new Map(checklist.map((item) => [item.id, item]));

        expect(byId.get('mesh')?.done).toBe(false);
        expect(byId.get('materials')?.done).toBe(false);
        expect(byId.get('species')?.done).toBe(false);
        expect(byId.get('sources')?.done).toBe(false);
        expect(byId.get('boundary-conditions')?.done).toBe(false);
        expect(byId.get('temperature')?.done).toBe(false);
        expect(byId.get('settings')?.done).toBe(true);
        expect(byId.get('exports')?.done).toBe(false);

        const readiness = computeReadiness(state);
        expect(readiness.ready).toBe(false);
        expect(readiness.missing).toEqual(['Mesh', 'Materials', 'Species', 'Sources', 'Boundary Conditions', 'Temperature', 'Exports']);
    });

    it('marks every shipped template ready', () => {
        for (const templateId of [
            'tds-1d',
            'monoblock-permeation',
            'arc-blanket',
            'permeator-probe',
            'cad-component-3d',
            'first-wall-benchmark'
        ] as const) {
            const state = buildFestimProjectTemplate(templateId);
            const checklist = computeSetupChecklist(state);
            expect(
                checklist.every((item) => item.done),
                `${templateId} should be fully done`
            ).toBe(true);
            const readiness = computeReadiness(state);
            expect(readiness.ready, `${templateId} should be ready`).toBe(true);
            expect(readiness.missing).toEqual([]);
        }
    });

    it('reports the first-missing label with a fix tab for an empty case', () => {
        const state = createDefaultFestimState();
        const firstMissing = computeSetupChecklist(state).find((item) => !item.done);
        expect(firstMissing?.label).toBe('Mesh');
        expect(firstMissing?.fixAction).toBe('mesh');
        expect(firstMissing?.detail).toBe('Not configured');
    });

    it('clears fixAction when an item is done', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        const checklist = computeSetupChecklist(state);
        for (const item of checklist) {
            expect(item.done).toBe(true);
            expect(item.fixAction).toBeUndefined();
        }
    });

    it('flags an unusable mesh even when the entry exists', () => {
        const state = createDefaultFestimState();
        state.mesh.push({ id: 1, kind: 'mesh1d', vertices: [0.02, 0.01] });
        const mesh = computeSetupChecklist(state).find((item) => item.id === 'mesh');
        expect(mesh?.done).toBe(false);
    });

    it('accepts an XDMF mesh only with both files', () => {
        const state = createDefaultFestimState();
        state.mesh.push({ id: 1, kind: 'xdmf', volumeFile: 'mesh.xdmf' });
        expect(computeSetupChecklist(state).find((item) => item.id === 'mesh')?.done).toBe(false);
        state.mesh[0].facetFile = 'facets.xdmf';
        expect(computeSetupChecklist(state).find((item) => item.id === 'mesh')?.done).toBe(true);
    });

    it('counts initial conditions as a source when no source exists', () => {
        const state = createDefaultFestimState();
        state.initialConditions.push({ id: 1, kind: 'concentration', value: 1e20 });
        const sources = computeSetupChecklist(state).find((item) => item.id === 'sources');
        expect(sources?.done).toBe(true);
        expect(sources?.detail).toBe('1 initial conditions');
    });

    it('marks the settings item not done when the solver settings are invalid', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        state.settings.elementImmobile = 'XX' as unknown as 'CG';
        const settings = computeSetupChecklist(state).find((item) => item.id === 'settings');
        expect(settings?.done).toBe(false);
        expect(settings?.detail).toContain('elementImmobile');
    });

    it('marks a transient case without a final time as not done', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        state.settings.finalTime = undefined;
        const settings = computeSetupChecklist(state).find((item) => item.id === 'settings');
        expect(settings?.done).toBe(false);
    });

    it('never throws on a null-ish state', () => {
        const checklist = computeSetupChecklist(undefined as never);
        expect(checklist).toHaveLength(8);
        expect(checklist.every((item) => !item.done)).toBe(true);
        expect(computeReadiness(undefined as never).ready).toBe(false);
    });
});
