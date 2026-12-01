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
import { MessageService } from '@theia/core/lib/common';
import { CommandRegistry } from '@theia/core/lib/common/command';
import URI from '@theia/core/lib/common/uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { OutputViewerContribution } from '../output-viewer/output-viewer-registry';
import { isVtkhdfFileName, isVtxFileName, isXdmfFileName } from '../output-viewer/output-file-patterns';
import { VisualizerBackendService } from '../../common/base-visualizer-protocol';
import { XdmfViewerWidget } from '../output-viewer/xdmf-viewer-widget';
import { parseLegacyVtkAscii, readVtkText } from '../plugins/openmc/widgets/native-vtk/native-vtk-data';
import { ViewerSettingsWidget } from '../viewer-settings/viewer-settings-widget';
import { OpenViewerSettingsCommand } from '../viewer-settings/viewer-settings-contribution';

/**
 * Claim scores: XDMF/VTKHDF beat the generic visualizer opener, so field
 * exports land in the native viewer after conversion; VTX (`.bp`) scores
 * lower because the suffix is shared with checkpoint directories.
 */
export const XDMF_CLAIM_SCORE = 1100;
export const VTKHDF_CLAIM_SCORE = 1100;
export const VTX_CLAIM_SCORE = 600;

/**
 * Routes XDMF/VTKHDF/VTX field exports to the native VTK viewer via the
 * OutputViewerRegistry: the viewer tab opens immediately with a loading
 * overlay (`beginPendingLoad`), the backend converts with `base.convert-xdmf`
 * (cached, latest step for temporal files), and the converted legacy ASCII
 * VTK loads through `setVtkText` — no server. Species scalars keep their
 * field names, so `PointData[species]` maps to colour-by directly. VTKHDF
 * subdomains merge into one grid (block names ride in the conversion JSON);
 * conversion failure lands in the tab's error panel (`failPendingLoad`).
 *
 * After the native dataset lands, {@link XdmfViewerWidget} probes the shared
 * series extractor; multi-step files gain a **Playback** header action that
 * opens the time-series widget without replacing the full-resolution view.
 *
 * The registry claim wins over the generic `VisualizerOpenHandler` fallback,
 * which stays untouched for every other file kind.
 */
@injectable()
export class XdmfViewerContribution implements OutputViewerContribution {
    readonly id = 'xdmf-viewer';
    readonly label = 'XDMF Viewer';
    readonly priority = 100;

    @inject(WidgetManager)
    protected readonly widgetManager!: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell!: ApplicationShell;

    @inject(MessageService)
    protected readonly messageService!: MessageService;

    @inject(CommandRegistry)
    protected readonly commands!: CommandRegistry;

    @inject(FileService)
    protected readonly fileService!: FileService;

    @inject(VisualizerBackendService)
    protected readonly visualizerBackend!: VisualizerBackendService;

    canHandle(uri: URI): number {
        const baseName = uri.path.base;
        if (isXdmfFileName(baseName)) {
            return XDMF_CLAIM_SCORE;
        }
        if (isVtkhdfFileName(baseName)) {
            return VTKHDF_CLAIM_SCORE;
        }
        return isVtxFileName(baseName) ? VTX_CLAIM_SCORE : 0;
    }

    async open(uri: URI): Promise<void> {
        const sourcePath = uri.path.toString();
        const widget = await this.widgetManager.getOrCreateWidget<XdmfViewerWidget>(XdmfViewerWidget.ID, {
            id: `${XdmfViewerWidget.ID}:${sourcePath}`
        });
        if (!widget.isAttached) {
            this.shell.addWidget(widget, { area: 'main' });
        }
        this.shell.activateWidget(widget.id);
        widget.setSource(uri);
        widget.beginPendingLoad(uri.path.base, `Preparing field data…`);
        let vtkPath: string;
        let vtkText: string;
        try {
            vtkPath = await this.visualizerBackend.convertXdmf(sourcePath);
            vtkText = await readVtkText(this.fileService, new URI(vtkPath));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            widget.failPendingLoad(`Conversion failed: ${message}`);
            this.messageService.error(`XDMF conversion failed for ${sourcePath}: ${message}`);
            return;
        }
        await widget.setVtkText(vtkText);
        try {
            const parsed = parseLegacyVtkAscii(vtkText);
            const point = parsed.pointArrays.find((array) => array.name.length > 0);
            const cell = parsed.cellArrays.find((array) => array.name.length > 0);
            const colorBy = point !== undefined ? `Point: ${point.name}` : cell !== undefined ? `Cell: ${cell.name}` : undefined;
            if (colorBy !== undefined) {
                widget.applyViewerSettings({ colorBy });
            }
        } catch {
            // The viewer's own parse already reported any real failure.
        }
        // Probe without blocking the settings flow: the native latest-step
        // view is already usable, and a probe failure only adds a header note.
        void widget.probeTimeSeries();
        try {
            await this.commands.executeCommand(OpenViewerSettingsCommand.id);
            // Opening the sidebar makes it the active widget; reactivate the
            // viewer so the panel binds to it instead of showing "No viewer open".
            await this.shell.activateWidget(widget.id);
            const settings = await this.widgetManager.getOrCreateWidget<ViewerSettingsWidget>(ViewerSettingsWidget.ID);
            if (settings instanceof ViewerSettingsWidget) {
                // The dataset landed while the panel was being created; force a
                // snapshot read so the controls replace the loading/empty state.
                settings.refresh();
            }
        } catch {
            // The viewer still works without the settings sidebar.
        }
    }
}
