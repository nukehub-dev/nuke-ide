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
 * OpenMC handoff command arguments.
 *
 * Shared, pure contract for the `nuke.festim.openMcHandoff` command. OpenMC
 * Studio passes a statepoint path plus an optional tally selection; the
 * Command Palette and the NukeAI sidebar action use the same parser.
 *
 * @module festim-studio/common
 */

/** Command id used by OpenMC Studio to detect the FESTIM handoff entry. */
export const OPENMC_HANDOFF_COMMAND_ID = 'nuke.festim.openMcHandoff';

/** Optional Command Palette / OpenMC Studio arguments for the handoff dialog. */
export interface OpenMcHandoffCommandArgs {
    /** Absolute statepoint path to preselect. */
    statepointPath?: string;
    /** Tally id to preselect. */
    tallyId?: number;
    /** Score to preselect. */
    score?: string;
}

/** Read a non-empty string argument. */
function readString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** Sanitize untyped command arguments without throwing on malformed input. */
export function parseOpenMcHandoffCommandArgs(value: unknown): OpenMcHandoffCommandArgs {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    const record = value as Record<string, unknown>;
    const parsed: OpenMcHandoffCommandArgs = {};
    const statepointPath = readString(record['statepointPath']) ?? readString(record['openmcStatepointPath']);
    if (statepointPath !== undefined) {
        parsed.statepointPath = statepointPath;
    }
    const tallyId = record['tallyId'];
    if (typeof tallyId === 'number' && Number.isInteger(tallyId) && tallyId >= 1) {
        parsed.tallyId = tallyId;
    }
    const score = readString(record['score']);
    if (score !== undefined) {
        parsed.score = score;
    }
    return parsed;
}
