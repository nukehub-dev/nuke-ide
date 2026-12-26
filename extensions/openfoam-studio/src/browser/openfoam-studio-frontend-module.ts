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
 * OpenFOAM Studio frontend module.
 *
 * Registers the JSON-RPC backend proxy, the shared project state manager, the
 * dashboard and project commands, the `*.nuke-openfoam` open handler, the user
 * preferences for recent projects and the fixed OpenFOAM source script, the
 * toolchain status-bar item, and the Nuke Tools entries. The NukeAI boundary
 * exposes read-only case/environment/run inspection plus confirmed template
 * parameter and project-creation previews; there is no raw dictionary editor
 * and the guided build and run go through the foamForNuclear bridge only.
 *
 * @module openfoam-studio/browser
 */

import { ContainerModule, inject, injectable } from '@theia/core/shared/inversify';
import {
    ApplicationShell,
    FrontendApplicationContribution,
    OpenHandler,
    Widget,
    WidgetFactory,
    WidgetManager,
    WidgetOpenerOptions,
    WebSocketConnectionProvider
} from '@theia/core/lib/browser';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { PreferenceContribution } from '@theia/core/lib/common/preferences';
import { URI } from '@theia/core/lib/common/uri';
import { NukeCapabilityContribution, NukeCapabilityContextContribution } from 'nuke-core/lib/common/nuke-capability-protocol';
import { NukePromptActionContribution } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { NukeAnalysisRecipeContribution } from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';
import { NUKE_AI_PROMPT_COMMAND } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import { NukeToolsContribution, NukeToolsRegistry } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NukeToolchainContribution } from 'nuke-core/lib/common';
import { OPENFOAM_STUDIO_BACKEND_PATH, OpenFOAMStudioBackendService } from '../common/openfoam-studio-protocol';
import { OpenFOAMFrontendService } from './openfoam-studio-frontend-service';
import { OpenFOAMToolchainProvider } from './openfoam-toolchain-provider';
import { OpenFOAMToolchainService } from './openfoam-toolchain-service';
import { OpenFOAMStateManager } from './openfoam-state-manager';
import { createOpenFOAMPreferenceContribution, OpenFOAMPreferenceContribution } from './openfoam-studio-preferences';
import { OpenFOAMCommands, OpenFOAMCommandsHandler, OpenFOAMProjectCommands } from './commands/openfoam-commands';
import { OpenFOAMCapabilities } from './capabilities/openfoam-capabilities';
import { OpenFOAMContextContribution } from './capabilities/openfoam-context-contribution';
import { OpenFOAMPromptActions } from './capabilities/openfoam-prompt-actions';
import { OpenFOAMAiAskService } from './capabilities/openfoam-ask-ai-service';
import { OpenFOAMUiContextService } from './capabilities/openfoam-ui-context-service';
import { OpenFOAMAiCommands, OpenFOAMAiCommandsHandler } from './openfoam-ai-commands';
import { OpenFOAMToolchainStatusService } from './openfoam-toolchain-status';
import { OpenFOAMToolchainStatusBarContribution } from './openfoam-toolchain-status-bar-contribution';
import { OPENFOAM_DASHBOARD_WIDGET_ID, OpenFOAMDashboardWidget } from './widgets/openfoam-dashboard-widget';
import {
    OPENFOAM_RUN_MONITOR_WIDGET_ID,
    OpenFOAMRunMonitorCommandContribution,
    OpenFOAMRunMonitorWidget
} from './widgets/openfoam-run-monitor-widget';
import {
    OPENFOAM_RESULTS_OUTLINE_WIDGET_ID,
    OpenFOAMResultsOutlineCommandContribution,
    OpenFOAMResultsOutlineWidget
} from './widgets/openfoam-results-outline-widget';
import { OPENFOAM_CASE_EDIT_WIDGET_ID, OpenFOAMCaseEditWidget } from './widgets/openfoam-case-edit-widget';
import { OpenFOAMCaseEditCommandContribution } from './commands/openfoam-case-edit-commands';
import { OpenFOAMNotebookCommandContribution, OpenFOAMNotebookRecipeContribution } from './notebook/openfoam-notebook-recipes';
import {
    OPENFOAM_MESH_INSPECTION_WIDGET_ID,
    OpenFOAMMeshInspectionCommandContribution,
    OpenFOAMMeshInspectionWidget
} from './widgets/openfoam-mesh-inspection-widget';
import { OpenFOAMDerivedViewWidget } from './widgets/openfoam-derived-view-widget';

import './widgets/openfoam-dashboard.css';
import './widgets/openfoam-derived-view.css';
import './icons/openfoam-icon-classes.css';

/**
 * Open handler for `.nuke-openfoam` project files.
 *
 * Reads and validates the project through the state manager, then reveals the
 * dashboard. A malformed file keeps the current project and reports the
 * returned finding; it never throws out of the opener chain.
 */
@injectable()
export class OpenFOAMOpenHandler implements OpenHandler {
    readonly id = 'openfoam-studio';
    readonly label = 'OpenFOAM Studio Project';
    readonly priority = 200;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    canHandle(uri: URI, _options?: WidgetOpenerOptions): number {
        return uri.scheme.startsWith('nuke-openfoam-') || ['.nuke-openfoam', '.foam'].includes(uri.path.ext.toLowerCase()) ? 200 : 0;
    }

    async open(uri: URI): Promise<Widget> {
        const widget = await this.widgetManager.getOrCreateWidget<OpenFOAMDashboardWidget>(OpenFOAMDashboardWidget.ID);
        await this.shell.addWidget(widget, { area: 'main' });
        await this.shell.activateWidget(widget.id);
        if (widget instanceof OpenFOAMDashboardWidget) {
            if (uri.scheme === 'nuke-openfoam-setup') {
                widget.revealCustomFinding(uri.path.base);
            } else if (uri.scheme === 'nuke-openfoam-review') {
                await widget.revealAiReview(uri.path.base, uri.query);
            } else if (uri.scheme === 'nuke-openfoam-view') {
                await widget.revealAiView(uri.path.base, uri.query);
            } else if (uri.scheme === 'nuke-openfoam-study') {
                await widget.revealAiStudy(uri.path.base);
            } else if (uri.path.ext.toLowerCase() === '.foam') {
                await widget.openCaseMarker(uri);
            } else {
                await widget.adoptOpenedProject(uri);
            }
        }
        return widget;
    }
}

/** Nuke Tools entries for the OpenFOAM Studio workspace and environment. */
@injectable()
export class OpenFOAMToolsContribution implements NukeToolsContribution {
    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    @inject(OpenFOAMStateManager)
    protected readonly stateManager: OpenFOAMStateManager;

    registerTools(registry: NukeToolsRegistry): void {
        registry.registerItem({
            id: 'openfoam.workspace.open',
            label: 'Open Dashboard',
            commandId: OpenFOAMCommands.OPEN_DASHBOARD.id,
            category: ['OpenFOAM Studio', 'Workspace'],
            order: 'a',
            iconClass: 'nuke-domain-icon-openfoam',
            description: 'Probe the foamForNuclear toolchain and build the guided 1D slab case.'
        });
        registry.registerItem({
            id: 'openfoam.project.new',
            label: 'New Project',
            commandId: OpenFOAMProjectCommands.NEW_PROJECT.id,
            category: ['OpenFOAM Studio', 'Project'],
            order: 'b',
            icon: 'add',
            description: 'Start a clean guided OpenFOAM Studio project.'
        });
        registry.registerItem({
            id: 'openfoam.project.open',
            label: 'Open Project...',
            commandId: OpenFOAMProjectCommands.OPEN_PROJECT.id,
            category: ['OpenFOAM Studio', 'Project'],
            order: 'c',
            icon: 'folder-opened',
            description: 'Open an existing .nuke-openfoam project.'
        });
        registry.registerItem({
            id: 'openfoam.environment.check',
            label: 'Check Environment',
            commandId: OpenFOAMCommands.CHECK_ENVIRONMENT.id,
            category: ['OpenFOAM Studio', 'Environment'],
            order: 'a',
            icon: 'refresh',
            description: 'Probe foamForNuclear, OpenFOAM, GeN-Foam, foamlib, and MPI in the selected Python environment.'
        });
        registry.registerItem({
            id: 'openfoam.project.save',
            label: 'Save Project',
            commandId: OpenFOAMProjectCommands.SAVE_PROJECT.id,
            category: ['OpenFOAM Studio', 'Project'],
            order: 'd',
            icon: 'save',
            description: 'Save the active OpenFOAM Studio project.'
        });
        registry.registerItem({
            id: 'openfoam.toolchain.manage',
            label: 'OpenFOAM Toolchains',
            commandId: OpenFOAMCommands.MANAGE_TOOLCHAINS.id,
            category: ['Environment'],
            sectionOrder: 'd',
            order: 'f',
            icon: 'tools',
            description: 'Register, validate, pin, or remove an existing OpenFOAM toolchain.'
        });
        const hasNukeAi = (): boolean => this.commands.getCommand(NUKE_AI_PROMPT_COMMAND) !== undefined;
        registry.registerItem({
            id: 'openfoam.ai.validate',
            label: 'Validate with NukeAI',
            commandId: OpenFOAMAiCommands.VALIDATE_CASE.id,
            category: ['OpenFOAM Studio', 'NukeAI'],
            order: 'a',
            icon: 'hubot',
            visible: hasNukeAi,
            enabled: () => this.stateManager.hasProject,
            disabledReason: 'Create or open an OpenFOAM project first.',
            onDidChangeEnabled: this.stateManager.onStateChange,
            description: 'Validate the active OpenFOAM case and group findings by severity.'
        });
        registry.registerItem({
            id: 'openfoam.ai.explainRun',
            label: 'Explain Run with NukeAI',
            commandId: OpenFOAMAiCommands.EXPLAIN_RUN.id,
            category: ['OpenFOAM Studio', 'NukeAI'],
            order: 'b',
            icon: 'hubot',
            visible: hasNukeAi,
            enabled: () => this.stateManager.hasProject,
            disabledReason: 'Create or open an OpenFOAM project first.',
            onDidChangeEnabled: this.stateManager.onStateChange,
            description: 'Explain the current or most recent OpenFOAM run from the bounded status and log tail.'
        });
        registry.registerItem({
            id: 'openfoam.ai.diagnoseRun',
            label: 'Diagnose Run with NukeAI',
            commandId: OpenFOAMAiCommands.DIAGNOSE_RUN.id,
            category: ['OpenFOAM Studio', 'NukeAI'],
            order: 'c',
            icon: 'hubot',
            visible: hasNukeAi,
            enabled: () => this.stateManager.hasProject,
            disabledReason: 'Create or open an OpenFOAM project first.',
            onDidChangeEnabled: this.stateManager.onStateChange,
            description: 'Check the environment, project, run state, and log tail without starting a solver.'
        });
    }
}

/** The OpenFOAM Studio frontend {@link ContainerModule}. */
export default new ContainerModule((bind) => {
    bind(OpenFOAMStudioBackendService)
        .toDynamicValue((ctx) => {
            const connectionProvider = ctx.container.get(WebSocketConnectionProvider);
            return connectionProvider.createProxy<OpenFOAMStudioBackendService>(OPENFOAM_STUDIO_BACKEND_PATH);
        })
        .inSingletonScope();

    bind(OpenFOAMFrontendService).toSelf().inSingletonScope();
    bind(OpenFOAMStateManager).toSelf().inSingletonScope();
    bind(OpenFOAMToolchainStatusService).toSelf().inSingletonScope();
    bind(OpenFOAMUiContextService).toSelf().inSingletonScope();

    bind(OpenFOAMToolchainService).toSelf().inSingletonScope();
    bind(OpenFOAMToolchainProvider).toSelf().inSingletonScope();
    bind(NukeToolchainContribution).toService(OpenFOAMToolchainProvider);

    bind(OpenFOAMCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenFOAMCapabilities);
    bind(OpenFOAMContextContribution).toSelf().inSingletonScope();
    bind(NukeCapabilityContextContribution).toService(OpenFOAMContextContribution);
    bind(OpenFOAMPromptActions).toSelf().inSingletonScope();
    bind(NukePromptActionContribution).toService(OpenFOAMPromptActions);
    bind(OpenFOAMAiAskService).toSelf().inSingletonScope();

    bind(OpenFOAMPreferenceContribution).toConstantValue(createOpenFOAMPreferenceContribution());
    bind(PreferenceContribution).toService(OpenFOAMPreferenceContribution);

    bind(OpenFOAMCommandsHandler).toSelf().inSingletonScope();
    bind(CommandContribution).toService(OpenFOAMCommandsHandler);

    bind(OpenFOAMAiCommandsHandler).toSelf().inSingletonScope();
    bind(CommandContribution).toService(OpenFOAMAiCommandsHandler);

    bind(OpenFOAMToolchainStatusBarContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(OpenFOAMToolchainStatusBarContribution);

    bind(OpenFOAMOpenHandler).toSelf().inSingletonScope();
    bind(OpenHandler).toService(OpenFOAMOpenHandler);

    bind(OpenFOAMToolsContribution).toSelf().inSingletonScope();
    bind(NukeToolsContribution).toService(OpenFOAMToolsContribution);

    bind(OpenFOAMDashboardWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue((ctx) => ({
            id: OPENFOAM_DASHBOARD_WIDGET_ID,
            createWidget: () => ctx.container.get(OpenFOAMDashboardWidget)
        }))
        .inSingletonScope();

    bind(OpenFOAMRunMonitorWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue((ctx) => ({
            id: OPENFOAM_RUN_MONITOR_WIDGET_ID,
            createWidget: () => ctx.container.get(OpenFOAMRunMonitorWidget)
        }))
        .inSingletonScope();
    bind(OpenFOAMRunMonitorCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(OpenFOAMRunMonitorCommandContribution);

    bind(OpenFOAMResultsOutlineWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue((ctx) => ({
            id: OPENFOAM_RESULTS_OUTLINE_WIDGET_ID,
            createWidget: () => ctx.container.get(OpenFOAMResultsOutlineWidget)
        }))
        .inSingletonScope();
    bind(OpenFOAMResultsOutlineCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(OpenFOAMResultsOutlineCommandContribution);

    bind(OpenFOAMCaseEditWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue((ctx) => ({
            id: OPENFOAM_CASE_EDIT_WIDGET_ID,
            createWidget: () => ctx.container.get(OpenFOAMCaseEditWidget)
        }))
        .inSingletonScope();
    bind(OpenFOAMCaseEditCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(OpenFOAMCaseEditCommandContribution);

    bind(OpenFOAMMeshInspectionWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue((ctx) => ({
            id: OPENFOAM_MESH_INSPECTION_WIDGET_ID,
            createWidget: () => ctx.container.get(OpenFOAMMeshInspectionWidget)
        }))
        .inSingletonScope();
    bind(OpenFOAMMeshInspectionCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(OpenFOAMMeshInspectionCommandContribution);

    bind(OpenFOAMDerivedViewWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue((ctx) => ({
            id: OpenFOAMDerivedViewWidget.ID,
            createWidget: () => ctx.container.get(OpenFOAMDerivedViewWidget)
        }))
        .inSingletonScope();

    bind(OpenFOAMNotebookRecipeContribution).toSelf().inSingletonScope();
    bind(NukeAnalysisRecipeContribution).toService(OpenFOAMNotebookRecipeContribution);
    bind(OpenFOAMNotebookCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(OpenFOAMNotebookCommandContribution);
});
