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

import { describe, expect, it } from 'vitest';
import type { PackageDependency } from 'nuke-core/lib/common/nuke-core-protocol';
import type { NotebookReadiness, PythonTargetRef, TargetedInstallPlan } from 'nuke-core/lib/common/python-target-protocol';
import {
    buildInstallPreviewItems,
    buildInstallPreviewModel,
    buildInstallRequestKey,
    describeInstallManager
} from './notebook-install-preview';

const TARGET: PythonTargetRef = {
    id: 'conda:nuke',
    kind: 'conda',
    displayName: 'nuke',
    displayPath: '/opt/conda/envs/nuke/bin/python',
    pythonVersion: '3.13.1',
    revision: 'rev-1'
};

const PLAN: TargetedInstallPlan = {
    targetId: TARGET.id,
    revision: TARGET.revision,
    missingPackages: ['ipykernel', 'jupyter_client'],
    commands: [
        {
            label: 'Install (conda): ipykernel',
            command: 'mamba install -y ipykernel',
            cwd: '/workspace'
        },
        {
            label: 'Install (pip): jupyter_client',
            command: '/opt/conda/envs/nuke/bin/python -m pip install jupyter-client',
            cwd: '/workspace'
        }
    ],
    skipped: [{ name: 'mpi4py', condaOnly: true } as PackageDependency]
};

const READINESS: NotebookReadiness = {
    targetId: TARGET.id,
    revision: TARGET.revision,
    state: 'needsInstall',
    target: TARGET,
    missingPackages: ['ipykernel', 'jupyter_client'],
    versionMismatches: []
};

describe('notebook-install-preview', () => {
    it('derives the package manager from command labels first, then command shape', () => {
        expect(describeInstallManager({ label: 'Install (conda): mpi4py', command: 'mamba install -y mpi4py' })).toBe('conda');
        expect(
            describeInstallManager({
                label: 'Install (pip): jupyter_client',
                command: '/opt/conda/envs/nuke/bin/python -m pip install jupyter-client'
            })
        ).toBe('pip');
        expect(describeInstallManager({ label: 'Install packages', command: '/opt/miniconda3/bin/python -m pip install x' })).toBe('pip');
        expect(describeInstallManager({ label: 'Install packages', command: 'mamba install -y x' })).toBe('conda');
        expect(describeInstallManager({ label: 'Install packages', command: 'custom-tool install x' })).toBe('other');
    });

    it('builds a bounded confirmation preview with target, packages, skipped entries and commands', () => {
        const preview = buildInstallPreviewModel(TARGET, PLAN, READINESS);
        expect(preview.targetId).toBe(TARGET.id);
        expect(preview.targetRevision).toBe(TARGET.revision);
        expect(preview.targetLabel).toBe('nuke');
        expect(preview.targetPath).toBe('/opt/conda/envs/nuke/bin/python');
        expect(preview.targetDescription).toContain('nuke');
        expect(preview.targetDescription).toContain('Conda');
        expect(preview.targetDescription).toContain('Python 3.13.1');
        expect(preview.targetDescription).toContain('/opt/conda/envs/nuke/bin/python');
        expect(preview.requiredPackages).toEqual(['ipykernel', 'jupyter_client', 'ipython']);
        expect(preview.missingPackages).toEqual(['ipykernel', 'jupyter_client']);
        expect(preview.skippedPackages).toEqual(['mpi4py']);
        expect(preview.commands.map((command) => [command.label, command.manager, command.managerLabel])).toEqual([
            ['Install (conda): ipykernel', 'conda', 'Conda'],
            ['Install (pip): jupyter_client', 'pip', 'pip']
        ]);
        expect(preview.hasCommands).toBe(true);
        expect(preview.requestKey).toBe(buildInstallRequestKey(TARGET, PLAN.commands));
        expect(preview.summary).toContain('Install notebook support for nuke');
        expect(preview.summary).toContain('Missing packages: ipykernel, jupyter_client');

        const items = buildInstallPreviewItems(preview);
        expect(items.map((item) => item.label)).toEqual([
            'Target: nuke',
            'Required packages',
            'Missing packages',
            'Skipped conda-only entries',
            'Command 1: Install (conda): ipykernel',
            'Command 2: Install (pip): jupyter_client'
        ]);
        expect(items[0].description).toContain('/opt/conda/envs/nuke/bin/python');
        expect(items[1].description).toBe('ipykernel, jupyter_client, ipython');
        expect(items[2].description).toBe('ipykernel, jupyter_client');
        expect(items[3].description).toBe('mpi4py');
        expect(items[4].description).toBe('Conda');
        expect(items[5].description).toBe('pip');
    });

    it('changes the request key with target revision or commands and omits skipped row when none', () => {
        const baseKey = buildInstallRequestKey(TARGET, PLAN.commands);
        expect(buildInstallRequestKey({ ...TARGET, revision: 'rev-2' }, PLAN.commands)).not.toBe(baseKey);
        expect(buildInstallRequestKey(TARGET, [PLAN.commands[0]])).not.toBe(baseKey);
        const empty = buildInstallPreviewModel({ ...TARGET, kind: 'venv' }, { ...PLAN, commands: [], skipped: [] });
        expect(empty.hasCommands).toBe(false);
        expect(empty.commands).toEqual([]);
        expect(buildInstallPreviewItems(empty).map((item) => item.kind)).toEqual(['target', 'required', 'missing']);
    });
});
