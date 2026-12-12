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
import type { FfnOpenMcDomainCandidate } from '../../common/openfoam-studio-protocol';
import { buildDiscoverDomainsRequest, createOpenMcHandoffForm, openMcZoneRowsFromDomains } from './openfoam-openmc-handoff-model';

function domain(overrides: Partial<FfnOpenMcDomainCandidate> = {}): FfnOpenMcDomainCandidate {
    return { domain: 'Fuel', domainType: 'material', ...overrides };
}

describe('openMcZoneRowsFromDomains', () => {
    it('maps discovered domains to editable zone rows', () => {
        const rows = openMcZoneRowsFromDomains([
            domain({ domain: 'Fuel', zone: 'fuel', fuelFraction: 0.8, fissile: true }),
            domain({ domain: 'Cladding', domainType: 'cell', zone: 'clad', fuelFraction: 0 }),
            domain({ domain: 'Water', domainType: 'universe', fissile: false })
        ]);
        expect(rows.map((row) => [row.domain, row.domainType, row.zone, row.fuelFraction])).toEqual([
            ['Fuel', 'material', 'fuel', '0.8'],
            ['Cladding', 'cell', 'clad', '0'],
            ['Water', 'universe', 'water', '0']
        ]);
        expect(rows.map((row) => row.key)).toEqual(['detected-1', 'detected-2', 'detected-3']);
    });

    it('falls back to the fissile flag and a normalized zone name', () => {
        const rows = openMcZoneRowsFromDomains([
            domain({ domain: 'Fuel Pin No. 1', fissile: true }),
            domain({ domain: '   ', zone: '  ', fissile: false })
        ]);
        expect(rows[0]).toMatchObject({ zone: 'fuel_pin_no_1', fuelFraction: '1' });
        expect(rows[1]).toMatchObject({ zone: 'zone_2', fuelFraction: '0' });
    });

    it('returns no rows for no domains', () => {
        expect(openMcZoneRowsFromDomains([])).toEqual([]);
    });
});

describe('buildDiscoverDomainsRequest', () => {
    it('trims the model, statepoint, and workspace paths', () => {
        const form = createOpenMcHandoffForm('/workspace/case.nuke-openfoam');
        form.modelDirectory = '  /workspace/model  ';
        form.statepointPath = ' /workspace/statepoint.10.h5 ';
        expect(buildDiscoverDomainsRequest(form, ' /workspace ')).toEqual({
            modelDirectory: '/workspace/model',
            statepointPath: '/workspace/statepoint.10.h5',
            workingDirectory: '/workspace'
        });
    });

    it('omits blank optional paths', () => {
        const form = createOpenMcHandoffForm('/workspace/case.nuke-openfoam');
        form.modelDirectory = '   ';
        expect(buildDiscoverDomainsRequest(form)).toEqual({});
    });
});
