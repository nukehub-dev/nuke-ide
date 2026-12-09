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
 * Versioned benchmark definitions and the shared engineering-report payload.
 *
 * A benchmark is an independent reference test, not a solver assertion: the
 * definition records the reference method, the case it applies to, its
 * assumptions and limitations, and the tolerances used to classify a saved
 * measurement. The evaluator in `openfoam-benchmark-model.ts` turns one
 * definition and one measurement into stable evidence rows.
 *
 * The engineering-report payload is the single checked evidence object that
 * both exported artifacts are built from. Every persisted reference is
 * attempt-relative; absolute operator paths and credentials never enter it.
 *
 * @module openfoam-studio/common
 */

import type { OpenFOAMAssessment, OpenFOAMEvidenceReference, OpenFOAMExactWrite } from './openfoam-evidence';
import type { OpenFOAMFinding } from './openfoam-state-schema';
import type { OpenFOAMThermalEnergyReportSection } from './openfoam-thermal-integration';

/** Current benchmark definition schema. */
export const OPENFOAM_BENCHMARK_SCHEMA_VERSION = 1;

/** Current engineering-report payload schema. */
export const OPENFOAM_ENGINEERING_REPORT_VERSION = 1;

/** Evidence class recorded by a benchmark definition. */
export type OpenFOAMBenchmarkEvidenceClass = 'analytic' | 'conservation' | 'reference-data' | 'regression';

/** Human labels for the evidence classes. */
export const OPENFOAM_BENCHMARK_EVIDENCE_LABELS: Readonly<Record<OpenFOAMBenchmarkEvidenceClass, string>> = {
    analytic: 'Analytic solution',
    conservation: 'Conservation check',
    'reference-data': 'Reference data',
    regression: 'Regression contract'
};

/** Quantity a channel benchmark can evaluate. */
export type OpenFOAMBenchmarkQuantity = 'axialVelocity' | 'sectionFlow' | 'pressureGradient';

/** Human labels for benchmark quantities. */
export const OPENFOAM_BENCHMARK_QUANTITY_LABELS: Readonly<Record<OpenFOAMBenchmarkQuantity, string>> = {
    axialVelocity: 'Axial velocity',
    sectionFlow: 'Section flow',
    pressureGradient: 'Driving pressure gradient'
};

/**
 * How a measured profile represents the solution.
 *
 * `sample-position` is the containing-cell station sample produced by the
 * Results line-profile tool: each position is a station coordinate and the
 * value is the finite-volume cell value of the cell that contains it. The
 * analytic reference is averaged over that cell. `cell-average` treats each
 * position as a cell centre and averages the analytic profile over the supplied
 * cell height.
 */
export type OpenFOAMBenchmarkSampling = 'sample-position' | 'cell-average';

/** Absolute and relative acceptance bounds. A row passes when either holds. */
export interface OpenFOAMBenchmarkTolerance {
    /** Absolute bound in the quantity's canonical unit. */
    absolute: number;
    /** Relative bound as a fraction of the reference magnitude. */
    relative: number;
}

/** Canonical geometry of the rectangular channel. */
export interface OpenFOAMBenchmarkGeometry {
    /** Streamwise length in metres. */
    length: number;
    /** Wall-normal height in metres. */
    height: number;
    /** Spanwise width in metres. */
    width: number;
    unit: 'm';
}

/** The exact OpenFOAM case shape a channel benchmark supports. */
export interface OpenFOAMBenchmarkCase {
    solver: 'icoFoam';
    mesh: 'block';
    /** Patch names and roles in the generated case. */
    patches: { inlet: string; outlet: string; walls: readonly string[] };
    geometry: OpenFOAMBenchmarkGeometry;
    /** Checked block cell counts in x, y, z. */
    cells: readonly [number, number, number];
    /**
     * First cell-centre distance from each wall. For the generated block this
     * is H / (2 Ny); the full through-thickness cell height is H / Ny.
     */
    wallSpacing: { value: number; unit: 'm'; definition: string };
    /**
     * Kinematic viscosity in m²/s. icoFoam's transportProperties stores `nu`,
     * not dynamic viscosity.
     */
    viscosity: { value: number; unit: 'm2/s'; convention: 'kinematic' };
    /** Uniform inlet velocity along +x in m/s. */
    inletVelocity: { value: number; unit: 'm/s'; profile: 'uniform' };
    /**
     * Fixed outlet pressure in m²/s². icoFoam solves for kinematic pressure
     * `p/ρ`; the generated `0/p` field uses dimensions `[0 2 -2 0 0 0 0]`.
     */
    outletPressure: { value: number; unit: 'm2/s2'; convention: 'kinematic' };
    /**
     * Spanwise-to-wall-normal ratio required for the plane-channel idealization
     * to be credible. Side-wall effects are not corrected.
     */
    minimumWidthRatio: number;
}

/** Reference method and its stated scope. */
export interface OpenFOAMBenchmarkReference {
    /** Short method name shown beside the result. */
    method: string;
    /** Closed-form equation with its symbols. */
    equation: string;
    /** Where the reference and constants come from. */
    provenance: string;
    /** Physical and numerical assumptions required for the comparison. */
    assumptions: readonly string[];
    /** Known reasons the reference can disagree with a supported case. */
    limitations: readonly string[];
}

/** Definition of one independent benchmark. */
export interface OpenFOAMBenchmarkDefinition {
    version: typeof OPENFOAM_BENCHMARK_SCHEMA_VERSION;
    id: string;
    title: string;
    evidenceClass: OpenFOAMBenchmarkEvidenceClass;
    case: OpenFOAMBenchmarkCase;
    reference: OpenFOAMBenchmarkReference;
    evaluation: {
        /** Exact write the definition was reviewed against, when pinned. */
        expectedWriteId?: string;
        /** Accepted steady-time window in seconds, inclusive. */
        window: { from: number; to: number; unit: 's' };
        /** Streamwise distance after which the profile is treated as developed. */
        developedFrom: { value: number; unit: 'm' };
        /** Sampling semantics the measured profile must use. */
        sampling: OpenFOAMBenchmarkSampling;
        /** Quantities the overall verdict requires. */
        required: readonly OpenFOAMBenchmarkQuantity[];
        tolerance: Readonly<Record<OpenFOAMBenchmarkQuantity, OpenFOAMBenchmarkTolerance>>;
    };
}

/**
 * Laminar plane Poiseuille benchmark for the generated `icoFoam` block channel.
 *
 * Case shape: block mesh `x × y × z = 0.1 m × 0.002 m × 0.02 m`, cells
 * `20 × 20 × 4`, one inlet at x = 0, one outlet at x = 0.1 m, no-slip walls on
 * the remaining faces, uniform inlet velocity 0.001 m/s along +x, fixed outlet
 * kinematic pressure 0 m²/s², kinematic viscosity 1e-6 m²/s. The wall-normal
 * first-cell-centre spacing is H / (2 Ny) = 5e-5 m.
 *
 * Reference: for steady, fully developed, laminar flow between parallel plates
 * with a driving kinematic pressure gradient G = -dp/dx,
 *
 *     u(y) = G / (2 ν) · y · (H − y),  U_mean = G H² / (12 ν),
 *     u_max = G H² / (8 ν),            Q = U_mean · H · W.
 *
 * Solving for the gradient from the inlet mean velocity gives
 * G = 12 ν U_mean / H². The velocity tolerance was reviewed against a real
 * 24 s icoFoam run: containing-cell stations read up to 2.5% above the
 * analytic cell average on this 20-cell mesh, so the relative bound is 3% and
 * the absolute bound is 1e-5 m/s. Section flow and pressure gradient stay at
 * 2% (the measured errors were 0.01% and 0.9%). Tighten only after a mesh
 * study of the actual case.
 */
export const OPENFOAM_CHANNEL_BENCHMARK: OpenFOAMBenchmarkDefinition = {
    version: OPENFOAM_BENCHMARK_SCHEMA_VERSION,
    id: 'laminar-parallel-plate-channel',
    title: 'Laminar plane Poiseuille channel',
    evidenceClass: 'analytic',
    case: {
        solver: 'icoFoam',
        mesh: 'block',
        patches: { inlet: 'inlet', outlet: 'outlet', walls: ['wall'] },
        geometry: { length: 0.1, height: 0.002, width: 0.02, unit: 'm' },
        cells: [20, 20, 4],
        wallSpacing: { value: 5e-5, unit: 'm', definition: 'First cell-centre distance from each wall: H / (2 Ny)' },
        viscosity: { value: 1e-6, unit: 'm2/s', convention: 'kinematic' },
        inletVelocity: { value: 0.001, unit: 'm/s', profile: 'uniform' },
        outletPressure: { value: 0, unit: 'm2/s2', convention: 'kinematic' },
        minimumWidthRatio: 10
    },
    reference: {
        method: 'Closed-form steady plane Poiseuille solution',
        equation: 'u(y) = G / (2 ν) · y · (H − y); G = 12 ν U_mean / H²; Q = U_mean · H · W',
        provenance:
            'Derived from the incompressible Navier–Stokes equations for steady, fully developed laminar flow between parallel no-slip plates. No external dataset is used.',
        assumptions: [
            'Steady, laminar, constant-density flow with constant kinematic viscosity ν.',
            'Fully developed profile: streamwise derivatives vanish and the only body force is the axial pressure gradient.',
            'No-slip walls at y = 0 and y = H; the evaluated section is after the inlet development region.',
            'Spanwise width is at least ten times the wall-normal height, so side-wall and corner effects are treated as secondary.',
            'The inlet is uniform; mass conservation makes its mean velocity equal to the developed section mean velocity.',
            'icoFoam pressure is kinematic p/ρ in m²/s², so the reported gradient G is kinematic (m/s²), not Pa/m.',
            'The Results line profile reports containing-cell values; a station on a cell face resolves to the low-coordinate cell and is compared with the analytic average over that cell.'
        ],
        limitations: [
            'The generated block has no-slip side walls; a narrow channel will read below the plane reference near the span centreline.',
            'The inlet develops a boundary layer before the evaluated section; inspect the measured profile for an entrance-region deficit.',
            'A transient icoFoam start-up must reach the documented steady window; a write before it is not comparable.',
            'Containing-cell stations need the through-thickness cell height; cell-average measurements supply it explicitly and require cell-centre positions.',
            'A coarser through-thickness mesh has larger containing-cell differences even when the governing flow is correct.',
            'This fixture is analytic evidence, not a solver regression result: it never claims an OpenFOAM run succeeded.'
        ]
    },
    evaluation: {
        window: { from: 12, to: 24, unit: 's' },
        developedFrom: { value: 0.05, unit: 'm' },
        sampling: 'sample-position',
        required: ['axialVelocity', 'sectionFlow', 'pressureGradient'],
        tolerance: {
            axialVelocity: { absolute: 1e-5, relative: 0.03 },
            sectionFlow: { absolute: 1e-9, relative: 0.02 },
            pressureGradient: { absolute: 2e-5, relative: 0.02 }
        }
    }
};

/** Return a mutable copy of the committed channel benchmark. */
export function createChannelBenchmarkDefinition(): OpenFOAMBenchmarkDefinition {
    return JSON.parse(JSON.stringify(OPENFOAM_CHANNEL_BENCHMARK)) as OpenFOAMBenchmarkDefinition;
}

/** Exact write carried by a benchmark measurement. */
export interface OpenFOAMBenchmarkWrite {
    /** Exact written directory name such as `12` or `1.2e+01`. */
    id: string;
    value: number;
    unit: 's';
}

/** Measured axial-velocity profile across the channel height. */
export interface OpenFOAMBenchmarkProfile {
    /**
     * Station distances from the lower wall, in metres. `sample-position`
     * resolves each station to the finite-volume cell that contains it.
     */
    positions: number[];
    /** Axial velocity component Ux at each position, in m/s. */
    values: number[];
    unit: 'm/s';
    /** Streamwise station of the sampled line, when known. */
    section?: { value: number; unit: 'm' };
    /** Cell field the values came from, when known. */
    field?: string;
}

/** One saved measurement offered to a benchmark. */
export interface OpenFOAMBenchmarkChannelMeasurement {
    write: OpenFOAMBenchmarkWrite;
    /** Geometry observed on the saved case, not the benchmark's nominal values. */
    geometry: OpenFOAMBenchmarkGeometry;
    /**
     * Realized through-thickness cell counts of the saved mesh. Containing-cell
     * sampling falls back to the definition's nominal counts when omitted.
     */
    cells?: readonly [number, number, number];
    viscosity: { value: number; unit: 'm2/s' };
    inletVelocity?: { value: number; unit: 'm/s' };
    outletPressure?: { value: number; unit: 'm2/s2' };
    /** Sampling semantics of the measured profile. */
    sampling: OpenFOAMBenchmarkSampling;
    /** Cell height used by cell-average sampling, in metres. */
    cellHeight?: { value: number; unit: 'm' };
    profile?: OpenFOAMBenchmarkProfile;
    sectionFlow?: { value: number; unit: 'm3/s'; method?: string };
    pressureGradient?: { value: number; unit: 'm/s2'; method?: string };
    provenance: {
        kind: 'saved-attempt' | 'analytic-fixture' | 'external-reference';
        runId?: string;
        projectName?: string;
        fields?: readonly string[];
        method?: string;
    };
}

/** Outcome of one benchmark check. */
export type OpenFOAMBenchmarkCheckState = 'passed' | 'failed' | 'unavailable';

/** Overall benchmark verdict. */
export type OpenFOAMBenchmarkVerdict = OpenFOAMBenchmarkCheckState;

/** One reference-versus-measured comparison row. */
export interface OpenFOAMBenchmarkRow {
    quantity: OpenFOAMBenchmarkQuantity;
    label: string;
    position?: { value: number; unit: 'm' };
    unit: string;
    reference: number;
    measured: number;
    absoluteError: number;
    /** Relative to the reference magnitude; undefined at an exact zero reference. */
    relativeError?: number;
    tolerance: OpenFOAMBenchmarkTolerance;
    verdict: 'passed' | 'failed';
}

/** One precondition or quantity check. */
export interface OpenFOAMBenchmarkCheck {
    id:
        | 'definition'
        | 'geometry'
        | 'viscosity'
        | 'inlet'
        | 'write'
        | 'window'
        | 'sampling'
        | 'section'
        | 'profile'
        | 'section-flow'
        | 'pressure-gradient';
    label: string;
    state: OpenFOAMBenchmarkCheckState;
    detail: string;
}

/** A row value computed from the analytic reference. */
export interface OpenFOAMBenchmarkReferenceValues {
    meanVelocity: number;
    maxVelocity: number;
    drivingGradient: number;
    sectionFlow: number;
    unit: { velocity: 'm/s'; gradient: 'm/s2'; flow: 'm3/s' };
}

/** Stable evidence produced by one benchmark evaluation. */
export interface OpenFOAMBenchmarkEvaluation {
    version: typeof OPENFOAM_BENCHMARK_SCHEMA_VERSION;
    benchmarkId: string;
    benchmarkTitle: string;
    evidenceClass: OpenFOAMBenchmarkEvidenceClass;
    evidenceLabel: string;
    verdict: OpenFOAMBenchmarkVerdict;
    write?: OpenFOAMBenchmarkWrite;
    window: OpenFOAMBenchmarkDefinition['evaluation']['window'];
    sampling: OpenFOAMBenchmarkSampling;
    reference: {
        method: string;
        equation: string;
        provenance: string;
        assumptions: readonly string[];
        limitations: readonly string[];
        values?: OpenFOAMBenchmarkReferenceValues;
    };
    rows: OpenFOAMBenchmarkRow[];
    checks: OpenFOAMBenchmarkCheck[];
    provenance: OpenFOAMBenchmarkChannelMeasurement['provenance'];
}

/** A human-readable evidence class label. */
export function benchmarkEvidenceLabel(definition: OpenFOAMBenchmarkDefinition | undefined): string {
    return definition ? OPENFOAM_BENCHMARK_EVIDENCE_LABELS[definition.evidenceClass] : OPENFOAM_BENCHMARK_EVIDENCE_LABELS.analytic;
}

// ---------------------------------------------------------------------------
// Engineering-report payload
// ---------------------------------------------------------------------------

/** Runtime provenance shown at the top of a report. */
export interface OpenFOAMReportRuntime {
    /** OpenFOAM `WM_PROJECT_VERSION` observed by the toolchain probe. */
    openfoamVersion?: string;
    /** foamForNuclear distribution version. */
    ffnVersion?: string;
    /** Selected Python version string. */
    pythonVersion?: string;
    /** MPI rank count used by the attempt or study. */
    processes?: number;
    /** Operating-system label reported by the runtime. */
    platform?: string;
    /** Solver application recorded by the attempt launch. */
    solver?: string;
    /** Distribution observed by the launching process. */
    solverDistribution?: 'esi' | 'foundation';
    /** Local, SSH, or Slurm execution. */
    executionMode?: 'local' | 'ssh' | 'slurm';
    /** Whether the attempt recorded an applied toolchain, ambient selection, or unknown. */
    toolchainState?: 'applied' | 'ambient' | 'unknown';
    /** Resolver provenance when a toolchain was applied. */
    toolchainProvenance?: 'request' | 'project' | 'setting' | 'managed';
    /** Logical toolchain id; never an absolute path. */
    toolchainId?: string;
    /** Where the runtime values came from: the attempt launch record or legacy solver metadata. */
    runtimeSource?: 'attempt' | 'legacy';
    /** Runtime values the attempt could not observe. */
    unavailable?: readonly string[];
}

/** Reviewed case identity. */
export interface OpenFOAMReportCase {
    /** Project display name. */
    name: string;
    /** Project description or review note (plain text). */
    description?: string;
    /** `custom`, `external`, a guided template id, or `sweep`. */
    kind?: string;
    /** Solver application, such as `icoFoam` or `buoyantPimpleFoam`. */
    solver?: string;
    /** Number of reported regions. */
    regions?: number;
}

/** One mesh or process check with an open identifier. */
export interface OpenFOAMReportCheck {
    /** Stable id such as `check-mesh` or `mesh-quality`. */
    id: string;
    label: string;
    state: OpenFOAMAssessment['state'];
    detail?: string;
    criterion?: string;
    source?: string;
}

/** Mesh checks and realized cell counts. */
export interface OpenFOAMReportMesh {
    /** `checkMesh` quality rows, kept separate from the numerical assessments. */
    checks: readonly OpenFOAMReportCheck[];
    /** Realized cell count of the reported mesh. */
    cells?: number;
    /** Region names when the case is regional. */
    regions?: readonly string[];
    maxAspectRatio?: number;
    maxNonOrthogonality?: number;
    maxSkewness?: number;
    /** `checkMesh` source label such as `log.checkMesh`. */
    source?: string;
}

/** One measurement method with its source. */
export interface OpenFOAMReportMethod {
    id: string;
    label: string;
    detail: string;
    /** Relative source or `log.<solver>` label. */
    source?: string;
}

/** One scalar measurement with its unit and provenance. */
export interface OpenFOAMReportMeasurement {
    quantity: string;
    label: string;
    unit: string;
    value: number;
    /** Relative source reference inside the attempt or sweep. */
    source?: string;
    method?: string;
    note?: string;
}

/** Benchmark evidence embedded in a report. */
export interface OpenFOAMReportBenchmark {
    definitionId: string;
    title: string;
    evidenceClass: OpenFOAMBenchmarkEvidenceClass;
    evidenceLabel: string;
    verdict: OpenFOAMBenchmarkVerdict;
    referenceMethod: string;
    referenceProvenance?: string;
    assumptions: readonly string[];
    limitations: readonly string[];
    write?: OpenFOAMBenchmarkWrite;
    window?: OpenFOAMBenchmarkDefinition['evaluation']['window'];
    sampling?: OpenFOAMBenchmarkSampling;
    rows: readonly Pick<
        OpenFOAMBenchmarkRow,
        'quantity' | 'label' | 'unit' | 'position' | 'reference' | 'measured' | 'absoluteError' | 'relativeError' | 'verdict'
    >[];
    provenance?: string;
}

/** Thermal benchmark evidence embedded in a report. */
export interface OpenFOAMReportThermalBenchmark {
    definitionId: string;
    title: string;
    evidenceClass: 'analytic';
    evidenceLabel: string;
    verdict: OpenFOAMBenchmarkVerdict;
    referenceMethod: string;
    equations: readonly { label: string; equation: string }[];
    referenceProvenance?: string;
    assumptions: readonly string[];
    limitations: readonly string[];
    write?: OpenFOAMBenchmarkWrite;
    window?: OpenFOAMBenchmarkDefinition['evaluation']['window'];
    sampling?: 'cell-centre';
    referenceValues?: {
        layerResistance: Record<string, number>;
        totalResistance: number;
        fluxDensity: number;
        interfaceTemperature: number;
        heatRate: number;
        drivingDifference: number;
        unit: { resistance: string; fluxDensity: string; heatRate: string; temperature: string };
    };
    rows: readonly {
        quantity: string;
        label: string;
        region?: string;
        unit: string;
        position?: { value: number; unit: 'm' };
        reference: number;
        measured: number;
        absoluteError: number;
        relativeError?: number;
        tolerance: OpenFOAMBenchmarkTolerance;
        verdict: 'passed' | 'failed';
        source?: string;
    }[];
    checks?: readonly {
        id: string;
        label: string;
        state: OpenFOAMBenchmarkCheckState;
        detail: string;
    }[];
    provenance?: string;
}

/** Thermal budget evidence embedded in a report. */
export interface OpenFOAMReportThermalBudget {
    scope: {
        kind: 'whole-case' | 'region';
        region?: string;
        regions: readonly string[];
    };
    evaluation: {
        mode: 'instant' | 'window';
        label: string;
        write?: OpenFOAMExactWrite;
        from?: OpenFOAMExactWrite;
        to?: OpenFOAMExactWrite;
    };
    terms: readonly {
        id: string;
        label: string;
        kind: string;
        region?: string;
        patch?: string;
        state: string;
        value?: number;
        unit: 'W' | 'J';
        signConvention: string;
        source: string;
        write?: OpenFOAMExactWrite;
        window?: { from: OpenFOAMExactWrite; to: OpenFOAMExactWrite };
        counted: boolean;
        detail?: string;
    }[];
    totals: {
        contributionsW: {
            state: 'available' | 'unavailable';
            valueW?: number;
            partialValueW: number;
            countedTermIds: readonly string[];
            missingTermIds: readonly string[];
            zeroTermIds: readonly string[];
        };
        storageW?: {
            state: 'available' | 'unavailable';
            valueW?: number;
            detail: string;
        };
        inventoryJ?: {
            state: 'available' | 'unavailable';
            fromJ?: number;
            toJ?: number;
            deltaJ?: number;
            method?: string;
            detail: string;
        };
        residualW: {
            state: 'available' | 'unavailable';
            valueW?: number;
            toleranceW?: number;
            referenceW?: number;
            verdict: OpenFOAMBenchmarkVerdict;
            detail: string;
        };
    };
    gaps: readonly OpenFOAMReportGap[];
    source?: string;
}

/** Mesh-convergence evidence embedded in a report (structural copy). */
export interface OpenFOAMReportMeshConvergence {
    study: string;
    quantity: string;
    unit?: string;
    writeId: string;
    classification: string;
    reason?: string;
    safetyFactor: number;
    observedOrder?: number;
    extrapolatedValue?: number;
    /** Fine-grid relative uncertainty as a fraction, not a percentage. */
    gciFine?: number;
    asymptoticRatio?: number;
    asymptoticInRange?: boolean;
    levels: readonly {
        label: string;
        cells: number;
        size: number;
        sizeUnit: string;
        value: number;
        unit?: string;
    }[];
    ratios?: { fineMedium: number; mediumCoarse: number };
    differences?: { fineMedium: number; mediumCoarse: number };
}

/** Chart series embedded as inline SVG when the report is built. */
export interface OpenFOAMReportChartSeries {
    name: string;
    points: readonly { x: number; y: number }[];
    /** Optional unit suffix shown in the legend. */
    unit?: string;
}

/** One selected chart. */
export interface OpenFOAMReportChart {
    title: string;
    xLabel: string;
    yLabel: string;
    series: readonly OpenFOAMReportChartSeries[];
    caption?: string;
    /** Include the accessible data table under the chart (default true). */
    includeTable?: boolean;
}

/** One table included as selected evidence. */
export interface OpenFOAMReportTable {
    title: string;
    columns: readonly string[];
    rows: readonly (readonly string[])[];
    caption?: string;
}

/** A raster or SVG image captured from the viewer. */
export interface OpenFOAMReportImage {
    name: string;
    mediaType: 'image/png' | 'image/jpeg' | 'image/svg+xml';
    /** Base64 payload without the data-URI prefix. */
    dataBase64: string;
    caption?: string;
}

/** A named missing artifact. */
export interface OpenFOAMReportGap {
    id: string;
    label: string;
    detail: string;
}

/** A bounded solver log excerpt. */
export interface OpenFOAMReportLogExcerpt {
    /** Relative log reference inside the attempt or sweep. */
    source: string;
    /** One-based first line number when known. */
    firstLine?: number;
    lines: readonly string[];
}

/**
 * One checked engineering-report payload.
 *
 * Build it from the reviewed attempt or study, not from a second renderer:
 * the HTML and JSON export both consume this object. Strings are plain text;
 * the renderer escapes them and redacts operator-local paths.
 */
export interface OpenFOAMEngineeringReportPayload {
    version: typeof OPENFOAM_ENGINEERING_REPORT_VERSION;
    /** ISO timestamp fixed at export. */
    exportedAt: string;
    title: string;
    case: OpenFOAMReportCase;
    runtime: OpenFOAMReportRuntime;
    mesh: OpenFOAMReportMesh;
    /** Completion, convergence, conservation, and field assessments. */
    assessments: readonly OpenFOAMAssessment[];
    /** Exact writes inspected at export. */
    writes: readonly { id: string; value: number; unit: 's' | 'h' }[];
    methods: readonly OpenFOAMReportMethod[];
    measurements?: readonly OpenFOAMReportMeasurement[];
    benchmark?: OpenFOAMReportBenchmark;
    thermalBenchmark?: OpenFOAMReportThermalBenchmark;
    thermalBudget?: OpenFOAMReportThermalBudget;
    /** Integrated transient-energy evidence in joules. */
    thermalEnergyBudget?: OpenFOAMThermalEnergyReportSection;
    meshConvergence?: OpenFOAMReportMeshConvergence;
    chart?: OpenFOAMReportChart;
    tables?: readonly OpenFOAMReportTable[];
    images?: readonly OpenFOAMReportImage[];
    /** Attempt-relative input, log, mesh, and report references. */
    evidence?: readonly OpenFOAMEvidenceReference[];
    logExcerpts?: readonly OpenFOAMReportLogExcerpt[];
    /** Additional scope and interpretation limits for this export. */
    limitations?: readonly string[];
    /** Evidence that was expected but unavailable, named explicitly. */
    gaps?: readonly OpenFOAMReportGap[];
}

/**
 * True when a path is portable and relative.
 *
 * Report evidence must never carry an absolute operator path, a drive letter,
 * a UNC path, a home shortcut, or a URL with credentials. Paths are relative to
 * the attempt or sweep directory that owns them.
 */
export function isPortableRelativePath(value: string): boolean {
    if (typeof value !== 'string' || value.length === 0 || value.length > 512) {
        return false;
    }
    if (
        /[\u0000-\u001f\u007f]/.test(value) ||
        value.startsWith('/') ||
        value.startsWith('\\') ||
        /^[A-Za-z]:[\\/]/.test(value) ||
        value.startsWith('~') ||
        /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)
    ) {
        return false;
    }
    const segments = value.split(/[\\/]+/);
    return segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** Request to store one engineering-report pair in an owned attempt or sweep. */
export interface OpenFOAMEngineeringReportWriteRequest {
    /** Absolute `.nuke-openfoam` project path. */
    projectFile: string;
    /** Owned saved attempt. Exactly one of `runId` or `sweepId` is required. */
    runId?: string;
    /** Owned saved sweep. Exactly one of `runId` or `sweepId` is required. */
    sweepId?: string;
    /** Rendered self-contained HTML. */
    html: string;
    /** Matching machine-readable JSON. */
    json: string;
}

/** Stored report paths and findings. */
export interface OpenFOAMEngineeringReportWriteResult {
    success: boolean;
    findings: OpenFOAMFinding[];
    htmlPath?: string;
    jsonPath?: string;
    /** File names relative to the owning attempt or sweep directory. */
    relative?: { html: string; json: string };
}

/** Stable JSON with recursively sorted object keys. */
export function stableStringify(value: unknown, space = 2): string {
    const normalize = (input: unknown): unknown => {
        if (Array.isArray(input)) {
            return input.map(normalize);
        }
        if (input !== null && typeof input === 'object') {
            const record = input as Record<string, unknown>;
            const result: Record<string, unknown> = {};
            for (const key of Object.keys(record).sort()) {
                if (record[key] !== undefined) {
                    result[key] = normalize(record[key]);
                }
            }
            return result;
        }
        return input;
    };
    return JSON.stringify(normalize(value), undefined, space);
}
