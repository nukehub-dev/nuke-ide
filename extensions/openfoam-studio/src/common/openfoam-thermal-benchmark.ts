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
 * Independent steady two-layer conduction benchmark.
 *
 * The definition freezes thicknesses, conductivities, outer temperatures,
 * reference area, sign convention, units, sampling semantics, evaluation
 * window, and tolerances. The evaluator compares written cell-centre
 * temperatures at their actual positions with the analytic profile and adds
 * interface temperature, signed heat flux, and heat rate rows. It never starts
 * a solver and never turns incomplete evidence into a pass.
 *
 * @module openfoam-studio/common
 */

import type { OpenFOAMReportThermalBenchmark } from './openfoam-benchmark';
import { stableStringify } from './openfoam-benchmark';

/** Current thermal benchmark definition schema. */
export const OPENFOAM_THERMAL_BENCHMARK_SCHEMA_VERSION = 1;

/** Frozen base fixture id. */
export const OPENFOAM_THERMAL_BENCHMARK_ID = 'two-layer-steady-conduction';

/** Frozen near-zero driving-difference fixture id. */
export const OPENFOAM_THERMAL_NEAR_ZERO_BENCHMARK_ID = 'two-layer-steady-conduction-near-zero';

/** Quantity the thermal benchmark can evaluate. */
export type OpenFOAMThermalBenchmarkQuantity = 'profileTemperature' | 'interfaceTemperature' | 'heatFlux' | 'heatRate';

/** Human labels for the thermal quantities. */
export const OPENFOAM_THERMAL_BENCHMARK_QUANTITY_LABELS: Readonly<Record<OpenFOAMThermalBenchmarkQuantity, string>> = {
    profileTemperature: 'Cell-centre temperature',
    interfaceTemperature: 'Interface temperature',
    heatFlux: 'Heat flux density',
    heatRate: 'Heat rate'
};

/** Absolute and relative acceptance bounds. A row passes when either holds. */
export interface OpenFOAMThermalBenchmarkTolerance {
    /** Absolute bound in the quantity's canonical unit. */
    absolute: number;
    /** Relative bound as a fraction of the reference magnitude. */
    relative: number;
}

/** One planar layer in the frozen reference. */
export interface OpenFOAMThermalLayerDefinition {
    id: string;
    /** Layer thickness in metres. */
    thickness: number;
    /** Through-thickness finite-volume cell count. */
    cells: number;
    /** Constant isotropic conductivity in W/(m·K). */
    conductivity: number;
    unit: { thickness: 'm'; conductivity: 'W/m/K' };
}

/** Frozen geometry of the two-layer stack. */
export interface OpenFOAMThermalBenchmarkGeometry {
    /** Reference cross-sectional area in m². */
    area: number;
    unit: 'm2';
    /** Layers ordered from the hot outer face to the cold outer face. */
    layers: readonly OpenFOAMThermalLayerDefinition[];
}

/** Frozen prescribed outer temperatures. */
export interface OpenFOAMThermalBenchmarkTemperatures {
    hot: { value: number; unit: 'K'; patch: string };
    cold: { value: number; unit: 'K'; patch: string };
    /** Hot minus cold; the quantity that drives the reference. */
    drivingDifference: { value: number; unit: 'K' };
}

/** Patch roles in the dedicated case. */
export interface OpenFOAMThermalBenchmarkPatches {
    hot: string;
    cold: string;
    sides: string;
    /** Interface pairs; both sides are expected to agree. */
    interfaces: readonly { region: string; patch: string; pairId: string; pairedWith: string }[];
}

/** Exact case shape the thermal reference supports. */
export interface OpenFOAMThermalBenchmarkCase {
    solver: 'chtMultiRegionFoam';
    mesh: 'block';
    geometry: OpenFOAMThermalBenchmarkGeometry;
    temperatures: OpenFOAMThermalBenchmarkTemperatures;
    patches: OpenFOAMThermalBenchmarkPatches;
    /** The reference assumes no volumetric source and no advection. */
    assumptions: { advection: 'negligible'; volumetricSource: 'none' };
}

/** Reference method and its stated scope. */
export interface OpenFOAMThermalBenchmarkReference {
    method: string;
    /** Closed-form equations with their symbols. */
    equations: readonly { label: string; equation: string }[];
    provenance: string;
    assumptions: readonly string[];
    limitations: readonly string[];
}

/** Definition of the thermal benchmark. */
export interface OpenFOAMThermalBenchmarkDefinition {
    version: typeof OPENFOAM_THERMAL_BENCHMARK_SCHEMA_VERSION;
    id: string;
    title: string;
    evidenceClass: 'analytic';
    case: OpenFOAMThermalBenchmarkCase;
    reference: OpenFOAMThermalBenchmarkReference;
    evaluation: {
        /** Exact write the definition was reviewed against, when pinned. */
        expectedWriteId?: string;
        /** Accepted steady window in seconds, inclusive. */
        window: { from: number; to: number; unit: 's' };
        /** Position and value semantics required by measured profiles. */
        sampling: 'cell-centre';
        /** Quantities the overall verdict requires. */
        required: readonly OpenFOAMThermalBenchmarkQuantity[];
        tolerance: Readonly<Record<OpenFOAMThermalBenchmarkQuantity, OpenFOAMThermalBenchmarkTolerance>>;
    };
}

const REFERENCE_EQUATIONS = [
    { label: 'Layer resistance', equation: 'R_A = L_A / k_A,  R_B = L_B / k_B' },
    { label: 'Heat flux density', equation: "q'' = (T_hot − T_cold) / (R_A + R_B)" },
    { label: 'Interface temperature', equation: "T_interface = T_hot − q'' · R_A" },
    { label: 'Heat rate', equation: "Q = q'' · reference_area" }
] as const;

const REFERENCE_ASSUMPTIONS = [
    'Steady one-dimensional conduction through two planar layers.',
    'Each layer has a constant isotropic conductivity and a prescribed uniform outer temperature.',
    'The sides are adiabatic; the interface has continuous temperature and normal heat flux.',
    "The reference area is the cross-section normal to the stack; q'' is positive from hot to cold.",
    'The evaluated fields are cell-centre temperatures at their actual written positions, not reconstructed face values.',
    'The case has no volumetric heat source and negligible advection; only conduction participates in the balance.',
    'The interface temperature is read from the paired interface patches and the two sides must agree within tolerance.'
] as const;

const REFERENCE_LIMITATIONS = [
    'The fixture is a serial OpenFOAM v2606 chtMultiRegionFoam case with two solid regions; it does not validate a fluid layer, turbulence, radiation, contact resistance, or temperature-dependent properties.',
    'A transient start-up must reach the reviewed steady window; an earlier write is not compared.',
    'The frozen geometry and conductivities must match the saved case; a different fixture is unavailable rather than silently rescaled.',
    'A coarse or nonuniform through-thickness mesh changes the cell-centre positions and the interface discretisation even when the governing conduction is correct.',
    'This is independent thermal evidence, not a solver regression result: it never claims an arbitrary OpenFOAM case succeeded.'
] as const;

function layer(id: string, thickness: number, cells: number, conductivity: number): OpenFOAMThermalLayerDefinition {
    return { id, thickness, cells, conductivity, unit: { thickness: 'm', conductivity: 'W/m/K' } };
}

function definition(
    id: string,
    title: string,
    hot: number,
    cold: number,
    tolerance: OpenFOAMThermalBenchmarkDefinition['evaluation']['tolerance']
): OpenFOAMThermalBenchmarkDefinition {
    return {
        version: OPENFOAM_THERMAL_BENCHMARK_SCHEMA_VERSION,
        id,
        title,
        evidenceClass: 'analytic',
        case: {
            solver: 'chtMultiRegionFoam',
            mesh: 'block',
            geometry: {
                area: 0.01,
                unit: 'm2',
                layers: [layer('layerA', 0.01, 4, 2), layer('layerB', 0.02, 8, 0.5)]
            },
            temperatures: {
                hot: { value: hot, unit: 'K', patch: 'hot' },
                cold: { value: cold, unit: 'K', patch: 'cold' },
                drivingDifference: { value: hot - cold, unit: 'K' }
            },
            patches: {
                hot: 'hot',
                cold: 'cold',
                sides: 'sides',
                interfaces: [
                    { region: 'layerA', patch: 'layerA_to_layerB', pairId: 'layerA-layerB', pairedWith: 'layerB_to_layerA' },
                    { region: 'layerB', patch: 'layerB_to_layerA', pairId: 'layerA-layerB', pairedWith: 'layerA_to_layerB' }
                ]
            },
            assumptions: { advection: 'negligible', volumetricSource: 'none' }
        },
        reference: {
            method: 'Closed-form steady one-dimensional two-layer conduction',
            equations: REFERENCE_EQUATIONS,
            provenance:
                'Derived from Fourier conduction with series thermal resistances. The committed geometry, conductivities, temperatures, and area are the reference definition; no external dataset is used.',
            assumptions: REFERENCE_ASSUMPTIONS,
            limitations: REFERENCE_LIMITATIONS
        },
        evaluation: {
            window: { from: 400, to: 800, unit: 's' },
            sampling: 'cell-centre',
            required: ['profileTemperature', 'interfaceTemperature', 'heatFlux', 'heatRate'],
            tolerance
        }
    };
}

/**
 * Committed two-layer conduction benchmark.
 *
 * Layer A is 10 mm of k = 2 W/(m·K); layer B is 20 mm of k = 0.5 W/(m·K).
 * The hot face is 400 K, the cold face 300 K, and the reference area is
 * 0.01 m². The analytic targets are q'' = 2222.222 W/m², T_interface =
 * 388.889 K, and Q = 22.222 W. The steady window and write were reviewed
 * against a real OpenFOAM v2606 run.
 */
export const OPENFOAM_THERMAL_BENCHMARK: OpenFOAMThermalBenchmarkDefinition = definition(
    OPENFOAM_THERMAL_BENCHMARK_ID,
    'Steady two-layer conduction',
    400,
    300,
    {
        profileTemperature: { absolute: 0.05, relative: 0.001 },
        interfaceTemperature: { absolute: 0.05, relative: 0.001 },
        heatFlux: { absolute: 0.05, relative: 0.005 },
        heatRate: { absolute: 0.001, relative: 0.005 }
    }
);

/**
 * Near-zero driving-difference companion fixture.
 *
 * The outer temperatures differ by 1e-6 K, so the reference flux, interface
 * shift, and heat rate are tiny. This catches a relative-error division or a
 * hard-coded non-zero assumption that the base fixture would not expose.
 */
export const OPENFOAM_THERMAL_NEAR_ZERO_BENCHMARK: OpenFOAMThermalBenchmarkDefinition = definition(
    OPENFOAM_THERMAL_NEAR_ZERO_BENCHMARK_ID,
    'Near-zero two-layer conduction',
    300.000001,
    300,
    {
        profileTemperature: { absolute: 1e-9, relative: 1e-9 },
        interfaceTemperature: { absolute: 1e-9, relative: 1e-9 },
        heatFlux: { absolute: 1e-9, relative: 0.005 },
        heatRate: { absolute: 1e-12, relative: 0.005 }
    }
);

/** Return a mutable copy of the committed thermal benchmark. */
export function createTwoLayerThermalBenchmarkDefinition(): OpenFOAMThermalBenchmarkDefinition {
    return JSON.parse(JSON.stringify(OPENFOAM_THERMAL_BENCHMARK)) as OpenFOAMThermalBenchmarkDefinition;
}

/** Exact write carried by a thermal measurement. */
export interface OpenFOAMThermalBenchmarkWrite {
    id: string;
    value: number;
    unit: 's';
}

/** One measured layer geometry. Extra density/capacity fields are retained as evidence. */
export interface OpenFOAMThermalBenchmarkLayerMeasurement {
    id: string;
    thickness: number;
    cells: number;
    conductivity: number;
    density?: number;
    heatCapacity?: number;
}

/** Measured geometry of the saved case. */
export interface OpenFOAMThermalBenchmarkGeometryMeasurement {
    referenceArea: number;
    unit: 'm2';
    layers: readonly OpenFOAMThermalBenchmarkLayerMeasurement[];
}

/** Prescribed boundary temperatures observed on the saved case. */
export interface OpenFOAMThermalBenchmarkTemperatureMeasurement {
    hot: { value: number; unit: 'K' };
    cold: { value: number; unit: 'K' };
}

/** One written cell-centre temperature profile, ordered from the hot face. */
export interface OpenFOAMThermalBenchmarkProfile {
    region: string;
    /** Cell-centre positions in metres measured from the hot outer face. */
    positions: number[];
    /** Temperature in kelvin at each position. */
    values: number[];
    unit: 'K';
    positionUnit: 'm';
    field: 'T';
    sampling: 'cell-centre';
    source?: string;
}

/** One side of a paired interface temperature read. */
export interface OpenFOAMThermalBenchmarkInterfaceSide {
    region: string;
    patch: string;
    value: number;
    unit: 'K';
}

/** Paired or qualified-interpolation interface temperature. */
export interface OpenFOAMThermalBenchmarkInterfaceMeasurement {
    /** Supplied value; the evaluator also accepts the mean of paired sides. */
    value?: number;
    unit: 'K';
    method: 'paired-patch-values' | 'interpolated';
    sides?: readonly OpenFOAMThermalBenchmarkInterfaceSide[];
    source?: string;
}

/** Signed heat flux density, positive from hot to cold. */
export interface OpenFOAMThermalBenchmarkFluxMeasurement {
    value: number;
    unit: 'W/m2';
    signConvention: 'hot-to-cold';
    method: string;
    source: string;
}

/** Total heat rate through the reference area, positive from hot to cold. */
export interface OpenFOAMThermalBenchmarkRateMeasurement {
    value: number;
    unit: 'W';
    method: string;
    source: string;
    referenceArea?: number;
}

/** One saved measurement offered to the thermal benchmark. */
export interface OpenFOAMThermalBenchmarkMeasurement {
    write: OpenFOAMThermalBenchmarkWrite;
    geometry: OpenFOAMThermalBenchmarkGeometryMeasurement;
    temperatures: OpenFOAMThermalBenchmarkTemperatureMeasurement;
    profiles: readonly OpenFOAMThermalBenchmarkProfile[];
    interfaceTemperature?: OpenFOAMThermalBenchmarkInterfaceMeasurement;
    heatFlux?: OpenFOAMThermalBenchmarkFluxMeasurement;
    heatRate?: OpenFOAMThermalBenchmarkRateMeasurement;
    provenance: {
        kind: 'saved-attempt' | 'analytic-fixture' | 'external-reference';
        runId?: string;
        projectName?: string;
        fields?: readonly string[];
        method?: string;
    };
}

/** Outcome of one thermal check. */
export type OpenFOAMThermalBenchmarkCheckState = 'passed' | 'failed' | 'unavailable';

/** Overall thermal benchmark verdict. */
export type OpenFOAMThermalBenchmarkVerdict = OpenFOAMThermalBenchmarkCheckState;

/** One reference-versus-measured comparison row. */
export interface OpenFOAMThermalBenchmarkRow {
    quantity: OpenFOAMThermalBenchmarkQuantity;
    label: string;
    region?: string;
    position?: { value: number; unit: 'm' };
    unit: string;
    reference: number;
    measured: number;
    absoluteError: number;
    /** Relative to the reference magnitude; undefined at an exact zero reference. */
    relativeError?: number;
    tolerance: OpenFOAMThermalBenchmarkTolerance;
    verdict: 'passed' | 'failed';
    /** Exact source label from the measurement, when supplied. */
    source?: string;
}

/** One precondition or quantity check. */
export interface OpenFOAMThermalBenchmarkCheck {
    /** Stable id such as `geometry`, `profile:layerA`, or `heat-flux`. */
    id: string;
    label: string;
    state: OpenFOAMThermalBenchmarkCheckState;
    detail: string;
}

/** Analytic targets computed from the frozen definition. */
export interface OpenFOAMThermalReferenceValues {
    /** Layer resistance keyed by layer id, in K·m²/W. */
    layerResistance: Record<string, number>;
    totalResistance: number;
    fluxDensity: number;
    interfaceTemperature: number;
    heatRate: number;
    drivingDifference: number;
    unit: {
        resistance: 'K m2/W';
        fluxDensity: 'W/m2';
        heatRate: 'W';
        temperature: 'K';
    };
}

/** Stable evidence produced by one thermal benchmark evaluation. */
export interface OpenFOAMThermalBenchmarkEvaluation {
    version: typeof OPENFOAM_THERMAL_BENCHMARK_SCHEMA_VERSION;
    benchmarkId: string;
    benchmarkTitle: string;
    evidenceClass: 'analytic';
    evidenceLabel: string;
    verdict: OpenFOAMThermalBenchmarkVerdict;
    write?: OpenFOAMThermalBenchmarkWrite;
    window: OpenFOAMThermalBenchmarkDefinition['evaluation']['window'];
    sampling: 'cell-centre';
    reference: {
        method: string;
        equations: readonly { label: string; equation: string }[];
        provenance: string;
        assumptions: readonly string[];
        limitations: readonly string[];
        values?: OpenFOAMThermalReferenceValues;
    };
    rows: OpenFOAMThermalBenchmarkRow[];
    checks: OpenFOAMThermalBenchmarkCheck[];
    provenance: OpenFOAMThermalBenchmarkMeasurement['provenance'];
}

const relativeTolerance = 1e-9;
const geometryTolerance = 1e-6;
const positionTolerance = 1e-6;

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function close(left: number, right: number, tolerance = relativeTolerance): boolean {
    return Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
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

/** Analytic temperature at a position measured from the hot outer face. */
export function thermalTemperatureAt(
    definitionLike: Pick<OpenFOAMThermalBenchmarkDefinition, 'case'>,
    fluxDensity: number,
    position: number
): number {
    let offset = 0;
    let resistance = 0;
    const layers = definitionLike.case.geometry.layers;
    for (const [index, layer] of layers.entries()) {
        if (position <= offset + layer.thickness || index === layers.length - 1) {
            return (
                definitionLike.case.temperatures.hot.value -
                fluxDensity * resistance -
                (fluxDensity * Math.max(0, position - offset)) / layer.conductivity
            );
        }
        offset += layer.thickness;
        resistance += layer.thickness / layer.conductivity;
    }
    return Number.NaN;
}

/** Analytic targets for a valid definition, or undefined for invalid constants. */
export function thermalReferenceValues(
    definitionLike: Pick<OpenFOAMThermalBenchmarkDefinition, 'case'>
): OpenFOAMThermalReferenceValues | undefined {
    const { layers } = definitionLike.case.geometry;
    const area = definitionLike.case.geometry.area;
    const hot = definitionLike.case.temperatures.hot.value;
    const cold = definitionLike.case.temperatures.cold.value;
    if (
        !finite(area) ||
        area <= 0 ||
        !finite(hot) ||
        !finite(cold) ||
        !(hot > cold) ||
        layers.length < 2 ||
        layers.some((layer) => !finite(layer.thickness) || layer.thickness <= 0 || !finite(layer.conductivity) || layer.conductivity <= 0)
    ) {
        return undefined;
    }
    const layerResistance: Record<string, number> = {};
    let totalResistance = 0;
    for (const layer of layers) {
        const resistance = layer.thickness / layer.conductivity;
        layerResistance[layer.id] = resistance;
        totalResistance += resistance;
    }
    const fluxDensity = (hot - cold) / totalResistance;
    const interfaceTemperature = hot - fluxDensity * (layerResistance[layers[0].id] ?? 0);
    return {
        layerResistance,
        totalResistance,
        fluxDensity,
        interfaceTemperature,
        heatRate: fluxDensity * area,
        drivingDifference: hot - cold,
        unit: { resistance: 'K m2/W', fluxDensity: 'W/m2', heatRate: 'W', temperature: 'K' }
    };
}

function rowVerdict(row: Pick<OpenFOAMThermalBenchmarkRow, 'absoluteError' | 'relativeError' | 'tolerance'>): 'passed' | 'failed' {
    const absolute = Math.abs(row.absoluteError) <= row.tolerance.absolute;
    const relative = row.relativeError !== undefined && Math.abs(row.relativeError) <= row.tolerance.relative;
    return absolute || relative ? 'passed' : 'failed';
}

function makeRow(
    quantity: OpenFOAMThermalBenchmarkQuantity,
    label: string,
    unit: string,
    reference: number,
    measured: number,
    tolerance: OpenFOAMThermalBenchmarkTolerance,
    extras: { region?: string; position?: { value: number; unit: 'm' }; source?: string } = {}
): OpenFOAMThermalBenchmarkRow {
    const absoluteError = measured - reference;
    const relativeError = Math.abs(reference) > 0 ? Math.abs(absoluteError) / Math.abs(reference) : undefined;
    const row: OpenFOAMThermalBenchmarkRow = {
        quantity,
        label,
        ...(extras.region === undefined ? {} : { region: extras.region }),
        ...(extras.position === undefined ? {} : { position: extras.position }),
        ...(extras.source === undefined ? {} : { source: extras.source }),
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
    checks: OpenFOAMThermalBenchmarkCheck[],
    id: string,
    label: string,
    state: OpenFOAMThermalBenchmarkCheckState,
    detail: string
): void {
    checks.push({ id, label, state, detail });
}

function stateOf(checks: readonly OpenFOAMThermalBenchmarkCheck[], id: string): OpenFOAMThermalBenchmarkCheckState | undefined {
    return checks.find((entry) => entry.id === id)?.state;
}

function orderedLayerPositions(
    definitionLike: OpenFOAMThermalBenchmarkDefinition
): { id: string; offset: number; layer: OpenFOAMThermalLayerDefinition }[] {
    let offset = 0;
    const result: { id: string; offset: number; layer: OpenFOAMThermalLayerDefinition }[] = [];
    for (const layer of definitionLike.case.geometry.layers) {
        result.push({ id: layer.id, offset, layer });
        offset += layer.thickness;
    }
    return result;
}

/**
 * Evaluate one saved thermal measurement against the frozen reference.
 *
 * A missing or incompatible precondition makes the result `unavailable`; a
 * present row outside tolerance makes it `failed`; only complete evidence
 * inside every bound yields `passed`.
 */
export function evaluateThermalBenchmark(
    definition_: OpenFOAMThermalBenchmarkDefinition,
    measurement: OpenFOAMThermalBenchmarkMeasurement
): OpenFOAMThermalBenchmarkEvaluation {
    const checks: OpenFOAMThermalBenchmarkCheck[] = [];
    const rows: OpenFOAMThermalBenchmarkRow[] = [];
    const window = definition_?.evaluation?.window ?? { from: 0, to: 0, unit: 's' };
    const empty: OpenFOAMThermalBenchmarkEvaluation = {
        version: OPENFOAM_THERMAL_BENCHMARK_SCHEMA_VERSION,
        benchmarkId: typeof definition_?.id === 'string' ? definition_.id : 'unknown-thermal-benchmark',
        benchmarkTitle: typeof definition_?.title === 'string' ? definition_.title : 'Unnamed thermal benchmark',
        evidenceClass: 'analytic',
        evidenceLabel: 'Analytic solution',
        verdict: 'unavailable',
        window,
        sampling: 'cell-centre',
        reference: {
            method: definition_?.reference?.method ?? 'Unavailable reference',
            equations: definition_?.reference?.equations ?? [],
            provenance: definition_?.reference?.provenance ?? '',
            assumptions: definition_?.reference?.assumptions ?? [],
            limitations: definition_?.reference?.limitations ?? []
        },
        rows,
        checks,
        provenance: measurement?.provenance ?? { kind: 'analytic-fixture' }
    };
    const unavailable = (): OpenFOAMThermalBenchmarkEvaluation => {
        empty.verdict = 'unavailable';
        return empty;
    };

    if (!definition_ || definition_.version !== OPENFOAM_THERMAL_BENCHMARK_SCHEMA_VERSION) {
        check(checks, 'definition', 'Thermal benchmark definition', 'unavailable', 'The benchmark definition version is unsupported.');
        return unavailable();
    }
    const referenceValues = thermalReferenceValues(definition_);
    if (referenceValues === undefined) {
        check(
            checks,
            'definition',
            'Thermal benchmark definition',
            'unavailable',
            'The benchmark definition has invalid layer constants, temperatures, or reference area.'
        );
        return unavailable();
    }
    empty.reference.values = referenceValues;
    check(
        checks,
        'definition',
        'Thermal benchmark definition',
        'passed',
        'analytic reference; version ' + definition_.version + '; two planar layers.'
    );

    if (!measurement || !measurement.geometry || !measurement.temperatures || !Array.isArray(measurement.profiles)) {
        check(
            checks,
            'geometry',
            'Case geometry',
            'unavailable',
            'The measurement does not carry saved geometry and boundary temperatures.'
        );
        return unavailable();
    }

    const nominal = definition_.case.geometry;
    const geometry = measurement.geometry;
    const layersMatch =
        geometry.unit === 'm2' &&
        Array.isArray(geometry.layers) &&
        geometry.layers.length === nominal.layers.length &&
        nominal.layers.every((layer, index) => {
            const measured = geometry.layers[index];
            return (
                measured !== undefined &&
                measured.id === layer.id &&
                finite(measured.thickness) &&
                close(measured.thickness, layer.thickness, geometryTolerance) &&
                measured.cells === layer.cells &&
                finite(measured.conductivity) &&
                close(measured.conductivity, layer.conductivity, geometryTolerance)
            );
        });
    if (geometry.unit !== 'm2' || !finite(geometry.referenceArea)) {
        check(checks, 'geometry', 'Case geometry', 'unavailable', 'The reference area must be supplied in m².');
    } else if (!close(geometry.referenceArea, nominal.area, geometryTolerance)) {
        check(
            checks,
            'geometry',
            'Case geometry',
            'unavailable',
            'Measured area ' + fmt(geometry.referenceArea) + ' m² differs from the benchmark ' + fmt(nominal.area) + ' m².'
        );
    } else {
        check(checks, 'geometry', 'Case geometry', 'passed', 'Matched the frozen reference area in m².');
    }
    if (!layersMatch) {
        check(
            checks,
            'layers',
            'Layer geometry',
            'unavailable',
            'Measured layer ids, thicknesses, cell counts, or conductivities differ from the frozen two-layer definition.'
        );
    } else {
        check(checks, 'layers', 'Layer geometry', 'passed', 'Matched both layer thicknesses, cell counts, and conductivities.');
    }

    const temperatures = measurement.temperatures;
    const temperaturesMatch =
        temperatures.hot?.unit === 'K' &&
        temperatures.cold?.unit === 'K' &&
        finite(temperatures.hot?.value) &&
        finite(temperatures.cold?.value) &&
        close(temperatures.hot.value, definition_.case.temperatures.hot.value, 1e-9) &&
        close(temperatures.cold.value, definition_.case.temperatures.cold.value, 1e-9);
    if (!temperaturesMatch) {
        check(
            checks,
            'temperatures',
            'Outer temperatures',
            'unavailable',
            'The saved hot and cold fixed temperatures do not match the frozen outer temperatures in kelvin.'
        );
    } else {
        check(
            checks,
            'temperatures',
            'Outer temperatures',
            'passed',
            'Matched T_hot = ' + fmt(temperatures.hot.value) + ' K and T_cold = ' + fmt(temperatures.cold.value) + ' K.'
        );
    }

    const write: OpenFOAMThermalBenchmarkWrite | undefined =
        measurement.write && typeof measurement.write.id === 'string' && measurement.write.id.length > 0 ? measurement.write : undefined;
    if (!write || !finite(write.value) || write.value < 0 || write.unit !== 's') {
        check(checks, 'write', 'Exact write', 'unavailable', 'Provide the exact written time directory name and its time in seconds.');
    } else if (definition_.evaluation.expectedWriteId !== undefined && write.id !== definition_.evaluation.expectedWriteId) {
        check(
            checks,
            'write',
            'Exact write',
            'unavailable',
            'The benchmark pins write ' + definition_.evaluation.expectedWriteId + ', but the measurement uses ' + write.id + '.'
        );
    } else {
        check(checks, 'write', 'Exact write', 'passed', 'Write ' + write.id + ' (' + fmt(write.value) + ' s).');
    }

    if (!write || !finite(write.value)) {
        check(checks, 'window', 'Steady window', 'unavailable', 'The steady window cannot be checked without a written time.');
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

    if (stateOf(checks, 'geometry') !== 'passed' || stateOf(checks, 'layers') !== 'passed') {
        check(
            checks,
            'profile',
            'Cell-centre temperatures',
            'unavailable',
            'Profiles are not comparable until the geometry and layers match.'
        );
    } else {
        const profileProblem = evaluateProfiles(definition_, measurement, rows, checks);
        if (profileProblem !== undefined) {
            check(checks, 'profile', 'Cell-centre temperatures', 'unavailable', profileProblem);
        }
    }

    if (stateOf(checks, 'temperatures') !== 'passed' || stateOf(checks, 'write') !== 'passed' || stateOf(checks, 'window') !== 'passed') {
        check(
            checks,
            'interface',
            'Interface temperature',
            'unavailable',
            'The interface comparison is not comparable until the temperatures, write, and window checks pass.'
        );
        check(
            checks,
            'heat-flux',
            'Heat flux density',
            'unavailable',
            'The flux is not comparable until the write and window checks pass.'
        );
        check(checks, 'heat-rate', 'Heat rate', 'unavailable', 'The heat rate is not comparable until the write and window checks pass.');
    } else {
        evaluateInterface(definition_, measurement, rows, checks);
        evaluateHeatFlux(definition_, measurement, rows, checks);
        evaluateHeatRate(definition_, measurement, rows, checks);
    }

    const anyUnavailable = checks.some((entry) => entry.state === 'unavailable');
    const anyFailed = rows.some((row) => row.verdict === 'failed') || checks.some((entry) => entry.state === 'failed');
    const requiredPresent = (definition_.evaluation.required ?? []).every((quantity) => rows.some((row) => row.quantity === quantity));
    empty.verdict = anyUnavailable || !requiredPresent ? 'unavailable' : anyFailed ? 'failed' : 'passed';
    if (write) {
        empty.write = write;
    }
    return empty;
}

function evaluateProfiles(
    definition_: OpenFOAMThermalBenchmarkDefinition,
    measurement: OpenFOAMThermalBenchmarkMeasurement,
    rows: OpenFOAMThermalBenchmarkRow[],
    checks: OpenFOAMThermalBenchmarkCheck[]
): string | undefined {
    const layout = orderedLayerPositions(definition_);
    const totalThickness = layout.reduce((sum, entry) => sum + entry.layer.thickness, 0);
    const reference = thermalReferenceValues(definition_);
    if (reference === undefined) {
        return 'The analytic reference could not be evaluated.';
    }
    const byRegion = new Map<string, OpenFOAMThermalBenchmarkProfile>();
    for (const profile of measurement.profiles) {
        if (byRegion.has(profile.region)) {
            return 'The measurement has more than one profile for ' + profile.region + '.';
        }
        byRegion.set(profile.region, profile);
    }
    for (const entry of layout) {
        const profile = byRegion.get(entry.id);
        if (profile === undefined) {
            return 'The measurement has no cell-centre profile for ' + entry.id + '.';
        }
        if (
            profile.unit !== 'K' ||
            profile.positionUnit !== 'm' ||
            profile.field !== 'T' ||
            profile.sampling !== 'cell-centre' ||
            !Array.isArray(profile.positions) ||
            !Array.isArray(profile.values) ||
            profile.positions.length === 0 ||
            profile.positions.length !== profile.values.length
        ) {
            return 'The ' + entry.id + ' profile needs matching position and temperature arrays in K and m with cell-centre semantics.';
        }
        if (profile.positions.length !== entry.layer.cells) {
            return (
                'The ' +
                entry.id +
                ' profile has ' +
                profile.positions.length +
                ' stations; the frozen case has ' +
                entry.layer.cells +
                ' cells.'
            );
        }
        if (
            profile.positions.some((position) => !finite(position) || position < 0 || position > totalThickness) ||
            profile.values.some((value) => !finite(value))
        ) {
            return 'The ' + entry.id + ' profile has an invalid position or temperature.';
        }
        if (new Set(profile.positions).size !== profile.positions.length) {
            return 'The ' + entry.id + ' profile positions must be unique.';
        }
        const ordered = profile.positions
            .map((position, index) => ({ position, value: profile.values[index] }))
            .sort((left, right) => left.position - right.position);
        let failed = 0;
        for (const [index, { position, value }] of ordered.entries()) {
            const expected = entry.offset + ((index + 0.5) * entry.layer.thickness) / entry.layer.cells;
            if (Math.abs(position - expected) > Math.max(positionTolerance, positionTolerance * expected)) {
                return (
                    'The ' +
                    entry.id +
                    ' station at ' +
                    fmt(position) +
                    ' m does not match the cell-centre position ' +
                    fmt(expected) +
                    ' m.'
                );
            }
            if (position < entry.offset - positionTolerance || position > entry.offset + entry.layer.thickness + positionTolerance) {
                return 'A ' + entry.id + ' station falls outside its layer.';
            }
            const analytic = thermalTemperatureAt(definition_, reference.fluxDensity, position);
            if (!finite(analytic)) {
                return 'The analytic reference is not finite at one ' + entry.id + ' station.';
            }
            const row = makeRow(
                'profileTemperature',
                'Temperature at ' + entry.id + ' z = ' + fmt(position) + ' m',
                'K',
                analytic,
                value,
                definition_.evaluation.tolerance.profileTemperature,
                {
                    region: entry.id,
                    position: { value: position, unit: 'm' },
                    ...(profile.source === undefined ? {} : { source: profile.source })
                }
            );
            rows.push(row);
            if (row.verdict === 'failed') {
                failed += 1;
            }
        }
        check(
            checks,
            'profile:' + entry.id,
            'Cell-centre temperatures in ' + entry.id,
            failed > 0 ? 'failed' : 'passed',
            failed > 0
                ? failed + ' of ' + profile.positions.length + ' stations are outside tolerance.'
                : profile.positions.length + ' stations are within tolerance.'
        );
    }
    for (const region of byRegion.keys()) {
        if (!layout.some((entry) => entry.id === region)) {
            return 'The measurement has a profile for unknown region ' + region + '.';
        }
    }
    return undefined;
}

function evaluateInterface(
    definition_: OpenFOAMThermalBenchmarkDefinition,
    measurement: OpenFOAMThermalBenchmarkMeasurement,
    rows: OpenFOAMThermalBenchmarkRow[],
    checks: OpenFOAMThermalBenchmarkCheck[]
): void {
    const reference = thermalReferenceValues(definition_);
    const interfaceMeasurement = measurement.interfaceTemperature;
    if (reference === undefined) {
        check(checks, 'interface', 'Interface temperature', 'unavailable', 'The analytic reference could not be evaluated.');
        return;
    }
    if (!interfaceMeasurement) {
        check(checks, 'interface', 'Interface temperature', 'unavailable', 'The measurement has no interface temperature.');
        return;
    }
    if (interfaceMeasurement.unit !== 'K') {
        check(checks, 'interface', 'Interface temperature', 'unavailable', 'The interface temperature must be in kelvin.');
        return;
    }
    let measured: number | undefined;
    if (interfaceMeasurement.method === 'paired-patch-values') {
        const sides = interfaceMeasurement.sides ?? [];
        const expected = definition_.case.patches.interfaces;
        if (sides.length !== expected.length) {
            check(
                checks,
                'interface',
                'Interface temperature',
                'unavailable',
                'Paired interface evidence needs one value from each interface patch.'
            );
            return;
        }
        const matched = expected.every((entry) =>
            sides.some((side) => side.region === entry.region && side.patch === entry.patch && side.unit === 'K' && finite(side.value))
        );
        if (!matched) {
            check(
                checks,
                'interface',
                'Interface temperature',
                'unavailable',
                'The paired interface sides do not match the frozen region and patch names.'
            );
            return;
        }
        const values = sides.map((side) => side.value);
        const spread = Math.max(...values) - Math.min(...values);
        const limit = definition_.evaluation.tolerance.interfaceTemperature.absolute;
        if (spread > limit) {
            check(
                checks,
                'interface',
                'Interface temperature',
                'unavailable',
                'The paired interface temperatures differ by ' + fmt(spread) + ' K; the limit is ' + fmt(limit) + ' K.'
            );
            return;
        }
        measured = values.reduce((sum, value) => sum + value, 0) / values.length;
    } else {
        if (!finite(interfaceMeasurement.value)) {
            check(checks, 'interface', 'Interface temperature', 'unavailable', 'The interpolated interface temperature is missing.');
            return;
        }
        if (typeof interfaceMeasurement.source !== 'string' || interfaceMeasurement.source.trim().length === 0) {
            check(
                checks,
                'interface',
                'Interface temperature',
                'unavailable',
                'An interpolated interface temperature needs an explicit qualified source.'
            );
            return;
        }
        measured = interfaceMeasurement.value;
    }
    const row = makeRow(
        'interfaceTemperature',
        'Interface temperature',
        'K',
        reference.interfaceTemperature,
        measured,
        definition_.evaluation.tolerance.interfaceTemperature,
        { ...(interfaceMeasurement.source === undefined ? {} : { source: interfaceMeasurement.source }) }
    );
    rows.push(row);
    check(
        checks,
        'interface',
        'Interface temperature',
        row.verdict,
        'Measured ' + fmt(row.measured) + ' K; reference ' + fmt(row.reference) + ' K (' + interfaceMeasurement.method + ').'
    );
}

function evaluateHeatFlux(
    definition_: OpenFOAMThermalBenchmarkDefinition,
    measurement: OpenFOAMThermalBenchmarkMeasurement,
    rows: OpenFOAMThermalBenchmarkRow[],
    checks: OpenFOAMThermalBenchmarkCheck[]
): void {
    const reference = thermalReferenceValues(definition_);
    if (reference === undefined) {
        check(checks, 'heat-flux', 'Heat flux density', 'unavailable', 'The analytic reference could not be evaluated.');
        return;
    }
    const flux = measurement.heatFlux;
    if (!flux) {
        check(checks, 'heat-flux', 'Heat flux density', 'unavailable', 'The measurement has no signed heat flux.');
        return;
    }
    if (flux.unit !== 'W/m2' || flux.signConvention !== 'hot-to-cold' || !finite(flux.value)) {
        check(
            checks,
            'heat-flux',
            'Heat flux density',
            'unavailable',
            'The flux must be a finite value in W/m² signed positive from hot to cold.'
        );
        return;
    }
    if (
        typeof flux.method !== 'string' ||
        flux.method.trim().length === 0 ||
        typeof flux.source !== 'string' ||
        flux.source.trim().length === 0
    ) {
        check(checks, 'heat-flux', 'Heat flux density', 'unavailable', 'The flux needs a measurement method and exact source.');
        return;
    }
    const row = makeRow(
        'heatFlux',
        'Heat flux density (hot → cold)',
        'W/m2',
        reference.fluxDensity,
        flux.value,
        definition_.evaluation.tolerance.heatFlux,
        { source: flux.source }
    );
    rows.push(row);
    check(
        checks,
        'heat-flux',
        'Heat flux density',
        row.verdict,
        'Measured ' + fmt(row.measured) + ' W/m²; reference ' + fmt(row.reference) + ' W/m².'
    );
}

function evaluateHeatRate(
    definition_: OpenFOAMThermalBenchmarkDefinition,
    measurement: OpenFOAMThermalBenchmarkMeasurement,
    rows: OpenFOAMThermalBenchmarkRow[],
    checks: OpenFOAMThermalBenchmarkCheck[]
): void {
    const reference = thermalReferenceValues(definition_);
    if (reference === undefined) {
        check(checks, 'heat-rate', 'Heat rate', 'unavailable', 'The analytic reference could not be evaluated.');
        return;
    }
    const rate = measurement.heatRate;
    let measured: number | undefined;
    let method = 'supplied heat rate';
    let source = rate?.source ?? measurement.heatFlux?.source ?? 'derived heat rate';
    if (rate) {
        if (rate.unit !== 'W' || !finite(rate.value)) {
            check(checks, 'heat-rate', 'Heat rate', 'unavailable', 'The heat rate must be a finite value in W.');
            return;
        }
        if (
            typeof rate.method !== 'string' ||
            rate.method.trim().length === 0 ||
            typeof rate.source !== 'string' ||
            rate.source.trim().length === 0
        ) {
            check(checks, 'heat-rate', 'Heat rate', 'unavailable', 'The heat rate needs a measurement method and exact source.');
            return;
        }
        measured = rate.value;
        method = rate.method;
        source = rate.source;
    } else if (
        measurement.heatFlux &&
        measurement.heatFlux.unit === 'W/m2' &&
        measurement.heatFlux.signConvention === 'hot-to-cold' &&
        finite(measurement.heatFlux.value)
    ) {
        measured = measurement.heatFlux.value * definition_.case.geometry.area;
        method = 'measured flux × frozen reference area';
        source = measurement.heatFlux.source;
    }
    if (measured === undefined) {
        check(checks, 'heat-rate', 'Heat rate', 'unavailable', 'The measurement has no heat rate and no flux from which to derive it.');
        return;
    }
    const row = makeRow(
        'heatRate',
        'Heat rate through the reference area',
        'W',
        reference.heatRate,
        measured,
        definition_.evaluation.tolerance.heatRate,
        { source }
    );
    rows.push(row);
    check(
        checks,
        'heat-rate',
        'Heat rate',
        row.verdict,
        'Measured ' + fmt(row.measured) + ' W; reference ' + fmt(row.reference) + ' W (' + method + ').'
    );
}

/** Deterministic machine-readable evidence for one thermal evaluation. */
export function thermalBenchmarkEvidenceJson(evaluation: OpenFOAMThermalBenchmarkEvaluation): string {
    return stableStringify(evaluation) + '\n';
}

/** Short verdict label for the thermal card. */
export function thermalBenchmarkVerdictLabel(verdict: OpenFOAMThermalBenchmarkVerdict): string {
    switch (verdict) {
        case 'passed':
            return 'Passed';
        case 'failed':
            return 'Failed';
        case 'unavailable':
            return 'Incomplete';
    }
}

/** Tone class used by thermal benchmark badges. */
export function thermalBenchmarkVerdictTone(verdict: OpenFOAMThermalBenchmarkVerdict): 'ok' | 'error' | 'muted' {
    return verdict === 'passed' ? 'ok' : verdict === 'failed' ? 'error' : 'muted';
}

/** Display a thermal number without changing its stored evidence. */
export function formatThermalNumber(value: number | undefined): string {
    return value === undefined ? '—' : fmt(value);
}

/**
 * Convert one thermal evaluation into the report payload's thermal benchmark.
 *
 * The report keeps the same reference, rows, verdict, checks, and provenance;
 * it does not re-evaluate or round the measured values.
 */
export function thermalBenchmarkReportEvidence(evaluation: OpenFOAMThermalBenchmarkEvaluation): OpenFOAMReportThermalBenchmark {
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
        equations: evaluation.reference.equations,
        referenceProvenance: evaluation.reference.provenance,
        assumptions: evaluation.reference.assumptions,
        limitations: evaluation.reference.limitations,
        ...(evaluation.write === undefined ? {} : { write: evaluation.write }),
        window: evaluation.window,
        sampling: evaluation.sampling,
        ...(evaluation.reference.values === undefined ? {} : { referenceValues: evaluation.reference.values }),
        rows: evaluation.rows.map((row) => ({
            quantity: row.quantity,
            label: row.label,
            ...(row.region === undefined ? {} : { region: row.region }),
            unit: row.unit,
            ...(row.position === undefined ? {} : { position: row.position }),
            reference: row.reference,
            measured: row.measured,
            absoluteError: row.absoluteError,
            ...(row.relativeError === undefined ? {} : { relativeError: row.relativeError }),
            tolerance: row.tolerance,
            verdict: row.verdict,
            ...(row.source === undefined ? {} : { source: row.source })
        })),
        checks: evaluation.checks.map((entry) => ({ id: entry.id, label: entry.label, state: entry.state, detail: entry.detail })),
        provenance: provenance.join(' · ')
    };
}
