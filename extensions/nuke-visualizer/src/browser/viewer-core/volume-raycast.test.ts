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

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createClipPlanesState } from './clip-plane';
import { getColormap } from './colormaps';
import { MAGNITUDE_COMPONENT, mapScalar, type ScalarMapping } from './scalar-mapping';
import {
    buildVolumeLut,
    clipVolumeBox,
    createVolumeRaycastMesh,
    packVolumeScalars,
    volumeCropPlacement,
    VOLUME_LUT_SIZE,
    type VolumeGrid,
    type VolumeRaycastHandle
} from './volume-raycast';
import type { VolumeBlendMode } from './volume-transfer';

function testMapping(): ScalarMapping {
    const definition = getColormap('Cool to Warm');
    if (!definition) {
        throw new Error('Cool to Warm colormap missing');
    }
    return { definition, range: [0, 10] as const, logScale: false, invert: false, component: MAGNITUDE_COMPONENT };
}

describe('packVolumeScalars', () => {
    it('packs x-major cells normalized over the data range', () => {
        // Values ascend in x-major order: texel index must match flat order.
        const packed = packVolumeScalars([0, 5, 10, 2.5], [2, 2, 1], [0, 10]);
        expect([...packed]).toEqual([0, 128, 255, 64]);
    });

    it('clamps out-of-range values and drops non-finite ones to zero', () => {
        const packed = packVolumeScalars([-4, 99, Number.NaN, 10], [2, 2, 1], [0, 10]);
        expect([...packed]).toEqual([0, 255, 0, 255]);
    });

    it('packs all zeros on a degenerate range', () => {
        expect([...packVolumeScalars([7, 7], [2, 1, 1], [7, 7])]).toEqual([0, 0]);
    });
});

describe('buildVolumeLut', () => {
    it('matches the shared scalar pipeline texel for texel', () => {
        const mapping = testMapping();
        const lut = buildVolumeLut(mapping, [0, 10], 1);
        expect(lut.length).toBe(VOLUME_LUT_SIZE * 4);
        // Exact-zero data stays invisible in both volume modes, keeping its mapped color.
        const zeroRgb = mapScalar(0, mapping)!;
        expect([lut[0], lut[1], lut[2], lut[3]]).toEqual([
            Math.round(zeroRgb[0] * 255),
            Math.round(zeroRgb[1] * 255),
            Math.round(zeroRgb[2] * 255),
            0
        ]);
        // Full-scale texel carries the mapped color at full opacity.
        const rgb = mapScalar(10, mapping)!;
        const top = (VOLUME_LUT_SIZE - 1) * 4;
        expect([lut[top], lut[top + 1], lut[top + 2]]).toEqual([
            Math.round(rgb[0] * 255),
            Math.round(rgb[1] * 255),
            Math.round(rgb[2] * 255)
        ]);
        expect(lut[top + 3]).toBe(255);
        // Mid texel matches mapScalar at the interpolated data value.
        const mid = 128 * 4;
        const midRgb = mapScalar(10 * (128 / 255), mapping)!;
        expect([lut[mid], lut[mid + 1], lut[mid + 2]]).toEqual([
            Math.round(midRgb[0] * 255),
            Math.round(midRgb[1] * 255),
            Math.round(midRgb[2] * 255)
        ]);
    });

    it('scales alpha by the widget opacity', () => {
        const lut = buildVolumeLut(testMapping(), [0, 10], 0.5);
        expect(lut[(VOLUME_LUT_SIZE - 1) * 4 + 3]).toBeLessThan(255);
        expect(lut[(VOLUME_LUT_SIZE - 1) * 4 + 3]).toBeGreaterThan(0);
    });

    it('ramps alpha from zero with no floor (faint regions must not haze)', () => {
        // A per-sample floor saturates to opaque milk over ~200 march steps;
        // density scaling in the shader only works if near-zero data maps to
        // near-zero alpha here.
        const lut = buildVolumeLut(testMapping(), [0, 10], 1);
        expect(lut[1 * 4 + 3]).toBe(1);
        expect(lut[2 * 4 + 3]).toBe(2);
    });
});

describe('clipVolumeBox', () => {
    const mergedMin: [number, number, number] = [0, 0, 0];
    const mergedMax: [number, number, number] = [10, 10, 10];
    const volMin: [number, number, number] = [2, 2, 2];
    const volMax: [number, number, number] = [8, 8, 8];

    it('keeps the full box when every axis is disabled', () => {
        expect(clipVolumeBox(createClipPlanesState(), mergedMin, mergedMax, volMin, volMax)).toEqual({
            center: [5, 5, 5],
            size: [6, 6, 6]
        });
    });

    it('cuts the low side off a non-inverted plane (three.js parity)', () => {
        const box = clipVolumeBox(createClipPlanesState({ X: { enabled: true, fraction: 0.5 } }), mergedMin, mergedMax, volMin, volMax);
        expect(box).toEqual({ center: [6.5, 5, 5], size: [3, 6, 6] });
    });

    it('keeps the opposite side when inverted', () => {
        const box = clipVolumeBox(
            createClipPlanesState({ Z: { enabled: true, fraction: 0.5, invert: true } }),
            mergedMin,
            mergedMax,
            volMin,
            volMax
        );
        expect(box).toEqual({ center: [5, 5, 3.5], size: [6, 6, 3] });
    });

    it('returns undefined when clipped away entirely', () => {
        expect(
            clipVolumeBox(createClipPlanesState({ X: { enabled: true, fraction: 1 } }), mergedMin, mergedMax, volMin, volMax)
        ).toBeUndefined();
    });
});

describe('volumeCropPlacement', () => {
    it('places the full extent by default and clamps a partial window', () => {
        expect(volumeCropPlacement(undefined, [0, 0, 0], [10, 20, 30])).toEqual({ center: [5, 10, 15], size: [10, 20, 30] });
        expect(volumeCropPlacement({ min: [-5, 5, 0], max: [5, 99, 30] }, [0, 0, 0], [10, 20, 30])).toEqual({
            center: [2.5, 12.5, 15],
            size: [5, 15, 30]
        });
    });
});

describe('createVolumeRaycastMesh', () => {
    const grid: VolumeGrid = { dims: [2, 1, 1], min: [0, 0, 0], max: [2, 1, 1] };

    it('places a unit box over the grid bounds with packed textures', () => {
        const mapping = testMapping();
        const handle = createVolumeRaycastMesh({
            grid,
            scalars: packVolumeScalars([0, 10], [2, 1, 1], [0, 10]),
            lut: buildVolumeLut(mapping, [0, 10], 1)
        });
        expect(handle.mesh.position.toArray()).toEqual([1, 0.5, 0.5]);
        expect(handle.mesh.scale.toArray()).toEqual([2, 1, 1]);
        const uniforms = (handle.mesh.material as THREE.ShaderMaterial).uniforms;
        expect(uniforms['boxMin'].value.toArray()).toEqual([0, 0, 0]);
        expect(uniforms['boxMax'].value.toArray()).toEqual([2, 1, 1]);
        expect(Object.keys(uniforms).sort()).toEqual([
            'blendMode',
            'boxMax',
            'boxMin',
            'clipMax',
            'clipMin',
            'cropMax',
            'cropMin',
            'lutMap',
            'shade',
            'volumeMap'
        ]);
        // The crop window defaults to the full grid extent.
        expect(uniforms['cropMin'].value.toArray()).toEqual([0, 0, 0]);
        expect(uniforms['cropMax'].value.toArray()).toEqual([2, 1, 1]);
        const volume = uniforms['volumeMap'].value as THREE.Data3DTexture;
        expect([volume.image.width, volume.image.height, volume.image.depth]).toEqual([2, 1, 1]);
        handle.updateLut(buildVolumeLut(mapping, [0, 10], 0.5));
        handle.setBox([0, 0, 0], [1, 1, 1]);
        expect(handle.mesh.position.toArray()).toEqual([0, 0, 0]);
        // The march window follows the cut, but the UV mapping stays on
        // the full grid — otherwise clipping stretches data instead of
        // cutting it.
        expect(uniforms['clipMin'].value.toArray()).toEqual([-0.5, -0.5, -0.5]);
        expect(uniforms['clipMax'].value.toArray()).toEqual([0.5, 0.5, 0.5]);
        expect(uniforms['boxMin'].value.toArray()).toEqual([0, 0, 0]);
        expect(uniforms['boxMax'].value.toArray()).toEqual([2, 1, 1]);
        handle.dispose();
    });

    it('rejects degenerate grids and mismatched payloads', () => {
        const mapping = testMapping();
        const lut = buildVolumeLut(mapping, [0, 10], 1);
        expect(() =>
            createVolumeRaycastMesh({ grid: { dims: [0, 1, 1], min: [0, 0, 0], max: [1, 1, 1] }, scalars: new Uint8Array(0), lut })
        ).toThrow();
        expect(() => createVolumeRaycastMesh({ grid, scalars: new Uint8Array(3), lut })).toThrow();
        expect(() => createVolumeRaycastMesh({ grid, scalars: new Uint8Array(2), lut: new Uint8Array(4) })).toThrow();
    });
});

describe('volume raycast render options', () => {
    const grid: VolumeGrid = { dims: [2, 1, 1], min: [0, 0, 0], max: [2, 1, 1] };

    function createHandle(blendMode?: VolumeBlendMode, shade?: boolean): VolumeRaycastHandle {
        return createVolumeRaycastMesh({
            grid,
            scalars: packVolumeScalars([0, 10], [2, 1, 1], [0, 10]),
            lut: buildVolumeLut(testMapping(), [0, 10], 1),
            blendMode,
            shade
        });
    }

    function uniformsOf(handle: VolumeRaycastHandle): Record<string, THREE.IUniform> {
        return (handle.mesh.material as THREE.ShaderMaterial).uniforms;
    }

    it('defaults to MIP without shading and keeps a GLSL3 constant-bound march', () => {
        const handle = createHandle();
        const material = handle.mesh.material as THREE.ShaderMaterial;
        expect(uniformsOf(handle)['blendMode'].value).toBe(0);
        expect(uniformsOf(handle)['shade'].value).toBe(0);
        expect(material.glslVersion).toBe(THREE.GLSL3);
        expect(material.fragmentShader).toContain('uniform int blendMode');
        expect(material.fragmentShader).toContain('uniform int shade');
        expect(material.fragmentShader).toContain('#define MARCH_STEPS 192');
        expect(material.fragmentShader).toContain('BLEND_COMPOSITE');
        expect(material.fragmentShader).toContain('BLEND_MINIP');
        expect(material.fragmentShader).toContain('headlight');
        handle.dispose();
    });

    it('plumbs initial blend mode and shading into the uniforms', () => {
        const handle = createHandle('composite', true);
        expect(uniformsOf(handle)['blendMode'].value).toBe(1);
        expect(uniformsOf(handle)['shade'].value).toBe(1);
        handle.dispose();
    });

    it('plumbs initial MinIP into the uniforms and the shader minimizes the packed sample', () => {
        const handle = createHandle('minip');
        const material = handle.mesh.material as THREE.ShaderMaterial;
        expect(uniformsOf(handle)['blendMode'].value).toBe(2);
        expect(uniformsOf(handle)['shade'].value).toBe(0);
        // The march keeps the minimum packed sample (seeded at 1.0 so an
        // all-max ray still resolves), then reads the same LUT MIP uses for
        // its peak — the opacity curve applies at the minimized sample.
        expect(material.fragmentShader).toContain('blendMode == BLEND_MINIP');
        expect(material.fragmentShader).toContain('float minS = 1.0');
        expect(material.fragmentShader).toContain('if (s < minS)');
        expect(material.fragmentShader).toContain('texture(lutMap, vec2(minS, 0.5))');
        expect(material.fragmentShader).toContain('headlight((minPos - boxMin) / span, minPos)');
        handle.dispose();
    });

    it('switches MIP/MinIP/composite live without rebuilding the volume', () => {
        const handle = createHandle();
        const uniforms = uniformsOf(handle);
        handle.setRenderOptions({ blendMode: 'minip' });
        expect(uniforms['blendMode'].value).toBe(2);
        handle.setRenderOptions({ blendMode: 'composite' });
        expect(uniforms['blendMode'].value).toBe(1);
        handle.setRenderOptions({ blendMode: 'minip', shade: true });
        expect(uniforms['blendMode'].value).toBe(2);
        expect(uniforms['shade'].value).toBe(1);
        handle.setRenderOptions({ blendMode: 'mip', shade: false });
        expect(uniforms['blendMode'].value).toBe(0);
        expect(uniforms['shade'].value).toBe(0);
        // Unknown persisted values (including a stale numeric 2 from another
        // schema) fall back to the safe MIP path, never MinIP by accident.
        handle.setRenderOptions({ blendMode: 'bogus' as VolumeBlendMode });
        expect(uniforms['blendMode'].value).toBe(0);
        handle.dispose();
    });

    it('plumbs an initial crop window and marches inside clip ∩ crop', () => {
        const handle = createVolumeRaycastMesh({
            grid,
            scalars: packVolumeScalars([0, 10], [2, 1, 1], [0, 10]),
            lut: buildVolumeLut(testMapping(), [0, 10], 1),
            crop: { min: [0.5, 0, 0], max: [99, 1, 1] }
        });
        const uniforms = uniformsOf(handle);
        // Out-of-extent endpoints clamp to the grid box.
        expect(uniforms['cropMin'].value.toArray()).toEqual([0.5, 0, 0]);
        expect(uniforms['cropMax'].value.toArray()).toEqual([2, 1, 1]);
        const shader = (handle.mesh.material as THREE.ShaderMaterial).fragmentShader;
        expect(shader).toContain('uniform vec3 cropMin');
        expect(shader).toContain('uniform vec3 cropMax');
        expect(shader).toContain('max(clipMin, cropMin)');
        expect(shader).toContain('min(clipMax, cropMax)');
        handle.dispose();
    });

    it('updates the crop window live and normalizes it against the grid extent', () => {
        const handle = createHandle();
        const uniforms = uniformsOf(handle);
        handle.setRenderOptions({ crop: { min: [1, 0.25, 0], max: [3, 1, 1] } });
        expect(uniforms['cropMin'].value.toArray()).toEqual([1, 0.25, 0]);
        expect(uniforms['cropMax'].value.toArray()).toEqual([2, 1, 1]);
        // A later full-extent update restores the default window.
        handle.setRenderOptions({ crop: { min: [0, 0, 0], max: [2, 1, 1] } });
        expect(uniforms['cropMin'].value.toArray()).toEqual([0, 0, 0]);
        expect(uniforms['cropMax'].value.toArray()).toEqual([2, 1, 1]);
        handle.dispose();
    });

    it('updates blend mode and shading live without rebuilding the volume', () => {
        const handle = createHandle();
        const material = handle.mesh.material;
        const uniforms = uniformsOf(handle);
        const volume = uniforms['volumeMap'].value;
        handle.setRenderOptions({ blendMode: 'composite' });
        expect(uniforms['blendMode'].value).toBe(1);
        expect(uniforms['shade'].value).toBe(0);
        handle.setRenderOptions({ shade: true });
        expect(uniforms['blendMode'].value).toBe(1);
        expect(uniforms['shade'].value).toBe(1);
        handle.setRenderOptions({ blendMode: 'mip', shade: false });
        expect(uniforms['blendMode'].value).toBe(0);
        expect(uniforms['shade'].value).toBe(0);
        // Unknown persisted values fall back to the safe MIP path.
        handle.setRenderOptions({ blendMode: 'bogus' as VolumeBlendMode });
        expect(uniforms['blendMode'].value).toBe(0);
        // The material, volume texture, and clip uniforms survive option changes.
        expect(handle.mesh.material).toBe(material);
        expect(uniforms['volumeMap'].value).toBe(volume);
        expect(uniforms['clipMin'].value.toArray()).toEqual([0, 0, 0]);
        handle.dispose();
    });
});
