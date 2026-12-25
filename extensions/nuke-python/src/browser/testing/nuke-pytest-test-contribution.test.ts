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

vi.mock('@theia/test/lib/browser/test-service', () => ({
    TestContribution: Symbol('TestContribution'),
    TestRunProfileKind: { Run: 1, Debug: 2, Coverage: 3 },
    TestExecutionState: { Queued: 1, Running: 2, Passed: 3, Failed: 4, Skipped: 5, Errored: 6 }
}));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({
    WorkspaceTrustService: class WorkspaceTrustService {}
}));
vi.mock('nuke-core/lib/browser/services', () => ({ NukeCoreService: class NukeCoreService {} }));
vi.mock('../nuke-python-frontend-service', () => ({ NukePythonFrontendService: class NukePythonFrontendService {} }));
vi.mock('../nuke-python-output-controller', () => ({ NukePythonOutputController: class NukePythonOutputController {} }));

import { NukePytestTestContribution } from './nuke-pytest-test-contribution';
import { NukePytestTestController } from './nuke-pytest-test-controller';

function createContribution(applicationState?: { state: string; reachedState: ReturnType<typeof vi.fn> }) {
    const frontend = {
        onOutput: vi.fn(() => ({ dispose: vi.fn() })),
        onExit: vi.fn(() => ({ dispose: vi.fn() }))
    };
    const contribution = new NukePytestTestContribution();
    Object.assign(contribution as unknown as Record<string, unknown>, {
        frontend,
        workspaceService: {},
        workspaceTrustService: {},
        nukeCore: {},
        outputController: {},
        ...(applicationState ? { applicationState } : {})
    });
    return { contribution, frontend };
}

describe('NukePytestTestContribution', () => {
    it('registers the pytest TestController once and disposes it with the contribution', () => {
        const { contribution } = createContribution();
        const registration = { dispose: vi.fn() };
        const service = { registerTestController: vi.fn((_controller: unknown) => registration) };
        contribution.registerTestControllers(service as never);
        expect(service.registerTestController).toHaveBeenCalledTimes(1);
        const controller = service.registerTestController.mock.calls[0][0] as unknown;
        expect(controller).toBeInstanceOf(NukePytestTestController);
        expect((controller as NukePytestTestController).tests).toEqual([]);
        contribution.registerTestControllers(service as never);
        expect(service.registerTestController).toHaveBeenCalledTimes(1);
        contribution.dispose();
        expect(registration.dispose).toHaveBeenCalled();
    });

    it('waits for initialized_layout when the application state is not ready', async () => {
        let resolveLayout!: () => void;
        const reached = new Promise<void>((resolve) => {
            resolveLayout = resolve;
        });
        const applicationState = {
            state: 'initializing',
            reachedState: vi.fn(() => reached)
        };
        const { contribution } = createContribution(applicationState);
        const registration = { dispose: vi.fn() };
        const service = { registerTestController: vi.fn(() => registration) };
        contribution.registerTestControllers(service as never);
        expect(service.registerTestController).not.toHaveBeenCalled();
        resolveLayout();
        await vi.waitFor(() => expect(service.registerTestController).toHaveBeenCalledTimes(1));
        contribution.dispose();
        expect(registration.dispose).toHaveBeenCalled();
    });

    it('does not register after disposal while waiting for layout and tolerates registration errors', async () => {
        let resolveLayout!: () => void;
        const reached = new Promise<void>((resolve) => {
            resolveLayout = resolve;
        });
        const disposed = createContribution({
            state: 'initializing',
            reachedState: vi.fn(() => reached)
        });
        const disposedService = { registerTestController: vi.fn() };
        disposed.contribution.registerTestControllers(disposedService as never);
        disposed.contribution.dispose();
        resolveLayout();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(disposedService.registerTestController).not.toHaveBeenCalled();

        const failing = createContribution();
        const failingService = {
            registerTestController: vi.fn(() => {
                throw new Error('boom');
            })
        };
        expect(() => failing.contribution.registerTestControllers(failingService as never)).not.toThrow();
        failing.contribution.dispose();
    });
});
