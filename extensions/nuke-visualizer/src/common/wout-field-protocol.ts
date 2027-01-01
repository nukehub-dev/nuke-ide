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
 * Read-only interior magnetic-field magnitudes for symmetric VMEC equilibria
 * (protocol version 1).
 *
 * The field payload is returned by the dedicated `loadWoutField` RPC after
 * the backend re-hashes the original NetCDF and confirms the validated
 * geometry artifact basename. The response contains no paths and only the
 * exact scalar and provenance keys below.
 */

import type { WoutSnapshot } from './wout-protocol';

export const WOUT_FIELD_PROTOCOL_VERSION = 1;
export const WOUT_FIELD_INTERPOLATION = 'linear-half-grid';
export const WOUT_FIELD_UNIT = 'T';
export const WOUT_FIELD_ANGLES_PER_PERIOD = 72;
export const WOUT_FIELD_THETA_COUNT = 120;
export const WOUT_FIELD_MAX_INTERIOR = 3;
export const WOUT_FIELD_MAX_ENTRIES = WOUT_FIELD_ANGLES_PER_PERIOD * WOUT_FIELD_THETA_COUNT * WOUT_FIELD_MAX_INTERIOR;
export const WOUT_FIELD_MAX_JSON_BYTES = 1024 * 1024;
export const WOUT_FIELD_MIN_NS = 3;
export const WOUT_FIELD_MAX_NS = 4096;
export const WOUT_FIELD_MIN_NFP = 1;
export const WOUT_FIELD_MAX_NFP = 12;
export const WOUT_FIELD_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

export interface WoutFieldSamples {
    readonly angles: number;
    readonly theta: number;
}

export interface WoutField {
    readonly version: 1;
    /** Full SHA-256 of the original NetCDF source at validation time. */
    readonly digest: string;
    readonly ns: number;
    readonly nfp: number;
    readonly samples: WoutFieldSamples;
    /** Ordered interior full-grid radius rows matching the validated geometry levels. */
    readonly rows: readonly number[];
    readonly interpolation: 'linear-half-grid';
    readonly unit: 'T';
    /** Nonnegative tesla magnitudes in `[angle][theta][interior]` order. */
    readonly magnitudes: readonly (readonly (readonly number[])[])[];
}

export class WoutFieldProtocolError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'WoutFieldProtocolError';
    }
}

const FIELD_KEYS = new Set(['version', 'digest', 'ns', 'nfp', 'samples', 'rows', 'interpolation', 'unit', 'magnitudes']);
const SAMPLE_KEYS = new Set(['angles', 'theta']);

function fail(message: string): never {
    throw new WoutFieldProtocolError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertAllowedKeys(value: Record<string, unknown>, allowed: Set<string>, label: string): void {
    for (const key of Object.keys(value)) {
        if (!allowed.has(key)) {
            fail(`Unexpected field in ${label}: ${key}`);
        }
    }
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function utf8ByteLength(text: string): number {
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(text).length;
    }
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                i++;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

/** Validate a parsed JSON value against the v1 WoutField schema. */
export function decodeWoutField(value: unknown): WoutField {
    if (!isRecord(value)) {
        fail('Wout field must be a JSON object');
    }
    assertAllowedKeys(value, FIELD_KEYS, 'Wout field');
    if (value.version !== WOUT_FIELD_PROTOCOL_VERSION) {
        fail(`Unsupported Wout field version: ${String(value.version)}`);
    }
    const digest = value.digest;
    if (typeof digest !== 'string' || !WOUT_FIELD_DIGEST_PATTERN.test(digest)) {
        fail('digest must be a lowercase 64-character SHA-256 hex string');
    }
    const ns = value.ns;
    if (typeof ns !== 'number' || !Number.isInteger(ns) || ns < WOUT_FIELD_MIN_NS || ns > WOUT_FIELD_MAX_NS) {
        fail(`ns must be an integer between ${WOUT_FIELD_MIN_NS} and ${WOUT_FIELD_MAX_NS}`);
    }
    const nfp = value.nfp;
    if (typeof nfp !== 'number' || !Number.isInteger(nfp) || nfp < WOUT_FIELD_MIN_NFP || nfp > WOUT_FIELD_MAX_NFP) {
        fail(`nfp must be an integer between ${WOUT_FIELD_MIN_NFP} and ${WOUT_FIELD_MAX_NFP}`);
    }
    if (!isRecord(value.samples)) {
        fail('samples must be an object');
    }
    assertAllowedKeys(value.samples, SAMPLE_KEYS, 'samples');
    if (value.samples.angles !== WOUT_FIELD_ANGLES_PER_PERIOD) {
        fail(`samples.angles must be ${WOUT_FIELD_ANGLES_PER_PERIOD}`);
    }
    if (value.samples.theta !== WOUT_FIELD_THETA_COUNT) {
        fail(`samples.theta must be ${WOUT_FIELD_THETA_COUNT}`);
    }
    if (value.interpolation !== WOUT_FIELD_INTERPOLATION) {
        fail(`interpolation must be ${WOUT_FIELD_INTERPOLATION}`);
    }
    if (value.unit !== WOUT_FIELD_UNIT) {
        fail(`unit must be ${WOUT_FIELD_UNIT}`);
    }
    const rowsRaw = value.rows;
    if (!Array.isArray(rowsRaw) || rowsRaw.length < 1 || rowsRaw.length > WOUT_FIELD_MAX_INTERIOR) {
        fail(`rows must contain between 1 and ${WOUT_FIELD_MAX_INTERIOR} interior radius indices`);
    }
    const rows: number[] = [];
    let previousRow = 0;
    for (let index = 0; index < rowsRaw.length; index++) {
        const row = rowsRaw[index];
        if (typeof row !== 'number' || !Number.isInteger(row) || row <= previousRow || row >= ns - 1) {
            fail('rows must be strictly increasing interior full-grid indices within 1..ns-2');
        }
        rows.push(row);
        previousRow = row;
    }
    const magnitudesRaw = value.magnitudes;
    if (!Array.isArray(magnitudesRaw) || magnitudesRaw.length !== WOUT_FIELD_ANGLES_PER_PERIOD) {
        fail(`magnitudes must have ${WOUT_FIELD_ANGLES_PER_PERIOD} angle planes`);
    }
    if (WOUT_FIELD_ANGLES_PER_PERIOD * WOUT_FIELD_THETA_COUNT * rows.length > WOUT_FIELD_MAX_ENTRIES) {
        fail('magnitudes exceed the bounded field entry limit');
    }
    const magnitudes: number[][][] = [];
    for (let angle = 0; angle < WOUT_FIELD_ANGLES_PER_PERIOD; angle++) {
        const plane = magnitudesRaw[angle];
        if (!Array.isArray(plane) || plane.length !== WOUT_FIELD_THETA_COUNT) {
            fail(`magnitudes[${angle}] must have ${WOUT_FIELD_THETA_COUNT} theta samples`);
        }
        const thetaPlane: number[][] = [];
        for (let theta = 0; theta < WOUT_FIELD_THETA_COUNT; theta++) {
            const interior = plane[theta];
            if (!Array.isArray(interior) || interior.length !== rows.length) {
                fail(`magnitudes[${angle}][${theta}] must have ${rows.length} interior values`);
            }
            const values: number[] = [];
            for (let rowIndex = 0; rowIndex < interior.length; rowIndex++) {
                const magnitude = interior[rowIndex];
                if (!isFiniteNumber(magnitude)) {
                    fail(`magnitudes[${angle}][${theta}][${rowIndex}] must be a finite number`);
                }
                if (magnitude < 0) {
                    fail(`magnitudes[${angle}][${theta}][${rowIndex}] must be nonnegative`);
                }
                values.push(magnitude);
            }
            thetaPlane.push(values);
        }
        magnitudes.push(thetaPlane);
    }
    return {
        version: WOUT_FIELD_PROTOCOL_VERSION,
        digest,
        ns,
        nfp,
        samples: { angles: WOUT_FIELD_ANGLES_PER_PERIOD, theta: WOUT_FIELD_THETA_COUNT },
        rows,
        interpolation: WOUT_FIELD_INTERPOLATION,
        unit: WOUT_FIELD_UNIT,
        magnitudes
    };
}

/** Parse bounded JSON stdout and validate it against the v1 field schema. */
export function parseWoutFieldJson(text: string): WoutField {
    if (typeof text !== 'string') {
        fail('Wout field JSON payload must be a string');
    }
    if (utf8ByteLength(text) > WOUT_FIELD_MAX_JSON_BYTES) {
        fail(`Wout field JSON payload exceeds the ${WOUT_FIELD_MAX_JSON_BYTES} byte budget`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        fail(`Invalid Wout field JSON payload: ${message}`);
    }
    return decodeWoutField(parsed);
}

/**
 * Require a field payload to describe the same equilibrium sampling and
 * interior full-grid rows as the validated geometry snapshot. Returns an
 * actionable failure message, or undefined when the payload matches.
 */
export function validateWoutFieldForSnapshot(field: WoutField, snapshot: WoutSnapshot): string | undefined {
    if (field.ns !== snapshot.ns || field.nfp !== snapshot.nfp) {
        return 'Field data does not match the loaded equilibrium dimensions.';
    }
    if (field.samples.angles !== snapshot.anglesPerPeriod || field.samples.theta !== snapshot.thetaCount) {
        return 'Field data does not match the loaded equilibrium sampling.';
    }
    const interiorRows = snapshot.levels
        .map((level) => level.index)
        .filter((index) => index > 0 && index < snapshot.ns - 1)
        .sort((left, right) => left - right);
    if (field.rows.length !== interiorRows.length || field.rows.some((row, index) => row !== interiorRows[index])) {
        return 'Field data does not match the interior surfaces of the loaded equilibrium.';
    }
    return undefined;
}
