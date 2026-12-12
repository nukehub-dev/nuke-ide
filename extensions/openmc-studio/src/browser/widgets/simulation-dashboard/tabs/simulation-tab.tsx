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

import * as React from '@theia/core/shared/react';
import { injectable, inject } from '@theia/core/shared/inversify';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { OpenFileDialogProps } from '@theia/filesystem/lib/browser';
import { NukeContextActionRegistry } from 'nuke-core/lib/common/nuke-context-action-protocol';
import { Tooltip, NukeAskAiMenu, NukeSelect } from 'nuke-essentials/lib/theme/browser/components';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import { OpenMCState, OpenMCEigenvalueSettings, OpenMCFixedSourceSettings } from '../../../../common/openmc-state-schema';
import type { ValidationIssue } from '../../../../common/openmc-studio-protocol';
import { computeSetupChecklist, computeReadiness, ChecklistStatus } from '../../../../common/run-readiness';
import { resolveDepletionSolver } from '../../../../common/depletion-solvers';
import {
    getDepletionSubsteps,
    summarizeContinuation,
    summarizeExternalSourceRatesText,
    summarizeReactivityControl
} from '../../../../common/depletion-config';
import { deriveTrackCaptureSettings, isParticleRestartFile, parseParticleRestartFileName } from '../../../../common/particle-restart';
import type { SimulationDashboardWidget } from '../simulation-dashboard-widget';
import { buildOpenMcNukeAiGroups } from '../nuke-ai-actions';
import { OpenMCAiAskService } from '../../../capabilities/openmc-ask-ai-service';
import { OpenMCAiReviewService } from '../../../capabilities/openmc-ai-review-service';
import {
    OPENMC_EXPLAIN_FINDING_PROMPT_ACTION,
    OPENMC_EXPLAIN_RUN_PROMPT_ACTION,
    OPENMC_FIX_FINDING_PROMPT_ACTION
} from '../../../capabilities/openmc-prompt-actions';
import {
    OpenMcToOpenFoamPayload,
    OPENMC_SEND_TO_OPENFOAM_COMMAND_ID,
    resolveOpenMcToOpenFoamAction
} from '../../../contributions/openfoam-handoff';
import { OpenMcAiReviewPanel } from './openmc-ai-review-panel';
import { DashboardTabContribution } from './tab-registry';

/**
 * Simulation tab of the simulation dashboard: setup checklist, run controls and console output.
 */
@injectable()
export class SimulationTabContribution implements DashboardTabContribution {
    readonly id = 'simulation';
    readonly label = 'Simulation';
    readonly icon = 'openmc-run';
    readonly order = 6;

    @inject(NukeContextActionRegistry)
    protected readonly contextActions!: NukeContextActionRegistry;

    @inject(CommandRegistry)
    protected readonly commands!: CommandRegistry;

    @inject(MessageService)
    protected readonly messageService!: MessageService;

    @inject(OpenMCAiAskService)
    protected readonly aiAskService!: OpenMCAiAskService;

    @inject(OpenMCAiReviewService)
    protected readonly aiReviewService!: OpenMCAiReviewService;

    /** Setup checklist collapse override (undefined = auto: collapsed when ready). */
    private checklistCollapsed?: boolean;
    /** Whether an environment switch/install is in flight. */
    private environmentBusy = false;

    /** Pick a Nuke Core environment and refresh the card after the switch. */
    private async changeEnvironment(host: SimulationDashboardWidget): Promise<void> {
        if (this.environmentBusy) {
            return;
        }
        this.environmentBusy = true;
        host.update();
        try {
            await host.changeEnvironment();
        } finally {
            this.environmentBusy = false;
            host.update();
        }
    }

    /** Install missing OpenMC packages in the selected environment. */
    private async installPackages(host: SimulationDashboardWidget): Promise<void> {
        if (this.environmentBusy) {
            return;
        }
        this.environmentBusy = true;
        host.update();
        try {
            await host.installPackages();
        } finally {
            this.environmentBusy = false;
            host.update();
        }
    }

    /** Nuke Core environment status, interpreter, and package actions. */
    private renderEnvironmentCard(host: SimulationDashboardWidget): React.ReactNode {
        const status = host.environmentService.getStatus();
        return (
            <div className="openmc-environment-panel">
                <div className="openmc-environment-heading">
                    <i className="codicon codicon-server-environment" aria-hidden="true" />
                    <span>Environment</span>
                </div>
                <div className="openmc-environment-card">
                    <div className="openmc-environment-main">
                        {status.checking === true ? (
                            <span className="status-running">
                                <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                                Checking environment…
                            </span>
                        ) : (
                            <span className={`readiness-pill ${status.ready ? 'ready' : 'not-ready'}`}>
                                <i className={`codicon codicon-${status.ready ? 'pass-filled' : 'warning'}`} aria-hidden="true" />
                                {status.ready
                                    ? 'OpenMC environment ready'
                                    : status.environment
                                      ? 'Environment needs packages'
                                      : 'No Python environment selected'}
                            </span>
                        )}
                        <p className="openmc-environment-detail">
                            {status.environment !== undefined ? (
                                <>
                                    <strong>{status.environment.name}</strong> · {status.environment.type}
                                    {status.environment.version !== undefined && ` ${status.environment.version}`}
                                    {status.openmcVersion !== undefined && ` · OpenMC ${status.openmcVersion}`}
                                    <br />
                                    <code>{status.pythonCommand}</code>
                                </>
                            ) : (
                                'Select the Nuke Core Python environment used to run OpenMC.'
                            )}
                        </p>
                        {status.missingPackages !== undefined && status.missingPackages.length > 0 && (
                            <p className="openmc-environment-warning">
                                Missing packages: {status.missingPackages.join(', ')}. Install them or choose another environment.
                            </p>
                        )}
                        {status.error !== undefined && !status.ready && <p className="openmc-environment-warning">{status.error}</p>}
                    </div>
                    <div className="openmc-environment-actions">
                        <Tooltip content="Pick the Nuke Core Python environment used by OpenMC." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() => void this.changeEnvironment(host)}
                                disabled={this.environmentBusy}
                            >
                                <i className="codicon codicon-settings-gear" aria-hidden="true" />
                                Change environment
                            </button>
                        </Tooltip>
                        <Tooltip content="Install missing OpenMC packages in the selected environment." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary"
                                onClick={() => void this.installPackages(host)}
                                disabled={
                                    this.environmentBusy ||
                                    status.checking === true ||
                                    status.environment === undefined ||
                                    (status.missingPackages?.length ?? 0) === 0
                                }
                            >
                                <i className="codicon codicon-cloud-download" aria-hidden="true" />
                                Install packages
                            </button>
                        </Tooltip>
                    </div>
                </div>
            </div>
        );
    }

    /**
     * Render the Simulation tab with setup checklist, controls, and console output.
     * @param host - Simulation dashboard widget host.
     * @param state - Current OpenMC simulation state.
     * @returns Simulation tab React node.
     */
    render(host: SimulationDashboardWidget, state: OpenMCState): React.ReactNode {
        const checklist = computeSetupChecklist(state);
        const readiness = computeReadiness(state);
        const environmentStatus = host.environmentService.getStatus();
        const environmentReady = environmentStatus.ready && environmentStatus.checking !== true;
        const configuredCount = checklist.filter((item) => item.status === 'done' || item.status === 'partial').length;
        // Default: expanded when something required is missing, collapsed when ready
        const checklistCollapsed = this.checklistCollapsed ?? readiness.ready;

        const statusIcon = (status: ChecklistStatus): string =>
            status === 'done' ? 'check' : status === 'partial' ? 'warning' : status === 'missing' ? 'circle-outline' : 'circle-outline';

        return (
            <div className="simulation-tab">
                {this.renderEnvironmentCard(host)}

                {/* Setup Checklist (collapsible) */}
                <div className="quick-actions-panel">
                    <div
                        className="category-header"
                        onClick={() => {
                            this.checklistCollapsed = !checklistCollapsed;
                            host.update();
                        }}
                    >
                        <i className={`codicon codicon-chevron-${checklistCollapsed ? 'right' : 'down'}`}></i>
                        <span>Setup Checklist</span>
                        <span className="count-badge">
                            {configuredCount} / {checklist.length} configured
                        </span>
                    </div>
                    {!checklistCollapsed && (
                        <div className="checklist-chips">
                            {checklist.map((item) => (
                                <span key={item.id} className={`checklist-chip ${item.status}`}>
                                    <i className={`codicon codicon-${statusIcon(item.status)}`}></i>
                                    {item.label}
                                    <em>{item.detail}</em>
                                    {item.id === 'geometry' &&
                                        (state.geometry.cells.length === 0 && !state.settings.dagmcFile ? (
                                            <Tooltip content="Create geometry using CSG Builder">
                                                <button className="theia-button primary small" onClick={() => host.openCSGBuilder()}>
                                                    <i className="codicon codicon-graph"></i> Open CSG Builder
                                                </button>
                                            </Tooltip>
                                        ) : (
                                            <Tooltip content="Edit geometry in CSG Builder">
                                                <button className="theia-button secondary small" onClick={() => host.openCSGBuilder()}>
                                                    <i className="codicon codicon-edit"></i> Edit
                                                </button>
                                            </Tooltip>
                                        ))}
                                </span>
                            ))}
                        </div>
                    )}

                    {/* Slim readiness indicator */}
                    {host.isRunning ? (
                        <div className="status-running">
                            <i className="codicon codicon-sync codicon-spin"></i>
                            <span>Simulation running...</span>
                        </div>
                    ) : readiness.ready ? (
                        <span className="readiness-pill ready">
                            <i className="codicon codicon-check"></i> Ready to run
                        </span>
                    ) : (
                        <span className="readiness-pill not-ready">
                            <i className="codicon codicon-warning"></i> Not ready — missing: {readiness.missing.join(', ')}
                        </span>
                    )}
                </div>

                {host.simulationProgress && (
                    <div className="progress-section">
                        <div className="progress-bar-container">
                            <div
                                className="progress-bar"
                                style={{
                                    width: `${(host.simulationProgress.batch / host.simulationProgress.totalBatches) * 100}%`
                                }}
                            ></div>
                        </div>
                        <div className="progress-info">
                            <span>
                                Batch {host.simulationProgress.batch} / {host.simulationProgress.totalBatches}
                            </span>
                            {host.simulationProgress.kEff !== undefined && (
                                <span>
                                    k-eff: {host.simulationProgress.kEff.toFixed(5)} ± {host.simulationProgress.kEffStd?.toFixed(5)}
                                </span>
                            )}
                            <span>Elapsed: {this.formatTime(host.simulationProgress.elapsedTime)}</span>
                        </div>
                    </div>
                )}

                {isParticleRestartFile(state.settings.restartFile) && this.renderParticleRestartSection(host, state)}

                {host.producedTracksUri && (
                    <div className="restart-option">
                        <Tooltip content="Open the track file written by the last run in the tracks viewer">
                            <button className="theia-button secondary" onClick={() => host.openFile(host.producedTracksUri!)}>
                                <i className="codicon codicon-git-branch"></i>
                                Open Tracks
                            </button>
                        </Tooltip>
                    </div>
                )}

                {host.producedWeightWindowsUri && (
                    <div className="restart-option">
                        <Tooltip content="Open the weight windows file written by the last run in the weight windows viewer">
                            <button className="theia-button secondary" onClick={() => host.openFile(host.producedWeightWindowsUri!)}>
                                <i className="codicon codicon-graph"></i>
                                Open Weight Windows
                            </button>
                        </Tooltip>
                    </div>
                )}

                {this.renderKineticsSection(host, state)}

                <div className="simulation-actions">
                    <Tooltip
                        content={
                            !environmentReady
                                ? 'Select a Python environment with OpenMC installed before running.'
                                : host.isRunning
                                  ? 'Simulation is running'
                                  : 'Start the simulation'
                        }
                    >
                        <button
                            className="theia-button primary large"
                            onClick={() => host.runSimulation()}
                            disabled={host.isRunning || !environmentReady}
                        >
                            <i className="codicon codicon-play"></i>
                            {host.isRunning ? 'Running...' : 'Run Simulation'}
                        </button>
                    </Tooltip>
                    <Tooltip content="Stop the simulation">
                        <button className="theia-button secondary large" onClick={() => host.stopSimulation()} disabled={!host.isRunning}>
                            <i className="codicon codicon-stop"></i>
                            Stop
                        </button>
                    </Tooltip>
                    <Tooltip content="Validate model before running">
                        <button className="theia-button secondary large" onClick={() => host.validateModel()} disabled={host.isRunning}>
                            <i className="codicon codicon-check-all"></i>
                            Validate
                        </button>
                    </Tooltip>
                    <div className="toolbar-separator"></div>
                    <Tooltip content="Run parameter sweeps and batch optimization studies">
                        <button className="theia-button secondary large" onClick={() => host.openOptimizationStudy()}>
                            <i className="codicon codicon-symbol-variable"></i>
                            Optimization
                        </button>
                    </Tooltip>
                    <Tooltip content="Restart the simulation from a previous statepoint file (openmc -r)">
                        <button
                            className="theia-button secondary large"
                            onClick={() => this.browseRestartFile(host)}
                            disabled={host.isRunning}
                        >
                            <i className="codicon codicon-history"></i>
                            Restart…
                        </button>
                    </Tooltip>
                </div>

                {this.renderNukeAiActions()}

                {this.renderExplainRunAction()}

                {this.renderOpenFoamHandoff(host)}

                {state.settings.restartFile && (
                    <span className="restart-file restart-chip">
                        <i className="codicon codicon-history"></i>
                        {state.settings.restartFile.split('/').pop()}
                        <Tooltip content="Clear restart file">
                            <button
                                className="theia-button secondary small"
                                onClick={() => host.stateManager.updateSettings({ restartFile: undefined })}
                                disabled={host.isRunning}
                                aria-label="Clear restart file"
                            >
                                <i className="codicon codicon-close" aria-hidden="true"></i>
                            </button>
                        </Tooltip>
                    </span>
                )}

                {host.validationIssues.length > 0 && (
                    <div className="validation-results">
                        <h4>Validation Results</h4>
                        {host.validationIssues.map((issue, index) => {
                            const explainAction = this.aiAskService.findAction(OPENMC_EXPLAIN_FINDING_PROMPT_ACTION);
                            const fixAction = this.aiAskService.findAction(OPENMC_FIX_FINDING_PROMPT_ACTION);
                            const findingName = issue.code ?? issue.message;
                            return (
                                <div key={index} className={`validation-issue ${issue.severity}`}>
                                    <i
                                        className={`codicon codicon-${issue.severity === 'error' ? 'error' : issue.severity === 'warning' ? 'warning' : 'info'}`}
                                    ></i>
                                    <span className="issue-category">[{issue.category}]</span>
                                    <span className="issue-message">{issue.message}</span>
                                    <div className="validation-issue-actions">
                                        {explainAction !== undefined && (
                                            <Tooltip content="Explain this finding with NukeAI. The request is read-only." position="left">
                                                <button
                                                    type="button"
                                                    className="theia-button secondary small validation-issue-explain"
                                                    aria-label={`Explain finding: ${findingName}`}
                                                    onClick={() => void this.runFindingAction(issue, 'explain')}
                                                >
                                                    Explain
                                                </button>
                                            </Tooltip>
                                        )}
                                        {fixAction !== undefined && (
                                            <Tooltip
                                                content="Open NukeAI to preview a scoped fix. Nothing is applied until you confirm in the review panel."
                                                position="left"
                                            >
                                                <button
                                                    type="button"
                                                    className="theia-button secondary small validation-issue-ai"
                                                    aria-label={`Fix with AI: ${findingName}`}
                                                    onClick={() => void this.runFindingAction(issue, 'fix')}
                                                >
                                                    <i className="codicon codicon-hubot" aria-hidden="true" />
                                                    Fix with AI
                                                </button>
                                            </Tooltip>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}

                <OpenMcAiReviewPanel service={this.aiReviewService} />

                <div className="simulation-info">
                    <div className="info-header">
                        <h4>Run Summary</h4>
                    </div>
                    <div className="info-grid">
                        <div className="info-item">
                            <label>Mode:</label>
                            <span>{state.settings.run.mode}</span>
                        </div>
                        {state.settings.run.mode !== 'volume' && (
                            <>
                                <div className="info-item">
                                    <label>Particles:</label>
                                    <span>
                                        {(
                                            state.settings.run as OpenMCEigenvalueSettings | OpenMCFixedSourceSettings
                                        ).particles.toLocaleString()}
                                    </span>
                                </div>
                                <div className="info-item">
                                    <label>Batches:</label>
                                    <span>{(state.settings.run as OpenMCEigenvalueSettings | OpenMCFixedSourceSettings).batches}</span>
                                </div>
                            </>
                        )}
                        {state.settings.run.mode === 'eigenvalue' && (
                            <div className="info-item">
                                <label>Inactive:</label>
                                <span>{(state.settings.run as OpenMCEigenvalueSettings).inactive}</span>
                            </div>
                        )}
                        <div className="info-item">
                            <label>OpenMP threads:</label>
                            <span>{state.settings.threads ?? 'Auto'}</span>
                        </div>
                        <div className="info-item">
                            <label>MPI:</label>
                            <span>
                                {state.settings.mpi?.enabled
                                    ? `${state.settings.mpi.processes ?? '?'} rank(s)${state.settings.mpi.hosts?.length ? ` on ${state.settings.mpi.hosts.join(', ')}` : ''}`
                                    : 'Disabled'}
                            </span>
                        </div>
                        <div className="info-item">
                            <label>Materials:</label>
                            <span>{state.materials.length}</span>
                        </div>
                        <div className="info-item">
                            <label>Cells:</label>
                            <span>{state.geometry.cells.length}</span>
                        </div>
                        <div className="info-item">
                            <label>Tallies:</label>
                            <span>{state.tallies?.length || 0}</span>
                        </div>
                        <div className="info-item">
                            <label>Meshes:</label>
                            <span>{state.meshes?.length || 0}</span>
                        </div>
                    </div>
                </div>

                {/* Depletion Summary */}
                {state.depletion?.enabled && (
                    <div className="simulation-info">
                        <div className="info-header">
                            <h4>Depletion Summary</h4>
                        </div>
                        <div className="info-grid">
                            <div className="info-item">
                                <label>Steps:</label>
                                <span>{state.depletion.timeSteps.length}</span>
                            </div>
                            <div className="info-item">
                                <label>Power:</label>
                                <span>
                                    {state.depletion.power || state.depletion.powerDensity || 0}{' '}
                                    {state.depletion.powerDensity ? 'W/g' : 'Watts'}
                                </span>
                            </div>
                            <div className="info-item">
                                <label>Chain File:</label>
                                <Tooltip content={state.depletion.chainFile || 'Not set'} position="top">
                                    <span className="file-path-summary">{state.depletion.chainFile?.split('/').pop() || 'Not set'}</span>
                                </Tooltip>
                            </div>
                            <div className="info-item">
                                <label>Solver:</label>
                                <span style={{ textTransform: 'uppercase' }}>{resolveDepletionSolver(state.depletion.solver)}</span>
                            </div>
                            <div className="info-item">
                                <label>Operator:</label>
                                <span>{state.depletion.operator === 'independent' ? 'Independent' : 'Coupled'}</span>
                            </div>
                            <div className="info-item">
                                <label>Substeps:</label>
                                <span>{getDepletionSubsteps(state.depletion)}</span>
                            </div>
                            {(state.depletion.decayOnlySteps?.length ?? 0) > 0 && (
                                <div className="info-item">
                                    <label>Decay-Only Steps:</label>
                                    <span>{state.depletion.decayOnlySteps!.length}</span>
                                </div>
                            )}
                            {summarizeReactivityControl(state.depletion.reactivityControl) && (
                                <div className="info-item">
                                    <label>Reactivity Control:</label>
                                    <span>{summarizeReactivityControl(state.depletion.reactivityControl)}</span>
                                </div>
                            )}
                            {summarizeExternalSourceRatesText(state.depletion.externalSourceRates) && (
                                <div className="info-item">
                                    <label>External Feed/Removal:</label>
                                    <span>{summarizeExternalSourceRatesText(state.depletion.externalSourceRates)}</span>
                                </div>
                            )}
                            {summarizeContinuation(state.depletion) && (
                                <div className="info-item">
                                    <label>Continuation:</label>
                                    <span>{summarizeContinuation(state.depletion)}</span>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* Variance Reduction Summary */}
                {state.varianceReduction &&
                    (state.varianceReduction.survivalBiasing ||
                        (state.varianceReduction.weightWindows?.length ?? 0) > 0 ||
                        state.varianceReduction.weightWindowsFile ||
                        state.varianceReduction.ufs?.enabled ||
                        state.varianceReduction.weightWindowGenerator) && (
                        <div className="simulation-info">
                            <div className="info-header">
                                <h4>
                                    <i className="codicon codicon-dashboard"></i> Variance Reduction
                                </h4>
                            </div>
                            <div className="info-grid">
                                {state.varianceReduction.survivalBiasing && (
                                    <div className="info-item">
                                        <label>Survival Biasing:</label>
                                        <span>Enabled</span>
                                    </div>
                                )}
                                {(state.varianceReduction.weightWindows?.length ?? 0) > 0 && (
                                    <div className="info-item">
                                        <label>Weight Windows:</label>
                                        <span>
                                            {state.varianceReduction.weightWindows!.length} set
                                            {state.varianceReduction.weightWindows!.length === 1 ? '' : 's'} · mesh{' '}
                                            {state.varianceReduction.weightWindows![0].meshId}
                                        </span>
                                    </div>
                                )}
                                {state.varianceReduction.weightWindowsFile && (
                                    <div className="info-item">
                                        <label>Weight-window File:</label>
                                        <span>{state.varianceReduction.weightWindowsFile}</span>
                                    </div>
                                )}
                                {state.varianceReduction.ufs?.enabled && (
                                    <div className="info-item">
                                        <label>Uniform Fission Site:</label>
                                        <span>
                                            {state.varianceReduction.ufs.meshId ? `mesh ${state.varianceReduction.ufs.meshId}` : 'No mesh'}
                                        </span>
                                    </div>
                                )}
                                {state.varianceReduction.weightWindowGenerator && (
                                    <div className="info-item">
                                        <label>WW Generator:</label>
                                        <span>
                                            {state.varianceReduction.weightWindowGenerator.method ?? 'magic'} ·{' '}
                                            {state.varianceReduction.weightWindowGenerator.maxRealizations ??
                                                state.varianceReduction.weightWindowGenerator.iterations ??
                                                '1'}{' '}
                                            realizations
                                        </span>
                                    </div>
                                )}
                                {state.varianceReduction.cutoff?.weight !== undefined && (
                                    <div className="info-item">
                                        <label>Weight Cutoff:</label>
                                        <span>{state.varianceReduction.cutoff.weight}</span>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                {/* Geometry Summary - CSG */}
                {state.geometry.cells.length > 0 && !state.settings.dagmcFile && (
                    <div className="simulation-info">
                        <div className="info-header">
                            <h4>CSG Geometry Summary</h4>
                            <Tooltip content="Open CSG Builder to edit geometry">
                                <button className="theia-button secondary small" onClick={() => host.openCSGBuilder()}>
                                    <i className="codicon codicon-edit"></i> Edit in CSG Builder
                                </button>
                            </Tooltip>
                        </div>
                        <div className="info-grid">
                            <div className="info-item">
                                <label>Surfaces:</label>
                                <span>{state.geometry.surfaces.length}</span>
                            </div>
                            <div className="info-item">
                                <label>Cells:</label>
                                <span>{state.geometry.cells.length}</span>
                            </div>
                            <div className="info-item">
                                <label>Universes:</label>
                                <span>{state.geometry.universes.length}</span>
                            </div>
                            <div className="info-item">
                                <label>Root Universe:</label>
                                <span>{state.geometry.rootUniverseId}</span>
                            </div>
                        </div>
                        {state.geometry.surfaces.length > 0 && (
                            <div className="info-footer">
                                <i className="codicon codicon-info"></i>
                                <span>Surface types: {Array.from(new Set(state.geometry.surfaces.map((s) => s.type))).join(', ')}</span>
                            </div>
                        )}
                    </div>
                )}

                {/* Geometry Summary - DAGMC */}
                {state.settings.dagmcFile && (
                    <div className="simulation-info dagmc-geometry">
                        <div className="info-header">
                            <h4>
                                <i className="codicon codicon-file-code"></i> DAGMC Geometry
                            </h4>
                            <Tooltip content="Open CSG Builder to view DAGMC details">
                                <button className="theia-button secondary small" onClick={() => host.openCSGBuilder()}>
                                    <i className="codicon codicon-eye"></i> View Details
                                </button>
                            </Tooltip>
                        </div>
                        <div className="info-grid">
                            <div className="info-item">
                                <label>File:</label>
                                <Tooltip content={state.settings.dagmcFile} position="bottom">
                                    <span className="dagmc-filename">{state.settings.dagmcFile.split('/').pop()}</span>
                                </Tooltip>
                            </div>
                            <div className="info-item">
                                <label>Type:</label>
                                <span>Faceted Mesh (DAGMC)</span>
                            </div>
                        </div>
                        <div className="info-item dagmc-copy-row">
                            <label>
                                <input
                                    type="checkbox"
                                    checked={state.settings.copyDagmcToRunDirectory ?? false}
                                    onChange={(e) => host.stateManager.updateSettings({ copyDagmcToRunDirectory: e.target.checked })}
                                />
                                Copy DAGMC file into run directory
                            </label>
                        </div>
                        {!state.settings.copyDagmcToRunDirectory && (
                            <div className="info-footer dagmc-note">
                                <i className="codicon codicon-info"></i>
                                <span>Uses relative path to the original file; run directory is not self-contained.</span>
                            </div>
                        )}
                        {state.settings.copyDagmcToRunDirectory && (
                            <div className="info-footer dagmc-note">
                                <i className="codicon codicon-info"></i>
                                <span>DAGMC geometry is used directly. No CSG surfaces/cells needed.</span>
                            </div>
                        )}
                    </div>
                )}

                {/* Console Output - File-based logs with filter */}
                <div ref={host.consolePanelRef} className={`console-panel ${host.consoleMaximized ? 'maximized' : ''}`}>
                    <div className="console-header">
                        <h4>
                            <i className="codicon codicon-terminal"></i> Simulation Output
                        </h4>
                        <div className="console-actions">
                            <input
                                type="text"
                                className="console-filter"
                                placeholder="Filter logs..."
                                value={host.logFilter}
                                onChange={(e) => host.filterLogContent(e.target.value)}
                            />
                            <Tooltip content={host.consoleMaximized ? 'Restore' : 'Maximize'}>
                                <button className="theia-button secondary small" onClick={() => this.toggleConsoleMaximize(host)}>
                                    <i className={`codicon codicon-${host.consoleMaximized ? 'collapse-all' : 'expand-all'}`}></i>
                                </button>
                            </Tooltip>
                            <Tooltip content="Clear console">
                                <button className="theia-button secondary small" onClick={() => this.clearConsole(host)}>
                                    <i className="codicon codicon-clear-all"></i>
                                </button>
                            </Tooltip>
                        </div>
                    </div>
                    <div className="console-content" ref={host.consoleContentRef}>
                        {host.loadedLogContent || host.consoleOutput.length > 0 ? (
                            <pre className="console-log">
                                {host.filteredLogContent || host.loadedLogContent || host.consoleOutput.map((l) => l.message).join('\n')}
                            </pre>
                        ) : (
                            <div className="console-empty">No output yet. Run a simulation to see logs here.</div>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    /**
     * Start a finding-specific NukeAI chat through the neutral prompt command.
     * The button only renders when the resolver found the action, so this path
     * never invents an AI control in a build without NukeAI.
     */
    private async runFindingAction(issue: ValidationIssue, mode: 'fix' | 'explain'): Promise<void> {
        const result = mode === 'fix' ? await this.aiAskService.askFindingFix(issue) : await this.aiAskService.askFindingExplain(issue);
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not open the finding action.', { timeout: 6000 });
        }
    }

    /**
     * Ask AI entry point for the latest completed run. The menu only renders
     * when the resolver found the read-only explain-run action, so it hides
     * in a build without NukeAI; the capability itself reports cleanly when
     * no completed-run statepoint exists yet.
     * @returns The explain-run Ask AI menu, or null when unavailable.
     */
    private renderExplainRunAction(): React.ReactNode {
        const action = this.aiAskService.findAction(OPENMC_EXPLAIN_RUN_PROMPT_ACTION);
        if (action === undefined) {
            return null;
        }
        return (
            <div className="nuke-ai-actions" role="group" aria-label="NukeAI run explanation">
                <NukeAskAiMenu
                    actions={[action]}
                    label="Ask AI about this run"
                    showLabel={false}
                    onExecute={(selected) => void this.executeExplainRunAction(selected)}
                />
            </div>
        );
    }

    /** Open NukeAI with the explain-run prompt through the neutral prompt command. */
    private async executeExplainRunAction(action: NukeAskAiActionLike): Promise<void> {
        const result = await this.aiAskService.executeAskAiAction(action.id);
        if (!result.ok) {
            await this.messageService.warn(result.message ?? 'NukeAI could not open the run explanation.', { timeout: 6000 });
        }
    }

    /**
     * NukeAI toolbar group for the validation and run surfaces. Actions come
     * from the neutral nuke-core registry; a missing command (NukeAI excluded
     * from the build) removes the action, and an empty group renders nothing.
     * @returns The NukeAI action toolbar, or null when no action is available.
     */
    private renderNukeAiActions(): React.ReactNode {
        const groups = buildOpenMcNukeAiGroups(this.contextActions, this.commands);
        if (groups.length === 0) {
            return null;
        }
        return (
            <div className="nuke-ai-actions" role="group" aria-label="NukeAI actions">
                {groups.map((group) => (
                    <div className="nuke-ai-action-group" key={group.id}>
                        <span className="nuke-ai-action-group-label">
                            <i className="codicon codicon-hubot" aria-hidden="true"></i>
                            {group.label}
                        </span>
                        {group.actions.map((action) => (
                            <Tooltip key={action.id} content={action.description ?? action.label} position="top">
                                <button
                                    className="theia-button secondary small"
                                    onClick={() => void this.commands.executeCommand(action.commandId)}
                                >
                                    {action.label}
                                </button>
                            </Tooltip>
                        ))}
                    </div>
                ))}
            </div>
        );
    }

    /**
     * Statepoint handoff card for the completed run. The action only appears
     * when OpenFOAM Studio registered its receiving command; without a run
     * statepoint it stays visible but disabled with an inline reason.
     * @param host - Simulation dashboard widget host.
     * @returns Handoff card, or null when OpenFOAM Studio is absent.
     */
    private renderOpenFoamHandoff(host: SimulationDashboardWidget): React.ReactNode {
        const action = resolveOpenMcToOpenFoamAction(
            (commandId) => this.commands.getCommand(commandId) !== undefined,
            host.getOpenFoamHandoffContext()
        );
        if (!action.visible) {
            return null;
        }
        const statepointPath = action.payload?.statepointPath;
        const modelDirectory = action.payload?.modelDirectory;
        const statepointName = statepointPath?.split(/[\\/]/).pop();
        const modelDirectoryName = modelDirectory
            ?.split(/[\\/]/)
            .filter((part) => part.length > 0)
            .pop();
        const tooltip = action.enabled
            ? 'Open the OpenFOAM Studio handoff dialog with this run. OpenFOAM Studio previews the mapping before anything is written.'
            : (action.reason ?? '');
        return (
            <div className="simulation-info openfoam-handoff-panel">
                <div className="info-header">
                    <h4>
                        <i className="codicon codicon-cloud-upload" aria-hidden="true"></i> OpenFOAM Studio Handoff
                    </h4>
                </div>
                <div className="info-grid">
                    <div className="info-item">
                        <label>Statepoint:</label>
                        {statepointPath !== undefined ? (
                            <Tooltip content={statepointPath} position="top">
                                <span>{statepointName}</span>
                            </Tooltip>
                        ) : (
                            <span>No statepoint from the last run</span>
                        )}
                    </div>
                    <div className="info-item">
                        <label>Model directory:</label>
                        {modelDirectory !== undefined ? (
                            <Tooltip content={modelDirectory} position="top">
                                <span>{modelDirectoryName ?? modelDirectory}</span>
                            </Tooltip>
                        ) : (
                            <span>Not available</span>
                        )}
                    </div>
                </div>
                <div className="openfoam-handoff-actions">
                    <Tooltip content={tooltip} position="top">
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={!action.enabled || action.payload === undefined}
                            onClick={() => action.payload !== undefined && void this.sendToOpenFoam(action.payload)}
                        >
                            <i className="codicon codicon-cloud-upload" aria-hidden="true"></i>
                            Send to OpenFOAM Studio
                        </button>
                    </Tooltip>
                    {action.reason !== undefined && <p className="form-hint openfoam-handoff-reason">{action.reason}</p>}
                </div>
            </div>
        );
    }

    /**
     * Execute the OpenMC handoff command with the discovered run context.
     * @param payload - Statepoint and model paths for the OpenFOAM dialog.
     */
    private async sendToOpenFoam(payload: OpenMcToOpenFoamPayload): Promise<void> {
        try {
            await this.commands.executeCommand(OPENMC_SEND_TO_OPENFOAM_COMMAND_ID, payload);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Could not open the OpenFOAM Studio handoff: ${message}`, { timeout: 6000 });
        }
    }

    /**
     * Format elapsed seconds as mm:ss.
     * @param seconds - Time in seconds.
     * @returns Formatted time string.
     */
    private formatTime(seconds: number): string {
        const mins = Math.floor(seconds / 60);
        const secs = Math.floor(seconds % 60);
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    }

    /**
     * Clear all console output and loaded log content.
     * @param host - Simulation dashboard widget host.
     */
    private clearConsole(host: SimulationDashboardWidget): void {
        host.consoleOutput = [];
        host.loadedLogContent = '';
        host.filteredLogContent = '';
        host.logFilter = '';
        host.update();
    }

    /**
     * Toggle the console panel between normal and maximized state.
     * @param host - Simulation dashboard widget host.
     */
    private toggleConsoleMaximize(host: SimulationDashboardWidget): void {
        host.consoleMaximized = !host.consoleMaximized;
        host.update();
    }

    /**
     * Render the particle-restart section: shown when the chosen restart file
     * is a particle restart (`particle_restart.h5` / `particle_<batch>_<id>.h5`).
     * Offers one-click track capture for the restarted particle and a preview
     * via the registered output viewer.
     * @param host - Simulation dashboard widget host.
     * @param state - Current OpenMC simulation state.
     * @returns Particle restart section React node.
     */
    private renderParticleRestartSection(host: SimulationDashboardWidget, state: OpenMCState): React.ReactNode {
        const restartFile = state.settings.restartFile!;
        const baseName = restartFile.split(/[\\/]/).pop() ?? '';
        const info = parseParticleRestartFileName(baseName);
        const captureEnabled = state.settings.maxTracks !== undefined || (state.settings.tracks?.length ?? 0) > 0;

        return (
            <div className="restart-option particle-restart-info">
                <div className="form-hint">
                    <i className="codicon codicon-info"></i>
                    Particle restart — re-runs a single lost particle
                    {info.batch !== undefined && ` (batch ${info.batch}, particle ${info.particleId})`}. Track capture uses the `-t` flag
                    automatically for this run.
                </div>
                <Tooltip
                    content={
                        captureEnabled
                            ? 'Track capture is enabled for the restarted particle'
                            : 'Enable track capture for the restarted particle (maxTracks: 1)'
                    }
                >
                    <button
                        className="theia-button secondary"
                        onClick={() => this.captureTrackForRestart(host, restartFile)}
                        disabled={host.isRunning || captureEnabled}
                    >
                        <i className="codicon codicon-record"></i>
                        {captureEnabled ? 'Track Capture Enabled' : 'Capture Track for Restarted Particle'}
                    </button>
                </Tooltip>
                <Tooltip content="Preview the restart file in the particle restart viewer">
                    <button
                        className="theia-button secondary"
                        onClick={() => host.previewRestartFile(restartFile)}
                        disabled={host.isRunning}
                    >
                        <i className="codicon codicon-debug-restart"></i>
                        Preview Restart File
                    </button>
                </Tooltip>
            </div>
        );
    }

    /**
     * Enable track capture for the restarted particle: explicit [batch, 1, id]
     * triple when the filename carries ids, maxTracks: 1 always. The `-t` flag
     * is added at run time (particle-restart mode ignores the XML elements).
     * @param host - Simulation dashboard widget host.
     * @param restartFile - Path to the particle restart file.
     */
    private captureTrackForRestart(host: SimulationDashboardWidget, restartFile: string): void {
        const baseName = restartFile.split(/[\\/]/).pop() ?? '';
        const settings = deriveTrackCaptureSettings(parseParticleRestartFileName(baseName));
        host.stateManager.updateSettings(settings);
    }

    /**
     * Open a file dialog to select a statepoint file to restart the simulation from.
     * @param host - Simulation dashboard widget host.
     */
    private async browseRestartFile(host: SimulationDashboardWidget): Promise<void> {
        const props: OpenFileDialogProps = {
            title: 'Select Statepoint File to Restart From',
            canSelectFiles: true,
            canSelectFolders: false,
            filters: {
                'OpenMC Statepoint': ['h5'],
                'All Files': ['*']
            }
        };
        const uri = await host.fileDialogService.showOpenDialog(props);
        if (uri) {
            host.stateManager.updateSettings({ restartFile: uri.path.toString() });
        }
    }

    /**
     * Render the Kinetics (IFP) section: enable toggle, generation count,
     * precursor groups, and parameter selection. The IFP tallies are
     * auto-generated on export and shown with an 'auto' badge in the Tallies tab.
     * @param host - Simulation dashboard widget host.
     * @param state - Current OpenMC simulation state.
     * @returns Kinetics section React node.
     */
    private renderKineticsSection(host: SimulationDashboardWidget, state: OpenMCState): React.ReactNode {
        const kinetics = state.settings.kinetics;
        const isEigenvalue = state.settings.run.mode === 'eigenvalue';
        const isMultiGroup = state.settings.energyMode === 'multigroup';

        const updateKinetics = (updates: Partial<NonNullable<OpenMCState['settings']['kinetics']>>): void => {
            const merged = { ...(kinetics ?? {}), ...updates };
            const hasContent = Object.values(merged).some((v) => v !== undefined);
            host.stateManager.updateSettings({ kinetics: hasContent ? merged : undefined });
        };

        return (
            <div className="settings-section kinetics-section">
                <h3>
                    <i className="codicon codicon-pulse"></i> Kinetics (IFP)
                </h3>
                <div className="form-group checkbox">
                    <label>
                        <input
                            type="checkbox"
                            checked={kinetics?.enabled ?? false}
                            disabled={host.isRunning || (isMultiGroup && !kinetics?.enabled)}
                            onChange={(e) =>
                                updateKinetics(
                                    e.target.checked
                                        ? { enabled: true, ifpNGenerations: kinetics?.ifpNGenerations ?? 4 }
                                        : { enabled: false }
                                )
                            }
                        />
                        Enable kinetics parameters (Iterated Fission Probability)
                    </label>
                    {!isEigenvalue && <span className="form-hint">IFP kinetics requires eigenvalue (criticality) run mode.</span>}
                    {isMultiGroup && (
                        <span className="form-hint">
                            IFP kinetics requires continuous-energy mode (random ray does not support IFP scores).
                        </span>
                    )}
                </div>

                {kinetics?.enabled && (
                    <>
                        <div className="form-row">
                            <div className="form-group">
                                <label>IFP Generations</label>
                                <input
                                    type="number"
                                    min={1}
                                    value={kinetics.ifpNGenerations ?? 4}
                                    onChange={(e) => updateKinetics({ ifpNGenerations: parseInt(e.target.value) || 1 })}
                                />
                                <span className="form-hint">Must not exceed inactive batches</span>
                            </div>
                            <div className="form-group">
                                <label>Precursor Groups (β_eff)</label>
                                <NukeSelect
                                    value={String(kinetics.numPrecursorGroups ?? 0)}
                                    options={[
                                        { value: '0', label: 'Total only' },
                                        ...[2, 3, 4, 5, 6, 7, 8].map((n) => ({ value: String(n), label: `${n} groups` }))
                                    ]}
                                    onChange={(value: string) => {
                                        const groups = parseInt(value);
                                        updateKinetics({ numPrecursorGroups: groups > 1 ? groups : undefined });
                                    }}
                                    ariaLabel="Precursor groups"
                                />
                            </div>
                        </div>
                        <div className="form-row">
                            <div className="form-group checkbox">
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={kinetics.computeBetaEff ?? true}
                                        onChange={(e) => updateKinetics({ computeBetaEff: e.target.checked })}
                                    />
                                    Compute β_eff
                                </label>
                            </div>
                            <div className="form-group checkbox">
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={kinetics.computeGenerationTime ?? true}
                                        onChange={(e) => updateKinetics({ computeGenerationTime: e.target.checked })}
                                    />
                                    Compute Λ_eff (generation time)
                                </label>
                            </div>
                        </div>
                        <span className="form-hint">
                            IFP tallies are auto-generated on export and appear with an 'auto' badge in the Tallies tab. Read results via
                            StatePoint.get_kinetics_parameters().
                        </span>
                    </>
                )}
            </div>
        );
    }
}
