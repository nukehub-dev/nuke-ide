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

import { describe, it, expect } from 'vitest';
import { FESTIM_STATE_SCHEMA_VERSION, cfdImportOf, createDefaultFestimState, validateFestimState } from './festim-state-schema';
import type { FestimCfdImport, FestimDiffusivityOverride, FestimState } from './festim-state-schema';
import { migrateProjectFile, normalizeProjectFile } from './festim-state-migration';
import type { CfdHandoffRequest, FestimBackendService } from './festim-protocol';

/** One valid CFD import provenance entry. */
function createCfdImport(overrides: Partial<FestimCfdImport> = {}): FestimCfdImport {
    return {
        id: 1,
        casePath: 'cfd/model.foam',
        sourceTime: 10,
        cellType: 'hexahedron',
        cellCount: 512,
        meshFile: 'cfd/model.cfd-mesh.xdmf',
        facetFile: 'cfd/model.cfd-facets.xdmf',
        checkpointFile: 'cfd/model.cfd-fields.h5',
        fields: {
            velocity: 'U',
            temperature: 'T',
            turbulentViscosity: 'nut',
            source: 'tritProd',
            diffusivity: 'D_eff'
        },
        source: {
            kind: 'particle',
            name: 'tritProd',
            unit: '1/m^3/s',
            scale: 1,
            speciesId: 1,
            volumeId: 1
        },
        diffusivity: {
            materialId: 1,
            speciesId: 1,
            turbulentSchmidtNumber: 0.5,
            stabilizationDelta: 0.1,
            includeStabilization: true
        },
        patches: [
            { name: 'inlet', type: 'patch', tag: 1 },
            { name: 'outlet', type: 'patch', tag: 2 }
        ],
        importedAt: '2026-05-01T00:00:00.000Z',
        ...overrides
    };
}

/** One valid CFD-derived material diffusivity override. */
function createDiffusivityOverride(overrides: Partial<FestimDiffusivityOverride> = {}): FestimDiffusivityOverride {
    return {
        kind: 'checkpoint',
        checkpoint: {
            filename: 'cfd/model.cfd-fields.h5',
            name: 'D_eff',
            timestamp: 0,
            backend: 'h5py',
            meshId: 1
        },
        source: 'cfd',
        cfdImportId: 1,
        materialId: 1,
        speciesId: 1,
        ...overrides
    };
}

/**
 * Explicit valid CFD-imported case: XDMF mesh, volume tag 1, one surface tag
 * per patch, one mobile species, material override, and the four checkpoint
 * consumers (velocity, temperature, source, diffusivity).
 */
function createCfdState(): FestimState {
    const state = createDefaultFestimState();
    state.mesh.push({
        id: 1,
        kind: 'xdmf',
        volumeFile: 'cfd/model.cfd-mesh.xdmf',
        facetFile: 'cfd/model.cfd-facets.xdmf',
        meshName: 'mesh',
        volumeMeshtagsName: 'mesh_tags',
        surfaceMeshtagsName: 'mesh_tags',
        coordinateSystem: 'cartesian',
        meshDimension: 3
    });
    state.materials.push({
        id: 1,
        name: 'FLiBe',
        d0: 1e-8,
        eD: 0.2,
        solubilityLaw: 'sievert',
        kS0: 1e20,
        eKS: 0.3,
        diffusivity: createDiffusivityOverride()
    });
    state.subdomains.push({ id: 1, kind: 'volume', materialId: 1 });
    state.subdomains.push({ id: 1, kind: 'surface' });
    state.subdomains.push({ id: 2, kind: 'surface' });
    state.species.push({ id: 1, name: 'H', mobile: true });
    state.boundaryConditions.push({ id: 1, kind: 'outflow', surfaceId: 2, speciesId: 1 });
    state.sources.push({
        id: 1,
        kind: 'particle',
        volumeId: 1,
        speciesId: 1,
        checkpoint: {
            filename: 'cfd/model.cfd-fields.h5',
            name: 'tritProd',
            timestamp: 0,
            backend: 'h5py',
            meshId: 1
        }
    });
    state.temperature.push({
        id: 1,
        kind: 'checkpoint',
        file: 'cfd/model.cfd-fields.h5',
        checkpointName: 'T',
        checkpointTimestamp: 0,
        checkpointBackend: 'h5py',
        checkpointMeshId: 1
    });
    state.driftTerms.push({
        id: 1,
        kind: 'advection',
        speciesId: 1,
        subdomainId: 1,
        velocity: {
            kind: 'fem-function',
            checkpoint: {
                filename: 'cfd/model.cfd-fields.h5',
                name: 'U',
                timestamp: 0,
                backend: 'h5py',
                meshId: 1
            }
        }
    });
    state.cfd = [createCfdImport()];
    return state;
}

/** The first CFD import of a test case (fails loudly when the fixture is broken). */
function cfdEntry(state: FestimState): FestimCfdImport {
    const entry = cfdImportOf(state);
    if (!entry) {
        throw new Error('expected the test case to carry a CFD import');
    }
    return entry;
}

/** Validation codes produced by one state. */
function codes(state: FestimState): string[] {
    return validateFestimState(state).issues.map((issue) => issue.code ?? '');
}

describe('FESTIM CFD handoff schema', () => {
    it('keeps projects without a CFD import valid and never invents one', () => {
        const state = createDefaultFestimState();
        expect(state.cfd).toBeUndefined();
        expect(cfdImportOf(state)).toBeUndefined();
        expect(codes(state).filter((code) => code.startsWith('cfd.') || code === 'materials.cfd-diffusivity-reference')).toEqual([]);
    });

    it('validates a fully wired CFD import cleanly', () => {
        const state = createCfdState();
        expect(validateFestimState(state)).toMatchObject({ valid: true, issues: [] });
        expect(cfdImportOf(state)).toEqual(createCfdImport());
    });

    it('rejects more than one CFD import', () => {
        const state = createCfdState();
        state.cfd = [createCfdImport(), createCfdImport({ id: 2 })];
        expect(codes(state)).toContain('cfd.multiple-imports');
    });

    it('rejects missing, empty, and absolute project paths', () => {
        const state = createCfdState();
        const entry = cfdEntry(state);
        entry.casePath = '';
        entry.meshFile = '   ';
        entry.facetFile = '/home/user/facets.xdmf';
        entry.checkpointFile = 'C:\\cases\\fields.h5';
        const issues = validateFestimState(state).issues.filter((issue) => issue.code === 'cfd.missing-path');
        expect(issues.map((issue) => issue.path)).toEqual(
            expect.arrayContaining(['cfd.1.casePath', 'cfd.1.meshFile', 'cfd.1.facetFile', 'cfd.1.checkpointFile'])
        );
    });

    it('rejects invalid source times', () => {
        const negative = createCfdState();
        cfdEntry(negative).sourceTime = -1;
        expect(codes(negative)).toContain('cfd.invalid-source-time');

        const notFinite = createCfdState();
        cfdEntry(notFinite).sourceTime = Number.NaN;
        expect(codes(notFinite)).toContain('cfd.invalid-source-time');
    });

    it('accepts only the two supported cell types', () => {
        const state = createCfdState();
        (cfdEntry(state) as unknown as Record<string, unknown>)['cellType'] = 'wedge';
        expect(codes(state)).toContain('cfd.invalid-cell-type');
    });

    it('requires a positive integer cell count', () => {
        const zero = createCfdState();
        cfdEntry(zero).cellCount = 0;
        expect(codes(zero)).toContain('cfd.invalid-cell-count');

        const fractional = createCfdState();
        cfdEntry(fractional).cellCount = 1.5;
        expect(codes(fractional)).toContain('cfd.invalid-cell-count');
    });

    it('pins the checkpoint field names', () => {
        const state = createCfdState();
        (cfdEntry(state).fields as unknown as Record<string, unknown>)['velocity'] = 'U_velocity';
        (cfdEntry(state).fields as unknown as Record<string, unknown>)['diffusivity'] = 'D_fick';
        expect(codes(state)).toContain('cfd.invalid-fields');
    });

    it('rejects duplicate patch names and tags, and non-positive tags', () => {
        const duplicateName = createCfdState();
        cfdEntry(duplicateName).patches = [
            { name: 'inlet', type: 'patch', tag: 1 },
            { name: 'inlet', type: 'patch', tag: 2 }
        ];
        expect(codes(duplicateName)).toContain('cfd.duplicate-patches');

        const duplicateTag = createCfdState();
        cfdEntry(duplicateTag).patches = [
            { name: 'inlet', type: 'patch', tag: 1 },
            { name: 'outlet', type: 'patch', tag: 1 }
        ];
        expect(codes(duplicateTag)).toContain('cfd.duplicate-patches');

        const zeroTag = createCfdState();
        cfdEntry(zeroTag).patches = [{ name: 'inlet', type: 'patch', tag: 0 }];
        expect(codes(zeroTag)).toContain('cfd.duplicate-patches');
    });

    it('validates the imported source mapping', () => {
        const badKind = createCfdState();
        (cfdEntry(badKind).source as unknown as Record<string, unknown>)['kind'] = 'radiation';
        expect(codes(badKind)).toContain('cfd.invalid-source');

        const badScale = createCfdState();
        (cfdEntry(badScale).source as unknown as Record<string, unknown>)['scale'] = 0;
        expect(codes(badScale)).toContain('cfd.invalid-source');

        const badVolume = createCfdState();
        (cfdEntry(badVolume).source as unknown as Record<string, unknown>)['volumeId'] = 9;
        expect(codes(badVolume)).toContain('cfd.invalid-source');

        const immobileSpecies = createCfdState();
        immobileSpecies.species.push({ id: 2, name: 'trapped', mobile: false });
        (cfdEntry(immobileSpecies).source as unknown as Record<string, unknown>)['speciesId'] = 2;
        expect(codes(immobileSpecies)).toContain('cfd.material-species');
    });

    it('requires a heat source to target a volume but not a species', () => {
        const state = createCfdState();
        const source = cfdEntry(state).source as unknown as Record<string, unknown>;
        source['kind'] = 'heat';
        delete source['speciesId'];
        expect(validateFestimState(state).issues).toEqual([]);

        source['volumeId'] = 9;
        expect(codes(state)).toContain('cfd.invalid-source');
    });

    it('validates the diffusivity material and mobile species', () => {
        const unknownMaterial = createCfdState();
        cfdEntry(unknownMaterial).diffusivity.materialId = 9;
        expect(codes(unknownMaterial)).toContain('cfd.material-species');

        const unknownSpecies = createCfdState();
        cfdEntry(unknownSpecies).diffusivity.speciesId = 9;
        expect(codes(unknownSpecies)).toContain('cfd.material-species');

        const immobileSpecies = createCfdState();
        immobileSpecies.species.push({ id: 2, name: 'trapped', mobile: false });
        cfdEntry(immobileSpecies).diffusivity.speciesId = 2;
        expect(codes(immobileSpecies)).toContain('cfd.material-species');

        const missingArrhenius = createCfdState();
        missingArrhenius.materials[0].d0 = { He: 1e-8 };
        missingArrhenius.materials[0].eD = { He: 0.2 };
        expect(codes(missingArrhenius)).toContain('cfd.invalid-diffusivity');
    });

    it('rejects invalid diffusivity options', () => {
        const schmidt = createCfdState();
        cfdEntry(schmidt).diffusivity.turbulentSchmidtNumber = 0;
        expect(codes(schmidt)).toContain('cfd.invalid-diffusivity');

        const delta = createCfdState();
        cfdEntry(delta).diffusivity.stabilizationDelta = -0.1;
        expect(codes(delta)).toContain('cfd.invalid-diffusivity');
    });

    it('rejects a material with more than one mobile species', () => {
        const state = createCfdState();
        state.species.push({ id: 2, name: 'D', mobile: true });
        expect(codes(state)).toContain('cfd.multiple-mobile-species');
    });

    it('reports a malformed cfd collection without throwing', () => {
        const notArray = createCfdState();
        (notArray as unknown as Record<string, unknown>)['cfd'] = 'cfd';
        expect(codes(notArray)).toContain('invalid-collection');

        const nullEntry = createCfdState();
        (nullEntry as unknown as Record<string, unknown>)['cfd'] = [null];
        expect(() => validateFestimState(nullEntry)).not.toThrow();
        expect(codes(nullEntry)).toContain('cfd.invalid-fields');
    });

    // Mesh wiring conflicts use the specific `cfd.mesh-mismatch` code; a missing
    // attached mesh or an unusable path stays on `cfd.missing-path`.
    it('requires the imported XDMF pair and its subdomain tags to stay attached', () => {
        const missingMesh = createCfdState();
        missingMesh.mesh = [];
        expect(codes(missingMesh)).toContain('cfd.missing-path');

        const extraMesh = createCfdState();
        extraMesh.mesh.push({ id: 2, kind: 'xdmf', volumeFile: 'other.xdmf', facetFile: 'other-facets.xdmf' });
        expect(codes(extraMesh)).toContain('cfd.mesh-mismatch');

        const wrongFiles = createCfdState();
        wrongFiles.mesh[0].volumeFile = 'cfd/other.xdmf';
        wrongFiles.mesh[0].facetFile = 'cfd/other-facets.xdmf';
        expect(codes(wrongFiles).filter((code) => code === 'cfd.mesh-mismatch').length).toBeGreaterThanOrEqual(2);

        const missingVolumeTag = createCfdState();
        missingVolumeTag.subdomains = missingVolumeTag.subdomains.filter(
            (subdomain) => !(subdomain.kind === 'volume' && subdomain.id === 1)
        );
        expect(codes(missingVolumeTag)).toContain('cfd.mesh-mismatch');

        const missingPatchTag = createCfdState();
        missingPatchTag.subdomains = missingPatchTag.subdomains.filter(
            (subdomain) => !(subdomain.kind === 'surface' && subdomain.id === 2)
        );
        expect(codes(missingPatchTag)).toContain('cfd.mesh-mismatch');
    });

    it('rejects a material override without a matching CFD import', () => {
        const state = createCfdState();
        delete state.cfd;
        expect(codes(state)).toContain('materials.cfd-diffusivity-reference');

        const wrongImport = createCfdState();
        wrongImport.materials[0].diffusivity = createDiffusivityOverride({ cfdImportId: 9 });
        expect(codes(wrongImport)).toContain('materials.cfd-diffusivity-reference');
    });

    it('pins the override checkpoint name, timestamp, and backend', () => {
        const name = createCfdState();
        name.materials[0].diffusivity = createDiffusivityOverride({
            checkpoint: { filename: 'cfd/model.cfd-fields.h5', name: 'D', timestamp: 0, backend: 'h5py' }
        });
        expect(codes(name)).toContain('materials.cfd-diffusivity-reference');

        const timestamp = createCfdState();
        timestamp.materials[0].diffusivity = createDiffusivityOverride({
            checkpoint: { filename: 'cfd/model.cfd-fields.h5', name: 'D_eff', timestamp: 5, backend: 'h5py' }
        });
        expect(codes(timestamp)).toContain('materials.cfd-diffusivity-reference');

        const backend = createCfdState();
        backend.materials[0].diffusivity = createDiffusivityOverride({
            checkpoint: { filename: 'cfd/model.cfd-fields.bp', name: 'D_eff', timestamp: 0, backend: 'adios2' }
        });
        expect(codes(backend)).toContain('materials.cfd-diffusivity-reference');
    });

    it('rejects an override whose material or species does not match', () => {
        const material = createCfdState();
        material.materials[0].diffusivity = createDiffusivityOverride({ materialId: 9 });
        expect(codes(material)).toContain('materials.cfd-diffusivity-reference');

        const species = createCfdState();
        species.materials[0].diffusivity = createDiffusivityOverride({ speciesId: 9 });
        expect(codes(species)).toContain('cfd.material-species');
    });

    it('rejects an override with multiple mobile species or a lost Arrhenius pair', () => {
        const multiple = createCfdState();
        multiple.species.push({ id: 2, name: 'D', mobile: true });
        multiple.materials[0].diffusivity = createDiffusivityOverride();
        expect(codes(multiple)).toContain('cfd.multiple-mobile-species');

        const lostArrhenius = createCfdState();
        delete lostArrhenius.materials[0].d0;
        delete lostArrhenius.materials[0].eD;
        lostArrhenius.materials[0].diffusivity = createDiffusivityOverride();
        expect(codes(lostArrhenius)).toContain('materials.cfd-diffusivity-reference');
    });

    it('does not require a CFD import for materials without an override', () => {
        const state = createCfdState();
        delete state.cfd;
        delete state.materials[0].diffusivity;
        expect(validateFestimState(state)).toMatchObject({ valid: true, issues: [] });
    });

    it('round-trips a CFD case through normalization without a migration', () => {
        const result = migrateProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state: createCfdState() });
        expect(result.migratedFrom).toBeUndefined();
        expect(result.project.state.cfd).toEqual([createCfdImport()]);
        expect(result.project.state.materials[0].diffusivity).toEqual(createDiffusivityOverride());

        const copied = JSON.parse(JSON.stringify(result.project.state)) as FestimState;
        expect(copied.cfd).toEqual([createCfdImport()]);
        expect(copied.materials[0].diffusivity).toEqual(createDiffusivityOverride());
    });

    it('round-trips an old project without cfd and keeps the section absent', () => {
        const legacy = createCfdState();
        delete legacy.cfd;
        delete legacy.materials[0].diffusivity;
        const normalized = normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state: legacy });
        expect(normalized.project.state.cfd).toBeUndefined();
        expect(normalized.project.state.materials[0].diffusivity).toBeUndefined();
        expect(validateFestimState(normalized.project.state)).toMatchObject({ valid: true, issues: [] });
    });

    it('shares one request contract between preview and apply', async () => {
        const requests: CfdHandoffRequest[] = [];
        const preview: FestimBackendService['previewCfdHandoff'] = async (request) => {
            requests.push(request);
            return { success: true, fields: [], patches: [], findings: [], changes: [] };
        };
        const apply: FestimBackendService['applyCfdHandoff'] = async (request) => {
            requests.push(request);
            return { success: true, fields: [], findings: [], changedPaths: ['cfd.0'] };
        };
        const request: CfdHandoffRequest = {
            state: createCfdState(),
            foamFile: 'cfd/model.foam',
            sourceTime: 10,
            fields: { velocity: 'U', temperature: 'T', turbulentViscosity: 'nut' },
            diffusivity: {
                materialId: 1,
                speciesId: 1,
                turbulentSchmidtNumber: 0.5,
                stabilizationDelta: 0.1,
                includeStabilization: true
            }
        };

        expect((await preview(request)).success).toBe(true);
        expect((await apply(request)).success).toBe(true);
        expect(requests).toEqual([request, request]);
    });
});
