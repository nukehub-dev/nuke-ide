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

/**
 * Pure form model for the OpenMC handoff dialog.
 *
 * The dialog edits strings; this module converts them into the backend
 * {@link OpenMcHandoffPreviewRequest}. Keeping the conversion outside the
 * component makes the tally-row and checkpoint mapping unit-testable without
 * React or a backend.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type { FestimState } from '../../../../common/festim-state-schema';
import type {
    OpenMcHandoffCheckpoint,
    OpenMcHandoffMeshTally,
    OpenMcHandoffMode,
    OpenMcHandoffPreviewRequest,
    OpenMcHandoffPreviewResult,
    OpenMcHandoffSpatialOptions,
    OpenMcHandoffTallyFilter
} from '../../../../common/festim-protocol';
import type { OpenMcHandoffCommandArgs } from '../../../../common/openmc-handoff-command';
import { parseNumberInput } from './festim-permeation-state';

/** Optional checkpoint backend values exposed by the dialog. */
export type OpenMcHandoffCheckpointBackend = '' | 'adios2' | 'h5py';

/** One repeatable tally-selection row (all values are raw input text). */
export interface OpenMcHandoffTallyRow {
    /** Local React key; never sent to the backend. */
    key: string;
    /** Tally id to map (blank for a selector row). */
    tallyId: string;
    /** Tally score (flux, heating, an MT score, ...). */
    score: string;
    /** Per-volume tally value; blank keeps a null descriptor value. */
    value: string;
    /** Target volume subdomain id; blank uses the first volume. */
    volumeId: string;
    /** Target species id; blank uses the first species. */
    speciesId: string;
    /** Human-readable tally name. */
    name: string;
}

/** Every value the handoff dialog collects. */
export interface OpenMcHandoffForm {
    mode: OpenMcHandoffMode;
    openmcProjectPath: string;
    openmcStatepointPath: string;
    includeTritiumPreset: boolean;
    rows: OpenMcHandoffTallyRow[];
    spatialTallyId: string;
    spatialScore: string;
    spatialSpeciesId: string;
    spatialVolumeId: string;
    spatialSourceRate: string;
    spatialScale: string;
    spatialPerVolume: boolean;
    spatialUnit: string;
    spatialMeshTolerance: string;
    checkpointEnabled: boolean;
    checkpointFilename: string;
    checkpointName: string;
    checkpointTimestamp: string;
    checkpointBackend: OpenMcHandoffCheckpointBackend;
    checkpointFamily: string;
    checkpointOrder: string;
    checkpointMeshId: string;
}

/** Default resulting unit for a score (the user still supplies the scale). */
export function defaultSpatialUnit(score: string | undefined): string {
    return (score ?? '').trim().toLowerCase().includes('heating') ? 'W/m^3' : 'atoms/m^3/s';
}

/** Whether the case carries a materialized Cartesian mesh a spatial import can read. */
export function caseMeshSupportsSpatial(state: FestimState): boolean {
    const mesh = state.mesh[0];
    return mesh?.kind === 'xdmf' && (mesh.coordinateSystem ?? 'cartesian') === 'cartesian';
}

/** Whether the dialog may offer spatial mode (XDMF case, saved project, detected tally). */
export function spatialModeAvailable(
    state: FestimState,
    workingDirectory: string | undefined,
    meshTallies: OpenMcHandoffMeshTally[] | undefined
): boolean {
    return caseMeshSupportsSpatial(state) && workingDirectory !== undefined && (meshTallies ?? []).some((tally) => tally.supported);
}

/** Create an empty tally row with a stable local key. */
export function createHandoffTallyRow(key: string, args?: OpenMcHandoffCommandArgs): OpenMcHandoffTallyRow {
    return {
        key,
        tallyId: args?.tallyId !== undefined ? String(args.tallyId) : '',
        score: args?.score ?? 'flux',
        value: '',
        volumeId: '',
        speciesId: '',
        name: ''
    };
}

/** Build the initial dialog form from the case and optional command arguments. */
export function createHandoffForm(state: FestimState, args?: OpenMcHandoffCommandArgs): OpenMcHandoffForm {
    const checkpoint = state.temperature.find((entry) => entry.kind === 'checkpoint');
    const meshId = state.mesh[0]?.id;
    const hasCommandRow = args?.tallyId !== undefined || args?.score !== undefined;
    return {
        mode: 'uniform',
        openmcProjectPath: '',
        openmcStatepointPath: args?.statepointPath ?? '',
        includeTritiumPreset: true,
        rows: hasCommandRow ? [createHandoffTallyRow('handoff-row-1', args)] : [],
        spatialTallyId: args?.tallyId !== undefined ? String(args.tallyId) : '',
        spatialScore: args?.score ?? '',
        spatialSpeciesId: '',
        spatialVolumeId: '',
        spatialSourceRate: '1',
        spatialScale: '1',
        spatialPerVolume: false,
        spatialUnit: defaultSpatialUnit(args?.score),
        spatialMeshTolerance: '1e-6',
        checkpointEnabled: checkpoint !== undefined,
        checkpointFilename: checkpoint?.file ?? '',
        checkpointName: checkpoint?.checkpointName ?? 'f',
        checkpointTimestamp: checkpoint?.checkpointTimestamp !== undefined ? String(checkpoint.checkpointTimestamp) : '0',
        checkpointBackend: checkpoint?.checkpointBackend ?? '',
        checkpointFamily: checkpoint?.checkpointFamily ?? '',
        checkpointOrder: checkpoint?.checkpointOrder !== undefined ? String(checkpoint.checkpointOrder) : '',
        checkpointMeshId:
            checkpoint?.checkpointMeshId !== undefined ? String(checkpoint.checkpointMeshId) : meshId !== undefined ? String(meshId) : ''
    };
}

/** Parse an optional positive integer from input text. */
function optionalInteger(text: string): number | undefined {
    const value = parseNumberInput(text);
    return Number.isInteger(value) && value >= 1 ? value : undefined;
}

/** Parse an optional finite number from input text. */
function optionalNumber(text: string): number | undefined {
    const value = parseNumberInput(text);
    return Number.isFinite(value) ? value : undefined;
}

/** Whether a tally row carries any selector or value. */
function rowHasInput(row: OpenMcHandoffTallyRow): boolean {
    return [row.tallyId, row.score, row.value, row.volumeId, row.speciesId, row.name].some((value) => value.trim().length > 0);
}

/** Convert one dialog row into the backend tally selector. */
export function tallyFilterFromRow(row: OpenMcHandoffTallyRow): OpenMcHandoffTallyFilter | undefined {
    if (!rowHasInput(row)) {
        return undefined;
    }
    const filter: OpenMcHandoffTallyFilter = {};
    const tallyId = optionalInteger(row.tallyId);
    if (tallyId !== undefined) {
        filter.tallyId = tallyId;
    }
    if (row.score.trim().length > 0) {
        filter.score = row.score.trim();
    }
    const value = optionalNumber(row.value);
    if (value !== undefined) {
        filter.value = value;
    }
    const volumeId = optionalInteger(row.volumeId);
    if (volumeId !== undefined) {
        filter.volumeId = volumeId;
    }
    const speciesId = optionalInteger(row.speciesId);
    if (speciesId !== undefined) {
        filter.speciesId = speciesId;
    }
    if (row.name.trim().length > 0) {
        filter.name = row.name.trim();
    }
    return filter;
}

/** Convert the optional checkpoint block into the backend checkpoint request. */
export function checkpointFromForm(form: OpenMcHandoffForm): OpenMcHandoffCheckpoint | undefined {
    const filename = form.checkpointFilename.trim();
    if (!form.checkpointEnabled || filename.length === 0) {
        return undefined;
    }
    const checkpoint: OpenMcHandoffCheckpoint = { filename };
    const name = form.checkpointName.trim();
    if (name.length > 0) {
        checkpoint.name = name;
    }
    const timestamp = optionalNumber(form.checkpointTimestamp);
    if (timestamp !== undefined && timestamp >= 0) {
        checkpoint.timestamp = timestamp;
    }
    if (form.checkpointBackend !== '') {
        checkpoint.backend = form.checkpointBackend;
    }
    const family = form.checkpointFamily.trim();
    if (family.length > 0) {
        checkpoint.family = family;
    }
    const order = optionalNumber(form.checkpointOrder);
    if (order !== undefined && Number.isInteger(order) && order >= 0) {
        checkpoint.order = order;
    }
    const meshId = optionalInteger(form.checkpointMeshId);
    if (meshId !== undefined) {
        checkpoint.meshId = meshId;
    }
    return checkpoint;
}

/** Convert the spatial block into the backend spatial options. */
export function spatialOptionsFromForm(form: OpenMcHandoffForm): OpenMcHandoffSpatialOptions {
    const options: OpenMcHandoffSpatialOptions = {
        perVolume: form.spatialPerVolume,
        unit: form.spatialUnit.trim()
    };
    const tallyId = optionalInteger(form.spatialTallyId);
    if (tallyId !== undefined) {
        options.tallyId = tallyId;
    }
    const score = form.spatialScore.trim();
    if (score.length > 0) {
        options.score = score;
    }
    const speciesId = optionalInteger(form.spatialSpeciesId);
    if (speciesId !== undefined) {
        options.speciesId = speciesId;
    }
    const volumeId = optionalInteger(form.spatialVolumeId);
    if (volumeId !== undefined) {
        options.volumeId = volumeId;
    }
    const sourceRate = optionalNumber(form.spatialSourceRate);
    if (sourceRate !== undefined) {
        options.sourceRate = sourceRate;
    }
    const scale = optionalNumber(form.spatialScale);
    if (scale !== undefined) {
        options.scale = scale;
    }
    const meshTolerance = optionalNumber(form.spatialMeshTolerance);
    if (meshTolerance !== undefined) {
        options.meshTolerance = meshTolerance;
    }
    return options;
}

/** Build the preview request from the current case and dialog values. */
export function buildHandoffPreviewRequest(
    state: FestimState,
    form: OpenMcHandoffForm,
    workingDirectory?: string,
    casePath?: string
): OpenMcHandoffPreviewRequest {
    const projectPath = form.openmcProjectPath.trim();
    const statepointPath = form.openmcStatepointPath.trim();
    const readsSource = projectPath.length > 0 || statepointPath.length > 0;
    const tallyFilter =
        form.mode === 'uniform'
            ? form.rows
                  .filter((row) => !readsSource || row.value.trim().length > 0)
                  .map(tallyFilterFromRow)
                  .filter((entry): entry is OpenMcHandoffTallyFilter => entry !== undefined)
            : undefined;
    const checkpoint = checkpointFromForm(form);
    return {
        state,
        mode: form.mode,
        ...(casePath !== undefined ? { projectPath: casePath } : {}),
        ...(projectPath.length > 0 ? { openmcProjectPath: projectPath } : {}),
        ...(statepointPath.length > 0 ? { openmcStatepointPath: statepointPath } : {}),
        ...(tallyFilter !== undefined && tallyFilter.length > 0 ? { tallyFilter } : {}),
        ...(form.mode === 'spatial' ? { spatial: spatialOptionsFromForm(form) } : {}),
        ...(checkpoint !== undefined ? { checkpoint } : {}),
        includeTritiumPreset: form.mode === 'spatial' ? false : form.includeTritiumPreset,
        ...(workingDirectory !== undefined ? { workingDirectory } : {})
    };
}

/** Whether a preview carries an error finding (apply stays disabled). */
export function previewHasErrors(preview: OpenMcHandoffPreviewResult | undefined): boolean {
    return preview !== undefined && preview.findings.some((finding) => finding.severity === 'error');
}

/** One-line summary of a preview's mapped work. */
export function summarizeHandoffPreview(preview: OpenMcHandoffPreviewResult): string {
    const descriptors = preview.sourceDescriptors?.length ?? 0;
    const checkpoint = preview.temperaturePatch !== undefined ? ' and a checkpoint temperature' : '';
    if (preview.mode === 'spatial') {
        const elements = preview.spatial?.field?.elementCount ?? 0;
        const unit = preview.spatial?.field?.unit;
        return `${descriptors} spatial source field(s) across ${elements} mesh elements${
            unit !== undefined ? ` [${unit}]` : ''
        }${checkpoint}`;
    }
    return `${descriptors} source descriptor(s)${checkpoint}`;
}
