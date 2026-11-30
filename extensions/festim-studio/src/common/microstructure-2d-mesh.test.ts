// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { MICROSTRUCTURE_2D_MESH_FILES } from './microstructure-2d-mesh';

const RESOURCE_DIR = path.resolve(process.cwd(), 'extensions/festim-studio/resources/microstructure-2d');

describe('MICROSTRUCTURE_2D_MESH_FILES', () => {
    it('embeds the committed XDMF volume/facet pair byte-for-byte', () => {
        expect(Object.keys(MICROSTRUCTURE_2D_MESH_FILES).sort()).toEqual(['facet.h5', 'facet.xdmf', 'volume.h5', 'volume.xdmf']);
        for (const [name, payload] of Object.entries(MICROSTRUCTURE_2D_MESH_FILES)) {
            const committed = fs.readFileSync(path.join(RESOURCE_DIR, name));
            const decoded = Buffer.from(payload, 'base64');
            expect(decoded.length).toBe(committed.length);
            expect(decoded.equals(committed)).toBe(true);
        }
    });

    it('carries the Grid mesh and tag names in 2D XDMF documents', () => {
        for (const name of ['volume.xdmf', 'facet.xdmf']) {
            const text = Buffer.from(MICROSTRUCTURE_2D_MESH_FILES[name], 'base64').toString('utf-8');
            expect(text).toContain('Name="Grid"');
            expect(text).toContain('Attribute Name="Grid"');
            expect(text).toContain('GeometryType="XY"');
        }
        const volume = Buffer.from(MICROSTRUCTURE_2D_MESH_FILES['volume.xdmf'], 'base64').toString('utf-8');
        expect(volume).toContain('TopologyType="Triangle"');
        expect(volume).toContain('Dimensions="12350 2"');
        expect(volume).toContain('NumberOfElements="24298"');
        const facet = Buffer.from(MICROSTRUCTURE_2D_MESH_FILES['facet.xdmf'], 'base64').toString('utf-8');
        expect(facet).toContain('TopologyType="Polyline"');
        expect(facet).toContain('NumberOfElements="200"');
    });

    it('keeps the microstructure parameters, counts, and tags in the committed report', () => {
        const report = JSON.parse(fs.readFileSync(path.join(RESOURCE_DIR, 'report.json'), 'utf-8')) as {
            generator: string;
            provenance: string;
            parameters: Record<string, number>;
            nodeCount: number;
            elementCount: number;
            facetElementCount: number;
            volumeTags: Record<string, number>;
            facetTags: Record<string, number>;
            volumeElementCounts: Record<string, number>;
            skippedGrains: unknown[];
        };
        expect(report.generator).toBe('extensions/nuke-cad/python/microstructure_service.py');
        expect(report.provenance).toContain('festim-dev/FESTIM-workshop');
        expect(report.provenance).toContain('no workshop files copied');
        expect(report.parameters).toEqual({
            domainSize: 1.0,
            grainCount: 6,
            grainBoundaryThickness: 0.01,
            meshSize: 0.01,
            seed: 7
        });
        expect(report.nodeCount).toBe(12350);
        expect(report.elementCount).toBe(24298);
        expect(report.facetElementCount).toBe(200);
        expect(report.volumeTags).toEqual({ grain: 1, grain_boundary: 2 });
        expect(report.facetTags).toEqual({ left: 1, right: 2 });
        expect(report.volumeElementCounts).toEqual({ grain: 22774, grain_boundary: 1524 });
        expect(report.skippedGrains).toEqual([]);
    });
});
