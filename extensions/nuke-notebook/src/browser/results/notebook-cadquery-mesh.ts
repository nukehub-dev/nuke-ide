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

import { parseNukeMeshJson, type NormalizedMesh } from './notebook-mesh-model';
import type { NormalizedPlotlyFigure } from './notebook-plotly-model';

/** Transfer only the solid triangle traces emitted by the native CadQuery formatter. */
export function cadQueryMesh(figure: NormalizedPlotlyFigure): NormalizedMesh | undefined {
    if (figure.title !== 'CadQuery' || !figure.is3d || figure.hasFrames) {
        return undefined;
    }
    const positions: number[] = [];
    const triangles: number[] = [];
    const colors: number[] = [];
    for (const [part, trace] of figure.data.entries()) {
        if (
            trace.type !== 'mesh3d' ||
            trace.name !== `Part ${part + 1}` ||
            trace.scene !== 'scene' ||
            trace.intensity ||
            trace.visible === false ||
            trace.visible === 'legendonly' ||
            (trace.opacity ?? 1) !== 1 ||
            !trace.color ||
            !/^#[0-9a-f]{6}$/i.test(trace.color)
        ) {
            return undefined;
        }
        const rgb = Number.parseInt(trace.color.slice(1), 16);
        const offset = positions.length / 3;
        for (let n = 0; n < trace.x.length; n++) {
            positions.push(Number(trace.x[n]), Number(trace.y[n]), Number(trace.z[n]));
            colors.push(rgb >> 16, (rgb >> 8) & 255, rgb & 255);
        }
        for (let n = 0; n < trace.i.length; n++) {
            triangles.push(offset + trace.i[n], offset + trace.j[n], offset + trace.k[n]);
        }
    }
    const result = parseNukeMeshJson({ version: 1, name: 'CadQuery', positions, triangles });
    return result.ok ? { ...result.mesh, vertexColors: Uint8Array.from(colors) } : undefined;
}
