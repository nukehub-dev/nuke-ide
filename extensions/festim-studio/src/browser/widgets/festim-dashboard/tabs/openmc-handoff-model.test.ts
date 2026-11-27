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
import { createDefaultFestimState } from '../../../../common/festim-state-schema';
import {
    buildHandoffPreviewRequest,
    createHandoffForm,
    createHandoffTallyRow,
    previewHasErrors,
    summarizeHandoffPreview
} from './openmc-handoff-model';

function handoffState() {
    const state = createDefaultFestimState();
    state.mesh = [{ id: 4, kind: 'mesh1d', coordinateSystem: 'cartesian', vertices: [0, 1] }];
    state.species = [{ id: 2, name: 'H', mobile: true }];
    state.temperature = [{ id: 1, kind: 'constant', value: 500 }];
    return state;
}

describe('OpenMC handoff form model', () => {
    it('preselects a statepoint, tally id, and score from command arguments', () => {
        const form = createHandoffForm(handoffState(), { statepointPath: '/workspace/statepoint.10.h5', tallyId: 3, score: 'heating' });

        expect(form.openmcStatepointPath).toBe('/workspace/statepoint.10.h5');
        expect(form.rows).toHaveLength(1);
        expect(form.rows[0]).toMatchObject({ tallyId: '3', score: 'heating' });
        expect(form.includeTritiumPreset).toBe(true);
        expect(form.checkpointEnabled).toBe(false);
        expect(form.checkpointMeshId).toBe('4');
    });

    it('prefills an existing checkpoint temperature', () => {
        const state = handoffState();
        state.temperature = [
            {
                id: 1,
                kind: 'checkpoint',
                file: 'temperature.bp',
                checkpointName: 'f',
                checkpointTimestamp: 12.5,
                checkpointBackend: 'adios2',
                checkpointMeshId: 4
            }
        ];

        const form = createHandoffForm(state);

        expect(form.checkpointEnabled).toBe(true);
        expect(form.checkpointFilename).toBe('temperature.bp');
        expect(form.checkpointTimestamp).toBe('12.5');
        expect(form.checkpointBackend).toBe('adios2');
        expect(form.checkpointMeshId).toBe('4');
    });

    it('builds a preview request with tally selectors and a checkpoint', () => {
        const state = handoffState();
        const form = createHandoffForm(state);
        form.openmcProjectPath = ' blanket.nuke-openmc ';
        form.openmcStatepointPath = ' statepoint.10.h5 ';
        form.includeTritiumPreset = false;
        form.rows = [
            {
                ...createHandoffTallyRow('row-1'),
                tallyId: '1',
                score: 'flux',
                value: '2.5e13',
                volumeId: '4',
                speciesId: '2',
                name: 'blanket flux'
            }
        ];
        form.checkpointEnabled = true;
        form.checkpointFilename = 'temperature.h5';
        form.checkpointBackend = 'h5py';
        form.checkpointOrder = '1';
        form.checkpointMeshId = '4';

        const request = buildHandoffPreviewRequest(state, form, '/workspace/case', '/workspace/case.nuke-festim');

        expect(request.state).toBe(state);
        expect(request.openmcProjectPath).toBe('blanket.nuke-openmc');
        expect(request.openmcStatepointPath).toBe('statepoint.10.h5');
        expect(request.includeTritiumPreset).toBe(false);
        expect(request.workingDirectory).toBe('/workspace/case');
        expect(request.projectPath).toBe('/workspace/case.nuke-festim');
        expect(request.tallyFilter).toEqual([
            { tallyId: 1, score: 'flux', value: 2.5e13, volumeId: 4, speciesId: 2, name: 'blanket flux' }
        ]);
        expect(request.checkpoint).toEqual({
            filename: 'temperature.h5',
            name: 'f',
            timestamp: 0,
            backend: 'h5py',
            order: 1,
            meshId: 4
        });
    });

    it('omits blank paths, rows, and a disabled checkpoint', () => {
        const state = handoffState();
        const form = createHandoffForm(state);
        form.rows = [{ ...createHandoffTallyRow('row-1'), tallyId: '', score: '', value: '', volumeId: '', speciesId: '', name: '' }];
        form.checkpointEnabled = false;

        const request = buildHandoffPreviewRequest(state, form);

        expect(request.openmcProjectPath).toBeUndefined();
        expect(request.openmcStatepointPath).toBeUndefined();
        expect(request.tallyFilter).toBeUndefined();
        expect(request.checkpoint).toBeUndefined();
        expect(request.workingDirectory).toBeUndefined();
    });

    it('does not turn a preselected tally row into a null synthetic source when a statepoint is read', () => {
        const state = handoffState();
        const form = createHandoffForm(state, { statepointPath: '/workspace/statepoint.10.h5', tallyId: 4, score: 'flux' });

        const withoutValue = buildHandoffPreviewRequest(state, form);
        expect(withoutValue.tallyFilter).toBeUndefined();

        form.rows[0].value = '1.5e13';
        const withValue = buildHandoffPreviewRequest(state, form);
        expect(withValue.tallyFilter).toEqual([{ tallyId: 4, score: 'flux', value: 1.5e13 }]);
    });

    it('flags preview errors and summarizes the mapped work', () => {
        expect(
            previewHasErrors({
                success: false,
                findings: [{ severity: 'error', category: 'sources', message: 'bad' }],
                modelPyPatch: '',
                changedPaths: []
            })
        ).toBe(true);
        expect(
            summarizeHandoffPreview({
                success: true,
                findings: [],
                modelPyPatch: '',
                sourceDescriptors: [
                    { id: 1, kind: 'particle', value: 1 },
                    { id: 2, kind: 'heat', value: 2 }
                ],
                temperaturePatch: { filename: 'temperature.h5' },
                changedPaths: []
            })
        ).toBe('2 source descriptor(s) and a checkpoint temperature');
    });
});
