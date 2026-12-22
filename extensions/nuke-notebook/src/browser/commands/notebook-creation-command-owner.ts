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
 * Single visible owner for notebook creation.
 *
 * The built-in `vscode.ipynb` plugin always contributes
 * `ipynb.newUntitledIpynb` ("Create: New Jupyter Notebook"). When nuke-notebook
 * is present, that command is redirected to the Nuke creation command and
 * hidden from the palette and menus so users see exactly one New Jupyter
 * Notebook action. The plugin command id stays executable for programmatic
 * callers and for builds where nuke-notebook is pruned.
 *
 * @module nuke-notebook/browser/commands
 */

import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { CommandHandler, CommandRegistry, Disposable } from '@theia/core/lib/common';
import { inject, injectable } from '@theia/core/shared/inversify';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';

export const BUILTIN_NEW_NOTEBOOK_COMMAND = 'ipynb.newUntitledIpynb';

@injectable()
export class NotebookCreationCommandOwner implements FrontendApplicationContribution {
    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    protected owned?: Disposable;
    protected handler?: CommandHandler;
    protected listener?: Disposable;
    protected updating = false;

    onStart(): void {
        if (!this.listener) {
            this.listener = this.commands.onCommandsChanged(() => this.ensureOwnerHandler());
        }
        this.ensureOwnerHandler();
    }

    protected ensureOwnerHandler(): void {
        if (this.updating) {
            return;
        }
        if (!this.commands.getCommand(BUILTIN_NEW_NOTEBOOK_COMMAND)) {
            this.owned?.dispose();
            this.owned = undefined;
            this.handler = undefined;
            return;
        }
        const handlers = this.commands.getAllHandlers(BUILTIN_NEW_NOTEBOOK_COMMAND);
        if (this.owned && this.handler && handlers[0] === this.handler) {
            return;
        }
        this.updating = true;
        try {
            this.owned?.dispose();
            this.owned = undefined;
            // Remove the plugin's labelled command metadata and handler. The
            // replacement keeps the id executable without a palette label.
            this.commands.unregisterCommand(BUILTIN_NEW_NOTEBOOK_COMMAND);
            const handler: CommandHandler = {
                execute: () => this.commands.executeCommand(NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK),
                isEnabled: () => true,
                isVisible: () => false
            };
            this.handler = handler;
            this.owned = this.commands.registerCommand({ id: BUILTIN_NEW_NOTEBOOK_COMMAND }, handler);
        } finally {
            this.updating = false;
        }
    }
}
