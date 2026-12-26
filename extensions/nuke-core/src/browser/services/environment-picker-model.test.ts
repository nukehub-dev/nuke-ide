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
import type { NukeEnvironment } from '../../common/nuke-core-protocol';
import type { NotebookReadiness, NotebookTargetState, PythonTargetRef } from '../../common/python-target-protocol';
import {
    NOTEBOOK_READINESS_MAX_REASON_LENGTH,
    buildEnvironmentPickerItems,
    environmentPickerKey,
    formatNotebookReadinessDisplay,
    formatNotebookReadinessText,
    isReadinessForTarget,
    matchEnvironmentTargets,
    type EnvironmentPickerItem
} from './environment-picker-model';

function makeEnvironment(overrides: Partial<NukeEnvironment> = {}): NukeEnvironment {
    return {
        name: 'project',
        pythonPath: '/workspace/.venv/bin/python',
        envPath: '/workspace/.venv',
        type: 'venv',
        version: '3.11',
        ...overrides
    };
}

function makeTarget(overrides: Partial<PythonTargetRef> = {}): PythonTargetRef {
    return {
        id: 'target-1',
        kind: 'venv',
        displayName: 'project',
        revision: 'rev-1',
        pythonVersion: '3.11',
        ...overrides
    };
}

function makeReadiness(state: NotebookTargetState, overrides: Partial<NotebookReadiness> = {}): NotebookReadiness {
    return {
        targetId: 'target-1',
        revision: 'rev-1',
        state,
        missingPackages: [],
        versionMismatches: [],
        ...overrides
    };
}

function isItem(entry: ReturnType<typeof buildEnvironmentPickerItems>[number]): entry is EnvironmentPickerItem {
    return !('type' in entry && entry.type === 'separator');
}

describe('notebook readiness display mapping', () => {
    it('maps checking, ready, needs install, unsupported, and unavailable states', () => {
        expect(formatNotebookReadinessDisplay(undefined)).toEqual({ state: 'checking', label: 'Checking' });
        expect(formatNotebookReadinessDisplay(makeReadiness('ready'))).toEqual({
            state: 'ready',
            label: 'Notebook ready'
        });
        expect(
            formatNotebookReadinessDisplay(
                makeReadiness('needsInstall', {
                    missingPackages: ['ipykernel', 'jupyter_client'],
                    versionMismatches: []
                })
            )
        ).toEqual({
            state: 'needsInstall',
            label: 'Install notebook support',
            reason: 'Missing packages: ipykernel, jupyter_client.'
        });
        expect(
            formatNotebookReadinessDisplay(
                makeReadiness('needsInstall', {
                    versionMismatches: [{ name: 'ipykernel', found: '5.0', required: '>=6.29' }]
                })
            )
        ).toEqual({
            state: 'needsInstall',
            label: 'Install notebook support',
            reason: 'Version requirements not met: ipykernel.'
        });
        expect(
            formatNotebookReadinessDisplay(
                makeReadiness('unsupported', { message: 'Python 3.8 is not supported; Python 3.9 or newer is required.' })
            )
        ).toEqual({
            state: 'unsupported',
            label: 'Unsupported version',
            reason: 'Python 3.8 is not supported; Python 3.9 or newer is required.'
        });
        expect(formatNotebookReadinessDisplay(makeReadiness('unavailable', { message: 'Target disappeared.' }))).toEqual({
            state: 'unavailable',
            label: 'Unavailable',
            reason: 'Target disappeared.'
        });
        expect(formatNotebookReadinessDisplay(makeReadiness('unavailable'))).toEqual({
            state: 'unavailable',
            label: 'Unavailable',
            reason: 'Notebook support could not be checked.'
        });
    });

    it('bounds and sanitizes readiness reasons', () => {
        const display = formatNotebookReadinessDisplay(makeReadiness('unavailable', { message: `line one\nline two ${'x'.repeat(300)}` }));
        expect(display.reason).toBeDefined();
        expect(display.reason!.length).toBeLessThanOrEqual(NOTEBOOK_READINESS_MAX_REASON_LENGTH);
        expect(display.reason).not.toMatch(/[\u0000-\u001f\u007f]/);
        expect(display.reason!.endsWith('...')).toBe(true);
        expect(formatNotebookReadinessText(display)).toBe(`Unavailable — ${display.reason}`);
        expect(formatNotebookReadinessText({ state: 'ready', label: 'Notebook ready' })).toBe('Notebook ready');
    });

    it('matches readiness only for the exact target id and revision', () => {
        const target = makeTarget();
        expect(isReadinessForTarget(makeReadiness('ready'), target)).toBe(true);
        expect(isReadinessForTarget(makeReadiness('ready', { targetId: 'other-target' }), target)).toBe(false);
        expect(isReadinessForTarget(makeReadiness('ready', { revision: 'rev-2' }), target)).toBe(false);
        expect(isReadinessForTarget(undefined, target)).toBe(false);
    });
});

describe('environment target matching', () => {
    it('matches environments by kind and display name and ignores unmatched environments', () => {
        const conda = makeEnvironment({
            name: 'base',
            pythonPath: '/opt/conda/bin/python',
            envPath: '/opt/conda',
            type: 'conda',
            version: '3.12'
        });
        const venv = makeEnvironment();
        const system = makeEnvironment({
            name: 'system',
            pythonPath: '/usr/bin/python3',
            envPath: undefined,
            type: 'system'
        });
        const condaTarget = makeTarget({ id: 'conda-target', kind: 'conda', displayName: 'base' });
        const venvTarget = makeTarget({ id: 'venv-target', kind: 'venv', displayName: 'project' });

        const matched = matchEnvironmentTargets([conda, venv, system], [condaTarget, venvTarget]);

        expect(matched.get(environmentPickerKey(conda))?.id).toBe('conda-target');
        expect(matched.get(environmentPickerKey(venv))?.id).toBe('venv-target');
        expect(matched.has(environmentPickerKey(system))).toBe(false);
    });

    it('disambiguates duplicate names using the backend display path', () => {
        const first = makeEnvironment({ name: 'project', envPath: '/workspace/a', pythonPath: '/workspace/a/bin/python' });
        const second = makeEnvironment({ name: 'project', envPath: '/workspace/b', pythonPath: '/workspace/b/bin/python' });
        const firstTarget = makeTarget({ id: 'a', displayName: 'project', displayPath: '/workspace/a' });
        const secondTarget = makeTarget({ id: 'b', displayName: 'project', displayPath: '/workspace/b' });

        const matched = matchEnvironmentTargets([second, first], [firstTarget, secondTarget]);

        expect(matched.get(environmentPickerKey(first))?.id).toBe('a');
        expect(matched.get(environmentPickerKey(second))?.id).toBe('b');
    });
});

describe('shared environment picker builder', () => {
    it('keeps grouped rows, active marker, and action rows while adding advisory readiness text', () => {
        const conda = makeEnvironment({
            name: 'base',
            pythonPath: '/opt/conda/bin/python',
            envPath: '/opt/conda',
            type: 'conda',
            version: '3.12'
        });
        const venv = makeEnvironment();
        const system = makeEnvironment({
            name: 'system',
            pythonPath: '/usr/bin/python3',
            envPath: undefined,
            type: 'system',
            version: '3.10'
        });
        const readiness = new Map([
            [environmentPickerKey(conda), formatNotebookReadinessDisplay(makeReadiness('ready'))],
            [
                environmentPickerKey(venv),
                formatNotebookReadinessDisplay(
                    makeReadiness('needsInstall', {
                        missingPackages: ['ipykernel'],
                        message: undefined
                    })
                )
            ]
        ]);

        const entries = buildEnvironmentPickerItems([conda, venv, system], {
            current: conda,
            actions: [
                { label: '➕ Create new environment', value: '__create__' },
                { label: '🔄 Refresh environments', value: '__refresh__' }
            ],
            readiness
        });

        const separators = entries.filter((entry) => 'type' in entry && entry.type === 'separator').map((entry) => entry.label);
        expect(separators).toEqual(['Conda Environments', 'Virtual Environments', 'Other', 'Actions']);

        const items = entries.filter(isItem);
        const condaRow = items.find((item) => item.value === conda);
        expect(condaRow).toMatchObject({
            label: '✓ 🐍 base',
            description: '3.12 · Notebook ready',
            detail: '/opt/conda/bin/python'
        });
        const venvRow = items.find((item) => item.value === venv);
        expect(venvRow).toMatchObject({
            label: '📦 project',
            description: '3.11 · Install notebook support — Missing packages: ipykernel.',
            detail: '/workspace/.venv/bin/python'
        });
        const systemRow = items.find((item) => item.value === system);
        expect(systemRow).toMatchObject({
            label: '🐧 system',
            description: '3.10',
            detail: '/usr/bin/python3'
        });
        expect(items.filter((item) => typeof item.value === 'string').map((item) => item.value)).toEqual(['__create__', '__refresh__']);
    });

    it('keeps delete pickers lean without actions or readiness rows', () => {
        const venv = makeEnvironment();

        const entries = buildEnvironmentPickerItems([venv], {
            current: venv,
            includeActions: false
        });

        expect(entries.some((entry) => 'type' in entry && entry.type === 'separator' && entry.label === 'Actions')).toBe(false);
        const venvRow = entries.filter(isItem).find((item) => item.value === venv);
        expect(venvRow?.description).toBe('3.11');
    });

    it('keeps environments visible when readiness is unavailable or missing', () => {
        const venv = makeEnvironment();
        const entries = buildEnvironmentPickerItems([venv], {
            readiness: new Map([
                [environmentPickerKey(venv), formatNotebookReadinessDisplay(makeReadiness('unavailable', { message: 'probe failed' }))]
            ])
        });
        const venvRow = entries.filter(isItem).find((item) => item.value === venv);
        expect(venvRow).toBeDefined();
        expect(venvRow?.value).toEqual(venv);
        expect(venvRow?.description).toBe('3.11 · Unavailable — probe failed');
    });
});
