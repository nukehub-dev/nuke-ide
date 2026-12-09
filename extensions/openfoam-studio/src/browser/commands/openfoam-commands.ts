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
 * OpenFOAM Studio workspace commands.
 *
 * Opening the dashboard never requires a workspace; building a case does, and
 * the dashboard explains that inside the Guided case section.
 *
 * @module openfoam-studio/browser/commands
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { OpenFOAMDashboardWidget } from '../widgets/openfoam-dashboard-widget';

export namespace OpenFOAMCommands {
    /** Command category for OpenFOAM Studio workspace commands. */
    export const CATEGORY = 'OpenFOAM/Workspace';

    /** Open or reveal the OpenFOAM Studio dashboard. */
    export const OPEN_DASHBOARD: Command = {
        id: 'nuke.openfoam.openDashboard',
        category: CATEGORY,
        label: 'Open OpenFOAM Studio'
    };
}

/** Registers the OpenFOAM Studio dashboard command. */
@injectable()
export class OpenFOAMCommandsHandler implements CommandContribution {
    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(OpenFOAMCommands.OPEN_DASHBOARD, {
            execute: () => this.openDashboard()
        });
    }

    /** Reveal the dashboard in the main area, creating it on first use. */
    async openDashboard(): Promise<OpenFOAMDashboardWidget> {
        const widget = await this.widgetManager.getOrCreateWidget<OpenFOAMDashboardWidget>(OpenFOAMDashboardWidget.ID);
        await this.shell.addWidget(widget, { area: 'main' });
        await this.shell.activateWidget(widget.id);
        return widget;
    }
}
