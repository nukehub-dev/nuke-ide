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
 * Disposable review dialog for notebook analysis insertion. Uses the shared
 * NukeDialog shell (focus trap, Escape, focus return, scrollable body) inside
 * a body-level fixed host so command-triggered reviews are not tied to a
 * particular editor widget's layout.
 *
 * @module nuke-notebook/browser/analysis
 */

import * as React from '@theia/core/shared/react';
import { createRoot, type Root } from 'react-dom/client';
import { inject, injectable, optional, postConstruct } from '@theia/core/shared/inversify';
import { codicon } from '@theia/core/lib/browser/widgets/widget';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { NukeDialog, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import {
    NotebookAnalysisReviewSettlement,
    type NotebookAnalysisReviewChoice,
    type NotebookAnalysisReviewDialog,
    type NotebookAnalysisReviewDialogOptions,
    type NotebookAnalysisReviewModel
} from './notebook-analysis-review-model';
import './notebook-analysis-review.css';

export interface NotebookAnalysisReviewDialogViewProps {
    readonly model: NotebookAnalysisReviewModel;
    readonly onChoose: (choice: NotebookAnalysisReviewChoice) => void;
}

function ReviewCopyButton(props: { readonly value: string; readonly label: string }): React.ReactElement {
    const [copied, setCopied] = React.useState(false);
    const timer = React.useRef<number | undefined>(undefined);
    React.useEffect(
        () => () => {
            if (timer.current !== undefined) {
                window.clearTimeout(timer.current);
            }
        },
        []
    );
    const copy = async (): Promise<void> => {
        try {
            await navigator.clipboard.writeText(props.value);
            setCopied(true);
            if (timer.current !== undefined) {
                window.clearTimeout(timer.current);
            }
            timer.current = window.setTimeout(() => setCopied(false), 1600);
        } catch {
            setCopied(false);
        }
    };
    return (
        <Tooltip content={props.label} position="bottom">
            <button
                type="button"
                className="theia-button secondary notebook-analysis-review-copy"
                aria-label={props.label}
                onClick={() => void copy()}
            >
                <span className={codicon(copied ? 'check' : 'copy')} aria-hidden="true" />
                <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
        </Tooltip>
    );
}

export const NotebookAnalysisReviewDialogView: React.FC<NotebookAnalysisReviewDialogViewProps> = ({ model, onChoose }) => {
    const warningHeadingId = React.useId();
    const cellsHeadingId = React.useId();
    return (
        <NukeDialog
            title={model.title}
            onClose={() => onChoose('cancel')}
            maxWidth={720}
            className="notebook-analysis-review-dialog"
            bodyClassName="notebook-analysis-review-dialog-body"
            footer={
                <div className="notebook-analysis-review-actions">
                    <button
                        type="button"
                        className="theia-button secondary notebook-analysis-review-cancel"
                        data-nuke-dialog-initial-focus
                        onClick={() => onChoose('cancel')}
                    >
                        {model.cancelLabel}
                    </button>
                    {model.canNew && (
                        <button
                            type="button"
                            className="theia-button secondary notebook-analysis-review-new"
                            onClick={() => onChoose('new')}
                        >
                            {model.newLabel}
                        </button>
                    )}
                    {model.canInsert && (
                        <button type="button" className="theia-button notebook-analysis-review-insert" onClick={() => onChoose('insert')}>
                            {model.insertLabel}
                        </button>
                    )}
                </div>
            }
        >
            <div className="notebook-analysis-review">
                <header className="notebook-analysis-review-heading">
                    <h3 className="notebook-analysis-review-title">{model.previewTitle}</h3>
                    <p className="notebook-analysis-review-origin">{model.origin}</p>
                    <p className="notebook-analysis-review-recipe">
                        <span>Recipe</span>
                        <span>
                            {model.recipeId} v{model.recipeVersion}
                        </span>
                    </p>
                    <div className="notebook-analysis-review-destination" role="status">
                        <span>Current destination</span>
                        <strong>{model.destinationLabel}</strong>
                    </div>
                </header>

                <dl className="notebook-analysis-review-facts">
                    <div className="notebook-analysis-review-fact notebook-analysis-review-artifact">
                        <dt>File</dt>
                        <dd>
                            <code>{model.relativeArtifactPath}</code>
                            <ReviewCopyButton value={model.relativeArtifactPath} label="Copy relative artifact path" />
                        </dd>
                    </div>
                    <div className="notebook-analysis-review-fact">
                        <dt>Workspace root</dt>
                        <dd>
                            <code>{model.rootLabel}</code>
                        </dd>
                    </div>
                    <div className="notebook-analysis-review-fact">
                        <dt>Target notebook</dt>
                        <dd>{model.notebookLabel}</dd>
                    </div>
                    <div className="notebook-analysis-review-fact">
                        <dt>Insertion</dt>
                        <dd>{model.insertionLabel}</dd>
                    </div>
                    <div className="notebook-analysis-review-fact">
                        <dt>{model.interpreterLabel}</dt>
                        <dd>{model.interpreter}</dd>
                    </div>
                    <div className="notebook-analysis-review-fact">
                        <dt>Cells</dt>
                        <dd>{model.cellCount}</dd>
                    </div>
                    <div className="notebook-analysis-review-fact notebook-analysis-review-dependencies">
                        <dt>Expected dependencies</dt>
                        <dd>{model.dependencies.length > 0 ? model.dependencies.join(', ') : 'None listed'}</dd>
                    </div>
                </dl>

                {model.warnings.length > 0 && (
                    <section className="notebook-analysis-review-warnings" aria-labelledby={warningHeadingId}>
                        <h4 id={warningHeadingId}>Warnings</h4>
                        <ul>
                            {model.warnings.map((warning, index) => (
                                <li key={`${index}-${warning}`}>
                                    <span className={codicon('warning')} aria-hidden="true" />
                                    <span>{warning}</span>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                <section className="notebook-analysis-review-cells" aria-labelledby={cellsHeadingId}>
                    <h4 id={cellsHeadingId}>Generated cells</h4>
                    <div className="notebook-analysis-review-cell-list">
                        {model.cells.map((cell) => (
                            <details key={cell.index} className="notebook-analysis-review-cell">
                                <summary>
                                    <span className={`notebook-analysis-review-cell-kind kind-${cell.kind}`}>
                                        {cell.kind === 'markdown' ? 'Markdown' : 'Python'}
                                    </span>
                                    <span>{cell.label}</span>
                                    {cell.truncated && (
                                        <span className="notebook-analysis-review-cell-truncated">
                                            {cell.omitted ? 'source omitted' : 'truncated'}
                                        </span>
                                    )}
                                </summary>
                                {!cell.omitted && (
                                    <pre className="notebook-analysis-review-cell-source" tabIndex={0}>
                                        {cell.source}
                                    </pre>
                                )}
                                {cell.truncated && (
                                    <p className="notebook-analysis-review-cell-note" role="note">
                                        {cell.omitted
                                            ? `Source preview omitted (${cell.originalLength} characters). Insertion still uses the complete validated cell source.`
                                            : `Showing first ${cell.source.length} of ${cell.originalLength} characters. Insertion still uses the complete validated cell source.`}
                                    </p>
                                )}
                            </details>
                        ))}
                    </div>
                </section>

                <p className="notebook-analysis-review-footnote">
                    Preview reflects the selected file snapshot and the current target. Nothing has been inserted, executed, installed or
                    launched yet.
                </p>
            </div>
        </NukeDialog>
    );
};

interface ActiveReview {
    readonly session: object;
    readonly host: HTMLDivElement;
    readonly root: Root;
    observer?: MutationObserver;
    readonly settle: (choice: unknown) => void;
    readonly cleanup: () => void;
}

@injectable()
export class NotebookAnalysisReviewDialogAdapter implements NotebookAnalysisReviewDialog {
    @inject(WorkspaceService)
    @optional()
    protected readonly workspaceService?: WorkspaceService;

    protected active?: ActiveReview;
    protected workspaceSubscription?: { dispose(): void };

    @postConstruct()
    protected init(): void {
        try {
            const subscribe = this.workspaceService?.onWorkspaceChanged;
            if (typeof subscribe === 'function') {
                this.workspaceSubscription = subscribe.call(this.workspaceService, () => this.cancelActive());
            }
        } catch {
            // Workspace lifecycle cancellation is best-effort.
        }
    }

    showReview(model: NotebookAnalysisReviewModel, options?: NotebookAnalysisReviewDialogOptions): Promise<NotebookAnalysisReviewChoice> {
        this.cancelActive();
        const returnFocus = options?.returnFocus;
        return new Promise<NotebookAnalysisReviewChoice>((resolve) => {
            const host = document.createElement('div');
            host.className = 'notebook-analysis-review-host';
            document.body.appendChild(host);
            const root = createRoot(host);
            const settlement = new NotebookAnalysisReviewSettlement(model);
            const session = {};
            let cleaned = false;
            let observer: MutationObserver | undefined;
            const cleanup = (): void => {
                if (cleaned) {
                    return;
                }
                cleaned = true;
                if (this.active?.session === session) {
                    this.active = undefined;
                }
                observer?.disconnect();
                try {
                    root.unmount();
                } catch {
                    // Rendering may already be gone during page unload.
                }
                host.remove();
                window.requestAnimationFrame(() => {
                    if (this.active) {
                        return;
                    }
                    const active = document.activeElement;
                    if (active !== null && active !== document.body && active !== document.documentElement) {
                        return;
                    }
                    if (returnFocus?.isConnected && returnFocus.getClientRects().length > 0) {
                        returnFocus.focus({ preventScroll: true });
                        return;
                    }
                    const survivingEditor = document.querySelector<HTMLElement>('.theia-notebook-main-container .monaco-editor');
                    survivingEditor?.focus({ preventScroll: true });
                });
            };
            const settle = (requested: unknown): void => {
                const choice = settlement.choose(requested);
                if (choice === undefined) {
                    return;
                }
                resolve(choice);
                queueMicrotask(cleanup);
            };
            const active: ActiveReview = { session, host, root, settle, cleanup };
            this.active = active;
            root.render(
                <NotebookAnalysisReviewDialogView
                    model={model}
                    onChoose={(choice) => settle(choice === 'insert' || choice === 'new' || choice === 'cancel' ? choice : 'cancel')}
                />
            );
            if (typeof MutationObserver !== 'undefined') {
                observer = new MutationObserver(() => {
                    if (!host.isConnected) {
                        settle('cancel');
                    }
                });
                observer.observe(document.body, { childList: true });
                active.observer = observer;
            }
        });
    }

    cancelActive(): void {
        const active = this.active;
        if (!active) {
            return;
        }
        active.settle('cancel');
        active.cleanup();
    }

    /** Frontend application lifecycle hook. */
    onStop(): void {
        this.dispose();
    }

    dispose(): void {
        this.cancelActive();
        try {
            this.workspaceSubscription?.dispose();
        } catch {
            // Ignore disposal failures.
        }
        this.workspaceSubscription = undefined;
    }
}
