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
 * Document replacement coordination for asynchronous model switches.
 *
 * Tracks replacement request ownership separately from the installed document
 * epoch and the viewport's open generation. Candidate preparation uses the
 * same migration and validation helpers as the document store without
 * installing anything, and accepted/discarded events let recovery observe
 * only completed switch outcomes.
 *
 * @module nuke-cad/browser/document
 */

import { migrateNukeCadDocument, validateNukeCadDocument, type NukeCadDocument, type ValidationIssue } from '../../common/cad-document';
import type { CadDocumentStore } from './cad-document-store';

/** Store surface required by replacement coordination. */
export type DocumentReplacementStore = Pick<
    CadDocumentStore,
    'document' | 'documentEpoch' | 'revision' | 'uri' | 'dirty' | 'replaceDocument'
>;

/**
 * One replacement attempt. `requestId` is allocated from the coordinator's
 * own sequence (distinct from document epoch and viewport open generation);
 * the source identity is rechecked after every asynchronous wait.
 */
export interface DocumentReplacementRequest {
    readonly requestId: string;
    readonly sourceEpoch: number;
    readonly sourceRevision: number;
    readonly sourceUri?: string;
}

/** Reason a replacement attempt was abandoned without installing a document. */
export type DocumentReplacementDiscardReason = 'cancelled' | 'stale' | 'invalid-candidate' | 'save-failed' | 'load-failed' | 'rejected';

/** Switch outcome shared with lifecycle observers on acceptance. */
export type DocumentReplacementOutcome = 'replace' | 'refresh' | 'no-op';

/** Lifecycle events emitted only for the coordinator's active request. */
export type DocumentReplacementEvent =
    | {
          readonly type: 'accepted';
          readonly requestId: string;
          readonly sourceEpoch: number;
          readonly sourceRevision: number;
          readonly sourceUri?: string;
          readonly targetUri?: string;
          readonly outcome: DocumentReplacementOutcome;
      }
    | {
          readonly type: 'discarded';
          readonly requestId: string;
          readonly sourceEpoch: number;
          readonly sourceRevision: number;
          readonly sourceUri?: string;
          readonly targetUri?: string;
          readonly reason: DocumentReplacementDiscardReason;
      };

/** Validated native document candidate without installing it. */
export interface PreparedNativeDocument {
    readonly document: NukeCadDocument;
    readonly json: string;
    readonly migratedFrom?: number;
}

/** Result of {@link prepareNativeDocument}. */
export type PrepareNativeDocumentResult =
    | { readonly ok: true; readonly candidate: PreparedNativeDocument }
    | { readonly ok: false; readonly error: string; readonly issues: ValidationIssue[] };

/** Result of installing a validated candidate through the coordinator. */
export type DocumentReplacementCommitResult =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: 'stale' | 'rejected'; readonly error: string; readonly issues?: ValidationIssue[] };

function formatIssues(issues: readonly ValidationIssue[]): string {
    return issues.map((issue) => `${issue.path || 'document'}: ${issue.message}`).join('; ');
}

/**
 * Migrate, clone, and validate a native `.nuke-cad` JSON value without
 * touching any store. Malformed files and unsupported versions are rejected
 * with structured issues; a structurally valid document whose features later
 * fail to build remains a valid candidate so it can open for repair.
 */
export function prepareNativeDocument(input: unknown): PrepareNativeDocumentResult {
    let cloned: unknown;
    try {
        cloned = JSON.parse(JSON.stringify(input)) as unknown;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: message, issues: [{ path: 'document', message }] };
    }
    let migrated: ReturnType<typeof migrateNukeCadDocument>;
    try {
        migrated = migrateNukeCadDocument(cloned);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: message, issues: [{ path: 'version', message }] };
    }
    let validation: ReturnType<typeof validateNukeCadDocument>;
    try {
        validation = validateNukeCadDocument(migrated.document);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: message, issues: [{ path: 'document', message }] };
    }
    if (!validation.valid) {
        return { ok: false, error: formatIssues(validation.issues), issues: validation.issues };
    }
    const document = migrated.document;
    return {
        ok: true,
        candidate: {
            document,
            json: JSON.stringify(document, null, 2),
            ...(migrated.migratedFrom !== undefined ? { migratedFrom: migrated.migratedFrom } : {})
        }
    };
}

/** Decision for an open whose target URI matches the active document URI. */
export type SameFileOpenAction = 'replace' | 'no-op' | 'refresh';

/** Input for {@link decideSameFileOpen}. */
export interface SameFileOpenInput {
    readonly activeUri?: string;
    readonly targetUri: string;
    readonly activeJson?: string;
    readonly candidateJson: string;
    readonly dirty: boolean;
    /** True when a save wrote the target after the candidate was read. */
    readonly savedBeforeOpen?: boolean;
}

/** Result of {@link decideSameFileOpen}. */
export interface SameFileOpenDecision {
    readonly action: SameFileOpenAction;
    /** The candidate was read before a save and must be re-read from disk. */
    readonly requiresCandidateRefresh: boolean;
    readonly reason: string;
}

/**
 * Decide how an open target behaves when it names the current document.
 *
 * A dirty same-file open never silently reloads over edits. Identical content
 * is a no-op; a clean changed file refreshes; and a candidate read before a
 * same-file save must be refreshed from disk before installing.
 */
export function decideSameFileOpen(input: SameFileOpenInput): SameFileOpenDecision {
    if (input.activeUri === undefined || input.activeUri !== input.targetUri) {
        return { action: 'replace', requiresCandidateRefresh: false, reason: 'different-document' };
    }
    if (input.savedBeforeOpen === true) {
        if (input.activeJson !== undefined && input.activeJson === input.candidateJson) {
            return { action: 'no-op', requiresCandidateRefresh: false, reason: 'saved-same-file-matches' };
        }
        return { action: 'refresh', requiresCandidateRefresh: true, reason: 'candidate-predates-save' };
    }
    if (input.dirty) {
        return { action: 'no-op', requiresCandidateRefresh: false, reason: 'dirty-document-preserved' };
    }
    if (input.activeJson !== undefined && input.activeJson === input.candidateJson) {
        return { action: 'no-op', requiresCandidateRefresh: false, reason: 'content-identical' };
    }
    return { action: 'refresh', requiresCandidateRefresh: false, reason: 'disk-content-differs' };
}

/** Coordinates request ownership, stale checks, and switch lifecycle events. */
export class CadDocumentReplacementCoordinator {
    private requestCounter = 0;
    private activeRequestIdValue: string | undefined;
    private readonly listeners = new Set<(event: DocumentReplacementEvent) => void>();

    constructor(protected readonly store: DocumentReplacementStore) {}

    /** Currently claimed request id, if any. */
    get activeRequestId(): string | undefined {
        return this.activeRequestIdValue;
    }

    /** Subscribe to accepted/discarded switch events. */
    onEvent(listener: (event: DocumentReplacementEvent) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private emitEvent(event: DocumentReplacementEvent): void {
        for (const listener of this.listeners) {
            listener(event);
        }
    }

    /**
     * Start a replacement request and capture the current source identity.
     * The request does not own the switch until {@link claimRequest} succeeds,
     * so a cancelled picker request leaves an in-flight open untouched.
     */
    beginRequest(): DocumentReplacementRequest {
        const requestId = `replacement-${++this.requestCounter}`;
        return {
            requestId,
            sourceEpoch: this.store.documentEpoch,
            sourceRevision: this.store.revision,
            sourceUri: this.store.uri
        };
    }

    /** Whether the source document identity still matches the request. */
    sourceMatches(request: DocumentReplacementRequest): boolean {
        return this.store.documentEpoch === request.sourceEpoch && this.store.revision === request.sourceRevision;
    }

    /**
     * Claim a confirmed intent. Returns false when the source changed while
     * pending; a successful claim supersedes any older active request.
     */
    claimRequest(request: DocumentReplacementRequest): boolean {
        if (!this.sourceMatches(request)) {
            return false;
        }
        this.activeRequestIdValue = request.requestId;
        return true;
    }

    /** True when the request owns the switch and its source is still current. */
    isCurrent(request: DocumentReplacementRequest): boolean {
        return this.activeRequestIdValue === request.requestId && this.sourceMatches(request);
    }

    /** True when the request owns the switch, regardless of later source edits. */
    isActive(request: DocumentReplacementRequest): boolean {
        return this.activeRequestIdValue === request.requestId;
    }

    /** Cancel a claimed request; unclaimed picker requests never disturb an active open. */
    cancelRequest(request: DocumentReplacementRequest): boolean {
        return this.discardRequest(request, 'cancelled');
    }

    /** Discard the active request with a reason and publish one discarded event. */
    discardRequest(request: DocumentReplacementRequest, reason: DocumentReplacementDiscardReason, targetUri?: string): boolean {
        if (this.activeRequestIdValue !== request.requestId) {
            return false;
        }
        this.activeRequestIdValue = undefined;
        this.emitEvent({
            type: 'discarded',
            requestId: request.requestId,
            sourceEpoch: request.sourceEpoch,
            sourceRevision: request.sourceRevision,
            sourceUri: request.sourceUri,
            targetUri,
            reason
        });
        return true;
    }

    /** Accept the active request after the target has been installed. */
    acceptRequest(
        request: DocumentReplacementRequest,
        options: { readonly targetUri?: string; readonly outcome?: DocumentReplacementOutcome } = {}
    ): boolean {
        if (this.activeRequestIdValue !== request.requestId) {
            return false;
        }
        this.activeRequestIdValue = undefined;
        this.emitEvent({
            type: 'accepted',
            requestId: request.requestId,
            sourceEpoch: request.sourceEpoch,
            sourceRevision: request.sourceRevision,
            sourceUri: request.sourceUri,
            targetUri: options.targetUri,
            outcome: options.outcome ?? 'replace'
        });
        return true;
    }

    /** Classify a same-file open against the store's current state. */
    classifySameFileOpen(targetUri: string, candidateJson: string, savedBeforeOpen = false): SameFileOpenDecision {
        return decideSameFileOpen({
            activeUri: this.store.uri,
            targetUri,
            activeJson: this.store.document !== undefined ? JSON.stringify(this.store.document, null, 2) : undefined,
            candidateJson,
            dirty: this.store.dirty,
            savedBeforeOpen
        });
    }

    /**
     * Install a validated candidate for the active request after rechecking
     * ownership and source identity. The store transition is atomic; a stale
     * or rejected candidate publishes a discarded event and leaves the current
     * document untouched.
     */
    commitPreparedDocument(
        request: DocumentReplacementRequest,
        candidate: PreparedNativeDocument,
        options: { readonly uri?: string; readonly dirty?: boolean } = {}
    ): DocumentReplacementCommitResult {
        if (!this.isCurrent(request)) {
            if (this.isActive(request) && !this.sourceMatches(request)) {
                this.discardRequest(request, 'stale', options.uri);
            }
            return { ok: false, reason: 'stale', error: 'The document changed before the replacement could be installed.' };
        }
        let result: ReturnType<DocumentReplacementStore['replaceDocument']>;
        try {
            result = this.store.replaceDocument(candidate.document, {
                uri: options.uri,
                dirty: options.dirty,
                expected: { epoch: request.sourceEpoch, revision: request.sourceRevision }
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            result = { success: false, error: message, issues: [{ path: 'document', message }] };
        }
        if (!result.success) {
            this.discardRequest(request, 'invalid-candidate', options.uri);
            return {
                ok: false,
                reason: 'rejected',
                error: result.error ?? 'The replacement document was rejected.',
                issues: result.issues
            };
        }
        this.acceptRequest(request, { targetUri: options.uri, outcome: 'replace' });
        return { ok: true };
    }
}
