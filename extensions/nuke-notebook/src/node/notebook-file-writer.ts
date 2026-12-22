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

/**
 * Exclusive notebook file creation and version-checked replacement at the
 * backend filesystem boundary.
 *
 * Theia's browser `FileService.createFile` performs a separate existence check
 * before a non-exclusive write, so a file created by another writer in between
 * would be replaced. This backend helper stages notebook contents in a private
 * same-directory temporary entry and publishes it with a no-replace hard link,
 * so competing files are preserved byte-for-byte and reported as structured
 * conflicts instead.
 *
 * Conditional replacement checks the expected storage version, stages the new
 * contents, moves the current destination aside, and only publishes with a
 * no-replace link when the displaced file still matches the expected version.
 * It is race-safe and never claims atomic compare-and-swap semantics: a
 * concurrent destination is always preserved and reported as modified.
 *
 * Only local `file:` URIs ending in `.ipynb` are accepted; unsupported schemes
 * fail safely rather than falling back to an overwriting write.
 *
 * @module nuke-notebook/node
 */

import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import type { FileHandle } from 'fs/promises';
import * as path from 'path';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { URI } from '@theia/core/lib/common/uri';
import { etag } from '@theia/filesystem/lib/common/files';
import type {
    NotebookFileCreateErrorCode,
    NotebookFileCreateRequest,
    NotebookFileCreateResult,
    NotebookFileOverwriteErrorCode,
    NotebookFileOverwriteRequest,
    NotebookFileOverwriteResult,
    NotebookFileVersion
} from '../common/nuke-notebook-protocol';

export const MAX_NOTEBOOK_FILE_BYTES = 128 * 1024 * 1024;

type ClassifiedErrorCode = 'permission' | 'unsupported' | 'failed';

function failure(code: NotebookFileCreateErrorCode, message: string): NotebookFileCreateResult {
    return { ok: false, code, message };
}

function overwriteFailure(code: NotebookFileOverwriteErrorCode, message: string): NotebookFileOverwriteResult {
    return { ok: false, code, message };
}

function errorMessage(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message) {
        return error.message.length > 240 ? `${error.message.slice(0, 237)}...` : error.message;
    }
    return fallback;
}

function appendPreservedMessage(base: string, conflictName: string): string {
    const text = `${base} The previous file was preserved as ${conflictName}.`;
    return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

function errorCode(error: unknown): string | undefined {
    return error && typeof error === 'object' ? (error as NodeJS.ErrnoException).code : undefined;
}

function classifyErrorCode(error: unknown): ClassifiedErrorCode {
    const code = errorCode(error);
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
        return 'permission';
    }
    if (code === 'ENOSYS' || code === 'ENOTSUP' || code === 'EOPNOTSUPP') {
        return 'unsupported';
    }
    return 'failed';
}

function classifiedMessage(code: ClassifiedErrorCode, error: unknown, failedFallback: string): string {
    if (code === 'permission') {
        return 'The notebook destination is not writable.';
    }
    if (code === 'unsupported') {
        return 'The filesystem does not support safe notebook replacement.';
    }
    return errorMessage(error, failedFallback);
}

function privateTempPath(directory: string, kind: 'stage' | 'probe' | 'displaced' | 'conflict'): string {
    return path.join(directory, `.nuke-notebook-${randomUUID()}.${kind}.tmp`);
}

function defaultFileMode(): number {
    try {
        return 0o666 & ~process.umask();
    } catch {
        return 0o644;
    }
}

async function safeUnlink(ownedPath: string): Promise<void> {
    try {
        await fs.unlink(ownedPath);
    } catch {
        // Best effort cleanup for an owned temporary entry only.
    }
}

type StageOutcome = { ok: true; tempPath: string } | { ok: false; code: ClassifiedErrorCode; message: string };

async function stageNotebookContent(directory: string, content: string): Promise<StageOutcome> {
    const tempPath = privateTempPath(directory, 'stage');
    let handle: FileHandle | undefined;
    let created = false;
    try {
        handle = await fs.open(tempPath, 'wx', 0o600);
        created = true;
        await handle.writeFile(content, 'utf8');
        await handle.close();
        return { ok: true, tempPath };
    } catch (error) {
        if (handle) {
            try {
                await handle.close();
            } catch {
                // Ignore close errors while cleaning up the failed staged write.
            }
        }
        if (created) {
            await safeUnlink(tempPath);
        }
        const code = classifyErrorCode(error);
        return { ok: false, code, message: classifiedMessage(code, error, 'The notebook file could not be written.') };
    }
}

type RestoreOutcome =
    | { status: 'restored' }
    | { status: 'preserved'; reason: 'conflict' | 'error'; conflictName: string; code?: ClassifiedErrorCode; message?: string };

async function restoreDisplaced(targetPath: string, displacedPath: string): Promise<RestoreOutcome> {
    const directory = path.dirname(targetPath);
    try {
        await fs.link(displacedPath, targetPath);
    } catch (error) {
        const reason = errorCode(error) === 'EEXIST' ? 'conflict' : 'error';
        const conflictPath = privateTempPath(directory, 'conflict');
        try {
            await fs.rename(displacedPath, conflictPath);
            return {
                status: 'preserved',
                reason,
                conflictName: path.basename(conflictPath),
                code: classifyErrorCode(error),
                message: errorMessage(error, 'The notebook file could not be restored.')
            };
        } catch {
            // Rename failed; the displaced entry still holds the previous bytes.
            return {
                status: 'preserved',
                reason,
                conflictName: path.basename(displacedPath),
                code: classifyErrorCode(error),
                message: errorMessage(error, 'The notebook file could not be restored.')
            };
        }
    }
    await safeUnlink(displacedPath);
    return { status: 'restored' };
}

async function restoreAfterFailure(
    targetPath: string,
    displacedPath: string,
    stagedPath: string,
    failureResult: NotebookFileOverwriteResult
): Promise<NotebookFileOverwriteResult> {
    await safeUnlink(stagedPath);
    const restore = await restoreDisplaced(targetPath, displacedPath);
    if (restore.status === 'restored') {
        return failureResult;
    }
    return overwriteFailure(
        failureResult.code ?? 'failed',
        appendPreservedMessage(failureResult.message ?? 'The notebook file could not be replaced.', restore.conflictName)
    );
}

function isValidExpectedVersion(value: unknown): value is NotebookFileVersion {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const version = value as Partial<NotebookFileVersion>;
    return (
        typeof version.mtime === 'number' &&
        Number.isFinite(version.mtime) &&
        typeof version.etag === 'string' &&
        version.etag.trim().length > 0 &&
        typeof version.size === 'number' &&
        Number.isFinite(version.size) &&
        version.size >= 0
    );
}

/** Resolve a validated local notebook file URI to an absolute filesystem path. */
export function resolveNotebookFilePath(
    uriValue: string
): { ok: true; filePath: string } | { ok: false; result: NotebookFileCreateResult } {
    if (typeof uriValue !== 'string' || uriValue.length === 0 || uriValue.includes('\u0000')) {
        return { ok: false, result: failure('invalid', 'Notebook destination is invalid.') };
    }
    let uri: URI;
    try {
        uri = new URI(uriValue);
    } catch {
        return { ok: false, result: failure('invalid', 'Notebook destination is invalid.') };
    }
    if (uri.scheme !== 'file') {
        return { ok: false, result: failure('unsupportedScheme', 'Only local file notebooks support exclusive creation.') };
    }
    if (uri.authority || uri.query || uri.fragment) {
        return { ok: false, result: failure('invalid', 'Notebook destination must be a local file path.') };
    }
    if (!/\.ipynb$/i.test(uri.path.base)) {
        return { ok: false, result: failure('invalid', 'Notebook destinations must use the .ipynb extension.') };
    }
    let filePath: string;
    try {
        filePath = FileUri.fsPath(uri);
    } catch {
        return { ok: false, result: failure('invalid', 'Notebook destination could not be resolved.') };
    }
    if (!filePath || filePath.includes('\u0000') || !path.isAbsolute(filePath)) {
        return { ok: false, result: failure('invalid', 'Notebook destination must be an absolute path.') };
    }
    return { ok: true, filePath };
}

function resolveOverwritePath(uriValue: string): { ok: true; filePath: string } | { ok: false; result: NotebookFileOverwriteResult } {
    const resolved = resolveNotebookFilePath(uriValue);
    if (resolved.ok) {
        return resolved;
    }
    const code: NotebookFileOverwriteErrorCode = resolved.result.code === 'unsupportedScheme' ? 'unsupportedScheme' : 'invalid';
    return { ok: false, result: overwriteFailure(code, resolved.result.message ?? 'Notebook destination is invalid.') };
}

/** Create a new notebook file exclusively, preserving any existing destination. */
export async function createNotebookFileExclusive(request: NotebookFileCreateRequest): Promise<NotebookFileCreateResult> {
    if (!request || typeof request !== 'object' || typeof request.content !== 'string') {
        return failure('invalid', 'Notebook save request is invalid.');
    }
    if (Buffer.byteLength(request.content, 'utf8') > MAX_NOTEBOOK_FILE_BYTES) {
        return failure('tooLarge', 'Notebook contents exceed the maximum supported size.');
    }
    const resolved = resolveNotebookFilePath(request.uri);
    if (!resolved.ok) {
        return resolved.result;
    }

    const staged = await stageNotebookContent(path.dirname(resolved.filePath), request.content);
    if (!staged.ok) {
        return failure(staged.code, staged.message);
    }
    const stagedPath = staged.tempPath;
    try {
        try {
            await fs.chmod(stagedPath, defaultFileMode());
        } catch {
            // Keep the private staged mode if the default mode cannot be applied.
        }
        try {
            await fs.link(stagedPath, resolved.filePath);
        } catch (error) {
            if (errorCode(error) === 'EEXIST') {
                return failure('exists', 'A file already exists at the selected destination.');
            }
            const code = classifyErrorCode(error);
            return failure(
                code,
                code === 'permission'
                    ? 'The notebook destination is not writable.'
                    : code === 'unsupported'
                      ? 'The filesystem does not support safe exclusive notebook creation.'
                      : errorMessage(error, 'The notebook file could not be created.')
            );
        }
        return { ok: true };
    } finally {
        await safeUnlink(stagedPath);
    }
}

/** Replace an existing notebook only if its storage version matches the expected version. */
export async function replaceNotebookFileConditional(request: NotebookFileOverwriteRequest): Promise<NotebookFileOverwriteResult> {
    if (!request || typeof request !== 'object' || typeof request.content !== 'string') {
        return overwriteFailure('invalid', 'Notebook overwrite request is invalid.');
    }
    if (!isValidExpectedVersion((request as { expected?: unknown }).expected)) {
        return overwriteFailure('invalid', 'Notebook overwrite version is invalid.');
    }
    if (Buffer.byteLength(request.content, 'utf8') > MAX_NOTEBOOK_FILE_BYTES) {
        return overwriteFailure('tooLarge', 'Notebook contents exceed the maximum supported size.');
    }
    const resolved = resolveOverwritePath(request.uri);
    if (!resolved.ok) {
        return resolved.result;
    }

    const targetPath = resolved.filePath;
    const directory = path.dirname(targetPath);
    const staged = await stageNotebookContent(directory, request.content);
    if (!staged.ok) {
        return overwriteFailure(staged.code, staged.message);
    }
    const stagedPath = staged.tempPath;

    // Probe hard-link support with an owned private link before touching the destination.
    const probePath = privateTempPath(directory, 'probe');
    try {
        await fs.link(stagedPath, probePath);
    } catch (error) {
        await safeUnlink(stagedPath);
        const code = classifyErrorCode(error);
        return overwriteFailure(
            code,
            code === 'permission'
                ? 'The notebook destination is not writable.'
                : code === 'unsupported'
                  ? 'The filesystem does not support safe conditional notebook replacement.'
                  : errorMessage(error, 'The notebook destination could not be prepared for replacement.')
        );
    }
    try {
        await fs.unlink(probePath);
    } catch (error) {
        await safeUnlink(probePath);
        await safeUnlink(stagedPath);
        const code = classifyErrorCode(error);
        return overwriteFailure(code, classifiedMessage(code, error, 'The notebook replacement could not be prepared.'));
    }

    // Atomically move the current destination aside for inspection.
    const displacedPath = privateTempPath(directory, 'displaced');
    try {
        await fs.rename(targetPath, displacedPath);
    } catch (error) {
        await safeUnlink(stagedPath);
        if (errorCode(error) === 'ENOENT') {
            return overwriteFailure('modified', 'The notebook file no longer exists at the selected destination.');
        }
        const code = classifyErrorCode(error);
        return overwriteFailure(code, classifiedMessage(code, error, 'The notebook destination could not be prepared for replacement.'));
    }

    let displacedStat;
    try {
        displacedStat = await fs.lstat(displacedPath);
    } catch (error) {
        const code = classifyErrorCode(error);
        return restoreAfterFailure(
            targetPath,
            displacedPath,
            stagedPath,
            overwriteFailure(code, classifiedMessage(code, error, 'The notebook destination could not be inspected.'))
        );
    }

    if (!displacedStat.isFile()) {
        await safeUnlink(stagedPath);
        const restore = await restoreDisplaced(targetPath, displacedPath);
        if (restore.status === 'restored') {
            return overwriteFailure('modified', 'The notebook destination is not a regular file.');
        }
        return overwriteFailure(
            'modified',
            appendPreservedMessage('The notebook destination is not a regular file.', restore.conflictName)
        );
    }

    const displacedMtime = displacedStat.mtime.getTime();
    const displacedSize = displacedStat.size;
    const displacedVersion: NotebookFileVersion = {
        mtime: displacedMtime,
        size: displacedSize,
        etag: etag({ mtime: displacedMtime, size: displacedSize })
    };
    const expected = request.expected;
    const matches =
        displacedVersion.mtime === expected.mtime && displacedVersion.size === expected.size && displacedVersion.etag === expected.etag;

    if (!matches) {
        await safeUnlink(stagedPath);
        const restore = await restoreDisplaced(targetPath, displacedPath);
        if (restore.status === 'restored') {
            return overwriteFailure('modified', 'The notebook file changed since overwrite consent was granted.');
        }
        if (restore.reason === 'conflict') {
            return overwriteFailure('modified', appendPreservedMessage('The notebook file changed concurrently.', restore.conflictName));
        }
        return overwriteFailure(
            'modified',
            appendPreservedMessage('The notebook file changed and could not be restored.', restore.conflictName)
        );
    }

    try {
        await fs.chmod(stagedPath, displacedStat.mode & 0o7777);
    } catch (error) {
        const code = classifyErrorCode(error);
        return restoreAfterFailure(
            targetPath,
            displacedPath,
            stagedPath,
            overwriteFailure(code, classifiedMessage(code, error, 'The notebook file permissions could not be preserved.'))
        );
    }

    try {
        await fs.link(stagedPath, targetPath);
    } catch (error) {
        if (errorCode(error) === 'EEXIST') {
            await safeUnlink(stagedPath);
            await safeUnlink(displacedPath);
            return overwriteFailure('modified', 'The notebook file was created or replaced concurrently.');
        }
        const code = classifyErrorCode(error);
        return restoreAfterFailure(
            targetPath,
            displacedPath,
            stagedPath,
            overwriteFailure(code, classifiedMessage(code, error, 'The notebook file could not be replaced.'))
        );
    }

    await safeUnlink(stagedPath);
    await safeUnlink(displacedPath);
    return { ok: true };
}
