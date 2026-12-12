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
 * Three-grid Grid Convergence Index (GCI) analysis for OpenFOAM sweeps.
 *
 * Method
 * ------
 * Three provided levels are ordered by realized grid size h1 < h2 < h3 (fine,
 * medium, coarse). With φ the selected scalar value, differences
 * ε21 = φ2 − φ1 and ε32 = φ3 − φ2, and refinement ratios r21 = h2 / h1 and
 * r32 = h3 / h2, the observed order p solves the Richardson relation
 *
 *     p = (1 / ln r21) · | ln |ε32 / ε21| + ln((r21^p − s)/(r32^p − s)) |,
 *     s = sign(ε32 / ε21),
 *
 * iterated to a fixed point (Roache; Celik et al., 2008). The extrapolated
 * value and fine-grid relative uncertainty are
 *
 *     φ_ext = (r21^p φ1 − φ2) / (r21^p − 1),
 *     GCI_fine = Fs · |(φ2 − φ1) / φ1| / (r21^p − 1),
 *
 * with the standard safety factor Fs = 1.25. GCI is returned as a fraction,
 * not a percentage. The asymptotic range check compares the paired estimates
 *
 *     GCI_fine · r21^p / GCI_medium ≈ 1,
 *     GCI_medium = Fs · |(φ3 − φ2) / φ2| / (r32^p − 1),
 *
 * Limits
 * ------
 * This helper is intentionally narrow: uniform refinement of the same mesh
 * family, three levels, equal refinement ratios (within tolerance), and a
 * single scalar at one exact write. Strongly anisotropic, directional, or
 * independently refined regional meshes need their own size definition and
 * are reported unavailable. Unequal ratios, sign changes, non-monotone
 * changes, duplicate realized resolutions, and values too close to zero are
 * classified with a bounded reason instead of an exception. The existing
 * absolute-tolerance sweep verdict is independent from this estimate.
 *
 * @module openfoam-studio/browser
 */

import type { SavedFfnSweep, SweepVerificationRow } from '../../common/openfoam-sweep';
import type { OpenFOAMReportMeshConvergence } from '../../common/openfoam-benchmark';

/** Realized-size definition used to form refinement ratios. */
export interface MeshSizeDefinition {
    /** `cell-count` derives h = N^(−1/d); the others are measured values. */
    kind: 'cell-count' | 'cell-volume' | 'spacing';
    /** Spatial dimension of the resolution measure: 1, 2, or 3. */
    dimensionality: 1 | 2 | 3;
    /** Unit of the size value: dimensionless for cell-count, metres for spacing/volume. */
    unit: '1' | 'm' | 'm2' | 'm3';
    /** Where the realized size came from, such as `checkMesh` or run metadata. */
    source: string;
}

/** How the mesh family was refined. Only `uniform` is supported by GCI. */
export type MeshRefinementKind = 'uniform' | 'directional' | 'regional';

/** One realized grid level and its measured value. */
export interface MeshConvergenceLevel {
    cells: number;
    /** Realized representative size; smaller is finer. */
    size: number;
    sizeDefinition: MeshSizeDefinition;
    value: number;
    unit?: string;
    refinement?: MeshRefinementKind;
}

/** Tuning for the standard three-grid method. */
export interface MeshConvergenceOptions {
    /** Standard GCI safety factor; defaults to 1.25. */
    safetyFactor?: number;
    /** Allowed relative difference between r21 and r32; defaults to 0.05. */
    ratioTolerance?: number;
    /** Allowed deviation of the asymptotic ratio from one; defaults to 0.1. */
    asymptoticTolerance?: number;
    /** Initial observed-order guess; defaults to 2. */
    initialOrder?: number;
    /** Maximum fixed-point iterations; defaults to 100. */
    maxIterations?: number;
    /** Fixed-point stop tolerance; defaults to 1e-6. */
    orderTolerance?: number;
    /** Values at or below this magnitude (relative to the largest level) are near zero. */
    zeroTolerance?: number;
}

/** Classification of one three-grid study. */
export type MeshConvergenceClassification =
    'converging' | 'oscillatory' | 'divergent' | 'unequal-ratios' | 'duplicate-resolution' | 'unavailable';

/** Raw values retained even when no uncertainty estimate is supported. */
export interface MeshConvergenceRaw {
    levels: { cells: number; size: number; value: number; unit?: string }[];
    differences?: { fineMedium: number; mediumCoarse: number };
    ratios?: { fineMedium: number; mediumCoarse: number };
    relativeChange?: number;
    absoluteFineValue?: number;
}

/** Result of one three-grid GCI analysis. */
export interface MeshConvergenceResult {
    classification: MeshConvergenceClassification;
    /** Bounded explanation when the estimate is unsupported or qualified. */
    reason?: string;
    safetyFactor: number;
    raw: MeshConvergenceRaw;
    observedOrder?: number;
    iterativeConvergence: boolean;
    iterations: number;
    extrapolatedValue?: number;
    /** Fine-grid relative uncertainty as a fraction, not a percentage. */
    gciFine?: number;
    gciMedium?: number;
    asymptoticRatio?: number;
    asymptoticInRange?: boolean;
    unit?: string;
}

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function fmt(value: number): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    return Number(value.toPrecision(6)).toString();
}

function unavailable(
    raw: MeshConvergenceRaw,
    safetyFactor: number,
    reason: string,
    classification: MeshConvergenceClassification = 'unavailable'
): MeshConvergenceResult {
    return { classification, reason, safetyFactor, raw, iterativeConvergence: false, iterations: 0 };
}

function sameDefinition(left: MeshSizeDefinition, right: MeshSizeDefinition): boolean {
    return (
        left.kind === right.kind && left.dimensionality === right.dimensionality && left.unit === right.unit && left.source === right.source
    );
}

/**
 * Compare exactly three realized grid levels.
 *
 * The levels may be supplied in any order. Duplicate realized sizes, duplicate
 * cell counts, incompatible size definitions, mixed units, non-uniform
 * refinement, unequal ratios, and oscillatory or divergent changes return a
 * bounded classification with the raw values intact.
 */
export function computeMeshConvergence(
    levels: readonly MeshConvergenceLevel[],
    options: MeshConvergenceOptions = {}
): MeshConvergenceResult {
    const safetyFactor = options.safetyFactor ?? 1.25;
    const ratioTolerance = options.ratioTolerance ?? 0.05;
    const asymptoticTolerance = options.asymptoticTolerance ?? 0.1;
    const initialOrder = options.initialOrder ?? 2;
    const maxIterations = Math.max(1, Math.floor(options.maxIterations ?? 100));
    const orderTolerance = options.orderTolerance ?? 1e-6;
    const zeroTolerance = options.zeroTolerance ?? 1e-12;
    const sorted = [...(levels ?? [])].sort((left, right) => left.size - right.size);
    const raw: MeshConvergenceRaw = {
        levels: sorted.map((level) => ({
            cells: level.cells,
            size: level.size,
            value: level.value,
            ...(level.unit === undefined ? {} : { unit: level.unit })
        }))
    };
    if (sorted.length !== 3) {
        return unavailable(raw, safetyFactor, 'Mesh convergence needs exactly three realized refinement levels.');
    }
    if (!finite(safetyFactor) || safetyFactor <= 0) {
        return unavailable(raw, safetyFactor, 'The GCI safety factor must be a positive finite number.');
    }
    if (
        sorted.some(
            (level) => !level || !finite(level.size) || level.size <= 0 || !finite(level.cells) || level.cells <= 0 || !finite(level.value)
        )
    ) {
        return unavailable(raw, safetyFactor, 'Every level needs a positive realized size and cell count and a finite measured value.');
    }
    if (
        !sameDefinition(sorted[0].sizeDefinition, sorted[1].sizeDefinition) ||
        !sameDefinition(sorted[0].sizeDefinition, sorted[2].sizeDefinition)
    ) {
        return unavailable(raw, safetyFactor, 'The three levels use different mesh-size definitions or sources.');
    }
    const units = new Set(sorted.map((level) => level.unit ?? ''));
    if (units.size > 1) {
        return unavailable(raw, safetyFactor, 'The three measured values use different units or sampling identities.');
    }
    const unit = sorted[0].unit;
    if (sorted.some((level) => (level.refinement ?? 'uniform') !== 'uniform')) {
        return unavailable(
            raw,
            safetyFactor,
            'GCI requires one uniformly refined mesh family; strongly anisotropic or independently refined regional meshes use a separate method.'
        );
    }
    const sizeEqual = (left: number, right: number) => Math.abs(left - right) <= 1e-12 * Math.max(left, right);
    if (
        sizeEqual(sorted[0].size, sorted[1].size) ||
        sizeEqual(sorted[1].size, sorted[2].size) ||
        new Set(sorted.map((level) => level.cells)).size < 3
    ) {
        return unavailable(
            raw,
            safetyFactor,
            'Two levels resolved to the same realized grid size or cell count; refine one level before estimating convergence.',
            'duplicate-resolution'
        );
    }

    const [fine, medium, coarse] = sorted;
    const r21 = medium.size / fine.size;
    const r32 = coarse.size / medium.size;
    const epsilon21 = medium.value - fine.value;
    const epsilon32 = coarse.value - medium.value;
    raw.ratios = { fineMedium: r21, mediumCoarse: r32 };
    raw.differences = { fineMedium: epsilon21, mediumCoarse: epsilon32 };
    raw.relativeChange = Math.abs(epsilon21) / Math.max(1e-300, Math.abs(fine.value));
    raw.absoluteFineValue = fine.value;

    if (!(r21 > 1) || !(r32 > 1)) {
        return unavailable(raw, safetyFactor, 'Refinement ratios must be greater than one after ordering by realized size.');
    }
    if (Math.abs(r21 - r32) > ratioTolerance * ((r21 + r32) / 2)) {
        return unavailable(
            raw,
            safetyFactor,
            'Refinement ratios differ by more than ' + fmt(ratioTolerance * 100) + '%; GCI expects a constant-ratio mesh family.',
            'unequal-ratios'
        );
    }
    const scale = Math.max(1, Math.abs(fine.value), Math.abs(medium.value), Math.abs(coarse.value));
    if (Math.abs(fine.value) <= zeroTolerance * scale) {
        return unavailable(raw, safetyFactor, 'The finest value is zero or too close to zero for a relative GCI estimate.');
    }
    if (epsilon21 === 0 && epsilon32 === 0) {
        return {
            classification: 'converging',
            reason: 'All three levels agree exactly; the discretization change is zero and the observed order is indeterminate.',
            safetyFactor,
            raw,
            iterativeConvergence: true,
            iterations: 0,
            extrapolatedValue: fine.value,
            gciFine: 0,
            ...(unit === undefined ? {} : { unit })
        };
    }
    if (epsilon21 === 0 || epsilon32 === 0) {
        return unavailable(raw, safetyFactor, 'One refinement pair shows no change while the other does; the observed order is undefined.');
    }
    if (epsilon21 * epsilon32 < 0) {
        return unavailable(raw, safetyFactor, 'Successive changes alternate sign, so the study is oscillatory.', 'oscillatory');
    }
    if (Math.abs(epsilon21) >= Math.abs(epsilon32)) {
        return unavailable(raw, safetyFactor, 'Refining the mesh increases the change, so the study is divergent.', 'divergent');
    }

    const sign = Math.sign(epsilon32 / epsilon21);
    let order = initialOrder;
    let converged = false;
    let iterations = 0;
    for (let iteration = 0; iteration < maxIterations; iteration++) {
        const first = Math.pow(r21, order) - sign;
        const second = Math.pow(r32, order) - sign;
        if (!(first > 0) || !(second > 0)) {
            break;
        }
        const next = Math.abs(Math.log(Math.abs(epsilon32 / epsilon21)) + Math.log(first / second)) / Math.log(r21);
        iterations = iteration + 1;
        if (!Number.isFinite(next)) {
            break;
        }
        if (Math.abs(next - order) <= orderTolerance) {
            order = next;
            converged = true;
            break;
        }
        order = next;
    }
    if (!converged || !(order > 0)) {
        return unavailable(raw, safetyFactor, 'The observed-order iteration did not converge to a positive order.', 'divergent');
    }

    const ratioPower = Math.pow(r21, order);
    if (!(ratioPower > 1)) {
        return unavailable(raw, safetyFactor, 'The observed order does not produce a valid Richardson extrapolation.', 'divergent');
    }
    const extrapolatedValue = (ratioPower * fine.value - medium.value) / (ratioPower - 1);
    const gciFine = (safetyFactor * Math.abs((medium.value - fine.value) / fine.value)) / (ratioPower - 1);
    const mediumPower = Math.pow(r32, order);
    const gciMedium =
        mediumPower > 1 && medium.value !== 0
            ? (safetyFactor * Math.abs((coarse.value - medium.value) / medium.value)) / (mediumPower - 1)
            : undefined;
    const asymptoticRatio = gciMedium !== undefined && gciMedium > 0 ? (gciFine * ratioPower) / gciMedium : undefined;
    const asymptoticInRange =
        asymptoticRatio !== undefined && Number.isFinite(asymptoticRatio)
            ? Math.abs(asymptoticRatio - 1) <= asymptoticTolerance
            : undefined;
    return {
        classification: 'converging',
        ...(asymptoticInRange === false
            ? { reason: 'The paired GCI values are outside the asymptotic range at the requested tolerance.' }
            : {}),
        safetyFactor,
        raw,
        observedOrder: order,
        iterativeConvergence: converged,
        iterations,
        extrapolatedValue,
        gciFine,
        ...(gciMedium === undefined ? {} : { gciMedium }),
        ...(asymptoticRatio === undefined ? {} : { asymptoticRatio }),
        ...(asymptoticInRange === undefined ? {} : { asymptoticInRange }),
        ...(unit === undefined ? {} : { unit })
    };
}

/** One measured sweep variant offered to the mesh-convergence study. */
export interface MeshConvergenceStudyRow extends Pick<SweepVerificationRow, 'index' | 'runId' | 'timeId' | 'unit' | 'detail'> {
    /** Measured scalar, selected from the verification row's values. */
    measured: number;
    /** Sweep parameter value of the variant, for display and provenance. */
    sweepValue?: number;
    /** Realized cell count from the checked mesh. */
    cells?: number;
    /** Realized size when a measured size definition is available. */
    meshSize?: { value: number; unit: string; source: string; kind: MeshSizeDefinition['kind']; dimensionality: 1 | 2 | 3 };
    /** Refinement family; regional or directional families are not eligible. */
    meshKind?: MeshRefinementKind;
    /** Fixed time step used by the variant, in seconds. */
    timeStep?: number;
    /** Sampling identity such as `sample-position` or a point-probe id. */
    sampling?: string;
    /** Region or field identity that must agree across variants. */
    region?: string;
    /** Geometry or mesh-revision fingerprint that must agree across variants. */
    geometry?: string;
    /** Remaining solver-setting fingerprint that must agree. */
    settings?: string;
}

/** Options for {@link meshConvergenceStudy}. */
export interface MeshConvergenceStudyOptions {
    /** Exact write all three variants must share. */
    timeId: string;
    /** Quantity label shown in the evidence. */
    quantity: string;
    unit?: string;
    /** Required sampling identity when the rows record one. */
    sampling?: string;
    /** Required region identity when the rows record one. */
    region?: string;
    /** Definition used when rows only carry realized cell counts. */
    sizeDefinition?: MeshSizeDefinition;
    /** Declared fixed time step and an optional justification for a varying step. */
    timeStep?: { value: number; unit: 's'; justification?: string };
    safetyFactor?: number;
    ratioTolerance?: number;
    asymptoticTolerance?: number;
}

/** One reason an offered study cannot be analyzed or is qualified. */
export interface MeshConvergenceStudyReason {
    code:
        | 'not-spatial-sweep'
        | 'not-three-refinements'
        | 'incomplete-variants'
        | 'missing-value'
        | 'write-mismatch'
        | 'duplicate-run'
        | 'missing-realized-size'
        | 'incompatible-size-definition'
        | 'incompatible-units'
        | 'incompatible-sampling'
        | 'incompatible-geometry'
        | 'incompatible-settings'
        | 'time-step-unverified'
        | 'time-step-varies'
        | 'duplicate-resolution';
    message: string;
}

/** Result of the sweep-level eligibility and GCI analysis. */
export interface MeshConvergenceStudyResult {
    eligible: boolean;
    reasons: MeshConvergenceStudyReason[];
    sweepId: string;
    runIds: readonly string[];
    parameter: string;
    quantity: string;
    writeId: string;
    unit?: string;
    /** Realized levels ordered fine, medium, coarse when all sizes are known. */
    levels: MeshConvergenceLevel[];
    result?: MeshConvergenceResult;
}

/**
 * Integrate a saved mesh-refinement sweep with three measured rows.
 *
 * Eligibility requires the spatial `meshRefinement` parameter, three distinct
 * successful variants with distinct runs, one exact common write, compatible
 * units, sampling, and settings, realized sizes from the checked meshes, and a
 * fixed or explicitly justified time step. The analysis still returns the
 * three-grid classification when the values themselves are oscillatory or
 * divergent; such a study is eligible but its estimate is unsupported.
 */
export function meshConvergenceStudy(
    savedSweep: SavedFfnSweep | undefined,
    rows: readonly MeshConvergenceStudyRow[],
    options: MeshConvergenceStudyOptions
): MeshConvergenceStudyResult {
    const reasons: MeshConvergenceStudyReason[] = [];
    const result: MeshConvergenceStudyResult = {
        eligible: false,
        reasons,
        sweepId: savedSweep?.id ?? '',
        runIds: rows.flatMap(({ runId }) => (runId === undefined ? [] : [runId])),
        parameter: savedSweep?.parameter ?? '',
        quantity: options.quantity,
        writeId: options.timeId,
        ...(options.unit === undefined ? {} : { unit: options.unit }),
        levels: []
    };
    const reason = (code: MeshConvergenceStudyReason['code'], message: string): void => {
        reasons.push({ code, message });
    };
    if (!savedSweep) {
        reason('not-spatial-sweep', 'Choose a saved mesh-refinement sweep.');
        return result;
    }
    if (savedSweep.parameter !== 'meshRefinement') {
        reason('not-spatial-sweep', 'Mesh convergence is available for spatial mesh-refinement sweeps, not time-step studies.');
        return result;
    }
    if (savedSweep.verification && savedSweep.verification.timeId !== options.timeId) {
        reason(
            'write-mismatch',
            'The saved verification is pinned to write ' + savedSweep.verification.timeId + ', not ' + options.timeId + '.'
        );
    }
    if (!Array.isArray(rows) || rows.length !== 3) {
        reason('not-three-refinements', 'Mesh convergence requires exactly three comparable refinements.');
        return result;
    }
    const indices = new Set(rows.map((row) => row.index));
    if (indices.size !== 3 || rows.some((row) => !savedSweep.variants.some((variant) => variant.index === row.index))) {
        reason('not-three-refinements', 'Each of the three refinements must identify a different saved variant.');
        return result;
    }
    for (const row of rows) {
        const variant = savedSweep.variants.find((entry) => entry.index === row.index);
        const attempt = variant?.attempts.length ? variant.attempts[variant.attempts.length - 1] : undefined;
        if (!attempt || attempt.status !== 'succeeded' || (row.runId !== undefined && attempt.runId !== row.runId)) {
            reason('incomplete-variants', 'Variant ' + row.index + ' has no successful latest attempt matching the measured run.');
        }
        if (row.timeId !== options.timeId) {
            reason('write-mismatch', 'Variant ' + row.index + ' was measured at write ' + row.timeId + ', not ' + options.timeId + '.');
        }
        if (!finite(row.measured)) {
            reason('missing-value', 'Variant ' + row.index + ' has no finite measured value.');
        }
        if (!row.cells || !finite(row.cells) || row.cells <= 0) {
            reason('missing-realized-size', 'Variant ' + row.index + ' has no positive realized cell count from the checked mesh.');
        }
        if (row.meshSize && (!finite(row.meshSize.value) || row.meshSize.value <= 0)) {
            reason('missing-realized-size', 'Variant ' + row.index + ' has an invalid measured mesh size.');
        }
    }
    if (new Set(rows.map((row) => row.runId)).size !== 3 || rows.some((row) => row.runId === undefined)) {
        reason('duplicate-run', 'The three refinements must come from three distinct saved attempts.');
    }
    const units = new Set(rows.map((row) => row.unit ?? ''));
    if (units.size > 1 || (options.unit !== undefined && rows.some((row) => (row.unit ?? '') !== options.unit))) {
        reason('incompatible-units', 'The measured values do not share the selected unit.');
    }
    if (options.sampling !== undefined && rows.some((row) => (row.sampling ?? '') !== options.sampling)) {
        reason('incompatible-sampling', 'The three variants use different sampling definitions.');
    }
    if (options.region !== undefined && rows.some((row) => (row.region ?? '') !== options.region)) {
        reason('incompatible-sampling', 'The three variants use different regions or fields.');
    }
    const geometries = new Set(rows.map((row) => row.geometry ?? ''));
    if (geometries.size > 1) {
        reason('incompatible-geometry', 'The three variants use different geometry or mesh revisions.');
    }
    const settings = new Set(rows.map((row) => row.settings ?? ''));
    if (settings.size > 1) {
        reason('incompatible-settings', 'The three variants changed solver settings other than the mesh.');
    }
    if (rows.some((row) => (row.meshKind ?? 'uniform') !== 'uniform')) {
        reason(
            'incompatible-size-definition',
            'Strongly anisotropic or independently refined regional meshes use a separate convergence method.'
        );
    }

    const declared = options.timeStep;
    const rawSteps = rows.map((row) => row.timeStep);
    const steps = rawSteps.filter((step): step is number => finite(step));
    const stepVariation =
        steps.length === 3 ? Math.max(...steps) - Math.min(...steps) : rawSteps.every((step) => finite(step)) ? 0 : undefined;
    if (stepVariation !== undefined && stepVariation > 1e-12) {
        if (!declared?.justification || declared.justification.trim().length === 0) {
            reason(
                'time-step-varies',
                'The time step varies across the study; record a fixed step or justify the temporal error separately.'
            );
        }
    } else if (steps.length === 3 && declared !== undefined) {
        if (!steps.every((step) => Math.abs(step - declared.value) <= 1e-12 * Math.max(1, Math.abs(declared.value)))) {
            reason('time-step-varies', 'The declared time step does not match the variants.');
        }
    } else if (steps.length !== 3 && declared === undefined) {
        reason('time-step-unverified', 'Record the fixed time step used by the three refinements.');
    }

    const definitions = rows.map((row) =>
        row.meshSize
            ? {
                  kind: row.meshSize.kind,
                  dimensionality: row.meshSize.dimensionality,
                  unit: row.meshSize.unit as MeshSizeDefinition['unit'],
                  source: row.meshSize.source
              }
            : (options.sizeDefinition ?? {
                  kind: 'cell-count' as const,
                  dimensionality: 3 as const,
                  unit: '1' as const,
                  source: 'realized cell count'
              })
    );
    const mixedSizes = rows.some((row) => row.meshSize !== undefined) && rows.some((row) => row.meshSize === undefined);
    if (mixedSizes) {
        reason('incompatible-size-definition', 'All three variants must use the same measured or derived mesh-size definition.');
    } else if (!sameDefinition(definitions[0], definitions[1]) || !sameDefinition(definitions[0], definitions[2])) {
        reason('incompatible-size-definition', 'The three variants use different mesh-size definitions or sources.');
    }
    const levels: MeshConvergenceLevel[] = rows.map((row, index) => {
        const definition = definitions[index];
        const size = row.meshSize ? row.meshSize.value : (row.cells as number) ** (-1 / definition.dimensionality);
        return {
            cells: row.cells ?? 0,
            size,
            sizeDefinition: definition,
            value: row.measured,
            ...(row.unit === undefined ? {} : { unit: row.unit }),
            refinement: row.meshKind ?? 'uniform'
        };
    });
    result.levels = [...levels].sort((left, right) => left.size - right.size);
    if (reasons.length > 0) {
        return result;
    }
    const analysis = computeMeshConvergence(levels, {
        ...(options.safetyFactor === undefined ? {} : { safetyFactor: options.safetyFactor }),
        ...(options.ratioTolerance === undefined ? {} : { ratioTolerance: options.ratioTolerance }),
        ...(options.asymptoticTolerance === undefined ? {} : { asymptoticTolerance: options.asymptoticTolerance })
    });
    result.result = analysis;
    if (analysis.classification === 'duplicate-resolution') {
        reason('duplicate-resolution', analysis.reason ?? 'Two variants resolved to the same realized grid size.');
        return result;
    }
    result.eligible = true;
    return result;
}

/** Human label for a classification. */
export function meshConvergenceLabel(classification: MeshConvergenceClassification): string {
    switch (classification) {
        case 'converging':
            return 'Converging';
        case 'oscillatory':
            return 'Oscillatory';
        case 'divergent':
            return 'Divergent';
        case 'unequal-ratios':
            return 'Unequal refinement ratios';
        case 'duplicate-resolution':
            return 'Duplicate resolution';
        case 'unavailable':
            return 'Unavailable';
    }
}

/** Tone for a classification badge. */
export function meshConvergenceTone(classification: MeshConvergenceClassification): 'ok' | 'warning' | 'error' | 'muted' {
    switch (classification) {
        case 'converging':
            return 'ok';
        case 'unequal-ratios':
        case 'duplicate-resolution':
            return 'warning';
        case 'oscillatory':
        case 'divergent':
            return 'error';
        case 'unavailable':
            return 'muted';
    }
}

/** Fine-grid GCI as a percentage with fixed precision. */
export function formatGciPercent(value: number | undefined): string {
    return value === undefined ? '—' : (value * 100).toFixed(value < 1e-4 ? 6 : 4) + '%';
}

/**
 * Convert one eligible sweep analysis into report evidence.
 *
 * The raw levels and ratios are retained even when the classification is
 * oscillatory, divergent, or unavailable; the report never drops the values
 * that led to the conclusion.
 */
export function meshConvergenceReportEvidence(study: MeshConvergenceStudyResult): OpenFOAMReportMeshConvergence | undefined {
    if (!study.result) {
        return undefined;
    }
    const labels = ['Fine', 'Medium', 'Coarse'];
    return {
        study: 'Three-grid GCI',
        quantity: study.quantity,
        ...(study.unit === undefined ? {} : { unit: study.unit }),
        writeId: study.writeId,
        classification: study.result.classification,
        ...(study.result.reason === undefined ? {} : { reason: study.result.reason }),
        safetyFactor: study.result.safetyFactor,
        ...(study.result.observedOrder === undefined ? {} : { observedOrder: study.result.observedOrder }),
        ...(study.result.extrapolatedValue === undefined ? {} : { extrapolatedValue: study.result.extrapolatedValue }),
        ...(study.result.gciFine === undefined ? {} : { gciFine: study.result.gciFine }),
        ...(study.result.asymptoticRatio === undefined ? {} : { asymptoticRatio: study.result.asymptoticRatio }),
        ...(study.result.asymptoticInRange === undefined ? {} : { asymptoticInRange: study.result.asymptoticInRange }),
        levels: study.levels.map((level, index) => ({
            label: labels[index] ?? 'Level ' + (index + 1),
            cells: level.cells,
            size: level.size,
            sizeUnit: level.sizeDefinition.unit,
            value: level.value,
            ...(level.unit === undefined ? {} : { unit: level.unit })
        })),
        ...(study.result.raw.ratios === undefined
            ? {}
            : { ratios: { fineMedium: study.result.raw.ratios.fineMedium, mediumCoarse: study.result.raw.ratios.mediumCoarse } }),
        ...(study.result.raw.differences === undefined
            ? {}
            : {
                  differences: {
                      fineMedium: study.result.raw.differences.fineMedium,
                      mediumCoarse: study.result.raw.differences.mediumCoarse
                  }
              })
    };
}
