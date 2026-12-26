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
 * Nuke Python Frontend Module
 *
 * Wires the output channel controller, reverse-RPC event bridge, typed
 * preferences, command/menu/toolbar contributions and Nuke Tools entries.
 */

import { ContainerModule, interfaces } from '@theia/core/shared/inversify';
import { TabBarToolbarContribution } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { FrontendApplicationContribution, WebSocketConnectionProvider } from '@theia/core/lib/browser';
import { CommandContribution, MenuContribution } from '@theia/core/lib/common';
import { TestContribution } from '@theia/test/lib/browser/test-service';
import { NukeToolsContribution } from 'nuke-core/lib/common/nuke-tools-protocol';
import {
    NUKE_PYTHON_BACKEND_PATH,
    NukePythonBackendService,
    NukePythonBackendServiceInterface,
    NukePythonClient
} from '../common/nuke-python-protocol';
import { bindNukePythonPreferences } from './nuke-python-preferences';
import { NukePythonFrontendService } from './nuke-python-frontend-service';
import { NukePythonOutputController } from './nuke-python-output-controller';
import { NukePythonCommandContribution } from './commands/nuke-python-command-contribution';
import { NukePythonDebugCommandContribution } from './debug/nuke-python-debug-command-contribution';
import { NukePytestTestContribution } from './testing/nuke-pytest-test-contribution';
import { NukePythonLanguageProvider } from './intelligence/nuke-python-language-provider';
import { NukePythonLanguageServerController } from './intelligence/nuke-python-language-server-controller';
import { NukePythonLanguageServerState } from './intelligence/nuke-python-language-server-state';
import { NukePythonToolsContribution } from './tools/nuke-python-tools-contribution';

export default new ContainerModule((bind: interfaces.Bind) => {
    bindNukePythonPreferences(bind);
    bind(NukePythonFrontendService).toSelf().inSingletonScope();
    bind(NukePythonOutputController).toSelf().inSingletonScope();
    bind<NukePythonBackendServiceInterface>(NukePythonBackendService)
        .toDynamicValue((ctx) => {
            const connectionProvider = ctx.container.get(WebSocketConnectionProvider);
            const frontend = ctx.container.get(NukePythonFrontendService);
            const client: NukePythonClient = {
                onOutput: (event) => frontend.handleOutput(event),
                onExit: (event) => frontend.handleExit(event),
                onLanguageServerEvent: (event) => frontend.handleLanguageServerEvent(event)
            };
            const proxy = connectionProvider.createProxy<NukePythonBackendServiceInterface>(NUKE_PYTHON_BACKEND_PATH, client);
            frontend.setBackend(proxy);
            return proxy;
        })
        .inSingletonScope();
    bind(NukePythonLanguageServerState).toSelf().inSingletonScope();
    bind(NukePythonLanguageProvider).toSelf().inSingletonScope();
    bind(NukePythonLanguageServerController).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution)
        .toDynamicValue((ctx) => ({
            onStart: () => {
                // Resolve the lazy RPC proxy once on startup so the frontend
                // service attaches to the backend, and register language providers.
                ctx.container.get(NukePythonBackendService);
                void ctx.container.get(NukePythonLanguageProvider).initialize();
            }
        }))
        .inSingletonScope();

    bind(NukePythonCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(NukePythonCommandContribution);
    bind(MenuContribution).toService(NukePythonCommandContribution);
    bind(TabBarToolbarContribution).toService(NukePythonCommandContribution);

    bind(NukePythonDebugCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(NukePythonDebugCommandContribution);
    bind(MenuContribution).toService(NukePythonDebugCommandContribution);
    bind(TabBarToolbarContribution).toService(NukePythonDebugCommandContribution);

    bind(NukePytestTestContribution).toSelf().inSingletonScope();
    bind(TestContribution).toService(NukePytestTestContribution);

    bind(NukePythonToolsContribution).toSelf().inSingletonScope();
    bind(NukeToolsContribution).toService(NukePythonToolsContribution);
});
