#!/usr/bin/env node
// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Regenerate the embedded 3D template mesh module from the committed resources.
 *
 * Usage: node scripts/generate-festim-template-mesh.js
 */

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const resourceDir = path.join(root, 'extensions/festim-studio/resources/cad-component-3d');
const target = path.join(root, 'extensions/festim-studio/src/common/cad-component-3d-mesh.ts');
const files = ['volume.xdmf', 'volume.h5', 'facet.xdmf', 'facet.h5'];

const lines = [
    '// *****************************************************************************',
    '// Copyright (C) 2026 NukeHub and others.',
    '//',
    '// SPDX-License-Identifier: BSD-2-Clause',
    '// *****************************************************************************',
    '',
    '/**',
    ' * Base64 payloads for the bundled 3D layered-component template mesh.',
    ' *',
    ' * The files live under `resources/cad-component-3d/` for provenance; this',
    ' * module lets the New Project flow materialize them through the file service',
    ' * without waiting on the FESTIM backend (which may still be probing the',
    ' * selected Python environment on a cold start).',
    ' *',
    ' * Regenerate with `node scripts/generate-festim-template-mesh.js`.',
    ' *',
    ' * @module festim-studio/common',
    ' */',
    '',
    'export const CAD_COMPONENT_3D_MESH_FILES: Readonly<Record<string, string>> = {'
];
for (const name of files) {
    const base64 = fs.readFileSync(path.join(resourceDir, name)).toString('base64');
    const chunks = base64.match(/.{1,100}/g) ?? [base64];
    lines.push(`    '${name}':`);
    chunks.forEach((chunk, index) => {
        lines.push(`        '${chunk}'${index < chunks.length - 1 ? ' +' : ','}`);
    });
}
lines.push('};', '');
fs.writeFileSync(target, lines.join('\n'));
console.log(`Wrote ${target}`);
