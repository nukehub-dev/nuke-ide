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
 * Pure magnetic-field view state, loader lifecycle, surface options and
 * legend metadata. No DOM, three.js, React or Theia imports so request
 * supersession, caching, invalidation, failure retention and range/legend
 * formatting are unit-testable in Node.
 *
 * The loader is per-editor and caches the validated field response for one
 * source generation until reload, environment invalidation, clearWoutDataGroup
 * or disposal. One request is active at a time; completions are tokenized by
 * source epoch + request id and ignored after supersession, boundary switch,
 * invalidation, reselection-in-flight completion duplication or disposal.
 */

import type { WoutSnapshot } from '../../common/wout-protocol';
import { decodeWoutField, validateWoutFieldForSnapshot, type WoutField } from '../../common/wout-field-protocol';
import { computeWoutFieldRange, woutFieldLegendGradient, type WoutFieldRange } from './wout-field-surface';
import { formatWoutNumber } from './wout-viewer-model';

export const WOUT_FIELD_GEOMETRY_BASENAME_PATTERN = /^wout_[0-9a-f]{64}\.vtp$/;
export const WOUT_FIELD_ERROR_MAX_CHARS = 240;

export class WoutFieldViewError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'WoutFieldViewError';
    }
}

export interface WoutFieldSurfaceLevel {
    /** Zero-based position in snapshot.levels. */
    readonly arrayIndex: number;
    /** Geometry full-grid row index (WoutLevel.index). */
    readonly levelIndex: number;
    readonly s: number;
    /** Select option label: `s = 0.5612 · row 55`. */
    readonly optionLabel: string;
    /** Full surface label with level number: `Level 3 · s = 0.5612 · row 55`. */
    readonly label: string;
}

export interface WoutFieldLegend {
    readonly quantity: '|B|';
    readonly unit: string;
    readonly interpolationCode: string;
    readonly interpolationLabel: string;
    readonly gradient: string;
    readonly range: WoutFieldRange;
    readonly minLabel: string;
    readonly maxLabel: string;
    readonly rangeLabel: string;
    readonly constant: boolean;
    readonly constantNote?: string;
    readonly surface: WoutFieldSurfaceLevel;
    readonly surfaceLabel: string;
    readonly selectedSurfaceLabel: string;
}

export type WoutFieldLoaderStatus = 'boundary' | 'loading' | 'ready' | 'error';

export interface WoutFieldLoaderSource {
    readonly sourcePath: string;
    readonly snapshot: WoutSnapshot;
    readonly sourceGeneration: number;
}

export interface WoutFieldLoaderState {
    readonly source: WoutFieldLoaderSource | undefined;
    /** Active/requested interior geometry row; undefined for Boundary. */
    readonly selectedLevelIndex: number | undefined;
    readonly status: WoutFieldLoaderStatus;
    /** Cached validated field for the current source (retained across Boundary switches). */
    readonly field: WoutField | undefined;
    readonly range: WoutFieldRange | undefined;
    readonly error: string | undefined;
    readonly pendingLevelIndex: number | undefined;
    /** Eligible surface row whose load/decode/render failed; keeps the selectable option visible while in error. */
    readonly failedLevelIndex: number | undefined;
    readonly requestId: number;
}

export interface WoutFieldLoaderOptions {
    /**
     * Raw RPC response is decoded strictly with `decodeWoutField` before use;
     * keep this raw `unknown` so malformed/older backend payloads fail closed.
     */
    readonly loadField: (sourcePath: string, geometryBasename: string) => Promise<unknown>;
    readonly onChange?: (state: WoutFieldLoaderState) => void;
}

export interface WoutFieldLoader {
    getState: () => WoutFieldLoaderState;
    setSource: (source: WoutFieldLoaderSource | undefined) => void;
    /** Explicit interior surface selection (Boundary is selected with boundary()). */
    load: (levelIndex: number) => void;
    /** Change the selected interior surface, reusing cached or in-flight field data. */
    reselect: (levelIndex: number) => void;
    boundary: () => void;
    invalidate: () => void;
    dispose: () => void;
    isDisposed: () => boolean;
}

export function boundWoutFieldErrorMessage(
    error: unknown,
    fallback = 'Could not load interior field magnitudes; boundary geometry remains active.'
): string {
    const raw =
        error instanceof Error
            ? error.message
            : typeof error === 'string'
              ? error
              : error === undefined || error === null
                ? ''
                : String(error);
    const singleLine = raw.replace(/\s+/g, ' ').trim();
    const message = singleLine.length > 0 ? singleLine : fallback;
    return message.length > WOUT_FIELD_ERROR_MAX_CHARS ? `${message.slice(0, WOUT_FIELD_ERROR_MAX_CHARS - 3)}...` : message;
}

/**
 * Extract and validate the exact geometry artifact basename
 * `/^wout_[0-9a-f]{64}\.vtp$/` from a snapshot's private VTP path. The
 * returned value is always a basename with no path components.
 */
export function woutFieldArtifactBasename(vtkPath: string): string {
    if (typeof vtkPath !== 'string' || vtkPath.length === 0 || vtkPath.includes('\0')) {
        throw new WoutFieldViewError(
            'The geometry artifact path is missing or invalid; reload the equilibrium before loading field magnitudes.'
        );
    }
    if (/(^|[\\/])\.\.([\\/]|$)/.test(vtkPath)) {
        throw new WoutFieldViewError(
            'The geometry artifact path contains a traversal segment; reload the equilibrium before loading field magnitudes.'
        );
    }
    const normalized = vtkPath.replace(/\\/g, '/');
    const base = normalized.slice(normalized.lastIndexOf('/') + 1);
    if (!WOUT_FIELD_GEOMETRY_BASENAME_PATTERN.test(base)) {
        throw new WoutFieldViewError(
            'The geometry artifact does not match the expected wout_<sha256>.vtp basename; reload the equilibrium before loading field magnitudes.'
        );
    }
    return base;
}

/** Eligible interior geometry levels (exclude axis row 0 and outer boundary row ns-1). */
export function woutFieldSurfaceLevels(snapshot: WoutSnapshot): readonly WoutFieldSurfaceLevel[] {
    const levels: WoutFieldSurfaceLevel[] = [];
    snapshot.levels.forEach((level, arrayIndex) => {
        if (!(level.index > 0 && level.index < snapshot.ns - 1)) {
            return;
        }
        const optionLabel = `s = ${formatWoutNumber(level.s)} · row ${level.index}`;
        levels.push({
            arrayIndex,
            levelIndex: level.index,
            s: level.s,
            optionLabel,
            label: `Level ${arrayIndex + 1} · ${optionLabel}`
        });
    });
    return levels.sort((left, right) => left.levelIndex - right.levelIndex);
}

function formatTesla(value: number): string {
    return `${formatWoutNumber(value, 4)} T`;
}

/** Pure legend/range metadata for the active interior field surface. */
export function buildWoutFieldLegend(snapshot: WoutSnapshot, field: WoutField, levelIndex: number): WoutFieldLegend {
    const mismatch = validateWoutFieldForSnapshot(field, snapshot);
    if (mismatch) {
        throw new WoutFieldViewError(mismatch);
    }
    const surface = woutFieldSurfaceLevels(snapshot).find((level) => level.levelIndex === levelIndex);
    if (!surface) {
        throw new WoutFieldViewError(`Surface row ${levelIndex} is not an eligible interior field surface.`);
    }
    const range = computeWoutFieldRange(field);
    const minLabel = `min ${formatTesla(range.minT)}`;
    const maxLabel = `max ${formatTesla(range.maxT)}`;
    const constantNote = range.constant ? `Constant |B| = ${formatTesla(range.minT)} across the sampled interior surfaces.` : undefined;
    const interpolationLabel = field.interpolation.replace('-', ' ');
    return {
        quantity: '|B|',
        unit: field.unit,
        interpolationCode: field.interpolation,
        interpolationLabel,
        gradient: woutFieldLegendGradient(),
        range,
        minLabel,
        maxLabel,
        rangeLabel: `Fixed range: ${minLabel} · ${maxLabel}`,
        constant: range.constant,
        ...(constantNote !== undefined ? { constantNote } : {}),
        surface,
        surfaceLabel: surface.label,
        selectedSurfaceLabel: `Selected surface: ${surface.optionLabel}`
    };
}

export interface WoutFieldSelectOption {
    readonly levelIndex: number;
}

/**
 * Select value mirrored by the field surface dropdown. A failed surface row
 * stays selected while error is displayed so choosing Boundary fires a real
 * change event and clears the error instead of being a no-op.
 */
export function woutFieldSelectValue(
    state: Pick<WoutFieldLoaderState, 'status' | 'selectedLevelIndex' | 'failedLevelIndex'>,
    fieldLevels: readonly WoutFieldSelectOption[]
): string {
    const hasOption = (levelIndex: number | undefined): levelIndex is number =>
        levelIndex !== undefined && fieldLevels.some((level) => level.levelIndex === levelIndex);
    if (state.status === 'error') {
        return hasOption(state.failedLevelIndex) ? String(state.failedLevelIndex) : 'boundary';
    }
    return hasOption(state.selectedLevelIndex) ? String(state.selectedLevelIndex) : 'boundary';
}

/** Boundary-derived clip caps must be suppressed while a field surface replaces the outer boundary. */
export function shouldSuppressWoutBoundaryClipCaps(hasActiveFieldSurface: boolean): boolean {
    return hasActiveFieldSurface === true;
}

/** Identify outer-boundary cap meshes created by the base clipping path. */
export function isWoutBoundaryDerivedClipCap(object: { readonly userData?: Record<string, unknown> } | undefined | null): boolean {
    return object?.userData?.['role'] === 'clip-cap';
}

export type WoutContextRestoreRepaint = 'none' | 'reapply-clip' | 'update';

export interface WoutContextRestorePlan {
    readonly repaint: WoutContextRestoreRepaint;
    readonly refreshFieldRenderer: boolean;
}

/**
 * Decide how the on-demand viewer repaints after WebGL context restoration:
 * a mounted scene re-applies clipping and repaints (refreshing the active field
 * mesh renderer state), while a pending React-only state just updates once.
 */
export function planWoutContextRestore(options: {
    readonly disposed: boolean;
    readonly hasDataGroup: boolean;
    readonly hasFieldSurface: boolean;
}): WoutContextRestorePlan {
    if (options.disposed) {
        return { repaint: 'none', refreshFieldRenderer: false };
    }
    if (options.hasDataGroup) {
        return { repaint: 'reapply-clip', refreshFieldRenderer: options.hasFieldSurface === true };
    }
    return { repaint: 'update', refreshFieldRenderer: false };
}

function initialState(): WoutFieldLoaderState {
    return {
        source: undefined,
        selectedLevelIndex: undefined,
        status: 'boundary',
        field: undefined,
        range: undefined,
        error: undefined,
        pendingLevelIndex: undefined,
        failedLevelIndex: undefined,
        requestId: 0
    };
}

/**
 * Per-editor field loader state machine. Explicit surface selection starts at
 * most one request per source; existing cache serves later selections and
 * Boundary switches without backend calls.
 */
export function createWoutFieldLoader(options: WoutFieldLoaderOptions): WoutFieldLoader {
    let state = initialState();
    let disposed = false;
    let sourceEpoch = 0;
    let requestSequence = 0;
    interface ActiveRequest {
        readonly id: number;
        readonly epoch: number;
        readonly source: WoutFieldLoaderSource;
        readonly levelIndex: number;
    }
    let activeRequest: ActiveRequest | undefined;

    const emit = (): void => {
        if (disposed || !options.onChange) {
            return;
        }
        try {
            options.onChange(state);
        } catch {
            // A throwing consumer listener must not corrupt loader progress.
        }
    };

    const update = (next: WoutFieldLoaderState): void => {
        state = next;
        emit();
    };

    const isCurrentRequest = (request: ActiveRequest): boolean =>
        !disposed && activeRequest === request && request.epoch === sourceEpoch && state.source === request.source;

    const failRequest = (request: ActiveRequest, error: unknown): void => {
        if (!isCurrentRequest(request)) {
            return;
        }
        activeRequest = undefined;
        update({
            ...state,
            status: 'error',
            selectedLevelIndex: undefined,
            pendingLevelIndex: undefined,
            field: undefined,
            range: undefined,
            failedLevelIndex: state.selectedLevelIndex ?? request.levelIndex,
            error: boundWoutFieldErrorMessage(error)
        });
    };

    const succeedRequest = (request: ActiveRequest, rawField: unknown): void => {
        if (!isCurrentRequest(request)) {
            return;
        }
        activeRequest = undefined;
        const source = state.source;
        if (!source) {
            return;
        }
        const requestedLevelIndex = state.selectedLevelIndex ?? request.levelIndex;
        let field: WoutField;
        try {
            field = decodeWoutField(rawField);
        } catch (error) {
            update({
                ...state,
                status: 'error',
                selectedLevelIndex: undefined,
                pendingLevelIndex: undefined,
                field: undefined,
                range: undefined,
                failedLevelIndex: requestedLevelIndex,
                error: boundWoutFieldErrorMessage(error)
            });
            return;
        }
        const mismatch = validateWoutFieldForSnapshot(field, source.snapshot);
        if (mismatch) {
            update({
                ...state,
                status: 'error',
                selectedLevelIndex: undefined,
                pendingLevelIndex: undefined,
                field: undefined,
                range: undefined,
                failedLevelIndex: requestedLevelIndex,
                error: boundWoutFieldErrorMessage(mismatch)
            });
            return;
        }
        let range: WoutFieldRange;
        try {
            range = computeWoutFieldRange(field);
        } catch (error) {
            update({
                ...state,
                status: 'error',
                selectedLevelIndex: undefined,
                pendingLevelIndex: undefined,
                field: undefined,
                range: undefined,
                failedLevelIndex: requestedLevelIndex,
                error: boundWoutFieldErrorMessage(error)
            });
            return;
        }
        const selectedLevelIndex = requestedLevelIndex;
        const eligible = woutFieldSurfaceLevels(source.snapshot).some((level) => level.levelIndex === selectedLevelIndex);
        if (!eligible) {
            update({
                ...state,
                status: 'error',
                selectedLevelIndex: undefined,
                pendingLevelIndex: undefined,
                field: undefined,
                range: undefined,
                failedLevelIndex: selectedLevelIndex,
                error: boundWoutFieldErrorMessage(`Surface row ${selectedLevelIndex} is not an eligible interior field surface.`)
            });
            return;
        }
        update({
            ...state,
            status: 'ready',
            field,
            range,
            error: undefined,
            pendingLevelIndex: undefined,
            failedLevelIndex: undefined,
            selectedLevelIndex
        });
    };

    const selectSurface = (levelIndex: number): void => {
        if (disposed) {
            return;
        }
        const source = state.source;
        if (!source) {
            return;
        }
        const eligible = woutFieldSurfaceLevels(source.snapshot).some((level) => level.levelIndex === levelIndex);
        if (!eligible) {
            update({
                ...state,
                status: 'error',
                selectedLevelIndex: undefined,
                pendingLevelIndex: undefined,
                failedLevelIndex: levelIndex,
                error: boundWoutFieldErrorMessage(
                    `Surface row ${levelIndex} is not an eligible interior field surface; choose Boundary or an interior surface.`
                )
            });
            return;
        }
        if (activeRequest && activeRequest.epoch === sourceEpoch && activeRequest.source === source) {
            // Dedupe/reselect while the same source request is in flight: keep
            // the single request and retarget the selected surface.
            update({
                ...state,
                status: 'loading',
                selectedLevelIndex: levelIndex,
                pendingLevelIndex: levelIndex,
                error: undefined,
                failedLevelIndex: undefined,
                requestId: activeRequest.id
            });
            return;
        }
        if (state.field !== undefined) {
            update({
                ...state,
                status: 'ready',
                selectedLevelIndex: levelIndex,
                pendingLevelIndex: undefined,
                error: undefined,
                failedLevelIndex: undefined
            });
            return;
        }
        let geometryBasename: string;
        try {
            geometryBasename = woutFieldArtifactBasename(source.snapshot.vtkPath);
        } catch (error) {
            update({
                ...state,
                status: 'error',
                selectedLevelIndex: undefined,
                pendingLevelIndex: undefined,
                field: undefined,
                range: undefined,
                failedLevelIndex: levelIndex,
                error: boundWoutFieldErrorMessage(error)
            });
            return;
        }
        const id = ++requestSequence;
        const epoch = sourceEpoch;
        const request: ActiveRequest = { id, epoch, source, levelIndex };
        activeRequest = request;
        update({
            ...state,
            status: 'loading',
            selectedLevelIndex: levelIndex,
            pendingLevelIndex: levelIndex,
            error: undefined,
            failedLevelIndex: undefined,
            requestId: id
        });
        let promise: Promise<unknown>;
        try {
            promise = options.loadField(source.sourcePath, geometryBasename);
        } catch (error) {
            failRequest(request, error);
            return;
        }
        try {
            promise.then(
                (field) => succeedRequest(request, field),
                (error) => failRequest(request, error)
            );
        } catch (error) {
            failRequest(request, error);
        }
    };

    return {
        getState: () => state,
        setSource: (source) => {
            if (disposed) {
                return;
            }
            sourceEpoch++;
            const id = ++requestSequence;
            activeRequest = undefined;
            state = {
                source: source ? { ...source } : undefined,
                selectedLevelIndex: undefined,
                status: 'boundary',
                field: undefined,
                range: undefined,
                error: undefined,
                pendingLevelIndex: undefined,
                failedLevelIndex: undefined,
                requestId: id
            };
            emit();
        },
        load: (levelIndex) => {
            selectSurface(levelIndex);
        },
        reselect: (levelIndex) => {
            selectSurface(levelIndex);
        },
        boundary: () => {
            if (disposed) {
                return;
            }
            const changed =
                state.selectedLevelIndex !== undefined ||
                state.status !== 'boundary' ||
                state.error !== undefined ||
                state.pendingLevelIndex !== undefined ||
                state.failedLevelIndex !== undefined ||
                activeRequest !== undefined;
            if (activeRequest) {
                activeRequest = undefined;
                requestSequence++;
            }
            if (!changed) {
                return;
            }
            update({
                ...state,
                status: 'boundary',
                selectedLevelIndex: undefined,
                pendingLevelIndex: undefined,
                failedLevelIndex: undefined,
                error: undefined,
                requestId: requestSequence
            });
        },
        invalidate: () => {
            if (disposed) {
                return;
            }
            sourceEpoch++;
            const id = ++requestSequence;
            activeRequest = undefined;
            state = {
                source: undefined,
                selectedLevelIndex: undefined,
                status: 'boundary',
                field: undefined,
                range: undefined,
                error: undefined,
                pendingLevelIndex: undefined,
                failedLevelIndex: undefined,
                requestId: id
            };
            emit();
        },
        dispose: () => {
            if (disposed) {
                return;
            }
            disposed = true;
            sourceEpoch++;
            activeRequest = undefined;
            state = {
                source: undefined,
                selectedLevelIndex: undefined,
                status: 'boundary',
                field: undefined,
                range: undefined,
                error: undefined,
                pendingLevelIndex: undefined,
                failedLevelIndex: undefined,
                requestId: ++requestSequence
            };
        },
        isDisposed: () => disposed
    };
}
