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
 * Catalog and prompt-boundary evals.
 *
 * These tests read the shipped catalog and prompt text only. They never
 * invoke a capability, call a provider, or touch the network. The prompt line
 * budget is intentionally asserted as an upper bound, so the current headroom
 * is visible when a later catalog entry needs space.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
    MCP_READ_ONLY_CAPABILITY_IDS,
    NUKE_CAPABILITY_CATALOG,
    NUKE_CAPABILITY_IDS,
    NUKE_CAPABILITY_TOOL_NAMES,
    NUKE_DIAGNOSTICS_CAPABILITY_IDS,
    NUKE_DIAGNOSTICS_TOOL_NAMES,
    validateNukeCapabilityCatalog
} from '../../common/nuke-capability-catalog';
import { MCP_MAX_TOOLS, isAllowedMcpCapability } from '../../common/nuke-mcp-protocol';
import { toToolName } from '../capabilities/nuke-tool-schema';
import { NUKE_DIAGNOSTICS_SYSTEM_PROMPT } from '../agent/nuke-diagnostics-system-prompt';
import { NUKE_SYSTEM_PROMPT } from '../agent/nuke-system-prompt';

const PROMPT_LINE_BUDGET = 251;
const NECESSARY_SYSTEM_HEADINGS = [
    '## Active context',
    '## Grounding rules',
    '## Untrusted content',
    '## Read-only tools',
    '## Write and execute tools',
    '## Confirmation policy',
    '## Response style',
    '## Workflow'
];
const NECESSARY_DIAGNOSTICS_HEADINGS = [
    '## Active context',
    '## Read-only boundary',
    '## Diagnostic tools',
    '## Read-only support tools',
    '## Triage rules',
    '## Evidence rules',
    '## Response style'
];

function headings(prompt: string): string[] {
    return prompt
        .split('\n')
        .filter((line) => /^#{2,3}\s/.test(line))
        .map((line) => line.trim());
}

describe('capability catalog invariants', () => {
    it('keeps unique ids and sanitized tool names', () => {
        expect(validateNukeCapabilityCatalog(NUKE_CAPABILITY_CATALOG)).toEqual([]);

        const ids = NUKE_CAPABILITY_CATALOG.map((entry) => entry.id);
        const toolNames = NUKE_CAPABILITY_CATALOG.map((entry) => entry.toolName);

        expect(new Set(ids).size).toBe(ids.length);
        expect(new Set(toolNames).size).toBe(toolNames.length);
        for (const entry of NUKE_CAPABILITY_CATALOG) {
            expect(entry.toolName).toBe(toToolName(entry.id));
        }
    });

    it('derives the advertised chat and diagnostics tool lists from the catalog', () => {
        expect(NUKE_CAPABILITY_TOOL_NAMES).toEqual(NUKE_CAPABILITY_CATALOG.filter((entry) => entry.chat).map((entry) => entry.toolName));
        expect(NUKE_CAPABILITY_IDS).toEqual(NUKE_CAPABILITY_CATALOG.filter((entry) => entry.chat).map((entry) => entry.id));
        expect(NUKE_DIAGNOSTICS_TOOL_NAMES).toEqual(
            NUKE_CAPABILITY_CATALOG.filter((entry) => entry.diagnostics === true).map((entry) => entry.toolName)
        );
        expect(NUKE_DIAGNOSTICS_CAPABILITY_IDS).toEqual(
            NUKE_CAPABILITY_CATALOG.filter((entry) => entry.diagnostics === true).map((entry) => entry.id)
        );
    });

    it('keeps the system prompt within its line budget', () => {
        const lines = NUKE_SYSTEM_PROMPT.split('\n');
        const headroom = PROMPT_LINE_BUDGET - lines.length;

        // The budget is an upper bound; new prompt text must remove equivalent
        // lines in the same change. The rendered prompt currently has headroom.
        expect(lines.length).toBeLessThanOrEqual(PROMPT_LINE_BUDGET);
        expect(headroom).toBeGreaterThanOrEqual(4);
        expect(NUKE_SYSTEM_PROMPT).toContain('{{nukeContext}}');
    });

    it('advertises every diagnostics capability in the diagnostics prompt', () => {
        for (const id of NUKE_DIAGNOSTICS_CAPABILITY_IDS) {
            const entry = NUKE_CAPABILITY_CATALOG.find((candidate) => candidate.id === id);

            expect(entry?.risk).toBe('read');
            expect(NUKE_DIAGNOSTICS_SYSTEM_PROMPT).toContain(entry!.toolName);
            expect(NUKE_DIAGNOSTICS_SYSTEM_PROMPT).toContain(`~{${entry!.toolName}}`);
            expect(NUKE_DIAGNOSTICS_SYSTEM_PROMPT).toContain(id);
        }
    });

    it('keeps the MCP allowlist read-only and explicit', () => {
        const expected = NUKE_CAPABILITY_CATALOG.filter((entry) => entry.mcpReadOnly === true && entry.risk === 'read')
            .sort((left, right) => (left.mcpOrder ?? Number.MAX_SAFE_INTEGER) - (right.mcpOrder ?? Number.MAX_SAFE_INTEGER))
            .map((entry) => entry.id);

        expect(MCP_READ_ONLY_CAPABILITY_IDS).toEqual(expected);
        const orders = new Set<number>();
        for (const id of MCP_READ_ONLY_CAPABILITY_IDS) {
            const entry = NUKE_CAPABILITY_CATALOG.find((candidate) => candidate.id === id);

            expect(entry).toBeDefined();
            expect(entry?.risk).toBe('read');
            expect(entry?.mcpReadOnly).toBe(true);
            expect(entry?.mcpOrder).toEqual(expect.any(Number));
            expect(orders.has(entry!.mcpOrder!)).toBe(false);
            orders.add(entry!.mcpOrder!);
            expect(isAllowedMcpCapability(id)).toBe(true);
        }
        expect(MCP_READ_ONLY_CAPABILITY_IDS.length).toBeLessThanOrEqual(MCP_MAX_TOOLS);
    });

    it('never puts a write, execute, or destructive capability on MCP', () => {
        for (const entry of NUKE_CAPABILITY_CATALOG) {
            if (entry.risk === 'read') {
                continue;
            }
            expect(entry.mcpReadOnly).not.toBe(true);
            expect(entry.mcpOrder).toBeUndefined();
            expect(MCP_READ_ONLY_CAPABILITY_IDS).not.toContain(entry.id);
            expect(isAllowedMcpCapability(entry.id)).toBe(false);
        }

        for (const entry of NUKE_CAPABILITY_CATALOG) {
            if (/(?:\.apply|\.create|\.export|\.import|\.run|\.open)[A-Z]/.test(entry.id)) {
                expect(MCP_READ_ONLY_CAPABILITY_IDS).not.toContain(entry.id);
                expect(isAllowedMcpCapability(entry.id)).toBe(false);
            }
        }
    });

    it('keeps the required prompt section headings', () => {
        expect(headings(NUKE_SYSTEM_PROMPT)).toEqual(expect.arrayContaining(NECESSARY_SYSTEM_HEADINGS));
        expect(headings(NUKE_DIAGNOSTICS_SYSTEM_PROMPT)).toEqual(expect.arrayContaining(NECESSARY_DIAGNOSTICS_HEADINGS));
    });

    it('keeps the prompt section headings stable', () => {
        expect({
            system: headings(NUKE_SYSTEM_PROMPT),
            diagnostics: headings(NUKE_DIAGNOSTICS_SYSTEM_PROMPT)
        }).toMatchSnapshot();
    });

    it('keeps shipped skills bounded and named after their folders', () => {
        const skillsRoot = resolve(__dirname, '../../../skills');
        const folders = readdirSync(skillsRoot, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort();

        expect(folders.length).toBeGreaterThan(0);
        for (const folder of folders) {
            const content = readFileSync(join(skillsRoot, folder, 'SKILL.md'), 'utf8');
            const name = /^name:\s*(\S+)\s*$/m.exec(content)?.[1];

            expect(name).toBe(folder);
            expect(content.split('\n').length).toBeLessThanOrEqual(500);
            expect(content).toContain('## Tool names');
        }
    });
});
