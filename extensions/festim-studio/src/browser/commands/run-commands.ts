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
 * FESTIM run commands.
 *
 * Register the tab-bar run controls and the Command Palette entries for
 * generating, validating, running, and stopping a case. All actions delegate
 * to the dashboard widget so the toolbar and Results tab share one path.
 *
 * @module festim-studio/browser/commands
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { MessageService } from '@theia/core/lib/common/message-service';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import * as path from 'path';
import { FestimFrontendService } from '../festim-frontend-service';
import { FestimEnvironmentService } from '../festim-environment-service';
import { FestimStateManager } from '../festim-state-manager';
import { FestimDashboardWidget } from '../widgets/festim-dashboard/festim-dashboard-widget';

export namespace FestimRunCommands {
    /** Command category for all run commands. */
    export const CATEGORY = 'FESTIM/Run';

    /** Generate a standalone `model.py` from the active state. */
    export const GENERATE_MODEL_PY: Command = {
        id: 'nuke.festim.generateModelPy',
        category: CATEGORY,
        label: 'Generate model.py'
    };

    /** Validate the active case without starting the solver. */
    export const VALIDATE_CASE: Command = {
        id: 'nuke.festim.validateCase',
        category: CATEGORY,
        label: 'Validate FESTIM Case',
        iconClass: 'codicon codicon-check-all'
    };

    /** Run the active case. */
    export const RUN_CASE: Command = {
        id: 'nuke.festim.runCase',
        category: CATEGORY,
        label: 'Run FESTIM Case',
        iconClass: 'codicon codicon-play'
    };

    /** Stop the active case. */
    export const STOP_CASE: Command = {
        id: 'nuke.festim.stopCase',
        category: CATEGORY,
        label: 'Stop FESTIM Case',
        iconClass: 'codicon codicon-stop'
    };
}

/**
 * Run command handler for the FESTIM dashboard shell.
 *
 * Commands open and activate the dashboard when needed, then delegate to its
 * public run controls. The tab-bar toolbar registers the same commands.
 */
@injectable()
export class FestimRunCommandsHandler implements CommandContribution {
    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(FestimStateManager)
    protected readonly stateManager: FestimStateManager;

    @inject(FestimFrontendService)
    protected readonly frontendService: FestimFrontendService;

    @inject(FestimEnvironmentService)
    protected readonly environmentService: FestimEnvironmentService;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(FestimRunCommands.GENERATE_MODEL_PY, {
            isEnabled: () => this.canAct(),
            isVisible: () => this.hasWorkspace(),
            execute: () => this.generateModelPy()
        });

        registry.registerCommand(FestimRunCommands.VALIDATE_CASE, {
            isEnabled: () => this.canAct(),
            isVisible: () => this.hasWorkspace(),
            execute: () => this.validateCase()
        });

        registry.registerCommand(FestimRunCommands.RUN_CASE, {
            isEnabled: () => this.canAct() && !this.isRunning() && this.isEnvironmentReady(),
            isVisible: () => this.hasWorkspace(),
            execute: () => this.runCase()
        });

        registry.registerCommand(FestimRunCommands.STOP_CASE, {
            isEnabled: () => this.isRunning(),
            isVisible: () => this.hasWorkspace(),
            execute: () => this.stopCase()
        });
    }

    private hasWorkspace(): boolean {
        try {
            return this.workspaceService.tryGetRoots().length > 0;
        } catch {
            return false;
        }
    }

    /** Run/validate need both a workspace and a loaded or new project. */
    private canAct(): boolean {
        return this.hasWorkspace() && this.stateManager.hasProject;
    }

    /** Whether the dashboard reports an active run. */
    private isRunning(): boolean {
        const widget = this.widgetManager.tryGetWidget(FestimDashboardWidget.ID);
        return widget instanceof FestimDashboardWidget ? widget.isSimulationRunning : false;
    }

    /** Run stays disabled until the Environment card reports FESTIM ready. */
    private isEnvironmentReady(): boolean {
        const status = this.environmentService.getStatus();
        return status.ready && status.checking !== true;
    }

    /** Resolve the dashboard, creating and activating it when requested. */
    private async getDashboard(activate: boolean): Promise<FestimDashboardWidget | undefined> {
        const widget = activate
            ? await this.widgetManager.getOrCreateWidget(FestimDashboardWidget.ID)
            : this.widgetManager.tryGetWidget(FestimDashboardWidget.ID);
        if (!(widget instanceof FestimDashboardWidget)) {
            return undefined;
        }
        if (activate) {
            await this.shell.addWidget(widget, { area: 'main' });
            await this.shell.activateWidget(widget.id);
        }
        return widget;
    }

    private async generateModelPy(): Promise<void> {
        const projectPath = this.stateManager.projectPath;
        if (projectPath === undefined) {
            await this.messageService.warn('Save the project before generating model.py.', { timeout: 4000 });
            return;
        }
        const directory = path.dirname(projectPath);
        const result = await this.frontendService.generateModelPy({
            state: this.stateManager.getState(),
            outputDirectory: directory,
            projectDirectory: directory,
            overwrite: true
        });
        if (result.success) {
            await this.messageService.info(`Generated ${result.modelPyPath ?? 'model.py'}`, { timeout: 4000 });
        } else {
            await this.messageService.error(result.error ?? 'Could not generate model.py.');
        }
    }

    private async runCase(): Promise<void> {
        const widget = await this.getDashboard(true);
        if (widget === undefined) {
            await this.messageService.error('Could not open the FESTIM dashboard.');
            return;
        }
        await widget.runSimulation();
    }

    private async stopCase(): Promise<void> {
        const widget = await this.getDashboard(false);
        if (widget === undefined) {
            return;
        }
        await widget.stopSimulation();
    }

    private async validateCase(): Promise<void> {
        const widget = await this.getDashboard(true);
        if (widget === undefined) {
            await this.messageService.error('Could not open the FESTIM dashboard.');
            return;
        }
        await widget.validateModel();
    }
}
