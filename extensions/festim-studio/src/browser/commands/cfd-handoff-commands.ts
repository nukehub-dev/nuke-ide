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
 * FESTIM same-mesh CFD field handoff command.
 *
 * One command-backed entry point for the Import OpenFOAM fields dialog. The
 * Command Palette, the Mesh tab's **From CFD** section, and Nuke Tools all
 * reach the same dialog.
 *
 * @module festim-studio/browser/commands
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { ApplicationShell, Widget, WidgetManager } from '@theia/core/lib/browser';
import { MessageService } from '@theia/core/lib/common/message-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { FestimStateManager } from '../festim-state-manager';
import type { CfdHandoffPrefill } from '../widgets/festim-dashboard/tabs/cfd-handoff-dialog';
import { FestimDashboardWidget } from '../widgets/festim-dashboard/festim-dashboard-widget';

/** Stable command id for the CFD field handoff. */
export const CFD_HANDOFF_COMMAND_ID = 'nuke.festim.importCfdFields';

/** CFD handoff commands owned by FESTIM Studio. */
export namespace FestimCfdHandoffCommands {
    /** Open the same-mesh OpenFOAM field handoff dialog. */
    export const OPEN_HANDOFF: Command = {
        id: CFD_HANDOFF_COMMAND_ID,
        category: 'FESTIM/Mesh',
        label: 'Import OpenFOAM Fields...'
    };
}

/** Command handler that reveals the dashboard on Mesh and opens the dialog. */
@injectable()
export class FestimCfdHandoffCommandsHandler implements CommandContribution {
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
        registry.registerCommand(FestimCfdHandoffCommands.OPEN_HANDOFF, {
            isEnabled: () => this.stateManager.hasProject,
            isVisible: () => true,
            execute: (prefill?: CfdHandoffPrefill) => {
                if (
                    prefill !== undefined &&
                    (typeof prefill.foamFile !== 'string' ||
                        !prefill.foamFile.endsWith('.foam') ||
                        !Number.isFinite(prefill.sourceTime) ||
                        prefill.sourceTime < 0)
                ) {
                    return this.messageService.warn('Select a valid OpenFOAM snapshot.');
                }
                return this.openHandoff(prefill);
            }
        });
    }

    /** Reveal the dashboard on Mesh and open the one-shot import dialog. */
    protected async openHandoff(prefill?: CfdHandoffPrefill): Promise<void> {
        try {
            if (this.workspaceService.tryGetRoots().length === 0) {
                await this.messageService.warn('Open a workspace folder before importing CFD fields.', { timeout: 5000 });
                return;
            }
            if (!this.stateManager.hasProject) {
                await this.messageService.warn('Open or create a FESTIM project before importing CFD fields.', { timeout: 5000 });
                return;
            }
            const widget = await this.openDashboard();
            if (widget instanceof FestimDashboardWidget) {
                widget.openCfdHandoffDialog(prefill);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Could not open the CFD field import dialog: ${message}`, { timeout: 6000 });
        }
    }

    private async openDashboard(): Promise<Widget> {
        const widget = await this.widgetManager.getOrCreateWidget(FestimDashboardWidget.ID);
        await this.shell.addWidget(widget, { area: 'main' });
        await this.shell.activateWidget(widget.id);
        return widget;
    }
}
