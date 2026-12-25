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
 * Embedded Workbench notebook outline pane.
 *
 * Renders numbered sections from the live notebook model, hides code rows
 * until revealed or filtered, follows selection and passive scroll, keeps
 * Escape-to-clear filter behavior before the shell closes the sheet, exposes
 * Run Section with live-handle revalidation and shows read-only declared
 * inputs only when validated recipe provenance is present.
 *
 * @module nuke-notebook/browser/workbench/outline
 */

import * as React from '@theia/core/shared/react';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import type { NavigationCellLike } from '../../ux/notebook-outline-navigation';
import {
    OUTLINE_INSERT_COMMANDS,
    buildEmbeddedOutlineModel,
    outlineAnnouncement,
    parseNotebookInputsMetadata,
    revalidateSectionHandles
} from './notebook-workbench-outline-model';
import type { EmbeddedOutlineRow, NotebookInputItem } from './notebook-workbench-outline-model';
import './notebook-workbench-outline.css';

export interface NotebookWorkbenchOutlinePaneProps {
    readonly context: NotebookWorkbenchContext;
    readonly onClose: () => void;
    readonly layoutMode: 'hidden' | 'inline' | 'sheet';
    /** Defer rendering the full row list until after the first shell paint. */
    readonly deferRows?: boolean;
    /** Native execution availability; Run Section is hidden and refused when false. */
    readonly nativeExecutionEnabled?: boolean;
}

function safeDocumentKey(context: NotebookWorkbenchContext, model: { readonly uri?: { toString(): string } } | undefined): string {
    if (!model) {
        return '';
    }
    let identity = '';
    try {
        const readDocumentKey = (context as unknown as { getDocumentKey?: () => string | undefined }).getDocumentKey;
        const value = typeof readDocumentKey === 'function' ? readDocumentKey.call(context) : undefined;
        if (typeof value === 'string' && value.length > 0) {
            identity = value;
        }
    } catch {
        identity = '';
    }
    let uri = '';
    try {
        uri = model.uri?.toString?.() ?? '';
    } catch {
        uri = '';
    }
    return `${uri}#${identity}`;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
    const navigatorLike =
        typeof navigator !== 'undefined' ? (navigator as { clipboard?: { writeText?: (value: string) => Promise<void> } }) : undefined;
    if (navigatorLike?.clipboard && typeof navigatorLike.clipboard.writeText === 'function') {
        try {
            await navigatorLike.clipboard.writeText(text);
            return true;
        } catch {
            // fall through to the legacy copy path
        }
    }
    if (typeof document === 'undefined') {
        return false;
    }
    try {
        if (typeof document.execCommand !== 'function') {
            return false;
        }
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.top = '0';
        area.style.left = '-9999px';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.focus();
        area.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(area);
        return copied;
    } catch {
        return false;
    }
}

interface CellElementLike {
    readonly handle: number;
}

function readCellHandle(cell: CellElementLike): number {
    return cell.handle;
}

interface OutlineRowItemProps {
    readonly row: EmbeddedOutlineRow;
    readonly roving: boolean;
    readonly onSelectRow: (row: EmbeddedOutlineRow) => void;
    readonly onToggleCollapse: (key: string) => void;
    readonly onFocusRow: (key: string) => void;
    readonly registerRow: (key: string, element: HTMLButtonElement | null) => void;
}

function areOutlineRowItemsEqual(prev: OutlineRowItemProps, next: OutlineRowItemProps): boolean {
    if (prev === next) {
        return true;
    }
    if (
        prev.roving !== next.roving ||
        prev.onSelectRow !== next.onSelectRow ||
        prev.onToggleCollapse !== next.onToggleCollapse ||
        prev.onFocusRow !== next.onFocusRow ||
        prev.registerRow !== next.registerRow
    ) {
        return false;
    }
    const a = prev.row;
    const b = next.row;
    return (
        a === b ||
        (a.key === b.key &&
            a.kind === b.kind &&
            a.level === b.level &&
            a.depth === b.depth &&
            a.title === b.title &&
            a.cellHandle === b.cellHandle &&
            a.cellIndex === b.cellIndex &&
            a.indexLabel === b.indexLabel &&
            a.hasChildren === b.hasChildren &&
            a.collapsed === b.collapsed &&
            a.state === b.state &&
            a.badgeTone === b.badgeTone &&
            a.badgeLabel === b.badgeLabel &&
            a.isCurrent === b.isCurrent &&
            a.isRunTarget === b.isRunTarget &&
            a.matching === b.matching)
    );
}

interface CachedOutlineRowElement {
    readonly signature: readonly unknown[];
    readonly element: React.ReactElement;
}

function sameOutlineRowSignature(previous: readonly unknown[], next: readonly unknown[]): boolean {
    if (previous.length !== next.length) {
        return false;
    }
    for (let index = 0; index < previous.length; index++) {
        if (!Object.is(previous[index], next[index])) {
            return false;
        }
    }
    return true;
}

const OutlineRowItem = React.memo(function OutlineRowItem({
    row,
    roving,
    onSelectRow,
    onToggleCollapse,
    onFocusRow,
    registerRow
}: OutlineRowItemProps) {
    const current = row.isCurrent;
    const runTarget = row.isRunTarget;
    const roleDescription =
        current && runTarget
            ? 'Section in view; Run Section target'
            : runTarget
              ? 'Run Section target'
              : current
                ? 'Section in view'
                : undefined;
    const roleMarker =
        runTarget && !current ? (
            <Tooltip content="Run Section target" position="left">
                <span className="nuke-notebook-workbench-outline-run-target-marker" role="img" aria-label="Run Section target">
                    <span className="codicon codicon-run" aria-hidden="true" />
                </span>
            </Tooltip>
        ) : current && !runTarget ? (
            <Tooltip content="Section in view" position="left">
                <span className="nuke-notebook-workbench-outline-viewing-marker" role="img" aria-label="Section in view">
                    <span className="codicon codicon-eye" aria-hidden="true" />
                </span>
            </Tooltip>
        ) : null;
    const markerInLeadingSlot = !!roleMarker && row.kind === 'heading' && !row.hasChildren;
    return (
        <li key={row.key} className="nuke-notebook-workbench-outline-item" data-outline-key={row.key}>
            <div
                className={`nuke-notebook-workbench-outline-row-wrap${current ? ' nuke-notebook-workbench-outline-current' : ''}${runTarget ? ' nuke-notebook-workbench-outline-run-target' : ''}${row.depth > 0 ? ' nuke-notebook-workbench-outline-nested' : ''}`}
                style={{ paddingLeft: `${12 + row.depth * 14}px` }}
            >
                {row.kind === 'heading' && row.hasChildren ? (
                    <button
                        type="button"
                        className="nuke-notebook-workbench-outline-disclosure"
                        aria-expanded={!row.collapsed}
                        aria-label={`${row.collapsed ? 'Expand' : 'Collapse'} section ${row.title}`}
                        onClick={() => onToggleCollapse(row.key)}
                    >
                        <span
                            className={`codicon ${row.collapsed ? 'codicon-chevron-right' : 'codicon-chevron-down'}`}
                            aria-hidden="true"
                        />
                    </button>
                ) : markerInLeadingSlot ? (
                    <span className="nuke-notebook-workbench-outline-leading-marker">{roleMarker}</span>
                ) : row.kind === 'heading' ? (
                    <span className="nuke-notebook-workbench-outline-disclosure-spacer" aria-hidden="true" />
                ) : null}
                <button
                    type="button"
                    ref={(element) => registerRow(row.key, element)}
                    className="nuke-notebook-workbench-outline-row"
                    aria-current={current ? 'true' : undefined}
                    aria-description={roleDescription}
                    tabIndex={roving ? 0 : -1}
                    onFocus={() => onFocusRow(row.key)}
                    onClick={() => onSelectRow(row)}
                >
                    {row.kind === 'heading' ? (
                        <span className="nuke-notebook-workbench-outline-index">{row.indexLabel}</span>
                    ) : (
                        <span className="codicon codicon-code nuke-notebook-workbench-outline-kind-icon" aria-hidden="true" />
                    )}
                    <span className="nuke-notebook-workbench-outline-row-title">{row.title}</span>
                    {!markerInLeadingSlot && roleMarker}
                    {row.badgeTone && row.badgeLabel && (
                        <Tooltip content={row.badgeLabel} position="left">
                            <span
                                className={`nuke-notebook-workbench-outline-badge nuke-notebook-workbench-outline-badge-${row.badgeTone}`}
                                role="img"
                                aria-label={row.badgeLabel}
                            />
                        </Tooltip>
                    )}
                </button>
            </div>
        </li>
    );
}, areOutlineRowItemsEqual);

const NotebookWorkbenchOutlinePaneView: React.FC<NotebookWorkbenchOutlinePaneProps> = ({
    context,
    onClose,
    layoutMode,
    deferRows = false,
    nativeExecutionEnabled = true
}) => {
    const [contentVersion, bumpContent] = React.useReducer((value: number) => value + 1, 0);
    const [, bumpSelection] = React.useReducer((value: number) => value + 1, 0);
    const model = context.model;
    const editorNode = context.editorNode;
    const [rowsReady, setRowsReady] = React.useState<boolean>(() => !deferRows);
    React.useEffect(() => {
        if (rowsReady) {
            return undefined;
        }
        let cancelled = false;
        let firstFrame: number | undefined;
        let secondFrame: number | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const enable = (): void => {
            if (!cancelled) {
                setRowsReady(true);
            }
        };
        if (typeof requestAnimationFrame === 'function') {
            firstFrame = requestAnimationFrame(() => {
                firstFrame = undefined;
                secondFrame = requestAnimationFrame(() => {
                    secondFrame = undefined;
                    enable();
                });
            });
        } else {
            timer = setTimeout(enable, 0);
        }
        return () => {
            cancelled = true;
            if (firstFrame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(firstFrame);
            }
            if (secondFrame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(secondFrame);
            }
            if (timer !== undefined) {
                clearTimeout(timer);
            }
        };
    }, [rowsReady]);
    const [filterOpen, setFilterOpen] = React.useState(false);
    const [filter, setFilter] = React.useState('');
    const [collapsedKeys, setCollapsedKeys] = React.useState<Set<string>>(() => new Set());
    const [scrollSpyHandle, setScrollSpyHandle] = React.useState<number | undefined>(undefined);
    const [scrollSpyActive, setScrollSpyActive] = React.useState(false);
    const [editorFocused, setEditorFocused] = React.useState(false);
    const [preferredKey, setPreferredKey] = React.useState<string | undefined>(undefined);
    const [activeRowKey, setActiveRowKey] = React.useState<string | undefined>(undefined);
    const [copyFeedback, setCopyFeedback] = React.useState<string | undefined>(undefined);

    const filterInputRef = React.useRef<HTMLInputElement>(null);
    const navRef = React.useRef<HTMLElement>(null);
    const rowRefs = React.useRef<Map<string, HTMLButtonElement>>(new Map());
    const outlineRowElements = React.useRef<Map<string, CachedOutlineRowElement>>(new Map());
    const preferredRef = React.useRef<{ readonly key: string; readonly handle: number } | undefined>(undefined);
    const selectedHandleRef = React.useRef<number | undefined>(undefined);
    const editorFocusedRef = React.useRef(false);
    const lastSelectedHandleRef = React.useRef<number | undefined>(undefined);
    const lastModelRef = React.useRef<unknown>(undefined);
    const copyFeedbackTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const selectedHandle = typeof context.viewModel?.selectedCell?.handle === 'number' ? context.viewModel.selectedCell.handle : undefined;
    selectedHandleRef.current = selectedHandle;
    editorFocusedRef.current = editorFocused;
    const renderedSelectedHandleRef = React.useRef<number | undefined>(selectedHandle);
    renderedSelectedHandleRef.current = selectedHandle;

    // Subscribe to live model, selection, output, session, execution and trust changes.
    React.useEffect(() => {
        let disposed = false;
        let contentFrame: number | undefined;
        let selectionFrame: number | undefined;
        const scheduleContent = (): void => {
            if (disposed || contentFrame !== undefined) {
                return;
            }
            if (typeof requestAnimationFrame === 'function') {
                contentFrame = requestAnimationFrame(() => {
                    contentFrame = undefined;
                    if (!disposed) {
                        bumpContent();
                    }
                });
            } else {
                bumpContent();
            }
        };
        const scheduleSelection = (): void => {
            if (disposed || selectionFrame !== undefined) {
                return;
            }
            if (typeof requestAnimationFrame === 'function') {
                selectionFrame = requestAnimationFrame(() => {
                    selectionFrame = undefined;
                    if (disposed) {
                        return;
                    }
                    const nextHandle =
                        typeof context.viewModel?.selectedCell?.handle === 'number' ? context.viewModel.selectedCell.handle : undefined;
                    if (nextHandle !== renderedSelectedHandleRef.current) {
                        bumpSelection();
                    }
                });
            } else {
                bumpSelection();
            }
        };
        const onSelectionChanged = (): void => {
            const nextHandle =
                typeof context.viewModel?.selectedCell?.handle === 'number' ? context.viewModel.selectedCell.handle : undefined;
            if (nextHandle !== renderedSelectedHandleRef.current) {
                scheduleSelection();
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
            tryKeep(() => liveModel.onDidChangeContent?.(scheduleContent));
            tryKeep(() => liveModel.onContentChanged?.(scheduleContent));
            tryKeep(() => liveModel.onDidDispose?.(scheduleContent));
        }
        tryKeep(() => context.viewModel?.onDidChangeSelectedCell?.(onSelectionChanged));
        tryKeep(() => context.onDidChangeOutputs?.(scheduleContent));
        tryKeep(() => context.resultsService?.onDidChange?.(scheduleContent));
        tryKeep(() => context.sessionService?.onDidChangeSessions?.(scheduleContent));
        tryKeep(() => context.executionStateService?.onDidChangeExecution?.(scheduleContent));
        tryKeep(() => context.kernelService?.onDidChangeSelectedKernel?.(scheduleContent));
        tryKeep(() => context.trustService?.onDidChangeWorkspaceTrust?.(() => scheduleContent()));
        return () => {
            disposed = true;
            if (contentFrame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(contentFrame);
                contentFrame = undefined;
            }
            if (selectionFrame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(selectionFrame);
                selectionFrame = undefined;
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

    React.useEffect(() => {
        if (filterOpen) {
            filterInputRef.current?.focus();
        }
    }, [filterOpen]);

    React.useEffect(() => {
        if (lastModelRef.current !== model) {
            lastModelRef.current = model;
            preferredRef.current = undefined;
            setPreferredKey(undefined);
            setActiveRowKey(undefined);
            setScrollSpyActive(false);
            setScrollSpyHandle(undefined);
        }
    }, [model]);

    React.useEffect(() => {
        const previous = lastSelectedHandleRef.current;
        lastSelectedHandleRef.current = selectedHandle;
        if (previous === selectedHandle) {
            return;
        }
        if (preferredRef.current && preferredRef.current.handle !== selectedHandle) {
            preferredRef.current = undefined;
            setPreferredKey(undefined);
        }
        if (selectedHandle !== undefined) {
            setScrollSpyActive(false);
        }
    }, [selectedHandle]);

    React.useEffect(
        () => () => {
            if (copyFeedbackTimer.current !== undefined) {
                clearTimeout(copyFeedbackTimer.current);
            }
        },
        []
    );

    // Passive scroll-spy and editor focus tracking. Keeps selection-driven
    // sections while the user is typing in Monaco; follows visible sections on
    // passive scrolling with one rAF-coalesced read per burst.
    React.useEffect(() => {
        if (!editorNode || typeof editorNode.addEventListener !== 'function') {
            return undefined;
        }
        let disposed = false;
        let spyFrame: number | undefined;
        const insideEditorViewport = (target: EventTarget | null): boolean => {
            if (!target || typeof (target as Element).closest !== 'function') {
                return false;
            }
            const element = target as Element;
            if (element.closest('.nuke-notebook-workbench-pane')) {
                return false;
            }
            return !!element.closest('.theia-notebook-viewport');
        };
        const computeVisible = (): void => {
            spyFrame = undefined;
            if (disposed || editorFocusedRef.current) {
                return;
            }
            const container = editorNode.querySelector('.theia-notebook-scroll-container') as HTMLElement | null;
            const viewportRect = container?.getBoundingClientRect();
            const top = viewportRect ? viewportRect.top : 0;
            const height = viewportRect && viewportRect.height > 0 ? viewportRect.height : 1;
            const bottomLimit = top + height;
            const referenceY = top + Math.min(56, Math.max(8, height * 0.2));
            const cellNodes = Array.from(editorNode.querySelectorAll<HTMLElement>('.theia-notebook-cell[data-cell-handle]'));
            let low = 0;
            let high = cellNodes.length;
            while (low < high) {
                const mid = (low + high) >>> 1;
                const rect = cellNodes[mid].getBoundingClientRect();
                if (rect.bottom <= top) {
                    low = mid + 1;
                } else {
                    high = mid;
                }
            }
            let chosen: number | undefined;
            let chosenTop = Number.NEGATIVE_INFINITY;
            let firstVisible: number | undefined;
            for (let index = low; index < cellNodes.length; index++) {
                const cellNode = cellNodes[index];
                const rect = cellNode.getBoundingClientRect();
                if (rect.top > bottomLimit) {
                    break;
                }
                if (rect.height <= 0) {
                    continue;
                }
                const handle = Number(cellNode.getAttribute('data-cell-handle'));
                if (!Number.isFinite(handle)) {
                    continue;
                }
                if (rect.bottom <= top) {
                    continue;
                }
                if (firstVisible === undefined) {
                    firstVisible = handle;
                }
                if (rect.top <= referenceY && rect.top > chosenTop) {
                    chosenTop = rect.top;
                    chosen = handle;
                }
            }
            const visible = chosen ?? firstVisible;
            if (visible === undefined) {
                return;
            }
            setScrollSpyHandle(visible);
            setScrollSpyActive(true);
            if (selectedHandleRef.current === undefined || visible !== selectedHandleRef.current) {
                if (preferredRef.current) {
                    preferredRef.current = undefined;
                    setPreferredKey(undefined);
                }
            }
        };
        const onScroll = (): void => {
            if (disposed || editorFocusedRef.current || spyFrame !== undefined) {
                return;
            }
            if (typeof requestAnimationFrame === 'function') {
                spyFrame = requestAnimationFrame(computeVisible);
            } else {
                computeVisible();
            }
        };
        const onFocusIn = (event: FocusEvent): void => {
            if (insideEditorViewport(event.target)) {
                setEditorFocused(true);
                setScrollSpyActive(false);
            }
        };
        const onFocusOut = (event: FocusEvent): void => {
            if (!insideEditorViewport(event.relatedTarget)) {
                setEditorFocused(false);
            }
        };
        editorNode.addEventListener('scroll', onScroll, true);
        editorNode.addEventListener('focusin', onFocusIn, true);
        editorNode.addEventListener('focusout', onFocusOut, true);
        return () => {
            disposed = true;
            editorNode.removeEventListener('scroll', onScroll, true);
            editorNode.removeEventListener('focusin', onFocusIn, true);
            editorNode.removeEventListener('focusout', onFocusOut, true);
            if (spyFrame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(spyFrame);
            }
        };
    }, [editorNode]);

    const cells = React.useMemo(
        () => (model && Array.isArray(model.cells) ? (model.cells as unknown as NavigationCellLike[]) : []),
        [model]
    );

    const sessionState = React.useMemo(() => {
        if (!model || !context.sessionService) {
            return undefined;
        }
        try {
            const state = context.sessionService.getSessionState(model.uri);
            if (!state) {
                return undefined;
            }
            return {
                activeCellHandles: state.activeCellHandles,
                queuedCellHandles: state.queuedCellHandles
            };
        } catch {
            return undefined;
        }
    }, [context, model, contentVersion]);

    const inputs = React.useMemo<NotebookInputItem[]>(() => {
        if (!model) {
            return [];
        }
        try {
            return parseNotebookInputsMetadata(model.metadata);
        } catch {
            return [];
        }
    }, [model, contentVersion]);

    const documentKey = safeDocumentKey(context, model);
    const sectionUnavailableReason = !context.sessionService
        ? 'A notebook session service is unavailable.'
        : model?.readOnly
          ? 'This notebook is read-only.'
          : undefined;
    const outline = React.useMemo(
        () =>
            buildEmbeddedOutlineModel({
                documentKey,
                cells,
                ...(sessionState ? { sessionState } : {}),
                ...(selectedHandle !== undefined ? { selectedHandle } : {}),
                ...(scrollSpyHandle !== undefined ? { visibleHandle: scrollSpyHandle } : {}),
                preferSelected: !scrollSpyActive || editorFocused,
                ...(preferredKey ? { preferredKey } : {}),
                filter,
                showCode: false,
                collapsedKeys,
                inputs,
                runSectionAvailable: nativeExecutionEnabled,
                ...(sectionUnavailableReason ? { sectionUnavailableReason } : {})
            }),
        [
            documentKey,
            cells,
            sessionState,
            selectedHandle,
            scrollSpyHandle,
            scrollSpyActive,
            editorFocused,
            preferredKey,
            filter,
            collapsedKeys,
            inputs,
            sectionUnavailableReason,
            nativeExecutionEnabled,
            contentVersion
        ]
    );
    const announcement = outlineAnnouncement(outline);
    const currentKey = outline.currentKey;
    const rovingRowKey =
        activeRowKey && outline.rows.some((row) => row.key === activeRowKey) ? activeRowKey : (outline.currentKey ?? outline.rows[0]?.key);
    const currentRow = outline.rows.find((row) => row.key === outline.currentKey);
    const viewingTitle = currentRow?.title;
    const runTargetDiffers =
        outline.runTargetKey !== undefined && outline.currentKey !== undefined && outline.runTargetKey !== outline.currentKey;
    const runSectionTooltip =
        outline.sectionAction?.disabledReason ??
        (outline.sectionAction?.scope === 'section'
            ? runTargetDiffers
                ? `Run selected section: ${outline.sectionAction.headingTitle ?? 'Heading'}. Run Section uses the selected cell's section, not the section in view${viewingTitle ? ` (${viewingTitle})` : ''}.`
                : `Run selected section: ${outline.sectionAction.headingTitle ?? 'Heading'}`
            : 'Run the selected cell');
    const runSectionDescription =
        outline.sectionAction && !outline.sectionAction.disabledReason
            ? outline.sectionAction.scope === 'section'
                ? runTargetDiffers
                    ? `Runs selected section ${outline.sectionAction.headingTitle ?? 'Heading'}, not the section in view${viewingTitle ? ` (${viewingTitle})` : ''}.`
                    : `Runs selected section ${outline.sectionAction.headingTitle ?? 'Heading'}.`
                : 'Runs the selected cell.'
            : undefined;

    React.useEffect(() => {
        if (!currentKey || !rowsReady) {
            return undefined;
        }
        let firstFrame: number | undefined;
        let secondFrame: number | undefined;
        const run = (): void => {
            const nav = navRef.current;
            const row = rowRefs.current.get(currentKey);
            if (!nav || !row || typeof nav.getBoundingClientRect !== 'function' || typeof row.getBoundingClientRect !== 'function') {
                return;
            }
            const navRect = nav.getBoundingClientRect();
            const rowRect = row.getBoundingClientRect();
            const margin = 6;
            if (rowRect.top < navRect.top + margin) {
                nav.scrollTop -= navRect.top + margin - rowRect.top;
            } else if (rowRect.bottom > navRect.bottom - margin) {
                nav.scrollTop += rowRect.bottom - navRect.bottom + margin;
            }
        };
        if (typeof requestAnimationFrame === 'function') {
            firstFrame = requestAnimationFrame(() => {
                firstFrame = undefined;
                secondFrame = requestAnimationFrame(() => {
                    secondFrame = undefined;
                    run();
                });
            });
        } else {
            run();
        }
        return () => {
            if (firstFrame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(firstFrame);
            }
            if (secondFrame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(secondFrame);
            }
        };
    }, [currentKey, filterOpen, filter, rowsReady]);

    const toggleFilter = (): void => {
        setFilterOpen((open) => {
            if (open) {
                setFilter('');
            }
            return !open;
        });
    };

    const toggleCollapse = React.useCallback((key: string): void => {
        setCollapsedKeys((previous) => {
            const next = new Set(previous);
            if (next.has(key)) {
                next.delete(key);
            } else {
                next.add(key);
            }
            return next;
        });
    }, []);

    const notify = React.useCallback(
        (message: string, kind: 'info' | 'warning' = 'info'): void => {
            try {
                context.notify(message, kind);
            } catch {
                // Message service may be absent in tests or after disposal.
            }
        },
        [context]
    );

    const handleRowClick = React.useCallback(
        (row: EmbeddedOutlineRow): void => {
            if (!model) {
                return;
            }
            setActiveRowKey(row.key);
            let revealed = false;
            try {
                revealed = context.revealCell(row.cellHandle);
            } catch {
                revealed = false;
            }
            if (!revealed) {
                notify('The selected outline item is no longer available.', 'info');
                return;
            }
            preferredRef.current = { key: row.key, handle: row.cellHandle };
            setPreferredKey(row.key);
            setScrollSpyActive(false);
        },
        [context, model, notify]
    );

    const handleRowFocus = React.useCallback((key: string): void => {
        setActiveRowKey(key);
    }, []);

    const registerRow = React.useCallback((key: string, element: HTMLButtonElement | null): void => {
        if (element) {
            rowRefs.current.set(key, element);
        } else {
            rowRefs.current.delete(key);
        }
    }, []);

    const jumpToCell = (handle: number | undefined): void => {
        if (handle === undefined) {
            return;
        }
        let revealed = false;
        try {
            revealed = context.revealCell(handle);
        } catch {
            revealed = false;
        }
        if (!revealed) {
            notify('The cell is no longer available.', 'info');
        }
    };

    const rowElements = React.useMemo<readonly React.ReactElement[]>(() => {
        if (!rowsReady || outline.rows.length === 0) {
            return [];
        }
        const cache = outlineRowElements.current;
        const activeKeys = new Set<string>();
        const elements = outline.rows.map((row) => {
            activeKeys.add(row.key);
            const roving = row.key === rovingRowKey;
            const signature: readonly unknown[] = [
                handleRowClick,
                toggleCollapse,
                handleRowFocus,
                registerRow,
                roving,
                row.key,
                row.kind,
                row.level,
                row.depth,
                row.title,
                row.cellHandle,
                row.cellIndex,
                row.indexLabel,
                row.hasChildren,
                row.collapsed,
                row.state,
                row.badgeTone,
                row.badgeLabel,
                row.isCurrent,
                row.isRunTarget,
                row.matching
            ];
            const cached = cache.get(row.key);
            if (cached && sameOutlineRowSignature(cached.signature, signature)) {
                return cached.element;
            }
            const element = (
                <OutlineRowItem
                    key={row.key}
                    row={row}
                    roving={roving}
                    onSelectRow={handleRowClick}
                    onToggleCollapse={toggleCollapse}
                    onFocusRow={handleRowFocus}
                    registerRow={registerRow}
                />
            );
            cache.set(row.key, { signature, element });
            return element;
        });
        if (cache.size > activeKeys.size) {
            for (const key of cache.keys()) {
                if (!activeKeys.has(key)) {
                    cache.delete(key);
                }
            }
        }
        return elements;
    }, [rowsReady, outline.rows, rovingRowKey, handleRowClick, toggleCollapse, handleRowFocus, registerRow]);

    const runSection = async (): Promise<void> => {
        if (!nativeExecutionEnabled) {
            notify('Native notebook execution is unavailable in this profile.', 'info');
            return;
        }
        const action = outline.sectionAction;
        const liveModel = context.model;
        if (!action || !action.enabled || action.handles.length === 0) {
            return;
        }
        if (!liveModel) {
            notify('The notebook is no longer open.', 'warning');
            return;
        }
        if (liveModel !== model) {
            notify('The notebook changed before the section could run. Review the outline and try again.', 'warning');
            return;
        }
        const liveCells = Array.isArray(liveModel.cells) ? (liveModel.cells as unknown as CellElementLike[]) : [];
        const revalidated = revalidateSectionHandles(
            action.handles,
            liveCells.map((cell) => readCellHandle(cell))
        );
        if (!revalidated.ok) {
            notify('The notebook changed before the section could run. Review the outline and try again.', 'warning');
            return;
        }
        const session = context.sessionService;
        if (!session) {
            notify('A notebook session service is unavailable.', 'warning');
            return;
        }
        try {
            await session.executeCellsFromKernel(liveModel.uri, revalidated.handles);
        } catch {
            notify('The notebook section could not be run.', 'warning');
        }
    };

    const insertCell = async (kind: 'code' | 'markdown'): Promise<void> => {
        const liveModel = context.model;
        if (!liveModel) {
            return;
        }
        if (liveModel.readOnly) {
            notify('This notebook is read-only.', 'info');
            return;
        }
        const commandId = OUTLINE_INSERT_COMMANDS[kind];
        const registry = context.commandRegistry;
        if (!registry || typeof registry.getCommand !== 'function' || !registry.getCommand(commandId)) {
            notify(
                kind === 'code' ? 'Add Code Cell is unavailable in this build.' : 'Add Markdown Cell is unavailable in this build.',
                'warning'
            );
            return;
        }
        try {
            if (typeof registry.isEnabled === 'function' && registry.isEnabled(commandId, liveModel) === false) {
                notify('This notebook is read-only.', 'info');
                return;
            }
            await registry.executeCommand(commandId, liveModel);
        } catch {
            notify(kind === 'code' ? 'Could not add a code cell.' : 'Could not add a Markdown cell.', 'warning');
        }
    };

    const reportInputFeedback = (message: string): void => {
        if (copyFeedbackTimer.current !== undefined) {
            clearTimeout(copyFeedbackTimer.current);
        }
        setCopyFeedback(message);
        copyFeedbackTimer.current = setTimeout(() => {
            copyFeedbackTimer.current = undefined;
            setCopyFeedback(undefined);
        }, 2500);
    };

    const copyInputPath = async (path: string): Promise<void> => {
        const ok = await copyTextToClipboard(path);
        reportInputFeedback(ok ? `Copied ${path}` : 'Could not copy the relative path.');
        if (!ok) {
            notify('Could not copy the relative path.', 'warning');
        }
    };

    const openInputInVisualizer = async (item: NotebookInputItem): Promise<void> => {
        if (!item.path) {
            return;
        }
        let result: { readonly ok: boolean; readonly message: string };
        try {
            result = await context.openNotebookArtifact(item.path);
        } catch {
            result = { ok: false, message: 'The workspace artifact could not be opened in Nuke Visualizer.' };
        }
        reportInputFeedback(result.message);
        if (!result.ok) {
            notify(result.message, 'warning');
        }
    };

    let canOpenInputsInVisualizer = false;
    try {
        canOpenInputsInVisualizer = context.canOpenNotebookArtifact?.() === true;
    } catch {
        canOpenInputsInVisualizer = false;
    }

    const handleListKeyDown = (event: React.KeyboardEvent<HTMLUListElement>): void => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
            return;
        }
        const target = event.target as HTMLElement | null;
        if (!target || typeof target.closest !== 'function' || !target.closest('.nuke-notebook-workbench-outline-row')) {
            return;
        }
        const nav = navRef.current;
        if (!nav) {
            return;
        }
        const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>('button.nuke-notebook-workbench-outline-row'));
        if (buttons.length === 0) {
            return;
        }
        const current = buttons.indexOf(target as HTMLButtonElement);
        if (current < 0) {
            return;
        }
        let nextIndex = current;
        if (event.key === 'ArrowDown') {
            nextIndex = Math.min(buttons.length - 1, current + 1);
        } else if (event.key === 'ArrowUp') {
            nextIndex = Math.max(0, current - 1);
        } else if (event.key === 'Home') {
            nextIndex = 0;
        } else {
            nextIndex = buttons.length - 1;
        }
        event.preventDefault();
        buttons[nextIndex]?.focus();
    };

    const renderInsertionState = (): React.ReactNode => {
        const readOnly = !!model?.readOnly;
        const reason = readOnly ? 'This notebook is read-only.' : undefined;
        const commandState = (kind: 'code' | 'markdown'): { readonly enabled: boolean; readonly reason?: string } => {
            if (readOnly) {
                return { enabled: false, reason: reason ?? 'This notebook is read-only.' };
            }
            const registry = context.commandRegistry;
            const commandId = OUTLINE_INSERT_COMMANDS[kind];
            let registered = false;
            try {
                registered = !!registry && typeof registry.getCommand === 'function' && !!registry.getCommand(commandId);
            } catch {
                registered = false;
            }
            if (!registered) {
                return {
                    enabled: false,
                    reason:
                        kind === 'code' ? 'Add Code Cell is unavailable in this build.' : 'Add Markdown Cell is unavailable in this build.'
                };
            }
            return { enabled: true };
        };
        const code = commandState('code');
        const markdown = commandState('markdown');
        return (
            <div className="nuke-notebook-workbench-outline-empty" role="note">
                <p className="nuke-notebook-workbench-outline-empty-title">This notebook has no cells yet.</p>
                <p className="nuke-notebook-workbench-outline-empty-hint">Add a cell to start building the notebook.</p>
                <div className="nuke-notebook-workbench-outline-empty-actions">
                    <Tooltip content={code.reason ?? 'Add a code cell'} position="top">
                        <button
                            type="button"
                            className="nuke-notebook-workbench-outline-empty-button"
                            aria-disabled={code.enabled ? undefined : 'true'}
                            onClick={() => {
                                if (code.enabled) {
                                    void insertCell('code');
                                }
                            }}
                        >
                            <span className="codicon codicon-plus" aria-hidden="true" />
                            Add Code Cell
                        </button>
                    </Tooltip>
                    <Tooltip content={markdown.reason ?? 'Add a Markdown cell'} position="top">
                        <button
                            type="button"
                            className="nuke-notebook-workbench-outline-empty-button"
                            aria-disabled={markdown.enabled ? undefined : 'true'}
                            onClick={() => {
                                if (markdown.enabled) {
                                    void insertCell('markdown');
                                }
                            }}
                        >
                            <span className="codicon codicon-plus" aria-hidden="true" />
                            Add Markdown Cell
                        </button>
                    </Tooltip>
                </div>
            </div>
        );
    };

    const showFilterToggle = outline.hasCells;
    const canFilter = outline.hasCells;
    const navLabel = outline.documentTitle ? `Sections in ${outline.documentTitle}` : 'Notebook sections';

    return (
        <div className={`nuke-notebook-workbench-outline-content nuke-notebook-workbench-outline-mode-${layoutMode}`}>
            <header className="nuke-notebook-workbench-pane-header nuke-notebook-workbench-outline-header">
                <h2 className="nuke-notebook-workbench-pane-title">Notebook outline</h2>
                {showFilterToggle && (
                    <Tooltip content={filterOpen ? 'Hide outline filter' : 'Filter outline'} position="bottom">
                        <button
                            type="button"
                            className={`nuke-notebook-workbench-pane-icon-button${filterOpen ? ' nuke-notebook-workbench-outline-icon-active' : ''}`}
                            aria-label={filterOpen ? 'Hide outline filter' : 'Filter notebook outline'}
                            aria-expanded={filterOpen}
                            aria-pressed={filterOpen}
                            disabled={!canFilter}
                            onClick={toggleFilter}
                        >
                            <span className="codicon codicon-filter" aria-hidden="true" />
                        </button>
                    </Tooltip>
                )}
                <Tooltip content="Close outline" position="bottom">
                    <button type="button" className="nuke-notebook-workbench-pane-icon-button" aria-label="Close outline" onClick={onClose}>
                        <span className="codicon codicon-close" aria-hidden="true" />
                    </button>
                </Tooltip>
            </header>
            {filterOpen && (
                <div className="nuke-notebook-workbench-outline-filter-row">
                    <input
                        ref={filterInputRef}
                        type="search"
                        className="nuke-notebook-workbench-outline-filter"
                        aria-label="Filter notebook outline"
                        placeholder="Filter headings or code…"
                        value={filter}
                        onChange={(event) => setFilter(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === 'Escape' && filter.length > 0) {
                                event.preventDefault();
                                event.stopPropagation();
                                setFilter('');
                            }
                        }}
                    />
                </div>
            )}
            <span
                className={`nuke-notebook-workbench-outline-status${filterOpen ? '' : ' nuke-notebook-workbench-outline-sr-only'}`}
                role="status"
                aria-live="polite"
                aria-atomic="true"
            >
                {announcement}
            </span>
            <nav ref={navRef} className="nuke-notebook-workbench-pane-scroll nuke-notebook-workbench-outline-nav" aria-label={navLabel}>
                {!model ? (
                    <p className="nuke-notebook-workbench-outline-empty-hint">This notebook is no longer open.</p>
                ) : outline.emptyReason === 'no-cells' ? (
                    renderInsertionState()
                ) : outline.emptyReason === 'no-matches' ? (
                    <div className="nuke-notebook-workbench-outline-empty" role="note">
                        <p className="nuke-notebook-workbench-outline-empty-title">No outline items match “{outline.filter}”.</p>
                        <p className="nuke-notebook-workbench-outline-empty-hint">Press Escape to clear the filter.</p>
                        <button
                            type="button"
                            className="nuke-notebook-workbench-outline-clear-filter"
                            onClick={() => {
                                setFilter('');
                                filterInputRef.current?.focus();
                            }}
                        >
                            Clear filter
                        </button>
                    </div>
                ) : (
                    <>
                        {outline.rows.length > 0 && rowsReady && (
                            <ul className="nuke-notebook-workbench-outline-list" onKeyDown={handleListKeyDown}>
                                {rowElements}
                            </ul>
                        )}
                        {outline.hasCells && !outline.hasHeadings && (
                            <p className="nuke-notebook-workbench-outline-hint" role="note">
                                No headings yet. Add a Markdown heading such as <code># Heading</code> to build numbered sections.
                            </p>
                        )}
                    </>
                )}
            </nav>
            {model && inputs.length > 0 && (
                <section className="nuke-notebook-workbench-outline-inputs" aria-label="Notebook inputs">
                    <h3 className="nuke-notebook-workbench-outline-inputs-title">Notebook inputs</h3>
                    <ul className="nuke-notebook-workbench-outline-inputs-list">
                        {inputs.map((item) => (
                            <li key={item.id} className="nuke-notebook-workbench-outline-input">
                                <div className="nuke-notebook-workbench-outline-input-row">
                                    <span className="codicon codicon-file nuke-notebook-workbench-outline-input-icon" aria-hidden="true" />
                                    <span className="nuke-notebook-workbench-outline-input-name">{item.name}</span>
                                </div>
                                {(item.kind || item.origin || (item.title && item.title !== item.name)) && (
                                    <div className="nuke-notebook-workbench-outline-input-meta">
                                        {[item.kind, item.origin, item.title && item.title !== item.name ? item.title : undefined]
                                            .filter((part): part is string => !!part)
                                            .join(' · ')}
                                    </div>
                                )}
                                {item.path && (
                                    <>
                                        <div className="nuke-notebook-workbench-outline-input-path-row">
                                            <code className="nuke-notebook-workbench-outline-input-path">{item.path}</code>
                                            <Tooltip content="Copy relative path" position="top">
                                                <button
                                                    type="button"
                                                    className="nuke-notebook-workbench-outline-input-copy"
                                                    aria-label={`Copy relative path ${item.path}`}
                                                    onClick={() => {
                                                        void copyInputPath(item.path as string);
                                                    }}
                                                >
                                                    <span className="codicon codicon-copy" aria-hidden="true" />
                                                </button>
                                            </Tooltip>
                                        </div>
                                        {canOpenInputsInVisualizer && (
                                            <Tooltip content="Verify this workspace file and open it in Nuke Visualizer" position="top">
                                                <button
                                                    type="button"
                                                    className="nuke-notebook-workbench-outline-input-open"
                                                    aria-label={`Open in Visualizer: ${item.path}`}
                                                    onClick={() => {
                                                        void openInputInVisualizer(item);
                                                    }}
                                                >
                                                    <span className="codicon codicon-link-external" aria-hidden="true" />
                                                    Open in Visualizer
                                                </button>
                                            </Tooltip>
                                        )}
                                    </>
                                )}
                            </li>
                        ))}
                    </ul>
                    {copyFeedback && (
                        <span className="nuke-notebook-workbench-outline-input-feedback" role="status" aria-live="polite">
                            {copyFeedback}
                        </span>
                    )}
                </section>
            )}
            {model && outline.hasCells && (
                <footer className="nuke-notebook-workbench-outline-footer">
                    {(outline.runningHandle !== undefined || outline.failureHandle !== undefined) && (
                        <div className="nuke-notebook-workbench-outline-jumps">
                            {outline.runningHandle !== undefined && (
                                <button
                                    type="button"
                                    className="nuke-notebook-workbench-outline-jump"
                                    aria-label="Jump to running cell"
                                    onClick={() => jumpToCell(outline.runningHandle)}
                                >
                                    <span
                                        className="nuke-notebook-workbench-outline-jump-dot nuke-notebook-workbench-outline-jump-running"
                                        aria-hidden="true"
                                    />
                                    Jump to running
                                </button>
                            )}
                            {outline.failureHandle !== undefined && (
                                <button
                                    type="button"
                                    className="nuke-notebook-workbench-outline-jump"
                                    aria-label="Jump to failure"
                                    onClick={() => jumpToCell(outline.failureHandle)}
                                >
                                    <span
                                        className="nuke-notebook-workbench-outline-jump-dot nuke-notebook-workbench-outline-jump-failed"
                                        aria-hidden="true"
                                    />
                                    Jump to failure
                                </button>
                            )}
                        </div>
                    )}
                    {outline.sectionAction && (
                        <div className="nuke-notebook-workbench-outline-run-row">
                            <span className="nuke-notebook-workbench-outline-run-scope">{outline.sectionAction.label}</span>
                            {runTargetDiffers && (
                                <span className="nuke-notebook-workbench-outline-run-view-note" role="note">
                                    <span>In view: {viewingTitle ?? 'another section'}</span>
                                    <span>
                                        {outline.sectionAction.scope === 'cell'
                                            ? 'Run Section uses the selected cell.'
                                            : "Run Section uses the selected cell's section."}
                                    </span>
                                </span>
                            )}
                            <Tooltip content={runSectionTooltip} position="top">
                                <button
                                    type="button"
                                    className={`nuke-notebook-workbench-outline-run-button${outline.sectionAction.enabled ? '' : ' nuke-notebook-workbench-outline-disabled'}`}
                                    aria-disabled={outline.sectionAction.enabled ? undefined : 'true'}
                                    aria-label="Run Section"
                                    aria-description={runSectionDescription}
                                    onClick={() => {
                                        if (outline.sectionAction?.enabled) {
                                            void runSection();
                                        }
                                    }}
                                >
                                    <span className="codicon codicon-run" aria-hidden="true" />
                                    Run Section
                                </button>
                            </Tooltip>
                            {outline.sectionAction.disabledReason && (
                                <span className="nuke-notebook-workbench-outline-run-reason" role="note">
                                    {outline.sectionAction.disabledReason}
                                </span>
                            )}
                        </div>
                    )}
                </footer>
            )}
        </div>
    );
};

export const NotebookWorkbenchOutlinePane = React.memo(NotebookWorkbenchOutlinePaneView);
