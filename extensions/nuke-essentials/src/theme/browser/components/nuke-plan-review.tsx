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
 * Shared presentational review surfaces for previewed plans and change sets.
 *
 * Hosts map the neutral plan/change-set protocols into the structural view
 * models from `nuke-plan-review-model.ts` and pass their own apply/cancel/undo
 * callbacks. Apply always opens an explicit confirmation dialog; Cancel never
 * writes. Domain-specific impact (CAD build/ghost, FESTIM validation) enters
 * through the `renderDomainSection` slot, so this module imports no domain code
 * and no AI package.
 */

import * as React from '@theia/core/shared/react';
import { NukeDialog } from './nuke-dialog';
import { Tooltip } from './tooltip';
import {
    formatNukeReviewConfirmation,
    groupNukeReviewChanges,
    summarizeNukeReview,
    validationTransition,
    type NukeReviewChangeSetLike,
    type NukeReviewConfirmationLike,
    type NukeReviewFindingLike,
    type NukeReviewPathGroup,
    type NukeReviewPlanLike,
    type NukeReviewProvenanceLike,
    type NukeReviewStepLike,
    type NukeReviewSummary,
    type NukeReviewValidationLike
} from './nuke-plan-review-model';

export type {
    NukeReviewChangeKindLike,
    NukeReviewChangeLike,
    NukeReviewChangeSetLike,
    NukeReviewConfirmationLike,
    NukeReviewFindingLike,
    NukeReviewPlanLike,
    NukeReviewProvenanceLike,
    NukeReviewStepLike,
    NukeReviewSummary,
    NukeReviewValidationLike
} from './nuke-plan-review-model';

/** Props for {@link NukePlanReview}. */
export interface NukePlanReviewProps {
    /** Structured plan view model mapped from the neutral plan protocol. */
    readonly plan: NukeReviewPlanLike;
    /** Opaque undo token, when the host has one. */
    readonly undoToken?: string;
    /** Whether the token can still be redeemed; `false` renders a disabled Undo. */
    readonly undoAvailable?: boolean;
    /** True while the host applies the plan. */
    readonly busy?: boolean;
    /** Apply or preview failure text; rendered as an alert. */
    readonly error?: string;
    /** Success line shown after Apply; enables the recent-change affordance. */
    readonly appliedMessage?: string;
    /** Copy overrides for the apply confirmation dialog. */
    readonly confirmation?: NukeReviewConfirmationLike;
    /** Domain-specific review content (CAD build impact, ghost preview, approval). */
    readonly renderDomainSection?: (stepId: string) => React.ReactNode;
    /** Extra class on the review root. */
    readonly className?: string;
    /** Host apply callback, invoked only after the confirmation dialog. */
    readonly onApply?: () => void;
    /** Host cancel callback; never applies. */
    readonly onCancel?: () => void;
    /** Host undo callback for the last applied change. */
    readonly onUndo?: () => void;
    /** Host dismiss callback for a preview that should not be applied. */
    readonly onDismiss?: () => void;
}

/** Props for {@link NukeChangeSetReview}. */
export interface NukeChangeSetReviewProps {
    /** Structured change-set view model mapped from the neutral protocol. */
    readonly changeSet: NukeReviewChangeSetLike;
    readonly validationBefore?: NukeReviewValidationLike;
    readonly validationAfter?: NukeReviewValidationLike;
    readonly provenance?: NukeReviewProvenanceLike;
    readonly warnings?: readonly string[];
    readonly findings?: readonly NukeReviewFindingLike[];
    readonly undoToken?: string;
    readonly undoAvailable?: boolean;
    readonly busy?: boolean;
    readonly error?: string;
    readonly appliedMessage?: string;
    readonly confirmation?: NukeReviewConfirmationLike;
    /** Extra class on the review root. */
    readonly className?: string;
    readonly onApply?: () => void;
    readonly onCancel?: () => void;
    readonly onUndo?: () => void;
    readonly onDismiss?: () => void;
}

/** Props for the exported confirmation dialog; normally used through the surfaces. */
export interface NukeReviewConfirmationProps {
    readonly title: string;
    readonly summary: NukeReviewSummary;
    readonly domain?: string;
    readonly confirmation?: NukeReviewConfirmationLike;
    readonly busy?: boolean;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
}

function statusClass(status: string): string {
    const normalized = status
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-');
    return normalized.length > 0 ? normalized : 'unknown';
}

function statusLabel(status: string): string {
    return status.trim().length > 0 ? status : 'unknown';
}

function severityClass(severity: string): string {
    const normalized = severity
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-');
    return normalized.length > 0 ? normalized : 'info';
}

function ProvenanceLine(props: { readonly provenance?: NukeReviewProvenanceLike }): React.ReactElement | null {
    const provenance = props.provenance;
    if (provenance === undefined) {
        return null;
    }
    const source = provenance.source?.trim();
    const detail = provenance.detail?.trim();
    const matched = provenance.matchedValidationIssue === true;
    if ((source === undefined || source.length === 0) && (detail === undefined || detail.length === 0) && !matched) {
        return null;
    }
    return (
        <div className="nuke-review-provenance">
            <span className="codicon codicon-info" aria-hidden="true" />
            {source !== undefined && source.length > 0 && <span className="nuke-review-provenance-source">{source}</span>}
            {detail !== undefined && detail.length > 0 && <span className="nuke-review-provenance-detail">{detail}</span>}
            {matched && <span className="nuke-review-provenance-match">matched active validation</span>}
        </div>
    );
}

function WarningsList(props: { readonly warnings?: readonly string[]; readonly label: string }): React.ReactElement | null {
    const warnings = props.warnings;
    if (warnings === undefined || warnings.length === 0) {
        return null;
    }
    return (
        <ul className="nuke-review-warnings" aria-label={props.label}>
            {warnings.map((warning, index) => (
                <li key={`${index}-${warning}`}>
                    <span className="codicon codicon-warning" aria-hidden="true" />
                    <span>{warning}</span>
                </li>
            ))}
        </ul>
    );
}

function FindingsList(props: {
    readonly findings?: readonly NukeReviewFindingLike[];
    readonly steps: readonly NukeReviewStepLike[];
    readonly label: string;
}): React.ReactElement | null {
    const findings = props.findings;
    if (findings === undefined || findings.length === 0) {
        return null;
    }
    return (
        <ul className="nuke-review-findings" aria-label={props.label}>
            {findings.map((finding, index) => {
                const stepTitle = finding.stepId !== undefined ? props.steps.find((step) => step.id === finding.stepId)?.title : undefined;
                return (
                    <li key={`${index}-${finding.message}`} className="nuke-review-finding">
                        <span className={`nuke-review-severity severity-${severityClass(finding.severity)}`}>{finding.severity}</span>
                        <span className="nuke-review-finding-message">{finding.message}</span>
                        {stepTitle !== undefined && <span className="nuke-review-finding-step">{stepTitle}</span>}
                        {finding.capability !== undefined && <code className="nuke-review-finding-capability">{finding.capability}</code>}
                    </li>
                );
            })}
        </ul>
    );
}

function PathGroupView(props: { readonly group: NukeReviewPathGroup }): React.ReactElement {
    const group = props.group;
    return (
        <div className="nuke-review-path-group">
            <div className="nuke-review-path-head">
                <strong className="nuke-review-path-label">{group.label}</strong>
                <code className="nuke-review-path">{group.path}</code>
            </div>
            <ul className="nuke-review-change-list">
                {group.changes.map((change, index) => (
                    <li key={`${change.kind}-${index}`} className={`nuke-review-change kind-${statusClass(change.kind)}`}>
                        <div className="nuke-review-change-head">
                            <span className={`nuke-review-kind kind-${statusClass(change.kind)}`}>{change.kind}</span>
                        </div>
                        {change.fields.length === 0 ? (
                            <p className="nuke-review-no-fields">No leaf values changed.</p>
                        ) : (
                            <dl className="nuke-review-fields">
                                {change.fields.map((field) => (
                                    <div key={field.key} className="nuke-review-field">
                                        <dt>{field.key}</dt>
                                        <dd>
                                            <span className="nuke-review-before">{field.before ?? '\u2014'}</span>
                                            <span className="codicon codicon-arrow-right nuke-review-arrow" aria-hidden="true" />
                                            <span className="nuke-review-after">{field.after ?? '\u2014'}</span>
                                        </dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                    </li>
                ))}
            </ul>
        </div>
    );
}

function StepView(props: {
    readonly step: NukeReviewStepLike;
    readonly showTitle: boolean;
    readonly renderDomainSection?: (stepId: string) => React.ReactNode;
}): React.ReactElement {
    const step = props.step;
    const transition = validationTransition(step.validationBefore, step.validationAfter);
    const groups = groupNukeReviewChanges(step.changes);
    const domainSection = props.renderDomainSection?.(step.id);
    return (
        <section className="nuke-review-step" aria-label={step.title}>
            {props.showTitle && (
                <header className="nuke-review-step-head">
                    <span className={`nuke-review-status status-${statusClass(step.status)}`}>{statusLabel(step.status)}</span>
                    <h4 className="nuke-review-step-title">{step.title}</h4>
                </header>
            )}
            {step.error !== undefined && (
                <div className="nuke-review-error" role="alert">
                    <span className="codicon codicon-error" aria-hidden="true" />
                    <span>{step.error}</span>
                </div>
            )}
            {transition !== undefined && (
                <div className="nuke-review-validation">
                    <span className="nuke-review-validation-label">Validation</span>
                    <span className="nuke-review-validation-transition">{transition}</span>
                </div>
            )}
            <ProvenanceLine provenance={step.provenance} />
            {groups.length === 0 ? (
                <p className="nuke-review-empty">No state changes in this step.</p>
            ) : (
                groups.map((group) => <PathGroupView key={group.path} group={group} />)
            )}
            <WarningsList warnings={step.warnings} label={`${step.title} warnings`} />
            <FindingsList findings={step.findings} steps={[step]} label={`${step.title} findings`} />
            {domainSection !== undefined && domainSection !== null && <div className="nuke-review-domain-section">{domainSection}</div>}
        </section>
    );
}

/**
 * Confirmation dialog for Apply. Exported so hosts and tests can render the
 * exact summary; the surfaces open it only after the user activates Apply.
 */
export const NukeReviewConfirmation: React.FC<NukeReviewConfirmationProps> = ({
    title,
    summary,
    domain,
    confirmation,
    busy = false,
    onCancel,
    onConfirm
}) => {
    const destructiveCount = confirmation?.destructiveCount ?? summary.destructiveCount;
    const counts = destructiveCount === summary.destructiveCount ? summary : { ...summary, destructiveCount };
    return (
        <NukeDialog
            title={confirmation?.title ?? 'Apply changes?'}
            onClose={onCancel}
            maxWidth={560}
            className="nuke-review-confirm"
            footer={
                <div className="nuke-review-confirm-footer">
                    <button type="button" className="theia-button secondary" onClick={onCancel} disabled={busy}>
                        {confirmation?.cancelLabel ?? 'Cancel'}
                    </button>
                    <button type="button" className="theia-button primary nuke-review-confirm-apply" onClick={onConfirm} disabled={busy}>
                        <span className={`codicon ${busy ? 'codicon-sync codicon-spin' : 'codicon-check'}`} aria-hidden="true" />
                        {busy ? 'Applying\u2026' : (confirmation?.applyLabel ?? 'Apply')}
                    </button>
                </div>
            }
        >
            <div className="nuke-review-confirm-body">
                <p>
                    <strong>{confirmation?.summary ?? `Apply \u201c${title}\u201d?`}</strong>
                </p>
                <p className="nuke-review-confirm-counts">{formatNukeReviewConfirmation(counts, domain)}</p>
                {destructiveCount > 0 && (
                    <p className="nuke-review-confirm-destructive">
                        {`This removes ${destructiveCount === 1 ? 'one entry' : `${destructiveCount} entries`}. Undo is only available while the host keeps the token.`}
                    </p>
                )}
                {confirmation?.details !== undefined && <p className="nuke-review-confirm-details">{confirmation.details}</p>}
                <p className="nuke-review-confirm-note">
                    {confirmation?.applyLabel ?? 'Apply'} writes the reviewed changes. {confirmation?.cancelLabel ?? 'Cancel'} does nothing.
                </p>
            </div>
        </NukeDialog>
    );
};

interface NukeReviewSurfaceProps {
    readonly reviewKey: string;
    readonly rootClassName: string;
    readonly title: string;
    readonly summary: string;
    readonly status: string;
    readonly domain?: string;
    readonly provenance?: NukeReviewProvenanceLike;
    readonly steps: readonly NukeReviewStepLike[];
    readonly findings?: readonly NukeReviewFindingLike[];
    readonly warnings?: readonly string[];
    readonly undoToken?: string;
    readonly undoAvailable?: boolean;
    readonly busy?: boolean;
    readonly error?: string;
    readonly appliedMessage?: string;
    readonly confirmation?: NukeReviewConfirmationLike;
    readonly renderDomainSection?: (stepId: string) => React.ReactNode;
    readonly className?: string;
    readonly showStepTitles: boolean;
    readonly onApply?: () => void;
    readonly onCancel?: () => void;
    readonly onUndo?: () => void;
    readonly onDismiss?: () => void;
}

const NukeReviewSurface: React.FC<NukeReviewSurfaceProps> = (props) => {
    const [confirming, setConfirming] = React.useState(false);

    React.useEffect(() => {
        setConfirming(false);
    }, [props.reviewKey]);

    if (props.steps.length === 0) {
        return null;
    }

    const counts = summarizeNukeReview({ domain: props.domain, steps: props.steps });
    const applied = props.appliedMessage ?? (props.status === 'applied' ? 'Changes applied.' : undefined);
    const showUndo =
        props.onUndo !== undefined &&
        (applied !== undefined || props.undoToken !== undefined || props.undoAvailable !== undefined || props.status === 'applied');
    const undoDisabled =
        props.busy === true || props.undoAvailable === false || (props.undoToken === undefined && props.undoAvailable !== true);
    const undoReason = undoDisabled
        ? 'Undo is unavailable for this change; the token expired, was already used, or the change was not applied.'
        : 'Undo this applied change.';
    const hasActions = props.onApply !== undefined || props.onCancel !== undefined || props.onDismiss !== undefined || showUndo;

    const confirm = (): void => {
        setConfirming(false);
        props.onApply?.();
    };

    return (
        <React.Fragment>
            <article
                className={`${props.rootClassName}${props.className !== undefined ? ` ${props.className}` : ''}`}
                aria-label={props.title}
                aria-busy={props.busy === true ? true : undefined}
            >
                <header className="nuke-review-header">
                    <div className="nuke-review-heading">
                        <h3 className="nuke-review-title">{props.title}</h3>
                        <span className={`nuke-review-status status-${statusClass(props.status)}`}>{statusLabel(props.status)}</span>
                        {props.domain !== undefined && props.domain.trim().length > 0 && (
                            <span className="nuke-review-domain">{props.domain}</span>
                        )}
                    </div>
                    <p className="nuke-review-summary">{props.summary}</p>
                    <p className="nuke-review-counts">{formatNukeReviewConfirmation(counts, props.domain)}</p>
                    <ProvenanceLine provenance={props.provenance} />
                </header>
                {props.error !== undefined && (
                    <div className="nuke-review-error" role="alert">
                        <span className="codicon codicon-error" aria-hidden="true" />
                        <span>{props.error}</span>
                    </div>
                )}
                {props.busy === true && (
                    <div className="nuke-review-status-line" role="status">
                        <span className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                        <span>{'Applying the reviewed changes\u2026'}</span>
                    </div>
                )}
                {props.busy !== true && applied !== undefined && (
                    <div className="nuke-review-status-line is-applied" role="status">
                        <span className="codicon codicon-pass-filled" aria-hidden="true" />
                        <span>{applied}</span>
                    </div>
                )}
                <div className="nuke-review-steps">
                    {props.steps.map((step) => (
                        <StepView
                            key={step.id}
                            step={step}
                            showTitle={props.showStepTitles}
                            renderDomainSection={props.renderDomainSection}
                        />
                    ))}
                </div>
                <WarningsList warnings={props.warnings} label="Warnings" />
                <FindingsList findings={props.findings} steps={props.steps} label="Findings" />
                {hasActions && (
                    <footer className="nuke-review-actions">
                        {props.onCancel !== undefined && (
                            <button
                                type="button"
                                className="theia-button secondary nuke-review-cancel"
                                onClick={props.onCancel}
                                disabled={props.busy}
                            >
                                Cancel
                            </button>
                        )}
                        {props.onDismiss !== undefined && (
                            <button
                                type="button"
                                className="theia-button secondary nuke-review-dismiss"
                                onClick={props.onDismiss}
                                disabled={props.busy}
                            >
                                Dismiss
                            </button>
                        )}
                        {showUndo && props.onUndo !== undefined && (
                            <Tooltip content={undoReason} position="top">
                                <button
                                    type="button"
                                    className={`theia-button secondary nuke-review-undo${undoDisabled ? ' is-unavailable' : ''}`}
                                    onClick={props.onUndo}
                                    disabled={undoDisabled}
                                    aria-label={`Undo ${props.title}`}
                                >
                                    <span className="codicon codicon-discard" aria-hidden="true" />
                                    {undoDisabled ? 'Undo unavailable' : 'Undo'}
                                </button>
                            </Tooltip>
                        )}
                        {props.onApply !== undefined && (
                            <button
                                type="button"
                                className="theia-button primary nuke-review-apply"
                                onClick={() => setConfirming(true)}
                                disabled={props.busy}
                            >
                                <span className="codicon codicon-check" aria-hidden="true" />
                                Apply
                            </button>
                        )}
                    </footer>
                )}
            </article>
            {confirming && props.onApply !== undefined && (
                <NukeReviewConfirmation
                    title={props.title}
                    summary={counts}
                    domain={props.domain}
                    confirmation={props.confirmation}
                    busy={props.busy}
                    onCancel={() => setConfirming(false)}
                    onConfirm={confirm}
                />
            )}
        </React.Fragment>
    );
};

/** Review a multi-step plan grouped by step and state path, with confirmation-gated Apply. */
export const NukePlanReview: React.FC<NukePlanReviewProps> = ({
    plan,
    undoToken,
    undoAvailable,
    busy,
    error,
    appliedMessage,
    confirmation,
    renderDomainSection,
    className,
    onApply,
    onCancel,
    onUndo,
    onDismiss
}) => (
    <NukeReviewSurface
        reviewKey={plan.id}
        rootClassName="nuke-plan-review"
        title={plan.title}
        summary={plan.summary}
        status={plan.status}
        domain={plan.domain}
        steps={plan.steps}
        findings={plan.findings}
        warnings={plan.warnings}
        undoToken={undoToken}
        undoAvailable={undoAvailable}
        busy={busy}
        error={error}
        appliedMessage={appliedMessage}
        confirmation={confirmation}
        renderDomainSection={renderDomainSection}
        className={className}
        showStepTitles={true}
        onApply={onApply}
        onCancel={onCancel}
        onUndo={onUndo}
        onDismiss={onDismiss}
    />
);

/** Review one standalone change set with the same controls and formatting. */
export const NukeChangeSetReview: React.FC<NukeChangeSetReviewProps> = ({
    changeSet,
    validationBefore,
    validationAfter,
    provenance,
    warnings,
    findings,
    undoToken,
    undoAvailable,
    busy,
    error,
    appliedMessage,
    confirmation,
    className,
    onApply,
    onCancel,
    onUndo,
    onDismiss
}) => {
    const status = busy === true ? 'applying' : appliedMessage !== undefined ? 'applied' : error !== undefined ? 'failed' : 'previewed';
    const step: NukeReviewStepLike = {
        id: changeSet.id ?? 'change-set',
        title: changeSet.title,
        status,
        changes: changeSet.changes,
        ...(validationBefore !== undefined ? { validationBefore } : {}),
        ...(validationAfter !== undefined ? { validationAfter } : {})
    };
    return (
        <NukeReviewSurface
            reviewKey={changeSet.id ?? changeSet.title}
            rootClassName="nuke-change-set-review"
            title={changeSet.title}
            summary={changeSet.summary}
            status={status}
            domain={changeSet.domain}
            provenance={provenance}
            steps={changeSet.changes.length > 0 ? [step] : []}
            warnings={warnings}
            findings={findings}
            undoToken={undoToken}
            undoAvailable={undoAvailable}
            busy={busy}
            error={error}
            appliedMessage={appliedMessage}
            confirmation={confirmation}
            className={className}
            showStepTitles={false}
            onApply={onApply}
            onCancel={onCancel}
            onUndo={onUndo}
            onDismiss={onDismiss}
        />
    );
};
