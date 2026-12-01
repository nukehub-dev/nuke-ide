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
// 3. Neither the name of the copyright holder nor the names of its
//    contributors may be used to endorse or promote products derived from
//    this software without specific prior written permission.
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
 * In-session applied-change history for FESTIM AI fixes.
 *
 * This store is deliberately dependency-free so both the capability
 * contribution and the Results review service can record applies without a
 * container cycle. Undo tokens are runtime-only and are never persisted.
 *
 * @module festim-studio/browser/capabilities
 */

import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';

/** Maximum number of recent applied changes kept in memory. */
export const FESTIM_AI_RECENT_CHANGE_LIMIT = 10;

/** One finding fix applied in this IDE session. */
export interface FestimRecentAiChange {
    /** Opaque undo token; never persisted. */
    readonly token: string;
    /** Apply title shown to the user. */
    readonly title: string;
    /** Proposal that produced the change, when known. */
    readonly proposalId?: string;
    /** Apply time in epoch milliseconds. */
    readonly appliedAt: number;
}

/** Input for recording one applied finding fix. */
export interface FestimAppliedAiChangeInput {
    /** Opaque undo token. */
    readonly token: string;
    /** Apply title shown to the user. */
    readonly title: string;
    /** Proposal that produced the change, when known. */
    readonly proposalId?: string;
}

/**
 * Session-scoped recent-change list shared by the capability and Results UI.
 * It does not redeem tokens; the undo service owns that responsibility.
 */
@injectable()
export class FestimAiChangeHistory {
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected recentChanges: FestimRecentAiChange[] = [];

    /** Fires when the recent-change list changes. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Applied finding fixes, newest first. */
    getRecentChanges(): readonly FestimRecentAiChange[] {
        return this.recentChanges.map((change) => ({ ...change }));
    }

    /** Record an apply once; duplicate tokens are ignored. */
    record(input: FestimAppliedAiChangeInput): void {
        if (this.recentChanges.some((change) => change.token === input.token)) {
            return;
        }
        this.recentChanges = [
            {
                token: input.token,
                title: input.title,
                ...(input.proposalId !== undefined ? { proposalId: input.proposalId } : {}),
                appliedAt: Date.now()
            },
            ...this.recentChanges
        ].slice(0, FESTIM_AI_RECENT_CHANGE_LIMIT);
        this.onDidChangeEmitter.fire();
    }

    /** Remove one token after an undo or when it becomes stale. */
    remove(token: string): void {
        const next = this.recentChanges.filter((change) => change.token !== token);
        if (next.length === this.recentChanges.length) {
            return;
        }
        this.recentChanges = next;
        this.onDidChangeEmitter.fire();
    }
}
