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
 * OpenMC Environment Management Service
 *
 * Manages Python environment detection, switching, and monitoring for OpenMC.
 * Provides status tracking, environment selection, and ensures required packages
 * (OpenMC core, DAGMC tools) are available in the active environment.
 *
 * @see {@link OpenMCHealthService} for comprehensive health checks
 * @see {@link OpenMCInstallerService} for package installation workflows
 * @module openmc-studio/browser
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common';
import { QuickPickService } from '@theia/core/lib/browser/quick-input';
import { QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import { NukeCoreService, NukeEnvironment } from 'nuke-core/lib/common';
import { EnvironmentActionsHelper } from 'nuke-core/lib/browser/services';
import { MessageService } from '@theia/core/lib/common/message-service';

import { STUDIO_CORE_PACKAGES, DAGMC_PACKAGES, OPENMC_EXTRA_INDEX_URL } from '../../common/packages';

/** Status snapshot of the OpenMC environment at a given point in time. */
export interface OpenMCEnvironmentStatus {
    /** Whether the environment is ready to run OpenMC. */
    ready: boolean;
    /** The currently selected Python environment, if any. */
    environment?: NukeEnvironment;
    /** Absolute path to the Python executable in the active environment. */
    pythonCommand?: string;
    /** Detected OpenMC package version string, e.g. "0.14.0". */
    openmcVersion?: string;
    /** Critical error message preventing OpenMC from running. */
    error?: string;
    /** Non-critical warning message (e.g. missing optional packages). */
    warning?: string;
    /** Required packages missing from the selected environment. */
    missingPackages?: string[];
    /** Whether a dependency probe is in flight. */
    checking?: boolean;
}

/** Quick-pick item carrying the environment it represents. */
interface EnvironmentPickItem extends QuickPickItem {
    environment: NukeEnvironment;
}

/** Shared extra index URL for OpenMC pip installs. Re-exported from `common/packages` for existing importers. */
export { OPENMC_EXTRA_INDEX_URL };

@injectable()
export class OpenMCEnvironmentService {
    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    @inject(EnvironmentActionsHelper)
    protected readonly envActions: EnvironmentActionsHelper;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(QuickPickService)
    protected readonly quickPick: QuickPickService;

    /** Emitter fired whenever the environment status changes. */
    private readonly _onEnvironmentChanged = new Emitter<OpenMCEnvironmentStatus>();
    /** Event subscribers can listen to for environment status updates. */
    readonly onEnvironmentChanged: Event<OpenMCEnvironmentStatus> = this._onEnvironmentChanged.event;

    /** Cached current environment status. */
    private currentStatus: OpenMCEnvironmentStatus = { ready: false };
    /** Whether the Nuke Core listeners are already registered. */
    private initialized = false;
    /** Shared in-flight dependency probe. */
    private inFlight?: Promise<OpenMCEnvironmentStatus>;
    /** Interpreter the in-flight probe targets. */
    private inFlightEnvironment?: string;

    /**
     * Initialize the service and set up listeners.
     * Wires up nuke-core environment/status change events and performs an initial status check.
     */
    async initialize(): Promise<void> {
        if (this.initialized) {
            return;
        }
        this.initialized = true;

        this.nukeCore.onEnvironmentChanged(() => {
            void this.refreshStatus();
        });
        // Retry while the environment is still being detected, but do not
        // re-probe a ready environment on every unrelated status event.
        this.nukeCore.onStatusChanged(() => {
            if (!this.currentStatus.ready) {
                void this.refreshStatus();
            }
        });

        await this.refreshStatus();
    }

    /**
     * Get the current environment status.
     * @returns The cached {@link OpenMCEnvironmentStatus} snapshot.
     */
    getStatus(): OpenMCEnvironmentStatus {
        return this.currentStatus;
    }

    /**
     * Check if the OpenMC environment is ready to use.
     * @returns `true` if a Python environment is configured and OpenMC is installed.
     */
    isReady(): boolean {
        return this.currentStatus.ready;
    }

    /**
     * Refresh the environment status.
     * Checks ONLY the configured environment — never falls back to a different one.
     * Concurrent callers share one probe and {@link onEnvironmentChanged} fires
     * whenever the result changes.
     * @returns The updated {@link OpenMCEnvironmentStatus}.
     */
    async refreshStatus(): Promise<OpenMCEnvironmentStatus> {
        while (this.inFlight !== undefined) {
            const target = this.nukeCore.getStatus().environment?.pythonPath;
            if (this.inFlightEnvironment === target) {
                return this.inFlight;
            }
            // Switching environments must not adopt a probe aimed at the old
            // interpreter; wait for it to settle, then check the new one.
            await this.inFlight.catch(() => undefined);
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
            }
        }
    }

    /** Run the dependency probe against the cached Nuke Core environment. */
    private async performRefresh(): Promise<OpenMCEnvironmentStatus> {
        this.currentStatus = { ...this.currentStatus, checking: true };
        this._onEnvironmentChanged.fire(this.currentStatus);

        const coreStatus = this.nukeCore.getStatus();
        if (!coreStatus.configured) {
            this.currentStatus = {
                ready: false,
                missingPackages: [],
                checking: false,
                error: 'No Python environment is configured. Select one in Nuke Core.'
            };
            this._onEnvironmentChanged.fire(this.currentStatus);
            return this.currentStatus;
        }

        const env = coreStatus.environment;
        if (env === undefined) {
            this.currentStatus = {
                ready: false,
                missingPackages: [],
                checking: false,
                error: 'Nuke Core is detecting the selected environment. This card updates automatically.'
            };
            this._onEnvironmentChanged.fire(this.currentStatus);
            return this.currentStatus;
        }

        try {
            const depCheck = await this.nukeCore.checkDependencies(STUDIO_CORE_PACKAGES, env.pythonPath);
            if (depCheck.available) {
                this.currentStatus = {
                    ready: true,
                    environment: env,
                    pythonCommand: env.pythonPath,
                    openmcVersion: depCheck.versions['openmc'],
                    missingPackages: [],
                    checking: false
                };
            } else {
                this.currentStatus = {
                    ready: false,
                    environment: env,
                    pythonCommand: env.pythonPath,
                    missingPackages: depCheck.missing,
                    checking: false,
                    error: `Missing OpenMC packages in ${env.name}.`
                };
            }
        } catch (error) {
            this.currentStatus = {
                ready: false,
                environment: env,
                pythonCommand: env.pythonPath,
                missingPackages: [],
                checking: false,
                error: `Failed to check OpenMC in ${env.name}: ${error instanceof Error ? error.message : String(error)}`
            };
        }

        this._onEnvironmentChanged.fire(this.currentStatus);
        return this.currentStatus;
    }

    /**
     * List all available environments that have OpenMC installed.
     * Iterates over every environment known to nuke-core and checks for the `openmc` package.
     * @returns Array of environments augmented with their `openmcVersion`, if detected.
     */
    async listOpenMCEnvironments(): Promise<Array<NukeEnvironment & { openmcVersion?: string }>> {
        const allEnvs = await this.nukeCore.listEnvironments(true);
        const openmcEnvs: Array<NukeEnvironment & { openmcVersion?: string }> = [];

        for (const env of allEnvs) {
            try {
                const depCheck = await this.nukeCore.checkDependencies(STUDIO_CORE_PACKAGES, env.pythonPath);
                if (depCheck.available) {
                    openmcEnvs.push({
                        ...env,
                        openmcVersion: depCheck.versions['openmc']
                    });
                }
            } catch {
                // Skip environments that fail check
            }
        }

        return openmcEnvs;
    }

    /**
     * Switch to a specific Python environment.
     * @param environment The {@link NukeEnvironment} to activate.
     * @returns `true` if the switch succeeded.
     */
    async switchToEnvironment(environment: NukeEnvironment): Promise<boolean> {
        try {
            await this.nukeCore.switchToEnvironment(environment);
            this.messageService.info(`Switched to environment: ${environment.name}`);
            return true;
        } catch (error) {
            this.messageService.error(`Failed to switch environment: ${error}`);
            return false;
        }
    }

    /**
     * Show an environment picker and switch the Nuke Core environment.
     * The card refreshes after the switch; missing packages remain visible.
     * @returns `true` when an environment was selected and applied.
     */
    async selectEnvironment(): Promise<boolean> {
        const environments = await this.nukeCore.listEnvironments(true);
        if (environments.length === 0) {
            this.messageService.warn('No Python environments found. Create one in Nuke Core, then try again.');
            return false;
        }
        const current = this.currentStatus.environment ?? this.nukeCore.getStatus().environment;
        const selected = await this.quickPick.show<EnvironmentPickItem>(
            environments.map((environment) => ({
                label: environment.name,
                description: [environment.type, environment.version, current?.pythonPath === environment.pythonPath ? 'active' : undefined]
                    .filter((part) => part !== undefined)
                    .join(' · '),
                detail: environment.pythonPath,
                environment
            })),
            { placeholder: 'Select a Python environment for OpenMC' }
        );
        if (selected === undefined) {
            return false;
        }
        try {
            await this.nukeCore.switchToEnvironment(selected.environment);
            this.messageService.info(`OpenMC environment: ${selected.environment.name}`);
            await this.refreshStatus();
            return true;
        } catch (error) {
            this.messageService.error(`Failed to switch environment: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    /**
     * Get the Python command for running OpenMC in the active environment.
     * Triggers a status refresh if the current status is not ready.
     * @returns Absolute path to the Python executable, or `undefined` if no environment is ready.
     */
    async getPythonCommand(): Promise<string | undefined> {
        if (!this.currentStatus.ready) {
            await this.refreshStatus();
        }
        return this.currentStatus.pythonCommand;
    }

    /**
     * Ensure OpenMC is installed in the configured environment.
     * Detects first; if missing, prompts the user with a notification
     * to install via a live terminal. Re-detects after installation.
     * @returns Result object indicating success, whether packages were installed,
     *          and the active environment details.
     */
    async ensureOpenMC(): Promise<{
        success: boolean;
        installed?: boolean;
        environment?: NukeEnvironment;
        pythonCommand?: string;
    }> {
        const result = await this.envActions.ensurePackages({
            requiredPackages: STUDIO_CORE_PACKAGES,
            title: 'Install OpenMC'
        });

        if (result.success && result.environment) {
            // Refresh our cached status
            await this.refreshStatus();
            return {
                success: true,
                installed: result.installed,
                environment: result.environment,
                pythonCommand: result.command
            };
        }

        return {
            success: false,
            installed: result.installed
        };
    }

    /**
     * Ensure DAGMC tools (moab, pydagmc) are installed in the configured environment.
     * moab comes from the shimwell wheels index; `pydagmc` installs from its pinned git commit.
     * @returns Result object indicating success and installation state.
     */
    async ensureDAGMC(): Promise<{
        success: boolean;
        installed?: boolean;
        environment?: NukeEnvironment;
        pythonCommand?: string;
    }> {
        const result = await this.envActions.ensurePackages({
            requiredPackages: DAGMC_PACKAGES,
            title: 'Install DAGMC Tools'
        });

        if (result.success && result.environment) {
            await this.refreshStatus();
            return {
                success: true,
                installed: result.installed,
                environment: result.environment,
                pythonCommand: result.command
            };
        }

        return {
            success: false,
            installed: result.installed
        };
    }

    /**
     * Check for DAGMC support in the current environment.
     * Verifies that `pydagmc` (and optionally `moab`) are importable.
     * @returns `true` if DAGMC libraries are available.
     */
    async hasDAGMCSupport(): Promise<boolean> {
        const pythonCommand = await this.getPythonCommand();
        if (!pythonCommand) return false;

        try {
            const result = await this.nukeCore.checkDependencies(DAGMC_PACKAGES, pythonCommand);
            return result.available;
        } catch {
            return false;
        }
    }
}
