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

import { describe, expect, it } from 'vitest';
import type { FfnEnvironmentStatus } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMRunHistoryEntry } from './openfoam-dashboard-tabs';
import {
    compareRunHistory,
    compareRunsGate,
    describeQuickStartBuildStep,
    describeResultsEmptyState,
    describeRunNextStep,
    resultsReportTarget
} from './openfoam-guidance-model';

function status(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: true,
        pythonCommand: '/opt/envs/nuke/bin/python',
        ffnAvailable: true,
        ffnVersion: '2512',
        openfoamAvailable: true,
        openfoamVersion: 'v2606',
        openfoamFlavour: 'esi',
        solverAvailable: true,
        foamlibAvailable: true,
        foamlibVersion: '0.9.0',
        mpiAvailable: true,
        missing: [],
        findings: [],
        ...overrides
    };
}

function historyEntry(overrides: Partial<OpenFOAMRunHistoryEntry> = {}): OpenFOAMRunHistoryEntry {
    return {
        id: 'run-1',
        status: 'succeeded',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:12.000Z',
        keff: 1.02,
        power: 1000000,
        logTail: 'Time = 1',
        artifacts: [],
        ...overrides
    };
}

const builtInput = {
    projectFile: '/workspace/openfoam-cases/ffn-guided-slab.nuke-openfoam',
    builtTemplateId: 'slab-1d-1g',
    activeTemplateId: 'slab-1d-1g'
};

describe('describeQuickStartBuildStep', () => {
    it('jumps to Run when the active template is built', () => {
        const step = describeQuickStartBuildStep(builtInput);
        expect(step.target).toBe('run');
        expect(step.needsBuild).toBe(false);
    });

    it('keeps the user on the Case form when nothing is built', () => {
        const step = describeQuickStartBuildStep({ activeTemplateId: 'slab-1d-1g' });
        expect(step.target).toBe('case');
        expect(step.needsBuild).toBe(true);
        expect(step.message).toContain('Build the active template first');
        expect(step.message).toContain('solver does not start');
    });

    it('names the stale built template before another build', () => {
        const step = describeQuickStartBuildStep({
            projectFile: '/workspace/openfoam-cases/ffn-fftf.nuke-openfoam',
            builtTemplateId: '2d-fftf',
            activeTemplateId: 'generic-pwr'
        });
        expect(step.target).toBe('case');
        expect(step.message).toContain('2d-fftf');
        expect(step.message).toContain('generic-pwr');
    });
});

describe('describeRunNextStep', () => {
    it('leads with the streaming run and its cancel action', () => {
        const step = describeRunNextStep({ ...builtInput, environment: status(), running: true });
        expect(step).toMatchObject({ id: 'running', action: 'cancel', actionLabel: 'Cancel', title: 'Running' });
        expect(step.disabledReason).toBeUndefined();
    });

    it('disables cancel while the solver is still stopping', () => {
        const step = describeRunNextStep({ ...builtInput, environment: status(), running: true, cancelling: true });
        expect(step.disabledReason).toContain('Cancel requested');
    });

    it('keeps a blocking run visible without pretending it can be cancelled', () => {
        const step = describeRunNextStep({ ...builtInput, environment: status(), running: true, cancellable: false });
        expect(step.id).toBe('running');
        expect(step.message).toContain('without live progress');
        expect(step.disabledReason).toContain('cannot be cancelled');
    });

    it('asks for the environment before it has been checked', () => {
        const step = describeRunNextStep({ activeTemplateId: 'slab-1d-1g', running: false });
        expect(step).toMatchObject({
            id: 'environment',
            title: 'Environment missing',
            action: 'review-environment',
            actionLabel: 'Review environment',
            tone: 'muted'
        });
        expect(step.message).toContain('Check the foamForNuclear toolchain');
    });

    it('reports a failed probe as an error with the probe message', () => {
        const step = describeRunNextStep({
            activeTemplateId: 'slab-1d-1g',
            environment: status({ success: false, ready: false, error: 'Interpreter exited.' }),
            running: false
        });
        expect(step.tone).toBe('error');
        expect(step.message).toContain('Interpreter exited.');
    });

    it('lists the missing toolchain components for an incomplete probe', () => {
        const step = describeRunNextStep({
            activeTemplateId: 'slab-1d-1g',
            environment: status({ ready: false, missing: ['ESI OpenFOAM v2606', 'GeN-Foam'] }),
            running: false
        });
        expect(step.id).toBe('environment');
        expect(step.message).toContain('ESI OpenFOAM v2606');
        expect(step.message).toContain('GeN-Foam');
    });

    it('asks for the build once the environment is ready', () => {
        const step = describeRunNextStep({ activeTemplateId: 'slab-1d-1g', environment: status(), running: false });
        expect(step).toMatchObject({ id: 'build', title: 'Build first', action: 'build', actionLabel: 'Go to Case' });
    });

    it('names a stale built template in the build step', () => {
        const step = describeRunNextStep({
            projectFile: '/workspace/openfoam-cases/ffn-fftf.nuke-openfoam',
            builtTemplateId: '2d-fftf',
            activeTemplateId: 'generic-pwr',
            environment: status(),
            running: false
        });
        expect(step.message).toContain('2d-fftf');
        expect(step.message).toContain('generic-pwr');
    });

    it('offers the run action for a ready built case', () => {
        const step = describeRunNextStep({ ...builtInput, environment: status(), running: false });
        expect(step).toMatchObject({ id: 'ready', title: 'Ready to run', action: 'run', actionLabel: 'Run case', tone: 'ok' });
        expect(step.disabledReason).toBeUndefined();
    });

    it('keeps a busy-case reason on the ready run action', () => {
        const step = describeRunNextStep({
            ...builtInput,
            environment: status(),
            running: false,
            runGateReason: 'Wait for the running case action to finish before starting a run.'
        });
        expect(step.id).toBe('ready');
        expect(step.disabledReason).toContain('Wait for the running case action');
    });
});

describe('describeResultsEmptyState', () => {
    it('names the build step when no case exists', () => {
        const empty = describeResultsEmptyState({ activeTemplateId: 'slab-1d-1g', running: false });
        expect(empty.title).toBe('Run or summarize a case');
        expect(empty.action).toBe('build');
        expect(empty.actionLabel).toBe('Go to Case');
        expect(empty.summarizeEnabled).toBe(false);
        expect(empty.summarizeDisabledReason).toContain('Build the active template');
    });

    it('asks for a rebuild when the saved project has no case directory', () => {
        const empty = describeResultsEmptyState({ ...builtInput, running: false });
        expect(empty.action).toBe('build');
        expect(empty.message).toContain('no case directory is recorded');
    });

    it('offers the summary for a built case', () => {
        const empty = describeResultsEmptyState({
            ...builtInput,
            caseDirectory: '/workspace/openfoam-cases/ffn-guided-slab',
            running: false
        });
        expect(empty).toMatchObject({ action: 'summarize', actionLabel: 'Summarize results', summarizeEnabled: true });
        expect(empty.message).toContain('Summarize the case directory');
    });

    it('propagates the summarize gate reason', () => {
        const empty = describeResultsEmptyState({
            ...builtInput,
            caseDirectory: '/workspace/openfoam-cases/ffn-guided-slab',
            running: false,
            summarizeGateReason: 'A results summary is already running.'
        });
        expect(empty.summarizeEnabled).toBe(false);
        expect(empty.summarizeDisabledReason).toBe('A results summary is already running.');
    });

    it('points at the Run tab while a run is active', () => {
        const empty = describeResultsEmptyState({
            activeTemplateId: 'slab-1d-1g',
            running: true
        });
        expect(empty.action).toBe('run-active');
        expect(empty.actionLabel).toBe('Go to Run');
        expect(empty.message).toContain('cancel it from the Run tab');
        expect(empty.summarizeEnabled).toBe(false);
    });
});

describe('resultsReportTarget', () => {
    it('writes beside the project and displays a workspace-relative path', () => {
        const target = resultsReportTarget('/workspace/openfoam-cases/ffn-guided-slab.nuke-openfoam', '/workspace');
        expect(target).toEqual({
            reportPath: '/workspace/openfoam-cases/ffn-guided-slab-results.md',
            displayPath: 'openfoam-cases/ffn-guided-slab-results.md',
            stem: 'ffn-guided-slab'
        });
    });

    it('appends the suffix only when it is missing', () => {
        expect(resultsReportTarget('/workspace/case', '/workspace')?.reportPath).toBe('/workspace/case-results.md');
    });

    it('falls back to the file name outside the workspace', () => {
        const target = resultsReportTarget('/elsewhere/case.nuke-openfoam', '/workspace');
        expect(target?.displayPath).toBe('case-results.md');
        expect(target?.reportPath).toBe('/elsewhere/case-results.md');
    });

    it('returns undefined without a project file', () => {
        expect(resultsReportTarget(undefined, '/workspace')).toBeUndefined();
        expect(resultsReportTarget('  ', '/workspace')).toBeUndefined();
    });
});

describe('compareRunsGate and compareRunHistory', () => {
    it('explains the missing run before the comparison is usable', () => {
        expect(compareRunsGate(0)).toMatchObject({ enabled: false });
        expect(compareRunsGate(0).reason).toContain('twice');
        expect(compareRunsGate(1).reason).toContain('one more time');
        expect(compareRunsGate(2)).toEqual({ enabled: true });
    });

    it('returns no comparison for fewer than two runs', () => {
        expect(compareRunHistory([])).toBeUndefined();
        expect(compareRunHistory([historyEntry()])).toBeUndefined();
    });

    it('compares k-eff, power, duration, and status against the previous run', () => {
        const comparison = compareRunHistory([
            historyEntry({ id: 'run-2', keff: 1.03, power: 2000000, finishedAt: '2026-01-01T00:01:00.000Z' }),
            historyEntry({ id: 'run-1', keff: 1.02, power: 1000000 })
        ]);
        expect(comparison?.keffDelta).toBeCloseTo(0.01);
        expect(comparison?.powerDelta).toBe(1000000);
        expect(comparison?.rows.map((row) => row.metric)).toEqual(['k-eff', 'Power (reported)', 'Duration', 'Status']);
        expect(comparison?.rows[0].delta).toBe('+0.01000');
        expect(comparison?.rows[1].delta).toBe('+1.00000e+6');
        expect(comparison?.rows[2]).toMatchObject({ latest: '1m 0s', previous: '12.0 s' });
        expect(comparison?.rows[3]).toMatchObject({ latest: 'succeeded', previous: 'succeeded' });
    });

    it('keeps missing values explicit instead of inventing deltas', () => {
        const comparison = compareRunHistory([
            historyEntry({ id: 'run-2', status: 'failed', keff: undefined, power: undefined, finishedAt: undefined }),
            historyEntry({ id: 'run-1' })
        ]);
        expect(comparison?.keffDelta).toBeUndefined();
        expect(comparison?.powerDelta).toBeUndefined();
        expect(comparison?.rows[0].latest).toBe('—');
        expect(comparison?.rows[0].delta).toBeUndefined();
        expect(comparison?.rows[2].latest).toBe('running');
    });
});
