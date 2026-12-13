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
 * OpenFOAM Studio toolchain status-bar item.
 *
 * The item appears only while the dashboard is visible and reads the same
 * {@link OpenFOAMToolchainStatusService} snapshot as the Case environment
 * card, so the two never disagree. Clicking it runs the environment review
 * command, which reveals the dashboard's Case environment card.
 *
 * @module openfoam-studio/browser
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import type { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { StatusBar, StatusBarAlignment } from '@theia/core/lib/browser/status-bar/status-bar-types';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { OpenFOAMCommands } from './commands/openfoam-commands';
import { OPENFOAM_TOOLCHAIN_STATUS_ID, OpenFOAMToolchainStatusService, toolchainStatusLabel } from './openfoam-toolchain-status';

/** Status-bar item that summarizes OpenFOAM toolchain readiness. */
@injectable()
export class OpenFOAMToolchainStatusBarContribution implements FrontendApplicationContribution {
    @inject(StatusBar)
    protected readonly statusBar: StatusBar;

    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    @inject(OpenFOAMToolchainStatusService)
    protected readonly toolchainStatus: OpenFOAMToolchainStatusService;

    onStart(): void {
        this.toolchainStatus.onDidChange(() => this.update());
        this.update();
    }

    /** Render the current snapshot, or remove the item while the dashboard is hidden. */
    protected update(): void {
        if (!this.toolchainStatus.dashboardVisible) {
            void this.statusBar.removeElement(OPENFOAM_TOOLCHAIN_STATUS_ID);
            return;
        }
        const label = toolchainStatusLabel(this.toolchainStatus.status, this.toolchainStatus.solver);
        void this.statusBar.setElement(OPENFOAM_TOOLCHAIN_STATUS_ID, {
            text: label.text,
            tooltip: label.tooltip,
            alignment: StatusBarAlignment.RIGHT,
            priority: 3,
            onclick: () => {
                void this.commands.executeCommand(OpenFOAMCommands.REVIEW_ENVIRONMENT.id);
            }
        });
    }
}
