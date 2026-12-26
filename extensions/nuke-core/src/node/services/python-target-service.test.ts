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
 * Tests for {@link PythonTargetService}: configured target listing, exact
 * revision resolution, readiness states, in-flight probe coalescing and
 * target-scoped install previews.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type {
    DependencyCheckResult,
    DependencyInstallCommand,
    NukeEnvironment,
    PackageDependency,
    PythonConfig
} from '../../common/nuke-core-protocol';
import type { NotebookReadinessRequest } from '../../common/python-target-protocol';
import { computePythonTargetId } from './python-target-resolver';
import { PythonTargetService } from './python-target-service';

function makeVenv(root: string, name: string, version = '3.12.0'): { envPath: string; pythonPath: string } {
    const envPath = path.join(root, name);
    const binDir = path.join(envPath, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const pythonPath = path.join(binDir, 'python');
    fs.writeFileSync(pythonPath, '#!/bin/sh\necho python\n');
    fs.writeFileSync(path.join(envPath, 'pyvenv.cfg'), `home = /usr/bin\nversion = ${version}\n`);
    return { envPath, pythonPath };
}

function makeConda(root: string, name: string, version = '3.12.0'): { envPath: string; pythonPath: string } {
    const envPath = path.join(root, name);
    const binDir = path.join(envPath, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(path.join(envPath, 'conda-meta'), { recursive: true });
    const pythonPath = path.join(binDir, 'python');
    fs.writeFileSync(pythonPath, '#!/bin/sh\necho python\n');
    fs.writeFileSync(path.join(envPath, 'conda-meta', 'history'), '==> 2026-01-01 <==\n');
    return { envPath, pythonPath };
}

function envFor(prefix: { envPath: string; pythonPath: string }, overrides: Partial<NukeEnvironment> = {}): NukeEnvironment {
    return {
        name: overrides.name ?? path.basename(prefix.envPath),
        pythonPath: prefix.pythonPath,
        type: 'venv',
        version: '3.12.0',
        envPath: prefix.envPath,
        ...overrides
    };
}

const cleanCheck: DependencyCheckResult = {
    available: true,
    missing: [],
    versionMismatches: [],
    versionWarnings: [],
    versions: {}
};

function createService(
    environments: NukeEnvironment[],
    selected: NukeEnvironment | undefined,
    config: PythonConfig = {},
    checkResult: DependencyCheckResult = cleanCheck
): {
    service: PythonTargetService;
    environmentService: {
        listEnvironments: ReturnType<typeof vi.fn>;
        getConfig: ReturnType<typeof vi.fn>;
        checkPackages: ReturnType<typeof vi.fn>;
    };
    packageService: { prepareDependencyInstallCommands: ReturnType<typeof vi.fn> };
} {
    const environmentService = {
        listEnvironments: vi.fn(async () => ({ environments, selected })),
        getConfig: vi.fn(() => config),
        checkPackages: vi.fn(async () => checkResult)
    };
    const packageService = {
        prepareDependencyInstallCommands: vi.fn(async (): Promise<DependencyInstallCommand[]> => [])
    };
    const service = new PythonTargetService();
    (service as unknown as { environmentService: unknown }).environmentService = environmentService;
    (service as unknown as { packageService: unknown }).packageService = packageService;
    return { service, environmentService, packageService };
}

describe('PythonTargetService', () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-target-service-'));
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('lists configured environments even when discovery omits them', async () => {
        const venv = makeVenv(tmpDir, 'configured');
        const { service, environmentService } = createService([], undefined, { pythonPath: venv.pythonPath });
        const listed = await service.listTargets({ searchWorkspace: true });
        expect(environmentService.listEnvironments).toHaveBeenCalledWith(true);
        expect(listed.targets).toHaveLength(1);
        expect(listed.targets[0].kind).toBe('venv');
        expect(listed.targets[0].revision).not.toBe('missing');
        expect(listed.selectedTargetId).toBe(listed.targets[0].id);
    });

    it('selects a configured conda environment by name', async () => {
        const first = makeConda(tmpDir, 'first');
        const second = makeConda(tmpDir, 'second');
        const firstEnv = envFor(first, { name: 'first', type: 'conda' });
        const secondEnv = envFor(second, { name: 'second', type: 'conda' });
        const { service } = createService([firstEnv, secondEnv], firstEnv, { condaEnv: 'second' });
        const listed = await service.listTargets();
        const expected = computePythonTargetId('conda', second.pythonPath, second.envPath);
        expect(listed.selectedTargetId).toBe(expected);
    });

    it('returns warnings instead of throwing when discovery fails', async () => {
        const { service, environmentService } = createService([], undefined);
        environmentService.listEnvironments.mockRejectedValueOnce(new Error('boom'));
        const listed = await service.listTargets();
        expect(listed.targets).toEqual([]);
        expect(listed.warnings?.length).toBe(1);
    });

    it('resolves exact revisions, reports stale targets and builds launch records', async () => {
        const venv = makeVenv(tmpDir, 'exact');
        const env = envFor(venv);
        const { service } = createService([env], env);
        const listed = await service.listTargets();
        const target = listed.targets[0];

        const previousTheia = process.env.THEIA_TEST_SECRET;
        const previousOpenmc = process.env.OPENMC_CROSS_SECTIONS;
        process.env.THEIA_TEST_SECRET = 'must-not-leak';
        process.env.OPENMC_CROSS_SECTIONS = '/data/cross.xml';
        try {
            const resolved = await service.resolveExactTarget(target.id, target.revision);
            expect(resolved.error).toBeUndefined();
            expect(resolved.target?.id).toBe(target.id);
            expect(resolved.launch).toMatchObject({
                targetId: target.id,
                revision: target.revision,
                executable: venv.pythonPath,
                kind: 'venv',
                envPath: venv.envPath,
                prefix: venv.envPath,
                cwdPolicy: 'document'
            });
            expect(resolved.launch?.environment.VIRTUAL_ENV).toBe(venv.envPath);
            expect(resolved.launch?.environment.OPENMC_CROSS_SECTIONS).toBe('/data/cross.xml');
            expect(resolved.launch?.environment).not.toHaveProperty('THEIA_TEST_SECRET');

            fs.writeFileSync(path.join(venv.envPath, 'pyvenv.cfg'), 'home = /usr/bin\nversion = 3.13.0\n');
            const stale = await service.resolveExactTarget(target.id, target.revision);
            expect(stale.error).toBe('staleTarget');
            expect(stale.launch).toBeUndefined();
            expect(stale.target?.revision).not.toBe(target.revision);

            const current = await service.resolveTarget(target.id);
            expect(current.error).toBeUndefined();
            expect(current.target?.revision).toBe(stale.target?.revision);
            expect(await service.resolveExactTarget(target.id, current.target!.revision)).toMatchObject({
                launch: { revision: current.target!.revision }
            });

            const missingTarget = await service.resolveTarget('unknown-target');
            expect(missingTarget.error).toBe('unavailableTarget');
            expect(missingTarget.message).toBeTruthy();
        } finally {
            if (previousTheia === undefined) {
                delete process.env.THEIA_TEST_SECRET;
            } else {
                process.env.THEIA_TEST_SECRET = previousTheia;
            }
            if (previousOpenmc === undefined) {
                delete process.env.OPENMC_CROSS_SECTIONS;
            } else {
                process.env.OPENMC_CROSS_SECTIONS = previousOpenmc;
            }
        }
    });

    it('maps readiness to ready, needsInstall, unsupported and unavailable states', async () => {
        const venv = makeVenv(tmpDir, 'ready');
        const env = envFor(venv);
        const packages: PackageDependency[] = [
            { name: 'openmc', minVersion: '0.14' },
            { name: 'numpy', minVersion: '1.20' }
        ];
        const warnings = [{ name: 'numpy', found: '3.0.0', supported: '<3.0' }];
        const { service, environmentService } = createService([env], env, {}, { ...cleanCheck, versionWarnings: warnings });

        const listed = await service.listTargets();
        const target = listed.targets[0];
        const request: NotebookReadinessRequest = { targetId: target.id, revision: target.revision, packages };
        const ready = await service.probeReadiness(request);
        expect(ready.state).toBe('ready');
        expect(ready.target?.id).toBe(target.id);
        expect(ready.missingPackages).toEqual([]);
        expect(ready.versionMismatches).toEqual([]);
        expect(ready.versionWarnings).toEqual(warnings);
        expect(ready.message).toBeUndefined();
        expect(environmentService.checkPackages).toHaveBeenCalledWith(packages, venv.pythonPath);

        environmentService.checkPackages.mockResolvedValueOnce({
            available: false,
            missing: ['openmc'],
            versionMismatches: [{ name: 'numpy', found: '1.0.0', required: '>=1.20' }],
            versionWarnings: [],
            versions: {}
        });
        const needsInstall = await service.probeReadiness(request);
        expect(needsInstall.state).toBe('needsInstall');
        expect(needsInstall.missingPackages).toEqual(['openmc']);
        expect(needsInstall.versionMismatches).toEqual([{ name: 'numpy', found: '1.0.0', required: '>=1.20' }]);
        expect(needsInstall.message).toContain('openmc');
        expect(needsInstall.message).toContain('numpy');

        const oldVenv = makeVenv(tmpDir, 'old');
        const oldEnv = envFor(oldVenv, { version: '3.8.10' });
        const oldService = createService([oldEnv], oldEnv).service;
        const oldListed = await oldService.listTargets();
        const oldTarget = oldListed.targets[0];
        const oldResult = await oldService.probeReadiness({
            targetId: oldTarget.id,
            revision: oldTarget.revision,
            packages: [{ name: 'openmc' }]
        });
        expect(oldResult.state).toBe('unsupported');
        expect(oldResult.message).toContain('3.9');
        expect(oldResult.target?.id).toBe(oldTarget.id);
        const oldEnvironmentService = (oldService as unknown as { environmentService: { checkPackages: ReturnType<typeof vi.fn> } })
            .environmentService;
        expect(oldEnvironmentService.checkPackages).not.toHaveBeenCalled();

        const unknown = await service.probeReadiness({ targetId: 'missing-target', revision: 'x', packages: [] });
        expect(unknown.state).toBe('unavailable');
        expect(unknown.target).toBeUndefined();
        expect(unknown.message).toBeTruthy();

        environmentService.checkPackages.mockRejectedValueOnce(new Error('probe failed'));
        const failedCheck = await service.probeReadiness(request);
        expect(failedCheck.state).toBe('unavailable');
        expect(failedCheck.target?.id).toBe(target.id);

        fs.writeFileSync(path.join(venv.envPath, 'pyvenv.cfg'), 'home = /usr/bin\nversion = 3.12.1\n');
        const stale = await service.probeReadiness(request);
        expect(stale.state).toBe('unavailable');
        expect(stale.target?.revision).not.toBe(target.revision);
        expect(stale.message).toBeTruthy();
    });

    it('coalesces concurrent identical probes and discards completed results after invalidate', async () => {
        const venv = makeVenv(tmpDir, 'coalesce');
        const env = envFor(venv);
        const { service, environmentService } = createService([env], env);
        const listed = await service.listTargets();
        const target = listed.targets[0];
        const request: NotebookReadinessRequest = { targetId: target.id, revision: target.revision, packages: [{ name: 'openmc' }] };

        let resolveFirst!: (result: DependencyCheckResult) => void;
        const firstCheck = new Promise<DependencyCheckResult>((resolve) => {
            resolveFirst = resolve;
        });
        environmentService.checkPackages.mockImplementationOnce(() => firstCheck);
        const needsInstall: DependencyCheckResult = {
            available: false,
            missing: ['openmc'],
            versionMismatches: [],
            versionWarnings: [],
            versions: {}
        };

        const probeA = service.probeReadiness(request);
        const probeB = service.probeReadiness(request);
        await vi.waitFor(() => expect(environmentService.checkPackages).toHaveBeenCalledTimes(1));
        resolveFirst(needsInstall);
        const [first, second] = await Promise.all([probeA, probeB]);
        expect(first).toBe(second);
        expect(first.state).toBe('needsInstall');

        environmentService.checkPackages.mockResolvedValueOnce(cleanCheck);
        const fresh = await service.probeReadiness(request);
        expect(environmentService.checkPackages).toHaveBeenCalledTimes(2);
        expect(fresh.state).toBe('ready');

        const otherPackages: NotebookReadinessRequest = { ...request, packages: [{ name: 'numpy' }] };
        environmentService.checkPackages.mockResolvedValue(cleanCheck);
        await Promise.all([service.probeReadiness(otherPackages), service.probeReadiness(otherPackages)]);
        expect(environmentService.checkPackages).toHaveBeenCalledTimes(3);

        let resolveOld!: (result: DependencyCheckResult) => void;
        let resolveNew!: (result: DependencyCheckResult) => void;
        const oldCheck = new Promise<DependencyCheckResult>((resolve) => {
            resolveOld = resolve;
        });
        const newCheck = new Promise<DependencyCheckResult>((resolve) => {
            resolveNew = resolve;
        });
        environmentService.checkPackages.mockImplementationOnce(() => oldCheck).mockImplementationOnce(() => newCheck);
        const staleProbe = service.probeReadiness(request);
        await vi.waitFor(() => expect(environmentService.checkPackages).toHaveBeenCalledTimes(4));
        service.invalidate();
        const newerProbe = service.probeReadiness(request);
        await vi.waitFor(() => expect(environmentService.checkPackages).toHaveBeenCalledTimes(5));
        resolveOld(needsInstall);
        resolveNew(cleanCheck);
        const [oldResult, newResult] = await Promise.all([staleProbe, newerProbe]);
        expect(oldResult.state).toBe('needsInstall');
        expect(newResult.state).toBe('ready');

        environmentService.checkPackages.mockResolvedValueOnce(cleanCheck);
        await service.probeReadiness(request);
        expect(environmentService.checkPackages).toHaveBeenCalledTimes(6);
    });

    it('prepares target-scoped install commands for the exact requested interpreter only', async () => {
        const venvA = makeVenv(tmpDir, 'target-a');
        const venvB = makeVenv(tmpDir, 'target-b');
        const envA = envFor(venvA, { name: 'target-a' });
        const envB = envFor(venvB, { name: 'target-b' });
        const { service, environmentService, packageService } = createService([envA, envB], envA);
        const listed = await service.listTargets();
        const targetA = listed.targets.find((target) => target.displayName === 'target-a')!;
        const packages: PackageDependency[] = [
            { name: 'openmc', minVersion: '0.14', pipSpec: 'openmc' },
            { name: 'numpy', minVersion: '1.20' },
            { name: 'tool', required: true }
        ];
        environmentService.checkPackages.mockResolvedValueOnce({
            available: false,
            missing: ['openmc'],
            versionMismatches: [{ name: 'numpy', found: '1.0.0', required: '>=1.20' }],
            versionWarnings: [],
            versions: { tool: '1.0.0' }
        });
        const commands: DependencyInstallCommand[] = [
            {
                label: 'Install (pip): openmc numpy',
                command: `"${venvA.pythonPath}" -m pip install openmc numpy`,
                cwd: tmpDir
            }
        ];
        packageService.prepareDependencyInstallCommands.mockResolvedValueOnce(commands);

        const plan = await service.prepareTargetedInstall({
            targetId: targetA.id,
            revision: targetA.revision,
            packages
        });

        expect(environmentService.checkPackages).toHaveBeenCalledWith(packages, venvA.pythonPath);
        expect(packageService.prepareDependencyInstallCommands).toHaveBeenCalledWith([packages[0], packages[1]], venvA.pythonPath);
        expect(packageService.prepareDependencyInstallCommands.mock.calls[0][1]).not.toBe(venvB.pythonPath);
        expect(plan.targetId).toBe(targetA.id);
        expect(plan.revision).toBe(targetA.revision);
        expect(plan.commands).toEqual(commands);
        expect(plan.missingPackages).toEqual(['openmc', 'numpy']);
        expect(plan.skipped).toEqual([]);
        expect(plan.error).toBeUndefined();
    });

    it('reports skipped condaOnly entries in non-conda targets and errors when no command can be prepared', async () => {
        const venv = makeVenv(tmpDir, 'non-conda');
        const env = envFor(venv);
        const { service, environmentService, packageService } = createService([env], env);
        const listed = await service.listTargets();
        const target = listed.targets[0];
        const mpi4py: PackageDependency = { name: 'mpi4py', condaOnly: true };
        environmentService.checkPackages.mockResolvedValueOnce({
            available: false,
            missing: ['mpi4py'],
            versionMismatches: [],
            versionWarnings: [],
            versions: {}
        });
        packageService.prepareDependencyInstallCommands.mockResolvedValueOnce([]);

        const plan = await service.prepareTargetedInstall({
            targetId: target.id,
            revision: target.revision,
            packages: [mpi4py]
        });
        expect(packageService.prepareDependencyInstallCommands).toHaveBeenCalledWith([mpi4py], venv.pythonPath);
        expect(plan.missingPackages).toEqual(['mpi4py']);
        expect(plan.skipped).toEqual([mpi4py]);
        expect(plan.commands).toEqual([]);
        expect(plan.error).toBeTruthy();

        const condaPrefix = makeConda(tmpDir, 'conda-target');
        const condaEnv = envFor(condaPrefix, { name: 'conda-target', type: 'conda' });
        const condaService = createService([condaEnv], condaEnv).service;
        const condaListed = await condaService.listTargets();
        const condaTarget = condaListed.targets[0];
        const condaEnvironmentService = (condaService as unknown as { environmentService: { checkPackages: ReturnType<typeof vi.fn> } })
            .environmentService;
        const condaPackageService = (
            condaService as unknown as { packageService: { prepareDependencyInstallCommands: ReturnType<typeof vi.fn> } }
        ).packageService;
        condaEnvironmentService.checkPackages.mockResolvedValueOnce({
            available: false,
            missing: ['mpi4py'],
            versionMismatches: [],
            versionWarnings: [],
            versions: {}
        });
        condaPackageService.prepareDependencyInstallCommands.mockResolvedValueOnce([
            { label: 'Install (conda): mpi4py', command: 'mamba install -y mpi4py', cwd: tmpDir }
        ]);
        const condaPlan = await condaService.prepareTargetedInstall({
            targetId: condaTarget.id,
            revision: condaTarget.revision,
            packages: [mpi4py]
        });
        expect(condaPackageService.prepareDependencyInstallCommands).toHaveBeenCalledWith([mpi4py], condaPrefix.pythonPath);
        expect(condaPlan.skipped).toEqual([]);
        expect(condaPlan.commands).toHaveLength(1);
        expect(condaPlan.error).toBeUndefined();
    });

    it('returns structured install plans for clean, stale and failing targets without throwing', async () => {
        const venv = makeVenv(tmpDir, 'plans');
        const env = envFor(venv);
        const { service, environmentService, packageService } = createService([env], env);
        const listed = await service.listTargets();
        const target = listed.targets[0];
        const packages: PackageDependency[] = [{ name: 'openmc' }];

        const cleanPlan = await service.prepareTargetedInstall({ targetId: target.id, revision: target.revision, packages });
        expect(cleanPlan).toEqual({
            targetId: target.id,
            revision: target.revision,
            commands: [],
            missingPackages: [],
            skipped: []
        });
        expect(packageService.prepareDependencyInstallCommands).not.toHaveBeenCalled();

        const stalePlan = await service.prepareTargetedInstall({ targetId: target.id, revision: 'old-revision', packages });
        expect(stalePlan.error).toBeTruthy();
        expect(stalePlan.commands).toEqual([]);
        expect(stalePlan.missingPackages).toEqual([]);
        expect(environmentService.checkPackages).toHaveBeenCalledTimes(1);
        expect(packageService.prepareDependencyInstallCommands).not.toHaveBeenCalled();

        const missingPlan = await service.prepareTargetedInstall({ targetId: 'unknown', revision: 'x', packages });
        expect(missingPlan.error).toBeTruthy();
        expect(missingPlan.commands).toEqual([]);

        environmentService.checkPackages.mockResolvedValueOnce({
            available: false,
            missing: ['openmc'],
            versionMismatches: [],
            versionWarnings: [],
            versions: {}
        });
        packageService.prepareDependencyInstallCommands.mockRejectedValueOnce(new Error('preview failed'));
        const failedPlan = await service.prepareTargetedInstall({ targetId: target.id, revision: target.revision, packages });
        expect(failedPlan.error).toBeTruthy();
        expect(failedPlan.missingPackages).toEqual(['openmc']);
        expect(failedPlan.commands).toEqual([]);
    });
});
