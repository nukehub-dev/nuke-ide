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
 * Review & Run preflight dialog.
 *
 * Controlled by the Results tab: projects the complete case (environment,
 * mesh, materials, species, boundary coverage, sources, temperature, settings,
 * MPI, exports, validation) before the existing Save & Run path starts. Fix
 * actions close the sheet first and delegate to the finding navigation so
 * the owning card receives focus; warnings never disable the run.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeDialog, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimValidationIssue } from '../../../../common/festim-state-schema';
import type { FestimEnvironmentStatus } from '../../../festim-environment-service';
import { reviewFindings, type FestimRunReview, type FestimRunReviewSection } from './run-review';
import type { FestimFindingTarget } from './validation-navigation';
import './run-review.css';

/** Props for {@link RunReviewDialog}. */
export interface RunReviewDialogProps {
    /** Preflight projection for the current case. */
    review: FestimRunReview;
    /** Environment status driving the Environment section actions. */
    environment: FestimEnvironmentStatus;
    /** Findings rendered with one Fix action per message. */
    issues: FestimValidationIssue[];
    /** Backend validation is in flight. */
    isValidating: boolean;
    /** A run or save owns the Results actions. */
    isBusy: boolean;
    /** Close the sheet; Results restores focus to the trigger. */
    onClose: () => void;
    /** Existing backend validation path. */
    onValidate: () => Promise<void>;
    /** Existing Save & Run path (save when needed, generate, launch). */
    onSaveAndRun: () => Promise<void>;
    /** Close the sheet and navigate to the owning tab/card. */
    onFix: (target: FestimFindingTarget) => void;
    /** Close the sheet and open the read-only finding explanation. */
    onExplainFinding?: (issue: FestimValidationIssue) => void;
    /** Close the sheet and open NukeAI to preview a scoped fix. */
    onFixFindingWithAi?: (issue: FestimValidationIssue) => void;
    /** Whether the optional NukeAI fixing chat is available. */
    canAskNukeAi?: boolean;
    /** Existing environment quick pick. */
    onChangeEnvironment: () => Promise<void>;
    /** Existing missing-package install flow. */
    onInstallPackages: () => Promise<void>;
    /** Existing run-configuration update: `processes: 1`. */
    onRunSerially: () => void;
}

/** Status chip metadata: icon plus text, never colour alone. */
const STATUS_META: Record<FestimRunReviewSection['status'], { label: string; icon: string }> = {
    ready: { label: 'Ready', icon: 'pass-filled' },
    warning: { label: 'Warning', icon: 'warning' },
    error: { label: 'Error', icon: 'error' }
};

/** Render the section's detail lines. */
function DetailLines(props: { details: readonly string[] }): React.ReactElement | null {
    if (props.details.length === 0) {
        return null;
    }
    return (
        <ul className="festim-run-review-details">
            {props.details.map((detail, index) => (
                <li key={`${index}-${detail}`}>{detail}</li>
            ))}
        </ul>
    );
}

/** Render up to three findings with their own Fix, Explain, and Fix with AI actions. */
function FindingRows(props: {
    issues: FestimValidationIssue[];
    onFix: (target: FestimFindingTarget) => void;
    onExplain?: (issue: FestimValidationIssue) => void;
    onFixWithAi?: (issue: FestimValidationIssue) => void;
    canAskNukeAi?: boolean;
}): React.ReactElement {
    const rows = reviewFindings(props.issues);
    if (rows.length === 0) {
        return <p className="festim-run-review-empty">No validation findings.</p>;
    }
    return (
        <React.Fragment>
            <ul className="festim-run-review-findings">
                {rows.map((row, index) => {
                    const issue = props.issues.find(
                        (candidate) => candidate.message === row.message && candidate.severity === row.severity
                    );
                    return (
                        <li
                            className={`festim-run-review-finding severity-${row.severity}`}
                            key={`${row.severity}-${index}-${row.message}`}
                        >
                            <span className={`festim-run-review-finding-severity severity-${row.severity}`}>{row.severity}</span>
                            <span className="festim-run-review-finding-message">
                                {row.code !== undefined && <code className="festim-run-review-finding-code">{row.code}</code>}
                                {row.message}
                            </span>
                            <div className="festim-run-review-finding-actions">
                                <Tooltip content="Open the owning tab and focus the affected control." position="left">
                                    <button
                                        type="button"
                                        className="theia-button secondary small"
                                        aria-label={`Fix ${row.severity}: ${row.code !== undefined ? `${row.code} ` : ''}${row.message}`}
                                        onClick={() => props.onFix(row.target)}
                                    >
                                        Fix
                                    </button>
                                </Tooltip>
                                {props.onExplain !== undefined && issue !== undefined && (
                                    <Tooltip content="Explain this finding with the read-only FESTIM capability." position="left">
                                        <button
                                            type="button"
                                            className="theia-button secondary small"
                                            aria-label={`Explain finding: ${row.code !== undefined ? `${row.code} ` : ''}${row.message}`}
                                            onClick={() => props.onExplain?.(issue)}
                                        >
                                            Explain
                                        </button>
                                    </Tooltip>
                                )}
                                {props.canAskNukeAi === true && props.onFixWithAi !== undefined && issue !== undefined && (
                                    <Tooltip
                                        content="Open NukeAI to preview a scoped fix. Nothing is applied until you confirm in the change review."
                                        position="left"
                                    >
                                        <button
                                            type="button"
                                            className="theia-button secondary small"
                                            aria-label={`Fix with AI: ${row.code !== undefined ? `${row.code} ` : ''}${row.message}`}
                                            onClick={() => props.onFixWithAi?.(issue)}
                                        >
                                            <i className="codicon codicon-hubot" aria-hidden="true" />
                                            Fix with AI
                                        </button>
                                    </Tooltip>
                                )}
                            </div>
                        </li>
                    );
                })}
            </ul>
            {props.issues.length > rows.length && (
                <p className="festim-run-review-more">
                    …and {props.issues.length - rows.length} more finding{props.issues.length - rows.length === 1 ? '' : 's'}. Validate in
                    Results to walk the full list.
                </p>
            )}
        </React.Fragment>
    );
}

/**
 * Render the Review & Run preflight sheet.
 */
export function RunReviewDialog(props: RunReviewDialogProps): React.ReactElement {
    const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
    const [submitting, setSubmitting] = React.useState(false);
    const [environmentAction, setEnvironmentAction] = React.useState<'change' | 'install' | undefined>(undefined);
    const sectionRefs = React.useRef(new Map<string, HTMLDetailsElement>());
    const initialFocusDone = React.useRef(false);
    const firstErrorId = React.useMemo(
        () => props.review.sections.find((section) => section.status === 'error')?.id,
        [props.review.sections]
    );

    React.useEffect(() => {
        if (initialFocusDone.current) {
            return;
        }
        initialFocusDone.current = true;
        if (firstErrorId === undefined) {
            return;
        }
        const section = sectionRefs.current.get(firstErrorId);
        const target = section?.querySelector<HTMLElement>('[data-run-review-focus]') ?? section;
        if (target === undefined || target === null) {
            return;
        }
        target.focus({ preventScroll: true });
        // Reveal the first error without scrolling the sheet back to the top.
        target.scrollIntoView({ block: 'nearest' });
    }, [firstErrorId]);

    const toggleSection = (id: string, event: React.SyntheticEvent<HTMLDetailsElement>): void => {
        const open = event.currentTarget.open;
        setCollapsed((current) => {
            const next = new Set(current);
            if (open) {
                next.delete(id);
            } else {
                next.add(id);
            }
            return next;
        });
    };

    const runEnvironmentAction = async (kind: 'change' | 'install'): Promise<void> => {
        setEnvironmentAction(kind);
        try {
            if (kind === 'change') {
                await props.onChangeEnvironment();
            } else {
                await props.onInstallPackages();
            }
        } catch {
            // Environment services report failures through MessageService; never crash the sheet.
        } finally {
            setEnvironmentAction(undefined);
        }
    };

    const validate = async (): Promise<void> => {
        try {
            await props.onValidate();
        } catch {
            // Results owns the validation error banner.
        }
    };

    const saveAndRun = async (): Promise<void> => {
        if (submitting) {
            return;
        }
        setSubmitting(true);
        try {
            await props.onSaveAndRun();
        } catch {
            // Results owns save/run failures; the sheet closes after the promise settles.
        } finally {
            setSubmitting(false);
            // Close only after the existing path settles; a failed/cancelled run
            // stays visible through the Results failure UI.
            props.onClose();
        }
    };

    const busy = props.isBusy || submitting;
    const canSaveAndRun = props.review.ready && !busy;
    const bannerTone = props.review.errors > 0 ? 'error' : props.review.warnings > 0 ? 'warning' : 'ready';

    const footer = (
        <div className="festim-run-review-footer">
            <button
                type="button"
                className="theia-button secondary"
                onClick={() => void validate()}
                disabled={props.isValidating || props.isBusy || submitting}
            >
                <i className={`codicon codicon-${props.isValidating ? 'sync codicon-spin' : 'check-all'}`} aria-hidden="true" />
                {props.isValidating ? 'Validating…' : 'Validate'}
            </button>
            <span className="festim-run-review-footer-spacer" />
            <button type="button" className="theia-button secondary" onClick={props.onClose}>
                {submitting ? 'Close' : 'Cancel'}
            </button>
            <Tooltip
                content={
                    props.review.ready
                        ? 'Save when needed, generate model.py, and start the run.'
                        : props.review.errors > 0
                          ? 'Fix the error sections below before running.'
                          : 'Saving or running is already in progress.'
                }
                position="top"
            >
                <button type="button" className="theia-button primary" onClick={() => void saveAndRun()} disabled={!canSaveAndRun}>
                    <i className={`codicon codicon-${submitting ? 'sync codicon-spin' : 'play'}`} aria-hidden="true" />
                    {submitting ? 'Running…' : 'Save & Run'}
                </button>
            </Tooltip>
        </div>
    );

    return (
        <NukeDialog
            title="Review & Run"
            onClose={props.onClose}
            maxWidth={880}
            className="festim-run-review-dialog"
            bodyClassName="festim-run-review-body"
            footer={footer}
        >
            <div className={`festim-run-review-banner status-${bannerTone}`} role="status" aria-live="polite">
                <i
                    className={`codicon codicon-${bannerTone === 'ready' ? 'pass-filled' : bannerTone === 'error' ? 'error' : 'warning'}`}
                    aria-hidden="true"
                />
                <div>
                    <strong>
                        {props.review.ready ? 'Ready to run' : `${props.review.errors} error${props.review.errors === 1 ? '' : 's'}`}
                    </strong>
                    <span>
                        {props.review.ready
                            ? props.review.warnings > 0
                                ? `${props.review.warnings} warning${props.review.warnings === 1 ? '' : 's'} — warnings do not block the run.`
                                : 'Every section is configured and validation reports no errors.'
                            : `${props.review.warnings} warning${props.review.warnings === 1 ? '' : 's'} — fix the errors below, or cancel and review the case.`}
                    </span>
                </div>
            </div>

            <div className="festim-run-review-sections">
                {props.review.sections.map((section) => {
                    const meta = STATUS_META[section.status];
                    const environmentReady = section.id === 'environment';
                    const environmentBusy = environmentAction !== undefined;
                    const parallelRefused = section.id === 'parallel' && section.status === 'error';
                    return (
                        <details
                            key={section.id}
                            ref={(element) => {
                                if (element !== null) {
                                    sectionRefs.current.set(section.id, element);
                                } else {
                                    sectionRefs.current.delete(section.id);
                                }
                            }}
                            className={`festim-run-review-section status-${section.status}`}
                            data-run-review-section={section.id}
                            data-status={section.status}
                            open={!collapsed.has(section.id)}
                            onToggle={(event) => toggleSection(section.id, event)}
                        >
                            <summary
                                className="festim-run-review-summary"
                                data-run-review-focus={section.fix === undefined ? 'true' : undefined}
                            >
                                <span className={`festim-run-review-chip status-${section.status}`}>
                                    <i className={`codicon codicon-${meta.icon}`} aria-hidden="true" />
                                    {meta.label}
                                </span>
                                <span className="festim-run-review-label">{section.label}</span>
                                <span className="festim-run-review-summary-text">{section.summary}</span>
                            </summary>
                            <div className="festim-run-review-section-body">
                                {section.id === 'validation' ? (
                                    <FindingRows
                                        issues={props.issues}
                                        onFix={props.onFix}
                                        onExplain={props.onExplainFinding}
                                        onFixWithAi={props.onFixFindingWithAi}
                                        canAskNukeAi={props.canAskNukeAi}
                                    />
                                ) : (
                                    <DetailLines details={section.details} />
                                )}
                                {section.fix !== undefined && (
                                    <div className="festim-run-review-actions">
                                        <Tooltip
                                            content="Close this sheet, open the owning tab, and focus the affected control."
                                            position="top"
                                        >
                                            <button
                                                type="button"
                                                className="theia-button secondary small festim-run-review-fix"
                                                data-run-review-focus={section.fix !== undefined ? 'true' : undefined}
                                                aria-label={`Fix ${section.label}`}
                                                onClick={() => {
                                                    const target = section.fix;
                                                    if (target !== undefined) {
                                                        props.onFix(target);
                                                    }
                                                }}
                                            >
                                                <i className="codicon codicon-go-to-file" aria-hidden="true" />
                                                Fix
                                            </button>
                                        </Tooltip>
                                    </div>
                                )}
                                {environmentReady && (
                                    <div className="festim-run-review-actions">
                                        <button
                                            type="button"
                                            className="theia-button secondary small"
                                            onClick={() => void runEnvironmentAction('change')}
                                            disabled={environmentBusy}
                                        >
                                            <i
                                                className={`codicon codicon-${
                                                    environmentAction === 'change' ? 'sync codicon-spin' : 'settings-gear'
                                                }`}
                                                aria-hidden="true"
                                            />
                                            Change environment
                                        </button>
                                        <button
                                            type="button"
                                            className="theia-button secondary small"
                                            onClick={() => void runEnvironmentAction('install')}
                                            disabled={
                                                environmentBusy ||
                                                props.environment.checking === true ||
                                                props.environment.environment === undefined ||
                                                props.environment.missingPackages.length === 0
                                            }
                                        >
                                            <i
                                                className={`codicon codicon-${
                                                    environmentAction === 'install' ? 'sync codicon-spin' : 'cloud-download'
                                                }`}
                                                aria-hidden="true"
                                            />
                                            Install packages
                                        </button>
                                    </div>
                                )}
                                {parallelRefused && (
                                    <div className="festim-run-review-actions">
                                        <button
                                            type="button"
                                            className="theia-button secondary small"
                                            onClick={props.onRunSerially}
                                            disabled={busy}
                                        >
                                            <i className="codicon codicon-debug-start" aria-hidden="true" />
                                            Run serially
                                        </button>
                                    </div>
                                )}
                            </div>
                        </details>
                    );
                })}
            </div>
        </NukeDialog>
    );
}
