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

import { describe, expect, it, vi } from 'vitest';

// Keep the suite in the Node environment: FileService pulls in browser DOM modules.
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));

import { URI } from '@theia/core/lib/common/uri';
import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityRegistry,
    NukeCapabilityResult
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { validateCapability } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import type { NukeUndoEntry, NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { FestimActiveCase, FestimCapabilities, festimValuesEqual, tailLogText, triageFestimLog } from './festim-capabilities';
import type { FestimAiChangeHistory } from './festim-ai-change-history';
import { FestimCfdExplainContextService } from './festim-cfd-explain-context';
import { FestimCadExplainContextService } from './festim-cad-explain-context';
import { buildCadExplainEvidence } from './festim-cad-explain-model';
import { buildFestimCadMeshProject } from '../../common/cad-mesh-import';
import { NUKE_MESH_HANDOFF_VERSION, type NukeCadMeshHandoff } from 'nuke-core/lib/common';
import { buildCfdExplainEvidence, createCfdHandoffForm } from '../widgets/festim-dashboard/tabs/cfd-handoff-model';
import type { CfdHandoffPreviewResult } from '../../common/festim-protocol';
import { FestimChangeProposalService } from './festim-change-proposal-service';
import { createDefaultFestimState, FestimState } from '../../common/festim-state-schema';
import type { FestimStateManager } from '../festim-state-manager';

class FakeRunFileService {
    constructor(private readonly files: Readonly<Record<string, string>>) {}

    async resolve(uri: URI): Promise<{ children: Array<{ resource: URI; size: number }> }> {
        const directory = uri.path.toString();
        const prefix = directory.endsWith('/') ? directory : `${directory}/`;
        const children = Object.keys(this.files)
            .filter((candidate) => candidate.startsWith(prefix) && !candidate.slice(prefix.length).includes('/'))
            .map((candidate) => ({
                resource: new URI(candidate),
                size: this.files[candidate].length
            }));
        return { children };
    }

    async readFile(uri: URI): Promise<{ value: { toString(): string } }> {
        const text = this.files[uri.path.toString()];
        if (text === undefined) {
            throw new Error('File not found');
        }
        return { value: { toString: () => text } };
    }
}

function runFiles(files: Readonly<Record<string, string>>): FileService {
    return new FakeRunFileService(files) as unknown as FileService;
}

function fakeStateManager(state: FestimState, projectPath?: string): FestimStateManager {
    let current = JSON.parse(JSON.stringify(state)) as FestimState;
    return {
        getState: () => JSON.parse(JSON.stringify(current)) as FestimState,
        setState: (next: FestimState) => {
            current = JSON.parse(JSON.stringify(next)) as FestimState;
        },
        hasProject: projectPath !== undefined,
        projectPath
    } as unknown as FestimStateManager;
}

class FakeUndoService implements NukeUndoService {
    private counter = 0;
    private readonly entries = new Map<string, NukeUndoEntry>();

    register(entry: NukeUndoEntry): string {
        this.counter += 1;
        const token = `undo-${this.counter}`;
        this.entries.set(token, entry);
        return token;
    }

    has(token: string): boolean {
        return this.entries.has(token);
    }

    async undo(token: string): Promise<NukeCapabilityResult> {
        const entry = this.entries.get(token);
        if (!entry) {
            return { ok: false, message: 'This change can no longer be undone.' };
        }
        const result = await entry.undo();
        if (result.ok) {
            this.entries.delete(token);
        }
        return result;
    }

    readonly onDidChange = (() => undefined as unknown) as unknown as NukeUndoService['onDidChange'];
}

function stateWiredCapabilities(
    state: FestimState,
    projectPath?: string,
    proposalService?: FestimChangeProposalService,
    undoService?: NukeUndoService,
    fileService?: FileService,
    changeHistory?: FestimAiChangeHistory,
    cfdExplainContext?: FestimCfdExplainContextService,
    cadExplainContext?: FestimCadExplainContextService
): FestimCapabilities {
    const activeCase = new FestimActiveCase();
    return new FestimCapabilities(
        activeCase,
        fakeStateManager(state, projectPath),
        fileService,
        proposalService ?? new FestimChangeProposalService(),
        undoService ?? new FakeUndoService(),
        changeHistory,
        cfdExplainContext,
        cadExplainContext
    );
}

function cfdPreviewFixture(): CfdHandoffPreviewResult {
    return {
        success: true,
        inspection: {
            success: true,
            times: [2.5],
            regions: ['default'],
            cellType: 'hexahedron',
            cellCount: 512,
            fields: ['U', 'T', 'nut'],
            patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
            warnings: []
        },
        fields: [
            { role: 'velocity', name: 'U', unit: 'm/s', min: 0, max: 1, mean: 0.5 },
            { role: 'diffusivity', name: 'D_eff', unit: 'm^2/s', min: 1e-7, max: 2e-7, mean: 1.5e-7 }
        ],
        patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
        findings: [{ severity: 'warning', category: 'materials', code: 'cfd.multi-species', message: 'Check the species.' }],
        changes: [{ path: 'mesh.0', description: 'Attach the CFD XDMF mesh' }]
    };
}

const context: NukeCapabilityContext = { workspaceRoots: ['/workspace'] };

function capabilitiesById(capabilities: FestimCapabilities): Map<string, NukeCapability> {
    const registered = new Map<string, NukeCapability>();
    capabilities.registerCapabilities({
        register: (capability: NukeCapability) => registered.set(capability.id, capability)
    } as unknown as NukeCapabilityRegistry);
    return registered;
}

function createCapabilities(activeCasePath?: string): FestimCapabilities {
    const activeCase = new FestimActiveCase();
    if (activeCasePath !== undefined) {
        activeCase.setActiveCasePath(activeCasePath);
    }
    return new FestimCapabilities(activeCase);
}

describe('festim capabilities', () => {
    it('registers contract-valid read and authoring capabilities', () => {
        const capabilities = capabilitiesById(createCapabilities());

        expect([...capabilities.keys()]).toEqual([
            'nuke.festim.summarizeCase',
            'nuke.festim.validateCase',
            'nuke.festim.getRunStatus',
            'nuke.festim.diagnoseRun',
            'nuke.festim.explainFinding',
            'nuke.festim.summarizeRun',
            'nuke.festim.compareRuns',
            'nuke.festim.explainCfdImport',
            'nuke.festim.explainCadImport',
            'nuke.festim.previewFestimChange',
            'nuke.festim.applyFestimChange',
            'nuke.festim.previewMaterialChange',
            'nuke.festim.applyMaterialChange',
            'nuke.festim.previewSpeciesChange',
            'nuke.festim.applySpeciesChange',
            'nuke.festim.previewBcChange',
            'nuke.festim.applyBcChange',
            'nuke.festim.previewSettingsChange',
            'nuke.festim.applySettingsChange',
            'nuke.festim.previewMeshChange',
            'nuke.festim.applyMeshChange',
            'nuke.festim.previewEnclosureChange',
            'nuke.festim.applyEnclosureChange',
            'nuke.festim.suggestFindingFix',
            'nuke.festim.applyFindingFix',
            'nuke.festim.previewScopedChange',
            'nuke.festim.applyScopedChange'
        ]);
        for (const capability of capabilities.values()) {
            expect(validateCapability(capability)).toEqual([]);
            if (capability.id.startsWith('nuke.festim.preview') || capability.id.startsWith('nuke.festim.apply')) {
                if (capability.id.includes('preview')) {
                    expect(capability.risk).toBe('read');
                } else {
                    expect(capability.risk).toBe('write');
                    expect(capability.requiresConfirmation).toBe(true);
                    expect(capability.undoable).toBe(true);
                }
            } else {
                expect(capability.risk).toBe('read');
                expect(capability.requiresConfirmation).toBeUndefined();
            }
        }
    });

    it('explainCfdImport returns structured failure without an active preview and bounded evidence with one', async () => {
        const state = createDefaultFestimState();
        state.materials.push({ id: 1, name: 'FLiBe', d0: 1e-7, eD: 0.2, solubilityLaw: 'sievert' });
        state.species.push({ id: 1, name: 'H', mobile: true });
        state.subdomains.push({ id: 1, kind: 'volume', materialId: 1 });
        const cfdExplainContext = new FestimCfdExplainContextService();
        const capabilities = capabilitiesById(
            stateWiredCapabilities(state, '/workspace/case.nuke-festim', undefined, undefined, undefined, undefined, cfdExplainContext)
        );

        const missing = await capabilities.get('nuke.festim.explainCfdImport')!.invoke({}, context);
        expect(missing.ok).toBe(false);
        expect(missing.message).toContain('No CFD handoff preview is active');
        expect(missing.data).toEqual({ previewActive: false });

        const withInput = await capabilities.get('nuke.festim.explainCfdImport')!.invoke({ preview: {} }, context);
        expect(withInput.ok).toBe(false);
        expect(withInput.message).toContain('takes no inputs');

        const form = createCfdHandoffForm(state);
        form.casePath = '/home/user/secret/channel.foam';
        form.sourceTime = '2.5';
        cfdExplainContext.setEvidence(buildCfdExplainEvidence(cfdPreviewFixture(), form, state));

        const explained = await capabilities.get('nuke.festim.explainCfdImport')!.invoke({}, context);
        expect(explained.ok).toBe(true);
        expect(explained.message).toContain('channel.foam');
        expect(explained.message).toContain('same-mesh verified');
        const data = explained.data as { previewActive: boolean; evidence: { caseFile: string; patches: unknown[] } };
        expect(data.previewActive).toBe(true);
        expect(data.evidence.caseFile).toBe('channel.foam');
        expect(JSON.stringify(data)).not.toContain('/home/user/secret');
        expect(data.evidence.patches).toHaveLength(1);

        cfdExplainContext.clear();
        const cleared = await capabilities.get('nuke.festim.explainCfdImport')!.invoke({}, context);
        expect(cleared.ok).toBe(false);
        expect(cleared.data).toEqual({ previewActive: false });
    });

    it('explainCadImport returns structured failure without a published import and bounded evidence with one', async () => {
        const handoff: NukeCadMeshHandoff = {
            version: NUKE_MESH_HANDOFF_VERSION,
            sourceDocument: '/home/user/secret/blanket.nuke-cad',
            volumeFile: '/home/user/secret/blanket.xdmf',
            facetFile: '/home/user/secret/blanket.facet.xdmf',
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid',
            volumeTags: { blanket: 1 },
            facetTags: { inlet: 1, outlet: 2 },
            regionMaterials: { blanket: 'EUROFER97' },
            surfaceRoles: { inlet: 'inlet', outlet: 'outlet' },
            quality: {
                elementCount: 9000,
                nodeCount: 2000,
                minDihedralDeg: 30,
                maxDihedralDeg: 150,
                minAspectRatio: 1,
                maxAspectRatio: 10,
                meanAspectRatio: 2
            },
            warnings: ['Declared surface back was not emitted.']
        };
        const scaffold = buildFestimCadMeshProject(handoff);
        const cadExplainContext = new FestimCadExplainContextService();
        const capabilities = capabilitiesById(
            stateWiredCapabilities(
                scaffold.state,
                '/workspace/case.nuke-festim',
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                cadExplainContext
            )
        );

        const missing = await capabilities.get('nuke.festim.explainCadImport')!.invoke({}, context);
        expect(missing.ok).toBe(false);
        expect(missing.message).toContain('No CAD mesh import is active');
        expect(missing.data).toEqual({ previewActive: false });

        const withInput = await capabilities.get('nuke.festim.explainCadImport')!.invoke({ handoff: {} }, context);
        expect(withInput.ok).toBe(false);
        expect(withInput.message).toContain('takes no inputs');

        cadExplainContext.setEvidence(buildCadExplainEvidence(handoff, scaffold));

        const explained = await capabilities.get('nuke.festim.explainCadImport')!.invoke({}, context);
        expect(explained.ok).toBe(true);
        expect(explained.message).toContain('blanket.nuke-cad');
        expect(explained.message).toContain('1 region(s)');
        const data = explained.data as {
            previewActive: boolean;
            evidence: { sourceDocument: string; regions: Array<{ tag: string; material?: string }>; warnings: unknown[] };
        };
        expect(data.previewActive).toBe(true);
        expect(data.evidence.sourceDocument).toBe('blanket.nuke-cad');
        expect(data.evidence.regions).toEqual([{ tag: 'blanket', id: 1, material: 'EUROFER97' }]);
        expect(JSON.stringify(data)).not.toContain('/home/user/secret');
        expect(data.evidence.warnings.map((warning) => (warning as { message: string }).message)).toContain(
            'Declared surface back was not emitted.'
        );

        cadExplainContext.clear();
        const cleared = await capabilities.get('nuke.festim.explainCadImport')!.invoke({}, context);
        expect(cleared.ok).toBe(false);
        expect(cleared.data).toEqual({ previewActive: false });
    });

    it('returns ok:false before a case is loaded', async () => {
        const capabilities = capabilitiesById(createCapabilities());
        for (const id of [
            'nuke.festim.summarizeCase',
            'nuke.festim.validateCase',
            'nuke.festim.getRunStatus',
            'nuke.festim.diagnoseRun',
            'nuke.festim.summarizeRun',
            'nuke.festim.compareRuns',
            'nuke.festim.explainCfdImport',
            'nuke.festim.explainCadImport'
        ]) {
            const result = await capabilities.get(id)!.invoke({}, context);
            expect(result).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        }
        const preview = await capabilities.get('nuke.festim.previewMaterialChange')!.invoke({ actions: [] }, context);
        const apply = await capabilities.get('nuke.festim.applyMaterialChange')!.invoke({ proposalId: 'missing' }, context);
        const meshPreview = await capabilities.get('nuke.festim.previewMeshChange')!.invoke({ actions: [] }, context);
        const enclosurePreview = await capabilities.get('nuke.festim.previewEnclosureChange')!.invoke({ actions: [] }, context);
        const meshApply = await capabilities.get('nuke.festim.applyMeshChange')!.invoke({ proposalId: 'missing' }, context);
        const enclosureApply = await capabilities.get('nuke.festim.applyEnclosureChange')!.invoke({ proposalId: 'missing' }, context);
        const findingExplain = await capabilities
            .get('nuke.festim.explainFinding')!
            .invoke({ finding: { category: 'materials', code: 'missing-diffusion' } }, context);
        const findingSuggest = await capabilities
            .get('nuke.festim.suggestFindingFix')!
            .invoke({ finding: { category: 'materials', code: 'missing-diffusion' }, actions: [] }, context);
        const findingApply = await capabilities.get('nuke.festim.applyFindingFix')!.invoke({ proposalId: 'missing' }, context);
        expect(preview).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(apply).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(meshPreview).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(enclosurePreview).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(meshApply).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(enclosureApply).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(findingExplain).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(findingSuggest).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(findingApply).toEqual({ ok: false, message: 'No FESTIM case loaded' });
    });

    it('resolves the loaded case but stays stubbed until the state manager is wired', async () => {
        const capabilities = capabilitiesById(createCapabilities('/workspace/case.nuke-festim'));

        const result = await capabilities.get('nuke.festim.summarizeCase')!.invoke({}, context);

        expect(result).toEqual({ ok: false, message: 'No FESTIM case loaded' });
    });

    it('rejects relative and outside-workspace case paths', async () => {
        const capabilities = capabilitiesById(createCapabilities());
        const summarize = capabilities.get('nuke.festim.summarizeCase')!;

        const relative = await summarize.invoke({ casePath: 'cases/case.nuke-festim' }, context);
        const outside = await summarize.invoke({ casePath: '/elsewhere/case.nuke-festim' }, context);

        expect(relative).toEqual({ ok: false, message: 'casePath must be absolute.' });
        expect(outside).toEqual({ ok: false, message: 'casePath must be inside the workspace.' });
    });

    it('rejects relative and outside-workspace run directories', async () => {
        const capabilities = capabilitiesById(createCapabilities());
        const getRunStatus = capabilities.get('nuke.festim.getRunStatus')!;

        const relative = await getRunStatus.invoke({ workingDirectory: 'runs/out' }, context);
        const outside = await getRunStatus.invoke({ workingDirectory: '/elsewhere/runs/out' }, context);

        expect(relative).toEqual({ ok: false, message: 'workingDirectory must be absolute.' });
        expect(outside).toEqual({ ok: false, message: 'workingDirectory must be inside the workspace.' });
    });

    it('gates on the workspace being present', () => {
        const capabilities = capabilitiesById(createCapabilities());
        const empty: NukeCapabilityContext = { workspaceRoots: [] };

        for (const capability of capabilities.values()) {
            expect(capability.when!(context)).toBe(true);
            expect(capability.when!(empty)).toBe(false);
        }
    });

    it('summarizes the loaded 1D permeation state', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', coordinateSystem: 'cartesian', vertices: [0, 0.0005, 0.001] }];
        state.materials = [{ id: 1, name: 'Tungsten', d0: 1e-7, eD: 0.5, kS0: 1e24, eKS: 0.25, solubilityLaw: 'sievert' }];
        state.species = [{ id: 1, name: 'H', mobile: true }];
        state.boundaryConditions = [
            { id: 1, kind: 'fixed-concentration' },
            { id: 2, kind: 'sievert' }
        ];
        state.exports = [{ id: 1, kind: 'TotalVolume', filename: 'total_volume.csv' }];
        const capabilities = capabilitiesById(stateWiredCapabilities(state, '/workspace/case.nuke-festim'));

        const result = await capabilities.get('nuke.festim.summarizeCase')!.invoke({}, context);

        expect(result.ok).toBe(true);
        const data = result.data as {
            mesh: { coordinateSystem: string; vertexCount: number; cellCount: number };
            counts: Record<string, number>;
            boundaryConditions: Record<string, number>;
            settings: { stepsizeInitialValue: number };
        };
        expect(data.mesh.coordinateSystem).toBe('cartesian');
        expect(data.mesh.vertexCount).toBe(3);
        expect(data.mesh.cellCount).toBe(2);
        expect(data.counts.materials).toBe(1);
        expect((result.data as { materials: Array<{ id: number }> }).materials[0]?.id).toBe(1);
        expect((result.data as { species: Array<{ id: number }> }).species[0]?.id).toBe(1);
        expect(data.boundaryConditions['fixed-concentration']).toBe(1);
        expect(data.boundaryConditions.sievert).toBe(1);
        expect(data.settings.stepsizeInitialValue).toBe(1);
    });

    it('summarizes enclosure/interface/manifold presence', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', coordinateSystem: 'cartesian', vertices: [0, 0.001] }];
        (state as unknown as Record<string, unknown>).enclosures = [
            {
                id: 1,
                name: 'Chamber-H2',
                volume: 1e-3,
                species: [{ name: 'H2', initialPressure: 0 }],
                openings: [{ kind: 'pump' }]
            }
        ];
        (state as unknown as Record<string, unknown>).interfaces = [
            { id: 1, name: 'Stack', subdomains: [1, 2], method: 'penalty', penaltyTerm: 10, mode: 'lte' }
        ];
        state.subdomains = [
            { id: 9, kind: 'volume', dim: 1 },
            { id: 10, kind: 'surface', dim: 0 }
        ];
        const capabilities = capabilitiesById(stateWiredCapabilities(state, '/workspace/case.nuke-festim'));

        const result = await capabilities.get('nuke.festim.summarizeCase')!.invoke({}, context);

        expect(result.ok).toBe(true);
        const data = result.data as {
            counts: Record<string, number>;
            enclosures: Array<{ name?: string; gasSpecies: Array<string | undefined> }>;
            interfaces: Array<{ name?: string; mode?: string }>;
            manifolds: Array<{ id: number; kind: string; dim?: number }>;
        };
        expect(data.counts.enclosures).toBe(1);
        expect(data.counts.interfaces).toBe(1);
        expect(data.counts.manifolds).toBe(2);
        expect(data.enclosures[0].name).toBe('Chamber-H2');
        expect(data.enclosures[0].gasSpecies).toEqual(['H2']);
        expect(data.interfaces[0].mode).toBe('lte');
        expect(data.manifolds.map((entry) => entry.id)).toEqual([9, 10]);
    });

    it('summarizeCase carries id-bearing inventories for the added authoring scopes', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', coordinateSystem: 'cartesian', vertices: [0, 0.001] }];
        state.sources = [{ id: 7, kind: 'particle', name: 'implant', volumeId: 1, speciesId: 1, value: 1e20 }];
        state.initialConditions = [{ id: 8, kind: 'concentration', volumeId: 1, speciesId: 1, value: 0 }];
        state.driftTerms = [{ id: 9, kind: 'soret', name: 'Soret', speciesId: 1, subdomainId: 1, qStar: 0.1 }];
        state.heatProblem = [{ id: 10, name: 'Heat', transient: false }];
        state.coupledProblem = [{ id: 11, name: 'Coupled', nonMatchingMeshes: false }];
        state.boundaryConditions = [{ id: 12, kind: 'sievert', subdomainId: 3, speciesId: 1 }];
        state.exports = [{ id: 13, kind: 'TotalVolume', filename: 'total.csv' }];
        (state as unknown as Record<string, unknown>).enclosures = [
            { id: 14, name: 'Chamber-H2', volume: 1e-3, species: [{ name: 'H2' }] }
        ];
        (state as unknown as Record<string, unknown>).interfaces = [
            { id: 15, name: 'Stack', subdomains: [1, 2], method: 'penalty', penaltyTerm: 10, mode: 'lte' }
        ];
        const capabilities = capabilitiesById(stateWiredCapabilities(state, '/workspace/case.nuke-festim'));

        const result = await capabilities.get('nuke.festim.summarizeCase')!.invoke({}, context);

        expect(result.ok).toBe(true);
        const data = result.data as {
            counts: Record<string, number>;
            sourceEntries: Array<{ id: number; kind: string; name?: string }>;
            initialConditionEntries: Array<{ id: number; kind: string }>;
            driftTerms: Array<{ id: number; kind: string; speciesId?: number }>;
            heatProblems: Array<{ id: number; name?: string }>;
            coupledProblems: Array<{ id: number; name?: string }>;
            boundaryConditionEntries: Array<{ id: number; kind: string; subdomainId?: number }>;
            exports: Array<{ id: number; kind: string }>;
            enclosures: Array<{ id?: number; name?: string }>;
            interfaces: Array<{ id?: number; name?: string }>;
        };
        expect(data.counts.driftTerms).toBe(1);
        expect(data.counts.heatProblems).toBe(1);
        expect(data.counts.coupledProblems).toBe(1);
        expect(data.sourceEntries).toEqual([{ id: 7, kind: 'particle', name: 'implant', volumeId: 1, speciesId: 1 }]);
        expect(data.initialConditionEntries).toEqual([{ id: 8, kind: 'concentration', volumeId: 1, speciesId: 1 }]);
        expect(data.driftTerms).toEqual([{ id: 9, kind: 'soret', name: 'Soret', speciesId: 1, subdomainId: 1 }]);
        expect(data.heatProblems).toEqual([{ id: 10, name: 'Heat', transient: false }]);
        expect(data.coupledProblems).toEqual([{ id: 11, name: 'Coupled', nonMatchingMeshes: false }]);
        expect(data.boundaryConditionEntries).toEqual([{ id: 12, kind: 'sievert', subdomainId: 3, speciesId: 1 }]);
        expect(data.exports).toEqual([{ id: 13, kind: 'TotalVolume', filename: 'total.csv' }]);
        expect(data.enclosures[0].id).toBe(14);
        expect(data.interfaces[0].id).toBe(15);
    });

    it('validates the loaded state with severity-coded findings', async () => {
        const state = createDefaultFestimState();
        const capabilities = capabilitiesById(stateWiredCapabilities(state, '/workspace/case.nuke-festim'));

        const result = await capabilities.get('nuke.festim.validateCase')!.invoke({}, context);

        expect(result.ok).toBe(true);
        const data = result.data as { valid: boolean; summary: { errors: number } };
        expect(data.valid).toBe(true);
        expect(data.summary.errors).toBe(0);
    });

    it('triage: SNES divergence suggests dt/mesh guidance', () => {
        const state = createDefaultFestimState();
        const log = 'SNES: nonlinear solver diverged at step 3\nresidual 1e12';
        const findings = triageFestimLog(log, state);
        const diverge = findings.find((finding) => finding.code === 'snes-diverge');
        expect(diverge?.severity).toBe('error');
        expect(diverge?.suggestion).toContain('stepsize');
        expect(diverge?.suggestion).toContain('mesh');
    });

    it('triage: zero solution suggests atol starting point', () => {
        const state = createDefaultFestimState();
        const findings = triageFestimLog('solution is zero everywhere', state);
        const zero = findings.find((finding) => finding.code === 'zero-solution');
        expect(zero?.severity).toBe('warning');
        expect(zero?.suggestion).toContain('1e10');
        expect(zero?.suggestion).toContain('1e-10');
    });

    it('tailLogText keeps the last lines bounded', () => {
        const text = Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n');
        expect(tailLogText(text, 3)).toBe('line 17\nline 18\nline 19');
        expect(tailLogText('', 5)).toBe('');
    });

    it('getRunStatus reports no log without a file service', async () => {
        const state = createDefaultFestimState();
        const capabilities = capabilitiesById(stateWiredCapabilities(state, '/workspace/case.nuke-festim'));
        const spy = vi.fn();

        const result = await capabilities.get('nuke.festim.getRunStatus')!.invoke({}, context);

        expect(result.ok).toBe(true);
        expect(spy).not.toHaveBeenCalled();
        const data = result.data as { workingDirectory: string; logTail: string };
        expect(data.workingDirectory).toBe('/workspace');
        expect(data.logTail).toBe('');
    });

    it('diagnoseRun reports no findings without a log', async () => {
        const state = createDefaultFestimState();
        const capabilities = capabilitiesById(stateWiredCapabilities(state, '/workspace/case.nuke-festim'));

        const result = await capabilities.get('nuke.festim.diagnoseRun')!.invoke({}, context);

        expect(result.ok).toBe(true);
        const data = result.data as { errorCount: number; findings: unknown[] };
        expect(data.errorCount).toBe(0);
        expect(data.findings).toEqual([]);
    });

    it('festimValuesEqual treats missing keys as unset', () => {
        expect(festimValuesEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
        expect(festimValuesEqual({ a: 1 }, { a: 2 })).toBe(false);
        expect(festimValuesEqual([1, 2], [1, 2])).toBe(true);
    });

    it('previews a material update with a changeSet and applies it with undo', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        state.materials = [{ id: 1, name: 'Tungsten', d0: 1e-7, eD: 0.5, solubilityLaw: 'none' }];
        const proposalService = new FestimChangeProposalService();
        const undoService = new FakeUndoService();
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const activeCase = new FestimActiveCase();
        const capabilities = new FestimCapabilities(activeCase, manager, undefined, proposalService, undoService);
        const byId = capabilitiesById(capabilities);

        const preview = await byId
            .get('nuke.festim.previewMaterialChange')!
            .invoke({ actions: [{ action: 'update', materialId: 1, updates: { d0: 2e-7 } }] }, context);
        expect(preview.ok).toBe(true);
        expect(preview.changeSet).toMatchObject({
            title: 'FESTIM material change',
            applyCapability: 'nuke.festim.applyMaterialChange'
        });
        expect(preview.changeSet?.changes).toHaveLength(1);
        expect(preview.changeSet?.changes[0]).toMatchObject({ path: 'materials.1', kind: 'update' });
        expect((preview.data as { proposalId: string }).proposalId).toBe(preview.changeSet?.id);
        expect(manager.getState().materials[0].d0).toBe(1e-7);

        const proposalId = (preview.data as { proposalId: string }).proposalId;
        const applied = await byId.get('nuke.festim.applyMaterialChange')!.invoke({ proposalId }, context);
        expect(applied.ok).toBe(true);
        expect(applied.undoToken).toBeDefined();
        expect(manager.getState().materials[0].d0).toBe(2e-7);

        const undone = await undoService.undo(applied.undoToken!);
        expect(undone.ok).toBe(true);
        expect(manager.getState().materials[0].d0).toBe(1e-7);
    });

    it('adds a species and a boundary condition through preview/apply', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        state.materials = [{ id: 1, name: 'Tungsten', d0: 1e-7, eD: 0.5, solubilityLaw: 'none' }];
        state.subdomains = [
            { id: 1, kind: 'volume', borders: [0, 0.001], materialId: 1 },
            { id: 1, kind: 'surface', x: 0 }
        ];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const speciesPreview = await byId
            .get('nuke.festim.previewSpeciesChange')!
            .invoke({ actions: [{ action: 'add', species: { name: 'D', mobile: true } }] }, context);
        expect(speciesPreview.ok).toBe(true);
        const speciesApply = await byId
            .get('nuke.festim.applySpeciesChange')!
            .invoke({ proposalId: (speciesPreview.data as { proposalId: string }).proposalId }, context);
        expect(speciesApply.ok).toBe(true);
        expect(manager.getState().species.map((entry) => entry.name)).toEqual(['D']);

        const bcPreview = await byId.get('nuke.festim.previewBcChange')!.invoke(
            {
                actions: [{ action: 'add', boundaryCondition: { kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 1e20 } }]
            },
            context
        );
        expect(bcPreview.ok).toBe(true);
        const bcApply = await byId
            .get('nuke.festim.applyBcChange')!
            .invoke({ proposalId: (bcPreview.data as { proposalId: string }).proposalId }, context);
        expect(bcApply.ok).toBe(true);
        expect(manager.getState().boundaryConditions[0]).toMatchObject({ kind: 'fixed-concentration' });
    });

    it('defaults discontinuous species subdomains and validates the family', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.5, 1], coordinateSystem: 'cartesian' }];
        state.subdomains = [
            { id: 1, kind: 'volume', borders: [0, 0.5] },
            { id: 2, kind: 'volume', borders: [0.5, 1] },
            { id: 1, kind: 'surface', x: 0 }
        ];
        state.species = [{ id: 1, name: 'H', mobile: true, subdomains: [1, 2] }];
        state.problemKind = 'discontinuous';
        state.settings.transient = true;
        state.settings.finalTime = 10;
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const settingsPreview = await byId
            .get('nuke.festim.previewSettingsChange')!
            .invoke({ changes: [{ path: 'rtol', value: 1e-9 }] }, context);
        expect(settingsPreview.ok).toBe(true);

        const speciesPreview = await byId
            .get('nuke.festim.previewSpeciesChange')!
            .invoke({ actions: [{ action: 'add', species: { name: 'D', mobile: true } }] }, context);
        expect(speciesPreview.ok).toBe(true);
        const applied = await byId
            .get('nuke.festim.applySpeciesChange')!
            .invoke({ proposalId: (speciesPreview.data as { proposalId: string }).proposalId }, context);
        expect(applied.ok).toBe(true);
        expect(manager.getState().species.find((entry) => entry.name === 'D')?.subdomains).toEqual([1, 2]);

        const unknown = await byId
            .get('nuke.festim.previewSpeciesChange')!
            .invoke({ actions: [{ action: 'update', speciesId: 1, updates: { subdomains: [99] } }] }, context);
        expect(unknown.ok).toBe(false);
        expect(unknown.message).toContain('Validation failed');
    });

    it('previews settings and rejects stale snapshots', async () => {
        const state = createDefaultFestimState();
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const preview = await byId.get('nuke.festim.previewSettingsChange')!.invoke({ changes: [{ path: 'atol', value: 1e9 }] }, context);
        expect(preview.ok).toBe(true);
        expect(preview.changeSet?.changes[0]).toMatchObject({ path: 'settings.atol', kind: 'update' });
        const proposalId = (preview.data as { proposalId: string }).proposalId;

        const mutated = manager.getState();
        mutated.settings.atol = 5e9;
        manager.setState(mutated);
        const stale = await byId.get('nuke.festim.applySettingsChange')!.invoke({ proposalId }, context);
        expect(stale.ok).toBe(false);
        expect(stale.message).toContain('Settings changed since the preview');
    });

    it('authors adaptive stepsize and callable tolerances in the settings scope', async () => {
        const state = createDefaultFestimState();
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const preview = await byId.get('nuke.festim.previewSettingsChange')!.invoke(
            {
                changes: [
                    { path: 'stepsize.growthFactor', value: 1.2 },
                    { path: 'stepsize.cutbackFactor', value: 0.5 },
                    { path: 'stepsize.targetNbIterations', value: 4 },
                    { path: 'stepsize.maxStepsize', value: { kind: 'tCallable', expr: '10 if t > 1 else 1' } },
                    { path: 'stepsize.milestones', value: [10, 100] },
                    { path: 'stepsize.milestoneTolerance', value: 1e-6 },
                    { path: 'atol', value: { kind: 'tCallable', expr: '1e10 if t < 100 else 1e8' } }
                ]
            },
            context
        );
        expect(preview.ok).toBe(true);
        const applied = await byId
            .get('nuke.festim.applySettingsChange')!
            .invoke({ proposalId: (preview.data as { proposalId: string }).proposalId }, context);
        expect(applied.ok).toBe(true);
        const settings = manager.getState().settings;
        expect(settings.stepsize.growthFactor).toBe(1.2);
        expect(settings.stepsize.cutbackFactor).toBe(0.5);
        expect(settings.stepsize.targetNbIterations).toBe(4);
        expect(settings.stepsize.maxStepsize).toEqual({ kind: 'tCallable', expr: '10 if t > 1 else 1' });
        expect(settings.stepsize.milestones).toEqual([10, 100]);
        expect(settings.stepsize.milestoneTolerance).toBe(1e-6);
        expect(settings.atol).toEqual({ kind: 'tCallable', expr: '1e10 if t < 100 else 1e8' });

        const spatial = await byId
            .get('nuke.festim.previewSettingsChange')!
            .invoke({ changes: [{ path: 'atol', value: { kind: 'tCallable', expr: '1e10 * x[0]' } }] }, context);
        expect(spatial.ok).toBe(false);
        expect(spatial.message).toContain('t-only');

        const badGrowth = await byId
            .get('nuke.festim.previewSettingsChange')!
            .invoke({ changes: [{ path: 'stepsize.growthFactor', value: 1 }] }, context);
        expect(badGrowth.ok).toBe(false);
        expect(badGrowth.message).toContain('greater than 1');
    });

    it('rejects cross-domain proposals and missing proposals', async () => {
        const state = createDefaultFestimState();
        state.materials = [{ id: 1, name: 'Tungsten', d0: 1e-7, eD: 0.5, solubilityLaw: 'none' }];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const preview = await byId
            .get('nuke.festim.previewMaterialChange')!
            .invoke({ actions: [{ action: 'update', materialId: 1, updates: { d0: 2e-7 } }] }, context);
        expect(preview.ok).toBe(true);
        const proposalId = (preview.data as { proposalId: string }).proposalId;

        const crossDomain = await byId.get('nuke.festim.applySettingsChange')!.invoke({ proposalId }, context);
        expect(crossDomain.ok).toBe(false);
        expect(crossDomain.message).toContain('materials');

        const missing = await byId.get('nuke.festim.applyMaterialChange')!.invoke({ proposalId: 'missing-id' }, context);
        expect(missing).toEqual({ ok: false, message: 'This materials preview is missing or has expired. Preview again.' });
    });

    it('generic preview/apply route by scope', async () => {
        const state = createDefaultFestimState();
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const preview = await byId
            .get('nuke.festim.previewFestimChange')!
            .invoke({ scope: 'settings', changes: [{ path: 'rtol', value: 1e-9 }] }, context);
        expect(preview.ok).toBe(true);
        expect(preview.changeSet?.applyCapability).toBe('nuke.festim.applyFestimChange');
        const applied = await byId
            .get('nuke.festim.applyFestimChange')!
            .invoke({ proposalId: (preview.data as { proposalId: string }).proposalId }, context);
        expect(applied.ok).toBe(true);
        expect(manager.getState().settings.rtol).toBe(1e-9);
    });

    it('rejects raw model.py inputs and unsupported settings paths', async () => {
        const state = createDefaultFestimState();
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const raw = await byId.get('nuke.festim.previewMaterialChange')!.invoke({ modelPy: 'import festim' }, context);
        expect(raw.ok).toBe(false);
        expect(raw.message).toContain('model.py');

        const petsc = await byId
            .get('nuke.festim.previewSettingsChange')!
            .invoke({ changes: [{ path: 'petscOptions', value: {} }] }, context);
        expect(petsc.ok).toBe(false);
        expect(petsc.message).toContain('petscOptions');
    });

    it('routes mesh and enclosure scopes through the generic pair', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        state.problemKind = 'discontinuous';
        state.settings.transient = true;
        state.settings.finalTime = 3600;
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const meshPreview = await byId
            .get('nuke.festim.previewFestimChange')!
            .invoke({ scope: 'mesh', actions: [{ action: 'update', meshId: 1, updates: { coordinateSystem: 'spherical' } }] }, context);
        expect(meshPreview.ok).toBe(true);
        expect(meshPreview.changeSet?.applyCapability).toBe('nuke.festim.applyFestimChange');
        const meshApplied = await byId
            .get('nuke.festim.applyFestimChange')!
            .invoke({ proposalId: (meshPreview.data as { proposalId: string }).proposalId }, context);
        expect(meshApplied.ok).toBe(true);
        expect(manager.getState().mesh[0].coordinateSystem).toBe('spherical');

        const enclosurePreview = await byId.get('nuke.festim.previewFestimChange')!.invoke(
            {
                scope: 'enclosures',
                actions: [
                    {
                        action: 'add',
                        enclosure: { volume: 1e-3, species: [{ id: 1, name: 'H2', initialPressure: 0 }], openings: [{ kind: 'pump' }] }
                    }
                ]
            },
            context
        );
        expect(enclosurePreview.ok).toBe(true);
        const enclosureApplied = await byId
            .get('nuke.festim.applyFestimChange')!
            .invoke({ proposalId: (enclosurePreview.data as { proposalId: string }).proposalId }, context);
        expect(enclosureApplied.ok).toBe(true);
        expect(manager.getState().enclosures).toHaveLength(1);
    });

    it('previews and applies a mesh update with undo', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const undoService = new FakeUndoService();
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            undoService
        );
        const byId = capabilitiesById(capabilities);

        const preview = await byId
            .get('nuke.festim.previewMeshChange')!
            .invoke(
                { actions: [{ action: 'update', meshId: 1, updates: { vertices: [0, 0.0005, 0.001], coordinateSystem: 'cylindrical' } }] },
                context
            );
        expect(preview.ok).toBe(true);
        expect(preview.changeSet).toMatchObject({
            title: 'FESTIM mesh change',
            applyCapability: 'nuke.festim.applyMeshChange'
        });
        expect(preview.changeSet?.changes).toHaveLength(1);
        expect(preview.changeSet?.changes[0]).toMatchObject({ path: 'mesh.1', kind: 'update' });
        expect(manager.getState().mesh[0].vertices).toEqual([0, 0.001]);

        const applied = await byId
            .get('nuke.festim.applyMeshChange')!
            .invoke({ proposalId: (preview.data as { proposalId: string }).proposalId }, context);
        expect(applied.ok).toBe(true);
        expect(applied.undoToken).toBeDefined();
        expect(manager.getState().mesh[0].vertices).toEqual([0, 0.0005, 0.001]);
        expect(manager.getState().mesh[0].coordinateSystem).toBe('cylindrical');

        const undone = await undoService.undo(applied.undoToken!);
        expect(undone.ok).toBe(true);
        expect(manager.getState().mesh[0].vertices).toEqual([0, 0.001]);
        expect(manager.getState().mesh[0].coordinateSystem).toBe('cartesian');
    });

    it('adds an XDMF mesh and a mesh1d mesh through preview/apply', async () => {
        const state = createDefaultFestimState();
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const xdmfPreview = await byId
            .get('nuke.festim.previewMeshChange')!
            .invoke(
                { actions: [{ action: 'add', mesh: { kind: 'xdmf', volumeFile: 'mesh.xdmf', facetFile: 'mesh-facet.xdmf' } }] },
                context
            );
        expect(xdmfPreview.ok).toBe(true);
        const xdmfApplied = await byId
            .get('nuke.festim.applyMeshChange')!
            .invoke({ proposalId: (xdmfPreview.data as { proposalId: string }).proposalId }, context);
        expect(xdmfApplied.ok).toBe(true);
        expect(manager.getState().mesh[0]).toMatchObject({ kind: 'xdmf' });

        const badVertices = await byId
            .get('nuke.festim.previewMeshChange')!
            .invoke({ actions: [{ action: 'add', mesh: { kind: 'mesh1d', vertices: [0, 0.001, 0.0005] } }] }, context);
        expect(badVertices.ok).toBe(false);
        expect(badVertices.message).toContain('strictly increasing');

        const badXdmf = await byId
            .get('nuke.festim.previewMeshChange')!
            .invoke({ actions: [{ action: 'add', mesh: { kind: 'xdmf', volumeFile: 'mesh.xdmf' } }] }, context);
        expect(badXdmf.ok).toBe(false);
        expect(badXdmf.message).toContain('facetFile');
    });

    it('previews and applies an enclosure change with undo', async () => {
        const state = createDefaultFestimState();
        state.problemKind = 'discontinuous';
        state.settings.transient = true;
        state.settings.finalTime = 3600;
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const undoService = new FakeUndoService();
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            undoService
        );
        const byId = capabilitiesById(capabilities);

        const preview = await byId.get('nuke.festim.previewEnclosureChange')!.invoke(
            {
                actions: [
                    {
                        action: 'add',
                        enclosure: {
                            name: 'Chamber-H2',
                            volume: 1e-3,
                            gasConstant: 'k_B_SI',
                            temperature: 573,
                            species: [{ id: 1, name: 'H2', initialPressure: 0 }],
                            openings: [{ kind: 'pump', pumpingSpeed: 1e-3 }]
                        }
                    }
                ]
            },
            context
        );
        expect(preview.ok).toBe(true);
        expect(preview.changeSet).toMatchObject({
            title: 'FESTIM enclosure change',
            applyCapability: 'nuke.festim.applyEnclosureChange'
        });
        expect(preview.changeSet?.changes).toHaveLength(1);
        expect(manager.getState().enclosures).toHaveLength(0);

        const applied = await byId
            .get('nuke.festim.applyEnclosureChange')!
            .invoke({ proposalId: (preview.data as { proposalId: string }).proposalId }, context);
        expect(applied.ok).toBe(true);
        expect(applied.undoToken).toBeDefined();
        expect(manager.getState().enclosures).toHaveLength(1);
        expect(manager.getState().enclosures[0]).toMatchObject({ name: 'Chamber-H2', volume: 1e-3, gasConstant: 'k_B_SI' });

        const undone = await undoService.undo(applied.undoToken!);
        expect(undone.ok).toBe(true);
        expect(manager.getState().enclosures).toHaveLength(0);
    });

    it('rejects invalid enclosure candidates with the first validation error', async () => {
        const state = createDefaultFestimState();
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const noSpecies = await byId
            .get('nuke.festim.previewEnclosureChange')!
            .invoke({ actions: [{ action: 'add', enclosure: { volume: 1e-3 } }] }, context);
        expect(noSpecies.ok).toBe(false);
        expect(noSpecies.message).toContain('gas species');

        const continuous = await byId
            .get('nuke.festim.previewEnclosureChange')!
            .invoke(
                { actions: [{ action: 'add', enclosure: { volume: 1e-3, species: [{ id: 1, name: 'H2', initialPressure: 0 }] } }] },
                context
            );
        expect(continuous.ok).toBe(false);
        expect(continuous.message).toContain('HydrogenTransportProblemDiscontinuous');

        const staleState = createDefaultFestimState();
        staleState.problemKind = 'discontinuous';
        staleState.settings.transient = true;
        staleState.settings.finalTime = 3600;
        staleState.enclosures = [
            { id: 1, volume: 1e-3, species: [{ id: 1, name: 'H2', initialPressure: 0 }], openings: [{ kind: 'pump' }] }
        ];
        const staleManager = fakeStateManager(staleState, '/workspace/case.nuke-festim');
        const staleCapabilities = new FestimCapabilities(
            new FestimActiveCase(),
            staleManager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const staleById = capabilitiesById(staleCapabilities);
        const volumePreview = await staleById
            .get('nuke.festim.previewEnclosureChange')!
            .invoke({ actions: [{ action: 'update', enclosureId: 1, updates: { volume: 2e-3 } }] }, context);
        expect(volumePreview.ok).toBe(true);
        const mutated = staleManager.getState();
        (mutated.enclosures[0] as { volume: number }).volume = 5e-3;
        staleManager.setState(mutated);
        const stale = await staleById
            .get('nuke.festim.applyEnclosureChange')!
            .invoke({ proposalId: (volumePreview.data as { proposalId: string }).proposalId }, context);
        expect(stale.ok).toBe(false);
        expect(stale.message).toContain('Enclosures changed since the preview');
    });

    it('explains a validation finding with its state slice and no mutation', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        state.materials = [{ id: 1, name: 'Tungsten', solubilityLaw: 'none' }];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);
        const before = manager.getState();

        const result = await byId.get('nuke.festim.explainFinding')!.invoke(
            {
                finding: {
                    category: 'materials',
                    code: 'missing-diffusion',
                    path: 'materials.1',
                    message: 'Material materials.1 is missing diffusion values D_0 / E_D.'
                }
            },
            context
        );

        expect(result.ok).toBe(true);
        const data = result.data as {
            source: string;
            finding: { code?: string; category: string };
            cause: string;
            stateSlice: { path: string; value: { name?: string } };
            validation: { errors: number };
        };
        expect(data.source).toBe('validation');
        expect(data.finding.code).toBe('missing-diffusion');
        expect(data.stateSlice.path).toBe('materials.1');
        expect(data.stateSlice.value.name).toBe('Tungsten');
        expect(data.validation.errors).toBeGreaterThan(0);
        expect(manager.getState()).toEqual(before);
    });

    it('explains a run-log finding with settings context and no mutation', async () => {
        const state = createDefaultFestimState();
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const fileService = runFiles({ '/workspace/log.txt': 'SNES: nonlinear solver diverged at step 3' });
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            fileService,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);
        const before = manager.getState();

        const result = await byId.get('nuke.festim.explainFinding')!.invoke(
            {
                finding: {
                    category: 'settings',
                    code: 'snes-diverge',
                    message: 'The nonlinear solver diverged or failed to converge.'
                }
            },
            context
        );

        expect(result.ok).toBe(true);
        const data = result.data as {
            source: string;
            cause: string;
            suggestion: string;
            stateSlice: { path: string; value: { stepsize?: unknown } };
            logTail: string;
        };
        expect(data.source).toBe('run');
        expect(data.cause).toContain('nonlinear solver');
        expect(data.suggestion).toContain('stepsize');
        expect(data.stateSlice.path).toBe('settings');
        expect(data.stateSlice.value.stepsize).toBeDefined();
        expect(data.logTail).toContain('SNES');
        expect(manager.getState()).toEqual(before);
    });

    it('previews, applies, and undoes a scoped finding fix', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        state.materials = [{ id: 1, name: 'Tungsten', solubilityLaw: 'none' }];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const undoService = new FakeUndoService();
        const changeHistory = { record: vi.fn() };
        const proposals = new FestimChangeProposalService();
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            proposals,
            undoService,
            changeHistory as unknown as FestimAiChangeHistory
        );
        const byId = capabilitiesById(capabilities);
        const finding = {
            category: 'materials',
            code: 'missing-diffusion',
            path: 'materials.1',
            message: 'Material materials.1 is missing diffusion values D_0 / E_D.'
        };

        const preview = await byId.get('nuke.festim.suggestFindingFix')!.invoke(
            {
                finding,
                actions: [{ action: 'update', materialId: 1, updates: { d0: 1e-7, eD: 0.5 } }]
            },
            context
        );

        expect(preview.ok).toBe(true);
        expect(preview.changeSet).toMatchObject({
            title: 'FESTIM finding fix',
            applyCapability: 'nuke.festim.applyFindingFix'
        });
        expect(preview.changeSet?.changes[0]).toMatchObject({
            path: 'materials.1',
            kind: 'update',
            before: { id: 1, name: 'Tungsten', solubilityLaw: 'none' },
            after: { d0: 1e-7, eD: 0.5 }
        });
        const data = preview.data as {
            proposalId: string;
            scope: string;
            provenance: {
                scope: string;
                candidate: string;
                matchedValidationIssue: boolean;
                validationBefore: { errors: number };
                validationAfter: { valid: boolean };
            };
        };
        expect(data.scope).toBe('materials');
        expect(proposals.get(data.proposalId)).toMatchObject({
            kind: 'finding-fix',
            scope: 'materials',
            finding: { code: 'missing-diffusion', category: 'materials' },
            provenance: {
                candidate: 'model-edits',
                matchedValidationIssue: true,
                validationBefore: { errors: 1 },
                validationAfter: { valid: true }
            }
        });
        expect(data.provenance).toMatchObject({
            scope: 'materials',
            candidate: 'model-edits',
            matchedValidationIssue: true,
            validationAfter: { valid: true }
        });
        expect(data.provenance.validationBefore.errors).toBeGreaterThan(0);
        expect(manager.getState().materials[0].d0).toBeUndefined();

        const applied = await byId.get('nuke.festim.applyFindingFix')!.invoke({ proposalId: data.proposalId }, context);
        expect(applied.ok).toBe(true);
        expect(applied.undoToken).toBeDefined();
        expect(applied.changeSet).toMatchObject({ title: 'FESTIM finding fix' });
        expect(changeHistory.record).toHaveBeenCalledWith(
            expect.objectContaining({
                token: applied.undoToken,
                proposalId: data.proposalId,
                title: 'Fix missing-diffusion: one scoped change.'
            })
        );
        expect(manager.getState().materials[0]).toMatchObject({ d0: 1e-7, eD: 0.5 });

        const undone = await undoService.undo(applied.undoToken!);
        expect(undone.ok).toBe(true);
        expect(manager.getState().materials[0].d0).toBeUndefined();
        expect(manager.getState().materials[0].eD).toBeUndefined();
    });

    it('rejects cross-domain finding fixes, stale snapshots, and non-finding proposals', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        state.materials = [{ id: 1, name: 'Tungsten', solubilityLaw: 'none' }];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const proposals = new FestimChangeProposalService();
        const capabilities = new FestimCapabilities(new FestimActiveCase(), manager, undefined, proposals, new FakeUndoService());
        const byId = capabilitiesById(capabilities);
        const finding = { category: 'materials', code: 'missing-diffusion', path: 'materials.1' };
        const fix = { action: 'update', materialId: 1, updates: { d0: 1e-7, eD: 0.5 } };

        expect(byId.get('nuke.festim.suggestFindingFix')!.risk).toBe('read');
        expect(byId.get('nuke.festim.applyFindingFix')!.risk).toBe('write');
        expect(byId.get('nuke.festim.applyFindingFix')!.requiresConfirmation).toBe(true);
        expect(byId.get('nuke.festim.applyFindingFix')!.undoable).toBe(true);

        const wrongPath = await byId
            .get('nuke.festim.suggestFindingFix')!
            .invoke({ finding: { ...finding, path: 'settings.atol' }, actions: [fix] }, context);
        expect(wrongPath.ok).toBe(false);
        expect(wrongPath.message).toContain('cross-domain');

        const wrongShape = await byId
            .get('nuke.festim.suggestFindingFix')!
            .invoke({ finding, changes: [{ path: 'atol', value: 1e9 }] }, context);
        expect(wrongShape.ok).toBe(false);
        expect(wrongShape.message).toContain('actions');

        const unsupported = await byId
            .get('nuke.festim.suggestFindingFix')!
            .invoke({ finding: { category: 'subdomains', code: 'missing-volume' }, actions: [fix] }, context);
        expect(unsupported.ok).toBe(false);
        expect(unsupported.message).toContain('not AI-authorable');

        const raw = await byId.get('nuke.festim.suggestFindingFix')!.invoke({ finding, actions: [fix], modelPy: 'import festim' }, context);
        expect(raw.ok).toBe(false);
        expect(raw.message).toContain('model.py');

        const stateInput = await byId
            .get('nuke.festim.suggestFindingFix')!
            .invoke({ finding, actions: [fix], state: { materials: [] } }, context);
        expect(stateInput.ok).toBe(false);
        expect(stateInput.message).toContain('state object');

        const settingsFinding = await byId
            .get('nuke.festim.suggestFindingFix')!
            .invoke({ finding: { category: 'settings', code: 'atol-zero' }, actions: [fix] }, context);
        expect(settingsFinding.ok).toBe(false);
        expect(settingsFinding.message).toContain('changes');

        const preview = await byId.get('nuke.festim.suggestFindingFix')!.invoke({ finding, actions: [fix] }, context);
        expect(preview.ok).toBe(true);
        const proposalId = (preview.data as { proposalId: string }).proposalId;

        const unrelated = await byId
            .get('nuke.festim.previewMaterialChange')!
            .invoke({ actions: [{ action: 'update', materialId: 1, updates: { d0: 2e-7, eD: 0.6 } }] }, context);
        expect(unrelated.ok).toBe(true);
        const notFindingFix = await byId
            .get('nuke.festim.applyFindingFix')!
            .invoke({ proposalId: (unrelated.data as { proposalId: string }).proposalId }, context);
        expect(notFindingFix.ok).toBe(false);
        expect(notFindingFix.message).toContain('not a finding-fix preview');

        const wrongReuse = await byId.get('nuke.festim.suggestFindingFix')!.invoke(
            {
                finding: { category: 'settings', code: 'atol-zero' },
                proposalId: (unrelated.data as { proposalId: string }).proposalId
            },
            context
        );
        expect(wrongReuse.ok).toBe(false);
        expect(wrongReuse.message).toContain('materials');

        const mutated = manager.getState();
        mutated.materials[0].name = 'Changed elsewhere';
        manager.setState(mutated);
        const stale = await byId.get('nuke.festim.applyFindingFix')!.invoke({ proposalId }, context);
        expect(stale.ok).toBe(false);
        expect(stale.message).toContain('Materials changed since the preview');
    });

    it('reuses an existing scoped preview as a finding fix', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        state.materials = [{ id: 1, name: 'Tungsten', solubilityLaw: 'none' }];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const materialPreview = await byId
            .get('nuke.festim.previewMaterialChange')!
            .invoke({ actions: [{ action: 'update', materialId: 1, updates: { d0: 1e-7, eD: 0.5 } }] }, context);
        expect(materialPreview.ok).toBe(true);
        const proposalId = (materialPreview.data as { proposalId: string }).proposalId;

        const suggestion = await byId.get('nuke.festim.suggestFindingFix')!.invoke(
            {
                finding: { category: 'materials', code: 'missing-diffusion', path: 'materials.1' },
                proposalId
            },
            context
        );
        expect(suggestion.ok).toBe(true);
        expect(suggestion.changeSet?.applyCapability).toBe('nuke.festim.applyFindingFix');
        expect((suggestion.data as { provenance: { candidate: string } }).provenance.candidate).toBe('existing-preview');
        const linkedProposalId = (suggestion.data as { proposalId: string }).proposalId;
        expect(linkedProposalId).not.toBe(proposalId);

        const applied = await byId.get('nuke.festim.applyFindingFix')!.invoke({ proposalId: linkedProposalId }, context);
        expect(applied.ok).toBe(true);
        expect(manager.getState().materials[0].d0).toBe(1e-7);
    });

    it('previews and applies a source change through the generic scoped pair with undo', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        state.materials = [{ id: 1, name: 'Tungsten', d0: 1e-7, eD: 0.5, solubilityLaw: 'none' }];
        state.species = [{ id: 1, name: 'H', mobile: true }];
        state.subdomains = [
            { id: 1, kind: 'volume', borders: [0, 0.001], materialId: 1 },
            { id: 1, kind: 'surface', x: 0 }
        ];
        state.sources = [{ id: 1, kind: 'particle', name: 'implant', volumeId: 1, speciesId: 1, value: 1e20 }];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const undoService = new FakeUndoService();
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            undoService
        );
        const byId = capabilitiesById(capabilities);

        const preview = await byId
            .get('nuke.festim.previewScopedChange')!
            .invoke({ scope: 'sources', actions: [{ action: 'update', sourceId: 1, updates: { value: 2e20 } }] }, context);
        expect(preview.ok).toBe(true);
        expect(preview.changeSet).toMatchObject({
            title: 'FESTIM scoped change',
            applyCapability: 'nuke.festim.applyScopedChange'
        });
        expect(preview.changeSet?.changes[0]).toMatchObject({ path: 'sources.1', kind: 'update' });
        expect(manager.getState().sources[0].value).toBe(1e20);

        const applied = await byId
            .get('nuke.festim.applyScopedChange')!
            .invoke({ proposalId: (preview.data as { proposalId: string }).proposalId }, context);
        expect(applied.ok).toBe(true);
        expect(applied.undoToken).toBeDefined();
        expect(applied.changeSet?.applyCapability).toBeUndefined();
        expect(manager.getState().sources[0].value).toBe(2e20);

        const undone = await undoService.undo(applied.undoToken!);
        expect(undone.ok).toBe(true);
        expect(manager.getState().sources[0].value).toBe(1e20);

        const missing = await byId.get('nuke.festim.applyScopedChange')!.invoke({ proposalId: 'missing' }, context);
        expect(missing.ok).toBe(false);
        expect(missing.message).toContain('missing or has expired');
    });

    it('rejects wrong-kind, cross-scope, stale, and invalid generic proposals without writing', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        state.materials = [{ id: 1, name: 'Tungsten', d0: 1e-7, eD: 0.5, solubilityLaw: 'none' }];
        state.sources = [{ id: 1, kind: 'particle', name: 'implant', value: 1e20 }];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const proposals = new FestimChangeProposalService();
        const capabilities = new FestimCapabilities(new FestimActiveCase(), manager, undefined, proposals, new FakeUndoService());
        const byId = capabilitiesById(capabilities);

        const preview = await byId
            .get('nuke.festim.previewScopedChange')!
            .invoke({ scope: 'sources', actions: [{ action: 'update', sourceId: 1, updates: { value: 2e20 } }] }, context);
        expect(preview.ok).toBe(true);
        const proposalId = (preview.data as { proposalId: string }).proposalId;

        const wrongKind = await byId.get('nuke.festim.applyFindingFix')!.invoke({ proposalId }, context);
        expect(wrongKind.ok).toBe(false);
        expect(wrongKind.message).toContain('not a finding-fix preview');

        const materialPreview = await byId
            .get('nuke.festim.previewMaterialChange')!
            .invoke({ actions: [{ action: 'update', materialId: 1, updates: { d0: 2e-7 } }] }, context);
        expect(materialPreview.ok).toBe(true);
        const crossScope = await byId
            .get('nuke.festim.applyScopedChange')!
            .invoke({ proposalId: (materialPreview.data as { proposalId: string }).proposalId }, context);
        expect(crossScope.ok).toBe(false);
        expect(crossScope.message).toContain('materials');

        const legacyApply = await byId.get('nuke.festim.applyFestimChange')!.invoke({ proposalId }, context);
        expect(legacyApply.ok).toBe(false);
        expect(legacyApply.message).toContain('nuke.festim.applyScopedChange');

        const mutated = manager.getState();
        mutated.sources[0].value = 5e20;
        manager.setState(mutated);
        const stale = await byId.get('nuke.festim.applyScopedChange')!.invoke({ proposalId }, context);
        expect(stale.ok).toBe(false);
        expect(stale.message).toContain('Sources changed since the preview');

        const before = manager.getState();
        const invalid = proposals.create({
            scope: 'sources',
            summary: 'Invalid source',
            changes: [{ path: 'sources.1', label: 'Invalid source', kind: 'update', after: { id: 1 } }],
            before: before.sources,
            after: [{ id: 1, kind: 'particle', volumeId: 99 }]
        });
        const rejected = await byId.get('nuke.festim.applyScopedChange')!.invoke({ proposalId: invalid.id }, context);
        expect(rejected.ok).toBe(false);
        expect(rejected.message).toContain('Validation failed');
        expect(manager.getState().sources).toEqual(before.sources);
    });

    it('validates and applies each newly mapped finding-fix category', async () => {
        const cases: Array<{
            category: string;
            path: string;
            state: FestimState;
            actions: unknown[];
            expectedScope: string;
        }> = [];

        const sourceState = createDefaultFestimState();
        sourceState.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        sourceState.species = [{ id: 1, name: 'H', mobile: true }];
        sourceState.subdomains = [{ id: 1, kind: 'volume', borders: [0, 0.001] }];
        sourceState.sources = [{ id: 1, kind: 'particle', name: 'implant', volumeId: 1, speciesId: 1 }];
        cases.push({
            category: 'sources',
            path: 'sources.1',
            state: sourceState,
            actions: [{ action: 'update', sourceId: 1, updates: { value: 1e20 } }],
            expectedScope: 'sources'
        });

        const icState = createDefaultFestimState();
        icState.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        icState.species = [{ id: 1, name: 'H', mobile: true }];
        icState.subdomains = [{ id: 1, kind: 'volume', borders: [0, 0.001] }];
        icState.initialConditions = [{ id: 1, kind: 'concentration', volumeId: 1, speciesId: 1, name: 'zero' }];
        cases.push({
            category: 'initialConditions',
            path: 'initialConditions.1',
            state: icState,
            actions: [{ action: 'update', initialConditionId: 1, updates: { value: 0 } }],
            expectedScope: 'initialConditions'
        });

        const temperatureState = createDefaultFestimState();
        temperatureState.temperature = [{ id: 1, kind: 'constant', value: 573 }];
        cases.push({
            category: 'temperature',
            path: 'temperature.1',
            state: temperatureState,
            actions: [{ action: 'update', temperatureId: 1, updates: { value: 600 } }],
            expectedScope: 'temperature'
        });

        const heatState = createDefaultFestimState();
        heatState.heatProblem = [{ id: 1, name: 'Heat', transient: false }];
        cases.push({
            category: 'heatProblem',
            path: 'heatProblem.1',
            state: heatState,
            actions: [{ action: 'update', heatProblemId: 1, updates: { name: 'Thermal' } }],
            expectedScope: 'heatProblem'
        });

        const coupledState = createDefaultFestimState();
        coupledState.coupledProblem = [{ id: 1, name: 'Coupled' }];
        cases.push({
            category: 'coupledProblem',
            path: 'coupledProblem.1',
            state: coupledState,
            actions: [{ action: 'update', coupledProblemId: 1, updates: { steadyHandoff: true } }],
            expectedScope: 'coupledProblem'
        });

        const driftState = createDefaultFestimState();
        driftState.driftTerms = [{ id: 1, kind: 'soret', qStar: 0.1 }];
        cases.push({
            category: 'driftTerms',
            path: 'driftTerms.1',
            state: driftState,
            actions: [{ action: 'update', driftTermId: 1, updates: { qStar: 0.2 } }],
            expectedScope: 'driftTerms'
        });

        const interfaceState = createDefaultFestimState();
        interfaceState.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001, 0.002], coordinateSystem: 'cartesian', meshDimension: 1 }];
        interfaceState.problemKind = 'discontinuous';
        interfaceState.subdomains = [
            { id: 1, kind: 'volume', borders: [0, 0.001] },
            { id: 2, kind: 'volume', borders: [0.001, 0.002] },
            { id: 1, kind: 'surface', x: 0 }
        ];
        interfaceState.species = [{ id: 1, name: 'H', mobile: true, subdomains: [1, 2] }];
        interfaceState.settings.transient = true;
        interfaceState.settings.finalTime = 100;
        interfaceState.interfaces = [{ id: 2, name: 'Stack', subdomains: [1, 2], method: 'penalty', penaltyTerm: 10 }];
        cases.push({
            category: 'interfaces',
            path: 'interfaces.2',
            state: interfaceState,
            actions: [{ action: 'update', interfaceId: 2, updates: { penaltyTerm: 20 } }],
            expectedScope: 'interfaces'
        });

        const exportState = createDefaultFestimState();
        exportState.exports = [{ id: 1, kind: 'TotalVolume', filename: 'total_volume.csv' }];
        cases.push({
            category: 'exports',
            path: 'exports.1',
            state: exportState,
            actions: [{ action: 'update', exportId: 1, updates: { filename: 'inventory.csv' } }],
            expectedScope: 'exports'
        });

        for (const entry of cases) {
            const manager = fakeStateManager(entry.state, '/workspace/case.nuke-festim');
            const capabilities = new FestimCapabilities(
                new FestimActiveCase(),
                manager,
                undefined,
                new FestimChangeProposalService(),
                new FakeUndoService()
            );
            const byId = capabilitiesById(capabilities);
            const finding = { category: entry.category, code: `${entry.category}-finding`, path: entry.path };
            const preview = await byId.get('nuke.festim.suggestFindingFix')!.invoke({ finding, actions: entry.actions }, context);
            expect(preview.ok, `${entry.category}: ${preview.message}`).toBe(true);
            expect(preview.changeSet?.applyCapability).toBe('nuke.festim.applyFindingFix');
            const data = preview.data as { proposalId: string; scope: string; provenance: { scope: string } };
            expect(data.scope).toBe(entry.expectedScope);
            expect(data.provenance.scope).toBe(entry.expectedScope);

            const applied = await byId.get('nuke.festim.applyFindingFix')!.invoke({ proposalId: data.proposalId }, context);
            expect(applied.ok, `${entry.category} apply: ${applied.message}`).toBe(true);
        }
    });

    it('keeps unsupported finding categories unsupported', async () => {
        const state = createDefaultFestimState();
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);
        for (const category of ['subdomains', 'reactions', 'traps', 'implicitSpecies', 'general']) {
            const result = await byId
                .get('nuke.festim.suggestFindingFix')!
                .invoke({ finding: { category, code: 'x' }, actions: [{ action: 'add' }] }, context);
            expect(result.ok).toBe(false);
            expect(result.message).toContain('not AI-authorable');
        }
    });

    it('reports drift warnings on a generic scoped preview', async () => {
        const state = createDefaultFestimState();
        state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.001], coordinateSystem: 'cartesian' }];
        state.species = [{ id: 1, name: 'H', mobile: true }];
        state.subdomains = [{ id: 1, kind: 'volume', borders: [0, 0.001] }];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);

        const preview = await byId
            .get('nuke.festim.previewScopedChange')!
            .invoke(
                { scope: 'driftTerms', actions: [{ action: 'add', driftTerm: { kind: 'soret', speciesId: 1, subdomainId: 1, qStar: 0 } }] },
                context
            );
        expect(preview.ok).toBe(true);
        expect(preview.warnings ?? []).toContainEqual(expect.stringContaining('zero drift velocity'));
    });

    it('gates and flags the generic scoped pair like the other authoring capabilities', () => {
        const capabilities = capabilitiesById(createCapabilities());
        const preview = capabilities.get('nuke.festim.previewScopedChange')!;
        const apply = capabilities.get('nuke.festim.applyScopedChange')!;
        expect(preview.risk).toBe('read');
        expect(preview.requiresConfirmation).toBeUndefined();
        expect(apply.risk).toBe('write');
        expect(apply.requiresConfirmation).toBe(true);
        expect(apply.undoable).toBe(true);
        expect(preview.when!(context)).toBe(true);
        expect(apply.when!({ workspaceRoots: [] })).toBe(false);
        expect(validateCapability(preview)).toEqual([]);
        expect(validateCapability(apply)).toEqual([]);
    });

    it('summarizes recorded runs and CSV exports without mutating state', async () => {
        const state = createDefaultFestimState();
        state.exports = [{ id: 1, kind: 'TotalVolume', filename: 'total_volume.csv' }];
        state.runHistory = [
            {
                id: 1,
                recordedAt: '2026-01-01T00:00:00.000Z',
                label: 'coarse',
                rows: [{ exportId: 1, kind: 'TotalVolume', label: 'Total volume', latest: 1, rows: 2 }]
            },
            {
                id: 2,
                recordedAt: '2026-01-02T00:00:00.000Z',
                label: 'fine',
                finalTime: 10,
                rows: [{ exportId: 1, kind: 'TotalVolume', label: 'Total volume', latest: 3, rows: 3 }]
            }
        ];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const fileService = runFiles({
            '/workspace/log.txt': 'SNES: nonlinear solver diverged at step 3',
            '/workspace/total_volume.csv': 'time,value\n0,1\n1,2\n2,3'
        });
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            fileService,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);
        const before = manager.getState();

        const result = await byId.get('nuke.festim.summarizeRun')!.invoke({ logLines: 10 }, context);

        expect(result.ok).toBe(true);
        const data = result.data as {
            logTail: string;
            findings: Array<{ code: string }>;
            exportSummary: Array<{ latest?: number; filename?: string }>;
            runHistory: Array<{ id: number; label: string }>;
            selectedRun?: { id: number };
        };
        expect(data.logTail).toContain('SNES');
        expect(data.findings.map((finding) => finding.code)).toContain('snes-diverge');
        expect(data.exportSummary).toEqual([expect.objectContaining({ latest: 3, filename: 'total_volume.csv' })]);
        expect(data.runHistory.map((entry) => entry.label)).toEqual(['coarse', 'fine']);
        expect(data.selectedRun?.id).toBe(2);
        expect(manager.getState()).toEqual(before);

        const first = await byId.get('nuke.festim.summarizeRun')!.invoke({ runId: 1 }, context);
        expect((first.data as { selectedRun: { id: number } }).selectedRun.id).toBe(1);

        const missing = await byId.get('nuke.festim.summarizeRun')!.invoke({ runId: 99 }, context);
        expect(missing.ok).toBe(false);
        expect(missing.message).toContain('not in the recorded run history');

        const outside = await byId.get('nuke.festim.summarizeRun')!.invoke({ workingDirectory: '/elsewhere' }, context);
        expect(outside.ok).toBe(false);
        expect(outside.message).toContain('inside the workspace');
    });

    it('compares two recorded runs per export without mutating state', async () => {
        const state = createDefaultFestimState();
        state.runHistory = [
            {
                id: 1,
                recordedAt: '2026-01-01T00:00:00.000Z',
                label: 'coarse',
                rows: [{ exportId: 1, kind: 'TotalVolume', label: 'Total volume', latest: 1, rows: 2 }]
            },
            {
                id: 2,
                recordedAt: '2026-01-02T00:00:00.000Z',
                label: 'fine',
                rows: [{ exportId: 1, kind: 'TotalVolume', label: 'Total volume', latest: 2, rows: 3 }]
            }
        ];
        const manager = fakeStateManager(state, '/workspace/case.nuke-festim');
        const capabilities = new FestimCapabilities(
            new FestimActiveCase(),
            manager,
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const byId = capabilitiesById(capabilities);
        const before = manager.getState();

        const result = await byId.get('nuke.festim.compareRuns')!.invoke({}, context);

        expect(result.ok).toBe(true);
        const data = result.data as {
            baseline: { id: number };
            candidate: { id: number };
            rows: Array<{ delta?: number; relativePercent?: number; exceedsTolerance: boolean; missing?: string }>;
            flaggedCount: number;
            missingCount: number;
            thresholdPercent: number;
        };
        expect(data.baseline.id).toBe(1);
        expect(data.candidate.id).toBe(2);
        expect(data.rows[0]).toMatchObject({ delta: 1, relativePercent: 100, exceedsTolerance: true });
        expect(data.flaggedCount).toBe(1);
        expect(data.missingCount).toBe(0);
        expect(data.thresholdPercent).toBe(5);
        expect(manager.getState()).toEqual(before);

        const unknown = await byId.get('nuke.festim.compareRuns')!.invoke({ baselineRunId: 99 }, context);
        expect(unknown.ok).toBe(false);
        expect(unknown.message).toContain('not in the recorded run history');

        state.runHistory = [state.runHistory[0]];
        const oneRun = new FestimCapabilities(
            new FestimActiveCase(),
            fakeStateManager(state, '/workspace/case.nuke-festim'),
            undefined,
            new FestimChangeProposalService(),
            new FakeUndoService()
        );
        const tooFew = await capabilitiesById(oneRun).get('nuke.festim.compareRuns')!.invoke({}, context);
        expect(tooFew.ok).toBe(false);
        expect(tooFew.message).toContain('Two recorded runs');
    });
});
