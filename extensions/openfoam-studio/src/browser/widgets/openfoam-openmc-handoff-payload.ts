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
 * Local payload contract for the OpenMC Studio → OpenFOAM Studio handoff.
 *
 * The sender owns the command; this module only parses the neutral payload so
 * a malformed value becomes a returned finding. It never imports OpenMC code,
 * converts a statepoint, or starts a solver.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { OpenFOAMFinding } from '../../common/openfoam-state-schema';

/** Payload accepted by the `nuke.openfoam.openHandoff` command. */
export interface OpenFOAMOpenMcHandoffPayload {
    /** OpenMC statepoint `.h5` carrying the multi-group tallies. */
    statepointPath: string;
    /** Directory with `model.xml` or the legacy OpenMC XML set. */
    modelDirectory?: string;
    /** Optional `.nuke-openfoam` project that should receive the patched copy. */
    projectPath?: string;
}

/** Result of parsing the sender payload. */
export type OpenFOAMOpenMcHandoffPayloadResult =
    { ok: true; payload: OpenFOAMOpenMcHandoffPayload } | { ok: false; message: string; findings: OpenFOAMFinding[] };

/** Control characters are never valid in the payload paths. */
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;

/** Parse an optional path field. */
function optionalPath(value: unknown, field: string): { ok: true; value?: string } | { ok: false; message: string } {
    if (value === undefined || value === null) {
        return { ok: true };
    }
    if (typeof value !== 'string') {
        return { ok: false, message: `${field} must be a path string.` };
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        return { ok: true };
    }
    if (CONTROL_CHARACTER_PATTERN.test(trimmed)) {
        return { ok: false, message: `${field} must not contain control characters.` };
    }
    return { ok: true, value: trimmed };
}

/**
 * Parse the OpenMC Studio sender payload.
 *
 * A statepoint path is mandatory; the model directory and project path are
 * optional. Malformed values return one `openfoam.invalid-openmc-handoff-payload`
 * finding so the dashboard can show it inline without throwing.
 */
export function parseOpenFoamHandoffPayload(value: unknown): OpenFOAMOpenMcHandoffPayloadResult {
    const invalid = (message: string): OpenFOAMOpenMcHandoffPayloadResult => ({
        ok: false,
        message,
        findings: [
            {
                severity: 'error',
                code: 'openfoam.invalid-openmc-handoff-payload',
                message,
                suggestion: 'Send the statepoint path from OpenMC Studio results again.'
            }
        ]
    });
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return invalid('The OpenMC handoff payload is missing.');
    }
    const record = value as Record<string, unknown>;
    const statepoint = optionalPath(record.statepointPath, 'The statepoint path');
    if (!statepoint.ok) {
        return invalid(statepoint.message);
    }
    if (statepoint.value === undefined) {
        return invalid('The OpenMC handoff payload has no statepoint path.');
    }
    const modelDirectory = optionalPath(record.modelDirectory, 'The model directory');
    if (!modelDirectory.ok) {
        return invalid(modelDirectory.message);
    }
    const projectPath = optionalPath(record.projectPath, 'The project path');
    if (!projectPath.ok) {
        return invalid(projectPath.message);
    }
    // The sender's projectPath is its own `.nuke-openmc` project. Only an
    // OpenFOAM project path may become the handoff target; anything else is
    // ignored so the active `.nuke-openfoam` project stays authoritative.
    const openfoamProjectPath =
        projectPath.value !== undefined && projectPath.value.toLowerCase().endsWith('.nuke-openfoam') ? projectPath.value : undefined;
    return {
        ok: true,
        payload: {
            statepointPath: statepoint.value,
            ...(modelDirectory.value === undefined ? {} : { modelDirectory: modelDirectory.value }),
            ...(openfoamProjectPath === undefined ? {} : { projectPath: openfoamProjectPath })
        }
    };
}
