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
 * Nuke Notebook entries in the Nuke Tools sidebar.
 *
 * Only the notebook UX commands live here; notebook execution remains on
 * Theia's stock notebook toolbar/palette commands.
 *
 * @module nuke-notebook/browser/ux
 */

import { injectable } from '@theia/core/shared/inversify';
import { NukeToolsContribution, NukeToolsRegistry } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { NOTEBOOK_COMMAND_LABELS } from './notebook-command-labels';

@injectable()
export class NukeNotebookToolsContribution implements NukeToolsContribution {
    registerTools(registry: NukeToolsRegistry): void {
        const visible = (): boolean => true;
        const category = ['Nuke Notebook'];
        const sectionOrder = 'c';

        registry.registerItem({
            id: 'nuke.notebook.newJupyterNotebook',
            label: NOTEBOOK_COMMAND_LABELS.NEW_JUPYTER_NOTEBOOK,
            commandId: NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK,
            category,
            sectionOrder,
            order: 'a',
            icon: 'new-file',
            description: 'Create a blank standard .ipynb notebook in the workspace.',
            keywords: ['ipynb', 'jupyter', 'create', 'new'],
            visible
        });

        registry.registerItem({
            id: 'nuke.notebook.chooseEnvironment',
            label: NOTEBOOK_COMMAND_LABELS.CHOOSE_ENVIRONMENT,
            commandId: NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT,
            category,
            sectionOrder,
            order: 'b',
            icon: 'server-environment',
            description: 'Choose the Python environment for the active notebook.',
            keywords: ['kernel', 'python', 'environment', 'interpreter'],
            visible
        });

        registry.registerItem({
            id: 'nuke.notebook.openInJupyterLab',
            label: NOTEBOOK_COMMAND_LABELS.OPEN_IN_JUPYTERLAB,
            commandId: NOTEBOOK_COMMANDS.OPEN_IN_JUPYTERLAB,
            category,
            sectionOrder,
            order: 'c1',
            icon: 'link-external',
            description: 'Open the saved notebook in JupyterLab in a terminal.',
            keywords: ['jupyterlab', 'widgets', 'julia', 'compatibility', 'external'],
            visible
        });

        registry.registerItem({
            id: 'nuke.notebook.useWorkspaceEnvironment',
            label: NOTEBOOK_COMMAND_LABELS.USE_WORKSPACE_ENVIRONMENT,
            commandId: NOTEBOOK_COMMANDS.USE_WORKSPACE_ENVIRONMENT,
            category,
            sectionOrder,
            order: 'c',
            icon: 'sync',
            description: 'Offer to switch the active notebook to the workspace Python environment.',
            keywords: ['workspace', 'python', 'environment', 'switch'],
            visible
        });

        registry.registerItem({
            id: 'nuke.notebook.installSupport',
            label: NOTEBOOK_COMMAND_LABELS.INSTALL_SUPPORT,
            commandId: NOTEBOOK_COMMANDS.INSTALL_SUPPORT,
            category,
            sectionOrder,
            order: 'd',
            icon: 'cloud-download',
            description: 'Preview and install notebook support into the selected Python environment.',
            keywords: ['ipykernel', 'install', 'packages', 'setup'],
            visible
        });

        registry.registerItem({
            id: 'nuke.notebook.showSessions',
            label: NOTEBOOK_COMMAND_LABELS.SHOW_SESSIONS,
            commandId: NOTEBOOK_COMMANDS.SHOW_SESSIONS,
            category,
            sectionOrder,
            order: 'e',
            icon: 'list-unordered',
            description: 'List live notebook sessions and focus or shut down one.',
            keywords: ['sessions', 'kernel', 'running', 'shutdown'],
            visible
        });

        registry.registerItem({
            id: 'nuke.notebook.toggleOutline',
            label: NOTEBOOK_COMMAND_LABELS.TOGGLE_OUTLINE,
            commandId: NOTEBOOK_COMMANDS.TOGGLE_OUTLINE,
            category,
            sectionOrder,
            order: 'f',
            icon: 'list-tree',
            description: 'Open the active notebook outline as a keyboard picker.',
            keywords: ['outline', 'headings', 'navigation'],
            visible
        });
    }
}
