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
// 3. Neither the name of the copyright holder nor the names of its contributors
//    may be used to endorse or promote products derived from this software
//    without specific prior written permission.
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
import {
    buildSyntheticBinsApplied,
    buildSyntheticPointApplied,
    SYNTHETIC_BINS_MEANING,
    SYNTHETIC_POINT_MEANING,
    syntheticCalculationSource,
    syntheticReferenceSource
} from './reference-fixtures.test-support';
import type {
    AppliedGroup,
    AppliedMember,
    CalculationSeries,
    CalculationSource,
    Issue,
    Meaning,
    Outcome,
    PlotView,
    ReferenceSeries,
    Row,
    Scale
} from './reference-types';
import { REFERENCE_TEXT_LIMITS } from './reference-types';
import { analyseReference } from './reference-analysis';
import {
    canonicalDecimal,
    decodeComparisonSession,
    encodeComparisonSession,
    NUKE_COMPARISON_DEFAULT_APPLICATION_VERSION,
    NUKE_COMPARISON_FORMAT,
    NUKE_COMPARISON_MAX_BYTES,
    NUKE_COMPARISON_VERSION,
    parseCanonicalDecimal
} from './reference-session-codec';

function deepFreeze<T>(value: T): T {
    if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {
        return value;
    }
    Object.freeze(value);
    if (Array.isArray(value)) {
        for (const entry of value) {
            deepFreeze(entry);
        }
        return value;
    }
    for (const entry of Object.values(value as Record<string, unknown>)) {
        deepFreeze(entry);
    }
    return value;
}

function meaningFor(hasUncertainty: boolean, overrides: Partial<Meaning> = {}): Meaning {
    const base = { ...SYNTHETIC_POINT_MEANING };
    if (!hasUncertainty) {
        delete (base as { uncertaintyMeaning?: string }).uncertaintyMeaning;
    }
    return Object.freeze({ ...base, ...overrides });
}

function binsMeaningFor(hasUncertainty: boolean, overrides: Partial<Meaning> = {}): Meaning {
    const base = { ...SYNTHETIC_BINS_MEANING };
    if (!hasUncertainty) {
        delete (base as { uncertaintyMeaning?: string }).uncertaintyMeaning;
    }
    return Object.freeze({ ...base, ...overrides });
}

function pointReference(overrides: Partial<ReferenceSeries> = {}): ReferenceSeries {
    const base = buildSyntheticPointApplied();
    return {
        ...base.reference,
        ...overrides
    } as ReferenceSeries;
}

function pointCalculation(overrides: Partial<CalculationSeries> = {}): CalculationSeries {
    const base = buildSyntheticPointApplied();
    return {
        ...base.calculation,
        ...overrides
    } as CalculationSeries;
}

interface MemberSpec {
    readonly calculation: CalculationSeries;
    readonly slotId?: string;
    readonly mapping?: readonly string[];
    readonly transformations?: string;
}

interface GroupOptions {
    readonly referenceMapping?: readonly string[];
    readonly referenceTransformations?: string;
    readonly revision?: number;
    readonly draftFingerprint?: string;
}

function makeGroup(reference: ReferenceSeries, members: readonly MemberSpec[], options: GroupOptions = {}): AppliedGroup {
    const appliedMembers: AppliedMember[] = members.map((spec, index) => {
        const analysed = analyseReference(reference, spec.calculation);
        if (!analysed.ok) {
            throw new Error(`test fixture analysis failed: ${analysed.issues.map((issue) => issue.message).join('; ')}`);
        }
        return {
            slotId: spec.slotId ?? `slot-secret-${index + 1}`,
            calculation: spec.calculation,
            rows: analysed.value,
            mapping: Object.freeze([...(spec.mapping ?? ['Calculation: x → x, y → y'])]),
            transformations: spec.transformations ?? 'None'
        };
    });
    return deepFreeze({
        reference,
        referenceMapping: Object.freeze([...(options.referenceMapping ?? ['Reference: x → x, y → y'])]),
        referenceTransformations: options.referenceTransformations ?? 'None',
        members: Object.freeze(appliedMembers),
        revision: options.revision ?? 4,
        draftFingerprint: options.draftFingerprint ?? 'draft-fingerprint-secret-abc'
    });
}

function linearView(slotIds: readonly string[], options: Partial<PlotView> = {}): PlotView {
    return {
        metric: 'delta',
        x: { kind: 'linear' },
        overlay: { kind: 'linear' },
        derived: { kind: 'linear' },
        activeId: slotIds[0],
        visibleIds: [...slotIds],
        uncertaintyIds: [],
        ...options
    };
}

function failureIssues(result: Outcome<unknown>): readonly Issue[] {
    expect(result.ok).toBe(false);
    return result.ok ? [] : result.issues;
}

function expectFailed(result: Outcome<unknown>, pattern?: RegExp): readonly Issue[] {
    const issues = failureIssues(result);
    expect(issues.length).toBeGreaterThan(0);
    if (pattern) {
        expect(issues.map((issue) => `${issue.code} ${issue.message}`).join(' | ')).toMatch(pattern);
    }
    return issues;
}

function parseEncoded(text: string): Record<string, any> {
    return JSON.parse(text) as Record<string, any>;
}

function mutateEncoded(text: string, mutate: (record: Record<string, any>) => void): string {
    const record = parseEncoded(text);
    mutate(record);
    return `${JSON.stringify(record, null, 2)}\n`;
}

function assertRowEntriesEqual(actual: readonly Row[], expected: readonly Row[]): void {
    expect(actual).toHaveLength(expected.length);
    for (let index = 0; index < expected.length; index += 1) {
        expect(actual[index].index).toBe(expected[index].index);
        for (const metric of ['delta', 'relative', 'ratio'] as const) {
            expect(actual[index][metric].value).toBe(expected[index][metric].value);
            expect(actual[index][metric].reason ?? null).toBe(expected[index][metric].reason ?? null);
        }
    }
}

function localPointReference(overrides: Partial<ReferenceSeries> = {}): ReferenceSeries {
    return pointReference({
        meaning: meaningFor(true),
        ...overrides
    });
}

function localPointCalculation(hasU: boolean, overrides: Partial<CalculationSeries> = {}): CalculationSeries {
    return pointCalculation({
        meaning: meaningFor(hasU),
        ...(hasU ? { absoluteStandardUncertainty: [0.05, 0.02, 0.03, 0.01] } : { absoluteStandardUncertainty: undefined }),
        ...overrides
    });
}

describe('reference comparison session codec', () => {
    it('canonicalizes binary64 decimal strings losslessly and rejects noncanonical/underflow tokens', () => {
        const values = [
            0,
            -0,
            1,
            -1,
            0.1,
            1e-308,
            Number.MIN_VALUE,
            Number.MAX_VALUE,
            -Number.MAX_VALUE,
            Number.EPSILON,
            0.9999999999999998,
            1.0000000000000002,
            10000,
            10000 + 1e-10,
            1e-7,
            1e21,
            8e-7
        ];
        for (const value of values) {
            const token = canonicalDecimal(value);
            expect(token).toBeDefined();
            if (token === undefined) {
                continue;
            }
            const parsed = parseCanonicalDecimal(token);
            expect(parsed).toBe(value === 0 ? 0 : value);
            if (value !== 0) {
                expect(Object.is(parsed, value)).toBe(true);
            }
            expect(canonicalDecimal(parsed as number)).toBe(token);
            expect(token).not.toContain('e-400');
        }
        expect(canonicalDecimal(-0)).toBe('0');
        expect(canonicalDecimal(Number.NaN)).toBeUndefined();
        expect(canonicalDecimal(Number.POSITIVE_INFINITY)).toBeUndefined();
        expect(canonicalDecimal(Number.NEGATIVE_INFINITY)).toBeUndefined();
        for (const bad of [
            '',
            '01',
            '1.0',
            '+1',
            '-0',
            '.5',
            '1.',
            '1e+07',
            '1e-007',
            '1e-400',
            '1e400',
            'NaN',
            'Infinity',
            ' 1',
            '1 ',
            '5e-3240'
        ]) {
            expect(parseCanonicalDecimal(bad)).toBeUndefined();
        }
        expect(parseCanonicalDecimal('5e-324')).toBe(Number.MIN_VALUE);
        expect(parseCanonicalDecimal('2.5e-324')).toBeUndefined();
        expect(parseCanonicalDecimal(1)).toBeUndefined();
        expect(parseCanonicalDecimal(null)).toBeUndefined();
    });

    it('roundtrips one point comparison with fresh IDs, exact values/masks and no private or cached data', () => {
        const reference = localPointReference({
            source: syntheticReferenceSource({
                id: 'private-ref-id-xyz',
                label: 'Synthetic reference',
                note: 'Invented for tests',
                digest: '1'.repeat(64)
            })
        });
        const calculation = localPointCalculation(false, {
            source: syntheticCalculationSource('csv', {
                id: 'private-calc-id-xyz',
                label: 'Synthetic calculation',
                digest: '2'.repeat(64)
            })
        });
        const group = makeGroup(reference, [{ calculation, slotId: 'slot-secret-abc' }], {
            referenceMapping: ['Reference: x_s → x, reference_V → y, u_V → absolute standard uncertainty'],
            draftFingerprint: 'draft-fingerprint-secret-xyz',
            revision: 9
        });
        const view = linearView(['slot-secret-abc'], {
            metric: 'ratio',
            uncertaintyIds: ['reference']
        });
        const snapshot = JSON.stringify(group);
        const viewSnapshot = JSON.stringify(view);
        const encoded = encodeComparisonSession(group, view);
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        expect(encoded.value.bytes).toBe(new TextEncoder().encode(encoded.value.text).byteLength);
        expect(encoded.value.filename).toMatch(/^[a-z0-9._-]+\.nuke-comparison\.json$/);
        expect(encoded.value.filename).not.toMatch(/[\\/]/);
        expect(encoded.value.filename.length).toBeLessThan(180);
        expect(JSON.stringify(group)).toBe(snapshot);
        expect(JSON.stringify(view)).toBe(viewSnapshot);

        const record = parseEncoded(encoded.value.text);
        expect(record.format).toBe(NUKE_COMPARISON_FORMAT);
        expect(record.version).toBe(NUKE_COMPARISON_VERSION);
        expect(record.application).toEqual({ name: 'NukeIDE', version: NUKE_COMPARISON_DEFAULT_APPLICATION_VERSION });
        expect(Object.keys(record).sort()).toEqual(['application', 'calculations', 'format', 'reference', 'version', 'view']);
        expect(Object.keys(record.reference).sort()).toEqual(
            [
                'citation',
                'digest',
                'evidence',
                'grid',
                'label',
                'mapping',
                'meaning',
                'note',
                'ordinal',
                'role',
                'run',
                'sourceKind',
                'transformations',
                'uncertainty',
                'values'
            ].sort()
        );
        expect(record.reference.ordinal).toBe(0);
        expect(record.calculations).toHaveLength(1);
        expect(record.calculations[0].ordinal).toBe(1);
        expect(record.calculations[0].sourceKind).toBe('csv');
        expect(record.calculations[0].digest).toBe('2'.repeat(64));
        expect(record.calculations[0].run).toBeNull();
        expect(record.calculations[0].uncertainty).toBeNull();
        expect(record.reference.uncertainty).toHaveLength(4);
        expect(record.reference.digest).toBe('1'.repeat(64));
        expect(record.reference.run).toBeNull();
        expect(record.view.active).toBe(1);
        expect(record.view.visible).toEqual([1]);
        expect(record.view.bars).toEqual({ reference: true, calculations: [] });

        for (const forbidden of [
            'private-ref-id-xyz',
            'private-calc-id-xyz',
            'slot-secret-abc',
            'draft-fingerprint-secret-xyz',
            'draftFingerprint',
            'slotId',
            '"rows":',
            '"delta":',
            '"relative":',
            '"ratio":',
            '/tmp',
            'file:',
            'notebook://'
        ]) {
            expect(encoded.value.text).not.toContain(forbidden);
        }
        const keys = new Set<string>();
        const collectKeys = (value: unknown): void => {
            if (Array.isArray(value)) {
                for (const item of value) {
                    collectKeys(item);
                }
            } else if (value !== null && typeof value === 'object') {
                for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
                    keys.add(key);
                    collectKeys(child);
                }
            }
        };
        collectKeys(record);
        expect(keys.has('rows')).toBe(false);
        expect(keys.has('ratio')).toBe(false);
        expect(keys.has('relative')).toBe(false);
        expect(keys.has('delta')).toBe(false);
        expect(keys.has('id')).toBe(false);
        expect(keys.has('slotId')).toBe(false);
        expect(keys.has('draftFingerprint')).toBe(false);

        const decoded = decodeComparisonSession(encoded.value.text, { revision: 12 });
        expect(decoded.ok).toBe(true);
        if (!decoded.ok) {
            return;
        }
        const value = decoded.value;
        expect(Object.isFrozen(value.group)).toBe(true);
        expect(Object.isFrozen(value.group.reference)).toBe(true);
        expect(Object.isFrozen(value.group.reference.values)).toBe(true);
        expect(Object.isFrozen(value.group.members[0].rows)).toBe(true);
        expect(Object.isFrozen(value.view)).toBe(true);
        expect(Object.isFrozen(value.preview)).toBe(true);
        expect(value.group.revision).toBe(12);
        expect(value.group.draftFingerprint).toMatch(/^restored-snapshot-[0-9a-f]{8}$/);
        expect(value.group.draftFingerprint).not.toContain('draft-fingerprint-secret-xyz');
        expect(value.group.reference.source.id).not.toBe('private-ref-id-xyz');
        expect(value.group.members[0].slotId).not.toBe('slot-secret-abc');
        expect(value.group.members[0].calculation.source.id).not.toBe('private-calc-id-xyz');
        expect(value.view.activeId).toBe(value.group.members[0].slotId);
        expect(value.view.visibleIds).toEqual([value.group.members[0].slotId]);
        expect(value.view.uncertaintyIds).toEqual(['reference']);
        expect(value.view.metric).toBe('ratio');
        expect(value.preview).toEqual({
            referenceLabel: 'Synthetic reference',
            calculationLabels: ['Synthetic calculation'],
            rowCount: 4,
            evidence: ['synthetic', 'synthetic'],
            bytes: encoded.value.bytes,
            applicationVersion: NUKE_COMPARISON_DEFAULT_APPLICATION_VERSION
        });
        const encodedBytes = new TextEncoder().encode(encoded.value.text);
        const fromBytes = decodeComparisonSession(encodedBytes);
        expect(fromBytes.ok).toBe(true);
        if (fromBytes.ok) {
            expect(fromBytes.value.preview.bytes).toBe(encodedBytes.byteLength);
            expect(fromBytes.value.preview.referenceLabel).toBe('Synthetic reference');
        }

        const ref = value.group.reference;
        const calc = value.group.members[0].calculation;
        expect(ref.role).toBe('reference');
        expect(calc.role).toBe('calculation');
        expect([...ref.values]).toEqual([...reference.values]);
        expect([...(ref.grid.kind === 'points' ? ref.grid.x : [])]).toEqual([0, 1, 2, 3]);
        expect(ref.meaning).toEqual(reference.meaning);
        expect(calc.meaning).toEqual(calculation.meaning);
        expect(ref.absoluteStandardUncertainty).toEqual([0.2, 0.1, 0, 1e-8]);
        expect(calc.absoluteStandardUncertainty).toBeUndefined();
        expect(ref.source.kind).toBe('csv');
        expect(ref.source.digest).toBe('1'.repeat(64));
        expect(ref.source.label).toBe('Synthetic reference');
        expect(calc.source.kind).toBe('csv');
        if (calc.source.kind === 'csv') {
            expect(calc.source.digest).toBe('2'.repeat(64));
        }
        expect(value.group.referenceMapping).toEqual(['Reference: x_s → x, reference_V → y, u_V → absolute standard uncertainty']);
        expect(value.group.referenceTransformations).toBe('None');
        expect(value.group.members[0].mapping).toEqual(['Calculation: x → x, y → y']);
        expect(value.group.members[0].transformations).toBe('None');
        const fresh = analyseReference(ref, calc);
        expect(fresh.ok).toBe(true);
        if (fresh.ok) {
            assertRowEntriesEqual(value.group.members[0].rows, fresh.value);
        }
        const original = analyseReference(reference, calculation);
        expect(original.ok).toBe(true);
        if (original.ok) {
            assertRowEntriesEqual(value.group.members[0].rows, original.value);
        }
        assertRowEntriesEqual(value.group.members[0].rows, group.members[0].rows);

        const second = decodeComparisonSession(encoded.value.text);
        expect(second.ok).toBe(true);
        if (second.ok) {
            expect(second.value.group.reference.source.id).not.toBe(ref.source.id);
            expect(second.value.group.members[0].slotId).not.toBe(value.group.members[0].slotId);
            expect(second.value.group.members[0].calculation.source.id).not.toBe(calc.source.id);
            expect(second.value.group.draftFingerprint).toBe(value.group.draftFingerprint);
        }

        let nextCounter = 0;
        const custom = decodeComparisonSession(encoded.value.text, { nextId: () => `fresh-id-${++nextCounter}` });
        expect(custom.ok).toBe(true);
        if (custom.ok) {
            const ids = [
                custom.value.group.reference.source.id,
                custom.value.group.members[0].slotId,
                custom.value.group.members[0].calculation.source.id
            ];
            expect(new Set(ids).size).toBe(3);
            expect(ids.every((id) => id.startsWith('fresh-id-'))).toBe(true);
            expect(custom.value.view.activeId).toBe(custom.value.group.members[0].slotId);
        }
    });

    it('roundtrips three bin members with mixed CSV/pin/output, hidden member, Unicode, DOI, zero reference and missing uncertainty', () => {
        const baseBins = buildSyntheticBinsApplied();
        const referenceMeaning = binsMeaningFor(true);
        const reference = {
            ...baseBins.reference,
            meaning: referenceMeaning,
            source: syntheticReferenceSource({
                id: 'private-bin-ref',
                label: ' Référence binaire α ',
                digest: '3'.repeat(64),
                evidence: 'experiment',
                citation: 'Synthetic citation https://doi.org/10.1000/xyz123, Table 1',
                note: 'Invented for tests'
            })
        } as ReferenceSeries;
        const calc1 = {
            ...baseBins.calculation,
            meaning: binsMeaningFor(false),
            values: Object.freeze([9, 6, 0]),
            absoluteStandardUncertainty: undefined,
            source: syntheticCalculationSource('csv', {
                id: 'private-bin-calc-a',
                label: 'Same calc label',
                digest: '4'.repeat(64),
                evidence: 'synthetic'
            })
        } as CalculationSeries;
        const calc2 = {
            ...baseBins.calculation,
            meaning: binsMeaningFor(false),
            values: Object.freeze([11, 4, 1]),
            absoluteStandardUncertainty: undefined,
            source: syntheticCalculationSource('pin', {
                id: 'private-pin-id-777',
                label: 'Same calc label',
                run: 'Run 42 · closed notebook pin',
                evidence: 'simulation'
            })
        } as CalculationSeries;
        const calc3 = {
            ...baseBins.calculation,
            meaning: binsMeaningFor(true),
            values: Object.freeze([8, 8, 2]),
            absoluteStandardUncertainty: Object.freeze([0.1, 0.2, 0.3]),
            source: {
                id: 'private-output-id-999',
                kind: 'output',
                label: 'Unicode calc Ω',
                run: 'Run 43',
                evidence: 'simulation'
            } as CalculationSource
        } as CalculationSeries;
        const group = makeGroup(
            reference,
            [
                { calculation: calc1, slotId: 'secret-slot-a', mapping: ['Calculation: lo_eV → low, hi_eV → high, calc → y'] },
                { calculation: calc2, slotId: 'secret-slot-b', mapping: ['Calculation: single numeric series → x, y'] },
                {
                    calculation: calc3,
                    slotId: 'secret-slot-c',
                    mapping: ['Calculation: lo_eV → low, hi_eV → high, calc → y, u → absolute standard uncertainty'],
                    transformations: 'Synthetic transformation note'
                }
            ],
            {
                referenceMapping: ['Reference: lo_eV → low, hi_eV → high, reference → y, u → absolute standard uncertainty'],
                referenceTransformations: 'None'
            }
        );
        const view: PlotView = {
            metric: 'ratio',
            x: { kind: 'linear' },
            overlay: { kind: 'symlog', constant: 2.5 },
            derived: { kind: 'log10' },
            activeId: 'secret-slot-c',
            visibleIds: ['secret-slot-a', 'secret-slot-c'],
            uncertaintyIds: ['reference', 'secret-slot-c']
        };
        const encoded = encodeComparisonSession(group, view, { applicationVersion: '0.5.0-test.1' });
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        const record = parseEncoded(encoded.value.text);
        expect(record.application.version).toBe('0.5.0-test.1');
        expect(record.reference.ordinal).toBe(0);
        expect(record.calculations.map((entry: Record<string, unknown>) => entry.ordinal)).toEqual([1, 2, 3]);
        expect(record.calculations.map((entry: Record<string, unknown>) => entry.sourceKind)).toEqual(['csv', 'pin', 'output']);
        expect(record.calculations[1].run).toBe('Run 42 · closed notebook pin');
        expect(record.calculations[2].run).toBe('Run 43');
        expect(record.calculations[0].digest).toBe('4'.repeat(64));
        expect(record.calculations[1].digest).toBeNull();
        expect(record.calculations[2].digest).toBeNull();
        expect(record.calculations[0].label).toBe('Same calc label');
        expect(record.calculations[1].label).toBe('Same calc label');
        expect(record.reference.label).toBe('Référence binaire α');
        expect(record.reference.citation).toContain('https://doi.org/10.1000/xyz123');
        expect(record.calculations[2].uncertainty).toEqual(['0.1', '0.2', '0.3']);
        expect(record.calculations[0].uncertainty).toBeNull();
        expect(record.calculations[1].uncertainty).toBeNull();
        expect(record.reference.uncertainty).toEqual(['0.4', '0.1', '0']);
        expect(record.view.overlay).toEqual({ kind: 'symlog', constant: '2.5' });
        expect(record.view.derived).toEqual({ kind: 'log10' });
        expect(record.view.active).toBe(3);
        expect(record.view.visible).toEqual([1, 3]);
        expect(record.view.bars).toEqual({ reference: true, calculations: [3] });
        expect(encoded.value.text).toContain('Same calc label');
        expect(encoded.value.text).not.toContain('private-bin-ref');
        expect(encoded.value.text).not.toContain('private-pin-id-777');
        expect(encoded.value.text).not.toContain('private-output-id-999');
        expect(encoded.value.text).not.toContain('secret-slot-');
        expect(encoded.value.text).not.toContain('draft-fingerprint-secret-abc');

        const decoded = decodeComparisonSession(encoded.value.text, { revision: 3 });
        expect(decoded.ok).toBe(true);
        if (!decoded.ok) {
            return;
        }
        const value = decoded.value;
        expect(value.preview).toEqual({
            referenceLabel: 'Référence binaire α',
            calculationLabels: ['Same calc label', 'Same calc label', 'Unicode calc Ω'],
            rowCount: 3,
            evidence: ['experiment', 'synthetic', 'simulation', 'simulation'],
            bytes: encoded.value.bytes,
            applicationVersion: '0.5.0-test.1'
        });
        expect(value.group.reference.source.label).toBe('Référence binaire α');
        expect(value.group.reference.source.evidence).toBe('experiment');
        expect(value.group.reference.source.citation).toBe('Synthetic citation https://doi.org/10.1000/xyz123, Table 1');
        expect(value.group.reference.meaning.unit).toBe('1/source particle');
        expect(value.group.reference.absoluteStandardUncertainty).toEqual([0.4, 0.1, 0]);
        expect(value.group.members).toHaveLength(3);
        expect([...value.group.members[0].calculation.values]).toEqual([9, 6, 0]);
        expect([...value.group.members[1].calculation.values]).toEqual([11, 4, 1]);
        expect([...value.group.members[2].calculation.values]).toEqual([8, 8, 2]);
        const pinSource = value.group.members[1].calculation.source;
        expect(pinSource.kind).toBe('pin');
        if (pinSource.kind === 'pin') {
            expect(pinSource.run).toBe('Run 42 · closed notebook pin');
        }
        const outputSource = value.group.members[2].calculation.source;
        expect(outputSource.kind).toBe('output');
        if (outputSource.kind === 'output') {
            expect(outputSource.run).toBe('Run 43');
        }
        expect(value.group.members[0].calculation.absoluteStandardUncertainty).toBeUndefined();
        expect(value.group.members[1].calculation.absoluteStandardUncertainty).toBeUndefined();
        expect(value.group.members[2].calculation.absoluteStandardUncertainty).toEqual([0.1, 0.2, 0.3]);
        expect(value.group.members[2].transformations).toBe('Synthetic transformation note');
        const csvSource = value.group.members[0].calculation.source;
        if (csvSource.kind === 'csv') {
            expect(csvSource.digest).toBe('4'.repeat(64));
        }
        if (value.group.reference.source.kind === 'csv') {
            expect(value.group.reference.source.digest).toBe('3'.repeat(64));
        }
        expect(value.group.members[1].calculation.source.label).toBe('Same calc label');
        expect(value.group.members[0].calculation.source.label).toBe('Same calc label');

        const grid = value.group.reference.grid;
        expect(grid.kind).toBe('bins');
        if (grid.kind === 'bins') {
            expect([...grid.low]).toEqual([1, 2, 4]);
            expect([...grid.high]).toEqual([2, 4, 8]);
        }
        expect(value.group.members[0].rows[2].ratio).toEqual({ value: null, reason: 'zero-reference' });
        expect(value.group.members[0].rows[2].relative).toEqual({ value: null, reason: 'zero-reference' });
        expect(value.group.members[2].rows[2].ratio).toEqual({ value: null, reason: 'zero-reference' });

        const freshSlotIds = value.group.members.map((member) => member.slotId);
        expect(new Set(freshSlotIds).size).toBe(3);
        expect(value.view.activeId).toBe(freshSlotIds[2]);
        expect(value.view.visibleIds).toEqual([freshSlotIds[0], freshSlotIds[2]]);
        expect(value.view.uncertaintyIds).toEqual(['reference', freshSlotIds[2]]);
        expect(value.view.x).toEqual({ kind: 'linear' });
        expect(value.view.overlay).toEqual({ kind: 'symlog', constant: 2.5 });
        expect(value.view.derived).toEqual({ kind: 'log10' });
        expect(value.view.metric).toBe('ratio');

        for (let index = 0; index < 3; index += 1) {
            const fresh = analyseReference(value.group.reference, value.group.members[index].calculation);
            expect(fresh.ok).toBe(true);
            if (fresh.ok) {
                assertRowEntriesEqual(value.group.members[index].rows, fresh.value);
            }
            assertRowEntriesEqual(value.group.members[index].rows, group.members[index].rows);
            expect(value.group.members[index].calculation.meaning).toEqual(group.members[index].calculation.meaning);
        }
        expect(value.group.reference.meaning).toEqual(reference.meaning);
    });

    it('ignores private IDs, draft fingerprints, revision and extra fields when encoding', () => {
        const baseRef = localPointReference({
            source: syntheticReferenceSource({ id: 'private-one', digest: 'a'.repeat(64) })
        });
        const baseCalc = localPointCalculation(false, {
            source: syntheticCalculationSource('csv', { id: 'private-calc-one', digest: 'b'.repeat(64) })
        });
        const groupA = makeGroup(baseRef, [{ calculation: baseCalc, slotId: 'slot-one' }], {
            draftFingerprint: 'draft-one',
            revision: 1
        });
        const groupB = makeGroup(
            {
                ...baseRef,
                source: syntheticReferenceSource({ id: 'private-two', digest: 'a'.repeat(64) })
            },
            [
                {
                    calculation: {
                        ...baseCalc,
                        source: syntheticCalculationSource('csv', { id: 'private-calc-two', digest: 'b'.repeat(64) })
                    },
                    slotId: 'slot-two'
                }
            ],
            { draftFingerprint: 'draft-two', revision: 99 }
        );
        const viewA = linearView(['slot-one'], { uncertaintyIds: ['reference'] });
        const viewB = linearView(['slot-two'], { uncertaintyIds: ['reference'] });
        const encodedA = encodeComparisonSession(groupA, viewA);
        const encodedB = encodeComparisonSession(groupB, viewB);
        expect(encodedA.ok).toBe(true);
        expect(encodedB.ok).toBe(true);
        if (!encodedA.ok || !encodedB.ok) {
            return;
        }
        expect(encodedB.value.text).toBe(encodedA.value.text);
        expect(encodedB.value.filename).toBe(encodedA.value.filename);
        expect(encodedA.value.text).not.toContain('UNSELECTED-EXTRA-SECRET');

        const groupWithExtra = { ...groupA, unselectedExtra: 'UNSELECTED-EXTRA-SECRET' } as AppliedGroup;
        const encodedExtra = encodeComparisonSession(groupWithExtra, viewA);
        expect(encodedExtra.ok).toBe(true);
        if (encodedExtra.ok) {
            expect(encodedExtra.value.text).toBe(encodedA.value.text);
            expect(encodedExtra.value.text).not.toContain('UNSELECTED-EXTRA-SECRET');
            expect(encodedExtra.value.text).not.toContain('private-one');
            expect(encodedExtra.value.text).not.toContain('private-calc-one');
            expect(encodedExtra.value.text).not.toContain('slot-one');
        }
    });

    it('preserves identical source labels with distinct digests and ignores extra source fields', () => {
        const reference = localPointReference({
            source: syntheticReferenceSource({
                id: 'private-label-ref',
                label: 'Shared label',
                digest: 'a'.repeat(64)
            })
        });
        const calculation = localPointCalculation(false, {
            source: syntheticCalculationSource('csv', {
                id: 'private-label-calc',
                label: 'Shared label',
                digest: 'b'.repeat(64)
            })
        });
        const group = makeGroup(reference, [{ calculation }]);
        const encoded = encodeComparisonSession(group, linearView(['slot-secret-1']));
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        const record = parseEncoded(encoded.value.text);
        expect(record.reference.label).toBe('Shared label');
        expect(record.reference.digest).toBe('a'.repeat(64));
        expect(record.calculations[0].label).toBe('Shared label');
        expect(record.calculations[0].digest).toBe('b'.repeat(64));
        const decoded = decodeComparisonSession(encoded.value.text);
        expect(decoded.ok).toBe(true);
        if (decoded.ok) {
            expect(decoded.value.group.reference.source.label).toBe('Shared label');
            expect(decoded.value.group.members[0].calculation.source.label).toBe('Shared label');
            if (decoded.value.group.reference.source.kind === 'csv') {
                expect(decoded.value.group.reference.source.digest).toBe('a'.repeat(64));
            }
            const sharedCalcSource = decoded.value.group.members[0].calculation.source;
            if (sharedCalcSource.kind === 'csv') {
                expect(sharedCalcSource.digest).toBe('b'.repeat(64));
            }
            expect(decoded.value.preview.referenceLabel).toBe('Shared label');
            expect(decoded.value.preview.calculationLabels).toEqual(['Shared label']);
        }
        const withExtraSourceFields = {
            ...group,
            reference: {
                ...group.reference,
                source: { ...group.reference.source, extraSourceSecret: 'UNSELECTED-SOURCE-SECRET' }
            }
        } as unknown as AppliedGroup;
        const extraEncoded = encodeComparisonSession(withExtraSourceFields, linearView(['slot-secret-1']));
        if (extraEncoded.ok) {
            expect(extraEncoded.value.text).not.toContain('UNSELECTED-SOURCE-SECRET');
        }
    });

    it('roundtrips extreme finite binary64 values, offsets, tiny residuals and near-unity ratios', () => {
        const x = [10000, 10000 + 1e-10, 10000 + 2e-10];
        const referenceValues = [1e-308, Number.MIN_VALUE, Number.MAX_VALUE];
        const reference = {
            ...localPointReference({
                grid: { kind: 'points', x },
                values: referenceValues,
                absoluteStandardUncertainty: [0, 0, 0],
                meaning: meaningFor(true)
            })
        } as ReferenceSeries;
        const calculation = {
            ...localPointCalculation(true, {
                grid: { kind: 'points', x },
                values: referenceValues,
                absoluteStandardUncertainty: [0, 0, 0],
                meaning: meaningFor(true)
            })
        } as CalculationSeries;
        const group = makeGroup(reference, [{ calculation, slotId: 'slot-extreme' }]);
        const view = linearView(['slot-extreme'], { uncertaintyIds: ['reference'] });
        const encoded = encodeComparisonSession(group, view);
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        const record = parseEncoded(encoded.value.text);
        expect(record.reference.values).toEqual([
            canonicalDecimal(1e-308),
            canonicalDecimal(Number.MIN_VALUE),
            canonicalDecimal(Number.MAX_VALUE)
        ]);
        expect(record.reference.grid.x).toEqual(x.map((value) => canonicalDecimal(value)));
        expect(record.reference.uncertainty).toEqual(['0', '0', '0']);
        const decoded = decodeComparisonSession(encoded.value.text);
        expect(decoded.ok).toBe(true);
        if (!decoded.ok) {
            return;
        }
        expect(decoded.value.group.reference.values[0]).toBe(1e-308);
        expect(decoded.value.group.reference.values[1]).toBe(Number.MIN_VALUE);
        expect(decoded.value.group.reference.values[2]).toBe(Number.MAX_VALUE);
        const grid = decoded.value.group.reference.grid;
        expect(grid.kind).toBe('points');
        if (grid.kind === 'points') {
            expect(grid.x[0]).toBe(10000);
            expect(grid.x[1]).toBe(10000 + 1e-10);
            expect(grid.x[2]).toBe(10000 + 2e-10);
        }

        const nearUnityRef = {
            ...localPointReference({
                grid: { kind: 'points', x: [0, 1, 2, 3] },
                values: [2, 2, 2, 2],
                absoluteStandardUncertainty: undefined,
                meaning: meaningFor(false)
            })
        } as ReferenceSeries;
        const ratios = [0.9999999999999998, 1, 1.0000000000000002, 1 - Number.EPSILON / 2];
        const nearUnityCalc = {
            ...localPointCalculation(false, {
                grid: { kind: 'points', x: [0, 1, 2, 3] },
                values: ratios.map((ratio) => 2 * ratio),
                meaning: meaningFor(false)
            })
        } as CalculationSeries;
        const nearGroup = makeGroup(nearUnityRef, [{ calculation: nearUnityCalc }]);
        const nearEncoded = encodeComparisonSession(nearGroup, linearView(['slot-secret-1'], { metric: 'ratio' }));
        expect(nearEncoded.ok).toBe(true);
        if (!nearEncoded.ok) {
            return;
        }
        const nearDecoded = decodeComparisonSession(nearEncoded.value.text);
        expect(nearDecoded.ok).toBe(true);
        if (!nearDecoded.ok) {
            return;
        }
        for (let index = 0; index < 4; index += 1) {
            expect(nearDecoded.value.group.members[0].rows[index].ratio.value).toBe(nearGroup.members[0].rows[index].ratio.value);
        }
    });

    it('rejects malformed UTF-8, duplicate JSON keys, wrong version/format and unknown or missing keys', () => {
        const reference = localPointReference();
        const calculation = localPointCalculation(false);
        const group = makeGroup(reference, [{ calculation }]);
        const encoded = encodeComparisonSession(group, linearView(['slot-secret-1']));
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        const text = encoded.value.text;
        const bytes = new TextEncoder().encode(text);

        expectFailed(decodeComparisonSession(' '.repeat(NUKE_COMPARISON_MAX_BYTES + 1)), /session-too-large/);
        expectFailed(decodeComparisonSession(new Uint8Array(NUKE_COMPARISON_MAX_BYTES + 1)), /session-too-large/);
        expectFailed(decodeComparisonSession(new Uint8Array([0xff, 0xfe, 0xfd])), /utf8-invalid/);
        const malformed = new Uint8Array([...bytes.slice(0, 8), 0xc3, 0x28, ...bytes.slice(8)]);
        expectFailed(decodeComparisonSession(malformed), /utf8-invalid/);

        const rootDuplicate = text.replace('"format": "nuke-comparison",', '"format": "nuke-comparison",\n  "format": "nuke-comparison",');
        expect(rootDuplicate).not.toBe(text);
        expectFailed(decodeComparisonSession(rootDuplicate), /json-duplicate-key/);
        const nestedDuplicate = text.replace('"metric": "delta",', '"metric": "delta",\n      "metric": "ratio",');
        expect(nestedDuplicate).not.toBe(text);
        expectFailed(decodeComparisonSession(nestedDuplicate), /json-duplicate-key/);

        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.version = 2))), /version-unsupported/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.format = 'other'))), /format-invalid/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.application.name = 'Other'))), /application-invalid/);
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.application.version = '../bad'))),
            /application-invalid/
        );

        const unknownRoot = mutateEncoded(text, (record) => (record.extra = true));
        expectFailed(decodeComparisonSession(unknownRoot), /schema-unknown-key/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.extra = true))), /schema-unknown-key/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.view.extra = true))), /schema-unknown-key/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.view.bars.extra = true))), /schema-unknown-key/);
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.meaning.extra = 'x'))),
            /schema-unknown-key/
        );
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.grid.extra = 1))), /schema-unknown-key/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => delete record.reference.note)), /schema-missing-key/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => delete record.reference.uncertainty)), /schema-missing-key/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => delete record.view.bars.reference)), /schema-missing-key/);
        expectFailed(decodeComparisonSession(''), /json-syntax/);
        expectFailed(decodeComparisonSession('{'), /json-syntax/);
        expectFailed(decodeComparisonSession('[]'), /schema-invalid/);
        expectFailed(decodeComparisonSession('{"a":1,}'), /json-syntax/);
        expectFailed(decodeComparisonSession('{"a":NaN}'), /json-syntax/);
    });

    it('rejects giant or unsafe text, malformed source combinations, ordinals and view contradictions', () => {
        const reference = localPointReference();
        const calculation = localPointCalculation(false);
        const group = makeGroup(reference, [{ calculation }]);
        const encoded = encodeComparisonSession(group, linearView(['slot-secret-1']));
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        const text = encoded.value.text;

        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.label = 'x'.repeat(121)))),
            /text-too-long|source-label-too-long/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.citation = 'x'.repeat(257)))),
            /text-too-long/
        );
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.note = 'x'.repeat(257)))), /text-too-long/);
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.mapping[0] = 'x'.repeat(257)))),
            /text-too-long/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.transformations = 'x'.repeat(257)))),
            /text-too-long/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.label = 'x'.repeat(5000)))),
            /json-string-limit/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.label = '/tmp/secret.csv'))),
            /text-path-like|source-label-path/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.mapping[0] = 'file:///tmp/secret.csv'))),
            /text-path-like/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.note = 'bad\u0007control'))),
            /text-invalid|source-note-control/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.calculations[0].evidence = 'unknown'))),
            /source-evidence-invalid/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.role = 'calculation'))),
            /series-role-invalid/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.sourceKind = 'pin'))),
            /source-kind-invalid/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.digest = 'not-a-digest'))),
            /source-digest-invalid/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.run = 'Run 1'))),
            /source-combination-invalid/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.calculations[0].digest = null))),
            /source-digest-invalid/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.calculations[0].run = 'Run 1'))),
            /source-combination-invalid/
        );
        expectFailed(
            decodeComparisonSession(
                mutateEncoded(text, (record) => {
                    record.calculations[0].sourceKind = 'pin';
                    record.calculations[0].digest = null;
                    record.calculations[0].run = null;
                })
            ),
            /source-run-required/
        );
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.ordinal = 1))), /ordinal-invalid/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.calculations[0].ordinal = 2))), /ordinal-invalid/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.view.active = 0))), /view-active-invalid/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.view.active = 2))), /view-active-invalid/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.view.visible = []))), /view-ordinal-invalid/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.view.visible = [1, 1]))), /view-ordinal-duplicate/);
        // An active ordinal not listed in visible is contradictory.
        const twoMemberGroup = makeGroup(localPointReference({ absoluteStandardUncertainty: undefined, meaning: meaningFor(false) }), [
            { calculation: localPointCalculation(false), slotId: 'slot-a' },
            {
                calculation: localPointCalculation(false, {
                    source: syntheticCalculationSource('csv', { digest: 'c'.repeat(64), label: 'Second calculation' })
                }),
                slotId: 'slot-b'
            }
        ]);
        const twoView = linearView(['slot-a', 'slot-b'], { activeId: 'slot-b' });
        const twoEncoded = encodeComparisonSession(twoMemberGroup, twoView);
        expect(twoEncoded.ok).toBe(true);
        if (twoEncoded.ok) {
            expectFailed(
                decodeComparisonSession(
                    mutateEncoded(twoEncoded.value.text, (record) => {
                        record.view.visible = [1];
                        record.view.active = 2;
                    })
                ),
                /view-active-hidden/
            );
            expectFailed(
                decodeComparisonSession(mutateEncoded(twoEncoded.value.text, (record) => (record.view.bars.calculations = [1, 1]))),
                /view-ordinal-duplicate/
            );
            expectFailed(
                decodeComparisonSession(
                    mutateEncoded(twoEncoded.value.text, (record) => {
                        record.view.bars.calculations = [1];
                    })
                ),
                /view-bars-unavailable/
            );
            expectFailed(
                decodeComparisonSession(mutateEncoded(twoEncoded.value.text, (record) => (record.view.bars.reference = true))),
                /view-bars-unavailable/
            );
        }
        const encodeBadBars = encodeComparisonSession(group, linearView(['slot-secret-1'], { uncertaintyIds: ['calculation'] }));
        expectFailed(encodeBadBars, /view-bars-unavailable/);
    });

    it('rejects incomplete/contradictory uncertainty, malformed numbers/grids and 201 rows', () => {
        const reference = localPointReference();
        const calculation = localPointCalculation(false);
        const group = makeGroup(reference, [{ calculation }]);
        const encoded = encodeComparisonSession(group, linearView(['slot-secret-1'], { uncertaintyIds: ['reference'] }));
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        const text = encoded.value.text;

        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.uncertainty = ['0.2', '0.1', '0']))),
            /uncertainty-incomplete/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.uncertainty = ['0.2', '0.1', '0', '1e-8', '0']))),
            /uncertainty-incomplete/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => delete record.reference.meaning.uncertaintyMeaning)),
            /uncertainty-meaning-required/
        );
        expectFailed(
            decodeComparisonSession(
                mutateEncoded(text, (record) => {
                    record.reference.uncertainty = null;
                    record.reference.meaning.uncertaintyMeaning = 'absolute-standard';
                })
            ),
            /uncertainty-meaning-unexpected/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.meaning.uncertaintyMeaning = 'percent'))),
            /uncertainty-meaning-invalid/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.uncertainty[0] = '-0.2'))),
            /uncertainty-negative/
        );
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.values[0] = '1e-400'))), /decimal-invalid/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.values[0] = '1.0'))), /decimal-invalid/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.values[0] = 2))), /decimal-invalid/);
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.grid.x[1] = '0'))), /grid-not-increasing/);
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.grid.x = ['0', '1', '2', '3', '4']))),
            /series-values-length/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.values = ['2', '0', '-4', '0.000001', '5']))),
            /series-too-many-rows|series-values-length|grid/
        );

        const binsBase = buildSyntheticBinsApplied();
        const referenceBins = {
            ...binsBase.reference,
            meaning: binsMeaningFor(true),
            source: syntheticReferenceSource({ id: 'bin-ref', digest: '3'.repeat(64) })
        } as ReferenceSeries;
        const calcBins = {
            ...binsBase.calculation,
            meaning: binsMeaningFor(false),
            absoluteStandardUncertainty: undefined,
            source: syntheticCalculationSource('csv', { digest: '4'.repeat(64) })
        } as CalculationSeries;
        const binsGroup = makeGroup(referenceBins, [{ calculation: calcBins }]);
        const binsEncoded = encodeComparisonSession(binsGroup, linearView(['slot-secret-1']));
        expect(binsEncoded.ok).toBe(true);
        if (binsEncoded.ok) {
            expectFailed(
                decodeComparisonSession(mutateEncoded(binsEncoded.value.text, (record) => (record.reference.grid.low[1] = '3'))),
                /grid-bins-not-contiguous|grid-bin width|grid-bins-ascending/
            );
            expectFailed(
                decodeComparisonSession(
                    mutateEncoded(binsEncoded.value.text, (record) => {
                        record.reference.grid.low = ['1', '2', '4', '8'];
                        record.reference.grid.high = ['2', '4', '8', '9'];
                        record.reference.values = ['10', '5', '0', '1'];
                        record.reference.uncertainty = ['0.4', '0.1', '0', '0'];
                    })
                ),
                /compare-row-count-mismatch|series-too-many-rows|grid/
            );
        }

        const tooMany = Array.from({ length: 201 }, (_value, index) => index);
        const tooManyRef = {
            ...localPointReference({
                grid: { kind: 'points', x: tooMany },
                values: tooMany.map(() => 1),
                absoluteStandardUncertainty: undefined,
                meaning: meaningFor(false)
            })
        } as ReferenceSeries;
        const tooManyCalc = {
            ...localPointCalculation(false, {
                grid: { kind: 'points', x: tooMany },
                values: tooMany.map(() => 2),
                meaning: meaningFor(false)
            })
        } as CalculationSeries;
        let tooManyGroup: AppliedGroup | undefined;
        try {
            tooManyGroup = makeGroup(tooManyRef, [{ calculation: tooManyCalc }]);
        } catch {
            tooManyGroup = undefined;
        }
        if (tooManyGroup) {
            expectFailed(encodeComparisonSession(tooManyGroup, linearView(['slot-secret-1'])), /too-many-rows|at most 200/);
        }
        const decodedTooMany = mutateEncoded(text, (record) => {
            record.reference.grid.x = tooMany.map((value) => String(value));
            record.reference.values = tooMany.map(() => '1');
            record.reference.uncertainty = null;
            record.reference.meaning.uncertaintyMeaning = undefined;
            record.calculations[0].grid.x = tooMany.map((value) => String(value));
            record.calculations[0].values = tooMany.map(() => '2');
        });
        expectFailed(decodeComparisonSession(decodedTooMany), /at most 200|series-too-many-rows/);
    });

    it('rejects log10-invalid visible and hidden data, endpoints, coordinates and metrics while allowing symlog', () => {
        const positiveRef = {
            ...localPointReference({
                grid: { kind: 'points', x: [1, 2, 3] },
                values: [2, 4, 6],
                absoluteStandardUncertainty: undefined,
                meaning: meaningFor(false)
            })
        } as ReferenceSeries;
        const positiveCalc = {
            ...localPointCalculation(false, {
                grid: { kind: 'points', x: [1, 2, 3] },
                values: [2.5, 4.5, 6.5],
                meaning: meaningFor(false)
            })
        } as CalculationSeries;
        const positiveGroup = makeGroup(positiveRef, [{ calculation: positiveCalc, slotId: 'slot-positive' }]);
        const linear = linearView(['slot-positive']);
        const linearEncoded = encodeComparisonSession(positiveGroup, linear);
        expect(linearEncoded.ok).toBe(true);
        if (!linearEncoded.ok) {
            return;
        }
        const positiveLogEncoded = encodeComparisonSession(positiveGroup, {
            ...linear,
            overlay: { kind: 'log10' } satisfies Scale
        });
        expect(positiveLogEncoded.ok).toBe(true);
        const hiddenMemberGroup = makeGroup(positiveRef, [
            { calculation: positiveCalc, slotId: 'slot-visible' },
            {
                calculation: {
                    ...positiveCalc,
                    values: Object.freeze([-1, 4, 6]),
                    source: syntheticCalculationSource('csv', { digest: 'c'.repeat(64), label: 'Hidden calc' })
                } as CalculationSeries,
                slotId: 'slot-hidden'
            }
        ]);
        const hiddenView = linearView(['slot-visible']);
        const hiddenEncoded = encodeComparisonSession(hiddenMemberGroup, hiddenView);
        expect(hiddenEncoded.ok).toBe(true);
        if (hiddenEncoded.ok) {
            expectFailed(
                decodeComparisonSession(
                    mutateEncoded(hiddenEncoded.value.text, (record) => {
                        record.view.overlay = { kind: 'log10' };
                    })
                ),
                /nonpositive-log-sample|calculation-2|row 1/
            );
        }

        const endpointRef = {
            ...positiveRef,
            absoluteStandardUncertainty: [0.2, 5, 0.2],
            meaning: meaningFor(true)
        } as ReferenceSeries;
        const endpointGroup = makeGroup(endpointRef, [{ calculation: positiveCalc, slotId: 'slot-endpoint' }]);
        const endpointHiddenBarsView: PlotView = {
            ...linearView(['slot-endpoint'], { overlay: { kind: 'log10' } }),
            uncertaintyIds: []
        };
        const endpointHiddenEncoded = encodeComparisonSession(endpointGroup, endpointHiddenBarsView);
        expect(endpointHiddenEncoded.ok).toBe(true);
        if (endpointHiddenEncoded.ok) {
            expect(parseEncoded(endpointHiddenEncoded.value.text).reference.uncertainty).toEqual(['0.2', '5', '0.2']);
            const decodedHidden = decodeComparisonSession(endpointHiddenEncoded.value.text);
            expect(decodedHidden.ok).toBe(true);
            if (decodedHidden.ok) {
                expect(decodedHidden.value.view.overlay).toEqual({ kind: 'log10' });
                expect(decodedHidden.value.view.uncertaintyIds).toEqual([]);
                expect(decodedHidden.value.group.reference.absoluteStandardUncertainty).toEqual([0.2, 5, 0.2]);
            }
        }
        expectFailed(
            encodeComparisonSession(
                endpointGroup,
                linearView(['slot-endpoint'], { overlay: { kind: 'log10' }, uncertaintyIds: ['reference'] })
            ),
            /nonpositive-log-sample|lower-endpoint|row 2/
        );
        const endpointEncoded = encodeComparisonSession(endpointGroup, linearView(['slot-endpoint']));
        expect(endpointEncoded.ok).toBe(true);
        if (endpointEncoded.ok) {
            // Hidden bars remain valid under log10 on decode; enabling them rejects the negative endpoint.
            const hiddenDecoded = decodeComparisonSession(
                mutateEncoded(endpointEncoded.value.text, (record) => {
                    record.view.overlay = { kind: 'log10' };
                })
            );
            expect(hiddenDecoded.ok).toBe(true);
            if (hiddenDecoded.ok) {
                expect(hiddenDecoded.value.view.overlay).toEqual({ kind: 'log10' });
                expect(hiddenDecoded.value.view.uncertaintyIds).toEqual([]);
            }
            expectFailed(
                decodeComparisonSession(
                    mutateEncoded(endpointEncoded.value.text, (record) => {
                        record.view.overlay = { kind: 'log10' };
                        record.view.bars.reference = true;
                    })
                ),
                /nonpositive-log-sample|reference|lower-endpoint/
            );
        }
        const calculationEndpointCalc = {
            ...positiveCalc,
            absoluteStandardUncertainty: [6.5, 6.5, 6.5],
            meaning: meaningFor(true)
        } as CalculationSeries;
        const calculationEndpointGroup = makeGroup(positiveRef, [{ calculation: calculationEndpointCalc, slotId: 'slot-calc-endpoint' }]);
        const calculationHiddenBarsView: PlotView = {
            ...linearView(['slot-calc-endpoint'], { overlay: { kind: 'log10' } }),
            uncertaintyIds: []
        };
        const calculationHiddenEncoded = encodeComparisonSession(calculationEndpointGroup, calculationHiddenBarsView);
        expect(calculationHiddenEncoded.ok).toBe(true);
        if (calculationHiddenEncoded.ok) {
            const decodedCalcHidden = decodeComparisonSession(calculationHiddenEncoded.value.text);
            expect(decodedCalcHidden.ok).toBe(true);
            if (decodedCalcHidden.ok) {
                expect(decodedCalcHidden.value.view.overlay).toEqual({ kind: 'log10' });
                expect(decodedCalcHidden.value.view.uncertaintyIds).toEqual([]);
                expect(decodedCalcHidden.value.group.members[0].calculation.absoluteStandardUncertainty).toEqual([6.5, 6.5, 6.5]);
            }
        }
        expectFailed(
            encodeComparisonSession(
                calculationEndpointGroup,
                linearView(['slot-calc-endpoint'], { overlay: { kind: 'log10' }, uncertaintyIds: ['calculation'] })
            ),
            /nonpositive-log-sample|lower-endpoint|row 1/
        );

        const zeroXRef = {
            ...positiveRef,
            grid: { kind: 'points', x: [0, 1, 2] }
        } as ReferenceSeries;
        const zeroXCalc = {
            ...positiveCalc,
            grid: { kind: 'points', x: [0, 1, 2] }
        } as CalculationSeries;
        const zeroXGroup = makeGroup(zeroXRef, [{ calculation: zeroXCalc }]);
        expectFailed(
            encodeComparisonSession(zeroXGroup, linearView(['slot-secret-1'], { x: { kind: 'log10' } })),
            /nonpositive-log-sample|coordinate|row 1/
        );

        const binsBase = buildSyntheticBinsApplied();
        const zeroBinRef = {
            ...binsBase.reference,
            grid: { kind: 'bins', low: [0, 1, 2], high: [1, 2, 3] },
            values: [2, 4, 6],
            absoluteStandardUncertainty: [0.1, 0.1, 0.1],
            meaning: binsMeaningFor(true)
        } as ReferenceSeries;
        const zeroBinCalc = {
            ...binsBase.calculation,
            grid: { kind: 'bins', low: [0, 1, 2], high: [1, 2, 3] },
            values: [2.1, 4.1, 6.1],
            absoluteStandardUncertainty: undefined,
            meaning: binsMeaningFor(false)
        } as CalculationSeries;
        const zeroBinGroup = makeGroup(zeroBinRef, [{ calculation: zeroBinCalc }]);
        expectFailed(
            encodeComparisonSession(zeroBinGroup, linearView(['slot-secret-1'], { x: { kind: 'log10' } })),
            /nonpositive-log-sample|lower-bound|row 1/
        );

        const negativeDeltaRef = {
            ...positiveRef,
            values: [2, 5, 6]
        } as ReferenceSeries;
        const negativeDeltaCalc = {
            ...positiveCalc,
            values: [2, 4, 7]
        } as CalculationSeries;
        const negativeDeltaGroup = makeGroup(negativeDeltaRef, [{ calculation: negativeDeltaCalc }]);
        expectFailed(
            encodeComparisonSession(negativeDeltaGroup, linearView(['slot-secret-1'], { metric: 'delta', derived: { kind: 'log10' } })),
            /nonpositive-log-sample|metric|row 3/
        );

        const symlogEncoded = encodeComparisonSession(endpointGroup, {
            ...linearView(['slot-endpoint']),
            overlay: { kind: 'symlog', constant: 0.5 }
        });
        expect(symlogEncoded.ok).toBe(true);
        if (symlogEncoded.ok) {
            const decodedSymlog = decodeComparisonSession(symlogEncoded.value.text);
            expect(decodedSymlog.ok).toBe(true);
            if (decodedSymlog.ok) {
                expect(decodedSymlog.value.view.overlay).toEqual({ kind: 'symlog', constant: 0.5 });
            }
        }
        expectFailed(
            encodeComparisonSession(endpointGroup, {
                ...linearView(['slot-endpoint']),
                overlay: { kind: 'symlog', constant: 0 }
            }),
            /view-scale-invalid|symlog/
        );
    });

    it('rejects invalid encoding inputs, mutated cached rows, too many members and unsafe/overlong fields', () => {
        const reference = localPointReference();
        const calculation = localPointCalculation(false);
        const group = makeGroup(reference, [{ calculation }]);
        const view = linearView(['slot-secret-1']);

        const tamperedRowsGroup = {
            ...group,
            members: [
                {
                    ...group.members[0],
                    rows: group.members[0].rows.map((row, index) => (index === 0 ? { ...row, ratio: { value: 99 } } : row))
                }
            ]
        } as AppliedGroup;
        expectFailed(encodeComparisonSession(tamperedRowsGroup, view), /group-rows-inconsistent/);

        const zeroMembers = { ...group, members: [] } as unknown as AppliedGroup;
        expectFailed(encodeComparisonSession(zeroMembers, view), /group-members-invalid/);
        const fourMembers = {
            ...group,
            members: [0, 1, 2, 3].map((index) => ({
                ...group.members[0],
                slotId: `slot-${index}`
            }))
        } as unknown as AppliedGroup;
        expectFailed(encodeComparisonSession(fourMembers, view), /group-members-invalid/);

        const badLabelRef = {
            ...reference,
            source: syntheticReferenceSource({ id: 'private', label: '/tmp/secret.csv', digest: '1'.repeat(64) })
        } as ReferenceSeries;
        const badLabelGroup = { ...group, reference: badLabelRef } as AppliedGroup;
        expectFailed(encodeComparisonSession(badLabelGroup, view), /source-label-path|text-path-like/);

        const badDigestRef = {
            ...reference,
            source: syntheticReferenceSource({ id: 'private', digest: 'short' })
        } as ReferenceSeries;
        expectFailed(encodeComparisonSession({ ...group, reference: badDigestRef } as AppliedGroup, view), /source-digest-invalid/);
        expectFailed(encodeComparisonSession(group, { ...view, overlay: { kind: 'symlog', constant: Number.NaN } }), /view-scale-invalid/);
        expectFailed(encodeComparisonSession(group, { ...view, activeId: 'unknown' }), /view-active-invalid/);
        expectFailed(encodeComparisonSession(group, { ...view, visibleIds: [] }), /view-visible-invalid/);
        expectFailed(encodeComparisonSession(group, { ...view, uncertaintyIds: ['reference', 'reference'] }), /view-bars-duplicate/);
        expectFailed(encodeComparisonSession(group, { ...view, uncertaintyIds: ['calculation'] }), /view-bars-unavailable/);
        expectFailed(encodeComparisonSession(group, view, { applicationVersion: '../bad' }), /application-invalid/);
        const longMappingGroup = {
            ...group,
            referenceMapping: ['x'.repeat(REFERENCE_TEXT_LIMITS.maxMappingSummary + 1)]
        } as AppliedGroup;
        expectFailed(encodeComparisonSession(longMappingGroup, view), /text-too-long/);
    });

    it('returns all-or-nothing failures without mutating inputs and preserves DOI/unit text', () => {
        const reference = localPointReference({
            source: syntheticReferenceSource({
                id: 'private-doi-ref',
                label: 'Référence · unité',
                digest: '1'.repeat(64),
                evidence: 'published-calculation',
                citation: 'Synthetic DOI reference https://doi.org/10.1000/abc.def, Table 2',
                note: 'Unit µ/source · é'
            }),
            meaning: meaningFor(true, { unit: 'µ/source · é', quantity: 'Signal · α' })
        });
        const calculation = localPointCalculation(false, {
            meaning: meaningFor(false, { unit: 'µ/source · é', quantity: 'Signal · α' }),
            source: syntheticCalculationSource('csv', { id: 'private-doi-calc', digest: '2'.repeat(64) })
        });
        const group = makeGroup(reference, [{ calculation }]);
        const view = linearView(['slot-secret-1'], { uncertaintyIds: ['reference'] });
        const encoded = encodeComparisonSession(group, view);
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        expect(encoded.value.text).toContain('https://doi.org/10.1000/abc.def');
        expect(encoded.value.text).toContain('µ/source · é');
        const decoded = decodeComparisonSession(encoded.value.text);
        expect(decoded.ok).toBe(true);
        if (decoded.ok) {
            expect(decoded.value.group.reference.source.citation).toBe('Synthetic DOI reference https://doi.org/10.1000/abc.def, Table 2');
            expect(decoded.value.group.reference.meaning.unit).toBe('µ/source · é');
            expect(decoded.value.group.reference.meaning.quantity).toBe('Signal · α');
        }

        const invalidText = mutateEncoded(encoded.value.text, (record) => {
            record.reference.values[0] = 'bad';
        });
        const before = new Uint8Array(new TextEncoder().encode(invalidText));
        const beforeCopy = new Uint8Array(before);
        const failed = decodeComparisonSession(before);
        expect(failed.ok).toBe(false);
        expect(Array.from(before)).toEqual(Array.from(beforeCopy));
        expect(before).toEqual(beforeCopy);
    });

    it('rejects empty, arbitrary, malformed and duplicate mapping summaries on encode and decode', () => {
        const reference = localPointReference();
        const calculation = localPointCalculation(false);
        const group = makeGroup(reference, [{ calculation, slotId: 'slot-mapping' }]);
        const view = linearView(['slot-mapping']);
        const encoded = encodeComparisonSession(group, view);
        expect(encoded.ok).toBe(true);
        if (!encoded.ok) {
            return;
        }
        const text = encoded.value.text;
        expectFailed(decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.mapping = []))), /mapping-empty/);
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.mapping = ['totally arbitrary not a mapping line']))),
            /mapping-invalid/
        );
        expectFailed(
            decodeComparisonSession(
                mutateEncoded(text, (record) => (record.reference.mapping = ['Reference: totally arbitrary not a mapping line']))
            ),
            /mapping-invalid/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.mapping = ['Reference: x → x']))),
            /mapping-invalid/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.calculations[0].mapping = ['Reference: x → x, y → y']))),
            /mapping-invalid/
        );
        expectFailed(
            decodeComparisonSession(
                mutateEncoded(text, (record) => (record.reference.mapping = ['Reference: x → x, y → y', 'Reference: x → x, y → y']))
            ),
            /mapping-duplicate/
        );
        expectFailed(
            decodeComparisonSession(mutateEncoded(text, (record) => (record.reference.mapping = ['Reference: ? → x, y → y']))),
            /mapping-invalid/
        );

        expectFailed(encodeComparisonSession({ ...group, referenceMapping: [] } as AppliedGroup, view), /mapping-empty/);
        expectFailed(
            encodeComparisonSession({ ...group, referenceMapping: ['totally arbitrary not a mapping line'] } as AppliedGroup, view),
            /mapping-invalid/
        );
        const emptyMemberMapping = {
            ...group,
            members: [{ ...group.members[0], mapping: [] }]
        } as AppliedGroup;
        expectFailed(encodeComparisonSession(emptyMemberMapping, view), /mapping-empty/);
        const badMemberMapping = {
            ...group,
            members: [{ ...group.members[0], mapping: ['Calculation: x → x, y → y, unexpected'] }]
        } as AppliedGroup;
        expectFailed(encodeComparisonSession(badMemberMapping, view), /mapping-invalid/);
    });

    it('rejects duplicate source and mapping identities across reference and calculations while allowing distinct attribution', () => {
        const digestA = 'a'.repeat(64);
        const digestB = 'b'.repeat(64);
        const digestC = 'c'.repeat(64);
        const reference = localPointReference({
            source: syntheticReferenceSource({ id: 'private-ref-duplicate', label: 'Reference A', digest: digestA })
        });
        const calculationSameReference = localPointCalculation(false, {
            source: syntheticCalculationSource('csv', {
                id: 'private-calc-duplicate',
                label: 'Calculation A',
                digest: digestA
            })
        });
        const referenceDuplicateGroup = makeGroup(reference, [
            { calculation: calculationSameReference, slotId: 'slot-private-reference-dup' }
        ]);
        expectFailed(encodeComparisonSession(referenceDuplicateGroup, linearView(['slot-private-reference-dup'])), /identical-source/);

        const calculationDistinct = localPointCalculation(false, {
            source: syntheticCalculationSource('csv', {
                id: 'private-calc-distinct',
                label: 'Calculation B',
                digest: digestB
            })
        });
        const validGroup = makeGroup(reference, [{ calculation: calculationDistinct, slotId: 'slot-valid' }]);
        const validEncoded = encodeComparisonSession(validGroup, linearView(['slot-valid']));
        expect(validEncoded.ok).toBe(true);
        if (!validEncoded.ok) {
            return;
        }
        expectFailed(
            decodeComparisonSession(
                mutateEncoded(validEncoded.value.text, (record) => {
                    record.calculations[0].digest = digestA;
                    record.calculations[0].mapping = ['Calculation: x  →  x , y → y'];
                })
            ),
            /identical-source/
        );

        const sameCalculationSource = (label: string) =>
            localPointCalculation(false, {
                source: syntheticCalculationSource('csv', { label, digest: digestB })
            });
        const duplicateCalculationsGroup = makeGroup(reference, [
            { calculation: sameCalculationSource('Calculation 1'), slotId: 'slot-calc-1' },
            { calculation: sameCalculationSource('Calculation 2'), slotId: 'slot-calc-2' }
        ]);
        expectFailed(encodeComparisonSession(duplicateCalculationsGroup, linearView(['slot-calc-1', 'slot-calc-2'])), /identical-source/);

        const twoCalculationsGroup = makeGroup(reference, [
            {
                calculation: localPointCalculation(false, {
                    source: syntheticCalculationSource('csv', { label: 'Calculation 1', digest: digestB })
                }),
                slotId: 'slot-calc-1'
            },
            {
                calculation: localPointCalculation(false, {
                    source: syntheticCalculationSource('csv', { label: 'Calculation 2', digest: digestC })
                }),
                slotId: 'slot-calc-2'
            }
        ]);
        const twoEncoded = encodeComparisonSession(twoCalculationsGroup, linearView(['slot-calc-1', 'slot-calc-2']));
        expect(twoEncoded.ok).toBe(true);
        if (twoEncoded.ok) {
            expectFailed(
                decodeComparisonSession(
                    mutateEncoded(twoEncoded.value.text, (record) => {
                        record.calculations[1].digest = digestB;
                        record.calculations[1].mapping = ['Calculation: x → x, y → y'];
                    })
                ),
                /identical-source|Calculations 1 and 2/
            );
        }

        const sharedLabelReference = localPointReference({
            source: syntheticReferenceSource({ label: 'Shared label', digest: digestA })
        });
        const sharedLabelGroup = makeGroup(sharedLabelReference, [
            {
                calculation: localPointCalculation(false, {
                    source: syntheticCalculationSource('csv', { label: 'Shared label', digest: digestB })
                }),
                slotId: 'slot-shared-1'
            },
            {
                calculation: localPointCalculation(false, {
                    source: syntheticCalculationSource('csv', { label: 'Shared label', digest: digestC })
                }),
                slotId: 'slot-shared-2'
            }
        ]);
        const sharedLabelEncoded = encodeComparisonSession(sharedLabelGroup, linearView(['slot-shared-1', 'slot-shared-2']));
        expect(sharedLabelEncoded.ok).toBe(true);
        if (sharedLabelEncoded.ok) {
            expect(decodeComparisonSession(sharedLabelEncoded.value.text).ok).toBe(true);
        }

        const pinCalculation = (run: string, label = 'Pinned run') =>
            localPointCalculation(false, {
                source: syntheticCalculationSource('pin', { label, run })
            });
        const distinctPinRuns = makeGroup(reference, [
            { calculation: pinCalculation('Run 1'), slotId: 'slot-pin-1' },
            { calculation: pinCalculation('Run 2'), slotId: 'slot-pin-2' }
        ]);
        const distinctPinEncoded = encodeComparisonSession(distinctPinRuns, linearView(['slot-pin-1', 'slot-pin-2']));
        expect(distinctPinEncoded.ok).toBe(true);
        if (distinctPinEncoded.ok) {
            expect(decodeComparisonSession(distinctPinEncoded.value.text).ok).toBe(true);
            expectFailed(
                decodeComparisonSession(
                    mutateEncoded(distinctPinEncoded.value.text, (record) => {
                        record.calculations[1].run = 'Run 1';
                        record.calculations[1].label = 'Pinned run';
                    })
                ),
                /identical-source|Calculations 1 and 2/
            );
        }
        const duplicatePinRuns = makeGroup(reference, [
            { calculation: pinCalculation('Run 1'), slotId: 'slot-pin-1' },
            { calculation: pinCalculation('Run 1'), slotId: 'slot-pin-2' }
        ]);
        expectFailed(encodeComparisonSession(duplicatePinRuns, linearView(['slot-pin-1', 'slot-pin-2'])), /identical-source/);
        const outputRun = localPointCalculation(false, {
            source: syntheticCalculationSource('output', { label: 'Pinned run', run: 'Run 1' })
        });
        const distinctSourceKinds = makeGroup(reference, [
            { calculation: pinCalculation('Run 1'), slotId: 'slot-pin-1' },
            { calculation: outputRun, slotId: 'slot-output-1' }
        ]);
        const distinctSourceKindsEncoded = encodeComparisonSession(distinctSourceKinds, linearView(['slot-pin-1', 'slot-output-1']));
        expect(distinctSourceKindsEncoded.ok).toBe(true);
        if (distinctSourceKindsEncoded.ok) {
            expect(decodeComparisonSession(distinctSourceKindsEncoded.value.text).ok).toBe(true);
        }
    });

    it('includes mapping, transformations, content and view state in the portable filename discriminator', () => {
        const reference = localPointReference({
            source: syntheticReferenceSource({ id: 'private-filename-ref', label: 'Same source', digest: '1'.repeat(64) })
        });
        const calculation = localPointCalculation(false, {
            source: syntheticCalculationSource('csv', { id: 'private-filename-calc', label: 'Same calc', digest: '2'.repeat(64) })
        });
        const group = makeGroup(reference, [{ calculation, slotId: 'slot-filename' }]);
        const view = linearView(['slot-filename']);
        const base = encodeComparisonSession(group, view);
        expect(base.ok).toBe(true);
        if (!base.ok) {
            return;
        }
        expect(base.value.filename).toMatch(/^comparison-[a-z0-9-]+-vs-[a-z0-9-]+-[0-9a-f]{8}\.nuke-comparison\.json$/);
        const repeated = encodeComparisonSession(group, view);
        expect(repeated.ok).toBe(true);
        if (repeated.ok) {
            expect(repeated.value.filename).toBe(base.value.filename);
        }

        const changedMapping = makeGroup(reference, [{ calculation, slotId: 'slot-filename' }], {
            referenceMapping: ['Reference: x_alt → x, other_y → y']
        });
        const changedTransformations = makeGroup(reference, [{ calculation, slotId: 'slot-filename' }], {
            referenceTransformations: 'Normalized to unit area'
        });
        const changedContentCalc = localPointCalculation(false, {
            values: Object.freeze([3.5, 1, -3, 8e-7]),
            source: syntheticCalculationSource('csv', { id: 'private-filename-calc', label: 'Same calc', digest: '2'.repeat(64) })
        });
        const changedContent = makeGroup(reference, [{ calculation: changedContentCalc, slotId: 'slot-filename' }]);
        const changedScaleOutcome = encodeComparisonSession(group, { ...view, overlay: { kind: 'symlog', constant: 2.5 } });
        expect(changedScaleOutcome.ok).toBe(true);
        const secondCalculation = localPointCalculation(false, {
            source: syntheticCalculationSource('csv', { id: 'private-filename-calc-2', label: 'Second calc', digest: '3'.repeat(64) })
        });
        const twoMemberGroup = makeGroup(reference, [
            { calculation, slotId: 'slot-filename' },
            { calculation: secondCalculation, slotId: 'slot-filename-2' }
        ]);
        const visibleAll = encodeComparisonSession(twoMemberGroup, linearView(['slot-filename', 'slot-filename-2']));
        const visibleOne = encodeComparisonSession(twoMemberGroup, linearView(['slot-filename']));
        const barsHidden = encodeComparisonSession(group, view);
        const barsShown = encodeComparisonSession(group, { ...view, uncertaintyIds: ['reference'] });
        const changedMappingOutcome = encodeComparisonSession(changedMapping, view);
        const changedTransformOutcome = encodeComparisonSession(changedTransformations, view);
        const changedContentOutcome = encodeComparisonSession(changedContent, view);
        expect(changedMappingOutcome.ok).toBe(true);
        expect(changedTransformOutcome.ok).toBe(true);
        expect(changedContentOutcome.ok).toBe(true);
        expect(visibleAll.ok).toBe(true);
        expect(visibleOne.ok).toBe(true);
        expect(barsHidden.ok).toBe(true);
        expect(barsShown.ok).toBe(true);
        if (
            !changedMappingOutcome.ok ||
            !changedTransformOutcome.ok ||
            !changedContentOutcome.ok ||
            !changedScaleOutcome.ok ||
            !visibleAll.ok ||
            !visibleOne.ok ||
            !barsHidden.ok ||
            !barsShown.ok
        ) {
            return;
        }
        const filenames = [
            base.value.filename,
            changedMappingOutcome.value.filename,
            changedTransformOutcome.value.filename,
            changedContentOutcome.value.filename,
            changedScaleOutcome.value.filename,
            visibleAll.value.filename,
            visibleOne.value.filename,
            barsShown.value.filename
        ];
        for (const filename of filenames) {
            expect(filename).toMatch(/^comparison-[a-z0-9-]+-vs-[a-z0-9-]+-[0-9a-f]{8}\.nuke-comparison\.json$/);
            expect(filename.length).toBeLessThan(180);
        }
        expect(new Set(filenames).size).toBe(filenames.length);
        expect(barsHidden.value.filename).toBe(base.value.filename);
        // Private IDs and revision do not participate in the discriminator.
        const sameContentDifferentPrivate = makeGroup(
            {
                ...reference,
                source: syntheticReferenceSource({ id: 'different-private-ref', label: 'Same source', digest: '1'.repeat(64) })
            },
            [
                {
                    calculation: {
                        ...calculation,
                        source: syntheticCalculationSource('csv', {
                            id: 'different-private-calc',
                            label: 'Same calc',
                            digest: '2'.repeat(64)
                        })
                    },
                    slotId: 'different-slot'
                }
            ],
            { revision: 99 }
        );
        const samePrivateOutcome = encodeComparisonSession(sameContentDifferentPrivate, linearView(['different-slot']));
        expect(samePrivateOutcome.ok).toBe(true);
        if (samePrivateOutcome.ok) {
            expect(samePrivateOutcome.value.filename).toBe(base.value.filename);
        }
    });
});
