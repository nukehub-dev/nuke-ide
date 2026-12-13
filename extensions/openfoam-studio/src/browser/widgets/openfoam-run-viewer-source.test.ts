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

import { describe, expect, it, vi } from 'vitest';
import type { FfnRunField, FfnRunFieldRegion } from '../../common/openfoam-studio-protocol';
import { createRunViewerSource, runViewerQuantityId, runViewerSelection } from './openfoam-run-viewer-source';
import { alignSeriesComparison, findSeriesTime } from 'nuke-visualizer/lib/browser/output-viewer/native-field-series';

const temperature: FfnRunField = {
    name: 'T',
    label: 'Temperature',
    unit: 'K',
    association: 'cell',
    dimensions: [0, 0, 0, 1, 0, 0, 0],
    components: 1
};

describe('OpenFOAM run viewer source', () => {
    it('aligns the latest common physical write while preserving both written time ids', () => {
        const make = (unit: string, writes: [string, number][]) =>
            createRunViewerSource(
                '/workspace/project.nuke-openfoam',
                unit,
                unit,
                unit,
                [{ id: 'default', label: 'Mesh', times: writes.map(([id, value]) => ({ id, value, fields: [temperature] })) }],
                vi.fn()
            );
        const left = make('h', [
            ['1e-1', 0.1],
            ['0.2', 0.2],
            ['0.5', 0.5]
        ]);
        const right = make('s', [
            ['360', 360],
            ['7.20e2', 720],
            ['1000', 1000]
        ]);
        expect(alignSeriesComparison(left, right)).toMatchObject([{ timeId: '0.2' }, { timeId: '7.20e2' }]);
        expect(alignSeriesComparison(left, make('s', [['720.01', 720.01]]))).toBeUndefined();
        expect(
            findSeriesTime(
                make('s', [
                    ['720', 720],
                    ['720.0', 720]
                ]),
                720
            )
        ).toBeUndefined();
    });

    it('preserves exact folders, keeps unequal regional writes, and rejects incompatible references', async () => {
        const regions: FfnRunFieldRegion[] = [
            {
                id: 'fluid',
                label: 'Fluid',
                times: [
                    { id: '1.0e-1', value: 0.1, fields: [temperature] },
                    { id: '5e-2', value: 0.05, fields: [temperature] }
                ]
            },
            {
                id: 'solid',
                label: 'Solid',
                times: [
                    { id: '1.0e-1', value: 0.1, fields: [temperature] },
                    { id: '5e-2', value: 0.05, fields: [{ ...temperature, dimensions: [0, 1, 0, 0, 0, 0, 0], unit: 'm' }] },
                    { id: '2e-1', value: 0.2, fields: [temperature] }
                ]
            }
        ];
        const exportFrame = vi.fn(async () => ({ success: true, findings: [], artifact: '/workspace/attempts/frames/example.vtk' }));
        const series = createRunViewerSource('/workspace/project.nuke-openfoam', 'attempt', 'Run', 'h', regions, exportFrame);
        expect(series.timeUnit).toBe('h');
        expect(series.steps.map(({ id }) => id)).toEqual(['5e-2', '1.0e-1', '2e-1']);
        const [early, common, late] = series.steps;
        expect(early.fields.map(({ quantityId }) => quantityId)).toHaveLength(2);
        expect(early.fields[0].quantityId).not.toBe(early.fields[1].quantityId);
        expect(late.fields).toHaveLength(1);
        await expect(series.loadFrame(early.fields.map(({ ref }) => ref))).rejects.toThrow('compatible fields');
        await expect(series.loadFrame([common.fields[0].ref, late.fields[0].ref])).rejects.toThrow('one saved time');
        await expect(series.loadFrame(['unknown'])).rejects.toThrow('compatible fields');
        expect(exportFrame).not.toHaveBeenCalled();
        const frame = await series.loadFrame(common.fields.map(({ ref }) => ref));
        expect(frame.uri.scheme).toBe('file');
        expect(frame.arrayName).toBe('T');
        expect(exportFrame).toHaveBeenCalledWith({
            projectFile: '/workspace/project.nuke-openfoam',
            runId: 'attempt',
            timeId: '1.0e-1',
            name: 'T',
            components: 1,
            dimensions: temperature.dimensions,
            regions: ['fluid', 'solid']
        });
    });

    it('opens one exact Results selection with the field identity and region', () => {
        expect(runViewerQuantityId(temperature)).toBe(JSON.stringify(['cell', 'T', [0, 0, 0, 1, 0, 0, 0], 1, 'K']));
        expect(runViewerSelection(temperature, '1.0e-1', 'fluid')).toEqual({
            timeId: '1.0e-1',
            quantityId: runViewerQuantityId(temperature),
            regionIds: ['fluid']
        });
    });
});
