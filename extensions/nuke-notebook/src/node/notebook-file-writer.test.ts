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
import { etag } from '@theia/filesystem/lib/common/files';
import type { NotebookFileOverwriteRequest, NotebookFileVersion } from '../common/nuke-notebook-protocol';
import { createNotebookFileExclusive, replaceNotebookFileConditional, resolveNotebookFilePath } from './notebook-file-writer';

const tempDirs: string[] = [];

function tempDir(): string {
    const dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'nuke-notebook-file-writer-'));
    tempDirs.push(dir);
    return dir;
}

function fileUri(filePath: string): string {
    return FileUri.create(path.resolve(filePath)).toString();
}

function versionOf(filePath: string): NotebookFileVersion {
    const stat = nodeFs.statSync(filePath);
    const mtime = stat.mtime.getTime();
    const size = stat.size;
    return { mtime, size, etag: etag({ mtime, size }) };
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
        const expected = versionOf(target);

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
        const expected = versionOf(target);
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
        const expected = versionOf(target);
        nodeFs.writeFileSync(target, replacement);
        const newer = new Date(expected.mtime + 10_000);
        nodeFs.utimesSync(target, newer, newer);
        const current = versionOf(target);
        expect(current.size).toBe(expected.size);
        expect(current.mtime).toBeGreaterThan(expected.mtime);
        expect(current.etag).not.toBe(expected.etag);

        const result = await replaceNotebookFileConditional({
            uri: fileUri(target),
            content: '{"version":"3"}\n',
            expected
        });
        expect(result).toMatchObject({ ok: false, code: 'modified' });
        expect(nodeFs.readFileSync(target, 'utf8')).toBe(replacement);
        expect(temporaryEntries(dir)).toEqual([]);
    });

    it('rejects missing destinations, invalid requests, oversized content and unsupported schemes without mutation', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'existing.ipynb');
        const original = '{"cells":[],"metadata":{"keep":true}}\n';
        nodeFs.writeFileSync(target, original);
        const expected = versionOf(target);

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
            { uri: fileUri(target), content: 'next', expected: { ...expected, mtime: Number.NaN } },
            { uri: fileUri(target), content: 'next', expected: { ...expected, mtime: Number.POSITIVE_INFINITY } },
            { uri: fileUri(target), content: 'next', expected: { ...expected, etag: '' } },
            { uri: fileUri(target), content: 'next', expected: { ...expected, etag: '   ' } },
            { uri: fileUri(target), content: 'next', expected: { ...expected, etag: 5 } },
            { uri: fileUri(target), content: 'next', expected: { ...expected, size: -1 } },
            { uri: fileUri(target), content: 'next', expected: { ...expected, size: Number.NaN } },
            { uri: fileUri(target), content: 'next', expected: { ...expected, size: Number.POSITIVE_INFINITY } },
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
        const expected = versionOf(target);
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
        const expected = versionOf(target);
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
        expect(temporaryEntries(dir)).toEqual([]);
        expect(nodeFs.readdirSync(dir)).toEqual([path.basename(target)]);
    });

    it('preserves displaced bytes at a conflict sibling on a double race during restore', async () => {
        const dir = tempDir();
        const target = path.join(dir, 'double-race.ipynb');
        const original = '{"cells":[],"metadata":{"version":1}}\n';
        const changed = '{"cells":[],"metadata":{"changed":true}}\n';
        const competing = '{"cells":[],"metadata":{"competing":true}}\n';
        nodeFs.writeFileSync(target, original);
        const expected = versionOf(target);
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

        const entries = nodeFs.readdirSync(dir);
        const conflicts = entries.filter((name) => name.startsWith('.nuke-notebook-') && name.includes('.conflict.'));
        expect(conflicts).toHaveLength(1);
        expect(nodeFs.readFileSync(path.join(dir, conflicts[0]), 'utf8')).toBe(changed);
        expect(temporaryEntries(dir).filter((name) => !name.includes('.conflict.'))).toEqual([]);
    });
});
