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
import type { FfnOpenMcPreviewResult } from '../../common/openfoam-studio-protocol';
import {
    buildOpenMcHandoffRequest,
    createOpenMcHandoffForm,
    createOpenMcHandoffZoneRow,
    formatOpenMcRange,
    isOpenMcHandoffFormValid,
    openMcHandoffApplyGate,
    openMcHandoffGate,
    OPENMC_HANDOFF_DEFAULT_DELAYED_GROUPS,
    OPENMC_HANDOFF_DEFAULT_ENERGY_GROUPS,
    parseNumberSequence,
    patchedOpenMcProjectFile,
    previewEnergyGroupCount,
    previewHasErrors,
    summarizeOpenMcHandoff,
    validateOpenMcHandoffForm
} from './openfoam-openmc-handoff-model';

function filledForm(): ReturnType<typeof createOpenMcHandoffForm> {
    const form = createOpenMcHandoffForm('/work/openfoam-cases/ffn-guided-slab.nuke-openfoam');
    form.statepointPath = '/work/openmc/statepoint.100.h5';
    form.modelDirectory = '/work/openmc';
    return form;
}

function codes(form: ReturnType<typeof createOpenMcHandoffForm>): string[] {
    return validateOpenMcHandoffForm(form).map((finding) => finding.code);
}

function preview(overrides: Partial<FfnOpenMcPreviewResult> = {}): FfnOpenMcPreviewResult {
    return {
        success: true,
        stateName: 'openmc',
        energyGroups: [0, 0.625, 2e7],
        precGroups: [1, 2, 3, 4, 5, 6],
        zones: [
            {
                zone: 'Fuel',
                fuelFraction: 1,
                energyGroups: 2,
                precGroups: 6,
                removalXS: { min: 0.1, max: 0.2, mean: 0.15 },
                nuFissionXS: { min: 0.3, max: 0.6, mean: 0.45 },
                diffusionCoefficient: { min: 0.01, max: 0.02, mean: 0.015 }
            }
        ],
        findings: [],
        ...overrides
    };
}

describe('OpenMC handoff form defaults', () => {
    it('prefills the document group structure and three zones', () => {
        const form = createOpenMcHandoffForm('/work/case.nuke-openfoam');
        expect(form.projectFile).toBe('/work/case.nuke-openfoam');
        expect(form.energyGroupEdges).toBe(OPENMC_HANDOFF_DEFAULT_ENERGY_GROUPS);
        expect(form.delayedGroups).toBe(OPENMC_HANDOFF_DEFAULT_DELAYED_GROUPS);
        expect(form.stateName).toBe('openmc');
        expect(form.scatteringOrder).toBe('6');
        expect(form.isPrompt).toBe(false);
        expect(form.zones.map((zone) => [zone.zone, zone.domain, zone.fuelFraction])).toEqual([
            ['fuel', 'Fuel', '1'],
            ['cladding', 'Cladding', '0'],
            ['water', 'Water', '0']
        ]);
        expect(form.zones.every((zone) => zone.domainType === '')).toBe(true);
    });

    it('requires the OpenMC source before the default form is valid', () => {
        expect(isOpenMcHandoffFormValid(createOpenMcHandoffForm('/work/case.nuke-openfoam'))).toBe(false);
        expect(codes(createOpenMcHandoffForm('/work/case.nuke-openfoam'))).toEqual([
            'openfoam.missing-handoff-statepoint',
            'openfoam.missing-handoff-model'
        ]);
        expect(isOpenMcHandoffFormValid(filledForm())).toBe(true);
    });

    it('creates an empty zone row for the add action', () => {
        expect(createOpenMcHandoffZoneRow('row-4', { domain: 'gap', zone: 'Gap', fuelFraction: '0.25' })).toEqual({
            key: 'row-4',
            domain: 'gap',
            domainType: '',
            zone: 'Gap',
            fuelFraction: '0.25'
        });
    });
});

describe('parseNumberSequence', () => {
    it('accepts comma, semicolon, and whitespace separators', () => {
        expect(parseNumberSequence('0, 0.625, 20e6')).toEqual({ values: [0, 0.625, 2e7], invalid: false });
        expect(parseNumberSequence('0 0.625\n20e6')).toEqual({ values: [0, 0.625, 2e7], invalid: false });
        expect(parseNumberSequence('0;1;2')).toEqual({ values: [0, 1, 2], invalid: false });
    });

    it('treats blank input as empty and a non-numeric token as invalid', () => {
        expect(parseNumberSequence('   ')).toEqual({ values: [], invalid: false });
        expect(parseNumberSequence('0, fast, 20e6')).toEqual({ values: [], invalid: true });
        expect(parseNumberSequence('0, Infinity')).toEqual({ values: [], invalid: true });
    });
});

describe('validateOpenMcHandoffForm', () => {
    it('requires a project, statepoint, and model directory', () => {
        const form = filledForm();
        form.projectFile = '  ';
        form.statepointPath = '';
        form.modelDirectory = ' ';
        expect(codes(form)).toEqual([
            'openfoam.missing-handoff-project',
            'openfoam.missing-handoff-statepoint',
            'openfoam.missing-handoff-model'
        ]);
        expect(validateOpenMcHandoffForm(form).map((finding) => finding.path)).toEqual(['projectFile', 'statepointPath', 'modelDirectory']);
    });

    it('requires finite, strictly increasing energy edges', () => {
        const form = filledForm();
        form.energyGroupEdges = '0, 20e6';
        expect(isOpenMcHandoffFormValid(form)).toBe(true);
        form.energyGroupEdges = '0';
        expect(codes(form)).toEqual(['openfoam.invalid-energy-groups']);
        form.energyGroupEdges = '0, 2, 1';
        expect(codes(form)).toEqual(['openfoam.invalid-energy-groups']);
        form.energyGroupEdges = '0, hot, 20e6';
        expect(codes(form)).toEqual(['openfoam.invalid-energy-groups']);
        form.energyGroupEdges = '0, 0, 1';
        expect(codes(form)).toEqual(['openfoam.invalid-energy-groups']);
    });

    it('requires positive unique integer delayed groups', () => {
        const form = filledForm();
        form.delayedGroups = '1 2 3';
        expect(isOpenMcHandoffFormValid(form)).toBe(true);
        form.delayedGroups = '';
        expect(codes(form)).toEqual(['openfoam.invalid-delayed-groups']);
        form.delayedGroups = '1, 2.5';
        expect(codes(form)).toEqual(['openfoam.invalid-delayed-groups']);
        form.delayedGroups = '0, 1';
        expect(codes(form)).toEqual(['openfoam.invalid-delayed-groups']);
        form.delayedGroups = '1, 2, 2';
        expect(codes(form)).toEqual(['openfoam.invalid-delayed-groups']);
        form.delayedGroups = '1, 2, 3, 4, 5, 6, 7, 8, 9, 10';
        expect(isOpenMcHandoffFormValid(form)).toBe(true);
    });

    it('requires at least one zone row', () => {
        const form = filledForm();
        form.zones = [];
        expect(codes(form)).toEqual(['openfoam.missing-handoff-zones']);
        expect(validateOpenMcHandoffForm(form)[0].path).toBe('zones');
    });

    it('rejects blank, duplicate, and out-of-range zone rows', () => {
        const form = filledForm();
        form.zones = [
            createOpenMcHandoffZoneRow('row-1', { domain: 'fuel', zone: 'Fuel', fuelFraction: '1' }),
            createOpenMcHandoffZoneRow('row-2', { domain: 'fuel', zone: 'Fuel', fuelFraction: '1.5' })
        ];
        expect(codes(form)).toEqual([
            'openfoam.duplicate-handoff-domain',
            'openfoam.duplicate-handoff-zone',
            'openfoam.invalid-handoff-fuel-fraction'
        ]);
        expect(validateOpenMcHandoffForm(form).map((finding) => finding.path)).toEqual([
            'zones[1].domain',
            'zones[1].zone',
            'zones[1].fuelFraction'
        ]);

        form.zones = [createOpenMcHandoffZoneRow('row-1', { domain: ' ', zone: '', fuelFraction: '-0.1' })];
        expect(codes(form)).toEqual([
            'openfoam.missing-handoff-domain',
            'openfoam.missing-handoff-zone',
            'openfoam.invalid-handoff-fuel-fraction'
        ]);
    });

    it('requires a state name and a 1-6 scattering order', () => {
        const form = filledForm();
        form.stateName = '  ';
        form.scatteringOrder = '0';
        expect(codes(form)).toEqual(['openfoam.missing-handoff-state-name', 'openfoam.invalid-scattering-order']);
        form.stateName = 'openmc';
        form.scatteringOrder = '7';
        expect(codes(form)).toEqual(['openfoam.invalid-scattering-order']);
        form.scatteringOrder = '2.5';
        expect(codes(form)).toEqual(['openfoam.invalid-scattering-order']);
        form.scatteringOrder = '1';
        expect(isOpenMcHandoffFormValid(form)).toBe(true);
        form.scatteringOrder = '6';
        expect(isOpenMcHandoffFormValid(form)).toBe(true);
    });
});

describe('buildOpenMcHandoffRequest', () => {
    it('maps the form onto the backend request and trims input text', () => {
        const form = filledForm();
        form.projectFile = ' /work/openfoam-cases/ffn-guided-slab.nuke-openfoam ';
        form.statepointPath = ' statepoint.100.h5 ';
        form.modelDirectory = ' openmc-model ';
        form.energyGroupEdges = '0, 0.625, 20e6';
        form.delayedGroups = '1,2,3,4,5,6';
        form.stateName = ' handoff ';
        form.scatteringOrder = '3';
        form.isPrompt = true;
        form.zones = [
            { ...createOpenMcHandoffZoneRow('row-1'), domain: ' fuel ', domainType: 'material', zone: ' Fuel ', fuelFraction: '1' }
        ];

        const { request, findings } = buildOpenMcHandoffRequest(form, { workingDirectory: '/work' });

        expect(findings).toEqual([]);
        expect(request).toEqual({
            projectFile: '/work/openfoam-cases/ffn-guided-slab.nuke-openfoam',
            statepointPath: 'statepoint.100.h5',
            modelDirectory: 'openmc-model',
            energyGroups: [0, 0.625, 2e7],
            delayedGroups: [1, 2, 3, 4, 5, 6],
            zones: [{ domain: 'fuel', domainType: 'material', zone: 'Fuel', fuelFraction: 1 }],
            stateName: 'handoff',
            scatteringMatrixNumber: 3,
            isPrompt: true,
            workingDirectory: '/work'
        });
    });

    it('omits auto domain typing and an absent workspace', () => {
        const form = filledForm();
        form.projectFile = '/work/case.nuke-openfoam';
        const { request } = buildOpenMcHandoffRequest(form);
        expect(request?.zones[0]).toEqual({ domain: 'Fuel', zone: 'fuel', fuelFraction: 1 });
        expect(request).not.toHaveProperty('workingDirectory');
    });

    it('refuses an invalid form without a request', () => {
        const form = filledForm();
        form.energyGroupEdges = '1, 0';
        const result = buildOpenMcHandoffRequest(form);
        expect(result.request).toBeUndefined();
        expect(result.findings.map((finding) => finding.code)).toEqual(['openfoam.invalid-energy-groups']);
    });
});

describe('preview and apply gates', () => {
    it('detects error findings in a preview', () => {
        expect(previewHasErrors(undefined)).toBe(false);
        expect(previewHasErrors(preview())).toBe(false);
        expect(previewHasErrors(preview({ findings: [{ severity: 'info', code: 'x', message: 'info' }] }))).toBe(false);
        expect(previewHasErrors(preview({ findings: [{ severity: 'error', code: 'x', message: 'bad' }] }))).toBe(true);
    });

    it('keeps apply disabled until a successful error-free preview', () => {
        expect(openMcHandoffApplyGate({ previewing: false, applying: false }).reason).toContain('Preview the OpenMC handoff');
        expect(openMcHandoffApplyGate({ preview: preview(), previewing: true, applying: false }).reason).toContain('preview to finish');
        expect(openMcHandoffApplyGate({ preview: preview(), previewing: false, applying: true }).reason).toContain('already being applied');
        expect(openMcHandoffApplyGate({ preview: preview({ success: false }), previewing: false, applying: false }).enabled).toBe(false);
        expect(
            openMcHandoffApplyGate({
                preview: preview({ findings: [{ severity: 'error', code: 'x', message: 'bad' }] }),
                previewing: false,
                applying: false
            }).reason
        ).toContain('Resolve the preview errors');
        expect(openMcHandoffApplyGate({ preview: preview(), previewing: false, applying: false })).toEqual({ enabled: true });
    });

    it('opens the handoff only with a known project target', () => {
        expect(openMcHandoffGate({ busy: false }).enabled).toBe(false);
        expect(openMcHandoffGate({ projectFile: '  ', busy: false }).enabled).toBe(false);
        expect(openMcHandoffGate({ projectFile: '/work/case.nuke-openfoam', busy: true }).reason).toContain('build is already running');
        expect(openMcHandoffGate({ projectFile: '/work/case.nuke-openfoam', busy: false })).toEqual({ enabled: true });
    });
});

describe('handoff display helpers', () => {
    it('summarizes converted zones and group structures', () => {
        expect(summarizeOpenMcHandoff(undefined)).toBe('No preview yet.');
        expect(summarizeOpenMcHandoff(preview({ success: false }))).toBe('The preview did not complete.');
        expect(summarizeOpenMcHandoff(preview())).toBe('1 zone · 2 energy groups · 6 delayed groups');
        expect(
            summarizeOpenMcHandoff(
                preview({
                    zones: [],
                    energyGroups: [0, 1],
                    precGroups: [1]
                })
            )
        ).toBe('0 zones · 1 energy group · 1 delayed group');
        expect(previewEnergyGroupCount(undefined)).toBe(0);
        expect(previewEnergyGroupCount(preview({ energyGroups: [] }))).toBe(0);
    });

    it('formats the min / max / mean ranges', () => {
        expect(formatOpenMcRange({ min: 0.12345, max: 0.2, mean: 0.15 })).toBe('0.1235 / 0.2000 / 0.1500');
        expect(formatOpenMcRange(undefined)).toBe('—');
        expect(formatOpenMcRange({ min: Number.NaN, max: 1, mean: 1 })).toBe('—');
    });

    it('derives the patched project file beside the original', () => {
        expect(patchedOpenMcProjectFile('/work/cases/guided.nuke-openfoam')).toBe('/work/cases/guided.openmc.nuke-openfoam');
        expect(patchedOpenMcProjectFile('C:\\cases\\guided.nuke-openfoam')).toBe('C:/cases/guided.openmc.nuke-openfoam');
        expect(patchedOpenMcProjectFile('guided')).toBe('guided.openmc.nuke-openfoam');
    });
});
