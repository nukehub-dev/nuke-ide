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
 * NukeAI Nuke Tools Contribution
 *
 * Adds the NukeAI contextual actions and external MCP controls as the first
 * section of the shared Nuke Tools sidebar. The widget, grouping, and search
 * behavior stay owned by `nuke-core`.
 *
 * @module nuke-ai/browser/actions
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { NukeToolsContribution, NukeToolsItem, NukeToolsRegistry } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NukeMcpCommands } from '../mcp/nuke-mcp-commands';
import { NukeAiCommands } from './nuke-ai-commands';
import { NUKE_AI_DOMAIN_COMMANDS } from './nuke-ai-domain-commands';

/** Sidebar item with an optional domain-extension sentinel. */
type NukeAiToolItem = Omit<NukeToolsItem, 'sectionOrder'> & { domainCommand?: string };

/** Sidebar items owned by NukeAI, in display order. */
const NUKE_AI_TOOL_ITEMS: readonly NukeAiToolItem[] = [
    {
        id: NukeAiCommands.ASK.id,
        label: 'Ask About Active Context',
        commandId: NukeAiCommands.ASK.id,
        category: ['NukeAI'],
        order: 'a',
        icon: 'comment-discussion',
        description: 'Explain what the active CAD, OpenMC, and dataset context makes possible without changing anything.',
        keywords: ['ai', 'ask', 'context', 'summary', 'help']
    },
    {
        id: NukeAiCommands.ATTACH_CONTEXT.id,
        label: 'Attach Active Context',
        commandId: NukeAiCommands.ATTACH_CONTEXT.id,
        category: ['NukeAI'],
        order: 'b',
        icon: 'link',
        description: 'Add #nukeContext to the active AI chat session.',
        keywords: ['ai', 'context', 'chip', 'attach', 'nukeContext']
    },
    {
        id: NukeAiCommands.CHECK_CAD.id,
        label: 'Check Active CAD Model',
        commandId: NukeAiCommands.CHECK_CAD.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.cad,
        category: ['NukeAI'],
        order: 'c',
        icon: 'beaker',
        description: 'Summarize the active CAD document: counts, selection, warnings, and next steps.',
        keywords: ['ai', 'cad', 'model', 'summary', 'warnings']
    },
    {
        id: NukeAiCommands.EXPLAIN_SELECTION.id,
        label: 'Explain CAD Selection',
        commandId: NukeAiCommands.EXPLAIN_SELECTION.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.cad,
        category: ['NukeAI'],
        order: 'd',
        icon: 'selection',
        description: 'Explain the current CAD selection and any hidden solids.',
        keywords: ['ai', 'cad', 'selection', 'solid', 'inspect']
    },
    {
        id: NukeAiCommands.VALIDATE_OPENMC.id,
        label: 'Validate OpenMC Project',
        commandId: NukeAiCommands.VALIDATE_OPENMC.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.openmc,
        category: ['NukeAI'],
        order: 'e',
        icon: 'checklist',
        description: 'Validate the active OpenMC project and group issues by severity.',
        keywords: ['ai', 'openmc', 'validate', 'issues', 'project']
    },
    {
        id: NukeAiCommands.VALIDATE_FESTIM.id,
        label: 'Validate FESTIM Case',
        commandId: NukeAiCommands.VALIDATE_FESTIM.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.festim,
        category: ['NukeAI'],
        order: 'e1',
        icon: 'checklist',
        description: 'Validate the active .nuke-festim case and group findings by severity.',
        keywords: ['ai', 'festim', 'validate', 'findings', 'case']
    },
    {
        id: NukeAiCommands.IMPORT_FESTIM_TALLIES.id,
        label: 'Import OpenMC Tallies',
        commandId: NukeAiCommands.IMPORT_FESTIM_TALLIES.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.festim,
        category: ['NukeAI'],
        order: 'e2',
        icon: 'cloud-download',
        description: 'Open the FESTIM OpenMC handoff dialog to preview tally-derived sources and apply them to the active case.',
        keywords: ['ai', 'festim', 'openmc', 'tallies', 'sources', 'handoff']
    },
    {
        id: NukeAiCommands.EXPLAIN_RUN.id,
        label: 'Explain OpenMC Run',
        commandId: NukeAiCommands.EXPLAIN_RUN.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.openmc,
        category: ['NukeAI'],
        order: 'f',
        icon: 'debug-alt',
        description: 'Summarize the active OpenMC run status and its recent log tail.',
        keywords: ['ai', 'openmc', 'run', 'status', 'log']
    },
    {
        id: NukeAiCommands.EXPLAIN_FESTIM_RUN.id,
        label: 'Explain FESTIM Run',
        commandId: NukeAiCommands.EXPLAIN_FESTIM_RUN.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.festim,
        category: ['NukeAI'],
        order: 'f1',
        icon: 'debug-alt',
        description: 'Summarize the active FESTIM run directory, artifacts, and recent log tail.',
        keywords: ['ai', 'festim', 'run', 'artifacts', 'log']
    },
    {
        id: NukeAiCommands.EXPLAIN_STATEPOINT.id,
        label: 'Explain Active Statepoint',
        commandId: NukeAiCommands.EXPLAIN_STATEPOINT.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.visualizer,
        category: ['NukeAI'],
        order: 'g',
        icon: 'graph',
        description: 'Explain k-effective, batches, tallies, and uncertainty in the active dataset.',
        keywords: ['ai', 'visualizer', 'statepoint', 'k-eff', 'tallies']
    },
    {
        id: NukeAiCommands.CAPTURE_VIEW.id,
        label: 'Capture DAGMC View',
        commandId: NukeAiCommands.CAPTURE_VIEW.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.visualizer,
        category: ['NukeAI'],
        order: 'h',
        icon: 'device-camera',
        description: 'Capture the active DAGMC viewport and describe the preview.',
        keywords: ['ai', 'visualizer', 'dagmc', 'capture', 'preview']
    },
    {
        id: NukeAiCommands.REFRESH_RUN.id,
        label: 'Refresh Active Run Status',
        commandId: NukeAiCommands.REFRESH_RUN.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.openmc,
        category: ['NukeAI', 'Run'],
        categoryOrder: 'a',
        order: 'a',
        icon: 'refresh',
        description: 'Ask NukeAI for the current OpenMC run state, working directory, and recent log output.',
        keywords: ['ai', 'openmc', 'run', 'status', 'refresh', 'log']
    },
    {
        id: NukeAiCommands.DIAGNOSE_CAD.id,
        label: 'Diagnose Active CAD Model',
        commandId: NukeAiCommands.DIAGNOSE_CAD.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.cad,
        category: ['NukeAI', 'Diagnostics'],
        categoryOrder: 'a',
        order: 'a',
        icon: 'checklist',
        description: 'Triage the active CAD model and report severity-coded findings with evidence.',
        keywords: ['ai', 'diagnostics', 'cad', 'model', 'findings', 'severity']
    },
    {
        id: NukeAiCommands.DIAGNOSE_OPENMC.id,
        label: 'Diagnose OpenMC Project',
        commandId: NukeAiCommands.DIAGNOSE_OPENMC.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.openmc,
        category: ['NukeAI', 'Diagnostics'],
        categoryOrder: 'a',
        order: 'b',
        icon: 'checklist',
        description: 'Triage OpenMC project validation, environment readiness, and cross-section state.',
        keywords: ['ai', 'diagnostics', 'openmc', 'project', 'validation', 'findings']
    },
    {
        id: NukeAiCommands.DIAGNOSE_FESTIM.id,
        label: 'Diagnose FESTIM Case',
        commandId: NukeAiCommands.DIAGNOSE_FESTIM.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.festim,
        category: ['NukeAI', 'Diagnostics'],
        categoryOrder: 'a',
        order: 'b1',
        icon: 'checklist',
        description: 'Triage the active .nuke-festim inventory, validation findings, and next steps.',
        keywords: ['ai', 'diagnostics', 'festim', 'case', 'validation', 'findings']
    },
    {
        id: NukeAiCommands.DIAGNOSE_CSG.id,
        label: 'Diagnose CSG Geometry',
        commandId: NukeAiCommands.DIAGNOSE_CSG.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.openmc,
        category: ['NukeAI', 'Diagnostics'],
        categoryOrder: 'a',
        order: 'c',
        iconClass: 'nuke-domain-icon nuke-domain-icon-csg',
        description: 'Triage CSG surfaces, cells, universes, lattices, and geometry validation findings.',
        keywords: ['ai', 'diagnostics', 'openmc', 'csg', 'geometry', 'cells', 'surfaces']
    },
    {
        id: NukeAiCommands.DIAGNOSE_DAGMC.id,
        label: 'Diagnose DAGMC Model',
        commandId: NukeAiCommands.DIAGNOSE_DAGMC.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.openmc,
        category: ['NukeAI', 'Diagnostics'],
        categoryOrder: 'a',
        order: 'd',
        icon: 'layers',
        description: 'Triage the DAGMC file, volume and material assignments, graveyard state, and DAGMC findings.',
        keywords: ['ai', 'diagnostics', 'openmc', 'dagmc', 'h5m', 'volumes', 'materials']
    },
    {
        id: NukeAiCommands.DIAGNOSE_RUN.id,
        label: 'Diagnose OpenMC Run',
        commandId: NukeAiCommands.DIAGNOSE_RUN.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.openmc,
        category: ['NukeAI', 'Diagnostics'],
        categoryOrder: 'a',
        order: 'e',
        icon: 'debug-alt',
        description: 'Triage the active OpenMC run log for errors, warnings, and lost particles.',
        keywords: ['ai', 'diagnostics', 'openmc', 'run', 'log', 'errors']
    },
    {
        id: NukeAiCommands.DIAGNOSE_FESTIM_RUN.id,
        label: 'Diagnose FESTIM Run',
        commandId: NukeAiCommands.DIAGNOSE_FESTIM_RUN.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.festim,
        category: ['NukeAI', 'Diagnostics'],
        categoryOrder: 'a',
        order: 'e1',
        icon: 'debug-alt',
        description: 'Triage the active FESTIM run log and report errors, warnings, and evidence.',
        keywords: ['ai', 'diagnostics', 'festim', 'run', 'log', 'errors']
    },
    {
        id: NukeAiCommands.DIAGNOSE_STATEPOINT.id,
        label: 'Diagnose Active Statepoint',
        commandId: NukeAiCommands.DIAGNOSE_STATEPOINT.id,
        domainCommand: NUKE_AI_DOMAIN_COMMANDS.visualizer,
        category: ['NukeAI', 'Diagnostics'],
        categoryOrder: 'a',
        order: 'f',
        icon: 'graph',
        description: 'Triage the loaded statepoint metadata: uncertainty, batches, and tally coverage.',
        keywords: ['ai', 'diagnostics', 'visualizer', 'statepoint', 'k-eff', 'tallies']
    },
    {
        id: NukeMcpCommands.ENABLE.id,
        label: 'Enable MCP Endpoint',
        commandId: NukeMcpCommands.ENABLE.id,
        category: ['NukeAI', 'External MCP'],
        categoryOrder: 'a',
        order: 'a',
        icon: 'plug',
        description: 'Start the token-protected, loopback-only MCP endpoint for external clients.',
        keywords: ['ai', 'mcp', 'enable', 'external', 'endpoint']
    },
    {
        id: NukeMcpCommands.DISABLE.id,
        label: 'Disable MCP Endpoint',
        commandId: NukeMcpCommands.DISABLE.id,
        category: ['NukeAI', 'External MCP'],
        categoryOrder: 'a',
        order: 'b',
        icon: 'debug-disconnect',
        description: 'Stop the external MCP endpoint and remove its token and config.',
        keywords: ['ai', 'mcp', 'disable', 'external', 'endpoint']
    }
];

/** Register NukeAI's entries in the shared Nuke Tools sidebar. */
@injectable()
export class NukeAiToolsContribution implements NukeToolsContribution {
    constructor(@inject(CommandRegistry) protected readonly commands: CommandRegistry) {}

    registerTools(registry: NukeToolsRegistry): void {
        for (const item of NUKE_AI_TOOL_ITEMS) {
            const { domainCommand, ...tool } = item;
            const visible = domainCommand === undefined ? undefined : () => this.commands.getCommand(domainCommand) !== undefined;
            registry.registerItem({
                ...tool,
                sectionOrder: '0',
                categoryOrder: item.categoryOrder ?? 'a',
                ...(visible === undefined ? {} : { visible })
            });
        }
    }
}
