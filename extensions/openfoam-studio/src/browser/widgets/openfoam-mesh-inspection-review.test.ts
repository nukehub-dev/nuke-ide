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
import type { OpenFOAMMeshInspection } from '../../common/openfoam-mesh-inspection';
import {
    createMeshInspectionReviewHandoff,
    meshInspectionHandoffHasMembership,
    meshInspectionTargetFromHandoff
} from './openfoam-mesh-inspection-review';

function evidence(): OpenFOAMMeshInspection {
    return {
        version: '1.0.0',
        status: 'succeeded',
        buildId: 'case-abc',
        inputRevision: 'input-revision',
        meshFingerprint: 'fluid-fingerprint',
        artifact: '/tmp/project.builds/case-abc/mesh.vtk',
        artifactBytes: 4096,
        regions: [
            {
                id: 'fluid',
                label: 'Fluid',
                available: true,
                analyzedCells: 10,
                metrics: [],
                sets: [],
                artifact: '/tmp/project.builds/case-abc/mesh.vtk',
                artifactBytes: 4096,
                meshFingerprint: 'fluid-fingerprint',
                checkStatus: 'passed',
                logFile: '/tmp/project.builds/case-abc/log.checkMesh.fluid',
                checkerSets: [
                    {
                        id: 'checker:zeroVolumeCells',
                        label: 'zeroVolumeCells',
                        arrayName: 'nukeCheck_zeroVolumeCells',
                        association: 'cell',
                        count: 2,
                        source: 'checker'
                    }
                ]
            },
            {
                id: 'solid',
                label: 'Solid',
                available: false,
                analyzedCells: 0,
                metrics: [],
                sets: [],
                artifact: '/tmp/project.builds/case-abc/mesh.solid.vtk',
                artifactBytes: 2048,
                meshFingerprint: 'solid-fingerprint',
                checkStatus: 'failed',
                logFile: '/tmp/project.builds/case-abc/log.checkMesh.solid',
                unavailable: { code: 'openfoam.mesh-region-unreadable', message: 'Solid artifact missing.' }
            }
        ]
    };
}

describe('Run Review mesh-inspection handoff', () => {
    it('attaches a checker set only when its membership count verifies', () => {
        const value = evidence();
        const handoff = createMeshInspectionReviewHandoff({
            projectFile: '/workspace/channel.nuke-openfoam',
            evidence: value,
            regionId: 'fluid',
            setId: 'checker:zeroVolumeCells',
            count: 2,
            finding: { code: 'openfoam.mesh-zero-volume', message: 'Two zero-volume cells.' }
        });
        expect(handoff).toBeDefined();
        expect(handoff!.setId).toBe('checker:zeroVolumeCells');
        expect(handoff!.count).toBe(2);
        expect(handoff!.regionFingerprint).toBe('fluid-fingerprint');
        expect(meshInspectionHandoffHasMembership(handoff!)).toBe(true);

        const mismatched = createMeshInspectionReviewHandoff({
            projectFile: '/workspace/channel.nuke-openfoam',
            evidence: value,
            regionId: 'fluid',
            setId: 'checker:zeroVolumeCells',
            count: 3,
            finding: { code: 'openfoam.mesh-zero-volume', message: 'Two zero-volume cells.' }
        });
        expect(mismatched!.setId).toBeUndefined();
        expect(mismatched!.logFile).toBe('/tmp/project.builds/case-abc/log.checkMesh.fluid');
        expect(meshInspectionHandoffHasMembership(mismatched!)).toBe(false);
    });

    it('keeps a log-only finding reachable and rejects an empty claim', () => {
        const value = evidence();
        const logOnly = createMeshInspectionReviewHandoff({
            projectFile: '/workspace/channel.nuke-openfoam',
            evidence: value,
            regionId: 'solid',
            finding: { code: 'openfoam.mesh-check-failed', message: 'Solid check failed.' }
        });
        expect(logOnly).toBeDefined();
        expect(logOnly!.setId).toBeUndefined();
        expect(logOnly!.logFile).toBe('/tmp/project.builds/case-abc/log.checkMesh.solid');
        const target = meshInspectionTargetFromHandoff(logOnly!, value)!;
        expect(target.regionId).toBe('solid');
        expect(target.meshArtifact).toBe('/tmp/project.builds/case-abc/mesh.solid.vtk');
        expect(
            createMeshInspectionReviewHandoff({
                projectFile: '/workspace/channel.nuke-openfoam',
                evidence: value,
                regionId: 'absent',
                finding: { code: 'openfoam.mesh-check-failed', message: 'Unknown region.' }
            })
        ).toBeUndefined();
    });

    it('revalidates build, revision, fingerprint, and set membership before selecting', () => {
        const value = evidence();
        const handoff = createMeshInspectionReviewHandoff({
            projectFile: '/workspace/channel.nuke-openfoam',
            evidence: value,
            regionId: 'fluid',
            setId: 'checker:zeroVolumeCells',
            count: 2,
            finding: { code: 'openfoam.mesh-zero-volume', message: 'Two zero-volume cells.' }
        })!;
        expect(meshInspectionTargetFromHandoff(handoff, value)).toEqual({
            regionId: 'fluid',
            fingerprint: 'fluid-fingerprint',
            setId: 'checker:zeroVolumeCells',
            count: 2,
            logFile: '/tmp/project.builds/case-abc/log.checkMesh.fluid',
            meshArtifact: '/tmp/project.builds/case-abc/mesh.vtk'
        });
        expect(meshInspectionTargetFromHandoff({ ...handoff, buildId: 'case-other' }, value)).toBeUndefined();
        expect(meshInspectionTargetFromHandoff({ ...handoff, inputRevision: 'other' }, value)).toBeUndefined();
        expect(meshInspectionTargetFromHandoff({ ...handoff, regionFingerprint: 'other-fingerprint' }, value)).toBeUndefined();
        expect(meshInspectionTargetFromHandoff({ ...handoff, setId: 'checker:absent' }, value)).toBeUndefined();
        expect(meshInspectionTargetFromHandoff({ ...handoff, count: 9 }, value)).toBeUndefined();
    });
});
