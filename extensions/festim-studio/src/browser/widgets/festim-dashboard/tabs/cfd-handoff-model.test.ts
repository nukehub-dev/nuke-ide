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

import { describe, expect, it } from 'vitest';
import { createDefaultFestimState, type FestimCfdImport, type FestimState } from '../../../../common/festim-state-schema';
import type { CfdHandoffPreviewResult } from '../../../../common/festim-protocol';
import {
    buildCfdApplyRequest,
    buildCfdExplainEvidence,
    buildCfdPreviewRequest,
    cfdApplyBlockedReason,
    cfdFieldOptions,
    CFD_DIFFUSIVITY_ACTION,
    createCfdHandoffForm,
    eligibleCfdMaterials,
    eligibleCfdSpecies,
    hasEligibleCfdDiffusivityTarget,
    materialDiffusionValue,
    mobileSpeciesForMaterial,
    previewHasErrors,
    removeCfdImport,
    summarizeCfdInspection,
    summarizeCfdPreview,
    validateCfdHandoffForm
} from './cfd-handoff-model';

const CFD_CHECKPOINT = 'channel.cfd-fields.h5';
const CFD_MESH = 'channel.cfd-mesh.xdmf';

function readyState(): FestimState {
    const state = createDefaultFestimState();
    state.metadata.name = 'CFD channel';
    state.materials.push({ id: 1, name: 'FLiBe', d0: 1e-7, eD: 0.2, kS0: 1e20, eKS: 0.1, solubilityLaw: 'sievert' });
    state.materials.push({ id: 2, name: 'No pair' });
    state.species.push({ id: 1, name: 'H', mobile: true });
    state.species.push({ id: 2, name: 'He', mobile: false });
    state.subdomains.push({ id: 1, kind: 'volume', materialId: 1 });
    state.subdomains.push({ id: 1, kind: 'surface' });
    state.temperature.push({ id: 1, kind: 'constant', value: 500 });
    return state;
}

function cfdImport(overrides: Partial<FestimCfdImport> = {}): FestimCfdImport {
    return {
        id: 1,
        casePath: 'channel.foam',
        sourceTime: 2.5,
        region: 'default',
        cellType: 'hexahedron',
        cellCount: 512,
        meshFile: CFD_MESH,
        facetFile: CFD_MESH,
        checkpointFile: CFD_CHECKPOINT,
        fields: { velocity: 'U', temperature: 'T', turbulentViscosity: 'nut', source: 'tritProd', diffusivity: 'D_eff' },
        source: { kind: 'particle', name: 'tritProd', unit: '1/m^3/s', scale: 1, speciesId: 1, volumeId: 1 },
        diffusivity: { materialId: 1, speciesId: 1, turbulentSchmidtNumber: 0.5, stabilizationDelta: 0.1, includeStabilization: true },
        patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
        importedAt: '2026-01-01T00:00:00.000Z',
        ...overrides
    };
}

function importedState(): FestimState {
    const state = readyState();
    state.mesh = [{ id: 1, kind: 'xdmf', volumeFile: CFD_MESH, facetFile: CFD_MESH, coordinateSystem: 'cartesian', meshDimension: 3 }];
    state.cfd = [cfdImport()];
    state.materials[0] = {
        ...state.materials[0],
        diffusivity: {
            kind: 'checkpoint',
            checkpoint: { filename: CFD_CHECKPOINT, name: 'D_eff', timestamp: 0, backend: 'h5py', meshId: 1 },
            source: 'cfd',
            cfdImportId: 1,
            materialId: 1,
            speciesId: 1
        }
    };
    state.driftTerms.push({
        id: 1,
        kind: 'advection',
        speciesId: 1,
        subdomainId: 1,
        velocity: {
            kind: 'fem-function',
            filename: CFD_CHECKPOINT,
            checkpoint: { filename: CFD_CHECKPOINT, name: 'U', timestamp: 0, backend: 'h5py', meshId: 1 }
        }
    });
    state.driftTerms.push({
        id: 2,
        kind: 'advection',
        speciesId: 1,
        subdomainId: 1,
        velocity: {
            kind: 'fem-function',
            filename: 'other.h5',
            checkpoint: { filename: 'other.h5', name: 'velocity', timestamp: 0, backend: 'h5py' }
        }
    });
    state.temperature = [
        { id: 2, kind: 'checkpoint', file: CFD_CHECKPOINT, checkpointName: 'T', checkpointTimestamp: 0, checkpointBackend: 'h5py' },
        { id: 3, kind: 'constant', value: 500 }
    ];
    state.sources.push({
        id: 2,
        kind: 'particle',
        speciesId: 1,
        volumeId: 1,
        checkpoint: { filename: CFD_CHECKPOINT, name: 'tritProd', timestamp: 0, backend: 'h5py' }
    });
    state.sources.push({ id: 3, kind: 'particle', speciesId: 1, volumeId: 1, value: 1e10 });
    return state;
}

function validForm() {
    const form = createCfdHandoffForm(readyState());
    form.casePath = 'channel.foam';
    form.sourceTime = '2.5';
    form.velocityField = 'U';
    form.temperatureField = 'T';
    form.turbulentViscosityField = 'nut';
    form.materialId = '1';
    form.speciesId = '1';
    form.turbulentSchmidtNumber = '0.5';
    form.stabilizationDelta = '0.1';
    return form;
}

function previewFixture(overrides: Partial<CfdHandoffPreviewResult> = {}): CfdHandoffPreviewResult {
    return {
        success: true,
        inspection: {
            success: true,
            times: [0, 2.5],
            regions: ['default'],
            cellType: 'hexahedron',
            cellCount: 512,
            fields: ['U', 'T', 'nut', 'tritProd'],
            patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
            warnings: []
        },
        fields: [{ role: 'velocity', name: 'U', unit: 'm/s', min: 0, max: 1, mean: 0.5 }],
        patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
        findings: [],
        changes: [{ path: 'mesh.0', description: 'Attach the CFD XDMF mesh' }],
        ...overrides
    };
}

describe('CFD handoff form model', () => {
    it('defaults the field names, first eligible material/species, and diffusivity options', () => {
        const form = createCfdHandoffForm(readyState());

        expect(form.casePath).toBe('');
        expect(form.sourceTime).toBe('');
        expect(form.velocityField).toBe('U');
        expect(form.temperatureField).toBe('T');
        expect(form.turbulentViscosityField).toBe('nut');
        expect(form.sourceEnabled).toBe(false);
        expect(form.materialId).toBe('1');
        expect(form.speciesId).toBe('1');
        expect(form.turbulentSchmidtNumber).toBe('0.5');
        expect(form.stabilizationDelta).toBe('0.1');
        expect(form.includeStabilization).toBe(true);
        expect(form.sourceScale).toBe('1');
        expect(form.sourceVolumeId).toBe('1');
    });

    it('re-imports the stored case, fields, source, and diffusivity selection', () => {
        const form = createCfdHandoffForm(importedState());

        expect(form.casePath).toBe('channel.foam');
        expect(form.sourceTime).toBe('2.5');
        expect(form.region).toBe('default');
        expect(form.velocityField).toBe('U');
        expect(form.sourceEnabled).toBe(true);
        expect(form.sourceField).toBe('tritProd');
        expect(form.sourceKind).toBe('particle');
        expect(form.sourceName).toBe('tritProd');
        expect(form.sourceSpeciesId).toBe('1');
        expect(form.materialId).toBe('1');
        expect(form.speciesId).toBe('1');
    });

    it('resolves eligible materials and mobile species with a complete Arrhenius pair', () => {
        const state = readyState();

        expect(eligibleCfdMaterials(state).map((material) => material.id)).toEqual([1]);
        expect(eligibleCfdSpecies(state, 1).map((species) => species.id)).toEqual([1]);
        expect(eligibleCfdSpecies(state, 2)).toEqual([]);
        expect(hasEligibleCfdDiffusivityTarget(state)).toBe(true);
        expect(mobileSpeciesForMaterial(state, state.materials[0]).map((species) => species.id)).toEqual([1]);
        expect(materialDiffusionValue(state.materials[0], 'd0', state.species[0])).toBe(1e-7);
        expect(materialDiffusionValue(state.materials[0], 'd0', state.species[1])).toBe(1e-7);
        const dictMaterial = { id: 3, name: 'dict', d0: { H: 1e-8 }, eD: { H: 0.3 } };
        expect(materialDiffusionValue(dictMaterial, 'd0', state.species[0])).toBe(1e-8);
        expect(materialDiffusionValue(dictMaterial, 'd0', state.species[1])).toBeUndefined();
    });

    it('honors discontinuous species subdomain restrictions when resolving a material', () => {
        const state = readyState();
        state.problemKind = 'discontinuous';
        state.species[0] = { ...state.species[0], subdomains: [3] };
        state.subdomains.push({ id: 2, kind: 'volume', materialId: 1 });

        expect(mobileSpeciesForMaterial(state, state.materials[0]).map((species) => species.id)).toEqual([]);
        expect(hasEligibleCfdDiffusivityTarget(state)).toBe(false);
    });

    it('reports missing material/species with the exact action when no pair is eligible', () => {
        const state = readyState();
        state.materials = [{ id: 1, name: 'No pair' }];
        const form = createCfdHandoffForm(state);
        form.casePath = 'channel.foam';

        const issues = validateCfdHandoffForm(state, form);

        expect(hasEligibleCfdDiffusivityTarget(state)).toBe(false);
        expect(issues.some((issue) => issue.message === CFD_DIFFUSIVITY_ACTION)).toBe(true);
    });

    it('validates the case path, source time, fields, and diffusivity numbers', () => {
        const state = readyState();
        const form = validForm();
        form.casePath = ' ';
        form.sourceTime = '-1';
        form.velocityField = '';
        form.turbulentSchmidtNumber = '0';
        form.stabilizationDelta = '-1';

        const codes = validateCfdHandoffForm(state, form).map((issue) => issue.code);

        expect(codes).toContain('cfd.missing-case');
        expect(codes).toContain('cfd.invalid-source-time');
        expect(codes).toContain('cfd.invalid-fields');
        expect(codes).toContain('cfd.invalid-diffusivity');
    });

    it('validates the optional source target fields', () => {
        const state = readyState();
        const form = validForm();
        form.sourceEnabled = true;
        form.sourceField = '';
        form.sourceName = ' ';
        form.sourceUnit = '';
        form.sourceScale = '0';
        form.sourceVolumeId = '';
        form.sourceSpeciesId = '2';
        form.sourceKind = 'particle';

        const issues = validateCfdHandoffForm(state, form);
        const paths = issues.filter((issue) => issue.severity === 'error').map((issue) => issue.path);

        expect(paths).toContain('cfd.source.field');
        expect(paths).toContain('cfd.source.name');
        expect(paths).toContain('cfd.source.unit');
        expect(paths).toContain('cfd.source.scale');
        expect(paths).toContain('cfd.source.volumeId');
        expect(paths).toContain('cfd.source.speciesId');
    });

    it('requires a working directory for apply but not for preview', () => {
        const state = readyState();
        const form = validForm();

        expect(validateCfdHandoffForm(state, form).some((issue) => issue.code === 'cfd.working-directory')).toBe(false);
        expect(
            validateCfdHandoffForm(state, form, { requireWorkingDirectory: true }).some((issue) => issue.code === 'cfd.working-directory')
        ).toBe(true);
    });

    it('allows an empty case mesh, reuses the same CFD import, and rejects a different mesh', () => {
        const empty = readyState();
        expect(validateCfdHandoffForm(empty, validForm()).some((issue) => issue.path === 'mesh')).toBe(false);

        const reimport = importedState();
        expect(validateCfdHandoffForm(reimport, validForm()).some((issue) => issue.path === 'mesh')).toBe(false);

        const different = readyState();
        different.mesh = [{ id: 4, kind: 'mesh1d', vertices: [0, 1] }];
        const mismatch = validateCfdHandoffForm(different, validForm());
        expect(mismatch.some((issue) => issue.code === 'cfd.mesh-mismatch')).toBe(true);
        expect(mismatch.some((issue) => issue.message.includes('Create a new FESTIM project for this CFD case'))).toBe(true);

        const multiMesh = importedState();
        multiMesh.mesh.push({ id: 2, kind: 'mesh1d', vertices: [0, 1] });
        expect(validateCfdHandoffForm(multiMesh, validForm()).some((issue) => issue.code === 'cfd.mesh-mismatch')).toBe(true);
    });

    it('builds the preview and apply requests with an explicit source mapping', () => {
        const state = readyState();
        const form = validForm();
        form.sourceEnabled = true;
        form.sourceField = 'tritProd';
        form.sourceName = 'tritProd';
        form.sourceUnit = '1/m^3/s';
        form.sourceScale = '1e3';
        form.sourceKind = 'particle';
        form.sourceSpeciesId = '1';
        form.sourceVolumeId = '1';
        form.region = 'default';

        const request = buildCfdPreviewRequest(state, form, '/workspace/case', '/workspace/case.nuke-festim');

        expect(request.state).toBe(state);
        expect(request.foamFile).toBe('channel.foam');
        expect(request.sourceTime).toBe(2.5);
        expect(request.region).toBe('default');
        expect(request.workingDirectory).toBe('/workspace/case');
        expect(request.projectPath).toBe('/workspace/case.nuke-festim');
        expect(request.fields).toEqual({
            velocity: 'U',
            temperature: 'T',
            turbulentViscosity: 'nut',
            source: {
                field: 'tritProd',
                kind: 'particle',
                name: 'tritProd',
                unit: '1/m^3/s',
                scale: 1000,
                speciesId: 1,
                volumeId: 1
            }
        });
        expect(request.diffusivity).toEqual({
            materialId: 1,
            speciesId: 1,
            turbulentSchmidtNumber: 0.5,
            stabilizationDelta: 0.1,
            includeStabilization: true
        });
        expect(buildCfdApplyRequest(state, form, '/workspace/case', '/workspace/case.nuke-festim')).toEqual(request);
    });

    it('omits a blank source, blank time, and blank region from the request', () => {
        const state = readyState();
        const form = validForm();
        form.sourceTime = '';
        form.region = '';
        form.sourceEnabled = false;

        const request = buildCfdPreviewRequest(state, form);

        expect(request.sourceTime).toBeUndefined();
        expect(request.region).toBeUndefined();
        expect(request.fields.source).toBeUndefined();
        expect(request.workingDirectory).toBeUndefined();
        expect(request.projectPath).toBeUndefined();
    });

    it('keeps an explicit zero source time (the case snapshot at t = 0)', () => {
        const state = readyState();
        const form = validForm();
        form.sourceTime = '0';

        expect(validateCfdHandoffForm(state, form).some((issue) => issue.code === 'cfd.invalid-source-time')).toBe(false);
        expect(buildCfdPreviewRequest(state, form).sourceTime).toBe(0);
    });

    it('gates apply on a confirmed preview, no error findings, and a working directory', () => {
        const state = readyState();
        const form = validForm();
        const preview = previewFixture();

        expect(cfdApplyBlockedReason(state, form, undefined, '/workspace/case', false)).toBe('Preview the import first.');
        expect(cfdApplyBlockedReason(state, form, preview, '/workspace/case', false)).toBe(
            'Preview the import again to confirm the current settings.'
        );
        expect(cfdApplyBlockedReason(state, form, preview, '/workspace/case', true)).toBeUndefined();
        expect(cfdApplyBlockedReason(state, form, preview, undefined, true)).toBe('Fix the highlighted import settings first.');
        expect(
            cfdApplyBlockedReason(
                state,
                form,
                previewFixture({ findings: [{ severity: 'error', category: 'mesh', message: 'bad' }] }),
                '/workspace/case',
                true
            )
        ).toBe('Fix the preview error findings and preview again.');
        expect(
            cfdApplyBlockedReason(
                state,
                form,
                previewFixture({ inspection: { ...preview.inspection!, cellType: null } }),
                '/workspace/case',
                true
            )
        ).toContain('mixes cell types');
    });

    it('flags preview errors and summarizes inspection and preview state', () => {
        expect(previewHasErrors(previewFixture())).toBe(false);
        expect(previewHasErrors(previewFixture({ findings: [{ severity: 'error', category: 'mesh', message: 'bad' }] }))).toBe(true);
        expect(summarizeCfdInspection(undefined)).toBe('No case read yet.');
        expect(summarizeCfdInspection(previewFixture().inspection)).toBe('512 hexahedron cells · 4 fields · 1 patch');
        expect(summarizeCfdPreview(previewFixture())).toBe('512 cells · 1 field · 1 patch · ready');
    });

    it('offers the contract field names before inspection and the case fields after', () => {
        expect(cfdFieldOptions(undefined, 'velocity')).toEqual(['U']);
        expect(cfdFieldOptions(undefined, 'temperature')).toEqual(['T']);
        expect(cfdFieldOptions(undefined, 'turbulentViscosity')).toEqual(['nut']);
        expect(cfdFieldOptions(undefined, 'source')).toEqual([]);
        const inspection = previewFixture().inspection!;
        expect(cfdFieldOptions(inspection, 'velocity')).toEqual(['U', 'T', 'nut', 'tritProd']);
        expect(cfdFieldOptions(inspection, 'source')).toEqual(['U', 'T', 'nut', 'tritProd']);
    });

    it('removes the import provenance, checkpoints, advection term, and material override only', () => {
        const state = importedState();
        const original = JSON.stringify(state);

        const next = removeCfdImport(state, 1);

        expect(JSON.stringify(state)).toBe(original);
        expect(next.cfd).toEqual([]);
        expect(next.driftTerms.map((term) => term.id)).toEqual([2]);
        expect(next.temperature.map((entry) => entry.id)).toEqual([3]);
        expect(next.sources.map((source) => source.id)).toEqual([3]);
        expect(next.materials[0].diffusivity).toBeUndefined();
        expect(next.materials[0].d0).toBe(1e-7);
        expect(next.materials[0].eD).toBe(0.2);
        expect(next.mesh).toEqual(state.mesh);
        expect(next.subdomains).toEqual(state.subdomains);
    });

    it('builds bounded, redacted explain evidence from the preview, form, and state', () => {
        const state = readyState();
        const form = validForm();
        form.casePath = '/home/user/secret/channel.foam';
        form.region = 'default';
        const preview = previewFixture({
            error: 'Could not read /home/user/secret/channel.foam. Try again.',
            fields: [
                { role: 'velocity', name: 'U', unit: 'm/s', min: 0, max: 1, mean: 0.5 },
                { role: 'temperature', name: 'T', unit: 'K', min: 300, max: 900, mean: 600 },
                { role: 'turbulentViscosity', name: 'nut', unit: 'm^2/s', min: 0, max: 1e-3, mean: 2e-4 },
                { role: 'source', name: 'tritProd', unit: '1/m^3/s', min: null, max: null, mean: null },
                { role: 'diffusivity', name: 'D_eff', unit: 'm^2/s', min: 1e-7, max: 2e-7, mean: 1.5e-7 }
            ],
            patches: [
                { name: 'inlet', type: 'patch', tag: 1 },
                { name: 'outlet', type: 'patch', tag: 2 },
                { name: 'wallTop', type: 'wall', tag: 3 }
            ],
            findings: [
                {
                    severity: 'warning',
                    category: 'mesh',
                    code: 'cfd.multi-species',
                    message: 'Field at /home/user/secret/channel.foam needs review.'
                }
            ]
        });

        const evidence = buildCfdExplainEvidence(preview, form, state);

        expect(evidence.caseFile).toBe('channel.foam');
        expect(evidence.region).toBe('default');
        expect(evidence.sourceTime).toBe(2.5);
        expect(JSON.stringify(evidence)).not.toContain('/home/user/secret');
        expect(evidence.previewError).toContain('channel.foam');
        expect(evidence.sameMesh.verified).toBe(true);
        expect(evidence.cellType).toBe('hexahedron');
        expect(evidence.cellCount).toBe(512);
        expect(evidence.fields.map((field) => field.role)).toEqual([
            'velocity',
            'temperature',
            'turbulentViscosity',
            'source',
            'diffusivity'
        ]);
        expect(evidence.fields[3]).toMatchObject({ min: null, max: null, mean: null });
        expect(evidence.diffusivity.material).toBe('FLiBe (#1)');
        expect(evidence.diffusivity.species).toBe('H (#1)');
        expect(evidence.diffusivity.turbulentSchmidtNumber).toBe(0.5);
        expect(evidence.diffusivity.stabilizationDelta).toBe(0.1);
        expect(evidence.diffusivity.includeStabilization).toBe(true);
        expect(evidence.diffusivity.formula).toBe('D_eff = D_fickian(T) + nut/Sc_t + delta * h * |U|');
        expect(evidence.diffusivity.range).toEqual({ unit: 'm^2/s', min: 1e-7, max: 2e-7, mean: 1.5e-7 });
        expect(evidence.patches).toEqual([
            { patch: 'inlet', type: 'patch', tag: 1, targetSurface: 'surface tag 1', role: 'inlet' },
            { patch: 'outlet', type: 'patch', tag: 2, targetSurface: 'surface tag 2', role: 'outlet' },
            { patch: 'wallTop', type: 'wall', tag: 3, targetSurface: 'surface tag 3', role: 'wall' }
        ]);
        expect(evidence.findings[0]).toMatchObject({ severity: 'warning', code: 'cfd.multi-species' });
        expect(evidence.findingCounts).toEqual({ error: 0, warning: 1, info: 0 });
    });

    it('caps explain evidence arrays and flags truncation', () => {
        const state = readyState();
        const form = validForm();
        const patches = Array.from({ length: 25 }, (_entry, index) => ({
            name: `patch${index}`,
            type: 'patch',
            tag: index + 1
        }));
        const findings = Array.from({ length: 25 }, (_entry, index) => ({
            severity: 'info' as const,
            category: 'mesh' as const,
            code: `cfd.test-${index}`,
            message: `Finding ${index}`
        }));
        const fields = Array.from({ length: 25 }, (_entry, index) => ({
            role: 'velocity' as const,
            name: `U${index}`,
            unit: 'm/s',
            min: 0,
            max: 1,
            mean: 0.5
        }));

        const evidence = buildCfdExplainEvidence(previewFixture({ patches, findings, fields }), form, state);

        expect(evidence.patches).toHaveLength(20);
        expect(evidence.patchCount).toBe(25);
        expect(evidence.patchesTruncated).toBe(true);
        expect(evidence.findings).toHaveLength(20);
        expect(evidence.findingsTruncated).toBe(true);
        expect(evidence.findingCounts.info).toBe(25);
        expect(evidence.fields).toHaveLength(20);
        expect(evidence.fieldsTruncated).toBe(true);
    });

    it('reports same-mesh as unverified for mixed cells and mesh-mismatch findings', () => {
        const state = readyState();
        const form = validForm();
        const mixed = previewFixture();
        mixed.inspection = { ...mixed.inspection!, cellType: null };
        expect(buildCfdExplainEvidence(mixed, form, state).sameMesh.verified).toBe(false);
        expect(buildCfdExplainEvidence(mixed, form, state).cellType).toBe('mixed');

        const mismatch = previewFixture({
            findings: [
                {
                    severity: 'error',
                    category: 'mesh',
                    code: 'cfd.mesh-mismatch',
                    message: 'This case already has a mesh.'
                }
            ]
        });
        const evidence = buildCfdExplainEvidence(mismatch, form, state);
        expect(evidence.sameMesh.verified).toBe(false);
        expect(evidence.sameMesh.reason).toContain('cfd.mesh-mismatch');
    });

    it('keeps every collection untouched when the import id is unknown', () => {
        const state = importedState();
        const next = removeCfdImport(state, 99);

        expect(next.cfd?.map((entry) => entry.id)).toEqual([1]);
        expect(next.driftTerms).toHaveLength(state.driftTerms.length);
        expect(next.materials[0].diffusivity).toBeDefined();
    });
});
