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
 * Run Review card rendered directly above the primary Run action.
 *
 * The component is props-only: it reads the assembled review and forwards a
 * closed action to the dashboard. It never probes, saves, or launches.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeBadge, NukeSection, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { describeFindingLocation } from '../../common/openfoam-evidence';
import type { OpenFOAMReviewFinding } from '../../common/openfoam-evidence';
import {
    reviewLocationAction,
    type OpenFOAMReviewAction,
    type OpenFOAMReviewEstimate,
    type OpenFOAMReviewGroup,
    type OpenFOAMReviewNextAction,
    type OpenFOAMReviewSource,
    type OpenFOAMReviewState,
    type OpenFOAMRunReview
} from '../../common/openfoam-review';
import './openfoam-run-review.css';

export interface OpenFOAMRunReviewProps {
    review: OpenFOAMRunReview;
    /** Resolve a row or primary action against the dashboard's existing surfaces. */
    onAction?(action: OpenFOAMReviewNextAction): void;
    /** Optional NukeAI explanation for one finding. */
    onAskFinding?(finding: OpenFOAMReviewFinding): void;
    /** Optional NukeAI review of the whole run. */
    onAskReview?(): void;
    /** Clipboard override; the default uses `navigator.clipboard`. */
    copyText?(text: string): void | Promise<void>;
    /** Narrow-dock presentation that hides optional provenance detail. */
    compact?: boolean;
}

const STATE_LABEL: Record<OpenFOAMReviewState, string> = {
    'unsaved-draft': 'Unsaved draft',
    'built-matching': 'Built mesh',
    'stale-build': 'Stale build',
    unchecked: 'Build unchecked'
};

const STATE_TONE: Record<OpenFOAMReviewState, string> = {
    'unsaved-draft': 'openfoam-tone-warning',
    'built-matching': 'openfoam-tone-ok',
    'stale-build': 'openfoam-tone-warning',
    unchecked: 'openfoam-tone-muted'
};

const SEVERITY_TONE: Record<OpenFOAMReviewFinding['severity'], string> = {
    error: 'severity-error',
    warning: 'severity-warning',
    info: 'severity-info'
};

function formatNumber(value: number | undefined): string {
    return value === undefined || !Number.isFinite(value) ? 'Not set' : String(value);
}

function estimateText(estimate: OpenFOAMReviewEstimate): { text: string; hint?: string; muted: boolean } {
    if (estimate.state === 'unavailable') {
        return { text: estimate.reason, muted: true };
    }
    const text = `${formatNumber(estimate.value)} ${estimate.unit}`;
    return { text, ...(estimate.detail === undefined ? {} : { hint: estimate.detail }), muted: false };
}

function timeText(review: OpenFOAMRunReview): string {
    const { endTime, deltaT, unit } = review.summary.time;
    if (endTime === undefined && deltaT === undefined) {
        return 'Not set';
    }
    const parts: string[] = [];
    if (endTime !== undefined) {
        parts.push(`End ${formatNumber(endTime)} ${unit}`);
    }
    if (deltaT !== undefined) {
        parts.push(`Δt ${formatNumber(deltaT)} ${unit}`);
    }
    return parts.join(' · ');
}

function writeText(review: OpenFOAMRunReview): string {
    const { writeInterval, unit, writeControl } = review.summary.time;
    const estimate = review.estimates.writes;
    if (writeInterval === undefined) {
        return 'Not set';
    }
    const cadence = `Every ${formatNumber(writeInterval)} ${unit}`;
    if (estimate.state === 'available') {
        return `${cadence} · ${formatNumber(estimate.value)} ${estimate.unit}`;
    }
    return writeControl === undefined ? cadence : `${cadence} · ${writeControl}`;
}

function sourceDetail(source: OpenFOAMReviewSource): string | undefined {
    switch (source.kind) {
        case 'validation':
            return undefined;
        case 'readiness':
            return source.action;
        case 'build':
            return source.buildId;
        case 'runtime':
            return source.remoteHost ?? source.pythonCommand ?? source.bashrc;
        case 'run':
            return source.runId;
        case 'live-stream':
            return source.jobId;
    }
}

function copyWithClipboard(text: string, override?: (text: string) => void | Promise<void>): Promise<void> {
    if (override !== undefined) {
        return Promise.resolve(override(text));
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
        return navigator.clipboard.writeText(text);
    }
    return Promise.resolve();
}

function FindingRow({
    finding,
    onAction,
    onAskFinding,
    copyText
}: {
    finding: OpenFOAMReviewFinding;
    onAction?: (action: OpenFOAMReviewNextAction) => void;
    onAskFinding?: (finding: OpenFOAMReviewFinding) => void;
    copyText?: (text: string) => void | Promise<void>;
}): React.ReactElement {
    const [copied, setCopied] = React.useState(false);
    const location = finding.location;
    const action: OpenFOAMReviewAction | undefined =
        location !== undefined
            ? reviewLocationAction(location)
            : finding.source === 'Live solver stream'
              ? { kind: 'open-live-log', label: 'Show live solver log' }
              : undefined;
    const evidence = finding.evidence;
    return (
        <li className={`openfoam-finding severity-${finding.severity}`}>
            <div className="openfoam-finding-head">
                <NukeBadge className={`openfoam-severity ${SEVERITY_TONE[finding.severity]}`}>{finding.severity}</NukeBadge>
                <code className="openfoam-finding-code">{finding.code}</code>
                {finding.source !== undefined && <span className="openfoam-review-source">{finding.source}</span>}
            </div>
            <span className="openfoam-finding-message">{finding.message}</span>
            {finding.suggestion !== undefined && <span className="openfoam-finding-suggestion">{finding.suggestion}</span>}
            {evidence !== undefined && (
                <div className="openfoam-review-evidence">
                    <code>{evidence}</code>
                    <Tooltip content="Copy evidence" position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary openfoam-review-copy"
                            aria-label={`Copy evidence for ${finding.code}`}
                            onClick={() => {
                                void (async () => {
                                    try {
                                        await copyWithClipboard(evidence, copyText);
                                        setCopied(true);
                                    } catch {
                                        setCopied(false);
                                    }
                                })();
                            }}
                        >
                            <i className="codicon codicon-copy" aria-hidden="true" />
                            <span className="openfoam-review-copied" role="status">
                                {copied ? 'Copied' : ''}
                            </span>
                        </button>
                    </Tooltip>
                </div>
            )}
            {(location !== undefined || (action !== undefined && onAction !== undefined) || onAskFinding !== undefined) && (
                <div className="openfoam-review-location-row">
                    {location !== undefined && <span className="openfoam-finding-path">{describeFindingLocation(location)}</span>}
                    {action !== undefined && onAction !== undefined && (
                        <button type="button" className="theia-button secondary" onClick={() => onAction(action)}>
                            {action.label}
                        </button>
                    )}
                    {onAskFinding !== undefined && (
                        <button type="button" className="theia-button secondary" onClick={() => onAskFinding(finding)}>
                            Explain with NukeAI
                        </button>
                    )}
                </div>
            )}
        </li>
    );
}

function ReviewGroup({
    group,
    onAction,
    onAskFinding,
    copyText
}: {
    group: OpenFOAMReviewGroup;
    onAction?: (action: OpenFOAMReviewNextAction) => void;
    onAskFinding?: (finding: OpenFOAMReviewFinding) => void;
    copyText?: (text: string) => void | Promise<void>;
}): React.ReactElement {
    return (
        <div className="openfoam-review-group">
            <h4 className="openfoam-review-group-title">
                {group.label}
                <NukeBadge className="openfoam-tone-muted">{group.findings.length}</NukeBadge>
            </h4>
            <ul className="openfoam-findings" aria-label={`${group.label} findings`}>
                {group.findings.map((finding, index) => (
                    <FindingRow
                        key={`${finding.code}-${index}`}
                        finding={finding}
                        onAction={onAction}
                        onAskFinding={onAskFinding}
                        copyText={copyText}
                    />
                ))}
            </ul>
        </div>
    );
}

function primaryAction(
    review: OpenFOAMRunReview,
    onAction: ((action: OpenFOAMReviewNextAction) => void) | undefined
): { action: OpenFOAMReviewAction; handler?: () => void } | undefined {
    const action = review.nextAction;
    // A ready review keeps the existing Run control as the single primary
    // action; the card repeats the reviewed inputs and blockers above it.
    if (action.kind === 'none' || action.kind === 'run') {
        return undefined;
    }
    return { action, handler: onAction === undefined ? undefined : () => onAction(action) };
}

/**
 * Render the reviewed inputs, blocked findings, estimates, and one next action.
 */
export function OpenFOAMRunReview({
    review,
    onAction,
    onAskFinding,
    onAskReview,
    copyText,
    compact = false
}: OpenFOAMRunReviewProps): React.ReactElement {
    const primary = primaryAction(review, onAction);
    const cells = estimateText(review.estimates.cells);
    const writes = estimateText(review.estimates.writes);
    const groups = (
        <div className="openfoam-review-groups">
            {review.groups.map((group) => (
                <ReviewGroup key={group.stage} group={group} onAction={onAction} onAskFinding={onAskFinding} copyText={copyText} />
            ))}
        </div>
    );
    return (
        <NukeSection title="Run review" icon="checklist" className="openfoam-section openfoam-run-review">
            <div className={`openfoam-review${compact ? ' is-compact' : ''}`}>
                <div className="openfoam-review-head">
                    <div className="openfoam-review-headline-block">
                        <p className="openfoam-review-headline" role="status" aria-live="polite">
                            {review.summary.headline}
                        </p>
                        {review.summary.detail !== undefined && <p className="openfoam-hint">{review.summary.detail}</p>}
                    </div>
                    <div className="openfoam-review-badges">
                        <NukeBadge className={STATE_TONE[review.state]}>{STATE_LABEL[review.state]}</NukeBadge>
                        {review.superseded && <NukeBadge className="openfoam-tone-warning">Superseded</NukeBadge>}
                    </div>
                </div>

                <dl className="openfoam-summary-grid openfoam-review-summary">
                    <div className="openfoam-summary-row">
                        <dt>Reviewed</dt>
                        <dd>{review.summary.subject}</dd>
                    </div>
                    <div className="openfoam-summary-row">
                        <dt>Solver</dt>
                        <dd>{review.summary.solver}</dd>
                    </div>
                    <div className="openfoam-summary-row">
                        <dt>Target</dt>
                        <dd>{review.summary.target.label}</dd>
                    </div>
                    <div className="openfoam-summary-row">
                        <dt>Ranks</dt>
                        <dd>{formatNumber(review.summary.ranks)}</dd>
                    </div>
                    {review.summary.toolchain !== undefined && (
                        <div className="openfoam-summary-row">
                            <dt>Toolchain</dt>
                            <dd>{review.summary.toolchain}</dd>
                        </div>
                    )}
                    <div className="openfoam-summary-row">
                        <dt>Mesh</dt>
                        <dd className={review.summary.mesh.ready ? 'openfoam-tone-ok' : 'openfoam-tone-warning'}>
                            {review.summary.mesh.label}
                            {review.summary.mesh.detail !== undefined && (
                                <span className="openfoam-hint"> {review.summary.mesh.detail}</span>
                            )}
                        </dd>
                    </div>
                    <div className="openfoam-summary-row">
                        <dt>Time</dt>
                        <dd>{timeText(review)}</dd>
                    </div>
                    <div className="openfoam-summary-row">
                        <dt>Writes</dt>
                        <dd>{writeText(review)}</dd>
                    </div>
                    <div className="openfoam-summary-row">
                        <dt>Cells</dt>
                        <dd className={cells.muted ? 'openfoam-tone-muted' : undefined}>
                            {cells.text}
                            {cells.hint !== undefined && <span className="openfoam-hint"> {cells.hint}</span>}
                        </dd>
                    </div>
                    <div className="openfoam-summary-row">
                        <dt>Planned writes</dt>
                        <dd className={writes.muted ? 'openfoam-tone-muted' : undefined}>
                            {writes.text}
                            {writes.hint !== undefined && <span className="openfoam-hint"> {writes.hint}</span>}
                        </dd>
                    </div>
                    <div className="openfoam-summary-row">
                        <dt>Findings</dt>
                        <dd>
                            {review.summary.counts.error} error · {review.summary.counts.warning} warning · {review.summary.counts.info}{' '}
                            info
                        </dd>
                    </div>
                </dl>

                {(primary !== undefined || onAskReview !== undefined) && (
                    <div className="openfoam-action-row openfoam-review-primary">
                        {primary !== undefined && (
                            <button
                                type="button"
                                className="theia-button primary"
                                disabled={primary.handler === undefined}
                                onClick={primary.handler}
                            >
                                {primary.action.label}
                            </button>
                        )}
                        {onAskReview !== undefined && (
                            <button type="button" className="theia-button secondary" onClick={onAskReview}>
                                Review with NukeAI
                            </button>
                        )}
                        {primary !== undefined && review.nextAction.kind !== 'run' && (
                            <span className="openfoam-hint">The existing Run action stays available after this step is resolved.</span>
                        )}
                    </div>
                )}

                {review.groups.length === 0 ? (
                    <p className="openfoam-hint">No setup, runtime, mesh, or solver findings were reported for these inputs.</p>
                ) : review.blockers.length > 0 ? (
                    groups
                ) : (
                    <details className="openfoam-details openfoam-review-details">
                        <summary>
                            Review details ({review.groups.reduce((count, group) => count + group.findings.length, 0)} findings)
                        </summary>
                        {groups}
                    </details>
                )}

                {review.sources.length > 0 && (
                    <div className="openfoam-review-sources">
                        <span className="openfoam-hint">Evidence</span>
                        <ul aria-label="Review evidence sources">
                            {review.sources.map((source, index) => {
                                const detail = sourceDetail(source);
                                return (
                                    <li key={`${source.kind}-${index}`}>
                                        <span>{source.label}</span>
                                        {detail !== undefined && <code>{detail}</code>}
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                )}
            </div>
        </NukeSection>
    );
}
