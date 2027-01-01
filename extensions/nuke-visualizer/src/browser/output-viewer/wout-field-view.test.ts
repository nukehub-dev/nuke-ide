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

import { describe, expect, it, vi } from 'vitest';
import type { WoutField } from '../../common/wout-field-protocol';
import { WOUT_FIELD_ANGLES_PER_PERIOD, WOUT_FIELD_THETA_COUNT } from '../../common/wout-field-protocol';
import type { WoutSnapshot } from '../../common/wout-protocol';
import { woutRzOffset } from '../../common/wout-protocol';
import {
    boundWoutFieldErrorMessage,
    buildWoutFieldLegend,
    createWoutFieldLoader,
    isWoutBoundaryDerivedClipCap,
    planWoutContextRestore,
    shouldSuppressWoutBoundaryClipCaps,
    WOUT_FIELD_GEOMETRY_BASENAME_PATTERN,
    WoutFieldViewError,
    woutFieldArtifactBasename,
    woutFieldSelectValue,
    woutFieldSurfaceLevels,
    type WoutFieldLoaderState
} from './wout-field-view';

const GEOMETRY_BASENAME = `wout_${'a'.repeat(64)}.vtp`;
const VTP_PATH = `/private/nuke-visualizer/wout/${GEOMETRY_BASENAME}`;
const NFP = 3;
const ANGLES = WOUT_FIELD_ANGLES_PER_PERIOD;
const THETA = WOUT_FIELD_THETA_COUNT;
const LEVELS = [
    { index: 0, s: 0 },
    { index: 1, s: 1 / 8 },
    { index: 2, s: 2 / 8 },
    { index: 4, s: 4 / 8 },
    { index: 8, s: 1 }
];

function snapshot(overrides: Partial<WoutSnapshot> = {}): WoutSnapshot {
    const rz = new Array(ANGLES * THETA * LEVELS.length * 2);
    for (let angle = 0; angle < ANGLES; angle++) {
        for (let theta = 0; theta < THETA; theta++) {
            for (let level = 0; level < LEVELS.length; level++) {
                const offset = woutRzOffset(THETA, LEVELS.length, angle, theta, level);
                rz[offset] = 5 + level + 0.01 * theta + 0.002 * angle;
                rz[offset + 1] = 1 + 0.02 * theta + 0.003 * angle - 0.1 * level;
            }
        }
    }
    return {
        version: 1,
        vtkPath: VTP_PATH,
        nfp: NFP,
        ns: 9,
        periodDeg: 360 / NFP,
        ierFlag: 0,
        levels: LEVELS,
        anglesPerPeriod: ANGLES,
        thetaCount: THETA,
        rz,
        profiles: { s: Array.from({ length: 9 }, (_value, index) => index / 8) },
        warnings: [],
        ...overrides
    };
}

function field(rows: readonly number[] = [1, 2, 4], digest = 'b'.repeat(64), constantValue?: number): WoutField {
    return {
        version: 1,
        digest,
        ns: 9,
        nfp: NFP,
        samples: { angles: ANGLES, theta: THETA },
        rows,
        interpolation: 'linear-half-grid',
        unit: 'T',
        magnitudes: Array.from({ length: ANGLES }, (_angle, angle) =>
            Array.from({ length: THETA }, (_theta, theta) =>
                rows.map((_row, row) => constantValue ?? 1 + row + 0.001 * angle + 0.0001 * theta)
            )
        )
    };
}

function deferred<T>(): {
    readonly promise: Promise<T>;
    readonly resolve: (value: T) => void;
    readonly reject: (reason: unknown) => void;
} {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function source(overrides: Partial<{ sourceGeneration: number; sourcePath: string; snapshot: WoutSnapshot }> = {}) {
    return {
        sourcePath: overrides.sourcePath ?? '/workspace/wout_three_period.nc',
        snapshot: overrides.snapshot ?? snapshot(),
        sourceGeneration: overrides.sourceGeneration ?? 4
    };
}

describe('WOUT field view helpers', () => {
    it('extracts and validates the exact geometry artifact wout_<sha256>.vtp basename', () => {
        expect(WOUT_FIELD_GEOMETRY_BASENAME_PATTERN.test(GEOMETRY_BASENAME)).toBe(true);
        expect(woutFieldArtifactBasename(VTP_PATH)).toBe(GEOMETRY_BASENAME);
        expect(woutFieldArtifactBasename(GEOMETRY_BASENAME)).toBe(GEOMETRY_BASENAME);
        expect(woutFieldArtifactBasename(`C:\\private\\wout\\${GEOMETRY_BASENAME}`)).toBe(GEOMETRY_BASENAME);
        expect(woutFieldArtifactBasename(VTP_PATH)).not.toMatch(/[/\\]/);

        for (const invalid of [
            '',
            `/private/${'a'.repeat(64)}.vtp`,
            `/private/wout_${'A'.repeat(64)}.vtp`,
            `/private/wout_${'a'.repeat(63)}.vtp`,
            `/private/wout_${'a'.repeat(65)}.vtp`,
            `/private/wout_${'g'.repeat(64)}.vtp`,
            `/private/wout_${'a'.repeat(64)}.vtp/`,
            `/private/../wout_${'a'.repeat(64)}.vtp`,
            `/private/not-wout.vtp`,
            `\0${VTP_PATH}`
        ]) {
            expect(() => woutFieldArtifactBasename(invalid), invalid).toThrow(WoutFieldViewError);
        }
    });

    it('lists only interior surface levels sorted by row with option and full labels', () => {
        const levels = woutFieldSurfaceLevels(snapshot());
        expect(levels.map((level) => level.levelIndex)).toEqual([1, 2, 4]);
        expect(levels.map((level) => level.arrayIndex)).toEqual([1, 2, 3]);
        expect(levels[0].optionLabel).toBe('s = 0.125 · row 1');
        expect(levels[0].label).toBe('Level 2 · s = 0.125 · row 1');
        expect(levels.every((level) => level.s > 0 && level.s < 1)).toBe(true);
        // Sorting is by geometry row even when snapshot levels are out of order.
        const shuffled = snapshot({
            levels: [LEVELS[4], LEVELS[2], LEVELS[0], LEVELS[3], LEVELS[1]]
        });
        expect(woutFieldSurfaceLevels(shuffled).map((level) => level.levelIndex)).toEqual([1, 2, 4]);
        expect(woutFieldSurfaceLevels(shuffled).map((level) => level.arrayIndex)).toEqual([4, 1, 3]);
    });

    it('builds fixed-range, Viridis, interpolation and accessible T labels with constant handling', () => {
        const snap = snapshot();
        const data = field();
        const legend = buildWoutFieldLegend(snap, data, 2);
        expect(legend.quantity).toBe('|B|');
        expect(legend.unit).toBe('T');
        expect(legend.interpolationCode).toBe('linear-half-grid');
        expect(legend.interpolationLabel).toBe('linear half-grid');
        expect(legend.gradient).toMatch(/^linear-gradient\(to right, rgb\(/);
        expect(legend.minLabel).toBe('min 1 T');
        expect(legend.maxLabel).toMatch(/^max .* T$/);
        expect(legend.rangeLabel).toBe(`Fixed range: ${legend.minLabel} · ${legend.maxLabel}`);
        expect(legend.constant).toBe(false);
        expect(legend.constantNote).toBeUndefined();
        expect(legend.surfaceLabel).toBe('Level 3 · s = 0.25 · row 2');
        expect(legend.selectedSurfaceLabel).toBe('Selected surface: s = 0.25 · row 2');
        expect(legend.range.minT).toBe(1);
        expect(legend.range.maxT).toBeGreaterThan(3);

        // Fixed global range comes from all interior rows, not just the selected row.
        const constant = field([1, 2, 4], 'c'.repeat(64), 2.5);
        const constantLegend = buildWoutFieldLegend(snap, constant, 1);
        expect(constantLegend.constant).toBe(true);
        expect(constantLegend.minLabel).toBe('min 2.5 T');
        expect(constantLegend.maxLabel).toBe('max 2.5 T');
        expect(constantLegend.constantNote).toContain('Constant |B| = 2.5 T');
        expect(constantLegend.gradient).toBe(legend.gradient);

        expect(() => buildWoutFieldLegend(snap, data, 8)).toThrow(/interior field surface/i);
        expect(() => buildWoutFieldLegend(snap, data, 0)).toThrow(/interior field surface/i);
        const wrongRows = field([1, 2, 5]);
        expect(() => buildWoutFieldLegend(snap, wrongRows, 2)).toThrow(/interior surfaces/i);
        expect(boundWoutFieldErrorMessage(new Error('x'.repeat(500))).length).toBeLessThanOrEqual(240);
        expect(boundWoutFieldErrorMessage(undefined)).toMatch(/boundary geometry remains active/i);
    });
});

describe('WOUT field loader state machine', () => {
    it('loads once on explicit interior selection, dedupes while pending and follows reselect', async () => {
        const snap = source();
        const pending = deferred<WoutField>();
        const loadField = vi.fn(() => pending.promise);
        const states: WoutFieldLoaderState[] = [];
        const loader = createWoutFieldLoader({ loadField, onChange: (state) => states.push(state) });
        loader.setSource(snap);
        expect(loader.getState().status).toBe('boundary');
        expect(loadField).not.toHaveBeenCalled();

        loader.load(1);
        expect(loadField).toHaveBeenCalledTimes(1);
        expect(loadField).toHaveBeenCalledWith(snap.sourcePath, GEOMETRY_BASENAME);
        expect(loader.getState()).toMatchObject({
            status: 'loading',
            selectedLevelIndex: 1,
            pendingLevelIndex: 1,
            field: undefined,
            error: undefined
        });
        loader.reselect(2);
        expect(loadField).toHaveBeenCalledTimes(1);
        expect(loader.getState()).toMatchObject({
            status: 'loading',
            selectedLevelIndex: 2,
            pendingLevelIndex: 2
        });
        loader.load(1);
        loader.reselect(2);
        expect(loadField).toHaveBeenCalledTimes(1);
        expect(loader.getState().pendingLevelIndex).toBe(2);

        pending.resolve(field());
        await Promise.resolve();
        expect(loader.getState()).toMatchObject({
            status: 'ready',
            selectedLevelIndex: 2,
            pendingLevelIndex: undefined,
            error: undefined
        });
        expect(loader.getState().field?.digest).toBe('b'.repeat(64));
        expect(loader.getState().range?.minT).toBe(1);
        expect(states.filter((state) => state.status === 'ready')).toHaveLength(1);
        expect(states.filter((state) => state.status === 'loading').length).toBeGreaterThan(0);
    });

    it('retains the per-source cache across boundary switches and reselections until invalidation', async () => {
        const loadField = vi.fn(async () => field());
        const loader = createWoutFieldLoader({ loadField });
        loader.setSource(source());
        loader.load(1);
        await Promise.resolve();
        expect(loader.getState().status).toBe('ready');
        expect(loadField).toHaveBeenCalledTimes(1);

        loader.boundary();
        expect(loader.getState()).toMatchObject({
            status: 'boundary',
            selectedLevelIndex: undefined,
            pendingLevelIndex: undefined
        });
        // Cache remains for the current source; reselect uses it without a request.
        expect(loader.getState().field).toBeDefined();
        expect(loader.getState().range).toBeDefined();

        loader.reselect(4);
        expect(loader.getState()).toMatchObject({ status: 'ready', selectedLevelIndex: 4 });
        expect(loadField).toHaveBeenCalledTimes(1);
        loader.boundary();
        loader.load(2);
        expect(loader.getState()).toMatchObject({ status: 'ready', selectedLevelIndex: 2 });
        expect(loadField).toHaveBeenCalledTimes(1);

        loader.invalidate();
        expect(loader.getState()).toMatchObject({
            status: 'boundary',
            source: undefined,
            selectedLevelIndex: undefined,
            field: undefined,
            range: undefined,
            error: undefined
        });
        const states: WoutFieldLoaderState[] = [];
        const secondLoad = vi.fn(async () => field([1, 2, 4], 'd'.repeat(64)));
        const second = createWoutFieldLoader({ loadField: secondLoad, onChange: (state) => states.push(state) });
        second.setSource(source({ sourceGeneration: 5 }));
        second.load(2);
        expect(secondLoad).toHaveBeenCalledTimes(1);
        await Promise.resolve();
        expect(second.getState().field?.digest).toBe('d'.repeat(64));
    });

    it('suppresses duplicate completion and ignores stale completions after reload/environment change', async () => {
        // A thenable that invokes its fulfillment callback twice must install once.
        const duplicateField = field();
        const duplicateStates: WoutFieldLoaderState[] = [];
        const duplicateLoader = createWoutFieldLoader({
            loadField: () =>
                ({
                    then: (onFulfilled: (value: WoutField) => void) => {
                        onFulfilled(duplicateField);
                        onFulfilled(duplicateField);
                        return Promise.resolve();
                    }
                }) as unknown as Promise<WoutField>,
            onChange: (state) => duplicateStates.push(state)
        });
        duplicateLoader.setSource(source());
        duplicateLoader.load(1);
        expect(duplicateLoader.getState().status).toBe('ready');
        expect(duplicateStates.filter((state) => state.status === 'ready')).toHaveLength(1);

        const firstPending = deferred<WoutField>();
        const secondPending = deferred<WoutField>();
        let calls = 0;
        const loader = createWoutFieldLoader({
            loadField: () => {
                calls++;
                return calls === 1 ? firstPending.promise : secondPending.promise;
            }
        });
        loader.setSource(source({ sourceGeneration: 1 }));
        loader.load(1);
        expect(loader.getState().status).toBe('loading');
        const firstRequestId = loader.getState().requestId;
        // Reload supersedes the first request and clears any pending cache/state.
        loader.setSource(source({ sourceGeneration: 2, sourcePath: '/workspace/reloaded.nc' }));
        expect(loader.getState()).toMatchObject({ status: 'boundary', field: undefined, source: { sourceGeneration: 2 } });
        loader.load(1);
        expect(loader.getState().status).toBe('loading');
        expect(loader.getState().requestId).not.toBe(firstRequestId);
        // Old completion must not install geometry/field or change current source state.
        firstPending.resolve(field([1, 2, 4], '1'.repeat(64)));
        await Promise.resolve();
        expect(loader.getState()).toMatchObject({ status: 'loading', selectedLevelIndex: 1, field: undefined });
        secondPending.resolve(field([1, 2, 4], '2'.repeat(64)));
        await Promise.resolve();
        expect(loader.getState()).toMatchObject({ status: 'ready', selectedLevelIndex: 1 });
        expect(loader.getState().field?.digest).toBe('2'.repeat(64));

        // Environment invalidation clears cache/current and ignores a late completion.
        const stalePending = deferred<WoutField>();
        const envLoader = createWoutFieldLoader({ loadField: () => stalePending.promise });
        envLoader.setSource(source());
        envLoader.load(1);
        envLoader.invalidate();
        expect(envLoader.getState()).toMatchObject({
            status: 'boundary',
            source: undefined,
            field: undefined,
            requestId: envLoader.getState().requestId
        });
        stalePending.resolve(field());
        await Promise.resolve();
        expect(envLoader.getState()).toMatchObject({
            status: 'boundary',
            source: undefined,
            field: undefined,
            error: undefined
        });
    });

    it('cancels pending requests on Boundary and disposal while preserving failure retention', async () => {
        const pending = deferred<WoutField>();
        let calls = 0;
        const loader = createWoutFieldLoader({
            loadField: () => {
                calls++;
                return calls === 1 ? pending.promise : Promise.resolve(field());
            }
        });
        loader.setSource(source());
        loader.load(1);
        loader.boundary();
        expect(loader.getState()).toMatchObject({
            status: 'boundary',
            selectedLevelIndex: undefined,
            pendingLevelIndex: undefined,
            field: undefined
        });
        pending.resolve(field());
        await Promise.resolve();
        expect(loader.getState().status).toBe('boundary');
        expect(loader.getState().field).toBeUndefined();
        loader.load(1);
        await Promise.resolve();
        expect(loader.getState().status).toBe('ready');
        expect(calls).toBe(2);

        // Failure preserves boundary geometry state and exposes a bounded error.
        const failingPending = deferred<WoutField>();
        const errorStates: WoutFieldLoaderState[] = [];
        const failing = createWoutFieldLoader({
            loadField: () => failingPending.promise,
            onChange: (state) => errorStates.push(state)
        });
        failing.setSource(source());
        failing.load(2);
        failingPending.reject(new Error(`Backend failure ${'detail '.repeat(100)}`));
        await Promise.resolve();
        expect(failing.getState()).toMatchObject({
            status: 'error',
            selectedLevelIndex: undefined,
            pendingLevelIndex: undefined,
            failedLevelIndex: 2,
            field: undefined,
            range: undefined
        });
        expect(failing.getState().error).toBeTruthy();
        expect((failing.getState().error ?? '').length).toBeLessThanOrEqual(240);
        expect(failing.getState().error).toMatch(/Backend failure/);
        // The failed surface option stays selected in the UI so Boundary can be chosen to clear the error.
        expect(woutFieldSelectValue(failing.getState(), woutFieldSurfaceLevels(snapshot()))).toBe('2');
        failing.boundary();
        expect(failing.getState()).toMatchObject({
            status: 'boundary',
            error: undefined,
            failedLevelIndex: undefined,
            selectedLevelIndex: undefined
        });
        expect(woutFieldSelectValue(failing.getState(), woutFieldSurfaceLevels(snapshot()))).toBe('boundary');
        expect(errorStates.at(-1)?.status).toBe('boundary');

        // Mismatched field validation becomes a bounded error, keeping boundary state.
        const mismatched = createWoutFieldLoader({
            loadField: async () => field([1, 2, 5])
        });
        mismatched.setSource(source());
        mismatched.load(1);
        await Promise.resolve();
        expect(mismatched.getState()).toMatchObject({
            status: 'error',
            selectedLevelIndex: undefined,
            field: undefined
        });
        expect(mismatched.getState().error).toMatch(/interior surfaces/i);

        // Invalid geometry basename fails before any request is issued.
        const invalidLoad = vi.fn(async () => field());
        const invalid = createWoutFieldLoader({ loadField: invalidLoad });
        invalid.setSource(source({ snapshot: snapshot({ vtkPath: '/private/not-wout.vtp' }) }));
        invalid.load(1);
        expect(invalidLoad).not.toHaveBeenCalled();
        expect(invalid.getState().status).toBe('error');
        expect(invalid.getState().field).toBeUndefined();
        expect(invalid.getState().failedLevelIndex).toBe(1);
        expect(woutFieldSelectValue(invalid.getState(), woutFieldSurfaceLevels(snapshot()))).toBe('1');
        invalid.boundary();
        expect(invalid.getState()).toMatchObject({ status: 'boundary', error: undefined, failedLevelIndex: undefined });

        // Disposal clears state/cache, cancels pending callbacks and ignores late completion.
        const lastPending = deferred<WoutField>();
        let postDisposeStates = 0;
        const disposable = createWoutFieldLoader({
            loadField: () => lastPending.promise,
            onChange: () => {
                if (disposable.isDisposed()) {
                    postDisposeStates++;
                }
            }
        });
        disposable.setSource(source());
        disposable.load(1);
        disposable.dispose();
        expect(disposable.isDisposed()).toBe(true);
        expect(disposable.getState()).toMatchObject({
            status: 'boundary',
            source: undefined,
            field: undefined,
            selectedLevelIndex: undefined
        });
        const before = disposable.getState();
        disposable.load(2);
        disposable.reselect(2);
        disposable.boundary();
        disposable.invalidate();
        disposable.setSource(source());
        expect(disposable.getState()).toBe(before);
        lastPending.resolve(field());
        await Promise.resolve();
        expect(disposable.getState()).toBe(before);
        expect(postDisposeStates).toBe(0);
    });

    it('retries after a failed selection and switches cached surfaces without stale tokens', async () => {
        let attempt = 0;
        const loader = createWoutFieldLoader({
            loadField: async () => {
                attempt++;
                if (attempt === 1) {
                    throw new Error('temporary field error');
                }
                return field();
            }
        });
        loader.setSource(source());
        loader.load(2);
        await Promise.resolve();
        expect(loader.getState().status).toBe('error');
        loader.load(4);
        await Promise.resolve();
        expect(loader.getState()).toMatchObject({ status: 'ready', selectedLevelIndex: 4 });
        expect(loader.getState().field?.digest).toBe('b'.repeat(64));
        expect(attempt).toBe(2);
        loader.reselect(1);
        expect(loader.getState()).toMatchObject({ status: 'ready', selectedLevelIndex: 1 });
        expect(attempt).toBe(2);
        loader.load(999);
        expect(loader.getState().status).toBe('error');
        expect(loader.getState().error).toMatch(/not an eligible interior field surface/i);
        expect(woutFieldSelectValue(loader.getState(), woutFieldSurfaceLevels(snapshot()))).toBe('boundary');
    });

    it('strictly decodes raw loadWoutField RPC payloads and fails closed with bounded errors', async () => {
        const levels = woutFieldSurfaceLevels(snapshot());
        const malformedPayloads: ReadonlyArray<{ readonly label: string; readonly payload: unknown; readonly message: RegExp }> = [
            { label: 'unknown key', payload: { ...field(), unexpected: true }, message: /unexpected field/i },
            { label: 'bad version', payload: { ...field(), version: 2 }, message: /unsupported wout field version/i },
            { label: 'bad interpolation', payload: { ...field(), interpolation: 'nearest' }, message: /interpolation/i },
            { label: 'bad unit', payload: { ...field(), unit: 'G' }, message: /unit/i },
            {
                label: 'negative magnitude',
                payload: (() => {
                    const copy = field();
                    return {
                        ...copy,
                        magnitudes: copy.magnitudes.map((plane, angle) =>
                            angle === 0
                                ? plane.map((thetaPlane, theta) =>
                                      theta === 0 ? thetaPlane.map((value, row) => (row === 0 ? -1 : value)) : thetaPlane
                                  )
                                : plane
                        )
                    };
                })(),
                message: /nonnegative/i
            },
            {
                label: 'nonfinite magnitude',
                payload: (() => {
                    const copy = field();
                    return {
                        ...copy,
                        magnitudes: copy.magnitudes.map((plane, angle) =>
                            angle === 0
                                ? plane.map((thetaPlane, theta) =>
                                      theta === 0 ? thetaPlane.map((value, row) => (row === 0 ? Number.NaN : value)) : thetaPlane
                                  )
                                : plane
                        )
                    };
                })(),
                message: /finite/i
            },
            { label: 'non-object', payload: null, message: /must be a JSON object/i }
        ];
        for (const entry of malformedPayloads) {
            const states: WoutFieldLoaderState[] = [];
            const loader = createWoutFieldLoader({
                loadField: async () => entry.payload,
                onChange: (state) => states.push(state)
            });
            loader.setSource(source());
            loader.load(1);
            await Promise.resolve();
            await Promise.resolve();
            expect(loader.getState(), entry.label).toMatchObject({
                status: 'error',
                selectedLevelIndex: undefined,
                failedLevelIndex: 1,
                field: undefined,
                range: undefined
            });
            expect(loader.getState().error, entry.label).toMatch(entry.message);
            expect((loader.getState().error ?? '').length, entry.label).toBeLessThanOrEqual(240);
            expect(woutFieldSelectValue(loader.getState(), levels), entry.label).toBe('1');
            loader.boundary();
            expect(loader.getState(), entry.label).toMatchObject({
                status: 'boundary',
                error: undefined,
                failedLevelIndex: undefined,
                field: undefined
            });
            expect(woutFieldSelectValue(loader.getState(), levels), entry.label).toBe('boundary');
            expect(
                states.some((state) => state.status === 'ready'),
                entry.label
            ).toBe(false);
        }

        // Valid raw payloads still decode and install normally.
        const loader = createWoutFieldLoader({ loadField: async () => field() });
        loader.setSource(source());
        loader.load(1);
        await Promise.resolve();
        await Promise.resolve();
        expect(loader.getState()).toMatchObject({ status: 'ready', selectedLevelIndex: 1, failedLevelIndex: undefined });
        expect(loader.getState().field?.digest).toBe('b'.repeat(64));
    });

    it('exposes pure seam helpers for Boundary select value, clip-cap suppression and context restore', () => {
        const levels = woutFieldSurfaceLevels(snapshot());
        expect(woutFieldSelectValue({ status: 'boundary', selectedLevelIndex: undefined, failedLevelIndex: undefined }, levels)).toBe(
            'boundary'
        );
        expect(woutFieldSelectValue({ status: 'ready', selectedLevelIndex: 2, failedLevelIndex: undefined }, levels)).toBe('2');
        expect(woutFieldSelectValue({ status: 'loading', selectedLevelIndex: 4, failedLevelIndex: undefined }, levels)).toBe('4');
        expect(woutFieldSelectValue({ status: 'error', selectedLevelIndex: undefined, failedLevelIndex: 4 }, levels)).toBe('4');
        expect(woutFieldSelectValue({ status: 'error', selectedLevelIndex: undefined, failedLevelIndex: 999 }, levels)).toBe('boundary');

        expect(shouldSuppressWoutBoundaryClipCaps(true)).toBe(true);
        expect(shouldSuppressWoutBoundaryClipCaps(false)).toBe(false);
        expect(isWoutBoundaryDerivedClipCap({ userData: { role: 'clip-cap' } })).toBe(true);
        expect(isWoutBoundaryDerivedClipCap({ userData: { role: 'wout-field-surface' } })).toBe(false);
        expect(isWoutBoundaryDerivedClipCap(undefined)).toBe(false);
        expect(isWoutBoundaryDerivedClipCap(null)).toBe(false);

        expect(planWoutContextRestore({ disposed: true, hasDataGroup: true, hasFieldSurface: true })).toEqual({
            repaint: 'none',
            refreshFieldRenderer: false
        });
        expect(planWoutContextRestore({ disposed: false, hasDataGroup: true, hasFieldSurface: true })).toEqual({
            repaint: 'reapply-clip',
            refreshFieldRenderer: true
        });
        expect(planWoutContextRestore({ disposed: false, hasDataGroup: true, hasFieldSurface: false })).toEqual({
            repaint: 'reapply-clip',
            refreshFieldRenderer: false
        });
        expect(planWoutContextRestore({ disposed: false, hasDataGroup: false, hasFieldSurface: false })).toEqual({
            repaint: 'update',
            refreshFieldRenderer: false
        });
    });
});
