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
 * Strict reference/calculation alignment and descriptive arithmetic.
 *
 * Both series are revalidated before use. Metadata and coordinates must match
 * exactly after trimming and Unicode NFC; no sorting, interpolation, unit
 * conversion, rescaling or rebinning is performed. Signed residual, relative
 * difference and ratio mask unavailable results independently.
 */

import type { Entry, Issue, Meaning, Outcome, Row, Series } from './reference-types';
import { REFERENCE_CSV_LIMITS } from './reference-types';
import { validateReferenceSeries } from './reference-metadata';

class IssueCollector {
    readonly issues: Issue[] = [];
    omitted = 0;

    push(issue: Issue): void {
        if (this.issues.length < REFERENCE_CSV_LIMITS.maxIssues) {
            this.issues.push(Object.freeze({ ...issue }));
        } else {
            this.omitted += 1;
        }
    }

    get hasIssues(): boolean {
        return this.issues.length > 0;
    }

    fail<T>(): Outcome<T> {
        return { ok: false, issues: Object.freeze(this.issues.slice()), omitted: this.omitted };
    }
}

function addBoundedIssues(collector: IssueCollector, issues: readonly Issue[], omitted: number): void {
    for (const issue of issues) {
        collector.push(issue);
    }
    collector.omitted += omitted;
}

function singleFailure<T>(code: string, message: string, row?: number): Outcome<T> {
    const issue: Issue = Object.freeze({
        code,
        message,
        ...(row !== undefined ? { row } : {})
    });
    return { ok: false, issues: Object.freeze([issue]), omitted: 0 };
}

const METADATA_COMPARISONS: ReadonlyArray<readonly [keyof Meaning, string, string]> = [
    [
        'quantity',
        'compare-quantity-mismatch',
        'The quantity differs between reference and calculation after trimming and Unicode NFC; comparison is case-sensitive and never infers equivalence.'
    ],
    [
        'unit',
        'compare-unit-mismatch',
        'The unit differs between reference and calculation after trimming and Unicode NFC; unit conversion is not applied.'
    ],
    [
        'coordinate',
        'compare-coordinate-mismatch',
        'The coordinate name differs between reference and calculation after trimming and Unicode NFC; interpolation and remapping are not applied.'
    ],
    [
        'coordinateUnit',
        'compare-coordinate-unit-mismatch',
        'The coordinateUnit (coordinate unit) differs between reference and calculation after trimming and Unicode NFC; unit conversion is not applied.'
    ],
    [
        'sampling',
        'compare-sampling-mismatch',
        'The sampling rule differs between reference and calculation; sampling conversion is not applied.'
    ],
    [
        'normalization',
        'compare-normalization-mismatch',
        'The normalization differs between reference and calculation after trimming and Unicode NFC; rescaling is not applied.'
    ],
    ['region', 'compare-region-mismatch', 'The region differs between reference and calculation after trimming and Unicode NFC.'],
    ['state', 'compare-state-mismatch', 'The state differs between reference and calculation after trimming and Unicode NFC.'],
    [
        'spectral',
        'compare-spectral-mismatch',
        'The spectral declaration differs between reference and calculation; both sides must explicitly declare the same spectral or non-spectral classification.'
    ],
    [
        'particle',
        'compare-particle-mismatch',
        'The particle declaration differs between reference and calculation or is present on only one side; declare the same particle on both sides or omit it on both.'
    ],
    [
        'score',
        'compare-score-mismatch',
        'The score declaration differs between reference and calculation or is present on only one side; declare the same score on both sides or omit it on both.'
    ]
];

function finiteEntry(value: number): Entry {
    return Object.freeze({ value: value === 0 ? 0 : value });
}

/**
 * Compare a calculation series with a reference series. Returns `Ok` rows only
 * when metadata, grid kind, row count and every coordinate or bin bound match.
 */
export function analyseReference(reference: Series, calculation: Series): Outcome<readonly Row[]> {
    const collector = new IssueCollector();
    const referenceRole =
        reference && typeof reference === 'object' ? (reference as unknown as { readonly role?: unknown }).role : undefined;
    const calculationRole =
        calculation && typeof calculation === 'object' ? (calculation as unknown as { readonly role?: unknown }).role : undefined;
    if (referenceRole !== 'reference') {
        collector.push({
            code: 'compare-role-mismatch',
            role: 'reference',
            message: 'The reference side must use role "reference".'
        });
    }
    if (calculationRole !== 'calculation') {
        collector.push({
            code: 'compare-role-mismatch',
            role: 'calculation',
            message: 'The calculation side must use role "calculation".'
        });
    }
    if (collector.hasIssues) {
        return collector.fail();
    }

    const referenceOutcome = validateReferenceSeries(reference);
    const calculationOutcome = validateReferenceSeries(calculation);
    if (!referenceOutcome.ok) {
        addBoundedIssues(collector, referenceOutcome.issues, referenceOutcome.omitted);
    }
    if (!calculationOutcome.ok) {
        addBoundedIssues(collector, calculationOutcome.issues, calculationOutcome.omitted);
    }
    if (!referenceOutcome.ok || !calculationOutcome.ok) {
        return collector.fail();
    }
    const ref = referenceOutcome.value;
    const calc = calculationOutcome.value;

    for (const [field, code, message] of METADATA_COMPARISONS) {
        if (ref.meaning[field] !== calc.meaning[field]) {
            return singleFailure(code, message);
        }
    }

    if (ref.grid.kind === 'points') {
        if (calc.grid.kind !== 'points') {
            return singleFailure(
                'compare-grid-kind-mismatch',
                `The reference grid kind (${ref.grid.kind}) differs from the calculation grid kind (${calc.grid.kind}); both sides must use the same grid kind.`
            );
        }
        if (ref.values.length !== calc.values.length) {
            return singleFailure(
                'compare-row-count-mismatch',
                `The reference has ${ref.values.length} rows while the calculation has ${calc.values.length} rows; comparison requires equal row counts with no truncation or padding.`
            );
        }
        const referenceX = ref.grid.x;
        const calculationX = calc.grid.x;
        for (let index = 0; index < referenceX.length; index++) {
            if (referenceX[index] !== calculationX[index]) {
                return singleFailure(
                    'compare-x-mismatch',
                    `Row ${index + 1}: the reference x (${String(referenceX[index])}) and calculation x (${String(calculationX[index])}) differ exactly; coordinates are compared without interpolation, sorting or display rounding.`,
                    index + 1
                );
            }
        }
    } else {
        if (calc.grid.kind !== 'bins') {
            return singleFailure(
                'compare-grid-kind-mismatch',
                `The reference grid kind (${ref.grid.kind}) differs from the calculation grid kind (${calc.grid.kind}); both sides must use the same grid kind.`
            );
        }
        if (ref.values.length !== calc.values.length) {
            return singleFailure(
                'compare-row-count-mismatch',
                `The reference has ${ref.values.length} rows while the calculation has ${calc.values.length} rows; comparison requires equal row counts with no truncation or padding.`
            );
        }
        const referenceLow = ref.grid.low;
        const calculationLow = calc.grid.low;
        const referenceHigh = ref.grid.high;
        const calculationHigh = calc.grid.high;
        for (let index = 0; index < referenceLow.length; index++) {
            if (referenceLow[index] !== calculationLow[index]) {
                return singleFailure(
                    'compare-low-mismatch',
                    `Row ${index + 1}: the reference lower bin bound (${String(referenceLow[index])}) and calculation lower bin bound (${String(calculationLow[index])}) differ exactly; bins are compared without rebinning.`,
                    index + 1
                );
            }
            if (referenceHigh[index] !== calculationHigh[index]) {
                return singleFailure(
                    'compare-high-mismatch',
                    `Row ${index + 1}: the reference upper bin bound (${String(referenceHigh[index])}) and calculation upper bin bound (${String(calculationHigh[index])}) differ exactly; bins are compared without rebinning.`,
                    index + 1
                );
            }
        }
    }

    const zeroReference: Entry = Object.freeze({ value: null, reason: 'zero-reference' });
    const nonFiniteResult: Entry = Object.freeze({ value: null, reason: 'nonfinite-result' });
    const rows: Row[] = [];
    for (let index = 0; index < referenceOutcome.value.values.length; index++) {
        const referenceValue = ref.values[index];
        const calculationValue = calc.values[index];
        const rawDelta = calculationValue - referenceValue;
        const delta = Number.isFinite(rawDelta) ? finiteEntry(rawDelta) : nonFiniteResult;
        let relative: Entry;
        let ratio: Entry;
        if (referenceValue === 0) {
            relative = zeroReference;
            ratio = zeroReference;
        } else {
            const rawRelative = (calculationValue - referenceValue) / Math.abs(referenceValue);
            relative = Number.isFinite(rawRelative) ? finiteEntry(rawRelative) : nonFiniteResult;
            const rawRatio = calculationValue / referenceValue;
            ratio = Number.isFinite(rawRatio) ? finiteEntry(rawRatio) : nonFiniteResult;
        }
        rows.push(
            Object.freeze({
                index,
                delta,
                relative,
                ratio
            })
        );
    }
    return { ok: true, value: Object.freeze(rows) };
}
