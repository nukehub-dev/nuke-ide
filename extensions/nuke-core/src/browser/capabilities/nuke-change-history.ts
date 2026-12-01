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
 * Nuke Change History
 *
 * Bounded, in-memory list of changes applied in the current IDE session. It
 * gives cross-extension UI surfaces one recent-change source without importing a
 * domain extension. The history never redeems tokens: {@link NukeUndoService}
 * owns redemption and token lifetime.
 *
 * @module nuke-core/browser/capabilities
 */

import { injectable } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';

/** Maximum number of applied changes kept in memory. */
export const NUKE_APPLIED_CHANGE_LIMIT = 20;

/** One change applied in this IDE session. */
export interface NukeAppliedChange {
    /** Opaque undo token; never persisted. */
    readonly token: string;
    /** Apply title shown to the user. */
    readonly title: string;
    /** Capability domain that owns the change. */
    readonly domain: string;
    /** Plan that produced the change, when the change came from a plan. */
    readonly planId?: string;
    /** Plan step that produced the change, when known. */
    readonly stepId?: string;
    /** Apply time in epoch milliseconds. */
    readonly at: number;
}

/** Input for recording one applied change. */
export interface NukeAppliedChangeInput {
    /** Opaque undo token. */
    readonly token: string;
    /** Apply title shown to the user. */
    readonly title: string;
    /** Capability domain that owns the change. */
    readonly domain: string;
    /** Plan that produced the change, when the change came from a plan. */
    readonly planId?: string;
    /** Plan step that produced the change, when known. */
    readonly stepId?: string;
}

/** DI symbol for the applied-change history. */
export const NukeChangeHistory = Symbol('NukeChangeHistory');

/** Service that stores the bounded recent-change list. It does not redeem tokens. */
export interface NukeChangeHistory {
    /** Record an apply once; duplicate tokens are ignored. */
    record(change: NukeAppliedChangeInput): void;
    /** Applied changes, newest first. */
    list(): readonly NukeAppliedChange[];
    /** Drop every recorded change. */
    clear(): void;
    readonly onDidChange: Event<void>;
}

/** In-memory change history. Entries do not survive an IDE restart. */
@injectable()
export class NukeChangeHistoryImpl implements NukeChangeHistory, Disposable {
    protected readonly onDidChangeEmitter = new Emitter<void>();
    protected changes: NukeAppliedChange[] = [];

    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Record an apply once; duplicate or tokenless entries are ignored. */
    record(change: NukeAppliedChangeInput): void {
        if (!change || typeof change.token !== 'string' || change.token.length === 0) {
            return;
        }
        if (this.changes.some((entry) => entry.token === change.token)) {
            return;
        }
        this.changes = [
            {
                token: change.token,
                title: change.title,
                domain: change.domain,
                ...(change.planId !== undefined ? { planId: change.planId } : {}),
                ...(change.stepId !== undefined ? { stepId: change.stepId } : {}),
                at: Date.now()
            },
            ...this.changes
        ].slice(0, NUKE_APPLIED_CHANGE_LIMIT);
        this.onDidChangeEmitter.fire();
    }

    /** Applied changes, newest first, as copies. */
    list(): readonly NukeAppliedChange[] {
        return this.changes.map((change) => ({ ...change }));
    }

    /** Drop the recorded changes; fires only when the list was not empty. */
    clear(): void {
        if (this.changes.length === 0) {
            return;
        }
        this.changes = [];
        this.onDidChangeEmitter.fire();
    }

    dispose(): void {
        this.changes = [];
        this.onDidChangeEmitter.dispose();
    }
}
