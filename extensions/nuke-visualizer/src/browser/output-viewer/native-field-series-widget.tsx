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
import { injectable, postConstruct } from '@theia/core/shared/inversify';
import { NukeCheckbox, NukeSelect, ViewBadge } from 'nuke-essentials/lib/theme/browser/components';
import { NativeVtkViewerWidget } from '../plugins/openmc/widgets/native-vtk-viewer-widget';
import { parseNativeVtk, readVtkText } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { MAGNITUDE_COMPONENT } from '../viewer-core/scalar-mapping';
import { TimeStepControls } from '../viewer-core/time-step-controls';
import { NativeFieldSeriesSource, selectSeriesRegions } from './native-field-series';

@injectable()
export class NativeFieldSeriesWidget extends NativeVtkViewerWidget {
    static override readonly ID = 'native-field-series-widget';
    readonly supportsComparison = false;

    private source: NativeFieldSeriesSource | undefined;
    private stepIndex = 0;
    private quantityId = '';
    private visible = new Set<string>();
    private revision = 0;
    private pending = false;
    private requested = false;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private playing = false;
    private showing = '';
    private notice = '';
    private referenceBounds: ReturnType<NativeVtkViewerWidget['clipBounds']>;
    private installedQuantity = '';

    @postConstruct()
    protected override init(): void {
        super.init();
        this.addClass('nuke-native-field-series');
        this.title.label = 'Run fields';
    }

    setSource(source: NativeFieldSeriesSource): void {
        const previous = this.source;
        const previousTime = previous?.steps[this.stepIndex].id;
        const keepTime = source.steps.findIndex((step) => step.id === previousTime);
        const knownRegions = new Set(previous?.regions.map(({ id }) => id));
        this.visible = new Set(source.regions.filter(({ id }) => !knownRegions.has(id) || this.visible.has(id)).map(({ id }) => id));
        if (!this.visible.size && source.regions.length) {
            this.visible.add(source.regions[0].id);
        }
        this.source = source;
        this.title.label = source.label;
        this.title.caption = source.label;
        this.stepIndex = keepTime >= 0 ? keepTime : source.steps.length - 1;
        if (!source.quantities.some(({ id }) => id === this.quantityId)) {
            this.quantityId = source.initialQuantityId;
        }
        this.requestFrame();
    }

    protected override clipBounds(): ReturnType<NativeVtkViewerWidget['clipBounds']> {
        return this.referenceBounds ?? super.clipBounds();
    }

    protected override reloadDataset(): void {
        this.requestFrame();
    }

    private stepLabel(index: number): string {
        return this.source ? `${this.source.steps[index].id} ${this.source.timeUnit}` : '';
    }

    private requestFrame(): void {
        this.revision++;
        this.requested = true;
        clearTimeout(this.timer);
        this.timer = undefined;
        this.notice = `Loading ${this.stepLabel(this.stepIndex)}…`;
        this.update();
        void this.loadRequestedFrame();
    }

    private async loadRequestedFrame(): Promise<void> {
        const source = this.source;
        if (!source || this.pending || !this.requested || this.isDisposed) {
            return;
        }
        this.requested = false;
        const revision = this.revision;
        const quantity = source.quantities.find(({ id }) => id === this.quantityId)!;
        const time = this.stepLabel(this.stepIndex);
        const { refs, missing, shown } = selectSeriesRegions(source.steps[this.stepIndex], quantity.id, this.visible);
        const label = (id: string): string => source.regions.find((region) => region.id === id)?.label ?? id;
        if (refs.length === 0) {
            this.notice = `${quantity.label} is unavailable in the visible regions at ${time}.`;
            this.update();
            this.schedulePlayback();
            return;
        }
        this.pending = true;
        try {
            const { uri, arrayName } = await source.loadFrame(refs);
            if (this.isDisposed || revision !== this.revision) {
                return;
            }
            const model = await parseNativeVtk(await readVtkText(this.fileService, uri), uri.path.ext);
            if (this.isDisposed || revision !== this.revision) {
                return;
            }
            if (!model.cellArrays.some((array) => array.name === arrayName)) {
                throw new Error('The frame does not contain the requested cell field.');
            }
            const first = this.model === undefined;
            const newQuantity = this.installedQuantity !== quantity.id;
            this.fileUri = uri;
            this.installVtkModel(model, first);
            this.referenceBounds ??= super.clipBounds();
            if (newQuantity) {
                this.applyProps({
                    colorBy: `Cell: ${arrayName}`,
                    rangeMode: 'auto',
                    component: MAGNITUDE_COMPONENT,
                    logScale: false
                });
                this.applyViewerSettings({ scalarBarTitle: `${quantity.label} (${quantity.unit})` });
            }
            this.installedQuantity = quantity.id;
            this.showing = `${time} · ${quantity.label} (${quantity.unit}) · ${shown.map(label).join(', ')}`;
            this.notice = missing.length ? `Unavailable at ${time} for ${missing.map(label).join(', ')}.` : '';
        } catch (error) {
            if (revision === this.revision && !this.isDisposed) {
                this.notice = error instanceof Error ? error.message : String(error);
                this.playing = false;
            }
        } finally {
            this.pending = false;
            if (!this.isDisposed) {
                this.update();
                void this.loadRequestedFrame();
                this.schedulePlayback();
            }
        }
    }

    private schedulePlayback(): void {
        const source = this.source;
        if (!this.playing || !source || this.pending || this.timer !== undefined) {
            return;
        }
        this.timer = setTimeout(() => {
            this.stepIndex = (this.stepIndex + 1) % source.steps.length;
            this.requestFrame();
        }, 650);
    }

    protected override renderViewBadge(): React.ReactNode {
        return this.showing ? <ViewBadge text={this.showing} /> : undefined;
    }

    protected override renderHeader(): React.ReactNode {
        const source = this.source;
        if (!source) {
            return <p className="openmc-output-viewer-hint">Open a saved run from its Results tab to load the series.</p>;
        }
        const range = this.getViewerSettingsSnapshot().range;
        return (
            <>
                <div className="openmc-output-viewer-header">
                    <NukeSelect
                        ariaLabel="Run field"
                        value={this.quantityId}
                        options={source.quantities.map(({ id, label, unit }) => ({ value: id, label: `${label} (${unit})` }))}
                        onChange={(id) => {
                            this.quantityId = id;
                            this.requestFrame();
                        }}
                    />
                    <NukeCheckbox
                        checked={range?.mode === 'custom'}
                        disabled={!range || this.installedQuantity !== this.quantityId}
                        onChange={(checked) => {
                            if (range) {
                                this.applyViewerSettings({ range: checked ? [range.min, range.max] : 'auto' });
                            }
                        }}
                    >
                        Fixed color range
                    </NukeCheckbox>
                    {source.regions.map(({ id, label }) => (
                        <NukeCheckbox
                            key={id}
                            checked={this.visible.has(id)}
                            disabled={this.visible.size === 1 && this.visible.has(id)}
                            onChange={(checked) => {
                                if (checked) {
                                    this.visible.add(id);
                                } else {
                                    this.visible.delete(id);
                                }
                                this.requestFrame();
                            }}
                        >
                            {label}
                        </NukeCheckbox>
                    ))}
                </div>
                <TimeStepControls
                    count={source.steps.length}
                    index={this.stepIndex}
                    label={this.stepLabel(this.stepIndex)}
                    disabled={source.steps.length < 2}
                    onChange={(index) => {
                        this.stepIndex = index;
                        this.requestFrame();
                    }}
                >
                    {source.steps.length > 1 && (
                        <button
                            className="theia-button secondary"
                            type="button"
                            onClick={() => {
                                this.playing = !this.playing;
                                if (this.playing) {
                                    this.schedulePlayback();
                                } else {
                                    clearTimeout(this.timer);
                                    this.timer = undefined;
                                }
                                this.update();
                            }}
                        >
                            {this.playing ? 'Pause' : 'Play'}
                        </button>
                    )}
                </TimeStepControls>
                {this.notice && (
                    <div className="openmc-output-viewer-hint" role="status">
                        {this.notice}
                        {this.showing && ` Showing ${this.showing}.`}
                    </div>
                )}
            </>
        );
    }

    override dispose(): void {
        clearTimeout(this.timer);
        super.dispose();
    }
}
