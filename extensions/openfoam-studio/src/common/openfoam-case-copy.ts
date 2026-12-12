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
 * Managed editable copies of imported OpenFOAM cases.
 *
 * An imported external case stays a read-only reference. **Make editable
 * copy** writes a separate `.nuke-openfoam` project whose external `source`
 * is the copied case root and whose `editableCopy` ownership record proves
 * which bytes Studio copied. Edits preview direct top-level numeric entries
 * in `system/controlDict` (the legacy single `endTime` request shape still
 * works), apply atomically against the previewed hashes, and restore the
 * previous bytes. All filesystem work happens in the Node backend; the
 * browser only sends the opaque copied project id and the expected hashes.
 *
 * @module openfoam-studio/common
 */

import type { OpenFOAMFinding } from './openfoam-state-schema';

/** Current ownership-record version written beside a copied case. */
export const OPENFOAM_CASE_COPY_RECORD_VERSION = 1;

/** Relative directory that holds the copied case inputs. */
export const OPENFOAM_CASE_COPY_CASE_ROOT = 'case';

/** The one dictionary the editable copy can edit. */
export const OPENFOAM_CASE_COPY_SUPPORTED_FILE = 'system/controlDict';

/** Legacy primary entry mirrored by the single-entry result fields. */
export const OPENFOAM_CASE_COPY_SUPPORTED_ENTRY = 'endTime';

/** Private directory that keeps the recoverable previous file revision. */
export const OPENFOAM_CASE_COPY_BACKUP_PREFIX = '.editable-copy/backups/';

/** Feature and bound limits shared by the backend and the edit panel. */
export const OPENFOAM_CASE_COPY_FEATURE = {
    /** Editable copies are available; entry points can gate on this flag. */
    editableCopy: true,
    recordVersion: OPENFOAM_CASE_COPY_RECORD_VERSION,
    caseRoot: OPENFOAM_CASE_COPY_CASE_ROOT,
    supportedFile: OPENFOAM_CASE_COPY_SUPPORTED_FILE,
    supportedEntry: OPENFOAM_CASE_COPY_SUPPORTED_ENTRY,
    /** Largest number of scalar entries one preview/apply request may change. */
    maxEditsPerRequest: 64,
    /** Time-valued entries are written in seconds for the supported serial fixture. */
    unit: 's',
    /** Largest dictionary the tokenizer accepts. */
    maxFileBytes: 2 * 1024 * 1024,
    /** Largest number of copied input files. */
    maxInputs: 5000,
    /** Largest total copied input footprint. */
    maxCopiedBytes: 64 * 1024 * 1024,
    /** Largest number of skipped-entry rows kept in the ownership record. */
    maxSkippedRows: 500
} as const;

/** Why an entry in the source case was not copied. */
export type OpenFOAMCaseCopySkipReason =
    | 'time-directory'
    | 'processor-tree'
    | 'unrelated-output'
    | 'unsupported-type'
    | 'include-outside-source'
    | 'unresolved-include'
    | 'missing-input'
    | 'limit';

/** One source entry that was not copied. */
export interface OpenFOAMCaseCopySkipped {
    /** Root-relative path, or the source-root entry name. */
    path: string;
    /** Stable classification of the skip. */
    reason: OpenFOAMCaseCopySkipReason;
    /** Optional bounded explanation. */
    detail?: string;
}

/** One copied input and its stored bytes. */
export interface OpenFOAMCaseCopyInput {
    /** Case-root-relative path using `/`. */
    path: string;
    /** SHA-256 of the copied bytes. */
    sha256: string;
    /** Byte size. */
    size: number;
}

/** One entry changed by the last approved edit. */
export interface OpenFOAMCaseCopyLastEditEntry {
    /** Direct entry that was edited. */
    key: string;
    /** Token text before the edit. */
    previousValue: string;
    /** Token text after the edit. */
    currentValue: string;
}

/** The one recoverable previous edit kept beside a copied case. */
export interface OpenFOAMCaseCopyLastEdit {
    /** Relative dictionary that was edited. */
    file: string;
    /**
     * Primary entry that was edited (`endTime` when it was part of the edit,
     * otherwise the first edited entry). Kept for single-entry readers.
     */
    entry: string;
    /** Primary token text before the edit. */
    previousValue: string;
    /** Primary token text after the edit. */
    currentValue: string;
    /**
     * Every entry the approved edit changed, including the primary one.
     * Absent on records written before multi-entry edits.
     */
    entries?: OpenFOAMCaseCopyLastEditEntry[];
    /** SHA-256 of the whole dictionary before the edit. */
    previousHash: string;
    /** SHA-256 of the whole dictionary after the edit. */
    currentHash: string;
    /** Private backup file relative to the copied project directory. */
    backup: string;
    /** ISO apply time. */
    appliedAt: string;
}

/**
 * Versioned ownership record stored on the copied project's external state.
 *
 * It is additive on {@link OpenFOAMExternalCase}: an imported case without a
 * record keeps its read-only shape and workflow.
 */
export interface OpenFOAMCaseCopyRecord {
    /** Ownership-record version. */
    version: typeof OPENFOAM_CASE_COPY_RECORD_VERSION;
    /** Display name of the imported source; never a source path. */
    sourceName: string;
    /** Copied case root relative to the project file. */
    caseRoot: string;
    /** Sorted copied inputs and their hashes. */
    inputs: OpenFOAMCaseCopyInput[];
    /** SHA-256 over the sorted input paths, hashes, and sizes. */
    sourceDigest: string;
    /** SHA-256 over the version, case root, and input manifest. */
    manifestDigest: string;
    /** Content revision; changes on every approved write. */
    revision: string;
    /** ISO creation time. */
    createdAt: string;
    /** Total copied bytes. */
    copiedBytes: number;
    /** Bounded list of source entries that were not copied. */
    skipped?: OpenFOAMCaseCopySkipped[];
    /** Last approved edit and its recoverable previous bytes. */
    lastEdit?: OpenFOAMCaseCopyLastEdit;
}

/** Request to preview an owned copy of a saved read-only external project. */
export interface OpenFOAMCaseCopyPreviewRequest {
    /** Saved `.nuke-openfoam` project whose state is an external reference. */
    projectFile: string;
    /** New directory that will own the copied project and case. It must not exist. */
    destination: string;
}

/** Preview of the separate destination and bounded input set. */
export interface OpenFOAMCaseCopyPreview {
    /** Canonical destination directory that would be created. */
    destination: string;
    /** Copied `.nuke-openfoam` path that would be written. */
    projectFile: string;
    /** Relative case root inside the destination. */
    caseRoot: string;
    /** Source display name recorded in the ownership record. */
    sourceName: string;
    /** Sorted copied inputs. */
    inputs: OpenFOAMCaseCopyInput[];
    /** Skipped source entries. */
    skipped: OpenFOAMCaseCopySkipped[];
    /** Total copied bytes. */
    copiedBytes: number;
    /** Digest of the source input manifest. */
    sourceDigest: string;
    /** Digest of the versioned ownership record inputs. */
    manifestDigest: string;
    /** Structured findings; a preview can succeed with warnings. */
    findings: OpenFOAMFinding[];
}

/** Copy preview result. A failed preview wrote nothing. */
export interface OpenFOAMCaseCopyPreviewResult extends OpenFOAMCaseCopyPreview {
    /** Whether the destination and input set are valid for a copy. */
    success: boolean;
    /** Failure message when `success` is false. */
    error?: string;
}

/** Request to create the previewed owned copy. */
export interface OpenFOAMCaseCopyRequest extends OpenFOAMCaseCopyPreviewRequest {
    /** Source digest returned by the preview; a mismatch rejects the copy. */
    expectedSourceDigest?: string;
    /** Manifest digest returned by the preview; a mismatch rejects the copy. */
    expectedManifestDigest?: string;
}

/** Created owned-copy result. */
export interface OpenFOAMCaseCopyResult {
    /** Whether a usable copied project was published. */
    success: boolean;
    /** Structured findings. */
    findings: OpenFOAMFinding[];
    /** Failure message when `success` is false. */
    error?: string;
    /** Opaque copy id used by the edit methods; currently the copied project path. */
    copyId?: string;
    /** Copied `.nuke-openfoam` project path. */
    projectFile?: string;
    /** Canonical destination directory. */
    destination?: string;
    /** Relative case root. */
    caseRoot?: string;
    /** Published ownership record. */
    record?: OpenFOAMCaseCopyRecord;
    /** Published inputs. */
    inputs?: OpenFOAMCaseCopyInput[];
    /** Published skipped input rows. */
    skipped?: OpenFOAMCaseCopySkipped[];
    /** Published copied bytes. */
    copiedBytes?: number;
}

/** One requested scalar change inside an owned copy. */
export interface OpenFOAMCaseEditScalar {
    /** Direct top-level entry key in `system/controlDict`. */
    key: string;
    /** Replacement numeric value; must be finite and non-negative. */
    value: number;
}

/** Address of the editable dictionary inside an owned copy. */
export interface OpenFOAMCaseEditTarget {
    /** Opaque copy id returned by the copy operation. */
    copyId: string;
    /** Case-root-relative dictionary; only `system/controlDict` is supported. */
    file: string;
    /**
     * Legacy single-entry key. Omit when `edits`/`entries` carry the keys;
     * used only by the legacy `replacement` and inspect-one shapes.
     */
    entry?: string;
}

/** Request to preview reversible scalar edits. */
export interface OpenFOAMCaseEditPreviewRequest extends OpenFOAMCaseEditTarget {
    /**
     * Requested changes. Omit to inspect the editable entries and ownership
     * record without preparing a diff.
     */
    edits?: OpenFOAMCaseEditScalar[];
    /**
     * Legacy replacement for the single `entry` key. Kept so existing
     * single-`endTime` requests keep working.
     */
    replacement?: number;
}

/** Half-open byte span of the current token in the dictionary. */
export interface OpenFOAMCaseEditSpan {
    /** First byte of the token. */
    start: number;
    /** First byte after the token. */
    end: number;
}

/** One-line before/after display diff for the edited token. */
export interface OpenFOAMCaseEditDiff {
    /** One-based line number. */
    line: number;
    /** Original full line without its terminator. */
    beforeLine: string;
    /** Full line with only the token replaced. */
    afterLine: string;
    /** Original token text. */
    before: string;
    /** Replacement token text. */
    after: string;
}

/** Preview of one direct numeric entry and its planned change, if any. */
export interface OpenFOAMCaseEditEntryPreview {
    /** Direct entry key. */
    key: string;
    /** Byte span of the current token. */
    span: OpenFOAMCaseEditSpan;
    /** Current token text. */
    before: string;
    /** Current numeric value. */
    beforeValue: number;
    /** Replacement token text when this entry was requested to change. */
    after?: string;
    /** Replacement numeric value when this entry was requested to change. */
    afterValue?: number;
    /** One-line before/after display diff when the value changes. */
    diff?: OpenFOAMCaseEditDiff;
}

/** Preview result. Applying requires every returned identity field. */
export interface OpenFOAMCaseEditPreviewResult {
    /** Whether the dictionary was read and the planned edit is valid. */
    success: boolean;
    /** Structured findings. */
    findings: OpenFOAMFinding[];
    /** Failure message when `success` is false. */
    error?: string;
    /** Opaque copy id. */
    copyId?: string;
    /** Canonical relative file. */
    file?: string;
    /** Direct entry. */
    entry?: string;
    /** Current copy revision that the apply must still observe. */
    copyRevision?: string;
    /** SHA-256 of the current dictionary bytes. */
    contentHash?: string;
    /** Byte span of the current token. */
    span?: OpenFOAMCaseEditSpan;
    /** Validated replacement token text. */
    replacement?: string;
    /** Current token text. */
    before?: string;
    /** Replacement token text when a replacement was requested. */
    after?: string;
    /** Current numeric value. */
    beforeValue?: number;
    /** Replacement numeric value when a replacement was requested. */
    afterValue?: number;
    /** Plainly readable `startTime`, when present and numeric. */
    startTime?: number;
    /** Display unit for the entry. */
    unit?: string;
    /** Ownership record at preview time, including the last edit. */
    record?: OpenFOAMCaseCopyRecord;
    /** Display diff when a replacement was requested. */
    diff?: OpenFOAMCaseEditDiff;
    /**
     * Every editable entry the preview covered: the requested edits, the
     * legacy single entry, or every direct numeric entry on an inspect.
     * The scalar fields above mirror the primary (`endTime` when present,
     * otherwise first) entry for single-entry readers.
     */
    entries?: OpenFOAMCaseEditEntryPreview[];
    /** True when the preview carries everything an apply needs. */
    readyToApply?: boolean;
}

/** One previewed change to apply, bound to its previewed token span. */
export interface OpenFOAMCaseEditApplyEntry {
    /** Direct entry key. */
    key: string;
    /** Validated replacement numeric value. */
    value: number;
    /** Token span returned by the preview. */
    span: OpenFOAMCaseEditSpan;
}

/** Request to apply previewed edits. */
export interface OpenFOAMCaseEditApplyRequest extends OpenFOAMCaseEditTarget {
    /** Copy revision returned by the preview. */
    expectedRevision: string;
    /** Dictionary hash returned by the preview. */
    expectedContentHash: string;
    /** Previewed changes to apply. Omit only for the legacy single shape below. */
    entries?: OpenFOAMCaseEditApplyEntry[];
    /** Token span returned by the preview (legacy single-entry shape). */
    span?: OpenFOAMCaseEditSpan;
    /** Validated replacement for `entry` (legacy single-entry shape). */
    replacement?: number;
}

/** One entry an apply or restore actually changed. */
export interface OpenFOAMCaseEditAppliedEntry {
    /** Direct entry key. */
    key: string;
    /** Numeric value stored by the operation. */
    value: number;
    /** Numeric value before the operation. */
    previousValue: number;
}

/** Apply or restore result. */
export interface OpenFOAMCaseEditApplyResult {
    /** Whether the dictionary and ownership record were updated. */
    success: boolean;
    /** Structured findings. */
    findings: OpenFOAMFinding[];
    /** Failure message when `success` is false. */
    error?: string;
    /** The user must prepare a new diff before retrying. */
    refreshRequired?: boolean;
    /** Opaque copy id. */
    copyId?: string;
    /** Canonical relative file. */
    file?: string;
    /** Direct entry. */
    entry?: string;
    /** New copy revision. */
    copyRevision?: string;
    /** SHA-256 of the stored dictionary bytes. */
    contentHash?: string;
    /** Stored numeric value. */
    value?: number;
    /** Previous numeric value, when a previous revision remains. */
    previousValue?: number;
    /** Previous dictionary hash, when a previous revision remains. */
    previousHash?: string;
    /** Every entry the operation changed; scalar fields mirror the primary. */
    entries?: OpenFOAMCaseEditAppliedEntry[];
    /** Updated last-edit metadata; absent after a restore. */
    lastEdit?: OpenFOAMCaseCopyLastEdit;
}

/** One recorded previous token a restore must reproduce. */
export interface OpenFOAMCaseEditRestoreEntry {
    /** Direct entry key. */
    key: string;
    /** Previous token text shown by the reverse preview. */
    previousValue: string;
}

/** Request to restore the one recoverable previous dictionary. */
export interface OpenFOAMCaseEditRestoreRequest extends OpenFOAMCaseEditTarget {
    /** Copy revision shown before the restore. */
    expectedRevision: string;
    /** Current dictionary hash shown before the restore. */
    expectedContentHash: string;
    /** Previous dictionary hash shown by the reverse preview. */
    expectedPreviousHash: string;
    /**
     * Previous token texts for every recorded entry. Required when the
     * recorded edit changed several entries.
     */
    entries?: OpenFOAMCaseEditRestoreEntry[];
    /** Previous token text shown by the reverse preview (legacy single shape). */
    expectedPreviousValue?: string;
}

/** Restore result; shares the apply result shape. */
export type OpenFOAMCaseEditRestoreResult = OpenFOAMCaseEditApplyResult;

/** True when a relative path is safe inside a copied case root. */
export function isOpenFOAMCaseRelativePath(value: unknown): value is string {
    if (typeof value !== 'string' || value.length === 0 || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
        return false;
    }
    if (value.startsWith('/') || value.includes('\\') || value.includes(':') || value.endsWith('/')) {
        return false;
    }
    return value.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

/** True when a value is a lowercase SHA-256 digest. */
export function isOpenFOAMSha256(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/** True when a value is a positive finite numeric token. */
export function isOpenFOAMNumericToken(value: unknown): value is string {
    return typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value);
}

/** True for a supported dictionary/entry pair. */
export function isOpenFOAMEditableCopyTarget(file: unknown, entry: unknown): boolean {
    return file === OPENFOAM_CASE_COPY_SUPPORTED_FILE && entry === OPENFOAM_CASE_COPY_SUPPORTED_ENTRY;
}

/** True when a value matches the dictionary entry identifier rules. */
export function isOpenFOAMCaseEditKey(value: unknown): value is string {
    return typeof value === 'string' && value.length >= 1 && value.length <= 128 && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(value);
}

/** Entries whose value must stay strictly positive. */
const OPENFOAM_CASE_EDIT_POSITIVE_KEYS = new Set(['endTime', 'deltaT']);

/** True when an entry's value must be positive rather than merely non-negative. */
export function openFOAMCaseEditEntryRequiresPositiveValue(key: string): boolean {
    return OPENFOAM_CASE_EDIT_POSITIVE_KEYS.has(key);
}

/**
 * Message when a proposed scalar value is not editable for `key`, or
 * undefined when it is. Shared by the Node edit helper and the browser
 * panel so both report the same wording.
 */
export function openFOAMCaseEditValueProblem(key: string, value: unknown): string | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return key === OPENFOAM_CASE_COPY_SUPPORTED_ENTRY ? 'Enter a positive finite end time.' : `Enter a finite number for ${key}.`;
    }
    if (OPENFOAM_CASE_EDIT_POSITIVE_KEYS.has(key)) {
        if (value > 0) {
            return undefined;
        }
        return key === OPENFOAM_CASE_COPY_SUPPORTED_ENTRY
            ? 'Enter a positive finite end time.'
            : `${key} must be a positive finite number.`;
    }
    return value >= 0 ? undefined : `${key} must be a finite number greater than or equal to 0.`;
}

/** Validate the additive ownership record stored on an external project. */
export function validateOpenFOAMCaseCopyRecord(value: unknown): OpenFOAMFinding[] {
    const findings: OpenFOAMFinding[] = [];
    const push = (code: string, message: string, path?: string): void => {
        findings.push({ severity: 'error', code, message, ...(path === undefined ? {} : { path }) });
    };
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        push('openfoam.invalid-case-copy', 'The editable-copy ownership record must be an object.', 'editableCopy');
        return findings;
    }
    const record = value as Partial<OpenFOAMCaseCopyRecord>;
    if (record.version !== OPENFOAM_CASE_COPY_RECORD_VERSION) {
        push(
            'openfoam.unsupported-case-copy-version',
            'The editable-copy ownership record version is unsupported.',
            'editableCopy.version'
        );
    }
    if (
        typeof record.sourceName !== 'string' ||
        record.sourceName.trim().length === 0 ||
        record.sourceName.length > 200 ||
        /[\u0000-\u001f\u007f]/.test(record.sourceName)
    ) {
        push('openfoam.invalid-case-copy', 'The editable-copy source display name is invalid.', 'editableCopy.sourceName');
    }
    if (record.caseRoot !== OPENFOAM_CASE_COPY_CASE_ROOT) {
        push('openfoam.invalid-case-copy', 'The editable-copy case root is unsupported.', 'editableCopy.caseRoot');
    }
    if (!Array.isArray(record.inputs) || record.inputs.length === 0 || record.inputs.length > OPENFOAM_CASE_COPY_FEATURE.maxInputs) {
        push('openfoam.invalid-case-copy', 'The editable-copy input manifest is missing or too large.', 'editableCopy.inputs');
    } else {
        const paths = new Set<string>();
        let bytes = 0;
        record.inputs.forEach((input, index) => {
            const path = `editableCopy.inputs[${index}]`;
            if (!input || typeof input !== 'object' || Array.isArray(input)) {
                push('openfoam.invalid-case-copy', 'The editable-copy input must be an object.', path);
                return;
            }
            if (!isOpenFOAMCaseRelativePath(input.path)) {
                push('openfoam.invalid-case-copy', 'The editable-copy input path is not a safe case-relative path.', `${path}.path`);
            } else if (paths.has(input.path)) {
                push('openfoam.invalid-case-copy', `Duplicate editable-copy input '${input.path}'.`, `${path}.path`);
            } else {
                paths.add(input.path);
            }
            if (!isOpenFOAMSha256(input.sha256)) {
                push('openfoam.invalid-case-copy', 'The editable-copy input hash is invalid.', `${path}.sha256`);
            }
            if (!Number.isSafeInteger(input.size) || input.size < 0) {
                push('openfoam.invalid-case-copy', 'The editable-copy input size is invalid.', `${path}.size`);
            } else {
                bytes += input.size;
            }
        });
        if (!paths.has(OPENFOAM_CASE_COPY_SUPPORTED_FILE)) {
            push(
                'openfoam.invalid-case-copy',
                'The supported controlDict is missing from the editable-copy manifest.',
                'editableCopy.inputs'
            );
        }
        if (bytes > OPENFOAM_CASE_COPY_FEATURE.maxCopiedBytes) {
            push('openfoam.invalid-case-copy', 'The editable-copy manifest exceeds the supported footprint.', 'editableCopy.inputs');
        }
    }
    if (!isOpenFOAMSha256(record.sourceDigest)) {
        push('openfoam.invalid-case-copy', 'The editable-copy source digest is invalid.', 'editableCopy.sourceDigest');
    }
    if (!isOpenFOAMSha256(record.manifestDigest)) {
        push('openfoam.invalid-case-copy', 'The editable-copy manifest digest is invalid.', 'editableCopy.manifestDigest');
    }
    if (!isOpenFOAMSha256(record.revision)) {
        push('openfoam.invalid-case-copy', 'The editable-copy revision is invalid.', 'editableCopy.revision');
    }
    if (typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))) {
        push('openfoam.invalid-case-copy', 'The editable-copy creation time is invalid.', 'editableCopy.createdAt');
    }
    if (!Number.isSafeInteger(record.copiedBytes) || (record.copiedBytes ?? -1) < 0) {
        push('openfoam.invalid-case-copy', 'The editable-copy footprint is invalid.', 'editableCopy.copiedBytes');
    }
    if (record.skipped !== undefined) {
        if (
            !Array.isArray(record.skipped) ||
            record.skipped.length > OPENFOAM_CASE_COPY_FEATURE.maxSkippedRows ||
            record.skipped.some(
                (entry) =>
                    !entry ||
                    typeof entry !== 'object' ||
                    typeof entry.path !== 'string' ||
                    entry.path.length === 0 ||
                    entry.path.length > 512 ||
                    ![
                        'time-directory',
                        'processor-tree',
                        'unrelated-output',
                        'unsupported-type',
                        'include-outside-source',
                        'unresolved-include',
                        'missing-input',
                        'limit'
                    ].includes(entry.reason) ||
                    (entry.detail !== undefined && (typeof entry.detail !== 'string' || entry.detail.length > 500))
            )
        ) {
            push('openfoam.invalid-case-copy', 'The editable-copy skipped-entry list is invalid.', 'editableCopy.skipped');
        }
    }
    if (record.lastEdit !== undefined) {
        const edit = record.lastEdit;
        if (edit?.file !== OPENFOAM_CASE_COPY_SUPPORTED_FILE || !isOpenFOAMCaseEditKey(edit?.entry)) {
            push('openfoam.invalid-case-copy', 'The editable-copy last edit targets an unsupported dictionary.', 'editableCopy.lastEdit');
        }
        if (
            !isOpenFOAMNumericToken(edit?.previousValue) ||
            !isOpenFOAMNumericToken(edit?.currentValue) ||
            !isOpenFOAMSha256(edit?.previousHash) ||
            !isOpenFOAMSha256(edit?.currentHash) ||
            typeof edit?.backup !== 'string' ||
            !new RegExp('^' + OPENFOAM_CASE_COPY_BACKUP_PREFIX.replace(/[.]/g, '\\.') + '[A-Za-z0-9._-]+$').test(edit.backup) ||
            typeof edit?.appliedAt !== 'string' ||
            !Number.isFinite(Date.parse(edit.appliedAt))
        ) {
            push('openfoam.invalid-case-copy', 'The editable-copy last-edit metadata is invalid.', 'editableCopy.lastEdit');
        }
        if (edit?.entries !== undefined) {
            const entries = edit.entries;
            const keys = new Set<string>();
            const entriesValid =
                Array.isArray(entries) &&
                entries.length >= 1 &&
                entries.length <= OPENFOAM_CASE_COPY_FEATURE.maxEditsPerRequest &&
                entries.every((entry) => {
                    if (
                        !entry ||
                        typeof entry !== 'object' ||
                        Array.isArray(entry) ||
                        !isOpenFOAMCaseEditKey(entry.key) ||
                        keys.has(entry.key) ||
                        !isOpenFOAMNumericToken(entry.previousValue) ||
                        !isOpenFOAMNumericToken(entry.currentValue)
                    ) {
                        return false;
                    }
                    keys.add(entry.key);
                    return true;
                }) &&
                entries.some(
                    (entry) =>
                        entry.key === edit.entry && entry.previousValue === edit.previousValue && entry.currentValue === edit.currentValue
                );
            if (!entriesValid) {
                push('openfoam.invalid-case-copy', 'The editable-copy last-edit entries are invalid.', 'editableCopy.lastEdit.entries');
            }
        }
    }
    return findings;
}

/** True when the additive ownership record is valid. */
export function isOpenFOAMCaseCopyRecord(value: unknown): value is OpenFOAMCaseCopyRecord {
    return validateOpenFOAMCaseCopyRecord(value).length === 0;
}
