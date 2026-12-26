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
 * Redirects Theia's stock `notebook.selectKernel` command to the unified Nuke
 * Notebook environment picker. Workbench toolbar controls, Classic toolbar
 * clicks, command palette entries and kernel history all share the same
 * environment rows, readiness, location and Create/Refresh actions.
 *
 * The owner is installed only when nuke-notebook is present and preserves the
 * stock command id as an executable alias for programmatic callers.
 *
 * @module nuke-notebook/browser/commands
 */

import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { CommandHandler, CommandRegistry, Disposable } from '@theia/core/lib/common';
import URI from '@theia/core/lib/common/uri';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';

export const STOCK_SELECT_KERNEL_COMMAND = 'notebook.selectKernel';

@injectable()
export class NotebookKernelCommandOwner implements FrontendApplicationContribution {
    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    @inject(NotebookService)
    @optional()
    protected readonly notebookService?: NotebookService;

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
        const stock = this.commands.getCommand(STOCK_SELECT_KERNEL_COMMAND);
        if (!stock) {
            this.owned?.dispose();
            this.owned = undefined;
            this.handler = undefined;
            return;
        }
        const handlers = this.commands.getAllHandlers(STOCK_SELECT_KERNEL_COMMAND);
        if (this.owned && this.handler && handlers[0] === this.handler) {
            return;
        }
        this.updating = true;
        try {
            this.owned?.dispose();
            this.owned = undefined;
            this.commands.unregisterCommand(STOCK_SELECT_KERNEL_COMMAND);
            const handler: CommandHandler = {
                execute: (item?: unknown) => this.commands.executeCommand(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT, item),
                isEnabled: (item?: unknown) => !this.isReadOnlyItem(item),
                isVisible: (item?: unknown) => !this.isReadOnlyItem(item)
            };
            this.handler = handler;
            this.owned = this.commands.registerCommand({ ...stock, label: stock.label ?? 'Select Kernel' }, handler);
        } finally {
            this.updating = false;
        }
    }

    protected isReadOnlyItem(item: unknown): boolean {
        let candidate = item;
        if (item instanceof URI) {
            try {
                candidate = this.notebookService?.getNotebookEditorModel(item);
            } catch {
                candidate = undefined;
            }
        }
        if (!candidate || typeof candidate !== 'object') {
            return false;
        }
        return (candidate as { readOnly?: unknown }).readOnly === true;
    }
}
