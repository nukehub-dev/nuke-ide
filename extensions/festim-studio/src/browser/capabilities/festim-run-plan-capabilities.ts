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
 * FESTIM run-plan capabilities.
 *
 * `nuke.festim.previewRunPlan` is read-only: it resolves the loaded case,
 * environment readiness, parallel/process guards, the bounded scalar sweep,
 * and the artifact directory, then returns a truthful change set. Nothing is
 * written and no solver starts.
 *
 * `nuke.festim.applyRunPlan` is a confirmation-gated execute capability. It
 * re-reads the environment and guards, then delegates to the dashboard's
 * Results queue through a small bridge; this module never launches a process,
 * builds argv, or authors solver files. A run is never undoable, and the plan
 * stays visible and cancellable in Results.
 *
 * @module festim-studio/browser/capabilities
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import type {
    NukeCapabilityContext,
    NukeCapabilityContribution,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeJsonSchema,
    NukeJsonSchemaProperty
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { deriveAnnotations } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { FESTIM_MAX_MPI_PROCESSES, type FestimState } from '../../common/festim-state-schema';
import { FESTIM_DASHBOARD_WIDGET_ID } from '../widgets/festim-dashboard/dashboard-widget-id';
import { FestimEnvironmentService } from '../festim-environment-service';
import { FestimStateManager } from '../festim-state-manager';
import {
    APPLY_FESTIM_RUN_PLAN,
    FESTIM_RUN_PLAN_SWEEP_PATHS,
    PREVIEW_FESTIM_RUN_PLAN,
    buildFestimRunPlanPreview,
    isFestimRunPlanHost,
    parseFestimRunPlanInput,
    type FestimRunPlanEnvironment,
    type FestimRunPlanPreview
} from './festim-run-plan';

const NO_CASE_MESSAGE = 'No FESTIM case loaded';

/** Output shape shared by preview and apply results. */
const RUN_PLAN_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        casePath: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description: 'Loaded or saved .nuke-festim path; null for an unsaved case.'
        },
        processes: { type: 'integer', description: 'Planned MPI process count.' },
        hosts: { type: 'array', items: { type: 'string' }, description: 'Planned MPI hosts.' },
        save: { type: 'boolean', description: 'Whether the apply step saves the case before launch.' },
        saveRequired: { type: 'boolean', description: 'Whether the project is unsaved and must be saved before launch.' },
        ready: { type: 'boolean', description: 'Whether the plan passed every blocking check.' },
        blockers: { type: 'array', items: { type: 'string' }, description: 'Blocking reasons; empty when ready.' },
        artifactDirectory: { type: 'string', description: 'Working directory, or the sweep-runs parent for a sweep.' },
        sweep: {
            type: 'object',
            description: 'Effective sweep path, values, labels, and per-run folders.',
            additionalProperties: true
        },
        started: { type: 'boolean', description: 'Whether the apply step queued the plan (apply result only).' },
        runId: { type: 'string', description: 'First queue row id (apply result only).' },
        queueLength: { type: 'integer', description: 'Queue rows after enqueue (apply result only).' }
    }
};

const SWEEP_INPUT_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        path: {
            type: 'string',
            enum: [...FESTIM_RUN_PLAN_SWEEP_PATHS],
            description: 'Scalar path: finalTime, atol, rtol, temperature, or bcValue.'
        },
        values: {
            type: 'array',
            items: { type: 'number' },
            description: 'One to eight finite, distinct values.'
        },
        labels: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional one label per value; defaults to the stable Results label.'
        },
        targetId: {
            type: 'integer',
            description: 'Boundary-condition id for bcValue, or the constant-temperature id for temperature.'
        }
    },
    required: ['path', 'values'],
    additionalProperties: false
};

const RUN_PLAN_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        casePath: { type: 'string', description: 'Absolute .nuke-festim path. Defaults to the loaded case.' },
        processes: {
            type: 'integer',
            minimum: 1,
            maximum: FESTIM_MAX_MPI_PROCESSES,
            description: 'Local MPI process count; 1 is a plain Python launch.'
        },
        hosts: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional MPI host list. An empty list clears the saved hosts.'
        },
        sweep: SWEEP_INPUT_SCHEMA,
        save: {
            type: 'boolean',
            description: 'Save the case before launch. Defaults to true for an unsaved case and false for a saved case. Never implies undo.'
        }
    },
    additionalProperties: false
};

/** Read the loaded case or a stable refusal. */
type CaseReadResult =
    | { readonly ok: true; readonly state: FestimState; readonly projectPath?: string; readonly dirty: boolean }
    | { readonly ok: false; readonly message: string };

/** Read one environment status without throwing into a capability result. */
function environmentError(error: unknown): FestimRunPlanEnvironment {
    const message = error instanceof Error ? error.message : String(error);
    return {
        ready: false,
        missingPackages: [],
        error: message.length > 0 ? message : 'FESTIM environment status is unavailable.'
    };
}

/** The preview data shared by chat cards, MCP, and tests. */
function previewData(preview: FestimRunPlanPreview): Record<string, unknown> {
    return {
        casePath: preview.casePath,
        processes: preview.execution.processes,
        hosts: preview.execution.hosts ?? [],
        save: preview.save,
        saveRequired: preview.saveRequired,
        ready: preview.ready,
        blockers: preview.blockers,
        warnings: preview.warnings,
        artifactDirectory: preview.artifactDirectory,
        caseSummary: preview.caseSummary,
        ...(preview.sweep !== undefined
            ? {
                  sweep: {
                      path: preview.sweep.path,
                      ...(preview.sweep.targetId !== undefined ? { targetId: preview.sweep.targetId } : {}),
                      pathLabel: preview.sweep.pathLabel,
                      name: preview.sweep.name,
                      values: preview.sweep.values,
                      labels: preview.sweep.labels,
                      runs: preview.sweep.runs
                  }
              }
            : {})
    };
}

/** True when the host can reveal Results before the bridge runs. */
function revealResults(value: unknown): void {
    if (value === null || typeof value !== 'object') {
        return;
    }
    const showTab = (value as { showTab?: unknown }).showTab;
    if (typeof showTab === 'function') {
        (showTab as (tabId: string) => void).call(value, 'results');
    }
}

/**
 * Register the read-only preview and confirmed apply capabilities.
 *
 * The apply path resolves the same dashboard widget the palette and toolbar
 * use and calls its public bridge; when the widget or its Results handle is
 * unavailable the capability refuses instead of falling back to a direct
 * process launch.
 */
@injectable()
export class FestimRunPlanCapabilities implements NukeCapabilityContribution {
    constructor(
        @inject(FestimStateManager) @optional() protected readonly stateManager?: FestimStateManager,
        @inject(FestimEnvironmentService) @optional() protected readonly environmentService?: FestimEnvironmentService,
        @inject(WidgetManager) @optional() protected readonly widgetManager?: WidgetManager,
        @inject(ApplicationShell) @optional() protected readonly shell?: ApplicationShell
    ) {}

    registerCapabilities(registry: NukeCapabilityRegistry): void {
        registry.register({
            id: PREVIEW_FESTIM_RUN_PLAN,
            title: 'Preview FESTIM run plan',
            description:
                'Plan one local FESTIM run or a bounded scalar sweep against the loaded case: process count, MPI hosts, sweep values and labels, save behavior, environment readiness, parallel guards, and the artifact directory. Returns a truthful change set and writes nothing; never starts a solver.',
            category: ['FESTIM', 'Run'],
            inputSchema: RUN_PLAN_INPUT_SCHEMA,
            outputSchema: RUN_PLAN_OUTPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            examples: [
                {
                    description: 'Plan a serial run of the loaded case.',
                    input: { processes: 1 }
                },
                {
                    description: 'Plan a four-value final-time sweep with custom labels.',
                    input: {
                        processes: 2,
                        hosts: ['node1'],
                        sweep: { path: 'finalTime', values: [60, 120, 240, 480], labels: ['1 min', '2 min', '4 min', '8 min'] }
                    }
                }
            ],
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.previewRunPlan(input, context)
        });

        registry.register({
            id: APPLY_FESTIM_RUN_PLAN,
            title: 'Apply FESTIM run plan',
            description:
                'Re-check a previewed FESTIM run or sweep plan and start it through the existing Results queue only. The run stays visible and cancellable in Results, uses the existing monitor/log/history, and is never undoable. Refuses when the environment, guards, case path, or sweep cannot run.',
            category: ['FESTIM', 'Run'],
            inputSchema: RUN_PLAN_INPUT_SCHEMA,
            outputSchema: RUN_PLAN_OUTPUT_SCHEMA,
            risk: 'execute',
            annotations: deriveAnnotations('execute'),
            requiresConfirmation: true,
            undoable: false,
            examples: [
                {
                    description: 'Start a reviewed serial run plan.',
                    input: { processes: 1, save: false }
                },
                {
                    description: 'Start a reviewed two-value tolerance sweep.',
                    input: { processes: 1, sweep: { path: 'atol', values: [1e-8, 1e-10] } }
                }
            ],
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.applyRunPlan(input, context)
        });
    }

    /** Resolve the loaded case; unsaved new projects are allowed with save. */
    protected readCase(): CaseReadResult {
        if (this.stateManager === undefined) {
            return { ok: false, message: NO_CASE_MESSAGE };
        }
        if (!this.stateManager.hasProject) {
            return { ok: false, message: NO_CASE_MESSAGE };
        }
        return {
            ok: true,
            state: this.stateManager.getState(),
            ...(this.stateManager.projectPath !== undefined ? { projectPath: this.stateManager.projectPath } : {}),
            dirty: this.stateManager.isDirty
        };
    }

    /** Read the environment after initialization, optionally forcing a fresh probe. */
    protected async readEnvironment(force: boolean): Promise<FestimRunPlanEnvironment> {
        if (this.environmentService === undefined) {
            return {
                ready: false,
                missingPackages: [],
                error: 'FESTIM environment status is unavailable in this build.'
            };
        }
        try {
            await this.environmentService.initialize();
            if (force) {
                return await this.environmentService.refresh(true);
            }
            return this.environmentService.getStatus();
        } catch (error) {
            return environmentError(error);
        }
    }

    /** Build the same preview used by apply so both paths agree. */
    protected async buildPreview(
        input: unknown,
        context: NukeCapabilityContext,
        forceEnvironment: boolean
    ): Promise<
        | { readonly ok: true; readonly preview: FestimRunPlanPreview }
        | { readonly ok: false; readonly message: string; readonly preview?: FestimRunPlanPreview }
    > {
        const parsed = parseFestimRunPlanInput(input);
        if (!parsed.ok) {
            return parsed;
        }
        const loaded = this.readCase();
        if (!loaded.ok) {
            return loaded;
        }
        const environment = await this.readEnvironment(forceEnvironment);
        const preview = buildFestimRunPlanPreview({
            state: loaded.state,
            ...(loaded.projectPath !== undefined ? { projectPath: loaded.projectPath } : {}),
            workspaceRoots: context.workspaceRoots,
            environment,
            request: parsed.request,
            dirty: loaded.dirty
        });
        return { ok: true, preview };
    }

    /** Read-only preview of one run or sweep plan. */
    protected async previewRunPlan(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const planned = await this.buildPreview(input, context, false);
            if (!planned.ok) {
                return { ok: false, message: planned.message };
            }
            const preview = planned.preview;
            const data = previewData(preview);
            if (!preview.ready) {
                return {
                    ok: false,
                    message: preview.blockers[0] ?? 'The run plan cannot start with the current case and environment.',
                    data,
                    warnings: preview.warnings
                };
            }
            const sweepText =
                preview.sweep !== undefined
                    ? ` with a ${preview.sweep.values.length}-value ${preview.sweep.pathLabel.toLowerCase()} sweep`
                    : '';
            return {
                ok: true,
                message: `Previewed a ${preview.execution.processes === 1 ? 'serial' : `${preview.execution.processes}-process`} run plan${sweepText} in ${preview.artifactDirectory}.`,
                data,
                ...(preview.warnings.length > 0 ? { warnings: preview.warnings } : {}),
                ...(preview.changeSet !== undefined ? { changeSet: preview.changeSet } : {}),
                nextActions: [
                    {
                        capability: APPLY_FESTIM_RUN_PLAN,
                        reason: 'Start the reviewed plan after explicit confirmation; Results keeps it visible and cancellable.'
                    },
                    { capability: 'nuke.festim.validateCase', reason: 'Validate the case before starting the plan.' }
                ]
            };
        } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : String(error) };
        }
    }

    /** Re-check and start a reviewed plan through the Results bridge. */
    protected async applyRunPlan(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            const planned = await this.buildPreview(input, context, true);
            if (!planned.ok) {
                return { ok: false, message: planned.message };
            }
            const preview = planned.preview;
            const data = previewData(preview);
            if (!preview.ready) {
                return {
                    ok: false,
                    message: preview.blockers[0] ?? 'The run plan cannot start with the current case and environment.',
                    data,
                    warnings: preview.warnings
                };
            }
            if (this.widgetManager === undefined || this.shell === undefined) {
                return { ok: false, message: 'The FESTIM dashboard is unavailable in this build; nothing was started.', data };
            }
            let widget;
            try {
                widget = await this.widgetManager.getOrCreateWidget(FESTIM_DASHBOARD_WIDGET_ID);
                await this.shell.addWidget(widget, { area: 'main' });
                await this.shell.activateWidget(widget.id);
            } catch (error) {
                return {
                    ok: false,
                    message: `Could not open the FESTIM dashboard: ${error instanceof Error ? error.message : String(error)}`,
                    data
                };
            }
            if (!isFestimRunPlanHost(widget)) {
                return { ok: false, message: 'The FESTIM dashboard does not expose the run-plan bridge; nothing was started.', data };
            }
            revealResults(widget);
            const result = await widget.applyRunPlan(preview.execution);
            if (!result.started) {
                return {
                    ok: false,
                    message: result.message ?? 'The run plan was not queued; nothing was started.',
                    data: {
                        ...data,
                        started: false,
                        ...(result.runId !== undefined ? { runId: result.runId } : {}),
                        ...(result.queueLength !== undefined ? { queueLength: result.queueLength } : {})
                    },
                    warnings: preview.warnings
                };
            }
            const sweepText =
                result.sweep !== undefined
                    ? ` Queued ${result.sweep.runIds.length} sweep run${result.sweep.runIds.length === 1 ? '' : 's'}.`
                    : '';
            return {
                ok: true,
                message: `Queued the FESTIM run plan in Results; it is visible and cancellable there.${sweepText}`,
                data: {
                    ...data,
                    started: true,
                    ...(result.runId !== undefined ? { runId: result.runId } : {}),
                    ...(result.queueLength !== undefined ? { queueLength: result.queueLength } : {}),
                    ...(result.sweep !== undefined
                        ? {
                              sweep: {
                                  ...(preview.sweep !== undefined
                                      ? {
                                            path: preview.sweep.path,
                                            ...(preview.sweep.targetId !== undefined ? { targetId: preview.sweep.targetId } : {}),
                                            pathLabel: preview.sweep.pathLabel,
                                            values: preview.sweep.values,
                                            labels: preview.sweep.labels,
                                            runs: preview.sweep.runs
                                        }
                                      : {}),
                                  ...result.sweep
                              }
                          }
                        : {}),
                    ...(result.casePath !== undefined ? { casePath: result.casePath } : {})
                },
                ...(preview.warnings.length > 0 ? { warnings: preview.warnings } : {}),
                nextActions: [
                    { capability: 'nuke.festim.getRunStatus', reason: 'Read the active run state and log tail while the plan runs.' },
                    { capability: 'nuke.festim.summarizeRun', reason: 'Summarize the recorded run after it completes.' }
                ]
            };
        } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : String(error) };
        }
    }
}
