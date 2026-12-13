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
import type { OpenFOAMThermalEnergyBudget, OpenFOAMThermalEnergyRequest } from '../../common/openfoam-thermal-integration';
import { thermalEnergyBudgetFromRequest } from '../../common/openfoam-thermal-integration';
import {
    defaultThermalEnergyWindow,
    thermalEnergyBudgetDisabledReason,
    thermalEnergyBudgetStatus,
    thermalEnergyBudgetSummaryRows,
    thermalEnergyCoverageLabel,
    thermalEnergyCoverageGapTerm,
    thermalEnergyGapRows,
    thermalEnergyInterfaceRows,
    thermalEnergyTermRows,
    thermalEnergyWindowState,
    thermalEnergyWriteOptions
} from './openfoam-thermal-energy-budget-model';

const FROM = { id: '10', value: 10, unit: 's' as const };
const TO = { id: '40', value: 40, unit: 's' as const };

function request(overrides: Partial<OpenFOAMThermalEnergyRequest> = {}): OpenFOAMThermalEnergyRequest {
    return {
        scope: { kind: 'region', region: 'slab', regions: ['slab'] },
        interval: { from: FROM, to: TO },
        cadence: { maxStepS: 30, basis: 'saved report schedule every 5 s' },
        terms: [
            {
                id: 'boundary:slab:x0',
                kind: 'external-boundary',
                region: 'slab',
                patch: 'x0',
                unit: 'W',
                source: 'wallHeatFlux history',
                samples: [
                    { timeS: 10, valueW: 10 },
                    { timeS: 20, valueW: 10 },
                    { timeS: 40, valueW: 10 }
                ]
            },
            {
                id: 'source:slab',
                kind: 'volumetric-source',
                region: 'slab',
                unit: 'W',
                source: 'fvOptions inspection',
                zeroBasis: 'No fvOptions source is configured.',
                samples: []
            }
        ],
        inventories: [
            {
                region: 'slab',
                from: { write: FROM, energyJ: 1000, method: 'volume integral of rho Cp (T - T0)', source: '10/slab/T' },
                to: { write: TO, energyJ: 1300, method: 'volume integral of rho Cp (T - T0)', source: '40/slab/T' }
            }
        ],
        tolerance: { absoluteJoules: 1e-9, relativeFraction: 0 },
        ...overrides
    };
}

function budget(overrides: Partial<OpenFOAMThermalEnergyRequest> = {}): OpenFOAMThermalEnergyBudget {
    return thermalEnergyBudgetFromRequest(request(overrides));
}

describe('thermal-energy budget panel model', () => {
    it('orders and deduplicates write options', () => {
        const options = thermalEnergyWriteOptions([
            { id: '40', value: 40, unit: 's' },
            { id: '10', value: 10, unit: 's' },
            { id: '20', value: 20, unit: 's' },
            { id: '20', value: 20, unit: 's' }
        ]);
        expect(options.map((entry) => entry.value)).toEqual(['10', '20', '40']);
        expect(options[0].label).toBe('10 (10 s)');
    });

    it('validates a positive window and refuses an ambiguous one', () => {
        const writes = [FROM, { id: '20', value: 20, unit: 's' as const }, TO];
        const state = thermalEnergyWindowState(writes, '10', '40');
        expect(state.reason).toBeUndefined();
        expect(state.window?.durationS).toBe(30);
        expect(thermalEnergyWindowState(writes, '40', '10').reason).toContain('later');
        expect(thermalEnergyWindowState(writes, '10', '10').reason).toContain('later');
        expect(thermalEnergyWindowState([FROM, { id: '1', value: 1, unit: 'h' as const }], '10', '1').reason).toContain(
            'different time units'
        );
        expect(thermalEnergyWindowState(writes, undefined, '40').reason).toContain('start and end');
        expect(defaultThermalEnergyWindow(writes, '20')).toEqual({ fromWriteId: '10', toWriteId: '20' });
        // An earlier preferred write cannot start a positive interval; use the latest pair.
        expect(defaultThermalEnergyWindow(writes, '10')).toEqual({ fromWriteId: '20', toWriteId: '40' });
    });

    it('reports every gate reason and clears it for valid input', () => {
        const writes = [FROM, TO];
        expect(thermalEnergyBudgetDisabledReason({ writes, busy: true, cadenceSeconds: 1, cadenceBasis: 'schedule' })).toContain('Reading');
        expect(thermalEnergyBudgetDisabledReason({ writes: [FROM], cadenceSeconds: 1, cadenceBasis: 'schedule' })).toContain('two common');
        expect(
            thermalEnergyBudgetDisabledReason({ writes, fromWriteId: '10', toWriteId: '10', cadenceSeconds: 1, cadenceBasis: 'x' })
        ).toContain('later');
        expect(thermalEnergyBudgetDisabledReason({ writes, fromWriteId: '10', toWriteId: '40', cadenceBasis: 'x' })).toContain(
            'maximum integration step'
        );
        expect(thermalEnergyBudgetDisabledReason({ writes, fromWriteId: '10', toWriteId: '40', cadenceSeconds: 1 })).toContain(
            'cadence basis'
        );
        expect(
            thermalEnergyBudgetDisabledReason({
                writes,
                fromWriteId: '10',
                toWriteId: '40',
                cadenceSeconds: 1,
                cadenceBasis: 'schedule',
                canEvaluate: false
            })
        ).toContain('wired');
        expect(
            thermalEnergyBudgetDisabledReason({
                writes,
                fromWriteId: '10',
                toWriteId: '40',
                cadenceSeconds: 1,
                cadenceBasis: 'schedule',
                canEvaluate: true
            })
        ).toBeUndefined();
        expect(
            thermalEnergyBudgetDisabledReason({
                writes: [],
                cadenceSeconds: 0.5,
                cadenceBasis: 'explicit maximum step',
                canEvaluate: true,
                canLoadWrites: true
            })
        ).toBeUndefined();
    });

    it('renders a complete joule budget with units, coverage, and link targets', () => {
        const value = budget();
        expect(thermalEnergyBudgetStatus(value)).toEqual({ label: 'Complete and balanced', tone: 'ok' });
        expect(thermalEnergyCoverageLabel(value)).toContain('Complete coverage');
        expect(thermalEnergyCoverageLabel(value)).toContain('samples');
        expect(thermalEnergyCoverageLabel(value)).toContain('limit 30 s');
        const rows = thermalEnergyBudgetSummaryRows(value);
        expect(rows.find((row) => row.id === 'boundary')?.value).toBe('+300 J');
        expect(rows.find((row) => row.id === 'storage')?.value).toBe('+300 J');
        expect(rows.find((row) => row.id === 'release')?.value).toBe('-300 J');
        expect(rows.find((row) => row.id === 'residual')?.value).toBe('0 J');
        expect(rows.find((row) => row.id === 'tolerance')?.value).toBe('1.0000e-9 J');
        const terms = thermalEnergyTermRows(value);
        const boundary = terms.find((term) => term.id === 'boundary:slab:x0');
        expect(boundary?.value).toBe('+300 J');
        expect(boundary?.counted).toBe('Counted');
        expect(boundary?.coverage).toContain('100%');
        expect(boundary?.link).toMatchObject({ termId: 'boundary:slab:x0', kind: 'boundary', patch: 'x0', from: FROM, to: TO });
        const source = terms.find((term) => term.id === 'source:slab');
        expect(source?.state).toBe('zero');
        expect(source?.coverage).toContain('Declared zero');
        expect(source?.value).toBe('0 J');
        expect(source?.link.kind).toBe('source');
        expect(thermalEnergyGapRows(value)).toEqual([]);
        expect(thermalEnergyInterfaceRows(value)).toEqual([]);
    });

    it('keeps coverage failure separate from an outside-tolerance residual', () => {
        const incomplete = budget({
            terms: [
                {
                    id: 'boundary:slab:x0',
                    kind: 'external-boundary',
                    region: 'slab',
                    patch: 'x0',
                    unit: 'W',
                    source: 'history',
                    samples: [
                        { timeS: 10, valueW: 10 },
                        { timeS: 20, valueW: 10 }
                    ]
                },
                request().terms[1]
            ]
        });
        expect(thermalEnergyBudgetStatus(incomplete).tone).toBe('warning');
        expect(thermalEnergyBudgetStatus(incomplete).label).toBe('Incomplete coverage');
        expect(thermalEnergyBudgetSummaryRows(incomplete).find((row) => row.id === 'residual')?.value).toBe('Not evaluated');
        const gaps = thermalEnergyGapRows(incomplete);
        expect(gaps.some((gap) => gap.id === 'term-endpoints:boundary:slab:x0')).toBe(true);
        expect(gaps.every((gap) => gap.tone === 'warning')).toBe(true);
        expect(thermalEnergyCoverageGapTerm(incomplete.coverage.gaps[0])).toBe('boundary:slab:x0');

        const failed = budget({
            inventories: [
                {
                    region: 'slab',
                    from: { write: FROM, energyJ: 1000, method: 'volume integral', source: '10/slab/T' },
                    to: { write: TO, energyJ: 1000, method: 'volume integral', source: '40/slab/T' }
                }
            ]
        });
        expect(thermalEnergyBudgetStatus(failed)).toEqual({ label: 'Outside tolerance', tone: 'error' });
        expect(thermalEnergyBudgetSummaryRows(failed).find((row) => row.id === 'residual')?.value).toBe('+300 J');
    });

    it('renders interface consistency for a whole-case pair', () => {
        const writes = [FROM, TO];
        const interfaceBudget = thermalEnergyBudgetFromRequest({
            scope: { kind: 'whole-case', regions: ['a', 'b'] },
            interval: { from: FROM, to: TO },
            cadence: { maxStepS: 30, basis: 'endpoint histories' },
            terms: [
                {
                    id: 'boundary:a:wall',
                    kind: 'external-boundary',
                    region: 'a',
                    patch: 'wall',
                    unit: 'W',
                    source: 'history a',
                    samples: [
                        { timeS: 10, valueW: 1 },
                        { timeS: 40, valueW: 1 }
                    ]
                },
                {
                    id: 'boundary:b:wall',
                    kind: 'external-boundary',
                    region: 'b',
                    patch: 'wall',
                    unit: 'W',
                    source: 'history b',
                    samples: [
                        { timeS: 10, valueW: -1 },
                        { timeS: 40, valueW: -1 }
                    ]
                },
                {
                    id: 'boundary:a:a_to_b',
                    kind: 'interface',
                    region: 'a',
                    patch: 'a_to_b',
                    pairId: 'a-b',
                    unit: 'W',
                    source: 'interface a',
                    samples: [
                        { timeS: 10, valueW: 2 },
                        { timeS: 40, valueW: 2 }
                    ]
                },
                {
                    id: 'boundary:b:b_to_a',
                    kind: 'interface',
                    region: 'b',
                    patch: 'b_to_a',
                    pairId: 'a-b',
                    unit: 'W',
                    source: 'interface b',
                    samples: [
                        { timeS: 10, valueW: -2 },
                        { timeS: 40, valueW: -2 }
                    ]
                },
                {
                    id: 'source:a',
                    kind: 'volumetric-source',
                    region: 'a',
                    unit: 'W',
                    source: 'fvOptions inspection',
                    zeroBasis: 'No fvOptions source is configured.',
                    samples: []
                },
                {
                    id: 'source:b',
                    kind: 'volumetric-source',
                    region: 'b',
                    unit: 'W',
                    source: 'fvOptions inspection',
                    zeroBasis: 'No fvOptions source is configured.',
                    samples: []
                }
            ],
            inventories: [
                {
                    region: 'a',
                    from: { write: FROM, energyJ: 0, method: 'volume integral', source: '10/a/T' },
                    to: { write: TO, energyJ: 0, method: 'volume integral', source: '40/a/T' }
                },
                {
                    region: 'b',
                    from: { write: FROM, energyJ: 0, method: 'volume integral', source: '10/b/T' },
                    to: { write: TO, energyJ: 0, method: 'volume integral', source: '40/b/T' }
                }
            ],
            interfaceTolerance: { absoluteJoules: 1e-6, relativeFraction: 0 }
        });
        expect(writes.length).toBe(2);
        const interfaces = thermalEnergyInterfaceRows(interfaceBudget);
        expect(interfaces).toHaveLength(1);
        expect(interfaces[0]).toMatchObject({ pairId: 'a-b', state: 'passed', tone: 'ok' });
        expect(thermalEnergyTermRows(interfaceBudget).filter((term) => term.link.kind === 'interface')).toHaveLength(2);
    });
});
