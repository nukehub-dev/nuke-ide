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
 * sample count, units, and surface/volume target per authored export. Field
 * files (`.vtkhdf` / `.vtx` / `.xdmf`) appear in the artifact chips; clicking
 * one opens the native VTK viewer, which converts the latest step and exposes
 * its point arrays for colour-by.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import * as path from 'path';
import type { CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { URI } from '@theia/core/lib/common/uri';
import type { NukeContextActionRegistry } from 'nuke-core/lib/common/nuke-context-action-protocol';
import { NukeEmptyState, NukeFormRow, NukePanel, NukeSection, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimRunConfig, FestimState, FestimValidationResult } from '../../../../common/festim-state-schema';
import { normalizeFestimHosts, normalizeFestimRunConfig } from '../../../../common/festim-state-schema';
import { checkParallelGuards, describeFestimParallelism, describeSerialFestimBanner } from '../../../../common/festim-run-command';
import { computeReadinessFromChecklist, computeSetupChecklist } from '../../../../common/run-readiness';
import type { FestimFrontendService } from '../../../festim-frontend-service';
import type { FestimEnvironmentService, FestimEnvironmentStatus } from '../../../festim-environment-service';
import { FestimPythonExporter } from '../../../script-generator/python-exporter';
import { buildFestimNukeAiGroups } from '../nuke-ai-actions';
import { isCsvFileName, parseDerivedCsv, parseProfileCsv } from './festim-permeation-state';
import { buildFestimExportSummary, formatSummaryNumber, FestimSummaryCsvSource } from './results-summary';
import { FestimGuide } from './festim-guide';
import { FESTIM_DASHBOARD_TABS } from './tab-registry';

export interface ResultsTabProps {
    state: FestimState;
    projectDirectory?: string;
    onChange: (next: FestimState) => void;
    /** Dashboard tab identifier to activate when the user jumps to a fix. */
    onJumpToTab?: (tabId: string) => void;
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
    /** Open a written artifact; XDMF/VTKHDF/VTX route to the native VTK viewer. */
    onOpenArtifact?: (path: string) => void;
    /** Notify the dashboard when a run starts or stops so header actions stay in sync. */
    onRunningChange?: (running: boolean) => void;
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

function NativeCsvChart({
    rows,
    xLabel,
    yLabel
}: {
    rows: Array<{ t: number; value: number }>;
    xLabel: string;
    yLabel: string;
}): React.ReactElement {
    const width = 680;
    const height = 240;
    const left = 64;
    const right = 20;
    const top = 18;
    const bottom = 38;
    const plotWidth = width - left - right;
    const plotHeight = height - top - bottom;
    const xs = rows.map((row) => row.t);
    const ys = rows.map((row) => row.value);
    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);
    const yMin = Math.min(...ys);
    const yMax = Math.max(...ys);
    const xSpan = xMax - xMin || 1;
    const ySpan = yMax - yMin || 1;
    const xAt = (value: number): number => left + ((value - xMin) / xSpan) * plotWidth;
    const yAt = (value: number): number => top + plotHeight - ((value - yMin) / ySpan) * plotHeight;
    const points = rows.map((row) => `${xAt(row.t)},${yAt(row.value)}`);
    const formatTick = (value: number): string => {
        const magnitude = Math.abs(value);
        if (magnitude !== 0 && (magnitude >= 1e4 || magnitude < 1e-3)) {
            return value.toExponential(1);
        }
        return Number(value.toPrecision(3)).toString();
    };
    // A half-span increment can collapse into the endpoint at large magnitudes
    // (the gap falls below the double's ULP), so drop repeated tick values.
    const uniqueTicks = (values: number[]): number[] => [...new Set(values)];
    const xTicks = uniqueTicks([xMin, xMin + xSpan / 2, xMax]);
    const yTicks = uniqueTicks([yMin, yMin + ySpan / 2, yMax]);
    return (
        <figure className="festim-chart">
            <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${yLabel} versus ${xLabel}`} className="festim-chart-svg">
                {xTicks.map((tick) => (
                    <line
                        key={`x-grid-${tick}`}
                        x1={xAt(tick)}
                        x2={xAt(tick)}
                        y1={top}
                        y2={top + plotHeight}
                        className="festim-chart-grid"
                    />
                ))}
                {yTicks.map((tick) => (
                    <line
                        key={`y-grid-${tick}`}
                        x1={left}
                        x2={left + plotWidth}
                        y1={yAt(tick)}
                        y2={yAt(tick)}
                        className="festim-chart-grid"
                    />
                ))}
                <line x1={left} x2={left} y1={top} y2={top + plotHeight} className="festim-chart-axis" />
                <line x1={left} x2={left + plotWidth} y1={top + plotHeight} y2={top + plotHeight} className="festim-chart-axis" />
                <polyline points={points.join(' ')} fill="none" strokeWidth="2" className="festim-chart-line" />
                {rows.length <= 24 &&
                    rows.map((row, index) => (
                        <circle key={index} cx={xAt(row.t)} cy={yAt(row.value)} r="2" className="festim-chart-point" />
                    ))}
                {xTicks.map((tick) => (
                    <text key={`x-label-${tick}`} x={xAt(tick)} y={height - 10} textAnchor="middle" className="festim-chart-tick">
                        {formatTick(tick)}
                    </text>
                ))}
                {yTicks.map((tick) => (
                    <text key={`y-label-${tick}`} x={left - 8} y={yAt(tick) + 4} textAnchor="end" className="festim-chart-tick">
                        {formatTick(tick)}
                    </text>
                ))}
            </svg>
            <figcaption className="festim-chart-caption">
                {yLabel} vs {xLabel} ({rows.length} rows)
            </figcaption>
        </figure>
    );
}

/** Format elapsed seconds as mm:ss. */
function formatElapsed(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds));
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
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

/** Parse the last solver step `step N/M` from a log tail when present. */
function parseStepProgress(logText: string): { step: number; total: number } | undefined {
    const matches = [...logText.matchAll(/\bstep\s+(\d+)\s*\/\s*(\d+)\b/gi)];
    const last = matches[matches.length - 1];
    if (last === undefined) {
        return undefined;
    }
    const step = Number(last[1]);
    const total = Number(last[2]);
    if (!Number.isFinite(step) || !Number.isFinite(total) || total <= 0) {
        return undefined;
    }
    return { step, total };
}

/** Parse the last simulated time `t = <value>` from a log tail when present. */
function parseTimeProgress(logText: string, finalTime: number | undefined): { t: number; total: number } | undefined {
    if (finalTime === undefined || !Number.isFinite(finalTime) || finalTime <= 0) {
        return undefined;
    }
    const matches = [...logText.matchAll(/\bt\s*=\s*([\d.eE+-]+)/g)];
    const last = matches[matches.length - 1];
    if (last === undefined) {
        return undefined;
    }
    const t = Number(last[1]);
    if (!Number.isFinite(t)) {
        return undefined;
    }
    return { t, total: finalTime };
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
    const [jobId, setJobId] = React.useState<string | undefined>(undefined);
    const [logTail, setLogTail] = React.useState<string>('');
    const [outputFiles, setOutputFiles] = React.useState<string[]>([]);
    const [chartRows, setChartRows] = React.useState<Array<{ t: number; value: number }>>([]);
    const [chartTitle, setChartTitle] = React.useState<string>('');
    const [isProfile, setIsProfile] = React.useState(false);
    const [summarySources, setSummarySources] = React.useState<FestimSummaryCsvSource[]>([]);
    const [copied, setCopied] = React.useState(false);
    const [logFilter, setLogFilter] = React.useState('');
    const [consoleMaximized, setConsoleMaximized] = React.useState(false);
    const [checklistCollapsedOverride, setChecklistCollapsedOverride] = React.useState<boolean | undefined>(undefined);
    const [elapsedSeconds, setElapsedSeconds] = React.useState(0);
    const [isValidating, setIsValidating] = React.useState(false);
    const [validation, setValidation] = React.useState<FestimValidationResult | undefined>(undefined);
    const [validationError, setValidationError] = React.useState<string | undefined>(undefined);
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
        // Findings describe the snapshot they were computed from; clear them on edits.
        setValidation(undefined);
        setValidationError(undefined);
        setRunFailure(undefined);
    }, [state]);

    const summaryRequestRef = React.useRef(0);
    /**
     * Read every CSV artifact once per run. The summary rows are rebuilt from
     * these cached texts when exports or subdomain names change, so a rename
     * never re-reads the files.
     */
    const loadExportSummarySources = React.useCallback(
        async (files: string[]): Promise<void> => {
            const request = summaryRequestRef.current + 1;
            summaryRequestRef.current = request;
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
            if (summaryRequestRef.current !== request) {
                return;
            }
            setSummarySources(sources.filter((source): source is FestimSummaryCsvSource => source !== undefined));
        },
        [props.fileService]
    );
    React.useEffect(() => {
        void loadExportSummarySources(outputFiles);
    }, [loadExportSummarySources, outputFiles]);
    const exportSummaryRows = React.useMemo(() => buildFestimExportSummary(state, summarySources), [state, summarySources]);

    const pollIntervalRef = React.useRef<number | undefined>(undefined);
    const elapsedIntervalRef = React.useRef<number | undefined>(undefined);
    const runStartedAtRef = React.useRef<number>(0);
    const consoleContentRef = React.useRef<HTMLDivElement>(null);
    const consolePanelRef = React.useRef<HTMLDivElement>(null);

    const exporter = React.useMemo(() => new FestimPythonExporter(), []);
    const modelPy = React.useMemo(() => exporter.generate(state), [exporter, state]);

    const checklist = React.useMemo(() => computeSetupChecklist(state), [state]);
    const readiness = React.useMemo(() => computeReadinessFromChecklist(checklist), [checklist]);
    const configuredCount = checklist.filter((item) => item.done).length;
    // Keep the checklist visible by default; the header toggle can still collapse it.
    const checklistCollapsed = checklistCollapsedOverride ?? false;
    const firstMissing = checklist.find((item) => !item.done);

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

    /** MPI launch controls forwarded to the backend for this run. */
    const runMpi = React.useMemo(() => {
        const processes = runConfig.processes ?? 1;
        const hosts = runConfig.hosts ?? [];
        return hosts.length > 0 ? { processes, hosts } : { processes };
    }, [runConfig]);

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
            setChartTitle(path.basename(choice));
            setIsProfile(profile);
        } catch {
            setChartRows([]);
        }
    };

    /** Poll the working directory for a run log while a run is in flight (2s). */
    const pollRunLog = async (): Promise<void> => {
        const directory = props.projectDirectory;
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
        if (content) {
            content.scrollTop = content.scrollHeight;
        }
    }, [displayText]);

    const stepProgress = React.useMemo(() => parseStepProgress(displayText), [displayText]);
    const timeProgress = React.useMemo(
        () => parseTimeProgress(displayText, state.settings.finalTime),
        [displayText, state.settings.finalTime]
    );
    const progressFraction =
        stepProgress !== undefined
            ? Math.min(1, Math.max(0, stepProgress.step / stepProgress.total))
            : timeProgress !== undefined
              ? Math.min(1, Math.max(0, timeProgress.t / timeProgress.total))
              : undefined;

    const runCase = async (directoryOverride?: string): Promise<void> => {
        const directory = directoryOverride ?? props.projectDirectory;
        if (directory === undefined) {
            props.messageService.warn('Save the project before running; the run needs a working directory.', { timeout: 4000 });
            return;
        }
        const currentJobId = `festim-${Date.now()}`;
        setIsRunning(true);
        props.onRunningChange?.(true);
        setJobId(currentJobId);
        setLogTail('Generating model.py...\n');
        setLogFilter('');
        setChartRows([]);
        setRunFailure(undefined);
        setElapsedSeconds(0);
        window.requestAnimationFrame(() => consolePanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        runStartedAtRef.current = Date.now();
        elapsedIntervalRef.current = window.setInterval(() => {
            setElapsedSeconds((Date.now() - runStartedAtRef.current) / 1000);
        }, 1000);
        try {
            const generated = await props.frontendService.generateModelPy({
                state,
                outputDirectory: directory,
                projectDirectory: directory,
                pythonCommand: environmentStatus.pythonCommand,
                overwrite: true
            });
            if (!generated.success) {
                const failure = generated.error ?? 'model.py generation failed.';
                setRunFailure(failure);
                appendLog(`\nRun failed: ${failure}\n`);
                props.messageService.error(failure);
                return;
            }
            appendLog(generated.modelPyPath !== undefined ? `Generated ${generated.modelPyPath}\n` : 'Generated model.py\n');
            if (generated.warnings !== undefined && generated.warnings.length > 0) {
                appendLog(`Warnings: ${generated.warnings.join('; ')}\n`);
            }
            appendLog(`Running model.py (${describeFestimParallelism(runMpi)})...\n`);
            startRunPolling();
            const result = await props.frontendService.runCase({
                workingDirectory: directory,
                scriptPath: generated.modelPyPath,
                pythonCommand: environmentStatus.pythonCommand,
                mpi: runMpi,
                state,
                jobId: currentJobId
            });
            stopRunPolling();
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
            if (result.outputFiles !== undefined && result.outputFiles.length > 0) {
                setOutputFiles(result.outputFiles);
                await loadChart(result.outputFiles);
            }
            if (result.success) {
                setRunFailure(undefined);
                appendLog('\nRun complete.\n');
                props.messageService.info('FESTIM run complete.', { timeout: 3000 });
            } else if (result.error === 'Job cancelled.') {
                appendLog('\nRun cancelled.\n');
                props.messageService.info('FESTIM run cancelled.', { timeout: 3000 });
            } else {
                const failure = extractRunFailure(result.stdout, result.stderr, result.error);
                setRunFailure(failure);
                appendLog(`\nRun failed: ${failure ?? 'unknown error'}\n`);
                props.messageService.error(failure ?? 'FESTIM run failed.');
            }
        } catch (error) {
            stopRunPolling();
            const message = error instanceof Error ? error.message : String(error);
            setRunFailure(message);
            appendLog(`\nError: ${message}\n`);
            props.messageService.error(message);
        } finally {
            setIsRunning(false);
            setJobId(undefined);
            props.onRunningChange?.(false);
        }
    };

    /** Save an unsaved project, then run the case in the saved directory. */
    const saveAndRun = async (): Promise<void> => {
        if (isRunning || isSaving) {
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
        if (directory === undefined) {
            return;
        }
        await runCase(directory);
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
        if (jobId === undefined) {
            return;
        }
        try {
            const cancelled = await props.frontendService.cancelJob({ jobId });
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

    const clearConsole = (): void => {
        setLogTail('');
        setLogFilter('');
    };

    const tabLabel = (tabId: string | undefined): string => FESTIM_DASHBOARD_TABS.find((tab) => tab.id === tabId)?.label ?? tabId ?? '';

    const meshKind = state.mesh[0]?.kind;
    const nukeAiGroups = buildFestimNukeAiGroups(props.contextActions, props.commands);

    // Keep the latest closures available to the dashboard tab-bar toolbar
    // without re-registering the imperative handle on every render.
    const toolbarActionsRef = React.useRef<ResultsTabHandle>({
        saveAndRun: async () => undefined,
        stop: async () => undefined,
        validate: async () => undefined
    });
    toolbarActionsRef.current = {
        saveAndRun,
        stop: stopCase,
        validate: validateCase
    };
    React.useImperativeHandle(
        ref,
        () => ({
            saveAndRun: () => toolbarActionsRef.current.saveAndRun(),
            stop: () => toolbarActionsRef.current.stop(),
            validate: () => toolbarActionsRef.current.validate()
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
                    'Watch the run log and inspect the Export summary and CSV chart when the run completes.'
                ]}
            >
                FESTIM runs locally in the selected Python environment. This tab owns the run, validation, log, and results chart; authoring
                stays in the physics tabs.
            </FestimGuide>
            <NukePanel title="Environment">
                <div className="festim-environment-card">
                    <div className="festim-environment-main">
                        {environmentStatus.checking === true ? (
                            <span className="status-running">
                                <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                                Checking environment…
                            </span>
                        ) : (
                            <span className={`readiness-pill ${environmentStatus.ready ? 'ready' : 'not-ready'}`}>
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
                            <p className="festim-warning">
                                Missing packages: {environmentStatus.missingPackages.join(', ')}. Install them or choose another
                                environment.
                            </p>
                        )}
                        {environmentStatus.error !== undefined && !environmentStatus.ready && (
                            <p className="festim-warning">{environmentStatus.error}</p>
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
                            <span className="status-running">
                                <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                                Running — elapsed {formatElapsed(elapsedSeconds)}
                            </span>
                        ) : isValidating ? (
                            <span className="status-running">
                                <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                                Validating…
                            </span>
                        ) : validation !== undefined && !validation.valid ? (
                            <span className="readiness-pill not-ready">
                                <i className="codicon codicon-error" aria-hidden="true" /> Validation failed
                            </span>
                        ) : environmentStatus.checking === true ? (
                            <span className="status-running">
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
                        {checklist.map((item) => (
                            <span key={item.id} className={`checklist-chip ${item.done ? 'done' : 'missing'}`}>
                                <i className={`codicon codicon-${item.done ? 'check' : 'circle-outline'}`} aria-hidden="true" />
                                {item.label}
                                {item.detail !== undefined && <em>{item.detail}</em>}
                                {!item.done && item.fixAction !== undefined && props.onJumpToTab !== undefined && (
                                    <Tooltip content={`Open the ${tabLabel(item.fixAction)} tab to fix this section`} position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary small jump-to-fix"
                                            onClick={() => props.onJumpToTab?.(item.fixAction ?? '')}
                                        >
                                            Fix
                                        </button>
                                    </Tooltip>
                                )}
                            </span>
                        ))}
                    </div>
                )}
                {!checklistCollapsed && firstMissing !== undefined && (
                    <div className="first-missing">
                        <i className="codicon codicon-warning" aria-hidden="true" />
                        <span>
                            First missing: <strong>{firstMissing.label}</strong> ({firstMissing.detail ?? 'Not configured'}).{' '}
                            {MISSING_HINT[firstMissing.id] ?? ''}
                        </span>
                        {firstMissing.fixAction !== undefined && props.onJumpToTab !== undefined && (
                            <Tooltip content={`Open the ${tabLabel(firstMissing.fixAction)} tab`} position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary small"
                                    onClick={() => props.onJumpToTab?.(firstMissing.fixAction ?? '')}
                                >
                                    Go to {tabLabel(firstMissing.fixAction)}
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
                            content={
                                !environmentReady
                                    ? 'Select a Python environment with FESTIM and DOLFINx before running.'
                                    : runGuards.refused !== undefined
                                      ? 'Resolve the parallel hazard below (or run serially) before starting.'
                                      : props.projectDirectory === undefined
                                        ? 'Save the project, then generate model.py and run the case.'
                                        : 'Generate model.py and run the case.'
                            }
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button primary festim-run-button"
                                onClick={() => void saveAndRun()}
                                disabled={isRunning || isSaving || !environmentReady || runGuards.refused !== undefined}
                            >
                                <i className={`codicon codicon-${isSaving ? 'sync codicon-spin' : 'play'}`} aria-hidden="true" />
                                <span className="festim-action-label">
                                    {isSaving
                                        ? 'Saving...'
                                        : isRunning
                                          ? 'Running...'
                                          : props.projectDirectory === undefined
                                            ? 'Save & Run'
                                            : 'Run Simulation'}
                                </span>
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
                            {validation.issues.length > 0 && (
                                <ul className="festim-validation-list">
                                    {validation.issues.slice(0, 6).map((issue, index) => (
                                        <li key={`${issue.code ?? 'finding'}-${index}`} className={issue.severity}>
                                            <span className="festim-validation-severity">{issue.severity}</span>
                                            {issue.message}
                                            {issue.suggestion !== undefined && <em> {issue.suggestion}</em>}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}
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
                                        ? `Step ${stepProgress.step} / ${stepProgress.total}`
                                        : timeProgress !== undefined
                                          ? `t = ${timeProgress.t} s`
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
                <div className={`console-panel${consoleMaximized ? ' maximized' : ''}`} ref={consolePanelRef}>
                    <div className="console-header">
                        <h4>
                            <i className="codicon codicon-terminal" aria-hidden="true" /> Run log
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
                    <div className="console-content" ref={consoleContentRef}>
                        {displayText.trim().length > 0 ? (
                            <pre className="console-log">
                                {displayText.split('\n').map((line, index) => {
                                    const lower = line.toLowerCase();
                                    const tone =
                                        lower.includes('error') || lower.includes('failed') || lower.includes('exception')
                                            ? 'error'
                                            : lower.includes('warn')
                                              ? 'warn'
                                              : '';
                                    return (
                                        <div key={index} className={`console-line ${tone}`}>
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

            <NukePanel title="Results chart">
                {chartRows.length > 1 ? (
                    <NativeCsvChart rows={chartRows} xLabel={isProfile ? 'x (m)' : 't (s)'} yLabel={chartTitle || 'value'} />
                ) : (
                    <NukeEmptyState
                        icon="graph-line"
                        title="No chart data"
                        message="Run the case to write inventory CSVs. The chart reads the first CSV (`TotalVolume` / `AverageVolume`) or the profile CSV."
                        hint="CSV charts only; click a field-file artifact above for the 3D view."
                    />
                )}
            </NukePanel>

            <NukePanel title="model.py preview">
                <NukeSection title="Generated script" icon="code">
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
                    <pre aria-label="Generated model.py" className="festim-code-preview">
                        {modelPy}
                    </pre>
                </NukeSection>
            </NukePanel>
        </div>
    );
});
