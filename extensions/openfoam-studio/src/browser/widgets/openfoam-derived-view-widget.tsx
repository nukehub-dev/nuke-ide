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
 * OpenFOAM-owned field-series viewer with derived overlays.
 *
 * The subclass adds the derived-view form, availability gating, the
 * speed-colored streamline legend, and saved-view restore to the shared
 * native field-series viewer. Geometry generation stays in the bridge; this
 * widget only requests the exact frame and hands the artifact to the shared
 * overlay API.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from 'react';
import { inject, injectable } from '@theia/core/shared/inversify';
import { Emitter } from '@theia/core/lib/common/event';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { NativeFieldSeriesWidget } from 'nuke-visualizer/lib/browser/output-viewer/native-field-series-widget';
import type { NativeSeriesDerivedOverlay } from 'nuke-visualizer/lib/browser/output-viewer/native-field-series';
import { DEFAULT_COLORMAP } from 'nuke-visualizer/lib/browser/plugins/openmc/widgets/native-vtk/native-vtk-data';
import { getColormap } from 'nuke-visualizer/lib/browser/viewer-core/colormaps';
import { formatRangeValue, mappingToCssGradient, type ScalarMapping } from 'nuke-visualizer/lib/browser/viewer-core/scalar-mapping';
import { normalizeViewerState } from 'nuke-visualizer/lib/browser/viewer-core/viewer-state';
import type { FfnDerivedViewKind, FfnDerivedViewResult, FfnRunField, FfnRunFieldsResult } from '../../common/openfoam-studio-protocol';
import {
    isOpenFOAMDerivedViewDescriptor,
    normalizeOpenFOAMDerivedViewLabel,
    type OpenFOAMDerivedViewDescriptor
} from '../../common/openfoam-derived-view';
import {
    DEFAULT_DERIVED_SEED_COUNT,
    availableDerivedField,
    buildDerivedViewRequest,
    defaultIsoValue,
    derivedIsoError,
    derivedSeedCountError,
    derivedSeedPatches,
    derivedViewDescriptor,
    derivedViewFailureMessage,
    derivedViewSuccessMessage,
    descriptorRegenerationRequest,
    formatDerivedRange,
    missingDerivedFieldMessage,
    suggestedDerivedViewLabel
} from './openfoam-derived-view-model';
import { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';

/** Project and attempt that own the displayed source. */
export interface OpenFOAMDerivedViewContext {
    projectFile: string;
    runId: string;
    /** Optional preloaded inventory; otherwise the widget reads it on demand. */
    inventory?: FfnRunFieldsResult;
}

type FormKind = 'none' | 'isosurface' | 'streamlines';

interface Notice {
    tone: 'info' | 'error' | 'success';
    text: string;
}

@injectable()
export class OpenFOAMDerivedViewWidget extends NativeFieldSeriesWidget {
    static override readonly ID = 'openfoam-derived-view-widget';

    @inject(OpenFOAMFrontendService)
    protected readonly openfoamService!: OpenFOAMFrontendService;

    private derivedContext?: OpenFOAMDerivedViewContext;
    private derivedInventory?: FfnRunFieldsResult;
    private derivedInventoryRevision = 0;
    private savedViews: readonly OpenFOAMDerivedViewDescriptor[] = [];
    private form: FormKind = 'none';
    private busy = false;
    private derivedNotice?: Notice;
    private viewName = '';
    private isoText = '';
    private isoRange?: [number, number];
    private isoProbing = false;
    private seedPatch = '';
    private seedCount = String(DEFAULT_DERIVED_SEED_COUNT);
    private lastDescriptor?: OpenFOAMDerivedViewDescriptor;
    private generationToken = 0;
    private readonly saved = new Emitter<OpenFOAMDerivedViewDescriptor>();
    /** Fires when a generated view is ready to persist; the host owns storage. */
    readonly onDidSaveDerivedView = this.saved.event;

    /** Static id helper so the coordinator can open one attempt's viewer. */
    static widgetId(projectFile: string, runId: string): string {
        return `${OpenFOAMDerivedViewWidget.ID}:${projectFile}:${runId}`;
    }

    /** Bind the widget to one saved attempt and load its patch inventory. */
    configureDerivedViews(context: OpenFOAMDerivedViewContext): void {
        this.derivedContext = context;
        this.form = 'none';
        this.derivedNotice = undefined;
        this.lastDescriptor = undefined;
        this.setDerivedOverlay(undefined);
        if (context.inventory) {
            this.derivedInventory = context.inventory;
        } else {
            this.derivedInventory = undefined;
            void this.loadDerivedInventory();
        }
        this.update();
    }

    /** Keep the widget's suggested names unique against the project's views. */
    setSavedDerivedViews(views: readonly OpenFOAMDerivedViewDescriptor[]): void {
        this.savedViews = views;
        this.update();
    }

    /** Last generated descriptor; the save event also carries a copy. */
    getLastDerivedView(): OpenFOAMDerivedViewDescriptor | undefined {
        return this.lastDescriptor;
    }

    /**
     * Restore one saved view: exact write, region visibility, quantity and
     * component, camera/clip, then regenerate or reuse the derived artifact.
     * Returns false when the source, field, or artifact is unavailable.
     */
    async restoreDerivedView(view: OpenFOAMDerivedViewDescriptor): Promise<boolean> {
        const context = this.derivedContext;
        if (!context) {
            this.derivedNotice = { tone: 'error', text: 'Open the saved attempt before restoring a derived view.' };
            this.update();
            return false;
        }
        if (
            !isOpenFOAMDerivedViewDescriptor(view) ||
            view.frame.projectFile !== context.projectFile ||
            view.frame.runId !== context.runId
        ) {
            this.derivedNotice = { tone: 'error', text: 'The saved derived view belongs to another project or attempt.' };
            this.update();
            return false;
        }
        if (!this.currentSeriesContext()) {
            this.derivedNotice = { tone: 'error', text: 'The saved run fields are not loaded for this attempt.' };
            this.update();
            return false;
        }
        const sourceView = normalizeViewerState(view.view);
        this.form = 'none';
        this.busy = true;
        this.derivedNotice = { tone: 'info', text: `Restoring ${view.label} at write ${view.frame.timeId}…` };
        this.selectSeries(
            {
                timeId: view.selection.timeId,
                quantityId: view.selection.quantityId,
                regionIds: view.selection.regionIds,
                ...(view.selection.component !== undefined ? { component: view.selection.component } : {})
            },
            sourceView
        );
        const selected = this.currentSeriesContext();
        if (
            !selected ||
            selected.step.id !== view.selection.timeId ||
            selected.quantityId !== view.selection.quantityId ||
            !this.visibleRegionIds().includes(view.selection.regionIds[0])
        ) {
            this.busy = false;
            this.derivedNotice = {
                tone: 'error',
                text: `The saved write ${view.selection.timeId} or field is unavailable in this attempt.`
            };
            this.update();
            return false;
        }
        this.update();
        const token = ++this.generationToken;
        const result = await this.openfoamService.exportRunDerivedView(descriptorRegenerationRequest(view));
        if (this.isDisposed || token !== this.generationToken) {
            return false;
        }
        this.busy = false;
        if (!result.success || !result.artifact) {
            this.derivedNotice = { tone: 'error', text: derivedViewFailureMessage(result) };
            this.update();
            return false;
        }
        const updated = derivedViewDescriptor({
            label: view.label,
            kind: view.kind,
            projectFile: view.frame.projectFile,
            runId: view.frame.runId,
            timeId: view.frame.timeId,
            timeUnit: view.frame.timeUnit,
            regionId: view.frame.regionId,
            field: { ...view.frame.field, label: view.frame.field.name },
            result,
            isoValue: view.isosurface?.isoValue,
            seedCount: view.streamlines?.seedCount,
            selection: {
                quantityId: view.selection.quantityId,
                regionIds: view.selection.regionIds,
                ...(view.selection.component !== undefined ? { component: view.selection.component } : {})
            },
            ...(sourceView ? { view: sourceView } : {})
        });
        const descriptor = updated
            ? {
                  ...view,
                  frame: updated.frame,
                  selection: updated.selection,
                  artifact: updated.artifact,
                  algorithmVersion: updated.algorithmVersion,
                  units: updated.units,
                  streamlines: updated.streamlines ?? view.streamlines,
                  isosurface: updated.isosurface ?? view.isosurface
              }
            : view;
        this.installGeneratedOverlay(descriptor, result);
        this.lastDescriptor = descriptor;
        const changed = result.sourceFingerprint !== undefined && result.sourceFingerprint !== view.frame.sourceFingerprint;
        if (changed) {
            this.saved.fire(descriptor);
        }
        this.derivedNotice = {
            tone: 'success',
            text: `${changed ? 'The saved write changed; regenerated from the current sources. ' : ''}Restored ${
                view.label
            }. ${derivedViewSuccessMessage(result)}`
        };
        this.update();
        return true;
    }

    override dispose(): void {
        this.generationToken++;
        this.saved.dispose();
        super.dispose();
    }

    private async loadDerivedInventory(): Promise<void> {
        const context = this.derivedContext;
        if (!context) {
            return;
        }
        const revision = ++this.derivedInventoryRevision;
        const inventory = await this.openfoamService.listRunFields({
            projectFile: context.projectFile,
            runId: context.runId
        });
        if (this.isDisposed || revision !== this.derivedInventoryRevision) {
            return;
        }
        this.derivedInventory = inventory;
        if (!inventory.success) {
            this.derivedNotice = { tone: 'error', text: 'Patch names are unavailable for the streamline form.' };
        }
        this.update();
    }

    private visibleSet(): ReadonlySet<string> {
        return new Set(this.visibleRegionIds());
    }

    private availableField(kind: FfnDerivedViewKind): FfnRunField | undefined {
        const context = this.currentSeriesContext();
        return context
            ? availableDerivedField(
                  context.step,
                  context.source.quantities.map(({ id }) => id),
                  this.visibleSet(),
                  kind
              )
            : undefined;
    }

    private currentRegion(): string | undefined {
        return this.visibleRegionIds()[0];
    }

    /** The loaded background temperature range, when it is already displayed. */
    private loadedTemperatureRange(): [number, number] | undefined {
        const model = this.model;
        const array = [...(model?.cellArrays ?? []), ...(model?.pointArrays ?? [])].find(
            ({ name, components }) => name === 'T' && components === 1
        );
        return array?.range;
    }

    private openForm(kind: Exclude<FormKind, 'none'>): void {
        const context = this.currentSeriesContext();
        const region = this.currentRegion();
        const field = this.availableField(kind === 'isosurface' ? 'temperature-isosurface' : 'velocity-streamlines');
        if (!context || !region || !field) {
            this.derivedNotice = {
                tone: 'error',
                text: missingDerivedFieldMessage(kind === 'isosurface' ? 'temperature-isosurface' : 'velocity-streamlines')
            };
            this.update();
            return;
        }
        const derivedKind: FfnDerivedViewKind = kind === 'isosurface' ? 'temperature-isosurface' : 'velocity-streamlines';
        this.form = kind;
        this.derivedNotice = undefined;
        this.viewName = suggestedDerivedViewLabel(derivedKind, context.step.id, context.source.timeUnit, region, this.savedViews);
        if (kind === 'isosurface') {
            this.isoRange = this.loadedTemperatureRange();
            // Wait for the exact write's range before offering a default; the
            // background frame can expose a wider range than the contour grid.
            this.isoText = '';
            this.isoProbing = true;
            void this.probeTemperatureRange(field);
        } else {
            const patches = derivedSeedPatches(this.derivedInventory, region);
            this.seedPatch = patches[0] ?? '';
            this.seedCount = String(DEFAULT_DERIVED_SEED_COUNT);
            if (!this.derivedInventory) {
                void this.loadDerivedInventory();
            }
        }
        this.update();
    }

    /** Read the isovalue range through the same generation operation. */
    private async probeTemperatureRange(field: FfnRunField): Promise<void> {
        const context = this.currentSeriesContext();
        const region = this.currentRegion();
        if (!context || !region) {
            return;
        }
        const token = ++this.generationToken;
        const result = await this.openfoamService.exportRunDerivedView(
            buildDerivedViewRequest({
                projectFile: this.derivedContext!.projectFile,
                runId: this.derivedContext!.runId,
                kind: 'temperature-isosurface',
                regionId: region,
                timeId: context.step.id,
                field
            })
        );
        if (this.isDisposed || token !== this.generationToken || this.form !== 'isosurface') {
            this.isoProbing = false;
            return;
        }
        this.isoProbing = false;
        if (result.success && result.fieldRange) {
            this.isoRange = [result.fieldRange[0], result.fieldRange[1]];
            const current = Number(this.isoText);
            if (this.isoText.trim().length === 0 || !Number.isFinite(current) || current < this.isoRange[0] || current > this.isoRange[1]) {
                const suggested = defaultIsoValue(this.isoRange);
                this.isoText = suggested === undefined ? '' : String(Number(suggested.toPrecision(9)));
            }
        } else if (!result.success) {
            this.derivedNotice = { tone: 'error', text: derivedViewFailureMessage(result) };
        }
        this.update();
    }

    private async generate(kind: Exclude<FormKind, 'none'>): Promise<void> {
        const context = this.currentSeriesContext();
        const region = this.currentRegion();
        const derivedKind: FfnDerivedViewKind = kind === 'isosurface' ? 'temperature-isosurface' : 'velocity-streamlines';
        const field = this.availableField(derivedKind);
        if (!context || !region || !field) {
            this.derivedNotice = { tone: 'error', text: missingDerivedFieldMessage(derivedKind) };
            this.update();
            return;
        }
        const label = normalizeOpenFOAMDerivedViewLabel(this.viewName);
        if (!label) {
            this.derivedNotice = { tone: 'error', text: 'Enter a view name of 1 to 80 characters.' };
            this.update();
            return;
        }
        let isoValue: number | undefined;
        let seedCount: number | undefined;
        if (kind === 'isosurface') {
            const error = derivedIsoError(this.isoText, this.isoRange);
            if (error) {
                this.derivedNotice = { tone: 'error', text: error };
                this.update();
                return;
            }
            isoValue = Number(this.isoText.trim());
        } else {
            const error = derivedSeedCountError(this.seedCount);
            if (error) {
                this.derivedNotice = { tone: 'error', text: error };
                this.update();
                return;
            }
            if (!this.seedPatch) {
                this.derivedNotice = { tone: 'error', text: 'Choose a saved inlet patch.' };
                this.update();
                return;
            }
            seedCount = Number(this.seedCount.trim());
        }
        const request = buildDerivedViewRequest({
            projectFile: this.derivedContext!.projectFile,
            runId: this.derivedContext!.runId,
            kind: derivedKind,
            regionId: region,
            timeId: context.step.id,
            field,
            ...(kind === 'isosurface' ? { isoValue } : { seedPatch: this.seedPatch, seedCount })
        });
        const token = ++this.generationToken;
        this.busy = true;
        this.derivedNotice = {
            tone: 'info',
            text: kind === 'isosurface' ? 'Building the temperature isosurface…' : 'Tracing inlet streamlines…'
        };
        this.update();
        const result = await this.openfoamService.exportRunDerivedView(request);
        if (this.isDisposed || token !== this.generationToken) {
            return;
        }
        this.busy = false;
        if (!result.success || !result.artifact) {
            if (result.fieldRange) {
                this.isoRange = [result.fieldRange[0], result.fieldRange[1]];
            }
            this.derivedNotice = { tone: 'error', text: derivedViewFailureMessage(result) };
            this.update();
            return;
        }
        const component = this.getProps().component ?? -1;
        const descriptor = derivedViewDescriptor({
            label,
            kind: derivedKind,
            projectFile: this.derivedContext!.projectFile,
            runId: this.derivedContext!.runId,
            timeId: context.step.id,
            timeUnit: context.source.timeUnit === 'h' ? 'h' : 's',
            regionId: region,
            field,
            result,
            ...(isoValue !== undefined ? { isoValue } : {}),
            ...(seedCount !== undefined ? { seedCount } : {}),
            selection: {
                quantityId: context.quantityId,
                regionIds: this.visibleRegionIds(),
                ...(component >= 0 ? { component } : {})
            },
            view: this.getViewerState(),
            now: new Date()
        });
        if (!descriptor) {
            this.derivedNotice = {
                tone: 'error',
                text: 'The generated artifact did not produce a portable saved view.'
            };
            this.update();
            return;
        }
        this.installGeneratedOverlay(descriptor, result);
        this.lastDescriptor = descriptor;
        this.form = 'none';
        this.derivedNotice = { tone: 'success', text: derivedViewSuccessMessage(result) };
        this.saved.fire(descriptor);
        this.update();
    }

    private installGeneratedOverlay(descriptor: OpenFOAMDerivedViewDescriptor, result: FfnDerivedViewResult): void {
        if (result.artifact === undefined) {
            return;
        }
        const isosurface = descriptor.kind === 'temperature-isosurface';
        const range = isosurface ? result.fieldRange : result.speedRange;
        const overlay: NativeSeriesDerivedOverlay = {
            id: descriptor.artifact?.cacheKey ?? descriptor.id,
            label: descriptor.label,
            uri: FileUri.create(result.artifact),
            mode: isosurface ? 'surface' : 'lines',
            arrayName: result.arrays?.[0] ?? (isosurface ? 'T' : 'speed'),
            unit: result.units?.derived ?? descriptor.units.derived,
            legendTitle: isosurface ? 'Temperature' : 'Speed',
            ...(range ? { range: [range[0], range[1]] } : {}),
            frame: {
                timeId: descriptor.frame.timeId,
                regionId: descriptor.frame.regionId
            },
            ...(result.seeds?.positions ? { seeds: result.seeds.positions } : {})
        };
        this.setDerivedOverlay(overlay);
    }

    private renderDerivedLegend(): React.ReactNode {
        const state = this.getDerivedOverlayState();
        const overlay = state.overlay;
        if (!overlay || overlay.mode !== 'lines' || !overlay.range) {
            return undefined;
        }
        const definition = getColormap(DEFAULT_COLORMAP);
        if (!definition) {
            return undefined;
        }
        const mapping: ScalarMapping = {
            definition,
            range: [overlay.range[0], overlay.range[1]],
            logScale: false,
            invert: false,
            component: 0
        };
        return (
            <div className="openfoam-derived-legend" aria-label={`${overlay.legendTitle ?? overlay.arrayName} legend, ${overlay.unit}`}>
                <div className="openfoam-derived-legend-title">
                    {overlay.legendTitle ?? overlay.arrayName} ({overlay.unit})
                </div>
                <div className="openfoam-derived-legend-bar" style={{ background: mappingToCssGradient(mapping) }} />
                <div className="openfoam-derived-legend-range">
                    <span>{formatRangeValue(overlay.range[0])}</span>
                    <span>{formatRangeValue(overlay.range[1])}</span>
                </div>
            </div>
        );
    }

    private renderStatus(): React.ReactNode {
        const state = this.getDerivedOverlayState();
        if (state.status === 'idle') {
            return undefined;
        }
        const overlay = state.overlay;
        return (
            <div className="openfoam-derived-status" role="status" aria-live="polite">
                <span>
                    {state.status === 'loading'
                        ? `Loading ${overlay?.label ?? 'derived geometry'}…`
                        : state.status === 'stale'
                          ? `Stale: ${state.notice ?? 'the displayed write changed.'}`
                          : state.status === 'error'
                            ? `Derived overlay failed: ${state.notice ?? 'unknown error'}`
                            : `${overlay?.label ?? 'Derived overlay'} is shown.`}
                </span>
                <button
                    type="button"
                    className="theia-button secondary"
                    onClick={() => {
                        this.setDerivedOverlay(undefined);
                        this.derivedNotice = undefined;
                        this.update();
                    }}
                >
                    Remove overlay
                </button>
            </div>
        );
    }

    private renderForm(kind: 'isosurface' | 'streamlines', field: FfnRunField, region: string): React.ReactNode {
        const patches = derivedSeedPatches(this.derivedInventory, region);
        return (
            <div className="openfoam-derived-form">
                <label className="openfoam-derived-field">
                    <span>View name</span>
                    <input
                        className="theia-input"
                        value={this.viewName}
                        maxLength={80}
                        onChange={(event) => {
                            this.viewName = event.currentTarget.value;
                            this.update();
                        }}
                    />
                </label>
                {kind === 'isosurface' ? (
                    <label className="openfoam-derived-field">
                        <span>Isovalue ({field.unit})</span>
                        <input
                            className="theia-input"
                            type="number"
                            step="any"
                            value={this.isoText}
                            aria-describedby="openfoam-derived-iso-range"
                            onChange={(event) => {
                                this.isoText = event.currentTarget.value;
                                this.update();
                            }}
                        />
                        <small id="openfoam-derived-iso-range">Available {formatDerivedRange(this.isoRange, field.unit)}</small>
                    </label>
                ) : (
                    <>
                        <label className="openfoam-derived-field">
                            <span>Inlet patch</span>
                            <NukeSelect
                                ariaLabel="Saved inlet patch"
                                value={this.seedPatch}
                                options={patches.map((patch) => ({ value: patch, label: patch }))}
                                onChange={(value) => {
                                    this.seedPatch = value;
                                    this.update();
                                }}
                            />
                            <small>
                                {patches.length === 0
                                    ? 'No named patches are available for this region.'
                                    : 'Seeds are placed deterministically on this saved patch; keep the flow inward.'}
                            </small>
                        </label>
                        <label className="openfoam-derived-field">
                            <span>Seed count</span>
                            <input
                                className="theia-input"
                                type="number"
                                min={1}
                                max={64}
                                step={1}
                                value={this.seedCount}
                                onChange={(event) => {
                                    this.seedCount = event.currentTarget.value;
                                    this.update();
                                }}
                            />
                            <small>
                                1 to 64 seeds across the patch; density (seeds/m²) and accepted/skipped counts are reported after
                                generation.
                            </small>
                        </label>
                    </>
                )}
                <div className="openfoam-derived-actions">
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={
                            this.busy || (kind === 'isosurface' && this.isoProbing) || (kind === 'streamlines' && patches.length === 0)
                        }
                        aria-busy={this.busy}
                        onClick={() => void this.generate(kind)}
                    >
                        {this.busy ? 'Generating…' : kind === 'isosurface' ? 'Add isosurface' : 'Add streamlines'}
                    </button>
                    <button
                        type="button"
                        className="theia-button secondary"
                        disabled={this.busy}
                        onClick={() => {
                            this.form = 'none';
                            this.derivedNotice = undefined;
                            this.update();
                        }}
                    >
                        Cancel
                    </button>
                </div>
            </div>
        );
    }

    private renderDerivedControls(): React.ReactNode {
        if (!this.derivedContext) {
            return undefined;
        }
        const region = this.currentRegion();
        const temperature = this.availableField('temperature-isosurface');
        const velocity = this.availableField('velocity-streamlines');
        return (
            <div className="openfoam-derived-panel">
                {this.renderStatus()}
                {this.renderDerivedLegend()}
                {this.form === 'none' && (
                    <div className="openfoam-derived-actions">
                        {temperature && region ? (
                            <Tooltip content="Contour the saved temperature field at one value in native units." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary"
                                    disabled={this.busy}
                                    onClick={() => this.openForm('isosurface')}
                                >
                                    Add temperature isosurface
                                </button>
                            </Tooltip>
                        ) : undefined}
                        {velocity && region ? (
                            <Tooltip
                                content="Seed deterministic streamlines from a saved inlet patch and color them by speed."
                                position="bottom"
                            >
                                <button
                                    type="button"
                                    className="theia-button secondary"
                                    disabled={this.busy}
                                    onClick={() => this.openForm('streamlines')}
                                >
                                    Add velocity streamlines
                                </button>
                            </Tooltip>
                        ) : undefined}
                        {!temperature && !velocity && (
                            <span className="openfoam-derived-hint">
                                No temperature or velocity field is available at this exact write in the visible region.
                            </span>
                        )}
                    </div>
                )}
                {this.form === 'isosurface' && temperature && region ? this.renderForm('isosurface', temperature, region) : undefined}
                {this.form === 'streamlines' && velocity && region ? this.renderForm('streamlines', velocity, region) : undefined}
                {this.derivedNotice && (
                    <p className={`openfoam-derived-notice openfoam-tone-${this.derivedNotice.tone}`} role="status">
                        {this.derivedNotice.text}
                    </p>
                )}
            </div>
        );
    }

    protected override renderHeader(): React.ReactNode {
        return (
            <>
                {super.renderHeader()}
                {this.renderDerivedControls()}
            </>
        );
    }
}
