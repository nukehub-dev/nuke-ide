// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice
//    in the documentation and/or other materials provided with the distribution.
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
 * Capture the notebook interface mode chosen when each editor was created.
 *
 * Commands resolve the mode from the actual editor widget instead of the
 * current preference, so two open tabs created before and after a settings
 * change keep routing commands through their own interface.
 *
 * @module nuke-notebook/browser
 */

import type { NotebookInterfaceMode } from '../notebook-workbench-preferences';

const editorModes = new WeakMap<object, NotebookInterfaceMode>();

export function recordNotebookInterfaceMode(editor: object, mode: NotebookInterfaceMode): void {
    if (editor && typeof editor === 'object') {
        editorModes.set(editor, mode);
    }
}

export function readNotebookInterfaceMode(editor: unknown): NotebookInterfaceMode | undefined {
    if (!editor || typeof editor !== 'object') {
        return undefined;
    }
    return editorModes.get(editor);
}
