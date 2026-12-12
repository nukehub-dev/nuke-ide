// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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
 * Pure form model for the same-mesh OpenFOAM field handoff dialog.
 *
 * The dialog edits strings; this module converts them into the backend
 * {@link CfdHandoffRequest}, owns the target-mesh rule, the material/species
 * eligibility rules, and the import-removal helper. Keeping the conversion
 * outside the component makes the one-shot import testable without React or a
 * backend.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type {
    FestimCheckpointImport,
    FestimMaterial,
    FestimSpecies,
    FestimState,
    FestimValidationIssue,
    FestimVelocityField
} from '../../../../common/festim-state-schema';
import { cfdImportOf } from '../../../../common/festim-state-schema';
import type { CfdCaseInspection, CfdHandoffRequest, CfdHandoffPreviewResult } from '../../../../common/festim-protocol';

/** FESTIM source class an imported scalar field can drive. */
export type CfdSourceKind = 'particle' | 'heat';

/** Every value the CFD handoff dialog collects (raw input text). */
export interface CfdHandoffForm {
    /** `.foam` case path; blank until the user picks a case. */
    casePath: string;
    /** Source time; blank selects the latest available time. */
    sourceTime: string;
    /** OpenFOAM region; blank uses the case default. */
    region: string;
    /** Velocity field name (`U` by default). */
    velocityField: string;
    /** Temperature field name (`T` by default). */
    temperatureField: string;
    /** Turbulent viscosity field name (`nut` by default). */
    turbulentViscosityField: string;
    /** Whether a scalar source field is imported. */
    sourceEnabled: boolean;
    /** Scalar source field name. */
    sourceField: string;
    /** FESTIM source class the scalar field drives. */
    sourceKind: CfdSourceKind;
    /** Checkpoint function name written for the source. */
    sourceName: string;
    /** Target unit of the source. */
    sourceUnit: string;
    /** Multiplier from the case field to the target unit. */
    sourceScale: string;
    /** Target mobile species id (particle sources only). */
    sourceSpeciesId: string;
    /** Target volume subdomain id (both source kinds). */
    sourceVolumeId: string;
    /** Target material id for the CFD-derived diffusivity. */
    materialId: string;
    /** Target mobile species id for the CFD-derived diffusivity. */
    speciesId: string;
    /** Turbulent Schmidt number; > 0. */
    turbulentSchmidtNumber: string;
    /** Artificial-diffusion delta; >= 0. */
    stabilizationDelta: string;
    /** Include `delta * h * |U|` in `D_eff`. */
    includeStabilization: boolean;
}

/** Exact action shown when the case has no usable material/species pair. */
export const CFD_DIFFUSIVITY_ACTION =
    'Add a mobile species and a material with D_0/E_D on the Materials and Species tabs, then reopen this dialog.';

/** Default checkpoint names required by the import contract. */
export const CFD_DEFAULT_FIELDS = {
    velocity: 'U',
    temperature: 'T',
    turbulentViscosity: 'nut',
    diffusivity: 'D_eff'
} as const;

/** Field roles accepted by {@link cfdFieldOptions}. */
export type CfdFieldRole = 'velocity' | 'temperature' | 'turbulentViscosity' | 'source';

/** Validation options for request construction and apply gating. */
export interface CfdValidationOptions {
    /** Whether an apply (not a preview) is being validated. */
    requireWorkingDirectory?: boolean;
    /** Working directory that receives the XDMF/HDF5 files. */
    workingDirectory?: string;
}

/** Read one Arrhenius diffusion value for a species (scalar material or per-species map). */
export function materialDiffusionValue(
    material: FestimMaterial,
    field: 'd0' | 'eD',
    species: FestimSpecies | undefined
): number | undefined {
    const value = material[field];
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : undefined;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return undefined;
    }
    const name = species?.name;
    if (name === undefined || !Object.prototype.hasOwnProperty.call(value, name)) {
        return undefined;
    }
    const entry = (value as Record<string, unknown>)[name];
    return typeof entry === 'number' && Number.isFinite(entry) ? entry : undefined;
}

/**
 * Mobile species that resolve to a material, following the state validator:
 * the continuous family solves one global species set, while the discontinuous
 * family resolves species through the material's volume subdomains.
 */
export function mobileSpeciesForMaterial(state: FestimState, material: FestimMaterial): FestimSpecies[] {
    const mobile = (Array.isArray(state.species) ? state.species : []).filter((species) => species.mobile === true);
    const volumeIds = new Set<number>();
    for (const subdomain of Array.isArray(state.subdomains) ? state.subdomains : []) {
        if (subdomain.kind !== 'volume' || subdomain.dim !== undefined) {
            continue;
        }
        const boundById = subdomain.materialId === material.id;
        const boundByName =
            subdomain.materialId === undefined &&
            typeof material.name === 'string' &&
            material.name.trim().length > 0 &&
            subdomain.material === material.name;
        if (boundById || boundByName) {
            volumeIds.add(subdomain.id);
        }
    }
    if (!isDiscontinuousFamily(state) || volumeIds.size === 0) {
        return mobile;
    }
    return mobile.filter(
        (species) =>
            !Array.isArray(species.subdomains) || species.subdomains.length === 0 || species.subdomains.some((id) => volumeIds.has(id))
    );
}

/** Materials that can carry the CFD-derived diffusivity (a mobile species with D_0/E_D). */
export function eligibleCfdMaterials(state: FestimState): FestimMaterial[] {
    return (Array.isArray(state.materials) ? state.materials : []).filter((material) =>
        mobileSpeciesForMaterial(state, material).some(
            (species) =>
                materialDiffusionValue(material, 'd0', species) !== undefined &&
                materialDiffusionValue(material, 'eD', species) !== undefined
        )
    );
}

/** Mobile species bound to a material that carry a complete Arrhenius pair. */
export function eligibleCfdSpecies(state: FestimState, materialId: number | undefined): FestimSpecies[] {
    const material = state.materials.find((entry) => entry.id === materialId);
    if (material === undefined) {
        return [];
    }
    return mobileSpeciesForMaterial(state, material).filter(
        (species) =>
            materialDiffusionValue(material, 'd0', species) !== undefined && materialDiffusionValue(material, 'eD', species) !== undefined
    );
}

/** Whether the case has at least one material/species pair the import can use. */
export function hasEligibleCfdDiffusivityTarget(state: FestimState): boolean {
    return eligibleCfdMaterials(state).some((material) => eligibleCfdSpecies(state, material.id).length > 0);
}

/** Whether the case is authored in the discontinuous family. */
function isDiscontinuousFamily(state: FestimState): boolean {
    const raw = (state as unknown as Record<string, unknown>)['problemKind'];
    return typeof raw === 'string' && raw.trim().toLowerCase().replace(/[-_]/g, '').includes('discontinuous');
}

/** Parse a finite number from input text (`NaN` when blank or malformed). */
function parseFinite(text: string): number {
    const trimmed = text.trim();
    return trimmed.length === 0 ? Number.NaN : Number(trimmed);
}

/** Parse a positive integer id from input text (`undefined` when blank or malformed). */
function parsePositiveInteger(text: string): number | undefined {
    const value = parseFinite(text);
    return Number.isInteger(value) && value >= 1 ? value : undefined;
}

/** Parse a numeric request value, falling back to `0` so the backend reports it. */
function requestNumber(text: string): number {
    const value = parseFinite(text);
    return Number.isFinite(value) ? value : 0;
}

/** Parse a numeric id, falling back to `0` so the backend reports it. */
function requestId(text: string): number {
    const value = parseFinite(text);
    return Number.isInteger(value) && value >= 0 ? value : 0;
}

/** Create the dialog form from the case, re-importing the stored mapping when present. */
export function createCfdHandoffForm(state: FestimState): CfdHandoffForm {
    const existing = cfdImportOf(state);
    const materials = eligibleCfdMaterials(state);
    const firstMaterial = materials[0];
    const firstSpecies = firstMaterial !== undefined ? eligibleCfdSpecies(state, firstMaterial.id)[0] : undefined;
    const materialId = existing?.diffusivity.materialId ?? firstMaterial?.id;
    const speciesId = existing?.diffusivity.speciesId ?? firstSpecies?.id;
    const volumeIds = (state.subdomains ?? []).filter((entry) => entry.kind === 'volume').map((entry) => entry.id);
    const mobileSpecies = (state.species ?? []).filter((entry) => entry.mobile === true);
    return {
        casePath: existing?.casePath ?? '',
        sourceTime: existing !== undefined ? String(existing.sourceTime) : '',
        region: existing?.region ?? '',
        velocityField: existing?.fields.velocity ?? CFD_DEFAULT_FIELDS.velocity,
        temperatureField: existing?.fields.temperature ?? CFD_DEFAULT_FIELDS.temperature,
        turbulentViscosityField: existing?.fields.turbulentViscosity ?? CFD_DEFAULT_FIELDS.turbulentViscosity,
        sourceEnabled: existing?.source !== undefined,
        sourceField: existing?.fields.source ?? '',
        sourceKind: existing?.source?.kind ?? 'particle',
        sourceName: existing?.source?.name ?? '',
        sourceUnit: existing?.source?.unit ?? '1/m^3/s',
        sourceScale: existing?.source !== undefined ? String(existing.source.scale) : '1',
        sourceSpeciesId: existing?.source?.speciesId !== undefined ? String(existing.source.speciesId) : '',
        sourceVolumeId:
            existing?.source?.volumeId !== undefined ? String(existing.source.volumeId) : volumeIds.length > 0 ? String(volumeIds[0]) : '',
        materialId: materialId !== undefined ? String(materialId) : '',
        speciesId: speciesId !== undefined ? String(speciesId) : mobileSpecies[0] !== undefined ? String(mobileSpecies[0].id) : '',
        turbulentSchmidtNumber: existing !== undefined ? String(existing.diffusivity.turbulentSchmidtNumber) : '0.5',
        stabilizationDelta: existing !== undefined ? String(existing.diffusivity.stabilizationDelta) : '0.1',
        includeStabilization: existing?.diffusivity.includeStabilization ?? true
    };
}

/** Field names offered for one role; the contract defaults stand in before inspection. */
export function cfdFieldOptions(inspection: CfdCaseInspection | undefined, role: CfdFieldRole): string[] {
    const fields = (inspection?.fields ?? []).filter((field) => typeof field === 'string' && field.trim().length > 0);
    if (fields.length > 0) {
        return [...new Set(fields)];
    }
    if (role === 'source') {
        return [];
    }
    return [CFD_DEFAULT_FIELDS[role]];
}

/** Whether a form value points at a defined mobile species. */
function isMobileSpecies(state: FestimState, id: number | undefined): boolean {
    return id !== undefined && (state.species ?? []).some((species) => species.id === id && species.mobile === true);
}

/** Whether a form value points at a defined volume subdomain. */
function isVolumeSubdomain(state: FestimState, id: number | undefined): boolean {
    return id !== undefined && (state.subdomains ?? []).some((entry) => entry.kind === 'volume' && entry.id === id);
}

/** Validate the target mesh rule: no mesh, or exactly the imported CFD XDMF pair. */
function validateTargetMesh(state: FestimState, issues: FestimValidationIssue[]): void {
    const meshEntries = Array.isArray(state.mesh) ? state.mesh : [];
    const cfd = cfdImportOf(state);
    if (meshEntries.length === 0) {
        if (cfd !== undefined) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'cfd.mesh-mismatch',
                path: 'mesh',
                message: 'The saved CFD import is not attached to a mesh; mesh[0] is missing.',
                suggestion: 'Re-import the CFD case so it writes and attaches its XDMF volume/facet pair.'
            });
        }
        return;
    }
    if (cfd === undefined) {
        issues.push({
            severity: 'error',
            category: 'mesh',
            code: 'cfd.mesh-mismatch',
            path: 'mesh',
            message: 'This case already has a mesh. Create a new FESTIM project for this CFD case.',
            suggestion: 'The import attaches the CFD mesh only to a case without a mesh; it never replaces an existing mesh.'
        });
        return;
    }
    if (meshEntries.length > 1) {
        issues.push({
            severity: 'error',
            category: 'mesh',
            code: 'cfd.mesh-mismatch',
            path: 'mesh',
            message: `The case holds ${meshEntries.length} mesh entries; the CFD import reuses the single imported mesh.`,
            suggestion: 'Keep the imported XDMF mesh as the only mesh entry.'
        });
        return;
    }
    const mesh = meshEntries[0];
    if (mesh.kind !== 'xdmf' || mesh.volumeFile !== cfd.meshFile || mesh.facetFile !== cfd.facetFile) {
        issues.push({
            severity: 'error',
            category: 'mesh',
            code: 'cfd.mesh-mismatch',
            path: 'mesh.0',
            message: 'The existing mesh is not the mesh written by the saved CFD import.',
            suggestion: 'Create a new FESTIM project for this CFD case; the import never replaces a different mesh.'
        });
    }
}

/** Validate the dialog form against the case (the dialog renders these inline). */
export function validateCfdHandoffForm(
    state: FestimState,
    form: CfdHandoffForm,
    options: CfdValidationOptions = {}
): FestimValidationIssue[] {
    const issues: FestimValidationIssue[] = [];
    if (form.casePath.trim().length === 0) {
        issues.push({
            severity: 'error',
            category: 'mesh',
            code: 'cfd.missing-case',
            path: 'cfd.casePath',
            message: 'Select an OpenFOAM .foam case file.',
            suggestion: 'Pick the case marker file; the import reads the case directory beside it.'
        });
    }
    if (form.sourceTime.trim().length > 0) {
        const sourceTime = parseFinite(form.sourceTime);
        if (!Number.isFinite(sourceTime) || sourceTime < 0) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'cfd.invalid-source-time',
                path: 'cfd.sourceTime',
                message: 'The CFD source time must be a finite number greater than or equal to 0.',
                suggestion: 'Pick an available case time, or leave the time blank for the latest field.'
            });
        }
    }
    const fieldChecks: Array<[CfdFieldRole, string, string]> = [
        ['velocity', form.velocityField, 'Velocity'],
        ['temperature', form.temperatureField, 'Temperature'],
        ['turbulentViscosity', form.turbulentViscosityField, 'Turbulent viscosity']
    ];
    for (const [role, value, label] of fieldChecks) {
        if (value.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'cfd.invalid-fields',
                path: `cfd.${role}`,
                message: `${label} field is required for the CFD import.`,
                suggestion: 'Pick a scalar field present at the selected case time.'
            });
        }
    }
    if (form.sourceEnabled) {
        if (form.sourceField.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'sources',
                code: 'cfd.invalid-source',
                path: 'cfd.source.field',
                message: 'The CFD source needs a scalar field name.',
                suggestion: 'Pick the source field from the case, or select None.'
            });
        }
        if (form.sourceName.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'sources',
                code: 'cfd.invalid-source',
                path: 'cfd.source.name',
                message: 'The CFD source needs a checkpoint name.',
                suggestion: 'Give the source field the stored name written to the checkpoint.'
            });
        }
        if (form.sourceUnit.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'sources',
                code: 'cfd.invalid-source',
                path: 'cfd.source.unit',
                message: 'The CFD source needs a unit.',
                suggestion: 'Use the target unit, for example 1/m^3/s or W/m^3.'
            });
        }
        const scale = parseFinite(form.sourceScale);
        if (!Number.isFinite(scale) || scale <= 0) {
            issues.push({
                severity: 'error',
                category: 'sources',
                code: 'cfd.invalid-source',
                path: 'cfd.source.scale',
                message: 'The CFD source scale must be a finite number greater than 0.',
                suggestion: 'Use a positive multiplier from the case field to the target unit.'
            });
        }
        const volumeId = parsePositiveInteger(form.sourceVolumeId);
        if (volumeId === undefined || !isVolumeSubdomain(state, volumeId)) {
            issues.push({
                severity: 'error',
                category: 'sources',
                code: 'cfd.invalid-source',
                path: 'cfd.source.volumeId',
                message: 'The CFD source needs a defined target volume subdomain.',
                suggestion: 'Create a volume subdomain, then pick it as the source target.'
            });
        }
        if (form.sourceKind === 'particle') {
            const speciesId = parsePositiveInteger(form.sourceSpeciesId);
            if (speciesId === undefined || !isMobileSpecies(state, speciesId)) {
                issues.push({
                    severity: 'error',
                    category: 'sources',
                    code: 'cfd.material-species',
                    path: 'cfd.source.speciesId',
                    message: 'A particle CFD source needs a defined mobile species.',
                    suggestion: 'Pick the mobile species the source feeds.'
                });
            }
        }
    }
    const materialId = parsePositiveInteger(form.materialId);
    const material = materialId !== undefined ? state.materials.find((entry) => entry.id === materialId) : undefined;
    const speciesId = parsePositiveInteger(form.speciesId);
    const species = speciesId !== undefined ? state.species.find((entry) => entry.id === speciesId) : undefined;
    if (material === undefined) {
        issues.push({
            severity: 'error',
            category: 'materials',
            code: 'cfd.material-species',
            path: 'cfd.materialId',
            message: hasEligibleCfdDiffusivityTarget(state) ? 'Pick the material for the CFD-derived diffusivity.' : CFD_DIFFUSIVITY_ACTION,
            suggestion: 'The material must carry D_0/E_D for one mobile species.'
        });
    }
    if (species === undefined) {
        issues.push({
            severity: 'error',
            category: 'materials',
            code: 'cfd.material-species',
            path: 'cfd.speciesId',
            message: hasEligibleCfdDiffusivityTarget(state)
                ? 'Pick the mobile species for the CFD-derived diffusivity.'
                : CFD_DIFFUSIVITY_ACTION,
            suggestion: 'The species must be mobile.'
        });
    } else if (species.mobile !== true) {
        issues.push({
            severity: 'error',
            category: 'materials',
            code: 'cfd.material-species',
            path: 'cfd.speciesId',
            message: `Species '${species.name}' is not mobile; the CFD diffusivity needs a mobile species.`,
            suggestion: 'Pick a mobile species.'
        });
    }
    if (material !== undefined && species !== undefined && species.mobile === true) {
        const applicable = mobileSpeciesForMaterial(state, material);
        if (applicable.length > 1) {
            issues.push({
                severity: 'error',
                category: 'materials',
                code: 'cfd.multiple-mobile-species',
                path: 'cfd.speciesId',
                message: `Material '${material.name}' carries ${applicable.length} mobile species; the CFD diffusivity is single-species.`,
                suggestion: 'Restrict the material to one mobile species, or split it per species.'
            });
        } else if (applicable.length === 0) {
            issues.push({
                severity: 'error',
                category: 'materials',
                code: 'cfd.material-species',
                path: 'cfd.materialId',
                message: `Material '${material.name}' carries no mobile species.`,
                suggestion: 'Bind a mobile species to the material volumes.'
            });
        } else if (applicable[0].id !== species.id) {
            issues.push({
                severity: 'error',
                category: 'materials',
                code: 'cfd.material-species',
                path: 'cfd.speciesId',
                message: `Species '${species.name}' is not the mobile species of material '${material.name}'.`,
                suggestion: 'Pick the mobile species bound to the material.'
            });
        }
        if (
            materialDiffusionValue(material, 'd0', species) === undefined ||
            materialDiffusionValue(material, 'eD', species) === undefined
        ) {
            issues.push({
                severity: 'error',
                category: 'materials',
                code: 'cfd.invalid-diffusivity',
                path: 'cfd.materialId',
                message: `Material '${material.name}' has no D_0/E_D for species '${species.name}'.`,
                suggestion: 'Complete the Arrhenius pair on the Materials tab before importing the CFD fields.'
            });
        }
    }
    const schmidt = parseFinite(form.turbulentSchmidtNumber);
    if (!Number.isFinite(schmidt) || schmidt <= 0) {
        issues.push({
            severity: 'error',
            category: 'materials',
            code: 'cfd.invalid-diffusivity',
            path: 'cfd.turbulentSchmidtNumber',
            message: 'The turbulent Schmidt number must be a finite number greater than 0.',
            suggestion: 'Use a positive Sc_t; 0.5 is a common starting point.'
        });
    }
    const delta = parseFinite(form.stabilizationDelta);
    if (!Number.isFinite(delta) || delta < 0) {
        issues.push({
            severity: 'error',
            category: 'materials',
            code: 'cfd.invalid-diffusivity',
            path: 'cfd.stabilizationDelta',
            message: 'The stabilization delta must be a finite number greater than or equal to 0.',
            suggestion: 'Use a non-negative delta, or disable the stabilization term.'
        });
    }
    validateTargetMesh(state, issues);
    if (options.requireWorkingDirectory === true && (options.workingDirectory ?? '').trim().length === 0) {
        issues.push({
            severity: 'error',
            category: 'general',
            code: 'cfd.working-directory',
            path: 'cfd.workingDirectory',
            message: 'Save the FESTIM project before applying the CFD import.',
            suggestion: 'The import writes its XDMF mesh and HDF5 checkpoint next to the project file.'
        });
    }
    return issues;
}

/** Convert the scalar-source block into the backend source selection. */
function sourceSelectionFromForm(form: CfdHandoffForm): NonNullable<CfdHandoffRequest['fields']['source']> | undefined {
    if (!form.sourceEnabled) {
        return undefined;
    }
    const source: NonNullable<CfdHandoffRequest['fields']['source']> = {
        field: form.sourceField.trim(),
        kind: form.sourceKind,
        name: form.sourceName.trim(),
        unit: form.sourceUnit.trim(),
        scale: requestNumber(form.sourceScale)
    };
    const speciesId = parsePositiveInteger(form.sourceSpeciesId);
    if (form.sourceKind === 'particle' && speciesId !== undefined) {
        source.speciesId = speciesId;
    }
    const volumeId = parsePositiveInteger(form.sourceVolumeId);
    if (volumeId !== undefined) {
        source.volumeId = volumeId;
    }
    return source;
}

/** Build the preview request from the current case and dialog values. */
export function buildCfdPreviewRequest(
    state: FestimState,
    form: CfdHandoffForm,
    workingDirectory?: string,
    projectPath?: string
): CfdHandoffRequest {
    const source = sourceSelectionFromForm(form);
    const sourceTime = parseFinite(form.sourceTime);
    const request: CfdHandoffRequest = {
        state,
        foamFile: form.casePath.trim(),
        fields: {
            velocity: form.velocityField.trim(),
            temperature: form.temperatureField.trim(),
            turbulentViscosity: form.turbulentViscosityField.trim(),
            ...(source !== undefined ? { source } : {})
        },
        diffusivity: {
            materialId: requestId(form.materialId),
            speciesId: requestId(form.speciesId),
            turbulentSchmidtNumber: requestNumber(form.turbulentSchmidtNumber),
            stabilizationDelta: requestNumber(form.stabilizationDelta),
            includeStabilization: form.includeStabilization
        }
    };
    if (Number.isFinite(sourceTime) && sourceTime >= 0) {
        request.sourceTime = sourceTime;
    }
    if (form.region.trim().length > 0) {
        request.region = form.region.trim();
    }
    if (projectPath !== undefined) {
        request.projectPath = projectPath;
    }
    if (workingDirectory !== undefined) {
        request.workingDirectory = workingDirectory;
    }
    return request;
}

/** Build the apply request; the shape mirrors the preview request. */
export function buildCfdApplyRequest(
    state: FestimState,
    form: CfdHandoffForm,
    workingDirectory?: string,
    projectPath?: string
): CfdHandoffRequest {
    return buildCfdPreviewRequest(state, form, workingDirectory, projectPath);
}

/** Whether a preview carries an error finding (apply stays disabled). */
export function previewHasErrors(preview: CfdHandoffPreviewResult | undefined): boolean {
    return preview !== undefined && preview.findings.some((finding) => finding.severity === 'error');
}

/** One-line summary of an inspected case. */
export function summarizeCfdInspection(inspection: CfdCaseInspection | undefined): string {
    if (inspection === undefined) {
        return 'No case read yet.';
    }
    if (!inspection.success) {
        return inspection.error ?? 'The case could not be inspected.';
    }
    const cellType = inspection.cellType ?? 'mixed';
    return `${inspection.cellCount} ${cellType} cells · ${inspection.fields.length} ${
        inspection.fields.length === 1 ? 'field' : 'fields'
    } · ${inspection.patches.length} ${inspection.patches.length === 1 ? 'patch' : 'patches'}`;
}

/** One-line summary of a preview's mapped work. */
export function summarizeCfdPreview(preview: CfdHandoffPreviewResult): string {
    const inspection = preview.inspection;
    const parts: string[] = [];
    if (inspection !== undefined && inspection.success) {
        parts.push(`${inspection.cellCount} cells`);
    }
    parts.push(`${preview.fields.length} field${preview.fields.length === 1 ? '' : 's'}`);
    parts.push(`${preview.patches.length} patch${preview.patches.length === 1 ? '' : 'es'}`);
    parts.push(preview.success && !previewHasErrors(preview) ? 'ready' : 'review findings');
    return parts.join(' · ');
}

/**
 * Why Apply is disabled, or `undefined` when the import can be applied.
 * `previewConfirmed` separates a read-case inspection from an explicit preview.
 */
export function cfdApplyBlockedReason(
    state: FestimState,
    form: CfdHandoffForm,
    preview: CfdHandoffPreviewResult | undefined,
    workingDirectory: string | undefined,
    previewConfirmed: boolean
): string | undefined {
    const errors = validateCfdHandoffForm(state, form, { requireWorkingDirectory: true, workingDirectory });
    if (errors.some((issue) => issue.severity === 'error')) {
        return 'Fix the highlighted import settings first.';
    }
    if (preview === undefined) {
        return 'Preview the import first.';
    }
    if (!preview.success || previewHasErrors(preview)) {
        return 'Fix the preview error findings and preview again.';
    }
    if (preview.inspection?.success === true) {
        const cellType = preview.inspection.cellType as string | null | undefined;
        if (cellType !== 'hexahedron' && cellType !== 'tetrahedron') {
            return 'The case mixes cell types; only single-type hexahedron or tetrahedron cases are supported.';
        }
    }
    if (!previewConfirmed) {
        return 'Preview the import again to confirm the current settings.';
    }
    return undefined;
}

/** Whether one checkpoint descriptor points at the imported file and function. */
function matchesCheckpoint(checkpoint: FestimCheckpointImport | undefined, filename: string, name: string | undefined): boolean {
    if (checkpoint === undefined || name === undefined || name.trim().length === 0) {
        return false;
    }
    return checkpoint.filename === filename && (checkpoint.name ?? 'f') === name;
}

/** Whether one advection term carries the imported velocity checkpoint. */
function isImportedAdvectionTerm(term: FestimState['driftTerms'][number], checkpointFile: string, velocityName: string): boolean {
    if (term.kind !== 'advection') {
        return false;
    }
    const velocity = term.velocity as FestimVelocityField | undefined;
    return (
        velocity !== undefined && velocity.kind === 'fem-function' && matchesCheckpoint(velocity.checkpoint, checkpointFile, velocityName)
    );
}

/** Maximum mapped fields carried into a CFD explain evidence snapshot. */
export const MAX_CFD_EXPLAIN_FIELDS = 20;

/** Maximum patches carried into a CFD explain evidence snapshot. */
export const MAX_CFD_EXPLAIN_PATCHES = 20;

/** Maximum findings carried into a CFD explain evidence snapshot. */
export const MAX_CFD_EXPLAIN_FINDINGS = 20;

/** Maximum planned-change rows carried into a CFD explain evidence snapshot. */
export const MAX_CFD_EXPLAIN_CHANGES = 20;

/** One mapped field reduced for the read-only CFD explain capability. */
export interface FestimCfdFieldEvidence {
    readonly role: string;
    readonly name: string;
    readonly unit: string;
    readonly min: number | null;
    readonly max: number | null;
    readonly mean: number | null;
}

/** One OpenFOAM patch mapped onto its FESTIM surface target for explanation. */
export interface FestimCfdPatchEvidence {
    readonly patch: string;
    readonly type: string;
    readonly tag: number;
    /** FESTIM surface target written by the import (a surface tag subdomain). */
    readonly targetSurface: string;
    /** Boundary role inferred from the patch name/type for the explanation. */
    readonly role: string;
}

/** One preview finding reduced for the read-only CFD explain capability. */
export interface FestimCfdFindingEvidence {
    readonly severity: string;
    readonly code?: string;
    readonly path?: string;
    readonly message: string;
}

/**
 * Bounded, redacted evidence for explaining one CFD handoff preview: case
 * file name only (never a directory), field ranges and units, the D_eff
 * derivation inputs by name, the patch-to-surface mapping, the same-mesh
 * verdict, and the preview findings. Arrays are capped and strings are
 * path-redacted so the snapshot is safe to hand to a model call.
 */
export interface FestimCfdExplainEvidence {
    readonly caseFile: string;
    readonly region?: string;
    readonly sourceTime?: number;
    readonly previewSuccess: boolean;
    readonly previewError?: string;
    readonly cellType: string;
    readonly cellCount: number;
    readonly sameMesh: { readonly verified: boolean; readonly reason: string };
    readonly fields: readonly FestimCfdFieldEvidence[];
    readonly fieldsTruncated: boolean;
    readonly diffusivity: {
        readonly material: string;
        readonly species: string;
        readonly turbulentSchmidtNumber: number | null;
        readonly stabilizationDelta: number | null;
        readonly includeStabilization: boolean;
        readonly formula: string;
        readonly range?: { readonly unit: string; readonly min: number | null; readonly max: number | null; readonly mean: number | null };
    };
    readonly patches: readonly FestimCfdPatchEvidence[];
    readonly patchCount: number;
    readonly patchesTruncated: boolean;
    readonly findings: readonly FestimCfdFindingEvidence[];
    readonly findingCounts: { readonly error: number; readonly warning: number; readonly info: number };
    readonly findingsTruncated: boolean;
    readonly changes: readonly { readonly path: string; readonly description: string }[];
}

/** Basename of a case path (directory components never reach the evidence). */
function cfdEvidenceBasename(filePath: string): string {
    const parts = filePath.split(/[\\/]/).filter((part) => part.length > 0);
    return parts[parts.length - 1] ?? filePath;
}

/** Replace absolute path runs in free text with their basename and cap the length. */
function redactCfdEvidenceText(text: string, maxLength = 512): string {
    const redacted = text
        .replace(/(^|[\s('":])(?:[A-Za-z]:)?(?:[\\/][^\s:'"\\/]+)+[\\/]?/g, (_match, prefix: string) => {
            return `${prefix}${cfdEvidenceBasename(_match.trim())}`;
        })
        .replace(/\s+/g, ' ')
        .trim();
    return redacted.length > maxLength ? redacted.slice(0, maxLength) : redacted;
}

/** Cap one evidence string (trim, path-redact, truncate). */
function cfdEvidenceText(value: string | undefined, maxLength: number): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    const text = redactCfdEvidenceText(value, maxLength);
    return text.length > 0 ? text : undefined;
}

/** Keep a finite number, or `null` when the value is unavailable. */
function cfdEvidenceNumber(value: number | null | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Boundary role inferred from an OpenFOAM patch name/type. */
function cfdPatchRole(patch: { readonly name: string; readonly type: string }): string {
    const name = patch.name.toLowerCase();
    const type = patch.type.toLowerCase();
    if (name.includes('outlet')) {
        return 'outlet';
    }
    if (name.includes('inlet')) {
        return 'inlet';
    }
    if (type.includes('symmetry') || name.includes('symmetry')) {
        return 'symmetry';
    }
    if (type === 'wall' || name.includes('wall')) {
        return 'wall';
    }
    return patch.type.trim().length > 0 ? patch.type : 'patch';
}

/** Display label for the diffusivity material/species picked in the form. */
function cfdTargetLabel(entries: ReadonlyArray<{ readonly id: number; readonly name: string }>, idText: string, fallback: string): string {
    const id = parsePositiveInteger(idText);
    if (id === undefined) {
        return fallback;
    }
    const entry = entries.find((candidate) => candidate.id === id);
    return entry !== undefined ? `${entry.name} (#${entry.id})` : `${fallback} #${id}`;
}

/**
 * Build the bounded, redacted evidence snapshot the read-only
 * `nuke.festim.explainCfdImport` capability returns for the active preview.
 * Pure over the preview result, the dialog form, and the case state; every
 * array is capped and absolute paths survive only as basenames.
 */
export function buildCfdExplainEvidence(
    preview: CfdHandoffPreviewResult,
    form: CfdHandoffForm,
    state: FestimState
): FestimCfdExplainEvidence {
    const inspection = preview.inspection;
    const cellType = inspection?.cellType ?? null;
    const hasMeshMismatch = preview.findings.some((finding) => finding.code === 'cfd.mesh-mismatch');
    const sameMesh =
        inspection === undefined
            ? { verified: false, reason: 'No case inspection in the preview.' }
            : !inspection.success
              ? { verified: false, reason: 'Case inspection failed.' }
              : cellType === null
                ? { verified: false, reason: 'Mixed cell types; the same-mesh import needs one hexahedron or tetrahedron mesh.' }
                : hasMeshMismatch
                  ? { verified: false, reason: 'A cfd.mesh-mismatch finding blocks the same mesh.' }
                  : {
                        verified: true,
                        reason: `Single ${cellType} mesh with ${inspection.cellCount} cells and no mesh-mismatch finding.`
                    };
    const diffusivityField = preview.fields.find((field) => field.role === 'diffusivity');
    const schmidt = parseFinite(form.turbulentSchmidtNumber);
    const delta = parseFinite(form.stabilizationDelta);
    const sourceTime = parseFinite(form.sourceTime);
    const findingCounts = { error: 0, warning: 0, info: 0 };
    for (const finding of preview.findings) {
        if (finding.severity === 'error' || finding.severity === 'warning' || finding.severity === 'info') {
            findingCounts[finding.severity] += 1;
        }
    }
    const previewError = cfdEvidenceText(preview.error, 512);
    return {
        caseFile: cfdEvidenceBasename(form.casePath.trim()) || cfdEvidenceBasename(preview.error ?? 'case.foam'),
        ...(form.region.trim().length > 0 ? { region: redactCfdEvidenceText(form.region, 128) } : {}),
        ...(Number.isFinite(sourceTime) && sourceTime >= 0 ? { sourceTime } : {}),
        previewSuccess: preview.success,
        ...(previewError !== undefined ? { previewError } : {}),
        cellType: cellType ?? (inspection?.success === true ? 'mixed' : 'unread'),
        cellCount: inspection?.cellCount ?? 0,
        sameMesh,
        fields: preview.fields.slice(0, MAX_CFD_EXPLAIN_FIELDS).map((field) => ({
            role: field.role,
            name: redactCfdEvidenceText(field.name, 128),
            unit: redactCfdEvidenceText(field.unit, 64),
            min: cfdEvidenceNumber(field.min),
            max: cfdEvidenceNumber(field.max),
            mean: cfdEvidenceNumber(field.mean)
        })),
        fieldsTruncated: preview.fields.length > MAX_CFD_EXPLAIN_FIELDS,
        diffusivity: {
            material: cfdTargetLabel(state.materials ?? [], form.materialId, 'material'),
            species: cfdTargetLabel(state.species ?? [], form.speciesId, 'species'),
            turbulentSchmidtNumber: Number.isFinite(schmidt) ? schmidt : null,
            stabilizationDelta: Number.isFinite(delta) ? delta : null,
            includeStabilization: form.includeStabilization,
            formula: `D_eff = D_fickian(${form.temperatureField.trim() || 'T'}) + ${
                form.turbulentViscosityField.trim() || 'nut'
            }/Sc_t${form.includeStabilization ? ' + delta * h * |U|' : ''}`,
            ...(diffusivityField !== undefined
                ? {
                      range: {
                          unit: redactCfdEvidenceText(diffusivityField.unit, 64),
                          min: cfdEvidenceNumber(diffusivityField.min),
                          max: cfdEvidenceNumber(diffusivityField.max),
                          mean: cfdEvidenceNumber(diffusivityField.mean)
                      }
                  }
                : {})
        },
        patches: preview.patches.slice(0, MAX_CFD_EXPLAIN_PATCHES).map((patch) => ({
            patch: redactCfdEvidenceText(patch.name, 128),
            type: redactCfdEvidenceText(patch.type, 64),
            tag: patch.tag,
            targetSurface: `surface tag ${patch.tag}`,
            role: cfdPatchRole(patch)
        })),
        patchCount: preview.patches.length,
        patchesTruncated: preview.patches.length > MAX_CFD_EXPLAIN_PATCHES,
        findings: preview.findings.slice(0, MAX_CFD_EXPLAIN_FINDINGS).map((finding) => ({
            severity: finding.severity,
            ...(finding.code !== undefined ? { code: finding.code } : {}),
            ...(finding.path !== undefined ? { path: finding.path } : {}),
            message: redactCfdEvidenceText(finding.message, 512)
        })),
        findingCounts,
        findingsTruncated: preview.findings.length > MAX_CFD_EXPLAIN_FINDINGS,
        changes: preview.changes.slice(0, MAX_CFD_EXPLAIN_CHANGES).map((change) => ({
            path: change.path,
            description: redactCfdEvidenceText(change.description, 256)
        }))
    };
}

/**
 * Remove one CFD import from a copied state: the provenance, the imported
 * advection term, temperature checkpoint, source checkpoint, and material
 * override. The mesh, subdomains, and written XDMF/HDF5 files stay untouched.
 */
export function removeCfdImport(state: FestimState, importId: number): FestimState {
    const next = JSON.parse(JSON.stringify(state)) as FestimState;
    const imports = Array.isArray(next.cfd) ? next.cfd : [];
    const target = imports.find((entry) => entry.id === importId);
    if (target === undefined) {
        return next;
    }
    next.cfd = imports.filter((entry) => entry.id !== importId);
    next.driftTerms = (next.driftTerms ?? []).filter(
        (term) => !isImportedAdvectionTerm(term, target.checkpointFile, target.fields.velocity)
    );
    if (Array.isArray(next.advectionTerms)) {
        next.advectionTerms = next.advectionTerms.filter(
            (term) => !isImportedAdvectionTerm(term, target.checkpointFile, target.fields.velocity)
        );
    }
    next.temperature = (next.temperature ?? []).filter(
        (entry) =>
            !(
                entry.kind === 'checkpoint' &&
                entry.file === target.checkpointFile &&
                (entry.checkpointName ?? 'f') === target.fields.temperature
            )
    );
    next.sources = (next.sources ?? []).filter(
        (source) => !matchesCheckpoint(source.checkpoint, target.checkpointFile, target.fields.source)
    );
    for (const material of next.materials ?? []) {
        if (material.diffusivity?.cfdImportId === importId) {
            delete material.diffusivity;
        }
    }
    return next;
}
