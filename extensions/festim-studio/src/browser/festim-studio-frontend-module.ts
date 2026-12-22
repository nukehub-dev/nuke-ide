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
 * FESTIM frontend module.
 *
 * Entry point for the FESTIM Theia extension on the frontend. Registers the
 * backend proxy, state, AI capabilities, commands, menus, the open handler
 * for `.nuke-festim` projects, and the dashboard widget factory.
 *
 * @module festim-studio/browser
 * @see {@link FestimBackendService} for the RPC contract
 */

import { ContainerModule, injectable, inject } from '@theia/core/shared/inversify';
import {
    WebSocketConnectionProvider,
    OpenHandler,
    WidgetFactory,
    ApplicationShell,
    WidgetManager,
    Widget,
    WidgetOpenerOptions
} from '@theia/core/lib/browser';
import { CommandContribution, Event, MenuContribution, MenuModelRegistry } from '@theia/core/lib/common';
import { TabBarToolbarContribution } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { MessageService } from '@theia/core/lib/common/message-service';
import URI from '@theia/core/lib/common/uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { NukeToolsContribution, NukeToolsRegistry, NukeToolsWorkbench } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NukeCapabilityContribution, NukeCapabilityContextContribution } from 'nuke-core/lib/common/nuke-capability-protocol';
import { NukePromptActionContribution } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { NukeAnalysisRecipeContribution } from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';
import { NukeMenus } from 'nuke-core/lib/browser/nuke-core-menus';
import { FestimBackendService as FestimBackendServiceToken, FESTIM_BACKEND_PATH, FestimBackendService } from '../common/festim-protocol';
import { migrateProjectFile } from '../common/festim-state-migration';
import { FestimFrontendService } from './festim-frontend-service';
import { FestimStateManager } from './festim-state-manager';
import { FestimEnvironmentService } from './festim-environment-service';
import { FestimActiveCase, FestimCapabilities } from './capabilities/festim-capabilities';
import { FestimCfdExplainContextService } from './capabilities/festim-cfd-explain-context';
import { FestimCadExplainContextService } from './capabilities/festim-cad-explain-context';
import { FestimAiChangeHistory } from './capabilities/festim-ai-change-history';
import { FestimAiReviewService } from './capabilities/festim-ai-review-service';
import { FestimChangeProposalService } from './capabilities/festim-change-proposal-service';
import { FestimContextContribution } from './capabilities/festim-context-contribution';
import { FestimPromptActions } from './capabilities/festim-prompt-actions';
import { FestimUiContextService } from './capabilities/festim-ui-context-service';
import { FestimOpenMcHandoffCapabilities } from './capabilities/festim-openmc-handoff-capabilities';
import { FestimProjectCapabilities } from './capabilities/festim-project-capabilities';
import { FestimRunPlanCapabilities } from './capabilities/festim-run-plan-capabilities';
import { FestimHandoffProposalService } from './capabilities/festim-handoff-proposal-service';
import { FestimProjectCommands, FestimProjectCommandsHandler } from './commands/project-commands';
import { FestimEnvironmentCommands, FestimEnvironmentCommandsHandler } from './commands/environment-commands';
import { FestimRunCommands, FestimRunCommandsHandler } from './commands/run-commands';
import { FestimRunPlanCommands, FestimRunPlanCommandsHandler } from './commands/run-plan-commands';
import { FestimViewCommands, FestimViewCommandsHandler } from './commands/view-commands';
import { FestimOpenMcHandoffCommands, FestimOpenMcHandoffCommandsHandler } from './commands/openmc-handoff-commands';
import { FestimCfdHandoffCommands, FestimCfdHandoffCommandsHandler } from './commands/cfd-handoff-commands';
import { FestimToolbarContribution } from './contributions/festim-toolbar-contribution';
import { FestimNotebookCommandContribution, FestimNotebookRecipeContribution } from './notebook/festim-notebook-recipes';
import { FestimDashboardWidget } from './widgets/festim-dashboard/festim-dashboard-widget';

import './icons/festim-icon-classes.css';
import './widgets/shared/festim-widget.css';
import './widgets/festim-dashboard/festim-dashboard.css';

/** Menu paths for the FESTIM Studio submenu under Tools. */
export namespace FestimMenus {
    /** Root FESTIM Studio menu under Tools. */
    export const FESTIM = [...NukeMenus.TOOLS, '1_festim'];
    /** Environment submenu under FESTIM Studio. */
    export const FESTIM_ENVIRONMENT = [...FESTIM, 'z_environment'];
}

/**
 * Open handler for `.nuke-festim` project files.
 *
 * Claims the highest priority for `.nuke-festim` files, migrates and loads the
 * project state, publishes the active case for AI capabilities, and reveals
 * the dashboard.
 */
@injectable()
export class FestimOpenHandler implements OpenHandler {
    readonly id = 'festim-studio';
    readonly label = 'FESTIM Project';
    readonly priority = 200;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(FestimStateManager)
    protected readonly stateManager: FestimStateManager;

    @inject(FestimActiveCase)
    protected readonly activeCase: FestimActiveCase;

    canHandle(uri: URI, _options?: WidgetOpenerOptions): number {
        return uri.path.ext === '.nuke-festim' ? 200 : 0;
    }

    async open(uri: URI): Promise<Widget> {
        try {
            const content = await this.fileService.readFile(uri);
            const parsed = JSON.parse(content.value.toString()) as {
                version: string;
                state: Parameters<typeof migrateProjectFile>[0]['state'];
            };
            const migrated = migrateProjectFile(parsed as Parameters<typeof migrateProjectFile>[0]);
            const filePath = uri.path.toString();
            this.stateManager.setState(migrated.project.state, false);
            this.stateManager.setProjectPath(filePath);
            this.stateManager.markClean();
            this.activeCase.setActiveCasePath(filePath);
            const widget = await this.widgetManager.getOrCreateWidget(FestimDashboardWidget.ID);
            await this.shell.addWidget(widget, { area: 'main' });
            await this.shell.activateWidget(widget.id);
            if (widget instanceof FestimDashboardWidget) {
                widget.showTab('mesh');
            }
            for (const warning of migrated.warnings ?? []) {
                await this.messageService.warn(warning, { timeout: 5000 });
            }
            await this.messageService.info(`Opened FESTIM project: ${migrated.project.state.metadata?.name ?? 'Untitled'}`, {
                timeout: 3000
            });
            return widget;
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Failed to open FESTIM project: ${msg}`, { timeout: 5000 });
            throw error;
        }
    }
}

/**
 * Nuke Tools sidebar contribution for FESTIM commands.
 *
 * Registers the project lifecycle, run, and view commands so they are
 * searchable in the Nuke Tools sidebar; rows that need an active project stay
 * dimmed until one is loaded.
 */
@injectable()
export class FestimToolsContribution implements NukeToolsContribution {
    @inject(FestimStateManager)
    protected readonly stateManager: FestimStateManager;

    getWorkbenchContext(widget: { id: string; label: string }): NukeToolsWorkbench | undefined {
        if (widget.id !== FestimDashboardWidget.ID) {
            return undefined;
        }
        const { hasProject } = this.stateManager;
        return {
            section: 'FESTIM Studio',
            detail: hasProject ? widget.label : 'No project open',
            commandIds: hasProject
                ? [FestimRunCommands.VALIDATE_CASE.id, FestimViewCommands.OPEN_MODEL_PY.id]
                : [FestimProjectCommands.OPEN_PROJECT.id, FestimProjectCommands.NEW_PROJECT.id]
        };
    }

    registerTools(registry: NukeToolsRegistry): void {
        const requiresProject = () => this.stateManager.hasProject;
        const onDidChange = Event.any<unknown>(this.stateManager.onProjectPathChange, this.stateManager.onStateReload);

        registry.registerItem({
            id: 'festim.project.new',
            label: 'New Project',
            commandId: FestimProjectCommands.NEW_PROJECT.id,
            category: ['FESTIM Studio', 'Project'],
            sectionOrder: 'c',
            icon: 'add',
            description: 'Create a new FESTIM project in the dashboard.'
        });
        registry.registerItem({
            id: 'festim.project.open',
            label: 'Open Project...',
            commandId: FestimProjectCommands.OPEN_PROJECT.id,
            category: ['FESTIM Studio', 'Project'],
            sectionOrder: 'c',
            icon: 'folder-opened',
            description: 'Open an existing FESTIM project.'
        });
        registry.registerItem({
            id: 'festim.project.save',
            label: 'Save Project',
            commandId: FestimProjectCommands.SAVE_PROJECT.id,
            category: ['FESTIM Studio', 'Project'],
            sectionOrder: 'c',
            icon: 'save',
            description: 'Save the active FESTIM project.',
            enabled: requiresProject,
            disabledReason: 'Create or open a FESTIM project first.',
            onDidChangeEnabled: onDidChange
        });
        registry.registerItem({
            id: 'festim.project.saveAs',
            label: 'Save Project As...',
            commandId: FestimProjectCommands.SAVE_PROJECT_AS.id,
            category: ['FESTIM Studio', 'Project'],
            sectionOrder: 'c',
            icon: 'save-as',
            description: 'Save the active FESTIM project under a new path.',
            enabled: requiresProject,
            disabledReason: 'Create or open a FESTIM project first.',
            onDidChangeEnabled: onDidChange
        });
        registry.registerItem({
            id: 'festim.project.importCadMesh',
            label: 'Import CAD Mesh...',
            commandId: FestimProjectCommands.IMPORT_CAD_MESH_FILE.id,
            category: ['FESTIM Studio', 'Project'],
            sectionOrder: 'c',
            icon: 'layers',
            description: 'Open a .festim-mesh.json handoff written by nuke-cad’s Mesh for FESTIM action.'
        });
        registry.registerItem({
            id: 'festim.mesh.importCfdFields',
            label: 'Import OpenFOAM Fields...',
            commandId: FestimCfdHandoffCommands.OPEN_HANDOFF.id,
            category: ['FESTIM Studio', 'Mesh'],
            sectionOrder: 'c',
            icon: 'cloud-download',
            description:
                'Read a .foam case into the FESTIM mesh and map velocity, temperature, turbulent viscosity, and a source field. The case mesh becomes the FESTIM mesh.',
            enabled: requiresProject,
            disabledReason: 'Create or open a FESTIM project first.',
            onDidChangeEnabled: onDidChange
        });
        registry.registerItem({
            id: 'festim.environment.select',
            label: 'Select Python Environment...',
            commandId: FestimEnvironmentCommands.SELECT_ENVIRONMENT.id,
            category: ['FESTIM Studio', 'Environment'],
            sectionOrder: 'c',
            icon: 'settings-gear',
            description: 'Pick the Nuke Core Python environment used for FESTIM.'
        });
        registry.registerItem({
            id: 'festim.environment.install',
            label: 'Install FESTIM Packages',
            commandId: FestimEnvironmentCommands.INSTALL_PACKAGES.id,
            category: ['FESTIM Studio', 'Environment'],
            sectionOrder: 'c',
            icon: 'cloud-download',
            description: 'Install missing FESTIM and FEniCSx packages in the selected environment.'
        });
        registry.registerItem({
            id: 'festim.environment.check',
            label: 'Check FESTIM Environment',
            commandId: FestimEnvironmentCommands.CHECK_ENVIRONMENT.id,
            category: ['FESTIM Studio', 'Environment'],
            sectionOrder: 'c',
            icon: 'check-all',
            description: 'Verify that the selected environment can run FESTIM.'
        });
        registry.registerItem({
            id: 'festim.run.generate',
            label: 'Generate model.py',
            commandId: FestimRunCommands.GENERATE_MODEL_PY.id,
            category: ['FESTIM Studio', 'Run'],
            sectionOrder: 'c',
            icon: 'file-code',
            description: 'Generate a standalone model.py from the active state.',
            enabled: requiresProject,
            disabledReason: 'Create or open a FESTIM project first.',
            onDidChangeEnabled: onDidChange
        });
        registry.registerItem({
            id: 'festim.sources.openMcHandoff',
            label: 'Import OpenMC Tallies...',
            commandId: FestimOpenMcHandoffCommands.OPEN_HANDOFF.id,
            category: ['FESTIM Studio', 'Sources'],
            sectionOrder: 'c',
            icon: 'cloud-download',
            description: 'Preview OpenMC tally sources and a checkpoint temperature, then apply them to the active case.',
            enabled: requiresProject,
            disabledReason: 'Create or open a FESTIM project first.',
            onDidChangeEnabled: onDidChange
        });
        registry.registerItem({
            id: 'festim.run.validate',
            label: 'Validate Case',
            commandId: FestimRunCommands.VALIDATE_CASE.id,
            category: ['FESTIM Studio', 'Run'],
            sectionOrder: 'c',
            icon: 'check-all',
            description: 'Validate the active FESTIM case without starting the solver.',
            enabled: requiresProject,
            disabledReason: 'Create or open a FESTIM project first.',
            onDidChangeEnabled: onDidChange
        });
        registry.registerItem({
            id: 'festim.run.case',
            label: 'Run Case',
            commandId: FestimRunCommands.RUN_CASE.id,
            category: ['FESTIM Studio', 'Run'],
            sectionOrder: 'c',
            icon: 'play',
            description: 'Run the active FESTIM case.',
            enabled: requiresProject,
            disabledReason: 'Create or open a FESTIM project first.',
            onDidChangeEnabled: onDidChange
        });
        registry.registerItem({
            id: 'festim.run.stop',
            label: 'Stop Case',
            commandId: FestimRunCommands.STOP_CASE.id,
            category: ['FESTIM Studio', 'Run'],
            sectionOrder: 'c',
            icon: 'stop',
            description: 'Cancel the active FESTIM backend job.',
            enabled: requiresProject,
            disabledReason: 'Create or open a FESTIM project first.',
            onDidChangeEnabled: onDidChange
        });
        registry.registerItem({
            id: 'festim.run.plan',
            label: 'Open Run Plan',
            commandId: FestimRunPlanCommands.RUN_PLAN.id,
            category: ['FESTIM Studio', 'Run'],
            sectionOrder: 'c',
            icon: 'play-circle',
            description: 'Open Results with an optional run or sweep plan; opening never starts the solver.',
            enabled: requiresProject,
            disabledReason: 'Create or open a FESTIM project first.',
            onDidChangeEnabled: onDidChange
        });
        registry.registerItem({
            id: 'festim.view.dashboard',
            label: 'Open Dashboard',
            commandId: FestimViewCommands.OPEN_DASHBOARD.id,
            category: ['FESTIM Studio', 'View'],
            sectionOrder: 'c',
            iconClass: 'nuke-domain-icon-festim',
            description: 'Open the FESTIM dashboard.'
        });
        registry.registerItem({
            id: 'festim.view.model',
            label: 'Preview model.py',
            commandId: FestimViewCommands.OPEN_MODEL_PY.id,
            category: ['FESTIM Studio', 'View'],
            sectionOrder: 'c',
            icon: 'code',
            description: 'Preview the generated model.py.',
            enabled: requiresProject,
            disabledReason: 'Create or open a FESTIM project first.',
            onDidChangeEnabled: onDidChange
        });
    }
}

/**
 * Tools menu contribution for FESTIM commands.
 *
 * Registers the FESTIM submenu under Tools with the same placeholder
 * commands as the Nuke Tools sidebar.
 */
@injectable()
export class FestimMenuContribution implements MenuContribution {
    registerMenus(menus: MenuModelRegistry): void {
        menus.registerSubmenu(FestimMenus.FESTIM, 'FESTIM Studio');
        menus.registerSubmenu(FestimMenus.FESTIM_ENVIRONMENT, 'Environment');
        menus.registerMenuAction(FestimMenus.FESTIM_ENVIRONMENT, {
            commandId: FestimEnvironmentCommands.SELECT_ENVIRONMENT.id,
            label: 'Select Python Environment...',
            order: 'a'
        });
        menus.registerMenuAction(FestimMenus.FESTIM_ENVIRONMENT, {
            commandId: FestimEnvironmentCommands.INSTALL_PACKAGES.id,
            label: 'Install FESTIM Packages',
            order: 'b'
        });
        menus.registerMenuAction(FestimMenus.FESTIM_ENVIRONMENT, {
            commandId: FestimEnvironmentCommands.CHECK_ENVIRONMENT.id,
            label: 'Check FESTIM Environment',
            order: 'c'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimProjectCommands.NEW_PROJECT.id,
            label: 'New Project',
            order: 'a'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimProjectCommands.OPEN_PROJECT.id,
            label: 'Open Project...',
            order: 'b'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimProjectCommands.SAVE_PROJECT.id,
            label: 'Save Project',
            order: 'c'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimProjectCommands.SAVE_PROJECT_AS.id,
            label: 'Save Project As...',
            order: 'd'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimProjectCommands.IMPORT_CAD_MESH_FILE.id,
            label: 'Import CAD Mesh...',
            order: 'd1'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimCfdHandoffCommands.OPEN_HANDOFF.id,
            label: 'Import OpenFOAM Fields...',
            order: 'd1a'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimOpenMcHandoffCommands.OPEN_HANDOFF.id,
            label: 'Import OpenMC Tallies...',
            order: 'd2'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimViewCommands.OPEN_DASHBOARD.id,
            label: 'Open Dashboard',
            order: 'e'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimRunCommands.GENERATE_MODEL_PY.id,
            label: 'Generate model.py',
            order: 'f'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimRunCommands.VALIDATE_CASE.id,
            label: 'Validate Case',
            order: 'g'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimRunCommands.RUN_CASE.id,
            label: 'Run Case',
            order: 'h'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimRunPlanCommands.RUN_PLAN.id,
            label: 'Open Run Plan',
            order: 'h1'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimRunCommands.STOP_CASE.id,
            label: 'Stop Case',
            order: 'i'
        });
        menus.registerMenuAction(FestimMenus.FESTIM, {
            commandId: FestimViewCommands.OPEN_MODEL_PY.id,
            label: 'Preview model.py',
            order: 'j'
        });
    }
}

/**
 * The FESTIM frontend {@link ContainerModule}.
 *
 * Binds the JSON-RPC backend proxy, the state manager, AI capabilities, the
 * `nuke.festim.*` lifecycle/run/view commands, the open handler, sidebar
 * tools, the Tools menu, and the dashboard widget factory.
 */
export default new ContainerModule((bind) => {
    bind(FestimBackendServiceToken)
        .toDynamicValue((ctx) => {
            const connectionProvider = ctx.container.get(WebSocketConnectionProvider);
            return connectionProvider.createProxy<FestimBackendService>(FESTIM_BACKEND_PATH);
        })
        .inSingletonScope();

    bind(FestimFrontendService).toSelf().inSingletonScope();
    bind(FestimStateManager).toSelf().inSingletonScope();
    bind(FestimEnvironmentService).toSelf().inSingletonScope();
    bind(FestimActiveCase).toSelf().inSingletonScope();
    bind(FestimUiContextService).toSelf().inSingletonScope();

    bind(FestimChangeProposalService).toSelf().inSingletonScope();
    bind(FestimAiChangeHistory).toSelf().inSingletonScope();
    bind(FestimAiReviewService).toSelf().inSingletonScope();

    bind(FestimPromptActions).toSelf().inSingletonScope();
    bind(NukePromptActionContribution).toService(FestimPromptActions);

    bind(FestimCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(FestimCapabilities);
    bind(FestimCfdExplainContextService).toSelf().inSingletonScope();
    bind(FestimCadExplainContextService).toSelf().inSingletonScope();

    bind(FestimHandoffProposalService).toSelf().inSingletonScope();
    bind(FestimOpenMcHandoffCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(FestimOpenMcHandoffCapabilities);

    bind(FestimProjectCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(FestimProjectCapabilities);

    bind(FestimRunPlanCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(FestimRunPlanCapabilities);

    bind(FestimContextContribution).toSelf().inSingletonScope();
    bind(NukeCapabilityContextContribution).toService(FestimContextContribution);

    bind(FestimProjectCommandsHandler).toSelf().inSingletonScope();
    bind(CommandContribution).toService(FestimProjectCommandsHandler);
    bind(FestimEnvironmentCommandsHandler).toSelf().inSingletonScope();
    bind(CommandContribution).toService(FestimEnvironmentCommandsHandler);
    bind(FestimRunCommandsHandler).toSelf().inSingletonScope();
    bind(CommandContribution).toService(FestimRunCommandsHandler);
    bind(FestimRunPlanCommandsHandler).toSelf().inSingletonScope();
    bind(CommandContribution).toService(FestimRunPlanCommandsHandler);
    bind(FestimViewCommandsHandler).toSelf().inSingletonScope();
    bind(CommandContribution).toService(FestimViewCommandsHandler);
    bind(FestimOpenMcHandoffCommandsHandler).toSelf().inSingletonScope();
    bind(CommandContribution).toService(FestimOpenMcHandoffCommandsHandler);
    bind(FestimCfdHandoffCommandsHandler).toSelf().inSingletonScope();
    bind(CommandContribution).toService(FestimCfdHandoffCommandsHandler);

    bind(FestimToolbarContribution).toSelf().inSingletonScope();
    bind(TabBarToolbarContribution).toService(FestimToolbarContribution);

    bind(FestimOpenHandler).toSelf().inSingletonScope();
    bind(OpenHandler).toService(FestimOpenHandler);

    bind(FestimToolsContribution).toSelf().inSingletonScope();
    bind(NukeToolsContribution).toService(FestimToolsContribution);

    bind(FestimMenuContribution).toSelf().inSingletonScope();
    bind(MenuContribution).toService(FestimMenuContribution);

    bind(FestimDashboardWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue((ctx) => ({
            id: FestimDashboardWidget.ID,
            createWidget: () => ctx.container.get(FestimDashboardWidget)
        }))
        .inSingletonScope();

    bind(FestimNotebookRecipeContribution).toSelf().inSingletonScope();
    bind(NukeAnalysisRecipeContribution).toService(FestimNotebookRecipeContribution);
    bind(FestimNotebookCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(FestimNotebookCommandContribution);
});
