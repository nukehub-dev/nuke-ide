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

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as nodeFs from 'fs';
import type { FileHandle } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { FileUri } from '@theia/core/lib/common/file-uri';
import type { NotebookFileOverwriteRequest, NotebookFileVersion, NotebookFileVersionRequest } from '../common/nuke-notebook-protocol';
import {
    createNotebookFileExclusive,
    readNotebookFileVersion,
    replaceNotebookFileConditional,
    resolveNotebookFilePath
} from './notebook-file-writer';

const tempDirs: string[] = [];

function tempDir(): string {
    const dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'nuke-notebook-file-writer-'));
    tempDirs.push(dir);
    return dir;
}

function fileUri(filePath: string): string {
    return FileUri.create(path.resolve(filePath)).toString();
}

async function versionOf(filePath: string): Promise<NotebookFileVersion> {
    const result = await readNotebookFileVersion({ uri: fileUri(filePath) });
    expect(result.ok).toBe(true);
    if (!result.version) {
        throw new Error('expected a file version token');
    }
    return result.version;
}

function temporaryEntries(dir: string): string[] {
    return nodeFs.readdirSync(dir).filter((name) => name.startsWith('.nuke-notebook-'));
}

function installStagedOpenSpy(wrap: (handle: FileHandle, tempPath: string) => FileHandle): void {
    const originalOpen = nodeFs.promises.open.bind(nodeFs.promises) as (
        filePath: string,
        flags: string | number,
        mode?: number
    ) => Promise<FileHandle>;
    vi.spyOn(nodeFs.promises, 'open').mockImplementation((async (filePath: nodeFs.PathLike, flags: string | number, mode?: number) => {
        const resolvedPath = String(filePath);
        const handle = await originalOpen(resolvedPath, flags, mode);
        if (resolvedPath.endsWith('.stage.tmp')) {
            return wrap(handle, resolvedPath);
        }
        return handle;
    }) as unknown as typeof nodeFs.promises.open);
}

afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
        nodeFs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('notebook file exclusive writer', () => {
    it('creates a previously unused local .ipynb file with the exact UTF-8 content', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'new notebook.ipynb');
        const content = '{"cells":[],"metadata":{"note":"héllo"}}\n';
        const result = await createNotebookFileExclusive({ uri: fileUri(target), content });
        expect(result).toEqual({ ok: true });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(content);
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('preserves an existing file byte-for-byte and reports a conflict', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'existing.ipynb');
        const original = Buffer.from('{"cells":[{"source":"keep me"}],"nbformat":4,"nbformat_minor":5}', 'utf8');
        nodeFs.writeFileSync(target, original);
        const result = await createNotebookFileExclusive({
            uri: fileUri(target),
            content: '{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}\n'
        });
        expect(result).toMatchObject({ ok: false, code: 'exists' });
        expect(nodeFs.readFileSync(target).equals(original)).toBe(true);
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('allows only one winner under concurrent exclusive creation', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'race.ipynb');
        const firstContent = '{"winner":1}\n';
        const secondContent = '{"winner":2}\n';
        const results = await Promise.all([
            createNotebookFileExclusive({ uri: fileUri(target), content: firstContent }),
            createNotebookFileExclusive({ uri: fileUri(target), content: secondContent })
        ]);
        const winners = results.filter((result) => result.ok);
        const losers = results.filter((result) => !result.ok);
        expect(winners).toHaveLength(1);
        expect(losers).toHaveLength(1);
        expect(losers[0]).toMatchObject({ ok: false, code: 'exists' });
        const bytes = nodeFs.readFileSync(target, 'utf8');
        expect([firstContent, secondContent]).toContain(bytes);
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('preserves competing destination bytes when staged write fails', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'write-failure.ipynb');
        const competing = Buffer.from('{"competing":"writer"}\n', 'utf8');
        installStagedOpenSpy(
            (handle) =>
                ({
                    writeFile: async () => {
                        nodeFs.writeFileSync(target, competing);
                        throw new Error('injected staged write failure');
                    },
                    close: async () => {
                        await handle.close();
                    }
                }) as unknown as FileHandle
        );

        const result = await createNotebookFileExclusive({
            uri: fileUri(target),
            content: '{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}\n'
        });
        expect(result).toMatchObject({ ok: false, code: 'failed' });
        expect(nodeFs.readFileSync(target).equals(competing)).toBe(true);
        expect(temporaryEntries(dir)).toEqual([]);
        expect(nodeFs.readdirSync(dir)).toEqual([path.basename(target)]);
    });

    it('preserves competing destination bytes when staged close fails', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'close-failure.ipynb');
        const competing = Buffer.from('{"competing":"close-winner"}\n', 'utf8');
        installStagedOpenSpy((handle) => {
            let closed = false;
            return {
                writeFile: (data: string) => handle.writeFile(data, 'utf8'),
                close: async () => {
                    if (!closed) {
                        closed = true;
                        await handle.close();
                        nodeFs.writeFileSync(target, competing);
                    }
                    throw new Error('injected staged close failure');
                }
            } as unknown as FileHandle;
        });

        const result = await createNotebookFileExclusive({
            uri: fileUri(target),
            content: '{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}\n'
        });
        expect(result).toMatchObject({ ok: false, code: 'failed' });
        expect(nodeFs.readFileSync(target).equals(competing)).toBe(true);
        expect(temporaryEntries(dir)).toEqual([]);
        expect(nodeFs.readdirSync(dir)).toEqual([path.basename(target)]);
    });

    it('rejects unsupported schemes, non-existing parents and invalid extensions safely', async () => {
        const dir = tempDir();
        expect(resolveNotebookFilePath('untitled:Untitled-notebook-1.ipynb')).toMatchObject({
            ok: false,
            result: { ok: false, code: 'unsupportedScheme' }
        });
        expect(resolveNotebookFilePath('file:///workspace/notes.txt')).toMatchObject({
            ok: false,
            result: { ok: false, code: 'invalid' }
        });
        expect(resolveNotebookFilePath('file:///workspace/notes.ipynb?query=1')).toMatchObject({
            ok: false,
            result: { ok: false, code: 'invalid' }
        });
        const missing = await createNotebookFileExclusive({
            uri: fileUri(path.join(dir, 'missing', 'notes.ipynb')),
            content: '{}'
        });
        expect(missing).toMatchObject({ ok: false, code: 'failed' });
        expect(nodeFs.existsSync(path.join(dir, 'missing', 'notes.ipynb'))).toBe(false);

        const unsupported = await createNotebookFileExclusive({
            uri: 'untitled:Untitled-notebook-1.ipynb',
            content: '{}'
        });
        expect(unsupported).toMatchObject({ ok: false, code: 'unsupportedScheme' });
        const tooLarge = await createNotebookFileExclusive({
            uri: fileUri(path.join(dir, 'large.ipynb')),
            content: 'x'.repeat(129 * 1024 * 1024)
        });
        expect(tooLarge).toMatchObject({ ok: false, code: 'tooLarge' });
        expect(nodeFs.existsSync(path.join(dir, 'large.ipynb'))).toBe(false);
    });
});

describe('notebook file conditional replacement', () => {
    it('replaces an unchanged destination with exact content and preserves permissions', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'existing.ipynb');
        const original = '{"cells":[],"metadata":{"version":1},"nbformat":4,"nbformat_minor":5}\n';
        const replacement = '{"cells":[{"cell_type":"markdown","source":["updated"]}],"metadata":{},"nbformat":4,"nbformat_minor":5}\n';
        nodeFs.writeFileSync(target, original);
        nodeFs.chmodSync(target, 0o640);
        const expected = await versionOf(target);

        const result = await replaceNotebookFileConditional({ uri: fileUri(target), content: replacement, expected });
        expect(result).toEqual({ ok: true });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(replacement);
        expect(nodeFs.statSync(target).mode & 0o777).toBe(0o640);
        expect(temporaryEntries(dir)).toEqual([]);
        expect(nodeFs.readdirSync(dir)).toEqual([path.basename(target)]);
    });

    it('rejects a changed destination and preserves the replacement bytes', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'changed.ipynb');
        const original = '{"cells":[],"metadata":{"version":1},"nbformat":4,"nbformat_minor":5}\n';
        const replacement = '{"cells":[],"metadata":{"version":2},"nbformat":4,"nbformat_minor":5,"extra":true}\n';
        nodeFs.writeFileSync(target, original);
        const expected = await versionOf(target);
        nodeFs.writeFileSync(target, replacement);

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: '{"cells":[],"metadata":{"overwrite":true}}\n',
            expected
        });
        expect(result).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(replacement);
        expect(temporaryEntries(dir)).toEqual([]);
        expect(nodeFs.readdirSync(dir)).toEqual([path.basename(target)]);
    });

    it('rejects a same-size replacement with a newer mtime and preserves its bytes', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'same-size.ipynb');
        const original = '{"version":"1"}\n';
        const replacement = '{"version":"2"}\n';
        expect(Buffer.byteLength(original)).toBe(Buffer.byteLength(replacement));
        nodeFs.writeFileSync(target, original);
        const originalStat = nodeFs.statSync(target);
        const expected = await versionOf(target);
        nodeFs.writeFileSync(target, replacement);
        const newer = new Date(originalStat.mtime.getTime() + 10_000);
        nodeFs.utimesSync(target, newer, newer);
        const current = await versionOf(target);
        expect(nodeFs.statSync(target).size).toBe(originalStat.size);
        expect(current.token).not.toBe(expected.token);

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: '{"version":"3"}\n',
            expected
        });
        expect(result).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(replacement);
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('rejects an equal-size replacement with a preserved timestamp and different inode', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'identity.ipynb');
        const original = '{"version":"1"}\n';
        const replacement = '{"version":"2"}\n';
        expect(Buffer.byteLength(original)).toBe(Buffer.byteLength(replacement));
        const stamp = new Date('2026-01-01T00:00:00.000Z');
        nodeFs.writeFileSync(target, original);
        nodeFs.utimesSync(target, stamp, stamp);
        const originalStat = nodeFs.statSync(target);
        const expected = await versionOf(target);
        const other = path.join(dir, 'other.ipynb');
        nodeFs.writeFileSync(other, replacement);
        nodeFs.utimesSync(other, stamp, stamp);
        nodeFs.renameSync(other, target);
        const currentStat = nodeFs.statSync(target);
        expect(currentStat.ino).not.toBe(originalStat.ino);
        expect(currentStat.size).toBe(originalStat.size);
        expect(currentStat.mtime.getTime()).toBe(originalStat.mtime.getTime());

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: '{"version":"3"}\n',
            expected
        });
        expect(result).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(replacement);
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('rejects a same-inode edit with a preserved timestamp and size', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'same-inode.ipynb');
        const original = '{"version":"1"}\n';
        const replacement = '{"version":"2"}\n';
        expect(Buffer.byteLength(original)).toBe(Buffer.byteLength(replacement));
        const stamp = new Date('2026-01-01T00:00:00.000Z');
        nodeFs.writeFileSync(target, original);
        nodeFs.utimesSync(target, stamp, stamp);
        const originalStat = nodeFs.statSync(target);
        const expected = await versionOf(target);
        nodeFs.writeFileSync(target, replacement);
        nodeFs.utimesSync(target, stamp, stamp);
        const currentStat = nodeFs.statSync(target);
        expect(currentStat.ino).toBe(originalStat.ino);
        expect(currentStat.size).toBe(originalStat.size);
        expect(currentStat.mtime.getTime()).toBe(originalStat.mtime.getTime());

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: '{"version":"3"}\n',
            expected
        });
        expect(result).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(replacement);
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('rejects directory destinations before moving them and preserves their contents and pathname', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'directory.ipynb');
        nodeFs.mkdirSync(target);
        nodeFs.writeFileSync(path.join(target, 'keep.txt'), 'keep');

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: '{"cells":[]}\n',
            expected: { token: 'directory-placeholder' }
        });
        expect(result).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('keep');
        expect(temporaryEntries(dir)).toEqual([]);
        expect(nodeFs.readdirSync(dir)).toEqual([path.basename(target)]);
    });

    it('restores a directory that appears between destination inspection and rename', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'directory-race.ipynb');
        nodeFs.writeFileSync(target, '{"cells":[]}\n');
        const expected = await versionOf(target);
        const originalRename = nodeFs.promises.rename.bind(nodeFs.promises);
        let raced = false;
        vi.spyOn(nodeFs.promises, 'rename').mockImplementation(async (from, to) => {
            if (!raced && String(from) === target && String(to).includes('.displaced.tmp')) {
                raced = true;
                nodeFs.rmSync(target);
                nodeFs.mkdirSync(target);
                nodeFs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
            }
            return originalRename(from, to);
        });

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: '{"cells":[{"source":["next"]}]}\n',
            expected
        });
        expect(raced).toBe(true);
        expect(result).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.statSync(target).isDirectory()).toBe(true);
        expect(nodeFs.readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('keep');
        expect(temporaryEntries(dir)).toEqual([]);
        expect(nodeFs.readdirSync(dir)).toEqual([path.basename(target)]);
    });

    it('reads strong version tokens and rejects missing, invalid or non-regular destinations', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'version.ipynb');
        nodeFs.writeFileSync(target, '{"version":"1"}\n');
        const first = await readNotebookFileVersion({ uri: fileUri(target) });
        expect(first.ok).toBe(true);
        expect(first.version?.token).toMatch(/^[0-9a-f]{64}$/);
        nodeFs.writeFileSync(target, '{"version":"2"}\n');
        const second = await readNotebookFileVersion({ uri: fileUri(target) });
        expect(second.ok).toBe(true);
        expect(second.version?.token).not.toBe(first.version?.token);

        const directory = path.join(dir, 'folder.ipynb');
        nodeFs.mkdirSync(directory);
        expect(await readNotebookFileVersion({ uri: fileUri(directory) })).toMatchObject({ ok: false, code: 'notRegular' });
        expect(await readNotebookFileVersion({ uri: fileUri(path.join(dir, 'missing.ipynb')) })).toMatchObject({
            ok: false,
            code: 'missing'
        });
        expect(await readNotebookFileVersion({ uri: 'untitled:Untitled.ipynb' })).toMatchObject({
            ok: false,
            code: 'unsupportedScheme'
        });
        expect(await readNotebookFileVersion({ uri: fileUri(path.join(dir, 'notes.txt')) })).toMatchObject({
            ok: false,
            code: 'invalid'
        });
        expect(await readNotebookFileVersion(null as unknown as NotebookFileVersionRequest)).toMatchObject({
            ok: false,
            code: 'invalid'
        });
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('binds version tokens to the normalized destination path', async () => {
        const dir = tempDir();
        const first = path.join(dir, 'first.ipynb');
        const second = path.join(dir, 'second.ipynb');
        const original = '{"cells":[],"metadata":{"value":"original"}}\n';
        const next = '{"cells":[],"metadata":{"value":"next"}}\n';
        const stamp = new Date('2026-01-01T00:00:00.000Z');
        nodeFs.writeFileSync(first, original);
        nodeFs.utimesSync(first, stamp, stamp);
        nodeFs.linkSync(first, second);
        const firstVersion = await versionOf(first);
        const secondVersion = await versionOf(second);
        expect(firstVersion.token).not.toBe(secondVersion.token);

        const crossPath = await replaceNotebookFileConditional({
            uri: fileUri(second),
            content: next,
            expected: firstVersion
        });
        expect(crossPath).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.readFileSync(second, 'utf8')).toBe(original);

        const correctPath = await replaceNotebookFileConditional({
            uri: fileUri(second),
            content: next,
            expected: secondVersion
        });
        expect(correctPath).toEqual({ ok: true });
        expect(nodeFs.readFileSync(second, 'utf8')).toBe(next);
        expect(nodeFs.readFileSync(first, 'utf8')).toBe(original);
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('rejects missing destinations, invalid requests, oversized content and unsupported schemes without mutation', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'existing.ipynb');
        const original = '{"cells":[],"metadata":{"keep":true}}\n';
        nodeFs.writeFileSync(target, original);
        const expected = await versionOf(target);

        const missingTarget = path.join(dir, 'missing.ipynb');
        const missing = await replaceNotebookFileConditional({
            uri: fileUri(missingTarget),
            content: '{"cells":[]}\n',
            expected
        });
        expect(missing).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.existsSync(missingTarget)).toBe(false);

        const invalidRequests: unknown[] = [
            null,
            undefined,
            'not-a-request',
            { uri: fileUri(target), content: 'next' },
            { uri: fileUri(target), content: 42, expected },
            { uri: fileUri(target), content: 'next', expected: {} },
            { uri: fileUri(target), content: 'next', expected: { token: '' } },
            { uri: fileUri(target), content: 'next', expected: { token: '   ' } },
            { uri: fileUri(target), content: 'next', expected: { token: 5 } },
            { uri: fileUri(target), content: 'next', expected: { token: 'x'.repeat(1025) } },
            { uri: fileUri(target), content: 'next', expected: { mtime: 1, size: 2, etag: 'old' } },
            { uri: fileUri(path.join(dir, 'notes.txt')), content: 'next', expected },
            { uri: fileUri(target), content: 'next', expected: null }
        ];
        for (const request of invalidRequests) {
            const result = await replaceNotebookFileConditional(request as NotebookFileOverwriteRequest);
            expect(result).toMatchObject({ ok: false, code: 'invalid' });
        }

        const unsupported = await replaceNotebookFileConditional({
            uri: 'untitled:Untitled-notebook-1.ipynb',
            content: 'next',
            expected
        });
        expect(unsupported).toMatchObject({ ok: false, code: 'unsupportedScheme' });

        const tooLarge = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: 'x'.repeat(129 * 1024 * 1024),
            expected
        });
        expect(tooLarge).toMatchObject({ ok: false, code: 'tooLarge' });

        expect(nodeFs.readFileSync(target, 'utf8')).toBe(original);
        expect(temporaryEntries(dir)).toEqual([]);
        expect(nodeFs.readdirSync(dir)).toEqual([path.basename(target)]);
    });

    it('fails safely before touching the destination when hard links are unsupported', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'no-hardlinks.ipynb');
        const original = '{"cells":[],"metadata":{"keep":true}}\n';
        nodeFs.writeFileSync(target, original);
        const expected = await versionOf(target);
        const unsupported = Object.assign(new Error('hard links unsupported'), { code: 'ENOTSUP' });
        vi.spyOn(nodeFs.promises, 'link').mockRejectedValueOnce(unsupported);

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: '{"cells":[],"metadata":{"next":true}}\n',
            expected
        });
        expect(result).toMatchObject({ ok: false, code: 'unsupported' });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(original);
        expect(temporaryEntries(dir)).toEqual([]);
        expect(nodeFs.readdirSync(dir)).toEqual([path.basename(target)]);
    });

    it('preserves a competing destination when publish hits EEXIST', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'publish-race.ipynb');
        const original = '{"cells":[],"metadata":{"version":1}}\n';
        const replacement = '{"cells":[],"metadata":{"version":2}}\n';
        const competing = '{"cells":[],"metadata":{"competing":true}}\n';
        nodeFs.writeFileSync(target, original);
        const expected = await versionOf(target);
        const originalLink = nodeFs.promises.link.bind(nodeFs.promises);
        let raced = false;
        vi.spyOn(nodeFs.promises, 'link').mockImplementation(async (existingPath, newPath) => {
            if (String(newPath) === target && !raced) {
                raced = true;
                nodeFs.writeFileSync(target, competing);
            }
            return originalLink(existingPath, newPath);
        });

        const result = await replaceNotebookFileConditional({ uri: fileUri(target), content: replacement, expected });
        expect(raced).toBe(true);
        expect(result).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(competing);
        expect(result.recoveryPath).toBeTruthy();
        expect(path.basename(result.recoveryPath!)).toMatch(/\.recovered-\d{14}-[0-9a-f]{8}\.ipynb$/);
        expect(nodeFs.readFileSync(result.recoveryPath!, 'utf8')).toBe(original);
        expect(nodeFs.readdirSync(dir).sort()).toEqual([path.basename(target), path.basename(result.recoveryPath!)].sort());
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('preserves displaced bytes at a discoverable recovery copy on a double race during restore', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'double-race.ipynb');
        const original = '{"cells":[],"metadata":{"version":1}}\n';
        const changed = '{"cells":[],"metadata":{"changed":true}}\n';
        const competing = '{"cells":[],"metadata":{"competing":true}}\n';
        nodeFs.writeFileSync(target, original);
        const expected = await versionOf(target);
        nodeFs.writeFileSync(target, changed);
        const originalLink = nodeFs.promises.link.bind(nodeFs.promises);
        let raced = false;
        vi.spyOn(nodeFs.promises, 'link').mockImplementation(async (existingPath, newPath) => {
            if (String(newPath) === target && !raced) {
                raced = true;
                nodeFs.writeFileSync(target, competing);
            }
            return originalLink(existingPath, newPath);
        });

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: '{"cells":[],"metadata":{"overwrite":true}}\n',
            expected
        });
        expect(raced).toBe(true);
        expect(result).toMatchObject({ ok: false, code: 'modified' });
        expect(result.message?.length ?? 0).toBeLessThanOrEqual(240);
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(competing);
        expect(result.recoveryPath).toBeTruthy();
        expect(path.basename(result.recoveryPath!)).toMatch(/\.recovered-\d{14}-[0-9a-f]{8}\.ipynb$/);
        expect(nodeFs.readFileSync(result.recoveryPath!, 'utf8')).toBe(changed);

        const entries = nodeFs.readdirSync(dir);
        expect(entries.sort()).toEqual([path.basename(target), path.basename(result.recoveryPath!)].sort());
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('retains bytes written through an already-open handle before publication cleanup', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'open-handle.ipynb');
        const original = '{"cells":[],"metadata":{"value":"original"}}\n';
        const snapshot = '{"cells":[],"metadata":{"value":"snapshot"}}\n';
        const external = '{"cells":[],"metadata":{"value":"external-handle-write"}}\n';
        nodeFs.writeFileSync(target, original);
        const expected = await versionOf(target);
        const handle = await nodeFs.promises.open(target, 'r+');
        const originalLink = nodeFs.promises.link.bind(nodeFs.promises);
        let injected = false;
        vi.spyOn(nodeFs.promises, 'link').mockImplementation(async (existingPath, newPath) => {
            if (String(newPath) === target && String(existingPath).endsWith('.stage.tmp') && !injected) {
                injected = true;
                await handle.writeFile(external);
                await handle.truncate(Buffer.byteLength(external));
                await handle.sync();
                await handle.close();
            }
            return originalLink(existingPath, newPath);
        });

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: snapshot,
            expected
        });
        if (!injected) {
            await handle.close();
        }
        expect(injected).toBe(true);
        expect(result).toMatchObject({ ok: true });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(snapshot);
        expect(result.recoveryPath).toBeTruthy();
        expect(nodeFs.readFileSync(result.recoveryPath!, 'utf8')).toBe(external);
        expect(path.basename(result.recoveryPath!)).toMatch(/\.recovered-\d{14}-[0-9a-f]{8}\.ipynb$/);
        expect(temporaryEntries(dir)).toEqual([]);
        expect(nodeFs.readdirSync(dir).sort()).toEqual([path.basename(target), path.basename(result.recoveryPath!)].sort());
    });

    it('restores a symlink without replacing a concurrently created file', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'symlink-race.ipynb');
        const linked = path.join(dir, 'linked.ipynb');
        const original = '{"cells":[],"metadata":{"value":"original"}}\n';
        const external = '{"cells":[],"metadata":{"value":"external"}}\n';
        nodeFs.writeFileSync(target, original);
        const expected = await versionOf(target);
        nodeFs.writeFileSync(linked, '{"cells":[],"metadata":{"value":"linked"}}\n');
        const originalRename = nodeFs.promises.rename.bind(nodeFs.promises);
        const originalLink = nodeFs.promises.link.bind(nodeFs.promises);
        let displaced = false;
        let occupied = false;
        vi.spyOn(nodeFs.promises, 'rename').mockImplementation(async (from, to) => {
            if (!displaced && String(from) === target && String(to).endsWith('.displaced.tmp')) {
                displaced = true;
                nodeFs.unlinkSync(target);
                nodeFs.symlinkSync('linked.ipynb', target);
            }
            return originalRename(from, to);
        });
        vi.spyOn(nodeFs.promises, 'link').mockImplementation(async (existingPath, newPath) => {
            if (!occupied && String(existingPath).endsWith('.displaced.tmp') && String(newPath) === target) {
                occupied = true;
                nodeFs.writeFileSync(target, external, { flag: 'wx' });
            }
            return originalLink(existingPath, newPath);
        });

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: '{"cells":[],"metadata":{"value":"snapshot"}}\n',
            expected
        });
        expect(displaced && occupied).toBe(true);
        expect(result).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(external);
        expect(result.recoveryPath).toBeTruthy();
        expect(nodeFs.lstatSync(result.recoveryPath!).isSymbolicLink()).toBe(true);
        expect(nodeFs.readlinkSync(result.recoveryPath!)).toBe('linked.ipynb');
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('budgets recovery names for multibyte, mixed Unicode and maximum-length stems', async () => {
        for (const stem of ['結'.repeat(78), 'a'.repeat(160), `${'a'.repeat(112)}${'📊'.repeat(24)}`]) {
            const dir = tempDir();
            const target = path.join(dir, `${stem}.ipynb`);
            const original = '{"cells":[],"metadata":{"value":"original"}}\n';
            const external = '{"cells":[],"metadata":{"value":"external"}}\n';
            nodeFs.writeFileSync(target, original);
            const expected = await versionOf(target);
            const originalLink = nodeFs.promises.link.bind(nodeFs.promises);
            let injected = false;
            vi.spyOn(nodeFs.promises, 'link').mockImplementation(async (existingPath, newPath) => {
                if (String(newPath) === target && !injected) {
                    injected = true;
                    nodeFs.writeFileSync(target, external, { flag: 'wx' });
                }
                return originalLink(existingPath, newPath);
            });
            const result = await replaceNotebookFileConditional({
                uri: fileUri(target),
                content: '{"cells":[],"metadata":{"value":"snapshot"}}\n',
                expected
            });
            vi.restoreAllMocks();
            expect(injected).toBe(true);
            expect(result).toMatchObject({ ok: false, code: 'modified' });
            expect(result.recoveryPath).toBeTruthy();
            const recoveryName = path.basename(result.recoveryPath!);
            expect(recoveryName).toMatch(/\.recovered-\d{14}-[0-9a-f]{8}\.ipynb$/);
            expect(recoveryName.length).toBeLessThanOrEqual(176);
            expect(Buffer.byteLength(recoveryName, 'utf8')).toBeLessThanOrEqual(250);
            expect(nodeFs.readFileSync(result.recoveryPath!, 'utf8')).toBe(original);
            expect(nodeFs.readFileSync(target, 'utf8')).toBe(external);
            expect(temporaryEntries(dir)).toEqual([]);
        }
    });
});
