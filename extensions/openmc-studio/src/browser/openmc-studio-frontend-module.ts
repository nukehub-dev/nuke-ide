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
 * OpenMC Studio Frontend Module
 *
 * Entry point for the OpenMC Studio Theia extension on the frontend.
 * Registers services, commands, menus, widget factories, and preference
 * bindings within the Inversify container.
 *
 * @module openmc-studio/browser
 */

import { ContainerModule, interfaces } from '@theia/core/shared/inversify';
import {
    WebSocketConnectionProvider,
    FrontendApplicationContribution,
    OpenHandler,
    WidgetFactory,
    ApplicationShell
} from '@theia/core/lib/browser';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { bindContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { TabBarToolbarContribution } from '@theia/core/lib/browser/shell/tab-bar-toolbar';

// Protocol imports
import { OpenMCStudioBackendService, OpenMCStudioClient, OPENMC_STUDIO_BACKEND_PATH } from '../common/openmc-studio-protocol';
import { NukeToolsContribution } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NukeCapabilityContribution, NukeCapabilityContextContribution } from 'nuke-core/lib/common/nuke-capability-protocol';
import { NukePromptActionContribution } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { NukeAnalysisRecipeContribution } from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';

// Service imports
import { OpenMCStudioService } from './openmc-studio-service';
import { OpenMCStateManager } from './openmc-state-manager';
import { OpenMCXMLGenerationService } from './xml-generator/xml-generation-service';
import { OpenMCSimulationRunner } from './widgets/simulation-dashboard/simulation-runner';
import { OpenMCPythonExporter } from './script-generator/python-exporter';
import { OpenMCCapabilities, OpenMCContextContribution } from './capabilities/openmc-capabilities';
import { OpenMCNotebookCommandContribution, OpenMCNotebookRecipeContribution } from './notebook/openmc-notebook-recipes';
import { OpenMCChangeProposalService } from './capabilities/openmc-change-proposal-service';
import { OpenMCActiveWidgetProvider, OpenMCUiContextService } from './capabilities/openmc-ui-context-service';
import { OpenMCMaterialCapabilities } from './capabilities/openmc-material-capabilities';
import { OpenMCTallyCapabilities } from './capabilities/openmc-tally-capabilities';
import { OpenMCProjectCapabilities } from './capabilities/openmc-project-capabilities';
import { OpenMCScriptCapabilities } from './capabilities/openmc-script-capabilities';
import { OpenMCDagmcCapabilities } from './capabilities/openmc-dagmc-capabilities';
import { OpenMCGeometryCapabilities } from './capabilities/openmc-geometry-capabilities';
import { OpenMCSourceCapabilities } from './capabilities/openmc-source-capabilities';
import { OpenMCCatalogCapabilities } from './capabilities/openmc-catalog-capabilities';
import { OpenMCFindingCapabilities } from './capabilities/openmc-finding-capabilities';
import { OpenMCSetupPlanCapabilities } from './capabilities/openmc-setup-plan-capabilities';
import { OpenMCAiAskService } from './capabilities/openmc-ask-ai-service';
import { OpenMCAiReviewService } from './capabilities/openmc-ai-review-service';
import { OpenMCPromptActions } from './capabilities/openmc-prompt-actions';

// New modular services
import { OpenMCEnvironmentService, OpenMCHealthService, OpenMCInstallerService } from './services';

// Command imports
import { EnvironmentCommands, OpenFoamHandoffCommands, ProjectCommands, SimulationCommands, ViewCommands } from './commands';

// Modular contributions
import {
    OpenMCCommandContribution,
    OpenMCMenuContribution,
    OpenMCToolbarContribution,
    OpenMCOpenHandlerContribution,
    OpenMCToolsContribution
} from './contributions';

// Widget imports
import { SimulationDashboardWidget } from './widgets/simulation-dashboard/simulation-dashboard-widget';
import { DashboardTabContribution, DashboardTabRegistry } from './widgets/simulation-dashboard/tabs/tab-registry';
import { SettingsTabContribution } from './widgets/simulation-dashboard/tabs/settings-tab';
import { MaterialsTabContribution } from './widgets/simulation-dashboard/tabs/materials-tab';
import { TalliesTabContribution } from './widgets/simulation-dashboard/tabs/tallies-tab';
import { DepletionTabContribution } from './widgets/simulation-dashboard/tabs/depletion-tab';
import { VarianceReductionTabContribution } from './widgets/simulation-dashboard/tabs/variance-reduction-tab';
import { RandomRayTabContribution } from './widgets/simulation-dashboard/tabs/random-ray-tab';
import { SimulationTabContribution } from './widgets/simulation-dashboard/tabs/simulation-tab';
import { CSGBuilderWidget } from './widgets/csg-builder/csg-builder-widget';
import { DAGMCEditorWidget } from './widgets/dagmc-editor/dagmc-editor-widget';
import { TallyConfiguratorWidget } from './widgets/tally-configurator/tally-configurator-widget';
import { SimulationComparisonWidget } from './widgets/simulation-comparison/comparison-widget';
import { OptimizationWidget } from './widgets/optimization/optimization-widget';
import { VolumeCalcWidget } from './widgets/volume-calc/volume-calc-widget';
import { NativePlottingWidget } from './widgets/native-plotting/native-plotting-widget';
import { MgxsGeneratorWidget } from './widgets/mgxs-generator/mgxs-generator-widget';
import { ShutdownDoseWidget } from './widgets/shutdown-dose/shutdown-dose-widget';

// Preferences
import { bindOpenMCStudioPreferences } from './openmc-studio-preferences';

// Import CSS
import './icons/openmc-icon-classes.css';
import './widgets/shared/openmc-widget.css';
import './widgets/simulation-dashboard/simulation-dashboard.css';
import './widgets/new-project/new-project.css';
import './widgets/csg-builder/csg-builder.css';
import './widgets/dagmc-editor/dagmc-editor.css';
import './widgets/tally-configurator/tally-configurator.css';
import './widgets/simulation-comparison/comparison.css';
import './widgets/optimization/optimization.css';
import './widgets/volume-calc/volume-calc.css';
import './widgets/native-plotting/native-plotting.css';
import './widgets/mgxs-generator/mgxs-generator.css';
import './widgets/shutdown-dose/shutdown-dose.css';

/**
 * The OpenMC Studio frontend {@link ContainerModule}.
 *
 * Binds all services, contributions, and widget factories required by the
 * OpenMC Studio extension. This module is loaded automatically by Theia
 * when the extension is present.
 */
export default new ContainerModule((bind: interfaces.Bind) => {
    console.log('[OpenMC Studio] Initializing frontend module...');

    // ============================================================================
    // Preferences
    // ============================================================================
    bindOpenMCStudioPreferences(bind);

    // ============================================================================
    // Backend Service Proxy
    // ============================================================================
    bind(OpenMCStudioBackendService)
        .toDynamicValue((ctx) => {
            const connectionProvider = ctx.container.get(WebSocketConnectionProvider);

            const client: OpenMCStudioClient = {
                log: (message: string) => {
                    window.dispatchEvent(new CustomEvent('openmc-output', { detail: { type: 'stdout', data: message } }));
                },
                error: (message: string) => {
                    window.dispatchEvent(new CustomEvent('openmc-output', { detail: { type: 'stderr', data: message } }));
                },
                warn: (message: string) => {
                    window.dispatchEvent(new CustomEvent('openmc-output', { detail: { type: 'stderr', data: message } }));
                },
                onSimulationStatus: (event) => {
                    window.dispatchEvent(new CustomEvent('openmc-simulation-status', { detail: event }));
                },
                onProgress: () => {},
                onStateChange: () => {},
                onOptimizationProgress: (event) => {
                    window.dispatchEvent(new CustomEvent('openmc-optimization-progress', { detail: event }));
                },
                onOptimizationIterationComplete: (runId, result) => {
                    window.dispatchEvent(new CustomEvent('openmc-optimization-iteration', { detail: { runId, result } }));
                },
                onShutdownDoseProgress: (event) => {
                    window.dispatchEvent(new CustomEvent('openmc-shutdown-dose-progress', { detail: event }));
                }
            };

            return connectionProvider.createProxy<OpenMCStudioBackendService>(OPENMC_STUDIO_BACKEND_PATH, client);
        })
        .inSingletonScope();

    // ============================================================================
    // Core Services
    // ============================================================================
    bind(OpenMCStudioService).toSelf().inSingletonScope();
    bind(OpenMCStateManager).toSelf().inSingletonScope();
    bind(OpenMCXMLGenerationService).toSelf().inSingletonScope();
    bind(OpenMCSimulationRunner).toSelf().inSingletonScope();
    bind(OpenMCPythonExporter).toSelf().inSingletonScope();
    bind(OpenMCChangeProposalService).toSelf().inSingletonScope();
    bind(OpenMCUiContextService).toSelf().inSingletonScope();
    bind(OpenMCAiAskService).toSelf().inSingletonScope();
    bind(OpenMCAiReviewService).toSelf().inSingletonScope();
    bind(OpenMCActiveWidgetProvider)
        .toDynamicValue((context) => context.container.get(ApplicationShell) as unknown as OpenMCActiveWidgetProvider)
        .inSingletonScope();

    // ============================================================================
    // Environment & Health Services
    // ============================================================================
    bind(OpenMCEnvironmentService).toSelf().inSingletonScope();
    bind(OpenMCHealthService).toSelf().inSingletonScope();
    bind(OpenMCInstallerService).toSelf().inSingletonScope();

    // ============================================================================
    // Nuke Capability Contributions
    // ============================================================================
    // The capability contribution providers are bound once by nuke-core.
    bind(OpenMCCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCCapabilities);

    bind(OpenMCMaterialCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCMaterialCapabilities);

    bind(OpenMCTallyCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCTallyCapabilities);

    bind(OpenMCProjectCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCProjectCapabilities);

    bind(OpenMCScriptCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCScriptCapabilities);

    bind(OpenMCDagmcCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCDagmcCapabilities);

    bind(OpenMCGeometryCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCGeometryCapabilities);

    bind(OpenMCSourceCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCSourceCapabilities);

    bind(OpenMCCatalogCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCCatalogCapabilities);

    bind(OpenMCFindingCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCFindingCapabilities);

    bind(OpenMCSetupPlanCapabilities).toSelf().inSingletonScope();
    bind(NukeCapabilityContribution).toService(OpenMCSetupPlanCapabilities);

    bind(OpenMCContextContribution).toSelf().inSingletonScope();
    bind(NukeCapabilityContextContribution).toService(OpenMCContextContribution);

    bind(OpenMCPromptActions).toSelf().inSingletonScope();
    bind(NukePromptActionContribution).toService(OpenMCPromptActions);

    // ============================================================================
    // Command Modules
    // ============================================================================
    bind(EnvironmentCommands).toSelf().inSingletonScope();
    bind(ProjectCommands).toSelf().inSingletonScope();
    bind(SimulationCommands).toSelf().inSingletonScope();
    bind(OpenFoamHandoffCommands).toSelf().inSingletonScope();
    bind(ViewCommands).toSelf().inSingletonScope();

    // ============================================================================
    // Modular Contributions
    // ============================================================================
    bind(OpenMCCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(OpenMCCommandContribution);

    bind(OpenMCMenuContribution).toSelf().inSingletonScope();
    bind(MenuContribution).toService(OpenMCMenuContribution);

    bind(OpenMCToolsContribution).toSelf().inSingletonScope();
    bind(NukeToolsContribution).toService(OpenMCToolsContribution);

    bind(OpenMCToolbarContribution).toSelf().inSingletonScope();
    bind(TabBarToolbarContribution).toService(OpenMCToolbarContribution);

    // OpenHandler for .nuke-openmc files
    bind(OpenMCOpenHandlerContribution).toSelf().inSingletonScope();
    bind(OpenHandler).toService(OpenMCOpenHandlerContribution);
    bind(FrontendApplicationContribution).toService(OpenMCOpenHandlerContribution);

    // ============================================================================
    // Dashboard Tabs
    // ============================================================================
    bindContributionProvider(bind, DashboardTabContribution);
    bind(DashboardTabRegistry).toSelf().inSingletonScope();
    bind(DashboardTabContribution).to(SettingsTabContribution).inSingletonScope();
    bind(DashboardTabContribution).to(MaterialsTabContribution).inSingletonScope();
    bind(DashboardTabContribution).to(TalliesTabContribution).inSingletonScope();
    bind(DashboardTabContribution).to(DepletionTabContribution).inSingletonScope();
    bind(DashboardTabContribution).to(VarianceReductionTabContribution).inSingletonScope();
    bind(DashboardTabContribution).to(RandomRayTabContribution).inSingletonScope();
    bind(DashboardTabContribution).to(SimulationTabContribution).inSingletonScope();

    // ============================================================================
    // Widget Factories
    // ============================================================================
    bind(SimulationDashboardWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(({ container }) => ({
            id: SimulationDashboardWidget.ID,
            createWidget: () => container.get(SimulationDashboardWidget)
        }))
        .inSingletonScope();

    bind(CSGBuilderWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(({ container }) => ({
            id: CSGBuilderWidget.ID,
            createWidget: () => container.get(CSGBuilderWidget)
        }))
        .inSingletonScope();

    bind(DAGMCEditorWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(({ container }) => ({
            id: DAGMCEditorWidget.ID,
            createWidget: () => container.get(DAGMCEditorWidget)
        }))
        .inSingletonScope();

    bind(TallyConfiguratorWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(({ container }) => ({
            id: TallyConfiguratorWidget.ID,
            createWidget: () => container.get(TallyConfiguratorWidget)
        }))
        .inSingletonScope();

    bind(SimulationComparisonWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(({ container }) => ({
            id: SimulationComparisonWidget.ID,
            createWidget: () => container.get(SimulationComparisonWidget)
        }))
        .inSingletonScope();

    bind(OptimizationWidget).toSelf().inTransientScope();
    bind(WidgetFactory).toDynamicValue(({ container }) => ({
        id: OptimizationWidget.ID,
        createWidget: () => container.get(OptimizationWidget)
    }));

    bind(VolumeCalcWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(({ container }) => ({
            id: VolumeCalcWidget.ID,
            createWidget: () => container.get(VolumeCalcWidget)
        }))
        .inSingletonScope();

    bind(NativePlottingWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(({ container }) => ({
            id: NativePlottingWidget.ID,
            createWidget: () => container.get(NativePlottingWidget)
        }))
        .inSingletonScope();

    bind(MgxsGeneratorWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(({ container }) => ({
            id: MgxsGeneratorWidget.ID,
            createWidget: () => container.get(MgxsGeneratorWidget)
        }))
        .inSingletonScope();

    bind(ShutdownDoseWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(({ container }) => ({
            id: ShutdownDoseWidget.ID,
            createWidget: () => container.get(ShutdownDoseWidget)
        }))
        .inSingletonScope();

    bind(OpenMCNotebookRecipeContribution).toSelf().inSingletonScope();
    bind(NukeAnalysisRecipeContribution).toService(OpenMCNotebookRecipeContribution);
    bind(OpenMCNotebookCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(OpenMCNotebookCommandContribution);

    console.log('[OpenMC Studio] Frontend module initialized');
});

// Re-exports for consumers of the frontend module.
/** @see {@link OpenMCStudioService} */
export { OpenMCStudioService } from './openmc-studio-service';
/** @see {@link OpenMCStateManager} */
export { OpenMCStateManager } from './openmc-state-manager';
/** @see {@link OpenMCEnvironmentService} */
export { OpenMCEnvironmentService, OpenMCEnvironmentStatus } from './services';
/** @see {@link OpenMCHealthService} */
export { OpenMCHealthService, HealthCheckResult, HealthCheckIssue, HealthCheckItem } from './services';
/** @see {@link OpenMCInstallerService} */
export { OpenMCInstallerService, InstallOption, InstallResult } from './services';
