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
 * Pure display and gate helpers for the editable-copy panel.
 *
 * @module openfoam-studio/browser/widgets
 */

import type {
    OpenFOAMCaseCopyLastEditEntry,
    OpenFOAMCaseCopyPreviewResult,
    OpenFOAMCaseCopyRecord,
    OpenFOAMCaseEditApplyEntry,
    OpenFOAMCaseEditApplyResult,
    OpenFOAMCaseEditPreviewResult,
    OpenFOAMCaseEditRestoreEntry,
    OpenFOAMCaseEditScalar
} from '../../common/openfoam-case-copy';
import {
    isOpenFOAMCaseEditKey,
    openFOAMCaseEditValueProblem,
    OPENFOAM_CASE_COPY_SUPPORTED_ENTRY,
    OPENFOAM_CASE_COPY_SUPPORTED_FILE
} from '../../common/openfoam-case-copy';
import { OPENFOAM_PROJECT_SUFFIX } from '../../common/openfoam-state-schema';
import type { OpenFOAMFinding } from '../../common/openfoam-state-schema';

/** Default sibling destination for a saved external project. */
export function defaultCaseCopyDestination(projectFile: string | undefined): string | undefined {
    if (projectFile === undefined || !projectFile.toLowerCase().endsWith(OPENFOAM_PROJECT_SUFFIX)) {
        return undefined;
    }
    return projectFile.slice(0, -OPENFOAM_PROJECT_SUFFIX.length) + '-copy';
}

/** Join a chosen parent folder and a folder name without Node's path module. */
export function joinFolder(parent: string, name: string): string {
    const trimmedParent = parent.replace(/\/+$/, '');
    const trimmedName = name.replace(/^\/+|\/+$/g, '');
    return `${trimmedParent}/${trimmedName}`;
}

/** A safe, readable copy folder name derived from the source display name. */
export function caseCopyFolderName(sourceName: string | undefined): string {
    const slug = (sourceName ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[-.]+|[-.]+$/g, '')
        .slice(0, 80);
    return `${slug || 'openfoam-case'}-copy`;
}

/** Validate the destination text before the backend sees it. */
export function caseCopyDestinationProblem(destination: string | undefined): string | undefined {
    const value = destination?.trim() ?? '';
    if (value.length === 0) {
        return 'Choose a new destination folder.';
    }
    if (value.includes('\0')) {
        return 'The destination contains an invalid character.';
    }
    if (value.toLowerCase().endsWith(OPENFOAM_PROJECT_SUFFIX)) {
        return 'Choose a destination folder, not a project file.';
    }
    return undefined;
}

/** Parse replacement input as a plain finite number token, when present. */
function parseNumericToken(value: string): number | undefined {
    const text = value.trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
        return undefined;
    }
    const parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : undefined;
}

/** Parse the replacement input for `key` under the shared per-entry rules. */
export function parseCaseEditValueInput(key: string, value: string): number | undefined {
    const parsed = parseNumericToken(value);
    return parsed !== undefined && openFOAMCaseEditValueProblem(key, parsed) === undefined ? parsed : undefined;
}

/** Parse the replacement input as a positive finite end time. */
export function parseEndTimeInput(value: string): number | undefined {
    return parseCaseEditValueInput(OPENFOAM_CASE_COPY_SUPPORTED_ENTRY, value);
}

/** Validation message for replacement text, worded as the Node helper words it. */
export function caseEditValueProblem(key: string, value: string): string | undefined {
    const parsed = parseNumericToken(value);
    return openFOAMCaseEditValueProblem(key, parsed ?? Number.NaN);
}

/** One editable dictionary entry row: current value plus proposed text. */
export interface OpenFOAMCaseEditEntryRow {
    /** Direct entry key. */
    key: string;
    /** Current numeric value from the preview. */
    currentValue: number;
    /** Current token text from the preview. */
    currentToken: string;
    /** Proposed replacement text; starts at the current token. */
    proposedValue: string;
}

/**
 * Derive editable rows from a preview: every covered entry with its
 * current value and proposed text (the previewed replacement when the
 * preview planned one, otherwise the current token).
 */
export function deriveCaseEditEntryRows(preview: OpenFOAMCaseEditPreviewResult | undefined): OpenFOAMCaseEditEntryRow[] {
    if (preview === undefined) {
        return [];
    }
    if (preview.entries !== undefined) {
        return preview.entries
            .filter((entry) => isOpenFOAMCaseEditKey(entry.key) && Number.isFinite(entry.beforeValue) && typeof entry.before === 'string')
            .map((entry) => ({
                key: entry.key,
                currentValue: entry.beforeValue,
                currentToken: entry.before,
                proposedValue: entry.after ?? entry.before
            }));
    }
    if (preview.entry !== undefined && Number.isFinite(preview.beforeValue) && typeof preview.before === 'string') {
        return [
            {
                key: preview.entry,
                currentValue: preview.beforeValue as number,
                currentToken: preview.before,
                proposedValue: preview.after ?? preview.before
            }
        ];
    }
    return [];
}

/** Overlay preserved proposed texts (keyed by entry) onto derived rows. */
export function mergeCaseEditEntryRows(
    rows: readonly OpenFOAMCaseEditEntryRow[],
    proposedByKey: Readonly<Record<string, string>>
): OpenFOAMCaseEditEntryRow[] {
    return rows.map((row) => ({ ...row, proposedValue: proposedByKey[row.key] ?? row.proposedValue }));
}

/** Changed-only proposed texts keyed by entry, for preserving drafts across reloads. */
export function changedCaseEditProposedByKey(rows: readonly OpenFOAMCaseEditEntryRow[]): Record<string, string> {
    const proposedByKey: Record<string, string> = {};
    for (const row of rows) {
        if (row.proposedValue.trim() !== row.currentToken) {
            proposedByKey[row.key] = row.proposedValue;
        }
    }
    return proposedByKey;
}

/**
 * Collect the changed rows into preview edits. Returns the first problem
 * in Node wording, including the `endTime`/`startTime` ordering rule, or
 * an empty edit list when nothing changed.
 */
export function collectCaseEditChanges(rows: readonly OpenFOAMCaseEditEntryRow[]): {
    edits: OpenFOAMCaseEditScalar[];
    problem?: string;
} {
    const edits: OpenFOAMCaseEditScalar[] = [];
    const effective = new Map<string, number>();
    for (const row of rows) {
        effective.set(row.key, row.currentValue);
    }
    for (const row of rows) {
        const parsed = parseCaseEditValueInput(row.key, row.proposedValue);
        if (parsed !== undefined && parsed !== row.currentValue) {
            effective.set(row.key, parsed);
        }
    }
    for (const row of rows) {
        if (row.proposedValue.trim() === row.currentToken) {
            continue;
        }
        const parsed = parseCaseEditValueInput(row.key, row.proposedValue);
        if (parsed === undefined) {
            return { edits: [], problem: caseEditValueProblem(row.key, row.proposedValue) };
        }
        if (parsed === row.currentValue) {
            continue;
        }
        edits.push({ key: row.key, value: parsed });
    }
    const endTime = effective.get(OPENFOAM_CASE_COPY_SUPPORTED_ENTRY);
    const startTime = effective.get('startTime');
    if (
        edits.some((edit) => edit.key === OPENFOAM_CASE_COPY_SUPPORTED_ENTRY || edit.key === 'startTime') &&
        endTime !== undefined &&
        startTime !== undefined &&
        endTime <= startTime
    ) {
        return { edits: [], problem: `endTime must be later than startTime ${String(startTime)}.` };
    }
    return { edits };
}

/** True when the preview resolved a usable bounded input set. */
export function caseCopyCanCreate(preview: OpenFOAMCaseCopyPreviewResult | undefined): preview is OpenFOAMCaseCopyPreviewResult {
    return (
        preview !== undefined &&
        preview.success &&
        preview.inputs.some((input) => input.path === OPENFOAM_CASE_COPY_SUPPORTED_FILE) &&
        !preview.findings.some((finding) => finding.severity === 'error')
    );
}

/** True when the edit preview carries every apply identity field. */
export function caseEditCanApply(preview: OpenFOAMCaseEditPreviewResult | undefined): preview is OpenFOAMCaseEditPreviewResult & {
    span: NonNullable<OpenFOAMCaseEditPreviewResult['span']>;
    copyRevision: string;
    contentHash: string;
    afterValue: number;
} {
    if (
        preview === undefined ||
        !preview.success ||
        preview.readyToApply !== true ||
        typeof preview.copyRevision !== 'string' ||
        typeof preview.contentHash !== 'string' ||
        preview.file !== OPENFOAM_CASE_COPY_SUPPORTED_FILE
    ) {
        return false;
    }
    if (preview.entries !== undefined) {
        return (
            preview.entries.length > 0 &&
            preview.entries.every(
                (entry) =>
                    isOpenFOAMCaseEditKey(entry.key) &&
                    entry.span !== undefined &&
                    typeof entry.afterValue === 'number' &&
                    entry.diff !== undefined
            )
        );
    }
    return (
        preview.diff !== undefined &&
        preview.span !== undefined &&
        typeof preview.afterValue === 'number' &&
        preview.entry !== undefined &&
        isOpenFOAMCaseEditKey(preview.entry)
    );
}

/** Apply entries (`key`, value, previewed span) for a complete preview. */
export function buildCaseEditApplyEntries(preview: OpenFOAMCaseEditPreviewResult | undefined): OpenFOAMCaseEditApplyEntry[] | undefined {
    if (!caseEditCanApply(preview)) {
        return undefined;
    }
    if (preview.entries !== undefined) {
        return preview.entries.map((entry) => ({
            key: entry.key,
            value: entry.afterValue as number,
            span: entry.span as NonNullable<typeof entry.span>
        }));
    }
    return [{ key: preview.entry as string, value: preview.afterValue, span: preview.span }];
}

/** Entries recorded by the last approved edit, synthesizing the legacy shape. */
export function caseEditLastEditEntries(record: OpenFOAMCaseCopyRecord | undefined): OpenFOAMCaseCopyLastEditEntry[] {
    const lastEdit = record?.lastEdit;
    if (lastEdit === undefined) {
        return [];
    }
    return lastEdit.entries ?? [{ key: lastEdit.entry, previousValue: lastEdit.previousValue, currentValue: lastEdit.currentValue }];
}

/** Restore entries (`key`, previous token) for the recorded last edit. */
export function buildCaseEditRestoreEntries(record: OpenFOAMCaseCopyRecord | undefined): OpenFOAMCaseEditRestoreEntry[] {
    return caseEditLastEditEntries(record).map((entry) => ({ key: entry.key, previousValue: entry.previousValue }));
}

/** True when a recoverable previous revision is recorded. */
export function hasRecoverablePrevious(record: OpenFOAMCaseCopyRecord | undefined): boolean {
    return record?.lastEdit !== undefined;
}

/** True when an apply or restore result asks for a refreshed preview. */
export function caseEditNeedsRefresh(result: OpenFOAMCaseEditApplyResult | undefined): boolean {
    return result?.refreshRequired === true;
}

/** Join finding messages for the panel. */
export function caseEditFindingText(findings: readonly OpenFOAMFinding[] | undefined): string | undefined {
    const text = (findings ?? [])
        .map((finding) => finding.message.trim())
        .filter((message) => message.length > 0)
        .join(' ');
    return text.length > 0 ? text : undefined;
}

/** Compact footprint display. */
export function formatCaseCopyFootprint(bytes: number | undefined): string {
    if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
        return 'unknown size';
    }
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KiB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Short revision display without losing the identity in the title text. */
export function shortCaseCopyRevision(revision: string | undefined): string {
    if (revision === undefined || revision.length < 12) {
        return revision ?? '—';
    }
    return `${revision.slice(0, 12)}…`;
}

/** Relative file label for the pilot dictionary. */
export function caseEditFileLabel(): string {
    return OPENFOAM_CASE_COPY_SUPPORTED_FILE;
}

/** Human label for a skip reason. */
export function caseCopySkipLabel(reason: string): string {
    switch (reason) {
        case 'time-directory':
            return 'time directory';
        case 'processor-tree':
            return 'processor tree';
        case 'unrelated-output':
            return 'output or unrelated entry';
        case 'unsupported-type':
            return 'unsupported file type';
        case 'include-outside-source':
            return 'include outside the case';
        case 'unresolved-include':
            return 'unresolved include';
        case 'missing-input':
            return 'missing input folder';
        case 'limit':
            return 'additional entries omitted';
        default:
            return reason;
    }
}
