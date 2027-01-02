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
 * Read-only symmetric VMEC equilibrium snapshot (protocol version 1).
 *
 * The backend converts one supported symmetric `wout*.nc` file once and
 * returns a bounded JSON snapshot plus the derivative VTP path. The frontend
 * validates this payload with {@link decodeWoutSnapshot} before rendering.
 * All geometry is in metres; `rz` is a flattened C-order buffer of
 * `[angle][theta][level][R,Z]`.
 */

export const WOUT_PROTOCOL_VERSION = 1;
export const WOUT_ANGLES_PER_PERIOD = 72;
export const WOUT_THETA_COUNT = 120;
export const WOUT_MAX_JSON_BYTES = 4 * 1024 * 1024;
export const WOUT_MAX_VTP_BYTES = 32 * 1024 * 1024;
export const WOUT_MAX_SOURCE_BYTES = 128 * 1024 * 1024;
export const WOUT_MIN_NS = 3;
export const WOUT_MAX_NS = 4096;
export const WOUT_MIN_NFP = 1;
export const WOUT_MAX_NFP = 12;
export const WOUT_MIN_LEVELS = 2;
export const WOUT_MAX_LEVELS = 4;
export const WOUT_MAX_WARNINGS = 16;
export const WOUT_MAX_WARNING_LENGTH = 512;
export const WOUT_MAX_VTK_PATH_LENGTH = 4096;

export interface WoutLevel {
    /** Zero-based radius row index (never the axis). */
    index: number;
    /** Normalized toroidal flux at that row. */
    s: number;
}

export interface WoutProfiles {
    /** Full-grid normalized toroidal flux, strictly increasing from 0 to 1. */
    s: number[];
    /** Optional full-grid rotational transform (dimensionless). */
    iotaf?: number[];
    /** Optional full-grid pressure (Pa). */
    presf?: number[];
}

export interface WoutSnapshot {
    version: 1;
    vtkPath: string;
    nfp: number;
    ns: number;
    periodDeg: number;
    ierFlag: number | null;
    levels: WoutLevel[];
    anglesPerPeriod: number;
    thetaCount: number;
    rz: number[];
    profiles: WoutProfiles;
    warnings: string[];
}

export class WoutProtocolError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'WoutProtocolError';
    }
}

const SNAPSHOT_KEYS = new Set([
    'version',
    'vtkPath',
    'nfp',
    'ns',
    'periodDeg',
    'ierFlag',
    'levels',
    'anglesPerPeriod',
    'thetaCount',
    'rz',
    'profiles',
    'warnings'
]);
const PROFILE_KEYS = new Set(['s', 'iotaf', 'presf']);
const LEVEL_KEYS = new Set(['index', 's']);

function fail(message: string): never {
    throw new WoutProtocolError(message);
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

function assertFiniteNumberArray(value: unknown, length: number, label: string): number[] {
    if (!Array.isArray(value)) {
        fail(`${label} must be an array of ${length} finite numbers`);
    }
    if (value.length !== length) {
        fail(`${label} has ${value.length} entries; expected ${length}`);
    }
    for (let i = 0; i < value.length; i++) {
        if (!isFiniteNumber(value[i])) {
            fail(`${label}[${i}] must be a finite number`);
        }
    }
    return value as number[];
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

/** Offset of the R value for one sample in the flattened `rz` buffer (Z follows at +1). */
export function woutRzOffset(thetaCount: number, levelCount: number, angleIndex: number, thetaIndex: number, levelIndex: number): number {
    return 2 * ((angleIndex * thetaCount + thetaIndex) * levelCount + levelIndex);
}

/** Validate a parsed JSON value against the v1 WoutSnapshot schema. */
export function decodeWoutSnapshot(value: unknown): WoutSnapshot {
    if (!isRecord(value)) {
        fail('Wout snapshot must be a JSON object');
    }
    assertAllowedKeys(value, SNAPSHOT_KEYS, 'Wout snapshot');

    if (value.version !== WOUT_PROTOCOL_VERSION) {
        fail(`Unsupported Wout snapshot version: ${String(value.version)}`);
    }

    const vtkPath = value.vtkPath;
    if (typeof vtkPath !== 'string' || vtkPath.length === 0 || vtkPath.length > WOUT_MAX_VTK_PATH_LENGTH || vtkPath.includes('\0')) {
        fail('vtkPath must be a non-empty bounded path string');
    }

    const nfp = value.nfp;
    if (typeof nfp !== 'number' || !Number.isInteger(nfp) || nfp < WOUT_MIN_NFP || nfp > WOUT_MAX_NFP) {
        fail(`nfp must be an integer between ${WOUT_MIN_NFP} and ${WOUT_MAX_NFP}`);
    }
    const ns = value.ns;
    if (typeof ns !== 'number' || !Number.isInteger(ns) || ns < WOUT_MIN_NS || ns > WOUT_MAX_NS) {
        fail(`ns must be an integer between ${WOUT_MIN_NS} and ${WOUT_MAX_NS}`);
    }
    const periodDeg = value.periodDeg;
    if (!isFiniteNumber(periodDeg) || periodDeg !== 360 / nfp) {
        fail(`periodDeg must equal 360 / nfp (${360 / nfp})`);
    }
    if (value.anglesPerPeriod !== WOUT_ANGLES_PER_PERIOD) {
        fail(`anglesPerPeriod must be ${WOUT_ANGLES_PER_PERIOD}`);
    }
    if (value.thetaCount !== WOUT_THETA_COUNT) {
        fail(`thetaCount must be ${WOUT_THETA_COUNT}`);
    }

    const ierFlag = value.ierFlag;
    if (ierFlag !== null && (typeof ierFlag !== 'number' || !Number.isSafeInteger(ierFlag))) {
        fail('ierFlag must be a safe integer or null');
    }

    const profilesRaw = value.profiles;
    if (!isRecord(profilesRaw)) {
        fail('profiles must be an object');
    }
    assertAllowedKeys(profilesRaw, PROFILE_KEYS, 'profiles');
    const profileS = assertFiniteNumberArray(profilesRaw.s, ns, 'profiles.s');
    if (profileS[0] !== 0) {
        fail('profiles.s must start at 0');
    }
    if (profileS[ns - 1] !== 1) {
        fail('profiles.s must end at 1');
    }
    for (let i = 1; i < profileS.length; i++) {
        if (!(profileS[i] > profileS[i - 1])) {
            fail('profiles.s must be strictly increasing');
        }
    }
    const profiles: WoutProfiles = { s: profileS };
    if (profilesRaw.iotaf !== undefined) {
        profiles.iotaf = assertFiniteNumberArray(profilesRaw.iotaf, ns, 'profiles.iotaf');
    }
    if (profilesRaw.presf !== undefined) {
        profiles.presf = assertFiniteNumberArray(profilesRaw.presf, ns, 'profiles.presf');
    }

    const levelsRaw = value.levels;
    if (!Array.isArray(levelsRaw) || levelsRaw.length < WOUT_MIN_LEVELS || levelsRaw.length > WOUT_MAX_LEVELS) {
        fail(`levels must contain between ${WOUT_MIN_LEVELS} and ${WOUT_MAX_LEVELS} entries`);
    }
    const levels: WoutLevel[] = [];
    let previousIndex = 0;
    for (let i = 0; i < levelsRaw.length; i++) {
        const raw = levelsRaw[i];
        if (!isRecord(raw)) {
            fail(`levels[${i}] must be an object`);
        }
        assertAllowedKeys(raw, LEVEL_KEYS, `levels[${i}]`);
        const index = raw.index;
        const s = raw.s;
        if (typeof index !== 'number' || !Number.isInteger(index) || index <= previousIndex || index >= ns) {
            fail('levels must have strictly increasing radius indices within 1..ns-1');
        }
        if (index === 0) {
            fail('levels must exclude the magnetic axis');
        }
        if (!isFiniteNumber(s) || !(s > 0 && s <= 1)) {
            fail('levels s must be finite and within (0, 1]');
        }
        if (s !== profileS[index]) {
            fail('levels s must match the radius row in profiles.s');
        }
        levels.push({ index, s });
        previousIndex = index;
    }
    const boundary = levels[levels.length - 1];
    if (boundary.index !== ns - 1 || boundary.s !== 1) {
        fail('The largest level must be the plasma boundary (last radius row, s = 1)');
    }
    if (!levels.some((level) => level.index > 0 && level.index < ns - 1)) {
        fail('levels must include at least one interior surface');
    }

    const rzLength = WOUT_ANGLES_PER_PERIOD * WOUT_THETA_COUNT * levels.length * 2;
    const rz = assertFiniteNumberArray(value.rz, rzLength, 'rz');

    const warningsRaw = value.warnings;
    if (!Array.isArray(warningsRaw) || warningsRaw.length > WOUT_MAX_WARNINGS) {
        fail(`warnings must be an array with at most ${WOUT_MAX_WARNINGS} entries`);
    }
    const warnings: string[] = [];
    for (let i = 0; i < warningsRaw.length; i++) {
        const warning = warningsRaw[i];
        if (typeof warning !== 'string' || warning.length === 0 || warning.length > WOUT_MAX_WARNING_LENGTH || warning.includes('\0')) {
            fail(`warnings[${i}] must be a short non-empty string`);
        }
        warnings.push(warning);
    }

    return {
        version: WOUT_PROTOCOL_VERSION,
        vtkPath,
        nfp,
        ns,
        periodDeg,
        ierFlag,
        levels,
        anglesPerPeriod: WOUT_ANGLES_PER_PERIOD,
        thetaCount: WOUT_THETA_COUNT,
        rz,
        profiles,
        warnings
    };
}

/** Parse the bounded JSON stdout payload and validate it against the v1 schema. */
export function parseWoutSnapshotJson(text: string): WoutSnapshot {
    if (typeof text !== 'string') {
        fail('Wout JSON payload must be a string');
    }
    if (utf8ByteLength(text) > WOUT_MAX_JSON_BYTES) {
        fail(`Wout JSON payload exceeds the ${WOUT_MAX_JSON_BYTES} byte budget`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        fail(`Invalid Wout JSON payload: ${message}`);
    }
    return decodeWoutSnapshot(parsed);
}
