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
 * Resolve the selected standalone Python editor from the selected main-area
 * widget instead of relying on labels or a stale EditorManager fallback.
 *
 * The helpers accept structural widget/shell shapes so vitest can exercise
 * widget identity, focus changes and same-label split editors without a DOM.
 *
 * @module nuke-python/browser
 */

import type { URI } from '@theia/core/lib/common/uri';
import { isDiffUri, isNotebookCellUri, isPythonDocument } from './commands/nuke-python-command-model';

export interface PythonEditorDocumentLike {
    readonly languageId?: string;
    readonly version?: number;
}

export interface PythonTextEditorLike {
    readonly uri: URI;
    readonly document: PythonEditorDocumentLike;
}

export interface PythonEditorWidgetLike {
    readonly id?: string;
    readonly editor: PythonTextEditorLike;
    readonly isDisposed?: boolean;
}

export interface EditorManagerTargetLike {
    readonly currentEditor?: unknown;
    readonly activeEditor?: unknown;
    readonly all?: readonly unknown[];
}

export type PythonEditorFailureReason = 'no-editor' | 'notebook-cell' | 'diff-viewer' | 'not-python';

export interface PythonEditorInfo {
    readonly editorWidget: PythonEditorWidgetLike;
    readonly uri: URI;
    readonly document: PythonEditorDocumentLike;
    readonly uriString: string;
    readonly languageId?: string;
    readonly scheme: string;
    readonly isSavedFile: boolean;
}

export type DescribePythonEditorResult =
    { ok: true; info: PythonEditorInfo } | { ok: false; reason: PythonEditorFailureReason; error: string };

/** True when the widget has the EditorWidget editor/URI/document shape. */
export function asEditorWidget(widget: unknown): PythonEditorWidgetLike | undefined {
    if (!widget || typeof widget !== 'object') {
        return undefined;
    }
    const candidate = widget as { id?: unknown; isDisposed?: unknown; editor?: unknown };
    if (candidate.isDisposed === true) {
        return undefined;
    }
    const editor = candidate.editor;
    if (!editor || typeof editor !== 'object') {
        return undefined;
    }
    const uri = (editor as { uri?: unknown }).uri as { toString?: unknown } | undefined;
    if (!uri || typeof uri.toString !== 'function') {
        return undefined;
    }
    const document = (editor as { document?: unknown }).document;
    if (!document || typeof document !== 'object') {
        return undefined;
    }
    return widget as PythonEditorWidgetLike;
}

/** Return a widget's stable id when present. */
export function widgetId(widget: unknown): string | undefined {
    if (!widget || typeof widget !== 'object') {
        return undefined;
    }
    const id = (widget as { id?: unknown }).id;
    return typeof id === 'string' && id.length > 0 ? id : undefined;
}

/** Return the selected main-area widget from the application shell, if available. */
export function getSelectedMainWidget(shell: unknown): unknown | undefined {
    if (!shell || typeof shell !== 'object') {
        return undefined;
    }
    const candidate = shell as { getCurrentWidget?: unknown };
    if (typeof candidate.getCurrentWidget !== 'function') {
        return undefined;
    }
    try {
        return (candidate.getCurrentWidget as (area: string) => unknown).call(shell, 'main');
    } catch {
        return undefined;
    }
}

function hasShellSelectionLookup(shell: unknown): boolean {
    return Boolean(shell && typeof shell === 'object' && typeof (shell as { getCurrentWidget?: unknown }).getCurrentWidget === 'function');
}

function getEditorManagerWidgets(editorManager: unknown): readonly unknown[] | undefined {
    if (!editorManager || typeof editorManager !== 'object') {
        return undefined;
    }
    try {
        const all = (editorManager as EditorManagerTargetLike).all;
        return Array.isArray(all) ? all : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Resolve the EditorWidget for the selected main-area widget.
 *
 * When the shell selection API is available, a non-editor selected main widget
 * returns undefined instead of falling back to a stale `currentEditor`. The
 * EditorManager is consulted to verify/locate the managed editor identity.
 */
export function resolveSelectedMainEditor(shell: unknown, editorManager: unknown): PythonEditorWidgetLike | undefined {
    if (!hasShellSelectionLookup(shell)) {
        if (!editorManager || typeof editorManager !== 'object') {
            return undefined;
        }
        try {
            const manager = editorManager as EditorManagerTargetLike;
            return asEditorWidget(manager.currentEditor) ?? asEditorWidget(manager.activeEditor);
        } catch {
            return undefined;
        }
    }
    const main = getSelectedMainWidget(shell);
    if (!main) {
        return undefined;
    }
    const all = getEditorManagerWidgets(editorManager);
    const direct = asEditorWidget(main);
    if (direct) {
        if (!all || all.length === 0) {
            return direct;
        }
        if (all.includes(direct)) {
            return direct;
        }
        const directId = widgetId(direct);
        if (directId) {
            for (const candidate of all) {
                const editor = asEditorWidget(candidate);
                if (editor && widgetId(editor) === directId) {
                    return editor;
                }
            }
        }
        return direct;
    }
    const mainId = widgetId(main);
    if (!mainId || !all || all.length === 0) {
        return undefined;
    }
    for (const candidate of all) {
        const editor = asEditorWidget(candidate);
        if (editor && widgetId(editor) === mainId) {
            return editor;
        }
    }
    return undefined;
}

/** Describe a widget as a standalone Python editor or report why it is not one. */
export function describePythonEditor(editorWidget: unknown): DescribePythonEditorResult {
    const candidate = asEditorWidget(editorWidget);
    if (!candidate) {
        return { ok: false, reason: 'no-editor', error: 'Open a Python file first.' };
    }
    const editor = candidate.editor;
    const uri = editor.uri;
    const document = editor.document;
    let uriString: string;
    try {
        uriString = uri.toString();
    } catch {
        return { ok: false, reason: 'not-python', error: 'The active editor is not a Python document.' };
    }
    const languageId = typeof document.languageId === 'string' ? document.languageId : undefined;
    if (isNotebookCellUri(uriString)) {
        return { ok: false, reason: 'notebook-cell', error: 'Notebook cells are handled by Nuke Notebook, not Nuke Python.' };
    }
    let scheme = '';
    try {
        const rawScheme = (uri as { scheme?: unknown }).scheme;
        if (typeof rawScheme === 'string') {
            scheme = rawScheme.toLowerCase();
        } else {
            const separator = uriString.indexOf(':');
            scheme = separator >= 0 ? uriString.slice(0, separator).toLowerCase() : '';
        }
    } catch {
        scheme = '';
    }
    if (scheme === 'diff' || isDiffUri(uriString)) {
        return { ok: false, reason: 'diff-viewer', error: 'The active editor is not a Python document.' };
    }
    if (!isPythonDocument(uriString, languageId)) {
        return { ok: false, reason: 'not-python', error: 'The active editor is not a Python document.' };
    }
    return {
        ok: true,
        info: {
            editorWidget: candidate,
            uri,
            document,
            uriString,
            ...(languageId !== undefined ? { languageId } : {}),
            scheme,
            isSavedFile: scheme === 'file'
        }
    };
}
