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
import type { FfnEnvironmentStatus, FfnTemplateParameter } from '../../common/openfoam-studio-protocol';
import { createDefaultOpenFOAMState } from '../../common/openfoam-state-schema';
import { createDefaultOpenFOAMForm } from './openfoam-dashboard-model';
import type { OpenFOAMTemplateCard } from './openfoam-dashboard-model';
import {
    applyTemplateValuesToState,
    buildTemplateCaseGate,
    buildTemplateCaseRequest,
    createTemplateParameterValues,
    groupTemplateParameters,
    invalidTemplateParameterFields,
    templateBuildParameters,
    templateParameterValuesFromState,
    validateTemplateParameters
} from './openfoam-template-parameters';

const POWER: FfnTemplateParameter = {
    key: 'power',
    label: 'Reactor power',
    kind: 'number',
    unit: 'W',
    defaultValue: 2e8,
    min: 1e5,
    max: 2e9,
    step: 1e6
};

const PROCESSES: FfnTemplateParameter = {
    key: 'processes',
    label: 'MPI processes',
    kind: 'integer',
    defaultValue: 1,
    min: 1,
    max: 256
};

const TRANSIENT: FfnTemplateParameter = {
    key: 'transient',
    label: 'Transient',
    kind: 'boolean',
    defaultValue: false
};

const MATERIAL: FfnTemplateParameter = {
    key: 'fuelMaterial',
    label: 'Fuel material',
    kind: 'select',
    defaultValue: 'UO2',
    options: [
        { value: 'UO2', label: 'UO2' },
        { value: 'MOX', label: 'MOX' }
    ]
};

function card(overrides: Partial<OpenFOAMTemplateCard> = {}): OpenFOAMTemplateCard {
    return {
        id: '2d-fftf',
        name: '2D FFTF core',
        kind: 'reactor',
        kindLabel: 'Reactor',
        description: 'Fixed 2D FFTF core',
        solver: 'GeN-Foam',
        buildable: true,
        parameters: [POWER, PROCESSES, TRANSIENT, MATERIAL],
        ...overrides
    };
}

function readyEnvironment(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: true,
        ffnAvailable: true,
        ffnVersion: '2512',
        openfoamAvailable: true,
        openfoamVersion: 'v2606',
        solverAvailable: true,
        foamlibAvailable: true,
        mpiAvailable: true,
        missing: [],
        findings: [],
        ...overrides
    };
}

describe('descriptor defaults and groups', () => {
    it('creates editable defaults and groups by workflow section', () => {
        const values = createTemplateParameterValues(card());
        expect(values).toEqual({ power: '200000000', processes: '1', transient: false, fuelMaterial: 'UO2' });
        const groups = groupTemplateParameters(card().parameters);
        expect(groups.map((group) => group.group)).toEqual(['Time', 'Physics', 'Output']);
        expect(groups.find((group) => group.group === 'Physics')?.parameters.map((parameter) => parameter.key)).toEqual([
            'power',
            'fuelMaterial'
        ]);
        expect(groups.find((group) => group.group === 'Output')?.parameters[0]).toBe(PROCESSES);
    });

    it('returns no groups without descriptors', () => {
        expect(groupTemplateParameters(undefined)).toEqual([]);
        expect(createTemplateParameterValues(card({ parameters: undefined }))).toEqual({});
    });
});

describe('descriptor validation', () => {
    it('accepts the defaults', () => {
        expect(validateTemplateParameters(card(), createTemplateParameterValues(card()))).toEqual([]);
    });

    it('rejects min/max, integer, select, and boolean violations', () => {
        const findings = validateTemplateParameters(card(), {
            power: '1',
            processes: '2.5',
            transient: 'yes',
            fuelMaterial: 'SIC'
        });
        const paths = findings.map((finding) => finding.path);
        expect(paths).toEqual(['power', 'processes', 'transient', 'fuelMaterial']);
        expect(findings[0].message).toContain('at least');
        expect(findings[1].message).toContain('whole number');
        expect(findings[3].message).toContain('one of');
        expect(invalidTemplateParameterFields(findings)).toEqual(new Set(['power', 'processes', 'transient', 'fuelMaterial']));
    });

    it('requires a whole number for integer descriptors', () => {
        const findings = validateTemplateParameters(card(), { ...createTemplateParameterValues(card()), processes: '4' });
        expect(findings).toEqual([]);
        expect(validateTemplateParameters(card(), { ...createTemplateParameterValues(card()), processes: '0' })[0].message).toContain(
            'at least 1'
        );
    });
});

describe('builder request', () => {
    it('sends the selected template id and typed values', () => {
        const values = { ...createTemplateParameterValues(card()), power: '250000000', transient: true, fuelMaterial: 'MOX' };
        const result = buildTemplateCaseRequest(card(), values, createDefaultOpenFOAMForm('/workspace'), {
            workspaceDirectory: '/workspace'
        });
        expect(result.findings).toEqual([]);
        expect(result.request).toMatchObject({
            outputDirectory: '/workspace/openfoam-cases',
            projectName: 'ffn-guided-slab',
            templateId: '2d-fftf',
            workingDirectory: '/workspace',
            parameters: {
                power: 250000000,
                processes: 1,
                transient: true,
                fuelMaterial: 'MOX'
            }
        });
    });

    it('refuses an invalid project name or parameter surface', () => {
        const form = { ...createDefaultOpenFOAMForm('/workspace'), projectName: 'bad name' };
        const result = buildTemplateCaseRequest(card(), { ...createTemplateParameterValues(card()), power: '' }, form);
        expect(result.request).toBeUndefined();
        expect(result.findings.map((finding) => finding.code)).toEqual([
            'openfoam.invalid-project-name',
            'openfoam.invalid-template-parameter'
        ]);
    });

    it('builds with an empty descriptor surface instead of crashing', () => {
        const form = createDefaultOpenFOAMForm('/workspace');
        const result = buildTemplateCaseRequest(card({ parameters: undefined }), {}, form);
        expect(result.request).toMatchObject({ templateId: '2d-fftf', parameters: {} });
    });
});

describe('saved template parameters', () => {
    it('round-trips values through metadata.templateParameters', () => {
        const state = createDefaultOpenFOAMState();
        const values = { ...createTemplateParameterValues(card()), power: '350000000', transient: true };
        const next = applyTemplateValuesToState(state, card(), values);
        expect(next.templateId).toBe('2d-fftf');
        expect(state.templateId).toBe('slab-1d-1g');
        expect(templateParameterValuesFromState(next, card())).toMatchObject({
            power: '350000000',
            transient: true,
            processes: '1',
            fuelMaterial: 'UO2'
        });
    });

    it('falls back to descriptor defaults when the catalog is unavailable', () => {
        const state = createDefaultOpenFOAMState();
        expect(templateParameterValuesFromState(state, undefined)).toEqual({});
    });

    it('keeps the saved FFTF timing and MPI controls aligned with the case parameters', () => {
        const state = createDefaultOpenFOAMState('2d-fftf');
        const fftf = card({
            parameters: [
                PROCESSES,
                TRANSIENT,
                { key: 'endTime', label: 'End time', kind: 'number', defaultValue: 1 },
                { key: 'deltaT', label: 'Time step', kind: 'number', defaultValue: 1 }
            ]
        });
        const next = applyTemplateValuesToState(state, fftf, { endTime: '0.1', deltaT: '0.05', processes: '2', transient: true });
        expect(next.run).toMatchObject({
            endTime: 0.1,
            deltaT: 0.05,
            writeInterval: 0.05,
            processes: 2,
            transient: true,
            adjustTimeStep: true
        });
        expect(state.run).toMatchObject({ endTime: 1, processes: 1 });
    });
});

describe('descriptor build gate', () => {
    it('requires a workspace, an environment, and valid parameters', () => {
        const form = createDefaultOpenFOAMForm('/workspace');
        const values = createTemplateParameterValues(card());
        expect(buildTemplateCaseGate({ template: card(), values, form, busy: false }).reason).toContain('workspace');
        expect(buildTemplateCaseGate({ template: card(), values, form, workspaceDirectory: '/workspace', busy: false }).reason).toContain(
            'Check the environment'
        );
        expect(
            buildTemplateCaseGate({
                template: card(),
                values: { ...values, power: '' },
                form,
                workspaceDirectory: '/workspace',
                environment: readyEnvironment(),
                busy: false
            }).enabled
        ).toBe(false);
        expect(
            buildTemplateCaseGate({
                template: card(),
                values,
                form,
                workspaceDirectory: '/workspace',
                environment: readyEnvironment(),
                busy: false
            }).enabled
        ).toBe(true);
    });

    it('allows exporting a parallel case without MPI', () => {
        const values = { ...createTemplateParameterValues(card()), processes: '4' };
        const gate = buildTemplateCaseGate({
            template: card(),
            values,
            form: createDefaultOpenFOAMForm('/workspace'),
            workspaceDirectory: '/workspace',
            environment: readyEnvironment({ mpiAvailable: false }),
            busy: false
        });
        expect(gate.enabled).toBe(true);
    });

    it('stays serial with the guided action', () => {
        const gate = buildTemplateCaseGate({
            template: card(),
            values: createTemplateParameterValues(card()),
            form: createDefaultOpenFOAMForm('/workspace'),
            workspaceDirectory: '/workspace',
            environment: readyEnvironment(),
            busy: false,
            otherActionBusy: true
        });
        expect(gate.reason).toContain('Wait for the running case action');
    });
});

describe('templateBuildParameters', () => {
    it('omits empty typed values', () => {
        expect(templateBuildParameters(card(), { power: '', processes: '1', transient: false, fuelMaterial: '' })).toEqual({
            processes: 1,
            transient: false
        });
    });
});
