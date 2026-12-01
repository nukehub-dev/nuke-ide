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
 * Read-only FESTIM AI insight dialog.
 *
 * Renders the explanation, run-summary, or run-comparison result from the
 * existing read capabilities. The dialog never applies a change; a finding
 * explanation can offer the separate "Fix with AI" chat flow.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import type { NukeCapabilityResult } from 'nuke-core/lib/common/nuke-capability-protocol';
import { NukeDialog, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { buildInsightView, FestimAiInsightKind, FestimAiInsightSection } from './ai-review-model';

/** Props for {@link FestimAiInsightDialog}. */
export interface FestimAiInsightDialogProps {
    /** Which read capability produced the result. */
    readonly kind: FestimAiInsightKind;
    /** Capability result; undefined while the read is in flight. */
    readonly result?: NukeCapabilityResult;
    /** The read is still running. */
    readonly loading: boolean;
    /** Transport-level failure that happened before a result existed. */
    readonly error?: string;
    /** Close the dialog. */
    readonly onClose: () => void;
    /** Ask NukeAI to prepare a scoped fix for the explained finding. */
    readonly onFixWithAi?: () => void;
    /** Whether the optional NukeAI fixing chat is available. */
    readonly canFixWithAi?: boolean;
}

function InsightSection(props: { section: FestimAiInsightSection }): React.ReactElement {
    return (
        <section className="festim-ai-insight-section">
            <h4>{props.section.title}</h4>
            {props.section.rows !== undefined && props.section.rows.length > 0 && (
                <dl className="festim-ai-insight-rows">
                    {props.section.rows.map((row) => (
                        <div key={`${row.label}:${row.value}`}>
                            <dt>{row.label}</dt>
                            <dd>{row.value}</dd>
                        </div>
                    ))}
                </dl>
            )}
            {props.section.items !== undefined && props.section.items.length > 0 && (
                <ul className="festim-ai-insight-items">
                    {props.section.items.map((item, index) => (
                        <li key={`${index}:${item}`}>{item}</li>
                    ))}
                </ul>
            )}
            {props.section.code !== undefined && (
                <pre className="festim-ai-insight-code" tabIndex={0}>
                    {props.section.code}
                </pre>
            )}
        </section>
    );
}

/** Render one read-only FESTIM AI insight. */
export function FestimAiInsightDialog(props: FestimAiInsightDialogProps): React.ReactElement {
    const view = buildInsightView(props.kind, props.result);
    const failed = props.error !== undefined || (props.result !== undefined && !props.result.ok);
    const message = props.error ?? (props.result !== undefined && !props.result.ok ? props.result.message : undefined);

    const footer = (
        <div className="festim-ai-insight-footer">
            <span className="festim-ai-insight-footer-spacer" />
            {props.kind === 'explain' && props.onFixWithAi !== undefined && props.canFixWithAi === true && (
                <Tooltip content="Open NukeAI to preview a scoped fix for this finding." position="top">
                    <button
                        type="button"
                        className="theia-button secondary festim-ai-insight-fix"
                        onClick={props.onFixWithAi}
                        disabled={props.loading || failed}
                    >
                        <i className="codicon codicon-hubot" aria-hidden="true" />
                        Fix with AI
                    </button>
                </Tooltip>
            )}
            <button type="button" className="theia-button primary" onClick={props.onClose}>
                Close
            </button>
        </div>
    );

    return (
        <NukeDialog
            title={view.title}
            onClose={props.onClose}
            maxWidth={780}
            className="festim-ai-insight-dialog"
            bodyClassName="festim-ai-insight-body"
            footer={footer}
        >
            <div className="festim-ai-insight" aria-live="polite">
                {props.loading && (
                    <div className="festim-ai-insight-status" role="status">
                        <i className="codicon codicon-sync codicon-spin" aria-hidden="true" />
                        Reading the active case and run history…
                    </div>
                )}
                {message !== undefined && (
                    <div className="festim-info-banner festim-ai-insight-error" role={failed ? 'alert' : 'status'}>
                        <i className={`codicon codicon-${failed ? 'error' : 'info'}`} aria-hidden="true" />
                        <div>
                            <strong>{failed ? 'The read-only result failed' : 'Result'}</strong>
                            <p>{message}</p>
                        </div>
                    </div>
                )}
                {!props.loading && view.sections.map((section) => <InsightSection key={section.title} section={section} />)}
                {!props.loading && !failed && view.sections.length === 0 && (
                    <p className="festim-hint">The capability returned no readable detail.</p>
                )}
            </div>
        </NukeDialog>
    );
}
