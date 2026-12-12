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
// CONTRACT, STRICT LIABILITY, TORT OR OTHERWISE) ARISING IN ANY WAY OUT OF THE
// USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { ARC_BLANKET_SECTOR_MESH_FILES } from './arc-blanket-sector-mesh';

const RESOURCE_DIR = path.resolve(process.cwd(), 'extensions/festim-studio/resources/arc-blanket-sector');

describe('ARC_BLANKET_SECTOR_MESH_FILES', () => {
    it('embeds the committed XDMF volume/facet pair byte-for-byte', () => {
        expect(Object.keys(ARC_BLANKET_SECTOR_MESH_FILES).sort()).toEqual(['facet.h5', 'facet.xdmf', 'volume.h5', 'volume.xdmf']);
        for (const [name, payload] of Object.entries(ARC_BLANKET_SECTOR_MESH_FILES)) {
            const committed = fs.readFileSync(path.join(RESOURCE_DIR, name));
            expect(Buffer.from(payload, 'base64')).toEqual(committed);
        }
    });

    it('carries the Grid mesh and tag names in the XDMF documents', () => {
        for (const name of ['volume.xdmf', 'facet.xdmf']) {
            const text = Buffer.from(ARC_BLANKET_SECTOR_MESH_FILES[name], 'base64').toString('utf-8');
            expect(text).toContain('Name="Grid"');
            expect(text).toContain('Attribute Name="Grid"');
        }
    });

    it('keeps the sector counts and split facet tags in the committed report', () => {
        const report = JSON.parse(fs.readFileSync(path.join(RESOURCE_DIR, 'report.json'), 'utf-8')) as {
            nodes: number;
            tetrahedra: number;
            triangles: number;
            volumeTags: Record<string, number>;
            facetTags: Record<string, number>;
            facetCounts: Record<string, number>;
        };
        expect(report.nodes).toBe(3228);
        expect(report.tetrahedra).toBe(11024);
        expect(report.triangles).toBe(5198);
        expect(report.volumeTags).toEqual({ blanket: 1 });
        expect(report.facetTags).toEqual({ plasma_facing: 1, wedge_cut: 2, outer: 3 });
        expect(report.facetCounts).toEqual({ plasma_facing: 1216, wedge_cut: 2164, outer: 1818 });
    });
});
