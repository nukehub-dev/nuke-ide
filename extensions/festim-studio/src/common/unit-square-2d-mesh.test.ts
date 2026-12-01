// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { UNIT_SQUARE_2D_MESH_FILES } from './unit-square-2d-mesh';

const RESOURCE_DIR = path.resolve(process.cwd(), 'extensions/festim-studio/resources/unit-square-2d');

describe('UNIT_SQUARE_2D_MESH_FILES', () => {
    it('embeds the committed XDMF volume/facet pair byte-for-byte', () => {
        expect(Object.keys(UNIT_SQUARE_2D_MESH_FILES).sort()).toEqual(['facet.h5', 'facet.xdmf', 'volume.h5', 'volume.xdmf']);
        for (const [name, payload] of Object.entries(UNIT_SQUARE_2D_MESH_FILES)) {
            const committed = fs.readFileSync(path.join(RESOURCE_DIR, name));
            const decoded = Buffer.from(payload, 'base64');
            expect(decoded.length).toBe(committed.length);
            expect(decoded.equals(committed)).toBe(true);
        }
    });

    it('carries the Grid mesh and tag names in 2D XDMF documents', () => {
        for (const name of ['volume.xdmf', 'facet.xdmf']) {
            const text = Buffer.from(UNIT_SQUARE_2D_MESH_FILES[name], 'base64').toString('utf-8');
            expect(text).toContain('Name="Grid"');
            expect(text).toContain('Attribute Name="Grid"');
            expect(text).toContain('GeometryType="XY"');
        }
        const volume = Buffer.from(UNIT_SQUARE_2D_MESH_FILES['volume.xdmf'], 'base64').toString('utf-8');
        expect(volume).toContain('TopologyType="Triangle"');
        const facet = Buffer.from(UNIT_SQUARE_2D_MESH_FILES['facet.xdmf'], 'base64').toString('utf-8');
        expect(facet).toContain('TopologyType="Polyline"');
    });

    it('keeps the unit-square volume and facet tags in the committed report', () => {
        const report = JSON.parse(fs.readFileSync(path.join(RESOURCE_DIR, 'report.json'), 'utf-8')) as {
            nodeCount: number;
            elementCount: number;
            facetElementCount: number;
            volumeTags: Record<string, number>;
            facetTags: Record<string, number>;
        };
        expect(report.nodeCount).toBe(441);
        expect(report.elementCount).toBe(800);
        expect(report.facetElementCount).toBe(80);
        expect(report.volumeTags).toEqual({ domain: 1 });
        expect(report.facetTags).toEqual({ bottom: 1, top: 2, left: 3, right: 4 });
    });
});
