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
 * Optionality and read/write boundary evals.
 *
 * Static scans read `src/` only, so generated `lib/` output and fixture names
 * such as `.nuke-ai-preview-*` cannot produce false positives. The shared
 * component render checks import the published nuke-essentials build and never
 * boot Theia or call a model.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NukeAskAiButton, NukeAskAiMenu } from 'nuke-essentials/lib/theme/browser/components/nuke-ask-ai';
import { NukePlanReview } from 'nuke-essentials/lib/theme/browser/components/nuke-plan-review';
import { MCP_READ_ONLY_CAPABILITY_IDS, NUKE_CAPABILITY_CATALOG } from '../../common/nuke-capability-catalog';
import { isAllowedMcpCapability } from '../../common/nuke-mcp-protocol';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components/nuke-ask-ai-model';

const REPO_ROOT = resolve(__dirname, '../../../../..');
const SOURCE_EXTENSIONS = /\.(?:ts|tsx)$/;
const DOMAIN_EXTENSIONS = [
    'festim-studio',
    'openmc-studio',
    'nuke-cad',
    'nuke-visualizer',
    'nuke-docs',
    'nuke-essentials',
    'nuke-core'
] as const;
const FORBIDDEN_IMPORTS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
    { label: 'nuke-ai', pattern: /(?:from\s*|require\(\s*|import\(\s*)['"]nuke-ai(?:\/[^'"]*)?['"]/ },
    { label: '@theia/ai-*', pattern: /(?:from\s*|require\(\s*|import\(\s*)['"]@theia\/ai(?:-[^'"]*)?(?:\/[^'"]*)?['"]/ }
];
const AI_ACTION: NukeAskAiActionLike = {
    id: 'nuke.eval.explainFinding',
    title: 'Explain finding',
    description: 'Explain the selected finding.',
    group: 'Explain',
    displayText: 'Explain the finding'
};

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

function repositoryPath(file: string): string {
    return relative(REPO_ROOT, file).split(sep).join('/');
}

function readSourceFiles(root: string): Array<{ readonly path: string; readonly content: string }> {
    return sourceFiles(root).map((file) => ({ path: repositoryPath(file), content: readFileSync(file, 'utf8') }));
}

describe('optionality static checks', () => {
    it('does not statically import nuke-ai or @theia/ai-* from required or domain extensions', () => {
        const violations: string[] = [];
        for (const extension of DOMAIN_EXTENSIONS) {
            const sourceRoot = join(REPO_ROOT, 'extensions', extension, 'src');
            for (const file of readSourceFiles(sourceRoot)) {
                for (const forbidden of FORBIDDEN_IMPORTS) {
                    if (forbidden.pattern.test(file.content)) {
                        violations.push(`${file.path} imports ${forbidden.label}`);
                    }
                }
            }
        }

        expect(violations).toEqual([]);
    });

    it('keeps domain prompt actions declarative and on the neutral nuke-core registry', () => {
        const promptActionFiles: string[] = [];
        for (const extension of DOMAIN_EXTENSIONS) {
            for (const file of readSourceFiles(join(REPO_ROOT, 'extensions', extension, 'src'))) {
                if (!/\/[^/]*prompt-actions[^/]*\.ts$/.test(file.path) || /\.test\.tsx?$/.test(file.path)) {
                    continue;
                }
                promptActionFiles.push(file.path);
                expect(file.content).toContain('nuke-core/lib/common/nuke-prompt-action-protocol');
                expect(file.content).not.toMatch(/\bcommand:\s*['"]/);
                expect(file.content).not.toMatch(/\bcapability:\s*\{/);
            }
        }

        expect(promptActionFiles.length).toBeGreaterThan(0);
    });

    it('checks command availability wherever a domain reads the generic NukeAI command', () => {
        const users: Array<{ readonly path: string; readonly content: string }> = [];
        for (const extension of DOMAIN_EXTENSIONS) {
            for (const file of readSourceFiles(join(REPO_ROOT, 'extensions', extension, 'src'))) {
                if (
                    file.content.includes('NUKE_AI_PROMPT_COMMAND') &&
                    !file.path.endsWith('/nuke-ai-command-protocol.ts') &&
                    !/\.test\.tsx?$/.test(file.path)
                ) {
                    users.push(file);
                }
            }
        }

        expect(users.length).toBeGreaterThan(0);
        for (const user of users) {
            expect(user.content).toContain('getCommand');
        }
    });

    it('keeps nuke-ai registered as an optional extension in both apps', () => {
        const selector = readFileSync(join(REPO_ROOT, 'scripts', 'with-extension-set.js'), 'utf8');
        expect(selector).toMatch(/'nuke-ai':\s*\[\]/);

        for (const app of ['browser', 'electron']) {
            const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'applications', app, 'package.json'), 'utf8')) as {
                dependencies?: Record<string, string>;
            };
            expect(manifest.dependencies?.['nuke-ai']).toBeDefined();
        }
    });

    it('keeps the shared Ask AI and plan review components free of AI imports', () => {
        const components = ['nuke-ask-ai.tsx', 'nuke-ask-ai-model.ts', 'nuke-plan-review.tsx', 'nuke-plan-review-model.ts'];
        for (const name of components) {
            const content = readFileSync(
                join(REPO_ROOT, 'extensions', 'nuke-essentials', 'src', 'theme', 'browser', 'components', name),
                'utf8'
            );
            for (const forbidden of FORBIDDEN_IMPORTS) {
                expect(content).not.toMatch(forbidden.pattern);
            }
        }
    });

    it('renders no Ask AI control without a resolved action and executor', () => {
        expect(renderToStaticMarkup(React.createElement(NukeAskAiButton, { onExecute: () => undefined }))).toBe('');
        expect(renderToStaticMarkup(React.createElement(NukeAskAiButton, { action: AI_ACTION }))).toBe('');
        expect(renderToStaticMarkup(React.createElement(NukeAskAiMenu, { actions: [], onExecute: () => undefined }))).toBe('');
        expect(renderToStaticMarkup(React.createElement(NukeAskAiMenu, { actions: [AI_ACTION] }))).toBe('');
    });

    it('renders no plan review without host steps', () => {
        const html = renderToStaticMarkup(
            React.createElement(NukePlanReview, {
                plan: { id: 'empty-plan', title: 'Empty plan', summary: 'No steps.', status: 'previewed', steps: [] }
            })
        );

        expect(html).toBe('');
    });

    it('keeps apply, execute, and destructive capabilities off the external MCP allowlist', () => {
        for (const entry of NUKE_CAPABILITY_CATALOG) {
            if (entry.risk === 'read') {
                continue;
            }
            expect(entry.mcpReadOnly).not.toBe(true);
            expect(MCP_READ_ONLY_CAPABILITY_IDS).not.toContain(entry.id);
            expect(isAllowedMcpCapability(entry.id)).toBe(false);
        }

        for (const id of MCP_READ_ONLY_CAPABILITY_IDS) {
            const entry = NUKE_CAPABILITY_CATALOG.find((candidate) => candidate.id === id);

            expect(entry?.risk).toBe('read');
            expect(isAllowedMcpCapability(id)).toBe(true);
        }
    });
});
