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
 * Results-summary flow for the OpenFOAM dashboard.
 *
 * Owns the summary gate (`activeSummaryGate`), the case-directory derivation
 * (`summaryCaseDirectory`), the blocking summarize request
 * (`summarizeResults`), the Results-tab projection (`resultsSummary`), and the
 * summarize-then-reveal step (`summarizeAndShowResults`) that were inline in
 * the dashboard widget. This lives apart from the run-stream controller
 * because it projects saved-run and live-stream values onto the Results
 * surface rather than managing a streamed job lifecycle. Widget-owned state
 * (the retained summary, the busy flag, the selected saved run, the latest
 * run result, and the stream snapshot) stays in the widget and is reached
 * only through the injected callbacks, so rendering remains a widget
 * concern.
 *
 * @module openfoam-studio/browser/widgets
 */

import type {
    RunFfnCaseResult,
    SavedFfnRun,
    SummarizeFfnResultsRequest,
    SummarizeFfnResultsResult
} from '../../common/openfoam-studio-protocol';
import { summarizeGate } from './openfoam-dashboard-model';
import type { OpenFOAMActionGate } from './openfoam-dashboard-model';
import { streamLogText, streamResiduals, summaryFromRun } from './openfoam-run-stream';
import type { OpenFOAMRunStreamSnapshot } from './openfoam-run-stream';

/** Transient status notification handed to the widget's status setter. */
export interface OpenFOAMDashboardSummarizeStatusMessage {
    tone: 'info' | 'error';
    text: string;
}

/** Capabilities the summarize controller needs from the hosting widget. */
export interface OpenFOAMDashboardSummarizeControllerDeps {
    /** Summarize a built case directory through the backend. */
    summarizeResultsRpc: (request: SummarizeFfnResultsRequest) => Promise<SummarizeFfnResultsResult>;
    /** Current retained results summary, or undefined when none is held. */
    getSummaryResult: () => SummarizeFfnResultsResult | undefined;
    /** Store the retained results summary. */
    setSummaryResult: (result: SummarizeFfnResultsResult | undefined) => void;
    /** Whether a results summary is currently running. */
    getSummarizeBusy: () => boolean;
    /** Store whether a results summary is currently running. */
    setSummarizeBusy: (busy: boolean) => void;
    /** Currently selected saved run, or undefined when none is selected. */
    getSelectedSavedRun: () => SavedFfnRun | undefined;
    /** Latest in-session solver run result, or undefined when none has run. */
    getRunResult: () => RunFfnCaseResult | undefined;
    /** Whether a streamed job is currently being monitored. */
    isStreamActive: () => boolean;
    /** Current folded stream snapshot. */
    getStreamSnapshot: () => OpenFOAMRunStreamSnapshot;
    /** Case directory recorded by a build or the opened state. */
    getCaseDirectory: () => string | undefined;
    /** Saved project path from the state manager, or undefined when unsaved. */
    getStateProjectPath: () => string | undefined;
    /** Whether the active project is a custom (non-template) case. */
    isCustomProject: () => boolean;
    /** True when the active selection matches the recorded/built template. */
    isActiveTemplateBuilt: () => boolean;
    /** Whether a case build is currently running. */
    isBuildBusy: () => boolean;
    /** Whether a solver run is currently busy. */
    isRunBusy: () => boolean;
    /** Whether a sweep is currently busy. */
    isSweepBusy: () => boolean;
    /** Format an unknown thrown error for a status message. */
    errorMessage: (error: unknown) => string;
    /** Report a status notification through the widget's status setter. */
    setStatusMessage: (message: OpenFOAMDashboardSummarizeStatusMessage | undefined) => void;
    /** Reveal the Results tab after a successful summarize. */
    showResultsTab: () => void;
    /** Re-render the widget. */
    refresh: () => void;
}

/** Summary gate, case-directory derivation, and Results projection for one project. */
export class OpenFOAMDashboardSummarizeController {
    constructor(private readonly deps: OpenFOAMDashboardSummarizeControllerDeps) {}

    /** Results-summary gate for the active, built template. */
    public activeSummaryGate(): OpenFOAMActionGate {
        if (this.deps.isCustomProject()) {
            return { enabled: false };
        }
        if (!this.deps.isActiveTemplateBuilt()) {
            return { enabled: false, reason: 'Build the selected template before summarizing results.' };
        }
        return summarizeGate({
            caseDirectory: this.summaryCaseDirectory(),
            busy: this.deps.getSummarizeBusy(),
            otherActionBusy: this.deps.isBuildBusy() || this.deps.isRunBusy() || this.deps.isSweepBusy()
        });
    }

    /** Case directory a summary would read: the selected attempt, else the built case. */
    public summaryCaseDirectory(): string | undefined {
        const selected = this.deps.getSelectedSavedRun();
        return selected === undefined ? this.deps.getCaseDirectory() : selected.caseDirectory;
    }

    /** Read k-eff, power, residuals, and artifacts from the built case. */
    public async summarizeResults(): Promise<boolean> {
        const caseDirectory = this.summaryCaseDirectory();
        const gate = this.activeSummaryGate();
        if (!gate.enabled || caseDirectory === undefined) {
            this.deps.setStatusMessage({ tone: 'error', text: gate.reason ?? 'There is no case directory to summarize.' });
            this.deps.refresh();
            return false;
        }
        this.deps.setSummarizeBusy(true);
        this.deps.setSummaryResult(undefined);
        this.deps.setStatusMessage(undefined);
        this.deps.refresh();
        try {
            const result = await this.deps.summarizeResultsRpc({
                caseDirectory,
                ...(this.deps.getStateProjectPath() === undefined ? {} : { projectFile: this.deps.getStateProjectPath() })
            });
            if (this.summaryCaseDirectory() !== caseDirectory) {
                return false;
            }
            this.deps.setSummaryResult(result);
            this.deps.setStatusMessage(
                result.success
                    ? { tone: 'info', text: 'Results summarized from the case directory.' }
                    : { tone: 'error', text: result.error ?? 'The results could not be summarized.' }
            );
            return result.success;
        } catch (error) {
            this.deps.setStatusMessage({ tone: 'error', text: `Results summary failed: ${this.deps.errorMessage(error)}` });
            return false;
        } finally {
            this.deps.setSummarizeBusy(false);
            this.deps.refresh();
        }
    }

    /** Results shown by the Results tab: a real summary or the latest run. */
    public resultsSummary(): SummarizeFfnResultsResult | undefined {
        const summaryResult = this.deps.getSummaryResult();
        if (summaryResult !== undefined) {
            return summaryResult;
        }
        const saved = this.deps.getSelectedSavedRun();
        if (saved !== undefined) {
            return saved.result === undefined ? undefined : summaryFromRun(saved.result, undefined);
        }
        const runResult = this.deps.getRunResult();
        if (runResult !== undefined) {
            return summaryFromRun(runResult, streamResiduals(this.deps.getStreamSnapshot()));
        }
        if (this.deps.isStreamActive()) {
            const snapshot = this.deps.getStreamSnapshot();
            const live: RunFfnCaseResult = {
                success: true,
                ...(snapshot.keff === undefined ? {} : { keff: snapshot.keff }),
                ...(snapshot.power === undefined ? {} : { power: snapshot.power }),
                logTail: streamLogText(snapshot),
                artifacts: [],
                findings: []
            };
            return summaryFromRun(live, streamResiduals(snapshot));
        }
        return undefined;
    }

    /** Summarize, then reveal the Results tab when a summary is retained. */
    public async summarizeAndShowResults(): Promise<void> {
        await this.summarizeResults();
        if (this.deps.getSummaryResult() !== undefined) {
            this.deps.showResultsTab();
        }
    }
}
