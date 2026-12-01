// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { CAD_COMPONENT_3D_MESH_FILES } from './cad-component-3d-mesh';

const RESOURCE_DIR = path.resolve(process.cwd(), 'extensions/festim-studio/resources/cad-component-3d');

describe('CAD_COMPONENT_3D_MESH_FILES', () => {
    it('embeds the committed XDMF volume/facet pair byte-for-byte', () => {
        expect(Object.keys(CAD_COMPONENT_3D_MESH_FILES).sort()).toEqual(['facet.h5', 'facet.xdmf', 'volume.h5', 'volume.xdmf']);
        for (const [name, payload] of Object.entries(CAD_COMPONENT_3D_MESH_FILES)) {
            const committed = fs.readFileSync(path.join(RESOURCE_DIR, name));
            expect(Buffer.from(payload, 'base64')).toEqual(committed);
        }
    });

    it('carries the Grid mesh and tag names in the XDMF documents', () => {
        for (const name of ['volume.xdmf', 'facet.xdmf']) {
            const text = Buffer.from(CAD_COMPONENT_3D_MESH_FILES[name], 'base64').toString('utf-8');
            expect(text).toContain('Name="Grid"');
        }
    });
});
