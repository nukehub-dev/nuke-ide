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
import type URI from '@theia/core/lib/common/uri';
import { NukeCheckbox, NukeSelect } from 'nuke-essentials/lib/theme/browser/components';
import { NativeVtkViewerWidget } from '../plugins/openmc/widgets/native-vtk-viewer-widget';
import { parseNativeVtk, readVtkText } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';

export interface NativeSurfaceSelectionSource {
    uri: URI;
    label: string;
    tagArray: string;
    groups: readonly { tag: number; label: string }[];
    onSelect(tag: number): void;
}

/** Select a tagged boundary polygon using the native VTK renderer. */
@injectable()
export class NativeSurfaceSelectionWidget extends NativeVtkViewerWidget {
    static override readonly ID = 'native-surface-selection';
    readonly supportsComparison = false;

    private source?: NativeSurfaceSelectionSource;
    private tags?: ArrayLike<number>;
    private selected?: number;
    private isolated = false;
    private loadRequest = 0;

    @postConstruct()
    protected override init(): void {
        super.init();
        this.title.label = 'Boundary preview';
        this.addClass('nuke-native-surface-selection');
    }

    async setSource(source: NativeSurfaceSelectionSource, selected?: number): Promise<void> {
        const previous = this.source;
        this.source = source;
        this.selected = selected;
        if (previous?.uri.toString() === source.uri.toString() && this.tags) {
            this.applySelection();
            return;
        }
        await this.loadSurface();
    }

    selectGroup(tag: number | undefined): void {
        if (this.selected !== tag) {
            this.selected = tag;
            this.applySelection();
        }
    }

    protected override get surfacePickingEnabled(): boolean {
        return this.tags !== undefined && !this.isLoading;
    }

    protected override onSurfaceCellPicked(cell: number): void {
        const tag = this.tags?.[cell];
        if (tag !== undefined && this.source) {
            this.onBoundaryChoice(tag);
        }
    }

    protected override reloadDataset(): void {
        void this.loadSurface();
    }

    private async loadSurface(): Promise<void> {
        const source = this.source;
        if (!source) {
            return;
        }
        const request = ++this.loadRequest;
        this.tags = undefined;
        this.beginPendingLoad(source.label, 'Reading boundary preview…');
        this.title.label = source.label;
        try {
            const model = await parseNativeVtk(await readVtkText(this.fileService, source.uri), source.uri.path.ext);
            if (this.isDisposed || request !== this.loadRequest) {
                return;
            }
            const tags = model.cellArrays.find((array) => array.name === source.tagArray && array.components === 1)?.values;
            const allowed = new Set(source.groups.map(({ tag }) => tag));
            if (
                !tags ||
                !model.triangleCells?.length ||
                tags.some((tag) => !allowed.has(tag)) ||
                model.triangleCells.some((cell) => cell >= tags.length)
            ) {
                throw new Error('The boundary preview has missing or invalid surface tags.');
            }
            this.fileUri = source.uri;
            this.tags = tags;
            this.installVtkModel(model);
            this.applySelection();
        } catch (error) {
            if (!this.isDisposed && request === this.loadRequest) {
                this.failPendingLoad(error instanceof Error ? error.message : String(error));
            }
        }
    }

    private applySelection(): void {
        if (!this.tags || !this.source) {
            this.update();
            return;
        }
        const tag = this.selected;
        const arrayName = this.source.tagArray;
        const cells: number[] = [];
        if (tag !== undefined) {
            for (let cell = 0; cell < this.tags.length; cell++) {
                if (this.tags[cell] === tag) {
                    cells.push(cell);
                }
            }
        }
        if (this.isolated && tag !== undefined) {
            this.applyProps({ colorBy: `Cell: ${arrayName}`, thresholdEnabled: true, thresholdRange: [tag, tag], scalarBarVisible: false });
        } else {
            this.applyProps({ colorBy: 'Solid Color', thresholdEnabled: false, scalarBarVisible: false });
        }
        if (cells.length) {
            this.setFindDataSelection('cell', arrayName, Uint32Array.from(cells));
        } else {
            this.clearFindDataSelection();
        }
    }

    protected override renderHeader(): React.ReactNode {
        const source = this.source;
        if (!source) {
            return <p className="openmc-output-viewer-hint">Open a boundary preview from its project to load the mesh.</p>;
        }
        return (
            <div className="openmc-output-viewer-header">
                <NukeSelect
                    ariaLabel="Pick boundary"
                    value={this.selected?.toString() ?? ''}
                    options={[
                        { value: '', label: 'Select boundary', disabled: true },
                        ...source.groups.map(({ tag, label }) => ({ value: tag.toString(), label }))
                    ]}
                    disabled={!this.tags}
                    onChange={(value) => this.onBoundaryChoice(Number(value))}
                />
                <NukeCheckbox
                    checked={this.isolated}
                    disabled={this.selected === undefined || !this.tags}
                    onChange={(checked) => {
                        this.isolated = checked;
                        this.applySelection();
                    }}
                >
                    Isolate boundary
                </NukeCheckbox>
            </div>
        );
    }

    private onBoundaryChoice(tag: number): void {
        this.selectGroup(tag);
        this.source?.onSelect(tag);
    }
}
