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
 * Resolve the active notebook model from a Theia widget without binding to
 * DOM implementation details. The pure helper is safe to test with fake
 * widget/model shapes; the command contribution resolves the current widget
 * once per command invocation so disposed models are never captured.
 *
 * @module nuke-notebook/browser/ux
 */

import type { URI } from '@theia/core/lib/common/uri';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookViewModel } from '@theia/notebook/lib/browser/view-model/notebook-view-model';

export interface NotebookEditorWidgetLike {
    readonly id?: string;
    readonly model?: NotebookModel;
    readonly ready?: Promise<NotebookModel>;
    readonly viewModel?: NotebookViewModel;
    getResourceUri?(): URI | undefined;
}

export interface NotebookModelLookup {
    getNotebookEditorModel(uri: URI): NotebookModel | undefined;
}

export interface ActiveNotebookContext {
    readonly model: NotebookModel;
    readonly uri: URI;
    readonly widget?: NotebookEditorWidgetLike;
    readonly viewModel?: NotebookViewModel;
}

function isNotebookModelLike(value: unknown): value is NotebookModel {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const candidate = value as { uri?: unknown; cells?: unknown };
    return !!candidate.uri && Array.isArray(candidate.cells);
}

/** True when a widget looks like Theia's NotebookEditorWidget. */
export function isNotebookEditorWidgetLike(widget: unknown): widget is NotebookEditorWidgetLike {
    if (!widget || typeof widget !== 'object') {
        return false;
    }
    const candidate = widget as Record<string, unknown>;
    const id = candidate.id;
    if (typeof id === 'string' && id.startsWith('notebook:')) {
        return true;
    }
    const viewModel = candidate.viewModel as { setSelectedCell?: unknown } | undefined;
    if (viewModel && typeof viewModel.setSelectedCell === 'function') {
        return true;
    }
    const model = candidate.model;
    const hasModel = isNotebookModelLike(model);
    const hasResource = typeof candidate.getResourceUri === 'function';
    const hasReady = !!candidate.ready && typeof (candidate.ready as { then?: unknown }).then === 'function';
    return hasResource && (hasModel || hasReady);
}

/**
 * Resolve `{ model, uri, viewModel }` from a widget. Handles a not-yet-ready
 * widget via `ready`, and falls back to the notebook service lookup by URI
 * when only the widget resource is available.
 */
export async function resolveNotebookContextFromWidget(
    widget: unknown,
    lookup?: NotebookModelLookup
): Promise<ActiveNotebookContext | undefined> {
    if (!isNotebookEditorWidgetLike(widget)) {
        return undefined;
    }
    let model = isNotebookModelLike(widget.model) ? widget.model : undefined;
    if (!model && widget.ready) {
        try {
            const ready = await widget.ready;
            if (isNotebookModelLike(ready)) {
                model = ready;
            }
        } catch {
            model = undefined;
        }
    }
    if (model) {
        return {
            model,
            uri: model.uri,
            widget,
            ...(widget.viewModel ? { viewModel: widget.viewModel } : {})
        };
    }
    const resource = typeof widget.getResourceUri === 'function' ? widget.getResourceUri() : undefined;
    if (resource && lookup && typeof lookup.getNotebookEditorModel === 'function') {
        try {
            const found = lookup.getNotebookEditorModel(resource);
            if (isNotebookModelLike(found)) {
                return {
                    model: found,
                    uri: found.uri ?? resource,
                    widget,
                    ...(widget.viewModel ? { viewModel: widget.viewModel } : {})
                };
            }
        } catch {
            return undefined;
        }
    }
    return undefined;
}

/** Return the selected cell handle from a context, when one is selected. */
export function getSelectedCellHandle(context: ActiveNotebookContext | undefined): number | undefined {
    const selected = context?.viewModel?.selectedCell;
    if (selected && typeof selected.handle === 'number') {
        return selected.handle;
    }
    return undefined;
}
