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
 * Optional notebook 3D scene provider registry with strict active-context
 * budgets. Zero providers in a bare build leaves every method inert.
 *
 * @module nuke-core/browser
 */

import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { ILogger } from '@theia/core/lib/common/logger';
import {
    NUKE_NOTEBOOK_SCENE_LIMITS,
    NUKE_NOTEBOOK_SCENE_PROVIDER_VERSION,
    NukeNotebookSceneContribution,
    NotebookSceneProvider,
    NukeNotebookSceneRegistry,
    NotebookSceneSlot
} from '../../common/notebook-scene-protocol';

function validProvider(provider: NotebookSceneProvider): boolean {
    return (
        !!provider &&
        typeof provider.id === 'string' &&
        /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(provider.id) &&
        typeof provider.label === 'string' &&
        provider.label.trim().length > 0 &&
        provider.version === NUKE_NOTEBOOK_SCENE_PROVIDER_VERSION &&
        typeof provider.mount === 'function'
    );
}

@injectable()
export class NukeNotebookSceneRegistryImpl implements NukeNotebookSceneRegistry {
    protected readonly providers = new Map<string, NotebookSceneProvider>();
    protected readonly ownerCounts = new Map<string, number>();
    protected active = 0;
    protected initialized = false;
    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    constructor(
        @inject(ContributionProvider)
        @named(NukeNotebookSceneContribution)
        protected readonly contributions: ContributionProvider<NukeNotebookSceneContribution>,
        @inject(ILogger)
        protected readonly logger: ILogger
    ) {}

    @postConstruct()
    protected initialize(): void {
        if (this.initialized) {
            return;
        }
        this.initialized = true;
        for (const contribution of this.contributions.getContributions()) {
            try {
                contribution.registerNotebookScenes(this);
            } catch (error) {
                this.logger.error(
                    `[NukeNotebookSceneRegistry] Contribution failed: ${error instanceof Error ? error.message : String(error)}`
                );
            }
        }
    }

    get hasProvider(): boolean {
        return this.providers.size > 0;
    }

    get activeSceneCount(): number {
        return this.active;
    }

    listProviders(): readonly NotebookSceneProvider[] {
        return [...this.providers.values()];
    }

    getProvider(): NotebookSceneProvider | undefined {
        return this.providers.values().next().value;
    }

    register(provider: NotebookSceneProvider): Disposable {
        if (!validProvider(provider)) {
            this.logger.error('[NukeNotebookSceneRegistry] Rejected invalid notebook scene provider');
            return Disposable.NULL;
        }
        if (this.providers.has(provider.id)) {
            this.logger.error(`[NukeNotebookSceneRegistry] Duplicate provider id ${provider.id}; keeping first registration`);
            return Disposable.NULL;
        }
        this.providers.set(provider.id, provider);
        this.onDidChangeEmitter.fire();
        return Disposable.create(() => {
            if (this.providers.get(provider.id) === provider) {
                this.providers.delete(provider.id);
                this.onDidChangeEmitter.fire();
            }
        });
    }

    acquireSceneSlot(ownerKey: string): NotebookSceneSlot | undefined {
        const owner = ownerKey || 'default';
        const usedByOwner = this.ownerCounts.get(owner) ?? 0;
        if (this.active >= NUKE_NOTEBOOK_SCENE_LIMITS.maxActiveApplicationWide) {
            return undefined;
        }
        if (usedByOwner >= NUKE_NOTEBOOK_SCENE_LIMITS.maxActivePerEditor) {
            return undefined;
        }
        this.active += 1;
        this.ownerCounts.set(owner, usedByOwner + 1);
        let released = false;
        return {
            dispose: () => {
                if (released) {
                    return;
                }
                released = true;
                this.active = Math.max(0, this.active - 1);
                const remaining = (this.ownerCounts.get(owner) ?? 1) - 1;
                if (remaining <= 0) {
                    this.ownerCounts.delete(owner);
                } else {
                    this.ownerCounts.set(owner, remaining);
                }
            }
        };
    }
}
