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
 * Managed copy of an imported external OpenFOAM case.
 *
 * The source project keeps its read-only external shape. The destination is a
 * new directory containing a `case/` snapshot and one `.nuke-openfoam`
 * project that carries the additive ownership record. All paths are
 * canonicalized here; the browser never resolves a source or destination
 * path.
 *
 * @module openfoam-studio/node
 */

import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    isOpenFOAMCaseCopyRecord,
    isOpenFOAMCaseRelativePath,
    OPENFOAM_CASE_COPY_CASE_ROOT,
    OPENFOAM_CASE_COPY_FEATURE,
    OPENFOAM_CASE_COPY_RECORD_VERSION,
    OPENFOAM_CASE_COPY_SUPPORTED_FILE,
    type OpenFOAMCaseCopyInput,
    type OpenFOAMCaseCopyPreviewRequest,
    type OpenFOAMCaseCopyPreviewResult,
    type OpenFOAMCaseCopyRecord,
    type OpenFOAMCaseCopyRequest,
    type OpenFOAMCaseCopyResult,
    type OpenFOAMCaseCopySkipped,
    type OpenFOAMCaseCopySkipReason
} from '../common/openfoam-case-copy';
import type { OpenFOAMExternalCase, OpenFOAMProjectState } from '../common/openfoam-custom-state';
import { isCustomProject } from '../common/openfoam-custom-state';
import { OPENFOAM_PROJECT_SUFFIX, OPENFOAM_STATE_SCHEMA_VERSION, type OpenFOAMFinding } from '../common/openfoam-state-schema';
import { savedProjectState } from './openfoam-run-store';

/** Source roots copied for a supported serial case. */
export const OPENFOAM_CASE_COPY_INPUT_ROOTS = ['system', 'constant', '0'] as const;

/** Directories that are never part of the supported copied input set. */
const SIBLING_STORE_SUFFIXES = ['.runs', '.builds', '.sweeps', '.fields'];

/** Largest text file scanned for local includes. */
const INCLUDE_SCAN_BYTES = 1024 * 1024;

/** Optional failure-injection seam used by the interrupted-copy tests. */
export interface OpenFOAMCaseCopyOptions {
    /** Called after staging is verified and before the destination is claimed. */
    beforePublish?: (staging: string) => void;
}

interface ResolvedSource {
    projectFile: string;
    projectDirectory: string;
    sourceRoot: string;
    sourceName: string;
    sourceReference: string;
}

interface ResolvedDestination {
    parent: string;
    target: string;
    projectName: string;
}

interface CollectedInputs {
    inputs: OpenFOAMCaseCopyInput[];
    sources: Map<string, string>;
    skipped: OpenFOAMCaseCopySkipped[];
    findings: OpenFOAMFinding[];
    copiedBytes: number;
    sourceDigest: string;
    manifestDigest: string;
}

class CopyBlocked extends Error {}

function finding(
    severity: OpenFOAMFinding['severity'],
    code: string,
    message: string,
    target?: string,
    suggestion?: string
): OpenFOAMFinding {
    return {
        severity,
        code,
        message,
        ...(target === undefined ? {} : { path: target }),
        ...(suggestion === undefined ? {} : { suggestion })
    };
}

function sha256(value: Buffer | string): string {
    return createHash('sha256').update(value).digest('hex');
}

function hashFile(file: string): string {
    return sha256(fs.readFileSync(file));
}

function isWithin(parent: string, candidate: string): boolean {
    const relative = path.relative(parent, candidate);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function isNumericDirectory(name: string): boolean {
    return /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(name);
}

function isTextCandidate(file: string, size: number): boolean {
    if (size <= 0 || size > INCLUDE_SCAN_BYTES) {
        return false;
    }
    let handle: number | undefined;
    try {
        handle = fs.openSync(file, 'r');
        const probe = Buffer.alloc(Math.min(size, 4096));
        fs.readSync(handle, probe, 0, probe.length, 0);
        return !probe.includes(0);
    } catch {
        return false;
    } finally {
        if (handle !== undefined) {
            fs.closeSync(handle);
        }
    }
}

function resolveSource(request: OpenFOAMCaseCopyPreviewRequest): ResolvedSource {
    const projectFile = fs.realpathSync(request.projectFile);
    if (!projectFile.toLowerCase().endsWith(OPENFOAM_PROJECT_SUFFIX)) {
        throw new CopyBlocked('Select a saved .nuke-openfoam project.');
    }
    const state = savedProjectState(projectFile);
    if (!isCustomProject(state) || state.kind !== 'external' || !state.source?.trim()) {
        throw new CopyBlocked('Select a saved external OpenFOAM case reference.');
    }
    if (state.editableCopy !== undefined) {
        throw new CopyBlocked('This project already owns an editable copy. Open the copied project instead.');
    }
    const requested = path.resolve(path.dirname(projectFile), state.source);
    let resolved: string;
    try {
        resolved = fs.realpathSync(requested);
    } catch {
        throw new CopyBlocked('The external case source is unavailable. Choose the case folder again.');
    }
    const stat = fs.statSync(resolved);
    let sourceRoot: string;
    if (stat.isDirectory()) {
        sourceRoot = resolved;
    } else if (stat.isFile() && path.extname(resolved).toLowerCase() === '.foam') {
        sourceRoot = path.dirname(resolved);
    } else {
        throw new CopyBlocked('Choose an OpenFOAM case folder or a .foam marker.');
    }
    if (!fs.statSync(sourceRoot).isDirectory()) {
        throw new CopyBlocked('The external case source is not a directory.');
    }
    const displayName = (state.metadata?.name ?? '')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .trim()
        .slice(0, 200);
    return {
        projectFile,
        projectDirectory: path.dirname(projectFile),
        sourceRoot,
        sourceName: displayName || path.basename(sourceRoot),
        sourceReference: state.source
    };
}

function resolveDestination(request: OpenFOAMCaseCopyPreviewRequest): ResolvedDestination {
    if (typeof request.destination !== 'string' || request.destination.trim().length === 0) {
        throw new CopyBlocked('Choose a new destination folder for the editable copy.');
    }
    if (request.destination.includes('\0')) {
        throw new CopyBlocked('The destination path contains an invalid character.');
    }
    const absolute = path.resolve(request.destination.trim());
    const base = path.basename(absolute);
    if (!base || base === '.' || base === '..' || base.startsWith('.') || base.length > 200) {
        throw new CopyBlocked('Choose a new destination folder with a plain name.');
    }
    if (base.toLowerCase().endsWith(OPENFOAM_PROJECT_SUFFIX)) {
        throw new CopyBlocked('Choose a destination folder, not a project file.');
    }
    let parent: string;
    try {
        parent = fs.realpathSync(path.dirname(absolute));
    } catch {
        throw new CopyBlocked('The destination parent folder does not exist.');
    }
    if (!fs.statSync(parent).isDirectory()) {
        throw new CopyBlocked('The destination parent must be a folder.');
    }
    const target = path.join(parent, base);
    try {
        fs.lstatSync(target);
        throw new CopyBlocked('The destination already exists. Choose a new folder.');
    } catch (error) {
        if (error instanceof CopyBlocked) {
            throw error;
        }
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new CopyBlocked('The destination cannot be inspected.');
        }
    }
    return { parent, target, projectName: base + OPENFOAM_PROJECT_SUFFIX };
}

function rejectOverlap(source: ResolvedSource, destination: ResolvedDestination): void {
    if (isWithin(source.sourceRoot, destination.target) || isWithin(destination.target, source.sourceRoot)) {
        throw new CopyBlocked('The destination must be separate from the source case.');
    }
    const stem = source.projectFile.slice(0, -OPENFOAM_PROJECT_SUFFIX.length);
    for (const suffix of SIBLING_STORE_SUFFIXES) {
        const store = stem + suffix;
        if (isWithin(store, destination.target) || isWithin(destination.target, store)) {
            throw new CopyBlocked('The destination must be separate from the project run and build stores.');
        }
    }
}

function skippedRow(rows: OpenFOAMCaseCopySkipped[], pathValue: string, reason: OpenFOAMCaseCopySkipReason, detail?: string): void {
    if (rows.length >= OPENFOAM_CASE_COPY_FEATURE.maxSkippedRows) {
        if (!rows.some((row) => row.reason === 'limit')) {
            rows.push({ path: pathValue, reason: 'limit', detail: 'Additional skipped entries are omitted.' });
        }
        return;
    }
    rows.push({ path: pathValue, reason, ...(detail === undefined ? {} : { detail: detail.slice(0, 500) }) });
}

function collectInputs(source: ResolvedSource): CollectedInputs {
    const included = new Map<string, { absolute: string; size: number }>();
    const skipped: OpenFOAMCaseCopySkipped[] = [];
    const findings: OpenFOAMFinding[] = [];
    let copiedBytes = 0;

    const add = (relative: string, absolute: string): void => {
        if (included.has(relative)) {
            return;
        }
        const stat = fs.lstatSync(absolute);
        if (stat.isSymbolicLink() || !stat.isFile()) {
            skippedRow(skipped, relative, 'unsupported-type', 'Only regular in-tree files are copied.');
            findings.push(
                finding('warning', 'openfoam.copy-input-unsupported', `${relative} is not a regular file and was not copied.`, relative)
            );
            return;
        }
        if (included.size >= OPENFOAM_CASE_COPY_FEATURE.maxInputs) {
            throw new CopyBlocked(`The case has more than ${OPENFOAM_CASE_COPY_FEATURE.maxInputs} supported input files.`);
        }
        if (copiedBytes + stat.size > OPENFOAM_CASE_COPY_FEATURE.maxCopiedBytes) {
            throw new CopyBlocked('The supported case inputs exceed the copy size limit.');
        }
        included.set(relative, { absolute, size: stat.size });
        copiedBytes += stat.size;
    };

    const addDiscovered = (relative: string, absolute: string, size: number): boolean => {
        if (included.has(relative)) {
            return false;
        }
        if (included.size >= OPENFOAM_CASE_COPY_FEATURE.maxInputs) {
            throw new CopyBlocked(`The case has more than ${OPENFOAM_CASE_COPY_FEATURE.maxInputs} supported input files.`);
        }
        if (copiedBytes + size > OPENFOAM_CASE_COPY_FEATURE.maxCopiedBytes) {
            throw new CopyBlocked('The supported case inputs exceed the copy size limit.');
        }
        included.set(relative, { absolute, size });
        copiedBytes += size;
        return true;
    };

    const walk = (relativeDirectory: string): void => {
        const absoluteDirectory = path.join(source.sourceRoot, ...relativeDirectory.split('/'));
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(absoluteDirectory, { withFileTypes: true });
        } catch (error) {
            throw new CopyBlocked(`Could not read ${relativeDirectory}: ${String(error)}`);
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            const relative = `${relativeDirectory}/${entry.name}`;
            const absolute = path.join(absoluteDirectory, entry.name);
            let stat: fs.Stats;
            try {
                stat = fs.lstatSync(absolute);
            } catch {
                skippedRow(skipped, relative, 'unsupported-type', 'The entry disappeared during the copy.');
                findings.push(finding('warning', 'openfoam.copy-input-unavailable', `${relative} disappeared during the copy.`, relative));
                continue;
            }
            if (stat.isSymbolicLink()) {
                skippedRow(skipped, relative, 'unsupported-type', 'Symbolic links are not followed.');
                findings.push(
                    finding('warning', 'openfoam.copy-input-symlink', `${relative} is a symbolic link and was not copied.`, relative)
                );
            } else if (stat.isDirectory()) {
                walk(relative);
            } else if (stat.isFile()) {
                add(relative, absolute);
            } else {
                skippedRow(skipped, relative, 'unsupported-type', 'Only regular files and directories are copied.');
                findings.push(
                    finding('warning', 'openfoam.copy-input-unsupported', `${relative} is not a regular file and was not copied.`, relative)
                );
            }
        }
    };

    for (const root of OPENFOAM_CASE_COPY_INPUT_ROOTS) {
        const absolute = path.join(source.sourceRoot, root);
        let stat: fs.Stats | undefined;
        try {
            stat = fs.lstatSync(absolute);
        } catch {
            stat = undefined;
        }
        if (stat === undefined) {
            skippedRow(skipped, root + '/', 'missing-input', 'The supported serial case does not have this folder.');
            findings.push(finding('warning', 'openfoam.copy-input-missing', `${root}/ is missing from the source case.`, root));
            continue;
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            skippedRow(skipped, root + '/', 'unsupported-type', 'The input root must be a regular folder.');
            findings.push(finding('warning', 'openfoam.copy-input-unsupported', `${root}/ is not a regular folder.`, root));
            continue;
        }
        walk(root);
    }

    const rootEntries = fs.readdirSync(source.sourceRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of rootEntries) {
        if ((OPENFOAM_CASE_COPY_INPUT_ROOTS as readonly string[]).includes(entry.name)) {
            continue;
        }
        if (entry.name === 'uniform' || isNumericDirectory(entry.name)) {
            skippedRow(skipped, entry.name, 'time-directory', 'Time directories are not part of the pilot input set.');
        } else if (/^processor\d+$/.test(entry.name)) {
            skippedRow(skipped, entry.name, 'processor-tree', 'Processor trees are not part of the serial pilot input set.');
        } else {
            skippedRow(skipped, entry.name, 'unrelated-output', 'Output and unrelated source-root entries are not copied.');
        }
    }

    resolveLocalIncludes(source.sourceRoot, included, skipped, findings, addDiscovered);

    const inputs: OpenFOAMCaseCopyInput[] = [...included.entries()]
        .map(([relative, { absolute, size }]) => {
            let hash: string;
            try {
                hash = hashFile(absolute);
            } catch (error) {
                throw new CopyBlocked(`Could not read ${relative}: ${String(error)}`);
            }
            return { path: relative, sha256: hash, size };
        })
        .sort((a, b) => a.path.localeCompare(b.path));

    if (!inputs.some((input) => input.path === OPENFOAM_CASE_COPY_SUPPORTED_FILE)) {
        findings.push(
            finding(
                'error',
                'openfoam.copy-unsupported-case',
                `The supported serial pilot needs ${OPENFOAM_CASE_COPY_SUPPORTED_FILE}.`,
                OPENFOAM_CASE_COPY_SUPPORTED_FILE,
                'Choose a serial case with system, constant, and 0 dictionaries.'
            )
        );
    }
    if (skipped.some((row) => row.reason === 'unresolved-include')) {
        // Unresolved includes stay readable as text in the copied dictionaries.
        for (const row of skipped.filter((entry) => entry.reason === 'unresolved-include')) {
            findings.push(
                finding(
                    'warning',
                    'openfoam.copy-unresolved-include',
                    `${row.path} is referenced by an include but could not be resolved in the source case.`,
                    row.path
                )
            );
        }
    }

    const sourceDigest = sha256(JSON.stringify(inputs.map((input) => [input.path, input.sha256, input.size])));
    const manifestDigest = sha256(
        JSON.stringify({
            version: OPENFOAM_CASE_COPY_RECORD_VERSION,
            caseRoot: OPENFOAM_CASE_COPY_CASE_ROOT,
            inputs,
            sourceDigest
        })
    );
    return {
        inputs,
        sources: new Map([...included.entries()].map(([relative, { absolute }]) => [relative, absolute])),
        skipped,
        findings,
        copiedBytes,
        sourceDigest,
        manifestDigest
    };
}

/** Resolve local `#include` targets that stay inside the source root. */
function resolveLocalIncludes(
    sourceRoot: string,
    included: Map<string, { absolute: string; size: number }>,
    skipped: OpenFOAMCaseCopySkipped[],
    findings: OpenFOAMFinding[],
    addDiscovered: (relative: string, absolute: string, size: number) => boolean
): void {
    const pending = [...included.entries()];
    const scanned = new Set<string>();
    while (pending.length > 0) {
        const [relative, { absolute, size }] = pending.shift()!;
        if (scanned.has(relative) || !isTextCandidate(absolute, size)) {
            continue;
        }
        scanned.add(relative);
        let text: string;
        try {
            text = fs.readFileSync(absolute, 'latin1');
        } catch {
            continue;
        }
        for (const match of firstLineDirectives(text)) {
            if (match.directive === 'includeEtc') {
                skippedRow(skipped, match.target, 'include-outside-source', '#includeEtc resolves outside the case root.');
                findings.push(
                    finding(
                        'info',
                        'openfoam.copy-include-outside-source',
                        `${relative} includes ${match.target} outside the source case; the text is copied unchanged.`,
                        relative
                    )
                );
                continue;
            }
            if (match.directive === 'includeFunc') {
                continue;
            }
            if (/[$`]/.test(match.target)) {
                skippedRow(skipped, match.target, 'unresolved-include', 'The include target uses a macro or command substitution.');
                continue;
            }
            const lexical = path.resolve(path.dirname(absolute), match.target);
            if (path.isAbsolute(match.target) || !isWithin(sourceRoot, lexical)) {
                skippedRow(skipped, match.target, 'include-outside-source', 'The include target leaves the source root.');
                findings.push(
                    finding(
                        'warning',
                        'openfoam.copy-include-outside-source',
                        `${relative} includes ${match.target} outside the source case; the text is copied unchanged.`,
                        relative
                    )
                );
                continue;
            }
            let resolved: string;
            try {
                resolved = fs.realpathSync(lexical);
            } catch {
                skippedRow(skipped, match.target, 'unresolved-include', 'The include target does not exist.');
                if (match.directive !== 'includeIfPresent') {
                    findings.push(
                        finding(
                            'warning',
                            'openfoam.copy-unresolved-include',
                            `${relative} includes ${match.target}, which does not exist.`,
                            relative
                        )
                    );
                }
                continue;
            }
            if (!isWithin(sourceRoot, resolved) || resolved !== lexical) {
                skippedRow(
                    skipped,
                    match.target,
                    'include-outside-source',
                    'The include target resolves through a link outside the source.'
                );
                findings.push(
                    finding(
                        'warning',
                        'openfoam.copy-include-outside-source',
                        `${relative} includes ${match.target} through a link or outside the source case; the text is copied unchanged.`,
                        relative
                    )
                );
                continue;
            }
            let stat: fs.Stats;
            try {
                stat = fs.lstatSync(lexical);
            } catch {
                skippedRow(skipped, match.target, 'unresolved-include', 'The include target is unavailable.');
                continue;
            }
            if (!stat.isFile()) {
                skippedRow(skipped, match.target, 'unsupported-type', 'The include target is not a regular file.');
                continue;
            }
            const targetRelative = path.relative(sourceRoot, lexical).split(path.sep).join('/');
            if (!isOpenFOAMCaseRelativePath(targetRelative)) {
                skippedRow(skipped, match.target, 'include-outside-source', 'The include target is not a safe case-relative path.');
                continue;
            }
            if (!included.has(targetRelative) && addDiscovered(targetRelative, lexical, stat.size)) {
                pending.push([targetRelative, { absolute: lexical, size: stat.size }]);
            }
        }
    }
}

interface IncludeDirective {
    directive: 'include' | 'includeIfPresent' | 'includeEtc' | 'sinclude' | 'includeFunc';
    target: string;
}

/** Find line-leading OpenFOAM include directives without interpreting code. */
function firstLineDirectives(text: string): IncludeDirective[] {
    const directives: IncludeDirective[] = [];
    const quoted = /^[ \t]*#[ \t]*(include(?:IfPresent|Etc)?|sinclude|includeFunc)[ \t]+(?:"([^"\r\n]+)"|<([^>\r\n]+)>)/gm;
    for (let match = quoted.exec(text); match !== null; match = quoted.exec(text)) {
        directives.push({
            directive: match[1] as IncludeDirective['directive'],
            target: match[2] ?? match[3]
        });
    }
    const bare = /^[ \t]*#[ \t]*includeFunc[ \t]+([^\s;]+)/gm;
    for (let match = bare.exec(text); match !== null; match = bare.exec(text)) {
        directives.push({ directive: 'includeFunc', target: match[1] });
    }
    return directives;
}

function failedPreview(findings: OpenFOAMFinding[], error: string): OpenFOAMCaseCopyPreviewResult {
    return {
        success: false,
        findings,
        error,
        destination: '',
        projectFile: '',
        caseRoot: OPENFOAM_CASE_COPY_CASE_ROOT,
        sourceName: '',
        inputs: [],
        skipped: [],
        copiedBytes: 0,
        sourceDigest: '',
        manifestDigest: ''
    };
}

function failedCopy(findings: OpenFOAMFinding[], error: string): OpenFOAMCaseCopyResult {
    return { success: false, findings, error };
}

/**
 * Preview the destination and bounded copied input set without writing.
 */
export function previewOpenFOAMCaseCopy(request: OpenFOAMCaseCopyPreviewRequest): OpenFOAMCaseCopyPreviewResult {
    if (!OPENFOAM_CASE_COPY_FEATURE.editableCopy) {
        return failedPreview(
            [finding('error', 'openfoam.copy-disabled', 'Editable copies are not enabled in this build.')],
            'Editable copies are not enabled.'
        );
    }
    try {
        const source = resolveSource(request);
        const destination = resolveDestination(request);
        rejectOverlap(source, destination);
        const collection = collectInputs(source);
        const success = !collection.findings.some((entry) => entry.severity === 'error');
        return {
            success,
            ...(success ? {} : { error: 'The source case cannot be copied with the supported input set.' }),
            findings: collection.findings,
            destination: destination.target,
            projectFile: path.join(destination.target, destination.projectName),
            caseRoot: OPENFOAM_CASE_COPY_CASE_ROOT,
            sourceName: source.sourceName,
            inputs: collection.inputs,
            skipped: collection.skipped,
            copiedBytes: collection.copiedBytes,
            sourceDigest: collection.sourceDigest,
            manifestDigest: collection.manifestDigest
        };
    } catch (error) {
        const message = String(error instanceof CopyBlocked ? error.message : error);
        return failedPreview([finding('error', 'openfoam.copy-preview-failed', message)], message);
    }
}

/**
 * Create the managed copy after re-verifying the previewed source manifest.
 *
 * The copied project file is the usable-project marker and is published last
 * inside an atomically claimed destination directory.
 */
export function createOpenFOAMCaseCopy(request: OpenFOAMCaseCopyRequest, options?: OpenFOAMCaseCopyOptions): OpenFOAMCaseCopyResult {
    if (!OPENFOAM_CASE_COPY_FEATURE.editableCopy) {
        return failedCopy(
            [finding('error', 'openfoam.copy-disabled', 'Editable copies are not enabled in this build.')],
            'Editable copies are not enabled.'
        );
    }
    const findings: OpenFOAMFinding[] = [];
    let staging: string | undefined;
    let target: string | undefined;
    let claimed = false;
    let published = false;
    try {
        const source = resolveSource(request);
        const destination = resolveDestination(request);
        rejectOverlap(source, destination);
        target = destination.target;
        const collection = collectInputs(source);
        findings.push(...collection.findings);
        const blocked = collection.findings.find((entry) => entry.severity === 'error');
        if (blocked !== undefined) {
            return failedCopy(findings, blocked.message);
        }
        const changed: string[] = [];
        if (request.expectedSourceDigest !== undefined && request.expectedSourceDigest !== collection.sourceDigest) {
            changed.push('input manifest');
        }
        if (request.expectedManifestDigest !== undefined && request.expectedManifestDigest !== collection.manifestDigest) {
            changed.push('source digest');
        }
        if (changed.length > 0) {
            findings.push(
                finding(
                    'error',
                    'openfoam.copy-source-changed',
                    'The source case changed after the preview. Preview the copy again.',
                    source.sourceRoot
                )
            );
            return failedCopy(findings, 'The source case changed after the preview.');
        }

        staging = fs.mkdtempSync(path.join(destination.parent, '.openfoam-copy-'));
        fs.chmodSync(staging, 0o700);
        const stageCase = path.join(staging, OPENFOAM_CASE_COPY_CASE_ROOT);
        fs.mkdirSync(stageCase, { mode: 0o700 });
        for (const input of collection.inputs) {
            const sourceFile = collection.sources.get(input.path);
            if (sourceFile === undefined) {
                throw new CopyBlocked(`The source input ${input.path} is unavailable.`);
            }
            const destinationFile = path.join(stageCase, ...input.path.split('/'));
            fs.mkdirSync(path.dirname(destinationFile), { recursive: true, mode: 0o700 });
            fs.copyFileSync(sourceFile, destinationFile, fs.constants.COPYFILE_EXCL);
            if (hashFile(destinationFile) !== input.sha256) {
                throw new CopyBlocked(`The copied bytes for ${input.path} do not match the preview manifest.`);
            }
        }
        for (const required of [OPENFOAM_CASE_COPY_SUPPORTED_FILE]) {
            if (!fs.lstatSync(path.join(stageCase, ...required.split('/')), { throwIfNoEntry: false })?.isFile()) {
                throw new CopyBlocked(`The staged copy is missing ${required}.`);
            }
        }

        const now = new Date().toISOString();
        const description = sourceStateDescription(source.projectFile);
        const record: OpenFOAMCaseCopyRecord = {
            version: OPENFOAM_CASE_COPY_RECORD_VERSION,
            sourceName: source.sourceName.slice(0, 200),
            caseRoot: OPENFOAM_CASE_COPY_CASE_ROOT,
            inputs: collection.inputs,
            sourceDigest: collection.sourceDigest,
            manifestDigest: collection.manifestDigest,
            revision: nextRevision(undefined, collection.manifestDigest, undefined),
            createdAt: now,
            copiedBytes: collection.copiedBytes,
            ...(collection.skipped.length === 0 ? {} : { skipped: collection.skipped })
        };
        if (!isOpenFOAMCaseCopyRecord(record)) {
            throw new CopyBlocked('The staged ownership record is invalid.');
        }
        const state: OpenFOAMExternalCase = {
            kind: 'external',
            metadata: {
                name: `${source.sourceName} copy`.slice(0, 120),
                created: now,
                modified: now,
                ...(description === undefined ? {} : { description })
            },
            source: OPENFOAM_CASE_COPY_CASE_ROOT,
            artifacts: {},
            editableCopy: record
        };
        const stageProject = path.join(staging, destination.projectName);
        fs.writeFileSync(stageProject, JSON.stringify({ version: OPENFOAM_STATE_SCHEMA_VERSION, state }, undefined, 2), {
            mode: 0o600,
            flag: 'wx'
        });

        // Recheck the source ownership and the destination after staging.
        recheckSource(source);
        recheckDestination(destination.target);
        options?.beforePublish?.(staging);
        recheckSource(source);
        recheckDestination(destination.target);

        try {
            fs.mkdirSync(destination.target, { mode: 0o700 });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                throw new CopyBlocked('The destination already exists. Choose a new folder.');
            }
            throw error;
        }
        claimed = true;
        // Publish the case first and the project file last; the project file is
        // the only usable-project marker.
        fs.renameSync(stageCase, path.join(destination.target, OPENFOAM_CASE_COPY_CASE_ROOT));
        fs.renameSync(stageProject, path.join(destination.target, destination.projectName));
        const publishedState = savedProjectState(path.join(destination.target, destination.projectName));
        if (
            !isCustomProject(publishedState) ||
            publishedState.kind !== 'external' ||
            publishedState.editableCopy?.revision !== record.revision
        ) {
            throw new CopyBlocked('The published copy could not be verified.');
        }
        published = true;
        return {
            success: true,
            findings,
            copyId: path.join(destination.target, destination.projectName),
            projectFile: path.join(destination.target, destination.projectName),
            destination: destination.target,
            caseRoot: OPENFOAM_CASE_COPY_CASE_ROOT,
            record,
            inputs: collection.inputs,
            skipped: collection.skipped,
            copiedBytes: collection.copiedBytes
        };
    } catch (error) {
        const message = String(error instanceof CopyBlocked ? error.message : error);
        findings.push(finding('error', 'openfoam.copy-failed', message));
        return failedCopy(findings, message);
    } finally {
        if (staging !== undefined) {
            fs.rmSync(staging, { recursive: true, force: true });
        }
        if (claimed && !published && target !== undefined) {
            fs.rmSync(target, { recursive: true, force: true });
        }
    }
}

/** Compute the content revision used by the ownership record. */
export function nextRevision(previous: string | undefined, manifestDigest: string, lastEdit: OpenFOAMCaseCopyRecord['lastEdit']): string {
    return sha256(
        JSON.stringify({
            kind: 'openfoam-case-copy-revision',
            previous: previous ?? null,
            manifestDigest,
            lastEdit: lastEdit ?? null
        })
    );
}

/** Current input manifest digest for a set of copied inputs. */
export function copyManifestDigest(inputs: OpenFOAMCaseCopyInput[], sourceDigest: string): string {
    return sha256(
        JSON.stringify({
            version: OPENFOAM_CASE_COPY_RECORD_VERSION,
            caseRoot: OPENFOAM_CASE_COPY_CASE_ROOT,
            inputs,
            sourceDigest
        })
    );
}

/** Digest over the sorted input paths, hashes, and sizes. */
export function copySourceDigest(inputs: OpenFOAMCaseCopyInput[]): string {
    return sha256(JSON.stringify(inputs.map((input) => [input.path, input.sha256, input.size])));
}

/** Read the source description without failing the copy when metadata is absent. */
function sourceStateDescription(projectFile: string): string | undefined {
    try {
        const state: OpenFOAMProjectState = savedProjectState(projectFile);
        if (isCustomProject(state) && state.kind === 'external' && typeof state.metadata?.description === 'string') {
            return state.metadata.description;
        }
    } catch {
        // The copied project remains valid without a description.
    }
    return undefined;
}

function recheckSource(source: ResolvedSource): void {
    const state = savedProjectState(source.projectFile);
    if (
        !isCustomProject(state) ||
        state.kind !== 'external' ||
        state.editableCopy !== undefined ||
        state.source !== source.sourceReference
    ) {
        throw new CopyBlocked('The source project changed during the copy. Preview the copy again.');
    }
    const resolved = fs.realpathSync(path.resolve(path.dirname(source.projectFile), state.source));
    const root = fs.statSync(resolved).isDirectory() ? resolved : path.dirname(resolved);
    if (root !== source.sourceRoot) {
        throw new CopyBlocked('The source case moved during the copy. Preview the copy again.');
    }
}

function recheckDestination(target: string): void {
    try {
        fs.lstatSync(target);
        throw new CopyBlocked('The destination already exists. Choose a new folder.');
    } catch (error) {
        if (error instanceof CopyBlocked) {
            throw error;
        }
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new CopyBlocked('The destination cannot be inspected.');
        }
    }
}

/** Random backup name shared with the edit helper. */
export function copyBackupName(): string {
    return randomUUID() + '.bak';
}
