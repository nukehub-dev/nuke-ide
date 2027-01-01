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

/**
 * Shared synthetic test examples for Reference comparison tests.
 *
 * All values below are invented for tests. They are independent of any local
 * study artifact, solver output, or external data download.
 *
 * @module nuke-notebook/browser/results/reference
 */

import type {
    Applied,
    CalculationSeries,
    CalculationSource,
    Evidence,
    Meaning,
    ReferenceSeries,
    ReferenceSource,
    Row
} from './reference-types';

export function referenceUtf8(text: string): Uint8Array {
    return new TextEncoder().encode(text);
}

/** Four-point synthetic example: C = [3, 1, -3, 8e-7], R = [2, 0, -4, 1e-6]. */
export const SYNTHETIC_POINT_REFERENCE_CSV = 'x_s,reference_V,u_V\n0,2,0.2\n1,0,0.1\n2,-4,0\n3,1e-6,1e-8\n';

export const SYNTHETIC_POINT_CALCULATION_CSV = 'x_s,calc_V\n0,3\n1,1\n2,-3\n3,8e-7\n';

/** Three uneven-width bins with exact shared bounds: [1,2), [2,4), [4,8). */
export const SYNTHETIC_BINS_REFERENCE_CSV = 'lo_eV,hi_eV,reference,u\n1,2,10,0.4\n2,4,5,0.1\n4,8,0,0\n';

export const SYNTHETIC_BINS_CALCULATION_CSV = 'lo_eV,hi_eV,calc\n1,2,9\n2,4,6\n4,8,0\n';

export const SYNTHETIC_POINT_MEANING: Meaning = Object.freeze({
    quantity: 'Signal',
    unit: 'V',
    coordinate: 'Time',
    coordinateUnit: 's',
    sampling: 'point',
    normalization: '1',
    region: 'whole domain',
    state: 'steady',
    spectral: 'non-spectral',
    uncertaintyMeaning: 'absolute-standard'
});

export const SYNTHETIC_BINS_MEANING: Meaning = Object.freeze({
    quantity: 'Leakage spectrum',
    unit: '1/source particle',
    coordinate: 'Energy',
    coordinateUnit: 'eV',
    sampling: 'bin-integral',
    normalization: 'absolute total',
    region: 'whole domain',
    state: 'steady',
    particle: 'neutron',
    score: 'current',
    spectral: 'spectral',
    uncertaintyMeaning: 'absolute-standard'
});

export const SYNTHETIC_POINT_REFERENCE_DIGEST = '1'.repeat(64);
export const SYNTHETIC_POINT_CALCULATION_DIGEST = '2'.repeat(64);
export const SYNTHETIC_BINS_REFERENCE_DIGEST = '3'.repeat(64);
export const SYNTHETIC_BINS_CALCULATION_DIGEST = '4'.repeat(64);

export function syntheticReferenceSource(overrides: Partial<ReferenceSource> = {}): ReferenceSource {
    return Object.freeze({
        id: 'ref-synthetic',
        kind: 'csv',
        label: 'Synthetic reference',
        digest: SYNTHETIC_POINT_REFERENCE_DIGEST,
        evidence: 'synthetic',
        note: 'Invented for tests',
        ...overrides
    });
}

export function syntheticCalculationSource(
    kind: 'csv' | 'pin' | 'output' = 'csv',
    overrides: Partial<CalculationSource> = {}
): CalculationSource {
    const base = {
        id: 'calc-synthetic',
        label: 'Synthetic calculation',
        evidence: 'synthetic' as const,
        note: 'Invented for tests'
    };
    if (kind === 'csv') {
        return Object.freeze({
            ...base,
            kind: 'csv',
            digest: SYNTHETIC_POINT_CALCULATION_DIGEST,
            ...overrides
        } as CalculationSource);
    }
    return Object.freeze({
        ...base,
        kind,
        run: 'Run 1',
        ...overrides
    } as CalculationSource);
}

export const SYNTHETIC_POINT_ROWS: readonly Row[] = Object.freeze([
    Object.freeze({
        index: 0,
        delta: Object.freeze({ value: 1 }),
        relative: Object.freeze({ value: 0.5 }),
        ratio: Object.freeze({ value: 1.5 })
    }),
    Object.freeze({
        index: 1,
        delta: Object.freeze({ value: 1 }),
        relative: Object.freeze({ value: null, reason: 'zero-reference' }),
        ratio: Object.freeze({ value: null, reason: 'zero-reference' })
    }),
    Object.freeze({
        index: 2,
        delta: Object.freeze({ value: 1 }),
        relative: Object.freeze({ value: 0.25 }),
        ratio: Object.freeze({ value: 0.75 })
    }),
    Object.freeze({
        index: 3,
        delta: Object.freeze({ value: -2e-7 }),
        relative: Object.freeze({ value: -0.2 }),
        ratio: Object.freeze({ value: 0.8 })
    })
]);

export const SYNTHETIC_BINS_ROWS: readonly Row[] = Object.freeze([
    Object.freeze({
        index: 0,
        delta: Object.freeze({ value: -1 }),
        relative: Object.freeze({ value: -0.1 }),
        ratio: Object.freeze({ value: 0.9 })
    }),
    Object.freeze({
        index: 1,
        delta: Object.freeze({ value: 1 }),
        relative: Object.freeze({ value: 0.2 }),
        ratio: Object.freeze({ value: 1.2 })
    }),
    Object.freeze({
        index: 2,
        delta: Object.freeze({ value: 0 }),
        relative: Object.freeze({ value: null, reason: 'zero-reference' }),
        ratio: Object.freeze({ value: null, reason: 'zero-reference' })
    })
]);

export function syntheticPointSeries(role: 'reference', overrides?: Partial<ReferenceSeries>): ReferenceSeries;
export function syntheticPointSeries(role: 'calculation', overrides?: Partial<CalculationSeries>): CalculationSeries;
export function syntheticPointSeries(
    role: 'reference' | 'calculation',
    overrides: Partial<ReferenceSeries> | Partial<CalculationSeries> = {}
): ReferenceSeries | CalculationSeries {
    const base = {
        meaning: SYNTHETIC_POINT_MEANING,
        grid: Object.freeze({ kind: 'points' as const, x: Object.freeze([0, 1, 2, 3]) }),
        values: Object.freeze(role === 'reference' ? [2, 0, -4, 1e-6] : [3, 1, -3, 8e-7]),
        ...(role === 'reference' ? { absoluteStandardUncertainty: Object.freeze([0.2, 0.1, 0, 1e-8]) } : {}),
        ...overrides
    };
    if (role === 'reference') {
        return Object.freeze({
            ...base,
            role: 'reference',
            source: overrides.source ?? syntheticReferenceSource()
        } as ReferenceSeries);
    }
    return Object.freeze({
        ...base,
        role: 'calculation',
        source: overrides.source ?? syntheticCalculationSource()
    } as CalculationSeries);
}

export function syntheticBinsSeries(role: 'reference', overrides?: Partial<ReferenceSeries>): ReferenceSeries;
export function syntheticBinsSeries(role: 'calculation', overrides?: Partial<CalculationSeries>): CalculationSeries;
export function syntheticBinsSeries(
    role: 'reference' | 'calculation',
    overrides: Partial<ReferenceSeries> | Partial<CalculationSeries> = {}
): ReferenceSeries | CalculationSeries {
    const base = {
        meaning: SYNTHETIC_BINS_MEANING,
        grid: Object.freeze({
            kind: 'bins' as const,
            low: Object.freeze([1, 2, 4]),
            high: Object.freeze([2, 4, 8])
        }),
        values: Object.freeze(role === 'reference' ? [10, 5, 0] : [9, 6, 0]),
        ...(role === 'reference' ? { absoluteStandardUncertainty: Object.freeze([0.4, 0.1, 0]) } : {}),
        ...overrides
    };
    if (role === 'reference') {
        return Object.freeze({
            ...base,
            role: 'reference',
            source:
                overrides.source ??
                syntheticReferenceSource({
                    digest: SYNTHETIC_BINS_REFERENCE_DIGEST,
                    label: 'Synthetic bin reference'
                })
        } as ReferenceSeries);
    }
    return Object.freeze({
        ...base,
        role: 'calculation',
        source:
            overrides.source ??
            syntheticCalculationSource('csv', {
                digest: SYNTHETIC_BINS_CALCULATION_DIGEST,
                label: 'Synthetic bin calculation'
            })
    } as CalculationSeries);
}

export interface SyntheticAppliedOptions {
    readonly referenceEvidence?: Evidence;
    readonly calculationKind?: 'csv' | 'pin' | 'output';
    readonly calculationEvidence?: 'simulation' | 'published-calculation' | 'synthetic';
    readonly revision?: number;
    readonly referenceTransformations?: string;
    readonly calculationTransformations?: string;
}

export function buildSyntheticPointApplied(options: SyntheticAppliedOptions = {}): Applied {
    const reference = syntheticPointSeries('reference', {
        source: syntheticReferenceSource({
            ...(options.referenceEvidence ? { evidence: options.referenceEvidence } : {}),
            ...(options.referenceEvidence === 'experiment' ? { citation: 'Synthetic test citation, table 1' } : {})
        })
    });
    const calculationKind = options.calculationKind ?? 'csv';
    const calculation = syntheticPointSeries('calculation', {
        source: syntheticCalculationSource(calculationKind, {
            ...(options.calculationEvidence ? { evidence: options.calculationEvidence } : {})
        })
    });
    return Object.freeze({
        reference,
        calculation,
        rows: SYNTHETIC_POINT_ROWS,
        revision: options.revision ?? 1,
        mappingSummary: Object.freeze([
            'Reference: x_s → x, reference_V → y, u_V → absolute standard uncertainty',
            'Calculation: x_s → x, calc_V → y'
        ]),
        transformations: Object.freeze({
            reference: options.referenceTransformations ?? 'None',
            calculation: options.calculationTransformations ?? 'None'
        }),
        draftFingerprint: 'synthetic-point-v1'
    });
}

export function buildSyntheticBinsApplied(options: SyntheticAppliedOptions = {}): Applied {
    const reference = syntheticBinsSeries('reference', {
        source: syntheticReferenceSource({
            digest: SYNTHETIC_BINS_REFERENCE_DIGEST,
            label: 'Synthetic bin reference',
            ...(options.referenceEvidence ? { evidence: options.referenceEvidence } : {}),
            ...(options.referenceEvidence === 'experiment' ? { citation: 'Synthetic test citation, table 2' } : {})
        })
    });
    const calculationKind = options.calculationKind ?? 'csv';
    const calculation =
        calculationKind === 'csv'
            ? syntheticBinsSeries('calculation', {
                  source: syntheticCalculationSource('csv', {
                      digest: SYNTHETIC_BINS_CALCULATION_DIGEST,
                      label: 'Synthetic bin calculation',
                      ...(options.calculationEvidence ? { evidence: options.calculationEvidence } : {})
                  })
              })
            : syntheticBinsSeries('calculation', {
                  source: syntheticCalculationSource(calculationKind, {
                      label: 'Synthetic bin calculation',
                      ...(options.calculationEvidence ? { evidence: options.calculationEvidence } : {})
                  })
              });
    return Object.freeze({
        reference,
        calculation,
        rows: SYNTHETIC_BINS_ROWS,
        revision: options.revision ?? 1,
        mappingSummary: Object.freeze([
            'Reference: lo_eV → low, hi_eV → high, reference → y, u → absolute standard uncertainty',
            'Calculation: lo_eV → low, hi_eV → high, calc → y'
        ]),
        transformations: Object.freeze({
            reference: options.referenceTransformations ?? 'None',
            calculation: options.calculationTransformations ?? 'None'
        }),
        draftFingerprint: 'synthetic-bins-v1'
    });
}
