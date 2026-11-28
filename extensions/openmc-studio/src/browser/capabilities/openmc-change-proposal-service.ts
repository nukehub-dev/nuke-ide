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
 * OpenMC Change Proposal Service
 *
 * In-memory store for previewed OpenMC model edits. Every proposal is scoped
 * to one domain (settings, materials, tallies, project metadata, geometry,
 * DAGMC, or sources) and pins the scoped snapshots the preview was built from,
 * so apply capabilities can reject stale or cross-domain proposals. A proposal
 * also records whether it came from a scoped edit or a validation/run-log
 * finding fix. Snapshots are deep-cloned on create and on read, proposals
 * expire after ten minutes, and the store keeps at most twenty, so a long
 * agent conversation cannot accumulate stale state.
 *
 * @module openmc-studio/browser/capabilities
 */

import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { NukeChange } from 'nuke-core/lib/common/nuke-capability-protocol';

/** Maximum number of proposals kept in memory. */
export const OPENMC_CHANGE_PROPOSAL_LIMIT = 20;

/** Proposal lifetime in milliseconds. */
export const OPENMC_CHANGE_PROPOSAL_TTL_MS = 10 * 60 * 1000;

/** Longest finding text stored with a proposal. */
export const OPENMC_FINDING_TEXT_LIMIT = 500;

/** Longest finding code, category, or path stored with a proposal. */
export const OPENMC_FINDING_KEY_LIMIT = 160;

/** Domain that owns a previewed change. */
export type OpenMCChangeScope = 'settings' | 'materials' | 'tallies' | 'project' | 'dagmc' | 'geometry' | 'sources';

/** Origin of a stored proposal: a scoped edit or a finding fix. */
export type OpenMCChangeProposalKind = 'scoped-change' | 'finding-fix';

/** Bounded finding snapshot kept with a finding-fix proposal. */
export interface OpenMCFindingSnapshot {
    readonly code?: string;
    readonly severity?: 'error' | 'warning' | 'info';
    readonly category: string;
    readonly message: string;
    readonly path?: string;
    readonly suggestion?: string;
}

/** Compact validation counts captured before and after a finding fix. */
export interface OpenMCValidationCounts {
    readonly valid: boolean;
    readonly errors: number;
    readonly warnings: number;
    readonly info: number;
}

/** Provenance shown beside a previewed finding fix. */
export interface OpenMCFindingFixProvenance {
    readonly source: 'validation' | 'run-log';
    readonly projectPath?: string;
    readonly scope: OpenMCChangeScope;
    readonly matchedIssue?: OpenMCFindingSnapshot;
    readonly matchedBy?: 'code' | 'path' | 'message';
    readonly validationBefore: OpenMCValidationCounts;
    readonly validationAfter: OpenMCValidationCounts;
}

/** A previewed change awaiting apply. */
export interface OpenMCChangeProposal {
    readonly id: string;
    readonly kind: OpenMCChangeProposalKind;
    readonly scope: OpenMCChangeScope;
    readonly summary: string;
    readonly changes: readonly NukeChange[];
    /** Scoped snapshot before the change (settings object, materials array, ...). */
    readonly before: unknown;
    /** Scoped snapshot after the change. */
    readonly after: unknown;
    /** Finding that motivated a finding-fix proposal. */
    readonly finding?: OpenMCFindingSnapshot;
    /** Preview provenance for a finding fix. */
    readonly provenance?: OpenMCFindingFixProvenance;
    readonly createdAt: number;
}

/** The payload stored when a preview creates a proposal. */
export interface OpenMCChangeProposalInput {
    readonly kind?: OpenMCChangeProposalKind;
    readonly scope: OpenMCChangeScope;
    readonly summary: string;
    readonly changes: readonly NukeChange[];
    readonly before: unknown;
    readonly after: unknown;
    readonly finding?: OpenMCFindingSnapshot;
    readonly provenance?: OpenMCFindingFixProvenance;
}

/** Display label for a scope in cross-domain rejection messages. */
const SCOPE_LABELS: Record<OpenMCChangeScope, string> = {
    settings: 'settings',
    materials: 'materials',
    tallies: 'tallies',
    project: 'project metadata',
    dagmc: 'DAGMC geometry',
    geometry: 'CSG geometry',
    sources: 'sources'
};

/**
 * Deep-clone a JSON-compatible value so stored snapshots stay detached.
 *
 * @param value - Value to clone; `undefined` is returned as-is.
 * @returns A detached copy.
 */
export function clone<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** Trim and cap one optional finding string. */
function boundText(value: string | undefined, limit: number): string | undefined {
    const trimmed = value?.trim();
    if (!trimmed) {
        return undefined;
    }
    return trimmed.length > limit ? `${trimmed.slice(0, limit - 3)}...` : trimmed;
}

/**
 * Bound a finding snapshot so a proposal never carries an unbounded log line
 * or message.
 *
 * @param finding - Finding to bound.
 * @returns A detached, bounded snapshot.
 */
export function boundFindingSnapshot(finding: OpenMCFindingSnapshot): OpenMCFindingSnapshot {
    const code = boundText(finding.code, OPENMC_FINDING_KEY_LIMIT);
    const path = boundText(finding.path, OPENMC_FINDING_KEY_LIMIT);
    const suggestion = boundText(finding.suggestion, OPENMC_FINDING_TEXT_LIMIT);
    return {
        ...(code ? { code } : {}),
        ...(finding.severity !== undefined ? { severity: finding.severity } : {}),
        category: boundText(finding.category, OPENMC_FINDING_KEY_LIMIT) ?? 'general',
        message: boundText(finding.message, OPENMC_FINDING_TEXT_LIMIT) ?? '',
        ...(path ? { path } : {}),
        ...(suggestion ? { suggestion } : {})
    };
}

/** Bound the finding echo and matched issue inside provenance. */
function boundProvenance(provenance: OpenMCFindingFixProvenance): OpenMCFindingFixProvenance {
    return {
        ...provenance,
        ...(provenance.matchedIssue !== undefined ? { matchedIssue: boundFindingSnapshot(provenance.matchedIssue) } : {})
    };
}

/**
 * Check that a proposal belongs to the expected domain.
 *
 * @param proposal - Proposal being applied.
 * @param scope - Domain the apply capability owns.
 * @returns `undefined` when the scopes match, otherwise a message naming both.
 */
export function scopeError(proposal: Pick<OpenMCChangeProposal, 'id' | 'scope'>, scope: OpenMCChangeScope): string | undefined {
    if (proposal.scope === scope) {
        return undefined;
    }
    return `Proposal ${proposal.id} is for ${SCOPE_LABELS[proposal.scope]}, not ${SCOPE_LABELS[scope]}.`;
}

/** In-memory proposal store with a fixed capacity and TTL. */
@injectable()
export class OpenMCChangeProposalService {
    protected readonly proposals = new Map<string, OpenMCChangeProposal>();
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
    create(input: OpenMCChangeProposalInput): OpenMCChangeProposal {
        this.prune();
        while (this.proposals.size >= OPENMC_CHANGE_PROPOSAL_LIMIT) {
            const oldest = this.proposals.keys().next().value as string | undefined;
            if (oldest === undefined) {
                break;
            }
            this.proposals.delete(oldest);
        }
        const finding = input.finding !== undefined ? boundFindingSnapshot(clone(input.finding)) : undefined;
        const proposal: OpenMCChangeProposal = {
            id: this.createId(),
            kind: input.kind ?? 'scoped-change',
            scope: input.scope,
            summary: input.summary,
            changes: clone(input.changes),
            before: clone(input.before),
            after: clone(input.after),
            ...(finding !== undefined ? { finding } : {}),
            ...(input.provenance !== undefined ? { provenance: boundProvenance({ ...clone(input.provenance), scope: input.scope }) } : {}),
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
    get(id: string): OpenMCChangeProposal | undefined {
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
    all(): readonly OpenMCChangeProposal[] {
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
        let removed = false;
        for (const [id, proposal] of this.proposals) {
            if (this.isExpired(proposal)) {
                this.proposals.delete(id);
                removed = true;
            }
        }
        if (removed) {
            this.onDidChangeEmitter.fire();
        }
    }

    /** True when the proposal reached the TTL. */
    protected isExpired(proposal: OpenMCChangeProposal): boolean {
        return this.now() - proposal.createdAt >= OPENMC_CHANGE_PROPOSAL_TTL_MS;
    }

    /** Dispose the change emitter. */
    dispose(): void {
        this.onDidChangeEmitter.dispose();
    }
}
