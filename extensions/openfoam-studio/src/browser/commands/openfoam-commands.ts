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
 * OpenFOAM Studio workspace and project commands.
 *
 * Opening the dashboard and creating a project never require a workspace;
 * building a case does, and the dashboard explains that inside the Case tab.
 * Project commands delegate to the dashboard so the header buttons and the
 * Command Palette share one lifecycle path.
 *
 * @module openfoam-studio/browser/commands
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { ApplicationShell, Widget, WidgetManager } from '@theia/core/lib/browser';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { OpenFOAMStateManager } from '../openfoam-state-manager';
import { OpenFOAMDashboardWidget } from '../widgets/openfoam-dashboard-widget';

export namespace OpenFOAMCommands {
    /** Command category for OpenFOAM Studio workspace commands. */
    export const CATEGORY = 'OpenFOAM/Workspace';

    /** Command category for OpenFOAM Studio environment commands. */
    export const ENVIRONMENT_CATEGORY = 'OpenFOAM/Environment';

    /** Open or reveal the OpenFOAM Studio dashboard. */
    export const OPEN_DASHBOARD: Command = {
        id: 'nuke.openfoam.openDashboard',
        category: CATEGORY,
        label: 'Open OpenFOAM Studio Dashboard'
    };

    /** Reveal the dashboard's Case environment card and focus the first missing toolchain row. */
    export const REVIEW_ENVIRONMENT: Command = {
        id: 'nuke.openfoam.reviewEnvironment',
        category: ENVIRONMENT_CATEGORY,
        label: 'Review OpenFOAM Environment'
    };

    /** Re-probe the OpenFOAM toolchain from the dashboard. */
    export const CHECK_ENVIRONMENT: Command = {
        id: 'nuke.openfoam.checkEnvironment',
        category: ENVIRONMENT_CATEGORY,
        label: 'Check OpenFOAM Environment'
    };

    /** Open the Environment toolchain panel for register, validate, and pin actions. */
    export const MANAGE_TOOLCHAINS: Command = {
        id: 'nuke.openfoam.manageToolchains',
        category: ENVIRONMENT_CATEGORY,
        label: 'Manage OpenFOAM Toolchains'
    };

    /** Reveal one saved attempt in Results at a requested view. */
    export const OPEN_RESULTS: Command = {
        id: 'nuke.openfoam.openResults',
        category: 'OpenFOAM/Results',
        label: 'Open OpenFOAM Results'
    };

    /** Reopen the project's saved Visualizer comparison. */
    export const REOPEN_COMPARISON: Command = {
        id: 'nuke.openfoam.reopenComparison',
        category: 'OpenFOAM/Results',
        label: 'Reopen OpenFOAM Saved Comparison'
    };
}

/** Project lifecycle commands, also mirrored by the dashboard header. */
export namespace OpenFOAMProjectCommands {
    /** Command category for project lifecycle commands. */
    export const CATEGORY = 'OpenFOAM/Project';

    /** Create a new guided project. */
    export const NEW_PROJECT: Command = {
        id: 'nuke.openfoam.newProject',
        category: CATEGORY,
        label: 'New OpenFOAM Studio Project'
    };

    /** Open a `.nuke-openfoam` project from disk. */
    export const OPEN_PROJECT: Command = {
        id: 'nuke.openfoam.openProject',
        category: CATEGORY,
        label: 'Open OpenFOAM Project or Case...'
    };

    /** Save the active project. */
    export const SAVE_PROJECT: Command = {
        id: 'nuke.openfoam.saveProject',
        category: CATEGORY,
        label: 'Save OpenFOAM Studio Project'
    };

    /** Save the active project under a new path. */
    export const SAVE_PROJECT_AS: Command = {
        id: 'nuke.openfoam.saveProjectAs',
        category: CATEGORY,
        label: 'Save OpenFOAM Studio Project As...'
    };

    /** Receiving side of OpenMC Studio's "Send to OpenFOAM Studio" action. */
    export const OPEN_HANDOFF: Command = {
        id: 'nuke.openfoam.openHandoff',
        category: 'OpenFOAM/Materials',
        label: 'Import OpenMC Nuclear Data (handoff)'
    };

    export const IMPORT_REGIONAL_MESH: Command = { id: 'nuke.openfoam.importRegionalMesh' };
}

/** Registers the OpenFOAM Studio workspace and project commands. */
@injectable()
export class OpenFOAMCommandsHandler implements CommandContribution {
    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(OpenFOAMStateManager)
    protected readonly stateManager: OpenFOAMStateManager;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(OpenFOAMCommands.OPEN_DASHBOARD, {
            execute: () => this.openDashboard()
        });
        registry.registerCommand(OpenFOAMCommands.REVIEW_ENVIRONMENT, {
            execute: async () => {
                const widget = await this.openDashboard();
                widget.openEnvironmentSetup(true);
            }
        });
        registry.registerCommand(OpenFOAMCommands.CHECK_ENVIRONMENT, {
            execute: async () => {
                const widget = await this.openDashboard();
                await widget.checkEnvironmentNow();
            }
        });
        registry.registerCommand(OpenFOAMCommands.MANAGE_TOOLCHAINS, {
            execute: async () => {
                const widget = await this.openDashboard();
                widget.openToolchainPanel();
            }
        });
        registry.registerCommand(OpenFOAMCommands.OPEN_RESULTS, {
            execute: async (runId?: unknown, view?: unknown, sampleId?: unknown) => {
                const widget = await this.openDashboard();
                if (typeof runId === 'string' && runId.length > 0) {
                    await widget.showResults(
                        runId,
                        typeof view === 'string' ? view : undefined,
                        typeof sampleId === 'string' ? sampleId : undefined
                    );
                }
            }
        });
        registry.registerCommand(OpenFOAMCommands.REOPEN_COMPARISON, {
            execute: async () => {
                const widget = await this.openDashboard();
                widget.reopenComparison();
            }
        });
        registry.registerCommand(OpenFOAMProjectCommands.NEW_PROJECT, {
            isEnabled: () => this.hasWorkspace(),
            isVisible: () => this.hasWorkspace(),
            execute: async () => {
                const widget = await this.openDashboard();
                widget.newProject();
            }
        });
        registry.registerCommand(OpenFOAMProjectCommands.OPEN_PROJECT, {
            isEnabled: () => this.hasWorkspace(),
            isVisible: () => this.hasWorkspace(),
            execute: async () => {
                const widget = await this.openDashboard();
                await widget.openProject();
            }
        });
        registry.registerCommand(OpenFOAMProjectCommands.SAVE_PROJECT, {
            isEnabled: () => this.stateManager.hasProject,
            isVisible: () => this.hasWorkspace(),
            execute: async () => {
                const widget = await this.getDashboard();
                await widget.saveProject();
            }
        });
        registry.registerCommand(OpenFOAMProjectCommands.SAVE_PROJECT_AS, {
            isEnabled: () => this.stateManager.hasProject,
            isVisible: () => this.hasWorkspace(),
            execute: async () => {
                const widget = await this.getDashboard();
                await widget.saveProjectAs();
            }
        });
        registry.registerCommand(OpenFOAMProjectCommands.OPEN_HANDOFF, {
            // Hidden: OpenMC Studio invokes it with the statepoint payload.
            isVisible: () => false,
            execute: async (payload: unknown) => {
                const widget = await this.openDashboard();
                widget.openOpenMcHandoff(payload);
            }
        });
        registry.registerCommand(OpenFOAMProjectCommands.IMPORT_REGIONAL_MESH, {
            isVisible: () => false,
            execute: async (payload: unknown) => (await this.openDashboard()).importRegionalMesh(payload)
        });
    }

    protected hasWorkspace(): boolean {
        try {
            return this.workspaceService.tryGetRoots().length > 0;
        } catch {
            return false;
        }
    }

    /** Reveal the dashboard in the main area, creating it on first use. */
    async openDashboard(): Promise<OpenFOAMDashboardWidget> {
        const widget = await this.getDashboard();
        await this.shell.addWidget(widget, { area: 'main' });
        await this.shell.activateWidget(widget.id);
        return widget;
    }

    /** Resolve the dashboard widget without changing the layout. */
    protected async getDashboard(): Promise<OpenFOAMDashboardWidget> {
        const widget: Widget = await this.widgetManager.getOrCreateWidget(OpenFOAMDashboardWidget.ID);
        if (!(widget instanceof OpenFOAMDashboardWidget)) {
            throw new Error('The OpenFOAM Studio dashboard widget is unavailable.');
        }
        return widget;
    }
}
