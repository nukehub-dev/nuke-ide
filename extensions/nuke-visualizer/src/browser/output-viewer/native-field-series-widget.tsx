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
import * as THREE from 'three';
import { injectable, postConstruct } from '@theia/core/shared/inversify';
import { Emitter } from '@theia/core/lib/common/event';
import { NukeCheckbox, NukeSelect, NukeSlider, ViewBadge } from 'nuke-essentials/lib/theme/browser/components';
import { NativeVtkViewerWidget, type NativeVtkViewerProps } from '../plugins/openmc/widgets/native-vtk-viewer-widget';
import {
    DEFAULT_COLORMAP,
    classifyNativeVtkArrays,
    parseNativeVtk,
    readVtkText,
    type ClassifiedNativeVtkArrays,
    type NativeVtkDataArray,
    type NativeVtkModel
} from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { MAGNITUDE_COMPONENT, tupleScalar } from '../viewer-core/scalar-mapping';
import { boundingBoxFromPositions } from '../viewer-core/clip-plane';
import type { ComparisonRange } from '../viewer-core/comparison-session';
import { TimeStepControls } from '../viewer-core/time-step-controls';
import {
    NativeFieldSeriesSource,
    NativeSeriesPlacement,
    NativeSeriesPlacementHit,
    NativeSeriesPlacementOffsetRange,
    NativeSeriesSelection,
    clampPlacementOffset,
    findSeriesTime,
    offsetPlacementPosition,
    placementOffsetRange,
    resolveSeriesVisibility,
    selectSeriesRegions,
    seriesTimeSeconds
} from './native-field-series';
import { NativeFieldDifferenceFrame, checkFieldDifferenceCompatibility, computeFieldDifference } from './native-field-series-difference';

interface DisplayedFrame extends NativeFieldDifferenceFrame {
    revision: number;
    arrayName: string;
}

/** Derived viewport model and the state restored when the difference is hidden. */
interface DifferenceView {
    readonly model: NativeVtkModel;
    readonly arrayName: string;
    readonly range: readonly [number, number];
    readonly label: string;
    readonly originalModel: NativeVtkModel;
    readonly originalClassified: ClassifiedNativeVtkArrays | undefined;
    readonly originalProps: NativeVtkViewerProps;
    readonly originalScalarBarTitle: string | undefined;
    readonly originalShowing: string;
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
    /** Viewport-only current-minus-reference model (never mutates the loaded frame). */
    private difference?: DifferenceView;
    /** Specific reason a requested difference could not be computed. */
    private differenceError = '';
    /** Stale-work guard for difference activation and frame invalidation. */
    private differenceToken = 0;
    private componentRange?: { array: NativeVtkDataArray; component: number; range?: [number, number] };
    private placement?: NativeSeriesPlacement;
    /** Visibility captured when the placement session began (restored when it ends). */
    private placementVisible?: Set<string>;
    /** Last accepted pick, re-shown after frame loads and replaced by the next pick. */
    private placementPoint?: [number, number, number];
    /** Original plane pick; the offset slider moves the marker but commits against this hit. */
    private placementBase?: NativeSeriesPlacementHit;
    /** Live slider value in metres along the picked plane normal. */
    private placementOffset = 0;
    /** Offset already reported to the host; the base pick counts as offset 0. */
    private placementCommittedOffset = 0;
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
        // A source replacement always drops the marker; an armed placement
        // session survives only when its region exists in the new source.
        this.placementPoint = undefined;
        this.placementBase = undefined;
        this.placementOffset = 0;
        this.placementCommittedOffset = 0;
        this.showPlacementMarker(undefined);
        const priorVisible = this.placement && this.placementVisible ? this.placementVisible : this.visible;
        const resolved = resolveSeriesVisibility(
            source.regions,
            previous ? { regions: previous.regions, visible: priorVisible } : undefined,
            selection
        );
        const placement = this.placement;
        if (placement && source.regions.some(({ id }) => id === placement.regionId)) {
            this.placementVisible = resolved;
            this.visible = new Set([placement.regionId]);
        } else {
            this.placement = undefined;
            this.placementVisible = undefined;
            this.visible = resolved;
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

    /** Arm or end point/plane placement. `undefined` clears the session, marker, and region restriction. */
    setPlacement(placement?: NativeSeriesPlacement): void {
        if (placement === this.placement) {
            return;
        }
        if (!placement) {
            const active = this.placement !== undefined;
            const restore = this.placementVisible;
            this.placement = undefined;
            this.placementVisible = undefined;
            this.placementPoint = undefined;
            this.placementBase = undefined;
            this.placementOffset = 0;
            this.placementCommittedOffset = 0;
            this.showPlacementMarker(undefined);
            if (restore) {
                this.visible = new Set(restore);
            }
            if (active) {
                this.requestFrame();
            } else {
                this.update();
            }
            return;
        }
        if (!this.placement) {
            this.placementVisible = new Set(this.visible);
        }
        // A new session starts with no offset; switching into or out of plane
        // mode also drops a marker that belonged to the previous session.
        if (this.placement?.mode === 'plane' || placement.mode === 'plane') {
            this.placementPoint = undefined;
            this.showPlacementMarker(undefined);
        }
        this.placement = placement;
        this.placementBase = undefined;
        this.placementOffset = 0;
        this.placementCommittedOffset = 0;
        if (this.source?.regions.some(({ id }) => id === placement.regionId)) {
            if (this.visible.size === 1 && this.visible.has(placement.regionId)) {
                this.update();
            } else {
                this.visible = new Set([placement.regionId]);
                this.requestFrame();
            }
        } else {
            this.update();
        }
    }

    getPlacement(): NativeSeriesPlacement | undefined {
        return this.placement;
    }

    protected override get placementPointPickingEnabled(): boolean {
        return this.placement !== undefined;
    }

    protected override onPlacementPointPicked(point: THREE.Vector3, normal: THREE.Vector3): void {
        const placement = this.placement;
        const source = this.source;
        const step = source?.steps[this.stepIndex];
        if (!placement || !source || !step) {
            return;
        }
        this.notice = '';
        const position: [number, number, number] = [point.x, point.y, point.z];
        this.placementPoint = position;
        this.showPlacementMarker(position);
        const hit: NativeSeriesPlacementHit = {
            timeId: step.id,
            quantityId: this.quantityId,
            regionId: placement.regionId,
            position,
            ...(placement.mode === 'plane' ? { normal: [normal.x, normal.y, normal.z] as [number, number, number] } : {}),
            reason: 'pick'
        };
        // Every pick starts a fresh offset session anchored at the base hit.
        this.placementBase = placement.mode === 'plane' ? hit : undefined;
        this.placementOffset = 0;
        this.placementCommittedOffset = 0;
        placement.onPick(hit);
        this.update();
    }

    protected override onPlacementPickMiss(): void {
        this.notice = 'No visible mesh under the cursor. Click the rendered surface to place the marker.';
        this.update();
    }

    /** Offset limits from the loaded dataset bounds (rendered scene space). */
    private currentPlacementOffsetRange(): NativeSeriesPlacementOffsetRange {
        const bounds = this.model ? boundingBoxFromPositions(this.model.positions) : this.clipBounds();
        const diagonal = bounds
            ? Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2])
            : undefined;
        return placementOffsetRange(diagonal);
    }

    /** Live slider movement: move the marker now, report the committed value on release. */
    private setPlacementOffset(value: number): void {
        const placement = this.placement;
        const base = this.placementBase;
        if (!placement || placement.mode !== 'plane' || !base || !base.normal) {
            return;
        }
        const offset = clampPlacementOffset(value, this.currentPlacementOffsetRange());
        if (offset === undefined) {
            return;
        }
        const position = offsetPlacementPosition(base.position, base.normal, offset);
        if (!position) {
            return;
        }
        this.placementOffset = offset;
        this.placementPoint = position;
        this.showPlacementMarker(position);
        this.update();
    }

    /**
     * Report the settled offset once per pointer/key release or focus loss. The
     * host keeps the original time/quantity/region ids and normal; only the
     * position moves along that normal. Releasing without a change is a no-op.
     */
    private commitPlacementOffset(): void {
        const placement = this.placement;
        const base = this.placementBase;
        if (!placement || placement.mode !== 'plane' || !base || !base.normal) {
            return;
        }
        const offset = clampPlacementOffset(this.placementOffset, this.currentPlacementOffsetRange());
        if (offset === undefined) {
            this.placementOffset = this.placementCommittedOffset;
            this.update();
            return;
        }
        this.placementOffset = offset;
        if (offset === this.placementCommittedOffset) {
            return;
        }
        const position = offsetPlacementPosition(base.position, base.normal, offset);
        if (!position) {
            return;
        }
        this.placementCommittedOffset = offset;
        this.placementPoint = position;
        this.showPlacementMarker(position);
        placement.onPick({ ...base, position, reason: 'offset' });
    }

    private formatPlacementOffset(offset: number, step: number): string {
        const decimals = Math.max(0, Math.min(6, Math.ceil(-Math.log10(step))));
        return `${offset < 0 ? '-' : '+'}${Math.abs(offset).toFixed(decimals)} m`;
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
        this.clearDifference();
        const peer = this.peer;
        if (peer) {
            peer.peer = undefined;
            peer.peerFrameChanged();
            this.peer = undefined;
        }
    }

    /** A peer frame request invalidates any difference that was derived from the old frame. */
    private peerFrameChanged(): void {
        this.differenceError = '';
        this.clearDifference();
        this.update();
    }

    override leaveComparison(): void {
        this.clearPeer();
        super.leaveComparison();
    }

    /** The loaded frame behind the viewport: the original model even while a difference is shown. */
    private differenceFrameModel(): NativeVtkModel | undefined {
        return this.difference?.originalModel ?? this.model;
    }

    private displayedArray(model: NativeVtkModel | undefined, frame: DisplayedFrame): NativeVtkDataArray | undefined {
        return model?.cellArrays.find(({ name }) => name === frame.arrayName);
    }

    /** Pair-state note for the header, and whether Show difference may run. */
    private differenceAvailability(): { readonly ready: boolean; readonly note: string } {
        const peer = this.peer;
        const current = this.displayedFrame;
        const reference = peer?.displayedFrame;
        if (!peer || !current || !reference || current.revision !== this.revision || reference.revision !== peer.revision) {
            return { ready: false, note: 'Waiting for both selected frames.' };
        }
        const compatibility = checkFieldDifferenceCompatibility(current, reference);
        if (!compatibility.compatible) {
            return { ready: false, note: compatibility.reason };
        }
        const currentArray = this.displayedArray(this.differenceFrameModel(), current);
        const referenceArray = peer.displayedArray(peer.differenceFrameModel(), reference);
        if (!currentArray || !referenceArray) {
            return { ready: false, note: 'The displayed field is missing from one of the loaded frames.' };
        }
        if (currentArray.name !== referenceArray.name) {
            return { ready: false, note: 'The displayed fields use different array names.' };
        }
        if (this.difference) {
            return { ready: true, note: this.difference.label };
        }
        if (this.differenceError) {
            return { ready: true, note: this.differenceError };
        }
        return { ready: true, note: 'Exported mesh and cell order match.' };
    }

    /**
     * Render current minus reference in this pane only. The derived array is a
     * viewport-only copy of the loaded model; the peer and both original frames
     * stay untouched.
     */
    private showDifference(): void {
        const peer = this.peer;
        const current = this.displayedFrame;
        const reference = peer?.displayedFrame;
        const source = this.source;
        const quantity = source?.quantities.find(({ id }) => id === current?.quantityId);
        if (!peer || !current || !reference || !source || !quantity || this.difference) {
            return;
        }
        const availability = this.differenceAvailability();
        if (!availability.ready) {
            this.differenceError = availability.note;
            this.update();
            return;
        }
        const token = ++this.differenceToken;
        const currentModel = this.differenceFrameModel();
        const referenceModel = peer.differenceFrameModel();
        const currentArray = this.displayedArray(currentModel, current);
        const referenceArray = peer.displayedArray(referenceModel, reference);
        if (!currentModel || !currentArray || !referenceArray) {
            this.differenceError = 'The displayed field is missing from one of the loaded frames.';
            this.update();
            return;
        }
        const result = computeFieldDifference(currentArray, referenceArray);
        if (!result.success) {
            this.differenceError = result.message;
            this.update();
            return;
        }
        // Frame loads are asynchronous; a completion for an older revision
        // must never replace a newer selection.
        if (token !== this.differenceToken) {
            return;
        }
        const derivedName = `difference(${current.arrayName})`;
        const derivedArray: NativeVtkDataArray = {
            name: derivedName,
            association: 'cell',
            components: result.components,
            values: result.values,
            range: [result.range[0], result.range[1]]
        };
        const regions = current.regions.map((id) => source.regions.find((region) => region.id === id)?.label ?? id).join(', ');
        const paneLabel = this.differencePaneLabel();
        const label = [
            'Difference',
            'Current − Reference',
            ...(paneLabel ? [paneLabel] : []),
            `${quantity.label}${quantity.unit ? ` (${quantity.unit})` : ''}`,
            this.stepLabel(this.stepIndex),
            regions
        ].join(' · ');
        const view: DifferenceView = {
            model: { ...currentModel, cellArrays: [derivedArray] },
            arrayName: derivedName,
            range: [result.range[0], result.range[1]],
            label,
            originalModel: currentModel,
            originalClassified: this.classified,
            originalProps: this.getProps(),
            originalScalarBarTitle: this.scalarBarTitle,
            originalShowing: this.showing
        };
        this.difference = view;
        this.differenceError = '';
        this.model = view.model;
        this.classified = classifyNativeVtkArrays([...view.model.pointArrays, ...view.model.cellArrays]);
        this.componentRange = undefined;
        this.showing = label;
        this.scalarBarTitle = label;
        this.applyProps({
            colorBy: `Cell: ${view.arrayName}`,
            colormap: DEFAULT_COLORMAP,
            component: view.originalProps.component,
            rangeMode: 'custom',
            customRange: [view.range[0], view.range[1]],
            logScale: false,
            thresholdEnabled: false
        });
        this.publishComparisonRange();
        this.settingsChanged.fire();
        this.update();
        this.peer?.update();
    }

    private differencePaneLabel(): string | undefined {
        const current = this.getComparisonView()?.label;
        const reference = this.peer?.getComparisonView()?.label;
        return current && reference ? `${current} − ${reference}` : undefined;
    }

    /** Restore the original model and every captured display/range setting exactly. */
    private clearDifference(): boolean {
        const view = this.difference;
        if (!view) {
            return false;
        }
        this.difference = undefined;
        this.differenceError = '';
        this.differenceToken++;
        this.model = view.originalModel;
        this.classified = view.originalClassified;
        this.componentRange = undefined;
        this.showing = view.originalShowing;
        this.scalarBarTitle = view.originalScalarBarTitle;
        this.customRange = view.originalProps.customRange
            ? [view.originalProps.customRange[0], view.originalProps.customRange[1]]
            : undefined;
        this.applyProps(view.originalProps);
        this.publishComparisonRange();
        this.settingsChanged.fire();
        this.update();
        this.peer?.update();
        return true;
    }

    /** Keep the zero-centered difference range authoritative while the view is derived. */
    private applyDifferenceColorRange(): void {
        const view = this.difference;
        if (view) {
            this.applyProps({ rangeMode: 'custom', customRange: [view.range[0], view.range[1]] });
        }
    }

    override setComparisonSharedRange(shared: boolean): void {
        super.setComparisonSharedRange(shared);
        if (this.difference) {
            this.applyDifferenceColorRange();
        }
    }

    protected override comparisonRangeQuantity(): string | null {
        if (this.difference) {
            return null;
        }
        const frame = this.displayedFrame;
        return frame?.revision === this.revision && this.colorBy === `Cell: ${frame.arrayName}`
            ? JSON.stringify([this.installedQuantity, this.component])
            : null;
    }

    protected override onComparisonRange(range: ComparisonRange | undefined): void {
        super.onComparisonRange(range);
        if (this.difference) {
            this.applyDifferenceColorRange();
        }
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
        this.placementPoint = undefined;
        this.placementBase = undefined;
        this.placementOffset = 0;
        this.placementCommittedOffset = 0;
        this.showPlacementMarker(undefined);
        this.requestFrame();
    }

    private stepLabel(index: number): string {
        return this.source ? `${this.source.steps[index].id} ${this.source.timeUnit}` : '';
    }

    private requestFrame(): void {
        // A new time/region/quantity/source invalidates the derived view
        // before the replacement frame starts loading.
        this.differenceToken++;
        this.clearDifference();
        this.differenceError = '';
        // A plane offset is anchored to the picked frame's surface and normal;
        // a frame change drops the control, its marker, and the base hit.
        if (this.placement?.mode === 'plane' && this.placementBase) {
            this.placementBase = undefined;
            this.placementPoint = undefined;
            this.placementOffset = 0;
            this.placementCommittedOffset = 0;
            this.showPlacementMarker(undefined);
        }
        this.revision++;
        this.requested = true;
        clearTimeout(this.timer);
        this.timer = undefined;
        this.notice = `Loading ${this.stepLabel(this.stepIndex)}…`;
        this.publishComparisonRange();
        this.settingsChanged.fire();
        this.peer?.peerFrameChanged();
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
            const displayedArray = model.cellArrays.find((array) => array.name === arrayName)!;
            const first = this.model === undefined;
            const newQuantity = this.installedQuantity !== quantity.id;
            this.fileUri = uri;
            this.componentRange = undefined;
            this.installVtkModel(model, first);
            if (this.placementPoint) {
                this.showPlacementMarker(this.placementPoint);
            }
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
            const step = source.steps[this.stepIndex];
            const seconds = seriesTimeSeconds(step.value, source.timeUnit);
            this.displayedFrame = {
                revision,
                arrayName,
                time: seconds,
                timeUnambiguous: seconds !== undefined && findSeriesTime(source, seconds) === step,
                regions: [...shown].sort(),
                orderedMeshId,
                quantityId: quantity.id,
                components: displayedArray.components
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
        if (this.difference) {
            return <ViewBadge text={this.difference.label} />;
        }
        return this.showing ? <ViewBadge text={this.showing} /> : undefined;
    }

    private renderPlacementOffset(): React.ReactNode {
        const placement = this.placement;
        const base = this.placementBase;
        if (!placement || placement.mode !== 'plane' || !base || !base.normal) {
            return undefined;
        }
        const range = this.currentPlacementOffsetRange();
        return (
            <div
                className="openmc-output-viewer-control"
                style={{ flex: '1 1 220px', minWidth: 180, maxWidth: 360 }}
                onPointerUp={() => this.commitPlacementOffset()}
                onKeyUp={() => this.commitPlacementOffset()}
                onBlur={() => this.commitPlacementOffset()}
            >
                <span style={{ whiteSpace: 'nowrap' }}>Offset along normal</span>
                <NukeSlider
                    ariaLabel="Offset along the picked plane normal in metres"
                    min={range.min}
                    max={range.max}
                    step={range.step}
                    value={this.placementOffset}
                    onChange={(value) => this.setPlacementOffset(value)}
                    style={{ flex: '1 1 80px', minWidth: 60 }}
                />
                <span className="openmc-output-viewer-step-label" style={{ minWidth: 64, textAlign: 'right' }}>
                    {this.formatPlacementOffset(this.placementOffset, range.step)}
                </span>
            </div>
        );
    }

    private renderPlacementHint(source: NativeFieldSeriesSource): React.ReactNode {
        const placement = this.placement;
        if (!placement) {
            return undefined;
        }
        const label = source.regions.find(({ id }) => id === placement.regionId)?.label ?? placement.regionId;
        return (
            <div className="openmc-output-viewer-header">
                <span className="openmc-output-viewer-hint">
                    Click the mesh to place a {placement.mode === 'plane' ? 'plane' : 'point'} in {label}.
                </span>
                {this.renderPlacementOffset()}
                <button className="theia-button secondary" type="button" onClick={() => this.setPlacement(undefined)}>
                    Cancel
                </button>
            </div>
        );
    }

    private renderPairedFrame(source: NativeFieldSeriesSource): React.ReactNode {
        const peer = this.peer;
        if (!peer) {
            return null;
        }
        const right = peer.displayedFrame;
        const rightTime = right?.time;
        const match = rightTime === undefined ? undefined : findSeriesTime(source, rightTime);
        const availability = this.differenceAvailability();
        return (
            <div className="openmc-output-viewer-header">
                <span className="openmc-output-viewer-hint">{this.difference ? this.difference.label : availability.note}</span>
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
                {this.difference ? (
                    <button
                        className="theia-button secondary"
                        type="button"
                        aria-label="Hide field difference"
                        onClick={() => {
                            this.clearDifference();
                        }}
                    >
                        Hide difference
                    </button>
                ) : (
                    <button
                        className="theia-button secondary"
                        type="button"
                        aria-label="Show field difference (current minus reference)"
                        disabled={!availability.ready}
                        onClick={() => this.showDifference()}
                    >
                        Show difference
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
                            disabled={this.placement !== undefined || (this.visible.size === 1 && this.visible.has(id))}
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
                {this.renderPlacementHint(source)}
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
        this.placementBase = undefined;
        this.placementPoint = undefined;
        this.placementOffset = 0;
        this.placementCommittedOffset = 0;
        super.dispose();
    }
}
