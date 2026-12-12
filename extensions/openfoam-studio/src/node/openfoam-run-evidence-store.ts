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

/**
 * Attempt-owned persisted run evidence.
 *
 * `evidence.json` is optional and additive. Older attempts without it stay
 * readable, and a corrupt file is treated as absent so Results can still
 * derive state from `run.json`, the solver result, and owned logs.
 *
 * @module openfoam-studio/node
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { OpenFOAMRunEvidence } from '../common/openfoam-evidence';
import { isAttemptRelativePath, parseRunEvidence } from '../common/openfoam-review';
import { isOpenFOAMRunId } from '../common/openfoam-results';
import type { RunFfnCaseResult, SavedFfnRun } from '../common/openfoam-studio-protocol';
import { runsDirectory } from './openfoam-run-store';

/** Maximum accepted evidence file size. */
export const OPENFOAM_RUN_EVIDENCE_MAX_BYTES = 256 * 1024;

/** Attempt metadata passed to an evidence deriver. */
export interface OpenFOAMRunEvidenceAttempt {
    runId: string;
    /** Real attempt directory. */
    directory: string;
    status: SavedFfnRun['status'];
    startedAt: string;
    finishedAt?: string;
    result?: RunFfnCaseResult;
}

/** Evidence file name inside one attempt. */
const EVIDENCE_FILE = 'evidence.json';

function ownedDirectory(directory: string): string {
    const actual = fs.realpathSync(directory);
    if (!fs.lstatSync(actual).isDirectory()) {
        throw new Error('The saved-run location must be a project directory.');
    }
    return actual;
}

/** Resolve one direct, real attempt directory beneath the run store. */
function ownedAttemptDirectory(root: string, runId: string): string {
    if (!isOpenFOAMRunId(runId)) {
        throw new Error('The selected saved run id is invalid.');
    }
    const candidate = path.join(root, runId);
    let entry: fs.Stats;
    try {
        entry = fs.lstatSync(candidate);
    } catch {
        throw new Error('The selected saved run is unavailable.');
    }
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
        throw new Error('The selected saved run is unavailable.');
    }
    const actual = fs.realpathSync(candidate);
    const relative = path.relative(root, actual);
    if (
        !relative ||
        relative === '..' ||
        relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative) ||
        relative.includes(path.sep)
    ) {
        throw new Error('The selected saved run is outside the project run store.');
    }
    return actual;
}

/**
 * Absolute path of one attempt's evidence file.
 *
 * The directory must resolve to a real directory. The file itself does not
 * have to exist yet.
 */
export function runEvidenceFile(directory: string): string {
    return path.join(ownedDirectory(directory), EVIDENCE_FILE);
}

/** Existing regular evidence file inside the owned directory, if any. */
function existingEvidenceFile(directory: string): string | undefined {
    const candidate = path.join(directory, EVIDENCE_FILE);
    let entry: fs.Stats;
    try {
        entry = fs.lstatSync(candidate);
    } catch {
        return undefined;
    }
    if (!entry.isFile() || entry.isSymbolicLink()) {
        return undefined;
    }
    const actual = fs.realpathSync(candidate);
    const relative = path.relative(directory, actual);
    return relative === EVIDENCE_FILE ? actual : undefined;
}

/**
 * Read optional attempt evidence.
 *
 * A missing file, an unreadable directory, an oversized payload, an older
 * version, and malformed JSON all return `undefined`.
 */
export function readRunEvidence(directory: string): OpenFOAMRunEvidence | undefined {
    try {
        const root = ownedDirectory(directory);
        const file = existingEvidenceFile(root);
        if (file === undefined) {
            return undefined;
        }
        const info = fs.lstatSync(file);
        if (!info.isFile() || info.size > OPENFOAM_RUN_EVIDENCE_MAX_BYTES) {
            return undefined;
        }
        return parseRunEvidence(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
        return undefined;
    }
}

function assertAttemptRelativeReferences(evidence: OpenFOAMRunEvidence): void {
    for (const reference of evidence.references ?? []) {
        if (!isAttemptRelativePath(reference.path)) {
            throw new Error(`The evidence reference ${reference.path} must stay inside the saved attempt.`);
        }
    }
    for (const finding of evidence.findings ?? []) {
        const location = finding.location;
        if (location?.kind === 'log' && !isAttemptRelativePath(location.log)) {
            throw new Error(`The evidence log reference ${location.log} must stay inside the saved attempt.`);
        }
        if (location?.kind === 'artifact' && !isAttemptRelativePath(location.path)) {
            throw new Error(`The evidence artifact ${location.path} must stay inside the saved attempt.`);
        }
    }
}

/**
 * Write attempt evidence atomically with private permissions.
 *
 * Invalid envelopes, attempt-external references, and payloads over the size
 * limit throw instead of writing a partial or unsafe file. Concurrent writers
 * use unique temporary names, so the last completed rename wins.
 */
export function writeRunEvidence(directory: string, evidence: OpenFOAMRunEvidence): void {
    const root = ownedDirectory(directory);
    const target = path.join(root, EVIDENCE_FILE);
    try {
        const entry = fs.lstatSync(target);
        if (!entry.isFile() || entry.isSymbolicLink()) {
            throw new Error('The run evidence target must be a regular file.');
        }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
        }
    }
    const parsed = parseRunEvidence(evidence);
    if (parsed === undefined) {
        throw new Error('The run evidence is invalid.');
    }
    assertAttemptRelativeReferences(evidence);
    assertAttemptRelativeReferences(parsed);
    const payload = JSON.stringify(parsed, undefined, 2);
    if (Buffer.byteLength(payload, 'utf8') > OPENFOAM_RUN_EVIDENCE_MAX_BYTES) {
        throw new Error('The run evidence is too large to save.');
    }
    const pending = path.join(root, `.${EVIDENCE_FILE}.${randomUUID()}.tmp`);
    fs.writeFileSync(pending, payload, { mode: 0o600, flag: 'wx' });
    try {
        fs.renameSync(pending, target);
    } finally {
        fs.rmSync(pending, { force: true });
    }
}

/** Terminal record status accepted from `run.json`. */
const RECORD_STATUSES: readonly SavedFfnRun['status'][] = ['running', 'succeeded', 'failed', 'cancelled', 'interrupted'];

interface RunRecordView {
    version?: unknown;
    status?: unknown;
    startedAt?: unknown;
    finishedAt?: unknown;
    result?: unknown;
}

function recordView(directory: string): OpenFOAMRunEvidenceAttempt | undefined {
    const recordFile = path.join(directory, 'run.json');
    const entry = fs.lstatSync(recordFile);
    if (!entry.isFile() || entry.isSymbolicLink()) {
        return undefined;
    }
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8')) as RunRecordView;
    if (
        record.version !== 1 ||
        typeof record.status !== 'string' ||
        !(RECORD_STATUSES as readonly string[]).includes(record.status) ||
        typeof record.startedAt !== 'string' ||
        !Number.isFinite(Date.parse(record.startedAt))
    ) {
        return undefined;
    }
    return {
        runId: path.basename(directory),
        directory,
        status: record.status as SavedFfnRun['status'],
        startedAt: record.startedAt,
        ...(typeof record.finishedAt === 'string' && Number.isFinite(Date.parse(record.finishedAt))
            ? { finishedAt: record.finishedAt }
            : {}),
        ...(record.result !== undefined && typeof record.result === 'object' && record.result !== null
            ? { result: record.result as RunFfnCaseResult }
            : {})
    };
}

/**
 * Ensure one saved attempt has evidence, deriving and writing it when absent.
 *
 * The attempt is resolved through the project run store and its owned
 * `run.json`. A valid existing file is returned without calling `derive`.
 * Every error is swallowed so a Results read never fails because optional
 * evidence could not be produced.
 */
export function ensureRunEvidence(
    projectFile: string,
    runId: string,
    derive: (attempt: OpenFOAMRunEvidenceAttempt) => OpenFOAMRunEvidence | undefined
): OpenFOAMRunEvidence | undefined {
    try {
        if (!isOpenFOAMRunId(runId)) {
            return undefined;
        }
        const directory = ownedAttemptDirectory(runsDirectory(projectFile), runId);
        const attempt = recordView(directory);
        if (attempt === undefined) {
            return undefined;
        }
        const existing = readRunEvidence(directory);
        if (existing?.runId === runId) {
            return existing;
        }
        const derived = derive(attempt);
        if (derived === undefined) {
            return undefined;
        }
        writeRunEvidence(directory, { ...derived, runId });
        return readRunEvidence(directory) ?? parseRunEvidence({ ...derived, runId });
    } catch {
        return undefined;
    }
}
