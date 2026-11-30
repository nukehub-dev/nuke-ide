// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { MONOBLOCK_3D_MESH_FILES } from './monoblock-3d-mesh';

const RESOURCE_DIR = path.resolve(process.cwd(), 'extensions/festim-studio/resources/monoblock-3d');

describe('MONOBLOCK_3D_MESH_FILES', () => {
    it('embeds the committed XDMF volume/facet pair byte-for-byte', () => {
        expect(Object.keys(MONOBLOCK_3D_MESH_FILES).sort()).toEqual(['facet.h5', 'facet.xdmf', 'volume.h5', 'volume.xdmf']);
        for (const [name, payload] of Object.entries(MONOBLOCK_3D_MESH_FILES)) {
            const committed = fs.readFileSync(path.join(RESOURCE_DIR, name));
            const decoded = Buffer.from(payload, 'base64');
            expect(decoded.length).toBe(committed.length);
            expect(decoded.equals(committed)).toBe(true);
        }
    });

    it('carries the Grid mesh and tag names in the XDMF documents', () => {
        for (const name of ['volume.xdmf', 'facet.xdmf']) {
            const text = Buffer.from(MONOBLOCK_3D_MESH_FILES[name], 'base64').toString('utf-8');
            expect(text).toContain('Name="Grid"');
        }
    });

    it('keeps the task 08 volume and facet tags in the committed report', () => {
        const report = JSON.parse(fs.readFileSync(path.join(RESOURCE_DIR, 'report.json'), 'utf-8')) as {
            volumeTags: Record<string, number>;
            facetTags: Record<string, number>;
        };
        expect(report.volumeTags).toEqual({ tungsten: 6, copper: 7, cucrzr: 8 });
        expect(report.facetTags).toEqual({
            top_surface: 9,
            cooling_surface: 10,
            poloidal_tungsten: 11,
            poloidal_copper: 12,
            poloidal_cucrzr: 13,
            toroidal: 14,
            bottom: 15,
            interface_tungsten_copper: 16,
            interface_copper_cucrzr: 17
        });
    });
});
