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
 * OpenMC Studio → FESTIM handoff seam.
 *
 * The command id is the only cross-extension contract: OpenMC Studio never
 * imports FESTIM code and a build without FESTIM simply hides the action.
 * Arguments preselect the loaded statepoint; the FESTIM dialog owns tally
 * selection and confirmation.
 *
 * @module openmc-studio/browser/contributions
 */

/** FESTIM command that opens the OpenMC handoff dialog. */
export const FESTIM_OPENMC_HANDOFF_COMMAND_ID = 'nuke.festim.openMcHandoff';

/** Optional arguments passed to the FESTIM handoff command. */
export interface FestimHandoffArgs {
    /** Absolute statepoint path to preselect. */
    statepointPath: string;
    /** Optional tally id to preselect. */
    tallyId?: number;
    /** Optional score to preselect. */
    score?: string;
}

/** Whether the FESTIM handoff command is registered in this build. */
export function isFestimHandoffAvailable(hasCommand: (commandId: string) => boolean): boolean {
    return hasCommand(FESTIM_OPENMC_HANDOFF_COMMAND_ID);
}

/** Build the handoff arguments for one loaded statepoint. */
export function buildFestimHandoffArgs(statepointPath: string, tallyId?: number, score?: string): FestimHandoffArgs {
    return {
        statepointPath,
        ...(tallyId !== undefined ? { tallyId } : {}),
        ...(score !== undefined && score.trim().length > 0 ? { score: score.trim() } : {})
    };
}
