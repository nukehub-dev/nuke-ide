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

import { describe, expect, it, vi } from 'vitest';
import {
    NotebookRuntimeTracker,
    RUNTIME_COMMANDS,
    RUNTIME_EXECUTION_STATE_EXECUTING,
    RUNTIME_LIMITS,
    RuntimeAnnouncementTracker,
    attachRuntimeEvents,
    buildRuntimePresentation,
    extractCellFailure,
    readWorkspaceTrustFromContext,
    redactInterpreterPaths,
    resolveRuntimeActionArgs,
    resolveRuntimeProviderState,
    sanitizeRuntimeErrorText,
    sanitizeTracebackText
} from './notebook-workbench-runtime-model';
import type {
    RuntimeCellLike,
    RuntimeEventAttachmentOptions,
    RuntimeNotebookModelLike,
    RuntimePresentation,
    RuntimePresentationInput,
    RuntimeSessionStateLike
} from './notebook-workbench-runtime-model';

const URI = 'file:///workspace/study.ipynb';
const ALL_COMMANDS: readonly string[] = [
    RUNTIME_COMMANDS.selectKernel,
    RUNTIME_COMMANDS.executeCell,
    RUNTIME_COMMANDS.chooseEnvironment,
    RUNTIME_COMMANDS.installSupport,
    RUNTIME_COMMANDS.restart,
    RUNTIME_COMMANDS.shutdown,
    RUNTIME_COMMANDS.interrupt,
    RUNTIME_COMMANDS.jumpToFailure,
    RUNTIME_COMMANDS.jumpToRunning,
    RUNTIME_COMMANDS.manageWorkspaceTrust
];

function outputText(text: string): { mime: string; data: { toString(): string } } {
    return { mime: 'text/plain', data: { toString: () => text } };
}

function errorOutput(name: string, message: string, traceback: string[] = [`${name}: ${message}`]): unknown[] {
    return [
        {
            outputs: [
                {
                    mime: 'application/vnd.code.notebook.error',
                    data: {
                        toString: () => JSON.stringify({ ename: name, evalue: message, traceback })
                    }
                }
            ]
        }
    ];
}

function cell(handle: number, source: string, extra: Partial<RuntimeCellLike> = {}): RuntimeCellLike {
    return {
        handle,
        cellKind: 2,
        language: 'python',
        source,
        outputs: [],
        ...extra
    };
}

function withOutputs(handle: number, source: string, extra: Partial<RuntimeCellLike> = {}): RuntimeCellLike {
    return cell(handle, source, { outputs: [outputText('saved output')], ...extra });
}

function sessionState(extra: Partial<RuntimeSessionStateLike> = {}): RuntimeSessionStateLike {
    return {
        notebookUri: URI,
        notebookName: 'study.ipynb',
        workspaceId: 'workspace',
        status: 'ready',
        targetConfirmed: true,
        activeCellHandles: [],
        queuedCellHandles: [],
        target: { id: 'target-a', revision: 'r1', displayName: 'study-py' },
        ...extra
    };
}

function baseInput(overrides: Partial<RuntimePresentationInput> = {}): RuntimePresentationInput {
    return {
        uri: URI,
        cells: [cell(1, 'a = 1'), cell(2, 'b = 2'), cell(3, 'c = 3')],
        providerState: 'ready',
        workspaceTrust: 'trusted',
        isCommandAvailable: (id) => ALL_COMMANDS.includes(id),
        ...overrides
    };
}

function build(overrides: Partial<RuntimePresentationInput> = {}): RuntimePresentation {
    return buildRuntimePresentation(baseInput(overrides));
}

describe('provider and target states', () => {
    it('delegates the compatibility profile to Theia and hides native lifecycle actions', () => {
        const presentation = build({ providerState: 'compatibility' });
        expect(presentation.state).toBe('hidden');
        expect(presentation.visible).toBe(false);
        expect(presentation.provider).toBe('compatibility');
        expect(presentation.actions).toEqual([]);
        expect(JSON.stringify(presentation.actions)).not.toMatch(/restart|shutdown|interrupt/i);

        const withFailure = build({
            providerState: 'compatibility',
            cells: [cell(1, 'a = 1'), cell(2, 'raise ValueError("bad")', { outputs: errorOutput('ValueError', 'bad') })]
        });
        expect(withFailure.state).toBe('failed-cell');
        expect(withFailure.visible).toBe(true);
        expect(withFailure.provider).toBe('compatibility');
        expect(withFailure.failure).toMatchObject({
            cellHandle: 2,
            cellNumber: 2,
            count: 1,
            exceptionName: 'ValueError',
            exceptionMessage: 'bad',
            provenance: 'saved'
        });
    });

    it('keeps saved failed-cell summaries and navigation in compatibility mode without native lifecycle actions', () => {
        const cells = [
            cell(1, 'a = 1'),
            cell(2, 'raise ValueError("saved")', {
                outputs: errorOutput('ValueError', 'saved', ['Traceback (most recent call last):', 'ValueError: saved'])
            })
        ];
        const presentation = build({
            providerState: 'compatibility',
            selectedKernel: { label: 'Jupyter Kernel', extensionId: 'ms-toolsai.jupyter' },
            cells
        });
        expect(presentation.state).toBe('failed-cell');
        expect(presentation.visible).toBe(true);
        expect(presentation.provider).toBe('compatibility');
        expect(presentation.tone).toBe('error');
        expect(presentation.title).toBe('Cell 2 failed');
        expect(presentation.detail).toContain('Saved output');
        expect(presentation.detail).toContain('ValueError: saved');
        expect(presentation.failure).toMatchObject({
            cellHandle: 2,
            cellNumber: 2,
            count: 1,
            exceptionName: 'ValueError',
            exceptionMessage: 'saved',
            provenance: 'saved'
        });
        expect(presentation.actions.map((action) => action.label)).toEqual(['Jump to Failure', 'Show Traceback', 'Copy Traceback']);
        expect(presentation.actions[0].commandId).toBe(RUNTIME_COMMANDS.jumpToFailure);
        expect(presentation.actions.find((action) => action.id === 'toggle-traceback')?.localAction).toBe('toggle-traceback');
        expect(presentation.actions.find((action) => action.id === 'copy-traceback')?.localAction).toBe('copy-traceback');
        for (const action of presentation.actions) {
            expect(action.label).not.toMatch(/restart|shutdown|interrupt|refresh|select kernel/i);
            expect(action.id).not.toMatch(/restart|shutdown|interrupt|refresh|select kernel/i);
        }
        expect(JSON.stringify(presentation.actions)).not.toMatch(/restart|shutdown|interrupt|refresh|select-kernel/i);
        expect(presentation.announcement).toEqual({
            key: 'failed:2:saved:ValueError:saved',
            text: 'Cell 2 failed: ValueError.'
        });

        const expanded = build({ providerState: 'compatibility', cells, tracebackExpanded: true });
        expect(expanded.actions.map((action) => action.label)).toEqual(['Jump to Failure', 'Hide Traceback', 'Copy Traceback']);
    });

    it('keeps failures visible in compatibility mode without surfacing native session states', () => {
        const cells = [withOutputs(1, 'a = 1'), cell(2, 'raise ValueError("saved")', { outputs: errorOutput('ValueError', 'saved') })];
        const presentation = build({
            providerState: 'compatibility',
            selectedKernel: { label: 'Jupyter Kernel', extensionId: 'ms-toolsai.jupyter' },
            cells,
            sessionState: sessionState({
                status: 'failed',
                session: undefined,
                error: { code: 'kernelExited', message: 'Native kernel exited unexpectedly.' },
                activeCellHandles: [1],
                queuedCellHandles: [2]
            }),
            staleCellHandles: [1]
        });
        expect(presentation.state).toBe('failed-cell');
        expect(presentation.visible).toBe(true);
        expect(presentation.provider).toBe('compatibility');
        expect(presentation.sessionError).toBeUndefined();
        expect(presentation.sessionStatus).toBeUndefined();
        expect(presentation.activity).toBeUndefined();
        expect(presentation.stale).toBeUndefined();
        expect(presentation.skippedCount).toBeUndefined();
        expect(presentation.detail).not.toContain('queued');
        expect(presentation.actions.map((action) => action.label)).toEqual(['Jump to Failure', 'Show Traceback', 'Copy Traceback']);
        expect(JSON.stringify(presentation.actions)).not.toMatch(/restart|shutdown|interrupt|refresh|select kernel/i);
    });

    it('shows failures from subsequent execution under a compatibility kernel', () => {
        const cells = [
            cell(1, 'a = 1', { internalMetadata: { lastRunSuccess: true }, outputs: [outputText('1')] }),
            cell(2, '1 / 0', {
                internalMetadata: { lastRunSuccess: false },
                outputs: errorOutput('ZeroDivisionError', 'division by zero', [
                    'Traceback (most recent call last):',
                    'ZeroDivisionError: division by zero'
                ])
            })
        ];
        const presentation = build({
            providerState: 'compatibility',
            selectedKernel: { label: 'Jupyter Kernel', extensionId: 'ms-toolsai.jupyter' },
            cells
        });
        expect(presentation.provider).toBe('compatibility');
        expect(presentation.state).toBe('failed-cell');
        expect(presentation.visible).toBe(true);
        expect(presentation.title).toBe('Cell 2 failed');
        expect(presentation.failure).toMatchObject({
            cellHandle: 2,
            cellNumber: 2,
            count: 1,
            exceptionName: 'ZeroDivisionError',
            exceptionMessage: 'division by zero',
            provenance: 'observed'
        });
        expect(presentation.detail).toContain('ZeroDivisionError: division by zero');
        expect(presentation.detail).not.toContain('Saved output');
        expect(presentation.actions.map((action) => action.label)).toEqual(['Jump to Failure', 'Show Traceback', 'Copy Traceback']);
        expect(presentation.actions[0].commandId).toBe(RUNTIME_COMMANDS.jumpToFailure);
        expect(JSON.stringify(presentation.actions)).not.toMatch(/restart|shutdown|interrupt|refresh|select kernel/i);
    });

    it('shows provider checking with an honest retry only when refreshing exists', () => {
        const withRefresh = build({ providerState: 'checking', canRefreshProvider: true });
        expect(withRefresh.state).toBe('provider-checking');
        expect(withRefresh.visible).toBe(true);
        expect(withRefresh.title).toBe('Checking notebook support');
        expect(withRefresh.actions.map((action) => action.label)).toEqual(['Retry']);
        expect(withRefresh.actions[0].localAction).toBe('refresh-provider');

        const withoutRefresh = build({ providerState: 'checking', canRefreshProvider: false });
        expect(withoutRefresh.actions).toEqual([]);
    });

    it('shows neutral kernel-selection guidance when the profile disables native execution without a warning or lifecycle actions', () => {
        const presentation = build({ providerState: 'profile-disabled' });
        expect(presentation.state).toBe('provider-onboarding');
        expect(presentation.visible).toBe(true);
        expect(presentation.tone).toBe('neutral');
        expect(presentation.title).toBe('Select a kernel to run this notebook');
        expect(presentation.detail).toBe('Choose a kernel from the toolbar when you are ready to run cells.');
        expect(presentation.icon).toBe('codicon-server-environment');
        expect(presentation.actions.map((action) => action.label)).toEqual(['Select Kernel']);
        const labels = presentation.actions.map((action) => action.label).join(' ');
        expect(labels).not.toMatch(/restart|shutdown|interrupt/i);
        expect(presentation.title).not.toMatch(/unavailable|warning/i);
        expect(presentation.detail).not.toMatch(/unavailable|warning/i);

        const savedOutput = build({ providerState: 'profile-disabled', cells: [withOutputs(1, 'a = 1')] });
        expect(savedOutput.title).toBe('Select a kernel to run this notebook');
        expect(savedOutput.detail).toContain('Saved outputs are readable without a kernel.');

        const noCommands = build({ providerState: 'profile-disabled', isCommandAvailable: () => false });
        expect(noCommands.actions).toEqual([]);
    });

    it('warns on helper and readiness failures and offers Retry without native lifecycle or kernel-selection actions', () => {
        for (const expected of [
            {
                providerState: 'unavailable' as const,
                state: 'provider-unavailable' as const,
                title: 'Notebook runtime is unavailable',
                detail: 'The local Python notebook helper is unavailable.'
            },
            {
                providerState: 'error' as const,
                state: 'provider-error' as const,
                title: 'Could not check notebook support',
                detail: 'The notebook backend readiness request failed.'
            }
        ]) {
            const presentation = build({ providerState: expected.providerState, canRefreshProvider: true });
            expect(presentation.state).toBe(expected.state);
            expect(presentation.visible).toBe(true);
            expect(presentation.tone).toBe('warning');
            expect(presentation.title).toBe(expected.title);
            expect(presentation.detail).toBe(expected.detail);
            expect(presentation.icon).toBe('codicon-warning');
            expect(presentation.actions.map((action) => action.label)).toEqual(['Retry']);
            expect(presentation.actions[0].localAction).toBe('refresh-provider');
            expect(JSON.stringify(presentation.actions)).not.toMatch(/select kernel|restart|shutdown|interrupt/i);

            const withoutRefresh = build({ providerState: expected.providerState, canRefreshProvider: false });
            expect(withoutRefresh.tone).toBe('warning');
            expect(withoutRefresh.actions).toEqual([]);
        }
    });

    it('keeps saved failed-cell summaries ahead of neutral onboarding guidance', () => {
        const cells = [cell(1, 'a = 1'), cell(2, 'raise ValueError("saved")', { outputs: errorOutput('ValueError', 'saved') })];
        const presentation = build({ providerState: 'profile-disabled', cells });
        expect(presentation.provider).toBe('profile-disabled');
        expect(presentation.state).toBe('failed-cell');
        expect(presentation.visible).toBe(true);
        expect(presentation.tone).toBe('error');
        expect(presentation.title).toBe('Cell 2 failed');
        expect(presentation.detail).toContain('Saved output');
        expect(presentation.detail).toContain('ValueError: saved');
        expect(presentation.actions.map((action) => action.label)).toContain('Jump to Failure');
    });

    it('reports no target/session in the model without treating a suggested kernel as connected', () => {
        const presentation = build({
            cells: [withOutputs(1, 'a = 1')],
            suggestedKernel: { label: 'Suggested Kernel', extensionId: 'nuke-notebook' }
        });
        expect(presentation.state).toBe('no-target');
        expect(presentation.visible).toBe(false);
        expect(presentation.target).toMatchObject({
            selected: false,
            bound: false,
            liveSession: false,
            suggestedKernelIgnored: true
        });
        expect(presentation.target.name).toBeUndefined();
        expect(presentation.title).toBe('No kernel selected');
        expect(presentation.detail).toContain('Saved output');
        expect(presentation.actions[0]).toMatchObject({
            label: 'Select Kernel',
            commandId: RUNTIME_COMMANDS.selectKernel,
            variant: 'primary'
        });
        expect(JSON.stringify(presentation)).not.toContain('Suggested Kernel');
    });

    it('falls back to Choose Environment when the stock Select Kernel command is missing', () => {
        const presentation = build({
            isCommandAvailable: (id) => id === RUNTIME_COMMANDS.chooseEnvironment
        });
        expect(presentation.state).toBe('no-target');
        expect(presentation.actions.map((action) => action.label)).toEqual(['Choose Environment']);
    });

    it('keeps a bound kernel ready without a live session hidden and idle', () => {
        const presentation = build({
            selectedKernel: { label: 'study-py', extensionId: 'nuke-notebook' }
        });
        expect(presentation.state).toBe('hidden');
        expect(presentation.visible).toBe(false);
        expect(presentation.target).toMatchObject({
            selected: true,
            bound: true,
            liveSession: false,
            name: 'study-py'
        });
    });

    it('reports idle last-run results from real metadata and labels saved provenance', () => {
        const observed = build({
            selectedKernel: { label: 'study-py' },
            cells: [
                cell(1, 'a = 1', { internalMetadata: { lastRunSuccess: true, runEndTime: 10 } }),
                cell(2, 'b = 2', { internalMetadata: { lastRunSuccess: false, runEndTime: 20 } })
            ]
        });
        expect(observed.idle?.lastRunCellNumber).toBe(2);
        expect(observed.idle?.lastRunSuccess).toBe(false);
        expect(observed.idle?.lastRunProvenance).toBe('observed');
        expect(observed.idle?.lastRunSummary).toBe('Last run: Cell 2 failed');

        const saved = build({
            selectedKernel: { label: 'study-py' },
            cells: [withOutputs(1, 'a = 1', { internalMetadata: { lastRunSuccess: true } })]
        });
        expect(saved.idle?.lastRunProvenance).toBe('saved');
        expect(saved.idle?.lastRunSummary).toBe('Last run: Cell 1 succeeded (saved)');
    });
});

describe('activity presentation', () => {
    const liveSelected = { selectedKernel: { label: 'study-py', extensionId: 'nuke-notebook' } };

    it('hides the startup strip while keeping progress, announcements and no speculative interrupt', () => {
        const presentation = build({
            ...liveSelected,
            sessionState: sessionState({ status: 'starting', session: undefined })
        });
        expect(presentation.state).toBe('starting');
        expect(presentation.visible).toBe(false);
        expect(presentation.title).toBe('Starting study-py');
        expect(presentation.activity).toMatchObject({ status: 'starting', determinate: false });
        expect(presentation.actions.map((action) => action.label)).toEqual([]);
        expect(presentation.announcement).toEqual({ key: 'kernel-starting', text: 'Starting study-py.' });
    });

    it('hides the queued strip while reporting queued counts deterministically', () => {
        const presentation = build({
            ...liveSelected,
            sessionState: sessionState({
                status: 'ready',
                session: { sessionId: 's1', generation: 1 },
                queuedCellHandles: [2, 3]
            })
        });
        expect(presentation.state).toBe('queued');
        expect(presentation.visible).toBe(false);
        expect(presentation.title).toBe('Queued');
        expect(presentation.detail).toBe('2 cells queued to run.');
        expect(presentation.activity).toMatchObject({
            status: 'queued',
            queuedCount: 2,
            activeCount: 0,
            determinate: true
        });
        expect(presentation.actions).toEqual([]);
    });

    it('reports running with active cell number and compact status without noisy indeterminate detail', () => {
        const presentation = build({
            ...liveSelected,
            sessionState: sessionState({
                status: 'busy',
                session: { sessionId: 's1', generation: 1 },
                activeCellHandles: [2]
            })
        });
        expect(presentation.state).toBe('running');
        expect(presentation.visible).toBe(true);
        expect(presentation.title).toBe('Running Cell 2');
        expect(presentation.detail).toBeUndefined();
        expect(presentation.activity).toMatchObject({
            status: 'running',
            activeHandle: 2,
            activeCellNumber: 2,
            activeCount: 1,
            determinate: false
        });
        expect(presentation.actions.map((action) => action.label)).toEqual(['Jump to Running', 'Interrupt']);
        expect(presentation.announcement).toEqual({ key: 'started:2', text: 'Started Cell 2.' });

        const bare = build({
            ...liveSelected,
            sessionState: sessionState({
                status: 'busy',
                session: { sessionId: 's1', generation: 1 }
            })
        });
        expect(bare.state).toBe('running');
        expect(bare.visible).toBe(false);
        expect(bare.actions).toEqual([]);
        expect(bare.title).toBe('Running');
        expect(bare.detail).toBeUndefined();
    });

    it('uses deterministic queue progress only when the snapshot is known', () => {
        const current = build({
            ...liveSelected,
            sessionState: sessionState({
                status: 'busy',
                session: { sessionId: 's1', generation: 1 },
                activeCellHandles: [2],
                queuedCellHandles: [3]
            }),
            queueSnapshot: [1, 2, 3]
        });
        expect(current.activity?.progressText).toBe('Cell 2 of 3');
        expect(current.activity?.determinate).toBe(true);
        expect(current.title).toBe('Running Cell 2 of 3');
        expect(JSON.stringify(current)).not.toContain('timer');

        const documentMismatch = build({
            ...liveSelected,
            cells: [cell(1, '# title', { cellKind: 1 }), cell(2, 'a'), cell(3, '# heading', { cellKind: 1 }), cell(4, 'b'), cell(5, 'c')],
            sessionState: sessionState({
                status: 'busy',
                session: { sessionId: 's1', generation: 1 },
                activeCellHandles: [5],
                queuedCellHandles: []
            }),
            queueSnapshot: [2, 4, 5]
        });
        expect(documentMismatch.title).toBe('Running Cell 5');
        expect(documentMismatch.detail).toBe('Cell 3 of 3');
        expect(documentMismatch.activity?.activeCellNumber).toBe(5);
        expect(documentMismatch.activity?.progressText).toBe('Cell 3 of 3');

        const indeterminate = build({
            ...liveSelected,
            sessionState: sessionState({
                status: 'busy',
                session: { sessionId: 's1', generation: 1 },
                activeCellHandles: [2]
            }),
            queueSnapshot: [2, 3]
        });
        expect(indeterminate.activity?.progressText).toBe('Cell 1 of 2');
    });

    it('reports active counts for multiple active handles without inventing a position', () => {
        const presentation = build({
            ...liveSelected,
            sessionState: sessionState({
                status: 'busy',
                session: { sessionId: 's1', generation: 1 },
                activeCellHandles: [1, 2]
            })
        });
        expect(presentation.title).toBe('Running 2 cells');
        expect(presentation.activity).toMatchObject({
            activeCount: 2,
            determinate: true,
            progressText: '2 cells running'
        });
        expect(presentation.actions).toEqual([]);
    });

    it('dedupes the hidden startup announcement while the selector carries progress', () => {
        const starting = build({
            ...liveSelected,
            sessionState: sessionState({ status: 'starting', session: undefined })
        });
        const tracker = new RuntimeAnnouncementTracker();
        expect(starting.visible).toBe(false);
        expect(tracker.next(starting)).toBe('Starting study-py.');
        expect(tracker.next(starting)).toBeUndefined();
    });

    it('reports interrupting without re-enabling interrupt', () => {
        const presentation = build({
            ...liveSelected,
            sessionState: sessionState({
                status: 'interrupting',
                session: { sessionId: 's1', generation: 1 },
                activeCellHandles: [2]
            })
        });
        expect(presentation.state).toBe('interrupting');
        expect(presentation.title).toBe('Stopping Cell 2');
        expect(presentation.actions).toEqual([]);
        expect(presentation.activity?.status).toBe('interrupting');
    });

    it('maps restarting and shutting down honestly while leaving progress to the selector', () => {
        const restarting = build({
            ...liveSelected,
            sessionState: sessionState({ status: 'restarting', session: { sessionId: 's1', generation: 1 } })
        });
        expect(restarting.state).toBe('restarting');
        expect(restarting.visible).toBe(false);
        expect(restarting.title).toBe('Restarting notebook kernel');
        expect(restarting.actions).toEqual([]);

        const shuttingDown = build({
            ...liveSelected,
            sessionState: sessionState({ status: 'shuttingDown', session: { sessionId: 's1', generation: 1 } })
        });
        expect(shuttingDown.state).toBe('shutting-down');
        expect(shuttingDown.visible).toBe(false);
        expect(shuttingDown.title).toBe('Shutting down notebook session');
        expect(shuttingDown.actions).toEqual([]);
    });

    it('shows interrupt only with a live session and an interrupt-capable kernel', () => {
        const noLiveSession = build({
            ...liveSelected,
            sessionState: sessionState({ status: 'busy', activeCellHandles: [2], session: undefined })
        });
        expect(noLiveSession.actions.map((action) => action.label)).toEqual(['Jump to Running']);

        const noInterrupt = build({
            selectedKernel: { label: 'study-py', implementsInterrupt: false },
            sessionState: sessionState({
                status: 'busy',
                session: { sessionId: 's1', generation: 1 },
                activeCellHandles: [2]
            })
        });
        expect(noInterrupt.actions.map((action) => action.label)).toEqual(['Jump to Running']);
    });

    it('supports execution-state handles when session state is not yet available', () => {
        const presentation = build({
            ...liveSelected,
            executingCellHandles: [3]
        });
        expect(presentation.state).toBe('running');
        expect(presentation.title).toBe('Running Cell 3');
        expect(presentation.activity?.activeHandle).toBe(3);
    });
});

describe('session errors and recovery', () => {
    it('reports a disconnected/crashed session, preserves outputs and never auto-replays', () => {
        const outputs = errorOutput('ValueError', 'kept');
        const cells = [cell(1, 'a = 1', { outputs })];
        const session = sessionState({
            status: 'failed',
            session: undefined,
            error: { code: 'kernelExited', message: 'The Python kernel exited unexpectedly.', retryable: true, terminal: true }
        });
        const presentation = build({ selectedKernel: { label: 'study-py' }, cells, sessionState: session });
        expect(presentation.state).toBe('session-error');
        expect(presentation.visible).toBe(true);
        expect(presentation.title).toBe('Notebook kernel exited');
        expect(presentation.detail).toContain('Last output is preserved');
        expect(presentation.detail).toContain('not replayed');
        expect(presentation.sessionError?.code).toBe('kernelExited');
        const labels = presentation.actions.map((action) => action.label);
        expect(labels).toEqual(expect.arrayContaining(['Select Kernel', 'Choose Environment', 'Restart Notebook Kernel']));
        expect(labels).not.toContain('Shutdown Notebook Session');
        expect(labels.join(' ')).not.toMatch(/continue|retry run|auto/i);
        // The underlying cell output is untouched by presentation building.
        expect(cells[0].outputs).toBe(outputs);
        expect((outputs[0] as { outputs: unknown[] }).outputs).toHaveLength(1);
        expect(presentation.announcement?.text).toBe('Notebook kernel exited.');
    });

    it('reports transport loss as disconnected with recovery actions', () => {
        const presentation = build({
            selectedKernel: { label: 'study-py' },
            sessionState: sessionState({
                status: 'failed',
                session: undefined,
                error: { code: 'transportLost', message: 'The connection to the notebook session was lost.' }
            })
        });
        expect(presentation.title).toBe('Notebook session disconnected');
        expect(presentation.actions.map((action) => action.label)).toContain('Select Kernel');
        expect(presentation.announcement?.key).toContain('crashed:transportLost');
    });

    it('derives disconnected from a disconnected selected kernel', () => {
        const presentation = build({
            selectedKernel: { label: 'study-py', connectionState: 'disconnected' }
        });
        expect(presentation.state).toBe('session-error');
        expect(presentation.sessionError?.code).toBe('disconnected');
        expect(presentation.title).toBe('Notebook kernel disconnected');
    });

    it('offers targeted install and environment actions for missing support', () => {
        const presentation = build({
            selectedKernel: { label: 'study-py' },
            sessionState: sessionState({
                status: 'failed',
                session: undefined,
                error: { code: 'setupRequired', message: 'Notebook support is missing in this environment.' }
            })
        });
        expect(presentation.title).toBe('Notebook support is missing');
        expect(presentation.detail).toContain('Install notebook support');
        expect(presentation.actions.map((action) => action.label)).toEqual(['Install Notebook Support', 'Choose Environment']);
        expect(presentation.actions.some((action) => /restart|shutdown|interrupt/i.test(action.label))).toBe(false);
    });

    it('offers choose environment and a real refresh for stale or unavailable targets', () => {
        const stale = build({
            selectedKernel: { label: 'study-py' },
            canRefreshProvider: true,
            sessionState: sessionState({
                status: 'failed',
                session: undefined,
                error: { code: 'staleTarget', message: 'The Python environment changed since it was selected.' }
            })
        });
        expect(stale.title).toBe('This environment changed');
        expect(stale.actions.map((action) => action.label)).toEqual(['Choose Environment', 'Refresh']);
        expect(stale.actions[1].localAction).toBe('refresh-provider');

        const staleNoRefresh = build({
            selectedKernel: { label: 'study-py' },
            canRefreshProvider: false,
            sessionState: sessionState({
                status: 'failed',
                session: undefined,
                error: { code: 'unavailableTarget', message: 'The selected Python environment is unavailable.' }
            })
        });
        expect(staleNoRefresh.title).toBe('No compatible Python environment');
        expect(staleNoRefresh.actions.map((action) => action.label)).toEqual(['Choose Environment']);
    });

    it('reports unsupported environments without a fake refresh', () => {
        const presentation = build({
            selectedKernel: { label: 'study-py' },
            canRefreshProvider: true,
            sessionState: sessionState({
                status: 'failed',
                session: undefined,
                error: { code: 'unsupported', message: 'This notebook feature is not supported by the selected kernel.' }
            })
        });
        expect(presentation.title).toBe('Notebook environment is not supported');
        expect(presentation.actions.map((action) => action.label)).toEqual(['Choose Environment']);
    });

    it('reports interrupted sessions as stopped and only re-enables explicit recovery', () => {
        const presentation = build({
            selectedKernel: { label: 'study-py' },
            sessionState: sessionState({
                status: 'ready',
                session: { sessionId: 's1', generation: 1 },
                error: { code: 'interrupted', message: 'Interrupt acknowledgement timed out.' }
            })
        });
        expect(presentation.title).toBe('Execution interrupted');
        expect(presentation.actions.map((action) => action.label)).toEqual(['Restart Notebook Kernel', 'Shutdown Notebook Session']);
        expect(presentation.announcement).toMatchObject({ text: 'Notebook execution stopped.' });
    });

    it('redacts interpreter paths from error text and bounds messages', () => {
        const longPath = '/opt/envs/secret-environment/bin/python3.12';
        const presentation = build({
            selectedKernel: { label: 'study-py' },
            sessionState: sessionState({
                status: 'failed',
                session: undefined,
                error: { code: 'transportLost', message: `Failed to launch ${longPath}: ${'x'.repeat(400)}` }
            })
        });
        expect(presentation.detail).not.toContain(longPath);
        expect(presentation.detail).not.toContain('/opt/envs');
        expect(presentation.detail).not.toContain('python3.12');
        expect(presentation.detail).toContain('<path>');
        expect(presentation.detail!.length).toBeLessThanOrEqual(320);
        expect(presentation.sessionError!.message.length).toBeLessThanOrEqual(RUNTIME_LIMITS.maxErrorChars);
    });

    it('blocks denied execution without offering native lifecycle actions', () => {
        const presentation = build({
            selectedKernel: { label: 'study-py' },
            sessionState: sessionState({
                status: 'failed',
                session: undefined,
                error: { code: 'denied', message: 'Execution is not allowed in this workspace or for this document.' }
            })
        });
        expect(presentation.state).toBe('blocked');
        expect(presentation.restriction?.kind).toBe('denied');
        expect(presentation.title).toBe('Notebook execution is blocked.');
        expect(presentation.actions).toEqual([]);
        expect(JSON.stringify(presentation.actions)).not.toMatch(/restart|shutdown|interrupt|select kernel/i);
    });
});

describe('failed cell extraction and summary', () => {
    it('extracts bounded exception name, message and traceback from error outputs', () => {
        const cells = [
            cell(1, 'a = 1'),
            cell(2, 'b = 2'),
            cell(3, 'c = 3'),
            cell(4, '1 / 0', {
                internalMetadata: { lastRunSuccess: false },
                outputs: errorOutput('ZeroDivisionError', 'division by zero', [
                    'Traceback (most recent call last):',
                    '  File "<cell>", line 1, in <module>',
                    'ZeroDivisionError: division by zero'
                ])
            })
        ];
        const presentation = build({ cells });
        expect(presentation.state).toBe('failed-cell');
        expect(presentation.visible).toBe(true);
        expect(presentation.title).toBe('Cell 4 failed');
        expect(presentation.detail).toContain('ZeroDivisionError: division by zero');
        expect(presentation.failure).toMatchObject({
            cellHandle: 4,
            cellNumber: 4,
            count: 1,
            exceptionName: 'ZeroDivisionError',
            exceptionMessage: 'division by zero',
            provenance: 'observed'
        });
        expect(presentation.failure?.traceback).toContain('Traceback (most recent call last)');
        expect(presentation.actions.map((action) => action.label)).toEqual(['Jump to Failure', 'Show Traceback', 'Copy Traceback']);
        expect(presentation.actions[0].commandId).toBe(RUNTIME_COMMANDS.jumpToFailure);
        expect(presentation.announcement).toEqual({
            key: 'failed:4:observed:ZeroDivisionError:division by zero',
            text: 'Cell 4 failed: ZeroDivisionError.'
        });

        const expanded = build({ cells, tracebackExpanded: true });
        expect(expanded.actions.map((action) => action.label)).toContain('Hide Traceback');
    });

    it('derives exception summary from plain text/output when it is safe and bounded', () => {
        const cells = [
            cell(2, 'x = 1', {
                internalMetadata: { lastRunSuccess: false },
                outputs: [
                    {
                        outputs: [
                            {
                                mime: 'application/vnd.code.notebook.stderr',
                                data: {
                                    toString: () => 'Traceback (most recent call last):\n  File "<cell>", line 1\nValueError: bad value\n'
                                }
                            }
                        ]
                    }
                ]
            })
        ];
        const failure = extractCellFailure(cells[0], 2);
        expect(failure).toMatchObject({
            cellHandle: 2,
            cellNumber: 2,
            exceptionName: 'ValueError',
            exceptionMessage: 'bad value',
            provenance: 'observed'
        });
        expect(failure?.traceback).toContain('ValueError: bad value');
    });

    it('labels error outputs with unknown provenance as saved output', () => {
        const cells = [
            cell(1, 'a = 1'),
            cell(2, 'b = 2'),
            cell(3, 'raise ValueError("saved")', { outputs: errorOutput('ValueError', 'saved') })
        ];
        const presentation = build({ cells });
        expect(presentation.state).toBe('failed-cell');
        expect(presentation.title).toBe('Cell 3 failed');
        expect(presentation.detail).toContain('Saved output');
        expect(presentation.failure?.provenance).toBe('saved');
    });

    it('reports multiple failed cells honestly and chooses the first for Jump/selection', () => {
        const cells = [
            cell(1, 'a', { internalMetadata: { lastRunSuccess: false }, outputs: errorOutput('NameError', 'first') }),
            cell(2, 'b', { internalMetadata: { lastRunSuccess: true } }),
            cell(3, 'c', { internalMetadata: { lastRunSuccess: false }, outputs: errorOutput('TypeError', 'second') })
        ];
        const presentation = build({ cells });
        expect(presentation.title).toBe('Cell 1 failed');
        expect(presentation.failure?.count).toBe(2);
        expect(presentation.detail).toContain('2 cells failed');
        expect(presentation.failure?.cellHandle).toBe(1);
    });

    it('does not treat successful outputs containing the word error as failures', () => {
        const cells = [
            cell(1, 'print("Error: not a failure")', {
                internalMetadata: { lastRunSuccess: true },
                outputs: [outputText('Error: not a failure')]
            })
        ];
        expect(extractCellFailure(cells[0], 1)).toBeUndefined();
        expect(build({ cells, selectedKernel: { label: 'study-py' } }).state).toBe('hidden');
    });

    it('bounds large tracebacks and redacts interpreter paths from them', () => {
        const huge = [
            'Traceback (most recent call last):',
            ...Array.from(
                { length: 120 },
                (_, index) => `  File "/opt/envs/study/lib/python3.12/site-packages/pkg/mod.py", line ${index}, in run`
            ),
            'ValueError: ' + 'x'.repeat(5000)
        ];
        const cells = [
            cell(1, 'boom', {
                internalMetadata: { lastRunSuccess: false },
                outputs: errorOutput('ValueError', 'boom', huge)
            })
        ];
        const failure = extractCellFailure(cells[0], 1);
        expect(failure?.traceback).toBeDefined();
        expect(failure!.traceback!.length).toBeLessThanOrEqual(RUNTIME_LIMITS.maxTracebackChars);
        expect(failure!.traceback!.split('\n').length).toBeLessThanOrEqual(RUNTIME_LIMITS.maxTracebackLines + 1);
        expect(failure!.traceback).not.toContain('/opt/envs/study');
        expect(failure!.traceback).not.toContain('site-packages');

        const redacted = extractCellFailure(
            cell(1, 'boom', {
                internalMetadata: { lastRunSuccess: false },
                outputs: errorOutput('ValueError', 'short', [
                    'Traceback (most recent call last):',
                    '  File "/opt/envs/study/lib/python3.12/site-packages/pkg/mod.py", line 1, in run',
                    'ValueError: short'
                ])
            }),
            1
        );
        expect(redacted?.traceback).toContain('<path>');
        expect(redacted?.traceback).not.toContain('/opt/envs/study');
    });

    it('keeps exception message bounded and keeps markup as plain text', () => {
        const cells = [
            cell(1, 'boom', {
                internalMetadata: { lastRunSuccess: false },
                outputs: errorOutput('CustomError', `<script>alert(1)</script> ${'y'.repeat(500)}`, ['<img src=x onerror=alert(1)>'])
            })
        ];
        const failure = extractCellFailure(cells[0], 1);
        expect(failure?.exceptionMessage).toContain('<script>');
        expect(failure?.exceptionMessage!.length).toBeLessThanOrEqual(RUNTIME_LIMITS.maxExceptionMessageChars);
        expect(failure?.traceback).toContain('<img src=x onerror=alert(1)>');
    });

    it('surfaces skipped queued work after failure when a count was observed', () => {
        const presentation = build({
            cells: [
                cell(1, 'a'),
                cell(2, 'b', { internalMetadata: { lastRunSuccess: false }, outputs: errorOutput('ValueError', 'bad') }),
                cell(3, 'c')
            ],
            skippedCellCount: 2
        });
        expect(presentation.state).toBe('failed-cell');
        expect(presentation.detail).toContain('Stopped after failure; 2 queued cells not run.');
        expect(presentation.failure?.skippedCount).toBe(2);

        const singular = build({
            cells: [cell(1, 'a', { internalMetadata: { lastRunSuccess: false }, outputs: errorOutput('ValueError', 'bad') })],
            skippedCellCount: 1
        });
        expect(singular.detail).toContain('1 queued cell not run.');
    });
});

describe('stale output and restrictions', () => {
    it('shows the stale-output label and Run Cell action only when outputs exist', () => {
        const cells = [cell(1, 'a = 1', { outputs: [outputText('1')] }), cell(2, 'b = 2')];
        const presentation = build({ cells, staleCellHandles: [1, 2], selectedKernel: { label: 'study-py' } });
        expect(presentation.state).toBe('stale-output');
        expect(presentation.visible).toBe(true);
        expect(presentation.title).toBe('Code changed since this output was produced.');
        expect(presentation.detail).toBe('Cell 1');
        expect(presentation.stale).toMatchObject({ firstHandle: 1, firstCellNumber: 1, count: 1 });
        expect(presentation.actions).toHaveLength(1);
        expect(presentation.actions[0]).toMatchObject({
            label: 'Run Cell',
            commandId: RUNTIME_COMMANDS.executeCell,
            targetHandle: 1,
            variant: 'primary'
        });

        const noCommand = build({
            cells,
            staleCellHandles: [1],
            selectedKernel: { label: 'study-py' },
            isCommandAvailable: () => false
        });
        expect(noCommand.actions).toEqual([]);
    });

    it('filters stale handles for active cells and cells without outputs', () => {
        const cells = [cell(1, 'a', { outputs: [outputText('1')] }), cell(2, 'b')];
        const presentation = build({
            cells,
            selectedKernel: { label: 'study-py' },
            staleCellHandles: [1, 2],
            sessionState: sessionState({ status: 'busy', activeCellHandles: [1] })
        });
        expect(presentation.state).toBe('running');
        expect(presentation.stale).toBeUndefined();
    });

    it('explains read-only notebooks without claiming untrusted state', () => {
        const presentation = build({ readOnly: true, workspaceTrust: 'trusted' });
        expect(presentation.state).toBe('blocked');
        expect(presentation.visible).toBe(true);
        expect(presentation.tone).toBe('restriction');
        expect(presentation.restriction?.kind).toBe('read-only');
        expect(presentation.title).toBe('This notebook is read-only.');
        expect(presentation.detail).toContain('saved outputs remain readable');
        expect(presentation.actions).toEqual([]);
        expect(presentation.provider).toBe('ready');
    });

    it('explains untrusted workspaces and offers the existing workspace trust route only', () => {
        const presentation = build({ workspaceTrust: 'untrusted' });
        expect(presentation.state).toBe('blocked');
        expect(presentation.restriction?.kind).toBe('untrusted');
        expect(presentation.title).toBe('Workspace is untrusted.');
        expect(presentation.detail).toContain('trusted workspace');
        expect(presentation.actions).toHaveLength(1);
        expect(presentation.actions[0]).toMatchObject({
            label: 'Manage Workspace Trust',
            commandId: RUNTIME_COMMANDS.manageWorkspaceTrust
        });
        expect(JSON.stringify(presentation.actions)).not.toMatch(/select kernel|restart|interrupt|install/i);

        const noTrustCommand = build({
            workspaceTrust: 'untrusted',
            isCommandAvailable: (id) => id !== RUNTIME_COMMANDS.manageWorkspaceTrust
        });
        expect(noTrustCommand.actions).toEqual([]);
    });
});

describe('pure helpers', () => {
    it('resolves provider state from controller capability', () => {
        expect(resolveRuntimeProviderState({ hasController: false })).toBe('ready');
        expect(resolveRuntimeProviderState({ hasController: true, readinessState: 'pending' })).toBe('checking');
        expect(resolveRuntimeProviderState({ hasController: true, readinessState: 'unknown' })).toBe('checking');
        expect(resolveRuntimeProviderState({ hasController: true, readinessState: 'enabled' })).toBe('ready');
        expect(
            resolveRuntimeProviderState({ hasController: true, readinessState: 'disabled', selectedKernelExtensionId: 'nuke-notebook' })
        ).toBe('profile-disabled');
        expect(resolveRuntimeProviderState({ hasController: true, readinessState: 'helper-unavailable' })).toBe('unavailable');
        expect(
            resolveRuntimeProviderState({
                hasController: true,
                readinessState: 'helper-unavailable',
                selectedKernelExtensionId: 'ms-toolsai.jupyter'
            })
        ).toBe('unavailable');
        expect(resolveRuntimeProviderState({ hasController: true, readinessState: 'error' })).toBe('error');
        expect(
            resolveRuntimeProviderState({
                hasController: true,
                readinessState: 'disabled',
                selectedKernelExtensionId: 'ms-toolsai.jupyter'
            })
        ).toBe('compatibility');
        expect(
            resolveRuntimeProviderState({ hasController: true, nativeExecutionEnabled: false, suggestedKernelExtensionId: 'vscode.python' })
        ).toBe('compatibility');
        expect(resolveRuntimeProviderState({ hasController: true, nativeExecutionEnabled: false })).toBe('profile-disabled');
        expect(resolveRuntimeProviderState({ hasController: true, nativeExecutionEnabled: true })).toBe('ready');
    });

    it('reads workspace trust from context expressions and stays unknown on failure', () => {
        expect(readWorkspaceTrustFromContext({ match: (expr) => expr === 'isWorkspaceTrusted == true' })).toBe('trusted');
        expect(readWorkspaceTrustFromContext({ match: (expr) => expr === 'isWorkspaceTrusted == false' })).toBe('untrusted');
        expect(readWorkspaceTrustFromContext({ match: () => false })).toBe('unknown');
        expect(
            readWorkspaceTrustFromContext({
                match: () => {
                    throw new Error('no context');
                }
            })
        ).toBe('unknown');
        expect(readWorkspaceTrustFromContext(undefined)).toBe('unknown');
    });

    it('sanitizes and bounds error/traceback text without leaking interpreter paths', () => {
        expect(redactInterpreterPaths('using /usr/bin/python3 to run')).toBe('using <path> to run');
        expect(redactInterpreterPaths('C:\\Users\\me\\venv\\Scripts\\python.exe failed')).toBe('<path> failed');
        expect(sanitizeRuntimeErrorText('  boom\n  exploded  ')).toBe('boom exploded');
        expect(sanitizeRuntimeErrorText('x'.repeat(1000)).length).toBeLessThanOrEqual(RUNTIME_LIMITS.maxErrorChars);
        expect(sanitizeRuntimeErrorText(new Error('failed /opt/envs/a/bin/python3.11'))).toBe('failed <path>');
        const traceback = sanitizeTracebackText(
            '\u001b[31mTraceback\u001b[0m\r\n  File "/opt/envs/study/lib/python3.12/site-packages/m.py"\nValueError: bad\n'
        );
        expect(traceback).toContain('Traceback');
        expect(traceback).toContain('<path>');
        expect(traceback).not.toContain('\u001b');
        expect(traceback).toContain('ValueError: bad');
        expect(sanitizeTracebackText('')).toBeUndefined();
        expect(sanitizeTracebackText(undefined)).toBeUndefined();
    });

    it('resolves runtime action command arguments for model/cell commands', () => {
        const model = { uri: URI };
        const cellObject = { handle: 2 };
        const context = {
            model,
            getCellByHandle: (handle: number) => (handle === 2 ? cellObject : undefined)
        };
        expect(
            resolveRuntimeActionArgs(
                { id: 'select-kernel', label: 'Select Kernel', tooltip: '', commandId: RUNTIME_COMMANDS.selectKernel },
                context
            )
        ).toEqual([model]);
        expect(
            resolveRuntimeActionArgs(
                {
                    id: 'run-stale-cell',
                    label: 'Run Cell',
                    tooltip: '',
                    commandId: RUNTIME_COMMANDS.executeCell,
                    targetHandle: 2
                },
                context
            )
        ).toEqual([model, cellObject]);
        expect(
            resolveRuntimeActionArgs({ id: 'restart-kernel', label: 'Restart', tooltip: '', commandId: RUNTIME_COMMANDS.restart }, context)
        ).toEqual([]);
        expect(
            resolveRuntimeActionArgs(
                {
                    id: 'run-stale-cell',
                    label: 'Run Cell',
                    tooltip: '',
                    commandId: RUNTIME_COMMANDS.executeCell,
                    targetHandle: 99
                },
                context
            )
        ).toEqual([]);
    });
});

describe('NotebookRuntimeTracker provenance, queue and races', () => {
    function trackerModel(cells: RuntimeCellLike[]): RuntimeNotebookModelLike & { cells: RuntimeCellLike[] } {
        return { uri: { toString: () => URI }, cells };
    }

    it('tracks per-handle source provenance and clears stale state on rerun', () => {
        const model = trackerModel([withOutputs(1, 'a = 1'), cell(2, 'b = 2')]);
        const tracker = new NotebookRuntimeTracker();
        tracker.setModel(model, URI);
        tracker.observeSession(model, undefined);
        const exec1 = { state: 1 };
        tracker.observeExecution(model, 1, 'a = 1', exec1, 1);
        tracker.observeExecution(model, 1, 'a = 1', exec1, RUNTIME_EXECUTION_STATE_EXECUTING);
        tracker.completeExecution(model, 1, exec1, 'a = 1', { lastRunSuccess: true });
        expect(tracker.getOutputSource(model, 1)).toBe('a = 1');
        expect(tracker.getStaleHandles(model)).toEqual([]);

        (model.cells[0] as { source?: string }).source = 'a = 2';
        expect(tracker.getStaleHandles(model)).toEqual([1]);

        const exec2 = { state: 1 };
        tracker.observeExecution(model, 1, 'a = 2', exec2, RUNTIME_EXECUTION_STATE_EXECUTING);
        expect(tracker.getOutputSource(model, 1)).toBeUndefined();
        expect(tracker.getStaleHandles(model)).toEqual([]);
        tracker.completeExecution(model, 1, exec2, 'a = 2', { lastRunSuccess: true });
        expect(tracker.getOutputSource(model, 1)).toBe('a = 2');
        expect(tracker.getStaleHandles(model)).toEqual([]);

        (model.cells[0] as { source?: string }).source = 'a = 3';
        expect(tracker.getStaleHandles(model)).toEqual([1]);
        // A successful rerun of another cell does not clear this cell's stale marker.
        const execOther = { state: 1 };
        tracker.observeExecution(model, 2, 'b = 2', execOther, RUNTIME_EXECUTION_STATE_EXECUTING);
        tracker.completeExecution(model, 2, execOther, 'b = 2', { lastRunSuccess: true });
        expect(tracker.getStaleHandles(model)).toEqual([1]);
    });

    it('does not establish provenance for an execution skipped before it started', () => {
        const model = trackerModel([withOutputs(1, 'a = 1')]);
        const tracker = new NotebookRuntimeTracker();
        tracker.setModel(model, URI);
        const skipped = { state: 1 };
        tracker.observeExecution(model, 1, 'a = 1', skipped, 1);
        tracker.completeExecution(model, 1, skipped, 'a = 2', { lastRunSuccess: false });
        expect(tracker.getOutputSource(model, 1)).toBeUndefined();
        expect(tracker.getStaleHandles(model)).toEqual([]);
    });

    it('ignores delayed completion from an older execution object after a newer run starts', () => {
        const model = trackerModel([withOutputs(1, 'a = 1')]);
        const tracker = new NotebookRuntimeTracker();
        tracker.setModel(model, URI);
        tracker.observeSession(
            model,
            sessionState({ status: 'busy', session: { sessionId: 's1', generation: 1 }, activeCellHandles: [1] })
        );
        (model.cells[0] as { source?: string }).source = 'a = 2';
        const oldRun = { state: 3 };
        tracker.observeExecution(model, 1, 'a = 1', oldRun, 3);
        const newRun = { state: 3 };
        tracker.observeExecution(model, 1, 'a = 2', newRun, 3);
        tracker.completeExecution(model, 1, oldRun, 'a = 3', { lastRunSuccess: true });
        expect(tracker.getOutputSource(model, 1)).toBeUndefined();
        tracker.completeExecution(model, 1, newRun, 'a = 2', { lastRunSuccess: true });
        expect(tracker.getOutputSource(model, 1)).toBe('a = 2');
        expect(tracker.getStaleHandles(model)).toEqual([]);
    });

    it('clears pending progress and provenance on restart/target switch and ignores old completions', () => {
        const model = trackerModel([withOutputs(1, 'a = 1'), cell(2, 'b = 2'), cell(3, 'c = 3')]);
        const tracker = new NotebookRuntimeTracker();
        tracker.setModel(model, URI);
        const gen1 = sessionState({
            status: 'busy',
            session: { sessionId: 's1', generation: 1 },
            activeCellHandles: [1],
            queuedCellHandles: [2, 3]
        });
        tracker.observeSession(model, gen1);
        expect(tracker.getQueueSnapshot()).toEqual([1, 2, 3]);
        const oldRun = { state: 3 };
        tracker.observeExecution(model, 1, 'a = 1', oldRun, 3);

        const gen2 = sessionState({
            status: 'restarting',
            session: { sessionId: 's1', generation: 2 },
            activeCellHandles: [],
            queuedCellHandles: []
        });
        tracker.observeSession(model, gen2);
        expect(tracker.getQueueSnapshot()).toBeUndefined();
        expect(tracker.getActiveExecution(model, 1)).toBeUndefined();
        tracker.completeExecution(model, 1, oldRun, 'a = 1', { lastRunSuccess: true });
        expect(tracker.getOutputSource(model, 1)).toBeUndefined();

        const newRun = { state: 3 };
        tracker.observeExecution(model, 1, 'a = 1', newRun, 3);
        tracker.completeExecution(model, 1, newRun, 'a = 1', { lastRunSuccess: true });
        expect(tracker.getOutputSource(model, 1)).toBe('a = 1');

        // Target switch clears queue/provenance-active work but preserves stale observation for output source.
        (model.cells[0] as { source?: string }).source = 'a = 5';
        const switched = sessionState({
            status: 'starting',
            session: undefined,
            target: { id: 'target-b', revision: 'r2', displayName: 'other-env' },
            activeCellHandles: [2],
            queuedCellHandles: [3]
        });
        tracker.observeSession(model, switched);
        expect(tracker.getQueueSnapshot()).toEqual([2, 3]);
        expect(tracker.getStaleHandles(model)).toEqual([1]);
    });

    it('preserves a queued execution observed before the first session binding for the same target', () => {
        const model = trackerModel([withOutputs(1, 'a = 1')]);
        const tracker = new NotebookRuntimeTracker();
        tracker.setModel(model, URI);
        tracker.observeSession(model, sessionState({ status: 'stopped', session: undefined }));
        const queuedExec = { state: 1 };
        tracker.observeExecution(model, 1, 'original source', queuedExec, 1);
        // Target assigned then session starts; the same execution object transitions to executing.
        tracker.observeSession(model, sessionState({ status: 'starting', session: undefined }));
        tracker.observeSession(
            model,
            sessionState({ status: 'busy', session: { sessionId: 's1', generation: 1 }, activeCellHandles: [1] })
        );
        tracker.observeExecution(model, 1, 'edited while queued', queuedExec, RUNTIME_EXECUTION_STATE_EXECUTING);
        // Source captured when the execution was queued is used as output provenance.
        (model.cells[0] as { source?: string }).source = 'edited while queued';
        tracker.completeExecution(model, 1, queuedExec, 'edited while queued', { lastRunSuccess: true });
        expect(tracker.getOutputSource(model, 1)).toBe('original source');
        expect(tracker.getStaleHandles(model)).toEqual([1]);
    });

    it('never attaches old-model/old-URI events to a replacement model', () => {
        const modelA = trackerModel([withOutputs(1, 'a = 1')]);
        const modelB = trackerModel([withOutputs(1, 'b = 1')]);
        const tracker = new NotebookRuntimeTracker();
        tracker.setModel(modelA, URI);
        const execA = { state: 3 };
        tracker.observeExecution(modelA, 1, 'a = 1', execA, 3);
        // Delayed session state for another URI is ignored.
        tracker.observeSession(modelA, sessionState({ notebookUri: 'file:///workspace/other.ipynb', activeCellHandles: [1] }));
        expect(tracker.getQueueSnapshot()).toBeUndefined();

        tracker.setModel(modelB, URI);
        expect(tracker.getStaleHandles(modelB)).toEqual([]);
        tracker.completeExecution(modelA, 1, execA, 'a = 1', { lastRunSuccess: true });
        expect(tracker.getOutputSource(modelA, 1)).toBeUndefined();
        expect(tracker.getOutputSource(modelB, 1)).toBeUndefined();
        tracker.observeExecution(modelB, 1, 'b = 1', { state: 3 }, 3);
        expect(tracker.getStaleHandles(modelA)).toEqual([]);
    });

    it('keeps deterministic queue progress across cell transitions and clears when idle', () => {
        const model = trackerModel([cell(1, 'a'), cell(2, 'b'), cell(3, 'c')]);
        const tracker = new NotebookRuntimeTracker();
        tracker.setModel(model, URI);
        tracker.observeSession(
            model,
            sessionState({ status: 'busy', session: { sessionId: 's1', generation: 1 }, activeCellHandles: [1], queuedCellHandles: [2, 3] })
        );
        expect(tracker.getQueueSnapshot()).toEqual([1, 2, 3]);
        tracker.observeSession(
            model,
            sessionState({ status: 'busy', session: { sessionId: 's1', generation: 1 }, activeCellHandles: [2], queuedCellHandles: [3] }),
            { hasPendingExecutions: true }
        );
        expect(tracker.getQueueSnapshot()).toEqual([1, 2, 3]);
        tracker.observeSession(
            model,
            sessionState({ status: 'ready', session: { sessionId: 's1', generation: 1 }, activeCellHandles: [], queuedCellHandles: [] }),
            { hasPendingExecutions: false }
        );
        expect(tracker.getQueueSnapshot()).toBeUndefined();
    });

    it('derives queue snapshots for mid-run observation without inventing completed cells', () => {
        const model = trackerModel([cell(1, 'a'), cell(2, 'b'), cell(3, 'c')]);
        const tracker = new NotebookRuntimeTracker();
        tracker.setModel(model, URI);
        tracker.observeSession(
            model,
            sessionState({ status: 'busy', session: { sessionId: 's1', generation: 1 }, activeCellHandles: [2], queuedCellHandles: [3] })
        );
        expect(tracker.getQueueSnapshot()).toEqual([2, 3]);
    });

    it('records skipped queued cells at failure and clears the note on the next run', () => {
        const model = trackerModel([cell(1, 'a'), cell(2, 'b'), cell(3, 'c'), cell(4, 'd')]);
        const tracker = new NotebookRuntimeTracker();
        tracker.setModel(model, URI);
        const exec = { state: 3 };
        tracker.observeExecution(model, 2, 'b', exec, 3);
        tracker.completeExecution(model, 2, exec, 'b', { lastRunSuccess: false, queuedHandlesAtCompletion: [3, 4] });
        expect(tracker.getSkippedAfterFailure()).toEqual({ count: 2, failedHandle: 2 });
        tracker.observeExecution(model, 2, 'b', { state: 1 }, 1);
        expect(tracker.getSkippedAfterFailure()).toBeUndefined();
    });

    it('disposes cleanly and ignores late events', () => {
        const model = trackerModel([withOutputs(1, 'a = 1')]);
        const tracker = new NotebookRuntimeTracker();
        tracker.setModel(model, URI);
        tracker.observeSession(model, sessionState({ activeCellHandles: [1] }));
        const execution = { state: 3 };
        tracker.observeExecution(model, 1, 'a = 1', execution, 3);
        expect(tracker.hasActiveRuns()).toBe(true);
        expect(tracker.getActiveExecution(model, 1)).toBe(execution);
        tracker.dispose();
        expect(tracker.isDisposed()).toBe(true);
        expect(tracker.hasActiveRuns()).toBe(false);
        expect(tracker.getActiveExecution(model, 1)).toBeUndefined();
        tracker.observeExecution(model, 1, 'a = 1', { state: 3 }, 3);
        tracker.completeExecution(model, 1, { state: 3 }, 'a = 1', { lastRunSuccess: true });
        expect(tracker.getStaleHandles(model)).toEqual([]);
        expect(tracker.getOutputSource(model, 1)).toBeUndefined();
        expect(tracker.getQueueSnapshot()).toBeUndefined();
        expect(tracker.getSkippedAfterFailure()).toBeUndefined();
    });
});

describe('RuntimeAnnouncementTracker', () => {
    function presentation(overrides: Partial<RuntimePresentation>): RuntimePresentation {
        return {
            state: 'hidden',
            visible: false,
            tone: 'neutral',
            title: '',
            actions: [],
            icon: '',
            provider: 'ready',
            target: { selected: false, bound: false, liveSession: false, suggestedKernelIgnored: false },
            ...overrides
        };
    }

    it('announces started/failed/crashed/stopped transitions exactly once', () => {
        const tracker = new RuntimeAnnouncementTracker();
        const runningCell2 = presentation({
            state: 'running',
            visible: true,
            activity: { status: 'running', activeHandle: 2, activeCellNumber: 2, activeCount: 1, queuedCount: 0, determinate: false },
            announcement: { key: 'started:2', text: 'Started Cell 2.' }
        });
        expect(tracker.next(runningCell2)).toBe('Started Cell 2.');
        expect(tracker.next(runningCell2)).toBeUndefined();
        expect(tracker.next({ ...runningCell2 })).toBeUndefined();

        const runningCell3 = presentation({
            state: 'running',
            visible: true,
            activity: { status: 'running', activeHandle: 3, activeCellNumber: 3, activeCount: 1, queuedCount: 0, determinate: false },
            announcement: { key: 'started:3', text: 'Started Cell 3.' }
        });
        expect(tracker.next(runningCell3)).toBe('Started Cell 3.');

        const failed = presentation({
            state: 'failed-cell',
            visible: true,
            failure: {
                cellHandle: 3,
                cellNumber: 3,
                count: 1,
                exceptionName: 'ValueError',
                exceptionMessage: 'bad',
                traceback: 'Traceback',
                provenance: 'observed'
            },
            announcement: { key: 'failed:3:observed:ValueError:bad', text: 'Cell 3 failed: ValueError.' }
        });
        expect(tracker.next(failed)).toBe('Cell 3 failed: ValueError.');
        expect(tracker.next(failed)).toBeUndefined();

        const crashed = presentation({
            state: 'session-error',
            visible: true,
            sessionStatus: 'failed',
            announcement: { key: 'crashed:kernelExited:boom', text: 'Notebook kernel exited.' }
        });
        expect(tracker.next(crashed)).toBe('Notebook kernel exited.');
        expect(tracker.next(crashed)).toBeUndefined();

        // Stopped transition after an active run.
        const active = presentation({
            state: 'running',
            visible: true,
            sessionStatus: 'busy',
            activity: { status: 'running', activeHandle: 1, activeCellNumber: 1, activeCount: 1, queuedCount: 0, determinate: false },
            announcement: { key: 'started:1', text: 'Started Cell 1.' }
        });
        expect(tracker.next(active)).toBe('Started Cell 1.');
        const stopped = presentation({ state: 'idle', visible: false, sessionStatus: 'stopped' });
        expect(tracker.next(stopped)).toBe('Notebook session stopped.');
        expect(tracker.next(stopped)).toBeUndefined();
    });

    it('does not announce normal completion or repeated streaming renders', () => {
        const tracker = new RuntimeAnnouncementTracker();
        const active = presentation({
            state: 'running',
            visible: true,
            sessionStatus: 'busy',
            activity: { status: 'running', activeHandle: 1, activeCellNumber: 1, activeCount: 1, queuedCount: 0, determinate: false },
            announcement: { key: 'started:1', text: 'Started Cell 1.' }
        });
        expect(tracker.next(active)).toBe('Started Cell 1.');
        const idleReady = presentation({ state: 'hidden', visible: false, sessionStatus: 'ready' });
        expect(tracker.next(idleReady)).toBeUndefined();
        expect(tracker.next(idleReady)).toBeUndefined();
        const stoppedLater = presentation({ state: 'idle', visible: false, sessionStatus: 'stopped' });
        expect(tracker.next(stoppedLater)).toBeUndefined();
    });

    it('resets cleanly', () => {
        const tracker = new RuntimeAnnouncementTracker();
        const running = presentation({
            state: 'running',
            visible: true,
            activity: { status: 'running', activeHandle: 1, activeCellNumber: 1, activeCount: 1, queuedCount: 0, determinate: false },
            announcement: { key: 'started:1', text: 'Started Cell 1.' }
        });
        expect(tracker.next(running)).toBe('Started Cell 1.');
        tracker.reset();
        expect(tracker.next(running)).toBe('Started Cell 1.');
    });
});

describe('attachRuntimeEvents', () => {
    interface FakeEmitter {
        readonly event: (listener: (...args: any[]) => void) => { dispose(): void };
        fire(value?: unknown): void;
        listenerCount(): number;
        disposeCount(): number;
    }

    function fakeEmitter(): FakeEmitter {
        const listeners = new Set<(...args: any[]) => void>();
        let disposed = 0;
        return {
            event(listener) {
                listeners.add(listener);
                return {
                    dispose() {
                        disposed += 1;
                        listeners.delete(listener);
                    }
                };
            },
            fire(value) {
                for (const listener of Array.from(listeners)) {
                    listener(value);
                }
            },
            listenerCount: () => listeners.size,
            disposeCount: () => disposed
        };
    }

    function fakeModel(): RuntimeNotebookModelLike & {
        cells: RuntimeCellLike[];
        onDidChangeContent: FakeEmitter['event'];
        onContentChanged: FakeEmitter['event'];
        onDidDispose: FakeEmitter['event'];
        contentEmitter: FakeEmitter;
        disposeEmitter: FakeEmitter;
    } {
        const content = fakeEmitter();
        const dispose = fakeEmitter();
        return {
            uri: { toString: () => URI },
            cells: [
                withOutputs(1, 'a = 1', { uri: { toString: () => `${URI}#cell-1` } }),
                cell(2, 'b = 2', { uri: { toString: () => `${URI}#cell-2` } }),
                cell(3, 'c = 3', { uri: { toString: () => `${URI}#cell-3` } })
            ],
            onDidChangeContent: content.event,
            onContentChanged: fakeEmitter().event,
            onDidDispose: dispose.event,
            contentEmitter: content,
            disposeEmitter: dispose
        };
    }

    it('subscribes, tracks completion/staleness, ignores other URIs and disposes everything', () => {
        const model = fakeModel();
        const sessionEmitter = fakeEmitter();
        const executionEmitter = fakeEmitter();
        const kernelEmitter = fakeEmitter();
        const contextEmitter = fakeEmitter();
        const readinessEmitter = fakeEmitter();
        let currentSessionState: RuntimeSessionStateLike | undefined = sessionStateForTest();
        const liveExecutions = new Map<unknown, unknown>();
        const executionService = {
            onDidChangeExecution: executionEmitter.event,
            getCellExecution: (cellUri: unknown) => liveExecutions.get(cellUri) as never
        };
        const schedule = vi.fn();
        const onModelDisposed = vi.fn();
        const tracker = new NotebookRuntimeTracker();
        const options: RuntimeEventAttachmentOptions = {
            model,
            tracker,
            schedule,
            readSessionState: () => currentSessionState,
            sessionService: { onDidChangeSessions: sessionEmitter.event, getSessionState: () => currentSessionState },
            executionStateService: executionService,
            kernelService: {
                onDidChangeSelectedKernel: kernelEmitter.event,
                onDidAddKernel: kernelEmitter.event,
                onDidRemoveKernel: kernelEmitter.event,
                onDidChangeNotebookAffinity: kernelEmitter.event
            },
            contextKeyService: { onDidChange: contextEmitter.event },
            kernelController: { onDidChangeReadiness: readinessEmitter.event },
            onModelDisposed
        };
        function sessionStateForTest(): RuntimeSessionStateLike {
            return sessionState({
                status: 'busy',
                session: { sessionId: 's1', generation: 1 },
                activeCellHandles: [1],
                queuedCellHandles: [2, 3]
            });
        }
        const attachment = attachRuntimeEvents(options);
        expect(schedule).toHaveBeenCalled();
        expect(tracker.getQueueSnapshot()).toEqual([1, 2, 3]);
        expect(sessionEmitter.listenerCount()).toBe(1);
        expect(executionEmitter.listenerCount()).toBe(1);

        const execution1 = { state: 1 };
        liveExecutions.set(model.cells[0].uri, execution1);
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 1, changed: execution1 });
        execution1.state = RUNTIME_EXECUTION_STATE_EXECUTING;
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 1, changed: execution1 });
        // A late event for another notebook must not attach to this model's cells.
        executionEmitter.fire({ notebook: { toString: () => 'file:///workspace/other.ipynb' }, cellHandle: 1, changed: { state: 3 } });
        expect(tracker.getActiveExecution(model, 1)).toBe(execution1);

        // Complete while the source has changed during execution.
        (model.cells[0] as { source?: string }).source = 'a = 2';
        (model.cells[0] as { internalMetadata?: unknown }).internalMetadata = { lastRunSuccess: true };
        currentSessionState = sessionState({
            status: 'ready',
            session: { sessionId: 's1', generation: 1 },
            activeCellHandles: [],
            queuedCellHandles: []
        });
        liveExecutions.delete(model.cells[0].uri);
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 1, changed: undefined });
        expect(tracker.getOutputSource(model, 1)).toBe('a = 1');
        expect(tracker.getStaleHandles(model)).toEqual([1]);
        expect(schedule).toHaveBeenCalledTimes(4);

        // Content changes schedule coalesced renders without mutating metadata.
        model.contentEmitter.fire();
        expect(schedule).toHaveBeenCalledTimes(5);
        model.disposeEmitter.fire();
        expect(onModelDisposed).toHaveBeenCalledTimes(1);

        attachment.dispose();
        expect(sessionEmitter.listenerCount()).toBe(0);
        expect(executionEmitter.listenerCount()).toBe(0);
        expect(kernelEmitter.listenerCount()).toBe(0);
        expect(contextEmitter.listenerCount()).toBe(0);
        expect(readinessEmitter.listenerCount()).toBe(0);
        expect(model.contentEmitter.listenerCount()).toBe(0);
        expect(model.disposeEmitter.listenerCount()).toBe(0);
        const callsAfterDispose = schedule.mock.calls.length;
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 1, changed: { state: 3 } });
        sessionEmitter.fire();
        expect(schedule.mock.calls.length).toBe(callsAfterDispose);
        attachment.dispose();
    });

    it('captures skipped queued cells when a failed execution completes with queued handles', () => {
        const model = fakeModel();
        const executionEmitter = fakeEmitter();
        const liveExecutions = new Map<unknown, unknown>();
        let currentSessionState: RuntimeSessionStateLike = sessionState({
            status: 'busy',
            session: { sessionId: 's1', generation: 1 },
            activeCellHandles: [2],
            queuedCellHandles: [3]
        });
        const tracker = new NotebookRuntimeTracker();
        const attachment = attachRuntimeEvents({
            model,
            tracker,
            schedule: vi.fn(),
            readSessionState: () => currentSessionState,
            executionStateService: {
                onDidChangeExecution: executionEmitter.event,
                getCellExecution: (cellUri: unknown) => liveExecutions.get(cellUri) as never
            }
        });
        const execution = { state: RUNTIME_EXECUTION_STATE_EXECUTING };
        liveExecutions.set(model.cells[1].uri, execution);
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 2, changed: execution });
        (model.cells[1] as { internalMetadata?: unknown }).internalMetadata = { lastRunSuccess: false };
        liveExecutions.delete(model.cells[1].uri);
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 2, changed: undefined });
        expect(tracker.getSkippedAfterFailure()).toEqual({ count: 1, failedHandle: 2 });
        currentSessionState = sessionState({
            status: 'ready',
            session: { sessionId: 's1', generation: 1 },
            activeCellHandles: [],
            queuedCellHandles: []
        });
        attachment.syncNow();
        expect(tracker.getSkippedAfterFailure()).toEqual({ count: 1, failedHandle: 2 });
        attachment.dispose();
    });

    it('clears pending progress on helper exit and offers recovery without replay', () => {
        const model = fakeModel();
        const sessionEmitter = fakeEmitter();
        const executionEmitter = fakeEmitter();
        const liveExecutions = new Map<unknown, unknown>();
        let currentSessionState: RuntimeSessionStateLike = sessionState({
            status: 'busy',
            session: { sessionId: 's1', generation: 1 },
            activeCellHandles: [1],
            queuedCellHandles: [2, 3]
        });
        const tracker = new NotebookRuntimeTracker();
        const attachment = attachRuntimeEvents({
            model,
            tracker,
            schedule: vi.fn(),
            readSessionState: () => currentSessionState,
            sessionService: { onDidChangeSessions: sessionEmitter.event, getSessionState: () => currentSessionState },
            executionStateService: {
                onDidChangeExecution: executionEmitter.event,
                getCellExecution: (cellUri: unknown) => liveExecutions.get(cellUri) as never
            }
        });
        const execution = { state: 3 };
        liveExecutions.set(model.cells[0].uri, execution);
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 1, changed: execution });
        expect(tracker.getActiveExecution(model, 1)).toBe(execution);
        expect(tracker.getQueueSnapshot()).toEqual([1, 2, 3]);

        // Helper exits: session ref clears, active/queued work is gone and error surfaces.
        liveExecutions.delete(model.cells[0].uri);
        currentSessionState = sessionState({
            status: 'failed',
            session: undefined,
            activeCellHandles: [],
            queuedCellHandles: [],
            error: { code: 'kernelExited', message: 'The Python kernel exited unexpectedly.' }
        });
        sessionEmitter.fire();
        expect(tracker.getActiveExecution(model, 1)).toBeUndefined();
        expect(tracker.getQueueSnapshot()).toBeUndefined();
        expect(tracker.hasActiveRuns()).toBe(false);
        const presentation = buildRuntimePresentation({
            uri: URI,
            cells: model.cells,
            providerState: 'ready',
            workspaceTrust: 'trusted',
            selectedKernel: { label: 'study-py' },
            sessionState: currentSessionState,
            staleCellHandles: tracker.getStaleHandles(model),
            isCommandAvailable: (id) => ALL_COMMANDS.includes(id)
        });
        expect(presentation.state).toBe('session-error');
        expect(presentation.title).toBe('Notebook kernel exited');
        expect(presentation.activity).toBeUndefined();
        expect(presentation.detail).toContain('Last output is preserved');
        expect(presentation.actions.map((action) => action.label)).toEqual(
            expect.arrayContaining(['Select Kernel', 'Choose Environment', 'Restart Notebook Kernel'])
        );
        expect(presentation.actions.some((action) => /run|replay|continue/i.test(action.label))).toBe(false);
        attachment.dispose();
    });

    it('ignores delayed old execution events after restart or target switch', () => {
        const model = fakeModel();
        const sessionEmitter = fakeEmitter();
        const executionEmitter = fakeEmitter();
        const liveExecutions = new Map<unknown, unknown>();
        let currentSessionState: RuntimeSessionStateLike = sessionState({
            status: 'busy',
            session: { sessionId: 's1', generation: 1 },
            activeCellHandles: [1]
        });
        const tracker = new NotebookRuntimeTracker();
        const attachment = attachRuntimeEvents({
            model,
            tracker,
            schedule: vi.fn(),
            readSessionState: () => currentSessionState,
            sessionService: { onDidChangeSessions: sessionEmitter.event, getSessionState: () => currentSessionState },
            executionStateService: {
                onDidChangeExecution: executionEmitter.event,
                getCellExecution: (cellUri: unknown) => liveExecutions.get(cellUri) as never
            }
        });
        const oldExecution = { state: 3 };
        liveExecutions.set(model.cells[0].uri, oldExecution);
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 1, changed: oldExecution });
        expect(tracker.getActiveExecution(model, 1)).toBe(oldExecution);

        // Restart generation: tracker clears pending work.
        currentSessionState = sessionState({
            status: 'restarting',
            session: { sessionId: 's1', generation: 2 },
            activeCellHandles: []
        });
        sessionEmitter.fire();
        expect(tracker.getActiveExecution(model, 1)).toBeUndefined();

        // A delayed change event carrying the old execution object is not current in the service.
        liveExecutions.delete(model.cells[0].uri);
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 1, changed: oldExecution });
        expect(tracker.getActiveExecution(model, 1)).toBeUndefined();

        // A new execution for the same handle is accepted after restart.
        const newExecution = { state: 1 };
        liveExecutions.set(model.cells[0].uri, newExecution);
        currentSessionState = sessionState({
            status: 'busy',
            session: { sessionId: 's1', generation: 2 },
            activeCellHandles: [1]
        });
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 1, changed: newExecution });
        expect(tracker.getActiveExecution(model, 1)).toBe(newExecution);

        // Target switch clears pending progress; old completion cannot attach to the new target.
        liveExecutions.delete(model.cells[0].uri);
        currentSessionState = sessionState({
            status: 'starting',
            session: undefined,
            target: { id: 'target-b', revision: 'r2', displayName: 'other-env' },
            activeCellHandles: [],
            queuedCellHandles: []
        });
        sessionEmitter.fire();
        expect(tracker.getActiveExecution(model, 1)).toBeUndefined();
        executionEmitter.fire({ notebook: { toString: () => URI }, cellHandle: 1, changed: undefined });
        expect(tracker.getOutputSource(model, 1)).toBeUndefined();
        attachment.dispose();
    });
});
