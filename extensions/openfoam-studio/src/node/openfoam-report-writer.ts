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
 * Atomic storage for self-contained engineering reports.
 *
 * One report is a fixed pair of files inside an owned attempt or sweep
 * directory: `engineering-report.html` and `engineering-report.json`. The pair
 * is validated before anything is written, each file is staged in the same
 * directory and renamed into place with 0600 permissions, and unrelated files
 * are never touched. A stale report remains readable until a later export
 * atomically replaces it; its JSON carries the schema version used at export.
 *
 * @module openfoam-studio/node
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isPortableRelativePath, OPENFOAM_ENGINEERING_REPORT_VERSION } from '../common/openfoam-benchmark';
import type { OpenFOAMEngineeringReportWriteRequest, OpenFOAMEngineeringReportWriteResult } from '../common/openfoam-benchmark';
import { isOpenFOAMRunId } from '../common/openfoam-results';
import type { FfnFinding } from '../common/openfoam-studio-protocol';
import { runsDirectory } from './openfoam-run-store';
import { sweepReportDirectory } from './openfoam-sweep-store';

/** Fixed report file names inside the owning directory. */
export const OPENFOAM_REPORT_FILES = { html: 'engineering-report.html', json: 'engineering-report.json' } as const;

/** Maximum accepted HTML size, in characters. */
export const OPENFOAM_REPORT_MAX_HTML_CHARS = 8_000_000;

/** Maximum accepted JSON size, in characters. */
export const OPENFOAM_REPORT_MAX_JSON_CHARS = 8_000_000;

/** Request to export one report beside an attempt or sweep. */
export type WriteEngineeringReportRequest = OpenFOAMEngineeringReportWriteRequest;

/** Result of a report export. */
export type WriteEngineeringReportResult = OpenFOAMEngineeringReportWriteResult;

/** Request to reopen one stored report. */
export interface ReadEngineeringReportRequest {
    projectFile: string;
    runId?: string;
    sweepId?: string;
}

/** Stored report contents. */
export interface ReadEngineeringReportResult {
    success: boolean;
    findings: FfnFinding[];
    json?: string;
    htmlPath?: string;
    jsonPath?: string;
}

function reportFinding(code: string, error: unknown): FfnFinding {
    return {
        severity: 'error',
        code: 'openfoam.' + code,
        message: error instanceof Error ? error.message : String(error)
    };
}

function regularFile(directory: string, name: string): string {
    const candidate = path.join(directory, name);
    let entry: fs.Stats;
    try {
        entry = fs.lstatSync(candidate);
    } catch {
        throw new Error('The owned ' + name + ' file is unavailable.');
    }
    if (!entry.isFile() || entry.isSymbolicLink()) {
        throw new Error('The owned ' + name + ' file is not a regular file.');
    }
    const actual = fs.realpathSync(candidate);
    const relative = path.relative(directory, actual);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        throw new Error('The owned ' + name + ' file resolves outside its directory.');
    }
    return actual;
}

function ownedRunDirectory(projectFile: string, runId: string | undefined): string {
    if (!isOpenFOAMRunId(runId)) {
        throw new Error('Choose a saved attempt for the report.');
    }
    const root = runsDirectory(projectFile);
    let rootInfo: fs.Stats;
    try {
        rootInfo = fs.lstatSync(root);
    } catch {
        throw new Error('The project has no saved attempt store.');
    }
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
        throw new Error('The project run store is not a directory.');
    }
    const candidate = path.join(root, runId);
    let entry: fs.Stats;
    try {
        entry = fs.lstatSync(candidate);
    } catch {
        throw new Error('The selected saved attempt is unavailable.');
    }
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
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
    regularFile(actual, 'input.json');
    regularFile(actual, 'run.json');
    return actual;
}

function ownedSweepDirectory(projectFile: string, sweepId: string | undefined): string {
    if (typeof sweepId !== 'string') {
        throw new Error('Choose a saved sweep for the report.');
    }
    const directory = sweepReportDirectory(projectFile, sweepId);
    const root = path.join(runsDirectory(projectFile), '.sweeps');
    const actual = fs.realpathSync(directory);
    const relative = path.relative(fs.realpathSync(root), actual);
    if (
        !relative ||
        relative === '..' ||
        relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative) ||
        relative.includes(path.sep)
    ) {
        throw new Error('The selected sweep is outside the project sweep store.');
    }
    return actual;
}

/** Resolve the owning directory without reading or writing report files. */
export function engineeringReportDirectory(request: ReadEngineeringReportRequest): string {
    const hasRun = request.runId !== undefined;
    const hasSweep = request.sweepId !== undefined;
    if (hasRun === hasSweep) {
        throw new Error('Export a report from exactly one saved attempt or study.');
    }
    return hasSweep ? ownedSweepDirectory(request.projectFile, request.sweepId) : ownedRunDirectory(request.projectFile, request.runId);
}

function validHtml(html: string): string | undefined {
    if (typeof html !== 'string' || html.length === 0) {
        return 'The report HTML is empty.';
    }
    if (html.length > OPENFOAM_REPORT_MAX_HTML_CHARS) {
        return 'The report HTML exceeds the export size limit.';
    }
    if (!/^<!doctype html>/i.test(html.trimStart())) {
        return 'The report HTML must be a complete document.';
    }
    if (
        /<(?:script|iframe|object|embed|link)\b/i.test(html) ||
        /\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(html) ||
        /@import|url\(\s*["']?https?:/i.test(html)
    ) {
        return 'The report HTML must not contain scripts, frames, remote assets, or external styles.';
    }
    return undefined;
}

function validJson(json: string): string | undefined {
    if (typeof json !== 'string' || json.length === 0) {
        return 'The report JSON is empty.';
    }
    if (json.length > OPENFOAM_REPORT_MAX_JSON_CHARS) {
        return 'The report JSON exceeds the export size limit.';
    }
    let payload: unknown;
    try {
        payload = JSON.parse(json);
    } catch {
        return 'The report JSON is not valid JSON.';
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        return 'The report JSON must be one evidence object.';
    }
    const record = payload as Record<string, unknown>;
    if (
        typeof record.version !== 'number' ||
        !Number.isInteger(record.version) ||
        record.version < 1 ||
        record.version > OPENFOAM_ENGINEERING_REPORT_VERSION ||
        typeof record.title !== 'string' ||
        typeof record.exportedAt !== 'string'
    ) {
        return 'The report JSON does not carry a supported evidence version, title, and export time.';
    }
    return undefined;
}

function targetFile(directory: string, name: string): string {
    const target = path.join(directory, name);
    if (path.dirname(target) !== directory) {
        throw new Error('The report target is outside the owning directory.');
    }
    const info = fs.lstatSync(target, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.isSymbolicLink())) {
        throw new Error('The report artifact path is not a regular file.');
    }
    return target;
}

/**
 * Write the HTML and JSON report pair atomically inside one owned directory.
 *
 * Each artifact uses a same-directory temporary file and rename, so a reader
 * never observes a partially written file. The pair is not a cross-file
 * transaction: if the second rename fails the first artifact is new and the
 * call reports failure. Both inputs are validated first, including the
 * self-contained HTML constraints.
 */
export function writeEngineeringReport(request: WriteEngineeringReportRequest): WriteEngineeringReportResult {
    const findings: FfnFinding[] = [];
    try {
        const directory = engineeringReportDirectory(request);
        const htmlProblem = validHtml(request.html);
        if (htmlProblem) {
            throw new Error(htmlProblem);
        }
        const jsonProblem = validJson(request.json);
        if (jsonProblem) {
            throw new Error(jsonProblem);
        }
        const htmlPath = targetFile(directory, OPENFOAM_REPORT_FILES.html);
        const jsonPath = targetFile(directory, OPENFOAM_REPORT_FILES.json);
        const staging = [
            { target: htmlPath, temp: path.join(directory, '.report-' + randomUUID() + '.html.tmp'), content: request.html },
            { target: jsonPath, temp: path.join(directory, '.report-' + randomUUID() + '.json.tmp'), content: request.json }
        ];
        try {
            for (const entry of staging) {
                fs.writeFileSync(entry.temp, entry.content, { mode: 0o600, flag: 'wx' });
            }
            for (const entry of staging) {
                fs.renameSync(entry.temp, entry.target);
            }
        } finally {
            for (const entry of staging) {
                fs.rmSync(entry.temp, { force: true });
            }
        }
        return {
            success: true,
            findings,
            htmlPath,
            jsonPath,
            relative: { html: OPENFOAM_REPORT_FILES.html, json: OPENFOAM_REPORT_FILES.json }
        };
    } catch (error) {
        findings.push(reportFinding('report-export-failed', error));
        return { success: false, findings };
    }
}

/**
 * Reopen the recorded evidence from one stored report.
 *
 * The JSON is returned as stored; older reports stay readable because readers
 * inspect the version field instead of rewriting the file. A missing or
 * non-regular pair returns explicit findings rather than a partial payload.
 */
export function readEngineeringReport(request: ReadEngineeringReportRequest): ReadEngineeringReportResult {
    const findings: FfnFinding[] = [];
    try {
        const directory = engineeringReportDirectory(request);
        const jsonPath = regularFile(directory, OPENFOAM_REPORT_FILES.json);
        const info = fs.lstatSync(jsonPath);
        if (info.size > OPENFOAM_REPORT_MAX_JSON_CHARS) {
            throw new Error('The stored report JSON is too large to reopen.');
        }
        const json = fs.readFileSync(jsonPath, 'utf8');
        const problem = validJson(json);
        if (problem) {
            throw new Error(problem);
        }
        return { success: true, findings, json, htmlPath: path.join(directory, OPENFOAM_REPORT_FILES.html), jsonPath };
    } catch (error) {
        findings.push(reportFinding('report-read-failed', error));
        return { success: false, findings };
    }
}

/** True when the payload path fields are all portable relative references. */
export function portableEvidencePaths(paths: readonly string[]): boolean {
    return paths.every(isPortableRelativePath);
}
