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

/**
 * Results change-review panel for previewed finding fixes.
 *
 * The panel is a thin FESTIM adapter over the shared `NukeChangeSetReview`
 * surface. It lists finding-fix proposals from the shared
 * `FestimChangeProposalService`, so a preview created by the NukeAI chat appears
 * here without a second store. Apply runs through `nuke.festim.applyFindingFix`
 * only after the shared confirmation dialog; Cancel removes the pending
 * proposal and never writes. Recent applies come from the capability's undo
 * tokens and stay in memory for this session.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeChangeSetReview } from 'nuke-essentials/lib/theme/browser/components/nuke-plan-review';
import { NukePanel } from 'nuke-essentials/lib/theme/browser/components/nuke-panel';
import { NukeSection } from 'nuke-essentials/lib/theme/browser/components/nuke-form';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import type { FestimAiReviewService, FestimRecentAiChange } from '../../../capabilities/festim-ai-review-service';
import type { FestimChangeProposal } from '../../../capabilities/festim-change-proposal-service';
import { buildFindingFixCard } from './ai-review-model';

/** Props for {@link FestimAiReviewPanel}. */
export interface FestimAiReviewPanelProps {
    /** Shared service that owns proposals, apply, and undo for this session. */
    readonly service: FestimAiReviewService;
}

function PendingReview(props: {
    proposal: FestimChangeProposal;
    busy: boolean;
    error?: string;
    onApply: () => void;
    onCancel: () => void;
}): React.ReactElement {
    const card = buildFindingFixCard(props.proposal);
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

/** Render pending finding fixes and the session's recent applied fixes. */
export function FestimAiReviewPanel(props: FestimAiReviewPanelProps): React.ReactElement | null {
    const [revision, setRevision] = React.useState(0);
    const [busyId, setBusyId] = React.useState<string | undefined>(undefined);
    const [error, setError] = React.useState<{ proposalId?: string; message: string } | undefined>(undefined);
    const [applied, setApplied] = React.useState<string | undefined>(undefined);

    React.useEffect(() => {
        const subscription = props.service.onDidChange(() => setRevision((value) => value + 1));
        return () => subscription.dispose();
    }, [props.service]);
    void revision;

    const pending = [...props.service.getPendingFindingFixes(), ...props.service.getPendingScopedChanges()];
    const recent = props.service.getRecentChanges();
    if (pending.length === 0 && recent.length === 0) {
        return null;
    }

    const apply = async (proposal: FestimChangeProposal): Promise<void> => {
        setBusyId(proposal.id);
        setError(undefined);
        setApplied(undefined);
        try {
            const result = await props.service.applyProposal(proposal);
            if (!result.ok) {
                setError({ proposalId: proposal.id, message: result.message ?? 'The change could not be applied.' });
            } else {
                setApplied(`Applied: ${proposal.summary}`);
            }
        } finally {
            setBusyId(undefined);
        }
    };

    const undo = async (change: FestimRecentAiChange): Promise<void> => {
        setBusyId(change.token);
        setError(undefined);
        setApplied(undefined);
        try {
            const result = await props.service.undo(change.token);
            if (!result.ok) {
                setError({ message: result.message ?? 'The change could not be undone.' });
            } else {
                setApplied(`Undid: ${change.title}`);
            }
        } finally {
            setBusyId(undefined);
        }
    };

    const cancel = (proposal: FestimChangeProposal): void => {
        props.service.cancelProposal(proposal.id);
        setApplied(undefined);
        setError(undefined);
    };

    return (
        <NukePanel title="NukeAI changes" className="festim-ai-review-panel">
            <NukeSection title="Changes ready to review" icon="hubot">
                <p className="festim-hint">
                    A NukeAI change preview appears here. The diff is scoped to its authoring domain and is stored in the same proposal
                    service as the chat card; nothing is written until you confirm Apply.
                </p>
                {error !== undefined && error.proposalId === undefined && (
                    <div className="festim-info-banner festim-ai-review-error" role="alert">
                        <i className="codicon codicon-error" aria-hidden="true" />
                        <div>
                            <strong>Could not apply the change</strong>
                            <p>{error.message}</p>
                        </div>
                    </div>
                )}
                {applied !== undefined && (
                    <div className="festim-info-banner festim-ai-review-applied" role="status">
                        <i className="codicon codicon-pass-filled" aria-hidden="true" />
                        <div>
                            <strong>{applied}</strong>
                            <p>Review the case or undo the change from the recent list below.</p>
                        </div>
                    </div>
                )}
                {pending.length === 0 ? (
                    <p className="festim-hint">No change preview is waiting. Use Fix with AI on a finding to create one.</p>
                ) : (
                    <div className="festim-ai-review-list" role="list">
                        {pending.map((proposal) => (
                            <div role="listitem" key={proposal.id}>
                                <PendingReview
                                    proposal={proposal}
                                    busy={busyId === proposal.id}
                                    error={error?.proposalId === proposal.id ? error.message : undefined}
                                    onApply={() => void apply(proposal)}
                                    onCancel={() => cancel(proposal)}
                                />
                            </div>
                        ))}
                    </div>
                )}
            </NukeSection>
            {recent.length > 0 && (
                <NukeSection title="Recent AI changes" icon="history">
                    <ul className="festim-ai-recent-list" aria-label="Recent AI changes">
                        {recent.map((change) => (
                            <li key={change.token} className={change.undoAvailable ? '' : 'is-unavailable'}>
                                <span className="festim-ai-recent-title">{change.title}</span>
                                <Tooltip
                                    content={
                                        change.undoAvailable
                                            ? 'Undo this applied change in the current IDE session.'
                                            : 'This change can no longer be undone; the token expired or was already used.'
                                    }
                                    position="left"
                                >
                                    <button
                                        type="button"
                                        className="theia-button secondary small festim-ai-recent-undo"
                                        onClick={() => void undo(change)}
                                        disabled={!change.undoAvailable || busyId === change.token}
                                        aria-label={`Undo ${change.title}`}
                                    >
                                        <i
                                            className={`codicon codicon-${busyId === change.token ? 'sync codicon-spin' : 'discard'}`}
                                            aria-hidden="true"
                                        />
                                        {change.undoAvailable ? 'Undo' : 'Unavailable'}
                                    </button>
                                </Tooltip>
                            </li>
                        ))}
                    </ul>
                    <p className="festim-hint">Undo tokens are in memory for this IDE session only; they never survive a reload.</p>
                </NukeSection>
            )}
        </NukePanel>
    );
}
