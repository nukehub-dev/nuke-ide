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
 * Neutral analysis-recipe contract for domain -> notebook handoffs.
 *
 * Domain extensions contribute reviewed recipe builders that turn an
 * explicitly selected artifact into portable Markdown and Python cells. The
 * notebook extension owns preview, insertion, execution and file behavior;
 * domains own input selection, exports, schema support and generated code.
 * Recipes never execute code, install packages or launch simulations.
 *
 * @module nuke-core/common
 */

import type { Event } from '@theia/core/lib/common/event';

/** One explicitly selected workspace artifact offered to a recipe. */
export interface NukeAnalysisArtifact {
    /** Workspace file URI or absolute path, validated by the notebook backend on insertion. */
    uri: string;
    /** Stable domain kind, for example `openmc.statepoint`, `cad.document`, `festim.run`. */
    kind: string;
    /** Optional content revision or digest observed at selection time. */
    revision?: string;
    /** Optional byte size observed at selection time. */
    size?: number;
    displayName?: string;
}

export interface NukeAnalysisRecipeCell {
    kind: 'markdown' | 'code';
    source: string;
}

export interface NukeAnalysisRecipePreviewRequest {
    artifact: NukeAnalysisArtifact;
    workspaceRoot?: string;
    notebookUri?: string;
    targetDisplayName?: string;
}

export interface NukeAnalysisRecipePreview {
    recipeId: string;
    recipeVersion: string;
    title: string;
    /** Human-readable provenance: for example a run directory and completed-run summary. */
    origin: string;
    artifact: NukeAnalysisArtifact;
    /** Python distributions/imports the generated cells expect in the selected interpreter. */
    dependencies: string[];
    cells: NukeAnalysisRecipeCell[];
    /** Optional namespaced, non-secret provenance safe for notebook metadata. */
    provenance?: Record<string, unknown>;
    warnings?: string[];
    /** Owner command that opens the artifact in its native viewer, when supported. */
    openArtifactCommandId?: string;
}

/** One domain-owned recipe builder. */
export interface NukeAnalysisRecipe {
    readonly id: string;
    readonly version: string;
    readonly label: string;
    readonly ownerExtension: string;
    canHandle(artifact: NukeAnalysisArtifact): boolean;
    preview(request: NukeAnalysisRecipePreviewRequest): Promise<NukeAnalysisRecipePreview>;
    /** Optional re-check before insertion; return false when the artifact changed. */
    revalidate?(artifact: NukeAnalysisArtifact, preview: NukeAnalysisRecipePreview): Promise<boolean>;
}

export const NukeAnalysisRecipeContribution = Symbol('NukeAnalysisRecipeContribution');
export interface NukeAnalysisRecipeContribution {
    registerAnalysisRecipes(registry: NukeAnalysisRecipeRegistry): void;
}

export const NukeAnalysisRecipeRegistry = Symbol('NukeAnalysisRecipeRegistry');
export interface NukeAnalysisRecipeRegistry {
    register(recipe: NukeAnalysisRecipe): void;
    list(): readonly NukeAnalysisRecipe[];
    find(id: string): NukeAnalysisRecipe | undefined;
    findByArtifact(artifact: NukeAnalysisArtifact): readonly NukeAnalysisRecipe[];
    readonly onDidChange: Event<void>;
}
