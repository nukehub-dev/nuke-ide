// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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
 * In-memory frozen pins and explicit scientific comparison helpers.
 *
 * Pins are immutable snapshots keyed by transient output identity; later
 * updates never mutate an existing pin. Capacity is bounded and never evicts
 * silently: callers must release a pin explicitly. No function infers
 * statistical significance or converts/interpolates units or grids.
 */

export interface ResultSourceIdentity {
    documentKey: string;
    cellHandle: number;
    cellId?: string;
    outputId: string;
    runId?: string;
    executionGeneration?: number;
    revision?: number;
    payloadRevision?: string;
}

export interface ResultPinInput {
    pinId: string;
    label: string;
    pinnedAt: number;
    source: ResultSourceIdentity;
    /** Safe root-relative notebook display label; never an absolute path. */
    sourceLabel?: string;
    /** User-facing source cell label captured at pin time; never the internal handle. */
    sourceCellLabel?: string;
    targetDisplayName?: string;
    runLabel?: string;
    outputId: string;
    mime: string;
    /** Immutable canonical data; deep-cloned on pin. */
    data: unknown;
    field?: string;
    axes?: { x?: string; y?: string };
    units?: string;
    quantity?: string;
    normalization?: string;
    score?: string;
    region?: string;
    coordinateGrid?: string;
    binEdges?: number[];
    bytes?: number;
}

export interface PinnedResult extends ResultPinInput {
    detached: boolean;
}

export interface ResultPinStoreOptions {
    maxPins?: number;
    maxBytes?: number;
}

export type PinResult = { ok: true; pin: PinnedResult } | { ok: false; reason: 'capacity' | 'duplicate' | 'invalid'; message: string };

const DEFAULT_MAX_PINS = 16;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;

function estimateBytes(data: unknown): number {
    try {
        const serialized = JSON.stringify(data);
        return typeof serialized === 'string' ? new TextEncoder().encode(serialized).byteLength : 0;
    } catch {
        return Number.POSITIVE_INFINITY;
    }
}

function cloneData<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

export class ResultPinStore {
    protected readonly pins = new Map<string, PinnedResult>();
    protected readonly maxPins: number;
    protected readonly maxBytes: number;

    constructor(options: ResultPinStoreOptions = {}) {
        this.maxPins = options.maxPins ?? DEFAULT_MAX_PINS;
        this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    }

    pin(input: ResultPinInput): PinResult {
        if (this.pins.has(input.pinId)) {
            return { ok: false, reason: 'duplicate', message: `Pin "${input.pinId}" already exists.` };
        }
        if (!input.pinId || !input.outputId || !input.mime || input.source.cellHandle < 0) {
            return { ok: false, reason: 'invalid', message: 'A pin requires an identity, source cell, output id and MIME type.' };
        }
        const bytes = input.bytes ?? estimateBytes(input.data);
        if (!Number.isFinite(bytes) || bytes > this.maxBytes) {
            return { ok: false, reason: 'capacity', message: 'This result is larger than the pin store limit.' };
        }
        if (this.pins.size >= this.maxPins || this.totalBytes() + bytes > this.maxBytes) {
            return {
                ok: false,
                reason: 'capacity',
                message: 'Pin capacity reached. Release an existing pin before pinning another result.'
            };
        }
        let data: unknown;
        try {
            data = cloneData(input.data);
        } catch {
            return { ok: false, reason: 'invalid', message: 'This result cannot be frozen as a portable snapshot.' };
        }
        const pin: PinnedResult = Object.freeze({
            ...input,
            data,
            bytes,
            detached: false
        }) as PinnedResult;
        this.pins.set(pin.pinId, pin);
        return { ok: true, pin };
    }

    list(): readonly PinnedResult[] {
        return [...this.pins.values()];
    }

    get(pinId: string): PinnedResult | undefined {
        return this.pins.get(pinId);
    }

    unpin(pinId: string): boolean {
        return this.pins.delete(pinId);
    }

    clear(): void {
        this.pins.clear();
    }

    totalBytes(): number {
        let total = 0;
        for (const pin of this.pins.values()) {
            total += pin.bytes ?? estimateBytes(pin.data);
        }
        return total;
    }

    /** Mark pins detached when their source cell or document is removed; never mutate frozen data. */
    detachSource(documentKey: string, cellHandle?: number): number {
        let changed = 0;
        for (const pin of this.pins.values()) {
            if (pin.source.documentKey !== documentKey) {
                continue;
            }
            if (cellHandle !== undefined && pin.source.cellHandle !== cellHandle) {
                continue;
            }
            if (!pin.detached) {
                this.pins.set(pin.pinId, Object.freeze({ ...pin, detached: true }));
                changed++;
            }
        }
        return changed;
    }
}

export interface ResultSeries {
    label: string;
    x: readonly number[];
    y: readonly number[];
    quantity?: string;
    units?: string;
    score?: string;
    normalization?: string;
    region?: string;
    field?: string;
    coordinateGrid?: string;
    binEdges?: readonly number[];
    axes?: { x?: string; y?: string };
    sampled?: boolean;
    shortened?: boolean;
}

export interface SeriesCompatibility {
    compatible: boolean;
    reasons: string[];
}

function compareOptional(label: string, left: unknown, right: unknown, reasons: string[]): void {
    if (left !== right) {
        reasons.push(`${label} differs (${String(left ?? 'unset')} vs ${String(right ?? 'unset')})`);
    }
}

function arraysEqual(left: readonly number[] | undefined, right: readonly number[] | undefined): boolean {
    if (!left || !right) {
        return left === right;
    }
    if (left.length !== right.length) {
        return false;
    }
    for (let i = 0; i < left.length; i++) {
        if (!Object.is(left[i], right[i])) {
            return false;
        }
    }
    return true;
}

/**
 * Check exact compatibility before overlay. Unknowns are incompatible; no unit
 * conversion, rebinning, interpolation or nearest-index matching is applied.
 */
export function checkSeriesCompatibility(baseline: ResultSeries, latest: ResultSeries): SeriesCompatibility {
    const reasons: string[] = [];
    compareOptional('quantity', baseline.quantity, latest.quantity, reasons);
    compareOptional('units', baseline.units, latest.units, reasons);
    compareOptional('score', baseline.score, latest.score, reasons);
    compareOptional('normalization', baseline.normalization, latest.normalization, reasons);
    compareOptional('region', baseline.region, latest.region, reasons);
    compareOptional('field', baseline.field, latest.field, reasons);
    compareOptional('coordinate grid', baseline.coordinateGrid, latest.coordinateGrid, reasons);
    compareOptional('x axis', baseline.axes?.x, latest.axes?.x, reasons);
    compareOptional('y axis', baseline.axes?.y, latest.axes?.y, reasons);
    if (!arraysEqual(baseline.binEdges, latest.binEdges)) {
        reasons.push('bin edges differ');
    }
    if (!arraysEqual(baseline.x, latest.x)) {
        reasons.push('sample x coordinates differ');
    }
    if (!baseline.quantity || !baseline.units || !latest.quantity || !latest.units) {
        reasons.push('quantity or units are unset');
    }
    return { compatible: reasons.length === 0, reasons };
}

export interface SignedDifferenceResult {
    /** latest minus baseline; null where either value is missing or non-finite. */
    difference: Array<number | null>;
    /** Masked indexes and reasons for uncomputable entries. */
    masked: Array<{ index: number; reason: string }>;
}

export function computeSignedDifference(baseline: readonly number[], latest: readonly number[]): SignedDifferenceResult {
    const length = Math.min(baseline.length, latest.length);
    const difference: Array<number | null> = [];
    const masked: Array<{ index: number; reason: string }> = [];
    for (let i = 0; i < length; i++) {
        const b = baseline[i];
        const l = latest[i];
        if (!Number.isFinite(b) || !Number.isFinite(l)) {
            difference.push(null);
            masked.push({ index: i, reason: 'non-finite input' });
            continue;
        }
        difference.push(l - b);
    }
    for (let i = length; i < Math.max(baseline.length, latest.length); i++) {
        difference.push(null);
        masked.push({ index: i, reason: 'sample count differs' });
    }
    return { difference, masked };
}

export interface RelativeDifferenceResult {
    /** (latest - baseline) / |baseline|; baseline zero or non-finite values are masked. */
    relative: Array<number | null>;
    masked: Array<{ index: number; reason: string }>;
    denominatorRule: 'absolute-baseline';
}

export function computeRelativeDifference(baseline: readonly number[], latest: readonly number[]): RelativeDifferenceResult {
    const length = Math.min(baseline.length, latest.length);
    const relative: Array<number | null> = [];
    const masked: Array<{ index: number; reason: string }> = [];
    for (let i = 0; i < length; i++) {
        const b = baseline[i];
        const l = latest[i];
        if (!Number.isFinite(b) || !Number.isFinite(l)) {
            relative.push(null);
            masked.push({ index: i, reason: 'non-finite input' });
            continue;
        }
        if (b === 0) {
            relative.push(null);
            masked.push({ index: i, reason: 'zero baseline denominator' });
            continue;
        }
        const value = (l - b) / Math.abs(b);
        if (!Number.isFinite(value)) {
            relative.push(null);
            masked.push({ index: i, reason: 'non-finite result' });
            continue;
        }
        relative.push(value);
    }
    for (let i = length; i < Math.max(baseline.length, latest.length); i++) {
        relative.push(null);
        masked.push({ index: i, reason: 'sample count differs' });
    }
    return { relative, masked, denominatorRule: 'absolute-baseline' };
}
