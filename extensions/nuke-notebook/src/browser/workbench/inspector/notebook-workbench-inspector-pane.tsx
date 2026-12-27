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
 * Embedded Workbench inspector pane.
 *
 * Shows real kernel/session state, contextual run/failure navigation, declared
 * numeric parameter controls when reviewed metadata resolves safely, the
 * selected (or explicitly last viewed) result with an explicit endpoint
 * summary from canonical chart data, an explicit in-memory Variables snapshot
 * of an already-idle kernel, and an in-memory pin list with inspect, unpin and
 * baseline/latest comparison routing. It never shows fake kernel activity,
 * invents controls for plain notebooks or starts a kernel to populate a tab.
 *
 * @module nuke-notebook/browser/workbench/inspector
 */

import * as React from '@theia/core/shared/react';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import type { VariableSnapshotView } from '../../notebook-session-service';
import type { WorkbenchInspectorTab } from '../layout/notebook-workbench-layout-model';
import type { NavigationCellLike } from '../../ux/notebook-outline-navigation';
import { NotebookWorkbenchParameterControls } from './notebook-workbench-parameter-controls';
import {
    VARIABLE_INSPECTION_NOTE,
    filterVariableRows,
    formatVariablePreview,
    formatVariableSnapshotAnnouncement,
    formatVariableSnapshotMeta,
    formatVariableType,
    resolveVariableInspectionAvailability,
    variableCountLabel
} from './notebook-workbench-variables-model';
import { WorkbenchVariableDetail } from './notebook-workbench-variable-detail';
import { NotebookTableView } from '../../results/notebook-table-view';
import { canInspectVariableAsTable, inspectedVariableDetailToTable } from '../../results/notebook-dataframe-inspector';
import type { InspectedVariableDetail } from '../../../common/nuke-notebook-protocol';
import type { PinResult } from '../../results/notebook-results-pins';
import type { PinnedResult } from '../../results/notebook-results-pins';
import { describeOutputForNotice } from '../../results/notebook-results-widget-model';
import type { NotebookOutputRecord, ResultItemRef, ResultOutputProjection } from '../../results/notebook-results-service';
import {
    buildCompareChoices,
    buildInspectorPinView,
    buildKernelLifecycleActions,
    buildKernelPresentation,
    buildRunPresentation,
    describeOutputOption,
    describeOutputOrigin,
    describeProjectionKindShort,
    resolveInspectedResult,
    resolveSelectKernelAction,
    summarizeProjection,
    validateCompareSelection
} from './notebook-workbench-inspector-model';
import type {
    CompareChoice,
    InspectorPinView,
    InspectorSessionStateLike,
    ProjectionSummary,
    RunPresentation,
    SelectedOutputRefLike
} from './notebook-workbench-inspector-model';
import './notebook-workbench-inspector.css';

export interface NotebookWorkbenchInspectorPaneProps {
    readonly context: NotebookWorkbenchContext;
    readonly onClose: () => void;
    readonly layoutMode: 'hidden' | 'inline' | 'sheet';
}

function safeDocumentKey(context: NotebookWorkbenchContext, model: unknown): string | undefined {
    if (!model) {
        return undefined;
    }
    try {
        const readDocumentKey = (context as unknown as { getDocumentKey?: () => string | undefined }).getDocumentKey;
        const value = typeof readDocumentKey === 'function' ? readDocumentKey.call(context) : undefined;
        if (typeof value === 'string' && value.length > 0) {
            return value;
        }
    } catch {
        // fall through
    }
    return undefined;
}

function safeListPins(context: NotebookWorkbenchContext): readonly PinnedResult[] {
    try {
        const pins = context.resultsService?.listPins?.();
        return Array.isArray(pins) ? pins : [];
    } catch {
        return [];
    }
}

function safeOutputs(context: NotebookWorkbenchContext, model: unknown): readonly NotebookOutputRecord[] {
    if (!model) {
        return [];
    }
    try {
        const outputs = context.getOutputs();
        return Array.isArray(outputs) ? outputs : [];
    } catch {
        return [];
    }
}

function safeSelectedKernelLabel(context: NotebookWorkbenchContext, model: unknown): string | undefined {
    if (!model || !context.kernelService || typeof context.kernelService.getSelectedNotebookKernel !== 'function') {
        return undefined;
    }
    try {
        const kernel = context.kernelService.getSelectedNotebookKernel(model as never) as { label?: unknown } | undefined;
        return typeof kernel?.label === 'string' && kernel.label.trim().length > 0 ? kernel.label : undefined;
    } catch {
        return undefined;
    }
}

function safeModelDisposed(model: unknown): boolean {
    if (!model) {
        return true;
    }
    const candidate = model as { isDisposed?: unknown };
    return candidate.isDisposed === true;
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

const NotebookWorkbenchInspectorPaneView: React.FC<NotebookWorkbenchInspectorPaneProps> = ({ context, onClose, layoutMode }) => {
    const [version, force] = React.useReducer((value: number) => value + 1, 0);
    const model = context.model;
    const tab = context.layout.getState().activeInspectorTab;
    const baseId = React.useId().replace(/[^A-Za-z0-9_-]/g, '');
    const sessionTabId = `${baseId}-tab-session`;
    const pinsTabId = `${baseId}-tab-pins`;
    const variablesTabId = `${baseId}-tab-variables`;
    const sessionPanelId = `${baseId}-panel-session`;
    const pinsPanelId = `${baseId}-panel-pins`;
    const variablesPanelId = `${baseId}-panel-variables`;
    const lifecycleMenuId = `${baseId}-kernel-menu`;

    const [menuOpen, setMenuOpen] = React.useState(false);
    const [expandedPinId, setExpandedPinId] = React.useState<string | undefined>(undefined);
    const [baselineKey, setBaselineKey] = React.useState('');
    const [latestKey, setLatestKey] = React.useState('');
    const [feedback, setFeedback] = React.useState<string | undefined>(undefined);
    const [variableFeedback, setVariableFeedback] = React.useState<string | undefined>(undefined);
    const [variableRequestPending, setVariableRequestPending] = React.useState(false);
    const [variableQuery, setVariableQuery] = React.useState('');
    const [variableDetail, setVariableDetail] = React.useState<InspectedVariableDetail | undefined>(undefined);
    const [variableDetailName, setVariableDetailName] = React.useState<string | undefined>(undefined);
    const [variableDetailPending, setVariableDetailPending] = React.useState(false);
    const [variableDetailFeedback, setVariableDetailFeedback] = React.useState<string | undefined>(undefined);
    const [variableTableOpen, setVariableTableOpen] = React.useState(false);
    const [now, setNow] = React.useState(() => Date.now());

    const tabListRef = React.useRef<HTMLDivElement>(null);
    const menuRef = React.useRef<HTMLDivElement>(null);
    const menuTriggerRef = React.useRef<HTMLButtonElement>(null);
    const mountedRef = React.useRef(true);
    const lastViewedRef = React.useRef<SelectedOutputRefLike | undefined>(undefined);
    const lastDocumentKeyRef = React.useRef<string | undefined>(undefined);
    const pinCacheRef = React.useRef(new Map<string, { pin: PinnedResult; trusted: boolean; projection: ResultOutputProjection }>());
    const projectionSummaryCacheRef = React.useRef(new WeakMap<ResultOutputProjection, ProjectionSummary>());

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    // Subscribe to model, selection, outputs, session, execution, kernel, results and trust changes.
    React.useEffect(() => {
        let disposed = false;
        let frame: number | undefined;
        let deferredFrame: number | undefined;
        let deferredTimer: ReturnType<typeof setTimeout> | undefined;
        const scheduleImmediate = (): void => {
            if (disposed || frame !== undefined) {
                return;
            }
            if (typeof requestAnimationFrame === 'function') {
                frame = requestAnimationFrame(() => {
                    frame = undefined;
                    if (!disposed) {
                        force();
                    }
                });
            } else {
                force();
            }
        };
        const runDeferred = (): void => {
            deferredFrame = undefined;
            deferredTimer = undefined;
            if (!disposed) {
                force();
            }
        };
        const scheduleDeferred = (): void => {
            if (disposed || deferredFrame !== undefined || deferredTimer !== undefined) {
                return;
            }
            const arm = (): void => {
                if (disposed) {
                    return;
                }
                if (typeof setTimeout === 'function') {
                    deferredTimer = setTimeout(runDeferred, 60);
                } else {
                    runDeferred();
                }
            };
            if (typeof requestAnimationFrame === 'function') {
                deferredFrame = requestAnimationFrame(() => {
                    deferredFrame = undefined;
                    arm();
                });
            } else {
                arm();
            }
        };
        const disposers: Array<() => void> = [];
        const keep = (value: unknown): void => {
            if (!value) {
                return;
            }
            if (typeof value === 'function') {
                disposers.push(value as () => void);
                return;
            }
            const disposable = value as { dispose?: () => void };
            if (typeof disposable.dispose === 'function') {
                disposers.push(() => disposable.dispose?.());
            }
        };
        const tryKeep = (read: () => unknown): void => {
            try {
                keep(read());
            } catch {
                // Ignore services that are already disposing.
            }
        };
        const liveModel = context.model;
        if (liveModel) {
            tryKeep(() => liveModel.onDidChangeContent?.(scheduleDeferred));
            tryKeep(() => liveModel.onContentChanged?.(scheduleDeferred));
            tryKeep(() => liveModel.onDidDispose?.(scheduleDeferred));
        }
        tryKeep(() => context.viewModel?.onDidChangeSelectedCell?.(scheduleImmediate));
        tryKeep(() => context.onDidChangeOutputs?.(scheduleDeferred));
        tryKeep(() => context.onDidChangeSelection?.(scheduleImmediate));
        tryKeep(() => context.resultsService?.onDidChange?.(scheduleImmediate));
        tryKeep(() => context.sessionService?.onDidChangeSessions?.(scheduleDeferred));
        tryKeep(() => context.sessionService?.onDidChangeVariables?.(scheduleImmediate));
        tryKeep(() =>
            context.executionStateService?.onDidChangeExecution?.((event: unknown) => {
                const candidate = event as {
                    affectsNotebook?: (uri: unknown) => boolean;
                    notebook?: { toString?: () => string };
                };
                try {
                    if (typeof candidate?.affectsNotebook === 'function') {
                        if (!candidate.affectsNotebook(model?.uri)) {
                            return;
                        }
                    } else if (candidate?.notebook?.toString && model?.uri) {
                        if (candidate.notebook.toString() !== model.uri.toString()) {
                            return;
                        }
                    }
                } catch {
                    // Ignore malformed events from disposed services.
                }
                scheduleDeferred();
            })
        );
        tryKeep(() => context.kernelService?.onDidChangeSelectedKernel?.(scheduleImmediate));
        tryKeep(() => context.trustService?.onDidChangeWorkspaceTrust?.(() => scheduleImmediate()));
        return () => {
            disposed = true;
            if (frame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(frame);
                frame = undefined;
            }
            if (deferredFrame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(deferredFrame);
                deferredFrame = undefined;
            }
            if (deferredTimer !== undefined) {
                clearTimeout(deferredTimer);
                deferredTimer = undefined;
            }
            for (const dispose of disposers) {
                try {
                    dispose();
                } catch {
                    // A disposing service can reject late cleanup.
                }
            }
        };
    }, [context, model]);

    // Layout changes are normally driven by the shell, but the memoized pane
    // must still re-render when only the active inspector tab changes.
    React.useEffect(() => {
        if (typeof context.layout?.subscribe !== 'function') {
            return undefined;
        }
        let activeTab = context.layout.getState().activeInspectorTab;
        return context.layout.subscribe(() => {
            const nextTab = context.layout.getState().activeInspectorTab;
            if (nextTab !== activeTab) {
                activeTab = nextTab;
                force();
            }
        });
    }, [context]);

    // Close the kernel lifecycle menu on outside pointer interaction.
    React.useEffect(() => {
        if (!menuOpen) {
            return undefined;
        }
        const onPointerDown = (event: Event): void => {
            const menu = menuRef.current;
            const trigger = menuTriggerRef.current;
            const target = event.target as Node | null;
            if (target && ((menu && menu.contains(target)) || (trigger && trigger.contains(target)))) {
                return;
            }
            setMenuOpen(false);
        };
        document.addEventListener('mousedown', onPointerDown, true);
        const firstItem = menuRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]');
        firstItem?.focus();
        return () => {
            document.removeEventListener('mousedown', onPointerDown, true);
        };
    }, [menuOpen]);

    // Close the menu if the model disappears.
    React.useEffect(() => {
        if (!model) {
            setMenuOpen(false);
            setExpandedPinId(undefined);
        }
    }, [model]);

    // Clear transient selection/feedback when the document identity changes.
    useIsomorphicLayoutEffect(() => {
        const documentKey = safeDocumentKey(context, model);
        if (lastDocumentKeyRef.current !== documentKey) {
            lastDocumentKeyRef.current = documentKey;
            lastViewedRef.current = undefined;
            setExpandedPinId(undefined);
            setBaselineKey('');
            setLatestKey('');
            setFeedback(undefined);
            setVariableFeedback(undefined);
            setVariableRequestPending(false);
            setVariableQuery('');
            setVariableDetail(undefined);
            setVariableDetailName(undefined);
            setVariableDetailPending(false);
            setVariableDetailFeedback(undefined);
            setMenuOpen(false);
        }
    }, [context, model]);

    React.useEffect(() => {
        setFeedback(undefined);
        setVariableFeedback(undefined);
        setMenuOpen(false);
    }, [tab]);

    const cells = React.useMemo(
        () => (model && Array.isArray(model.cells) ? (model.cells as unknown as NavigationCellLike[]) : []),
        [model, version]
    );
    const outputs = React.useMemo(() => safeOutputs(context, model), [context, model, version]);

    let variableSnapshot: VariableSnapshotView | undefined;
    let variableServiceInspecting = false;
    if (model && model.uri && context.sessionService) {
        try {
            variableSnapshot = context.sessionService.getVariableSnapshot?.(model.uri);
            variableServiceInspecting = context.sessionService.isInspectingVariables?.(model.uri) === true;
        } catch {
            variableSnapshot = undefined;
            variableServiceInspecting = false;
        }
    }

    const sessionStateRaw = React.useMemo(() => {
        if (!model || !context.sessionService) {
            return undefined;
        }
        try {
            const state = context.sessionService.getSessionState(model.uri);
            return state ?? undefined;
        } catch {
            return undefined;
        }
    }, [context, model, version]);

    const executingHandles = React.useMemo(() => {
        const service = context.executionStateService;
        if (!service || typeof service.getCellExecution !== 'function' || !model) {
            return [] as number[];
        }
        const handles: number[] = [];
        for (const cell of cells) {
            const uri = (cell as unknown as { uri?: unknown }).uri;
            if (!uri) {
                continue;
            }
            try {
                if (service.getCellExecution(uri as never)) {
                    handles.push(cell.handle);
                }
            } catch {
                // Ignore cells without valid execution URIs.
            }
        }
        return handles;
    }, [context, cells, model, version]);

    const sessionStateForPresentation = React.useMemo(() => {
        if (!sessionStateRaw && executingHandles.length === 0) {
            return undefined;
        }
        const active = new Set<number>([...(sessionStateRaw?.activeCellHandles ?? []), ...executingHandles]);
        const base: InspectorSessionStateLike = sessionStateRaw
            ? {
                  status: sessionStateRaw.status,
                  ...(sessionStateRaw.target
                      ? {
                            target: {
                                displayName: sessionStateRaw.target.displayName,
                                pythonVersion: sessionStateRaw.target.pythonVersion,
                                kind: sessionStateRaw.target.kind
                            }
                        }
                      : {}),
                  session: sessionStateRaw.session,
                  targetConfirmed: sessionStateRaw.targetConfirmed,
                  error: sessionStateRaw.error,
                  startedAt: sessionStateRaw.startedAt,
                  activeCellHandles: [...active],
                  queuedCellHandles: sessionStateRaw.queuedCellHandles
              }
            : { activeCellHandles: [...active], queuedCellHandles: [] };
        return base;
    }, [sessionStateRaw, executingHandles]);

    const selectedKernelLabel = React.useMemo(() => safeSelectedKernelLabel(context, model), [context, model, version]);
    const kernel = buildKernelPresentation({
        ...(sessionStateForPresentation ? { sessionState: sessionStateForPresentation } : {}),
        ...(selectedKernelLabel ? { selectedKernelLabel } : {}),
        outputsExist: outputs.length > 0,
        runningExecution: executingHandles.length > 0
    });
    const commandAvailable = (commandId: string): boolean => {
        try {
            return !!context.commandRegistry?.getCommand?.(commandId);
        } catch {
            return false;
        }
    };
    const selectKernelAction = resolveSelectKernelAction({ commandAvailable, model });
    const lifecycleActions = buildKernelLifecycleActions({
        kernel,
        ...(sessionStateForPresentation ? { sessionState: sessionStateForPresentation } : {}),
        commandAvailable
    });

    const activeHandlesSignature = (sessionStateForPresentation?.activeCellHandles ?? []).join(',');
    React.useEffect(() => {
        if (kernel.statusTone !== 'running' && activeHandlesSignature.length === 0) {
            return undefined;
        }
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [kernel.statusTone, activeHandlesSignature]);

    const selectedCell = context.viewModel?.selectedCell;
    const selectedHandle = typeof selectedCell?.handle === 'number' ? selectedCell.handle : undefined;
    const selectedCellKind = typeof selectedCell?.cellKind === 'number' ? selectedCell.cellKind : undefined;
    const currentDocumentKey = safeDocumentKey(context, model);
    const lastViewed = lastViewedRef.current;
    const resolution = resolveInspectedResult({
        outputs,
        ...(currentDocumentKey ? { currentDocumentKey } : {}),
        ...(context.selectedOutput ? { selectedOutput: context.selectedOutput } : {}),
        ...(selectedHandle !== undefined ? { selectedCellHandle: selectedHandle } : {}),
        ...(selectedCellKind !== undefined ? { selectedCellKind } : {}),
        ...(lastViewed ? { lastViewed } : {})
    });
    const inspectedRecord = resolution.result?.record;

    React.useEffect(() => {
        if (!inspectedRecord || resolution.result?.source === 'latest') {
            return;
        }
        lastViewedRef.current = {
            documentKey: inspectedRecord.documentKey,
            cellHandle: inspectedRecord.cellHandle,
            outputId: inspectedRecord.outputId
        };
    }, [inspectedRecord?.documentKey, inspectedRecord?.cellHandle, inspectedRecord?.outputId, resolution.result?.source]);

    const summaryForProjection = (projection: ResultOutputProjection): ProjectionSummary => {
        const cached = projectionSummaryCacheRef.current.get(projection);
        if (cached) {
            return cached;
        }
        const computed = summarizeProjection(projection);
        projectionSummaryCacheRef.current.set(projection, computed);
        return computed;
    };
    const inspectedSummary = inspectedRecord ? summaryForProjection(inspectedRecord.projection) : undefined;

    const runPresentation: RunPresentation | undefined = model
        ? buildRunPresentation({
              cells,
              ...(sessionStateForPresentation ? { sessionState: sessionStateForPresentation } : {}),
              ...(selectedHandle !== undefined ? { selectedHandle } : {}),
              now
          })
        : undefined;

    const pins = safeListPins(context);
    const trusted = context.isWorkspaceTrusted();
    const pinViews: InspectorPinView[] = [];
    {
        const seen = new Set<string>();
        for (const pin of pins) {
            seen.add(pin.pinId);
            let cached = pinCacheRef.current.get(pin.pinId);
            if (!cached || cached.pin !== pin || cached.trusted !== trusted) {
                let projection: ResultOutputProjection;
                try {
                    projection = context.resultsService.projectPin(pin, { workspaceTrusted: trusted });
                } catch {
                    projection = {
                        kind: 'placeholder',
                        mime: pin.mime,
                        displayTruncated: false,
                        outputLimited: false,
                        reason: 'invalid',
                        message: 'This pinned result could not be summarized.'
                    };
                }
                cached = { pin, trusted, projection };
                pinCacheRef.current.set(pin.pinId, cached);
            }
            let sourceCellExists: boolean | undefined;
            if (pin.source.documentKey === currentDocumentKey && model) {
                sourceCellExists = cells.some((cell) => cell.handle === pin.source.cellHandle);
            }
            pinViews.push(
                buildInspectorPinView({
                    pin,
                    projection: cached.projection,
                    ...(sourceCellExists !== undefined ? { sourceCellExists } : {})
                })
            );
        }
        for (const pinId of [...pinCacheRef.current.keys()]) {
            if (!seen.has(pinId)) {
                pinCacheRef.current.delete(pinId);
            }
        }
    }
    const choices = buildCompareChoices({ pins, outputs });
    const choicesSignature = choices.map((choice) => choice.key).join('|');
    React.useEffect(() => {
        setBaselineKey((previous) => (previous && choices.some((choice) => choice.key === previous) ? previous : ''));
        setLatestKey((previous) => (previous && choices.some((choice) => choice.key === previous) ? previous : ''));
    }, [choicesSignature]);
    const compareValidation = validateCompareSelection(choices, baselineKey || undefined, latestKey || undefined);
    const pinChoices = choices.filter((choice) => choice.group === 'pins');
    const outputChoices = choices.filter((choice) => choice.group === 'outputs');

    const notify = (message: string, kind: 'info' | 'warning' = 'info'): void => {
        try {
            context.notify(message, kind);
        } catch {
            // message service can be unavailable during disposal
        }
    };
    const reportFeedback = (message: string | undefined): void => {
        if (mountedRef.current) {
            setFeedback(message);
        }
    };

    const executeCommand = async (commandId: string, args: readonly unknown[]): Promise<void> => {
        try {
            await context.commandRegistry.executeCommand(commandId, ...args);
        } catch {
            notify('The notebook command could not be completed.', 'warning');
        }
    };

    const handleSelectKernel = (): void => {
        if (!selectKernelAction.enabled) {
            if (selectKernelAction.reason) {
                notify(selectKernelAction.reason, 'warning');
            }
            return;
        }
        void executeCommand(selectKernelAction.commandId, selectKernelAction.args);
    };

    const handleLifecycleAction = (commandId: string): void => {
        setMenuOpen(false);
        void executeCommand(commandId, []);
    };

    const jumpToCell = (handle: number): void => {
        let revealed = false;
        try {
            revealed = context.revealCell(handle);
        } catch {
            revealed = false;
        }
        if (!revealed) {
            notify('The source cell is no longer available.', 'info');
        }
    };

    const handlePin = (record: NotebookOutputRecord): void => {
        let result: PinResult;
        try {
            result = context.pinOutput(record);
        } catch {
            reportFeedback('The result could not be pinned. Pins stay in memory and the notebook was not modified.');
            notify('The result could not be pinned.', 'warning');
            return;
        }
        if (result.ok) {
            const count = safeListPins(context).length;
            reportFeedback(
                `Pinned ${describeOutputForNotice(record)} in memory (${count} ${count === 1 ? 'pin' : 'pins'}). Pins never modify the notebook.`
            );
            return;
        }
        reportFeedback(result.message);
        notify(result.message, 'warning');
    };

    const handleOpenInResults = async (record: NotebookOutputRecord): Promise<void> => {
        try {
            await context.openResultsDock();
        } catch {
            notify('The Results panel could not be opened.', 'warning');
            return;
        }
        const liveModel = context.model;
        if (!liveModel) {
            notify('The notebook is no longer open.', 'warning');
            return;
        }
        let fresh: NotebookOutputRecord | undefined;
        try {
            fresh = context.resultsService.getCurrentOutput(liveModel as never, record.cellHandle, record.outputId, {
                workspaceTrusted: context.isWorkspaceTrusted()
            });
        } catch {
            fresh = undefined;
        }
        if (!fresh) {
            reportFeedback('The output changed before the Results panel could open.');
            notify('The output changed before the Results panel could open.', 'warning');
            return;
        }
        let focused = false;
        try {
            focused = context.resultsService.requestOutputFocus(fresh.identity);
        } catch {
            focused = false;
        }
        if (!focused) {
            reportFeedback('The output changed before the Results panel could open.');
            notify('The output changed before the Results panel could open.', 'warning');
            return;
        }
        reportFeedback('Opened the larger Results panel.');
    };

    const handleUnpin = (view: InspectorPinView): void => {
        let removed = false;
        try {
            removed = context.unpinOutput(view.pin.pinId);
        } catch {
            removed = false;
        }
        if (!removed) {
            notify('The pin is no longer available.', 'info');
            return;
        }
        if (expandedPinId === view.pin.pinId) {
            setExpandedPinId(undefined);
        }
        if (baselineKey === view.key) {
            setBaselineKey('');
        }
        if (latestKey === view.key) {
            setLatestKey('');
        }
        reportFeedback('Pin removed from memory. The notebook was not modified.');
    };

    const handleCompare = async (): Promise<void> => {
        const validation = validateCompareSelection(choices, baselineKey || undefined, latestKey || undefined);
        if (!validation.ok || !validation.baseline || !validation.latest) {
            reportFeedback(validation.reason);
            return;
        }
        const baselineRef: ResultItemRef = validation.baseline.ref;
        const latestRef: ResultItemRef = validation.latest.ref;
        try {
            const opened = await context.openComparison(baselineRef, latestRef);
            if (opened) {
                reportFeedback('Opened comparison in the larger Results panel.');
            }
        } catch {
            notify('The comparison could not be opened.', 'warning');
        }
    };

    const focusTab = (nextTab: WorkbenchInspectorTab): void => {
        context.setActiveInspectorTab(nextTab);
        const targetId = nextTab === 'session' ? sessionTabId : nextTab === 'pins' ? pinsTabId : variablesTabId;
        tabListRef.current?.querySelector<HTMLButtonElement>(`#${targetId}`)?.focus();
    };

    const handleTabListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            const order: readonly WorkbenchInspectorTab[] = ['session', 'pins', 'variables'];
            const currentIndex = Math.max(0, order.indexOf(tab));
            const next =
                event.key === 'Home'
                    ? order[0]
                    : event.key === 'End'
                      ? order[order.length - 1]
                      : order[(currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + order.length) % order.length];
            focusTab(next);
        }
    };

    const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setMenuOpen(false);
            menuTriggerRef.current?.focus();
            return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
            return;
        }
        const items = Array.from(
            menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not([aria-disabled="true"])') ?? []
        );
        if (items.length === 0) {
            return;
        }
        const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
        let nextIndex = 0;
        if (event.key === 'ArrowDown') {
            nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
        } else if (event.key === 'ArrowUp') {
            nextIndex = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
        } else if (event.key === 'End') {
            nextIndex = items.length - 1;
        }
        event.preventDefault();
        items[nextIndex]?.focus();
    };

    const renderSummary = (summary: ProjectionSummary): React.ReactNode => {
        switch (summary.kind) {
            case 'endpoint':
                return (
                    <div className="nuke-notebook-workbench-inspector-endpoint">
                        <div className="nuke-notebook-workbench-inspector-endpoint-heading">{summary.endpoint.heading}</div>
                        <table className="nuke-notebook-workbench-inspector-endpoint-table" aria-label={summary.endpoint.fullLabel}>
                            <tbody>
                                {summary.endpoint.rows.map((row) => (
                                    <tr key={row.name}>
                                        <th scope="row">{row.name}</th>
                                        <td>
                                            <Tooltip content={row.fullValue} position="left">
                                                <span className="nuke-notebook-workbench-inspector-endpoint-value">{row.displayValue}</span>
                                            </Tooltip>{' '}
                                            <span className="nuke-notebook-workbench-inspector-sr-only">
                                                Full precision: {row.fullValue}
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        <details className="nuke-notebook-workbench-inspector-precision">
                            <summary>Full precision</summary>
                            <ul>
                                {summary.endpoint.rows.map((row) => (
                                    <li key={row.name}>
                                        <span>{row.name}</span> <code>{row.fullValue}</code>
                                    </li>
                                ))}
                            </ul>
                        </details>
                    </div>
                );
            case 'series':
                return (
                    <div className="nuke-notebook-workbench-inspector-series">
                        {summary.rows.length > 0 ? (
                            <ul className="nuke-notebook-workbench-inspector-series-list">
                                {summary.rows.map((row) => (
                                    <li key={row.name}>
                                        <span className="nuke-notebook-workbench-inspector-series-name">{row.name}</span>
                                        <span className="nuke-notebook-workbench-inspector-series-detail">{row.detail}</span>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className="nuke-notebook-workbench-inspector-empty">No numeric series available for summary.</p>
                        )}
                    </div>
                );
            case 'text':
                return (
                    <div className="nuke-notebook-workbench-inspector-text">
                        <pre className="nuke-notebook-workbench-inspector-text-preview">{summary.preview}</pre>
                        <div className="nuke-notebook-workbench-inspector-detail">{summary.detail}</div>
                    </div>
                );
            case 'image':
                return <div className="nuke-notebook-workbench-inspector-detail">{summary.detail}</div>;
            case 'table':
                return (
                    <div className="nuke-notebook-workbench-inspector-table">
                        <div className="nuke-notebook-workbench-inspector-detail">{summary.detail}</div>
                        {summary.columns.length > 0 && (
                            <div className="nuke-notebook-workbench-inspector-table-columns">
                                Columns: {summary.columns.join(', ')}
                                {summary.columnCount > summary.columns.length ? ', …' : ''}
                            </div>
                        )}
                    </div>
                );
            case 'placeholder':
                return <p className="nuke-notebook-workbench-inspector-empty">{summary.message}</p>;
        }
    };

    const renderSessionTab = (): React.ReactNode => (
        <div className="nuke-notebook-workbench-inspector-tab-panel" role="tabpanel" id={sessionPanelId} aria-labelledby={sessionTabId}>
            <div className="nuke-notebook-workbench-inspector-section nuke-notebook-workbench-inspector-kernel">
                <div className="nuke-notebook-workbench-inspector-kernel-row">
                    <span
                        className={`nuke-notebook-workbench-inspector-status-dot nuke-notebook-workbench-inspector-tone-${kernel.statusTone}`}
                        role="img"
                        aria-label={`Kernel status: ${kernel.statusText}`}
                    />
                    <span className="nuke-notebook-workbench-inspector-kernel-name">{kernel.targetName}</span>
                    <span
                        className={`nuke-notebook-workbench-inspector-kernel-state nuke-notebook-workbench-inspector-state-${kernel.statusTone}`}
                    >
                        {kernel.statusText}
                    </span>
                </div>
                {kernel.detail && <div className="nuke-notebook-workbench-inspector-kernel-detail">{kernel.detail}</div>}
                {kernel.errorMessage && (
                    <div className="nuke-notebook-workbench-inspector-kernel-error" role="note">
                        {kernel.errorMessage}
                    </div>
                )}
                {kernel.savedOutputsOnly && (
                    <div className="nuke-notebook-workbench-inspector-kernel-note" role="note">
                        Saved outputs are present, but no live kernel session is connected.
                    </div>
                )}
                <div className="nuke-notebook-workbench-inspector-kernel-actions">
                    <Tooltip
                        content={selectKernelAction.reason ?? 'Select a kernel or Python environment for this notebook'}
                        position="bottom"
                    >
                        <button
                            type="button"
                            className={`nuke-notebook-workbench-inspector-button nuke-notebook-workbench-inspector-select-kernel${selectKernelAction.enabled ? '' : ' nuke-notebook-workbench-inspector-disabled'}`}
                            aria-label="Select Kernel"
                            aria-disabled={selectKernelAction.enabled ? undefined : 'true'}
                            onClick={handleSelectKernel}
                        >
                            <span className="codicon codicon-server-environment" aria-hidden="true" />
                            Select Kernel
                        </button>
                    </Tooltip>
                    {lifecycleActions.length > 0 && (
                        <div className="nuke-notebook-workbench-inspector-kernel-menu-wrap">
                            <Tooltip content="Kernel actions" position="bottom">
                                <button
                                    ref={menuTriggerRef}
                                    type="button"
                                    className="nuke-notebook-workbench-pane-icon-button"
                                    aria-label="Kernel actions"
                                    aria-haspopup="menu"
                                    aria-expanded={menuOpen}
                                    aria-controls={menuOpen ? lifecycleMenuId : undefined}
                                    onClick={() => setMenuOpen((open) => !open)}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Escape' && menuOpen) {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            setMenuOpen(false);
                                            menuTriggerRef.current?.focus();
                                            return;
                                        }
                                        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !menuOpen) {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            setMenuOpen(true);
                                        }
                                    }}
                                >
                                    <span className="codicon codicon-ellipsis" aria-hidden="true" />
                                </button>
                            </Tooltip>
                            {menuOpen && (
                                <div
                                    ref={menuRef}
                                    id={lifecycleMenuId}
                                    className="nuke-notebook-workbench-inspector-kernel-menu"
                                    role="menu"
                                    aria-label="Kernel session actions"
                                    onKeyDown={handleMenuKeyDown}
                                >
                                    {lifecycleActions.map((action) => (
                                        <div role="none" key={action.id} className="nuke-notebook-workbench-inspector-menu-item-wrap">
                                            <Tooltip content={action.reason ?? action.label} position="left">
                                                <button
                                                    type="button"
                                                    role="menuitem"
                                                    className={`nuke-notebook-workbench-inspector-menu-item${action.enabled ? '' : ' nuke-notebook-workbench-inspector-disabled'}`}
                                                    aria-disabled={action.enabled ? undefined : 'true'}
                                                    onClick={() => {
                                                        if (action.enabled) {
                                                            handleLifecycleAction(action.commandId);
                                                        }
                                                    }}
                                                >
                                                    <span className="nuke-notebook-workbench-inspector-menu-item-label">
                                                        {action.label}
                                                    </span>
                                                    {action.reason && (
                                                        <span className="nuke-notebook-workbench-inspector-menu-item-reason">
                                                            {action.reason}
                                                        </span>
                                                    )}
                                                </button>
                                            </Tooltip>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {model && <NotebookWorkbenchParameterControls model={model} context={context} />}

            {runPresentation && (
                <section className="nuke-notebook-workbench-inspector-section" aria-label="Run status">
                    <h3 className="nuke-notebook-workbench-inspector-label">RUN</h3>
                    <div className="nuke-notebook-workbench-inspector-run-row">
                        <span className="nuke-notebook-workbench-inspector-run-cell">Cell {runPresentation.cellNumber}</span>
                        <span
                            className={`nuke-notebook-workbench-inspector-run-status nuke-notebook-workbench-inspector-run-${runPresentation.kind}`}
                        >
                            {runPresentation.statusLabel}
                        </span>
                        {runPresentation.elapsedLabel && (
                            <span className="nuke-notebook-workbench-inspector-run-elapsed">{runPresentation.elapsedLabel}</span>
                        )}
                    </div>
                    {runPresentation.actions.length > 0 && (
                        <div className="nuke-notebook-workbench-inspector-run-actions">
                            {runPresentation.actions.map((action) => (
                                <button
                                    key={action.label}
                                    type="button"
                                    className="nuke-notebook-workbench-inspector-link-button"
                                    aria-label={action.label}
                                    onClick={() => jumpToCell(action.handle)}
                                >
                                    <span
                                        className={`nuke-notebook-workbench-inspector-run-dot nuke-notebook-workbench-inspector-run-dot-${action.tone}`}
                                        aria-hidden="true"
                                    />
                                    {action.label}
                                </button>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {(resolution.result || resolution.staleNotice || (resolution.emptyMessage && outputs.length > 0)) && (
                <section className="nuke-notebook-workbench-inspector-section" aria-label="Result details">
                    {resolution.result && inspectedRecord && inspectedSummary ? (
                        <>
                            <h3 className="nuke-notebook-workbench-inspector-label">
                                {resolution.result.source === 'last-viewed'
                                    ? 'LAST VIEWED RESULT'
                                    : resolution.result.source === 'latest'
                                      ? 'LATEST RESULT'
                                      : 'SELECTED RESULT'}
                            </h3>
                            {resolution.staleNotice && (
                                <p className="nuke-notebook-workbench-inspector-stale" role="note">
                                    {resolution.staleNotice}
                                </p>
                            )}
                            {resolution.result.source === 'last-viewed' && (
                                <p className="nuke-notebook-workbench-inspector-note">From an earlier selection in this notebook.</p>
                            )}
                            <div className="nuke-notebook-workbench-inspector-result-header">
                                <div className="nuke-notebook-workbench-inspector-result-title-row">
                                    <span
                                        className={`codicon ${resultKindIcon(inspectedRecord.projection)} nuke-notebook-workbench-inspector-result-icon`}
                                        aria-hidden="true"
                                    />
                                    <h4 className="nuke-notebook-workbench-inspector-result-title">{inspectedSummary.title}</h4>
                                    <span className="nuke-notebook-workbench-inspector-result-kind">
                                        {describeProjectionKindShort(inspectedRecord.projection)}
                                    </span>
                                </div>
                                <div className="nuke-notebook-workbench-inspector-result-origin">
                                    {describeOutputOrigin(inspectedRecord, kernel.live)}
                                </div>
                            </div>
                            {resolution.result.showChooser && (
                                <select
                                    className="nuke-notebook-workbench-inspector-select"
                                    aria-label="Choose output to inspect"
                                    value={inspectedRecord.outputId}
                                    onChange={(event) => context.selectOutput(inspectedRecord.cellHandle, event.target.value)}
                                >
                                    {resolution.result.cellOutputs.map((option, index) => (
                                        <option key={`${option.cellHandle}:${option.outputId}`} value={option.outputId}>
                                            {describeOutputOption(option, index)}
                                        </option>
                                    ))}
                                </select>
                            )}
                            {renderSummary(inspectedSummary)}
                            <div className="nuke-notebook-workbench-inspector-result-actions">
                                <Tooltip content="Pin an in-memory snapshot; the notebook is not modified" position="top">
                                    <button
                                        type="button"
                                        className="nuke-notebook-workbench-inspector-action"
                                        onClick={() => handlePin(inspectedRecord)}
                                    >
                                        Pin
                                    </button>
                                </Tooltip>
                                <Tooltip content="Open the larger Results panel on this output" position="top">
                                    <button
                                        type="button"
                                        className="nuke-notebook-workbench-inspector-action"
                                        aria-label="Open in Results (larger panel)"
                                        onClick={() => {
                                            void handleOpenInResults(inspectedRecord);
                                        }}
                                    >
                                        Open in Results
                                    </button>
                                </Tooltip>
                                <Tooltip content="Jump to the source cell" position="top">
                                    <button
                                        type="button"
                                        className="nuke-notebook-workbench-inspector-action"
                                        onClick={() => jumpToCell(inspectedRecord.cellHandle)}
                                    >
                                        Jump to Cell
                                    </button>
                                </Tooltip>
                            </div>
                        </>
                    ) : (
                        <>
                            <h3 className="nuke-notebook-workbench-inspector-label">RESULT</h3>
                            {resolution.staleNotice ? (
                                <p className="nuke-notebook-workbench-inspector-stale" role="note">
                                    {resolution.staleNotice}
                                </p>
                            ) : (
                                resolution.emptyMessage && (
                                    <p className="nuke-notebook-workbench-inspector-empty">{resolution.emptyMessage}</p>
                                )
                            )}
                        </>
                    )}
                </section>
            )}
            {feedback && (
                <p className="nuke-notebook-workbench-inspector-feedback" role="status" aria-live="polite">
                    {feedback}
                </p>
            )}
        </div>
    );

    const renderVariablesTab = (): React.ReactNode => {
        const snapshot = variableSnapshot;
        const inspecting = variableServiceInspecting || variableRequestPending;
        const sessionPresent = !!sessionStateRaw?.session;
        const idle =
            sessionPresent &&
            sessionStateRaw?.status === 'ready' &&
            (sessionStateRaw.activeCellHandles?.length ?? 0) === 0 &&
            (sessionStateRaw.queuedCellHandles?.length ?? 0) === 0 &&
            executingHandles.length === 0;
        const availability = resolveVariableInspectionAvailability({
            sessionServiceAvailable: !!context.sessionService,
            trusted: context.isWorkspaceTrusted(),
            sessionPresent,
            idle,
            inspecting,
            snapshotExists: !!snapshot
        });
        const handleInspectVariables = async (): Promise<void> => {
            const liveModel = context.model;
            const service = context.sessionService;
            if (!availability.enabled || !liveModel || !service) {
                return;
            }
            setVariableRequestPending(true);
            setVariableFeedback(undefined);
            try {
                const result = await service.inspectVariables(liveModel.uri);
                if (!mountedRef.current) {
                    return;
                }
                if (!result.ok) {
                    setVariableFeedback(result.error?.message ?? 'Variable inspection failed.');
                } else {
                    setVariableDetail(undefined);
                    setVariableDetailName(undefined);
                    setVariableDetailFeedback(undefined);
                }
            } catch {
                if (mountedRef.current) {
                    setVariableFeedback('Variable inspection failed; notebook content was not changed.');
                }
            } finally {
                if (mountedRef.current) {
                    setVariableRequestPending(false);
                }
            }
        };
        const handleInspectVariableDetail = async (name: string): Promise<void> => {
            const liveModel = context.model;
            const service = context.sessionService;
            if (!availability.enabled || !liveModel || !service) {
                return;
            }
            setVariableDetailPending(true);
            setVariableDetailName(name);
            setVariableDetailFeedback(undefined);
            try {
                const result = await service.inspectVariableDetail(liveModel.uri, name);
                if (!mountedRef.current) {
                    return;
                }
                if (result.ok && result.detail) {
                    setVariableDetail(result.detail);
                    setVariableTableOpen(false);
                } else {
                    setVariableDetail(undefined);
                    setVariableDetailFeedback(result.error?.message ?? `Could not inspect ${name}. Refresh the snapshot.`);
                }
            } catch {
                if (mountedRef.current) {
                    setVariableDetail(undefined);
                    setVariableDetailFeedback(`Could not inspect ${name}. The notebook was not modified.`);
                }
            } finally {
                if (mountedRef.current) {
                    setVariableDetailPending(false);
                }
            }
        };
        const visibleVariables = snapshot ? filterVariableRows(snapshot.variables, variableQuery) : [];
        return (
            <div
                className="nuke-notebook-workbench-inspector-tab-panel"
                role="tabpanel"
                id={variablesPanelId}
                aria-labelledby={variablesTabId}
            >
                <p className="nuke-notebook-workbench-inspector-note">{VARIABLE_INSPECTION_NOTE}</p>
                <section className="nuke-notebook-workbench-inspector-section" aria-label="Kernel variables">
                    <h3 className="nuke-notebook-workbench-inspector-label">VARIABLES</h3>
                    <div className="nuke-notebook-workbench-inspector-variable-actions">
                        <Tooltip content={availability.reason ?? availability.label} position="top">
                            <button
                                type="button"
                                className={`nuke-notebook-workbench-inspector-button${availability.enabled ? '' : ' nuke-notebook-workbench-inspector-disabled'}`}
                                aria-label={availability.label}
                                aria-disabled={availability.enabled ? undefined : 'true'}
                                onClick={() => {
                                    if (availability.enabled) {
                                        void handleInspectVariables();
                                    }
                                }}
                            >
                                {availability.label}
                            </button>
                        </Tooltip>
                        {snapshot && (
                            <span className="nuke-notebook-workbench-inspector-variable-count">{variableCountLabel(snapshot)}</span>
                        )}
                    </div>
                    {!availability.enabled && availability.reason && (
                        <p className="nuke-notebook-workbench-inspector-note" role="note">
                            {availability.reason}
                        </p>
                    )}
                    {variableFeedback && (
                        <p className="nuke-notebook-workbench-inspector-stale" role="alert">
                            {variableFeedback}
                        </p>
                    )}
                    {snapshot ? (
                        <>
                            <p className="nuke-notebook-workbench-inspector-variable-meta">
                                {formatVariableSnapshotMeta(snapshot, model?.uri.path.base)}
                            </p>
                            <div className="nuke-notebook-workbench-inspector-variable-actions">
                                <button
                                    type="button"
                                    className="nuke-notebook-workbench-inspector-action"
                                    aria-label="Return to Notebook"
                                    onClick={() => {
                                        try {
                                            context.focusNotebook?.();
                                        } catch {
                                            // Focus return is best effort.
                                        }
                                    }}
                                >
                                    Return to Notebook
                                </button>
                            </div>
                            {snapshot.stale && (
                                <p className="nuke-notebook-workbench-inspector-stale" role="note">
                                    {snapshot.staleReason ?? 'This variable snapshot is stale.'} Refresh to inspect current variables.
                                </p>
                            )}
                            {snapshot.variables.length === 0 ? (
                                <p className="nuke-notebook-workbench-inspector-empty">No user variables are defined in this snapshot.</p>
                            ) : (
                                <>
                                    <div className="nuke-notebook-workbench-inspector-variable-search-row">
                                        <input
                                            type="search"
                                            className="nuke-notebook-workbench-inspector-variable-search"
                                            aria-label="Search variables"
                                            placeholder="Search variables…"
                                            value={variableQuery}
                                            onChange={(event) => setVariableQuery(event.target.value)}
                                        />
                                    </div>
                                    {visibleVariables.length === 0 ? (
                                        <p className="nuke-notebook-workbench-inspector-empty">
                                            No variables match “{variableQuery.trim()}”.
                                        </p>
                                    ) : (
                                        <div className="nuke-notebook-workbench-inspector-variable-table-wrap">
                                            <table
                                                className="nuke-notebook-workbench-inspector-variable-table"
                                                aria-label="Kernel variable snapshot"
                                            >
                                                <thead>
                                                    <tr>
                                                        <th scope="col">Variable</th>
                                                        <th scope="col">Type</th>
                                                        <th scope="col">Preview</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {visibleVariables.map((variable) => (
                                                        <tr key={variable.name}>
                                                            <td>
                                                                <button
                                                                    type="button"
                                                                    className="nuke-notebook-workbench-inspector-variable-name"
                                                                    aria-label={`Inspect variable ${variable.name}`}
                                                                    aria-pressed={variableDetailName === variable.name && !!variableDetail}
                                                                    onClick={() => {
                                                                        void handleInspectVariableDetail(variable.name);
                                                                    }}
                                                                >
                                                                    <code>{variable.name}</code>
                                                                </button>
                                                            </td>
                                                            <td>{formatVariableType(variable)}</td>
                                                            <td>{formatVariablePreview(variable)}</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </>
                            )}
                            {(variableDetailPending || variableDetailFeedback || variableDetail) && (
                                <div
                                    className="nuke-notebook-workbench-inspector-variable-detail-wrap"
                                    aria-live="polite"
                                    aria-busy={variableDetailPending ? 'true' : undefined}
                                >
                                    {variableDetailPending && (
                                        <p className="nuke-notebook-workbench-inspector-note">
                                            Inspecting {variableDetailName ?? 'variable'}…
                                        </p>
                                    )}
                                    {variableDetailFeedback && (
                                        <p className="nuke-notebook-workbench-inspector-stale" role="alert">
                                            {variableDetailFeedback}
                                        </p>
                                    )}
                                    {variableDetail && !variableDetailPending && (
                                        <WorkbenchVariableDetail
                                            key={`${variableDetail.name}:${snapshot.snapshotSequence}`}
                                            detail={variableDetail}
                                        />
                                    )}
                                    {variableDetail &&
                                        !variableDetailPending &&
                                        canInspectVariableAsTable(variableDetail) &&
                                        (() => {
                                            const projected = inspectedVariableDetailToTable(variableDetail, {
                                                inspectedAt: snapshot.inspectedAt,
                                                stale: snapshot.stale,
                                                ...(snapshot.staleReason ? { staleReason: snapshot.staleReason } : {}),
                                                snapshotSequence: snapshot.snapshotSequence,
                                                ...(snapshot.targetDisplayName ? { targetDisplayName: snapshot.targetDisplayName } : {}),
                                                generation: snapshot.generation
                                            });
                                            return (
                                                <div className="nuke-notebook-workbench-inspector-variable-table-action">
                                                    <button
                                                        type="button"
                                                        className="nuke-notebook-workbench-inspector-action"
                                                        aria-expanded={variableTableOpen}
                                                        onClick={() => setVariableTableOpen((open) => !open)}
                                                    >
                                                        {variableTableOpen ? 'Hide table' : 'Inspect as table'}
                                                    </button>
                                                    {variableTableOpen &&
                                                        (projected.ok ? (
                                                            <div className="nuke-notebook-workbench-inspector-variable-grid">
                                                                <NotebookTableView
                                                                    table={projected.table}
                                                                    identityKey={`${variableDetail.name}:${snapshot.snapshotSequence}`}
                                                                    caption={`Live snapshot of ${variableDetail.name}`}
                                                                    compact
                                                                    onReturnToCell={() => context.focusNotebook?.()}
                                                                    onOpenInResults={() => {
                                                                        void context.commandRegistry.executeCommand(
                                                                            'nuke.notebook.toggleResults'
                                                                        );
                                                                    }}
                                                                    onNotice={(message) => setVariableFeedback(message)}
                                                                />
                                                            </div>
                                                        ) : (
                                                            <p className="nuke-notebook-workbench-inspector-note" role="note">
                                                                {projected.reason}
                                                            </p>
                                                        ))}
                                                </div>
                                            );
                                        })()}
                                </div>
                            )}
                            <p className="nuke-notebook-workbench-inspector-note">
                                Snapshot only. Select a variable for its explicit bounded detail preview. Refresh explicitly after code
                                runs; stale snapshots are never reused automatically.
                            </p>
                        </>
                    ) : (
                        <p className="nuke-notebook-workbench-inspector-empty">
                            No variable snapshot yet. The kernel is not started or inspected until you choose the button above.
                        </p>
                    )}
                </section>
            </div>
        );
    };

    const renderCompareOption = (choice: CompareChoice): React.ReactNode => (
        <option key={choice.key} value={choice.key}>
            {choice.label}
        </option>
    );

    const renderPinsTab = (): React.ReactNode => (
        <div className="nuke-notebook-workbench-inspector-tab-panel" role="tabpanel" id={pinsPanelId} aria-labelledby={pinsTabId}>
            <p className="nuke-notebook-workbench-inspector-note">
                Pins are in-memory snapshots shared with Results and never modify the notebook.
            </p>
            {pinViews.length === 0 ? (
                <div className="nuke-notebook-workbench-inspector-empty-state">
                    <p className="nuke-notebook-workbench-inspector-empty-title">No pinned results yet.</p>
                    <p className="nuke-notebook-workbench-inspector-empty">
                        Pin an output from the selected result to freeze a snapshot for comparison.
                    </p>
                </div>
            ) : (
                <div className="nuke-notebook-workbench-inspector-pin-list">
                    {pinViews.map((view, index) => {
                        const expanded = expandedPinId === view.pin.pinId;
                        const detailId = `${baseId}-pin-detail-${index}`;
                        const isBaseline = baselineKey === view.key;
                        const isLatest = latestKey === view.key;
                        return (
                            <article
                                key={view.key}
                                className={`nuke-notebook-workbench-inspector-pin${view.detached ? ' nuke-notebook-workbench-inspector-pin-detached' : ''}`}
                                aria-label={`Pinned result ${view.title}`}
                            >
                                <div className="nuke-notebook-workbench-inspector-pin-head">
                                    <h4 className="nuke-notebook-workbench-inspector-pin-title">{view.title}</h4>
                                    {view.detached && (
                                        <span className="nuke-notebook-workbench-inspector-pin-detached-badge">
                                            {view.detachedLabel ?? 'Source detached'}
                                        </span>
                                    )}
                                </div>
                                <div className="nuke-notebook-workbench-inspector-pin-meta">
                                    <span>{view.pinnedAtLabel}</span>
                                    {view.scopeLabel && <span>{view.scopeLabel}</span>}
                                </div>
                                {!expanded && <p className="nuke-notebook-workbench-inspector-pin-summary">{view.summary.compactLabel}</p>}
                                {expanded && (
                                    <div id={detailId} className="nuke-notebook-workbench-inspector-pin-detail">
                                        {renderSummary(view.summary)}
                                    </div>
                                )}
                                <div className="nuke-notebook-workbench-inspector-pin-actions">
                                    <button
                                        type="button"
                                        className="nuke-notebook-workbench-inspector-action"
                                        aria-expanded={expanded}
                                        aria-controls={detailId}
                                        onClick={() =>
                                            setExpandedPinId((previous) => (previous === view.pin.pinId ? undefined : view.pin.pinId))
                                        }
                                    >
                                        Inspect
                                    </button>
                                    <button
                                        type="button"
                                        className={`nuke-notebook-workbench-inspector-action nuke-notebook-workbench-inspector-toggle${isBaseline ? ' nuke-notebook-workbench-inspector-toggle-on' : ''}`}
                                        aria-pressed={isBaseline}
                                        aria-label={`Baseline: ${view.title}`}
                                        onClick={() => setBaselineKey((previous) => (previous === view.key ? '' : view.key))}
                                    >
                                        Baseline
                                    </button>
                                    <button
                                        type="button"
                                        className={`nuke-notebook-workbench-inspector-action nuke-notebook-workbench-inspector-toggle${isLatest ? ' nuke-notebook-workbench-inspector-toggle-on' : ''}`}
                                        aria-pressed={isLatest}
                                        aria-label={`Latest: ${view.title}`}
                                        onClick={() => setLatestKey((previous) => (previous === view.key ? '' : view.key))}
                                    >
                                        Latest
                                    </button>
                                    <button
                                        type="button"
                                        className="nuke-notebook-workbench-inspector-action nuke-notebook-workbench-inspector-action-danger"
                                        aria-label={`Unpin ${view.title}`}
                                        onClick={() => handleUnpin(view)}
                                    >
                                        Unpin
                                    </button>
                                </div>
                            </article>
                        );
                    })}
                </div>
            )}
            {choices.length >= 2 ? (
                <section
                    className="nuke-notebook-workbench-inspector-section nuke-notebook-workbench-inspector-compare"
                    aria-label="Compare pinned results"
                >
                    <h3 className="nuke-notebook-workbench-inspector-label">COMPARE</h3>
                    <label className="nuke-notebook-workbench-inspector-compare-field">
                        <span className="nuke-notebook-workbench-inspector-compare-label">Baseline</span>
                        <select
                            className="nuke-notebook-workbench-inspector-select"
                            aria-label="Comparison baseline"
                            value={baselineKey}
                            onChange={(event) => setBaselineKey(event.target.value)}
                        >
                            <option value="">Choose a result…</option>
                            {pinChoices.length > 0 && <optgroup label="Pinned results">{pinChoices.map(renderCompareOption)}</optgroup>}
                            {outputChoices.length > 0 && (
                                <optgroup label="Current outputs">{outputChoices.map(renderCompareOption)}</optgroup>
                            )}
                        </select>
                    </label>
                    <label className="nuke-notebook-workbench-inspector-compare-field">
                        <span className="nuke-notebook-workbench-inspector-compare-label">Latest</span>
                        <select
                            className="nuke-notebook-workbench-inspector-select"
                            aria-label="Comparison latest"
                            value={latestKey}
                            onChange={(event) => setLatestKey(event.target.value)}
                        >
                            <option value="">Choose a result…</option>
                            {pinChoices.length > 0 && <optgroup label="Pinned results">{pinChoices.map(renderCompareOption)}</optgroup>}
                            {outputChoices.length > 0 && (
                                <optgroup label="Current outputs">{outputChoices.map(renderCompareOption)}</optgroup>
                            )}
                        </select>
                    </label>
                    <Tooltip
                        content={
                            compareValidation.ok
                                ? 'Open comparison in the larger Results panel'
                                : (compareValidation.reason ?? 'Choose two results')
                        }
                        position="top"
                        stretch
                    >
                        <button
                            type="button"
                            className={`nuke-notebook-workbench-inspector-button nuke-notebook-workbench-inspector-compare-button${compareValidation.ok ? '' : ' nuke-notebook-workbench-inspector-disabled'}`}
                            aria-disabled={compareValidation.ok ? undefined : 'true'}
                            onClick={() => {
                                if (compareValidation.ok) {
                                    void handleCompare();
                                }
                            }}
                        >
                            Compare
                        </button>
                    </Tooltip>
                    {!compareValidation.ok && compareValidation.reason && (
                        <p className="nuke-notebook-workbench-inspector-compare-hint">{compareValidation.reason}</p>
                    )}
                    <p className="nuke-notebook-workbench-inspector-compare-note">Compare opens the larger Results panel.</p>
                </section>
            ) : pins.length > 0 ? (
                <p className="nuke-notebook-workbench-inspector-compare-hint">
                    Pin another result or keep a current output to compare two results.
                </p>
            ) : null}
            {feedback && (
                <p className="nuke-notebook-workbench-inspector-feedback" role="status" aria-live="polite">
                    {feedback}
                </p>
            )}
        </div>
    );

    const variableSnapshotAnnouncement = variableSnapshot ? formatVariableSnapshotAnnouncement(variableSnapshot) : '';

    return (
        <div className={`nuke-notebook-workbench-inspector-content nuke-notebook-workbench-inspector-mode-${layoutMode}`}>
            <div className="nuke-notebook-workbench-inspector-sr-only" role="status" aria-live="polite" aria-atomic="true">
                {variableSnapshotAnnouncement}
            </div>
            <header className="nuke-notebook-workbench-pane-header nuke-notebook-workbench-inspector-header">
                <div
                    ref={tabListRef}
                    className="nuke-notebook-workbench-inspector-tabs"
                    role="tablist"
                    aria-label="Notebook inspector"
                    onKeyDown={handleTabListKeyDown}
                >
                    <button
                        type="button"
                        role="tab"
                        id={sessionTabId}
                        className={`nuke-notebook-workbench-inspector-tab${tab === 'session' ? ' nuke-notebook-workbench-inspector-tab-active' : ''}`}
                        aria-selected={tab === 'session'}
                        aria-controls={tab === 'session' ? sessionPanelId : undefined}
                        tabIndex={tab === 'session' ? 0 : -1}
                        onClick={() => context.setActiveInspectorTab('session')}
                    >
                        Session
                    </button>
                    <button
                        type="button"
                        role="tab"
                        id={pinsTabId}
                        className={`nuke-notebook-workbench-inspector-tab${tab === 'pins' ? ' nuke-notebook-workbench-inspector-tab-active' : ''}`}
                        aria-selected={tab === 'pins'}
                        aria-controls={tab === 'pins' ? pinsPanelId : undefined}
                        tabIndex={tab === 'pins' ? 0 : -1}
                        onClick={() => context.setActiveInspectorTab('pins')}
                    >
                        Pins · {pins.length}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        id={variablesTabId}
                        className={`nuke-notebook-workbench-inspector-tab${tab === 'variables' ? ' nuke-notebook-workbench-inspector-tab-active' : ''}`}
                        aria-selected={tab === 'variables'}
                        aria-controls={tab === 'variables' ? variablesPanelId : undefined}
                        tabIndex={tab === 'variables' ? 0 : -1}
                        onClick={() => context.setActiveInspectorTab('variables')}
                    >
                        Variables
                    </button>
                </div>
                <Tooltip content="Close inspector" position="bottom">
                    <button
                        type="button"
                        className="nuke-notebook-workbench-pane-icon-button"
                        aria-label="Close inspector"
                        onClick={onClose}
                    >
                        <span className="codicon codicon-close" aria-hidden="true" />
                    </button>
                </Tooltip>
            </header>
            <div className="nuke-notebook-workbench-pane-scroll nuke-notebook-workbench-inspector-body">
                {safeModelDisposed(model) ? (
                    <p className="nuke-notebook-workbench-inspector-empty">This notebook is no longer open.</p>
                ) : tab === 'pins' ? (
                    renderPinsTab()
                ) : tab === 'variables' ? (
                    renderVariablesTab()
                ) : (
                    renderSessionTab()
                )}
            </div>
        </div>
    );
};

export const NotebookWorkbenchInspectorPane = React.memo(NotebookWorkbenchInspectorPaneView);

function resultKindIcon(projection: ResultOutputProjection): string {
    switch (projection.kind) {
        case 'chart':
            return projection.chart.heatmap && projection.chart.traces.length === 0 ? 'codicon-symbol-color' : 'codicon-graph-line';
        case 'table':
            return 'codicon-table';
        case 'image':
            return 'codicon-file-media';
        case 'animation':
            return 'codicon-play-circle';
        case 'plotly':
            return projection.figure.is3d ? 'codicon-globe' : 'codicon-graph-line';
        case 'mesh':
            return 'codicon-globe';
        case 'widget':
            return 'codicon-debug-disconnect';
        case 'json':
            return 'codicon-json';
        case 'placeholder':
            return 'codicon-warning';
        default:
            return 'codicon-output';
    }
}
