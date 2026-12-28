// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import { MESH_LIMITS, NUKE_MESH_SCHEMA_VERSION, describeMesh, meshColorByOptions, parseNukeMeshJson } from './notebook-mesh-model';

function tetrahedron(overrides: Record<string, unknown> = {}) {
    // Four vertices, four triangles, asymmetric coordinates and point+cell scalars.
    return {
        version: NUKE_MESH_SCHEMA_VERSION,
        name: 'Synthetic tetrahedron',
        unit: 'cm',
        positions: [0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 4],
        triangles: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
        fields: [
            { name: 'temperature', association: 'point', values: [100, 200, 300, null], unit: 'K' },
            { name: 'flux', association: 'cell', values: [1.5e-13, -2, 0, 4], unit: 'n/cm2-s' },
            { name: 'constant', association: 'point', values: [7, 7, 7, 7] }
        ],
        ...overrides
    };
}

describe('portable inline mesh schema', () => {
    it('validates finite geometry, point/cell fields, missing values, ranges and bounds', () => {
        const parsed = parseNukeMeshJson(tetrahedron());
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        const mesh = parsed.mesh;
        expect(mesh.vertexCount).toBe(4);
        expect(mesh.triangleCount).toBe(4);
        expect(mesh.bounds).toEqual({ min: [0, 0, 0], max: [2, 3, 4] });
        expect(mesh.unit).toBe('cm');
        expect(mesh.fields).toHaveLength(3);
        expect(mesh.fields[0]).toMatchObject({
            name: 'temperature',
            association: 'point',
            range: [100, 300],
            unit: 'K',
            missingCount: 1
        });
        expect(Number.isNaN(mesh.fields[0].values[3])).toBe(true);
        expect(mesh.fields[1]).toMatchObject({
            name: 'flux',
            association: 'cell',
            range: [-2, 4],
            missingCount: 0
        });
        expect(Math.abs(mesh.fields[1].values[0] - 1.5e-13) / 1.5e-13).toBeLessThan(1e-6);
        expect(mesh.fields[2]).toMatchObject({ name: 'constant', range: [7, 7], missingCount: 0 });
        expect(meshColorByOptions(mesh)).toEqual(['Solid Color', 'Point: temperature', 'Cell: flux', 'Point: constant']);
        const summary = describeMesh(mesh).join('\n');
        expect(summary).toContain('4 vertices, 4 triangles');
        expect(summary).toContain('2 × 3 × 4 cm');
        expect(summary).toContain('point field temperature: 100 … 300 K, 1 missing');
        expect(summary).toContain('cell field flux:');
    });

    it('rejects wrong versions, unknown keys, prototype keys and malformed fields', () => {
        expect(parseNukeMeshJson(null)).toMatchObject({ ok: false });
        expect(parseNukeMeshJson(tetrahedron({ version: 2 }))).toMatchObject({ ok: false, reason: expect.stringContaining('version') });
        expect(parseNukeMeshJson(tetrahedron({ script: 'alert(1)' }))).toMatchObject({ ok: false });
        expect(parseNukeMeshJson(tetrahedron({ positions: [[0, 0, 0]] }))).toMatchObject({ ok: false });
        expect(parseNukeMeshJson(tetrahedron({ positions: [0, 0, NaN, 1, 0, 0, 0, 1, 0, 0, 0, 1] }))).toMatchObject({
            ok: false,
            reason: expect.stringContaining('non-finite')
        });
        expect(parseNukeMeshJson(tetrahedron({ triangles: [0, 1, 99] }))).toMatchObject({ ok: false });
        expect(parseNukeMeshJson(tetrahedron({ triangles: [0, 1, 1.5] }))).toMatchObject({ ok: false });
        expect(parseNukeMeshJson(tetrahedron({ triangles: [] }))).toMatchObject({ ok: false });
        expect(parseNukeMeshJson(tetrahedron({ name: 'x'.repeat(MESH_LIMITS.maxNameLength + 1) }))).toMatchObject({ ok: false });
        expect(
            parseNukeMeshJson(
                tetrahedron({
                    fields: [{ name: 'bad', association: 'point', values: [1, 2] }]
                })
            )
        ).toMatchObject({ ok: false, reason: expect.stringContaining('must match') });
        expect(
            parseNukeMeshJson(
                tetrahedron({
                    fields: [
                        { name: 'dup', association: 'point', values: [1, 2, 3, 4] },
                        { name: 'dup', association: 'cell', values: [1, 2, 3, 4] }
                    ]
                })
            )
        ).toMatchObject({ ok: false, reason: expect.stringContaining('duplicated') });
        expect(
            parseNukeMeshJson(
                tetrahedron({
                    fields: [{ name: 'x', association: 'point', values: [1, 2, 3, 4], extra: true }]
                })
            )
        ).toMatchObject({ ok: false });
        expect(
            parseNukeMeshJson(
                tetrahedron({
                    fields: Array.from({ length: 5 }, (_, index) => ({
                        name: `f${index}`,
                        association: 'point',
                        values: [1, 2, 3, 4]
                    }))
                })
            )
        ).toMatchObject({ ok: false, reason: expect.stringContaining('field') });
        const prototypePolluted = JSON.parse(
            '{"version":1,"positions":[0,0,0,1,0,0,0,1,0],"triangles":[0,1,2],"__proto__":{"polluted":true}}'
        );
        expect(parseNukeMeshJson(prototypePolluted)).toMatchObject({ ok: false });
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('enforces vertex, triangle and field count limits before accepting buffers', () => {
        const tooManyVertices = new Array((MESH_LIMITS.maxVertices + 1) * 3).fill(0);
        expect(parseNukeMeshJson(tetrahedron({ positions: tooManyVertices, triangles: [0, 1, 2] }))).toMatchObject({
            ok: false,
            reason: expect.stringContaining('vertex')
        });
        const tooManyTriangles = new Array((MESH_LIMITS.maxTriangles + 1) * 3).fill(0);
        expect(parseNukeMeshJson(tetrahedron({ triangles: tooManyTriangles }))).toMatchObject({
            ok: false,
            reason: expect.stringContaining('triangle')
        });
        // All-missing field stays explicit with null range.
        const parsed = parseNukeMeshJson(
            tetrahedron({
                fields: [{ name: 'empty', association: 'point', values: [null, null, null, null] }]
            })
        );
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
            expect(parsed.mesh.fields[0]).toMatchObject({ range: null, missingCount: 4 });
        }
    });

    it('does not mutate the input payload', () => {
        const input = tetrahedron();
        const snapshot = JSON.stringify(input);
        const parsed = parseNukeMeshJson(input);
        expect(parsed.ok).toBe(true);
        expect(JSON.stringify(input)).toBe(snapshot);
    });
});
