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
 * FESTIM view commands.
 *
 * Placeholder commands that reveal the dashboard or preview the generated
 * script. No physics is run.
 *
 * @module festim-studio/browser/commands
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { MessageService } from '@theia/core/lib/common/message-service';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { FestimDashboardWidget } from '../widgets/festim-dashboard/festim-dashboard-widget';

export namespace FestimViewCommands {
    /** Command category for all view commands. */
    export const CATEGORY = 'FESTIM/View';

    /** Open or reveal the FESTIM dashboard. */
    export const OPEN_DASHBOARD: Command = {
        id: 'nuke.festim.openDashboard',
        category: CATEGORY,
        label: 'Open FESTIM Dashboard'
    };

    /** Preview the generated `model.py`. */
    export const OPEN_MODEL_PY: Command = {
        id: 'nuke.festim.openModelPy',
        category: CATEGORY,
        label: 'Preview model.py'
    };
}

/**
 * View command handler for the FESTIM dashboard shell.
 *
 * Opening the dashboard reveals the placeholder widget; the `model.py`
 * preview reports through {@link MessageService} until codegen lands.
 */
@injectable()
export class FestimViewCommandsHandler implements CommandContribution {
    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(FestimViewCommands.OPEN_DASHBOARD, {
            isEnabled: () => this.hasWorkspace(),
            isVisible: () => this.hasWorkspace(),
            execute: () => this.openDashboard()
        });

        registry.registerCommand(FestimViewCommands.OPEN_MODEL_PY, {
            isEnabled: () => this.hasWorkspace(),
            isVisible: () => this.hasWorkspace(),
            execute: () => this.openModelPy()
        });
    }

    private hasWorkspace(): boolean {
        try {
            return this.workspaceService.tryGetRoots().length > 0;
        } catch {
            return false;
        }
    }

    private async openDashboard(): Promise<void> {
        const widget = await this.widgetManager.getOrCreateWidget(FestimDashboardWidget.ID);
        await this.shell.addWidget(widget, { area: 'main' });
        await this.shell.activateWidget(widget.id);
    }

    private async openModelPy(): Promise<void> {
        await this.messageService.warn('The model.py preview is pending. Full physics is pending.', { timeout: 3000 });
    }
}
