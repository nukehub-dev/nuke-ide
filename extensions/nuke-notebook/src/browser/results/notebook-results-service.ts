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
 * In-memory results projections, frozen pins and explicit comparisons.
 *
 * The service is strictly read-only with respect to notebook models: outputs
 * and metadata are copied into bounded, passive projections while the
 * canonical MIME bundle stays separate. Pins freeze cloned canonical data and
 * never mutate when the live output changes. Comparisons never infer
 * statistical significance, convert units or interpolate grids.
 *
 * @module nuke-notebook/browser/results
 */

import { inject, injectable, unmanaged } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection, Emitter, Event } from '@theia/core/lib/common';
import { CellEditType } from '@theia/notebook/lib/common';
import type { CellEditOperation, CellOutputEdit } from '@theia/notebook/lib/browser/notebook-types';
import { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { selectSafeOutputProjection } from '../../common/notebook-trust-policy';
import type { NotebookOutputTrustBundle, OutputTrustOptions, SafeOutputProjection } from '../../common/notebook-trust-policy';
import { ERROR_MIME, NOTEBOOK_LIMITS, STDERR_MIME, STDOUT_MIME } from '../../common/nuke-notebook-protocol';
import { chartToTable, findTableColumn, parseDataResourceJson, readTableCell, tableColumnKey } from './notebook-chart-table';
import type { ParsedChart, ParsedTable, TableColumn } from './notebook-chart-table';
import { normalizePlotlyFigure, plotlyFigureToSimpleChart } from './notebook-plotly-model';
import type { NormalizedPlotlyFigure } from './notebook-plotly-model';
import { projectSavedWidgetReference, WIDGET_VIEW_MIME } from './notebook-passive-widget';
import type { PassiveWidgetSummary } from './notebook-passive-widget';
import { parseAnimatedImageBase64 } from './notebook-animation-model';
import type { ValidatedAnimationImage } from './notebook-animation-model';
import { NUKE_MESH_MIME, parseNukeMeshJson } from './notebook-mesh-model';
import type { NormalizedMesh } from './notebook-mesh-model';
import { extractCopyTextFromBundle } from './notebook-copy-text';
import type { CopyTextResult } from './notebook-copy-text';
export { extractCopyTextFromBundle } from './notebook-copy-text';
export type { CopyTextResult } from './notebook-copy-text';
import {
    REFERENCE_CSV_LIMITS,
    SAMPLING_OPTIONS,
    SPECTRAL_DECLARATION_OPTIONS,
    UNCERTAINTY_TYPE_OPTIONS,
    isSamplingCompatibleWithGrid
} from './reference/reference-types';
import type { Meaning, NotebookMapping, Outcome, ResolvedCalculation, SelectedRef } from './reference/reference-types';
import { isUnsafeReferenceNumber } from './reference/reference-metadata';
import { ResultPinStore, checkSeriesCompatibility, computeRelativeDifference, computeSignedDifference } from './notebook-results-pins';
import type {
    PinnedResult,
    PinResult,
    ResultPinInput,
    ResultSeries,
    RelativeDifferenceResult,
    SignedDifferenceResult
} from './notebook-results-pins';
import { NotebookDocumentIdentityTracker, extractCellId, getModelId } from '../notebook-document-identity';
import type { NotebookCellIdentityLike, NotebookModelIdentityLike } from '../notebook-document-identity';

export const RESULTS_PROJECTION_MIME = {
    plotly: 'application/vnd.plotly.v1+json',
    dataResource: 'application/vnd.dataresource+json'
} as const;

/** Bounded preview limits used by the results dock. */
export const RESULTS_LIMITS = {
    maxCopyTextBytes: 64 * 1024,
    maxPinLabelLength: 160,
    maxMetadataStringLength: 512,
    maxBinEdges: 1024,
    maxComparableSeries: 16
} as const;

/** Canonical serializable MIME item. Unknown MIME types stay inert base64/text. */
export interface CanonicalOutputItem {
    readonly mime: string;
    readonly data: string;
    readonly encoding: 'utf8' | 'base64';
    readonly byteLength: number;
}

/** Canonical persisted MIME bundle separate from any display projection. */
export interface CanonicalOutputBundle {
    readonly items: readonly CanonicalOutputItem[];
    readonly metadata?: Record<string, unknown>;
    readonly outputType?: string;
}

export interface ResultOutputIdentity {
    documentKey: string;
    cellHandle: number;
    cellId?: string;
    outputId: string;
    runId?: string;
    executionGeneration?: number;
    revision?: number;
    /** Content/metadata hash; a reused output id with changed bytes is a new identity. */
    payloadRevision?: string;
}

/** Cheap stable hash over canonical output bytes and metadata for identity validation. */
export function outputPayloadRevision(items: readonly CanonicalOutputItem[], metadata?: Record<string, unknown>): string {
    let first = 2166136261 >>> 0;
    let second = 2246822519 >>> 0;
    const mix = (value: number): void => {
        first ^= value & 0xff;
        first = Math.imul(first, 16777619) >>> 0;
        second ^= value & 0xff;
        second = Math.imul(second, 2654435761) >>> 0;
    };
    const mixText = (text: string): void => {
        for (let index = 0; index < text.length; index += 1) {
            const code = text.charCodeAt(index);
            mix(code);
            mix(code >>> 8);
        }
        const lengthText = String(text.length);
        for (let index = 0; index < lengthText.length; index += 1) {
            mix(lengthText.charCodeAt(index));
        }
    };
    for (const item of items) {
        mixText(item.mime);
        mixText(item.encoding);
        mixText(String(item.byteLength));
        mixText(item.data);
    }
    if (metadata) {
        try {
            mixText(JSON.stringify(metadata));
        } catch {
            mixText('unserializable-metadata');
        }
    }
    return `${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`;
}

function sameOptionalIdentityField<T>(left: T | undefined, right: T | undefined): boolean {
    return (left === undefined) === (right === undefined) && left === right;
}

/** Strict live output identity match: every present/absent optional field must agree. */
export function outputIdentityMatchesRecord(
    record: { readonly identity?: ResultOutputIdentity; readonly cellHandle: number; readonly outputId: string },
    identity: ResultOutputIdentity
): boolean {
    if (!record.identity) {
        return false;
    }
    if (
        record.identity.documentKey !== identity.documentKey ||
        record.identity.cellHandle !== identity.cellHandle ||
        record.identity.outputId !== identity.outputId ||
        record.cellHandle !== identity.cellHandle ||
        record.outputId !== identity.outputId
    ) {
        return false;
    }
    return (
        sameOptionalIdentityField(record.identity.cellId, identity.cellId) &&
        sameOptionalIdentityField(record.identity.runId, identity.runId) &&
        sameOptionalIdentityField(record.identity.executionGeneration, identity.executionGeneration) &&
        sameOptionalIdentityField(record.identity.revision, identity.revision) &&
        sameOptionalIdentityField(record.identity.payloadRevision, identity.payloadRevision)
    );
}

function findUniqueOutputRecord(
    records: readonly NotebookOutputRecord[],
    identity: ResultOutputIdentity
): NotebookOutputRecord | undefined {
    const matches = records.filter((candidate) => outputIdentityMatchesRecord(candidate, identity));
    return matches.length === 1 ? matches[0] : undefined;
}

export interface ChartOutputProjection {
    readonly kind: 'chart';
    readonly mime: string;
    readonly chart: ParsedChart;
    readonly displayTruncated: boolean;
    readonly outputLimited: boolean;
}

export interface TableOutputProjection {
    readonly kind: 'table';
    readonly mime: string;
    readonly table: ParsedTable;
    readonly displayTruncated: boolean;
    readonly outputLimited: boolean;
}

export interface PassiveWidgetOutputProjection {
    readonly kind: 'widget';
    readonly mime: typeof WIDGET_VIEW_MIME;
    readonly widget: PassiveWidgetSummary;
    readonly displayTruncated: false;
    readonly outputLimited: boolean;
    /** Safe text/image alternative retained for fallback when needed. */
    readonly fallback?: SafeOutputProjection;
}

export interface AnimationOutputProjection {
    readonly kind: 'animation';
    readonly mime: 'image/gif' | 'image/webp';
    readonly animation: ValidatedAnimationImage;
    readonly displayTruncated: false;
    readonly outputLimited: boolean;
    readonly fallback?: SafeOutputProjection;
}

export interface PlotlyOutputProjection {
    readonly kind: 'plotly';
    readonly mime: string;
    readonly figure: NormalizedPlotlyFigure;
    readonly displayTruncated: boolean;
    readonly outputLimited: boolean;
    readonly fallback?: SafeOutputProjection;
}

export interface MeshOutputProjection {
    readonly kind: 'mesh';
    readonly mime: typeof NUKE_MESH_MIME;
    readonly mesh: NormalizedMesh;
    readonly displayTruncated: false;
    readonly outputLimited: boolean;
    readonly fallback?: SafeOutputProjection;
}

export type ResultOutputProjection =
    | ChartOutputProjection
    | TableOutputProjection
    | PassiveWidgetOutputProjection
    | AnimationOutputProjection
    | PlotlyOutputProjection
    | MeshOutputProjection
    | SafeOutputProjection;

export interface OutputProjectionContext {
    /** Notebook-level metadata used only to read saved, disconnected widget state. */
    readonly notebookMetadata?: unknown;
}

export interface NotebookOutputRecord {
    readonly identity: ResultOutputIdentity;
    readonly documentKey: string;
    readonly cellHandle: number;
    readonly outputId: string;
    readonly cellIndex: number;
    /** One-based position for cells with multiple results. Only used in UI labels. */
    readonly outputPosition?: number;
    readonly cellLabel: string;
    /** Safe root-relative notebook display label; never an absolute path. */
    readonly sourceLabel?: string;
    readonly cellKind: number;
    readonly outputType?: string;
    readonly executionCount?: number;
    readonly runLabel?: string;
    readonly primaryMime: string;
    readonly mimeTypes: readonly string[];
    readonly items: readonly CanonicalOutputItem[];
    readonly bundle: CanonicalOutputBundle;
    readonly projection: ResultOutputProjection;
    readonly workspaceTrusted: boolean;
}

export function outputLocation(output: NotebookOutputRecord): string {
    return `Cell ${output.cellIndex + 1}${output.outputPosition ? ' · Output ' + output.outputPosition : ''}`;
}

export function resultRunLabel(output: NotebookOutputRecord): string {
    return output.executionCount !== undefined ? `Run ${output.executionCount}` : output.runLabel ? 'Run' : 'Saved';
}

export interface ResultItemRefPin {
    readonly kind: 'pin';
    readonly pinId: string;
}

export interface ResultItemRefOutput {
    readonly kind: 'output';
    readonly documentKey: string;
    readonly cellHandle: number;
    readonly outputId: string;
    /** Full captured identity used to reject stale live selections after async waits. */
    readonly identity?: ResultOutputIdentity;
}

export type ResultItemRef = ResultItemRefPin | ResultItemRefOutput;

export interface ComparableResultItem {
    readonly ref: ResultItemRef;
    readonly label: string;
    readonly mime: string;
    readonly data: unknown;
    readonly source?: ResultOutputIdentity;
    readonly metadata?: Record<string, unknown>;
    /** Explicit frozen pin metadata that overrides inferred title hints. */
    readonly hints?: OutputHints;
}

export interface SeriesExtractionOptions {
    readonly traceIndex?: number;
    readonly xColumn?: string;
    readonly yColumn?: string;
}

export interface ResultComparisonSide {
    readonly label: string;
    readonly mime: string;
    readonly projection: ResultOutputProjection;
    readonly bundle: CanonicalOutputBundle;
    readonly series?: ResultSeries;
    readonly seriesReason?: string;
    readonly source?: ResultOutputIdentity;
}

export interface AlignedComparisonSeries {
    readonly x: readonly number[];
    readonly baseline: ReadonlyArray<number | null>;
    readonly latest: ReadonlyArray<number | null>;
    readonly signed: ReadonlyArray<number | null>;
    readonly relative: ReadonlyArray<number | null>;
    readonly signedMasked: SignedDifferenceResult['masked'];
    readonly relativeMasked: RelativeDifferenceResult['masked'];
    readonly relativeDenominatorRule: RelativeDifferenceResult['denominatorRule'];
}

export interface ResultComparison {
    readonly compatible: boolean;
    readonly reasons: readonly string[];
    readonly baseline: ResultComparisonSide;
    readonly latest: ResultComparisonSide;
    readonly aligned?: AlignedComparisonSeries;
    readonly signed?: SignedDifferenceResult;
    readonly relative?: RelativeDifferenceResult;
}

export interface ResultComparisonRequest {
    readonly baseline: ResultItemRef;
    readonly latest: ResultItemRef;
    readonly result: ResultComparison;
}

export interface ComparisonOptions {
    readonly workspaceTrusted?: boolean;
    readonly baselineSeries?: SeriesExtractionOptions;
    readonly latestSeries?: SeriesExtractionOptions;
}

export type CompareRefsResult =
    | { readonly ok: true; readonly comparison: ResultComparison; readonly request: ResultComparisonRequest }
    | { readonly ok: false; readonly message: string; readonly reason: 'missing' | 'invalid' };

export interface PinOutputOverrides {
    readonly pinId?: string;
    readonly label?: string;
    readonly pinnedAt?: number;
    readonly sourceLabel?: string;
    readonly sourceCellLabel?: string;
    readonly targetDisplayName?: string;
    readonly field?: string;
    readonly axes?: { x?: string; y?: string };
    readonly units?: string;
    readonly quantity?: string;
    readonly normalization?: string;
    readonly score?: string;
    readonly region?: string;
    readonly coordinateGrid?: string;
    readonly binEdges?: number[];
}

export interface NotebookResultsServiceOptions {
    readonly pinStore?: ResultPinStore;
    readonly identity?: NotebookDocumentIdentityTracker;
    readonly now?: () => number;
    readonly workspaceTrusted?: boolean;
    readonly maxCopyTextBytes?: number;
}

interface ResultsNotebookServiceLike {
    onDidRemoveNotebookDocument?: Event<unknown>;
}

interface ResultsWorkspaceServiceLike {
    readonly workspace?: { readonly resource?: { toString(): string } };
    tryGetRoots?(): ReadonlyArray<{ readonly resource?: { toString(): string } }>;
}

interface ResultsTrustServiceLike {
    readonly currentWorkspaceTrust?: boolean;
    getWorkspaceTrust?(): Promise<boolean>;
}

interface OutputLike {
    readonly outputId?: unknown;
    readonly outputs?: readonly OutputItemLike[];
    readonly metadata?: Record<string, unknown>;
    getData?(): { readonly outputId?: string; readonly outputs?: readonly OutputItemLike[]; readonly metadata?: Record<string, unknown> };
}

interface OutputItemLike {
    readonly mime?: unknown;
    readonly data?: unknown;
}

interface CellLike extends NotebookCellIdentityLike {
    readonly handle: number;
    readonly source?: string;
    readonly text?: string;
    readonly id?: unknown;
    readonly metadata?: Record<string, unknown>;
    readonly language?: string;
    readonly cellKind?: number;
    readonly outputs?: readonly OutputLike[];
    readonly internalMetadata?: Record<string, unknown>;
}

interface ModelLike extends NotebookModelIdentityLike {
    readonly uri: { toString(): string };
    readonly cells: readonly CellLike[];
    readonly metadata?: Record<string, unknown>;
    readonly onDidDispose?: (listener: () => void) => Disposable;
    readonly onDidChangeContent?: (listener: (events: readonly { readonly kind: number }[]) => void) => Disposable;
    readonly getCellByHandle?: (handle: number) => CellLike | undefined;
    applyEdits?(edits: readonly CellEditOperation[], computeUndoRedo: boolean): void;
}

const UTF8_TYPES = new Set([
    'text/plain',
    'application/json',
    'application/vnd.plotly.v1+json',
    'application/vnd.dataresource+json',
    'application/vnd.nuke.mesh+json',
    'application/vnd.jupyter.widget-view+json',
    'application/vnd.jupyter.widget-state+json',
    'application/vnd.jupyter.stdout',
    'application/vnd.jupyter.stderr',
    'application/vnd.jupyter.error'
]);

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson<T>(value: T, depth = 0): T {
    if (depth > 32) {
        return undefined as unknown as T;
    }
    if (value === null || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((entry) => cloneJson(entry, depth + 1)) as unknown as T;
    }
    if (isPlainObject(value)) {
        const result: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) {
            const copied = cloneJson(entry, depth + 1);
            if (copied !== undefined) {
                result[key] = copied;
            }
        }
        return result as T;
    }
    return undefined as unknown as T;
}

function bytesToBase64(bytes: Uint8Array): string {
    let output = '';
    const length = bytes.length;
    for (let i = 0; i < length; i += 3) {
        const b0 = bytes[i];
        const b1 = i + 1 < length ? bytes[i + 1] : 0;
        const b2 = i + 2 < length ? bytes[i + 2] : 0;
        output += BASE64_ALPHABET[b0 >> 2];
        output += BASE64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
        output += i + 1 < length ? BASE64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : '=';
        output += i + 2 < length ? BASE64_ALPHABET[b2 & 63] : '=';
    }
    return output;
}

function utf8ByteLength(text: string): number {
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff) {
            const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                index += 1;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

function isUtf8Mime(mime: string): boolean {
    const base = mime.trim().split(';', 1)[0].trim().toLowerCase();
    if (UTF8_TYPES.has(base)) {
        return true;
    }
    const aliases: Record<string, string> = {
        'application/vnd.jupyter.stdout': STDOUT_MIME,
        'application/vnd.jupyter.stderr': STDERR_MIME,
        'application/vnd.jupyter.error': ERROR_MIME
    };
    const normalized = aliases[base] ?? base;
    return normalized === STDOUT_MIME || normalized === STDERR_MIME || normalized === ERROR_MIME || normalized.startsWith('text/');
}

function readItemBytes(data: unknown): Uint8Array | undefined {
    if (!data) {
        return undefined;
    }
    if (typeof data === 'string') {
        return new TextEncoder().encode(data);
    }
    if (typeof data === 'object') {
        const candidate = data as { buffer?: unknown; byteLength?: unknown };
        if (candidate.buffer instanceof Uint8Array) {
            return candidate.buffer;
        }
        if (candidate.buffer instanceof ArrayBuffer) {
            return new Uint8Array(candidate.buffer);
        }
    }
    return undefined;
}

function readItemText(data: unknown): string | undefined {
    if (typeof data === 'string') {
        return data;
    }
    if (data && typeof data === 'object' && typeof (data as { toString?: unknown }).toString === 'function') {
        try {
            const text = (data as { toString(): string }).toString();
            if (typeof text === 'string' && text !== '[object Object]') {
                return text;
            }
        } catch {
            return undefined;
        }
    }
    const bytes = readItemBytes(data);
    if (!bytes) {
        return undefined;
    }
    try {
        return new TextDecoder('utf-8').decode(bytes);
    } catch {
        return undefined;
    }
}

function normalizeMime(mime: unknown): string {
    if (typeof mime !== 'string') {
        return 'unknown';
    }
    const base = mime.trim().split(';', 1)[0].trim().toLowerCase();
    return base.length > 0 && base.length <= 255 ? base : 'unknown';
}

/** Convert one Theia/protocol output bundle into an immutable canonical bundle. */
export function canonicalizeOutputBundle(
    items: readonly OutputItemLike[] | undefined,
    metadata?: Record<string, unknown>,
    outputType?: string
): CanonicalOutputBundle {
    const canonicalItems: CanonicalOutputItem[] = [];
    for (const raw of items ?? []) {
        if (!raw || typeof raw !== 'object') {
            continue;
        }
        const mime = normalizeMime(raw.mime);
        const bytes = readItemBytes(raw.data);
        const byteLength = bytes ? bytes.byteLength : 0;
        if (isUtf8Mime(mime)) {
            const text = readItemText(raw.data) ?? '';
            canonicalItems.push({
                mime,
                data: text,
                encoding: 'utf8',
                byteLength: utf8ByteLength(text)
            });
        } else {
            canonicalItems.push({
                mime,
                data: bytes ? bytesToBase64(bytes) : '',
                encoding: 'base64',
                byteLength
            });
        }
    }
    const clonedMetadata = metadata ? cloneJson(metadata) : undefined;
    return {
        items: canonicalItems,
        ...(clonedMetadata ? { metadata: clonedMetadata } : {}),
        ...(outputType ? { outputType } : {})
    };
}

/** Convert a canonical bundle into the trust policy's bundle shape. */
export function canonicalToTrustBundle(bundle: CanonicalOutputBundle): NotebookOutputTrustBundle {
    return {
        items: bundle.items.map((item) => ({
            mime: item.mime,
            data: item.data,
            encoding: item.encoding,
            metadata: bundle.metadata
        })),
        metadata: bundle.metadata,
        outputType: bundle.outputType
    };
}

function parseJsonItem(
    item: CanonicalOutputItem,
    maxBytes = NOTEBOOK_LIMITS.maxRichItemBytes
): { ok: true; value: unknown } | { ok: false } {
    if (item.encoding !== 'utf8' || item.byteLength > maxBytes) {
        return { ok: false };
    }
    try {
        return { ok: true, value: JSON.parse(item.data) };
    } catch {
        return { ok: false };
    }
}

function outputLimitedFromSafe(safe: SafeOutputProjection): boolean {
    return safe.outputLimited;
}

interface StructuredProjectionSuccess {
    readonly projection: ResultOutputProjection;
}

interface StructuredProjectionFailure {
    readonly mime: string;
    readonly reason: string;
}

function boundedProjectionReason(reason: string): string {
    return reason.length > 240 ? `${reason.slice(0, 237)}...` : reason;
}

function createStructuredFailurePlaceholder(
    mime: string,
    reason: string,
    outputLimited: boolean,
    fallback?: SafeOutputProjection
): ResultOutputProjection {
    if (fallback && fallback.kind === 'placeholder') {
        return fallback;
    }
    return {
        kind: 'placeholder',
        mime,
        reason: 'invalid',
        message: `[Output not rendered: ${mime} — ${boundedProjectionReason(reason)}]`,
        displayTruncated: false,
        outputLimited
    };
}

/**
 * Produce a passive structured/text/image/placeholder projection from a
 * canonical MIME bundle. Specialized scientific decoders are attempted by
 * explicit capability precedence (charts, tables) only for trusted
 * workspaces; passive representations (PNG, JPEG, semantic text) are selected
 * independently of stored MIME order through the trust policy. The input
 * bundle is never mutated.
 */
export function projectOutputBundle(
    bundle: CanonicalOutputBundle,
    options: OutputTrustOptions,
    context?: OutputProjectionContext
): ResultOutputProjection {
    const trustBundle = canonicalToTrustBundle(bundle);
    const safe = selectSafeOutputProjection(trustBundle, options);
    const outputLimited = outputLimitedFromSafe(safe);
    const failureByMime: StructuredProjectionFailure[] = [];
    if (options.workspaceTrusted) {
        // Saved widget output is summarized passively from exact saved state only.
        for (const item of bundle.items) {
            if (item.mime !== WIDGET_VIEW_MIME) {
                continue;
            }
            const projected = projectSavedWidgetReference(item.data, context?.notebookMetadata, { workspaceTrusted: true });
            if (projected.ok) {
                return {
                    kind: 'widget',
                    mime: WIDGET_VIEW_MIME,
                    widget: projected.widget,
                    displayTruncated: false,
                    outputLimited,
                    ...(safe.kind === 'image' || safe.kind === 'text' ? { fallback: safe } : {})
                };
            }
            failureByMime.push({
                mime: WIDGET_VIEW_MIME,
                reason:
                    projected.reason === 'unsupportedModel'
                        ? 'This saved widget model is not a supported read-only control summary.'
                        : projected.reason === 'missingState'
                          ? 'Saved widget state is missing or the model id is not present in this notebook.'
                          : 'The saved widget reference is malformed.'
            });
        }
        // Bounded animated GIF/WebP sequences are validated before decoding.
        for (const item of bundle.items) {
            if (item.mime !== 'image/gif' && item.mime !== 'image/webp') {
                continue;
            }
            if (item.encoding !== 'base64') {
                failureByMime.push({ mime: item.mime, reason: 'animation data must be base64 encoded' });
                continue;
            }
            const parsed = parseAnimatedImageBase64(item.data, item.mime);
            if (parsed.ok) {
                return {
                    kind: 'animation',
                    mime: item.mime,
                    animation: parsed.animation,
                    displayTruncated: false,
                    outputLimited,
                    ...(safe.kind === 'image' || safe.kind === 'text' ? { fallback: safe } : {})
                };
            }
            failureByMime.push({ mime: item.mime, reason: parsed.reason });
        }
        // Phase 2 mesh geometry is validated as pure data before any provider mount.
        for (const item of bundle.items) {
            if (item.mime !== NUKE_MESH_MIME) {
                continue;
            }
            const parsed = parseJsonItem(item);
            if (!parsed.ok) {
                failureByMime.push({ mime: NUKE_MESH_MIME, reason: 'mesh output could not be decoded within the bounds' });
                continue;
            }
            const mesh = parseNukeMeshJson(parsed.value);
            if (mesh.ok) {
                return {
                    kind: 'mesh',
                    mime: NUKE_MESH_MIME,
                    mesh: mesh.mesh,
                    displayTruncated: false,
                    outputLimited,
                    ...(safe.kind === 'image' || safe.kind === 'text' ? { fallback: safe } : {})
                };
            }
            failureByMime.push({ mime: NUKE_MESH_MIME, reason: mesh.reason });
        }
        // Deterministic capability precedence across alternatives of one display result.
        const orderedMimes = [RESULTS_PROJECTION_MIME.plotly, RESULTS_PROJECTION_MIME.dataResource];
        for (const mime of orderedMimes) {
            for (const item of bundle.items) {
                if (item.mime !== mime) {
                    continue;
                }
                const parsed = parseJsonItem(item);
                if (!parsed.ok) {
                    failureByMime.push({ mime, reason: 'structured output could not be decoded within the bounds' });
                    continue;
                }
                if (mime === RESULTS_PROJECTION_MIME.plotly) {
                    const normalized = normalizePlotlyFigure(parsed.value);
                    if (normalized.ok) {
                        const simple = plotlyFigureToSimpleChart(normalized.figure);
                        if (simple) {
                            return {
                                kind: 'chart',
                                mime,
                                chart: simple,
                                displayTruncated: false,
                                outputLimited
                            } satisfies StructuredProjectionSuccess['projection'];
                        }
                        return {
                            kind: 'plotly',
                            mime,
                            figure: normalized.figure,
                            displayTruncated: normalized.figure.shortened,
                            outputLimited,
                            ...(safe.kind === 'image' || safe.kind === 'text' ? { fallback: safe } : {})
                        } satisfies StructuredProjectionSuccess['projection'];
                    }
                    failureByMime.push({ mime, reason: normalized.reason });
                } else if (mime === RESULTS_PROJECTION_MIME.dataResource) {
                    const table = parseDataResourceJson(parsed.value);
                    if (table.ok) {
                        return {
                            kind: 'table',
                            mime,
                            table: table.table,
                            displayTruncated: false,
                            outputLimited
                        } satisfies StructuredProjectionSuccess['projection'];
                    }
                    failureByMime.push({ mime, reason: table.reason });
                }
            }
        }
    }
    if (safe.kind !== 'placeholder') {
        return safe;
    }
    const failure = failureByMime[0];
    if (failure) {
        return createStructuredFailurePlaceholder(failure.mime, failure.reason, outputLimited, safe);
    }
    return safe;
}

function isCanonicalBundleData(value: unknown): value is CanonicalOutputBundle {
    if (!isPlainObject(value) || !Array.isArray(value.items)) {
        return false;
    }
    return value.items.every((item) => isPlainObject(item) && typeof item.mime === 'string' && typeof item.data === 'string');
}

/** Normalize frozen pin data into a canonical bundle without mutating it. */
export function canonicalBundleFromData(data: unknown, mime?: string): CanonicalOutputBundle {
    if (isCanonicalBundleData(data)) {
        return canonicalizeOutputBundle(data.items, data.metadata, data.outputType);
    }
    if (typeof data === 'string') {
        return canonicalizeOutputBundle([{ mime: mime ?? 'text/plain', data }]);
    }
    if (mime === RESULTS_PROJECTION_MIME.plotly || mime === RESULTS_PROJECTION_MIME.dataResource || mime === 'application/json') {
        try {
            const serialized = JSON.stringify(data);
            if (typeof serialized === 'string') {
                return canonicalizeOutputBundle([{ mime, data: serialized }]);
            }
        } catch {
            // fall through to placeholder bundle
        }
    }
    if (data instanceof Uint8Array) {
        return canonicalizeOutputBundle([{ mime: mime ?? 'application/octet-stream', data }]);
    }
    return canonicalizeOutputBundle([]);
}

export function projectPinnedResult(pin: Pick<PinnedResult, 'data' | 'mime'>, options: OutputTrustOptions): ResultOutputProjection {
    return projectOutputBundle(canonicalBundleFromData(pin.data, pin.mime), options);
}

function boundedMetadataString(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return undefined;
    }
    return trimmed.length > RESULTS_LIMITS.maxMetadataStringLength ? trimmed.slice(0, RESULTS_LIMITS.maxMetadataStringLength) : trimmed;
}

function boundedStringArray(value: unknown, maxItems = RESULTS_LIMITS.maxBinEdges): number[] | undefined {
    if (!Array.isArray(value) || value.length === 0 || value.length > maxItems) {
        return undefined;
    }
    const result: number[] = [];
    for (const entry of value) {
        if (typeof entry !== 'number' || !Number.isFinite(entry)) {
            return undefined;
        }
        result.push(entry);
    }
    return result;
}

/** Parse a chart/column title into a present label and bracketed unit only. */
export function parseTitleHints(title: unknown): { label?: string; units?: string } {
    const text = boundedMetadataString(title);
    if (!text) {
        return {};
    }
    const match = /^(.*?)\s*\[([^\[\]\r\n]{1,80})\]\s*$/.exec(text);
    if (!match) {
        return { label: text };
    }
    const label = match[1].trim();
    const units = match[2].trim();
    return {
        ...(label ? { label } : {}),
        ...(units ? { units } : {})
    };
}

export interface OutputHints {
    readonly field?: string;
    readonly axes?: { x?: string; y?: string };
    readonly units?: string;
    readonly quantity?: string;
    readonly normalization?: string;
    readonly score?: string;
    readonly region?: string;
    readonly coordinateGrid?: string;
    readonly binEdges?: number[];
}

/** Infer pin hints only from present metadata fields and chart titles; never invent units. */
export function inferOutputHints(projection: ResultOutputProjection, metadata?: Record<string, unknown>): OutputHints {
    const hints: {
        field?: string;
        axes?: { x?: string; y?: string };
        units?: string;
        quantity?: string;
        normalization?: string;
        score?: string;
        region?: string;
        coordinateGrid?: string;
        binEdges?: number[];
    } = {};
    if (metadata) {
        const field = boundedMetadataString(metadata.field);
        if (field) {
            hints.field = field;
        }
        const units = boundedMetadataString(metadata.units);
        if (units) {
            hints.units = units;
        }
        const quantity = boundedMetadataString(metadata.quantity);
        if (quantity) {
            hints.quantity = quantity;
        }
        for (const key of ['normalization', 'score', 'region', 'coordinateGrid'] as const) {
            const value = boundedMetadataString(metadata[key]);
            if (value) {
                hints[key] = value;
            }
        }
        if (isPlainObject(metadata.axes)) {
            const x = boundedMetadataString(metadata.axes.x);
            const y = boundedMetadataString(metadata.axes.y);
            if (x || y) {
                hints.axes = { ...(x ? { x } : {}), ...(y ? { y } : {}) };
            }
        }
        const binEdges = boundedStringArray(metadata.binEdges);
        if (binEdges) {
            hints.binEdges = binEdges;
        }
    }
    if (projection.kind === 'chart') {
        const chart = projection.chart;
        const xTitle = boundedMetadataString(chart.xTitle);
        const yTitle = boundedMetadataString(chart.yTitle);
        const yHints = parseTitleHints(yTitle);
        const axes = {
            ...(xTitle ? { x: xTitle } : {}),
            ...(yTitle ? { y: yTitle } : {}),
            ...(hints.axes ?? {})
        };
        if (axes.x || axes.y) {
            hints.axes = axes;
        }
        if (!hints.units && yHints.units) {
            hints.units = yHints.units;
        }
        if (!hints.quantity && yHints.label) {
            hints.quantity = yHints.label;
        }
        if (!hints.field && yHints.label) {
            hints.field = yHints.label;
        }
    }
    return hints;
}

function hintsFromPin(pin: PinnedResult): OutputHints {
    const hints: {
        field?: string;
        axes?: { x?: string; y?: string };
        units?: string;
        quantity?: string;
        normalization?: string;
        score?: string;
        region?: string;
        coordinateGrid?: string;
        binEdges?: number[];
    } = {};
    if (pin.field !== undefined) {
        hints.field = pin.field;
    }
    if (pin.axes !== undefined) {
        hints.axes = { ...pin.axes };
    }
    for (const key of ['units', 'quantity', 'normalization', 'score', 'region', 'coordinateGrid'] as const) {
        const value = pin[key];
        if (value !== undefined) {
            hints[key] = value;
        }
    }
    if (pin.binEdges !== undefined) {
        hints.binEdges = [...pin.binEdges];
    }
    return hints;
}

function overrideSeriesHints(series: ResultSeries, hints: OutputHints | undefined): ResultSeries {
    if (!hints) {
        return series;
    }
    const merged: ResultSeries = { ...series };
    if (hints.field !== undefined) {
        merged.field = hints.field;
    }
    if (hints.axes !== undefined) {
        merged.axes = { ...hints.axes };
    }
    for (const key of ['units', 'quantity', 'normalization', 'score', 'region', 'coordinateGrid'] as const) {
        const value = hints[key];
        if (value !== undefined) {
            merged[key] = value;
        }
    }
    if (hints.binEdges !== undefined) {
        merged.binEdges = [...hints.binEdges];
    }
    return merged;
}

function cleanHintsForSeries(hints: OutputHints, title?: string): Partial<ResultSeries> {
    void title;
    const clean: {
        field?: string;
        axes?: { x?: string; y?: string };
        units?: string;
        quantity?: string;
        normalization?: string;
        score?: string;
        region?: string;
        coordinateGrid?: string;
        binEdges?: number[];
    } = {};
    if (hints.field) {
        clean.field = hints.field;
    }
    if (hints.axes) {
        clean.axes = hints.axes;
    }
    if (hints.units) {
        clean.units = hints.units;
    }
    if (hints.quantity) {
        clean.quantity = hints.quantity;
    }
    if (hints.normalization) {
        clean.normalization = hints.normalization;
    }
    if (hints.score) {
        clean.score = hints.score;
    }
    if (hints.region) {
        clean.region = hints.region;
    }
    if (hints.coordinateGrid) {
        clean.coordinateGrid = hints.coordinateGrid;
    }
    if (hints.binEdges) {
        clean.binEdges = [...hints.binEdges];
    }
    return clean;
}

function toNullableNumbers(values: readonly (number | null)[]): Array<number | null> {
    return values.map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : null));
}

function seriesFromChart(
    chart: ParsedChart,
    label: string,
    metadata: Record<string, unknown> | undefined,
    options: SeriesExtractionOptions | undefined
): { ok: true; series: ResultSeries } | { ok: false; reason: string } {
    if (chart.heatmap && chart.traces.length === 0) {
        return { ok: false, reason: 'Heatmap results do not provide a single numeric x/y series.' };
    }
    if (chart.traces.length === 0) {
        return { ok: false, reason: 'Chart has no traces.' };
    }
    const traceIndex = options?.traceIndex ?? 0;
    if (!Number.isInteger(traceIndex) || traceIndex < 0 || traceIndex >= chart.traces.length) {
        return { ok: false, reason: 'The selected chart trace does not exist.' };
    }
    const trace = chart.traces[traceIndex];
    if (!trace.numericX) {
        return { ok: false, reason: 'Chart trace x values are not numeric; explicit table mapping is required.' };
    }
    const x: number[] = [];
    for (const value of trace.x) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return { ok: false, reason: 'Chart trace x values contain non-numeric entries.' };
        }
        x.push(value);
    }
    const y = trace.y.map((value) => (typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN));
    const hints = inferOutputHints(
        { kind: 'chart', mime: RESULTS_PROJECTION_MIME.plotly, chart, displayTruncated: false, outputLimited: false },
        metadata
    );
    const traceLabel = chart.traces.length > 1 ? `${label} · ${trace.name}` : label;
    return {
        ok: true,
        series: {
            label: traceLabel,
            x,
            y,
            ...cleanHintsForSeries(hints),
            sampled: false,
            shortened: chart.shortened
        }
    };
}

function tableMappingFromOptions(
    table: ParsedTable,
    options: SeriesExtractionOptions | undefined
): { ok: true; xColumn: TableColumn; yColumn: TableColumn } | { ok: false; reason: string } {
    const xColumn = findTableColumn(table.columns, options?.xColumn);
    const yColumn = findTableColumn(table.columns, options?.yColumn);
    if (!options?.xColumn || !options?.yColumn) {
        return { ok: false, reason: 'Table comparison requires an explicit x and y column mapping.' };
    }
    if (!xColumn || !yColumn) {
        return { ok: false, reason: 'The selected x or y column does not exist in the table.' };
    }
    if (tableColumnKey(xColumn) === tableColumnKey(yColumn)) {
        return { ok: false, reason: 'The x and y columns must differ.' };
    }
    if (xColumn.precisionLimited || yColumn.precisionLimited) {
        return { ok: false, reason: 'Selected columns contain rounded or unavailable numeric values and cannot be compared.' };
    }
    return { ok: true, xColumn, yColumn };
}

function tableColumnValues(table: ParsedTable, column: TableColumn): Array<number | null> | undefined {
    const values: Array<number | null> = [];
    for (const row of table.rows) {
        const value = readTableCell(row, column);
        if (value === null || value === undefined) {
            values.push(null);
            continue;
        }
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return undefined;
        }
        values.push(value);
    }
    return values;
}

function seriesFromTable(
    table: ParsedTable,
    label: string,
    metadata: Record<string, unknown> | undefined,
    options: SeriesExtractionOptions | undefined
): { ok: true; series: ResultSeries } | { ok: false; reason: string } {
    const mapping = tableMappingFromOptions(table, options);
    if (!mapping.ok) {
        return mapping;
    }
    if (table.rows.length === 0) {
        return { ok: false, reason: 'Table has no preview rows to compare.' };
    }
    const xValues = tableColumnValues(table, mapping.xColumn);
    const yValues = tableColumnValues(table, mapping.yColumn);
    if (!xValues || !yValues) {
        return { ok: false, reason: 'The selected table columns must contain numeric or null values.' };
    }
    const xLabel = mapping.xColumn.name;
    const yLabel = mapping.yColumn.name;
    const yTitle = parseTitleHints(yLabel);
    const baseHints: {
        field?: string;
        axes?: { x?: string; y?: string };
        units?: string;
        quantity?: string;
        normalization?: string;
        score?: string;
        region?: string;
        coordinateGrid?: string;
        binEdges?: number[];
    } = {};
    if (metadata) {
        const metadataHints = inferOutputHints(
            {
                kind: 'text',
                mime: 'text/plain',
                text: '',
                byteLength: 0,
                previewByteLength: 0,
                displayTruncated: false,
                outputLimited: false
            },
            metadata
        );
        Object.assign(baseHints, metadataHints);
    }
    baseHints.axes = {
        x: xLabel,
        y: yLabel
    };
    if (!baseHints.units && yTitle.units) {
        baseHints.units = yTitle.units;
    }
    if (!baseHints.quantity && yTitle.label) {
        baseHints.quantity = yTitle.label;
    }
    if (!baseHints.field && yTitle.label) {
        baseHints.field = yTitle.label;
    }
    return {
        ok: true,
        series: {
            label,
            x: xValues.map((value) => (value === null ? Number.NaN : value)),
            y: yValues.map((value) => (value === null ? Number.NaN : value)),
            ...cleanHintsForSeries(baseHints),
            sampled: table.truncated,
            shortened: table.truncated
        }
    };
}

/** Extract one numeric series from a passive projection using explicit table mapping. */
export function extractSeriesFromProjection(
    projection: ResultOutputProjection,
    label: string,
    metadata?: Record<string, unknown>,
    options?: SeriesExtractionOptions
): { ok: true; series: ResultSeries } | { ok: false; reason: string } {
    if (projection.kind === 'chart') {
        return seriesFromChart(projection.chart, label, metadata, options);
    }
    if (projection.kind === 'table') {
        return seriesFromTable(projection.table, label, metadata, options);
    }
    return { ok: false, reason: `Output projection is ${projection.kind}; no numeric series is available.` };
}

function referenceFailure(code: string, message: string): Outcome<never> {
    return { ok: false, issues: [{ code, message, role: 'calculation' }], omitted: 0 };
}

function referenceResolvedArraysComplete(values: readonly unknown[]): values is readonly number[] {
    return values.every((value) => typeof value === 'number' && Number.isFinite(value));
}

function referenceStrictlyIncreasing(values: readonly number[]): boolean {
    for (let index = 1; index < values.length; index += 1) {
        if (!(values[index] > values[index - 1])) {
            return false;
        }
    }
    return true;
}

/** Explicit structured source metadata only; title/column guesses are never locked here. */
function explicitReferenceConstraints(metadata: Record<string, unknown> | undefined): Partial<Meaning> {
    if (!metadata) {
        return {};
    }
    const constraints: {
        quantity?: string;
        unit?: string;
        coordinate?: string;
        coordinateUnit?: string;
        sampling?: Meaning['sampling'];
        normalization?: string;
        region?: string;
        state?: string;
        particle?: string;
        score?: string;
        spectral?: Meaning['spectral'];
        uncertaintyMeaning?: Meaning['uncertaintyMeaning'];
    } = {};
    const read = (value: unknown): string | undefined => {
        if (typeof value !== 'string') {
            return undefined;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 && trimmed.length <= RESULTS_LIMITS.maxMetadataStringLength ? trimmed : undefined;
    };
    const quantity = read(metadata.quantity);
    if (quantity !== undefined) constraints.quantity = quantity;
    const unit = read(metadata.units) ?? read(metadata.unit);
    if (unit !== undefined) constraints.unit = unit;
    const coordinate = read(metadata.coordinate);
    if (coordinate !== undefined) constraints.coordinate = coordinate;
    const coordinateUnit = read(metadata.coordinateUnit);
    if (coordinateUnit !== undefined) constraints.coordinateUnit = coordinateUnit;
    const sampling = read(metadata.sampling);
    if (sampling !== undefined && (SAMPLING_OPTIONS as readonly string[]).includes(sampling)) {
        constraints.sampling = sampling as Meaning['sampling'];
    }
    const normalization = read(metadata.normalization);
    if (normalization !== undefined) constraints.normalization = normalization;
    const region = read(metadata.region);
    if (region !== undefined) constraints.region = region;
    const state = read(metadata.state);
    if (state !== undefined) constraints.state = state;
    const particle = read(metadata.particle);
    if (particle !== undefined) constraints.particle = particle;
    const score = read(metadata.score);
    if (score !== undefined) constraints.score = score;
    if (typeof metadata.spectral === 'boolean') {
        constraints.spectral = metadata.spectral ? 'spectral' : 'non-spectral';
    } else {
        const spectral = read(metadata.spectral);
        if (spectral !== undefined && (SPECTRAL_DECLARATION_OPTIONS as readonly string[]).includes(spectral)) {
            constraints.spectral = spectral as Meaning['spectral'];
        }
    }
    const uncertaintyMeaning = read(metadata.uncertaintyMeaning) ?? read(metadata.uncertaintyType);
    if (uncertaintyMeaning !== undefined && (UNCERTAINTY_TYPE_OPTIONS as readonly string[]).includes(uncertaintyMeaning)) {
        constraints.uncertaintyMeaning = uncertaintyMeaning as Meaning['uncertaintyMeaning'];
    }
    return constraints;
}

function referenceHintsFromAxes(axes: { readonly x?: string; readonly y?: string } | undefined): Partial<Meaning> {
    const hints: {
        quantity?: string;
        unit?: string;
        coordinate?: string;
        coordinateUnit?: string;
    } = {};
    if (axes?.x) {
        const parsed = parseTitleHints(axes.x);
        if (parsed.label !== undefined) hints.coordinate = parsed.label;
        if (parsed.units !== undefined) hints.coordinateUnit = parsed.units;
    }
    if (axes?.y) {
        const parsed = parseTitleHints(axes.y);
        if (parsed.label !== undefined) hints.quantity = parsed.label;
        if (parsed.units !== undefined) hints.unit = parsed.units;
    }
    return hints;
}

function referenceHintsFromOutput(
    projection: ResultOutputProjection,
    metadata: Record<string, unknown> | undefined,
    selectedXLabel?: string,
    selectedYLabel?: string,
    extraHints?: OutputHints
): Partial<Meaning> {
    const inferred = inferOutputHints(projection, metadata);
    const hints: {
        quantity?: string;
        unit?: string;
        coordinate?: string;
        coordinateUnit?: string;
        normalization?: string;
        region?: string;
        score?: string;
    } = {};
    const apply = (source: OutputHints): void => {
        if (source.quantity) hints.quantity = source.quantity;
        if (source.units) hints.unit = source.units;
        if (source.normalization) hints.normalization = source.normalization;
        if (source.region) hints.region = source.region;
        if (source.score) hints.score = source.score;
        const axes = referenceHintsFromAxes(source.axes);
        if (axes.coordinate) hints.coordinate = axes.coordinate;
        if (axes.coordinateUnit) hints.coordinateUnit = axes.coordinateUnit;
        if (axes.quantity) hints.quantity = axes.quantity;
        if (axes.unit) hints.unit = axes.unit;
    };
    apply(inferred);
    const fromAxes = referenceHintsFromAxes(inferred.axes);
    if (fromAxes.coordinate && !hints.coordinate) hints.coordinate = fromAxes.coordinate;
    if (fromAxes.coordinateUnit && !hints.coordinateUnit) hints.coordinateUnit = fromAxes.coordinateUnit;
    if (fromAxes.quantity && !hints.quantity) hints.quantity = fromAxes.quantity;
    if (fromAxes.unit && !hints.unit) hints.unit = fromAxes.unit;
    if (extraHints) {
        apply(extraHints);
    }
    if (selectedXLabel) {
        const parsed = parseTitleHints(selectedXLabel);
        if (parsed.label && !hints.coordinate) hints.coordinate = parsed.label;
        if (parsed.units && !hints.coordinateUnit) hints.coordinateUnit = parsed.units;
    }
    if (selectedYLabel) {
        const parsed = parseTitleHints(selectedYLabel);
        if (parsed.label && !hints.quantity) hints.quantity = parsed.label;
        if (parsed.units && !hints.unit) hints.unit = parsed.units;
    }
    return hints;
}

export function extractCopyTextFromProjection(projection: ResultOutputProjection): string | undefined {
    switch (projection.kind) {
        case 'text':
        case 'markdown':
        case 'json':
            return projection.text;
        case 'placeholder':
            return undefined;
        case 'image':
            return undefined;
        case 'chart':
            return projection.chart.title ?? undefined;
        case 'table':
            return undefined;
        case 'widget':
            return undefined;
        case 'animation':
            return undefined;
        case 'plotly':
            return undefined;
        case 'mesh':
            return undefined;
    }
}

/** Build one non-mutating output-clear edit; callers pass it to NotebookModel.applyEdits. */
export function buildClearCellOutputsEdit(cellIndex: number, deleteCount: number): CellOutputEdit {
    return {
        editType: CellEditType.Output,
        index: cellIndex,
        outputs: [],
        deleteCount: Math.max(0, deleteCount)
    };
}

/** Read-only helper used to derive a stable document key for one model. */
export function resultsDocumentKey(
    tracker: NotebookDocumentIdentityTracker,
    workspaceId: string,
    model: NotebookModelIdentityLike
): string {
    const ref = tracker.getDocumentRef(workspaceId, model);
    return `${ref.workspaceId}::${ref.modelId}`;
}

@injectable()
export class NotebookResultsService implements Disposable {
    protected readonly pinStore: ResultPinStore;
    protected readonly identity: NotebookDocumentIdentityTracker;
    protected readonly now: () => number;
    protected readonly maxCopyTextBytes: number;
    protected readonly workspaceTrustedOverride?: boolean;
    protected readonly disposables = new DisposableCollection();
    protected readonly outputsByDocument = new Map<string, NotebookOutputRecord[]>();
    protected readonly modelsByDocument = new Map<string, ModelLike>();
    protected readonly modelDocumentKeys = new WeakMap<object, string>();
    protected readonly modelDisposeSubscriptions = new Map<object, Disposable>();
    protected readonly removedModels = new WeakSet<object>();
    protected activeModel?: ModelLike;
    protected activeDocumentKey?: string;
    protected currentComparison?: ResultComparisonRequest;
    protected readonly changedEmitter = new Emitter<void>();
    protected readonly comparisonEmitter = new Emitter<ResultComparisonRequest | undefined>();
    protected readonly outputFocusEmitter = new Emitter<ResultOutputIdentity>();
    protected disposed = false;

    readonly onDidChange: Event<void> = this.changedEmitter.event;
    readonly onDidChangeComparison: Event<ResultComparisonRequest | undefined> = this.comparisonEmitter.event;
    readonly onDidRequestOutputFocus: Event<ResultOutputIdentity> = this.outputFocusEmitter.event;

    constructor(
        @inject(NotebookService) protected readonly notebookService: ResultsNotebookServiceLike,
        @inject(WorkspaceService) protected readonly workspaceService: ResultsWorkspaceServiceLike,
        @inject(WorkspaceTrustService) protected readonly trustService: ResultsTrustServiceLike,
        @unmanaged() options: NotebookResultsServiceOptions = {}
    ) {
        this.pinStore = options.pinStore ?? new ResultPinStore();
        this.identity = options.identity ?? new NotebookDocumentIdentityTracker();
        this.now = options.now ?? (() => Date.now());
        this.workspaceTrustedOverride = options.workspaceTrusted;
        this.maxCopyTextBytes = options.maxCopyTextBytes ?? RESULTS_LIMITS.maxCopyTextBytes;
        if (this.notebookService?.onDidRemoveNotebookDocument) {
            this.disposables.push(
                this.notebookService.onDidRemoveNotebookDocument((model) => {
                    this.handleModelRemoved(model);
                })
            );
        }
    }

    get pinStoreRef(): ResultPinStore {
        return this.pinStore;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.disposables.dispose();
        for (const model of Array.from(this.modelDisposeSubscriptions.keys())) {
            this.detachModelDispose(model);
        }
        this.modelDisposeSubscriptions.clear();
        this.outputsByDocument.clear();
        this.modelsByDocument.clear();
        this.activeModel = undefined;
        this.activeDocumentKey = undefined;
        this.currentComparison = undefined;
        this.changedEmitter.dispose();
        this.comparisonEmitter.dispose();
        this.outputFocusEmitter.dispose();
    }

    /** Resolve the current workspace id without inventing a path. */
    protected workspaceId(): string {
        const workspaceUri = this.workspaceService?.workspace?.resource?.toString?.();
        if (workspaceUri) {
            return workspaceUri;
        }
        const roots = this.workspaceService?.tryGetRoots?.() ?? [];
        for (const root of roots) {
            const uri = root.resource?.toString?.();
            if (uri) {
                return uri;
            }
        }
        return 'untitled';
    }

    /** Current trust state for projection; callers may override explicitly. */
    getWorkspaceTrusted(): boolean {
        if (this.workspaceTrustedOverride !== undefined) {
            return this.workspaceTrustedOverride;
        }
        return this.trustService?.currentWorkspaceTrust === true;
    }

    protected async refreshTrust(): Promise<boolean> {
        if (this.workspaceTrustedOverride !== undefined) {
            return this.workspaceTrustedOverride;
        }
        try {
            const trusted = await this.trustService?.getWorkspaceTrust?.();
            return trusted === true;
        } catch {
            return false;
        }
    }

    protected emitChanged(): void {
        if (!this.disposed) {
            this.changedEmitter.fire();
        }
    }

    protected trackModelDispose(model: ModelLike): void {
        if (
            !model ||
            this.disposed ||
            this.removedModels.has(model) ||
            this.modelDisposeSubscriptions.has(model) ||
            typeof model.onDidDispose !== 'function'
        ) {
            return;
        }
        try {
            const subscription = model.onDidDispose(() => this.handleModelRemoved(model));
            this.modelDisposeSubscriptions.set(model, subscription);
        } catch {
            // The model may already be disposing; avoid retaining a broken subscription.
        }
    }

    protected detachModelDispose(model: object): void {
        const subscription = this.modelDisposeSubscriptions.get(model);
        if (!subscription) {
            return;
        }
        this.modelDisposeSubscriptions.delete(model);
        try {
            subscription.dispose();
        } catch {
            // Ignore disposal errors from already-disposed models.
        }
    }

    /** Document key for a live model instance from the identity tracker. */
    getDocumentKey(model: NotebookModelIdentityLike): string {
        const key = resultsDocumentKey(this.identity, this.workspaceId(), model);
        this.modelDocumentKeys.set(model as object, key);
        return key;
    }

    /** Safe root-relative notebook label for picker/pin display; never an absolute path. */
    protected notebookSourceLabel(uri: { toString(): string } | undefined): string | undefined {
        let uriText: string | undefined;
        try {
            uriText = uri?.toString?.();
        } catch {
            return undefined;
        }
        if (!uriText) {
            return undefined;
        }
        const normalize = (value: string): string => value.split(/[?#]/, 1)[0].replace(/\\/g, '/').replace(/\/+$/, '');
        const safeRelative = (value: string): string | undefined => {
            const decoded = (() => {
                try {
                    return decodeURIComponent(value);
                } catch {
                    return value;
                }
            })();
            const segments = decoded.split('/').filter((segment) => segment.length > 0 && segment !== '.');
            if (segments.length === 0 || segments.some((segment) => segment === '..')) {
                return undefined;
            }
            const joined = segments.join('/');
            return joined.length > 0 ? joined.slice(0, 160) : undefined;
        };
        const rootTexts: string[] = [];
        const workspaceResource = this.workspaceService?.workspace?.resource?.toString?.();
        if (typeof workspaceResource === 'string' && workspaceResource.length > 0) {
            rootTexts.push(workspaceResource);
        }
        for (const root of this.workspaceService?.tryGetRoots?.() ?? []) {
            const text = root?.resource?.toString?.();
            if (typeof text === 'string' && text.length > 0 && !rootTexts.includes(text)) {
                rootTexts.push(text);
            }
        }
        const normalizedUri = normalize(uriText);
        const normalizedRoots = rootTexts
            .map(normalize)
            .filter((root) => root.length > 0)
            .sort((left, right) => right.length - left.length);
        for (const normalizedRoot of normalizedRoots) {
            if (normalizedUri.startsWith(`${normalizedRoot}/`)) {
                const relative = safeRelative(normalizedUri.slice(normalizedRoot.length + 1));
                if (relative) {
                    return relative;
                }
            }
        }
        // Fallback: basename only, so no directory or absolute path is exposed.
        const withoutScheme = normalizedUri.includes('://')
            ? normalizedUri.slice(normalizedUri.indexOf('://') + 3)
            : normalizedUri.includes(':')
              ? normalizedUri.slice(normalizedUri.indexOf(':') + 1)
              : normalizedUri;
        const base = withoutScheme
            .split('/')
            .filter((segment) => segment.length > 0)
            .pop();
        if (!base) {
            return undefined;
        }
        const cleaned = (() => {
            try {
                return decodeURIComponent(base);
            } catch {
                return base;
            }
        })();
        return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned.slice(0, 120) : undefined;
    }

    /** True when a model object still represents a live, non-removed notebook. */
    isModelLive(model: unknown): boolean {
        if (!model || typeof model !== 'object' || this.disposed || this.removedModels.has(model)) {
            return false;
        }
        const candidate = model as { isDisposed?: unknown; uri?: unknown; cells?: unknown };
        if (candidate.isDisposed === true) {
            return false;
        }
        const uri = candidate.uri as { toString?: unknown } | undefined;
        return Array.isArray(candidate.cells) && !!uri && typeof uri.toString === 'function';
    }

    /**
     * Read all outputs for a model into cloned records and passive projections.
     * Never mutates the model, cells, outputs or metadata.
     */
    listOutputs(model: ModelLike, options: { workspaceTrusted?: boolean } = {}): NotebookOutputRecord[] {
        if (
            !model ||
            !Array.isArray(model.cells) ||
            this.disposed ||
            this.removedModels.has(model) ||
            (model as { isDisposed?: unknown }).isDisposed === true
        ) {
            return [];
        }
        const workspaceTrusted = options.workspaceTrusted ?? this.getWorkspaceTrusted();
        const identityModel = model as unknown as NotebookModelIdentityLike;
        this.identity.syncModelSources(identityModel);
        const documentKey = this.getDocumentKey(identityModel);
        this.modelsByDocument.set(documentKey, model);
        const sourceLabel = this.notebookSourceLabel(model.uri);
        this.trackModelDispose(model);
        const records: NotebookOutputRecord[] = [];
        model.cells.forEach((cell, cellIndex) => {
            if (!cell || !Array.isArray(cell.outputs)) {
                return;
            }
            const cellId = extractCellId(cell as NotebookCellIdentityLike);
            const internal = isPlainObject(cell.internalMetadata) ? cell.internalMetadata : undefined;
            const executionCount =
                internal && typeof internal.executionOrder === 'number' && Number.isFinite(internal.executionOrder)
                    ? internal.executionOrder
                    : undefined;
            const runId = internal && typeof internal.executionId === 'string' ? internal.executionId : undefined;
            const runLabel = executionCount !== undefined ? `Run ${executionCount}` : runId ? `Run ${runId}` : undefined;
            const cellLabel = cellId ? `Cell ${cellIndex + 1} (${cellId})` : `Cell ${cellIndex + 1}`;
            const multipleOutputs = cell.outputs.length > 1;
            (cell.outputs as readonly OutputLike[]).forEach((rawOutput: OutputLike, outputIndex: number) => {
                if (!rawOutput || typeof rawOutput !== 'object') {
                    return;
                }
                const data = typeof rawOutput.getData === 'function' ? rawOutput.getData() : undefined;
                const outputIdValue = rawOutput.outputId ?? data?.outputId;
                const outputId =
                    typeof outputIdValue === 'string' && outputIdValue.length > 0 ? outputIdValue : `output-${cellIndex}-${outputIndex}`;
                const rawItems = rawOutput.outputs ?? data?.outputs ?? [];
                const rawMetadata = rawOutput.metadata ?? data?.metadata;
                const clonedMetadata = rawMetadata ? cloneJson(rawMetadata) : undefined;
                const bundle = canonicalizeOutputBundle(rawItems as readonly OutputItemLike[], clonedMetadata);
                const projection = projectOutputBundle(bundle, { workspaceTrusted }, { notebookMetadata: model.metadata });
                const identity: ResultOutputIdentity = {
                    documentKey,
                    cellHandle: cell.handle,
                    ...(cellId ? { cellId } : {}),
                    outputId,
                    ...(runId ? { runId } : {}),
                    ...(executionCount !== undefined ? { executionGeneration: executionCount } : {}),
                    revision: this.identity.getDocumentRevision(identityModel),
                    payloadRevision: outputPayloadRevision(bundle.items, bundle.metadata)
                };
                const mimeTypes = bundle.items.map((item) => item.mime);
                const primaryMime = mimeTypes[0] ?? projection.mime ?? 'unknown';
                records.push({
                    identity,
                    documentKey,
                    cellHandle: cell.handle,
                    outputId,
                    cellIndex,
                    ...(multipleOutputs ? { outputPosition: outputIndex + 1 } : {}),
                    cellLabel,
                    ...(sourceLabel ? { sourceLabel } : {}),
                    cellKind: typeof cell.cellKind === 'number' ? cell.cellKind : 0,
                    ...(bundle.outputType ? { outputType: bundle.outputType } : {}),
                    ...(executionCount !== undefined ? { executionCount } : {}),
                    ...(runLabel ? { runLabel } : {}),
                    primaryMime,
                    mimeTypes,
                    items: bundle.items,
                    bundle,
                    projection,
                    workspaceTrusted
                });
            });
        });
        this.outputsByDocument.set(documentKey, records);
        return records;
    }

    /** Refresh and retain the active notebook's outputs for commands and the results dock. */
    setActiveNotebook(model: ModelLike | undefined, options: { workspaceTrusted?: boolean } = {}): NotebookOutputRecord[] {
        const activeModel = model && this.isModelLive(model) ? model : undefined;
        this.activeModel = activeModel;
        if (!activeModel) {
            this.activeDocumentKey = undefined;
            this.emitChanged();
            return [];
        }
        const outputs = this.listOutputs(activeModel, options);
        this.activeDocumentKey = this.getDocumentKey(activeModel as unknown as NotebookModelIdentityLike);
        this.emitChanged();
        return outputs;
    }

    getActiveDocumentKey(): string | undefined {
        return this.activeDocumentKey;
    }

    /** Last model explicitly activated for results (used by the results dock fallback). */
    getActiveNotebookModel(): unknown {
        return this.activeModel;
    }

    getActiveOutputs(options: { workspaceTrusted?: boolean } = {}): NotebookOutputRecord[] {
        if (!this.activeModel) {
            return [];
        }
        return this.listOutputs(this.activeModel, options);
    }

    getOutputsForDocument(documentKey: string): readonly NotebookOutputRecord[] {
        return this.outputsByDocument.get(documentKey) ?? [];
    }

    getCurrentOutput(
        model: ModelLike,
        cellHandle: number,
        outputId: string,
        options: { workspaceTrusted?: boolean } = {}
    ): NotebookOutputRecord | undefined {
        if (!this.isModelLive(model)) {
            return undefined;
        }
        const outputs = this.listOutputs(model, options);
        const documentKey = this.getDocumentKey(model as unknown as NotebookModelIdentityLike);
        const current = this.outputsByDocument.get(documentKey) ?? outputs;
        const matches = current.filter((output) => output.cellHandle === cellHandle && output.outputId === outputId);
        return matches.length === 1 ? matches[0] : undefined;
    }

    /**
     * Refresh one live model's listing under the requested/current trust and
     * require exactly one strict identity match.
     */
    resolveOutputForModel(
        model: ModelLike,
        identity: ResultOutputIdentity,
        options: { workspaceTrusted?: boolean } = {}
    ): NotebookOutputRecord | undefined {
        if (!this.isModelLive(model)) {
            return undefined;
        }
        let documentKey: string;
        try {
            documentKey = this.getDocumentKey(model as unknown as NotebookModelIdentityLike);
        } catch {
            return undefined;
        }
        if (documentKey !== identity.documentKey) {
            return undefined;
        }
        const records = this.listOutputs(model, {
            workspaceTrusted: options.workspaceTrusted ?? this.getWorkspaceTrusted()
        });
        return findUniqueOutputRecord(records, identity);
    }

    /** Refresh the live model associated with an identity and match it strictly. */
    resolveCurrentOutput(identity: ResultOutputIdentity, options: { workspaceTrusted?: boolean } = {}): NotebookOutputRecord | undefined {
        if (this.disposed || !identity || typeof identity.documentKey !== 'string') {
            return undefined;
        }
        const model = this.modelsByDocument.get(identity.documentKey);
        if (!model || !this.isModelLive(model)) {
            return undefined;
        }
        return this.resolveOutputForModel(model, identity, options);
    }

    /**
     * Resolve a previously listed output identity only when it still belongs to
     * current outputs; stale output identities are ignored.
     */
    getProjectionForIdentity(identity: ResultOutputIdentity): ResultOutputProjection | undefined {
        const records = this.outputsByDocument.get(identity.documentKey);
        if (!records) {
            return undefined;
        }
        const record = findUniqueOutputRecord(records, identity);
        return record?.projection;
    }

    /** True when an output identity strictly matches a uniquely listed current output. */
    isIdentityCurrent(identity: ResultOutputIdentity): boolean {
        const records = this.outputsByDocument.get(identity.documentKey);
        if (!records) {
            return false;
        }
        return findUniqueOutputRecord(records, identity) !== undefined;
    }

    /**
     * Ask the results dock to select one currently live output. The listing is
     * refreshed from the live model before matching, so stale identities or
     * replacement runs reusing an output id are rejected.
     */
    requestOutputFocus(identity: ResultOutputIdentity, options: { workspaceTrusted?: boolean } = {}): boolean {
        if (this.disposed) {
            return false;
        }
        const record = this.resolveCurrentOutput(identity, options);
        if (!record) {
            return false;
        }
        this.outputFocusEmitter.fire({ ...record.identity });
        return true;
    }

    /** Remove current outputs and detach pins for a removed/disposed model. */
    handleModelRemoved(model: unknown): void {
        if (!model || typeof model !== 'object' || this.removedModels.has(model)) {
            return;
        }
        this.removedModels.add(model);
        this.detachModelDispose(model);
        const key = this.modelDocumentKeys.get(model) ?? `${this.workspaceId()}::${getModelId(model)}`;
        this.modelDocumentKeys.delete(model);
        this.modelsByDocument.delete(key);
        for (const [documentKey, candidate] of Array.from(this.modelsByDocument.entries())) {
            if (candidate === model) {
                this.modelsByDocument.delete(documentKey);
                this.outputsByDocument.delete(documentKey);
            }
        }
        this.pinStore.detachSource(key);
        this.outputsByDocument.delete(key);
        if (this.activeDocumentKey === key || this.activeModel === model) {
            this.activeDocumentKey = undefined;
            this.activeModel = undefined;
        }
        if (this.currentComparison) {
            const comparisonRefs = [this.currentComparison.baseline, this.currentComparison.latest];
            if (comparisonRefs.some((ref) => ref.kind === 'output' && ref.documentKey === key)) {
                this.currentComparison = undefined;
                if (!this.disposed) {
                    this.comparisonEmitter.fire(undefined);
                }
            }
        }
        this.identity.forget(model);
        this.emitChanged();
    }

    // -------------------------------------------------------------------------
    // Pins
    // -------------------------------------------------------------------------

    protected inferPinLabel(output: NotebookOutputRecord): string {
        return `${outputLocation(output)} · ${resultRunLabel(output)}`;
    }

    /** Build a transient pin input from a current output record; never mutates the output. */
    createPinInput(output: NotebookOutputRecord, overrides: PinOutputOverrides = {}): ResultPinInput {
        const hints = inferOutputHints(output.projection, output.bundle.metadata);
        const label = (overrides.label ?? this.inferPinLabel(output)).trim().slice(0, RESULTS_LIMITS.maxPinLabelLength);
        const pinId = overrides.pinId ?? `pin-${this.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const source = { ...output.identity };
        const requestedSourceCellLabel =
            typeof overrides.sourceCellLabel === 'string' && overrides.sourceCellLabel.trim().length > 0
                ? overrides.sourceCellLabel
                : output.cellLabel;
        const sourceCellLabel =
            typeof requestedSourceCellLabel === 'string' ? requestedSourceCellLabel.trim().slice(0, RESULTS_LIMITS.maxPinLabelLength) : '';
        const pinData: CanonicalOutputBundle = canonicalizeOutputBundle(
            output.bundle.items,
            output.bundle.metadata,
            output.bundle.outputType
        );
        return {
            pinId,
            label,
            pinnedAt: overrides.pinnedAt ?? this.now(),
            source,
            ...((overrides.sourceLabel ?? output.sourceLabel) ? { sourceLabel: overrides.sourceLabel ?? output.sourceLabel } : {}),
            ...(sourceCellLabel ? { sourceCellLabel } : {}),
            ...(overrides.targetDisplayName ? { targetDisplayName: overrides.targetDisplayName } : {}),
            ...(output.runLabel ? { runLabel: output.runLabel } : {}),
            outputId: output.outputId,
            mime: output.primaryMime,
            data: pinData,
            ...((overrides.field ?? hints.field) ? { field: overrides.field ?? hints.field } : {}),
            ...((overrides.axes ?? hints.axes) ? { axes: overrides.axes ?? hints.axes } : {}),
            ...((overrides.units ?? hints.units) ? { units: overrides.units ?? hints.units } : {}),
            ...((overrides.quantity ?? hints.quantity) ? { quantity: overrides.quantity ?? hints.quantity } : {}),
            ...((overrides.normalization ?? hints.normalization) ? { normalization: overrides.normalization ?? hints.normalization } : {}),
            ...((overrides.score ?? hints.score) ? { score: overrides.score ?? hints.score } : {}),
            ...((overrides.region ?? hints.region) ? { region: overrides.region ?? hints.region } : {}),
            ...((overrides.coordinateGrid ?? hints.coordinateGrid)
                ? { coordinateGrid: overrides.coordinateGrid ?? hints.coordinateGrid }
                : {}),
            ...((overrides.binEdges ?? hints.binEdges) ? { binEdges: overrides.binEdges ?? hints.binEdges } : {}),
            ...(typeof output.bundle.metadata?.bytes === 'number' ? { bytes: output.bundle.metadata.bytes } : {})
        };
    }

    /** Freeze one output in the in-memory pin store after fresh identity revalidation. Capacity errors are explicit. */
    pinOutput(output: NotebookOutputRecord, overrides: PinOutputOverrides = {}, options: { workspaceTrusted?: boolean } = {}): PinResult {
        const fresh = this.resolveCurrentOutput(output?.identity, {
            workspaceTrusted: options.workspaceTrusted ?? this.getWorkspaceTrusted()
        });
        if (!fresh) {
            return { ok: false, reason: 'invalid', message: 'This output changed. Choose it again.' };
        }
        const result = this.pinStore.pin(this.createPinInput(fresh, overrides));
        if (result.ok) {
            this.emitChanged();
        }
        return result;
    }

    /** Refresh the live listing before checking identity, then pin the fresh record. */
    pinOutputByIdentity(
        identity: ResultOutputIdentity,
        overrides: PinOutputOverrides = {},
        options: { workspaceTrusted?: boolean } = {}
    ): PinResult {
        const fresh = this.resolveCurrentOutput(identity, {
            workspaceTrusted: options.workspaceTrusted ?? this.getWorkspaceTrusted()
        });
        if (!fresh) {
            return { ok: false, reason: 'invalid', message: 'This output changed. Choose it again.' };
        }
        const result = this.pinStore.pin(this.createPinInput(fresh, overrides));
        if (result.ok) {
            this.emitChanged();
        }
        return result;
    }

    listPins(): readonly PinnedResult[] {
        return this.pinStore.list();
    }

    getPin(pinId: string): PinnedResult | undefined {
        return this.pinStore.get(pinId);
    }

    unpinOutput(pinId: string): boolean {
        const removed = this.pinStore.unpin(pinId);
        if (removed) {
            const affects = (ref: ResultItemRef): boolean => ref.kind === 'pin' && ref.pinId === pinId;
            if (this.currentComparison && (affects(this.currentComparison.baseline) || affects(this.currentComparison.latest))) {
                this.currentComparison = undefined;
                if (!this.disposed) {
                    this.comparisonEmitter.fire(undefined);
                }
            }
            this.emitChanged();
        }
        return removed;
    }

    clearPins(): void {
        this.pinStore.clear();
        this.emitChanged();
    }

    /** Project a pin using its frozen canonical bundle. */
    projectPin(pin: PinnedResult, options: { workspaceTrusted?: boolean } = {}): ResultOutputProjection {
        return projectPinnedResult(pin, { workspaceTrusted: options.workspaceTrusted ?? this.getWorkspaceTrusted() });
    }

    /** Project pinned data without requiring a stored pin. */
    projectData(data: unknown, mime: string, options: { workspaceTrusted?: boolean } = {}): ResultOutputProjection {
        return projectOutputBundle(canonicalBundleFromData(data, mime), {
            workspaceTrusted: options.workspaceTrusted ?? this.getWorkspaceTrusted()
        });
    }

    // -------------------------------------------------------------------------
    // Comparable items, series extraction, copy text and comparisons
    // -------------------------------------------------------------------------

    listComparableItems(documentKey?: string, options: { readonly includeOutputs?: boolean } = {}): ComparableResultItem[] {
        const items: ComparableResultItem[] = [];
        for (const pin of this.pinStore.list()) {
            items.push({
                ref: { kind: 'pin', pinId: pin.pinId },
                label: pin.label,
                mime: pin.mime,
                data: pin.data,
                source: pin.source as ResultOutputIdentity,
                hints: hintsFromPin(pin)
            });
        }
        if (options.includeOutputs === false) {
            return items;
        }
        const documents = documentKey
            ? [documentKey]
            : this.activeDocumentKey
              ? [this.activeDocumentKey]
              : [...this.outputsByDocument.keys()];
        for (const key of documents) {
            for (const output of this.outputsByDocument.get(key) ?? []) {
                items.push({
                    ref: {
                        kind: 'output',
                        documentKey: output.documentKey,
                        cellHandle: output.cellHandle,
                        outputId: output.outputId,
                        identity: output.identity
                    },
                    label: this.inferPinLabel(output),
                    mime: output.primaryMime,
                    data: output.bundle,
                    source: output.identity,
                    metadata: output.bundle.metadata
                });
            }
        }
        return items;
    }

    /**
     * Resolve a pin or live output ref. Frozen pins remain usable regardless of
     * reruns; live output refs refresh the live model and match strictly.
     */
    resolveComparableItem(ref: ResultItemRef, options: { workspaceTrusted?: boolean } = {}): ComparableResultItem | undefined {
        if (ref.kind === 'pin') {
            const pin = this.pinStore.get(ref.pinId);
            if (!pin) {
                return undefined;
            }
            return {
                ref,
                label: pin.label,
                mime: pin.mime,
                data: pin.data,
                source: pin.source as ResultOutputIdentity,
                hints: hintsFromPin(pin)
            };
        }
        const model = this.modelsByDocument.get(ref.documentKey);
        if (!model || !this.isModelLive(model)) {
            return undefined;
        }
        // A legacy ref without an explicit identity remains bound to the identity
        // from the last listing so a replacement reusing the output id is stale.
        const previousListings = this.outputsByDocument.get(ref.documentKey) ?? [];
        const previousMatches = previousListings.filter(
            (candidate) => candidate.cellHandle === ref.cellHandle && candidate.outputId === ref.outputId
        );
        const expectedIdentity = ref.identity ?? (previousMatches.length === 1 ? previousMatches[0].identity : undefined);
        const records = this.listOutputs(model, {
            workspaceTrusted: options.workspaceTrusted ?? this.getWorkspaceTrusted()
        });
        if (expectedIdentity) {
            if (
                expectedIdentity.documentKey !== ref.documentKey ||
                expectedIdentity.cellHandle !== ref.cellHandle ||
                expectedIdentity.outputId !== ref.outputId
            ) {
                return undefined;
            }
            const record = findUniqueOutputRecord(records, expectedIdentity);
            if (!record) {
                return undefined;
            }
            return {
                ref,
                label: this.inferPinLabel(record),
                mime: record.primaryMime,
                data: record.bundle,
                source: record.identity,
                metadata: record.bundle.metadata
            };
        }
        const matches = records.filter((candidate) => candidate.cellHandle === ref.cellHandle && candidate.outputId === ref.outputId);
        const record = matches.length === 1 ? matches[0] : undefined;
        if (!record) {
            return undefined;
        }
        return {
            ref,
            label: this.inferPinLabel(record),
            mime: record.primaryMime,
            data: record.bundle,
            source: record.identity,
            metadata: record.bundle.metadata
        };
    }

    extractSeriesForItem(
        item: Pick<ComparableResultItem, 'label' | 'mime' | 'data' | 'metadata'> & { hints?: OutputHints },
        options: { workspaceTrusted?: boolean; series?: SeriesExtractionOptions } = {}
    ):
        | { ok: true; series: ResultSeries; projection: ResultOutputProjection; bundle: CanonicalOutputBundle }
        | { ok: false; reason: string; projection: ResultOutputProjection; bundle: CanonicalOutputBundle } {
        const workspaceTrusted = options.workspaceTrusted ?? this.getWorkspaceTrusted();
        const bundle = canonicalBundleFromData(item.data, item.mime);
        const projection = projectOutputBundle(bundle, { workspaceTrusted });
        const extracted = extractSeriesFromProjection(projection, item.label, item.metadata, options.series);
        if (!extracted.ok) {
            return { ok: false, reason: extracted.reason, projection, bundle };
        }
        return { ok: true, series: overrideSeriesHints(extracted.series, item.hints), projection, bundle };
    }

    /** Compare two comparable items; incompatible data returns reasons and side-by-side projections. */
    compareItems(
        baselineItem: Pick<ComparableResultItem, 'label' | 'mime' | 'data' | 'metadata' | 'source' | 'hints'>,
        latestItem: Pick<ComparableResultItem, 'label' | 'mime' | 'data' | 'metadata' | 'source' | 'hints'>,
        options: ComparisonOptions = {}
    ): ResultComparison {
        const workspaceTrusted = options.workspaceTrusted ?? this.getWorkspaceTrusted();
        const baselineExtract = this.extractSeriesForItem(baselineItem, {
            workspaceTrusted,
            series: options.baselineSeries
        });
        const latestExtract = this.extractSeriesForItem(latestItem, {
            workspaceTrusted,
            series: options.latestSeries
        });
        const baselineSide: ResultComparisonSide = {
            label: baselineItem.label,
            mime: baselineItem.mime,
            projection: baselineExtract.projection,
            bundle: baselineExtract.bundle,
            ...(baselineExtract.ok ? { series: baselineExtract.series } : { seriesReason: baselineExtract.reason }),
            ...(baselineItem.source ? { source: baselineItem.source } : {})
        };
        const latestSide: ResultComparisonSide = {
            label: latestItem.label,
            mime: latestItem.mime,
            projection: latestExtract.projection,
            bundle: latestExtract.bundle,
            ...(latestExtract.ok ? { series: latestExtract.series } : { seriesReason: latestExtract.reason }),
            ...(latestItem.source ? { source: latestItem.source } : {})
        };
        const reasons: string[] = [];
        if (!baselineExtract.ok) {
            reasons.push(`Baseline: ${baselineExtract.reason}`);
        }
        if (!latestExtract.ok) {
            reasons.push(`Latest: ${latestExtract.reason}`);
        }
        if (!baselineExtract.ok || !latestExtract.ok) {
            return { compatible: false, reasons, baseline: baselineSide, latest: latestSide };
        }
        const compatibility = checkSeriesCompatibility(baselineExtract.series, latestExtract.series);
        if (!compatibility.compatible) {
            return {
                compatible: false,
                reasons: compatibility.reasons,
                baseline: baselineSide,
                latest: latestSide
            };
        }
        const signed = computeSignedDifference(baselineExtract.series.y, latestExtract.series.y);
        const relative = computeRelativeDifference(baselineExtract.series.y, latestExtract.series.y);
        const aligned: AlignedComparisonSeries = {
            x: [...baselineExtract.series.x],
            baseline: toNullableNumbers(baselineExtract.series.y),
            latest: toNullableNumbers(latestExtract.series.y),
            signed: [...signed.difference],
            relative: [...relative.relative],
            signedMasked: signed.masked,
            relativeMasked: relative.masked,
            relativeDenominatorRule: relative.denominatorRule
        };
        return {
            compatible: true,
            reasons: [],
            baseline: baselineSide,
            latest: latestSide,
            aligned,
            signed,
            relative
        };
    }

    /**
     * Strictly resolve a Reference-mode calculation source from a full live
     * output identity or immutable pin ID. Never falls back to another trace or
     * a truncated projection; unsupported or stale selections fail closed.
     */
    resolveReferenceCalculation(
        selected: SelectedRef,
        mapping: NotebookMapping,
        options: { workspaceTrusted?: boolean } = {}
    ): Outcome<ResolvedCalculation> {
        const workspaceTrusted = options.workspaceTrusted ?? this.getWorkspaceTrusted();
        if (!workspaceTrusted) {
            return referenceFailure('workspace-untrusted', 'Reference comparison needs a trusted workspace.');
        }
        if (selected.kind === 'output' && !selected.identity) {
            return referenceFailure('missing-identity', 'This output changed. Choose it again.');
        }
        const item = this.resolveComparableItem(selected, { workspaceTrusted });
        if (!item) {
            return referenceFailure(
                selected.kind === 'pin' ? 'missing-pin' : 'stale-output',
                selected.kind === 'pin' ? 'The selected pin is no longer available.' : 'This output changed. Choose it again.'
            );
        }
        const bundle = canonicalBundleFromData(item.data, item.mime);
        const projection = projectOutputBundle(bundle, { workspaceTrusted });
        const metadata = isPlainObject(bundle.metadata) ? bundle.metadata : undefined;
        let label: string;
        let run: string;
        if (selected.kind === 'pin') {
            const pin = this.pinStore.get(selected.pinId);
            if (!pin) {
                return referenceFailure('missing-pin', 'The selected pin is no longer available.');
            }
            label = pin.label;
            run = pin.runLabel ?? 'Saved';
        } else {
            const record = this.resolveCurrentOutput(selected.identity, { workspaceTrusted });
            if (!record) {
                return referenceFailure('stale-output', 'This output changed. Choose it again.');
            }
            label = `${record.sourceLabel ? `${record.sourceLabel} · ` : ''}${outputLocation(record)}`;
            run = resultRunLabel(record);
        }
        const constraints = explicitReferenceConstraints(metadata);
        if (constraints.sampling && !isSamplingCompatibleWithGrid(constraints.sampling, 'points')) {
            return referenceFailure(
                'grid-sampling-incompatible',
                `Source metadata declares ${constraints.sampling} sampling, which requires bin boundaries; notebook calculation sources use a point grid. Choose a local CSV with explicit bin columns for binned sampling.`
            );
        }
        const applyConstraints = (hints: Partial<Meaning>): { hints: Partial<Meaning>; constraints: Partial<Meaning> } => {
            const merged: Record<string, unknown> = { ...hints };
            for (const [key, value] of Object.entries(constraints)) {
                if (value !== undefined) {
                    merged[key] = value;
                }
            }
            const constrainedKeys = new Set(Object.keys(constraints).filter((key) => constraints[key as keyof Meaning] !== undefined));
            const editable: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(hints)) {
                if (value !== undefined && !constrainedKeys.has(key)) {
                    editable[key] = value;
                }
            }
            return {
                hints: editable as Partial<Meaning>,
                constraints: Object.keys(constraints).length > 0 ? constraints : {}
            };
        };
        if (mapping.kind === 'single-chart') {
            if (projection.kind !== 'chart') {
                if (projection.kind === 'plotly') {
                    return referenceFailure(
                        'unsupported-plotly',
                        'This Plotly figure cannot be projected to one complete numeric series. Choose a full table or CSV with explicit x/y columns.'
                    );
                }
                if (projection.kind === 'placeholder') {
                    return referenceFailure(
                        'unsupported-projection',
                        `This result cannot provide a complete numeric series (${projection.message}). Choose a full table or CSV with explicit x/y columns.`
                    );
                }
                return referenceFailure(
                    'unsupported-projection',
                    `This ${projection.kind} result is not a single numeric series. Choose a full table or CSV with explicit x/y columns.`
                );
            }
            const chart = projection.chart;
            if (projection.outputLimited || projection.displayTruncated || chart.shortened) {
                return referenceFailure(
                    'incomplete-chart',
                    'This chart was shortened or limited. Reference comparison needs the complete numeric series; choose a full table or CSV.'
                );
            }
            if (chart.heatmap && chart.traces.length === 0) {
                return referenceFailure('unsupported-heatmap', 'A heatmap does not provide a single numeric point series.');
            }
            if (chart.traces.length === 0) {
                return referenceFailure('missing-series', 'This chart has no numeric trace to use.');
            }
            if (chart.traces.length !== 1) {
                return referenceFailure(
                    'ambiguous-traces',
                    `This chart has ${chart.traces.length} traces. Reference comparison needs a single numeric trace; choose a full table or CSV with explicit x/y columns.`
                );
            }
            const trace = chart.traces[0];
            if (!trace.numericX) {
                return referenceFailure(
                    'non-numeric-x',
                    'This chart x axis is not numeric. Choose a full table or CSV with explicit x/y columns.'
                );
            }
            if (trace.x.length === 0 || trace.y.length === 0) {
                return referenceFailure('empty-series', 'This chart trace has no samples.');
            }
            if (trace.x.length !== trace.y.length) {
                return referenceFailure('series-length', 'This chart trace x and y lengths differ; the series is incomplete.');
            }
            if (trace.x.length > REFERENCE_CSV_LIMITS.maxRecords) {
                return referenceFailure(
                    'row-limit',
                    `Reference comparison supports up to ${REFERENCE_CSV_LIMITS.maxRecords} rows per series.`
                );
            }
            if (!referenceResolvedArraysComplete(trace.x) || !referenceResolvedArraysComplete(trace.y)) {
                return referenceFailure(
                    'non-finite-values',
                    'This chart trace contains missing or non-finite values. Choose a full table or CSV with explicit x/y columns.'
                );
            }
            const x = trace.x as readonly number[];
            const y = trace.y as readonly number[];
            if (x.some(isUnsafeReferenceNumber) || y.some(isUnsafeReferenceNumber)) {
                return referenceFailure(
                    'unsafe-integer',
                    "This chart trace contains integers outside JavaScript's exact safe integer range. Reference comparison requires exact numeric values in the safe range."
                );
            }
            if (!referenceStrictlyIncreasing(x)) {
                return referenceFailure('invalid-grid', 'Chart x coordinates must be finite and strictly increasing.');
            }
            const hintsAndConstraints = applyConstraints(referenceHintsFromOutput(projection, metadata, undefined, undefined, item.hints));
            return {
                ok: true,
                value: {
                    label,
                    run,
                    x: [...x],
                    y: [...y],
                    ...(Object.keys(hintsAndConstraints.hints).length > 0 ? { hints: hintsAndConstraints.hints } : { hints: {} }),
                    ...(Object.keys(hintsAndConstraints.constraints).length > 0 ? { constraints: hintsAndConstraints.constraints } : {})
                }
            };
        }
        if (projection.kind !== 'table') {
            if (projection.kind === 'placeholder') {
                return referenceFailure(
                    'unsupported-projection',
                    `This result cannot provide a complete table (${projection.message}). Choose CSV with explicit x/y columns.`
                );
            }
            return referenceFailure(
                'unsupported-projection',
                `This ${projection.kind} result has no table to map. Choose a full table or CSV with explicit x/y columns.`
            );
        }
        const table = projection.table;
        if (projection.outputLimited || projection.displayTruncated || table.truncated || table.totalRows > table.rows.length) {
            return referenceFailure(
                'truncated-table',
                `This table was shortened (${table.rows.length} of ${table.totalRows} rows). Reference comparison needs the complete table, up to ${REFERENCE_CSV_LIMITS.maxRecords} rows.`
            );
        }
        if (table.totalRows > REFERENCE_CSV_LIMITS.maxRecords) {
            return referenceFailure('row-limit', `Reference comparison supports up to ${REFERENCE_CSV_LIMITS.maxRecords} rows per series.`);
        }
        if (table.rows.length === 0) {
            return referenceFailure('empty-table', 'This table has no rows.');
        }
        if (!mapping.xId || !mapping.yId) {
            return referenceFailure('missing-mapping', 'Choose explicit x and y columns for this table.');
        }
        if (mapping.xId === mapping.yId) {
            return referenceFailure('duplicate-mapping', 'Choose different x and y columns.');
        }
        if (mapping.uId !== undefined && (mapping.uId === mapping.xId || mapping.uId === mapping.yId)) {
            return referenceFailure('duplicate-mapping', 'Choose a different uncertainty column than x or y, or leave it unset.');
        }
        const xColumn = findTableColumn(table.columns, mapping.xId);
        const yColumn = findTableColumn(table.columns, mapping.yId);
        const uColumn = mapping.uId !== undefined ? findTableColumn(table.columns, mapping.uId) : undefined;
        if (!xColumn || !yColumn || (mapping.uId !== undefined && !uColumn)) {
            return referenceFailure('missing-column', 'The selected table columns no longer exist in this output.');
        }
        const checkColumn = (column: TableColumn): Outcome<TableColumn> => {
            if (column.precisionLimited) {
                return {
                    ok: false,
                    issues: [
                        {
                            code: 'precision-limited',
                            role: 'calculation',
                            message: `Column "${column.name}" contains rounded or unavailable numeric values. Choose a full table or CSV with exact numeric values.`
                        }
                    ],
                    omitted: 0
                };
            }
            if (column.numeric !== true) {
                return {
                    ok: false,
                    issues: [
                        {
                            code: 'non-numeric-column',
                            role: 'calculation',
                            message: `Column "${column.name}" is not a complete numeric column.`
                        }
                    ],
                    omitted: 0
                };
            }
            return { ok: true, value: column };
        };
        for (const column of [xColumn, yColumn, ...(uColumn ? [uColumn] : [])]) {
            const checked = checkColumn(column);
            if (!checked.ok) {
                return checked;
            }
        }
        const x: number[] = [];
        const y: number[] = [];
        const u: number[] = [];
        for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex += 1) {
            const row = table.rows[rowIndex];
            const xValue = readTableCell(row, xColumn);
            const yValue = readTableCell(row, yColumn);
            if (typeof xValue !== 'number' || !Number.isFinite(xValue) || typeof yValue !== 'number' || !Number.isFinite(yValue)) {
                return referenceFailure(
                    'missing-values',
                    `Table row ${rowIndex + 1} has a missing or non-finite selected value. Reference comparison needs complete numeric rows.`
                );
            }
            x.push(xValue);
            y.push(yValue);
            if (uColumn) {
                const uValue = readTableCell(row, uColumn);
                if (typeof uValue !== 'number' || !Number.isFinite(uValue) || uValue < 0) {
                    return referenceFailure(
                        'invalid-uncertainty',
                        `Table row ${rowIndex + 1} has invalid uncertainty. Supplied uncertainty must be a finite nonnegative absolute standard uncertainty in y units for every row.`
                    );
                }
                u.push(uValue);
            }
        }
        if (!referenceStrictlyIncreasing(x)) {
            return referenceFailure('invalid-grid', 'Table x coordinates must be finite and strictly increasing.');
        }
        const hintsAndConstraints = applyConstraints(
            referenceHintsFromOutput(projection, metadata, xColumn.name, yColumn.name, item.hints)
        );
        return {
            ok: true,
            value: {
                label,
                run,
                x,
                y,
                ...(uColumn ? { u } : {}),
                hints: hintsAndConstraints.hints,
                ...(Object.keys(hintsAndConstraints.constraints).length > 0 ? { constraints: hintsAndConstraints.constraints } : {})
            }
        };
    }

    /** Compare two current pins/outputs and publish the request to the results dock. */
    compareRefs(baseline: ResultItemRef, latest: ResultItemRef, options: ComparisonOptions = {}): CompareRefsResult {
        const resolveOptions = { workspaceTrusted: options.workspaceTrusted };
        const baselineItem = this.resolveComparableItem(baseline, resolveOptions);
        if (!baselineItem) {
            return {
                ok: false,
                reason: 'missing',
                message:
                    baseline.kind === 'pin'
                        ? 'The baseline pin is no longer available. Choose another pin.'
                        : 'This output changed. Choose it again.'
            };
        }
        const latestItem = this.resolveComparableItem(latest, resolveOptions);
        if (!latestItem) {
            return {
                ok: false,
                reason: 'missing',
                message:
                    latest.kind === 'pin'
                        ? 'The latest pin is no longer available. Choose another pin.'
                        : 'This output changed. Choose it again.'
            };
        }
        const result = this.compareItems(baselineItem, latestItem, options);
        const request: ResultComparisonRequest = { baseline, latest, result };
        this.currentComparison = request;
        if (!this.disposed) {
            this.comparisonEmitter.fire(request);
        }
        return { ok: true, comparison: result, request };
    }

    getCurrentComparison(): ResultComparisonRequest | undefined {
        return this.currentComparison;
    }

    clearComparison(): void {
        if (this.currentComparison) {
            this.currentComparison = undefined;
            if (!this.disposed) {
                this.comparisonEmitter.fire(undefined);
            }
        }
    }

    /** Copyable safe text for a listed output or frozen pin; undefined when none exists. */
    getCopyTextForOutput(output: NotebookOutputRecord): CopyTextResult | undefined {
        return extractCopyTextFromBundle(output.bundle, this.maxCopyTextBytes);
    }

    getCopyTextForPin(pin: PinnedResult): CopyTextResult | undefined {
        return extractCopyTextFromBundle(canonicalBundleFromData(pin.data, pin.mime), this.maxCopyTextBytes);
    }

    getCopyTextForRef(ref: ResultItemRef): CopyTextResult | undefined {
        const item = this.resolveComparableItem(ref);
        if (!item) {
            return undefined;
        }
        return extractCopyTextFromBundle(canonicalBundleFromData(item.data, item.mime), this.maxCopyTextBytes);
    }

    /** Project a pin or current output ref into the same passive projection model. */
    projectRef(ref: ResultItemRef, options: { workspaceTrusted?: boolean } = {}): ResultOutputProjection | undefined {
        const item = this.resolveComparableItem(ref);
        if (!item) {
            return undefined;
        }
        return projectOutputBundle(canonicalBundleFromData(item.data, item.mime), {
            workspaceTrusted: options.workspaceTrusted ?? this.getWorkspaceTrusted()
        });
    }

    /** Chart-to-table route used by the chart/table toggle. */
    chartTableForProjection(projection: ResultOutputProjection): ParsedTable | undefined {
        if (projection.kind === 'table') {
            return projection.table;
        }
        if (projection.kind === 'chart') {
            return chartToTable(projection.chart);
        }
        return undefined;
    }

    /** Ask the trust service for the latest workspace trust state. */
    async refreshWorkspaceTrust(): Promise<boolean> {
        const trusted = await this.refreshTrust();
        // Never serve cached trusted projections after trust changes; callers re-list
        // outputs with the new trust state before using identities again.
        this.outputsByDocument.clear();
        this.activeDocumentKey = undefined;
        this.emitChanged();
        return trusted;
    }
}
