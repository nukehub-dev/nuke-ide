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
 * Pure conversion of measured CHT and heated balances into saved-run
 * conservation evidence.
 *
 * The backend already measures signed balances: `sampleInterface` returns
 * common written fluid and solid interface heat fluxes, and `sampleCase`
 * returns a sensible heat budget for heated custom attempts. This module only
 * validates and labels those values. It never solves, samples a case, or turns
 * a missing term into a pass.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { OpenFOAMConservationEvidence } from '../../common/openfoam-review';
import type { OpenFOAMInterfaceSample } from '../../common/openfoam-studio-protocol';

/** Absolute floor applied to every measured heat balance, in watts. */
export const OPENFOAM_CONSERVATION_ABSOLUTE_FLOOR_W = 1;

/**
 * Relative tolerance for fluid–solid interface heat.
 *
 * The wallHeatFlux function object accumulates face fluxes in double
 * precision, so the remaining disagreement after a converged write is
 * discretisation and field-mapping noise. Half a percent catches a sign error
 * or a substantially lost side while tolerating face-flux cancellation.
 */
export const OPENFOAM_CHT_CONSERVATION_RELATIVE_TOLERANCE = 0.005;

/**
 * Relative tolerance for the heated sensible heat budget.
 *
 * The storage term is a finite difference between successive written
 * inventories, and wall heat is an optional measured term, so one percent of
 * the net input power is the documented comparison tolerance. The absolute
 * floor keeps a near-zero input from demanding sub-watt agreement.
 */
export const OPENFOAM_HEATED_CONSERVATION_RELATIVE_TOLERANCE = 0.01;

/** Source label recorded on interface-heat evidence. */
export const OPENFOAM_CHT_CONSERVATION_SOURCE = 'sampleInterface interface heat';

/** Source label recorded on heated sensible-heat evidence. */
export const OPENFOAM_HEATED_CONSERVATION_SOURCE = 'sampleCase sensible heat balance';

/** Written-time keys emitted by `openfoam_custom._thermal_budget`. */
export const OPENFOAM_HEATED_RESIDUAL_KEY = 'Sensible heat balance residual (W)';
export const OPENFOAM_HEATED_ADDED_HEAT_KEY = 'Added heat (W)';
export const OPENFOAM_HEATED_WALL_HEAT_KEY = 'Wall heat input (W)';
export const OPENFOAM_HEATED_OUTWARD_KEY = 'Net outward sensible heat (W)';
export const OPENFOAM_HEATED_STORAGE_KEY = 'Sensible heat storage rate (W)';
export const OPENFOAM_HEATED_RELATIVE_RESIDUAL_KEY = 'Relative sensible heat residual (%)';

/** Configurable tolerance for one measured balance. */
export interface OpenFOAMConservationTolerance {
    /** Absolute floor in watts. Defaults to {@link OPENFOAM_CONSERVATION_ABSOLUTE_FLOOR_W}. */
    absoluteWatts?: number;
    /** Relative fraction of the entering or input power. A missing or invalid value uses the source default. */
    relativeFraction?: number;
}

/** Options for one conversion. */
export interface OpenFOAMConservationConversionOptions {
    tolerance?: OpenFOAMConservationTolerance;
    /** Override the recorded producer label. */
    source?: string;
    /** Time unit already used by the sampled written times. Defaults to `s`. */
    timeUnit?: 's' | 'h';
}

/** A usable conversion or an honest reason. */
export type OpenFOAMConservationConversion =
    { state: 'available'; evidence: OpenFOAMConservationEvidence } | { state: 'unavailable'; reason: string };

/** One `sampleCase` written-time row. */
export interface OpenFOAMHeatedBalanceRow {
    time: number;
    values: Record<string, number | undefined>;
}

const MAX_REASON_LENGTH = 240;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function boundedReason(text: string): string {
    return text
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_REASON_LENGTH);
}

function unavailable(reason: string): OpenFOAMConservationConversion {
    return { state: 'unavailable', reason: boundedReason(reason) };
}

function nonNegative(value: unknown): number | undefined {
    return finite(value) && value >= 0 ? value : undefined;
}

/** Resolve the absolute tolerance from the caller's override and the source default. */
function resolvedTolerance(
    reference: number | undefined,
    tolerance: OpenFOAMConservationTolerance | undefined,
    defaultRelativeFraction: number
): number {
    const floor = nonNegative(tolerance?.absoluteWatts) ?? OPENFOAM_CONSERVATION_ABSOLUTE_FLOOR_W;
    const relative = nonNegative(tolerance?.relativeFraction) ?? defaultRelativeFraction;
    return Math.max(floor, reference !== undefined && reference > 0 ? relative * reference : 0);
}

function resolvedTimeUnit(value: 's' | 'h' | undefined): 's' | 'h' | undefined {
    return value === undefined || value === 's' || value === 'h' ? (value ?? 's') : undefined;
}

function sourceLabel(value: string | undefined, fallback: string): string {
    const trimmed = value?.trim();
    return trimmed === undefined || trimmed.length === 0 ? fallback : trimmed.slice(0, 120);
}

/** Format one written time for the evidence window. */
export function conservationTimeLabel(value: number, unit: 's' | 'h' = 's'): string {
    const rounded = Number(value.toPrecision(6));
    return `${rounded} ${unit}`;
}

function consistentInterfaceSample(row: Record<string, unknown>): row is Record<string, unknown> & {
    time: number;
    fluidWatts: number;
    solidWatts: number;
    imbalanceWatts: number;
} {
    if (!finite(row.time) || row.time < 0 || !finite(row.fluidWatts) || !finite(row.solidWatts) || !finite(row.imbalanceWatts)) {
        return false;
    }
    const sum = row.fluidWatts + row.solidWatts;
    const scale = Math.max(1, Math.abs(sum), Math.abs(row.imbalanceWatts));
    return Math.abs(row.imbalanceWatts - sum) <= 1e-9 + 1e-12 * scale;
}

/**
 * Convert `sampleInterface` rows into evidence from the latest common write.
 *
 * Positive `fluidWatts` enters the fluid and positive `solidWatts` enters the
 * solid, so a conserving interface sums to zero. The backend returns at most
 * the 200 newest common written times. Only the latest usable sample is
 * judged; the evaluated window is that exact write, so a window is never
 * claimed to cover writes that were not checked. A single sample is not enough
 * to establish a conservation window and returns a reason instead of a
 * verdict.
 */
export function conservationFromInterfaceSeries(
    series: readonly OpenFOAMInterfaceSample[] | undefined,
    options: OpenFOAMConservationConversionOptions = {}
): OpenFOAMConservationConversion {
    const unit = resolvedTimeUnit(options.timeUnit);
    if (unit === undefined) {
        return unavailable('The interface sample time unit is not supported.');
    }
    if (!Array.isArray(series) || series.length === 0) {
        return unavailable('The attempt has no common written fluid–solid interface samples.');
    }
    const samples = series
        .filter((row): row is OpenFOAMInterfaceSample => isRecord(row) && consistentInterfaceSample(row))
        .sort((left, right) => left.time - right.time);
    if (samples.length === 0) {
        return unavailable('No interface sample has finite fluid and solid heat in watts.');
    }
    if (samples.length < 2) {
        return unavailable('Only one common written interface sample is available; conservation needs a written-time window.');
    }
    const latest = samples[samples.length - 1];
    const reference = Math.max(Math.abs(latest.fluidWatts), Math.abs(latest.solidWatts));
    const tolerance = resolvedTolerance(reference, options.tolerance, OPENFOAM_CHT_CONSERVATION_RELATIVE_TOLERANCE);
    const time = conservationTimeLabel(latest.time, unit);
    return {
        state: 'available',
        evidence: {
            imbalance: latest.imbalanceWatts,
            ...(reference > 0 ? { reference } : {}),
            tolerance,
            unit: 'W',
            terms: ['fluid interface heat', 'solid interface heat'],
            source: sourceLabel(options.source, OPENFOAM_CHT_CONSERVATION_SOURCE),
            window: { from: time, to: time }
        }
    };
}

function heatRow(row: OpenFOAMHeatedBalanceRow): boolean {
    return (
        finite(row.values[OPENFOAM_HEATED_RESIDUAL_KEY]) ||
        finite(row.values[OPENFOAM_HEATED_ADDED_HEAT_KEY]) ||
        finite(row.values[OPENFOAM_HEATED_WALL_HEAT_KEY]) ||
        finite(row.values[OPENFOAM_HEATED_OUTWARD_KEY]) ||
        finite(row.values[OPENFOAM_HEATED_STORAGE_KEY]) ||
        finite(row.values[OPENFOAM_HEATED_RELATIVE_RESIDUAL_KEY])
    );
}

function finiteValue(row: OpenFOAMHeatedBalanceRow, key: string): number | undefined {
    const value = row.values[key];
    return finite(value) ? value : undefined;
}

function hasUnitMismatch(rows: readonly OpenFOAMHeatedBalanceRow[]): boolean {
    return rows.some((row) =>
        Object.keys(row.values).some(
            (key) => /^Sensible heat balance residual \(\S+\)$/.test(key) && key !== OPENFOAM_HEATED_RESIDUAL_KEY && finite(row.values[key])
        )
    );
}

/**
 * Convert heated `sampleCase` rows into a signed sensible heat balance.
 *
 * The sampler writes `Sensible heat balance residual (W)` only when the added
 * heat, net outward sensible heat, and storage rate are available. The latest
 * written row carrying heat terms is used; a later incomplete row is not
 * silently replaced by an older balance. The evaluated window is the storage
 * interval from the preceding written row to that row.
 */
export function conservationFromHeatedSeries(
    series: readonly OpenFOAMHeatedBalanceRow[] | undefined,
    options: OpenFOAMConservationConversionOptions = {}
): OpenFOAMConservationConversion {
    const unit = resolvedTimeUnit(options.timeUnit);
    if (unit === undefined) {
        return unavailable('The heated balance time unit is not supported.');
    }
    if (!Array.isArray(series) || series.length === 0) {
        return unavailable('The attempt has no written thermal balance rows.');
    }
    const rows = series
        .filter((row): row is OpenFOAMHeatedBalanceRow => isRecord(row) && finite(row.time) && row.time >= 0 && isRecord(row.values))
        .map((row) => ({ time: row.time, values: row.values }))
        .sort((left, right) => left.time - right.time);
    if (rows.length === 0) {
        return unavailable('The attempt has no written thermal balance rows.');
    }
    const latestHeat = rows.filter((row) => heatRow(row)).pop();
    if (latestHeat === undefined) {
        return unavailable('The attempt has no sensible heat balance rows.');
    }
    const lastWritten = rows[rows.length - 1];
    if (lastWritten.time > latestHeat.time) {
        return unavailable('The latest written time has no complete sensible heat balance.');
    }
    const residual = finiteValue(latestHeat, OPENFOAM_HEATED_RESIDUAL_KEY);
    if (residual === undefined) {
        if (hasUnitMismatch(rows) || finiteValue(latestHeat, OPENFOAM_HEATED_RELATIVE_RESIDUAL_KEY) !== undefined) {
            return unavailable('The attempt reports a relative or non-watt heat residual, not a signed watt balance.');
        }
        return unavailable('The latest written heat row has no complete sensible heat balance residual.');
    }
    const previous = rows.filter((row) => row.time < latestHeat.time && heatRow(row)).pop();
    if (previous === undefined) {
        return unavailable('The latest sensible heat balance row has no preceding heat row for its storage window.');
    }

    const added = finiteValue(latestHeat, OPENFOAM_HEATED_ADDED_HEAT_KEY);
    const wall = finiteValue(latestHeat, OPENFOAM_HEATED_WALL_HEAT_KEY);
    const outward = finiteValue(latestHeat, OPENFOAM_HEATED_OUTWARD_KEY);
    const storage = finiteValue(latestHeat, OPENFOAM_HEATED_STORAGE_KEY);
    const missingTerms: string[] = [];
    if (added === undefined) {
        missingTerms.push('added heating power');
    }
    if (outward === undefined) {
        missingTerms.push('net outward sensible heat');
    }
    if (storage === undefined) {
        missingTerms.push('sensible heat storage rate');
    }
    const terms = [
        ...(added === undefined ? [] : ['added heating power']),
        ...(wall === undefined ? [] : ['wall heat input']),
        ...(outward === undefined ? [] : ['net outward sensible heat']),
        ...(storage === undefined ? [] : ['sensible heat storage rate'])
    ];
    const reference = added === undefined && wall === undefined ? undefined : Math.abs((added ?? 0) + (wall ?? 0));
    const tolerance = resolvedTolerance(reference, options.tolerance, OPENFOAM_HEATED_CONSERVATION_RELATIVE_TOLERANCE);
    return {
        state: 'available',
        evidence: {
            imbalance: residual,
            ...(reference === undefined ? {} : { reference }),
            tolerance,
            unit: 'W',
            ...(terms.length === 0 ? {} : { terms }),
            ...(missingTerms.length === 0 ? {} : { missingTerms }),
            source: sourceLabel(options.source, OPENFOAM_HEATED_CONSERVATION_SOURCE),
            window: {
                from: conservationTimeLabel(previous.time, unit),
                to: conservationTimeLabel(latestHeat.time, unit)
            }
        }
    };
}
