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

import * as React from 'react';
import { injectable, inject, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { ApplicationShell, Message, Widget } from '@theia/core/lib/browser';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { codicon } from '@theia/core/lib/browser/widgets/widget';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { formatDatasetNumber } from '../../../../viewer-core/dataset-inspector';
import { SlicePreview } from '../../../../viewer-settings/slice-preview';
import { isSlicePaneHost, paintSlicePlane, resolveSlicePaneState, SlicePaneHost, SlicePanePlane } from './slice-pane-model';
import './slice-pane.css';

/**
 * Slice View sidebar panel: read-only 2D heatmaps of the active viewer's
 * slice planes (single Parallel plane, or the three Ortho planes stacked).
 *
 * Binding follows the Viewer Settings / Dataset Inspector pattern: the
 * pane binds once to the active viewer tab that exposes the settings host
 * surface (active wins, else current, else the main area's selected tab),
 * stays put while the pane itself has focus, and drops to the muted hint
 * when the bound tab closes. Every render re-reads a fresh snapshot (and
 * the host's dataset bounds for axis labels) and repaints through the pure
 * model; the host's settings-changed event re-renders the pane on edits.
 * The pane never writes settings and never moves the 3D camera — all
 * controls live in Viewer Settings → Slice planes.
 */
@injectable()
export class SlicePaneWidget extends ReactWidget {
    static readonly ID = 'nuke-visualizer-slice-view-widget';
    static readonly LABEL = 'Slice View';

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    protected activeViewer: Widget | undefined;
    private readonly viewerListeners = new DisposableCollection();
    /** One-shot timer that refreshes the pane while a viewer is still loading. */
    protected datasetPoll: number | undefined;

    constructor(options?: any) {
        super(options);
        // Sidebar panels scroll natively (see the pane CSS) — no PerfectScrollbar thumb overlay.
        this.scrollOptions = undefined;
    }

    @postConstruct()
    protected init(): void {
        this.id = SlicePaneWidget.ID;
        this.title.label = SlicePaneWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = codicon('layers');
        this.toDispose.push(this.shell.onDidChangeActiveWidget(() => this.refreshActiveViewer()));
        this.toDispose.push(this.shell.onDidChangeCurrentWidget(() => this.refreshActiveViewer()));
        this.toDispose.push(Disposable.create(() => this.stopDatasetPoll()));
        this.toDispose.push(Disposable.create(() => this.viewerListeners.dispose()));
        this.refreshActiveViewer();
    }

    override dispose(): void {
        this.stopDatasetPoll();
        super.dispose();
    }

    /**
     * Rebind to the active slice-pane host tab (active wins, otherwise
     * current, otherwise the main area's selected tab — the pane itself
     * holds both active and current right after opening, so it is skipped).
     * The binding is sticky while the pane has focus: only another host
     * tab switches it, and a disposed (closed) tab drops it.
     */
    protected refreshActiveViewer(): void {
        const active = this.shell.activeWidget;
        const current = this.shell.currentWidget;
        const main = this.shell.getCurrentWidget('main');
        const candidates: (Widget | undefined)[] = [active, current, main];
        const next = candidates.find((candidate) => candidate !== undefined && candidate !== this && isSlicePaneHost(candidate));
        if (next !== undefined) {
            if (next !== this.activeViewer) {
                this.viewerListeners.dispose();
                this.activeViewer = next;
                const subscription = this.slicePaneHost()?.onDidChangeViewerSettings?.(() => this.update());
                if (subscription) {
                    this.viewerListeners.push(subscription);
                }
            }
        } else if (this.activeViewer?.isDisposed) {
            this.viewerListeners.dispose();
            this.activeViewer = undefined;
        }
        this.scheduleDatasetPoll();
        this.update();
    }

    protected stopDatasetPoll(): void {
        if (this.datasetPoll !== undefined) {
            window.clearTimeout(this.datasetPoll);
            this.datasetPoll = undefined;
        }
    }

    /**
     * Keep re-reading the bound viewer while it is still loading (the
     * Viewer Settings pattern): the shell fires no event when an async
     * parse finishes, so a pane opened during loading would otherwise
     * stay on its loading hint.
     */
    protected scheduleDatasetPoll(): void {
        this.stopDatasetPoll();
        const snapshot = this.slicePaneHost()?.getViewerSettingsSnapshot?.();
        if (snapshot !== undefined && snapshot.isLoading === true && !snapshot.hasDataset) {
            this.datasetPoll = window.setTimeout(() => {
                this.datasetPoll = undefined;
                this.refreshActiveViewer();
            }, 250);
        }
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.refreshActiveViewer();
    }

    /** The bound viewer when the bound tab is a live slice-pane host. */
    protected slicePaneHost(): SlicePaneHost | undefined {
        const viewer = this.activeViewer;
        if (!viewer || viewer.isDisposed) {
            return undefined;
        }
        return isSlicePaneHost(viewer) ? viewer : undefined;
    }

    /** The bound tab label shown as the header subtitle. */
    protected boundLabel(): string | undefined {
        const viewer = this.activeViewer;
        return viewer && !viewer.isDisposed ? viewer.title.label : undefined;
    }

    protected renderHeader(subtitle: string | undefined): React.ReactNode {
        return (
            <div className="slice-pane-header">
                <i className={`${codicon('layers')} slice-pane-header-icon`}></i>
                <div className="slice-pane-header-text">
                    <span className="slice-pane-header-name">Slice View</span>
                    {subtitle !== undefined ? (
                        <Tooltip content={subtitle} position="bottom">
                            <span className="slice-pane-title">{subtitle}</span>
                        </Tooltip>
                    ) : (
                        <span className="slice-pane-title slice-pane-title-empty">No viewer open</span>
                    )}
                </div>
            </div>
        );
    }

    protected render(): React.ReactNode {
        const host = this.slicePaneHost();
        const snapshot = host?.getViewerSettingsSnapshot();
        const state = resolveSlicePaneState(snapshot, host?.getDatasetSummary?.()?.bounds);
        return (
            <div className="slice-pane-panel">
                {this.renderHeader(snapshot?.title ?? this.boundLabel())}
                {state.kind === 'no-viewer' && (
                    <div className="slice-pane-hint">No viewer open. Open a VTK file to see its slice planes here.</div>
                )}
                {state.kind === 'loading' && <div className="slice-pane-hint">Loading field data…</div>}
                {state.kind === 'no-sliceable' && <div className="slice-pane-hint">The active viewer has no sliceable data.</div>}
                {state.kind === 'disabled' && (
                    <div className="slice-pane-hint">Slice planes are off. Enable them in Viewer Settings → Slice planes.</div>
                )}
                {state.kind === 'ready' &&
                    host &&
                    snapshot &&
                    snapshot.slicePlanes &&
                    state.planes.map((plane) => this.renderPlane(host, snapshot, plane))}
            </div>
        );
    }

    protected renderPlane(
        host: SlicePaneHost,
        snapshot: NonNullable<ReturnType<SlicePaneHost['getViewerSettingsSnapshot']>>,
        plane: SlicePanePlane
    ): React.ReactNode {
        const slicePlanes = snapshot.slicePlanes;
        const image = slicePlanes ? paintSlicePlane(host, snapshot, plane, slicePlanes) : undefined;
        const axisLine = [plane.uMin, plane.uMax, plane.vMin, plane.vMax].every((value) => value !== undefined);
        return (
            <div className="slice-pane-plane" key={plane.axis}>
                <div className="slice-pane-plane-header">
                    <span className="slice-pane-plane-label">
                        {plane.label} · {plane.axis} = {formatDatasetNumber(plane.position)}
                    </span>
                </div>
                {image ? (
                    <SlicePreview
                        width={image.width}
                        height={image.height}
                        rgba={image.rgba}
                        smooth={slicePlanes?.interpolation === 'linear' && !slicePlanes?.interpolationDisabled}
                        label={`${plane.label} slice at ${plane.axis} = ${formatDatasetNumber(plane.position)}`}
                    />
                ) : (
                    <div className="slice-pane-hint">No slice data at this position.</div>
                )}
                {axisLine && (
                    <div className="slice-pane-axis-line">
                        <span>
                            {plane.uAxis} {formatDatasetNumber(plane.uMin as number)} → {formatDatasetNumber(plane.uMax as number)}
                        </span>
                        <span>
                            {plane.vAxis} {formatDatasetNumber(plane.vMin as number)} → {formatDatasetNumber(plane.vMax as number)}
                        </span>
                    </div>
                )}
            </div>
        );
    }
}
