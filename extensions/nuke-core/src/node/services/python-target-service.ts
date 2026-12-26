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
 * Target-scoped Python service.
 *
 * Resolves opaque target ids against live environment state, checks notebook
 * readiness for one exact target revision, and previews targeted install
 * commands without executing them.
 *
 * @module nuke-core/node
 * @see {@link PythonTargetResolver}
 */

import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable } from '@theia/core/shared/inversify';
import type {
    DependencyCheckResult,
    DependencyInstallCommand,
    NukeEnvironment,
    PackageDependency,
    PythonConfig
} from '../../common/nuke-core-protocol';
import type {
    NotebookReadiness,
    NotebookReadinessRequest,
    NotebookTargetState,
    PythonTargetListResult,
    PythonTargetResolution,
    TargetedInstallPlan
} from '../../common/python-target-protocol';
import { EnvironmentService } from './environment/environment-service';
import { PackageService } from './package-service';
import { PythonTargetResolver } from './python-target-resolver';

const MIN_PYTHON_MAJOR = 3;
const MIN_PYTHON_MINOR = 9;
const MAX_MESSAGE_LENGTH = 240;

function boundedMessage(value: string, maxLength = MAX_MESSAGE_LENGTH): string {
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 3)}...` : cleaned;
}

function normalizePathForComparison(input: string): string {
    let resolved = path.resolve(input);
    if (process.platform === 'win32') {
        resolved = resolved.replace(/\//g, '\\').toLowerCase();
    }
    return resolved;
}

function isBelowSupportedPython(version: string | undefined): boolean {
    if (!version || typeof version !== 'string') {
        return false;
    }
    const match = /(\d+)\.(\d+)/.exec(version);
    if (!match) {
        return false;
    }
    const major = Number(match[1]);
    const minor = Number(match[2]);
    if (!Number.isFinite(major) || !Number.isFinite(minor)) {
        return false;
    }
    return major < MIN_PYTHON_MAJOR || (major === MIN_PYTHON_MAJOR && minor < MIN_PYTHON_MINOR);
}

function formatNameList(names: string[]): string {
    const limited = names.slice(0, 8).join(', ');
    return names.length > 8 ? `${limited}, ...` : limited;
}

function readinessMessage(missing: string[], mismatches: DependencyCheckResult['versionMismatches']): string {
    const parts: string[] = [];
    if (missing.length > 0) {
        parts.push(`Missing packages: ${formatNameList(missing)}.`);
    }
    if (mismatches.length > 0) {
        parts.push(`Version requirements not met: ${formatNameList(mismatches.map((item) => item.name))}.`);
    }
    return boundedMessage(parts.join(' '));
}

function sanitizePackages(packages: unknown): PackageDependency[] {
    if (!Array.isArray(packages)) {
        return [];
    }
    return packages.filter(
        (pkg): pkg is PackageDependency =>
            Boolean(pkg) &&
            typeof pkg === 'object' &&
            typeof (pkg as PackageDependency).name === 'string' &&
            (pkg as PackageDependency).name.length > 0
    );
}

function inferEnvPath(pythonPath: string): string | undefined {
    const parent = path.dirname(pythonPath);
    if (!parent || parent === '.') {
        return undefined;
    }
    const parentName = path.basename(parent).toLowerCase();
    if (parentName === 'bin' || parentName === 'scripts') {
        return path.dirname(parent);
    }
    return parent;
}

@injectable()
export class PythonTargetService {
    @inject(EnvironmentService)
    protected readonly environmentService: EnvironmentService;

    @inject(PackageService)
    protected readonly packageService: PackageService;

    private readonly resolver = new PythonTargetResolver();
    private readonly probeTasks = new Map<string, Promise<NotebookReadiness>>();

    async listTargets(options?: { searchWorkspace?: boolean }): Promise<PythonTargetListResult> {
        try {
            const { environments, selected } = await this.loadTargetEnvironments(Boolean(options?.searchWorkspace));
            return await this.resolver.listTargets(environments, selected);
        } catch {
            return { targets: [], warnings: ['Unable to list Python targets.'] };
        }
    }

    async resolveTarget(targetId: string): Promise<PythonTargetResolution> {
        try {
            const { environments } = await this.loadTargetEnvironments(true);
            return await this.resolver.resolve(targetId, environments);
        } catch {
            return { error: 'unavailableTarget', message: 'Python target is unavailable.' };
        }
    }

    async resolveExactTarget(targetId: string, revision: string): Promise<PythonTargetResolution> {
        try {
            const { environments } = await this.loadTargetEnvironments(true);
            return await this.resolver.resolveExact(targetId, revision, environments);
        } catch {
            return { error: 'unavailableTarget', message: 'Python target is unavailable.' };
        }
    }

    async probeReadiness(request: NotebookReadinessRequest): Promise<NotebookReadiness> {
        const safeRequest: NotebookReadinessRequest = {
            targetId: typeof request?.targetId === 'string' ? request.targetId : '',
            revision: typeof request?.revision === 'string' ? request.revision : '',
            packages: sanitizePackages(request?.packages)
        };
        const key = this.probeCacheKey(safeRequest);
        const existing = this.probeTasks.get(key);
        if (existing) {
            return existing;
        }
        const task = this.runProbeReadiness(safeRequest)
            .catch((): NotebookReadiness => this.unavailableReadiness(safeRequest, 'Python target readiness could not be checked.'))
            .finally(() => {
                if (this.probeTasks.get(key) === task) {
                    this.probeTasks.delete(key);
                }
            });
        this.probeTasks.set(key, task);
        return task;
    }

    async prepareTargetedInstall(request: NotebookReadinessRequest): Promise<TargetedInstallPlan> {
        const targetId = typeof request?.targetId === 'string' ? request.targetId : '';
        const revision = typeof request?.revision === 'string' ? request.revision : '';
        const packages = sanitizePackages(request?.packages);
        const basePlan: TargetedInstallPlan = {
            targetId,
            revision,
            commands: [],
            missingPackages: [],
            skipped: []
        };
        try {
            const { environments } = await this.loadTargetEnvironments(true);
            const resolution = await this.resolver.resolveExact(targetId, revision, environments);
            if (resolution.error || !resolution.target || !resolution.launch) {
                return { ...basePlan, error: resolution.message ?? 'Python target is unavailable.' };
            }
            const launch = resolution.launch;

            let check: DependencyCheckResult;
            try {
                check = await this.environmentService.checkPackages(packages, launch.executable);
            } catch {
                return { ...basePlan, error: 'Unable to check packages for the selected Python target.' };
            }

            const missingNames = new Set<string>();
            if (Array.isArray(check?.missing)) {
                for (const name of check.missing) {
                    if (typeof name === 'string' && name.length > 0) {
                        missingNames.add(name);
                    }
                }
            }
            if (Array.isArray(check?.versionMismatches)) {
                for (const mismatch of check.versionMismatches) {
                    if (mismatch && typeof mismatch.name === 'string' && mismatch.name.length > 0) {
                        missingNames.add(mismatch.name);
                    }
                }
            }

            const seenNames = new Set<string>();
            const orderedMissing: string[] = [];
            const missingDefs: PackageDependency[] = [];
            for (const def of packages) {
                if (seenNames.has(def.name)) {
                    continue;
                }
                seenNames.add(def.name);
                if (missingNames.has(def.name)) {
                    orderedMissing.push(def.name);
                    missingDefs.push(def);
                }
            }
            const plan: TargetedInstallPlan = { ...basePlan, missingPackages: orderedMissing };
            if (missingDefs.length === 0) {
                return plan;
            }

            let commands: DependencyInstallCommand[];
            try {
                const prepared = await this.packageService.prepareDependencyInstallCommands(missingDefs, launch.executable);
                commands = Array.isArray(prepared) ? prepared : [];
            } catch {
                return { ...plan, error: 'Unable to prepare install commands for the selected Python target.' };
            }

            const skipped =
                launch.kind === 'conda'
                    ? []
                    : missingDefs.filter((def) => {
                          if (!def.condaOnly) {
                              return false;
                          }
                          const token = def.condaSpec ?? def.name;
                          return !commands.some(
                              (command) => typeof command?.command === 'string' && token.length > 0 && command.command.includes(token)
                          );
                      });

            plan.commands = commands;
            plan.skipped = skipped;
            if (commands.length === 0 && orderedMissing.length > 0) {
                plan.error = 'No install commands could be prepared for the missing packages.';
            }
            return plan;
        } catch {
            return { ...basePlan, error: 'Python target install preparation failed.' };
        }
    }

    invalidate(): void {
        this.probeTasks.clear();
    }

    private probeCacheKey(request: NotebookReadinessRequest): string {
        const packagesKey = request.packages.map((pkg) => [
            pkg.name,
            typeof pkg.submodule === 'string' ? pkg.submodule : '',
            pkg.required !== false,
            typeof pkg.minVersion === 'string' ? pkg.minVersion : '',
            typeof pkg.maxVersion === 'string' ? pkg.maxVersion : ''
        ]);
        return JSON.stringify([request.targetId, request.revision, packagesKey]);
    }

    private unavailableReadiness(
        request: NotebookReadinessRequest,
        message: string,
        target?: NotebookReadiness['target']
    ): NotebookReadiness {
        const readiness: NotebookReadiness = {
            targetId: request.targetId,
            revision: request.revision,
            state: 'unavailable',
            missingPackages: [],
            versionMismatches: [],
            message: boundedMessage(message)
        };
        if (target) {
            readiness.target = target;
        }
        return readiness;
    }

    private async runProbeReadiness(request: NotebookReadinessRequest): Promise<NotebookReadiness> {
        let environments: NukeEnvironment[];
        try {
            environments = (await this.loadTargetEnvironments(true)).environments;
        } catch {
            return this.unavailableReadiness(request, 'Python environment discovery failed for the selected target.');
        }

        const resolution = await this.resolver.resolveExact(request.targetId, request.revision, environments);
        if (resolution.error || !resolution.target || !resolution.launch) {
            return this.unavailableReadiness(request, resolution.message ?? 'Python target is unavailable.', resolution.target);
        }
        const target = resolution.target;

        if (isBelowSupportedPython(target.pythonVersion)) {
            const readiness: NotebookReadiness = {
                targetId: request.targetId,
                revision: request.revision,
                state: 'unsupported',
                target,
                missingPackages: [],
                versionMismatches: [],
                message: boundedMessage(`Python ${String(target.pythonVersion)} is not supported; Python 3.9 or newer is required.`)
            };
            return readiness;
        }

        let check: DependencyCheckResult;
        try {
            check = await this.environmentService.checkPackages(request.packages, resolution.launch.executable);
        } catch {
            return this.unavailableReadiness(request, 'Package check failed for the selected Python target.', target);
        }

        const missing = Array.isArray(check?.missing) ? check.missing.filter((name): name is string => typeof name === 'string') : [];
        const versionMismatches = Array.isArray(check?.versionMismatches) ? check.versionMismatches : [];
        const versionWarnings = Array.isArray(check?.versionWarnings) ? check.versionWarnings : [];
        const state: NotebookTargetState = missing.length > 0 || versionMismatches.length > 0 ? 'needsInstall' : 'ready';
        const readiness: NotebookReadiness = {
            targetId: request.targetId,
            revision: request.revision,
            state,
            target,
            missingPackages: missing,
            versionMismatches,
            versionWarnings: versionWarnings as DependencyCheckResult['versionWarnings']
        };
        if (state === 'needsInstall') {
            readiness.message = readinessMessage(missing, versionMismatches);
        }
        return readiness;
    }

    private async loadTargetEnvironments(
        searchWorkspace: boolean
    ): Promise<{ environments: NukeEnvironment[]; selected?: NukeEnvironment }> {
        const listed = await this.environmentService.listEnvironments(searchWorkspace);
        const environments = Array.isArray(listed?.environments) ? [...listed.environments] : [];
        let selected: NukeEnvironment | undefined = listed?.selected;

        let config: PythonConfig = {};
        try {
            config = this.environmentService.getConfig() ?? {};
        } catch {
            config = {};
        }

        if (typeof config.pythonPath === 'string' && config.pythonPath.length > 0) {
            const normalizedConfigured = normalizePathForComparison(config.pythonPath);
            let configured = environments.find(
                (env) => env && typeof env.pythonPath === 'string' && normalizePathForComparison(env.pythonPath) === normalizedConfigured
            );
            if (!configured) {
                configured = await this.createConfiguredEnvironment(config.pythonPath);
                environments.unshift(configured);
            }
            selected = configured;
        } else if (typeof config.condaEnv === 'string' && config.condaEnv.length > 0) {
            const configuredConda = environments.find((env) => env && env.type === 'conda' && env.name === config.condaEnv);
            if (configuredConda) {
                selected = configuredConda;
            }
        }

        return { environments, selected };
    }

    private async createConfiguredEnvironment(pythonPath: string): Promise<NukeEnvironment> {
        const envPath = inferEnvPath(pythonPath);
        let type: NukeEnvironment['type'] = 'system';
        if (envPath) {
            try {
                const condaMeta = await fs.promises.stat(path.join(envPath, 'conda-meta'));
                if (condaMeta.isDirectory()) {
                    type = 'conda';
                }
            } catch {
                // Not a conda prefix.
            }
            if (type === 'system') {
                try {
                    const pyvenv = await fs.promises.stat(path.join(envPath, 'pyvenv.cfg'));
                    if (pyvenv.isFile()) {
                        type = 'venv';
                    }
                } catch {
                    // Not a virtual environment.
                }
            }
        }
        const name = type === 'system' ? 'system' : (envPath ? path.basename(envPath) : '') || type;
        const environment: NukeEnvironment = {
            name,
            pythonPath,
            type,
            isActive: true
        };
        if (envPath) {
            environment.envPath = envPath;
        }
        return environment;
    }
}
