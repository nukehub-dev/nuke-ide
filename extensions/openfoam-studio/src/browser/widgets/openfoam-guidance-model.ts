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
 * Pure first-run and next-step guidance for the OpenFOAM Studio dashboard.
 *
 * The quick-start strip, run next-step card, results empty state, report
 * target, and session run comparison rules live here so the
 * widget stays a renderer and the copy is testable without a DOM or backend.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as path from 'path';
import type { FfnEnvironmentStatus } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMSolver } from '../../common/openfoam-state-schema';
import { OPENFOAM_PROJECT_SUFFIX } from '../../common/openfoam-state-schema';
import { formatKeff, formatMissingLabels, formatPower } from './openfoam-dashboard-model';
import type { ReadinessTone } from './openfoam-dashboard-model';
import { formatRunDuration } from './openfoam-dashboard-tabs';
import type { OpenFOAMRunHistoryEntry } from './openfoam-dashboard-tabs';

/** Identity inputs shared by the build-step helpers. */
export interface BuiltCaseIdentity {
    /** Project file reported by a build or an opened project. */
    projectFile?: string;
    /** Template id recorded by the active project or the latest build. */
    builtTemplateId?: string;
    /** Template id currently selected in the Case form. */
    activeTemplateId: string;
}

/** Whether a case can be described as built for the active template. */
function builtForActiveTemplate(input: BuiltCaseIdentity): boolean {
    const project = input.projectFile?.trim();
    return project !== undefined && project.length > 0 && input.builtTemplateId === input.activeTemplateId;
}

/** Result of the quick-start "Build and run" action. */
export interface QuickStartBuildStep {
    /** `run` jumps to the Run tab; `case` keeps the user on the build form. */
    target: 'run' | 'case';
    /** Whether the active template still needs a build. */
    needsBuild: boolean;
    /** Inline status shown in the quick-start strip when the build is missing. */
    message: string;
}

/**
 * Resolve the quick-start "Build and run" destination.
 *
 * A built, matching template goes straight to the Run tab. Otherwise the
 * message names the missing build step and the caller reveals the Case form.
 */
export function describeQuickStartBuildStep(input: BuiltCaseIdentity): QuickStartBuildStep {
    if (builtForActiveTemplate(input)) {
        return {
            target: 'run',
            needsBuild: false,
            message: 'The active template is built; the Run tab leads with the next solver step.'
        };
    }
    const project = input.projectFile?.trim();
    const built = input.builtTemplateId?.trim();
    const message =
        project !== undefined && project.length > 0 && built !== undefined && built !== input.activeTemplateId
            ? `The built case uses ${built}. Choose Build case to rebuild ${input.activeTemplateId} before running.`
            : 'Build the active template first. Build case writes the project and case directory; the solver does not start.';
    return { target: 'case', needsBuild: true, message };
}

/** Lead action of the Run next-step card. */
export type RunNextStepAction = 'cancel' | 'review-environment' | 'build' | 'run';

/** One explicit next-step state on the Run tab. */
export interface RunNextStep {
    id: 'running' | 'environment' | 'build' | 'ready';
    title: string;
    message: string;
    action: RunNextStepAction;
    actionLabel: string;
    tone: ReadinessTone;
    /** Present when the primary action cannot run yet. */
    disabledReason?: string;
}

/** Inputs for the Run next-step card. */
export interface RunNextStepInput extends BuiltCaseIdentity {
    environment?: FfnEnvironmentStatus;
    solver?: OpenFOAMSolver;
    /** True while the solver is streaming or the blocking run is active. */
    running: boolean;
    /** True after a cancel request while the solver is still stopping. */
    cancelling?: boolean;
    /** Whether the active run exposes a cancellable stream job. */
    cancellable?: boolean;
    /** Gate reason for the ready state, such as another case action still running. */
    runGateReason?: string;
}

/** Message for an environment that has not been probed, failed, or is incomplete. */
function environmentNextStepMessage(environment: FfnEnvironmentStatus | undefined): string {
    if (environment === undefined) {
        return 'Check the foamForNuclear toolchain before running the case.';
    }
    if (!environment.success) {
        return environment.error?.trim()
            ? `The environment check failed: ${environment.error.trim()}. Review the findings and retry.`
            : 'The environment check failed. Review the findings and retry.';
    }
    const missing = formatMissingLabels(environment.missing);
    return missing === 'None'
        ? 'The selected environment is incomplete. Review the checklist before running.'
        : `Missing: ${missing}. Resolve the environment checklist before running.`;
}

/** Environment tone for the Run next-step card. */
function environmentNextStepTone(environment: FfnEnvironmentStatus | undefined): ReadinessTone {
    if (environment === undefined) {
        return 'muted';
    }
    return environment.success ? 'warning' : 'error';
}

/**
 * Describe the one primary action the Run tab should lead with.
 *
 * Running wins over the other states because the solver owns the controls;
 * otherwise the first missing prerequisite (environment, then build) leads,
 * and a ready project offers the run action.
 */
export function describeRunNextStep(input: RunNextStepInput): RunNextStep {
    const solver = input.solver ?? 'GeN-Foam';
    if (input.running) {
        const cancelling = input.cancelling === true;
        const disabledReason = cancelling
            ? 'Cancel requested; waiting for the solver to stop.'
            : input.cancellable === false
              ? 'The blocking solver run cannot be cancelled from this view.'
              : undefined;
        return {
            id: 'running',
            title: 'Running',
            message: cancelling
                ? 'Cancel requested; waiting for the solver to stop.'
                : input.cancellable === false
                  ? `${solver} is running without live progress. Wait for the blocking run to finish before summarizing.`
                  : `${solver} is running. Live progress and residuals update below.`,
            action: 'cancel',
            actionLabel: 'Cancel',
            tone: 'warning',
            ...(disabledReason === undefined ? {} : { disabledReason })
        };
    }
    const environment = input.environment;
    if (environment === undefined || !environment.ready) {
        return {
            id: 'environment',
            title: 'Environment missing',
            message: environmentNextStepMessage(environment),
            action: 'review-environment',
            actionLabel: 'Review environment',
            tone: environmentNextStepTone(environment)
        };
    }
    if (!builtForActiveTemplate(input)) {
        const project = input.projectFile?.trim();
        const built = input.builtTemplateId?.trim();
        const message =
            project !== undefined && project.length > 0 && built !== undefined && built !== input.activeTemplateId
                ? `The built case uses ${built}; rebuild with ${input.activeTemplateId} before running.`
                : 'Build the active template to write the case directory; the solver starts from the generated project.';
        return {
            id: 'build',
            title: 'Build first',
            message,
            action: 'build',
            actionLabel: 'Go to Case',
            tone: 'warning'
        };
    }
    return {
        id: 'ready',
        title: 'Ready to run',
        message: `The toolchain and case are ready. Start preprocessing and ${solver} from here.`,
        action: 'run',
        actionLabel: 'Run case',
        tone: 'ok',
        ...(input.runGateReason === undefined ? {} : { disabledReason: input.runGateReason })
    };
}

/** Lead action of the Results empty state. */
export type ResultsEmptyAction = 'build' | 'summarize' | 'run-active';

/** Copy and control state for the Results empty state. */
export interface ResultsEmptyState {
    title: string;
    message: string;
    action: ResultsEmptyAction;
    actionLabel: string;
    summarizeEnabled: boolean;
    summarizeDisabledReason?: string;
}

/** Inputs for the Results empty state. */
export interface ResultsEmptyStateInput extends BuiltCaseIdentity {
    /** Case directory recorded by a build or the opened project. */
    caseDirectory?: string;
    /** True while preprocessing or GeN-Foam is active. */
    running: boolean;
    /** Gate reason for the summarize action. */
    summarizeGateReason?: string;
}

/**
 * Name the exact next action for an empty Results tab.
 *
 * The state never offers a dead control: a missing build points at the Case
 * form, a saved case points at the summary, and an active run points at the
 * Run tab where it can be watched or cancelled.
 */
export function describeResultsEmptyState(input: ResultsEmptyStateInput): ResultsEmptyState {
    const title = 'Run or summarize a case';
    if (input.running) {
        return {
            title,
            message: 'A run is active. Wait for it to finish, or cancel it from the Run tab; results appear here when the run completes.',
            action: 'run-active',
            actionLabel: 'Go to Run',
            summarizeEnabled: false,
            summarizeDisabledReason: 'Wait for the active run to finish before summarizing.'
        };
    }
    const caseDirectory = input.caseDirectory?.trim();
    if (!builtForActiveTemplate(input) || caseDirectory === undefined || caseDirectory.length === 0) {
        const project = input.projectFile?.trim();
        const built = input.builtTemplateId?.trim();
        const message =
            project !== undefined && project.length > 0 && built !== undefined && built !== input.activeTemplateId
                ? `The saved project uses ${built}. Rebuild with ${input.activeTemplateId} before summarizing.`
                : project !== undefined && project.length > 0
                  ? 'The project is saved but no case directory is recorded. Rebuild the case before summarizing.'
                  : 'Build the active template first; the summary reads the generated case directory.';
        return {
            title,
            message,
            action: 'build',
            actionLabel: 'Go to Case',
            summarizeEnabled: false,
            summarizeDisabledReason: 'Build the active template before summarizing results.'
        };
    }
    return {
        title,
        message: 'The case is built. Summarize the case directory to read k-eff, power, residuals, and artifacts.',
        action: 'summarize',
        actionLabel: 'Summarize results',
        summarizeEnabled: input.summarizeGateReason === undefined,
        ...(input.summarizeGateReason === undefined ? {} : { summarizeDisabledReason: input.summarizeGateReason })
    };
}

/** Report path derived from the active project file. */
export interface ResultsReportTarget {
    /** Absolute path beside the project file. */
    reportPath: string;
    /** Workspace-relative display path, falling back to the file name. */
    displayPath: string;
    /** Project stem without the `.nuke-openfoam` suffix. */
    stem: string;
}

/**
 * Resolve the Markdown report path beside a project file.
 *
 * The report is `<stem>-results.md`. A workspace root turns the absolute path
 * into a project-relative display path; a project outside the workspace keeps
 * its file name so an absolute machine path never leaks into the card.
 */
export function resultsReportTarget(projectFile: string | undefined, workspaceRoot?: string): ResultsReportTarget | undefined {
    const trimmed = projectFile?.trim();
    if (trimmed === undefined || trimmed.length === 0) {
        return undefined;
    }
    const base = trimmed.toLowerCase().endsWith(OPENFOAM_PROJECT_SUFFIX) ? trimmed.slice(0, -OPENFOAM_PROJECT_SUFFIX.length) : trimmed;
    const reportPath = `${base}-results.md`;
    const stem = path.basename(base);
    const root = workspaceRoot?.trim();
    if (root === undefined || root.length === 0) {
        return { reportPath, displayPath: `${stem}-results.md`, stem };
    }
    const relative = path.relative(root, reportPath).replace(/\\/g, '/');
    return {
        reportPath,
        displayPath: relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative) ? `${stem}-results.md` : relative,
        stem
    };
}

/** Gate for the session run comparison. */
export interface CompareRunsGate {
    enabled: boolean;
    reason?: string;
}

/** Require two session runs before the comparison control is usable. */
export function compareRunsGate(historyCount: number): CompareRunsGate {
    if (historyCount >= 2) {
        return { enabled: true };
    }
    return {
        enabled: false,
        reason:
            historyCount === 0
                ? 'Run the case twice to compare the latest two session runs.'
                : 'Run the case one more time to compare it with the previous session run.'
    };
}

/** One metric row in the compact run comparison. */
export interface RunComparisonRow {
    metric: string;
    latest: string;
    previous: string;
    /** Present only when both runs report a numeric value. */
    delta?: string;
}

/** Latest versus previous session run. */
export interface RunComparison {
    latest: OpenFOAMRunHistoryEntry;
    previous: OpenFOAMRunHistoryEntry;
    keffDelta?: number;
    powerDelta?: number;
    rows: RunComparisonRow[];
}

/** Prefix a positive delta with `+`, keeping the formatter's sign for negatives. */
function signedDelta(value: number | undefined, format: (value: number) => string): string | undefined {
    if (value === undefined || !Number.isFinite(value)) {
        return undefined;
    }
    const text = format(value);
    return value > 0 ? `+${text}` : text;
}

/** Numeric difference when both values are finite. */
function finiteDelta(latest: number | undefined, previous: number | undefined): number | undefined {
    return latest !== undefined && previous !== undefined && Number.isFinite(latest) && Number.isFinite(previous)
        ? latest - previous
        : undefined;
}

/**
 * Compare the newest two session runs.
 *
 * k-eff and power keep a signed delta; duration and status are shown side by
 * side because a delta between different run outcomes is misleading.
 */
export function compareRunHistory(history: readonly OpenFOAMRunHistoryEntry[]): RunComparison | undefined {
    if (history.length < 2) {
        return undefined;
    }
    const [latest, previous] = history;
    const keffDelta = finiteDelta(latest.keff, previous.keff);
    const powerDelta = finiteDelta(latest.power, previous.power);
    return {
        latest,
        previous,
        ...(keffDelta === undefined ? {} : { keffDelta }),
        ...(powerDelta === undefined ? {} : { powerDelta }),
        rows: [
            {
                metric: 'k-eff',
                latest: formatKeff(latest.keff),
                previous: formatKeff(previous.keff),
                ...(keffDelta === undefined ? {} : { delta: signedDelta(keffDelta, formatKeff) as string })
            },
            {
                metric: 'Power (reported)',
                latest: formatPower(latest.power),
                previous: formatPower(previous.power),
                ...(powerDelta === undefined ? {} : { delta: signedDelta(powerDelta, formatPower) as string })
            },
            { metric: 'Duration', latest: formatRunDuration(latest), previous: formatRunDuration(previous) },
            { metric: 'Status', latest: latest.status, previous: previous.status }
        ]
    };
}
