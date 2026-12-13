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
 * OpenMC Studio → OpenFOAM Studio handoff command.
 *
 * The command id is the only cross-extension contract. Registration is always
 * present so the statepoint surface can ask whether OpenFOAM Studio exists,
 * while visibility and execution both check the receiving command at call
 * time. A stripped build without OpenFOAM Studio therefore exposes nothing and
 * forwards nothing.
 *
 * @module openmc-studio/browser/commands
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common';
import { MessageService } from '@theia/core/lib/common/message-service';
import {
    isOpenFoamHandoffAvailable,
    OPENFOAM_HANDOFF_COMMAND_ID,
    OPENMC_SEND_TO_OPENFOAM_COMMAND_ID,
    parseOpenMcToOpenFoamPayload
} from '../contributions/openfoam-handoff';

export namespace OpenMCOpenFoamCommands {
    /** Forward the active OpenMC run to OpenFOAM Studio's handoff dialog. */
    export const SEND_TO_OPENFOAM: Command = {
        id: OPENMC_SEND_TO_OPENFOAM_COMMAND_ID,
        category: 'OpenMC/Simulation',
        label: 'Send to OpenFOAM Studio'
    };
}

/** Registers the statepoint handoff command and its cross-extension gate. */
@injectable()
export class OpenFoamHandoffCommands implements CommandContribution {
    @inject(CommandRegistry)
    protected readonly commands!: CommandRegistry;

    @inject(MessageService)
    protected readonly messageService!: MessageService;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(OpenMCOpenFoamCommands.SEND_TO_OPENFOAM, {
            isVisible: () => this.isOpenFoamAvailable(),
            execute: (payload?: unknown) => this.sendToOpenFoam(payload)
        });
    }

    /** Whether OpenFOAM Studio registered its receiving command in this build. */
    isOpenFoamAvailable(): boolean {
        return isOpenFoamHandoffAvailable((commandId) => this.commands.getCommand(commandId) !== undefined);
    }

    /**
     * Forward one OpenMC run to OpenFOAM Studio.
     *
     * The statepoint surface builds the payload from the active run and saved
     * project. A missing receiver or statepoint is reported without opening a
     * dialog or writing anything.
     */
    protected async sendToOpenFoam(rawPayload: unknown): Promise<void> {
        if (!this.isOpenFoamAvailable()) {
            return;
        }
        const payload = parseOpenMcToOpenFoamPayload(rawPayload);
        if (payload === undefined) {
            await this.messageService.warn('Select a completed OpenMC run with a statepoint before sending to OpenFOAM Studio.', {
                timeout: 6000
            });
            return;
        }
        try {
            await this.commands.executeCommand(OPENFOAM_HANDOFF_COMMAND_ID, payload);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.messageService.error(`Could not open the OpenFOAM Studio handoff: ${message}`, { timeout: 6000 });
        }
    }
}
