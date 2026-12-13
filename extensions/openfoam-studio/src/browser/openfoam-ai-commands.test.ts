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
import type { Command, CommandRegistry } from '@theia/core/lib/common/command';
import type { MessageService } from '@theia/core/lib/common/message-service';
import type { OpenFOAMCommandsHandler } from './commands/openfoam-commands';
import type { OpenFOAMAiAskService } from './capabilities/openfoam-ask-ai-service';
import {
    OPENFOAM_CREATE_PROJECT_PROMPT_ACTION,
    OPENFOAM_DIAGNOSE_RUN_PROMPT_ACTION,
    OPENFOAM_EXPLAIN_RUN_PROMPT_ACTION,
    OPENFOAM_VALIDATE_CASE_PROMPT_ACTION
} from './capabilities/openfoam-prompt-actions';
import { OpenFOAMAiCommands, OpenFOAMAiCommandsHandler } from './openfoam-ai-commands';

vi.mock('./commands/openfoam-commands', () => ({ OpenFOAMCommandsHandler: class OpenFOAMCommandsHandler {} }));

interface RegisteredHandler {
    execute?: (...args: unknown[]) => unknown;
    isVisible?: () => boolean;
}

function harness(options?: { openFails?: boolean; askResult?: { ok: boolean; message?: string }; canAsk?: boolean }): {
    registered: Map<string, RegisteredHandler>;
    openDashboard: ReturnType<typeof vi.fn>;
    executeAskAiAction: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
    order: string[];
} {
    const order: string[] = [];
    const openDashboard = vi.fn(async () => {
        order.push('open');
        if (options?.openFails === true) {
            throw new Error('shell unavailable');
        }
        return {};
    });
    const executeAskAiAction = vi.fn(async (actionId: string) => {
        order.push(`ask:${actionId}`);
        return options?.askResult ?? { ok: true };
    });
    const warn = vi.fn();
    const handler = new OpenFOAMAiCommandsHandler(
        { openDashboard } as unknown as OpenFOAMCommandsHandler,
        { canAskNukeAi: () => options?.canAsk ?? true, executeAskAiAction } as unknown as OpenFOAMAiAskService,
        { warn } as unknown as MessageService
    );
    const registered = new Map<string, RegisteredHandler>();
    handler.registerCommands({
        registerCommand: (command: Command, registeredHandler: RegisteredHandler) => registered.set(command.id, registeredHandler)
    } as unknown as CommandRegistry);
    return { registered, openDashboard, executeAskAiAction, warn, order };
}

describe('OpenFOAMAiCommandsHandler', () => {
    it('registers the four OpenFOAM NukeAI commands', () => {
        const { registered } = harness();
        expect([...registered.keys()]).toEqual([
            OpenFOAMAiCommands.VALIDATE_CASE.id,
            OpenFOAMAiCommands.EXPLAIN_RUN.id,
            OpenFOAMAiCommands.DIAGNOSE_RUN.id,
            OpenFOAMAiCommands.CREATE_PROJECT.id
        ]);
    });

    it('opens the dashboard before resolving each prompt action', async () => {
        const { registered, order } = harness();
        const cases: readonly [string, string][] = [
            [OpenFOAMAiCommands.VALIDATE_CASE.id, OPENFOAM_VALIDATE_CASE_PROMPT_ACTION],
            [OpenFOAMAiCommands.EXPLAIN_RUN.id, OPENFOAM_EXPLAIN_RUN_PROMPT_ACTION],
            [OpenFOAMAiCommands.DIAGNOSE_RUN.id, OPENFOAM_DIAGNOSE_RUN_PROMPT_ACTION],
            [OpenFOAMAiCommands.CREATE_PROJECT.id, OPENFOAM_CREATE_PROJECT_PROMPT_ACTION]
        ];
        for (const [commandId] of cases) {
            await registered.get(commandId)?.execute?.();
        }
        expect(order).toEqual([
            'open',
            `ask:${OPENFOAM_VALIDATE_CASE_PROMPT_ACTION}`,
            'open',
            `ask:${OPENFOAM_EXPLAIN_RUN_PROMPT_ACTION}`,
            'open',
            `ask:${OPENFOAM_DIAGNOSE_RUN_PROMPT_ACTION}`,
            'open',
            `ask:${OPENFOAM_CREATE_PROJECT_PROMPT_ACTION}`
        ]);
    });

    it('hides the commands when NukeAI is absent', () => {
        const { registered } = harness({ canAsk: false });
        for (const handler of registered.values()) {
            expect(handler.isVisible?.()).toBe(false);
        }
    });

    it('warns without asking when the dashboard cannot open', async () => {
        const { registered, warn, executeAskAiAction } = harness({ openFails: true });
        await registered.get(OpenFOAMAiCommands.VALIDATE_CASE.id)?.execute?.();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not open the dashboard'));
        expect(executeAskAiAction).not.toHaveBeenCalled();
    });

    it('warns when the resolved action cannot run', async () => {
        const { registered, warn } = harness({ askResult: { ok: false, message: 'NukeAI is not installed or enabled.' } });
        await registered.get(OpenFOAMAiCommands.DIAGNOSE_RUN.id)?.execute?.();
        expect(warn).toHaveBeenCalledWith('NukeAI is not installed or enabled.');
    });
});
