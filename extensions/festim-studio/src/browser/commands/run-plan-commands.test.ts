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

import { describe, expect, it, vi } from 'vitest';

vi.mock('@theia/core/lib/browser', () => ({ ApplicationShell: class {}, WidgetManager: class {} }));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class {} }));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: class {} }));
vi.mock('../festim-state-manager', () => ({ FestimStateManager: class FestimStateManager {} }));

import type { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import type { Command } from '@theia/core/lib/common';
import type { MessageService } from '@theia/core/lib/common/message-service';
import type { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import type { FestimStateManager } from '../festim-state-manager';
import { FESTIM_RUN_PLAN_COMMAND, type FestimRunPlanDisplay } from '../capabilities/festim-run-plan';
import { FestimRunPlanCommands, FestimRunPlanCommandsHandler } from './run-plan-commands';

interface RegisteredCommand {
    readonly command: Command;
    readonly isVisible?: () => boolean;
    readonly isEnabled?: () => boolean;
    readonly execute?: (args?: unknown) => unknown;
}

interface FakeHost {
    readonly showTab: ReturnType<typeof vi.fn>;
    readonly showRunPlan: ReturnType<typeof vi.fn>;
}

function setup(options: { hasWorkspace?: boolean; hasProject?: boolean; host?: FakeHost } = {}) {
    const host = options.host ?? { showTab: vi.fn(), showRunPlan: vi.fn(async () => undefined) };
    const workspaceService = {
        tryGetRoots: () => (options.hasWorkspace === false ? [] : [{ resource: {} }])
    } as unknown as WorkspaceService;
    const widgetManager = {
        getOrCreateWidget: vi.fn(async () => host)
    } as unknown as WidgetManager;
    const shell = {
        addWidget: vi.fn(async () => undefined),
        activateWidget: vi.fn(async () => undefined)
    } as unknown as ApplicationShell;
    const stateManager = {
        hasProject: options.hasProject !== false
    } as unknown as FestimStateManager;
    const messageService = {
        warn: vi.fn(async () => undefined),
        error: vi.fn(async () => undefined)
    } as unknown as MessageService;
    const handler = new FestimRunPlanCommandsHandler();
    (handler as unknown as { workspaceService: WorkspaceService }).workspaceService = workspaceService;
    (handler as unknown as { widgetManager: WidgetManager }).widgetManager = widgetManager;
    (handler as unknown as { shell: ApplicationShell }).shell = shell;
    (handler as unknown as { stateManager: FestimStateManager }).stateManager = stateManager;
    (handler as unknown as { messageService: MessageService }).messageService = messageService;

    const registered = new Map<string, RegisteredCommand>();
    handler.registerCommands({
        registerCommand: (command: Command, implementation?: Omit<RegisteredCommand, 'command'>) => {
            registered.set(command.id, { command, ...(implementation ?? {}) });
        }
    } as unknown as Parameters<FestimRunPlanCommandsHandler['registerCommands']>[0]);
    return { handler, registered, host, widgetManager, shell, messageService };
}

describe('FestimRunPlanCommands', () => {
    it('registers the stable command id with workspace visibility and project enablement', () => {
        expect(FestimRunPlanCommands.RUN_PLAN.id).toBe(FESTIM_RUN_PLAN_COMMAND);
        const visible = setup();
        const command = visible.registered.get(FESTIM_RUN_PLAN_COMMAND);
        expect(command).toBeDefined();
        expect(command?.isVisible?.()).toBe(true);
        expect(command?.isEnabled?.()).toBe(true);

        const noProject = setup({ hasProject: false });
        expect(noProject.registered.get(FESTIM_RUN_PLAN_COMMAND)?.isEnabled?.()).toBe(false);

        const noWorkspace = setup({ hasWorkspace: false });
        expect(noWorkspace.registered.get(FESTIM_RUN_PLAN_COMMAND)?.isVisible?.()).toBe(false);
    });

    it('opens Results and shows a plan without starting a solver', async () => {
        const { registered, host, widgetManager, shell } = setup();
        const plan: FestimRunPlanDisplay = {
            processes: 2,
            hosts: ['node1'],
            sweep: { path: 'finalTime', values: [60, 120], labels: ['short', 'long'], name: 'Timing' }
        };
        await registered.get(FESTIM_RUN_PLAN_COMMAND)?.execute?.(plan);

        expect(widgetManager.getOrCreateWidget).toHaveBeenCalledTimes(1);
        expect(shell.addWidget).toHaveBeenCalledTimes(1);
        expect(shell.activateWidget).toHaveBeenCalledTimes(1);
        expect(host.showTab).toHaveBeenCalledWith('results');
        expect(host.showRunPlan).toHaveBeenCalledTimes(1);
        expect(host.showRunPlan).toHaveBeenCalledWith(plan);
    });

    it('opens Results without a plan when no arguments are supplied', async () => {
        const { registered, host } = setup();
        await registered.get(FESTIM_RUN_PLAN_COMMAND)?.execute?.(undefined);

        expect(host.showTab).toHaveBeenCalledWith('results');
        expect(host.showRunPlan).not.toHaveBeenCalled();
    });

    it('warns and opens nothing when command arguments are invalid', async () => {
        const { registered, widgetManager, messageService } = setup();
        await registered.get(FESTIM_RUN_PLAN_COMMAND)?.execute?.({ processes: 0 });

        expect(messageService.warn).toHaveBeenCalledWith(expect.stringContaining('processes must be an integer'), { timeout: 5000 });
        expect(widgetManager.getOrCreateWidget).not.toHaveBeenCalled();
    });
});
