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
 * Compact inline runtime/status banner for the Nuke Notebook Workbench.
 *
 * Rendered as a sibling below the workbench toolbar by the toolbar renderer.
 * The banner is hidden when idle with no actionable warning; controls are real
 * buttons with shared tooltips and existing commands, focus is never stolen on
 * state changes and announcements go through one polite live region.
 *
 * @module nuke-notebook/browser/workbench
 */

import * as React from '@theia/core/shared/react';
import type { CommandRegistry } from '@theia/core/lib/common';
import type { MessageService } from '@theia/core/lib/common/message-service';
import type { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import type { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import type { NotebookKernelService } from '@theia/notebook/lib/browser/service/notebook-kernel-service';
import type { NotebookExecutionStateService } from '@theia/notebook/lib/browser/service/notebook-execution-state-service';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NotebookSessionService } from '../notebook-session-service';
import type { NotebookKernelController } from '../kernel/kernel-controller';
import type { NotebookParameterSweepController } from './inspector/notebook-workbench-parameter-sweep';
import {
    RUNTIME_EXECUTION_STATE_EXECUTING,
    NotebookRuntimeTracker,
    RuntimeAnnouncementTracker,
    attachRuntimeEvents,
    buildRuntimePresentation,
    isRuntimeSessionApplicable,
    readWorkspaceTrustFromContext,
    resolveRuntimeActionArgs,
    resolveRuntimeProviderState,
    sanitizeRuntimeErrorText
} from './notebook-workbench-runtime-model';
import type {
    RuntimeActionDescriptor,
    RuntimeCellLike,
    RuntimeContextServiceLike,
    RuntimeEventAttachment,
    RuntimeEventLike,
    RuntimeExecutionServiceLike,
    RuntimeKernelLike,
    RuntimeKernelServiceLike,
    RuntimeNotebookModelLike,
    RuntimePresentation,
    RuntimeSessionServiceLike,
    RuntimeSessionStateLike
} from './notebook-workbench-runtime-model';

export interface WorkbenchNotebookRuntimeStatusProps {
    readonly notebookModel: NotebookModel;
    readonly commandRegistry: CommandRegistry;
    readonly notebookKernelService: NotebookKernelService;
    readonly contextKeyService: ContextKeyService;
    readonly sessionService?: NotebookSessionService;
    readonly kernelController?: NotebookKernelController;
    readonly executionStateService?: NotebookExecutionStateService;
    readonly notebookService?: NotebookService;
    readonly messageService?: MessageService;
    readonly parameterSweep?: NotebookParameterSweepController;
}

export interface RuntimeStatusAnnouncement {
    readonly id: number;
    readonly text: string;
}

export interface RuntimeStatusBannerProps {
    readonly presentation: RuntimePresentation;
    readonly expandedTraceback: boolean;
    readonly announcement?: RuntimeStatusAnnouncement;
    readonly onAction: (action: RuntimeActionDescriptor) => void;
}

/** Pure presentational banner; exported for markup/accessibility tests. */
export const RuntimeStatusBanner: React.FC<RuntimeStatusBannerProps> = ({ presentation, expandedTraceback, announcement, onAction }) => (
    <>
        <div className="nuke-notebook-workbench nuke-notebook-workbench-sr-only" role="status" aria-live="polite" aria-atomic="true">
            {announcement ? <span key={announcement.id}>{announcement.text}</span> : null}
        </div>
        {presentation.visible && (
            <div
                className={`nuke-notebook-workbench nuke-notebook-workbench-runtime nuke-notebook-workbench-runtime-${presentation.tone} nuke-notebook-workbench-runtime-state-${presentation.state}`}
                role="region"
                aria-label="Notebook runtime status"
            >
                <span className={`nuke-notebook-workbench-runtime-icon codicon ${presentation.icon}`} aria-hidden="true" />
                <div className="nuke-notebook-workbench-runtime-message">
                    <span className="nuke-notebook-workbench-runtime-title">{presentation.title}</span>
                    {presentation.detail && <span className="nuke-notebook-workbench-runtime-detail">{presentation.detail}</span>}
                </div>
                {presentation.actions.length > 0 && (
                    <div className="nuke-notebook-workbench-runtime-actions">
                        {presentation.actions.map((actionDescriptor) => {
                            const primary = actionDescriptor.variant === 'primary';
                            const toggle = actionDescriptor.localAction === 'toggle-traceback';
                            return (
                                <Tooltip key={actionDescriptor.id} content={actionDescriptor.tooltip} position="bottom">
                                    <button
                                        type="button"
                                        className={`nuke-notebook-workbench-runtime-action${
                                            primary ? ' nuke-notebook-workbench-runtime-action-primary' : ''
                                        }`}
                                        aria-label={actionDescriptor.label}
                                        aria-expanded={toggle ? (expandedTraceback ? 'true' : 'false') : undefined}
                                        data-nuke-runtime-action={actionDescriptor.id}
                                        onClick={() => onAction(actionDescriptor)}
                                    >
                                        <span className="nuke-notebook-workbench-runtime-action-label">{actionDescriptor.label}</span>
                                    </button>
                                </Tooltip>
                            );
                        })}
                    </div>
                )}
                {presentation.failure?.traceback && expandedTraceback && (
                    <pre
                        className="nuke-notebook-workbench-runtime-traceback"
                        aria-label={`Traceback for Cell ${presentation.failure.cellNumber}`}
                    >
                        {presentation.failure.traceback}
                    </pre>
                )}
            </div>
        )}
    </>
);

interface RuntimeStatusErrorBoundaryState {
    readonly failed: boolean;
}

/** Hide the optional banner if rendering fails; the toolbar and editor stay intact. */
class RuntimeStatusErrorBoundary extends React.Component<{ readonly children?: React.ReactNode }, RuntimeStatusErrorBoundaryState> {
    constructor(props: { readonly children?: React.ReactNode }) {
        super(props);
        this.state = { failed: false };
    }

    static getDerivedStateFromError(): RuntimeStatusErrorBoundaryState {
        return { failed: true };
    }

    render(): React.ReactNode {
        return this.state.failed ? null : this.props.children;
    }
}

interface ControllerSurface {
    refreshKernels?(): Promise<void>;
    getReadinessState?(): string;
    onDidChangeReadiness?: unknown;
}

function safeSelectedKernel(kernelService: NotebookKernelService | undefined, model: NotebookModel): RuntimeKernelLike | undefined {
    if (!kernelService || typeof kernelService.getSelectedNotebookKernel !== 'function') {
        return undefined;
    }
    try {
        const kernel = kernelService.getSelectedNotebookKernel(model);
        return kernel ? (kernel as unknown as RuntimeKernelLike) : undefined;
    } catch {
        return undefined;
    }
}

function safeSuggestedKernel(kernelService: NotebookKernelService | undefined, model: NotebookModel): RuntimeKernelLike | undefined {
    if (!kernelService || typeof kernelService.getSelectedOrSuggestedKernel !== 'function') {
        return undefined;
    }
    try {
        const kernel = kernelService.getSelectedOrSuggestedKernel(model);
        return kernel ? (kernel as unknown as RuntimeKernelLike) : undefined;
    } catch {
        return undefined;
    }
}

function readApplicableSessionState(
    model: NotebookModel,
    sessionService: NotebookSessionService | undefined,
    notebookService: NotebookService | undefined,
    modelDisposed: boolean
): RuntimeSessionStateLike | undefined {
    if (modelDisposed || !sessionService || typeof sessionService.getSessionState !== 'function') {
        return undefined;
    }
    try {
        const uri = model.uri;
        const candidate = sessionService.getSessionState(uri) as RuntimeSessionStateLike | undefined;
        if (!isRuntimeSessionApplicable(candidate, uri.toString())) {
            return undefined;
        }
        if (notebookService && typeof notebookService.getNotebookEditorModel === 'function') {
            try {
                if (notebookService.getNotebookEditorModel(uri) !== model) {
                    return undefined;
                }
            } catch {
                return undefined;
            }
        }
        return candidate;
    } catch {
        return undefined;
    }
}

function readExecutionHandles(
    model: NotebookModel,
    executionStateService: NotebookExecutionStateService | undefined
): { readonly executing: number[]; readonly pending: number[] } {
    const executing: number[] = [];
    const pending: number[] = [];
    if (!executionStateService || typeof executionStateService.getCellExecution !== 'function') {
        return { executing, pending };
    }
    const cells = Array.isArray(model.cells) ? model.cells : [];
    for (const cell of cells) {
        const cellUri = (cell as { uri?: unknown }).uri;
        if (!cellUri) {
            continue;
        }
        try {
            const execution = executionStateService.getCellExecution(
                cellUri as Parameters<NotebookExecutionStateService['getCellExecution']>[0]
            );
            if (!execution) {
                continue;
            }
            if (execution.state === RUNTIME_EXECUTION_STATE_EXECUTING) {
                executing.push(cell.handle);
            } else {
                pending.push(cell.handle);
            }
        } catch {
            // Ignore cells that are not valid execution targets.
        }
    }
    return { executing, pending };
}

export async function copyPlainTextToClipboard(text: string): Promise<boolean> {
    if (!text) {
        return false;
    }
    try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // Fall through to the DOM copy path.
    }
    try {
        if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.setAttribute('readonly', 'true');
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
            document.body.removeChild(textarea);
            return copied === true;
        }
    } catch {
        return false;
    }
    return false;
}

function boundedRuntimeCommandError(label: string, error: unknown): string {
    const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    const sanitized = sanitizeRuntimeErrorText(detail, 180);
    const prefix = `${label} failed`;
    return sanitized ? `${prefix}: ${sanitized}` : `${prefix}.`;
}

const RuntimeStatusContent: React.FC<WorkbenchNotebookRuntimeStatusProps> = (props) => {
    const { notebookModel } = props;
    const trackerRef = React.useRef<NotebookRuntimeTracker | undefined>(undefined);
    if (!trackerRef.current) {
        trackerRef.current = new NotebookRuntimeTracker();
    }
    const announcementPolicyRef = React.useRef<RuntimeAnnouncementTracker | undefined>(undefined);
    const announcementSeqRef = React.useRef(0);
    const disposedRef = React.useRef(false);
    const modelDisposedRef = React.useRef(false);
    const scheduleRef = React.useRef<() => void>(() => undefined);
    const attachmentRef = React.useRef<RuntimeEventAttachment | undefined>(undefined);

    const [, setRevision] = React.useState(0);
    const [tracebackExpanded, setTracebackExpanded] = React.useState(false);
    const [announcement, setAnnouncement] = React.useState<RuntimeStatusAnnouncement | undefined>(undefined);

    const tracker = trackerRef.current!;
    const runtimeModel = notebookModel as unknown as RuntimeNotebookModelLike;

    React.useEffect(() => {
        disposedRef.current = false;
        modelDisposedRef.current = false;
        let activeTracker = trackerRef.current;
        if (!activeTracker || activeTracker.isDisposed()) {
            activeTracker = new NotebookRuntimeTracker();
            trackerRef.current = activeTracker;
        }
        announcementPolicyRef.current = new RuntimeAnnouncementTracker();
        activeTracker.setModel(runtimeModel);

        let frame: number | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let pending = false;
        const schedule = (): void => {
            if (disposedRef.current || pending) {
                return;
            }
            pending = true;
            const run = (): void => {
                frame = undefined;
                timer = undefined;
                pending = false;
                if (!disposedRef.current) {
                    attachmentRef.current?.syncNow();
                    setRevision((value) => value + 1);
                }
            };
            if (typeof requestAnimationFrame === 'function') {
                frame = requestAnimationFrame(run);
            } else {
                timer = setTimeout(run, 0);
            }
        };
        scheduleRef.current = schedule;

        const readSession = (): RuntimeSessionStateLike | undefined =>
            readApplicableSessionState(notebookModel, props.sessionService, props.notebookService, modelDisposedRef.current);

        const controller = props.kernelController as unknown as ControllerSurface | undefined;
        const attachment: RuntimeEventAttachment = attachRuntimeEvents({
            model: runtimeModel,
            tracker: activeTracker,
            schedule,
            readSessionState: readSession,
            ...(props.sessionService ? { sessionService: props.sessionService as unknown as RuntimeSessionServiceLike } : {}),
            ...(props.executionStateService
                ? { executionStateService: props.executionStateService as unknown as RuntimeExecutionServiceLike }
                : {}),
            ...(props.notebookKernelService ? { kernelService: props.notebookKernelService as unknown as RuntimeKernelServiceLike } : {}),
            ...(props.contextKeyService ? { contextKeyService: props.contextKeyService as unknown as RuntimeContextServiceLike } : {}),
            ...(controller && controller.onDidChangeReadiness
                ? { kernelController: { onDidChangeReadiness: controller.onDidChangeReadiness as RuntimeEventLike } }
                : {}),
            onModelDisposed: () => {
                modelDisposedRef.current = true;
                schedule();
            }
        });
        attachmentRef.current = attachment;

        return () => {
            disposedRef.current = true;
            scheduleRef.current = () => undefined;
            attachmentRef.current = undefined;
            if (frame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(frame);
            }
            if (timer !== undefined) {
                clearTimeout(timer);
            }
            attachment.dispose();
            activeTracker.dispose();
            announcementPolicyRef.current?.reset();
        };
    }, [
        notebookModel,
        runtimeModel,
        props.sessionService,
        props.executionStateService,
        props.notebookKernelService,
        props.contextKeyService,
        props.kernelController,
        props.notebookService
    ]);

    React.useEffect(() => {
        const controller = props.parameterSweep;
        if (!controller) {
            return undefined;
        }
        const subscription = controller.subscribe(() => {
            if (!disposedRef.current) {
                setRevision((value) => value + 1);
            }
        });
        return () => subscription.dispose();
    }, [props.parameterSweep]);

    const selectedKernel = safeSelectedKernel(props.notebookKernelService, notebookModel);
    const suggestedKernel = selectedKernel ? undefined : safeSuggestedKernel(props.notebookKernelService, notebookModel);
    const controller = props.kernelController as unknown as ControllerSurface | undefined;
    let readinessState: string | undefined;
    if (controller && typeof controller.getReadinessState === 'function') {
        try {
            const value = controller.getReadinessState();
            readinessState = typeof value === 'string' ? value : undefined;
        } catch {
            readinessState = undefined;
        }
    }
    const providerState = resolveRuntimeProviderState({
        hasController: !!controller,
        ...(readinessState !== undefined ? { readinessState } : {})
    });
    const canRefreshProvider = !!(controller && typeof controller.refreshKernels === 'function');
    const sessionState = readApplicableSessionState(notebookModel, props.sessionService, props.notebookService, modelDisposedRef.current);
    const executionHandles = readExecutionHandles(notebookModel, props.executionStateService);
    const queueSnapshot = tracker.getQueueSnapshot();
    const staleCellHandles = tracker.getStaleHandles(runtimeModel);
    const skipped = tracker.getSkippedAfterFailure();
    const isCommandAvailable = (commandId: string): boolean => {
        try {
            return (
                !!props.commandRegistry &&
                typeof props.commandRegistry.getCommand === 'function' &&
                !!props.commandRegistry.getCommand(commandId)
            );
        } catch {
            return false;
        }
    };
    const presentation = buildRuntimePresentation({
        uri: notebookModel.uri.toString(),
        cells: (Array.isArray(notebookModel.cells) ? notebookModel.cells : []) as unknown as RuntimeCellLike[],
        readOnly: !!notebookModel.readOnly,
        workspaceTrust: readWorkspaceTrustFromContext(props.contextKeyService),
        providerState,
        ...(selectedKernel ? { selectedKernel } : {}),
        ...(suggestedKernel ? { suggestedKernel } : {}),
        ...(sessionState ? { sessionState } : {}),
        executingCellHandles: executionHandles.executing,
        pendingCellHandles: executionHandles.pending,
        ...(queueSnapshot ? { queueSnapshot } : {}),
        staleCellHandles,
        ...(skipped ? { skippedCellCount: skipped.count } : {}),
        canRefreshProvider,
        tracebackExpanded,
        ...(props.parameterSweep ? { sweep: props.parameterSweep.state } : {}),
        isCommandAvailable
    });

    const failureHandle = presentation.failure?.cellHandle;
    React.useEffect(() => {
        setTracebackExpanded(false);
    }, [failureHandle]);

    React.useEffect(() => {
        const policy = announcementPolicyRef.current;
        if (!policy) {
            return;
        }
        const text = policy.next(presentation);
        if (text) {
            announcementSeqRef.current += 1;
            setAnnouncement({ id: announcementSeqRef.current, text });
        }
    });

    const reportWarning = (message: string): void => {
        const service = props.messageService;
        if (service && typeof service.warn === 'function') {
            try {
                const result = service.warn(message);
                if (result && typeof (result as Promise<unknown>).catch === 'function') {
                    void (result as Promise<unknown>).catch(() => console.warn('[NukeNotebook]', message));
                }
            } catch {
                console.warn('[NukeNotebook]', message);
            }
        } else {
            console.warn('[NukeNotebook]', message);
        }
    };

    const refreshProvider = async (): Promise<void> => {
        if (!controller || typeof controller.refreshKernels !== 'function') {
            return;
        }
        try {
            await controller.refreshKernels();
        } catch (error) {
            reportWarning(boundedRuntimeCommandError('Refresh', error));
        }
        if (!disposedRef.current) {
            scheduleRef.current();
        }
    };

    const copyTraceback = async (text: string): Promise<void> => {
        const copied = await copyPlainTextToClipboard(text);
        if (!copied) {
            reportWarning('Could not copy the traceback to the clipboard.');
        }
    };

    const handleAction = (actionDescriptor: RuntimeActionDescriptor): void => {
        if (disposedRef.current || modelDisposedRef.current) {
            return;
        }
        if (actionDescriptor.localAction === 'toggle-traceback') {
            setTracebackExpanded((value) => !value);
            return;
        }
        if (actionDescriptor.localAction === 'copy-traceback') {
            const traceback = presentation.failure?.traceback;
            if (traceback) {
                void copyTraceback(traceback);
            }
            return;
        }
        if (actionDescriptor.localAction === 'refresh-provider') {
            void refreshProvider();
            return;
        }
        if (actionDescriptor.localAction === 'stop-sweep') {
            props.parameterSweep?.stopAfterCurrentRun();
            return;
        }
        if (!actionDescriptor.commandId) {
            return;
        }
        const commandId = actionDescriptor.commandId;
        try {
            if (!isCommandAvailable(commandId)) {
                return;
            }
            const model = notebookModel as unknown as {
                getCellByHandle?(handle: number): unknown;
                cells?: readonly { readonly handle: number }[];
            };
            const args = resolveRuntimeActionArgs(actionDescriptor, {
                model: notebookModel,
                getCellByHandle: (handle: number) =>
                    typeof model.getCellByHandle === 'function'
                        ? model.getCellByHandle(handle)
                        : (model.cells ?? []).find((cell) => cell.handle === handle)
            });
            const result = props.commandRegistry.executeCommand(commandId, ...args);
            if (result && typeof (result as Promise<unknown>).catch === 'function') {
                void (result as Promise<unknown>).catch((error) => {
                    reportWarning(boundedRuntimeCommandError(actionDescriptor.label, error));
                });
            }
        } catch (error) {
            reportWarning(boundedRuntimeCommandError(actionDescriptor.label, error));
        }
    };

    return (
        <RuntimeStatusBanner
            presentation={presentation}
            expandedTraceback={tracebackExpanded}
            {...(announcement ? { announcement } : {})}
            onAction={handleAction}
        />
    );
};

/** Workbench runtime status banner component; render failures hide the banner only. */
export const WorkbenchNotebookRuntimeStatus: React.FC<WorkbenchNotebookRuntimeStatusProps> = (props) => (
    <RuntimeStatusErrorBoundary>
        <RuntimeStatusContent {...props} />
    </RuntimeStatusErrorBoundary>
);
