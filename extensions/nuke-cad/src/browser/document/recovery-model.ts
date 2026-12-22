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
 * Pure model for workspace-scoped local CAD recovery drafts.
 *
 * A draft is a versioned record containing committed native document JSON plus
 * an optional separately validated stable sketch envelope. Record identity is
 * persistent (workspaceId, draftId, writerId); the in-memory documentEpoch is
 * captured for diagnostics only and is never used as a persistent identity.
 *
 * This module owns validation/migration, capacity and retention planning,
 * stale-action tokens, and UI descriptor helpers. It has no DOM, IndexedDB,
 * timer, or store dependency.
 *
 * @module nuke-cad/browser/document
 */

import {
    NUKE_CAD_SCHEMA_VERSION,
    migrateNukeCadDocument,
    validateNukeCadDocument,
    type NukeCadDocument,
    type SketchDef,
    type ValidationIssue
} from '../../common/cad-document';
import { canonicalRecentModelUri, recentModelFormat } from './recent-models';

/** Persisted recovery-record format version. */
export const RECOVERY_RECORD_VERSION = 1;

/** Persisted stable-sketch envelope format version. */
export const RECOVERY_SKETCH_ENVELOPE_VERSION = 1;

/** Recovery draft policy with the proposed starting limits. */
export interface RecoveryPolicy {
    /** Quiet time after the last meaningful edit before writing. */
    readonly idleDelayMs: number;
    /** Maximum interval between the first dirty edit and a write during a continuous stream. */
    readonly maxDirtyIntervalMs: number;
    /** Maximum serialized UTF-8 size of one record. */
    readonly maxRecordBytes: number;
    /** Maximum combined serialized UTF-8 size of drafts in one workspace. */
    readonly maxWorkspaceBytes: number;
    /** Maximum number of drafts kept per workspace. */
    readonly maxDraftsPerWorkspace: number;
    /** Age after which a draft is eligible for expiry cleanup. */
    readonly retentionMs: number;
    /** Optional live-writer lease duration stored on each write. */
    readonly writerLeaseMs: number;
}

/** Proposed starting recovery limits (1 s idle, 5 s max, 8 MiB / 32 MiB / 5 drafts / 7 days). */
export const DEFAULT_RECOVERY_POLICY: RecoveryPolicy = {
    idleDelayMs: 1_000,
    maxDirtyIntervalMs: 5_000,
    maxRecordBytes: 8 * 1024 * 1024,
    maxWorkspaceBytes: 32 * 1024 * 1024,
    maxDraftsPerWorkspace: 5,
    retentionMs: 7 * 24 * 60 * 60 * 1000,
    writerLeaseMs: 30_000
};

/** Fill omitted policy fields from {@link DEFAULT_RECOVERY_POLICY}. */
export function resolveRecoveryPolicy(overrides: Partial<RecoveryPolicy> = {}): RecoveryPolicy {
    const merge = (key: keyof RecoveryPolicy, minimum: number): number => {
        const value = overrides[key] ?? DEFAULT_RECOVERY_POLICY[key];
        return Number.isFinite(value) ? Math.max(minimum, value) : DEFAULT_RECOVERY_POLICY[key];
    };
    return {
        idleDelayMs: merge('idleDelayMs', 0),
        maxDirtyIntervalMs: merge('maxDirtyIntervalMs', 0),
        maxRecordBytes: merge('maxRecordBytes', 1),
        maxWorkspaceBytes: merge('maxWorkspaceBytes', 1),
        maxDraftsPerWorkspace: Math.floor(merge('maxDraftsPerWorkspace', 1)),
        retentionMs: merge('retentionMs', 0),
        writerLeaseMs: merge('writerLeaseMs', 0)
    };
}

/** Whether a recovered sketch is a new sketch or an edit of an existing sketch. */
export type RecoverySketchMode = 'new' | 'edit';

/** Validated stable sketch envelope captured during a live sketch session. */
export interface RecoverySketchEnvelope {
    readonly version: typeof RECOVERY_SKETCH_ENVELOPE_VERSION;
    readonly mode: RecoverySketchMode;
    readonly sketchId: string;
    readonly datumId: string;
    /** Committed document revision when the sketch session started. */
    readonly baselineRevision: number;
    /** Stable-sketch sequence when the sketch session started. */
    readonly baselineSequence: number;
    /** Completed stable sketch snapshot (never a partial placement/drag). */
    readonly sketch: SketchDef;
}

/** Versioned workspace-scoped recovery draft record. */
export interface RecoveryRecord {
    readonly version: typeof RECOVERY_RECORD_VERSION;
    readonly workspaceId: string;
    /** Persistent random draft id; survives reloads independently of documentEpoch. */
    readonly draftId: string;
    /** Per-window/per-session writer id; distinct from documentEpoch. */
    readonly writerId: string;
    /** Canonical source file URI when the document has a saved destination. */
    readonly sourceUri?: string;
    /** Optional source version/identity supplied by the host for change warnings. */
    readonly sourceVersion?: string;
    readonly sourceIdentity?: string;
    readonly displayName: string;
    readonly createdAt: number;
    readonly updatedAt: number;
    /** Monotonic sequence for this draft/writer record. */
    readonly sequence: number;
    /** In-memory document epoch at capture time; diagnostics only, never identity. */
    readonly documentEpoch: number;
    /** Committed document revision at capture time. */
    readonly revision: number;
    /** Committed document dirty flag at capture time. */
    readonly dirty: boolean;
    /** Stable-sketch publication sequence observed at capture time. */
    readonly stableSketchSequence: number;
    /** Current native schema version of the document JSON when captured. */
    readonly documentVersion: number;
    /** Exact committed native document JSON. */
    readonly documentJson: string;
    /** Optional separately validated stable sketch envelope. */
    readonly sketch?: RecoverySketchEnvelope;
    /** Expiring live-writer lease, when written by a running writer. */
    readonly leaseExpiresAt?: number;
}

/** Record fields accepted by {@link makeRecoveryRecord}. */
export type RecoveryRecordInput = Omit<RecoveryRecord, 'version'>;

/** Build a versioned record without validating document content (see {@link decodeRecoveryRecord}). */
export function makeRecoveryRecord(input: RecoveryRecordInput): RecoveryRecord {
    return { version: RECOVERY_RECORD_VERSION, ...input };
}

/** Internal storage identity key for workspace + draft + writer. */
export function recoveryRecordKey(record: Pick<RecoveryRecord, 'workspaceId' | 'draftId' | 'writerId'>): string {
    return JSON.stringify([record.workspaceId, record.draftId, record.writerId]);
}

/** Parse a storage key back into its identity fields. */
export function parseRecoveryRecordKey(key: string): { workspaceId: string; draftId: string; writerId: string } | undefined {
    try {
        const parsed = JSON.parse(key) as unknown;
        if (!Array.isArray(parsed) || parsed.length !== 3) {
            return undefined;
        }
        const [workspaceId, draftId, writerId] = parsed;
        if (typeof workspaceId !== 'string' || typeof draftId !== 'string' || typeof writerId !== 'string') {
            return undefined;
        }
        return { workspaceId, draftId, writerId };
    } catch {
        return undefined;
    }
}

/** Normalize a workspace scope identity; returns undefined for unusable values. */
export function normalizeRecoveryWorkspaceId(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
        return undefined;
    }
    return trimmed;
}

/** Canonical saved-source URI (native `.nuke-cad` only) used by recovery records, when valid. */
export function canonicalRecoverySourceUri(value: unknown): string | undefined {
    const canonical = canonicalRecentModelUri(value);
    return canonical !== undefined && recentModelFormat(canonical) === 'nuke-cad' ? canonical : undefined;
}

/** Serialized UTF-8 byte length of a value. */
export function utf8ByteLength(text: string): number {
    return new TextEncoder().encode(text).length;
}

/** Serialized record byte length used for capacity checks. */
export function recoveryRecordBytes(record: RecoveryRecord): number {
    return utf8ByteLength(JSON.stringify(record));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNonNegative(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isNonNegativeInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isIdentifierString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value);
}

function cloneValue<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function formatIssues(issues: readonly ValidationIssue[]): string {
    return issues.map((issue) => `${issue.path || 'document'}: ${issue.message}`).join('; ');
}

/** Result of validating a stable sketch envelope. */
export type RecoverySketchEnvelopeResult =
    | { readonly ok: true; readonly envelope: RecoverySketchEnvelope }
    | { readonly ok: false; readonly error: string; readonly issues: readonly ValidationIssue[] };

/**
 * Validate a stable sketch envelope independently of its base document.
 *
 * Invalid sketch data is discarded by record decoding instead of poisoning the
 * base document; this helper also makes the failure reason explicit.
 */
export function validateRecoverySketchEnvelope(input: unknown, baseDocument?: NukeCadDocument): RecoverySketchEnvelopeResult {
    if (!isPlainObject(input)) {
        return { ok: false, error: 'Sketch envelope must be an object', issues: [{ path: 'sketch', message: 'must be an object' }] };
    }
    if (input.version !== RECOVERY_SKETCH_ENVELOPE_VERSION) {
        return {
            ok: false,
            error: `Unsupported recovery sketch envelope version ${String(input.version)}`,
            issues: [{ path: 'sketch.version', message: 'unsupported sketch envelope version' }]
        };
    }
    const issues: ValidationIssue[] = [];
    const { mode, sketchId, datumId, baselineRevision, baselineSequence, sketch } = input;
    if (mode !== 'new' && mode !== 'edit') {
        issues.push({ path: 'sketch.mode', message: "must be 'new' or 'edit'" });
    }
    if (!isIdentifierString(sketchId)) {
        issues.push({ path: 'sketch.sketchId', message: 'must be a non-empty string' });
    }
    if (!isIdentifierString(datumId)) {
        issues.push({ path: 'sketch.datumId', message: 'must be a non-empty string' });
    }
    if (!isNonNegativeInteger(baselineRevision)) {
        issues.push({ path: 'sketch.baselineRevision', message: 'must be a non-negative integer' });
    }
    if (!isNonNegativeInteger(baselineSequence)) {
        issues.push({ path: 'sketch.baselineSequence', message: 'must be a non-negative integer' });
    }
    if (!isPlainObject(sketch)) {
        issues.push({ path: 'sketch.sketch', message: 'must be a sketch object' });
    } else {
        const candidate = sketch as unknown as SketchDef;
        if (candidate.id !== sketchId) {
            issues.push({ path: 'sketch.sketch.id', message: 'must match the envelope sketchId' });
        }
        if (candidate.datumId !== datumId) {
            issues.push({ path: 'sketch.sketch.datumId', message: 'must match the envelope datumId' });
        }
        const synthetic: NukeCadDocument = {
            version: NUKE_CAD_SCHEMA_VERSION,
            name: 'Recovery sketch validation',
            parameters: {},
            datums: baseDocument?.datums ?? [],
            bodies: [],
            sketches: [cloneValue(candidate)],
            features: [],
            curves: []
        };
        const result = validateNukeCadDocument(synthetic);
        if (!result.valid) {
            for (const issue of result.issues) {
                issues.push({
                    path: issue.path.startsWith('sketches[0]')
                        ? `sketch.${issue.path.slice('sketches[0].'.length)}`
                        : `sketch.${issue.path}`,
                    message: issue.message
                });
            }
        }
    }
    if (issues.length > 0) {
        return { ok: false, error: formatIssues(issues), issues };
    }
    return {
        ok: true,
        envelope: {
            version: RECOVERY_SKETCH_ENVELOPE_VERSION,
            mode: mode as RecoverySketchMode,
            sketchId: sketchId as string,
            datumId: datumId as string,
            baselineRevision: baselineRevision as number,
            baselineSequence: baselineSequence as number,
            sketch: cloneValue(sketch as SketchDef)
        }
    };
}

/** Result of parsing/migrating/validating committed document JSON. */
export type RecoveryDocumentParseResult =
    | {
          readonly ok: true;
          readonly document: NukeCadDocument;
          readonly normalizedJson: string;
          readonly migratedFrom?: number;
      }
    | { readonly ok: false; readonly error: string; readonly issues: readonly ValidationIssue[] };

/** Parse, migrate, clone, and validate committed native document JSON. */
export function parseRecoveryDocumentJson(documentJson: unknown): RecoveryDocumentParseResult {
    if (typeof documentJson !== 'string' || documentJson.trim().length === 0) {
        return {
            ok: false,
            error: 'Document JSON must be a non-empty string',
            issues: [{ path: 'document', message: 'must be a non-empty string' }]
        };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(documentJson);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: `Invalid document JSON: ${message}`, issues: [{ path: 'document', message }] };
    }
    let migrated: ReturnType<typeof migrateNukeCadDocument>;
    try {
        migrated = migrateNukeCadDocument(parsed);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: message, issues: [{ path: 'document.version', message }] };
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
    const document = cloneValue(migrated.document);
    return {
        ok: true,
        document,
        normalizedJson: JSON.stringify(document, null, 2),
        ...(migrated.migratedFrom !== undefined ? { migratedFrom: migrated.migratedFrom } : {})
    };
}

/** Failure reasons for {@link decodeRecoveryRecord}. */
export type RecoveryDecodeFailureReason = 'invalid-format' | 'unsupported-version' | 'invalid-document';

/** Successful record decode with validated/migrated document and optional sketch. */
export interface DecodedRecoveryRecord {
    readonly ok: true;
    readonly record: RecoveryRecord;
    readonly document: NukeCadDocument;
    readonly documentJson: string;
    readonly migratedFrom?: number;
    readonly sketch?: RecoverySketchEnvelope;
    readonly warnings: readonly string[];
    readonly bytes: number;
}

/** Failed record decode; the stored record is preserved for explicit cleanup. */
export interface RecoveryDecodeFailure {
    readonly ok: false;
    readonly reason: RecoveryDecodeFailureReason;
    readonly error: string;
    readonly issues: readonly ValidationIssue[];
}

export type RecoveryDecodeResult = DecodedRecoveryRecord | RecoveryDecodeFailure;

function decodeObject(input: unknown): unknown {
    if (typeof input === 'string') {
        try {
            return JSON.parse(input) as unknown;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(`Invalid recovery record JSON: ${message}`);
        }
    }
    return input;
}

/**
 * Decode, validate, and if needed migrate a recovery record.
 *
 * Unsupported record versions, malformed shapes, and invalid/unsupported
 * committed documents reject the record. An invalid stable sketch envelope is
 * dropped with a warning so it cannot poison a valid base document.
 */
export function decodeRecoveryRecord(input: unknown): RecoveryDecodeResult {
    let value: unknown;
    try {
        value = decodeObject(input);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, reason: 'invalid-format', error: message, issues: [{ path: 'record', message }] };
    }
    if (!isPlainObject(value)) {
        return {
            ok: false,
            reason: 'invalid-format',
            error: 'Recovery record must be an object',
            issues: [{ path: 'record', message: 'must be an object' }]
        };
    }
    if (value.version !== RECOVERY_RECORD_VERSION) {
        const isNumericVersion = typeof value.version === 'number' && Number.isInteger(value.version);
        return {
            ok: false,
            reason: isNumericVersion ? 'unsupported-version' : 'invalid-format',
            error: isNumericVersion
                ? `Unsupported recovery record version ${String(value.version)} (this build supports version ${RECOVERY_RECORD_VERSION})`
                : 'Recovery record version must be an integer',
            issues: [{ path: 'version', message: 'unsupported recovery record version' }]
        };
    }

    const issues: ValidationIssue[] = [];
    const require = (condition: boolean, path: string, message: string): void => {
        if (!condition) {
            issues.push({ path, message });
        }
    };
    const workspaceId = normalizeRecoveryWorkspaceId(value.workspaceId);
    require(workspaceId !== undefined, 'workspaceId', 'must be a non-empty workspace identity');
    require(isIdentifierString(value.draftId), 'draftId', 'must be a non-empty string');
    require(isIdentifierString(value.writerId), 'writerId', 'must be a non-empty string');
    require(typeof value.displayName === 'string' && value.displayName.trim().length > 0, 'displayName', 'must be a non-empty string');
    require(isFiniteNonNegative(value.createdAt), 'createdAt', 'must be a non-negative finite timestamp');
    require(isFiniteNonNegative(value.updatedAt), 'updatedAt', 'must be a non-negative finite timestamp');
    require(isNonNegativeInteger(value.sequence), 'sequence', 'must be a non-negative integer');
    require(isNonNegativeInteger(value.documentEpoch), 'documentEpoch', 'must be a non-negative integer');
    require(isNonNegativeInteger(value.revision), 'revision', 'must be a non-negative integer');
    require(typeof value.dirty === 'boolean', 'dirty', 'must be a boolean');
    require(isNonNegativeInteger(value.stableSketchSequence), 'stableSketchSequence', 'must be a non-negative integer');
    require(isPositiveInteger(value.documentVersion), 'documentVersion', 'must be a positive integer');
    require(typeof value.documentJson === 'string' && value.documentJson.trim().length > 0, 'documentJson', 'must be a non-empty string');
    if (value.leaseExpiresAt !== undefined) {
        require(isFiniteNonNegative(value.leaseExpiresAt), 'leaseExpiresAt', 'must be a non-negative finite timestamp when present');
    }
    if (value.sourceUri !== undefined) {
        const canonical = typeof value.sourceUri === 'string' ? canonicalRecoverySourceUri(value.sourceUri) : undefined;
        require(canonical !== undefined && canonical === value.sourceUri, 'sourceUri', 'must be a canonical saved-source URI when present');
    }
    if (value.sourceVersion !== undefined) {
        require(typeof value.sourceVersion === 'string' &&
            value.sourceVersion.length > 0, 'sourceVersion', 'must be a non-empty string when present');
    }
    if (value.sourceIdentity !== undefined) {
        require(typeof value.sourceIdentity === 'string' &&
            value.sourceIdentity.length > 0, 'sourceIdentity', 'must be a non-empty string when present');
    }
    if (issues.length > 0) {
        return { ok: false, reason: 'invalid-format', error: formatIssues(issues), issues };
    }

    const parsedDocument = parseRecoveryDocumentJson(value.documentJson);
    if (!parsedDocument.ok) {
        return {
            ok: false,
            reason: 'invalid-document',
            error: parsedDocument.error,
            issues: parsedDocument.issues.map((issue) => ({ path: `document.${issue.path}`, message: issue.message }))
        };
    }
    if (value.documentVersion !== parsedDocument.document.version) {
        // A migrated legacy document can legitimately declare an older version;
        // reject only when the recorded version disagrees with the parsed JSON.
        const rawParsed = JSON.parse(value.documentJson as string) as { version?: unknown };
        if (rawParsed.version !== value.documentVersion) {
            return {
                ok: false,
                reason: 'invalid-document',
                error: `Recorded documentVersion ${String(value.documentVersion)} does not match document JSON version ${String(rawParsed.version)}`,
                issues: [{ path: 'documentVersion', message: 'does not match document JSON version' }]
            };
        }
    }

    const warnings: string[] = [];
    let envelope: RecoverySketchEnvelope | undefined;
    if (value.sketch !== undefined) {
        const validated = validateRecoverySketchEnvelope(value.sketch, parsedDocument.document);
        if (validated.ok) {
            envelope = validated.envelope;
        } else {
            warnings.push(`Sketch snapshot could not be restored and was discarded: ${validated.error}`);
        }
    }

    const record: RecoveryRecord = {
        version: RECOVERY_RECORD_VERSION,
        workspaceId: workspaceId!,
        draftId: value.draftId as string,
        writerId: value.writerId as string,
        ...(value.sourceUri !== undefined ? { sourceUri: value.sourceUri as string } : {}),
        ...(value.sourceVersion !== undefined ? { sourceVersion: value.sourceVersion as string } : {}),
        ...(value.sourceIdentity !== undefined ? { sourceIdentity: value.sourceIdentity as string } : {}),
        displayName: value.displayName as string,
        createdAt: value.createdAt as number,
        updatedAt: value.updatedAt as number,
        sequence: value.sequence as number,
        documentEpoch: value.documentEpoch as number,
        revision: value.revision as number,
        dirty: value.dirty as boolean,
        stableSketchSequence: value.stableSketchSequence as number,
        documentVersion: value.documentVersion as number,
        documentJson: value.documentJson as string,
        ...(envelope !== undefined ? { sketch: envelope } : {}),
        ...(value.leaseExpiresAt !== undefined ? { leaseExpiresAt: value.leaseExpiresAt as number } : {})
    };
    return {
        ok: true,
        record,
        document: parsedDocument.document,
        documentJson: parsedDocument.normalizedJson,
        ...(parsedDocument.migratedFrom !== undefined ? { migratedFrom: parsedDocument.migratedFrom } : {}),
        ...(envelope !== undefined ? { sketch: envelope } : {}),
        warnings,
        bytes: recoveryRecordBytes(record)
    };
}

function compareRecordAge(a: RecoveryRecord, b: RecoveryRecord): number {
    if (a.updatedAt !== b.updatedAt) {
        return a.updatedAt - b.updatedAt;
    }
    if (a.createdAt !== b.createdAt) {
        return a.createdAt - b.createdAt;
    }
    if (a.sequence !== b.sequence) {
        return a.sequence - b.sequence;
    }
    return recoveryRecordKey(a).localeCompare(recoveryRecordKey(b));
}

/** Whether a record is older than the communicated retention window. */
export function isRecoveryRecordExpired(record: RecoveryRecord, policy: RecoveryPolicy, now: number): boolean {
    return now - record.updatedAt > policy.retentionMs;
}

/** Whether a record has an active live-writer lease. */
export function isRecoveryRecordLive(record: RecoveryRecord, now: number): boolean {
    return record.leaseExpiresAt !== undefined && record.leaseExpiresAt > now;
}

/** Result of retention cleanup planning. */
export interface RecoveryRetentionPlan {
    readonly keep: readonly RecoveryRecord[];
    readonly delete: readonly RecoveryRecord[];
    readonly warnings: readonly string[];
}

/**
 * Select expired records for deletion.
 *
 * Live/protected records are never selected, and at least one record is always
 * retained so the only unreviewed draft is never silently evicted by expiry.
 */
export function planRecoveryRetention(
    records: readonly RecoveryRecord[],
    policy: RecoveryPolicy,
    now: number,
    protectedKeys: ReadonlySet<string> = new Set()
): RecoveryRetentionPlan {
    const expired = records
        .filter((record) => {
            const key = recoveryRecordKey(record);
            return !protectedKeys.has(key) && !isRecoveryRecordLive(record, now) && isRecoveryRecordExpired(record, policy, now);
        })
        .sort(compareRecordAge);
    const warnings: string[] = [];
    if (expired.length === records.length && expired.length > 0) {
        // Keep the newest expired record rather than silently emptying the workspace.
        expired.pop();
        warnings.push('Expired recovery drafts were kept because one draft is always retained for review.');
    }
    const deleteKeys = new Set(expired.map((record) => recoveryRecordKey(record)));
    return {
        keep: records.filter((record) => !deleteKeys.has(recoveryRecordKey(record))),
        delete: expired,
        warnings
    };
}

/** Result of capacity planning for one workspace write. */
export interface RecoveryCapacityPlan {
    readonly accepted: boolean;
    readonly reason?: 'record-too-large' | 'capacity-retained-over-limit';
    readonly evictions: readonly RecoveryRecord[];
    readonly warnings: readonly string[];
    readonly incomingBytes: number;
    readonly totalBytes: number;
}

/**
 * Plan evictions so an incoming record fits workspace count/byte limits.
 *
 * The incoming record, currently live leased writers, and explicitly protected
 * drafts are never evicted. If protected drafts alone exceed a limit, the plan
 * accepts the write with an explicit over-limit warning instead of silently
 * deleting live/unreviewed work.
 */
export function planRecoveryCapacity(input: {
    readonly existing: readonly RecoveryRecord[];
    readonly incoming: RecoveryRecord;
    readonly policy: RecoveryPolicy;
    readonly now: number;
    readonly protectedKeys?: ReadonlySet<string>;
}): RecoveryCapacityPlan {
    const { existing, incoming, policy, now } = input;
    const incomingKey = recoveryRecordKey(incoming);
    const incomingBytes = recoveryRecordBytes(incoming);
    if (incomingBytes > policy.maxRecordBytes) {
        return {
            accepted: false,
            reason: 'record-too-large',
            evictions: [],
            warnings: [
                `Recovery draft is ${incomingBytes} bytes, over the ${policy.maxRecordBytes}-byte per-record limit; it was not written.`
            ],
            incomingBytes,
            totalBytes: incomingBytes
        };
    }
    const protectedKeys = new Set<string>(input.protectedKeys ?? []);
    protectedKeys.add(incomingKey);
    const records = [incoming, ...existing.filter((record) => recoveryRecordKey(record) !== incomingKey)];
    for (const record of records) {
        if (isRecoveryRecordLive(record, now)) {
            protectedKeys.add(recoveryRecordKey(record));
        }
    }
    const evictions: RecoveryRecord[] = [];
    let totalBytes = records.reduce((sum, record) => sum + recoveryRecordBytes(record), 0);
    const candidates = records.filter((record) => !protectedKeys.has(recoveryRecordKey(record))).sort(compareRecordAge);
    let count = records.length;
    const evict = (record: RecoveryRecord): void => {
        evictions.push(record);
        count -= 1;
        totalBytes -= recoveryRecordBytes(record);
    };
    for (const candidate of candidates) {
        if (count <= policy.maxDraftsPerWorkspace && totalBytes <= policy.maxWorkspaceBytes) {
            break;
        }
        evict(candidate);
    }
    const warnings: string[] = [];
    let reason: RecoveryCapacityPlan['reason'];
    if (count > policy.maxDraftsPerWorkspace || totalBytes > policy.maxWorkspaceBytes) {
        reason = 'capacity-retained-over-limit';
        warnings.push(
            'Recovery storage is over its configured limit, but live or protected drafts were preserved instead of being silently evicted.'
        );
    }
    return {
        accepted: true,
        ...(reason !== undefined ? { reason } : {}),
        evictions,
        warnings,
        incomingBytes,
        totalBytes
    };
}

/** Version token shown on a listed draft and required by stale-safe actions. */
export interface RecoveryDraftToken {
    readonly draftId: string;
    readonly writerId: string;
    readonly sequence: number;
    readonly updatedAt: number;
}

/** Build the stale-action token for one record. */
export function recoveryDraftToken(record: Pick<RecoveryRecord, 'draftId' | 'writerId' | 'sequence' | 'updatedAt'>): RecoveryDraftToken {
    return {
        draftId: record.draftId,
        writerId: record.writerId,
        sequence: record.sequence,
        updatedAt: record.updatedAt
    };
}

/** True when an expected list token still matches the stored record. */
export function recoveryDraftTokenMatches(record: RecoveryRecord, expected?: RecoveryDraftToken): boolean {
    if (expected === undefined) {
        return true;
    }
    return (
        expected.draftId === record.draftId &&
        expected.writerId === record.writerId &&
        expected.sequence === record.sequence &&
        expected.updatedAt === record.updatedAt
    );
}

/** Source status used by recovery UI descriptors. */
export type RecoverySourceStatus = 'untitled' | 'unchanged' | 'changed' | 'unknown';

/** Options for descriptor helpers. */
export interface RecoveryDescriptorOptions {
    readonly now: number;
    readonly policy?: RecoveryPolicy;
    readonly workspaceLabel?: string;
    /** Current source version/identity keyed by canonical URI. */
    readonly currentSourceVersions?: Readonly<Record<string, string>>;
    /** Human-friendly writer labels keyed by writerId. */
    readonly writerLabels?: Readonly<Record<string, string>>;
    readonly activeWriterId?: string;
}

/** UI-facing descriptor for one validated recovery draft. */
export interface RecoveryDraftDescriptor {
    readonly draftId: string;
    readonly writerId: string;
    readonly workspaceId: string;
    readonly key: string;
    readonly displayName: string;
    /** Labelled copy name; disambiguated when another writer has the same display name. */
    readonly draftName: string;
    readonly origin: 'saved' | 'untitled';
    readonly originLabel: string;
    readonly sourceUri?: string;
    readonly sourceVersion?: string;
    readonly sourceLabel: string;
    readonly sourceStatus: RecoverySourceStatus;
    readonly sourceChanged: boolean | undefined;
    readonly sourceWarning?: string;
    readonly scopeLabel: string;
    readonly workspaceLabel: string;
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly timestamp: number;
    readonly sequence: number;
    readonly revision: number;
    readonly dirty: boolean;
    readonly expired: boolean;
    readonly hasUnfinishedSketch: boolean;
    readonly sketchMode?: RecoverySketchMode;
    readonly sketchId?: string;
    readonly sketchDatumId?: string;
    readonly migratedFrom?: number;
    readonly warnings: readonly string[];
    readonly statusLabel: string;
    readonly writerLabel: string;
    readonly token: RecoveryDraftToken;
    readonly suggestedCopyName: string;
}

/** Proposed recovery-copy Save As filename (`Name recovered.nuke-cad`, avoiding existing names). */
export function suggestedRecoveryCopyName(displayName: string, existingNames: readonly string[] = [], suffix?: string): string {
    const base = displayName.replace(/\.nuke-cad$/i, '').trim() || 'Untitled';
    const tag = suffix !== undefined && suffix.trim().length > 0 ? ` (${suffix.trim()})` : '';
    const candidate = `${base} recovered${tag}.nuke-cad`;
    if (!existingNames.includes(candidate)) {
        return candidate;
    }
    let index = 2;
    let next = `${base} recovered${tag} ${index}.nuke-cad`;
    while (existingNames.includes(next)) {
        index += 1;
        next = `${base} recovered${tag} ${index}.nuke-cad`;
    }
    return next;
}

/** Short writer label used to distinguish copies from simultaneous windows. */
export function recoveryWriterLabel(writerId: string, labels?: Readonly<Record<string, string>>): string {
    const explicit = labels?.[writerId];
    if (explicit !== undefined && explicit.trim().length > 0) {
        return explicit.trim();
    }
    const clean = writerId.trim();
    return clean.length <= 8 ? clean : clean.slice(-6);
}

/** Compute source status from an optional captured/current source version. */
export function recoverySourceStatus(record: RecoveryRecord, currentSourceVersion?: string): RecoverySourceStatus {
    if (record.sourceUri === undefined) {
        return 'untitled';
    }
    if (record.sourceVersion === undefined || currentSourceVersion === undefined) {
        return 'unknown';
    }
    return record.sourceVersion === currentSourceVersion ? 'unchanged' : 'changed';
}

/** Collect advisory warnings for document-relative imported assets. */
export function collectRelativeAssetWarnings(document: NukeCadDocument): string[] {
    const paths = new Set<string>();
    for (const feature of document.features) {
        if (feature.type !== 'import') {
            continue;
        }
        const params = feature.params as unknown as { sourcePath?: unknown };
        if (typeof params.sourcePath !== 'string' || params.sourcePath.trim().length === 0) {
            continue;
        }
        const sourcePath = params.sourcePath.trim();
        if (!sourcePath.startsWith('/') && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(sourcePath)) {
            paths.add(sourcePath);
        }
    }
    return [...paths].sort().map((path) => `References relative CAD asset '${path}'; keep the original document folder accessible.`);
}

/** Build a UI descriptor for one decoded draft. */
export function describeRecoveryDraft(decoded: DecodedRecoveryRecord, options: RecoveryDescriptorOptions): RecoveryDraftDescriptor {
    const policy = options.policy ?? DEFAULT_RECOVERY_POLICY;
    const record = decoded.record;
    const expired = isRecoveryRecordExpired(record, policy, options.now);
    const currentVersion = record.sourceUri !== undefined ? options.currentSourceVersions?.[record.sourceUri] : undefined;
    const sourceStatus = recoverySourceStatus(record, currentVersion);
    const sourceChanged =
        sourceStatus === 'changed' ? true : sourceStatus === 'unchanged' ? false : sourceStatus === 'unknown' ? undefined : false;
    const sourceWarning =
        sourceStatus === 'changed'
            ? `The source file changed after this draft was saved (draft version ${record.sourceVersion ?? 'unknown'}, current ${currentVersion ?? 'unknown'}).`
            : undefined;
    const writerLabel = recoveryWriterLabel(record.writerId, options.writerLabels);
    const warnings = [
        ...decoded.warnings,
        ...collectRelativeAssetWarnings(decoded.document),
        ...(sourceWarning !== undefined ? [sourceWarning] : [])
    ];
    const baseName = record.displayName.trim() || 'Untitled';
    const origin = record.sourceUri !== undefined ? 'saved' : 'untitled';
    let sourceLabel = 'Untitled document';
    if (record.sourceUri !== undefined) {
        try {
            sourceLabel = decodeURIComponent(record.sourceUri.split('/').pop() ?? record.sourceUri);
        } catch {
            sourceLabel = record.sourceUri;
        }
    }
    const workspaceLabel = options.workspaceLabel?.trim() || record.workspaceId;
    const statusLabel = expired
        ? 'Expired draft (retained for review)'
        : record.sourceUri === undefined
          ? 'Recoverable untitled draft'
          : 'Recoverable draft';
    return {
        draftId: record.draftId,
        writerId: record.writerId,
        workspaceId: record.workspaceId,
        key: recoveryRecordKey(record),
        displayName: record.displayName,
        draftName: baseName,
        origin,
        originLabel: origin === 'saved' ? 'Saved document' : 'Untitled document',
        ...(record.sourceUri !== undefined ? { sourceUri: record.sourceUri } : {}),
        ...(record.sourceVersion !== undefined ? { sourceVersion: record.sourceVersion } : {}),
        sourceLabel,
        sourceStatus,
        sourceChanged,
        ...(sourceWarning !== undefined ? { sourceWarning } : {}),
        scopeLabel: workspaceLabel,
        workspaceLabel,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        timestamp: record.updatedAt,
        sequence: record.sequence,
        revision: record.revision,
        dirty: record.dirty,
        expired,
        hasUnfinishedSketch: decoded.sketch !== undefined,
        ...(decoded.sketch !== undefined
            ? {
                  sketchMode: decoded.sketch.mode,
                  sketchId: decoded.sketch.sketchId,
                  sketchDatumId: decoded.sketch.datumId
              }
            : {}),
        ...(decoded.migratedFrom !== undefined ? { migratedFrom: decoded.migratedFrom } : {}),
        warnings,
        statusLabel,
        writerLabel,
        token: recoveryDraftToken(record),
        suggestedCopyName: suggestedRecoveryCopyName(record.displayName)
    };
}

/**
 * Describe multiple drafts newest-first, labelling colliding copies from
 * simultaneous writers instead of hiding or overwriting either one.
 */
export function describeRecoveryDrafts(
    decodedList: readonly DecodedRecoveryRecord[],
    options: RecoveryDescriptorOptions
): RecoveryDraftDescriptor[] {
    const base = decodedList
        .map((decoded) => describeRecoveryDraft(decoded, options))
        .sort((a, b) => {
            if (a.updatedAt !== b.updatedAt) {
                return b.updatedAt - a.updatedAt;
            }
            if (a.sequence !== b.sequence) {
                return b.sequence - a.sequence;
            }
            return a.writerId.localeCompare(b.writerId) || a.draftId.localeCompare(b.draftId);
        });
    const nameCounts = new Map<string, number>();
    for (const descriptor of base) {
        const key = `${descriptor.displayName}|${descriptor.sourceUri ?? ''}`;
        nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    }
    const usedCopyNames = new Set<string>();
    return base.map((descriptor) => {
        const key = `${descriptor.displayName}|${descriptor.sourceUri ?? ''}`;
        const duplicate = (nameCounts.get(key) ?? 0) > 1;
        if (!duplicate) {
            usedCopyNames.add(descriptor.suggestedCopyName);
            return descriptor;
        }
        const draftName = `${descriptor.draftName} (${descriptor.writerLabel})`;
        const suggestedCopyName = suggestedRecoveryCopyName(descriptor.displayName, [...usedCopyNames], descriptor.writerLabel);
        usedCopyNames.add(suggestedCopyName);
        return { ...descriptor, draftName, suggestedCopyName };
    });
}

/** Whether a stored draft matches an accepted save boundary and can be cleared. */
export function shouldClearRecoveryOnSave(
    decoded: DecodedRecoveryRecord,
    saved: { readonly workspaceId: string; readonly writerId: string; readonly revision: number; readonly documentJson: string }
): boolean {
    if (decoded.sketch !== undefined) {
        return false;
    }
    const record = decoded.record;
    if (record.workspaceId !== saved.workspaceId || record.writerId !== saved.writerId) {
        return false;
    }
    if (record.revision !== saved.revision) {
        return false;
    }
    if (decoded.documentJson === saved.documentJson || record.documentJson === saved.documentJson) {
        return true;
    }
    try {
        const savedDocument = JSON.parse(saved.documentJson) as unknown;
        return JSON.stringify(decoded.document) === JSON.stringify(savedDocument);
    } catch {
        return false;
    }
}

/** Whether a stored draft matches a closed/replaced snapshot and can be cleared. */
export function shouldClearRecoveryOnBoundary(
    decoded: DecodedRecoveryRecord,
    snapshot: { readonly workspaceId: string; readonly writerId: string; readonly revision: number; readonly documentJson: string }
): boolean {
    return shouldClearRecoveryOnSave(decoded, snapshot);
}
