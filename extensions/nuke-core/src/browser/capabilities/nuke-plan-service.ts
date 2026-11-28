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
 * Nuke Plan Service
 *
 * Executes neutral multi-step plans over registered capabilities. Preview runs
 * only read capabilities, captures one change set per step, and stores a deep
 * clone under a TTL. Apply requires explicit confirmation, honors the preview
 * context snapshot, invokes the write capabilities sequentially, and rolls back
 * completed steps in reverse when a step fails. A fully applied and fully
 * undoable plan registers one plan-level undo entry.
 *
 * Domain proposal validation and stale checks stay in the domain apply
 * capability; this service never inspects or rewrites domain state.
 *
 * @module nuke-core/browser/capabilities
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { NukeCapability, NukeCapabilityContext, NukeCapabilityRegistry, NukeCapabilityResult } from '../../common/nuke-capability-protocol';
import {
    NUKE_PLAN_MAX_PLANS,
    NUKE_PLAN_MAX_STEPS,
    NUKE_PLAN_TTL_MS,
    NukePlan,
    NukePlanApplyOptions,
    NukePlanApplyResult,
    NukePlanContextSnapshot,
    NukePlanDraft,
    NukePlanFinding,
    NukePlanPreviewResult,
    NukePlanRollback,
    NukePlanStep,
    NukePlanStepDraft
} from '../../common/nuke-plan-protocol';
import { NukeChangeHistory } from './nuke-change-history';
import { NukeUndoService } from './nuke-undo-service';

/** DI symbol for the plan executor. */
export const NukePlanService = Symbol('NukePlanService');

/**
 * Lazy plan-service provider. Capability contributions are constructed while
 * the capability registry runs its initial pass; the plan service itself
 * injects that registry, so a contribution must resolve it only when a plan is
 * previewed or applied, not in its constructor.
 */
export const NukePlanServiceProvider = Symbol('NukePlanServiceProvider');
export type NukePlanServiceProvider = () => NukePlanService;

/** Service that previews, stores, applies, and cancels multi-step plans. */
export interface NukePlanService {
    /** Preview every step with read capabilities and store the resulting plan. */
    preview(draft: NukePlanDraft, context: NukeCapabilityContext): Promise<NukePlanPreviewResult>;
    /** Apply a stored plan after explicit confirmation. */
    apply(planId: string, options: NukePlanApplyOptions): Promise<NukePlanApplyResult>;
    /** One stored plan, deep-cloned, or `undefined`. */
    get(planId: string): NukePlan | undefined;
    /** Stored plans, newest first, deep-cloned. */
    list(): readonly NukePlan[];
    /** Cancel a plan that has not been applied. */
    cancel(planId: string): void;
    readonly onDidChange: Event<void>;
}

/** Capability id prefix that carries the domain segment. */
const CAPABILITY_DOMAIN_PATTERN = /^nuke\.([a-z][a-z0-9]*)\./;

/** Upper bound on roots and active paths kept in a context snapshot. */
const MAX_CONTEXT_ENTRIES = 32;

/** Deep-clone plan data without requiring structured-clone support. */
function deepClone<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map((entry) => deepClone(entry)) as unknown as T;
    }
    if (value instanceof Date) {
        return new Date(value.getTime()) as unknown as T;
    }
    if (value !== null && typeof value === 'object') {
        const prototype = Object.getPrototypeOf(value);
        if (prototype === Object.prototype || prototype === null) {
            const clone: Record<string, unknown> = {};
            for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
                clone[key] = deepClone(entry);
            }
            return clone as T;
        }
    }
    return value;
}

/** Normalize and bound a path list for the context snapshot. */
function normalizePathList(values: readonly (string | undefined)[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const value of values) {
        if (typeof value !== 'string' || value.length === 0 || seen.has(value)) {
            continue;
        }
        seen.add(value);
        result.push(value);
        if (result.length >= MAX_CONTEXT_ENTRIES) {
            break;
        }
    }
    return result.sort();
}

/** Stable FNV-1a hash used for plan display and diagnostics. */
function hashContext(workspaceRoots: readonly string[], activePaths: readonly string[]): string {
    const source = `${workspaceRoots.join('\u0000')}\u0001${activePaths.join('\u0000')}`;
    let hash = 0x811c9dc5;
    for (let index = 0; index < source.length; index++) {
        hash ^= source.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

/** Capture the bounded workspace and active-document context used for stale detection. */
function buildPlanContextSnapshot(context: NukeCapabilityContext): NukePlanContextSnapshot {
    const roots = Array.isArray(context.workspaceRoots) ? context.workspaceRoots : [];
    const workspaceRoots = normalizePathList(roots);
    const activePaths = normalizePathList([
        context.activeCadDocument,
        context.activeOpenmcProject,
        context.activeFestimCase,
        context.activeDataset
    ]);
    return { workspaceRoots, activePaths, hash: hashContext(workspaceRoots, activePaths) };
}

/** Exact comparison of two path lists; the hash alone is not trusted. */
function samePathList(left: readonly string[], right: readonly string[]): boolean {
    if (left.length !== right.length) {
        return false;
    }
    return left.every((value, index) => value === right[index]);
}

/** True when the current context still matches the preview snapshot. */
function matchesPlanContext(snapshot: NukePlanContextSnapshot, context: NukeCapabilityContext): boolean {
    const current = buildPlanContextSnapshot(context);
    return (
        snapshot.hash === current.hash &&
        samePathList(snapshot.workspaceRoots, current.workspaceRoots) &&
        samePathList(snapshot.activePaths, current.activePaths)
    );
}

/** Extract the domain segment from a validated capability id. */
function capabilityDomain(capabilityId: string): string | undefined {
    return CAPABILITY_DOMAIN_PATTERN.exec(capabilityId)?.[1];
}

/** Convert a thrown value to a human-readable detail. */
function errorMessage(error: unknown): string {
    return error instanceof Error && error.message ? error.message : 'Unknown error.';
}

/** In-memory plan executor. Plans do not survive an IDE restart. */
@injectable()
export class NukePlanServiceImpl implements NukePlanService, Disposable {
    protected readonly plans = new Map<string, NukePlan>();
    protected readonly onDidChangeEmitter = new Emitter<void>();

    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    constructor(
        @inject(NukeCapabilityRegistry) protected readonly registry: NukeCapabilityRegistry,
        @inject(NukeUndoService) protected readonly undoService: NukeUndoService,
        @inject(NukeChangeHistory) protected readonly history: NukeChangeHistory
    ) {}

    async preview(draft: NukePlanDraft, context: NukeCapabilityContext): Promise<NukePlanPreviewResult> {
        const findings: NukePlanFinding[] = [];
        const warnings: string[] = [];
        const fail = (message: string, stepId?: string, capability?: string): NukePlanPreviewResult => {
            findings.push({
                severity: 'error',
                message,
                ...(stepId !== undefined ? { stepId } : {}),
                ...(capability !== undefined ? { capability } : {})
            });
            return { ok: false, findings, warnings };
        };

        if (!context || typeof context !== 'object') {
            return fail('A capability context is required to preview a plan.');
        }
        if (!draft || typeof draft !== 'object') {
            return fail('A plan draft is required.');
        }
        const title = typeof draft.title === 'string' ? draft.title.trim() : '';
        const summary = typeof draft.summary === 'string' ? draft.summary.trim() : '';
        if (title.length === 0) {
            return fail('The plan title must be a non-empty string.');
        }
        if (summary.length === 0) {
            return fail('The plan summary must be a non-empty string.');
        }
        const steps = Array.isArray(draft.steps) ? draft.steps : [];
        if (steps.length === 0) {
            return fail('A plan needs at least one step.');
        }
        if (steps.length > NUKE_PLAN_MAX_STEPS) {
            return fail(`A plan supports at most ${NUKE_PLAN_MAX_STEPS} steps.`);
        }
        const explicitDomain = draft.domain === undefined ? undefined : typeof draft.domain === 'string' ? draft.domain.trim() : '';
        if (explicitDomain !== undefined && explicitDomain.length === 0) {
            return fail('domain must be a non-empty string when provided.');
        }

        const seenStepIds = new Set<string>();
        const domains = new Set<string>();
        const resolved: Array<{ draft: NukePlanStepDraft; preview: NukeCapability; domain: string }> = [];
        for (const entry of steps) {
            if (!entry || typeof entry !== 'object') {
                return fail('Each plan step must be an object.');
            }
            const stepId = typeof entry.id === 'string' ? entry.id.trim() : '';
            if (stepId.length === 0) {
                return fail('Each plan step needs a non-empty id.');
            }
            if (seenStepIds.has(stepId)) {
                return fail(`Duplicate plan step id "${stepId}".`, stepId);
            }
            seenStepIds.add(stepId);
            const stepTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
            if (stepTitle.length === 0) {
                return fail(`Step "${stepId}" needs a non-empty title.`, stepId);
            }
            const previewCapabilityId = typeof entry.previewCapability === 'string' ? entry.previewCapability.trim() : '';
            if (previewCapabilityId.length === 0) {
                return fail(`Step "${stepId}" needs a preview capability id.`, stepId);
            }
            const preview = this.getCapability(previewCapabilityId);
            if (!preview) {
                return fail(`Step "${stepId}" preview capability ${previewCapabilityId} is not registered.`, stepId, previewCapabilityId);
            }
            if (preview.risk !== 'read') {
                return fail(
                    `Step "${stepId}" preview capability ${previewCapabilityId} has risk ${preview.risk}; a plan may only preview with read capabilities.`,
                    stepId,
                    previewCapabilityId
                );
            }
            if (!this.isAvailable(preview, context)) {
                return fail(
                    `Step "${stepId}" preview capability ${previewCapabilityId} is not available in the current context.`,
                    stepId,
                    previewCapabilityId
                );
            }
            const domain = capabilityDomain(previewCapabilityId);
            if (!domain) {
                return fail(
                    `Step "${stepId}" preview capability ${previewCapabilityId} does not carry a capability domain.`,
                    stepId,
                    previewCapabilityId
                );
            }
            if (explicitDomain !== undefined && explicitDomain !== domain) {
                return fail(
                    `Step "${stepId}" belongs to domain ${domain}, not the requested domain ${explicitDomain}.`,
                    stepId,
                    previewCapabilityId
                );
            }
            domains.add(domain);
            if (entry.applyCapability !== undefined) {
                const applyCapabilityId = typeof entry.applyCapability === 'string' ? entry.applyCapability.trim() : '';
                if (applyCapabilityId.length === 0) {
                    return fail(`Step "${stepId}" applyCapability must be a non-empty string when provided.`, stepId);
                }
                const applyCapability = this.getCapability(applyCapabilityId);
                if (!applyCapability) {
                    return fail(`Step "${stepId}" apply capability ${applyCapabilityId} is not registered.`, stepId, applyCapabilityId);
                }
                if (applyCapability.risk === 'read') {
                    return fail(
                        `Step "${stepId}" apply capability ${applyCapabilityId} is read-only; plan steps need a write capability.`,
                        stepId,
                        applyCapabilityId
                    );
                }
                if (!this.isAvailable(applyCapability, context)) {
                    return fail(
                        `Step "${stepId}" apply capability ${applyCapabilityId} is not available in the current context.`,
                        stepId,
                        applyCapabilityId
                    );
                }
                const applyDomain = capabilityDomain(applyCapabilityId);
                if (applyDomain !== domain) {
                    return fail(
                        `Step "${stepId}" apply capability ${applyCapabilityId} belongs to a different domain.`,
                        stepId,
                        applyCapabilityId
                    );
                }
            }
            resolved.push({
                draft: {
                    id: stepId,
                    title: stepTitle,
                    previewCapability: previewCapabilityId,
                    previewInput: deepClone(entry.previewInput),
                    ...(entry.applyCapability !== undefined ? { applyCapability: entry.applyCapability.trim() } : {}),
                    ...(entry.applyInput !== undefined ? { applyInput: deepClone(entry.applyInput) } : {})
                },
                preview,
                domain
            });
        }
        if (domains.size !== 1) {
            return fail('A plan cannot mix capability domains; preview one domain per plan.');
        }
        const domain = explicitDomain ?? Array.from(domains)[0];

        const captured: NukePlanStep[] = [];
        const seenPreviewProposals = new Set<string>();
        const seenApplyProposals = new Set<string>();
        for (const entry of resolved) {
            let result: NukeCapabilityResult;
            try {
                result = await entry.preview.invoke(deepClone(entry.draft.previewInput), context);
            } catch (error) {
                return fail(
                    `Step "${entry.draft.id}" preview failed: ${errorMessage(error)}`,
                    entry.draft.id,
                    entry.draft.previewCapability
                );
            }
            if (!result || result.ok !== true) {
                return fail(
                    `Step "${entry.draft.id}" preview failed${result?.message ? `: ${result.message}` : '.'}`,
                    entry.draft.id,
                    entry.draft.previewCapability
                );
            }
            const changeSet = result.changeSet;
            if (!changeSet || typeof changeSet !== 'object' || Array.isArray(changeSet)) {
                return fail(`Step "${entry.draft.id}" preview did not return a changeSet.`, entry.draft.id, entry.draft.previewCapability);
            }
            const proposalId = typeof changeSet.id === 'string' ? changeSet.id : '';
            if (proposalId.trim().length === 0) {
                return fail(
                    `Step "${entry.draft.id}" preview returned a changeSet without an id.`,
                    entry.draft.id,
                    entry.draft.previewCapability
                );
            }
            const applyCapabilityId =
                (entry.draft.applyCapability !== undefined ? entry.draft.applyCapability.trim() : '') ||
                (typeof changeSet.applyCapability === 'string' ? changeSet.applyCapability.trim() : '');
            if (applyCapabilityId.length === 0) {
                return fail(
                    `Step "${entry.draft.id}" preview did not name an apply capability.`,
                    entry.draft.id,
                    entry.draft.previewCapability
                );
            }
            const applyCapability = this.getCapability(applyCapabilityId);
            if (!applyCapability) {
                return fail(
                    `Step "${entry.draft.id}" apply capability ${applyCapabilityId} is not registered.`,
                    entry.draft.id,
                    applyCapabilityId
                );
            }
            if (applyCapability.risk === 'read') {
                return fail(
                    `Step "${entry.draft.id}" apply capability ${applyCapabilityId} is read-only; plan steps need a write capability.`,
                    entry.draft.id,
                    applyCapabilityId
                );
            }
            if (!this.isAvailable(applyCapability, context)) {
                return fail(
                    `Step "${entry.draft.id}" apply capability ${applyCapabilityId} is not available in the current context.`,
                    entry.draft.id,
                    applyCapabilityId
                );
            }
            if (capabilityDomain(applyCapabilityId) !== entry.domain) {
                return fail(
                    `Step "${entry.draft.id}" apply capability ${applyCapabilityId} belongs to a different domain.`,
                    entry.draft.id,
                    applyCapabilityId
                );
            }
            const previewProposalKey = `${entry.draft.previewCapability}\u0000${proposalId}`;
            if (seenPreviewProposals.has(previewProposalKey)) {
                return fail(
                    `Step "${entry.draft.id}" reuses proposal ${proposalId} from ${entry.draft.previewCapability}.`,
                    entry.draft.id,
                    entry.draft.previewCapability
                );
            }
            seenPreviewProposals.add(previewProposalKey);
            const applyProposalKey = `${applyCapabilityId}\u0000${proposalId}`;
            if (seenApplyProposals.has(applyProposalKey)) {
                return fail(
                    `Step "${entry.draft.id}" would apply proposal ${proposalId} twice through ${applyCapabilityId}.`,
                    entry.draft.id,
                    applyCapabilityId
                );
            }
            seenApplyProposals.add(applyProposalKey);
            for (const warning of result.warnings ?? []) {
                warnings.push(`Step "${entry.draft.id}": ${warning}`);
            }
            captured.push({
                id: entry.draft.id,
                title: entry.draft.title,
                previewCapability: entry.draft.previewCapability,
                previewInput: deepClone(entry.draft.previewInput),
                ...(entry.draft.applyCapability !== undefined ? { applyCapability: entry.draft.applyCapability } : {}),
                ...(entry.draft.applyInput !== undefined ? { applyInput: deepClone(entry.draft.applyInput) } : {}),
                changeSet: deepClone(changeSet),
                proposalId,
                status: 'previewed'
            });
        }

        const now = Date.now();
        this.purgeExpiredPlans(now);
        const plan: NukePlan = {
            id: globalThis.crypto.randomUUID(),
            title,
            summary,
            steps: captured,
            status: 'previewed',
            createdAt: now,
            expiresAt: now + NUKE_PLAN_TTL_MS,
            context: buildPlanContextSnapshot(context),
            applyMode: 'sequential-rollback',
            domain
        };
        this.plans.set(plan.id, deepClone(plan));
        this.trimStoredPlans();
        this.onDidChangeEmitter.fire();
        return { ok: true, plan: deepClone(plan), findings, warnings };
    }

    async apply(planId: string, options: NukePlanApplyOptions): Promise<NukePlanApplyResult> {
        const plan = this.plans.get(planId);
        if (!plan) {
            return this.applyFailure('No plan with that id is stored. It may have expired or been replaced.');
        }
        if (!options || options.confirmed !== true) {
            return this.applyFailure('Applying a plan requires explicit confirmation.', plan);
        }
        if (plan.status === 'cancelled') {
            return this.applyFailure('This plan was cancelled and cannot be applied.', plan);
        }
        if (plan.status !== 'previewed') {
            const reason =
                plan.status === 'applying'
                    ? 'This plan is already being applied.'
                    : `This plan is ${plan.status} and cannot be applied again.`;
            return this.applyFailure(reason, plan);
        }
        const now = Date.now();
        if (plan.expiresAt !== undefined && now >= plan.expiresAt) {
            return this.applyFailure('This plan has expired. Preview it again before applying.', plan);
        }
        if (!options.context || typeof options.context !== 'object') {
            return this.applyFailure('The current capability context is required to apply a plan.', plan);
        }
        if (!plan.context || !matchesPlanContext(plan.context, options.context)) {
            return this.applyFailure(
                'The workspace or active documents changed since this plan was previewed. Preview it again before applying.',
                plan
            );
        }
        const preflight = this.preflightApply(plan, options.context);
        if (preflight) {
            return this.applyFailure(preflight.message, plan, preflight);
        }

        plan.status = 'applying';
        this.onDidChangeEmitter.fire();

        const applied: NukePlanStep[] = [];
        const appliedKeys = new Set<string>();
        let failedStep: NukePlanStep | undefined;
        for (const step of plan.steps) {
            const applyCapabilityId = this.resolveStepApplyCapability(step);
            const applyCapability = applyCapabilityId ? this.getCapability(applyCapabilityId) : undefined;
            if (!applyCapabilityId || !applyCapability) {
                failedStep = step;
                this.markStepFailed(step, `Apply capability ${applyCapabilityId ?? '(missing)'} is no longer registered.`);
                break;
            }
            if (applyCapability.risk === 'read') {
                failedStep = step;
                this.markStepFailed(step, `Apply capability ${applyCapabilityId} is read-only.`);
                break;
            }
            const proposalId = step.proposalId ?? '';
            const applyKey = `${applyCapabilityId}\u0000${proposalId}`;
            if (appliedKeys.has(applyKey)) {
                failedStep = step;
                this.markStepFailed(step, `Proposal ${proposalId} would be applied twice.`);
                break;
            }
            appliedKeys.add(applyKey);
            const input = step.applyInput !== undefined ? step.applyInput : { proposalId };
            let result: NukeCapabilityResult;
            try {
                result = await applyCapability.invoke(deepClone(input), options.context);
            } catch (error) {
                failedStep = step;
                this.markStepFailed(step, `Apply failed: ${errorMessage(error)}`);
                break;
            }
            if (!result || result.ok !== true) {
                failedStep = step;
                this.markStepFailed(step, `Apply failed${result?.message ? `: ${result.message}` : '.'}`);
                break;
            }
            step.status = 'applied';
            step.error = undefined;
            if (typeof result.undoToken === 'string' && result.undoToken.length > 0) {
                step.undoToken = result.undoToken;
            }
            applied.push(step);
        }

        if (failedStep) {
            const rollback = await this.rollbackAppliedSteps(applied);
            plan.status = rollback.status === 'complete' || applied.length === 0 ? 'failed' : 'partial';
            this.recordRemainingStepChanges(plan, applied);
            this.onDidChangeEmitter.fire();
            const findings: NukePlanFinding[] = [
                {
                    severity: 'error',
                    message: failedStep.error ?? `Step "${failedStep.title}" failed.`,
                    stepId: failedStep.id
                }
            ];
            for (const rollbackError of rollback.errors) {
                findings.push({ severity: 'error', message: rollbackError });
            }
            const rollbackNote = this.describeRollback(rollback.status);
            return {
                ok: false,
                plan: deepClone(plan),
                appliedStepIds: applied.map((step) => step.id),
                failedStepId: failedStep.id,
                rollback: rollback.status,
                rollbackErrors: rollback.errors,
                findings,
                message: `Plan stopped at step "${failedStep.title}". ${failedStep.error ?? 'The step failed.'} ${rollbackNote}`
            };
        }

        const missingTokenSteps = applied.filter((step) => !step.undoToken);
        if (missingTokenSteps.length > 0) {
            plan.status = 'partial';
            this.recordRemainingStepChanges(plan, applied);
            this.onDidChangeEmitter.fire();
            const findings: NukePlanFinding[] = missingTokenSteps.map((step) => ({
                severity: 'error',
                message: `Step "${step.title}" applied without an undo token and cannot be undone.`,
                stepId: step.id
            }));
            return {
                ok: false,
                plan: deepClone(plan),
                appliedStepIds: applied.map((step) => step.id),
                rollback: 'none',
                rollbackErrors: [],
                findings,
                message: 'All steps applied, but at least one step returned no undo token. The plan is only partially undoable.'
            };
        }

        const planUndoToken = this.registerPlanUndo(plan, applied);
        plan.status = 'applied';
        this.history.record({
            token: planUndoToken,
            title: plan.title,
            domain: plan.domain ?? 'unknown',
            planId: plan.id
        });
        this.onDidChangeEmitter.fire();
        return {
            ok: true,
            plan: deepClone(plan),
            appliedStepIds: applied.map((step) => step.id),
            rollback: 'none',
            rollbackErrors: [],
            undoToken: planUndoToken,
            findings: [],
            message: `Applied ${applied.length} plan step(s).`
        };
    }

    get(planId: string): NukePlan | undefined {
        const plan = this.plans.get(planId);
        return plan ? deepClone(plan) : undefined;
    }

    list(): readonly NukePlan[] {
        return Array.from(this.plans.values())
            .sort((left, right) => right.createdAt - left.createdAt)
            .map((plan) => deepClone(plan));
    }

    cancel(planId: string): void {
        const plan = this.plans.get(planId);
        if (!plan || (plan.status !== 'previewed' && plan.status !== 'draft')) {
            return;
        }
        plan.status = 'cancelled';
        this.onDidChangeEmitter.fire();
    }

    dispose(): void {
        this.plans.clear();
        this.onDidChangeEmitter.dispose();
    }

    /** Resolve a capability without letting a broken registry escape the service. */
    protected getCapability(capabilityId: string): NukeCapability | undefined {
        try {
            return this.registry.get(capabilityId);
        } catch {
            return undefined;
        }
    }

    /** A capability with a throwing or false `when` predicate is unavailable. */
    protected isAvailable(capability: NukeCapability, context: NukeCapabilityContext): boolean {
        if (!capability.when) {
            return true;
        }
        try {
            return capability.when(context) === true;
        } catch {
            return false;
        }
    }

    /** Prefer the explicit step capability; otherwise use the captured change set's capability. */
    protected resolveStepApplyCapability(step: NukePlanStep): string | undefined {
        const explicit = step.applyCapability?.trim();
        if (explicit) {
            return explicit;
        }
        const captured = step.changeSet?.applyCapability?.trim();
        return captured ? captured : undefined;
    }

    /** Reject a broken stored plan before the first write. */
    protected preflightApply(plan: NukePlan, context: NukeCapabilityContext): NukePlanFinding | undefined {
        const domain = plan.domain ?? (plan.steps[0] ? capabilityDomain(plan.steps[0].previewCapability) : undefined);
        if (!domain) {
            return { severity: 'error', message: 'The plan does not carry a capability domain.' };
        }
        const seen = new Set<string>();
        for (const step of plan.steps) {
            if (step.status !== 'previewed') {
                return { severity: 'error', message: `Step "${step.title}" is ${step.status} and cannot be applied.`, stepId: step.id };
            }
            if (!step.changeSet || !step.proposalId) {
                return { severity: 'error', message: `Step "${step.title}" has no captured preview.`, stepId: step.id };
            }
            const applyCapabilityId = this.resolveStepApplyCapability(step);
            if (!applyCapabilityId) {
                return { severity: 'error', message: `Step "${step.title}" does not name an apply capability.`, stepId: step.id };
            }
            const applyCapability = this.getCapability(applyCapabilityId);
            if (!applyCapability) {
                return {
                    severity: 'error',
                    message: `Step "${step.title}" apply capability ${applyCapabilityId} is not registered.`,
                    stepId: step.id,
                    capability: applyCapabilityId
                };
            }
            if (applyCapability.risk === 'read') {
                return {
                    severity: 'error',
                    message: `Step "${step.title}" apply capability ${applyCapabilityId} is read-only.`,
                    stepId: step.id,
                    capability: applyCapabilityId
                };
            }
            if (!this.isAvailable(applyCapability, context)) {
                return {
                    severity: 'error',
                    message: `Step "${step.title}" apply capability ${applyCapabilityId} is not available in the current context.`,
                    stepId: step.id,
                    capability: applyCapabilityId
                };
            }
            if (capabilityDomain(applyCapabilityId) !== domain) {
                return {
                    severity: 'error',
                    message: `Step "${step.title}" belongs to a different capability domain.`,
                    stepId: step.id,
                    capability: applyCapabilityId
                };
            }
            const key = `${applyCapabilityId}\u0000${step.proposalId}`;
            if (seen.has(key)) {
                return {
                    severity: 'error',
                    message: `Proposal ${step.proposalId} would be applied twice through ${applyCapabilityId}.`,
                    stepId: step.id,
                    capability: applyCapabilityId
                };
            }
            seen.add(key);
        }
        return undefined;
    }

    /** Reverse the completed steps, newest first, through their undo tokens. */
    protected async rollbackAppliedSteps(steps: readonly NukePlanStep[]): Promise<{ status: NukePlanRollback; errors: string[] }> {
        if (steps.length === 0) {
            return { status: 'none', errors: [] };
        }
        const errors: string[] = [];
        let undone = 0;
        let attempted = 0;
        for (const step of [...steps].reverse()) {
            if (!step.undoToken) {
                errors.push(`Step "${step.title}" has no undo token and cannot be rolled back.`);
                step.error = 'This step was applied but returned no undo token, so it cannot be rolled back.';
                continue;
            }
            attempted++;
            let result: NukeCapabilityResult;
            try {
                result = await this.undoService.undo(step.undoToken);
            } catch (error) {
                result = { ok: false, message: errorMessage(error) };
            }
            if (result.ok) {
                undone++;
                step.status = 'skipped';
                step.error = 'Rolled back after a later step failed.';
                step.undoToken = undefined;
            } else {
                const message = result.message ?? 'The change could not be undone.';
                errors.push(`Step "${step.title}" could not be rolled back: ${message}`);
                step.error = `Rollback failed: ${message}`;
            }
        }
        if (undone === steps.length) {
            return { status: 'complete', errors: [] };
        }
        if (undone > 0 || attempted < steps.length) {
            return { status: 'partial', errors };
        }
        return { status: 'failed', errors };
    }

    /** Register one plan-level undo that redeems every step token in reverse order. */
    protected registerPlanUndo(plan: NukePlan, steps: readonly NukePlanStep[]): string {
        const entries = [...steps]
            .reverse()
            .map((step) => ({ title: step.title, token: step.undoToken ?? '' }))
            .filter((entry) => entry.token.length > 0);
        return this.undoService.register({
            title: `Undo ${plan.title}`,
            undo: async (): Promise<NukeCapabilityResult> => {
                const errors: string[] = [];
                for (const entry of entries) {
                    let result: NukeCapabilityResult;
                    try {
                        result = await this.undoService.undo(entry.token);
                    } catch (error) {
                        result = { ok: false, message: errorMessage(error) };
                    }
                    if (!result.ok) {
                        errors.push(`Step "${entry.title}": ${result.message ?? 'The change could not be undone.'}`);
                    }
                }
                if (errors.length > 0) {
                    return { ok: false, message: `The plan could not be fully undone. ${errors.join(' ')}` };
                }
                return { ok: true, message: `Undid ${entries.length} plan step(s).` };
            }
        });
    }

    /** Record the tokens that remain applied after a partial apply or rollback. */
    protected recordRemainingStepChanges(plan: NukePlan, steps: readonly NukePlanStep[]): void {
        const domain = plan.domain ?? 'unknown';
        for (const step of steps) {
            if (step.status !== 'applied' || !step.undoToken) {
                continue;
            }
            this.history.record({
                token: step.undoToken,
                title: `${plan.title}: ${step.title}`,
                domain,
                planId: plan.id,
                stepId: step.id
            });
        }
    }

    protected markStepFailed(step: NukePlanStep, message: string): void {
        step.status = 'failed';
        step.error = message;
    }

    protected describeRollback(status: NukePlanRollback): string {
        switch (status) {
            case 'complete':
                return 'Every completed step was rolled back.';
            case 'partial':
                return 'Only some completed steps could be rolled back.';
            case 'failed':
                return 'The completed steps could not be rolled back.';
            default:
                return 'No completed step needed a rollback.';
        }
    }

    protected applyFailure(message: string, plan?: NukePlan, finding?: NukePlanFinding): NukePlanApplyResult {
        return {
            ok: false,
            ...(plan ? { plan: deepClone(plan) } : {}),
            appliedStepIds: [],
            rollback: 'none',
            rollbackErrors: [],
            findings: [finding ?? { severity: 'error', message }],
            message
        };
    }

    protected purgeExpiredPlans(now: number): void {
        for (const [id, plan] of this.plans) {
            if (plan.expiresAt !== undefined && plan.expiresAt <= now) {
                this.plans.delete(id);
            }
        }
    }

    protected trimStoredPlans(): void {
        while (this.plans.size > NUKE_PLAN_MAX_PLANS) {
            let oldest: string | undefined;
            for (const [id, plan] of this.plans) {
                if (plan.status !== 'applying') {
                    oldest = id;
                    break;
                }
            }
            if (oldest === undefined) {
                oldest = this.plans.keys().next().value;
            }
            if (oldest === undefined) {
                return;
            }
            this.plans.delete(oldest);
        }
    }
}
