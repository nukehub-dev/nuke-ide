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
 * Structural surface shared by the visualizer UI context and recipe executor.
 *
 * Widgets are addressed by the small viewer-state surface they already expose
 * (Viewer Settings snapshot, viewer state, probe summary) instead of importing
 * concrete React widget classes. The contract stays structural so tests can
 * use plain fakes and the context service never pulls the three.js widget
 * chain into nuke-core's context aggregation.
 *
 * View state is imperative UI state; these surfaces are read-only views over
 * it and never document/schema state.
 *
 * @module nuke-visualizer/browser/services
 */

import type { ProbeSummary } from '../viewer-core/probe-model';
import type { ViewerSettingsHost } from '../viewer-settings/viewer-settings-model';

/** Base widget ids that are visualizer surfaces even without a Viewer Settings host. */
export const VISUALIZER_SURFACE_WIDGET_IDS: readonly string[] = [
    'openmc-statepoint-viewer-widget',
    'openmc-tally-series-widget',
    'openmc-plot-widget',
    'openmc-heatmap-widget',
    'openmc-depletion-widget',
    'openmc-depletion-compare-widget',
    'openmc-geometry-tree-widget',
    'openmc-overlap-widget',
    'openmc-material-explorer',
    'openmc-particle-restart-widget',
    'openmc-nuclear-data-widget',
    'openmc-tally-tree-widget',
    'exodus-time-slider-widget',
    'xdmf-viewer-widget'
];

/** Read-only view surface used by the UI context service. */
export interface VisualizerUiSurface {
    readonly id: string;
    getViewerSettingsSnapshot?(): ReturnType<ViewerSettingsHost['getViewerSettingsSnapshot']>;
    getViewerState?(): ReturnType<NonNullable<ViewerSettingsHost['getViewerState']>>;
    getProbeSummary?(): ProbeSummary | undefined;
}

/** A viewer surface that can also apply recipe view steps. */
export interface VisualizerViewSurface extends VisualizerUiSurface {
    applyViewerSettings(patch: Parameters<ViewerSettingsHost['applyViewerSettings']>[0]): void;
    fitView?(): void;
    snapViewerTo?(direction: readonly [number, number, number]): void;
    openProbeTool?(): void;
}

/** Whether a widget id belongs to a visualizer surface (instance suffixes included). */
export function isVisualizerSurfaceWidgetId(id: string | undefined): boolean {
    if (typeof id !== 'string' || id.length === 0) {
        return false;
    }
    return VISUALIZER_SURFACE_WIDGET_IDS.some((base) => id === base || id.startsWith(`${base}:`));
}

/** Whether a widget exposes the visualizer UI surface. */
export function isVisualizerUiSurface(value: unknown): value is VisualizerUiSurface {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const surface = value as Partial<VisualizerUiSurface>;
    if (typeof surface.id !== 'string' || surface.id.length === 0) {
        return false;
    }
    return (
        typeof surface.getViewerSettingsSnapshot === 'function' ||
        typeof surface.getViewerState === 'function' ||
        isVisualizerSurfaceWidgetId(surface.id)
    );
}

/** Whether a widget can apply color-by/camera/clip/probe recipe steps. */
export function isVisualizerViewSurface(value: unknown): value is VisualizerViewSurface {
    if (!isVisualizerUiSurface(value)) {
        return false;
    }
    return typeof (value as Partial<VisualizerViewSurface>).applyViewerSettings === 'function';
}
