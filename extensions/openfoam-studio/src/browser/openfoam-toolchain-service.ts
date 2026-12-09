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
 * OpenFOAM toolchain resolution shared by RPC spawns and the Environment card.
 *
 * The service reads only logical ids and manifests. It never probes, builds,
 * installs, or mutates a toolchain; validation stays an explicit action.
 *
 * @module openfoam-studio/browser
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import type { NukeToolchainDescriptor, NukeToolchainFinding, NukeToolchainResolution } from 'nuke-core/lib/common';
import type {
    OpenFOAMToolchainListResult,
    OpenFOAMToolchainOperationResult,
    OpenFOAMToolchainRegisterResult,
    OpenFOAMToolchainValidateResult
} from '../common/openfoam-toolchain';
import { openFOAMToolchainBashrc, openFOAMToolchainPayload } from '../common/openfoam-toolchain';
import type { OpenFOAMStudioBackendService } from '../common/openfoam-studio-protocol';
import { OpenFOAMStudioBackendService as OpenFOAMStudioBackendServiceToken } from '../common/openfoam-studio-protocol';
import { OpenFOAMStateManager } from './openfoam-state-manager';
import { OPENFOAM_TOOLCHAIN_AUTO, OPENFOAM_TOOLCHAIN_PREFERENCE } from './openfoam-studio-preferences';

/** Runtime fields applied to one backend probe or solver spawn. */
export interface OpenFOAMToolchainRuntime {
    descriptor: NukeToolchainDescriptor;
    bashrc?: string;
    pythonCommand?: string;
    provenance: NukeToolchainResolution['provenance'];
    warnings: string[];
}

/** Resolution outcome that distinguishes "none" from a blocked pin. */
export interface OpenFOAMToolchainResolution {
    runtime?: OpenFOAMToolchainRuntime;
    /** Set when a project/global pin exists but cannot be resolved on this machine. */
    blockedReason?: string;
    findings: NukeToolchainFinding[];
}

function errorFinding(message: string, code = 'openfoam.toolchain-service-unavailable'): NukeToolchainFinding {
    return { severity: 'error', code, message };
}

/** Resolve one logical OpenFOAM toolchain without substituting another one. */
@injectable()
export class OpenFOAMToolchainService {
    @inject(OpenFOAMStudioBackendServiceToken)
    protected readonly proxy: OpenFOAMStudioBackendService;

    @inject(OpenFOAMStateManager)
    protected readonly stateManager: OpenFOAMStateManager;

    @inject(PreferenceService)
    protected readonly preferences: PreferenceService;

    /** List registered and detected candidates for the Environment card. */
    async list(): Promise<OpenFOAMToolchainListResult> {
        return (
            this.proxy.listToolchains?.() ?? {
                success: false,
                toolchains: [],
                findings: [errorFinding('OpenFOAM toolchain discovery requires an updated backend.')]
            }
        );
    }

    /** Logical project pin for the active project. */
    projectToolchainId(projectFile?: string): string | undefined {
        const active = this.stateManager.projectPath;
        if (!this.stateManager.hasProject || (projectFile !== undefined && projectFile !== active)) {
            return undefined;
        }
        const state = this.stateManager.getState();
        return state && 'toolchainId' in state ? state.toolchainId : undefined;
    }

    /** Global logical preference, excluding the `auto` sentinel. */
    preferenceToolchainId(): string | undefined {
        const raw = this.preferences.get(OPENFOAM_TOOLCHAIN_PREFERENCE);
        const value = typeof raw === 'string' ? raw.trim() : '';
        return value.length === 0 || value === OPENFOAM_TOOLCHAIN_AUTO ? undefined : value;
    }

    /**
     * Resolve the project pin, global preference, or managed current pointer.
     *
     * An unresolved project/global pin returns a blocked reason. It never falls
     * through to another registered toolchain or to a discovered candidate.
     */
    async resolve(projectFile?: string): Promise<OpenFOAMToolchainResolution> {
        let projectId: string | undefined;
        try {
            projectId = this.projectToolchainId(projectFile);
        } catch {
            projectId = undefined;
        }
        let preferenceId: string | undefined;
        try {
            preferenceId = this.preferenceToolchainId();
        } catch {
            preferenceId = undefined;
        }
        const result = await (this.proxy.resolveToolchain?.({
            ...(projectId === undefined ? {} : { projectToolchainId: projectId }),
            ...(preferenceId === undefined ? {} : { preferenceToolchainId: preferenceId })
        }) ?? {
            success: false,
            resolution: undefined,
            findings: [errorFinding('Resolving an OpenFOAM toolchain requires an updated backend.')]
        });
        if (result.success && result.resolution) {
            const descriptor = result.resolution.descriptor;
            const payload = openFOAMToolchainPayload(descriptor);
            return {
                runtime: {
                    descriptor,
                    ...(openFOAMToolchainBashrc(descriptor) === undefined ? {} : { bashrc: openFOAMToolchainBashrc(descriptor) }),
                    ...(payload.pythonCommand === undefined ? {} : { pythonCommand: payload.pythonCommand }),
                    provenance: result.resolution.provenance,
                    warnings: result.resolution.warnings
                },
                findings: result.findings
            };
        }
        const pinned = projectId ?? preferenceId;
        return {
            ...(pinned === undefined
                ? {}
                : {
                      blockedReason:
                          result.findings.find(({ severity }) => severity === 'error')?.message ??
                          `The pinned OpenFOAM toolchain ${pinned} is unavailable on this machine.`
                  }),
            findings: result.findings
        };
    }

    /** Register a selected canonical `etc/bashrc`; nothing is built or run. */
    async register(request: { bashrc: string; pythonCommand?: string; label?: string }): Promise<OpenFOAMToolchainRegisterResult> {
        return (
            this.proxy.registerToolchain?.(request) ?? {
                success: false,
                created: false,
                findings: [errorFinding('OpenFOAM toolchain registration requires an updated backend.')]
            }
        );
    }

    /** Explicitly probe one registered toolchain. */
    async validate(id: string): Promise<OpenFOAMToolchainValidateResult> {
        return (
            this.proxy.validateToolchain?.({ id }) ?? {
                success: false,
                findings: [errorFinding('OpenFOAM toolchain validation requires an updated backend.')]
            }
        );
    }

    /** Set or clear the provider current pointer. */
    async setCurrent(id?: string | null): Promise<{ success: boolean; currentId?: string; findings: NukeToolchainFinding[] }> {
        return (
            this.proxy.setCurrentToolchain?.({ id: id ?? null }) ?? {
                success: false,
                findings: [errorFinding('Selecting a current OpenFOAM toolchain requires an updated backend.')]
            }
        );
    }

    /** Remove one registered manifest; the backend refuses the current pointer. */
    async remove(id: string): Promise<OpenFOAMToolchainOperationResult> {
        return (
            this.proxy.removeToolchain?.({ id }) ?? {
                success: false,
                findings: [errorFinding('OpenFOAM toolchain removal requires an updated backend.')]
            }
        );
    }
}
