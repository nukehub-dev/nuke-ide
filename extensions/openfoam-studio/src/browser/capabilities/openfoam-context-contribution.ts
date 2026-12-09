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
 * OpenFOAM capability context contribution.
 *
 * Publishes `activeExtension: 'openfoam-studio'` and the saved project
 * document only while the dashboard is shown. The neutral tab, run, and
 * validation fields come from the bounded UI context, so OpenFOAM prompt
 * actions disappear instead of pointing at a closed dashboard. State, path,
 * dirty, and UI changes all forward as `onDidChangeContext`.
 *
 * @module openfoam-studio/browser/capabilities
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Disposable, DisposableGroup } from '@theia/core/lib/common/disposable';
import { Event } from '@theia/core/lib/common/event';
import type {
    NukeCapabilityContext,
    NukeCapabilityContextContribution,
    NukeContextActiveDocument
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { OpenFOAMStateManager } from '../openfoam-state-manager';
import { OpenFOAMUiContextService } from './openfoam-ui-context-service';

/** Active OpenFOAM document kind used by the neutral context contract. */
export const OPENFOAM_CONTEXT_DOCUMENT_KIND = 'nuke-openfoam';

/**
 * Contribute the active OpenFOAM project and bounded dashboard UI context.
 *
 * A closed dashboard yields `{}` so no action is advertised against a surface
 * the user cannot see. An unsaved project omits `activeDocument` because the
 * neutral shape requires a path.
 */
@injectable()
export class OpenFOAMContextContribution implements NukeCapabilityContextContribution {
    readonly onDidChangeContext: Event<void>;

    constructor(
        @inject(OpenFOAMStateManager) protected readonly stateManager: OpenFOAMStateManager,
        @inject(OpenFOAMUiContextService) protected readonly uiContext: OpenFOAMUiContextService
    ) {
        this.onDidChangeContext = (listener, thisArgs, disposables) => {
            const subscriptions: Disposable[] = [];
            subscriptions.push(this.uiContext.onDidChange(() => listener(undefined), thisArgs));
            subscriptions.push(this.stateManager.onStateChange(() => listener(undefined), thisArgs));
            subscriptions.push(this.stateManager.onProjectPathChange(() => listener(undefined), thisArgs));
            subscriptions.push(this.stateManager.onDirtyChange(() => listener(undefined), thisArgs));
            const combined: Disposable = {
                dispose: () => {
                    for (const disposable of subscriptions) {
                        disposable.dispose();
                    }
                }
            };
            if (DisposableGroup.canPush(disposables)) {
                disposables.push(combined);
            } else if (DisposableGroup.canAdd(disposables)) {
                disposables.add(combined);
            }
            return combined;
        };
    }

    getContext(): Partial<NukeCapabilityContext> {
        const snapshot = this.uiContext.getSnapshot();
        if (!snapshot.dashboardVisible) {
            return {};
        }
        const projectPath = this.stateManager.projectPath?.trim();
        const hasProjectPath = projectPath !== undefined && projectPath.length > 0;
        const activeDocument: NukeContextActiveDocument | undefined = hasProjectPath
            ? {
                  kind: OPENFOAM_CONTEXT_DOCUMENT_KIND,
                  path: projectPath,
                  dirty: this.stateManager.dirty
              }
            : undefined;
        return {
            activeExtension: 'openfoam-studio',
            ...(activeDocument !== undefined ? { activeDocument } : {}),
            ...(snapshot.activeTab !== undefined ? { activeTab: snapshot.activeTab } : {}),
            ...(snapshot.runState !== undefined ? { runState: snapshot.runState } : {}),
            ...(snapshot.validationSummary !== undefined ? { validationSummary: snapshot.validationSummary } : {})
        };
    }
}
