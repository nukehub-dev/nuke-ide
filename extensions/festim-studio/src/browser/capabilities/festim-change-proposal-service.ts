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
 * FESTIM Change Proposal Service
 *
 * In-memory store for previewed FESTIM model edits. Every proposal is scoped
 * to one domain (materials, species, boundary conditions, settings, mesh,
 * enclosures, sources, initial conditions, temperature, heat/coupled problems,
 * drift terms, interfaces, manifolds, or exports) and pins the scoped
 * snapshots the preview was built from, so apply capabilities can reject
 * stale or cross-domain proposals. Snapshots are deep-cloned on create and on
 * read, proposals expire after ten minutes, and the store keeps at most
 * twenty, so a long agent conversation cannot accumulate stale state.
 *
 * @module festim-studio/browser/capabilities
 */

import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { NukeChange } from 'nuke-core/lib/common/nuke-capability-protocol';

/** Maximum number of proposals kept in memory. */
export const FESTIM_CHANGE_PROPOSAL_LIMIT = 20;

/** Proposal lifetime in milliseconds. */
export const FESTIM_CHANGE_PROPOSAL_TTL_MS = 10 * 60 * 1000;

/** Domain that owns a previewed change. */
export type FestimChangeScope =
    | 'materials'
    | 'species'
    | 'boundaryConditions'
    | 'settings'
    | 'mesh'
    | 'enclosures'
    | 'sources'
    | 'initialConditions'
    | 'temperature'
    | 'heatProblem'
    | 'coupledProblem'
    | 'driftTerms'
    | 'interfaces'
    | 'manifolds'
    | 'exports';

/** Authoring scopes added after the original six, served by the generic scoped-change pair. */
export const FESTIM_SCOPED_CHANGE_SCOPES: readonly FestimChangeScope[] = [
    'sources',
    'initialConditions',
    'temperature',
    'heatProblem',
    'coupledProblem',
    'driftTerms',
    'interfaces',
    'manifolds',
    'exports'
];

/** Whether a scope is served by the generic scoped-change preview/apply pair. */
export function isFestimScopedChangeScope(scope: unknown): scope is FestimChangeScope {
    return typeof scope === 'string' && (FESTIM_SCOPED_CHANGE_SCOPES as readonly string[]).includes(scope);
}

/** Origin of a stored proposal: a scoped edit or a validation-finding fix. */
export type FestimChangeProposalKind = 'scoped-change' | 'finding-fix';

/** Structural finding snapshot kept with a finding-fix proposal. */
export interface FestimFindingSnapshot {
    readonly code?: string;
    readonly path?: string;
    readonly message?: string;
    readonly category: string;
    readonly suggestion?: string;
    readonly severity?: 'error' | 'warning' | 'info';
}

/** Compact validation counts captured before and after a finding fix. */
export interface FestimValidationCounts {
    readonly valid: boolean;
    readonly errors: number;
    readonly warnings: number;
    readonly info: number;
}

/** Provenance shown beside a previewed finding fix. */
export interface FestimFindingFixProvenance {
    readonly source: 'active-case';
    readonly casePath: string;
    readonly candidate: 'model-edits' | 'existing-preview';
    readonly scope: FestimChangeScope;
    readonly finding: FestimFindingSnapshot;
    readonly matchedValidationIssue: boolean;
    readonly validationBefore: FestimValidationCounts;
    readonly validationAfter: FestimValidationCounts;
}

/** A previewed change awaiting apply. */
export interface FestimChangeProposal {
    readonly id: string;
    readonly kind: FestimChangeProposalKind;
    readonly scope: FestimChangeScope;
    readonly summary: string;
    readonly changes: readonly NukeChange[];
    /** Scoped snapshot before the change (materials array, settings object, ...). */
    readonly before: unknown;
    /** Scoped snapshot after the change. */
    readonly after: unknown;
    /** Finding that motivated a finding-fix proposal. */
    readonly finding?: FestimFindingSnapshot;
    /** Preview provenance for a finding fix. */
    readonly provenance?: FestimFindingFixProvenance;
    readonly createdAt: number;
}

/** The payload stored when a preview creates a proposal. */
export interface FestimChangeProposalInput {
    readonly kind?: FestimChangeProposalKind;
    readonly scope: FestimChangeScope;
    readonly summary: string;
    readonly changes: readonly NukeChange[];
    readonly before: unknown;
    readonly after: unknown;
    readonly finding?: FestimFindingSnapshot;
    readonly provenance?: FestimFindingFixProvenance;
}

/** Display label for a scope in cross-domain rejection messages. */
const SCOPE_LABELS: Record<FestimChangeScope, string> = {
    materials: 'materials',
    species: 'species',
    boundaryConditions: 'boundary conditions',
    settings: 'settings',
    mesh: 'mesh',
    enclosures: 'enclosures',
    sources: 'sources',
    initialConditions: 'initial conditions',
    temperature: 'temperature',
    heatProblem: 'the heat problem',
    coupledProblem: 'the coupled problem',
    driftTerms: 'drift terms',
    interfaces: 'interfaces',
    manifolds: 'manifolds',
    exports: 'exports'
};

/**
 * Human-readable label for one authoring scope.
 *
 * @param scope - Authoring scope.
 * @returns The label used in messages and review cards.
 */
export function festimScopeLabel(scope: FestimChangeScope): string {
    return SCOPE_LABELS[scope];
}

/**
 * Deep-clone a JSON-compatible value so stored snapshots stay detached.
 *
 * @param value - Value to clone; `undefined` is returned as-is.
 * @returns A detached copy.
 */
export function clone<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/**
 * Check that a proposal belongs to the expected domain.
 *
 * @param proposal - Proposal being applied.
 * @param scope - Domain the apply capability owns.
 * @returns `undefined` when the scopes match, otherwise a message naming both.
 */
export function scopeError(proposal: Pick<FestimChangeProposal, 'id' | 'scope'>, scope: FestimChangeScope): string | undefined {
    if (proposal.scope === scope) {
        return undefined;
    }
    return `Proposal ${proposal.id} is for ${SCOPE_LABELS[proposal.scope]}, not ${SCOPE_LABELS[scope]}.`;
}

/** In-memory proposal store with a fixed capacity and TTL. */
@injectable()
export class FestimChangeProposalService {
    protected readonly proposals = new Map<string, FestimChangeProposal>();
    protected readonly onDidChangeEmitter = new Emitter<void>();

    /** Fires after a proposal is created, removed, or expires. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    /** Current time; overridden by tests for deterministic TTL checks. */
    protected now(): number {
        return Date.now();
    }

    /** Opaque proposal id. */
    protected createId(): string {
        return globalThis.crypto.randomUUID();
    }

    /**
     * Store a proposal, pruning expired entries and the oldest entry when the
     * store is full. Snapshots are cloned so later caller mutations do not
     * change the stored proposal.
     *
     * @param input - Scope, preview summary, diff, and before/after snapshots.
     * @returns A detached copy of the stored proposal.
     */
    create(input: FestimChangeProposalInput): FestimChangeProposal {
        this.prune();
        while (this.proposals.size >= FESTIM_CHANGE_PROPOSAL_LIMIT) {
            const oldest = this.proposals.keys().next().value as string | undefined;
            if (oldest === undefined) {
                break;
            }
            this.proposals.delete(oldest);
        }
        const proposal: FestimChangeProposal = {
            id: this.createId(),
            kind: input.kind ?? 'scoped-change',
            scope: input.scope,
            summary: input.summary,
            changes: clone(input.changes),
            before: clone(input.before),
            after: clone(input.after),
            ...(input.finding !== undefined ? { finding: clone(input.finding) } : {}),
            ...(input.provenance !== undefined ? { provenance: clone(input.provenance) } : {}),
            createdAt: this.now()
        };
        this.proposals.set(proposal.id, proposal);
        this.onDidChangeEmitter.fire();
        return clone(proposal);
    }

    /**
     * Read a live proposal. Expired proposals are removed before returning and
     * the result is a detached copy.
     *
     * @param id - Proposal id.
     * @returns The proposal, or `undefined` when missing or expired.
     */
    get(id: string): FestimChangeProposal | undefined {
        const proposal = this.proposals.get(id);
        if (!proposal) {
            return undefined;
        }
        if (this.isExpired(proposal)) {
            this.proposals.delete(id);
            this.onDidChangeEmitter.fire();
            return undefined;
        }
        return clone(proposal);
    }

    /** All live proposals, newest first, as detached copies. */
    all(): readonly FestimChangeProposal[] {
        this.prune();
        return [...this.proposals.values()].reverse().map((proposal) => clone(proposal));
    }

    /**
     * Whether a live proposal exists for the id. Expired proposals are removed.
     *
     * @param id - Proposal id.
     * @returns Whether the proposal exists and has not expired.
     */
    has(id: string): boolean {
        const proposal = this.proposals.get(id);
        if (!proposal) {
            return false;
        }
        if (this.isExpired(proposal)) {
            this.proposals.delete(id);
            this.onDidChangeEmitter.fire();
            return false;
        }
        return true;
    }

    /**
     * Remove a proposal.
     *
     * @param id - Proposal id.
     * @returns Whether a proposal was removed.
     */
    remove(id: string): boolean {
        const removed = this.proposals.delete(id);
        if (removed) {
            this.onDidChangeEmitter.fire();
        }
        return removed;
    }

    /** Remove every expired proposal. */
    protected prune(): void {
        for (const [id, proposal] of this.proposals) {
            if (this.isExpired(proposal)) {
                this.proposals.delete(id);
            }
        }
    }

    /** True when the proposal reached the TTL. */
    protected isExpired(proposal: FestimChangeProposal): boolean {
        return this.now() - proposal.createdAt >= FESTIM_CHANGE_PROPOSAL_TTL_MS;
    }

    /** Dispose the change emitter. */
    dispose(): void {
        this.onDidChangeEmitter.dispose();
    }
}
