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
 * Bounded user-facing display text and retry/terminal policy for the shared
 * notebook error vocabulary.
 *
 * Notifications must never carry raw child command lines, environment dumps
 * or connection material. Callers may pass a bounded detail string that has
 * already been sanitized by the backend.
 */

import type { NotebookError, NotebookErrorCode } from './nuke-notebook-protocol';

interface ErrorPolicy {
    retryable: boolean;
    terminal: boolean;
    display: string;
}

const POLICIES: Record<NotebookErrorCode, ErrorPolicy> = {
    unavailableTarget: {
        retryable: false,
        terminal: true,
        display: 'The selected Python environment is unavailable. Choose another environment.'
    },
    staleTarget: {
        retryable: true,
        terminal: false,
        display: 'The Python environment changed since it was selected. Recheck and try again.'
    },
    setupRequired: {
        retryable: false,
        terminal: true,
        display: 'Notebook support is missing in this environment. Install notebook support and recheck.'
    },
    denied: {
        retryable: false,
        terminal: true,
        display: 'Execution is not allowed in this workspace or for this document.'
    },
    busy: {
        retryable: true,
        terminal: false,
        display: 'The notebook session is busy. Close an idle session or wait for the current cell.'
    },
    timeout: {
        retryable: true,
        terminal: false,
        display: 'The notebook operation timed out. Retry when the environment is ready.'
    },
    interrupted: {
        retryable: true,
        terminal: false,
        display: 'Execution was interrupted.'
    },
    kernelExited: {
        retryable: true,
        terminal: true,
        display: 'The Python kernel exited. Restart the session to run code again.'
    },
    unsupported: {
        retryable: false,
        terminal: true,
        display: 'This notebook feature is not supported by the selected kernel.'
    },
    transportLost: {
        retryable: true,
        terminal: true,
        display: 'The connection to the notebook session was lost. Restart the session.'
    },
    outputLimited: {
        retryable: true,
        terminal: false,
        display: 'Output exceeded the display limit. Earlier output was kept and further output was shortened.'
    },
    staleDocument: {
        retryable: true,
        terminal: false,
        display: 'The notebook changed after the request was created. Recheck the cell and run again.'
    }
};

export function createNotebookError(code: NotebookErrorCode, detail?: string, overrides?: Partial<NotebookError>): NotebookError {
    const policy = POLICIES[code];
    const boundedDetail = detail ? detail.replace(/\s+/g, ' ').trim().slice(0, 240) : '';
    return {
        code,
        message: boundedDetail ? `${policy.display} ${boundedDetail}` : policy.display,
        retryable: overrides?.retryable ?? policy.retryable,
        terminal: overrides?.terminal ?? policy.terminal
    };
}

export function getNotebookErrorPolicy(code: NotebookErrorCode): ErrorPolicy {
    return POLICIES[code];
}

export function isNotebookError(value: unknown): value is NotebookError {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const candidate = value as Partial<NotebookError>;
    return typeof candidate.code === 'string' && candidate.code in POLICIES && typeof candidate.message === 'string';
}
