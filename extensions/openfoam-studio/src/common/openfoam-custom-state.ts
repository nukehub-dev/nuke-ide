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

import type { OpenFOAMArtifacts, OpenFOAMCaseMetadata, OpenFOAMCaseState, OpenFOAMFinding } from './openfoam-state-schema';
import { validOpenFOAMSamples, type OpenFOAMSample } from './openfoam-sampling';
import { isOpenFOAMResultsPreferences, type OpenFOAMResultsPreferences } from './openfoam-results';
import { normalizeNukeToolchainId } from 'nuke-core/lib/common/toolchain-protocol';
import { isOpenFOAMCaseCopyRecord, type OpenFOAMCaseCopyRecord } from './openfoam-case-copy';

export type Vector3 = [number | null, number | null, number | null];
export type PatchRole = 'inlet' | 'outlet' | 'wall' | 'symmetry';
export interface CustomPatch {
    name: string;
    role?: PatchRole;
    faces?: number;
    signature?: string;
    review?: 'changed' | 'missing';
    thermal?: { kind: 'temperature' | 'heatFlux'; value?: number };
}

export type GmshUnits = 'm' | 'cm' | 'mm';
export interface RegionalGmshSelection {
    fluid?: string;
    solid?: string;
    interface?: string;
}
export interface RegionalGmshGroups {
    volumes: string[];
    surfaces: string[];
}

export type CustomMesh =
    | { kind: 'block'; size?: Vector3; cells?: Vector3 }
    | {
          kind: 'gmsh';
          file?: string;
          units?: GmshUnits;
          revision?: string;
          needsReview?: boolean;
          origin?: { source: string; units: GmshUnits };
          regional?: RegionalGmshSelection;
          regionalGroups?: RegionalGmshGroups;
      };

export interface OpenFOAMRuntimeProfile {
    pythonPath?: string;
    bashrc?: string;
    remote?: OpenFOAMRemoteProfile;
}

export type CustomSolver = 'icoFoam' | 'buoyantPimpleFoam' | 'chtMultiRegionFoam';

export interface OpenFOAMSolidLayer {
    thickness?: number;
    cells?: number;
    density?: number;
    heatCapacity?: number;
    conductivity?: number;
    initialTemperature?: number;
    exteriorTemperature?: number;
}

/** Reviewed outer temperatures for the dedicated two-layer conduction fixture. */
export interface OpenFOAMThermalBenchmarkInput {
    hotTemperature?: number;
    coldTemperature?: number;
}

/** Default stage/fetch transfer budget in seconds when a saved profile omits it. */
export const OPENFOAM_REMOTE_TRANSFER_TIMEOUT_DEFAULT_SECONDS = 1800;

export interface OpenFOAMRemoteProfile {
    mode: 'ssh' | 'slurm';
    host: string;
    bashrc?: string;
    partition?: string;
    minutes?: number;
    /** Whole stage/fetch transfer budget in seconds (60-86,400); defaults to 1800. */
    transferTimeoutSeconds?: number;
}

export function remoteProfileProblem(profile?: OpenFOAMRemoteProfile): string | undefined {
    if (
        !profile ||
        !['ssh', 'slurm'].includes(profile.mode) ||
        !/^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9_.-]{0,252}$/.test(profile.host ?? '')
    ) {
        return 'Enter a configured SSH alias or user@host.';
    }
    if (profile.bashrc && (!profile.bashrc.startsWith('/') || /[\u0000-\u001f]/.test(profile.bashrc) || profile.bashrc.length > 1024)) {
        return 'Enter an absolute path to the remote OpenFOAM setup script.';
    }
    if (profile.minutes !== undefined && (!Number.isInteger(profile.minutes) || profile.minutes < 1 || profile.minutes > 10_080)) {
        return 'Enter a whole-number Slurm time limit of 1 to 10,080 minutes.';
    }
    if (profile.partition && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(profile.partition)) {
        return 'Enter one Slurm partition name.';
    }
    if (
        profile.transferTimeoutSeconds !== undefined &&
        (!Number.isInteger(profile.transferTimeoutSeconds) ||
            profile.transferTimeoutSeconds < 60 ||
            profile.transferTimeoutSeconds > 86_400)
    ) {
        return 'Enter a whole-number transfer timeout of 60 to 86,400 seconds.';
    }
    return undefined;
}

export interface ThermalFlowInputs {
    density?: number;
    heatCapacity?: number;
    conductivity?: number;
    initialTemperature?: number;
    inletTemperature?: number;
    inletRamp?: { endTime?: number; endTemperature?: number };
    inletK?: number;
    inletOmega?: number;
    powerDensity?: number;
}

export interface OpenMCHeatingMap {
    statepoint: string;
    tallyId: number;
    score: 'heating' | 'heating-local';
    sourceRate: number;
    dimensions: [number, number, number];
    lower: [number, number, number];
    upper: [number, number, number];
    watts: number[];
    maxRelativeError?: number | null;
    target?: 'tetrahedral';
}

export interface OpenFOAMRestartPoint {
    runId: string;
    timeId: string;
    endTime: number;
}

export interface OpenFOAMCustomCase {
    kind: 'custom';
    sampling?: OpenFOAMSample[];
    /** Results preferences such as the pinned reference attempt. */
    results?: OpenFOAMResultsPreferences;
    /** Logical toolchain id resolved by the machine-local toolchain registry. */
    toolchainId?: string;
    metadata: OpenFOAMCaseMetadata;
    solver?: CustomSolver;
    thermal?: ThermalFlowInputs;
    solidLayer?: OpenFOAMSolidLayer;
    /** Presence selects the dedicated two-layer conduction fixture and its analytic reference. */
    thermalBenchmark?: OpenFOAMThermalBenchmarkInput;
    heating?: OpenMCHeatingMap;
    mesh?: CustomMesh;
    patches?: CustomPatch[];
    viscosity?: number;
    initialVelocity?: Vector3;
    initialPressure?: number;
    inletVelocity?: Vector3;
    outletPressure?: number;
    processes?: number;
    endTime?: number;
    deltaT?: number;
    writeInterval?: number;
    artifacts: OpenFOAMArtifacts;
}

export interface OpenFOAMExternalCase {
    kind: 'external';
    metadata: OpenFOAMCaseMetadata;
    source: string;
    artifacts: OpenFOAMArtifacts;
    /** Additive ownership record for a managed editable copy; absent for read-only references. */
    editableCopy?: OpenFOAMCaseCopyRecord;
}

export type OpenFOAMCustomState = OpenFOAMCustomCase | OpenFOAMExternalCase;
export type OpenFOAMProjectState = OpenFOAMCaseState | OpenFOAMCustomState;

export function isCustomProject(state: OpenFOAMProjectState): state is OpenFOAMCustomState {
    return 'kind' in state && (state.kind === 'custom' || state.kind === 'external');
}

export function newCustomCase(name: string): OpenFOAMCustomCase {
    const now = new Date().toISOString();
    return { kind: 'custom', metadata: { name, description: '', created: now, modified: now }, artifacts: {} };
}

type Finding = Pick<OpenFOAMFinding, 'severity' | 'code' | 'message' | 'path'>;
const finding = (message: string, path?: string): Finding => ({ severity: 'error', code: 'openfoam.custom-case-input', message, path });
const vector = (value: unknown, complete: boolean): value is Vector3 =>
    Array.isArray(value) && value.length === 3 && value.every((n) => Number.isFinite(n) || (!complete && n === null));
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const gmshGroup = (value: unknown): boolean => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,62}$/.test(value);

export function isGmshUnits(value: unknown): value is GmshUnits {
    return value === 'm' || value === 'cm' || value === 'mm';
}

function validHeating(map: OpenMCHeatingMap): boolean {
    return (
        !!map &&
        (map.target === undefined || map.target === 'tetrahedral') &&
        nonempty(map.statepoint) &&
        positive(map.sourceRate) &&
        Number.isInteger(map.tallyId) &&
        map.tallyId > 0 &&
        ['heating', 'heating-local'].includes(map.score) &&
        vector(map.lower, true) &&
        vector(map.upper, true) &&
        vector(map.dimensions, true) &&
        map.dimensions.every((n) => positive(n) && Number.isInteger(n)) &&
        Array.isArray(map.watts) &&
        map.watts.length <= 200_000 &&
        map.watts.length === map.dimensions.reduce((product, n) => product * n!, 1) &&
        map.watts.every((n) => Number.isFinite(n) && n >= 0)
    );
}

export function customProjectFindings(state: OpenFOAMCustomState, build = false): Finding[] {
    const findings: Finding[] = [];
    if (
        !nonempty(state.metadata?.name) ||
        !nonempty(state.metadata.created) ||
        !nonempty(state.metadata.modified) ||
        (state.metadata.description !== undefined && typeof state.metadata.description !== 'string') ||
        !state.artifacts ||
        typeof state.artifacts !== 'object' ||
        Array.isArray(state.artifacts)
    ) {
        findings.push(finding('Enter a project name and save a valid case document.'));
    }
    if (state.kind === 'external') {
        if (!nonempty(state.source)) {
            findings.push(finding('Choose an OpenFOAM case folder or .foam file.'));
        }
        if (state.editableCopy !== undefined && !isOpenFOAMCaseCopyRecord(state.editableCopy)) {
            findings.push({
                severity: 'error',
                code: 'openfoam.invalid-case-copy',
                message: 'The editable-copy ownership record is invalid. Reopen the copied project from its saved location.',
                path: 'editableCopy'
            });
        }
        return findings;
    }
    if (state.results !== undefined && !isOpenFOAMResultsPreferences(state.results)) {
        findings.push({
            severity: 'error',
            code: 'openfoam.invalid-results-preferences',
            message: 'Check the reference attempt and saved comparison.'
        });
    }
    if (state.toolchainId !== undefined && normalizeNukeToolchainId(state.toolchainId) === undefined) {
        findings.push({
            severity: 'error',
            code: 'openfoam.invalid-toolchain-id',
            message: 'Choose a valid toolchain from the Environment card.',
            path: 'toolchainId'
        });
    }
    if (state.sampling !== undefined && !validOpenFOAMSamples(state.sampling)) {
        findings.push(finding('Check the named point and plane definitions.'));
    }
    if ((build || state.solver !== undefined) && !['icoFoam', 'buoyantPimpleFoam', 'chtMultiRegionFoam'].includes(state.solver ?? '')) {
        findings.push(finding('Choose a supported flow solver.', 'solver'));
    }
    const mesh = state.mesh;
    if (mesh?.kind === 'block') {
        if (
            (build || mesh.size !== undefined) &&
            (!vector(mesh.size, build) || !mesh.size.every((n) => positive(n) || (!build && n === null)))
        ) {
            findings.push(finding('Enter three positive block dimensions in metres.', 'mesh.size'));
        }
        if (
            (build || mesh.cells !== undefined) &&
            (!vector(mesh.cells, build) ||
                !mesh.cells.every((n) => (positive(n) && Number.isInteger(n)) || (!build && n === null)) ||
                (mesh.cells[0] ?? 1) * (mesh.cells[1] ?? 1) * (mesh.cells[2] ?? 1) > 2_000_000)
        ) {
            findings.push(finding('Enter three positive cell counts with at most two million cells in total.', 'mesh.cells'));
        }
    } else if (mesh?.kind === 'gmsh') {
        if (mesh.units !== undefined && !isGmshUnits(mesh.units)) {
            findings.push(finding('Choose metres, centimetres, or millimetres for the Gmsh coordinates.', 'mesh'));
        }
        if (
            mesh.origin !== undefined &&
            (!nonempty(mesh.origin?.source) || !isGmshUnits(mesh.origin?.units) || mesh.origin.units !== mesh.units)
        ) {
            findings.push(finding('The mesh coordinates must use the units from the CAD handoff.', 'mesh'));
        }
        const groups = mesh.regionalGroups;
        if (groups !== undefined && ![groups?.volumes, groups?.surfaces].every((list) => Array.isArray(list) && list.every(gmshGroup))) {
            findings.push(finding('Read the named physical groups again.', 'mesh'));
        }
        const regional = mesh.regional;
        if (
            regional !== undefined &&
            (!regional ||
                typeof regional !== 'object' ||
                Array.isArray(regional) ||
                ![regional.fluid, regional.solid, regional.interface].every((group) => group === undefined || gmshGroup(group)))
        ) {
            findings.push(finding('Choose valid named fluid, solid, and interface groups.', 'mesh'));
        }
        if (mesh.revision !== undefined && !/^[0-9a-f]{64}:(m|cm|mm)$/.test(mesh.revision)) {
            findings.push(finding('Read the Gmsh patches again to restore the verified mesh revision.', 'mesh'));
        } else if (build && (mesh.needsReview || (mesh.revision && !mesh.revision.endsWith(':' + (mesh.units ?? 'm'))))) {
            findings.push(finding('Read the Gmsh patches for the selected mesh and coordinate units.', 'mesh'));
        }
        if ((build || mesh.file !== undefined) && (!nonempty(mesh.file) || !mesh.file.toLowerCase().endsWith('.msh'))) {
            findings.push(finding('Choose a Gmsh .msh file.', 'mesh.file'));
        }
    } else if (build || mesh !== undefined) {
        findings.push(finding('Choose a mesh source.', 'mesh'));
    }
    const patches = state.patches;
    if (
        (build || patches !== undefined) &&
        (!Array.isArray(patches) ||
            patches.some(
                (patch) =>
                    !patch ||
                    typeof patch.name !== 'string' ||
                    !(mesh?.kind === 'gmsh' ? /^[A-Za-z][A-Za-z0-9_.-]*$/ : /^[A-Za-z][A-Za-z0-9_]*$/).test(patch.name) ||
                    ((patch.role !== undefined || mesh?.kind !== 'gmsh') &&
                        !['inlet', 'outlet', 'wall', 'symmetry'].includes(patch.role ?? '')) ||
                    (patch.review !== undefined && !['changed', 'missing'].includes(patch.review)) ||
                    (patch.faces !== undefined && (!Number.isSafeInteger(patch.faces) || patch.faces < 1)) ||
                    (patch.signature !== undefined && !/^[0-9a-f]{64}$/.test(patch.signature))
            ) ||
            new Set(patches?.map((patch) => patch.name)).size !== patches?.length ||
            (build &&
                mesh?.kind !== 'gmsh' &&
                (!patches.some((patch) => patch.role === 'inlet') ||
                    !patches.some((patch) => patch.role === 'outlet') ||
                    (mesh?.kind === 'block' && patches.length !== 3))))
    ) {
        findings.push(finding('Assign unique patch names with an inlet and an outlet. A block has three patch groups.', 'patches'));
    }
    if (build && mesh?.kind === 'gmsh' && Array.isArray(patches) && patches.every(Boolean)) {
        const missing = patches.find((patch) => patch.review === 'missing');
        const changed = patches.find((patch) => patch.review === 'changed');
        const unassigned = patches.find((patch) => patch.role === undefined);
        if (missing) {
            findings.push(
                finding(
                    `The patch ${missing.name} is missing from the current mesh. Remove its obsolete assignment.`,
                    'patches.' + missing.name
                )
            );
        } else if (changed) {
            findings.push(finding(`Review the assignment for the changed patch ${changed.name}.`, 'patches.' + changed.name));
        } else if (unassigned) {
            findings.push(finding(`Assign a role to ${unassigned.name}.`, 'patches.' + unassigned.name));
        } else if (!patches.some((patch) => patch.role === 'inlet') || !patches.some((patch) => patch.role === 'outlet')) {
            findings.push(finding('Assign at least one inlet and one outlet.', 'patches'));
        }
    }
    for (const [label, key] of [
        ['Viscosity', 'viscosity'],
        ['End time', 'endTime'],
        ['Time step', 'deltaT'],
        ['Write interval', 'writeInterval']
    ] as const) {
        const value = state[key];
        if ((build || value !== undefined) && !positive(value)) {
            findings.push(finding(`${label} must be positive.`, key));
        }
    }
    if (
        build &&
        positive(state.endTime) &&
        ((positive(state.deltaT) && state.deltaT > state.endTime) || (positive(state.writeInterval) && state.writeInterval > state.endTime))
    ) {
        findings.push(finding('The time step and write interval must fit within the run duration.', 'endTime'));
    }
    for (const [label, key] of [
        ['Initial velocity', 'initialVelocity'],
        ['Inlet velocity', 'inletVelocity']
    ] as const) {
        const value = state[key];
        if ((build || value !== undefined) && !vector(value, build)) {
            findings.push(finding(`${label} requires three finite components.`, key));
        }
    }
    for (const [label, key] of [
        ['Initial pressure', 'initialPressure'],
        ['Outlet pressure', 'outletPressure']
    ] as const) {
        const value = state[key];
        if ((build || value !== undefined) && !Number.isFinite(value)) {
            findings.push(finding(`${label} must be finite.`, key));
        }
    }
    if (state.processes !== undefined && (!Number.isInteger(state.processes) || state.processes < 1 || state.processes > 64)) {
        findings.push(finding('Choose an integer process count between 1 and 64.', 'processes'));
    }
    if (state.solver === 'buoyantPimpleFoam' || state.solver === 'chtMultiRegionFoam') {
        const spec = state.thermal;
        for (const [label, path, value] of [
            ['Density', 'thermal.density', spec?.density],
            ['Heat capacity', 'thermal.heatCapacity', spec?.heatCapacity],
            ['Conductivity', 'thermal.conductivity', spec?.conductivity],
            ['Initial temperature', 'thermal.initialTemperature', spec?.initialTemperature],
            ['Inlet temperature', 'thermal.inletTemperature', spec?.inletTemperature],
            ['Turbulent kinetic energy', 'thermal.inletK', spec?.inletK],
            ['Specific dissipation rate', 'thermal.inletOmega', spec?.inletOmega],
            ['Initial absolute pressure', 'initialPressure', state.initialPressure],
            ['Outlet absolute pressure', 'outletPressure', state.outletPressure]
        ] as const) {
            if ((build || value !== undefined) && !positive(value)) {
                findings.push(finding(`${label} must be positive.`, path));
            }
        }
        if (
            spec?.inletRamp &&
            (((build || spec.inletRamp.endTime !== undefined) && !positive(spec.inletRamp.endTime)) ||
                ((build || spec.inletRamp.endTemperature !== undefined) && !positive(spec.inletRamp.endTemperature)))
        ) {
            findings.push(finding('Enter a positive inlet ramp duration and target temperature.', 'thermal'));
        }
        for (const patch of Array.isArray(patches) ? patches : []) {
            if (patch?.role !== 'wall' || patch.thermal === undefined) {
                continue;
            }
            const { kind, value } = patch.thermal ?? {};
            if (
                (kind !== 'temperature' && kind !== 'heatFlux') ||
                ((build || value !== undefined) && (!Number.isFinite(value) || (kind === 'temperature' && !positive(value))))
            ) {
                findings.push(finding('Enter a valid thermal boundary value for ' + patch.name + '.', 'patches'));
            }
        }
        if (spec?.powerDensity !== undefined && (!Number.isFinite(spec.powerDensity) || spec.powerDensity < 0)) {
            findings.push(finding('Volumetric heating must be nonnegative.', 'thermal.powerDensity'));
        }
    }
    if (state.thermalBenchmark !== undefined) {
        const benchmark = state.thermalBenchmark;
        if (typeof benchmark !== 'object' || Array.isArray(benchmark)) {
            findings.push(finding('Check the thermal benchmark temperatures.', 'thermalBenchmark'));
        } else {
            for (const key of ['hotTemperature', 'coldTemperature'] as const) {
                const value = benchmark[key];
                if (value !== undefined && (!Number.isFinite(value) || !positive(value))) {
                    findings.push(
                        finding(
                            `Enter a finite positive ${key === 'hotTemperature' ? 'hot' : 'cold'} temperature.`,
                            `thermalBenchmark.${key}`
                        )
                    );
                }
            }
            if (
                benchmark.hotTemperature !== undefined &&
                benchmark.coldTemperature !== undefined &&
                benchmark.hotTemperature <= benchmark.coldTemperature
            ) {
                findings.push(finding('The hot outer temperature must exceed the cold outer temperature.', 'thermalBenchmark'));
            }
        }
        if (state.solver !== 'chtMultiRegionFoam') {
            findings.push(finding('The two-layer conduction benchmark uses chtMultiRegionFoam.', 'solver'));
        }
    }
    if (state.solver === 'chtMultiRegionFoam') {
        const layer = state.solidLayer;
        if (
            build &&
            mesh?.kind === 'block' &&
            (patches?.length !== 3 ||
                !['inlet', 'outlet', 'wall'].every((role, i) => patches?.[i]?.role === role) ||
                patches?.some((patch) => ['fluid_to_solid', 'solid_to_fluid', 'solidExterior'].includes(patch.name)))
        ) {
            findings.push(finding('Use a rectangular channel with inlet, outlet and wall patch roles in that order.', 'patches'));
        }
        if (build && mesh?.kind === 'gmsh') {
            const { fluid, solid, interface: surface } = mesh.regional ?? {};
            if (!mesh.revision || !fluid || !solid || fluid === solid || !surface) {
                findings.push(finding('Read the Gmsh patches for different fluid and solid volumes and a named shared interface.', 'mesh'));
            }
            if ((state.processes ?? 1) !== 1) {
                findings.push(finding('Named fluid–solid meshes use one OpenFOAM process.', 'processes'));
            }
        }
        const properties: [string, keyof OpenFOAMSolidLayer][] = [
            ['Solid density', 'density'],
            ['Solid heat capacity', 'heatCapacity'],
            ['Solid conductivity', 'conductivity'],
            ['Initial solid temperature', 'initialTemperature'],
            ['Exterior solid temperature', 'exteriorTemperature']
        ];
        if (mesh?.kind === 'block') {
            properties.unshift(['Solid thickness', 'thickness']);
        }
        for (const [label, key] of properties) {
            const value = layer?.[key];
            if ((build || value !== undefined) && !positive(value)) {
                findings.push(finding(`${label} must be positive.`, 'solidLayer.' + key));
            }
        }
        if (
            mesh?.kind === 'block' &&
            (build || layer?.cells !== undefined) &&
            (!positive(layer?.cells) || !Number.isInteger(layer?.cells))
        ) {
            findings.push(finding('Enter a positive integer number of cells through the solid.', 'solidLayer.cells'));
        }
        if (
            build &&
            mesh?.kind === 'block' &&
            mesh.cells &&
            layer?.cells &&
            (mesh.cells[0] ?? 0) * (mesh.cells[1] ?? 0) * ((mesh.cells[2] ?? 0) + layer.cells) > 2_000_000
        ) {
            findings.push(finding('Keep both regions within two million cells in total.', 'mesh'));
        }
    }
    if (state.heating !== undefined) {
        if (!validHeating(state.heating) || state.solver !== 'buoyantPimpleFoam') {
            findings.push(finding('Preview and apply a valid OpenMC heating map for the heated solver.', 'heating'));
        } else if (build && (state.heating.target === 'tetrahedral' ? mesh?.kind !== 'gmsh' : mesh?.kind !== 'block')) {
            findings.push(finding('Preview the OpenMC heat source for the current mesh.', 'heating'));
        } else if (
            build &&
            state.heating.target !== 'tetrahedral' &&
            (mesh?.kind !== 'block' ||
                !mesh.size ||
                state.heating.lower.some((n) => Math.abs(n) > 1e-9) ||
                state.heating.upper.some((n, index) => Math.abs(n - (mesh.size?.[index] ?? 0)) > 1e-9 + Math.abs(n) * 1e-8))
        ) {
            findings.push(
                finding(
                    'The OpenMC heating mesh must match the rectangular block bounds. Preview a new map or use uniform heating.',
                    'heating'
                )
            );
        }
    }
    return findings;
}
