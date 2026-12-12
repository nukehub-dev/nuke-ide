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
import { OS } from '@theia/core/lib/common/os';
import type {
    NukeToolchainContribution,
    NukeToolchainDescriptor,
    NukeToolchainFinding,
    NukeToolchainHealthResult,
    NukeToolchainInstallPlan,
    NukeToolchainOperationResult,
    NukeToolchainProvider,
    NukeToolchainRegistry,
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
export class OpenFOAMToolchainProvider implements NukeToolchainProvider, NukeToolchainContribution {
    readonly id = OPENFOAM_TOOLCHAIN_PROVIDER_ID;

    /** Register this provider with the generic nuke-core toolchain registry. */
    registerToolchains(registry: NukeToolchainRegistry): void {
        registry.register(this);
    }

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

    /**
     * Pure install/repair plan for the managed OpenFOAM source installer.
     *
     * The absolute script path and selected interpreter come from the
     * probe-free `getToolchainInstaller` lookup the dashboard already uses;
     * resolving them runs nothing. When no script resolves in this build the
     * plan is a manual step naming the stable in-repo installer location and
     * the **Manage toolchains** terminal action, never a fabricated path.
     * Returning the plan executes nothing.
     */
    async planInstall(): Promise<NukeToolchainInstallPlan> {
        const installer = await this.openfoam.getToolchainInstaller();
        const script = installer.scriptPath?.trim();
        if (script === undefined || script.length === 0) {
            return {
                provider: this.id,
                steps: [
                    {
                        kind: 'manual',
                        description: 'Install the managed OpenFOAM toolchain',
                        instructions:
                            'Use Manage toolchains > Install in terminal from a build that bundles the managed installer, ' +
                            'or run extensions/openfoam-studio/python/install_openfoam_toolchain.sh from a NukeIDE checkout ' +
                            'in a terminal. When it finishes, reopen Manage toolchains, select Refresh, then Validate.'
                    }
                ]
            };
        }
        const python = installer.pythonCommand?.trim();
        const args = [
            ...(python !== undefined && python.length > 0 ? ['--python', python] : []),
            ...(this.isMacOS() ? ['--allow-macos'] : [])
        ];
        return {
            provider: this.id,
            steps: [
                {
                    kind: 'script',
                    description: 'Install or repair ESI OpenFOAM v2606 and foamForNuclear under ~/.nuke-ide/toolchains/openfoam-studio/src',
                    script,
                    args
                },
                {
                    kind: 'manual',
                    description: 'Register and validate the installed tree',
                    instructions:
                        'When the terminal installer exits, reopen Manage toolchains, select Refresh, then Validate, ' +
                        'and choose Use for this project or Use globally.'
                }
            ]
        };
    }

    /** macOS check matching the dashboard installer launch; overridable in tests. */
    protected isMacOS(): boolean {
        return OS.type() === OS.Type.OSX;
    }
}
