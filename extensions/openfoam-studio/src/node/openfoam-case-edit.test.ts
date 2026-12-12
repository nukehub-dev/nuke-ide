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

import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { validateOpenFOAMCaseCopyRecord, type OpenFOAMCaseCopyRecord } from '../common/openfoam-case-copy';
import { createOpenFOAMCaseCopy, previewOpenFOAMCaseCopy } from './openfoam-case-copy';
import {
    acquireCaseEditLock,
    applyOpenFOAMCaseEdit,
    previewOpenFOAMCaseEdit,
    processStartMarker,
    releaseCaseEditLock,
    restoreOpenFOAMCaseEdit
} from './openfoam-case-edit';

const temporaryDirectories: string[] = [];
const editTemporaryRoots: string[] = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
    for (const directory of editTemporaryRoots.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

function projectDirectory(): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-case-edit-lock-'));
    temporaryDirectories.push(directory);
    return directory;
}

function lockFile(directory: string): string {
    return path.join(directory, '.editable-copy', 'apply.lock');
}

function seedLock(directory: string, payload: string, ageMs = 0): void {
    fs.mkdirSync(path.dirname(lockFile(directory)), { recursive: true });
    fs.writeFileSync(lockFile(directory), payload, { mode: 0o600 });
    if (ageMs > 0) {
        const when = new Date(Date.now() - ageMs);
        fs.utimesSync(lockFile(directory), when, when);
    }
}

describe('case-edit lock payload and release', () => {
    it('records pid, token, and start marker, and a token-matched release deletes it', () => {
        const directory = projectDirectory();
        const lock = acquireCaseEditLock(directory, () => '4242');
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8'))).toEqual({
            pid: process.pid,
            token: lock.token,
            ownerStartedAt: '4242'
        });
        lock.release();
        expect(fs.existsSync(lockFile(directory))).toBe(false);
    });

    it('refuses to release a lock whose token no longer matches', () => {
        const directory = projectDirectory();
        const lock = acquireCaseEditLock(directory, () => '4242');
        fs.writeFileSync(lockFile(directory), JSON.stringify({ pid: process.pid, token: 'other-token', ownerStartedAt: '4242' }));
        lock.release();
        expect(fs.existsSync(lockFile(directory))).toBe(true);
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8')).token).toBe('other-token');
        expect(releaseCaseEditLock(lockFile(directory), lock.token)).toBe(false);
        expect(releaseCaseEditLock(lockFile(directory), 'other-token')).toBe(true);
        expect(fs.existsSync(lockFile(directory))).toBe(false);
    });

    it('omits the marker when the reader has none', () => {
        const directory = projectDirectory();
        const lock = acquireCaseEditLock(directory, () => undefined);
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8'))).toEqual({ pid: process.pid, token: lock.token });
        lock.release();
    });
});

describe('case-edit lock stealing', () => {
    it('steals a lock whose owner pid was reused', () => {
        const directory = projectDirectory();
        seedLock(directory, JSON.stringify({ pid: process.pid, token: 'old-token', ownerStartedAt: '111' }));
        const lock = acquireCaseEditLock(directory, () => '222');
        expect(lock.token).not.toBe('old-token');
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8')).token).toBe(lock.token);
        lock.release();
    });

    it('steals a legacy bare-pid lock whose owner is dead', () => {
        const directory = projectDirectory();
        seedLock(directory, '-1\n');
        const lock = acquireCaseEditLock(directory, () => undefined);
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8')).pid).toBe(process.pid);
        lock.release();
    });

    it('does not steal a fresh lock from a live verified owner', () => {
        const directory = projectDirectory();
        seedLock(directory, JSON.stringify({ pid: process.pid, token: 'live-token', ownerStartedAt: '999' }));
        expect(() => acquireCaseEditLock(directory, () => '999')).toThrow('Another edit is in progress');
        expect(JSON.parse(fs.readFileSync(lockFile(directory), 'utf8')).token).toBe('live-token');
    });

    it('does not steal an old lock from a live verified owner', () => {
        const directory = projectDirectory();
        seedLock(directory, JSON.stringify({ pid: process.pid, token: 'live-token', ownerStartedAt: '999' }), 11 * 60 * 1000);
        expect(() => acquireCaseEditLock(directory, () => '999')).toThrow('Another edit is in progress');
    });

    it('keeps the ten-minute steal only when no marker is verifiable', () => {
        const fresh = projectDirectory();
        seedLock(fresh, JSON.stringify({ pid: process.pid, token: 'live-token', ownerStartedAt: '999' }));
        expect(() => acquireCaseEditLock(fresh, () => undefined)).toThrow('Another edit is in progress');

        const stale = projectDirectory();
        seedLock(stale, JSON.stringify({ pid: process.pid, token: 'live-token', ownerStartedAt: '999' }), 11 * 60 * 1000);
        const lock = acquireCaseEditLock(stale, () => undefined);
        expect(JSON.parse(fs.readFileSync(lockFile(stale), 'utf8')).token).toBe(lock.token);
        lock.release();
    });

    it('reads a stable Linux start marker for this process', () => {
        if (process.platform === 'linux') {
            expect(processStartMarker(process.pid)).toMatch(/^\d+$/);
        } else {
            expect(processStartMarker(process.pid)).toBeUndefined();
        }
        expect(processStartMarker(-1)).toBeUndefined();
    });
});

const EDITABLE_CONTROL_DICT = [
    'FoamFile',
    '{',
    '    version     2.0;',
    '    format      ascii;',
    '    class       dictionary;',
    '    object      controlDict;',
    '}',
    'application     icoFoam;',
    'startFrom       startTime;',
    'startTime       0;',
    'stopAt          endTime;',
    'endTime         1;',
    'deltaT          0.005;',
    'writeControl    timeStep;',
    'writeInterval   20;',
    'adjustTimeStep  no;',
    ''
].join('\n');

interface EditFixture {
    base: string;
    sourceRoot: string;
    projectFile: string;
    destination: string;
}

function writeEditFile(root: string, relative: string, content: string): void {
    const target = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
}

function setupEditCase(controlDict = EDITABLE_CONTROL_DICT): EditFixture {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-case-edit-'));
    editTemporaryRoots.push(base);
    const sourceRoot = path.join(base, 'source');
    writeEditFile(sourceRoot, 'system/controlDict', controlDict);
    writeEditFile(sourceRoot, 'system/fvSchemes', 'ddtSchemes\n{\n    default Euler;\n}\n');
    writeEditFile(sourceRoot, '0/U', 'dimensions [0 1 -1 0 0 0 0];\ninternalField uniform (0 0 0);\n');
    const projectFile = path.join(base, 'source.nuke-openfoam');
    fs.writeFileSync(
        projectFile,
        JSON.stringify({
            version: '0.1.0',
            state: {
                kind: 'external',
                metadata: {
                    name: 'Imported channel',
                    description: 'Multi-entry edit fixture',
                    created: '2026-01-01T00:00:00.000Z',
                    modified: '2026-01-01T00:00:00.000Z'
                },
                source: 'source',
                artifacts: {}
            }
        })
    );
    return { base, sourceRoot, projectFile, destination: path.join(base, 'editable') };
}

function copiedEditCase(fixture: EditFixture): { copyId: string; controlDict: string; projectFile: string } {
    const preview = previewOpenFOAMCaseCopy({ projectFile: fixture.projectFile, destination: fixture.destination });
    expect(preview.success).toBe(true);
    const created = createOpenFOAMCaseCopy({
        projectFile: fixture.projectFile,
        destination: fixture.destination,
        expectedSourceDigest: preview.sourceDigest,
        expectedManifestDigest: preview.manifestDigest
    });
    expect(created.success).toBe(true);
    expect(created.copyId).toBeDefined();
    return {
        copyId: created.copyId!,
        controlDict: path.join(fixture.destination, 'case', 'system', 'controlDict'),
        projectFile: created.projectFile!
    };
}

function readEditRecord(projectFile: string): OpenFOAMCaseCopyRecord {
    const state = JSON.parse(fs.readFileSync(projectFile, 'utf8')).state;
    const record = state.editableCopy as OpenFOAMCaseCopyRecord;
    expect(validateOpenFOAMCaseCopyRecord(record)).toEqual([]);
    return record;
}

function sha256Hex(value: string | Buffer): string {
    return createHash('sha256').update(value).digest('hex');
}

describe('multi-entry case edits', () => {
    it('inspects every direct numeric entry and mirrors endTime', () => {
        const { copyId } = copiedEditCase(setupEditCase());
        const preview = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict' });
        expect(preview.success).toBe(true);
        expect(preview.entries?.map((entry) => entry.key)).toEqual(['startTime', 'endTime', 'deltaT', 'writeInterval']);
        expect(preview.entry).toBe('endTime');
        expect(preview.beforeValue).toBe(1);
        expect(preview.startTime).toBe(0);
        expect(preview.readyToApply).toBe(false);
    });

    it('previews, applies, and restores several entries together', () => {
        const { copyId, controlDict, projectFile } = copiedEditCase(setupEditCase());
        const original = fs.readFileSync(controlDict);
        const edits = [
            { key: 'endTime', value: 2.5 },
            { key: 'deltaT', value: 0.01 },
            { key: 'writeInterval', value: 40 }
        ];
        const preview = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits });
        expect(preview.success).toBe(true);
        expect(preview.readyToApply).toBe(true);
        expect(preview.entries?.map((entry) => [entry.key, entry.before, entry.after])).toEqual([
            ['endTime', '1', '2.5'],
            ['deltaT', '0.005', '0.01'],
            ['writeInterval', '20', '40']
        ]);
        expect(preview.entries?.every((entry) => entry.diff !== undefined)).toBe(true);
        expect(preview.entry).toBe('endTime');
        expect(preview.afterValue).toBe(2.5);

        const applied = applyOpenFOAMCaseEdit({
            copyId,
            file: 'system/controlDict',
            expectedRevision: preview.copyRevision!,
            expectedContentHash: preview.contentHash!,
            entries: preview.entries!.map((entry) => ({ key: entry.key, value: entry.afterValue!, span: entry.span }))
        });
        expect(applied.success).toBe(true);
        expect(applied.entry).toBe('endTime');
        expect(applied.value).toBe(2.5);
        expect(applied.entries).toEqual([
            { key: 'endTime', value: 2.5, previousValue: 1 },
            { key: 'deltaT', value: 0.01, previousValue: 0.005 },
            { key: 'writeInterval', value: 40, previousValue: 20 }
        ]);
        const edited = fs.readFileSync(controlDict, 'utf8');
        expect(edited).toContain('endTime         2.5;');
        expect(edited).toContain('deltaT          0.01;');
        expect(edited).toContain('writeInterval   40;');
        expect(edited).toContain('application     icoFoam;');
        expect(sha256Hex(fs.readFileSync(controlDict))).toBe(applied.contentHash);
        const record = readEditRecord(projectFile);
        expect(record.lastEdit?.entry).toBe('endTime');
        expect(record.lastEdit?.entries).toEqual([
            { key: 'endTime', previousValue: '1', currentValue: '2.5' },
            { key: 'deltaT', previousValue: '0.005', currentValue: '0.01' },
            { key: 'writeInterval', previousValue: '20', currentValue: '40' }
        ]);

        const reverse = previewOpenFOAMCaseEdit({
            copyId,
            file: 'system/controlDict',
            edits: (applied.lastEdit!.entries ?? []).map((entry) => ({ key: entry.key, value: Number(entry.previousValue) }))
        });
        expect(reverse.success).toBe(true);
        const restored = restoreOpenFOAMCaseEdit({
            copyId,
            file: 'system/controlDict',
            expectedRevision: reverse.copyRevision!,
            expectedContentHash: reverse.contentHash!,
            expectedPreviousHash: applied.lastEdit!.previousHash,
            entries: (applied.lastEdit!.entries ?? []).map((entry) => ({ key: entry.key, previousValue: entry.previousValue }))
        });
        expect(restored.success).toBe(true);
        expect(restored.entries).toEqual([
            { key: 'endTime', value: 1, previousValue: 2.5 },
            { key: 'deltaT', value: 0.005, previousValue: 0.01 },
            { key: 'writeInterval', value: 20, previousValue: 40 }
        ]);
        expect(fs.readFileSync(controlDict).equals(original)).toBe(true);
        expect(readEditRecord(projectFile).lastEdit).toBeUndefined();
    });

    it('keeps the legacy single-endTime preview, apply, and restore working', () => {
        const { copyId, controlDict } = copiedEditCase(setupEditCase());
        const original = fs.readFileSync(controlDict);
        const preview = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', entry: 'endTime', replacement: 2.5 });
        expect(preview.success).toBe(true);
        expect(preview.before).toBe('1');
        expect(preview.after).toBe('2.5');
        expect(preview.afterValue).toBe(2.5);
        expect(preview.entries).toHaveLength(1);
        expect(preview.readyToApply).toBe(true);

        const applied = applyOpenFOAMCaseEdit({
            copyId,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: preview.copyRevision!,
            expectedContentHash: preview.contentHash!,
            span: preview.span!,
            replacement: 2.5
        });
        expect(applied.success).toBe(true);
        expect(applied.value).toBe(2.5);
        expect(applied.lastEdit?.entry).toBe('endTime');
        expect(applied.lastEdit?.entries).toEqual([{ key: 'endTime', previousValue: '1', currentValue: '2.5' }]);

        const reverse = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', entry: 'endTime', replacement: 1 });
        const restored = restoreOpenFOAMCaseEdit({
            copyId,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: reverse.copyRevision!,
            expectedContentHash: reverse.contentHash!,
            expectedPreviousHash: applied.lastEdit!.previousHash,
            expectedPreviousValue: applied.lastEdit!.previousValue
        });
        expect(restored.success).toBe(true);
        expect(fs.readFileSync(controlDict).equals(original)).toBe(true);
    });

    it('rejects duplicate keys in one preview or apply request', () => {
        const { copyId, controlDict } = copiedEditCase(setupEditCase());
        const before = fs.readFileSync(controlDict);
        const edits = [
            { key: 'endTime', value: 2 },
            { key: 'endTime', value: 3 }
        ];
        const preview = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits });
        expect(preview.success).toBe(false);
        expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.edit-duplicate-key');
        const applied = applyOpenFOAMCaseEdit({
            copyId,
            file: 'system/controlDict',
            expectedRevision: previewPreviewRevision(copyId),
            expectedContentHash: sha256Hex(before),
            entries: edits.map((edit) => ({ key: edit.key, value: edit.value, span: { start: 0, end: 0 } }))
        });
        expect(applied.success).toBe(false);
        expect(applied.findings.map((finding) => finding.code)).toContain('openfoam.edit-duplicate-key');
        expect(fs.readFileSync(controlDict).equals(before)).toBe(true);
    });

    it('rejects missing, nested, and non-scalar keys', () => {
        const { copyId, controlDict } = copiedEditCase(setupEditCase());
        const before = fs.readFileSync(controlDict);
        const missing = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits: [{ key: 'missingKey', value: 1 }] });
        expect(missing.success).toBe(false);
        expect(missing.findings.map((finding) => finding.code)).toContain('openfoam.edit-missing-entry');
        const nonScalar = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits: [{ key: 'application', value: 2 }] });
        expect(nonScalar.success).toBe(false);
        expect(nonScalar.findings.map((finding) => finding.code)).toContain('openfoam.edit-invalid-value');
        const nested = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits: [{ key: 'version', value: 3 }] });
        expect(nested.success).toBe(false);
        expect(nested.findings.map((finding) => finding.code)).toContain('openfoam.edit-not-top-level');
        const badName = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits: [{ key: '9bad', value: 1 }] });
        expect(badName.success).toBe(false);
        expect(badName.findings.map((finding) => finding.code)).toContain('openfoam.edit-invalid-request');
        expect(fs.readFileSync(controlDict).equals(before)).toBe(true);
    });

    it('rejects non-numeric and out-of-range values per entry', () => {
        const { copyId, controlDict } = copiedEditCase(setupEditCase());
        const before = fs.readFileSync(controlDict);
        const rejected: { key: string; value: number }[] = [
            { key: 'endTime', value: 'fast' as unknown as number },
            { key: 'endTime', value: 0 },
            { key: 'deltaT', value: 0 },
            { key: 'deltaT', value: -1 },
            { key: 'writeInterval', value: -5 },
            { key: 'startTime', value: Number.NaN }
        ];
        for (const edit of rejected) {
            const preview = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits: [edit] });
            expect(preview.success).toBe(false);
            expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.edit-invalid-number');
        }
        const zeroAllowed = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits: [{ key: 'startTime', value: 0 }] });
        expect(zeroAllowed.success).toBe(true);
        const crossing = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits: [{ key: 'startTime', value: 5 }] });
        expect(crossing.success).toBe(false);
        expect(crossing.findings.map((finding) => finding.code)).toContain('openfoam.edit-start-time');
        const crossingPair = previewOpenFOAMCaseEdit({
            copyId,
            file: 'system/controlDict',
            edits: [
                { key: 'endTime', value: 2 },
                { key: 'startTime', value: 3 }
            ]
        });
        expect(crossingPair.success).toBe(false);
        expect(crossingPair.findings.map((finding) => finding.code)).toContain('openfoam.edit-start-time');
        expect(fs.readFileSync(controlDict).equals(before)).toBe(true);
    });

    it('rejects edits to any other file', () => {
        const { copyId } = copiedEditCase(setupEditCase());
        const preview = previewOpenFOAMCaseEdit({
            copyId,
            file: 'system/fvSchemes',
            edits: [{ key: 'endTime', value: 2 }]
        });
        expect(preview.success).toBe(false);
        expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.edit-unsupported-file');
    });

    it('keeps hash-bound apply: manual edits and tampered spans fail stale', () => {
        const { copyId, controlDict } = copiedEditCase(setupEditCase());
        const edits = [
            { key: 'endTime', value: 2.5 },
            { key: 'deltaT', value: 0.01 }
        ];
        const preview = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits });
        expect(preview.success).toBe(true);
        const entries = preview.entries!.map((entry) => ({ key: entry.key, value: entry.afterValue!, span: entry.span }));
        fs.appendFileSync(controlDict, '// manual edit between preview and apply\n');
        const stale = applyOpenFOAMCaseEdit({
            copyId,
            file: 'system/controlDict',
            expectedRevision: preview.copyRevision!,
            expectedContentHash: preview.contentHash!,
            entries
        });
        expect(stale.success).toBe(false);
        expect(stale.refreshRequired).toBe(true);
        expect(fs.readFileSync(controlDict, 'utf8')).toContain('endTime         1;');

        const fixture = setupEditCase();
        const second = copiedEditCase(fixture);
        const secondPreview = previewOpenFOAMCaseEdit({ copyId: second.copyId, file: 'system/controlDict', edits });
        const tampered = secondPreview.entries!.map((entry, index) =>
            index === 0
                ? { key: entry.key, value: entry.afterValue!, span: { start: 0, end: 0 } }
                : { key: entry.key, value: entry.afterValue!, span: entry.span }
        );
        const spanStale = applyOpenFOAMCaseEdit({
            copyId: second.copyId,
            file: 'system/controlDict',
            expectedRevision: secondPreview.copyRevision!,
            expectedContentHash: secondPreview.contentHash!,
            entries: tampered
        });
        expect(spanStale.success).toBe(false);
        expect(spanStale.refreshRequired).toBe(true);
        expect(spanStale.findings.map((finding) => finding.code)).toContain('openfoam.edit-stale-preview');
    });

    it('keeps unresolved-include blocking for multi-entry edits', () => {
        const fixture = setupEditCase();
        const external = path.join(fixture.base, 'override');
        fs.writeFileSync(external, 'endTime 99;\ndeltaT 9;\n');
        writeEditFile(fixture.sourceRoot, 'system/controlDict', EDITABLE_CONTROL_DICT + `#include "${external}"\n`);
        const { copyId, controlDict } = copiedEditCase(fixture);
        const before = fs.readFileSync(controlDict);
        const preview = previewOpenFOAMCaseEdit({
            copyId,
            file: 'system/controlDict',
            edits: [
                { key: 'endTime', value: 2 },
                { key: 'deltaT', value: 0.01 }
            ]
        });
        expect(preview.success).toBe(false);
        expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.edit-include-unresolved');
        expect(fs.readFileSync(controlDict).equals(before)).toBe(true);
    });

    it('blocks a key defined by a local include', () => {
        const controlDict = EDITABLE_CONTROL_DICT.replace('deltaT          0.005;', '#include        "deltaTfile"');
        const fixture = setupEditCase(controlDict);
        writeEditFile(fixture.sourceRoot, 'system/deltaTfile', 'deltaT 0.005;\n');
        const { copyId } = copiedEditCase(fixture);
        const preview = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits: [{ key: 'deltaT', value: 0.02 }] });
        expect(preview.success).toBe(false);
        expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.edit-include-defined');
        const inspect = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict' });
        expect(inspect.success).toBe(true);
        expect(inspect.entries?.map((entry) => entry.key)).not.toContain('deltaT');
    });

    it('reports unchanged edits and refuses to apply them', () => {
        const { copyId, controlDict } = copiedEditCase(setupEditCase());
        const before = fs.readFileSync(controlDict);
        const preview = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict', edits: [{ key: 'endTime', value: 1 }] });
        expect(preview.success).toBe(true);
        expect(preview.readyToApply).toBe(false);
        expect(preview.entries?.[0].diff).toBeUndefined();
        expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.edit-unchanged');
        const applied = applyOpenFOAMCaseEdit({
            copyId,
            file: 'system/controlDict',
            expectedRevision: preview.copyRevision!,
            expectedContentHash: preview.contentHash!,
            entries: [{ key: 'endTime', value: 1, span: preview.span! }]
        });
        expect(applied.success).toBe(false);
        expect(applied.findings.map((finding) => finding.code)).toContain('openfoam.edit-unchanged');
        expect(fs.readFileSync(controlDict).equals(before)).toBe(true);
    });
});

function previewPreviewRevision(copyId: string): string {
    const preview = previewOpenFOAMCaseEdit({ copyId, file: 'system/controlDict' });
    expect(preview.success).toBe(true);
    return preview.copyRevision!;
}
