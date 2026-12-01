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
 * FESTIM run-plan command.
 *
 * `nuke.festim.runPlan` is a UI affordance: it opens or activates the
 * dashboard on Results and seeds the execution controls and sweep sheet from
 * an optional plan. It never starts the solver; applying a plan is the
 * confirmation-gated `nuke.festim.applyRunPlan` capability.
 *
 * @module festim-studio/browser/commands
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { MessageService } from '@theia/core/lib/common/message-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { FESTIM_DASHBOARD_WIDGET_ID } from '../widgets/festim-dashboard/dashboard-widget-id';
import { FestimStateManager } from '../festim-state-manager';
import { FESTIM_RUN_PLAN_COMMAND, parseFestimRunPlanCommandArgs, type FestimRunPlanDisplay } from '../capabilities/festim-run-plan';

/** Dashboard surface used by the command (no solver access). */
interface FestimRunPlanCommandHost {
    showTab?(tabId: string): void;
    showRunPlan(plan: FestimRunPlanDisplay): void | Promise<void>;
}

function isRunPlanCommandHost(value: unknown): value is FestimRunPlanCommandHost {
    return value !== null && typeof value === 'object' && typeof (value as { showRunPlan?: unknown }).showRunPlan === 'function';
}

export namespace FestimRunPlanCommands {
    /** Command category for run-plan controls. */
    export const CATEGORY = 'FESTIM/Run';

    /** Open Results with an optional run or sweep plan; never starts it. */
    export const RUN_PLAN: Command = {
        id: FESTIM_RUN_PLAN_COMMAND,
        category: CATEGORY,
        label: 'Open FESTIM Run Plan',
        iconClass: 'codicon codicon-play-circle'
    };
}

/**
 * Open the dashboard on Results and show a plan. The command intentionally has
 * no apply path: a confirmed capability starts the plan and keeps the job in
 * the Results monitor, log, queue, and history.
 */
@injectable()
export class FestimRunPlanCommandsHandler implements CommandContribution {
    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(FestimStateManager)
    protected readonly stateManager: FestimStateManager;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(FestimRunPlanCommands.RUN_PLAN, {
            isEnabled: () => this.hasWorkspace() && this.stateManager.hasProject,
            isVisible: () => this.hasWorkspace(),
            execute: (args?: unknown) => this.openRunPlan(args)
        });
    }

    private hasWorkspace(): boolean {
        try {
            return this.workspaceService.tryGetRoots().length > 0;
        } catch {
            return false;
        }
    }

    private async openRunPlan(input: unknown): Promise<void> {
        const parsed = parseFestimRunPlanCommandArgs(input);
        if (!parsed.ok) {
            await this.messageService.warn(parsed.message, { timeout: 5000 });
            return;
        }
        let widget;
        try {
            widget = await this.widgetManager.getOrCreateWidget(FESTIM_DASHBOARD_WIDGET_ID);
            await this.shell.addWidget(widget, { area: 'main' });
            await this.shell.activateWidget(widget.id);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Could not open the FESTIM dashboard: ${message}`);
            return;
        }
        if (!isRunPlanCommandHost(widget)) {
            await this.messageService.error('The FESTIM dashboard cannot show a run plan in this build.');
            return;
        }
        if (widget.showTab !== undefined) {
            widget.showTab('results');
        }
        if (parsed.plan !== undefined) {
            await widget.showRunPlan(parsed.plan);
        }
    }
}
