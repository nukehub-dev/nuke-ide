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
 * Run-readiness predicates for the FESTIM dashboard.
 *
 * Pure helpers computing the Setup Checklist items and overall readiness from
 * the current FESTIM state. The Results tab renders from these; the
 * predicates gate on error-severity {@link validateFestimState} findings in
 * each section (the same findings the dashboard already shows) plus a
 * structural presence check (a mesh with real vertices, at least one
 * material, and so on), so the readiness pill and the checklist can never
 * disagree with each other.
 *
 * @module festim-studio/common
 */

import {
    FestimMesh,
    FestimState,
    FestimTCallableValue,
    FestimValidationIssue,
    isTimeOnlyFestimExpression,
    validateFestimState
} from './festim-state-schema';
import { isHeatExportKind, isHeatOnlyProject } from './state-classification';

/** A single Setup Checklist entry. */
export interface FestimChecklistItem {
    /** Stable item identifier (also used as the list key). */
    id: string;
    /** Display label, also reported in the readiness `missing` list. */
    label: string;
    /** Whether the section is configured and error-free. */
    done: boolean;
    /** Short status text (count or the first validation error). */
    detail?: string;
    /** Dashboard tab identifier the chip jumps to when clicked (unset when done). */
    fixAction?: string;
}

/** Overall run readiness for the Results banner. */
export interface FestimReadiness {
    /** Whether every required checklist item is done. */
    ready: boolean;
    /** Labels of the incomplete items (empty when ready). */
    missing: string[];
}

/** Whether a value is a finite number. */
function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/** Whether a solver tolerance is a positive constant or a usable t-only callable. */
function isUsableTolerance(value: unknown): boolean {
    if (isFiniteNumber(value)) {
        return value > 0;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return record['kind'] === 'tCallable' && typeof record['expr'] === 'string' && isTimeOnlyFestimExpression(record['expr']);
}

/** Display a solver tolerance for the checklist detail. */
function describeTolerance(value: unknown): string {
    if (isFiniteNumber(value)) {
        return String(value);
    }
    const expr = typeof value === 'object' && value !== null ? (value as Partial<FestimTCallableValue>).expr : undefined;
    return typeof expr === 'string' ? `lambda t: ${expr}` : 'invalid';
}

/** Whether a vertex list has at least two finite, strictly increasing points. */
function isValidVertexList(vertices: unknown): vertices is number[] {
    if (!Array.isArray(vertices) || vertices.length < 2) {
        return false;
    }
    for (let index = 0; index < vertices.length; index += 1) {
        if (!isFiniteNumber(vertices[index])) {
            return false;
        }
        if (index > 0 && !(vertices[index] > vertices[index - 1])) {
            return false;
        }
    }
    return true;
}

/** Whether a mesh carries what its kind needs to be solved on. */
function isUsableMesh(mesh: FestimMesh): boolean {
    if (mesh.kind === 'mesh1d') {
        if (isValidVertexList(mesh.vertices)) {
            return true;
        }
        return (
            Array.isArray(mesh.blocks) && mesh.blocks.length > 0 && (mesh.blocks as unknown[]).every((block) => isValidVertexList(block))
        );
    }
    if (mesh.kind === 'xdmf') {
        return (
            typeof mesh.volumeFile === 'string' &&
            mesh.volumeFile.trim().length > 0 &&
            typeof mesh.facetFile === 'string' &&
            mesh.facetFile.trim().length > 0
        );
    }
    if (mesh.kind === 'dolfinx') {
        // The mesh itself is built outside the schema; presence is the signal.
        return true;
    }
    return false;
}

/**
 * Compute the Setup Checklist items in codegen order: mesh, materials,
 * species, sources, boundary conditions, temperature, settings, exports.
 * @param state - Current FESTIM state.
 * @returns One item per required section.
 */
export function computeSetupChecklist(state: FestimState): FestimChecklistItem[] {
    if (!state || typeof state !== 'object') {
        return [
            { id: 'mesh', label: 'Mesh', done: false, detail: 'No state', fixAction: 'mesh' },
            { id: 'materials', label: 'Materials', done: false, detail: 'No state', fixAction: 'materials' },
            { id: 'species', label: 'Species', done: false, detail: 'No state', fixAction: 'species-reactions' },
            { id: 'sources', label: 'Sources', done: false, detail: 'No state', fixAction: 'sources-ics' },
            { id: 'boundary-conditions', label: 'Boundary Conditions', done: false, detail: 'No state', fixAction: 'boundary-conditions' },
            { id: 'temperature', label: 'Temperature', done: false, detail: 'No state', fixAction: 'temperature-heat' },
            { id: 'settings', label: 'Settings', done: false, detail: 'No state', fixAction: 'settings' },
            { id: 'exports', label: 'Exports', done: false, detail: 'No state', fixAction: 'exports' }
        ];
    }

    const issues = validateFestimState(state).issues;
    const firstError = (category: FestimValidationIssue['category']): FestimValidationIssue | undefined =>
        issues.find((issue) => issue.category === category && issue.severity === 'error');

    const heatOnly = isHeatOnlyProject(state);
    const sourcesCount = heatOnly ? (state.sources ?? []).filter((entry) => entry.kind === 'heat').length : (state.sources?.length ?? 0);
    const conditionsCount = heatOnly
        ? (state.initialConditions ?? []).filter((entry) => entry.kind === 'temperature').length
        : (state.initialConditions?.length ?? 0);
    const boundaryConditionCount = heatOnly
        ? (state.boundaryConditions ?? []).filter((entry) => entry.kind === 'fixed-temperature' || entry.kind === 'heat-flux').length
        : (state.boundaryConditions?.length ?? 0);
    const exportCount = heatOnly
        ? (state.exports ?? []).filter((entry) => isHeatExportKind(entry.kind)).length
        : (state.exports?.length ?? 0);
    const temperatureCount = (state.temperature?.length ?? 0) + (state.heatProblem?.length ?? 0) + (state.coupledProblem?.length ?? 0);
    // A heat-only case solves with the heat problem's settings when they are authored.
    const settings = heatOnly ? (state.heatProblem[0]?.settings ?? state.settings) : state.settings;
    // A steady boundary-value problem is fully specified by its boundary
    // conditions; sources and initial conditions are transient-case inputs.
    const steadyBoundaryValueCase = settings.transient !== true && boundaryConditionCount > 0;
    const settingsUsable =
        isUsableTolerance(settings.atol) &&
        isUsableTolerance(settings.rtol) &&
        Number.isInteger(settings.maxIterations) &&
        settings.maxIterations >= 1 &&
        (!settings.transient || (isFiniteNumber(settings.finalTime) && settings.finalTime > 0));

    const items: FestimChecklistItem[] = [
        {
            id: 'mesh',
            label: 'Mesh',
            done: (state.mesh?.some((entry) => isUsableMesh(entry)) ?? false) && firstError('mesh') === undefined,
            detail:
                firstError('mesh') !== undefined
                    ? firstError('mesh')?.message
                    : (state.mesh?.some((entry) => isUsableMesh(entry)) ?? false)
                      ? `${state.mesh.length} mesh${state.mesh.length === 1 ? '' : 'es'}`
                      : 'Not configured',
            fixAction: 'mesh'
        },
        {
            id: 'materials',
            label: 'Materials',
            done: (state.materials?.length ?? 0) > 0 && firstError('materials') === undefined,
            detail:
                firstError('materials') !== undefined
                    ? firstError('materials')?.message
                    : (state.materials?.length ?? 0) > 0
                      ? `${state.materials.length} defined`
                      : 'Not configured',
            fixAction: 'materials'
        },
        {
            id: 'species',
            label: 'Species',
            done: heatOnly || ((state.species?.length ?? 0) > 0 && firstError('species') === undefined),
            detail:
                firstError('species') !== undefined
                    ? firstError('species')?.message
                    : heatOnly
                      ? 'No species — heat-only'
                      : (state.species?.length ?? 0) > 0
                        ? `${state.species.length} defined`
                        : 'Not configured',
            fixAction: 'species-reactions'
        },
        {
            id: 'sources',
            label: 'Sources',
            done:
                (sourcesCount + conditionsCount > 0 || steadyBoundaryValueCase) &&
                firstError('sources') === undefined &&
                firstError('initialConditions') === undefined,
            detail:
                firstError('sources') !== undefined
                    ? firstError('sources')?.message
                    : sourcesCount > 0
                      ? `${sourcesCount} source${sourcesCount === 1 ? '' : 's'}${conditionsCount > 0 ? `, ${conditionsCount} initial conditions` : ''}`
                      : conditionsCount > 0
                        ? `${conditionsCount} initial conditions`
                        : steadyBoundaryValueCase
                          ? 'Steady boundary-value case'
                          : 'Not configured',
            fixAction: 'sources-ics'
        },
        {
            id: 'boundary-conditions',
            label: 'Boundary Conditions',
            done: boundaryConditionCount > 0 && firstError('boundaryConditions') === undefined,
            detail:
                firstError('boundaryConditions') !== undefined
                    ? firstError('boundaryConditions')?.message
                    : boundaryConditionCount > 0
                      ? `${boundaryConditionCount} defined`
                      : heatOnly
                        ? 'No heat boundary condition'
                        : 'Not configured',
            fixAction: 'boundary-conditions'
        },
        {
            id: 'temperature',
            label: 'Temperature',
            done: temperatureCount > 0 && firstError('temperature') === undefined,
            detail:
                firstError('temperature') !== undefined
                    ? firstError('temperature')?.message
                    : temperatureCount > 0
                      ? `${temperatureCount} defined`
                      : 'Not configured',
            fixAction: 'temperature-heat'
        },
        {
            id: 'settings',
            label: 'Settings',
            done: settingsUsable && firstError('settings') === undefined,
            detail:
                firstError('settings') !== undefined
                    ? firstError('settings')?.message
                    : settingsUsable
                      ? `atol ${describeTolerance(settings.atol)}, rtol ${describeTolerance(settings.rtol)}`
                      : 'Tolerances or final time missing',
            fixAction: 'settings'
        },
        {
            id: 'exports',
            label: 'Exports',
            done: exportCount > 0 && firstError('exports') === undefined,
            detail:
                firstError('exports') !== undefined
                    ? firstError('exports')?.message
                    : exportCount > 0
                      ? `${exportCount} defined`
                      : heatOnly
                        ? 'No temperature or custom-field export'
                        : 'Not configured',
            fixAction: 'exports'
        }
    ];

    return items.map((item) => (item.done ? { ...item, fixAction: undefined } : item));
}

/**
 * Compute overall run readiness from an already-computed checklist.
 * @param items - Checklist items, typically from {@link computeSetupChecklist}.
 * @returns Readiness with the labels of the incomplete items.
 */
export function computeReadinessFromChecklist(items: readonly FestimChecklistItem[]): FestimReadiness {
    const missing = items.filter((item) => !item.done).map((item) => item.label);
    return { ready: missing.length === 0, missing };
}

/**
 * Compute overall run readiness from the Setup Checklist.
 * @param state - Current FESTIM state.
 * @returns Readiness with the labels of the incomplete items.
 */
export function computeReadiness(state: FestimState): FestimReadiness {
    return computeReadinessFromChecklist(computeSetupChecklist(state));
}
