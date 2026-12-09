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
import {
    OPENFOAM_CHANNEL_BENCHMARK,
    createChannelBenchmarkDefinition,
    type OpenFOAMBenchmarkChannelMeasurement,
    type OpenFOAMBenchmarkDefinition
} from '../../common/openfoam-benchmark';
import {
    benchmarkEvidenceJson,
    benchmarkReportEvidence,
    benchmarkVerdictLabel,
    channelCellAverage,
    channelContainingCell,
    channelVelocityAt,
    evaluateChannelBenchmark
} from './openfoam-benchmark-model';

const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, '../../../tests/fixtures/benchmarks', name), 'utf8');

function profileFromCsv(): { positions: number[]; values: number[] } {
    const positions: number[] = [];
    const values: number[] = [];
    for (const line of fixture('plane-poiseuille-profile.csv').split(/\r?\n/)) {
        if (!line || line.startsWith('#')) {
            continue;
        }
        const [position, value] = line.split(',');
        if (position === 'position_m') {
            continue;
        }
        positions.push(Number(position));
        values.push(Number(value));
    }
    return { positions, values };
}

function measurement(overrides: Partial<OpenFOAMBenchmarkChannelMeasurement> = {}): OpenFOAMBenchmarkChannelMeasurement {
    const { positions, values } = profileFromCsv();
    return {
        write: { id: '12', value: 12, unit: 's' },
        geometry: { length: 0.1, height: 0.002, width: 0.02, unit: 'm' },
        viscosity: { value: 1e-6, unit: 'm2/s' },
        inletVelocity: { value: 0.001, unit: 'm/s' },
        sampling: 'sample-position',
        profile: { positions, values, unit: 'm/s', section: { value: 0.075, unit: 'm' }, field: 'U' },
        sectionFlow: { value: 4e-8, unit: 'm3/s', method: 'patch flux' },
        pressureGradient: { value: 0.003, unit: 'm/s2', method: 'patch pressure over length' },
        provenance: { kind: 'analytic-fixture', method: 'CSV analytic values; not a solver run' },
        ...overrides
    };
}

describe('channel benchmark fixture', () => {
    it('loads the committed definition and closed-form reference', () => {
        const definition = JSON.parse(fixture('channel-benchmark-v1.json')) as OpenFOAMBenchmarkDefinition;
        expect(definition).toEqual(OPENFOAM_CHANNEL_BENCHMARK);
        const { positions, values } = profileFromCsv();
        expect(positions).toHaveLength(19);
        positions.forEach((position, index) => {
            const cell = channelContainingCell(0.002, 20, position);
            expect(cell.index).toBe(index);
            expect(values[index]).toBeCloseTo(channelCellAverage(0.003, 1e-6, 0.002, cell.from, cell.to), 12);
        });
        expect(channelVelocityAt(0.003, 1e-6, 0.002, 0.001)).toBeCloseTo(0.0015, 12);
        expect(channelCellAverage(0.003, 1e-6, 0.002, 0.0009, 0.0011)).toBeGreaterThan(0.0014);
    });
});

describe('evaluateChannelBenchmark', () => {
    it('compares several positions and reports absolute and relative error', () => {
        const evaluation = evaluateChannelBenchmark(OPENFOAM_CHANNEL_BENCHMARK, measurement());
        expect(evaluation.verdict).toBe('passed');
        const velocityRows = evaluation.rows.filter((row) => row.quantity === 'axialVelocity');
        expect(velocityRows).toHaveLength(19);
        for (const row of velocityRows) {
            expect(row.unit).toBe('m/s');
            expect(row.position).toBeDefined();
            expect(row.absoluteError).toBeCloseTo(0, 12);
            expect(row.relativeError).toBeCloseTo(0, 12);
            expect(row.verdict).toBe('passed');
        }
        expect(evaluation.rows.find((row) => row.quantity === 'sectionFlow')?.reference).toBeCloseTo(4e-8, 15);
        expect(evaluation.rows.find((row) => row.quantity === 'pressureGradient')?.reference).toBeCloseTo(0.003, 12);
        expect(evaluation.reference.values?.maxVelocity).toBeCloseTo(0.0015, 12);
        expect(evaluation.write?.id).toBe('12');
    });

    it('maps a containing-cell station to the low-coordinate cell at a face and the last cell at the wall', () => {
        const first = channelContainingCell(0.002, 20, 0);
        expect(first.index).toBe(0);
        expect(first.from).toBe(0);
        expect(first.to).toBeCloseTo(0.0001, 12);
        const centre = channelContainingCell(0.002, 20, 0.00025);
        expect(centre.index).toBe(2);
        expect(centre.from).toBeCloseTo(0.0002, 12);
        expect(centre.to).toBeCloseTo(0.0003, 12);
        const face = channelContainingCell(0.002, 20, 0.0005);
        expect(face.index).toBe(4);
        expect(face.from).toBeCloseTo(0.0004, 12);
        expect(face.to).toBeCloseTo(0.0005, 12);
        const last = channelContainingCell(0.002, 20, 0.002);
        expect(last.index).toBe(19);
        expect(last.from).toBeCloseTo(0.0019, 12);
        expect(last.to).toBeCloseTo(0.002, 12);
    });

    it('evaluates a reviewed 24 s containing-cell measurement from a real icoFoam run', () => {
        const positions = [0, 0.00025, 0.0005, 0.00075, 0.001, 0.00125, 0.0015, 0.00175, 0.002];
        const values = [
            0.00015289010480046272, 0.0006725216517224908, 0.0010696889366954565, 0.0014361286303028464, 0.0015277100028470159,
            0.0014361286303028464, 0.0012223938247188926, 0.0006725216517224908, 0.00015289010480046272
        ];
        const evaluation = evaluateChannelBenchmark(
            OPENFOAM_CHANNEL_BENCHMARK,
            measurement({
                write: { id: '24', value: 24, unit: 's' },
                profile: { positions, values, unit: 'm/s', section: { value: 0.05, unit: 'm' }, field: 'U' },
                sectionFlow: { value: 4.000505025730527e-8, unit: 'm3/s', method: 'velocity-estimate' },
                pressureGradient: { value: 0.0030282256121605036, unit: 'm/s2', method: 'kinematic inlet-to-outlet patch pressure' },
                provenance: { kind: 'saved-attempt', runId: 'run-1', projectName: 'benchmark-channel', fields: ['U', 'p'] }
            })
        );
        expect(evaluation.verdict).toBe('passed');
        expect(evaluation.rows).toHaveLength(11);
        const wall = evaluation.rows.find((row) => row.quantity === 'axialVelocity' && row.position?.value === 0);
        expect(wall?.reference).toBeCloseTo(channelCellAverage(0.003, 1e-6, 0.002, 0, 0.0001), 12);
        expect(evaluation.rows.find((row) => row.quantity === 'sectionFlow')?.measured).toBeCloseTo(4.000505025730527e-8, 20);
        expect(evaluation.rows.find((row) => row.quantity === 'pressureGradient')?.measured).toBeCloseTo(0.0030282256121605036, 12);
        expect(evaluation.checks.find((entry) => entry.id === 'profile')?.state).toBe('passed');
        expect(evaluation.checks.find((entry) => entry.id === 'section-flow')?.state).toBe('passed');
        expect(evaluation.checks.find((entry) => entry.id === 'pressure-gradient')?.state).toBe('passed');
    });

    it('does not treat a containing-cell station as a point sample', () => {
        const positions = [0.0005, 0.0015];
        const pointValues = positions.map((position) => channelVelocityAt(0.003, 1e-6, 0.002, position));
        const evaluation = evaluateChannelBenchmark(
            OPENFOAM_CHANNEL_BENCHMARK,
            measurement({
                profile: { positions, values: pointValues, unit: 'm/s', section: { value: 0.075, unit: 'm' } }
            })
        );
        expect(evaluation.verdict).toBe('failed');
        expect(evaluation.rows.filter((row) => row.quantity === 'axialVelocity').every((row) => row.verdict === 'failed')).toBe(true);
    });

    it('accepts a small measured offset inside tolerance and fails a larger one', () => {
        const { positions, values } = profileFromCsv();
        const small = values.map((value) => value * 1.005);
        const passing = evaluateChannelBenchmark(
            OPENFOAM_CHANNEL_BENCHMARK,
            measurement({ profile: { positions, values: small, unit: 'm/s', section: { value: 0.075, unit: 'm' } } })
        );
        expect(passing.verdict).toBe('passed');
        const large = values.map((value) => value * 1.1);
        const failing = evaluateChannelBenchmark(
            OPENFOAM_CHANNEL_BENCHMARK,
            measurement({ profile: { positions, values: large, unit: 'm/s', section: { value: 0.075, unit: 'm' } } })
        );
        expect(failing.verdict).toBe('failed');
        expect(failing.rows.some((row) => row.quantity === 'axialVelocity' && row.verdict === 'failed')).toBe(true);
    });

    it('rejects mismatched geometry, units, write, and sampling with reasons', () => {
        const geometry = evaluateChannelBenchmark(
            OPENFOAM_CHANNEL_BENCHMARK,
            measurement({ geometry: { length: 0.1, height: 0.004, width: 0.02, unit: 'm' } })
        );
        expect(geometry.verdict).toBe('unavailable');
        expect(geometry.checks.find((entry) => entry.id === 'geometry')?.detail).toContain('differs');

        const units = evaluateChannelBenchmark(
            OPENFOAM_CHANNEL_BENCHMARK,
            measurement({
                profile: {
                    positions: profileFromCsv().positions,
                    values: profileFromCsv().values,
                    unit: 'cm/s' as unknown as 'm/s',
                    section: { value: 0.075, unit: 'm' }
                }
            })
        );
        expect(units.checks.find((entry) => entry.id === 'profile')?.detail).toContain('m/s');

        const pressure = evaluateChannelBenchmark(
            OPENFOAM_CHANNEL_BENCHMARK,
            measurement({ pressureGradient: { value: 3, unit: 'Pa/m' as unknown as 'm/s2' } })
        );
        expect(pressure.checks.find((entry) => entry.id === 'pressure-gradient')?.detail).toContain('Pa/m');

        const write = evaluateChannelBenchmark(OPENFOAM_CHANNEL_BENCHMARK, measurement({ write: { id: '30', value: 30, unit: 's' } }));
        expect(write.checks.find((entry) => entry.id === 'window')?.state).toBe('unavailable');
        expect(write.verdict).toBe('unavailable');

        const sampling = evaluateChannelBenchmark(
            OPENFOAM_CHANNEL_BENCHMARK,
            measurement({ sampling: 'cell-average', cellHeight: { value: 5e-5, unit: 'm' } })
        );
        expect(sampling.checks.find((entry) => entry.id === 'sampling')?.state).toBe('unavailable');
        expect(sampling.verdict).toBe('unavailable');
    });

    it('rejects a pinned write mismatch and a section before the developed region', () => {
        const definition = createChannelBenchmarkDefinition();
        definition.evaluation.expectedWriteId = '12';
        const mismatch = evaluateChannelBenchmark(definition, measurement({ write: { id: '1.2e+01', value: 12, unit: 's' } }));
        expect(mismatch.verdict).toBe('unavailable');
        expect(mismatch.checks.find((entry) => entry.id === 'write')?.detail).toContain('pins write 12');

        const { positions, values } = profileFromCsv();
        const entrance = evaluateChannelBenchmark(
            OPENFOAM_CHANNEL_BENCHMARK,
            measurement({ profile: { positions, values, unit: 'm/s', section: { value: 0.01, unit: 'm' } } })
        );
        expect(entrance.checks.find((entry) => entry.id === 'profile')?.detail).toContain('developed region');
        expect(entrance.verdict).toBe('unavailable');
    });

    it('reports a stopped run with missing fields as explicit unavailable checks', () => {
        const stopped = evaluateChannelBenchmark(
            OPENFOAM_CHANNEL_BENCHMARK,
            measurement({
                profile: undefined,
                sectionFlow: undefined,
                pressureGradient: undefined,
                provenance: { kind: 'saved-attempt', runId: 'run-1', fields: ['p'] }
            })
        );
        expect(stopped.verdict).toBe('unavailable');
        expect(stopped.checks.find((entry) => entry.id === 'profile')?.detail).toContain('no written axial-velocity profile');
        expect(stopped.checks.find((entry) => entry.id === 'section-flow')?.detail).toContain('no section flow');
        expect(stopped.checks.find((entry) => entry.id === 'pressure-gradient')?.detail).toContain('no driving pressure gradient');
        expect(benchmarkVerdictLabel(stopped.verdict)).toBe('Unavailable');
    });

    it('uses cell-average semantics only when the cell height is supplied', () => {
        const definition = createChannelBenchmarkDefinition();
        definition.evaluation.sampling = 'cell-average';
        const positions = [0.00005, 0.00015, 0.0005, 0.001, 0.0015];
        const values = positions.map((position) =>
            channelCellAverage(0.003, 1e-6, 0.002, Math.max(0, position - 0.0001 / 2), Math.min(0.002, position + 0.0001 / 2))
        );
        const evaluation = evaluateChannelBenchmark(
            definition,
            measurement({
                sampling: 'cell-average',
                cellHeight: { value: 0.0001, unit: 'm' },
                profile: { positions, values, unit: 'm/s', section: { value: 0.075, unit: 'm' } }
            })
        );
        expect(evaluation.verdict).toBe('passed');
        expect(evaluation.rows.filter((row) => row.quantity === 'axialVelocity')).toHaveLength(5);

        const missingCell = evaluateChannelBenchmark(
            definition,
            measurement({
                sampling: 'cell-average',
                profile: { positions, values, unit: 'm/s', section: { value: 0.075, unit: 'm' } }
            })
        );
        expect(missingCell.checks.find((entry) => entry.id === 'profile')?.detail).toContain('cell height');
        expect(missingCell.verdict).toBe('unavailable');
    });

    it('reproduces the same evidence from the same fixture', () => {
        const first = evaluateChannelBenchmark(OPENFOAM_CHANNEL_BENCHMARK, measurement());
        const second = evaluateChannelBenchmark(OPENFOAM_CHANNEL_BENCHMARK, measurement());
        expect(benchmarkEvidenceJson(first)).toBe(benchmarkEvidenceJson(second));
        expect(JSON.parse(benchmarkEvidenceJson(first)).rows).toHaveLength(first.rows.length);
        expect(benchmarkEvidenceJson(first).endsWith('\n')).toBe(true);
    });

    it('converts the evaluator result into report evidence without changing values', () => {
        const evaluation = evaluateChannelBenchmark(OPENFOAM_CHANNEL_BENCHMARK, measurement());
        const report = benchmarkReportEvidence(evaluation);
        expect(report.verdict).toBe('passed');
        expect(report.rows).toHaveLength(evaluation.rows.length);
        expect(report.rows[0].reference).toBe(evaluation.rows[0].reference);
        expect(report.rows[0].measured).toBe(evaluation.rows[0].measured);
        expect(report.write?.id).toBe('12');
        expect(report.evidenceLabel).toBe('Analytic solution');
    });
});
