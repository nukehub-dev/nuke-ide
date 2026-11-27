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

import { describe, expect, it, vi } from 'vitest';
import type { CommandRegistry } from '@theia/core/lib/common/command';
import { NukeToolsItem, NukeToolsRegistry } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NukeMcpCommands } from '../mcp/nuke-mcp-commands';
import { NukeAiCommands } from './nuke-ai-commands';
import { NukeAiToolsContribution } from './nuke-ai-tools-contribution';

// The MCP command module only needs its DI tokens in a Node test; the real
// browser implementations pull in Lumino DOM code that is irrelevant here.
vi.mock('@theia/core/lib/browser/quick-input', () => ({ QuickInputService: Symbol('QuickInputService') }));
vi.mock('@theia/core/lib/browser/clipboard-service', () => ({ ClipboardService: Symbol('ClipboardService') }));
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: Symbol('FileService') }));

const INSTALLED_DOMAINS = new Set([
    'nuke.cad.openViewport',
    'openmc.openSimulationDashboard',
    'nuke.festim.openDashboard',
    'nuke-visualizer.health-check'
]);

class FakeToolsRegistry implements NukeToolsRegistry {
    readonly items: NukeToolsItem[] = [];

    registerItem(item: NukeToolsItem): void {
        this.items.push(item);
    }
}

function registeredItems(installed: ReadonlySet<string> = INSTALLED_DOMAINS): NukeToolsItem[] {
    const registry = new FakeToolsRegistry();
    const commands = {
        getCommand: (id: string) => (installed.has(id) ? { id } : undefined)
    } as unknown as CommandRegistry;
    new NukeAiToolsContribution(commands).registerTools(registry);
    return registry.items;
}

function visibleLabels(items: readonly NukeToolsItem[]): string[] {
    return items.filter((item) => item.visible === undefined || item.visible()).map((item) => item.label);
}

describe('NukeAiToolsContribution', () => {
    it('registers eleven contextual actions, one run action, eight diagnostics actions, and two external MCP controls', () => {
        const items = registeredItems();

        expect(items).toHaveLength(22);
        expect(items.filter((item) => item.category.length === 1)).toHaveLength(11);
        expect(items.filter((item) => item.category.join('/') === 'NukeAI/Run')).toHaveLength(1);
        expect(items.filter((item) => item.category.join('/') === 'NukeAI/Diagnostics')).toHaveLength(8);
        expect(items.filter((item) => item.category.join('/') === 'NukeAI/External MCP')).toHaveLength(2);
    });

    it('uses unique ids, the NukeAI section first, and command ids that exist', () => {
        const items = registeredItems();
        const ids = items.map((item) => item.id);

        expect(new Set(ids).size).toBe(ids.length);
        for (const item of items) {
            expect(item.sectionOrder).toBe('0');
            expect(item.categoryOrder).toBe('a');
            expect(item.category[0]).toBe('NukeAI');
            expect(item.description?.trim().length).toBeGreaterThan(0);
            expect(item.keywords?.length).toBeGreaterThan(0);
        }
    });

    it('maps the eleven actions to their NukeAI commands and codicons', () => {
        const items = registeredItems().filter((item) => item.category.length === 1);

        expect(items.map((item) => item.commandId)).toEqual([
            NukeAiCommands.ASK.id,
            NukeAiCommands.ATTACH_CONTEXT.id,
            NukeAiCommands.CHECK_CAD.id,
            NukeAiCommands.EXPLAIN_SELECTION.id,
            NukeAiCommands.VALIDATE_OPENMC.id,
            NukeAiCommands.VALIDATE_FESTIM.id,
            NukeAiCommands.IMPORT_FESTIM_TALLIES.id,
            NukeAiCommands.EXPLAIN_RUN.id,
            NukeAiCommands.EXPLAIN_FESTIM_RUN.id,
            NukeAiCommands.EXPLAIN_STATEPOINT.id,
            NukeAiCommands.CAPTURE_VIEW.id
        ]);
        expect(items.map((item) => item.icon)).toEqual([
            'comment-discussion',
            'link',
            'beaker',
            'selection',
            'checklist',
            'checklist',
            'cloud-download',
            'debug-alt',
            'debug-alt',
            'graph',
            'device-camera'
        ]);
    });

    it('maps the run refresh action to its command and subgroup', () => {
        const items = registeredItems().filter((item) => item.category.join('/') === 'NukeAI/Run');

        expect(items.map((item) => item.commandId)).toEqual([NukeAiCommands.REFRESH_RUN.id]);
        expect(items.map((item) => item.label)).toEqual(['Refresh Active Run Status']);
        expect(items.map((item) => item.icon)).toEqual(['refresh']);
    });

    it('maps the eight diagnostics actions to their NukeAI commands and codicons', () => {
        const items = registeredItems().filter((item) => item.category.join('/') === 'NukeAI/Diagnostics');

        expect(items.map((item) => item.commandId)).toEqual([
            NukeAiCommands.DIAGNOSE_CAD.id,
            NukeAiCommands.DIAGNOSE_OPENMC.id,
            NukeAiCommands.DIAGNOSE_FESTIM.id,
            NukeAiCommands.DIAGNOSE_CSG.id,
            NukeAiCommands.DIAGNOSE_DAGMC.id,
            NukeAiCommands.DIAGNOSE_RUN.id,
            NukeAiCommands.DIAGNOSE_FESTIM_RUN.id,
            NukeAiCommands.DIAGNOSE_STATEPOINT.id
        ]);
        expect(items.map((item) => item.icon)).toEqual([
            'checklist',
            'checklist',
            'checklist',
            undefined,
            'layers',
            'debug-alt',
            'debug-alt',
            'graph'
        ]);
        const csg = items.find((item) => item.commandId === NukeAiCommands.DIAGNOSE_CSG.id);
        expect(csg?.iconClass).toBe('nuke-domain-icon nuke-domain-icon-csg');
        expect(items.map((item) => item.order)).toEqual(['a', 'b', 'b1', 'c', 'd', 'e', 'e1', 'f']);
        expect(items.map((item) => item.label)).toEqual([
            'Diagnose Active CAD Model',
            'Diagnose OpenMC Project',
            'Diagnose FESTIM Case',
            'Diagnose CSG Geometry',
            'Diagnose DAGMC Model',
            'Diagnose OpenMC Run',
            'Diagnose FESTIM Run',
            'Diagnose Active Statepoint'
        ]);
    });

    it('hides domain actions when the owning extension is not installed', () => {
        const labels = visibleLabels(registeredItems(new Set()));

        expect(labels).toEqual(['Ask About Active Context', 'Attach Active Context', 'Enable MCP Endpoint', 'Disable MCP Endpoint']);
    });

    it('keeps only FESTIM actions when FESTIM Studio is the installed domain', () => {
        const labels = visibleLabels(registeredItems(new Set(['nuke.festim.openDashboard'])));

        expect(labels).toEqual(
            expect.arrayContaining([
                'Ask About Active Context',
                'Validate FESTIM Case',
                'Import OpenMC Tallies',
                'Explain FESTIM Run',
                'Diagnose FESTIM Case',
                'Diagnose FESTIM Run'
            ])
        );
        expect(labels).not.toContain('Validate OpenMC Project');
        expect(labels).not.toContain('Check Active CAD Model');
        expect(labels).not.toContain('Explain Active Statepoint');
    });

    it('shows every action when all domain extensions are installed', () => {
        const items = registeredItems();

        expect(visibleLabels(items)).toHaveLength(items.length);
    });

    it('maps the external MCP entries to the enable and disable commands', () => {
        const items = registeredItems().filter((item) => item.category.join('/') === 'NukeAI/External MCP');

        expect(items.map((item) => item.commandId)).toEqual([NukeMcpCommands.ENABLE.id, NukeMcpCommands.DISABLE.id]);
        expect(items.map((item) => item.icon)).toEqual(['plug', 'debug-disconnect']);
    });
});
