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

import { describe, it, expect } from 'vitest';
import { FESTIM_STATE_SCHEMA_VERSION, createDefaultFestimState } from './festim-state-schema';
import { MIGRATIONS, migrateProjectFile, normalizeProjectFile } from './festim-state-migration';

describe('FESTIM state migration', () => {
    it('has no migration steps for the current schema version', () => {
        expect(MIGRATIONS).toEqual({});
    });

    it('passes a current-version project through unchanged', () => {
        const project = { version: FESTIM_STATE_SCHEMA_VERSION, state: createDefaultFestimState() };
        const result = migrateProjectFile(project);
        expect(result.project.version).toBe(FESTIM_STATE_SCHEMA_VERSION);
        expect(result.migratedFrom).toBeUndefined();
    });

    it('rejects an unknown future version', () => {
        const project = { version: '99.0.0', state: createDefaultFestimState() };
        expect(() => migrateProjectFile(project)).toThrow(/Unsupported \.nuke-festim schema version/);
    });

    it('normalizes a project with missing sections', () => {
        const partial = createDefaultFestimState();
        delete (partial as Partial<typeof partial>).subdomains;
        const result = normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state: partial });
        expect(result.project.state.subdomains).toEqual([]);
    });

    it('normalizes the project run configuration on load', () => {
        const missing = createDefaultFestimState();
        delete (missing as Partial<typeof missing>).run;
        expect(normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state: missing }).project.state.run).toEqual({
            processes: 1
        });

        const authored = createDefaultFestimState();
        authored.run = { processes: 4, hosts: [' node1 ', 'node1', 'node2'] };
        expect(normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state: authored }).project.state.run).toEqual({
            processes: 4,
            hosts: ['node1', 'node2']
        });
    });

    it('preserves authored optional sections when normalizing', () => {
        const authored = createDefaultFestimState();
        authored.problemKind = 'discontinuous';
        authored.implicitSpecies = [{ id: 3, name: 'S', subdomains: [1] }];
        authored.traps = [{ id: 4, name: 'trap' }];
        authored.discontinuousProblem = [{ id: 1, name: 'discontinuous' }];
        authored.runtimeCapabilities = { hasRealFunctionSpace: true };
        authored.gasSpecies = [{ id: 5, name: 'H2', initialPressure: 1e5 }];

        const normalized = normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state: authored }).project.state;

        expect(normalized.problemKind).toBe('discontinuous');
        expect(normalized.implicitSpecies).toEqual(authored.implicitSpecies);
        expect(normalized.traps).toEqual(authored.traps);
        expect(normalized.discontinuousProblem).toEqual(authored.discontinuousProblem);
        expect(normalized.runtimeCapabilities).toEqual(authored.runtimeCapabilities);
        expect(normalized.gasSpecies).toEqual(authored.gasSpecies);
    });

    it('round-trips display-unit preferences through normalization', () => {
        const authored = createDefaultFestimState();
        authored.displayUnits = { length: 'mm', concentration: 'mol/m3', energy: 'J', pressure: 'bar', time: 'h' };
        const normalized = normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state: authored }).project.state;
        expect(normalized.displayUnits).toEqual(authored.displayUnits);

        const absent = createDefaultFestimState();
        expect(normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state: absent }).project.state.displayUnits).toBeUndefined();
    });

    it('round-trips run history through normalization', () => {
        const authored = createDefaultFestimState();
        authored.runHistory = [
            {
                id: 1,
                recordedAt: '2026-01-01T00:00:00.000Z',
                label: 'coarse',
                finalTime: 100,
                processes: 1,
                rows: [
                    {
                        exportId: 1,
                        kind: 'TotalVolume',
                        label: 'Hydrogen inventory',
                        unit: 'atoms',
                        filename: 'inventory.csv',
                        latest: 10,
                        min: 0,
                        max: 10,
                        rows: 3,
                        target: 'bulk'
                    }
                ],
                derivedSeries: [
                    {
                        id: 1,
                        name: 'Total flux',
                        unit: 'particles/m²/s',
                        expression: 'left_flux + right_flux',
                        sources: [{ name: 'left_flux', column: 'left', filename: 'left.csv' }],
                        latest: 33,
                        min: 11,
                        max: 33,
                        samples: 3,
                        alignment: 'exact'
                    }
                ]
            }
        ];
        const normalized = normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state: authored }).project.state;
        expect(normalized.runHistory).toEqual(authored.runHistory);
    });
});
