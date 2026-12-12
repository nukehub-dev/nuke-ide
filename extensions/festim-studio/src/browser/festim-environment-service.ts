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
 * FESTIM environment management.
 *
 * Mirrors the OpenMC Studio environment service: checks only the configured
 * Nuke Core environment, lists/selects environments through a quick pick, and
 * installs missing FESTIM dependencies through `EnvironmentActionsHelper`.
 * Never falls back to a different interpreter, so the selected environment and
 * the one shown in the dashboard cannot silently diverge.
 *
 * @module festim-studio/browser
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickPickService } from '@theia/core/lib/browser/quick-input';
import { QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import { NukeCoreService, NukeEnvironment } from 'nuke-core/lib/common';
import { EnvironmentActionsHelper } from 'nuke-core/lib/browser/services';
import { FESTIM_CORE_PACKAGES, FESTIM_HEALTH_PACKAGES } from '../common/packages';
import { FestimFrontendService } from './festim-frontend-service';

/** Snapshot of the FESTIM environment state. */
export interface FestimEnvironmentStatus {
    /** Whether the selected environment has every required FESTIM package. */
    ready: boolean;
    /** Selected Nuke Core environment, when one is configured. */
    environment?: NukeEnvironment;
    /** Absolute Python interpreter path. */
    pythonCommand?: string;
    /** Missing required package import names. */
    missingPackages: string[];
    /** Detected package versions keyed by import name. */
    versions?: Record<string, string>;
    /** Human-readable failure when the check itself cannot run. */
    error?: string;
    /** Whether a dependency check is in flight. */
    checking?: boolean;
}

/** Quick-pick item carrying the environment it represents. */
interface EnvironmentPickItem extends QuickPickItem {
    environment: NukeEnvironment;
}

/** Environment detection, selection, and dependency installation for FESTIM. */
@injectable()
export class FestimEnvironmentService {
    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    @inject(FestimFrontendService)
    protected readonly frontendService: FestimFrontendService;

    @inject(EnvironmentActionsHelper)
    protected readonly environmentActions: EnvironmentActionsHelper;

    @inject(QuickPickService)
    protected readonly quickPick: QuickPickService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    private status: FestimEnvironmentStatus = { ready: false, missingPackages: [] };
    private initialized = false;
    private inFlight?: Promise<FestimEnvironmentStatus>;
    private inFlightEnvironment?: string;
    private lastCheckedAt = 0;

    private readonly _onStatusChange = new Emitter<FestimEnvironmentStatus>();
    /** Emits whenever the checked environment or its package set changes. */
    readonly onStatusChange: Event<FestimEnvironmentStatus> = this._onStatusChange.event;

    /** Start listening to Nuke Core environment changes and perform the first check. */
    async initialize(): Promise<void> {
        if (this.initialized) {
            return;
        }
        this.initialized = true;
        this.nukeCore.onEnvironmentChanged(() => {
            // Switching through the Nuke Core status bar must invalidate the
            // cached readiness immediately: Run uses the published
            // `pythonCommand`, so a stale check would launch the old solver.
            void this.refresh(true);
        });
        this.nukeCore.onStatusChanged(() => {
            // Retry while the environment is still being detected, but do not
            // re-probe a ready environment on every unrelated status event.
            if (!this.status.ready) {
                void this.refresh(true);
            }
        });
        await this.refresh();
    }

    /** Last known environment status. */
    getStatus(): FestimEnvironmentStatus {
        return this.status;
    }

    /**
     * Re-check the configured environment and publish the result.
     * Concurrent callers share one check, and a recent result is reused for 30s
     * unless `force` is set (environment changes and installs pass `force`).
     *
     * A forced check never adopts a probe that is still running against a
     * different interpreter: switching environments through the Nuke Core
     * status bar must publish the new `pythonCommand` before Run can use it.
     */
    async refresh(force = false): Promise<FestimEnvironmentStatus> {
        while (this.inFlight !== undefined) {
            const target = this.nukeCore.getStatus().environment?.pythonPath;
            if (this.inFlightEnvironment === target) {
                return this.inFlight;
            }
            // Wait for the stale probe to settle, then run one for the new
            // environment. Another caller may have already started it.
            await this.inFlight.catch(() => undefined);
        }
        if (!force && this.lastCheckedAt > 0 && Date.now() - this.lastCheckedAt < 30_000) {
            return this.status;
        }
        const check = this.performRefresh();
        this.inFlight = check;
        this.inFlightEnvironment = this.nukeCore.getStatus().environment?.pythonPath;
        try {
            return await check;
        } finally {
            if (this.inFlight === check) {
                this.inFlight = undefined;
                this.inFlightEnvironment = undefined;
                this.lastCheckedAt = Date.now();
            }
        }
    }

    /**
     * Resolve the configured Nuke Core interpreter from the cached status.
     * This is synchronous on purpose: `getSelectedEnvironment()` scans conda and
     * system environments and can take seconds on a cold cache, which must not
     * block the dashboard. `onStatusChanged` triggers a retry when detection ends.
     */
    private async performRefresh(): Promise<FestimEnvironmentStatus> {
        this.publish({ ...this.status, checking: true });
        const coreStatus = this.nukeCore.getStatus();
        if (!coreStatus.configured) {
            this.publish({
                ready: false,
                missingPackages: [],
                checking: false,
                error: 'No Python environment is configured. Select one in Nuke Core.'
            });
            return this.status;
        }
        const environment = coreStatus.environment;
        if (environment === undefined) {
            this.publish({
                ready: false,
                missingPackages: [],
                checking: false,
                error: 'Nuke Core is detecting the selected environment. This card updates automatically.'
            });
            return this.status;
        }
        try {
            // One health-check process probes every required import instead of
            // one Python startup per package through checkDependencies.
            const check = await this.frontendService.healthCheck({ pythonCommand: environment.pythonPath });
            this.publish({
                ready: check.available,
                environment,
                pythonCommand: environment.pythonPath,
                missingPackages: check.missingPackages ?? [],
                versions: check.versions,
                checking: false,
                error: check.error ?? (check.available ? undefined : `Missing required packages in ${environment.name}.`)
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.publish({
                ready: false,
                environment,
                pythonCommand: environment.pythonPath,
                missingPackages: [],
                checking: false,
                error: `Could not inspect ${environment.name}: ${message}`
            });
        }
        return this.status;
    }

    /** Open a quick pick and switch to the chosen environment. */
    async selectEnvironment(): Promise<boolean> {
        const environments = await this.nukeCore.listEnvironments(true);
        if (environments.length === 0) {
            this.messageService.warn('No Python environments found. Create one in Nuke Core, then try again.');
            return false;
        }
        const current = await this.nukeCore.getSelectedEnvironment();
        const selected = await this.quickPick.show<EnvironmentPickItem>(
            environments.map((environment) => ({
                label: environment.name,
                description: [environment.type, environment.version, current?.pythonPath === environment.pythonPath ? 'active' : undefined]
                    .filter((part) => part !== undefined)
                    .join(' · '),
                detail: environment.pythonPath,
                environment
            })),
            { placeholder: 'Select a Python environment for FESTIM' }
        );
        if (selected === undefined) {
            return false;
        }
        try {
            await this.nukeCore.switchToEnvironment(selected.environment);
            this.messageService.info(`FESTIM environment: ${selected.environment.name}`);
            await this.refresh(true);
            return true;
        } catch (error) {
            this.messageService.error(`Failed to switch environment: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    /** Offer to install the packages missing from the current environment. */
    async ensurePackages(): Promise<boolean> {
        const result = await this.environmentActions.ensurePackages({
            requiredPackages: FESTIM_CORE_PACKAGES,
            title: 'Install FESTIM packages'
        });
        await this.refresh(true);
        if (!result.success) {
            if (result.missingPackages !== undefined && result.missingPackages.length > 0) {
                this.messageService.warn(`FESTIM environment still reports missing: ${result.missingPackages.join(', ')}`);
            }
        }
        return result.success;
    }

    /**
     * Offer to install the optional OpenFOAM reader used by the CFD field
     * import, together with its pyvista dependency. Optional entries are
     * skipped by the generic required-package installer, so this call promotes
     * them to required install targets without blocking the ordinary FESTIM
     * readiness check. The reader entry carries `pipArgs: ['--no-deps']` so
     * pip never replaces the conda-provided pyvista/dolfinx/scipy stack (the
     * nuke-core planner groups pip installs by that signature).
     */
    async ensureCfdPackages(): Promise<boolean> {
        const cfdPackages = FESTIM_HEALTH_PACKAGES.filter((entry) => entry.name === 'foam2dolfinx' || entry.name === 'pyvista').map(
            (entry) => ({
                ...entry,
                required: true
            })
        );
        if (cfdPackages.length === 0) {
            return false;
        }
        const result = await this.environmentActions.ensurePackages({
            requiredPackages: cfdPackages,
            title: 'Install foam2dolfinx'
        });
        await this.refresh(true);
        if (!result.success && result.missingPackages !== undefined && result.missingPackages.length > 0) {
            this.messageService.warn(`The CFD reader is still missing: ${result.missingPackages.join(', ')}`);
        }
        return result.success;
    }

    /** Validate the selected environment and report a concise status. */
    async checkEnvironment(): Promise<boolean> {
        const status = await this.refresh(true);
        if (status.ready) {
            const version = status.versions?.['festim'] ?? status.versions?.['dolfinx'] ?? 'installed';
            this.messageService.info(`FESTIM environment ready: ${status.environment?.name ?? 'selected environment'} (${version})`);
        } else {
            this.messageService.error(status.error ?? `Missing packages: ${status.missingPackages.join(', ')}`);
        }
        return status.ready;
    }

    private publish(next: FestimEnvironmentStatus): void {
        this.status = next;
        this._onStatusChange.fire(next);
    }
}
