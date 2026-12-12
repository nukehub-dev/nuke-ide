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
 * Bounded history reader for one owned solver attempt.
 *
 * The reader resolves the attempt through the project's `<stem>.runs`
 * directory and its `run.json`, chooses the solver-specific log name, and
 * enforces real-path containment before reading a bounded page. It never
 * writes, never contacts a solver, and keeps the parser context in the page so
 * the caller can resume without retaining the file.
 *
 * @module openfoam-studio/node
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { FfnFinding } from '../common/openfoam-studio-protocol';
import {
    createHistoryParserContext,
    emptyHistoryCoverage,
    normalizeHistoryParserContext,
    parseHistoryLines,
    OPENFOAM_HISTORY_DEFAULT_PAGE_BYTES,
    OPENFOAM_HISTORY_DEFAULT_PAGE_LINES,
    OPENFOAM_HISTORY_MAX_PAGE_BYTES,
    OPENFOAM_HISTORY_MAX_PAGE_LINES,
    OPENFOAM_HISTORY_MAX_SERIES,
    OPENFOAM_HISTORY_MAX_TOTAL_BYTES,
    type OpenFOAMHistoryCoverage,
    type OpenFOAMHistoryCoverageReason,
    type OpenFOAMHistoryReadRequest,
    type OpenFOAMHistoryReadResult,
    type OpenFOAMHistoryTimeUnit
} from '../common/openfoam-history';
import { isOpenFOAMRunId } from '../common/openfoam-results';
import { processStartMarker, runsDirectory } from './openfoam-run-store';

/** Reader limits injected by tests; production uses the defaults. */
export interface OpenFOAMHistoryStoreLimits {
    /** Bytes read from the log per page. */
    pageBytes: number;
    /** Complete log lines parsed per page. */
    pageLines: number;
    /** Stop following one log after this many inspected bytes. */
    totalBytes: number;
    /** Maximum size of `run.json` or `input.json` accepted for metadata. */
    recordBytes: number;
    /** A line larger than this is skipped instead of retained. */
    lineBytes: number;
}

export const OPENFOAM_HISTORY_STORE_LIMITS: OpenFOAMHistoryStoreLimits = {
    pageBytes: OPENFOAM_HISTORY_DEFAULT_PAGE_BYTES,
    pageLines: OPENFOAM_HISTORY_DEFAULT_PAGE_LINES,
    totalBytes: OPENFOAM_HISTORY_MAX_TOTAL_BYTES,
    recordBytes: 1024 * 1024,
    lineBytes: 1024 * 1024
};

interface AttemptRecord {
    version?: unknown;
    ownerPid?: unknown;
    ownerStartedAt?: unknown;
    remote?: unknown;
    templateId?: unknown;
    solver?: unknown;
    status?: unknown;
    result?: { logFile?: unknown } | undefined;
}

interface ResolvedAttempt {
    directory: string;
    record?: AttemptRecord;
    status?: string;
    running: boolean;
    timeUnit: OpenFOAMHistoryTimeUnit;
    findings: FfnFinding[];
}

interface OwnedFile {
    file?: string;
    escaped?: boolean;
}

interface PageRead {
    lines: string[];
    nextOffset: number;
    partialLine: boolean;
    skippedLine: boolean;
    endedWithoutNewline: boolean;
    size: number;
}

function finding(severity: FfnFinding['severity'], code: string, message: string): FfnFinding {
    return { severity, code, message };
}

function clamp(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.max(minimum, Math.min(maximum, Math.floor(value)));
}

/** Resolve one direct, real attempt directory beneath the run store. */
function ownedAttemptDirectory(root: string, runId: string): string {
    if (!isOpenFOAMRunId(runId)) {
        throw new Error('Select a saved attempt.');
    }
    const candidate = path.join(root, runId);
    const entry = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (entry === undefined || !entry.isDirectory() || entry.isSymbolicLink()) {
        throw new Error('The selected saved attempt is unavailable.');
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
        throw new Error('The selected saved attempt is outside the project run store.');
    }
    return actual;
}

/** Resolve a regular file inside one attempt; report an escaping symlink. */
function ownedFile(directory: string, relative: string): OwnedFile {
    const candidate = path.resolve(directory, relative);
    const lexical = path.relative(directory, candidate);
    if (!lexical || lexical === '..' || lexical.startsWith('..' + path.sep) || path.isAbsolute(lexical)) {
        return { escaped: true };
    }
    let entry: fs.Stats;
    try {
        entry = fs.lstatSync(candidate);
    } catch {
        return {};
    }
    if (entry.isSymbolicLink()) {
        try {
            const actual = fs.realpathSync(candidate);
            const inside = path.relative(directory, actual);
            if (!inside || inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)) {
                return { escaped: true };
            }
        } catch {
            return {};
        }
        return {};
    }
    if (!entry.isFile()) {
        return {};
    }
    let actual: string;
    try {
        actual = fs.realpathSync(candidate);
    } catch {
        return {};
    }
    const inside = path.relative(directory, actual);
    if (!inside || inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)) {
        return { escaped: true };
    }
    return { file: actual };
}

function readRecord(directory: string, limits: OpenFOAMHistoryStoreLimits, findings: FfnFinding[]): AttemptRecord | undefined {
    const resolved = ownedFile(directory, 'run.json');
    if (resolved.file === undefined) {
        if (resolved.escaped) {
            findings.push(finding('warning', 'openfoam.run-history-record', 'The run record escapes the saved attempt.'));
        }
        return undefined;
    }
    try {
        if (fs.statSync(resolved.file).size > limits.recordBytes) {
            findings.push(finding('warning', 'openfoam.run-history-record', 'The run record is too large to read.'));
            return undefined;
        }
        const payload: unknown = JSON.parse(fs.readFileSync(resolved.file, 'utf8'));
        if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
            findings.push(finding('warning', 'openfoam.run-history-record', 'The run record is not an object.'));
            return undefined;
        }
        const record = payload as AttemptRecord;
        if (record.version !== 1) {
            findings.push(finding('warning', 'openfoam.run-history-record', 'The run record version is unsupported; reading its log.'));
        }
        return record;
    } catch (error) {
        findings.push(finding('warning', 'openfoam.run-history-record', `The run record could not be read: ${String(error)}`));
        return undefined;
    }
}

function snapshotUnit(directory: string, limits: OpenFOAMHistoryStoreLimits): OpenFOAMHistoryTimeUnit | undefined {
    const resolved = ownedFile(directory, 'input.json');
    if (resolved.file === undefined) {
        return undefined;
    }
    try {
        if (fs.statSync(resolved.file).size > limits.recordBytes) {
            return undefined;
        }
        const document = JSON.parse(fs.readFileSync(resolved.file, 'utf8')) as {
            state?: { templateId?: unknown; solver?: unknown; kind?: unknown };
            templateId?: unknown;
            solver?: unknown;
            kind?: unknown;
        };
        const state = document.state ?? document;
        if (state === null || typeof state !== 'object') {
            return undefined;
        }
        if (state.kind === 'custom') {
            return 's';
        }
        return state.templateId === 'generic-pwr' || state.solver === 'OFFBEAT' ? 'h' : undefined;
    } catch {
        return undefined;
    }
}

function attemptTimeUnit(
    record: AttemptRecord | undefined,
    directory: string,
    limits: OpenFOAMHistoryStoreLimits,
    requested: OpenFOAMHistoryTimeUnit | undefined
): OpenFOAMHistoryTimeUnit {
    if (record?.templateId === 'custom') {
        return 's';
    }
    if (record?.templateId === 'generic-pwr' || record?.solver === 'OFFBEAT') {
        return 'h';
    }
    const fromSnapshot = snapshotUnit(directory, limits);
    if (fromSnapshot !== undefined) {
        return fromSnapshot;
    }
    return requested === 'h' ? 'h' : 's';
}

function customLogName(solver: unknown): string {
    return solver === 'buoyantPimpleFoam' || solver === 'chtMultiRegionFoam' ? `log.${solver}` : 'log.icoFoam';
}

function logCandidates(record: AttemptRecord | undefined): string[] {
    const names: string[] = [];
    const logFile =
        record?.result !== undefined &&
        record.result !== null &&
        typeof record.result === 'object' &&
        typeof record.result.logFile === 'string'
            ? record.result.logFile
            : undefined;
    if (logFile !== undefined && logFile.length > 0 && !path.isAbsolute(logFile)) {
        names.push(logFile);
    }
    if (record?.templateId === 'custom') {
        names.push(customLogName(record.solver));
    } else if (record?.templateId === 'generic-pwr' || record?.solver === 'OFFBEAT') {
        names.push('log.offbeat');
    } else if (typeof record?.templateId === 'string') {
        names.push('log.GeN-Foam');
    }
    names.push(
        'log.offbeat',
        'log.GeN-Foam',
        'log.icoFoam',
        'log.buoyantPimpleFoam',
        'log.chtMultiRegionFoam',
        'log.simpleFoam',
        'log.pimpleFoam'
    );
    const seen = new Set<string>();
    return names.filter((name) => {
        if (name.length === 0 || seen.has(name)) {
            return false;
        }
        seen.add(name);
        return true;
    });
}

function ownerIsAlive(pid: unknown, startedAt?: unknown): boolean {
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 1) {
        return false;
    }
    // A recorded start marker that no longer matches means the pid was reused
    // by an unrelated process; legacy records without one keep pid-only rules.
    if (typeof startedAt === 'string' && startedAt.length > 0) {
        const marker = processStartMarker(pid);
        if (marker !== undefined && marker !== startedAt) {
            return false;
        }
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

function attemptRunning(record: AttemptRecord | undefined): boolean {
    if (record?.status !== 'running') {
        return false;
    }
    return record.remote !== undefined || ownerIsAlive(record.ownerPid, record.ownerStartedAt);
}

function resolveAttempt(projectFile: string, request: OpenFOAMHistoryReadRequest, limits: OpenFOAMHistoryStoreLimits): ResolvedAttempt {
    const root = runsDirectory(projectFile);
    const directory = ownedAttemptDirectory(root, request.runId);
    const findings: FfnFinding[] = [];
    let record = readRecord(directory, limits, findings);
    if (record !== undefined && record.version !== 1) {
        record = { ...record, version: 1 };
    }
    const timeUnit = attemptTimeUnit(record, directory, limits, request.timeUnit);
    const status = typeof record?.status === 'string' ? record.status : undefined;
    return { directory, record, status, running: attemptRunning(record), timeUnit, findings };
}

function escapeToRelative(directory: string, file: string): string {
    return path.relative(directory, file).split(path.sep).join('/');
}

/**
 * Read one bounded page from a regular, owned log.
 *
 * Complete lines are decoded; a trailing partial line is left for the next
 * page unless the file ended. A line larger than `lineBytes` is skipped with
 * explicit coverage instead of being retained.
 */
function readPage(file: string, offset: number, limits: OpenFOAMHistoryStoreLimits, allowFinalLine: boolean): PageRead {
    const fd = fs.openSync(file, 'r');
    try {
        const size = fs.fstatSync(fd).size;
        const start = Math.max(0, Math.min(offset, size));
        let position = start;
        let consumed = 0;
        let pending = '';
        let lineStart = start;
        let lines: string[] = [];
        let skippingLine = false;
        let skippedLine = false;
        let partialLine = false;
        let endedWithoutNewline = false;
        const chunkSize = 64 * 1024;
        while (position < size && lines.length < limits.pageLines) {
            const overBudget = consumed >= limits.pageBytes;
            const completingLine = pending.length > 0 || skippingLine;
            if (overBudget && !completingLine) {
                break;
            }
            const finishingOverrun = overBudget && completingLine;
            const pendingBytes = Buffer.byteLength(pending, 'utf8');
            const length = completingLine
                ? Math.min(chunkSize, Math.max(1, limits.lineBytes - pendingBytes), size - position)
                : Math.min(chunkSize, Math.max(1, limits.pageBytes - consumed), size - position);
            const buffer = Buffer.alloc(length);
            const read = fs.readSync(fd, buffer, 0, length, position);
            if (read <= 0) {
                break;
            }
            const chunkStart = position;
            position += read;
            consumed += read;
            let startIndex = 0;
            if (skippingLine) {
                const newline = buffer.indexOf(10);
                if (newline < 0) {
                    continue;
                }
                startIndex = newline + 1;
                lineStart = chunkStart + startIndex;
                skippingLine = false;
                if (finishingOverrun) {
                    position = lineStart;
                    consumed = position - start;
                    break;
                }
            }
            let segmentStart = startIndex;
            let cutAt = -1;
            for (let index = startIndex; index < read; index++) {
                if (buffer[index] !== 10) {
                    continue;
                }
                pending += buffer.slice(segmentStart, index).toString('utf8');
                lines.push(pending.endsWith('\r') ? pending.slice(0, -1) : pending);
                pending = '';
                lineStart = chunkStart + index + 1;
                segmentStart = index + 1;
                if (lines.length >= limits.pageLines || finishingOverrun) {
                    cutAt = lineStart;
                    break;
                }
            }
            if (cutAt >= 0) {
                position = cutAt;
                consumed = position - start;
                break;
            }
            pending += buffer.slice(segmentStart, read).toString('utf8');
            if (Buffer.byteLength(pending, 'utf8') > limits.lineBytes) {
                skippingLine = true;
                skippedLine = true;
                pending = '';
            }
        }
        if (position >= size) {
            if (pending.length > 0) {
                if (allowFinalLine) {
                    lines.push(pending.endsWith('\r') ? pending.slice(0, -1) : pending);
                    endedWithoutNewline = true;
                    pending = '';
                } else {
                    position = lineStart;
                    consumed = Math.max(0, position - start);
                    partialLine = true;
                }
            }
        } else if (pending.length > 0) {
            position = lineStart;
            consumed = Math.max(0, position - start);
            partialLine = true;
        }
        return { lines, nextOffset: position, partialLine, skippedLine, endedWithoutNewline, size };
    } finally {
        fs.closeSync(fd);
    }
}

function coverageFor(
    page: PageRead,
    done: boolean,
    growing: boolean,
    limits: OpenFOAMHistoryStoreLimits,
    linesParsed: number,
    seriesLimited: boolean
): OpenFOAMHistoryCoverage {
    let reason: OpenFOAMHistoryCoverageReason | undefined;
    let detail: string | undefined;
    if (page.skippedLine) {
        reason = 'line-too-long';
        detail = 'A log line larger than the reader limit was skipped.';
    } else if (page.partialLine) {
        reason = 'partial-line';
        detail = 'The trailing log line is not complete yet.';
    } else if (!done) {
        if (page.nextOffset >= limits.totalBytes) {
            reason = 'byte-limit';
            detail = 'The history reader stopped at its configured byte limit.';
        } else {
            reason = 'more-available';
            detail = 'More log remains to read.';
        }
    } else if (growing) {
        reason = 'partial-line';
        detail = 'The solver may still append to this log.';
    } else if (seriesLimited) {
        reason = 'series-limit';
        detail = 'Some series were omitted at the series limit.';
    } else if (linesParsed === 0 && page.size > 0 && page.nextOffset === 0) {
        reason = 'no-samples';
        detail = 'No complete solver lines were parsed from this page.';
    }
    return {
        state: reason === undefined ? 'complete' : 'incomplete',
        ...(reason === undefined ? {} : { reason }),
        ...(detail === undefined ? {} : { detail }),
        bytesRead: page.nextOffset,
        bytesTotal: page.size,
        ...(page.partialLine ? { partialLine: true } : {}),
        ...(growing ? { growing: true } : {})
    };
}

function failedResult(
    request: OpenFOAMHistoryReadRequest,
    timeUnit: OpenFOAMHistoryTimeUnit,
    coverage: OpenFOAMHistoryCoverage,
    findings: FfnFinding[]
): OpenFOAMHistoryReadResult {
    return {
        success: false,
        findings,
        runId: request.runId,
        timeUnit,
        series: [],
        coverage,
        nextOffset: 0,
        size: 0,
        done: true,
        context: createHistoryParserContext(timeUnit)
    };
}

/**
 * Read one page of residual and Courant history from an owned attempt log.
 *
 * The request carries the previous `offset` and `context`; the result returns
 * both for the next page. Only the selected attempt's own `case/` log can be
 * read, and every failure returns a typed finding instead of throwing.
 */
export function readRunHistory(
    request: OpenFOAMHistoryReadRequest,
    overrides: Partial<OpenFOAMHistoryStoreLimits> = {}
): OpenFOAMHistoryReadResult {
    const limits: OpenFOAMHistoryStoreLimits = { ...OPENFOAM_HISTORY_STORE_LIMITS, ...overrides };
    limits.pageBytes = clamp(limits.pageBytes, OPENFOAM_HISTORY_DEFAULT_PAGE_BYTES, 8, OPENFOAM_HISTORY_MAX_PAGE_BYTES);
    limits.pageLines = clamp(limits.pageLines, OPENFOAM_HISTORY_DEFAULT_PAGE_LINES, 1, OPENFOAM_HISTORY_MAX_PAGE_LINES);
    limits.totalBytes = Math.max(limits.pageBytes, Math.floor(limits.totalBytes));
    limits.recordBytes = Math.max(1024, Math.floor(limits.recordBytes));
    limits.lineBytes = Math.max(limits.pageBytes, Math.floor(limits.lineBytes));

    let resolved: ResolvedAttempt;
    try {
        resolved = resolveAttempt(request.projectFile, request, limits);
    } catch (error) {
        return failedResult(request, request.timeUnit === 'h' ? 'h' : 's', emptyHistoryCoverage('log-missing', String(error)), [
            finding('error', 'openfoam.run-history-project', String(error))
        ]);
    }
    const findings = [...resolved.findings];
    let log: OwnedFile | undefined;
    try {
        for (const candidate of logCandidates(resolved.record)) {
            const relative =
                candidate.startsWith('case' + path.sep) || candidate.startsWith('case/') ? candidate : path.join('case', candidate);
            log = ownedFile(resolved.directory, relative);
            if (log.file !== undefined || log.escaped) {
                break;
            }
            if (!candidate.startsWith('case')) {
                log = ownedFile(resolved.directory, candidate);
                if (log.file !== undefined || log.escaped) {
                    break;
                }
            }
        }
    } catch (error) {
        return failedResult(request, resolved.timeUnit, emptyHistoryCoverage('log-unreadable', String(error)), [
            ...findings,
            finding('error', 'openfoam.run-history-log-unreadable', `The attempt log could not be resolved: ${String(error)}`)
        ]);
    }
    if (log?.escaped) {
        return failedResult(
            request,
            resolved.timeUnit,
            emptyHistoryCoverage('log-unreadable', 'The attempt log resolves outside the saved attempt.'),
            [...findings, finding('error', 'openfoam.run-history-log-escape', 'The attempt log resolves outside the saved attempt.')]
        );
    }
    if (log?.file === undefined) {
        return failedResult(request, resolved.timeUnit, emptyHistoryCoverage('log-missing', 'The attempt has no readable solver log.'), [
            ...findings,
            finding('error', 'openfoam.run-history-log-missing', 'The attempt has no readable solver log.')
        ]);
    }
    const logName = escapeToRelative(resolved.directory, log.file);
    let size = 0;
    try {
        size = fs.statSync(log.file).size;
    } catch (error) {
        return failedResult(request, resolved.timeUnit, emptyHistoryCoverage('log-unreadable', String(error)), [
            ...findings,
            finding('error', 'openfoam.run-history-log-unreadable', `The attempt log could not be read: ${String(error)}`)
        ]);
    }
    const requestedOffset = typeof request.offset === 'number' && Number.isFinite(request.offset) ? Math.floor(request.offset) : 0;
    const offset = Math.max(0, Math.min(requestedOffset, size));
    if (requestedOffset > size) {
        findings.push(
            finding('warning', 'openfoam.run-history-log-changed', 'The log is shorter than the previous cursor; reading it again.')
        );
    }
    if (offset > 0 && offset >= limits.totalBytes && offset < size) {
        const context = normalizeHistoryParserContext(request.context, resolved.timeUnit);
        return {
            success: true,
            findings,
            runId: request.runId,
            logName,
            timeUnit: resolved.timeUnit,
            series: [],
            coverage: {
                state: 'incomplete',
                reason: 'byte-limit',
                detail: 'The history reader stopped at its configured byte limit.',
                bytesRead: offset,
                bytesTotal: size
            },
            nextOffset: offset,
            size,
            done: true,
            context
        };
    }
    let page: PageRead;
    const growing = resolved.running;
    try {
        page = readPage(log.file, offset, limits, !growing);
    } catch (error) {
        return failedResult(request, resolved.timeUnit, emptyHistoryCoverage('log-unreadable', String(error)), [
            ...findings,
            finding('error', 'openfoam.run-history-log-unreadable', `The attempt log could not be read: ${String(error)}`)
        ]);
    }
    const done = page.nextOffset >= page.size;
    const context = normalizeHistoryParserContext(request.context, resolved.timeUnit);
    const previousLines = context.lines;
    const parsed = parseHistoryLines(context, page.lines, { runId: request.runId });
    parsed.context.timeUnit = resolved.timeUnit;
    for (const entry of parsed.series) {
        entry.series.timeUnit = resolved.timeUnit;
        for (const sample of entry.samples) {
            sample.timeUnit = resolved.timeUnit;
        }
    }
    let series = parsed.series;
    let seriesLimited = false;
    if (series.length > OPENFOAM_HISTORY_MAX_SERIES) {
        series = series.slice(0, OPENFOAM_HISTORY_MAX_SERIES);
        seriesLimited = true;
    }
    const coverage = coverageFor(page, done, growing, limits, page.lines.length, seriesLimited);
    if (seriesLimited) {
        coverage.state = 'incomplete';
        coverage.reason = 'series-limit';
        coverage.detail = 'Some series were omitted at the series limit.';
    }
    if (page.lines.length > 0) {
        coverage.firstLine = previousLines + 1;
        coverage.lastLine = previousLines + page.lines.length;
    }
    coverage.bytesRead = page.nextOffset;
    coverage.bytesTotal = page.size;
    if (page.endedWithoutNewline && !growing) {
        coverage.detail = [coverage.detail, 'The log does not end with a newline.'].filter(Boolean).join(' ');
    }
    if (done && !growing && parsed.context.pending !== undefined) {
        coverage.state = 'incomplete';
        coverage.reason = 'partial-line';
        coverage.detail = 'The final residual line is incomplete.';
    }
    return {
        success: true,
        findings,
        runId: request.runId,
        logName,
        timeUnit: resolved.timeUnit,
        series,
        coverage,
        nextOffset: page.nextOffset,
        size: page.size,
        done,
        context: parsed.context
    };
}
