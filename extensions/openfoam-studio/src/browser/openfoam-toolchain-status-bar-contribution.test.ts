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
import type { CommandRegistry } from '@theia/core/lib/common/command';
import type { StatusBar, StatusBarEntry } from '@theia/core/lib/browser/status-bar/status-bar-types';
import type { FfnEnvironmentStatus } from '../common/openfoam-studio-protocol';
import { OPENFOAM_TOOLCHAIN_STATUS_ID, OpenFOAMToolchainStatusService } from './openfoam-toolchain-status';
import { OpenFOAMToolchainStatusBarContribution } from './openfoam-toolchain-status-bar-contribution';
import { OpenFOAMCommands } from './commands/openfoam-commands';

// The command module pulls Theia browser services that need a DOM; the status
// item only needs the stable review-command id.
vi.mock('./commands/openfoam-commands', () => ({
    OpenFOAMCommands: {
        REVIEW_ENVIRONMENT: { id: 'nuke.openfoam.reviewEnvironment' }
    }
}));

function status(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: false,
        ffnAvailable: true,
        openfoamAvailable: true,
        solverAvailable: false,
        foamlibAvailable: true,
        missing: ['GeN-Foam'],
        findings: [],
        ...overrides
    } as FfnEnvironmentStatus;
}

function setup(): {
    contribution: OpenFOAMToolchainStatusBarContribution;
    service: OpenFOAMToolchainStatusService;
    setElement: ReturnType<typeof vi.fn>;
    removeElement: ReturnType<typeof vi.fn>;
    executeCommand: ReturnType<typeof vi.fn>;
} {
    const setElement = vi.fn(async (_id: string, _entry: StatusBarEntry) => undefined);
    const removeElement = vi.fn(async (_id: string) => undefined);
    const executeCommand = vi.fn(async () => undefined);
    const service = new OpenFOAMToolchainStatusService();
    const contribution = new OpenFOAMToolchainStatusBarContribution();
    (contribution as unknown as { statusBar: StatusBar }).statusBar = { setElement, removeElement } as unknown as StatusBar;
    (contribution as unknown as { commands: CommandRegistry }).commands = { executeCommand } as unknown as CommandRegistry;
    (contribution as unknown as { toolchainStatus: OpenFOAMToolchainStatusService }).toolchainStatus = service;
    contribution.onStart();
    return { contribution, service, setElement, removeElement, executeCommand };
}

describe('OpenFOAMToolchainStatusBarContribution', () => {
    it('stays hidden until the dashboard is visible', () => {
        const { setElement, removeElement } = setup();
        expect(removeElement).toHaveBeenCalledWith(OPENFOAM_TOOLCHAIN_STATUS_ID);
        expect(setElement).not.toHaveBeenCalled();
    });

    it('renders the shared toolchain label while the dashboard is visible', () => {
        const { service, setElement } = setup();
        service.publish(status());
        service.setDashboardVisible(true);

        expect(setElement).toHaveBeenCalledWith(
            OPENFOAM_TOOLCHAIN_STATUS_ID,
            expect.objectContaining({
                text: 'OpenFOAM: Missing GeN-Foam',
                tooltip: expect.stringContaining('Missing: GeN-Foam')
            })
        );
    });

    it('removes the item when the dashboard hides', () => {
        const { service, removeElement } = setup();
        service.setDashboardVisible(true);
        removeElement.mockClear();
        service.setDashboardVisible(false);
        expect(removeElement).toHaveBeenCalledWith(OPENFOAM_TOOLCHAIN_STATUS_ID);
    });

    it('runs the environment review command when clicked', async () => {
        const { service, setElement, executeCommand } = setup();
        service.setDashboardVisible(true);
        const entry = setElement.mock.calls[0][1] as StatusBarEntry;
        entry.onclick?.({} as MouseEvent);
        expect(executeCommand).toHaveBeenCalledWith(OpenFOAMCommands.REVIEW_ENVIRONMENT.id);
        await Promise.resolve();
    });
});
