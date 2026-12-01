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
 * Results tab.
 *
 * Runs and stops the case through the frontend service using the project run
 * configuration (`processes: 1` is a plain Python launch; `N > 1` wraps the
 * run in `mpirun -np N` with the shared parallel guards), streams the log
 * tail, and previews the generated `model.py` with copy/download. Flow mirrors
 * the OpenMC simulation tab: a setup checklist with a readiness pill, a
 * progress section, and a filterable/maximizable log console. Export authoring
 * lives in the Exports tab; this tab shows the export inventory read-only and
 * charts inventory CSVs from the files the run writes. An export summary above
 * the chart reads every run CSV once and lists the latest value, finite range,
 * sample count, units, and surface/volume target per authored export. A
 * derived-series panel combines CSV columns with a bounded expression, saves
 * the result on the run-history entry, and the SVG chart overlays the original
 * CSV with every saved series. The conservation card balances the exported
 * inventory against the outward surface flux and keeps missing terms explicit;
 * the report action writes a portable Markdown/JSON summary beside the saved
 * project. Field
 * files (`.vtkhdf` / `.vtx` / `.xdmf`) appear in the artifact chips; clicking
 * one opens the native VTK viewer, which converts the latest step and exposes
 * its point arrays for colour-by. **Restart from checkpoint…** builds a new
 * unsaved case from a `.bp`/`.h5` field and hands it to the dashboard; it never
 * runs automatically. A pure log parser drives the run monitor above the log;
 * a sequential queue runs up to eight labeled local cases (including bounded
 * scalar sweeps) and keeps Results mounted while it has rows; and the log
 * offers a first-error jump while remaining the source of truth.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import * as path from 'path';
import type { CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { URI } from '@theia/core/lib/common/uri';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import type { NukeContextActionRegistry } from 'nuke-core/lib/common/nuke-context-action-protocol';
import type { NukeCapabilityResult } from 'nuke-core/lib/common/nuke-capability-protocol';
import type { NukeContextRunState } from 'nuke-core/lib/common/nuke-capability-protocol';
import {
    NukeAskAiButton,
    NukeAskAiMenu,
    NukeCheckbox,
    NukeDialog,
    NukeEmptyState,
    NukeFormRow,
    NukePanel,
    NukeSection,
    NukeSelect,
    Tooltip
} from 'nuke-essentials/lib/theme/browser/components';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimAiReviewService } from '../../../capabilities/festim-ai-review-service';
import type { FestimReviewFinding } from '../../../capabilities/festim-ai-prompts';
import {
    FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION,
    FESTIM_CREATE_PROJECT_PROMPT_ACTION,
    suggestFestimAskAiActions,
    type FestimAskAiSuggestion
} from '../../../capabilities/festim-prompt-actions';
import {
    toFestimSweepPath,
    type FestimRunPlanDisplay,
    type FestimRunPlanExecution,
    type FestimRunPlanExecutionResult
} from '../../../capabilities/festim-run-plan';
import type { FestimUiContextService } from '../../../capabilities/festim-ui-context-service';
import type {
    FestimRunConfig,
    FestimRunHistoryDerivedSeries,
    FestimRunHistoryEntry,
    FestimState,
    FestimValidationIssue,
    FestimValidationResult
} from '../../../../common/festim-state-schema';
import type { FitCaseResult } from '../../../../common/festim-protocol';
import {
    FESTIM_MAX_RUN_DERIVED_SERIES,
    FESTIM_MAX_RUN_HISTORY,
    inferCheckpointBackend,
    normalizeFestimHosts,
    normalizeFestimRunConfig,
    validateFestimState
} from '../../../../common/festim-state-schema';
import { checkParallelGuards, describeFestimParallelism, describeSerialFestimBanner } from '../../../../common/festim-run-command';
import { computeReadinessFromChecklist, computeSetupChecklist } from '../../../../common/run-readiness';
import { isHeatOnlyProject } from '../../../../common/state-classification';
import type { FestimFrontendService } from '../../../festim-frontend-service';
import type { FestimEnvironmentService, FestimEnvironmentStatus } from '../../../festim-environment-service';
import { FestimPythonExporter } from '../../../script-generator/python-exporter';
import { buildFestimNukeAiGroups } from '../nuke-ai-actions';
import { isCsvFileName, parseDerivedCsv, parseProfileCsv, readCsvValueLabel } from './festim-permeation-state';
import { buildFestimExportSummary, formatSummaryNumber, FestimSummaryCsvSource } from './results-summary';
import {
    buildDerivedSourceCandidates,
    derivedSeriesCsvFileName,
    derivedSeriesRecord,
    evaluatePersistedDerivedSeries,
    formatDerivedSeriesCsv,
    nextDerivedSeriesId,
    type FestimDerivedPoint,
    type FestimDerivedSeriesEvaluationSeries
} from './derived-series';
import { DerivedSeriesPanel } from './derived-series-panel';
import { FitDialog } from './fit-dialog';
import { buildFestimFitCopy } from './fit-parameters';
import { FitResultPanel } from './fit-result-panel';
import { NativeCsvChart, derivedSeriesChartColor, type FestimChartSeries } from './results-chart';
import { buildFestimConservation, conservationStatusLabel, type FestimConservationStatus } from './conservation';
import { RUN_REPORT_LOG_TAIL_LINES, buildFestimRunReport, formatFestimReportFileName } from './run-report';
import {
    RUN_COMPARISON_THRESHOLD_PERCENT,
    appendRunHistory,
    buildFestimRunHistoryEntry,
    buildRunHistoryRecordKey,
    compareRuns,
    formatRunComparisonPercent,
    renameRunHistoryEntry,
    runHistoryEntryLabel
} from './run-comparison';
import type { FestimCheckpointRestartOptions } from './checkpoint-restart';
import {
    buildCheckpointRestartState,
    defaultCheckpointRestartCaseName,
    defaultCheckpointRestartFinalTime,
    defaultCheckpointRestartFunctionName,
    isCheckpointRestartArtifact
} from './checkpoint-restart';
import { FestimGuide } from './festim-guide';
import { FESTIM_DASHBOARD_TABS } from './tab-registry';
import type { FestimFindingTarget } from './validation-navigation';
import { checklistTarget, findingTarget, orderedFindings } from './validation-navigation';
import { buildRunReview } from './run-review';
import { RunReviewDialog } from './run-review-dialog';
import { FestimAiReviewPanel } from './ai-review-panel';
import { FestimAiInsightDialog } from './ai-insight-dialog';
import type { FestimAiInsightKind } from './ai-review-model';
import './ai-review.css';
import {
    findFirstErrorLineIndex,
    generatedModelLogName,
    isRunLogErrorLine,
    parseRunProgress,
    type FestimRunProgress
} from './run-progress';
import {
    FESTIM_MAX_QUEUED_RUNS,
    cancelQueuedRun,
    clearCompletedRuns,
    enqueueRun,
    enqueueRuns,
    hasPendingRuns,
    isPendingQueuedRun,
    nextQueued,
    pendingRunCount,
    runningRun,
    updateRun,
    type QueuedRun,
    type QueuedRunPatch,
    type QueuedRunState
} from './run-queue';
import {
    FESTIM_MAX_SWEEP_RUNS,
    absolutizeSweepInputPaths,
    buildFestimSweepPlan,
    describeSweepPath,
    formatSweepValue,
    listSweepPaths,
    sweepDirectorySlug,
    sweepPathKey,
    type FestimSweepPath,
    type FestimSweepPlan
} from './sweep-plan';
import './run-monitor.css';
import './run-report.css';

export interface ResultsTabProps {
    state: FestimState;
    projectDirectory?: string;
    onChange: (next: FestimState) => void;
    /** Dashboard tab identifier to activate when the user jumps to a fix. */
    onJumpToTab?: (tabId: string) => void;
    /** Navigate to a finding's tab and focus its card/field. */
    onNavigateToFinding?: (target: FestimFindingTarget) => void;
    /** Save the project and return the saved path, or undefined when cancelled. */
    onSaveProject: () => Promise<string | undefined>;
    /** Save an unsaved project to a default workspace path (one-click Save & Run). */
    onSaveProjectForRun: () => Promise<string | undefined>;
    /** Nuke Core-backed environment detection, selection, and package install. */
    environmentService: FestimEnvironmentService;
    /** Neutral context-action registry for the NukeAI validation/run toolbar. */
    contextActions: NukeContextActionRegistry;
    /** Command registry used to execute NukeAI context actions. */
    commands: CommandRegistry;
    /** Shared finding-fix proposals, apply, undo, and read-only AI insight. */
    aiReviewService: FestimAiReviewService;
    /** Bounded active tab/path/selection/run/validation context for NukeAI. */
    uiContext: FestimUiContextService;
    /** Open a written artifact; XDMF/VTKHDF/VTX route to the native VTK viewer. */
    onOpenArtifact?: (path: string) => void;
    /** Native picker for the restart checkpoint file. */
    onBrowseCheckpoint?: () => Promise<string | undefined>;
    /** Native picker for a measured CSV used by the fit dialog. */
    onBrowseMeasuredCsv?: () => Promise<string | undefined>;
    /** Adopt a built restart case as a new unsaved project. */
    onStartRestartProject?: (state: FestimState) => void;
    /** Adopt a best-fit copy as a new unsaved project. */
    onStartFitCopy?: (state: FestimState) => void;
    /** Notify the dashboard when a run starts or stops so header actions stay in sync. */
    onRunningChange?: (running: boolean) => void;
    /** Keep Results mounted while the queue holds rows so queue state survives tab switches. */
    onQueueActiveChange?: (active: boolean) => void;
    /** Lets the dashboard focus the generated script after it renders. */
    modelPreviewRef?: React.Ref<HTMLPreElement>;
    frontendService: FestimFrontendService;
    fileService: FileService;
    messageService: MessageService;
}

/** Imperative run controls exposed to the dashboard tab-bar toolbar. */
export interface ResultsTabHandle {
    /** Save the project when needed, generate `model.py`, and start the run. */
    saveAndRun: () => Promise<void>;
    /** Cancel the active job. */
    stop: () => Promise<void>;
    /** Validate the current case through the backend. */
    validate: () => Promise<void>;
    /** Reveal Results with a plan's run configuration and optional sweep values; never starts it. */
    showRunPlan: (plan: FestimRunPlanDisplay) => void;
    /** Re-check and enqueue a plan through the existing sequential queue. */
    applyRunPlan: (plan: FestimRunPlanExecution) => Promise<FestimRunPlanExecutionResult>;
}

/** One in-flight or finished read-only AI insight dialog. */
interface FestimAiInsightState {
    readonly kind: FestimAiInsightKind;
    readonly loading: boolean;
    readonly result?: NukeCapabilityResult;
    readonly error?: string;
    readonly finding?: FestimReviewFinding;
}

/** Fix hint shown beside the first missing checklist item. */
const MISSING_HINT: Partial<Record<string, string>> = {
    mesh: 'Define a 1D mesh (vertices or blocks), an XDMF pair, or a DOLFINx mesh.',
    materials: 'Add at least one material with diffusion and solubility.',
    species: 'Add at least one mobile or immobile species.',
    sources: 'Add a particle source or an initial condition.',
    'boundary-conditions': 'Add a boundary condition (concentration, flux, Sievert, ...).',
    temperature: 'Set a constant temperature or a heat problem.',
    settings: 'Check the solver tolerances and final time.',
    exports: 'Add an export (inventory CSV, profile, reaction rate).'
};

/** Log filenames probed in the working directory while a run is in flight. */
const RUN_LOG_CANDIDATES = ['log.txt', 'festim.log', 'stdout.txt', 'model.log', 'run.log'] as const;

/** Format elapsed seconds as mm:ss. */
function formatElapsed(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds));
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/** Compact recorded-run timestamp for the comparison list. */
function formatRunRecordedAt(value: string): string {
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) {
        return value;
    }
    return parsed.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Select label: a custom run label plus its id, otherwise the default `Run N`. */
function formatRunSelectionLabel(entry: FestimRunHistoryEntry): string {
    const custom = entry.label?.trim();
    return custom !== undefined && custom.length > 0 ? `${custom} · #${entry.id}` : runHistoryEntryLabel(entry);
}

/** Conservation status glyph. */
function conservationStatusIcon(status: FestimConservationStatus, exceedsTolerance: boolean): string {
    if (status === 'checked') {
        return exceedsTolerance ? 'warning' : 'pass-filled';
    }
    return status === 'partial' ? 'warning' : 'circle-slash';
}

/** Conservation relative residual; a zero residual has no defined percentage. */
function formatConservationRelative(result: { relativeResidual?: number; residual?: number }): string {
    if (result.relativeResidual === undefined) {
        return result.residual === 0 ? 'n/a (zero baseline)' : 'n/a';
    }
    return formatRunComparisonPercent(result.relativeResidual * 100);
}

/** Pick the most useful failure line from a run's stdout/stderr. */
function extractRunFailure(stdout: string | undefined, stderr: string | undefined, fallback: string | undefined): string | undefined {
    const lines = `${stdout ?? ''}\n${stderr ?? ''}`
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    const errorLine = [...lines].reverse().find((line) => /error:|exception|traceback|no module named|has no attribute/i.test(line));
    return errorLine ?? fallback;
}

/** Session marker for a run that was active when the dashboard last unloaded. */
const RUN_ACTIVE_MARKER_KEY = 'festim-studio.active-run';

/** Current Results run phase; `idle` covers completed and not-yet-started cases. */
type FestimRunPhase = 'idle' | 'generating' | 'running' | 'collecting';

/** Result of one `runCase` invocation, used by the sequential queue. */
type FestimRunOutcome = 'succeeded' | 'failed' | 'cancelled';

/** Inputs for one run through the existing generate/run/collect path. */
interface FestimRunCaseOptions {
    /** Working directory; defaults to the saved project directory. */
    directory?: string;
    /** Case snapshot to generate and run; defaults to the current project state. */
    runState?: FestimState;
    /** Run-history label for queued and sweep runs. */
    label?: string;
}

/** Result of one `runCase` invocation plus its failure message. */
interface FestimRunCaseResult {
    /** Terminal outcome for the queue row. */
    outcome: FestimRunOutcome;
    /** Failure or cancellation message. */
    error?: string;
}

/** Compact monitor value; missing data stays an empty string, never a fabricated number. */
function formatRunMonitorNumber(value: number | undefined): string {
    return value === undefined || !Number.isFinite(value) ? '' : formatSummaryNumber(value);
}

/** Monitor step text: `3 / 10` when a total exists, otherwise `3`. */
function formatRunMonitorStep(progress: FestimRunProgress): string {
    if (progress.step === undefined) {
        return '';
    }
    return progress.step.total !== undefined ? `${progress.step.current} / ${progress.step.total}` : String(progress.step.current);
}

/** Monitor simulated-time text with an optional final time. */
function formatRunMonitorTime(progress: FestimRunProgress): string {
    if (progress.time === undefined) {
        return '';
    }
    const current = `${formatSummaryNumber(progress.time.current)} s`;
    return progress.time.total !== undefined ? `${current} / ${formatSummaryNumber(progress.time.total)} s` : current;
}

/** Monitor Newton text with an optional iteration cap. */
function formatRunMonitorNewton(progress: FestimRunProgress): string {
    if (progress.newton === undefined) {
        return '';
    }
    return progress.newton.max !== undefined ? `${progress.newton.iteration} / ${progress.newton.max}` : String(progress.newton.iteration);
}

/** Human label for the current run phase. */
function formatRunPhase(phase: FestimRunPhase, isValidating: boolean): string {
    if (phase === 'idle' && isValidating) {
        return 'Validating';
    }
    switch (phase) {
        case 'generating':
            return 'Generating model.py';
        case 'running':
            return 'Solver running';
        case 'collecting':
            return 'Collecting artifacts';
        case 'idle':
            return 'Idle';
    }
}

/** Icon for a queue row state. */
function queueStateIcon(state: QueuedRunState): string {
    switch (state) {
        case 'queued':
            return 'clock';
        case 'running':
            return 'sync codicon-spin';
        case 'succeeded':
            return 'pass-filled';
        case 'failed':
            return 'error';
        case 'cancelled':
            return 'circle-slash';
    }
}

/** Human label for a queue row state. */
function queueStateLabel(state: QueuedRunState): string {
    switch (state) {
        case 'queued':
            return 'Queued';
        case 'running':
            return 'Running';
        case 'succeeded':
            return 'Done';
        case 'failed':
            return 'Failed';
        case 'cancelled':
            return 'Cancelled';
    }
}

/** Record a run marker so a reload can report an unattached in-flight job. */
function writeActiveRunMarker(directory: string): void {
    try {
        window.sessionStorage.setItem(RUN_ACTIVE_MARKER_KEY, JSON.stringify({ directory, startedAt: Date.now() }));
    } catch {
        // Session storage is optional; the run itself never depends on it.
    }
}

/** Clear the run marker after the process settles. */
function clearActiveRunMarker(): void {
    try {
        window.sessionStorage.removeItem(RUN_ACTIVE_MARKER_KEY);
    } catch {
        // Ignore unavailable session storage.
    }
}

export const ResultsTab = React.forwardRef<ResultsTabHandle, ResultsTabProps>(function ResultsTab(props, ref): React.ReactElement {
    const state = props.state;
    const runConfig = React.useMemo(() => normalizeFestimRunConfig(state.run), [state.run]);
    const runGuards = React.useMemo(() => checkParallelGuards(state, runConfig), [state, runConfig]);
    const serialBanner = React.useMemo(() => describeSerialFestimBanner(runConfig), [runConfig]);
    const parallelism = describeFestimParallelism(runConfig);
    const [hostsText, setHostsText] = React.useState<string>((runConfig.hosts ?? []).join(', '));
    const [isRunning, setIsRunning] = React.useState(false);
    const [isSaving, setIsSaving] = React.useState(false);
    const [logTail, setLogTail] = React.useState<string>('');
    const [outputFiles, setOutputFiles] = React.useState<string[]>([]);
    const [chartRows, setChartRows] = React.useState<Array<{ t: number; value: number }>>([]);
    const [chartTitle, setChartTitle] = React.useState<string>('');
    const [isProfile, setIsProfile] = React.useState(false);
    const [summarySources, setSummarySources] = React.useState<FestimSummaryCsvSource[]>([]);
    const [derivedSeries, setDerivedSeries] = React.useState<FestimRunHistoryDerivedSeries[]>([]);
    const [activeRunEntryId, setActiveRunEntryId] = React.useState<number | undefined>(undefined);
    const [baselineRunId, setBaselineRunId] = React.useState<number | undefined>(undefined);
    const [candidateRunId, setCandidateRunId] = React.useState<number | undefined>(undefined);
    const [clearHistoryOpen, setClearHistoryOpen] = React.useState(false);
    const [restartOpen, setRestartOpen] = React.useState(false);
    const [fitOpen, setFitOpen] = React.useState(false);
    const [fitResult, setFitResult] = React.useState<FitCaseResult | undefined>(undefined);
    const [runReviewOpen, setRunReviewOpen] = React.useState(false);
    const [aiInsight, setAiInsight] = React.useState<FestimAiInsightState | undefined>(undefined);
    const [sweepOpen, setSweepOpen] = React.useState(false);
    const [sweepPath, setSweepPath] = React.useState<FestimSweepPath | undefined>(undefined);
    const [sweepValues, setSweepValues] = React.useState<string[]>(['']);
    const [sweepLabels, setSweepLabels] = React.useState<string[] | undefined>(undefined);
    const [sweepPlanName, setSweepPlanName] = React.useState('Scalar sweep');
    const [sweepError, setSweepError] = React.useState<string | undefined>(undefined);
    const [runPhase, setRunPhase] = React.useState<FestimRunPhase>('idle');
    const [lastRunOutcome, setLastRunOutcome] = React.useState<NukeContextRunState | undefined>(undefined);
    const [askAiActions, setAskAiActions] = React.useState<readonly NukeAskAiActionLike[]>([]);
    const [queue, setQueue] = React.useState<QueuedRun[]>([]);
    const [queuePlanName, setQueuePlanName] = React.useState('Run queue');
    const [queuePaused, setQueuePaused] = React.useState(false);
    const [conservationSpeciesId, setConservationSpeciesId] = React.useState<number | undefined>(undefined);
    const [conservationSurfaceId, setConservationSurfaceId] = React.useState<number | undefined>(undefined);
    const [reportBusy, setReportBusy] = React.useState<'markdown' | 'json' | undefined>(undefined);
    const [lastRunInfo, setLastRunInfo] = React.useState<
        { startedAt: string; finishedAt?: string; processes: number; hosts?: string[] } | undefined
    >(undefined);
    const [orphanedRunNotice, setOrphanedRunNotice] = React.useState<string | undefined>(undefined);
    const [pendingErrorJump, setPendingErrorJump] = React.useState(false);
    const [highlightedErrorLine, setHighlightedErrorLine] = React.useState<number | undefined>(undefined);
    const [restartFile, setRestartFile] = React.useState('');
    const [restartFunctionName, setRestartFunctionName] = React.useState('');
    const [restartTimestampText, setRestartTimestampText] = React.useState('0');
    const [restartFinalTimeText, setRestartFinalTimeText] = React.useState('');
    const [restartKeepStepsize, setRestartKeepStepsize] = React.useState(true);
    const [restartCaseName, setRestartCaseName] = React.useState('');
    const [restartCaseNameEdited, setRestartCaseNameEdited] = React.useState(false);
    const [restartErrors, setRestartErrors] = React.useState<string[]>([]);
    const [copied, setCopied] = React.useState(false);
    const [logFilter, setLogFilter] = React.useState('');
    const [autoScroll, setAutoScroll] = React.useState(true);
    const [consoleMaximized, setConsoleMaximized] = React.useState(false);
    const [checklistCollapsedOverride, setChecklistCollapsedOverride] = React.useState<boolean | undefined>(undefined);
    const [elapsedSeconds, setElapsedSeconds] = React.useState(0);
    const [isValidating, setIsValidating] = React.useState(false);
    const [validation, setValidation] = React.useState<FestimValidationResult | undefined>(undefined);
    const [validationError, setValidationError] = React.useState<string | undefined>(undefined);
    const [findingCursor, setFindingCursor] = React.useState<number | undefined>(undefined);
    const [runFailure, setRunFailure] = React.useState<string | undefined>(undefined);
    const [environmentStatus, setEnvironmentStatus] = React.useState<FestimEnvironmentStatus>(props.environmentService.getStatus());
    const [environmentBusy, setEnvironmentBusy] = React.useState(false);
    const environmentReady = environmentStatus.ready && environmentStatus.checking !== true;

    React.useEffect(() => {
        const subscription = props.environmentService.onStatusChange(setEnvironmentStatus);
        void props.environmentService.refresh();
        return () => subscription.dispose();
    }, [props.environmentService]);

    React.useEffect(() => {
        let disposed = false;
        const refresh = async (): Promise<void> => {
            const actions = await props.aiReviewService.getAskAiActions();
            if (!disposed) {
                setAskAiActions(actions);
            }
        };
        void refresh();
        const subscription = props.aiReviewService.onDidChangeAskAiActions(() => void refresh());
        return () => {
            disposed = true;
            subscription.dispose();
        };
    }, [props.aiReviewService]);

    React.useEffect(() => {
        // Findings describe the snapshot they were computed from; clear them on edits.
        setValidation(undefined);
        setValidationError(undefined);
        setRunFailure(undefined);
        setLastRunOutcome(undefined);
    }, [state]);

    /** Findings in the actionable order used by Next issue and the Fix buttons. */
    const orderedValidationIssues = React.useMemo(() => (validation === undefined ? [] : orderedFindings(validation.issues)), [validation]);
    /** Clamp the cursor when a new validation run has fewer findings. */
    const activeFindingIndex =
        findingCursor !== undefined && findingCursor >= 0 && findingCursor < orderedValidationIssues.length ? findingCursor : undefined;
    React.useEffect(() => {
        setFindingCursor(undefined);
    }, [validation]);
    /** Local findings keep checklist Fix usable before the backend validator runs. */
    const localValidationIssues = React.useMemo(() => validateFestimState(state).issues, [state]);
    const localValidationErrorCount = React.useMemo(
        () => localValidationIssues.filter((issue) => issue.severity === 'error').length,
        [localValidationIssues]
    );
    /** Counts published to the neutral capability context. */
    const publishedValidationSummary = React.useMemo(() => {
        if (validation !== undefined) {
            return {
                errors: validation.summary.errors,
                warnings: validation.summary.warnings,
                valid: validation.valid
            };
        }
        const errors = localValidationIssues.filter((issue) => issue.severity === 'error').length;
        const warnings = localValidationIssues.filter((issue) => issue.severity === 'warning').length;
        return { errors, warnings, valid: errors === 0 };
    }, [validation, localValidationIssues]);
    /** Run lifecycle published to the neutral capability context. */
    const publishedRunState: NukeContextRunState = isRunning ? 'running' : runFailure !== undefined ? 'failed' : (lastRunOutcome ?? 'idle');
    const selectedFinding = activeFindingIndex !== undefined ? orderedValidationIssues[activeFindingIndex] : undefined;
    const selectedFindingId = selectedFinding?.code ?? (activeFindingIndex !== undefined ? String(activeFindingIndex) : undefined);
    const selectedFindingPath = selectedFinding?.path;
    const selectedFindingLabel =
        selectedFinding !== undefined
            ? `${selectedFinding.severity}${selectedFinding.code !== undefined ? ` ${selectedFinding.code}` : ''}: ${selectedFinding.message}`
            : undefined;
    const selectedFindingSeverity = selectedFinding?.severity;
    const selectedFindingCategory = selectedFinding?.category;
    const suggestedActions: readonly FestimAskAiSuggestion[] = React.useMemo(
        () =>
            suggestFestimAskAiActions(askAiActions, {
                errors: publishedValidationSummary.errors,
                warnings: publishedValidationSummary.warnings,
                runState: publishedRunState,
                hasFestimCase: true
            }),
        [askAiActions, publishedValidationSummary.errors, publishedValidationSummary.warnings, publishedRunState]
    );
    /** Creation actions stay visible but disabled while a run owns the case. */
    const askAiMenuActions: readonly NukeAskAiActionLike[] = React.useMemo(
        () =>
            isRunning
                ? askAiActions.map((action) =>
                      action.id === FESTIM_CREATE_PROJECT_PROMPT_ACTION || action.id === FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION
                          ? { ...action, disabledReason: 'Stop the active run before creating a project.' }
                          : action
                  )
                : askAiActions,
        [askAiActions, isRunning]
    );
    React.useEffect(() => {
        props.uiContext.setRunState(publishedRunState);
    }, [props.uiContext, publishedRunState]);
    React.useEffect(() => {
        props.uiContext.setValidationSummary({
            errors: publishedValidationSummary.errors,
            warnings: publishedValidationSummary.warnings,
            valid: publishedValidationSummary.valid
        });
    }, [props.uiContext, publishedValidationSummary.errors, publishedValidationSummary.warnings, publishedValidationSummary.valid]);
    React.useEffect(() => {
        props.uiContext.setActivePath(selectedFindingPath);
        props.uiContext.setSelection(
            selectedFindingId !== undefined
                ? [
                      {
                          kind: 'finding',
                          id: selectedFindingId,
                          ...(selectedFindingLabel !== undefined ? { label: selectedFindingLabel } : {}),
                          metadata: {
                              severity: selectedFindingSeverity ?? 'info',
                              category: selectedFindingCategory ?? 'unknown'
                          }
                      }
                  ]
                : undefined
        );
    }, [props.uiContext, selectedFindingId, selectedFindingPath, selectedFindingLabel, selectedFindingSeverity, selectedFindingCategory]);
    /** Trigger that opened Review & Run; focus returns there on a normal close. */
    const runReviewReturnFocusRef = React.useRef<HTMLElement | undefined>(undefined);

    const summaryRequestRef = React.useRef(0);
    /** Read every CSV artifact once, dropping unreadable files. */
    const readCsvSources = React.useCallback(
        async (files: string[]): Promise<FestimSummaryCsvSource[]> => {
            const csvFiles = files.filter((file) => isCsvFileName(file));
            const sources = await Promise.all(
                csvFiles.map(async (file): Promise<FestimSummaryCsvSource | undefined> => {
                    try {
                        const content = await props.fileService.readFile(new URI(file));
                        return { path: file, csv: content.value.toString() };
                    } catch {
                        // Unreadable files never block the summary.
                        return undefined;
                    }
                })
            );
            return sources.filter((source): source is FestimSummaryCsvSource => source !== undefined);
        },
        [props.fileService]
    );
    /**
     * Read every CSV artifact once per run and publish it for the summary.
     * The summary rows are rebuilt from these cached texts when exports or
     * subdomain names change, so a rename never re-reads the files.
     */
    const loadExportSummarySources = React.useCallback(
        async (files: string[]): Promise<FestimSummaryCsvSource[]> => {
            const request = summaryRequestRef.current + 1;
            summaryRequestRef.current = request;
            const sources = await readCsvSources(files);
            if (summaryRequestRef.current !== request) {
                return [];
            }
            setSummarySources(sources);
            return sources;
        },
        [readCsvSources]
    );
    React.useEffect(() => {
        void loadExportSummarySources(outputFiles);
    }, [loadExportSummarySources, outputFiles]);
    const exportSummaryRows = React.useMemo(() => buildFestimExportSummary(state, summarySources), [state, summarySources]);
    /** Export identity: source labels/units depend on id, name, kind, and filename only. */
    const derivedExportSignature = React.useMemo(
        () => state.exports.map((entry) => `${entry.id}:${entry.kind}:${entry.name ?? ''}:${entry.filename ?? ''}`).join('|'),
        [state.exports]
    );
    /** Selectable CSV columns for the derived-series evaluator. */
    const derivedSourceCandidates = React.useMemo(
        () => buildDerivedSourceCandidates(state.exports, summarySources),
        [derivedExportSignature, summarySources]
    );
    const conservation = React.useMemo(
        () =>
            buildFestimConservation(state, summarySources, {
                speciesId: conservationSpeciesId,
                surfaceId: conservationSurfaceId
            }),
        [state, summarySources, conservationSpeciesId, conservationSurfaceId]
    );
    React.useEffect(() => {
        if (conservationSpeciesId !== undefined && !conservation.speciesOptions.some((species) => species.id === conservationSpeciesId)) {
            setConservationSpeciesId(undefined);
        }
    }, [conservation.speciesOptions, conservationSpeciesId]);
    React.useEffect(() => {
        if (conservationSurfaceId !== undefined && !conservation.surfaceOptions.some((surface) => surface.id === conservationSurfaceId)) {
            setConservationSurfaceId(undefined);
        }
    }, [conservation.surfaceOptions, conservationSurfaceId]);
    /** Portable validation fallback: backend findings when present, otherwise the local schema pass. */
    const localValidationResult = React.useMemo<FestimValidationResult>(() => {
        const errors = localValidationIssues.filter((issue) => issue.severity === 'error').length;
        const warnings = localValidationIssues.filter((issue) => issue.severity === 'warning').length;
        const info = localValidationIssues.filter((issue) => issue.severity === 'info').length;
        return { valid: errors === 0, issues: localValidationIssues, summary: { errors, warnings, info } };
    }, [localValidationIssues]);
    const checkpointArtifacts = React.useMemo(() => outputFiles.filter((file) => isCheckpointRestartArtifact(file)), [outputFiles]);
    const fitCsvArtifacts = React.useMemo(() => {
        const profileFilenames = new Set(
            state.exports
                .filter((entry) => entry.kind === 'Profile1D' && entry.filename !== undefined)
                .map((entry) => entry.filename as string)
        );
        return outputFiles.filter((file) => isCsvFileName(file) && !profileFilenames.has(path.basename(file)));
    }, [outputFiles, state.exports]);
    const canOpenFit = props.onStartFitCopy !== undefined && fitCsvArtifacts.length > 0;
    const restartBackend = inferCheckpointBackend(restartFile);
    const restartMesh = state.mesh[0];

    /** Open the restart dialog with defaults from the current case and run artifacts. */
    const openRestartDialog = (file?: string): void => {
        const timestamp = 0;
        const checkpointFile = file ?? checkpointArtifacts[0] ?? '';
        setRestartFile(checkpointFile);
        setRestartFunctionName(defaultCheckpointRestartFunctionName(state));
        setRestartTimestampText('0');
        setRestartFinalTimeText(String(defaultCheckpointRestartFinalTime(state, timestamp)));
        setRestartKeepStepsize(true);
        setRestartCaseName(defaultCheckpointRestartCaseName(state, timestamp));
        setRestartCaseNameEdited(false);
        setRestartErrors([]);
        setRestartOpen(true);
    };

    /** Keep the default case name in sync with the timestamp until the user edits it. */
    const updateRestartTimestamp = (text: string): void => {
        setRestartTimestampText(text);
        const timestamp = Number(text.trim());
        if (!restartCaseNameEdited && text.trim().length > 0 && Number.isFinite(timestamp)) {
            setRestartCaseName(defaultCheckpointRestartCaseName(state, timestamp));
        }
    };

    /** Validate and adopt the restart as a new unsaved case; never runs the solver. */
    const applyRestart = (): void => {
        const functionName = restartFunctionName.trim();
        const options: FestimCheckpointRestartOptions = {
            checkpoint: {
                filename: restartFile.trim(),
                ...(functionName.length > 0 ? { name: functionName } : {}),
                timestamp: Number(restartTimestampText.trim()),
                ...(restartBackend !== undefined ? { backend: restartBackend } : {})
            },
            finalTime: Number(restartFinalTimeText.trim()),
            keepStepsize: restartKeepStepsize,
            caseName: restartCaseName
        };
        const result = buildCheckpointRestartState(state, options);
        if (result.state === undefined || result.errors.length > 0) {
            setRestartErrors(result.errors.length > 0 ? result.errors : ['The restart case could not be built.']);
            return;
        }
        if (result.warnings.length > 0) {
            props.messageService.warn(result.warnings.join(' '), { timeout: 7000 });
        }
        setRestartErrors([]);
        setRestartOpen(false);
        props.onStartRestartProject?.(result.state);
    };

    /** Recorded runs in ascending id order; the newest run is the default candidate. */
    const runHistory = React.useMemo(() => [...(state.runHistory ?? [])].sort((left, right) => left.id - right.id), [state.runHistory]);
    const newestRun = runHistory.length > 0 ? runHistory[runHistory.length - 1] : undefined;
    const candidateRun = runHistory.find((entry) => entry.id === candidateRunId) ?? newestRun;
    const baselineRun =
        runHistory.find((entry) => entry.id === baselineRunId && entry.id !== candidateRun?.id) ??
        [...runHistory].reverse().find((entry) => entry.id !== candidateRun?.id) ??
        candidateRun;
    const comparisonRows = React.useMemo(
        () =>
            baselineRun !== undefined && candidateRun !== undefined && baselineRun.id !== candidateRun.id
                ? compareRuns(baselineRun, candidateRun)
                : [],
        [baselineRun, candidateRun]
    );
    const flaggedComparisonCount = comparisonRows.filter((row) => row.exceedsTolerance).length;

    const newestRunDerivedSeries = newestRun?.derivedSeries;
    /** Seed the local series list when the active recorded run or its series change. */
    const derivedSeedSignatureRef = React.useRef<string | undefined>(undefined);
    React.useEffect(() => {
        const runId = newestRun?.id;
        const signature = `${runId ?? 'none'}:${JSON.stringify(newestRunDerivedSeries ?? [])}`;
        if (derivedSeedSignatureRef.current === signature) {
            return;
        }
        derivedSeedSignatureRef.current = signature;
        setDerivedSeries(newestRunDerivedSeries ?? []);
        setActiveRunEntryId(runId);
    }, [newestRun?.id, newestRunDerivedSeries]);
    /** Saved series re-evaluated against the artifacts loaded in this session. */
    const derivedChartEvaluations = React.useMemo(
        () => derivedSeries.map((series) => ({ series, evaluation: evaluatePersistedDerivedSeries(series, derivedSourceCandidates) })),
        [derivedSeries, derivedSourceCandidates]
    );
    /** Original CSV series plus every derived series that still has its artifacts. */
    const chartSeries = React.useMemo<FestimChartSeries[]>(() => {
        const entries: FestimChartSeries[] = [];
        if (chartRows.length > 1) {
            entries.push({ key: 'primary', label: chartTitle || 'value', points: chartRows });
        }
        if (!isProfile && activeRunEntryId !== undefined) {
            for (const { series, evaluation } of derivedChartEvaluations) {
                if (evaluation.ok) {
                    entries.push({
                        key: `derived-${series.id}`,
                        label: series.unit !== undefined ? `${series.name} (${series.unit})` : series.name,
                        color: derivedSeriesChartColor(series.id),
                        points: evaluation.series.points.map((point) => ({ t: point.t, value: point.y }))
                    });
                }
            }
        }
        return entries;
    }, [chartRows, chartTitle, isProfile, activeRunEntryId, derivedChartEvaluations]);
    const chartYLabel = chartSeries.length > 1 ? 'value (multiple series)' : chartTitle || 'value';

    /** Persist a run-history edit (label, clear) through the dashboard state. */
    const updateRunHistory = (entries: FestimRunHistoryEntry[]): void => {
        props.onChange({ ...state, runHistory: entries });
    };

    const renameRun = (id: number, label: string): void => {
        updateRunHistory(renameRunHistoryEntry(runHistory, id, label));
    };

    const clearRunHistory = (): void => {
        setClearHistoryOpen(false);
        setBaselineRunId(undefined);
        setCandidateRunId(undefined);
        updateRunHistory([]);
    };

    /** Keep the local list and the active run's history entry in sync. */
    const persistRunDerivedSeries = (next: FestimRunHistoryDerivedSeries[]): void => {
        setDerivedSeries(next);
        const runId = activeRunEntryId;
        if (runId === undefined) {
            return;
        }
        const entries = runHistory.map((entry) => {
            if (entry.id !== runId) {
                return entry;
            }
            const copy = { ...entry };
            if (next.length > 0) {
                copy.derivedSeries = next;
            } else {
                delete copy.derivedSeries;
            }
            return copy;
        });
        updateRunHistory(entries);
    };

    const saveDerivedSeries = (series: FestimDerivedSeriesEvaluationSeries): void => {
        const record = derivedSeriesRecord(series, nextDerivedSeriesId(derivedSeries));
        persistRunDerivedSeries([...derivedSeries, record].slice(-FESTIM_MAX_RUN_DERIVED_SERIES));
    };

    const removeDerivedSeries = (id: number): void => {
        persistRunDerivedSeries(derivedSeries.filter((series) => series.id !== id));
    };

    /** Download one derived curve as a two-column CSV; no path is written. */
    const exportDerivedSeriesCsv = (series: FestimRunHistoryDerivedSeries, points: readonly FestimDerivedPoint[]): void => {
        const blob = new Blob([formatDerivedSeriesCsv(series, points)], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = derivedSeriesCsvFileName(series.name);
        anchor.click();
        URL.revokeObjectURL(url);
    };

    const pollIntervalRef = React.useRef<number | undefined>(undefined);
    const elapsedIntervalRef = React.useRef<number | undefined>(undefined);
    const runStartedAtRef = React.useRef<number>(0);
    const recordedRunKeyRef = React.useRef<string | undefined>(undefined);
    const consoleContentRef = React.useRef<HTMLDivElement>(null);
    const consolePanelRef = React.useRef<HTMLDivElement>(null);
    const stateRef = React.useRef(state);
    stateRef.current = state;
    /** Latest queue list; the sequential runner reads it between jobs. */
    const queueRef = React.useRef<QueuedRun[]>([]);
    /** True while the sequential runner owns the single solver slot. */
    const queueRunningRef = React.useRef(false);
    /** True when a cancelled run paused the queue before the next row starts. */
    const queuePausedRef = React.useRef(false);
    /** Monotonic suffix for queue ids. */
    const queueIdRef = React.useRef(0);
    /** Latest job id for cancel; state updates lag a render. */
    const jobIdRef = React.useRef<string | undefined>(undefined);
    /** Working directory of the active run so log polling follows sweep subfolders. */
    const activeRunDirectoryRef = React.useRef<string | undefined>(undefined);
    /** Final time of the active run so a swept final time drives the progress fraction. */
    const activeRunFinalTimeRef = React.useRef<number | undefined>(undefined);
    /** Process count of the active run so a queued snapshot shows its own launch width. */
    const activeRunProcessesRef = React.useRef<number | undefined>(undefined);
    /** Starts a queue from effects and callbacks that run before the queue helpers are declared. */
    const startQueueRef = React.useRef<() => void>(() => undefined);
    /** Latest parent callback without retriggering the notify effect on every render. */
    const onQueueActiveChangeRef = React.useRef(props.onQueueActiveChange);
    onQueueActiveChangeRef.current = props.onQueueActiveChange;

    /** Publish queue ownership so the dashboard keeps Results mounted across tab switches. */
    React.useEffect(() => {
        onQueueActiveChangeRef.current?.(queue.length > 0);
    }, [queue.length]);

    /** Report a run that was active when this dashboard last unloaded; never claim it is still running. */
    React.useEffect(() => {
        try {
            const raw = window.sessionStorage.getItem(RUN_ACTIVE_MARKER_KEY);
            if (raw === null) {
                return;
            }
            window.sessionStorage.removeItem(RUN_ACTIVE_MARKER_KEY);
            const parsed = JSON.parse(raw) as { directory?: unknown };
            const directory = typeof parsed.directory === 'string' && parsed.directory.length > 0 ? parsed.directory : undefined;
            setOrphanedRunNotice(
                directory !== undefined
                    ? `A run was active when this dashboard last unloaded. Its state is not restored across reloads; the backend job may still be finishing. Check the log in ${directory} before starting another run.`
                    : 'A run was active when this dashboard last unloaded. Its state is not restored across reloads; check the working-directory log before starting another run.'
            );
        } catch {
            // Session storage may be unavailable; nothing is lost from the queue.
        }
    }, []);

    const exporter = React.useMemo(() => new FestimPythonExporter(), []);
    const modelPy = React.useMemo(() => exporter.generate(state), [exporter, state]);
    const heatOnly = React.useMemo(() => isHeatOnlyProject(state), [state]);
    // Heat-only runs report the heat problem's final time; everything else uses
    // the hydrogen problem's settings.
    const solverSettings = React.useMemo(
        () => (isHeatOnlyProject(state) ? (state.heatProblem[0]?.settings ?? state.settings) : state.settings),
        [state]
    );

    const checklist = React.useMemo(() => computeSetupChecklist(state), [state]);
    const readiness = React.useMemo(() => computeReadinessFromChecklist(checklist), [checklist]);
    const configuredCount = checklist.filter((item) => item.done).length;
    // Keep the checklist visible by default; the header toggle can still collapse it.
    const checklistCollapsed = checklistCollapsedOverride ?? false;
    const firstMissing = checklist.find((item) => !item.done);
    /** Findings shown by Review & Run: backend validation once it ran, local schema otherwise. */
    const reviewIssues = validation?.issues ?? localValidationIssues;
    const runReview = React.useMemo(
        () =>
            buildRunReview({
                state,
                environment: environmentStatus,
                issues: reviewIssues,
                checklist,
                processes: runConfig.processes ?? 1,
                parallelGuard: runGuards
            }),
        [state, environmentStatus, reviewIssues, checklist, runConfig.processes, runGuards]
    );

    const appendLog = (text: string): void => {
        setLogTail((previous) => {
            const combined = previous.length > 0 ? `${previous}\n${text}` : text;
            return combined.length > 20000 ? combined.slice(-20000) : combined;
        });
    };

    /** Persist one run-configuration edit (processes and optional MPI hosts). */
    const updateRunConfig = (updates: Partial<FestimRunConfig>): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        next.run = normalizeFestimRunConfig({ ...next.run, ...updates });
        props.onChange(next);
    };

    /** Persist a comma-separated host list as trimmed, unique names. */
    const updateHosts = (text: string): void => {
        setHostsText(text);
        updateRunConfig({ hosts: normalizeFestimHosts(text.split(',')) });
    };

    const loadChart = async (files: string[]): Promise<void> => {
        const csvFiles = files.filter((file) => isCsvFileName(file));
        if (csvFiles.length === 0) {
            setChartRows([]);
            return;
        }
        // Prefer profile CSVs for the profile chart, otherwise the first inventory CSV.
        const choice = csvFiles.find((file) => file.toLowerCase().includes('profile')) ?? csvFiles[0];
        try {
            const content = await props.fileService.readFile(new URI(choice));
            const text = content.value.toString();
            const profile = choice.toLowerCase().includes('profile');
            setChartRows(profile ? parseProfileCsv(text) : parseDerivedCsv(text));
            setChartTitle(readCsvValueLabel(text) ?? path.basename(choice));
            setIsProfile(profile);
        } catch {
            setChartRows([]);
        }
    };

    /** Poll the active run directory for a run log while a run is in flight (2s). */
    const pollRunLog = async (): Promise<void> => {
        const directory = activeRunDirectoryRef.current ?? props.projectDirectory;
        if (directory === undefined) {
            return;
        }
        for (const name of RUN_LOG_CANDIDATES) {
            try {
                const content = await props.fileService.readFile(new URI(path.join(directory, name)));
                const text = content.value.toString();
                if (text.trim().length > 0) {
                    const tail = text.length > 20000 ? text.slice(-20000) : text;
                    setLogTail((previous) => (tail === '' || previous === tail ? previous : tail));
                    return;
                }
            } catch {
                // Candidate absent; try the next name.
            }
        }
    };

    const stopRunPolling = (): void => {
        if (pollIntervalRef.current !== undefined) {
            window.clearInterval(pollIntervalRef.current);
            pollIntervalRef.current = undefined;
        }
        if (elapsedIntervalRef.current !== undefined) {
            window.clearInterval(elapsedIntervalRef.current);
            elapsedIntervalRef.current = undefined;
        }
    };

    const startRunPolling = (): void => {
        stopRunPolling();
        pollIntervalRef.current = window.setInterval(() => {
            void pollRunLog();
        }, 2000);
    };

    React.useEffect(() => {
        // Stop the pollers when the tab unmounts mid-run.
        return () => {
            if (pollIntervalRef.current !== undefined) {
                window.clearInterval(pollIntervalRef.current);
            }
            if (elapsedIntervalRef.current !== undefined) {
                window.clearInterval(elapsedIntervalRef.current);
            }
        };
    }, []);

    // Auto-scroll the console to the bottom as new output arrives.
    const displayText = React.useMemo(() => {
        if (logFilter.trim().length === 0) {
            return logTail;
        }
        const needle = logFilter.toLowerCase();
        return logTail
            .split('\n')
            .filter((line) => line.toLowerCase().includes(needle))
            .join('\n');
    }, [logTail, logFilter]);

    React.useEffect(() => {
        const content = consoleContentRef.current;
        if (content && autoScroll) {
            content.scrollTop = content.scrollHeight;
        }
    }, [displayText, autoScroll]);

    /** Full-log progress; the filter changes what is shown, never what the solver reports. */
    const runProgress = React.useMemo(
        () =>
            parseRunProgress(logTail, {
                finalTime: activeRunFinalTimeRef.current ?? solverSettings.finalTime,
                ...(runStartedAtRef.current > 0
                    ? {
                          startedAt: runStartedAtRef.current,
                          now: runStartedAtRef.current + Math.round(elapsedSeconds * 1000)
                      }
                    : {})
            }),
        [logTail, solverSettings.finalTime, elapsedSeconds]
    );
    const stepProgress = runProgress.step !== undefined && runProgress.step.total !== undefined ? runProgress.step : undefined;
    const timeProgress = runProgress.time;
    const stepFraction =
        runProgress.step?.total !== undefined && runProgress.step.total > 0
            ? Math.min(1, Math.max(0, runProgress.step.current / runProgress.step.total))
            : undefined;
    const timeFraction =
        runProgress.time?.total !== undefined && runProgress.time.total > 0
            ? Math.min(1, Math.max(0, runProgress.time.current / runProgress.time.total))
            : undefined;
    const progressFraction = stepFraction ?? timeFraction;
    const firstErrorIndex = React.useMemo(() => findFirstErrorLineIndex(logTail), [logTail]);
    React.useEffect(() => {
        // A new log line can shift indices; keep the jump highlight honest.
        setHighlightedErrorLine(undefined);
    }, [logTail]);
    React.useEffect(() => {
        if (!pendingErrorJump) {
            return;
        }
        setPendingErrorJump(false);
        const target = consoleContentRef.current?.querySelector<HTMLElement>(`[data-log-line="${firstErrorIndex}"]`);
        target?.scrollIntoView({ block: 'center' });
    }, [pendingErrorJump, firstErrorIndex, displayText]);
    const jumpToFirstError = (): void => {
        if (firstErrorIndex === undefined) {
            return;
        }
        setAutoScroll(false);
        setLogFilter('');
        setHighlightedErrorLine(firstErrorIndex);
        setPendingErrorJump(true);
    };

    const runCase = async (options: FestimRunCaseOptions = {}): Promise<FestimRunCaseResult> => {
        const runState = options.runState ?? state;
        const directory = options.directory ?? props.projectDirectory;
        // Read the interpreter from the environment service, not the last render:
        // a confirmed run plan refreshes the environment immediately before it
        // enqueues, and the queue can start before React re-renders.
        const pythonCommand = props.environmentService.getStatus().pythonCommand;
        if (directory === undefined) {
            props.messageService.warn('Save the project before running; the run needs a working directory.', { timeout: 4000 });
            return { outcome: 'failed', error: 'Save the project before running; the run needs a working directory.' };
        }
        const queuedRunConfig = normalizeFestimRunConfig(runState.run);
        const queuedProcesses = queuedRunConfig.processes ?? 1;
        const queuedHosts = queuedRunConfig.hosts ?? [];
        const caseMpi = queuedHosts.length > 0 ? { processes: queuedProcesses, hosts: queuedHosts } : { processes: queuedProcesses };
        const runSolverSettings = isHeatOnlyProject(runState)
            ? (runState.heatProblem[0]?.settings ?? runState.settings)
            : runState.settings;
        const currentJobId = `festim-${Date.now()}-${++queueIdRef.current}`;
        setIsRunning(true);
        props.onRunningChange?.(true);
        jobIdRef.current = currentJobId;
        setRunPhase('generating');
        activeRunDirectoryRef.current = directory;
        activeRunFinalTimeRef.current = runSolverSettings.finalTime;
        activeRunProcessesRef.current = queuedProcesses;
        setLogTail(options.label !== undefined ? `=== ${options.label} ===\nGenerating model.py...\n` : 'Generating model.py...\n');
        setLogFilter('');
        setAutoScroll(true);
        setHighlightedErrorLine(undefined);
        setChartRows([]);
        setActiveRunEntryId(undefined);
        setFitResult(undefined);
        setRunFailure(undefined);
        setLastRunOutcome(undefined);
        setElapsedSeconds(0);
        window.requestAnimationFrame(() => consolePanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        runStartedAtRef.current = Math.max(Date.now(), runStartedAtRef.current + 1);
        setLastRunInfo({
            startedAt: new Date(runStartedAtRef.current).toISOString(),
            processes: queuedProcesses,
            ...(queuedHosts.length > 0 ? { hosts: [...queuedHosts] } : {})
        });
        writeActiveRunMarker(directory);
        elapsedIntervalRef.current = window.setInterval(() => {
            setElapsedSeconds((Date.now() - runStartedAtRef.current) / 1000);
        }, 1000);
        try {
            const generated = await props.frontendService.generateModelPy({
                state: runState,
                outputDirectory: directory,
                projectDirectory: directory,
                pythonCommand,
                overwrite: true
            });
            if (!generated.success) {
                const failure = generated.error ?? 'model.py generation failed.';
                setRunFailure(failure);
                setLastRunOutcome('failed');
                appendLog(`\nRun failed: ${failure}\n`);
                props.messageService.error(failure);
                return { outcome: 'failed', error: failure };
            }
            appendLog(`Generated ${generatedModelLogName(generated.modelPyPath)}\n`);
            if (generated.warnings !== undefined && generated.warnings.length > 0) {
                appendLog(`Warnings: ${generated.warnings.join('; ')}\n`);
            }
            appendLog(`Running model.py (${describeFestimParallelism(caseMpi)})...\n`);
            setRunPhase('running');
            startRunPolling();
            const result = await props.frontendService.runCase({
                workingDirectory: directory,
                scriptPath: generated.modelPyPath,
                pythonCommand,
                mpi: caseMpi,
                state: runState,
                jobId: currentJobId
            });
            stopRunPolling();
            setRunPhase('collecting');
            if (result.warnings !== undefined && result.warnings.length > 0) {
                for (const warning of result.warnings) {
                    appendLog(`Parallel note: ${warning}\n`);
                }
            }
            if (result.stdout !== undefined && result.stdout.length > 0) {
                appendLog(result.stdout);
            }
            if (result.stderr !== undefined && result.stderr.length > 0) {
                appendLog(result.stderr);
            }
            let runSummarySources: FestimSummaryCsvSource[] = [];
            if (result.outputFiles !== undefined && result.outputFiles.length > 0) {
                setOutputFiles(result.outputFiles);
                await loadChart(result.outputFiles);
                runSummarySources = await readCsvSources(result.outputFiles);
            }
            if (result.success) {
                setRunFailure(undefined);
                setLastRunOutcome('succeeded');
                appendLog('\nRun complete.\n');
                // Record exactly one history entry per successful run, after the
                // CSV summaries load. The run start plus the output-file set
                // guards against a re-render or re-read appending a duplicate.
                const recordKey = buildRunHistoryRecordKey(runStartedAtRef.current, result.outputFiles ?? []);
                if (recordedRunKeyRef.current !== recordKey) {
                    const latestState = stateRef.current;
                    const entry = buildFestimRunHistoryEntry({
                        history: latestState.runHistory ?? [],
                        rows: buildFestimExportSummary(runState, runSummarySources),
                        finalTime: runSolverSettings.finalTime,
                        processes: queuedProcesses,
                        ...(options.label !== undefined ? { label: options.label } : {})
                    });
                    if (entry !== undefined) {
                        recordedRunKeyRef.current = recordKey;
                        props.onChange(appendRunHistory(latestState, entry));
                        setActiveRunEntryId(entry.id);
                        appendLog(`Recorded ${runHistoryEntryLabel(entry)} in run history (${entry.rows.length} export rows).\n`);
                    } else {
                        appendLog('No CSV export rows were written; this run was not added to run history.\n');
                    }
                }
                props.messageService.info('FESTIM run complete.', { timeout: 3000 });
                return { outcome: 'succeeded' };
            } else if (result.error === 'Job cancelled.') {
                appendLog('\nRun cancelled.\n');
                setLastRunOutcome('cancelled');
                props.messageService.info('FESTIM run cancelled.', { timeout: 3000 });
                return { outcome: 'cancelled', error: 'Job cancelled.' };
            } else {
                const failure = extractRunFailure(result.stdout, result.stderr, result.error);
                setRunFailure(failure);
                setLastRunOutcome('failed');
                appendLog(`\nRun failed: ${failure ?? 'unknown error'}\n`);
                props.messageService.error(failure ?? 'FESTIM run failed.');
                return { outcome: 'failed', error: failure };
            }
        } catch (error) {
            stopRunPolling();
            const message = error instanceof Error ? error.message : String(error);
            setRunFailure(message);
            setLastRunOutcome('failed');
            appendLog(`\nError: ${message}\n`);
            props.messageService.error(message);
            return { outcome: 'failed', error: message };
        } finally {
            stopRunPolling();
            setElapsedSeconds((Date.now() - runStartedAtRef.current) / 1000);
            setLastRunInfo((previous) =>
                previous !== undefined && previous.finishedAt === undefined
                    ? { ...previous, finishedAt: new Date().toISOString() }
                    : previous
            );
            setIsRunning(false);
            jobIdRef.current = undefined;
            props.onRunningChange?.(false);
            setRunPhase('idle');
            clearActiveRunMarker();
            if (!queueRunningRef.current) {
                startQueueRef.current();
            }
        }
    };

    /** Update the queue ref and React state together so the runner never sees a stale list. */
    const commitQueue = React.useCallback((next: QueuedRun[]): void => {
        queueRef.current = next;
        setQueue(next);
    }, []);

    /** Pause/resume queue scheduling with both the ref and the rendered hint in sync. */
    const setQueuePausedState = (paused: boolean): void => {
        queuePausedRef.current = paused;
        setQueuePaused(paused);
    };

    /** Save an unsaved project and return its run directory, or undefined when cancelled. */
    const ensureRunDirectory = async (): Promise<string | undefined> => {
        let directory = props.projectDirectory;
        if (directory === undefined) {
            setIsSaving(true);
            try {
                const savedPath = await props.onSaveProjectForRun();
                // Save & Run returns the project file path; the solver runs in
                // the directory that holds it, never with the file as cwd.
                directory = savedPath !== undefined ? path.dirname(savedPath) : undefined;
            } finally {
                setIsSaving(false);
            }
        }
        return directory;
    };

    /** Run queued cases one at a time through the same generate/run/collect path. */
    const drainQueue = async (): Promise<void> => {
        if (queueRunningRef.current) {
            return;
        }
        queueRunningRef.current = true;
        try {
            for (;;) {
                if (queuePausedRef.current) {
                    break;
                }
                const active = nextQueued(queueRef.current);
                if (active === undefined) {
                    break;
                }
                commitQueue(updateRun(queueRef.current, active.id, { state: 'running', startedAt: Date.now(), error: null }));
                let outcome: FestimRunCaseResult;
                try {
                    outcome = await runCase({ directory: active.directory, runState: active.baseState, label: active.label });
                } catch (error) {
                    outcome = { outcome: 'failed', error: error instanceof Error ? error.message : String(error) };
                }
                const patch: QueuedRunPatch = { state: outcome.outcome, finishedAt: Date.now() };
                if (outcome.error !== undefined) {
                    patch.error = outcome.error;
                }
                commitQueue(updateRun(queueRef.current, active.id, patch));
            }
        } finally {
            queueRunningRef.current = false;
        }
    };
    startQueueRef.current = (): void => {
        if (queueRunningRef.current || queuePausedRef.current || !hasPendingRuns(queueRef.current)) {
            return;
        }
        void drainQueue();
    };

    /** Add the current case to the queue and start/pause the sequential runner as needed. */
    const enqueueCurrentRun = async (): Promise<void> => {
        if (isSaving) {
            return;
        }
        if (runGuards.refused !== undefined) {
            props.messageService.warn(runGuards.refused, { timeout: 6000 });
            return;
        }
        if (!environmentReady) {
            props.messageService.warn(environmentStatus.error ?? 'Select a Python environment with FESTIM and DOLFINx before running.', {
                timeout: 5000
            });
            return;
        }
        if (pendingRunCount(queueRef.current) >= FESTIM_MAX_QUEUED_RUNS) {
            props.messageService.warn(
                `The queue already holds ${FESTIM_MAX_QUEUED_RUNS} pending runs. Wait for one to finish or clear completed rows.`,
                { timeout: 5000 }
            );
            return;
        }
        const directory = await ensureRunDirectory();
        if (directory === undefined) {
            return;
        }
        const plan = queuePlanName.trim().length > 0 ? queuePlanName.trim() : 'Run queue';
        const planCount = queueRef.current.filter((entry) => (entry.plan ?? 'Run queue') === plan).length;
        const row: QueuedRun = {
            id: `queue-${Date.now()}-${++queueIdRef.current}`,
            label: `${plan} ${planCount + 1}`,
            state: 'queued',
            baseState: JSON.parse(JSON.stringify(stateRef.current)) as FestimState,
            directory,
            plan,
            enqueuedAt: Date.now()
        };
        commitQueue(enqueueRun(queueRef.current, row));
        setQueuePausedState(false);
        if (!isRunning) {
            startQueueRef.current();
        }
    };

    /** Resume or start the pending queue rows. */
    const runQueue = (): void => {
        setQueuePausedState(false);
        startQueueRef.current();
    };

    /** Remove one waiting row before it runs. */
    const removeQueuedRow = (id: string): void => {
        commitQueue(cancelQueuedRun(queueRef.current, id, { at: Date.now(), error: 'Removed before running.' }));
    };

    /** Remove every finished row, keeping pending work. */
    const clearQueueCompleted = (): void => {
        commitQueue(clearCompletedRuns(queueRef.current));
    };

    /** Scalar paths offered by the sweep dialog for this case. */
    const sweepPathDescriptors = React.useMemo(() => listSweepPaths(state), [state]);

    /** Open the scalar sweep sheet seeded from the first available path. */
    const openSweepDialog = (): void => {
        const descriptor = sweepPathDescriptors[0];
        if (descriptor === undefined) {
            props.messageService.warn(
                'No scalar sweep path is available. Set a constant transient final time, a constant atol/rtol, a constant temperature, or a constant boundary-condition value first.',
                { timeout: 6000 }
            );
            return;
        }
        setSweepPath(descriptor.path);
        setSweepPlanName(`${descriptor.label} sweep`);
        setSweepValues([descriptor.current !== undefined ? formatSweepValue(descriptor.current) : '']);
        setSweepLabels(undefined);
        setSweepError(undefined);
        setSweepOpen(true);
    };

    /** Replace the sweep values with the new path's current value. */
    const changeSweepPath = (value: string): void => {
        const descriptor = sweepPathDescriptors.find((entry) => sweepPathKey(entry.path) === value);
        if (descriptor === undefined) {
            return;
        }
        setSweepPath(descriptor.path);
        setSweepPlanName(`${descriptor.label} sweep`);
        setSweepValues([descriptor.current !== undefined ? formatSweepValue(descriptor.current) : '']);
        setSweepLabels(undefined);
        setSweepError(undefined);
    };

    const updateSweepValue = (index: number, text: string): void => {
        setSweepValues((current) => current.map((value, valueIndex) => (valueIndex === index ? text : value)));
        setSweepLabels(undefined);
        setSweepError(undefined);
    };

    const addSweepValue = (): void => {
        setSweepValues((current) => (current.length >= FESTIM_MAX_SWEEP_RUNS ? current : [...current, '']));
        setSweepLabels(undefined);
        setSweepError(undefined);
    };

    const removeSweepValue = (index: number): void => {
        setSweepValues((current) => (current.length <= 1 ? [''] : current.filter((_, valueIndex) => valueIndex !== index)));
        setSweepLabels(undefined);
        setSweepError(undefined);
    };

    const sweepPlan = React.useMemo<FestimSweepPlan | undefined>(() => {
        if (!sweepOpen || sweepPath === undefined) {
            return undefined;
        }
        const built = buildFestimSweepPlan(state, { path: sweepPath, values: sweepValues, name: sweepPlanName });
        if (sweepLabels === undefined || sweepLabels.length !== built.runs.length) {
            return built;
        }
        return {
            ...built,
            runs: built.runs.map((run, index) => ({
                ...run,
                label: sweepLabels[index]?.trim() || run.label
            }))
        };
    }, [sweepOpen, state, sweepPath, sweepValues, sweepLabels, sweepPlanName]);

    /** Enqueue the previewed sweep; each run owns a folder under `sweep-runs/`. */
    const enqueueSweep = async (): Promise<void> => {
        if (sweepPlan === undefined || sweepPlan.errors.length > 0 || sweepPlan.runs.length === 0 || isSaving) {
            return;
        }
        if (runGuards.refused !== undefined) {
            props.messageService.warn(runGuards.refused, { timeout: 6000 });
            return;
        }
        if (!environmentReady) {
            props.messageService.warn(environmentStatus.error ?? 'Select a Python environment with FESTIM and DOLFINx before running.', {
                timeout: 5000
            });
            return;
        }
        const available = FESTIM_MAX_QUEUED_RUNS - pendingRunCount(queueRef.current);
        if (sweepPlan.runs.length > available) {
            setSweepError(
                `The queue has ${available} open slot${available === 1 ? '' : 's'} and this sweep needs ${sweepPlan.runs.length}. Wait for a run, clear completed rows, or reduce the values.`
            );
            return;
        }
        const directory = await ensureRunDirectory();
        if (directory === undefined) {
            return;
        }
        const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
        const planDirectory = path.join(directory, 'sweep-runs', `${sweepDirectorySlug(sweepPlan.name)}-${stamp}`);
        const now = Date.now();
        const rows: QueuedRun[] = sweepPlan.runs.map((run) => ({
            id: `sweep-${now}-${++queueIdRef.current}`,
            label: run.label,
            state: 'queued',
            baseState: absolutizeSweepInputPaths(run.state, directory),
            directory: path.join(planDirectory, run.directoryName),
            plan: sweepPlan.name,
            enqueuedAt: now
        }));
        commitQueue(enqueueRuns(queueRef.current, rows));
        setSweepError(undefined);
        setSweepOpen(false);
        setQueuePausedState(false);
        if (!isRunning) {
            startQueueRef.current();
        }
    };

    /** Save an unsaved project, then run the case or enqueue it when a queue is active. */
    const saveAndRun = async (): Promise<void> => {
        if (isRunning || isSaving) {
            return;
        }
        if (hasPendingRuns(queueRef.current)) {
            await enqueueCurrentRun();
            return;
        }
        if (runGuards.refused !== undefined) {
            props.messageService.warn(runGuards.refused, { timeout: 6000 });
            return;
        }
        if (!environmentReady) {
            props.messageService.warn(environmentStatus.error ?? 'Select a Python environment with FESTIM and DOLFINx before running.', {
                timeout: 5000
            });
            return;
        }
        const directory = await ensureRunDirectory();
        if (directory === undefined) {
            return;
        }
        await runCase({ directory });
    };

    /** Reveal Results with a plan's run configuration and optional sweep values; never starts it. */
    const showRunPlan = (plan: FestimRunPlanDisplay): void => {
        const current = stateRef.current;
        const currentConfig = normalizeFestimRunConfig(current.run);
        const processes = plan.processes ?? currentConfig.processes ?? 1;
        const hosts = plan.hosts !== undefined ? normalizeFestimHosts(plan.hosts) : (currentConfig.hosts ?? []);
        const next = JSON.parse(JSON.stringify(current)) as FestimState;
        next.run = normalizeFestimRunConfig({ processes, hosts });
        if (JSON.stringify(next.run) !== JSON.stringify(current.run)) {
            props.onChange(next);
        }
        setHostsText((next.run?.hosts ?? []).join(', '));
        if (plan.label !== undefined && plan.label.trim().length > 0) {
            setQueuePlanName(plan.label.trim());
        }
        if (plan.sweep === undefined) {
            return;
        }
        const sweepPath = toFestimSweepPath(plan.sweep.path, plan.sweep.targetId);
        if (sweepPath === undefined) {
            props.messageService.warn('Pick a boundary condition before sweeping it.', { timeout: 5000 });
            return;
        }
        setSweepPath(sweepPath);
        setSweepPlanName(plan.sweep.name ?? `${describeSweepPath(next, sweepPath)} sweep`);
        setSweepValues(plan.sweep.values.map(formatSweepValue));
        setSweepLabels(plan.sweep.labels !== undefined ? [...plan.sweep.labels] : undefined);
        setSweepError(undefined);
        setSweepOpen(true);
    };

    /**
     * Re-check and enqueue a reviewed plan through the existing sequential
     * queue. The runtime state is the source of truth; a refused guard,
     * environment, save, or queue limit returns before anything is enqueued.
     */
    const applyRunPlan = async (plan: FestimRunPlanExecution): Promise<FestimRunPlanExecutionResult> => {
        if (isSaving) {
            return { started: false, message: 'Wait for the current project save to finish; nothing was queued.' };
        }
        const current = stateRef.current;
        const currentConfig = normalizeFestimRunConfig(current.run);
        const hosts = plan.hosts !== undefined ? normalizeFestimHosts(plan.hosts) : (currentConfig.hosts ?? []);
        const plannedState = JSON.parse(JSON.stringify(current)) as FestimState;
        plannedState.run = normalizeFestimRunConfig({ processes: plan.processes, hosts });
        const plannedRun = plannedState.run;
        const guards = checkParallelGuards(plannedState, plannedRun);
        if (guards.refused !== undefined) {
            return { started: false, message: guards.refused };
        }
        const status = props.environmentService.getStatus();
        if (!status.ready || status.checking === true) {
            return {
                started: false,
                message: status.error ?? 'Select a Python environment with FESTIM and DOLFINx before running; nothing was queued.'
            };
        }
        if (props.projectDirectory === undefined && plan.save !== true) {
            return { started: false, message: 'Save the project before running; nothing was queued.' };
        }

        let sweepPlan: FestimSweepPlan | undefined;
        let sweepPath: FestimSweepPath | undefined;
        if (plan.sweep !== undefined) {
            sweepPath = toFestimSweepPath(plan.sweep.path, plan.sweep.targetId);
            if (sweepPath === undefined) {
                return { started: false, message: 'Pick a boundary condition before sweeping it; nothing was queued.' };
            }
            sweepPlan = buildFestimSweepPlan(plannedState, {
                path: sweepPath,
                values: plan.sweep.values,
                name: plan.sweep.name
            });
            if (sweepPlan.errors.length > 0 || sweepPlan.runs.length === 0) {
                return { started: false, message: sweepPlan.errors[0] ?? 'The sweep has no runnable values.' };
            }
            const available = FESTIM_MAX_QUEUED_RUNS - pendingRunCount(queueRef.current);
            if (sweepPlan.runs.length > available) {
                return {
                    started: false,
                    message: `The queue has ${available} open slot${available === 1 ? '' : 's'} and this sweep needs ${sweepPlan.runs.length}. Nothing was queued.`
                };
            }
        } else if (pendingRunCount(queueRef.current) >= FESTIM_MAX_QUEUED_RUNS) {
            return {
                started: false,
                message: `The queue already holds ${FESTIM_MAX_QUEUED_RUNS} pending runs. Nothing was queued.`
            };
        }

        if (JSON.stringify(plannedState.run) !== JSON.stringify(current.run)) {
            props.onChange(plannedState);
        }
        setHostsText((plannedState.run?.hosts ?? []).join(', '));

        /** Restore only the run-config slice when a later step refuses before launch. */
        const rollbackRunConfig = (): void => {
            const latest = stateRef.current;
            if (JSON.stringify(latest.run) !== JSON.stringify(plannedState.run)) {
                return;
            }
            const restored = JSON.parse(JSON.stringify(latest)) as FestimState;
            restored.run = current.run;
            props.onChange(restored);
            setHostsText((current.run?.hosts ?? []).join(', '));
        };

        let directory: string | undefined;
        let savedPath: string | undefined;
        if (plan.save === true) {
            setIsSaving(true);
            try {
                savedPath = await props.onSaveProjectForRun();
            } finally {
                setIsSaving(false);
            }
            if (savedPath === undefined) {
                rollbackRunConfig();
                return { started: false, message: 'The project was not saved; nothing was queued.' };
            }
            directory = path.dirname(savedPath);
        } else {
            directory = await ensureRunDirectory();
            if (directory === undefined) {
                rollbackRunConfig();
                return { started: false, message: 'The run needs a saved project working directory; nothing was queued.' };
            }
        }

        if (sweepPlan !== undefined) {
            const plannedSweep = sweepPlan;
            const runDirectory = directory;
            const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
            const planDirectory = path.join(runDirectory, 'sweep-runs', `${sweepDirectorySlug(plannedSweep.name)}-${stamp}`);
            const now = Date.now();
            const rows: QueuedRun[] = plannedSweep.runs.map((run, index) => ({
                id: `sweep-${now}-${++queueIdRef.current}`,
                label: plan.sweep?.labels?.[index] ?? run.label,
                state: 'queued',
                baseState: absolutizeSweepInputPaths(run.state, runDirectory),
                directory: path.join(planDirectory, run.directoryName),
                plan: plannedSweep.name,
                enqueuedAt: now
            }));
            const nextQueue = enqueueRuns(queueRef.current, rows);
            if (nextQueue.length === queueRef.current.length) {
                return { started: false, message: 'The queue did not accept the sweep rows; nothing was queued.' };
            }
            commitQueue(nextQueue);
            setQueuePausedState(false);
            if (jobIdRef.current === undefined) {
                startQueueRef.current();
            }
            return {
                started: true,
                runId: rows[0]?.id,
                queueLength: queueRef.current.length,
                sweep: {
                    name: plannedSweep.name,
                    runIds: rows.map((row) => row.id),
                    directory: planDirectory
                },
                ...(savedPath !== undefined ? { casePath: savedPath } : {})
            };
        }

        const label = plan.label?.trim() || 'Run plan';
        const now = Date.now();
        const row: QueuedRun = {
            id: `queue-${now}-${++queueIdRef.current}`,
            label,
            state: 'queued',
            baseState: JSON.parse(JSON.stringify(plannedState)) as FestimState,
            directory,
            plan: label,
            enqueuedAt: now
        };
        const nextQueue = enqueueRun(queueRef.current, row);
        if (nextQueue.length === queueRef.current.length) {
            return { started: false, message: 'The queue did not accept the run row; nothing was queued.' };
        }
        commitQueue(nextQueue);
        setQueuePausedState(false);
        if (jobIdRef.current === undefined) {
            startQueueRef.current();
        }
        return {
            started: true,
            runId: row.id,
            queueLength: queueRef.current.length,
            ...(savedPath !== undefined ? { casePath: savedPath } : {})
        };
    };

    /** Run backend validation and render the findings inline. */
    const validateCase = async (): Promise<void> => {
        setIsValidating(true);
        setValidationError(undefined);
        try {
            const result = await props.frontendService.validate({ state, level: 'standard' });
            setValidation(result);
            if (result.valid) {
                props.messageService.info(`Validation passed: ${result.summary.warnings} warnings, ${result.summary.info} info`, {
                    timeout: 4000
                });
            } else {
                props.messageService.warn(`Validation found ${result.summary.errors} errors and ${result.summary.warnings} warnings.`, {
                    timeout: 4000
                });
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            setValidation(undefined);
            setValidationError(message);
            props.messageService.error(`Validation failed to run: ${message}`);
        } finally {
            setIsValidating(false);
        }
    };

    const stopCase = async (): Promise<void> => {
        const activeJobId = jobIdRef.current;
        if (activeJobId === undefined) {
            return;
        }
        // Stopping a run also pauses the queue so the next case does not start
        // behind the user's back; Run queue resumes the remaining rows.
        if (hasPendingRuns(queueRef.current)) {
            setQueuePausedState(true);
        }
        try {
            const cancelled = await props.frontendService.cancelJob({ jobId: activeJobId });
            if (!cancelled) {
                props.messageService.warn('The FESTIM job is no longer running.', { timeout: 3000 });
            }
        } catch (error) {
            props.messageService.error(error instanceof Error ? error.message : String(error));
        }
    };

    /** Open the Nuke Core environment picker and refresh the card after a switch. */
    const changeEnvironment = async (): Promise<void> => {
        setEnvironmentBusy(true);
        try {
            await props.environmentService.selectEnvironment();
        } finally {
            setEnvironmentBusy(false);
        }
    };

    /** Run the shared missing-package install flow. */
    const installPackages = async (): Promise<void> => {
        setEnvironmentBusy(true);
        try {
            await props.environmentService.ensurePackages();
        } finally {
            setEnvironmentBusy(false);
        }
    };

    const copyModelPy = async (): Promise<void> => {
        try {
            await navigator.clipboard.writeText(modelPy);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
        } catch {
            props.messageService.error('Copy failed; select the script text manually.');
        }
    };

    const downloadModelPy = (): void => {
        const blob = new Blob([modelPy], { type: 'text/x-python' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'model.py';
        anchor.click();
        URL.revokeObjectURL(url);
    };

    /** Jump to Exports to author the missing conservation term. */
    const openExportsTab = (): void => {
        props.onJumpToTab?.('exports');
    };

    /** Write the portable Markdown or JSON report beside the saved project. */
    const exportRunReport = async (format: 'markdown' | 'json'): Promise<void> => {
        if (props.projectDirectory === undefined) {
            props.messageService.warn('Save the project before exporting a report; the report is written beside the .nuke-festim file.', {
                timeout: 6000
            });
            return;
        }
        if (reportBusy !== undefined || isRunning || isSaving) {
            return;
        }
        setReportBusy(format);
        try {
            const environment =
                environmentStatus.environment !== undefined
                    ? {
                          ...(environmentStatus.environment.name !== undefined ? { name: environmentStatus.environment.name } : {}),
                          ...(environmentStatus.environment.type !== undefined ? { type: environmentStatus.environment.type } : {}),
                          ...(environmentStatus.environment.version !== undefined
                              ? { version: environmentStatus.environment.version }
                              : {}),
                          ...(environmentStatus.versions !== undefined ? { versions: environmentStatus.versions } : {})
                      }
                    : environmentStatus.versions !== undefined
                      ? { versions: environmentStatus.versions }
                      : undefined;
            const report = buildFestimRunReport({
                state,
                generatedAt: new Date().toISOString(),
                ...(environment !== undefined ? { environment } : {}),
                validation: validation ?? localValidationResult,
                validationSource: validation !== undefined ? 'backend' : 'local',
                ...(lastRunInfo !== undefined ? { run: lastRunInfo } : {}),
                exports: exportSummaryRows,
                ...(baselineRun !== undefined && candidateRun !== undefined && baselineRun.id !== candidateRun.id
                    ? { comparison: { baseline: baselineRun, candidate: candidateRun, rows: comparisonRows } }
                    : {}),
                conservation,
                artifacts: outputFiles,
                ...(activeRunEntryId !== undefined ? { derivedSeries } : {}),
                logTail
            });
            const fileName = format === 'markdown' ? report.markdownFileName : report.jsonFileName;
            const content = format === 'markdown' ? report.markdown : `${JSON.stringify(report.json, null, 2)}\n`;
            const target = new URI(path.join(props.projectDirectory, fileName));
            await props.fileService.writeFile(target, BinaryBuffer.fromString(content));
            props.messageService.info(`Wrote ${fileName} beside the project.`, { timeout: 5000 });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            props.messageService.error(`Could not write the run report: ${message}`);
        } finally {
            setReportBusy(undefined);
        }
    };

    const clearConsole = (): void => {
        setLogTail('');
        setLogFilter('');
        setAutoScroll(true);
        setHighlightedErrorLine(undefined);
    };

    const tabLabel = (tabId: string | undefined): string => FESTIM_DASHBOARD_TABS.find((tab) => tab.id === tabId)?.label ?? tabId ?? '';

    /** Prefer the focus-aware callback; keep the plain tab jump for older hosts. */
    const navigateToTarget = (target: FestimFindingTarget): void => {
        if (props.onNavigateToFinding !== undefined) {
            props.onNavigateToFinding(target);
        } else {
            props.onJumpToTab?.(target.tabId);
        }
    };

    /** Open the review sheet and remember the trigger for focus return. */
    const openRunReview = (): void => {
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        runReviewReturnFocusRef.current = active instanceof HTMLElement ? active : undefined;
        setRunReviewOpen(true);
    };

    /** Close the review sheet; navigation closes skip focus return so the finding focus wins. */
    const closeRunReview = (restoreFocus: boolean): void => {
        setRunReviewOpen(false);
        const trigger = runReviewReturnFocusRef.current;
        runReviewReturnFocusRef.current = undefined;
        if (!restoreFocus || trigger === undefined) {
            return;
        }
        window.requestAnimationFrame(() => {
            if (trigger.isConnected) {
                trigger.focus();
            }
        });
    };

    /** Close first so the owning card is visible; the finding navigation then focuses it. */
    const fixFromRunReview = (target: FestimFindingTarget): void => {
        closeRunReview(false);
        navigateToTarget(target);
    };

    /** Read-only finding explanation, run summary, or run comparison dialog. */
    const openAiInsight = async (
        kind: FestimAiInsightKind,
        load: () => Promise<NukeCapabilityResult>,
        finding?: FestimReviewFinding
    ): Promise<void> => {
        setAiInsight({ kind, loading: true, ...(finding !== undefined ? { finding } : {}) });
        try {
            const result = await load();
            setAiInsight({ kind, loading: false, result, ...(finding !== undefined ? { finding } : {}) });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            setAiInsight({ kind, loading: false, error: message, ...(finding !== undefined ? { finding } : {}) });
        }
    };

    const explainFinding = (finding: FestimReviewFinding): void => {
        void openAiInsight('explain', () => props.aiReviewService.explainFinding(finding), finding);
    };

    const summarizeRecordedRun = (): void => {
        void openAiInsight('run-summary', () => props.aiReviewService.summarizeRun({ runId: candidateRun?.id }));
    };

    const compareRecordedRuns = (): void => {
        void openAiInsight('run-comparison', () =>
            props.aiReviewService.compareRuns({ baselineRunId: baselineRun?.id, candidateRunId: candidateRun?.id })
        );
    };

    /** Open the NukeAI chat; the model previews the fix before the panel can apply it. */
    const fixFindingWithAi = async (finding: FestimReviewFinding): Promise<void> => {
        const result = await props.aiReviewService.askFindingFix(finding);
        if (!result.ok) {
            props.messageService.warn(result.message ?? 'NukeAI could not open the finding-fix chat.');
        }
    };

    /** Execute one resolved read-only prompt action through the neutral chat bridge. */
    const executeAskAi = async (action: NukeAskAiActionLike): Promise<void> => {
        const result = await props.aiReviewService.executeAskAiAction(action.id);
        if (!result.ok) {
            props.messageService.warn(result.message ?? 'NukeAI could not open the action.');
        }
    };

    /** Close the explanation and hand the same finding to the Fix with AI chat. */
    const fixFindingFromInsight = (): void => {
        const finding = aiInsight?.finding;
        setAiInsight(undefined);
        if (finding !== undefined) {
            void fixFindingWithAi(finding);
        }
    };

    const explainFromRunReview = (finding: FestimValidationIssue): void => {
        closeRunReview(false);
        explainFinding(finding);
    };

    const fixWithAiFromRunReview = (finding: FestimValidationIssue): void => {
        closeRunReview(false);
        void fixFindingWithAi(finding);
    };

    const canAskNukeAi = props.aiReviewService.canAskNukeAi();
    const canSummarizeRun = runHistory.length > 0 || outputFiles.length > 0 || logTail.trim().length > 0;
    const canCompareRuns = runHistory.length >= 2;

    /** The in-panel Save & Run opens the sheet when local schema errors exist. */
    const saveAndRunFromPanel = (): void => {
        if (localValidationErrorCount > 0) {
            openRunReview();
            return;
        }
        void saveAndRun();
    };

    const openFinding = (finding: FestimValidationIssue, index: number): void => {
        setFindingCursor(index);
        navigateToTarget(findingTarget(finding));
    };

    const stepFinding = (delta: number): void => {
        if (orderedValidationIssues.length === 0) {
            return;
        }
        const next =
            activeFindingIndex === undefined
                ? delta > 0
                    ? 0
                    : orderedValidationIssues.length - 1
                : Math.max(0, Math.min(orderedValidationIssues.length - 1, activeFindingIndex + delta));
        const finding = orderedValidationIssues[next];
        if (finding === undefined) {
            return;
        }
        setFindingCursor(next);
        navigateToTarget(findingTarget(finding));
    };

    const findingPositionLabel =
        orderedValidationIssues.length === 0
            ? 'No findings'
            : activeFindingIndex === undefined
              ? 'Fix next issue'
              : `Fix ${orderedValidationIssues[activeFindingIndex]?.severity ?? 'issue'} ${activeFindingIndex + 1} of ${
                    orderedValidationIssues.length
                }`;

    const canNavigateFindings = props.onNavigateToFinding !== undefined || props.onJumpToTab !== undefined;
    const firstMissingTarget =
        firstMissing !== undefined && canNavigateFindings ? checklistTarget(firstMissing, localValidationIssues) : undefined;

    const queueActive = hasPendingRuns(queue);
    const queueHasRunningRow = runningRun(queue) !== undefined;
    const canRunQueue = !isRunning && queue.some((row) => row.state === 'queued');
    const canClearCompleted = queue.some((row) => !isPendingQueuedRun(row));
    const canAddCurrentToQueue =
        !isSaving &&
        environmentReady &&
        runGuards.refused === undefined &&
        pendingRunCount(queue) < FESTIM_MAX_QUEUED_RUNS &&
        (!isRunning || queueHasRunningRow);
    const queuePausedHint = queuePaused && !isRunning && queue.some((row) => row.state === 'queued');
    const monitorProcessCount = activeRunProcessesRef.current ?? runConfig.processes ?? 1;
    const processLabel = monitorProcessCount === 1 ? 'Serial (1)' : `${monitorProcessCount} MPI`;
    const monitorPhase = formatRunPhase(runPhase, isValidating);
    const monitorPhaseKind: FestimRunPhase | 'validating' = runPhase === 'idle' && isValidating ? 'validating' : runPhase;
    const nonlinearLabel =
        runProgress.sns === 'converged'
            ? 'Converged'
            : runProgress.sns === 'diverged'
              ? 'Diverged'
              : runProgress.sns === 'running' && isRunning
                ? 'Running'
                : '';
    const elapsedForMonitor =
        runProgress.elapsedSeconds !== undefined ? runProgress.elapsedSeconds : runStartedAtRef.current > 0 ? elapsedSeconds : undefined;
    const runButtonLabel = isSaving
        ? 'Saving...'
        : isRunning
          ? 'Running...'
          : queueActive
            ? 'Queue Run'
            : props.projectDirectory === undefined
              ? 'Save & Run'
              : 'Run Simulation';
    const meshKind = state.mesh[0]?.kind;
    const nukeAiGroups = buildFestimNukeAiGroups(props.contextActions, props.commands);

    // Keep the latest closures available to the dashboard tab-bar toolbar
    // without re-registering the imperative handle on every render.
    const toolbarActionsRef = React.useRef<ResultsTabHandle>({
        saveAndRun: async () => undefined,
        stop: async () => undefined,
        validate: async () => undefined,
        showRunPlan: () => undefined,
        applyRunPlan: async () => ({ started: false, message: 'The Results tab is not ready.' })
    });
    toolbarActionsRef.current = {
        saveAndRun,
        stop: stopCase,
        validate: validateCase,
        showRunPlan,
        applyRunPlan
    };
    React.useImperativeHandle(
        ref,
        () => ({
            saveAndRun: () => toolbarActionsRef.current.saveAndRun(),
            stop: () => toolbarActionsRef.current.stop(),
            validate: () => toolbarActionsRef.current.validate(),
            showRunPlan: (plan) => toolbarActionsRef.current.showRunPlan(plan),
            applyRunPlan: (plan) => toolbarActionsRef.current.applyRunPlan(plan)
        }),
        []
    );

    return (
        <div className="festim-tab-pane">
            <FestimGuide
                icon="rocket"
                title="How to run a simulation"
                steps={[
                    'Validate the case, then fix any error findings shown below.',
                    'Save & Run writes the project and model.py, then launches the solver (1 MPI process by default).',
                    'Set Processes above 1 for mpirun -np N; review the parallel hazards before running.',
                    'Watch the run log and inspect the Export summary and CSV chart when the run completes.',
                    'To continue from a written checkpoint, use Restart from checkpoint…; it opens a new unsaved case and never runs automatically.'
                ]}
            >
                FESTIM runs locally in the selected Python environment. This tab owns the run, validation, log, and results chart; authoring
                stays in the physics tabs.
            </FestimGuide>
            <NukePanel title="Environment">
                <div className="festim-environment-card">
                    <div className="festim-environment-main">
                        {environmentStatus.checking === true ? (
                            <span className="status-running" role="status">
                                <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                                Checking environment…
                            </span>
                        ) : (
                            <span className={`readiness-pill ${environmentStatus.ready ? 'ready' : 'not-ready'}`} role="status">
                                <i
                                    className={`codicon codicon-${environmentStatus.ready ? 'pass-filled' : 'warning'}`}
                                    aria-hidden="true"
                                />
                                {environmentStatus.ready
                                    ? 'FESTIM environment ready'
                                    : environmentStatus.environment
                                      ? 'Environment needs packages'
                                      : 'No Python environment selected'}
                            </span>
                        )}
                        <p className="festim-hint">
                            {environmentStatus.environment !== undefined ? (
                                <>
                                    <strong>{environmentStatus.environment.name}</strong> · {environmentStatus.environment.type}
                                    {environmentStatus.environment.version !== undefined && ` ${environmentStatus.environment.version}`}
                                    {environmentStatus.versions?.['festim'] !== undefined &&
                                        ` · FESTIM ${environmentStatus.versions['festim']}`}
                                    {environmentStatus.versions?.['dolfinx'] !== undefined &&
                                        ` · DOLFINx ${environmentStatus.versions['dolfinx']}`}
                                    <br />
                                    <code>{environmentStatus.pythonCommand}</code>
                                </>
                            ) : (
                                'Select the Nuke Core Python environment used to generate and run FESTIM cases.'
                            )}
                        </p>
                        {environmentStatus.missingPackages.length > 0 && (
                            <p className="festim-warning" role="status">
                                Missing packages: {environmentStatus.missingPackages.join(', ')}. Install them or choose another
                                environment.
                            </p>
                        )}
                        {environmentStatus.error !== undefined && !environmentStatus.ready && (
                            <p className="festim-warning" role="alert">
                                {environmentStatus.error}
                            </p>
                        )}
                    </div>
                    <div className="festim-inline-controls festim-environment-actions">
                        <Tooltip content="Pick the Nuke Core Python environment used by FESTIM." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={() => void changeEnvironment()}
                                disabled={environmentBusy}
                            >
                                <i className="codicon codicon-settings-gear" aria-hidden="true" />
                                <span className="festim-action-label">Change environment</span>
                            </button>
                        </Tooltip>
                        <Tooltip content="Install missing FESTIM and FEniCSx packages in the selected environment." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={() => void installPackages()}
                                disabled={
                                    environmentBusy ||
                                    environmentStatus.checking === true ||
                                    environmentStatus.environment === undefined ||
                                    environmentStatus.missingPackages.length === 0
                                }
                            >
                                <i className="codicon codicon-cloud-download" aria-hidden="true" />
                                <span className="festim-action-label">Install packages</span>
                            </button>
                        </Tooltip>
                    </div>
                </div>
            </NukePanel>
            <NukeSection
                className="readiness-card"
                title={
                    <div className="readiness-title-row">
                        <button
                            type="button"
                            className="section-toggle"
                            aria-expanded={!checklistCollapsed}
                            onClick={() => setChecklistCollapsedOverride(!checklistCollapsed)}
                        >
                            <i className={`codicon codicon-chevron-${checklistCollapsed ? 'right' : 'down'}`} aria-hidden="true" />
                            Setup Checklist
                        </button>
                        <span className="count-badge">
                            {configuredCount} / {checklist.length} configured
                        </span>
                        {isRunning ? (
                            <span className="status-running" role="status">
                                <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                                Running — elapsed {formatElapsed(elapsedSeconds)}
                            </span>
                        ) : isValidating ? (
                            <span className="status-running" role="status">
                                <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                                Validating…
                            </span>
                        ) : validation !== undefined && !validation.valid ? (
                            <span className="readiness-pill not-ready">
                                <i className="codicon codicon-error" aria-hidden="true" /> Validation failed
                            </span>
                        ) : environmentStatus.checking === true ? (
                            <span className="status-running" role="status">
                                <i className="codicon codicon-sync codicon-spin" aria-hidden="true" /> Checking environment…
                            </span>
                        ) : !environmentStatus.ready ? (
                            <span className="readiness-pill not-ready">
                                <i className="codicon codicon-warning" aria-hidden="true" /> Environment not ready
                            </span>
                        ) : validation?.valid ? (
                            <span className="readiness-pill ready">
                                <i className="codicon codicon-check" aria-hidden="true" /> Validation passed
                            </span>
                        ) : readiness.ready ? (
                            <span className="readiness-pill ready">
                                <i className="codicon codicon-check" aria-hidden="true" /> Ready to run
                            </span>
                        ) : (
                            <span className="readiness-pill not-ready">
                                <i className="codicon codicon-warning" aria-hidden="true" /> Not ready — missing:{' '}
                                {readiness.missing.join(', ')}
                            </span>
                        )}
                    </div>
                }
            >
                {!checklistCollapsed && (
                    <div className="checklist-chips">
                        {checklist.map((item) => {
                            const target = checklistTarget(item, localValidationIssues);
                            return (
                                <span key={item.id} className={`checklist-chip ${item.done ? 'done' : 'missing'}`}>
                                    <i className={`codicon codicon-${item.done ? 'check' : 'circle-outline'}`} aria-hidden="true" />
                                    {item.label}
                                    {item.detail !== undefined && <em>{item.detail}</em>}
                                    {!item.done && item.fixAction !== undefined && canNavigateFindings && (
                                        <Tooltip
                                            content={`Open the ${tabLabel(target.tabId)} tab${
                                                target.focusPath !== undefined ? ' and focus the first field' : ''
                                            }`}
                                            position="bottom"
                                        >
                                            <button
                                                type="button"
                                                className="theia-button secondary small jump-to-fix"
                                                onClick={() => navigateToTarget(target)}
                                            >
                                                Fix
                                            </button>
                                        </Tooltip>
                                    )}
                                </span>
                            );
                        })}
                    </div>
                )}
                {!checklistCollapsed && firstMissing !== undefined && (
                    <div className="first-missing">
                        <i className="codicon codicon-warning" aria-hidden="true" />
                        <span>
                            First missing: <strong>{firstMissing.label}</strong> ({firstMissing.detail ?? 'Not configured'}).{' '}
                            {MISSING_HINT[firstMissing.id] ?? ''}
                        </span>
                        {firstMissingTarget !== undefined && (
                            <Tooltip
                                content={`Open the ${tabLabel(firstMissingTarget.tabId)} tab${
                                    firstMissingTarget.focusPath !== undefined ? ' and focus the first field' : ''
                                }`}
                                position="bottom"
                            >
                                <button
                                    type="button"
                                    className="theia-button secondary small"
                                    onClick={() => navigateToTarget(firstMissingTarget)}
                                >
                                    Go to {tabLabel(firstMissingTarget.tabId)}
                                </button>
                            </Tooltip>
                        )}
                    </div>
                )}
            </NukeSection>

            <NukePanel title="Run">
                <NukeSection title="Execution" icon="server-process">
                    <NukeFormRow
                        label="Processes"
                        hint="Local MPI ranks. 1 runs a plain Python launch; N > 1 wraps the run in mpirun -np N (maximum 128)."
                    >
                        <Tooltip content="Process count for this run. 1 keeps the serial path; N > 1 uses mpirun -np N." position="bottom">
                            <input
                                aria-label="Processes"
                                className="theia-input festim-number-input"
                                type="text"
                                inputMode="numeric"
                                value={String(runConfig.processes ?? 1)}
                                onChange={(event) => {
                                    const parsed = Number.parseInt(event.target.value, 10);
                                    if (Number.isFinite(parsed)) {
                                        updateRunConfig({ processes: Math.max(1, Math.min(128, parsed)) });
                                    }
                                }}
                            />
                        </Tooltip>
                    </NukeFormRow>
                    <details className="festim-hosts-disclosure">
                        <summary>
                            MPI hosts (optional)
                            {runConfig.hosts !== undefined && runConfig.hosts.length > 0 && (
                                <span className="festim-hint"> — {runConfig.hosts.join(', ')}</span>
                            )}
                        </summary>
                        <NukeFormRow
                            label="Hosts"
                            hint="Comma-separated host list passed as mpirun --host a,b. Hosts are trimmed and deduplicated; they apply only when Processes > 1."
                        >
                            <Tooltip content="Optional MPI host list, for example node1, node2." position="bottom">
                                <input
                                    aria-label="MPI hosts"
                                    className="theia-input festim-text-input"
                                    type="text"
                                    value={hostsText}
                                    placeholder="node1, node2"
                                    onChange={(event) => updateHosts(event.target.value)}
                                    onBlur={() => setHostsText((runConfig.hosts ?? []).join(', '))}
                                />
                            </Tooltip>
                        </NukeFormRow>
                    </details>
                    <p className="festim-hint festim-parallel-summary">
                        <strong>{parallelism}</strong>
                        {runConfig.hosts !== undefined && runConfig.hosts.length > 0 && ` · hosts ${runConfig.hosts.join(', ')}`}
                    </p>
                    {serialBanner !== undefined && <p className="festim-hint">{serialBanner}</p>}
                    {runGuards.refused !== undefined && (
                        <div className="festim-info-banner festim-run-failure" role="alert">
                            <i className="codicon codicon-error" aria-hidden="true" />
                            <div>
                                <strong>Parallel run blocked</strong>
                                <p>{runGuards.refused}</p>
                                <div className="festim-inline-controls">
                                    <button
                                        type="button"
                                        className="theia-button secondary festim-action-button"
                                        onClick={() => updateRunConfig({ processes: 1 })}
                                    >
                                        <span className="festim-action-label">Run serially</span>
                                    </button>
                                    {props.onJumpToTab !== undefined && (
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-action-button"
                                            onClick={() => props.onJumpToTab?.('manifolds')}
                                        >
                                            <span className="festim-action-label">Review manifolds</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}
                    {runGuards.warnings.map((warning) => {
                        const foldingNote = warning.toLowerCase().includes('duplicated rows');
                        return (
                            <p key={warning} className={foldingNote ? 'festim-hint' : 'festim-warning'}>
                                {foldingNote ? 'Per-rank CSV folding: ' : ''}
                                {warning}
                            </p>
                        );
                    })}
                </NukeSection>
                <NukeSection title="Run / stop" icon="play">
                    <p className="festim-hint">
                        Runs generate `model.py` then execute it locally. 1 MPI process by default; `N &gt; 1` uses `mpirun -np N` and the
                        parallel guards above. The backend enforces the same guards at launch.
                    </p>
                    <div className="summary-cards">
                        <div className="summary-card">
                            <span className="card-icon">
                                <i className="codicon codicon-symbol-structure" aria-hidden="true" />
                            </span>
                            <span className="card-value">
                                {meshKind === 'mesh1d' ? 'Mesh1D' : meshKind === 'xdmf' ? 'XDMF' : meshKind === 'dolfinx' ? 'DOLFINx' : '—'}
                            </span>
                            <span className="card-label">Mesh</span>
                        </div>
                        <div className="summary-card">
                            <span className="card-icon">
                                <i className="codicon codicon-festim-material" aria-hidden="true" />
                            </span>
                            <span className="card-value">{state.materials.length}</span>
                            <span className="card-label">Materials</span>
                        </div>
                        <div className="summary-card">
                            <span className="card-icon">
                                <i className="codicon codicon-festim-species" aria-hidden="true" />
                            </span>
                            <span className="card-value">{state.species.length}</span>
                            <span className="card-label">Species</span>
                        </div>
                        <div className="summary-card">
                            <span className="card-icon">
                                <i className="codicon codicon-festim-export" aria-hidden="true" />
                            </span>
                            <span className="card-value">{state.exports.length}</span>
                            <span className="card-label">Exports</span>
                        </div>
                    </div>
                    <div className="festim-run-actions" role="toolbar" aria-label="Run controls">
                        <Tooltip content="Validate the project without running the solver." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={() => void validateCase()}
                                disabled={isValidating || isRunning || isSaving}
                            >
                                <i className={`codicon codicon-${isValidating ? 'sync codicon-spin' : 'check-all'}`} aria-hidden="true" />
                                <span className="festim-action-label">{isValidating ? 'Validating...' : 'Validate'}</span>
                            </button>
                        </Tooltip>
                        <Tooltip
                            content="Review the environment, mesh, physics, parallel guards, exports, and validation before running."
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button festim-run-review-button"
                                onClick={openRunReview}
                                disabled={isRunning || isSaving}
                            >
                                <i className="codicon codicon-checklist" aria-hidden="true" />
                                <span className="festim-action-label">Review &amp; Run</span>
                            </button>
                        </Tooltip>
                        <Tooltip
                            content={
                                !environmentReady
                                    ? 'Select a Python environment with FESTIM and DOLFINx before running.'
                                    : runGuards.refused !== undefined
                                      ? 'Resolve the parallel hazard below (or run serially) before starting.'
                                      : localValidationErrorCount > 0
                                        ? `Review the ${localValidationErrorCount} validation error${
                                              localValidationErrorCount === 1 ? '' : 's'
                                          } before running.`
                                        : queueActive
                                          ? 'Queue the current case behind the pending runs.'
                                          : props.projectDirectory === undefined
                                            ? 'Save the project, then generate model.py and run the case.'
                                            : 'Generate model.py and run the case.'
                            }
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button primary festim-run-button"
                                onClick={saveAndRunFromPanel}
                                disabled={isRunning || isSaving || !environmentReady || runGuards.refused !== undefined}
                            >
                                <i className={`codicon codicon-${isSaving ? 'sync codicon-spin' : 'play'}`} aria-hidden="true" />
                                <span className="festim-action-label">{runButtonLabel}</span>
                            </button>
                        </Tooltip>
                        {isRunning && (
                            <Tooltip content="Stop the running job." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button"
                                    onClick={() => void stopCase()}
                                >
                                    <i className="codicon codicon-stop" aria-hidden="true" />
                                    <span className="festim-action-label">Stop</span>
                                </button>
                            </Tooltip>
                        )}
                        <Tooltip content="Download the current model.py preview as a standalone script." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={downloadModelPy}
                                disabled={isRunning || isSaving}
                            >
                                <i className="codicon codicon-cloud-download" aria-hidden="true" />
                                <span className="festim-action-label">Export model.py</span>
                            </button>
                        </Tooltip>
                        {props.projectDirectory === undefined && (
                            <Tooltip content="Save the project so runs write results beside it." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button"
                                    onClick={() => void props.onSaveProject()}
                                    disabled={isRunning || isSaving}
                                >
                                    <i className="codicon codicon-save" aria-hidden="true" />
                                    <span className="festim-action-label">Save project</span>
                                </button>
                            </Tooltip>
                        )}
                        <Tooltip
                            content="Create a new unsaved case from a checkpoint field. The current project and its file are left untouched."
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button festim-restart-button"
                                onClick={() => openRestartDialog()}
                                disabled={isRunning || isSaving}
                            >
                                <i className="codicon codicon-debug-restart" aria-hidden="true" />
                                <span className="festim-action-label">Restart from checkpoint…</span>
                            </button>
                        </Tooltip>
                        <Tooltip
                            content={
                                canOpenFit
                                    ? 'Fit numeric case parameters to a measured TDS series. Fitting never changes the active project; applying creates a new unsaved copy.'
                                    : 'Run the case first: fitting needs a CSV artifact from the run.'
                            }
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button festim-fit-button"
                                onClick={() => setFitOpen(true)}
                                disabled={isRunning || isSaving || !canOpenFit}
                            >
                                <i className="codicon codicon-graph-line" aria-hidden="true" />
                                <span className="festim-action-label">Fit…</span>
                            </button>
                        </Tooltip>
                    </div>
                    {nukeAiGroups.length > 0 && (
                        <div className="festim-nuke-ai-actions" role="group" aria-label="NukeAI actions">
                            {nukeAiGroups.map((group) => (
                                <div className="festim-nuke-ai-group" key={group.id}>
                                    <span className="festim-nuke-ai-label">
                                        <i className="codicon codicon-hubot" aria-hidden="true" />
                                        {group.label}
                                    </span>
                                    {group.actions.map((action) => (
                                        <Tooltip key={action.id} content={action.description ?? action.label} position="top">
                                            <button
                                                type="button"
                                                className="theia-button secondary festim-action-button"
                                                onClick={() => void props.commands.executeCommand(action.commandId)}
                                            >
                                                <span className="festim-action-label">{action.label}</span>
                                            </button>
                                        </Tooltip>
                                    ))}
                                </div>
                            ))}
                        </div>
                    )}
                    {askAiActions.length > 0 && (
                        <div className="festim-ai-ask-row">
                            <NukeAskAiMenu
                                actions={askAiMenuActions}
                                label="Ask AI about this case"
                                onExecute={(action) => void executeAskAi(action)}
                            />
                            {suggestedActions.length > 0 && (
                                <div className="festim-ai-suggestions" role="group" aria-label="Suggested AI actions">
                                    <span className="festim-ai-suggestions-label">Suggested next</span>
                                    {suggestedActions.map((suggestion) => (
                                        <NukeAskAiButton
                                            key={suggestion.action.id}
                                            action={suggestion.action}
                                            tooltip={suggestion.reason}
                                            className="festim-ai-suggestion"
                                            onExecute={(action) => void executeAskAi(action)}
                                        />
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                    {props.projectDirectory === undefined && (
                        <div className="festim-info-banner festim-run-hint">
                            <i className="codicon codicon-info" aria-hidden="true" />
                            <div>
                                <strong>Run needs a project file</strong>
                                <p>
                                    <strong>Save &amp; Run</strong> writes the <code>.nuke-festim</code> project, generates{' '}
                                    <code>model.py</code>, and runs it locally. The working directory follows the saved project file.
                                </p>
                            </div>
                        </div>
                    )}
                    {validationError !== undefined && (
                        <div className="festim-info-banner festim-validation-error" role="alert">
                            <i className="codicon codicon-error" aria-hidden="true" />
                            <div>
                                <strong>Validation could not run</strong>
                                <p>{validationError}</p>
                            </div>
                        </div>
                    )}
                    {validation !== undefined && (
                        <div className={`festim-validation-summary ${validation.valid ? 'valid' : 'invalid'}`} role="status">
                            <div className="festim-validation-head">
                                <i className={`codicon codicon-${validation.valid ? 'pass-filled' : 'error'}`} aria-hidden="true" />
                                <strong>{validation.valid ? 'Validation passed' : 'Validation failed'}</strong>
                                <span>
                                    {validation.summary.errors} errors · {validation.summary.warnings} warnings · {validation.summary.info}{' '}
                                    info
                                </span>
                            </div>
                            {orderedValidationIssues.length > 0 && (
                                <React.Fragment>
                                    <div className="festim-findings-nav">
                                        <span className="festim-findings-position">{findingPositionLabel}</span>
                                        {canNavigateFindings && (
                                            <div className="festim-inline-controls">
                                                <Tooltip content="Previous validation finding" position="bottom">
                                                    <button
                                                        type="button"
                                                        className="theia-button secondary small"
                                                        onClick={() => stepFinding(-1)}
                                                        disabled={activeFindingIndex === 0}
                                                    >
                                                        Previous issue
                                                    </button>
                                                </Tooltip>
                                                <Tooltip content="Next validation finding" position="bottom">
                                                    <button
                                                        type="button"
                                                        className="theia-button secondary small"
                                                        onClick={() => stepFinding(1)}
                                                        disabled={activeFindingIndex === orderedValidationIssues.length - 1}
                                                    >
                                                        Next issue
                                                    </button>
                                                </Tooltip>
                                            </div>
                                        )}
                                    </div>
                                    <ul className="festim-validation-list">
                                        {orderedValidationIssues.map((issue, index) => (
                                            <li
                                                key={`${issue.code ?? 'finding'}-${index}`}
                                                className={`${issue.severity}${index === activeFindingIndex ? ' is-active' : ''}`}
                                            >
                                                <span className="festim-validation-severity">{issue.severity}</span>
                                                <span className="festim-validation-body">
                                                    <span className="festim-validation-message">
                                                        {issue.code !== undefined && (
                                                            <code className="festim-validation-code">{issue.code}</code>
                                                        )}
                                                        {issue.message}
                                                    </span>
                                                    {issue.suggestion !== undefined && (
                                                        <span className="festim-validation-suggestion">{issue.suggestion}</span>
                                                    )}
                                                </span>
                                                <div className="festim-validation-actions">
                                                    {canNavigateFindings && (
                                                        <Tooltip content="Open the owning tab and focus this finding" position="left">
                                                            <button
                                                                type="button"
                                                                className="theia-button secondary small festim-validation-fix"
                                                                onClick={() => openFinding(issue, index)}
                                                            >
                                                                Fix
                                                            </button>
                                                        </Tooltip>
                                                    )}
                                                    <Tooltip
                                                        content="Explain this finding with the read-only FESTIM capability."
                                                        position="left"
                                                    >
                                                        <button
                                                            type="button"
                                                            className="theia-button secondary small festim-validation-explain"
                                                            aria-label={`Explain ${issue.severity} finding ${issue.code ?? issue.message}`}
                                                            onClick={() => explainFinding(issue)}
                                                        >
                                                            Explain
                                                        </button>
                                                    </Tooltip>
                                                    {canAskNukeAi && (
                                                        <Tooltip
                                                            content="Open NukeAI to preview a scoped fix. Nothing is applied until you confirm in the change review."
                                                            position="left"
                                                        >
                                                            <button
                                                                type="button"
                                                                className="theia-button secondary small festim-validation-ai"
                                                                aria-label={`Fix with AI ${issue.severity} finding ${issue.code ?? issue.message}`}
                                                                onClick={() => void fixFindingWithAi(issue)}
                                                            >
                                                                <i className="codicon codicon-hubot" aria-hidden="true" />
                                                                Fix with AI
                                                            </button>
                                                        </Tooltip>
                                                    )}
                                                </div>
                                            </li>
                                        ))}
                                    </ul>
                                </React.Fragment>
                            )}
                        </div>
                    )}
                    <FestimAiReviewPanel service={props.aiReviewService} />
                    {runFailure !== undefined && (
                        <div className="festim-info-banner festim-run-failure" role="alert">
                            <i className="codicon codicon-error" aria-hidden="true" />
                            <div>
                                <strong>Run failed</strong>
                                <p>{runFailure}</p>
                                <p className="festim-hint">See the Run log below for the full traceback; fix the case and run again.</p>
                            </div>
                        </div>
                    )}
                    {isRunning && (
                        <div className="progress-section">
                            <div className="progress-bar-container">
                                <div
                                    className={`progress-bar${progressFraction === undefined ? ' indeterminate' : ''}`}
                                    style={progressFraction === undefined ? undefined : { width: `${progressFraction * 100}%` }}
                                    role="progressbar"
                                    aria-label="Run progress"
                                    aria-valuemin={0}
                                    aria-valuemax={100}
                                    aria-valuenow={progressFraction === undefined ? undefined : Math.round(progressFraction * 100)}
                                ></div>
                            </div>
                            <div className="progress-info">
                                <span>
                                    {stepProgress !== undefined
                                        ? `Step ${stepProgress.current} / ${stepProgress.total}`
                                        : timeProgress !== undefined
                                          ? `t = ${formatSummaryNumber(timeProgress.current)} s`
                                          : 'Running...'}
                                </span>
                                <span>Elapsed: {formatElapsed(elapsedSeconds)}</span>
                            </div>
                        </div>
                    )}
                    {outputFiles.length > 0 && (
                        <div className="festim-artifacts">
                            <div className="festim-artifacts-head">
                                <i className="codicon codicon-files" aria-hidden="true" />
                                <strong>Artifacts</strong>
                                <span>
                                    {outputFiles.length} file{outputFiles.length === 1 ? '' : 's'}
                                </span>
                            </div>
                            <div className="festim-artifact-chips">
                                {outputFiles.slice(0, 12).map((file) => {
                                    const label = path.basename(file);
                                    const chipContent = (
                                        <>
                                            <i className="codicon codicon-file" aria-hidden="true" />
                                            {label}
                                        </>
                                    );
                                    return (
                                        <Tooltip key={file} content={file} position="bottom">
                                            {props.onOpenArtifact ? (
                                                <button
                                                    type="button"
                                                    className="festim-artifact-chip festim-artifact-button"
                                                    onClick={() => props.onOpenArtifact?.(file)}
                                                    aria-label={`Open ${label}`}
                                                >
                                                    {chipContent}
                                                </button>
                                            ) : (
                                                <span className="festim-artifact-chip">{chipContent}</span>
                                            )}
                                        </Tooltip>
                                    );
                                })}
                                {outputFiles.length > 12 && (
                                    <span className="festim-artifact-chip festim-artifact-more">+{outputFiles.length - 12} more</span>
                                )}
                            </div>
                        </div>
                    )}
                </NukeSection>
                <div className="festim-run-monitor" role="region" aria-label="Run monitor">
                    <div className="festim-run-monitor-head">
                        <span className="festim-run-monitor-title">
                            <i className="codicon codicon-pulse" aria-hidden="true" /> Run monitor
                        </span>
                        <span
                            className={`festim-run-monitor-phase phase-${monitorPhaseKind}${isRunning ? ' is-active' : ''}`}
                            role="status"
                            aria-live="polite"
                        >
                            <i
                                className={`codicon codicon-${
                                    monitorPhaseKind === 'validating'
                                        ? 'sync codicon-spin'
                                        : monitorPhaseKind === 'generating'
                                          ? 'file-code'
                                          : monitorPhaseKind === 'running'
                                            ? 'pulse'
                                            : monitorPhaseKind === 'collecting'
                                              ? 'files'
                                              : 'circle-outline'
                                }`}
                                aria-hidden="true"
                            />
                            {monitorPhase}
                        </span>
                        {isRunning && (
                            <Tooltip content="Cancel the current run. A queued plan pauses after this case." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary small festim-run-monitor-cancel"
                                    onClick={() => void stopCase()}
                                >
                                    <i className="codicon codicon-stop" aria-hidden="true" />
                                    Cancel
                                </button>
                            </Tooltip>
                        )}
                    </div>
                    <div className="festim-run-monitor-grid">
                        <div className="festim-run-monitor-metric">
                            <span className="festim-run-monitor-label">Step</span>
                            <span className="festim-run-monitor-value">{formatRunMonitorStep(runProgress)}</span>
                        </div>
                        <div className="festim-run-monitor-metric">
                            <span className="festim-run-monitor-label">Time</span>
                            <span className="festim-run-monitor-value">{formatRunMonitorTime(runProgress)}</span>
                        </div>
                        <div className="festim-run-monitor-metric">
                            <span className="festim-run-monitor-label">dt</span>
                            <span className="festim-run-monitor-value">
                                {runProgress.dt !== undefined ? `${formatSummaryNumber(runProgress.dt)} s` : ''}
                            </span>
                        </div>
                        <div className="festim-run-monitor-metric">
                            <span className="festim-run-monitor-label">Newton</span>
                            <span className="festim-run-monitor-value">{formatRunMonitorNewton(runProgress)}</span>
                        </div>
                        <div className="festim-run-monitor-metric">
                            <span className="festim-run-monitor-label">Residual</span>
                            <span className="festim-run-monitor-value">{formatRunMonitorNumber(runProgress.residual)}</span>
                        </div>
                        <div className="festim-run-monitor-metric">
                            <span className="festim-run-monitor-label">Nonlinear</span>
                            <span className="festim-run-monitor-value">{nonlinearLabel}</span>
                        </div>
                        <div className="festim-run-monitor-metric">
                            <span className="festim-run-monitor-label">Elapsed</span>
                            <span className="festim-run-monitor-value">
                                {elapsedForMonitor !== undefined ? formatElapsed(elapsedForMonitor) : ''}
                            </span>
                        </div>
                        <div className="festim-run-monitor-metric">
                            <span className="festim-run-monitor-label">ETA</span>
                            <span className="festim-run-monitor-value">
                                {runProgress.etaSeconds !== undefined ? formatElapsed(runProgress.etaSeconds) : ''}
                            </span>
                        </div>
                        <div className="festim-run-monitor-metric">
                            <span className="festim-run-monitor-label">Processes</span>
                            <span className="festim-run-monitor-value">{processLabel}</span>
                        </div>
                    </div>
                    <p className="festim-run-monitor-note">
                        Progress comes from the run log. Step, time, dt, Newton, residual, and ETA stay blank when the solver does not print
                        them, and the log remains the source of truth.
                    </p>
                </div>
                <div className={`console-panel${consoleMaximized ? ' maximized' : ''}`} ref={consolePanelRef}>
                    <div className="console-header">
                        <h4>
                            <i className="codicon codicon-terminal" aria-hidden="true" /> Run log
                            {isRunning && (
                                <span className={`festim-console-phase phase-${runPhase}`} role="status">
                                    <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                                    {formatRunPhase(runPhase, isValidating)}
                                </span>
                            )}
                        </h4>
                        <div className="console-actions">
                            <input
                                type="text"
                                className="console-filter"
                                placeholder="Filter logs..."
                                aria-label="Filter log"
                                value={logFilter}
                                onChange={(event) => setLogFilter(event.target.value)}
                            />
                            <Tooltip content="Scroll to the first error or traceback line; clears an active filter." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary small festim-console-error-jump"
                                    onClick={jumpToFirstError}
                                    disabled={firstErrorIndex === undefined}
                                    aria-label="Jump to first error"
                                >
                                    <i className="codicon codicon-error" aria-hidden="true" />
                                    <span className="festim-action-label">First error</span>
                                </button>
                            </Tooltip>
                            {!autoScroll && (
                                <Tooltip content="Resume auto-scroll to the newest log line." position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary small festim-console-follow"
                                        onClick={() => setAutoScroll(true)}
                                        aria-label="Follow log"
                                    >
                                        <i className="codicon codicon-arrow-down" aria-hidden="true" />
                                        <span className="festim-action-label">Follow</span>
                                    </button>
                                </Tooltip>
                            )}
                            <Tooltip content={consoleMaximized ? 'Restore' : 'Maximize'} position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary small"
                                    onClick={() => setConsoleMaximized((value) => !value)}
                                    aria-label={consoleMaximized ? 'Restore console' : 'Maximize console'}
                                >
                                    <i
                                        className={`codicon codicon-${consoleMaximized ? 'collapse-all' : 'expand-all'}`}
                                        aria-hidden="true"
                                    />
                                </button>
                            </Tooltip>
                            <Tooltip content="Clear console" position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary small"
                                    onClick={clearConsole}
                                    aria-label="Clear console"
                                >
                                    <i className="codicon codicon-clear-all" aria-hidden="true" />
                                </button>
                            </Tooltip>
                        </div>
                    </div>
                    <div
                        className="console-content"
                        ref={consoleContentRef}
                        tabIndex={0}
                        onScroll={(event) => {
                            const target = event.currentTarget;
                            const nearBottom = target.scrollHeight - target.scrollTop - target.clientHeight < 24;
                            if (nearBottom !== autoScroll) {
                                setAutoScroll(nearBottom);
                            }
                        }}
                    >
                        {displayText.trim().length > 0 ? (
                            <pre className="console-log">
                                {displayText.split('\n').map((line, index) => {
                                    const tone = isRunLogErrorLine(line) ? 'error' : /\bwarn(?:ing)?s?\b/i.test(line) ? 'warn' : '';
                                    return (
                                        <div
                                            key={index}
                                            data-log-line={index}
                                            className={`console-line ${tone}${highlightedErrorLine === index ? ' is-error-jump' : ''}`}
                                        >
                                            <span className="console-message">{line === '' ? ' ' : line}</span>
                                        </div>
                                    );
                                })}
                            </pre>
                        ) : (
                            <div className="console-empty">No output yet. Run the case to see its log here.</div>
                        )}
                    </div>
                </div>
            </NukePanel>

            <NukePanel title="Queue">
                <NukeSection title="Sequential runs" icon="list-ordered">
                    <p className="festim-hint">
                        Queue up to {FESTIM_MAX_QUEUED_RUNS} runs at a time. Each row snapshots the case when it is added and runs one at a
                        time through the same local generate/run/collect path. While a queue is active, the Run button adds the current case
                        to it instead of starting immediately. Sweep runs write into their own folders under <code>sweep-runs/</code>.
                    </p>
                    <NukeFormRow
                        label="Plan name"
                        hint="Labels runs added with Add current case; each queued run also becomes a run-history entry with this label."
                    >
                        <input
                            aria-label="Queue plan name"
                            className="theia-input festim-text-input"
                            type="text"
                            value={queuePlanName}
                            placeholder="Run queue"
                            onChange={(event) => setQueuePlanName(event.target.value)}
                        />
                    </NukeFormRow>
                    <div className="festim-inline-controls festim-run-queue-actions" role="toolbar" aria-label="Queue controls">
                        <Tooltip content="Snapshot the current case and append it to the queue." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button festim-run-queue-add"
                                onClick={() => void enqueueCurrentRun()}
                                disabled={!canAddCurrentToQueue}
                            >
                                <i className="codicon codicon-add" aria-hidden="true" />
                                <span className="festim-action-label">Add current case</span>
                            </button>
                        </Tooltip>
                        <Tooltip content="Start the next queued case, or resume after a cancel." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button festim-run-queue-start"
                                onClick={runQueue}
                                disabled={!canRunQueue}
                            >
                                <i className="codicon codicon-debug-start" aria-hidden="true" />
                                <span className="festim-action-label">Run queue</span>
                            </button>
                        </Tooltip>
                        <Tooltip content="Cancel the current run; remaining queued rows wait for Run queue." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button festim-run-queue-cancel"
                                onClick={() => void stopCase()}
                                disabled={!isRunning}
                            >
                                <i className="codicon codicon-stop" aria-hidden="true" />
                                <span className="festim-action-label">Cancel current</span>
                            </button>
                        </Tooltip>
                        <Tooltip content="Remove finished rows; pending rows stay queued." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button festim-run-queue-clear"
                                onClick={clearQueueCompleted}
                                disabled={!canClearCompleted}
                            >
                                <i className="codicon codicon-clear-all" aria-hidden="true" />
                                <span className="festim-action-label">Clear completed</span>
                            </button>
                        </Tooltip>
                        <Tooltip content="Plan a bounded scalar sweep and enqueue its runs." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button festim-run-sweep-open"
                                onClick={openSweepDialog}
                                disabled={isSaving || sweepPathDescriptors.length === 0}
                            >
                                <i className="codicon codicon-graph-line" aria-hidden="true" />
                                <span className="festim-action-label">Scalar sweep…</span>
                            </button>
                        </Tooltip>
                    </div>
                    {queuePausedHint && (
                        <div className="festim-info-banner festim-run-queue-paused" role="status">
                            <i className="codicon codicon-debug-pause" aria-hidden="true" />
                            <div>
                                <strong>Queue paused</strong>
                                <p>The current run was cancelled. Run queue resumes the remaining rows; nothing starts on its own.</p>
                            </div>
                        </div>
                    )}
                    {orphanedRunNotice !== undefined && (
                        <div className="festim-info-banner festim-run-queue-notice" role="alert">
                            <i className="codicon codicon-warning" aria-hidden="true" />
                            <div>
                                <strong>Run state was not restored</strong>
                                <p>{orphanedRunNotice}</p>
                                <div className="festim-inline-controls">
                                    <button
                                        type="button"
                                        className="theia-button secondary small"
                                        onClick={() => setOrphanedRunNotice(undefined)}
                                    >
                                        Dismiss
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}
                    {queue.length === 0 ? (
                        <NukeEmptyState
                            className="festim-run-queue-empty"
                            icon="list-ordered"
                            title="No queued runs"
                            message="Queue the current case, or plan a bounded scalar sweep. Runs execute one at a time and keep their labels in the run history."
                            hint="Queue state lives in this dashboard session only. After a reload, an in-flight job is not reattached; check the working-directory log before running again."
                        />
                    ) : (
                        <div className="festim-run-queue" role="list" aria-label="Run queue">
                            {queue.map((row) => (
                                <div className={`festim-run-queue-row state-${row.state}`} role="listitem" key={row.id}>
                                    <span className={`festim-run-queue-state state-${row.state}`}>
                                        <i className={`codicon codicon-${queueStateIcon(row.state)}`} aria-hidden="true" />
                                        {queueStateLabel(row.state)}
                                    </span>
                                    <span className="festim-run-queue-label">{row.label}</span>
                                    {row.plan !== undefined && <span className="festim-run-queue-plan">{row.plan}</span>}
                                    <Tooltip content={row.directory} position="top">
                                        <span className="festim-run-queue-directory">
                                            <i className="codicon codicon-folder" aria-hidden="true" />
                                            {path.basename(row.directory)}
                                        </span>
                                    </Tooltip>
                                    {row.startedAt !== undefined && row.finishedAt !== undefined && (
                                        <span className="festim-run-queue-time">
                                            {formatElapsed(Math.max(0, (row.finishedAt - row.startedAt) / 1000))}
                                        </span>
                                    )}
                                    {row.error !== undefined && <span className="festim-run-queue-error">{row.error}</span>}
                                    {row.state === 'queued' && (
                                        <Tooltip content="Remove this run before it starts." position="left">
                                            <button
                                                type="button"
                                                className="theia-button secondary small festim-run-queue-remove"
                                                onClick={() => removeQueuedRow(row.id)}
                                                aria-label={`Remove ${row.label}`}
                                            >
                                                <i className="codicon codicon-close" aria-hidden="true" />
                                            </button>
                                        </Tooltip>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                    <p className="festim-hint festim-run-queue-note">
                        Queue state is in-memory for this dashboard session and is not saved with the project. A run started before a reload
                        is never reported as still running here.
                    </p>
                </NukeSection>
            </NukePanel>

            <NukePanel title="Exports">
                <NukeSection title="Export inventory" icon="graph-line">
                    <p className="festim-hint">
                        Edit derived quantities, field exports, the 1D profile, and reaction rates in the Exports tab. This tab runs the
                        case and charts the CSVs it writes.
                    </p>
                    {state.exports.length === 0 && (
                        <p className="festim-hint">No exports yet. Add a CSV inventory or a profile in the Exports tab to chart results.</p>
                    )}
                    {state.exports.map((entry) => {
                        return (
                            <div className="festim-card" key={entry.id}>
                                <div className="festim-card-header">
                                    <span className="festim-card-title">{entry.kind}</span>
                                </div>
                                <p className="festim-hint">
                                    {entry.filename !== undefined && `File: ${entry.filename}. `}
                                    {entry.format !== undefined && `Format: ${entry.format}. `}
                                    {entry.kind === 'SpeciesExport' &&
                                        'Field file. Click the artifact above to render it in the native VTK viewer and colour by the exported field.'}
                                    {entry.kind === 'Profile1D' &&
                                        'In-memory 1D profile. Parallel runs truncate it; Results warns before a multi-process run and prefers the serial path for profiles.'}
                                </p>
                                {entry.speciesId !== undefined && (
                                    <p className="festim-hint">
                                        Species:{' '}
                                        {state.species.find((species) => species.id === entry.speciesId)?.name ?? `id ${entry.speciesId}`}
                                    </p>
                                )}
                            </div>
                        );
                    })}
                </NukeSection>
            </NukePanel>

            <NukePanel title="Export summary">
                <NukeSection title="CSV exports" icon="table">
                    <p className="festim-hint">
                        Latest values from this run&apos;s CSV exports. Units follow the export kind, and surface or volume names resolve
                        from the authored subdomains. Profiles stay in the chart below.
                    </p>
                    {exportSummaryRows.length > 0 ? (
                        <div className="festim-export-summary" role="list" aria-label="CSV export summary">
                            {exportSummaryRows.map((row) => {
                                const fileLabel = row.filename ?? row.path ?? row.label;
                                const artifactPath = row.path;
                                const sampleLabel = `${row.rows} sample${row.rows === 1 ? '' : 's'}`;
                                return (
                                    <div
                                        className="festim-export-summary-row"
                                        role="listitem"
                                        key={`${row.exportId}-${row.path ?? row.filename ?? row.kind}`}
                                    >
                                        <div className="festim-export-summary-title">
                                            <strong>{row.label}</strong>
                                            <span className="festim-export-summary-kind">{row.kind}</span>
                                            {row.target !== undefined && (
                                                <span className="festim-export-summary-target">
                                                    <i className="codicon codicon-symbol-structure" aria-hidden="true" />
                                                    {row.target}
                                                </span>
                                            )}
                                        </div>
                                        <div className="festim-export-summary-latest">
                                            <span className="festim-export-summary-value">{formatSummaryNumber(row.latest)}</span>
                                            {row.unit !== undefined && <span className="festim-export-summary-unit">{row.unit}</span>}
                                        </div>
                                        <div className="festim-export-summary-range">
                                            {formatSummaryNumber(row.min)}–{formatSummaryNumber(row.max)} · {sampleLabel}
                                        </div>
                                        {props.onOpenArtifact !== undefined && artifactPath !== undefined ? (
                                            <div className="festim-export-summary-file-cell">
                                                <Tooltip content={artifactPath} position="top">
                                                    <button
                                                        type="button"
                                                        className="theia-button secondary small festim-export-summary-open"
                                                        onClick={() => props.onOpenArtifact?.(artifactPath)}
                                                        aria-label={`Open ${fileLabel}`}
                                                    >
                                                        <i className="codicon codicon-file" aria-hidden="true" />
                                                        <span className="festim-export-summary-file">{fileLabel}</span>
                                                    </button>
                                                </Tooltip>
                                            </div>
                                        ) : (
                                            <span className="festim-export-summary-file">{fileLabel}</span>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                        <NukeEmptyState
                            className="festim-export-summary-empty"
                            icon="table"
                            title="No CSV export summary yet"
                            message="Run the case to read its CSV exports. Each row shows the latest value, range, sample count, and target."
                        />
                    )}
                </NukeSection>
            </NukePanel>

            <NukePanel title="Derived series">
                <DerivedSeriesPanel
                    sources={derivedSourceCandidates}
                    saved={derivedSeries}
                    editable={activeRunEntryId !== undefined}
                    onSave={saveDerivedSeries}
                    onRemove={removeDerivedSeries}
                    onExportCsv={exportDerivedSeriesCsv}
                />
            </NukePanel>

            {fitResult !== undefined && (
                <NukePanel title="Last fit">
                    <NukeSection title="Fit result" icon="graph-line">
                        <FitResultPanel
                            result={fitResult}
                            onApply={(values) => {
                                if (props.onStartFitCopy === undefined) {
                                    return;
                                }
                                try {
                                    const copy = buildFestimFitCopy(state, values);
                                    props.onStartFitCopy(copy);
                                } catch (error) {
                                    const message = error instanceof Error ? error.message : String(error);
                                    props.messageService.error(`Could not build the fit copy: ${message}`);
                                }
                            }}
                        />
                    </NukeSection>
                </NukePanel>
            )}

            <NukePanel title="Conservation">
                <NukeSection title="Mass balance" icon="law">
                    <p className="festim-hint">
                        Reads this run&apos;s <code>TotalVolume</code> inventory and <code>SurfaceFlux</code> CSVs. The card reports{' '}
                        <strong>checked</strong> only when both terms exist, every volume and participating surface is exported, and the
                        case has no volumetric sources, traps, or reactions that move the species. Partial and unavailable cases never claim
                        conservation.
                    </p>
                    <div
                        className={`festim-conservation-card status-${conservation.status}${
                            conservation.exceedsTolerance ? ' is-warning' : ''
                        }`}
                        role="region"
                        aria-label="Conservation balance"
                    >
                        <div className="festim-conservation-head">
                            <span
                                className={`festim-conservation-status status-${conservation.status}${
                                    conservation.exceedsTolerance ? ' is-warning' : ''
                                }`}
                                aria-live="polite"
                            >
                                <i
                                    className={`codicon codicon-${conservationStatusIcon(
                                        conservation.status,
                                        conservation.exceedsTolerance
                                    )}`}
                                    aria-hidden="true"
                                />
                                {conservationStatusLabel(conservation.status)}
                            </span>
                            {conservation.species !== undefined && (
                                <span className="festim-conservation-meta">
                                    Species <strong>{conservation.species.name}</strong>
                                </span>
                            )}
                            {conservation.surface !== undefined ? (
                                <span className="festim-conservation-meta">
                                    Surface <strong>{conservation.surface.name}</strong>
                                </span>
                            ) : (
                                conservation.surfaceOptions.length > 0 && (
                                    <span className="festim-conservation-meta">
                                        Surfaces <strong>{conservation.surfaceOptions.map((surface) => surface.name).join(', ')}</strong>
                                    </span>
                                )
                            )}
                            {conservation.window !== undefined && (
                                <span className="festim-conservation-meta">
                                    t {formatSummaryNumber(conservation.window.start)}–{formatSummaryNumber(conservation.window.end)} s
                                </span>
                            )}
                            <Tooltip content="Author TotalVolume inventory and SurfaceFlux exports in the Exports tab." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary small festim-conservation-exports"
                                    onClick={openExportsTab}
                                    disabled={props.onJumpToTab === undefined}
                                >
                                    <i className="codicon codicon-go-to-file" aria-hidden="true" />
                                    Open Exports
                                </button>
                            </Tooltip>
                        </div>
                        <p className="festim-conservation-formula" tabIndex={0}>
                            <code>{conservation.formula}</code>
                        </p>
                        <p className="festim-hint">{conservation.signConvention}</p>
                        {(conservation.speciesOptions.length > 1 || conservation.surfaceOptions.length > 1) && (
                            <div className="festim-conservation-controls">
                                {conservation.speciesOptions.length > 1 && (
                                    <NukeFormRow label="Species" hint="The first slice balances one species at a time.">
                                        <NukeSelect
                                            ariaLabel="Conservation species"
                                            value={String(conservation.species?.id ?? '')}
                                            onChange={(value) => {
                                                setConservationSpeciesId(Number(value));
                                                setConservationSurfaceId(undefined);
                                            }}
                                            options={conservation.speciesOptions.map((species) => ({
                                                value: String(species.id),
                                                label: species.name
                                            }))}
                                        />
                                    </NukeFormRow>
                                )}
                                {conservation.surfaceOptions.length > 1 && (
                                    <NukeFormRow
                                        label="Surface"
                                        hint="Balance all exported surfaces, or focus on one surface and keep the other boundaries visible as missing."
                                    >
                                        <NukeSelect
                                            ariaLabel="Conservation surface"
                                            value={conservationSurfaceId === undefined ? '' : String(conservationSurfaceId)}
                                            onChange={(value) => setConservationSurfaceId(value.length === 0 ? undefined : Number(value))}
                                            options={[
                                                { value: '', label: 'All exported surfaces' },
                                                ...conservation.surfaceOptions.map((surface) => ({
                                                    value: String(surface.id),
                                                    label: surface.name
                                                }))
                                            ]}
                                        />
                                    </NukeFormRow>
                                )}
                            </div>
                        )}
                        {conservation.status === 'checked' && conservation.exceedsTolerance && (
                            <div className="festim-info-banner festim-conservation-warning" role="alert">
                                <i className="codicon codicon-warning" aria-hidden="true" />
                                <div>
                                    <strong>Residual exceeds {conservation.tolerancePercent}%</strong>
                                    <p>
                                        The exported inventory change and surface flux do not close within tolerance. Check the surface
                                        selection, boundary conditions, and export coverage before trusting this balance.
                                    </p>
                                </div>
                            </div>
                        )}
                        <div className="festim-conservation-terms">
                            <div className="festim-conservation-term">
                                <span className="festim-conservation-term-label">Inventory change</span>
                                <span className="festim-conservation-term-value">
                                    {formatSummaryNumber(conservation.inventoryDelta)}
                                    {conservation.inventoryDelta !== undefined && <em> particles</em>}
                                </span>
                                <span className="festim-conservation-term-note">
                                    {conservation.inventory.samples} sample
                                    {conservation.inventory.samples === 1 ? '' : 's'}
                                    {conservation.inventory.timeStart !== undefined && conservation.inventory.timeEnd !== undefined
                                        ? ` · ${formatSummaryNumber(conservation.inventory.timeStart)}–${formatSummaryNumber(
                                              conservation.inventory.timeEnd
                                          )} s`
                                        : ''}
                                </span>
                            </div>
                            <div className="festim-conservation-term">
                                <span className="festim-conservation-term-label">Cumulative outward flux</span>
                                <span className="festim-conservation-term-value">
                                    {formatSummaryNumber(conservation.cumulativeSurface)}
                                    {conservation.cumulativeSurface !== undefined && <em> particles</em>}
                                </span>
                                <span className="festim-conservation-term-note">
                                    {conservation.surfaceTerm.samples} sample
                                    {conservation.surfaceTerm.samples === 1 ? '' : 's'}
                                    {conservation.surfaceTerm.timeStart !== undefined && conservation.surfaceTerm.timeEnd !== undefined
                                        ? ` · ${formatSummaryNumber(conservation.surfaceTerm.timeStart)}–${formatSummaryNumber(
                                              conservation.surfaceTerm.timeEnd
                                          )} s`
                                        : ''}
                                </span>
                            </div>
                            <div className="festim-conservation-term">
                                <span className="festim-conservation-term-label">
                                    {conservation.status === 'checked' ? 'Residual' : 'Exported-terms residual'}
                                </span>
                                <span className="festim-conservation-term-value">
                                    {formatSummaryNumber(conservation.residual)}
                                    {conservation.residual !== undefined && <em> particles</em>}
                                </span>
                                <span className="festim-conservation-term-note">Inventory change + outward flux</span>
                            </div>
                            <div className={`festim-conservation-term${conservation.exceedsTolerance ? ' is-warning' : ''}`}>
                                <span className="festim-conservation-term-label">Relative residual</span>
                                <span className="festim-conservation-term-value">{formatConservationRelative(conservation)}</span>
                                <span className="festim-conservation-term-note">
                                    tolerance {conservation.tolerancePercent}% of the larger term
                                </span>
                            </div>
                        </div>
                        {conservation.missingTerms.length > 0 && (
                            <div className="festim-conservation-findings">
                                <strong>
                                    <i className="codicon codicon-circle-slash" aria-hidden="true" /> Missing terms
                                </strong>
                                <ul className="festim-conservation-list">
                                    {conservation.missingTerms.map((term) => (
                                        <li key={term}>{term}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {conservation.dataIssues.length > 0 && (
                            <div className="festim-conservation-findings is-data">
                                <strong>
                                    <i className="codicon codicon-warning" aria-hidden="true" /> Data issues
                                </strong>
                                <ul className="festim-conservation-list">
                                    {conservation.dataIssues.map((issue) => (
                                        <li key={issue}>{issue}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {conservation.notes.length > 0 && (
                            <div className="festim-conservation-findings is-note">
                                <strong>
                                    <i className="codicon codicon-info" aria-hidden="true" /> Notes
                                </strong>
                                <ul className="festim-conservation-list">
                                    {conservation.notes.map((note) => (
                                        <li key={note}>{note}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        <p className="festim-hint festim-conservation-note">
                            The residual is <code>ΔN + ∫J_out dt</code>; FESTIM&apos;s <code>SurfaceFlux</code> is positive outward. Only
                            checked balances carry a tolerance warning, and a partial balance is never reported as conserved.
                        </p>
                    </div>
                </NukeSection>
            </NukePanel>

            <NukePanel title="Run comparison">
                <NukeSection title="Manual mesh convergence" icon="pulse">
                    <p className="festim-hint">
                        Every successful run records its CSV export summary here (up to {FESTIM_MAX_RUN_HISTORY} runs). This is a manual
                        study: remesh with the Mesh tab&apos;s <strong>Mesh for FESTIM</strong> dialog, run each size, then compare the runs
                        below. The IDE does not remesh or rerun automatically.
                    </p>
                    <div className="festim-inline-controls festim-ai-run-actions" role="group" aria-label="NukeAI run insights">
                        <Tooltip
                            content={
                                canSummarizeRun
                                    ? 'Summarize the selected run’s export rows, recorded history, and bounded log tail. Read-only.'
                                    : 'Run the case or record a run before summarizing it.'
                            }
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button secondary small festim-ai-summarize-run"
                                onClick={summarizeRecordedRun}
                                disabled={!canSummarizeRun}
                            >
                                <i className="codicon codicon-hubot" aria-hidden="true" />
                                Summarize run
                            </button>
                        </Tooltip>
                        <Tooltip
                            content={
                                canCompareRuns
                                    ? 'Compare the baseline and candidate runs with the read-only FESTIM comparison. No model call.'
                                    : 'Record two runs before comparing them.'
                            }
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button secondary small festim-ai-compare-runs"
                                onClick={compareRecordedRuns}
                                disabled={!canCompareRuns}
                            >
                                <i className="codicon codicon-hubot" aria-hidden="true" />
                                Compare runs
                            </button>
                        </Tooltip>
                    </div>
                    {runHistory.length === 0 ? (
                        <NukeEmptyState
                            className="festim-run-comparison-empty"
                            icon="history"
                            title="No runs recorded yet"
                            message="Run the case once. Results records the CSV export summary, final time, and process count so the next run can be compared against it."
                            hint="Failed, cancelled, and zero-sample runs are not recorded."
                        />
                    ) : (
                        <>
                            <div className="festim-run-history-head">
                                <h4>
                                    <i className="codicon codicon-history" aria-hidden="true" /> Recorded runs
                                </h4>
                                <Tooltip content="Remove every recorded run summary from this project." position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary festim-action-button"
                                        onClick={() => setClearHistoryOpen(true)}
                                    >
                                        <i className="codicon codicon-trash" aria-hidden="true" />
                                        <span className="festim-action-label">Clear history</span>
                                    </button>
                                </Tooltip>
                            </div>
                            <div className="festim-run-history" role="list" aria-label="Recorded runs">
                                {runHistory.map((entry) => (
                                    <div className="festim-run-history-row" role="listitem" key={entry.id}>
                                        <span className="festim-run-history-id">#{entry.id}</span>
                                        <input
                                            type="text"
                                            className="theia-input festim-run-history-label"
                                            aria-label={`Label for run ${entry.id}`}
                                            placeholder={runHistoryEntryLabel(entry)}
                                            value={entry.label ?? ''}
                                            onChange={(event) => renameRun(entry.id, event.target.value)}
                                        />
                                        <span className="festim-run-history-meta">
                                            {formatRunRecordedAt(entry.recordedAt)}
                                            {entry.finalTime !== undefined && ` · final t ${formatSummaryNumber(entry.finalTime)} s`}
                                            {entry.processes !== undefined && ` · ${entry.processes} MPI`}
                                            {` · ${entry.rows.length} export${entry.rows.length === 1 ? '' : 's'}`}
                                        </span>
                                    </div>
                                ))}
                            </div>
                            {runHistory.length >= FESTIM_MAX_RUN_HISTORY && (
                                <p className="festim-hint">
                                    History holds the newest {FESTIM_MAX_RUN_HISTORY} runs; the next successful run drops the oldest entry.
                                </p>
                            )}
                            {runHistory.length < 2 ? (
                                <NukeEmptyState
                                    className="festim-run-comparison-empty"
                                    icon="versions"
                                    title="One run recorded"
                                    message="Remesh with Mesh for FESTIM and run again. With two runs, Results compares each export's latest value, absolute delta, and relative change."
                                    hint="Label the runs coarse, medium, and fine to keep the mesh sequence readable."
                                />
                            ) : (
                                <>
                                    <div className="festim-run-comparison-controls">
                                        <NukeFormRow label="Baseline" hint="Earlier mesh or run used as the reference.">
                                            <NukeSelect
                                                ariaLabel="Baseline run"
                                                value={String(baselineRun?.id ?? '')}
                                                onChange={(value) => setBaselineRunId(Number(value))}
                                                options={runHistory.map((entry) => ({
                                                    value: String(entry.id),
                                                    label: formatRunSelectionLabel(entry)
                                                }))}
                                            />
                                        </NukeFormRow>
                                        <NukeFormRow label="Candidate" hint="Newer mesh or run compared against the baseline.">
                                            <NukeSelect
                                                ariaLabel="Candidate run"
                                                value={String(candidateRun?.id ?? '')}
                                                onChange={(value) => setCandidateRunId(Number(value))}
                                                options={runHistory.map((entry) => ({
                                                    value: String(entry.id),
                                                    label: formatRunSelectionLabel(entry)
                                                }))}
                                            />
                                        </NukeFormRow>
                                    </div>
                                    <p className="festim-hint">
                                        Absolute delta is candidate minus baseline. Relative change uses the magnitude of the baseline; a
                                        zero baseline has no defined percentage. Matching exports with |relative| &gt;{' '}
                                        {RUN_COMPARISON_THRESHOLD_PERCENT}% are flagged as a convergence warning.
                                    </p>
                                    {flaggedComparisonCount > 0 ? (
                                        <div className="festim-info-banner festim-run-comparison-alert" role="status">
                                            <i className="codicon codicon-warning" aria-hidden="true" />
                                            <div>
                                                <strong>
                                                    {flaggedComparisonCount} export{flaggedComparisonCount === 1 ? '' : 's'} changed by more
                                                    than {RUN_COMPARISON_THRESHOLD_PERCENT}%
                                                </strong>
                                                <p>
                                                    The mesh may still control the result. Remesh with a smaller target size in the Mesh for
                                                    FESTIM dialog, run again, and compare the new run; the change should shrink as the mesh
                                                    converges.
                                                </p>
                                            </div>
                                        </div>
                                    ) : (
                                        <p className="festim-hint">
                                            No matching export changed by more than {RUN_COMPARISON_THRESHOLD_PERCENT}% between these runs.
                                        </p>
                                    )}
                                    <div className="festim-run-comparison" role="table" aria-label="Run comparison">
                                        <div className="festim-run-comparison-head" role="row">
                                            <span role="columnheader">Export</span>
                                            <span role="columnheader">Baseline latest</span>
                                            <span role="columnheader">Candidate latest</span>
                                            <span role="columnheader">Δ</span>
                                            <span role="columnheader">Relative</span>
                                        </div>
                                        {comparisonRows.map((row) => (
                                            <div
                                                className={`festim-run-comparison-row${row.exceedsTolerance ? ' exceeds' : ''}${
                                                    row.missing !== undefined ? ' missing' : ''
                                                }`}
                                                role="row"
                                                key={row.key}
                                            >
                                                <div className="festim-run-comparison-export" role="cell">
                                                    <strong>{row.label}</strong>
                                                    <span className="festim-run-comparison-kind">{row.kind}</span>
                                                    {row.target !== undefined && (
                                                        <span className="festim-run-comparison-target">
                                                            <i className="codicon codicon-symbol-structure" aria-hidden="true" />
                                                            {row.target}
                                                        </span>
                                                    )}
                                                </div>
                                                <span className="festim-run-comparison-value" role="cell" data-label="Baseline latest">
                                                    {row.missing === 'baseline' ? (
                                                        <em>Missing</em>
                                                    ) : (
                                                        <>
                                                            {formatSummaryNumber(row.baselineLatest)}
                                                            {row.unit !== undefined && (
                                                                <span className="festim-run-comparison-unit">{row.unit}</span>
                                                            )}
                                                        </>
                                                    )}
                                                </span>
                                                <span className="festim-run-comparison-value" role="cell" data-label="Candidate latest">
                                                    {row.missing === 'candidate' ? (
                                                        <em>Missing</em>
                                                    ) : (
                                                        <>
                                                            {formatSummaryNumber(row.candidateLatest)}
                                                            {row.unit !== undefined && (
                                                                <span className="festim-run-comparison-unit">{row.unit}</span>
                                                            )}
                                                        </>
                                                    )}
                                                </span>
                                                <span className="festim-run-comparison-delta" role="cell" data-label="Δ">
                                                    {formatSummaryNumber(row.delta)}
                                                </span>
                                                <span className="festim-run-comparison-relative" role="cell" data-label="Relative">
                                                    {formatRunComparisonPercent(row.relativePercent)}
                                                </span>
                                                {row.exceedsTolerance && (
                                                    <span className="festim-run-comparison-warning" role="cell">
                                                        <i className="codicon codicon-warning" aria-hidden="true" />
                                                        {row.baselineZero
                                                            ? 'Baseline is zero; relative change is undefined, so the absolute change is flagged.'
                                                            : `Relative change exceeds ${RUN_COMPARISON_THRESHOLD_PERCENT}%.`}
                                                    </span>
                                                )}
                                                {row.missing !== undefined && (
                                                    <span className="festim-run-comparison-missing-note" role="cell">
                                                        Present only in the {row.missing} run.
                                                    </span>
                                                )}
                                                {row.missing === undefined && row.baselineZero && !row.exceedsTolerance && (
                                                    <span className="festim-run-comparison-missing-note" role="cell">
                                                        Baseline is zero; relative change is not defined.
                                                    </span>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </>
                            )}
                        </>
                    )}
                </NukeSection>
            </NukePanel>

            <NukePanel title="Run report">
                <NukeSection title="Portable summary" icon="report">
                    <p className="festim-hint">
                        Export this run as a Markdown or JSON summary. The report covers project metadata, environment versions, validation,
                        mesh/settings/MPI/PETSc, the export summary, run comparison, conservation, artifacts, and the last{' '}
                        {RUN_REPORT_LOG_TAIL_LINES} log lines. Paths are reduced to basenames; the interpreter command and environment paths
                        are never included.
                    </p>
                    {props.projectDirectory === undefined ? (
                        <div className="festim-info-banner festim-run-report-hint">
                            <i className="codicon codicon-info" aria-hidden="true" />
                            <div>
                                <strong>Save the project before exporting a report</strong>
                                <p>
                                    Use <strong>Save project</strong> above or <strong>Save &amp; Run</strong>. The report is written beside
                                    the saved <code>.nuke-festim</code> file as{' '}
                                    <code>{formatFestimReportFileName(state.metadata.name, 'markdown')}</code> or{' '}
                                    <code>{formatFestimReportFileName(state.metadata.name, 'json')}</code>.
                                </p>
                            </div>
                        </div>
                    ) : (
                        <div className="festim-inline-controls festim-run-report-actions">
                            <Tooltip
                                content={`Write ${formatFestimReportFileName(state.metadata.name, 'markdown')} beside the project.`}
                                position="bottom"
                            >
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button festim-run-report-markdown"
                                    onClick={() => void exportRunReport('markdown')}
                                    disabled={reportBusy !== undefined || isRunning || isSaving}
                                >
                                    <i
                                        className={`codicon codicon-${reportBusy === 'markdown' ? 'sync codicon-spin' : 'markdown'}`}
                                        aria-hidden="true"
                                    />
                                    <span className="festim-action-label">
                                        {reportBusy === 'markdown' ? 'Writing...' : 'Export Markdown report'}
                                    </span>
                                </button>
                            </Tooltip>
                            <Tooltip
                                content={`Write ${formatFestimReportFileName(state.metadata.name, 'json')} beside the project.`}
                                position="bottom"
                            >
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button festim-run-report-json"
                                    onClick={() => void exportRunReport('json')}
                                    disabled={reportBusy !== undefined || isRunning || isSaving}
                                >
                                    <i
                                        className={`codicon codicon-${reportBusy === 'json' ? 'sync codicon-spin' : 'json'}`}
                                        aria-hidden="true"
                                    />
                                    <span className="festim-action-label">
                                        {reportBusy === 'json' ? 'Writing...' : 'Export JSON report'}
                                    </span>
                                </button>
                            </Tooltip>
                        </div>
                    )}
                    <p className="festim-hint">
                        Report export is local and solver-free. It never runs the model, changes the case, or adds a new export kind to the
                        project. A saved project writes <code>{formatFestimReportFileName(state.metadata.name, 'markdown')}</code> or{' '}
                        <code>{formatFestimReportFileName(state.metadata.name, 'json')}</code> beside the project. The Conservation card
                        above is included as computed; a partial balance stays labeled partial.
                    </p>
                </NukeSection>
            </NukePanel>

            <NukePanel title="Results chart">
                {chartSeries.length > 0 ? (
                    <>
                        <NativeCsvChart series={chartSeries} xLabel={isProfile ? 'x (m)' : 't (s)'} yLabel={chartYLabel} />
                        {isProfile && derivedSeries.length > 0 && (
                            <p className="festim-hint">
                                Derived series are time-based, so the 1D profile chart shows only the profile. Open a run whose chart uses
                                an inventory or flux CSV to see the combined series.
                            </p>
                        )}
                    </>
                ) : (
                    <NukeEmptyState
                        icon="graph-line"
                        title="No chart data"
                        message="Run the case to write inventory CSVs. The chart reads the first CSV (`TotalVolume` / `AverageVolume`) or the profile CSV, then overlays every saved derived series."
                        hint="CSV charts only; click a field-file artifact above for the 3D view."
                    />
                )}
            </NukePanel>

            <NukePanel title={heatOnly ? 'model.py preview (heat model)' : 'model.py preview'}>
                <NukeSection title="Generated script" icon="code">
                    {heatOnly && (
                        <p className="festim-hint">
                            Heat-only case: this preview is the runnable heat model written as <code>model.py</code>. The run exports the
                            temperature field; no hydrogen model is generated.
                        </p>
                    )}
                    <div className="festim-inline-controls">
                        <Tooltip content="Copy the generated script to the clipboard." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={() => void copyModelPy()}
                            >
                                <i className="codicon codicon-copy" aria-hidden="true" />
                                <span className="festim-action-label">{copied ? 'Copied' : 'Copy'}</span>
                            </button>
                        </Tooltip>
                    </div>
                    <pre ref={props.modelPreviewRef} aria-label="Generated model.py" className="festim-code-preview" tabIndex={0}>
                        {modelPy}
                    </pre>
                </NukeSection>
            </NukePanel>

            {fitOpen && props.onStartFitCopy !== undefined && (
                <FitDialog
                    state={state}
                    projectDirectory={props.projectDirectory}
                    artifacts={fitCsvArtifacts}
                    pythonCommand={props.environmentService.getStatus().pythonCommand}
                    frontendService={props.frontendService}
                    fileService={props.fileService}
                    messageService={props.messageService}
                    onBrowseMeasuredCsv={props.onBrowseMeasuredCsv}
                    onApply={(next) => props.onStartFitCopy?.(next)}
                    onResult={setFitResult}
                    onClose={() => setFitOpen(false)}
                />
            )}
            {runReviewOpen && (
                <RunReviewDialog
                    review={runReview}
                    environment={environmentStatus}
                    issues={reviewIssues}
                    isValidating={isValidating}
                    isBusy={isRunning || isSaving || isValidating}
                    onClose={() => closeRunReview(true)}
                    onValidate={validateCase}
                    onSaveAndRun={saveAndRun}
                    onFix={fixFromRunReview}
                    onExplainFinding={explainFromRunReview}
                    onFixFindingWithAi={fixWithAiFromRunReview}
                    canAskNukeAi={canAskNukeAi}
                    onChangeEnvironment={changeEnvironment}
                    onInstallPackages={installPackages}
                    onRunSerially={() => updateRunConfig({ processes: 1 })}
                />
            )}

            {aiInsight !== undefined && (
                <FestimAiInsightDialog
                    kind={aiInsight.kind}
                    result={aiInsight.result}
                    loading={aiInsight.loading}
                    error={aiInsight.error}
                    onClose={() => setAiInsight(undefined)}
                    onFixWithAi={aiInsight.finding !== undefined ? fixFindingFromInsight : undefined}
                    canFixWithAi={aiInsight.finding !== undefined && canAskNukeAi}
                />
            )}

            {restartOpen && (
                <NukeDialog
                    title="Restart from checkpoint"
                    maxWidth={760}
                    className="festim-restart-dialog"
                    bodyClassName="festim-restart-body"
                    onClose={() => setRestartOpen(false)}
                    footer={
                        <div className="festim-inline-controls">
                            <button type="button" className="theia-button secondary" onClick={() => setRestartOpen(false)}>
                                Cancel
                            </button>
                            <button type="button" className="theia-button primary festim-restart-confirm" onClick={applyRestart}>
                                Create restart case
                            </button>
                        </div>
                    }
                >
                    <p className="festim-hint">
                        Creates a new <strong>unsaved</strong> case from a checkpoint field. The current project and its file stay
                        untouched, and nothing runs automatically; review the imported initial conditions, then run from Results when ready.
                    </p>
                    {checkpointArtifacts.length > 0 && (
                        <NukeFormRow label="From this run" hint="Checkpoint files the completed run listed in Artifacts.">
                            <NukeSelect
                                ariaLabel="Restart checkpoint artifact"
                                value={checkpointArtifacts.includes(restartFile) ? restartFile : ''}
                                options={[
                                    { value: '', label: 'Choose a run artifact…' },
                                    ...checkpointArtifacts.map((file) => ({ value: file, label: path.basename(file) }))
                                ]}
                                onChange={(value) => {
                                    if (value.length > 0) {
                                        setRestartFile(value);
                                    }
                                }}
                            />
                        </NukeFormRow>
                    )}
                    <NukeFormRow
                        label="Checkpoint file"
                        hint="Project-relative or absolute `.bp` (adios2) or `.h5` (h5py) file written by a checkpoint export."
                    >
                        <div className="festim-inline-controls">
                            <input
                                aria-label="Restart checkpoint file"
                                className="theia-input festim-text-input"
                                type="text"
                                value={restartFile}
                                placeholder="state.bp"
                                onChange={(event) => setRestartFile(event.target.value)}
                            />
                            {props.onBrowseCheckpoint !== undefined && (
                                <Tooltip content="Browse for a checkpoint file (.bp or .h5)." position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary festim-action-button"
                                        onClick={() => {
                                            void props.onBrowseCheckpoint?.().then((picked) => {
                                                if (picked !== undefined && picked.length > 0) {
                                                    setRestartFile(picked);
                                                }
                                            });
                                        }}
                                    >
                                        <i className="codicon codicon-folder-opened" aria-hidden="true" />
                                        <span className="festim-action-label">Browse…</span>
                                    </button>
                                </Tooltip>
                            )}
                        </div>
                    </NukeFormRow>
                    <NukeFormRow label="Backend" hint="Inferred from the filename; the checkpoint export must use the same backend.">
                        <span className="festim-placeholder-value" aria-label="Restart backend">
                            {restartBackend ?? 'Pick a .bp or .h5 file'}
                        </span>
                    </NukeFormRow>
                    <NukeFormRow
                        label="Stored function name"
                        hint="Defaults to the first species name. A non-empty value overrides the stored name for every species import (single-species restarts)."
                    >
                        <input
                            aria-label="Restart stored function name"
                            className="theia-input festim-text-input"
                            type="text"
                            value={restartFunctionName}
                            placeholder="H"
                            onChange={(event) => setRestartFunctionName(event.target.value)}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Timestamp (s)" hint="Stored write time read back by `read_function_from_file`; finite and >= 0.">
                        <input
                            aria-label="Restart timestamp"
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="decimal"
                            value={restartTimestampText}
                            onChange={(event) => updateRestartTimestamp(event.target.value)}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Mesh" hint="The restart imports onto the current case mesh; the stored function space must match.">
                        <span className="festim-placeholder-value" aria-label="Restart mesh">
                            {restartMesh !== undefined
                                ? `Mesh ${restartMesh.id}${restartMesh.name !== undefined ? ` (${restartMesh.name})` : ''}`
                                : 'No mesh'}
                        </span>
                    </NukeFormRow>
                    <NukeFormRow label="New end time (s)" hint="Absolute final time for the restarted transient run; must be positive.">
                        <input
                            aria-label="Restart final time"
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="decimal"
                            value={restartFinalTimeText}
                            onChange={(event) => setRestartFinalTimeText(event.target.value)}
                        />
                    </NukeFormRow>
                    <NukeFormRow
                        label="Keep current stepsize"
                        hint="Keep the authored adaptive controller. Turn off to reset the initial step to the 1 s default."
                    >
                        <NukeCheckbox
                            ariaLabel="Keep current stepsize"
                            checked={restartKeepStepsize}
                            onChange={(checked) => setRestartKeepStepsize(checked)}
                        >
                            Keep current stepsize
                        </NukeCheckbox>
                    </NukeFormRow>
                    <NukeFormRow label="New case name" hint="Defaults to `<project>-restart-<timestamp>`.">
                        <input
                            aria-label="Restart case name"
                            className="theia-input festim-text-input"
                            type="text"
                            value={restartCaseName}
                            onChange={(event) => {
                                setRestartCaseName(event.target.value);
                                setRestartCaseNameEdited(true);
                            }}
                        />
                    </NukeFormRow>
                    {restartErrors.length > 0 && (
                        <div className="festim-restart-errors" role="alert">
                            {restartErrors.map((error) => (
                                <p key={error} className="festim-error">
                                    {error}
                                </p>
                            ))}
                        </div>
                    )}
                </NukeDialog>
            )}

            {sweepOpen && sweepPath !== undefined && sweepPlan !== undefined && (
                <NukeDialog
                    title="Scalar sweep"
                    maxWidth={820}
                    className="festim-sweep-dialog"
                    bodyClassName="festim-sweep-body"
                    onClose={() => setSweepOpen(false)}
                    footer={
                        <div className="festim-inline-controls">
                            <button type="button" className="theia-button secondary" onClick={() => setSweepOpen(false)}>
                                Cancel
                            </button>
                            <Tooltip
                                content={
                                    sweepPlan.errors.length > 0
                                        ? 'Fix the sweep errors before enqueueing.'
                                        : sweepPlan.runs.length === 0
                                          ? 'Add at least one value.'
                                          : `Queue ${sweepPlan.runs.length} labeled run${sweepPlan.runs.length === 1 ? '' : 's'}.`
                                }
                                position="top"
                            >
                                <button
                                    type="button"
                                    className="theia-button primary festim-sweep-enqueue"
                                    onClick={() => void enqueueSweep()}
                                    disabled={sweepPlan.errors.length > 0 || sweepPlan.runs.length === 0 || isSaving}
                                >
                                    <i className="codicon codicon-play" aria-hidden="true" />
                                    Enqueue {sweepPlan.runs.length} run{sweepPlan.runs.length === 1 ? '' : 's'}
                                </button>
                            </Tooltip>
                        </div>
                    }
                >
                    <p className="festim-hint">
                        Sweep one scalar case value across up to {FESTIM_MAX_SWEEP_RUNS} runs. Each run is a state clone with a stable label
                        and its own working folder; the mesh and CAD source never change.
                    </p>
                    <NukeFormRow label="Path" hint="Scalar Settings values, the constant temperature, or one boundary-condition value.">
                        <NukeSelect
                            ariaLabel="Sweep path"
                            value={sweepPathKey(sweepPath)}
                            onChange={(value) => changeSweepPath(value)}
                            options={sweepPathDescriptors.map((descriptor) => ({
                                value: sweepPathKey(descriptor.path),
                                label:
                                    descriptor.current !== undefined
                                        ? `${descriptor.label} — current ${formatSweepValue(descriptor.current)}${
                                              descriptor.unit !== undefined ? ` ${descriptor.unit}` : ''
                                          }`
                                        : descriptor.label
                            }))}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Plan name" hint="Shown in the Queue panel and as each run's directory group.">
                        <input
                            aria-label="Sweep plan name"
                            className="theia-input festim-text-input"
                            type="text"
                            value={sweepPlanName}
                            onChange={(event) => {
                                setSweepPlanName(event.target.value);
                                setSweepError(undefined);
                            }}
                        />
                    </NukeFormRow>
                    <div className="festim-sweep-values">
                        <div className="festim-sweep-values-head">
                            <strong>Values</strong>
                            <span className="festim-hint">
                                {sweepValues.length} / {FESTIM_MAX_SWEEP_RUNS}
                            </span>
                        </div>
                        {sweepValues.map((value, index) => (
                            <div className="festim-sweep-value-row" key={index}>
                                <span className="festim-sweep-value-index">{index + 1}</span>
                                <input
                                    aria-label={`Sweep value ${index + 1}`}
                                    className="theia-input festim-number-input"
                                    type="text"
                                    inputMode="decimal"
                                    value={value}
                                    onChange={(event) => updateSweepValue(index, event.target.value)}
                                />
                                <Tooltip content="Remove this value." position="left">
                                    <button
                                        type="button"
                                        className="theia-button secondary small"
                                        onClick={() => removeSweepValue(index)}
                                        disabled={sweepValues.length <= 1}
                                        aria-label={`Remove sweep value ${index + 1}`}
                                    >
                                        <i className="codicon codicon-close" aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            </div>
                        ))}
                        <button
                            type="button"
                            className="theia-button secondary festim-action-button festim-sweep-add-value"
                            onClick={addSweepValue}
                            disabled={sweepValues.length >= FESTIM_MAX_SWEEP_RUNS}
                        >
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add value</span>
                        </button>
                    </div>
                    <div className="festim-sweep-preview">
                        <h4>
                            <i className="codicon codicon-graph-line" aria-hidden="true" /> Preview
                        </h4>
                        {sweepPlan.errors.length > 0 && (
                            <div role="alert">
                                <ul className="festim-sweep-errors" aria-label="Sweep errors">
                                    {sweepPlan.errors.map((error, index) => (
                                        <li key={`${index}-${error}`}>
                                            <i className="codicon codicon-error" aria-hidden="true" />
                                            {error}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {sweepPlan.warnings.length > 0 && (
                            <div role="status">
                                <ul className="festim-sweep-warnings" aria-label="Sweep warnings">
                                    {sweepPlan.warnings.map((warning, index) => (
                                        <li key={`${index}-${warning}`}>
                                            <i className="codicon codicon-warning" aria-hidden="true" />
                                            {warning}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {sweepPlan.runs.length > 0 && (
                            <div className="festim-sweep-runs" role="list" aria-label="Sweep preview">
                                {sweepPlan.runs.map((run) => (
                                    <div className="festim-sweep-run" role="listitem" key={run.directoryName}>
                                        <span className="festim-sweep-run-label">{run.label}</span>
                                        <span className="festim-sweep-run-directory">{run.directoryName}</span>
                                    </div>
                                ))}
                            </div>
                        )}
                        {sweepError !== undefined && (
                            <p className="festim-error" role="alert">
                                {sweepError}
                            </p>
                        )}
                        <p className="festim-hint">
                            Each run writes into <code>sweep-runs/&lt;plan&gt;-&lt;timestamp&gt;/&lt;run&gt;/</code>, so outputs do not
                            overwrite each other. Completed runs record the existing export summary in run history under their value label.
                        </p>
                    </div>
                </NukeDialog>
            )}

            {clearHistoryOpen && (
                <NukeDialog
                    title="Clear run history"
                    maxWidth={520}
                    onClose={() => setClearHistoryOpen(false)}
                    footer={
                        <div className="festim-inline-controls">
                            <button type="button" className="theia-button secondary" onClick={() => setClearHistoryOpen(false)}>
                                Cancel
                            </button>
                            <button
                                type="button"
                                className="theia-button primary festim-run-history-clear-confirm"
                                onClick={clearRunHistory}
                            >
                                Clear history
                            </button>
                        </div>
                    }
                >
                    <p>
                        Remove all {runHistory.length} recorded run summar{runHistory.length === 1 ? 'y' : 'ies'} from this project? The
                        export CSVs on disk stay untouched.
                    </p>
                    <p className="festim-hint">This cannot be undone; the next successful run starts a new history.</p>
                </NukeDialog>
            )}
        </div>
    );
});
