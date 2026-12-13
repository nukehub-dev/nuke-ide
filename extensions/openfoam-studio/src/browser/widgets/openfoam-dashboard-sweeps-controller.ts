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
 * Sweep actions and refresh timer for the OpenFOAM dashboard.
 *
 * Owns sweep planning (`planSweep`), saved-sweep reads and the background
 * refresh timer (`readSweeps`, `refreshSweeps`), saving (`saveSweep`), the
 * run gate (`sweepRunReason`), the serial variant run loop (`runSweep`),
 * variant cancellation (`cancelSweepVariant`), comparison export
 * (`exportSweepComparison`), and the sweep reset (`resetSweeps`) that were
 * inline in the dashboard widget. This lives apart from the run-stream
 * controller because sweeps carry their own request/operation token and
 * cancelling state machine, independent of a streamed solver job.
 * Widget-owned state (draft, saved sweeps, selection, busy flags, and the
 * tokens) stays in the widget and is reached only through the injected
 * callbacks, so rendering remains a widget concern.
 *
 * @module openfoam-studio/browser/widgets
 */

import type {
    CancelFfnRunRequest,
    CancelFfnRunResult,
    FfnEnvironmentStatus,
    FfnFinding,
    RunFfnStreamStartResult
} from '../../common/openfoam-studio-protocol';
import type { OpenFOAMCustomState } from '../../common/openfoam-custom-state';
import { nextSweepVariant, OPENFOAM_SWEEP_PARAMETERS } from '../../common/openfoam-sweep';
import type {
    CreateFfnSweepRequest,
    FfnSweepExportRequest,
    FfnSweepExportResult,
    FfnSweepResult,
    ListFfnSweepsResult,
    OpenFOAMSweepParameter,
    SavedFfnSweep,
    StartFfnSweepVariantRequest
} from '../../common/openfoam-sweep';
import { runSweepGate } from './openfoam-dashboard-model';
import { customReadiness, customReadinessReason } from './openfoam-readiness-model';
import type { ProbeState } from './openfoam-readiness-model';
import { parseSweepValues, sweepParameterOptions } from './openfoam-sweep-model';

/** Delay before the next background sweep-list refresh, in milliseconds. */
export const OPENFOAM_SWEEP_REFRESH_INTERVAL_MS = 1500;

/** Delay between saved-attempt polls while a sweep variant is running, in milliseconds. */
export const OPENFOAM_SWEEP_VARIANT_POLL_INTERVAL_MS = 1200;

/** Planned sweep draft held by the widget. */
export interface OpenFOAMDashboardSweepDraft {
    parameter: OpenFOAMSweepParameter;
    values: number[];
}

/** Capabilities the sweeps controller needs from the hosting widget. */
export interface OpenFOAMDashboardSweepsControllerDeps {
    /** List the saved sweeps frozen into one project. */
    listSweeps: (projectFile: string) => Promise<ListFfnSweepsResult>;
    /** Freeze a planned sweep draft into the project run store. */
    createSweep: (request: CreateFfnSweepRequest) => Promise<FfnSweepResult>;
    /** Start one sweep variant through the backend. */
    startSweepVariant: (request: StartFfnSweepVariantRequest) => Promise<RunFfnStreamStartResult>;
    /** Ask the backend to cancel a running sweep variant job. */
    cancelRun: (request: CancelFfnRunRequest) => Promise<CancelFfnRunResult>;
    /** Export a sweep comparison through the backend. */
    exportSweep: (request: FfnSweepExportRequest) => Promise<FfnSweepExportResult>;
    /** Open an exported artifact through the widget's opener chain. */
    openArtifact: (file: string) => Promise<void>;
    /** Whether a sweep cancellation was requested for the current run loop. */
    getSweepStopRequested: () => boolean;
    /** Store whether a sweep cancellation was requested. */
    setSweepStopRequested: (requested: boolean) => void;
    /** Whether a sweep save is in flight. */
    getSweepSaving: () => boolean;
    /** Store whether a sweep save is in flight. */
    setSweepSaving: (saving: boolean) => void;
    /** Whether a sweep comparison export is in flight. */
    getSweepExporting: () => boolean;
    /** Store whether a sweep comparison export is in flight. */
    setSweepExporting: (exporting: boolean) => void;
    /** Whether a sweep variant cancellation is in flight. */
    getSweepCancelling: () => boolean;
    /** Store whether a sweep variant cancellation is in flight. */
    setSweepCancelling: (cancelling: boolean) => void;
    /** Current saved-sweep read token; stale reads are dropped. */
    getSweepRequest: () => number;
    /** Store the saved-sweep read token. */
    setSweepRequest: (request: number) => void;
    /** Current sweep operation token; stale completions are dropped. */
    getSweepOperation: () => number;
    /** Store the sweep operation token. */
    setSweepOperation: (operation: number) => void;
    /** Current planned sweep draft, or undefined when none is planned. */
    getSweepDraft: () => OpenFOAMDashboardSweepDraft | undefined;
    /** Store the planned sweep draft. */
    setSweepDraft: (draft: OpenFOAMDashboardSweepDraft | undefined) => void;
    /** Current saved sweeps for the active project. */
    getSavedSweeps: () => SavedFfnSweep[];
    /** Store the saved sweeps for the active project. */
    setSavedSweeps: (sweeps: SavedFfnSweep[]) => void;
    /** Selected saved sweep id, or undefined when none is selected. */
    getSelectedSweepId: () => string | undefined;
    /** Store the selected saved sweep id. */
    setSelectedSweepId: (sweepId: string | undefined) => void;
    /** Draft sweep parameter chosen in the planner, or undefined for the first option. */
    getSweepParameter: () => OpenFOAMSweepParameter | undefined;
    /** Store the draft sweep parameter (cleared by a reset). */
    setSweepParameter: (parameter: OpenFOAMSweepParameter | undefined) => void;
    /** Raw comma-separated sweep values text from the planner. */
    getSweepValues: () => string;
    /** Store the raw sweep values text (cleared by a reset). */
    setSweepValues: (values: string) => void;
    /** Store the planner findings from the latest `planSweep`. */
    setSweepFindings: (findings: FfnFinding[]) => void;
    /** Store the storage findings from the latest saved-sweep read. */
    setSweepStorageFindings: (findings: FfnFinding[]) => void;
    /** Current sweep error text, or undefined when there is none. */
    getSweepError: () => string | undefined;
    /** Store the sweep error text. */
    setSweepError: (error: string | undefined) => void;
    /** Whether a sweep variant run loop is currently busy. */
    getSweepBusy: () => boolean;
    /** Store whether a sweep variant run loop is currently busy. */
    setSweepBusy: (busy: boolean) => void;
    /** Saved project path from the state manager, or undefined when unsaved. */
    getProjectFile: () => string | undefined;
    /** Whether the active project has unsaved changes. */
    isProjectDirty: () => boolean;
    /** Whether the hosting widget has been disposed. */
    isDisposed: () => boolean;
    /** Whether the dashboard is currently shown. */
    isDashboardActive: () => boolean;
    /** Whether the Sweeps tab is the active tab. */
    isSweepsTabActive: () => boolean;
    /** Template id scoping the draft parameter options (`custom` for custom cases). */
    getSweepTemplateId: () => string;
    /** Active custom project state, or undefined for template projects. */
    getCustomProject: () => OpenFOAMCustomState | undefined;
    /** Latest custom runtime probe state, used by the custom sweep gate. */
    getCustomProbe: () => ProbeState;
    /** Whether a solver run is currently busy. */
    isRunBusy: () => boolean;
    /** Whether a custom case action is currently busy. */
    isCustomBusy: () => boolean;
    /** Whether a case build is currently running. */
    isBuildBusy: () => boolean;
    /** Whether a results summary is currently running. */
    isSummarizeBusy: () => boolean;
    /** Latest environment probe, used by the template sweep gate. */
    getEnvironment: () => FfnEnvironmentStatus | undefined;
    /** Format an unknown thrown error for the sweep error surface. */
    errorMessage: (error: unknown) => string;
    /** Re-render the widget. */
    refresh: () => void;
    /** Override for timers; defaults to the global `setTimeout`. */
    setTimeoutFn?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
    /** Override for clearing timers; defaults to the global `clearTimeout`. */
    clearTimeoutFn?: (handle: ReturnType<typeof setTimeout> | undefined) => void;
}

/** Sweep planning, saving, running, cancelling, exporting, and refresh for one project. */
export class OpenFOAMDashboardSweepsController {
    private sweepRefreshTimer?: ReturnType<typeof setTimeout>;

    constructor(private readonly deps: OpenFOAMDashboardSweepsControllerDeps) {}

    /** Currently selected saved sweep, if any. */
    public selectedSweep(): SavedFfnSweep | undefined {
        return this.deps.getSavedSweeps().find((sweep) => sweep.id === this.deps.getSelectedSweepId());
    }

    /** Draft parameter for the planner: the chosen option, else the first available. */
    public draftSweepParameter(): OpenFOAMSweepParameter | undefined {
        const options = sweepParameterOptions(this.deps.getSweepTemplateId());
        return options.find((option) => option === this.deps.getSweepParameter()) ?? options[0];
    }

    /** Parse the planner values into a draft, or surface the parse findings. */
    public planSweep(): void {
        const parameter = this.draftSweepParameter();
        if (parameter === undefined) {
            return;
        }
        const { values, findings } = parseSweepValues(parameter, this.deps.getSweepValues());
        this.deps.setSweepFindings(findings);
        this.deps.setSweepError(undefined);
        this.deps.setSweepDraft(findings.length === 0 ? { parameter, values } : undefined);
        this.deps.refresh();
    }

    /** Read the saved sweeps for one project, dropping stale or disposed reads. */
    public async readSweeps(projectFile: string): Promise<SavedFfnSweep[] | undefined> {
        const request = this.deps.getSweepRequest() + 1;
        this.deps.setSweepRequest(request);
        const response = await this.deps.listSweeps(projectFile);
        if (this.deps.isDisposed() || request !== this.deps.getSweepRequest() || this.deps.getProjectFile() !== projectFile) {
            return undefined;
        }
        this.deps.setSavedSweeps(response.sweeps);
        this.deps.setSweepStorageFindings(response.success ? response.findings : []);
        if (this.deps.getSelectedSweepId() === undefined) {
            this.deps.setSelectedSweepId(response.sweeps[0]?.id);
        }
        this.deps.refresh();
        if (!response.success) {
            throw new Error(response.findings[0]?.message ?? 'Could not read saved sweeps.');
        }
        return response.sweeps;
    }

    /** Reload the saved sweeps and keep refreshing while a variant is running. */
    public async refreshSweeps(): Promise<void> {
        this.stopSweepRefreshTimer();
        const projectFile = this.deps.getProjectFile();
        if (projectFile === undefined || this.deps.getSweepBusy()) {
            return;
        }
        try {
            await this.readSweeps(projectFile);
        } catch (error) {
            if (this.deps.getProjectFile() === projectFile && !this.deps.isDisposed()) {
                this.deps.setSweepError(this.deps.errorMessage(error));
                this.deps.refresh();
            }
        }
        if (
            this.deps.isSweepsTabActive() &&
            this.deps.isDashboardActive() &&
            !this.deps.isDisposed() &&
            !this.deps.getSweepBusy() &&
            this.sweepRunningAttempt()?.status === 'running'
        ) {
            this.sweepRefreshTimer = this.setTimeout(() => void this.refreshSweeps(), OPENFOAM_SWEEP_REFRESH_INTERVAL_MS);
        }
    }

    /** Latest attempt of the next unfinished variant of the selected sweep. */
    public sweepRunningAttempt() {
        return nextSweepVariant(this.selectedSweep())?.attempts.at(-1);
    }

    /** Stop the background refresh timer without changing the sweep state. */
    public stopSweepRefreshTimer(): void {
        if (this.sweepRefreshTimer !== undefined) {
            this.clearTimeout(this.sweepRefreshTimer);
            this.sweepRefreshTimer = undefined;
        }
    }

    /** Clear the background refresh timer; call on widget dispose. */
    public dispose(): void {
        this.stopSweepRefreshTimer();
    }

    /** Clear every sweep field and invalidate in-flight sweep work. */
    public resetSweeps(): void {
        this.stopSweepRefreshTimer();
        this.deps.setSweepRequest(this.deps.getSweepRequest() + 1);
        this.deps.setSweepOperation(this.deps.getSweepOperation() + 1);
        this.deps.setSweepDraft(undefined);
        this.deps.setSavedSweeps([]);
        this.deps.setSelectedSweepId(undefined);
        this.deps.setSweepParameter(undefined);
        this.deps.setSweepValues('');
        this.deps.setSweepFindings([]);
        this.deps.setSweepStorageFindings([]);
        this.deps.setSweepError(undefined);
        this.deps.setSweepBusy(false);
        this.deps.setSweepStopRequested(false);
        this.deps.setSweepSaving(false);
        this.deps.setSweepExporting(false);
        this.deps.setSweepCancelling(false);
    }

    /** Freeze the planned draft into the project run store. */
    public async saveSweep(): Promise<void> {
        const projectFile = this.deps.getProjectFile();
        const draft = this.deps.getSweepDraft();
        if (projectFile === undefined || draft === undefined || this.deps.isProjectDirty() || this.deps.getSweepSaving()) {
            return;
        }
        const operation = this.deps.getSweepOperation();
        this.deps.setSweepSaving(true);
        this.deps.setSweepError(undefined);
        this.deps.refresh();
        try {
            const response = await this.deps.createSweep({ projectFile, ...draft });
            if (this.deps.getSweepOperation() !== operation || this.deps.isDisposed()) {
                return;
            }
            if (!response.sweep) {
                throw new Error(response.findings[0]?.message ?? 'Could not save the sweep.');
            }
            this.deps.setSweepRequest(this.deps.getSweepRequest() + 1);
            const saved = response.sweep;
            this.deps.setSavedSweeps([saved, ...this.deps.getSavedSweeps().filter((sweep) => sweep.id !== saved.id)]);
            this.deps.setSelectedSweepId(response.sweep.id);
            this.deps.setSweepDraft(undefined);
        } catch (error) {
            if (this.deps.getSweepOperation() === operation) {
                this.deps.setSweepError(this.deps.errorMessage(error));
            }
        } finally {
            if (this.deps.getSweepOperation() === operation) {
                this.deps.setSweepSaving(false);
                this.deps.refresh();
            }
        }
    }

    /** Reason the selected sweep cannot run yet, or undefined when it may run. */
    public sweepRunReason(sweep: SavedFfnSweep | undefined): string | undefined {
        if (sweep === undefined) {
            return this.deps.getSweepDraft() ? 'Save the sweep before running it.' : 'Plan and save a sweep before running it.';
        }
        const variant = nextSweepVariant(sweep);
        if (variant === undefined) {
            return 'All sweep variants completed.';
        }
        if (OPENFOAM_SWEEP_PARAMETERS[sweep.parameter].templateId === 'custom') {
            if (
                this.deps.isRunBusy() ||
                this.deps.isCustomBusy() ||
                this.deps.getSweepBusy() ||
                variant.attempts.at(-1)?.status === 'running'
            ) {
                return 'Wait for the current solver operation.';
            }
            const draft = this.deps.getCustomProject();
            if (draft?.kind !== 'custom') {
                return 'Open the authored heated or fluid–solid case.';
            }
            return customReadinessReason(
                customReadiness({
                    action: 'local',
                    probe: this.deps.getCustomProbe(),
                    mesh: { kind: 'block' },
                    solver: sweep.customSolver ?? 'buoyantPimpleFoam',
                    processes: sweep.processes
                })
            );
        }
        return runSweepGate({
            hasPlan: true,
            environment: this.deps.getEnvironment(),
            processes: sweep.processes,
            projectFile: this.deps.getProjectFile(),
            busy: this.deps.getSweepBusy() || variant.attempts.at(-1)?.status === 'running',
            otherActionBusy: this.deps.isBuildBusy() || this.deps.isRunBusy() || this.deps.isSummarizeBusy()
        }).reason;
    }

    /** Run the remaining variants of the selected sweep one at a time. */
    public async runSweep(): Promise<void> {
        const projectFile = this.deps.getProjectFile();
        const active = this.selectedSweep();
        if (projectFile === undefined || active === undefined || this.sweepRunReason(active) !== undefined) {
            return;
        }
        const operation = this.deps.getSweepOperation() + 1;
        this.deps.setSweepOperation(operation);
        this.deps.setSweepBusy(true);
        this.deps.setSweepStopRequested(false);
        this.deps.setSweepError(undefined);
        this.stopSweepRefreshTimer();
        this.deps.refresh();
        const current = () => !this.deps.isDisposed() && operation === this.deps.getSweepOperation();
        try {
            let sweep: SavedFfnSweep | undefined = active;
            let variant = nextSweepVariant(sweep);
            let retryRunId = variant?.attempts.at(-1)?.runId;
            while (current() && variant !== undefined) {
                const { index, attempts } = variant;
                const response = await this.deps.startSweepVariant({ projectFile, sweepId: active.id, index, retryRunId });
                if (!response.success) {
                    throw new Error(response.error ?? response.findings[0]?.message ?? 'Could not start the sweep variant.');
                }
                retryRunId = undefined;
                while (current()) {
                    sweep = (await this.readSweeps(projectFile))?.find((entry) => entry.id === active.id);
                    if (!current()) {
                        return;
                    }
                    const last = sweep?.variants[index - 1]?.attempts[attempts.length];
                    if (last === undefined) {
                        throw new Error('The solver started but its saved attempt could not be read.');
                    }
                    if (last.status !== 'running') {
                        if (last.status !== 'succeeded') {
                            return;
                        }
                        break;
                    }
                    await this.delay(OPENFOAM_SWEEP_VARIANT_POLL_INTERVAL_MS);
                }
                variant = nextSweepVariant(sweep);
                if (this.deps.getSweepStopRequested() || variant?.attempts.length) {
                    return;
                }
            }
        } catch (error) {
            if (current()) {
                this.deps.setSweepError(this.deps.errorMessage(error));
            }
        } finally {
            if (current()) {
                this.deps.setSweepBusy(false);
                this.deps.refresh();
                void this.refreshSweeps();
            }
        }
    }

    /** Cancel the running variant job; the run loop observes the stop request. */
    public async cancelSweepVariant(jobId: string): Promise<void> {
        const operation = this.deps.getSweepOperation();
        this.deps.setSweepStopRequested(true);
        this.deps.setSweepCancelling(true);
        this.deps.setSweepError(undefined);
        this.deps.refresh();
        try {
            const result = await this.deps.cancelRun({ jobId });
            if (!result.success) {
                throw new Error(result.error ?? result.findings[0]?.message ?? 'Could not cancel the sweep variant.');
            }
        } catch (error) {
            if (this.deps.getSweepOperation() === operation) {
                this.deps.setSweepError(this.deps.errorMessage(error));
            }
        } finally {
            if (this.deps.getSweepOperation() === operation) {
                this.deps.setSweepCancelling(false);
                this.deps.refresh();
                void this.refreshSweeps();
            }
        }
    }

    /** Export a saved sweep comparison and open the resulting artifact. */
    public async exportSweepComparison(sweepId: string, format: 'csv' | 'json'): Promise<void> {
        const projectFile = this.deps.getProjectFile();
        if (projectFile === undefined) {
            return;
        }
        const operation = this.deps.getSweepOperation();
        this.deps.setSweepExporting(true);
        this.deps.setSweepError(undefined);
        this.deps.refresh();
        try {
            const result = await this.deps.exportSweep({ projectFile, sweepId, format });
            if (this.deps.getSweepOperation() !== operation || this.deps.isDisposed()) {
                return;
            }
            if (result.artifact === undefined) {
                throw new Error(result.findings[0]?.message ?? 'Could not export the sweep comparison.');
            }
            await this.deps.openArtifact(result.artifact);
        } catch (error) {
            if (this.deps.getSweepOperation() === operation) {
                this.deps.setSweepError(this.deps.errorMessage(error));
            }
        } finally {
            if (this.deps.getSweepOperation() === operation) {
                this.deps.setSweepExporting(false);
                this.deps.refresh();
            }
        }
    }

    private setTimeout(callback: () => void, milliseconds: number): ReturnType<typeof setTimeout> {
        const setTimeoutFn = this.deps.setTimeoutFn ?? ((cb: () => void, ms: number) => globalThis.setTimeout(cb, ms));
        return setTimeoutFn(callback, milliseconds);
    }

    private clearTimeout(handle: ReturnType<typeof setTimeout> | undefined): void {
        const clearTimeoutFn = this.deps.clearTimeoutFn ?? ((h: ReturnType<typeof setTimeout> | undefined) => globalThis.clearTimeout(h));
        clearTimeoutFn(handle);
    }

    private delay(milliseconds: number): Promise<void> {
        return new Promise<void>((resolve) => {
            this.setTimeout(resolve, milliseconds);
        });
    }
}
