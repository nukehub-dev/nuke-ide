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
 * OpenMC Studio → OpenFOAM Studio handoff seam.
 *
 * The command ids are the only cross-extension contract: OpenMC Studio never
 * imports OpenFOAM code and a build without OpenFOAM Studio hides the action.
 * The payload identifies the completed run; OpenFOAM Studio owns the mapping
 * dialog and the explicit preview/apply step.
 *
 * @module openmc-studio/browser/contributions
 */

/** OpenFOAM command that opens the OpenMC handoff dialog. */
export const OPENFOAM_HANDOFF_COMMAND_ID = 'nuke.openfoam.openHandoff';

/** OpenMC command that forwards the active run to OpenFOAM Studio. */
export const OPENMC_SEND_TO_OPENFOAM_COMMAND_ID = 'nuke.openmc.sendToOpenFoam';

/** Reason shown when the current project has no completed-run statepoint. */
export const OPENFOAM_HANDOFF_DISABLED_REASON = 'Run a simulation that writes a statepoint before sending to OpenFOAM Studio.';

/** Optional model inputs passed to the OpenFOAM handoff command. */
export interface OpenMcToOpenFoamPayload {
    /** Absolute statepoint path written by the completed run. */
    statepointPath: string;
    /** Directory with `model.xml` or the generated OpenMC XML inputs. */
    modelDirectory?: string;
    /** Absolute `.nuke-openmc` project path when the project is saved. */
    projectPath?: string;
}

/** Run and project context used to build a handoff payload. */
export interface OpenMcHandoffContext {
    /** Absolute statepoint path from the active run or loaded comparison entry. */
    statepointPath?: string;
    /** Directory that owns the run's OpenMC model inputs. */
    modelDirectory?: string;
    /** Absolute `.nuke-openmc` project path. */
    projectPath?: string;
}

/** Visibility, enablement, and payload for the Send to OpenFOAM action. */
export interface OpenMcOpenFoamAction {
    /** Whether OpenFOAM Studio registered its receiving command. */
    visible: boolean;
    /** Whether the run context carries a statepoint. */
    enabled: boolean;
    /** Inline reason when the action is visible but disabled. */
    reason?: string;
    /** Payload passed to the OpenFOAM command when enabled. */
    payload?: OpenMcToOpenFoamPayload;
}

/** Read one trimmed, non-empty path string. */
function cleanPath(value: string | undefined): string | undefined {
    const trimmed = value?.trim();
    return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

/** Whether the OpenFOAM handoff command is registered in this build. */
export function isOpenFoamHandoffAvailable(hasCommand: (commandId: string) => boolean): boolean {
    return hasCommand(OPENFOAM_HANDOFF_COMMAND_ID);
}

/** Build the handoff payload from the active run and project; `undefined` without a statepoint. */
export function buildOpenFoamHandoffPayload(context: OpenMcHandoffContext): OpenMcToOpenFoamPayload | undefined {
    const statepointPath = cleanPath(context.statepointPath);
    if (statepointPath === undefined) {
        return undefined;
    }
    const modelDirectory = cleanPath(context.modelDirectory);
    const projectPath = cleanPath(context.projectPath);
    return {
        statepointPath,
        ...(modelDirectory !== undefined ? { modelDirectory } : {}),
        ...(projectPath !== undefined ? { projectPath } : {})
    };
}

/** Read an untyped command argument without throwing on malformed input. */
export function parseOpenMcToOpenFoamPayload(value: unknown): OpenMcToOpenFoamPayload | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const record = value as Record<string, unknown>;
    return buildOpenFoamHandoffPayload({
        statepointPath: typeof record['statepointPath'] === 'string' ? record['statepointPath'] : undefined,
        modelDirectory: typeof record['modelDirectory'] === 'string' ? record['modelDirectory'] : undefined,
        projectPath: typeof record['projectPath'] === 'string' ? record['projectPath'] : undefined
    });
}

/** Resolve the visible/enabled state of the statepoint handoff action. */
export function resolveOpenMcToOpenFoamAction(
    hasCommand: (commandId: string) => boolean,
    context: OpenMcHandoffContext
): OpenMcOpenFoamAction {
    if (!isOpenFoamHandoffAvailable(hasCommand)) {
        return { visible: false, enabled: false };
    }
    const payload = buildOpenFoamHandoffPayload(context);
    if (payload === undefined) {
        return { visible: true, enabled: false, reason: OPENFOAM_HANDOFF_DISABLED_REASON };
    }
    return { visible: true, enabled: true, payload };
}

/** Batch number of an OpenMC statepoint file (`statepoint.h5` is batch 0). */
export function statepointBatch(filePath: string): number | undefined {
    const name = filePath
        .replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .pop();
    if (name === undefined) {
        return undefined;
    }
    const match = /^statepoint(?:\.(\d+))?\.h5$/i.exec(name);
    if (match === null) {
        return undefined;
    }
    return match[1] !== undefined ? Number(match[1]) : 0;
}

/** Pick the highest-batch statepoint from a list of files. */
export function pickLatestStatepoint(filePaths: readonly string[]): string | undefined {
    let latest: string | undefined;
    let latestBatch = -1;
    for (const filePath of filePaths) {
        const batch = statepointBatch(filePath);
        if (batch !== undefined && batch >= latestBatch) {
            latest = filePath;
            latestBatch = batch;
        }
    }
    return latest;
}

/** Directory that owns a file, preserving roots on POSIX and Windows paths. */
export function directoryOf(filePath: string): string | undefined {
    const trimmed = cleanPath(filePath)?.replace(/[\\/]+$/, '');
    if (trimmed === undefined) {
        return undefined;
    }
    const separatorIndex = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    if (separatorIndex < 0) {
        return undefined;
    }
    if (separatorIndex === 0) {
        return trimmed.slice(0, 1);
    }
    if (separatorIndex === 2 && /^[A-Za-z]:/.test(trimmed)) {
        return trimmed.slice(0, 3);
    }
    return trimmed.slice(0, separatorIndex);
}
