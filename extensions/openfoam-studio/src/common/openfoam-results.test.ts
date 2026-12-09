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
import type { OpenFOAMDerivedViewDescriptor } from './openfoam-derived-view';
import {
    isOpenFOAMResultsPreferences,
    openFOAMDerivedViews,
    withOpenFOAMDerivedViews,
    type OpenFOAMResultsPreferences
} from './openfoam-results';

const VIEW: OpenFOAMDerivedViewDescriptor = {
    version: 1,
    id: 'temperature-surface',
    label: 'Temperature surface',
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
    selection: {
        timeId: '0.1',
        quantityId: JSON.stringify(['cell', 'T', [0, 0, 0, 1, 0, 0, 0], 1, 'K']),
        regionIds: ['default']
    },
    algorithmVersion: '1',
    units: { field: 'K', derived: 'K' },
    isosurface: { isoValue: 301 }
};

describe('OpenFOAM Results preferences', () => {
    it('keeps older projects without derived views valid', () => {
        expect(isOpenFOAMResultsPreferences({})).toBe(true);
        expect(isOpenFOAMResultsPreferences({ referenceRunId: 'run-1' })).toBe(true);
        expect(isOpenFOAMResultsPreferences({ derivedViews: undefined })).toBe(true);
    });

    it('accepts a valid derived-view list and rejects malformed entries', () => {
        expect(isOpenFOAMResultsPreferences({ derivedViews: [VIEW] })).toBe(true);
        expect(isOpenFOAMResultsPreferences({ derivedViews: [{ ...VIEW, kind: 'volume' }] })).toBe(false);
        expect(isOpenFOAMResultsPreferences({ derivedViews: [VIEW, VIEW] })).toBe(false);
        expect(isOpenFOAMResultsPreferences({ derivedViews: 'views' })).toBe(false);
    });

    it('replaces and clears the list without touching the comparison', () => {
        const preferences: OpenFOAMResultsPreferences = {
            referenceRunId: 'run-1',
            comparison: {
                panes: [
                    { runId: 'run-1', selection: { timeId: '0.1', quantityId: 'q', regionIds: ['default'] }, view: {} },
                    { runId: 'run-2', selection: { timeId: '0.1', quantityId: 'q', regionIds: ['default'] }, view: {} }
                ],
                linkCameras: true,
                sharedRange: false,
                showLabels: true
            }
        };
        expect(openFOAMDerivedViews(undefined)).toEqual([]);
        expect(openFOAMDerivedViews({ derivedViews: [VIEW] })).toEqual([VIEW]);
        const added = withOpenFOAMDerivedViews(preferences, [VIEW]);
        expect(added.derivedViews).toEqual([VIEW]);
        expect(added.referenceRunId).toBe('run-1');
        expect(added.comparison).toEqual(preferences.comparison);
        const cleared = withOpenFOAMDerivedViews(added, []);
        expect(cleared.derivedViews).toBeUndefined();
        expect(cleared.comparison).toEqual(preferences.comparison);
    });
});
