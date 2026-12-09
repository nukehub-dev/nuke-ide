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
 * NukeAI commands for the OpenFOAM Studio dashboard.
 *
 * Each command reveals the dashboard, then resolves the matching declarative
 * prompt action against the bounded context. The command layer never invokes a
 * capability or a solver directly: it only forwards the domain-authored prompt
 * through the neutral nuke-ai command. Commands hide when NukeAI is absent.
 *
 * @module openfoam-studio/browser
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { MessageService } from '@theia/core/lib/common/message-service';
import { OpenFOAMCommandsHandler } from './commands/openfoam-commands';
import { OpenFOAMAiAskService } from './capabilities/openfoam-ask-ai-service';
import {
    OPENFOAM_CREATE_PROJECT_PROMPT_ACTION,
    OPENFOAM_DIAGNOSE_RUN_PROMPT_ACTION,
    OPENFOAM_EXPLAIN_RUN_PROMPT_ACTION,
    OPENFOAM_VALIDATE_CASE_PROMPT_ACTION
} from './capabilities/openfoam-prompt-actions';

export namespace OpenFOAMAiCommands {
    /** Command category for the OpenFOAM NukeAI actions. */
    export const CATEGORY = 'OpenFOAM/NukeAI';

    /** Validate the active case with NukeAI. */
    export const VALIDATE_CASE: Command = {
        id: 'nuke.openfoam.aiValidateCase',
        category: CATEGORY,
        label: 'NukeAI: Validate OpenFOAM Case'
    };

    /** Explain the current or latest run with NukeAI. */
    export const EXPLAIN_RUN: Command = {
        id: 'nuke.openfoam.aiExplainRun',
        category: CATEGORY,
        label: 'NukeAI: Explain OpenFOAM Run'
    };

    /** Diagnose the current or latest run with NukeAI. */
    export const DIAGNOSE_RUN: Command = {
        id: 'nuke.openfoam.aiDiagnoseRun',
        category: CATEGORY,
        label: 'NukeAI: Diagnose OpenFOAM Run'
    };

    /** Create an unsaved project through the confirmed NukeAI capability. */
    export const CREATE_PROJECT: Command = {
        id: 'nuke.openfoam.aiCreateProject',
        category: CATEGORY,
        label: 'NukeAI: Create OpenFOAM Project'
    };
}

/** Registers the OpenFOAM NukeAI commands. */
@injectable()
export class OpenFOAMAiCommandsHandler implements CommandContribution {
    constructor(
        @inject(OpenFOAMCommandsHandler) protected readonly dashboard: OpenFOAMCommandsHandler,
        @inject(OpenFOAMAiAskService) protected readonly askService: OpenFOAMAiAskService,
        @inject(MessageService) protected readonly messages: MessageService
    ) {}

    registerCommands(registry: CommandRegistry): void {
        this.registerAskCommand(registry, OpenFOAMAiCommands.VALIDATE_CASE, OPENFOAM_VALIDATE_CASE_PROMPT_ACTION);
        this.registerAskCommand(registry, OpenFOAMAiCommands.EXPLAIN_RUN, OPENFOAM_EXPLAIN_RUN_PROMPT_ACTION);
        this.registerAskCommand(registry, OpenFOAMAiCommands.DIAGNOSE_RUN, OPENFOAM_DIAGNOSE_RUN_PROMPT_ACTION);
        this.registerAskCommand(registry, OpenFOAMAiCommands.CREATE_PROJECT, OPENFOAM_CREATE_PROJECT_PROMPT_ACTION);
    }

    /** Reveal the dashboard, then execute the resolved declarative action. */
    protected registerAskCommand(registry: CommandRegistry, command: Command, actionId: string): void {
        registry.registerCommand(command, {
            isVisible: () => this.askService.canAskNukeAi(),
            execute: async () => {
                try {
                    await this.dashboard.openDashboard();
                } catch (error) {
                    this.messages.warn(`OpenFOAM Studio could not open the dashboard: ${this.errorMessage(error)}`);
                    return;
                }
                const result = await this.askService.executeAskAiAction(actionId);
                if (!result.ok) {
                    this.messages.warn(result.message ?? 'NukeAI could not open the OpenFOAM action.');
                }
            }
        });
    }

    protected errorMessage(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }
}
