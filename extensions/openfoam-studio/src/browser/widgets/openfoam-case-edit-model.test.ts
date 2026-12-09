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
import type { OpenFOAMCaseCopyPreviewResult, OpenFOAMCaseCopyRecord, OpenFOAMCaseEditPreviewResult } from '../../common/openfoam-case-copy';
import {
    caseCopyCanCreate,
    caseCopyDestinationProblem,
    caseCopyFolderName,
    caseCopySkipLabel,
    caseEditCanApply,
    caseEditFindingText,
    caseEditNeedsRefresh,
    defaultCaseCopyDestination,
    formatCaseCopyFootprint,
    hasRecoverablePrevious,
    joinFolder,
    parseEndTimeInput,
    shortCaseCopyRevision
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
});
