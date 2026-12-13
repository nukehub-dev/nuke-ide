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
import {
    OPENFOAM_DERIVED_ALGORITHM_VERSION,
    OPENFOAM_DERIVED_VIEW_VERSION,
    derivedViewCacheKey,
    derivedViewMatchesFrame,
    derivedViewNeedsRegeneration,
    derivedViewSummary,
    findOpenFOAMDerivedView,
    isOpenFOAMDerivedViewDescriptor,
    isOpenFOAMDerivedViewList,
    normalizeOpenFOAMDerivedViewLabel,
    removeOpenFOAMDerivedView,
    renameOpenFOAMDerivedView,
    upsertOpenFOAMDerivedView,
    type OpenFOAMDerivedViewDescriptor
} from './openfoam-derived-view';

const QUANTITY = JSON.stringify(['cell', 'T', [0, 0, 0, 1, 0, 0, 0], 1, 'K']);

function isoView(overrides: Partial<OpenFOAMDerivedViewDescriptor> = {}): OpenFOAMDerivedViewDescriptor {
    return {
        version: OPENFOAM_DERIVED_VIEW_VERSION,
        id: 'inlet-isosurface',
        label: 'Inlet isosurface',
        kind: 'temperature-isosurface',
        frame: {
            projectFile: '/workspace/channel.nuke-openfoam',
            runId: 'run-1',
            timeId: '0.1',
            timeUnit: 's',
            regionId: 'default',
            field: { name: 'T', association: 'cell', components: 1, dimensions: [0, 0, 0, 1, 0, 0, 0], unit: 'K' },
            sourceFingerprint: '0123456789abcdef01234567'
        },
        selection: { timeId: '0.1', quantityId: QUANTITY, regionIds: ['default'], component: 0 },
        algorithmVersion: OPENFOAM_DERIVED_ALGORITHM_VERSION,
        units: { field: 'K', derived: 'K' },
        isosurface: { isoValue: 301.5 },
        artifact: {
            cacheKey: '0123456789abcdef01234567-0123456789ab',
            bytes: 2048,
            points: 120,
            cells: 40,
            bounds: [0, 1, 0, 0.1, 0, 0.1],
            fieldRange: [300, 302]
        },
        view: { version: 1, camera: { position: [1, 2, 3] } },
        createdAt: '2026-01-02T03:04:05.000Z',
        ...overrides
    };
}

function streamlineView(overrides: Partial<OpenFOAMDerivedViewDescriptor> = {}): OpenFOAMDerivedViewDescriptor {
    return {
        ...isoView(),
        id: 'feed-streamlines',
        label: 'Feed streamlines',
        kind: 'velocity-streamlines',
        frame: {
            ...isoView().frame,
            field: { name: 'U', association: 'cell', components: 3, dimensions: [0, 1, -1, 0, 0, 0, 0], unit: 'm/s' }
        },
        selection: {
            timeId: '0.1',
            quantityId: JSON.stringify(['cell', 'U', [0, 1, -1, 0, 0, 0, 0], 3, 'm/s']),
            regionIds: ['default']
        },
        units: { field: 'm/s', derived: 'm/s' },
        isosurface: undefined,
        streamlines: { seedPatch: 'feed', seedCount: 16, stepLength: 0.001, maxSteps: 400, maxLength: 0.5 },
        artifact: {
            cacheKey: '0123456789abcdef01234567-abcdef012345',
            bytes: 4096,
            points: 300,
            cells: 16,
            bounds: [0, 1, 0, 0.1, 0, 0.1],
            maxSpeed: 1.2
        },
        ...overrides
    };
}

describe('derived view descriptors', () => {
    it('accepts both kinds and rejects mismatched field identities', () => {
        expect(isOpenFOAMDerivedViewDescriptor(isoView())).toBe(true);
        expect(isOpenFOAMDerivedViewDescriptor(streamlineView())).toBe(true);

        expect(
            isOpenFOAMDerivedViewDescriptor(
                isoView({
                    frame: { ...isoView().frame, field: { ...isoView().frame.field, components: 3 } }
                })
            )
        ).toBe(false);
        expect(
            isOpenFOAMDerivedViewDescriptor(
                streamlineView({
                    streamlines: undefined,
                    isosurface: { isoValue: 1 }
                })
            )
        ).toBe(false);
        expect(
            isOpenFOAMDerivedViewDescriptor({
                ...isoView(),
                frame: { ...isoView().frame, sourceFingerprint: '../mesh' }
            })
        ).toBe(false);
        expect(
            isOpenFOAMDerivedViewDescriptor({
                ...isoView(),
                selection: { ...isoView().selection, timeId: '0.2' }
            })
        ).toBe(false);
        expect(
            isOpenFOAMDerivedViewDescriptor({
                ...isoView(),
                selection: { ...isoView().selection, regionIds: ['fluid'] }
            })
        ).toBe(false);
    });

    it('validates names, ids, labels and artifact budgets', () => {
        expect(normalizeOpenFOAMDerivedViewLabel('  Inlet isosurface  ')).toBe('Inlet isosurface');
        expect(normalizeOpenFOAMDerivedViewLabel('   ')).toBeUndefined();
        expect(normalizeOpenFOAMDerivedViewLabel('bad\u0000name')).toBeUndefined();
        expect(normalizeOpenFOAMDerivedViewLabel('x'.repeat(81))).toBeUndefined();

        expect(isOpenFOAMDerivedViewDescriptor({ ...isoView(), id: '../escape' })).toBe(false);
        expect(isOpenFOAMDerivedViewDescriptor({ ...isoView(), label: ' padded ' })).toBe(false);
        expect(isOpenFOAMDerivedViewDescriptor({ ...isoView(), label: 'x'.repeat(81) })).toBe(false);
        expect(
            isOpenFOAMDerivedViewDescriptor({
                ...isoView(),
                artifact: { ...isoView().artifact!, bytes: 65 * 1024 * 1024 }
            })
        ).toBe(false);
        expect(
            isOpenFOAMDerivedViewDescriptor({
                ...isoView(),
                artifact: { ...isoView().artifact!, bounds: [1, 0, 0, 1, 0, 1] }
            })
        ).toBe(false);
        expect(isOpenFOAMDerivedViewDescriptor({ ...isoView(), version: 2 })).toBe(false);
        expect(isOpenFOAMDerivedViewDescriptor({ ...isoView(), algorithmVersion: '' })).toBe(false);
        expect(isOpenFOAMDerivedViewDescriptor({ ...isoView(), view: { value: 'x'.repeat(20000) } })).toBe(false);
    });

    it('validates lists with unique ids and case-insensitive labels', () => {
        expect(isOpenFOAMDerivedViewList([])).toBe(true);
        expect(isOpenFOAMDerivedViewList([isoView(), streamlineView()])).toBe(true);
        expect(isOpenFOAMDerivedViewList([isoView(), isoView({ id: 'other' })])).toBe(false);
        expect(isOpenFOAMDerivedViewList([isoView(), streamlineView({ label: 'INLET ISOSURFACE' })])).toBe(false);
        expect(isOpenFOAMDerivedViewList([isoView(), { ...streamlineView(), version: 2 }])).toBe(false);
        expect(isOpenFOAMDerivedViewList('views')).toBe(false);
    });
});

describe('derived view cache identity', () => {
    it('normalizes the exact frame and settings into one stable key', () => {
        const view = isoView();
        const reordered: OpenFOAMDerivedViewDescriptor = {
            ...view,
            frame: {
                ...view.frame,
                field: {
                    unit: 'K',
                    dimensions: [0, 0, 0, 1, 0, 0, 0],
                    components: 1,
                    association: 'cell',
                    name: 'T'
                }
            }
        };
        expect(derivedViewCacheKey(view)).toBe(derivedViewCacheKey(reordered));
        expect(derivedViewCacheKey({ ...view, isosurface: { isoValue: 301.6 } })).not.toBe(derivedViewCacheKey(view));
        expect(
            derivedViewCacheKey({
                ...view,
                frame: { ...view.frame, sourceFingerprint: 'fedcba9876543210fedcba98' }
            })
        ).not.toBe(derivedViewCacheKey(view));
    });

    it('matches only the same exact frame and flags old algorithms for regeneration', () => {
        const view = isoView();
        expect(derivedViewMatchesFrame(view, view.frame)).toBe(true);
        expect(derivedViewMatchesFrame(view, { ...view.frame, timeId: '0.2' })).toBe(false);
        expect(derivedViewMatchesFrame(view, { ...view.frame, sourceFingerprint: 'a'.repeat(24) })).toBe(false);
        expect(derivedViewNeedsRegeneration(view)).toBe(false);
        expect(derivedViewNeedsRegeneration({ ...view, algorithmVersion: '0' })).toBe(true);
    });
});

describe('derived view collections', () => {
    it('renames, upserts and removes by stable id', () => {
        const views = [isoView(), streamlineView()];
        const renamed = renameOpenFOAMDerivedView(views, 'inlet-isosurface', ' Warm wall ');
        expect(renamed?.[0].label).toBe('Warm wall');
        expect(renameOpenFOAMDerivedView(views, 'inlet-isosurface', 'feed streamlines')).toBeUndefined();
        expect(renameOpenFOAMDerivedView(views, 'missing', 'name')).toBeUndefined();
        expect(renameOpenFOAMDerivedView(views, 'inlet-isosurface', '  ')).toBeUndefined();

        const replacement = isoView({ label: 'Replacement' });
        const updated = upsertOpenFOAMDerivedView(views, replacement);
        expect(updated?.[0]).toEqual(replacement);
        expect(updated).toHaveLength(2);
        expect(upsertOpenFOAMDerivedView(views, isoView({ label: 'feed streamlines' }))).toBeUndefined();
        expect(
            upsertOpenFOAMDerivedView(
                Array.from({ length: 50 }, (_, index) => isoView({ id: `v-${index}`, label: `View ${index}` })),
                isoView()
            )
        ).toBeUndefined();
        expect(removeOpenFOAMDerivedView(views, 'inlet-isosurface').map(({ id }) => id)).toEqual(['feed-streamlines']);
        expect(removeOpenFOAMDerivedView(views, 'missing')).toHaveLength(2);
        expect(findOpenFOAMDerivedView(views, 'feed-streamlines')?.kind).toBe('velocity-streamlines');
    });

    it('summarizes the exact write and parameters', () => {
        expect(derivedViewSummary(isoView())).toContain('Isosurface 301.5 K');
        expect(derivedViewSummary(isoView())).toContain('write 0.1 s');
        expect(derivedViewSummary(streamlineView())).toContain('from feed');
        expect(derivedViewSummary(streamlineView())).toContain('16 seeds');
    });
});
