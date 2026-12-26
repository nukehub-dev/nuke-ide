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
 * Conditional replacement accepts an opaque backend-issued version token bound
 * to the normalized destination path, file identity, high-resolution mtime and
 * content digest. It stages new contents, rejects non-regular destinations,
 * moves the current destination aside, verifies the displaced file's token and
 * publishes only with a no-replace link. A failed publication or restore keeps
 * the displaced original as a discoverable recovery sibling when the public
 * path is occupied. This is a storage-boundary check and no-replace publish,
 * not a claim of atomic compare-and-swap semantics.
 *
 * Only local `file:` URIs ending in `.ipynb` are accepted; unsupported schemes
 * fail safely rather than falling back to an overwriting write.
 *
 * @module nuke-notebook/node
 */

import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import type { BigIntStats } from 'fs';
import type { FileHandle } from 'fs/promises';
import * as path from 'path';
import { pipeline } from 'stream/promises';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { URI } from '@theia/core/lib/common/uri';
import type {
    NotebookFileCreateErrorCode,
    NotebookFileCreateRequest,
    NotebookFileCreateResult,
    NotebookFileOverwriteErrorCode,
    NotebookFileOverwriteRequest,
    NotebookFileOverwriteResult,
    NotebookFileVersion,
    NotebookFileVersionRequest,
    NotebookFileVersionResult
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

function appendPreservedMessage(base: string, recoveryName: string): string {
    const text = `${base} The previous file was preserved as ${recoveryName}.`;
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

function privateTempPath(directory: string, kind: 'stage' | 'probe' | 'displaced'): string {
    return path.join(directory, `.nuke-notebook-${randomUUID()}.${kind}.tmp`);
}

// Keep recovery basenames within filesystem byte limits (with a margin below
// NAME_MAX=255) and short enough for the bounded frontend warning to include
// the complete filename alongside its fixed prefix. The warning is bounded in
// JavaScript UTF-16 string units, so budget those while iterating complete code
// points (emoji count as two UTF-16 units) and keep the UTF-8 byte check.
const RECOVERY_NAME_MAX_UTF16_UNITS = 176;
const RECOVERY_NAME_MAX_BYTES = 250;

function truncateRecoveryStem(name: string, maxUnits: number, maxBytes: number): string {
    let result = '';
    let units = 0;
    let bytes = 0;
    for (const character of name) {
        const characterUnits = character.length;
        const characterBytes = Buffer.byteLength(character, 'utf8');
        if (units + characterUnits > maxUnits || bytes + characterBytes > maxBytes) {
            break;
        }
        result += character;
        units += characterUnits;
        bytes += characterBytes;
    }
    return result || 'notebook';
}

function recoveryPathFor(targetPath: string): string {
    const parsed = path.parse(targetPath);
    const stamp = new Date()
        .toISOString()
        .replace(/[^0-9]/g, '')
        .slice(0, 14);
    const suffix = `.recovered-${stamp}-${randomUUID().slice(0, 8)}${parsed.ext || '.ipynb'}`;
    const maxStemUnits = Math.max(1, RECOVERY_NAME_MAX_UTF16_UNITS - suffix.length);
    const maxStemBytes = Math.max(4, RECOVERY_NAME_MAX_BYTES - Buffer.byteLength(suffix, 'utf8'));
    const stem = truncateRecoveryStem(parsed.name || 'notebook', maxStemUnits, maxStemBytes);
    return path.join(parsed.dir, `${stem}${suffix}`);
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

type SnapshotOutcome =
    { ok: true; version: NotebookFileVersion } | { ok: false; code: 'missing' | 'notRegular' | 'permission' | 'failed'; message: string };

function versionToken(boundPath: string, stat: BigIntStats, digest: string): string {
    return createHash('sha256')
        .update(
            JSON.stringify([
                path.resolve(boundPath),
                stat.dev.toString(),
                stat.ino.toString(),
                stat.size.toString(),
                stat.mtimeNs.toString(),
                digest
            ])
        )
        .digest('hex');
}

/**
 * Compute a strong storage version token for a regular file. The token binds
 * the normalized destination path to the file identity, high-resolution mtime,
 * byte length and content digest, so a replacement cannot match merely by
 * preserving millisecond mtime and size.
 */
async function computeNotebookVersion(boundPath: string, readPath: string): Promise<SnapshotOutcome> {
    let lstat;
    try {
        lstat = await fs.lstat(readPath);
    } catch (error) {
        if (errorCode(error) === 'ENOENT') {
            return { ok: false, code: 'missing', message: 'The notebook file does not exist.' };
        }
        const code = classifyErrorCode(error);
        return {
            ok: false,
            code: code === 'permission' ? 'permission' : 'failed',
            message: classifiedMessage(code, error, 'The notebook file version could not be read.')
        };
    }
    if (!lstat.isFile()) {
        return { ok: false, code: 'notRegular', message: 'The notebook destination is not a regular file.' };
    }

    let handle: FileHandle | undefined;
    try {
        handle = await fs.open(readPath, 'r');
        const before = await handle.stat({ bigint: true });
        if (!before.isFile()) {
            return { ok: false, code: 'notRegular', message: 'The notebook destination is not a regular file.' };
        }
        const hash = createHash('sha256');
        await pipeline(handle.createReadStream({ autoClose: false }), hash);
        const digest = hash.digest('hex');
        const after = await handle.stat({ bigint: true });
        if (
            !after.isFile() ||
            after.dev !== before.dev ||
            after.ino !== before.ino ||
            after.size !== before.size ||
            after.mtimeNs !== before.mtimeNs
        ) {
            return { ok: false, code: 'failed', message: 'The notebook file changed while its version was being checked.' };
        }
        return { ok: true, version: { token: versionToken(boundPath, before, digest) } };
    } catch (error) {
        if (errorCode(error) === 'ENOENT') {
            return { ok: false, code: 'missing', message: 'The notebook file does not exist.' };
        }
        const code = classifyErrorCode(error);
        return {
            ok: false,
            code: code === 'permission' ? 'permission' : 'failed',
            message: classifiedMessage(code, error, 'The notebook file version could not be read.')
        };
    } finally {
        if (handle) {
            try {
                await handle.close();
            } catch {
                // Ignore close errors after reading the snapshot.
            }
        }
    }
}

type PreserveOutcome =
    { status: 'preserved'; recoveryPath: string; conflictName: string } | { status: 'failed'; sourcePath: string; conflictName: string };

async function preserveAsRecoveryCopy(targetPath: string, sourcePath: string): Promise<PreserveOutcome> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const candidate = recoveryPathFor(targetPath);
        try {
            await fs.link(sourcePath, candidate);
            await safeUnlink(sourcePath);
            return { status: 'preserved', recoveryPath: candidate, conflictName: path.basename(candidate) };
        } catch (error) {
            if (errorCode(error) === 'EEXIST') {
                continue;
            }
        }
    }
    return { status: 'failed', sourcePath, conflictName: path.basename(sourcePath) };
}

type RestoreOutcome =
    | { status: 'restored' }
    | {
          status: 'preserved';
          reason: 'conflict' | 'error';
          conflictName: string;
          recoveryPath?: string;
          code?: ClassifiedErrorCode;
          message?: string;
      };

async function restoreLinkableDisplaced(targetPath: string, displacedPath: string): Promise<RestoreOutcome> {
    try {
        await fs.link(displacedPath, targetPath);
    } catch (error) {
        if (errorCode(error) === 'EEXIST') {
            const preserved = await preserveAsRecoveryCopy(targetPath, displacedPath);
            if (preserved.status === 'preserved') {
                return {
                    status: 'preserved',
                    reason: 'conflict',
                    conflictName: preserved.conflictName,
                    recoveryPath: preserved.recoveryPath
                };
            }
            return {
                status: 'preserved',
                reason: 'conflict',
                conflictName: preserved.conflictName,
                recoveryPath: preserved.sourcePath
            };
        }
        const code = classifyErrorCode(error);
        return {
            status: 'preserved',
            reason: 'error',
            conflictName: path.basename(displacedPath),
            recoveryPath: displacedPath,
            code,
            message: errorMessage(error, 'The notebook destination could not be restored.')
        };
    }
    await safeUnlink(displacedPath);
    return { status: 'restored' };
}

async function restoreNonRegularDisplaced(targetPath: string, displacedPath: string): Promise<RestoreOutcome> {
    let displacedStat;
    try {
        displacedStat = await fs.lstat(displacedPath);
    } catch (error) {
        const code = classifyErrorCode(error);
        return {
            status: 'preserved',
            reason: 'error',
            conflictName: path.basename(displacedPath),
            recoveryPath: displacedPath,
            code,
            message: errorMessage(error, 'The notebook destination could not be restored.')
        };
    }
    if (!displacedStat.isDirectory()) {
        return restoreLinkableDisplaced(targetPath, displacedPath);
    }

    let targetExists = true;
    try {
        await fs.lstat(targetPath);
    } catch (error) {
        if (errorCode(error) === 'ENOENT') {
            targetExists = false;
        }
    }
    if (!targetExists) {
        try {
            await fs.rename(displacedPath, targetPath);
            return { status: 'restored' };
        } catch (error) {
            const code = classifyErrorCode(error);
            return {
                status: 'preserved',
                reason: 'error',
                conflictName: path.basename(displacedPath),
                recoveryPath: displacedPath,
                code,
                message: errorMessage(error, 'The notebook destination could not be restored.')
            };
        }
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const candidate = recoveryPathFor(targetPath);
        try {
            await fs.rename(displacedPath, candidate);
            return { status: 'preserved', reason: 'conflict', conflictName: path.basename(candidate), recoveryPath: candidate };
        } catch (error) {
            if (errorCode(error) === 'EEXIST') {
                continue;
            }
        }
    }
    return {
        status: 'preserved',
        reason: 'conflict',
        conflictName: path.basename(displacedPath),
        recoveryPath: displacedPath
    };
}

async function restoreDisplaced(targetPath: string, displacedPath: string): Promise<RestoreOutcome> {
    try {
        await fs.link(displacedPath, targetPath);
    } catch (error) {
        if (errorCode(error) === 'EEXIST') {
            const preserved = await preserveAsRecoveryCopy(targetPath, displacedPath);
            if (preserved.status === 'preserved') {
                return {
                    status: 'preserved',
                    reason: 'conflict',
                    conflictName: preserved.conflictName,
                    recoveryPath: preserved.recoveryPath
                };
            }
            return {
                status: 'preserved',
                reason: 'conflict',
                conflictName: preserved.conflictName,
                recoveryPath: preserved.sourcePath
            };
        }
        const displacedStat = await fs.lstat(displacedPath).catch(() => undefined);
        if (displacedStat && !displacedStat.isFile()) {
            return displacedStat.isDirectory()
                ? restoreNonRegularDisplaced(targetPath, displacedPath)
                : restoreLinkableDisplaced(targetPath, displacedPath);
        }
        return {
            status: 'preserved',
            reason: 'error',
            conflictName: path.basename(displacedPath),
            recoveryPath: displacedPath,
            code: classifyErrorCode(error),
            message: errorMessage(error, 'The notebook file could not be restored.')
        };
    }
    await safeUnlink(displacedPath);
    return { status: 'restored' };
}

function attachRecovery(
    result: NotebookFileOverwriteResult,
    restore: RestoreOutcome,
    fallbackMessage?: string
): NotebookFileOverwriteResult {
    if (restore.status === 'restored') {
        return result;
    }
    return {
        ...result,
        message: appendPreservedMessage(
            fallbackMessage ?? result.message ?? 'The notebook file could not be replaced.',
            restore.conflictName
        ),
        ...(restore.recoveryPath ? { recoveryPath: restore.recoveryPath } : {})
    };
}

async function restoreAfterFailure(
    targetPath: string,
    displacedPath: string,
    stagedPath: string,
    failureResult: NotebookFileOverwriteResult
): Promise<NotebookFileOverwriteResult> {
    await safeUnlink(stagedPath);
    const restore = await restoreDisplaced(targetPath, displacedPath);
    return attachRecovery(failureResult, restore, failureResult.message);
}

function isValidExpectedVersion(value: unknown): value is NotebookFileVersion {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const token = (value as Partial<NotebookFileVersion>).token;
    return typeof token === 'string' && token.trim().length > 0 && token.length <= 1024;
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

/** Read a strong version token for an existing local notebook destination. */
export async function readNotebookFileVersion(request: NotebookFileVersionRequest): Promise<NotebookFileVersionResult> {
    if (!request || typeof request !== 'object' || typeof request.uri !== 'string') {
        return { ok: false, code: 'invalid', message: 'Notebook version request is invalid.' };
    }
    const resolved = resolveOverwritePath(request.uri);
    if (!resolved.ok) {
        const code = resolved.result.code === 'unsupportedScheme' ? 'unsupportedScheme' : 'invalid';
        return { ok: false, code, message: resolved.result.message };
    }
    const snapshot = await computeNotebookVersion(resolved.filePath, resolved.filePath);
    if (!snapshot.ok) {
        return snapshot;
    }
    return { ok: true, version: snapshot.version };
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

    // Reject non-regular destinations before moving them. A race after this
    // inspection is handled again after the rename so a directory is restored
    // to its original pathname instead of becoming a hidden conflict entry.
    try {
        const initialStat = await fs.lstat(targetPath);
        if (!initialStat.isFile()) {
            await safeUnlink(stagedPath);
            return overwriteFailure('modified', 'The notebook destination is not a regular file.');
        }
    } catch (error) {
        await safeUnlink(stagedPath);
        if (errorCode(error) === 'ENOENT') {
            return overwriteFailure('modified', 'The notebook file no longer exists at the selected destination.');
        }
        const code = classifyErrorCode(error);
        return overwriteFailure(code, classifiedMessage(code, error, 'The notebook destination could not be inspected.'));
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
        const restore = await restoreNonRegularDisplaced(targetPath, displacedPath);
        const failureResult = overwriteFailure('modified', 'The notebook destination is not a regular file.');
        return restore.status === 'restored' ? failureResult : attachRecovery(failureResult, restore);
    }

    const snapshot = await computeNotebookVersion(targetPath, displacedPath);
    if (!snapshot.ok) {
        await safeUnlink(stagedPath);
        const restore = await restoreDisplaced(targetPath, displacedPath);
        const message =
            snapshot.code === 'notRegular'
                ? 'The notebook destination is not a regular file.'
                : 'The notebook file changed since overwrite consent was granted.';
        const failureResult = overwriteFailure('modified', message);
        return restore.status === 'restored' ? failureResult : attachRecovery(failureResult, restore, message);
    }

    const expected = request.expected;
    if (snapshot.version.token !== expected.token) {
        await safeUnlink(stagedPath);
        const restore = await restoreDisplaced(targetPath, displacedPath);
        const failureResult = overwriteFailure('modified', 'The notebook file changed since overwrite consent was granted.');
        if (restore.status === 'restored') {
            return failureResult;
        }
        return attachRecovery(failureResult, restore, failureResult.message);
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
            const preserved = await preserveAsRecoveryCopy(targetPath, displacedPath);
            const base = 'The notebook file was created or replaced concurrently.';
            if (preserved.status === 'preserved') {
                return {
                    ok: false,
                    code: 'modified',
                    message: appendPreservedMessage(base, preserved.conflictName),
                    recoveryPath: preserved.recoveryPath
                };
            }
            return {
                ok: false,
                code: 'modified',
                message: appendPreservedMessage(base, preserved.conflictName),
                recoveryPath: preserved.sourcePath
            };
        }
        const code = classifyErrorCode(error);
        return restoreAfterFailure(
            targetPath,
            displacedPath,
            stagedPath,
            overwriteFailure(code, classifiedMessage(code, error, 'The notebook file could not be replaced.'))
        );
    }

    // An already-open handle can still write the displaced inode after token
    // validation (and even during publication). Recheck after publishing and
    // retain those bytes as a recovery copy before dropping our displaced link.
    const published = await computeNotebookVersion(targetPath, displacedPath);
    if (!published.ok || published.version.token !== expected.token) {
        await safeUnlink(stagedPath);
        const preserved = await preserveAsRecoveryCopy(targetPath, displacedPath);
        const base = 'The notebook was saved, but the previous file changed through an open handle.';
        if (preserved.status === 'preserved') {
            return {
                ok: true,
                message: appendPreservedMessage(base, preserved.conflictName),
                recoveryPath: preserved.recoveryPath
            };
        }
        return {
            ok: true,
            message: appendPreservedMessage(base, preserved.conflictName),
            recoveryPath: preserved.sourcePath
        };
    }

    await safeUnlink(stagedPath);
    await safeUnlink(displacedPath);
    return { ok: true };
}
