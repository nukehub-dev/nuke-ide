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
 * Simulation-tab review panel for previewed OpenMC changes.
 *
 * The panel is a thin OpenMC adapter over the shared
 * `NukeChangeSetReview`/`NukePlanReview` surfaces. It lists proposals from the
 * existing `OpenMCChangeProposalService` and setup plans from `NukePlanService`,
 * so a preview created by the NukeAI chat appears here without a second store.
 * Apply runs through the matching confirmation-gated capability; Cancel never
 * writes. Recent applies keep their in-session undo tokens.
 *
 * The existing chat result cards remain the fallback for previews opened from
 * the chat; this panel only adds the shared surface in the dashboard.
 *
 * @module openmc-studio/browser/widgets/simulation-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeChangeSetReview, NukePlanReview } from 'nuke-essentials/lib/theme/browser/components/nuke-plan-review';
import { NukePanel } from 'nuke-essentials/lib/theme/browser/components/nuke-panel';
import { NukeSection } from 'nuke-essentials/lib/theme/browser/components/nuke-form';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import type { OpenMCAiReviewService, OpenMcAiRecentChange } from '../../../capabilities/openmc-ai-review-service';
import type { OpenMCChangeProposal } from '../../../capabilities/openmc-change-proposal-service';
import type { NukePlan } from 'nuke-core/lib/common/nuke-plan-protocol';
import { buildOpenMcPlanReview, buildOpenMcProposalReviewCard } from './openmc-ai-review-model';
import './openmc-ai-review.css';

/** Props for {@link OpenMcAiReviewPanel}. */
export interface OpenMcAiReviewPanelProps {
    /** Shared service that owns proposals, plans, apply, and undo for this session. */
    readonly service: OpenMCAiReviewService;
}

interface ReviewError {
    readonly key: string;
    readonly message: string;
}

function PendingProposalReview(props: {
    proposal: OpenMCChangeProposal;
    busy: boolean;
    error?: string;
    onApply: () => void;
    onCancel: () => void;
}): React.ReactElement {
    const card = buildOpenMcProposalReviewCard(props.proposal);
    return (
        <NukeChangeSetReview
            changeSet={card.changeSet}
            validationBefore={card.validationBefore}
            validationAfter={card.validationAfter}
            provenance={card.provenance}
            findings={card.findings}
            confirmation={card.confirmation}
            busy={props.busy}
            error={props.error}
            onApply={props.onApply}
            onCancel={props.onCancel}
        />
    );
}

function PendingPlanReview(props: {
    plan: NukePlan;
    busy: boolean;
    error?: string;
    onApply: () => void;
    onCancel: () => void;
}): React.ReactElement {
    return (
        <NukePlanReview
            plan={buildOpenMcPlanReview(props.plan)}
            busy={props.busy}
            error={props.error}
            onApply={props.onApply}
            onCancel={props.onCancel}
        />
    );
}

function RecentChangeRow(props: { change: OpenMcAiRecentChange; busy: boolean; onUndo: () => void }): React.ReactElement {
    const change = props.change;
    return (
        <li className={`openmc-ai-recent-item${change.undoAvailable ? '' : ' is-unavailable'}`}>
            <span className="openmc-ai-recent-title">{change.title}</span>
            <span className="openmc-ai-recent-domain">{change.domain}</span>
            <Tooltip
                content={
                    change.undoAvailable
                        ? 'Undo this applied OpenMC change in the current IDE session.'
                        : 'This change can no longer be undone; the token expired or was already used.'
                }
                position="left"
            >
                <button
                    type="button"
                    className="theia-button secondary small openmc-ai-recent-undo"
                    onClick={props.onUndo}
                    disabled={!change.undoAvailable || props.busy}
                    aria-label={`Undo ${change.title}`}
                >
                    <i className={`codicon codicon-${props.busy ? 'sync codicon-spin' : 'discard'}`} aria-hidden="true" />
                    {change.undoAvailable ? 'Undo' : 'Unavailable'}
                </button>
            </Tooltip>
        </li>
    );
}

/** Render pending OpenMC proposals, setup plans, and the session's applied changes. */
export function OpenMcAiReviewPanel(props: OpenMcAiReviewPanelProps): React.ReactElement | null {
    const [expanded, setExpanded] = React.useState(true);
    const [revision, setRevision] = React.useState(0);
    const [busyKey, setBusyKey] = React.useState<string | undefined>(undefined);
    const [error, setError] = React.useState<ReviewError | undefined>(undefined);
    const [applied, setApplied] = React.useState<string | undefined>(undefined);

    React.useEffect(() => {
        const subscription = props.service.onDidChange(() => setRevision((value) => value + 1));
        return () => subscription.dispose();
    }, [props.service]);
    void revision;

    const pendingProposals = props.service.getPendingProposals();
    const pendingPlans = props.service.getPendingPlans();
    const recent = props.service.getRecentChanges();
    const pendingCount = pendingProposals.length + pendingPlans.length;
    if (pendingCount === 0 && recent.length === 0) {
        return null;
    }

    const applyProposal = async (proposal: OpenMCChangeProposal): Promise<void> => {
        setBusyKey(`proposal:${proposal.id}`);
        setError(undefined);
        setApplied(undefined);
        try {
            const result = await props.service.applyProposal(proposal.id);
            if (!result.ok) {
                setError({
                    key: `proposal:${proposal.id}`,
                    message: result.message ?? 'The OpenMC change could not be applied.'
                });
            } else {
                setApplied(`Applied: ${proposal.summary}`);
            }
        } finally {
            setBusyKey(undefined);
        }
    };

    const applyPlan = async (plan: NukePlan): Promise<void> => {
        setBusyKey(`plan:${plan.id}`);
        setError(undefined);
        setApplied(undefined);
        try {
            const result = await props.service.applyPlan(plan.id);
            if (!result.ok) {
                setError({ key: `plan:${plan.id}`, message: result.message ?? 'The setup plan could not be applied.' });
            } else {
                setApplied(`Applied: ${plan.title}`);
            }
        } finally {
            setBusyKey(undefined);
        }
    };

    const undo = async (change: OpenMcAiRecentChange): Promise<void> => {
        setBusyKey(`undo:${change.token}`);
        setError(undefined);
        setApplied(undefined);
        try {
            const result = await props.service.undo(change.token);
            if (!result.ok) {
                setError({ key: `undo:${change.token}`, message: result.message ?? 'The change could not be undone.' });
            } else {
                setApplied(`Undid: ${change.title}`);
            }
        } finally {
            setBusyKey(undefined);
        }
    };

    const cancelProposal = (proposal: OpenMCChangeProposal): void => {
        props.service.cancelProposal(proposal.id);
        setApplied(undefined);
        setError(undefined);
    };

    const cancelPlan = (plan: NukePlan): void => {
        props.service.cancelPlan(plan.id);
        setApplied(undefined);
        setError(undefined);
    };

    return (
        <NukePanel title="AI review" className="openmc-ai-review-panel">
            <div className="openmc-ai-review-head">
                <button
                    type="button"
                    className="theia-button secondary small openmc-ai-review-toggle"
                    aria-expanded={expanded}
                    onClick={() => setExpanded((value) => !value)}
                >
                    <i className={`codicon codicon-chevron-${expanded ? 'down' : 'right'}`} aria-hidden="true" />
                    {expanded ? 'Hide review' : 'Show review'}
                </button>
                <span className="openmc-ai-review-count">
                    {pendingCount === 0
                        ? `${recent.length} recent ${recent.length === 1 ? 'change' : 'changes'}`
                        : `${pendingCount} ready for review`}
                </span>
            </div>
            {expanded && (
                <>
                    {error !== undefined && error.key.startsWith('undo:') && (
                        <div className="openmc-ai-review-error" role="alert">
                            <i className="codicon codicon-error" aria-hidden="true" />
                            <span>{error.message}</span>
                        </div>
                    )}
                    {applied !== undefined && (
                        <div className="openmc-ai-review-applied" role="status">
                            <i className="codicon codicon-pass-filled" aria-hidden="true" />
                            <span>{applied}</span>
                        </div>
                    )}
                    <NukeSection title="Previewed changes" icon="hubot">
                        {pendingCount === 0 ? (
                            <p className="openmc-ai-review-hint">
                                No OpenMC preview is waiting. Use Fix with AI on a validation finding or ask NukeAI for a setup plan.
                            </p>
                        ) : (
                            <div className="openmc-ai-review-list" role="list">
                                {pendingProposals.map((proposal) => (
                                    <div role="listitem" key={proposal.id}>
                                        <PendingProposalReview
                                            proposal={proposal}
                                            busy={busyKey === `proposal:${proposal.id}`}
                                            error={error?.key === `proposal:${proposal.id}` ? error.message : undefined}
                                            onApply={() => void applyProposal(proposal)}
                                            onCancel={() => cancelProposal(proposal)}
                                        />
                                    </div>
                                ))}
                                {pendingPlans.map((plan) => (
                                    <div role="listitem" key={plan.id}>
                                        <PendingPlanReview
                                            plan={plan}
                                            busy={busyKey === `plan:${plan.id}`}
                                            error={error?.key === `plan:${plan.id}` ? error.message : undefined}
                                            onApply={() => void applyPlan(plan)}
                                            onCancel={() => cancelPlan(plan)}
                                        />
                                    </div>
                                ))}
                            </div>
                        )}
                    </NukeSection>
                    {recent.length > 0 && (
                        <NukeSection title="Recent AI changes" icon="history">
                            <ul className="openmc-ai-recent-list" aria-label="Recent OpenMC AI changes">
                                {recent.map((change) => (
                                    <RecentChangeRow
                                        key={change.token}
                                        change={change}
                                        busy={busyKey === `undo:${change.token}`}
                                        onUndo={() => void undo(change)}
                                    />
                                ))}
                            </ul>
                            <p className="openmc-ai-review-hint">
                                Undo tokens are in memory for this IDE session only; they never survive a reload.
                            </p>
                        </NukeSection>
                    )}
                </>
            )}
        </NukePanel>
    );
}
