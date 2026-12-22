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
 * Environment Service
 *
 * Orchestrates Python environment detection across multiple providers
 * (conda/mamba, venv, system). Manages caching and configuration.
 *
 * @module nuke-core/node
 */

import { injectable } from '@theia/core/shared/inversify';
import {
    PythonConfig,
    NukeEnvironment,
    PythonDetectionResult,
    ListEnvironmentsResult,
    PackageDependency,
    PythonDetectionOptions,
    CreateEnvironmentOptions,
    CreateEnvironmentResult,
    CreateEnvironmentCommand
} from '../../../common/nuke-core-protocol';
import { CondaProvider, VenvProvider, SystemProvider, PoetryProvider, PyenvProvider } from './providers';
import { getPythonInfo } from './utils/python-info';

/**
 * Orchestrates Python environment detection, creation, and management across
 * multiple providers (conda/mamba, venv, poetry, pyenv, system).
 *
 * Manages caching, configuration resolution, package checking, and install
 * command suggestions. This is the primary service consumers should use for
 * all Python environment operations.
 *
 * @see {@link EnvironmentProvider}
 * @see {@link CondaProvider}
 * @see {@link VenvProvider}
 * @see {@link SystemProvider}
 */
@injectable()
export class EnvironmentService {
    private config: PythonConfig = {};
    private cachedPythonCommand?: string;
    /** Invalidates in-flight detections so a stale result cannot repopulate the cache. */
    private cacheGeneration = 0;
    private environmentsCache?: NukeEnvironment[];
    private environmentsCacheTime?: number;
    private readonly CACHE_TTL = 30000; // 30 seconds

    private readonly condaProvider: CondaProvider;
    private readonly venvProvider: VenvProvider;
    private readonly systemProvider: SystemProvider;
    private readonly poetryProvider: PoetryProvider;
    private readonly pyenvProvider: PyenvProvider;

    constructor() {
        this.condaProvider = new CondaProvider();
        this.venvProvider = new VenvProvider();
        this.systemProvider = new SystemProvider();
        this.poetryProvider = new PoetryProvider();
        this.pyenvProvider = new PyenvProvider();
    }

    /**
     * Update the Python configuration and invalidate caches.
     * @param config - The new Python configuration object
     */
    setConfig(config: PythonConfig): void {
        this.config = { ...config };
        this.clearCache();

        // Propagate OpenMC data-library paths from the frontend preferences to the
        // backend process environment so spawned OpenMC/Python subprocesses see them.
        if (config.openmcCrossSections) {
            process.env.OPENMC_CROSS_SECTIONS = config.openmcCrossSections;
        }
        if (config.openmcChainFile) {
            process.env.OPENMC_CHAIN_FILE = config.openmcChainFile;
        }
    }

    /**
     * Get a shallow copy of the current Python configuration.
     * @returns The current {@link PythonConfig}
     */
    getConfig(): PythonConfig {
        return { ...this.config };
    }

    /**
     * Suggest a default Python configuration for the current machine.
     *
     * Returns the Python from `$NUKE_DIR` (set by NukeLab container images
     * such as radiation-transport, where the nuclear toolchain lives in a
     * conda prefix env at /opt/nuke) when that interpreter exists. Returns an
     * empty config otherwise, letting callers fall back to their own logic.
     *
     * @returns A {@link PythonConfig} with a suggested `pythonPath`, or empty
     */
    async getSuggestedConfig(): Promise<PythonConfig> {
        const nukeDir = process.env.NUKE_DIR;
        if (!nukeDir) {
            return {};
        }
        const path = await import('path');
        const fs = await import('fs');
        const pythonPath = path.join(nukeDir, 'bin', 'python');
        try {
            await fs.promises.access(pythonPath, fs.constants.X_OK);
            return { pythonPath };
        } catch {
            return {};
        }
    }

    /**
     * Clear all internal caches, including the cached Python command,
     * environment list, and provider-specific caches.
     */
    clearCache(): void {
        this.cacheGeneration += 1;
        this.cachedPythonCommand = undefined;
        this.environmentsCache = undefined;
        this.environmentsCacheTime = undefined;
        this.condaProvider.clearCache();
    }

    /**
     * Detect a usable Python interpreter using the configured strategy.
     * @returns Promise resolving to a {@link PythonDetectionResult}
     * @see {@link doDetectPython}
     */
    async detectPython(): Promise<PythonDetectionResult> {
        return this.doDetectPython();
    }

    /**
     * Get the cached or freshly detected Python command string.
     * @returns Promise resolving to the Python command/path, or undefined if none found
     * @see {@link doDetectPython}
     */
    async getPythonCommand(): Promise<string | undefined> {
        if (this.cachedPythonCommand) {
            return this.cachedPythonCommand;
        }
        const result = await this.doDetectPython();
        return result.success ? result.command : undefined;
    }

    /**
     * Get the Python command for the explicitly configured environment only.
     * Unlike {@link getPythonCommand}, this does NOT fall back to auto-detected environments.
     * Returns undefined if no Python is configured or the configured one is invalid.
     * @returns Promise resolving to the configured Python path, or undefined
     */
    async getConfiguredPythonCommand(): Promise<string | undefined> {
        if (this.config.pythonPath) {
            try {
                const { execSync } = await import('child_process');
                execSync(`"${this.config.pythonPath}" --version`, { stdio: 'ignore' });
                return this.config.pythonPath;
            } catch {
                return undefined;
            }
        }
        if (this.config.condaEnv) {
            return this.condaProvider.findPython(this.config.condaEnv);
        }
        return undefined;
    }

    /**
     * Core Python detection logic.
     *
     * Resolution order:
     * 1. Explicitly configured `pythonPath`
     * 2. Explicitly configured `condaEnv`
     * 3. System Python
     *
     * @returns Promise resolving to a {@link PythonDetectionResult}
     */
    private async doDetectPython(): Promise<PythonDetectionResult> {
        const detectionGeneration = this.cacheGeneration;
        // 1. Try configured path first
        if (this.config.pythonPath) {
            try {
                const { execSync } = await import('child_process');
                execSync(`"${this.config.pythonPath}" --version`, { stdio: 'ignore' });
                const env = await getPythonInfo(this.config.pythonPath, 'system');
                if (env) {
                    this.cachePythonResult(this.config.pythonPath, env, detectionGeneration);
                    return { success: true, command: this.config.pythonPath, environment: env };
                }
            } catch {
                // Fall through
            }
        }

        // 2. Try configured conda environment
        if (this.config.condaEnv) {
            const condaPython = await this.condaProvider.findPython(this.config.condaEnv);
            if (condaPython) {
                const env = await getPythonInfo(condaPython, 'conda');
                if (env) {
                    this.cachePythonResult(condaPython, env, detectionGeneration);
                    return { success: true, command: condaPython, environment: env };
                }
            }
        }

        // 3. Try system Python
        const systemPython = await this.systemProvider.findPython();
        if (systemPython) {
            const env = await getPythonInfo(systemPython, 'system');
            if (env) {
                this.cachePythonResult(systemPython, env, detectionGeneration);
                return { success: true, command: systemPython, environment: env };
            }
        }

        return { success: false, error: 'No Python environment found' };
    }

    /**
     * Detect a Python interpreter that satisfies the given package requirements.
     *
     * Resolution order:
     * 1. Configured `pythonPath`
     * 2. Configured `condaEnv`
     * 3. Environments already containing all required packages
     * 4. Auto-detected conda environments by name
     * 5. Workspace venvs
     * 6. Poetry environments
     * 7. Pyenv environments
     * 8. System Python
     *
     * @param options - Detection options including required packages and auto-detect preferences
     * @returns Promise resolving to a {@link PythonDetectionResult} with optional `missingPackages`
     * @see {@link checkPackages}
     * @see {@link buildInstallSuggestion}
     */
    async detectPythonWithRequirements(options: PythonDetectionOptions): Promise<PythonDetectionResult & { missingPackages?: string[] }> {
        const detectionGeneration = this.cacheGeneration;
        const { requiredPackages = [], autoDetectEnvs = [], searchWorkspaceVenvs = false } = options;
        const warnings: string[] = [];
        const errors: string[] = [];

        // Helper to test Python with dependencies
        const testPythonWithDeps = async (
            pythonPath: string
        ): Promise<{
            success: boolean;
            missing: string[];
            mismatches: string[];
            env?: NukeEnvironment;
        }> => {
            try {
                const env = await getPythonInfo(pythonPath, 'system');
                if (!env) {
                    return { success: false, missing: ['Python not valid'], mismatches: [] };
                }

                const result = await this.checkPackages(requiredPackages, pythonPath);

                return { success: result.available, missing: result.missing, mismatches: result.versionMismatches.map((m) => m.name), env };
            } catch {
                return { success: false, missing: ['Python check failed'], mismatches: [] };
            }
        };

        // 1. Try configured Python path first
        if (this.config.pythonPath) {
            try {
                const depCheck = await testPythonWithDeps(this.config.pythonPath);
                if (depCheck.success) {
                    this.cachePythonResult(this.config.pythonPath, depCheck.env!, detectionGeneration);
                    return { success: true, command: this.config.pythonPath, environment: depCheck.env };
                } else {
                    if (depCheck.missing.length > 0) {
                        const missingPkgs = depCheck.missing.join(', ');
                        const installCmd = this.buildInstallSuggestion(requiredPackages, depCheck.missing);
                        errors.push(`Configured Python missing: ${missingPkgs}`);
                        warnings.push(`Configured Python is missing: ${missingPkgs}. To use it, run: ${installCmd}`);
                    } else {
                        warnings.push(`Configured Python path does not have required packages.`);
                    }
                }
            } catch {
                errors.push(`Configured Python path not valid: ${this.config.pythonPath}`);
            }
        }

        // 2. Try configured conda environment
        if (this.config.condaEnv) {
            const condaPython = await this.condaProvider.findPython(this.config.condaEnv);
            if (condaPython) {
                const depCheck = await testPythonWithDeps(condaPython);
                if (depCheck.success) {
                    this.cachePythonResult(condaPython, depCheck.env!, detectionGeneration);
                    return { success: true, command: condaPython, warning: warnings.join(' '), environment: depCheck.env };
                } else {
                    const missingPkgs = depCheck.missing.join(', ');
                    const installCmd = this.buildInstallSuggestion(requiredPackages, depCheck.missing);
                    errors.push(`Conda env '${this.config.condaEnv}' missing: ${missingPkgs}`);
                    warnings.push(
                        `Configured conda environment '${this.config.condaEnv}' is missing: ${missingPkgs}. To use it, run: ${installCmd}`
                    );
                }
            } else {
                errors.push(`Conda environment '${this.config.condaEnv}' not found`);
            }
        }

        // 3. Search ALL environments for ones with required packages
        if (requiredPackages.length > 0) {
            const matchingEnvironments = await this.findEnvironmentsWithPackages(requiredPackages, autoDetectEnvs, searchWorkspaceVenvs);

            if (matchingEnvironments.length > 0) {
                const bestMatch = matchingEnvironments[0];
                this.cachePythonResult(bestMatch.pythonPath, bestMatch, detectionGeneration);
                const pkgList = requiredPackages.map((p) => p.name).join(', ');
                const allPkgNames = requiredPackages.map((p) => p.name);
                const installCmd = this.buildInstallSuggestion(requiredPackages, allPkgNames);
                const warning =
                    warnings.length > 0
                        ? `${warnings.join(' ')}. Using environment '${bestMatch.name}' with all required packages.`
                        : `Using environment '${bestMatch.name}' with required packages (${pkgList}). To use your configured environment, run: ${installCmd}`;
                return { success: true, command: bestMatch.pythonPath, warning, environment: bestMatch };
            }
        }

        // 4. Try auto-detect conda environments by name
        for (const envName of autoDetectEnvs) {
            const condaPython = await this.condaProvider.findPython(envName);
            if (condaPython) {
                const depCheck = await testPythonWithDeps(condaPython);
                if (depCheck.success) {
                    this.cachePythonResult(condaPython, depCheck.env!, detectionGeneration);
                    const pkgList = requiredPackages.map((p) => p.name).join(', ');
                    const allPkgNames = requiredPackages.map((p) => p.name);
                    const installCmd = this.buildInstallSuggestion(requiredPackages, allPkgNames);
                    const warning =
                        warnings.length > 0
                            ? `${warnings.join(' ')}. Using auto-detected conda environment '${envName}'.`
                            : `Using '${envName}' with required packages (${pkgList}). To use your configured environment, run: ${installCmd}`;
                    return { success: true, command: condaPython, warning, environment: depCheck.env };
                } else {
                    errors.push(`Auto-detected conda env '${envName}' missing: ${depCheck.missing.join(', ')}`);
                }
            }
        }

        // 5. Try workspace venvs
        if (searchWorkspaceVenvs) {
            const venvEnvs = await this.venvProvider.listEnvironments();
            for (const env of venvEnvs) {
                const depCheck = await testPythonWithDeps(env.pythonPath);
                if (depCheck.success) {
                    this.cachePythonResult(env.pythonPath, depCheck.env!, detectionGeneration);
                    const pkgList = requiredPackages.map((p) => p.name).join(', ');
                    const allPkgNames = requiredPackages.map((p) => p.name);
                    const installCmd = this.buildInstallSuggestion(requiredPackages, allPkgNames);
                    const warning =
                        warnings.length > 0
                            ? `${warnings.join(' ')} Using workspace venv '${env.name}'.`
                            : `Using '${env.name}' with required packages (${pkgList}). To use your configured environment, run: ${installCmd}`;
                    return { success: true, command: env.pythonPath, warning, environment: depCheck.env };
                }
            }
        }

        // 6. Try poetry environments
        try {
            const poetryEnvs = await this.poetryProvider.listEnvironments();
            for (const env of poetryEnvs) {
                const depCheck = await testPythonWithDeps(env.pythonPath);
                if (depCheck.success) {
                    this.cachePythonResult(env.pythonPath, depCheck.env!, detectionGeneration);
                    const pkgList = requiredPackages.map((p) => p.name).join(', ');
                    const allPkgNames = requiredPackages.map((p) => p.name);
                    const installCmd = this.buildInstallSuggestion(requiredPackages, allPkgNames);
                    const warning =
                        warnings.length > 0
                            ? `${warnings.join(' ')} Using poetry env '${env.name}'.`
                            : `Using '${env.name}' with required packages (${pkgList}). To use your configured environment, run: ${installCmd}`;
                    return { success: true, command: env.pythonPath, warning, environment: depCheck.env };
                }
            }
        } catch {
            // Poetry not available
        }

        // 7. Try pyenv environments
        try {
            const pyenvEnvs = await this.pyenvProvider.listEnvironments();
            for (const env of pyenvEnvs) {
                const depCheck = await testPythonWithDeps(env.pythonPath);
                if (depCheck.success) {
                    this.cachePythonResult(env.pythonPath, depCheck.env!, detectionGeneration);
                    const pkgList = requiredPackages.map((p) => p.name).join(', ');
                    const allPkgNames = requiredPackages.map((p) => p.name);
                    const installCmd = this.buildInstallSuggestion(requiredPackages, allPkgNames);
                    const warning =
                        warnings.length > 0
                            ? `${warnings.join(' ')} Using pyenv env '${env.name}'.`
                            : `Using '${env.name}' with required packages (${pkgList}). To use your configured environment, run: ${installCmd}`;
                    return { success: true, command: env.pythonPath, warning, environment: depCheck.env };
                }
            }
        } catch {
            // pyenv not available
        }

        // 8. Try system Python
        const systemPython = await this.systemProvider.findPython();
        if (systemPython) {
            const depCheck = await testPythonWithDeps(systemPython);
            if (depCheck.success) {
                this.cachePythonResult(systemPython, depCheck.env!, detectionGeneration);
                const pkgList = requiredPackages.map((p) => p.name).join(', ');
                const allPkgNames = requiredPackages.map((p) => p.name);
                const installCmd = this.buildInstallSuggestion(requiredPackages, allPkgNames);
                const warning =
                    warnings.length > 0
                        ? `${warnings.join(' ')} Using system Python.`
                        : `Using system Python with required packages (${pkgList}). To use your configured environment, run: ${installCmd}`;
                return { success: true, command: systemPython, warning, environment: depCheck.env };
            }
        }

        // No suitable Python found
        const errorMessage =
            `Unable to find an environment with required packages.\n\n` +
            `Required: ${requiredPackages.map((p) => p.name).join(', ')}\n\n` +
            `Details:\n${errors.map((e) => '  • ' + e).join('\n')}`;

        return {
            success: false,
            error: errorMessage,
            missingPackages: errors
                .filter((e) => e.includes('missing'))
                .map((e) => e.split('missing: ')[1]?.split(', '))
                .flat()
                .filter(Boolean) as string[]
        };
    }

    /**
     * Search all discoverable environments for ones that contain the required packages.
     * Results are scored by package coverage and preferred name matches.
     * @param requiredPackages - Packages that must be present
     * @param preferredEnvNames - Environment names that receive a score bonus
     * @param searchWorkspaceVenvs - Whether to include workspace venvs in the search
     * @returns Promise resolving to scored, sorted matching environments
     * @see {@link checkPackages}
     */
    private async findEnvironmentsWithPackages(
        requiredPackages: PackageDependency[],
        preferredEnvNames: string[],
        searchWorkspaceVenvs: boolean
    ): Promise<Array<NukeEnvironment & { missingPackages: string[]; score: number }>> {
        const matchingEnvs: Array<NukeEnvironment & { missingPackages: string[]; score: number }> = [];
        const allEnvsResult = await this.listEnvironments(searchWorkspaceVenvs);
        const allEnvs = allEnvsResult.environments;

        for (const env of allEnvs) {
            try {
                const result = await this.checkPackages(requiredPackages, env.pythonPath);

                let score = 0;
                const foundPackages = Object.keys(result.versions);
                score += foundPackages.length * 10;
                score += (requiredPackages.length - result.missing.length) * 10;

                if (preferredEnvNames.includes(env.name)) {
                    score += 20;
                }

                matchingEnvs.push({
                    ...env,
                    missingPackages: result.missing,
                    score
                });
            } catch {
                // Skip failed environments
            }
        }

        return matchingEnvs.sort((a, b) => {
            const aComplete = a.missingPackages.length === 0;
            const bComplete = b.missingPackages.length === 0;

            if (aComplete && !bComplete) return -1;
            if (!aComplete && bComplete) return 1;

            return b.score - a.score;
        });
    }

    /**
     * Check whether the specified packages are importable from a given Python executable.
     *
     * Tries three resolution strategies per package:
     * 1. `__version__` attribute
     * 2. `importlib.metadata.version`
     * 3. Confirm importable (version unknown)
     *
     * @param packages - Array of package dependencies to verify
     * @param pythonPath - Absolute path to the Python executable to test
     * @returns Promise resolving to availability, missing packages, version mismatches, and detected versions
     */
    async checkPackages(
        packages: PackageDependency[],
        pythonPath: string
    ): Promise<{
        available: boolean;
        missing: string[];
        versionMismatches: Array<{ name: string; found: string; required: string }>;
        versionWarnings: Array<{ name: string; found: string; supported: string }>;
        versions: Record<string, string>;
    }> {
        const missing: string[] = [];
        const versionMismatches: Array<{ name: string; found: string; required: string }> = [];
        const versionWarnings: Array<{ name: string; found: string; supported: string }> = [];
        const versions: Record<string, string> = {};

        const { execSync } = await import('child_process');

        for (const pkg of packages) {
            try {
                // Strategy 1: __version__ attribute (most common)
                const versionCmd = pkg.submodule
                    ? `import ${pkg.name}.${pkg.submodule}; print(${pkg.name}.${pkg.submodule}.__version__)`
                    : `import ${pkg.name}; print(${pkg.name}.__version__)`;

                try {
                    const version = execSync(`"${pythonPath}" -c "${versionCmd}"`, {
                        encoding: 'utf-8',
                        stdio: ['pipe', 'pipe', 'ignore']
                    }).trim();
                    versions[pkg.name] = version;

                    if (pkg.minVersion && this.compareVersions(version, pkg.minVersion) < 0) {
                        versionMismatches.push({ name: pkg.name, found: version, required: `>=${pkg.minVersion}` });
                    }
                    if (pkg.maxVersion && this.compareVersions(version, pkg.maxVersion) >= 0) {
                        versionWarnings.push({ name: pkg.name, found: version, supported: `<${pkg.maxVersion}` });
                    }
                    continue;
                } catch {
                    // fall through to strategy 2
                }

                // Strategy 2: importlib.metadata (packages like trame that lack __version__)
                try {
                    const version = execSync(
                        `"${pythonPath}" -c "import importlib.metadata; print(importlib.metadata.version('${pkg.name}'))"`,
                        { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] }
                    ).trim();
                    versions[pkg.name] = version;

                    if (pkg.minVersion && this.compareVersions(version, pkg.minVersion) < 0) {
                        versionMismatches.push({ name: pkg.name, found: version, required: `>=${pkg.minVersion}` });
                    }
                    if (pkg.maxVersion && this.compareVersions(version, pkg.maxVersion) >= 0) {
                        versionWarnings.push({ name: pkg.name, found: version, supported: `<${pkg.maxVersion}` });
                    }
                    continue;
                } catch {
                    // fall through to strategy 3
                }

                // Strategy 3: confirm importable but version unknown
                execSync(`"${pythonPath}" -c "import ${pkg.name}${pkg.submodule ? '.' + pkg.submodule : ''}"`, { stdio: 'ignore' });
                versions[pkg.name] = 'installed (version unknown)';
            } catch {
                if (pkg.required !== false) {
                    missing.push(pkg.name);
                }
            }
        }

        return {
            available: missing.length === 0 && versionMismatches.length === 0,
            missing,
            versionMismatches,
            versionWarnings,
            versions
        };
    }

    /**
     * Build an install command suggestion based on package metadata.
     *
     * Renders from the structured spec fields: `condaOnly`/`condaSpec` entries are
     * grouped into conda commands (by channel set, using `condaSpec || name`), the
     * remaining entries into pip commands grouped by (`extraIndexUrl`, `pipArgs`)
     * signature (using `pipSpec || name`).
     *
     * @param packages - Full list of package dependencies
     * @param missingNames - Names of the subset of packages that are missing
     * @returns An install command string (conda, pip, or combined)
     */
    private buildInstallSuggestion(packages: PackageDependency[], missingNames: string[]): string {
        const missing = packages.filter((p) => missingNames.includes(p.name));
        const condaPkgs = missing.filter((p) => p.condaOnly || p.condaSpec);

        // Default channels from config, fallback to conda-forge
        const defaultChannels = this.config.condaChannels
            ? this.config.condaChannels
                  .split(',')
                  .map((c) => c.trim())
                  .filter(Boolean)
            : ['conda-forge'];

        const parts: string[] = [];

        // Conda packages: group by their channels
        if (condaPkgs.length > 0) {
            const channelGroups = new Map<string, string[]>();
            for (const pkg of condaPkgs) {
                const channels = pkg.channels?.length ? pkg.channels : defaultChannels;
                const key = channels.join(',');
                const list = channelGroups.get(key) || [];
                list.push(pkg.condaSpec ?? pkg.name);
                channelGroups.set(key, list);
            }
            for (const [channelsKey, specs] of channelGroups) {
                const channels = channelsKey.split(',');
                const channelArgs = channels.flatMap((c) => ['-c', c]).join(' ');
                parts.push(`conda install ${channelArgs} ${specs.join(' ')}`);
            }
        }

        // Pip packages: group by (extra index URL, pip args) signature
        const pipPkgObjs = missing.filter((p) => !p.condaOnly && !p.condaSpec);
        if (pipPkgObjs.length > 0) {
            const indexGroups = new Map<string | undefined, string[]>();
            for (const pkg of pipPkgObjs) {
                const args = [...(pkg.pipArgs ?? [])];
                const index = pkg.extraIndexUrl || this.config.pipExtraIndexUrl || undefined;
                if (index) {
                    args.push(`--extra-index-url ${index}`);
                }
                args.push(pkg.pipSpec ?? pkg.name);
                const key = args.slice(0, -1).join(' ');
                const list = indexGroups.get(key) || [];
                list.push(args[args.length - 1]);
                indexGroups.set(key, list);
            }
            for (const [argsKey, specs] of indexGroups) {
                parts.push(`pip install ${argsKey ? `${argsKey} ` : ''}${specs.join(' ')}`);
            }
        }

        if (parts.length === 0) {
            return '';
        }
        if (parts.length === 1) {
            return parts[0];
        }
        return parts.join(' and ');
    }

    /**
     * List all discoverable Python environments across all providers.
     *
     * @param searchWorkspace - Whether to include workspace venvs in the results
     * @returns Promise resolving to a filtered, sorted, and deduplicated list of environments
     * @see {@link filterAndSortEnvironments}
     */
    async listEnvironments(searchWorkspace = false): Promise<ListEnvironmentsResult> {
        if (
            this.environmentsCache &&
            this.environmentsCacheTime &&
            Date.now() - this.environmentsCacheTime < this.CACHE_TTL &&
            !searchWorkspace
        ) {
            return this.filterAndSortEnvironments(this.environmentsCache);
        }

        const environments: NukeEnvironment[] = [];

        // Try configured Python path
        if (this.config.pythonPath) {
            try {
                const env = await getPythonInfo(this.config.pythonPath, 'system');
                if (env) {
                    env.isActive = true;
                    environments.push(env);
                }
            } catch {
                // Ignore
            }
        }

        // Try conda environments
        try {
            const condaEnvs = await this.condaProvider.listEnvironments();
            for (const env of condaEnvs) {
                if (!environments.find((e) => e.pythonPath === env.pythonPath)) {
                    if (env.pythonPath === this.config.pythonPath || env.name === this.config.condaEnv) {
                        env.isActive = true;
                    }
                    environments.push(env);
                }
            }
        } catch {
            // Conda not available
        }

        // Try system Python
        try {
            const systemEnvs = await this.systemProvider.listEnvironments();
            for (const env of systemEnvs) {
                if (!environments.find((e) => e.pythonPath === env.pythonPath)) {
                    environments.push(env);
                }
            }
        } catch {
            // Not found
        }

        // Try workspace venvs
        if (searchWorkspace) {
            try {
                const venvs = await this.venvProvider.listEnvironments();
                for (const env of venvs) {
                    if (!environments.find((e) => e.pythonPath === env.pythonPath)) {
                        environments.push(env);
                    }
                }
            } catch {
                // Ignore errors
            }
        }

        // Try poetry environments
        try {
            const poetryEnvs = await this.poetryProvider.listEnvironments();
            for (const env of poetryEnvs) {
                if (!environments.find((e) => e.pythonPath === env.pythonPath)) {
                    environments.push(env);
                }
            }
        } catch {
            // Poetry not available
        }

        // Try pyenv environments
        try {
            const pyenvEnvs = await this.pyenvProvider.listEnvironments();
            for (const env of pyenvEnvs) {
                if (!environments.find((e) => e.pythonPath === env.pythonPath)) {
                    environments.push(env);
                }
            }
        } catch {
            // pyenv not available
        }

        // Cache results
        this.environmentsCache = environments;
        this.environmentsCacheTime = Date.now();

        return this.filterAndSortEnvironments(environments);
    }

    /**
     * Deduplicate, mark deletable status, sort by active state, and select the
     * currently active environment.
     * @param environments - Raw array of environments to process
     * @returns A {@link ListEnvironmentsResult} with sorted environments and a selected entry
     */
    private filterAndSortEnvironments(environments: NukeEnvironment[]): ListEnvironmentsResult {
        const uniqueEnvs = environments.filter((env, index, self) => index === self.findIndex((e) => e.pythonPath === env.pythonPath));

        // Mark deletable status on each environment
        for (const env of uniqueEnvs) {
            env.isDeletable = this.isUserCreatedEnv(env);
        }

        const sortedEnvs = uniqueEnvs.sort((a, b) => {
            if (a.isActive && !b.isActive) return -1;
            if (!a.isActive && b.isActive) return 1;
            return a.name.localeCompare(b.name);
        });

        const selected = sortedEnvs.find((e) => e.isActive) || sortedEnvs[0];

        return { environments: sortedEnvs, selected };
    }

    /**
     * Cache the resolved Python command for fast subsequent lookups.
     * @param command - The resolved Python command or path
     * @param _env - The associated environment metadata (currently unused for caching)
     */
    private cachePythonResult(command: string, _env: NukeEnvironment, generation = this.cacheGeneration): void {
        if (generation !== this.cacheGeneration) {
            return;
        }
        this.cachedPythonCommand = command;
    }

    /**
     * Build a creation command and working directory for a new environment.
     *
     * Supports `conda` (creates under `~/.nuke-ide/envs/`) and `venv`
     * (creates in the workspace).
     *
     * @param options - Options describing the desired environment type, name, and Python version
     * @returns Promise resolving to a {@link CreateEnvironmentCommand}
     * @throws Error if the requested environment already exists or the type is unsupported
     */
    async prepareCreateEnvironmentCommand(options: CreateEnvironmentOptions): Promise<CreateEnvironmentCommand> {
        const { type, name, pythonSpecifier, cwd: explicitCwd, channels, packages: extraPackages } = options;
        const os = await import('os');
        const path = await import('path');
        const fs = await import('fs');
        const isWindows = process.platform === 'win32';
        const homeDir = os.homedir();
        const workspaceRoot = explicitCwd || process.cwd();

        if (type === 'conda') {
            const best = await this.condaProvider.getResolver().getBestCommand();
            if (!best) {
                throw new Error('No conda or mamba installation found');
            }

            const prefix = path.join(homeDir, '.nuke-ide', 'envs', name);
            const pythonArg = pythonSpecifier ? `python=${pythonSpecifier}` : 'python';

            // Resolve channels: explicit > preference > default
            const condaChannels = channels?.length
                ? channels
                : this.config.condaChannels
                      ?.split(',')
                      .map((c) => c.trim())
                      .filter(Boolean) || ['conda-forge'];
            const channelArgs = condaChannels.flatMap((c) => ['-c', c]);

            const pkgArgs = extraPackages && extraPackages.length > 0 ? extraPackages : [];
            const args = ['create', '--prefix', prefix, ...channelArgs, pythonArg, ...pkgArgs, '-y'];
            const command = `"${best.cmd}" ${args.join(' ')}`;
            const expectedPythonPath = path.join(prefix, isWindows ? 'python.exe' : 'bin/python');

            // Check if environment already exists
            const condaMetaPath = path.join(prefix, 'conda-meta');
            try {
                await fs.promises.access(condaMetaPath);
                throw new Error(`ALREADY_EXISTS: Environment '${name}' already exists at ${prefix}`);
            } catch (error) {
                const errMsg = String((error as Error)?.message || error);
                if (errMsg.includes('ALREADY_EXISTS')) {
                    throw error;
                }
                // Directory doesn't exist — safe to create
            }

            return { cwd: homeDir, command, expectedPythonPath };
        }

        if (type === 'venv') {
            const pythonCmd = pythonSpecifier || 'python3';
            const command = `"${pythonCmd}" -m venv "${name}"`;
            const expectedPythonPath = path.join(workspaceRoot, name, isWindows ? 'Scripts\\python.exe' : 'bin/python');

            // Check if venv already exists
            try {
                await fs.promises.access(expectedPythonPath);
                throw new Error(`ALREADY_EXISTS: Virtualenv '${name}' already exists in workspace`);
            } catch (error) {
                const errMsg = String((error as Error)?.message || error);
                if (errMsg.includes('ALREADY_EXISTS')) {
                    throw error;
                }
                // Venv doesn't exist — safe to create
            }

            return { cwd: workspaceRoot, command, expectedPythonPath };
        }

        throw new Error(`Unknown environment type: ${type}`);
    }

    /**
     * Resolve the best available conda or mamba command on the system.
     * @returns Promise resolving to the command path and type, or undefined if none found
     * @see {@link CondaResolver.getBestCommand}
     */
    async getCondaCommand(): Promise<{ cmd: string; type: 'conda' | 'mamba' } | undefined> {
        return this.condaProvider.getResolver().getBestCommand();
    }

    /**
     * Delete a user-created environment (conda prefix or venv directory).
     * System and provider-managed environments cannot be deleted.
     * @param env - The environment to delete
     * @returns Promise resolving to success status and optional error message
     * @see {@link isUserCreatedEnv}
     */
    async deleteEnvironment(env: NukeEnvironment): Promise<{ success: boolean; error?: string }> {
        if (!this.isUserCreatedEnv(env)) {
            return { success: false, error: 'Only user-created environments can be deleted.' };
        }

        try {
            if (env.type === 'conda') {
                const best = await this.condaProvider.getResolver().getBestCommand();
                if (!best) {
                    return { success: false, error: 'No conda or mamba installation found.' };
                }
                const { execSync } = await import('child_process');
                execSync(`"${best.cmd}" env remove --prefix "${env.envPath}" -y`, {
                    encoding: 'utf-8',
                    timeout: 120000
                });
            } else if (env.type === 'venv' || env.type === 'virtualenv') {
                if (!env.envPath) {
                    return { success: false, error: 'No environment path available.' };
                }
                const fs = await import('fs');
                await fs.promises.rm(env.envPath, { recursive: true, force: true });
            } else {
                return { success: false, error: `Cannot delete ${env.type} environments.` };
            }

            this.clearCache();
            return { success: true };
        } catch (error) {
            return { success: false, error: String(error) };
        }
    }

    /**
     * Determine whether an environment is considered user-managed and therefore deletable.
     *
     * NukeIDE-created conda envs under `~/.nuke-ide/envs/` and all venvs/virtualenvs
     * are treated as user-created.
     * @param env - The environment to evaluate
     * @returns True if the environment can be deleted by the user
     */
    private isUserCreatedEnv(env: NukeEnvironment): boolean {
        if (!env.envPath) {
            return false;
        }
        const os = require('os');
        const path = require('path');
        const homeDir = os.homedir();

        // Conda envs created by NukeIDE are in ~/.nuke-ide/envs/
        if (env.type === 'conda' && env.envPath.startsWith(path.join(homeDir, '.nuke-ide', 'envs'))) {
            return true;
        }

        // All venvs/virtualenvs are considered user-managed
        if (env.type === 'venv' || env.type === 'virtualenv') {
            return true;
        }

        return false;
    }

    /**
     * Create a new Python environment of the specified type.
     *
     * Supports `conda` (creates under `~/.nuke-ide/envs/`) and `venv`
     * (creates in the workspace).
     *
     * @param options - Options describing the desired environment type, name, and Python version
     * @returns Promise resolving to a {@link CreateEnvironmentResult}
     */
    async createEnvironment(options: CreateEnvironmentOptions): Promise<CreateEnvironmentResult> {
        const { type, name, pythonSpecifier, cwd: explicitCwd } = options;
        let output = '';

        if (type === 'conda') {
            const best = await this.condaProvider.getResolver().getBestCommand();
            if (!best) {
                return { success: false, error: 'No conda or mamba installation found' };
            }

            const os = await import('os');
            const path = await import('path');
            const isWindows = process.platform === 'win32';
            const prefix = path.join(os.homedir(), '.nuke-ide', 'envs', name);

            try {
                const { execSync } = await import('child_process');
                const pythonArg = pythonSpecifier ? `python=${pythonSpecifier}` : 'python';
                const args = ['create', '--prefix', prefix, pythonArg, '-y'];
                const result = execSync(`"${best.cmd}" ${args.join(' ')}`, {
                    encoding: 'utf-8',
                    timeout: 300000,
                    stdio: ['pipe', 'pipe', 'pipe']
                });
                output += result;
            } catch (error) {
                return { success: false, error: `Failed to create conda env: ${error}`, output };
            }

            const pythonPath = path.join(prefix, isWindows ? 'python.exe' : 'bin/python');
            try {
                const fs = await import('fs');
                await fs.promises.access(pythonPath);
                const env = await getPythonInfo(pythonPath, 'conda');
                if (env) {
                    env.name = name;
                    this.clearCache();
                    return { success: true, environment: env, output };
                }
            } catch {
                return { success: false, error: 'Conda env created but Python not found in it', output };
            }
        }

        if (type === 'venv') {
            const path = await import('path');
            const workspaceRoot = explicitCwd || process.cwd();
            const venvPath = path.join(workspaceRoot, name);
            const pythonCmd = pythonSpecifier || 'python3';

            try {
                const { execSync } = await import('child_process');
                const result = execSync(`"${pythonCmd}" -m venv "${venvPath}"`, {
                    encoding: 'utf-8',
                    timeout: 120000,
                    stdio: ['pipe', 'pipe', 'pipe']
                });
                output += result;
            } catch (error) {
                return { success: false, error: `Failed to create venv: ${error}`, output };
            }

            const isWindows = process.platform === 'win32';
            const pythonPath = path.join(venvPath, isWindows ? 'Scripts\\python.exe' : 'bin/python');
            try {
                const fs = await import('fs');
                await fs.promises.access(pythonPath);
                const env = await getPythonInfo(pythonPath, 'venv');
                if (env) {
                    env.name = `${name} (workspace)`;
                    this.clearCache();
                    return { success: true, environment: env, output };
                }
            } catch {
                return { success: false, error: 'Venv created but Python not found in it', output };
            }
        }

        return { success: false, error: `Unknown environment type: ${type}` };
    }

    /**
     * Compare two semantic version strings numerically.
     * @param v1 - First version string
     * @param v2 - Second version string
     * @returns Negative if v1 < v2, positive if v1 > v2, zero if equal
     */
    private compareVersions(v1: string, v2: string): number {
        const parts1 = v1.split('.').map(Number);
        const parts2 = v2.split('.').map(Number);

        for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
            const p1 = parts1[i] || 0;
            const p2 = parts2[i] || 0;

            if (p1 < p2) return -1;
            if (p1 > p2) return 1;
        }

        return 0;
    }
}
