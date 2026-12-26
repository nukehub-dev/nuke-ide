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
 * Domain analysis recipe preview, revalidation and insertion into standard
 * notebooks.
 *
 * Recipes come from Core's neutral registry and only produce bounded Markdown
 * and Python cells. This service validates the preview, shows an explicit
 * preview/confirmation, rechecks artifact fingerprints and the insertion
 * anchor, then applies exactly one undoable cell edit batch (plus optional
 * namespaced provenance metadata). It never executes code, installs packages
 * or launches simulations. Verified artifact viewer actions are issued only
 * on confirmation through {@link NotebookArtifactService}.
 *
 * @module nuke-notebook/browser/analysis
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickPickItem, QuickPickService } from '@theia/core/lib/common/quick-pick-service';
import { URI } from '@theia/core/lib/common/uri';
import { ApplicationShell } from '@theia/core/lib/browser';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { CellEditType, CellKind } from '@theia/notebook/lib/common';
import type { CellData, NotebookDocumentMetadata } from '@theia/notebook/lib/common';
import type { CellEditOperation } from '@theia/notebook/lib/browser/notebook-types';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { NukeCoreService } from 'nuke-core/lib/browser/services';
import { NukeAnalysisRecipeRegistry, validateAnalysisArtifactDescriptor } from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';
import type {
    NukeAnalysisArtifact,
    NukeAnalysisRecipe,
    NukeAnalysisRecipePreview,
    NukeAnalysisRecipePreviewRequest
} from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';
import {
    NUKE_NOTEBOOK_METADATA_NAMESPACE,
    NUKE_NOTEBOOK_PROVENANCE_VERSION,
    sanitizeOptionalProvenance
} from '../../common/notebook-file-contract';
import { NOTEBOOK_LIMITS } from '../../common/nuke-notebook-protocol';
import { NotebookDocumentIdentityTracker, extractCellId } from '../notebook-document-identity';
import type { NotebookModelIdentityLike } from '../notebook-document-identity';
import { NotebookSessionService } from '../notebook-session-service';
import { NotebookCreationService } from '../ux/notebook-creation-service';
import { resolveSelectedNotebookWidget } from '../ux/notebook-active-context';
import { NotebookArtifactService, artifactFingerprintFromStat, artifactFingerprintsEqual } from '../results/notebook-artifact-service';
import type { ArtifactFingerprint, ArtifactValidationResult } from '../results/notebook-artifact-service';
import {
    NotebookAnalysisReviewDialog,
    buildNotebookAnalysisReviewModel,
    type NotebookAnalysisReviewChoice,
    type NotebookAnalysisReviewModel
} from './notebook-analysis-review-model';

export const ANALYSIS_LIMITS = {
    maxCells: 200,
    maxCellSourceBytes: NOTEBOOK_LIMITS.maxSourceBytes,
    maxDependencies: 64,
    maxDependencyLength: 200,
    maxWarnings: 32,
    maxWarningLength: 500,
    maxTitleLength: 200,
    maxOriginLength: 1_000,
    maxPreviewChars: 4_500,
    maxProvenanceStringLength: 512
} as const;

export const ANALYSIS_CONFIRM_ACTIONS = {
    INSERT: 'Insert Below Selected Cell',
    NEW: 'New Jupyter Notebook',
    CANCEL: 'Cancel',
    OPEN_ARTIFACT: 'Open in Visualizer'
} as const;

export interface ValidatedAnalysisCell {
    readonly kind: 'markdown' | 'code';
    readonly source: string;
}

export interface ValidatedAnalysisPreview {
    readonly recipeId: string;
    readonly recipeVersion: string;
    readonly title: string;
    readonly origin: string;
    readonly artifact: NukeAnalysisArtifact;
    readonly dependencies: readonly string[];
    readonly cells: readonly ValidatedAnalysisCell[];
    readonly provenance?: Record<string, unknown>;
    readonly warnings: readonly string[];
    readonly openArtifactCommandId?: string;
}

export interface AnalysisPreviewValidationRequest {
    readonly recipe: NukeAnalysisRecipe;
    readonly artifact: NukeAnalysisArtifact;
    readonly canonicalArtifactUri?: string;
}

export type AnalysisPreviewValidation =
    | {
          readonly ok: true;
          readonly preview: ValidatedAnalysisPreview;
          readonly protocolPreview: NukeAnalysisRecipePreview;
      }
    | { readonly ok: false; readonly reason: string };

export interface InsertAnalysisArgs {
    readonly recipeId: string;
    readonly artifact: NukeAnalysisArtifact;
    readonly destination?: 'insert' | 'new';
}

export type ParseInsertAnalysisArgsResult =
    { readonly ok: true; readonly args?: InsertAnalysisArgs } | { readonly ok: false; readonly reason: string };

export interface AnalysisDocumentAnchor {
    readonly documentKey: string;
    readonly modelId: string;
    readonly workspaceId: string;
    readonly uri: string;
    readonly revision: number;
    readonly selectedHandle?: number;
    readonly selectedCellId?: string;
    readonly selectedSourceVersion?: number;
    readonly insertIndex: number;
}

export interface AnalysisTargetSnapshot {
    readonly id: string;
    readonly revision: string;
    readonly displayName: string;
}

export interface ResolvedAnalysisTarget {
    readonly target?: AnalysisTargetSnapshot;
    readonly confirmed: boolean;
}

export interface AnalysisPreviewSession {
    readonly recipeId: string;
    readonly recipeVersion: string;
    readonly artifact: NukeAnalysisArtifact;
    readonly canonicalArtifactUri: string;
    readonly relativeArtifactPath: string;
    readonly absolutePath: string;
    readonly workspaceRoot: string;
    readonly fingerprint: ArtifactFingerprint;
    readonly target?: AnalysisTargetSnapshot;
    readonly targetConfirmed?: boolean;
    readonly notebookUri?: string;
    readonly anchor?: AnalysisDocumentAnchor;
    readonly preview: ValidatedAnalysisPreview;
    readonly protocolPreview: NukeAnalysisRecipePreview;
    readonly destination?: 'insert' | 'new';
    readonly capturedAt: number;
}

export interface AnalysisFreshnessCurrent {
    readonly fingerprint?: ArtifactFingerprint;
    readonly anchor?: AnalysisDocumentAnchor;
    readonly notebookUri?: string;
    readonly target?: AnalysisTargetSnapshot;
    readonly targetConfirmed?: boolean;
}

export interface AnalysisFreshnessResult {
    readonly fresh: boolean;
    readonly reasons: readonly string[];
}

export interface InsertedArtifactAuthorization {
    readonly commandId: string;
    readonly uri: string;
    readonly invokeArgs: readonly unknown[];
    readonly authorizationToken: string;
    readonly expiresAt: number;
}

export type AnalysisInsertOutcome =
    | { readonly status: 'cancelled'; readonly message: string }
    | { readonly status: 'stale'; readonly message: string }
    | { readonly status: 'error'; readonly message: string }
    | {
          readonly status: 'inserted';
          readonly message: string;
          readonly notebookUri: string;
          readonly cellsInserted: number;
          readonly artifactAuthorization?: InsertedArtifactAuthorization;
      }
    | {
          readonly status: 'created';
          readonly message: string;
          readonly notebookUri: string;
          readonly cellsInserted: number;
          readonly artifactAuthorization?: InsertedArtifactAuthorization;
      };

export interface NotebookAnalysisServiceOptions {
    readonly now?: () => number;
}

interface ValueQuickPickItem<T> extends QuickPickItem {
    readonly value: T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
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

function boundText(text: string, maxLength: number): string {
    return text.length > maxLength ? `${text.slice(0, Math.max(0, maxLength - 3))}...` : text;
}

function cloneJson(value: unknown): unknown {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    try {
        return JSON.parse(JSON.stringify(value)) as unknown;
    } catch {
        if (Array.isArray(value)) {
            return value.map((entry) => cloneJson(entry));
        }
        if (isPlainObject(value)) {
            const result: Record<string, unknown> = {};
            for (const [key, entry] of Object.entries(value)) {
                result[key] = cloneJson(entry);
            }
            return result;
        }
        return undefined;
    }
}

function normalizePathString(path: string): string {
    const replaced = path.replace(/\\/g, '/');
    const parts: string[] = [];
    for (const segment of replaced.split('/')) {
        if (!segment || segment === '.') {
            continue;
        }
        if (segment === '..') {
            parts.pop();
        } else {
            parts.push(segment);
        }
    }
    return `/${parts.join('/')}`;
}

function artifactResourceKey(uri: string): string {
    const trimmed = uri.trim();
    try {
        const parsed = new URI(trimmed);
        if (parsed.scheme === 'file') {
            return normalizePathString(parsed.path.toString());
        }
    } catch {
        // plain path fallback below
    }
    if (trimmed.startsWith('/')) {
        return normalizePathString(trimmed);
    }
    return trimmed;
}

function analysisTargetSnapshot(target: unknown): AnalysisTargetSnapshot | undefined {
    if (!target || typeof target !== 'object') {
        return undefined;
    }
    const candidate = target as { id?: unknown; revision?: unknown; displayName?: unknown };
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
    const revision = typeof candidate.revision === 'string' ? candidate.revision.trim() : '';
    const displayName = typeof candidate.displayName === 'string' ? candidate.displayName.trim() : '';
    if (!id || !revision || !displayName) {
        return undefined;
    }
    return { id, revision, displayName };
}

function analysisTargetsEqual(first: AnalysisTargetSnapshot | undefined, second: AnalysisTargetSnapshot | undefined): boolean {
    if (!first || !second) {
        return first === second;
    }
    return first.id === second.id && first.revision === second.revision && first.displayName === second.displayName;
}

function localFilePathKey(uri: string): string | undefined {
    const trimmed = uri.trim();
    if (!trimmed) {
        return undefined;
    }
    try {
        const parsed = new URI(trimmed);
        if (parsed.scheme !== 'file') {
            return undefined;
        }
        return normalizePathString(parsed.path.toString());
    } catch {
        return undefined;
    }
}

function singleLineReason(error: unknown, fallback: string): string {
    let text = '';
    if (error instanceof Error) {
        text = error.message;
    } else if (typeof error === 'string') {
        text = error;
    }
    const normalized = text
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return boundText(normalized || fallback, 240);
}

function boundedString(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return undefined;
    }
    return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function validateArtifactShape(
    value: unknown,
    label: string
): { ok: true; artifact: NukeAnalysisArtifact } | { ok: false; reason: string } {
    if (!isPlainObject(value)) {
        return { ok: false, reason: `${label} must be an artifact object.` };
    }
    const uri = boundedString(value.uri, 4_096);
    const kind = boundedString(value.kind, 200);
    if (!uri || !kind) {
        return { ok: false, reason: `${label} requires non-empty uri and kind fields.` };
    }
    if (value.revision !== undefined && typeof value.revision !== 'string') {
        return { ok: false, reason: `${label}.revision must be a string when present.` };
    }
    if (value.size !== undefined && (typeof value.size !== 'number' || !Number.isFinite(value.size) || value.size < 0)) {
        return { ok: false, reason: `${label}.size must be a non-negative number when present.` };
    }
    if (value.displayName !== undefined && typeof value.displayName !== 'string') {
        return { ok: false, reason: `${label}.displayName must be a string when present.` };
    }
    return {
        ok: true,
        artifact: {
            uri,
            kind,
            ...(typeof value.revision === 'string' ? { revision: value.revision } : {}),
            ...(typeof value.size === 'number' ? { size: value.size } : {}),
            ...(typeof value.displayName === 'string' && value.displayName.trim()
                ? { displayName: value.displayName.trim().slice(0, 300) }
                : {})
        }
    };
}

/** Parse/validate explicit `nuke.notebook.insertAnalysis` args. */
export function parseInsertAnalysisArgs(input: unknown): ParseInsertAnalysisArgsResult {
    if (input === undefined || input === null) {
        return { ok: true };
    }
    if (!isPlainObject(input)) {
        return { ok: false, reason: 'Insert Analysis arguments must be an object.' };
    }
    const recipeId = boundedString(input.recipeId, 200);
    if (!recipeId) {
        return { ok: false, reason: 'Insert Analysis requires a recipeId.' };
    }
    const artifactResult = validateArtifactShape(input.artifact, 'artifact');
    if (!artifactResult.ok) {
        return artifactResult;
    }
    if (input.destination !== undefined && input.destination !== 'insert' && input.destination !== 'new') {
        return { ok: false, reason: 'destination must be "insert" or "new" when present.' };
    }
    return {
        ok: true,
        args: {
            recipeId,
            artifact: artifactResult.artifact,
            ...(input.destination === 'insert' || input.destination === 'new' ? { destination: input.destination } : {})
        }
    };
}

/** Validate a recipe preview against the requested recipe/artifact and bounds. */
export function validateAnalysisPreview(raw: unknown, request: AnalysisPreviewValidationRequest): AnalysisPreviewValidation {
    if (!isPlainObject(raw)) {
        return { ok: false, reason: 'Analysis preview must be an object.' };
    }
    if (raw.recipeId !== request.recipe.id) {
        return { ok: false, reason: 'Analysis preview recipeId does not match the selected recipe.' };
    }
    if (raw.recipeVersion !== request.recipe.version) {
        return { ok: false, reason: 'Analysis preview recipeVersion does not match the selected recipe.' };
    }
    const title = boundedString(raw.title, ANALYSIS_LIMITS.maxTitleLength + 1);
    if (!title || title.length > ANALYSIS_LIMITS.maxTitleLength) {
        return { ok: false, reason: `Analysis preview title must be 1-${ANALYSIS_LIMITS.maxTitleLength} characters.` };
    }
    const origin = boundedString(raw.origin, ANALYSIS_LIMITS.maxOriginLength + 1);
    if (!origin || origin.length > ANALYSIS_LIMITS.maxOriginLength) {
        return { ok: false, reason: `Analysis preview origin must be 1-${ANALYSIS_LIMITS.maxOriginLength} characters.` };
    }
    const previewArtifactResult = validateArtifactShape(raw.artifact, 'preview artifact');
    if (!previewArtifactResult.ok) {
        return previewArtifactResult;
    }
    const previewArtifact = previewArtifactResult.artifact;
    if (previewArtifact.kind !== request.artifact.kind) {
        return { ok: false, reason: 'Analysis preview artifact kind does not match the requested artifact.' };
    }
    const expectedKey = request.canonicalArtifactUri ?? request.artifact.uri;
    if (artifactResourceKey(previewArtifact.uri) !== artifactResourceKey(expectedKey)) {
        return { ok: false, reason: 'Analysis preview artifact URI does not match the requested workspace artifact.' };
    }
    if (!Array.isArray(raw.cells)) {
        return { ok: false, reason: 'Analysis preview cells must be an array.' };
    }
    if (raw.cells.length === 0) {
        return { ok: false, reason: 'Analysis preview contains no cells.' };
    }
    if (raw.cells.length > ANALYSIS_LIMITS.maxCells) {
        return { ok: false, reason: `Analysis preview exceeds the ${ANALYSIS_LIMITS.maxCells}-cell limit.` };
    }
    const cells: ValidatedAnalysisCell[] = [];
    for (let index = 0; index < raw.cells.length; index += 1) {
        const rawCell = raw.cells[index];
        if (!isPlainObject(rawCell)) {
            return { ok: false, reason: `Analysis preview cell ${index + 1} must be an object.` };
        }
        if (Object.prototype.hasOwnProperty.call(rawCell, 'outputs')) {
            return { ok: false, reason: `Analysis preview cell ${index + 1} must not include outputs.` };
        }
        if (rawCell.kind !== 'markdown' && rawCell.kind !== 'code') {
            return { ok: false, reason: `Analysis preview cell ${index + 1} kind must be markdown or code.` };
        }
        if (typeof rawCell.source !== 'string') {
            return { ok: false, reason: `Analysis preview cell ${index + 1} source must be a string.` };
        }
        if (utf8ByteLength(rawCell.source) > ANALYSIS_LIMITS.maxCellSourceBytes) {
            return { ok: false, reason: `Analysis preview cell ${index + 1} source exceeds the size limit.` };
        }
        cells.push({ kind: rawCell.kind, source: rawCell.source });
    }
    if (!Array.isArray(raw.dependencies)) {
        return { ok: false, reason: 'Analysis preview dependencies must be an array.' };
    }
    if (raw.dependencies.length > ANALYSIS_LIMITS.maxDependencies) {
        return { ok: false, reason: `Analysis preview exceeds the ${ANALYSIS_LIMITS.maxDependencies}-dependency limit.` };
    }
    const dependencies: string[] = [];
    for (const entry of raw.dependencies) {
        if (typeof entry !== 'string') {
            return { ok: false, reason: 'Analysis preview dependencies must be strings.' };
        }
        const dependency = entry.trim();
        if (!dependency || dependency.length > ANALYSIS_LIMITS.maxDependencyLength) {
            return { ok: false, reason: `Analysis preview dependencies must be 1-${ANALYSIS_LIMITS.maxDependencyLength} characters.` };
        }
        dependencies.push(dependency);
    }
    const warnings: string[] = [];
    if (raw.warnings !== undefined) {
        if (!Array.isArray(raw.warnings) || raw.warnings.length > ANALYSIS_LIMITS.maxWarnings) {
            return { ok: false, reason: `Analysis preview warnings must be an array of at most ${ANALYSIS_LIMITS.maxWarnings} entries.` };
        }
        for (const entry of raw.warnings) {
            if (typeof entry !== 'string') {
                return { ok: false, reason: 'Analysis preview warnings must be strings.' };
            }
            const warning = entry.trim();
            if (!warning || warning.length > ANALYSIS_LIMITS.maxWarningLength) {
                return { ok: false, reason: `Analysis preview warnings must be 1-${ANALYSIS_LIMITS.maxWarningLength} characters.` };
            }
            warnings.push(warning);
        }
    }
    let provenance: Record<string, unknown> | undefined;
    if (raw.provenance !== undefined) {
        if (!isPlainObject(raw.provenance)) {
            return { ok: false, reason: 'Analysis preview provenance must be an object.' };
        }
        const sanitized = sanitizeOptionalProvenance(raw.provenance);
        if (sanitized) {
            provenance = sanitized;
        }
    }
    let openArtifactCommandId: string | undefined;
    if (raw.openArtifactCommandId !== undefined) {
        if (
            typeof raw.openArtifactCommandId !== 'string' ||
            !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(raw.openArtifactCommandId.trim())
        ) {
            return { ok: false, reason: 'Analysis preview openArtifactCommandId is invalid.' };
        }
        openArtifactCommandId = raw.openArtifactCommandId.trim();
    }
    const artifact: NukeAnalysisArtifact = {
        ...request.artifact,
        uri: request.canonicalArtifactUri ?? request.artifact.uri,
        kind: request.artifact.kind,
        ...((request.artifact.revision ?? previewArtifact.revision)
            ? { revision: request.artifact.revision ?? previewArtifact.revision }
            : {}),
        ...((request.artifact.size ?? previewArtifact.size) ? { size: request.artifact.size ?? previewArtifact.size } : {}),
        ...((request.artifact.displayName ?? previewArtifact.displayName)
            ? { displayName: request.artifact.displayName ?? previewArtifact.displayName }
            : {})
    };
    const preview: ValidatedAnalysisPreview = {
        recipeId: request.recipe.id,
        recipeVersion: request.recipe.version,
        title,
        origin,
        artifact,
        dependencies,
        cells,
        ...(provenance ? { provenance } : {}),
        warnings,
        ...(openArtifactCommandId ? { openArtifactCommandId } : {})
    };
    const protocolPreview: NukeAnalysisRecipePreview = {
        recipeId: preview.recipeId,
        recipeVersion: preview.recipeVersion,
        title: preview.title,
        origin: preview.origin,
        artifact: preview.artifact,
        dependencies: [...preview.dependencies],
        cells: preview.cells.map((cell) => ({ kind: cell.kind, source: cell.source })),
        ...(preview.provenance ? { provenance: cloneJson(preview.provenance) as Record<string, unknown> } : {}),
        warnings: [...preview.warnings],
        ...(preview.openArtifactCommandId ? { openArtifactCommandId: preview.openArtifactCommandId } : {})
    };
    return { ok: true, preview, protocolPreview };
}

/** Call recipe.preview and validate the bounded result; failures are bounded user-facing reasons. */
export async function previewAnalysis(
    recipe: NukeAnalysisRecipe,
    request: NukeAnalysisRecipePreviewRequest,
    canonicalArtifactUri?: string
): Promise<AnalysisPreviewValidation> {
    let raw: unknown;
    try {
        raw = await recipe.preview(request);
    } catch {
        return { ok: false, reason: 'The analysis recipe could not generate a preview for this artifact.' };
    }
    return validateAnalysisPreview(raw, {
        recipe,
        artifact: request.artifact,
        ...(canonicalArtifactUri ? { canonicalArtifactUri } : {})
    });
}

/** Fingerprint helper re-exported for analysis tests/callers. */
export function artifactFingerprint(stat: unknown): ArtifactFingerprint | undefined {
    return artifactFingerprintFromStat(stat as Parameters<typeof artifactFingerprintFromStat>[0]);
}

/** Convert validated preview cells into Theia CellData with no outputs. */
export function buildAnalysisCells(preview: Pick<ValidatedAnalysisPreview, 'cells'>): CellData[] {
    return preview.cells.map((cell) => ({
        source: cell.source,
        language: cell.kind === 'markdown' ? 'markdown' : 'python',
        cellKind: cell.kind === 'markdown' ? CellKind.Markup : CellKind.Code,
        outputs: [],
        metadata: {}
    }));
}

export interface AnalysisProvenanceInput {
    readonly preview: ValidatedAnalysisPreview;
    readonly relativeArtifactPath: string;
    readonly capturedAt: number;
    readonly targetDisplayName?: string;
}

/** Build bounded, path-free, non-secret namespaced provenance. */
export function buildAnalysisProvenance(input: AnalysisProvenanceInput): Record<string, unknown> {
    const relativePath = input.relativeArtifactPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!relativePath || relativePath.split('/').includes('..')) {
        return {};
    }
    const capturedAt = Number.isFinite(input.capturedAt) ? new Date(input.capturedAt).toISOString() : undefined;
    const provenance: Record<string, unknown> = {
        schemaVersion: 1,
        recipeId: input.preview.recipeId,
        recipeVersion: input.preview.recipeVersion,
        title: input.preview.title,
        origin: input.preview.origin,
        artifactKind: input.preview.artifact.kind,
        artifactPath: relativePath,
        ...(capturedAt ? { capturedAt } : {}),
        ...(input.targetDisplayName ? { targetDisplayName: input.targetDisplayName } : {}),
        dependencies: [...input.preview.dependencies],
        ...(input.preview.provenance ? { recipeProvenance: input.preview.provenance } : {})
    };
    return sanitizeOptionalProvenance(provenance) ?? {};
}

/**
 * The Theia `vscode.ipynb` serializer keeps the raw ipynb document wrapper in
 * `NotebookData.metadata` (`{ cells, metadata, nbformat, nbformat_minor }`).
 * Namespaced notebook metadata must be merged into the inner `metadata` object
 * or the serializer drops it on save.
 */
function analysisMetadataHost(metadata: Record<string, unknown>): Record<string, unknown> {
    if (typeof metadata.nbformat === 'number' && isPlainObject(metadata.metadata)) {
        return metadata.metadata;
    }
    return metadata;
}

/** Merge namespaced provenance into existing document metadata without mutating either input. */
export function buildAnalysisDocumentMetadata(
    existingMetadata: Record<string, unknown> | undefined,
    provenance: Record<string, unknown>
): NotebookDocumentMetadata {
    const sanitized = sanitizeOptionalProvenance(provenance);
    const base = isPlainObject(existingMetadata) ? (cloneJson(existingMetadata) as Record<string, unknown>) : {};
    if (!sanitized) {
        return base;
    }
    const host = analysisMetadataHost(base);
    const existingNamespace = isPlainObject(host[NUKE_NOTEBOOK_METADATA_NAMESPACE])
        ? (cloneJson(host[NUKE_NOTEBOOK_METADATA_NAMESPACE]) as Record<string, unknown>)
        : {};
    host[NUKE_NOTEBOOK_METADATA_NAMESPACE] = {
        ...existingNamespace,
        version: NUKE_NOTEBOOK_PROVENANCE_VERSION,
        provenance: sanitized
    };
    return base;
}

/** Remove only the optional provenance payload while preserving other metadata and namespaces. */
export function stripOptionalProvenance(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
    const base = isPlainObject(metadata) ? (cloneJson(metadata) as Record<string, unknown>) : {};
    const host = analysisMetadataHost(base);
    if (!isPlainObject(host[NUKE_NOTEBOOK_METADATA_NAMESPACE])) {
        return base;
    }
    const namespace = { ...(host[NUKE_NOTEBOOK_METADATA_NAMESPACE] as Record<string, unknown>) };
    delete namespace.provenance;
    if (Object.keys(namespace).length === 0) {
        delete host[NUKE_NOTEBOOK_METADATA_NAMESPACE];
    } else {
        host[NUKE_NOTEBOOK_METADATA_NAMESPACE] = namespace;
    }
    return base;
}

export interface BuildAnalysisInsertionOptions {
    readonly index: number;
    readonly preview: Pick<ValidatedAnalysisPreview, 'cells'>;
    readonly existingMetadata?: Record<string, unknown>;
    readonly provenance?: Record<string, unknown>;
}

/**
 * Build one insertion batch: a single CellEditType.Replace with no outputs
 * and, when provenance survives sanitization, one DocumentMetadata edit.
 */
export function buildAnalysisInsertionEdits(options: BuildAnalysisInsertionOptions): CellEditOperation[] {
    if (!Number.isInteger(options.index) || options.index < 0) {
        throw new Error('Insertion index must be a non-negative integer.');
    }
    const cells = buildAnalysisCells(options.preview);
    const edits: CellEditOperation[] = [
        {
            editType: CellEditType.Replace,
            index: options.index,
            count: 0,
            cells
        }
    ];
    if (options.provenance) {
        const sanitized = sanitizeOptionalProvenance(options.provenance);
        if (sanitized) {
            edits.push({
                editType: CellEditType.DocumentMetadata,
                metadata: buildAnalysisDocumentMetadata(options.existingMetadata, sanitized)
            });
        }
    }
    return edits;
}

/** Snapshot document identity, selected anchor and source revision for stale detection. */
export function createAnalysisAnchor(
    model: NotebookModelIdentityLike,
    tracker: NotebookDocumentIdentityTracker,
    workspaceId: string,
    selectedHandle?: number
): AnalysisDocumentAnchor {
    tracker.syncModelSources(model);
    const ref = tracker.getDocumentRef(workspaceId, model);
    const documentKey = `${ref.workspaceId}::${ref.modelId}`;
    const revision = tracker.getDocumentRevision(model);
    let selectedCell: NotebookModelIdentityLike['cells'][number] | undefined;
    let insertIndex = model.cells.length;
    if (selectedHandle !== undefined) {
        const index = model.cells.findIndex((cell) => cell.handle === selectedHandle);
        if (index >= 0) {
            selectedCell = model.cells[index];
            insertIndex = index + 1;
        }
    }
    const cellId = selectedCell ? extractCellId(selectedCell) : undefined;
    const sourceVersion = selectedCell !== undefined ? tracker.getCellSourceVersion(model, selectedCell.handle) : undefined;
    return {
        documentKey,
        modelId: ref.modelId,
        workspaceId: ref.workspaceId,
        uri: ref.uri,
        revision,
        ...(selectedCell !== undefined ? { selectedHandle: selectedCell.handle } : {}),
        ...(cellId ? { selectedCellId: cellId } : {}),
        ...(sourceVersion !== undefined ? { selectedSourceVersion: sourceVersion } : {}),
        insertIndex
    };
}

/** Compare a preview snapshot with current artifact/document state before insertion. */
export function checkAnalysisSessionFresh(
    session: Pick<AnalysisPreviewSession, 'fingerprint' | 'anchor' | 'notebookUri' | 'target' | 'targetConfirmed'>,
    current: AnalysisFreshnessCurrent
): AnalysisFreshnessResult {
    const reasons: string[] = [];
    if (!current.fingerprint || !artifactFingerprintsEqual(session.fingerprint, current.fingerprint)) {
        reasons.push('The artifact changed or is no longer available; refresh the preview.');
    }
    if (session.notebookUri && current.notebookUri && session.notebookUri !== current.notebookUri) {
        reasons.push('The target notebook changed; preview the analysis again.');
    }
    if ((session.targetConfirmed === true) !== (current.targetConfirmed === true)) {
        reasons.push('The interpreter confirmation changed; preview the analysis again.');
    } else if (!analysisTargetsEqual(session.target, current.target)) {
        reasons.push('The interpreter target changed; preview the analysis again.');
    }
    if (session.anchor) {
        const currentAnchor = current.anchor;
        if (!currentAnchor) {
            reasons.push('The target notebook was closed or changed; preview the analysis again.');
        } else {
            if (session.anchor.documentKey !== currentAnchor.documentKey || session.anchor.modelId !== currentAnchor.modelId) {
                reasons.push('The notebook document model changed; preview the analysis again.');
            }
            if (session.anchor.revision !== currentAnchor.revision) {
                reasons.push('The notebook changed after the preview was created; preview the analysis again.');
            }
            if (
                session.anchor.selectedHandle !== currentAnchor.selectedHandle ||
                session.anchor.selectedSourceVersion !== currentAnchor.selectedSourceVersion ||
                session.anchor.selectedCellId !== currentAnchor.selectedCellId ||
                session.anchor.insertIndex !== currentAnchor.insertIndex
            ) {
                reasons.push('The insertion anchor changed after the preview was created; preview the analysis again.');
            }
        }
    }
    return { fresh: reasons.length === 0, reasons };
}

export interface AnalysisPreviewMessageInput {
    readonly preview: ValidatedAnalysisPreview;
    readonly relativeArtifactPath: string;
    readonly canonicalArtifactUri: string;
    readonly targetNotebookLabel: string;
    readonly insertionLabel: string;
    readonly targetDisplayName?: string;
    readonly canInsert: boolean;
}

/** Bounded textual preview used by the confirmation message. */
export function formatAnalysisPreviewMessage(input: AnalysisPreviewMessageInput): string {
    const lines: string[] = [];
    lines.push(`Analysis preview: ${input.preview.title}`);
    lines.push(`File: ${input.relativeArtifactPath} (${input.canonicalArtifactUri})`);
    lines.push(`Origin: ${input.preview.origin}`);
    lines.push(`Recipe: ${input.preview.recipeId} v${input.preview.recipeVersion}`);
    lines.push(`Target notebook: ${input.targetNotebookLabel}`);
    lines.push(`Insertion: ${input.insertionLabel}`);
    lines.push(`Interpreter: ${input.targetDisplayName ?? 'Not selected yet'}`);
    lines.push(`Expected dependencies: ${input.preview.dependencies.length > 0 ? input.preview.dependencies.join(', ') : 'None listed'}`);
    if (input.preview.warnings.length > 0) {
        lines.push(`Warnings: ${input.preview.warnings.map((warning) => boundText(warning, 200)).join(' | ')}`);
    }
    lines.push(`Cells: ${input.preview.cells.length}`);
    for (let index = 0; index < input.preview.cells.length; index += 1) {
        const cell = input.preview.cells[index];
        lines.push(`--- ${cell.kind === 'markdown' ? 'Markdown' : 'Python'} cell ${index + 1} ---`);
        lines.push(cell.source);
    }
    lines.push('Nothing has been inserted, executed, installed or launched yet.');
    return boundText(lines.join('\n'), ANALYSIS_LIMITS.maxPreviewChars);
}

@injectable()
export class NotebookAnalysisService {
    @inject(NukeAnalysisRecipeRegistry)
    protected readonly registry: NukeAnalysisRecipeRegistry;

    @inject(NotebookService)
    protected readonly notebookService: NotebookService;

    @inject(NotebookCreationService)
    protected readonly notebookCreationService: NotebookCreationService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(QuickPickService)
    protected readonly quickPickService: QuickPickService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(NukeCoreService)
    @optional()
    protected readonly nukeCore?: NukeCoreService;

    @inject(NotebookSessionService)
    @optional()
    protected readonly sessionService?: NotebookSessionService;

    @inject(NotebookArtifactService)
    protected readonly artifactService: NotebookArtifactService;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    @inject(NotebookAnalysisReviewDialog)
    @optional()
    protected readonly reviewDialog?: NotebookAnalysisReviewDialog;

    protected readonly identity = new NotebookDocumentIdentityTracker();
    protected readonly now: () => number;

    constructor() {
        this.now = () => Date.now();
    }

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

    protected activeEditor(): NotebookEditorWidget | undefined {
        const widget = resolveSelectedNotebookWidget(this.shell);
        if (!widget) {
            return undefined;
        }
        return widget as unknown as NotebookEditorWidget;
    }

    protected selectedHandleForEditor(editor: NotebookEditorWidget | undefined): number | undefined {
        if (!editor) {
            return undefined;
        }
        try {
            const selected = editor.viewModel?.selectedCell;
            return typeof selected?.handle === 'number' ? selected.handle : undefined;
        } catch {
            return undefined;
        }
    }

    protected async resolveAnalysisTarget(model: NotebookModel | undefined): Promise<ResolvedAnalysisTarget> {
        if (model) {
            try {
                const state = this.sessionService?.getSessionState?.(model.uri);
                if (state?.targetConfirmed === true) {
                    const target = analysisTargetSnapshot(state.target);
                    if (target) {
                        return { target, confirmed: true };
                    }
                }
            } catch {
                // fall back to Core selected target
            }
        }
        try {
            const targets = await this.nukeCore?.listPythonTargets?.({ searchWorkspace: true });
            if (targets?.selectedTargetId) {
                const selected = targets.targets.find((target) => target.id === targets.selectedTargetId);
                const target = analysisTargetSnapshot(selected);
                if (target) {
                    return { target, confirmed: false };
                }
            }
        } catch {
            // no selected target available
        }
        return { confirmed: false };
    }

    protected async chooseRecipeAndArtifact(): Promise<
        { ok: true; recipe: NukeAnalysisRecipe; artifact: NukeAnalysisArtifact } | { ok: false; cancelled?: boolean; message?: string }
    > {
        const recipes = this.registry.list();
        if (recipes.length === 0) {
            return { ok: false, cancelled: true, message: 'No analysis recipes are registered in this workspace.' };
        }
        const recipeItems: Array<ValueQuickPickItem<string>> = recipes.map((recipe) => ({
            label: recipe.label,
            description: `${recipe.ownerExtension} · v${recipe.version}`,
            detail: recipe.id,
            value: recipe.id
        }));
        const pickedRecipe = await this.quickPickService.show<ValueQuickPickItem<string>>(recipeItems, {
            title: 'Insert Analysis: Choose Recipe',
            placeholder: 'Choose a registered analysis recipe'
        });
        if (!pickedRecipe) {
            return { ok: false, cancelled: true };
        }
        const recipe = this.registry.find(pickedRecipe.value);
        if (!recipe) {
            return { ok: false, message: 'The selected analysis recipe is no longer registered.' };
        }
        const file = await this.fileDialogService.showOpenDialog({
            title: 'Insert Analysis: Choose Workspace Artifact',
            canSelectMany: false,
            canSelectFiles: true,
            canSelectFolders: false
        });
        if (!file) {
            return { ok: false, cancelled: true };
        }
        if (!(file instanceof URI) || file.scheme !== 'file') {
            return { ok: false, message: 'Choose a file workspace artifact.' };
        }
        let normalizedFile = file;
        try {
            normalizedFile = file.normalizePath();
        } catch {
            // Keep the selected URI when path normalization is unavailable.
        }
        const selected = await this.resolveArtifactSelection(recipe, normalizedFile);
        if (!selected.ok) {
            return selected;
        }
        return { ok: true, recipe, artifact: selected.artifact };
    }

    protected safeCanHandle(recipe: NukeAnalysisRecipe, artifact: NukeAnalysisArtifact): boolean {
        try {
            return recipe.canHandle(artifact) === true;
        } catch {
            return false;
        }
    }

    /**
     * Resolve one explicitly chosen local file through the recipe's
     * domain-owned resolver. The resolver must keep the selected path and
     * return a valid descriptor accepted by `canHandle`. Legacy recipes
     * without a resolver retain only exact recipe-id kind compatibility.
     */
    protected async resolveArtifactSelection(
        recipe: NukeAnalysisRecipe,
        file: URI
    ): Promise<{ ok: true; artifact: NukeAnalysisArtifact } | { ok: false; message: string }> {
        const selectionUri = file.toString();
        const displayName = file.path.base;
        const selectionPathKey = localFilePathKey(selectionUri);
        if (selectionPathKey === undefined) {
            return { ok: false, message: 'Choose a local workspace file.' };
        }
        if (this.registry.find(recipe.id) !== recipe) {
            return { ok: false, message: 'The selected analysis recipe is no longer registered. Choose the recipe again.' };
        }
        if (typeof recipe.resolveArtifact === 'function') {
            let raw: unknown;
            try {
                raw = await recipe.resolveArtifact({ uri: selectionUri, displayName });
            } catch (error) {
                return {
                    ok: false,
                    message: singleLineReason(error, `Recipe "${recipe.label}" did not accept this workspace artifact.`)
                };
            }
            if (this.registry.find(recipe.id) !== recipe) {
                return { ok: false, message: 'The selected analysis recipe was replaced. Choose the recipe again.' };
            }
            if (raw === undefined || raw === null) {
                return { ok: false, message: `Recipe "${recipe.label}" did not accept this workspace artifact.` };
            }
            const validated = validateAnalysisArtifactDescriptor(raw);
            if (!validated.ok) {
                return {
                    ok: false,
                    message: boundText(`Recipe "${recipe.label}" returned an invalid artifact descriptor: ${validated.reason}`, 240)
                };
            }
            const descriptor = validated.artifact;
            const descriptorPathKey = localFilePathKey(descriptor.uri);
            if (descriptorPathKey === undefined || descriptorPathKey !== selectionPathKey) {
                return {
                    ok: false,
                    message: `Recipe "${recipe.label}" must keep the selected local workspace file.`
                };
            }
            const artifact: NukeAnalysisArtifact = {
                ...descriptor,
                uri: selectionUri,
                ...(descriptor.displayName === undefined ? { displayName } : {})
            };
            if (!this.safeCanHandle(recipe, artifact)) {
                return { ok: false, message: `Recipe "${recipe.label}" does not support this workspace artifact.` };
            }
            return { ok: true, artifact };
        }
        const exactIdArtifact: NukeAnalysisArtifact = { uri: selectionUri, kind: recipe.id, displayName };
        if (this.safeCanHandle(recipe, exactIdArtifact)) {
            return { ok: true, artifact: exactIdArtifact };
        }
        return {
            ok: false,
            message: `Recipe "${recipe.label}" does not provide generic file selection. Open this artifact from its domain extension.`
        };
    }

    protected async resolveInput(input: unknown): Promise<
        | {
              ok: true;
              recipe: NukeAnalysisRecipe;
              artifact: NukeAnalysisArtifact;
              destination?: 'insert' | 'new';
          }
        | { ok: false; cancelled?: boolean; message?: string }
    > {
        const parsed = parseInsertAnalysisArgs(input);
        if (!parsed.ok) {
            return { ok: false, message: parsed.reason };
        }
        if (!parsed.args) {
            const selected = await this.chooseRecipeAndArtifact();
            if (!selected.ok) {
                return selected;
            }
            return { ok: true, recipe: selected.recipe, artifact: selected.artifact };
        }
        const recipe = this.registry.find(parsed.args.recipeId);
        if (!recipe) {
            return { ok: false, message: `Analysis recipe "${parsed.args.recipeId}" is not registered.` };
        }
        let canHandle = false;
        try {
            canHandle = recipe.canHandle(parsed.args.artifact);
        } catch {
            canHandle = false;
        }
        if (!canHandle) {
            return { ok: false, message: `Recipe "${recipe.label}" does not support this artifact kind.` };
        }
        return {
            ok: true,
            recipe,
            artifact: parsed.args.artifact,
            ...(parsed.args.destination ? { destination: parsed.args.destination } : {})
        };
    }

    protected buildPreviewSession(
        recipe: NukeAnalysisRecipe,
        canonicalArtifact: NukeAnalysisArtifact,
        validation: ArtifactValidationResult & { ok: true },
        validated: Extract<AnalysisPreviewValidation, { ok: true }>,
        editor: NotebookEditorWidget | undefined,
        model: NotebookModel | undefined,
        resolvedTarget: ResolvedAnalysisTarget,
        destination: 'insert' | 'new' | undefined
    ): AnalysisPreviewSession {
        const selectedHandle = this.selectedHandleForEditor(editor);
        const anchor =
            model && destination !== 'new'
                ? createAnalysisAnchor(model as unknown as NotebookModelIdentityLike, this.identity, this.workspaceId(), selectedHandle)
                : undefined;
        return {
            recipeId: recipe.id,
            recipeVersion: recipe.version,
            artifact: canonicalArtifact,
            canonicalArtifactUri: validation.canonicalUri,
            relativeArtifactPath: validation.relativePath,
            absolutePath: validation.path,
            workspaceRoot: validation.rootPath,
            fingerprint: validation.fingerprint,
            ...(resolvedTarget.target ? { target: resolvedTarget.target } : {}),
            targetConfirmed: resolvedTarget.confirmed,
            ...(model ? { notebookUri: model.uri.toString() } : {}),
            ...(anchor ? { anchor } : {}),
            preview: validated.preview,
            protocolPreview: validated.protocolPreview,
            ...(destination ? { destination } : {}),
            capturedAt: this.now()
        };
    }

    protected resolveRootLabel(rootPath: string): string {
        let roots: ReadonlyArray<{ resource?: URI }> = [];
        try {
            roots = this.workspaceService?.tryGetRoots?.() ?? [];
        } catch {
            roots = [];
        }
        const normalizedRoot = normalizePathString(rootPath);
        let matched: { resource?: URI } | undefined;
        let matchedIndex = -1;
        for (let index = 0; index < roots.length; index += 1) {
            const resource = roots[index]?.resource;
            if (!resource) {
                continue;
            }
            let resourcePath = '';
            try {
                resourcePath = resource.path?.toString?.() ?? '';
            } catch {
                resourcePath = '';
            }
            if (resourcePath && normalizePathString(resourcePath) === normalizedRoot) {
                matched = roots[index];
                matchedIndex = index;
                break;
            }
        }
        if (matched?.resource) {
            try {
                const uniqueName = this.workspaceService?.getRootName?.(matched.resource);
                if (typeof uniqueName === 'string' && uniqueName.trim()) {
                    return uniqueName.trim();
                }
            } catch {
                // fall back to configured or basename label
            }
            try {
                const configuredName = this.workspaceService?.getConfiguredRootName?.(matched.resource);
                if (typeof configuredName === 'string' && configuredName.trim()) {
                    return configuredName.trim();
                }
            } catch {
                // fall back to basename label
            }
        }
        const segments = normalizedRoot.split('/').filter(Boolean);
        const base = segments.length > 0 ? segments[segments.length - 1] : '/';
        if (roots.length > 1 && matchedIndex >= 0) {
            return `${base} (root ${matchedIndex + 1} of ${roots.length})`;
        }
        return base || 'Workspace';
    }

    protected resolveNotebookLocation(
        uri: URI
    ): { readonly relativePath: string; readonly rootPath: string; readonly rootCount: number } | undefined {
        if (uri.scheme !== 'file') {
            return undefined;
        }
        const notebookPath = normalizePathString(uri.path.toString());
        const roots: string[] = [];
        try {
            for (const root of this.workspaceService?.tryGetRoots?.() ?? []) {
                const resource = root?.resource;
                if (resource?.scheme !== 'file') {
                    continue;
                }
                try {
                    roots.push(normalizePathString(resource.path.toString()));
                } catch {
                    // ignore malformed root resources
                }
            }
        } catch {
            roots.length = 0;
        }
        if (roots.length === 0) {
            const resource = this.workspaceService?.workspace?.resource;
            if (resource?.scheme === 'file') {
                try {
                    roots.push(normalizePathString(resource.path.toString()));
                } catch {
                    // no workspace-relative path available
                }
            }
        }
        let matchedRoot = '';
        for (const root of roots) {
            const contained = root === '/' ? notebookPath.startsWith('/') : notebookPath === root || notebookPath.startsWith(`${root}/`);
            if (contained && root.length > matchedRoot.length) {
                matchedRoot = root;
            }
        }
        if (!matchedRoot || notebookPath === matchedRoot) {
            return undefined;
        }
        const relativePath =
            matchedRoot === '/' ? notebookPath.replace(/^\/+/, '') : notebookPath.slice(matchedRoot.length).replace(/^\/+/, '');
        return relativePath ? { relativePath, rootPath: matchedRoot, rootCount: roots.length } : undefined;
    }

    protected resolveTargetNotebookLabel(targetModel: NotebookModel | undefined, creatingNew: boolean): string {
        if (creatingNew || !targetModel) {
            return 'New Jupyter Notebook';
        }
        try {
            const uri = targetModel.uri;
            const location = this.resolveNotebookLocation(uri);
            if (location) {
                if (location.rootCount > 1) {
                    return `${this.resolveRootLabel(location.rootPath)}/${location.relativePath}`;
                }
                return location.relativePath;
            }
            return uri.path.base || 'Untitled notebook';
        } catch {
            return 'Untitled notebook';
        }
    }

    protected buildReviewModel(
        preview: ValidatedAnalysisPreview,
        validation: ArtifactValidationResult & { ok: true },
        session: AnalysisPreviewSession,
        targetModel: NotebookModel | undefined,
        destination: 'insert' | 'new' | undefined,
        canInsert: boolean,
        canNew: boolean,
        resolvedTarget: ResolvedAnalysisTarget
    ): NotebookAnalysisReviewModel {
        const creatingNew = destination === 'new' || !targetModel || !canInsert;
        const notebookLabel = this.resolveTargetNotebookLabel(targetModel, creatingNew);
        const selectedCell = canInsert && session.anchor?.selectedHandle !== undefined;
        const position = session.anchor?.insertIndex;
        const insertionLabel = canInsert
            ? selectedCell
                ? `Insert below the selected cell (${position ?? 0})`
                : 'Insert at the end of the notebook (no cell selected)'
            : 'New untitled notebook';
        const destinationLabel = canInsert
            ? selectedCell
                ? `Insert into ${notebookLabel} below cell ${position ?? 0}`
                : `Insert into ${notebookLabel} at the end`
            : 'Create a new untitled notebook';
        return buildNotebookAnalysisReviewModel({
            preview,
            relativeArtifactPath: validation.relativePath,
            rootLabel: this.resolveRootLabel(validation.rootPath),
            notebookLabel,
            insertionLabel,
            destinationLabel,
            interpreterLabel: creatingNew || !resolvedTarget.confirmed ? 'Suggested environment' : 'Notebook interpreter',
            interpreter: resolvedTarget.target?.displayName ?? 'Not selected yet',
            canInsert,
            canNew,
            insertLabel: ANALYSIS_CONFIRM_ACTIONS.INSERT,
            newLabel: ANALYSIS_CONFIRM_ACTIONS.NEW,
            cancelLabel: ANALYSIS_CONFIRM_ACTIONS.CANCEL
        });
    }

    protected async showReview(
        model: NotebookAnalysisReviewModel,
        returnFocus?: HTMLElement
    ): Promise<{ ok: true; choice: NotebookAnalysisReviewChoice } | { ok: false; message: string }> {
        if (!this.reviewDialog) {
            return { ok: false, message: 'The analysis review dialog is unavailable in this view.' };
        }
        try {
            const choice = await this.reviewDialog.showReview(model, returnFocus ? { returnFocus } : undefined);
            if (choice === 'insert' && model.canInsert) {
                return { ok: true, choice: 'insert' };
            }
            if (choice === 'new' && model.canNew) {
                return { ok: true, choice: 'new' };
            }
            return { ok: true, choice: 'cancel' };
        } catch {
            return { ok: false, message: 'The analysis review dialog could not be shown.' };
        }
    }

    /**
     * Preview, confirm and insert a registered analysis recipe. Never runs
     * cells, installs packages or launches simulations.
     */
    async insertAnalysis(input?: unknown): Promise<AnalysisInsertOutcome> {
        const returnFocus =
            typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
        const resolved = await this.resolveInput(input);
        if (!resolved.ok) {
            if (resolved.message) {
                await this.messageService.warn(boundText(resolved.message, 240));
                return { status: 'error', message: boundText(resolved.message, 240) };
            }
            return { status: 'cancelled', message: 'Analysis insertion cancelled; nothing was changed.' };
        }
        const recipe = resolved.recipe;
        const validation = await this.artifactService.validateArtifact(resolved.artifact.uri);
        if (!validation.ok) {
            await this.messageService.warn(boundText(validation.message, 240));
            return { status: 'error', message: boundText(validation.message, 240) };
        }
        const canonicalArtifact: NukeAnalysisArtifact = {
            ...resolved.artifact,
            uri: validation.canonicalUri
        };
        const editor = this.activeEditor();
        const model = editor?.model;
        if (resolved.destination === 'insert' && !model) {
            const message = 'Open a notebook to insert analysis cells, or choose New Jupyter Notebook.';
            await this.messageService.warn(message);
            return { status: 'error', message };
        }
        let effectiveDestination = resolved.destination;
        let previewed: Extract<AnalysisPreviewValidation, { ok: true }> | undefined;
        let session: AnalysisPreviewSession | undefined;
        let choice: NotebookAnalysisReviewChoice = 'cancel';
        for (let attempt = 0; attempt < 2; attempt += 1) {
            if (this.registry.find(recipe.id) !== recipe) {
                const message = 'The analysis recipe is no longer registered. Choose it again.';
                await this.messageService.warn(message);
                return { status: 'error', message };
            }
            const previewModel = effectiveDestination === 'new' ? undefined : model;
            if (effectiveDestination === 'insert' && !previewModel) {
                const message = 'Open a notebook to insert analysis cells.';
                await this.messageService.warn(message);
                return { status: 'error', message };
            }
            const resolvedTarget = await this.resolveAnalysisTarget(previewModel);
            const targetDisplayName = resolvedTarget.target?.displayName;
            const previewRequest: NukeAnalysisRecipePreviewRequest = {
                artifact: canonicalArtifact,
                workspaceRoot: validation.rootPath,
                ...(previewModel ? { notebookUri: previewModel.uri.toString() } : {}),
                ...(targetDisplayName ? { targetDisplayName } : {})
            };
            const currentPreview = await previewAnalysis(recipe, previewRequest, validation.canonicalUri);
            if (!currentPreview.ok) {
                await this.messageService.warn(boundText(currentPreview.reason, 240));
                return { status: 'error', message: boundText(currentPreview.reason, 240) };
            }
            if (this.registry.find(recipe.id) !== recipe) {
                const message = 'The analysis recipe was replaced while preparing the preview. Choose it again.';
                await this.messageService.warn(message);
                return { status: 'error', message };
            }
            const currentSession = this.buildPreviewSession(
                recipe,
                canonicalArtifact,
                validation,
                currentPreview,
                previewModel ? editor : undefined,
                previewModel,
                resolvedTarget,
                effectiveDestination
            );
            const canInsert = !!model && effectiveDestination !== 'new';
            const canNew = effectiveDestination !== 'insert';
            const reviewModel = this.buildReviewModel(
                currentPreview.preview,
                validation,
                currentSession,
                model,
                effectiveDestination,
                canInsert,
                canNew,
                resolvedTarget
            );
            const reviewed = await this.showReview(reviewModel, returnFocus);
            if (!reviewed.ok) {
                await this.messageService.warn(boundText(reviewed.message, 240));
                return { status: 'error', message: boundText(reviewed.message, 240) };
            }
            if (reviewed.choice === 'cancel') {
                return { status: 'cancelled', message: 'Analysis preview cancelled; nothing was changed.' };
            }
            if (reviewed.choice === 'new' && effectiveDestination !== 'new') {
                effectiveDestination = 'new';
                if (model) {
                    // Generated paths differ for a new untitled notebook; get a fresh preview.
                    continue;
                }
            }
            previewed = currentPreview;
            session = currentSession;
            choice = reviewed.choice;
            break;
        }
        if (!previewed || !session) {
            const message = 'The analysis preview could not be prepared.';
            await this.messageService.warn(message);
            return { status: 'error', message };
        }
        if (choice === 'insert' && !model) {
            const message = 'Open a notebook to insert analysis cells.';
            await this.messageService.warn(message);
            return { status: 'error', message };
        }
        if (this.registry.find(recipe.id) !== recipe) {
            return this.stale('The analysis recipe was replaced while the preview was open. Preview the analysis again.');
        }

        const freshValidation = await this.artifactService.validateArtifact(validation.canonicalUri);
        if (!freshValidation.ok) {
            return this.stale(`The artifact is no longer available. Preview the analysis again.`);
        }
        if (!artifactFingerprintsEqual(session.fingerprint, freshValidation.fingerprint)) {
            return this.stale('The artifact changed while the preview was open. Preview the analysis again.');
        }
        if (recipe.revalidate) {
            let accepted = false;
            try {
                accepted = await recipe.revalidate(canonicalArtifact, previewed.protocolPreview);
            } catch {
                accepted = false;
            }
            if (!accepted) {
                return this.stale('The analysis recipe no longer accepts this artifact. Preview the analysis again.');
            }
        }

        if (choice === 'insert') {
            const currentEditor = this.activeEditor();
            const currentModel = currentEditor?.model;
            if (!currentEditor || !currentModel) {
                return this.stale('The target notebook was closed. Preview the analysis again.');
            }
            if (typeof this.notebookService?.getNotebookEditorModel === 'function') {
                const live = this.notebookService.getNotebookEditorModel(currentModel.uri);
                if (live && live !== currentModel) {
                    return this.stale('The notebook was reopened. Preview the analysis again.');
                }
            }
            const currentTarget = await this.resolveAnalysisTarget(currentModel);
            const liveEditor = this.activeEditor();
            if (!liveEditor || liveEditor.model !== currentModel) {
                return this.stale('The target notebook changed while the preview was open. Preview the analysis again.');
            }
            const currentAnchor = createAnalysisAnchor(
                currentModel as unknown as NotebookModelIdentityLike,
                this.identity,
                this.workspaceId(),
                this.selectedHandleForEditor(liveEditor)
            );
            const freshness = checkAnalysisSessionFresh(session, {
                fingerprint: freshValidation.fingerprint,
                anchor: currentAnchor,
                notebookUri: currentModel.uri.toString(),
                target: currentTarget.target,
                targetConfirmed: currentTarget.confirmed
            });
            if (!freshness.fresh) {
                return this.stale(freshness.reasons[0] ?? 'The notebook changed while the preview was open. Preview the analysis again.');
            }
            if (currentModel.readOnly) {
                const message = 'The notebook is read-only; analysis cells were not inserted.';
                await this.messageService.warn(message);
                return { status: 'error', message };
            }
            const provenance = buildAnalysisProvenance({
                preview: previewed.preview,
                relativeArtifactPath: freshValidation.relativePath,
                capturedAt: this.now(),
                ...(currentTarget.target?.displayName ? { targetDisplayName: currentTarget.target.displayName } : {})
            });
            const edits = buildAnalysisInsertionEdits({
                index: currentAnchor.insertIndex,
                preview: previewed.preview,
                existingMetadata: currentModel.metadata,
                provenance
            });
            try {
                currentModel.applyEdits(edits, true);
                currentModel.dirty = true;
            } catch {
                const message = 'Analysis cells could not be inserted into the notebook.';
                await this.messageService.warn(message);
                return { status: 'error', message };
            }
            const notebookUri = currentModel.uri.toString();
            const baseMessage = `Inserted ${previewed.preview.cells.length} analysis cells into ${currentModel.uri.path.base}. Nothing was executed.`;
            const authorization = await this.registerArtifactAuthorization(previewed.preview, freshValidation);
            await this.offerOpenArtifact(baseMessage, authorization);
            return {
                status: 'inserted',
                message: baseMessage,
                notebookUri,
                cellsInserted: previewed.preview.cells.length,
                ...(authorization ? { artifactAuthorization: authorization } : {})
            };
        }

        // New Jupyter Notebook flow.
        const currentTarget = await this.resolveAnalysisTarget(undefined);
        const freshness = checkAnalysisSessionFresh(session, {
            fingerprint: freshValidation.fingerprint,
            target: currentTarget.target,
            targetConfirmed: currentTarget.confirmed
        });
        if (!freshness.fresh) {
            return this.stale(
                freshness.reasons[0] ?? 'The interpreter target changed while the preview was open. Preview the analysis again.'
            );
        }
        const newProvenance = buildAnalysisProvenance({
            preview: previewed.preview,
            relativeArtifactPath: freshValidation.relativePath,
            capturedAt: this.now(),
            ...(currentTarget.target?.displayName ? { targetDisplayName: currentTarget.target.displayName } : {})
        });
        const created = await this.createNewNotebookWithAnalysis(previewed.preview, newProvenance);
        if (created.kind === 'cancelled') {
            return { status: 'cancelled', message: created.message };
        }
        if (created.kind === 'error') {
            await this.messageService.warn(boundText(created.message, 240));
            return { status: 'error', message: boundText(created.message, 240) };
        }
        const authorization = await this.registerArtifactAuthorization(previewed.preview, freshValidation);
        await this.offerOpenArtifact(created.message, authorization);
        return {
            status: 'created',
            message: created.message,
            notebookUri: created.notebookUri,
            cellsInserted: previewed.preview.cells.length,
            ...(authorization ? { artifactAuthorization: authorization } : {})
        };
    }

    protected async stale(message: string): Promise<AnalysisInsertOutcome> {
        const bounded = boundText(message, 240);
        await this.messageService.warn(bounded);
        return { status: 'stale', message: bounded };
    }

    protected async createNewNotebookWithAnalysis(
        preview: ValidatedAnalysisPreview,
        provenance: Record<string, unknown>
    ): Promise<
        | { kind: 'created'; notebookUri: string; message: string }
        | { kind: 'cancelled'; message: string }
        | { kind: 'error'; message: string }
    > {
        try {
            const { model } = await this.notebookCreationService.createUntitledNotebook({
                includeInitialCell: false,
                prepare: (created) => {
                    const edits = buildAnalysisInsertionEdits({
                        index: 0,
                        preview,
                        existingMetadata: created.metadata,
                        provenance
                    });
                    created.applyEdits(edits, true);
                }
            });
            return {
                kind: 'created',
                notebookUri: model.uri.toString(),
                message: `Created a new notebook with ${preview.cells.length} analysis cells. Save it as a .ipynb file. Nothing was executed.`
            };
        } catch {
            return { kind: 'error', message: 'The new analysis notebook could not be created.' };
        }
    }

    protected async registerArtifactAuthorization(
        preview: ValidatedAnalysisPreview,
        validation: ArtifactValidationResult & { ok: true }
    ): Promise<InsertedArtifactAuthorization | undefined> {
        const commandId = preview.openArtifactCommandId;
        if (!commandId || !this.artifactService || typeof this.artifactService.registerArtifactAction !== 'function') {
            return undefined;
        }
        try {
            this.artifactService.allowCommand?.(commandId);
            const invokeArgs = [validation.canonicalUri];
            const registered = await this.artifactService.registerArtifactAction({
                uri: validation.canonicalUri,
                commandId,
                invokeArgs
            });
            if (!registered.ok) {
                return undefined;
            }
            return {
                commandId,
                uri: validation.canonicalUri,
                invokeArgs,
                authorizationToken: registered.authorizationToken,
                expiresAt: registered.expiresAt
            };
        } catch {
            return undefined;
        }
    }

    /** Open an artifact only through its preview-issued, single-use authorization. */
    async openAuthorizedArtifact(
        authorization: InsertedArtifactAuthorization
    ): Promise<{ ok: boolean; message: string; commandId?: string; result?: unknown }> {
        const result = await this.artifactService.openArtifact({
            uri: authorization.uri,
            commandId: authorization.commandId,
            invokeArgs: [...authorization.invokeArgs],
            authorizationToken: authorization.authorizationToken
        });
        if (!result.ok) {
            await this.messageService.warn(boundText(result.message, 240));
            return { ok: false, message: result.message };
        }
        return { ok: true, message: result.message, commandId: result.commandId, result: result.result };
    }

    protected async offerOpenArtifact(message: string, authorization: InsertedArtifactAuthorization | undefined): Promise<void> {
        if (!authorization) {
            await this.messageService.info(message);
            return;
        }
        const selected = await this.messageService.info(message, ANALYSIS_CONFIRM_ACTIONS.OPEN_ARTIFACT);
        if (selected === ANALYSIS_CONFIRM_ACTIONS.OPEN_ARTIFACT) {
            await this.openAuthorizedArtifact(authorization);
        }
    }
}
