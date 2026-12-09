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
 * Project-level Results preferences shared by validation, storage, and the
 * browser model.
 *
 * The pinned reference is a saved attempt id, never a case or result path, so
 * opening a project can resolve it against the current saved-run inventory.
 *
 * @module openfoam-studio/common
 */

/** Maximum length of an attempt display name. */
export const OPENFOAM_RUN_NAME_MAX_LENGTH = 80;

/** Maximum length of attempt notes. */
export const OPENFOAM_RUN_NOTES_MAX_LENGTH = 2000;

/** Safe saved-attempt id used by preferences and display updates. */
export const OPENFOAM_RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

/** Results preferences stored in the `.nuke-openfoam` project. */
export interface OpenFOAMResultsPreferences {
    /** Saved attempt pinned as the comparison reference. */
    referenceRunId?: string;
}

/** True for a saved-attempt id that cannot traverse or name a hidden entry. */
export function isOpenFOAMRunId(value: unknown): value is string {
    return typeof value === 'string' && OPENFOAM_RUN_ID_PATTERN.test(value);
}

/** True for a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate Results preferences from a project document.
 *
 * Absent preferences are valid. When `referenceRunId` is present it must be a
 * non-empty safe id of at most 100 characters.
 */
export function isOpenFOAMResultsPreferences(value: unknown): value is OpenFOAMResultsPreferences {
    if (!isRecord(value)) {
        return false;
    }
    return value.referenceRunId === undefined || isOpenFOAMRunId(value.referenceRunId);
}

/** C0 control characters and DEL are not allowed in a display name. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * Trim and validate an attempt display name.
 *
 * Returns the trimmed name, `''` when the input clears the name, or
 * `undefined` when the input is not a string, is longer than 80 characters, or
 * contains a control character.
 */
export function normalizeOpenFOAMRunName(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const name = value.trim();
    if (name.length === 0) {
        return '';
    }
    return name.length <= OPENFOAM_RUN_NAME_MAX_LENGTH && !CONTROL_CHARACTERS.test(name) ? name : undefined;
}

/**
 * Trim and validate attempt notes.
 *
 * Returns the trimmed notes, `''` when the input clears the notes, or
 * `undefined` when the input is not a string or is longer than 2000
 * characters. Newlines stay available for multi-line notes.
 */
export function normalizeOpenFOAMRunNotes(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const notes = value.trim();
    return notes.length <= OPENFOAM_RUN_NOTES_MAX_LENGTH ? notes : undefined;
}
