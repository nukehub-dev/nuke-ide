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
 * Versioned, pure-data inline mesh schema for portable notebook 3D previews.
 *
 * `application/vnd.nuke.mesh+json` carries finite positions, bounded triangle
 * indices and optional point/cell scalar arrays. Validation happens entirely
 * before allocation-heavy structures are trusted; no paths, scripts, images,
 * cameras, pickles or VTK XML are accepted.
 *
 * @module nuke-notebook/browser/results
 */

export const NUKE_MESH_MIME = 'application/vnd.nuke.mesh+json';
export const NUKE_MESH_SCHEMA_VERSION = 1;

export const MESH_LIMITS = {
    maxVertices: 50_000,
    maxTriangles: 100_000,
    maxFields: 4,
    maxRichItemBytes: 8 * 1024 * 1024,
    maxNameLength: 80,
    maxUnitLength: 40
} as const;

export interface NormalizedMeshField {
    readonly name: string;
    readonly association: 'point' | 'cell';
    readonly values: Float32Array;
    readonly range: readonly [number, number] | null;
    readonly unit?: string;
    readonly missingCount: number;
    readonly missingLabel?: string;
}

export interface NormalizedMesh {
    /** Derived from validated solid-color traces only, never read from mesh JSON. */
    readonly vertexColors?: Uint8Array;
    readonly schemaVersion: typeof NUKE_MESH_SCHEMA_VERSION;
    readonly positions: Float32Array;
    readonly indices: Uint32Array;
    readonly vertexCount: number;
    readonly triangleCount: number;
    readonly bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
    readonly fields: readonly NormalizedMeshField[];
    readonly name?: string;
    readonly unit?: string;
}

export type MeshParseResult = { readonly ok: true; readonly mesh: NormalizedMesh } | { readonly ok: false; readonly reason: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function own(record: Record<string, unknown>, key: string): unknown {
    return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function boundedLabel(value: unknown, maxLength: number): string | undefined | null {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== 'string') {
        return null;
    }
    const cleaned = value
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned || cleaned.length > maxLength) {
        return null;
    }
    return cleaned;
}

const TOP_LEVEL_KEYS = new Set(['version', 'name', 'unit', 'positions', 'triangles', 'fields']);
const FIELD_KEYS = new Set(['name', 'association', 'values', 'unit']);

/**
 * Validate and copy one inline mesh payload into bounded typed arrays.
 * Never mutates the input. Rejects wrong versions, unknown keys, ragged or
 * non-finite data, out-of-range indices, mismatched field lengths and
 * oversized meshes before allocating output buffers.
 */
export function parseNukeMeshJson(input: unknown): MeshParseResult {
    if (!isPlainObject(input)) {
        return { ok: false, reason: 'mesh payload must be an object' };
    }
    for (const key of Object.keys(input)) {
        if (!TOP_LEVEL_KEYS.has(key)) {
            return { ok: false, reason: `unsupported mesh field "${key}"` };
        }
    }
    if (own(input, 'version') !== NUKE_MESH_SCHEMA_VERSION) {
        return { ok: false, reason: `unsupported mesh schema version ${String(own(input, 'version'))}` };
    }
    const name = boundedLabel(own(input, 'name'), MESH_LIMITS.maxNameLength);
    if (name === null) {
        return { ok: false, reason: 'mesh name is invalid or too long' };
    }
    const unit = boundedLabel(own(input, 'unit'), MESH_LIMITS.maxUnitLength);
    if (unit === null) {
        return { ok: false, reason: 'mesh unit is invalid or too long' };
    }
    const rawPositions = own(input, 'positions');
    if (!Array.isArray(rawPositions) || rawPositions.length === 0 || rawPositions.length % 3 !== 0) {
        return { ok: false, reason: 'mesh positions must be a flat array of xyz triples' };
    }
    const vertexCount = rawPositions.length / 3;
    if (vertexCount > MESH_LIMITS.maxVertices) {
        return { ok: false, reason: `mesh exceeds the ${MESH_LIMITS.maxVertices}-vertex inline limit` };
    }
    const positions = new Float32Array(rawPositions.length);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let index = 0; index < rawPositions.length; index += 1) {
        const value = rawPositions[index];
        if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
            return { ok: false, reason: 'mesh positions contain a non-finite or non-numeric coordinate' };
        }
        positions[index] = Math.fround(value);
        const axis = index % 3;
        const stored = positions[index];
        if (stored < min[axis]) {
            min[axis] = stored;
        }
        if (stored > max[axis]) {
            max[axis] = stored;
        }
    }
    const rawTriangles = own(input, 'triangles');
    if (!Array.isArray(rawTriangles) || rawTriangles.length === 0 || rawTriangles.length % 3 !== 0) {
        return { ok: false, reason: 'mesh triangles must be a flat array of vertex index triples' };
    }
    const triangleCount = rawTriangles.length / 3;
    if (triangleCount > MESH_LIMITS.maxTriangles) {
        return { ok: false, reason: `mesh exceeds the ${MESH_LIMITS.maxTriangles}-triangle inline limit` };
    }
    const indices = new Uint32Array(rawTriangles.length);
    for (let index = 0; index < rawTriangles.length; index += 1) {
        const value = rawTriangles[index];
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= vertexCount) {
            return { ok: false, reason: 'mesh triangle index is out of range or not an integer' };
        }
        indices[index] = value;
    }
    const rawFields = own(input, 'fields');
    if (rawFields !== undefined && !Array.isArray(rawFields)) {
        return { ok: false, reason: 'mesh fields must be an array' };
    }
    const fieldList = (rawFields ?? []) as unknown[];
    if (fieldList.length > MESH_LIMITS.maxFields) {
        return { ok: false, reason: `mesh exceeds the ${MESH_LIMITS.maxFields}-field inline limit` };
    }
    const fields: NormalizedMeshField[] = [];
    const seenNames = new Set<string>();
    for (const rawField of fieldList) {
        if (!isPlainObject(rawField)) {
            return { ok: false, reason: 'mesh field must be an object' };
        }
        for (const key of Object.keys(rawField)) {
            if (!FIELD_KEYS.has(key)) {
                return { ok: false, reason: `unsupported mesh field property "${key}"` };
            }
        }
        const fieldName = boundedLabel(own(rawField, 'name'), MESH_LIMITS.maxNameLength);
        if (!fieldName) {
            return { ok: false, reason: 'mesh scalar field requires a bounded name' };
        }
        if (seenNames.has(fieldName)) {
            return { ok: false, reason: `mesh scalar field name "${fieldName}" is duplicated` };
        }
        seenNames.add(fieldName);
        const association = own(rawField, 'association');
        if (association !== 'point' && association !== 'cell') {
            return { ok: false, reason: `mesh scalar field "${fieldName}" association must be point or cell` };
        }
        const expectedLength = association === 'point' ? vertexCount : triangleCount;
        const rawValues = own(rawField, 'values');
        if (!Array.isArray(rawValues) || rawValues.length !== expectedLength) {
            return {
                ok: false,
                reason: `mesh scalar field "${fieldName}" values must match the ${association} count (${expectedLength})`
            };
        }
        const fieldUnit = boundedLabel(own(rawField, 'unit'), MESH_LIMITS.maxUnitLength);
        if (fieldUnit === null) {
            return { ok: false, reason: `mesh scalar field "${fieldName}" unit is invalid or too long` };
        }
        const values = new Float32Array(expectedLength);
        let fieldMin = Infinity;
        let fieldMax = -Infinity;
        let missingCount = 0;
        for (let index = 0; index < expectedLength; index += 1) {
            const raw = rawValues[index];
            if (raw === null || raw === undefined) {
                values[index] = Number.NaN;
                missingCount += 1;
                continue;
            }
            if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isFinite(Math.fround(raw))) {
                return { ok: false, reason: `mesh scalar field "${fieldName}" contains a non-finite value` };
            }
            const stored = Math.fround(raw);
            values[index] = stored;
            if (stored < fieldMin) {
                fieldMin = stored;
            }
            if (stored > fieldMax) {
                fieldMax = stored;
            }
        }
        const range: readonly [number, number] | null = missingCount === expectedLength ? null : [fieldMin, fieldMax];
        fields.push({
            name: fieldName,
            association,
            values,
            range,
            ...(fieldUnit ? { unit: fieldUnit } : {}),
            missingCount,
            ...(missingCount > 0 ? { missingLabel: 'Missing values are not colored.' } : {})
        });
    }
    return {
        ok: true,
        mesh: {
            schemaVersion: NUKE_MESH_SCHEMA_VERSION,
            positions,
            indices,
            vertexCount,
            triangleCount,
            bounds: { min, max },
            fields,
            ...(name ? { name } : {}),
            ...(unit ? { unit } : {})
        }
    };
}

/** Color-by selections supported by the inline mesh preview. */
export function meshColorByOptions(mesh: NormalizedMesh): readonly string[] {
    return ['Solid Color', ...mesh.fields.map((field) => `${field.association === 'point' ? 'Point' : 'Cell'}: ${field.name}`)];
}

/** Plain-text summary lines for non-pointer inspection of the mesh. */
export function describeMesh(mesh: NormalizedMesh): readonly string[] {
    const size = mesh.bounds.max.map((value, axis) => value - mesh.bounds.min[axis]);
    const unit = mesh.unit ? ` ${mesh.unit}` : '';
    const lines = [
        `${mesh.vertexCount.toLocaleString('en-US')} vertices, ${mesh.triangleCount.toLocaleString('en-US')} triangles`,
        `Extent ${size.map((value) => formatNumber(value)).join(' × ')}${unit}`
    ];
    for (const field of mesh.fields) {
        const scope = field.association === 'point' ? 'point' : 'cell';
        const range = field.range ? `${formatNumber(field.range[0])} … ${formatNumber(field.range[1])}` : 'no finite values';
        const suffix = field.unit ? ` ${field.unit}` : '';
        const missing = field.missingCount > 0 ? `, ${field.missingCount} missing` : '';
        lines.push(`${scope} field ${field.name}: ${range}${suffix}${missing}`);
    }
    return lines;
}

function formatNumber(value: number): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    if (value === 0) {
        return '0';
    }
    const magnitude = Math.abs(value);
    if (magnitude >= 1e-4 && magnitude < 1e6) {
        return String(Number(value.toPrecision(5)));
    }
    return value.toExponential(3);
}
