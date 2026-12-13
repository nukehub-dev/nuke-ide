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
 * Backend DI module for openfoam-studio.
 */

import { ContainerModule } from '@theia/core/shared/inversify';
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core/lib/common/messaging';
import { BackendApplicationContribution } from '@theia/core/lib/node';
import { OpenFOAMStudioBackendService, OPENFOAM_STUDIO_BACKEND_PATH } from '../common/openfoam-studio-protocol';
import { OpenFOAMBackendServiceImpl } from './openfoam-backend-service';

export default new ContainerModule((bind) => {
    bind(OpenFOAMBackendServiceImpl).toSelf().inSingletonScope();
    bind(OpenFOAMStudioBackendService).toService(OpenFOAMBackendServiceImpl);
    // Kills still-running FFN/OpenFOAM process trees on shutdown.
    bind(BackendApplicationContribution).toService(OpenFOAMBackendServiceImpl);

    bind(ConnectionHandler)
        .toDynamicValue(
            (ctx) =>
                new RpcConnectionHandler<OpenFOAMStudioBackendService>(OPENFOAM_STUDIO_BACKEND_PATH, () =>
                    ctx.container.get(OpenFOAMStudioBackendService)
                )
        )
        .inSingletonScope();
});
