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
 * Pure model for OpenFOAM's derived-view forms and descriptor construction.
 * Availability, request validation, failure messages, and saved-view payloads
 * live here so the widget stays a renderer.
 *
 * @module openfoam-studio/browser/widgets
 */

import type {
    FfnDerivedViewKind,
    FfnDerivedViewRequest,
    FfnDerivedViewResult,
    FfnRunField,
    FfnRunFieldsResult
} from '../../common/openfoam-studio-protocol';
import {
    OPENFOAM_DERIVED_ALGORITHM_VERSION,
    OPENFOAM_DERIVED_VIEW_VERSION,
    isOpenFOAMDerivedViewDescriptor,
    normalizeOpenFOAMDerivedViewLabel,
    type OpenFOAMDerivedViewDescriptor
} from '../../common/openfoam-derived-view';

/** Default seed count offered by the streamline form. */
export const DEFAULT_DERIVED_SEED_COUNT = 16;

/** Maximum seed count accepted by the bridge. */
export const MAX_DERIVED_SEED_COUNT = 64;

/** Minimal series-step shape used for availability checks. */
export interface DerivedSeriesStep {
    id: string;
    fields: readonly { regionId: string; quantityId: string }[];
}

/** Decode the opaque field-series quantity id into a saved cell field. */
export function parseDerivedQuantityId(value: string): FfnRunField | undefined {
    try {
        const parsed: unknown = JSON.parse(value);
        if (
            !Array.isArray(parsed) ||
            parsed[0] !== 'cell' ||
            typeof parsed[1] !== 'string' ||
            !Array.isArray(parsed[2]) ||
            parsed[2].length !== 7 ||
            !parsed[2].every((entry) => Number.isSafeInteger(entry)) ||
            (parsed[3] !== 1 && parsed[3] !== 3) ||
            typeof parsed[4] !== 'string'
        ) {
            return undefined;
        }
        return {
            name: parsed[1],
            association: 'cell',
            dimensions: parsed[2] as number[],
            components: parsed[3],
            unit: parsed[4],
            label: parsed[1]
        };
    } catch {
        return undefined;
    }
}

/** Encode one saved field with the same identity playback uses. */
export function derivedQuantityId(field: Pick<FfnRunField, 'association' | 'name' | 'dimensions' | 'components' | 'unit'>): string {
    return JSON.stringify([field.association, field.name, field.dimensions, field.components, field.unit]);
}

function matchesKind(field: FfnRunField, kind: FfnDerivedViewKind): boolean {
    return kind === 'temperature-isosurface'
        ? field.name === 'T' && field.components === 1 && field.unit === 'K' && field.dimensions.join(',') === '0,0,0,1,0,0,0'
        : field.name === 'U' && field.components === 3 && field.unit === 'm/s' && field.dimensions.join(',') === '0,1,-1,0,0,0,0';
}

/**
 * The saved field for one kind when the current exact write exposes it in a
 * visible region. Undefined hides the add action; `missingReason` explains why.
 */
export function availableDerivedField(
    step: DerivedSeriesStep | undefined,
    quantityIds: readonly string[],
    visibleRegions: ReadonlySet<string>,
    kind: FfnDerivedViewKind
): FfnRunField | undefined {
    if (!step) {
        return undefined;
    }
    for (const id of step.fields) {
        if (!visibleRegions.has(id.regionId)) {
            continue;
        }
        if (!quantityIds.includes(id.quantityId)) {
            continue;
        }
        const field = parseDerivedQuantityId(id.quantityId);
        if (field && matchesKind(field, kind)) {
            return field;
        }
    }
    return undefined;
}

/** One message for missing source data, distinct from empty generated geometry. */
export function missingDerivedFieldMessage(kind: FfnDerivedViewKind): string {
    return kind === 'temperature-isosurface'
        ? 'Temperature is unavailable at this exact write in the visible region.'
        : 'Velocity is unavailable at this exact write in the visible region.';
}

/** Named patches of one region, inlet-looking names first. */
export function derivedSeedPatches(inventory: FfnRunFieldsResult | undefined, regionId: string): string[] {
    const patches = inventory?.regions.find((region) => region.id === regionId)?.patches ?? [];
    const preferred = /inlet|feed|supply|entry/i;
    return [...patches].sort((left, right) => {
        const a = preferred.test(left) ? 0 : 1;
        const b = preferred.test(right) ? 0 : 1;
        return a - b || left.localeCompare(right);
    });
}

/** Midpoint isovalue when the displayed frame exposes the temperature range. */
export function defaultIsoValue(range: readonly [number, number] | undefined): number | undefined {
    if (!range || !Number.isFinite(range[0]) || !Number.isFinite(range[1]) || range[0] > range[1]) {
        return undefined;
    }
    return range[0] + (range[1] - range[0]) / 2;
}

/** Validate a typed isovalue against the optional available range. */
export function derivedIsoError(value: string, range?: readonly [number, number]): string | undefined {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        return 'Enter an isovalue in the native temperature unit.';
    }
    const iso = Number(trimmed);
    if (!Number.isFinite(iso)) {
        return 'Enter a finite isovalue.';
    }
    if (range && (iso < range[0] || iso > range[1])) {
        return `Enter a value between ${range[0]} and ${range[1]}.`;
    }
    return undefined;
}

/** Validate the requested seed count. */
export function derivedSeedCountError(value: string): string | undefined {
    const count = Number(value.trim());
    return Number.isSafeInteger(count) && count >= 1 && count <= MAX_DERIVED_SEED_COUNT
        ? undefined
        : `Enter between 1 and ${MAX_DERIVED_SEED_COUNT} seeds.`;
}

/** Format the available isovalue range with its unit. */
export function formatDerivedRange(range: readonly [number, number] | undefined, unit: string): string {
    return range ? `${range[0]} to ${range[1]} ${unit}` : `range unavailable until the field is read`;
}

export interface DerivedViewRequestInput {
    projectFile: string;
    runId: string;
    kind: FfnDerivedViewKind;
    regionId: string;
    timeId: string;
    field: FfnRunField;
    isoValue?: number;
    seedPatch?: string;
    seedCount?: number;
    stepLength?: number;
    maxSteps?: number;
    maxLength?: number;
}

/** Build the one generation request for the selected exact frame. */
export function buildDerivedViewRequest(input: DerivedViewRequestInput): FfnDerivedViewRequest {
    return {
        projectFile: input.projectFile,
        runId: input.runId,
        kind: input.kind,
        region: input.regionId,
        timeId: input.timeId,
        source: {
            name: input.field.name,
            association: 'cell',
            components: input.field.components,
            dimensions: [...input.field.dimensions],
            unit: input.field.unit
        },
        ...(input.kind === 'temperature-isosurface'
            ? { ...(input.isoValue !== undefined ? { isoValue: input.isoValue } : {}) }
            : {
                  seedPatch: input.seedPatch,
                  seedCount: input.seedCount,
                  ...(input.stepLength !== undefined ? { stepLength: input.stepLength } : {}),
                  ...(input.maxSteps !== undefined ? { maxSteps: input.maxSteps } : {}),
                  ...(input.maxLength !== undefined ? { maxLength: input.maxLength } : {})
              })
    };
}

/** Suggested name for a new view, unique in the current list. */
export function suggestedDerivedViewLabel(
    kind: FfnDerivedViewKind,
    timeId: string,
    timeUnit: string,
    regionId: string,
    existing: readonly OpenFOAMDerivedViewDescriptor[]
): string {
    const base =
        kind === 'temperature-isosurface'
            ? `Temperature isosurface ${timeId} ${timeUnit}${regionId === 'default' ? '' : ` ${regionId}`}`
            : `Velocity streamlines ${timeId} ${timeUnit}${regionId === 'default' ? '' : ` ${regionId}`}`;
    const used = new Set(existing.map(({ label }) => label.toLowerCase()));
    if (!used.has(base.toLowerCase())) {
        return base.slice(0, 80);
    }
    for (let index = 2; index < 100; index++) {
        const candidate = `${base} (${index})`.slice(0, 80);
        if (!used.has(candidate.toLowerCase())) {
            return candidate;
        }
    }
    return base.slice(0, 80);
}

/** Request parameters a saved descriptor regenerates. */
export function descriptorRegenerationRequest(descriptor: OpenFOAMDerivedViewDescriptor): FfnDerivedViewRequest {
    return buildDerivedViewRequest({
        projectFile: descriptor.frame.projectFile,
        runId: descriptor.frame.runId,
        kind: descriptor.kind,
        regionId: descriptor.frame.regionId,
        timeId: descriptor.frame.timeId,
        field: { ...descriptor.frame.field, label: descriptor.frame.field.name },
        ...(descriptor.kind === 'temperature-isosurface'
            ? { isoValue: descriptor.isosurface?.isoValue }
            : {
                  seedPatch: descriptor.streamlines?.seedPatch,
                  seedCount: descriptor.streamlines?.seedCount,
                  stepLength: descriptor.streamlines?.stepLength,
                  maxSteps: descriptor.streamlines?.maxSteps,
                  maxLength: descriptor.streamlines?.maxLength
              })
    });
}

export interface DerivedDescriptorInput {
    label: string;
    kind: FfnDerivedViewKind;
    projectFile: string;
    runId: string;
    timeId: string;
    timeUnit: 's' | 'h';
    regionId: string;
    field: FfnRunField;
    result: FfnDerivedViewResult;
    isoValue?: number;
    seedCount?: number;
    selection: {
        quantityId: string;
        regionIds: readonly string[];
        component?: number;
    };
    view?: unknown;
    now?: Date;
}

/**
 * Build a validated descriptor from one successful generation. Returns
 * `undefined` for a range probe, a failed result, or incomplete metadata.
 */
export function derivedViewDescriptor(input: DerivedDescriptorInput): OpenFOAMDerivedViewDescriptor | undefined {
    const { result } = input;
    if (
        result.success !== true ||
        result.artifact === undefined ||
        result.artifactBytes === undefined ||
        result.cacheKey === undefined ||
        result.sourceFingerprint === undefined ||
        result.units === undefined ||
        result.pointCount === undefined ||
        result.cellCount === undefined ||
        result.bounds === undefined
    ) {
        return undefined;
    }
    const label = normalizeOpenFOAMDerivedViewLabel(input.label);
    if (label === undefined) {
        return undefined;
    }
    const settings =
        input.kind === 'temperature-isosurface'
            ? { isosurface: { isoValue: input.isoValue ?? result.isoValue ?? 0 } }
            : {
                  streamlines: {
                      seedPatch: result.seeds?.patch ?? '',
                      seedCount: input.seedCount ?? result.seeds?.requested ?? 0,
                      stepLength: result.integration?.stepLength ?? 0,
                      maxSteps: result.integration?.maxSteps ?? 0,
                      maxLength: result.integration?.maxLength ?? 0
                  }
              };
    const slug = label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40);
    const prefix = input.kind === 'temperature-isosurface' ? 'iso' : 'lines';
    const stamp = (input.now ?? new Date()).getTime().toString(36);
    const descriptor: OpenFOAMDerivedViewDescriptor = {
        version: OPENFOAM_DERIVED_VIEW_VERSION,
        id: `derived-${prefix}-${stamp}-${slug || 'view'}`.slice(0, 80),
        label,
        kind: input.kind,
        frame: {
            projectFile: input.projectFile,
            runId: input.runId,
            timeId: input.timeId,
            timeUnit: input.timeUnit,
            regionId: input.regionId,
            field: {
                name: input.field.name,
                association: 'cell',
                components: input.field.components,
                dimensions: [...input.field.dimensions],
                unit: input.field.unit
            },
            sourceFingerprint: result.sourceFingerprint
        },
        selection: {
            timeId: input.timeId,
            quantityId: input.selection.quantityId,
            regionIds: [...input.selection.regionIds],
            ...(input.selection.component !== undefined ? { component: input.selection.component } : {})
        },
        algorithmVersion: result.algorithmVersion ?? OPENFOAM_DERIVED_ALGORITHM_VERSION,
        units: { field: result.units.field, derived: result.units.derived },
        ...settings,
        artifact: {
            cacheKey: result.cacheKey,
            bytes: result.artifactBytes,
            points: result.pointCount,
            cells: result.cellCount,
            bounds: result.bounds,
            ...(result.fieldRange ? { fieldRange: result.fieldRange } : {}),
            ...(result.maxSpeed !== undefined ? { maxSpeed: result.maxSpeed } : {})
        },
        ...(input.view !== undefined ? { view: input.view } : {}),
        ...(input.now ? { createdAt: input.now.toISOString() } : {})
    };
    return isOpenFOAMDerivedViewDescriptor(descriptor) ? descriptor : undefined;
}

/** Distinct user-facing failure text for each bridge finding. */
export function derivedViewFailureMessage(result: FfnDerivedViewResult): string {
    const finding = result.findings.find(({ severity }) => severity === 'error') ?? result.findings[0];
    if (!finding) {
        return 'The derived view could not be generated.';
    }
    switch (finding.code) {
        case 'openfoam.derived-field-unavailable':
            return `Missing data: ${finding.message}`;
        case 'openfoam.derived-unsupported-topology':
            return `Unsupported topology: ${finding.message}`;
        case 'openfoam.derived-empty-contour':
            return `Empty contour: ${finding.message}`;
        case 'openfoam.derived-iso-out-of-range':
            return finding.message;
        case 'openfoam.derived-invalid-seeds':
            return `Invalid seeds: ${finding.message}`;
        case 'openfoam.derived-empty-streamlines':
            return `Empty geometry: ${finding.message}`;
        case 'openfoam.derived-over-budget':
            return `Preview limit: ${finding.message}`;
        case 'openfoam.derived-truncated':
        case 'openfoam.derived-seeds-skipped':
            return finding.message;
        default:
            return finding.message;
    }
}

/** One-line success summary for the form and overlay notice. */
export function derivedViewSuccessMessage(result: FfnDerivedViewResult): string {
    if (result.kind === 'temperature-isosurface') {
        const iso = result.isoValue;
        const cells = result.cellCount;
        return `Isosurface${iso === undefined ? '' : ` at ${iso} ${result.units?.field ?? ''}`}${
            cells === undefined ? '' : ` · ${cells} triangles`
        }`;
    }
    const seeds = result.seeds;
    const speeds = result.speedRange;
    return [
        `Streamlines${seeds ? ` · ${seeds.completed}/${seeds.accepted} completed from ${seeds.patch}` : ''}`,
        seeds ? `${Number(seeds.density).toPrecision(3)} seeds/m²` : undefined,
        speeds ? `max speed ${Number(speeds[1]).toPrecision(3)} ${result.units?.derived ?? ''}` : undefined,
        result.truncated ? 'truncated at the integration budget' : undefined
    ]
        .filter(Boolean)
        .join(' · ');
}
