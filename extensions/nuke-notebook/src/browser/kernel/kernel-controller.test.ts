// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';

vi.mock('@theia/notebook/lib/browser/service/notebook-kernel-service', () => ({ NotebookKernelService: class NotebookKernelService {} }));
vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({ NotebookService: class NotebookService {} }));
vi.mock('@theia/notebook/lib/browser/service/notebook-execution-state-service', () => ({
    NotebookExecutionStateService: class NotebookExecutionStateService {}
}));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({ WorkspaceTrustService: class WorkspaceTrustService {} }));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/core/lib/common/quick-pick-service', () => ({ QuickPickService: Symbol('QuickPickService') }));
vi.mock('nuke-core/lib/browser/services', () => ({ NukeCoreService: class NukeCoreService {} }));
vi.mock('../notebook-session-service', () => ({ NotebookSessionService: class NotebookSessionService {} }));
import { Disposable, URI } from '@theia/core/lib/common';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import { NotebookKernelController } from './kernel-controller';
import type { NativeNotebookKernel } from './native-notebook-kernel';

const TARGET_A: PythonTargetRef = {
    id: 'conda:a',
    kind: 'conda',
    displayName: 'same-name',
    displayPath: '/opt/envs/a/bin/python',
    pythonVersion: '3.13.1',
    revision: 'rev-a'
};
const TARGET_B: PythonTargetRef = {
    id: 'venv:b',
    kind: 'venv',
    displayName: 'same-name',
    displayPath: '/workspace/.venv/bin/python',
    pythonVersion: '3.12.4',
    revision: 'rev-b'
};
const TARGET_C: PythonTargetRef = {
    id: 'system:c',
    kind: 'system',
    displayName: 'system-python',
    pythonVersion: '3.11.8',
    revision: 'rev-c'
};

interface Harness {
    controller: NotebookKernelController;
    registered: Map<string, { kernel: NativeNotebookKernel; disposed: boolean; dispose: ReturnType<typeof vi.fn> }>;
    registerKernel: ReturnType<typeof vi.fn>;
    selectKernelForNotebook: ReturnType<typeof vi.fn>;
    selectTargetForNotebook: ReturnType<typeof vi.fn>;
    listPythonTargets: ReturnType<typeof vi.fn>;
    envListeners: Array<() => void>;
}

function createHarness(): Harness {
    const registered = new Map<string, { kernel: NativeNotebookKernel; disposed: boolean; dispose: ReturnType<typeof vi.fn> }>();
    const registerKernel = vi.fn((kernel: NativeNotebookKernel) => {
        const registration = Disposable.create(() => {
            entry.disposed = true;
        });
        const dispose = vi.fn(() => registration.dispose());
        const entry = { kernel, disposed: false, dispose };
        registered.set(kernel.id, entry);
        return { dispose };
    });
    const selectKernelForNotebook = vi.fn();
    const selectTargetForNotebook = vi.fn(async () => ({ ok: true }));
    const listPythonTargets = vi.fn(async () => ({ targets: [TARGET_A, TARGET_B, TARGET_C], selectedTargetId: TARGET_A.id }));
    const envListeners: Array<() => void> = [];
    const controller = new NotebookKernelController();
    const internals = controller as unknown as Record<string, unknown>;
    internals.notebookKernelService = {
        registerKernel,
        selectKernelForNotebook
    };
    internals.notebookSessionService = {
        executeCellsFromKernel: vi.fn(async () => undefined),
        cancelCellsFromKernel: vi.fn(async () => undefined),
        failExecutionRequest: vi.fn(async () => undefined),
        selectTargetForNotebook
    };
    internals.nukeCore = {
        listPythonTargets,
        onEnvironmentChanged: (listener: () => void) => {
            envListeners.push(listener);
            return Disposable.create(() => {
                const index = envListeners.indexOf(listener);
                if (index >= 0) {
                    envListeners.splice(index, 1);
                }
            });
        }
    };
    return { controller, registered, registerKernel, selectKernelForNotebook, selectTargetForNotebook, listPythonTargets, envListeners };
}

describe('NotebookKernelController', () => {
    it('registers one kernel per target and shows the path only for ambiguous labels', async () => {
        const harness = createHarness();
        await harness.controller.refreshKernels();

        const kernels = harness.controller.getRegisteredKernels();
        expect(kernels).toHaveLength(3);
        expect(harness.registerKernel).toHaveBeenCalledTimes(3);
        const kernelA = harness.controller.getKernelForTarget(TARGET_A.id)!;
        const kernelB = harness.controller.getKernelForTarget(TARGET_B.id)!;
        const kernelC = harness.controller.getKernelForTarget(TARGET_C.id)!;
        expect(kernelA.detail).toBe('/opt/envs/a/bin/python');
        expect(kernelB.detail).toBe('/workspace/.venv/bin/python');
        expect(kernelC.detail).toBeUndefined();
        expect(kernelA.id).not.toBe(kernelB.id);
        expect(kernelA.label).toBe('same-name');
        expect(kernelA.description).toBe('Python 3.13.1');
        expect(harness.listPythonTargets).toHaveBeenCalledWith({ searchWorkspace: true });
        harness.controller.dispose();
    });

    it('replaces kernels when a target revision changes and removes vanished targets', async () => {
        const harness = createHarness();
        await harness.controller.refreshKernels();
        const oldA = harness.controller.getKernelForTarget(TARGET_A.id)!;
        const oldB = harness.controller.getKernelForTarget(TARGET_B.id)!;

        const updatedA: PythonTargetRef = { ...TARGET_A, revision: 'rev-a2', pythonVersion: '3.13.2' };
        const updatedC: PythonTargetRef = { ...TARGET_C, displayPath: undefined };
        harness.listPythonTargets.mockResolvedValueOnce({ targets: [updatedA, updatedC], selectedTargetId: updatedA.id });
        await harness.controller.refreshKernels();

        expect(harness.controller.getRegisteredKernels()).toHaveLength(2);
        const newA = harness.controller.getKernelForTarget(TARGET_A.id)!;
        expect(newA).not.toBe(oldA);
        expect(newA.targetRevision).toBe('rev-a2');
        expect(newA.description).toBe('Python 3.13.2');
        expect(newA.detail).toBeUndefined();
        expect(harness.controller.getKernelForTarget(TARGET_B.id)).toBeUndefined();
        expect(harness.registered.get(oldA.id)?.disposed).toBe(true);
        expect(harness.registered.get(oldB.id)?.disposed).toBe(true);
        expect(harness.controller.getKernelForTarget(TARGET_C.id)).toBeDefined();
        harness.controller.dispose();
    });

    it('updates ambiguous detail when another target disappears without replacing the kernel', async () => {
        const harness = createHarness();
        await harness.controller.refreshKernels();
        const kernelA = harness.controller.getKernelForTarget(TARGET_A.id)!;
        const changes: unknown[] = [];
        kernelA.onDidChange((change) => changes.push(change));

        harness.listPythonTargets.mockResolvedValueOnce({ targets: [TARGET_A, TARGET_C], selectedTargetId: TARGET_A.id });
        await harness.controller.refreshKernels();
        const sameA = harness.controller.getKernelForTarget(TARGET_A.id)!;
        expect(sameA).toBe(kernelA);
        expect(sameA.detail).toBeUndefined();
        expect(changes).toEqual([{ detail: true }]);
        harness.controller.dispose();
    });

    it('keeps existing kernels when target discovery fails', async () => {
        const harness = createHarness();
        await harness.controller.refreshKernels();
        const before = harness.controller.getRegisteredKernels();
        harness.listPythonTargets.mockRejectedValueOnce(new Error('core offline'));
        await harness.controller.refreshKernels();
        expect(harness.controller.getRegisteredKernels()).toEqual(before);
        harness.controller.dispose();
    });

    it('coalesces concurrent refresh requests', async () => {
        const harness = createHarness();
        let resolveList: ((value: { targets: PythonTargetRef[]; selectedTargetId?: string }) => void) | undefined;
        harness.listPythonTargets.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveList = resolve;
                })
        );
        const first = harness.controller.refreshKernels();
        const second = harness.controller.refreshKernels();
        resolveList!({ targets: [TARGET_C] });
        await Promise.all([first, second]);
        expect(harness.listPythonTargets).toHaveBeenCalledTimes(1);
        expect(harness.controller.getRegisteredKernels()).toHaveLength(1);
        harness.controller.dispose();
    });

    it('explicitly selects a registered kernel through the session service and Theia kernel service', async () => {
        const harness = createHarness();
        await harness.controller.refreshKernels();
        const kernel = harness.controller.getKernelForTarget(TARGET_A.id)!;
        const model = { uri: new URI('file:///workspace/demo.ipynb') } as NotebookModel;
        const result = await harness.controller.selectKernelForNotebook(kernel, model);
        expect(result.ok).toBe(true);
        expect(harness.selectTargetForNotebook).toHaveBeenCalledWith(model.uri, kernel.target, { confirmSwitch: true });
        expect(harness.selectKernelForNotebook).toHaveBeenCalledWith(kernel, model);

        harness.selectTargetForNotebook.mockResolvedValueOnce({
            ok: false,
            error: { code: 'denied', message: 'no', retryable: false, terminal: true }
        });
        const second = await harness.controller.selectKernelForNotebook(kernel, model, { confirmSwitch: false });
        expect(second.ok).toBe(false);
        expect(harness.selectKernelForNotebook).toHaveBeenCalledTimes(1);
        harness.controller.dispose();
    });

    it('rejects selection of an unregistered or stale kernel', async () => {
        const harness = createHarness();
        await harness.controller.refreshKernels();
        const staleKernel = harness.controller.getKernelForTarget(TARGET_A.id)!;
        const updatedA: PythonTargetRef = { ...TARGET_A, revision: 'rev-a2' };
        harness.listPythonTargets.mockResolvedValueOnce({ targets: [updatedA], selectedTargetId: updatedA.id });
        await harness.controller.refreshKernels();
        const model = { uri: new URI('file:///workspace/demo.ipynb') } as NotebookModel;
        const result = await harness.controller.selectKernelForNotebook(staleKernel, model);
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('staleTarget');
        expect(harness.selectTargetForNotebook).not.toHaveBeenCalled();
        expect(harness.selectKernelForNotebook).not.toHaveBeenCalled();
        harness.controller.dispose();
    });

    it('waits for positive readiness before registering and fails closed while pending', async () => {
        const harness = createHarness();
        let resolveReadiness: ((value: { ready: boolean; nativeExecution: boolean; profile: string }) => void) | undefined;
        const getReadiness = vi.fn(
            () =>
                new Promise<{ ready: boolean; nativeExecution: boolean; profile: string }>((resolve) => {
                    resolveReadiness = resolve;
                })
        );
        (harness.controller as unknown as Record<string, unknown>).backendService = { getReadiness };
        (harness.controller as unknown as { init(): void }).init();
        expect(harness.controller.isNativeExecutionEnabled()).toBe(false);
        expect(harness.controller.getReadinessState()).toBe('pending');
        expect(harness.envListeners).toHaveLength(1);
        harness.envListeners[0]();
        const explicit = harness.controller.refreshKernels();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(getReadiness).toHaveBeenCalledTimes(1);
        expect(harness.listPythonTargets).not.toHaveBeenCalled();
        expect(harness.registerKernel).not.toHaveBeenCalled();
        resolveReadiness!({ ready: false, nativeExecution: false, profile: 'legacy' });
        await explicit;
        expect(harness.controller.isNativeExecutionEnabled()).toBe(false);
        expect(harness.controller.getReadinessState()).toBe('disabled');
        expect(harness.registerKernel).not.toHaveBeenCalled();
        harness.controller.dispose();
    });

    it('enables registration only after readiness explicitly allows native execution', async () => {
        const harness = createHarness();
        let resolveReadiness: ((value: { ready: boolean; nativeExecution: boolean; profile: string }) => void) | undefined;
        const getReadiness = vi.fn(
            () =>
                new Promise<{ ready: boolean; nativeExecution: boolean; profile: string }>((resolve) => {
                    resolveReadiness = resolve;
                })
        );
        (harness.controller as unknown as Record<string, unknown>).backendService = { getReadiness };
        (harness.controller as unknown as { init(): void }).init();
        await new Promise((resolve) => setTimeout(resolve, 0));
        resolveReadiness!({ ready: true, nativeExecution: true, profile: 'native' });
        await vi.waitFor(() => expect(harness.controller.getRegisteredKernels()).toHaveLength(3));
        expect(harness.controller.isNativeExecutionEnabled()).toBe(true);
        expect(harness.controller.getReadinessState()).toBe('enabled');
        expect(harness.listPythonTargets).toHaveBeenCalledTimes(1);
        expect(harness.registerKernel).toHaveBeenCalledTimes(3);
        harness.controller.dispose();
    });

    it('does not register native kernels when the helper readiness is unavailable', async () => {
        const harness = createHarness();
        const getReadiness = vi.fn(async () => ({ ready: false, nativeExecution: true, profile: 'native' }));
        (harness.controller as unknown as Record<string, unknown>).backendService = { getReadiness };
        (harness.controller as unknown as { init(): void }).init();
        await vi.waitFor(() => expect(getReadiness).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(harness.controller.getReadinessState()).toBe('helper-unavailable'));
        expect(harness.controller.isNativeExecutionEnabled()).toBe(false);
        expect(harness.listPythonTargets).not.toHaveBeenCalled();
        expect(harness.registerKernel).not.toHaveBeenCalled();
        harness.controller.dispose();
    });

    it('fails closed when readiness rejects and retries only on explicit refresh', async () => {
        const harness = createHarness();
        const getReadiness = vi
            .fn()
            .mockRejectedValueOnce(new Error('rpc unavailable'))
            .mockResolvedValueOnce({ ready: true, nativeExecution: true, profile: 'native' });
        (harness.controller as unknown as Record<string, unknown>).backendService = { getReadiness };
        (harness.controller as unknown as { init(): void }).init();
        await vi.waitFor(() => expect(getReadiness).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(harness.controller.getReadinessState()).toBe('error'));
        expect(harness.controller.isNativeExecutionEnabled()).toBe(false);
        expect(harness.listPythonTargets).not.toHaveBeenCalled();
        expect(harness.registerKernel).not.toHaveBeenCalled();
        // Environment events must not trigger implicit registration.
        harness.envListeners[0]();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(getReadiness).toHaveBeenCalledTimes(1);
        expect(harness.registerKernel).not.toHaveBeenCalled();
        // An explicit refresh may re-probe readiness and register once allowed.
        await harness.controller.refreshKernels();
        expect(getReadiness).toHaveBeenCalledTimes(2);
        expect(harness.registerKernel).toHaveBeenCalledTimes(3);
        expect(harness.controller.getReadinessState()).toBe('enabled');
        harness.controller.dispose();
    });

    it('treats malformed readiness responses as errors without registering kernels', async () => {
        const malformed: unknown[] = [
            {},
            null,
            undefined,
            [],
            'ready',
            { ready: true },
            { nativeExecution: true },
            { ready: 'true', nativeExecution: true },
            { ready: true, nativeExecution: 'true' },
            { ready: true, nativeExecution: false },
            { ready: false, nativeExecution: false, profile: 42 }
        ];
        for (const response of malformed) {
            const harness = createHarness();
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const getReadiness = vi.fn(async () => response);
            (harness.controller as unknown as Record<string, unknown>).backendService = { getReadiness };
            (harness.controller as unknown as { init(): void }).init();
            await vi.waitFor(() => expect(getReadiness).toHaveBeenCalledTimes(1));
            await vi.waitFor(() => expect(harness.controller.getReadinessState()).toBe('error'));
            expect(harness.controller.isNativeExecutionEnabled()).toBe(false);
            expect(harness.listPythonTargets).not.toHaveBeenCalled();
            expect(harness.registerKernel).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalled();
            warn.mockRestore();
            harness.controller.dispose();
        }
    });

    it('recovers from a malformed readiness response on explicit refresh', async () => {
        const harness = createHarness();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const getReadiness = vi
            .fn()
            .mockResolvedValueOnce({})
            .mockResolvedValueOnce({ ready: true, nativeExecution: true, profile: 'native' });
        (harness.controller as unknown as Record<string, unknown>).backendService = { getReadiness };
        (harness.controller as unknown as { init(): void }).init();
        await vi.waitFor(() => expect(getReadiness).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(harness.controller.getReadinessState()).toBe('error'));
        expect(harness.controller.isNativeExecutionEnabled()).toBe(false);
        expect(harness.listPythonTargets).not.toHaveBeenCalled();
        expect(harness.registerKernel).not.toHaveBeenCalled();
        // Environment events must not trigger implicit re-probing.
        harness.envListeners[0]();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(getReadiness).toHaveBeenCalledTimes(1);
        expect(harness.registerKernel).not.toHaveBeenCalled();
        // An explicit refresh re-probes readiness and registers once valid.
        await harness.controller.refreshKernels();
        expect(getReadiness).toHaveBeenCalledTimes(2);
        expect(harness.controller.getReadinessState()).toBe('enabled');
        expect(harness.controller.isNativeExecutionEnabled()).toBe(true);
        expect(harness.controller.getRegisteredKernels()).toHaveLength(3);
        expect(harness.registerKernel).toHaveBeenCalledTimes(3);
        warn.mockRestore();
        harness.controller.dispose();
    });

    it('refreshes on Core environment changes and disposes registrations', async () => {
        const harness = createHarness();
        (harness.controller as unknown as { init(): void }).init();
        await harness.controller.refreshKernels();
        expect(harness.listPythonTargets).toHaveBeenCalledTimes(1);
        expect(harness.envListeners).toHaveLength(1);
        harness.listPythonTargets.mockResolvedValueOnce({ targets: [TARGET_C], selectedTargetId: TARGET_C.id });
        harness.envListeners[0]();
        await harness.controller.refreshKernels();
        expect(harness.listPythonTargets).toHaveBeenCalledTimes(2);
        expect(harness.controller.getRegisteredKernels()).toHaveLength(1);

        const kernel = harness.controller.getRegisteredKernels()[0];
        harness.controller.dispose();
        harness.controller.dispose();
        expect(harness.registered.get(kernel.id)?.disposed).toBe(true);
        expect(harness.controller.getRegisteredKernels()).toEqual([]);
        expect(harness.envListeners).toHaveLength(0);
    });
});
