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
 * OpenFOAM Studio frontend module.
 *
 * Registers the JSON-RPC backend proxy, the frontend service, the dashboard
 * command and widget factory, and the Nuke Tools entry. There is no NukeAI
 * capability and no raw dictionary editor: the guided build and the run go
 * through the foamForNuclear bridge only.
 *
 * @module openfoam-studio/browser
 */

import { ContainerModule, injectable } from '@theia/core/shared/inversify';
import { WebSocketConnectionProvider, WidgetFactory } from '@theia/core/lib/browser';
import { CommandContribution } from '@theia/core/lib/common';
import { NukeToolsContribution, NukeToolsRegistry } from 'nuke-core/lib/common/nuke-tools-protocol';
import { OPENFOAM_STUDIO_BACKEND_PATH, OpenFOAMStudioBackendService } from '../common/openfoam-studio-protocol';
import { OpenFOAMFrontendService } from './openfoam-studio-frontend-service';
import { OpenFOAMCommands, OpenFOAMCommandsHandler } from './commands/openfoam-commands';
import { OPENFOAM_DASHBOARD_WIDGET_ID, OpenFOAMDashboardWidget } from './widgets/openfoam-dashboard-widget';

import './widgets/openfoam-dashboard.css';

/** Nuke Tools entry that opens the dashboard. */
@injectable()
export class OpenFOAMToolsContribution implements NukeToolsContribution {
    registerTools(registry: NukeToolsRegistry): void {
        registry.registerItem({
            id: 'openfoam.workspace.open',
            label: 'Open OpenFOAM Studio',
            commandId: OpenFOAMCommands.OPEN_DASHBOARD.id,
            category: ['OpenFOAM Studio', 'Workspace'],
            order: 'a',
            icon: 'flame',
            description: 'Probe the foamForNuclear toolchain and build the guided 1D slab case.'
        });
    }
}

/** The OpenFOAM Studio frontend {@link ContainerModule}. */
export default new ContainerModule((bind) => {
    bind(OpenFOAMStudioBackendService)
        .toDynamicValue((ctx) => {
            const connectionProvider = ctx.container.get(WebSocketConnectionProvider);
            return connectionProvider.createProxy<OpenFOAMStudioBackendService>(OPENFOAM_STUDIO_BACKEND_PATH);
        })
        .inSingletonScope();

    bind(OpenFOAMFrontendService).toSelf().inSingletonScope();

    bind(OpenFOAMCommandsHandler).toSelf().inSingletonScope();
    bind(CommandContribution).toService(OpenFOAMCommandsHandler);

    bind(OpenFOAMToolsContribution).toSelf().inSingletonScope();
    bind(NukeToolsContribution).toService(OpenFOAMToolsContribution);

    bind(OpenFOAMDashboardWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue((ctx) => ({
            id: OPENFOAM_DASHBOARD_WIDGET_ID,
            createWidget: () => ctx.container.get(OpenFOAMDashboardWidget)
        }))
        .inSingletonScope();
});
