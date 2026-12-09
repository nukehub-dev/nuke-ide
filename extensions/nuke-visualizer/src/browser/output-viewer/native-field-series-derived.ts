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

/**
 * Pure three.js construction for one derived-overlay artifact.
 *
 * The widget owns lifetime, clipping, and scene mounting; this module maps a
 * parsed PolyData model plus one point scalar array to lines or a surface and
 * paints it with the shared colormap helpers.
 *
 * @module nuke-visualizer/browser/output-viewer
 */

import * as THREE from 'three';
import { DEFAULT_COLORMAP } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import type { NativeVtkModel } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { getColormap } from '../viewer-core/colormaps';
import { mapScalar, type ScalarMapping } from '../viewer-core/scalar-mapping';

/** Seed-marker accent, matching the native placement marker. */
const DERIVED_SEED_COLOR = 0xffb300;

/** Options supplied by the host for one overlay build. */
export interface NativeDerivedOverlayBuildOptions {
    mode: 'surface' | 'lines';
    /** Point scalar array painted per vertex. */
    arrayName: string;
    colormap?: string;
    range?: readonly [number, number];
    /** Optional seed positions in metres. */
    seeds?: readonly (readonly [number, number, number])[];
}

export interface NativeDerivedOverlayBuild {
    group: THREE.Group;
    arrayName: string;
    range: [number, number];
    pointCount: number;
    cellCount: number;
}

function colorAt(value: number, mapping: ScalarMapping): [number, number, number] {
    const mapped = mapScalar(value, mapping);
    return mapped ? [mapped[0], mapped[1], mapped[2]] : [0.62, 0.62, 0.62];
}

/**
 * Build the overlay group from a parsed VTP model.
 *
 * `model.family` must be `polydata`; lines read `segments`, surfaces read
 * `triangles`. Missing arrays or cell geometry throw so the host can report a
 * distinct overlay error instead of showing an empty layer.
 */
export function buildNativeDerivedOverlay(model: NativeVtkModel, options: NativeDerivedOverlayBuildOptions): NativeDerivedOverlayBuild {
    const array = model.pointArrays.find(({ name }) => name === options.arrayName);
    if (!array) {
        throw new Error(`Derived geometry has no point array '${options.arrayName}'.`);
    }
    if (array.components !== 1) {
        throw new Error(`Derived array '${array.name}' is not scalar.`);
    }
    const indices = options.mode === 'lines' ? model.segments : model.triangles;
    if (!indices || indices.length === 0) {
        throw new Error(options.mode === 'lines' ? 'Derived streamlines contain no line cells.' : 'Derived surface contains no triangles.');
    }
    const range: [number, number] = options.range ? [options.range[0], options.range[1]] : [array.range[0], array.range[1]];
    const definition = getColormap(options.colormap ?? DEFAULT_COLORMAP) ?? getColormap(DEFAULT_COLORMAP);
    if (!definition) {
        throw new Error('The derived overlay colormap is unavailable.');
    }
    const mapping: ScalarMapping = { definition, range, logScale: false, invert: false, component: 0 };
    const cellCount = indices.length / (options.mode === 'lines' ? 2 : 3);
    const positions = new Float32Array(indices.length * 3);
    const colors = new Float32Array(indices.length * 3);
    for (let corner = 0; corner < indices.length; corner++) {
        const point = indices[corner] * 3;
        const [x, y, z] = [model.positions[point], model.positions[point + 1], model.positions[point + 2]];
        positions[corner * 3] = x;
        positions[corner * 3 + 1] = y;
        positions[corner * 3 + 2] = z;
        const value = array.values[indices[corner]];
        const [r, g, b] = colorAt(value, mapping);
        colors[corner * 3] = r;
        colors[corner * 3 + 1] = g;
        colors[corner * 3 + 2] = b;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.userData = { role: 'derived-overlay' };
    let object: THREE.LineSegments | THREE.Mesh;
    if (options.mode === 'lines') {
        object = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95 }));
    } else {
        geometry.computeVertexNormals();
        object = new THREE.Mesh(
            geometry,
            new THREE.MeshLambertMaterial({
                vertexColors: true,
                transparent: true,
                opacity: 0.78,
                side: THREE.DoubleSide
            })
        );
    }
    object.userData['role'] = 'derived-overlay';
    const group = new THREE.Group();
    group.name = 'derived-overlay';
    group.userData['role'] = 'derived-overlay';
    group.add(object);
    const seeds = options.seeds ?? [];
    if (seeds.length > 0) {
        const seedGeometry = new THREE.BufferGeometry();
        const seedPositions = new Float32Array(seeds.length * 3);
        seeds.forEach((seed, index) => {
            seedPositions[index * 3] = seed[0];
            seedPositions[index * 3 + 1] = seed[1];
            seedPositions[index * 3 + 2] = seed[2];
        });
        seedGeometry.setAttribute('position', new THREE.BufferAttribute(seedPositions, 3));
        seedGeometry.userData = { role: 'derived-seeds' };
        const seedPoints = new THREE.Points(
            seedGeometry,
            new THREE.PointsMaterial({
                color: DERIVED_SEED_COLOR,
                size: 6,
                sizeAttenuation: false,
                transparent: true,
                opacity: 0.9,
                depthWrite: false
            })
        );
        seedPoints.userData['role'] = 'derived-seeds';
        group.add(seedPoints);
    }
    return { group, arrayName: array.name, range, pointCount: model.positions.length / 3, cellCount };
}
