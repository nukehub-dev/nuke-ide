// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice
//    in the documentation and/or other materials provided with the distribution.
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
 * Integrated Workbench shell rendered inside the stock notebook editor widget.
 *
 * The shell keeps the actual Theia viewport mounted as a sibling grid item and
 * adds an editor-local header, embedded outline and inspector as direct
 * siblings in the main container. Widths are applied as CSS custom properties
 * on that container so no DOM is reparented and Classic stays untouched.
 *
 * @module nuke-notebook/browser/workbench
 */

import * as React from '@theia/core/shared/react';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookKernelController } from '../kernel/kernel-controller';
import { isNativeExecutionAvailable, subscribeNotebookReadiness } from '../kernel/notebook-readiness';
import { NotebookWorkbenchContext } from './notebook-workbench-context';
import { WorkbenchPaneSeparator } from './layout/notebook-workbench-separator';
import { WORKBENCH_LAYOUT_LIMITS } from './layout/notebook-workbench-layout-model';
import type { DerivedWorkbenchLayout, WorkbenchPaneId } from './layout/notebook-workbench-layout-model';
import { NotebookWorkbenchOutlinePane } from './outline/notebook-workbench-outline-pane';
import { NotebookWorkbenchInspectorPane } from './inspector/notebook-workbench-inspector-pane';
import './notebook-workbench-layout.css';

export interface WorkbenchNotebookShellProps {
    readonly notebookModel: NotebookModel;
    readonly editorNode: HTMLElement;
    readonly context: NotebookWorkbenchContext;
    readonly renderToolbar: (layout: DerivedWorkbenchLayout, paneIds: WorkbenchPaneIds) => React.ReactNode;
    readonly runtimeStatus: React.ReactNode;
    readonly kernelController?: NotebookKernelController;
}

export interface WorkbenchPaneIds {
    readonly outline: string;
    readonly inspector: string;
}

interface PaneBoundaryProps {
    readonly label: string;
    readonly children?: React.ReactNode;
}

class PaneErrorBoundary extends React.Component<PaneBoundaryProps, { failed: boolean }> {
    constructor(props: PaneBoundaryProps) {
        super(props);
        this.state = { failed: false };
    }

    static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true };
    }

    render(): React.ReactNode {
        if (this.state.failed) {
            return (
                <div className="nuke-notebook-workbench-pane-error" role="note">
                    {this.props.label} could not be displayed. The notebook remains editable.
                </div>
            );
        }
        return this.props.children;
    }
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

export const WorkbenchNotebookShell: React.FC<WorkbenchNotebookShellProps> = (props) => {
    const { context } = props;
    const headerRef = React.useRef<HTMLDivElement>(null);
    const focusFrameRef = React.useRef<number | undefined>(undefined);
    const instanceId = React.useId().replace(/[^A-Za-z0-9_-]/g, '');
    const paneIds = React.useMemo<WorkbenchPaneIds>(
        () => ({
            outline: `nuke-notebook-workbench-outline-${instanceId}`,
            inspector: `nuke-notebook-workbench-inspector-${instanceId}`
        }),
        [instanceId]
    );
    const [layout, setLayout] = React.useState<DerivedWorkbenchLayout>(() => context.layout.getLayout());
    const [nativeExecutionEnabled, setNativeExecutionEnabled] = React.useState(() => isNativeExecutionAvailable(props.kernelController));
    const initialOutlineDeferRef = React.useRef(true);
    const layoutRef = React.useRef(layout);
    layoutRef.current = layout;

    React.useEffect(() => {
        const controller = props.kernelController;
        setNativeExecutionEnabled(isNativeExecutionAvailable(controller));
        return subscribeNotebookReadiness(controller, () => {
            setNativeExecutionEnabled(isNativeExecutionAvailable(controller));
        });
    }, [props.kernelController]);

    if (context.model !== props.notebookModel || context.editorNode !== props.editorNode) {
        context.attach(props.notebookModel, props.editorNode);
    }

    React.useEffect(() => {
        context.attach(props.notebookModel, props.editorNode);
        setLayout(context.layout.getLayout());
        return context.layout.subscribe(() => {
            setLayout(context.layout.getLayout());
        });
    }, [context, props.notebookModel, props.editorNode]);

    React.useEffect(() => {
        let cancelled = false;
        let firstFrame: number | undefined;
        let secondFrame: number | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const enable = (): void => {
            if (!cancelled) {
                initialOutlineDeferRef.current = false;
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
    }, []);

    const focusToggle = React.useCallback((pane: WorkbenchPaneId): void => {
        const key = pane === 'outline' ? 'nuke:outline' : 'nuke:inspect';
        const header = headerRef.current;
        const direct = header?.querySelector<HTMLButtonElement>(`button[data-nuke-workbench-key="${key}"]`);
        if (direct) {
            direct.focus();
            return;
        }
        // At narrow widths pane toggles live inside More / Actions; return
        // focus to the hosting trigger instead of a missing control.
        const host =
            header?.querySelector<HTMLButtonElement>('button[data-nuke-workbench-key="menu:more"]') ??
            header?.querySelector<HTMLButtonElement>('button[data-nuke-workbench-key="menu:actions"]') ??
            header?.querySelector<HTMLButtonElement>('[data-nuke-workbench-control="true"][aria-haspopup="menu"]');
        host?.focus();
    }, []);

    const closePane = React.useCallback(
        (pane: WorkbenchPaneId): void => {
            const wasSheet = context.layout.getLayout().outlineMode === 'sheet' || context.layout.getLayout().inspectorMode === 'sheet';
            context.layout.closePane(pane);
            if (wasSheet) {
                if (typeof requestAnimationFrame === 'function') {
                    if (focusFrameRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
                        cancelAnimationFrame(focusFrameRef.current);
                    }
                    focusFrameRef.current = requestAnimationFrame(() => {
                        focusFrameRef.current = undefined;
                        focusToggle(pane);
                    });
                } else {
                    focusToggle(pane);
                }
            }
        },
        [context, focusToggle]
    );

    React.useEffect(
        () => () => {
            if (focusFrameRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(focusFrameRef.current);
                focusFrameRef.current = undefined;
            }
        },
        []
    );

    const closeOutlinePane = React.useCallback((): void => closePane('outline'), [closePane]);
    const closeInspectorPane = React.useCallback((): void => closePane('inspector'), [closePane]);

    useIsomorphicLayoutEffect(() => {
        const header = headerRef.current;
        const container = header?.closest('.theia-notebook-main-container') as HTMLElement | null;
        if (!container) {
            return undefined;
        }
        let disposed = false;
        let frame: number | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const applyWidth = (width: number | undefined): void => {
            if (disposed || typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
                return;
            }
            context.layout.setEditorWidth(Math.round(width * 100) / 100);
        };
        const measure = (): void => {
            if (disposed) {
                return;
            }
            let width = 0;
            try {
                width = container.getBoundingClientRect().width;
            } catch {
                width = 0;
            }
            if (width > 0) {
                applyWidth(width);
            } else if (typeof container.clientWidth === 'number') {
                applyWidth(container.clientWidth);
            }
        };
        const scheduleMeasure = (): void => {
            if (disposed || frame !== undefined || timer !== undefined) {
                return;
            }
            if (typeof requestAnimationFrame === 'function') {
                frame = requestAnimationFrame(() => {
                    frame = undefined;
                    measure();
                });
            } else {
                timer = setTimeout(() => {
                    timer = undefined;
                    measure();
                }, 0);
            }
        };
        let observer: ResizeObserver | undefined;
        if (typeof ResizeObserver !== 'undefined') {
            const onResize = (entries: ResizeObserverEntry[]): void => {
                if (disposed || frame !== undefined || timer !== undefined) {
                    return;
                }
                const entry =
                    Array.isArray(entries) && entries.length > 0
                        ? (entries.find((candidate) => candidate.target === container) ?? entries[0])
                        : undefined;
                const borderBoxSize = entry
                    ? (entry as unknown as { borderBoxSize?: ResizeObserverSize | readonly ResizeObserverSize[] }).borderBoxSize
                    : undefined;
                const size = Array.isArray(borderBoxSize) ? borderBoxSize[0] : borderBoxSize;
                const width = size && typeof size.inlineSize === 'number' ? size.inlineSize : entry?.contentRect?.width;
                if (typeof width === 'number' && Number.isFinite(width) && width > 0) {
                    applyWidth(width);
                } else {
                    scheduleMeasure();
                }
            };
            observer = new ResizeObserver(onResize);
            observer.observe(container);
        } else {
            scheduleMeasure();
        }
        const onWindowResize = (): void => scheduleMeasure();
        window.addEventListener('resize', onWindowResize);
        return () => {
            disposed = true;
            observer?.disconnect();
            window.removeEventListener('resize', onWindowResize);
            if (frame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(frame);
                frame = undefined;
            }
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
        };
    }, [context]);

    useIsomorphicLayoutEffect(() => {
        const container = headerRef.current?.closest('.theia-notebook-main-container') as HTMLElement | null;
        if (!container) {
            return undefined;
        }
        container.classList.add('nuke-notebook-workbench-layout');
        container.dataset.nukeWorkbenchMode = layout.mode;
        container.dataset.nukeWorkbenchOutline = layout.outlineMode;
        container.dataset.nukeWorkbenchInspector = layout.inspectorMode;
        const outlineTrack = layout.outlineMode === 'inline' ? `${layout.outlineWidth}px` : '0px';
        const inspectorTrack = layout.inspectorMode === 'inline' ? `${layout.inspectorWidth}px` : '0px';
        container.style.setProperty('--nuke-wb-outline-track', outlineTrack);
        container.style.setProperty('--nuke-wb-inspector-track', inspectorTrack);
        if (layout.mode === 'narrow' || layout.mode === 'compact') {
            container.dataset.nukeWorkbenchSheet =
                layout.outlineMode === 'sheet' ? 'outline' : layout.inspectorMode === 'sheet' ? 'inspector' : '';
        } else {
            delete container.dataset.nukeWorkbenchSheet;
        }
        return undefined;
    }, [layout]);

    React.useEffect(
        () => () => {
            const container = context.editorNode?.querySelector?.('.theia-notebook-main-container') as HTMLElement | null;
            const target = container ?? (headerRef.current?.closest('.theia-notebook-main-container') as HTMLElement | null);
            if (target) {
                target.classList.remove('nuke-notebook-workbench-layout');
                delete target.dataset.nukeWorkbenchMode;
                delete target.dataset.nukeWorkbenchOutline;
                delete target.dataset.nukeWorkbenchInspector;
                delete target.dataset.nukeWorkbenchSheet;
                target.style.removeProperty('--nuke-wb-outline-track');
                target.style.removeProperty('--nuke-wb-inspector-track');
            }
        },
        [context]
    );

    const activeSheetPane: WorkbenchPaneId | undefined =
        layout.outlineMode === 'sheet' ? 'outline' : layout.inspectorMode === 'sheet' ? 'inspector' : undefined;

    React.useEffect(() => {
        if (!activeSheetPane || typeof window === 'undefined' || typeof document === 'undefined') {
            return undefined;
        }
        const container = headerRef.current?.closest('.theia-notebook-main-container') as HTMLElement | null;
        if (!container) {
            return undefined;
        }
        const paneId = activeSheetPane === 'outline' ? paneIds.outline : paneIds.inspector;
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) {
                return;
            }
            const target = event.target instanceof Element ? event.target : null;
            // Scope capture to this shell's editor when split editors are open;
            // keys in another notebook editor must not close this sheet/focus.
            if (!target || !container.contains(target)) {
                return;
            }
            // Focus inside the sheet is handled by the sheet's React handler
            // (including filter-input Escape-to-clear); menus/dialogs/inputs and
            // Monaco own their Escape first.
            if (document.getElementById(paneId)?.contains(target)) {
                return;
            }
            if (
                target.closest(
                    '.nuke-notebook-workbench-menu-popup, .nuke-notebook-workbench-cell-menu-popup, .nuke-notebook-workbench-inspector-kernel-menu, .quick-input-widget, [role="dialog"], input, textarea, select, .monaco-editor'
                )
            ) {
                return;
            }
            event.preventDefault();
            // Window capture preempts Theia's document-capture keybinding
            // handler so Escape dismisses a sheet even when focus remains on
            // the toolbar trigger/Menu item that opened it.
            event.stopPropagation();
            closePane(activeSheetPane);
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
        };
    }, [activeSheetPane, closePane, paneIds]);

    React.useEffect(() => {
        if (typeof window === 'undefined') {
            return undefined;
        }
        const container = headerRef.current?.closest('.theia-notebook-main-container') as HTMLElement | null;
        if (!container) {
            return undefined;
        }
        // Theia registers Enter for notebook.cell.edit when focus is inside a
        // cell but not an editor/input. Real buttons/links/summary controls in
        // Workbench cells (output actions, chart controls, cell toolbar) satisfy
        // that context, so Theia's document-capture keybinding consumes Enter
        // before the button activates and moves focus to the cell editor. Let
        // interactive controls receive native Enter activation instead, but only
        // for unmodified Enter inside this Workbench editor: Shift/Ctrl/Cmd/Alt
        // shortcuts (execute-and-advance etc.) must reach Theia unchanged.
        const onKeyDown = (event: KeyboardEvent): void => {
            if (
                event.key !== 'Enter' ||
                event.shiftKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey ||
                event.defaultPrevented ||
                event.isComposing
            ) {
                return;
            }
            const target = event.target instanceof Element ? event.target : null;
            if (!target || !container.contains(target) || !target.closest('.theia-notebook-cell') || target.closest('.monaco-editor')) {
                return;
            }
            const control = target.closest(
                'button, a[href], [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="tab"], [role="checkbox"], [role="switch"], summary'
            );
            if (!control || (control as HTMLButtonElement).disabled) {
                return;
            }
            event.stopPropagation();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
        };
    }, []);

    const outlineInline = layout.outlineMode === 'inline';
    const inspectorInline = layout.inspectorMode === 'inline';

    return (
        <>
            <div ref={headerRef} className="nuke-notebook-workbench-header">
                {props.renderToolbar(layout, paneIds)}
                {props.runtimeStatus}
            </div>
            {(layout.outlineMode === 'sheet' || layout.inspectorMode === 'sheet') && (
                <div
                    className="nuke-notebook-workbench-sheet-scrim"
                    aria-hidden="true"
                    onMouseDown={() => closePane(layout.outlineMode === 'sheet' ? 'outline' : 'inspector')}
                />
            )}
            {layout.outlineMode !== 'hidden' && (
                <aside
                    id={paneIds.outline}
                    className={`nuke-notebook-workbench-pane nuke-notebook-workbench-outline-pane nuke-notebook-workbench-pane-${layout.outlineMode}${layout.sheetFullWidth ? ' nuke-notebook-workbench-pane-full' : ''}`}
                    aria-label="Notebook outline"
                    onKeyDown={(event) => {
                        if (event.key === 'Escape' && !event.defaultPrevented && layout.outlineMode === 'sheet') {
                            event.preventDefault();
                            closePane('outline');
                        }
                    }}
                >
                    <PaneErrorBoundary label="Notebook outline">
                        <NotebookWorkbenchOutlinePane
                            context={context}
                            onClose={closeOutlinePane}
                            layoutMode={layout.outlineMode}
                            deferRows={initialOutlineDeferRef.current}
                            nativeExecutionEnabled={nativeExecutionEnabled}
                        />
                    </PaneErrorBoundary>
                    {outlineInline && (
                        <WorkbenchPaneSeparator
                            pane="outline"
                            controller={context.layout}
                            width={layout.outlineWidth}
                            minWidth={WORKBENCH_LAYOUT_LIMITS.outline.minWidth}
                            maxWidth={WORKBENCH_LAYOUT_LIMITS.outline.maxWidth}
                            label="Resize notebook outline"
                        />
                    )}
                </aside>
            )}
            {layout.inspectorMode !== 'hidden' && (
                <aside
                    id={paneIds.inspector}
                    className={`nuke-notebook-workbench-pane nuke-notebook-workbench-inspector-pane nuke-notebook-workbench-pane-${layout.inspectorMode}${layout.sheetFullWidth ? ' nuke-notebook-workbench-pane-full' : ''}`}
                    aria-label="Notebook inspector"
                    onKeyDown={(event) => {
                        if (event.key === 'Escape' && !event.defaultPrevented && layout.inspectorMode === 'sheet') {
                            event.preventDefault();
                            closePane('inspector');
                        }
                    }}
                >
                    <PaneErrorBoundary label="Notebook inspector">
                        <NotebookWorkbenchInspectorPane context={context} onClose={closeInspectorPane} layoutMode={layout.inspectorMode} />
                    </PaneErrorBoundary>
                    {inspectorInline && (
                        <WorkbenchPaneSeparator
                            pane="inspector"
                            controller={context.layout}
                            width={layout.inspectorWidth}
                            minWidth={WORKBENCH_LAYOUT_LIMITS.inspector.minWidth}
                            maxWidth={WORKBENCH_LAYOUT_LIMITS.inspector.maxWidth}
                            label="Resize notebook inspector"
                        />
                    )}
                </aside>
            )}
        </>
    );
};
