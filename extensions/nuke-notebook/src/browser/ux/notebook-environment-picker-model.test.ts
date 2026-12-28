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
import type { NotebookReadiness, PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import {
    ENVIRONMENT_PICKER_PLACEHOLDER,
    applyPickerProbeUpdate,
    buildEnvironmentPickerItems,
    buildEnvironmentPickerModel,
    createPickerInstance,
    formatPickerReadinessText,
    isPickerProbeApplicable,
    isSamePickerInstance,
    resolvePickerReadinessState,
    updateEnvironmentPickerModel
} from './notebook-environment-picker-model';
import type { EnvironmentPickerProbeUpdate, PickerReadinessRow } from './notebook-environment-picker-model';

const TARGET_WORKSPACE: PythonTargetRef = {
    id: 'conda:workspace',
    kind: 'conda',
    displayName: 'workspace',
    displayPath: '/opt/conda/envs/workspace/bin/python',
    pythonVersion: '3.13.1',
    revision: 'rev-w'
};

const TARGET_PREVIOUS: PythonTargetRef = {
    id: 'venv:project',
    kind: 'venv',
    displayName: 'project',
    displayPath: '/workspace/.venv/bin/python',
    pythonVersion: '3.12.4',
    revision: 'rev-p'
};

const TARGET_DUP_A: PythonTargetRef = {
    id: 'conda:a',
    kind: 'conda',
    displayName: 'same-name',
    displayPath: '/opt/envs/a/bin/python',
    pythonVersion: '3.11.8',
    revision: 'rev-a'
};

const TARGET_DUP_B: PythonTargetRef = {
    id: 'venv:b',
    kind: 'venv',
    displayName: 'same-name',
    displayPath: '/workspace/.venv/b/bin/python',
    pythonVersion: '3.10.14',
    revision: 'rev-b'
};

const TARGET_SYSTEM: PythonTargetRef = {
    id: 'system:python',
    kind: 'system',
    displayName: 'System Python',
    pythonVersion: '3.9.18',
    revision: 'rev-s'
};

function readiness(target: PythonTargetRef, state: NotebookReadiness['state'], message?: string): NotebookReadiness {
    return {
        targetId: target.id,
        revision: target.revision,
        state,
        target,
        missingPackages: state === 'needsInstall' ? ['ipykernel'] : [],
        versionMismatches: [],
        ...(message ? { message } : {})
    };
}

function rows(): PickerReadinessRow[] {
    return [
        { target: TARGET_DUP_B, readiness: readiness(TARGET_DUP_B, 'ready') },
        { target: TARGET_PREVIOUS, readiness: readiness(TARGET_PREVIOUS, 'needsInstall', 'Missing packages: ipykernel.') },
        { target: TARGET_SYSTEM, readiness: readiness(TARGET_SYSTEM, 'unsupported', 'Python 3.8 is not supported.') },
        { target: TARGET_WORKSPACE, selected: true, readiness: readiness(TARGET_WORKSPACE, 'ready') },
        { target: TARGET_DUP_A, readiness: readiness(TARGET_DUP_A, 'unavailable', 'Python target is unavailable.') }
    ];
}

describe('notebook-environment-picker-model', () => {
    it('deduplicates by target id and orders workspace, previous, then stable remaining rows', () => {
        const duplicateWorkspace: PickerReadinessRow = {
            target: { ...TARGET_WORKSPACE, revision: 'rev-w' },
            readiness: readiness(TARGET_WORKSPACE, 'ready')
        };
        const model = buildEnvironmentPickerModel({
            rows: [...rows(), duplicateWorkspace, duplicateWorkspace],
            workspaceTargetId: TARGET_WORKSPACE.id,
            previousTargetId: TARGET_PREVIOUS.id,
            currentTargetId: TARGET_PREVIOUS.id,
            notebook: { uri: 'file:///workspace/demo.ipynb', name: 'demo.ipynb' }
        });

        expect(model.rows.map((row) => row.id)).toEqual([
            TARGET_WORKSPACE.id,
            TARGET_PREVIOUS.id,
            TARGET_DUP_A.id,
            TARGET_SYSTEM.id,
            TARGET_DUP_B.id
        ]);
        expect(new Set(model.rows.map((row) => row.id)).size).toBe(model.rows.length);
        expect(model.rows[0].isWorkspace).toBe(true);
        expect(model.rows[1].isPrevious).toBe(true);
        expect(model.rows[1].isCurrent).toBe(true);
        expect(model.rows[1].detail).not.toContain('Previous notebook choice');
        expect(model.activeTargetId).toBe(TARGET_PREVIOUS.id);
        expect(model.workspaceTargetId).toBe(TARGET_WORKSPACE.id);
        expect(model.previousTargetId).toBe(TARGET_PREVIOUS.id);
        expect(ENVIRONMENT_PICKER_PLACEHOLDER).toBe('Select Python environment for this notebook');
    });

    it('shows display name, version, provider, location, readiness text and missing packages', () => {
        const model = buildEnvironmentPickerModel({
            rows: rows(),
            workspaceTargetId: TARGET_WORKSPACE.id,
            previousTargetId: TARGET_PREVIOUS.id
        });
        const workspace = model.rows.find((row) => row.id === TARGET_WORKSPACE.id)!;
        expect(workspace.label).toBe('workspace');
        expect(workspace.pythonVersion).toBe('Python 3.13.1');
        expect(workspace.provider).toBe('Conda');
        expect(workspace.path).toBe('/opt/conda/envs/workspace/bin/python');
        expect(workspace.description).toContain('Python 3.13.1');
        expect(workspace.description).toContain('Conda');
        expect(workspace.description).toContain('Notebook ready');
        expect(workspace.description).not.toContain('/opt/conda/envs/workspace');
        expect(workspace.detail).toContain('/opt/conda/envs/workspace/bin/python');
        expect(workspace.detail).toContain('Workspace environment');
        expect(workspace.section).toBe('workspace');

        const duplicateA = model.rows.find((row) => row.id === TARGET_DUP_A.id)!;
        const duplicateB = model.rows.find((row) => row.id === TARGET_DUP_B.id)!;
        expect(duplicateA.path).toBe('/opt/envs/a/bin/python');
        expect(duplicateB.path).toBe('/workspace/.venv/b/bin/python');
        expect(duplicateA.detail).toContain('/opt/envs/a/bin/python');
        expect(duplicateB.detail).toContain('/workspace/.venv/b/bin/python');
        expect(duplicateA.section).toBe('other');

        const previous = model.rows.find((row) => row.id === TARGET_PREVIOUS.id)!;
        expect(previous.readinessText).toBe('Install notebook support');
        expect(previous.detail).toContain('Missing packages: ipykernel');
        expect(previous.detail.match(/Missing packages:/g)).toHaveLength(1);
        expect(model.rows.find((row) => row.id === TARGET_SYSTEM.id)?.readinessText).toBe('Unsupported version (<3.9)');
        expect(duplicateA.readinessText).toBe('Unavailable — Python target is unavailable.');
        expect(duplicateA.readinessDetail).toBe('Python target is unavailable.');
        expect(previous.needsInstall).toBe(true);
    });

    it('treats missing or stale-revision readiness as Checking and explains unavailable without a reason', () => {
        const pendingTarget: PythonTargetRef = { ...TARGET_SYSTEM, id: 'system:pending', revision: 'rev-pending' };
        const stale: NotebookReadiness = { ...readiness(TARGET_SYSTEM, 'ready'), revision: 'old-rev' };
        const model = buildEnvironmentPickerModel({
            rows: [
                { target: pendingTarget, readiness: stale },
                { target: TARGET_SYSTEM, readiness: readiness(TARGET_SYSTEM, 'unavailable') }
            ]
        });
        expect(resolvePickerReadinessState(pendingTarget, undefined)).toBe('checking');
        expect(model.rows.find((row) => row.id === pendingTarget.id)?.readinessText).toBe('Checking');
        expect(model.rows.find((row) => row.id === pendingTarget.id)?.description).toContain('Checking');
        expect(model.rows.find((row) => row.id === TARGET_SYSTEM.id)?.readinessText).toBe('Unavailable');
        expect(formatPickerReadinessText('checking')).toBe('Checking');
        expect(formatPickerReadinessText('ready')).toBe('Notebook ready');
        expect(formatPickerReadinessText('needsInstall')).toBe('Install notebook support');
        expect(formatPickerReadinessText('unsupported')).toBe('Unsupported version (<3.9)');
        expect(formatPickerReadinessText('unavailable', readiness(TARGET_SYSTEM, 'unavailable', 'gone'))).toBe('Unavailable — gone');
    });

    it('keeps keyboard focus on the same target id when rows update and refreshes picker instances', () => {
        const first = buildEnvironmentPickerModel({
            rows: rows(),
            workspaceTargetId: TARGET_WORKSPACE.id,
            activeTargetId: TARGET_DUP_B.id
        });
        expect(first.activeTargetId).toBe(TARGET_DUP_B.id);
        const reorderedRows = [...rows()].reverse();
        const updated = updateEnvironmentPickerModel(first, {
            rows: reorderedRows,
            workspaceTargetId: TARGET_WORKSPACE.id,
            previousTargetId: TARGET_PREVIOUS.id
        });
        expect(updated.activeTargetId).toBe(TARGET_DUP_B.id);
        expect(updated.instance).toBe(first.instance);

        const refreshed = updateEnvironmentPickerModel(updated, {
            rows: rows().filter((row) => row.target.id !== TARGET_DUP_B.id),
            workspaceTargetId: TARGET_WORKSPACE.id,
            previousTargetId: TARGET_PREVIOUS.id,
            refreshInstance: true
        });
        expect(isSamePickerInstance(refreshed.instance, first.instance)).toBe(false);
        expect(refreshed.activeTargetId).toBe(TARGET_WORKSPACE.id);
    });

    it('applies pending probe updates only when picker instance, target id and revision still match', () => {
        const picker = createPickerInstance('file:///workspace/demo.ipynb');
        const model = buildEnvironmentPickerModel({
            rows: rows(),
            instance: picker,
            workspaceTargetId: TARGET_WORKSPACE.id,
            activeTargetId: TARGET_DUP_A.id,
            previousTargetId: TARGET_PREVIOUS.id
        });
        const update: EnvironmentPickerProbeUpdate = {
            picker,
            targetId: TARGET_DUP_A.id,
            targetRevision: TARGET_DUP_A.revision,
            readiness: readiness(TARGET_DUP_A, 'ready')
        };
        expect(isPickerProbeApplicable(model, picker, update)).toBe(true);
        const applied = applyPickerProbeUpdate(model, picker, update);
        expect(applied).not.toBe(model);
        const row = applied.rows.find((entry) => entry.id === TARGET_DUP_A.id)!;
        expect(row.readinessState).toBe('ready');
        expect(row.readinessText).toBe('Notebook ready');
        expect(row.description).toContain('Notebook ready');
        expect(applied.activeTargetId).toBe(TARGET_DUP_A.id);
        expect(applied.rows.map((entry) => entry.id)).toEqual(model.rows.map((entry) => entry.id));

        const staleInstance = createPickerInstance('file:///workspace/demo.ipynb');
        expect(isSamePickerInstance(picker, staleInstance)).toBe(false);
        expect(isPickerProbeApplicable(applied, staleInstance, update)).toBe(false);
        expect(applyPickerProbeUpdate(applied, staleInstance, update)).toBe(applied);
        expect(
            isPickerProbeApplicable(applied, picker, {
                ...update,
                picker: staleInstance
            })
        ).toBe(false);
        expect(
            isPickerProbeApplicable(applied, picker, {
                ...update,
                targetRevision: 'old-revision'
            })
        ).toBe(false);
        expect(
            isPickerProbeApplicable(applied, picker, {
                ...update,
                readiness: { ...update.readiness, targetId: 'other-target' }
            })
        ).toBe(false);
        expect(
            isPickerProbeApplicable(
                updateEnvironmentPickerModel(model, {
                    rows: rows().filter((entry) => entry.target.id !== TARGET_DUP_A.id),
                    workspaceTargetId: TARGET_WORKSPACE.id,
                    refreshInstance: true
                }),
                picker,
                update
            )
        ).toBe(false);
    });

    it('groups workspace and other environments then Refresh and Create Environment actions', () => {
        const model = buildEnvironmentPickerModel({
            rows: rows(),
            workspaceTargetId: TARGET_WORKSPACE.id
        });
        const items = buildEnvironmentPickerItems(model);
        expect(items.filter((item) => item.kind === 'target')).toHaveLength(model.rows.length);
        expect(items.filter((item) => item.kind === 'separator').map((item) => item.label)).toEqual([
            'Workspace',
            'Other environments',
            ''
        ]);
        expect(items.slice(-2).map((item) => [item.kind, item.label])).toEqual([
            ['refresh', 'Refresh'],
            ['create', 'Create Environment']
        ]);
    });
});
