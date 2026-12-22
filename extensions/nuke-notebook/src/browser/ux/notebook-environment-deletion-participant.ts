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
 * Notebook deletion-impact consumer for Core environment deletion.
 *
 * Reports active notebook sessions using the environment being deleted so
 * Core can explain the affected notebooks and require explicit confirmation.
 * This participant never stops sessions or processes itself.
 *
 * @module nuke-notebook/browser/ux
 */

import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection } from '@theia/core/lib/common';
import type { NukeEnvironment } from 'nuke-core/lib/common/nuke-core-protocol';
import { NukeEnvironmentDeletionRegistry } from 'nuke-core/lib/browser/services';
import type { EnvironmentDeletionImpact, NukeEnvironmentDeletionParticipant } from 'nuke-core/lib/browser/services';
import { NotebookSessionService, type NotebookSessionSummary } from '../notebook-session-service';

export const NOTEBOOK_DELETION_PARTICIPANT_ID = 'nuke-notebook';

function normalizePath(value: string | undefined): string {
    return (value ?? '').trim().replace(/[\\/]+$/, '');
}

function displayPathMentions(display: string | undefined, env: NukeEnvironment): boolean {
    if (!display) {
        return false;
    }
    for (const candidate of [env.envPath, env.pythonPath]) {
        const normalized = normalizePath(candidate);
        if (normalized && display.includes(normalized)) {
            return true;
        }
    }
    return false;
}

/** Match one live notebook session to a Core environment without exposing target paths. */
export function notebookSessionUsesEnvironment(summary: NotebookSessionSummary, environment: NukeEnvironment): boolean {
    if (!summary || !environment) {
        return false;
    }
    if (summary.targetDisplayName && summary.targetDisplayName === environment.name) {
        return true;
    }
    if (displayPathMentions(summary.interpreterDisplay, environment)) {
        return true;
    }
    const targetDisplay = summary.targetDisplayName ?? '';
    if (targetDisplay && (targetDisplay.includes(environment.name) || environment.name.includes(targetDisplay))) {
        return true;
    }
    return false;
}

@injectable()
export class NotebookEnvironmentDeletionParticipant implements NukeEnvironmentDeletionParticipant, Disposable {
    readonly id = NOTEBOOK_DELETION_PARTICIPANT_ID;

    @inject(NotebookSessionService)
    protected readonly session: NotebookSessionService;

    @inject(NukeEnvironmentDeletionRegistry)
    protected readonly registry: NukeEnvironmentDeletionRegistry;

    private readonly disposables = new DisposableCollection();

    @postConstruct()
    protected init(): void {
        this.disposables.push(this.registry.register(this));
    }

    async getDeletionImpacts(environment: NukeEnvironment): Promise<EnvironmentDeletionImpact | undefined> {
        const sessions = this.session.listSessions().filter((summary) => notebookSessionUsesEnvironment(summary, environment));
        if (sessions.length === 0) {
            return undefined;
        }
        const names = [...new Set(sessions.map((summary) => summary.notebookName))];
        const shown = names.slice(0, 8);
        const detail = shown.join(', ') + (names.length > shown.length ? `, +${names.length - shown.length} more` : '');
        return {
            participantId: this.id,
            summary: `${sessions.length} active notebook session${sessions.length === 1 ? '' : 's'} will lose this Python environment`,
            detail
        };
    }

    dispose(): void {
        this.disposables.dispose();
    }
}
