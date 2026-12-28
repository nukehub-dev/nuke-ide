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

import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { NukeDialog } from 'nuke-essentials/lib/theme/browser/components';
import type { InstallPreviewModel } from './notebook-install-preview';

export function NotebookInstallDialog({
    preview,
    settle
}: {
    preview: InstallPreviewModel;
    settle: (install: boolean) => void;
}): React.JSX.Element {
    const allRequiredMissing = preview.requiredPackages.every((name) => preview.missingPackages.includes(name));
    return (
        <NukeDialog
            title="Install notebook support"
            onClose={() => settle(false)}
            maxWidth={580}
            bodyClassName="nuke-notebook-install-review"
            footer={
                <div className="nuke-notebook-install-actions">
                    <button type="button" className="theia-button secondary" data-nuke-dialog-initial-focus onClick={() => settle(false)}>
                        Cancel
                    </button>
                    <button type="button" className="theia-button" disabled={!preview.hasCommands} onClick={() => settle(true)}>
                        Install in terminal
                    </button>
                </div>
            }
        >
            <strong>{preview.targetDescription}</strong>
            <p>Install the Python packages needed to run notebook cells in this environment. You can follow progress in the terminal.</p>
            <dl>
                {preview.missingPackages.length > 0 && (
                    <>
                        <dt>Missing packages</dt>
                        <dd>{preview.missingPackages.join(', ')}</dd>
                    </>
                )}
                {!allRequiredMissing && (
                    <>
                        <dt>Required packages</dt>
                        <dd>{preview.requiredPackages.join(', ')}</dd>
                    </>
                )}
                {preview.skippedPackages.length > 0 && (
                    <>
                        <dt>Skipped (Conda only)</dt>
                        <dd>{preview.skippedPackages.join(', ')}</dd>
                    </>
                )}
            </dl>
            <details>
                <summary>Review terminal commands ({preview.commands.length})</summary>
                {preview.commands.map((command, index) => (
                    <div key={index}>
                        <p>{command.managerLabel}</p>
                        <pre>{command.command}</pre>
                        {command.cwd && <small>Working directory · {command.cwd}</small>}
                    </div>
                ))}
            </details>
        </NukeDialog>
    );
}

let cancelActive: (() => void) | undefined;

export function reviewNotebookInstall(preview: InstallPreviewModel): Promise<boolean> {
    cancelActive?.();
    return new Promise((resolve) => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        const cancel = () => settle(false);
        const settle = (install: boolean) => {
            if (cancelActive !== cancel) return;
            cancelActive = undefined;
            window.removeEventListener('pagehide', cancel);
            root.unmount();
            host.remove();
            resolve(install);
        };
        cancelActive = cancel;
        window.addEventListener('pagehide', cancel);
        root.render(<NotebookInstallDialog preview={preview} settle={settle} />);
    });
}
