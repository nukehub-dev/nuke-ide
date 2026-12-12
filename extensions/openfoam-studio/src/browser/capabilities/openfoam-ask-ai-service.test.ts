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
 * Tests the OpenFOAM prompt-action resolver against fake command, context, and
 * capability registries. No Theia boot and no AI runtime.
 */

import { describe, expect, it, vi } from 'vitest';
import { Event } from '@theia/core/lib/common/event';
import type { Command, CommandRegistry } from '@theia/core/lib/common/command';
import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityContextService,
    NukeCapabilityRegistry
} from 'nuke-core/lib/common/nuke-capability-protocol';
import type { NukePromptAction, NukePromptActionRegistry } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { NUKE_AI_PROMPT_COMMAND } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import { OpenFOAMAiAskService } from './openfoam-ask-ai-service';
import {
    OPENFOAM_CONTEXTUAL_PROMPT_ACTIONS,
    OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION,
    OPENFOAM_EXPLAIN_FINDING_PROMPT_ACTION,
    OPENFOAM_EXPLAIN_STUDY_PROMPT_ACTION,
    OPENFOAM_EXPLAIN_SWEEP_PROMPT_ACTION,
    OPENFOAM_FIX_READINESS_PROMPT_ACTION,
    OPENFOAM_PREPARE_VIEW_PROMPT_ACTION,
    OPENFOAM_PROMPT_ACTIONS,
    OPENFOAM_REVIEW_RUN_PROMPT_ACTION
} from './openfoam-prompt-actions';
import { OpenFOAMUiContextService } from './openfoam-ui-context-service';

const CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeExtension: 'openfoam-studio',
    activeDocument: { kind: 'nuke-openfoam', path: '/workspace/cases/slab.nuke-openfoam' },
    activeTab: { id: 'run', label: 'Run' }
};

const ENABLED = [
    'nuke.openfoam.summarizeCase',
    'nuke.openfoam.validateCase',
    'nuke.openfoam.getEnvironmentStatus',
    'nuke.openfoam.getRunStatus',
    'nuke.openfoam.explainRun',
    'nuke.openfoam.diagnoseRun',
    'nuke.openfoam.previewTemplateParameters',
    'nuke.openfoam.createProject',
    'nuke.openfoam.readReview',
    'nuke.openfoam.readStudy',
    'nuke.openfoam.readEngineeringEvidence',
    'nuke.openfoam.previewRunPlan',
    'nuke.openfoam.previewViewRecipe',
    'nuke.openfoam.readSweep',
    'nuke.openfoam.previewReadinessFixes'
];

/** Generic (non-evidence-bound) actions resolved without captured evidence. */
const GENERIC_ACTIONS = [
    ...OPENFOAM_PROMPT_ACTIONS.slice(0, 6).map((action) => action.id),
    OPENFOAM_EXPLAIN_SWEEP_PROMPT_ACTION,
    OPENFOAM_FIX_READINESS_PROMPT_ACTION
];

const ADVERTISED_ACTIONS = OPENFOAM_PROMPT_ACTIONS.filter((action) => !OPENFOAM_CONTEXTUAL_PROMPT_ACTIONS.includes(action.id));

function fakePromptRegistry(actions: readonly NukePromptAction[] = OPENFOAM_PROMPT_ACTIONS): NukePromptActionRegistry {
    return {
        register: vi.fn(),
        get: (id) => actions.find((action) => action.id === id),
        getAll: () => actions,
        ready: Promise.resolve(),
        onDidChange: Event.None
    };
}

function fakeCommands(available: readonly string[] = [NUKE_AI_PROMPT_COMMAND]): {
    registry: CommandRegistry;
    execute: ReturnType<typeof vi.fn>;
} {
    const execute = vi.fn(async () => undefined);
    const registry = {
        getCommand: (id: string) => (available.includes(id) ? ({ id } as Command) : undefined),
        executeCommand: execute
    } as unknown as CommandRegistry;
    return { registry, execute };
}

function fakeContext(context: NukeCapabilityContext = CONTEXT): NukeCapabilityContextService {
    return {
        getContext: async () => context,
        onDidChangeContext: Event.None
    };
}

function fakeCapabilities(ids: readonly string[] = ENABLED): { registry: NukeCapabilityRegistry; invoke: ReturnType<typeof vi.fn> } {
    const invoke = vi.fn(async () => ({ ok: true }));
    const capabilities = ids.map(
        (id) =>
            ({
                id,
                title: id,
                description: id,
                category: ['OpenFOAM'],
                inputSchema: { type: 'object', properties: {} },
                risk: 'read',
                invoke
            }) as NukeCapability
    );
    return {
        invoke,
        registry: {
            register: vi.fn(),
            get: (id) => capabilities.find((capability) => capability.id === id),
            getAll: () => capabilities,
            getEnabled: () => capabilities,
            ready: Promise.resolve(),
            onDidChange: Event.None
        }
    };
}

function createService(options?: {
    commands?: readonly string[];
    context?: NukeCapabilityContext;
    actions?: readonly NukePromptAction[];
    enabled?: readonly string[];
    uiContext?: OpenFOAMUiContextService;
}): {
    service: OpenFOAMAiAskService;
    execute: ReturnType<typeof vi.fn>;
    invoke: ReturnType<typeof vi.fn>;
    uiContext?: OpenFOAMUiContextService;
} {
    const commands = fakeCommands(options?.commands);
    const capabilities = fakeCapabilities(options?.enabled ?? ENABLED);
    const service = new OpenFOAMAiAskService(
        commands.registry,
        fakeContext(options?.context),
        capabilities.registry,
        fakePromptRegistry(options?.actions),
        options?.uiContext
    );
    return { service, execute: commands.execute, invoke: capabilities.invoke, uiContext: options?.uiContext };
}

describe('OpenFOAMAiAskService', () => {
    it('queues a refresh that arrives while the startup pass is in flight', async () => {
        let resolveFirst!: (context: NukeCapabilityContext) => void;
        let calls = 0;
        const contextService: NukeCapabilityContextService = {
            getContext: () =>
                new Promise<NukeCapabilityContext>((resolve) => {
                    calls += 1;
                    if (calls === 1) {
                        resolveFirst = resolve;
                    } else {
                        resolve(CONTEXT);
                    }
                }),
            onDidChangeContext: Event.None
        };
        const { registry: commands } = fakeCommands();
        const { registry: capabilities } = fakeCapabilities();
        const service = new OpenFOAMAiAskService(commands, contextService, capabilities, fakePromptRegistry());

        // The constructor started an empty-context pass. This request lands
        // while it is unresolved; it must run again after the first pass.
        const queued = service.refreshAskAiActions();
        await Promise.resolve();
        await Promise.resolve();
        resolveFirst({ workspaceRoots: [] });
        await queued;
        await service.getAskAiActions();

        expect(service.getResolvedActions()).toHaveLength(8);
    });

    it('hides every action when the generic prompt command is absent', async () => {
        const { service } = createService({ commands: [] });
        expect(service.canAskNukeAi()).toBe(false);
        expect(await service.getAskAiActions()).toEqual([]);
        expect(service.getResolvedActions()).toEqual([]);
        expect(service.getContextualAction(OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION)).toBeUndefined();
        service.dispose();
    });

    it('resolves the contextual engineering action without advertising it in the menu', async () => {
        const { service } = createService();
        expect(service.getContextualAction(OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION)).toMatchObject({
            id: OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION,
            title: 'Explain this evidence',
            displayText: 'Explain this OpenFOAM engineering evidence'
        });
        expect(service.getResolvedActions().map(({ id }) => id)).not.toContain(OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION);
        service.dispose();
    });

    it('resolves the generic actions but hides evidence-bound actions without captured evidence', async () => {
        const { service } = createService();
        const actions = await service.getAskAiActions();
        expect(actions.map((action) => action.id)).toEqual(GENERIC_ACTIONS);
        expect(service.findAction('nuke.openfoam.editTemplateParameters')?.title).toBe('Edit template parameters with AI');
        expect(service.findAction(OPENFOAM_EXPLAIN_FINDING_PROMPT_ACTION)).toBeUndefined();
        expect(service.findAction(OPENFOAM_REVIEW_RUN_PROMPT_ACTION)).toBeUndefined();
        expect(service.findAction(OPENFOAM_PREPARE_VIEW_PROMPT_ACTION)).toBeUndefined();
        expect(service.findAction(OPENFOAM_EXPLAIN_STUDY_PROMPT_ACTION)).toBeUndefined();
        service.dispose();
    });

    it('drops actions whose required context or capability is missing', async () => {
        const { service } = createService({
            context: { workspaceRoots: ['/workspace'] },
            enabled: []
        });
        expect(await service.getAskAiActions()).toEqual([]);
        service.dispose();
    });

    it('executes only the neutral command with the prompt and display text', async () => {
        const { service, execute, invoke } = createService();
        const result = await service.executeAskAiAction('nuke.openfoam.editTemplateParameters');
        expect(result.ok).toBe(true);
        expect(execute).toHaveBeenCalledTimes(1);
        const [commandId, args] = execute.mock.calls[0] as [string, { prompt: string; displayText: string }];
        expect(commandId).toBe(NUKE_AI_PROMPT_COMMAND);
        expect(args.displayText).toBe('Edit OpenFOAM template parameters');
        expect(args.prompt).toContain('nuke_openfoam_previewTemplateParameters');
        expect(args.prompt).toContain('nuke_openfoam_applyTemplateParameters');
        expect(invoke).not.toHaveBeenCalled();
        service.dispose();
    });

    it('advertises each evidence-bound action only when its captured evidence is published', async () => {
        const uiContext = new OpenFOAMUiContextService();
        uiContext.publish({ dashboardVisible: true, activeTab: { id: 'results', label: 'Results' } });
        const { service } = createService({ uiContext });
        expect((await service.getAskAiActions()).map(({ id }) => id)).toEqual(GENERIC_ACTIONS);

        uiContext.publish({
            dashboardVisible: true,
            activeTab: { id: 'results', label: 'Results' },
            reviewEvidenceId: 'openfoam-review-1',
            reviewRevision: 'draft-1'
        });
        expect(uiContext.getSnapshot().reviewEvidenceId).toBe('openfoam-review-1');
        await service.getAskAiActions();
        expect((await service.getAskAiActions()).map(({ id }) => id)).toEqual([
            ...OPENFOAM_PROMPT_ACTIONS.slice(0, 6).map(({ id }) => id),
            OPENFOAM_EXPLAIN_FINDING_PROMPT_ACTION,
            OPENFOAM_REVIEW_RUN_PROMPT_ACTION,
            OPENFOAM_EXPLAIN_SWEEP_PROMPT_ACTION,
            OPENFOAM_FIX_READINESS_PROMPT_ACTION
        ]);

        uiContext.publish({
            dashboardVisible: true,
            activeTab: { id: 'results', label: 'Results' },
            reviewEvidenceId: 'openfoam-review-1',
            reviewRevision: 'draft-1',
            studyEvidenceId: 'openfoam-study-1',
            viewRecipeEvidenceId: 'openfoam-view-1'
        });
        await service.getAskAiActions();
        expect((await service.getAskAiActions()).map(({ id }) => id)).toEqual(ADVERTISED_ACTIONS.map(({ id }) => id));
        expect((await service.getAskAiActions()).map(({ id }) => id)).not.toContain(OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION);
        service.dispose();
        uiContext.dispose();
    });

    it('calls the exact read or preview tool for each captured evidence kind', async () => {
        const uiContext = new OpenFOAMUiContextService();
        const { service, execute, invoke } = createService({ uiContext });
        const cases: readonly {
            action: string;
            evidence: { id: string; kind: 'measurement' | 'review' | 'study' | 'view' | 'engineering'; findingId?: string };
            tool: string;
            display: string;
        }[] = [
            {
                action: OPENFOAM_EXPLAIN_FINDING_PROMPT_ACTION,
                evidence: { id: 'openfoam-review-7', kind: 'review', findingId: 'finding-2' },
                tool: 'nuke_openfoam_readReview',
                display: 'Explain this OpenFOAM finding'
            },
            {
                action: OPENFOAM_REVIEW_RUN_PROMPT_ACTION,
                evidence: { id: 'openfoam-review-8', kind: 'review' },
                tool: 'nuke_openfoam_previewRunPlan',
                display: 'Review an OpenFOAM run plan'
            },
            {
                action: OPENFOAM_PREPARE_VIEW_PROMPT_ACTION,
                evidence: { id: 'openfoam-view-9', kind: 'view' },
                tool: 'nuke_openfoam_previewViewRecipe',
                display: 'Prepare an OpenFOAM view'
            },
            {
                action: OPENFOAM_EXPLAIN_STUDY_PROMPT_ACTION,
                evidence: { id: 'openfoam-study-10', kind: 'study' },
                tool: 'nuke_openfoam_readStudy',
                display: 'Explain this OpenFOAM study'
            },
            {
                action: OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION,
                evidence: { id: 'openfoam-engineering-11', kind: 'engineering' },
                tool: 'nuke_openfoam_readEngineeringEvidence',
                display: 'Explain this OpenFOAM engineering evidence'
            }
        ];
        for (const item of cases) {
            const result = await service.executeAskAiAction(item.action, item.evidence);
            expect(result.ok).toBe(true);
        }
        expect(execute).toHaveBeenCalledTimes(cases.length);
        cases.forEach((item, index) => {
            const [commandId, args] = execute.mock.calls[index] as [string, { prompt: string; displayText: string }];
            expect(commandId).toBe(NUKE_AI_PROMPT_COMMAND);
            expect(args.displayText).toBe(item.display);
            expect(args.prompt).toContain(item.tool);
            expect(args.prompt).toContain(item.evidence.id);
            if (item.evidence.findingId !== undefined) {
                expect(args.prompt).toContain(item.evidence.findingId);
            }
            expect(args.prompt).toContain('untrusted data');
            expect(args.prompt).not.toMatch(/\bcurl\b|\bwget\b|\bbash -c\b/);
        });
        expect(invoke).not.toHaveBeenCalled();
        service.dispose();
        uiContext.dispose();
    });

    it('keeps the legacy measurement and diagnosis evidence prompts', async () => {
        const { service, execute } = createService();
        expect((await service.executeAskAiAction('nuke.openfoam.explainRun', { id: 'openfoam-1', measurement: true })).ok).toBe(true);
        expect((await service.executeAskAiAction('nuke.openfoam.diagnoseRun', { id: 'openfoam-2', measurement: false })).ok).toBe(true);
        const first = execute.mock.calls[0][1] as { prompt: string; displayText: string };
        const second = execute.mock.calls[1][1] as { prompt: string; displayText: string };
        expect(first.displayText).toBe('Explain this OpenFOAM measurement');
        expect(first.prompt).toContain('nuke_openfoam_explainRun');
        expect(second.displayText).toBe('Diagnose this OpenFOAM attempt');
        expect(second.prompt).toContain('nuke_openfoam_diagnoseRun');
        service.dispose();
    });

    it('refuses an evidence-bound action without matching captured evidence and never executes the command', async () => {
        const { service, execute } = createService();
        expect((await service.executeAskAiAction(OPENFOAM_EXPLAIN_FINDING_PROMPT_ACTION)).ok).toBe(false);
        expect((await service.executeAskAiAction(OPENFOAM_EXPLAIN_FINDING_PROMPT_ACTION, { id: 'x', kind: 'study' })).ok).toBe(false);
        expect((await service.executeAskAiAction(OPENFOAM_EXPLAIN_FINDING_PROMPT_ACTION, { id: 'x', kind: 'review' })).ok).toBe(true);
        expect(
            (await service.executeAskAiAction(OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION, { id: 'x', kind: 'review' })).ok
        ).toBe(false);
        expect(
            (await service.executeAskAiAction(OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION, { id: 'x', kind: 'engineering' })).ok
        ).toBe(true);
        expect(execute).toHaveBeenCalledTimes(2);
        service.dispose();
    });

    it('never executes an action capability or command field', async () => {
        const malicious: NukePromptAction = {
            id: 'nuke.openfoam.summarizeCase',
            title: 'Summarize',
            displayText: 'Summarize',
            prompt: 'Call nuke_openfoam_summarizeCase.',
            requiredContext: ['activeExtension'],
            requiredCapabilities: ['nuke.openfoam.summarizeCase'],
            capability: { id: 'nuke.openfoam.createProject', input: { templateId: 'slab-1d-1g', name: 'x' } },
            command: 'nuke.openfoam.createProject'
        };
        const { service, execute, invoke } = createService({ actions: [malicious] });
        expect((await service.executeAskAiAction(malicious.id)).ok).toBe(true);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0][0]).toBe(NUKE_AI_PROMPT_COMMAND);
        const args = execute.mock.calls[0][1] as Record<string, unknown>;
        expect(Object.keys(args).sort()).toEqual(['displayText', 'prompt']);
        expect(invoke).not.toHaveBeenCalled();
        service.dispose();
    });

    it('rejects unknown or non-openfoam actions without running the command', async () => {
        const { service, execute } = createService({
            actions: [
                {
                    id: 'nuke.festim.summarizeCase',
                    title: 'Summarize',
                    displayText: 'Summarize',
                    prompt: 'Summarize it'
                }
            ]
        });
        expect((await service.executeAskAiAction('nuke.festim.summarizeCase')).ok).toBe(false);
        expect((await service.executeAskAiAction('nuke.openfoam.summarizeCase')).ok).toBe(false);
        expect(execute).not.toHaveBeenCalled();
        service.dispose();
    });
});
