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
 * Nuke Notebook Backend Module
 *
 * Wires the shared session supervisor and one connection-scoped RPC service per
 * frontend connection. Closing the connection disposes every session owned by
 * it; backend shutdown stops all remaining helpers and kernels.
 */

import { ContainerModule } from '@theia/core/shared/inversify';
import { ConnectionHandler, JsonRpcConnectionHandler } from '@theia/core/lib/common';
import { BackendApplicationContribution } from '@theia/core/lib/node';
import { PythonTargetService } from 'nuke-core/lib/node/services';
import { isNativeNotebookExecutionProfile, normalizePluginProfile } from 'nuke-core/lib/common/nuke-plugin-profile';
import { NUKE_NOTEBOOK_BACKEND_PATH, NukeNotebookClient } from '../common/nuke-notebook-protocol';
import { NotebookSessionSupervisor } from './notebook-session-supervisor';
import { NotebookConnectionService } from './nuke-notebook-backend-service';

export default new ContainerModule((bind) => {
    bind(NotebookSessionSupervisor).toSelf().inSingletonScope();

    bind<ConnectionHandler>(ConnectionHandler)
        .toDynamicValue(
            ({ container }) =>
                new JsonRpcConnectionHandler<NukeNotebookClient>(NUKE_NOTEBOOK_BACKEND_PATH, (client) => {
                    const supervisor = container.get(NotebookSessionSupervisor);
                    const lookup = container.get(PythonTargetService);
                    const profile = normalizePluginProfile(process.env.NUKE_PLUGIN_PROFILE);
                    const nativeExecution = isNativeNotebookExecutionProfile(profile);
                    const connection = new NotebookConnectionService(supervisor, lookup, client, undefined, { profile, nativeExecution });
                    const closeEvents = (client as { onDidCloseConnection?: (listener: () => void) => { dispose(): void } })
                        .onDidCloseConnection;
                    if (typeof closeEvents === 'function') {
                        closeEvents(() => {
                            void connection.onDidClose();
                        });
                    }
                    return connection;
                })
        )
        .inSingletonScope();

    bind(BackendApplicationContribution)
        .toDynamicValue(({ container }) => ({
            onStop: async () => {
                await container.get(NotebookSessionSupervisor).shutdownAll();
            }
        }))
        .inSingletonScope();
});
