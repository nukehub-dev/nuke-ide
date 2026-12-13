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
import { parseNativeVtk, type NativeVtkModel } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { buildNativeDerivedOverlay } from './native-field-series-derived';
import { seriesDerivedOverlayMatches } from './native-field-series';

function lineModel(): NativeVtkModel {
    return {
        family: 'polydata',
        nPoints: 3,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]),
        segments: new Uint32Array([0, 1, 1, 2]),
        pointArrays: [
            {
                name: 'speed',
                association: 'point',
                components: 1,
                values: new Float64Array([0.1, 0.2, 0.3]),
                range: [0.1, 0.3]
            }
        ],
        cellArrays: []
    };
}

function surfaceModel(): NativeVtkModel {
    return {
        family: 'polydata',
        nPoints: 3,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        triangles: new Uint32Array([0, 1, 2]),
        pointArrays: [
            {
                name: 'T',
                association: 'point',
                components: 1,
                values: new Float64Array([300, 301, 302]),
                range: [300, 302]
            }
        ],
        cellArrays: []
    };
}

describe('buildNativeDerivedOverlay', () => {
    it('renders speed-colored line segments and seed markers', () => {
        const overlay = buildNativeDerivedOverlay(lineModel(), {
            mode: 'lines',
            arrayName: 'speed',
            seeds: [[0, 0, 0]]
        });
        expect(overlay.arrayName).toBe('speed');
        expect(overlay.range).toEqual([0.1, 0.3]);
        expect(overlay.cellCount).toBe(2);
        expect(overlay.group.name).toBe('derived-overlay');
        const lines = overlay.group.children[0];
        expect(lines.type).toBe('LineSegments');
        const geometry = (lines as unknown as { geometry: { getAttribute: (name: string) => { count: number } } }).geometry;
        expect(geometry.getAttribute('position').count).toBe(4);
        expect(geometry.getAttribute('color').count).toBe(4);
        expect(overlay.group.children.some((child) => child.type === 'Points')).toBe(true);
    });

    it('renders triangle isosurfaces with the source scalar range', () => {
        const overlay = buildNativeDerivedOverlay(surfaceModel(), { mode: 'surface', arrayName: 'T' });
        expect(overlay.range).toEqual([300, 302]);
        expect(overlay.cellCount).toBe(1);
        expect(overlay.group.children[0].type).toBe('Mesh');
        const mesh = overlay.group.children[0] as unknown as {
            geometry: { getAttribute: (name: string) => { count: number } };
        };
        expect(mesh.geometry.getAttribute('position').count).toBe(3);
    });

    it('rejects missing arrays and empty topology', () => {
        expect(() => buildNativeDerivedOverlay(lineModel(), { mode: 'lines', arrayName: 'T' })).toThrow("no point array 'T'");
        expect(() => buildNativeDerivedOverlay({ ...lineModel(), segments: undefined }, { mode: 'lines', arrayName: 'speed' })).toThrow(
            'no line cells'
        );
        expect(() => buildNativeDerivedOverlay(surfaceModel(), { mode: 'surface', arrayName: 'speed' })).toThrow("no point array 'speed'");
    });
});

describe('derived artifact parsing', () => {
    it('reads the bridge VTP shape with string field data and line cells', async () => {
        const vtp = [
            '<?xml version="1.0"?>',
            '<VTKFile type="PolyData" version="0.1" byte_order="LittleEndian" header_type="UInt32">',
            '  <PolyData>',
            '    <FieldData>',
            '      <Array type="String" Name="units" NumberOfTuples="1" format="ascii">109 47 115 0</Array>',
            '    </FieldData>',
            '    <Piece NumberOfPoints="3" NumberOfVerts="0" NumberOfLines="2" NumberOfStrips="0" NumberOfPolys="0">',
            '      <PointData>',
            '        <DataArray type="Float64" Name="speed" format="ascii">0.1 0.2 0.3</DataArray>',
            '      </PointData>',
            '      <Points>',
            '        <DataArray type="Float64" Name="Points" NumberOfComponents="3" format="ascii">0 0 0 1 0 0 2 0 0</DataArray>',
            '      </Points>',
            '      <Lines>',
            '        <DataArray type="Int64" Name="connectivity" format="ascii">0 1 1 2</DataArray>',
            '        <DataArray type="Int64" Name="offsets" format="ascii">2 4</DataArray>',
            '      </Lines>',
            '    </Piece>',
            '  </PolyData>',
            '</VTKFile>'
        ].join('\n');
        const model = await parseNativeVtk(vtp, '.vtp');
        expect(Array.from(model.segments ?? [])).toEqual([0, 1, 1, 2]);
        expect(model.pointArrays.find(({ name }) => name === 'speed')?.values).toBeInstanceOf(Float64Array);
        const overlay = buildNativeDerivedOverlay(model, { mode: 'lines', arrayName: 'speed' });
        expect(overlay.cellCount).toBe(2);
    });
});

describe('seriesDerivedOverlayMatches', () => {
    it('hides overlays from another exact frame or hidden region', () => {
        const frame = { timeId: '0.1', quantityId: 'q', regionId: 'fluid' };
        const visible = new Set(['fluid']);
        expect(seriesDerivedOverlayMatches({ frame }, '0.1', 'q', visible)).toBe(true);
        expect(seriesDerivedOverlayMatches({ frame }, '0.2', 'q', visible)).toBe(false);
        expect(seriesDerivedOverlayMatches({ frame }, '0.1', 'other', visible)).toBe(false);
        expect(seriesDerivedOverlayMatches({ frame }, '0.1', 'q', new Set(['solid']))).toBe(false);
        expect(seriesDerivedOverlayMatches({}, '0.1', 'q', visible)).toBe(true);
    });
});
