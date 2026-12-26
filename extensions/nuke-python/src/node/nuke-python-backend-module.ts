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
 * Nuke Python Backend Module
 *
 * Wires shared run/REPL/Ruff/pytest services and one owner-scoped RPC
 * connection service per frontend connection.
 */

import { ContainerModule } from '@theia/core/shared/inversify';
import { ConnectionHandler, JsonRpcConnectionHandler } from '@theia/core/lib/common';
import { PreferenceProvider, PreferenceScope } from '@theia/core/lib/common/preferences';
import { BackendApplicationContribution } from '@theia/core/lib/node';
import { ConnectionContainerModule } from '@theia/core/lib/node/messaging/connection-container-module';
import { DebugAdapterContribution } from '@theia/debug/lib/common/debug-model';
import { PythonTargetService } from 'nuke-core/lib/node/services';
import { NUKE_PYTHON_BACKEND_PATH, NukePythonClient } from '../common/nuke-python-protocol';
import { NukePythonDebugAdapterContribution } from './debug/nuke-python-debug-adapter';
import { NukePythonConnectionService } from './nuke-python-backend-service';
import { PythonIntelligenceService } from './python-intelligence-service';
import { PythonLanguageServerService } from './python-language-server-service';
import { PythonPytestService } from './python-pytest-service';
import { PythonReplService } from './python-repl-service';
import { PythonRuffService } from './python-ruff-service';
import { PythonRunService } from './python-run-service';

const nukeDebugConnectionModule = ConnectionContainerModule.create(({ bind }) => {
    bind(DebugAdapterContribution).to(NukePythonDebugAdapterContribution).inSingletonScope();
});

export default new ContainerModule((bind) => {
    bind(ConnectionContainerModule).toConstantValue(nukeDebugConnectionModule);
    bind(PythonRunService)
        .toDynamicValue(({ container }) => new PythonRunService({ lookup: container.get(PythonTargetService) }))
        .inSingletonScope();
    bind(PythonReplService)
        .toDynamicValue(({ container }) => new PythonReplService({ lookup: container.get(PythonTargetService) }))
        .inSingletonScope();
    bind(PythonRuffService)
        .toDynamicValue(({ container }) => new PythonRuffService({ lookup: container.get(PythonTargetService) }))
        .inSingletonScope();
    bind(PythonPytestService)
        .toDynamicValue(({ container }) => new PythonPytestService({ lookup: container.get(PythonTargetService) }))
        .inSingletonScope();
    bind(PythonIntelligenceService)
        .toDynamicValue(({ container }) => new PythonIntelligenceService({ lookup: container.get(PythonTargetService) }))
        .inSingletonScope();
    bind(PythonLanguageServerService)
        .toDynamicValue(({ container }) => {
            const userPreferences = container.getNamed<PreferenceProvider>(PreferenceProvider, PreferenceScope.User);
            return new PythonLanguageServerService({
                lookup: container.get(PythonTargetService),
                userPreferences: {
                    ready: userPreferences.ready,
                    getPreferences: () => userPreferences.getPreferences()
                }
            });
        })
        .inSingletonScope();
    const connections = new Set<NukePythonConnectionService>();
    bind<ConnectionHandler>(ConnectionHandler)
        .toDynamicValue(
            ({ container }) =>
                new JsonRpcConnectionHandler<NukePythonClient>(NUKE_PYTHON_BACKEND_PATH, (client) => {
                    const services = {
                        runs: container.get(PythonRunService),
                        repls: container.get(PythonReplService),
                        ruff: container.get(PythonRuffService),
                        pytest: container.get(PythonPytestService),
                        intelligence: container.get(PythonIntelligenceService),
                        languageServer: container.get(PythonLanguageServerService)
                    };
                    const lookup = container.get(PythonTargetService);
                    const connection = new NukePythonConnectionService(services, lookup, client);
                    connections.add(connection);
                    const closeEvents = (client as { onDidCloseConnection?: (listener: () => void) => { dispose(): void } })
                        .onDidCloseConnection;
                    if (typeof closeEvents === 'function') {
                        closeEvents(() => {
                            connections.delete(connection);
                            void connection.disposeOwner();
                        });
                    }
                    return connection;
                })
        )
        .inSingletonScope();

    bind(BackendApplicationContribution)
        .toDynamicValue(() => ({
            onStop: async () => {
                const active = [...connections];
                connections.clear();
                await Promise.all(active.map((connection) => connection.disposeOwner().catch(() => undefined)));
            }
        }))
        .inSingletonScope();
});
