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
 * Nuke Prompt Action Registry
 *
 * Collects declarative prompt actions from every
 * {@link NukePromptActionContribution}, validates them defensively,
 * deduplicates by id, and exposes a stable ordered view plus change
 * notifications. A throwing contribution or an invalid action is logged and
 * skipped; it never prevents later contributions from registering.
 *
 * @module nuke-core/browser/capabilities
 */

import { injectable, inject, named, postConstruct } from '@theia/core/shared/inversify';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { ILogger } from '@theia/core/lib/common/logger';
import { Deferred } from '@theia/core/lib/common/promise-util';
import {
    NukePromptAction,
    NukePromptActionContribution,
    NukePromptActionRegistry,
    compareNukePromptActions,
    validateNukePromptAction
} from '../../common/nuke-prompt-action-protocol';

/**
 * Registry implementation. Contributions run once during `initialize`, and a
 * failing contribution never rejects {@link ready}.
 */
@injectable()
export class NukePromptActionRegistryImpl implements NukePromptActionRegistry {
    protected readonly actions = new Map<string, NukePromptAction>();
    protected readonly sources = new Map<string, string>();
    protected readonly duplicateIds = new Set<string>();
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected readonly readyDeferred = new Deferred<void>();
    protected currentSource: string | undefined;
    protected initialPassComplete = false;
    protected initialized = false;

    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Resolves after the initial contribution pass; starts the pass if it has not run yet. */
    get ready(): Promise<void> {
        void this.initialize();
        return this.readyDeferred.promise;
    }

    constructor(
        @inject(ContributionProvider)
        @named(NukePromptActionContribution)
        protected readonly contributions: ContributionProvider<NukePromptActionContribution>,
        @inject(ILogger)
        protected readonly logger: ILogger
    ) {}

    /** Start the initial contribution pass eagerly without making DI resolution async. */
    @postConstruct()
    protected initializeEagerly(): void {
        void this.initialize();
    }

    /** Run every contribution once. Safe to call more than once. */
    initialize(): Promise<void> {
        return this.runInitialPass();
    }

    register(action: NukePromptAction): void {
        const source = this.currentSource ?? 'direct registration';
        const errors = validateNukePromptAction(action);
        if (errors.length > 0) {
            this.logger.error(`[NukePromptActionRegistry] Rejected action from ${source}: ${errors.join('; ')}`);
            return;
        }
        const existingSource = this.sources.get(action.id);
        if (existingSource !== undefined) {
            if (!this.duplicateIds.has(action.id)) {
                this.duplicateIds.add(action.id);
                this.logger.error(
                    `[NukePromptActionRegistry] Duplicate action id ${action.id}: keeping ${existingSource}, ignoring ${source}`
                );
            }
            return;
        }
        this.actions.set(action.id, action);
        this.sources.set(action.id, source);
        if (this.initialPassComplete) {
            this.onDidChangeEmitter.fire();
        }
    }

    get(id: string): NukePromptAction | undefined {
        return this.actions.get(id);
    }

    getAll(): readonly NukePromptAction[] {
        return Array.from(this.actions.values()).sort(compareNukePromptActions);
    }

    /** Run every contribution once. Safe to call more than once. */
    protected async runInitialPass(): Promise<void> {
        if (this.initialized) {
            return;
        }
        this.initialized = true;
        try {
            for (const contribution of this.contributions.getContributions()) {
                this.currentSource = this.describeContribution(contribution);
                try {
                    await contribution.registerPromptActions(this);
                } catch (error) {
                    this.logger.error(`[NukePromptActionRegistry] Contribution ${this.currentSource} failed:`, error);
                }
            }
        } catch (error) {
            this.logger.error('[NukePromptActionRegistry] Failed to collect prompt-action contributions:', error);
        } finally {
            this.currentSource = undefined;
            this.initialPassComplete = true;
            this.readyDeferred.resolve();
            this.onDidChangeEmitter.fire();
        }
    }

    protected describeContribution(contribution: NukePromptActionContribution): string {
        const name = (contribution as { constructor?: { name?: string } }).constructor?.name;
        return name ? `contribution ${name}` : 'anonymous contribution';
    }
}
