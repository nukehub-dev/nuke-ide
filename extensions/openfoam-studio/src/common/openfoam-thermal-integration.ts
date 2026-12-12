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
 * Integrated transient thermal-energy budget.
 *
 * Every counted boundary and volumetric source is a signed power history
 * (`W`, positive into its region). The evaluator integrates each history over
 * one positive physical interval with the composite trapezoidal rule, using
 * exact common temperature writes as the endpoints and solver history samples
 * only for the interior. No sample is interpolated across an uncovered gap.
 *
 * The integrated residual is
 *
 *     sum(E_boundary + E_source) − (U_end − U_start)
 *
 * in joules. A region scope counts its own interface side; a whole-case scope
 * excludes the internal transfer only after both paired sides agree in a
 * separate interface consistency check. Incomplete coverage, a completed but
 * outside-tolerance residual, and an analytic-reference failure are distinct
 * states: coverage is reported separately from the residual verdict, and the
 * independent slab evaluator owns its own verdict.
 *
 * This module never reads a file, starts a solver, or invents a missing term.
 *
 * @module openfoam-studio/common
 */

import type { OpenFOAMExactWrite } from './openfoam-evidence';
import type { OpenFOAMThermalBudgetGap, OpenFOAMThermalBudgetScope, OpenFOAMThermalInventoryMeasurement } from './openfoam-thermal-budget';
import { stableStringify } from './openfoam-benchmark';

/** Current integrated energy-budget schema. */
export const OPENFOAM_THERMAL_ENERGY_BUDGET_VERSION = 1;

/** Absolute floor applied to an integrated energy balance, in joules. */
export const OPENFOAM_THERMAL_ENERGY_ABSOLUTE_FLOOR_J = 1;

/** Default relative tolerance of the largest integrated contribution. */
export const OPENFOAM_THERMAL_ENERGY_RELATIVE_TOLERANCE = 0.005;

/** Absolute floor of the paired-interface consistency check, in joules. */
export const OPENFOAM_THERMAL_INTERFACE_ABSOLUTE_FLOOR_J = 1e-6;

/** Relative floor of the paired-interface consistency check. */
export const OPENFOAM_THERMAL_INTERFACE_RELATIVE_TOLERANCE = 0.005;

/** Term kind in an integrated energy budget. */
export type OpenFOAMThermalEnergyTermKind = 'external-boundary' | 'interface' | 'volumetric-source' | 'insulated';

/** Explicit availability of one integrated term. */
export type OpenFOAMThermalEnergyTermState = 'available' | 'zero' | 'unavailable';

/** One signed power sample from a solver history. The time is in seconds. */
export interface OpenFOAMThermalPowerSample {
    timeS: number;
    /** Power into the region; positive adds heat to the region. */
    valueW: number;
}

/** One signed power history supplied to the integrated evaluator. */
export interface OpenFOAMThermalPowerSeries {
    id: string;
    kind: OpenFOAMThermalEnergyTermKind;
    label?: string;
    region: string;
    patch?: string;
    /** The series is a power history in watts. */
    unit: 'W';
    /** Required for interface sides so a whole-case pair can be matched. */
    pairId?: string;
    source: string;
    /** Basis for a declared structural zero such as an adiabatic wall. */
    zeroBasis?: string;
    samples: readonly OpenFOAMThermalPowerSample[];
    /** Timestamps whose records disagreed inside one series. */
    conflictingTimestamps?: readonly number[];
}

/** Exact-write endpoints and histories for one integrated interval. */
export interface OpenFOAMThermalEnergySeries {
    from: OpenFOAMExactWrite;
    to: OpenFOAMExactWrite;
    terms: readonly OpenFOAMThermalPowerSeries[];
    inventories?: readonly OpenFOAMThermalInventoryMeasurement[];
    inventoryGaps?: readonly { region: string; detail: string }[];
    /** Backend-suggested cadence. The UI may override it with an explicit choice. */
    cadence?: { maxStepS?: number | null; basis?: string };
    /** Backend sample summary; the evaluator recomputes coverage from the samples. */
    coverage?: {
        sampleCount?: number;
        largestSpacingS?: number | null;
        termCount?: number;
        termsWithEndpoints?: number;
    };
}

/** Cadence rule that bounds one integration step. */
export interface OpenFOAMThermalEnergyCadence {
    /** Largest accepted spacing between consecutive samples, in seconds. */
    maxStepS: number;
    /** Human basis, such as the saved report schedule or an explicit choice. */
    basis: string;
}

/** One integrated energy-budget request. */
export interface OpenFOAMThermalEnergyRequest {
    scope: OpenFOAMThermalBudgetScope;
    interval: { from: OpenFOAMExactWrite; to: OpenFOAMExactWrite };
    cadence: OpenFOAMThermalEnergyCadence;
    terms: readonly OpenFOAMThermalPowerSeries[];
    inventories?: readonly OpenFOAMThermalInventoryMeasurement[];
    inventoryGaps?: readonly { region: string; detail: string }[];
    tolerance?: { absoluteJoules?: number; relativeFraction?: number };
    interfaceTolerance?: { absoluteJoules?: number; relativeFraction?: number };
    /** Label of the reading path, such as `wallHeatFlux report histories`. */
    source?: string;
}

/** One detailed integration-coverage gap. */
export interface OpenFOAMThermalEnergyCoverageGap {
    id: string;
    termId?: string;
    fromS?: number;
    toS?: number;
    detail: string;
    blocksResidual: boolean;
}

/** One counted or contextual integrated term. */
export interface OpenFOAMThermalEnergyTerm {
    id: string;
    kind: OpenFOAMThermalEnergyTermKind;
    label: string;
    region?: string;
    patch?: string;
    pairId?: string;
    quantity: 'energy';
    unit: 'J';
    state: OpenFOAMThermalEnergyTermState;
    /** Signed energy over the interval; positive adds heat to the region. */
    valueJ?: number;
    counted: boolean;
    method: 'composite-trapezoidal' | 'declared-zero';
    sampleCount: number;
    largestSpacingS?: number;
    /** Fraction of the evaluated interval covered by the term's samples. */
    coveredFraction: number;
    gapIds: readonly string[];
    zeroBasis?: string;
    signConvention: string;
    source: string;
    detail?: string;
}

/** Paired-interface consistency evidence for a whole-case balance. */
export interface OpenFOAMThermalEnergyInterfaceCheck {
    pairId: string;
    state: 'passed' | 'failed' | 'unavailable';
    regionA?: string;
    regionB?: string;
    energyAJ?: number;
    energyBJ?: number;
    imbalanceJ?: number;
    toleranceJ?: number;
    detail: string;
}

/** Counted contribution totals in joules. */
export interface OpenFOAMThermalEnergyContributionTotal {
    state: 'available' | 'unavailable';
    valueJ?: number;
    /** Sum of present counted terms even when a gap makes the total incomplete. */
    partialValueJ: number;
    countedTermIds: readonly string[];
    missingTermIds: readonly string[];
    zeroTermIds: readonly string[];
}

/** Storage evidence from compatible endpoint inventories. */
export interface OpenFOAMThermalEnergyStorageTotal {
    state: 'available' | 'unavailable';
    fromJ?: number;
    toJ?: number;
    /** U_end − U_start. */
    deltaUJ?: number;
    /** −(U_end − U_start); the contribution to the balance. */
    releaseJ?: number;
    method?: string;
    detail: string;
}

/** Integrated residual evidence. */
export interface OpenFOAMThermalEnergyResidual {
    state: 'available' | 'unavailable';
    /** `unavailable` means coverage prevented an evaluation, not that it failed. */
    verdict: 'passed' | 'failed' | 'unavailable';
    valueJ?: number;
    toleranceJ?: number;
    referenceJ?: number;
    detail: string;
}

/** Aggregate integration coverage over the evaluated terms. */
export interface OpenFOAMThermalEnergyCoverage {
    state: 'complete' | 'incomplete';
    method: 'composite-trapezoidal';
    sampleCount: number;
    largestSpacingS?: number;
    maxStepS?: number;
    basis: string;
    coveredFraction: number;
    /** Counted terms whose own coverage is complete. */
    completeTermIds: readonly string[];
    /** Counted terms with a coverage or integration gap. */
    incompleteTermIds: readonly string[];
    gaps: OpenFOAMThermalEnergyCoverageGap[];
}

/** Stable integrated energy budget. */
export interface OpenFOAMThermalEnergyBudget {
    version: typeof OPENFOAM_THERMAL_ENERGY_BUDGET_VERSION;
    scope: OpenFOAMThermalBudgetScope;
    interval: {
        from: OpenFOAMExactWrite;
        to: OpenFOAMExactWrite;
        fromS: number;
        toS: number;
        durationS: number;
        unit: 's';
    };
    method: 'composite-trapezoidal';
    cadence: { maxStepS?: number; basis: string };
    coverage: OpenFOAMThermalEnergyCoverage;
    terms: OpenFOAMThermalEnergyTerm[];
    interfaceChecks: OpenFOAMThermalEnergyInterfaceCheck[];
    totals: {
        boundaryJ: OpenFOAMThermalEnergyContributionTotal;
        sourceJ: OpenFOAMThermalEnergyContributionTotal;
        storageJ: OpenFOAMThermalEnergyStorageTotal;
        residualJ: OpenFOAMThermalEnergyResidual;
    };
    gaps: OpenFOAMThermalBudgetGap[];
    source?: string;
}

const TIME_TOLERANCE_S = 1e-9;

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

function writeSeconds(write: OpenFOAMExactWrite): number | undefined {
    if (!finite(write.value)) {
        return undefined;
    }
    return write.unit === 'h' ? write.value * 3600 : write.value;
}

function resolvedTolerance(
    absolute: number | undefined,
    relative: number | undefined,
    fallbackAbsolute: number,
    fallbackRelative: number,
    reference: number
): number {
    const floor = finite(absolute) && absolute >= 0 ? absolute : fallbackAbsolute;
    const fraction = finite(relative) && relative >= 0 ? relative : fallbackRelative;
    return Math.max(floor, reference > 0 ? fraction * reference : 0);
}

function termLabel(series: OpenFOAMThermalPowerSeries): string {
    if (series.label !== undefined && series.label.length > 0) {
        return series.label;
    }
    const target = series.patch === undefined ? series.region : series.region + ' / ' + series.patch;
    if (series.kind === 'insulated') {
        return 'Insulated boundary ' + target;
    }
    if (series.kind === 'interface') {
        return 'Interface side ' + target;
    }
    if (series.kind === 'volumetric-source') {
        return 'Volumetric source ' + series.region;
    }
    return 'External boundary ' + target;
}

interface NormalizedSamples {
    samples: OpenFOAMThermalPowerSample[];
    conflicts: number[];
    nonFinite: boolean;
    missingEndpoints: ('from' | 'to')[];
    largestSpacingS?: number;
    gaps: { fromS: number; toS: number }[];
}

function normalizeSamples(
    samples: readonly OpenFOAMThermalPowerSample[],
    fromS: number,
    toS: number,
    maxStepS: number | undefined
): NormalizedSamples {
    const conflicts = new Set<number>();
    let nonFinite = false;
    const ordered: OpenFOAMThermalPowerSample[] = [];
    for (const sample of samples) {
        if (!finite(sample.timeS) || !finite(sample.valueW)) {
            nonFinite = true;
            continue;
        }
        if (sample.timeS < fromS - TIME_TOLERANCE_S || sample.timeS > toS + TIME_TOLERANCE_S) {
            continue;
        }
        const timeS = sample.timeS <= fromS + TIME_TOLERANCE_S ? fromS : sample.timeS >= toS - TIME_TOLERANCE_S ? toS : sample.timeS;
        const existing = ordered.findIndex((entry) => Math.abs(entry.timeS - timeS) <= TIME_TOLERANCE_S);
        if (existing < 0) {
            ordered.push({ timeS, valueW: sample.valueW });
            continue;
        }
        const previous = ordered[existing];
        const equal = Math.abs(previous.valueW - sample.valueW) <= 1e-12 * Math.max(1, Math.abs(previous.valueW), Math.abs(sample.valueW));
        if (!equal) {
            conflicts.add(timeS);
        }
    }
    ordered.sort((left, right) => left.timeS - right.timeS);
    const missingEndpoints: ('from' | 'to')[] = [];
    if (ordered.length === 0 || Math.abs(ordered[0].timeS - fromS) > TIME_TOLERANCE_S) {
        missingEndpoints.push('from');
    }
    if (ordered.length === 0 || Math.abs(ordered[ordered.length - 1].timeS - toS) > TIME_TOLERANCE_S) {
        missingEndpoints.push('to');
    }
    const gaps: { fromS: number; toS: number }[] = [];
    let largestSpacingS: number | undefined;
    for (let index = 1; index < ordered.length; index += 1) {
        const spacing = ordered[index].timeS - ordered[index - 1].timeS;
        if (largestSpacingS === undefined || spacing > largestSpacingS) {
            largestSpacingS = spacing;
        }
        if (maxStepS !== undefined && spacing > maxStepS + TIME_TOLERANCE_S) {
            gaps.push({ fromS: ordered[index - 1].timeS, toS: ordered[index].timeS });
        }
    }
    return {
        samples: ordered,
        conflicts: [...conflicts].sort((left, right) => left - right),
        nonFinite,
        missingEndpoints,
        largestSpacingS,
        gaps
    };
}

interface IntegratedSeries {
    term: OpenFOAMThermalEnergyTerm;
    counted: boolean;
}

function integrateSeries(
    series: OpenFOAMThermalPowerSeries,
    fromS: number,
    toS: number,
    durationS: number,
    maxStepS: number | undefined,
    counted: boolean,
    globalGaps: OpenFOAMThermalBudgetGap[],
    coverageGaps: OpenFOAMThermalEnergyCoverageGap[]
): IntegratedSeries {
    const gapIds: string[] = [];
    const fail = (
        id: string,
        detail: string,
        evidence?: { sampleCount: number; largestSpacingS?: number; coveredFraction: number },
        blocksResidual = true
    ): IntegratedSeries => {
        globalGaps.push({ id, label: termLabel(series), detail, blocksResidual });
        coverageGaps.push({ id, termId: series.id, detail, blocksResidual });
        gapIds.push(id);
        return {
            counted,
            term: {
                id: series.id,
                kind: series.kind,
                label: termLabel(series),
                region: series.region,
                ...(series.patch === undefined ? {} : { patch: series.patch }),
                ...(series.pairId === undefined ? {} : { pairId: series.pairId }),
                quantity: 'energy',
                unit: 'J',
                state: 'unavailable',
                counted,
                method: 'composite-trapezoidal',
                sampleCount: evidence?.sampleCount ?? 0,
                ...(evidence?.largestSpacingS === undefined ? {} : { largestSpacingS: evidence.largestSpacingS }),
                coveredFraction: evidence?.coveredFraction ?? 0,
                gapIds,
                signConvention: 'positive into the region',
                source: series.source,
                detail
            }
        };
    };

    if (series.unit !== 'W') {
        return fail('term-unit:' + series.id, 'The term is not a signed power history in watts, so it cannot enter a joule balance.');
    }
    if (series.conflictingTimestamps !== undefined && series.conflictingTimestamps.length > 0) {
        return fail(
            'term-conflict:' + series.id,
            'The history has conflicting values at identical timestamps (' +
                series.conflictingTimestamps.map((time) => fmt(time)).join(', ') +
                ' s).'
        );
    }
    const normalized = normalizeSamples(series.samples, fromS, toS, maxStepS);
    if (normalized.nonFinite) {
        return fail('term-non-finite:' + series.id, 'The history contains a non-finite sample time or power.');
    }
    if (normalized.conflicts.length > 0) {
        return fail(
            'term-conflict:' + series.id,
            'The history has conflicting values at identical timestamps (' +
                normalized.conflicts.map((time) => fmt(time)).join(', ') +
                ' s).'
        );
    }
    const zeroBasis = series.zeroBasis !== undefined && series.zeroBasis.trim().length > 0 ? series.zeroBasis.trim() : undefined;
    const declaredZero = (series.kind === 'insulated' || series.kind === 'volumetric-source') && normalized.samples.length === 0;
    if (declaredZero) {
        if (zeroBasis === undefined) {
            return fail(
                'zero-basis:' + series.id,
                'The structural zero has no recorded basis; name the adiabatic condition or the absent source.'
            );
        }
        return {
            counted,
            term: {
                id: series.id,
                kind: series.kind,
                label: termLabel(series),
                region: series.region,
                ...(series.patch === undefined ? {} : { patch: series.patch }),
                ...(series.pairId === undefined ? {} : { pairId: series.pairId }),
                quantity: 'energy',
                unit: 'J',
                state: 'zero',
                valueJ: 0,
                counted,
                method: 'declared-zero',
                sampleCount: 0,
                coveredFraction: 1,
                gapIds,
                zeroBasis,
                signConvention: 'positive into the region',
                source: series.source,
                detail: 'A declared structural zero: ' + zeroBasis
            }
        };
    }
    if (normalized.missingEndpoints.length > 0) {
        return fail(
            'term-endpoints:' + series.id,
            'The history has no sample at the ' + normalized.missingEndpoints.join(' and ') + ' exact-write endpoint.',
            {
                sampleCount: normalized.samples.length,
                ...(normalized.largestSpacingS === undefined ? {} : { largestSpacingS: normalized.largestSpacingS }),
                coveredFraction: coveredFraction(normalized.samples, fromS, toS, durationS)
            }
        );
    }
    if (normalized.gaps.length > 0) {
        const detail =
            'The history leaves ' +
            normalized.gaps.map((gap) => fmt(gap.fromS) + '–' + fmt(gap.toS) + ' s').join(', ') +
            ' s without samples beyond the ' +
            fmt(maxStepS) +
            ' s cadence.';
        globalGaps.push({ id: 'term-gap:' + series.id, label: termLabel(series), detail, blocksResidual: true });
        coverageGaps.push({
            id: 'term-gap:' + series.id,
            termId: series.id,
            fromS: normalized.gaps[0].fromS,
            toS: normalized.gaps[normalized.gaps.length - 1].toS,
            detail,
            blocksResidual: true
        });
        gapIds.push('term-gap:' + series.id);
        return {
            counted,
            term: {
                id: series.id,
                kind: series.kind,
                label: termLabel(series),
                region: series.region,
                ...(series.patch === undefined ? {} : { patch: series.patch }),
                ...(series.pairId === undefined ? {} : { pairId: series.pairId }),
                quantity: 'energy',
                unit: 'J',
                state: 'unavailable',
                counted,
                method: 'composite-trapezoidal',
                sampleCount: normalized.samples.length,
                ...(normalized.largestSpacingS === undefined ? {} : { largestSpacingS: normalized.largestSpacingS }),
                coveredFraction: coveredFraction(normalized.samples, fromS, toS, durationS),
                gapIds,
                signConvention: 'positive into the region',
                source: series.source,
                detail
            }
        };
    }
    const allZero = normalized.samples.every((sample) => sample.valueW === 0);
    if (allZero && zeroBasis === undefined) {
        return fail('zero-basis:' + series.id, 'Every sample is zero, but no adiabatic or absent-source basis is recorded for the zero.');
    }
    let energyJ = 0;
    for (let index = 1; index < normalized.samples.length; index += 1) {
        const left = normalized.samples[index - 1];
        const right = normalized.samples[index];
        energyJ += 0.5 * (left.valueW + right.valueW) * (right.timeS - left.timeS);
    }
    if (!finite(energyJ)) {
        return fail('term-non-finite:' + series.id, 'The integrated energy is not finite.');
    }
    return {
        counted,
        term: {
            id: series.id,
            kind: series.kind,
            label: termLabel(series),
            region: series.region,
            ...(series.patch === undefined ? {} : { patch: series.patch }),
            ...(series.pairId === undefined ? {} : { pairId: series.pairId }),
            quantity: 'energy',
            unit: 'J',
            state: allZero ? 'zero' : 'available',
            valueJ: energyJ,
            counted,
            method: 'composite-trapezoidal',
            sampleCount: normalized.samples.length,
            ...(normalized.largestSpacingS === undefined ? {} : { largestSpacingS: normalized.largestSpacingS }),
            coveredFraction: coveredFraction(normalized.samples, fromS, toS, durationS),
            gapIds,
            ...(zeroBasis === undefined ? {} : { zeroBasis }),
            signConvention: 'positive into the region',
            source: series.source,
            detail: 'Trapezoidal integral of ' + normalized.samples.length + ' samples from ' + fmt(fromS) + ' to ' + fmt(toS) + ' s.'
        }
    };
}

function coveredFraction(samples: readonly OpenFOAMThermalPowerSample[], fromS: number, toS: number, durationS: number): number {
    if (!(durationS > 0)) {
        return 0;
    }
    if (samples.length === 0) {
        return 0;
    }
    let covered = 0;
    for (let index = 1; index < samples.length; index += 1) {
        const left = Math.max(fromS, samples[index - 1].timeS);
        const right = Math.min(toS, samples[index].timeS);
        if (right > left) {
            covered += right - left;
        }
    }
    return Math.min(1, covered / durationS);
}

function contributionTotal(
    terms: readonly OpenFOAMThermalEnergyTerm[],
    counted: readonly boolean[]
): OpenFOAMThermalEnergyContributionTotal {
    const selected = terms.filter((term, index) => counted[index]);
    const missingTermIds = selected.filter((term) => term.state === 'unavailable').map((term) => term.id);
    const zeroTermIds = selected.filter((term) => term.state === 'zero').map((term) => term.id);
    const partialValueJ = selected.reduce((sum, term) => sum + (term.state === 'unavailable' ? 0 : (term.valueJ ?? 0)), 0);
    return {
        state: missingTermIds.length === 0 ? 'available' : 'unavailable',
        ...(missingTermIds.length === 0 ? { valueJ: partialValueJ } : {}),
        partialValueJ,
        countedTermIds: selected.map((term) => term.id),
        missingTermIds,
        zeroTermIds
    };
}

interface StorageResult {
    total: OpenFOAMThermalEnergyStorageTotal;
    deltaUJ?: number;
    method?: string;
}

function storageTotal(
    request: OpenFOAMThermalEnergyRequest,
    fromS: number,
    toS: number,
    from: OpenFOAMExactWrite,
    to: OpenFOAMExactWrite,
    globalGaps: OpenFOAMThermalBudgetGap[],
    coverageGaps: OpenFOAMThermalEnergyCoverageGap[]
): StorageResult {
    const block = (id: string, detail: string): StorageResult => {
        globalGaps.push({ id, label: 'Storage energy', detail, blocksResidual: true });
        coverageGaps.push({ id, detail, blocksResidual: true });
        return { total: { state: 'unavailable', detail } };
    };
    for (const gap of request.inventoryGaps ?? []) {
        if (inScope(request.scope, gap.region)) {
            return block('storage:' + gap.region, 'Storage in ' + gap.region + ': ' + gap.detail);
        }
    }
    const inventories = (request.inventories ?? []).filter((entry) => inScope(request.scope, entry.region));
    if (inventories.length === 0) {
        return block('storage', 'Storage energy needs two compatible inventory writes at the interval endpoints.');
    }
    const covered = inventories.map((entry) => entry.region ?? 'case');
    if (new Set(covered).size !== inventories.length) {
        return block('storage-duplicate', 'More than one inventory pair covers the same region; the storage energy is ambiguous.');
    }
    if (request.scope.kind === 'whole-case' && !covered.includes('case')) {
        const missing = request.scope.regions.filter((region) => !covered.includes(region));
        if (missing.length > 0) {
            return block('storage-region', 'No compatible inventory covers ' + missing.join(', ') + '.');
        }
    }
    if (request.scope.kind === 'region' && !covered.includes(request.scope.region ?? '')) {
        return block('storage-region', 'No compatible inventory covers the selected region ' + (request.scope.region ?? '—') + '.');
    }
    if (!(toS > fromS)) {
        return block('storage-interval', 'The storage interval must be positive.');
    }
    for (const entry of inventories) {
        if (
            entry.from.write.id !== from.id ||
            entry.from.write.value !== from.value ||
            entry.from.write.unit !== from.unit ||
            entry.to.write.id !== to.id ||
            entry.to.write.value !== to.value ||
            entry.to.write.unit !== to.unit
        ) {
            return block('storage-write', 'The supplied inventory writes do not match the evaluated interval endpoints.');
        }
    }
    const methods = new Set(inventories.map((entry) => entry.from.method + ' / ' + entry.to.method));
    if (methods.size !== 1 || [...methods][0].trim().length === 0) {
        return block('storage-method', 'The inventory writes do not share one identified integration method.');
    }
    let fromJ = 0;
    let toJ = 0;
    for (const entry of inventories) {
        if (!finite(entry.from.energyJ) || !finite(entry.to.energyJ)) {
            return block('storage-non-finite', 'An inventory energy is not finite.');
        }
        fromJ += entry.from.energyJ;
        toJ += entry.to.energyJ;
    }
    const deltaUJ = toJ - fromJ;
    const method = inventories[0].from.method;
    return {
        total: {
            state: 'available',
            fromJ,
            toJ,
            deltaUJ,
            releaseJ: -deltaUJ,
            method,
            detail: 'Inventory ' + fmt(fromJ) + ' J → ' + fmt(toJ) + ' J over ' + fmt(toS - fromS) + ' s using ' + method + '.'
        },
        deltaUJ,
        method
    };
}

function inScope(scope: OpenFOAMThermalBudgetScope, region: string | undefined): boolean {
    if (scope.kind === 'whole-case') {
        return region === undefined || scope.regions.includes(region);
    }
    return region === scope.region;
}

function strictInScope(scope: OpenFOAMThermalBudgetScope, region: string): boolean {
    return scope.kind === 'whole-case' ? scope.regions.includes(region) : region === scope.region;
}

/**
 * Integrate one transient power-series measurement into an energy budget.
 *
 * The interval endpoints must be exact common temperature writes. Interior
 * samples come from solver histories and are only accepted on a documented
 * cadence; missing endpoints, conflicting duplicates, non-finite values,
 * unknown units, and uncovered gaps leave the residual unevaluated.
 */
export function thermalEnergyBudgetFromRequest(request: OpenFOAMThermalEnergyRequest): OpenFOAMThermalEnergyBudget {
    const globalGaps: OpenFOAMThermalBudgetGap[] = [];
    const coverageGaps: OpenFOAMThermalEnergyCoverageGap[] = [];
    const scope = request.scope;
    const fromS = writeSeconds(request.interval.from);
    const toS = writeSeconds(request.interval.to);
    const durationS = fromS !== undefined && toS !== undefined ? toS - fromS : 0;
    const maxStepS = finite(request.cadence.maxStepS) && request.cadence.maxStepS > 0 ? request.cadence.maxStepS : undefined;
    const cadenceBasis = request.cadence.basis.trim();
    if (maxStepS === undefined) {
        const detail = 'Choose a finite, positive maximum integration step in seconds.';
        globalGaps.push({ id: 'cadence', label: 'Integration cadence', detail, blocksResidual: true });
        coverageGaps.push({ id: 'cadence', detail, blocksResidual: true });
    }
    if (cadenceBasis.length === 0) {
        const detail = 'Document the cadence basis, such as the saved report schedule.';
        globalGaps.push({ id: 'cadence-basis', label: 'Integration cadence', detail, blocksResidual: true });
        coverageGaps.push({ id: 'cadence-basis', detail, blocksResidual: true });
    }
    if (fromS === undefined || toS === undefined) {
        const detail = 'The interval endpoints need finite exact-write times.';
        globalGaps.push({ id: 'interval', label: 'Integration interval', detail, blocksResidual: true });
        coverageGaps.push({ id: 'interval', detail, blocksResidual: true });
    } else if (!(durationS > 0)) {
        const detail = 'The integration interval must have a positive physical duration.';
        globalGaps.push({ id: 'interval', label: 'Integration interval', detail, blocksResidual: true });
        coverageGaps.push({ id: 'interval', detail, blocksResidual: true });
    }
    if (scope.kind === 'region' && (scope.region === undefined || !scope.regions.includes(scope.region))) {
        const detail = 'Choose a region that belongs to the case.';
        globalGaps.push({ id: 'scope', label: 'Region scope', detail, blocksResidual: true });
        coverageGaps.push({ id: 'scope', detail, blocksResidual: true });
    }

    const seen = new Set<string>();
    for (const series of request.terms) {
        if (seen.has(series.id)) {
            const detail = 'More than one term uses id ' + series.id + '; the term is ambiguous.';
            globalGaps.push({ id: 'term-duplicate:' + series.id, label: termLabel(series), detail, blocksResidual: true });
            coverageGaps.push({ id: 'term-duplicate:' + series.id, termId: series.id, detail, blocksResidual: true });
        }
        seen.add(series.id);
        if (!scope.regions.includes(series.region)) {
            const detail = 'The term region ' + series.region + ' does not belong to the evaluated case.';
            globalGaps.push({ id: 'term-region:' + series.id, label: termLabel(series), detail, blocksResidual: true });
            coverageGaps.push({ id: 'term-region:' + series.id, termId: series.id, detail, blocksResidual: true });
        }
        if (scope.kind === 'whole-case' && series.kind === 'interface' && (series.pairId === undefined || series.pairId.length === 0)) {
            const detail = 'The interface side has no pair id, so a whole-case balance cannot match it once.';
            globalGaps.push({ id: 'interface-pair:' + series.id, label: termLabel(series), detail, blocksResidual: true });
            coverageGaps.push({ id: 'interface-pair:' + series.id, termId: series.id, detail, blocksResidual: true });
        }
    }

    const duplicateIds = new Set<string>();
    const countIds = new Map<string, number>();
    for (const series of request.terms) {
        countIds.set(series.id, (countIds.get(series.id) ?? 0) + 1);
    }
    for (const [id, count] of countIds) {
        if (count > 1) {
            duplicateIds.add(id);
        }
    }

    const integrated = request.terms
        .filter((series) => strictInScope(scope, series.region))
        .map((series) => {
            const counted = scope.kind === 'region' ? true : series.kind !== 'interface';
            return integrateSeries(series, fromS ?? 0, toS ?? 0, durationS, maxStepS, counted, globalGaps, coverageGaps);
        });
    for (const id of duplicateIds) {
        for (const entry of integrated.filter((candidate) => candidate.term.id === id)) {
            entry.term.state = 'unavailable';
            entry.term.valueJ = undefined;
        }
    }

    const interfaceChecks: OpenFOAMThermalEnergyInterfaceCheck[] = [];
    if (scope.kind === 'whole-case') {
        const byPair = new Map<string, IntegratedSeries[]>();
        for (const entry of integrated) {
            if (entry.term.kind !== 'interface' || entry.term.pairId === undefined) {
                continue;
            }
            const sides = byPair.get(entry.term.pairId) ?? [];
            sides.push(entry);
            byPair.set(entry.term.pairId, sides);
        }
        for (const [pairId, sides] of byPair) {
            const usable = sides.filter((side) => side.term.state !== 'unavailable' && finite(side.term.valueJ));
            const energies = usable.map((side) => side.term.valueJ ?? 0);
            const imbalanceJ = energies.reduce((sum, value) => sum + value, 0);
            const referenceJ = Math.max(0, ...energies.map((value) => Math.abs(value)));
            const toleranceJ = resolvedTolerance(
                request.interfaceTolerance?.absoluteJoules,
                request.interfaceTolerance?.relativeFraction,
                OPENFOAM_THERMAL_INTERFACE_ABSOLUTE_FLOOR_J,
                OPENFOAM_THERMAL_INTERFACE_RELATIVE_TOLERANCE,
                referenceJ
            );
            if (sides.length !== 2 || usable.length !== 2) {
                const detail = 'Both interface sides need complete integrated histories before the internal transfer can be excluded.';
                interfaceChecks.push({ pairId, state: 'unavailable', imbalanceJ, toleranceJ, detail });
                globalGaps.push({ id: 'interface-pair:' + pairId, label: 'Interface pair ' + pairId, detail, blocksResidual: true });
                coverageGaps.push({ id: 'interface-pair:' + pairId, detail, blocksResidual: true });
                continue;
            }
            const passed = Math.abs(imbalanceJ) <= toleranceJ;
            interfaceChecks.push({
                pairId,
                state: passed ? 'passed' : 'failed',
                regionA: sides[0].term.region,
                regionB: sides[1].term.region,
                energyAJ: energies[0],
                energyBJ: energies[1],
                imbalanceJ,
                toleranceJ,
                detail: passed
                    ? 'The two sides cancel to ' +
                      fmt(imbalanceJ) +
                      ' J inside ' +
                      fmt(toleranceJ) +
                      ' J; internal transfer is excluded from the whole-case residual.'
                    : 'The two sides disagree by ' +
                      fmt(imbalanceJ) +
                      ' J beyond ' +
                      fmt(toleranceJ) +
                      ' J; the whole-case residual stays incomplete.'
            });
            if (!passed) {
                globalGaps.push({
                    id: 'interface-imbalance:' + pairId,
                    label: 'Interface pair ' + pairId,
                    detail: 'The paired sides do not cancel within ' + fmt(toleranceJ) + ' J.',
                    blocksResidual: true
                });
                coverageGaps.push({
                    id: 'interface-imbalance:' + pairId,
                    detail: 'The paired sides do not cancel within ' + fmt(toleranceJ) + ' J.',
                    blocksResidual: true
                });
            }
        }
        if (scope.regions.length > 1 && byPair.size === 0) {
            const detail = 'A multi-region whole-case balance needs paired interface histories.';
            globalGaps.push({ id: 'interface', label: 'Interfaces', detail, blocksResidual: true });
            coverageGaps.push({ id: 'interface', detail, blocksResidual: true });
        }
    }

    const storage = storageTotal(request, fromS ?? 0, toS ?? 0, request.interval.from, request.interval.to, globalGaps, coverageGaps);
    const boundaryIndices = integrated.map((entry) => entry.term.kind !== 'volumetric-source');
    const sourceIndices = integrated.map((entry) => entry.term.kind === 'volumetric-source');
    const boundaryJ = contributionTotal(
        integrated.map((entry) => entry.term),
        integrated.map((entry, index) => entry.counted && boundaryIndices[index])
    );
    const sourceJ = contributionTotal(
        integrated.map((entry) => entry.term),
        integrated.map((entry, index) => entry.counted && sourceIndices[index])
    );
    if (boundaryJ.countedTermIds.length === 0) {
        const detail = 'No boundary power histories were supplied for this scope.';
        globalGaps.push({ id: 'external-boundaries', label: 'External boundaries', detail, blocksResidual: true });
        coverageGaps.push({ id: 'external-boundaries', detail, blocksResidual: true });
    }
    if (sourceJ.countedTermIds.length === 0) {
        const detail = 'No source power history was supplied; source coverage is unknown, not a physical zero.';
        globalGaps.push({ id: 'volumetric-source', label: 'Volumetric source', detail, blocksResidual: true });
        coverageGaps.push({ id: 'volumetric-source', detail, blocksResidual: true });
    }

    const countedTerms = integrated.filter((entry) => entry.counted).map((entry) => entry.term);
    const incompleteTermIds = countedTerms.filter((term) => term.state === 'unavailable').map((term) => term.id);
    const completeTermIds = countedTerms.filter((term) => term.state !== 'unavailable').map((term) => term.id);
    const coveredFraction = countedTerms.length === 0 ? 0 : Math.min(...countedTerms.map((term) => term.coveredFraction));
    const sampleCount = countedTerms.reduce((sum, term) => sum + term.sampleCount, 0);
    const spacings = countedTerms.map((term) => term.largestSpacingS).filter((value): value is number => value !== undefined);
    const largestSpacingS = spacings.length > 0 ? Math.max(...spacings) : undefined;
    const blockingGaps = globalGaps.filter((gap) => gap.blocksResidual);
    const coverageState = blockingGaps.length === 0 ? 'complete' : 'incomplete';

    const referenceJ = Math.max(0, ...countedTerms.map((term) => Math.abs(term.valueJ ?? 0)), Math.abs(storage.deltaUJ ?? 0));
    const toleranceJ = resolvedTolerance(
        request.tolerance?.absoluteJoules,
        request.tolerance?.relativeFraction,
        OPENFOAM_THERMAL_ENERGY_ABSOLUTE_FLOOR_J,
        OPENFOAM_THERMAL_ENERGY_RELATIVE_TOLERANCE,
        referenceJ
    );
    let residualJ: OpenFOAMThermalEnergyResidual;
    if (
        coverageState !== 'complete' ||
        boundaryJ.state !== 'available' ||
        sourceJ.state !== 'available' ||
        storage.total.state !== 'available'
    ) {
        residualJ = {
            state: 'unavailable',
            verdict: 'unavailable',
            detail:
                'Coverage is incomplete (' +
                (blockingGaps.length > 0 ? blockingGaps.map((gap) => gap.label).join(', ') : 'missing terms') +
                '); the integrated residual is not evaluated.'
        };
    } else {
        const valueJ = boundaryJ.partialValueJ + sourceJ.partialValueJ + (storage.total.releaseJ ?? 0);
        residualJ = {
            state: 'available',
            verdict: Math.abs(valueJ) <= toleranceJ ? 'passed' : 'failed',
            valueJ,
            toleranceJ,
            referenceJ,
            detail:
                'Residual ' +
                fmt(valueJ) +
                ' J against a ' +
                fmt(toleranceJ) +
                ' J tolerance; range ' +
                fmt(request.interval.from.value) +
                ' → ' +
                fmt(request.interval.to.value) +
                ' ' +
                request.interval.to.unit +
                '.'
        };
    }

    return {
        version: OPENFOAM_THERMAL_ENERGY_BUDGET_VERSION,
        scope,
        interval: {
            from: request.interval.from,
            to: request.interval.to,
            fromS: fromS ?? 0,
            toS: toS ?? 0,
            durationS: durationS > 0 ? durationS : 0,
            unit: 's'
        },
        method: 'composite-trapezoidal',
        cadence: {
            ...(maxStepS === undefined ? {} : { maxStepS }),
            basis: request.cadence.basis
        },
        coverage: {
            state: coverageState,
            method: 'composite-trapezoidal',
            sampleCount,
            ...(largestSpacingS === undefined ? {} : { largestSpacingS }),
            ...(maxStepS === undefined ? {} : { maxStepS }),
            basis: request.cadence.basis,
            coveredFraction,
            completeTermIds,
            incompleteTermIds,
            gaps: coverageGaps
        },
        terms: integrated.map((entry) => entry.term),
        interfaceChecks,
        totals: {
            boundaryJ,
            sourceJ,
            storageJ: storage.total,
            residualJ
        },
        gaps: globalGaps,
        ...(request.source === undefined ? {} : { source: request.source })
    };
}

/** Build an integrated energy budget from one saved-attempt series measurement. */
export function thermalEnergyBudgetFromSeries(
    series: OpenFOAMThermalEnergySeries,
    scope: OpenFOAMThermalBudgetScope,
    cadence: OpenFOAMThermalEnergyCadence,
    tolerance?: OpenFOAMThermalEnergyRequest['tolerance'],
    source?: string
): OpenFOAMThermalEnergyBudget {
    return thermalEnergyBudgetFromRequest({
        scope,
        interval: { from: series.from, to: series.to },
        cadence,
        terms: series.terms,
        ...(series.inventories === undefined ? {} : { inventories: series.inventories }),
        ...(series.inventoryGaps === undefined ? {} : { inventoryGaps: series.inventoryGaps }),
        ...(tolerance === undefined ? {} : { tolerance }),
        ...(source === undefined ? {} : { source })
    });
}

/**
 * Return the backend-suggested cadence for a series.
 *
 * A missing suggestion becomes a non-finite step so the evaluator reports the
 * cadence gap instead of silently accepting an unstated rule.
 */
export function thermalEnergyBudgetCadenceFromSeries(series: OpenFOAMThermalEnergySeries): OpenFOAMThermalEnergyCadence {
    const maxStepS = series.cadence?.maxStepS;
    return {
        maxStepS: finite(maxStepS) && maxStepS > 0 ? maxStepS : Number.NaN,
        basis: series.cadence?.basis ?? ''
    };
}

/** Deterministic machine-readable integrated-budget evidence. */
export function thermalEnergyBudgetEvidenceJson(budget: OpenFOAMThermalEnergyBudget): string {
    return stableStringify(budget) + '\n';
}

/**
 * Composite-trapezoidal integral of sorted or unsorted finite samples.
 *
 * Returns undefined for an empty history, a non-finite sample, or a duplicate
 * timestamp, so callers never silently accept ambiguous evidence.
 */
export function compositeTrapezoidJ(samples: readonly OpenFOAMThermalPowerSample[]): number | undefined {
    if (samples.length === 0) {
        return undefined;
    }
    const ordered = [...samples].sort((left, right) => left.timeS - right.timeS);
    let energyJ = 0;
    for (let index = 0; index < ordered.length; index += 1) {
        const sample = ordered[index];
        if (!finite(sample.timeS) || !finite(sample.valueW)) {
            return undefined;
        }
        if (index === 0) {
            continue;
        }
        const previous = ordered[index - 1];
        if (sample.timeS === previous.timeS) {
            return undefined;
        }
        energyJ += 0.5 * (previous.valueW + sample.valueW) * (sample.timeS - previous.timeS);
    }
    return Number.isFinite(energyJ) ? energyJ : undefined;
}

/** Report section that retains every integrated unit and gap. */
export interface OpenFOAMThermalEnergyReportSection {
    method: 'composite-trapezoidal';
    scope: OpenFOAMThermalBudgetScope;
    interval: OpenFOAMThermalEnergyBudget['interval'];
    cadence: OpenFOAMThermalEnergyBudget['cadence'];
    coverage: OpenFOAMThermalEnergyCoverage;
    terms: readonly {
        id: string;
        kind: OpenFOAMThermalEnergyTermKind;
        label: string;
        region?: string;
        patch?: string;
        pairId?: string;
        state: OpenFOAMThermalEnergyTermState;
        valueJ?: number;
        unit: 'J';
        counted: boolean;
        method: 'composite-trapezoidal' | 'declared-zero';
        sampleCount: number;
        largestSpacingS?: number;
        coveredFraction: number;
        zeroBasis?: string;
        signConvention: string;
        source: string;
        detail?: string;
    }[];
    interfaceChecks: readonly OpenFOAMThermalEnergyInterfaceCheck[];
    totals: {
        boundaryJ: OpenFOAMThermalEnergyContributionTotal;
        sourceJ: OpenFOAMThermalEnergyContributionTotal;
        storageJ: OpenFOAMThermalEnergyStorageTotal;
        residualJ: OpenFOAMThermalEnergyResidual;
    };
    gaps: readonly OpenFOAMThermalBudgetGap[];
    source?: string;
}

/** Convert an integrated budget into a units-preserving report section. */
export function thermalEnergyBudgetReportEvidence(budget: OpenFOAMThermalEnergyBudget): OpenFOAMThermalEnergyReportSection {
    return {
        method: budget.method,
        scope: budget.scope,
        interval: budget.interval,
        cadence: budget.cadence,
        coverage: budget.coverage,
        terms: budget.terms.map((term) => ({
            id: term.id,
            kind: term.kind,
            label: term.label,
            ...(term.region === undefined ? {} : { region: term.region }),
            ...(term.patch === undefined ? {} : { patch: term.patch }),
            ...(term.pairId === undefined ? {} : { pairId: term.pairId }),
            state: term.state,
            ...(term.valueJ === undefined ? {} : { valueJ: term.valueJ }),
            unit: term.unit,
            counted: term.counted,
            method: term.method,
            sampleCount: term.sampleCount,
            ...(term.largestSpacingS === undefined ? {} : { largestSpacingS: term.largestSpacingS }),
            coveredFraction: term.coveredFraction,
            ...(term.zeroBasis === undefined ? {} : { zeroBasis: term.zeroBasis }),
            signConvention: term.signConvention,
            source: term.source,
            ...(term.detail === undefined ? {} : { detail: term.detail })
        })),
        interfaceChecks: budget.interfaceChecks,
        totals: budget.totals,
        gaps: budget.gaps,
        ...(budget.source === undefined ? {} : { source: budget.source })
    };
}

/** Short integrated-budget label used by the Results panel. */
export function thermalEnergyBudgetStatusLabel(budget: OpenFOAMThermalEnergyBudget): string {
    if (budget.coverage.state === 'incomplete' || budget.totals.residualJ.verdict === 'unavailable') {
        return 'Incomplete coverage';
    }
    return budget.totals.residualJ.verdict === 'passed' ? 'Complete and balanced' : 'Outside tolerance';
}
