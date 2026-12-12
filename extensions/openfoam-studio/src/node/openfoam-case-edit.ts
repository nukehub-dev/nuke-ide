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
 * Reversible scalar edit for an owned OpenFOAM case copy.
 *
 * Only a direct, literal `endTime` in `system/controlDict` is supported. The
 * tokenizer keeps character and byte spans so unrelated bytes, comments,
 * encoding, and LF/CRLF stay untouched. Apply and restore re-read the file,
 * verify the preview's copy revision and content hash, stage the previous
 * bytes privately, and replace the dictionary atomically.
 *
 * @module openfoam-studio/node
 */

import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    isOpenFOAMCaseCopyRecord,
    isOpenFOAMCaseRelativePath,
    isOpenFOAMEditableCopyTarget,
    isOpenFOAMNumericToken,
    OPENFOAM_CASE_COPY_BACKUP_PREFIX,
    OPENFOAM_CASE_COPY_CASE_ROOT,
    OPENFOAM_CASE_COPY_FEATURE,
    OPENFOAM_CASE_COPY_SUPPORTED_ENTRY,
    OPENFOAM_CASE_COPY_SUPPORTED_FILE,
    type OpenFOAMCaseCopyLastEdit,
    type OpenFOAMCaseCopyRecord,
    type OpenFOAMCaseEditApplyRequest,
    type OpenFOAMCaseEditApplyResult,
    type OpenFOAMCaseEditDiff,
    type OpenFOAMCaseEditPreviewRequest,
    type OpenFOAMCaseEditPreviewResult,
    type OpenFOAMCaseEditRestoreRequest,
    type OpenFOAMCaseEditSpan
} from '../common/openfoam-case-copy';
import { isCustomProject, type OpenFOAMProjectState } from '../common/openfoam-custom-state';
import { OPENFOAM_PROJECT_SUFFIX, OPENFOAM_STATE_SCHEMA_VERSION, type OpenFOAMFinding } from '../common/openfoam-state-schema';
import { copyManifestDigest, copySourceDigest, nextRevision } from './openfoam-case-copy';

interface OwnedCopy {
    copyId: string;
    projectFile: string;
    projectDirectory: string;
    caseRootAbsolute: string;
    record: OpenFOAMCaseCopyRecord;
}

interface ParsedEntry {
    key: string;
    depth: number;
    value: string;
    valueStart: number;
    valueEnd: number;
    line: number;
}

interface ParsedInclude {
    directive: 'include' | 'includeIfPresent' | 'includeEtc' | 'sinclude' | 'includeFunc';
    target: string;
    depth: number;
}

interface ParsedDictionary {
    entries: ParsedEntry[];
    includes: ParsedInclude[];
    conditionals: string[];
}

interface DictionaryFile {
    absolute: string;
    relative: string;
    buffer: Buffer;
    text: string;
    hash: string;
    mode: number;
    parsed: ParsedDictionary;
}

class EditBlocked extends Error {
    constructor(
        message: string,
        readonly code: string,
        readonly refreshRequired = false
    ) {
        super(message);
    }
}

const BACKUP_DIRECTORY = '.editable-copy';
const BACKUP_SUBDIRECTORY = 'backups';
const LOCK_FILE = 'apply.lock';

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

function isWithin(parent: string, candidate: string): boolean {
    const relative = path.relative(parent, candidate);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function asRelativePath(value: string): string {
    return value.split(path.sep).join('/');
}

function resolveOwnedCopy(copyId: string): OwnedCopy {
    if (typeof copyId !== 'string' || copyId.trim().length === 0) {
        throw new EditBlocked('Select an owned OpenFOAM case copy.', 'openfoam.edit-copy-unavailable');
    }
    let projectFile: string;
    try {
        projectFile = fs.realpathSync(copyId);
    } catch {
        throw new EditBlocked('The copied project is unavailable. Open it from its saved location.', 'openfoam.edit-copy-unavailable');
    }
    if (!projectFile.toLowerCase().endsWith(OPENFOAM_PROJECT_SUFFIX)) {
        throw new EditBlocked('The selected project is not a .nuke-openfoam document.', 'openfoam.edit-copy-unavailable');
    }
    let state: OpenFOAMProjectState;
    try {
        const payload = JSON.parse(fs.readFileSync(projectFile, 'utf8')) as { state?: OpenFOAMProjectState };
        state = payload?.state ?? (payload as unknown as OpenFOAMProjectState);
    } catch {
        throw new EditBlocked('The copied project could not be read.', 'openfoam.edit-copy-unavailable');
    }
    if (!isCustomProject(state) || state.kind !== 'external' || state.editableCopy === undefined) {
        throw new EditBlocked('Open a managed editable copy, not the read-only source case.', 'openfoam.edit-copy-unavailable');
    }
    if (!isOpenFOAMCaseCopyRecord(state.editableCopy)) {
        throw new EditBlocked('The editable-copy ownership record is invalid.', 'openfoam.edit-copy-unavailable');
    }
    const record = state.editableCopy;
    if (state.source !== record.caseRoot || record.caseRoot !== OPENFOAM_CASE_COPY_CASE_ROOT) {
        throw new EditBlocked('The copied case root does not match its ownership record.', 'openfoam.edit-copy-unavailable');
    }
    const projectDirectory = path.dirname(projectFile);
    const caseRootAbsolute = path.resolve(projectDirectory, ...record.caseRoot.split('/'));
    if (!isWithin(projectDirectory, caseRootAbsolute) || caseRootAbsolute === projectDirectory) {
        throw new EditBlocked('The copied case root leaves the owned project folder.', 'openfoam.edit-copy-unavailable');
    }
    let realCaseRoot: string;
    try {
        realCaseRoot = fs.realpathSync(caseRootAbsolute);
    } catch {
        throw new EditBlocked('The copied case folder is missing.', 'openfoam.edit-copy-unavailable');
    }
    if (realCaseRoot !== caseRootAbsolute || !fs.statSync(realCaseRoot).isDirectory()) {
        throw new EditBlocked('The copied case folder resolves through a link.', 'openfoam.edit-copy-unavailable');
    }
    return {
        copyId: projectFile,
        projectFile,
        projectDirectory,
        caseRootAbsolute,
        record: { ...record }
    };
}

function readDictionary(copy: OwnedCopy, file: string): DictionaryFile {
    if (!isOpenFOAMCaseRelativePath(file) || file !== OPENFOAM_CASE_COPY_SUPPORTED_FILE) {
        throw new EditBlocked(
            `Only ${OPENFOAM_CASE_COPY_SUPPORTED_FILE} supports preview and apply in this pilot.`,
            'openfoam.edit-unsupported-file'
        );
    }
    const absolute = path.join(copy.caseRootAbsolute, ...file.split('/'));
    let stat: fs.Stats;
    try {
        stat = fs.lstatSync(absolute);
    } catch {
        throw new EditBlocked(`The copied ${file} is missing.`, 'openfoam.edit-file-unavailable');
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new EditBlocked(`The copied ${file} must be a regular file.`, 'openfoam.edit-file-unavailable');
    }
    if (stat.size === 0) {
        throw new EditBlocked(`The copied ${file} is empty.`, 'openfoam.edit-malformed');
    }
    if (stat.size > OPENFOAM_CASE_COPY_FEATURE.maxFileBytes) {
        throw new EditBlocked(`The copied ${file} is too large to edit safely.`, 'openfoam.edit-oversized');
    }
    const real = fs.realpathSync(absolute);
    if (real !== absolute || !isWithin(copy.caseRootAbsolute, real)) {
        throw new EditBlocked(`The copied ${file} resolves through a link.`, 'openfoam.edit-file-unavailable');
    }
    const buffer = fs.readFileSync(absolute);
    if (buffer.length > OPENFOAM_CASE_COPY_FEATURE.maxFileBytes) {
        throw new EditBlocked(`The copied ${file} is too large to edit safely.`, 'openfoam.edit-oversized');
    }
    if (buffer.length >= 2 && ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff))) {
        throw new EditBlocked(`The copied ${file} uses UTF-16; only UTF-8/ASCII text is supported.`, 'openfoam.edit-unsupported-encoding');
    }
    if (buffer.includes(0)) {
        const pairs = Math.floor(buffer.length / 2);
        let evenZeros = 0;
        let oddZeros = 0;
        for (let index = 0; index + 1 < buffer.length; index += 2) {
            if (buffer[index] === 0) {
                evenZeros += 1;
            }
            if (buffer[index + 1] === 0) {
                oddZeros += 1;
            }
        }
        if (pairs >= 4 && (evenZeros * 2 >= pairs || oddZeros * 2 >= pairs)) {
            throw new EditBlocked(
                `The copied ${file} looks like UTF-16 text; only UTF-8/ASCII is supported.`,
                'openfoam.edit-unsupported-encoding'
            );
        }
        throw new EditBlocked(`The copied ${file} looks binary.`, 'openfoam.edit-binary');
    }
    const text = buffer.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(buffer)) {
        throw new EditBlocked(`The copied ${file} is not valid UTF-8 text.`, 'openfoam.edit-unsupported-encoding');
    }
    const parsed = parseDictionary(text);
    return { absolute, relative: file, buffer, text, hash: sha256(buffer), mode: stat.mode & 0o777, parsed };
}

/** Skip a quoted string and return the index after its closing quote. */
function skipString(text: string, start: number): number {
    const quote = text[start];
    let index = start + 1;
    while (index < text.length) {
        const character = text[index];
        if (character === '\\') {
            index += 2;
            continue;
        }
        if (character === quote) {
            return index + 1;
        }
        index += 1;
    }
    throw new EditBlocked('The dictionary contains an unterminated quoted string.', 'openfoam.edit-malformed');
}

function nextSignificant(text: string, start: number, limit: number): number | undefined {
    let index = start;
    while (index < limit) {
        const character = text[index];
        if (/\s/.test(character)) {
            index += 1;
            continue;
        }
        if (character === '/' && text[index + 1] === '/') {
            const newline = text.indexOf('\n', index + 2);
            if (newline < 0 || newline >= limit) {
                return undefined;
            }
            index = newline + 1;
            continue;
        }
        if (character === '/' && text[index + 1] === '*') {
            const close = text.indexOf('*/', index + 2);
            if (close < 0 || close + 2 > limit) {
                throw new EditBlocked('The dictionary contains an unterminated block comment.', 'openfoam.edit-malformed');
            }
            index = close + 2;
            continue;
        }
        return index;
    }
    return undefined;
}

function previousSignificant(text: string, start: number, limit: number): number | undefined {
    let index = limit - 1;
    while (index >= start) {
        const character = text[index];
        if (/\s/.test(character)) {
            index -= 1;
            continue;
        }
        if (character === '/' && text[index - 1] === '*') {
            const commentStart = text.lastIndexOf('/*', index - 2);
            if (commentStart < start) {
                return undefined;
            }
            index = commentStart - 1;
            continue;
        }
        return index;
    }
    return undefined;
}

function parseStatement(text: string, start: number, semicolon: number, depth: number): ParsedEntry | undefined {
    const keyMatch = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(text.slice(start, semicolon));
    if (keyMatch === null) {
        return undefined;
    }
    const keyEnd = start + keyMatch[0].length;
    const valueStart = nextSignificant(text, keyEnd, semicolon);
    if (valueStart === undefined) {
        return undefined;
    }
    const valueEnd = previousSignificant(text, valueStart, semicolon);
    if (valueEnd === undefined) {
        return undefined;
    }
    return {
        key: keyMatch[0],
        depth,
        valueStart,
        valueEnd: valueEnd + 1,
        value: text.slice(valueStart, valueEnd + 1),
        line: text.slice(0, valueStart).split('\n').length
    };
}

/** Tokenize comments, strings, blocks, delimiters, and line directives. */
function parseDictionary(text: string): ParsedDictionary {
    const entries: ParsedEntry[] = [];
    const includes: ParsedInclude[] = [];
    const conditionals: string[] = [];
    let index = 0;
    let depth = 0;
    let statementStart = -1;
    let statementDepth = 0;
    let atLineStart = true;
    while (index < text.length) {
        const character = text[index];
        if (character === '\n') {
            index += 1;
            atLineStart = true;
            continue;
        }
        if (
            character === '\r' ||
            character === '\t' ||
            character === '\f' ||
            character === '\v' ||
            character === ' ' ||
            character === '\uFEFF'
        ) {
            index += 1;
            continue;
        }
        if (character === '/' && text[index + 1] === '/') {
            const newline = text.indexOf('\n', index + 2);
            index = newline < 0 ? text.length : newline;
            continue;
        }
        if (character === '/' && text[index + 1] === '*') {
            const close = text.indexOf('*/', index + 2);
            if (close < 0) {
                throw new EditBlocked('The dictionary contains an unterminated block comment.', 'openfoam.edit-malformed');
            }
            index = close + 2;
            atLineStart = false;
            continue;
        }
        if (character === '"' || character === "'") {
            index = skipString(text, index);
            statementStart = statementStart < 0 ? index : statementStart;
            atLineStart = false;
            continue;
        }
        if (character === '#' && (atLineStart || statementStart < 0)) {
            const newline = text.indexOf('\n', index + 1);
            const lineEnd = newline < 0 ? text.length : newline;
            const line = text.slice(index, lineEnd);
            const directive = /^#\s*([A-Za-z][A-Za-z0-9]*)\s*(.*)$/.exec(line);
            if (directive !== null) {
                const name = directive[1];
                if (['include', 'includeIfPresent', 'includeEtc', 'sinclude', 'includeFunc'].includes(name)) {
                    const target = /^(?:"([^"]+)"|<([^>]+)>|(\S+))/.exec(directive[2]);
                    const rest = target === null ? '' : directive[2].slice(target[0].length).trim();
                    if (depth === 0 && name !== 'includeFunc' && rest && !/^(?:\/\/.*|\/\*.*\*\/)$/.test(rest)) {
                        throw new EditBlocked(
                            'The dictionary has additional tokens after a top-level include. Studio cannot verify the active endTime.',
                            'openfoam.edit-include-unresolved'
                        );
                    }
                    includes.push({
                        directive: name as ParsedInclude['directive'],
                        target: target === null ? '' : (target[1] ?? target[2] ?? target[3] ?? ''),
                        depth
                    });
                }
                if (['if', 'ifdef', 'ifndef', 'else', 'elif', 'endif'].includes(name)) {
                    conditionals.push(name);
                }
            }
            statementStart = -1;
            index = lineEnd;
            continue;
        }
        if (character === '{') {
            statementStart = -1;
            depth += 1;
            index += 1;
            atLineStart = false;
            continue;
        }
        if (character === '}') {
            depth -= 1;
            if (depth < 0) {
                throw new EditBlocked('The dictionary has an unmatched closing brace.', 'openfoam.edit-malformed');
            }
            statementStart = -1;
            index += 1;
            atLineStart = false;
            continue;
        }
        if (character === ';') {
            if (statementStart >= 0) {
                const entry = parseStatement(text, statementStart, index, statementDepth);
                if (entry !== undefined) {
                    entries.push(entry);
                }
            }
            statementStart = -1;
            index += 1;
            atLineStart = false;
            continue;
        }
        if (statementStart < 0) {
            statementStart = index;
            statementDepth = depth;
        }
        index += 1;
        atLineStart = false;
    }
    if (depth !== 0) {
        throw new EditBlocked('The dictionary has an unmatched opening brace.', 'openfoam.edit-malformed');
    }
    if (statementStart >= 0) {
        throw new EditBlocked('The dictionary has a statement without a closing semicolon.', 'openfoam.edit-malformed');
    }
    return { entries, includes, conditionals };
}

function includesDefineEntry(
    copy: OwnedCopy,
    fileAbsolute: string,
    parsed: ParsedDictionary,
    key: string,
    visited: Set<string>,
    depthRemaining: number
): { defined: boolean; unresolved: boolean } {
    let defined = false;
    let unresolved = false;
    if (depthRemaining <= 0) {
        return { defined: false, unresolved: true };
    }
    for (const include of parsed.includes) {
        if (include.depth !== 0 || include.directive === 'includeFunc') {
            continue;
        }
        if (include.directive === 'includeEtc' || /[$`]/.test(include.target) || include.target.length === 0) {
            unresolved = true;
            continue;
        }
        const lexical = path.resolve(path.dirname(fileAbsolute), include.target);
        if (path.isAbsolute(include.target) || !isWithin(copy.caseRootAbsolute, lexical)) {
            unresolved = true;
            continue;
        }
        let real: string;
        try {
            real = fs.realpathSync(lexical);
        } catch {
            if (include.directive !== 'includeIfPresent') {
                unresolved = true;
            }
            continue;
        }
        if (real !== lexical || !isWithin(copy.caseRootAbsolute, real)) {
            unresolved = true;
            continue;
        }
        const stat = fs.lstatSync(real);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > OPENFOAM_CASE_COPY_FEATURE.maxFileBytes || stat.size === 0) {
            unresolved = true;
            continue;
        }
        if (visited.has(real)) {
            continue;
        }
        visited.add(real);
        let nested: ParsedDictionary;
        try {
            const buffer = fs.readFileSync(real);
            if (buffer.includes(0)) {
                unresolved = true;
                continue;
            }
            nested = parseDictionary(buffer.toString('utf8'));
        } catch {
            unresolved = true;
            continue;
        }
        if (nested.entries.some((entry) => entry.depth === 0 && entry.key === key)) {
            defined = true;
        }
        if (nested.conditionals.length > 0) {
            unresolved = true;
        }
        const deeper = includesDefineEntry(copy, real, nested, key, visited, depthRemaining - 1);
        defined = defined || deeper.defined;
        unresolved = unresolved || deeper.unresolved;
    }
    return { defined, unresolved };
}

function findEndTime(copy: OwnedCopy, dictionary: DictionaryFile, findings: OpenFOAMFinding[]): { entry: ParsedEntry; startTime?: number } {
    const entry = OPENFOAM_CASE_COPY_SUPPORTED_ENTRY;
    if (dictionary.parsed.conditionals.length > 0) {
        throw new EditBlocked(
            `${dictionary.relative} uses preprocessor conditionals; Studio cannot prove one active ${entry}.`,
            'openfoam.edit-conditional-directive'
        );
    }
    const top = dictionary.parsed.entries.filter((candidate) => candidate.depth === 0 && candidate.key === entry);
    if (top.length > 1) {
        throw new EditBlocked(
            `${dictionary.relative} defines ${entry} ${top.length} times; studio cannot choose one value.`,
            'openfoam.edit-duplicate-entry'
        );
    }
    const includes = includesDefineEntry(copy, dictionary.absolute, dictionary.parsed, entry, new Set([dictionary.absolute]), 8);
    if (includes.defined) {
        throw new EditBlocked(`${entry} is also defined by a local include in ${dictionary.relative}.`, 'openfoam.edit-include-defined');
    }
    if (top.length === 0) {
        if (dictionary.parsed.entries.some((candidate) => candidate.key === entry)) {
            throw new EditBlocked(`${entry} is not a direct top-level entry in ${dictionary.relative}.`, 'openfoam.edit-not-top-level');
        }
        if (dictionary.parsed.includes.some((include) => include.depth === 0) || includes.unresolved) {
            throw new EditBlocked(
                `${entry} may be defined by an include in ${dictionary.relative}. Edit a dictionary with one literal ${entry}.`,
                'openfoam.edit-include-defined'
            );
        }
        throw new EditBlocked(`${dictionary.relative} has no direct ${entry} entry.`, 'openfoam.edit-missing-entry');
    }
    const found = top[0];
    if (!isOpenFOAMNumericToken(found.value)) {
        if (/[$#`]/.test(found.value)) {
            throw new EditBlocked(`${entry} uses an include, macro, or directive instead of a number.`, 'openfoam.edit-macro-defined');
        }
        throw new EditBlocked(`${entry} is not a single numeric value.`, 'openfoam.edit-invalid-value');
    }
    const value = Number(found.value);
    if (!Number.isFinite(value) || value <= 0) {
        throw new EditBlocked(`${entry} must be positive and finite.`, 'openfoam.edit-invalid-value');
    }
    if (includes.unresolved) {
        throw new EditBlocked(
            `${dictionary.relative} has an include that cannot be resolved. Studio cannot verify the active ${entry}.`,
            'openfoam.edit-include-unresolved'
        );
    }
    const startEntries = dictionary.parsed.entries.filter((candidate) => candidate.depth === 0 && candidate.key === 'startTime');
    let startTime: number | undefined;
    if (startEntries.length === 1 && isOpenFOAMNumericToken(startEntries[0].value)) {
        const candidate = Number(startEntries[0].value);
        if (Number.isFinite(candidate)) {
            startTime = candidate;
        }
    }
    if (startTime !== undefined && value <= startTime) {
        findings.push(
            finding(
                'warning',
                'openfoam.edit-end-time-before-start',
                `${dictionary.relative} has endTime ${found.value}, which is not later than startTime ${startEntries[0].value}.`,
                dictionary.relative
            )
        );
    }
    return { entry: found, ...(startTime === undefined ? {} : { startTime }) };
}

function byteOffset(text: string, characterOffset: number): number {
    return Buffer.byteLength(text.slice(0, characterOffset), 'utf8');
}

function spanFor(dictionary: DictionaryFile, entry: ParsedEntry): OpenFOAMCaseEditSpan {
    return { start: byteOffset(dictionary.text, entry.valueStart), end: byteOffset(dictionary.text, entry.valueEnd) };
}

function diffFor(dictionary: DictionaryFile, entry: ParsedEntry, replacement: string): OpenFOAMCaseEditDiff {
    const lineStart = dictionary.text.lastIndexOf('\n', entry.valueStart - 1) + 1;
    const nextNewline = dictionary.text.indexOf('\n', entry.valueEnd);
    const lineEnd = nextNewline < 0 ? dictionary.text.length : nextNewline;
    const rawLine = dictionary.text.slice(lineStart, lineEnd);
    const relativeStart = entry.valueStart - lineStart;
    const relativeEnd = entry.valueEnd - lineStart;
    const afterRaw = rawLine.slice(0, relativeStart) + replacement + rawLine.slice(relativeEnd);
    const strip = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line);
    return {
        line: entry.line,
        beforeLine: strip(rawLine),
        afterLine: strip(afterRaw),
        before: entry.value,
        after: replacement
    };
}

function replacementText(value: unknown): string {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new EditBlocked('Enter a positive finite end time.', 'openfoam.edit-invalid-number');
    }
    const text = String(value);
    if (!isOpenFOAMNumericToken(text)) {
        throw new EditBlocked('Enter a plain positive number.', 'openfoam.edit-invalid-number');
    }
    return text;
}

function failPreview(error: unknown): OpenFOAMCaseEditPreviewResult {
    const blocked = error instanceof EditBlocked ? error : undefined;
    const message = String(error instanceof Error ? error.message : error);
    return {
        success: false,
        findings: [finding('error', blocked?.code ?? 'openfoam.edit-preview-failed', message)],
        error: message
    };
}

function failApply(error: unknown): OpenFOAMCaseEditApplyResult {
    const blocked = error instanceof EditBlocked ? error : undefined;
    const message = String(error instanceof Error ? error.message : error);
    return {
        success: false,
        findings: [finding('error', blocked?.code ?? 'openfoam.edit-apply-failed', message)],
        error: message,
        ...(blocked?.refreshRequired === true ? { refreshRequired: true } : {})
    };
}

/**
 * Preview the current value and one validated replacement.
 *
 * Omitting `replacement` inspects the copy without preparing a diff.
 */
export function previewOpenFOAMCaseEdit(request: OpenFOAMCaseEditPreviewRequest): OpenFOAMCaseEditPreviewResult {
    try {
        if (!OPENFOAM_CASE_COPY_FEATURE.editableCopy) {
            throw new EditBlocked('Editable copies are not enabled in this build.', 'openfoam.edit-disabled');
        }
        if (!isOpenFOAMEditableCopyTarget(request.file, request.entry)) {
            throw new EditBlocked(
                `Only ${OPENFOAM_CASE_COPY_SUPPORTED_FILE} ${OPENFOAM_CASE_COPY_SUPPORTED_ENTRY} is supported.`,
                'openfoam.edit-unsupported-file'
            );
        }
        const copy = resolveOwnedCopy(request.copyId);
        const dictionary = readDictionary(copy, request.file);
        const findings: OpenFOAMFinding[] = [];
        const { entry, startTime } = findEndTime(copy, dictionary, findings);
        const manifestInput = copy.record.inputs.find((input) => input.path === dictionary.relative);
        if (manifestInput !== undefined && manifestInput.sha256 !== dictionary.hash) {
            findings.push(
                finding(
                    'warning',
                    'openfoam.edit-copy-drift',
                    `${dictionary.relative} changed outside Studio. The next approved apply records the new bytes.`,
                    dictionary.relative
                )
            );
        }
        const span = spanFor(dictionary, entry);
        const beforeValue = Number(entry.value);
        let replacement: string | undefined;
        let afterValue: number | undefined;
        let diff: OpenFOAMCaseEditDiff | undefined;
        if (request.replacement !== undefined) {
            replacement = replacementText(request.replacement);
            afterValue = Number(replacement);
            if (startTime !== undefined && afterValue <= startTime) {
                throw new EditBlocked(`endTime must be later than startTime ${String(startTime)}.`, 'openfoam.edit-start-time', false);
            }
            if (replacement === entry.value) {
                findings.push(
                    finding('info', 'openfoam.edit-unchanged', 'The replacement matches the current end time.', dictionary.relative)
                );
            } else {
                diff = diffFor(dictionary, entry, replacement);
            }
        }
        return {
            success: true,
            findings,
            copyId: copy.copyId,
            file: dictionary.relative,
            entry: OPENFOAM_CASE_COPY_SUPPORTED_ENTRY,
            copyRevision: copy.record.revision,
            contentHash: dictionary.hash,
            span,
            ...(replacement === undefined ? {} : { replacement, after: replacement, afterValue }),
            before: entry.value,
            beforeValue,
            ...(startTime === undefined ? {} : { startTime }),
            unit: OPENFOAM_CASE_COPY_FEATURE.unit,
            record: copy.record,
            ...(diff === undefined ? {} : { diff }),
            readyToApply: replacement !== undefined && diff !== undefined
        };
    } catch (error) {
        return failPreview(error);
    }
}

function ensurePrivateDirectory(parent: string, name: string): string {
    const target = path.join(parent, name);
    let stat: fs.Stats | undefined;
    try {
        stat = fs.lstatSync(target);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new EditBlocked('The editable-copy recovery folder cannot be inspected.', 'openfoam.edit-permission');
        }
    }
    if (stat === undefined) {
        fs.mkdirSync(target, { mode: 0o700 });
        stat = fs.lstatSync(target);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(target) !== target) {
        throw new EditBlocked('The editable-copy recovery folder is not a private directory.', 'openfoam.edit-permission');
    }
    return target;
}

function backupFilePath(copy: OwnedCopy, name: string): { absolute: string; relative: string } {
    const root = ensurePrivateDirectory(copy.projectDirectory, BACKUP_DIRECTORY);
    const directory = ensurePrivateDirectory(root, BACKUP_SUBDIRECTORY);
    const absolute = path.join(directory, name);
    return { absolute, relative: asRelativePath(path.relative(copy.projectDirectory, absolute)) };
}

function resolveBackup(copy: OwnedCopy, relative: string): string {
    if (!relative.startsWith(OPENFOAM_CASE_COPY_BACKUP_PREFIX) || !isOpenFOAMCaseRelativePath(relative)) {
        throw new EditBlocked('The recoverable previous revision is unavailable.', 'openfoam.edit-restore-unavailable');
    }
    const directory = path.join(copy.projectDirectory, BACKUP_DIRECTORY, BACKUP_SUBDIRECTORY);
    const absolute = path.resolve(copy.projectDirectory, ...relative.split('/'));
    if (!isWithin(directory, absolute)) {
        throw new EditBlocked('The recoverable previous revision leaves the copy folder.', 'openfoam.edit-restore-unavailable');
    }
    let stat: fs.Stats;
    try {
        stat = fs.lstatSync(absolute);
    } catch {
        throw new EditBlocked('The recoverable previous revision is missing.', 'openfoam.edit-restore-unavailable');
    }
    if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(absolute) !== absolute) {
        throw new EditBlocked('The recoverable previous revision is not a regular file.', 'openfoam.edit-restore-unavailable');
    }
    return absolute;
}

/** Reads the start-time marker of one process, or undefined when unavailable. */
export type ProcessStartMarkerReader = (pid: number) => string | undefined;

/**
 * Read one process's start-time marker: field 22 of `/proc/<pid>/stat` on
 * Linux. The raw tick value is only ever compared with another reading of
 * the same field, never converted to a wall-clock time. Returns undefined
 * on other platforms, for an invalid pid, and on any read or parse error.
 */
export function processStartMarker(pid: number): string | undefined {
    if (!Number.isSafeInteger(pid) || pid < 1 || process.platform !== 'linux') {
        return undefined;
    }
    try {
        const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
        // The comm field is parenthesised and may contain spaces or parens,
        // so fields are counted from the closing paren: what follows starts
        // at field 3 (state), putting field 22 at index 19 of the remainder.
        const close = stat.lastIndexOf(')');
        if (close < 0) {
            return undefined;
        }
        const marker = stat
            .slice(close + 2)
            .trim()
            .split(/\s+/)[19];
        return marker !== undefined && /^\d+$/.test(marker) ? marker : undefined;
    } catch {
        return undefined;
    }
}

interface CaseEditLockRecord {
    ownerPid: number;
    ownerStartedAt?: string;
}

/**
 * Whether the process that owns a lock is still that same process. When a
 * start-time marker is recorded and the current marker for the pid
 * differs, the pid was reused and the owner is dead. Locks without a
 * marker keep the pid-only check.
 */
export function ownerIsAlive(record: CaseEditLockRecord, readStartMarker: ProcessStartMarkerReader = processStartMarker): boolean {
    const pid = record.ownerPid;
    if (!Number.isSafeInteger(pid) || pid < 1) {
        return false;
    }
    if (typeof record.ownerStartedAt === 'string' && record.ownerStartedAt.length > 0) {
        const current = readStartMarker(pid);
        if (current !== undefined && current !== record.ownerStartedAt) {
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

interface CaseEditLockPayload {
    pid?: number;
    token?: string;
    ownerStartedAt?: string;
}

/** Parse a lock payload; older locks held only the bare owner pid. */
function parseLockPayload(content: string): CaseEditLockPayload {
    const trimmed = content.trim();
    try {
        const parsed = JSON.parse(trimmed) as { pid?: unknown; token?: unknown; ownerStartedAt?: unknown };
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return {
                pid: typeof parsed.pid === 'number' ? parsed.pid : undefined,
                token: typeof parsed.token === 'string' ? parsed.token : undefined,
                ownerStartedAt: typeof parsed.ownerStartedAt === 'string' ? parsed.ownerStartedAt : undefined
            };
        }
    } catch {
        // Fall through to the legacy bare-pid payload.
    }
    const pid = Number(trimmed);
    return Number.isSafeInteger(pid) ? { pid } : {};
}

/**
 * Delete the lock only when it still carries the caller's token. A lock
 * replaced by another owner since acquisition is left untouched.
 */
export function releaseCaseEditLock(lockFile: string, token: string): boolean {
    try {
        if (parseLockPayload(fs.readFileSync(lockFile, 'utf8')).token !== token) {
            return false;
        }
        fs.rmSync(lockFile, { force: true });
        return true;
    } catch {
        return false;
    }
}

export interface CaseEditLock {
    token: string;
    release(): void;
}

/**
 * Acquire the apply lock beside one copied project. The payload records
 * the owner pid, this acquisition's token, and the owner's start-time
 * marker when readable. A competing lock is replaced only once its owner
 * is dead; the ten-minute age steal remains only as the fallback for
 * locks whose owner has no verifiable marker (other platforms and locks
 * saved before markers existed).
 */
export function acquireCaseEditLock(
    projectDirectory: string,
    readStartMarker: ProcessStartMarkerReader = processStartMarker
): CaseEditLock {
    const directory = ensurePrivateDirectory(projectDirectory, BACKUP_DIRECTORY);
    const lock = path.join(directory, LOCK_FILE);
    const token = randomUUID();
    const marker = readStartMarker(process.pid);
    const payload = JSON.stringify({
        pid: process.pid,
        token,
        ...(marker === undefined ? {} : { ownerStartedAt: marker })
    });
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            fs.writeFileSync(lock, payload, { mode: 0o600, flag: 'wx' });
            return { token, release: () => void releaseCaseEditLock(lock, token) };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
                throw new EditBlocked('The copied project cannot be locked for writing.', 'openfoam.edit-permission');
            }
            let stale = false;
            try {
                const existing = parseLockPayload(fs.readFileSync(lock, 'utf8'));
                stale =
                    existing.pid === undefined ||
                    !ownerIsAlive({ ownerPid: existing.pid, ownerStartedAt: existing.ownerStartedAt }, readStartMarker);
                if (!stale) {
                    const verifiable = existing.ownerStartedAt !== undefined && readStartMarker(existing.pid!) === existing.ownerStartedAt;
                    if (!verifiable && Date.now() - fs.statSync(lock).mtimeMs > 10 * 60 * 1000) {
                        stale = true;
                    }
                }
            } catch {
                stale = true;
            }
            if (!stale) {
                throw new EditBlocked('Another edit is in progress for this copy. Try again.', 'openfoam.edit-busy');
            }
            fs.rmSync(lock, { force: true });
        }
    }
    throw new EditBlocked('The copied project cannot be locked for writing.', 'openfoam.edit-busy');
}

function acquireLock(copy: OwnedCopy): { release(): void } {
    return acquireCaseEditLock(copy.projectDirectory);
}

function replaceFileAtomically(target: string, buffer: Buffer, mode: number, expectedHash: string): void {
    if (sha256(fs.readFileSync(target)) !== expectedHash) {
        throw new EditBlocked(
            'The dictionary changed after the preview. Refresh and prepare a new diff.',
            'openfoam.edit-stale-preview',
            true
        );
    }
    const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
    let descriptor: number | undefined;
    try {
        descriptor = fs.openSync(temporary, 'wx', mode);
        fs.writeFileSync(descriptor, buffer);
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = undefined;
        fs.chmodSync(temporary, mode);
        fs.renameSync(temporary, target);
    } finally {
        if (descriptor !== undefined) {
            fs.closeSync(descriptor);
        }
        fs.rmSync(temporary, { force: true });
    }
    if (sha256(fs.readFileSync(target)) !== sha256(buffer)) {
        throw new EditBlocked('The edited dictionary could not be verified after writing.', 'openfoam.edit-write-failed');
    }
}

function writeProject(copy: OwnedCopy, state: OpenFOAMProjectState, expectedRevision: string): void {
    if (!isCustomProject(state) || state.kind !== 'external' || !isOpenFOAMCaseCopyRecord(state.editableCopy)) {
        throw new EditBlocked('The updated editable-copy ownership record is invalid.', 'openfoam.edit-write-failed');
    }
    const current = JSON.parse(fs.readFileSync(copy.projectFile, 'utf8')) as { state?: OpenFOAMProjectState };
    const currentState = current?.state ?? (current as unknown as OpenFOAMProjectState);
    if (!isCustomProject(currentState) || currentState.kind !== 'external' || currentState.editableCopy?.revision !== expectedRevision) {
        throw new EditBlocked(
            'The copied project changed after the preview. Refresh and prepare a new diff.',
            'openfoam.edit-stale-preview',
            true
        );
    }
    const temporary = path.join(path.dirname(copy.projectFile), `.${path.basename(copy.projectFile)}.${randomUUID()}.tmp`);
    try {
        fs.writeFileSync(temporary, JSON.stringify({ version: OPENFOAM_STATE_SCHEMA_VERSION, state }, undefined, 2), {
            mode: 0o600,
            flag: 'wx'
        });
        fs.renameSync(temporary, copy.projectFile);
    } finally {
        fs.rmSync(temporary, { force: true });
    }
}

function updatedRecord(
    copy: OwnedCopy,
    dictionary: DictionaryFile,
    buffer: Buffer,
    lastEdit: OpenFOAMCaseCopyLastEdit | undefined
): OpenFOAMCaseCopyRecord {
    const hash = sha256(buffer);
    const inputs = copy.record.inputs
        .map((input) => (input.path === dictionary.relative ? { path: input.path, sha256: hash, size: buffer.length } : { ...input }))
        .sort((a, b) => a.path.localeCompare(b.path));
    const sourceDigest = copySourceDigest(inputs);
    const manifestDigest = copyManifestDigest(inputs, sourceDigest);
    return {
        ...copy.record,
        inputs,
        sourceDigest,
        manifestDigest,
        revision: nextRevision(copy.record.revision, manifestDigest, lastEdit),
        ...(lastEdit === undefined ? { lastEdit: undefined } : { lastEdit })
    };
}

/**
 * Apply one previewed edit. A stale hash, span, or copy revision fails
 * without changing the dictionary.
 */
export function applyOpenFOAMCaseEdit(request: OpenFOAMCaseEditApplyRequest): OpenFOAMCaseEditApplyResult {
    let lock: { release(): void } | undefined;
    let dictionary: DictionaryFile | undefined;
    let copy: OwnedCopy | undefined;
    try {
        if (!OPENFOAM_CASE_COPY_FEATURE.editableCopy) {
            throw new EditBlocked('Editable copies are not enabled in this build.', 'openfoam.edit-disabled');
        }
        if (!isOpenFOAMEditableCopyTarget(request.file, request.entry)) {
            throw new EditBlocked(
                `Only ${OPENFOAM_CASE_COPY_SUPPORTED_FILE} ${OPENFOAM_CASE_COPY_SUPPORTED_ENTRY} is supported.`,
                'openfoam.edit-unsupported-file'
            );
        }
        copy = resolveOwnedCopy(request.copyId);
        if (request.expectedRevision !== copy.record.revision) {
            throw new EditBlocked(
                'The copied project changed after the preview. Refresh and prepare a new diff.',
                'openfoam.edit-stale-preview',
                true
            );
        }
        lock = acquireLock(copy);
        dictionary = readDictionary(copy, request.file);
        if (dictionary.hash !== request.expectedContentHash) {
            throw new EditBlocked(
                'The dictionary changed after the preview. Refresh and prepare a new diff.',
                'openfoam.edit-stale-preview',
                true
            );
        }
        const findings: OpenFOAMFinding[] = [];
        const { entry, startTime } = findEndTime(copy, dictionary, findings);
        const currentSpan = spanFor(dictionary, entry);
        if (
            !Number.isSafeInteger(request.span.start) ||
            !Number.isSafeInteger(request.span.end) ||
            request.span.start !== currentSpan.start ||
            request.span.end !== currentSpan.end
        ) {
            throw new EditBlocked(
                'The end-time token moved after the preview. Refresh and prepare a new diff.',
                'openfoam.edit-stale-preview',
                true
            );
        }
        const replacement = replacementText(request.replacement);
        if (startTime !== undefined && Number(replacement) <= startTime) {
            throw new EditBlocked(`endTime must be later than startTime ${String(startTime)}.`, 'openfoam.edit-start-time');
        }
        if (replacement === entry.value) {
            throw new EditBlocked('The replacement matches the current end time. Enter a different value.', 'openfoam.edit-unchanged');
        }
        const buffer = Buffer.concat([
            dictionary.buffer.subarray(0, currentSpan.start),
            Buffer.from(replacement, 'utf8'),
            dictionary.buffer.subarray(currentSpan.end)
        ]);
        const backup = backupFilePath(copy, randomUUID() + '.bak');
        fs.writeFileSync(backup.absolute, dictionary.buffer, { mode: 0o600, flag: 'wx' });
        replaceFileAtomically(dictionary.absolute, buffer, dictionary.mode, dictionary.hash);
        const now = new Date().toISOString();
        const lastEdit: OpenFOAMCaseCopyLastEdit = {
            file: dictionary.relative,
            entry: OPENFOAM_CASE_COPY_SUPPORTED_ENTRY,
            previousValue: entry.value,
            currentValue: replacement,
            previousHash: dictionary.hash,
            currentHash: sha256(buffer),
            backup: backup.relative,
            appliedAt: now
        };
        let nextRecord: OpenFOAMCaseCopyRecord;
        try {
            const state = externalState(copy);
            nextRecord = updatedRecord(copy, dictionary, buffer, lastEdit);
            state.editableCopy = nextRecord;
            state.metadata.modified = now;
            writeProject(copy, state, request.expectedRevision);
        } catch (error) {
            replaceFileAtomically(dictionary.absolute, dictionary.buffer, dictionary.mode, lastEdit.currentHash);
            fs.rmSync(backup.absolute, { force: true });
            throw error;
        }
        const previousBackup = copy.record.lastEdit?.backup;
        if (
            previousBackup !== undefined &&
            previousBackup !== backup.relative &&
            previousBackup.startsWith(OPENFOAM_CASE_COPY_BACKUP_PREFIX)
        ) {
            try {
                fs.rmSync(resolveBackup(copy, previousBackup), { force: true });
            } catch {
                // A missing older backup does not invalidate the approved revision.
            }
        }
        return {
            success: true,
            findings,
            copyId: copy.copyId,
            file: dictionary.relative,
            entry: OPENFOAM_CASE_COPY_SUPPORTED_ENTRY,
            copyRevision: nextRecord.revision,
            contentHash: lastEdit.currentHash,
            value: Number(replacement),
            previousValue: Number(entry.value),
            previousHash: dictionary.hash,
            lastEdit
        };
    } catch (error) {
        return failApply(error);
    } finally {
        lock?.release();
    }
}

function externalState(copy: OwnedCopy): Extract<OpenFOAMProjectState, { kind: 'external' }> {
    const payload = JSON.parse(fs.readFileSync(copy.projectFile, 'utf8')) as { state?: OpenFOAMProjectState };
    const state = payload?.state ?? (payload as unknown as OpenFOAMProjectState);
    if (!isCustomProject(state) || state.kind !== 'external' || state.editableCopy === undefined) {
        throw new EditBlocked('The copied project is no longer an owned editable copy.', 'openfoam.edit-copy-unavailable');
    }
    return state;
}

/**
 * Restore the one recoverable previous revision.
 *
 * The caller previews the reverse edit first and submits the exact current
 * revision and hash together with the previous hash and token.
 */
export function restoreOpenFOAMCaseEdit(request: OpenFOAMCaseEditRestoreRequest): OpenFOAMCaseEditApplyResult {
    let lock: { release(): void } | undefined;
    try {
        if (!OPENFOAM_CASE_COPY_FEATURE.editableCopy) {
            throw new EditBlocked('Editable copies are not enabled in this build.', 'openfoam.edit-disabled');
        }
        if (!isOpenFOAMEditableCopyTarget(request.file, request.entry)) {
            throw new EditBlocked(
                `Only ${OPENFOAM_CASE_COPY_SUPPORTED_FILE} ${OPENFOAM_CASE_COPY_SUPPORTED_ENTRY} is supported.`,
                'openfoam.edit-unsupported-file'
            );
        }
        const copy = resolveOwnedCopy(request.copyId);
        if (request.expectedRevision !== copy.record.revision) {
            throw new EditBlocked(
                'The copied project changed after the preview. Refresh and prepare a new diff.',
                'openfoam.edit-stale-preview',
                true
            );
        }
        lock = acquireLock(copy);
        const lastEdit = copy.record.lastEdit;
        if (lastEdit === undefined) {
            throw new EditBlocked('There is no recoverable previous revision for this copy.', 'openfoam.edit-restore-unavailable');
        }
        if (
            lastEdit.file !== request.file ||
            lastEdit.currentHash !== request.expectedContentHash ||
            lastEdit.previousHash !== request.expectedPreviousHash ||
            lastEdit.previousValue !== request.expectedPreviousValue
        ) {
            throw new EditBlocked(
                'The previous revision no longer matches the approved edit. Refresh and prepare a new diff.',
                'openfoam.edit-stale-preview',
                true
            );
        }
        const dictionary = readDictionary(copy, request.file);
        if (dictionary.hash !== request.expectedContentHash) {
            throw new EditBlocked(
                'The dictionary changed after the preview. Refresh and prepare a new diff.',
                'openfoam.edit-stale-preview',
                true
            );
        }
        const findings: OpenFOAMFinding[] = [];
        const { entry } = findEndTime(copy, dictionary, findings);
        if (entry.value !== lastEdit.currentValue) {
            throw new EditBlocked('The current end-time value no longer matches the approved edit.', 'openfoam.edit-stale-preview', true);
        }
        const backup = resolveBackup(copy, lastEdit.backup);
        const backupBuffer = fs.readFileSync(backup);
        if (sha256(backupBuffer) !== lastEdit.previousHash) {
            throw new EditBlocked('The recoverable previous revision is damaged.', 'openfoam.edit-restore-unavailable');
        }
        if (backupBuffer.length > OPENFOAM_CASE_COPY_FEATURE.maxFileBytes) {
            throw new EditBlocked('The recoverable previous revision is too large.', 'openfoam.edit-restore-unavailable');
        }
        const backupText = backupBuffer.toString('utf8');
        if (!Buffer.from(backupText, 'utf8').equals(backupBuffer) || backupBuffer.includes(0)) {
            throw new EditBlocked('The recoverable previous revision is not readable text.', 'openfoam.edit-restore-unavailable');
        }
        let backupParsed: ParsedDictionary;
        try {
            backupParsed = parseDictionary(backupText);
        } catch {
            throw new EditBlocked('The recoverable previous revision cannot be validated.', 'openfoam.edit-restore-unavailable');
        }
        const previousEntries = backupParsed.entries.filter(
            (candidate) => candidate.depth === 0 && candidate.key === OPENFOAM_CASE_COPY_SUPPORTED_ENTRY
        );
        if (previousEntries.length !== 1 || previousEntries[0].value !== lastEdit.previousValue) {
            throw new EditBlocked(
                'The recoverable previous revision does not contain the expected end time.',
                'openfoam.edit-restore-unavailable'
            );
        }
        replaceFileAtomically(dictionary.absolute, backupBuffer, dictionary.mode, dictionary.hash);
        const now = new Date().toISOString();
        let nextRecord: OpenFOAMCaseCopyRecord;
        try {
            const state = externalState(copy);
            nextRecord = updatedRecord(copy, dictionary, backupBuffer, undefined);
            state.editableCopy = nextRecord;
            state.metadata.modified = now;
            writeProject(copy, state, request.expectedRevision);
        } catch (error) {
            replaceFileAtomically(dictionary.absolute, dictionary.buffer, dictionary.mode, lastEdit.previousHash);
            throw error;
        }
        try {
            fs.rmSync(backup, { force: true });
        } catch {
            // The restored bytes are authoritative even if the backup cleanup fails.
        }
        return {
            success: true,
            findings,
            copyId: copy.copyId,
            file: dictionary.relative,
            entry: OPENFOAM_CASE_COPY_SUPPORTED_ENTRY,
            copyRevision: nextRecord.revision,
            contentHash: lastEdit.previousHash,
            value: Number(lastEdit.previousValue),
            previousValue: Number(lastEdit.currentValue),
            previousHash: lastEdit.currentHash
        };
    } catch (error) {
        return failApply(error);
    } finally {
        lock?.release();
    }
}
