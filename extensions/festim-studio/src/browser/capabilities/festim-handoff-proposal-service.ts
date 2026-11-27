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
 * In-memory store for previewed OpenMC handoff plans.
 *
 * A handoff apply writes files and replaces sources/temperature, so it must
 * prove that the preview belongs to the current case. The stored plan pins the
 * case snapshot and the exact request the preview used; apply rejects a stale
 * snapshot or an expired plan. Plans stay detached copies with a fixed
 * capacity and TTL.
 *
 * @module festim-studio/browser/capabilities
 */

import { injectable } from '@theia/core/shared/inversify';
import type { FestimState } from '../../common/festim-state-schema';
import type { OpenMcHandoffPreviewRequest, OpenMcHandoffPreviewResult } from '../../common/festim-protocol';
import { clone } from './festim-change-proposal-service';

/** Maximum number of handoff plans kept in memory. */
export const FESTIM_HANDOFF_PROPOSAL_LIMIT = 10;

/** Handoff plan lifetime in milliseconds. */
export const FESTIM_HANDOFF_PROPOSAL_TTL_MS = 10 * 60 * 1000;

/** A previewed OpenMC handoff plan awaiting apply. */
export interface FestimHandoffProposal {
    readonly id: string;
    /** Exact request the preview used, including the case snapshot. */
    readonly request: OpenMcHandoffPreviewRequest;
    /** Case state the preview was built from (stale-check anchor). */
    readonly state: FestimState;
    /** The backend preview result (findings, descriptors, patch). */
    readonly preview: OpenMcHandoffPreviewResult;
    /** Working directory supplied at preview time, when any. */
    readonly workingDirectory?: string;
    readonly createdAt: number;
}

/** In-memory handoff proposal store with a fixed capacity and TTL. */
@injectable()
export class FestimHandoffProposalService {
    protected readonly proposals = new Map<string, FestimHandoffProposal>();

    /** Current time; overridden by tests for deterministic TTL checks. */
    protected now(): number {
        return Date.now();
    }

    /** Opaque proposal id. */
    protected createId(): string {
        return globalThis.crypto.randomUUID();
    }

    /** Store a previewed plan, pruning expired and oldest entries. */
    create(input: Omit<FestimHandoffProposal, 'id' | 'createdAt'>): FestimHandoffProposal {
        this.prune();
        while (this.proposals.size >= FESTIM_HANDOFF_PROPOSAL_LIMIT) {
            const oldest = this.proposals.keys().next().value as string | undefined;
            if (oldest === undefined) {
                break;
            }
            this.proposals.delete(oldest);
        }
        const proposal: FestimHandoffProposal = {
            id: this.createId(),
            request: clone(input.request),
            state: clone(input.state),
            preview: clone(input.preview),
            ...(input.workingDirectory !== undefined ? { workingDirectory: input.workingDirectory } : {}),
            createdAt: this.now()
        };
        this.proposals.set(proposal.id, proposal);
        return clone(proposal);
    }

    /** Read a live plan as a detached copy; expired plans are removed. */
    get(id: string): FestimHandoffProposal | undefined {
        const proposal = this.proposals.get(id);
        if (!proposal) {
            return undefined;
        }
        if (this.isExpired(proposal)) {
            this.proposals.delete(id);
            return undefined;
        }
        return clone(proposal);
    }

    /** Remove a plan. */
    remove(id: string): boolean {
        return this.proposals.delete(id);
    }

    /** Remove every expired plan. */
    protected prune(): void {
        for (const [id, proposal] of this.proposals) {
            if (this.isExpired(proposal)) {
                this.proposals.delete(id);
            }
        }
    }

    /** True when the plan reached the TTL. */
    protected isExpired(proposal: FestimHandoffProposal): boolean {
        return this.now() - proposal.createdAt >= FESTIM_HANDOFF_PROPOSAL_TTL_MS;
    }
}
