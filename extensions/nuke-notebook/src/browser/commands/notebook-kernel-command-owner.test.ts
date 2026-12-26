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

vi.mock('@theia/core/lib/browser', () => ({ FrontendApplicationContribution: class FrontendApplicationContribution {} }));
vi.mock('@theia/core/lib/common/uri', () => ({ default: class URI {} }));
vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({ NotebookService: class NotebookService {} }));

import type { Command, CommandHandler } from '@theia/core/lib/common/command';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { NotebookKernelCommandOwner, STOCK_SELECT_KERNEL_COMMAND } from './notebook-kernel-command-owner';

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
    const addStockCommand = () => {
        commands.set(STOCK_SELECT_KERNEL_COMMAND, {
            id: STOCK_SELECT_KERNEL_COMMAND,
            category: 'Notebook',
            iconClass: 'codicon codicon-server-environment'
        });
        const original: CommandHandler = { execute: vi.fn(), isEnabled: () => true, isVisible: () => true };
        handlers.set(STOCK_SELECT_KERNEL_COMMAND, [original]);
        fire();
        return original;
    };
    return { registry, commands, handlers, addStockCommand };
}

function createOwner(registry: unknown): NotebookKernelCommandOwner {
    const owner = new NotebookKernelCommandOwner();
    Object.assign(owner as unknown as Record<string, unknown>, { commands: registry });
    return owner;
}

describe('NotebookKernelCommandOwner', () => {
    it('replaces the stock kernel picker with the unified environment picker and preserves the command id', async () => {
        const harness = createRegistry();
        const owner = createOwner(harness.registry);
        owner.onStart();
        expect(harness.registry.unregisterCommand).not.toHaveBeenCalled();

        harness.addStockCommand();
        expect(harness.registry.unregisterCommand).toHaveBeenCalledWith(STOCK_SELECT_KERNEL_COMMAND);
        expect(harness.commands.get(STOCK_SELECT_KERNEL_COMMAND)).toMatchObject({
            id: STOCK_SELECT_KERNEL_COMMAND,
            category: 'Notebook',
            label: 'Select Kernel'
        });
        const installed = harness.handlers.get(STOCK_SELECT_KERNEL_COMMAND)![0];
        expect(installed.isEnabled?.()).toBe(true);
        expect(installed.isVisible?.()).toBe(true);
        const readonlyModel = { uri: { toString: () => 'file:///workspace/study.ipynb' }, cells: [], readOnly: true };
        expect(installed.isEnabled?.(readonlyModel)).toBe(false);
        expect(installed.isVisible?.(readonlyModel)).toBe(false);
        await installed.execute(readonlyModel);
        expect(harness.registry.executeCommand).toHaveBeenCalledWith(NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT, readonlyModel);

        harness.registry.registerCommand({ id: 'other.command' }, { execute: vi.fn() });
        expect(harness.registry.registerCommand).toHaveBeenCalledTimes(2);
    });
});
