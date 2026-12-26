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
 * Immutable presentation model and dialog adapter contract for notebook
 * analysis review. Pure helpers live here so mapping, destination gating,
 * display truncation and single-resolution settlement can be tested without
 * React, Theia widgets or a browser DOM.
 *
 * @module nuke-notebook/browser/analysis
 */

export type NotebookAnalysisReviewChoice = 'insert' | 'new' | 'cancel';

export const NOTEBOOK_ANALYSIS_REVIEW_LIMITS = {
    maxCellChars: 8_000,
    maxTotalSourceChars: 60_000,
    maxFieldChars: 4_000,
    maxWarnings: 32,
    maxWarningChars: 500,
    maxDependencies: 64,
    maxDependencyChars: 200
} as const;

export interface NotebookAnalysisReviewPreviewLike {
    readonly title: string;
    readonly origin: string;
    readonly recipeId: string;
    readonly recipeVersion: string;
    readonly dependencies: readonly string[];
    readonly warnings: readonly string[];
    readonly cells: readonly { readonly kind: 'markdown' | 'code'; readonly source: string }[];
}

export interface NotebookAnalysisReviewCell {
    readonly index: number;
    readonly kind: 'markdown' | 'code';
    readonly label: string;
    readonly source: string;
    readonly originalLength: number;
    readonly truncated: boolean;
    readonly omitted: boolean;
}

export interface NotebookAnalysisReviewModel {
    readonly title: string;
    readonly previewTitle: string;
    readonly origin: string;
    readonly recipeId: string;
    readonly recipeVersion: string;
    readonly relativeArtifactPath: string;
    readonly rootLabel: string;
    readonly notebookLabel: string;
    readonly insertionLabel: string;
    readonly destinationLabel: string;
    readonly interpreterLabel: string;
    readonly interpreter: string;
    readonly dependencies: readonly string[];
    readonly warnings: readonly string[];
    readonly cells: readonly NotebookAnalysisReviewCell[];
    readonly cellCount: number;
    readonly canInsert: boolean;
    readonly canNew: boolean;
    readonly insertLabel: string;
    readonly newLabel: string;
    readonly cancelLabel: string;
}

export interface BuildNotebookAnalysisReviewInput {
    readonly preview: NotebookAnalysisReviewPreviewLike;
    readonly relativeArtifactPath: string;
    readonly rootLabel?: string;
    readonly notebookLabel?: string;
    readonly insertionLabel?: string;
    readonly destinationLabel?: string;
    readonly interpreterLabel?: string;
    readonly interpreter?: string;
    readonly canInsert: boolean;
    readonly canNew: boolean;
    readonly insertLabel?: string;
    readonly newLabel?: string;
    readonly cancelLabel?: string;
}

function boundLabel(value: string | undefined, fallback: string, maxLength: number): string {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (!trimmed) {
        return fallback;
    }
    return trimmed.length > maxLength ? `${trimmed.slice(0, Math.max(0, maxLength - 3))}...` : trimmed;
}

function cleanLabel(value: string | undefined, fallback: string): string {
    return boundLabel(value, fallback, NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxFieldChars);
}

/** Build an immutable, bounded review model from validated preview data. */
export function buildNotebookAnalysisReviewModel(input: BuildNotebookAnalysisReviewInput): NotebookAnalysisReviewModel {
    const cells: NotebookAnalysisReviewCell[] = [];
    let remainingChars: number = NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxTotalSourceChars;
    for (let index = 0; index < input.preview.cells.length; index += 1) {
        const cell = input.preview.cells[index];
        const originalLength = cell.source.length;
        const available = Math.max(0, Math.min(NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxCellChars, remainingChars));
        let source = cell.source;
        let truncated = false;
        let omitted = false;
        if (originalLength > available) {
            truncated = true;
            if (available === 0) {
                source = '';
                omitted = true;
            } else {
                source = cell.source.slice(0, available);
                remainingChars = Math.max(0, remainingChars - available);
            }
        } else {
            remainingChars = Math.max(0, remainingChars - originalLength);
        }
        cells.push(
            Object.freeze({
                index,
                kind: cell.kind,
                label: `Cell ${index + 1}`,
                source,
                originalLength,
                truncated,
                omitted
            })
        );
    }
    const dependencies = input.preview.dependencies
        .slice(0, NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxDependencies)
        .map((entry) => boundLabel(entry, 'Unnamed dependency', NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxDependencyChars));
    const warnings = input.preview.warnings
        .slice(0, NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxWarnings)
        .map((entry) => boundLabel(entry, 'Review this warning.', NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxWarningChars));
    const canInsert = input.canInsert === true;
    const canNew = input.canNew === true;
    return Object.freeze({
        title: 'Review analysis',
        previewTitle: cleanLabel(input.preview.title, 'Analysis preview'),
        origin: cleanLabel(input.preview.origin, 'Selected workspace artifact'),
        recipeId: cleanLabel(input.preview.recipeId, 'analysis'),
        recipeVersion: cleanLabel(input.preview.recipeVersion, '0.0.0'),
        relativeArtifactPath: cleanLabel(input.relativeArtifactPath, 'artifact'),
        rootLabel: cleanLabel(input.rootLabel, 'Workspace'),
        notebookLabel: cleanLabel(input.notebookLabel, 'Untitled notebook'),
        insertionLabel: cleanLabel(input.insertionLabel, canInsert ? 'Insert below the selected cell' : 'New untitled notebook'),
        destinationLabel: cleanLabel(
            input.destinationLabel,
            canInsert ? 'Insert into the current notebook' : 'Create a new untitled notebook'
        ),
        interpreterLabel: cleanLabel(input.interpreterLabel, 'Notebook environment'),
        interpreter: cleanLabel(input.interpreter, 'Not selected yet'),
        dependencies: Object.freeze(dependencies),
        warnings: Object.freeze(warnings),
        cells: Object.freeze(cells),
        cellCount: input.preview.cells.length,
        canInsert,
        canNew,
        insertLabel: cleanLabel(input.insertLabel, 'Insert Below Selected Cell'),
        newLabel: cleanLabel(input.newLabel, 'New Jupyter Notebook'),
        cancelLabel: cleanLabel(input.cancelLabel, 'Cancel')
    });
}

/** True when a returned choice is offered by the immutable review model. */
export function isAllowedNotebookAnalysisReviewChoice(
    model: Pick<NotebookAnalysisReviewModel, 'canInsert' | 'canNew'>,
    choice: unknown
): choice is NotebookAnalysisReviewChoice {
    return choice === 'cancel' || (choice === 'insert' && model.canInsert) || (choice === 'new' && model.canNew);
}

/**
 * Resolve a review at most once. Only choices offered by the model are
 * accepted; anything else is treated as a quiet cancel.
 */
export class NotebookAnalysisReviewSettlement {
    protected settled = false;
    protected outcome: NotebookAnalysisReviewChoice | undefined;

    constructor(readonly model: NotebookAnalysisReviewModel) {}

    get isSettled(): boolean {
        return this.settled;
    }

    choose(requested: unknown): NotebookAnalysisReviewChoice | undefined {
        if (this.settled) {
            return undefined;
        }
        this.settled = true;
        this.outcome = isAllowedNotebookAnalysisReviewChoice(this.model, requested) ? requested : 'cancel';
        return this.outcome;
    }

    cancel(): NotebookAnalysisReviewChoice | undefined {
        return this.choose('cancel');
    }

    dispose(): NotebookAnalysisReviewChoice | undefined {
        return this.choose('cancel');
    }
}

export interface NotebookAnalysisReviewDialogOptions {
    /** Initiating control captured before pickers/dialogs moved focus. */
    readonly returnFocus?: HTMLElement;
}

/** Disposable review adapter; resolves exactly once with an allowed choice or cancel. */
export interface NotebookAnalysisReviewDialog {
    showReview(model: NotebookAnalysisReviewModel, options?: NotebookAnalysisReviewDialogOptions): Promise<NotebookAnalysisReviewChoice>;
    cancelActive(): void;
    dispose(): void;
}

export const NotebookAnalysisReviewDialog = Symbol('NotebookAnalysisReviewDialog');
