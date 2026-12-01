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
import { injectable, inject } from '@theia/core/shared/inversify';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { codicon } from '@theia/core/lib/browser/widgets/widget';
import URI from '@theia/core/lib/common/uri';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { NativeVtkViewerWidget } from '../plugins/openmc/widgets/native-vtk-viewer-widget';
import { ExodusTimeSliderWidget } from '../plugins/openmc/widgets/exodus-series/exodus-time-slider-widget';
import { boundingBoxFromPositions } from '../viewer-core/clip-plane';
import { FieldProbeDialog, type FieldProbeRunRequest } from './field-probe-dialog';
import type { FieldProbeResult } from '../../common/base-visualizer-protocol';

/** Series probe state for the XDMF field viewer. */
type FieldSeriesProbeState = 'idle' | 'probing' | 'available' | 'single' | 'error';

/**
 * Native viewer for XDMF/VTKHDF/VTX field exports.
 *
 * The base native viewer always renders the full-resolution latest step, so
 * static files and clip/slice work keep the existing behaviour. After load
 * this widget probes the shared time-series extractor with a tiny step/point
 * budget; when the file carries more than one step it exposes a **Playback**
 * header action that opens the time-series widget with the full series. A
 * failed probe leaves the native viewer open and shows a clear inline
 * message instead of replacing the dataset.
 */
@injectable()
export class XdmfViewerWidget extends NativeVtkViewerWidget {
    static override readonly ID = 'xdmf-viewer-widget';
    static override readonly LABEL = 'VTK Viewer';

    @inject(WidgetManager)
    protected readonly widgetManager!: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell!: ApplicationShell;

    protected seriesSource: URI | undefined;
    protected seriesState: FieldSeriesProbeState = 'idle';

    protected seriesError: string | undefined;
    protected openingSeries = false;
    private seriesProbeToken = 0;

    /** Field probe dialog state (full-resolution nearest-node samples). */
    protected fieldProbeOpen = false;
    protected fieldProbeRunning = false;
    protected fieldProbeError: string | undefined;
    protected fieldProbeResult: FieldProbeResult | undefined;
    private fieldProbeToken = 0;

    /** Bind the widget to its source field export (badge, title, series probe). */
    setSource(uri: URI): void {
        this.fileUri = uri;
        this.seriesSource = uri;
        this.seriesProbeToken++;
        this.seriesState = 'idle';
        this.seriesError = undefined;
        this.openingSeries = false;
        this.fieldProbeToken++;
        this.fieldProbeOpen = false;
        this.fieldProbeRunning = false;
        this.fieldProbeError = undefined;
        this.fieldProbeResult = undefined;
        this.id = `${XdmfViewerWidget.ID}:${uri.path.toString()}`;
        this.title.label = `${XdmfViewerWidget.LABEL}: ${uri.path.base}`;
        this.title.caption = `${XdmfViewerWidget.LABEL}: ${uri.path.toString()}`;
        this.update();
    }

    /**
     * Probe step count with the shared series extractor (two steps, one
     * decimated node) and expose the Playback action for multi-step files.
     * Failures stay local to the header — the native dataset is untouched.
     */
    async probeTimeSeries(): Promise<void> {
        const source = this.seriesSource;
        if (!source) {
            return;
        }
        const token = ++this.seriesProbeToken;
        this.seriesState = 'probing';
        this.seriesError = undefined;
        this.update();
        try {
            const series = await this.visualizerBackend.getFieldSeries(source.path.toString(), 2, 1);
            if (token !== this.seriesProbeToken || this.isDisposed) {
                return;
            }
            if (series.nSteps > 1) {
                this.seriesState = 'available';
            } else {
                this.seriesState = 'single';
            }
        } catch (error) {
            if (token !== this.seriesProbeToken || this.isDisposed) {
                return;
            }
            this.seriesState = 'error';
            this.seriesError = error instanceof Error ? error.message : String(error);
            this.messageService.warn(`Time-series playback unavailable: ${this.seriesError}`);
        }
        this.update();
    }

    /** Extract the full series and open it in the shared time-series widget. */
    async openTimeSeries(): Promise<void> {
        const source = this.seriesSource;
        if (!source || this.openingSeries) {
            return;
        }
        this.openingSeries = true;
        this.update();
        try {
            const series = await this.visualizerBackend.getFieldSeries(source.path.toString());
            if (this.isDisposed || this.seriesSource?.toString() !== source.toString()) {
                return;
            }
            const widget = await this.widgetManager.getOrCreateWidget<ExodusTimeSliderWidget>(ExodusTimeSliderWidget.ID, {
                id: `${ExodusTimeSliderWidget.ID}:${source.path.toString()}`
            });
            if (!widget.isAttached) {
                this.shell.addWidget(widget, { area: 'main' });
            }
            this.shell.activateWidget(widget.id);
            widget.setSeriesText(JSON.stringify(series), source, 'Time Series');
            widget.setSeriesLoader(async () => JSON.stringify(await this.visualizerBackend.getFieldSeries(source.path.toString())));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.seriesState = 'error';
            this.seriesError = message;
            this.messageService.error(`Time-series playback failed: ${message}`);
        } finally {
            this.openingSeries = false;
            this.update();
        }
    }

    /** Open the field probe dialog for the loaded dataset. */
    protected openFieldProbe(): void {
        if (this.model === undefined) {
            return;
        }
        this.fieldProbeOpen = true;
        this.update();
    }

    /** Close the dialog; an in-flight probe result is discarded. */
    protected closeFieldProbe(): void {
        if (!this.fieldProbeOpen) {
            return;
        }
        this.fieldProbeToken++;
        this.fieldProbeOpen = false;
        this.fieldProbeRunning = false;
        this.update();
    }

    /** Drop the last probe result and its error (dialog Clear). */
    protected clearFieldProbe(): void {
        this.fieldProbeResult = undefined;
        this.fieldProbeError = undefined;
        this.update();
    }

    /**
     * Run `base.xdmf-probe` for the dialog's points. Errors stay in the dialog
     * (the native dataset is never replaced); a newer run or a closed dialog
     * discards the stale response.
     */
    protected async runFieldProbe(request: FieldProbeRunRequest): Promise<void> {
        const source = this.seriesSource;
        if (!source || this.fieldProbeRunning) {
            return;
        }
        const token = ++this.fieldProbeToken;
        this.fieldProbeRunning = true;
        this.fieldProbeError = undefined;
        this.update();
        try {
            const result = await this.visualizerBackend.getFieldProbe(source.path.toString(), request.points, request.arrays);
            if (token !== this.fieldProbeToken || this.isDisposed) {
                return;
            }
            this.fieldProbeResult = result;
        } catch (error) {
            if (token !== this.fieldProbeToken || this.isDisposed) {
                return;
            }
            this.fieldProbeResult = undefined;
            this.fieldProbeError = error instanceof Error ? error.message : String(error);
        } finally {
            if (token === this.fieldProbeToken && !this.isDisposed) {
                this.fieldProbeRunning = false;
                this.update();
            }
        }
    }

    /** Props-only probe dialog; the host owns the backend call and result. */
    protected renderFieldProbe(): React.ReactNode {
        if (!this.fieldProbeOpen || this.seriesSource === undefined) {
            return undefined;
        }
        const arrays = this.model?.pointArrays.map((array) => array.name) ?? [];
        return (
            <FieldProbeDialog
                fileName={this.seriesSource.path.base}
                arrays={arrays}
                bounds={this.model ? boundingBoxFromPositions(this.model.positions) : undefined}
                running={this.fieldProbeRunning}
                error={this.fieldProbeError}
                result={this.fieldProbeResult}
                onRun={(request) => void this.runFieldProbe(request)}
                onClear={() => this.clearFieldProbe()}
                onClose={() => this.closeFieldProbe()}
            />
        );
    }

    override dispose(): void {
        this.seriesProbeToken++;
        this.fieldProbeToken++;
        super.dispose();
    }

    protected override render(): React.ReactNode {
        return (
            <div className="openmc-output-viewer-container xdmf-field-viewer">
                {this.renderHeader()}
                {this.error ? this.renderError() : this.renderContent()}
                {this.renderFieldProbe()}
            </div>
        );
    }

    protected override renderHeader(): React.ReactNode {
        const hasDataset = this.seriesSource !== undefined && this.model !== undefined;
        if (!hasDataset && this.seriesState !== 'error') {
            return undefined;
        }
        return (
            <div className="openmc-output-viewer-header">
                {this.seriesState === 'available' && (
                    <span className="openmc-output-viewer-file">
                        <i className={codicon('history')}></i>
                        Time series
                    </span>
                )}
                {this.seriesState === 'error' && (
                    <span className="openmc-output-viewer-notice" role="status">
                        <i className={codicon('warning')}></i>
                        Time-series playback unavailable: {this.seriesError}
                    </span>
                )}
                {hasDataset && (
                    <Tooltip
                        content="Sample the full-resolution field at a point or along a line for every exported time"
                        position="bottom"
                    >
                        <button
                            className="theia-button secondary field-probe-open"
                            aria-label="Probe field values"
                            onClick={() => this.openFieldProbe()}
                            disabled={this.isLoading}
                        >
                            <i className={codicon('pulse')}></i>
                            Field probe
                        </button>
                    </Tooltip>
                )}
                {this.seriesState === 'available' && (
                    <Tooltip
                        content="Step through every exported time in the time-series viewer; the current view stays at the latest step"
                        position="bottom"
                    >
                        <button
                            className="theia-button secondary"
                            aria-label="Open time series playback"
                            onClick={() => void this.openTimeSeries()}
                            disabled={this.openingSeries || this.isLoading}
                        >
                            <i className={codicon('play')}></i>
                            Playback
                        </button>
                    </Tooltip>
                )}
            </div>
        );
    }
}
