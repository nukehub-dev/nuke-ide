// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * Command contribution for nuke-cad.
 *
 * @module nuke-cad/browser/contributions
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { EditorManager } from '@theia/editor/lib/browser';
import { MessageService } from '@theia/core/lib/common/message-service';
import { URI } from '@theia/core/lib/common/uri';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { WidgetManager, ApplicationShell } from '@theia/core/lib/browser';
import { QuickInputService } from '@theia/core/lib/browser/quick-input';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import * as path from 'path';
import { NukeCadCommands } from '../commands';
import { NUKE_FESTIM_MESH_HANDOFF_COMMAND } from 'nuke-core/lib/common';
import {
    GeometryBuildResult,
    MicrostructureGenerateRequest,
    MicrostructureGenerateResult,
    NukeCadBackendService
} from '../../common/nuke-cad-protocol';
import {
    MICROSTRUCTURE_DEFAULT_DOMAIN_SIZE,
    MICROSTRUCTURE_DEFAULT_GAP_FRACTION,
    MICROSTRUCTURE_DEFAULT_GRAIN_COUNT,
    MICROSTRUCTURE_DEFAULT_SEED,
    MICROSTRUCTURE_MESH_DIVISIONS,
    defaultMicrostructureName,
    readMicrostructureCommandArgs,
    resolveMicrostructureRequest
} from '../../common/microstructure';
import { FestimMeshExportService, type FestimMeshExportRequest, type FestimMeshExportResult } from '../mesh/festim-mesh-export-service';
import { readCadMeshForFestimArgs } from '../mesh/festim-mesh-request';
import { NukeCadStateManager, sandboxedGeometryResult } from '../state/nuke-cad-state-manager';
import { CadDocumentStore } from '../document/cad-document-store';
import { CadViewportWidget } from '../widgets/cad-viewport/cad-viewport-widget';
import { NukeCadOpenHandler } from './nuke-cad-openhandler-contribution';
import { CadOutlinePanelWidget } from '../widgets/outline-panel/outline-panel-widget';
import { CadFeatureTreeWidget } from '../widgets/feature-tree/feature-tree-widget';
import { CadBomPanelWidget } from '../widgets/bom-panel/bom-panel';
import { CadReviewPanelWidget } from '../widgets/review-panel/review-panel-widget';
import { DrawingSheetWidget } from '../widgets/drawing-sheet/drawing-sheet-widget';
import { FemPanelWidget } from '../widgets/fem-panel/fem-panel-widget';
import { FoamPanelWidget } from '../widgets/foam-panel/foam-panel-widget';

/** Arguments for the internal `nuke.cad.selectRegions` command. */
export interface CadSelectRegionsArgs {
    /** CAD selectors or region-manifest names to select. */
    selectors: string[];
    /** CAD document/script URI; opened first when it is not active. */
    uri?: string;
}

/** Result of mapping selectors to CAD solids. */
export interface CadSelectRegionsResult {
    /** Whether every selector resolved and the selection was applied. */
    success: boolean;
    /** Selected 1-based solid indices (sorted, deduplicated). */
    selected?: number[];
    /** Clear failure reason (`no active document`, `selector not found`, `mapped solids unavailable`). */
    error?: string;
}

/** Headless `nuke.cad.meshForFestim` arguments live in `../mesh/festim-mesh-request`. */
export { readCadMeshForFestimArgs } from '../mesh/festim-mesh-request';
export type { CadMeshForFestimArgs, CadMeshForFestimArgsReadResult } from '../mesh/festim-mesh-request';

/** Compare a document URI and a path/URI candidate as resource identifiers. */
function sameResource(left: string | undefined, right: URI): boolean {
    if (left === undefined) {
        return false;
    }
    if (left === right.path.toString()) {
        return true;
    }
    try {
        return new URI(left).toString() === right.toString();
    } catch {
        return false;
    }
}

/** File URI for a requested CAD path (also accepts an explicit file/scheme URI). */
function requestedCadUri(uri: string): URI {
    return /^file:/i.test(uri) || /^[a-z][a-z0-9+.-]*:\/\//i.test(uri) ? new URI(uri) : FileUri.create(uri);
}

@injectable()
export class NukeCadCommandContribution implements CommandContribution {
    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(WidgetManager)
    protected readonly widgetManager: WidgetManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(NukeCadBackendService)
    protected readonly backendService: NukeCadBackendService;

    @inject(NukeCadStateManager)
    protected readonly stateManager: NukeCadStateManager;

    @inject(EditorManager)
    protected readonly editorManager: EditorManager;

    @inject(NukeCadOpenHandler)
    protected readonly openHandler: NukeCadOpenHandler;

    @inject(CadDocumentStore)
    protected readonly documentStore: CadDocumentStore;

    @inject(FestimMeshExportService)
    protected readonly meshExportService: FestimMeshExportService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    @inject(QuickInputService)
    protected readonly quickInput: QuickInputService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(NukeCadCommands.OPEN_CAD_VIEWPORT, {
            execute: async () => {
                const widget = await this.widgetManager.getOrCreateWidget(CadViewportWidget.ID);
                await this.shell.addWidget(widget, { area: 'main' });
                await this.shell.activateWidget(widget.id);
            }
        });

        commands.registerCommand(NukeCadCommands.RECOVER_CAD_DRAFTS, {
            execute: async () => {
                let widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined || !widget.isAttached) {
                    widget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                    await this.shell.addWidget(widget, { area: 'main' });
                }
                await this.shell.activateWidget(widget.id);
                widget.openRecoveryDrafts();
            }
        });

        commands.registerCommand(NukeCadCommands.CLEAR_RECOVERY_COPIES, {
            execute: async () => {
                let widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined || !widget.isAttached) {
                    widget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                    await this.shell.addWidget(widget, { area: 'main' });
                }
                await this.shell.activateWidget(widget.id);
                widget.requestClearRecoveryCopies();
            }
        });

        commands.registerCommand(NukeCadCommands.REBUILD_GEOMETRY, {
            execute: async () => {
                const viewport = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (this.documentStore.hasDocument) {
                    if (viewport === undefined) {
                        this.messageService.warn('Open the CAD viewport before rebuilding geometry.');
                        return;
                    }
                    await viewport.rebuildDocument();
                    return;
                }
                const scriptPath = this.stateManager.scriptPath;
                if (!scriptPath) {
                    this.messageService.warn('No CAD model is active.');
                    return;
                }
                viewport?.setLoading(true, 'Rebuilding CAD geometry...');
                try {
                    const result =
                        this.stateManager.model?.sandboxed === true
                            ? await this.rebuildSandboxedScript(scriptPath, viewport)
                            : await this.backendService.buildGeometry({ scriptPath });
                    if (result === undefined) {
                        return;
                    }
                    if (result.success) {
                        this.stateManager.setModel({
                            scriptPath,
                            result,
                            manifest: result.regionManifest,
                            ...(result.sandboxed === true ? { sandboxed: true } : {})
                        });
                        this.messageService.info(`CAD rebuild: ${result.solidCount ?? 0} solids, ${result.triangleCount ?? 0} triangles`);
                    } else {
                        const message = result.error || 'CAD rebuild failed.';
                        viewport?.showBuildError(message);
                        this.messageService.error(message);
                        console.error('[NukeCad] Rebuild failed:', result.output);
                    }
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    viewport?.showBuildError(message);
                    this.messageService.error(message);
                    console.error('[NukeCad] Rebuild failed:', error);
                }
            }
        });

        commands.registerCommand(NukeCadCommands.CHECK_CAD_ENVIRONMENT, {
            execute: async () => {
                const status = await this.backendService.checkCadEnvironment();
                const optionalNote = status.missingOptional.length
                    ? ` Missing optional packages: ${status.missingOptional.join(', ')}.`
                    : '';
                if (status.ready) {
                    this.messageService.info(`CAD environment is ready.${optionalNote}`);
                } else {
                    this.messageService.warn(`Missing packages: ${status.missing.join(', ')}.${optionalNote}`);
                }
            }
        });

        commands.registerCommand(NukeCadCommands.OPEN_OUTLINE_PANEL, {
            execute: async () => {
                const widget = await this.widgetManager.getOrCreateWidget(CadOutlinePanelWidget.ID);
                await this.shell.addWidget(widget, { area: 'right' });
                await this.shell.activateWidget(widget.id);
            }
        });

        commands.registerCommand(NukeCadCommands.OPEN_FEM_PANEL, {
            execute: async () => {
                const widget = await this.widgetManager.getOrCreateWidget(FemPanelWidget.ID);
                await this.shell.addWidget(widget, { area: 'main' });
                await this.shell.activateWidget(widget.id);
            }
        });

        commands.registerCommand(NukeCadCommands.OPEN_FOAM_PANEL, {
            execute: async () => {
                const widget = await this.widgetManager.getOrCreateWidget(FoamPanelWidget.ID);
                await this.shell.addWidget(widget, { area: 'main' });
                await this.shell.activateWidget(widget.id);
            }
        });

        commands.registerCommand(NukeCadCommands.NEW_SKETCH, {
            execute: async () => {
                let widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined) {
                    widget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                    await this.shell.addWidget(widget, { area: 'main' });
                }
                // Start the document/pending setup before activation: activation
                // can wait on the first render, and waiting made New Sketch look
                // like it had opened an empty document with no dialog.
                widget.startSketchSetup();
                await this.shell.activateWidget(widget.id);
            }
        });

        commands.registerCommand(NukeCadCommands.EDIT_SKETCH, {
            execute: async (sketchId?: string) => {
                let widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined) {
                    widget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                    await this.shell.addWidget(widget, { area: 'main' });
                }
                await this.shell.activateWidget(widget.id);
                if (typeof sketchId === 'string') {
                    widget.editSketch(sketchId);
                }
            }
        });

        commands.registerCommand(NukeCadCommands.EXIT_SKETCH, {
            execute: () => {
                const widget = this.shell.currentWidget;
                if (widget instanceof CadViewportWidget) {
                    widget.exitSketch();
                }
            }
        });

        commands.registerCommand(NukeCadCommands.NEW_DOCUMENT, {
            execute: async () => {
                let widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined) {
                    widget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                }
                // Mark the flow before attachment so the viewport's restore hook
                // cannot rebuild the previous document behind the picker.
                widget.prepareForNewDocument();
                if (!widget.isAttached) {
                    await this.shell.addWidget(widget, { area: 'main' });
                }
                await this.shell.activateWidget(widget.id);
                widget.newDocument();
            }
        });

        commands.registerCommand(NukeCadCommands.SAVE_DOCUMENT, {
            execute: async () => {
                const widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                await widget?.saveDocument(false);
            }
        });

        commands.registerCommand(NukeCadCommands.SAVE_DOCUMENT_AS, {
            execute: async () => {
                const widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                await widget?.saveDocument(true);
            }
        });

        commands.registerCommand(NukeCadCommands.OPEN_FEATURE_TREE, {
            execute: async (target?: string | { readonly kind?: string; readonly id?: string }) => {
                const epoch = this.documentStore.documentEpoch;
                const widget = await this.widgetManager.getOrCreateWidget<CadFeatureTreeWidget>(CadFeatureTreeWidget.ID);
                await this.shell.addWidget(widget, { area: 'right' });
                await this.shell.activateWidget(widget.id);
                if (epoch !== this.documentStore.documentEpoch) {
                    return;
                }
                // Existing callers pass a feature id string; typed callers
                // (parameter usage navigation) pass { kind, id }. Identity is
                // kind + stable id, never a display name or row index.
                if (typeof target === 'string') {
                    widget.revealFeature(target);
                    return;
                }
                if (
                    target !== undefined &&
                    typeof target.id === 'string' &&
                    (target.kind === 'feature' || target.kind === 'sketch' || target.kind === 'curve')
                ) {
                    widget.revealTarget({ kind: target.kind, id: target.id });
                }
            }
        });

        commands.registerCommand(NukeCadCommands.OPEN_BOM_PANEL, {
            execute: async () => {
                const widget = await this.widgetManager.getOrCreateWidget(CadBomPanelWidget.ID);
                await this.shell.addWidget(widget, { area: 'right' });
                await this.shell.activateWidget(widget.id);
            }
        });

        commands.registerCommand(NukeCadCommands.OPEN_REVIEW_PANEL, {
            execute: async () => {
                const widget = await this.widgetManager.getOrCreateWidget(CadReviewPanelWidget.ID);
                await this.shell.addWidget(widget, { area: 'right' });
                await this.shell.activateWidget(widget.id);
            }
        });

        commands.registerCommand(NukeCadCommands.OPEN_DRAWING_SHEET, {
            execute: async () => {
                const widget = await this.widgetManager.getOrCreateWidget(DrawingSheetWidget.ID);
                await this.shell.addWidget(widget, { area: 'main' });
                await this.shell.activateWidget(widget.id);
            }
        });

        commands.registerCommand(NukeCadCommands.OPEN_ACTIVE_SCRIPT, {
            execute: async () => {
                const uri = this.editorManager.currentEditor?.editor.uri;
                if (uri === undefined || uri.path.ext.toLowerCase() !== '.py') {
                    this.messageService.warn('Open a Python CAD model in the editor first.');
                    return;
                }
                await this.openHandler.open(uri);
            }
        });

        commands.registerCommand(NukeCadCommands.REFRESH_DRAWING_SHEET, {
            execute: async (sheetId?: string) => {
                const widget = await this.widgetManager.getOrCreateWidget<DrawingSheetWidget>(DrawingSheetWidget.ID);
                await this.shell.addWidget(widget, { area: 'main' });
                await this.shell.activateWidget(widget.id);
                await widget.refreshSheet(typeof sheetId === 'string' ? sheetId : undefined);
            }
        });

        commands.registerCommand(NukeCadCommands.SAVE_NAMED_VIEW, {
            execute: async () => {
                const viewport = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (viewport === undefined) {
                    this.messageService.warn('Open the CAD viewport before saving a named view.');
                    return;
                }
                if (!this.documentStore.hasDocument) {
                    this.messageService.warn('Open or create a CAD document before saving a named view.');
                    return;
                }
                const existing = this.documentStore.document?.views ?? [];
                const used = new Set(existing.map((view) => view.name.trim().toLowerCase()));
                let suffix = existing.length + 1;
                while (used.has(`view ${suffix}`)) {
                    suffix += 1;
                }
                const name = await this.quickInput.input({
                    title: 'Save Named View',
                    prompt: 'Name this camera view',
                    placeHolder: 'View name',
                    value: `View ${suffix}`
                });
                if (name === undefined) {
                    return;
                }
                const trimmed = name.trim();
                if (trimmed.length === 0) {
                    return;
                }
                viewport.saveNamedView(trimmed);
            }
        });

        commands.registerCommand(NukeCadCommands.RESTORE_NAMED_VIEW, {
            execute: async (viewId?: string) => {
                if (typeof viewId !== 'string') {
                    this.messageService.warn('Select a named view to restore.');
                    return;
                }
                const viewport = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (viewport === undefined) {
                    this.messageService.warn('Open the CAD viewport before restoring a named view.');
                    return;
                }
                viewport.restoreNamedView(viewId);
            }
        });

        commands.registerCommand(NukeCadCommands.DELETE_NAMED_VIEW, {
            execute: (viewId?: string) => {
                if (typeof viewId !== 'string') {
                    this.messageService.warn('Select a named view to delete.');
                    return;
                }
                const result = this.documentStore.removeNamedView(viewId);
                if (!result.success) {
                    this.messageService.error(result.error || 'Failed to delete the named view.');
                }
            }
        });

        const addFeature = async (
            type:
                | 'pad'
                | 'pocket'
                | 'revolve'
                | 'groove'
                | 'sweep'
                | 'pipe'
                | 'loft'
                | 'helicalSweep'
                | 'coilSweep'
                | 'primitive'
                | 'defeature'
                | 'multiTransform'
        ): Promise<void> => {
            const widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
            widget?.startFeatureCreation(type);
        };

        commands.registerCommand(NukeCadCommands.ADD_FEATURE_PAD, {
            execute: () => void addFeature('pad')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_POCKET, {
            execute: () => void addFeature('pocket')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_REVOLVE, {
            execute: () => void addFeature('revolve')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_GROOVE, {
            execute: () => void addFeature('groove')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_SWEEP, {
            execute: () => void addFeature('sweep')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_PIPE, {
            execute: () => void addFeature('pipe')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_LOFT, {
            execute: () => void addFeature('loft')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_HELICAL_SWEEP, {
            execute: () => void addFeature('helicalSweep')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_COIL_SWEEP, {
            execute: () => void addFeature('coilSweep')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_PRIMITIVE, {
            execute: () => void addFeature('primitive')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_DEFEATURE, {
            execute: () => void addFeature('defeature')
        });
        commands.registerCommand(NukeCadCommands.ADD_FEATURE_MULTI_TRANSFORM, {
            execute: () => void addFeature('multiTransform')
        });

        commands.registerCommand(NukeCadCommands.EDIT_FEATURE, {
            execute: async (featureId?: string) => {
                const widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined) {
                    return;
                }
                if (typeof featureId === 'string') {
                    widget.startFeatureEdit(featureId);
                } else {
                    // Palette invocation carries no id: edit the selected feature.
                    widget.startFeatureEditForSelection();
                }
            }
        });

        commands.registerCommand(NukeCadCommands.EXPORT_PYTHON, {
            execute: async () => {
                const widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined) {
                    const newWidget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                    await this.shell.addWidget(newWidget, { area: 'main' });
                    await this.shell.activateWidget(newWidget.id);
                    await newWidget.exportPython();
                    return;
                }
                await widget.exportPython();
            }
        });

        commands.registerCommand(NukeCadCommands.MESH_FOR_FESTIM, {
            isVisible: () => commands.getCommand(NUKE_FESTIM_MESH_HANDOFF_COMMAND) !== undefined,
            execute: async (args?: unknown) => {
                if (args === undefined) {
                    let widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                    if (widget === undefined) {
                        widget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                        await this.shell.addWidget(widget, { area: 'main' });
                    }
                    await this.shell.activateWidget(widget.id);
                    await widget.exportFestimMesh();
                    return undefined;
                }
                const parsed = readCadMeshForFestimArgs(args);
                if (!parsed.ok) {
                    return { success: false, error: parsed.error } satisfies FestimMeshExportResult;
                }
                return this.exportFestimMeshHeadless(parsed.request);
            }
        });

        commands.registerCommand(NukeCadCommands.SELECT_REGIONS, {
            // Internal bridge used by physics dashboards; no menu or palette entry.
            isVisible: () => false,
            execute: async (args?: CadSelectRegionsArgs) => this.selectRegions(args)
        });

        commands.registerCommand(NukeCadCommands.IMPORT_CAD_BODY, {
            execute: async () => {
                let widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined) {
                    widget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                    await this.shell.addWidget(widget, { area: 'main' });
                }
                await this.shell.activateWidget(widget.id);
                await widget.importCadAsBody();
            }
        });

        commands.registerCommand(NukeCadCommands.REFRESH_IMPORT_SOURCES, {
            execute: async () => {
                const widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined) {
                    this.messageService.warn('Open the CAD viewport before refreshing imported sources.');
                    return;
                }
                await widget.refreshImportSources();
            }
        });

        commands.registerCommand(NukeCadCommands.CREATE_W7X_GENERATOR, {
            execute: async () => {
                let widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined) {
                    widget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                    await this.shell.addWidget(widget, { area: 'main' });
                }
                await this.shell.activateWidget(widget.id);
                await widget.createW7xGenerator();
            }
        });

        commands.registerCommand(NukeCadCommands.CREATE_W7X_COIL_STUDY, {
            execute: async () => {
                let widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined) {
                    widget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                    await this.shell.addWidget(widget, { area: 'main' });
                }
                await this.shell.activateWidget(widget.id);
                await widget.createW7xCoilStudy();
            }
        });

        commands.registerCommand(NukeCadCommands.CREATE_W7X_SHAPE_STUDY, {
            execute: async () => {
                let widget = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (widget === undefined) {
                    widget = await this.widgetManager.getOrCreateWidget<CadViewportWidget>(CadViewportWidget.ID);
                    await this.shell.addWidget(widget, { area: 'main' });
                }
                await this.shell.activateWidget(widget.id);
                await widget.createW7xShapeStudy();
            }
        });

        commands.registerCommand(NukeCadCommands.GENERATE_MICROSTRUCTURE, {
            execute: async (args?: unknown) => this.generateMicrostructure(args)
        });
    }

    /**
     * Generate a 2D Voronoi microstructure.
     *
     * No argument opens the prompt sequence (grain count, domain size, grain
     * boundary thickness, mesh size, seed) and writes under
     * `<workspace>/microstructures`. An argument object runs headless and
     * returns the result; it never opens a report or prompts.
     */
    protected async generateMicrostructure(args?: unknown): Promise<MicrostructureGenerateResult | undefined> {
        const parsed = readMicrostructureCommandArgs(args);
        if (!parsed.ok) {
            this.messageService.error(parsed.error);
            return { success: false, error: parsed.error };
        }

        let request: MicrostructureGenerateRequest;
        let interactive = false;
        if (parsed.args === undefined) {
            interactive = true;
            const workspaceRoot = this.workspaceRootPath();
            const baseDirectory = workspaceRoot ? `${workspaceRoot}/microstructures` : undefined;
            if (baseDirectory === undefined) {
                const error = 'Open a workspace folder before generating a microstructure.';
                this.messageService.warn(error);
                return { success: false, error };
            }
            const grainCount = await this.promptNumber(
                'Generate Microstructure',
                'Grain count (2-500)',
                MICROSTRUCTURE_DEFAULT_GRAIN_COUNT,
                true
            );
            if (grainCount === undefined) {
                return undefined;
            }
            const domainSize = await this.promptNumber('Generate Microstructure', 'Domain size (m)', MICROSTRUCTURE_DEFAULT_DOMAIN_SIZE);
            if (domainSize === undefined) {
                return undefined;
            }
            const gap = await this.promptNumber(
                'Generate Microstructure',
                'Grain-boundary thickness (m)',
                MICROSTRUCTURE_DEFAULT_GAP_FRACTION * domainSize
            );
            if (gap === undefined) {
                return undefined;
            }
            const meshSize = await this.promptNumber(
                'Generate Microstructure',
                'Mesh size (m)',
                Math.min(domainSize / MICROSTRUCTURE_MESH_DIVISIONS, gap)
            );
            if (meshSize === undefined) {
                return undefined;
            }
            const seed = await this.promptNumber('Generate Microstructure', 'Random seed', MICROSTRUCTURE_DEFAULT_SEED, true);
            if (seed === undefined) {
                return undefined;
            }
            const defaultName = defaultMicrostructureName(grainCount, seed);
            const name = await this.quickInput.input({
                title: 'Generate Microstructure',
                prompt: 'Artifact name',
                value: defaultName
            });
            if (name === undefined) {
                return undefined;
            }
            if (name.trim().length === 0) {
                this.messageService.warn('Enter a non-empty artifact name.');
                return undefined;
            }
            request = {
                outputDirectory: baseDirectory,
                name: name.trim(),
                domainSize,
                grainCount,
                grainBoundaryThickness: gap,
                meshSize,
                seed
            };
        } else {
            const outputDirectory = parsed.args.outputDirectory ?? this.defaultMicrostructureDirectory();
            if (outputDirectory === undefined) {
                const error = 'Microstructure outputDirectory is required when no workspace folder is open.';
                this.messageService.error(error);
                return { success: false, error };
            }
            request = { ...parsed.args, outputDirectory };
        }

        const validation = resolveMicrostructureRequest(request);
        if (!validation.ok) {
            this.messageService.error(validation.error);
            return { success: false, error: validation.error };
        }

        this.messageService.info(
            `Generating ${validation.request.grainCount}-grain Voronoi microstructure (seed ${validation.request.seed})…`
        );
        const result = await this.backendService.generateMicrostructure(validation.request);
        if (!result.success) {
            this.messageService.error(result.error || 'Microstructure generation failed.');
            return result;
        }

        const skipped = result.skippedGrains?.length ?? 0;
        const summary =
            `Generated ${result.grainCount ?? validation.request.grainCount} grain(s)` +
            (skipped > 0 ? `, skipped ${skipped} degenerate grain(s)` : '') +
            `: ${result.reportPath ?? result.outputDirectory ?? ''}`;
        if (result.warnings?.length) {
            this.messageService.warn(`${summary}\n${result.warnings.join('\n')}`);
        } else {
            this.messageService.info(summary);
        }

        if (interactive && result.reportPath) {
            try {
                await this.editorManager.open(FileUri.create(result.reportPath));
            } catch {
                // The artifact exists; failing to open its report is non-fatal.
            }
        }
        return result;
    }

    /** Resolve the first workspace root as a filesystem path, if any. */
    protected workspaceRootPath(): string | undefined {
        try {
            const roots = this.workspaceService.tryGetRoots();
            const root = roots[0]?.resource;
            return root ? FileUri.fsPath(root) : undefined;
        } catch {
            return undefined;
        }
    }

    /** Default headless output directory under the workspace. */
    protected defaultMicrostructureDirectory(): string | undefined {
        const root = this.workspaceRootPath();
        return root ? `${root}/microstructures` : undefined;
    }

    /** Prompt for a number; returns undefined when the user cancels or the input is invalid. */
    protected async promptNumber(title: string, prompt: string, fallback: number, integer: boolean = false): Promise<number | undefined> {
        const value = await this.quickInput.input({
            title,
            prompt,
            value: String(fallback)
        });
        if (value === undefined) {
            return undefined;
        }
        const parsed = Number(value.trim());
        if (!Number.isFinite(parsed) || (integer && !Number.isInteger(parsed))) {
            this.messageService.warn(`"${value}" is not a valid ${integer ? 'integer' : 'number'}.`);
            return undefined;
        }
        return parsed;
    }

    /**
     * Run the saved-document mesh export without any dialog and return the
     * handoff payload. An explicit URI is opened through the regular CAD open
     * handler (visible viewport), never by loading a hidden model.
     */
    protected async exportFestimMeshHeadless(request: FestimMeshExportRequest): Promise<FestimMeshExportResult> {
        if (request.uri !== undefined) {
            const requested = requestedCadUri(request.uri);
            const alreadyActive = sameResource(this.documentStore.uri, requested) || sameResource(this.stateManager.scriptPath, requested);
            if (!alreadyActive) {
                const viewport = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
                if (this.documentStore.dirty === true || viewport?.requiresInteractiveReplacement?.() === true) {
                    return {
                        success: false,
                        error: 'The active CAD document has unsaved changes or an unfinished sketch/editor. Save or discard them before opening another model for headless FESTIM meshing.'
                    };
                }
                try {
                    await this.openHandler.open(requested);
                } catch (error) {
                    return {
                        success: false,
                        error: `Could not open the CAD document: ${error instanceof Error ? error.message : String(error)}`
                    };
                }
                if (!sameResource(this.documentStore.uri, requested) && !sameResource(this.stateManager.scriptPath, requested)) {
                    return { success: false, error: 'Could not open the requested CAD document.' };
                }
            }
        }
        return this.meshExportService.export(request);
    }

    /**
     * Map CAD selector/region names to the active model's solids and select
     * them. Used by physics dashboards to reveal the geometry behind a region;
     * it never imports or knows about any physics extension.
     *
     * A provided URI that is not the active document/script is opened through
     * the regular CAD open handler, so loading and rebuild caching stay in one
     * place. Selectors resolve directly or through a manifest surface whose
     * selector names a parent volume; a facet-only selector has no body
     * mapping. The command selects bodies, not faces.
     */
    protected async selectRegions(args?: CadSelectRegionsArgs): Promise<CadSelectRegionsResult> {
        const rawSelectors = Array.isArray(args?.selectors) ? args.selectors : [];
        const selectors: string[] = [];
        for (const candidate of rawSelectors) {
            if (typeof candidate !== 'string') {
                continue;
            }
            const selector = candidate.trim();
            if (selector.length > 0 && !selectors.includes(selector)) {
                selectors.push(selector);
            }
        }
        if (selectors.length === 0) {
            return { success: false, error: 'no selectors requested' };
        }

        const requestedUri = typeof args?.uri === 'string' && args.uri.trim().length > 0 ? requestedCadUri(args.uri.trim()) : undefined;
        if (
            requestedUri !== undefined &&
            !sameResource(this.documentStore.uri, requestedUri) &&
            !sameResource(this.stateManager.scriptPath, requestedUri)
        ) {
            const viewport = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
            if (this.documentStore.dirty === true || viewport?.requiresInteractiveReplacement?.() === true) {
                return {
                    success: false,
                    error: 'The active CAD document has unsaved changes or an unfinished sketch/editor. Save or discard them before selecting regions in another CAD document.'
                };
            }
            try {
                await this.openHandler.open(requestedUri);
            } catch (error) {
                return { success: false, error: `could not open CAD document: ${error instanceof Error ? error.message : String(error)}` };
            }
            if (!sameResource(this.documentStore.uri, requestedUri) && !sameResource(this.stateManager.scriptPath, requestedUri)) {
                return { success: false, error: 'could not open CAD document' };
            }
        }

        const model = this.stateManager.model;
        if (model === undefined) {
            return { success: false, error: 'no active document' };
        }
        const selectorMap = model.result.selectorMap;
        if (selectorMap === undefined || Object.keys(selectorMap).length === 0) {
            return { success: false, error: 'mapped solids unavailable' };
        }
        const manifest = model.manifest ?? model.result.regionManifest;
        const solidsForSelector = (selector: string): readonly number[] => {
            const direct = selectorMap[selector];
            if (direct !== undefined && direct.length > 0) {
                return direct;
            }
            const volume = manifest?.volumes.find((entry) => entry.selector === selector || entry.name?.trim() === selector);
            if (volume !== undefined) {
                const solids = selectorMap[volume.selector];
                if (solids !== undefined && solids.length > 0) {
                    return solids;
                }
            }
            const surface = manifest?.surfaces.find((entry) => entry.name?.trim() === selector || entry.selector === selector);
            if (surface !== undefined) {
                const solids = selectorMap[surface.selector];
                if (solids !== undefined && solids.length > 0) {
                    return solids;
                }
            }
            return [];
        };

        const missing: string[] = [];
        const selected = new Set<number>();
        for (const selector of selectors) {
            const solids = solidsForSelector(selector);
            if (solids.length === 0) {
                missing.push(selector);
                continue;
            }
            for (const solid of solids) {
                if (Number.isInteger(solid) && solid > 0) {
                    selected.add(solid);
                }
            }
        }
        if (missing.length > 0) {
            return { success: false, error: `selector not found: ${missing.join(', ')}` };
        }
        const selectedIds = [...selected].sort((left, right) => left - right);
        if (selectedIds.length === 0) {
            return { success: false, error: 'mapped solids unavailable' };
        }

        this.stateManager.setSelection({ solidId: selectedIds[0], solidIds: selectedIds });
        try {
            const viewport = await this.widgetManager.getWidget<CadViewportWidget>(CadViewportWidget.ID);
            if (viewport !== undefined) {
                await this.shell.activateWidget(viewport.id);
            }
            const outline = await this.widgetManager.getOrCreateWidget(CadOutlinePanelWidget.ID);
            if (!outline.isAttached) {
                await this.shell.addWidget(outline, { area: 'right' });
            }
            await this.shell.revealWidget(outline.id);
        } catch {
            // Selection is applied even when the CAD editor cannot be revealed.
        }
        return { success: true, selected: selectedIds };
    }

    /**
     * Rebuild an AI-authored model script through the bubblewrap sandbox.
     *
     * A sandboxed model never falls back to `buildGeometry`; an unavailable
     * sandbox or missing workspace root is reported as a rebuild failure.
     */
    protected async rebuildSandboxedScript(
        scriptPath: string,
        viewport: CadViewportWidget | undefined
    ): Promise<GeometryBuildResult | undefined> {
        const report = (message: string): undefined => {
            viewport?.showBuildError(message);
            this.messageService.error(message);
            return undefined;
        };
        let status: Awaited<ReturnType<NukeCadBackendService['getScriptSandboxStatus']>>;
        try {
            status = await this.backendService.getScriptSandboxStatus();
        } catch (error) {
            return report(`The bubblewrap script sandbox could not be probed: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (!status.available) {
            const reason = status.reason !== undefined && status.reason.length > 0 ? ` ${status.reason}` : '';
            return report(`The bubblewrap script sandbox is unavailable; this AI-authored script cannot be rebuilt.${reason}`);
        }
        const workspaceRoot = this.containingWorkspaceRoot(scriptPath);
        if (workspaceRoot === undefined) {
            return report('The active CAD script is outside every workspace root.');
        }
        const outputDirectory = path.join(
            workspaceRoot,
            '.nuke-ide',
            'ai',
            'cad-scripts',
            `rebuild-${globalThis.crypto.randomUUID()}`,
            'out'
        );
        try {
            await this.fileService.createFolder(new URI(outputDirectory), { fromUserGesture: false });
            const result = await this.backendService.buildSandboxedScript({
                scriptPath,
                workspaceRoot,
                outputDirectory,
                tolerance: 0.1,
                timeoutSeconds: 120,
                memoryLimitMb: 4096,
                processLimit: 128,
                fileSizeLimitMb: 512,
                jobId: `cad-ai-script-rebuild-${globalThis.crypto.randomUUID()}`
            });
            if (!result.success) {
                return report(result.error || 'The sandboxed CAD rebuild failed.');
            }
            return sandboxedGeometryResult(result);
        } catch (error) {
            return report(`The sandboxed CAD rebuild failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** Deepest workspace root containing the script, when one is open. */
    protected containingWorkspaceRoot(scriptPath: string): string | undefined {
        const roots = this.workspaceService.tryGetRoots().map((root) => root.resource.path.toString());
        return roots
            .filter((root) => path.isAbsolute(root) && (scriptPath === root || scriptPath.startsWith(`${root}${path.sep}`)))
            .map((root) => path.resolve(root))
            .sort((left, right) => right.length - left.length)[0];
    }
}
