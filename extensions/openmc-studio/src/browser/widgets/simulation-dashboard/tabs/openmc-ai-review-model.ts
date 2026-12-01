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
 * Pure view models for the OpenMC shared AI review panel.
 *
 * Maps the existing proposal and plan stores onto the nuke-essentials review
 * shapes. Nothing here writes state, calls a capability, or imports nuke-ai.
 *
 * @module openmc-studio/browser/widgets/simulation-dashboard/tabs
 */

import type { NukePlan, NukePlanStep } from 'nuke-core/lib/common/nuke-plan-protocol';
import type {
    NukeReviewChangeSetLike,
    NukeReviewConfirmationLike,
    NukeReviewFindingLike,
    NukeReviewPlanLike,
    NukeReviewProvenanceLike,
    NukeReviewStepLike,
    NukeReviewValidationLike
} from 'nuke-essentials/lib/theme/browser/components/nuke-plan-review-model';
import type { OpenMCChangeProposal, OpenMCChangeScope, OpenMCValidationCounts } from '../../../capabilities/openmc-change-proposal-service';

/** One proposal mapped onto the shared change-set review surface. */
export interface OpenMcProposalReviewCard {
    readonly changeSet: NukeReviewChangeSetLike;
    readonly validationBefore?: NukeReviewValidationLike;
    readonly validationAfter?: NukeReviewValidationLike;
    readonly provenance: NukeReviewProvenanceLike;
    readonly findings: readonly NukeReviewFindingLike[];
    readonly confirmation: NukeReviewConfirmationLike;
}

/** User-facing label for one OpenMC proposal scope. */
export const OPENMC_REVIEW_SCOPE_LABELS: Readonly<Record<OpenMCChangeScope, string>> = Object.freeze({
    settings: 'settings',
    materials: 'materials',
    tallies: 'tallies',
    project: 'project metadata',
    dagmc: 'DAGMC geometry',
    geometry: 'CSG geometry',
    sources: 'sources'
});

/** Map stored validation counts onto the shared review shape. */
export function toOpenMcReviewValidation(counts: OpenMCValidationCounts | undefined): NukeReviewValidationLike | undefined {
    return counts === undefined ? undefined : { errors: counts.errors, warnings: counts.warnings, valid: counts.valid };
}

/** Build the shared change-set review model for one pending proposal. */
export function buildOpenMcProposalReviewCard(proposal: OpenMCChangeProposal): OpenMcProposalReviewCard {
    const scopeLabel = OPENMC_REVIEW_SCOPE_LABELS[proposal.scope] ?? proposal.scope;
    const provenance = proposal.provenance;
    const matched = provenance?.matchedIssue !== undefined;
    const entryCount = proposal.changes.length;
    const findingFix = proposal.kind === 'finding-fix';
    const changeSet: NukeReviewChangeSetLike = {
        id: proposal.id,
        title: proposal.summary,
        summary: `${entryCount} scoped ${scopeLabel} state ${entryCount === 1 ? 'entry' : 'entries'} will change. ${
            matched ? 'Matched the active validation result.' : 'Review the values before applying.'
        }`,
        domain: 'OpenMC',
        changes: proposal.changes
    };
    const finding = proposal.finding;
    const findings: readonly NukeReviewFindingLike[] =
        finding === undefined
            ? []
            : [
                  {
                      severity: finding.severity ?? 'info',
                      message: finding.message.length > 0 ? finding.message : finding.category,
                      capability: findingFix ? 'nuke.openmc.suggestFindingFix' : 'nuke.openmc.preview'
                  }
              ];
    const detail = [
        `Scoped to ${scopeLabel}.`,
        provenance !== undefined ? `Source: ${provenance.source}.` : '',
        provenance?.matchedBy !== undefined ? `Matched by ${provenance.matchedBy}.` : ''
    ]
        .filter((line) => line.length > 0)
        .join(' ');
    return {
        changeSet,
        ...(provenance !== undefined
            ? {
                  validationBefore: toOpenMcReviewValidation(provenance.validationBefore),
                  validationAfter: toOpenMcReviewValidation(provenance.validationAfter)
              }
            : {}),
        provenance: {
            source: findingFix ? 'NukeAI finding-fix preview' : 'OpenMC change preview',
            detail,
            ...(provenance !== undefined ? { matchedValidationIssue: matched } : {})
        },
        findings,
        confirmation: {
            title: findingFix ? 'Apply finding fix?' : 'Apply OpenMC change?',
            summary: proposal.summary,
            details: `Apply writes only the ${scopeLabel} slice and registers an in-session undo token. Nothing is written before this confirmation.`
        }
    };
}

/** Map one plan step onto the shared review step shape. */
export function buildOpenMcPlanReviewStep(step: NukePlanStep): NukeReviewStepLike {
    return {
        id: step.id,
        title: step.title,
        status: step.status,
        ...(step.error !== undefined ? { error: step.error } : {}),
        changes: step.changeSet?.changes ?? [],
        provenance: {
            source: step.previewCapability,
            ...(step.proposalId !== undefined ? { detail: `Proposal ${step.proposalId}.` } : {})
        }
    };
}

/** Build the shared plan review model for one previewed setup plan. */
export function buildOpenMcPlanReview(plan: NukePlan): NukeReviewPlanLike {
    return {
        id: plan.id,
        title: plan.title,
        summary: plan.summary,
        status: plan.status,
        domain: 'OpenMC',
        steps: plan.steps.map(buildOpenMcPlanReviewStep)
    };
}
