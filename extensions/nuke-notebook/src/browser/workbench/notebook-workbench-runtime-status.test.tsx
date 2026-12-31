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

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));

import { RUNTIME_COMMANDS, buildRuntimePresentation, extractCellFailure } from './notebook-workbench-runtime-model';
import type { RuntimeCellLike, RuntimePresentationInput, RuntimeSessionStateLike } from './notebook-workbench-runtime-model';
import { RuntimeStatusBanner, WorkbenchNotebookRuntimeStatus, copyPlainTextToClipboard } from './notebook-workbench-runtime-status';
import type { WorkbenchNotebookRuntimeStatusProps } from './notebook-workbench-runtime-status';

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

function runtimeInput(overrides: Partial<RuntimePresentationInput> = {}): RuntimePresentationInput {
    return {
        uri: URI,
        cells: [cell(1, 'a = 1'), cell(2, 'b = 2'), cell(3, 'c = 3')],
        providerState: 'ready',
        workspaceTrust: 'trusted',
        isCommandAvailable: (id) => ALL_COMMANDS.includes(id),
        ...overrides
    };
}

function renderBanner(
    overrides: Partial<RuntimePresentationInput> = {},
    options: {
        readonly expanded?: boolean;
        readonly announcement?: { readonly id: number; readonly text: string };
        readonly onAction?: (action: unknown) => void;
    } = {}
): string {
    const presentation = buildRuntimePresentation(runtimeInput({ ...overrides, tracebackExpanded: options.expanded === true }));
    return renderToStaticMarkup(
        React.createElement(RuntimeStatusBanner, {
            presentation,
            expandedTraceback: options.expanded === true,
            ...(options.announcement ? { announcement: options.announcement } : {}),
            onAction: options.onAction ?? (() => undefined)
        })
    );
}

function fakeSessionState(overrides: Partial<RuntimeSessionStateLike> = {}): RuntimeSessionStateLike {
    return {
        notebookUri: URI,
        notebookName: 'study.ipynb',
        workspaceId: 'workspace',
        status: 'busy',
        targetConfirmed: true,
        target: { id: 'target-a', revision: 'r1', displayName: 'study-py' },
        session: { sessionId: 's1', generation: 1 },
        activeCellHandles: [2],
        queuedCellHandles: [],
        ...overrides
    };
}

function fakeProps(overrides?: {
    readonly model?: Record<string, unknown>;
    readonly session?: RuntimeSessionStateLike | undefined;
    readonly variant?: 'native' | 'helper-missing' | 'readiness-error';
}): WorkbenchNotebookRuntimeStatusProps {
    const model =
        overrides?.model ??
        ({
            uri: { toString: () => URI },
            cells: [cell(1, 'a = 1'), cell(2, 'b = 2'), cell(3, 'c = 3')],
            readOnly: false
        } as Record<string, unknown>);
    const commands = new Map(ALL_COMMANDS.map((id) => [id, { id, label: id }]));
    const commandMap: Map<string, { id: string; label: string }> = commands;
    const variant = overrides?.variant ?? 'native';
    const kernel = variant === 'native' ? { label: 'study-py', extensionId: 'nuke-notebook', implementsInterrupt: true } : undefined;
    const session = overrides && 'session' in overrides ? overrides.session : variant === 'native' ? fakeSessionState() : undefined;
    const readinessState = variant === 'helper-missing' ? 'helper-unavailable' : variant === 'readiness-error' ? 'error' : 'enabled';
    return {
        notebookModel: model as unknown as WorkbenchNotebookRuntimeStatusProps['notebookModel'],
        commandRegistry: {
            getCommand: (id: string) => commandMap.get(id),
            executeCommand: vi.fn(async () => undefined)
        } as unknown as WorkbenchNotebookRuntimeStatusProps['commandRegistry'],
        notebookKernelService: {
            getSelectedNotebookKernel: () => kernel,
            getSelectedOrSuggestedKernel: () => kernel
        } as unknown as WorkbenchNotebookRuntimeStatusProps['notebookKernelService'],
        contextKeyService: {
            match: (expression: string) => expression === 'isWorkspaceTrusted == true'
        } as unknown as WorkbenchNotebookRuntimeStatusProps['contextKeyService'],
        sessionService: {
            getSessionState: (uri: { toString(): string }) => (uri.toString() === URI ? session : undefined)
        } as unknown as WorkbenchNotebookRuntimeStatusProps['sessionService'],
        notebookService: {
            getNotebookEditorModel: (uri: { toString(): string }) => (uri.toString() === URI ? model : undefined)
        } as unknown as WorkbenchNotebookRuntimeStatusProps['notebookService'],
        kernelController: {
            getReadinessState: () => readinessState,
            refreshKernels: vi.fn(async () => undefined)
        } as unknown as WorkbenchNotebookRuntimeStatusProps['kernelController'],
        executionStateService: {
            getCellExecution: () => undefined
        } as unknown as WorkbenchNotebookRuntimeStatusProps['executionStateService'],
        messageService: { warn: vi.fn(async () => undefined) } as unknown as WorkbenchNotebookRuntimeStatusProps['messageService']
    };
}

describe('RuntimeStatusBanner markup and accessibility', () => {
    it('renders a hidden polite live region even when the banner is hidden', () => {
        const html = renderBanner({ selectedKernel: { label: 'study-py' } });
        expect(html).toContain('role="status"');
        expect(html).toContain('aria-live="polite"');
        expect(html).toContain('aria-atomic="true"');
        expect(html).toContain('nuke-notebook-workbench-sr-only');
        expect(html).not.toContain('Notebook runtime status');
        expect(html).not.toContain('nuke-notebook-workbench-runtime-state-');
        expect(html).not.toContain(' title=');
    });

    it('hides the startup strip while keeping one polite live announcement', () => {
        const html = renderBanner(
            {
                selectedKernel: { label: 'study-py' },
                sessionState: fakeSessionState({ status: 'starting', activeCellHandles: [], queuedCellHandles: [] })
            },
            { announcement: { id: 1, text: 'Starting study-py.' } }
        );
        expect(html).toContain('role="status"');
        expect(html).toContain('Starting study-py.');
        expect(html).not.toContain('aria-label="Notebook runtime status"');
        expect(html).not.toContain('Starting the Python kernel for this notebook.');
        expect(html).not.toContain('<button');
    });

    it('renders running status with current cell, real buttons and no native title hints', () => {
        const html = renderBanner(
            {
                selectedKernel: { label: 'study-py', implementsInterrupt: true },
                sessionState: fakeSessionState()
            },
            { announcement: { id: 1, text: 'Started Cell 2.' } }
        );
        expect(html).toContain('role="region"');
        expect(html).toContain('aria-label="Notebook runtime status"');
        expect(html).toContain('Running Cell 2');
        expect(html).not.toContain('Progress is indeterminate.');
        expect(html).toContain('role="status"');
        expect(html).toContain('Started Cell 2.');
        expect(html).toContain('<button');
        expect(html).toContain('type="button"');
        expect(html).toContain('aria-label="Jump to Running"');
        expect(html).toContain('aria-label="Interrupt"');
        expect(html).toContain('data-nuke-runtime-action="jump-to-running"');
        expect(html).toContain('data-nuke-runtime-action="interrupt"');
        expect(html).not.toContain('role="toolbar"');
        expect(html).not.toContain(' title=');
        expect(html).not.toContain('disabled=""');
    });

    it('renders sweep progress and graceful stop in the run strip with pending-stop announcement', () => {
        const runningSweep = {
            running: true,
            stopRequested: false,
            parameterLabel: 'Thickness',
            parameterName: 'thickness',
            unit: 'cm',
            currentRun: 1,
            totalRuns: 3,
            currentValue: '25'
        };
        const running = renderBanner({
            selectedKernel: { label: 'study-py', implementsInterrupt: true },
            sessionState: fakeSessionState(),
            sweep: runningSweep
        });
        expect(running).toContain('Sweep 1 of 3 · Thickness 25 cm');
        expect(running).toContain('aria-label="Stop after current run"');
        expect(running).toContain('data-nuke-runtime-action="stop-sweep"');
        expect(running).toContain('aria-label="Interrupt"');
        expect(running).toContain('aria-label="Jump to Running"');
        expect(running).not.toContain(' title=');

        const stopping = renderBanner(
            {
                selectedKernel: { label: 'study-py', implementsInterrupt: true },
                sessionState: fakeSessionState(),
                sweep: { ...runningSweep, stopRequested: true }
            },
            { announcement: { id: 2, text: 'Stopping after the current run…' } }
        );
        expect(stopping).toContain('Stopping after the current run…');
        expect(stopping).toContain('role="status"');
        expect(stopping).toContain('aria-label="Interrupt"');
        expect(stopping).not.toContain('aria-label="Stop after current run"');
    });

    it('renders failed-cell summary, traceback actions and escapes plain-text traceback', () => {
        const cells = [
            cell(1, 'a = 1'),
            cell(2, 'b = 2'),
            cell(3, 'c = 3'),
            cell(4, '1 / 0', {
                internalMetadata: { lastRunSuccess: false },
                outputs: [
                    {
                        outputs: [
                            {
                                mime: 'application/vnd.code.notebook.error',
                                data: {
                                    toString: () =>
                                        JSON.stringify({
                                            ename: 'ZeroDivisionError',
                                            evalue: 'division by zero',
                                            traceback: [
                                                'Traceback (most recent call last):',
                                                '<script>alert("x")</script>',
                                                'ZeroDivisionError: division by zero'
                                            ]
                                        })
                                }
                            }
                        ]
                    }
                ]
            })
        ];
        const html = renderBanner({ cells }, { expanded: true });
        expect(html).toContain('Cell 4 failed');
        expect(html).toContain('ZeroDivisionError: division by zero');
        expect(html).toContain('aria-label="Jump to Failure"');
        expect(html).toContain('aria-label="Hide Traceback"');
        expect(html).toContain('aria-expanded="true"');
        expect(html).toContain('aria-label="Copy Traceback"');
        expect(html).toContain('<pre');
        expect(html).toContain('aria-label="Traceback for Cell 4"');
        expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
        expect(html).not.toContain('<script>alert');
        expect(html).not.toContain(' title=');

        const collapsed = renderBanner({ cells }, { expanded: false });
        expect(collapsed).toContain('aria-label="Show Traceback"');
        expect(collapsed).toContain('aria-expanded="false"');
        expect(collapsed).not.toContain('<pre');
    });

    it('renders stale output with the exact copy and a Run Cell action', () => {
        const cells = [cell(1, 'a = 2', { outputs: [{ outputs: [{ mime: 'text/plain', data: '1' }] }] })];
        const html = renderBanner({
            cells,
            staleCellHandles: [1],
            selectedKernel: { label: 'study-py' }
        });
        expect(html).toContain('Code changed since this output was produced.');
        expect(html).toContain('aria-label="Run Cell"');
        expect(html).toContain('data-nuke-runtime-action="run-stale-cell"');
        expect(html).toContain('nuke-notebook-workbench-runtime-action-primary');
    });

    it('renders warning banners for helper and backend readiness failures with Retry only', () => {
        for (const [providerState, stateClass, title] of [
            ['unavailable', 'provider-unavailable', 'Notebook runtime is unavailable'],
            ['error', 'provider-error', 'Could not check notebook support']
        ] as const) {
            const html = renderBanner({ providerState, canRefreshProvider: true });
            expect(html).toContain(title);
            expect(html).toContain('nuke-notebook-workbench-runtime-warning');
            expect(html).toContain(`nuke-notebook-workbench-runtime-state-${stateClass}`);
            expect(html).toContain('nuke-notebook-workbench-runtime-detail');
            expect(html).toContain('aria-label="Retry"');
            expect(html).not.toContain('aria-label="Select Kernel"');
            expect(html).not.toContain('aria-label="Restart Notebook Kernel"');
            expect(html).not.toContain('aria-label="Interrupt"');
        }
    });

    it('renders read-only and untrusted explanations without execution actions', () => {
        const readOnly = renderBanner({ readOnly: true });
        expect(readOnly).toContain('This notebook is read-only.');
        expect(readOnly).not.toContain('<button');

        const untrusted = renderBanner({ workspaceTrust: 'untrusted' });
        expect(untrusted).toContain('Workspace is untrusted.');
        expect(untrusted).toContain('aria-label="Manage Workspace Trust"');
        expect(untrusted).not.toContain('aria-label="Select Kernel"');
        expect(untrusted).not.toContain('aria-label="Interrupt"');
    });

    it('renders session recovery actions and preserves a bounded traceback-free error', () => {
        const html = renderBanner({
            selectedKernel: { label: 'study-py' },
            sessionState: fakeSessionState({
                status: 'failed',
                session: undefined,
                activeCellHandles: [],
                queuedCellHandles: [],
                error: { code: 'kernelExited', message: 'The Python kernel exited unexpectedly.' }
            })
        });
        expect(html).toContain('Notebook kernel exited');
        expect(html).toContain('Last output is preserved');
        expect(html).toContain('aria-label="Select Kernel"');
        expect(html).toContain('aria-label="Choose Environment"');
        expect(html).toContain('aria-label="Restart Notebook Kernel"');
        expect(html).not.toContain('aria-label="Shutdown Notebook Session"');
        expect(html).not.toContain(' title=');
    });
});

describe('WorkbenchNotebookRuntimeStatus integration surface', () => {
    it('renders from live services and identity-checks the session state', () => {
        const html = renderToStaticMarkup(React.createElement(WorkbenchNotebookRuntimeStatus, fakeProps()));
        expect(html).toContain('Running Cell 2');
        expect(html).toContain('aria-label="Jump to Running"');
        expect(html).toContain('aria-label="Interrupt"');

        const mismatchedUri = renderToStaticMarkup(
            React.createElement(
                WorkbenchNotebookRuntimeStatus,
                fakeProps({
                    session: fakeSessionState({ notebookUri: 'file:///workspace/replaced.ipynb' })
                })
            )
        );
        expect(mismatchedUri).not.toContain('Running Cell 2');
        expect(mismatchedUri).not.toContain('Notebook runtime status');

        const props = fakeProps();
        (props.notebookService as unknown as { getNotebookEditorModel: () => unknown }).getNotebookEditorModel = () => ({ other: true });
        const replaced = renderToStaticMarkup(React.createElement(WorkbenchNotebookRuntimeStatus, props));
        expect(replaced).not.toContain('Running Cell 2');
        expect(replaced).not.toContain('Notebook runtime status');
    });

    it('reads sweep progress and pending-stop state from the editor sweep controller', () => {
        const sweepController = {
            state: {
                parameterKey: 'param-cell:thickness',
                valuesText: '25, 30, 35',
                pinOutputs: true,
                running: true,
                stopRequested: false,
                results: [],
                parameterLabel: 'Thickness',
                parameterName: 'thickness',
                unit: 'cm',
                currentRun: 1,
                totalRuns: 3,
                currentValue: '25'
            },
            subscribe: () => ({ dispose: () => undefined }),
            stopAfterCurrentRun: vi.fn()
        };
        const running = renderToStaticMarkup(
            React.createElement(WorkbenchNotebookRuntimeStatus, {
                ...fakeProps(),
                parameterSweep: sweepController as unknown as WorkbenchNotebookRuntimeStatusProps['parameterSweep']
            })
        );
        expect(running).toContain('Sweep 1 of 3 · Thickness 25 cm');
        expect(running).toContain('aria-label="Stop after current run"');
        expect(running).toContain('aria-label="Interrupt"');

        const stopping = renderToStaticMarkup(
            React.createElement(WorkbenchNotebookRuntimeStatus, {
                ...fakeProps(),
                parameterSweep: {
                    ...sweepController,
                    state: { ...sweepController.state, stopRequested: true }
                } as unknown as WorkbenchNotebookRuntimeStatusProps['parameterSweep']
            })
        );
        expect(stopping).toContain('Stopping after the current run…');
        expect(stopping).not.toContain('aria-label="Stop after current run"');
    });

    it('renders failed-cell summaries and navigation with traceback actions', () => {
        const failedCells = [
            cell(1, 'a = 1'),
            cell(2, '1 / 0', {
                internalMetadata: { lastRunSuccess: false },
                outputs: [
                    {
                        outputs: [
                            {
                                mime: 'application/vnd.code.notebook.error',
                                data: {
                                    toString: () =>
                                        JSON.stringify({
                                            ename: 'ZeroDivisionError',
                                            evalue: 'division by zero',
                                            traceback: ['Traceback (most recent call last):', 'ZeroDivisionError: division by zero']
                                        })
                                }
                            }
                        ]
                    }
                ]
            })
        ];
        const failedCell = renderToStaticMarkup(
            React.createElement(
                WorkbenchNotebookRuntimeStatus,
                fakeProps({
                    variant: 'native',
                    session: undefined,
                    model: { uri: { toString: () => URI }, cells: failedCells, readOnly: false }
                })
            )
        );
        expect(failedCell).toContain('aria-label="Notebook runtime status"');
        expect(failedCell).toContain('Cell 2 failed');
        expect(failedCell).toContain('ZeroDivisionError: division by zero');
        expect(failedCell).toContain('aria-label="Jump to Failure"');
        expect(failedCell).toContain('aria-label="Show Traceback"');
        expect(failedCell).toContain('aria-label="Copy Traceback"');
        expect(failedCell).not.toContain('aria-label="Interrupt"');
        expect(failedCell).not.toContain('aria-label="Restart Notebook Kernel"');
        expect(failedCell).not.toContain('aria-label="Shutdown Notebook Session"');
        expect(failedCell).not.toContain('aria-label="Select Kernel"');
        expect(failedCell).not.toContain('aria-label="Retry"');
    });

    it('maps helper-missing and readiness-error states', () => {
        const helperMissing = renderToStaticMarkup(
            React.createElement(WorkbenchNotebookRuntimeStatus, fakeProps({ variant: 'helper-missing' }))
        );
        expect(helperMissing).toContain('Notebook runtime is unavailable');
        expect(helperMissing).toContain('nuke-notebook-workbench-runtime-warning');
        expect(helperMissing).toContain('aria-label="Retry"');
        expect(helperMissing).not.toContain('aria-label="Select Kernel"');

        const readinessError = renderToStaticMarkup(
            React.createElement(WorkbenchNotebookRuntimeStatus, fakeProps({ variant: 'readiness-error' }))
        );
        expect(readinessError).toContain('Could not check notebook support');
        expect(readinessError).toContain('nuke-notebook-workbench-runtime-warning');
        expect(readinessError).toContain('aria-label="Retry"');
    });
});

describe('traceback helpers', () => {
    it('extracts failure without executing or parsing code and copies safely without clipboard access', async () => {
        const failure = extractCellFailure(
            cell(1, 'raise RuntimeError("nope")', {
                internalMetadata: { lastRunSuccess: false },
                outputs: [
                    {
                        outputs: [
                            {
                                mime: 'application/vnd.code.notebook.error',
                                data: {
                                    toString: () =>
                                        JSON.stringify({ ename: 'RuntimeError', evalue: 'nope', traceback: ['RuntimeError: nope'] })
                                }
                            }
                        ]
                    }
                ]
            }),
            1
        );
        expect(failure?.exceptionName).toBe('RuntimeError');
        await expect(copyPlainTextToClipboard('')).resolves.toBe(false);
        await expect(copyPlainTextToClipboard('RuntimeError: nope')).resolves.toBe(false);
    });
});
