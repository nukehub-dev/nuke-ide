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
 * Independent transient conduction reference for a constant-property slab.
 *
 * A one-dimensional solid slab of length `L` has adiabatic transverse faces and
 * both ends held at `T0`. The initial profile is `T0 + A0 sin(pi x/L)`, which
 * is the first diffusion eigenmode, so the exact solution is
 *
 *     T(x,t) = T0 + A0 sin(pi x/L) exp(-lambda t)
 *     lambda = alpha (pi/L)^2,  alpha = k/(rho Cp)
 *     U_excess(t) = rho Cp A (2 L A0/pi) exp(-lambda t)
 *     Q_each_end_into_slab(t) = -k A A0 (pi/L) exp(-lambda t)
 *
 * The frozen case is `L = 0.02 m`, `A = 0.01 m²`, `T0 = 300 K`, `A0 = 40 K`,
 * `k = 2 W/(m·K)`, `rho = 1000 kg/m³`, and `Cp = 1000 J/(kg·K)`. The
 * evaluator compares measured cell-average profiles, signed end-rate
 * histories, and stored-energy inventories with these formulas. It is
 * independent evidence: a synthetic series can exercise the evaluator but can
 * never satisfy the real-solver qualification.
 *
 * @module openfoam-studio/common
 */

import type { OpenFOAMThermalBenchmarkCheck } from './openfoam-thermal-benchmark';
import type { OpenFOAMThermalEnergyBudget, OpenFOAMThermalPowerSample } from './openfoam-thermal-integration';
import { compositeTrapezoidJ } from './openfoam-thermal-integration';

/** Current transient-slab reference schema. */
export const OPENFOAM_TRANSIENT_SLAB_SCHEMA_VERSION = 1;

/** Frozen transient-slab reference id. */
export const OPENFOAM_TRANSIENT_SLAB_ID = 'transient-slab-sine';

/** Frozen slab geometry and material. */
export interface OpenFOAMTransientSlabDefinition {
    version: typeof OPENFOAM_TRANSIENT_SLAB_SCHEMA_VERSION;
    id: string;
    title: string;
    geometry: {
        length: number;
        crossSection: number;
        unit: { length: 'm'; crossSection: 'm2' };
    };
    material: {
        conductivity: number;
        density: number;
        heatCapacity: number;
        unit: { conductivity: 'W/m/K'; density: 'kg/m3'; heatCapacity: 'J/kg/K' };
    };
    initial: {
        baseTemperature: number;
        amplitude: number;
        profile: 'sine';
        unit: 'K';
    };
    evaluation: {
        /** Frozen qualification interval in seconds. */
        window: { fromS: number; toS: number; unit: 's' };
        /** Exact times at which written profiles and inventories are compared. */
        timesS: readonly number[];
        /** Frozen report cadence used for the analytic quadrature check. */
        cadenceS: number;
        tolerance: {
            profileTemperature: { absolute: number; unit: 'K' };
            endHeatRate: { absolute: number; relative: number; unit: 'W' };
            energy: { absolute: number; relative: number; unit: 'J' };
        };
    };
    reference: {
        method: string;
        equations: readonly { label: string; equation: string }[];
        provenance: string;
        assumptions: readonly string[];
        limitations: readonly string[];
    };
}

/** Frozen transient slab reference. */
export const OPENFOAM_TRANSIENT_SLAB: OpenFOAMTransientSlabDefinition = {
    version: OPENFOAM_TRANSIENT_SLAB_SCHEMA_VERSION,
    id: OPENFOAM_TRANSIENT_SLAB_ID,
    title: 'Transient one-dimensional slab',
    geometry: {
        length: 0.02,
        crossSection: 0.01,
        unit: { length: 'm', crossSection: 'm2' }
    },
    material: {
        conductivity: 2,
        density: 1000,
        heatCapacity: 1000,
        unit: { conductivity: 'W/m/K', density: 'kg/m3', heatCapacity: 'J/kg/K' }
    },
    initial: {
        baseTemperature: 300,
        amplitude: 40,
        profile: 'sine',
        unit: 'K'
    },
    evaluation: {
        window: { fromS: 10, toS: 40, unit: 's' },
        timesS: [10, 20, 40],
        cadenceS: 0.5,
        tolerance: {
            profileTemperature: { absolute: 0.05, unit: 'K' },
            endHeatRate: { absolute: 0.05, relative: 0.005, unit: 'W' },
            energy: { absolute: 5, relative: 0.005, unit: 'J' }
        }
    },
    reference: {
        method: 'Closed-form first-mode solution of one-dimensional transient conduction',
        equations: [
            { label: 'Diffusivity', equation: 'alpha = k / (rho Cp)' },
            { label: 'Decay rate', equation: 'lambda = alpha (pi/L)^2' },
            { label: 'Temperature', equation: 'T(x,t) = T0 + A0 sin(pi x/L) exp(-lambda t)' },
            { label: 'Excess energy', equation: 'U_excess(t) = rho Cp A (2 L A0/pi) exp(-lambda t)' },
            { label: 'End heat rate', equation: 'Q_each_end_into_slab(t) = -k A A0 (pi/L) exp(-lambda t)' }
        ],
        provenance:
            'Separation of variables for the diffusion equation with fixed ends and an initial sine mode. Frozen constants come from the reviewed slab fixture; no external dataset is used.',
        assumptions: [
            'The solid has constant isotropic conductivity, density, and heat capacity.',
            'The slab is one-dimensional: the transverse faces are adiabatic and edge effects are absent.',
            'Both ends are fixed at the base temperature T0 for all time.',
            'The initial excess temperature is exactly A0 sin(pi x/L) and has no other modes.',
            'The measured cell values are finite-volume cell averages at their written cell bounds.'
        ],
        limitations: [
            'The reference is independent evidence, not a solver regression: it never claims an arbitrary OpenFOAM case succeeded.',
            'A temperature-dependent material law, radiation, contact resistance, or a fluid region needs its own verification.',
            'The analytic quadrature target checks the trapezoidal rule only at the frozen cadence; a coarser cadence has its own truncation error.',
            'A synthetic history can exercise the evaluator but cannot satisfy the real-solver qualification gate.'
        ]
    }
};

/** Reference values and frozen analytic targets. */
export interface OpenFOAMTransientSlabReferenceValues {
    diffusivity: number;
    decayRate: number;
    initialExcessEnergyJ: number;
    /** U_excess(to) − U_excess(from) over the frozen window. */
    exactEnergyChangeJ: number;
    /** Composite-trapezoid sum of both analytic end rates over the frozen cadence. */
    trapezoidEndRateEnergyJ: number;
    /** Analytic rate into the slab at one end at the window start. */
    startEndRateW: number;
    /** Analytic rate into the slab at one end at the window end. */
    endEndRateW: number;
    unit: {
        diffusivity: 'm2/s';
        decayRate: '1/s';
        energy: 'J';
        heatRate: 'W';
        temperature: 'K';
    };
}

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function fmt(value: number | undefined): string {
    if (value === undefined || !Number.isFinite(value)) {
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

/** Thermal diffusivity from the frozen material. */
export function transientSlabDiffusivity(definition: OpenFOAMTransientSlabDefinition = OPENFOAM_TRANSIENT_SLAB): number {
    return definition.material.conductivity / (definition.material.density * definition.material.heatCapacity);
}

/** First-mode decay rate from the frozen geometry and material. */
export function transientSlabDecayRate(definition: OpenFOAMTransientSlabDefinition = OPENFOAM_TRANSIENT_SLAB): number {
    const length = definition.geometry.length;
    return transientSlabDiffusivity(definition) * Math.pow(Math.PI / length, 2);
}

/** Analytic temperature at position `x` and time `t`. */
export function transientSlabTemperature(
    x: number,
    timeS: number,
    definition: OpenFOAMTransientSlabDefinition = OPENFOAM_TRANSIENT_SLAB
): number {
    const length = definition.geometry.length;
    return (
        definition.initial.baseTemperature +
        definition.initial.amplitude * Math.sin((Math.PI * x) / length) * Math.exp(-transientSlabDecayRate(definition) * timeS)
    );
}

/** Analytic cell-average temperature over `[lower, upper]` at time `t`. */
export function transientSlabCellAverage(
    lower: number,
    upper: number,
    timeS: number,
    definition: OpenFOAMTransientSlabDefinition = OPENFOAM_TRANSIENT_SLAB
): number {
    const length = definition.geometry.length;
    const width = upper - lower;
    if (!(width > 0)) {
        return Number.NaN;
    }
    const integral = (length / Math.PI) * (Math.cos((Math.PI * lower) / length) - Math.cos((Math.PI * upper) / length));
    return (
        definition.initial.baseTemperature +
        definition.initial.amplitude * Math.exp(-transientSlabDecayRate(definition) * timeS) * (integral / width)
    );
}

/** Analytic excess energy above the base temperature, in joules. */
export function transientSlabExcessEnergyJ(timeS: number, definition: OpenFOAMTransientSlabDefinition = OPENFOAM_TRANSIENT_SLAB): number {
    const { length, crossSection } = definition.geometry;
    const { density, heatCapacity } = definition.material;
    return (
        density *
        heatCapacity *
        crossSection *
        ((2 * length * definition.initial.amplitude) / Math.PI) *
        Math.exp(-transientSlabDecayRate(definition) * timeS)
    );
}

/** Analytic heat rate into the slab at one fixed end, in watts. */
export function transientSlabEndHeatRateW(timeS: number, definition: OpenFOAMTransientSlabDefinition = OPENFOAM_TRANSIENT_SLAB): number {
    const { length, crossSection } = definition.geometry;
    return (
        -definition.material.conductivity *
        crossSection *
        definition.initial.amplitude *
        (Math.PI / length) *
        Math.exp(-transientSlabDecayRate(definition) * timeS)
    );
}

/** Analytic quadrature samples for one end at an inclusive constant cadence. */
export function transientSlabEndRateSamples(
    fromS: number,
    toS: number,
    cadenceS: number,
    definition: OpenFOAMTransientSlabDefinition = OPENFOAM_TRANSIENT_SLAB
): OpenFOAMThermalPowerSample[] {
    if (!(cadenceS > 0) || !(toS > fromS)) {
        return [];
    }
    const samples: OpenFOAMThermalPowerSample[] = [];
    const steps = Math.ceil((toS - fromS) / cadenceS);
    for (let index = 0; index <= steps; index += 1) {
        const timeS = index === steps ? toS : fromS + index * cadenceS;
        samples.push({ timeS, valueW: transientSlabEndHeatRateW(timeS, definition) });
    }
    return samples;
}

/** Frozen reference values for the definition's evaluation window. */
export function transientSlabReferenceValues(
    definition: OpenFOAMTransientSlabDefinition = OPENFOAM_TRANSIENT_SLAB
): OpenFOAMTransientSlabReferenceValues {
    const { fromS, toS } = definition.evaluation.window;
    const endSamples = transientSlabEndRateSamples(fromS, toS, definition.evaluation.cadenceS, definition);
    const each = compositeTrapezoidJ(endSamples) ?? Number.NaN;
    return {
        diffusivity: transientSlabDiffusivity(definition),
        decayRate: transientSlabDecayRate(definition),
        initialExcessEnergyJ: transientSlabExcessEnergyJ(0, definition),
        exactEnergyChangeJ: transientSlabExcessEnergyJ(toS, definition) - transientSlabExcessEnergyJ(fromS, definition),
        trapezoidEndRateEnergyJ: 2 * each,
        startEndRateW: transientSlabEndHeatRateW(fromS, definition),
        endEndRateW: transientSlabEndHeatRateW(toS, definition),
        unit: {
            diffusivity: 'm2/s',
            decayRate: '1/s',
            energy: 'J',
            heatRate: 'W',
            temperature: 'K'
        }
    };
}

/** One written cell-centre profile offered to the reference. */
export interface OpenFOAMTransientSlabProfile {
    timeS: number;
    /** Cell-centre positions measured from the x = 0 end, in metres. */
    positions: readonly number[];
    temperaturesK: readonly number[];
    source?: string;
}

/** One signed end-rate history. `x0` is the first fixed end and `xL` the second. */
export interface OpenFOAMTransientSlabEndRateHistory {
    end: 'x0' | 'xL';
    samples: readonly OpenFOAMThermalPowerSample[];
    source: string;
}

/** One measured excess-energy inventory. */
export interface OpenFOAMTransientSlabEnergySample {
    timeS: number;
    excessEnergyJ: number;
    method: string;
    source: string;
}

/** Measurement compared with the independent transient reference. */
export interface OpenFOAMTransientSlabMeasurement {
    interval: { fromS: number; toS: number };
    profiles?: readonly OpenFOAMTransientSlabProfile[];
    endRates?: readonly OpenFOAMTransientSlabEndRateHistory[];
    energies?: readonly OpenFOAMTransientSlabEnergySample[];
    provenance: {
        kind: 'saved-attempt' | 'analytic-fixture' | 'external-reference';
        runId?: string;
        projectName?: string;
        method?: string;
    };
}

/** Quantity in one transient comparison row. */
export type OpenFOAMTransientSlabQuantity = 'profileTemperature' | 'endHeatRate' | 'boundaryEnergy' | 'storageEnergy';

/** One reference-versus-measured comparison row. */
export interface OpenFOAMTransientSlabRow {
    quantity: OpenFOAMTransientSlabQuantity;
    label: string;
    unit: string;
    reference: number;
    measured: number;
    absoluteError: number;
    relativeError?: number;
    tolerance: { absolute: number; relative: number };
    verdict: 'passed' | 'failed';
    source?: string;
}

/** Stable transient-slab evaluation. */
export interface OpenFOAMTransientSlabEvaluation {
    version: typeof OPENFOAM_TRANSIENT_SLAB_SCHEMA_VERSION;
    benchmarkId: string;
    benchmarkTitle: string;
    evidenceClass: 'analytic';
    evidenceLabel: string;
    verdict: 'passed' | 'failed' | 'unavailable';
    interval: { fromS: number; toS: number };
    reference: {
        method: string;
        equations: readonly { label: string; equation: string }[];
        provenance: string;
        assumptions: readonly string[];
        limitations: readonly string[];
        values?: OpenFOAMTransientSlabReferenceValues;
    };
    rows: OpenFOAMTransientSlabRow[];
    checks: OpenFOAMThermalBenchmarkCheck[];
    provenance: OpenFOAMTransientSlabMeasurement['provenance'];
}

function rowVerdict(row: Pick<OpenFOAMTransientSlabRow, 'absoluteError' | 'relativeError' | 'tolerance'>): 'passed' | 'failed' {
    const absolute = Math.abs(row.absoluteError) <= row.tolerance.absolute;
    const relative = row.relativeError !== undefined && Math.abs(row.relativeError) <= row.tolerance.relative;
    return absolute || relative ? 'passed' : 'failed';
}

function makeRow(
    quantity: OpenFOAMTransientSlabQuantity,
    label: string,
    unit: string,
    reference: number,
    measured: number,
    tolerance: { absolute: number; relative: number },
    source?: string
): OpenFOAMTransientSlabRow {
    const absoluteError = measured - reference;
    const relativeError = Math.abs(reference) > 0 ? Math.abs(absoluteError) / Math.abs(reference) : undefined;
    const row: OpenFOAMTransientSlabRow = {
        quantity,
        label,
        unit,
        reference,
        measured,
        absoluteError,
        ...(relativeError === undefined ? {} : { relativeError }),
        tolerance,
        verdict: 'failed',
        ...(source === undefined ? {} : { source })
    };
    row.verdict = rowVerdict(row);
    return row;
}

function check(
    checks: OpenFOAMThermalBenchmarkCheck[],
    id: string,
    label: string,
    state: OpenFOAMThermalBenchmarkCheck['state'],
    detail: string
): void {
    checks.push({ id, label, state, detail });
}

function orderedProfiles(
    definition: OpenFOAMTransientSlabDefinition,
    measurement: OpenFOAMTransientSlabMeasurement,
    rows: OpenFOAMTransientSlabRow[]
): string | undefined {
    const profileByTime = new Map<number, OpenFOAMTransientSlabProfile>();
    for (const profile of measurement.profiles ?? []) {
        if (profileByTime.has(profile.timeS)) {
            return 'The measurement has more than one profile at ' + fmt(profile.timeS) + ' s.';
        }
        profileByTime.set(profile.timeS, profile);
    }
    for (const timeS of definition.evaluation.timesS) {
        const profile = profileByTime.get(timeS);
        if (profile === undefined) {
            return 'The measurement has no written profile at ' + fmt(timeS) + ' s.';
        }
        const { positions, temperaturesK } = profile;
        if (
            !Array.isArray(positions) ||
            !Array.isArray(temperaturesK) ||
            positions.length === 0 ||
            positions.length !== temperaturesK.length
        ) {
            return 'The profile at ' + fmt(timeS) + ' s needs matching position and temperature arrays.';
        }
        if (positions.some((value) => !finite(value)) || temperaturesK.some((value) => !finite(value))) {
            return 'The profile at ' + fmt(timeS) + ' s contains a non-finite value.';
        }
        if (positions.some((value, index) => index > 0 && value <= positions[index - 1])) {
            return 'The profile at ' + fmt(timeS) + ' s must have strictly increasing cell-centre positions.';
        }
        if (positions[0] <= 0 || positions[positions.length - 1] >= definition.geometry.length) {
            return 'The profile at ' + fmt(timeS) + ' s has a station outside the slab.';
        }
        const lower: number[] = [];
        const upper: number[] = [];
        for (let index = 0; index < positions.length; index += 1) {
            lower.push(index === 0 ? 0 : (positions[index - 1] + positions[index]) / 2);
            upper.push(index === positions.length - 1 ? definition.geometry.length : (positions[index] + positions[index + 1]) / 2);
        }
        for (let index = 0; index < positions.length; index += 1) {
            const expected = transientSlabCellAverage(lower[index], upper[index], timeS, definition);
            rows.push(
                makeRow(
                    'profileTemperature',
                    'Cell-average temperature at t = ' + fmt(timeS) + ' s, x = ' + fmt(positions[index]) + ' m',
                    'K',
                    expected,
                    temperaturesK[index],
                    {
                        absolute: definition.evaluation.tolerance.profileTemperature.absolute,
                        relative: 0
                    },
                    profile.source
                )
            );
        }
    }
    return undefined;
}

function endRateRows(
    definition: OpenFOAMTransientSlabDefinition,
    measurement: OpenFOAMTransientSlabMeasurement,
    rows: OpenFOAMTransientSlabRow[]
): string | undefined {
    const byEnd = new Map<string, OpenFOAMTransientSlabEndRateHistory>();
    for (const history of measurement.endRates ?? []) {
        if (byEnd.has(history.end)) {
            return 'The measurement has more than one ' + history.end + ' end-rate history.';
        }
        byEnd.set(history.end, history);
    }
    if (!byEnd.has('x0') || !byEnd.has('xL')) {
        return 'Both signed end-rate histories are required.';
    }
    const integratedByEnd: number[] = [];
    for (const end of ['x0', 'xL'] as const) {
        const history = byEnd.get(end);
        if (history === undefined || history.samples.length < 2) {
            return 'The ' + end + ' end-rate history needs at least two samples.';
        }
        const byTime = new Map<number, number>();
        for (const sample of history.samples) {
            if (!finite(sample.timeS) || !finite(sample.valueW)) {
                return 'The ' + end + ' end-rate history contains a non-finite sample.';
            }
            if (byTime.has(sample.timeS) && byTime.get(sample.timeS) !== sample.valueW) {
                return 'The ' + end + ' end-rate history has conflicting values at ' + fmt(sample.timeS) + ' s.';
            }
            byTime.set(sample.timeS, sample.valueW);
        }
        const anchors = new Set<number>([
            definition.evaluation.window.fromS,
            definition.evaluation.window.toS,
            ...definition.evaluation.timesS
        ]);
        for (const timeS of anchors) {
            const measured = byTime.get(timeS);
            if (measured === undefined) {
                return 'The ' + end + ' end-rate history has no sample at ' + fmt(timeS) + ' s.';
            }
            const expected = transientSlabEndHeatRateW(timeS, definition);
            rows.push(
                makeRow(
                    'endHeatRate',
                    'End heat rate at ' + end + ', t = ' + fmt(timeS) + ' s',
                    'W',
                    expected,
                    measured,
                    {
                        absolute: definition.evaluation.tolerance.endHeatRate.absolute,
                        relative: definition.evaluation.tolerance.endHeatRate.relative
                    },
                    history.source
                )
            );
        }
        const integrated = compositeTrapezoidJ(history.samples);
        if (integrated === undefined) {
            return 'The ' + end + ' end-rate history cannot be integrated.';
        }
        integratedByEnd.push(integrated);
        const expected =
            (transientSlabExcessEnergyJ(definition.evaluation.window.toS, definition) -
                transientSlabExcessEnergyJ(definition.evaluation.window.fromS, definition)) /
            2;
        rows.push(
            makeRow(
                'boundaryEnergy',
                'Integrated ' + end + ' boundary energy',
                'J',
                expected,
                integrated,
                {
                    absolute: definition.evaluation.tolerance.energy.absolute,
                    relative: definition.evaluation.tolerance.energy.relative
                },
                history.source
            )
        );
    }
    const total = integratedByEnd.reduce((sum, value) => sum + value, 0);
    if (!Number.isFinite(total)) {
        return 'The combined end-rate histories cannot be integrated.';
    }
    rows.push(
        makeRow(
            'boundaryEnergy',
            'Integrated boundary energy at both ends',
            'J',
            transientSlabExcessEnergyJ(definition.evaluation.window.toS, definition) -
                transientSlabExcessEnergyJ(definition.evaluation.window.fromS, definition),
            total,
            {
                absolute: definition.evaluation.tolerance.energy.absolute,
                relative: definition.evaluation.tolerance.energy.relative
            }
        )
    );
    return undefined;
}

function energyRows(
    definition: OpenFOAMTransientSlabDefinition,
    measurement: OpenFOAMTransientSlabMeasurement,
    rows: OpenFOAMTransientSlabRow[]
): string | undefined {
    const byTime = new Map<number, OpenFOAMTransientSlabEnergySample>();
    for (const sample of measurement.energies ?? []) {
        if (byTime.has(sample.timeS)) {
            return 'The measurement has more than one excess-energy inventory at ' + fmt(sample.timeS) + ' s.';
        }
        byTime.set(sample.timeS, sample);
    }
    for (const timeS of definition.evaluation.timesS) {
        const sample = byTime.get(timeS);
        if (sample === undefined) {
            return 'The measurement has no excess-energy inventory at ' + fmt(timeS) + ' s.';
        }
        if (!finite(sample.excessEnergyJ)) {
            return 'The excess-energy inventory at ' + fmt(timeS) + ' s is not finite.';
        }
        rows.push(
            makeRow(
                'storageEnergy',
                'Excess stored energy at t = ' + fmt(timeS) + ' s',
                'J',
                transientSlabExcessEnergyJ(timeS, definition),
                sample.excessEnergyJ,
                {
                    absolute: definition.evaluation.tolerance.energy.absolute,
                    relative: definition.evaluation.tolerance.energy.relative
                },
                sample.source
            )
        );
    }
    const from = byTime.get(definition.evaluation.window.fromS);
    const to = byTime.get(definition.evaluation.window.toS);
    if (from === undefined || to === undefined) {
        return 'The stored-energy change needs inventories at both window endpoints.';
    }
    rows.push(
        makeRow(
            'storageEnergy',
            'Stored-energy change over the window',
            'J',
            transientSlabExcessEnergyJ(definition.evaluation.window.toS, definition) -
                transientSlabExcessEnergyJ(definition.evaluation.window.fromS, definition),
            to.excessEnergyJ - from.excessEnergyJ,
            {
                absolute: definition.evaluation.tolerance.energy.absolute,
                relative: definition.evaluation.tolerance.energy.relative
            }
        )
    );
    return undefined;
}

/**
 * Evaluate one transient-slab measurement against the independent reference.
 *
 * A missing profile, end history, inventory, or an incomplete integrated
 * budget makes the result unavailable. Present rows outside tolerance make it
 * failed. Only complete evidence inside every bound yields passed.
 */
export function evaluateTransientSlab(
    measurement: OpenFOAMTransientSlabMeasurement,
    budget?: OpenFOAMThermalEnergyBudget,
    definition: OpenFOAMTransientSlabDefinition = OPENFOAM_TRANSIENT_SLAB
): OpenFOAMTransientSlabEvaluation {
    const checks: OpenFOAMThermalBenchmarkCheck[] = [];
    const rows: OpenFOAMTransientSlabRow[] = [];
    const values = transientSlabReferenceValues(definition);
    const empty: OpenFOAMTransientSlabEvaluation = {
        version: OPENFOAM_TRANSIENT_SLAB_SCHEMA_VERSION,
        benchmarkId: definition.id,
        benchmarkTitle: definition.title,
        evidenceClass: 'analytic',
        evidenceLabel: 'Analytic solution',
        verdict: 'unavailable',
        interval: { fromS: measurement?.interval?.fromS ?? 0, toS: measurement?.interval?.toS ?? 0 },
        reference: {
            method: definition.reference.method,
            equations: definition.reference.equations,
            provenance: definition.reference.provenance,
            assumptions: definition.reference.assumptions,
            limitations: definition.reference.limitations,
            values
        },
        rows,
        checks,
        provenance: measurement?.provenance ?? { kind: 'analytic-fixture' }
    };
    const unavailable = (): OpenFOAMTransientSlabEvaluation => {
        empty.verdict = 'unavailable';
        return empty;
    };
    if (
        !(definition.geometry.length > 0) ||
        !(definition.geometry.crossSection > 0) ||
        !(definition.material.conductivity > 0) ||
        !(definition.material.density > 0) ||
        !(definition.material.heatCapacity > 0) ||
        definition.initial.amplitude < 0
    ) {
        check(checks, 'definition', 'Transient slab reference', 'unavailable', 'The frozen slab constants are invalid.');
        return unavailable();
    }
    check(
        checks,
        'definition',
        'Transient slab reference',
        'passed',
        'First-mode analytic solution; lambda = ' + fmt(values.decayRate) + ' s⁻¹.'
    );
    if (!measurement || !measurement.interval) {
        check(checks, 'measurement', 'Measurement', 'unavailable', 'The measurement does not carry an interval.');
        return unavailable();
    }
    const { fromS, toS } = measurement.interval;
    if (!finite(fromS) || !finite(toS) || !(toS > fromS)) {
        check(checks, 'interval', 'Evaluation interval', 'unavailable', 'The interval needs a positive finite duration in seconds.');
        return unavailable();
    }
    const window = definition.evaluation.window;
    if (Math.abs(fromS - window.fromS) > 1e-9 || Math.abs(toS - window.toS) > 1e-9) {
        check(
            checks,
            'interval',
            'Evaluation interval',
            'unavailable',
            'The frozen reference evaluates ' + fmt(window.fromS) + '–' + fmt(window.toS) + ' s, not ' + fmt(fromS) + '–' + fmt(toS) + ' s.'
        );
        return unavailable();
    }
    check(checks, 'interval', 'Evaluation interval', 'passed', 'Evaluated ' + fmt(fromS) + '–' + fmt(toS) + ' s.');

    const profileProblem = orderedProfiles(definition, measurement, rows);
    if (profileProblem !== undefined) {
        check(checks, 'profile', 'Cell-average temperatures', 'unavailable', profileProblem);
    } else {
        check(checks, 'profile', 'Cell-average temperatures', 'passed', 'Compared every cell average at the frozen evaluation times.');
    }
    const endProblem = endRateRows(definition, measurement, rows);
    if (endProblem !== undefined) {
        check(checks, 'end-rates', 'Signed end heat rates', 'unavailable', endProblem);
    } else {
        check(checks, 'end-rates', 'Signed end heat rates', 'passed', 'Compared both end histories and their integrated energy.');
    }
    const energyProblem = energyRows(definition, measurement, rows);
    if (energyProblem !== undefined) {
        check(checks, 'storage', 'Stored energy', 'unavailable', energyProblem);
    } else {
        check(checks, 'storage', 'Stored energy', 'passed', 'Compared excess stored energy at the frozen evaluation times.');
    }

    if (budget === undefined) {
        check(
            checks,
            'integrated-budget',
            'Integrated energy budget',
            'unavailable',
            'The measurement does not carry an integrated energy budget.'
        );
    } else if (Math.abs(budget.interval.fromS - fromS) > 1e-9 || Math.abs(budget.interval.toS - toS) > 1e-9) {
        check(
            checks,
            'integrated-budget',
            'Integrated energy budget',
            'unavailable',
            'The integrated budget interval does not match the evaluated measurement interval.'
        );
    } else if (budget.coverage.state !== 'complete') {
        check(
            checks,
            'integrated-budget',
            'Integrated energy budget',
            'unavailable',
            'The integrated budget coverage is incomplete; ' + budget.coverage.gaps.map((gap) => gap.detail).join(' ')
        );
    } else if (budget.totals.residualJ.verdict !== 'passed') {
        check(
            checks,
            'integrated-budget',
            'Integrated energy budget',
            'failed',
            'The integrated residual is ' + fmt(budget.totals.residualJ.valueJ) + ' J, outside its tolerance.'
        );
    } else {
        check(
            checks,
            'integrated-budget',
            'Integrated energy budget',
            'passed',
            'Complete coverage; residual ' +
                fmt(budget.totals.residualJ.valueJ) +
                ' J inside ' +
                fmt(budget.totals.residualJ.toleranceJ) +
                ' J.'
        );
    }

    const anyUnavailable = checks.some((entry) => entry.state === 'unavailable');
    const anyFailed = rows.some((row) => row.verdict === 'failed') || checks.some((entry) => entry.state === 'failed');
    empty.verdict = anyUnavailable ? 'unavailable' : anyFailed ? 'failed' : 'passed';
    return empty;
}
