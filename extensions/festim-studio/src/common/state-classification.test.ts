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
import { createDefaultFestimState } from './festim-state-schema';
import { isHeatExportKind, isHeatOnlyProject } from './state-classification';

describe('isHeatOnlyProject', () => {
    it('accepts a heat problem with no species and no coupled problem', () => {
        const state = createDefaultFestimState();
        state.heatProblem.push({ id: 1 });
        expect(isHeatOnlyProject(state)).toBe(true);
    });

    it('rejects a hydrogen case that also authors a heat problem', () => {
        const state = createDefaultFestimState();
        state.heatProblem.push({ id: 1 });
        state.species.push({ id: 1, name: 'H', mobile: true });
        expect(isHeatOnlyProject(state)).toBe(false);
    });

    it('rejects a coupled heat + hydrogen case with no species', () => {
        const state = createDefaultFestimState();
        state.heatProblem.push({ id: 1 });
        state.coupledProblem.push({ id: 1 });
        expect(isHeatOnlyProject(state)).toBe(false);
    });

    it('rejects a case with no heat problem', () => {
        expect(isHeatOnlyProject(createDefaultFestimState())).toBe(false);
        expect(isHeatOnlyProject(undefined)).toBe(false);
    });
});

describe('isHeatExportKind', () => {
    it('accepts the temperature and custom-field exports', () => {
        expect(isHeatExportKind('TemperatureExport')).toBe(true);
        expect(isHeatExportKind('temperature_export')).toBe(true);
        expect(isHeatExportKind('CustomFieldExport')).toBe(true);
        expect(isHeatExportKind('customfield')).toBe(true);
    });

    it('rejects exports that need the hydrogen problem', () => {
        expect(isHeatExportKind('SpeciesExport')).toBe(false);
        expect(isHeatExportKind('TotalVolume')).toBe(false);
        expect(isHeatExportKind('Profile1D')).toBe(false);
        expect(isHeatExportKind('ReactionRateExport')).toBe(false);
        expect(isHeatExportKind('GasPressure')).toBe(false);
    });
});
