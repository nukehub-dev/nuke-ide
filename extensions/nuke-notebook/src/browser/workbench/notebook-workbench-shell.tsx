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
    const frameRef = React.useRef<number | undefined>(undefined);
    const instanceId = React.useId().replace(/[^A-Za-z0-9_-]/g, '');
    const paneIds = React.useMemo<WorkbenchPaneIds>(
        () => ({
            outline: `nuke-notebook-workbench-outline-${instanceId}`,
            inspector: `nuke-notebook-workbench-inspector-${instanceId}`
        }),
        [instanceId]
    );
    const [layout, setLayout] = React.useState<DerivedWorkbenchLayout>(() => context.layout.getLayout());
    const layoutRef = React.useRef(layout);
    layoutRef.current = layout;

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
                requestAnimationFrame(() => focusToggle(pane));
            }
        },
        [context, focusToggle]
    );

    useIsomorphicLayoutEffect(() => {
        const header = headerRef.current;
        const container = header?.closest('.theia-notebook-main-container') as HTMLElement | null;
        if (!container) {
            return undefined;
        }
        let disposed = false;
        const applyWidth = (): void => {
            if (disposed) {
                return;
            }
            const width = container.getBoundingClientRect().width;
            if (Number.isFinite(width) && width > 0) {
                context.layout.setEditorWidth(Math.round(width * 100) / 100);
            }
        };
        applyWidth();
        let observer: ResizeObserver | undefined;
        if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(() => {
                if (frameRef.current !== undefined) {
                    return;
                }
                const run = (): void => {
                    frameRef.current = undefined;
                    applyWidth();
                };
                if (typeof requestAnimationFrame === 'function') {
                    frameRef.current = requestAnimationFrame(run);
                } else {
                    run();
                }
            });
            observer.observe(container);
        }
        window.addEventListener('resize', applyWidth);
        return () => {
            disposed = true;
            observer?.disconnect();
            window.removeEventListener('resize', applyWidth);
            if (frameRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(frameRef.current);
                frameRef.current = undefined;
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
        if (!activeSheetPane || typeof document === 'undefined') {
            return undefined;
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape' || event.defaultPrevented) {
                return;
            }
            event.preventDefault();
            closePane(activeSheetPane);
        };
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [activeSheetPane, closePane]);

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
                        if (event.key === 'Escape' && !event.defaultPrevented) {
                            event.preventDefault();
                            closePane('outline');
                        }
                    }}
                >
                    <PaneErrorBoundary label="Notebook outline">
                        <NotebookWorkbenchOutlinePane
                            context={context}
                            onClose={() => closePane('outline')}
                            layoutMode={layout.outlineMode}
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
                        if (event.key === 'Escape' && !event.defaultPrevented) {
                            event.preventDefault();
                            closePane('inspector');
                        }
                    }}
                >
                    <PaneErrorBoundary label="Notebook inspector">
                        <NotebookWorkbenchInspectorPane
                            context={context}
                            onClose={() => closePane('inspector')}
                            layoutMode={layout.inspectorMode}
                        />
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
