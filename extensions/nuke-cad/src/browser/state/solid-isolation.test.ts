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

import { describe, expect, it } from 'vitest';
import {
    describeIsolationStatus,
    emptyVisibilityState,
    exitIsolationState,
    hideSolidIds,
    isolateSolidIds,
    normalizeKnownSolidIds,
    resolveIsolationTargetIds,
    setHiddenSolidIdsManual,
    showAllSolidsState,
    showSolidIds,
    toVisibilitySnapshot
} from './solid-isolation';

const UNIVERSE = [1, 2, 3, 4];

describe('solid isolation pure transitions', () => {
    it('walks every row of the isolation policy table', () => {
        let state = emptyVisibilityState();
        expect(state.hiddenSolidIds).toEqual([]);
        expect(state.isolationStartingHiddenSolidIds).toBeUndefined();

        state = hideSolidIds(state, [4], UNIVERSE).state;
        expect(state.hiddenSolidIds).toEqual([4]);
        expect(state.isolationStartingHiddenSolidIds).toBeUndefined();

        state = isolateSolidIds(state, [1, 2], UNIVERSE).state;
        expect(state.hiddenSolidIds).toEqual([3, 4]);
        expect(state.isolationStartingHiddenSolidIds).toEqual([4]);

        state = isolateSolidIds(state, [2], UNIVERSE).state;
        expect(state.hiddenSolidIds).toEqual([1, 3, 4]);
        expect(state.isolationStartingHiddenSolidIds).toEqual([4]);

        state = showSolidIds(state, [3], UNIVERSE).state;
        expect(state.hiddenSolidIds).toEqual([1, 4]);
        expect(state.isolationStartingHiddenSolidIds).toEqual([4]);

        state = exitIsolationState(state).state;
        expect(state.hiddenSolidIds).toEqual([4]);
        expect(state.isolationStartingHiddenSolidIds).toBeUndefined();

        state = isolateSolidIds(state, [3], UNIVERSE).state;
        expect(state.hiddenSolidIds).toEqual([1, 2, 4]);
        expect(state.isolationStartingHiddenSolidIds).toEqual([4]);
        state = showAllSolidsState(state).state;
        expect(state.hiddenSolidIds).toEqual([]);
        expect(state.isolationStartingHiddenSolidIds).toBeUndefined();
    });

    it('distinguishes no session from an empty starting hidden set', () => {
        const initial = emptyVisibilityState();
        expect(initial.isolationStartingHiddenSolidIds).toBeUndefined();

        const isolated = isolateSolidIds(initial, [1], UNIVERSE);
        expect(isolated.success).toBe(true);
        expect(isolated.state.isolationStartingHiddenSolidIds).toEqual([]);
        expect(isolated.state.hiddenSolidIds).toEqual([2, 3, 4]);
        expect(toVisibilitySnapshot(isolated.state).canExitIsolation).toBe(true);

        const exited = exitIsolationState(isolated.state);
        expect(exited.state.hiddenSolidIds).toEqual([]);
        expect(exited.state.isolationStartingHiddenSolidIds).toBeUndefined();
        expect(toVisibilitySnapshot(exited.state).canExitIsolation).toBe(false);

        const isolateAll = isolateSolidIds(emptyVisibilityState(), UNIVERSE, UNIVERSE);
        expect(isolateAll.success).toBe(true);
        expect(isolateAll.changed).toBe(true);
        expect(isolateAll.state.hiddenSolidIds).toEqual([]);
        expect(isolateAll.state.isolationStartingHiddenSolidIds).toEqual([]);
        expect(toVisibilitySnapshot(isolateAll.state).canExitIsolation).toBe(true);
        expect(exitIsolationState(isolateAll.state).changed).toBe(true);
    });

    it('keeps the original starting set through re-isolation and manual visibility changes', () => {
        let state = hideSolidIds(emptyVisibilityState(), [4], UNIVERSE).state;
        state = isolateSolidIds(state, [1, 2], UNIVERSE).state;
        expect(state.isolationStartingHiddenSolidIds).toEqual([4]);

        state = isolateSolidIds(state, [2, 3], UNIVERSE).state;
        expect(state.hiddenSolidIds).toEqual([1, 4]);
        expect(state.isolationStartingHiddenSolidIds).toEqual([4]);

        const repeated = isolateSolidIds(state, [2, 3], UNIVERSE);
        expect(repeated.changed).toBe(false);
        expect(repeated.state).toBe(state);

        state = hideSolidIds(state, [1], UNIVERSE).state;
        expect(state.hiddenSolidIds).toEqual([1, 4]);
        expect(state.isolationStartingHiddenSolidIds).toEqual([4]);

        state = showSolidIds(state, [4], UNIVERSE).state;
        expect(state.hiddenSolidIds).toEqual([1]);
        expect(state.isolationStartingHiddenSolidIds).toEqual([4]);
        expect(exitIsolationState(state).state.hiddenSolidIds).toEqual([4]);
    });

    it('keeps isolation active when all solids are manually hidden and restores on exit', () => {
        let state = isolateSolidIds(emptyVisibilityState(), [1], UNIVERSE).state;
        expect(state.hiddenSolidIds).toEqual([2, 3, 4]);

        state = hideSolidIds(state, [1], UNIVERSE).state;
        expect(state.hiddenSolidIds).toEqual([1, 2, 3, 4]);
        expect(state.isolationStartingHiddenSolidIds).toEqual([]);
        expect(toVisibilitySnapshot(state).canExitIsolation).toBe(true);

        state = exitIsolationState(state).state;
        expect(state.hiddenSolidIds).toEqual([]);
        expect(state.isolationStartingHiddenSolidIds).toBeUndefined();

        const manualAllHidden = hideSolidIds(emptyVisibilityState(), UNIVERSE, UNIVERSE).state;
        expect(manualAllHidden.hiddenSolidIds).toEqual(UNIVERSE);
        expect(manualAllHidden.isolationStartingHiddenSolidIds).toBeUndefined();
        expect(toVisibilitySnapshot(manualAllHidden).canExitIsolation).toBe(false);
        expect(showAllSolidsState(manualAllHidden).state.hiddenSolidIds).toEqual([]);
    });

    it('refuses invalid isolate targets instead of hiding every solid', () => {
        const initial = hideSolidIds(emptyVisibilityState(), [4], UNIVERSE).state;
        for (const ids of [[], [0, -1, 1.5, Number.NaN], [99]]) {
            const result = isolateSolidIds(initial, ids, UNIVERSE);
            expect(result.success).toBe(false);
            expect(result.changed).toBe(false);
            expect(result.state).toBe(initial);
            expect(result.error).toContain('isolate');
        }
        expect(isolateSolidIds(emptyVisibilityState(), [1], []).success).toBe(false);

        const mixed = isolateSolidIds(initial, [99, 2, 2], UNIVERSE);
        expect(mixed.success).toBe(true);
        expect(mixed.state.hiddenSolidIds).toEqual([1, 3, 4]);
        expect(mixed.state.isolationStartingHiddenSolidIds).toEqual([4]);
    });

    it('normalizes positive known ids and rejects unknown manual hide/show ids', () => {
        expect(normalizeKnownSolidIds([4, 2, 2, -1, 0, 1.5, 99, Number.NaN], UNIVERSE)).toEqual([2, 4]);
        const state = setHiddenSolidIdsManual(emptyVisibilityState(), [3, -1, 2, 2, 99], UNIVERSE);
        expect(state.state.hiddenSolidIds).toEqual([2, 3]);
        expect(state.state.isolationStartingHiddenSolidIds).toBeUndefined();

        expect(hideSolidIds(emptyVisibilityState(), [99], UNIVERSE).success).toBe(false);
        expect(showSolidIds(emptyVisibilityState(), [99], UNIVERSE).success).toBe(false);
        const visibleShow = showSolidIds(emptyVisibilityState(), [1], UNIVERSE);
        expect(visibleShow.success).toBe(true);
        expect(visibleShow.changed).toBe(false);
    });

    it('makes repeated reset and exit operations harmless', () => {
        const initial = emptyVisibilityState();
        expect(showAllSolidsState(initial)).toMatchObject({ success: true, changed: false });
        expect(exitIsolationState(initial)).toMatchObject({ success: true, changed: false });

        const isolated = isolateSolidIds(initial, [1], UNIVERSE).state;
        const cleared = showAllSolidsState(isolated).state;
        expect(showAllSolidsState(cleared)).toMatchObject({ success: true, changed: false });
        expect(exitIsolationState(cleared)).toMatchObject({ success: true, changed: false });

        const exited = exitIsolationState(isolated);
        expect(exitIsolationState(exited.state)).toMatchObject({ success: true, changed: false });
    });

    it('treats the same hidden ids with a changed session as a changed transition', () => {
        let state = hideSolidIds(emptyVisibilityState(), [4], UNIVERSE).state;
        const isolated = isolateSolidIds(state, [1, 2, 3], UNIVERSE);
        expect(isolated.changed).toBe(true);
        expect(isolated.state.hiddenSolidIds).toEqual([4]);
        expect(isolated.state.isolationStartingHiddenSolidIds).toEqual([4]);

        const exited = exitIsolationState(isolated.state);
        expect(exited.changed).toBe(true);
        expect(exited.state.hiddenSolidIds).toEqual([4]);
        expect(exited.state.isolationStartingHiddenSolidIds).toBeUndefined();
        state = exited.state;
        expect(state.hiddenSolidIds).toEqual([4]);
    });

    it('resolves occurrence-aware isolation targets for repeated assemblies and unlabelled solids', () => {
        const solids = [
            { solidId: 1, bodyId: 'body-fuel', occurrenceId: 'instance-a' },
            { solidId: 2, bodyId: 'body-fuel', occurrenceId: 'instance-a' },
            { solidId: 3, bodyId: 'body-fuel', occurrenceId: 'instance-b' },
            { solidId: 4, bodyId: 'body-clad', occurrenceId: 'instance-b' },
            { solidId: 5 }
        ];
        expect(resolveIsolationTargetIds([3], solids)).toEqual([3]);
        expect(resolveIsolationTargetIds([1], solids)).toEqual([1, 2]);
        expect(resolveIsolationTargetIds([1, 4], solids)).toEqual([1, 2, 4]);
        expect(resolveIsolationTargetIds([5], solids)).toEqual([5]);
        expect(resolveIsolationTargetIds([99], solids)).toEqual([]);
        expect(resolveIsolationTargetIds([3], solids, [1, 2, 3, 4, 5])).toEqual([3]);
    });

    it('describes isolation status text and exit availability', () => {
        const isolated = toVisibilitySnapshot(isolateSolidIds(emptyVisibilityState(), [1], UNIVERSE).state);
        expect(describeIsolationStatus(isolated)).toEqual({
            active: true,
            canExit: true,
            hiddenCount: 3,
            statusText: 'Isolated · Exit',
            actionLabel: 'Exit Isolation'
        });
        const inactive = toVisibilitySnapshot(emptyVisibilityState());
        expect(describeIsolationStatus(inactive)).toEqual({
            active: false,
            canExit: false,
            hiddenCount: 0,
            statusText: '',
            actionLabel: ''
        });
        expect(Object.isFrozen(isolated)).toBe(true);
        expect(Object.isFrozen(isolated.hiddenSolidIds)).toBe(true);
        expect(Object.isFrozen(isolated.isolationStartingHiddenSolidIds)).toBe(true);
    });
});
