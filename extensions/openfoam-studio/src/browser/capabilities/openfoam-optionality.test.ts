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
 * Optionality guard for the OpenFOAM AI surface.
 *
 * The extension must stay fully usable when nuke-ai is excluded from the
 * build. Production sources therefore never import nuke-ai or `@theia/ai-*`;
 * the neutral prompt-command check and the resolved-action list hide the
 * evidence-bound controls when NukeAI or its captured evidence is absent.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const SOURCE_ROOT = resolve(__dirname, '../../..');
const REPO_ROOT = resolve(__dirname, '../../../../..');
const SOURCE_EXTENSIONS = /\.(?:ts|tsx)$/;
const FORBIDDEN_IMPORTS = [
    /(?:from\s*|require\(\s*|import\(\s*)['"]nuke-ai(?:\/[^'"]*)?['"]/,
    /(?:from\s*|require\(\s*|import\(\s*)['"]@theia\/ai(?:-[^'"]*)?(?:\/[^'"]*)?['"]/
];

function sourceFiles(root: string): string[] {
    const files: string[] = [];
    const visit = (directory: string): void => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            const full = join(directory, entry.name);
            if (entry.isDirectory()) {
                visit(full);
            } else if (entry.isFile() && SOURCE_EXTENSIONS.test(entry.name) && !entry.name.endsWith('.d.ts')) {
                files.push(full);
            }
        }
    };
    visit(root);
    return files.sort();
}

describe('OpenFOAM Studio without NukeAI', () => {
    it('never imports nuke-ai or the Theia AI runtime from production sources', () => {
        const violations: string[] = [];
        for (const file of sourceFiles(SOURCE_ROOT)) {
            if (/\.test\.tsx?$/.test(file)) {
                continue;
            }
            const content = readFileSync(file, 'utf8');
            for (const pattern of FORBIDDEN_IMPORTS) {
                if (pattern.test(content)) {
                    violations.push(relative(REPO_ROOT, file).split(sep).join('/'));
                }
            }
        }
        expect(violations).toEqual([]);
    });

    it('keeps the prompt-action registry and evidence-bound actions declarative', () => {
        const actions = readFileSync(join(SOURCE_ROOT, 'src/browser/capabilities/openfoam-prompt-actions.ts'), 'utf8');
        expect(actions).toContain('nuke-core/lib/common/nuke-prompt-action-protocol');
        expect(actions).not.toMatch(/\bcommand:\s*['"]/);
        expect(actions).not.toMatch(/\bcapability:\s*\{/);
        expect(actions).toContain('OPENFOAM_PROMPT_EVIDENCE_KINDS');
    });
});
