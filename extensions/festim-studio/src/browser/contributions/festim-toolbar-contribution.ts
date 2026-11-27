// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * FESTIM tab-bar toolbar.
 *
 * Mirrors OpenMC Studio: Validate, Stop, and Run appear at the right of the
 * tab bar while the FESTIM dashboard is the active widget. The items execute
 * the shared run commands, so the toolbar, Command Palette, and Results tab
 * all use one controller path.
 *
 * @module festim-studio/browser/contributions
 */

import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common';
import { TabBarToolbarContribution, TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { FestimRunCommands } from '../commands/run-commands';
import { FestimDashboardWidget } from '../widgets/festim-dashboard/festim-dashboard-widget';

@injectable()
export class FestimToolbarContribution implements TabBarToolbarContribution {
    private readonly _onDidChange = new Emitter<void>();
    /** Event fired when toolbar item visibility or enablement may have changed. */
    readonly onDidChange: Event<void> = this._onDidChange.event;

    /**
     * Register Run, Stop, and Validate actions for the active FESTIM dashboard.
     * @param registry - The Theia tab-bar toolbar registry.
     */
    registerToolbarItems(registry: TabBarToolbarRegistry): void {
        const isVisible = (widget?: unknown): boolean => widget instanceof FestimDashboardWidget;

        registry.registerItem({
            id: FestimRunCommands.RUN_CASE.id,
            command: FestimRunCommands.RUN_CASE.id,
            tooltip: 'Run FESTIM case',
            priority: 100,
            onDidChange: this.onDidChange,
            isVisible
        });

        registry.registerItem({
            id: FestimRunCommands.STOP_CASE.id,
            command: FestimRunCommands.STOP_CASE.id,
            tooltip: 'Stop FESTIM case',
            priority: 99,
            onDidChange: this.onDidChange,
            isVisible
        });

        registry.registerItem({
            id: FestimRunCommands.VALIDATE_CASE.id,
            command: FestimRunCommands.VALIDATE_CASE.id,
            tooltip: 'Validate FESTIM case',
            priority: 98,
            onDidChange: this.onDidChange,
            isVisible
        });

        // Run state and environment readiness change outside the command
        // registry; refresh the icons so Run/Stop enablement stays current.
        window.setInterval(() => this._onDidChange.fire(), 1000);
    }
}
