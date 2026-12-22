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

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@theia/output/lib/browser/output-channel', () => ({ OutputChannelManager: class OutputChannelManager {} }));

import { formatExitSummary, NUKE_PYTHON_OUTPUT_CHANNEL, NukePythonOutputController } from './nuke-python-output-controller';

interface FakeChannel {
    name: string;
    content: string;
    append: (text: string) => void;
    clear: () => void;
    show: () => void;
    onDisposed: (listener: () => void) => { dispose(): void };
    disposeListeners: (() => void)[];
    disposed: boolean;
    throwOnAppend?: boolean;
}

function createFakeChannel(name: string): FakeChannel {
    const channel: FakeChannel = {
        name,
        content: '',
        disposeListeners: [],
        disposed: false,
        append: (text: string) => {
            if (channel.throwOnAppend) {
                channel.throwOnAppend = false;
                throw new Error('disposed');
            }
            channel.content += text;
        },
        clear: () => {
            channel.content = '';
        },
        show: vi.fn(),
        onDisposed: (listener: () => void) => {
            channel.disposeListeners.push(listener);
            return { dispose: () => undefined };
        }
    };
    return channel;
}

describe('NukePythonOutputController', () => {
    let channels: FakeChannel[];
    let manager: { getChannel: ReturnType<typeof vi.fn> };
    let controller: NukePythonOutputController;

    beforeEach(() => {
        channels = [];
        manager = {
            getChannel: vi.fn((name: string) => {
                let channel = channels.find((entry) => entry.name === name && !entry.disposed);
                if (!channel) {
                    channel = createFakeChannel(name);
                    channels.push(channel);
                }
                return channel;
            })
        };
        controller = new NukePythonOutputController();
        (controller as unknown as { outputChannelManager: typeof manager }).outputChannelManager = manager;
    });

    it('appends output and exit summaries to the Nuke Python channel', () => {
        controller.handleOutput({
            schema: 1,
            id: 'run-1',
            kind: 'file',
            stream: 'stdout',
            text: 'hello'
        });
        controller.handleOutput({
            schema: 1,
            id: 'run-1',
            kind: 'file',
            stream: 'stdout',
            text: '\n'
        });
        controller.handleExit({ schema: 1, id: 'run-1', kind: 'file', exitCode: 0 });
        expect(manager.getChannel).toHaveBeenCalledWith(NUKE_PYTHON_OUTPUT_CHANNEL);
        const channel = channels[0];
        expect(channel.content).toContain('hello\n');
        expect(channel.content).toContain('[nuke-python file run-1]');
        expect(channel.content).toContain('exited with code 0');
        expect(channel.content.endsWith('\n')).toBe(true);
    });

    it('formats exit code, signal, OOM hint, and error messages', () => {
        expect(formatExitSummary({ schema: 1, id: 'a', kind: 'file', exitCode: 3 })).toContain('exited with code 3');
        const signal = formatExitSummary({ schema: 1, id: 'b', kind: 'file', signal: 'SIGKILL' });
        expect(signal).toContain('SIGKILL');
        expect(signal).toContain('out-of-memory');
        const withError = formatExitSummary({
            schema: 1,
            id: 'c',
            kind: 'repl',
            exitCode: 1,
            error: { code: 'failed', message: 'Something broke' }
        });
        expect(withError).toContain('exited with code 1');
        expect(withError).toContain('Something broke');
        expect(formatExitSummary({ schema: 1, id: 'd', kind: 'pytest' })).toContain('exited');
    });

    it('recovers and reacquires when a channel is disposed or throws', () => {
        controller.handleOutput({ schema: 1, id: 'r', kind: 'file', stream: 'stdout', text: 'first' });
        const first = channels[0];
        first.disposed = true;
        first.disposeListeners.forEach((listener) => listener());
        controller.handleOutput({ schema: 1, id: 'r', kind: 'file', stream: 'stdout', text: 'second' });
        expect(manager.getChannel).toHaveBeenCalledTimes(2);
        expect(channels).toHaveLength(2);
        expect(channels[1].content).toBe('second');

        channels[1].throwOnAppend = true;
        controller.handleOutput({ schema: 1, id: 'r', kind: 'file', stream: 'stdout', text: 'third' });
        expect(channels[1].content).toContain('third');
    });

    it('supports reveal, clear, system lines, and tolerates a missing manager', () => {
        controller.appendSystemLine('header');
        controller.appendSystemLine('second');
        const channel = channels[0];
        expect(channel.content).toBe('header\nsecond\n');
        controller.reveal();
        expect(channel.show).toHaveBeenCalled();
        controller.clear();
        expect(channel.content).toBe('');
        const broken = new NukePythonOutputController();
        expect(() => broken.handleOutput({ schema: 1, id: 'x', kind: 'file', stream: 'stdout', text: 'drop' })).not.toThrow();
        expect(() => broken.reveal()).not.toThrow();
    });
});
