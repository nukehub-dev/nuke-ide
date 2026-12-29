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
 * Workbench guidance banner for unsupported notebook kernels and saved
 * interactive widget outputs. Guidance is contextual, non-destructive and
 * offers an explicit external JupyterLab launch for saved notebooks.
 *
 * @module nuke-notebook/browser/workbench
 */

import * as React from '@theia/core/shared/react';
import type { CommandRegistry } from '@theia/core/lib/common';
import type { MessageService } from '@theia/core/lib/common/message-service';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { canOpenNotebookInJupyterLab, detectNotebookCompatibilityGuidance } from './notebook-compatibility-guidance';

export interface WorkbenchCompatibilityBannerProps {
    readonly notebookModel: NotebookModel;
    readonly commandRegistry: CommandRegistry;
    readonly messageService?: MessageService;
}

export const WorkbenchNotebookCompatibilityBanner: React.FC<WorkbenchCompatibilityBannerProps> = ({
    notebookModel,
    commandRegistry,
    messageService
}) => {
    const [, setRevision] = React.useState(0);
    React.useEffect(() => {
        const schedule = (): void => setRevision((value) => value + 1);
        const disposables: Array<{ dispose?: () => void } | (() => void)> = [];
        const subscribe = (event: unknown): void => {
            if (typeof event !== 'function') {
                return;
            }
            try {
                const result = (event as (listener: () => void) => unknown)(schedule);
                if (result && typeof result === 'object') {
                    disposables.push(result as { dispose?: () => void });
                } else if (typeof result === 'function') {
                    disposables.push(result as () => void);
                }
            } catch {
                // Optional model event unavailable on this host.
            }
        };
        subscribe((notebookModel as unknown as { onDidChangeContent?: unknown }).onDidChangeContent);
        subscribe((notebookModel as unknown as { onContentChanged?: unknown }).onContentChanged);
        subscribe((notebookModel as unknown as { onDidAddOrRemoveCell?: unknown }).onDidAddOrRemoveCell);
        return () => {
            for (const disposable of disposables) {
                try {
                    if (typeof disposable === 'function') {
                        disposable();
                    } else {
                        disposable.dispose?.();
                    }
                } catch {
                    // Ignore disposal failures from detached models.
                }
            }
        };
    }, [notebookModel]);

    const guidance = detectNotebookCompatibilityGuidance(notebookModel);
    if (guidance.length === 0) {
        return null;
    }
    const offerJupyterLab = guidance.some((entry) => entry.kind !== 'plaintext-cell');
    const canOpen = canOpenNotebookInJupyterLab(notebookModel);
    const openInJupyterLab = (): void => {
        try {
            const result = commandRegistry.executeCommand(NOTEBOOK_COMMANDS.OPEN_IN_JUPYTERLAB);
            if (result && typeof (result as Promise<unknown>).catch === 'function') {
                void (result as Promise<unknown>).catch((error) => {
                    const message = error instanceof Error ? error.message : String(error);
                    void messageService?.warn?.(`Could not open JupyterLab: ${message}`);
                });
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            void messageService?.warn?.(`Could not open JupyterLab: ${message}`);
        }
    };
    return (
        <div
            className="nuke-notebook-workbench nuke-notebook-workbench-compatibility"
            role="note"
            aria-label="Notebook compatibility guidance"
        >
            <span className="nuke-notebook-workbench-compatibility-icon codicon codicon-info" aria-hidden="true" />
            <div className="nuke-notebook-workbench-compatibility-message">
                {guidance.map((entry) => (
                    <span key={entry.kind} className="nuke-notebook-workbench-compatibility-detail">
                        <strong className="nuke-notebook-workbench-compatibility-title">{entry.title}:</strong> {entry.detail}
                    </span>
                ))}
            </div>
            {offerJupyterLab && (
                <div className="nuke-notebook-workbench-compatibility-actions">
                    {canOpen ? (
                        <button type="button" className="nuke-notebook-workbench-compatibility-action" onClick={openInJupyterLab}>
                            Open in JupyterLab
                        </button>
                    ) : (
                        <span className="nuke-notebook-workbench-compatibility-hint">
                            Save this notebook to a file to open it in JupyterLab.
                        </span>
                    )}
                </div>
            )}
        </div>
    );
};
