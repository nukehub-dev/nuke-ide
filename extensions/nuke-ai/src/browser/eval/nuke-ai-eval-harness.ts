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
 * NukeAI no-model eval harness.
 *
 * Dev/test-only fakes for the capability registry, ambient context service,
 * undo/history services, prompt-action registry, command registry, and chat
 * bridge. The harness never boots Theia, never calls a model provider, and
 * never performs I/O, so every eval is deterministic.
 *
 * Production code must not import this module. Catalog, skill, and plan-review
 * tests can reuse the factories and recorders.
 *
 * @module nuke-ai/browser/eval
 */

import { Emitter, Event } from '@theia/core/lib/common/event';
import { Disposable } from '@theia/core/lib/common/disposable';
import type { ChatAgent, ChatService, ChatSession } from '@theia/ai-chat/lib/common';
import type { ChatAgentService } from '@theia/ai-chat/lib/common/chat-agent-service';
import type { Command, CommandHandler, CommandRegistry } from '@theia/core/lib/common/command';
import type { ILogger } from '@theia/core/lib/common/logger';
import type { MessageService } from '@theia/core/lib/common/message-service';
import type {
    NukeCapability,
    NukeCapabilityContext,
    NukeCapabilityContextService,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeCapabilityRisk,
    NukeChange
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { NUKE_AI_PROMPT_COMMAND } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import type { NukePromptAction, NukePromptActionRegistry } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import {
    compareNukePromptActions,
    isNukePromptContextSatisfied,
    resolveNukePromptActionPrompt,
    validateNukePromptAction
} from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { NukeChangeHistoryImpl } from 'nuke-core/lib/browser/capabilities/nuke-change-history';
import { NukePlanServiceImpl } from 'nuke-core/lib/browser/capabilities/nuke-plan-service';
import { NukeUndoServiceImpl } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import { NukeAiActionService } from '../actions/nuke-ai-action-service';

/** Default workspace root used by the eval context. */
export const EVAL_WORKSPACE = '/workspace';

/** Default FESTIM case path used by the eval context. */
export const EVAL_FESTIM_CASE = `${EVAL_WORKSPACE}/case.nuke-festim`;

/** One capability invocation captured by {@link EvalCapabilityRegistry}. */
export interface EvalCapabilityInvocation {
    readonly capabilityId: string;
    readonly input: unknown;
    readonly context: NukeCapabilityContext;
}

/** Input for one fake capability. */
export interface EvalCapabilitySpec {
    readonly id: string;
    readonly risk: NukeCapabilityRisk;
    readonly title?: string;
    readonly requiresConfirmation?: boolean;
    readonly when?: (context: NukeCapabilityContext) => boolean;
    readonly invoke: (input: unknown, context: NukeCapabilityContext) => Promise<NukeCapabilityResult>;
}

/** Options for a fake read capability. */
export interface EvalReadCapabilityOptions {
    readonly data?: unknown;
    readonly message?: string;
    readonly requiresConfirmation?: boolean;
    readonly when?: (context: NukeCapabilityContext) => boolean;
}

/** One change supplied to a fake preview capability. */
export interface EvalPreviewChangeOptions {
    readonly path?: string;
    readonly label?: string;
    readonly kind?: NukeChange['kind'];
    readonly before?: unknown;
    readonly after?: unknown;
}

/** Options for a fake read preview capability. */
export interface EvalPreviewCapabilityOptions {
    readonly proposalId?: string;
    readonly applyCapability?: string;
    readonly title?: string;
    readonly summary?: string;
    readonly changes?: readonly EvalPreviewChangeOptions[];
    readonly warnings?: readonly string[];
    readonly when?: (context: NukeCapabilityContext) => boolean;
}

/** Options for a fake apply/execute/destructive capability. */
export interface EvalWriteCapabilityOptions {
    readonly risk?: Exclude<NukeCapabilityRisk, 'read'>;
    readonly requiresConfirmation?: boolean;
    readonly failWith?: string;
    readonly withUndo?: boolean;
    readonly undoFails?: boolean;
    readonly when?: (context: NukeCapabilityContext) => boolean;
}

/** Capability registry that records every invocation and filters by `when`. */
export class EvalCapabilityRegistry implements NukeCapabilityRegistry {
    protected readonly capabilities = new Map<string, NukeCapability>();
    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly invocations: EvalCapabilityInvocation[] = [];

    readonly ready: Promise<void> = Promise.resolve();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    register(capability: NukeCapability): void {
        this.capabilities.set(capability.id, capability);
        this.onDidChangeEmitter.fire();
    }

    get(id: string): NukeCapability | undefined {
        return this.capabilities.get(id);
    }

    getAll(): readonly NukeCapability[] {
        return Array.from(this.capabilities.values());
    }

    getEnabled(context: NukeCapabilityContext): readonly NukeCapability[] {
        return this.getAll().filter((capability) => {
            if (!capability.when) {
                return true;
            }
            try {
                return capability.when(context) === true;
            } catch {
                return false;
            }
        });
    }

    /** Register a fully specified fake capability and wrap its invoke recorder. */
    add(spec: EvalCapabilitySpec): NukeCapability {
        const capability: NukeCapability = {
            id: spec.id,
            title: spec.title ?? spec.id,
            description: `Eval capability ${spec.id}.`,
            category: ['Eval'],
            inputSchema: { type: 'object', properties: {} },
            risk: spec.risk,
            ...(spec.requiresConfirmation !== undefined ? { requiresConfirmation: spec.requiresConfirmation } : {}),
            ...(spec.when !== undefined ? { when: spec.when } : {}),
            invoke: async (input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> => {
                this.invocations.push({ capabilityId: spec.id, input, context });
                return spec.invoke(input, context);
            }
        };
        this.register(capability);
        return capability;
    }

    /** Every capability id invoked so far, in invocation order. */
    invokedIds(): string[] {
        return this.invocations.map((invocation) => invocation.capabilityId);
    }

    /** Number of invocations for one capability id. */
    invocationCount(capabilityId: string): number {
        return this.invocations.filter((invocation) => invocation.capabilityId === capabilityId).length;
    }

    /** Clear the invocation log without unregistering capabilities. */
    resetInvocations(): void {
        this.invocations.length = 0;
    }

    dispose(): void {
        this.capabilities.clear();
        this.onDidChangeEmitter.dispose();
    }
}

/** Ambient context service with a mutable snapshot. */
export class EvalCapabilityContextService implements NukeCapabilityContextService {
    protected context: NukeCapabilityContext;
    protected readonly onDidChangeEmitter = new Emitter<void>();

    readonly onDidChangeContext: Event<void> = this.onDidChangeEmitter.event;

    constructor(context: NukeCapabilityContext = createEvalContext()) {
        this.context = context;
    }

    async getContext(): Promise<NukeCapabilityContext> {
        return this.context;
    }

    /** Replace the whole snapshot and notify listeners. */
    setContext(context: NukeCapabilityContext): void {
        this.context = context;
        this.onDidChangeEmitter.fire();
    }

    /** Merge a partial snapshot and notify listeners. */
    updateContext(overrides: Partial<NukeCapabilityContext>): void {
        this.context = { ...this.context, ...overrides };
        this.onDidChangeEmitter.fire();
    }

    dispose(): void {
        this.onDidChangeEmitter.dispose();
    }
}

/** Prompt-action registry fake with validation and change notifications. */
export class EvalPromptActionRegistry implements NukePromptActionRegistry {
    protected readonly actions = new Map<string, NukePromptAction>();
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected initialized = false;

    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Resolves immediately; the fake has no asynchronous contribution pass. */
    get ready(): Promise<void> {
        this.initialized = true;
        return Promise.resolve();
    }

    register(action: NukePromptAction): void {
        const errors = validateNukePromptAction(action);
        if (errors.length > 0) {
            throw new Error(`Invalid eval prompt action ${action.id}: ${errors.join('; ')}`);
        }
        if (this.actions.has(action.id)) {
            throw new Error(`Duplicate eval prompt action ${action.id}.`);
        }
        this.actions.set(action.id, action);
        this.onDidChangeEmitter.fire();
    }

    get(id: string): NukePromptAction | undefined {
        return this.actions.get(id);
    }

    getAll(): readonly NukePromptAction[] {
        return Array.from(this.actions.values()).sort(compareNukePromptActions);
    }

    /** True once {@link ready} or {@link register} ran. */
    isReady(): boolean {
        return this.initialized;
    }

    dispose(): void {
        this.actions.clear();
        this.onDidChangeEmitter.dispose();
    }
}

/** Minimal command registry for the neutral NukeAI bridge and resolver checks. */
export class EvalCommandRegistry {
    protected readonly commands = new Map<string, Command>();
    protected readonly handlers = new Map<string, CommandHandler>();
    readonly executed: Array<{ readonly commandId: string; readonly args: readonly unknown[] }> = [];

    registerCommand(command: Command, handler?: CommandHandler): Disposable {
        this.commands.set(command.id, command);
        if (handler) {
            this.handlers.set(command.id, handler);
        }
        return Disposable.NULL;
    }

    getCommand(id: string): Command | undefined {
        return this.commands.get(id);
    }

    async executeCommand<T>(commandId: string, ...args: unknown[]): Promise<T> {
        const handler = this.handlers.get(commandId);
        if (!handler) {
            throw new Error(`Command ${commandId} is not registered.`);
        }
        this.executed.push({ commandId, args });
        return handler.execute(...args) as T;
    }
}

/** Chat requests and user-visible messages captured by the eval action service. */
export interface EvalActionServiceHarness {
    readonly service: NukeAiActionService;
    readonly sessions: ChatSession[];
    readonly requests: Array<{ readonly sessionId: string; readonly request: unknown }>;
    readonly warnings: string[];
    readonly errors: string[];
    readonly loggedErrors: string[];
    readonly loggedWarnings: string[];
}

/** One capability factory surface exposed by the harness. */
export interface EvalCapabilityFactory {
    /** Register a fake read capability that does not produce a change set. */
    read(id: string, options?: EvalReadCapabilityOptions): NukeCapability;
    /** Register a fake read capability that returns a change set for a plan. */
    preview(id: string, options?: EvalPreviewCapabilityOptions): NukeCapability;
    /** Register a fake write/execute/destructive capability that may register undo. */
    write(id: string, options?: EvalWriteCapabilityOptions): NukeCapability;
}

/** Full no-model eval harness. */
export interface NukeAiEvalHarness {
    readonly registry: EvalCapabilityRegistry;
    readonly contextService: EvalCapabilityContextService;
    readonly undoService: NukeUndoServiceImpl;
    readonly changeHistory: NukeChangeHistoryImpl;
    readonly planService: NukePlanServiceImpl;
    readonly promptActions: EvalPromptActionRegistry;
    readonly commands: EvalCommandRegistry;
    readonly actionService: EvalActionServiceHarness;
    readonly capabilities: EvalCapabilityFactory;
    /** Titles of undo handlers in redemption order. */
    readonly undoOrder: string[];
}

/** Build one deterministic eval context with the FESTIM surfaces populated. */
export function createEvalContext(overrides: Partial<NukeCapabilityContext> = {}): NukeCapabilityContext {
    return {
        workspaceRoots: [EVAL_WORKSPACE],
        activeExtension: 'festim-studio',
        activeDocument: { kind: 'festim', path: EVAL_FESTIM_CASE },
        activeTab: { id: 'results', label: 'Results' },
        activePath: 'materials.1',
        selection: [{ kind: 'finding', id: 'missing-diffusion', label: 'Missing diffusion' }],
        runState: 'failed',
        validationSummary: { errors: 1, warnings: 2, valid: false },
        hasFestimCase: true,
        activeFestimCase: EVAL_FESTIM_CASE,
        ...overrides
    };
}

/** Build a valid prompt action for eval registration. */
export function createEvalPromptAction(overrides: Partial<NukePromptAction> = {}): NukePromptAction {
    return {
        id: 'nuke.eval.explainFinding',
        title: 'Explain finding',
        description: 'Explain the selected finding without changing anything.',
        group: 'Explain',
        prompt: 'Explain the selected validation finding. This is read-only: do not change the case.',
        displayText: 'Explain the finding',
        ...overrides
    };
}

/** Create the fake chat bridge around a context service and capability registry. */
export function createEvalActionService(
    contextService: NukeCapabilityContextService,
    registry: NukeCapabilityRegistry,
    commands: EvalCommandRegistry
): EvalActionServiceHarness {
    const sessions: ChatSession[] = [];
    const requests: Array<{ sessionId: string; request: unknown }> = [];
    const warnings: string[] = [];
    const errors: string[] = [];
    const loggedErrors: string[] = [];
    const loggedWarnings: string[] = [];
    let sessionCounter = 0;

    const chatService = {
        createSession: (): ChatSession => {
            const session = { id: `eval-session-${sessionCounter++}` } as ChatSession;
            sessions.push(session);
            return session;
        },
        sendRequest: async (sessionId: string, request: unknown) => {
            requests.push({ sessionId, request });
            return {};
        },
        getActiveSession: () => sessions[sessions.length - 1]
    };
    const chatAgentService = {
        getAgent: (id: string) => ({ id }) as ChatAgent
    };
    const messageService = {
        warn: (message: string) => {
            warnings.push(message);
        },
        error: (message: string) => {
            errors.push(message);
        }
    };
    const logger = {
        error: (message: string) => {
            loggedErrors.push(message);
        },
        warn: (message: string) => {
            loggedWarnings.push(message);
        },
        info: () => undefined,
        debug: () => undefined
    };

    const service = new NukeAiActionService(
        chatService as unknown as ChatService,
        chatAgentService as unknown as ChatAgentService,
        messageService as unknown as MessageService,
        contextService,
        registry,
        commands as unknown as CommandRegistry,
        logger as unknown as ILogger
    );
    return { service, sessions, requests, warnings, errors, loggedErrors, loggedWarnings };
}

/** Build the full eval harness. */
export function createNukeAiEvalHarness(options: { readonly context?: Partial<NukeCapabilityContext> } = {}): NukeAiEvalHarness {
    const undoOrder: string[] = [];
    const undoService = new NukeUndoServiceImpl();
    const changeHistory = new NukeChangeHistoryImpl();
    const registry = new EvalCapabilityRegistry();
    const contextService = new EvalCapabilityContextService(createEvalContext(options.context));
    const promptActions = new EvalPromptActionRegistry();
    const commands = new EvalCommandRegistry();
    const planService = new NukePlanServiceImpl(registry, undoService, changeHistory);
    const actionService = createEvalActionService(contextService, registry, commands);

    const capabilities: EvalCapabilityFactory = {
        read: (id, readOptions = {}) =>
            registry.add({
                id,
                risk: 'read',
                ...(readOptions.requiresConfirmation !== undefined ? { requiresConfirmation: readOptions.requiresConfirmation } : {}),
                ...(readOptions.when !== undefined ? { when: readOptions.when } : {}),
                invoke: async () => ({
                    ok: true,
                    ...(readOptions.data !== undefined ? { data: readOptions.data } : {}),
                    ...(readOptions.message !== undefined ? { message: readOptions.message } : {})
                })
            }),
        preview: (id, previewOptions = {}) => {
            const proposalId = previewOptions.proposalId ?? `${id}-proposal`;
            return registry.add({
                id,
                risk: 'read',
                ...(previewOptions.when !== undefined ? { when: previewOptions.when } : {}),
                invoke: async () => ({
                    ok: true,
                    ...(previewOptions.warnings !== undefined ? { warnings: previewOptions.warnings } : {}),
                    changeSet: {
                        id: proposalId,
                        title: previewOptions.title ?? `${id} preview`,
                        summary: previewOptions.summary ?? `Preview from ${id}.`,
                        changes: (
                            previewOptions.changes ?? [{ path: 'settings.value', label: 'Value', kind: 'update', before: 1, after: 2 }]
                        ).map((change): NukeChange => ({
                            path: change.path ?? 'settings.value',
                            label: change.label ?? 'Value',
                            kind: change.kind ?? 'update',
                            ...(change.before !== undefined ? { before: change.before } : {}),
                            ...(change.after !== undefined ? { after: change.after } : {})
                        })),
                        ...(previewOptions.applyCapability !== undefined ? { applyCapability: previewOptions.applyCapability } : {})
                    }
                })
            });
        },
        write: (id, writeOptions = {}) =>
            registry.add({
                id,
                risk: writeOptions.risk ?? 'write',
                ...(writeOptions.requiresConfirmation !== undefined ? { requiresConfirmation: writeOptions.requiresConfirmation } : {}),
                ...(writeOptions.when !== undefined ? { when: writeOptions.when } : {}),
                invoke: async () => {
                    if (writeOptions.failWith !== undefined) {
                        return { ok: false, message: writeOptions.failWith };
                    }
                    if (writeOptions.withUndo === false) {
                        return { ok: true };
                    }
                    const title = `Undo ${id}`;
                    const undoToken = undoService.register({
                        title,
                        undo: async () => {
                            undoOrder.push(title);
                            return writeOptions.undoFails === true ? { ok: false, message: `${title} failed.` } : { ok: true };
                        }
                    });
                    return { ok: true, undoToken };
                }
            })
    };

    return {
        registry,
        contextService,
        undoService,
        changeHistory,
        planService,
        promptActions,
        commands,
        actionService,
        capabilities,
        undoOrder
    };
}

/** Input for the generic prompt-action resolver used by domain toolbars. */
export interface EvalPromptResolutionOptions {
    readonly registry: NukePromptActionRegistry;
    readonly context: NukeCapabilityContext;
    readonly commands: { getCommand(id: string): unknown };
    /** Capability domain, for example `eval`, `festim`, or `viz`. */
    readonly domain: string;
    /** Enabled read-only capability ids; omit to hide capability-dependent actions. */
    readonly enabledCapabilities?: ReadonlySet<string>;
}

/**
 * Resolve the actions a domain host may show from the neutral registry.
 *
 * This mirrors the optionality contract every domain host follows: no generic
 * NukeAI command means no actions, and actions additionally require their
 * declared context, enabled read-only capabilities, and a resolvable prompt.
 */
export async function resolveEvalPromptActions(options: EvalPromptResolutionOptions): Promise<readonly NukePromptAction[]> {
    let command: unknown;
    try {
        command = options.commands.getCommand(NUKE_AI_PROMPT_COMMAND);
    } catch {
        return [];
    }
    if (command === undefined) {
        return [];
    }
    try {
        await options.registry.ready;
    } catch {
        return [];
    }
    return options.registry.getAll().filter((action) => {
        if (!action.id.startsWith(`nuke.${options.domain}.`)) {
            return false;
        }
        if ((action.requiredContext ?? []).some((field) => !isNukePromptContextSatisfied(options.context, field))) {
            return false;
        }
        const requiredCapabilities = action.requiredCapabilities ?? [];
        if (requiredCapabilities.length > 0) {
            if (options.enabledCapabilities === undefined) {
                return false;
            }
            if (requiredCapabilities.some((capability) => !options.enabledCapabilities?.has(capability))) {
                return false;
            }
        }
        return resolveNukePromptActionPrompt(action, options.context) !== undefined;
    });
}
