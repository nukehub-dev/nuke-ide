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
 * Optional toolchain provider registry.
 *
 * The registry is inert when no extension contributes a provider. It resolves
 * logical ids only; it never discovers tools, executes installers, or writes
 * manifests itself. Those operations stay inside the owning extension.
 *
 * @module nuke-core/browser
 */

import { injectable, inject, named, postConstruct } from '@theia/core/shared/inversify';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { ILogger } from '@theia/core/lib/common/logger';
import { Deferred } from '@theia/core/lib/common/promise-util';
import {
    isValidNukeToolchainDescriptor,
    normalizeNukeToolchainId,
    NUKE_TOOLCHAIN_ID_PATTERN,
    NukeToolchainContribution,
    NukeToolchainDescriptor,
    NukeToolchainFinding,
    NukeToolchainHealthResult,
    NukeToolchainInstallPlanResult,
    NukeToolchainInstallRequest,
    NukeToolchainOperationResult,
    NukeToolchainProvider,
    NukeToolchainRegistry,
    NukeToolchainResolution,
    NukeToolchainResolveRequest
} from '../../common/toolchain-protocol';

function finding(message: string, code: string): NukeToolchainFinding {
    return { severity: 'error', code, message };
}

/** Implement the optional provider registry with one initial contribution pass. */
@injectable()
export class NukeToolchainRegistryImpl implements NukeToolchainRegistry {
    protected readonly providers = new Map<string, NukeToolchainProvider>();
    protected readonly readyDeferred = new Deferred<void>();
    protected initialized = false;
    protected currentSource: string | undefined;
    private readonly onDidChangeEmitter = new Emitter<void>();

    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    constructor(
        @inject(ContributionProvider)
        @named(NukeToolchainContribution)
        protected readonly contributions: ContributionProvider<NukeToolchainContribution>,
        @inject(ILogger)
        protected readonly logger: ILogger
    ) {}

    get ready(): Promise<void> {
        void this.initialize();
        return this.readyDeferred.promise;
    }

    get hasProviders(): boolean {
        return this.providers.size > 0;
    }

    @postConstruct()
    protected initializeEagerly(): void {
        void this.initialize();
    }

    /** Run every provider contribution once. A failing provider is isolated. */
    async initialize(): Promise<void> {
        if (this.initialized) {
            return this.readyDeferred.promise;
        }
        this.initialized = true;
        try {
            for (const contribution of this.contributions.getContributions()) {
                this.currentSource = contribution.constructor.name;
                try {
                    await contribution.registerToolchains(this);
                } catch (error) {
                    this.logger.error(`[NukeToolchainRegistry] Contribution ${this.currentSource} failed:`, error);
                }
            }
        } catch (error) {
            this.logger.error('[NukeToolchainRegistry] Failed to collect contributions:', error);
        } finally {
            this.currentSource = undefined;
            this.readyDeferred.resolve();
            this.onDidChangeEmitter.fire();
        }
        return this.readyDeferred.promise;
    }

    /** Register one extension-owned provider. */
    register(provider: NukeToolchainProvider): void {
        if (
            !provider ||
            typeof provider.id !== 'string' ||
            !NUKE_TOOLCHAIN_ID_PATTERN.test(provider.id) ||
            typeof provider.discover !== 'function' ||
            typeof provider.validate !== 'function'
        ) {
            this.logger.error(`[NukeToolchainRegistry] Rejected invalid provider from ${this.currentSource ?? 'direct registration'}.`);
            return;
        }
        if (this.providers.has(provider.id)) {
            this.logger.error(`[NukeToolchainRegistry] Duplicate provider id ${provider.id}; keeping the first registration.`);
            return;
        }
        this.providers.set(provider.id, provider);
        this.onDidChangeEmitter.fire();
    }

    listProviders(): string[] {
        return [...this.providers.keys()].sort();
    }

    protected provider(id: string): NukeToolchainProvider | undefined {
        return this.providers.get(id);
    }

    async discover(provider?: string): Promise<NukeToolchainDescriptor[]> {
        await this.ready;
        const providers =
            provider === undefined
                ? [...this.providers.values()]
                : [this.provider(provider)].filter((entry): entry is NukeToolchainProvider => entry !== undefined);
        const seen = new Set<string>();
        const result: NukeToolchainDescriptor[] = [];
        for (const entry of providers) {
            let discovered: NukeToolchainDescriptor[];
            try {
                discovered = await entry.discover();
            } catch (error) {
                this.logger.error(`[NukeToolchainRegistry] Provider ${entry.id} discovery failed:`, error);
                continue;
            }
            for (const descriptor of discovered) {
                if (!isValidNukeToolchainDescriptor(descriptor) || descriptor.provider !== entry.id || seen.has(descriptor.id)) {
                    continue;
                }
                seen.add(descriptor.id);
                result.push(descriptor);
            }
        }
        return result.sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id));
    }

    async validate(provider: string, descriptor: NukeToolchainDescriptor): Promise<NukeToolchainHealthResult> {
        await this.ready;
        const entry = this.provider(provider);
        if (entry === undefined) {
            return {
                state: 'broken',
                findings: [finding(`Toolchain provider ${provider} is not installed.`, 'nuke.toolchain-provider-unavailable')],
                checkedAt: new Date().toISOString()
            };
        }
        if (!isValidNukeToolchainDescriptor(descriptor) || descriptor.provider !== provider) {
            return {
                state: 'broken',
                findings: [finding('The toolchain descriptor is invalid.', 'nuke.toolchain-invalid-descriptor')],
                checkedAt: new Date().toISOString()
            };
        }
        try {
            return await entry.validate(descriptor);
        } catch (error) {
            return {
                state: 'broken',
                findings: [finding(String(error), 'nuke.toolchain-validation-failed')],
                checkedAt: new Date().toISOString()
            };
        }
    }

    async resolve(request: NukeToolchainResolveRequest): Promise<NukeToolchainResolution | undefined> {
        await this.ready;
        if (!request || typeof request.provider !== 'string') {
            return undefined;
        }
        const entry = this.provider(request.provider);
        if (entry === undefined) {
            return undefined;
        }
        if (entry.resolve) {
            // A provider that owns resolution is authoritative: an unresolved
            // project/explicit pin must not fall through to a different tool.
            try {
                return await entry.resolve(request);
            } catch (error) {
                this.logger.error(`[NukeToolchainRegistry] Provider ${entry.id} resolution failed:`, error);
                return undefined;
            }
        }
        const descriptors = await this.discover(entry.id);
        const pick = (id: unknown, provenance: NukeToolchainResolution['provenance']): NukeToolchainResolution | undefined => {
            const normalized = normalizeNukeToolchainId(id);
            const descriptor = normalized === undefined ? undefined : descriptors.find((candidate) => candidate.id === normalized);
            return descriptor === undefined ? undefined : { descriptor, provenance, warnings: descriptor.warnings ?? [] };
        };
        const requested =
            pick(request.explicitToolchainId, 'request') ??
            pick(request.projectToolchainId, 'project') ??
            pick(request.preferenceToolchainId, 'setting');
        if (requested !== undefined) {
            return requested;
        }
        // An explicit, project, or setting pin that matched no descriptor is
        // terminal even without a provider-owned resolver.
        const pinned = [request.explicitToolchainId, request.projectToolchainId, request.preferenceToolchainId].some(
            (id) => typeof id === 'string' && id.trim().length > 0
        );
        if (pinned) {
            return undefined;
        }
        if (entry.currentId === undefined) {
            return undefined;
        }
        const current = await entry.currentId();
        return pick(current, 'managed');
    }

    async remove(provider: string, id: string): Promise<NukeToolchainOperationResult> {
        await this.ready;
        const entry = this.provider(provider);
        if (entry === undefined) {
            return {
                success: false,
                findings: [finding(`Toolchain provider ${provider} is not installed.`, 'nuke.toolchain-provider-unavailable')]
            };
        }
        if (entry.remove === undefined) {
            return {
                success: false,
                findings: [finding('This provider does not support removing toolchains.', 'nuke.toolchain-remove-unsupported')]
            };
        }
        try {
            return await entry.remove(id);
        } catch (error) {
            return { success: false, findings: [finding(String(error), 'nuke.toolchain-remove-failed')] };
        }
    }

    async planToolchainInstall(provider: string, request?: NukeToolchainInstallRequest): Promise<NukeToolchainInstallPlanResult> {
        await this.ready;
        const entry = this.provider(provider);
        if (entry === undefined) {
            return {
                success: false,
                findings: [finding(`Toolchain provider ${provider} is not installed.`, 'nuke.toolchain-provider-unavailable')]
            };
        }
        if (entry.planInstall === undefined) {
            return {
                success: false,
                findings: [finding(`Toolchain provider ${provider} has no install plan.`, 'nuke.toolchain-install-plan-unsupported')]
            };
        }
        try {
            const plan = await entry.planInstall(request);
            if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) {
                return {
                    success: false,
                    findings: [
                        finding(`Toolchain provider ${provider} returned no install plan.`, 'nuke.toolchain-install-plan-unsupported')
                    ]
                };
            }
            return { success: true, plan, findings: plan.findings ?? [] };
        } catch (error) {
            return { success: false, findings: [finding(String(error), 'nuke.toolchain-install-plan-failed')] };
        }
    }
}
