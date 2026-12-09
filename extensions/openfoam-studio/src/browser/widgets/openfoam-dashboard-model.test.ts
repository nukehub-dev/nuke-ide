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
import type { FfnEnvironmentStatus, FfnTemplateDescriptor, RunFfnCaseResult } from '../../common/openfoam-studio-protocol';
import { createDefaultOpenFOAMState } from '../../common/openfoam-state-schema';
import {
    artifactDisplay,
    artifactOpenLabel,
    buildCaseGate,
    buildGuidedCaseRequest,
    createDefaultOpenFOAMForm,
    defaultOutputDirectory,
    describeEnvironment,
    describeRunReadiness,
    environmentLabel,
    environmentTone,
    formatCrossSection,
    formatFfnVersion,
    formatKeff,
    formatMissingLabels,
    formatMpiAvailability,
    formatPower,
    formatResidualRows,
    formatVectorStatistics,
    guidedCaseParameters,
    invalidFormFields,
    isOpenFOAMFormValid,
    OPENFOAM_DEFAULT_PROJECT_NAME,
    OPENFOAM_GUIDED_TEMPLATE_ID,
    partitionTemplates,
    runCaseGate,
    runSweepGate,
    summarizeGate,
    summarizeNuclearData,
    targetProjectFile,
    templateKindLabel,
    validateOpenFOAMForm,
    vectorStatistics
} from './openfoam-dashboard-model';

function readyEnvironment(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: true,
        ffnAvailable: true,
        ffnVersion: '2512',
        openfoamAvailable: true,
        openfoamVersion: 'v2606',
        openfoamFlavour: 'esi',
        solverAvailable: true,
        foamlibAvailable: true,
        foamlibVersion: '1.0.0',
        mpiAvailable: true,
        missing: [],
        findings: [],
        ...overrides
    };
}

describe('createDefaultOpenFOAMForm', () => {
    it('takes the guided defaults from the shared schema state', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        expect(form.slabHeight).toBe('1.5');
        expect(form.axialCells).toBe('150');
        expect(form.crossSectionWidth).toBe('0.1');
        expect(form.crossSectionDepth).toBe('0.1');
        expect(form.endTime).toBe('1');
        expect(form.timeStep).toBe('1e-9');
        expect(form.writeInterval).toBe('1');
        expect(form.fuelFraction).toBe('0.4');
        expect(form.processes).toBe('1');
        expect(form.projectName).toBe(OPENFOAM_DEFAULT_PROJECT_NAME);
        expect(form.outputDirectory).toBe(defaultOutputDirectory('/work/nuke'));
    });

    it('leaves the output directory empty without a workspace', () => {
        expect(createDefaultOpenFOAMForm().outputDirectory).toBe('');
        expect(defaultOutputDirectory('   ')).toBe('');
    });

    it('validates the default form', () => {
        expect(validateOpenFOAMForm(createDefaultOpenFOAMForm('/work/nuke'))).toEqual([]);
    });
});

describe('targetProjectFile', () => {
    it('joins the form name and output directory', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        expect(targetProjectFile(form)).toBe('/work/nuke/openfoam-cases/ffn-guided-slab.nuke-openfoam');
    });

    it('resolves a relative output directory against the workspace', () => {
        const form = createDefaultOpenFOAMForm();
        form.outputDirectory = 'cases';
        expect(targetProjectFile(form, '/work/nuke')).toBe('/work/nuke/cases/ffn-guided-slab.nuke-openfoam');
    });

    it('returns undefined without a project name or output directory', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.projectName = ' ';
        expect(targetProjectFile(form)).toBeUndefined();
        form.projectName = 'slab';
        form.outputDirectory = '';
        expect(targetProjectFile(form)).toBeUndefined();
    });
});

describe('validateOpenFOAMForm', () => {
    function codes(form: ReturnType<typeof createDefaultOpenFOAMForm>): string[] {
        return validateOpenFOAMForm(form).map((finding) => finding.code);
    }

    it('rejects non-positive and non-numeric dimensions and controls', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.slabHeight = '0';
        form.crossSectionWidth = '-0.1';
        form.crossSectionDepth = '0.1 m';
        form.endTime = 'abc';
        form.timeStep = '0';
        form.writeInterval = '-1';
        expect(codes(form)).toEqual(
            expect.arrayContaining([
                'openfoam.invalid-slab-height',
                'openfoam.invalid-cross-section',
                'openfoam.invalid-end-time',
                'openfoam.invalid-time-step',
                'openfoam.invalid-write-interval'
            ])
        );
        expect(codes(form)).toHaveLength(6);
    });

    it('requires a positive integer cell count and process count', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.axialCells = '150.5';
        form.processes = '0';
        expect(codes(form)).toEqual(expect.arrayContaining(['openfoam.invalid-axial-cells', 'openfoam.invalid-processes']));
    });

    it('bounds the fuel fraction to 0-1', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.fuelFraction = '1.1';
        expect(codes(form)).toEqual(['openfoam.invalid-fuel-fraction']);
        form.fuelFraction = '-0.01';
        expect(codes(form)).toEqual(['openfoam.invalid-fuel-fraction']);
        form.fuelFraction = '0';
        expect(isOpenFOAMFormValid(form)).toBe(true);
        form.fuelFraction = '1';
        expect(isOpenFOAMFormValid(form)).toBe(true);
    });

    it('requires a safe project name', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.projectName = '  ';
        expect(codes(form)).toEqual(['openfoam.missing-project-name']);
        form.projectName = '../escape';
        expect(codes(form)).toEqual(['openfoam.invalid-project-name']);
        form.projectName = 'slab_case-2.v1';
        expect(isOpenFOAMFormValid(form)).toBe(true);
    });

    it('requires an output directory', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.outputDirectory = '   ';
        const findings = validateOpenFOAMForm(form);
        expect(findings.map((finding) => finding.code)).toEqual(['openfoam.missing-output-directory']);
        expect(findings[0].path).toBe('outputDirectory');
    });

    it('reports invalid fields for aria-invalid wiring', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.axialCells = '-4';
        form.slabHeight = 'nope';
        expect(invalidFormFields(validateOpenFOAMForm(form))).toEqual(new Set(['axialCells', 'slabHeight']));
    });
});

describe('guidedCaseParameters', () => {
    it('maps the form onto typed build parameters', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.slabHeight = '2';
        form.axialCells = '40';
        form.crossSectionWidth = '0.2';
        form.crossSectionDepth = '0.3';
        form.endTime = '5';
        form.timeStep = '1e-3';
        form.writeInterval = '2';
        form.fuelFraction = '0.5';
        form.processes = '4';
        expect(guidedCaseParameters(form)).toEqual({
            length: 2,
            cells: 40,
            crossSection: [0.2, 0.3],
            endTime: 5,
            deltaT: 1e-3,
            writeInterval: 2,
            fuelFraction: 0.5,
            processes: 4
        });
    });

    it('falls back to schema defaults for unparsable values', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.slabHeight = 'oops';
        expect(guidedCaseParameters(form).length).toBe(1.5);
    });
});

describe('buildGuidedCaseRequest', () => {
    it('builds the guided slab request with the workspace', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        const result = buildGuidedCaseRequest(form, { workspaceDirectory: '/work/nuke' });
        expect(result.findings).toEqual([]);
        expect(result.request).toEqual({
            outputDirectory: '/work/nuke/openfoam-cases',
            projectName: OPENFOAM_DEFAULT_PROJECT_NAME,
            templateId: OPENFOAM_GUIDED_TEMPLATE_ID,
            parameters: guidedCaseParameters(form),
            workingDirectory: '/work/nuke'
        });
    });

    it('trims the project name and omits an absent workspace', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.projectName = '  my-case  ';
        const result = buildGuidedCaseRequest(form);
        expect(result.request?.projectName).toBe('my-case');
        expect(result.request).not.toHaveProperty('workingDirectory');
    });

    it('refuses an invalid form without a request', () => {
        const form = createDefaultOpenFOAMForm('/work/nuke');
        form.writeInterval = '0';
        const result = buildGuidedCaseRequest(form, { workspaceDirectory: '/work/nuke' });
        expect(result.request).toBeUndefined();
        expect(result.findings.map((finding) => finding.code)).toEqual(['openfoam.invalid-write-interval']);
    });
});

describe('gates', () => {
    const form = createDefaultOpenFOAMForm('/work/nuke');

    it('requires a workspace, a checked environment, and foamForNuclear to build', () => {
        expect(buildCaseGate({ form, busy: false }).enabled).toBe(false);
        expect(buildCaseGate({ form, environment: readyEnvironment(), busy: false }).reason).toContain('workspace');
        expect(buildCaseGate({ form, workspaceDirectory: '/work/nuke', busy: false }).reason).toContain('Check the environment');
        const missingFfn = readyEnvironment({ ffnAvailable: false, ready: false, findings: [] });
        const missingGate = buildCaseGate({ form, environment: missingFfn, workspaceDirectory: '/work/nuke', busy: false });
        expect(missingGate.enabled).toBe(false);
        expect(missingGate.reason).toContain('foamForNuclear');
    });

    it('builds with foamForNuclear alone, before the OpenFOAM runtime is ready', () => {
        const partial = readyEnvironment({ ready: false, openfoamAvailable: false, solverAvailable: false, mpiAvailable: false });
        expect(buildCaseGate({ form, environment: partial, workspaceDirectory: '/work/nuke', busy: false }).enabled).toBe(true);
    });

    it('requires MPI at parallel run time', () => {
        form.processes = '4';
        const noMpi = readyEnvironment({ mpiAvailable: false });
        const gate = buildCaseGate({ form, environment: noMpi, workspaceDirectory: '/work/nuke', busy: false });
        expect(gate.enabled).toBe(true);
        const run = { projectFile: '/work/parallel.nuke-openfoam', environment: noMpi, busy: false };
        expect(runCaseGate({ ...run, processes: 4 }).reason).toContain('MPI');
        expect(runCaseGate({ ...run, processes: 1 }).enabled).toBe(true);
    });

    it('blocks building on invalid parameters or a busy request', () => {
        form.slabHeight = '0';
        expect(buildCaseGate({ form, environment: readyEnvironment(), workspaceDirectory: '/work/nuke', busy: false }).reason).toContain(
            'parameter findings'
        );
        form.slabHeight = '1.5';
        expect(buildCaseGate({ form, environment: readyEnvironment(), workspaceDirectory: '/work/nuke', busy: true }).reason).toContain(
            'already running'
        );
        expect(
            buildCaseGate({
                form,
                environment: readyEnvironment(),
                workspaceDirectory: '/work/nuke',
                busy: false,
                otherActionBusy: true
            }).reason
        ).toContain('Wait for the running case action');
    });

    it('gates runs on a project file and a ready toolchain', () => {
        expect(runCaseGate({ busy: false }).reason).toContain('Build the guided case');
        expect(runCaseGate({ projectFile: '/work/case.nuke-openfoam', busy: false }).reason).toContain('Check the environment');
        const partial = readyEnvironment({ ready: false });
        expect(runCaseGate({ projectFile: '/work/case.nuke-openfoam', environment: partial, busy: false }).reason).toContain('not ready');
        expect(runCaseGate({ projectFile: '/work/case.nuke-openfoam', environment: readyEnvironment(), busy: false })).toEqual({
            enabled: true
        });
        expect(runCaseGate({ projectFile: '/work/case.nuke-openfoam', environment: readyEnvironment(), busy: true }).enabled).toBe(false);
        expect(
            runCaseGate({
                projectFile: '/work/case.nuke-openfoam',
                environment: readyEnvironment(),
                busy: false,
                otherActionBusy: true
            }).reason
        ).toContain('Wait for the running case action');
    });

    it('gates the summary on a case directory', () => {
        expect(summarizeGate({ busy: false }).enabled).toBe(false);
        expect(summarizeGate({ caseDirectory: '/work/cases/guided', busy: false }).enabled).toBe(true);
        expect(summarizeGate({ caseDirectory: '/work/cases/guided', busy: true }).enabled).toBe(false);
        expect(summarizeGate({ caseDirectory: '/work/cases/guided', busy: false, otherActionBusy: true }).reason).toContain(
            'Wait for the running case action'
        );
    });

    it('gates a sweep on a plan, a saved project, a ready environment, and serial actions', () => {
        expect(runSweepGate({ hasPlan: false, busy: false }).reason).toContain('Plan a sweep');
        expect(runSweepGate({ hasPlan: true, busy: false }).reason).toContain('Save the project');
        expect(runSweepGate({ hasPlan: true, busy: false, projectFile: '/work/nuke/case.nuke-openfoam' }).reason).toContain(
            'Check the environment'
        );
        const partial = readyEnvironment({ ready: false });
        expect(
            runSweepGate({ hasPlan: true, projectFile: '/work/nuke/case.nuke-openfoam', environment: partial, busy: false }).reason
        ).toContain('not ready');
        expect(
            runSweepGate({ hasPlan: true, projectFile: '/work/nuke/case.nuke-openfoam', environment: readyEnvironment(), busy: false })
        ).toEqual({
            enabled: true
        });
        expect(
            runSweepGate({ hasPlan: true, projectFile: '/work/nuke/case.nuke-openfoam', environment: readyEnvironment(), busy: true })
                .reason
        ).toContain('already running');
        expect(
            runSweepGate({
                hasPlan: true,
                projectFile: '/work/nuke/case.nuke-openfoam',
                environment: readyEnvironment(),
                busy: false,
                otherActionBusy: true
            }).reason
        ).toContain('Wait for the running case action');
    });
});

describe('environment formatting', () => {
    it('describes missing toolchain rows', () => {
        const status = readyEnvironment({
            success: true,
            ready: false,
            ffnAvailable: false,
            openfoamAvailable: false,
            openfoamVersion: undefined,
            openfoamFlavour: undefined,
            solverAvailable: false,
            foamlibAvailable: false,
            foamlibVersion: undefined,
            mpiAvailable: false,
            missing: ['foamForNuclear', 'GeN-Foam']
        });
        const rows = describeEnvironment(status);
        expect(rows.map((row) => row.id)).toEqual(['ffn', 'openfoam', 'solver', 'foamlib', 'mpi']);
        expect(rows[0]).toMatchObject({ value: 'Not detected', tone: 'error' });
        expect(rows[1]).toMatchObject({ value: 'Not detected', tone: 'error' });
        expect(rows[2]).toMatchObject({ value: 'Not found on PATH', tone: 'error' });
        expect(rows[3].tone).toBe('warning');
        expect(rows[4].tone).toBe('warning');
        expect(formatMissingLabels(status.missing)).toBe('foamForNuclear, GeN-Foam');
        expect(environmentTone(status)).toBe('warning');
        expect(environmentLabel(status)).toBe('Incomplete');
    });

    it('shows a ready toolchain with versions', () => {
        const status = readyEnvironment();
        const rows = describeEnvironment(status);
        expect(rows[0].value).toBe('2512');
        expect(rows[1].value).toBe('v2606 (esi)');
        expect(rows[2].value).toBe('Available on PATH');
        expect(rows[3].value).toBe('1.0.0');
        expect(rows[4].value).toBe('Available on PATH');
        expect(rows.every((row) => row.tone === 'ok')).toBe(true);
        expect(environmentTone(status)).toBe('ok');
        expect(environmentLabel(status)).toBe('Ready');
        expect(formatMissingLabels([])).toBe('None');
    });

    it('handles an unchecked environment', () => {
        expect(environmentLabel(undefined)).toBe('Not checked');
        expect(environmentTone(undefined)).toBe('muted');
        expect(describeEnvironment(undefined).every((row) => row.value === 'Not checked')).toBe(true);
        expect(formatFfnVersion(undefined)).toBe('Not checked');
        expect(formatMpiAvailability(undefined)).toBe('Not checked');
    });

    it('marks an installed package without a version', () => {
        const status = readyEnvironment({ ffnVersion: undefined });
        expect(formatFfnVersion(status)).toBe('Installed (version unknown)');
    });

    it('does not mark an unreported foamlib as available', () => {
        const status = readyEnvironment({ foamlibAvailable: undefined, ready: false });
        expect(describeEnvironment(status)[3]).toMatchObject({ value: 'Not detected', tone: 'muted' });
    });

    it('marks a failed check', () => {
        const status = readyEnvironment({ success: false, ready: false });
        expect(environmentTone(status)).toBe('error');
        expect(environmentLabel(status)).toBe('Check failed');
    });
});

describe('result formatting', () => {
    it('formats k-eff and power values', () => {
        expect(formatKeff(1.03752)).toBe('1.03752');
        expect(formatKeff(undefined)).toBe('—');
        expect(formatKeff(Number.NaN)).toBe('—');
        expect(formatPower(1.23456789e8)).toBe('1.23457e+8');
        expect(formatPower(undefined)).toBe('—');
    });

    it('formats the latest residuals', () => {
        expect(
            formatResidualRows([
                { label: 'neutroFlux0', value: 1.234e-7 },
                { label: 'fluxStar0', value: 0 }
            ])
        ).toEqual([
            { label: 'neutroFlux0', value: '1.23e-7' },
            { label: 'fluxStar0', value: '0.00e+0' }
        ]);
        expect(formatResidualRows(undefined)).toEqual([]);
    });

    it('splits artifact paths for compact rows', () => {
        expect(artifactDisplay('/work/cases/guided/log.GeN-Foam')).toEqual({
            name: 'log.GeN-Foam',
            directory: '/work/cases/guided'
        });
        expect(artifactDisplay('log.GeN-Foam')).toEqual({ name: 'log.GeN-Foam', directory: '' });
        expect(artifactDisplay('C:\\cases\\log.GeN-Foam')).toEqual({ name: 'log.GeN-Foam', directory: 'C:/cases' });
        expect(artifactOpenLabel('/work/cases/guided/log.GeN-Foam')).toBe('Open /work/cases/guided/log.GeN-Foam');
    });
});

describe('template cards', () => {
    const templates: FfnTemplateDescriptor[] = [
        {
            id: OPENFOAM_GUIDED_TEMPLATE_ID,
            name: 'Guided 1D reactor slab',
            kind: 'guided',
            description: 'One-group diffusion in a 1.5 m slab.',
            buildable: true,
            solver: 'GeN-Foam · diffusionNeutronics',
            reference: 'foamForNuclear guided reactor slab'
        },
        {
            id: '2d-fftf',
            name: '2D FFTF core',
            kind: 'reactor',
            description: 'Fast Flux Test Facility core.',
            buildable: false,
            solver: 'GeN-Foam',
            reference: 'foamForNuclear reactor case 2D_FFTF'
        },
        {
            id: '3d-small-esfr',
            name: '3D SmallESFR core',
            kind: 'reactor',
            description: 'Sodium-cooled fast reactor core.',
            buildable: false,
            solver: 'GeN-Foam'
        },
        {
            id: 'offbeat-fuel-pin',
            name: 'OFFBEAT fuel pin',
            kind: 'fuel',
            description: 'Fuel-pin thermomechanics and fission gas release.',
            buildable: false,
            solver: 'OFFBEAT'
        },
        {
            id: 'generic-pwr',
            name: 'Generic PWR fuel rod',
            kind: 'fuel',
            description: 'Generic PWR fuel rod for OFFBEAT.',
            buildable: false,
            solver: 'OFFBEAT',
            reference: 'foamForNuclear fuel-performance case generic_pwr'
        },
        {
            id: 'triso-benchmark',
            name: 'TRISO fuel benchmark',
            kind: 'fuel',
            description: 'TRISO-coated particle benchmarks for OFFBEAT.',
            buildable: false,
            solver: 'OFFBEAT',
            reference: 'foamForNuclear TRISO benchmark cases'
        },
        {
            id: 'msr',
            name: 'Molten salt reactor',
            kind: 'reactor',
            description: 'Liquid-fuel salt reactor reference.',
            buildable: false,
            solver: 'GeN-Foam',
            reference: 'foamForNuclear reactor case 2D_MSFR'
        },
        {
            id: 'htgr',
            name: 'HTGR core',
            kind: 'reactor',
            description: 'Graphite-moderated gas-cooled core reference.',
            buildable: false,
            solver: 'GeN-Foam',
            reference: 'foamForNuclear reactor case 3D_HTR-10'
        },
        {
            id: 'sfr',
            name: 'Sodium fast reactor',
            kind: 'reactor',
            description: 'Sodium-cooled fast reactor core reference.',
            buildable: false,
            solver: 'GeN-Foam',
            reference: 'foamForNuclear reactor cases 2D_FFTF and 3D_SmallESFR'
        }
    ];

    it('partitions the catalog into the buildable guided card and references', () => {
        const cards = partitionTemplates(templates);
        expect(cards.guided).toMatchObject({ id: OPENFOAM_GUIDED_TEMPLATE_ID, kindLabel: 'Guided', buildable: true });
        expect(cards.references.map((card) => card.id)).toEqual([
            '2d-fftf',
            '3d-small-esfr',
            'offbeat-fuel-pin',
            'generic-pwr',
            'triso-benchmark',
            'msr',
            'htgr',
            'sfr'
        ]);
        expect(cards.references.map((card) => card.kindLabel)).toEqual([
            'Reactor',
            'Reactor',
            'Fuel',
            'Fuel',
            'Fuel',
            'Reactor',
            'Reactor',
            'Reactor'
        ]);
        expect(cards.references).toHaveLength(8);
        expect(cards.references.every((card) => card.buildable === false)).toBe(true);
        expect(cards.references[0]).toMatchObject({
            name: '2D FFTF core',
            solver: 'GeN-Foam',
            reference: 'foamForNuclear reactor case 2D_FFTF'
        });
        expect(cards.references.find((card) => card.id === 'generic-pwr')).toMatchObject({
            kindLabel: 'Fuel',
            solver: 'OFFBEAT',
            reference: 'foamForNuclear fuel-performance case generic_pwr'
        });
    });

    it('treats an empty or missing catalog as no cards', () => {
        expect(partitionTemplates(undefined)).toEqual({ buildable: [], references: [] });
        expect(partitionTemplates([])).toEqual({ buildable: [], references: [] });
    });

    it('does not mark a non-buildable guided entry as the guided card', () => {
        const cards = partitionTemplates([{ ...templates[0], buildable: false }]);
        expect(cards.guided).toBeUndefined();
        expect(cards.references).toHaveLength(1);
    });

    it('labels every template family', () => {
        expect(templateKindLabel('guided')).toBe('Guided');
        expect(templateKindLabel('reactor')).toBe('Reactor');
        expect(templateKindLabel('fuel')).toBe('Fuel');
    });
});

describe('nuclear data summary', () => {
    it('summarizes the guided zone', () => {
        const summary = summarizeNuclearData(createDefaultOpenFOAMState().nuclearData);
        expect(summary).toMatchObject({
            stateName: 'reference',
            zoneNames: 'zone0',
            energyGroups: '1',
            delayedGroups: '6'
        });
        expect(summary?.rows).toEqual([
            {
                zone: 'zone0',
                fuelFraction: '0.4',
                energyGroups: '1',
                delayedGroups: '6',
                removal: '5.008 / 5.008 / 5.008',
                nuFission: '5.567 / 5.567 / 5.567',
                diffusion: '0.1275 / 0.1275 / 0.1275'
            }
        ]);
    });

    it('computes min, max, and mean across energy groups', () => {
        const state = createDefaultOpenFOAMState();
        state.nuclearData.stateName = 'handoff';
        state.nuclearData.zones = [
            {
                ...state.nuclearData.zones[0],
                name: 'core',
                fuelFraction: 0.25,
                removalXS: [1, 3],
                nuFissionXS: [2, 4],
                diffusionCoefficient: [0.1, 0.3],
                decayConstant: [0.01, 0.02],
                delayedFraction: [1e-4, 2e-4]
            }
        ];
        const summary = summarizeNuclearData(state.nuclearData);
        expect(summary).toMatchObject({ stateName: 'handoff', zoneNames: 'core', energyGroups: '2', delayedGroups: '2' });
        expect(summary?.rows[0]).toMatchObject({
            zone: 'core',
            fuelFraction: '0.25',
            removal: '1.000 / 3.000 / 2.000',
            nuFission: '2.000 / 4.000 / 3.000',
            diffusion: '0.1000 / 0.3000 / 0.2000'
        });
    });

    it('summarizes finite values only and tolerates an absent state', () => {
        expect(vectorStatistics([])).toBeUndefined();
        expect(vectorStatistics([Number.NaN, 2, 4, Number.POSITIVE_INFINITY])).toEqual({ min: 2, max: 4, mean: 3 });
        expect(formatVectorStatistics(undefined)).toBe('—');
        expect(formatCrossSection(Number.NaN)).toBe('—');
        expect(summarizeNuclearData(undefined)).toBeUndefined();
    });
});

describe('run readiness', () => {
    it('shows pending checks before anything is built', () => {
        const items = describeRunReadiness({});
        expect(items.map((item) => [item.id, item.tone])).toEqual([
            ['environment', 'muted'],
            ['project', 'muted'],
            ['case-directory', 'muted'],
            ['log-artifacts', 'muted']
        ]);
        expect(items.map((item) => item.detail)).toEqual(['Not checked', 'Not built yet', 'Not built yet', 'Expected after a run']);
    });

    it('uses the patched project name after an OpenMC handoff', () => {
        const items = describeRunReadiness({
            environment: readyEnvironment(),
            projectFile: '/work/cases/guided.openmc.nuke-openfoam',
            caseDirectory: '/work/cases/guided'
        });
        expect(items[1]).toMatchObject({ detail: 'guided.openmc.nuke-openfoam', tone: 'ok' });
        expect(items[2]).toMatchObject({ detail: 'guided', tone: 'ok' });
    });

    it('reports a ready environment, built paths, and run artifacts', () => {
        const run: RunFfnCaseResult = {
            success: true,
            keff: 1.02,
            logFile: '/work/cases/guided/log.GeN-Foam',
            logTail: '',
            artifacts: ['/work/cases/guided/log.GeN-Foam'],
            findings: []
        };
        const items = describeRunReadiness({
            environment: readyEnvironment(),
            projectFile: '/work/cases/guided.nuke-openfoam',
            caseDirectory: '/work/cases/guided',
            run
        });
        expect(items.every((item) => item.tone === 'ok')).toBe(true);
        expect(items[0].detail).toBe('Toolchain ready');
        expect(items[1].detail).toBe('guided.nuke-openfoam');
        expect(items[2].detail).toBe('guided');
        expect(items[3].detail).toBe('Log + 1 artifact');
    });

    it('reports incomplete and failed states without duplicating gate reasons', () => {
        const incomplete = describeRunReadiness({
            environment: readyEnvironment({ ready: false, missing: ['GeN-Foam'] })
        });
        expect(incomplete[0]).toMatchObject({ tone: 'warning', detail: 'Incomplete: GeN-Foam' });

        const failed = describeRunReadiness({ environment: readyEnvironment({ success: false, ready: false }) });
        expect(failed[0]).toMatchObject({ tone: 'error', detail: 'Check failed' });

        const failedRun = describeRunReadiness({
            run: { success: false, logTail: '', artifacts: [], findings: [], error: 'boom' }
        });
        expect(failedRun[3]).toMatchObject({ tone: 'warning', detail: 'Run did not complete' });

        const emptyRun = describeRunReadiness({
            run: { success: true, logTail: '', artifacts: [], findings: [] }
        });
        expect(emptyRun[3]).toMatchObject({ tone: 'warning', detail: 'No log or artifacts reported' });

        const logOnly = describeRunReadiness({
            run: { success: true, logFile: '/work/cases/guided/log.GeN-Foam', logTail: 'Time = 1', artifacts: [], findings: [] }
        });
        expect(logOnly[3]).toMatchObject({ tone: 'ok', detail: 'Log captured' });
    });
});
