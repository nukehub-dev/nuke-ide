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

import { describe, expect, it } from 'vitest';
import type { FfnDerivedViewResult, FfnRunField, FfnRunFieldsResult } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMDerivedViewDescriptor } from '../../common/openfoam-derived-view';
import {
    DEFAULT_DERIVED_SEED_COUNT,
    availableDerivedField,
    buildDerivedViewRequest,
    defaultIsoValue,
    derivedIsoError,
    derivedQuantityId,
    derivedSeedCountError,
    derivedSeedPatches,
    derivedViewDescriptor,
    derivedViewFailureMessage,
    derivedViewSuccessMessage,
    descriptorRegenerationRequest,
    formatDerivedRange,
    missingDerivedFieldMessage,
    parseDerivedQuantityId,
    suggestedDerivedViewLabel
} from './openfoam-derived-view-model';

const TEMPERATURE: FfnRunField = {
    name: 'T',
    label: 'Temperature',
    unit: 'K',
    association: 'cell',
    dimensions: [0, 0, 0, 1, 0, 0, 0],
    components: 1
};

const VELOCITY: FfnRunField = {
    name: 'U',
    label: 'Velocity',
    unit: 'm/s',
    association: 'cell',
    dimensions: [0, 1, -1, 0, 0, 0, 0],
    components: 3
};

const STEP = {
    id: '0.1',
    fields: [
        { regionId: 'default', quantityId: derivedQuantityId(TEMPERATURE) },
        { regionId: 'default', quantityId: derivedQuantityId(VELOCITY) },
        { regionId: 'solid', quantityId: derivedQuantityId(TEMPERATURE) }
    ]
};

const QUANTITIES = [derivedQuantityId(TEMPERATURE), derivedQuantityId(VELOCITY)];

function inventory(): FfnRunFieldsResult {
    return {
        success: true,
        findings: [],
        regions: [{ id: 'default', label: 'Default', patches: ['walls', 'feed', 'drain'], times: [] }]
    };
}

function isoResult(overrides: Partial<FfnDerivedViewResult> = {}): FfnDerivedViewResult {
    return {
        success: true,
        findings: [],
        kind: 'temperature-isosurface',
        format: 'vtp',
        algorithmVersion: '1',
        artifact: '/tmp/derived-abc.vtp',
        artifactBytes: 2048,
        arrays: ['T'],
        units: { field: 'K', derived: 'K' },
        sourceFingerprint: '0123456789abcdef01234567',
        cacheKey: '0123456789abcdef01234567-0123456789ab',
        isoValue: 301,
        fieldRange: [300, 302],
        pointCount: 120,
        cellCount: 40,
        bounds: [0, 1, 0, 0.1, 0, 0.1],
        interpolation: 'cell-to-point-average',
        contour: 'marching-cubes',
        ...overrides
    };
}

function lineResult(overrides: Partial<FfnDerivedViewResult> = {}): FfnDerivedViewResult {
    return {
        success: true,
        findings: [],
        kind: 'velocity-streamlines',
        format: 'vtp',
        algorithmVersion: '1',
        artifact: '/tmp/derived-lines.vtp',
        artifactBytes: 4096,
        arrays: ['speed'],
        units: { field: 'm/s', derived: 'm/s' },
        sourceFingerprint: '0123456789abcdef01234567',
        cacheKey: '0123456789abcdef01234567-abcdef012345',
        pointCount: 300,
        cellCount: 16,
        bounds: [0, 1, 0, 0.1, 0, 0.1],
        maxSpeed: 1.25,
        speedRange: [0.1, 1.25],
        seeds: {
            requested: 16,
            accepted: 16,
            completed: 15,
            skipped: 0,
            patch: 'feed',
            density: 80,
            positions: [[0, 0.05, 0.05]]
        },
        integration: {
            method: 'rk2-midpoint',
            sampling: 'containing-cell',
            stepLength: 0.001,
            maxSteps: 400,
            maxLength: 0.5,
            pointBudget: 6401
        },
        terminations: { 'mesh-exit': 15, 'step-budget': 1 },
        truncated: false,
        ...overrides
    };
}

describe('derived view availability', () => {
    it('round-trips the field-series quantity identity', () => {
        expect(parseDerivedQuantityId(derivedQuantityId(TEMPERATURE))).toEqual({ ...TEMPERATURE, label: 'T' });
        expect(parseDerivedQuantityId('not-json')).toBeUndefined();
        expect(parseDerivedQuantityId(JSON.stringify(['cell', 'T']))).toBeUndefined();
    });

    it('offers each action only for its saved field in a visible region', () => {
        expect(availableDerivedField(STEP, QUANTITIES, new Set(['default']), 'temperature-isosurface')).toEqual({
            ...TEMPERATURE,
            label: 'T'
        });
        expect(availableDerivedField(STEP, QUANTITIES, new Set(['default']), 'velocity-streamlines')).toEqual({
            ...VELOCITY,
            label: 'U'
        });
        expect(availableDerivedField(STEP, QUANTITIES, new Set(['solid']), 'temperature-isosurface')).toEqual({
            ...TEMPERATURE,
            label: 'T'
        });
        expect(availableDerivedField(STEP, QUANTITIES, new Set(['solid']), 'velocity-streamlines')).toBeUndefined();
        expect(
            availableDerivedField({ id: '0.2', fields: [] }, QUANTITIES, new Set(['default']), 'temperature-isosurface')
        ).toBeUndefined();
        expect(availableDerivedField(undefined, QUANTITIES, new Set(['default']), 'temperature-isosurface')).toBeUndefined();
        expect(missingDerivedFieldMessage('temperature-isosurface')).toContain('Temperature is unavailable');
        expect(missingDerivedFieldMessage('velocity-streamlines')).toContain('Velocity is unavailable');
    });

    it('sorts inlet-looking patches first and formats the range', () => {
        expect(derivedSeedPatches(inventory(), 'default')).toEqual(['feed', 'drain', 'walls']);
        expect(derivedSeedPatches(undefined, 'default')).toEqual([]);
        expect(formatDerivedRange([300, 302], 'K')).toBe('300 to 302 K');
        expect(defaultIsoValue([300, 302])).toBe(301);
        expect(defaultIsoValue(undefined)).toBeUndefined();
    });

    it('validates the typed isovalue and seed count', () => {
        expect(derivedIsoError('301', [300, 302])).toBeUndefined();
        expect(derivedIsoError('', [300, 302])).toContain('Enter an isovalue');
        expect(derivedIsoError('nan')).toContain('finite');
        expect(derivedIsoError('303', [300, 302])).toContain('between 300 and 302');
        expect(derivedSeedCountError(String(DEFAULT_DERIVED_SEED_COUNT))).toBeUndefined();
        expect(derivedSeedCountError('0')).toContain('between 1 and 64');
        expect(derivedSeedCountError('1.5')).toContain('between 1 and 64');
    });
});

describe('derived view requests and descriptors', () => {
    it('builds one request per kind', () => {
        const iso = buildDerivedViewRequest({
            projectFile: '/tmp/channel.nuke-openfoam',
            runId: 'run-1',
            kind: 'temperature-isosurface',
            regionId: 'default',
            timeId: '0.1',
            field: TEMPERATURE,
            isoValue: 301
        });
        expect(iso.source).toEqual({
            name: 'T',
            association: 'cell',
            components: 1,
            dimensions: [0, 0, 0, 1, 0, 0, 0],
            unit: 'K'
        });
        expect(iso.isoValue).toBe(301);
        const lines = buildDerivedViewRequest({
            projectFile: '/tmp/channel.nuke-openfoam',
            runId: 'run-1',
            kind: 'velocity-streamlines',
            regionId: 'default',
            timeId: '0.1',
            field: VELOCITY,
            seedPatch: 'feed',
            seedCount: 8
        });
        expect(lines.seedPatch).toBe('feed');
        expect(lines.seedCount).toBe(8);
        expect(lines.isoValue).toBeUndefined();
    });

    it('builds a validated isosurface descriptor and regenerates the same request', () => {
        const descriptor = derivedViewDescriptor({
            label: 'Iso 301 K',
            kind: 'temperature-isosurface',
            projectFile: '/tmp/channel.nuke-openfoam',
            runId: 'run-1',
            timeId: '0.1',
            timeUnit: 's',
            regionId: 'default',
            field: TEMPERATURE,
            result: isoResult(),
            isoValue: 301,
            selection: { quantityId: derivedQuantityId(TEMPERATURE), regionIds: ['default'] },
            view: { version: 1 },
            now: new Date('2026-01-02T03:04:05Z')
        });
        expect(descriptor?.label).toBe('Iso 301 K');
        expect(descriptor?.isosurface?.isoValue).toBe(301);
        expect(descriptor?.artifact?.points).toBe(120);
        expect(descriptor?.createdAt).toBe('2026-01-02T03:04:05.000Z');
        expect(descriptorRegenerationRequest(descriptor!).isoValue).toBe(301);
    });

    it('keeps the displayed quantity separate from the derived source field', () => {
        const descriptor = derivedViewDescriptor({
            label: 'Temperature over speed',
            kind: 'temperature-isosurface',
            projectFile: '/tmp/channel.nuke-openfoam',
            runId: 'run-1',
            timeId: '0.1',
            timeUnit: 's',
            regionId: 'default',
            field: TEMPERATURE,
            result: isoResult(),
            isoValue: 301,
            selection: { quantityId: derivedQuantityId(VELOCITY), regionIds: ['default'], component: 0 },
            now: new Date('2026-01-02T03:04:05Z')
        });
        expect(descriptor?.frame.field.name).toBe('T');
        expect(descriptor?.selection.quantityId).toBe(derivedQuantityId(VELOCITY));
        expect(descriptor?.selection.component).toBe(0);
    });

    it('builds a streamline descriptor from the measured integration summary', () => {
        const descriptor = derivedViewDescriptor({
            label: 'Feed lines',
            kind: 'velocity-streamlines',
            projectFile: '/tmp/channel.nuke-openfoam',
            runId: 'run-1',
            timeId: '0.1',
            timeUnit: 's',
            regionId: 'default',
            field: VELOCITY,
            result: lineResult(),
            seedCount: 16,
            selection: { quantityId: derivedQuantityId(VELOCITY), regionIds: ['default'] },
            now: new Date('2026-01-02T03:04:05Z')
        });
        expect(descriptor?.streamlines).toEqual({
            seedPatch: 'feed',
            seedCount: 16,
            stepLength: 0.001,
            maxSteps: 400,
            maxLength: 0.5
        });
        expect(descriptor?.artifact?.maxSpeed).toBe(1.25);
        expect(descriptorRegenerationRequest(descriptor!).seedPatch).toBe('feed');
    });

    it('rejects incomplete results, bad labels, and range probes', () => {
        const base = {
            label: 'Iso',
            kind: 'temperature-isosurface' as const,
            projectFile: '/tmp/channel.nuke-openfoam',
            runId: 'run-1',
            timeId: '0.1',
            timeUnit: 's' as const,
            regionId: 'default',
            field: TEMPERATURE,
            isoValue: 301,
            selection: { quantityId: derivedQuantityId(TEMPERATURE), regionIds: ['default'] }
        };
        expect(derivedViewDescriptor({ ...base, result: isoResult({ artifact: undefined }) })).toBeUndefined();
        expect(derivedViewDescriptor({ ...base, result: isoResult({ artifactBytes: 0 }) })).toBeUndefined();
        expect(derivedViewDescriptor({ ...base, label: ' ', result: isoResult() })).toBeUndefined();
        expect(derivedViewDescriptor({ ...base, result: isoResult({ kind: 'velocity-streamlines', bounds: undefined }) })).toBeUndefined();
    });

    it('keeps failure messages distinct and summarizes success', () => {
        const missing = derivedViewFailureMessage({
            success: false,
            findings: [{ severity: 'error', code: 'openfoam.derived-field-unavailable', message: 'T is missing' }]
        });
        const empty = derivedViewFailureMessage({
            success: false,
            findings: [{ severity: 'error', code: 'openfoam.derived-empty-contour', message: 'No surface' }]
        });
        const seeds = derivedViewFailureMessage({
            success: false,
            findings: [{ severity: 'error', code: 'openfoam.derived-invalid-seeds', message: 'No seed' }]
        });
        expect(missing).toContain('Missing data');
        expect(empty).toContain('Empty contour');
        expect(seeds).toContain('Invalid seeds');
        expect(derivedViewSuccessMessage(isoResult())).toContain('301 K');
        expect(derivedViewSuccessMessage(lineResult())).toContain('15/16 completed');
        expect(derivedViewSuccessMessage(lineResult())).toContain('max speed 1.25 m/s');
    });

    it('suggests a unique name for the current write', () => {
        const existing = [{ label: 'Temperature isosurface 0.1 s' } as OpenFOAMDerivedViewDescriptor];
        expect(suggestedDerivedViewLabel('temperature-isosurface', '0.1', 's', 'default', existing)).toBe(
            'Temperature isosurface 0.1 s (2)'
        );
        expect(suggestedDerivedViewLabel('velocity-streamlines', '0.1', 's', 'default', [])).toBe('Velocity streamlines 0.1 s');
    });
});
