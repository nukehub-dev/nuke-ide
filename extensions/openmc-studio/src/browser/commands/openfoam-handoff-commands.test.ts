// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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

import { describe, expect, it } from 'vitest';
import type { Command, CommandHandler, CommandRegistry } from '@theia/core/lib/common/command';
import type { MessageService } from '@theia/core/lib/common/message-service';
import { OPENFOAM_HANDOFF_COMMAND_ID, OPENMC_SEND_TO_OPENFOAM_COMMAND_ID } from '../contributions/openfoam-handoff';
import { OpenFoamHandoffCommands } from './openfoam-handoff-commands';

interface ExecutedCommand {
    id: string;
    args: unknown[];
}

interface LoggedMessage {
    level: 'warn' | 'error';
    message: string;
}

class FakeCommandRegistry {
    readonly handlers = new Map<string, CommandHandler>();
    readonly executed: ExecutedCommand[] = [];

    registerCommand(command: Command, handler?: CommandHandler): { dispose: () => void } {
        this.handlers.set(command.id, handler ?? { execute: () => undefined });
        return { dispose: () => this.handlers.delete(command.id) };
    }

    getCommand(commandId: string): Command | undefined {
        return this.handlers.has(commandId) ? ({ id: commandId } as Command) : undefined;
    }

    async executeCommand(commandId: string, ...args: unknown[]): Promise<unknown> {
        this.executed.push({ id: commandId, args });
        return undefined;
    }

    asRegistry(): CommandRegistry {
        return this as unknown as CommandRegistry;
    }
}

function createHandler(registry: FakeCommandRegistry, messages: LoggedMessage[]): OpenFoamHandoffCommands {
    const handler = new OpenFoamHandoffCommands();
    const messageService = {
        warn: async (message: string) => {
            messages.push({ level: 'warn', message });
        },
        error: async (message: string) => {
            messages.push({ level: 'error', message });
        }
    } as unknown as MessageService;
    (handler as unknown as { commands: CommandRegistry }).commands = registry.asRegistry();
    (handler as unknown as { messageService: MessageService }).messageService = messageService;
    handler.registerCommands(registry.asRegistry());
    return handler;
}

describe('OpenMC Studio Send to OpenFOAM command', () => {
    it('registers the sender command with the stable id', () => {
        const registry = new FakeCommandRegistry();
        createHandler(registry, []);
        expect(registry.getCommand(OPENMC_SEND_TO_OPENFOAM_COMMAND_ID)).toBeDefined();
    });

    it('is hidden and forwards nothing when the OpenFOAM command is absent', async () => {
        const registry = new FakeCommandRegistry();
        const messages: LoggedMessage[] = [];
        createHandler(registry, messages);
        const handler = registry.handlers.get(OPENMC_SEND_TO_OPENFOAM_COMMAND_ID);

        expect(handler?.isVisible?.()).toBe(false);
        await handler?.execute({ statepointPath: '/run/statepoint.10.h5' });
        expect(registry.executed).toEqual([]);
    });

    it('forwards the payload to the registered OpenFOAM command', async () => {
        const registry = new FakeCommandRegistry();
        registry.registerCommand({ id: OPENFOAM_HANDOFF_COMMAND_ID } as Command);
        createHandler(registry, []);
        const handler = registry.handlers.get(OPENMC_SEND_TO_OPENFOAM_COMMAND_ID);

        expect(handler?.isVisible?.()).toBe(true);
        await handler?.execute({
            statepointPath: '/run/statepoint.10.h5',
            modelDirectory: '/run',
            projectPath: '/workspace/pincell.nuke-openmc'
        });
        expect(registry.executed).toEqual([
            {
                id: OPENFOAM_HANDOFF_COMMAND_ID,
                args: [
                    {
                        statepointPath: '/run/statepoint.10.h5',
                        modelDirectory: '/run',
                        projectPath: '/workspace/pincell.nuke-openmc'
                    }
                ]
            }
        ]);
    });

    it('warns instead of forwarding when the payload has no statepoint', async () => {
        const registry = new FakeCommandRegistry();
        registry.registerCommand({ id: OPENFOAM_HANDOFF_COMMAND_ID } as Command);
        const messages: LoggedMessage[] = [];
        createHandler(registry, messages);
        const handler = registry.handlers.get(OPENMC_SEND_TO_OPENFOAM_COMMAND_ID);

        await handler?.execute({});
        expect(registry.executed).toEqual([]);
        expect(messages).toEqual([
            {
                level: 'warn',
                message: 'Select a completed OpenMC run with a statepoint before sending to OpenFOAM Studio.'
            }
        ]);
    });
});
