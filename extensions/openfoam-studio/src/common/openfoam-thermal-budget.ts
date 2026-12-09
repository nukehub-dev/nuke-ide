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
 * Typed heat-rate budget for heated and conjugate OpenFOAM attempts.
 *
 * Terms are signed contributions to a balance: external boundary heat is
 * positive into the region, a paired interface contributes once to a
 * whole-case balance, volumetric source power is positive, and the storage
 * term is `−dU/dt` so that a complete balance sums to zero. An instantaneous
 * read and a time-window balance carry separate labels. Missing coverage,
 * ambiguous write aliases, incompatible units, and physical zero are explicit
 * states rather than silent zeros.
 *
 * @module openfoam-studio/common
 */

import type { OpenFOAMExactWrite } from './openfoam-evidence';
import type { OpenFOAMReportGap, OpenFOAMReportThermalBudget } from './openfoam-benchmark';
import { stableStringify } from './openfoam-benchmark';

/** Current thermal budget schema. */
export const OPENFOAM_THERMAL_BUDGET_VERSION = 1;

/** Absolute floor applied to a whole-case or regional heat balance, in watts. */
export const OPENFOAM_THERMAL_BUDGET_ABSOLUTE_FLOOR_W = 1;

/** Default relative tolerance of the reference contribution. */
export const OPENFOAM_THERMAL_BUDGET_RELATIVE_TOLERANCE = 0.005;

/** Term kind in a heat budget. */
export type OpenFOAMThermalBudgetTermKind = 'external-boundary' | 'interface' | 'volumetric-source' | 'storage';

/** Explicit availability of one term. */
export type OpenFOAMThermalBudgetTermState = 'available' | 'zero' | 'unavailable';

/** One typed heat-budget term. */
export interface OpenFOAMThermalBudgetTerm {
    id: string;
    kind: OpenFOAMThermalBudgetTermKind;
    label: string;
    region?: string;
    patch?: string;
    /** Rate terms are W; inventory evidence may be J. */
    quantity: 'heatRate' | 'energy';
    /** Signed contribution; undefined only when unavailable. */
    value?: number;
    unit: 'W' | 'J';
    state: OpenFOAMThermalBudgetTermState;
    signConvention: string;
    /** Exact read for an instantaneous term. */
    write?: OpenFOAMExactWrite;
    /** Compatible inventory window for a storage term. */
    window?: { from: OpenFOAMExactWrite; to: OpenFOAMExactWrite };
    source: string;
    /** Interface sides that share a pair id are counted once for a whole case. */
    pairId?: string;
    detail?: string;
}

/** One boundary measurement supplied to the budget. */
export interface OpenFOAMThermalBoundaryMeasurement {
    region: string;
    patch: string;
    role: 'external' | 'interface' | 'insulated';
    /** Positive into the region. */
    valueW?: number;
    unit: 'W';
    write?: OpenFOAMExactWrite;
    source: string;
    detail?: string;
    /** Required for interface terms so the two sides can be paired. */
    pairId?: string;
}

/** One volumetric-source measurement supplied to the budget. */
export interface OpenFOAMThermalSourceMeasurement {
    region?: string;
    state: 'available' | 'zero' | 'unavailable';
    valueW?: number;
    unit: 'W';
    method?: string;
    source?: string;
    detail?: string;
    write?: OpenFOAMExactWrite;
}

/** One pair of compatible inventory writes. */
export interface OpenFOAMThermalInventoryMeasurement {
    region?: string;
    from: { write: OpenFOAMExactWrite; energyJ: number; method: string; source: string };
    to: { write: OpenFOAMExactWrite; energyJ: number; method: string; source: string };
}

/** Raw attempt-owned measurements from which a budget can be built. */
export interface OpenFOAMThermalBudgetMeasurement {
    write?: OpenFOAMExactWrite;
    boundaries: readonly OpenFOAMThermalBoundaryMeasurement[];
    sources?: readonly OpenFOAMThermalSourceMeasurement[];
    inventories?: readonly OpenFOAMThermalInventoryMeasurement[];
    inventoryGaps?: readonly { region: string; detail: string }[];
    reference?: Readonly<Record<string, number>>;
}

/** Combine one backend measurement with a caller-selected scope and evaluation. */
export function thermalBudgetRequestFromMeasurement(
    measurement: OpenFOAMThermalBudgetMeasurement,
    scope: OpenFOAMThermalBudgetScope,
    evaluation: OpenFOAMThermalBudgetEvaluation,
    tolerance?: OpenFOAMThermalBudgetRequest['tolerance'],
    source?: string
): OpenFOAMThermalBudgetRequest {
    return {
        scope,
        evaluation,
        boundaries: measurement.boundaries,
        ...(measurement.write === undefined ? {} : { measuredWrite: measurement.write }),
        ...(measurement.sources === undefined ? {} : { sources: measurement.sources }),
        ...(measurement.inventories === undefined ? {} : { inventories: measurement.inventories }),
        ...(measurement.inventoryGaps === undefined ? {} : { inventoryGaps: measurement.inventoryGaps }),
        ...(tolerance === undefined ? {} : { tolerance }),
        ...(source === undefined ? {} : { source })
    };
}

/** Scope of one budget evaluation. */
export interface OpenFOAMThermalBudgetScope {
    kind: 'whole-case' | 'region';
    /** Required for a region scope. */
    region?: string;
    /** Regions represented by the case. */
    regions: readonly string[];
}

/** Evaluation time label. An instant read never includes storage. */
export type OpenFOAMThermalBudgetEvaluation =
    { mode: 'instant'; write: OpenFOAMExactWrite } | { mode: 'window'; from: OpenFOAMExactWrite; to: OpenFOAMExactWrite };

/** One heat-budget request built from attempt-owned measurements. */
export interface OpenFOAMThermalBudgetRequest {
    scope: OpenFOAMThermalBudgetScope;
    evaluation: OpenFOAMThermalBudgetEvaluation;
    measuredWrite?: OpenFOAMExactWrite;
    boundaries: readonly OpenFOAMThermalBoundaryMeasurement[];
    sources?: readonly OpenFOAMThermalSourceMeasurement[];
    inventories?: readonly OpenFOAMThermalInventoryMeasurement[];
    inventoryGaps?: OpenFOAMThermalBudgetMeasurement['inventoryGaps'];
    tolerance?: { absoluteWatts?: number; relativeFraction?: number };
    /** Label of the reading path, such as `sampleCase` or `wallHeatFlux reports`. */
    source?: string;
}

/** A counted or reported term in the evaluated budget. */
export interface OpenFOAMThermalBudgetTermSummary extends OpenFOAMThermalBudgetTerm {
    counted: boolean;
}

/** One named coverage gap. */
export interface OpenFOAMThermalBudgetGap {
    id: string;
    label: string;
    detail: string;
    /** True when this gap prevents a complete residual. */
    blocksResidual: boolean;
}

/** Inventory energy evidence, only when its integration method is identified. */
export interface OpenFOAMThermalBudgetInventoryEvidence {
    state: 'available' | 'unavailable';
    fromJ?: number;
    toJ?: number;
    deltaJ?: number;
    method?: string;
    detail: string;
}

/** Evaluated totals. */
export interface OpenFOAMThermalBudgetTotals {
    contributionsW: {
        state: 'available' | 'unavailable';
        valueW?: number;
        /** Sum of counted terms even when a gap makes the total incomplete. */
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
    inventoryJ?: OpenFOAMThermalBudgetInventoryEvidence;
    residualW: {
        state: 'available' | 'unavailable';
        valueW?: number;
        toleranceW?: number;
        referenceW?: number;
        verdict: 'passed' | 'failed' | 'unavailable';
        detail: string;
    };
}

/** Stable evaluated heat budget. */
export interface OpenFOAMThermalBudget {
    version: typeof OPENFOAM_THERMAL_BUDGET_VERSION;
    scope: OpenFOAMThermalBudgetScope;
    evaluation: {
        mode: 'instant' | 'window';
        label: string;
        write?: OpenFOAMExactWrite;
        from?: OpenFOAMExactWrite;
        to?: OpenFOAMExactWrite;
    };
    terms: OpenFOAMThermalBudgetTermSummary[];
    totals: OpenFOAMThermalBudgetTotals;
    gaps: OpenFOAMThermalBudgetGap[];
    source?: string;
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

function termState(value: number): OpenFOAMThermalBudgetTermState {
    return value === 0 ? 'zero' : 'available';
}

function inScope(request: OpenFOAMThermalBudgetRequest, region: string | undefined): boolean {
    if (request.scope.kind === 'whole-case') {
        return region === undefined || request.scope.regions.includes(region);
    }
    return region === request.scope.region;
}

function resolvedTolerance(request: OpenFOAMThermalBudgetRequest, reference: number): number {
    const floor =
        finite(request.tolerance?.absoluteWatts) && request.tolerance.absoluteWatts >= 0
            ? request.tolerance.absoluteWatts
            : OPENFOAM_THERMAL_BUDGET_ABSOLUTE_FLOOR_W;
    const relative =
        finite(request.tolerance?.relativeFraction) && request.tolerance.relativeFraction >= 0
            ? request.tolerance.relativeFraction
            : OPENFOAM_THERMAL_BUDGET_RELATIVE_TOLERANCE;
    return Math.max(floor, reference > 0 ? relative * reference : 0);
}

function evaluationLabel(evaluation: OpenFOAMThermalBudgetEvaluation): string {
    if (evaluation.mode === 'instant') {
        return (
            'Instantaneous read at write ' +
            evaluation.write.id +
            ' (' +
            fmt(evaluation.write.value) +
            ' ' +
            evaluation.write.unit +
            '; storage excluded)'
        );
    }
    return (
        'Time-window balance from write ' +
        evaluation.from.id +
        ' to ' +
        evaluation.to.id +
        ' (' +
        fmt(evaluation.from.value) +
        ' → ' +
        fmt(evaluation.to.value) +
        ' ' +
        evaluation.to.unit +
        ')'
    );
}

function boundaryTerm(measurement: OpenFOAMThermalBoundaryMeasurement, index: number): OpenFOAMThermalBudgetTermSummary {
    const external = measurement.role === 'external';
    const insulated = measurement.role === 'insulated';
    const value = measurement.valueW;
    const usable = measurement.unit === 'W' && finite(value);
    return {
        id: 'boundary:' + measurement.region + ':' + measurement.patch + ':' + index,
        kind: external || insulated ? 'external-boundary' : 'interface',
        label:
            (insulated ? 'Insulated boundary ' : external ? 'External boundary ' : 'Interface side ') +
            measurement.region +
            ' / ' +
            measurement.patch,
        region: measurement.region,
        patch: measurement.patch,
        quantity: 'heatRate',
        ...(usable ? { value } : {}),
        unit: 'W',
        state: usable ? termState(value) : 'unavailable',
        signConvention: 'positive into the region',
        ...(measurement.write === undefined ? {} : { write: measurement.write }),
        source: measurement.source,
        ...(measurement.role === 'interface' && measurement.pairId !== undefined ? { pairId: measurement.pairId } : {}),
        ...(measurement.role === 'interface' && measurement.pairId === undefined
            ? { detail: 'The interface side has no pair id; a whole-case balance cannot count it once.' }
            : {}),
        detail: measurement.detail ?? (!usable ? 'No finite heat rate in watts was supplied for this boundary.' : undefined),
        counted: true
    };
}

function pairTerm(pairId: string, sides: readonly OpenFOAMThermalBudgetTermSummary[]): OpenFOAMThermalBudgetTermSummary {
    const usable = sides.filter((side) => side.state !== 'unavailable' && finite(side.value));
    const value = usable.reduce((sum, side) => sum + (side.value ?? 0), 0);
    const complete = sides.length === 2 && usable.length === 2;
    const detail = complete
        ? 'Both interface sides are present; the pair is counted once for the whole case and cancels the internal transfer.'
        : 'Both interface sides are required to count this internal transfer once.';
    return {
        id: 'interface-pair:' + pairId,
        kind: 'interface',
        label: 'Paired interface ' + pairId,
        quantity: 'heatRate',
        ...(complete ? { value, state: termState(value) } : { state: 'unavailable' as const }),
        unit: 'W',
        signConvention: 'whole-case internal transfer; paired sides cancel',
        source: sides.map((side) => side.source).join(' · '),
        pairId,
        detail: complete && Math.abs(value) > 1e-6 ? detail + ' The sides sum to ' + fmt(value) + ' W.' : detail,
        counted: complete
    };
}

function storageTerm(
    request: OpenFOAMThermalBudgetRequest,
    gaps: OpenFOAMThermalBudgetGap[]
): { term?: OpenFOAMThermalBudgetTermSummary; inventory?: OpenFOAMThermalBudgetInventoryEvidence } {
    if (request.evaluation.mode !== 'window') {
        return {};
    }
    const { from, to } = request.evaluation;
    for (const gap of request.inventoryGaps ?? []) {
        if (inScope(request, gap.region)) {
            gaps.push({ id: 'storage:' + gap.region, label: 'Storage in ' + gap.region, detail: gap.detail, blocksResidual: true });
        }
    }
    const inventories = (request.inventories ?? []).filter((entry) => inScope(request, entry.region));
    if (inventories.length === 0) {
        gaps.push({
            id: 'storage',
            label: 'Storage rate',
            detail: 'Storage needs two compatible inventory writes at a positive physical interval.',
            blocksResidual: true
        });
        return { inventory: { state: 'unavailable', detail: 'No compatible inventory pair was supplied.' } };
    }
    if (from.unit !== to.unit || !finite(from.value) || !finite(to.value)) {
        return {
            inventory: { state: 'unavailable', detail: 'The inventory writes use incompatible time units or non-finite values.' }
        };
    }
    if (from.id === to.id || from.value === to.value) {
        gaps.push({
            id: 'storage-alias',
            label: 'Storage window',
            detail: 'The two inventory writes resolve to the same written time; the interval is ambiguous.',
            blocksResidual: true
        });
        return { inventory: { state: 'unavailable', detail: 'The inventory writes are the same time alias.' } };
    }
    const incompatible = inventories.some(
        (entry) =>
            entry.from.write.id !== from.id ||
            entry.to.write.id !== to.id ||
            entry.from.write.value !== from.value ||
            entry.to.write.value !== to.value
    );
    if (incompatible) {
        gaps.push({
            id: 'storage-write',
            label: 'Storage window',
            detail: 'The supplied inventory writes do not match the evaluated window.',
            blocksResidual: true
        });
        return { inventory: { state: 'unavailable', detail: 'The inventory writes are incompatible with the evaluated window.' } };
    }
    const covered = inventories.map((entry) => entry.region ?? 'case');
    if (new Set(covered).size !== inventories.length) {
        gaps.push({
            id: 'storage-duplicate',
            label: 'Storage coverage',
            detail: 'More than one inventory pair covers the same region; the storage term is ambiguous.',
            blocksResidual: true
        });
        return { inventory: { state: 'unavailable', detail: 'Duplicate inventory coverage for one region.' } };
    }
    if (request.scope.kind === 'whole-case' && !covered.includes('case')) {
        const missingRegions = request.scope.regions.filter((region) => !covered.includes(region));
        if (missingRegions.length > 0) {
            gaps.push({
                id: 'storage-region',
                label: 'Storage coverage',
                detail: 'No compatible inventory covers ' + missingRegions.join(', ') + '.',
                blocksResidual: true
            });
            return {
                inventory: {
                    state: 'unavailable',
                    detail: 'The whole-case storage term is missing inventory coverage for ' + missingRegions.join(', ') + '.'
                }
            };
        }
    }
    const interval = to.value - from.value;
    if (!(interval > 0)) {
        gaps.push({
            id: 'storage-interval',
            label: 'Storage interval',
            detail: 'The inventory window must have a positive physical interval.',
            blocksResidual: true
        });
        return { inventory: { state: 'unavailable', detail: 'The inventory interval is not positive.' } };
    }
    const methods = new Set(inventories.map((entry) => entry.from.method + ' / ' + entry.to.method));
    if (methods.size !== 1) {
        gaps.push({
            id: 'storage-method',
            label: 'Storage integration',
            detail: 'The inventory writes do not share one identified integration method.',
            blocksResidual: true
        });
        return { inventory: { state: 'unavailable', detail: 'The inventory integration methods disagree.' } };
    }
    const method = inventories[0].from.method;
    let fromJ = 0;
    let toJ = 0;
    for (const entry of inventories) {
        if (!finite(entry.from.energyJ) || !finite(entry.to.energyJ)) {
            return { inventory: { state: 'unavailable', detail: 'An inventory energy is not finite.' } };
        }
        fromJ += entry.from.energyJ;
        toJ += entry.to.energyJ;
    }
    const deltaJ = toJ - fromJ;
    const valueW = -deltaJ / interval;
    return {
        term: {
            id: 'storage',
            kind: 'storage',
            label: 'Storage release rate (−dU/dt)',
            quantity: 'heatRate',
            value: valueW,
            unit: 'W',
            state: termState(valueW),
            signConvention: 'positive when stored energy decreases; contribution to the balance is −dU/dt',
            window: { from, to },
            source: 'inventory difference: ' + method,
            detail: 'Inventory ' + fmt(fromJ) + ' J → ' + fmt(toJ) + ' J over ' + fmt(interval) + ' ' + to.unit + '.',
            counted: true
        },
        inventory: {
            state: 'available',
            fromJ,
            toJ,
            deltaJ,
            method,
            detail: 'Integrated energy from the identified inventory method over a positive interval.'
        }
    };
}

/**
 * Build one deterministic heat budget from supplied measurements.
 *
 * A whole-case balance counts external boundaries once, cancels a paired
 * interface once, includes explicit sources, and adds storage only for a
 * time-window evaluation. A region scope counts its own interface side.
 */
export function thermalBudgetFromMeasurements(request: OpenFOAMThermalBudgetRequest): OpenFOAMThermalBudget {
    const gaps: OpenFOAMThermalBudgetGap[] = [];
    const terms: OpenFOAMThermalBudgetTermSummary[] = [];
    const scope = request.scope;
    if (scope.kind === 'region' && (scope.region === undefined || !scope.regions.includes(scope.region))) {
        gaps.push({
            id: 'scope',
            label: 'Region scope',
            detail: 'Choose a region that belongs to the case.',
            blocksResidual: true
        });
    }

    const write = request.evaluation.mode === 'window' ? request.evaluation.to : request.evaluation.write;
    const atWrite = (measured: OpenFOAMExactWrite | undefined): boolean =>
        measured === undefined || (measured.id === write.id && measured.value === write.value && measured.unit === write.unit);
    const matchesWrite = atWrite(request.measuredWrite);
    if (!matchesWrite) {
        gaps.push({
            id: 'measurement-write',
            label: 'Measurement write',
            detail: 'Read boundary and source measurements at the selected write before evaluating the budget.',
            blocksResidual: true
        });
    }
    const boundaryTerms = request.boundaries
        .filter((measurement) => matchesWrite && inScope(request, measurement.region))
        .map((measurement, index) =>
            boundaryTerm(
                atWrite(measurement.write)
                    ? measurement
                    : { ...measurement, valueW: undefined, detail: 'Boundary read at a different write.' },
                index
            )
        );
    terms.push(...boundaryTerms);

    if (!boundaryTerms.some((term) => term.kind === 'external-boundary')) {
        gaps.push({
            id: 'external-boundaries',
            label: 'External boundaries',
            detail: 'No external boundary heat terms were measured for this scope.',
            blocksResidual: true
        });
    }
    for (const term of boundaryTerms) {
        if (term.state === 'unavailable') {
            gaps.push({
                id: term.id,
                label: term.label,
                detail: term.detail ?? 'The boundary heat rate is unavailable.',
                blocksResidual: true
            });
        }
        if (scope.kind === 'whole-case' && term.kind === 'interface' && term.pairId === undefined) {
            gaps.push({
                id: 'interface-pair:' + term.id,
                label: 'Interface pairing',
                detail: 'An interface side has no pair id, so a whole-case balance cannot count it once.',
                blocksResidual: true
            });
        }
    }

    if (scope.kind === 'whole-case') {
        const byPair = new Map<string, OpenFOAMThermalBudgetTermSummary[]>();
        for (const term of boundaryTerms) {
            if (term.kind !== 'interface' || term.pairId === undefined) {
                continue;
            }
            const sides = byPair.get(term.pairId) ?? [];
            sides.push(term);
            byPair.set(term.pairId, sides);
        }
        for (const [pairId, sides] of byPair) {
            const paired = pairTerm(pairId, sides);
            terms.push(paired);
            if (!paired.counted) {
                gaps.push({
                    id: 'interface-pair:' + pairId,
                    label: 'Interface pairing',
                    detail: 'Both interface sides are required to count the internal transfer once.',
                    blocksResidual: true
                });
            }
        }
        if (scope.regions.length > 1 && byPair.size === 0) {
            gaps.push({
                id: 'interface',
                label: 'Interfaces',
                detail: 'A multi-region whole-case balance needs paired interface terms.',
                blocksResidual: true
            });
        }
        for (const term of boundaryTerms) {
            if (term.kind === 'interface') {
                term.counted = false;
            }
        }
    } else {
        for (const term of boundaryTerms) {
            term.counted = term.kind === 'interface' || term.kind === 'external-boundary';
        }
    }

    const sources = (request.sources ?? []).filter((source) => matchesWrite && inScope(request, source.region));
    if (sources.length === 0) {
        gaps.push({
            id: 'volumetric-source',
            label: 'Volumetric source',
            detail: 'No source term was supplied; source coverage is unknown, not a physical zero.',
            blocksResidual: true
        });
    } else {
        for (const [index, source] of sources.entries()) {
            if (source.unit !== 'W') {
                gaps.push({
                    id: 'source-unit:' + index,
                    label: 'Volumetric source',
                    detail: 'A source term is not in watts and cannot enter a W balance.',
                    blocksResidual: true
                });
                continue;
            }
            if (source.state === 'unavailable' || !atWrite(source.write)) {
                gaps.push({
                    id: 'source-unavailable:' + index,
                    label: 'Volumetric source',
                    detail: atWrite(source.write)
                        ? (source.detail ?? 'The volumetric source could not be measured.')
                        : 'Source read at a different write.',
                    blocksResidual: true
                });
                continue;
            }
            const value = source.state === 'zero' ? 0 : source.valueW;
            terms.push({
                id: 'source:' + (source.region ?? 'case') + ':' + index,
                kind: 'volumetric-source',
                label: 'Volumetric source' + (source.region ? ' ' + source.region : ''),
                ...(source.region === undefined ? {} : { region: source.region }),
                quantity: 'heatRate',
                ...(finite(value) ? { value } : {}),
                unit: 'W',
                state: finite(value) ? termState(value) : 'unavailable',
                signConvention: 'positive heat added to the region',
                ...(source.write === undefined ? {} : { write: source.write }),
                source: source.source ?? source.method ?? 'source measurement',
                ...(source.method === undefined ? {} : { detail: source.method }),
                ...(source.detail === undefined ? {} : { detail: source.detail }),
                counted: true
            });
        }
    }

    const storage = storageTerm(request, gaps);
    if (storage.term !== undefined) {
        terms.push(storage.term);
    }

    const counted = terms.filter((term) => term.counted);
    const countedTermIds = counted.map((term) => term.id);
    const missingTermIds = counted.filter((term) => term.state === 'unavailable').map((term) => term.id);
    const zeroTermIds = counted.filter((term) => term.state === 'zero').map((term) => term.id);
    const partialValueW = counted.reduce((sum, term) => sum + (term.state === 'unavailable' ? 0 : (term.value ?? 0)), 0);
    const blockingGaps = gaps.filter((gap) => gap.blocksResidual);
    const contributionsAvailable = missingTermIds.length === 0 && blockingGaps.length === 0;
    const referenceW = Math.max(
        0,
        ...counted.filter((term) => term.kind !== 'storage' && term.state !== 'unavailable').map((term) => Math.abs(term.value ?? 0))
    );
    const toleranceW = resolvedTolerance(request, referenceW);
    const residualW = counted.reduce((sum, term) => sum + (term.state === 'unavailable' ? 0 : (term.value ?? 0)), 0);
    const residualAvailable = contributionsAvailable;
    const verdict: 'passed' | 'failed' | 'unavailable' = !residualAvailable
        ? 'unavailable'
        : Math.abs(residualW) <= toleranceW
          ? 'passed'
          : 'failed';
    const residualDetail = !residualAvailable
        ? 'The balance is incomplete: ' + (blockingGaps.map((gap) => gap.label).join(', ') || 'missing terms') + '.'
        : 'Signed residual ' + fmt(residualW) + ' W against a ' + fmt(toleranceW) + ' W tolerance.';

    const evaluation =
        request.evaluation.mode === 'instant'
            ? {
                  mode: 'instant' as const,
                  label: evaluationLabel(request.evaluation),
                  write: request.evaluation.write
              }
            : {
                  mode: 'window' as const,
                  label: evaluationLabel(request.evaluation),
                  from: request.evaluation.from,
                  to: request.evaluation.to
              };

    return {
        version: OPENFOAM_THERMAL_BUDGET_VERSION,
        scope,
        evaluation,
        terms,
        totals: {
            contributionsW: {
                state: contributionsAvailable ? 'available' : 'unavailable',
                ...(contributionsAvailable ? { valueW: partialValueW } : {}),
                partialValueW,
                countedTermIds,
                missingTermIds,
                zeroTermIds
            },
            ...(storage.term === undefined
                ? {}
                : {
                      storageW: {
                          state: storage.term.state === 'unavailable' ? ('unavailable' as const) : ('available' as const),
                          ...(storage.term.state === 'unavailable' ? {} : { valueW: storage.term.value ?? 0 }),
                          detail: storage.term.detail ?? 'Storage rate from two compatible inventory writes.'
                      }
                  }),
            ...(storage.inventory === undefined ? {} : { inventoryJ: storage.inventory }),
            residualW: {
                state: residualAvailable ? 'available' : 'unavailable',
                ...(residualAvailable ? { valueW: residualW, toleranceW, referenceW, verdict } : { verdict: 'unavailable' as const }),
                detail: residualDetail
            }
        },
        gaps,
        ...(request.source === undefined ? {} : { source: request.source })
    };
}

/** Deterministic machine-readable budget evidence. */
export function thermalBudgetEvidenceJson(budget: OpenFOAMThermalBudget): string {
    return stableStringify(budget) + '\n';
}

/** Convert a budget into the report payload's thermal budget section. */
export function thermalBudgetReportEvidence(budget: OpenFOAMThermalBudget): OpenFOAMReportThermalBudget {
    return {
        scope: {
            kind: budget.scope.kind,
            ...(budget.scope.region === undefined ? {} : { region: budget.scope.region }),
            regions: budget.scope.regions
        },
        evaluation: {
            mode: budget.evaluation.mode,
            label: budget.evaluation.label,
            ...(budget.evaluation.write === undefined ? {} : { write: budget.evaluation.write }),
            ...(budget.evaluation.from === undefined ? {} : { from: budget.evaluation.from }),
            ...(budget.evaluation.to === undefined ? {} : { to: budget.evaluation.to })
        },
        terms: budget.terms.map((term) => ({
            id: term.id,
            label: term.label,
            kind: term.kind,
            ...(term.region === undefined ? {} : { region: term.region }),
            ...(term.patch === undefined ? {} : { patch: term.patch }),
            state: term.state,
            ...(term.value === undefined ? {} : { value: term.value }),
            unit: term.unit,
            signConvention: term.signConvention,
            source: term.source,
            ...(term.write === undefined ? {} : { write: term.write }),
            ...(term.window === undefined ? {} : { window: term.window }),
            counted: term.counted,
            ...(term.detail === undefined ? {} : { detail: term.detail })
        })),
        totals: {
            contributionsW: {
                state: budget.totals.contributionsW.state,
                ...(budget.totals.contributionsW.valueW === undefined ? {} : { valueW: budget.totals.contributionsW.valueW }),
                partialValueW: budget.totals.contributionsW.partialValueW,
                countedTermIds: budget.totals.contributionsW.countedTermIds,
                missingTermIds: budget.totals.contributionsW.missingTermIds,
                zeroTermIds: budget.totals.contributionsW.zeroTermIds
            },
            ...(budget.totals.storageW === undefined ? {} : { storageW: budget.totals.storageW }),
            ...(budget.totals.inventoryJ === undefined ? {} : { inventoryJ: budget.totals.inventoryJ }),
            residualW: {
                state: budget.totals.residualW.state,
                ...(budget.totals.residualW.valueW === undefined ? {} : { valueW: budget.totals.residualW.valueW }),
                ...(budget.totals.residualW.toleranceW === undefined ? {} : { toleranceW: budget.totals.residualW.toleranceW }),
                ...(budget.totals.residualW.referenceW === undefined ? {} : { referenceW: budget.totals.residualW.referenceW }),
                verdict: budget.totals.residualW.verdict,
                detail: budget.totals.residualW.detail
            }
        },
        gaps: budget.gaps.map((gap): OpenFOAMReportGap => ({ id: gap.id, label: gap.label, detail: gap.detail })),
        ...(budget.source === undefined ? {} : { source: budget.source })
    };
}

/** Short residual label for the budget card. */
export function thermalBudgetResidualLabel(budget: OpenFOAMThermalBudget): string {
    const residual = budget.totals.residualW;
    if (residual.state === 'unavailable' || residual.valueW === undefined) {
        return 'Incomplete';
    }
    return residual.verdict === 'passed' ? 'Balanced' : 'Outside tolerance';
}
