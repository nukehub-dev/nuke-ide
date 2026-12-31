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

import { injectable, inject } from '@theia/core/shared/inversify';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import URI from '@theia/core/lib/common/uri';
import { OutputViewerContribution } from '../output-viewer/output-viewer-registry';
import { isWoutFileName } from '../output-viewer/output-file-patterns';
import { WoutViewerWidget } from '../output-viewer/wout-viewer-widget';

/**
 * Claim score: symmetric VMEC `wout*.nc` files win over generic NetCDF or
 * visualizer fallbacks, while other `.nc` names stay unclaimed.
 */
export const WOUT_CLAIM_SCORE = 1150;

/**
 * Routes symmetric VMEC `wout*.nc` files to the native equilibrium viewer via
 * the OutputViewerRegistry. The source NetCDF URI (not the derivative VTP)
 * owns the transient per-resource widget identity, tab title and reloads; the
 * tab opens immediately in its pending state before conversion resolves.
 */
@injectable()
export class WoutViewerContribution implements OutputViewerContribution {
    readonly id = 'wout-viewer';
    readonly label = 'VMEC Equilibrium Viewer';
    readonly priority = 100;

    @inject(WidgetManager)
    protected readonly widgetManager!: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell!: ApplicationShell;

    canHandle(uri: URI): number {
        return isWoutFileName(uri.path.base) ? WOUT_CLAIM_SCORE : 0;
    }

    async open(uri: URI): Promise<void> {
        const sourcePath = uri.path.toString();
        const widget = await this.widgetManager.getOrCreateWidget<WoutViewerWidget>(WoutViewerWidget.ID, {
            id: `${WoutViewerWidget.ID}:${sourcePath}`
        });
        if (!widget.isAttached) {
            this.shell.addWidget(widget, { area: 'main' });
        }
        await this.shell.activateWidget(widget.id);
        void widget.openSource(uri);
    }
}
