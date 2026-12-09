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

import { describe, expect, it, vi } from 'vitest';
import { Event } from '@theia/core/lib/common/event';
import type { NukeUndoEntry, NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { createDefaultOpenFOAMState } from '../../common/openfoam-state-schema';
import type { OpenFOAMCaseState } from '../../common/openfoam-state-schema';
import type { FfnEnvironmentStatus, FfnTemplateDescriptor } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMStateManager } from '../openfoam-state-manager';
import type { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';
import { OpenFOAMToolchainStatusService } from '../openfoam-toolchain-status';
import {
    OPENFOAM_APPLY_TEMPLATE_PARAMETERS_CAPABILITY,
    OPENFOAM_CREATE_PROJECT_CAPABILITY,
    OPENFOAM_TEMPLATE_PROPOSAL_TTL_MS,
    OpenFOAMCapabilities
} from './openfoam-capabilities';
import { OpenFOAMUiContextService } from './openfoam-ui-context-service';

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: Symbol('FileService') }));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: Symbol('WorkspaceService') }));
vi.mock('../widgets/openfoam-new-project-dialog', () => ({ fallbackBuildableTemplates: () => [] }));

const TEMPLATES: readonly FfnTemplateDescriptor[] = [
    {
        id: 'slab-1d-1g',
        name: 'Guided 1D reactor slab',
        kind: 'guided',
        description: 'One-group neutron diffusion in a 1D slab.',
        buildable: true,
        solver: 'GeN-Foam',
        parameters: [
            { key: 'endTime', label: 'End time', kind: 'number', unit: 's', defaultValue: 1, min: 0.001 },
            { key: 'processes', label: 'MPI processes', kind: 'integer', defaultValue: 1, min: 1 },
            { key: 'transient', label: 'Transient', kind: 'boolean', defaultValue: true }
        ]
    },
    {
        id: '2d-fftf',
        name: '2D FFTF core',
        kind: 'reactor',
        description: 'Reduced 2D FFTF wedge core.',
        buildable: true,
        solver: 'GeN-Foam',
        parameters: [{ key: 'power', label: 'Power', kind: 'number', unit: 'W', defaultValue: 1000000, min: 1 }]
    },
    {
        id: 'generic-pwr',
        name: 'Generic PWR fuel rod',
        kind: 'fuel',
        description: '2D r-z PWR fuel rod for OFFBEAT.',
        buildable: true,
        solver: 'OFFBEAT',
        parameters: [
            {
                key: 'powerHistory',
                label: 'Power history',
                kind: 'select',
                defaultValue: 'constant',
                options: [
                    { value: 'constant', label: 'Constant' },
                    { value: 'ramp', label: 'Ramp' }
                ]
            },
            { key: 'endTime', label: 'End time', kind: 'number', unit: 'h', defaultValue: 100, min: 0.001 }
        ]
    },
    {
        id: '3d-small-esfr',
        name: '3D small ESFR',
        kind: 'reactor',
        description: 'Reference-only ESFR tutorial.',
        buildable: false,
        solver: 'GeN-Foam'
    }
];

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

type StateWithTemplateParameters = OpenFOAMCaseState & {
    metadata: OpenFOAMCaseState['metadata'] & { templateParameters?: Record<string, unknown> };
};

function templateParametersOf(state: OpenFOAMCaseState): Record<string, unknown> | undefined {
    return (state as StateWithTemplateParameters).metadata.templateParameters;
}

function setTemplateParameters(state: OpenFOAMCaseState, values: Record<string, unknown>): void {
    (state as StateWithTemplateParameters).metadata.templateParameters = values;
}

function fakeStateManager(
    initial?: OpenFOAMCaseState,
    projectPath?: string,
    hasProject = true
): {
    manager: OpenFOAMStateManager;
    getState(): OpenFOAMCaseState;
    setState(state: OpenFOAMCaseState): void;
    getPath(): string | undefined;
    setDirty(dirty: boolean): void;
    isDirty(): boolean;
    hasProject(): boolean;
} {
    let state = clone(initial ?? createDefaultOpenFOAMState());
    let path = projectPath;
    let dirty = false;
    let active = hasProject;
    const manager = {
        get hasProject() {
            return active;
        },
        get projectPath() {
            return path;
        },
        get dirty() {
            return dirty;
        },
        get state() {
            return state;
        },
        getState: () => clone(state),
        setState: (next: OpenFOAMCaseState, markDirty = true) => {
            state = clone(next);
            state.metadata.modified = new Date().toISOString();
            if (markDirty) {
                dirty = true;
            }
        },
        startProject: (next: OpenFOAMCaseState) => {
            state = clone(next);
            state.metadata.modified = new Date().toISOString();
            active = true;
            path = undefined;
            dirty = true;
        },
        deactivateProject: () => {
            active = false;
            path = undefined;
            dirty = false;
        },
        setProjectPath: (nextPath: string) => {
            path = nextPath;
        },
        markDirty: () => {
            dirty = true;
        },
        markClean: () => {
            dirty = false;
        }
    } as unknown as OpenFOAMStateManager;
    return {
        manager,
        getState: () => clone(state),
        setState: (next) => {
            state = clone(next);
        },
        getPath: () => path,
        setDirty: (next) => {
            dirty = next;
        },
        isDirty: () => dirty,
        hasProject: () => active
    };
}

function fakeFrontend(templates: readonly FfnTemplateDescriptor[] | Error): OpenFOAMFrontendService {
    return {
        listTutorials: async () => {
            if (templates instanceof Error) {
                throw templates;
            }
            return { success: true, templates: [...templates], findings: [] };
        }
    } as unknown as OpenFOAMFrontendService;
}

function fakeUndoService(): {
    service: NukeUndoService;
    undo(token: string): Promise<Awaited<ReturnType<NukeUndoEntry['undo']>>>;
} {
    const entries = new Map<string, NukeUndoEntry>();
    let counter = 0;
    return {
        service: {
            register: (entry) => {
                counter += 1;
                const token = `undo-${counter}`;
                entries.set(token, entry);
                return token;
            },
            has: (token) => entries.has(token),
            undo: async (token) => {
                const entry = entries.get(token);
                if (entry === undefined) {
                    return { ok: false, message: 'unknown' };
                }
                const result = await entry.undo();
                if (result.ok) {
                    entries.delete(token);
                }
                return result;
            },
            onDidChange: Event.None
        },
        undo: async (token) => {
            const entry = entries.get(token);
            if (entry === undefined) {
                return { ok: false, message: 'unknown' };
            }
            const result = await entry.undo();
            if (result.ok) {
                entries.delete(token);
            }
            return result;
        }
    };
}

function environmentStatus(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: true,
        ffnAvailable: true,
        openfoamAvailable: true,
        solverAvailable: true,
        mpiAvailable: true,
        missing: [],
        findings: [],
        ...overrides
    };
}

function createHarness(
    options: {
        state?: OpenFOAMCaseState;
        path?: string;
        hasProject?: boolean;
        templates?: readonly FfnTemplateDescriptor[] | Error;
        toolchain?: OpenFOAMToolchainStatusService;
    } = {}
): {
    capabilities: OpenFOAMCapabilities;
    state: ReturnType<typeof fakeStateManager>;
    uiContext: OpenFOAMUiContextService;
    toolchain: OpenFOAMToolchainStatusService;
    undo: ReturnType<typeof fakeUndoService>;
} {
    const state = fakeStateManager(options.state, options.path, options.hasProject);
    const uiContext = new OpenFOAMUiContextService();
    const toolchain = options.toolchain ?? new OpenFOAMToolchainStatusService();
    const undo = fakeUndoService();
    const capabilities = new OpenFOAMCapabilities(
        state.manager,
        fakeFrontend(options.templates ?? TEMPLATES),
        toolchain,
        uiContext,
        undo.service
    );
    return { capabilities, state, uiContext, toolchain, undo };
}

describe('OpenFOAMCapabilities', () => {
    it('summarizes the active case without cross-section vectors or raw files', async () => {
        const harness = createHarness({ path: '/workspace/cases/slab.nuke-openfoam' });
        harness.toolchain.publish(environmentStatus({ ready: false, missing: ['GeN-Foam'] }));
        harness.uiContext.publish({ dashboardVisible: true, activeTab: { id: 'case', label: 'Case' }, runState: 'idle' });

        const result = await harness.capabilities.summarizeCase();
        expect(result.ok).toBe(true);
        const data = result.data as {
            templateId: string;
            projectPath: string;
            solver: string;
            mesh: { cells: number };
            nuclearData: { zoneNames: string[]; energyGroupCounts: number[]; delayedGroupCounts: number[] };
            environment: { ready: boolean; missing: string[] };
            currentTab: { id: string };
        };
        expect(data.templateId).toBe('slab-1d-1g');
        expect(data.projectPath).toBe('/workspace/cases/slab.nuke-openfoam');
        expect(data.solver).toBe('GeN-Foam');
        expect(data.mesh.cells).toBe(150);
        expect(data.nuclearData.zoneNames).toEqual(['zone0']);
        expect(data.nuclearData.energyGroupCounts).toEqual([1]);
        expect(data.nuclearData.delayedGroupCounts).toEqual([6]);
        expect(data.environment).toEqual({ checked: true, ready: false, missing: ['GeN-Foam'] });
        expect(data.currentTab).toEqual({ id: 'case', label: 'Case' });
        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain('removalXS');
        expect(serialized).not.toContain('nuFissionXS');
        expect(serialized).not.toContain('scatteringMatrixP0');
        expect(serialized).not.toContain('diffusionCoefficient');
        expect(serialized).not.toContain('.py');
        expect(serialized).not.toContain('bash');
        harness.uiContext.dispose();
    });

    it('validates the state and the recorded template parameter values', async () => {
        const state = createDefaultOpenFOAMState('slab-1d-1g');
        state.run.endTime = -1;
        setTemplateParameters(state, { endTime: -2 });
        const harness = createHarness({ state });

        const result = await harness.capabilities.validateCase();
        expect(result.ok).toBe(true);
        const data = result.data as { valid: boolean; findings: { code: string; path?: string }[]; counts: { errors: number } };
        expect(data.valid).toBe(false);
        expect(data.counts.errors).toBeGreaterThan(0);
        expect(data.findings.some((entry) => entry.code === 'openfoam.invalid-run-end-time')).toBe(true);
        expect(data.findings.some((entry) => entry.code === 'openfoam.invalid-template-parameter')).toBe(true);
        harness.uiContext.dispose();
    });

    it('reports the last environment probe without starting one', async () => {
        const toolchain = new OpenFOAMToolchainStatusService();
        const harness = createHarness({ toolchain });
        expect((await harness.capabilities.getEnvironmentStatus()).data).toMatchObject({ checked: false, ready: false });

        toolchain.publish(
            environmentStatus({
                ready: false,
                success: true,
                missing: ['foamForNuclear'],
                findings: [{ severity: 'error', code: 'openfoam.missing-ffn', message: 'foamForNuclear is missing.' }]
            })
        );
        const result = await harness.capabilities.getEnvironmentStatus();
        expect(result.ok).toBe(true);
        expect(result.data).toMatchObject({
            checked: true,
            ready: false,
            success: true,
            missing: ['foamForNuclear']
        });
        expect((result.data as { findings: { code: string }[] }).findings[0].code).toBe('openfoam.missing-ffn');
        harness.uiContext.dispose();
    });

    it('reports run status from the bounded UI context and explains a failed log', async () => {
        const harness = createHarness();
        const idle = await harness.capabilities.getRunStatus();
        expect(idle.data).toMatchObject({ runState: 'idle', checked: false });
        expect(idle.message).toContain('No OpenFOAM run');

        harness.uiContext.publish({
            dashboardVisible: true,
            runState: 'failed',
            run: {
                status: 'failed',
                phase: 'running',
                keff: 1.01,
                power: 2.5e6,
                residualCount: 3,
                logTail: 'FOAM FATAL ERROR: bounding failed'
            }
        });
        const status = await harness.capabilities.getRunStatus();
        expect(status.data).toMatchObject({
            runState: 'failed',
            checked: true,
            phase: 'running',
            keff: 1.01,
            power: 2.5e6,
            residualCount: 3
        });
        const explained = await harness.capabilities.explainRun();
        const findings = (explained.data as { findings: { code: string }[] }).findings;
        expect(findings.map((entry) => entry.code)).toEqual(
            expect.arrayContaining(['openfoam.run-failed', 'openfoam.log-fatal-error', 'openfoam.log-divergence'])
        );
        const diagnosed = await harness.capabilities.diagnoseRun();
        expect((diagnosed.data as { checks: { id: string }[] }).checks.map((check) => check.id)).toEqual([
            'environment',
            'project',
            'run',
            'log'
        ]);
        harness.uiContext.dispose();
    });

    it('previews, applies, and undoes a template parameter edit', async () => {
        const harness = createHarness({ path: '/workspace/cases/slab.nuke-openfoam' });
        harness.state.setDirty(false);
        const reset = vi.fn();
        const subscription = harness.uiContext.onSessionReset(reset);

        const preview = await harness.capabilities.previewTemplateParameters({ parameters: { endTime: 2.5 } });
        expect(preview.ok).toBe(true);
        expect(preview.changeSet?.applyCapability).toBe(OPENFOAM_APPLY_TEMPLATE_PARAMETERS_CAPABILITY);
        expect(preview.changeSet?.changes).toEqual([
            {
                path: 'metadata.templateParameters.endTime',
                label: 'End time',
                kind: 'update',
                before: '1',
                after: '2.5'
            }
        ]);
        expect(preview.handle).toBe(preview.changeSet?.id);

        const proposalId = preview.handle as string;
        const applied = await harness.capabilities.applyTemplateParameters({ proposalId });
        expect(applied.ok).toBe(true);
        expect(applied.undoToken).toBeDefined();
        expect(templateParametersOf(harness.state.getState())).toEqual({ endTime: 2.5, processes: 1, transient: true });
        expect(harness.state.isDirty()).toBe(true);
        expect(reset).toHaveBeenCalledTimes(1);

        const undone = await harness.undo.undo(applied.undoToken as string);
        expect(undone.ok).toBe(true);
        expect(templateParametersOf(harness.state.getState())).toBeUndefined();
        expect(harness.state.isDirty()).toBe(false);
        expect(reset).toHaveBeenCalledTimes(2);
        subscription.dispose();
        harness.uiContext.dispose();
    });

    it('rejects a stale or missing parameter preview', async () => {
        const harness = createHarness();
        const preview = await harness.capabilities.previewTemplateParameters({ parameters: { endTime: 2 } });
        const changed = createDefaultOpenFOAMState('slab-1d-1g');
        changed.metadata.description = 'Changed elsewhere';
        harness.state.setState(changed);

        const stale = await harness.capabilities.applyTemplateParameters({ proposalId: preview.handle });
        expect(stale.ok).toBe(false);
        expect((stale.data as { code: string }).code).toBe('openfoam.stale-parameter-preview');

        const missing = await harness.capabilities.applyTemplateParameters({ proposalId: 'missing' });
        expect(missing.ok).toBe(false);
        expect((missing.data as { code: string }).code).toBe('openfoam.missing-parameter-preview');
        harness.uiContext.dispose();
    });

    it('expires parameter proposals after the bounded TTL', async () => {
        class TestCapabilities extends OpenFOAMCapabilities {
            public clock = 1_000;
            protected now(): number {
                return this.clock;
            }
        }
        const state = fakeStateManager(createDefaultOpenFOAMState(), '/workspace/cases/slab.nuke-openfoam');
        const uiContext = new OpenFOAMUiContextService();
        const undo = fakeUndoService();
        const capabilities = new TestCapabilities(
            state.manager,
            fakeFrontend(TEMPLATES),
            new OpenFOAMToolchainStatusService(),
            uiContext,
            undo.service
        );
        const preview = await capabilities.previewTemplateParameters({ parameters: { endTime: 2 } });
        expect(preview.ok).toBe(true);

        capabilities.clock += OPENFOAM_TEMPLATE_PROPOSAL_TTL_MS;
        const stale = await capabilities.applyTemplateParameters({ proposalId: preview.handle });
        expect(stale.ok).toBe(false);
        expect((stale.data as { code: string }).code).toBe('openfoam.missing-parameter-preview');
        uiContext.dispose();
    });

    it('rejects unknown template parameters and invalid values', async () => {
        const harness = createHarness();
        const unknown = await harness.capabilities.previewTemplateParameters({ parameters: { notAParameter: 1 } });
        expect(unknown.ok).toBe(false);
        expect((unknown.data as { findings: { code: string }[] }).findings[0].code).toBe('openfoam.unknown-template-parameter');

        const invalid = await harness.capabilities.previewTemplateParameters({ parameters: { endTime: 0 } });
        expect(invalid.ok).toBe(false);
        expect((invalid.data as { findings: { code: string }[] }).findings[0].code).toBe('openfoam.invalid-template-parameter');
        harness.uiContext.dispose();
    });

    it('falls back to built-in templates only when the catalog is unavailable', async () => {
        const harness = createHarness({ templates: new Error('backend offline') });
        const preview = await harness.capabilities.previewTemplateParameters({ parameters: { endTime: 2 } });
        expect(preview.ok).toBe(false);
        expect((preview.data as { findings: { code: string }[] }).findings[0].code).toBe('openfoam.template-catalog-unavailable');

        const created = await harness.capabilities.createProject({ templateId: 'slab-1d-1g', name: 'Offline slab' });
        expect(created.ok).toBe(true);
        expect(harness.state.getState().metadata.name).toBe('Offline slab');
        harness.uiContext.dispose();
    });

    it('creates an unsaved project and restores the previous project on undo', async () => {
        const previous = createDefaultOpenFOAMState('slab-1d-1g');
        previous.metadata.name = 'Previous project';
        const harness = createHarness({ state: previous, path: '/workspace/cases/previous.nuke-openfoam' });
        harness.state.setDirty(false);
        const reset = vi.fn();
        const subscription = harness.uiContext.onSessionReset(reset);

        const result = await harness.capabilities.createProject({
            templateId: 'generic-pwr',
            name: 'PWR rod',
            parameters: { powerHistory: 'ramp', endTime: 200 }
        });
        expect(result.ok).toBe(true);
        const state = harness.state.getState();
        expect(state.templateId).toBe('generic-pwr');
        expect(state.solver).toBe('OFFBEAT');
        expect(state.metadata.name).toBe('PWR rod');
        expect(state.metadata.description).toContain('PWR fuel rod');
        expect(templateParametersOf(state)).toEqual({ powerHistory: 'ramp', endTime: 200 });
        expect(harness.state.getPath()).toBeUndefined();
        expect(harness.state.isDirty()).toBe(true);
        expect(reset).toHaveBeenCalledTimes(1);

        const undone = await harness.undo.undo(result.undoToken as string);
        expect(undone.ok).toBe(true);
        expect(harness.state.getState().metadata.name).toBe('Previous project');
        expect(harness.state.getPath()).toBe('/workspace/cases/previous.nuke-openfoam');
        expect(harness.state.isDirty()).toBe(false);
        expect(reset).toHaveBeenCalledTimes(2);
        subscription.dispose();
        harness.uiContext.dispose();
    });

    it('returns to the landing state when undoing a project created from no project', async () => {
        const harness = createHarness({ hasProject: false });
        const reset = vi.fn();
        const subscription = harness.uiContext.onSessionReset(reset);

        const result = await harness.capabilities.createProject({ templateId: 'slab-1d-1g', name: 'From landing' });
        expect(result.ok).toBe(true);
        expect(harness.state.hasProject()).toBe(true);
        expect(harness.state.isDirty()).toBe(true);

        const undone = await harness.undo.undo(result.undoToken as string);
        expect(undone.ok).toBe(true);
        expect(harness.state.hasProject()).toBe(false);
        expect(harness.state.getPath()).toBeUndefined();
        expect(harness.state.isDirty()).toBe(false);
        expect(reset).toHaveBeenCalledTimes(2);
        subscription.dispose();
        harness.uiContext.dispose();
    });

    it('rejects reference-only and unknown templates for project creation', async () => {
        const harness = createHarness();
        const reference = await harness.capabilities.createProject({ templateId: '3d-small-esfr', name: 'ESFR' });
        expect(reference.ok).toBe(false);
        expect((reference.data as { findings: { code: string }[] }).findings[0].code).toBe('openfoam.template-reference-only');

        const unknown = await harness.capabilities.createProject({ templateId: 'unknown-template', name: 'Unknown' });
        expect(unknown.ok).toBe(false);
        expect((unknown.data as { findings: { code: string }[] }).findings[0].code).toBe('openfoam.unknown-template');
        harness.uiContext.dispose();
    });

    it('never throws and never exposes raw file or shell controls', async () => {
        const state = fakeStateManager(createDefaultOpenFOAMState(), '/workspace/cases/slab.nuke-openfoam');
        const manager = state.manager as unknown as { getState(): OpenFOAMCaseState };
        manager.getState = () => {
            throw new Error('state unavailable');
        };
        const capabilities = new OpenFOAMCapabilities(
            state.manager,
            fakeFrontend(TEMPLATES),
            new OpenFOAMToolchainStatusService(),
            new OpenFOAMUiContextService(),
            fakeUndoService().service
        );
        const register = vi.fn();
        capabilities.registerCapabilities({ register } as never);
        const registered = register.mock.calls.map((call) => call[0]);
        const summarize = registered.find((capability) => capability.id === 'nuke.openfoam.summarizeCase');
        const previewCapability = registered.find((capability) => capability.id === 'nuke.openfoam.previewTemplateParameters');
        await expect(summarize.invoke({})).resolves.toMatchObject({ ok: false });
        await expect(previewCapability.invoke({ parameters: { endTime: 2 } })).resolves.toMatchObject({ ok: false });

        const harness = createHarness();
        const preview = await harness.capabilities.previewTemplateParameters({ parameters: { endTime: 2 } });
        const serialized = JSON.stringify(preview);
        expect(serialized).not.toContain('systemCall');
        expect(serialized).not.toContain('bashrc');
        expect(serialized).not.toContain('dictionary');
        expect(serialized).toContain('metadata.templateParameters.endTime');
        harness.uiContext.dispose();
    });

    it('registers every capability with the dashboard gate and confirmation contract', () => {
        const harness = createHarness();
        const register = vi.fn();
        harness.capabilities.registerCapabilities({ register } as never);

        const capabilities = register.mock.calls.map((call) => call[0]);
        expect(capabilities).toHaveLength(9);
        for (const capability of capabilities) {
            expect(capability.id.startsWith('nuke.openfoam.')).toBe(true);
            expect(capability.when({ workspaceRoots: [], activeExtension: 'openmc-studio' })).toBe(false);
            expect(capability.when({ workspaceRoots: [], activeExtension: 'openfoam-studio' })).toBe(true);
        }
        const apply = capabilities.find((capability) => capability.id === OPENFOAM_APPLY_TEMPLATE_PARAMETERS_CAPABILITY);
        expect(apply).toMatchObject({ risk: 'write', requiresConfirmation: true, undoable: true });
        const create = capabilities.find((capability) => capability.id === OPENFOAM_CREATE_PROJECT_CAPABILITY);
        expect(create).toMatchObject({ risk: 'write', requiresConfirmation: true, undoable: true });
        harness.uiContext.dispose();
    });
});
