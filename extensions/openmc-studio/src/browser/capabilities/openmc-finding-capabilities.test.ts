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
 * Tests OpenMC finding explanation, scoped fix previews, and confirmed applies
 * against fake services. No Theia boot, OpenMC process, or AI runtime.
 */

import { describe, expect, it, vi } from 'vitest';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { URI } from '@theia/core/lib/common/uri';

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('../openmc-state-manager', () => ({ OpenMCStateManager: class OpenMCStateManager {} }));
vi.mock('../services/openmc-environment-service', () => ({ OpenMCEnvironmentService: class OpenMCEnvironmentService {} }));
vi.mock('../widgets/simulation-dashboard/simulation-runner', () => ({ OpenMCSimulationRunner: class OpenMCSimulationRunner {} }));
vi.mock('../xml-generator/xml-generation-service', () => ({ OpenMCXMLGenerationService: class OpenMCXMLGenerationService {} }));

import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import type { NukeCoreService } from 'nuke-core/lib/common';
import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityRegistry,
    NukeCapabilityResult
} from 'nuke-core/lib/common/nuke-capability-protocol';
import type { NukeUndoEntry, NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import type {
    DAGMCInfo,
    OpenMCMaterial,
    OpenMCProjectMetadata,
    OpenMCSettings,
    OpenMCSource,
    OpenMCState,
    OpenMCTally
} from '../../common/openmc-state-schema';
import type {
    ActiveSimulationInfo,
    NukeCADImportResult,
    OpenMCStudioBackendService,
    SimulationLogResult,
    SimulationRunRequest,
    StartSimulationResponse,
    ValidationIssue,
    ValidationRequest,
    ValidationResult,
    XMLGenerationRequest,
    XMLGenerationResult
} from '../../common/openmc-studio-protocol';
import type { OpenMCStateManager } from '../openmc-state-manager';
import type { OpenMCEnvironmentService, OpenMCEnvironmentStatus } from '../services/openmc-environment-service';
import type { OpenMCSimulationRunner } from '../widgets/simulation-dashboard/simulation-runner';
import type { OpenMCXMLGenerationService } from '../xml-generator/xml-generation-service';
import { OpenMCCapabilities } from './openmc-capabilities';
import { OpenMCChangeProposalService } from './openmc-change-proposal-service';
import { OpenMCDagmcCapabilities } from './openmc-dagmc-capabilities';
import {
    APPLY_FINDING_FIX_CAPABILITY_ID,
    EXPLAIN_FINDING_CAPABILITY_ID,
    OpenMCFindingCapabilities,
    SUGGEST_FINDING_FIX_CAPABILITY_ID
} from './openmc-finding-capabilities';
import { OpenMCGeometryCapabilities } from './openmc-geometry-capabilities';
import { OpenMCMaterialCapabilities } from './openmc-material-capabilities';
import { OpenMCProjectCapabilities } from './openmc-project-capabilities';
import { OpenMCSourceCapabilities } from './openmc-source-capabilities';
import { OpenMCTallyCapabilities } from './openmc-tally-capabilities';

const WORKSPACE = '/workspace';

function validation(issues: ValidationIssue[]): ValidationResult {
    return {
        valid: !issues.some((issue) => issue.severity === 'error'),
        issues,
        summary: {
            errors: issues.filter((issue) => issue.severity === 'error').length,
            warnings: issues.filter((issue) => issue.severity === 'warning').length,
            info: issues.filter((issue) => issue.severity === 'info').length
        }
    };
}

function validResult(): ValidationResult {
    return validation([]);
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
                density: 1.0,
                densityUnit: 'g/cm3',
                nuclides: [{ name: 'H1', fraction: 2.0, fractionType: 'ao' }],
                thermalScattering: []
            }
        ],
        settings: {
            run: { mode: 'eigenvalue', particles: 1000, inactive: 10, batches: 50 },
            sources: []
        },
        tallies: [],
        meshes: []
    };
}

function buildDagmcInfo(): DAGMCInfo {
    return {
        filePath: '/workspace/model.h5m',
        fileName: 'model.h5m',
        volumeCount: 1,
        surfaceCount: 3,
        vertices: 4,
        materials: {},
        volumes: [
            {
                id: 3,
                material: '',
                numTriangles: 12,
                boundingBox: { min: [0, 0, 0], max: [1, 1, 1] }
            }
        ],
        boundingBox: { min: [0, 0, 0], max: [1, 1, 1] }
    };
}

class FakeStateManager {
    dirty = false;
    addedMaterials: OpenMCMaterial[] = [];
    settingsUpdates: Array<Partial<OpenMCSettings>> = [];
    metadataUpdates: Array<Partial<OpenMCProjectMetadata>> = [];
    protected readonly projectPathEmitter = new Emitter<string | undefined>();

    readonly onProjectPathChange = this.projectPathEmitter.event;

    constructor(
        public state: OpenMCState,
        protected projectPathValue?: string
    ) {}

    getState(): OpenMCState {
        return JSON.parse(JSON.stringify(this.state));
    }

    get isDirty(): boolean {
        return this.dirty;
    }

    get projectPath(): string | undefined {
        return this.projectPathValue;
    }

    setProjectPath(value: string | undefined): void {
        this.projectPathValue = value;
        this.projectPathEmitter.fire(value);
    }

    setState(state: OpenMCState, _dirty = false): void {
        this.state = JSON.parse(JSON.stringify(state));
    }

    getNextMaterialId(): number {
        const ids = this.state.materials.map((material) => material.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    getNextTallyId(): number {
        const ids = this.state.tallies.map((tally) => tally.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    addMaterial(material: OpenMCMaterial): void {
        this.state.materials.push(JSON.parse(JSON.stringify(material)));
        this.addedMaterials.push(material);
    }

    updateMaterial(materialId: number, updates: Partial<OpenMCMaterial>): void {
        const material = this.state.materials.find((candidate) => candidate.id === materialId);
        if (material) {
            Object.assign(material, JSON.parse(JSON.stringify(updates)));
        }
    }

    removeMaterial(materialId: number): void {
        this.state.materials = this.state.materials.filter((material) => material.id !== materialId);
    }

    updateSettings(updates: Partial<OpenMCSettings>): void {
        this.settingsUpdates.push(updates);
        this.state.settings = { ...this.state.settings, ...JSON.parse(JSON.stringify(updates)) };
    }

    updateMetadata(updates: Partial<OpenMCProjectMetadata>): void {
        this.metadataUpdates.push(updates);
        this.state.metadata = { ...this.state.metadata, ...updates };
    }

    addTally(tally: OpenMCTally): void {
        this.state.tallies.push(JSON.parse(JSON.stringify(tally)));
    }

    updateTally(tallyId: number, updates: Partial<OpenMCTally>): void {
        const tally = this.state.tallies.find((candidate) => candidate.id === tallyId);
        if (tally) {
            Object.assign(tally, JSON.parse(JSON.stringify(updates)));
        }
    }

    removeTally(tallyId: number): void {
        this.state.tallies = this.state.tallies.filter((tally) => tally.id !== tallyId);
    }
}

class FakeBackend {
    validation: ValidationResult = validResult();
    validator?: (state: OpenMCState) => ValidationResult;
    importResult: NukeCADImportResult = { success: true };
    active: ActiveSimulationInfo[] = [];
    log: SimulationLogResult = { success: true, logPath: '/workspace/logs/openmc.log', logContent: '' };
    fileCheck: { exists: boolean; size?: number; error?: string } = { exists: true };
    readonly dagmcAssignments: Array<{ filePath: string; volumeId: number; material: string }> = [];

    validateState = vi.fn(async (request: ValidationRequest): Promise<ValidationResult> =>
        this.validator ? this.validator(request.state) : this.validation
    );
    importNukeCAD = vi.fn(async (_request: unknown): Promise<NukeCADImportResult> => this.importResult);
    checkFileExists = vi.fn(async (_filePath: string): Promise<{ exists: boolean; size?: number; error?: string }> => this.fileCheck);
    getActiveSimulations = vi.fn(async (): Promise<ActiveSimulationInfo[]> => this.active);
    getSimulationLog = vi.fn(async (_processId: string): Promise<SimulationLogResult> => this.log);
    dagmcAssignMaterial = vi.fn(async (filePath: string, volumeId: number, material: string) => {
        this.dagmcAssignments.push({ filePath, volumeId, material });
        return { success: true, message: 'assigned' };
    });
}

class FakeXmlService {
    result: XMLGenerationResult = { success: true, generatedFiles: [] };
    generateXML = vi.fn(async (_request: XMLGenerationRequest): Promise<XMLGenerationResult> => this.result);
}

class FakeEnvironmentService {
    status: OpenMCEnvironmentStatus = { ready: true };
    refreshStatus = vi.fn(async (): Promise<OpenMCEnvironmentStatus> => this.status);
    isReady = vi.fn((): boolean => this.status.ready);
    getStatus = vi.fn((): OpenMCEnvironmentStatus => this.status);
}

class FakeRunner {
    response: StartSimulationResponse = { success: true, processId: 'p1' };
    runSimulation = vi.fn(async (_request: SimulationRunRequest): Promise<StartSimulationResponse> => this.response);
}

class FakeNukeCoreService {
    getCrossSectionsPath = vi.fn((): string | undefined => undefined);
}

class FakeFileService {
    readonly existingPaths = new Set<string>();
    exists = vi.fn(async (uri: URI): Promise<boolean> => this.existingPaths.has(uri.path.toString()));
}

class TestProposalService extends OpenMCChangeProposalService {
    readonly clock = { now: 1_000_000 };
    protected counter = 0;

    protected override now(): number {
        return this.clock.now;
    }

    protected override createId(): string {
        this.counter += 1;
        return `proposal-${this.counter}`;
    }
}

class FakeUndoService implements NukeUndoService {
    readonly entries = new Map<string, NukeUndoEntry>();
    readonly onDidChange = Event.None;
    protected counter = 0;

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
}

class FakeRegistry implements NukeCapabilityRegistry {
    readonly capabilities = new Map<string, NukeCapability>();
    readonly onDidChange = Event.None;
    readonly ready = Promise.resolve();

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

interface Harness {
    stateManager: FakeStateManager;
    backend: FakeBackend;
    proposalService: TestProposalService;
    undoService: FakeUndoService;
    registry: FakeRegistry;
    invoke(id: string, input: unknown, workspaceRoots?: readonly string[]): Promise<NukeCapabilityResult>;
}

function createHarness(options: { state?: OpenMCState; projectPath?: string } = {}): Harness {
    const stateManager = new FakeStateManager(options.state ?? buildState(), options.projectPath);
    const backend = new FakeBackend();
    const xmlService = new FakeXmlService();
    const environment = new FakeEnvironmentService();
    const runner = new FakeRunner();
    const nukeCore = new FakeNukeCoreService();
    const fileService = new FakeFileService();
    const proposalService = new TestProposalService();
    const undoService = new FakeUndoService();
    const registry = new FakeRegistry();

    const core = new OpenMCCapabilities(
        stateManager as unknown as OpenMCStateManager,
        backend as unknown as OpenMCStudioBackendService,
        xmlService as unknown as OpenMCXMLGenerationService,
        environment as unknown as OpenMCEnvironmentService,
        runner as unknown as OpenMCSimulationRunner,
        nukeCore as unknown as NukeCoreService,
        fileService as unknown as FileService,
        proposalService,
        undoService
    );
    core.registerCapabilities(registry);

    const materials = new OpenMCMaterialCapabilities(stateManager as unknown as OpenMCStateManager, proposalService, undoService);
    materials.registerCapabilities(registry);

    const tallies = new OpenMCTallyCapabilities(stateManager as unknown as OpenMCStateManager, proposalService, undoService);
    tallies.registerCapabilities(registry);

    const project = new OpenMCProjectCapabilities(
        stateManager as unknown as OpenMCStateManager,
        backend as unknown as OpenMCStudioBackendService,
        fileService as unknown as FileService,
        proposalService,
        undoService
    );
    project.registerCapabilities(registry);

    const dagmc = new OpenMCDagmcCapabilities(
        stateManager as unknown as OpenMCStateManager,
        backend as unknown as OpenMCStudioBackendService,
        proposalService,
        undoService
    );
    dagmc.registerCapabilities(registry);

    const geometry = new OpenMCGeometryCapabilities(
        stateManager as unknown as OpenMCStateManager,
        proposalService,
        undoService,
        backend as unknown as OpenMCStudioBackendService
    );
    geometry.registerCapabilities(registry);

    const sources = new OpenMCSourceCapabilities(stateManager as unknown as OpenMCStateManager, proposalService, undoService);
    sources.registerCapabilities(registry);

    const findings = new OpenMCFindingCapabilities(
        stateManager as unknown as OpenMCStateManager,
        backend as unknown as OpenMCStudioBackendService,
        proposalService,
        core,
        materials,
        tallies,
        project,
        dagmc,
        geometry,
        sources
    );
    findings.registerCapabilities(registry);

    return {
        stateManager,
        backend,
        proposalService,
        undoService,
        registry,
        invoke: (id, input, workspaceRoots = [WORKSPACE]) => {
            const capability = registry.get(id);
            if (!capability) {
                throw new Error(`Missing capability ${id}`);
            }
            return capability.invoke(input, { workspaceRoots });
        }
    };
}

function activeRun(processId: string, workingDirectory: string): ActiveSimulationInfo {
    return {
        processId,
        workingDirectory,
        logFilePath: `${workingDirectory}/openmc.log`,
        startTime: `start-${processId}`
    };
}

interface PreviewData {
    proposalId: string;
    scope: string;
    summary: string;
    changes: Array<{ path: string; label: string; kind: string; before?: unknown; after?: unknown }>;
    finding?: { code?: string; category: string; message: string };
    provenance?: {
        source: string;
        scope: string;
        projectPath?: string;
        matchedIssue?: { code?: string };
        matchedBy?: string;
        validationBefore: Record<string, unknown>;
        validationAfter: Record<string, unknown>;
    };
    matched: boolean;
}

describe('OpenMC finding capabilities', () => {
    it('registers read-only explain/suggest and a confirmed, undoable apply', () => {
        const harness = createHarness();
        const explain = harness.registry.capabilities.get(EXPLAIN_FINDING_CAPABILITY_ID)!;
        const suggest = harness.registry.capabilities.get(SUGGEST_FINDING_FIX_CAPABILITY_ID)!;
        const apply = harness.registry.capabilities.get(APPLY_FINDING_FIX_CAPABILITY_ID)!;

        expect(explain.when!({ workspaceRoots: [WORKSPACE] })).toBe(true);
        expect(explain.risk).toBe('read');
        expect(explain.requiresConfirmation).toBeUndefined();
        expect(explain.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });

        expect(suggest.when!({ workspaceRoots: [WORKSPACE] })).toBe(true);
        expect(suggest.risk).toBe('read');
        expect(suggest.requiresConfirmation).toBeUndefined();
        expect(suggest.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });

        expect(apply.when!({ workspaceRoots: [WORKSPACE] })).toBe(true);
        expect(apply.risk).toBe('write');
        expect(apply.requiresConfirmation).toBe(true);
        expect(apply.undoable).toBe(true);
        expect(apply.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
        expect(apply.inputSchema.required).toEqual(['proposalId']);
    });

    it('explains a project finding matched by code, path, and exact message', async () => {
        const harness = createHarness();
        const issues: ValidationIssue[] = [
            {
                severity: 'error',
                category: 'geometry',
                code: 'surface-missing',
                message: 'Cell 1: Region references undefined surface 9',
                path: 'geometry.cells.1',
                suggestion: 'Remove surface 9 from the region or create it first.'
            },
            {
                severity: 'error',
                category: 'geometry',
                code: 'surface-missing',
                message: 'Cell 2: Region references undefined surface 10',
                path: 'geometry.cells.2',
                suggestion: 'Remove surface 10 from the region or create it first.'
            },
            {
                severity: 'warning',
                category: 'materials',
                message: 'Material 1 has no nuclides'
            }
        ];
        harness.backend.validation = validation(issues);

        const byCode = await harness.invoke(EXPLAIN_FINDING_CAPABILITY_ID, {
            finding: { category: 'geometry', code: 'surface-missing', message: 'not the exact message' }
        });
        expect(byCode.ok).toBe(true);
        expect(byCode.data).toMatchObject({
            source: 'validation',
            matched: true,
            matchedBy: 'code',
            scope: 'geometry',
            affected: 2,
            cause: 'Cell 1: Region references undefined surface 9',
            suggestion: 'Remove surface 9 from the region or create it first.'
        });

        const byPath = await harness.invoke(EXPLAIN_FINDING_CAPABILITY_ID, {
            finding: { category: 'geometry', path: 'geometry.cells.2', message: 'not the exact message' }
        });
        expect(byPath.data).toMatchObject({ matched: true, matchedBy: 'path', affected: 1, cause: issues[1].message });

        const byMessage = await harness.invoke(EXPLAIN_FINDING_CAPABILITY_ID, {
            finding: { category: 'materials', message: 'Material 1 has no nuclides' }
        });
        expect(byMessage.data).toMatchObject({ matched: true, matchedBy: 'message', scope: 'materials', affected: 1 });
    });

    it('returns matched false with available codes for an unknown finding', async () => {
        const harness = createHarness();
        harness.backend.validation = validation([
            { severity: 'warning', category: 'materials', code: 'material-note', message: 'A material note' }
        ]);

        const result = await harness.invoke(EXPLAIN_FINDING_CAPABILITY_ID, {
            finding: { category: 'geometry', code: 'unknown-code', message: 'Not present' }
        });

        expect(result.ok).toBe(true);
        const data = result.data as { matched: boolean; cause?: string; codes: string[]; affected: number };
        expect(data.matched).toBe(false);
        expect(data.cause).toBeUndefined();
        expect(data.affected).toBe(0);
        expect(data.codes).toContain('material-note');
        expect(data.codes.length).toBeLessThanOrEqual(20);
    });

    it('bounds the cause, suggestion, and finding echo for a long finding', async () => {
        const harness = createHarness();
        const longMessage = `geometry ${'x'.repeat(900)}`;
        const longSuggestion = `fix ${'y'.repeat(900)}`;
        harness.backend.validation = validation([
            { severity: 'error', category: 'geometry', message: longMessage, suggestion: longSuggestion }
        ]);

        const result = await harness.invoke(EXPLAIN_FINDING_CAPABILITY_ID, {
            finding: { category: 'geometry', message: longMessage }
        });

        expect(result.ok).toBe(true);
        const data = result.data as { cause: string; suggestion: string; finding: { message: string; suggestion?: string } };
        expect(data.cause.length).toBeLessThanOrEqual(500);
        expect(data.cause.endsWith('...')).toBe(true);
        expect(data.suggestion.length).toBeLessThanOrEqual(500);
        expect(data.finding.message.length).toBeLessThanOrEqual(500);
        expect(data.finding.suggestion?.length).toBeLessThanOrEqual(500);
    });

    it('explains a run-log finding and reports no active run without inventing a cause', async () => {
        const harness = createHarness();
        harness.backend.active = [activeRun('p1', '/workspace/a')];
        harness.backend.log = {
            success: true,
            logPath: '/workspace/a/logs/openmc.log',
            logContent: 'ERROR: Could not find cross_sections.xml'
        };

        const matched = await harness.invoke(EXPLAIN_FINDING_CAPABILITY_ID, {
            level: 'run',
            finding: { category: 'environment', code: 'cross-sections', message: 'Cross sections could not be loaded' }
        });
        expect(matched.ok).toBe(true);
        expect(matched.data).toMatchObject({
            source: 'run-log',
            matched: true,
            matchedBy: 'code',
            affected: 1,
            workingDirectory: '/workspace/a'
        });
        expect(String((matched.data as { cause?: string }).cause)).toContain('cross_sections.xml');

        harness.backend.active = [];
        const empty = await harness.invoke(EXPLAIN_FINDING_CAPABILITY_ID, {
            level: 'run',
            finding: { category: 'log', code: 'error-line', message: 'Error line in the OpenMC log' }
        });
        expect(empty.ok).toBe(true);
        expect(empty.data).toMatchObject({ source: 'run-log', matched: false, affected: 0 });
        expect((empty.data as { cause?: string }).cause).toBeUndefined();
        expect(empty.message).toContain('No active OpenMC run');
    });

    it('previews and applies a settings finding fix with the existing settings apply path', async () => {
        const state = buildState();
        state.settings.run = { mode: 'eigenvalue', particles: 1000, inactive: 3, batches: 50 };
        state.settings.kinetics = { enabled: true, ifpNGenerations: 6, numPrecursorGroups: 4, computeBetaEff: true };
        const harness = createHarness({ state, projectPath: '/workspace/pincell.nuke-openmc' });
        const issue: ValidationIssue = {
            severity: 'warning',
            category: 'settings',
            message: 'IFP generations (6) exceed inactive batches (3)',
            suggestion: 'Reduce IFP generations or increase the number of inactive batches'
        };
        harness.backend.validator = (candidate) =>
            (candidate.settings.kinetics?.ifpNGenerations ?? 0) >
            ((candidate.settings.run as unknown as { inactive?: number }).inactive ?? 0)
                ? validation([issue])
                : validResult();

        const preview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { severity: 'warning', category: 'settings', message: issue.message, suggestion: issue.suggestion }
        });

        expect(preview.ok).toBe(true);
        const data = preview.data as PreviewData;
        expect(data.scope).toBe('settings');
        expect(data.changes).toEqual([{ path: 'kinetics.ifpNGenerations', label: 'IFP generations', kind: 'update', before: 6, after: 3 }]);
        expect(data.provenance?.source).toBe('validation');
        expect(data.provenance?.validationBefore).toMatchObject({ valid: true, warnings: 1 });
        expect(data.provenance?.validationAfter).toMatchObject({ valid: true, warnings: 0 });
        const stored = harness.proposalService.get(data.proposalId)!;
        expect(stored.kind).toBe('finding-fix');
        expect(stored.finding?.category).toBe('settings');
        expect(stored.scope).toBe('settings');
        expect(harness.stateManager.state.settings.kinetics?.ifpNGenerations).toBe(6);
        expect(preview.changeSet).toMatchObject({ title: 'OpenMC finding fix', applyCapability: APPLY_FINDING_FIX_CAPABILITY_ID });

        const applied = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: data.proposalId });
        expect(applied.ok).toBe(true);
        expect(applied.data).toMatchObject({ proposalId: data.proposalId, scope: 'settings' });
        expect(applied.changeSet).toMatchObject({
            id: data.proposalId,
            title: 'OpenMC finding fix',
            summary: data.summary,
            changes: data.changes
        });
        expect('applyCapability' in applied.changeSet!).toBe(false);
        expect(applied.undoToken).toBe('undo-1');
        expect(applied.nextActions?.map((action) => action.capability)).toContain('nuke.openmc.diagnoseProject');
        expect(harness.stateManager.state.settings.kinetics?.ifpNGenerations).toBe(3);
        expect(harness.proposalService.get(data.proposalId)).toBeUndefined();

        const undo = await harness.undoService.undo(applied.undoToken!);
        expect(undo.ok).toBe(true);
        expect(harness.stateManager.state.settings.kinetics?.ifpNGenerations).toBe(6);
    });

    it('adds placeholder materials for a missing DAGMC material finding', async () => {
        const state = buildState();
        state.settings.dagmcFile = '/workspace/model.h5m';
        state.settings.dagmcInfo = buildDagmcInfo();
        const harness = createHarness({ state });
        const issue: ValidationIssue = {
            severity: 'warning',
            category: 'materials',
            message: 'Missing OpenMC materials: Steel'
        };
        harness.backend.validator = (candidate) =>
            candidate.materials.some((material) => material.name === 'Steel') ? validResult() : validation([issue]);

        const preview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'materials', message: issue.message }
        });

        expect(preview.ok).toBe(true);
        const data = preview.data as PreviewData;
        expect(data.scope).toBe('materials');
        expect(data.changes).toHaveLength(1);
        expect(data.changes[0]).toMatchObject({ path: 'materials.2', kind: 'add' });
        expect((data.changes[0].after as OpenMCMaterial).name).toBe('Steel');
        expect(data.provenance?.validationAfter).toMatchObject({ warnings: 0 });
        expect(preview.warnings?.[0]).toContain('placeholder');

        const applied = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: data.proposalId });
        expect(applied.ok).toBe(true);
        expect(harness.stateManager.state.materials.map((material) => material.name)).toEqual(['Water', 'Steel']);

        const undo = await harness.undoService.undo(applied.undoToken!);
        expect(undo.ok).toBe(true);
        expect(harness.stateManager.state.materials.map((material) => material.name)).toEqual(['Water']);
    });

    it('drops unsupported random-ray scores from tallies', async () => {
        const state = buildState();
        state.settings.energyMode = 'multigroup';
        state.tallies = [{ id: 1, scores: ['flux', 'absorption'], nuclides: [], filters: [] }];
        const harness = createHarness({ state });
        const issue: ValidationIssue = {
            severity: 'error',
            category: 'tallies',
            message: 'Scores not supported in random ray mode: tally 1: absorption'
        };
        harness.backend.validator = (candidate) =>
            candidate.tallies.some((tally) => tally.scores.includes('absorption')) ? validation([issue]) : validResult();

        const preview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'tallies', message: issue.message }
        });

        expect(preview.ok).toBe(true);
        const data = preview.data as PreviewData;
        expect(data.scope).toBe('tallies');
        expect(data.changes).toEqual([
            { path: 'tallies.1.scores', label: 'Tally 1 scores', kind: 'update', before: ['flux', 'absorption'], after: ['flux'] }
        ]);

        const applied = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: data.proposalId });
        expect(applied.ok).toBe(true);
        expect(harness.stateManager.state.tallies[0].scores).toEqual(['flux']);

        const undo = await harness.undoService.undo(applied.undoToken!);
        expect(undo.ok).toBe(true);
        expect(harness.stateManager.state.tallies[0].scores).toEqual(['flux', 'absorption']);
    });

    it('clears an invalid cell volume and undoes the geometry change', async () => {
        const state = buildState();
        state.geometry.cells[0].volume = -1;
        const harness = createHarness({ state });
        const issue: ValidationIssue = {
            severity: 'error',
            category: 'geometry',
            message: 'Cell 1: volume must be a positive number',
            path: 'geometry.cells.1',
            suggestion: 'Enter the cell volume or remove the override'
        };
        harness.backend.validator = (candidate) =>
            candidate.geometry.cells[0].volume !== undefined && !(candidate.geometry.cells[0].volume > 0)
                ? validation([issue])
                : validResult();

        const preview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'geometry', path: issue.path, message: issue.message, suggestion: issue.suggestion }
        });

        expect(preview.ok).toBe(true);
        const data = preview.data as PreviewData;
        expect(data.scope).toBe('geometry');
        expect(data.changes).toHaveLength(1);
        expect(data.changes[0].path).toBe('geometry.cells.1');
        expect((data.changes[0].after as { volume?: number }).volume).toBeUndefined();

        const applied = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: data.proposalId });
        expect(applied.ok).toBe(true);
        expect(harness.stateManager.state.geometry.cells[0].volume).toBeUndefined();

        const undo = await harness.undoService.undo(applied.undoToken!);
        expect(undo.ok).toBe(true);
        expect(harness.stateManager.state.geometry.cells[0].volume).toBe(-1);
    });

    it('sorts unordered discrete source values and undoes the source change', async () => {
        const state = buildState();
        state.settings.run = { mode: 'fixed source', particles: 1000, inactive: 0, batches: 10 };
        state.settings.sources = [
            {
                spatial: { type: 'point', origin: [0, 0, 0] },
                energy: { type: 'discrete', energies: [10, 1], probabilities: [0.25, 0.75] }
            }
        ];
        const harness = createHarness({ state });
        const issue: ValidationIssue = {
            severity: 'error',
            category: 'settings',
            message: 'Source 1: Energy values are not ordered (row 2 is smaller than row 1)',
            path: 'settings.sources.0.energy.energies'
        };
        harness.backend.validator = (candidate) => {
            const source = (candidate.settings.sources ?? [])[0] as { energy?: { energies?: number[] } } | undefined;
            const energies = source?.energy?.energies ?? [];
            const ordered = energies.every((value, index) => index === 0 || value >= energies[index - 1]);
            return ordered ? validResult() : validation([issue]);
        };

        const preview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'settings', path: issue.path, message: issue.message }
        });

        expect(preview.ok).toBe(true);
        const data = preview.data as PreviewData;
        expect(data.scope).toBe('sources');
        expect(data.changes).toEqual([
            {
                path: 'settings.sources.0.energy.energies',
                label: 'Source 0 energy values',
                kind: 'update',
                before: [10, 1],
                after: [1, 10]
            },
            {
                path: 'settings.sources.0.energy.probabilities',
                label: 'Source 0 energy probabilities',
                kind: 'update',
                before: [0.25, 0.75],
                after: [0.75, 0.25]
            }
        ]);

        const applied = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: data.proposalId });
        expect(applied.ok).toBe(true);
        const energy = (
            (harness.stateManager.state.settings.sources ?? [])[0] as OpenMCSource & {
                energy: { energies: number[]; probabilities: number[] };
            }
        ).energy;
        expect(energy.energies).toEqual([1, 10]);
        expect(energy.probabilities).toEqual([0.75, 0.25]);

        const undo = await harness.undoService.undo(applied.undoToken!);
        expect(undo.ok).toBe(true);
        const restored = (
            (harness.stateManager.state.settings.sources ?? [])[0] as OpenMCSource & {
                energy: { energies: number[] };
            }
        ).energy;
        expect(restored.energies).toEqual([10, 1]);
    });

    it('assigns a material named by a DAGMC volume finding and undoes the assignment', async () => {
        const state = buildState();
        state.settings.dagmcFile = '/workspace/model.h5m';
        state.settings.dagmcInfo = buildDagmcInfo();
        const harness = createHarness({ state });
        const message = 'Volume 3 has no material assignment; assign Water.';
        harness.backend.validator = (candidate) =>
            candidate.settings.dagmcInfo?.volumes[0]?.material === 'Water'
                ? validResult()
                : validation([
                      {
                          severity: 'warning',
                          category: 'geometry',
                          code: 'dagmc-volume-unassigned',
                          message,
                          path: 'settings.dagmcInfo.volumes.3'
                      }
                  ]);

        const preview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: {
                category: 'geometry',
                code: 'dagmc-volume-unassigned',
                message,
                path: 'settings.dagmcInfo.volumes.3'
            }
        });

        expect(preview.ok).toBe(true);
        const data = preview.data as PreviewData;
        expect(data.scope).toBe('dagmc');
        expect(data.changes).toEqual([
            { path: 'settings.dagmcInfo.volumes.3.material', label: 'Volume 3 material', kind: 'update', before: '', after: 'Water' }
        ]);

        const applied = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: data.proposalId });
        expect(applied.ok).toBe(true);
        expect(harness.backend.dagmcAssignments).toEqual([{ filePath: '/workspace/model.h5m', volumeId: 3, material: 'Water' }]);
        expect(harness.stateManager.state.settings.dagmcInfo?.volumes[0].material).toBe('Water');

        const undo = await harness.undoService.undo(applied.undoToken!);
        expect(undo.ok).toBe(true);
        expect(harness.backend.dagmcAssignments[1]).toEqual({ filePath: '/workspace/model.h5m', volumeId: 3, material: '' });
        expect(harness.stateManager.state.settings.dagmcInfo?.volumes[0].material).toBe('');
    });

    it('restores an empty project name from the saved project file', async () => {
        const state = buildState();
        state.metadata.name = '';
        const harness = createHarness({ state, projectPath: '/workspace/pincell.nuke-openmc' });

        const preview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: {
                category: 'general',
                code: 'metadata-name-missing',
                path: 'metadata.name',
                message: 'Project name is missing'
            }
        });

        expect(preview.ok).toBe(true);
        const data = preview.data as PreviewData;
        expect(data.scope).toBe('project');
        expect(data.changes).toEqual([{ path: 'metadata.name', label: 'Project name', kind: 'update', before: '', after: 'pincell' }]);

        const applied = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: data.proposalId });
        expect(applied.ok).toBe(true);
        expect(harness.stateManager.state.metadata.name).toBe('pincell');

        const undo = await harness.undoService.undo(applied.undoToken!);
        expect(undo.ok).toBe(true);
        expect(harness.stateManager.state.metadata.name).toBe('');
    });

    it('rejects unsupported, cross-scope, and no-op findings without storing a proposal', async () => {
        const state = buildState();
        state.settings.run = { mode: 'eigenvalue', particles: 1000, inactive: 10, batches: 50 };
        state.settings.kinetics = { enabled: true, ifpNGenerations: 4, numPrecursorGroups: 4, computeBetaEff: true };
        const harness = createHarness({ state });

        const cases: Array<{ input: unknown; message: string }> = [
            {
                input: { finding: { category: 'depletion', message: 'No chain file selected' } },
                message: 'Depletion findings need a depletion workflow change'
            },
            {
                input: { finding: { category: 'environment', message: 'OpenMC is not installed' } },
                message: 'Environment findings are not model edits'
            },
            {
                input: { finding: { category: 'log', message: 'ERROR line' } },
                message: 'Run-log findings describe runtime behavior'
            },
            {
                input: { finding: { category: 'materials', path: 'settings.run.particles', message: 'Wrong scope' } },
                message: 'cross-domain fixes are rejected'
            },
            {
                input: { finding: { category: 'settings', message: 'IFP generations (4) exceed inactive batches (10)' } },
                message: 'already fit the inactive batches'
            },
            {
                input: { finding: { category: 'tallies', message: 'Filters not supported in random ray mode: mesh' } },
                message: 'tally filters are preserved'
            },
            {
                input: { level: 'run', finding: { category: 'geometry', code: 'lost-particles', message: 'Lost particles' } },
                message: 'Run-log findings do not identify a safe schema edit'
            }
        ];

        for (const testCase of cases) {
            const result = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, testCase.input);
            expect(result.ok).toBe(false);
            expect(result.message).toContain(testCase.message);
        }
        expect(harness.proposalService.all()).toEqual([]);

        const dagmcState = buildState();
        dagmcState.settings.dagmcFile = '/workspace/model.h5m';
        dagmcState.settings.dagmcInfo = buildDagmcInfo();
        const dagmcHarness = createHarness({ state: dagmcState });
        const dagmcMissing = await dagmcHarness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'geometry', code: 'dagmc-missing', message: 'The configured DAGMC geometry file does not exist' }
        });
        expect(dagmcMissing.ok).toBe(false);
        expect(dagmcMissing.message).toContain('not safely fixable');
        expect(dagmcHarness.proposalService.all()).toEqual([]);
    });

    it('rejects a candidate that introduces a new validation error', async () => {
        const state = buildState();
        state.settings.run = { mode: 'eigenvalue', particles: 1000, inactive: 3, batches: 50 };
        state.settings.kinetics = { enabled: true, ifpNGenerations: 6, numPrecursorGroups: 4, computeBetaEff: true };
        const harness = createHarness({ state });
        const original: ValidationIssue = {
            severity: 'warning',
            category: 'settings',
            message: 'IFP generations (6) exceed inactive batches (3)'
        };
        harness.backend.validator = (candidate) => {
            if (
                (candidate.settings.kinetics?.ifpNGenerations ?? 0) >
                ((candidate.settings.run as unknown as { inactive?: number }).inactive ?? 0)
            ) {
                return validation([original]);
            }
            return validation([
                {
                    severity: 'error',
                    category: 'settings',
                    code: 'candidate-broken',
                    message: 'The candidate introduced a new settings error'
                }
            ]);
        };

        const result = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'settings', message: original.message }
        });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('introduces 1 new validation error');
        expect(harness.proposalService.all()).toEqual([]);
        expect(harness.stateManager.state.settings.kinetics?.ifpNGenerations).toBe(6);
    });

    it('validates a full candidate exactly once during preview', async () => {
        const state = buildState();
        state.settings.run = { mode: 'eigenvalue', particles: 1000, inactive: 3, batches: 50 };
        state.settings.kinetics = { enabled: true, ifpNGenerations: 6, numPrecursorGroups: 4, computeBetaEff: true };
        const harness = createHarness({ state });
        const issue: ValidationIssue = {
            severity: 'warning',
            category: 'settings',
            message: 'IFP generations (6) exceed inactive batches (3)'
        };
        harness.backend.validator = (candidate) =>
            (candidate.settings.kinetics?.ifpNGenerations ?? 0) >
            ((candidate.settings.run as unknown as { inactive?: number }).inactive ?? 0)
                ? validation([issue])
                : validResult();

        const preview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'settings', message: issue.message }
        });

        expect(preview.ok).toBe(true);
        const candidate = (preview.data as PreviewData).provenance?.validationAfter;
        expect(candidate).toMatchObject({ valid: true, warnings: 0 });
        const candidateCalls = harness.backend.validateState.mock.calls.filter(([request]) => {
            const settings = (request as ValidationRequest).state.settings;
            return settings.kinetics?.ifpNGenerations === 3;
        });
        expect(candidateCalls).toHaveLength(1);
    });

    it('accepts a bare finding object and an explicitly wrapped finding', async () => {
        const state = buildState();
        state.settings.run = { mode: 'eigenvalue', particles: 1000, inactive: 3, batches: 50 };
        state.settings.kinetics = { enabled: true, ifpNGenerations: 6, numPrecursorGroups: 4, computeBetaEff: true };
        const harness = createHarness({ state });
        const issue: ValidationIssue = {
            severity: 'warning',
            category: 'settings',
            message: 'IFP generations (6) exceed inactive batches (3)'
        };
        harness.backend.validator = (candidate) =>
            (candidate.settings.kinetics?.ifpNGenerations ?? 0) >
            ((candidate.settings.run as unknown as { inactive?: number }).inactive ?? 0)
                ? validation([issue])
                : validResult();

        const bare = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            category: 'settings',
            message: issue.message
        });
        expect(bare.ok).toBe(true);

        const wrapped = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'settings', message: issue.message }
        });
        expect(wrapped.ok).toBe(true);
    });

    it('rejects missing, expired, non-finding, stale, and newly invalid proposals', async () => {
        const state = buildState();
        state.settings.run = { mode: 'eigenvalue', particles: 1000, inactive: 3, batches: 50 };
        state.settings.kinetics = { enabled: true, ifpNGenerations: 6, numPrecursorGroups: 4, computeBetaEff: true };
        const harness = createHarness({ state });
        const issue: ValidationIssue = {
            severity: 'warning',
            category: 'settings',
            message: 'IFP generations (6) exceed inactive batches (3)'
        };
        harness.backend.validator = (candidate) =>
            (candidate.settings.kinetics?.ifpNGenerations ?? 0) >
            ((candidate.settings.run as unknown as { inactive?: number }).inactive ?? 0)
                ? validation([issue])
                : validResult();

        const missing = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: 'missing' });
        expect(missing.ok).toBe(false);
        expect(missing.message).toContain('missing or has expired');

        const noId = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, {});
        expect(noId.ok).toBe(false);
        expect(noId.message).toContain('proposalId is required');

        const scopedPreview = await harness.invoke('nuke.openmc.previewSettings', {
            changes: [{ path: 'run.particles', value: 2000 }]
        });
        const scopedId = (scopedPreview.data as { proposalId: string }).proposalId;
        const scopedApply = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: scopedId });
        expect(scopedApply.ok).toBe(false);
        expect(scopedApply.message).toContain('not a finding-fix preview');
        expect((harness.stateManager.state.settings.run as unknown as { particles?: number }).particles).toBe(1000);
        expect(harness.proposalService.get(scopedId)).toBeDefined();

        const expiredPreview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'settings', message: issue.message }
        });
        const expiredId = (expiredPreview.data as PreviewData).proposalId;
        harness.proposalService.clock.now += 10 * 60 * 1000;
        const expired = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: expiredId });
        expect(expired.ok).toBe(false);
        expect(expired.message).toContain('missing or has expired');

        harness.proposalService.clock.now += 1;
        const stalePreview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'settings', message: issue.message }
        });
        const staleId = (stalePreview.data as PreviewData).proposalId;
        harness.stateManager.state.settings.kinetics!.ifpNGenerations = 5;
        const stale = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: staleId });
        expect(stale.ok).toBe(false);
        expect(stale.message).toContain('changed since the preview');
        expect(harness.stateManager.state.settings.kinetics?.ifpNGenerations).toBe(5);
        expect(harness.undoService.entries.size).toBe(0);

        harness.stateManager.state.settings.kinetics!.ifpNGenerations = 6;
        const invalidPreview = await harness.invoke(SUGGEST_FINDING_FIX_CAPABILITY_ID, {
            finding: { category: 'settings', message: issue.message }
        });
        const invalidId = (invalidPreview.data as PreviewData).proposalId;
        harness.backend.validator = (candidate) =>
            (candidate.settings.kinetics?.ifpNGenerations ?? 0) === 3
                ? validation([{ severity: 'error', category: 'settings', code: 'apply-broken', message: 'Apply-time validation failed' }])
                : validResult();
        const invalid = await harness.invoke(APPLY_FINDING_FIX_CAPABILITY_ID, { proposalId: invalidId });
        expect(invalid.ok).toBe(false);
        expect(invalid.message).toContain('no longer validates');
        expect(harness.stateManager.state.settings.kinetics?.ifpNGenerations).toBe(6);
        expect(harness.proposalService.get(invalidId)).toBeDefined();
        expect(harness.undoService.entries.size).toBe(0);
    });
});
