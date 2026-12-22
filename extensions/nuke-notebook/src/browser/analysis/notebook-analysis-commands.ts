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
 * `nuke.notebook.insertAnalysis` command contribution. The command previews
 * a registered Core analysis recipe for an explicitly selected workspace
 * artifact, requires confirmation, and inserts cells as one undoable edit.
 * It never executes cells or launches simulations.
 *
 * @module nuke-notebook/browser/analysis
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { NotebookAnalysisService } from './notebook-analysis-service';
import type { AnalysisInsertOutcome } from './notebook-analysis-service';

export const INSERT_ANALYSIS_COMMAND: Command = {
    id: NOTEBOOK_COMMANDS.INSERT_ANALYSIS,
    label: 'Insert Analysis',
    category: 'Notebook'
};

@injectable()
export class NotebookAnalysisCommandContribution implements CommandContribution {
    @inject(NotebookAnalysisService)
    protected readonly analysisService: NotebookAnalysisService;

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(INSERT_ANALYSIS_COMMAND, {
            execute: (input?: unknown): Promise<AnalysisInsertOutcome> => this.analysisService.insertAnalysis(input)
        });
    }
}
