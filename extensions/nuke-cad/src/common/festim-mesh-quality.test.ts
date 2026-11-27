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
import type { MeshQualityReport } from './nuke-cad-protocol';
import { assessFestimMeshQuality } from './festim-mesh-quality';

const REPORT: MeshQualityReport = {
    elementCount: 128,
    nodeCount: 64,
    elementTypes: { tetra: 128 },
    blocks: [
        { name: 'armour', elementCount: 64, dimension: 3 },
        { name: 'substrate', elementCount: 64, dimension: 3 }
    ],
    sidesets: [{ name: 'front', elementCount: 12 }],
    facetTags: { front: 1 },
    quality: {
        minDihedralDeg: 20,
        maxDihedralDeg: 140,
        minAspectRatio: 1.1,
        maxAspectRatio: 4.2,
        meanAspectRatio: 2.1
    }
};

describe('assessFestimMeshQuality', () => {
    it('summarizes counts and a healthy mesh without warnings', () => {
        const assessment = assessFestimMeshQuality(REPORT);
        expect(assessment).toMatchObject({
            elementCount: 128,
            nodeCount: 64,
            blockCount: 2,
            sidesetCount: 1,
            empty: false,
            poor: false,
            warnings: []
        });
        expect(assessment.quality).toEqual(REPORT.quality);
    });

    it('warns below the dihedral threshold and above the aspect-ratio threshold', () => {
        const assessment = assessFestimMeshQuality({
            ...REPORT,
            quality: { ...REPORT.quality, minDihedralDeg: 4.2, maxAspectRatio: 63 }
        });
        expect(assessment.poor).toBe(true);
        expect(assessment.empty).toBe(false);
        expect(assessment.warnings).toHaveLength(2);
        expect(assessment.warnings[0]).toContain('Minimum dihedral angle 4.2°');
        expect(assessment.warnings[1]).toContain('Maximum aspect ratio 63');
    });

    it('blocks only an empty mesh, even when the backend report carries just an error', () => {
        const assessment = assessFestimMeshQuality({ error: 'No tetrahedral elements found' } as unknown as MeshQualityReport);
        expect(assessment.empty).toBe(true);
        expect(assessment.poor).toBe(true);
        expect(assessment.elementCount).toBe(0);
        expect(assessment.warnings.join('\n')).toContain('no volume elements');
        expect(assessment.warnings.join('\n')).not.toContain('dihedral');
    });

    it('handles a missing report defensively', () => {
        const assessment = assessFestimMeshQuality(undefined);
        expect(assessment).toMatchObject({ elementCount: 0, nodeCount: 0, empty: true });
        expect(assessment.quality).toBeUndefined();
    });
});
