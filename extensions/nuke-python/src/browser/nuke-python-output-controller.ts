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
 * Output channel routing for structured Python run/REPL/pytest events.
 *
 * @module nuke-python/browser
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { OutputChannelManager } from '@theia/output/lib/browser/output-channel';
import type { OutputChannel } from '@theia/output/lib/browser/output-channel';
import type { PythonExitEvent, PythonOutputEvent } from '../common/nuke-python-protocol';

/** Output channel used by all Nuke Python tooling. */
export const NUKE_PYTHON_OUTPUT_CHANNEL = 'Nuke Python';

/** Format a bounded human-readable exit summary for an output channel. */
export function formatExitSummary(event: PythonExitEvent): string {
    const parts: string[] = [];
    if (event.signal) {
        const oomHint = event.signal === 'SIGKILL' ? ' (possible out-of-memory kill)' : '';
        parts.push(`terminated by signal ${event.signal}${oomHint}`);
    } else if (typeof event.exitCode === 'number') {
        parts.push(`exited with code ${event.exitCode}`);
    }
    const errorMessage = event.error?.message?.trim() ?? '';
    if (errorMessage.length > 0 && !parts.some((part) => part.includes(errorMessage))) {
        parts.push(errorMessage);
    }
    const detail = parts.length > 0 ? parts.join('; ') : 'exited';
    const summary = `[nuke-python ${event.kind} ${event.id}] ${detail}`;
    return summary.length > 1000 ? `${summary.slice(0, 997)}...` : summary;
}

@injectable()
export class NukePythonOutputController {
    @inject(OutputChannelManager)
    protected readonly outputChannelManager!: OutputChannelManager;

    protected readonly channels = new Map<string, OutputChannel>();
    protected readonly disposedChannels = new WeakSet<OutputChannel>();
    protected readonly needsNewline = new Map<string, boolean>();

    constructor(@inject(OutputChannelManager) outputChannelManager?: OutputChannelManager) {
        if (outputChannelManager) {
            this.outputChannelManager = outputChannelManager;
        }
    }

    handleOutput(event: PythonOutputEvent): void {
        if (!event || typeof event.text !== 'string' || event.text.length === 0) {
            return;
        }
        this.appendText(event.text, NUKE_PYTHON_OUTPUT_CHANNEL);
    }

    handleExit(event: PythonExitEvent): void {
        const summary = formatExitSummary(event);
        this.appendSystemLine(summary, NUKE_PYTHON_OUTPUT_CHANNEL);
    }

    /** Append a line of system text, inserting a newline if the channel is mid-line. */
    appendSystemLine(text: string, channelName = NUKE_PYTHON_OUTPUT_CHANNEL): void {
        if (!text) {
            return;
        }
        if (this.needsNewline.get(channelName)) {
            this.appendText('\n', channelName);
        }
        this.appendText(text.endsWith('\n') ? text : `${text}\n`, channelName);
    }

    /** Append arbitrary text to a channel. */
    appendText(text: string, channelName = NUKE_PYTHON_OUTPUT_CHANNEL): void {
        if (!text) {
            return;
        }
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const channel = this.getChannel(channelName);
            if (!channel) {
                return;
            }
            try {
                channel.append(text);
                this.needsNewline.set(channelName, !text.endsWith('\n'));
                return;
            } catch {
                this.markDisposed(channelName, channel);
            }
        }
    }

    /** Reveal the output channel. */
    reveal(channelName = NUKE_PYTHON_OUTPUT_CHANNEL): void {
        const channel = this.getChannel(channelName);
        if (!channel) {
            return;
        }
        try {
            channel.show();
        } catch {
            this.markDisposed(channelName, channel);
        }
    }

    /** Clear the output channel. */
    clear(channelName = NUKE_PYTHON_OUTPUT_CHANNEL): void {
        const channel = this.getChannel(channelName);
        if (!channel) {
            return;
        }
        try {
            channel.clear();
            this.needsNewline.set(channelName, false);
        } catch {
            this.markDisposed(channelName, channel);
        }
    }

    protected getChannel(name: string): OutputChannel | undefined {
        const manager = this.outputChannelManager;
        if (!manager || typeof manager.getChannel !== 'function') {
            return undefined;
        }
        let channel = this.channels.get(name);
        if (channel && this.disposedChannels.has(channel)) {
            this.channels.delete(name);
            channel = undefined;
        }
        if (!channel) {
            try {
                channel = manager.getChannel(name);
            } catch {
                return undefined;
            }
            if (!channel) {
                return undefined;
            }
            this.channels.set(name, channel);
            try {
                const listener = channel.onDisposed?.(() => {
                    this.disposedChannels.add(channel as OutputChannel);
                    if (this.channels.get(name) === channel) {
                        this.channels.delete(name);
                    }
                });
                if (listener && typeof (listener as { dispose?: () => void }).dispose === 'function') {
                    // Channel disposal listener lifetime matches the channel itself.
                    void listener;
                }
            } catch {
                // Channel implementations in tests may not expose onDisposed.
            }
        }
        return channel;
    }

    protected markDisposed(name: string, channel: OutputChannel): void {
        this.disposedChannels.add(channel);
        if (this.channels.get(name) === channel) {
            this.channels.delete(name);
        }
    }
}
