// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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

import { FileUri } from '@theia/core/lib/common/file-uri';
import type {
    NativeFieldSeriesSource,
    NativeSeriesSelection,
    NativeSeriesStep
} from 'nuke-visualizer/lib/browser/output-viewer/native-field-series';
import type { FfnRunField, FfnRunFieldRegion, FfnRunFieldResult, FfnRunFrameRequest } from '../../common/openfoam-studio-protocol';

type FrameExporter = (request: FfnRunFrameRequest) => Promise<FfnRunFieldResult>;

/** Cross-source field identity used by the shared field-series viewer. */
export function runViewerQuantityId(field: Pick<FfnRunField, 'association' | 'name' | 'dimensions' | 'components' | 'unit'>): string {
    return JSON.stringify([field.association, field.name, field.dimensions, field.components, field.unit]);
}

/** Open one exact Results field, written time and region in the shared viewer. */
export function runViewerSelection(field: FfnRunField, timeId: string, regionId: string): NativeSeriesSelection {
    return { timeId, quantityId: runViewerQuantityId(field), regionIds: [regionId] };
}

export function createRunViewerSource(
    projectFile: string,
    runId: string,
    label: string,
    timeUnit: string,
    regions: readonly FfnRunFieldRegion[],
    exportFrame: FrameExporter
): NativeFieldSeriesSource {
    const quantities = new Map<string, FfnRunField>();
    const steps = new Map<string, Omit<NativeSeriesStep, 'fields'> & { fields: NativeSeriesStep['fields'][number][] }>();
    const references = new Map<string, { field: FfnRunField; timeId: string; regionId: string }>();
    for (const region of regions) {
        for (const time of region.times) {
            let step = steps.get(time.id);
            if (!step) {
                step = { id: time.id, value: time.value, fields: [] };
                steps.set(time.id, step);
            }
            for (const field of time.fields) {
                const quantityId = runViewerQuantityId(field);
                if (!quantities.has(quantityId)) {
                    quantities.set(quantityId, field);
                }
                const ref = String(references.size);
                references.set(ref, { field, timeId: time.id, regionId: region.id });
                step.fields.push({ regionId: region.id, quantityId, ref });
            }
        }
    }
    const orderedSteps = [...steps.values()].sort((a, b) => a.value - b.value || a.id.localeCompare(b.id));
    const latest = orderedSteps[orderedSteps.length - 1];
    const initial = latest.fields.find(({ quantityId }) => quantities.get(quantityId)?.name === 'T') ?? latest.fields[0];
    return {
        label,
        timeUnit,
        regions: regions.map(({ id, label: regionLabel }) => ({ id, label: regionLabel })),
        steps: orderedSteps,
        quantities: [...quantities].map(([id, { label: fieldLabel, unit }]) => ({ id, label: fieldLabel, unit })),
        initialQuantityId: initial.quantityId,
        async loadFrame(refs) {
            const entries = refs.map((ref) => references.get(ref));
            const first = entries[0];
            if (
                !first ||
                entries.some(
                    (entry) =>
                        !entry ||
                        entry.timeId !== first.timeId ||
                        entry.field.name !== first.field.name ||
                        entry.field.components !== first.field.components ||
                        entry.field.unit !== first.field.unit ||
                        entry.field.dimensions.join(',') !== first.field.dimensions.join(',')
                )
            ) {
                throw new Error('Select compatible fields from one saved time.');
            }
            const result = await exportFrame({
                projectFile,
                runId,
                timeId: first.timeId,
                name: first.field.name,
                components: first.field.components,
                dimensions: first.field.dimensions,
                regions: entries.map((entry) => entry!.regionId)
            });
            if (!result.success || !result.artifact) {
                throw new Error(
                    result.findings.map(({ message, suggestion }) => [message, suggestion].filter(Boolean).join(' ')).join(' ') ||
                        'Could not load the saved run frame.'
                );
            }
            return { uri: FileUri.create(result.artifact), arrayName: first.field.name, orderedMeshId: result.orderedMeshId };
        }
    };
}
