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
 * Visualizer recipe command.
 *
 * Accepts `{ recipe }` (or a bare recipe object) programmatically, or prompts
 * for recipe JSON from the Command Palette. It previews the step list first;
 * any `open`/`compare`/`capture` write step is shown in one explicit
 * confirmation dialog before the executor may run it. Read-only steps apply
 * without an extra prompt.
 *
 * @module nuke-visualizer/browser/ai
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { CommandContribution, CommandRegistry, MessageService } from '@theia/core/lib/common';
import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { QuickInputService } from '@theia/core/lib/browser';
import { NukeCapabilityContextService } from 'nuke-core/lib/common/nuke-capability-protocol';
import { ApplyVisualizerRecipeCommand } from '../commands/visualizer-commands';
import { formatVizRecipePreview, previewVizRecipe } from './visualizer-recipes';
import { VisualizerRecipeExecutor, type VizRecipeExecutionResult } from './visualizer-recipe-executor';

/** Maximum accepted JSON input before parsing. */
export const MAX_VISUALIZER_RECIPE_JSON = 64 * 1024;

/** Command arguments; a bare recipe object is also accepted. */
export interface ApplyVisualizerRecipeCommandArgs {
    readonly recipe?: unknown;
}

@injectable()
export class VisualizerRecipeCommandContribution implements CommandContribution {
    @inject(VisualizerRecipeExecutor)
    protected readonly executor: VisualizerRecipeExecutor;

    @inject(NukeCapabilityContextService)
    protected readonly contextService: NukeCapabilityContextService;

    @inject(QuickInputService)
    protected readonly quickInput: QuickInputService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(ApplyVisualizerRecipeCommand, {
            execute: (args?: unknown) => this.applyRecipe(args)
        });
    }

    /** Preview, confirm writes, then apply the recipe. */
    async applyRecipe(args?: unknown): Promise<void> {
        const input = await this.readRecipeInput(args);
        if (input === undefined) {
            return;
        }
        const context = await this.contextService.getContext();
        const preview = previewVizRecipe(input, { workspaceRoots: context.workspaceRoots });
        if (!preview.ok) {
            this.messageService.error(formatVizRecipePreview(preview));
            return;
        }
        if (preview.recipe === undefined) {
            this.messageService.error('Recipe validation did not produce an executable recipe.');
            return;
        }
        if (preview.hasWrites) {
            const confirmed = await new ConfirmDialog({
                title: 'Apply visualizer recipe?',
                msg: `${formatVizRecipePreview(preview)}\n\nWrite steps load, arrange, or capture the active view. Confirm to run this recipe.`,
                ok: 'Apply recipe'
            }).open();
            if (!confirmed) {
                return;
            }
        }
        const result = await this.executor.execute(preview.recipe, {
            context,
            confirmWrite: () => true
        });
        this.report(result);
    }

    /** Pull a recipe from command args or prompt for JSON. */
    protected async readRecipeInput(args?: unknown): Promise<unknown> {
        const argsRecord = asRecord(args);
        if (argsRecord.recipe !== undefined) {
            return argsRecord.recipe;
        }
        if (argsRecord.steps !== undefined) {
            return args;
        }
        const value = await this.quickInput.input({
            title: 'Apply Visualizer Recipe',
            placeHolder: 'Paste recipe JSON with a steps array'
        });
        if (value === undefined) {
            return undefined;
        }
        if (value.length > MAX_VISUALIZER_RECIPE_JSON) {
            this.messageService.error(`Recipe JSON must be at most ${MAX_VISUALIZER_RECIPE_JSON} characters.`);
            return undefined;
        }
        try {
            return JSON.parse(value);
        } catch (error) {
            this.messageService.error(`Recipe is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }
    }

    protected report(result: VizRecipeExecutionResult): void {
        const message = formatExecution(result);
        if (result.ok) {
            this.messageService.info(message);
        } else {
            this.messageService.warn(message);
        }
    }
}

/** Format a bounded execution report; capture previews are described, never embedded. */
export function formatExecution(result: VizRecipeExecutionResult): string {
    const lines = [result.message];
    for (const step of result.steps) {
        lines.push(`${step.index + 1}. ${step.status}: ${step.message}`);
        if (step.preview !== undefined) {
            lines.push('   An image preview was returned; no file was saved.');
        }
        for (const limitation of step.limitations ?? []) {
            lines.push(`   note: ${limitation}`);
        }
    }
    if (result.preview.warnings.length > 0) {
        for (const warning of result.preview.warnings) {
            lines.push(`warning: ${warning}`);
        }
    }
    return lines.join('\n');
}

function asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
