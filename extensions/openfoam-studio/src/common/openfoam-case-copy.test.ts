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
import {
    isOpenFOAMCaseCopyRecord,
    isOpenFOAMCaseRelativePath,
    isOpenFOAMEditableCopyTarget,
    isOpenFOAMNumericToken,
    OPENFOAM_CASE_COPY_CASE_ROOT,
    OPENFOAM_CASE_COPY_FEATURE,
    OPENFOAM_CASE_COPY_RECORD_VERSION,
    OPENFOAM_CASE_COPY_SUPPORTED_ENTRY,
    OPENFOAM_CASE_COPY_SUPPORTED_FILE,
    validateOpenFOAMCaseCopyRecord,
    type OpenFOAMCaseCopyRecord
} from './openfoam-case-copy';
import { customProjectFindings } from './openfoam-custom-state';

const HASH = 'a'.repeat(64);

function validRecord(): OpenFOAMCaseCopyRecord {
    return {
        version: OPENFOAM_CASE_COPY_RECORD_VERSION,
        sourceName: 'Imported channel',
        caseRoot: OPENFOAM_CASE_COPY_CASE_ROOT,
        inputs: [
            { path: 'system/controlDict', sha256: HASH, size: 120 },
            { path: '0/U', sha256: 'b'.repeat(64), size: 240 }
        ],
        sourceDigest: 'c'.repeat(64),
        manifestDigest: 'd'.repeat(64),
        revision: 'e'.repeat(64),
        createdAt: '2026-01-01T00:00:00.000Z',
        copiedBytes: 360
    };
}

describe('OpenFOAM editable-copy contract', () => {
    it('accepts a bounded ownership record and the additive external field', () => {
        const record = validRecord();
        expect(validateOpenFOAMCaseCopyRecord(record)).toEqual([]);
        expect(isOpenFOAMCaseCopyRecord(record)).toBe(true);
        const state = {
            kind: 'external' as const,
            metadata: { name: 'Imported copy', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z' },
            source: 'case',
            artifacts: {},
            editableCopy: record
        };
        expect(customProjectFindings(state)).toEqual([]);
        expect(customProjectFindings({ ...state, editableCopy: undefined })).toEqual([]);
    });

    it('rejects unsafe paths, duplicate inputs, and a missing controlDict', () => {
        const unsafe = { ...validRecord(), inputs: [{ path: '../controlDict', sha256: HASH, size: 1 }] };
        expect(validateOpenFOAMCaseCopyRecord(unsafe).map((finding) => finding.code)).toContain('openfoam.invalid-case-copy');
        const duplicate = {
            ...validRecord(),
            inputs: [
                { path: 'system/controlDict', sha256: HASH, size: 1 },
                { path: 'system/controlDict', sha256: HASH, size: 1 }
            ]
        };
        expect(validateOpenFOAMCaseCopyRecord(duplicate).length).toBeGreaterThan(0);
        const missing = { ...validRecord(), inputs: [{ path: '0/U', sha256: HASH, size: 1 }] };
        expect(
            validateOpenFOAMCaseCopyRecord(missing)
                .map((finding) => finding.message)
                .join(' ')
        ).toContain('controlDict');
    });

    it('rejects an unsupported version and invalid recovery metadata', () => {
        expect(validateOpenFOAMCaseCopyRecord({ ...validRecord(), version: 2 }).length).toBeGreaterThan(0);
        const invalidEdit = {
            ...validRecord(),
            lastEdit: {
                file: 'system/controlDict',
                entry: 'endTime',
                previousValue: '1',
                currentValue: '2',
                previousHash: HASH,
                currentHash: HASH,
                backup: '../outside.bak',
                appliedAt: '2026-01-01T00:00:00.000Z'
            }
        };
        expect(validateOpenFOAMCaseCopyRecord(invalidEdit).length).toBeGreaterThan(0);
    });

    it('keeps path, numeric, and target helpers conservative', () => {
        expect(isOpenFOAMCaseRelativePath('system/controlDict')).toBe(true);
        expect(isOpenFOAMCaseRelativePath('/system/controlDict')).toBe(false);
        expect(isOpenFOAMCaseRelativePath('system/../controlDict')).toBe(false);
        expect(isOpenFOAMCaseRelativePath('system\\controlDict')).toBe(false);
        expect(isOpenFOAMNumericToken('1.5e-3')).toBe(true);
        expect(isOpenFOAMNumericToken('$endTime')).toBe(false);
        expect(OPENFOAM_CASE_COPY_FEATURE.editableCopy).toBe(true);
        expect(isOpenFOAMEditableCopyTarget(OPENFOAM_CASE_COPY_SUPPORTED_FILE, OPENFOAM_CASE_COPY_SUPPORTED_ENTRY)).toBe(true);
        expect(isOpenFOAMEditableCopyTarget('system/fvSolution', 'endTime')).toBe(false);
    });
});
