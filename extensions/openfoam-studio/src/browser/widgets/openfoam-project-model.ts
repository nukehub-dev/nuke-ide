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
 * Pure mapping between the guided dashboard form and the durable
 * `.nuke-openfoam` project state.
 *
 * The form owns editable text, including temporary invalid values; the state
 * must stay valid. Every mapping therefore copies a numeric value only when it
 * parses, and opening a project derives the form's project name and output
 * directory from the recorded artifact paths.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as path from 'path';
import type { OpenFOAMCaseState } from '../../common/openfoam-state-schema';
import { OPENFOAM_PROJECT_SUFFIX } from '../../common/openfoam-state-schema';
import { createDefaultOpenFOAMForm, defaultOutputDirectory, OPENFOAM_DEFAULT_PROJECT_NAME } from './openfoam-dashboard-model';
import type { OpenFOAMDashboardForm } from './openfoam-dashboard-model';

/** Options for deriving the editable form from a project state. */
export interface OpenFOAMFormFromStateOptions {
    /** Workspace root used for the default output directory. */
    workspaceDirectory?: string;
    /** Explicit project path; falls back to the state's recorded project file. */
    projectPath?: string;
    /** Output directory to keep when the state has no recorded project. */
    fallbackOutputDirectory?: string;
}

/** Parse a finite positive number from form text. */
function positive(value: string): number | undefined {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Parse an integer greater than zero from form text. */
function positiveInteger(value: string): number | undefined {
    const parsed = Number(value.trim());
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Parse a 0-1 fraction from form text. */
function fraction(value: string): number | undefined {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : undefined;
}

/** Strip the project suffix from a file name. */
export function projectNameFromPath(projectPath: string | undefined): string | undefined {
    if (projectPath === undefined || projectPath.trim().length === 0) {
        return undefined;
    }
    const base = projectPath.replace(/\\/g, '/').split('/').pop() ?? '';
    const name = base.toLowerCase().endsWith(OPENFOAM_PROJECT_SUFFIX) ? base.slice(0, -OPENFOAM_PROJECT_SUFFIX.length) : base;
    return name.trim().length > 0 ? name : undefined;
}

/** Directory that owns a project file or case directory. */
function artifactDirectory(state: OpenFOAMCaseState): string | undefined {
    const projectFile = state.artifacts.projectFile?.trim();
    if (projectFile !== undefined && projectFile.length > 0) {
        return path.dirname(projectFile);
    }
    const caseDirectory = state.artifacts.caseDirectory?.trim();
    if (caseDirectory !== undefined && caseDirectory.length > 0) {
        return path.dirname(caseDirectory);
    }
    return undefined;
}

/**
 * Derive the editable guided form from a project state.
 *
 * The case name comes from the saved file name so Build and Save As keep
 * targeting the project the user opened; a state without a recorded file uses
 * the guided default. The metadata title is edited separately in the header.
 */
export function formFromState(state: OpenFOAMCaseState, options: OpenFOAMFormFromStateOptions = {}): OpenFOAMDashboardForm {
    const defaults = createDefaultOpenFOAMForm(options.workspaceDirectory);
    const zone = state.nuclearData?.zones?.[0];
    const recordedProject = options.projectPath ?? state.artifacts?.projectFile;
    const projectName = projectNameFromPath(recordedProject) ?? OPENFOAM_DEFAULT_PROJECT_NAME;
    const outputDirectory =
        artifactDirectory(state) ??
        options.fallbackOutputDirectory?.trim() ??
        defaultOutputDirectory(options.workspaceDirectory) ??
        defaults.outputDirectory;
    return {
        slabHeight: String(state.mesh?.length ?? defaults.slabHeight),
        axialCells: String(state.mesh?.cells ?? defaults.axialCells),
        crossSectionWidth: String(state.mesh?.crossSection?.[0] ?? defaults.crossSectionWidth),
        crossSectionDepth: String(state.mesh?.crossSection?.[1] ?? defaults.crossSectionDepth),
        endTime: String(state.run?.endTime ?? defaults.endTime),
        timeStep: String(state.run?.deltaT ?? defaults.timeStep),
        writeInterval: String(state.run?.writeInterval ?? defaults.writeInterval),
        fuelFraction: String(zone?.fuelFraction ?? defaults.fuelFraction),
        processes: String(state.run?.processes ?? defaults.processes),
        projectName,
        outputDirectory: outputDirectory.length > 0 ? outputDirectory : defaultOutputDirectory(options.workspaceDirectory)
    };
}

/**
 * Apply the editable form onto a copy of the project state.
 *
 * Invalid or empty values keep the previous state value, so the state never
 * becomes invalid mid-edit. Callers validate the form before building or
 * saving, which prevents those kept values from being written silently.
 */
export function applyFormToState(state: OpenFOAMCaseState, form: OpenFOAMDashboardForm): OpenFOAMCaseState {
    const next = JSON.parse(JSON.stringify(state)) as OpenFOAMCaseState;
    next.metadata.modified = new Date().toISOString();

    const length = positive(form.slabHeight);
    if (length !== undefined) {
        next.mesh.length = length;
    }
    const cells = positiveInteger(form.axialCells);
    if (cells !== undefined) {
        next.mesh.cells = cells;
    }
    const width = positive(form.crossSectionWidth);
    const depth = positive(form.crossSectionDepth);
    if (width !== undefined && depth !== undefined) {
        next.mesh.crossSection = [width, depth];
    }
    const endTime = positive(form.endTime);
    if (endTime !== undefined) {
        next.run.endTime = endTime;
    }
    const deltaT = positive(form.timeStep);
    if (deltaT !== undefined) {
        next.run.deltaT = deltaT;
    }
    const writeInterval = positive(form.writeInterval);
    if (writeInterval !== undefined) {
        next.run.writeInterval = writeInterval;
    }
    const processes = positiveInteger(form.processes);
    if (processes !== undefined) {
        next.run.processes = processes;
    }
    const fuelFraction = fraction(form.fuelFraction);
    if (fuelFraction !== undefined) {
        for (const zone of next.nuclearData.zones) {
            zone.fuelFraction = fuelFraction;
        }
    }
    return next;
}
