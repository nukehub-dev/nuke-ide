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

import { describe, expect, it } from 'vitest';
import type { NukeToolchainInstallPlan } from 'nuke-core/lib/common';
import type { FfnEnvironmentStatus, FfnTemplateDescriptor } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMToolchainListResult } from '../../common/openfoam-toolchain';
import { createDefaultOpenFOAMState } from '../../common/openfoam-state-schema';
import { createDefaultOpenFOAMForm } from './openfoam-dashboard-model';
import {
    appendRunHistory,
    buildResultsReport,
    dashboardTab,
    dashboardTabDomId,
    dashboardTabPanelDomId,
    describeCaseSummary,
    environmentChecklist,
    firstUnreadyEnvironmentRow,
    formatRunDuration,
    groupArtifacts,
    needsManagedToolchainInstall,
    nuclearSourceCards,
    OPENFOAM_DASHBOARD_TABS,
    openfoamInstallCommand,
    openfoamInstallTerminalArgs,
    referenceCardReason,
    residualBars,
    shellQuotePosix,
    templateGallery
} from './openfoam-dashboard-tabs';
import type { OpenFOAMRunHistoryEntry } from './openfoam-dashboard-tabs';

function status(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: true,
        pythonCommand: '/opt/envs/nuke/bin/python',
        ffnAvailable: true,
        ffnVersion: '2512',
        openfoamAvailable: true,
        openfoamVersion: 'v2606',
        openfoamFlavour: 'esi',
        solverAvailable: true,
        foamlibAvailable: true,
        foamlibVersion: '0.9.0',
        mpiAvailable: true,
        missing: [],
        findings: [],
        ...overrides
    };
}

function template(overrides: Partial<FfnTemplateDescriptor> = {}): FfnTemplateDescriptor {
    return {
        id: 'slab-1d-1g',
        name: 'Guided 1D reactor slab',
        kind: 'guided',
        description: 'Guided slab',
        buildable: true,
        solver: 'GeN-Foam',
        ...overrides
    };
}

function historyEntry(overrides: Partial<OpenFOAMRunHistoryEntry> = {}): OpenFOAMRunHistoryEntry {
    return {
        id: 'run-1',
        status: 'succeeded',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:12.000Z',
        keff: 1.02,
        power: 1000000,
        logTail: 'Time = 1',
        artifacts: ['/workspace/case/log.GeN-Foam'],
        ...overrides
    };
}

describe('dashboard tabs', () => {
    it('lists the five tabs in workflow order with unique ids', () => {
        expect(OPENFOAM_DASHBOARD_TABS.map((tab) => tab.label)).toEqual(['Case', 'Materials & Nuclear Data', 'Run', 'Results', 'Sweeps']);
        expect(new Set(OPENFOAM_DASHBOARD_TABS.map((tab) => tab.id)).size).toBe(5);
        expect(dashboardTab('run').label).toBe('Run');
        expect(dashboardTabDomId('openfoam-dashboard', 'results')).toBe('openfoam-dashboard-tab-results');
        expect(dashboardTabPanelDomId('openfoam-dashboard')).toBe('openfoam-dashboard-tabpanel');
    });
});

describe('environmentChecklist', () => {
    it('marks every checked dependency ready and keeps MPI/OpenMC optional', () => {
        const rows = environmentChecklist(status());
        expect(rows.map((row) => row.id)).toEqual(['python', 'ffn', 'foamlib', 'openfoam', 'solver', 'mpi', 'openmc']);
        expect(rows.filter((row) => row.tone !== 'ok' && row.tone !== 'muted').map((row) => row.id)).toEqual([]);
        expect(rows.find((row) => row.id === 'mpi')?.blocking).toBe('optional');
        expect(rows.find((row) => row.id === 'openmc')?.blocking).toBe('optional');
        expect(rows.find((row) => row.id === 'ffn')?.blocking).toBe('build');
        expect(rows.find((row) => row.id === 'solver')?.blocking).toBe('run');
    });

    it('shows not checked rows before the first probe', () => {
        const rows = environmentChecklist(undefined);
        expect(rows.every((row) => row.tone === 'muted')).toBe(true);
        expect(rows.find((row) => row.id === 'python')?.value).toBe('Not checked');
    });

    it('blocks runs, not builds, when OpenFOAM and GeN-Foam are missing', () => {
        const rows = environmentChecklist(
            status({ openfoamAvailable: false, solverAvailable: false, foamlibAvailable: false, mpiAvailable: false })
        );
        expect(rows.find((row) => row.id === 'ffn')?.tone).toBe('ok');
        expect(rows.find((row) => row.id === 'openfoam')?.tone).toBe('error');
        expect(rows.find((row) => row.id === 'solver')?.tone).toBe('error');
        expect(rows.find((row) => row.id === 'foamlib')?.tone).toBe('error');
        expect(rows.find((row) => row.id === 'mpi')?.tone).toBe('warning');
    });

    it('reports an FFN version mismatch from the findings', () => {
        const rows = environmentChecklist(
            status({
                findings: [{ severity: 'error', code: 'openfoam.mismatch-ffn', message: 'mismatch' }]
            })
        );
        expect(rows.find((row) => row.id === 'ffn')?.tone).toBe('error');
    });

    it('copies the shipped installer with the selected interpreter', () => {
        const command = openfoamInstallCommand(status({ installerScriptPath: '/opt/nuke/install_openfoam_toolchain.sh' }));
        expect(command).toContain("bash '/opt/nuke/install_openfoam_toolchain.sh'");
        expect(command).toContain("--python '/opt/envs/nuke/bin/python'");
        expect(command).toContain('~/.nuke-ide/toolchains/openfoam-studio');
        expect(command).not.toContain('https://dl.openfoam.com');
        expect(command).not.toContain('/path/to/OpenFOAM');
    });

    it('uses the probe-free installer lookup before the first environment check', () => {
        const command = openfoamInstallCommand(undefined, {
            scriptPath: '/home/me/nuke/extensions/openfoam-studio/python/install_openfoam_toolchain.sh',
            pythonCommand: '/home/me/.conda/envs/nuke/bin/python'
        });
        expect(command).toContain("bash '/home/me/nuke/extensions/openfoam-studio/python/install_openfoam_toolchain.sh'");
        expect(command).toContain("--python '/home/me/.conda/envs/nuke/bin/python'");
        expect(command).not.toContain('raw.githubusercontent.com');
    });

    it('prefers the probed runtime over the probe-free lookup', () => {
        const command = openfoamInstallCommand(status({ installerScriptPath: '/probe/install.sh' }), {
            scriptPath: '/fallback/install.sh',
            pythonCommand: '/fallback/python'
        });
        expect(command).toContain("bash '/probe/install.sh'");
        expect(command).toContain("--python '/opt/envs/nuke/bin/python'");
    });

    it('single-quotes paths so spaces and quotes cannot break out of the command', () => {
        expect(shellQuotePosix('/opt/my envs/nuke/bin/python')).toBe("'/opt/my envs/nuke/bin/python'");
        expect(shellQuotePosix("/opt/it's here/python")).toBe(`'/opt/it'\\''s here/python'`);
        expect(shellQuotePosix('')).toBe("''");
        const command = openfoamInstallCommand(undefined, {
            scriptPath: "/home/me/it's nuke/install.sh",
            pythonCommand: "/home/me/it's env/bin/python"
        });
        expect(command).toContain(`bash '/home/me/it'\\''s nuke/install.sh'`);
        expect(command).toContain(`--python '/home/me/it'\\''s env/bin/python'`);
    });

    it('shows guidance instead of a remote command when no local script resolves', () => {
        const command = openfoamInstallCommand(status());
        expect(command).toContain('could not be located in this build');
        expect(command).toContain('extensions/openfoam-studio/python/install_openfoam_toolchain.sh');
        expect(command).not.toContain('curl');
        expect(command).not.toContain('| bash');
        expect(command).not.toContain('raw.githubusercontent.com');
    });
});

describe('toolchain install plan commands', () => {
    const SCRIPT_PLAN: NukeToolchainInstallPlan = {
        provider: 'openfoam-studio',
        steps: [
            {
                kind: 'script',
                description: 'Install or repair ESI OpenFOAM v2606 under ~/.nuke-ide/toolchains/openfoam-studio/src',
                script: "/opt/it's nuke/install_openfoam_toolchain.sh",
                args: ['--python', "/opt/it's env/bin/python", '--allow-macos']
            },
            {
                kind: 'manual',
                description: 'Register and validate the installed tree',
                instructions: 'When the terminal installer exits, reopen Manage toolchains, select Refresh, then Validate.'
            }
        ]
    };

    const MANUAL_PLAN: NukeToolchainInstallPlan = {
        provider: 'openfoam-studio',
        steps: [
            {
                kind: 'manual',
                description: 'Install the managed OpenFOAM toolchain',
                instructions:
                    'Use Manage toolchains > Install in terminal from a build that bundles the managed installer, ' +
                    'or run extensions/openfoam-studio/python/install_openfoam_toolchain.sh from a NukeIDE checkout in a terminal.'
            }
        ]
    };

    it('copies the quoted script step with its quoted args, ahead of the legacy lookup', () => {
        const command = openfoamInstallCommand(
            status({ installerScriptPath: '/probe/install.sh' }),
            { scriptPath: '/fallback/install.sh', pythonCommand: '/fallback/python' },
            SCRIPT_PLAN
        );
        expect(command).toContain(
            `bash '/opt/it'\\''s nuke/install_openfoam_toolchain.sh' '--python' '/opt/it'\\''s env/bin/python' '--allow-macos'`
        );
        expect(command).toContain('# Install or repair ESI OpenFOAM v2606 under ~/.nuke-ide/toolchains/openfoam-studio/src');
        expect(command).toContain('# When the terminal installer exits, reopen Manage toolchains, select Refresh, then Validate.');
        expect(command).not.toContain('/probe/install.sh');
        expect(command).not.toContain('/fallback/install.sh');
    });

    it('launches the first script step raw for the terminal runner', () => {
        expect(openfoamInstallTerminalArgs(SCRIPT_PLAN)).toEqual([
            'bash',
            "/opt/it's nuke/install_openfoam_toolchain.sh",
            '--python',
            "/opt/it's env/bin/python",
            '--allow-macos'
        ]);
    });

    it('renders a manual-only plan as guidance comments with no runnable command', () => {
        const command = openfoamInstallCommand(
            status({ installerScriptPath: '/probe/install.sh' }),
            { scriptPath: '/fallback/install.sh' },
            MANUAL_PLAN
        );
        expect(command).toContain('# Install the managed OpenFOAM toolchain');
        expect(command).toContain('extensions/openfoam-studio/python/install_openfoam_toolchain.sh');
        expect(command.split('\n').every((line) => line.startsWith('#'))).toBe(true);
        expect(command).not.toContain('bash ');
        expect(command).not.toContain('/probe/install.sh');
    });

    it('launches nothing for a manual-only plan, even with a fallback installer', () => {
        expect(
            openfoamInstallTerminalArgs(MANUAL_PLAN, {
                scriptPath: '/fallback/install.sh',
                pythonCommand: '/fallback/python',
                allowMacOS: true
            })
        ).toBeUndefined();
    });

    it('keeps the legacy copied command unchanged when the plan is missing', () => {
        const probed = status({ installerScriptPath: '/opt/nuke/install_openfoam_toolchain.sh' });
        expect(openfoamInstallCommand(probed, undefined, undefined)).toBe(openfoamInstallCommand(probed));
        expect(openfoamInstallCommand(probed, undefined, undefined)).toContain("bash '/opt/nuke/install_openfoam_toolchain.sh'");
        expect(openfoamInstallCommand(undefined, undefined, undefined)).toContain('could not be located in this build');
    });

    it('builds legacy terminal args from the installer lookup when the plan is missing', () => {
        expect(
            openfoamInstallTerminalArgs(undefined, {
                scriptPath: '/opt/nuke/install_openfoam_toolchain.sh',
                pythonCommand: '/env/bin/python',
                allowMacOS: true
            })
        ).toEqual(['bash', '/opt/nuke/install_openfoam_toolchain.sh', '--python', '/env/bin/python', '--allow-macos']);
        expect(openfoamInstallTerminalArgs(undefined, { scriptPath: '/opt/nuke/install_openfoam_toolchain.sh' })).toEqual([
            'bash',
            '/opt/nuke/install_openfoam_toolchain.sh'
        ]);
        expect(openfoamInstallTerminalArgs(undefined, {})).toBeUndefined();
        expect(openfoamInstallTerminalArgs(undefined)).toBeUndefined();
    });

    it('falls back to the legacy behavior for a step-free plan', () => {
        const emptyPlan: NukeToolchainInstallPlan = { provider: 'openfoam-studio', steps: [] };
        const probed = status({ installerScriptPath: '/probe/install.sh' });
        expect(openfoamInstallCommand(probed, undefined, emptyPlan)).toBe(openfoamInstallCommand(probed));
        expect(openfoamInstallTerminalArgs(emptyPlan, { scriptPath: '/fallback/install.sh' })).toEqual(['bash', '/fallback/install.sh']);
    });
});

describe('needsManagedToolchainInstall', () => {
    function toolchains(registered: boolean, managed: boolean): OpenFOAMToolchainListResult {
        return {
            success: true,
            findings: [],
            toolchains: [
                {
                    descriptor: { id: 'openfoam-v2606', payload: { openfoamManaged: managed } } as never,
                    registered,
                    current: false
                }
            ]
        };
    }

    it('offers the managed installer until a managed toolchain is registered', () => {
        expect(needsManagedToolchainInstall(undefined)).toBe(false);
        expect(needsManagedToolchainInstall(toolchains(false, true))).toBe(true);
        expect(needsManagedToolchainInstall(toolchains(true, false))).toBe(true);
        expect(needsManagedToolchainInstall(toolchains(true, true))).toBe(false);
    });
});

describe('firstUnreadyEnvironmentRow', () => {
    it('prefers a non-ready required row over optional warnings', () => {
        const rows = environmentChecklist(status({ ffnAvailable: false, mpiAvailable: false }));
        const row = firstUnreadyEnvironmentRow(rows);
        expect(row?.id).toBe('ffn');
        expect(row?.blocking).toBe('build');
    });

    it('falls back to an optional non-ready row when every required row is ready', () => {
        const row = firstUnreadyEnvironmentRow(environmentChecklist(status({ mpiAvailable: false })));
        expect(row?.id).toBe('mpi');
        expect(row?.tone).toBe('warning');
    });

    it('keeps the first row as the focus target when everything is ready', () => {
        expect(firstUnreadyEnvironmentRow(environmentChecklist(status({ openmcAvailable: true })))?.id).toBe('python');
    });

    it('returns undefined for an empty checklist', () => {
        expect(firstUnreadyEnvironmentRow([])).toBeUndefined();
    });
});

describe('case summary and gallery', () => {
    it('summarizes the guided form and the target project file', () => {
        const summary = describeCaseSummary(createDefaultOpenFOAMForm('/workspace'));
        expect(summary.projectFile).toBe('/workspace/openfoam-cases/ffn-guided-slab.nuke-openfoam');
        expect(summary.rows.map((row) => row.label)).toEqual(['Template', 'Mesh', 'Cross-section', 'Time', 'Physics', 'Output']);
        expect(summary.rows.find((row) => row.label === 'Output')?.value).toBe(summary.projectFile);
    });

    it('summarizes a descriptor-driven template from its active values', () => {
        const summary = describeCaseSummary(
            createDefaultOpenFOAMForm('/workspace'),
            '/workspace',
            {
                id: '2d-fftf',
                name: '2D FFTF core',
                kind: 'reactor',
                kindLabel: 'Reactor',
                description: 'FFTF',
                solver: 'GeN-Foam',
                buildable: true,
                parameters: [
                    { key: 'power', label: 'Reactor power', kind: 'number', unit: 'W', defaultValue: 2e8 },
                    { key: 'transient', label: 'Transient', kind: 'boolean', defaultValue: false }
                ]
            },
            { power: '250000000', transient: true }
        );
        expect(summary.rows.find((row) => row.label === 'Template')?.value).toBe('2D FFTF core · 2d-fftf');
        expect(summary.rows.find((row) => row.label === 'Reactor power')?.value).toBe('250000000 W');
        expect(summary.rows.find((row) => row.label === 'Transient')?.value).toBe('Enabled');
        expect(summary.rows[summary.rows.length - 1].label).toBe('Output');
    });

    it('groups buildable and reference templates by family', () => {
        const groups = templateGallery([
            template(),
            template({ id: '2d-fftf', name: 'FFTF', kind: 'reactor', buildable: false, reference: 'FFN 2D_FFTF' }),
            template({ id: 'offbeat-fuel-pin', name: 'Fuel pin', kind: 'fuel', buildable: false })
        ]);
        expect(groups.map((group) => group.label)).toEqual(['Guided', 'Reactor', 'Fuel']);
        expect(groups[0].cards[0].buildable).toBe(true);
        expect(groups[1].cards[0].id).toBe('2d-fftf');
        expect(groups[2].cards[0].id).toBe('offbeat-fuel-pin');
    });

    it('always offers the guided fallback card', () => {
        const groups = templateGallery(undefined);
        expect(groups).toHaveLength(1);
        expect(groups[0].cards[0].id).toBe('slab-1d-1g');
        expect(groups[0].cards[0].buildable).toBe(true);
    });

    it('explains why a reference is not buildable', () => {
        const card = template({
            id: 'msr',
            name: 'MSR',
            kind: 'reactor',
            buildable: false,
            limitations: 'Reference only: needs a salt card.'
        });
        expect(referenceCardReason(card)).toBe('Reference only: needs a salt card.');
        const fallback = template({ id: 'sfr', name: 'SFR', kind: 'reactor', buildable: false });
        expect(referenceCardReason(fallback)).toContain('SFR');
        expect(referenceCardReason(fallback)).toContain('read-only reference');
    });

    it('keeps buildable reactor and fuel cards in their family groups', () => {
        const groups = templateGallery([
            template({ id: '2d-fftf', name: 'FFTF', kind: 'reactor', buildable: true }),
            template({ id: 'generic-pwr', name: 'PWR', kind: 'fuel', buildable: true })
        ]);
        expect(groups.map((group) => group.label)).toEqual(['Guided', 'Reactor', 'Fuel']);
        expect(groups[1].cards[0]).toMatchObject({ id: '2d-fftf', buildable: true });
        expect(groups[2].cards[0]).toMatchObject({ id: 'generic-pwr', buildable: true });
    });
});

describe('nuclear data source cards', () => {
    it('activates the guided card for the default state', () => {
        const cards = nuclearSourceCards(createDefaultOpenFOAMState());
        expect(cards.find((card) => card.id === 'guided')?.active).toBe(true);
        expect(cards.find((card) => card.id === 'openmc')?.active).toBe(false);
    });

    it('activates the OpenMC card when provenance exists', () => {
        const state = createDefaultOpenFOAMState();
        state.nuclearData.provenance = {
            source: 'openmc',
            statepointPath: '/workspace/statepoint.10.h5',
            modelDirectory: '/workspace/model',
            stateName: 'openmc'
        };
        const cards = nuclearSourceCards(state);
        expect(cards.find((card) => card.id === 'openmc')?.active).toBe(true);
        expect(cards.find((card) => card.id === 'openmc')?.detail).toContain('1 energy group');
    });

    it('keeps both cards inactive without a state', () => {
        const cards = nuclearSourceCards(undefined);
        expect(cards.every((card) => !card.active)).toBe(true);
    });
});

describe('artifact grouping and residual bars', () => {
    it('groups by extension in fixed order and removes duplicates', () => {
        const groups = groupArtifacts([
            '/case/log.GeN-Foam',
            '/case/results.csv',
            '/case/fields.vtkhdf',
            '/case/results.csv',
            '/case/notes.md'
        ]);
        expect(groups.map((group) => group.id)).toEqual(['logs', 'tables', 'fields', 'other']);
        expect(groups[1].files).toEqual(['/case/results.csv']);
        expect(groups[2].files).toEqual(['/case/fields.vtkhdf']);
    });

    it('returns no groups for no artifacts', () => {
        expect(groupArtifacts(undefined)).toEqual([]);
    });

    it('normalizes residual bars against the largest absolute value', () => {
        const bars = residualBars([
            { label: 'U', value: 0.5 },
            { label: 'T', value: 0.1 }
        ]);
        expect(bars[0].ratio).toBe(1);
        expect(bars[1].ratio).toBeCloseTo(0.2);
        expect(bars[0].value).toBe('5.00e-1');
    });

    it('handles missing residuals', () => {
        expect(residualBars(undefined)).toEqual([]);
        expect(residualBars([{ label: 'bad', value: Number.NaN }])[0].ratio).toBe(0);
    });
});

describe('session run history', () => {
    it('keeps the newest entry first and caps the list', () => {
        let history: OpenFOAMRunHistoryEntry[] = [];
        for (let index = 0; index < 14; index += 1) {
            history = appendRunHistory(history, historyEntry({ id: `run-${index}` }));
        }
        expect(history).toHaveLength(12);
        expect(history[0].id).toBe('run-13');
        expect(history[11].id).toBe('run-2');
    });

    it('replaces an entry with the same id', () => {
        const history = appendRunHistory([historyEntry()], historyEntry({ status: 'failed', keff: undefined }));
        expect(history).toHaveLength(1);
        expect(history[0].status).toBe('failed');
    });

    it('formats durations and running entries', () => {
        expect(formatRunDuration(historyEntry())).toBe('12.0 s');
        expect(formatRunDuration(historyEntry({ finishedAt: undefined }))).toBe('running');
        expect(formatRunDuration(historyEntry({ startedAt: 'bad', finishedAt: 'worse' }))).toBe('—');
    });
});

describe('buildResultsReport', () => {
    it('writes metrics, residuals, and artifact basenames without absolute paths', () => {
        const report = buildResultsReport({
            state: createDefaultOpenFOAMState(),
            summary: {
                success: true,
                keff: 1.02345,
                power: 1200000,
                residuals: [{ label: 'U', value: 1e-8 }],
                artifacts: ['/workspace/case/log.GeN-Foam', '/workspace/case/fields.vtkhdf'],
                findings: []
            },
            history: [historyEntry(), historyEntry({ id: 'run-2', keff: 1.01 })],
            generatedAt: '2026-01-02T00:00:00.000Z'
        });
        expect(report).toContain('# Guided 1D slab — results');
        expect(report).toContain('| Latest k-eff | 1.02345 |');
        expect(report).toContain('| U | 1.00e-8 |');
        expect(report).toContain('- log.GeN-Foam');
        expect(report).toContain('- fields.vtkhdf');
        expect(report).not.toContain('/workspace');
        expect(report).toContain('## Session run history');
    });

    it('reports empty residuals and artifacts explicitly', () => {
        const report = buildResultsReport({
            state: createDefaultOpenFOAMState(),
            summary: { success: true, artifacts: [], findings: [] },
            generatedAt: '2026-01-02T00:00:00.000Z'
        });
        expect(report).toContain('No residual lines were found');
        expect(report).toContain('No artifact files were found');
        expect(report).not.toContain('Saved attempt:');
    });

    it('names the selected attempt and a distinct pinned reference', () => {
        const report = buildResultsReport({
            state: createDefaultOpenFOAMState(),
            summary: { success: true, artifacts: [], findings: [] },
            attempt: 'Channel baseline',
            reference: 'Timestamp · Succeeded',
            generatedAt: '2026-01-02T00:00:00.000Z'
        });
        expect(report).toContain('- Saved attempt: Channel baseline');
        expect(report).toContain('- Pinned reference: Timestamp · Succeeded');
    });
});
