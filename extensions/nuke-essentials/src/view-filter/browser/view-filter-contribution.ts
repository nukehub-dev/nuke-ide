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

import { ContributionFilterRegistry, FilterContribution } from '@theia/core/lib/common';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { injectable, inject } from '@theia/core/shared/inversify';

/**
 * The standard Theia Debug and Testing contributions stay enabled for the
 * Python workbench: Nuke Python supplies debugpy adapters and pytest test
 * controllers to their views, commands and keybindings. This filter remains
 * the single place to hide built-in UI if another domain needs suppression.
 */
const FILTERED_CONTRIBUTIONS: Function[] = [];

/**
 * Widget ids closed once after layout init. The generic code `outline-view` is
 * redundant with the CAD/OpenMC outline views in the NukeIDE shell. The
 * factory remains bound, so users can still reopen Outline from the View menu
 * for code files, and it is closed again on the next startup.
 */
const STALE_WIDGET_IDS = ['outline-view'];

@injectable()
export class ViewFilterContribution implements FilterContribution {
    registerContributionFilters(registry: ContributionFilterRegistry): void {
        registry.addFilters('*', [
            (contrib) => !FILTERED_CONTRIBUTIONS.some((filtered) => contrib instanceof (filtered as new () => object))
        ]);
    }
}

/**
 * Closes filtered-out widgets that are still restored from stale layout state
 * saved before the filter was introduced (the widget factories remain bound,
 * so the shell happily recreates them). Runs once after layout init.
 *
 * Kept separate from ViewFilterContribution: FilterContribution instances are
 * multi-injected while the contribution filter registry is being constructed,
 * so they must not inject anything (injecting ApplicationShell caused a
 * resolution cycle: shell -> contributions -> filter registry -> shell).
 */
@injectable()
export class StaleViewCleanupContribution implements FrontendApplicationContribution {
    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    onDidInitializeLayout(): void {
        for (const id of STALE_WIDGET_IDS) {
            this.shell.getWidgetById(id)?.close();
        }
    }
}
