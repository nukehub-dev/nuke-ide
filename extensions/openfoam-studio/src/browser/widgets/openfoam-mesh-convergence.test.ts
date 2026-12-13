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
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SavedFfnSweep } from '../../common/openfoam-sweep';
import {
    computeMeshConvergence,
    formatGciPercent,
    meshConvergenceLabel,
    meshConvergenceReportEvidence,
    meshConvergenceStudy,
    type MeshConvergenceLevel,
    type MeshConvergenceStudyRow
} from './openfoam-mesh-convergence';

const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, '../../../tests/fixtures/benchmarks', name), 'utf8');

const definition = {
    kind: 'cell-count' as const,
    dimensionality: 3 as const,
    unit: '1' as const,
    source: 'analytic fixture cell counts'
};

function level(
    cells: number,
    value: number,
    size = Math.cbrt(1 / cells),
    refinement: MeshConvergenceLevel['refinement'] = 'uniform'
): MeshConvergenceLevel {
    return { cells, size, sizeDefinition: definition, value, unit: '1', refinement };
}

function sweep(parameter: SavedFfnSweep['parameter'] = 'meshRefinement'): SavedFfnSweep {
    return {
        id: '11111111-1111-4111-8111-111111111111',
        createdAt: '2026-01-01T00:00:00.000Z',
        parameter,
        processes: 1,
        baseName: 'channel',
        targetTime: 12,
        baseCells: 1000,
        variants: [
            { index: 1, value: 1, attempts: [{ runId: 'run-1', status: 'succeeded' }] },
            { index: 2, value: 2, attempts: [{ runId: 'run-2', status: 'succeeded' }] },
            { index: 3, value: 4, attempts: [{ runId: 'run-3', status: 'succeeded' }] }
        ]
    };
}

function rows(): MeshConvergenceStudyRow[] {
    return [
        {
            index: 1,
            measured: 1,
            sweepValue: 1,
            runId: 'run-1',
            timeId: '12',
            unit: '1',
            cells: 1000,
            timeStep: 0.001,
            settings: 'icoFoam',
            sampling: 'point',
            geometry: 'block-a'
        },
        {
            index: 2,
            measured: 2,
            sweepValue: 2,
            runId: 'run-2',
            timeId: '12',
            unit: '1',
            cells: 8000,
            timeStep: 0.001,
            settings: 'icoFoam',
            sampling: 'point',
            geometry: 'block-a'
        },
        {
            index: 3,
            measured: 4,
            sweepValue: 4,
            runId: 'run-3',
            timeId: '12',
            unit: '1',
            cells: 64000,
            timeStep: 0.001,
            settings: 'icoFoam',
            sampling: 'point',
            geometry: 'block-a'
        }
    ].map((row, index) => ({ ...row, measured: [0.99, 0.9975, 0.999375][index] }));
}

function codes(result: ReturnType<typeof meshConvergenceStudy>): string[] {
    return result.reasons.map((reason) => reason.code);
}

describe('computeMeshConvergence', () => {
    it('recovers a known second-order study from the committed fixture', () => {
        const fixtureStudy = JSON.parse(fixture('mesh-convergence-known-order.json')) as {
            levels: { cells: number; size: number; value: number; unit: string }[];
            sizeDefinition: typeof definition;
        };
        const result = computeMeshConvergence(
            fixtureStudy.levels.map((entry) => ({
                cells: entry.cells,
                size: entry.size,
                value: entry.value,
                unit: entry.unit,
                sizeDefinition: fixtureStudy.sizeDefinition
            }))
        );
        expect(result.classification).toBe('converging');
        expect(result.observedOrder).toBeCloseTo(2, 5);
        expect(result.extrapolatedValue).toBeCloseTo(1, 10);
        expect(result.gciFine).toBeCloseTo(0.000781739, 7);
        expect(result.gciMedium).toBeCloseTo(0.003132832, 7);
        expect(result.asymptoticRatio).toBeCloseTo(1, 2);
        expect(result.asymptoticInRange).toBe(true);
        expect(meshConvergenceLabel(result.classification)).toBe('Converging');
        expect(formatGciPercent(result.gciFine)).toBe('0.0782%');
    });

    it('orders the levels by realized size', () => {
        const result = computeMeshConvergence([level(64000, 0.999375), level(1000, 0.99), level(8000, 0.9975)]);
        expect(result.observedOrder).toBeCloseTo(2, 5);
        expect(result.raw.levels.map((entry) => entry.cells)).toEqual([64000, 8000, 1000]);
    });

    it('handles negative values with a signed extrapolation', () => {
        const result = computeMeshConvergence([level(1000, -0.99), level(8000, -0.9975), level(64000, -0.999375)]);
        expect(result.classification).toBe('converging');
        expect(result.extrapolatedValue).toBeCloseTo(-1, 10);
        expect(result.gciFine).toBeCloseTo(0.000781739, 7);
    });

    it('handles exact and flat data', () => {
        const flat = computeMeshConvergence([level(1000, 1), level(8000, 1), level(64000, 1)]);
        expect(flat.classification).toBe('converging');
        expect(flat.observedOrder).toBeUndefined();
        expect(flat.extrapolatedValue).toBe(1);
        expect(flat.gciFine).toBe(0);
        const zeros = computeMeshConvergence([level(1000, 0), level(8000, 0), level(64000, 0)]);
        expect(zeros.classification).toBe('unavailable');
        expect(zeros.reason).toContain('close to zero');
        const nearZero = computeMeshConvergence([level(1000, 1e-14), level(8000, 2e-14), level(64000, 3e-14)]);
        expect(nearZero.classification).toBe('unavailable');
    });

    it('classifies duplicate resolutions from integer rounding', () => {
        const result = computeMeshConvergence([level(1000, 0.99), level(8000, 0.9975), level(8000, 0.999375)]);
        expect(result.classification).toBe('duplicate-resolution');
        expect(result.reason).toContain('same realized grid size');
        expect(result.raw.levels).toHaveLength(3);
    });

    it('classifies unequal ratios, oscillatory, and divergent changes', () => {
        const unequal = computeMeshConvergence([
            { cells: 1000, size: 0.1, sizeDefinition: definition, value: 0.9 },
            { cells: 8000, size: 0.05, sizeDefinition: definition, value: 0.97 },
            { cells: 27000, size: 0.033, sizeDefinition: definition, value: 0.99 }
        ]);
        expect(unequal.classification).toBe('unequal-ratios');
        expect(unequal.raw.ratios?.fineMedium).toBeCloseTo(1.515151515, 6);
        expect(unequal.raw.ratios?.mediumCoarse).toBeCloseTo(2, 6);

        const oscillatory = computeMeshConvergence([level(1000, 1), level(8000, 0.99), level(64000, 1)]);
        expect(oscillatory.classification).toBe('oscillatory');

        const divergent = computeMeshConvergence([level(1000, 0.7), level(8000, 0.8), level(64000, 1.0)]);
        expect(divergent.classification).toBe('divergent');
    });

    it('rejects regional or anisotropic families and mixed definitions', () => {
        const regional = computeMeshConvergence([level(1000, 0.99, undefined, 'regional'), level(8000, 0.9975), level(64000, 0.999375)]);
        expect(regional.classification).toBe('unavailable');
        expect(regional.reason).toContain('uniformly refined');

        const mixed = computeMeshConvergence([
            level(1000, 0.99),
            { cells: 8000, size: 0.05, sizeDefinition: { ...definition, source: 'other' }, value: 0.9975 },
            level(64000, 0.999375)
        ]);
        expect(mixed.classification).toBe('unavailable');
        expect(mixed.reason).toContain('different mesh-size definitions');

        const missing = computeMeshConvergence([level(1000, 0.99), level(8000, Number.NaN), level(64000, 0.999375)]);
        expect(missing.reason).toContain('finite measured value');
    });
});

describe('meshConvergenceStudy', () => {
    it('accepts three successful uniform refinements at one exact write', () => {
        const study = meshConvergenceStudy(sweep(), rows(), {
            timeId: '12',
            quantity: 'Outlet temperature',
            unit: '1',
            sampling: 'point',
            timeStep: { value: 0.001, unit: 's' }
        });
        expect(study.eligible).toBe(true);
        expect(study.reasons).toEqual([]);
        expect(study.levels.map((entry) => entry.cells)).toEqual([64000, 8000, 1000]);
        expect(study.result?.classification).toBe('converging');
        expect(study.result?.observedOrder).toBeCloseTo(2, 5);
        const report = meshConvergenceReportEvidence(study);
        expect(report?.levels.map((entry) => entry.label)).toEqual(['Fine', 'Medium', 'Coarse']);
        expect(report?.levels[0].cells).toBe(64000);
        expect(report?.gciFine).toBeCloseTo(study.result!.gciFine!, 12);
    });

    it('rejects time-step and incomplete studies with bounded reasons', () => {
        const timeStep = meshConvergenceStudy(sweep('timeStep'), rows(), { timeId: '12', quantity: 'value' });
        expect(timeStep.eligible).toBe(false);
        expect(codes(timeStep)).toContain('not-spatial-sweep');

        const two = meshConvergenceStudy(sweep(), rows().slice(0, 2), { timeId: '12', quantity: 'value' });
        expect(codes(two)).toContain('not-three-refinements');

        const stopped = sweep();
        stopped.variants[1].attempts[0].status = 'failed';
        const incomplete = meshConvergenceStudy(stopped, rows(), { timeId: '12', quantity: 'value' });
        expect(codes(incomplete)).toContain('incomplete-variants');
    });

    it('rejects a mismatched write, settings, and units', () => {
        const changedWrite = rows().map((row) => ({ ...row, timeId: '10' }));
        expect(codes(meshConvergenceStudy(sweep(), changedWrite, { timeId: '12', quantity: 'value' }))).toContain('write-mismatch');

        const pinned = sweep();
        pinned.verification = { timeId: '10', quantity: 'pressureDrop' };
        expect(codes(meshConvergenceStudy(pinned, rows(), { timeId: '12', quantity: 'value' }))).toContain('write-mismatch');

        const changedSettings = rows();
        changedSettings[2].settings = 'kOmegaSST';
        expect(codes(meshConvergenceStudy(sweep(), changedSettings, { timeId: '12', quantity: 'value' }))).toContain(
            'incompatible-settings'
        );

        const changedUnit = rows();
        changedUnit[2].unit = 'K';
        expect(codes(meshConvergenceStudy(sweep(), changedUnit, { timeId: '12', quantity: 'value' }))).toContain('incompatible-units');

        const changedGeometry = rows();
        changedGeometry[2].geometry = 'block-b';
        expect(codes(meshConvergenceStudy(sweep(), changedGeometry, { timeId: '12', quantity: 'value' }))).toContain(
            'incompatible-geometry'
        );
    });

    it('requires a fixed or justified time step', () => {
        const varying = rows();
        varying[1].timeStep = 0.0005;
        varying[2].timeStep = 0.00025;
        const unsupported = meshConvergenceStudy(sweep(), varying, { timeId: '12', quantity: 'value' });
        expect(codes(unsupported)).toContain('time-step-varies');

        const justified = meshConvergenceStudy(sweep(), varying, {
            timeId: '12',
            quantity: 'value',
            timeStep: { value: 0.0005, unit: 's', justification: 'Temporal error was checked separately at the finest mesh.' }
        });
        expect(justified.reasons).toEqual([]);
        expect(justified.eligible).toBe(true);
    });

    it('reports duplicate realized resolution from integer rounding', () => {
        const duplicated = rows().map((row, index) => ({ ...row, cells: [1000, 8000, 8000][index] }));
        const study = meshConvergenceStudy(sweep(), duplicated, { timeId: '12', quantity: 'value' });
        expect(study.eligible).toBe(false);
        expect(codes(study)).toContain('duplicate-resolution');
        expect(study.result?.classification).toBe('duplicate-resolution');
    });

    it('rejects regional meshes and missing realized sizes', () => {
        const regional = rows().map((row) => ({ ...row, meshKind: 'regional' as const }));
        expect(codes(meshConvergenceStudy(sweep(), regional, { timeId: '12', quantity: 'value' }))).toContain(
            'incompatible-size-definition'
        );

        const missing = rows().map((row) => ({ ...row, cells: undefined }));
        expect(codes(meshConvergenceStudy(sweep(), missing, { timeId: '12', quantity: 'value' }))).toContain('missing-realized-size');
    });
});
