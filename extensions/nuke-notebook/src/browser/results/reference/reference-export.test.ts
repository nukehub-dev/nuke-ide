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

import { describe, expect, it, vi } from 'vitest';
import {
    buildSyntheticBinsApplied,
    buildSyntheticPointApplied,
    SYNTHETIC_POINT_REFERENCE_DIGEST,
    syntheticCalculationSource,
    syntheticReferenceSource
} from './reference-fixtures.test-support';
import type { Applied, CalculationEvidence, Evidence, PlotView, Row } from './reference-types';
import {
    buildReferenceChartScene,
    buildReferenceCsv,
    buildReferenceFigureSvg,
    downloadReferenceCsv,
    exportReferencePng,
    formatReferenceNumber,
    neutralizeReferenceCsvText,
    REFERENCE_CHART_MIN_WIDTH,
    REFERENCE_EXPORT_PADDING,
    REFERENCE_EXPORT_WIDTH,
    referenceCsvFilename,
    referenceExportAllowed,
    referenceFilenameDiscriminator,
    referencePngFilename,
    ratioMinimumSpanNote,
    sanitizeReferenceFilenamePart
} from './reference-export';
interface ParsedCsv {
    readonly header: readonly string[];
    readonly rows: readonly (readonly string[])[];
}

/** Strict RFC 4180 parser used to verify the actual exported file. */
function parseCsv(text: string): ParsedCsv {
    const records: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    let index = 0;
    while (index < text.length) {
        const char = text[index];
        if (quoted) {
            if (char === '"') {
                if (text[index + 1] === '"') {
                    cell += '"';
                    index += 2;
                    continue;
                }
                quoted = false;
                index += 1;
                continue;
            }
            cell += char;
            index += 1;
            continue;
        }
        if (char === '"') {
            if (cell.length !== 0) {
                throw new Error('quote inside unquoted field');
            }
            quoted = true;
            index += 1;
            continue;
        }
        if (char === ',') {
            row.push(cell);
            cell = '';
            index += 1;
            continue;
        }
        if (char === '\r' && text[index + 1] === '\n') {
            row.push(cell);
            records.push(row);
            row = [];
            cell = '';
            index += 2;
            continue;
        }
        cell += char;
        index += 1;
    }
    if (quoted) {
        throw new Error('unterminated quoted field');
    }
    if (cell.length > 0 || row.length > 0) {
        row.push(cell);
        records.push(row);
    }
    if (records.length === 0) {
        throw new Error('empty csv');
    }
    const header = records[0];
    for (const record of records) {
        if (record.length !== header.length) {
            throw new Error(`row width ${record.length} differs from header ${header.length}`);
        }
    }
    return { header, rows: records.slice(1) };
}

function column(csv: ParsedCsv, name: string): string[] {
    const index = csv.header.indexOf(name);
    if (index < 0) {
        throw new Error(`missing column ${name}`);
    }
    return csv.rows.map((row) => row[index]);
}

function extractSvgTexts(svg: string): Array<{ x: number; y: number; fontSize: number; text: string }> {
    return Array.from(svg.matchAll(/<text[^>]*\bx="([^"]+)"[^>]*\by="([^"]+)"[^>]*font-size="([^"]+)"[^>]*>([\s\S]*?)<\/text>/g)).map(
        (match) => ({
            x: Number(match[1]),
            y: Number(match[2]),
            fontSize: Number(match[3]),
            text: match[4]
                .replace(/&amp;/g, '&')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&quot;/g, '"')
                .replace(/&apos;/g, "'")
        })
    );
}

function buildPoint(
    options: {
        referenceEvidence?: Evidence;
        calculationKind?: 'csv' | 'pin' | 'output';
        calculationEvidence?: CalculationEvidence;
    } = {}
): Applied {
    const base = buildSyntheticPointApplied();
    const referenceEvidence = options.referenceEvidence ?? base.reference.source.evidence;
    const referenceSource = syntheticReferenceSource({
        evidence: referenceEvidence,
        ...(referenceEvidence === 'experiment' ? { citation: 'Synthetic test citation, table 1' } : {})
    });
    const calculationKind = options.calculationKind ?? 'csv';
    const calculationSource = syntheticCalculationSource(calculationKind, {
        evidence: options.calculationEvidence ?? base.calculation.source.evidence,
        label: base.calculation.source.label,
        id: base.calculation.source.id,
        note: 'Invented for tests',
        ...(calculationKind === 'csv' ? { digest: '2'.repeat(64) } : { run: 'Run 1' })
    });
    return {
        ...base,
        reference: { ...base.reference, source: referenceSource },
        calculation: { ...base.calculation, source: calculationSource }
    };
}

function buildBins(referenceEvidence: Evidence = 'synthetic'): Applied {
    const base = buildSyntheticBinsApplied();
    return {
        ...base,
        reference: {
            ...base.reference,
            source: syntheticReferenceSource({
                digest: '3'.repeat(64),
                label: 'Synthetic bin reference',
                evidence: referenceEvidence,
                ...(referenceEvidence === 'experiment' ? { citation: 'Synthetic test citation, table 2' } : {})
            })
        }
    };
}

describe('reference CSV export', () => {
    it('reparses as one aligned CSV with metadata, both sides, full precision and mask reasons', () => {
        const applied = buildPoint({
            referenceEvidence: 'experiment',
            calculationKind: 'output',
            calculationEvidence: 'simulation'
        });
        const csvText = buildReferenceCsv(applied);
        const csv = parseCsv(csvText);
        expect(csv.rows).toHaveLength(4);
        expect(column(csv, 'row')).toEqual(['1', '2', '3', '4']);
        expect(column(csv, 'x')).toEqual(['0', '1', '2', '3']);
        expect(column(csv, 'low').every((cell) => cell === '')).toBe(true);
        expect(column(csv, 'high').every((cell) => cell === '')).toBe(true);
        expect(column(csv, 'reference_value')).toEqual(['2', '0', '-4', '0.000001']);
        expect(column(csv, 'reference_u')).toEqual(['0.2', '0.1', '0', '1e-8']);
        expect(column(csv, 'calculation_value')).toEqual(['3', '1', '-3', '8e-7']);
        expect(column(csv, 'calculation_u').every((cell) => cell === '')).toBe(true);
        expect(column(csv, 'signed_residual').map(Number)).toEqual([1, 1, 1, -2e-7]);
        expect(column(csv, 'relative_difference')).toEqual(['0.5', '', '0.25', '-0.2']);
        expect(column(csv, 'ratio')).toEqual(['1.5', '', '0.75', '0.8']);
        expect(column(csv, 'relative_difference_mask_reason')).toEqual(['', 'zero-reference', '', '']);
        expect(column(csv, 'ratio_mask_reason')).toEqual(['', 'zero-reference', '', '']);
        expect(column(csv, 'signed_residual_mask_reason').every((cell) => cell === '')).toBe(true);
        expect(column(csv, 'reference_label').every((cell) => cell === 'Synthetic reference')).toBe(true);
        expect(column(csv, 'reference_id').every((cell) => cell === 'reference')).toBe(true);
        expect(column(csv, 'reference_digest').every((cell) => cell === SYNTHETIC_POINT_REFERENCE_DIGEST)).toBe(true);
        expect(column(csv, 'reference_evidence').every((cell) => cell === 'experiment')).toBe(true);
        expect(column(csv, 'reference_citation').every((cell) => cell === 'Synthetic test citation, table 1')).toBe(true);
        expect(column(csv, 'reference_note').every((cell) => cell === 'Invented for tests')).toBe(true);
        expect(column(csv, 'calculation_kind').every((cell) => cell === 'output')).toBe(true);
        expect(column(csv, 'calculation_run').every((cell) => cell === 'Run 1')).toBe(true);
        expect(column(csv, 'calculation_evidence').every((cell) => cell === 'simulation')).toBe(true);
        expect(column(csv, 'quantity').every((cell) => cell === 'Signal')).toBe(true);
        expect(column(csv, 'unit').every((cell) => cell === 'V')).toBe(true);
        expect(column(csv, 'coordinate').every((cell) => cell === 'Time')).toBe(true);
        expect(column(csv, 'coordinate_unit').every((cell) => cell === 's')).toBe(true);
        expect(column(csv, 'sampling').every((cell) => cell === 'point')).toBe(true);
        expect(column(csv, 'normalization').every((cell) => cell === '1')).toBe(true);
        expect(column(csv, 'region').every((cell) => cell === 'whole domain')).toBe(true);
        expect(column(csv, 'state').every((cell) => cell === 'steady')).toBe(true);
        expect(column(csv, 'reference_transformations').every((cell) => cell === 'None')).toBe(true);
        expect(column(csv, 'calculation_transformations').every((cell) => cell === 'None')).toBe(true);
        expect(column(csv, 'mapping_summary')[0]).toContain('Reference: x_s');
        expect(column(csv, 'mapping_summary')[0]).toContain('Calculation: x_s');
        expect(column(csv, 'ratio_label').every((cell) => cell === 'C/E')).toBe(true);
        expect(column(csv, 'reference_data_type').every((cell) => cell === 'non-spectral')).toBe(true);
        expect(column(csv, 'calculation_data_type').every((cell) => cell === 'non-spectral')).toBe(true);
        expect(column(csv, 'reference_uncertainty_type').every((cell) => cell === 'absolute-standard')).toBe(true);
        expect(column(csv, 'calculation_uncertainty_type').every((cell) => cell === 'absolute-standard')).toBe(true);
        expect(csv.header).not.toContain('reference_uncertainty_meaning');
        expect(csv.header).not.toContain('calculation_uncertainty_meaning');
        // Negative numbers stay typed numeric cells, never quoted or prefixed.
        expect(csvText).toContain(',-4,0,-3,');
        expect(csvText).toContain(',-2e-7,-0.2,0.8,');
        expect(csvText).not.toContain("'-4");
        expect(csvText).not.toContain('"-4"');
        expect(csvText).not.toContain("'-2e-7");
    });

    it('keeps bins with low/high bounds and canonical mask reasons', () => {
        const applied = buildBins('regression');
        const csv = parseCsv(buildReferenceCsv(applied));
        expect(column(csv, 'grid_kind').every((cell) => cell === 'bins')).toBe(true);
        expect(column(csv, 'x').every((cell) => cell === '')).toBe(true);
        expect(column(csv, 'low')).toEqual(['1', '2', '4']);
        expect(column(csv, 'high')).toEqual(['2', '4', '8']);
        expect(column(csv, 'reference_value')).toEqual(['10', '5', '0']);
        expect(column(csv, 'ratio')).toEqual(['0.9', '1.2', '']);
        expect(column(csv, 'ratio_mask_reason')).toEqual(['', '', 'zero-reference']);
        expect(column(csv, 'ratio_label').every((cell) => cell === 'Calculation / reference')).toBe(true);
        expect(column(csv, 'reference_data_type').every((cell) => cell === 'spectral')).toBe(true);
        expect(column(csv, 'calculation_data_type').every((cell) => cell === 'spectral')).toBe(true);
        expect(buildReferenceCsv(applied)).not.toContain('C/E');
    });

    it('writes data type and uncertainty type columns with blanks for unsupplied uncertainty', () => {
        const base = buildPoint({ referenceEvidence: 'experiment' });
        const noUncertainty: Applied = {
            ...base,
            reference: {
                ...base.reference,
                absoluteStandardUncertainty: undefined,
                meaning: { ...base.reference.meaning, uncertaintyMeaning: undefined }
            }
        };
        const csv = parseCsv(buildReferenceCsv(noUncertainty));
        expect(column(csv, 'reference_data_type')[0]).toBe('non-spectral');
        expect(column(csv, 'calculation_data_type')[0]).toBe('non-spectral');
        expect(column(csv, 'reference_uncertainty_type').every((cell) => cell === '')).toBe(true);
        expect(column(csv, 'calculation_uncertainty_type').every((cell) => cell === 'absolute-standard')).toBe(true);
        expect(csv.header).not.toContain('reference_uncertainty_meaning');
        expect(csv.header).not.toContain('calculation_uncertainty_meaning');
    });

    it('neutralizes formula-like text after leading whitespace and controls while keeping RFC escaping', () => {
        expect(neutralizeReferenceCsvText('=SUM(A1)')).toBe("'=SUM(A1)");
        expect(neutralizeReferenceCsvText('  =SUM(A1)')).toBe("'  =SUM(A1)");
        expect(neutralizeReferenceCsvText('\t=1+1')).toBe("'\t=1+1");
        expect(neutralizeReferenceCsvText('\r=1+1')).toBe("'\r=1+1");
        expect(neutralizeReferenceCsvText(' +1')).toBe("' +1");
        expect(neutralizeReferenceCsvText(' -1')).toBe("' -1");
        expect(neutralizeReferenceCsvText(' @cmd')).toBe("' @cmd");
        expect(neutralizeReferenceCsvText('plain, "quoted" text')).toBe('plain, "quoted" text');
        expect(neutralizeReferenceCsvText('  ordinary label')).toBe('  ordinary label');
        const base = buildPoint({ referenceEvidence: 'experiment' });
        const dangerous: Applied = {
            ...base,
            reference: {
                ...base.reference,
                source: syntheticReferenceSource({
                    id: '=id,1',
                    label: ' \t=SUM(A1),"quoted"',
                    citation: '  @cite,with,commas "and quotes"',
                    note: '\t\r+note',
                    digest: SYNTHETIC_POINT_REFERENCE_DIGEST,
                    evidence: 'experiment'
                })
            },
            calculation: {
                ...base.calculation,
                source: syntheticCalculationSource('pin', {
                    id: '-pin',
                    label: '  =calc',
                    note: '-120',
                    citation: 'plain citation'
                })
            },
            mappingSummary: ['  =mapping, one', '@mapping two'],
            transformations: { reference: ' +2', calculation: '\t=calc transform' }
        };
        const csv = parseCsv(buildReferenceCsv(dangerous));
        const label = column(csv, 'reference_label')[0];
        expect(label.startsWith("'")).toBe(true);
        expect(label).toContain('=SUM(A1)');
        expect(label).toContain('"quoted"');
        expect(column(csv, 'reference_id')[0]).toBe('reference');
        expect(column(csv, 'reference_citation')[0].startsWith("'")).toBe(true);
        expect(column(csv, 'reference_note')[0].startsWith("'")).toBe(true);
        expect(column(csv, 'calculation_id')[0]).toBe('calculation-1');
        expect(column(csv, 'calculation_label')[0].startsWith("'")).toBe(true);
        expect(column(csv, 'calculation_note')[0].startsWith("'")).toBe(true);
        expect(column(csv, 'mapping_summary')[0].startsWith("'")).toBe(true);
        expect(column(csv, 'reference_transformations')[0].startsWith("'")).toBe(true);
        expect(column(csv, 'calculation_transformations')[0].startsWith("'")).toBe(true);
        expect(column(csv, 'reference_value')[0]).toBe('2');
        const raw = buildReferenceCsv(dangerous);
        expect(raw).toContain('"\' \t=SUM(A1),""quoted"""');
    });

    it('escapes commas, quotes and CR/LF per RFC 4180 with unique safe headers', () => {
        const base = buildSyntheticPointApplied();
        const tricky: Applied = {
            ...base,
            calculation: {
                ...base.calculation,
                source: syntheticCalculationSource('csv', { note: 'line one, "two"\r\nline three' })
            }
        };
        const csvText = buildReferenceCsv(tricky);
        expect(csvText.trimEnd().split('\r\n').length).toBeGreaterThan(5);
        const csv = parseCsv(csvText);
        expect(column(csv, 'calculation_note')[0]).toBe('line one, "two"\r\nline three');
        expect(new Set(csv.header).size).toBe(csv.header.length);
        for (const heading of csv.header) {
            expect(heading).toMatch(/^[a-z][a-z0-9_]*$/);
        }
    });

    it('exports 200 rows preserving original order, precision and mask reasons', () => {
        const base = buildSyntheticPointApplied();
        const rows: Row[] = [];
        const x: number[] = [];
        const refValues: number[] = [];
        const calcValues: number[] = [];
        for (let index = 0; index < 200; index += 1) {
            const value = index === 0 ? 0.1 + 0.2 : index * 1.23456789012345e-7;
            x.push(index === 0 ? 0 : index * 0.125);
            refValues.push(value);
            calcValues.push(-value * 1.5);
            rows.push({
                index,
                delta: { value: -2.5 * value },
                relative: index === 7 ? { value: null, reason: 'nonfinite-result' } : { value: -2.5 },
                ratio: index === 7 ? { value: null, reason: 'nonfinite-result' } : { value: -1.5 }
            });
        }
        const applied: Applied = {
            ...base,
            reference: { ...base.reference, grid: { kind: 'points', x }, values: refValues },
            calculation: { ...base.calculation, grid: { kind: 'points', x }, values: calcValues },
            rows
        };
        const csv = parseCsv(buildReferenceCsv(applied));
        expect(csv.rows).toHaveLength(200);
        expect(column(csv, 'row')[199]).toBe('200');
        expect(column(csv, 'reference_value')[0]).toBe(formatReferenceNumber(0.1 + 0.2));
        expect(column(csv, 'reference_value')[0]).toBe('0.30000000000000004');
        expect(column(csv, 'reference_value')[199]).toBe(formatReferenceNumber(199 * 1.23456789012345e-7));
        expect(column(csv, 'calculation_value')[199]).toBe(formatReferenceNumber(-199 * 1.23456789012345e-7 * 1.5));
        expect(column(csv, 'relative_difference_mask_reason')[7]).toBe('nonfinite-result');
        expect(column(csv, 'relative_difference')[7]).toBe('');
        expect(column(csv, 'relative_difference_mask_reason')[8]).toBe('');
    });

    it('sanitizes filenames and never emits local paths', () => {
        const base = buildSyntheticPointApplied();
        const withPaths: Applied = {
            ...base,
            reference: {
                ...base.reference,
                source: syntheticReferenceSource({ label: '../../secret/label?*<>|', id: '/home/user/ref' })
            }
        };
        const csvFilename = referenceCsvFilename(withPaths);
        expect(csvFilename.endsWith('.csv')).toBe(true);
        expect(csvFilename).not.toMatch(/[\\/]/);
        expect(csvFilename).not.toContain('..');
        expect(csvFilename).not.toContain('?');
        const pngFilename = referencePngFilename(withPaths, 'ratio');
        expect(pngFilename.endsWith('.png')).toBe(true);
        expect(pngFilename).not.toMatch(/[\\/]/);
        expect(pngFilename).toContain('calculation');
        expect(sanitizeReferenceFilenamePart('  A / B  ', 'fallback')).toBe('a-b');
        expect(sanitizeReferenceFilenamePart('???', 'fallback')).toBe('fallback');
        const csvText = buildReferenceCsv(withPaths);
        expect(csvText).not.toContain('/home/user');
        expect(csvText).not.toContain('../../secret');
    });
});

describe('reference PNG SVG export', () => {
    it('contains both plots, applied provenance, uncertainty wording, masks and metric wording', () => {
        const applied = buildPoint({
            referenceEvidence: 'experiment',
            calculationKind: 'pin',
            calculationEvidence: 'simulation'
        });
        const svg = buildReferenceFigureSvg(applied, 'ratio', { width: 760, theme: 'light' });
        expect(svg.startsWith('<svg')).toBe(true);
        expect(svg).toContain(`width="${REFERENCE_EXPORT_WIDTH}"`);
        expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
        expect(svg).toContain('role="img"');
        expect(svg).toContain('nuke-reference-overlay');
        expect(svg).toContain('nuke-reference-metric-plot');
        expect(svg).toContain('Synthetic reference');
        expect(svg).toContain('Synthetic calculation');
        expect(svg).not.toContain('ref-synthetic');
        expect(svg).not.toContain('calc-synthetic');
        expect(svg).toContain('Run 1');
        expect(svg).toContain('Synthetic test citation, table 1');
        expect(svg).toContain('Invented for tests');
        expect(svg).toContain('Signal');
        expect(svg).toContain('Time');
        expect(svg).toContain('V');
        expect(svg).toContain('s');
        expect(svg).toContain('point');
        expect(svg).toContain('whole domain');
        expect(svg).toContain('steady');
        expect(svg).toContain('None');
        expect(svg).toContain('Reference: x_s');
        expect(svg).toContain('Calculation: x_s');
        expect(svg).toContain('Descriptive comparison');
        expect(svg).toContain('no propagation');
        const svgAllText = extractSvgTexts(svg)
            .map((entry) => entry.text)
            .join(' ');
        expect(svgAllText).toContain('Data type: Reference Non-spectral; calculation Non-spectral');
        expect(svgAllText).toContain(
            'Uncertainty type: reference Absolute standard uncertainty in y units; calculation Absolute standard uncertainty in y units'
        );
        expect(svg).not.toContain('absolute-standard');
        expect(svg).toContain('Supplied uncertainty:');
        expect(svg).toContain('zero reference');
        expect(svg).toContain('C/E');
        expect(svg).not.toContain('Calculation / reference');
        expect(svg).toContain('data-guide="unity"');
        expect(svg).not.toContain('data-guide="zero"');
        expect(svg).toContain('<circle');
        expect(svg).toContain('<rect');
        expect(svg).toContain('stroke-dasharray="6 3"');
        const overlayMatch = /<g class="nuke-reference-overlay"[^>]*>([\s\S]*?)<\/g>\s*<g class="nuke-reference-metric-plot"/.exec(svg);
        expect(overlayMatch).not.toBeNull();
        const metricMatch = /<g class="nuke-reference-metric-plot"[^>]*>([\s\S]*?)<\/g>\s*<g class="nuke-reference-provenance"/.exec(svg);
        expect(metricMatch).not.toBeNull();
        expect(overlayMatch?.[1]).toContain('nuke-reference-uncertainty');
        expect(metricMatch?.[1]).not.toContain('nuke-reference-uncertainty');
        expect(svg).not.toContain('<script');
        expect(svg).not.toContain(' title=');
        expect(svg).not.toContain('/home/');
    });

    it('never uses C/E for regression and omits the unity guide from relative difference', () => {
        const applied = buildPoint({ referenceEvidence: 'regression' });
        const ratioSvg = buildReferenceFigureSvg(applied, 'ratio', { width: 760 });
        expect(ratioSvg).toContain('Calculation / reference');
        expect(ratioSvg).not.toContain('C/E');
        expect(ratioSvg).toContain('data-guide="unity"');
        const relativeSvg = buildReferenceFigureSvg(applied, 'relative', { width: 760 });
        expect(relativeSvg).not.toContain('data-guide=');
        expect(relativeSvg).toContain('Relative difference');
        const deltaSvg = buildReferenceFigureSvg(applied, 'delta', { width: 760 });
        expect(deltaSvg).toContain('data-guide="zero"');
        expect(deltaSvg).not.toContain('data-guide="unity"');
        expect(deltaSvg).toContain('Signed residual');
    });

    it('wraps long provenance inside the edge padding without clipping or truncation', () => {
        const base = buildBins('published-calculation');
        const longLabel =
            'Synthetic reference with an extremely long descriptive label used to force deterministic wrapping inside the export '
                .repeat(2)
                .slice(0, 120);
        const longCitation =
            'Synthetic citation with a very long table locator, commas, and enough words to need multiple wrapped lines inside the provenance block '
                .repeat(3)
                .slice(0, 256);
        const longNote = 'Synthetic note about transformations and conditions; '.repeat(7).slice(0, 256);
        const applied: Applied = {
            ...base,
            reference: {
                ...base.reference,
                source: syntheticReferenceSource({
                    label: longLabel,
                    citation: longCitation,
                    note: longNote,
                    evidence: 'published-calculation'
                })
            },
            calculation: { ...base.calculation },
            mappingSummary: [
                'Reference: a very long mapping summary that must wrap across several lines without ever being truncated or clipped',
                'Calculation: another long mapping summary with columns and notes that stays fully visible in the exported figure'
            ],
            transformations: {
                reference: 'Applied a long synthetic transformation description that wraps cleanly without clipping at the edge',
                calculation: 'Applied another long synthetic transformation description that also wraps cleanly'
            }
        };
        const measure = (text: string, fontSize: number, fontWeight = 400): number => text.length * fontSize * 0.62 + fontWeight * 0.01;
        const svg = buildReferenceFigureSvg(applied, 'relative', {
            width: 620,
            measureText: measure,
            theme: 'light'
        });
        expect(svg).toContain('width="620"');
        const height = Number(/\bheight="([^"]+)"/.exec(svg)?.[1]);
        expect(Number.isFinite(height)).toBe(true);
        expect(height).toBeGreaterThan(700);
        const texts = Array.from(
            svg.matchAll(/<text[^>]*\bx="([^"]+)"[^>]*\by="([^"]+)"[^>]*font-size="([^"]+)"[^>]*>([\s\S]*?)<\/text>/g)
        ).map((match) => ({
            x: Number(match[1]),
            y: Number(match[2]),
            fontSize: Number(match[3]),
            text: match[4]
                .replace(/&amp;/g, '&')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&quot;/g, '"')
                .replace(/&apos;/g, "'")
        }));
        expect(texts.length).toBeGreaterThan(30);
        const contentWidth = 620 - REFERENCE_EXPORT_PADDING * 2;
        for (const entry of texts) {
            expect(entry.x).toBeGreaterThanOrEqual(0);
            expect(entry.x).toBeLessThan(620);
            expect(entry.y).toBeGreaterThan(0);
            expect(entry.y + entry.fontSize * 0.25).toBeLessThanOrEqual(height - REFERENCE_EXPORT_PADDING + 2);
            if (entry.x >= REFERENCE_EXPORT_PADDING && entry.x < REFERENCE_EXPORT_PADDING + contentWidth) {
                const width = measure(entry.text, entry.fontSize);
                if (!entry.text.includes('Energy') && entry.x === REFERENCE_EXPORT_PADDING) {
                    expect(width).toBeLessThanOrEqual(contentWidth + 1);
                }
            }
        }
        const allText = texts.map((entry) => entry.text).join(' ');
        expect(allText).toContain('Synthetic reference with an extremely long descriptive label');
        expect(allText).toContain('Synthetic citation with a very long table locator');
        expect(allText).toContain('Synthetic note about transformations and conditions');
        expect(allText).toContain('Applied a long synthetic transformation description');
        expect(allText).toContain('another long mapping summary with columns');
        expect(allText).not.toContain('\u2026');
        expect(svg).not.toContain('clip-path');
        // Long content reflows into more lines than the short fixture at the same width.
        const shortSvg = buildReferenceFigureSvg(base, 'relative', { width: 620, measureText: measure });
        const shortHeight = Number(/\bheight="([^"]+)"/.exec(shortSvg)?.[1]);
        expect(height).toBeGreaterThan(shortHeight);
        // Deterministic output independent of dock width.
        expect(buildReferenceFigureSvg(applied, 'relative', { width: 620, measureText: measure })).toBe(svg);
    });

    it('renders a solid background and readable light and dark palettes', () => {
        const applied = buildSyntheticPointApplied();
        const light = buildReferenceFigureSvg(applied, 'delta', { width: 760, theme: 'light' });
        const dark = buildReferenceFigureSvg(applied, 'delta', { width: 760, theme: 'dark' });
        expect(light).toMatch(/<rect x="0" y="0" width="760" height="[\d.]+" fill="#ffffff"/);
        expect(dark).toMatch(/<rect x="0" y="0" width="760" height="[\d.]+" fill="#121820"/);
        expect(light).toContain('fill="#006c88"');
        expect(light).toContain('fill="#af4c10"');
        expect(dark).toContain('fill="#57d8e8"');
        expect(dark).toContain('fill="#ffad70"');
        expect(light).not.toBe(dark);
    });

    it('includes full 64-character SHA-256 digests wrapped without truncation in provenance', () => {
        const applied = buildSyntheticPointApplied();
        const measure = (text: string, fontSize: number, fontWeight = 400): number => text.length * fontSize * 0.62 + fontWeight * 0.01;
        const svg = buildReferenceFigureSvg(applied, 'delta', { width: 620, measureText: measure });
        const allText = extractSvgTexts(svg)
            .map((entry) => entry.text)
            .join(' ');
        expect(allText).toContain('Reference SHA-256 digest:');
        expect(allText).toContain('Calculation SHA-256 digest:');
        expect(allText).toContain(SYNTHETIC_POINT_REFERENCE_DIGEST);
        expect(allText).toContain('2'.repeat(64));
        expect(allText).not.toContain('111111111111...');
    });

    it('keeps extreme finite values and overflowing uncertainty endpoints free of NaN/Infinity output', () => {
        const base = buildSyntheticPointApplied();
        const extreme: Applied = {
            ...base,
            reference: {
                ...base.reference,
                values: [Number.MAX_VALUE, -Number.MAX_VALUE, 0, Number.MIN_VALUE],
                absoluteStandardUncertainty: [Number.MAX_VALUE, 0, 0, Math.abs(Number.MIN_VALUE)]
            },
            calculation: {
                ...base.calculation,
                values: [-Number.MAX_VALUE, Number.MAX_VALUE, Number.MIN_VALUE, 0]
            },
            rows: [
                {
                    index: 0,
                    delta: { value: Number.MAX_VALUE },
                    relative: { value: null, reason: 'nonfinite-result' },
                    ratio: { value: null, reason: 'nonfinite-result' }
                },
                {
                    index: 1,
                    delta: { value: null, reason: 'nonfinite-result' },
                    relative: { value: null, reason: 'nonfinite-result' },
                    ratio: { value: -1 }
                },
                {
                    index: 2,
                    delta: { value: Number.MIN_VALUE },
                    relative: { value: 1 },
                    ratio: { value: 1 }
                },
                {
                    index: 3,
                    delta: { value: -Number.MIN_VALUE },
                    relative: { value: 0 },
                    ratio: { value: 0 }
                }
            ]
        };
        for (const metric of ['delta', 'relative', 'ratio'] as const) {
            const scene = buildReferenceChartScene(extreme, metric, { width: 509 });
            expect(Number.isFinite(scene.width)).toBe(true);
            expect(Number.isFinite(scene.height)).toBe(true);
            expect(Number.isFinite(scene.overlay.yMin)).toBe(true);
            expect(Number.isFinite(scene.overlay.yMax)).toBe(true);
            expect(Number.isFinite(scene.metric.yMin)).toBe(true);
            expect(Number.isFinite(scene.metric.yMax)).toBe(true);
            for (const row of scene.rows) {
                for (const value of [row.xLow, row.xHigh, row.xCenter, row.referenceY, row.calculationY, row.metricY]) {
                    if (value !== undefined) {
                        expect(Number.isFinite(value)).toBe(true);
                    }
                }
            }
            for (const primitive of scene.primitives) {
                if (primitive.kind === 'line') {
                    expect(Number.isFinite(primitive.x1)).toBe(true);
                    expect(Number.isFinite(primitive.y1)).toBe(true);
                    expect(Number.isFinite(primitive.x2)).toBe(true);
                    expect(Number.isFinite(primitive.y2)).toBe(true);
                } else if (primitive.kind === 'path') {
                    expect(primitive.d).not.toMatch(/NaN|Infinity|undefined/);
                } else if (primitive.kind === 'marker') {
                    expect(Number.isFinite(primitive.cx)).toBe(true);
                    expect(Number.isFinite(primitive.cy)).toBe(true);
                    expect(Number.isFinite(primitive.size)).toBe(true);
                } else {
                    expect(Number.isFinite(primitive.x)).toBe(true);
                    expect(Number.isFinite(primitive.y)).toBe(true);
                }
            }
            const svg = buildReferenceFigureSvg(extreme, metric, { width: 760 });
            expect(svg).not.toMatch(/NaN|Infinity/);
            expect(svg).toContain('</svg>');
        }
    });

    it('uses adaptive offset axes for coordinates 10000-10002 without repeated labels', () => {
        const base = buildSyntheticPointApplied();
        const offsetApplied = (x: readonly number[]): Applied => ({
            ...base,
            reference: {
                ...base.reference,
                grid: { kind: 'points', x },
                values: Object.freeze([2, 0, -4]),
                absoluteStandardUncertainty: Object.freeze([0.2, 0.1, 0])
            },
            calculation: {
                ...base.calculation,
                grid: { kind: 'points', x },
                values: Object.freeze([3, 1, -3])
            },
            rows: Object.freeze([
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
                })
            ])
        });
        const applied = offsetApplied([10000, 10001, 10002]);
        const scene = buildReferenceChartScene(applied, 'delta', { width: 509 });
        expect(scene.xOffset).toBe(10000);
        expect(scene.xOffsetLabel).toBe('+1e4');
        const texts = scene.primitives.filter((primitive) => primitive.kind === 'text');
        expect(texts.some((primitive) => primitive.kind === 'text' && primitive.text.includes('Time (s) [offset +1e4]'))).toBe(true);
        expect(scene.ariaLabel).toContain('offset +1e4');
        const xTickLabels = scene.primitives
            .filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'text' }> =>
                    primitive.kind === 'text' && primitive.className.includes('nuke-reference-svg-xtick')
            )
            .map((primitive) => primitive.text);
        expect(xTickLabels).toEqual(['0', '1', '2']);
        expect(new Set(xTickLabels).size).toBe(3);

        const svg = buildReferenceFigureSvg(applied, 'delta', { width: 760 });
        const svgTexts = extractSvgTexts(svg);
        expect(svgTexts.some((entry) => entry.text.includes('Time (s) [offset +1e4]'))).toBe(true);
        const svgXTickLabels = Array.from(svg.matchAll(/<text[^>]*class="[^"]*nuke-reference-svg-xtick[^"]*"[^>]*>([^<]*)<\/text>/g)).map(
            (match) => match[1]
        );
        expect(svgXTickLabels).toEqual(['0', '1', '2']);
        expect(svg).toContain('aria-label="Reference comparison figure:');
        expect(svg).toContain('offset +1e4');
        expect(svg).not.toMatch(/NaN|Infinity/);

        const negative = offsetApplied([-10002, -10001, -10000]);
        const negativeScene = buildReferenceChartScene(negative, 'delta', { width: 509 });
        expect(negativeScene.xOffsetLabel).toBe('-1e4');
        expect(
            negativeScene.primitives.some((primitive) => primitive.kind === 'text' && primitive.text.includes('Time (s) [offset -1e4]'))
        ).toBe(true);
        const negativeLabels = negativeScene.primitives
            .filter(
                (primitive): primitive is Extract<(typeof negativeScene.primitives)[number], { kind: 'text' }> =>
                    primitive.kind === 'text' && primitive.className.includes('nuke-reference-svg-xtick')
            )
            .map((primitive) => primitive.text);
        expect(negativeLabels).toEqual(['-2', '-1', '0']);
    });

    it('uses offset notation on overlay and metric y panels when magnitudes dominate span', () => {
        const base = buildSyntheticPointApplied();
        const x = [0, 1, 2];
        const applied: Applied = {
            ...base,
            reference: {
                ...base.reference,
                grid: { kind: 'points', x },
                values: Object.freeze([1.0, 1.001, 1.002]),
                absoluteStandardUncertainty: undefined
            },
            calculation: {
                ...base.calculation,
                grid: { kind: 'points', x },
                values: Object.freeze([1.0002, 1.0012, 1.0022])
            },
            rows: Object.freeze([
                Object.freeze({
                    index: 0,
                    delta: Object.freeze({ value: 10000 }),
                    relative: Object.freeze({ value: 0.5 }),
                    ratio: Object.freeze({ value: 1.5 })
                }),
                Object.freeze({
                    index: 1,
                    delta: Object.freeze({ value: 10001 }),
                    relative: Object.freeze({ value: 0.5 }),
                    ratio: Object.freeze({ value: 1.5 })
                }),
                Object.freeze({
                    index: 2,
                    delta: Object.freeze({ value: 10002 }),
                    relative: Object.freeze({ value: 0.5 }),
                    ratio: Object.freeze({ value: 1.5 })
                })
            ])
        };
        const scene = buildReferenceChartScene(applied, 'delta', { width: 509 });
        expect(scene.overlay.offsetLabel).toBe('+1');
        expect(scene.metric.offsetLabel).toBe('+1e4');
        const texts = scene.primitives.filter(
            (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'text' }> => primitive.kind === 'text'
        );
        expect(texts.some((entry) => entry.text.includes('Source overlay') && entry.text.includes('[offset +1]'))).toBe(true);
        expect(texts.some((entry) => entry.text.includes('Signed residual (V) [offset +1e4]'))).toBe(true);
        expect(scene.ariaLabel).toContain('Overlay y-axis offset +1');
        expect(scene.ariaLabel).toContain('Metric y-axis offset +1e4');
        const svg = buildReferenceFigureSvg(applied, 'delta', { width: 760 });
        expect(extractSvgTexts(svg).some((entry) => entry.text.includes('[offset +1]'))).toBe(true);
        expect(extractSvgTexts(svg).some((entry) => entry.text.includes('[offset +1e4]'))).toBe(true);
        expect(svg).toContain('Overlay y-axis offset +1');
        expect(svg).toContain('Metric y-axis offset +1e4');
    });

    it('expands near-unity ratio domains to a minimum display span without exaggerating noise', () => {
        const base = buildSyntheticPointApplied();
        const count = 40;
        const x = Array.from({ length: count }, (_, index) => index);
        const referenceValues = Array.from({ length: count }, () => 2);
        const ratioValues = Array.from({ length: count }, (_, index) => 1 + ((index % 3) - 1) * 1e-16);
        const calculationValues = ratioValues.map((ratio) => 2 * ratio);
        const rows: Row[] = ratioValues.map((ratio, index) => ({
            index,
            delta: { value: 1 },
            relative: { value: 0 },
            ratio: { value: ratio }
        }));
        const applied: Applied = {
            ...base,
            reference: {
                ...base.reference,
                grid: { kind: 'points', x },
                values: referenceValues,
                absoluteStandardUncertainty: undefined
            },
            calculation: {
                ...base.calculation,
                grid: { kind: 'points', x },
                values: calculationValues
            },
            rows
        };
        const scene = buildReferenceChartScene(applied, 'ratio', { width: 509 });
        const span = scene.metric.yMax - scene.metric.yMin;
        expect(span).toBeGreaterThanOrEqual(0.1 - 1e-12);
        expect(scene.metric.yMin).toBeLessThanOrEqual(1);
        expect(scene.metric.yMax).toBeGreaterThanOrEqual(1);
        expect(scene.metric.offsetLabel).toBe('+1');
        expect(scene.metric.titleLines.some((line) => line.includes('[offset +1]'))).toBe(true);
        expect(scene.notes).toContain(ratioMinimumSpanNote(0.1));
        expect(scene.ariaLabel).toContain('minimum span of 0.1');
        expect(scene.guide?.kind).toBe('unity');
        const metricMarkers = scene.primitives.filter(
            (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'marker' }> =>
                primitive.kind === 'marker' && primitive.role === 'metric'
        );
        expect(metricMarkers.length).toBe(count);
        const markerYs = metricMarkers.map((marker) => marker.cy);
        const noiseFraction = (Math.max(...markerYs) - Math.min(...markerYs)) / Math.max(1, scene.metric.bottom - scene.metric.top);
        expect(noiseFraction).toBeLessThan(0.01);
        const metricYTickLabels = scene.primitives
            .filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'text' }> =>
                    primitive.kind === 'text' &&
                    primitive.panel === 'metric' &&
                    primitive.className.includes('nuke-reference-svg-tick') &&
                    primitive.anchor === 'end'
            )
            .map((primitive) => primitive.text);
        expect(new Set(metricYTickLabels).size).toBe(metricYTickLabels.length);
        expect(metricYTickLabels.filter((label) => label === '1').length).toBeLessThanOrEqual(1);

        const svg = buildReferenceFigureSvg(applied, 'ratio', { width: 760 });
        const svgText = extractSvgTexts(svg);
        expect(svgText.map((entry) => entry.text).join(' ')).toContain(ratioMinimumSpanNote(0.1));
        expect(svg).toContain('minimum span of 0.1');
        expect(svg).toContain('data-guide="unity"');
        const metricGroup = /<g class="nuke-reference-metric-plot"[^>]*>([\s\S]*?)<\/g>/.exec(svg)?.[1] ?? '';
        const svgYTickLabels = Array.from(
            metricGroup.matchAll(/<text[^>]*text-anchor="end"[^>]*class="[^"]*nuke-reference-svg-tick[^"]*"[^>]*>([^<]*)<\/text>/g)
        ).map((match) => match[1]);
        expect(svgYTickLabels.length).toBeGreaterThan(0);
        expect(new Set(svgYTickLabels).size).toBe(svgYTickLabels.length);
        expect(svgYTickLabels.filter((label) => label === '1').length).toBeLessThanOrEqual(1);
        expect(svg).not.toContain('NaN');
        expect(svg).not.toContain('Infinity');
    });

    it('keeps distinct adaptive labels for tiny residual steps without fixed-precision collisions', () => {
        const base = buildSyntheticPointApplied();
        const x = [10000, 10000 + 1e-10, 10000 + 2e-10];
        const applied: Applied = {
            ...base,
            reference: {
                ...base.reference,
                grid: { kind: 'points', x },
                values: Object.freeze([1, 1 + 1e-12, 1 + 2e-12]),
                absoluteStandardUncertainty: undefined
            },
            calculation: {
                ...base.calculation,
                grid: { kind: 'points', x },
                values: Object.freeze([1 + 1e-13, 1 + 1.1e-12, 1 + 2.1e-12])
            }
        };
        const scene = buildReferenceChartScene(applied, 'delta', { width: 509 });
        expect(scene.xOffsetLabel).toBe('+1e4');
        expect(scene.overlay.offsetLabel).toBe('+1');
        const xLabels = scene.primitives
            .filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'text' }> =>
                    primitive.kind === 'text' && primitive.className.includes('nuke-reference-svg-xtick')
            )
            .map((primitive) => primitive.text);
        expect(xLabels.length).toBeGreaterThanOrEqual(2);
        expect(new Set(xLabels).size).toBe(xLabels.length);
        expect(scene.primitives.some((primitive) => primitive.kind === 'text' && primitive.text.includes('Time (s) [offset +1e4]'))).toBe(
            true
        );
        expect(
            scene.primitives.some(
                (primitive) =>
                    primitive.kind === 'text' && primitive.text.includes('Source overlay') && primitive.text.includes('[offset +1]')
            )
        ).toBe(true);
    });

    it('clamps positive tiny export widths to the chart minimum without clipping', () => {
        const applied = buildSyntheticPointApplied();
        const measure = (text: string, fontSize: number, fontWeight = 400): number => text.length * fontSize * 0.62 + fontWeight * 0.01;
        const svg = buildReferenceFigureSvg(applied, 'delta', { width: 80, measureText: measure });
        const width = Number(/\bwidth="([^"]+)"/.exec(svg)?.[1]);
        const height = Number(/\bheight="([^"]+)"/.exec(svg)?.[1]);
        expect(width).toBe(REFERENCE_CHART_MIN_WIDTH);
        expect(Number.isFinite(height)).toBe(true);
        expect(svg).not.toMatch(/NaN|Infinity/);
        const texts = extractSvgTexts(svg);
        expect(texts.length).toBeGreaterThan(0);
        const contentWidth = width - REFERENCE_EXPORT_PADDING * 2;
        for (const entry of texts) {
            expect(entry.x).toBeGreaterThanOrEqual(0);
            expect(entry.x).toBeLessThanOrEqual(width);
            expect(entry.y).toBeGreaterThan(0);
            expect(entry.y).toBeLessThanOrEqual(height);
            if (entry.x === REFERENCE_EXPORT_PADDING) {
                expect(measure(entry.text, entry.fontSize)).toBeLessThanOrEqual(contentWidth + 1);
            }
        }
    });

    it('adds a deterministic safe discriminator when sanitized labels collide', () => {
        const base = buildSyntheticPointApplied();
        const applyLabels = (referenceLabel: string, referenceDigest: string, revision = base.revision): Applied => ({
            ...base,
            revision,
            reference: {
                ...base.reference,
                source: syntheticReferenceSource({ label: referenceLabel, digest: referenceDigest })
            }
        });
        const sameLabelA = applyLabels('duplicate.csv', 'a'.repeat(64));
        const sameLabelB = applyLabels('duplicate.csv', 'b'.repeat(64));
        expect(referenceFilenameDiscriminator(sameLabelA)).toMatch(/^[0-9a-f]{8}$/);
        expect(referenceCsvFilename(sameLabelA)).not.toBe(referenceCsvFilename(sameLabelB));
        expect(referencePngFilename(sameLabelA, 'delta')).not.toBe(referencePngFilename(sameLabelB, 'delta'));
        expect(referenceCsvFilename(sameLabelA)).toBe(referenceCsvFilename(sameLabelA));
        expect(referenceCsvFilename(sameLabelA)).not.toBe(referenceCsvFilename(applyLabels('duplicate.csv', 'a'.repeat(64), 2)));
        const longPrefix = 'A very long duplicate label that truncates the sanitized slug into the same first part ';
        const longA = applyLabels(`${longPrefix}one`.slice(0, 120), 'c'.repeat(64));
        const longB = applyLabels(`${longPrefix}two`.slice(0, 120), 'd'.repeat(64));
        expect(referenceCsvFilename(longA)).not.toBe(referenceCsvFilename(longB));
        expect(referencePngFilename(longA, 'ratio')).not.toBe(referencePngFilename(longB, 'ratio'));
        for (const filename of [
            referenceCsvFilename(sameLabelA),
            referencePngFilename(sameLabelA, 'ratio'),
            referenceCsvFilename(longA),
            referencePngFilename(longA, 'ratio')
        ]) {
            expect(filename).toMatch(/^[a-z0-9._-]+\.(?:csv|png)$/);
            expect(filename).not.toMatch(/[\\/]/);
            expect(filename).not.toContain('..');
        }
    });

    it('returns bounded failures for zero-size and unavailable rasterization without throwing', async () => {
        const applied = buildSyntheticPointApplied();
        const zeroWidth = await exportReferencePng(applied, 'delta', { width: 0 });
        expect(zeroWidth.ok).toBe(false);
        expect(zeroWidth.message.length).toBeGreaterThan(0);
        expect(zeroWidth.message.length).toBeLessThan(240);
        const negativeHeight = await exportReferencePng(applied, 'delta', { width: 760, height: -1 });
        expect(negativeHeight.ok).toBe(false);
        expect(negativeHeight.message.length).toBeLessThan(240);
        const unavailable = await exportReferencePng(applied, 'delta', { width: 760 });
        expect(unavailable.ok).toBe(false);
        expect(unavailable.message).toContain('unavailable');
        expect(unavailable.message.length).toBeLessThan(240);
        const csvUnavailable = downloadReferenceCsv(applied);
        expect(csvUnavailable.ok).toBe(false);
        expect(csvUnavailable.message.length).toBeLessThan(240);
    });
});

describe('queued PNG export cancellation', () => {
    it('returns a bounded cancelled failure before rasterization when aborted or guarded out', async () => {
        const applied = buildSyntheticPointApplied();
        const controller = new AbortController();
        controller.abort();
        const bySignal = await exportReferencePng(applied, 'delta', { width: 760, signal: controller.signal });
        expect(bySignal.ok).toBe(false);
        expect(bySignal.cancelled).toBe(true);
        expect(bySignal.message).toMatch(/abort/i);
        expect(bySignal.message.length).toBeLessThan(240);

        let guardCalls = 0;
        const byGuard = await exportReferencePng(applied, 'delta', {
            width: 760,
            isStillValid: () => {
                guardCalls += 1;
                return false;
            }
        });
        expect(byGuard.ok).toBe(false);
        expect(byGuard.cancelled).toBe(true);
        expect(guardCalls).toBeGreaterThan(0);

        const throwing = await exportReferencePng(applied, 'delta', {
            width: 760,
            isStillValid: () => {
                throw new Error('invalidated');
            }
        });
        expect(throwing.ok).toBe(false);
        expect(throwing.cancelled).toBe(true);
    });

    it('evaluates export guards fail-closed', () => {
        expect(referenceExportAllowed(undefined, undefined, true)).toBe(true);
        expect(referenceExportAllowed(() => true, undefined, true)).toBe(true);
        expect(referenceExportAllowed(() => false, undefined, true)).toBe(false);
        expect(
            referenceExportAllowed(
                () => {
                    throw new Error('gone');
                },
                undefined,
                true
            )
        ).toBe(false);
        const controller = new AbortController();
        controller.abort();
        expect(referenceExportAllowed(() => true, controller.signal, true)).toBe(false);
        expect(referenceExportAllowed(() => true, undefined, false)).toBe(false);
    });

    it('aborts during offscreen image decode without downloading and still cleans up', async () => {
        const applied = buildSyntheticPointApplied({ referenceEvidence: 'experiment' });
        const createdUrls: string[] = [];
        const revokedUrls: string[] = [];
        const removedNodes: unknown[] = [];
        let anchorClicks = 0;
        let anchorCreated = 0;
        let canvasToBlobCalls = 0;
        let imageReadyResolve!: () => void;
        const imageReady = new Promise<void>((resolve) => {
            imageReadyResolve = resolve;
        });
        class FakeImage {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            private currentSrc = '';
            set src(value: string) {
                this.currentSrc = value;
                imageReadyResolve();
            }
            get src(): string {
                return this.currentSrc;
            }
        }
        class FakeSvgElement {
            tagName = 'svg';
            style: Record<string, unknown> & { setProperty: (name: string, value: string) => void } = {
                setProperty: (name: string, value: string) => {
                    this.style[name] = value;
                }
            };
            classList = { contains: () => false };
            children: FakeSvgElement[] = [];
            childNodes: FakeSvgElement[] = [];
            firstChild: FakeSvgElement | null = null;
            parentElement: FakeSvgElement | null = null;
            ownerDocument: unknown;
            setAttribute(): void {}
            appendChild(): void {}
            removeChild(): void {}
            querySelector(): null {
                return null;
            }
            querySelectorAll(): FakeSvgElement[] {
                return [];
            }
            closest(): null {
                return null;
            }
        }
        const makeSvgElement = (tagName: string): FakeSvgElement => {
            const element = new FakeSvgElement();
            element.tagName = tagName;
            return element;
        };
        const fakeSvg = Object.assign(makeSvgElement('svg'), {
            getAttribute: (name: string) => (name === 'width' ? '760' : name === 'height' ? '1200' : null),
            getBoundingClientRect: () => ({ width: 760, height: 1200 }),
            viewBox: { baseVal: { width: 760, height: 1200 } },
            cloneNode: () => makeSvgElement('svg')
        });
        const body = {
            classList: { contains: () => false },
            appendChild: (node: Record<string, unknown>) => {
                node.parentNode = body;
                return node;
            },
            removeChild: (node: Record<string, unknown>) => {
                removedNodes.push(node);
                node.parentNode = null;
                return node;
            }
        };
        const container = {
            className: '',
            style: { cssText: '' },
            parentNode: null as unknown,
            setAttribute: () => undefined,
            appendChild: () => undefined,
            insertAdjacentHTML: () => undefined,
            querySelector: (selector: string) => (selector.includes('svg.nuke-reference-export-svg') ? fakeSvg : null)
        };
        const documentStub = {
            body,
            documentElement: { classList: { contains: () => false } },
            createElement: (tag: string) => {
                if (tag === 'div') {
                    return container;
                }
                if (tag === 'canvas') {
                    return {
                        width: 0,
                        height: 0,
                        getContext: () => ({
                            fillStyle: '',
                            fillRect: () => undefined,
                            drawImage: () => undefined
                        }),
                        toBlob: () => {
                            canvasToBlobCalls += 1;
                        }
                    };
                }
                if (tag === 'a') {
                    anchorCreated += 1;
                    return {
                        style: {},
                        click: () => {
                            anchorClicks += 1;
                        },
                        remove: () => undefined
                    };
                }
                return {};
            },
            createElementNS: (_ns: string, tag: string) => {
                const element = makeSvgElement(tag);
                if (tag === 'text') {
                    return Object.assign(element, {
                        textContent: '',
                        setAttribute: () => undefined,
                        appendChild: () => undefined,
                        getComputedTextLength() {
                            return String((this as unknown as { textContent?: string }).textContent ?? '').length * 5 + 1;
                        }
                    });
                }
                return element;
            }
        };
        fakeSvg.ownerDocument = documentStub;
        const urlStub = {
            createObjectURL: vi.fn(() => {
                const value = `blob:reference-${createdUrls.length + 1}`;
                createdUrls.push(value);
                return value;
            }),
            revokeObjectURL: vi.fn((value: string) => {
                revokedUrls.push(value);
            })
        };
        class FakeSerializer {
            serializeToString() {
                return '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
            }
        }
        vi.stubGlobal('document', documentStub);
        vi.stubGlobal('Image', FakeImage);
        vi.stubGlobal('URL', urlStub);
        vi.stubGlobal('XMLSerializer', FakeSerializer);
        vi.stubGlobal('SVGElement', FakeSvgElement);
        vi.stubGlobal('HTMLElement', class FakeHtmlElement {});
        vi.stubGlobal('getComputedStyle', () => ({
            fill: '',
            stroke: '',
            color: '',
            fontFamily: 'system-ui, sans-serif',
            getPropertyValue: () => ''
        }));
        try {
            const controller = new AbortController();
            const pending = exportReferencePng(applied, 'delta', {
                width: 760,
                signal: controller.signal
            });
            await Promise.race([imageReady, new Promise<void>((resolve) => setTimeout(resolve, 20))]);
            controller.abort();
            const result = await pending;
            expect(result.message).toMatch(/abort/i);
            expect(result).toMatchObject({ ok: false, cancelled: true });
            expect(anchorClicks).toBe(0);
            expect(anchorCreated).toBe(0);
            expect(canvasToBlobCalls).toBe(0);
            expect(removedNodes).toContain(container);
            expect(revokedUrls).toContain(createdUrls[0]);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe('reference PNG raster dimensions and legend', () => {
    it('rasterizes 226, 509 and 1040 px scale figures with legend uncertainty states and notes', async () => {
        const base = buildSyntheticPointApplied();
        const applied: Applied = {
            ...base,
            calculation: {
                ...base.calculation,
                absoluteStandardUncertainty: [0.05, 0.02, 0.03, 0.01]
            }
        };
        const view: PlotView = {
            metric: 'delta',
            x: { kind: 'linear' },
            overlay: { kind: 'symlog', constant: 1 },
            derived: { kind: 'symlog', constant: 1 },
            activeId: 'calculation',
            visibleIds: ['reference', 'calculation'],
            uncertaintyIds: ['reference', 'calculation']
        };
        const measure = (text: string, fontSize: number, fontWeight = 400): number => text.length * fontSize * 0.62 + fontWeight * 0.01;
        let capturedHtml = '';
        let capturedCanvas: { readonly width: number; readonly height: number } | undefined;

        const makeStyle = () => {
            const style: Record<string, unknown> & { setProperty: (name: string, value: string) => void } = {
                setProperty: (name: string, value: string) => {
                    style[name] = value;
                }
            };
            return style;
        };
        class FakeSvgElement {
            tagName = 'svg';
            style = makeStyle();
            classList = { contains: () => false };
            children: FakeSvgElement[] = [];
            childNodes: FakeSvgElement[] = [];
            firstChild: FakeSvgElement | null = null;
            parentElement: FakeSvgElement | null = null;
            parentNode: unknown;
            ownerDocument: unknown;
            width = 0;
            height = 0;
            textContent = '';
            setAttribute(): void {}
            removeAttribute(): void {}
            appendChild(child: FakeSvgElement): FakeSvgElement {
                this.childNodes.push(child);
                return child;
            }
            removeChild(child: FakeSvgElement): FakeSvgElement {
                this.childNodes = this.childNodes.filter((entry) => entry !== child);
                return child;
            }
            remove(): void {}
            querySelector(): null {
                return null;
            }
            querySelectorAll(): FakeSvgElement[] {
                return [];
            }
            closest(): null {
                return null;
            }
            cloneNode(): FakeSvgElement {
                const clone = new FakeSvgElement();
                clone.tagName = this.tagName;
                clone.ownerDocument = this.ownerDocument;
                clone.width = this.width;
                clone.height = this.height;
                return clone;
            }
            getAttribute(name: string): string | null {
                if (name === 'width') {
                    return String(this.width);
                }
                if (name === 'height') {
                    return String(this.height);
                }
                return null;
            }
            getBoundingClientRect(): { readonly width: number; readonly height: number } {
                return { width: this.width, height: this.height };
            }
            get viewBox(): { readonly baseVal: { readonly width: number; readonly height: number } } {
                return { baseVal: { width: this.width, height: this.height } };
            }
        }
        class FakeHtmlElement {
            className = '';
            style = { cssText: '', display: '' };
            parentNode: unknown = null;
            setAttribute(): void {}
            appendChild<T>(child: T): T {
                return child;
            }
            remove(): void {}
        }
        const body = {
            classList: { contains: () => false },
            appendChild: (node: Record<string, unknown>) => {
                node.parentNode = body;
                return node;
            },
            removeChild: (node: Record<string, unknown>) => {
                node.parentNode = null;
                return node;
            }
        };
        let rootSvg: FakeSvgElement | undefined;
        const documentStub = {
            body,
            documentElement: { classList: { contains: () => false } },
            createElement: (tag: string) => {
                if (tag === 'div') {
                    const container = new FakeHtmlElement();
                    const containerRecord = container as unknown as Record<string, unknown>;
                    containerRecord.insertAdjacentHTML = (_position: string, html: string): void => {
                        capturedHtml = html;
                        const widthMatch = /\bwidth="([^"]+)"/.exec(html);
                        const heightMatch = /\bheight="([^"]+)"/.exec(html);
                        const svg = new FakeSvgElement();
                        svg.width = Number(widthMatch?.[1] ?? 0);
                        svg.height = Number(heightMatch?.[1] ?? 0);
                        svg.ownerDocument = documentStub;
                        rootSvg = svg;
                        containerRecord.svg = svg;
                    };
                    containerRecord.querySelector = (selector: string): FakeSvgElement | null =>
                        selector.includes('svg.nuke-reference-export-svg') && rootSvg ? rootSvg : null;
                    return container;
                }
                if (tag === 'canvas') {
                    const canvas = {
                        width: 0,
                        height: 0,
                        getContext: () => ({
                            fillStyle: '',
                            fillRect: () => undefined,
                            drawImage: () => undefined
                        }),
                        toBlob: (callback: (blob: Blob | null) => void, type?: string) => {
                            capturedCanvas = { width: canvas.width, height: canvas.height };
                            callback(new Blob(['png'], { type: type ?? 'image/png' }));
                        }
                    };
                    return canvas;
                }
                if (tag === 'a') {
                    return {
                        style: {},
                        click: () => undefined,
                        remove: () => undefined
                    };
                }
                return new FakeHtmlElement();
            },
            createElementNS: (_ns: string, tag: string) => {
                const element = new FakeSvgElement();
                element.tagName = tag;
                element.ownerDocument = documentStub;
                return element;
            }
        };
        class FakeImage {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            set src(_value: string) {
                this.onload?.();
            }
        }
        const urlStub = {
            createObjectURL: vi.fn(() => 'blob:reference-png'),
            revokeObjectURL: vi.fn()
        };
        class FakeSerializer {
            serializeToString() {
                return capturedHtml;
            }
        }
        vi.stubGlobal('document', documentStub);
        vi.stubGlobal('Image', FakeImage);
        vi.stubGlobal('URL', urlStub);
        vi.stubGlobal('XMLSerializer', FakeSerializer);
        vi.stubGlobal('SVGElement', FakeSvgElement);
        vi.stubGlobal('HTMLElement', FakeHtmlElement);
        vi.stubGlobal('getComputedStyle', () => ({
            fill: '',
            stroke: '',
            color: '',
            fontFamily: 'system-ui, sans-serif',
            backgroundColor: '#ffffff',
            getPropertyValue: () => ''
        }));
        try {
            for (const width of [226, 509, 1040]) {
                capturedHtml = '';
                capturedCanvas = undefined;
                const result = await exportReferencePng(applied, 'delta', {
                    width,
                    view,
                    measureText: measure
                });
                expect(result.ok).toBe(true);
                const svgWidth = Number(/\bwidth="([^"]+)"/.exec(capturedHtml)?.[1]);
                const svgHeight = Number(/\bheight="([^"]+)"/.exec(capturedHtml)?.[1]);
                expect(svgWidth).toBe(width);
                expect(svgHeight).toBeGreaterThan(0);
                const scale = Math.min(2, 2400 / Math.max(width, svgHeight));
                expect(capturedCanvas).toEqual({
                    width: Math.max(1, Math.round(width * scale)),
                    height: Math.max(1, Math.round(svgHeight * scale))
                });
                const legend = /<g class="nuke-reference-export-legend">([\s\S]*?)<\/g>/.exec(capturedHtml)?.[1] ?? '';
                const legendText = Array.from(legend.matchAll(/<text[^>]*>([^<]*)<\/text>/g))
                    .map((match) =>
                        match[1]
                            .replace(/&amp;/g, '&')
                            .replace(/&lt;/g, '<')
                            .replace(/&gt;/g, '>')
                            .replace(/&quot;/g, '"')
                            .replace(/&apos;/g, "'")
                    )
                    .join(' ')
                    .replace(/\s+/g, ' ');
                expect(legendText).toContain('Reference uncertainty bars: on');
                expect(legendText).toContain('Calculation uncertainty bars: on');
                expect(legendText).toContain('Descriptive comparison:');
                expect(capturedHtml).not.toMatch(/NaN|Infinity/);
            }
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
