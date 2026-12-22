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
import { NukeCadStateManager, type CadModel, type SolidSummary } from './nuke-cad-state-manager';
import type { SolidVisibilitySnapshot } from './solid-isolation';

function model(name: string): CadModel {
    return { scriptPath: `/work/${name}.step`, result: { success: true, solidCount: 4 } };
}

function summaries(ids: readonly number[]): SolidSummary[] {
    return ids.map((solidId) => ({
        solidId,
        bodyId: `body-${solidId}`,
        faceCount: 1,
        edgeCount: 0,
        triangleCount: 2
    }));
}

function managerWithSolids(ids: readonly number[] = [1, 2, 3, 4], name = 'model'): NukeCadStateManager {
    const manager = new NukeCadStateManager();
    manager.setModel(model(name));
    manager.setSolidSummaries(summaries(ids));
    return manager;
}

describe('NukeCadStateManager isolation state', () => {
    it('walks the worked isolation sequence through named operations', () => {
        const manager = managerWithSolids();

        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.isolationStartingHiddenSolidIds).toBeUndefined();
        expect(manager.canExitIsolation).toBe(false);

        expect(manager.hideSolids([4])).toMatchObject({ success: true, changed: true });
        expect(manager.hiddenSolidIds).toEqual([4]);
        expect(manager.canExitIsolation).toBe(false);

        expect(manager.isolateSolids([1, 2])).toMatchObject({ success: true, changed: true });
        expect(manager.hiddenSolidIds).toEqual([3, 4]);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([4]);
        expect(manager.canExitIsolation).toBe(true);

        expect(manager.isolateSolids([2])).toMatchObject({ success: true, changed: true });
        expect(manager.hiddenSolidIds).toEqual([1, 3, 4]);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([4]);

        expect(manager.showSolids([3])).toMatchObject({ success: true, changed: true });
        expect(manager.hiddenSolidIds).toEqual([1, 4]);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([4]);
        expect(manager.canExitIsolation).toBe(true);

        expect(manager.exitIsolation()).toMatchObject({ success: true, changed: true });
        expect(manager.hiddenSolidIds).toEqual([4]);
        expect(manager.isolationStartingHiddenSolidIds).toBeUndefined();
        expect(manager.canExitIsolation).toBe(false);

        expect(manager.isolateSolids([3])).toMatchObject({ success: true, changed: true });
        expect(manager.hiddenSolidIds).toEqual([1, 2, 4]);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([4]);
        expect(manager.showAllSolids()).toMatchObject({ success: true, changed: true });
        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.isolationStartingHiddenSolidIds).toBeUndefined();
        expect(manager.canExitIsolation).toBe(false);
    });

    it('emits events even when the hidden set is unchanged but isolation state changes', () => {
        const manager = managerWithSolids();
        expect(manager.hideSolids([4]).success).toBe(true);
        expect(manager.isolateSolids([1, 2, 3]).success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([4]);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([4]);

        const hiddenEvents: number[][] = [];
        const snapshots: SolidVisibilitySnapshot[] = [];
        manager.onHiddenSolidsChange((ids) => hiddenEvents.push([...ids]));
        manager.onVisibilityChange((snapshot) => snapshots.push(snapshot));

        expect(manager.exitIsolation()).toMatchObject({ success: true, changed: true });
        expect(manager.hiddenSolidIds).toEqual([4]);
        expect(hiddenEvents).toEqual([[4]]);
        expect(snapshots).toHaveLength(1);
        expect(snapshots[0].hiddenSolidIds).toEqual([4]);
        expect(snapshots[0].isIsolated).toBe(false);
        expect(Object.isFrozen(snapshots[0])).toBe(true);
    });

    it('supports empty starting sets, zero hidden isolation, and manual hide-all recovery', () => {
        const manager = managerWithSolids();
        expect(manager.isolateSolids([1]).success).toBe(true);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([]);
        expect(manager.exitIsolation().success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.isolationStartingHiddenSolidIds).toBeUndefined();

        expect(manager.isolateSolids([1, 2, 3, 4]).success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([]);
        expect(manager.canExitIsolation).toBe(true);
        expect(manager.exitIsolation().success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.isolationStartingHiddenSolidIds).toBeUndefined();

        expect(manager.isolateSolids([1]).success).toBe(true);
        expect(manager.hideSolids([1]).success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([1, 2, 3, 4]);
        expect(manager.canExitIsolation).toBe(true);
        expect(manager.exitIsolation().success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.canExitIsolation).toBe(false);
    });

    it('refuses unknown targets and preserves state and event counts', () => {
        const manager = managerWithSolids();
        expect(manager.hideSolids([4]).success).toBe(true);
        const before = manager.visibilitySnapshot;
        let events = 0;
        manager.onHiddenSolidsChange(() => events++);
        manager.onVisibilityChange(() => events++);

        const refused = manager.isolateSolids([0, -1, 1.5, 99, Number.NaN]);
        expect(refused.success).toBe(false);
        expect(refused.changed).toBe(false);
        expect(refused.error).toContain('isolate');
        expect(refused.snapshot).toBe(before);
        expect(manager.hideSolids([99]).success).toBe(false);
        expect(manager.showSolids([99]).success).toBe(false);
        expect(manager.isolateSolids([99, 2]).success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([1, 3, 4]);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([4]);
        expect(events).toBe(2);
    });

    it('normalizes raw manual visibility and keeps it compatible inside isolation', () => {
        const manager = managerWithSolids();
        const input = [3, -1, 2, 2, 99];
        manager.setHiddenSolidIds(input);
        expect(manager.hiddenSolidIds).toEqual([2, 3]);
        expect(manager.isolationStartingHiddenSolidIds).toBeUndefined();
        input.push(4);
        expect(manager.hiddenSolidIds).toEqual([2, 3]);

        expect(manager.isolateSolids([2]).success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([1, 3, 4]);
        manager.setHiddenSolidIds([1]);
        expect(manager.hiddenSolidIds).toEqual([1]);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([2, 3]);
        expect(manager.exitIsolation().success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([2, 3]);
        expect(manager.isolationStartingHiddenSolidIds).toBeUndefined();
    });

    it('exposes frozen read-only snapshots and isolation status descriptors', () => {
        const manager = managerWithSolids();
        const initial = manager.visibilitySnapshot;
        expect(Object.isFrozen(initial)).toBe(true);
        expect(Object.isFrozen(initial.hiddenSolidIds)).toBe(true);
        expect(manager.isolationStatus).toMatchObject({ active: false, canExit: false, statusText: '' });

        expect(manager.isolateSolids([2, 4]).success).toBe(true);
        expect(Object.isFrozen(manager.hiddenSolidIds)).toBe(true);
        expect(Object.isFrozen(manager.isolationStartingHiddenSolidIds)).toBe(true);
        expect(Object.isFrozen(manager.visibilitySnapshot)).toBe(true);
        expect(manager.isolationStatus).toEqual({
            active: true,
            canExit: true,
            hiddenCount: 2,
            statusText: 'Isolated · Exit',
            actionLabel: 'Exit Isolation'
        });
        expect([...manager.visibilitySnapshot.hiddenSolidIds]).toEqual([1, 3]);
    });

    it('invalidates hidden and isolation state on setModel even when the next model reuses ids', () => {
        const manager = managerWithSolids([1, 2]);
        expect(manager.isolateSolids([1]).success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([2]);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([]);
        const events: SolidVisibilitySnapshot[] = [];
        manager.onVisibilityChange((snapshot) => events.push(snapshot));

        manager.setModel(model('replacement'));

        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.isolationStartingHiddenSolidIds).toBeUndefined();
        expect(manager.canExitIsolation).toBe(false);
        expect(events).toHaveLength(1);
        expect(events[0].isIsolated).toBe(false);
        expect(events[0].hiddenSolidIds).toEqual([]);

        manager.setSolidSummaries(summaries([1, 2]));
        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.exitIsolation()).toMatchObject({ success: true, changed: false });
        expect(manager.isolateSolids([2]).success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([1]);
    });

    it('invalidates hidden and isolation state on solid summary replacement and clears session with unchanged hidden ids', () => {
        const manager = managerWithSolids([1, 2]);
        expect(manager.hideSolids([2]).success).toBe(true);
        expect(manager.isolateSolids([1, 2]).success).toBe(true);
        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.isolationStartingHiddenSolidIds).toEqual([2]);
        let hiddenEvents = 0;
        let visibilityEvents = 0;
        manager.onHiddenSolidsChange(() => hiddenEvents++);
        manager.onVisibilityChange(() => visibilityEvents++);

        manager.setSolidSummaries(summaries([1, 2]));

        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.isolationStartingHiddenSolidIds).toBeUndefined();
        expect(hiddenEvents).toBe(1);
        expect(visibilityEvents).toBe(1);

        expect(manager.hideSolids([2]).success).toBe(true);
        manager.setSolidSummaries(summaries([1, 2]));
        expect(manager.hiddenSolidIds).toEqual([]);
        expect(manager.isolationStartingHiddenSolidIds).toBeUndefined();
    });
});
