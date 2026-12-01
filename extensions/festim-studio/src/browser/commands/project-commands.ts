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
 * FESTIM project commands.
 *
 * Placeholder lifecycle commands for `.nuke-festim` projects. Executing a
 * command opens the FESTIM dashboard and reports through {@link MessageService};
 * no file is read or written and no physics is run.
 *
 * @module festim-studio/browser/commands
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { ApplicationShell, Widget, WidgetManager } from '@theia/core/lib/browser';
import { MessageService } from '@theia/core/lib/common/message-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { NUKE_FESTIM_MESH_HANDOFF_COMMAND, isNukeCadMeshHandoff } from 'nuke-core/lib/common';
import { FestimStateManager } from '../festim-state-manager';
import { FestimDashboardWidget } from '../widgets/festim-dashboard/festim-dashboard-widget';

export namespace FestimProjectCommands {
    /** Command category for all project lifecycle commands. */
    export const CATEGORY = 'FESTIM/Project';

    /** Create a new FESTIM project in the dashboard. */
    export const NEW_PROJECT: Command = {
        id: 'nuke.festim.newProject',
        category: CATEGORY,
        label: 'New FESTIM Project'
    };

    /** Open an existing FESTIM project from disk. */
    export const OPEN_PROJECT: Command = {
        id: 'nuke.festim.openProject',
        category: CATEGORY,
        label: 'Open FESTIM Project...'
    };

    /** Save the active FESTIM project. */
    export const SAVE_PROJECT: Command = {
        id: 'nuke.festim.saveProject',
        category: CATEGORY,
        label: 'Save FESTIM Project'
    };

    /** Save the active FESTIM project under a new path. */
    export const SAVE_PROJECT_AS: Command = {
        id: 'nuke.festim.saveProjectAs',
        category: CATEGORY,
        label: 'Save FESTIM Project As...'
    };

    /** Runtime handoff command used by nuke-cad's "Mesh for FESTIM" action. */
    export const IMPORT_CAD_MESH: Command = {
        id: NUKE_FESTIM_MESH_HANDOFF_COMMAND,
        category: CATEGORY,
        label: 'Import CAD Mesh (handoff)'
    };

    /** Open a `.festim-mesh.json` manifest from the Mesh tab or Command Palette. */
    export const IMPORT_CAD_MESH_FILE: Command = {
        id: 'nuke.festim.importCadMeshFile',
        category: CATEGORY,
        label: 'Import CAD Mesh...'
    };
}

/**
 * Project command handler for the FESTIM dashboard.
 *
 * `New` opens the template picker, `Open` prompts for a `.nuke-festim` file,
 * and `Save`/`Save As` write the project through the dashboard widget.
 */
@injectable()
export class FestimProjectCommandsHandler implements CommandContribution {
    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(FestimStateManager)
    protected readonly stateManager: FestimStateManager;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(FestimProjectCommands.NEW_PROJECT, {
            isEnabled: () => this.hasWorkspace(),
            isVisible: () => this.hasWorkspace(),
            execute: () => this.newProject()
        });

        registry.registerCommand(FestimProjectCommands.OPEN_PROJECT, {
            isEnabled: () => this.hasWorkspace(),
            isVisible: () => this.hasWorkspace(),
            execute: () => this.openProject()
        });

        registry.registerCommand(FestimProjectCommands.SAVE_PROJECT, {
            isEnabled: () => this.stateManager.hasProject,
            isVisible: () => this.hasWorkspace(),
            execute: () => this.saveProject()
        });

        registry.registerCommand(FestimProjectCommands.SAVE_PROJECT_AS, {
            isEnabled: () => this.stateManager.hasProject,
            isVisible: () => this.hasWorkspace(),
            execute: () => this.saveProjectAs()
        });

        registry.registerCommand(FestimProjectCommands.IMPORT_CAD_MESH, {
            // Hidden: the CAD extension invokes it with the mesh payload.
            isVisible: () => false,
            execute: (handoff: unknown) => this.importCadMesh(handoff)
        });

        registry.registerCommand(FestimProjectCommands.IMPORT_CAD_MESH_FILE, {
            execute: () => this.importCadMeshFile()
        });
    }

    private hasWorkspace(): boolean {
        try {
            return this.workspaceService.tryGetRoots().length > 0;
        } catch {
            return false;
        }
    }

    private async newProject(): Promise<void> {
        const widget = await this.openDashboard();
        if (widget instanceof FestimDashboardWidget) {
            widget.openNewProjectDialog();
        }
    }

    private async openProject(): Promise<void> {
        const widget = await this.openDashboard();
        if (widget instanceof FestimDashboardWidget) {
            await widget.openProject();
        }
    }

    private async saveProject(): Promise<void> {
        const widget = await this.widgetManager.getOrCreateWidget(FestimDashboardWidget.ID);
        if (widget instanceof FestimDashboardWidget) {
            await widget.saveProject();
        }
    }

    private async saveProjectAs(): Promise<void> {
        const widget = await this.widgetManager.getOrCreateWidget(FestimDashboardWidget.ID);
        if (widget instanceof FestimDashboardWidget) {
            await widget.saveProjectAs();
        }
    }

    /**
     * Open a new FESTIM scaffold from a CAD mesh handoff payload.
     *
     * The CAD command calls this through the command bus; the same path backs
     * the file-based import so both entries behave identically.
     */
    private async importCadMesh(value: unknown): Promise<void> {
        if (!isNukeCadMeshHandoff(value)) {
            await this.messageService.error('The CAD mesh handoff is incomplete. Mesh the CAD document again with "Mesh for FESTIM".', {
                timeout: 6000
            });
            return;
        }
        const widget = await this.openDashboard();
        if (widget instanceof FestimDashboardWidget) {
            await widget.importCadMesh(value);
        }
    }

    /** Pick and import a `<stem>.festim-mesh.json` manifest written by nuke-cad. */
    private async importCadMeshFile(): Promise<void> {
        const widget = await this.openDashboard();
        if (widget instanceof FestimDashboardWidget) {
            await widget.importCadMeshFile();
        }
    }

    private async openDashboard(): Promise<Widget> {
        const widget = await this.widgetManager.getOrCreateWidget(FestimDashboardWidget.ID);
        await this.shell.addWidget(widget, { area: 'main' });
        // Activation can wait indefinitely when the CAD viewport keeps focus.
        // Import only needs the attached widget, which addWidget already did.
        void this.shell.activateWidget(widget.id).catch(() => undefined);
        return widget;
    }
}
