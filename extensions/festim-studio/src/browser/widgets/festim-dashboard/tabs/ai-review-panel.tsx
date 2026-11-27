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
 * The panel lists finding-fix proposals from the shared
 * `FestimChangeProposalService`, so a preview created by the NukeAI chat appears
 * here without a second store. Apply runs through `nuke.festim.applyFindingFix`
 * only after an explicit confirmation; Cancel removes the pending proposal and
 * never writes. Recent applies come from the capability's undo tokens and stay
 * in memory for this session.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeDialog, NukePanel, NukeSection, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimAiReviewService, FestimRecentAiChange } from '../../../capabilities/festim-ai-review-service';
import type { FestimChangeProposal } from '../../../capabilities/festim-change-proposal-service';
import { buildFindingFixReview, FestimChangeReviewRow, FestimFindingFixReview, formatValidationTransition } from './ai-review-model';

/** Props for {@link FestimAiReviewPanel}. */
export interface FestimAiReviewPanelProps {
    /** Shared service that owns proposals, apply, and undo for this session. */
    readonly service: FestimAiReviewService;
}

function ChangeRow(props: { row: FestimChangeReviewRow }): React.ReactElement {
    return (
        <li className="festim-ai-change-row">
            <div className="festim-ai-change-row-head">
                <span className={`festim-ai-change-kind kind-${props.row.kind}`}>{props.row.kind}</span>
                <strong>{props.row.label}</strong>
                <code>{props.row.path}</code>
            </div>
            {props.row.fields.length > 0 && (
                <dl className="festim-ai-change-fields">
                    {props.row.fields.map((field) => (
                        <div key={field.key}>
                            <dt>{field.key}</dt>
                            <dd>
                                <span className="festim-ai-change-before">{field.before ?? '—'}</span>
                                <i className="codicon codicon-arrow-right" aria-hidden="true" />
                                <span className="festim-ai-change-after">{field.after ?? '—'}</span>
                            </dd>
                        </div>
                    ))}
                </dl>
            )}
        </li>
    );
}

function PendingReview(props: {
    review: FestimFindingFixReview;
    busy: boolean;
    onApply: () => void;
    onCancel: () => void;
}): React.ReactElement {
    const transition = formatValidationTransition(props.review.validationBefore, props.review.validationAfter);
    const finding = props.review.finding;
    return (
        <article className="festim-ai-review-card" aria-label={`Finding fix: ${props.review.summary}`}>
            <header className="festim-ai-review-card-head">
                <div>
                    <strong>{props.review.summary}</strong>
                    <span className="festim-ai-review-scope">{props.review.scope}</span>
                </div>
                <span className="festim-ai-review-provenance">
                    <i className="codicon codicon-hubot" aria-hidden="true" /> Previewed by NukeAI
                </span>
            </header>
            {finding !== undefined && (
                <div className="festim-ai-review-finding">
                    <span className={`festim-ai-review-severity severity-${finding.severity ?? 'info'}`}>
                        {finding.severity ?? 'finding'}
                    </span>
                    {finding.code !== undefined && <code>{finding.code}</code>}
                    <span>{finding.message ?? finding.path ?? finding.category}</span>
                </div>
            )}
            <div className="festim-ai-review-validation">
                <span>
                    {props.review.matchedValidationIssue === true
                        ? 'Matched the active validation result'
                        : 'No exact active-case match; review the values'}
                </span>
                {transition !== undefined && <span className="festim-ai-review-transition">{transition}</span>}
            </div>
            <ul className="festim-ai-change-list">
                {props.review.rows.map((row) => (
                    <ChangeRow key={row.path} row={row} />
                ))}
            </ul>
            <div className="festim-ai-review-card-actions">
                <Tooltip content="Discard this preview. Cancel never writes to the case." position="top">
                    <button type="button" className="theia-button secondary small" onClick={props.onCancel} disabled={props.busy}>
                        Cancel
                    </button>
                </Tooltip>
                <Tooltip content="Review the diff once more, then apply this scoped fix with undo." position="top">
                    <button type="button" className="theia-button primary small" onClick={props.onApply} disabled={props.busy}>
                        <i className={`codicon codicon-${props.busy ? 'sync codicon-spin' : 'check'}`} aria-hidden="true" />
                        {props.busy ? 'Applying…' : 'Apply'}
                    </button>
                </Tooltip>
            </div>
        </article>
    );
}

/** Render pending finding fixes and the session's recent applied fixes. */
export function FestimAiReviewPanel(props: FestimAiReviewPanelProps): React.ReactElement | null {
    const [revision, setRevision] = React.useState(0);
    const [confirming, setConfirming] = React.useState<FestimChangeProposal | undefined>(undefined);
    const [busyId, setBusyId] = React.useState<string | undefined>(undefined);
    const [error, setError] = React.useState<string | undefined>(undefined);
    const [applied, setApplied] = React.useState<string | undefined>(undefined);

    React.useEffect(() => {
        const subscription = props.service.onDidChange(() => setRevision((value) => value + 1));
        return () => subscription.dispose();
    }, [props.service]);
    void revision;

    const pending = props.service.getPendingFindingFixes();
    const recent = props.service.getRecentChanges();
    if (pending.length === 0 && recent.length === 0) {
        return null;
    }

    const apply = async (proposal: FestimChangeProposal): Promise<void> => {
        setBusyId(proposal.id);
        setError(undefined);
        setApplied(undefined);
        try {
            const result = await props.service.applyFindingFix(proposal.id);
            if (!result.ok) {
                setError(result.message ?? 'The finding fix could not be applied.');
            } else {
                setApplied(`Applied: ${proposal.summary}`);
            }
            setConfirming(undefined);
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
                setError(result.message ?? 'The change could not be undone.');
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

    const confirmingReview = confirming !== undefined ? buildFindingFixReview(confirming) : undefined;

    return (
        <React.Fragment>
            <NukePanel title="NukeAI changes" className="festim-ai-review-panel">
                <NukeSection title="Finding fixes ready to review" icon="hubot">
                    <p className="festim-hint">
                        A NukeAI finding-fix preview appears here. The diff is scoped to the finding category and is stored in the same
                        proposal service as the chat card; nothing is written until you confirm Apply.
                    </p>
                    {error !== undefined && (
                        <div className="festim-info-banner festim-ai-review-error" role="alert">
                            <i className="codicon codicon-error" aria-hidden="true" />
                            <div>
                                <strong>Could not update the finding fix</strong>
                                <p>{error}</p>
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
                        <p className="festim-hint">No finding-fix preview is waiting. Use Fix with AI on a finding to create one.</p>
                    ) : (
                        <div className="festim-ai-review-list" role="list">
                            {pending.map((proposal) => {
                                const review = buildFindingFixReview(proposal);
                                return (
                                    <div role="listitem" key={proposal.id}>
                                        <PendingReview
                                            review={review}
                                            busy={busyId === proposal.id}
                                            onApply={() => setConfirming(proposal)}
                                            onCancel={() => cancel(proposal)}
                                        />
                                    </div>
                                );
                            })}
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
                                                ? 'Undo this applied finding fix in the current IDE session.'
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
            {confirming !== undefined && confirmingReview !== undefined && (
                <NukeDialog
                    title="Apply finding fix?"
                    onClose={() => setConfirming(undefined)}
                    maxWidth={560}
                    className="festim-ai-review-confirm"
                    footer={
                        <div className="festim-ai-review-confirm-footer">
                            <span className="festim-ai-review-footer-spacer" />
                            <button type="button" className="theia-button secondary" onClick={() => setConfirming(undefined)}>
                                Cancel
                            </button>
                            <button
                                type="button"
                                className="theia-button primary"
                                onClick={() => void apply(confirming)}
                                disabled={busyId === confirming.id}
                            >
                                <i
                                    className={`codicon codicon-${busyId === confirming.id ? 'sync codicon-spin' : 'check'}`}
                                    aria-hidden="true"
                                />
                                {busyId === confirming.id ? 'Applying…' : 'Apply fix'}
                            </button>
                        </div>
                    }
                >
                    <div className="festim-ai-review-confirm-body">
                        <p>
                            <strong>{confirming.summary}</strong>
                        </p>
                        <p>
                            Scope: <code>{confirming.scope}</code> · {confirmingReview.rows.length} changed state{' '}
                            {confirmingReview.rows.length === 1 ? 'entry' : 'entries'}.
                        </p>
                        {formatValidationTransition(confirmingReview.validationBefore, confirmingReview.validationAfter) !== undefined && (
                            <p>
                                Validation:{' '}
                                {formatValidationTransition(confirmingReview.validationBefore, confirmingReview.validationAfter)}
                            </p>
                        )}
                        <p className="festim-hint">
                            Apply writes only the scoped slice, re-checks the active case, and registers an in-session undo token. Cancel
                            does nothing.
                        </p>
                    </div>
                </NukeDialog>
            )}
        </React.Fragment>
    );
}
