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
import { createDefaultFestimState, type FestimState } from '../../common/festim-state-schema';
import type {
    OpenMcHandoffApplyRequest,
    OpenMcHandoffApplyResult,
    OpenMcHandoffPreviewRequest,
    OpenMcHandoffPreviewResult,
    OpenMcHandoffSourceDescriptor
} from '../../common/festim-protocol';
import type { FestimStateManager } from '../festim-state-manager';
import type { FestimFrontendService } from '../festim-frontend-service';
import { FestimHandoffProposalService } from './festim-handoff-proposal-service';
import { APPLY_OPENMC_HANDOFF, FestimOpenMcHandoffCapabilities, PREVIEW_OPENMC_HANDOFF } from './festim-openmc-handoff-capabilities';

const context: NukeCapabilityContext = { workspaceRoots: ['/workspace'] };

function state(): FestimState {
    const value = createDefaultFestimState();
    value.metadata.name = 'Handoff case';
    value.mesh = [{ id: 1, kind: 'mesh1d', coordinateSystem: 'cartesian', vertices: [0, 1] }];
    value.subdomains = [{ id: 1, kind: 'volume', material: 'W' }];
    value.species = [{ id: 1, name: 'H', mobile: true }];
    return value;
}

function stateManager(initial: FestimState, projectPath: string | null = '/workspace/case.nuke-festim'): FestimStateManager {
    let current = JSON.parse(JSON.stringify(initial)) as FestimState;
    return {
        getState: () => JSON.parse(JSON.stringify(current)) as FestimState,
        setState: (next: FestimState) => {
            current = JSON.parse(JSON.stringify(next)) as FestimState;
        },
        get hasProject() {
            return true;
        },
        projectPath: projectPath === null ? undefined : projectPath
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
            return { ok: false, message: 'missing' };
        }
        return entry.undo();
    }

    readonly onDidChange = (() => undefined as unknown) as unknown as NukeUndoService['onDidChange'];
}

function descriptor(): OpenMcHandoffSourceDescriptor {
    return {
        id: 1,
        kind: 'particle',
        name: 'openmc_flux',
        volumeId: 1,
        speciesId: 1,
        value: 2.5e13,
        unit: 'atoms/m^3/s',
        tallyId: 1,
        score: 'flux',
        spatial: 'uniform-per-volume',
        source: 'openmc-tally'
    };
}

function previewResult(overrides: Partial<OpenMcHandoffPreviewResult> = {}): OpenMcHandoffPreviewResult {
    return {
        success: true,
        findings: [],
        modelPyPatch: '# --- OpenMC handoff patch ---\nhandoff_source_1 = F.ParticleSource(...)\n',
        sourceDescriptors: [descriptor()],
        changedPaths: [],
        ...overrides
    };
}

interface Harness {
    capabilities: Map<string, NukeCapability>;
    stateManager: FestimStateManager;
    undo: FakeUndoService;
    preview: ReturnType<typeof vi.fn>;
    apply: ReturnType<typeof vi.fn>;
    proposals: FestimHandoffProposalService;
}

function harness(initial: FestimState = state(), projectPath: string | null = '/workspace/case.nuke-festim'): Harness {
    const manager = stateManager(initial, projectPath);
    const preview = vi.fn(async (_request: OpenMcHandoffPreviewRequest) => previewResult());
    const apply = vi.fn(async (request: OpenMcHandoffApplyRequest) => {
        const next = JSON.parse(JSON.stringify(initial)) as FestimState;
        next.sources.push({ id: 1, kind: 'particle', name: 'openmc_flux', volumeId: 1, speciesId: 1, value: 2.5e13 });
        return {
            success: true,
            findings: [],
            modelPyPatch: '# patch\n',
            sourceDescriptors: [descriptor()],
            state: next,
            changedPaths: [`${request.workingDirectory}/model.py`, `${request.workingDirectory}/case.patched.nuke-festim`]
        } satisfies OpenMcHandoffApplyResult;
    });
    const frontendService = {
        previewOpenMcHandoff: preview,
        applyOpenMcHandoff: apply
    } as unknown as FestimFrontendService;
    const proposals = new FestimHandoffProposalService();
    const undo = new FakeUndoService();
    const capabilities = new FestimOpenMcHandoffCapabilities(manager, frontendService, proposals, undo);
    const registered = new Map<string, NukeCapability>();
    capabilities.registerCapabilities({
        register: (capability: NukeCapability) => registered.set(capability.id, capability)
    } as unknown as NukeCapabilityRegistry);
    return { capabilities: registered, stateManager: manager, undo, preview, apply, proposals };
}

describe('FESTIM OpenMC handoff capabilities', () => {
    it('registers a read preview and a confirmed write apply', () => {
        const { capabilities } = harness();

        expect([...capabilities.keys()]).toEqual([PREVIEW_OPENMC_HANDOFF, APPLY_OPENMC_HANDOFF]);
        const preview = capabilities.get(PREVIEW_OPENMC_HANDOFF)!;
        expect(preview.risk).toBe('read');
        expect(preview.requiresConfirmation).toBeUndefined();
        expect(validateCapability(preview)).toEqual([]);
        const apply = capabilities.get(APPLY_OPENMC_HANDOFF)!;
        expect(apply.risk).toBe('write');
        expect(apply.requiresConfirmation).toBe(true);
        expect(apply.undoable).toBe(true);
        expect(validateCapability(apply)).toEqual([]);
    });

    it('previews the active case and returns a descriptor change set', async () => {
        const { capabilities, preview } = harness();
        const result = await capabilities.get(PREVIEW_OPENMC_HANDOFF)!.invoke(
            {
                openmcStatepointPath: '/workspace/statepoint.10.h5',
                tallyFilter: [{ tallyId: 1, score: 'flux', value: 2.5e13 }],
                includeTritiumPreset: false
            },
            context
        );

        expect(result.ok).toBe(true);
        expect(preview).toHaveBeenCalledTimes(1);
        const request = preview.mock.calls[0][0] as OpenMcHandoffPreviewRequest;
        expect(request.state.metadata.name).toBe('Handoff case');
        expect(request.openmcStatepointPath).toBe('/workspace/statepoint.10.h5');
        expect(request.tallyFilter).toEqual([{ tallyId: 1, score: 'flux', value: 2.5e13 }]);
        expect(request.includeTritiumPreset).toBe(false);
        expect(result.changeSet?.applyCapability).toBe(APPLY_OPENMC_HANDOFF);
        expect(result.changeSet?.changes[0].kind).toBe('add');
        expect((result.data as { descriptors: OpenMcHandoffSourceDescriptor[] }).descriptors).toHaveLength(1);
    });

    it('maps spatial mode and explicit normalization into the preview request', async () => {
        const { capabilities, preview } = harness();
        const result = await capabilities.get(PREVIEW_OPENMC_HANDOFF)!.invoke(
            {
                mode: 'spatial',
                openmcStatepointPath: '/workspace/statepoint.10.h5',
                spatial: {
                    tallyId: 2,
                    score: 'flux',
                    sourceRate: 1e18,
                    scale: 0.5,
                    perVolume: true,
                    unit: 'atoms/m^3/s',
                    meshTolerance: 1e-5
                }
            },
            context
        );

        expect(result.ok).toBe(true);
        const request = preview.mock.calls[0][0] as OpenMcHandoffPreviewRequest;
        expect(request.mode).toBe('spatial');
        expect(request.includeTritiumPreset).toBe(false);
        expect(request.spatial).toEqual({
            tallyId: 2,
            score: 'flux',
            sourceRate: 1e18,
            scale: 0.5,
            perVolume: true,
            unit: 'atoms/m^3/s',
            meshTolerance: 1e-5
        });
    });

    it('rejects spatial mode without an explicit unit and invalid normalization', async () => {
        const { capabilities } = harness();
        const preview = capabilities.get(PREVIEW_OPENMC_HANDOFF)!;

        expect((await preview.invoke({ mode: 'spatial', spatial: { scale: 1 } }, context)).message).toContain('unit');
        expect((await preview.invoke({ mode: 'spatial', spatial: { unit: 'W/m^3', scale: 0 } }, context)).message).toContain('scale');
        expect((await preview.invoke({ mode: 'spatial' }, context)).message).toContain('spatial normalization');
        expect((await preview.invoke({ mode: 'bogus' }, context)).message).toContain('mode must be uniform or spatial');
    });

    it('rejects raw state, raw files, relative paths, and outside-workspace paths', async () => {
        const { capabilities } = harness();
        const preview = capabilities.get(PREVIEW_OPENMC_HANDOFF)!;

        expect((await preview.invoke({ state: {} }, context)).message).toContain('active case');
        expect((await preview.invoke({ modelPy: 'print(1)' }, context)).message).toContain('Raw model.py');
        expect((await preview.invoke({ openmcProjectPath: 'case.nuke-openmc' }, context)).message).toContain('must be absolute');
        expect((await preview.invoke({ openmcStatepointPath: '/elsewhere/sp.h5' }, context)).message).toContain('inside the workspace');
        expect((await preview.invoke({ tallyFilter: [{ tallyId: 0 }] }, context)).message).toContain('positive integer');
    });

    it('returns an apply next action only for a clean preview', async () => {
        const { capabilities, preview } = harness();
        preview.mockResolvedValueOnce(
            previewResult({
                success: false,
                findings: [{ severity: 'error', category: 'temperature', message: 'mesh mismatch' }],
                sourceDescriptors: []
            })
        );

        const result = await capabilities.get(PREVIEW_OPENMC_HANDOFF)!.invoke({ checkpoint: { filename: 'state.h5' } }, context);

        expect(result.ok).toBe(false);
        expect(result.message).toContain('mesh mismatch');
        expect(result.changeSet).toBeUndefined();
        expect(result.nextActions).toBeUndefined();
    });

    it('applies a stored preview, adopts the state, and registers undo', async () => {
        const { capabilities, stateManager, undo, apply } = harness();
        const preview = await capabilities.get(PREVIEW_OPENMC_HANDOFF)!.invoke({}, context);
        const proposalId = (preview.data as { proposalId: string }).proposalId;
        const before = stateManager.getState();

        const result = await capabilities.get(APPLY_OPENMC_HANDOFF)!.invoke({ proposalId }, context);

        expect(result.ok).toBe(true);
        expect(apply).toHaveBeenCalledTimes(1);
        const request = apply.mock.calls[0][0] as OpenMcHandoffApplyRequest;
        expect(request.workingDirectory).toBe('/workspace');
        expect(stateManager.getState().sources).toHaveLength(1);
        expect(result.undoToken).toBeDefined();
        expect(result.artifacts).toHaveLength(2);

        const undone = await undo.undo(result.undoToken!);
        expect(undone.ok).toBe(true);
        expect(stateManager.getState()).toEqual(before);
    });

    it('rejects missing previews, stale cases, and a missing working directory', async () => {
        const { capabilities, stateManager } = harness();
        const apply = capabilities.get(APPLY_OPENMC_HANDOFF)!;

        expect((await apply.invoke({ proposalId: 'missing' }, context)).message).toContain('missing or has expired');

        const preview = await capabilities.get(PREVIEW_OPENMC_HANDOFF)!.invoke({}, context);
        const proposalId = (preview.data as { proposalId: string }).proposalId;
        stateManager.setState({ ...stateManager.getState(), metadata: { ...stateManager.getState().metadata, description: 'changed' } });
        expect((await apply.invoke({ proposalId }, context)).message).toContain('changed since the preview');

        const unsaved = harness(state(), null);
        const unsavedPreview = await unsaved.capabilities.get(PREVIEW_OPENMC_HANDOFF)!.invoke({}, context);
        const unsavedId = (unsavedPreview.data as { proposalId: string }).proposalId;
        expect((await unsaved.capabilities.get(APPLY_OPENMC_HANDOFF)!.invoke({ proposalId: unsavedId }, context)).message).toContain(
            'workingDirectory'
        );
    });

    it('does not claim a state update when the driver omits the returned state', async () => {
        const { capabilities, stateManager, apply } = harness();
        apply.mockResolvedValueOnce({
            success: true,
            findings: [],
            modelPyPatch: '# patch\n',
            changedPaths: ['/workspace/model.py'],
            sourceDescriptors: [descriptor()]
        });
        const preview = await capabilities.get(PREVIEW_OPENMC_HANDOFF)!.invoke({}, context);
        const proposalId = (preview.data as { proposalId: string }).proposalId;
        const before = stateManager.getState();

        const result = await capabilities.get(APPLY_OPENMC_HANDOFF)!.invoke({ proposalId }, context);

        expect(result.ok).toBe(true);
        expect(result.warnings?.[0]).toContain('did not return the updated case');
        expect(result.undoToken).toBeUndefined();
        expect(stateManager.getState()).toEqual(before);
    });
});
