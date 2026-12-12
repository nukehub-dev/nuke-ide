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

/**
 * Pure evaluator for the laminar plane Poiseuille channel benchmark.
 *
 * The evaluator never starts a solver and never throws for a mismatched
 * measurement. A stale write, wrong units, changed geometry, or a stopped run
 * with missing fields yields an unavailable check with a concrete reason. The
 * returned object is deterministic: the same definition and measurement
 * produce byte-identical evidence through {@link benchmarkEvidenceJson}.
 *
 * @module openfoam-studio/browser
 */

import {
    OPENFOAM_BENCHMARK_SCHEMA_VERSION,
    OPENFOAM_BENCHMARK_QUANTITY_LABELS,
    benchmarkEvidenceLabel,
    stableStringify
} from '../../common/openfoam-benchmark';
import type {
    OpenFOAMBenchmarkChannelMeasurement,
    OpenFOAMBenchmarkCheck,
    OpenFOAMBenchmarkCheckState,
    OpenFOAMBenchmarkDefinition,
    OpenFOAMBenchmarkEvaluation,
    OpenFOAMBenchmarkQuantity,
    OpenFOAMBenchmarkRow,
    OpenFOAMBenchmarkSampling,
    OpenFOAMBenchmarkVerdict,
    OpenFOAMBenchmarkWrite,
    OpenFOAMReportBenchmark
} from '../../common/openfoam-benchmark';

const relativeTolerance = 1e-9;

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function close(left: number, right: number): boolean {
    return Math.abs(left - right) <= relativeTolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function fmt(value: number): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    if (value === 0) {
        return '0';
    }
    if (Math.abs(value) < 1e-3 || Math.abs(value) >= 1e6) {
        return value.toExponential(4);
    }
    return Number(value.toPrecision(6)).toString();
}

/**
 * Analytic plane Poiseuille velocity at wall distance `y`.
 *
 * u(y) = G / (2 ν) · y · (H − y), with the driving kinematic gradient G.
 */
export function channelVelocityAt(gradient: number, viscosity: number, height: number, y: number): number {
    return (gradient / (2 * viscosity)) * y * (height - y);
}

/**
 * Analytic cell average over [from, to].
 *
 * The primitive of (G / 2ν)(H y − y²) is (G / 2ν)(H y² / 2 − y³ / 3), so the
 * average is (F(to) − F(from)) / (to − from).
 */
export function channelCellAverage(gradient: number, viscosity: number, height: number, from: number, to: number): number {
    const primitive = (y: number): number => (gradient / (2 * viscosity)) * ((height * y * y) / 2 - (y * y * y) / 3);
    return (primitive(to) - primitive(from)) / (to - from);
}

/**
 * Cell that supplies a containing-cell station value.
 *
 * OpenFOAM's point sampler returns the finite-volume value of the cell that
 * contains the station. A station exactly on a face resolves to the cell on
 * the low-coordinate side, which keeps the mapping deterministic. A station at
 * the upper wall resolves to the last cell.
 */
export function channelContainingCell(height: number, cells: number, position: number): { index: number; from: number; to: number } {
    const cellHeight = height / cells;
    const raw = Math.ceil(position / cellHeight - 1e-9) - 1;
    const index = Math.max(0, Math.min(cells - 1, raw));
    return { index, from: index * cellHeight, to: (index + 1) * cellHeight };
}

function rowVerdict(row: Pick<OpenFOAMBenchmarkRow, 'absoluteError' | 'relativeError' | 'tolerance'>): 'passed' | 'failed' {
    const absolute = Math.abs(row.absoluteError) <= row.tolerance.absolute;
    const relative = row.relativeError !== undefined && Math.abs(row.relativeError) <= row.tolerance.relative;
    return absolute || relative ? 'passed' : 'failed';
}

function makeRow(
    quantity: OpenFOAMBenchmarkQuantity,
    label: string,
    unit: string,
    reference: number,
    measured: number,
    tolerance: { absolute: number; relative: number },
    position?: { value: number; unit: 'm' }
): OpenFOAMBenchmarkRow {
    const absoluteError = measured - reference;
    const relativeError = Math.abs(reference) > 0 ? Math.abs(absoluteError) / Math.abs(reference) : undefined;
    const row: OpenFOAMBenchmarkRow = {
        quantity,
        label,
        ...(position === undefined ? {} : { position }),
        unit,
        reference,
        measured,
        absoluteError,
        ...(relativeError === undefined ? {} : { relativeError }),
        tolerance,
        verdict: 'failed'
    };
    row.verdict = rowVerdict(row);
    return row;
}

function check(
    checks: OpenFOAMBenchmarkCheck[],
    id: OpenFOAMBenchmarkCheck['id'],
    label: string,
    state: OpenFOAMBenchmarkCheckState,
    detail: string
): void {
    checks.push({ id, label, state, detail });
}

function quantityCheck(checks: readonly OpenFOAMBenchmarkCheck[], id: OpenFOAMBenchmarkCheck['id']): OpenFOAMBenchmarkCheck | undefined {
    return checks.find((entry) => entry.id === id);
}

/**
 * Evaluate one measured channel state against a benchmark definition.
 *
 * Required quantities decide the overall verdict. A required quantity that is
 * missing makes the result unavailable; a present quantity outside tolerance
 * makes it failed. Optional quantities still contribute their rows and can
 * fail the result.
 */
export function evaluateChannelBenchmark(
    definition: OpenFOAMBenchmarkDefinition,
    measurement: OpenFOAMBenchmarkChannelMeasurement
): OpenFOAMBenchmarkEvaluation {
    const checks: OpenFOAMBenchmarkCheck[] = [];
    const rows: OpenFOAMBenchmarkRow[] = [];
    const empty: OpenFOAMBenchmarkEvaluation = {
        version: OPENFOAM_BENCHMARK_SCHEMA_VERSION,
        benchmarkId: typeof definition?.id === 'string' ? definition.id : 'unknown-benchmark',
        benchmarkTitle: typeof definition?.title === 'string' ? definition.title : 'Unnamed benchmark',
        evidenceClass: definition?.evidenceClass ?? 'analytic',
        evidenceLabel: benchmarkEvidenceLabel(definition),
        verdict: 'unavailable',
        window: definition?.evaluation?.window ?? { from: 0, to: 0, unit: 's' },
        sampling: measurement?.sampling ?? definition?.evaluation?.sampling ?? 'sample-position',
        reference: {
            method: definition?.reference?.method ?? 'Unavailable reference',
            equation: definition?.reference?.equation ?? '',
            provenance: definition?.reference?.provenance ?? '',
            assumptions: definition?.reference?.assumptions ?? [],
            limitations: definition?.reference?.limitations ?? []
        },
        rows,
        checks,
        provenance: measurement?.provenance ?? { kind: 'analytic-fixture' }
    };
    const unavailable = (): OpenFOAMBenchmarkEvaluation => {
        empty.verdict = 'unavailable';
        return empty;
    };

    if (!definition || definition.version !== OPENFOAM_BENCHMARK_SCHEMA_VERSION) {
        check(checks, 'definition', 'Benchmark definition', 'unavailable', 'The benchmark definition version is unsupported.');
        return unavailable();
    }
    const nominal = definition.case;
    if (
        !finite(nominal.geometry.length) ||
        !finite(nominal.geometry.height) ||
        !finite(nominal.geometry.width) ||
        nominal.geometry.length <= 0 ||
        nominal.geometry.height <= 0 ||
        nominal.geometry.width <= 0 ||
        !finite(nominal.viscosity.value) ||
        nominal.viscosity.value <= 0 ||
        !finite(nominal.inletVelocity.value) ||
        nominal.inletVelocity.value <= 0 ||
        definition.evaluation.window.from < 0 ||
        !(definition.evaluation.window.to > definition.evaluation.window.from)
    ) {
        check(
            checks,
            'definition',
            'Benchmark definition',
            'unavailable',
            'The benchmark definition has invalid geometry or reference constants.'
        );
        return unavailable();
    }
    check(
        checks,
        'definition',
        'Benchmark definition',
        'passed',
        definition.evidenceClass + ' reference; version ' + definition.version + '.'
    );

    if (!measurement || !measurement.provenance || !measurement.geometry || !measurement.viscosity) {
        check(checks, 'geometry', 'Case geometry', 'unavailable', 'The measurement does not carry the saved case geometry and viscosity.');
        return unavailable();
    }

    const geometry = measurement.geometry;
    const geometryFinite =
        geometry.unit === 'm' &&
        finite(geometry.length) &&
        finite(geometry.height) &&
        finite(geometry.width) &&
        geometry.length > 0 &&
        geometry.height > 0 &&
        geometry.width > 0;
    const geometryMatches =
        geometryFinite &&
        close(geometry.length, nominal.geometry.length) &&
        close(geometry.height, nominal.geometry.height) &&
        close(geometry.width, nominal.geometry.width);
    const widthRatio = geometryFinite ? geometry.width / geometry.height : Number.NaN;
    if (!geometryFinite || geometry.unit !== 'm') {
        check(checks, 'geometry', 'Case geometry', 'unavailable', 'Geometry must be supplied in metres.');
    } else if (!geometryMatches) {
        check(
            checks,
            'geometry',
            'Case geometry',
            'unavailable',
            'Measured geometry ' +
                [geometry.length, geometry.height, geometry.width].map(fmt).join(' × ') +
                ' m differs from the benchmark case ' +
                [nominal.geometry.length, nominal.geometry.height, nominal.geometry.width].map(fmt).join(' × ') +
                ' m.'
        );
    } else if (!(widthRatio >= nominal.minimumWidthRatio)) {
        check(
            checks,
            'geometry',
            'Case geometry',
            'unavailable',
            'The width-to-height ratio is ' +
                fmt(widthRatio) +
                '; the plane-channel reference needs at least ' +
                fmt(nominal.minimumWidthRatio) +
                '.'
        );
    } else {
        check(checks, 'geometry', 'Case geometry', 'passed', 'Matched the benchmark block geometry in metres.');
    }

    const viscosity = measurement.viscosity;
    if (viscosity.unit !== 'm2/s' || !finite(viscosity.value) || viscosity.value <= 0) {
        check(checks, 'viscosity', 'Kinematic viscosity', 'unavailable', 'Viscosity must be a positive value in m²/s.');
    } else if (!close(viscosity.value, nominal.viscosity.value)) {
        check(
            checks,
            'viscosity',
            'Kinematic viscosity',
            'unavailable',
            'Measured ν = ' + fmt(viscosity.value) + ' m²/s differs from the benchmark ν = ' + fmt(nominal.viscosity.value) + ' m²/s.'
        );
    } else {
        check(checks, 'viscosity', 'Kinematic viscosity', 'passed', 'Matched ν = ' + fmt(viscosity.value) + ' m²/s (kinematic).');
    }

    const inlet = measurement.inletVelocity ?? nominal.inletVelocity;
    let meanVelocity = nominal.inletVelocity.value;
    if (inlet.unit !== 'm/s' || !finite(inlet.value) || inlet.value <= 0) {
        check(checks, 'inlet', 'Inlet velocity', 'unavailable', 'Inlet velocity must be a positive value in m/s.');
    } else if (!close(inlet.value, nominal.inletVelocity.value)) {
        check(
            checks,
            'inlet',
            'Inlet velocity',
            'unavailable',
            'Measured inlet velocity ' + fmt(inlet.value) + ' m/s differs from the benchmark ' + fmt(nominal.inletVelocity.value) + ' m/s.'
        );
    } else {
        meanVelocity = inlet.value;
        check(checks, 'inlet', 'Inlet velocity', 'passed', 'Matched uniform inlet velocity ' + fmt(inlet.value) + ' m/s.');
    }

    const write: OpenFOAMBenchmarkWrite | undefined =
        measurement.write && typeof measurement.write.id === 'string' && measurement.write.id.length > 0 ? measurement.write : undefined;
    if (!write || !finite(write.value) || write.value < 0 || write.unit !== 's') {
        check(checks, 'write', 'Exact write', 'unavailable', 'Provide the exact written time directory name and its time in seconds.');
    } else if (definition.evaluation.expectedWriteId !== undefined && write.id !== definition.evaluation.expectedWriteId) {
        check(
            checks,
            'write',
            'Exact write',
            'unavailable',
            'The benchmark pins write ' + definition.evaluation.expectedWriteId + ', but the measurement uses ' + write.id + '.'
        );
    } else {
        check(checks, 'write', 'Exact write', 'passed', 'Write ' + write.id + ' (' + fmt(write.value) + ' s).');
    }

    const window = definition.evaluation.window;
    if (!write || !finite(write.value)) {
        check(checks, 'window', 'Steady window', 'unavailable', 'The evaluation window cannot be checked without a written time.');
    } else if (write.value < window.from || write.value > window.to) {
        check(
            checks,
            'window',
            'Steady window',
            'unavailable',
            'Write ' + fmt(write.value) + ' s is outside the reviewed steady window ' + fmt(window.from) + '–' + fmt(window.to) + ' s.'
        );
    } else {
        check(
            checks,
            'window',
            'Steady window',
            'passed',
            'Write ' + fmt(write.value) + ' s is inside ' + fmt(window.from) + '–' + fmt(window.to) + ' s.'
        );
    }

    if (measurement.sampling !== definition.evaluation.sampling) {
        check(
            checks,
            'sampling',
            'Profile sampling',
            'unavailable',
            'The benchmark expects ' + definition.evaluation.sampling + ' values, but the measurement records ' + measurement.sampling + '.'
        );
    } else if (definition.evaluation.sampling === 'sample-position') {
        check(
            checks,
            'sampling',
            'Profile sampling',
            'passed',
            'sample-position (containing-cell station) semantics matched the definition.'
        );
    } else {
        check(checks, 'sampling', 'Profile sampling', 'passed', definition.evaluation.sampling + ' semantics matched the definition.');
    }

    const invalidBase = checks.some(
        (entry) => entry.state === 'unavailable' && ['definition', 'geometry', 'viscosity', 'inlet'].includes(entry.id)
    );
    const referenceValues = invalidBase
        ? undefined
        : {
              meanVelocity,
              maxVelocity: (12 * meanVelocity) / 8,
              drivingGradient: (12 * viscosity.value * meanVelocity) / (nominal.geometry.height * nominal.geometry.height),
              sectionFlow: meanVelocity * nominal.geometry.height * nominal.geometry.width,
              unit: { velocity: 'm/s' as const, gradient: 'm/s2' as const, flow: 'm3/s' as const }
          };
    empty.reference.values = referenceValues;

    if (!referenceValues) {
        check(checks, 'profile', 'Axial velocity profile', 'unavailable', 'The reference cannot be evaluated for this case.');
        check(checks, 'section-flow', 'Section flow', 'unavailable', 'The reference cannot be evaluated for this case.');
        check(checks, 'pressure-gradient', 'Driving pressure gradient', 'unavailable', 'The reference cannot be evaluated for this case.');
        empty.verdict = 'unavailable';
        return empty;
    }

    const writePassed = quantityCheck(checks, 'write')?.state === 'passed';
    const windowPassed = quantityCheck(checks, 'window')?.state === 'passed';
    const samplingPassed = quantityCheck(checks, 'sampling')?.state === 'passed';
    const profile = measurement.profile;
    if (!writePassed || !windowPassed || !samplingPassed) {
        check(
            checks,
            'profile',
            'Axial velocity profile',
            'unavailable',
            'The profile is not comparable until the write, window, and sampling checks pass.'
        );
    } else if (!profile) {
        check(checks, 'profile', 'Axial velocity profile', 'unavailable', 'The saved measurement has no written axial-velocity profile.');
    } else {
        const problem = profileProblem(definition, measurement, profile, rows, referenceValues.drivingGradient);
        if (problem) {
            check(checks, 'profile', 'Axial velocity profile', 'unavailable', problem);
        } else {
            const failed = rows.filter((row) => row.quantity === 'axialVelocity' && row.verdict === 'failed').length;
            check(
                checks,
                'profile',
                'Axial velocity profile',
                failed > 0 ? 'failed' : 'passed',
                failed > 0
                    ? failed + ' of ' + rows.filter((row) => row.quantity === 'axialVelocity').length + ' positions are outside tolerance.'
                    : rows.filter((row) => row.quantity === 'axialVelocity').length + ' positions are within tolerance.'
            );
        }
    }

    if (!writePassed || !windowPassed) {
        check(
            checks,
            'section-flow',
            'Section flow',
            'unavailable',
            'Section flow is not comparable until the write and window checks pass.'
        );
    } else if (!measurement.sectionFlow) {
        check(checks, 'section-flow', 'Section flow', 'unavailable', 'The saved measurement has no section flow.');
    } else if (measurement.sectionFlow.unit !== 'm3/s' || !finite(measurement.sectionFlow.value)) {
        check(checks, 'section-flow', 'Section flow', 'unavailable', 'Section flow must be a finite value in m³/s.');
    } else {
        const row = makeRow(
            'sectionFlow',
            OPENFOAM_BENCHMARK_QUANTITY_LABELS.sectionFlow,
            'm3/s',
            referenceValues.sectionFlow,
            measurement.sectionFlow.value,
            definition.evaluation.tolerance.sectionFlow
        );
        rows.push(row);
        check(
            checks,
            'section-flow',
            'Section flow',
            row.verdict,
            'Measured ' + fmt(row.measured) + ' m³/s; reference ' + fmt(row.reference) + ' m³/s.'
        );
    }

    if (!writePassed || !windowPassed) {
        check(
            checks,
            'pressure-gradient',
            'Driving pressure gradient',
            'unavailable',
            'The gradient is not comparable until the write and window checks pass.'
        );
    } else if (!measurement.pressureGradient) {
        check(
            checks,
            'pressure-gradient',
            'Driving pressure gradient',
            'unavailable',
            'The saved measurement has no driving pressure gradient.'
        );
    } else if (measurement.pressureGradient.unit !== 'm/s2' || !finite(measurement.pressureGradient.value)) {
        check(
            checks,
            'pressure-gradient',
            'Driving pressure gradient',
            'unavailable',
            'The gradient must be kinematic pressure over length in m/s²; dynamic Pa/m requires division by density.'
        );
    } else {
        const row = makeRow(
            'pressureGradient',
            OPENFOAM_BENCHMARK_QUANTITY_LABELS.pressureGradient,
            'm/s2',
            referenceValues.drivingGradient,
            measurement.pressureGradient.value,
            definition.evaluation.tolerance.pressureGradient
        );
        rows.push(row);
        check(
            checks,
            'pressure-gradient',
            'Driving pressure gradient',
            row.verdict,
            'Measured ' + fmt(row.measured) + ' m/s²; reference ' + fmt(row.reference) + ' m/s².'
        );
    }

    const failedRows = rows.some((row) => row.verdict === 'failed');
    const requiredChecks: Record<OpenFOAMBenchmarkQuantity, OpenFOAMBenchmarkCheck['id'][]> = {
        axialVelocity: ['profile'],
        sectionFlow: ['section-flow'],
        pressureGradient: ['pressure-gradient']
    };
    const requiredPassed = (definition.evaluation.required ?? []).every((quantity) =>
        (requiredChecks[quantity] ?? []).every((id) => quantityCheck(checks, id)?.state === 'passed')
    );
    const requiredPresent = (definition.evaluation.required ?? []).length > 0;
    let verdict: OpenFOAMBenchmarkVerdict;
    if (failedRows) {
        verdict = 'failed';
    } else if (requiredPassed && requiredPresent) {
        verdict = 'passed';
    } else {
        verdict = 'unavailable';
    }
    empty.verdict = verdict;
    if (write) {
        empty.write = write;
    }
    return empty;
}

function profileProblem(
    definition: OpenFOAMBenchmarkDefinition,
    measurement: OpenFOAMBenchmarkChannelMeasurement,
    profile: NonNullable<OpenFOAMBenchmarkChannelMeasurement['profile']>,
    rows: OpenFOAMBenchmarkRow[],
    gradient: number
): string | undefined {
    const height = measurement.geometry.height;
    if (profile.unit !== 'm/s' || !Array.isArray(profile.positions) || !Array.isArray(profile.values)) {
        return 'The profile needs a position array and a velocity array in m/s.';
    }
    if (profile.positions.length === 0 || profile.positions.length !== profile.values.length) {
        return 'Profile positions and values must be non-empty and the same length.';
    }
    if (profile.positions.some((position) => !finite(position)) || profile.values.some((value) => !finite(value))) {
        return 'Profile positions and values must all be finite numbers.';
    }
    if (profile.positions.some((position) => position < 0 || position > height)) {
        return 'A profile position falls outside the channel height.';
    }
    if (new Set(profile.positions).size !== profile.positions.length) {
        return 'Profile positions must be unique.';
    }
    if (profile.section) {
        if (profile.section.unit !== 'm' || !finite(profile.section.value)) {
            return 'The sampled section needs a position in metres.';
        }
        if (profile.section.value < definition.evaluation.developedFrom.value || profile.section.value > measurement.geometry.length) {
            return (
                'The sampled section at ' +
                fmt(profile.section.value) +
                ' m is outside the developed region ' +
                fmt(definition.evaluation.developedFrom.value) +
                '–' +
                fmt(measurement.geometry.length) +
                ' m.'
            );
        }
    }
    let cellHeight: number | undefined;
    if (measurement.sampling === 'cell-average') {
        if (
            !measurement.cellHeight ||
            measurement.cellHeight.unit !== 'm' ||
            !finite(measurement.cellHeight.value) ||
            measurement.cellHeight.value <= 0
        ) {
            return 'Cell-average sampling needs the through-thickness cell height in metres.';
        }
        cellHeight = measurement.cellHeight.value;
    }
    const realizedCells = measurement.cells?.[1] ?? definition.case.cells[1];
    if (measurement.sampling === 'sample-position' && (!Number.isInteger(realizedCells) || realizedCells < 1)) {
        return 'Containing-cell sampling needs a positive through-thickness cell count.';
    }
    const ordered = profile.positions
        .map((position, index) => ({ position, value: profile.values[index] }))
        .sort((left, right) => left.position - right.position);
    for (const { position, value } of ordered) {
        let reference: number;
        if (measurement.sampling === 'cell-average' && cellHeight !== undefined) {
            reference = channelCellAverage(
                gradient,
                measurement.viscosity.value,
                height,
                Math.max(0, position - cellHeight / 2),
                Math.min(height, position + cellHeight / 2)
            );
        } else {
            const cell = channelContainingCell(height, realizedCells, position);
            reference = channelCellAverage(gradient, measurement.viscosity.value, height, cell.from, cell.to);
        }
        if (!finite(reference)) {
            return 'The analytic reference is not finite at one sampled position.';
        }
        rows.push(
            makeRow(
                'axialVelocity',
                'Axial velocity at ' + fmt(position) + ' m from the wall',
                'm/s',
                reference,
                value,
                definition.evaluation.tolerance.axialVelocity,
                { value: position, unit: 'm' }
            )
        );
    }
    return undefined;
}

/** Deterministic machine-readable evidence for one evaluation. */
export function benchmarkEvidenceJson(evaluation: OpenFOAMBenchmarkEvaluation): string {
    return stableStringify(evaluation) + '\n';
}

/** Short verdict label for the benchmark card. */
export function benchmarkVerdictLabel(verdict: OpenFOAMBenchmarkVerdict): string {
    switch (verdict) {
        case 'passed':
            return 'Passed';
        case 'failed':
            return 'Failed';
        case 'unavailable':
            return 'Unavailable';
    }
}

/** Tone class used by benchmark badges. */
export function benchmarkVerdictTone(verdict: OpenFOAMBenchmarkVerdict): 'ok' | 'error' | 'muted' {
    return verdict === 'passed' ? 'ok' : verdict === 'failed' ? 'error' : 'muted';
}

/** Display a benchmark number without changing its stored evidence. */
export function formatBenchmarkNumber(value: number | undefined): string {
    return value === undefined ? '—' : fmt(value);
}

/** Sampling label used by the benchmark card. */
export function benchmarkSamplingLabel(sampling: OpenFOAMBenchmarkSampling): string {
    return sampling === 'cell-average' ? 'Cell average' : 'Containing-cell station';
}

/**
 * Convert one evaluation into the report payload's benchmark evidence.
 *
 * The report keeps the same reference method, rows, verdict, and provenance;
 * it does not re-evaluate or round the measured values.
 */
export function benchmarkReportEvidence(evaluation: OpenFOAMBenchmarkEvaluation): OpenFOAMReportBenchmark {
    const provenance = [
        evaluation.provenance.kind,
        evaluation.provenance.projectName,
        evaluation.provenance.runId,
        evaluation.provenance.method
    ].filter((part): part is string => typeof part === 'string' && part.length > 0);
    return {
        definitionId: evaluation.benchmarkId,
        title: evaluation.benchmarkTitle,
        evidenceClass: evaluation.evidenceClass,
        evidenceLabel: evaluation.evidenceLabel,
        verdict: evaluation.verdict,
        referenceMethod: evaluation.reference.method,
        referenceProvenance: evaluation.reference.provenance,
        assumptions: evaluation.reference.assumptions,
        limitations: evaluation.reference.limitations,
        ...(evaluation.write === undefined ? {} : { write: evaluation.write }),
        window: evaluation.window,
        sampling: evaluation.sampling,
        rows: evaluation.rows.map((row) => ({
            quantity: row.quantity,
            label: row.label,
            unit: row.unit,
            ...(row.position === undefined ? {} : { position: row.position }),
            reference: row.reference,
            measured: row.measured,
            absoluteError: row.absoluteError,
            ...(row.relativeError === undefined ? {} : { relativeError: row.relativeError }),
            verdict: row.verdict
        })),
        provenance: provenance.join(' · ')
    };
}
