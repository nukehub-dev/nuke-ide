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
 * Nuke Plan Protocol
 *
 * Neutral type contract for a multi-step change plan. A plan collects the
 * previews of several scoped changes from one domain, exposes them for review,
 * applies them in order after explicit confirmation, and groups their undo
 * tokens behind one plan-level entry.
 *
 * The protocol has no AI, CAD, FESTIM, OpenMC, or visualizer dependency. The
 * browser executor lives in `nuke-core/src/browser/capabilities/nuke-plan-service.ts`.
 *
 * @module nuke-core/common
 */

import type { NukeCapabilityContext, NukeChangeSet } from './nuke-capability-protocol';

/** Lifecycle of a stored plan. */
export type NukePlanStatus = 'draft' | 'previewed' | 'applying' | 'applied' | 'partial' | 'failed' | 'cancelled';

/** Lifecycle of one plan step. `skipped` means the step is not applied, including a rolled-back step. */
export type NukePlanStepStatus = 'pending' | 'previewed' | 'applied' | 'failed' | 'skipped';

/** How the executor applies a plan. */
export type NukePlanApplyMode = 'sequential-rollback' | 'domain-atomic';

/** Outcome of rolling back the completed steps after an apply failure. */
export type NukePlanRollback = 'none' | 'complete' | 'partial' | 'failed';

/** Severity of a plan finding. */
export type NukePlanFindingSeverity = 'error' | 'warning' | 'info';

/** One human-readable preview or apply problem. */
export interface NukePlanFinding {
    readonly severity: NukePlanFindingSeverity;
    readonly message: string;
    /** Step the finding belongs to, when known. */
    readonly stepId?: string;
    /** Capability involved in the finding, when known. */
    readonly capability?: string;
}

/**
 * Bounded ambient-state snapshot used to reject an apply after the workspace or
 * the active domain documents changed.
 */
export interface NukePlanContextSnapshot {
    /** Absolute workspace roots, sorted and deduplicated. */
    readonly workspaceRoots: readonly string[];
    /** Active CAD / FESTIM / OpenMC / dataset paths, sorted and deduplicated. */
    readonly activePaths: readonly string[];
    /** Stable hash over {@link workspaceRoots} and {@link activePaths}. */
    readonly hash: string;
}

/** One previewed change inside a plan. */
export interface NukePlanStep {
    /** Stable local id, unique inside the plan. */
    readonly id: string;
    /** Human label for the step. */
    readonly title: string;
    /** Read capability that produced the change set (preview). */
    readonly previewCapability: string;
    /** Input passed to the preview capability. */
    readonly previewInput: unknown;
    /** Write capability that applies the preview; defaults to `changeSet.applyCapability`. */
    readonly applyCapability?: string;
    /** Optional extra apply input; `{ proposalId }` is the default. */
    readonly applyInput?: unknown;
    /** Captured preview result. */
    changeSet?: NukeChangeSet;
    /** Captured proposal id (normally `changeSet.id`). */
    proposalId?: string;
    /** Current step state. */
    status: NukePlanStepStatus;
    /** Human-readable failure or rollback note. */
    error?: string;
    /** Per-step undo token after apply. */
    undoToken?: string;
}

/** A stored multi-step plan. */
export interface NukePlan {
    readonly id: string;
    readonly title: string;
    readonly summary: string;
    readonly steps: readonly NukePlanStep[];
    status: NukePlanStatus;
    readonly createdAt: number;
    readonly expiresAt?: number;
    /** Context snapshot captured during preview. */
    readonly context?: NukePlanContextSnapshot;
    /** Apply strategy chosen by the executor. */
    readonly applyMode: NukePlanApplyMode;
    /** Capability domain shared by every step, for grouping and history. */
    readonly domain?: string;
}

/** One step supplied to {@link NukePlanDraft}. */
export interface NukePlanStepDraft {
    /** Stable local id, unique inside the plan. */
    readonly id: string;
    /** Human label for the step. */
    readonly title: string;
    /** Read capability that produces the change set. */
    readonly previewCapability: string;
    /** Input passed to the preview capability. */
    readonly previewInput: unknown;
    /** Optional write capability override; defaults to the preview's `changeSet.applyCapability`. */
    readonly applyCapability?: string;
    /** Optional extra apply input; `{ proposalId }` is the default. */
    readonly applyInput?: unknown;
}

/** Input for previewing a new plan. */
export interface NukePlanDraft {
    readonly title: string;
    readonly summary: string;
    /** Explicit capability domain; derived from the capabilities when omitted. */
    readonly domain?: string;
    readonly steps: readonly NukePlanStepDraft[];
}

/** Compact plan projection for capability results and review cards. */
export interface NukePlanSummary {
    readonly id: string;
    readonly title: string;
    readonly summary: string;
    readonly status: NukePlanStatus;
    readonly domain?: string;
    readonly stepCount: number;
    readonly createdAt: number;
    readonly expiresAt?: number;
}

/** Result of previewing a plan draft. */
export interface NukePlanPreviewResult {
    readonly ok: boolean;
    readonly plan?: NukePlan;
    readonly findings: readonly NukePlanFinding[];
    readonly warnings: readonly string[];
}

/** Options for applying a stored plan. */
export interface NukePlanApplyOptions {
    /** Must be exactly `true`; a missing confirmation never applies. */
    readonly confirmed: boolean;
    /** Current context, compared with the preview snapshot before any write. */
    readonly context: NukeCapabilityContext;
}

/** Result of applying a stored plan. */
export interface NukePlanApplyResult {
    readonly ok: boolean;
    readonly plan?: NukePlan;
    /** Step ids that were applied successfully, even when later rolled back. */
    readonly appliedStepIds: readonly string[];
    readonly failedStepId?: string;
    readonly rollback: NukePlanRollback;
    /** Human-readable rollback problems. */
    readonly rollbackErrors: readonly string[];
    /** Plan-level undo token, issued only for a fully applied and fully undoable plan. */
    readonly undoToken?: string;
    readonly findings: readonly NukePlanFinding[];
    /** Human-readable apply summary. */
    readonly message?: string;
}

/** Maximum number of steps in one plan. */
export const NUKE_PLAN_MAX_STEPS = 8;

/** Time a previewed plan stays applicable. */
export const NUKE_PLAN_TTL_MS = 10 * 60 * 1000;

/** Maximum number of stored plans; the oldest plan is dropped first. */
export const NUKE_PLAN_MAX_PLANS = 20;

/** Project a plan into the compact summary carried by capability results. */
export function summarizeNukePlan(plan: NukePlan): NukePlanSummary {
    return {
        id: plan.id,
        title: plan.title,
        summary: plan.summary,
        status: plan.status,
        ...(plan.domain !== undefined ? { domain: plan.domain } : {}),
        stepCount: plan.steps.length,
        createdAt: plan.createdAt,
        ...(plan.expiresAt !== undefined ? { expiresAt: plan.expiresAt } : {})
    };
}
