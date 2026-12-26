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
import type { NukeEnvironment } from '../../common/nuke-core-protocol';
import type {
    NotebookReadiness,
    NotebookReadinessRequest,
    PythonTargetListResult,
    PythonTargetRef
} from '../../common/python-target-protocol';
import { environmentPickerKey } from './environment-picker-model';
import { NotebookReadinessCoordinator, getNotebookRuntimePackages, type NotebookReadinessProvider } from './notebook-readiness-picker';

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

function makeEnvironment(overrides: Partial<NukeEnvironment> = {}): NukeEnvironment {
    return {
        name: 'project',
        pythonPath: '/workspace/.venv/bin/python',
        envPath: '/workspace/.venv',
        type: 'venv',
        version: '3.11',
        ...overrides
    };
}

function makeTarget(overrides: Partial<PythonTargetRef> = {}): PythonTargetRef {
    return {
        id: 'target-1',
        kind: 'venv',
        displayName: 'project',
        revision: 'rev-1',
        pythonVersion: '3.11',
        ...overrides
    };
}

function makeReadiness(
    target: Pick<PythonTargetRef, 'id' | 'revision'>,
    state: NotebookReadiness['state'] = 'ready',
    overrides: Partial<NotebookReadiness> = {}
): NotebookReadiness {
    return {
        targetId: target.id,
        revision: target.revision,
        state,
        missingPackages: [],
        versionMismatches: [],
        ...overrides
    };
}

function makeRequestReadiness(
    request: NotebookReadinessRequest,
    state: NotebookReadiness['state'] = 'ready',
    overrides: Partial<NotebookReadiness> = {}
): NotebookReadiness {
    return makeReadiness({ id: request.targetId, revision: request.revision }, state, overrides);
}

interface TestProvider {
    provider: NotebookReadinessProvider;
    listPythonTargets: ReturnType<typeof vi.fn>;
    probeNotebookReadiness: ReturnType<typeof vi.fn>;
}

function makeProvider(listed: PythonTargetRef[] = []): TestProvider {
    const listPythonTargets = vi.fn(async (_options?: { searchWorkspace?: boolean }): Promise<PythonTargetListResult> => ({
        targets: listed
    }));
    const probeNotebookReadiness = vi.fn(async (request: NotebookReadinessRequest): Promise<NotebookReadiness> =>
        makeRequestReadiness(request)
    );
    return {
        provider: { listPythonTargets, probeNotebookReadiness } as NotebookReadinessProvider,
        listPythonTargets,
        probeNotebookReadiness
    };
}

function delay(ms = 0): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('notebook runtime packages for picker readiness', () => {
    it('mirrors the notebook runtime dependency spec from the package registry', () => {
        const packages = getNotebookRuntimePackages();
        expect(packages.map((pkg) => pkg.name)).toEqual(['ipykernel', 'jupyter_client', 'ipython']);
        expect(packages[0]).toMatchObject({
            name: 'ipykernel',
            required: true,
            minVersion: '6.29',
            maxVersion: '8',
            condaSpec: 'ipykernel',
            pipSpec: 'ipykernel>=6.29,<8'
        });
        expect(packages[1]).toMatchObject({
            name: 'jupyter_client',
            required: true,
            minVersion: '8',
            maxVersion: '9',
            condaSpec: 'jupyter_client',
            pipSpec: 'jupyter-client>=8,<9'
        });
        expect(packages[2]).toMatchObject({
            name: 'ipython',
            required: false,
            minVersion: '8',
            maxVersion: '9',
            condaSpec: 'ipython<9'
        });
    });
});

describe('NotebookReadinessCoordinator picker readiness', () => {
    it('probes the exact target revision and maps ready rows to bounded text', async () => {
        const environment = makeEnvironment();
        const target = makeTarget();
        const { provider, listPythonTargets, probeNotebookReadiness } = makeProvider([target]);
        probeNotebookReadiness.mockResolvedValue(makeReadiness(target, 'ready'));
        const coordinator = new NotebookReadinessCoordinator(provider, { pickerWaitMs: 50 });

        const displays = await coordinator.getPickerReadiness([environment], { waitMs: 200 });

        expect(displays.get(environmentPickerKey(environment))).toEqual({ state: 'ready', label: 'Notebook ready' });
        expect(listPythonTargets).toHaveBeenCalledWith({ searchWorkspace: true });
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(1);
        const request = probeNotebookReadiness.mock.calls[0][0] as NotebookReadinessRequest;
        expect(request.targetId).toBe(target.id);
        expect(request.revision).toBe(target.revision);
        expect(request.packages.map((pkg) => pkg.name)).toEqual(['ipykernel', 'jupyter_client', 'ipython']);
    });

    it('returns Checking within the bounded wait, then reuses the cached result', async () => {
        const environment = makeEnvironment();
        const target = makeTarget();
        const { provider, probeNotebookReadiness } = makeProvider([target]);
        const gate = deferred<NotebookReadiness>();
        probeNotebookReadiness.mockReturnValueOnce(gate.promise);
        const coordinator = new NotebookReadinessCoordinator(provider, { pickerWaitMs: 50 });

        const first = await coordinator.getPickerReadiness([environment], { waitMs: 5 });
        expect(first.get(environmentPickerKey(environment))).toEqual({ state: 'checking', label: 'Checking' });
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(1);

        gate.resolve(makeReadiness(target, 'ready'));
        const second = await coordinator.getPickerReadiness([environment], { waitMs: 100 });
        expect(second.get(environmentPickerKey(environment))).toEqual({ state: 'ready', label: 'Notebook ready' });
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(1);

        const third = await coordinator.getPickerReadiness([environment], { waitMs: 100 });
        expect(third.get(environmentPickerKey(environment))?.state).toBe('ready');
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(1);
    });

    it('coalesces identical in-flight probes', async () => {
        const target = makeTarget();
        const { provider, probeNotebookReadiness } = makeProvider([target]);
        const gate = deferred<NotebookReadiness>();
        probeNotebookReadiness.mockReturnValueOnce(gate.promise);
        const coordinator = new NotebookReadinessCoordinator(provider, { pickerWaitMs: 50 });

        const first = coordinator.getTargetReadiness(target);
        const second = coordinator.getTargetReadiness(target);
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(1);

        gate.resolve(makeReadiness(target, 'ready'));
        const [firstResult, secondResult] = await Promise.all([first, second]);
        expect(firstResult.state).toBe('ready');
        expect(secondResult.state).toBe('ready');
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(1);
    });

    it('bounds concurrent probes across environments', async () => {
        const environments = ['a', 'b', 'c', 'd'].map((name) =>
            makeEnvironment({ name, envPath: `/workspace/${name}`, pythonPath: `/workspace/${name}/bin/python` })
        );
        const targets = environments.map((environment, index) =>
            makeTarget({ id: `target-${index}`, displayName: environment.name, revision: 'rev-1' })
        );
        const { provider, probeNotebookReadiness } = makeProvider(targets);
        const gates = new Map<string, Deferred<NotebookReadiness>>();
        probeNotebookReadiness.mockImplementation((request: NotebookReadinessRequest) => {
            const gate = deferred<NotebookReadiness>();
            gates.set(request.targetId, gate);
            return gate.promise;
        });
        const coordinator = new NotebookReadinessCoordinator(provider, {
            pickerWaitMs: 50,
            maxConcurrentProbes: 2
        });

        const first = await coordinator.getPickerReadiness(environments, { waitMs: 5 });
        for (const environment of environments) {
            expect(first.get(environmentPickerKey(environment))).toEqual({ state: 'checking', label: 'Checking' });
        }
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(2);

        const firstBatch = [...gates.keys()];
        for (const targetId of firstBatch) {
            const target = targets.find((candidate) => candidate.id === targetId)!;
            gates.get(targetId)!.resolve(makeReadiness(target, 'ready'));
        }
        await vi.waitFor(() => expect(probeNotebookReadiness).toHaveBeenCalledTimes(4));

        for (const target of targets) {
            if (!firstBatch.includes(target.id)) {
                gates.get(target.id)!.resolve(makeReadiness(target, 'ready'));
            }
        }
        const final = await coordinator.getPickerReadiness(environments, { waitMs: 200 });
        for (const environment of environments) {
            expect(final.get(environmentPickerKey(environment))?.state).toBe('ready');
        }
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(4);
    });

    it('ignores mismatched readiness results and does not cache them', async () => {
        const environment = makeEnvironment();
        const target = makeTarget();
        const { provider, probeNotebookReadiness } = makeProvider([target]);
        probeNotebookReadiness.mockImplementation(async () => makeReadiness({ id: target.id, revision: 'rev-other' }, 'ready'));
        const coordinator = new NotebookReadinessCoordinator(provider, { pickerWaitMs: 50 });

        const first = await coordinator.getPickerReadiness([environment], { waitMs: 200 });
        const display = first.get(environmentPickerKey(environment));
        expect(display).toMatchObject({ state: 'unavailable', label: 'Unavailable' });
        expect(display?.reason).toContain('mismatched target');
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(1);

        await coordinator.getPickerReadiness([environment], { waitMs: 200 });
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(2);
    });

    it('ignores stale results after a target revision changes', async () => {
        const environment = makeEnvironment();
        const targetRev1 = makeTarget({ revision: 'rev-1' });
        const targetRev2 = makeTarget({ revision: 'rev-2' });
        let currentTarget = targetRev1;
        const { provider, listPythonTargets, probeNotebookReadiness } = makeProvider([targetRev1]);
        listPythonTargets.mockImplementation(async () => ({ targets: [currentTarget] }));
        const oldGate = deferred<NotebookReadiness>();
        probeNotebookReadiness.mockImplementation((request: NotebookReadinessRequest) => {
            if (request.revision === 'rev-1') {
                return oldGate.promise;
            }
            return Promise.resolve(makeRequestReadiness(request, 'ready'));
        });
        const coordinator = new NotebookReadinessCoordinator(provider, { pickerWaitMs: 50 });

        const first = await coordinator.getPickerReadiness([environment], { waitMs: 5 });
        expect(first.get(environmentPickerKey(environment))).toEqual({ state: 'checking', label: 'Checking' });
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(1);

        currentTarget = targetRev2;
        const second = await coordinator.getPickerReadiness([environment], { waitMs: 200 });
        expect(second.get(environmentPickerKey(environment))?.state).toBe('ready');
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(2);

        oldGate.resolve(makeReadiness(targetRev1, 'needsInstall', { missingPackages: ['ipykernel'] }));
        await delay();
        const third = await coordinator.getPickerReadiness([environment], { waitMs: 200 });
        expect(third.get(environmentPickerKey(environment))?.state).toBe('ready');
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(2);

        const staleDirect = await coordinator.getTargetReadiness(targetRev1);
        expect(staleDirect.state).toBe('unavailable');
        expect(staleDirect.message).toContain('changed');
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(2);
    });

    it('ignores late results from a superseded probe generation after refresh', async () => {
        const environment = makeEnvironment();
        const target = makeTarget();
        const { provider, probeNotebookReadiness } = makeProvider([target]);
        const oldGate = deferred<NotebookReadiness>();
        let callCount = 0;
        probeNotebookReadiness.mockImplementation((request: NotebookReadinessRequest) => {
            callCount += 1;
            if (callCount === 1) {
                return oldGate.promise;
            }
            return Promise.resolve(makeRequestReadiness(request, 'ready'));
        });
        const coordinator = new NotebookReadinessCoordinator(provider, { pickerWaitMs: 50 });

        const first = await coordinator.getPickerReadiness([environment], { waitMs: 5 });
        expect(first.get(environmentPickerKey(environment))?.state).toBe('checking');
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(1);

        const second = await coordinator.getPickerReadiness([environment], { waitMs: 200, refresh: true });
        expect(second.get(environmentPickerKey(environment))?.state).toBe('ready');
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(2);

        oldGate.resolve(makeReadiness(target, 'needsInstall', { missingPackages: ['ipykernel'] }));
        await delay();
        const third = await coordinator.getPickerReadiness([environment], { waitMs: 200 });
        expect(third.get(environmentPickerKey(environment))?.state).toBe('ready');
        expect(probeNotebookReadiness).toHaveBeenCalledTimes(2);
    });

    it('times out a slow readiness probe to Unavailable instead of blocking the picker', async () => {
        const environment = makeEnvironment();
        const target = makeTarget();
        const { provider, probeNotebookReadiness } = makeProvider([target]);
        probeNotebookReadiness.mockReturnValue(new Promise<NotebookReadiness>(() => undefined));
        const coordinator = new NotebookReadinessCoordinator(provider, {
            pickerWaitMs: 100,
            probeTimeoutMs: 10
        });

        const displays = await coordinator.getPickerReadiness([environment], { waitMs: 100 });

        expect(displays.get(environmentPickerKey(environment))).toMatchObject({
            state: 'unavailable',
            label: 'Unavailable'
        });
        expect(displays.get(environmentPickerKey(environment))?.reason).toContain('timed out');
    });

    it('falls back gracefully when target listing fails', async () => {
        const environment = makeEnvironment();
        const { provider, listPythonTargets, probeNotebookReadiness } = makeProvider();
        listPythonTargets.mockRejectedValue(new Error('listing exploded'));
        const coordinator = new NotebookReadinessCoordinator(provider, { pickerWaitMs: 50 });

        const displays = await coordinator.getPickerReadiness([environment], { waitMs: 100 });

        expect(displays.size).toBe(0);
        expect(probeNotebookReadiness).not.toHaveBeenCalled();
    });
});
