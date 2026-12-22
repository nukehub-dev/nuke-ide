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

function createContribution(active: boolean) {
    const frontend = {
        getProfileInfo: vi.fn(async () => ({ profile: active ? 'native' : 'legacy', nukeToolsActive: active })),
        onOutput: vi.fn(() => ({ dispose: vi.fn() })),
        onExit: vi.fn(() => ({ dispose: vi.fn() }))
    };
    const contribution = new NukePytestTestContribution();
    Object.assign(contribution as unknown as Record<string, unknown>, {
        frontend,
        workspaceService: {},
        workspaceTrustService: {},
        nukeCore: {},
        outputController: {}
    });
    return { contribution, frontend };
}

describe('NukePytestTestContribution', () => {
    it('registers the pytest TestController only in profiles where Nuke Python owns actions', async () => {
        const inactive = createContribution(false);
        const inactiveService = { registerTestController: vi.fn(() => ({ dispose: vi.fn() })) };
        inactive.contribution.registerTestControllers(inactiveService as never);
        await vi.waitFor(() => expect(inactive.frontend.getProfileInfo).toHaveBeenCalled());
        await Promise.resolve();
        expect(inactiveService.registerTestController).not.toHaveBeenCalled();
        inactive.contribution.dispose();

        const active = createContribution(true);
        const registration = { dispose: vi.fn() };
        const activeService = { registerTestController: vi.fn((_controller: unknown) => registration) };
        active.contribution.registerTestControllers(activeService as never);
        await vi.waitFor(() => expect(activeService.registerTestController).toHaveBeenCalledTimes(1));
        const controller = activeService.registerTestController.mock.calls[0][0] as unknown;
        expect(controller).toBeInstanceOf(NukePytestTestController);
        active.contribution.dispose();
        expect(registration.dispose).toHaveBeenCalled();
        expect((controller as NukePytestTestController).tests).toEqual([]);
    });

    it('does not register twice and tolerates profile lookup failures', async () => {
        const failing = createContribution(true);
        failing.frontend.getProfileInfo.mockRejectedValueOnce(new Error('offline'));
        const service = { registerTestController: vi.fn() };
        failing.contribution.registerTestControllers(service as never);
        await vi.waitFor(() => expect(failing.frontend.getProfileInfo).toHaveBeenCalled());
        await Promise.resolve();
        expect(service.registerTestController).not.toHaveBeenCalled();

        const active = createContribution(true);
        const registration = { dispose: vi.fn() };
        const activeService = { registerTestController: vi.fn(() => registration) };
        active.contribution.registerTestControllers(activeService as never);
        active.contribution.registerTestControllers(activeService as never);
        await vi.waitFor(() => expect(activeService.registerTestController).toHaveBeenCalledTimes(1));
        active.contribution.dispose();
    });

    it('registers when the backend profile arrives after the initial lookup failed', async () => {
        const failing = createContribution(true);
        failing.frontend.getProfileInfo.mockRejectedValueOnce(new Error('Python backend is unavailable.'));
        let listener: ((info: { profile: string; nukeToolsActive: boolean }) => void) | undefined;
        Object.assign(failing.frontend as unknown as Record<string, unknown>, {
            onDidChangeProfileInfo: (next: (info: { profile: string; nukeToolsActive: boolean }) => void) => {
                listener = next;
                return { dispose: vi.fn() };
            }
        });
        const service = { registerTestController: vi.fn(() => ({ dispose: vi.fn() })) };
        failing.contribution.registerTestControllers(service as never);
        await vi.waitFor(() => expect(failing.frontend.getProfileInfo).toHaveBeenCalled());
        expect(service.registerTestController).not.toHaveBeenCalled();
        listener?.({ profile: 'legacy', nukeToolsActive: false });
        expect(service.registerTestController).not.toHaveBeenCalled();
        listener?.({ profile: 'native', nukeToolsActive: true });
        expect(service.registerTestController).toHaveBeenCalledTimes(1);
        listener?.({ profile: 'native', nukeToolsActive: true });
        expect(service.registerTestController).toHaveBeenCalledTimes(1);
        failing.contribution.dispose();
    });
});
