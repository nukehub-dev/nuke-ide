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
 * Registry implementation for domain-contributed analysis recipes.
 *
 * Contributions run eagerly on first use; invalid or duplicate recipes are
 * logged and skipped without blocking later registrations. Throwing
 * `canHandle` predicates are treated as false.
 */

import { injectable, inject, named, postConstruct } from '@theia/core/shared/inversify';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { ILogger } from '@theia/core/lib/common/logger';
import {
    NukeAnalysisArtifact,
    NukeAnalysisRecipe,
    NukeAnalysisRecipeContribution,
    NukeAnalysisRecipeRegistry
} from '../../common/nuke-analysis-recipe-protocol';

export function validateAnalysisRecipe(recipe: NukeAnalysisRecipe): string[] {
    const errors: string[] = [];
    if (!recipe || typeof recipe !== 'object') {
        return ['recipe must be an object'];
    }
    for (const field of ['id', 'version', 'label', 'ownerExtension'] as const) {
        if (typeof recipe[field] !== 'string' || recipe[field].trim().length === 0) {
            errors.push(`${field} must be a non-empty string`);
        }
    }
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(recipe.id ?? '')) {
        errors.push('id must contain only letters, digits, dots, underscores or dashes');
    }
    if (typeof recipe.canHandle !== 'function') {
        errors.push('canHandle must be a function');
    }
    if (typeof recipe.preview !== 'function') {
        errors.push('preview must be a function');
    }
    if (recipe.resolveArtifact !== undefined && typeof recipe.resolveArtifact !== 'function') {
        errors.push('resolveArtifact must be a function when present');
    }
    return errors;
}

@injectable()
export class NukeAnalysisRecipeRegistryImpl implements NukeAnalysisRecipeRegistry {
    protected readonly recipes = new Map<string, NukeAnalysisRecipe>();
    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;
    protected initialized = false;
    protected initializing = false;

    constructor(
        @inject(ContributionProvider)
        @named(NukeAnalysisRecipeContribution)
        protected readonly contributions: ContributionProvider<NukeAnalysisRecipeContribution>,
        @inject(ILogger)
        protected readonly logger: ILogger
    ) {}

    @postConstruct()
    protected initializeEagerly(): void {
        this.ensureInitialized();
    }

    protected ensureInitialized(): void {
        if (this.initialized || this.initializing) {
            return;
        }
        this.initializing = true;
        try {
            for (const contribution of this.contributions.getContributions()) {
                try {
                    contribution.registerAnalysisRecipes(this);
                } catch (error) {
                    this.logger.error(
                        `[NukeAnalysisRecipeRegistry] Contribution failed: ${error instanceof Error ? error.message : String(error)}`
                    );
                }
            }
            this.initialized = true;
        } finally {
            this.initializing = false;
        }
    }

    register(recipe: NukeAnalysisRecipe): void {
        this.ensureInitialized();
        const errors = validateAnalysisRecipe(recipe);
        if (errors.length > 0) {
            this.logger.error(`[NukeAnalysisRecipeRegistry] Rejected recipe: ${errors.join('; ')}`);
            return;
        }
        if (this.recipes.has(recipe.id)) {
            this.logger.error(`[NukeAnalysisRecipeRegistry] Duplicate recipe id ${recipe.id}; keeping first registration`);
            return;
        }
        this.recipes.set(recipe.id, recipe);
        if (this.initialized) {
            this.onDidChangeEmitter.fire();
        }
    }

    list(): readonly NukeAnalysisRecipe[] {
        this.ensureInitialized();
        return [...this.recipes.values()].sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id));
    }

    find(id: string): NukeAnalysisRecipe | undefined {
        this.ensureInitialized();
        return this.recipes.get(id);
    }

    findByArtifact(artifact: NukeAnalysisArtifact): readonly NukeAnalysisRecipe[] {
        this.ensureInitialized();
        return this.list().filter((recipe) => {
            try {
                return recipe.canHandle(artifact);
            } catch (error) {
                this.logger.warn(
                    `[NukeAnalysisRecipeRegistry] canHandle failed for ${recipe.id}: ${error instanceof Error ? error.message : String(error)}`
                );
                return false;
            }
        });
    }
}
