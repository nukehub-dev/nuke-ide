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
 * Review & Run preflight model.
 *
 * Projects the case onto one review sheet before a run. The model does not
 * validate physics: it groups the existing Setup Checklist, validation
 * findings, environment status, parallel guards, and authored inventory into
 * sections with a fix target from the finding navigation model. `ready` is true
 * only when no section carries an error; warnings stay advisory so coarse or
 * experimental cases remain runnable.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import {
    FESTIM_PETSC_PRESETS,
    matchFestimPetscPreset,
    validateFestimState,
    type FestimMesh,
    type FestimState,
    type FestimTCallableValue,
    type FestimValidationIssue
} from '../../../../common/festim-state-schema';
import { computeReadinessFromChecklist, computeSetupChecklist, type FestimChecklistItem } from '../../../../common/run-readiness';
import { isHeatExportKind, isHeatOnlyProject } from '../../../../common/state-classification';
import {
    checkParallelGuards,
    describeFestimParallelism,
    describeSerialFestimBanner,
    type FestimParallelGuards
} from '../../../../common/festim-run-command';
import type { FestimEnvironmentStatus } from '../../../festim-environment-service';
import { FIELD_EXPORT_KINDS } from './festim-permeation-state';
import type { FestimDashboardTabId } from './tab-registry';
import type { FestimFindingTarget } from './validation-navigation';
import { checklistTarget, findingTarget, orderedFindings } from './validation-navigation';

/** Section identifiers shown by the Review & Run sheet, in display order. */
export type FestimRunReviewSectionId =
    | 'environment'
    | 'mesh'
    | 'materials'
    | 'species'
    | 'boundary-conditions'
    | 'sources-ics'
    | 'temperature'
    | 'settings'
    | 'parallel'
    | 'exports'
    | 'validation';

/** One row of the Review & Run sheet. */
export interface FestimRunReviewSection {
    /** Stable section identifier. */
    id: FestimRunReviewSectionId;
    /** Human-readable section label. */
    label: string;
    /** Section status; only `error` blocks a run. */
    status: 'ready' | 'warning' | 'error';
    /** One-line projection of what will run or what needs attention. */
    summary: string;
    /** Supporting inventory, counts, and guard messages. */
    details: string[];
    /** Finding target for the section's Fix action, when it has one. */
    fix?: FestimFindingTarget;
}

/** Complete preflight projection. */
export interface FestimRunReview {
    /** True only when no section carries an error status. */
    ready: boolean;
    /** Sections in display order. */
    sections: FestimRunReviewSection[];
    /** Number of sections with an error status. */
    errors: number;
    /** Number of sections with a warning status. */
    warnings: number;
}

/** Inputs for {@link buildRunReview}. */
export interface FestimRunReviewInput {
    /** Current FESTIM state. */
    state: FestimState;
    /** Selected Nuke Core environment and its package health. */
    environment: FestimEnvironmentStatus;
    /** Validation findings to project (backend or local schema findings). */
    issues: FestimValidationIssue[];
    /** Setup Checklist computed from the same state, in codegen order. */
    checklist: FestimChecklistItem[];
    /** Requested MPI process count. */
    processes: number;
    /** Parallel guard result already computed by Results; recomputed when absent. */
    parallelGuard?: { refused?: string; warnings?: string[] };
}

/** One validation finding projected with its finding fix target. */
export interface FestimRunReviewFinding {
    /** Finding severity. */
    severity: FestimValidationIssue['severity'];
    /** Stable finding code when the validator supplies one. */
    code?: string;
    /** Finding message. */
    message: string;
    /** Dashboard tab and card that own the finding. */
    target: FestimFindingTarget;
}

/** Maximum findings detailed on the review sheet. */
export const RUN_REVIEW_FINDING_LIMIT = 3;

/** Status precedence used when merging checklist, findings, and guards. */
function mergeStatus(left: FestimRunReviewSection['status'], right: FestimRunReviewSection['status']): FestimRunReviewSection['status'] {
    if (left === 'error' || right === 'error') {
        return 'error';
    }
    if (left === 'warning' || right === 'warning') {
        return 'warning';
    }
    return 'ready';
}

/** Format a finite number without float noise; `—` otherwise. */
function formatNumber(value: number | undefined): string {
    return typeof value === 'number' && Number.isFinite(value) ? String(value) : '—';
}

/** Whether a material value carries a single number or a non-empty per-species map. */
function hasMaterialValue(value: number | Record<string, number> | undefined): boolean {
    if (typeof value === 'number') {
        return Number.isFinite(value);
    }
    return typeof value === 'object' && value !== null && Object.keys(value).length > 0;
}

/** Whether a solver tolerance is an authored t-only callable. */
function isTCallableTolerance(value: unknown): value is FestimTCallableValue {
    return (
        typeof value === 'object' &&
        value !== null &&
        (value as Partial<FestimTCallableValue>).kind === 'tCallable' &&
        typeof (value as Partial<FestimTCallableValue>).expr === 'string'
    );
}

/** Display a solver tolerance. */
function describeTolerance(value: unknown): string {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    return isTCallableTolerance(value) ? `lambda t: ${value.expr}` : 'not set';
}

/** Human label for a mesh kind. */
function meshKindLabel(kind: FestimMesh['kind']): string {
    switch (kind) {
        case 'mesh1d':
            return 'Mesh1D';
        case 'xdmf':
            return 'XDMF';
        case 'dolfinx':
            return 'DOLFINx';
        case 'external':
            return 'External';
        default:
            return String(kind);
    }
}

/** Describe one authored mesh entry. */
function describeMesh(mesh: FestimMesh): string {
    const label = `Mesh ${mesh.id}${mesh.name !== undefined && mesh.name.length > 0 ? ` (${mesh.name})` : ''}`;
    if (mesh.kind === 'mesh1d') {
        const blocks = mesh.blocks ?? [];
        const blockVertices = blocks.reduce((total, block) => total + block.length, 0);
        if (mesh.vertices !== undefined && mesh.vertices.length > 0) {
            return `${label}: Mesh1D · ${mesh.vertices.length} vertices`;
        }
        if (blocks.length > 0) {
            return `${label}: Mesh1D · ${blocks.length} block${blocks.length === 1 ? '' : 's'} · ${blockVertices} vertices`;
        }
        return `${label}: Mesh1D · no vertices`;
    }
    if (mesh.kind === 'xdmf') {
        return `${label}: XDMF · volume ${mesh.volumeFile ?? 'missing'} · facets ${mesh.facetFile ?? 'missing'}`;
    }
    if (mesh.kind === 'dolfinx') {
        return `${label}: DOLFINx · variable ${mesh.dolfinxMesh ?? 'unset'}`;
    }
    return `${label}: ${meshKindLabel(mesh.kind)} mesh (unsupported)`;
}

/** Temperature-definition kind label. */
function temperatureKindLabel(kind: string): string {
    switch (kind) {
        case 'constant':
            return 'constant';
        case 'xt':
            return 'x/t expression';
        case 'conditional':
            return 'conditional step';
        case 'expression':
            return 'expression';
        case 'checkpoint':
            return 'checkpoint';
        case 'heat-handoff':
            return 'steady heat handoff';
        default:
            return kind;
    }
}

/** Describe the authored temperature definition. */
function describeTemperature(state: FestimState): string {
    const entries = state.temperature ?? [];
    if (entries.length === 0) {
        return 'No temperature definition configured';
    }
    const first = entries[0];
    if (first.kind === 'constant') {
        return first.value !== undefined ? `Constant ${formatNumber(first.value)} K` : 'Constant temperature (value unset)';
    }
    if (first.kind === 'checkpoint') {
        return `Checkpoint ${first.file ?? '(file unset)'}`;
    }
    if (first.kind === 'heat-handoff') {
        return 'Steady heat handoff';
    }
    return `${temperatureKindLabel(first.kind)}${first.expr !== undefined ? ` · ${first.expr}` : ''}`;
}

/** Build the environment section; async state shows a warning, never readiness. */
function buildEnvironmentSection(environment: FestimEnvironmentStatus): FestimRunReviewSection {
    const name = environment.environment?.name;
    const version = environment.environment?.version;
    const type = environment.environment?.type;
    const checking = environment.checking === true;
    const details: string[] = [];
    if (environment.pythonCommand !== undefined && environment.pythonCommand.length > 0) {
        details.push(`Interpreter: ${environment.pythonCommand}`);
    }
    if (environment.environment !== undefined) {
        const environmentLine = [name, type, version].filter((part): part is string => part !== undefined && part.length > 0).join(' · ');
        if (environmentLine.length > 0) {
            details.push(environmentLine);
        }
    }
    const versionParts: string[] = [];
    if (environment.versions?.['festim'] !== undefined) {
        versionParts.push(`FESTIM ${environment.versions['festim']}`);
    }
    if (environment.versions?.['dolfinx'] !== undefined) {
        versionParts.push(`DOLFINx ${environment.versions['dolfinx']}`);
    }
    if (versionParts.length > 0) {
        details.push(`Versions: ${versionParts.join(' · ')}`);
    }
    if (environment.missingPackages.length > 0) {
        details.push(`Missing packages: ${environment.missingPackages.join(', ')}`);
    }
    if (environment.error !== undefined && environment.error.length > 0) {
        details.push(environment.error);
    }
    if (checking) {
        details.push('The package check is still running; readiness is unknown until it finishes.');
    }
    if (!checking && !environment.ready && environment.environment === undefined) {
        details.push('Select a Nuke Core Python environment before running.');
    }
    const summary = checking
        ? `Checking ${name ?? 'the selected environment'}…`
        : environment.ready
          ? `${name ?? 'Python environment'}${version !== undefined ? ` · ${version}` : ''}${environment.versions?.['festim'] !== undefined ? ` · FESTIM ${environment.versions['festim']}` : ''}`
          : environment.environment === undefined
            ? 'No Python environment selected'
            : environment.missingPackages.length > 0
              ? `${name} is missing ${environment.missingPackages.length} package${environment.missingPackages.length === 1 ? '' : 's'}`
              : `${name} could not be checked`;
    return {
        id: 'environment',
        label: 'Environment',
        status: checking ? 'warning' : environment.ready ? 'ready' : 'error',
        summary,
        details
    };
}

/** Resolve the checklist item that owns a section. */
function checklistItemFor(checklist: readonly FestimChecklistItem[], id: string): FestimChecklistItem | undefined {
    return checklist.find((item) => item.id === id);
}

/** Whether the state uses the discontinuous family. */
function isDiscontinuous(state: FestimState): boolean {
    return state.problemKind === 'discontinuous' || (state.discontinuousProblem?.length ?? 0) > 0;
}

/** Build one checklist-backed section. */
function buildChecklistSection(options: {
    id: FestimRunReviewSectionId;
    label: string;
    tabId: FestimDashboardTabId;
    checklistItem: FestimChecklistItem | undefined;
    issues: readonly FestimValidationIssue[];
    summary: string;
    details: string[];
    extraStatus?: FestimRunReviewSection['status'];
}): FestimRunReviewSection {
    const status = options.issues.reduce<FestimRunReviewSection['status']>(
        (current, issue) =>
            issue.severity === 'error'
                ? mergeStatus(current, 'error')
                : issue.severity === 'warning'
                  ? mergeStatus(current, 'warning')
                  : current,
        mergeStatus(options.checklistItem !== undefined && !options.checklistItem.done ? 'error' : 'ready', options.extraStatus ?? 'ready')
    );
    const ordered = orderedFindings(options.issues);
    const details = [...options.details];
    for (const issue of ordered) {
        if (issue.severity === 'error' || issue.severity === 'warning') {
            details.push(`${issue.severity}: ${issue.message}`);
        }
    }
    const fix: FestimFindingTarget | undefined =
        status === 'ready'
            ? undefined
            : ordered.length > 0
              ? findingTarget(ordered[0])
              : options.checklistItem !== undefined && !options.checklistItem.done
                ? checklistTarget(options.checklistItem, options.issues)
                : { tabId: options.tabId };
    return {
        id: options.id,
        label: options.label,
        status,
        summary: options.summary,
        details,
        ...(fix !== undefined ? { fix } : {})
    };
}

/** Build the mesh section. */
function buildMeshSection(
    state: FestimState,
    item: FestimChecklistItem | undefined,
    issues: readonly FestimValidationIssue[]
): FestimRunReviewSection {
    const meshes = state.mesh ?? [];
    const volumes = (state.subdomains ?? []).filter((entry) => entry.kind === 'volume');
    const surfaces = (state.subdomains ?? []).filter((entry) => entry.kind === 'surface');
    const details = meshes.map(describeMesh);
    if (meshes.length > 0) {
        const first = meshes[0];
        const dimension = first.meshDimension !== undefined ? `${first.meshDimension}D` : 'dimension unset';
        details.push(`Coordinates: ${first.coordinateSystem ?? 'cartesian'} · ${dimension}`);
        const volumeIds = volumes.map((entry) => entry.id).join(', ');
        const surfaceIds = surfaces.map((entry) => entry.id).join(', ');
        details.push(
            `Tagged subdomains: ${volumes.length} volume${volumes.length === 1 ? '' : 's'}${
                volumeIds.length > 0 ? ` (ids ${volumeIds})` : ''
            } · ${surfaces.length} surface${surfaces.length === 1 ? '' : 's'}${surfaceIds.length > 0 ? ` (ids ${surfaceIds})` : ''}`
        );
    } else {
        details.push('Add a 1D mesh, an XDMF volume/facet pair, or a DOLFINx mesh.');
    }
    const summary =
        meshes.length === 0
            ? 'No mesh configured'
            : meshes.length === 1
              ? `${meshKindLabel(meshes[0].kind)} · ${meshes[0].meshDimension !== undefined ? `${meshes[0].meshDimension}D` : 'dimension unset'} · ${
                    meshes[0].coordinateSystem ?? 'cartesian'
                }`
              : `${meshes.length} meshes · ${meshKindLabel(meshes[0].kind)} first`;
    return buildChecklistSection({
        id: 'mesh',
        label: 'Mesh',
        tabId: 'mesh',
        checklistItem: item,
        issues,
        summary,
        details
    });
}

/** Build the materials section. */
function buildMaterialsSection(
    state: FestimState,
    item: FestimChecklistItem | undefined,
    issues: readonly FestimValidationIssue[]
): FestimRunReviewSection {
    const materials = state.materials ?? [];
    const volumes = (state.subdomains ?? []).filter((entry) => entry.kind === 'volume');
    const bound = volumes.filter(
        (entry) => entry.materialId !== undefined || (entry.material !== undefined && entry.material.trim().length > 0)
    );
    const unbound = volumes.filter((entry) => !bound.includes(entry));
    const heatOnly = isHeatOnlyProject(state);
    // A heat-only case solves the temperature field: diffusion/solubility
    // values stay optional, and the thermal triple is the required input.
    const missingDiffusion = heatOnly
        ? []
        : materials.filter((material) => !hasMaterialValue(material.d0) || !hasMaterialValue(material.eD));
    const heatPresent = (state.heatProblem?.length ?? 0) > 0 || (state.coupledProblem?.length ?? 0) > 0;
    const transientHeat =
        (state.heatProblem ?? []).some((problem) => problem.transient === true) || (state.coupledProblem?.length ?? 0) > 0;
    const missingThermal = heatPresent
        ? materials.filter(
              (material) =>
                  material.thermalConductivity === undefined ||
                  (transientHeat && (material.density === undefined || material.heatCapacity === undefined))
          )
        : [];
    const details: string[] = [];
    if (materials.length === 0) {
        details.push('Add at least one material with diffusion and solubility values.');
    } else {
        details.push(`${bound.length} of ${volumes.length} volume subdomain${volumes.length === 1 ? '' : 's'} bound to a material`);
        if (unbound.length > 0) {
            details.push(
                `Unbound volume${unbound.length === 1 ? '' : 's'}: ${unbound.map((entry) => entry.name ?? `volume ${entry.id}`).join(', ')}`
            );
        }
        for (const material of missingDiffusion) {
            details.push(`${material.name}: missing D₀ / E_D`);
        }
        for (const material of missingThermal) {
            details.push(`${material.name}: missing thermal conductivity, density, or heat capacity`);
        }
    }
    const incomplete = new Set([...missingDiffusion, ...missingThermal]).size;
    const summary =
        materials.length === 0
            ? 'No materials defined'
            : `${materials.length} material${materials.length === 1 ? '' : 's'}${incomplete > 0 ? ` · ${incomplete} incomplete` : ''} · ${
                  bound.length
              }/${volumes.length} volumes bound`;
    return buildChecklistSection({
        id: 'materials',
        label: 'Materials',
        tabId: 'materials',
        checklistItem: item,
        issues,
        summary,
        details
    });
}

/** Build the species and reactions section. */
function buildSpeciesSection(
    state: FestimState,
    item: FestimChecklistItem | undefined,
    issues: readonly FestimValidationIssue[]
): FestimRunReviewSection {
    const species = state.species ?? [];
    const heatOnly = isHeatOnlyProject(state);
    const mobile = species.filter((entry) => entry.mobile).length;
    const immobile = species.length - mobile;
    const implicit = state.implicitSpecies?.length ?? 0;
    const traps = state.traps?.length ?? 0;
    const reactions = state.reactions?.length ?? 0;
    const details: string[] = [];
    if (heatOnly) {
        details.push('Heat-only case: the standalone heat problem solves temperature and transports no hydrogen species.');
        details.push('Heat sources, heat boundary conditions, and temperature exports define the run.');
    } else if (species.length === 0) {
        details.push('Add at least one mobile or immobile species.');
    } else {
        details.push(
            `${mobile} mobile · ${immobile} immobile${implicit > 0 ? ` · ${implicit} implicit` : ''}${traps > 0 ? ` · ${traps} trap${traps === 1 ? '' : 's'}` : ''}`
        );
        details.push(`${reactions} reaction${reactions === 1 ? '' : 's'} authored`);
    }
    if (!heatOnly) {
        if (isDiscontinuous(state)) {
            const unrestricted = [
                ...species.filter((entry) => (entry.subdomains?.length ?? 0) === 0).map((entry) => entry.name),
                ...(state.implicitSpecies ?? []).filter((entry) => (entry.subdomains?.length ?? 0) === 0).map((entry) => entry.name)
            ];
            if (unrestricted.length > 0) {
                details.push(`Discontinuous family: ${unrestricted.join(', ')} has no volume restriction.`);
            } else if (species.length + (state.implicitSpecies?.length ?? 0) > 0) {
                details.push('Discontinuous family: every species carries a volume restriction.');
            }
        } else {
            details.push('Continuous family: species are defined on every volume.');
        }
    }
    const summary = heatOnly
        ? 'Heat-only · no species'
        : species.length === 0
          ? 'No species defined'
          : `${species.length} species · ${mobile} mobile · ${immobile} immobile${isDiscontinuous(state) ? ' · discontinuous' : ''}`;
    return buildChecklistSection({
        id: 'species',
        label: 'Species & Reactions',
        tabId: 'species-reactions',
        checklistItem: item,
        issues,
        summary,
        details
    });
}

/** Build the boundary-condition coverage section. */
function buildBoundaryConditionsSection(
    state: FestimState,
    item: FestimChecklistItem | undefined,
    issues: readonly FestimValidationIssue[]
): FestimRunReviewSection {
    const conditions = state.boundaryConditions ?? [];
    const surfaces = (state.subdomains ?? []).filter((entry) => entry.kind === 'surface');
    const coveredIds = new Set<number>();
    for (const condition of conditions) {
        const targetId = condition.surfaceId ?? condition.subdomainId;
        if (targetId !== undefined) {
            coveredIds.add(targetId);
        }
    }
    const uncovered = surfaces.filter((surface) => !coveredIds.has(surface.id));
    const covered = surfaces.length - uncovered.length;
    const kinds = new Map<string, number>();
    for (const condition of conditions) {
        kinds.set(condition.kind, (kinds.get(condition.kind) ?? 0) + 1);
    }
    const details: string[] = [
        `${conditions.length} boundar${conditions.length === 1 ? 'y condition' : 'y conditions'} authored${
            kinds.size > 0 ? ` · ${[...kinds.entries()].map(([kind, count]) => `${kind} (${count})`).join(', ')}` : ''
        }`
    ];
    if (surfaces.length > 0) {
        details.push(
            `${covered} of ${surfaces.length} surface subdomain${surfaces.length === 1 ? '' : 's'} covered by a boundary condition`
        );
        if (uncovered.length > 0) {
            details.push(
                `No boundary condition: ${uncovered
                    .map((surface) => surface.name ?? `surface ${surface.id}`)
                    .join(', ')} — FESTIM treats an unset surface as no-flux.`
            );
        }
    } else {
        details.push('No surface subdomains are defined.');
    }
    const roles = new Map<string, number>();
    for (const link of state.regionLinks ?? []) {
        if (link.kind === 'surface' && link.role !== undefined && link.role.trim().length > 0) {
            roles.set(link.role, (roles.get(link.role) ?? 0) + 1);
        }
    }
    if (roles.size > 0) {
        details.push(`CAD surface roles: ${[...roles.entries()].map(([role, count]) => `${role} (${count})`).join(', ')}`);
    }
    const summary =
        surfaces.length > 0
            ? `${conditions.length} boundary condition${conditions.length === 1 ? '' : 's'} · ${covered}/${surfaces.length} surfaces covered`
            : `${conditions.length} boundary condition${conditions.length === 1 ? '' : 's'}`;
    return buildChecklistSection({
        id: 'boundary-conditions',
        label: 'Boundary Conditions',
        tabId: 'boundary-conditions',
        checklistItem: item,
        issues,
        summary,
        details,
        extraStatus: uncovered.length > 0 && conditions.length > 0 ? 'warning' : 'ready'
    });
}

/** Build the sources and initial-condition section. */
function buildSourcesSection(
    state: FestimState,
    item: FestimChecklistItem | undefined,
    issues: readonly FestimValidationIssue[]
): FestimRunReviewSection {
    const heatOnly = isHeatOnlyProject(state);
    const sources = heatOnly ? (state.sources ?? []).filter((source) => source.kind === 'heat') : (state.sources ?? []);
    const conditions = heatOnly
        ? (state.initialConditions ?? []).filter((condition) => condition.kind === 'temperature')
        : (state.initialConditions ?? []);
    const particle = sources.filter((source) => source.kind === 'particle').length;
    const heat = sources.filter((source) => source.kind === 'heat').length;
    const concentration = conditions.filter((condition) => condition.kind === 'concentration').length;
    const temperature = conditions.filter((condition) => condition.kind === 'temperature').length;
    const details: string[] = [];
    if (sources.length + conditions.length === 0) {
        details.push(
            heatOnly ? 'Add a heat source or a temperature initial condition.' : 'Add a particle/heat source or an initial condition.'
        );
    } else {
        details.push(`${particle} particle source${particle === 1 ? '' : 's'} · ${heat} heat source${heat === 1 ? '' : 's'}`);
        details.push(
            `${conditions.length} initial condition${conditions.length === 1 ? '' : 's'}${
                conditions.length > 0 ? ` · ${concentration} concentration, ${temperature} temperature` : ''
            }`
        );
    }
    const summary = `${sources.length} source${sources.length === 1 ? '' : 's'} · ${conditions.length} initial condition${
        conditions.length === 1 ? '' : 's'
    }`;
    return buildChecklistSection({
        id: 'sources-ics',
        label: 'Sources & Initial Conditions',
        tabId: 'sources-ics',
        checklistItem: item,
        issues,
        summary,
        details
    });
}

/** Build the temperature and heat section. */
function buildTemperatureSection(
    state: FestimState,
    item: FestimChecklistItem | undefined,
    issues: readonly FestimValidationIssue[]
): FestimRunReviewSection {
    const definitions = state.temperature ?? [];
    const heat = state.heatProblem ?? [];
    const coupled = state.coupledProblem ?? [];
    const details: string[] = [describeTemperature(state)];
    if (definitions.length > 0) {
        details.push(`${definitions.length} temperature definition${definitions.length === 1 ? '' : 's'} authored`);
    }
    if (definitions.length > 1) {
        details.push(`${definitions.length} temperature definitions; the solver expects at most one.`);
    }
    if (heat.length > 0) {
        const first = heat[0];
        details.push(
            `Heat problem: ${first.transient === true ? 'transient' : 'steady'}${first.finalTime !== undefined ? ` · final time ${formatNumber(first.finalTime)} s` : ''}`
        );
    }
    if (coupled.length > 0) {
        const first = coupled[0];
        const finalTime = first.finalTime ?? first.heatFinalTime ?? first.hydrogenFinalTime;
        details.push(
            `Coupled heat + hydrogen: ${first.nonMatchingMeshes === true ? 'non-matching meshes · ' : ''}${
                finalTime !== undefined ? `final time ${formatNumber(finalTime)} s` : 'final time unset'
            }`
        );
    }
    if (heat.length === 0 && coupled.length === 0) {
        details.push('No standalone heat or coupled heat/hydrogen problem.');
    }
    if (isHeatOnlyProject(state)) {
        details.push('Heat-only: `model.py` is the runnable heat script; no hydrogen model is emitted.');
    }
    const summaryParts: string[] = [];
    if (definitions.length > 0) {
        summaryParts.push(describeTemperature(state));
    }
    if (heat.length > 0) {
        summaryParts.push(`Heat problem (${heat[0].transient === true ? 'transient' : 'steady'})`);
    }
    if (coupled.length > 0) {
        summaryParts.push('Coupled heat + hydrogen');
    }
    if (summaryParts.length === 0) {
        summaryParts.push('No temperature definition configured');
    }
    const summary = summaryParts.join(' · ');
    return buildChecklistSection({
        id: 'temperature',
        label: 'Temperature & Heat',
        tabId: 'temperature-heat',
        checklistItem: item,
        issues,
        summary,
        details
    });
}

/** Build the settings section. */
function buildSettingsSection(
    state: FestimState,
    item: FestimChecklistItem | undefined,
    issues: readonly FestimValidationIssue[]
): FestimRunReviewSection {
    const heatOnly = isHeatOnlyProject(state);
    // Heat-only runs use the heat problem's settings when they are authored.
    const settings = heatOnly ? (state.heatProblem[0]?.settings ?? state.settings) : state.settings;
    const transient = settings.transient === true;
    const stepsize = settings.stepsize;
    const presetId = matchFestimPetscPreset(settings.petscOptions);
    const presetLabel = presetId === 'custom' ? 'Custom' : FESTIM_PETSC_PRESETS[presetId].label;
    const details: string[] = [
        transient
            ? `Final time: ${formatNumber(settings.finalTime)} s · initial step ${formatNumber(stepsize?.initialValue)} s`
            : 'Steady problem (no final time or stepsize)',
        `Tolerances: atol ${describeTolerance(settings.atol)} · rtol ${describeTolerance(settings.rtol)} · max ${formatNumber(
            settings.maxIterations
        )} iterations`,
        `Elements: degree ${formatNumber(settings.elementDegree)} · immobile ${settings.elementImmobile ?? 'CG'} · convergence ${settings.convergenceCriterion}`,
        `PETSc: ${presetLabel}`
    ];
    if (transient && stepsize !== undefined) {
        const parts = [`initial ${formatNumber(stepsize.initialValue)} s`];
        if (stepsize.growthFactor !== undefined) {
            parts.push(`growth ${formatNumber(stepsize.growthFactor)}`);
        }
        if (stepsize.cutbackFactor !== undefined) {
            parts.push(`cutback ${formatNumber(stepsize.cutbackFactor)}`);
        }
        if (stepsize.targetNbIterations !== undefined) {
            parts.push(`target ${formatNumber(stepsize.targetNbIterations)} iterations`);
        }
        if (stepsize.maxStepsize !== undefined) {
            parts.push(`max ${typeof stepsize.maxStepsize === 'number' ? `${formatNumber(stepsize.maxStepsize)} s` : 'callable'}`);
        }
        if (stepsize.milestones !== undefined && stepsize.milestones.length > 0) {
            parts.push(`${stepsize.milestones.length} milestone${stepsize.milestones.length === 1 ? '' : 's'}`);
        }
        details.push(`Stepsize: ${parts.join(' · ')}`);
    }
    if (settings.exportTimeAtol !== undefined || settings.exportTimeRtol !== undefined) {
        details.push(`Export times: atol ${formatNumber(settings.exportTimeAtol)} · rtol ${formatNumber(settings.exportTimeRtol)}`);
    }
    if (heatOnly) {
        details.push('Heat-only: the standalone heat model uses these settings.');
    }
    const summary = transient
        ? `Transient · final time ${formatNumber(settings.finalTime)} s · dt ${formatNumber(stepsize?.initialValue)} s · PETSc ${presetLabel}`
        : `Steady · PETSc ${presetLabel}`;
    return buildChecklistSection({
        id: 'settings',
        label: 'Settings',
        tabId: 'settings',
        checklistItem: item,
        issues,
        summary,
        details
    });
}

/** Build the parallel-run section. */
function buildParallelSection(
    state: FestimState,
    processes: number,
    parallelGuard?: { refused?: string; warnings?: string[] }
): FestimRunReviewSection {
    const requested = Number.isInteger(processes) && processes >= 1 ? processes : 1;
    const hosts = (state.run?.hosts ?? []).filter((host) => host.trim().length > 0);
    const guards: FestimParallelGuards =
        parallelGuard !== undefined
            ? { refused: parallelGuard.refused, warnings: parallelGuard.warnings ?? [] }
            : checkParallelGuards(
                  state,
                  requested > 1 ? { processes: requested, ...(hosts.length > 0 ? { hosts } : {}) } : { processes: requested }
              );
    const details: string[] = [];
    if (requested > 1) {
        details.push(`Launch: mpirun -np ${requested}${hosts.length > 0 ? ` --host ${hosts.join(',')}` : ''}`);
        details.push(`Hosts: ${hosts.length > 0 ? hosts.join(', ') : 'local only'}`);
        if (guards.refused !== undefined) {
            details.push(`Blocked: ${guards.refused}`);
        }
        for (const warning of guards.warnings) {
            details.push(`Warning: ${warning}`);
        }
        details.push(`Serial fallback: set Processes to 1 for a plain Python launch without MPI guards.`);
    } else {
        details.push('Launch: python model.py');
        details.push(describeSerialFestimBanner({ processes: requested }) ?? 'Serial (1 MPI process)');
        if (hosts.length > 0) {
            details.push('MPI hosts are stored but ignored while Processes is 1.');
        }
    }
    const status: FestimRunReviewSection['status'] =
        requested > 1 && guards.refused !== undefined ? 'error' : requested > 1 && guards.warnings.length > 0 ? 'warning' : 'ready';
    return {
        id: 'parallel',
        label: 'Parallel',
        status,
        summary: describeFestimParallelism({ processes: requested }),
        details
    };
}

/** Build the exports section. */
function buildExportsSection(
    state: FestimState,
    item: FestimChecklistItem | undefined,
    issues: readonly FestimValidationIssue[]
): FestimRunReviewSection {
    const heatOnly = isHeatOnlyProject(state);
    const exports = heatOnly ? (state.exports ?? []).filter((entry) => isHeatExportKind(entry.kind)) : (state.exports ?? []);
    const kinds = new Map<string, number>();
    for (const entry of exports) {
        kinds.set(entry.kind, (kinds.get(entry.kind) ?? 0) + 1);
    }
    const details: string[] = [];
    if (exports.length === 0) {
        details.push(
            heatOnly
                ? 'Add a TemperatureExport so the heat run writes the temperature field.'
                : 'Add an inventory CSV, profile, field export, or reaction rate.'
        );
    } else {
        details.push(`Kinds: ${[...kinds.entries()].map(([kind, count]) => `${kind} (${count})`).join(', ')}`);
    }
    const fileExports = exports.filter(
        (entry) => (FIELD_EXPORT_KINDS as readonly string[]).includes(entry.kind) && entry.kind !== 'Profile1D'
    );
    if (fileExports.length > 0) {
        const formats = new Map<string, number>();
        for (const entry of fileExports) {
            const format = entry.format ?? 'vtkhdf';
            formats.set(format, (formats.get(format) ?? 0) + 1);
        }
        details.push(`Field formats: ${[...formats.entries()].map(([format, count]) => `${format} (${count})`).join(', ')}`);
        if ([...formats.keys()].some((format) => format === 'checkpoint')) {
            details.push('Checkpoint field files are restart inputs, not visualisation files.');
        }
        if ([...formats.keys()].some((format) => format !== 'checkpoint')) {
            details.push('VTKHDF/VTX/XDMF field files open in the native VTK viewer after the run.');
        }
    }
    if (exports.some((entry) => entry.kind === 'Profile1D')) {
        details.push('Profile1D stays in the Results chart; parallel runs truncate it per rank.');
    }
    const summary =
        exports.length === 0
            ? 'No exports configured'
            : `${exports.length} export${exports.length === 1 ? '' : 's'} · ${[...kinds.entries()]
                  .map(([kind, count]) => `${kind}${count > 1 ? ` ×${count}` : ''}`)
                  .join(', ')}`;
    return buildChecklistSection({
        id: 'exports',
        label: 'Exports',
        tabId: 'exports',
        checklistItem: item,
        issues,
        summary,
        details
    });
}

/**
 * Project validation findings onto the review sheet's first few rows.
 * @param issues - Findings to order and truncate.
 * @param limit - Maximum rows (defaults to {@link RUN_REVIEW_FINDING_LIMIT}).
 * @returns Severity, message, and finding target per row.
 */
export function reviewFindings(issues: readonly FestimValidationIssue[], limit = RUN_REVIEW_FINDING_LIMIT): FestimRunReviewFinding[] {
    return orderedFindings(issues)
        .slice(0, Math.max(0, limit))
        .map((issue) => ({
            severity: issue.severity,
            ...(issue.code !== undefined ? { code: issue.code } : {}),
            message: issue.message,
            target: findingTarget(issue)
        }));
}

/** Build the validation summary section. */
function buildValidationSection(issues: readonly FestimValidationIssue[]): FestimRunReviewSection {
    const errors = issues.filter((issue) => issue.severity === 'error').length;
    const warnings = issues.filter((issue) => issue.severity === 'warning').length;
    const info = issues.filter((issue) => issue.severity === 'info').length;
    const findings = reviewFindings(issues);
    const target = findings.find((finding) => finding.severity === 'error') ?? findings[0];
    const details = findings.map((finding) => `${finding.severity}: ${finding.message}`);
    if (issues.length > findings.length) {
        details.push(`…and ${issues.length - findings.length} more finding${issues.length - findings.length === 1 ? '' : 's'}.`);
    }
    return {
        id: 'validation',
        label: 'Validation',
        status: errors > 0 ? 'error' : warnings > 0 ? 'warning' : 'ready',
        summary:
            issues.length === 0
                ? 'No validation findings'
                : `${errors} error${errors === 1 ? '' : 's'} · ${warnings} warning${warnings === 1 ? '' : 's'}${
                      info > 0 ? ` · ${info} info` : ''
                  }`,
        details,
        ...(target !== undefined && (errors > 0 || warnings > 0) ? { fix: target.target } : {})
    };
}

/**
 * Build the Review & Run preflight projection.
 *
 * The checklist is used as the readiness dialect: a checklist item that is not
 * done yields an error-status section, exactly as the Results readiness pill
 * does. Validation warnings only raise their section to warning; the overall
 * review stays runnable unless a section (or the checklist) carries an error.
 *
 * @param input - State, environment, findings, checklist, processes, and optional parallel guards.
 * @returns Sections, section counts, and the overall readiness flag.
 */
export function buildRunReview(input: FestimRunReviewInput): FestimRunReview {
    const checklist = input.checklist.length > 0 ? input.checklist : computeSetupChecklist(input.state);
    const readiness = computeReadinessFromChecklist(checklist);
    const issues = input.issues.length > 0 ? input.issues : validateFestimState(input.state).issues;
    const sections: FestimRunReviewSection[] = [
        buildEnvironmentSection(input.environment),
        buildMeshSection(
            input.state,
            checklistItemFor(checklist, 'mesh'),
            issues.filter((issue) => issue.category === 'mesh' || issue.category === 'subdomains')
        ),
        buildMaterialsSection(
            input.state,
            checklistItemFor(checklist, 'materials'),
            issues.filter((issue) => issue.category === 'materials')
        ),
        buildSpeciesSection(
            input.state,
            checklistItemFor(checklist, 'species'),
            issues.filter((issue) => ['species', 'implicitSpecies', 'traps', 'reactions'].includes(issue.category))
        ),
        buildBoundaryConditionsSection(
            input.state,
            checklistItemFor(checklist, 'boundary-conditions'),
            issues.filter((issue) => issue.category === 'boundaryConditions')
        ),
        buildSourcesSection(
            input.state,
            checklistItemFor(checklist, 'sources'),
            issues.filter((issue) => issue.category === 'sources' || issue.category === 'initialConditions')
        ),
        buildTemperatureSection(
            input.state,
            checklistItemFor(checklist, 'temperature'),
            issues.filter((issue) => ['temperature', 'heatProblem', 'coupledProblem'].includes(issue.category))
        ),
        buildSettingsSection(
            input.state,
            checklistItemFor(checklist, 'settings'),
            issues.filter((issue) => issue.category === 'settings' || issue.category === 'run')
        ),
        buildParallelSection(input.state, input.processes, input.parallelGuard),
        buildExportsSection(
            input.state,
            checklistItemFor(checklist, 'exports'),
            issues.filter((issue) => issue.category === 'exports')
        ),
        buildValidationSection(issues)
    ];
    const errors = sections.filter((section) => section.status === 'error').length;
    const warnings = sections.filter((section) => section.status === 'warning').length;
    return {
        ready: errors === 0 && readiness.ready,
        sections,
        errors,
        warnings
    };
}
