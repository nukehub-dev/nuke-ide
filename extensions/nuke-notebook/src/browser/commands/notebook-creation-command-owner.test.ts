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
import type { Command, CommandHandler } from '@theia/core/lib/common/command';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { BUILTIN_NEW_NOTEBOOK_COMMAND, NotebookCreationCommandOwner } from './notebook-creation-command-owner';

function createRegistry() {
    const commands = new Map<string, Command>();
    const handlers = new Map<string, CommandHandler[]>();
    const changeListeners = new Set<() => void>();
    const fire = () => {
        for (const listener of changeListeners) {
            listener();
        }
    };
    const registry = {
        getCommand: vi.fn((id: string) => commands.get(id)),
        getAllHandlers: vi.fn((id: string) => (handlers.get(id) ?? []).slice()),
        registerCommand: vi.fn((command: Command, handler?: CommandHandler) => {
            commands.set(command.id, command);
            const list = handlers.get(command.id) ?? [];
            handlers.set(command.id, list);
            if (handler) {
                list.unshift(handler);
            }
            fire();
            return {
                dispose: () => {
                    commands.delete(command.id);
                    if (handler) {
                        const index = list.indexOf(handler);
                        if (index >= 0) {
                            list.splice(index, 1);
                        }
                    }
                }
            };
        }),
        registerHandler: vi.fn((id: string, handler: CommandHandler) => {
            const list = handlers.get(id) ?? [];
            list.unshift(handler);
            handlers.set(id, list);
            fire();
            return {
                dispose: () => {
                    const index = list.indexOf(handler);
                    if (index >= 0) {
                        list.splice(index, 1);
                    }
                }
            };
        }),
        unregisterCommand: vi.fn((id: string) => {
            commands.delete(id);
            handlers.delete(id);
            fire();
        }),
        executeCommand: vi.fn(async () => undefined),
        onCommandsChanged: (listener: () => void) => {
            changeListeners.add(listener);
            return {
                dispose: () => {
                    changeListeners.delete(listener);
                }
            };
        }
    };
    const addPluginCommand = (id = BUILTIN_NEW_NOTEBOOK_COMMAND) => {
        commands.set(id, { id, label: 'New Jupyter Notebook', category: 'Create' });
        const pluginHandler: CommandHandler = { execute: vi.fn(), isVisible: () => true };
        handlers.set(id, [pluginHandler]);
        fire();
        return pluginHandler;
    };
    const removePluginCommand = (id = BUILTIN_NEW_NOTEBOOK_COMMAND) => {
        commands.delete(id);
        handlers.delete(id);
        fire();
    };
    return { registry, commands, handlers, addPluginCommand, removePluginCommand };
}

function createOwner(registry: unknown): NotebookCreationCommandOwner {
    const owner = new NotebookCreationCommandOwner();
    Object.assign(owner as unknown as Record<string, unknown>, { commands: registry });
    return owner;
}

describe('NotebookCreationCommandOwner', () => {
    it('replaces the built-in creation command with a hidden executable alias to Nuke creation', async () => {
        const harness = createRegistry();
        const owner = createOwner(harness.registry);
        owner.onStart();
        expect(harness.registry.unregisterCommand).not.toHaveBeenCalled();

        harness.addPluginCommand();
        expect(harness.registry.unregisterCommand).toHaveBeenCalledWith(BUILTIN_NEW_NOTEBOOK_COMMAND);
        expect(harness.registry.registerCommand).toHaveBeenCalledTimes(1);
        const command = harness.commands.get(BUILTIN_NEW_NOTEBOOK_COMMAND);
        expect(command).toEqual({ id: BUILTIN_NEW_NOTEBOOK_COMMAND });
        expect(command?.label).toBeUndefined();
        const installed = harness.handlers.get(BUILTIN_NEW_NOTEBOOK_COMMAND)![0];
        expect(installed.isVisible?.()).toBe(false);
        expect(installed.isEnabled?.()).toBe(true);
        await installed.execute();
        expect(harness.registry.executeCommand).toHaveBeenCalledWith(NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK);

        // Unrelated change notifications do not replace the command again.
        harness.registry.registerHandler('other.command', { execute: vi.fn() });
        expect(harness.registry.registerCommand).toHaveBeenCalledTimes(1);
    });

    it('does not register an alias before the plugin command exists and cleans up when it disappears', () => {
        const harness = createRegistry();
        const owner = createOwner(harness.registry);
        owner.onStart();
        expect(harness.registry.registerCommand).not.toHaveBeenCalled();

        harness.addPluginCommand();
        expect(harness.commands.get(BUILTIN_NEW_NOTEBOOK_COMMAND)).toEqual({ id: BUILTIN_NEW_NOTEBOOK_COMMAND });

        harness.removePluginCommand();
        expect(harness.commands.get(BUILTIN_NEW_NOTEBOOK_COMMAND)).toBeUndefined();
        expect(harness.registry.executeCommand).not.toHaveBeenCalled();

        harness.addPluginCommand();
        expect(harness.commands.get(BUILTIN_NEW_NOTEBOOK_COMMAND)).toEqual({ id: BUILTIN_NEW_NOTEBOOK_COMMAND });
        expect(harness.handlers.get(BUILTIN_NEW_NOTEBOOK_COMMAND)![0].isVisible?.()).toBe(false);
    });
});
