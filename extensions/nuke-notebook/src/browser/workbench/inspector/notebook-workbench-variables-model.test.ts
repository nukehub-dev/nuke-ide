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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import {
    VARIABLE_INSPECTION_DISCLOSURE,
    VARIABLE_INSPECTION_NOTE,
    arrayValueRange,
    filterVariableRows,
    formatVariablePreview,
    formatVariableSnapshotAnnouncement,
    formatVariableSnapshotMeta,
    formatVariableType,
    numericSeriesFromTable,
    resolveVariableInspectionAvailability,
    variableCountLabel
} from './notebook-workbench-variables-model';
import type { VariableSnapshotView } from '../../notebook-session-service';

const baseAvailability = {
    sessionServiceAvailable: true,
    trusted: true,
    sessionPresent: true,
    idle: true,
    inspecting: false,
    snapshotExists: false
};

const snapshot: VariableSnapshotView = {
    variables: [
        { name: 'alpha', type: 'int' },
        { name: 'beta', type: 'list' }
    ],
    totalCount: 4,
    truncated: true,
    snapshotSequence: 3,
    sessionId: 'sess-1',
    generation: 2,
    targetDisplayName: 'nuke',
    inspectedAt: Date.UTC(2026, 11, 23, 10, 30),
    stale: false
};

describe('variable inspection availability and presentation', () => {
    it('requires explicit user action on a trusted, live, idle session and gives honest reasons otherwise', () => {
        expect(resolveVariableInspectionAvailability(baseAvailability)).toEqual({ enabled: true, label: 'Inspect variables' });
        expect(resolveVariableInspectionAvailability({ ...baseAvailability, snapshotExists: true })).toEqual({
            enabled: true,
            label: 'Refresh'
        });
        expect(resolveVariableInspectionAvailability({ ...baseAvailability, sessionServiceAvailable: false })).toMatchObject({
            enabled: false,
            reason: expect.stringContaining('unavailable')
        });
        expect(resolveVariableInspectionAvailability({ ...baseAvailability, trusted: false })).toMatchObject({
            enabled: false,
            reason: expect.stringContaining('Workspace trust')
        });
        expect(resolveVariableInspectionAvailability({ ...baseAvailability, sessionPresent: false })).toMatchObject({
            enabled: false,
            reason: expect.stringContaining('No live kernel session')
        });
        expect(resolveVariableInspectionAvailability({ ...baseAvailability, idle: false, snapshotExists: true })).toMatchObject({
            enabled: false,
            label: 'Refresh',
            reason: expect.stringContaining('kernel is busy')
        });
        expect(resolveVariableInspectionAvailability({ ...baseAvailability, inspecting: true })).toEqual({
            enabled: false,
            label: 'Inspecting…',
            reason: expect.stringContaining('bounded variable summary')
        });
    });

    it('formats snapshot meta without values and labels bounded rows honestly', () => {
        expect(formatVariableSnapshotMeta(snapshot, 'study.ipynb')).toBe('study.ipynb · Snapshot #3 · nuke · 2026-12-23 10:30 UTC');
        expect(formatVariableSnapshotMeta({ ...snapshot, targetDisplayName: undefined }, undefined)).toBe(
            'Snapshot #3 · 2026-12-23 10:30 UTC'
        );
        expect(variableCountLabel(snapshot)).toContain('Showing 2 of 4 variable names');
        expect(variableCountLabel({ ...snapshot, truncated: false })).toBe('4 variables in this snapshot.');
        expect(variableCountLabel({ ...snapshot, totalCount: 1, truncated: false })).toBe('1 variable in this snapshot.');
        expect(variableCountLabel({ ...snapshot, totalCount: 0, truncated: false })).toBe(
            'No user variables are defined in this snapshot.'
        );
        expect(JSON.stringify(snapshot)).not.toContain('value');
        expect(formatVariableSnapshotAnnouncement(snapshot)).toBe('Variable snapshot #3 ready: showing 2 of 4 variable names.');
        expect(formatVariableSnapshotAnnouncement({ ...snapshot, truncated: false })).toBe('Variable snapshot #3 ready: 4 variables.');
        expect(formatVariableSnapshotAnnouncement({ ...snapshot, truncated: false, totalCount: 1 })).toBe(
            'Variable snapshot #3 ready: 1 variable.'
        );
        expect(formatVariableSnapshotAnnouncement({ ...snapshot, truncated: false, totalCount: 0 })).toBe(
            'Variable snapshot #3 ready: no user variables.'
        );
    });

    it('searches variable rows, formats previews and derives bounded plot ranges', () => {
        const variables = [
            { name: 'thickness', type: 'float' as const, typeName: 'float', preview: '20.0' },
            { name: 'flux', type: 'object' as const, typeName: 'ndarray', preview: '(100, 3) float64' },
            { name: 'results', type: 'object' as const, typeName: 'DataFrame', preview: '250 × 12' }
        ];
        expect(filterVariableRows(variables, 'FLUX').map((entry) => entry.name)).toEqual(['flux']);
        expect(filterVariableRows(variables, 'dataframe').map((entry) => entry.name)).toEqual(['results']);
        expect(filterVariableRows(variables, '20.0').map((entry) => entry.name)).toEqual(['thickness']);
        expect(filterVariableRows(variables, '  ')).toHaveLength(3);
        expect(formatVariableType(variables[1])).toBe('ndarray (object)');
        expect(formatVariableType({ type: 'int' })).toBe('int');
        expect(formatVariablePreview({ preview: undefined })).toBe('—');
        expect(arrayValueRange([null, 1, 5, Number.NaN, -2])).toEqual({ min: -2, max: 5 });
        expect(arrayValueRange([null])).toBeUndefined();
        expect(
            numericSeriesFromTable({
                name: 'results',
                kind: 'table',
                columns: ['label', 'value'],
                rows: [
                    ['a', 1],
                    ['b', 3]
                ],
                totalRows: 2,
                totalColumns: 2
            })
        ).toEqual({ label: 'value', values: [1, 3] });
    });

    it('discloses the fixed silent kernel request and possible execute hooks without claiming read-only behavior', () => {
        expect(VARIABLE_INSPECTION_DISCLOSURE).toContain('one fixed silent kernel request');
        expect(VARIABLE_INSPECTION_DISCLOSURE).toContain('does not run notebook cells, add history or emit notebook outputs');
        expect(VARIABLE_INSPECTION_DISCLOSURE).toContain('post_execute may run');
        expect(VARIABLE_INSPECTION_NOTE).toContain(VARIABLE_INSPECTION_DISCLOSURE);
        expect(VARIABLE_INSPECTION_NOTE).toContain('safe bounded previews');
        expect(VARIABLE_INSPECTION_NOTE).toContain('on-demand array or DataFrame detail preview');
        expect(VARIABLE_INSPECTION_NOTE).not.toMatch(/read-only|read only/i);
        expect(VARIABLE_INSPECTION_NOTE).not.toMatch(/side-effect[- ]free|unmodified/i);
    });
});
