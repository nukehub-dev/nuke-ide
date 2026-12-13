#!/usr/bin/env node
// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Regenerate the embedded template mesh modules from the committed resources.
 *
 * Usage: node scripts/generate-festim-template-mesh.js
 */

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const files = ['volume.xdmf', 'volume.h5', 'facet.xdmf', 'facet.h5'];

/** One bundled template mesh: source directory, generated module, and labels. */
const meshes = [
    {
        resourceDir: 'cad-component-3d',
        target: 'cad-component-3d-mesh.ts',
        constant: 'CAD_COMPONENT_3D_MESH_FILES',
        summary: 'bundled 3D layered-component template mesh',
        chunkSize: 100
    },
    {
        resourceDir: 'monoblock-3d',
        target: 'monoblock-3d-mesh.ts',
        constant: 'MONOBLOCK_3D_MESH_FILES',
        summary: 'bundled FESTIM workshop task 08 monoblock template mesh',
        chunkSize: 10000
    },
    {
        resourceDir: 'unit-square-2d',
        target: 'unit-square-2d-mesh.ts',
        constant: 'UNIT_SQUARE_2D_MESH_FILES',
        summary: 'bundled 2D unit-square template mesh',
        chunkSize: 100
    },
    {
        resourceDir: 'arc-blanket-sector',
        target: 'arc-blanket-sector-mesh.ts',
        constant: 'ARC_BLANKET_SECTOR_MESH_FILES',
        summary: 'bundled ARC V3A 10-degree blanket-sector template mesh',
        chunkSize: 10000
    },
    {
        resourceDir: 'microstructure-2d',
        target: 'microstructure-2d-mesh.ts',
        constant: 'MICROSTRUCTURE_2D_MESH_FILES',
        summary: 'bundled 2D Voronoi microstructure template mesh',
        chunkSize: 10000
    }
];

for (const mesh of meshes) {
    const resourceDir = path.join(root, 'extensions/festim-studio/resources', mesh.resourceDir);
    const target = path.join(root, 'extensions/festim-studio/src/common', mesh.target);
    const lines = [
        '// *****************************************************************************',
        '// Copyright (C) 2026 NukeHub and others.',
        '//',
        '// SPDX-License-Identifier: BSD-2-Clause',
        '// *****************************************************************************',
        '',
        '/**',
        ` * Base64 payloads for the ${mesh.summary}.`,
        ' *',
        ` * The files live under \`resources/${mesh.resourceDir}/\` for provenance; this`,
        ' * module lets the New Project flow materialize them through the file service',
        ' * without waiting on the FESTIM backend (which may still be probing the',
        ' * selected Python environment on a cold start).',
        ' *',
        ' * Regenerate with `node scripts/generate-festim-template-mesh.js`.',
        ' *',
        ' * @module festim-studio/common',
        ' */',
        '',
        `export const ${mesh.constant}: Readonly<Record<string, string>> = {`
    ];
    for (const name of files) {
        const base64 = fs.readFileSync(path.join(resourceDir, name)).toString('base64');
        const chunks = base64.match(new RegExp(`.{1,${mesh.chunkSize}}`, 'g')) ?? [base64];
        lines.push(`    '${name}':`);
        const lastFile = name === files[files.length - 1];
        chunks.forEach((chunk, index) => {
            const suffix = index < chunks.length - 1 ? ' +' : lastFile ? '' : ',';
            lines.push(`        '${chunk}'${suffix}`);
        });
    }
    lines.push('};', '');
    fs.writeFileSync(target, lines.join('\n'));
    console.log(`Wrote ${target}`);
}
