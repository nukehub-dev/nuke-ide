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

import { describe, expect, it } from 'vitest';
import type { FfnRunFieldsResult, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMDerivedViewDescriptor } from '../../common/openfoam-derived-view';
import type { OpenFOAMSavedComparison } from '../../common/openfoam-results';
import type { OpenFOAMSample } from '../../common/openfoam-sampling';
import {
    buildResultsOutline,
    defaultOutlineExpansion,
    filterOutlineItems,
    outlineAncestors,
    outlineDescendants,
    outlineKeyboardNavigation,
    outlineSelectionForItem,
    outlineVisibleItems,
    type OpenFOAMOutlineItem
} from './openfoam-results-outline-model';

function attempt(id: string, startedAt: string, overrides: Partial<SavedFfnRun> = {}): SavedFfnRun {
    return {
        id,
        startedAt,
        status: 'succeeded',
        templateId: 'custom',
        solver: 'icoFoam',
        caseDirectory: `/tmp/${id}/case`,
        snapshotFile: `/tmp/${id}/input.json`,
        ...overrides
    };
}

function inventory(region: string, writes: string[], fields: string[]): FfnRunFieldsResult {
    return {
        success: true,
        timeUnit: 's',
        findings: [],
        regions: [
            {
                id: region,
                label: region,
                times: writes.map((id) => ({
                    id,
                    value: Number(id),
                    fields: fields.map((name) => ({
                        name,
                        label: name,
                        unit: name === 'T' ? 'K' : 'm/s',
                        association: 'cell' as const,
                        dimensions: [0, 0, 0, 0, 0, 0, 0],
                        components: 1 as const
                    }))
                }))
            }
        ]
    };
}

function comparison(): OpenFOAMSavedComparison {
    return {
        panes: [
            { runId: 'a', selection: { timeId: '0.2', quantityId: 'q', regionIds: ['default'] }, view: {} },
            { runId: 'b', selection: { timeId: '0.1', quantityId: 'q', regionIds: ['default'] }, view: {} }
        ],
        linkCameras: true,
        sharedRange: false,
        showLabels: true
    };
}

function sample(): OpenFOAMSample {
    return {
        id: 'probe-1',
        kind: 'point',
        label: 'Outlet probe',
        region: 'default',
        field: { name: 'T', unit: 'K', components: 1, dimensions: [0, 0, 0, 1, 0, 0, 0] },
        position: [0, 0, 0],
        units: 'm'
    };
}

function tree(targetWrite = '0.2'): OpenFOAMOutlineItem[] {
    return buildResultsOutline({
        attempts: [attempt('a', '2026-01-02T00:00:00Z'), attempt('b', '2026-01-01T00:00:00Z', { status: 'failed' })],
        inventories: { a: inventory('default', ['0.1', '0.2'], ['T', 'U']), b: undefined },
        samples: [sample()],
        comparison: comparison(),
        pinnedRunId: 'b',
        patchesByRegion: { default: ['inlet', 'outlet'] },
        target: { runId: 'a', region: 'default', write: targetWrite }
    });
}

describe('buildResultsOutline', () => {
    it('orders attempts newest first and separates selection from visibility', () => {
        const items = tree();
        expect(items.slice(0, 6).map((item) => item.id)).toEqual([
            'comparison',
            'comparison/pane:0',
            'comparison/pane:1',
            'attempt:a',
            'attempt:a/region:default',
            'attempt:a/region:default/patch:inlet'
        ]);
        const region = items.find((item) => item.id === 'attempt:a/region:default');
        expect(region?.controlsVisibility).toBe(true);
        expect(region?.selectable).toBe(true);
        const attemptRow = items.find((item) => item.id === 'attempt:b');
        expect(attemptRow?.detail).toContain('pinned reference');
        expect(attemptRow?.detail).toContain('regions load when selected');
    });

    it('expands fields only for the selected write', () => {
        const items = tree('0.2');
        const fields = items.filter((item) => item.kind === 'field');
        expect(fields.map((item) => item.field).sort()).toEqual(['T', 'U']);
        expect(fields.every((item) => item.depth === 3)).toBe(true);
        const collapsed = tree('missing');
        expect(collapsed.filter((item) => item.kind === 'field')).toHaveLength(0);
    });

    it('groups named derived views and resolves their exact selection', () => {
        const view: OpenFOAMDerivedViewDescriptor = {
            version: 1,
            id: 'feed-lines',
            label: 'Feed streamlines',
            kind: 'velocity-streamlines',
            frame: {
                projectFile: '/tmp/channel.nuke-openfoam',
                runId: 'a',
                timeId: '0.2',
                timeUnit: 's',
                regionId: 'default',
                field: {
                    name: 'U',
                    association: 'cell',
                    components: 3,
                    dimensions: [0, 1, -1, 0, 0, 0, 0],
                    unit: 'm/s'
                },
                sourceFingerprint: '0123456789abcdef01234567'
            },
            selection: {
                timeId: '0.2',
                quantityId: JSON.stringify(['cell', 'U', [0, 1, -1, 0, 0, 0, 0], 3, 'm/s']),
                regionIds: ['default']
            },
            algorithmVersion: '1',
            units: { field: 'm/s', derived: 'm/s' },
            streamlines: { seedPatch: 'inlet', seedCount: 8, stepLength: 0.001, maxSteps: 200, maxLength: 1 }
        };
        const items = buildResultsOutline({
            attempts: [attempt('a', '2026-01-02T00:00:00Z')],
            inventories: { a: inventory('default', ['0.2'], ['U']) },
            derivedViews: [view],
            target: { derivedViewId: 'feed-lines' }
        });
        const row = items.find((item) => item.id === 'derived-view:feed-lines');
        expect(row?.kind).toBe('derived-view');
        expect(row?.label).toBe('Feed streamlines');
        expect(row?.detail).toContain('from inlet');
        expect(outlineSelectionForItem(row!)).toEqual({ kind: 'derived-view', derivedViewId: 'feed-lines' });
        expect(defaultOutlineExpansion(items, { derivedViewId: 'feed-lines' }).has('derived-views')).toBe(true);
    });

    it('caps very long write lists without hiding the newest writes', () => {
        const writes = Array.from({ length: 250 }, (_, index) => String((index + 1) / 100));
        const items = buildResultsOutline({
            attempts: [attempt('a', '2026-01-02T00:00:00Z')],
            inventories: { a: inventory('default', writes, ['T']) }
        });
        expect(items.filter((item) => item.kind === 'write')).toHaveLength(200);
        expect(items.some((item) => item.id.endsWith('write-limit'))).toBe(true);
        expect(items.some((item) => item.label === 'write 2.5 s')).toBe(true);
    });
});

describe('outline filtering and navigation', () => {
    it('keeps matches and ancestors in order', () => {
        const items = tree();
        const filtered = filterOutlineItems(items, 'outlet');
        expect(filtered.map((item) => item.id)).toContain('attempt:a/region:default/patch:outlet');
        expect(filtered.map((item) => item.id)).toContain('attempt:a');
        expect(filtered.map((item) => item.id)).toContain('attempt:a/region:default');
    });

    it('honors expansion for the unfiltered tree', () => {
        const items = tree();
        const collapsed = new Set<string>(['comparison']);
        const visible = outlineVisibleItems(items, collapsed, '');
        expect(visible.some((item) => item.id === 'attempt:a/region:default')).toBe(false);
        const expanded = defaultOutlineExpansion(items, { runId: 'a', region: 'default', write: '0.2' });
        expect(expanded.has('attempt:a')).toBe(true);
        expect(expanded.has('attempt:a/region:default')).toBe(true);
        const rows = outlineVisibleItems(items, expanded, '');
        expect(rows.some((item) => item.kind === 'field')).toBe(true);
    });

    it('navigates with arrows, Home/End, expand, and collapse', () => {
        const items = tree();
        const expanded = new Set<string>(['comparison', 'attempt:a', 'samples']);
        const visible = outlineVisibleItems(items, expanded, '');
        expect(outlineKeyboardNavigation(visible, expanded, 'attempt:a', 'ArrowDown')?.id).toBe('attempt:a/region:default');
        expect(outlineKeyboardNavigation(visible, expanded, 'attempt:a', 'ArrowLeft')).toEqual({ id: 'attempt:a', action: 'collapse' });
        expect(outlineKeyboardNavigation(visible, expanded, 'attempt:a', 'ArrowRight')).toEqual({
            id: 'attempt:a/region:default',
            action: 'focus'
        });
        expect(outlineKeyboardNavigation(visible, expanded, 'attempt:a/region:default', 'ArrowRight')).toEqual({
            id: 'attempt:a/region:default',
            action: 'expand'
        });
        expect(outlineKeyboardNavigation(visible, expanded, 'attempt:a/region:default', 'End')?.id).toBe(visible[visible.length - 1].id);
        expect(outlineKeyboardNavigation(outlineVisibleItems(items, new Set(), ''), new Set(), 'attempt:a', 'ArrowRight')?.action).toBe(
            'expand'
        );
    });

    it('resolves row selections and relationship helpers', () => {
        const items = tree();
        const field = items.find((item) => item.kind === 'field');
        expect(field === undefined ? undefined : outlineSelectionForItem(field)).toEqual({
            kind: 'field',
            runId: 'a',
            region: 'default',
            write: '0.2',
            field: field?.field
        });
        expect(outlineAncestors(items, 'attempt:a/region:default/write:0.2')).toEqual(['attempt:a/region:default', 'attempt:a']);
        expect(outlineDescendants(items, 'attempt:a')).toContain('attempt:a/region:default');
        const comparisonItem = items.find((item) => item.kind === 'comparison');
        expect(comparisonItem === undefined ? undefined : outlineSelectionForItem(comparisonItem)).toEqual({ kind: 'comparison' });
    });
});
