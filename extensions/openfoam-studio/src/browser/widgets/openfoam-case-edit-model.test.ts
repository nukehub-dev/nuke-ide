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
import type {
    OpenFOAMCaseCopyPreviewResult,
    OpenFOAMCaseCopyRecord,
    OpenFOAMCaseEditEntryPreview,
    OpenFOAMCaseEditPreviewResult
} from '../../common/openfoam-case-copy';
import {
    buildCaseEditApplyEntries,
    buildCaseEditRestoreEntries,
    caseCopyCanCreate,
    caseCopyDestinationProblem,
    caseCopyFolderName,
    caseCopySkipLabel,
    caseEditCanApply,
    caseEditFindingText,
    caseEditLastEditEntries,
    caseEditNeedsRefresh,
    caseEditValueProblem,
    changedCaseEditProposedByKey,
    collectCaseEditChanges,
    defaultCaseCopyDestination,
    deriveCaseEditEntryRows,
    formatCaseCopyFootprint,
    hasRecoverablePrevious,
    joinFolder,
    mergeCaseEditEntryRows,
    parseCaseEditValueInput,
    parseEndTimeInput,
    shortCaseCopyRevision,
    type OpenFOAMCaseEditEntryRow
} from './openfoam-case-edit-model';

const HASH = 'a'.repeat(64);

function preview(overrides: Partial<OpenFOAMCaseCopyPreviewResult> = {}): OpenFOAMCaseCopyPreviewResult {
    return {
        success: true,
        findings: [],
        destination: '/cases/channel-copy',
        projectFile: '/cases/channel-copy/channel-copy.nuke-openfoam',
        caseRoot: 'case',
        sourceName: 'channel',
        inputs: [{ path: 'system/controlDict', sha256: HASH, size: 100 }],
        skipped: [],
        copiedBytes: 100,
        sourceDigest: HASH,
        manifestDigest: HASH,
        ...overrides
    };
}

function editPreview(overrides: Partial<OpenFOAMCaseEditPreviewResult> = {}): OpenFOAMCaseEditPreviewResult {
    return {
        success: true,
        findings: [],
        copyId: '/cases/channel-copy/channel-copy.nuke-openfoam',
        file: 'system/controlDict',
        entry: 'endTime',
        copyRevision: HASH,
        contentHash: HASH,
        span: { start: 10, end: 11 },
        replacement: '2.5',
        before: '1',
        after: '2.5',
        beforeValue: 1,
        afterValue: 2.5,
        readyToApply: true,
        diff: { line: 4, beforeLine: 'endTime 1;', afterLine: 'endTime 2.5;', before: '1', after: '2.5' },
        ...overrides
    };
}

function entryPreview(overrides: Partial<OpenFOAMCaseEditEntryPreview> = {}): OpenFOAMCaseEditEntryPreview {
    return {
        key: 'endTime',
        span: { start: 10, end: 11 },
        before: '1',
        beforeValue: 1,
        after: '2.5',
        afterValue: 2.5,
        diff: { line: 4, beforeLine: 'endTime 1;', afterLine: 'endTime 2.5;', before: '1', after: '2.5' },
        ...overrides
    };
}

function row(key: string, currentValue: number, currentToken: string, proposedValue: string): OpenFOAMCaseEditEntryRow {
    return { key, currentValue, currentToken, proposedValue };
}

describe('editable-copy panel model', () => {
    it('derives a sibling destination from a saved project', () => {
        expect(defaultCaseCopyDestination('/cases/channel.nuke-openfoam')).toBe('/cases/channel-copy');
        expect(defaultCaseCopyDestination('/cases/channel.NUKE-OPENFOAM')).toBe('/cases/channel-copy');
        expect(defaultCaseCopyDestination('/cases/notes.txt')).toBeUndefined();
        expect(defaultCaseCopyDestination(undefined)).toBeUndefined();
        expect(joinFolder('/cases/', '/copy/')).toBe('/cases/copy');
        expect(caseCopyFolderName('Imported channel')).toBe('imported-channel-copy');
        expect(caseCopyFolderName('  ')).toBe('openfoam-case-copy');
    });

    it('validates destination text and replacement numbers', () => {
        expect(caseCopyDestinationProblem('')).toBeDefined();
        expect(caseCopyDestinationProblem('/cases/copy.nuke-openfoam')).toContain('folder');
        expect(caseCopyDestinationProblem('/cases/copy')).toBeUndefined();
        expect(parseEndTimeInput('2.5')).toBe(2.5);
        expect(parseEndTimeInput('1e-3')).toBe(0.001);
        expect(parseEndTimeInput('0')).toBeUndefined();
        expect(parseEndTimeInput('-1')).toBeUndefined();
        expect(parseEndTimeInput('NaN')).toBeUndefined();
        expect(parseEndTimeInput('$endTime')).toBeUndefined();
        expect(parseEndTimeInput('')).toBeUndefined();
    });

    it('gates copy creation and edit application on complete identities', () => {
        expect(caseCopyCanCreate(preview())).toBe(true);
        expect(caseCopyCanCreate(preview({ success: false }))).toBe(false);
        expect(caseCopyCanCreate(preview({ findings: [{ severity: 'error', code: 'openfoam.copy-failed', message: 'failed' }] }))).toBe(
            false
        );
        expect(caseEditCanApply(editPreview())).toBe(true);
        expect(caseEditCanApply(editPreview({ readyToApply: false }))).toBe(false);
        expect(caseEditCanApply(editPreview({ span: undefined }))).toBe(false);
        expect(caseEditCanApply(editPreview({ afterValue: undefined }))).toBe(false);
    });

    it('formats footprints, revisions, findings, and refresh state', () => {
        expect(formatCaseCopyFootprint(512)).toBe('512 B');
        expect(formatCaseCopyFootprint(2048)).toBe('2.0 KiB');
        expect(formatCaseCopyFootprint(2 * 1024 * 1024)).toBe('2.0 MiB');
        expect(formatCaseCopyFootprint(undefined)).toBe('unknown size');
        expect(shortCaseCopyRevision(HASH)).toBe('aaaaaaaaaaaa…');
        expect(shortCaseCopyRevision(undefined)).toBe('—');
        expect(caseEditFindingText([{ severity: 'error', code: 'openfoam.edit', message: ' Blocked. ' }])).toBe('Blocked.');
        expect(caseEditFindingText([])).toBeUndefined();
        expect(caseEditNeedsRefresh({ success: false, findings: [], refreshRequired: true })).toBe(true);
        expect(caseEditNeedsRefresh({ success: true, findings: [] })).toBe(false);
        expect(caseCopySkipLabel('time-directory')).toBe('time directory');
        expect(caseCopySkipLabel('processor-tree')).toBe('processor tree');
    });

    it('reports recoverable previous edits only when recorded', () => {
        const record: OpenFOAMCaseCopyRecord = {
            version: 1,
            sourceName: 'channel',
            caseRoot: 'case',
            inputs: [{ path: 'system/controlDict', sha256: HASH, size: 100 }],
            sourceDigest: HASH,
            manifestDigest: HASH,
            revision: HASH,
            createdAt: '2026-01-01T00:00:00.000Z',
            copiedBytes: 100
        };
        expect(hasRecoverablePrevious(record)).toBe(false);
        expect(
            hasRecoverablePrevious({
                ...record,
                lastEdit: {
                    file: 'system/controlDict',
                    entry: 'endTime',
                    previousValue: '1',
                    currentValue: '2',
                    previousHash: HASH,
                    currentHash: HASH,
                    backup: '.editable-copy/backups/previous.bak',
                    appliedAt: '2026-01-01T00:00:00.000Z'
                }
            })
        ).toBe(true);
        expect(hasRecoverablePrevious(undefined)).toBe(false);
    });

    it('parses replacement text with the shared per-entry rules', () => {
        expect(parseCaseEditValueInput('endTime', '2.5')).toBe(2.5);
        expect(parseCaseEditValueInput('endTime', '0')).toBeUndefined();
        expect(parseCaseEditValueInput('deltaT', '0')).toBeUndefined();
        expect(parseCaseEditValueInput('deltaT', '0.01')).toBe(0.01);
        expect(parseCaseEditValueInput('writeInterval', '0')).toBe(0);
        expect(parseCaseEditValueInput('startTime', '0')).toBe(0);
        expect(parseCaseEditValueInput('customKey', '-1')).toBeUndefined();
        expect(parseCaseEditValueInput('customKey', '3')).toBe(3);
        expect(parseCaseEditValueInput('endTime', 'fast')).toBeUndefined();
        expect(parseEndTimeInput('2.5')).toBe(2.5);
        expect(parseEndTimeInput('0')).toBeUndefined();
    });

    it('words value problems as the node helper words them', () => {
        expect(caseEditValueProblem('endTime', 'fast')).toBe('Enter a positive finite end time.');
        expect(caseEditValueProblem('endTime', '0')).toBe('Enter a positive finite end time.');
        expect(caseEditValueProblem('deltaT', '-1')).toBe('deltaT must be a positive finite number.');
        expect(caseEditValueProblem('writeInterval', '-1')).toBe('writeInterval must be a finite number greater than or equal to 0.');
        expect(caseEditValueProblem('deltaT', '0.5')).toBeUndefined();
        expect(caseEditValueProblem('writeInterval', '20')).toBeUndefined();
    });

    it('derives entry rows from entry previews and the legacy shape', () => {
        const preview = editPreview({
            entries: [
                entryPreview({ key: 'endTime', after: undefined, afterValue: undefined, diff: undefined }),
                entryPreview({
                    key: 'deltaT',
                    span: { start: 20, end: 25 },
                    before: '0.005',
                    beforeValue: 0.005,
                    after: '0.01',
                    afterValue: 0.01,
                    diff: { line: 6, beforeLine: 'deltaT 0.005;', afterLine: 'deltaT 0.01;', before: '0.005', after: '0.01' }
                })
            ]
        });
        expect(deriveCaseEditEntryRows(preview)).toEqual([
            { key: 'endTime', currentValue: 1, currentToken: '1', proposedValue: '1' },
            { key: 'deltaT', currentValue: 0.005, currentToken: '0.005', proposedValue: '0.01' }
        ]);
        expect(deriveCaseEditEntryRows(editPreview())).toEqual([
            { key: 'endTime', currentValue: 1, currentToken: '1', proposedValue: '2.5' }
        ]);
        expect(deriveCaseEditEntryRows(undefined)).toEqual([]);
        expect(deriveCaseEditEntryRows(editPreview({ entries: [], entry: undefined, beforeValue: undefined }))).toEqual([]);
    });

    it('collects changed rows and reports the first problem', () => {
        const rows = [row('endTime', 1, '1', '2.5'), row('deltaT', 0.005, '0.005', '0.005'), row('writeInterval', 20, '20', '40')];
        expect(collectCaseEditChanges(rows)).toEqual({
            edits: [
                { key: 'endTime', value: 2.5 },
                { key: 'writeInterval', value: 40 }
            ]
        });
        expect(collectCaseEditChanges([row('endTime', 1, '1', '1')])).toEqual({ edits: [] });
        expect(collectCaseEditChanges([row('deltaT', 0.005, '0.005', '-1')])).toEqual({
            edits: [],
            problem: 'deltaT must be a positive finite number.'
        });
        expect(collectCaseEditChanges([row('startTime', 0, '0', '5'), row('endTime', 1, '1', '1')])).toEqual({
            edits: [],
            problem: 'endTime must be later than startTime 5.'
        });
        expect(collectCaseEditChanges([row('startTime', 0, '0', '0'), row('endTime', 1, '1', '2')])).toEqual({
            edits: [{ key: 'endTime', value: 2 }]
        });
    });

    it('gates and builds apply entries from entry previews or the legacy shape', () => {
        const entriesPreview = editPreview({
            entries: [
                entryPreview(),
                entryPreview({
                    key: 'deltaT',
                    span: { start: 20, end: 25 },
                    before: '0.005',
                    beforeValue: 0.005,
                    after: '0.01',
                    afterValue: 0.01
                })
            ]
        });
        expect(caseEditCanApply(entriesPreview)).toBe(true);
        expect(buildCaseEditApplyEntries(entriesPreview)).toEqual([
            { key: 'endTime', value: 2.5, span: { start: 10, end: 11 } },
            { key: 'deltaT', value: 0.01, span: { start: 20, end: 25 } }
        ]);
        const missingDiff = editPreview({ entries: [entryPreview({ diff: undefined })] });
        expect(caseEditCanApply(missingDiff)).toBe(false);
        expect(buildCaseEditApplyEntries(missingDiff)).toBeUndefined();
        expect(caseEditCanApply(editPreview({ entries: [] }))).toBe(false);
        expect(buildCaseEditApplyEntries(editPreview())).toEqual([{ key: 'endTime', value: 2.5, span: { start: 10, end: 11 } }]);
        expect(buildCaseEditApplyEntries(editPreview({ span: undefined }))).toBeUndefined();
    });

    it('reads recorded entries for restore from new and legacy records', () => {
        const record: OpenFOAMCaseCopyRecord = {
            version: 1,
            sourceName: 'channel',
            caseRoot: 'case',
            inputs: [{ path: 'system/controlDict', sha256: HASH, size: 100 }],
            sourceDigest: HASH,
            manifestDigest: HASH,
            revision: HASH,
            createdAt: '2026-01-01T00:00:00.000Z',
            copiedBytes: 100,
            lastEdit: {
                file: 'system/controlDict',
                entry: 'endTime',
                previousValue: '1',
                currentValue: '2.5',
                entries: [
                    { key: 'endTime', previousValue: '1', currentValue: '2.5' },
                    { key: 'deltaT', previousValue: '0.005', currentValue: '0.01' }
                ],
                previousHash: HASH,
                currentHash: HASH,
                backup: '.editable-copy/backups/previous.bak',
                appliedAt: '2026-01-01T00:00:00.000Z'
            }
        };
        expect(caseEditLastEditEntries(record)).toEqual([
            { key: 'endTime', previousValue: '1', currentValue: '2.5' },
            { key: 'deltaT', previousValue: '0.005', currentValue: '0.01' }
        ]);
        expect(buildCaseEditRestoreEntries(record)).toEqual([
            { key: 'endTime', previousValue: '1' },
            { key: 'deltaT', previousValue: '0.005' }
        ]);
        const legacy: OpenFOAMCaseCopyRecord = {
            ...record,
            lastEdit: {
                file: 'system/controlDict',
                entry: 'endTime',
                previousValue: '1',
                currentValue: '2',
                previousHash: HASH,
                currentHash: HASH,
                backup: '.editable-copy/backups/previous.bak',
                appliedAt: '2026-01-01T00:00:00.000Z'
            }
        };
        expect(buildCaseEditRestoreEntries(legacy)).toEqual([{ key: 'endTime', previousValue: '1' }]);
        expect(buildCaseEditRestoreEntries(undefined)).toEqual([]);
    });

    it('preserves changed proposed texts across reloads', () => {
        const rows = [row('endTime', 1, '1', '3'), row('deltaT', 0.005, '0.005', '0.005')];
        expect(changedCaseEditProposedByKey(rows)).toEqual({ endTime: '3' });
        const fresh = [row('endTime', 2, '2', '2'), row('deltaT', 0.005, '0.005', '0.005')];
        expect(mergeCaseEditEntryRows(fresh, { endTime: '3' })).toEqual([
            { key: 'endTime', currentValue: 2, currentToken: '2', proposedValue: '3' },
            { key: 'deltaT', currentValue: 0.005, currentToken: '0.005', proposedValue: '0.005' }
        ]);
    });
});
