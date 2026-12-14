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
 * Toolchain actions for the OpenFOAM dashboard.
 *
 * Owns toolchain loading (`loadToolchains`), runtime resolution
 * (`refreshToolchainResolution`), selection (`selectToolchain`),
 * registration (`registerToolchain`), validation (`validateToolchain`),
 * project/global pinning (`useToolchainForProject`, `useToolchainGlobally`),
 * and record removal (`removeToolchain`) that were inline in the dashboard
 * widget. Widget-owned state (the toolchain list, resolution, selection,
 * health map, busy flag, panel error/notice, and load revision) stays in
 * the widget and is reached only through the injected callbacks, so
 * rendering remains a widget concern. The notice and error stay
 * panel-local toolchain fields; this controller deliberately does not
 * route them through the transient status notification. Dialogs, the
 * global preference write, and the project pin write likewise stay in
 * the widget wiring and are injected as callbacks.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { NukeToolchainHealthResult } from 'nuke-core/lib/common';
import type {
    OpenFOAMToolchainListResult,
    OpenFOAMToolchainOperationResult,
    OpenFOAMToolchainRegisterRequest,
    OpenFOAMToolchainRegisterResult,
    OpenFOAMToolchainValidateResult
} from '../../common/openfoam-toolchain';
import type { OpenFOAMToolchainResolution, OpenFOAMToolchainRuntime } from '../openfoam-toolchain-service';
import { OPENFOAM_TOOLCHAIN_AUTO } from '../openfoam-studio-preferences';

/** Bounded wait for one toolchain list or resolution RPC, in milliseconds. */
export const OPENFOAM_TOOLCHAIN_RPC_TIMEOUT_MS = 20000;

/** Runtime resolution held by the widget for the Environment card and panel. */
export interface OpenFOAMDashboardToolchainResolution {
    runtime?: OpenFOAMToolchainRuntime;
    blockedReason?: string;
}

/** Capabilities the toolchain controller needs from the hosting widget. */
export interface OpenFOAMDashboardToolchainControllerDeps {
    /** List registered and detected toolchains through the toolchain service. */
    listToolchains: () => Promise<OpenFOAMToolchainListResult>;
    /** Resolve the active runtime for one project file, without probing. */
    resolveToolchain: (projectFile: string | undefined) => Promise<OpenFOAMToolchainResolution>;
    /** Register one canonical `etc/bashrc` through the toolchain service. */
    registerToolchainRpc: (request: OpenFOAMToolchainRegisterRequest) => Promise<OpenFOAMToolchainRegisterResult>;
    /** Explicitly probe one registered toolchain. */
    validateToolchainRpc: (id: string) => Promise<OpenFOAMToolchainValidateResult>;
    /** Remove one registered toolchain record (never the source tree). */
    removeToolchainRpc: (id: string) => Promise<OpenFOAMToolchainOperationResult>;
    /** Global logical preference id, excluding the `auto` sentinel. */
    preferenceToolchainId: () => string | undefined;
    /** Persist one logical id as the global toolchain selection. */
    setToolchainPreference: (id: string) => Promise<void>;
    /** Ask for a canonical `etc/bashrc` path; undefined when the picker is cancelled. */
    pickBashrcPath: () => Promise<string | undefined>;
    /** Confirm removing one record; the widget owns the dialog wording. */
    confirmRemoveToolchain: (id: string, clearsGlobal: boolean) => Promise<boolean>;
    /** Pin one logical id to the project state; false for external projects. */
    pinToolchainForProject: (id: string) => boolean;
    /** Logical toolchain pin for the active project. */
    getProjectToolchainId: () => string | undefined;
    /** Current project file, passed to resolution. */
    getProjectFile: () => string | undefined;
    /** Whether the hosting widget has been disposed. */
    isDisposed: () => boolean;
    /** Current toolchain list, or undefined before the first load. */
    getToolchainList: () => OpenFOAMToolchainListResult | undefined;
    /** Store the toolchain list. */
    setToolchainList: (list: OpenFOAMToolchainListResult | undefined) => void;
    /** Current toolchain resolution, or undefined before the first resolve. */
    getToolchainResolution: () => OpenFOAMDashboardToolchainResolution | undefined;
    /** Store the toolchain resolution. */
    setToolchainResolution: (resolution: OpenFOAMDashboardToolchainResolution | undefined) => void;
    /** Currently selected toolchain row id, or undefined when none is selected. */
    getToolchainSelectedId: () => string | undefined;
    /** Store the selected toolchain row id. */
    setToolchainSelectedId: (id: string | undefined) => void;
    /** Validation health by toolchain id; mutated in place. */
    getToolchainHealth: () => Map<string, NukeToolchainHealthResult>;
    /** Whether a toolchain action is currently running. */
    getToolchainBusy: () => boolean;
    /** Store whether a toolchain action is currently running. */
    setToolchainBusy: (busy: boolean) => void;
    /** Current panel-local toolchain error, or undefined when there is none. */
    getToolchainError: () => string | undefined;
    /** Store the panel-local toolchain error. */
    setToolchainError: (error: string | undefined) => void;
    /** Current panel-local toolchain notice, or undefined when there is none. */
    getToolchainNotice: () => string | undefined;
    /** Store the panel-local toolchain notice. */
    setToolchainNotice: (notice: string | undefined) => void;
    /** Current toolchain load revision; stale loads and resolutions are dropped. */
    getToolchainLoadRevision: () => number;
    /** Store the toolchain load revision. */
    setToolchainLoadRevision: (revision: number) => void;
    /** Format an unknown thrown error for the panel error slot. */
    errorMessage: (error: unknown) => string;
    /** Re-render the widget. */
    refresh: () => void;
    /** Override for bounding one RPC; defaults to a `Promise.race` timeout. */
    withTimeout?: <T>(promise: Promise<T>, milliseconds: number) => Promise<T | undefined>;
}

/** Bound a startup RPC so a disconnected proxy cannot leave the toolchain card spinning forever. */
function withToolchainTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T | undefined> {
    return Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), milliseconds))]);
}

/** Toolchain loading, resolution, selection, registration, validation, pinning, and removal for one project. */
export class OpenFOAMDashboardToolchainController {
    constructor(private readonly deps: OpenFOAMDashboardToolchainControllerDeps) {}

    /** Read registered manifests and bounded discovered OpenFOAM trees. */
    public async loadToolchains(): Promise<void> {
        if (this.deps.isDisposed()) {
            return;
        }
        const revision = this.deps.getToolchainLoadRevision() + 1;
        this.deps.setToolchainLoadRevision(revision);
        this.deps.setToolchainBusy(true);
        this.deps.setToolchainError(undefined);
        // Start resolution in parallel; both calls may wait for the initial RPC
        // connection after app startup.
        void this.refreshToolchainResolution();
        try {
            const list = await this.withTimeout(this.deps.listToolchains(), OPENFOAM_TOOLCHAIN_RPC_TIMEOUT_MS);
            if (this.deps.isDisposed() || revision !== this.deps.getToolchainLoadRevision()) {
                return;
            }
            if (list === undefined) {
                this.deps.setToolchainError('Toolchain discovery is taking longer than expected. Select Refresh to retry.');
                return;
            }
            this.deps.setToolchainList(list);
            if (!list.success) {
                this.deps.setToolchainError(
                    list.findings.find(({ severity }) => severity === 'error')?.message ?? 'OpenFOAM toolchain discovery failed.'
                );
            }
            if (this.deps.getToolchainSelectedId() === undefined) {
                this.deps.setToolchainSelectedId(this.deps.getProjectToolchainId() ?? list.currentId ?? list.toolchains[0]?.descriptor.id);
            }
            this.deps.refresh();
            if (this.deps.getToolchainResolution() === undefined) {
                void this.refreshToolchainResolution();
            }
        } catch (error) {
            if (revision === this.deps.getToolchainLoadRevision()) {
                this.deps.setToolchainError(this.deps.errorMessage(error));
            }
        } finally {
            if (revision === this.deps.getToolchainLoadRevision()) {
                this.deps.setToolchainBusy(false);
                this.deps.refresh();
            }
        }
    }

    /** Resolve the active runtime without probing or writing anything. */
    public async refreshToolchainResolution(): Promise<void> {
        if (this.deps.isDisposed()) {
            return;
        }
        const revision = this.deps.getToolchainLoadRevision();
        try {
            const resolution = await this.withTimeout(
                this.deps.resolveToolchain(this.deps.getProjectFile()),
                OPENFOAM_TOOLCHAIN_RPC_TIMEOUT_MS
            );
            if (this.deps.isDisposed() || revision !== this.deps.getToolchainLoadRevision()) {
                return;
            }
            if (resolution === undefined) {
                this.deps.setToolchainResolution(undefined);
                this.deps.setToolchainError('Toolchain resolution is taking longer than expected. Select Refresh to retry.');
            } else {
                this.deps.setToolchainResolution(resolution);
                const list = this.deps.getToolchainList();
                const listError = list?.success === false ? list.findings.find(({ severity }) => severity === 'error')?.message : undefined;
                this.deps.setToolchainError(resolution.blockedReason ?? listError);
            }
        } catch (error) {
            this.deps.setToolchainError(this.deps.errorMessage(error));
        }
        this.deps.refresh();
    }

    /** Select a row for inspection without changing the project or global pin. */
    public selectToolchain(id: string): void {
        this.deps.setToolchainSelectedId(id);
        this.deps.setToolchainNotice(undefined);
        this.deps.refresh();
    }

    /** Register the selected detected tree or open the canonical bashrc picker. */
    public async registerToolchain(): Promise<void> {
        const selected = this.deps.getToolchainSelectedId();
        const detected = this.deps
            .getToolchainList()
            ?.toolchains.find(
                (entry) => entry.descriptor.id === selected && !entry.registered && entry.descriptor.paths.bashrc !== undefined
            );
        const fromDetected = detected !== undefined;
        let bashrc = detected?.descriptor.paths.bashrc;
        if (bashrc === undefined) {
            bashrc = await this.deps.pickBashrcPath();
        }
        if (bashrc === undefined || this.deps.isDisposed()) {
            return;
        }
        this.deps.setToolchainBusy(true);
        this.deps.setToolchainError(undefined);
        this.deps.setToolchainNotice(undefined);
        try {
            const result = await this.deps.registerToolchainRpc({ bashrc });
            if (!result.success || result.toolchain === undefined) {
                throw new Error(
                    result.findings.find(({ severity }) => severity === 'error')?.message ?? 'The toolchain was not registered.'
                );
            }
            const registeredId = result.toolchain.descriptor.id;
            this.deps.setToolchainSelectedId(registeredId);
            this.deps.setToolchainNotice(`${result.created ? 'Registered' : 'Updated'} ${result.toolchain.descriptor.label}.`);
            await this.loadToolchains();
            // Detected rows become selectable only after a ready validation.
            // Validate in the same action so registration does not leave the
            // user with a registered row whose pin actions are still blocked.
            if (fromDetected) {
                await this.validateToolchain(registeredId);
                this.deps.setToolchainNotice(`Registered ${result.toolchain.descriptor.label}.`);
                this.deps.refresh();
            }
        } catch (error) {
            this.deps.setToolchainError(this.deps.errorMessage(error));
        } finally {
            this.deps.setToolchainBusy(false);
            this.deps.refresh();
        }
    }

    /** Explicitly run the provider probe for one registered toolchain. */
    public async validateToolchain(id: string | undefined): Promise<void> {
        if (id === undefined) {
            return;
        }
        this.deps.setToolchainBusy(true);
        this.deps.setToolchainError(undefined);
        this.deps.setToolchainNotice(undefined);
        try {
            const result = await this.deps.validateToolchainRpc(id);
            if (!result.success || result.health === undefined) {
                throw new Error(
                    result.findings.find(({ severity }) => severity === 'error')?.message ?? 'The toolchain was not validated.'
                );
            }
            this.deps.getToolchainHealth().set(id, result.health);
            const list = this.deps.getToolchainList();
            if (result.toolchain && list) {
                this.deps.setToolchainList({
                    ...list,
                    toolchains: list.toolchains.map((entry) =>
                        entry.descriptor.id === id ? { ...entry, descriptor: result.toolchain!.descriptor } : entry
                    )
                });
            }
            this.deps.setToolchainSelectedId(id);
            // The row already carries the health badge and findings; do not
            // restate a normal validation result in the green notice slot.
            this.deps.setToolchainNotice(undefined);
            await this.refreshToolchainResolution();
        } catch (error) {
            this.deps.setToolchainError(this.deps.errorMessage(error));
        } finally {
            this.deps.setToolchainBusy(false);
            this.deps.refresh();
        }
    }

    /** Pin one logical toolchain id to the active project. */
    public useToolchainForProject(id: string): void {
        if (!this.deps.pinToolchainForProject(id)) {
            return;
        }
        this.deps.setToolchainSelectedId(id);
        this.deps.setToolchainNotice(`Pinned ${id} for this project.`);
        this.deps.setToolchainError(undefined);
        void this.refreshToolchainResolution();
        this.deps.refresh();
    }

    /** Save one logical toolchain id as this IDE's global selection. */
    public async useToolchainGlobally(id: string): Promise<void> {
        await this.deps.setToolchainPreference(id);
        this.deps.setToolchainSelectedId(id);
        this.deps.setToolchainNotice(`Using ${id} globally.`);
        this.deps.setToolchainError(undefined);
        await this.refreshToolchainResolution();
        this.deps.refresh();
    }

    /** Remove one registered record after confirmation; never deletes the source tree. */
    public async removeToolchain(id: string): Promise<void> {
        const clearsGlobal = this.deps.preferenceToolchainId() === id;
        const confirmed = await this.deps.confirmRemoveToolchain(id, clearsGlobal);
        if (!confirmed) {
            return;
        }
        this.deps.setToolchainBusy(true);
        this.deps.setToolchainError(undefined);
        try {
            if (clearsGlobal) {
                await this.deps.setToolchainPreference(OPENFOAM_TOOLCHAIN_AUTO);
            }
            const result = await this.deps.removeToolchainRpc(id);
            if (!result.success) {
                throw new Error(
                    result.findings.find(({ severity }) => severity === 'error')?.message ?? 'The toolchain record was not removed.'
                );
            }
            this.deps.getToolchainHealth().delete(id);
            if (this.deps.getToolchainSelectedId() === id) {
                this.deps.setToolchainSelectedId(undefined);
            }
            this.deps.setToolchainNotice(`Removed the toolchain record ${id}.`);
            await this.loadToolchains();
        } catch (error) {
            this.deps.setToolchainError(this.deps.errorMessage(error));
        } finally {
            this.deps.setToolchainBusy(false);
            this.deps.refresh();
        }
    }

    private withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T | undefined> {
        return this.deps.withTimeout !== undefined
            ? this.deps.withTimeout(promise, milliseconds)
            : withToolchainTimeout(promise, milliseconds);
    }
}
