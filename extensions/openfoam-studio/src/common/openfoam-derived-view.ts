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
 * Portable named derived-view descriptors stored with a project's Results
 * preferences.
 *
 * A descriptor keeps the exact frame identity, the algorithm version, the
 * generation parameters, and the measured artifact metadata. The artifact path
 * is never persisted: generation is keyed by the source fingerprint plus the
 * normalized request, so a missing cache entry regenerates on open.
 *
 * @module openfoam-studio/common
 */

import type { FfnDerivedViewFieldIdentity, FfnDerivedViewKind } from './openfoam-studio-protocol';

/** Current descriptor schema. Older projects without derived views stay valid. */
export const OPENFOAM_DERIVED_VIEW_VERSION = 1;

/** Current geometry algorithm; a saved descriptor with another version regenerates. */
export const OPENFOAM_DERIVED_ALGORITHM_VERSION = '1';

/** Maximum named views stored in one project. */
export const OPENFOAM_DERIVED_VIEW_MAX_COUNT = 50;

/** Maximum view label length in characters. */
export const OPENFOAM_DERIVED_VIEW_LABEL_MAX_LENGTH = 80;

/** Maximum serialized viewer-state payload retained with one view. */
export const OPENFOAM_DERIVED_VIEW_STATE_MAX_LENGTH = 16384;

/** Maximum artifact size accepted from the backend (64 MiB). */
export const OPENFOAM_DERIVED_ARTIFACT_MAX_BYTES = 64 * 1024 * 1024;

/** Bounded artifact identity and measured summary. */
export interface OpenFOAMDerivedArtifactMetadata {
    /** Backend cache identity: source fingerprint plus normalized request. */
    cacheKey: string;
    bytes: number;
    points: number;
    cells: number;
    /** [xMin, xMax, yMin, yMax, zMin, zMax] in metres. */
    bounds: readonly [number, number, number, number, number, number];
    fieldRange?: readonly [number, number];
    maxSpeed?: number;
}

/** Exact source frame for a derived layer. */
export interface OpenFOAMDerivedFrameIdentity {
    projectFile: string;
    runId: string;
    /** Exact OpenFOAM time directory label. */
    timeId: string;
    timeUnit: 's' | 'h';
    regionId: string;
    field: FfnDerivedViewFieldIdentity;
    /** Reader fingerprint of the field and mesh sources at this write. */
    sourceFingerprint: string;
}

/** Isosurface generation parameters in the source temperature unit. */
export interface OpenFOAMDerivedIsosurfaceSettings {
    isoValue: number;
}

/** Inlet streamline generation parameters. */
export interface OpenFOAMDerivedStreamlineSettings {
    seedPatch: string;
    seedCount: number;
    stepLength: number;
    maxSteps: number;
    maxLength: number;
}

/** Selection restored with the view; the camera and clip live in `view`. */
export interface OpenFOAMDerivedSelection {
    timeId: string;
    quantityId: string;
    regionIds: readonly string[];
    component?: number;
}

/** One named derived view stored in the project's Results preferences. */
export interface OpenFOAMDerivedViewDescriptor {
    version: typeof OPENFOAM_DERIVED_VIEW_VERSION;
    id: string;
    label: string;
    kind: FfnDerivedViewKind;
    frame: OpenFOAMDerivedFrameIdentity;
    selection: OpenFOAMDerivedSelection;
    algorithmVersion: string;
    units: { field: string; derived: string };
    isosurface?: OpenFOAMDerivedIsosurfaceSettings;
    streamlines?: OpenFOAMDerivedStreamlineSettings;
    artifact?: OpenFOAMDerivedArtifactMetadata;
    /** Serializable Visualizer viewer state (camera, display, clip). */
    view?: unknown;
    createdAt?: string;
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const FIELD_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const FINGERPRINT_PATTERN = /^[0-9a-f]{8,64}$/;
const EXACT_TIME_PATTERN = /^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, maximum: number): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= maximum && !CONTROL_CHARACTERS.test(value);
}

function safeName(value: unknown): value is string {
    return typeof value === 'string' && FIELD_NAME_PATTERN.test(value);
}

function finiteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function integerIn(value: unknown, minimum: number, maximum: number): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function validBounds(value: unknown): value is readonly [number, number, number, number, number, number] {
    return (
        Array.isArray(value) &&
        value.length === 6 &&
        value.every(finiteNumber) &&
        value[0] <= value[1] &&
        value[2] <= value[3] &&
        value[4] <= value[5]
    );
}

function validField(value: unknown): value is FfnDerivedViewFieldIdentity {
    return (
        isRecord(value) &&
        safeName(value.name) &&
        value.association === 'cell' &&
        (value.components === 1 || value.components === 3) &&
        Array.isArray(value.dimensions) &&
        value.dimensions.length === 7 &&
        value.dimensions.every((entry) => integerIn(entry, -100, 100)) &&
        boundedText(value.unit, 64)
    );
}

function validFrame(value: unknown): value is OpenFOAMDerivedFrameIdentity {
    return (
        isRecord(value) &&
        typeof value.projectFile === 'string' &&
        value.projectFile.length <= 4096 &&
        value.projectFile.startsWith('/') &&
        value.projectFile.endsWith('.nuke-openfoam') &&
        typeof value.runId === 'string' &&
        RUN_ID_PATTERN.test(value.runId) &&
        typeof value.timeId === 'string' &&
        value.timeId.length <= 64 &&
        EXACT_TIME_PATTERN.test(value.timeId) &&
        (value.timeUnit === 's' || value.timeUnit === 'h') &&
        safeName(value.regionId) &&
        validField(value.field) &&
        typeof value.sourceFingerprint === 'string' &&
        FINGERPRINT_PATTERN.test(value.sourceFingerprint)
    );
}

function validSelection(value: unknown, frame: OpenFOAMDerivedFrameIdentity): value is OpenFOAMDerivedSelection {
    if (!isRecord(value) || !boundedText(value.timeId, 64) || value.timeId !== frame.timeId) {
        return false;
    }
    if (!boundedText(value.quantityId, 256)) {
        return false;
    }
    const regionIds = value.regionIds;
    if (
        !Array.isArray(regionIds) ||
        regionIds.length < 1 ||
        regionIds.length > 32 ||
        !regionIds.every(safeName) ||
        !regionIds.includes(frame.regionId)
    ) {
        return false;
    }
    return value.component === undefined || integerIn(value.component, 0, 2);
}

function validArtifact(value: unknown): value is OpenFOAMDerivedArtifactMetadata {
    return (
        isRecord(value) &&
        boundedText(value.cacheKey, 256) &&
        integerIn(value.bytes, 1, OPENFOAM_DERIVED_ARTIFACT_MAX_BYTES) &&
        integerIn(value.points, 0, 250_000) &&
        integerIn(value.cells, 0, 250_000) &&
        validBounds(value.bounds) &&
        (value.fieldRange === undefined ||
            (Array.isArray(value.fieldRange) && value.fieldRange.length === 2 && value.fieldRange.every(finiteNumber))) &&
        (value.maxSpeed === undefined || (finiteNumber(value.maxSpeed) && value.maxSpeed >= 0))
    );
}

function validViewState(value: unknown): boolean {
    if (value === undefined) {
        return true;
    }
    try {
        return JSON.stringify(value).length <= OPENFOAM_DERIVED_VIEW_STATE_MAX_LENGTH;
    } catch {
        return false;
    }
}

function validSettings(value: unknown, kind: FfnDerivedViewKind): boolean {
    if (kind === 'temperature-isosurface') {
        return isRecord(value) && finiteNumber(value.isoValue);
    }
    return (
        isRecord(value) &&
        safeName(value.seedPatch) &&
        integerIn(value.seedCount, 1, 64) &&
        finiteNumber(value.stepLength) &&
        value.stepLength > 0 &&
        integerIn(value.maxSteps, 2, 2000) &&
        finiteNumber(value.maxLength) &&
        value.maxLength > 0
    );
}

/** Validate one persisted derived-view descriptor. */
export function isOpenFOAMDerivedViewDescriptor(value: unknown): value is OpenFOAMDerivedViewDescriptor {
    if (
        !isRecord(value) ||
        value.version !== OPENFOAM_DERIVED_VIEW_VERSION ||
        typeof value.id !== 'string' ||
        !ID_PATTERN.test(value.id) ||
        typeof value.label !== 'string' ||
        value.label.trim().length !== value.label.length ||
        value.label.length < 1 ||
        value.label.length > OPENFOAM_DERIVED_VIEW_LABEL_MAX_LENGTH ||
        CONTROL_CHARACTERS.test(value.label) ||
        (value.kind !== 'temperature-isosurface' && value.kind !== 'velocity-streamlines') ||
        !validFrame(value.frame) ||
        !validSelection(value.selection, value.frame) ||
        typeof value.algorithmVersion !== 'string' ||
        !boundedText(value.algorithmVersion, 32) ||
        !isRecord(value.units) ||
        !boundedText(value.units.field, 64) ||
        !boundedText(value.units.derived, 64) ||
        !validViewState(value.view) ||
        (value.createdAt !== undefined &&
            (typeof value.createdAt !== 'string' || value.createdAt.length > 64 || !Number.isFinite(Date.parse(value.createdAt)))) ||
        (value.artifact !== undefined && !validArtifact(value.artifact))
    ) {
        return false;
    }
    if (value.kind === 'temperature-isosurface') {
        return (
            value.frame.field.components === 1 &&
            value.frame.field.dimensions.join(',') === '0,0,0,1,0,0,0' &&
            value.frame.field.unit === 'K' &&
            value.isosurface !== undefined &&
            validSettings(value.isosurface, value.kind)
        );
    }
    return (
        value.frame.field.components === 3 &&
        value.frame.field.dimensions.join(',') === '0,1,-1,0,0,0,0' &&
        value.frame.field.unit === 'm/s' &&
        value.streamlines !== undefined &&
        validSettings(value.streamlines, value.kind)
    );
}

/** Validate a stored derived-view list, including unique ids and labels. */
export function isOpenFOAMDerivedViewList(value: unknown): value is OpenFOAMDerivedViewDescriptor[] {
    if (!Array.isArray(value) || value.length > OPENFOAM_DERIVED_VIEW_MAX_COUNT || !value.every(isOpenFOAMDerivedViewDescriptor)) {
        return false;
    }
    const ids = new Set<string>();
    const labels = new Set<string>();
    for (const view of value) {
        if (ids.has(view.id) || labels.has(view.label.toLowerCase())) {
            return false;
        }
        ids.add(view.id);
        labels.add(view.label.toLowerCase());
    }
    return true;
}

/** Trim and validate a derived-view name; an empty or invalid input returns undefined. */
export function normalizeOpenFOAMDerivedViewLabel(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const label = value.trim();
    if (label.length === 0 || label.length > OPENFOAM_DERIVED_VIEW_LABEL_MAX_LENGTH || CONTROL_CHARACTERS.test(label)) {
        return undefined;
    }
    return label;
}

/** True when a saved descriptor needs regeneration under the current algorithm. */
export function derivedViewNeedsRegeneration(view: OpenFOAMDerivedViewDescriptor): boolean {
    return view.algorithmVersion !== OPENFOAM_DERIVED_ALGORITHM_VERSION;
}

/**
 * Canonical local identity of the request a descriptor generates.
 * The backend cache key is authoritative; this string keeps stale checks and
 * tests independent of JSON property order.
 */
export function derivedViewCacheKey(
    view: Pick<OpenFOAMDerivedViewDescriptor, 'kind' | 'frame' | 'algorithmVersion' | 'isosurface' | 'streamlines'>
): string {
    const frame = view.frame;
    const settings =
        view.kind === 'temperature-isosurface'
            ? ['iso', view.isosurface?.isoValue]
            : [
                  'line',
                  view.streamlines?.seedPatch,
                  view.streamlines?.seedCount,
                  view.streamlines?.stepLength,
                  view.streamlines?.maxSteps,
                  view.streamlines?.maxLength
              ];
    return JSON.stringify([
        OPENFOAM_DERIVED_VIEW_VERSION,
        view.kind,
        view.algorithmVersion,
        frame.projectFile,
        frame.runId,
        frame.timeId,
        frame.regionId,
        frame.field.name,
        frame.field.components,
        [...frame.field.dimensions],
        frame.field.unit,
        frame.sourceFingerprint,
        ...settings
    ]);
}

/** True when a descriptor still names the currently displayed exact frame. */
export function derivedViewMatchesFrame(view: OpenFOAMDerivedViewDescriptor, frame: OpenFOAMDerivedFrameIdentity): boolean {
    return (
        view.frame.projectFile === frame.projectFile &&
        view.frame.runId === frame.runId &&
        view.frame.timeId === frame.timeId &&
        view.frame.regionId === frame.regionId &&
        view.frame.sourceFingerprint === frame.sourceFingerprint &&
        view.frame.field.name === frame.field.name &&
        view.frame.field.components === frame.field.components &&
        view.frame.field.unit === frame.field.unit &&
        view.frame.field.dimensions.join(',') === frame.field.dimensions.join(',')
    );
}

/** Find one stored view by id. */
export function findOpenFOAMDerivedView(
    views: readonly OpenFOAMDerivedViewDescriptor[] | undefined,
    id: string
): OpenFOAMDerivedViewDescriptor | undefined {
    return views?.find((view) => view.id === id);
}

/**
 * Rename one stored view. Returns the updated list, or `undefined` when the
 * view is missing, the name is invalid, or another view already uses it.
 */
export function renameOpenFOAMDerivedView(
    views: readonly OpenFOAMDerivedViewDescriptor[],
    id: string,
    label: unknown
): OpenFOAMDerivedViewDescriptor[] | undefined {
    const name = normalizeOpenFOAMDerivedViewLabel(label);
    const index = views.findIndex((view) => view.id === id);
    if (name === undefined || index < 0) {
        return undefined;
    }
    if (views.some((view, other) => other !== index && view.label.toLowerCase() === name.toLowerCase())) {
        return undefined;
    }
    const next = [...views];
    next[index] = { ...next[index], label: name };
    return next;
}

/**
 * Insert or replace one stored view.
 *
 * A replacement keeps its position; a new view appends when the list has
 * room. Returns `undefined` for an invalid descriptor or a duplicate label.
 */
export function upsertOpenFOAMDerivedView(
    views: readonly OpenFOAMDerivedViewDescriptor[],
    descriptor: OpenFOAMDerivedViewDescriptor
): OpenFOAMDerivedViewDescriptor[] | undefined {
    if (!isOpenFOAMDerivedViewDescriptor(descriptor)) {
        return undefined;
    }
    const index = views.findIndex((view) => view.id === descriptor.id);
    if (index < 0 && views.length >= OPENFOAM_DERIVED_VIEW_MAX_COUNT) {
        return undefined;
    }
    if (views.some((view) => view.id !== descriptor.id && view.label.toLowerCase() === descriptor.label.toLowerCase())) {
        return undefined;
    }
    if (index < 0) {
        return [...views, descriptor];
    }
    const next = [...views];
    next[index] = descriptor;
    return next;
}

/** Remove one stored view; unknown ids leave the list unchanged. */
export function removeOpenFOAMDerivedView(views: readonly OpenFOAMDerivedViewDescriptor[], id: string): OpenFOAMDerivedViewDescriptor[] {
    return views.filter((view) => view.id !== id);
}

/** Human-readable one-line summary shared by the outline and dialogs. */
export function derivedViewSummary(view: OpenFOAMDerivedViewDescriptor): string {
    const location = `${view.frame.regionId} · write ${view.frame.timeId} ${view.frame.timeUnit}`;
    if (view.kind === 'temperature-isosurface') {
        const iso = view.isosurface?.isoValue;
        return `Isosurface${iso === undefined ? '' : ` ${iso} ${view.units.field}`} · ${location}`;
    }
    const seeds = view.streamlines?.seedCount;
    const patch = view.streamlines?.seedPatch;
    return `Streamlines${patch === undefined ? '' : ` from ${patch}`}${seeds === undefined ? '' : ` · ${seeds} seeds`} · ${location}`;
}
