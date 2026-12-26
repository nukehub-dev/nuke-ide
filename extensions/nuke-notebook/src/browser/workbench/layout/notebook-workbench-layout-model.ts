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
 * Pure editor-local layout policy for the Nuke Notebook Workbench.
 *
 * The layout owns pane intent, preferred widths, responsive collapse and
 * transient narrow-width sheets. It never reads notebook content, cell
 * handles, runtime ids or filesystem paths and is never serialized into an
 * `.ipynb` document.
 *
 * @module nuke-notebook/browser/workbench/layout
 */

export type WorkbenchPaneId = 'outline' | 'inspector';
export type WorkbenchInspectorTab = 'session' | 'pins' | 'variables';
export type WorkbenchResponsiveMode = 'wide' | 'medium' | 'narrow' | 'compact';

export const WORKBENCH_LAYOUT_LIMITS = {
    outline: { defaultWidth: 208, minWidth: 184, maxWidth: 280 },
    inspector: { defaultWidth: 284, minWidth: 248, maxWidth: 340 },
    wideBreakpoint: 1120,
    mediumBreakpoint: 800,
    narrowBreakpoint: 480,
    minCenterWide: 600,
    minCenterMedium: 520,
    fallbackEditorWidth: 1272,
    sheetWidth: 320,
    persistenceKey: 'nuke.notebook.workbench.layout.v1'
} as const;

export interface WorkbenchPaneResize {
    readonly pane: WorkbenchPaneId;
    readonly startWidth: number;
    readonly previewWidth: number;
}

export interface WorkbenchLayoutState {
    readonly outlineRequested: boolean;
    readonly inspectorRequested: boolean;
    readonly outlineWidth: number;
    readonly inspectorWidth: number;
    readonly activeInspectorTab: WorkbenchInspectorTab;
    readonly lastOpenedPane: WorkbenchPaneId;
    readonly sheetPane?: WorkbenchPaneId;
    readonly editorWidth: number;
    readonly resizing?: WorkbenchPaneResize;
}

export type WorkbenchLayoutAction =
    | { readonly type: 'set-editor-width'; readonly width: number }
    | { readonly type: 'toggle-pane'; readonly pane: WorkbenchPaneId }
    | { readonly type: 'open-pane'; readonly pane: WorkbenchPaneId }
    | { readonly type: 'close-pane'; readonly pane: WorkbenchPaneId }
    | { readonly type: 'set-active-inspector-tab'; readonly tab: WorkbenchInspectorTab }
    | { readonly type: 'open-inspector-tab'; readonly tab: WorkbenchInspectorTab }
    | { readonly type: 'begin-resize'; readonly pane: WorkbenchPaneId }
    | { readonly type: 'preview-resize'; readonly pane: WorkbenchPaneId; readonly width: number }
    | { readonly type: 'commit-resize'; readonly pane: WorkbenchPaneId }
    | { readonly type: 'cancel-resize' }
    | { readonly type: 'reset-width'; readonly pane: WorkbenchPaneId }
    | { readonly type: 'notebook-changed' };

export interface DerivedWorkbenchLayout {
    readonly mode: WorkbenchResponsiveMode;
    readonly editorWidth: number;
    readonly outlineMode: 'hidden' | 'inline' | 'sheet';
    readonly inspectorMode: 'hidden' | 'inline' | 'sheet';
    readonly outlineVisible: boolean;
    readonly inspectorVisible: boolean;
    readonly outlineWidth: number;
    readonly inspectorWidth: number;
    readonly centerWidth: number;
    readonly sheetFullWidth: boolean;
    readonly canResizeOutline: boolean;
    readonly canResizeInspector: boolean;
}

export interface PersistedWorkbenchLayout {
    readonly outlineRequested: boolean;
    readonly inspectorRequested: boolean;
    readonly outlineWidth: number;
    readonly inspectorWidth: number;
    readonly activeInspectorTab: WorkbenchInspectorTab;
    readonly lastOpenedPane: WorkbenchPaneId;
}

const DEFAULT_EDITOR_WIDTH = WORKBENCH_LAYOUT_LIMITS.fallbackEditorWidth;

export function createDefaultWorkbenchLayoutState(): WorkbenchLayoutState {
    return {
        outlineRequested: true,
        inspectorRequested: true,
        outlineWidth: WORKBENCH_LAYOUT_LIMITS.outline.defaultWidth,
        inspectorWidth: WORKBENCH_LAYOUT_LIMITS.inspector.defaultWidth,
        activeInspectorTab: 'session',
        lastOpenedPane: 'outline',
        editorWidth: 0
    };
}

function finitePositive(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function clamp(value: number, minimum: number, maximum: number): number {
    if (maximum < minimum) {
        return minimum;
    }
    return Math.min(maximum, Math.max(minimum, value));
}

export function resolveResponsiveMode(editorWidth: number): WorkbenchResponsiveMode {
    const width = finitePositive(editorWidth) ?? DEFAULT_EDITOR_WIDTH;
    if (width >= WORKBENCH_LAYOUT_LIMITS.wideBreakpoint) {
        return 'wide';
    }
    if (width >= WORKBENCH_LAYOUT_LIMITS.mediumBreakpoint) {
        return 'medium';
    }
    if (width >= WORKBENCH_LAYOUT_LIMITS.narrowBreakpoint) {
        return 'narrow';
    }
    return 'compact';
}

function boundsFor(pane: WorkbenchPaneId): { readonly defaultWidth: number; readonly minWidth: number; readonly maxWidth: number } {
    return pane === 'outline' ? WORKBENCH_LAYOUT_LIMITS.outline : WORKBENCH_LAYOUT_LIMITS.inspector;
}

export function clampPaneWidth(pane: WorkbenchPaneId, width: number): number {
    const bounds = boundsFor(pane);
    const candidate = finitePositive(width) ?? bounds.defaultWidth;
    return clamp(candidate, bounds.minWidth, bounds.maxWidth);
}

function effectiveEditorWidth(state: WorkbenchLayoutState): number {
    return finitePositive(state.editorWidth) ?? DEFAULT_EDITOR_WIDTH;
}

function stateWidthFor(state: WorkbenchLayoutState, pane: WorkbenchPaneId): number {
    const base = pane === 'outline' ? state.outlineWidth : state.inspectorWidth;
    if (state.resizing && state.resizing.pane === pane) {
        return clampPaneWidth(pane, state.resizing.previewWidth);
    }
    return clampPaneWidth(pane, base);
}

function withPaneWidth(state: WorkbenchLayoutState, pane: WorkbenchPaneId, width: number): WorkbenchLayoutState {
    const clamped = clampPaneWidth(pane, width);
    return pane === 'outline' ? { ...state, outlineWidth: clamped } : { ...state, inspectorWidth: clamped };
}

/**
 * Compute the effective layout from intent, preferred widths and editor width.
 *
 * Policy:
 * - >=1120: both requested panes inline while the center keeps >=600px.
 * - 800-1119: one inline pane (last explicitly opened) while the center keeps >=520px.
 * - 480-799: full-width notebook with one dismissible overlay sheet on demand.
 * - <480: full-width in-editor panel with labelled back/close affordance.
 */
export function deriveWorkbenchLayout(state: WorkbenchLayoutState): DerivedWorkbenchLayout {
    const editorWidth = effectiveEditorWidth(state);
    const mode = resolveResponsiveMode(editorWidth);
    const outlinePreferred = stateWidthFor(state, 'outline');
    const inspectorPreferred = stateWidthFor(state, 'inspector');
    const resizingPane = state.resizing?.pane;

    const hidden = (): DerivedWorkbenchLayout => ({
        mode,
        editorWidth,
        outlineMode: 'hidden',
        inspectorMode: 'hidden',
        outlineVisible: false,
        inspectorVisible: false,
        outlineWidth: 0,
        inspectorWidth: 0,
        centerWidth: editorWidth,
        sheetFullWidth: mode === 'compact',
        canResizeOutline: false,
        canResizeInspector: false
    });

    if (mode === 'narrow' || mode === 'compact') {
        if (!state.sheetPane) {
            return hidden();
        }
        const sheetPane = state.sheetPane;
        return {
            mode,
            editorWidth,
            outlineMode: sheetPane === 'outline' ? 'sheet' : 'hidden',
            inspectorMode: sheetPane === 'inspector' ? 'sheet' : 'hidden',
            outlineVisible: sheetPane === 'outline',
            inspectorVisible: sheetPane === 'inspector',
            outlineWidth: sheetPane === 'outline' ? outlinePreferred : 0,
            inspectorWidth: sheetPane === 'inspector' ? inspectorPreferred : 0,
            centerWidth: editorWidth,
            sheetFullWidth: mode === 'compact',
            canResizeOutline: false,
            canResizeInspector: false
        };
    }

    const compactWidth = (pane: WorkbenchPaneId, preferred: number, maxWidth: number): number => {
        const bounds = boundsFor(pane);
        const available = Math.max(bounds.minWidth, maxWidth);
        return clamp(preferred, bounds.minWidth, Math.min(bounds.maxWidth, available));
    };

    if (mode === 'medium') {
        const requested = state.inspectorRequested || state.outlineRequested;
        if (!requested) {
            return hidden();
        }
        const preferredPane: WorkbenchPaneId =
            state.inspectorRequested && state.outlineRequested ? state.lastOpenedPane : state.inspectorRequested ? 'inspector' : 'outline';
        const preferredWidth = preferredPane === 'outline' ? outlinePreferred : inspectorPreferred;
        const maxWidth = editorWidth - WORKBENCH_LAYOUT_LIMITS.minCenterMedium;
        const bounds = boundsFor(preferredPane);
        if (maxWidth < bounds.minWidth) {
            return hidden();
        }
        const width = compactWidth(preferredPane, preferredWidth, maxWidth);
        return {
            mode,
            editorWidth,
            outlineMode: preferredPane === 'outline' ? 'inline' : 'hidden',
            inspectorMode: preferredPane === 'inspector' ? 'inline' : 'hidden',
            outlineVisible: preferredPane === 'outline',
            inspectorVisible: preferredPane === 'inspector',
            outlineWidth: preferredPane === 'outline' ? width : 0,
            inspectorWidth: preferredPane === 'inspector' ? width : 0,
            centerWidth: editorWidth - width,
            sheetFullWidth: false,
            canResizeOutline: preferredPane === 'outline',
            canResizeInspector: preferredPane === 'inspector'
        };
    }

    // Wide layout.
    if (!state.outlineRequested && !state.inspectorRequested) {
        return hidden();
    }
    if (state.outlineRequested && state.inspectorRequested) {
        const minimumSum = WORKBENCH_LAYOUT_LIMITS.outline.minWidth + WORKBENCH_LAYOUT_LIMITS.inspector.minWidth;
        const budget = editorWidth - WORKBENCH_LAYOUT_LIMITS.minCenterWide;
        if (budget >= minimumSum) {
            let left = outlinePreferred;
            let right = inspectorPreferred;
            if (left + right > budget) {
                if (resizingPane === 'outline') {
                    // The pane being dragged keeps the pointer-controlled width while
                    // the opposite pane yields down to its minimum first.
                    left = clamp(
                        outlinePreferred,
                        WORKBENCH_LAYOUT_LIMITS.outline.minWidth,
                        budget - WORKBENCH_LAYOUT_LIMITS.inspector.minWidth
                    );
                    right = clamp(
                        Math.min(inspectorPreferred, budget - left),
                        WORKBENCH_LAYOUT_LIMITS.inspector.minWidth,
                        WORKBENCH_LAYOUT_LIMITS.inspector.maxWidth
                    );
                    left = clamp(budget - right, WORKBENCH_LAYOUT_LIMITS.outline.minWidth, WORKBENCH_LAYOUT_LIMITS.outline.maxWidth);
                } else if (resizingPane === 'inspector') {
                    right = clamp(
                        inspectorPreferred,
                        WORKBENCH_LAYOUT_LIMITS.inspector.minWidth,
                        budget - WORKBENCH_LAYOUT_LIMITS.outline.minWidth
                    );
                    left = clamp(
                        Math.min(outlinePreferred, budget - right),
                        WORKBENCH_LAYOUT_LIMITS.outline.minWidth,
                        WORKBENCH_LAYOUT_LIMITS.outline.maxWidth
                    );
                    right = clamp(budget - left, WORKBENCH_LAYOUT_LIMITS.inspector.minWidth, WORKBENCH_LAYOUT_LIMITS.inspector.maxWidth);
                } else {
                    const extra = budget - minimumSum;
                    const preferredExtra =
                        outlinePreferred -
                        WORKBENCH_LAYOUT_LIMITS.outline.minWidth +
                        (inspectorPreferred - WORKBENCH_LAYOUT_LIMITS.inspector.minWidth);
                    const ratio = preferredExtra > 0 ? Math.max(0, Math.min(1, extra / preferredExtra)) : 0;
                    left = WORKBENCH_LAYOUT_LIMITS.outline.minWidth + (outlinePreferred - WORKBENCH_LAYOUT_LIMITS.outline.minWidth) * ratio;
                    right =
                        WORKBENCH_LAYOUT_LIMITS.inspector.minWidth +
                        (inspectorPreferred - WORKBENCH_LAYOUT_LIMITS.inspector.minWidth) * ratio;
                }
            }
            const leftWidth = Math.floor(left);
            const rightWidth = Math.floor(right);
            return {
                mode,
                editorWidth,
                outlineMode: 'inline',
                inspectorMode: 'inline',
                outlineVisible: true,
                inspectorVisible: true,
                outlineWidth: leftWidth,
                inspectorWidth: rightWidth,
                centerWidth: editorWidth - leftWidth - rightWidth,
                sheetFullWidth: false,
                canResizeOutline: true,
                canResizeInspector: true
            };
        }
        // Not enough room for both minimum panes: temporarily keep only the last opened pane.
        const kept: WorkbenchPaneId = state.lastOpenedPane;
        const width = stateWidthFor(state, kept);
        return {
            mode,
            editorWidth,
            outlineMode: kept === 'outline' ? 'inline' : 'hidden',
            inspectorMode: kept === 'inspector' ? 'inline' : 'hidden',
            outlineVisible: kept === 'outline',
            inspectorVisible: kept === 'inspector',
            outlineWidth: kept === 'outline' ? width : 0,
            inspectorWidth: kept === 'inspector' ? width : 0,
            centerWidth: editorWidth - width,
            sheetFullWidth: false,
            canResizeOutline: kept === 'outline',
            canResizeInspector: kept === 'inspector'
        };
    }

    const pane: WorkbenchPaneId = state.outlineRequested ? 'outline' : 'inspector';
    const preferredWidth = pane === 'outline' ? outlinePreferred : inspectorPreferred;
    const maxWidth = editorWidth - WORKBENCH_LAYOUT_LIMITS.minCenterWide;
    const bounds = boundsFor(pane);
    if (maxWidth < bounds.minWidth) {
        return hidden();
    }
    const width = compactWidth(pane, preferredWidth, maxWidth);
    return {
        mode,
        editorWidth,
        outlineMode: pane === 'outline' ? 'inline' : 'hidden',
        inspectorMode: pane === 'inspector' ? 'inline' : 'hidden',
        outlineVisible: pane === 'outline',
        inspectorVisible: pane === 'inspector',
        outlineWidth: pane === 'outline' ? width : 0,
        inspectorWidth: pane === 'inspector' ? width : 0,
        centerWidth: editorWidth - width,
        sheetFullWidth: false,
        canResizeOutline: pane === 'outline',
        canResizeInspector: pane === 'inspector'
    };
}

/** Maximum pane width that still preserves the minimum center and other pane. */
export function resolveMaxPaneWidth(state: WorkbenchLayoutState, pane: WorkbenchPaneId): number {
    const derived = deriveWorkbenchLayout(state);
    const bounds = boundsFor(pane);
    const other = pane === 'outline' ? 'inspector' : 'outline';
    const otherVisible = other === 'outline' ? derived.outlineVisible : derived.inspectorVisible;
    const minimumCenter = derived.mode === 'medium' ? WORKBENCH_LAYOUT_LIMITS.minCenterMedium : WORKBENCH_LAYOUT_LIMITS.minCenterWide;
    if (derived.mode === 'medium' || derived.mode === 'narrow' || derived.mode === 'compact') {
        const max = derived.editorWidth - minimumCenter;
        return Math.max(bounds.minWidth, Math.min(bounds.maxWidth, max));
    }
    if (otherVisible && derived.outlineVisible && derived.inspectorVisible) {
        // The opposite pane can shrink to its own minimum while this pane grows.
        const otherMinimum = boundsFor(other).minWidth;
        const max = derived.editorWidth - minimumCenter - otherMinimum;
        return Math.max(bounds.minWidth, Math.min(bounds.maxWidth, max));
    }
    const max = derived.editorWidth - minimumCenter;
    return Math.max(bounds.minWidth, Math.min(bounds.maxWidth, max));
}

function clearTransient(state: WorkbenchLayoutState): WorkbenchLayoutState {
    if (!state.sheetPane && !state.resizing) {
        return state;
    }
    const { sheetPane: _sheet, resizing: _resizing, ...rest } = state;
    return rest;
}

export function reduceWorkbenchLayout(state: WorkbenchLayoutState, action: WorkbenchLayoutAction): WorkbenchLayoutState {
    switch (action.type) {
        case 'set-editor-width': {
            const width = finitePositive(action.width);
            if (width === undefined) {
                return state;
            }
            const rounded = Math.round(width * 100) / 100;
            if (state.editorWidth === rounded) {
                return state;
            }
            const derivedBefore = deriveWorkbenchLayout(state);
            const next: WorkbenchLayoutState = { ...state, editorWidth: rounded };
            const derivedAfter = deriveWorkbenchLayout(next);
            // Crossing into or out of sheet/compact modes dismisses transient sheets and resizes.
            if (
                (derivedBefore.mode === 'narrow' || derivedBefore.mode === 'compact') !==
                (derivedAfter.mode === 'narrow' || derivedAfter.mode === 'compact')
            ) {
                return clearTransient(next);
            }
            return next;
        }
        case 'toggle-pane': {
            const derived = deriveWorkbenchLayout(state);
            const visible = action.pane === 'outline' ? derived.outlineVisible : derived.inspectorVisible;
            if (visible) {
                return reduceWorkbenchLayout(state, { type: 'close-pane', pane: action.pane });
            }
            return reduceWorkbenchLayout(state, { type: 'open-pane', pane: action.pane });
        }
        case 'open-pane': {
            const derived = deriveWorkbenchLayout(state);
            const base: WorkbenchLayoutState = {
                ...state,
                outlineRequested: action.pane === 'outline' ? true : state.outlineRequested,
                inspectorRequested: action.pane === 'inspector' ? true : state.inspectorRequested,
                lastOpenedPane: action.pane,
                resizing: undefined
            };
            if (derived.mode === 'narrow' || derived.mode === 'compact') {
                return { ...base, sheetPane: action.pane };
            }
            return { ...base, sheetPane: undefined };
        }
        case 'close-pane': {
            const derived = deriveWorkbenchLayout(state);
            if (derived.mode === 'narrow' || derived.mode === 'compact') {
                if (state.sheetPane && state.sheetPane !== action.pane) {
                    return state;
                }
                // A narrow sheet is transient: closing it does not discard the
                // user's wide-width pane preference.
                return {
                    ...state,
                    sheetPane: undefined,
                    resizing: undefined
                };
            }
            return {
                ...state,
                sheetPane: undefined,
                resizing: state.resizing?.pane === action.pane ? undefined : state.resizing,
                outlineRequested: action.pane === 'outline' ? false : state.outlineRequested,
                inspectorRequested: action.pane === 'inspector' ? false : state.inspectorRequested
            };
        }
        case 'set-active-inspector-tab':
            return state.activeInspectorTab === action.tab ? state : { ...state, activeInspectorTab: action.tab };
        case 'open-inspector-tab': {
            const derived = deriveWorkbenchLayout(state);
            return {
                ...state,
                activeInspectorTab: action.tab,
                inspectorRequested: true,
                lastOpenedPane: 'inspector',
                ...(derived.mode === 'narrow' || derived.mode === 'compact' ? { sheetPane: 'inspector' as const } : {})
            };
        }
        case 'begin-resize': {
            const derived = deriveWorkbenchLayout(state);
            const allowed = action.pane === 'outline' ? derived.canResizeOutline : derived.canResizeInspector;
            if (!allowed) {
                return state;
            }
            const startWidth = action.pane === 'outline' ? derived.outlineWidth : derived.inspectorWidth;
            return {
                ...state,
                resizing: { pane: action.pane, startWidth, previewWidth: startWidth }
            };
        }
        case 'preview-resize': {
            if (!state.resizing || state.resizing.pane !== action.pane) {
                return state;
            }
            const max = resolveMaxPaneWidth(state, action.pane);
            const bounds = boundsFor(action.pane);
            const previewWidth = Math.round(clamp(action.width, bounds.minWidth, max));
            if (previewWidth === state.resizing.previewWidth) {
                return state;
            }
            return { ...state, resizing: { ...state.resizing, previewWidth } };
        }
        case 'commit-resize': {
            if (!state.resizing || state.resizing.pane !== action.pane) {
                return state;
            }
            const committed = withPaneWidth(state, action.pane, state.resizing.previewWidth);
            const { resizing: _resizing, ...rest } = committed;
            return rest;
        }
        case 'cancel-resize': {
            if (!state.resizing) {
                return state;
            }
            const { resizing: _resizing, ...rest } = state;
            return rest;
        }
        case 'reset-width': {
            const defaultWidth = boundsFor(action.pane).defaultWidth;
            const next = withPaneWidth(state, action.pane, defaultWidth);
            if (next.resizing?.pane === action.pane) {
                return { ...next, resizing: { ...next.resizing, previewWidth: defaultWidth } };
            }
            return next;
        }
        case 'notebook-changed':
            return clearTransient(state);
        default:
            return state;
    }
}

/** Extract only safe, non-document-specific layout preferences for local storage. */
export function toPersistedWorkbenchLayout(state: WorkbenchLayoutState): PersistedWorkbenchLayout {
    return {
        outlineRequested: state.outlineRequested,
        inspectorRequested: state.inspectorRequested,
        outlineWidth: clampPaneWidth('outline', state.outlineWidth),
        inspectorWidth: clampPaneWidth('inspector', state.inspectorWidth),
        activeInspectorTab:
            state.activeInspectorTab === 'pins' || state.activeInspectorTab === 'variables' ? state.activeInspectorTab : 'session',
        lastOpenedPane: state.lastOpenedPane === 'inspector' ? 'inspector' : 'outline'
    };
}

/** Validate an untrusted persisted payload; invalid fields fall back to defaults. */
export function resolvePersistedWorkbenchLayout(raw: unknown): WorkbenchLayoutState {
    const defaults = createDefaultWorkbenchLayoutState();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return defaults;
    }
    const record = raw as Record<string, unknown>;
    const outlineWidth = finitePositive(record.outlineWidth);
    const inspectorWidth = finitePositive(record.inspectorWidth);
    const activeInspectorTab: WorkbenchInspectorTab =
        record.activeInspectorTab === 'pins' || record.activeInspectorTab === 'variables' ? record.activeInspectorTab : 'session';
    const lastOpenedPane: WorkbenchPaneId = record.lastOpenedPane === 'inspector' ? 'inspector' : 'outline';
    return {
        ...defaults,
        outlineRequested: typeof record.outlineRequested === 'boolean' ? record.outlineRequested : defaults.outlineRequested,
        inspectorRequested: typeof record.inspectorRequested === 'boolean' ? record.inspectorRequested : defaults.inspectorRequested,
        outlineWidth: clampPaneWidth('outline', outlineWidth ?? defaults.outlineWidth),
        inspectorWidth: clampPaneWidth('inspector', inspectorWidth ?? defaults.inspectorWidth),
        activeInspectorTab,
        lastOpenedPane
    };
}
