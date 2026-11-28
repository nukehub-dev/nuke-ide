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
 * FESTIM capability context contribution.
 *
 * Publishes the active `.nuke-festim` case path to the capability context so
 * consumers can resolve the loaded case without importing this extension. The
 * state manager's project path is the source of truth when it is set; the
 * in-memory active-case holder covers unsaved states. Both change signals
 * forward as `onDidChangeContext` so consumers refresh when either changes.
 *
 * @module festim-studio/browser/capabilities
 */

import { injectable, inject, optional } from '@theia/core/shared/inversify';
import { Disposable, DisposableGroup } from '@theia/core/lib/common/disposable';
import { Event } from '@theia/core/lib/common/event';
import type {
    NukeCapabilityContext,
    NukeCapabilityContextContribution,
    NukeContextActiveDocument
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { FestimActiveCase } from './festim-capabilities';
import { FestimStateManager } from '../festim-state-manager';
import { FestimUiContextService } from './festim-ui-context-service';

/** Capability context slice owned by this extension. */
export interface FestimCapabilityContext {
    /** Absolute path of the active `.nuke-festim` project, when one is loaded. */
    readonly activeFestimCase?: string;
}

/** Active FESTIM document kind used by the neutral context contract. */
export const FESTIM_CONTEXT_DOCUMENT_KIND = 'nuke-festim';

/**
 * Contribute the active FESTIM case and bounded dashboard UI context.
 *
 * `activeFestimCase` / `hasFestimCase` stay for existing capability
 * preconditions and action scopes. The neutral UI fields add the active tab,
 * focused state path, bounded selection, run state, and validation counts so
 * chat can see where the user is without re-reading the case. `activeDocument`
 * is published only for a saved project because the neutral shape requires a
 * path; an unsaved project still reports `hasFestimCase: true`.
 */
@injectable()
export class FestimContextContribution implements NukeCapabilityContextContribution {
    readonly onDidChangeContext: Event<void>;

    constructor(
        @inject(FestimActiveCase) protected readonly activeCase: FestimActiveCase,
        @inject(FestimUiContextService) protected readonly uiContext: FestimUiContextService,
        @inject(FestimStateManager) @optional() protected readonly stateManager?: FestimStateManager
    ) {
        this.onDidChangeContext = (listener, thisArgs, disposables) => {
            const subscriptions: Disposable[] = [];
            subscriptions.push(this.activeCase.onDidChange(() => listener(undefined), thisArgs));
            subscriptions.push(this.uiContext.onDidChange(() => listener(undefined), thisArgs));
            if (this.stateManager !== undefined) {
                subscriptions.push(this.stateManager.onProjectPathChange(() => listener(undefined), thisArgs));
                subscriptions.push(this.stateManager.onDirtyChange(() => listener(undefined), thisArgs));
            }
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

    getContext(): Partial<NukeCapabilityContext> & FestimCapabilityContext {
        const projectPath = this.stateManager?.projectPath ?? this.activeCase.activeCasePath;
        const hasProject = this.stateManager?.hasProject ?? projectPath !== undefined;
        const activeDocument: NukeContextActiveDocument | undefined =
            projectPath !== undefined
                ? {
                      kind: FESTIM_CONTEXT_DOCUMENT_KIND,
                      path: projectPath,
                      dirty: this.stateManager?.isDirty ?? false
                  }
                : undefined;
        const snapshot = this.uiContext.getSnapshot();
        return {
            activeExtension: 'festim-studio',
            ...(projectPath !== undefined ? { activeFestimCase: projectPath } : {}),
            hasFestimCase: hasProject,
            ...(activeDocument !== undefined ? { activeDocument } : {}),
            ...snapshot
        };
    }
}
