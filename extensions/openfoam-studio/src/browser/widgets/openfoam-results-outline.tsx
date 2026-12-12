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
 * Props-only Results outline.
 *
 * Rows select without changing visibility; the eye control changes visibility
 * without changing selection. Contextual actions call back into the host for
 * the Visualizer, patch isolation, saved samples, and the saved comparison.
 * Keyboard navigation uses one roving tab stop and returns focus on request.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeBadge, NukeSearchInput, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FfnRunFieldsResult, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMSavedComparison } from '../../common/openfoam-results';
import type { OpenFOAMDerivedViewDescriptor } from '../../common/openfoam-derived-view';
import type { OpenFOAMSample } from '../../common/openfoam-sampling';
import {
    buildResultsOutline,
    defaultOutlineExpansion,
    outlineAncestors,
    outlineDescendants,
    outlineKeyboardNavigation,
    outlineSelectionForItem,
    outlineVisibleItems,
    type OpenFOAMOutlineItem,
    type OpenFOAMOutlineSelection
} from './openfoam-results-outline-model';

/** Imperative focus hook used when an adjacent view closes. */
export interface OpenFOAMResultsOutlineHandle {
    focus(id?: string): void;
}

/** Props for the Results outline. */
export interface OpenFOAMResultsOutlineProps {
    attempts: readonly SavedFfnRun[];
    inventories: Readonly<Record<string, FfnRunFieldsResult | undefined>>;
    samples?: readonly OpenFOAMSample[];
    derivedViews?: readonly OpenFOAMDerivedViewDescriptor[];
    comparison?: OpenFOAMSavedComparison;
    pinnedRunId?: string;
    patchesByRegion?: Readonly<Record<string, readonly string[]>>;
    /** Region ids currently visible in the viewer, keyed by attempt. Changing this never changes selection. */
    visibleRegions: Readonly<Record<string, readonly string[]>>;
    selectedId?: string;
    /** Ask the outline to focus one row, for example after closing the Visualizer. */
    focusRequest?: { id: string; token: number };
    onSelect(selection: OpenFOAMOutlineSelection, item: OpenFOAMOutlineItem): void;
    onToggleRegionVisibility(runId: string, region: string, visible: boolean): void;
    onOpenVisualizer(selection: OpenFOAMOutlineSelection): void;
    onIsolatePatch(target: { runId: string; region: string; patch: string }): void;
    onOpenSample(sampleId: string): void;
    onOpenDerivedView?(derivedViewId: string): void;
    onReopenComparison?(): void;
}

function visualizerSelection(selection: OpenFOAMOutlineSelection | undefined): boolean {
    return (
        selection !== undefined &&
        (selection.kind === 'attempt' ||
            selection.kind === 'region' ||
            selection.kind === 'patch' ||
            selection.kind === 'write' ||
            selection.kind === 'field')
    );
}

function focusDom(id: string | undefined, refs: ReadonlyMap<string, HTMLDivElement>): void {
    if (id === undefined) {
        return;
    }
    window.requestAnimationFrame(() => refs.get(id)?.focus());
}

/** Render the filterable Results outline. */
export const OpenFOAMResultsOutline = React.forwardRef<OpenFOAMResultsOutlineHandle, OpenFOAMResultsOutlineProps>(
    function OpenFOAMResultsOutline(props, forwardedRef): React.ReactElement {
        const [filter, setFilter] = React.useState('');
        const [selectedId, setSelectedId] = React.useState<string | undefined>(props.selectedId);
        const [selected, setSelected] = React.useState<OpenFOAMOutlineSelection>();
        const [expanded, setExpanded] = React.useState<Set<string>>(new Set());
        const [activeId, setActiveId] = React.useState<string | undefined>();
        const rows = React.useRef(new Map<string, HTMLDivElement>());
        const initialized = React.useRef(false);

        const target = React.useMemo(() => {
            if (selected === undefined) {
                return undefined;
            }
            switch (selected.kind) {
                case 'attempt':
                    return { runId: selected.runId };
                case 'region':
                    return { runId: selected.runId, region: selected.region };
                case 'patch':
                    return { runId: selected.runId, region: selected.region };
                case 'write':
                    return { runId: selected.runId, region: selected.region, write: selected.write };
                case 'field':
                    return { runId: selected.runId, region: selected.region, write: selected.write, field: selected.field };
                case 'sample':
                    return { sampleId: selected.sampleId };
                case 'derived-view':
                    return { derivedViewId: selected.derivedViewId };
                case 'comparison':
                    return undefined;
            }
        }, [selected]);

        const items = React.useMemo(
            () =>
                buildResultsOutline({
                    attempts: props.attempts,
                    inventories: props.inventories,
                    ...(props.samples === undefined ? {} : { samples: props.samples }),
                    ...(props.derivedViews === undefined ? {} : { derivedViews: props.derivedViews }),
                    ...(props.comparison === undefined ? {} : { comparison: props.comparison }),
                    ...(props.pinnedRunId === undefined ? {} : { pinnedRunId: props.pinnedRunId }),
                    ...(props.patchesByRegion === undefined ? {} : { patchesByRegion: props.patchesByRegion }),
                    ...(target === undefined ? {} : { target })
                }),
            [
                props.attempts,
                props.inventories,
                props.samples,
                props.derivedViews,
                props.comparison,
                props.pinnedRunId,
                props.patchesByRegion,
                target
            ]
        );

        React.useEffect(() => {
            if (initialized.current || items.length === 0) {
                return;
            }
            initialized.current = true;
            setExpanded(defaultOutlineExpansion(items, target));
        }, [items, target]);

        React.useEffect(() => {
            if (props.selectedId !== undefined && props.selectedId !== selectedId) {
                setSelectedId(props.selectedId);
                const item = items.find((entry) => entry.id === props.selectedId);
                const selection = item === undefined ? undefined : outlineSelectionForItem(item);
                if (selection !== undefined) {
                    setSelected(selection);
                }
                if (item !== undefined) {
                    setExpanded((current) => {
                        const next = new Set(current);
                        for (const ancestor of outlineAncestors(items, item.id)) {
                            next.add(ancestor);
                        }
                        if (item.expandable) {
                            next.add(item.id);
                        }
                        return next;
                    });
                }
            }
        }, [props.selectedId, items, selectedId]);

        const visible = React.useMemo(() => outlineVisibleItems(items, expanded, filter), [items, expanded, filter]);
        const active = activeId !== undefined && visible.some((item) => item.id === activeId) ? activeId : visible[0]?.id;
        const selectedItem = selectedId === undefined ? undefined : items.find((item) => item.id === selectedId);

        React.useImperativeHandle(
            forwardedRef,
            () => ({
                focus(id?: string): void {
                    const targetId = id ?? selectedId ?? visible[0]?.id;
                    setActiveId(targetId);
                    focusDom(targetId, rows.current);
                }
            }),
            [selectedId, visible]
        );

        React.useEffect(() => {
            if (props.focusRequest === undefined) {
                return;
            }
            setActiveId(props.focusRequest.id);
            focusDom(props.focusRequest.id, rows.current);
        }, [props.focusRequest?.token, props.focusRequest?.id]);

        const activate = (item: OpenFOAMOutlineItem) => {
            setActiveId(item.id);
            setSelectedId(item.id);
            const selection = outlineSelectionForItem(item);
            setSelected(selection);
            if (item.expandable) {
                setExpanded((current) => {
                    const next = new Set(current);
                    next.add(item.id);
                    for (const ancestor of outlineAncestors(items, item.id)) {
                        next.add(ancestor);
                    }
                    return next;
                });
            }
            if (selection !== undefined) {
                props.onSelect(selection, item);
            }
        };

        const toggleExpanded = (item: OpenFOAMOutlineItem) => {
            setExpanded((current) => {
                const next = new Set(current);
                if (next.has(item.id)) {
                    next.delete(item.id);
                } else {
                    next.add(item.id);
                    for (const ancestor of outlineAncestors(items, item.id)) {
                        next.add(ancestor);
                    }
                }
                return next;
            });
        };

        const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
            const target = event.target as HTMLElement;
            if (target !== event.currentTarget && target.closest('button') !== null) {
                return;
            }
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                const item = visible.find((entry) => entry.id === active);
                if (item !== undefined) {
                    activate(item);
                }
                return;
            }
            const navigation = outlineKeyboardNavigation(visible, expanded, active, event.key);
            if (navigation === undefined) {
                return;
            }
            event.preventDefault();
            const item = items.find((entry) => entry.id === navigation.id);
            if (item === undefined) {
                return;
            }
            if (navigation.action === 'expand') {
                setExpanded((current) => new Set([...current, ...outlineAncestors(items, item.id), item.id]));
            } else if (navigation.action === 'collapse') {
                const descendants = outlineDescendants(items, item.id);
                setExpanded((current) => {
                    const next = new Set(current);
                    next.delete(item.id);
                    for (const descendant of descendants) {
                        next.delete(descendant);
                    }
                    return next;
                });
            }
            setActiveId(item.id);
            focusDom(item.id, rows.current);
        };

        const selectionForItem = selectedItem === undefined ? undefined : outlineSelectionForItem(selectedItem);

        return (
            <div className="openfoam-results-outline">
                <div className="openfoam-results-outline-filter">
                    <NukeSearchInput
                        value={filter}
                        onChange={setFilter}
                        placeholder="Filter attempts, regions, patches, writes"
                        ariaLabel="Filter Results outline"
                    />
                    <span className="openfoam-hint" role="status">
                        {visible.length} of {items.length} rows
                    </span>
                </div>
                {items.length === 0 ? (
                    <p className="openfoam-hint" role="status">
                        No saved attempts, regions, samples, or comparison metadata exist for this project.
                    </p>
                ) : (
                    <div
                        className="openfoam-results-outline-tree"
                        role="tree"
                        aria-label="OpenFOAM Results outline"
                        onKeyDown={handleKeyDown}
                    >
                        {visible.map((item) => {
                            const isSelected = item.id === selectedItem?.id;
                            const isActive = item.id === active;
                            const selection = outlineSelectionForItem(item);
                            const regionVisible =
                                item.region === undefined ||
                                item.kind === 'sample' ||
                                (item.runId !== undefined && (props.visibleRegions[item.runId] ?? []).includes(item.region));
                            return (
                                <div
                                    key={item.id}
                                    ref={(element) => {
                                        if (element === null) {
                                            rows.current.delete(item.id);
                                        } else {
                                            rows.current.set(item.id, element);
                                        }
                                    }}
                                    role="treeitem"
                                    aria-level={item.depth + 1}
                                    aria-selected={isSelected}
                                    {...(item.expandable ? { 'aria-expanded': expanded.has(item.id) } : {})}
                                    tabIndex={isActive ? 0 : -1}
                                    data-kind={item.kind}
                                    className={`openfoam-results-outline-row${isSelected ? ' is-selected' : ''}${
                                        item.kind === 'group' ? ' is-group' : ''
                                    }`}
                                    style={{ paddingInlineStart: `${item.depth * 14 + 4}px` }}
                                    onFocus={() => setActiveId(item.id)}
                                    onClick={() => activate(item)}
                                >
                                    <span className="openfoam-results-outline-caret" aria-hidden="true">
                                        {item.expandable ? (expanded.has(item.id) ? '▾' : '▸') : ''}
                                    </span>
                                    <span className="openfoam-results-outline-label">{item.label}</span>
                                    {item.detail !== undefined && (
                                        <span className="openfoam-hint openfoam-results-outline-detail">{item.detail}</span>
                                    )}
                                    {isSelected && <NukeBadge>selected</NukeBadge>}
                                    {item.controlsVisibility && item.region !== undefined && item.runId !== undefined && (
                                        <Tooltip content={regionVisible ? `Hide ${item.region}` : `Show ${item.region}`} position="top">
                                            <button
                                                type="button"
                                                className="openfoam-results-outline-action"
                                                aria-label={`${regionVisible ? 'Hide' : 'Show'} ${item.region}`}
                                                aria-pressed={regionVisible}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    props.onToggleRegionVisibility(item.runId!, item.region!, !regionVisible);
                                                }}
                                            >
                                                <i
                                                    className={`codicon codicon-${regionVisible ? 'eye' : 'eye-closed'}`}
                                                    aria-hidden="true"
                                                />
                                            </button>
                                        </Tooltip>
                                    )}
                                    {item.selectable && selection !== undefined && (
                                        <Tooltip content={actionLabel(selection)} position="top">
                                            <button
                                                type="button"
                                                className="openfoam-results-outline-action"
                                                aria-label={actionLabel(selection)}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    setSelectedId(item.id);
                                                    setSelected(selection);
                                                    props.onSelect(selection, item);
                                                    if (selection.kind === 'comparison') {
                                                        props.onReopenComparison?.();
                                                    } else if (selection.kind === 'sample') {
                                                        props.onOpenSample(selection.sampleId);
                                                    } else if (selection.kind === 'derived-view') {
                                                        props.onOpenDerivedView?.(selection.derivedViewId);
                                                    } else {
                                                        props.onOpenVisualizer(selection);
                                                    }
                                                }}
                                            >
                                                <i className={`codicon codicon-${actionIcon(selection)}`} aria-hidden="true" />
                                            </button>
                                        </Tooltip>
                                    )}
                                    {item.kind === 'patch' &&
                                        item.runId !== undefined &&
                                        item.region !== undefined &&
                                        item.patch !== undefined && (
                                            <Tooltip content={`Isolate ${item.patch}`} position="top">
                                                <button
                                                    type="button"
                                                    className="openfoam-results-outline-action"
                                                    aria-label={`Isolate patch ${item.patch}`}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        const patchSelection = {
                                                            kind: 'patch' as const,
                                                            runId: item.runId!,
                                                            region: item.region!,
                                                            patch: item.patch!
                                                        };
                                                        setSelectedId(item.id);
                                                        setSelected(patchSelection);
                                                        props.onSelect(patchSelection, item);
                                                        props.onIsolatePatch(patchSelection);
                                                    }}
                                                >
                                                    <i className="codicon codicon-focus-centered" aria-hidden="true" />
                                                </button>
                                            </Tooltip>
                                        )}
                                </div>
                            );
                        })}
                    </div>
                )}
                <div className="openfoam-results-outline-selection" role="region" aria-label="Outline selection">
                    {selectedItem === undefined ? (
                        <p className="openfoam-hint">
                            Select a row to act on it. The eye control changes visibility without changing the selection.
                        </p>
                    ) : (
                        <>
                            <p className="openfoam-hint">
                                <strong>{selectedItem.label}</strong>
                                {selectedItem.detail === undefined ? '' : ` · ${selectedItem.detail}`}
                            </p>
                            <div className="openfoam-action-row">
                                {visualizerSelection(selectionForItem) && (
                                    <button
                                        type="button"
                                        className="theia-button primary"
                                        onClick={() => selectionForItem !== undefined && props.onOpenVisualizer(selectionForItem)}
                                    >
                                        Open in Visualizer
                                    </button>
                                )}
                                {selectedItem.kind === 'patch' &&
                                    selectedItem.runId !== undefined &&
                                    selectedItem.region !== undefined &&
                                    selectedItem.patch !== undefined && (
                                        <button
                                            type="button"
                                            className="theia-button secondary"
                                            onClick={() =>
                                                props.onIsolatePatch({
                                                    runId: selectedItem.runId!,
                                                    region: selectedItem.region!,
                                                    patch: selectedItem.patch!
                                                })
                                            }
                                        >
                                            Isolate patch
                                        </button>
                                    )}
                                {selectedItem.kind === 'sample' && selectedItem.sampleId !== undefined && (
                                    <button
                                        type="button"
                                        className="theia-button primary"
                                        onClick={() => props.onOpenSample(selectedItem.sampleId!)}
                                    >
                                        Open sample
                                    </button>
                                )}
                                {selectedItem.kind === 'derived-view' && selectedItem.derivedViewId !== undefined && (
                                    <button
                                        type="button"
                                        className="theia-button primary"
                                        onClick={() => props.onOpenDerivedView?.(selectedItem.derivedViewId!)}
                                    >
                                        Open derived view
                                    </button>
                                )}
                                {selectedItem.kind === 'comparison' && props.onReopenComparison !== undefined && (
                                    <button type="button" className="theia-button primary" onClick={props.onReopenComparison}>
                                        Reopen saved comparison
                                    </button>
                                )}
                                {selectedItem.expandable && (
                                    <button
                                        type="button"
                                        className="theia-button secondary"
                                        aria-expanded={expanded.has(selectedItem.id)}
                                        onClick={() => toggleExpanded(selectedItem)}
                                    >
                                        {expanded.has(selectedItem.id) ? 'Collapse' : 'Expand'}
                                    </button>
                                )}
                            </div>
                        </>
                    )}
                </div>
            </div>
        );
    }
);

function actionLabel(selection: OpenFOAMOutlineSelection): string {
    switch (selection.kind) {
        case 'comparison':
            return 'Reopen comparison';
        case 'sample':
            return 'Open sample';
        case 'derived-view':
            return 'Open derived view';
        default:
            return 'Open in Visualizer';
    }
}

function actionIcon(selection: OpenFOAMOutlineSelection): string {
    switch (selection.kind) {
        case 'comparison':
            return 'history';
        case 'sample':
            return 'location';
        case 'derived-view':
            return 'layers';
        default:
            return 'link-external';
    }
}
