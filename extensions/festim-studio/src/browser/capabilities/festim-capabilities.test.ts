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

import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityRegistry,
    NukeCapabilityResult
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { validateCapability } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import type { NukeUndoEntry, NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { FestimActiveCase, FestimCapabilities, festimValuesEqual, tailLogText, triageFestimLog } from './festim-capabilities';
import { FestimChangeProposalService } from './festim-change-proposal-service';
import { createDefaultFestimState, FestimState } from '../../common/festim-state-schema';
import type { FestimStateManager } from '../festim-state-manager';

function fakeStateManager(state: FestimState, projectPath?: string): FestimStateManager {
    let current = JSON.parse(JSON.stringify(state)) as FestimState;
    return {
        getState: () => JSON.parse(JSON.stringify(current)) as FestimState,
        setState: (next: FestimState) => {
            current = JSON.parse(JSON.stringify(next)) as FestimState;
        },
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
    undoService?: NukeUndoService
): FestimCapabilities {
    const activeCase = new FestimActiveCase();
    return new FestimCapabilities(
        activeCase,
        fakeStateManager(state, projectPath),
        undefined,
        proposalService ?? new FestimChangeProposalService(),
        undoService ?? new FakeUndoService()
    );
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
            'nuke.festim.applyEnclosureChange'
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

    it('returns ok:false before a case is loaded', async () => {
        const capabilities = capabilitiesById(createCapabilities());
        for (const id of ['nuke.festim.summarizeCase', 'nuke.festim.validateCase', 'nuke.festim.getRunStatus', 'nuke.festim.diagnoseRun']) {
            const result = await capabilities.get(id)!.invoke({}, context);
            expect(result).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        }
        const preview = await capabilities.get('nuke.festim.previewMaterialChange')!.invoke({ actions: [] }, context);
        const apply = await capabilities.get('nuke.festim.applyMaterialChange')!.invoke({ proposalId: 'missing' }, context);
        const meshPreview = await capabilities.get('nuke.festim.previewMeshChange')!.invoke({ actions: [] }, context);
        const enclosurePreview = await capabilities.get('nuke.festim.previewEnclosureChange')!.invoke({ actions: [] }, context);
        const meshApply = await capabilities.get('nuke.festim.applyMeshChange')!.invoke({ proposalId: 'missing' }, context);
        const enclosureApply = await capabilities.get('nuke.festim.applyEnclosureChange')!.invoke({ proposalId: 'missing' }, context);
        expect(preview).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(apply).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(meshPreview).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(enclosurePreview).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(meshApply).toEqual({ ok: false, message: 'No FESTIM case loaded' });
        expect(enclosureApply).toEqual({ ok: false, message: 'No FESTIM case loaded' });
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
});
