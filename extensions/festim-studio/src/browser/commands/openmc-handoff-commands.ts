// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * FESTIM OpenMC handoff command.
 *
 * One command-backed entry point for the OpenMC-to-FESTIM dialog. The
 * Command Palette, the OpenMC Studio statepoint surface, and the Sources tab
 * all reach the same dialog; optional arguments preselect a statepoint and
 * tally row.
 *
 * @module festim-studio/browser/commands
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { ApplicationShell, Widget, WidgetManager } from '@theia/core/lib/browser';
import { MessageService } from '@theia/core/lib/common/message-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { OPENMC_HANDOFF_COMMAND_ID, parseOpenMcHandoffCommandArgs } from '../../common/openmc-handoff-command';
import type { OpenMcHandoffCommandArgs } from '../../common/openmc-handoff-command';
import { FestimStateManager } from '../festim-state-manager';
import { FestimDashboardWidget } from '../widgets/festim-dashboard/festim-dashboard-widget';

export { OPENMC_HANDOFF_COMMAND_ID, parseOpenMcHandoffCommandArgs };
export type { OpenMcHandoffCommandArgs };

/** OpenMC handoff commands owned by FESTIM Studio. */
export namespace FestimOpenMcHandoffCommands {
    /** Open the OpenMC-to-source handoff dialog. */
    export const OPEN_HANDOFF: Command = {
        id: OPENMC_HANDOFF_COMMAND_ID,
        category: 'FESTIM/Sources',
        label: 'Import OpenMC Tallies...'
    };
}

/** Command handler that reveals the dashboard on Sources & ICs and opens the dialog. */
@injectable()
export class FestimOpenMcHandoffCommandsHandler implements CommandContribution {
    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(FestimStateManager)
    protected readonly stateManager: FestimStateManager;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(FestimOpenMcHandoffCommands.OPEN_HANDOFF, {
            isEnabled: () => this.stateManager.hasProject,
            isVisible: () => true,
            execute: (args?: unknown) => this.openHandoff(args)
        });
    }

    /** Reveal the dashboard and hand the parsed arguments to its dialog. */
    protected async openHandoff(rawArgs: unknown): Promise<void> {
        try {
            if (this.workspaceService.tryGetRoots().length === 0) {
                await this.messageService.warn('Open a workspace folder before importing OpenMC results.', { timeout: 5000 });
                return;
            }
            if (!this.stateManager.hasProject) {
                await this.messageService.warn('Open or create a FESTIM project before importing OpenMC results.', { timeout: 5000 });
                return;
            }
            const widget = await this.openDashboard();
            if (widget instanceof FestimDashboardWidget) {
                widget.openOpenMcHandoffDialog(parseOpenMcHandoffCommandArgs(rawArgs));
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Could not open the OpenMC handoff dialog: ${message}`, { timeout: 6000 });
        }
    }

    private async openDashboard(): Promise<Widget> {
        const widget = await this.widgetManager.getOrCreateWidget(FestimDashboardWidget.ID);
        await this.shell.addWidget(widget, { area: 'main' });
        await this.shell.activateWidget(widget.id);
        return widget;
    }
}
