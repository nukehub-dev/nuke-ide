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
 * Tests the OpenMC setup plan capabilities against the real neutral plan
 * service, a real proposal store, and fake scoped preview/apply capabilities.
 * No project state is written outside the fake state manager.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Event } from '@theia/core/lib/common/event';
import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeChange
} from 'nuke-core/lib/common/nuke-capability-protocol';
import type { NukeUndoEntry } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { NukeUndoServiceImpl } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { NukeChangeHistoryImpl } from 'nuke-core/lib/browser/capabilities/nuke-change-history';
import { NukePlanServiceImpl } from 'nuke-core/lib/browser/capabilities/nuke-plan-service';
import type { OpenMCMaterial, OpenMCSource, OpenMCState, OpenMCTally } from '../../common/openmc-state-schema';
import type { ValidationIssue, ValidationResult } from '../../common/openmc-studio-protocol';
import type { OpenMCStudioBackendService } from '../../common/openmc-studio-protocol';
import type { OpenMCStateManager } from '../openmc-state-manager';
import type { OpenMCChangeScope } from './openmc-change-proposal-service';
import { OpenMCChangeProposalService } from './openmc-change-proposal-service';
import { settingsValue } from './openmc-settings-edit';
import {
    APPLY_SETUP_PLAN_CAPABILITY_ID,
    OpenMCSetupPlanCapabilities,
    PREVIEW_SETUP_PLAN_CAPABILITY_ID
} from './openmc-setup-plan-capabilities';

// Keep the suite in the Node environment: the capability contribution imports the state manager for DI only.
vi.mock('../openmc-state-manager', () => ({ OpenMCStateManager: class OpenMCStateManager {} }));

afterEach(() => {
    vi.useRealTimers();
});

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function buildState(): OpenMCState {
    const now = '2026-01-01T00:00:00.000Z';
    return {
        metadata: { version: '1.1.0', name: 'Pincell', description: 'Demo project', created: now, modified: now },
        geometry: {
            surfaces: [{ id: 1, type: 'sphere', coefficients: { x0: 0, y0: 0, z0: 0, r: 5 }, boundary: 'vacuum' }],
            cells: [{ id: 1, fillType: 'material', fillId: 1, regionString: '-1' }],
            universes: [{ id: 0, name: 'root', cellIds: [1] }],
            lattices: [],
            rootUniverseId: 0
        },
        materials: [
            {
                id: 1,
                name: 'Water',
                density: 1,
                densityUnit: 'g/cm3',
                nuclides: [{ name: 'H1', fraction: 2, fractionType: 'ao' }],
                thermalScattering: []
            }
        ],
        settings: { run: { mode: 'eigenvalue', particles: 1000, inactive: 10, batches: 50 }, sources: [] },
        tallies: [],
        meshes: []
    };
}

class FakeStateManager {
    constructor(public state: OpenMCState) {}

    getState(): OpenMCState {
        return clone(this.state);
    }
}

class TestRegistry implements NukeCapabilityRegistry {
    protected readonly capabilities = new Map<string, NukeCapability>();

    readonly ready = Promise.resolve();
    readonly onDidChange = Event.None;

    register(capability: NukeCapability): void {
        this.capabilities.set(capability.id, capability);
    }

    get(id: string): NukeCapability | undefined {
        return this.capabilities.get(id);
    }

    getAll(): readonly NukeCapability[] {
        return [...this.capabilities.values()];
    }

    getEnabled(context: NukeCapabilityContext): readonly NukeCapability[] {
        return this.getAll().filter((capability) => !capability.when || capability.when(context));
    }
}

class FakeUndoService extends NukeUndoServiceImpl {
    protected counter = 0;

    override register(entry: NukeUndoEntry): string {
        this.counter += 1;
        return super.register({ ...entry, title: `${entry.title} ${this.counter}` });
    }
}

class FakeBackend {
    alwaysInvalid = false;
    validateState = vi.fn(async (request: { state: OpenMCState }): Promise<ValidationResult> => {
        const issues: ValidationIssue[] = [];
        if (this.alwaysInvalid || request.state.materials.some((material) => material.name === 'Bad')) {
            issues.push({
                severity: 'error',
                category: 'materials',
                code: 'bad-material',
                message: 'Bad material name.',
                path: 'materials.0'
            });
        }
        return { valid: issues.length === 0, issues, summary: { errors: issues.length, warnings: 0, info: 0 } };
    });
}

interface Harness {
    stateManager: FakeStateManager;
    proposalService: OpenMCChangeProposalService;
    backend: FakeBackend;
    undoService: FakeUndoService;
    registry: TestRegistry;
    planService: NukePlanServiceImpl;
    requests: Array<{ capability: string; input: unknown }>;
    appliedScopes: OpenMCChangeScope[];
    noChangeScopes: Set<OpenMCChangeScope>;
    failScope?: OpenMCChangeScope;
    preview: NukeCapability;
    apply: NukeCapability;
}

/** Apply one dotted settings path to a settings object. */
function writeSettingsPath(settings: Record<string, unknown>, path: string, value: unknown): void {
    const parts = path.split('.');
    let target = settings;
    for (const part of parts.slice(0, -1)) {
        const next = target[part];
        if (next === null || typeof next !== 'object' || Array.isArray(next)) {
            target[part] = {};
        }
        target = target[part] as Record<string, unknown>;
    }
    target[parts[parts.length - 1]] = clone(value);
}

/** Build a proposal and change set for one fake scope preview. */
function fakePreview(harness: Omit<Harness, 'preview' | 'apply'>, scope: OpenMCChangeScope, input: unknown): NukeCapabilityResult {
    const record = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    const state = harness.stateManager.getState();
    const summary = typeof record.summary === 'string' && record.summary.trim() ? record.summary.trim() : `Preview ${scope}.`;
    let before: unknown;
    let after: unknown;
    const changes: NukeChange[] = [];

    if (scope === 'settings') {
        before = clone(state.settings);
        after = clone(state.settings);
        for (const entry of (record.changes as Array<{ path: string; value: unknown }>) ?? []) {
            changes.push({
                path: entry.path,
                label: entry.path,
                kind: 'update',
                before: settingsValue(before as OpenMCState['settings'], entry.path),
                after: clone(entry.value)
            });
            writeSettingsPath(after as unknown as Record<string, unknown>, entry.path, entry.value);
        }
    } else if (scope === 'sources') {
        before = clone(state.settings.sources ?? []);
        const afterSources = clone(state.settings.sources ?? []);
        for (const action of (record.actions as Array<Record<string, unknown>>) ?? []) {
            if (action.action === 'add') {
                afterSources.push(clone(action.source) as OpenMCSource);
                changes.push({ path: `settings.sources.${afterSources.length - 1}`, label: 'Source', kind: 'add' });
            }
        }
        after = afterSources;
    } else if (scope === 'materials') {
        before = clone(state.materials);
        const afterMaterials = clone(state.materials);
        for (const action of (record.actions as Array<Record<string, unknown>>) ?? []) {
            if (action.action === 'add') {
                const material = { ...(clone(action.material) as OpenMCMaterial), id: afterMaterials.length + 1 };
                afterMaterials.push(material);
                changes.push({ path: `materials.${material.id}`, label: material.name, kind: 'add' });
            }
        }
        after = afterMaterials;
    } else {
        before = clone(state.tallies);
        const afterTallies = clone(state.tallies);
        for (const action of (record.actions as Array<Record<string, unknown>>) ?? []) {
            if (action.action === 'add') {
                const tally = { ...(clone(action.tally) as OpenMCTally), id: afterTallies.length + 1 };
                afterTallies.push(tally);
                changes.push({ path: `tallies.${tally.id}`, label: `Tally ${tally.id}`, kind: 'add' });
            }
        }
        after = afterTallies;
    }

    const effectiveChanges = harness.noChangeScopes.has(scope) ? [] : changes;
    const proposal = harness.proposalService.create({
        scope,
        summary,
        changes: effectiveChanges,
        before,
        after: harness.noChangeScopes.has(scope) ? before : after
    });
    return {
        ok: true,
        changeSet: {
            id: proposal.id,
            title: `${scope} change`,
            summary,
            changes: effectiveChanges,
            applyCapability: `nuke.openmc.apply${scope[0].toUpperCase()}${scope.slice(1)}`
        }
    };
}

/** Build a fake write capability that applies the proposal's after snapshot. */
function fakeApply(harness: Omit<Harness, 'preview' | 'apply'>, scope: OpenMCChangeScope, capabilityId: string): NukeCapability {
    return {
        id: capabilityId,
        title: `Apply ${scope}`,
        description: `Apply ${scope} for the test.`,
        category: ['Test'],
        inputSchema: { type: 'object', properties: {} },
        risk: 'write',
        requiresConfirmation: true,
        undoable: true,
        invoke: async (input): Promise<NukeCapabilityResult> => {
            const record = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
            const proposalId = typeof record.proposalId === 'string' ? record.proposalId : '';
            const proposal = harness.proposalService.get(proposalId);
            if (!proposal) {
                return { ok: false, message: `The ${scope} preview is missing.` };
            }
            if (harness.failScope === scope) {
                return { ok: false, message: `The ${scope} apply failed.` };
            }
            harness.appliedScopes.push(scope);
            const before = clone(proposal.before);
            if (scope === 'settings') {
                harness.stateManager.state.settings = clone(proposal.after) as OpenMCState['settings'];
            } else if (scope === 'sources') {
                harness.stateManager.state.settings = {
                    ...harness.stateManager.state.settings,
                    sources: clone(proposal.after) as OpenMCSource[]
                };
            } else if (scope === 'materials') {
                harness.stateManager.state.materials = clone(proposal.after) as OpenMCMaterial[];
            } else {
                harness.stateManager.state.tallies = clone(proposal.after) as OpenMCTally[];
            }
            harness.proposalService.remove(proposal.id);
            const undoToken = harness.undoService.register({
                title: `Undo ${scope}`,
                undo: async () => {
                    if (scope === 'settings') {
                        harness.stateManager.state.settings = clone(before) as OpenMCState['settings'];
                    } else if (scope === 'sources') {
                        harness.stateManager.state.settings = {
                            ...harness.stateManager.state.settings,
                            sources: clone(before) as OpenMCSource[]
                        };
                    } else if (scope === 'materials') {
                        harness.stateManager.state.materials = clone(before) as OpenMCMaterial[];
                    } else {
                        harness.stateManager.state.tallies = clone(before) as OpenMCTally[];
                    }
                    return { ok: true, message: `${scope} undone.` };
                }
            });
            return {
                ok: true,
                changeSet: { id: proposal.id, title: `${scope} change`, summary: proposal.summary, changes: proposal.changes },
                undoToken
            };
        }
    };
}

function createHarness(): Harness {
    const stateManager = new FakeStateManager(buildState());
    const proposalService = new OpenMCChangeProposalService();
    const backend = new FakeBackend();
    const undoService = new FakeUndoService();
    const registry = new TestRegistry();
    const planService = new NukePlanServiceImpl(registry, undoService, new NukeChangeHistoryImpl());
    const requests: Array<{ capability: string; input: unknown }> = [];
    const appliedScopes: OpenMCChangeScope[] = [];
    const partial = {
        stateManager,
        proposalService,
        backend,
        undoService,
        registry,
        planService,
        requests,
        appliedScopes,
        noChangeScopes: new Set<OpenMCChangeScope>(),
        failScope: undefined as OpenMCChangeScope | undefined
    };
    const harness = partial as Harness;

    const setup = new OpenMCSetupPlanCapabilities(
        stateManager as unknown as OpenMCStateManager,
        backend as unknown as OpenMCStudioBackendService,
        proposalService,
        () => planService
    );
    setup.registerCapabilities(registry);
    harness.preview = registry.get(PREVIEW_SETUP_PLAN_CAPABILITY_ID)!;
    harness.apply = registry.get(APPLY_SETUP_PLAN_CAPABILITY_ID)!;

    const scopes: Array<{ scope: OpenMCChangeScope; previewId: string; applyId: string }> = [
        { scope: 'settings', previewId: 'nuke.openmc.previewSettings', applyId: 'nuke.openmc.applySettings' },
        { scope: 'sources', previewId: 'nuke.openmc.previewSourceChange', applyId: 'nuke.openmc.applySourceChange' },
        { scope: 'materials', previewId: 'nuke.openmc.previewMaterialChange', applyId: 'nuke.openmc.applyMaterialChange' },
        { scope: 'tallies', previewId: 'nuke.openmc.previewTallyChange', applyId: 'nuke.openmc.applyTallyChange' }
    ];
    for (const { scope, previewId, applyId } of scopes) {
        registry.register({
            id: previewId,
            title: `Preview ${scope}`,
            description: `Preview ${scope} for the test.`,
            category: ['Test'],
            inputSchema: { type: 'object', properties: {} },
            risk: 'read',
            when: () => true,
            invoke: async (input): Promise<NukeCapabilityResult> => {
                requests.push({ capability: previewId, input: clone(input) });
                return fakePreview(harness, scope, input);
            }
        });
        registry.register(fakeApply(harness, scope, applyId));
    }
    return harness;
}

const CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeOpenmcProject: '/workspace/pincell.nuke-openmc'
};

const MATERIALS = {
    actions: [
        {
            action: 'add',
            material: {
                name: 'Steel',
                density: 7.87,
                densityUnit: 'g/cm3',
                nuclides: [{ name: 'Fe56', fraction: 1, fractionType: 'ao' }],
                thermalScattering: []
            }
        }
    ]
};

const TALLY = {
    actions: [{ action: 'add', tally: { name: 'Flux', scores: ['flux'], filters: [] } }]
};

describe('OpenMC setup plan preview', () => {
    it('builds one step per scope with the scoped preview inputs', async () => {
        const harness = createHarness();
        const result = await harness.preview.invoke(
            {
                materials: { ...MATERIALS, summary: 'Add steel' },
                settings: { changes: [{ path: 'run.batches', value: 300 }] }
            },
            CONTEXT
        );

        expect(result.ok).toBe(true);
        const data = result.data as { planId: string; steps: Array<Record<string, unknown>>; validation: { valid: boolean } };
        const plan = harness.planService.get(data.planId)!;
        expect(plan.title).toBe('OpenMC setup plan');
        expect(plan.summary).toBe('Update settings, materials.');
        expect(plan.steps.map((step) => step.id)).toEqual(['settings', 'materials']);
        expect(plan.steps[0].previewInput).toEqual({ changes: [{ path: 'run.batches', value: 300 }] });
        expect(plan.steps[1].previewInput).toEqual({
            actions: MATERIALS.actions,
            summary: 'Add steel'
        });
        expect(data.steps.map((step) => step.changeCount)).toEqual([1, 1]);
        expect(data.validation.valid).toBe(true);
    });

    it('rejects empty, unsupported, duplicate, and unknown sections', async () => {
        const harness = createHarness();
        const cases: Array<{ input: unknown; message: RegExp }> = [
            { input: {}, message: /at least one of materials/ },
            { input: { geometry: { actions: [] } }, message: /CSG geometry/ },
            { input: { dagmc: { actions: [] } }, message: /DAGMC/ },
            { input: { materials: { actions: [] } }, message: /non-empty actions/ },
            { input: { settings: { changes: [] } }, message: /non-empty changes/ },
            {
                input: { materials: { actions: MATERIALS.actions, changes: [{ path: 'run.batches', value: 300 }] } },
                message: /takes actions, not changes/
            },
            { input: { mystery: { actions: MATERIALS.actions } }, message: /Unknown setup plan field/ },
            { input: { title: 5, materials: MATERIALS }, message: /title must be a string/ }
        ];
        for (const entry of cases) {
            const result = await harness.preview.invoke(entry.input, CONTEXT);
            expect(result.ok, JSON.stringify(entry.input)).toBe(false);
            expect(result.message).toMatch(entry.message);
        }
        expect(harness.planService.list()).toHaveLength(0);
        expect(harness.proposalService.all()).toHaveLength(0);
    });

    it('returns the merged change set and keeps the per-scope proposals without writing state', async () => {
        const harness = createHarness();
        const before = clone(harness.stateManager.state);
        const result = await harness.preview.invoke(
            {
                title: 'Build a fixed-source model',
                summary: 'Add steel, a flux tally, and a source.',
                settings: { changes: [{ path: 'run.batches', value: 300 }] },
                materials: MATERIALS,
                tallies: TALLY,
                sources: {
                    actions: [
                        {
                            action: 'add',
                            source: {
                                spatial: { type: 'point', origin: [0, 0, 0] },
                                energy: { type: 'discrete', energies: [14.1e6], probabilities: [1] }
                            }
                        }
                    ]
                }
            },
            CONTEXT
        );

        expect(result.ok).toBe(true);
        const data = result.data as { planId: string };
        expect(result.changeSet?.id).toBe(data.planId);
        expect(result.changeSet?.applyCapability).toBe(APPLY_SETUP_PLAN_CAPABILITY_ID);
        expect(result.changeSet?.changes).toHaveLength(4);
        expect(result.plan).toMatchObject({ id: data.planId, title: 'Build a fixed-source model', stepCount: 4 });
        expect(harness.proposalService.all()).toHaveLength(4);
        expect(harness.stateManager.state).toEqual(before);
        expect(harness.backend.validateState).toHaveBeenCalledTimes(2);
    });

    it('warns instead of inventing changes for a step that previewed none', async () => {
        const harness = createHarness();
        harness.noChangeScopes.add('tallies');
        const result = await harness.preview.invoke(
            { settings: { changes: [{ path: 'run.batches', value: 300 }] }, tallies: TALLY },
            CONTEXT
        );

        expect(result.ok).toBe(true);
        expect(result.warnings?.some((warning) => /OpenMC tallies.*previewed no changes/.test(warning))).toBe(true);
        expect(result.changeSet?.changes).toHaveLength(1);
    });

    it('cancels and cleans up when the full candidate introduces a validation error', async () => {
        const harness = createHarness();
        const before = clone(harness.stateManager.state);
        const result = await harness.preview.invoke(
            {
                settings: { changes: [{ path: 'run.batches', value: 300 }] },
                materials: {
                    actions: [{ action: 'add', material: { ...MATERIALS.actions[0].material, name: 'Bad' } }]
                }
            },
            CONTEXT
        );

        expect(result.ok).toBe(false);
        expect(result.message).toMatch(/introduce 1 validation error/);
        expect((result.data as { findings: ValidationIssue[] }).findings[0].message).toBe('Bad material name.');
        const plans = harness.planService.list();
        expect(plans).toHaveLength(1);
        expect(plans[0].status).toBe('cancelled');
        expect(harness.proposalService.all()).toHaveLength(0);
        expect(harness.stateManager.state).toEqual(before);
    });

    it('accepts a candidate that only carries pre-existing validation errors with a warning', async () => {
        const harness = createHarness();
        harness.backend.alwaysInvalid = true;
        const result = await harness.preview.invoke({ settings: { changes: [{ path: 'run.batches', value: 300 }] } }, CONTEXT);

        expect(result.ok).toBe(true);
        expect(result.warnings?.some((warning) => /pre-existing validation error/.test(warning))).toBe(true);
    });
});

describe('OpenMC setup plan apply', () => {
    it('applies every step in order and registers one working plan-level undo', async () => {
        const harness = createHarness();
        const original = clone(harness.stateManager.state);
        const preview = await harness.preview.invoke(
            {
                settings: { changes: [{ path: 'run.batches', value: 300 }] },
                sources: {
                    actions: [
                        {
                            action: 'add',
                            source: {
                                spatial: { type: 'point', origin: [0, 0, 0] },
                                energy: { type: 'discrete', energies: [14.1e6], probabilities: [1] }
                            }
                        }
                    ]
                },
                materials: MATERIALS,
                tallies: TALLY
            },
            CONTEXT
        );
        const planId = (preview.data as { planId: string }).planId;

        const result = await harness.apply.invoke({ planId }, CONTEXT);

        expect(result.ok).toBe(true);
        expect(harness.appliedScopes).toEqual(['settings', 'sources', 'materials', 'tallies']);
        expect(headers(result)).toMatchObject({
            appliedStepIds: ['settings', 'sources', 'materials', 'tallies'],
            rollback: 'none',
            rollbackErrors: []
        });
        expect(result.changeSet?.applyCapability).toBeUndefined();
        expect(result.changeSet?.changes).toHaveLength(4);
        expect(result.undoToken).toBeDefined();
        expect((harness.stateManager.state.settings.run as { batches?: number }).batches).toBe(300);
        expect(harness.stateManager.state.materials.some((material) => material.name === 'Steel')).toBe(true);
        expect(harness.proposalService.all()).toHaveLength(0);

        const undo = await harness.undoService.undo(result.undoToken!);
        expect(undo.ok).toBe(true);
        expect(harness.stateManager.state).toEqual(original);
    });

    it('reports a failed step and a complete rollback without claiming atomicity', async () => {
        const harness = createHarness();
        const original = clone(harness.stateManager.state);
        const preview = await harness.preview.invoke(
            {
                settings: { changes: [{ path: 'run.batches', value: 300 }] },
                sources: {
                    actions: [
                        {
                            action: 'add',
                            source: {
                                spatial: { type: 'point', origin: [0, 0, 0] },
                                energy: { type: 'discrete', energies: [14.1e6], probabilities: [1] }
                            }
                        }
                    ]
                },
                materials: MATERIALS
            },
            CONTEXT
        );
        const planId = (preview.data as { planId: string }).planId;
        harness.failScope = 'materials';

        const result = await harness.apply.invoke({ planId }, CONTEXT);

        expect(result.ok).toBe(false);
        expect(headers(result)).toMatchObject({
            appliedStepIds: ['settings', 'sources'],
            failedStepId: 'materials',
            rollback: 'complete'
        });
        expect(result.undoToken).toBeUndefined();
        expect(result.warnings?.some((warning) => /rollback was complete/.test(warning))).toBe(true);
        expect(result.warnings?.some((warning) => /review the project/.test(warning))).toBe(true);
        expect(harness.stateManager.state).toEqual(original);
    });

    it('rejects an expired or cancelled plan before writing', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
        const harness = createHarness();
        const preview = await harness.preview.invoke({ settings: { changes: [{ path: 'run.batches', value: 300 }] } }, CONTEXT);
        const planId = (preview.data as { planId: string }).planId;

        harness.planService.cancel(planId);
        const cancelled = await harness.apply.invoke({ planId }, CONTEXT);
        expect(cancelled.ok).toBe(false);
        expect(cancelled.message).toMatch(/cancelled/);

        const second = await harness.preview.invoke({ settings: { changes: [{ path: 'run.batches', value: 400 }] } }, CONTEXT);
        vi.setSystemTime(new Date('2026-01-01T00:11:00.000Z'));
        const expired = await harness.apply.invoke({ planId: (second.data as { planId: string }).planId }, CONTEXT);
        expect(expired.ok).toBe(false);
        expect(expired.message).toMatch(/expired/);

        const missing = await harness.apply.invoke({ planId: 'missing' }, CONTEXT);
        expect(missing.ok).toBe(false);
        expect(missing.message).toMatch(/missing or has expired/);
        expect(harness.appliedScopes).toEqual([]);
        expect(harness.stateManager.state).toEqual(buildState());
    });

    it('rejects a changed workspace or active project through the plan context snapshot', async () => {
        const harness = createHarness();
        const preview = await harness.preview.invoke({ settings: { changes: [{ path: 'run.batches', value: 300 }] } }, CONTEXT);
        const planId = (preview.data as { planId: string }).planId;

        const result = await harness.apply.invoke({ planId }, { ...CONTEXT, activeOpenmcProject: '/workspace/other.nuke-openmc' });

        expect(result.ok).toBe(false);
        expect(result.message).toMatch(/changed since this plan was previewed/);
        expect(harness.appliedScopes).toEqual([]);
    });

    it('rejects drift between the preview and current state before writing', async () => {
        const harness = createHarness();
        const preview = await harness.preview.invoke({ materials: MATERIALS }, CONTEXT);
        const planId = (preview.data as { planId: string }).planId;
        harness.stateManager.state.materials[0].density = 2;

        const result = await harness.apply.invoke({ planId }, CONTEXT);

        expect(result.ok).toBe(false);
        expect(result.message).toMatch(/Materials changed since the setup preview/);
        expect(harness.appliedScopes).toEqual([]);
    });

    it('keeps the apply capability confirmed, undoable, and out of MCP-style flags', () => {
        const harness = createHarness();
        expect(harness.preview.risk).toBe('read');
        expect(harness.preview.annotations?.readOnlyHint).toBe(true);
        expect(harness.apply.risk).toBe('write');
        expect(harness.apply.requiresConfirmation).toBe(true);
        expect(harness.apply.undoable).toBe(true);
        expect(harness.apply.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false
        });
        expect(harness.apply.tags).toBeUndefined();
    });
});

/** Read the apply data envelope. */
function headers(result: NukeCapabilityResult): Record<string, unknown> {
    return result.data as Record<string, unknown>;
}
