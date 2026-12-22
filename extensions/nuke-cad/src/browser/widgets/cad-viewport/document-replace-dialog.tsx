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
 * Confirmation shown before an asynchronous model replacement discards edits
 * or closes a live sketch/feature editor. Props-only and modal: Cancel is the
 * default focus, and Escape/backdrop/close all cancel. A failed save keeps the
 * dialog open with its error so the user can retry or discard deliberately.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import * as React from '@theia/core/shared/react';
import { NukeDialog } from 'nuke-essentials/lib/theme/browser/components';

export interface DocumentReplacePromptState {
    readonly kind: 'dirty' | 'live';
    readonly documentName: string;
    readonly targetLabel: string;
    readonly error?: string;
    readonly busy?: boolean;
}

export interface DocumentReplaceDialogProps {
    readonly prompt: DocumentReplacePromptState;
    readonly onCancel: () => void;
    readonly onDiscard: () => void;
    readonly onSaveAndContinue: () => void;
}

/** True when a save/editor decision is needed before replacing the document. */
export function hasLiveModelingSession(input: {
    readonly sketchActive: boolean;
    readonly sketchSetupVisible: boolean;
    readonly sketchEntering: boolean;
    readonly featureDialogOpen: boolean;
}): boolean {
    return input.sketchActive || input.sketchSetupVisible || input.sketchEntering || input.featureDialogOpen;
}

export function DocumentReplaceDialog(props: DocumentReplaceDialogProps): React.ReactElement {
    const { prompt } = props;
    const { documentName, targetLabel, busy } = prompt;
    if (prompt.kind === 'live') {
        return (
            <NukeDialog
                title={`Unsaved sketch in ${documentName}`}
                className="cad-document-replace-dialog cad-document-replace-live"
                onClose={props.onCancel}
                footer={
                    <>
                        <button
                            type="button"
                            className="theia-button"
                            data-nuke-dialog-initial-focus
                            disabled={busy === true}
                            onClick={props.onCancel}
                        >
                            Return to sketch/editor
                        </button>
                        <button type="button" className="theia-button secondary" disabled={busy === true} onClick={props.onDiscard}>
                            Discard sketch and continue
                        </button>
                    </>
                }
            >
                <p>
                    The sketch or feature editor is still open. Finish it before {targetLabel}, or discard the unfinished sketch to
                    continue.
                </p>
                {prompt.error !== undefined && (
                    <div role="alert" className="cad-document-replace-error">
                        {prompt.error}
                    </div>
                )}
            </NukeDialog>
        );
    }
    return (
        <NukeDialog
            title={`Save changes to ${documentName}?`}
            className="cad-document-replace-dialog cad-document-replace-dirty"
            onClose={props.onCancel}
            footer={
                <>
                    <button type="button" className="theia-button" disabled={busy === true} onClick={props.onSaveAndContinue}>
                        <span aria-hidden="true" className="codicon codicon-save" /> {busy === true ? 'Saving…' : 'Save and continue'}
                    </button>
                    <button type="button" className="theia-button secondary" disabled={busy === true} onClick={props.onDiscard}>
                        Discard changes
                    </button>
                    <button
                        type="button"
                        className="theia-button secondary"
                        data-nuke-dialog-initial-focus
                        disabled={busy === true}
                        onClick={props.onCancel}
                    >
                        Cancel
                    </button>
                </>
            }
        >
            <p>
                Save your changes to {documentName} before {targetLabel}? If you discard, changes since the last save are lost.
            </p>
            {prompt.error !== undefined && (
                <div role="alert" className="cad-document-replace-error">
                    {prompt.error}
                </div>
            )}
        </NukeDialog>
    );
}
