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
 * Nuke Notebook Frontend Module
 *
 * Wires the native notebook controller, session service and reverse-RPC
 * client as singletons. Command and UI contributions are registered here as
 * well.
 *
 * @module nuke-notebook/browser
 */

import { ContainerModule, injectable, interfaces } from '@theia/core/shared/inversify';
import {
    bindViewContribution,
    FrontendApplicationContribution,
    SaveableService,
    WebSocketConnectionProvider,
    WidgetFactory
} from '@theia/core/lib/browser';
import { CommandContribution, MenuContribution } from '@theia/core/lib/common';
import { NukeToolsContribution } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NukePromptActionContribution } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import {
    createNotebookModelContainer,
    NotebookModel,
    NotebookModelFactory,
    NotebookModelProps
} from '@theia/notebook/lib/browser/view-model/notebook-model';
import { NotebookEditorProps, NotebookEditorWidgetContainerFactory } from '@theia/notebook/lib/browser/notebook-editor-widget';
import { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import {
    NOTEBOOK_VIEW_TYPE,
    NUKE_NOTEBOOK_BACKEND_PATH,
    NukeNotebookBackendService,
    NukeNotebookBackendServiceInterface
} from '../common/nuke-notebook-protocol';
import {
    bindNukeNotebookPreferences,
    NOTEBOOK_INTERFACE_PREFERENCE,
    NukeNotebookPreferences,
    resolveNotebookInterfaceMode
} from './notebook-workbench-preferences';
import { createNukeNotebookEditorWidget } from './editor/notebook-editor-container';
import { resolveNotebookCodeLanguage } from './editor/notebook-code-language';
import { NotebookRpcClient } from './notebook-rpc-client';
import { NotebookSessionService } from './notebook-session-service';
import { NotebookKernelController } from './kernel/kernel-controller';
import { SafeNotebookModel } from './editor/safe-notebook-model';
import { NotebookSaveableService } from './editor/notebook-saveable-service';
import { NukeNotebookCommandContribution } from './commands/nuke-notebook-command-contribution';
import { NotebookCreationCommandOwner } from './commands/notebook-creation-command-owner';
import { NotebookKernelCommandOwner } from './commands/notebook-kernel-command-owner';
import { NotebookCreationService } from './ux/notebook-creation-service';
import { NukeNotebookToolsContribution } from './ux/nuke-notebook-tools-contribution';
import { NotebookResultsService } from './results/notebook-results-service';
import { NotebookArtifactService } from './results/notebook-artifact-service';
import { NotebookResultsClipboard, NotebookResultsCommandContribution } from './results/notebook-results-commands';
import { NotebookResultsViewContribution, NotebookResultsWidget } from './results/notebook-results-widget';
import { NotebookOutlineWidget } from './outline/notebook-outline-widget';
import { NotebookAnalysisService } from './analysis/notebook-analysis-service';
import { NotebookAnalysisCommandContribution } from './analysis/notebook-analysis-commands';
import { NotebookAnalysisReviewDialog } from './analysis/notebook-analysis-review-model';
import { NotebookAnalysisReviewDialogAdapter } from './analysis/notebook-analysis-review-dialog';
import { NotebookPromptActionContribution } from './ai/notebook-prompt-actions';
import { NotebookEnvironmentDeletionParticipant } from './ux/notebook-environment-deletion-participant';
import { NotebookWorkbenchRegistry } from './workbench/notebook-workbench-registry';
import { NotebookMarkdownImageService } from './workbench/cells/notebook-markdown-image-service';

/** Stock insert and conversion commands serve both Classic and Workbench. */
@injectable()
class NukeNotebookService extends NotebookService {
    override getCodeCellLanguage(model: NotebookModel): string {
        return model.viewType === NOTEBOOK_VIEW_TYPE ? resolveNotebookCodeLanguage(model) : super.getCodeCellLanguage(model);
    }
}

export default new ContainerModule(
    (bind: interfaces.Bind, unbind: interfaces.Unbind, isBound: interfaces.IsBound, rebind: interfaces.Rebind) => {
        bindNukeNotebookPreferences(bind);
        bind(NotebookRpcClient).toSelf().inSingletonScope();
        bind<NukeNotebookBackendServiceInterface>(NukeNotebookBackendService)
            .toDynamicValue((ctx) => {
                const connectionProvider = ctx.container.get(WebSocketConnectionProvider);
                const rpcClient = ctx.container.get(NotebookRpcClient);
                const proxy = connectionProvider.createProxy<NukeNotebookBackendServiceInterface>(NUKE_NOTEBOOK_BACKEND_PATH, rpcClient);
                rpcClient.setBackend(proxy);
                return proxy;
            })
            .inSingletonScope();
        bind(NotebookSessionService).toSelf().inSingletonScope();
        bind(NotebookKernelController).toSelf().inSingletonScope();
        bind(NotebookWorkbenchRegistry).toSelf().inSingletonScope();
        bind(NotebookMarkdownImageService).toSelf().inSingletonScope();

        rebind(NotebookService).to(NukeNotebookService).inSingletonScope();
        // Use the guarded save path only for standard notebook models.
        rebind(NotebookModelFactory).toFactory((ctx) => (props: NotebookModelProps) => {
            const child = createNotebookModelContainer(ctx.container, props);
            if (props.viewType === NOTEBOOK_VIEW_TYPE) {
                child.rebind(NotebookModel).to(SafeNotebookModel);
            }
            return child.get(NotebookModel);
        });
        rebind(SaveableService).to(NotebookSaveableService).inSingletonScope();

        // Read the interface preference once per notebook editor creation. A
        // preference change applies the next time a notebook is opened and
        // never recreates a dirty or open model. Preference read failures fall
        // back to the stock Classic interface.
        rebind(NotebookEditorWidgetContainerFactory).toFactory((ctx) => (props: NotebookEditorProps) => {
            let mode = resolveNotebookInterfaceMode(undefined);
            try {
                const preferences = ctx.container.get(NukeNotebookPreferences) as Record<string, unknown>;
                mode = resolveNotebookInterfaceMode(preferences[NOTEBOOK_INTERFACE_PREFERENCE]);
            } catch {
                mode = 'classic';
            }
            return createNukeNotebookEditorWidget(ctx.container, props, mode);
        });

        bind(NotebookEnvironmentDeletionParticipant).toSelf().inSingletonScope();
        bind(FrontendApplicationContribution)
            .toDynamicValue((ctx) => {
                ctx.container.get(NotebookKernelController);
                return {
                    onStart: () => {
                        ctx.container.get(NotebookEnvironmentDeletionParticipant);
                    }
                };
            })
            .inSingletonScope();

        bind(NotebookCreationService).toSelf().inSingletonScope();
        bind(NukeNotebookCommandContribution).toSelf().inSingletonScope();
        bind(CommandContribution).toService(NukeNotebookCommandContribution);
        bind(MenuContribution).toService(NukeNotebookCommandContribution);
        bind(NotebookCreationCommandOwner).toSelf().inSingletonScope();
        bind(FrontendApplicationContribution).toService(NotebookCreationCommandOwner);
        bind(NotebookKernelCommandOwner).toSelf().inSingletonScope();
        bind(FrontendApplicationContribution).toService(NotebookKernelCommandOwner);
        bind(NukeNotebookToolsContribution).toSelf().inSingletonScope();
        bind(NukeToolsContribution).toService(NukeNotebookToolsContribution);

        // Results, pins, verified artifacts and analysis recipes.
        bind(NotebookResultsService).toSelf().inSingletonScope();
        bind(NotebookArtifactService).toSelf().inSingletonScope();
        bind(NotebookResultsClipboard).toSelf().inSingletonScope();
        bind(NotebookResultsCommandContribution).toSelf().inSingletonScope();
        bind(CommandContribution).toService(NotebookResultsCommandContribution);
        bind(NotebookResultsWidget).toSelf();
        bind(WidgetFactory)
            .toDynamicValue((ctx) => ({
                id: NotebookResultsWidget.ID,
                createWidget: () => ctx.container.get(NotebookResultsWidget)
            }))
            .inSingletonScope();
        bindViewContribution(bind, NotebookResultsViewContribution);
        bind(NotebookOutlineWidget).toSelf();
        bind(WidgetFactory)
            .toDynamicValue((ctx) => ({
                id: NotebookOutlineWidget.ID,
                createWidget: () => ctx.container.get(NotebookOutlineWidget)
            }))
            .inSingletonScope();
        bind(NotebookAnalysisReviewDialogAdapter).toSelf().inSingletonScope();
        bind(NotebookAnalysisReviewDialog).toService(NotebookAnalysisReviewDialogAdapter);
        bind(FrontendApplicationContribution).toService(NotebookAnalysisReviewDialogAdapter);
        bind(NotebookAnalysisService).toSelf().inSingletonScope();
        bind(NotebookAnalysisCommandContribution).toSelf().inSingletonScope();
        bind(CommandContribution).toService(NotebookAnalysisCommandContribution);
        bind(NotebookPromptActionContribution).toSelf().inSingletonScope();
        bind(NukePromptActionContribution).toService(NotebookPromptActionContribution);
    }
);
