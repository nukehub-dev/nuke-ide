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
 * Bounded visualizer UI context.
 *
 * Owns view-state fields that are useful to prompt actions and recipe
 * execution but are not part of the persisted viewer state schema: the active
 * dataset/tab/path, the selected tally/score/field, the active color-by, the
 * camera pose, the latest probe summary, and the comparison pane count.
 *
 * View state stays imperative. This service only reads the active viewer
 * surface and publishes ids, labels, counts, and finite scalars; it never
 * copies matrices, tally arrays, or file contents. `refresh()` reads the
 * active surface on demand, so a color-by or probe change is reflected without
 * a widget-specific event bus.
 *
 * @module nuke-visualizer/browser/services
 */

import type { ApplicationShell } from '@theia/core/lib/browser';
import { DisposableCollection, type Disposable } from '@theia/core/lib/common/disposable';
import { Emitter, type Event } from '@theia/core/lib/common/event';
import * as path from 'path';
import { isWithinWorkspace } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { isComparisonViewHost } from '../viewer-core/comparison-session';
import type { ProbeSummary } from '../viewer-core/probe-model';
import { SOLID_COLOR, parseColorBy } from '../viewer-core/viewer-toolbar-model';
import type { ViewerSettingsSnapshot } from '../viewer-settings/viewer-settings-model';
import { isVisualizerUiSurface, type VisualizerUiSurface } from './visualizer-ui-surface';

/** Maximum entries kept in the visualizer selection. */
export const VIZ_UI_MAX_SELECTION = 20;

/** Maximum length of an id, label, field name, or view path kept in context. */
export const VIZ_UI_MAX_STRING = 256;

/** Maximum length of the active dataset path. */
export const VIZ_UI_MAX_PATH = 512;

/** Maximum probe point rows reported by the viewer. */
export const VIZ_UI_MAX_PROBE_POINTS = 100;

/** Maximum line-profile samples reported by the viewer. */
export const VIZ_UI_MAX_PROBE_SAMPLES = 10000;

/** Camera coordinates are rounded to keep the snapshot compact and stable. */
const CAMERA_DECIMALS = 6;

/** Upper bound for a camera coordinate (far outside any real dataset). */
const CAMERA_MAX_ABS = 1e12;

/** One bounded selection entry; ids and labels only. */
export interface VisualizerUiSelection {
    readonly kind: string;
    readonly id: string | number;
    readonly label?: string;
}

/** Active tab or panel. */
export interface VisualizerUiTab {
    readonly id: string;
    readonly label?: string;
}

/** Camera pose summary; no up vector, matrices, or zoom internals. */
export interface VisualizerUiCamera {
    readonly position?: readonly [number, number, number];
    readonly target?: readonly [number, number, number];
}

/** Probe summary re-exported with UI naming. */
export type VisualizerUiProbe = ProbeSummary;

/** Loaded comparison panes; the active pane label identifies this viewer. */
export interface VisualizerUiComparison {
    readonly paneCount: number;
    readonly activePane?: string;
}

/** Bounded visualizer view context. */
export interface VisualizerUiContext {
    readonly activeDataset?: string;
    readonly activeTab?: VisualizerUiTab;
    readonly activePath?: string;
    readonly selection?: readonly VisualizerUiSelection[];
    readonly activeField?: string;
    readonly camera?: VisualizerUiCamera;
    readonly probe?: VisualizerUiProbe;
    readonly comparison?: VisualizerUiComparison;
}

/** Partial update; an explicitly `undefined` value clears that field. */
export type VisualizerUiContextPatch = Partial<VisualizerUiContext>;

/** Reads the active statepoint file, when one is loaded. */
export type VisualizerUiDatasetProvider = () => string | undefined;

/** Reads the current workspace roots. */
export type VisualizerUiWorkspaceRootsProvider = () => readonly string[];

/**
 * Tracks the active visualizer surface and exposes a bounded UI context.
 *
 * The shell is optional so pure tests can drive updates directly; without a
 * shell the service still merges explicit updates and enforces every bound.
 */
export class VisualizerUiContextService implements Disposable {
    protected readonly toDispose = new DisposableCollection();
    protected readonly changeEmitter = new Emitter<void>();
    protected current: VisualizerUiContext = Object.freeze({});
    protected disposed = false;

    constructor(
        protected readonly shell?: ApplicationShell,
        protected readonly workspaceRoots: VisualizerUiWorkspaceRootsProvider = () => [],
        protected readonly activeDatasetProvider: VisualizerUiDatasetProvider = () => undefined
    ) {
        if (this.shell && typeof this.shell.onDidChangeActiveWidget === 'function') {
            this.toDispose.push(this.shell.onDidChangeActiveWidget(() => this.refresh()));
        }
        if (this.shell && typeof this.shell.onDidChangeCurrentWidget === 'function') {
            this.toDispose.push(this.shell.onDidChangeCurrentWidget(() => this.refresh()));
        }
    }

    readonly onDidChange: Event<void> = this.changeEmitter.event;

    /** Refresh from the active surface, then return the bounded snapshot. */
    getContext(): VisualizerUiContext {
        this.refresh(false);
        return this.current;
    }

    /** Last snapshot without reading the shell again. */
    read(): VisualizerUiContext {
        return this.current;
    }

    /**
     * Merge a bounded patch. Present keys replace the previous value; an
     * explicit `undefined` clears the key. Empty selections clear too.
     */
    update(patch: VisualizerUiContextPatch): void {
        if (this.disposed) {
            return;
        }
        const next: {
            activeDataset?: string;
            activeTab?: VisualizerUiTab;
            activePath?: string;
            selection?: readonly VisualizerUiSelection[];
            activeField?: string;
            camera?: VisualizerUiCamera;
            probe?: VisualizerUiProbe;
            comparison?: VisualizerUiComparison;
        } = {
            activeDataset: this.current.activeDataset,
            activeTab: this.current.activeTab,
            activePath: this.current.activePath,
            selection: this.current.selection,
            activeField: this.current.activeField,
            camera: this.current.camera,
            probe: this.current.probe,
            comparison: this.current.comparison
        };
        if (hasOwn(patch, 'activeDataset')) {
            next.activeDataset = this.boundDataset(patch.activeDataset);
        }
        if (hasOwn(patch, 'activeTab')) {
            next.activeTab = boundTab(patch.activeTab);
        }
        if (hasOwn(patch, 'activePath')) {
            next.activePath = boundText(patch.activePath, VIZ_UI_MAX_PATH);
        }
        if (hasOwn(patch, 'selection')) {
            next.selection = boundSelection(patch.selection);
        }
        if (hasOwn(patch, 'activeField')) {
            next.activeField = boundText(patch.activeField, VIZ_UI_MAX_STRING);
        }
        if (hasOwn(patch, 'camera')) {
            next.camera = boundCamera(patch.camera);
        }
        if (hasOwn(patch, 'probe')) {
            next.probe = boundProbe(patch.probe);
        }
        if (hasOwn(patch, 'comparison')) {
            next.comparison = boundComparison(patch.comparison);
        }
        this.commit(next, true);
    }

    /** Clear one or more fields. */
    clear(keys: readonly (keyof VisualizerUiContext)[]): void {
        const patch: VisualizerUiContextPatch = {};
        for (const key of keys) {
            (patch as Record<string, unknown>)[key] = undefined;
        }
        this.update(patch);
    }

    /** Replace the selection; an empty list clears it. */
    setSelection(selection: readonly VisualizerUiSelection[]): void {
        this.update({ selection });
    }

    /**
     * Read the active viewer surface and refresh view-state fields. A surface
     * without a Viewer Settings snapshot (the statepoint viewer) keeps its
     * externally published tally selection.
     */
    refresh(notify = true): void {
        if (this.disposed) {
            return;
        }
        const surface = this.activeSurface();
        const dataset = this.boundDataset(this.readDataset());
        if (!surface) {
            this.commit(
                {
                    activeDataset: dataset,
                    activeTab: undefined,
                    activePath: undefined,
                    selection: undefined,
                    activeField: undefined,
                    camera: undefined,
                    probe: undefined,
                    comparison: undefined
                },
                notify
            );
            return;
        }
        const snapshot = readSnapshot(surface);
        const viewState = readViewState(surface);
        const colorBy = snapshot?.colorBy?.value;
        const fieldSelection = colorBy === undefined ? undefined : selectionFromColorBy(colorBy);
        const currentSelection = this.current.selection;
        const nextSelection = snapshot?.colorBy === undefined ? currentSelection : fieldSelection;
        this.commit(
            {
                activeDataset: dataset,
                activeTab: boundTab({ id: surface.id, label: widgetLabel(surface) }),
                activePath: viewPath(surface),
                selection: nextSelection,
                activeField: colorBy === SOLID_COLOR ? undefined : boundText(colorBy, VIZ_UI_MAX_STRING),
                camera: boundCamera(viewState?.camera),
                probe: boundProbe(readProbe(surface)),
                comparison: readComparison(this.shell, surface)
            },
            notify
        );
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.toDispose.dispose();
        this.changeEmitter.dispose();
    }

    /** Active main-area surface with the sidebar-focus fallback. */
    protected activeSurface(): VisualizerUiSurface | undefined {
        if (!this.shell) {
            return undefined;
        }
        const active = this.shell.activeWidget;
        if (isVisualizerUiSurface(active)) {
            return active;
        }
        const current = this.shell.currentWidget;
        return isVisualizerUiSurface(current) ? current : undefined;
    }

    /** Dataset path restricted to the workspace when roots are known. */
    protected boundDataset(value: unknown): string | undefined {
        const candidate = boundText(value, VIZ_UI_MAX_PATH);
        if (candidate === undefined || !path.isAbsolute(candidate)) {
            return undefined;
        }
        const roots = this.roots();
        if (roots.length > 0 && !isWithinWorkspace(candidate, roots)) {
            return undefined;
        }
        return candidate;
    }

    /** Read the active dataset without letting a provider failure break context. */
    protected readDataset(): string | undefined {
        try {
            return this.activeDatasetProvider();
        } catch {
            return undefined;
        }
    }

    protected roots(): readonly string[] {
        try {
            const roots = this.workspaceRoots();
            return Array.isArray(roots) ? roots.filter((root) => typeof root === 'string' && path.isAbsolute(root)) : [];
        } catch {
            return [];
        }
    }

    protected commit(next: VisualizerUiContext, notify: boolean): void {
        const normalized = freezeContext(next);
        if (contextEquals(this.current, normalized)) {
            return;
        }
        this.current = normalized;
        if (notify) {
            this.changeEmitter.fire();
        }
    }
}

function hasOwn(value: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(value, key);
}

function readSnapshot(surface: VisualizerUiSurface): ViewerSettingsSnapshot | undefined {
    try {
        return surface.getViewerSettingsSnapshot?.();
    } catch {
        return undefined;
    }
}

function readViewState(surface: VisualizerUiSurface): ReturnType<NonNullable<VisualizerUiSurface['getViewerState']>> | undefined {
    try {
        return surface.getViewerState?.();
    } catch {
        return undefined;
    }
}

function readProbe(surface: VisualizerUiSurface): VisualizerUiProbe | undefined {
    try {
        return surface.getProbeSummary?.();
    } catch {
        return undefined;
    }
}

function widgetLabel(surface: VisualizerUiSurface): string | undefined {
    const widget = surface as VisualizerUiSurface & { readonly title?: { readonly label?: unknown } };
    return typeof widget.title?.label === 'string' ? widget.title.label : undefined;
}

/** Stable view path for the focused visualizer surface. */
function viewPath(surface: VisualizerUiSurface): string {
    const kind = surface.id.startsWith('openmc-statepoint-viewer-widget') ? 'statepoint' : 'viewer';
    return `viz://${kind}/${encodeURIComponent(surface.id)}`;
}

function selectionFromColorBy(colorBy: string): readonly VisualizerUiSelection[] | undefined {
    if (colorBy === SOLID_COLOR) {
        return undefined;
    }
    const parsed = parseColorBy(colorBy);
    if (parsed.kind === 'solid' || parsed.arrayName === null) {
        // Categorical DAGMC modes are color modes, not dataset fields.
        return undefined;
    }
    return [{ kind: 'field', id: parsed.arrayName, label: colorBy }];
}

function boundText(value: unknown, max: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        return undefined;
    }
    return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function boundTab(value: VisualizerUiTab | undefined): VisualizerUiTab | undefined {
    if (value === undefined) {
        return undefined;
    }
    const id = boundText(value.id, VIZ_UI_MAX_STRING);
    if (id === undefined) {
        return undefined;
    }
    const label = boundText(value.label, VIZ_UI_MAX_STRING);
    return label === undefined ? { id } : { id, label };
}

function boundSelection(value: readonly VisualizerUiSelection[] | undefined): readonly VisualizerUiSelection[] | undefined {
    if (!Array.isArray(value) || value.length === 0) {
        return undefined;
    }
    const seen = new Set<string>();
    const entries: VisualizerUiSelection[] = [];
    for (const entry of value) {
        if (entries.length >= VIZ_UI_MAX_SELECTION) {
            break;
        }
        if (entry === null || typeof entry !== 'object') {
            continue;
        }
        const kind = boundText(entry.kind, 64);
        let id: string | number | undefined;
        if (typeof entry.id === 'number' && Number.isFinite(entry.id)) {
            id = entry.id;
        } else {
            id = boundText(entry.id, 128);
        }
        if (kind === undefined || id === undefined) {
            continue;
        }
        const key = `${kind}\u0000${String(id)}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        const label = boundText(entry.label, VIZ_UI_MAX_STRING);
        entries.push(label === undefined ? { kind, id } : { kind, id, label });
    }
    return entries.length === 0 ? undefined : entries;
}

function boundCamera(value: VisualizerUiCamera | undefined): VisualizerUiCamera | undefined {
    if (value === undefined || value === null || typeof value !== 'object') {
        return undefined;
    }
    const position = boundTriple(value.position);
    const target = boundTriple(value.target);
    if (position === undefined && target === undefined) {
        return undefined;
    }
    return { position, target };
}

function boundTriple(value: readonly number[] | undefined): readonly [number, number, number] | undefined {
    if (!Array.isArray(value) || value.length !== 3) {
        return undefined;
    }
    const [x, y, z] = value;
    if (
        ![x, y, z].every(
            (component) => typeof component === 'number' && Number.isFinite(component) && Math.abs(component) <= CAMERA_MAX_ABS
        )
    ) {
        return undefined;
    }
    const round = (component: number): number => Number(component.toFixed(CAMERA_DECIMALS));
    return Object.freeze([round(x), round(y), round(z)]) as readonly [number, number, number];
}

function boundProbe(value: VisualizerUiProbe | undefined): VisualizerUiProbe | undefined {
    if (value === undefined || value === null || typeof value !== 'object') {
        return undefined;
    }
    const pointCount = boundCount(value.pointCount, VIZ_UI_MAX_PROBE_POINTS);
    const lastValue =
        value.lastPoint !== undefined &&
        value.lastPoint !== null &&
        typeof value.lastPoint.value === 'number' &&
        Number.isFinite(value.lastPoint.value)
            ? value.lastPoint.value
            : undefined;
    const lastPoint =
        lastValue === undefined
            ? undefined
            : {
                  array: boundText(value.lastPoint?.array, VIZ_UI_MAX_STRING),
                  value: lastValue
              };
    const line =
        value.line === undefined || value.line === null
            ? undefined
            : {
                  array: boundText(value.line.array, VIZ_UI_MAX_STRING) ?? '',
                  samples: boundCount(value.line.samples, VIZ_UI_MAX_PROBE_SAMPLES),
                  min: typeof value.line.min === 'number' && Number.isFinite(value.line.min) ? value.line.min : undefined,
                  max: typeof value.line.max === 'number' && Number.isFinite(value.line.max) ? value.line.max : undefined
              };
    const normalizedLine = line === undefined || line.array === '' ? undefined : line;
    const normalizedPoint =
        lastPoint === undefined || (lastPoint.array === undefined && lastPoint.value === undefined) ? undefined : lastPoint;
    if (pointCount === 0 && normalizedLine === undefined) {
        return undefined;
    }
    return {
        pointCount,
        lastPoint: normalizedPoint,
        line: normalizedLine
    };
}

function boundCount(value: unknown, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        return 0;
    }
    return Math.min(max, Math.floor(value));
}

function boundComparison(value: VisualizerUiComparison | undefined): VisualizerUiComparison | undefined {
    if (value === undefined || value === null || typeof value !== 'object') {
        return undefined;
    }
    const paneCount = boundCount(value.paneCount, 4);
    if (paneCount < 2) {
        return undefined;
    }
    return { paneCount, activePane: boundText(value.activePane, 16) };
}

function readComparison(shell: ApplicationShell | undefined, surface: VisualizerUiSurface): VisualizerUiComparison | undefined {
    if (!shell || !isComparisonViewHost(surface)) {
        return undefined;
    }
    let activeView: ReturnType<typeof surface.getComparisonView>;
    try {
        activeView = surface.getComparisonView();
    } catch {
        return undefined;
    }
    if (!activeView) {
        return undefined;
    }
    const paneCount = shell.getWidgets('main').filter((widget) => {
        if (!isComparisonViewHost(widget)) {
            return false;
        }
        try {
            return widget.getComparisonView()?.sessionId === activeView.sessionId;
        } catch {
            return false;
        }
    }).length;
    return boundComparison({ paneCount, activePane: activeView.label });
}

function freezeContext(value: VisualizerUiContext): VisualizerUiContext {
    const context: {
        activeDataset?: string;
        activeTab?: VisualizerUiTab;
        activePath?: string;
        selection?: readonly VisualizerUiSelection[];
        activeField?: string;
        camera?: VisualizerUiCamera;
        probe?: VisualizerUiProbe;
        comparison?: VisualizerUiComparison;
    } = {};
    if (value.activeDataset !== undefined) {
        context.activeDataset = value.activeDataset;
    }
    if (value.activeTab !== undefined) {
        context.activeTab = Object.freeze({ ...value.activeTab });
    }
    if (value.activePath !== undefined) {
        context.activePath = value.activePath;
    }
    if (value.selection !== undefined && value.selection.length > 0) {
        context.selection = Object.freeze(value.selection.map((entry) => Object.freeze({ ...entry })));
    }
    if (value.activeField !== undefined) {
        context.activeField = value.activeField;
    }
    if (value.camera !== undefined) {
        context.camera = Object.freeze({ ...value.camera });
    }
    if (value.probe !== undefined) {
        context.probe = Object.freeze({
            ...value.probe,
            lastPoint: value.probe.lastPoint === undefined ? undefined : Object.freeze({ ...value.probe.lastPoint }),
            line: value.probe.line === undefined ? undefined : Object.freeze({ ...value.probe.line })
        });
    }
    if (value.comparison !== undefined) {
        context.comparison = Object.freeze({ ...value.comparison });
    }
    return Object.freeze(context);
}

function contextEquals(left: VisualizerUiContext, right: VisualizerUiContext): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}
