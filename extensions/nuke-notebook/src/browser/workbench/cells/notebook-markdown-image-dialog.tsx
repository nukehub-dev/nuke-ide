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
 * Accessible review dialog for inserting or linking a Markdown image.
 *
 * Embedding a copy is always the portable default. Linking a workspace file
 * is offered only when the selected image resolves under the saved notebook's
 * own trusted workspace root; untitled and out-of-root documents explain why
 * they can only embed a copy.
 *
 * @module nuke-notebook/browser/workbench/cells
 */

import * as React from '@theia/core/shared/react';
import { createRoot } from 'react-dom/client';
import { NukeDialog } from 'nuke-essentials/lib/theme/browser/components';
import { formatByteSize, type MarkdownImageEditCapture } from './notebook-markdown-images';
import type { NotebookMarkdownImageService, PreparedMarkdownImage, MarkdownImageSourceKind } from './notebook-markdown-image-service';
import './notebook-markdown-images.css';

export interface MarkdownImageReviewInput {
    readonly filename: string;
    readonly suggestedAlt: string;
    readonly width: number;
    readonly height: number;
    readonly byteLength: number;
    readonly mime: 'image/png' | 'image/jpeg';
    readonly base64: string;
    readonly canLink: boolean;
    readonly linkDestination?: string;
    readonly linkExplanation?: string;
    readonly sourceKind: MarkdownImageSourceKind;
}

export type MarkdownImageReviewChoice =
    { readonly action: 'insert'; readonly mode: 'embed' | 'link'; readonly alt: string } | { readonly action: 'cancel' };

export interface NotebookMarkdownImageReviewDialogProps {
    readonly model: MarkdownImageReviewInput;
    readonly onChoose: (choice: MarkdownImageReviewChoice) => void;
}

export const NotebookMarkdownImageReviewDialog: React.FC<NotebookMarkdownImageReviewDialogProps> = ({ model, onChoose }) => {
    const [alt, setAlt] = React.useState(model.suggestedAlt);
    const [mode, setMode] = React.useState<'embed' | 'link'>('embed');
    const altId = React.useId();
    const nameId = React.useId();
    const radioName = React.useId();
    const explanation =
        model.linkExplanation ??
        (model.canLink ? undefined : 'This image cannot be linked as a stable relative workspace path. Embed a copy instead.');
    const effectiveMode: 'embed' | 'link' = mode === 'link' && model.canLink ? 'link' : 'embed';

    const chooseInsert = React.useCallback(() => {
        onChoose({ action: 'insert', mode: effectiveMode, alt });
    }, [alt, effectiveMode, onChoose]);

    const onAltKeyDown = React.useCallback(
        (event: React.KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                chooseInsert();
            }
        },
        [chooseInsert]
    );

    return (
        <NukeDialog
            title="Insert image"
            onClose={() => onChoose({ action: 'cancel' })}
            maxWidth={520}
            className="nuke-md-image-review-dialog"
            bodyClassName="nuke-md-image-review-body"
            footer={
                <div className="nuke-md-image-review-actions">
                    <button
                        type="button"
                        className="theia-button secondary nuke-md-image-review-cancel"
                        data-nuke-dialog-initial-focus
                        onClick={() => onChoose({ action: 'cancel' })}
                    >
                        Cancel
                    </button>
                    <button type="button" className="theia-button nuke-md-image-review-insert" onClick={chooseInsert}>
                        Insert
                    </button>
                </div>
            }
        >
            <div className="nuke-md-image-review">
                <div className="nuke-md-image-review-preview" aria-hidden="true">
                    <img src={`data:${model.mime};base64,${model.base64}`} alt="" />
                </div>
                <dl className="nuke-md-image-review-facts">
                    <dt>Name</dt>
                    <dd id={nameId}>{model.filename}</dd>
                    <dt>Dimensions</dt>
                    <dd>
                        {model.width} × {model.height} px
                    </dd>
                    <dt>Size</dt>
                    <dd>
                        {formatByteSize(model.byteLength)} ({model.byteLength} bytes)
                    </dd>
                </dl>
                <label className="nuke-md-image-review-alt" htmlFor={altId}>
                    <span>Alt text</span>
                    <input
                        id={altId}
                        type="text"
                        maxLength={500}
                        value={alt}
                        onChange={(event) => setAlt(event.target.value)}
                        onKeyDown={onAltKeyDown}
                    />
                </label>
                <fieldset className="nuke-md-image-review-mode">
                    <legend>Insert as</legend>
                    <label className="nuke-md-image-review-option">
                        <input
                            type="radio"
                            name={radioName}
                            value="embed"
                            checked={effectiveMode === 'embed'}
                            onChange={() => setMode('embed')}
                        />
                        <span>
                            <strong>Embed a copy</strong>
                            <small>Portable: stores a validated PNG/JPEG copy inside this cell.</small>
                        </span>
                    </label>
                    {model.canLink && (
                        <label className="nuke-md-image-review-option">
                            <input
                                type="radio"
                                name={radioName}
                                value="link"
                                checked={effectiveMode === 'link'}
                                onChange={() => setMode('link')}
                            />
                            <span>
                                <strong>Link workspace file</strong>
                                <small>
                                    Relative reference
                                    {model.linkDestination ? `: ${model.linkDestination}` : ' inside the notebook workspace.'}
                                </small>
                            </span>
                        </label>
                    )}
                </fieldset>
                {explanation && <p className="nuke-md-image-review-explanation">{explanation}</p>}
            </div>
        </NukeDialog>
    );
};

let cancelledDialog: (() => void) | undefined;

/** Show the review dialog in a body-level host and resolve once with the user's choice. */
export function reviewNotebookMarkdownImage(model: MarkdownImageReviewInput): Promise<MarkdownImageReviewChoice> {
    cancelledDialog?.();
    return new Promise((resolve) => {
        const host = document.createElement('div');
        host.className = 'nuke-md-image-dialog-host';
        document.body.appendChild(host);
        const root = createRoot(host);
        let settled = false;
        const settle = (choice: MarkdownImageReviewChoice) => {
            if (settled) {
                return;
            }
            settled = true;
            cancelledDialog = undefined;
            window.removeEventListener('pagehide', onPageHide);
            root.unmount();
            host.remove();
            resolve(choice);
        };
        const cancel = () => settle({ action: 'cancel' });
        cancelledDialog = cancel;
        const onPageHide = () => settle({ action: 'cancel' });
        window.addEventListener('pagehide', onPageHide);
        root.render(<NotebookMarkdownImageReviewDialog model={model} onChoose={settle} />);
    });
}

export type MarkdownImageReviewInsertionResult = 'inserted' | 'cancelled' | 'failed';

/** Review a prepared image and apply the chosen insertion after synchronous revalidation. */
export async function reviewAndInsertMarkdownImage(
    service: NotebookMarkdownImageService,
    capture: MarkdownImageEditCapture,
    prepared: PreparedMarkdownImage
): Promise<MarkdownImageReviewInsertionResult> {
    const choice = await reviewNotebookMarkdownImage({
        filename: prepared.filename,
        suggestedAlt: prepared.suggestedAlt,
        width: prepared.width,
        height: prepared.height,
        byteLength: prepared.byteLength,
        mime: prepared.mime,
        base64: prepared.base64,
        canLink: prepared.canLink,
        ...(prepared.linkDestination ? { linkDestination: prepared.linkDestination } : {}),
        ...(prepared.linkExplanation ? { linkExplanation: prepared.linkExplanation } : {}),
        sourceKind: prepared.sourceKind
    });
    if (choice.action !== 'insert') {
        return 'cancelled';
    }
    if (choice.mode === 'link') {
        if (!prepared.canLink || !prepared.linkDestination) {
            service.reportMessage('A stable relative link could not be created for this image. Nothing was inserted.', 'error');
            return 'failed';
        }
        const outcome = service.applyImageInsertion(capture, {
            mode: 'link',
            alt: choice.alt,
            destination: prepared.linkDestination
        });
        if (!outcome.ok) {
            service.reportMessage(outcome.message, 'error');
            return 'failed';
        }
        return 'inserted';
    }
    const outcome = service.applyImageInsertion(capture, {
        mode: 'embed',
        alt: choice.alt,
        filename: prepared.filename,
        mime: prepared.mime,
        base64: prepared.base64,
        byteLength: prepared.byteLength
    });
    if (!outcome.ok) {
        service.reportMessage(outcome.message, 'error');
        return 'failed';
    }
    return 'inserted';
}
