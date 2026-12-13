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

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateOpenFOAMCaseCopyRecord, type OpenFOAMCaseCopyRecord } from '../common/openfoam-case-copy';
import { createOpenFOAMCaseCopy, previewOpenFOAMCaseCopy } from './openfoam-case-copy';
import { applyOpenFOAMCaseEdit, previewOpenFOAMCaseEdit, restoreOpenFOAMCaseEdit } from './openfoam-case-edit';

const CONTROL_DICT = [
    '/*--------------------------------*- C++ -*----------------------------------*\\',
    '| =========                 |                                                 |',
    '\\*---------------------------------------------------------------------------*/',
    'FoamFile',
    '{',
    '    version     2.0;',
    '    format      ascii;',
    '    class       dictionary;',
    '    object      controlDict;',
    '}',
    '',
    'application     icoFoam;',
    '',
    'startFrom       startTime;',
    'startTime       0;',
    '// café — pilot comment',
    'stopAt          endTime;',
    'endTime         1; // one second',
    'deltaT          0.005;',
    'writeControl    timeStep;',
    'writeInterval   20;',
    '',
    '#include        "functions"',
    '',
    '// $FOAM_CASE is preserved as text',
    '// ************************************************************************* //',
    ''
].join('\n');

const CONTROL_DICT_ENTRY_LINE = 'endTime         1; // one second';

interface Fixture {
    base: string;
    sourceRoot: string;
    projectFile: string;
    destination: string;
}

const temporaryRoots: string[] = [];

afterEach(() => {
    while (temporaryRoots.length > 0) {
        fs.rmSync(temporaryRoots.pop()!, { recursive: true, force: true });
    }
});

function temporaryDirectory(): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-copy-'));
    temporaryRoots.push(directory);
    return directory;
}

function write(root: string, relative: string, content: string | Buffer): void {
    const target = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
}

function sha256(value: string | Buffer): string {
    return createHash('sha256').update(value).digest('hex');
}

function hashFile(file: string): string {
    return sha256(fs.readFileSync(file));
}

function treeDigest(root: string): string {
    const rows: string[] = [];
    const walk = (directory: string, relative: string): void => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const absolute = path.join(directory, entry.name);
            const child = relative.length === 0 ? entry.name : `${relative}/${entry.name}`;
            const stat = fs.lstatSync(absolute);
            if (stat.isSymbolicLink()) {
                rows.push(`L ${child} ${fs.readlinkSync(absolute)}`);
            } else if (stat.isDirectory()) {
                walk(absolute, child);
            } else if (stat.isFile()) {
                rows.push(`F ${child} ${hashFile(absolute)}`);
            }
        }
    };
    walk(root, '');
    return sha256(rows.join('\n'));
}

function createCase(root: string, controlDict = CONTROL_DICT): void {
    write(root, 'system/controlDict', controlDict);
    write(root, 'system/functions', 'functions\n{\n    #includeFunc residuals\n}\n');
    write(root, 'system/fvSchemes', 'ddtSchemes\n{\n    default Euler;\n}\n');
    write(root, 'system/fvSolution', 'solvers\n{\n    p\n    {\n        solver PCG;\n    }\n}\n');
    write(root, 'constant/transportProperties', 'nu              0.01;\n');
    write(root, 'constant/polyMesh/blockMeshDict', 'vertices ();\nblocks ();\n');
    write(root, '0/U', 'dimensions [0 1 -1 0 0 0 0];\ninternalField uniform (0 0 0);\n');
    write(root, '0/p', 'dimensions [0 2 -2 0 0 0 0];\ninternalField uniform 0;\n');
    write(root, 'postProcessing/forces/0/forces.dat', '# output\n');
    write(root, '1/U', 'manual time directory\n');
    write(root, 'processor0/0/U', 'processor data\n');
    write(root, 'log.icoFoam', 'solver log\n');
    write(root, 'notes.txt', 'unrelated notes\n');
    write(root, '0.orig/U', 'source template\n');
}

function setup(controlDict = CONTROL_DICT, sourceReference = 'source'): Fixture {
    const base = temporaryDirectory();
    const sourceRoot = path.join(base, 'source');
    createCase(sourceRoot, controlDict);
    const projectFile = path.join(base, 'source.nuke-openfoam');
    fs.writeFileSync(
        projectFile,
        JSON.stringify({
            version: '0.1.0',
            state: {
                kind: 'external',
                metadata: {
                    name: 'Imported channel',
                    description: 'Serial pilot fixture',
                    created: '2026-01-01T00:00:00.000Z',
                    modified: '2026-01-01T00:00:00.000Z'
                },
                source: sourceReference,
                artifacts: {}
            }
        })
    );
    return { base, sourceRoot, projectFile, destination: path.join(base, 'editable') };
}

function copiedCase(fixture: Fixture): {
    preview: ReturnType<typeof previewOpenFOAMCaseCopy>;
    created: ReturnType<typeof createOpenFOAMCaseCopy>;
    controlDict: string;
    projectFile: string;
} {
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
        preview,
        created,
        controlDict: path.join(fixture.destination, 'case', 'system', 'controlDict'),
        projectFile: created.projectFile!
    };
}

function readRecord(projectFile: string): OpenFOAMCaseCopyRecord {
    const state = JSON.parse(fs.readFileSync(projectFile, 'utf8')).state;
    const record = state.editableCopy as OpenFOAMCaseCopyRecord;
    expect(validateOpenFOAMCaseCopyRecord(record)).toEqual([]);
    return record;
}

describe('managed editable case copy', () => {
    it('copies a bounded serial case and keeps the source tree identical through apply and restore', () => {
        const fixture = setup();
        const sourceDigest = treeDigest(fixture.sourceRoot);
        const sourceProjectHash = hashFile(fixture.projectFile);
        const { preview, created, controlDict, projectFile } = copiedCase(fixture);

        const copiedPaths = preview.inputs.map((input) => input.path);
        expect(copiedPaths).toContain('system/controlDict');
        expect(copiedPaths).toContain('system/functions');
        expect(copiedPaths).toContain('constant/polyMesh/blockMeshDict');
        expect(copiedPaths).toContain('0/U');
        expect(preview.skipped).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ path: '1', reason: 'time-directory' }),
                expect.objectContaining({ path: 'processor0', reason: 'processor-tree' }),
                expect.objectContaining({ path: 'postProcessing', reason: 'unrelated-output' }),
                expect.objectContaining({ path: '0.orig', reason: 'unrelated-output' })
            ])
        );
        expect(preview.inputs.every((input) => input.sha256.length === 64)).toBe(true);
        expect(created.record).toBeDefined();
        expect(validateOpenFOAMCaseCopyRecord(created.record)).toEqual([]);
        for (const input of preview.inputs) {
            expect(hashFile(path.join(fixture.destination, 'case', ...input.path.split('/')))).toBe(input.sha256);
        }
        expect(treeDigest(fixture.sourceRoot)).toBe(sourceDigest);
        expect(hashFile(fixture.projectFile)).toBe(sourceProjectHash);

        const original = fs.readFileSync(controlDict);
        const edit = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 2.5
        });
        expect(edit.success).toBe(true);
        expect(edit.before).toBe('1');
        expect(edit.after).toBe('2.5');
        expect(edit.beforeValue).toBe(1);
        expect(edit.afterValue).toBe(2.5);
        expect(edit.startTime).toBe(0);
        expect(edit.unit).toBe('s');
        expect(edit.diff?.beforeLine).toContain(CONTROL_DICT_ENTRY_LINE);
        expect(edit.diff?.afterLine).toContain('endTime         2.5; // one second');
        expect(edit.readyToApply).toBe(true);

        const applied = applyOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: edit.copyRevision!,
            expectedContentHash: edit.contentHash!,
            span: edit.span!,
            replacement: 2.5
        });
        expect(applied.success).toBe(true);
        expect(applied.value).toBe(2.5);
        expect(applied.previousValue).toBe(1);
        expect(applied.lastEdit?.previousValue).toBe('1');
        expect(applied.lastEdit?.currentValue).toBe('2.5');

        const edited = fs.readFileSync(controlDict);
        expect(edited.subarray(0, edit.span!.start).equals(original.subarray(0, edit.span!.start))).toBe(true);
        expect(edited.subarray(edit.span!.start + 3).equals(original.subarray(edit.span!.end))).toBe(true);
        expect(edited.subarray(edit.span!.start, edit.span!.start + 3).toString()).toBe('2.5');
        for (const input of preview.inputs.filter((entry) => entry.path !== 'system/controlDict')) {
            expect(
                fs
                    .readFileSync(path.join(fixture.destination, 'case', ...input.path.split('/')))
                    .equals(fs.readFileSync(path.join(fixture.sourceRoot, ...input.path.split('/'))))
            ).toBe(true);
        }
        expect(treeDigest(fixture.sourceRoot)).toBe(sourceDigest);
        expect(hashFile(fixture.projectFile)).toBe(sourceProjectHash);
        expect(readRecord(projectFile).lastEdit?.previousHash).toBe(edit.contentHash);
        expect(readRecord(projectFile).inputs.find((input) => input.path === 'system/controlDict')?.sha256).toBe(applied.contentHash);

        const reverse = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 1
        });
        expect(reverse.success).toBe(true);
        expect(reverse.beforeValue).toBe(2.5);
        expect(reverse.afterValue).toBe(1);
        expect(reverse.diff?.afterLine).toContain(CONTROL_DICT_ENTRY_LINE);
        const restored = restoreOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: reverse.copyRevision!,
            expectedContentHash: reverse.contentHash!,
            expectedPreviousHash: applied.lastEdit!.previousHash,
            expectedPreviousValue: applied.lastEdit!.previousValue
        });
        expect(restored.success).toBe(true);
        expect(restored.value).toBe(1);
        expect(fs.readFileSync(controlDict).equals(original)).toBe(true);
        expect(treeDigest(fixture.sourceRoot)).toBe(sourceDigest);
        expect(hashFile(fixture.projectFile)).toBe(sourceProjectHash);
        expect(readRecord(projectFile).lastEdit).toBeUndefined();
    });

    it('reopens the owned copy after the original source moves away', () => {
        const fixture = setup();
        const { created, controlDict } = copiedCase(fixture);
        fs.renameSync(fixture.sourceRoot, fixture.sourceRoot + '-moved');
        const movedProject = JSON.parse(fs.readFileSync(fixture.projectFile, 'utf8'));
        expect(movedProject.state.source).toBe('source');
        const edit = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 3
        });
        expect(edit.success).toBe(true);
        expect(edit.beforeValue).toBe(1);
        expect(fs.readFileSync(controlDict).toString()).toContain('endTime         1;');
    });

    it('resolves a .foam marker through the existing external source entry model', () => {
        const fixture = setup(CONTROL_DICT, 'source/channel.foam');
        write(fixture.sourceRoot, 'channel.foam', '');
        const preview = previewOpenFOAMCaseCopy({ projectFile: fixture.projectFile, destination: fixture.destination });
        expect(preview.success).toBe(true);
        expect(preview.sourceName).toBe('Imported channel');
        expect(preview.inputs.map((input) => input.path)).toContain('system/controlDict');
    });

    it('blocks duplicate endTime keys without changing any hash', () => {
        const fixture = setup(CONTROL_DICT.replace('endTime         1; // one second', 'endTime         1;\nendTime         2;'));
        const { created, controlDict, projectFile } = copiedCase(fixture);
        const before = fs.readFileSync(controlDict);
        const revision = readRecord(projectFile).revision;
        const preview = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 5
        });
        expect(preview.success).toBe(false);
        expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.edit-duplicate-entry');
        expect(fs.readFileSync(controlDict).equals(before)).toBe(true);
        expect(readRecord(projectFile).revision).toBe(revision);
    });

    it('blocks preprocessor conditionals around the target without changing the copied bytes', () => {
        const controlDict = CONTROL_DICT.replace('stopAt          endTime;', '#if 1\nstopAt          endTime;\n#endif');
        const fixture = setup(controlDict);
        const { created, controlDict: copied, projectFile } = copiedCase(fixture);
        const before = fs.readFileSync(copied);
        const revision = readRecord(projectFile).revision;
        const preview = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 5
        });
        expect(preview.success).toBe(false);
        expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.edit-conditional-directive');
        expect(fs.readFileSync(copied).equals(before)).toBe(true);
        expect(readRecord(projectFile).revision).toBe(revision);
    });

    it('blocks an include-defined target and keeps the copied bytes', () => {
        const controlDict = CONTROL_DICT.replace('endTime         1; // one second', '#include        "endTime"');
        const fixture = setup(controlDict);
        write(fixture.sourceRoot, 'system/endTime', 'endTime         7;\n');
        const { created, controlDict: copied, projectFile } = copiedCase(fixture);
        const before = fs.readFileSync(copied);
        const revision = readRecord(projectFile).revision;
        const preview = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 5
        });
        expect(preview.success).toBe(false);
        expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.edit-include-defined');
        expect(fs.readFileSync(copied).equals(before)).toBe(true);
        expect(readRecord(projectFile).revision).toBe(revision);
    });

    it('blocks invalid numeric replacements with unchanged bytes', () => {
        const fixture = setup();
        const { created, controlDict } = copiedCase(fixture);
        const before = fs.readFileSync(controlDict);
        for (const replacement of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
            const preview = previewOpenFOAMCaseEdit({
                copyId: created.copyId!,
                file: 'system/controlDict',
                entry: 'endTime',
                replacement
            });
            expect(preview.success).toBe(false);
            expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.edit-invalid-number');
        }
        const applied = applyOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: readRecord(created.projectFile!).revision,
            expectedContentHash: sha256(before),
            span: { start: 0, end: 0 },
            replacement: -5
        });
        expect(applied.success).toBe(false);
        expect(fs.readFileSync(controlDict).equals(before)).toBe(true);
    });

    it.each(['', '/* override */ '])('blocks an edit when an external include can override the literal end time (%j)', (prefix) => {
        const fixture = setup();
        const external = path.join(fixture.base, 'override');
        fs.writeFileSync(external, 'endTime 99;\n');
        write(fixture.sourceRoot, 'system/controlDict', CONTROL_DICT + `${prefix}#include "${external}"\n`);
        const { created, controlDict } = copiedCase(fixture);
        const before = fs.readFileSync(controlDict);
        const preview = previewOpenFOAMCaseEdit({ copyId: created.copyId!, file: 'system/controlDict', entry: 'endTime', replacement: 2 });
        expect(preview.success).toBe(false);
        expect(preview.findings.some(({ code }) => code === 'openfoam.edit-include-unresolved')).toBe(true);
        expect(fs.readFileSync(controlDict)).toEqual(before);
    });

    it('blocks unsupported encodings, binary files, oversized files, and malformed dictionaries', () => {
        const fixture = setup();
        const { created, controlDict } = copiedCase(fixture);
        const original = fs.readFileSync(controlDict);
        const preview = (replacement: number) =>
            previewOpenFOAMCaseEdit({
                copyId: created.copyId!,
                file: 'system/controlDict',
                entry: 'endTime',
                replacement
            });
        const blockedBytes = (bytes: Buffer, code: string): void => {
            fs.writeFileSync(controlDict, bytes);
            expect(preview(2).findings.map((finding) => finding.code)).toContain(code);
            expect(fs.readFileSync(controlDict).equals(bytes)).toBe(true);
        };
        blockedBytes(Buffer.from(CONTROL_DICT, 'utf16le'), 'openfoam.edit-unsupported-encoding');
        blockedBytes(Buffer.from([0, 1, 2, 3]), 'openfoam.edit-binary');
        blockedBytes(Buffer.alloc(2 * 1024 * 1024 + 1, 32), 'openfoam.edit-oversized');
        blockedBytes(original.subarray(0, original.indexOf('endTime') + 'endTime         1'.length), 'openfoam.edit-malformed');
        fs.writeFileSync(controlDict, original);
        expect(preview(2).success).toBe(true);
    });

    it('preserves CRLF bytes outside the edited token', () => {
        const crlf = CONTROL_DICT.replace(/\n/g, '\r\n');
        const fixture = setup(crlf);
        const { created, controlDict } = copiedCase(fixture);
        const original = fs.readFileSync(controlDict);
        const preview = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 2.5
        });
        expect(preview.success).toBe(true);
        const applied = applyOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: preview.copyRevision!,
            expectedContentHash: preview.contentHash!,
            span: preview.span!,
            replacement: 2.5
        });
        expect(applied.success).toBe(true);
        const edited = fs.readFileSync(controlDict);
        expect(edited.toString().split('\r\n').length).toBe(original.toString().split('\r\n').length);
        expect(edited.toString().replace(/\r\n/g, '')).not.toContain('\n');
        const reverse = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 1
        });
        expect(
            restoreOpenFOAMCaseEdit({
                copyId: created.copyId!,
                file: 'system/controlDict',
                entry: 'endTime',
                expectedRevision: reverse.copyRevision!,
                expectedContentHash: reverse.contentHash!,
                expectedPreviousHash: applied.lastEdit!.previousHash,
                expectedPreviousValue: applied.lastEdit!.previousValue
            }).success
        ).toBe(true);
        expect(fs.readFileSync(controlDict).equals(original)).toBe(true);
    });

    it('records skipped symlinks and never follows them out of the source', () => {
        const fixture = setup();
        const outside = path.join(fixture.base, 'outside.txt');
        fs.writeFileSync(outside, 'outside\n');
        fs.symlinkSync(outside, path.join(fixture.sourceRoot, '0', 'linked'));
        const sourceDigest = treeDigest(fixture.sourceRoot);
        const preview = previewOpenFOAMCaseCopy({ projectFile: fixture.projectFile, destination: fixture.destination });
        expect(preview.success).toBe(true);
        expect(preview.skipped).toEqual(
            expect.arrayContaining([expect.objectContaining({ path: '0/linked', reason: 'unsupported-type' })])
        );
        expect(preview.findings.map((finding) => finding.code)).toContain('openfoam.copy-input-symlink');
        const created = createOpenFOAMCaseCopy({
            projectFile: fixture.projectFile,
            destination: fixture.destination,
            expectedSourceDigest: preview.sourceDigest,
            expectedManifestDigest: preview.manifestDigest
        });
        expect(created.success).toBe(true);
        expect(fs.existsSync(path.join(fixture.destination, 'case', '0', 'linked'))).toBe(false);
        expect(treeDigest(fixture.sourceRoot)).toBe(sourceDigest);
    });

    it('rejects source overlap, destination overlap, and existing destinations', () => {
        const fixture = setup();
        expect(previewOpenFOAMCaseCopy({ projectFile: fixture.projectFile, destination: fixture.sourceRoot }).success).toBe(false);
        expect(
            previewOpenFOAMCaseCopy({ projectFile: fixture.projectFile, destination: path.join(fixture.sourceRoot, 'nested') }).success
        ).toBe(false);
        const existing = path.join(fixture.base, 'existing');
        fs.mkdirSync(existing);
        expect(previewOpenFOAMCaseCopy({ projectFile: fixture.projectFile, destination: existing }).success).toBe(false);
        const link = path.join(fixture.base, 'source-link');
        fs.symlinkSync(fixture.sourceRoot, link);
        expect(previewOpenFOAMCaseCopy({ projectFile: fixture.projectFile, destination: path.join(link, 'nested') }).success).toBe(false);
        fs.mkdirSync(path.join(fixture.base, 'source.runs'));
        expect(
            previewOpenFOAMCaseCopy({ projectFile: fixture.projectFile, destination: path.join(fixture.base, 'source.runs', 'nested') })
                .success
        ).toBe(false);
    });

    it('cleans up interrupted staging and rejects a source that changed after preview', () => {
        const fixture = setup();
        const preview = previewOpenFOAMCaseCopy({ projectFile: fixture.projectFile, destination: fixture.destination });
        expect(preview.success).toBe(true);
        const interrupted = createOpenFOAMCaseCopy(
            {
                projectFile: fixture.projectFile,
                destination: fixture.destination,
                expectedSourceDigest: preview.sourceDigest,
                expectedManifestDigest: preview.manifestDigest
            },
            {
                beforePublish: () => {
                    throw new Error('simulated interruption');
                }
            }
        );
        expect(interrupted.success).toBe(false);
        expect(fs.existsSync(fixture.destination)).toBe(false);
        expect(fs.readdirSync(fixture.base).filter((name) => name.startsWith('.openfoam-copy-'))).toEqual([]);

        const raced = setup();
        const racedPreview = previewOpenFOAMCaseCopy({ projectFile: raced.projectFile, destination: raced.destination });
        expect(racedPreview.success).toBe(true);
        const race = createOpenFOAMCaseCopy(
            {
                projectFile: raced.projectFile,
                destination: raced.destination,
                expectedSourceDigest: racedPreview.sourceDigest,
                expectedManifestDigest: racedPreview.manifestDigest
            },
            {
                beforePublish: () => {
                    fs.mkdirSync(raced.destination);
                }
            }
        );
        expect(race.success).toBe(false);
        expect(race.findings.map((finding) => finding.code)).toContain('openfoam.copy-failed');
        expect(fs.existsSync(raced.destination)).toBe(true);
        expect(fs.readdirSync(raced.destination)).toEqual([]);

        const changed = setup();
        const changedPreview = previewOpenFOAMCaseCopy({ projectFile: changed.projectFile, destination: changed.destination });
        expect(changedPreview.success).toBe(true);
        fs.appendFileSync(path.join(changed.sourceRoot, 'system', 'controlDict'), '// changed after preview\n');
        const rejected = createOpenFOAMCaseCopy({
            projectFile: changed.projectFile,
            destination: changed.destination,
            expectedSourceDigest: changedPreview.sourceDigest,
            expectedManifestDigest: changedPreview.manifestDigest
        });
        expect(rejected.success).toBe(false);
        expect(rejected.findings.map((finding) => finding.code)).toContain('openfoam.copy-source-changed');
        expect(fs.existsSync(changed.destination)).toBe(false);
    });

    it('fails a stale apply with a refresh action and keeps the approved revision readable', () => {
        const fixture = setup();
        const { created, controlDict } = copiedCase(fixture);
        const preview = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 2.5
        });
        expect(preview.success).toBe(true);
        fs.appendFileSync(controlDict, '// manual edit between preview and apply\n');
        const applied = applyOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: preview.copyRevision!,
            expectedContentHash: preview.contentHash!,
            span: preview.span!,
            replacement: 2.5
        });
        expect(applied.success).toBe(false);
        expect(applied.refreshRequired).toBe(true);
        expect(applied.findings.map((finding) => finding.code)).toContain('openfoam.edit-stale-preview');
        expect(preview.before).toBe('1');
        expect(preview.after).toBe('2.5');
        expect(fs.readFileSync(controlDict, 'utf8')).toContain('manual edit between preview and apply');
        expect(fs.readFileSync(controlDict, 'utf8')).toContain('endTime         1;');
    });

    it('fails a stale restore and leaves the current bytes readable', () => {
        const fixture = setup();
        const { created, controlDict } = copiedCase(fixture);
        const preview = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 2.5
        });
        const applied = applyOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: preview.copyRevision!,
            expectedContentHash: preview.contentHash!,
            span: preview.span!,
            replacement: 2.5
        });
        expect(applied.success).toBe(true);
        fs.appendFileSync(controlDict, '// manual edit before restore\n');
        const reverse = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 1
        });
        const restored = restoreOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: reverse.copyRevision!,
            expectedContentHash: reverse.contentHash!,
            expectedPreviousHash: applied.lastEdit!.previousHash,
            expectedPreviousValue: applied.lastEdit!.previousValue
        });
        expect(restored.success).toBe(false);
        expect(restored.refreshRequired).toBe(true);
        expect(fs.readFileSync(controlDict, 'utf8')).toContain('manual edit before restore');
    });

    it('supports two approved writes and restores the second previous revision', () => {
        const fixture = setup();
        const { created, controlDict, projectFile } = copiedCase(fixture);
        const firstPreview = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 2.5
        });
        const first = applyOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: firstPreview.copyRevision!,
            expectedContentHash: firstPreview.contentHash!,
            span: firstPreview.span!,
            replacement: 2.5
        });
        expect(first.success).toBe(true);
        const firstBytes = fs.readFileSync(controlDict);
        const firstRevision = first.copyRevision!;

        const secondPreview = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 4
        });
        expect(secondPreview.copyRevision).toBe(firstRevision);
        const second = applyOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: secondPreview.copyRevision!,
            expectedContentHash: secondPreview.contentHash!,
            span: secondPreview.span!,
            replacement: 4
        });
        expect(second.success).toBe(true);
        expect(second.copyRevision).not.toBe(firstRevision);
        expect(second.lastEdit?.previousValue).toBe('2.5');
        expect(second.lastEdit?.previousHash).toBe(first.contentHash);
        expect(second.previousHash).toBe(first.contentHash);

        const reverse = previewOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            replacement: 2.5
        });
        const restored = restoreOpenFOAMCaseEdit({
            copyId: created.copyId!,
            file: 'system/controlDict',
            entry: 'endTime',
            expectedRevision: reverse.copyRevision!,
            expectedContentHash: reverse.contentHash!,
            expectedPreviousHash: second.lastEdit!.previousHash,
            expectedPreviousValue: second.lastEdit!.previousValue
        });
        expect(restored.success).toBe(true);
        expect(fs.readFileSync(controlDict).equals(firstBytes)).toBe(true);
        expect(readRecord(projectFile).lastEdit).toBeUndefined();
        expect(
            restoreOpenFOAMCaseEdit({
                copyId: created.copyId!,
                file: 'system/controlDict',
                entry: 'endTime',
                expectedRevision: restored.copyRevision!,
                expectedContentHash: restored.contentHash!,
                expectedPreviousHash: second.lastEdit!.previousHash,
                expectedPreviousValue: second.lastEdit!.previousValue
            }).success
        ).toBe(false);
    });

    it('rejects a source project that is already an owned copy', () => {
        const fixture = setup();
        const { created } = copiedCase(fixture);
        const second = previewOpenFOAMCaseCopy({
            projectFile: created.projectFile!,
            destination: path.join(fixture.base, 'second')
        });
        expect(second.success).toBe(false);
        expect(second.findings.map((finding) => finding.code)).toContain('openfoam.copy-preview-failed');
    });
});
