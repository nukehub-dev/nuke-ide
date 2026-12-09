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
// 3. Neither the name of the copyright holder nor the names of its contributors
//    may be used to endorse or promote products derived from this software
//    without specific prior written permission.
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
 * Browser-side OpenFOAM toolchain provider.
 *
 * The provider is a thin adapter over the OpenFOAM frontend service: the Node
 * backend owns discovery, manifests, and probes, while this class exposes the
 * generic nuke-core provider contract.
 *
 * @module openfoam-studio/browser
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import type {
    NukeToolchainDescriptor,
    NukeToolchainFinding,
    NukeToolchainHealthResult,
    NukeToolchainOperationResult,
    NukeToolchainProvider,
    NukeToolchainResolution,
    NukeToolchainResolveRequest
} from 'nuke-core/lib/common';
import { OPENFOAM_TOOLCHAIN_PROVIDER_ID } from '../common/openfoam-toolchain';
import { OpenFOAMFrontendService } from './openfoam-studio-frontend-service';

/** Provider finding when the backend cannot answer a toolchain request. */
function unavailableFinding(message: string): NukeToolchainFinding {
    return { severity: 'error', code: 'openfoam.toolchain-provider-unavailable', message };
}

/** Resolve one provider selection without substituting a different version. */
@injectable()
export class OpenFOAMToolchainProvider implements NukeToolchainProvider {
    readonly id = OPENFOAM_TOOLCHAIN_PROVIDER_ID;

    @inject(OpenFOAMFrontendService)
    protected readonly openfoam: OpenFOAMFrontendService;

    /** List registered manifests and bounded detected candidates. */
    async discover(): Promise<NukeToolchainDescriptor[]> {
        const result = await this.openfoam.listToolchains();
        return result.success ? result.toolchains.map((entry) => entry.descriptor) : [];
    }

    /** Validate one registered descriptor through the existing environment probe. */
    async validate(descriptor: NukeToolchainDescriptor): Promise<NukeToolchainHealthResult> {
        const result = await this.openfoam.validateToolchain({ id: descriptor.id });
        if (result.health !== undefined) {
            return result.health;
        }
        return {
            state: 'broken',
            findings:
                result.findings.length > 0
                    ? result.findings
                    : [unavailableFinding(`The OpenFOAM toolchain ${descriptor.id} could not be validated.`)],
            checkedAt: new Date().toISOString()
        };
    }

    /** Resolve explicit, project, preference, then the provider current pointer. */
    async resolve(request: Omit<NukeToolchainResolveRequest, 'provider'>): Promise<NukeToolchainResolution | undefined> {
        const result = await this.openfoam.resolveToolchain({
            ...(request.explicitToolchainId === undefined ? {} : { explicitToolchainId: request.explicitToolchainId }),
            ...(request.projectToolchainId === undefined ? {} : { projectToolchainId: request.projectToolchainId }),
            ...(request.preferenceToolchainId === undefined ? {} : { preferenceToolchainId: request.preferenceToolchainId })
        });
        return result.resolution;
    }

    /** Current registered id, when the pointer resolves on this machine. */
    async currentId(): Promise<string | undefined> {
        const result = await this.openfoam.listToolchains();
        return result.success ? result.currentId : undefined;
    }

    /** Remove one registered manifest that the current pointer does not reference. */
    async remove(id: string): Promise<NukeToolchainOperationResult> {
        return this.openfoam.removeToolchain({ id });
    }
}
