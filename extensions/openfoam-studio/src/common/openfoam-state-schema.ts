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
 * OpenFOAM Studio project state.
 *
 * The durable artifact is a NukeIDE-owned `.nuke-openfoam` JSON project. It
 * carries structured nuclear case data only; raw OpenFOAM dictionaries are
 * written by the Python API bridge, never authored in the project.
 *
 * @module openfoam-studio/common
 */

import { validOpenFOAMSamples, type OpenFOAMSample } from './openfoam-sampling';
import { isOpenFOAMResultsPreferences, type OpenFOAMResultsPreferences } from './openfoam-results';
import { normalizeNukeToolchainId } from 'nuke-core/lib/common/toolchain-protocol';

/** Current `.nuke-openfoam` state schema version. */
export const OPENFOAM_STATE_SCHEMA_VERSION = '0.1.0';

/** Project file suffix. */
export const OPENFOAM_PROJECT_SUFFIX = '.nuke-openfoam';

/** Maximum guided mesh cell count, mirroring the custom-case bound. */
export const OPENFOAM_MAX_MESH_CELLS = 2_000_000;

/** Maximum guided MPI process count, mirroring the custom-case bound. */
export const OPENFOAM_MAX_PROCESSES = 64;

/** Solvers supported by the bridge. */
export type OpenFOAMSolver = 'GeN-Foam' | 'OFFBEAT';

/** Known template ids exposed by the tutorial catalog. */
export const OPENFOAM_TEMPLATE_IDS = [
    'slab-1d-1g',
    '2d-fftf',
    '3d-small-esfr',
    'msr',
    'htgr',
    'sfr',
    'offbeat-fuel-pin',
    'generic-pwr',
    'triso-benchmark'
] as const;

/** Template id union derived from {@link OPENFOAM_TEMPLATE_IDS}. */
export type OpenFOAMTemplateId = (typeof OPENFOAM_TEMPLATE_IDS)[number];

/** Finding severity shared by validation and backend results. */
export type OpenFOAMFindingSeverity = 'error' | 'warning' | 'info';

/** One validation or backend finding. */
export interface OpenFOAMFinding {
    /** Severity used by shared finding rows. */
    severity: OpenFOAMFindingSeverity;
    /** Stable machine-readable code (`openfoam.*`). */
    code: string;
    /** Human-readable message. */
    message: string;
    /** Suggested fix. */
    suggestion?: string;
    /** State or filesystem path the finding refers to. */
    path?: string;
}

/** Boundary condition classes supported by the guided case. */
export type OpenFOAMBoundaryKind = 'zeroGradient' | 'fixedValue' | 'wall' | 'symmetry';

/** One boundary patch entry. */
export interface OpenFOAMBoundaryCondition {
    /** Patch name as written by the case builder. */
    patch: string;
    /** Boundary class. */
    kind: OpenFOAMBoundaryKind;
    /** Value for `fixedValue` patches. */
    value?: number;
}

/** Structured block-mesh description. */
export interface OpenFOAMMeshState {
    /** Mesh source; the guided case uses a block mesh. */
    kind: 'blockMesh';
    /** OpenFOAM region name. */
    region: string;
    /** Slab height in metres. */
    length: number;
    /** Cross-section width and depth in metres. */
    crossSection: [number, number];
    /** Axial cell count. */
    cells: number;
}

/** One nuclear-data zone. Vectors are per energy group; delayed vectors are per delayed group. */
export interface OpenFOAMNuclearDataZone {
    /** Zone name matching a mesh cell zone. */
    name: string;
    /** Fuel fraction (0-1). */
    fuelFraction: number;
    /** Removal cross section per energy group. */
    removalXS: number[];
    /** Nu-fission cross section per energy group. */
    nuFissionXS: number[];
    /** Power cross section per energy group. */
    powerXS: number[];
    /** P0 scattering matrix (`[group][group]`). */
    scatteringMatrixP0: number[][];
    /** Discontinuity factor per energy group. */
    discFactor: number[];
    /** Prompt fission spectrum per energy group. */
    chiPrompt: number[];
    /** Delayed fission spectrum per energy group. */
    chiDelayed: number[];
    /** Inverse velocity per energy group. */
    inverseVelocity: number[];
    /** Diffusion coefficient per energy group. */
    diffusionCoefficient: number[];
    /** Integral flux per energy group. */
    integralFlux: number[];
    /** Decay constant per delayed group. */
    decayConstant: number[];
    /** Delayed fraction per delayed group. */
    delayedFraction: number[];
}

/** Where a nuclear-data state came from when it was converted from OpenMC. */
export interface OpenFOAMNuclearDataProvenance {
    /** Source application; only OpenMC conversions are recorded. */
    source: 'openmc';
    /** OpenMC statepoint the cross sections were read from. */
    statepointPath: string;
    /** OpenMC model directory used to resolve the selected domains. */
    modelDirectory: string;
    /** Nuclear-data state name at conversion time. */
    stateName: string;
}

/** Nuclear-data state. */
export interface OpenFOAMNuclearDataState {
    /** Nuclear-data state name. */
    stateName: string;
    /** Zones in this state. */
    zones: OpenFOAMNuclearDataZone[];
    /** Optional OpenMC handoff provenance; absent for authored or guided data. */
    provenance?: OpenFOAMNuclearDataProvenance;
}

/** Time and process controls. */
export interface OpenFOAMRunSettings {
    /** End time in seconds. */
    endTime: number;
    /** Initial time step in seconds. */
    deltaT: number;
    /** Write interval. */
    writeInterval: number;
    /** OpenFOAM write control. */
    writeControl: string;
    /** Whether the solver may adjust the time step. */
    adjustTimeStep: boolean;
    /** MPI process count. */
    processes: number;
}

/** Artifact paths recorded after a build or run. */
export interface OpenFOAMArtifacts {
    /** Generated OpenFOAM case directory. */
    caseDirectory?: string;
    /** `.nuke-openfoam` project file. */
    projectFile?: string;
    /** Solver log file. */
    logFile?: string;
}

/** Project metadata. */
export interface OpenFOAMCaseMetadata {
    /** Project name. */
    name: string;
    /** Optional description. */
    description?: string;
    /** ISO creation timestamp. */
    created: string;
    /** ISO modification timestamp. */
    modified: string;
}

/** Complete `.nuke-openfoam` project state. */
export interface OpenFOAMCaseState {
    sampling?: OpenFOAMSample[];
    /** Results preferences such as the pinned reference attempt. */
    results?: OpenFOAMResultsPreferences;
    /** Logical toolchain id resolved by the machine-local toolchain registry. */
    toolchainId?: string;
    /** Project metadata. */
    metadata: OpenFOAMCaseMetadata;
    /** Neutronics or fuel-performance solver. */
    solver: OpenFOAMSolver;
    /** Template id. */
    templateId: string;
    /** Mesh description. */
    mesh: OpenFOAMMeshState;
    /** Nuclear data. */
    nuclearData: OpenFOAMNuclearDataState;
    /** Boundary conditions. */
    boundaryConditions: OpenFOAMBoundaryCondition[];
    /** Run settings. */
    run: OpenFOAMRunSettings;
    /** Artifact paths. */
    artifacts: OpenFOAMArtifacts;
}

/** Guided one-group slab cross sections from the foamForNuclear tutorial. */
const GUIDED_ONE_GROUP_ZONE: OpenFOAMNuclearDataZone = {
    name: 'zone0',
    fuelFraction: 0.4,
    removalXS: [5.0082],
    nuFissionXS: [5.5675],
    powerXS: [1],
    scatteringMatrixP0: [[0.1]],
    discFactor: [1],
    chiPrompt: [1],
    chiDelayed: [1],
    inverseVelocity: [7.1e-8],
    diffusionCoefficient: [0.1275],
    integralFlux: [1],
    decayConstant: [0.0125371, 0.0300828, 0.109879, 0.325484, 1.3036, 9.51817],
    delayedFraction: [7.2315e-5, 0.000609661, 0.000471181, 0.00118907, 0.000445487, 9.58515e-5]
};

/**
 * Create the default guided state.
 *
 * The guided `slab-1d-1g` case is a 1.5 m, 150-cell one-group diffusion slab
 * with the foamForNuclear tutorial cross sections. Other known template ids
 * return the same guided scaffold; buildable templates replace it with their
 * builder state after a build.
 */
export function createDefaultOpenFOAMState(templateId: string = 'slab-1d-1g'): OpenFOAMCaseState {
    const now = new Date().toISOString();
    return {
        metadata: {
            name: templateId === 'slab-1d-1g' ? 'Guided 1D slab' : templateId,
            description: 'One-group neutron diffusion in a 1D reactor slab.',
            created: now,
            modified: now
        },
        solver: 'GeN-Foam',
        templateId,
        mesh: {
            kind: 'blockMesh',
            region: 'neutroRegion',
            length: 1.5,
            crossSection: [0.1, 0.1],
            cells: 150
        },
        nuclearData: {
            stateName: 'reference',
            zones: [cloneGuidedZone()]
        },
        boundaryConditions: [
            { patch: 'walls', kind: 'zeroGradient' },
            { patch: 'top', kind: 'fixedValue', value: 0 },
            { patch: 'bottom', kind: 'fixedValue', value: 0 }
        ],
        run: {
            endTime: 1,
            deltaT: 1e-9,
            writeInterval: 1,
            writeControl: 'adjustableRunTime',
            adjustTimeStep: true,
            processes: 1
        },
        artifacts: {}
    };
}

/** Deep-copy the guided zone so callers never share mutable arrays. */
function cloneGuidedZone(): OpenFOAMNuclearDataZone {
    return {
        ...GUIDED_ONE_GROUP_ZONE,
        removalXS: [...GUIDED_ONE_GROUP_ZONE.removalXS],
        nuFissionXS: [...GUIDED_ONE_GROUP_ZONE.nuFissionXS],
        powerXS: [...GUIDED_ONE_GROUP_ZONE.powerXS],
        scatteringMatrixP0: GUIDED_ONE_GROUP_ZONE.scatteringMatrixP0.map((row) => [...row]),
        discFactor: [...GUIDED_ONE_GROUP_ZONE.discFactor],
        chiPrompt: [...GUIDED_ONE_GROUP_ZONE.chiPrompt],
        chiDelayed: [...GUIDED_ONE_GROUP_ZONE.chiDelayed],
        inverseVelocity: [...GUIDED_ONE_GROUP_ZONE.inverseVelocity],
        diffusionCoefficient: [...GUIDED_ONE_GROUP_ZONE.diffusionCoefficient],
        integralFlux: [...GUIDED_ONE_GROUP_ZONE.integralFlux],
        decayConstant: [...GUIDED_ONE_GROUP_ZONE.decayConstant],
        delayedFraction: [...GUIDED_ONE_GROUP_ZONE.delayedFraction]
    };
}

/** Per-energy-group vector fields on a nuclear-data zone. */
const GROUP_VECTOR_KEYS = [
    'removalXS',
    'nuFissionXS',
    'powerXS',
    'discFactor',
    'chiPrompt',
    'chiDelayed',
    'inverseVelocity',
    'diffusionCoefficient',
    'integralFlux'
] as const;

/** True for a finite number. */
function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/** True for a positive integer. */
function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** True for a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Push a finding. */
function push(findings: OpenFOAMFinding[], code: string, message: string, path?: string, suggestion?: string): void {
    findings.push({
        severity: 'error',
        code,
        message,
        ...(path === undefined ? {} : { path }),
        ...(suggestion === undefined ? {} : { suggestion })
    });
}

/**
 * Validate a project state.
 *
 * Returns stable `openfoam.*` findings for an unknown solver or template,
 * non-positive mesh/run values, missing or mismatched nuclear-data vectors,
 * duplicate patches, and unsupported boundary conditions. An empty array means
 * the state can be sent to the builder.
 */
export function validateOpenFOAMState(state: OpenFOAMCaseState): OpenFOAMFinding[] {
    const findings: OpenFOAMFinding[] = [];
    if (!isRecord(state)) {
        push(findings, 'openfoam.missing-state', 'Project state is required.');
        return findings;
    }
    const solver = (state as { solver?: unknown }).solver;
    if (solver !== 'GeN-Foam' && solver !== 'OFFBEAT') {
        push(findings, 'openfoam.invalid-solver', `Unknown solver '${String(solver)}'.`, 'solver', 'Choose GeN-Foam or OFFBEAT.');
    }
    const templateId = (state as { templateId?: unknown }).templateId;
    if (typeof templateId !== 'string' || templateId.trim().length === 0) {
        push(findings, 'openfoam.missing-template', 'A case template is required.', 'templateId');
    } else if (!(OPENFOAM_TEMPLATE_IDS as readonly string[]).includes(templateId)) {
        push(
            findings,
            'openfoam.invalid-template',
            `Unknown template '${templateId}'.`,
            'templateId',
            `Use one of: ${OPENFOAM_TEMPLATE_IDS.join(', ')}.`
        );
    }
    const metadata = (state as { metadata?: unknown }).metadata;
    if (!isRecord(metadata) || typeof metadata.name !== 'string' || metadata.name.trim().length === 0) {
        push(findings, 'openfoam.missing-metadata-name', 'A project name is required.', 'metadata.name');
    }

    validateMesh((state as { mesh?: unknown }).mesh, findings);
    validateNuclearData((state as { nuclearData?: unknown }).nuclearData, findings);
    validateBoundaryConditions((state as { boundaryConditions?: unknown }).boundaryConditions, findings);
    validateRunSettings((state as { run?: unknown }).run, findings);
    if (state.sampling !== undefined && !validOpenFOAMSamples(state.sampling)) {
        push(findings, 'openfoam.invalid-sampling', 'Check the named point and plane definitions.', 'sampling');
    }
    if (state.results !== undefined && !isOpenFOAMResultsPreferences(state.results)) {
        push(
            findings,
            'openfoam.invalid-results-preferences',
            'Check the reference attempt and saved comparison.',
            'results',
            'Clear the reference or choose a saved run from the current Results list.'
        );
    }
    if (state.toolchainId !== undefined && normalizeNukeToolchainId(state.toolchainId) === undefined) {
        push(
            findings,
            'openfoam.invalid-toolchain-id',
            'Choose a valid toolchain from the Environment card.',
            'toolchainId',
            'Clear the project toolchain pin to use the global or detected toolchain.'
        );
    }

    return findings;
}

/** Validate mesh dimensions and resolution. */
function validateMesh(mesh: unknown, findings: OpenFOAMFinding[]): void {
    if (!isRecord(mesh)) {
        push(findings, 'openfoam.missing-mesh', 'A block mesh is required.', 'mesh');
        return;
    }
    if (mesh.kind !== 'blockMesh') {
        push(findings, 'openfoam.invalid-mesh', "Only 'blockMesh' is supported.", 'mesh.kind');
    }
    if (typeof mesh.region !== 'string' || mesh.region.trim().length === 0) {
        push(findings, 'openfoam.missing-mesh-region', 'A mesh region name is required.', 'mesh.region');
    }
    if (!isFiniteNumber(mesh.length) || mesh.length <= 0) {
        push(findings, 'openfoam.invalid-mesh-length', 'Mesh length must be positive.', 'mesh.length');
    }
    const crossSection = mesh.crossSection;
    if (!Array.isArray(crossSection) || crossSection.length !== 2 || !crossSection.every((value) => isFiniteNumber(value) && value > 0)) {
        push(findings, 'openfoam.invalid-mesh-cross-section', 'Mesh cross-section must be two positive dimensions.', 'mesh.crossSection');
    }
    if (!isPositiveInteger(mesh.cells) || mesh.cells > OPENFOAM_MAX_MESH_CELLS) {
        push(
            findings,
            'openfoam.invalid-mesh-cells',
            `Mesh cells must be a positive integer up to ${OPENFOAM_MAX_MESH_CELLS}.`,
            'mesh.cells'
        );
    }
}

/** Validate nuclear-data zones and their group vectors. */
function validateNuclearData(nuclearData: unknown, findings: OpenFOAMFinding[]): void {
    if (!isRecord(nuclearData)) {
        push(findings, 'openfoam.missing-nuclear-data', 'Nuclear data is required.', 'nuclearData');
        return;
    }
    if (typeof nuclearData.stateName !== 'string' || nuclearData.stateName.trim().length === 0) {
        push(findings, 'openfoam.missing-nuclear-data', 'A nuclear-data state name is required.', 'nuclearData.stateName');
    }
    validateNuclearDataProvenance(nuclearData.provenance, findings);
    const zones = nuclearData.zones;
    if (!Array.isArray(zones) || zones.length === 0) {
        push(findings, 'openfoam.missing-nuclear-data', 'At least one nuclear-data zone is required.', 'nuclearData.zones');
        return;
    }
    const zoneNames = new Set<string>();
    zones.forEach((zone, index) => {
        const path = `nuclearData.zones[${index}]`;
        if (!isRecord(zone)) {
            push(findings, 'openfoam.invalid-nuclear-data', 'Nuclear-data zone must be an object.', path);
            return;
        }
        if (typeof zone.name !== 'string' || zone.name.trim().length === 0) {
            push(findings, 'openfoam.invalid-nuclear-data', 'Zone name is required.', `${path}.name`);
        } else if (zoneNames.has(zone.name)) {
            push(findings, 'openfoam.duplicate-nuclear-zone', `Duplicate zone '${zone.name}'.`, `${path}.name`);
        } else {
            zoneNames.add(zone.name);
        }
        if (!isFiniteNumber(zone.fuelFraction) || zone.fuelFraction < 0 || zone.fuelFraction > 1) {
            push(findings, 'openfoam.invalid-nuclear-data', 'Fuel fraction must be between 0 and 1.', `${path}.fuelFraction`);
        }
        const removal = zone.removalXS;
        const groupCount = Array.isArray(removal) ? removal.length : 0;
        if (groupCount === 0) {
            push(findings, 'openfoam.invalid-nuclear-data', 'At least one energy group is required.', `${path}.removalXS`);
        }
        for (const key of GROUP_VECTOR_KEYS) {
            const vector = zone[key];
            if (!Array.isArray(vector) || vector.length !== groupCount || !vector.every((value) => isFiniteNumber(value))) {
                push(
                    findings,
                    'openfoam.invalid-nuclear-data',
                    `${key} must have ${groupCount || 'one'} finite value(s) per energy group.`,
                    `${path}.${key}`
                );
            }
        }
        const matrix = zone.scatteringMatrixP0;
        if (
            !Array.isArray(matrix) ||
            matrix.length !== groupCount ||
            !matrix.every((row) => Array.isArray(row) && row.length === groupCount && row.every((value) => isFiniteNumber(value)))
        ) {
            push(
                findings,
                'openfoam.invalid-nuclear-data',
                `scatteringMatrixP0 must be a ${groupCount || 1}x${groupCount || 1} finite matrix.`,
                `${path}.scatteringMatrixP0`
            );
        }
        const decay = zone.decayConstant;
        const delayed = zone.delayedFraction;
        const delayedCount = Array.isArray(decay) ? decay.length : 0;
        if (
            delayedCount === 0 ||
            !Array.isArray(decay) ||
            !Array.isArray(delayed) ||
            delayed.length !== delayedCount ||
            !decay.every((value) => isFiniteNumber(value)) ||
            !delayed.every((value) => isFiniteNumber(value))
        ) {
            push(findings, 'openfoam.invalid-nuclear-data', 'Delayed-group vectors must be non-empty and the same length.', path);
        }
    });
}

/** Validate optional OpenMC provenance paths. */
function validateNuclearDataProvenance(provenance: unknown, findings: OpenFOAMFinding[]): void {
    if (provenance === undefined) {
        return;
    }
    if (!isRecord(provenance)) {
        push(findings, 'openfoam.invalid-nuclear-data', 'Nuclear-data provenance must be an object.', 'nuclearData.provenance');
        return;
    }
    if (provenance.source !== 'openmc') {
        push(
            findings,
            'openfoam.invalid-nuclear-data',
            "Nuclear-data provenance source must be 'openmc'.",
            'nuclearData.provenance.source'
        );
    }
    for (const key of ['statepointPath', 'modelDirectory', 'stateName'] as const) {
        const value = provenance[key];
        if (typeof value !== 'string' || value.trim().length === 0) {
            push(
                findings,
                'openfoam.invalid-nuclear-data',
                `Nuclear-data provenance ${key} must be a non-empty path or name.`,
                `nuclearData.provenance.${key}`
            );
        }
    }
}

/** Validate boundary conditions and patch uniqueness. */
function validateBoundaryConditions(boundaries: unknown, findings: OpenFOAMFinding[]): void {
    if (!Array.isArray(boundaries) || boundaries.length === 0) {
        push(findings, 'openfoam.missing-boundary-conditions', 'At least one boundary condition is required.', 'boundaryConditions');
        return;
    }
    const patches = new Set<string>();
    boundaries.forEach((boundary, index) => {
        const path = `boundaryConditions[${index}]`;
        if (!isRecord(boundary)) {
            push(findings, 'openfoam.invalid-boundary-condition', 'Boundary condition must be an object.', path);
            return;
        }
        if (typeof boundary.patch !== 'string' || boundary.patch.trim().length === 0) {
            push(findings, 'openfoam.invalid-boundary-condition', 'Patch name is required.', `${path}.patch`);
        } else if (patches.has(boundary.patch)) {
            push(findings, 'openfoam.duplicate-boundary-patch', `Duplicate patch '${boundary.patch}'.`, `${path}.patch`);
        } else {
            patches.add(boundary.patch);
        }
        if (
            boundary.kind !== 'zeroGradient' &&
            boundary.kind !== 'fixedValue' &&
            boundary.kind !== 'wall' &&
            boundary.kind !== 'symmetry'
        ) {
            push(findings, 'openfoam.invalid-boundary-condition', `Unsupported boundary kind '${String(boundary.kind)}'.`, `${path}.kind`);
        }
        if (boundary.kind === 'fixedValue' && !isFiniteNumber(boundary.value)) {
            push(findings, 'openfoam.invalid-boundary-condition', 'A fixed-value boundary needs a finite value.', `${path}.value`);
        }
    });
}

/** Validate time and process controls. */
function validateRunSettings(run: unknown, findings: OpenFOAMFinding[]): void {
    if (!isRecord(run)) {
        push(findings, 'openfoam.missing-run', 'Run settings are required.', 'run');
        return;
    }
    if (!isFiniteNumber(run.endTime) || run.endTime <= 0) {
        push(findings, 'openfoam.invalid-run-end-time', 'End time must be positive.', 'run.endTime');
    }
    if (!isFiniteNumber(run.deltaT) || run.deltaT <= 0) {
        push(findings, 'openfoam.invalid-run-delta-t', 'Time step must be positive.', 'run.deltaT');
    }
    if (!isFiniteNumber(run.writeInterval) || run.writeInterval <= 0) {
        push(findings, 'openfoam.invalid-run-write-interval', 'Write interval must be positive.', 'run.writeInterval');
    }
    if (typeof run.writeControl !== 'string' || run.writeControl.trim().length === 0) {
        push(findings, 'openfoam.missing-run-write-control', 'A write control is required.', 'run.writeControl');
    }
    if (typeof run.adjustTimeStep !== 'boolean') {
        push(findings, 'openfoam.invalid-run-adjust-time-step', 'adjustTimeStep must be a boolean.', 'run.adjustTimeStep');
    }
    if (!isPositiveInteger(run.processes) || run.processes > OPENFOAM_MAX_PROCESSES) {
        push(
            findings,
            'openfoam.invalid-run-processes',
            `Choose an integer process count between 1 and ${OPENFOAM_MAX_PROCESSES}.`,
            'run.processes'
        );
    }
}
