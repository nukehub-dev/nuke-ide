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
    OpenFOAMCaseCopyPreviewResult,
    OpenFOAMCaseCopyRecord,
    OpenFOAMCaseEditApplyResult,
    OpenFOAMCaseEditPreviewResult
} from '../../common/openfoam-case-copy';
import { OPENFOAM_CASE_COPY_SUPPORTED_ENTRY, OPENFOAM_CASE_COPY_SUPPORTED_FILE } from '../../common/openfoam-case-copy';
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

/** Parse the replacement input as a positive finite end time. */
export function parseEndTimeInput(value: string): number | undefined {
    const text = value.trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
        return undefined;
    }
    const parsed = Number(text);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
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
    return (
        preview !== undefined &&
        preview.success &&
        preview.readyToApply === true &&
        preview.diff !== undefined &&
        preview.span !== undefined &&
        typeof preview.copyRevision === 'string' &&
        typeof preview.contentHash === 'string' &&
        typeof preview.afterValue === 'number' &&
        preview.file === OPENFOAM_CASE_COPY_SUPPORTED_FILE &&
        preview.entry === OPENFOAM_CASE_COPY_SUPPORTED_ENTRY
    );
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
