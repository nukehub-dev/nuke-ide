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
    WELCOME_STARTUP_PREFERENCE,
    WelcomeStartupPreferenceController,
    type WelcomePreferenceChange,
    type WelcomePreferenceService,
    type WelcomeStartupPreferenceSnapshot
} from './welcome-startup-preference';

interface Deferred<T> {
    readonly promise: Promise<T>;
    resolve(value: T): void;
    reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

interface PendingWrite {
    readonly value: string;
    readonly deferred: Deferred<unknown>;
}

class FakePreferenceService implements WelcomePreferenceService {
    readonly ready = Promise.resolve();
    value: string;
    readonly writes: PendingWrite[] = [];
    readonly listeners = new Set<(change: WelcomePreferenceChange) => void>();
    activeWrites = 0;
    maxActiveWrites = 0;

    constructor(initialValue: string) {
        this.value = initialValue;
    }

    get(_preferenceName: string, defaultValue?: string): unknown {
        return this.value ?? defaultValue;
    }

    updateValue(_preferenceName: string, value: string): Promise<unknown> {
        const pending = deferred<unknown>();
        this.writes.push({ value, deferred: pending });
        this.activeWrites += 1;
        this.maxActiveWrites = Math.max(this.maxActiveWrites, this.activeWrites);
        return pending.promise.finally(() => {
            this.activeWrites -= 1;
        });
    }

    onPreferenceChanged(listener: (change: WelcomePreferenceChange) => void): { dispose(): void } {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
    }

    emitChange(nextValue: string): void {
        this.value = nextValue;
        for (const listener of this.listeners) {
            listener({ preferenceName: WELCOME_STARTUP_PREFERENCE });
        }
    }

    resolveWrite(index: number): void {
        const write = this.writes[index];
        this.emitChange(write.value);
        write.deferred.resolve(undefined);
    }

    rejectWrite(index: number, error = new Error('write denied')): void {
        this.writes[index].deferred.reject(error);
    }
}

async function flushMicrotasks(): Promise<void> {
    for (let index = 0; index < 6; index += 1) {
        await Promise.resolve();
    }
}

function setup(initialValue: string) {
    const service = new FakePreferenceService(initialValue);
    const snapshots: WelcomeStartupPreferenceSnapshot[] = [];
    const errors: unknown[] = [];
    const controller = new WelcomeStartupPreferenceController(
        service,
        (snapshot) => snapshots.push(snapshot),
        (_message, error) => errors.push(error)
    );
    controller.start();
    return { service, snapshots, errors, controller };
}

describe('WelcomeStartupPreferenceController', () => {
    it('reads existing startup values and treats both Welcome modes as enabled without writing', async () => {
        const emptyWorkbench = setup('welcomePageInEmptyWorkbench');
        await flushMicrotasks();
        expect(emptyWorkbench.controller.getSnapshot()).toEqual({
            value: 'welcomePageInEmptyWorkbench',
            ready: true,
            enabled: true
        });
        expect(emptyWorkbench.service.writes).toHaveLength(0);

        const untitled = setup('newUntitledFile');
        await flushMicrotasks();
        expect(untitled.controller.getSnapshot()).toEqual({
            value: 'newUntitledFile',
            ready: true,
            enabled: false
        });
        untitled.controller.toggle();
        expect(untitled.service.writes.map((write) => write.value)).toEqual(['welcomePage']);
        expect(untitled.controller.getSnapshot().enabled).toBe(true);
    });

    it('serializes rapid toggles and lets the latest choice win without flickering', async () => {
        const harness = setup('welcomePage');
        await flushMicrotasks();
        const beforeToggleCount = harness.snapshots.length;

        harness.controller.toggle();
        harness.controller.toggle();
        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'welcomePage', enabled: true });
        expect(harness.service.writes.map((write) => write.value)).toEqual(['none']);
        expect(harness.service.maxActiveWrites).toBe(1);

        harness.service.resolveWrite(0);
        await flushMicrotasks();
        expect(harness.service.writes.map((write) => write.value)).toEqual(['none', 'welcomePage']);
        expect(harness.service.maxActiveWrites).toBe(1);
        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'welcomePage', enabled: true });

        harness.service.resolveWrite(1);
        await flushMicrotasks();
        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'welcomePage', enabled: true });
        expect(harness.service.value).toBe('welcomePage');
        expect(harness.snapshots.slice(beforeToggleCount).map((snapshot) => snapshot.enabled)).toEqual([false, true]);
        expect(harness.errors).toEqual([]);
    });

    it('coalesces an intermediate write failure when a newer choice matches the persisted value', async () => {
        const harness = setup('welcomePage');
        await flushMicrotasks();

        harness.controller.toggle();
        harness.controller.toggle();
        harness.service.rejectWrite(0);
        await flushMicrotasks();

        expect(harness.service.writes.map((write) => write.value)).toEqual(['none']);
        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'welcomePage', enabled: true });
        expect(harness.errors).toHaveLength(1);
    });

    it('reverts the displayed state when the latest write fails', async () => {
        const harness = setup('welcomePage');
        await flushMicrotasks();

        harness.controller.toggle();
        harness.service.resolveWrite(0);
        await flushMicrotasks();
        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'none', enabled: false });

        harness.controller.toggle();
        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'welcomePage', enabled: true });
        harness.service.rejectWrite(1);
        await flushMicrotasks();

        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'none', ready: true, enabled: false });
        expect(harness.service.value).toBe('none');
        expect(harness.service.writes.map((write) => write.value)).toEqual(['none', 'welcomePage']);
        expect(harness.errors).toHaveLength(1);
    });

    it('applies external preference changes when idle and reconciles after a pending write', async () => {
        const harness = setup('welcomePage');
        await flushMicrotasks();

        harness.service.emitChange('newUntitledFile');
        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'newUntitledFile', enabled: false });
        harness.service.emitChange('welcomePageInEmptyWorkbench');
        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'welcomePageInEmptyWorkbench', enabled: true });

        harness.controller.toggle();
        expect(harness.service.writes.map((write) => write.value)).toEqual(['none']);
        harness.service.emitChange('readme');
        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'none', enabled: false });
        harness.service.rejectWrite(0);
        await flushMicrotasks();
        expect(harness.controller.getSnapshot()).toMatchObject({ value: 'readme', enabled: false });
    });

    it('persists the latest queued choice after the Welcome view is disposed mid-write', async () => {
        const harness = setup('welcomePage');
        await flushMicrotasks();

        harness.controller.toggle();
        harness.controller.toggle();
        expect(harness.service.writes.map((write) => write.value)).toEqual(['none']);
        const emittedBeforeDispose = harness.snapshots.length;
        harness.controller.dispose();

        harness.service.resolveWrite(0);
        await flushMicrotasks();
        expect(harness.service.writes.map((write) => write.value)).toEqual(['none', 'welcomePage']);
        expect(harness.service.maxActiveWrites).toBe(1);

        harness.service.resolveWrite(1);
        await flushMicrotasks();
        expect(harness.service.value).toBe('welcomePage');
        expect(harness.snapshots).toHaveLength(emittedBeforeDispose);
        expect(harness.service.listeners.size).toBe(0);
        expect(harness.errors).toEqual([]);
    });

    it('lets an immediately reopened Welcome view supersede an earlier queued choice', async () => {
        const first = setup('welcomePage');
        await flushMicrotasks();

        first.controller.toggle();
        first.controller.toggle();
        expect(first.service.writes.map((write) => write.value)).toEqual(['none']);
        first.controller.dispose();

        const reopenedSnapshots: WelcomeStartupPreferenceSnapshot[] = [];
        const reopened = new WelcomeStartupPreferenceController(
            first.service,
            (snapshot) => reopenedSnapshots.push(snapshot),
            () => undefined
        );
        reopened.start();
        expect(reopened.getSnapshot()).toMatchObject({ value: 'welcomePage', ready: true, enabled: true });

        // The newer view chooses off, superseding the older queued on choice.
        reopened.toggle();
        expect(reopened.getSnapshot()).toMatchObject({ value: 'none', enabled: false });
        first.service.resolveWrite(0);
        await flushMicrotasks();

        expect(first.service.writes.map((write) => write.value)).toEqual(['none']);
        expect(first.service.value).toBe('none');
        expect(reopened.getSnapshot()).toMatchObject({ value: 'none', ready: true, enabled: false });
        expect(reopenedSnapshots.at(-1)).toMatchObject({ value: 'none', ready: true, enabled: false });
        reopened.dispose();
        expect(first.service.listeners.size).toBe(0);
    });

    it('disposes its listener and ignores late readiness updates', async () => {
        const ready = deferred<void>();
        let listenerCount = 0;
        const service: WelcomePreferenceService = {
            ready: ready.promise,
            get: () => 'welcomePage',
            updateValue: async () => undefined,
            onPreferenceChanged: () => {
                listenerCount += 1;
                return {
                    dispose: () => {
                        listenerCount -= 1;
                    }
                };
            }
        };
        const snapshots: WelcomeStartupPreferenceSnapshot[] = [];
        const controller = new WelcomeStartupPreferenceController(service, (snapshot) => snapshots.push(snapshot));
        controller.start();
        expect(listenerCount).toBe(1);
        controller.dispose();
        expect(listenerCount).toBe(0);
        ready.resolve();
        await flushMicrotasks();
        expect(snapshots).toEqual([]);
        expect(controller.getSnapshot().ready).toBe(false);
    });
});
