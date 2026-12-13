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
import { createDefaultOpenFOAMState } from '../../common/openfoam-state-schema';
import type { OpenFOAMCaseState } from '../../common/openfoam-state-schema';
import { applyFormToState, formFromState, projectNameFromPath } from './openfoam-project-model';
import { createDefaultOpenFOAMForm } from './openfoam-dashboard-model';

function builtState(): OpenFOAMCaseState {
    const state = createDefaultOpenFOAMState();
    state.metadata.name = 'Opened case';
    state.mesh.length = 2;
    state.mesh.crossSection = [0.2, 0.3];
    state.mesh.cells = 80;
    state.run.endTime = 4;
    state.run.deltaT = 1e-8;
    state.run.writeInterval = 2;
    state.run.processes = 4;
    state.nuclearData.zones[0].fuelFraction = 0.6;
    state.artifacts = {
        projectFile: '/workspace/cases/opened-case.nuke-openfoam',
        caseDirectory: '/workspace/cases/opened-case'
    };
    return state;
}

describe('projectNameFromPath', () => {
    it('strips the project suffix from either separator style', () => {
        expect(projectNameFromPath('/workspace/a/case-one.nuke-openfoam')).toBe('case-one');
        expect(projectNameFromPath('C:\\cases\\case-two.nuke-openfoam')).toBe('case-two');
        expect(projectNameFromPath('/workspace/a/raw-name')).toBe('raw-name');
        expect(projectNameFromPath(undefined)).toBeUndefined();
        expect(projectNameFromPath('   ')).toBeUndefined();
    });
});

describe('formFromState', () => {
    it('maps the guarded physics and the recorded project path onto the form', () => {
        const form = formFromState(builtState());
        expect(form.projectName).toBe('opened-case');
        expect(form.outputDirectory).toBe('/workspace/cases');
        expect(form.slabHeight).toBe('2');
        expect(form.axialCells).toBe('80');
        expect(form.crossSectionWidth).toBe('0.2');
        expect(form.crossSectionDepth).toBe('0.3');
        expect(form.endTime).toBe('4');
        expect(form.timeStep).toBe('1e-8');
        expect(form.writeInterval).toBe('2');
        expect(form.fuelFraction).toBe('0.6');
        expect(form.processes).toBe('4');
    });

    it('prefers an explicit project path and keeps a fallback output directory', () => {
        const state = createDefaultOpenFOAMState();
        const form = formFromState(state, {
            projectPath: '/workspace/saved/custom.nuke-openfoam',
            fallbackOutputDirectory: '/workspace/previous'
        });
        expect(form.projectName).toBe('custom');
        // The state records no artifact, so the explicit fallback is kept.
        expect(form.outputDirectory).toBe('/workspace/previous');
    });

    it('falls back to the guided case slug and the workspace cases directory', () => {
        const state = createDefaultOpenFOAMState();
        state.metadata.name = 'Metadata name';
        const form = formFromState(state, { workspaceDirectory: '/workspace' });
        expect(form.projectName).toBe('ffn-guided-slab');
        expect(form.outputDirectory).toBe('/workspace/openfoam-cases');
    });
});

describe('applyFormToState', () => {
    it('copies valid values and keeps the previous state for invalid text', () => {
        const state = createDefaultOpenFOAMState();
        const form = {
            ...createDefaultOpenFOAMForm(),
            projectName: 'edited-case',
            slabHeight: '2.5',
            axialCells: '120',
            crossSectionWidth: '0.4',
            crossSectionDepth: '0.5',
            endTime: '9',
            timeStep: '1e-7',
            writeInterval: '3',
            fuelFraction: '0.7',
            processes: '2'
        };
        const next = applyFormToState(state, form);
        expect(next).not.toBe(state);
        expect(next.metadata.name).toBe(state.metadata.name);
        expect(next.mesh.length).toBe(2.5);
        expect(next.mesh.cells).toBe(120);
        expect(next.mesh.crossSection).toEqual([0.4, 0.5]);
        expect(next.run.endTime).toBe(9);
        expect(next.run.deltaT).toBe(1e-7);
        expect(next.run.writeInterval).toBe(3);
        expect(next.run.processes).toBe(2);
        expect(next.nuclearData.zones[0].fuelFraction).toBe(0.7);

        const invalid = applyFormToState(state, {
            ...createDefaultOpenFOAMForm(),
            projectName: '   ',
            slabHeight: '',
            axialCells: '-4',
            crossSectionWidth: 'wide',
            fuelFraction: '1.5',
            processes: 'two'
        });
        expect(invalid.metadata.name).toBe(state.metadata.name);
        expect(invalid.mesh.length).toBe(state.mesh.length);
        expect(invalid.mesh.cells).toBe(state.mesh.cells);
        expect(invalid.mesh.crossSection).toEqual(state.mesh.crossSection);
        expect(invalid.nuclearData.zones[0].fuelFraction).toBe(state.nuclearData.zones[0].fuelFraction);
        expect(invalid.run.processes).toBe(state.run.processes);
    });

    it('does not mutate the source state', () => {
        const state = createDefaultOpenFOAMState();
        applyFormToState(state, { ...createDefaultOpenFOAMForm(), slabHeight: '3' });
        expect(state.mesh.length).toBe(1.5);
    });
});
