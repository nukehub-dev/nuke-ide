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
 * FESTIM environment commands.
 *
 * The same actions are exposed in the dashboard Environment card, the
 * FESTIM Studio Tools menu, and the Nuke Tools sidebar.
 *
 * @module festim-studio/browser/commands
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { FestimEnvironmentService } from '../festim-environment-service';

export namespace FestimEnvironmentCommands {
    /** Command category for environment actions. */
    export const CATEGORY = 'FESTIM/Environment';

    /** Pick a different Nuke Core Python environment. */
    export const SELECT_ENVIRONMENT: Command = {
        id: 'nuke.festim.selectEnvironment',
        category: CATEGORY,
        label: 'Select Python Environment...'
    };

    /** Install missing FESTIM packages into the selected environment. */
    export const INSTALL_PACKAGES: Command = {
        id: 'nuke.festim.installPackages',
        category: CATEGORY,
        label: 'Install FESTIM Packages'
    };

    /** Re-check the selected environment and report its status. */
    export const CHECK_ENVIRONMENT: Command = {
        id: 'nuke.festim.checkEnvironment',
        category: CATEGORY,
        label: 'Check FESTIM Environment'
    };
}

/** Registers the FESTIM environment commands. */
@injectable()
export class FestimEnvironmentCommandsHandler implements CommandContribution {
    @inject(FestimEnvironmentService)
    protected readonly environmentService: FestimEnvironmentService;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(FestimEnvironmentCommands.SELECT_ENVIRONMENT, {
            execute: () => this.environmentService.selectEnvironment()
        });
        registry.registerCommand(FestimEnvironmentCommands.INSTALL_PACKAGES, {
            execute: () => this.environmentService.ensurePackages()
        });
        registry.registerCommand(FestimEnvironmentCommands.CHECK_ENVIRONMENT, {
            execute: () => this.environmentService.checkEnvironment()
        });
    }
}
