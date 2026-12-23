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
 * Cross-command lookup from a live notebook model to its embedded Workbench
 * layout. Commands resolve the active notebook first and then route to the
 * matching editor-local controller; nothing here is a global selection state.
 *
 * @module nuke-notebook/browser/workbench
 */

import { injectable } from '@theia/core/shared/inversify';
import type { WorkbenchLayoutController } from './layout/notebook-workbench-layout-controller';

export interface WorkbenchLayoutHandle {
    readonly controller: WorkbenchLayoutController;
}

@injectable()
export class NotebookWorkbenchRegistry {
    private readonly handles = new WeakMap<object, WorkbenchLayoutHandle>();

    register(model: object, handle: WorkbenchLayoutHandle): () => void {
        if (!model || typeof model !== 'object') {
            return () => undefined;
        }
        this.handles.set(model, handle);
        return () => {
            if (this.handles.get(model) === handle) {
                this.handles.delete(model);
            }
        };
    }

    get(model: unknown): WorkbenchLayoutHandle | undefined {
        if (!model || typeof model !== 'object') {
            return undefined;
        }
        return this.handles.get(model);
    }

    toggleOutline(model: unknown): boolean {
        const handle = this.get(model);
        if (!handle) {
            return false;
        }
        handle.controller.togglePane('outline');
        return true;
    }

    openInspectorTab(model: unknown, tab: 'session' | 'pins'): boolean {
        const handle = this.get(model);
        if (!handle) {
            return false;
        }
        handle.controller.openInspectorTab(tab);
        return true;
    }

    isPaneVisible(model: unknown, pane: 'outline' | 'inspector'): boolean {
        const handle = this.get(model);
        if (!handle) {
            return false;
        }
        const layout = handle.controller.getLayout();
        return pane === 'outline' ? layout.outlineVisible : layout.inspectorVisible;
    }
}
