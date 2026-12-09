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
import { Emitter } from '@theia/core/lib/common/event';
import { NukeCheckbox, NukeSelect, ViewBadge } from 'nuke-essentials/lib/theme/browser/components';
import { NativeVtkViewerWidget } from '../plugins/openmc/widgets/native-vtk-viewer-widget';
import { parseNativeVtk, readVtkText, type NativeVtkDataArray } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { MAGNITUDE_COMPONENT, tupleScalar } from '../viewer-core/scalar-mapping';
import type { ComparisonRange } from '../viewer-core/comparison-session';
import { TimeStepControls } from '../viewer-core/time-step-controls';
import {
    NativeFieldSeriesSource,
    NativeSeriesSelection,
    findSeriesTime,
    selectSeriesRegions,
    seriesTimeSeconds
} from './native-field-series';

interface DisplayedFrame {
    revision: number;
    arrayName: string;
    time?: number;
    regions: string[];
    orderedMeshId?: string;
}

@injectable()
export class NativeFieldSeriesWidget extends NativeVtkViewerWidget {
    static override readonly ID = 'native-field-series-widget';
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
    private displayedFrame?: DisplayedFrame;
    private peer?: NativeFieldSeriesWidget;
    private componentRange?: { array: NativeVtkDataArray; component: number; range?: [number, number] };
    private readonly settingsChanged = new Emitter<void>();
    readonly onDidChangeViewerSettings = this.settingsChanged.event;

    @postConstruct()
    protected override init(): void {
        super.init();
        this.toDispose.push(this.settingsChanged);
        this.addClass('nuke-native-field-series');
        this.title.label = 'Run fields';
    }

    setSource(source: NativeFieldSeriesSource, selection?: NativeSeriesSelection): void {
        if (selection) {
            this.playing = false;
        }
        const previous = this.source;
        const previousTime = selection?.timeId ?? previous?.steps[this.stepIndex]?.id;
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
        if (selection?.quantityId && source.quantities.some(({ id }) => id === selection.quantityId)) {
            this.quantityId = selection.quantityId;
        } else if (!source.quantities.some(({ id }) => id === this.quantityId)) {
            this.quantityId = source.initialQuantityId;
        }
        this.requestFrame();
    }

    pairWith(peer: NativeFieldSeriesWidget): void {
        this.clearPeer();
        peer.clearPeer();
        this.peer = peer;
        peer.peer = this;
        this.update();
        peer.update();
    }

    private clearPeer(): void {
        if (this.peer) {
            this.peer.peer = undefined;
            this.peer.update();
            this.peer = undefined;
        }
    }

    override leaveComparison(): void {
        this.clearPeer();
        super.leaveComparison();
    }

    protected override comparisonRangeQuantity(): string | null {
        const frame = this.displayedFrame;
        return frame?.revision === this.revision && this.colorBy === `Cell: ${frame.arrayName}`
            ? JSON.stringify([this.installedQuantity, this.component])
            : null;
    }

    protected override onComparisonRange(range: ComparisonRange | undefined): void {
        super.onComparisonRange(range);
        this.settingsChanged.fire();
    }

    override getActiveDataRange(): [number, number] | undefined {
        const array = this.model?.cellArrays.find(({ name }) => this.colorBy === `Cell: ${name}`);
        if (!array || !this.comparisonRangeQuantity()) {
            return undefined;
        }
        if (array.components === 1 || this.component < 0 || this.component >= array.components) {
            return array.range;
        }
        if (this.componentRange?.array !== array || this.componentRange.component !== this.component) {
            let min = Infinity;
            let max = -Infinity;
            for (let cell = 0; cell < array.values.length / array.components; cell++) {
                const value = tupleScalar(array.values, array.components, cell, this.component);
                if (Number.isFinite(value)) {
                    min = Math.min(min, value);
                    max = Math.max(max, value);
                }
            }
            this.componentRange = { array, component: this.component, ...(min <= max ? { range: [min, max] } : {}) };
        }
        return this.componentRange.range;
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
        this.publishComparisonRange();
        this.settingsChanged.fire();
        this.peer?.update();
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
            const { uri, arrayName, orderedMeshId } = await source.loadFrame(refs);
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
            this.componentRange = undefined;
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
            this.displayedFrame = {
                revision,
                arrayName,
                time: seriesTimeSeconds(source.steps[this.stepIndex].value, source.timeUnit),
                regions: [...shown].sort(),
                orderedMeshId
            };
            this.publishComparisonRange();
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
                this.settingsChanged.fire();
                this.update();
                this.peer?.update();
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

    private renderPairedFrame(source: NativeFieldSeriesSource): React.ReactNode {
        const peer = this.peer;
        if (!peer) {
            return null;
        }
        const left = this.displayedFrame;
        const right = peer.displayedFrame;
        const leftTime = left?.time;
        const rightTime = right?.time;
        const match = rightTime === undefined ? undefined : findSeriesTime(source, rightTime);
        let note = 'Waiting for both selected frames.';
        if (left && right && left.revision === this.revision && right.revision === peer.revision) {
            if (leftTime === undefined || rightTime === undefined || leftTime !== rightTime) {
                note = match ? 'The panes show different written times.' : 'The other pane’s time has no matching write in this run.';
            } else if (left.regions.join('/') !== right.regions.join('/')) {
                note = 'The panes show different regions.';
            } else if (!left.orderedMeshId || !right.orderedMeshId) {
                note = 'Cell correspondence could not be verified.';
            } else if (left.orderedMeshId !== right.orderedMeshId) {
                note = 'The exported meshes or cell order differ.';
            } else {
                note = 'Exported mesh and cell order match.';
            }
        }
        return (
            <div className="openmc-output-viewer-header">
                <span className="openmc-output-viewer-hint">{note}</span>
                {match && right?.revision === peer.revision && match.id !== source.steps[this.stepIndex].id && (
                    <button
                        className="theia-button secondary"
                        type="button"
                        onClick={() => {
                            this.stepIndex = source.steps.indexOf(match);
                            this.requestFrame();
                        }}
                    >
                        Match written time
                    </button>
                )}
            </div>
        );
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
                    {!this.getComparisonView()?.sharedRange && (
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
                    )}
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
                {this.renderPairedFrame(source)}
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
        this.clearPeer();
        clearTimeout(this.timer);
        super.dispose();
    }
}
