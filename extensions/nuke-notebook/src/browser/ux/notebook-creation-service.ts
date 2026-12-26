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
 * Untitled notebook creation through Theia's built-in notebook provider.
 *
 * Creation never writes a workspace file: it resolves an untitled resource
 * through `NotebookModelResolverService`, seeds it with a standard nbformat
 * 4.5 document converted by the registered `.ipynb` serializer, and opens the
 * stock notebook editor. Saving therefore always goes through the explicit
 * Save As flow, so an existing workspace file can never be replaced merely by
 * accepting a default creation name.
 *
 * @module nuke-notebook/browser/ux
 */

import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { ResourceProvider } from '@theia/core/lib/common/resource';
import { URI } from '@theia/core/lib/common/uri';
import { inject, injectable } from '@theia/core/shared/inversify';
import { NotebookOpenHandler } from '@theia/notebook/lib/browser/notebook-open-handler';
import { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import type { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { NOTEBOOK_VIEW_TYPE } from '../../common/nuke-notebook-protocol';
import { createBlankNotebookJson } from './notebook-new-notebook';

export interface CreateUntitledNotebookOptions {
    /** Include one empty code cell by default; analysis creation inserts its own cells. */
    readonly includeInitialCell?: boolean;
    /** Prepare the model before the editor opens (for example insert analysis cells). */
    readonly prepare?: (model: NotebookModel) => void | Promise<void>;
}

export interface CreatedUntitledNotebook {
    readonly model: NotebookModel;
    readonly widget: NotebookEditorWidget;
}

@injectable()
export class NotebookCreationService {
    @inject(NotebookService)
    protected readonly notebookService: NotebookService;

    @inject(ResourceProvider)
    protected readonly resourceProvider: ResourceProvider;

    @inject(NotebookOpenHandler)
    protected readonly openHandler: NotebookOpenHandler;

    async createUntitledNotebook(options?: CreateUntitledNotebookOptions): Promise<CreatedUntitledNotebook> {
        await this.notebookService.willOpenNotebook(NOTEBOOK_VIEW_TYPE);
        const provider = await this.notebookService.getNotebookDataProvider(NOTEBOOK_VIEW_TYPE);
        const serialized = createBlankNotebookJson({
            includeInitialCell: options?.includeInitialCell !== false
        });
        const data = await provider.serializer.toNotebook(BinaryBuffer.fromString(serialized));

        // Create the untitled model with its final data directly rather than
        // resolving an empty model and mutating it afterwards. The plugin-host
        // notebook mirror therefore sees the final metadata/cells in the add
        // document delta, including nbformat 4.5 metadata needed for cell ids.
        const uri = this.nextUntitledUri();
        const resource = await this.resourceProvider(uri);
        const model = await this.notebookService.createNotebookModel(data, NOTEBOOK_VIEW_TYPE, resource);
        try {
            if (options?.prepare) {
                await options.prepare(model);
            }
            // Keep an untitled notebook dirty so closing it always prompts before
            // discarding content, even when the blank cell was not edited yet.
            model.dirty = true;
            const widget = await this.openHandler.open(model.uri, {
                notebookType: NOTEBOOK_VIEW_TYPE,
                mode: 'activate'
            });
            return { model, widget };
        } catch (error) {
            model.dispose();
            throw error;
        }
    }

    protected nextUntitledUri(): URI {
        for (let counter = 1; ; counter++) {
            const candidate = new URI().withScheme('untitled').withPath(`Untitled-notebook-${counter}.ipynb`).withQuery(NOTEBOOK_VIEW_TYPE);
            if (!this.notebookService.getNotebookEditorModel(candidate)) {
                return candidate;
            }
        }
    }
}
