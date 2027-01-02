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

import { describe, expect, it } from 'vitest';
import type { Meaning, Outcome, Series, Source } from './reference-types';
import {
    isUnsafeReferenceNumber,
    normalizeReferenceText,
    validateReferenceMeaning,
    validateReferenceSeries,
    validateReferenceSource
} from './reference-metadata';
import { REFERENCE_CSV_LIMITS } from './reference-csv';
import {
    SYNTHETIC_BINS_MEANING,
    SYNTHETIC_POINT_MEANING,
    syntheticBinsSeries,
    syntheticCalculationSource,
    syntheticPointSeries,
    syntheticReferenceSource
} from './reference-fixtures.test-support';

function meaning(overrides: Partial<Record<keyof Meaning, unknown>> = {}): Meaning {
    return { ...SYNTHETIC_POINT_MEANING, ...overrides } as unknown as Meaning;
}

function expectFailure<T>(outcome: Outcome<T>): Extract<Outcome<T>, { readonly ok: false }> {
    expect(outcome.ok).toBe(false);
    if (outcome.ok) {
        throw new Error('Expected failure.');
    }
    expect(outcome.issues.length).toBeLessThanOrEqual(REFERENCE_CSV_LIMITS.maxIssues);
    return outcome;
}

describe('validateReferenceMeaning', () => {
    it('canonicalizes trimmed NFC metadata and preserves case', () => {
        expect(normalizeReferenceText('  e\u0301  ')).toBe('é');
        const result = validateReferenceMeaning(
            meaning({
                quantity: '  Signal  ',
                unit: ' 1 ',
                coordinate: 'E\u0301nergie',
                coordinateUnit: ' eV ',
                normalization: ' absolute total ',
                region: ' whole domain ',
                state: ' steady ',
                uncertaintyMeaning: '  absolute-standard  '
            }),
            'reference'
        );
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.value).toEqual({
            quantity: 'Signal',
            unit: '1',
            coordinate: 'Énergie',
            coordinateUnit: 'eV',
            sampling: 'point',
            normalization: 'absolute total',
            region: 'whole domain',
            state: 'steady',
            spectral: 'non-spectral',
            uncertaintyMeaning: 'absolute-standard'
        });
        expect(Object.isFrozen(result.value)).toBe(true);
    });

    it('accepts the frozen synthetic meanings', () => {
        expect(validateReferenceMeaning(SYNTHETIC_POINT_MEANING, 'reference').ok).toBe(true);
        expect(validateReferenceMeaning(SYNTHETIC_BINS_MEANING, 'reference').ok).toBe(true);
    });

    it.each([
        ['quantity', 'meaning-quantity-required'],
        ['unit', 'meaning-unit-required'],
        ['coordinate', 'meaning-coordinate-required'],
        ['coordinateUnit', 'meaning-coordinate-unit-required'],
        ['normalization', 'meaning-normalization-required'],
        ['region', 'meaning-region-required'],
        ['state', 'meaning-state-required']
    ] as const)('rejects blank and placeholder %s values', (field, code) => {
        for (const value of ['', '   ', 'unknown', 'UNKNOWN', 'unset', 'N/A', ' ? ', 'tbd', 'TBD']) {
            const failure = expectFailure(validateReferenceMeaning(meaning({ [field]: value }), 'calculation'));
            const issue = failure.issues.find((entry) => entry.code === code);
            expect(issue).toBeDefined();
            expect(issue?.role).toBe('calculation');
            expect(issue?.message.toLowerCase()).toContain(field.toLowerCase());
        }
    });

    it('validates sampling against the four allowed enum values', () => {
        for (const sampling of ['point', 'cell-average', 'bin-integral', 'bin-density'] as const) {
            expect(validateReferenceMeaning(meaning({ sampling }), 'reference').ok).toBe(true);
        }
        for (const sampling of ['', 'average', 'Point', 'bin integral']) {
            const failure = expectFailure(
                validateReferenceMeaning({ ...SYNTHETIC_POINT_MEANING, sampling } as unknown as Meaning, 'reference')
            );
            expect(failure.issues.map((issue) => issue.code)).toContain('meaning-sampling-invalid');
            expect(failure.issues[0].message.toLowerCase()).toContain('sampling');
        }
    });

    it('requires particle and score when spectral is declared spectral', () => {
        for (const [field, code] of [
            ['particle', 'meaning-particle-required'],
            ['score', 'meaning-score-required']
        ] as const) {
            for (const value of ['', '   ', 'unknown', '?']) {
                const failure = expectFailure(validateReferenceMeaning({ ...SYNTHETIC_BINS_MEANING, [field]: value }, 'reference'));
                expect(failure.issues.map((issue) => issue.code)).toContain(code);
                expect(failure.issues.some((issue) => /spectral data requires/i.test(issue.message))).toBe(true);
            }
        }
        const spectral = validateReferenceMeaning({ ...SYNTHETIC_BINS_MEANING, particle: ' neutron ', score: ' current ' }, 'reference');
        expect(spectral.ok).toBe(true);
        if (spectral.ok) {
            expect(spectral.value.spectral).toBe('spectral');
            expect(spectral.value.particle).toBe('neutron');
            expect(spectral.value.score).toBe('current');
        }
    });

    it('uses the explicit spectral declaration rather than quantity words', () => {
        for (const quantity of ['Differential flux', 'Group flux', 'Energy distribution', 'Leakage spectrum', 'Heat flux']) {
            const nonSpectral = validateReferenceMeaning(
                meaning({ quantity, spectral: 'non-spectral', particle: undefined, score: undefined }),
                'reference'
            );
            expect(nonSpectral.ok).toBe(true);
            if (nonSpectral.ok) {
                expect(nonSpectral.value.spectral).toBe('non-spectral');
                expect(nonSpectral.value.particle).toBeUndefined();
                expect(nonSpectral.value.score).toBeUndefined();
            }
            const spectralFailure = expectFailure(
                validateReferenceMeaning(meaning({ quantity, spectral: 'spectral', particle: undefined, score: undefined }), 'reference')
            );
            expect(spectralFailure.issues.map((issue) => issue.code)).toContain('meaning-particle-required');
            expect(spectralFailure.issues.map((issue) => issue.code)).toContain('meaning-score-required');
            expect(
                validateReferenceMeaning(meaning({ quantity, spectral: 'spectral', particle: 'neutron', score: 'flux' }), 'reference').ok
            ).toBe(true);
        }
    });

    it('rejects missing or invalid spectral declarations and canonicalizes valid ones', () => {
        for (const value of [undefined, '', '   ', 123, null]) {
            const failure = expectFailure(validateReferenceMeaning(meaning({ spectral: value }), 'reference'));
            expect(failure.issues.map((issue) => issue.code)).toContain('meaning-spectral-required');
            expect(failure.issues[0].role).toBe('reference');
        }
        for (const value of ['unknown', 'UNSET', 'n/a', '?', 'tbd', 'Spectral', 'spectral-data', 'bad\u202Evalue']) {
            const failure = expectFailure(validateReferenceMeaning(meaning({ spectral: value }), 'reference'));
            expect(failure.issues.map((issue) => issue.code)).toContain('meaning-spectral-invalid');
        }
        const trimmed = validateReferenceMeaning(meaning({ spectral: '  non-spectral  ' }), 'reference');
        expect(trimmed.ok).toBe(true);
        if (trimmed.ok) {
            expect(trimmed.value.spectral).toBe('non-spectral');
        }
    });

    it('rejects control and direction override characters in all meaning fields', () => {
        const requiredFields = [
            ['quantity', 'meaning-quantity-invalid'],
            ['unit', 'meaning-unit-invalid'],
            ['coordinate', 'meaning-coordinate-invalid'],
            ['coordinateUnit', 'meaning-coordinate-unit-invalid'],
            ['normalization', 'meaning-normalization-invalid'],
            ['region', 'meaning-region-invalid'],
            ['state', 'meaning-state-invalid'],
            ['spectral', 'meaning-spectral-invalid'],
            ['particle', 'meaning-particle-invalid'],
            ['score', 'meaning-score-invalid'],
            ['uncertaintyMeaning', 'meaning-uncertainty-meaning-invalid']
        ] as const;
        for (const [field, code] of requiredFields) {
            const failure = expectFailure(
                validateReferenceMeaning(
                    { ...SYNTHETIC_POINT_MEANING, particle: 'neutron', score: 'flux', [field]: 'bad\u202Evalue' },
                    'reference'
                )
            );
            expect(failure.issues.map((issue) => issue.code)).toContain(code);
            expect(failure.issues.some((issue) => /control|direction/i.test(issue.message))).toBe(true);
        }
        const newline = expectFailure(validateReferenceMeaning(meaning({ unit: 'bad\nvalue' }), 'reference'));
        expect(newline.issues.map((issue) => issue.code)).toContain('meaning-unit-invalid');
    });

    it('accepts only the absolute-standard uncertainty type', () => {
        const valid = validateReferenceMeaning(meaning({ uncertaintyMeaning: '  absolute-standard  ' }), 'reference');
        expect(valid.ok).toBe(true);
        if (valid.ok) {
            expect(valid.value.uncertaintyMeaning).toBe('absolute-standard');
        }
        const blank = validateReferenceMeaning(meaning({ uncertaintyMeaning: '   ' }), 'reference');
        expect(blank.ok).toBe(true);
        if (blank.ok) {
            expect(blank.value.uncertaintyMeaning).toBeUndefined();
        }
        for (const value of [
            'unknown',
            'UNKNOWN',
            'unset',
            'N/A',
            '?',
            ' tbd ',
            'relative percent',
            'percent',
            'relative',
            'interval',
            'Absolute standard uncertainty in V',
            'relative-standard',
            'absolute standard'
        ]) {
            const failure = expectFailure(validateReferenceMeaning(meaning({ uncertaintyMeaning: value }), 'reference'));
            const issue = failure.issues.find((entry) => entry.code === 'meaning-uncertainty-meaning-invalid');
            expect(issue).toBeDefined();
            expect(issue?.role).toBe('reference');
            expect(issue?.message).toContain('Only absolute standard uncertainty in y units is supported');
            expect(issue?.message).toContain('relative, percent, interval or prose descriptions require correction outside the tool');
        }
    });

    it('leaves optional particle and score absent for non-spectra and normalizes them when present', () => {
        const omitted = validateReferenceMeaning(meaning({ particle: undefined, score: undefined }), 'reference');
        expect(omitted.ok).toBe(true);
        if (omitted.ok) {
            expect(omitted.value.particle).toBeUndefined();
            expect(omitted.value.score).toBeUndefined();
            expect('particle' in omitted.value).toBe(false);
        }
        const present = validateReferenceMeaning(meaning({ particle: ' neutron ', score: ' flux ' }), 'reference');
        expect(present.ok).toBe(true);
        if (present.ok) {
            expect(present.value.particle).toBe('neutron');
            expect(present.value.score).toBe('flux');
        }
        const placeholder = expectFailure(validateReferenceMeaning(meaning({ particle: 'unknown' }), 'reference'));
        expect(placeholder.issues.map((issue) => issue.code)).toContain('meaning-particle-invalid');
    });
});

describe('validateReferenceSource', () => {
    it('accepts and canonicalizes valid reference and calculation sources', () => {
        const reference = validateReferenceSource(
            syntheticReferenceSource({
                id: '  ref-1  ',
                label: '  Synthetic reference  ',
                note: '  note  ',
                citation: '  Synthetic citation, table 1  '
            }),
            'reference'
        );
        expect(reference.ok).toBe(true);
        if (reference.ok) {
            expect(reference.value).toMatchObject({
                id: 'ref-1',
                kind: 'csv',
                label: 'Synthetic reference',
                note: 'note',
                citation: 'Synthetic citation, table 1'
            });
            expect(Object.isFrozen(reference.value)).toBe(true);
        }

        for (const kind of ['csv', 'pin', 'output'] as const) {
            const source = kind === 'csv' ? syntheticCalculationSource('csv') : syntheticCalculationSource(kind, { run: '  Run 1  ' });
            const result = validateReferenceSource(source, 'calculation');
            expect(result.ok).toBe(true);
            if (result.ok && kind !== 'csv') {
                expect(result.value).toMatchObject({ kind, run: 'Run 1', evidence: 'synthetic' });
            }
        }

        const calculationPublished = validateReferenceSource(
            {
                ...syntheticCalculationSource('csv'),
                evidence: 'published-calculation',
                citation: 'Attribution, version 2, table 3'
            },
            'calculation'
        );
        expect(calculationPublished.ok).toBe(true);
    });

    it('rejects invalid role/source kind and evidence correlation', () => {
        for (const source of [
            syntheticCalculationSource('pin'),
            syntheticCalculationSource('output'),
            { ...syntheticReferenceSource(), kind: 'pin', run: 'Run 1' }
        ]) {
            const failure = expectFailure(validateReferenceSource(source as unknown as Source, 'reference'));
            expect(failure.issues.map((issue) => issue.code)).toContain('source-kind-invalid');
            expect(failure.issues[0].role).toBe('reference');
        }
        const referenceSimulation = expectFailure(
            validateReferenceSource({ ...syntheticReferenceSource(), evidence: 'simulation' } as unknown as Source, 'reference')
        );
        expect(referenceSimulation.issues.map((issue) => issue.code)).toContain('source-evidence-invalid');

        for (const evidence of ['experiment', 'analytical', 'regression', 'unknown']) {
            const failure = expectFailure(
                validateReferenceSource({ ...syntheticCalculationSource('csv'), evidence } as unknown as Source, 'calculation')
            );
            expect(failure.issues.map((issue) => issue.code)).toContain('source-evidence-invalid');
        }
        const badKind = expectFailure(
            validateReferenceSource({ ...syntheticCalculationSource('csv'), kind: 'file' } as unknown as Source, 'calculation')
        );
        expect(badKind.issues.map((issue) => issue.code)).toContain('source-kind-invalid');
    });

    it('requires a lowercase 64-character SHA-256 digest for CSV sources', () => {
        const good = validateReferenceSource(syntheticReferenceSource(), 'reference');
        expect(good.ok).toBe(true);
        for (const digest of [
            undefined,
            '',
            'a'.repeat(63),
            'a'.repeat(65),
            'A'.repeat(64),
            'g'.repeat(64),
            '0'.repeat(64).slice(0, 63) + '-'
        ]) {
            const failure = expectFailure(
                validateReferenceSource({ ...syntheticReferenceSource(), digest } as unknown as Source, 'reference')
            );
            expect(failure.issues.map((issue) => issue.code)).toContain('source-digest-invalid');
        }
    });

    it('requires run context for pin and output sources', () => {
        for (const kind of ['pin', 'output'] as const) {
            for (const run of [undefined, '', '   ']) {
                const failure = expectFailure(
                    validateReferenceSource({ ...syntheticCalculationSource(kind), run } as unknown as Source, 'calculation')
                );
                expect(failure.issues.map((issue) => issue.code)).toContain('source-run-required');
            }
            const control = expectFailure(
                validateReferenceSource({ ...syntheticCalculationSource(kind), run: 'Run\u202E1' } as unknown as Source, 'calculation')
            );
            expect(control.issues.map((issue) => issue.code)).toContain('source-run-control');
        }
    });

    it('requires citations for experiment and published-calculation evidence', () => {
        for (const evidence of ['experiment', 'published-calculation'] as const) {
            const source = syntheticReferenceSource({ evidence });
            for (const citation of [undefined, '', '   ']) {
                const failure = expectFailure(validateReferenceSource({ ...source, citation } as unknown as Source, 'reference'));
                expect(failure.issues.map((issue) => issue.code)).toContain('source-citation-required');
            }
            const accepted = validateReferenceSource(
                { ...source, citation: 'doi:10.1016/j.fusengdes.2026.116159 (v1, table 2)' },
                'reference'
            );
            expect(accepted.ok).toBe(true);
        }
        const syntheticNoCitation = validateReferenceSource(syntheticReferenceSource(), 'reference');
        expect(syntheticNoCitation.ok).toBe(true);
    });

    it('rejects placeholders in source labels, required citations and run context', () => {
        const placeholders = ['unknown', 'UNSET', 'n/a', '?', 'Tbd'];
        for (const value of placeholders) {
            const label = expectFailure(validateReferenceSource({ ...syntheticReferenceSource(), label: value } as Source, 'reference'));
            expect(label.issues.map((issue) => issue.code)).toContain('source-label-placeholder');
            expect(label.issues[0].message.toLowerCase()).toContain('label');

            for (const evidence of ['experiment', 'published-calculation'] as const) {
                const citation = expectFailure(
                    validateReferenceSource({ ...syntheticReferenceSource({ evidence }), citation: value } as Source, 'reference')
                );
                expect(citation.issues.map((issue) => issue.code)).toContain('source-citation-placeholder');
                expect(citation.issues[0].message.toLowerCase()).toContain('citation');
            }

            for (const kind of ['pin', 'output'] as const) {
                const run = expectFailure(
                    validateReferenceSource({ ...syntheticCalculationSource(kind), run: value } as unknown as Source, 'calculation')
                );
                expect(run.issues.map((issue) => issue.code)).toContain('source-run-placeholder');
                expect(run.issues[0].message.toLowerCase()).toContain('run');
            }
        }
    });

    it('rejects malformed non-string citation and note values', () => {
        for (const [field, code] of [
            ['citation', 'source-citation-invalid'],
            ['note', 'source-note-invalid']
        ] as const) {
            for (const value of [123, null, { text: 'x' }]) {
                const failure = expectFailure(
                    validateReferenceSource({ ...syntheticReferenceSource(), [field]: value } as unknown as Source, 'reference')
                );
                expect(failure.issues.map((issue) => issue.code)).toContain(code);
                expect(failure.issues[0].message.toLowerCase()).toContain(field);
            }
        }
    });

    it('classifies unsafe finite integer magnitudes with the shared helper', () => {
        expect(isUnsafeReferenceNumber(Number.MAX_SAFE_INTEGER)).toBe(false);
        expect(isUnsafeReferenceNumber(Number.MAX_SAFE_INTEGER + 1)).toBe(true);
        expect(isUnsafeReferenceNumber(2 ** 53)).toBe(true);
        expect(isUnsafeReferenceNumber(-(2 ** 53))).toBe(true);
        expect(isUnsafeReferenceNumber(1e16)).toBe(true);
        expect(isUnsafeReferenceNumber(Number.MAX_VALUE)).toBe(true);
        expect(isUnsafeReferenceNumber(1.5)).toBe(false);
        expect(isUnsafeReferenceNumber(Number.POSITIVE_INFINITY)).toBe(false);
        expect(isUnsafeReferenceNumber(Number.NaN)).toBe(false);
    });

    it('enforces bounded text fields, IDs and safe labels', () => {
        for (const id of ['', '   ']) {
            const failure = expectFailure(validateReferenceSource({ ...syntheticReferenceSource(), id } as Source, 'reference'));
            expect(failure.issues.map((issue) => issue.code)).toContain('source-id-required');
        }
        const longId = expectFailure(validateReferenceSource({ ...syntheticReferenceSource(), id: 'i'.repeat(129) }, 'reference'));
        expect(longId.issues.map((issue) => issue.code)).toContain('source-id-too-long');
        expect(validateReferenceSource({ ...syntheticReferenceSource(), id: 'i'.repeat(128) }, 'reference').ok).toBe(true);

        const requiredLabel = expectFailure(validateReferenceSource({ ...syntheticReferenceSource(), label: '   ' }, 'reference'));
        expect(requiredLabel.issues.map((issue) => issue.code)).toContain('source-label-required');
        const longLabel = expectFailure(validateReferenceSource({ ...syntheticReferenceSource(), label: 'L'.repeat(121) }, 'reference'));
        expect(longLabel.issues.map((issue) => issue.code)).toContain('source-label-too-long');
        expect(validateReferenceSource({ ...syntheticReferenceSource(), label: 'L'.repeat(120) }, 'reference').ok).toBe(true);

        const longNote = expectFailure(
            validateReferenceSource({ ...syntheticReferenceSource(), note: 'n'.repeat(257) } as Source, 'reference')
        );
        expect(longNote.issues.map((issue) => issue.code)).toContain('source-note-too-long');
        expect(validateReferenceSource({ ...syntheticReferenceSource(), note: 'n'.repeat(256) }, 'reference').ok).toBe(true);

        const longCitation = expectFailure(
            validateReferenceSource({ ...syntheticReferenceSource({ evidence: 'experiment' }), citation: 'c'.repeat(257) }, 'reference')
        );
        expect(longCitation.issues.map((issue) => issue.code)).toContain('source-citation-too-long');
        expect(
            validateReferenceSource({ ...syntheticReferenceSource({ evidence: 'experiment' }), citation: 'c'.repeat(256) }, 'reference').ok
        ).toBe(true);
    });

    it('rejects C0/C1 controls, bidi overrides and path-like labels without echoing paths', () => {
        const controls = [
            { field: 'label', value: 'a\nb' },
            { field: 'label', value: 'a\tb' },
            { field: 'label', value: 'a\u0085b' },
            { field: 'label', value: 'a\u202Eb' },
            { field: 'label', value: 'a\u2066b' },
            { field: 'label', value: 'a\u200Fb' },
            { field: 'label', value: 'a\u061Cb' },
            { field: 'note', value: 'line\nbreak' },
            { field: 'citation', value: 'cite\u2067value' },
            { field: 'id', value: 'id\u202Avalue' }
        ];
        for (const { field, value } of controls) {
            const base =
                field === 'citation'
                    ? syntheticReferenceSource({ evidence: 'experiment', citation: 'valid citation' })
                    : syntheticReferenceSource();
            const failure = expectFailure(validateReferenceSource({ ...base, [field]: value } as Source, 'reference'));
            const code = failure.issues.map((issue) => issue.code).find((entry) => entry.endsWith('-control'));
            expect(code).toBeDefined();
        }

        for (const label of ['a/b', 'a\\b', 'file://secret', 'C:\\secret', 'C:secret', '~secret']) {
            const failure = expectFailure(validateReferenceSource({ ...syntheticReferenceSource(), label } as Source, 'reference'));
            expect(failure.issues.map((issue) => issue.code)).toContain('source-label-path');
            expect(failure.issues.map((issue) => issue.message).join(' ')).not.toContain('secret');
        }
    });
});

describe('validateReferenceSeries', () => {
    it('accepts frozen point and bin series and returns canonical immutable copies', () => {
        expect(validateReferenceSeries(syntheticPointSeries('reference')).ok).toBe(true);
        expect(validateReferenceSeries(syntheticPointSeries('calculation')).ok).toBe(true);
        expect(validateReferenceSeries(syntheticBinsSeries('reference')).ok).toBe(true);
        expect(validateReferenceSeries(syntheticBinsSeries('calculation')).ok).toBe(true);

        const input = {
            ...syntheticPointSeries('reference', {
                meaning: meaning({ quantity: '  e\u0301nergy  ' }),
                grid: { kind: 'points', x: [-0, 1] },
                values: [-0, 2],
                absoluteStandardUncertainty: [-0, 0.5]
            }),
            source: syntheticReferenceSource({ label: '  Re\u0301f  ' })
        };
        const result = validateReferenceSeries(input);
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.value.meaning.quantity).toBe('énergy');
        expect(result.value.source.label).toBe('Réf');
        expect(result.value.grid).toEqual({ kind: 'points', x: [0, 1] });
        expect(result.value.values).toEqual([0, 2]);
        expect(result.value.absoluteStandardUncertainty).toEqual([0, 0.5]);
        if (result.value.grid.kind === 'points') {
            expect(Object.is(result.value.grid.x[0], 0)).toBe(true);
        }
        expect(Object.is(result.value.values[0], 0)).toBe(true);
        expect(Object.is(result.value.absoluteStandardUncertainty?.[0], 0)).toBe(true);
        expect(Object.isFrozen(result.value)).toBe(true);
        expect(Object.isFrozen(result.value.grid)).toBe(true);
        expect(Object.isFrozen(result.value.values)).toBe(true);
        expect(input.grid.kind === 'points' && Object.is(input.grid.x[0], -0)).toBe(true);
    });

    it('enforces sampling and grid compatibility and allows cell-average on either grid', () => {
        for (const sampling of ['bin-integral', 'bin-density'] as const) {
            const failure = expectFailure(
                validateReferenceSeries(
                    syntheticPointSeries('reference', {
                        meaning: meaning({ sampling })
                    })
                )
            );
            expect(failure.issues.map((issue) => issue.code)).toContain('grid-sampling-incompatible');
            expect(failure.issues[0].role).toBe('reference');
            expect(failure.issues[0].message).toContain(sampling);
            expect(failure.issues[0].message.toLowerCase()).toContain('bin boundaries');
        }
        const pointOnBins = expectFailure(
            validateReferenceSeries(
                syntheticBinsSeries('reference', {
                    meaning: meaning({ sampling: 'point' })
                })
            )
        );
        expect(pointOnBins.issues.map((issue) => issue.code)).toContain('grid-sampling-incompatible');
        expect(pointOnBins.issues[0].message).toContain('Sampling rule "point" requires a point grid');
        expect(pointOnBins.issues[0].message.toLowerCase()).toContain('bin boundaries are not compatible');

        expect(
            validateReferenceSeries(
                syntheticPointSeries('reference', {
                    meaning: meaning({ sampling: 'cell-average' })
                })
            ).ok
        ).toBe(true);
        expect(
            validateReferenceSeries(
                syntheticBinsSeries('reference', {
                    meaning: meaning({ sampling: 'cell-average' })
                })
            ).ok
        ).toBe(true);
    });

    it('revalidates role/source pairing and meaning with role-tagged issues', () => {
        const badRole = expectFailure(
            validateReferenceSeries({ ...syntheticPointSeries('reference'), role: 'other' } as unknown as Series)
        );
        expect(badRole.issues.map((issue) => issue.code)).toContain('series-role-invalid');

        const wrongSource = expectFailure(
            validateReferenceSeries({
                ...syntheticPointSeries('reference'),
                source: syntheticCalculationSource('pin')
            } as unknown as Series)
        );
        expect(wrongSource.issues.map((issue) => issue.code)).toContain('source-kind-invalid');
        expect(wrongSource.issues[0].role).toBe('reference');

        const wrongEvidence = expectFailure(
            validateReferenceSeries({
                ...syntheticPointSeries('calculation'),
                source: syntheticReferenceSource({ evidence: 'experiment', citation: 'Citation' })
            } as unknown as Series)
        );
        expect(wrongEvidence.issues.map((issue) => issue.code)).toContain('source-evidence-invalid');

        const badMeaning = expectFailure(
            validateReferenceSeries(syntheticPointSeries('reference', { meaning: meaning({ unit: 'unknown' }) }))
        );
        expect(badMeaning.issues.map((issue) => issue.code)).toContain('meaning-unit-required');
        expect(badMeaning.issues[0].role).toBe('reference');
    });

    it('validates point grids, lengths and finite bounded numbers', () => {
        const mismatch = expectFailure(
            validateReferenceSeries(
                syntheticPointSeries('reference', {
                    grid: { kind: 'points', x: [0, 1] },
                    values: [1],
                    absoluteStandardUncertainty: undefined
                })
            )
        );
        expect(mismatch.issues.map((issue) => issue.code)).toContain('series-values-length');
        expect(mismatch.issues[0].role).toBe('reference');

        const empty = expectFailure(
            validateReferenceSeries(
                syntheticPointSeries('reference', {
                    grid: { kind: 'points', x: [] },
                    values: [],
                    absoluteStandardUncertainty: undefined
                })
            )
        );
        expect(empty.issues.map((issue) => issue.code)).toContain('grid-empty');

        const badKind = expectFailure(
            validateReferenceSeries({
                ...syntheticPointSeries('reference'),
                grid: { kind: 'points-unknown', x: [0] }
            } as unknown as Series)
        );
        expect(badKind.issues.map((issue) => issue.code)).toContain('grid-kind-invalid');

        const nonfinite = expectFailure(
            validateReferenceSeries(
                syntheticPointSeries('reference', {
                    grid: { kind: 'points', x: [0, NaN] },
                    values: [1, 2],
                    absoluteStandardUncertainty: undefined
                })
            )
        );
        expect(nonfinite.issues.map((issue) => issue.code)).toContain('grid-point-nonfinite');
        expect(nonfinite.issues[0].row).toBe(2);

        const largeFinite = validateReferenceSeries(
            syntheticPointSeries('reference', {
                grid: { kind: 'points', x: [0, 1e16] },
                values: [Number.MAX_VALUE, -Number.MAX_VALUE],
                absoluteStandardUncertainty: undefined
            })
        );
        expect(largeFinite.ok).toBe(true);

        for (const x of [
            [0, 0],
            [0.1, 0.10000000000000001],
            [2, 1],
            [-0, 0]
        ]) {
            const failure = expectFailure(
                validateReferenceSeries(
                    syntheticPointSeries('reference', {
                        grid: { kind: 'points', x },
                        values: [1, 2],
                        absoluteStandardUncertainty: undefined
                    })
                )
            );
            expect(failure.issues.map((issue) => issue.code)).toContain('grid-not-increasing');
            expect(failure.issues[0].row).toBe(2);
        }

        const single = validateReferenceSeries(
            syntheticPointSeries('reference', {
                grid: { kind: 'points', x: [1] },
                values: [2],
                absoluteStandardUncertainty: undefined
            })
        );
        expect(single.ok).toBe(true);
    });

    it('validates bin grids including exact contiguity and single rows', () => {
        const single = validateReferenceSeries(
            syntheticBinsSeries('reference', {
                grid: { kind: 'bins', low: [1], high: [2] },
                values: [3],
                absoluteStandardUncertainty: undefined
            })
        );
        expect(single.ok).toBe(true);

        const width = expectFailure(
            validateReferenceSeries(
                syntheticBinsSeries('reference', {
                    grid: { kind: 'bins', low: [1, 2], high: [1, 3] },
                    values: [1, 2],
                    absoluteStandardUncertainty: undefined
                })
            )
        );
        expect(width.issues.map((issue) => issue.code)).toContain('grid-bin-width');

        const order = expectFailure(
            validateReferenceSeries(
                syntheticBinsSeries('reference', {
                    grid: { kind: 'bins', low: [2, 1], high: [3, 2] },
                    values: [1, 2],
                    absoluteStandardUncertainty: undefined
                })
            )
        );
        expect(order.issues.map((issue) => issue.code)).toContain('grid-bins-not-ascending');
        expect(order.issues[0].row).toBe(2);

        for (const grid of [
            { kind: 'bins' as const, low: [1, 3], high: [2, 4] },
            { kind: 'bins' as const, low: [1, 2], high: [3, 4] }
        ]) {
            const failure = expectFailure(
                validateReferenceSeries(
                    syntheticBinsSeries('reference', {
                        grid,
                        values: [1, 2],
                        absoluteStandardUncertainty: undefined
                    })
                )
            );
            expect(failure.issues.map((issue) => issue.code)).toContain('grid-bins-not-contiguous');
            expect(failure.issues[0].row).toBe(2);
        }

        const boundLength = expectFailure(
            validateReferenceSeries(
                syntheticBinsSeries('reference', {
                    grid: { kind: 'bins', low: [1, 2], high: [2] },
                    values: [1, 2],
                    absoluteStandardUncertainty: undefined
                })
            )
        );
        expect(boundLength.issues.map((issue) => issue.code)).toContain('grid-bins-length-mismatch');

        const valueLength = expectFailure(
            validateReferenceSeries(
                syntheticBinsSeries('reference', {
                    grid: { kind: 'bins', low: [1, 2], high: [2, 4] },
                    values: [1],
                    absoluteStandardUncertainty: undefined
                })
            )
        );
        expect(valueLength.issues.map((issue) => issue.code)).toContain('series-values-length');

        const nonfinite = expectFailure(
            validateReferenceSeries(
                syntheticBinsSeries('reference', {
                    grid: { kind: 'bins', low: [1, Infinity], high: [2, 3] },
                    values: [1, 2],
                    absoluteStandardUncertainty: undefined
                })
            )
        );
        expect(nonfinite.issues.map((issue) => issue.code)).toContain('grid-bound-nonfinite');
        expect(nonfinite.issues[0].row).toBe(2);

        const largeBounds = validateReferenceSeries(
            syntheticBinsSeries('reference', {
                grid: { kind: 'bins', low: [0], high: [1e16] },
                values: [1],
                absoluteStandardUncertainty: undefined
            })
        );
        expect(largeBounds.ok).toBe(true);
    });

    it('rejects nonfinite values and enforces the row cap', () => {
        for (const value of [NaN, Infinity, -Infinity]) {
            const failure = expectFailure(validateReferenceSeries(syntheticPointSeries('reference', { values: [1, 2, value, 4] })));
            expect(failure.issues.map((issue) => issue.code)).toContain('series-value-nonfinite');
            expect(failure.issues[0].row).toBe(3);
            expect(failure.issues[0].role).toBe('reference');
        }
        const finite = validateReferenceSeries(syntheticPointSeries('reference', { values: [1, 2, 1e16, 4] }));
        expect(finite.ok).toBe(true);

        const x200 = Array.from({ length: 200 }, (_, index) => index);
        const values200 = Array.from({ length: 200 }, () => 1);
        expect(
            validateReferenceSeries(
                syntheticPointSeries('reference', {
                    grid: { kind: 'points', x: x200 },
                    values: values200,
                    absoluteStandardUncertainty: undefined
                })
            ).ok
        ).toBe(true);
        const failure201 = expectFailure(
            validateReferenceSeries(
                syntheticPointSeries('reference', {
                    grid: { kind: 'points', x: [...x200, 200] },
                    values: [...values200, 1],
                    absoluteStandardUncertainty: undefined
                })
            )
        );
        expect(failure201.issues.map((issue) => issue.code)).toContain('series-too-many-rows');
    });

    it('validates uncertainty length, finiteness, sign, safety and declared meaning', () => {
        const length = expectFailure(
            validateReferenceSeries(syntheticPointSeries('reference', { absoluteStandardUncertainty: [0.1, 0.2] }))
        );
        expect(length.issues.map((issue) => issue.code)).toContain('uncertainty-length');

        const invalid = expectFailure(
            validateReferenceSeries(
                syntheticPointSeries('reference', {
                    absoluteStandardUncertainty: 'bad' as unknown as readonly number[]
                })
            )
        );
        expect(invalid.issues.map((issue) => issue.code)).toContain('uncertainty-invalid');

        for (const [u, code] of [
            [[0.1, 0.2, NaN, 0], 'uncertainty-nonfinite'],
            [[0.1, 0.2, -0.1, 0], 'uncertainty-negative']
        ] as const) {
            const failure = expectFailure(validateReferenceSeries(syntheticPointSeries('reference', { absoluteStandardUncertainty: u })));
            expect(failure.issues.map((issue) => issue.code)).toContain(code);
            expect(failure.issues[0].row).toBe(3);
        }

        for (const uncertaintyMeaning of [undefined, '', '   ']) {
            const failure = expectFailure(
                validateReferenceSeries(
                    syntheticPointSeries('reference', {
                        meaning: meaning({ uncertaintyMeaning })
                    })
                )
            );
            expect(failure.issues.map((issue) => issue.code)).toContain('uncertainty-meaning-required');
            expect(failure.issues[0].role).toBe('reference');
            expect(failure.issues[0].message).toContain('Require an explicit declaration of meaning');
            expect(failure.issues[0].message).toContain('absolute-standard');
        }

        for (const uncertaintyMeaning of [
            'unknown',
            'N/A',
            'relative percent',
            'percent',
            'relative',
            'interval',
            'Absolute standard uncertainty in V'
        ]) {
            const failure = expectFailure(
                validateReferenceSeries(
                    syntheticPointSeries('reference', {
                        meaning: meaning({ uncertaintyMeaning })
                    })
                )
            );
            expect(failure.issues.map((issue) => issue.code)).toContain('meaning-uncertainty-meaning-invalid');
            expect(failure.issues[0].role).toBe('reference');
            expect(failure.issues[0].message).toContain('Only absolute standard uncertainty in y units is supported');
        }
        const validType = validateReferenceSeries(
            syntheticPointSeries('reference', {
                meaning: meaning({ uncertaintyMeaning: 'absolute-standard' })
            })
        );
        expect(validType.ok).toBe(true);
        if (validType.ok) {
            expect(validType.value.meaning.uncertaintyMeaning).toBe('absolute-standard');
        }

        const endpoints = expectFailure(
            validateReferenceSeries(
                syntheticPointSeries('reference', {
                    grid: { kind: 'points', x: [0, 1] },
                    values: [Number.MAX_VALUE, -Number.MAX_VALUE],
                    absoluteStandardUncertainty: [Number.MAX_VALUE, Number.MAX_VALUE]
                })
            )
        );
        expect(endpoints.issues.map((issue) => issue.code)).toContain('uncertainty-endpoint-nonfinite');
        expect(endpoints.issues.map((issue) => issue.row)).toEqual([1, 2]);
        expect(endpoints.issues[0].role).toBe('reference');
        expect(endpoints.issues[0].message.toLowerCase()).toContain('binary64');

        const zero = validateReferenceSeries(
            syntheticPointSeries('reference', {
                absoluteStandardUncertainty: [0, 0, 0, -0]
            })
        );
        expect(zero.ok).toBe(true);
        if (zero.ok) {
            expect(zero.value.absoluteStandardUncertainty).toEqual([0, 0, 0, 0]);
            expect(Object.is(zero.value.absoluteStandardUncertainty?.[3], 0)).toBe(true);
        }
    });

    it('bounds issues and counts omitted findings', () => {
        const values = Array.from({ length: 15 }, () => NaN);
        const grid = { kind: 'points' as const, x: Array.from({ length: 15 }, (_, index) => index) };
        const failure = expectFailure(
            validateReferenceSeries(
                syntheticPointSeries('reference', {
                    grid,
                    values,
                    absoluteStandardUncertainty: undefined
                })
            )
        );
        expect(failure.issues).toHaveLength(REFERENCE_CSV_LIMITS.maxIssues);
        expect(failure.omitted).toBe(5);
        expect(failure.issues.every((issue) => issue.role === 'reference')).toBe(true);
    });
});
