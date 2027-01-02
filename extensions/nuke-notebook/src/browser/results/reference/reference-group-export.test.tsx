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

import * as React from '@theia/core/shared/react';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
    buildSyntheticBinsApplied,
    buildSyntheticPointApplied,
    syntheticCalculationSource,
    syntheticReferenceSource,
    SYNTHETIC_BINS_MEANING
} from './reference-fixtures.test-support';
import type {
    Applied,
    AppliedGroup,
    AppliedMember,
    CalculationSeries,
    CalculationSource,
    Meaning,
    PlotView,
    ReferenceSeries
} from './reference-types';
import { analyseReference } from './reference-analysis';
import {
    applyReferenceGroupScaleChange,
    buildReferenceChartScene,
    buildReferenceCsv,
    buildReferenceFigureSvg,
    buildReferenceGroupCsv,
    defaultReferenceFigureView,
    describeReferenceGroupRow,
    estimateReferenceTextWidth,
    normalizeReferenceGroupView,
    REFERENCE_EXPORT_PADDING,
    referenceCsvFilename,
    referenceGroupCsvFilename,
    referenceGroupPngFilename,
    referenceGroupUncertaintyWording,
    resolveReferenceGroupModel,
    validateReferenceGroupScales
} from './reference-export';
import {
    ReferenceFigure,
    canStartReferenceFigureExport,
    canStartReferenceFigureGroupExport,
    referenceFigureExportStateMatches
} from './reference-figure';
import type { ReferenceFigureExportSnapshot } from './reference-figure';
import {
    buildReferenceGroupTableDetailFields,
    buildReferenceTableDetailFields,
    planReferenceTableLayout,
    ReferenceTable
} from './reference-table';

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

function binsMeaning(hasUncertainty: boolean): Meaning {
    const base = { ...SYNTHETIC_BINS_MEANING };
    if (!hasUncertainty) {
        delete (base as { uncertaintyMeaning?: string }).uncertaintyMeaning;
    }
    return Object.freeze(base);
}

function fixtureReference(overrides: Partial<ReferenceSeries> = {}): ReferenceSeries {
    const base = buildSyntheticBinsApplied().reference;
    return {
        ...base,
        meaning: binsMeaning(true),
        source: syntheticReferenceSource({
            id: 'private-ref',
            label: 'Synthetic bin reference',
            digest: '3'.repeat(64),
            evidence: 'synthetic',
            citation: 'Synthetic test citation, table 2'
        }),
        ...overrides
    } as ReferenceSeries;
}

function fixtureCalc(
    label: string,
    values: readonly number[],
    kind: 'csv' | 'pin' | 'output',
    options: {
        readonly digest?: string;
        readonly run?: string;
        readonly uncertainty?: readonly number[];
        readonly evidence?: 'simulation' | 'published-calculation' | 'synthetic';
        readonly id?: string;
    } = {}
): CalculationSeries {
    const base = buildSyntheticBinsApplied().calculation;
    const source =
        kind === 'csv'
            ? syntheticCalculationSource('csv', {
                  id: options.id ?? 'private-calc',
                  label,
                  digest: options.digest ?? '4'.repeat(64),
                  evidence: options.evidence ?? 'synthetic'
              })
            : syntheticCalculationSource(kind, {
                  id: options.id ?? 'private-calc',
                  label,
                  run: options.run ?? 'Run 1',
                  evidence: options.evidence ?? 'simulation'
              });
    return {
        ...base,
        meaning: binsMeaning(options.uncertainty !== undefined),
        values: Object.freeze([...values]),
        ...(options.uncertainty !== undefined ? { absoluteStandardUncertainty: Object.freeze([...options.uncertainty]) } : {}),
        source: source as CalculationSource
    } as CalculationSeries;
}

interface MemberSpec {
    readonly calculation: CalculationSeries;
    readonly slotId: string;
    readonly mapping?: readonly string[];
    readonly transformations?: string;
}

function makeGroup(reference: ReferenceSeries, members: readonly MemberSpec[]): AppliedGroup {
    const appliedMembers: AppliedMember[] = members.map((spec) => {
        const analysed = analyseReference(reference, spec.calculation);
        if (!analysed.ok) {
            throw new Error(analysed.issues.map((issue) => issue.message).join('; '));
        }
        return {
            slotId: spec.slotId,
            calculation: spec.calculation,
            rows: analysed.value,
            mapping: Object.freeze([...(spec.mapping ?? ['Calculation: lo_eV → low, hi_eV → high, calc → y'])]),
            transformations: spec.transformations ?? 'None'
        };
    });
    return deepFreeze({
        reference,
        referenceMapping: Object.freeze(['Reference: lo_eV → low, hi_eV → high, reference → y, u → absolute standard uncertainty']),
        referenceTransformations: 'None',
        members: Object.freeze(appliedMembers),
        revision: 7,
        draftFingerprint: 'group-draft-fingerprint'
    });
}

function pairFor(group: AppliedGroup, slotId: string): Applied {
    const member = group.members.find((entry) => entry.slotId === slotId) ?? group.members[0];
    return {
        reference: group.reference,
        calculation: member.calculation,
        rows: member.rows,
        revision: group.revision,
        mappingSummary: [...group.referenceMapping, ...member.mapping],
        transformations: { reference: group.referenceTransformations, calculation: member.transformations },
        draftFingerprint: group.draftFingerprint
    };
}

function viewOf(group: AppliedGroup, options: Partial<PlotView> & { readonly visibleSlots?: readonly string[] } = {}): PlotView {
    const { visibleSlots, ...rest } = options;
    return {
        metric: 'ratio',
        x: { kind: 'linear' },
        overlay: { kind: 'linear' },
        derived: { kind: 'linear' },
        activeId: group.members[0].slotId,
        visibleIds: visibleSlots ? [...visibleSlots] : group.members.map((member) => member.slotId),
        uncertaintyIds: [],
        ...rest
    };
}

function parseCsv(text: string): { readonly header: string[]; readonly rows: string[][] } {
    const records: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (quoted) {
            if (char === '"') {
                if (text[index + 1] === '"') {
                    cell += '"';
                    index += 1;
                } else {
                    quoted = false;
                }
            } else {
                cell += char;
            }
            continue;
        }
        if (char === '"') {
            quoted = true;
            continue;
        }
        if (char === ',') {
            row.push(cell);
            cell = '';
            continue;
        }
        if (char === '\r' && text[index + 1] === '\n') {
            row.push(cell);
            records.push(row);
            row = [];
            cell = '';
            index += 1;
            continue;
        }
        cell += char;
    }
    if (cell.length > 0 || row.length > 0) {
        row.push(cell);
        records.push(row);
    }
    const header = records[0];
    for (const record of records) {
        expect(record).toHaveLength(header.length);
    }
    return { header, rows: records.slice(1) };
}

function column(csv: { readonly header: string[]; readonly rows: string[][] }, name: string): string[] {
    const index = csv.header.indexOf(name);
    expect(index).toBeGreaterThanOrEqual(0);
    return csv.rows.map((row) => row[index]);
}

function baseTwoMemberGroup(): AppliedGroup {
    const reference = fixtureReference();
    return makeGroup(reference, [
        { calculation: fixtureCalc('Calc A', [9, 6, 0], 'csv', { digest: '4'.repeat(64), id: 'slot-a-source' }), slotId: 'slot-secret-a' },
        {
            calculation: fixtureCalc('Calc B', [11, 4, 1], 'pin', { run: 'Run B', uncertainty: [0.5, 0.5, 0.5], id: 'slot-b-source' }),
            slotId: 'slot-secret-b'
        }
    ]);
}

function baseThreeMemberGroup(): AppliedGroup {
    const reference = fixtureReference();
    return makeGroup(reference, [
        { calculation: fixtureCalc('Calc A', [9, 6, 0], 'csv', { digest: '4'.repeat(64), id: 'slot-a-source' }), slotId: 'slot-secret-a' },
        {
            calculation: fixtureCalc('Calc B', [11, 4, 1], 'pin', { run: 'Run B', uncertainty: [0.5, 0.5, 0.5], id: 'slot-b-source' }),
            slotId: 'slot-secret-b'
        },
        {
            calculation: fixtureCalc('Calc C', [8, 8, 2], 'output', {
                run: 'Run C',
                uncertainty: [5, 5, 5],
                id: 'slot-c-source'
            }),
            slotId: 'slot-secret-c'
        }
    ]);
}

interface GroupLegendTextBox {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
    readonly x: number;
    readonly y: number;
    readonly className: string;
    readonly text: string;
}

function groupLegendTextBoxes(svg: string): GroupLegendTextBox[] {
    const legend = /<g class="nuke-reference-export-legend">([\s\S]*?)<\/g>/.exec(svg)?.[1] ?? '';
    return Array.from(
        legend.matchAll(
            /<text x="([^"]+)" y="([^"]+)" font-size="([^"]+)" font-weight="([^"]+)" fill="[^"]+" text-anchor="start" class="([^"]*)">([^<]*)<\/text>/g
        )
    ).map((match) => {
        const x = Number(match[1]);
        const y = Number(match[2]);
        const fontSize = Number(match[3]);
        const fontWeight = Number(match[4]);
        const className = match[5];
        const text = match[6]
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'");
        return {
            x,
            y,
            left: x,
            right: x + estimateReferenceTextWidth(text, fontSize, fontWeight),
            top: y - fontSize,
            bottom: y + fontSize * 0.25,
            className,
            text
        };
    });
}

function assertGroupLegendLayout(svg: string, width: number): GroupLegendTextBox[] {
    const height = Number(/\bheight="([^"]+)"/.exec(svg)?.[1]);
    expect(Number.isFinite(height)).toBe(true);
    const boxes = groupLegendTextBoxes(svg);
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) {
        expect(box.left).toBeGreaterThanOrEqual(REFERENCE_EXPORT_PADDING - 1e-6);
        expect(box.right).toBeLessThanOrEqual(width - REFERENCE_EXPORT_PADDING + 1e-6);
        expect(box.top).toBeGreaterThanOrEqual(REFERENCE_EXPORT_PADDING - 1e-6);
        expect(box.bottom).toBeLessThanOrEqual(height - REFERENCE_EXPORT_PADDING + 1e-6);
    }
    for (let leftIndex = 0; leftIndex < boxes.length; leftIndex += 1) {
        const left = boxes[leftIndex];
        for (let rightIndex = leftIndex + 1; rightIndex < boxes.length; rightIndex += 1) {
            const right = boxes[rightIndex];
            const horizontalOverlap = left.left < right.right - 1e-6 && right.left < left.right - 1e-6;
            if (!horizontalOverlap) {
                continue;
            }
            const verticalSeparated = left.top >= right.bottom - 1e-6 || right.top >= left.bottom - 1e-6;
            expect(
                verticalSeparated,
                `Group legend lines overlap: "${left.text}" (${left.top.toFixed(2)}..${left.bottom.toFixed(2)}) and "${right.text}" (${right.top.toFixed(2)}..${right.bottom.toFixed(2)})`
            ).toBe(true);
        }
    }
    return boxes;
}

function renderFigure(
    applied: Applied,
    metric: 'delta' | 'relative' | 'ratio',
    extra: { readonly group?: AppliedGroup; readonly view?: PlotView } = {}
): string {
    return renderToStaticMarkup(
        React.createElement(ReferenceFigure, {
            applied,
            metric,
            onMetricChange: vi.fn(),
            ...extra
        })
    );
}

describe('Multi-calculation exports and presentation', () => {
    it('writes the exact six-row synthetic oracle CSV including masks and hidden members while keeping one-member CSV byte-compatible', () => {
        const group = baseTwoMemberGroup();
        const view = viewOf(group, { metric: 'ratio', visibleSlots: group.members.map((member) => member.slotId) });
        const csvText = buildReferenceGroupCsv(group, view);
        const csv = parseCsv(csvText);
        expect(csv.header.slice(0, 3)).toEqual(['member_ordinal', 'member_label', 'displayed']);
        expect(csv.header).toContain('calculation_u');
        expect(csv.rows).toHaveLength(6);
        expect(column(csv, 'member_ordinal')).toEqual(['1', '2', '1', '2', '1', '2']);
        expect(column(csv, 'member_label')).toEqual(['Calc A', 'Calc B', 'Calc A', 'Calc B', 'Calc A', 'Calc B']);
        expect(column(csv, 'displayed')).toEqual(['true', 'true', 'true', 'true', 'true', 'true']);
        expect(column(csv, 'reference_value')).toEqual(['10', '10', '5', '5', '0', '0']);
        expect(column(csv, 'calculation_value')).toEqual(['9', '11', '6', '4', '0', '1']);
        expect(column(csv, 'ratio')).toEqual(['0.9', '1.1', '1.2', '0.8', '', '']);
        expect(column(csv, 'ratio_mask_reason')).toEqual(['', '', '', '', 'zero-reference', 'zero-reference']);
        expect(column(csv, 'signed_residual')[5]).toBe('1');
        expect(column(csv, 'reference_u')).toEqual(['0.4', '0.4', '0.1', '0.1', '0', '0']);
        expect(column(csv, 'calculation_u')).toEqual(['', '0.5', '', '0.5', '', '0.5']);
        expect(column(csv, 'reference_transformations')).toEqual(['None', 'None', 'None', 'None', 'None', 'None']);
        expect(column(csv, 'calculation_transformations')).toEqual(['None', 'None', 'None', 'None', 'None', 'None']);

        const groupThree = baseThreeMemberGroup();
        const hiddenView = viewOf(groupThree, {
            metric: 'ratio',
            visibleSlots: ['slot-secret-a'],
            activeId: 'slot-secret-a',
            uncertaintyIds: []
        });
        const hiddenCsv = parseCsv(buildReferenceGroupCsv(groupThree, hiddenView));
        expect(hiddenCsv.rows).toHaveLength(9);
        expect(column(hiddenCsv, 'member_ordinal')).toEqual(['1', '2', '3', '1', '2', '3', '1', '2', '3']);
        expect(column(hiddenCsv, 'displayed')).toEqual(['true', 'false', 'false', 'true', 'false', 'false', 'true', 'false', 'false']);
        expect(column(hiddenCsv, 'member_label')).toEqual([
            'Calc A',
            'Calc B',
            'Calc C',
            'Calc A',
            'Calc B',
            'Calc C',
            'Calc A',
            'Calc B',
            'Calc C'
        ]);
        expect(column(hiddenCsv, 'calculation_u')).toEqual(['', '0.5', '5', '', '0.5', '5', '', '0.5', '5']);

        const oneGroup = makeGroup(fixtureReference(), [
            { calculation: fixtureCalc('Calc A', [9, 6, 0], 'csv', { digest: '4'.repeat(64) }), slotId: 'single-slot' }
        ]);
        const singleView = viewOf(oneGroup, { uncertaintyIds: ['reference'] });
        const singlePair = pairFor(oneGroup, 'single-slot');
        expect(buildReferenceGroupCsv(oneGroup, singleView)).toBe(buildReferenceCsv(singlePair, singleView));
        expect(referenceGroupCsvFilename(oneGroup, singleView)).toBe(referenceCsvFilename(singlePair));
    });

    it('neutralizes formula-like member labels and includes hidden members with stable labels and digests', () => {
        const reference = fixtureReference();
        const group = makeGroup(reference, [
            {
                calculation: fixtureCalc('=SUM(A1)', [9, 6, 0], 'csv', { digest: '4'.repeat(64), id: 'private-a' }),
                slotId: 'private-slot-a'
            },
            {
                calculation: fixtureCalc('=SUM(A1)', [11, 4, 1], 'pin', { run: '=Run B', id: 'private-b' }),
                slotId: 'private-slot-b'
            }
        ]);
        const view = viewOf(group, { metric: 'ratio', visibleSlots: ['private-slot-a'], activeId: 'private-slot-a' });
        const csv = parseCsv(buildReferenceGroupCsv(group, view));
        expect(csv.rows).toHaveLength(6);
        expect(column(csv, 'member_label')).toEqual([
            "'=SUM(A1) (1)",
            "'=SUM(A1) (2)",
            "'=SUM(A1) (1)",
            "'=SUM(A1) (2)",
            "'=SUM(A1) (1)",
            "'=SUM(A1) (2)"
        ]);
        expect(column(csv, 'displayed')).toEqual(['true', 'false', 'true', 'false', 'true', 'false']);
        expect(column(csv, 'member_label').join(' ')).not.toContain('private-slot');
        expect(buildReferenceGroupCsv(group, view)).not.toContain('private-slot');
        const names = parseCsv(buildReferenceGroupCsv(group, view)).rows.map((row) => row[1]);
        expect(names[0]).not.toBe(names[1]);
    });

    it('draws only visible members with unique shapes/dashes and active member metric series across widths', () => {
        const group = baseThreeMemberGroup();
        const view = viewOf(group, {
            metric: 'ratio',
            activeId: 'slot-secret-b',
            visibleSlots: ['slot-secret-a', 'slot-secret-b'],
            uncertaintyIds: ['reference', 'slot-secret-b']
        });
        const activePair = pairFor(group, 'slot-secret-b');
        for (const width of [226, 509, 1040]) {
            const scene = buildReferenceChartScene(activePair, 'ratio', { width, view, group });
            expect(scene.width).toBe(width);
            expect(scene.scaleRefusal).toBeUndefined();
            expect(scene.grouped).toBe(true);
            expect(scene.multiMember).toBe(true);
            expect(scene.hiddenCount).toBe(1);
            expect(scene.hiddenMemberLabels).toEqual(['Calc C']);
            expect(scene.visibleMemberLabels).toEqual(['Calc A', 'Calc B']);
            expect(scene.activeMemberLabel).toBe('Calc B');
            expect(scene.notes.some((note) => note.includes('Hidden calculations: 1'))).toBe(true);
            expect(scene.ariaLabel).toContain('Active calculation: Calc B');
            const markers = scene.primitives.filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'marker' }> => primitive.kind === 'marker'
            );
            const overlayMarkers = markers.filter((marker) => marker.panel === 'overlay');
            expect(overlayMarkers.filter((marker) => marker.role === 'reference').every((marker) => marker.shape === 'circle')).toBe(true);
            const calcMarkers = overlayMarkers.filter((marker) => marker.role === 'calculation');
            expect(calcMarkers.every((marker) => marker.seriesId !== 'slot-secret-c')).toBe(true);
            const shapes = Array.from(new Set(calcMarkers.map((marker) => marker.shape)));
            expect(shapes).toEqual(expect.arrayContaining(['square', 'diamond']));
            expect(shapes).not.toContain('triangle');
            const calcPaths = scene.primitives.filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'path' }> =>
                    primitive.kind === 'path' && primitive.role === 'calculation'
            );
            expect(calcPaths.length).toBeGreaterThanOrEqual(2);
            expect(new Set(calcPaths.map((entry) => entry.dash)).size).toBe(2);
            expect(calcPaths.some((entry) => entry.className.includes('nuke-reference-series-calculation-2'))).toBe(true);
            const metricPaths = scene.primitives.filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'path' }> =>
                    primitive.kind === 'path' && primitive.role === 'metric'
            );
            expect(metricPaths.length).toBeGreaterThan(0);
            expect(metricPaths[0].seriesLabel).toBe('Calc B');
            expect(scene.rows.every((row) => row.memberY !== undefined)).toBe(true);
            for (const row of scene.rows) {
                expect(Object.keys(row.memberY ?? {}).sort()).toEqual(['slot-secret-a', 'slot-secret-b']);
            }
            expect(scene.ariaLabel).not.toContain('slot-secret');
            expect(scene.ariaLabel).toContain('Calc A');
            expect(scene.ariaLabel).toContain('Calc B');
            expect(scene.ariaLabel).not.toContain('Calc C');
            const overlayUncertainty = scene.primitives.filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'line' }> =>
                    primitive.kind === 'line' && primitive.role === 'uncertainty'
            );
            expect(overlayUncertainty.some((entry) => entry.seriesId === 'slot-secret-b')).toBe(true);
            expect(overlayUncertainty.some((entry) => entry.seriesId === 'slot-secret-a')).toBe(false);
            expect(overlayUncertainty.some((entry) => entry.seriesId === 'slot-secret-c')).toBe(false);
            const texts = scene.primitives.filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'text' }> => primitive.kind === 'text'
            );
            for (const text of texts) {
                expect(text.x).toBeGreaterThanOrEqual(0);
                expect(text.x).toBeLessThanOrEqual(width);
                expect(text.y).toBeGreaterThan(0);
                expect(text.y).toBeLessThanOrEqual(scene.height);
            }
        }
    });

    it('expands domains only for visible bars, reports overlaps and refuses log-invalid visible/hidden data', () => {
        const group = baseThreeMemberGroup();
        const viewWithBars = viewOf(group, {
            metric: 'ratio',
            activeId: 'slot-secret-b',
            visibleSlots: ['slot-secret-a', 'slot-secret-b'],
            uncertaintyIds: ['reference', 'slot-secret-b']
        });
        const activePair = pairFor(group, 'slot-secret-b');
        const sceneHidden = buildReferenceChartScene(activePair, 'ratio', { width: 509, view: viewWithBars, group });
        expect(sceneHidden.uncertaintyDisplay?.reference).toBe(true);
        expect(sceneHidden.uncertaintySeriesDisplay?.['slot-secret-b']).toBe(true);
        expect(sceneHidden.uncertaintySeriesDisplay?.['slot-secret-c']).toBe(false);
        // Hidden member C has endpoints up to 13 that must not expand the domain beyond visible data.
        expect(sceneHidden.overlay.yMax).toBeLessThan(13);
        const allVisibleView = viewOf(group, {
            metric: 'ratio',
            activeId: 'slot-secret-b',
            visibleSlots: ['slot-secret-a', 'slot-secret-b', 'slot-secret-c'],
            uncertaintyIds: ['reference', 'slot-secret-b', 'slot-secret-c']
        });
        const sceneAll = buildReferenceChartScene(activePair, 'ratio', { width: 509, view: allVisibleView, group });
        expect(sceneAll.overlay.yMax).toBeGreaterThanOrEqual(13);
        const capsB = sceneAll.primitives.filter(
            (primitive): primitive is Extract<(typeof sceneAll.primitives)[number], { kind: 'line' }> =>
                primitive.kind === 'line' &&
                primitive.role === 'uncertainty' &&
                primitive.seriesId === 'slot-secret-b' &&
                primitive.className.includes('cap')
        );
        const capsC = sceneAll.primitives.filter(
            (primitive): primitive is Extract<(typeof sceneAll.primitives)[number], { kind: 'line' }> =>
                primitive.kind === 'line' &&
                primitive.role === 'uncertainty' &&
                primitive.seriesId === 'slot-secret-c' &&
                primitive.className.includes('cap')
        );
        expect(capsB.length).toBeGreaterThanOrEqual(2);
        expect(capsC.length).toBeGreaterThanOrEqual(2);
        expect(Math.abs(capsC[0].x2 - capsC[0].x1)).toBeGreaterThan(Math.abs(capsB[0].x2 - capsB[0].x1));
        expect(capsC[0].dash).toBe('3 1');

        const overlap = resolveReferenceGroupModel(activePair, allVisibleView, group, 'ratio');
        expect(referenceGroupUncertaintyWording(activePair, group, allVisibleView)).toContain('Calc C');
        expect(overlap.view.uncertaintyIds).toEqual(['reference', 'slot-secret-b', 'slot-secret-c']);

        const negativeGroup = makeGroup(fixtureReference(), [
            { calculation: fixtureCalc('Positive', [9, 6, 0], 'csv', { digest: '4'.repeat(64) }), slotId: 'slot-positive' },
            { calculation: fixtureCalc('Hidden negative', [-1, 4, 1], 'csv', { digest: '5'.repeat(64) }), slotId: 'slot-negative' }
        ]);
        const hiddenNegativeView = viewOf(negativeGroup, {
            metric: 'ratio',
            activeId: 'slot-positive',
            visibleSlots: ['slot-positive'],
            overlay: { kind: 'log10' }
        });
        const positivePair = pairFor(negativeGroup, 'slot-positive');
        const hiddenScene = buildReferenceChartScene(positivePair, 'ratio', {
            width: 509,
            view: hiddenNegativeView,
            group: negativeGroup
        });
        expect(hiddenScene.scaleRefusal).toBeDefined();
        expect(hiddenScene.scales?.overlay).toEqual({ kind: 'linear' });
        expect(hiddenScene.notes.some((note) => note.includes('Display kept linear for that axis'))).toBe(true);
        const normalized = normalizeReferenceGroupView(hiddenNegativeView, positivePair, 'ratio', negativeGroup);
        expect(normalized.view.overlay).toEqual({ kind: 'linear' });
        expect(normalized.notes.some((note) => note.includes('Reset overlay Y axis to linear'))).toBe(true);
        const change = applyReferenceGroupScaleChange(
            viewOf(negativeGroup, { metric: 'ratio', activeId: 'slot-positive', visibleSlots: ['slot-positive'] }),
            'overlay',
            { kind: 'log10' },
            positivePair,
            'ratio',
            negativeGroup
        );
        expect(change.ok).toBe(false);
        expect(change.view).toBeDefined();
        expect(change.refusal?.message).toMatch(/linear or symlog/i);

        const validScale = validateReferenceGroupScales(
            viewOf(group, { metric: 'ratio', activeId: 'slot-secret-b', visibleSlots: ['slot-secret-a', 'slot-secret-b'] }),
            activePair,
            'ratio',
            group
        );
        expect(validScale.ok).toBe(true);
    });

    it('renders accessible group legend controls, uncertainty controls, readout and group table without slot ids', () => {
        const group = baseThreeMemberGroup();
        const view = viewOf(group, {
            metric: 'ratio',
            activeId: 'slot-secret-b',
            visibleSlots: ['slot-secret-a', 'slot-secret-b'],
            uncertaintyIds: ['reference', 'slot-secret-b']
        });
        const activePair = pairFor(group, 'slot-secret-b');
        const html = renderFigure(activePair, 'ratio', { group, view });
        expect(html).not.toContain('Source ID:');
        expect(html).not.toContain('private-ref');
        expect(html).not.toContain('private-calc');
        expect(html).not.toContain('slot-a-source');
        const visibleHtmlText = html.replace(/<[^>]*>/g, ' ');
        expect(visibleHtmlText).not.toMatch(/\b(?:source|restored|private|calc)-/i);
        expect(html).toContain('aria-label="Chart legend and displayed calculations"');
        expect(html).toContain('Calc A');
        expect(html).toContain('Calc B');
        expect(html).toContain('Calc C');
        expect(html).toContain('Run: Run B');
        expect(html).toContain('Run: Run C');
        expect(html).toContain('aria-label="Focus Calc A"');
        expect(html).toContain('aria-label="Focus Calc B"');
        expect(html).toContain('aria-label="Show Calc A"');
        expect(html).toContain('aria-label="Show Calc B"');
        expect(html).toContain('Showing 2 of 3 calculations; 1 hidden.');
        expect(html).not.toContain('slot-secret');
        expect(html).not.toContain('Focus Reference');
        // Reference is non-hideable: only calculation visibility checkboxes exist.
        expect((html.match(/aria-label="Show /g) ?? []).length).toBe(3);
        expect(html).toContain('aria-label="Reference uncertainty bars"');
        expect(html).toContain('aria-label="Calc A uncertainty bars"');
        expect(html).toContain('aria-label="Calc B uncertainty bars"');
        expect(html).toContain('aria-label="Calc C uncertainty bars"');
        expect((html.match(/unavailable: no supplied absolute standard uncertainty/g) ?? []).length).toBeGreaterThanOrEqual(1);
        expect(html).toContain('Calc A supplied uncertainty');
        expect(html).toContain('Isolate calc c uncertainty bars');
        expect(html).toContain('bars overlap at 2 row(s)');
        expect(html).toContain('series hidden; bars not drawn');
        const legend = /<ul[^>]*class="nuke-reference-legend"[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
        expect(legend).toContain('Reference uncertainty bars');
        expect(legend).toContain('Calc B uncertainty bars');
        expect(legend).not.toContain('Calc C uncertainty bars');
        expect(legend).not.toContain('Calc A uncertainty bars');
        expect(html).toContain('Active Calc B');
        expect(html).toContain('Calc B:');
        expect(html).toContain('Calc A');
        expect(html).toContain('Calc C');
        expect(html).toContain('0.5');
        expect(html).toContain('5');

        const readoutA = describeReferenceGroupRow(
            activePair,
            'ratio',
            2,
            group,
            viewOf(group, {
                metric: 'ratio',
                activeId: 'slot-secret-a',
                visibleSlots: ['slot-secret-a', 'slot-secret-b']
            })
        );
        const readoutB = describeReferenceGroupRow(activePair, 'ratio', 2, group, view);
        expect(readoutA.rowNumber).toBe(readoutB.rowNumber);
        expect(readoutA.rowNumber).toBe(3);
        expect(readoutA.coordinateText).toBe(readoutB.coordinateText);
        expect(readoutA.activeMemberLabel).toBe('Calc A');
        expect(readoutB.activeMemberLabel).toBe('Calc B');
        expect(readoutB.text).toContain('Active Calc B');
        expect(readoutB.text).toContain('Calc A');
        expect(readoutB.text).toContain('Calc C');
        expect(readoutB.text).toContain('supplied u');
        expect(readoutB.text).toContain('zero reference');
        expect(readoutB.text).not.toContain('slot-secret');
        expect(readoutB.text).toContain(
            'Reference 0 1/source particle (supplied u 0 1/source particle; y \u00b1 u 0 1/source particle \u00b1 0 1/source particle)'
        );
        expect(readoutB.text).toContain('Calc A 0 1/source particle (no supplied u)');
        expect(readoutB.text).toContain(
            'Active Calc B 1 1/source particle (supplied u 0.5 1/source particle; y \u00b1 u 1 1/source particle \u00b1 0.5 1/source particle)'
        );
        expect(readoutB.text).toContain(
            'Calc C 2 1/source particle (supplied u 5 1/source particle; y \u00b1 u 2 1/source particle \u00b1 5 1/source particle)'
        );
        expect(readoutB.text).not.toMatch(/\(supplied u[^()]*\(supplied u/);
        expect((readoutB.text.match(/\(supplied u/g) ?? []).length).toBe(3);

        const wideTable = renderToStaticMarkup(React.createElement(ReferenceTable, { applied: activePair, metric: 'ratio', group, view }));
        expect(wideTable).toContain('Applied comparison table');
        expect(wideTable).toContain('Calc A');
        expect(wideTable).toContain('Calc B');
        expect(wideTable).toContain('Calc C (hidden)');
        expect(wideTable).toContain('Reference supplied u');
        expect(wideTable).toContain('Calc B supplied u');
        expect(wideTable).toContain('Calc C mask reasons');
        expect(wideTable).toContain('Calc A');
        expect(wideTable).toContain('Calc B');
        expect(wideTable).toContain('Calc C');
        expect(wideTable).not.toContain('slot-secret');
        const plan = planReferenceTableLayout(226, true);
        expect(plan.compact).toBe(true);
        expect(plan.showExpandedDetails).toBe(true);
        const detailFields = buildReferenceGroupTableDetailFields(activePair, 'ratio', 2, group, view);
        const detailMap = new Map(detailFields.map((field) => [field.label, field.value]));
        expect(detailMap.get('Reference supplied u (1/source particle)')).toContain('0');
        expect(detailMap.get('Calc A value (1/source particle)')).toBe('0');
        expect(detailMap.get('Calc B (active) supplied u (1/source particle)')).toBeDefined();
        expect(detailMap.get('Calc C (hidden) value (1/source particle)')).toBe('2');
        expect(detailMap.get('Calc C (hidden) supplied u (1/source particle)')).toContain('5');
        expect(detailMap.get('Calc A Signed residual (1/source particle)')).toBeDefined();
        expect(detailMap.get('Calc B (active) Signed residual (1/source particle)')).toBeDefined();
        expect(detailMap.get('Calc C (hidden) Signed residual (1/source particle)')).toBeDefined();
        expect(detailMap.get('Calc C (hidden) Calculation / reference')).toContain('zero reference');
        expect(detailMap.get('Hidden calculations')).toBe('1');
        // Baseline single-pair helper remains unchanged.
        expect(buildReferenceTableDetailFields(activePair, 'ratio', 1).map((field) => field.label)).toEqual(
            buildReferenceGroupTableDetailFields(activePair, 'ratio', 1).map((field) => field.label)
        );
    });

    it('disambiguates duplicate labels and exposes zero-vs-missing uncertainty states', () => {
        const reference = fixtureReference();
        const group = makeGroup(reference, [
            {
                calculation: fixtureCalc('Same label', [9, 6, 0], 'csv', { digest: '4'.repeat(64), uncertainty: [0, 0, 0] }),
                slotId: 'slot-same-a'
            },
            {
                calculation: fixtureCalc('Same label', [11, 4, 1], 'pin', { run: 'Run same B', uncertainty: [0.5, 0.5, 0.5] }),
                slotId: 'slot-same-b'
            },
            { calculation: fixtureCalc('No uncertainty', [8, 8, 2], 'output', { run: 'Run three' }), slotId: 'slot-no-u' }
        ]);
        const view = viewOf(group, {
            metric: 'ratio',
            activeId: 'slot-same-a',
            visibleSlots: ['slot-same-a', 'slot-same-b'],
            uncertaintyIds: ['reference', 'slot-same-a']
        });
        const activePair = pairFor(group, 'slot-same-a');
        const model = resolveReferenceGroupModel(activePair, view, group, 'ratio');
        expect(model.members.map((member) => member.displayLabel)).toEqual(['Same label (1)', 'Same label (2)', 'No uncertainty']);
        const html = renderFigure(activePair, 'ratio', { group, view });
        expect(html).toContain('Same label (1)');
        expect(html).toContain('Same label (2)');
        expect(html).toContain('aria-label="Same label (1) uncertainty bars"');
        expect(html).toContain('aria-label="Same label (2) uncertainty bars"');
        expect(html).toContain('aria-label="No uncertainty uncertainty bars"');
        expect(html).toContain('Run: Run same B');
        expect(html).not.toContain('slot-same');
        const detail = buildReferenceGroupTableDetailFields(activePair, 'ratio', 0, group, view);
        const map = new Map(detail.map((field) => [field.label, field.value]));
        expect(map.get('Same label (1) (active) supplied u (1/source particle)')).toContain('0');
        expect(map.get('Same label (2) supplied u (1/source particle)')).toContain('0.5');
        expect(map.get('No uncertainty (hidden) supplied u (1/source particle)')).toBe('not supplied');
    });

    it('summarizes common mapping and missing uncertainties once without publishing runtime identifiers', () => {
        const reference = fixtureReference({ absoluteStandardUncertainty: undefined, meaning: binsMeaning(false) });
        const members = ['A', 'B'].map((label, index) => ({
            calculation: fixtureCalc(label, [9, 6, 0], 'csv', { digest: String(index + 4).repeat(64) }),
            slotId: 'private-slot-' + index
        }));
        const group = { ...makeGroup(reference, members), referenceMapping: ['Reference: lo_eV → low, hi_eV → high, calc → y'] };
        const svg = buildReferenceFigureSvg(pairFor(group, members[0].slotId), 'delta', { group, view: viewOf(group) });
        expect(svg).toContain('Shared mapping:');
        expect(svg).not.toContain('Calculation 1 mapping:');
        expect(svg).toContain('Shared transformations:');
        expect(svg).toContain('No uncertainty supplied.');
        expect(svg).not.toMatch(/uncertainty bars:|private-(ref|slot|calc)/);
        expect(svg).toContain('Masked values (each displayed calculation)');
        for (const digit of ['3', '4', '5']) expect(svg).toContain(digit.repeat(64));
    });

    it('renders group PNG provenance for displayed curves only, hidden count, scales, active bars and themes', () => {
        const group = baseThreeMemberGroup();
        const view = viewOf(group, {
            metric: 'ratio',
            activeId: 'slot-secret-b',
            visibleSlots: ['slot-secret-a', 'slot-secret-b'],
            uncertaintyIds: ['reference', 'slot-secret-b'],
            x: { kind: 'log10' },
            overlay: { kind: 'symlog', constant: 2 }
        });
        const activePair = pairFor(group, 'slot-secret-b');
        const light = buildReferenceFigureSvg(activePair, 'ratio', { width: 760, theme: 'light', view, group });
        const dark = buildReferenceFigureSvg(activePair, 'ratio', { width: 760, theme: 'dark', view, group });
        expect(light).not.toMatch(/NaN|Infinity/);
        expect(dark).not.toMatch(/NaN|Infinity/);
        expect(light).toContain('fill="#ffffff"');
        expect(dark).toContain('fill="#121820"');
        expect(light).toContain('Calc A');
        expect(light).toContain('Calc B');
        expect(light).not.toContain('Calc C');
        expect(light).not.toContain('slot-secret');
        expect(light).toContain('Hidden calculations: 1');
        expect(light.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toContain('Active calculation: Calc B');
        expect(light).toContain('3'.repeat(64));
        expect(light).toContain('4'.repeat(64));
        expect(light).toContain('Run B');
        expect(light).not.toContain('6'.repeat(64));
        expect(light).toContain('X log10');
        expect(light).toContain('overlay Y symlog (c=2)');
        expect(light).toContain('reference on');
        expect(light).toContain('Calc B on');
        expect(light).toContain('Visible series: reference shown;');
        expect(light).toContain('Calc A, Calc B shown; 1 hidden.');
        expect(light).toContain('Synthetic test citation, table 2');
        expect(light).toContain('Reference mapping:');
        expect(light).toContain('Calculation 1 mapping:');
        expect(light).toContain('Calculation 2 mapping:');
        expect(light).toContain('nuke-reference-export-legend');
        expect(light).toContain('<polygon');
        expect(light).not.toContain(' title=');
        const legend = /<g class="nuke-reference-export-legend">([\s\S]*?)<\/g>/.exec(light)?.[1] ?? '';
        expect(legend).toContain('Reference uncertainty bars: on');
        expect(legend).not.toContain('Calc A uncertainty bars:');
        expect(legend).toContain('Calc B uncertainty bars: on');
        expect(legend).toContain('Hidden calculations: 1');
        expect(legend).toContain('Descriptive comparison:');
        expect(legend).toContain('no propagation');
        expect(legend).toContain('nuke-reference-legend-swatch-uncertainty');
        expect(legend).not.toContain('Calc C');
        expect(legend).not.toContain('slot-secret');
        const darkLegend = /<g class="nuke-reference-export-legend">([\s\S]*?)<\/g>/.exec(dark)?.[1] ?? '';
        expect(darkLegend).toContain('Reference uncertainty bars: on');
        expect(darkLegend).toContain('Calc B uncertainty bars: on');
    });

    it('gates group exports on group/view identity changes and disambiguates filenames by view', () => {
        const group = baseTwoMemberGroup();
        const view = viewOf(group, {
            metric: 'ratio',
            activeId: 'slot-secret-a',
            visibleSlots: ['slot-secret-a', 'slot-secret-b'],
            uncertaintyIds: ['reference']
        });
        const applied = pairFor(group, 'slot-secret-a');
        const captured: ReferenceFigureExportSnapshot = { applied, group, metric: 'ratio', view };
        expect(referenceFigureExportStateMatches(captured, { ...captured })).toBe(true);
        expect(canStartReferenceFigureGroupExport(captured, { ...captured }, false, true, undefined)).toBe(true);
        expect(canStartReferenceFigureGroupExport(captured, { ...captured }, true, true, undefined)).toBe(false);
        expect(canStartReferenceFigureGroupExport(captured, { ...captured }, false, false, undefined)).toBe(false);
        expect(canStartReferenceFigureGroupExport(captured, { ...captured }, false, true, () => false)).toBe(false);
        expect(
            canStartReferenceFigureGroupExport(
                captured,
                { ...captured, group: { ...group, revision: group.revision + 1 } },
                false,
                true,
                undefined
            )
        ).toBe(false);
        expect(
            referenceFigureExportStateMatches(captured, {
                ...captured,
                view: { ...view, activeId: 'slot-secret-b' }
            })
        ).toBe(false);
        expect(
            referenceFigureExportStateMatches(captured, {
                ...captured,
                view: { ...view, visibleIds: ['slot-secret-a'] }
            })
        ).toBe(false);
        expect(
            referenceFigureExportStateMatches(captured, {
                ...captured,
                view: { ...view, uncertaintyIds: ['reference', 'slot-secret-b'] }
            })
        ).toBe(false);
        expect(
            referenceFigureExportStateMatches(captured, {
                ...captured,
                view: { ...view, overlay: { kind: 'log10' } }
            })
        ).toBe(false);
        expect(referenceFigureExportStateMatches(captured, { ...captured, metric: 'delta' })).toBe(false);
        // Baseline single-pair guard remains intact.
        expect(canStartReferenceFigureExport(undefined, true, false, applied, applied)).toBe(true);

        const filenameAll = referenceGroupCsvFilename(group, view);
        const filenameHidden = referenceGroupCsvFilename(group, { ...view, visibleIds: ['slot-secret-a'] });
        expect(filenameAll).not.toBe(filenameHidden);
        expect(filenameAll).toMatch(/^[a-z0-9._-]+\.csv$/);
        expect(filenameAll).not.toContain('slot-secret');
        expect(filenameAll).not.toContain('..');
        expect(referenceGroupCsvFilename(group, view)).toBe(filenameAll);
        const pngAll = referenceGroupPngFilename(group, 'ratio', view);
        const pngHidden = referenceGroupPngFilename(group, 'ratio', { ...view, visibleIds: ['slot-secret-a'] });
        expect(pngAll).not.toBe(pngHidden);
        expect(pngAll).toMatch(/^[a-z0-9._-]+\.png$/);
        expect(pngAll).toContain('ratio');
        const otherGroup = makeGroup(fixtureReference(), [
            { calculation: fixtureCalc('Calc A', [9, 6, 0], 'csv', { digest: 'a'.repeat(64) }), slotId: 'slot-secret-a' },
            { calculation: fixtureCalc('Calc B', [11, 4, 1], 'pin', { run: 'Run B' }), slotId: 'slot-secret-b' }
        ]);
        expect(referenceGroupCsvFilename(otherGroup, view)).not.toBe(filenameAll);

        const defaults = defaultReferenceFigureView(applied, 'ratio', group);
        expect(defaults.visibleIds).toEqual(['slot-secret-a', 'slot-secret-b']);
        expect(defaults.activeId).toBe('slot-secret-a');
    });

    it('contains visible-member CSS colors, shapes and forced-colors rules', () => {
        const css = fs.readFileSync(path.resolve(__dirname, 'reference-figure.css'), 'utf8');
        expect(css).toContain('--nuke-reference-calculation-2');
        expect(css).toContain('--nuke-reference-calculation-3');
        expect(css).toContain('.nuke-reference-series-calculation-2');
        expect(css).toContain('.nuke-reference-marker-calculation-3');
        expect(css).toContain('.nuke-reference-group-legend');
        expect(css).toContain('.nuke-reference-hidden-count');
        const forcedColorsBlock = css.slice(css.indexOf('@media (forced-colors: active)'));
        expect(forcedColorsBlock).toContain('.nuke-reference-uncertainty-calculation-2');
        expect(forcedColorsBlock).toContain('.nuke-reference-uncertainty-calculation-3');
        expect(forcedColorsBlock).toContain('LinkText');
        expect(forcedColorsBlock).toContain('VisitedText');
        expect(forcedColorsBlock).toContain('stroke-dasharray: 4 2');
        expect(forcedColorsBlock).toContain('stroke-dasharray: 1 3');
    });
    it('writes slot-accurate uncertainty display states into single-member and multi-member group CSV notes', () => {
        const reference = fixtureReference();
        const one = makeGroup(reference, [
            {
                calculation: fixtureCalc('Calc A', [9, 6, 0], 'csv', { digest: '4'.repeat(64), uncertainty: [0.5, 0.5, 0.5] }),
                slotId: 'slot-one-secret'
            }
        ]);
        const oneView = viewOf(one, { metric: 'ratio', uncertaintyIds: ['reference', 'slot-one-secret'] });
        const onePair = pairFor(one, 'slot-one-secret');
        expect(buildReferenceGroupCsv(one, oneView)).toBe(buildReferenceCsv(onePair, oneView));
        const oneCsv = buildReferenceGroupCsv(one, oneView);
        expect(oneCsv).toContain('reference on; calculation on.');
        expect(oneCsv).toContain('Visible series: reference shown; calculation shown.');
        expect(oneCsv).not.toContain('slot-one-secret');

        const group = baseThreeMemberGroup();
        const view = viewOf(group, {
            metric: 'ratio',
            activeId: 'slot-secret-b',
            visibleSlots: ['slot-secret-a', 'slot-secret-b'],
            uncertaintyIds: ['reference', 'slot-secret-b']
        });
        const parsed = parseCsv(buildReferenceGroupCsv(group, view));
        const note = column(parsed, 'uncertainty_note')[0];
        expect(note).toContain('reference on; Calc A unavailable (no supplied uncertainty); Calc B on; Calc C hidden (bars not drawn).');
        expect(note).toContain('Visible series: reference shown; Calc A shown; Calc B shown; Calc C hidden.');
        expect(note).toContain('Active calculation: Calc B.');
        expect(note).not.toContain('slot-secret');
    });

    it('applies near-unity ratio precision guards in grouped log10 and symlog metric scenes', () => {
        const base = buildSyntheticPointApplied();
        const count = 40;
        const x = Array.from({ length: count }, (_, index) => index);
        const ratioValues = Array.from({ length: count }, (_, index) => 1 + ((index % 3) - 1) * 1e-16);
        const reference = {
            ...base.reference,
            grid: { kind: 'points' as const, x: Object.freeze([...x]) },
            values: Object.freeze(Array.from({ length: count }, () => 2)),
            absoluteStandardUncertainty: undefined
        };
        const calculation = {
            ...base.calculation,
            grid: { kind: 'points' as const, x: Object.freeze([...x]) },
            values: Object.freeze(ratioValues.map((ratio) => 2 * ratio)),
            absoluteStandardUncertainty: undefined
        };
        // Keep reference/calculation sources compatible with the synth fixture helpers.
        const group = makeGroup(reference as typeof base.reference, [
            { calculation: calculation as typeof base.calculation, slotId: 'slot-ratio' }
        ]);
        const activePair = pairFor(group, 'slot-ratio');
        for (const derived of [{ kind: 'log10' as const }, { kind: 'symlog' as const, constant: 1 }]) {
            const view = viewOf(group, { metric: 'ratio', activeId: 'slot-ratio', visibleSlots: ['slot-ratio'], derived });
            const scene = buildReferenceChartScene(activePair, 'ratio', { width: 509, view, group });
            expect(scene.scaleRefusal).toBeUndefined();
            expect(scene.scales?.derived).toEqual(derived);
            const span = scene.metric.yMax - scene.metric.yMin;
            expect(span).toBeGreaterThanOrEqual(0.1 - 1e-12);
            expect(span).toBeLessThan(0.11);
            expect(scene.notes.some((note) => note.includes('minimum span of 0.1'))).toBe(true);
            const metricMarkers = scene.primitives.filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'marker' }> =>
                    primitive.kind === 'marker' && primitive.role === 'metric'
            );
            expect(metricMarkers).toHaveLength(count);
            const markerYs = metricMarkers.map((marker) => marker.cy);
            const metricPanelHeight = Math.max(1, scene.metric.bottom - scene.metric.top);
            const noiseFraction = (Math.max(...markerYs) - Math.min(...markerYs)) / metricPanelHeight;
            expect(noiseFraction).toBeLessThan(0.01);
        }
    });

    it('preserves group view state across reorder, member removal, metric changes, restore and resize', () => {
        const group = baseThreeMemberGroup();
        const view = viewOf(group, {
            metric: 'ratio',
            activeId: 'slot-secret-b',
            visibleSlots: ['slot-secret-b', 'slot-secret-c'],
            uncertaintyIds: ['reference', 'slot-secret-b'],
            x: { kind: 'log10' },
            derived: { kind: 'symlog', constant: 1 }
        });
        const reordered: AppliedGroup = {
            ...group,
            members: [group.members[2], group.members[0], group.members[1]]
        };
        const reorderedPair = pairFor(reordered, 'slot-secret-b');
        const reorderedView = normalizeReferenceGroupView(view, reorderedPair, 'ratio', reordered);
        expect(reorderedView.notes).toHaveLength(0);
        expect(reorderedView.view.activeId).toBe('slot-secret-b');
        expect(reorderedView.view.visibleIds).toEqual(['slot-secret-b', 'slot-secret-c']);
        expect(reorderedView.view.uncertaintyIds).toEqual(['reference', 'slot-secret-b']);
        expect(reorderedView.view.x).toEqual({ kind: 'log10' });
        expect(reorderedView.view.derived).toEqual({ kind: 'symlog', constant: 1 });
        const reorderedModel = resolveReferenceGroupModel(reorderedPair, reorderedView.view, reordered, 'ratio');
        expect(reorderedModel.activeMember.calculation.source.label).toBe('Calc B');
        expect(reorderedModel.visibleMembers.map((member) => member.calculation.source.label)).toEqual(['Calc C', 'Calc B']);
        const reorderedHtml = renderFigure(reorderedPair, 'ratio', { group: reordered, view: reorderedView.view });
        expect(reorderedHtml).not.toContain('slot-secret');

        const smaller = makeGroup(fixtureReference(), [
            { calculation: fixtureCalc('Calc A', [9, 6, 0], 'csv', { digest: '4'.repeat(64) }), slotId: 'slot-secret-a' },
            {
                calculation: fixtureCalc('Calc C', [8, 8, 2], 'output', { run: 'Run C', uncertainty: [5, 5, 5] }),
                slotId: 'slot-secret-c'
            }
        ]);
        const smallerPair = pairFor(smaller, 'slot-secret-c');
        const removed = normalizeReferenceGroupView(view, smallerPair, 'ratio', smaller);
        expect(removed.notes.some((note) => note.includes('Replaced an invalid active calculation'))).toBe(true);
        expect(removed.view.activeId === 'slot-secret-b').toBe(false);
        expect(smaller.members.some((member) => member.slotId === removed.view.activeId)).toBe(true);
        expect(removed.view.visibleIds).not.toContain('slot-secret-b');
        expect(removed.view.uncertaintyIds).not.toContain('slot-secret-b');
        expect(removed.view.visibleIds.length).toBeGreaterThan(0);

        const metricChanged = normalizeReferenceGroupView(view, pairFor(group, 'slot-secret-b'), 'delta', group);
        expect(metricChanged.view.metric).toBe('delta');
        expect(metricChanged.view.activeId).toBe('slot-secret-b');
        expect(metricChanged.view.visibleIds).toEqual(['slot-secret-b', 'slot-secret-c']);
        expect(metricChanged.view.x).toEqual({ kind: 'log10' });
        const deltaScene = buildReferenceChartScene(pairFor(group, 'slot-secret-b'), 'delta', {
            width: 509,
            view: metricChanged.view,
            group
        });
        expect(deltaScene.scaleRefusal).toBeUndefined();
        expect(deltaScene.scales?.x).toEqual({ kind: 'log10' });

        const restoredView = JSON.parse(JSON.stringify(view)) as PlotView;
        const restored = normalizeReferenceGroupView(restoredView, pairFor(group, 'slot-secret-b'), 'ratio', group);
        expect(restored.view).toEqual(view);
        expect(restored.notes).toHaveLength(0);
        for (const width of [226, 509, 1040]) {
            const scene = buildReferenceChartScene(pairFor(group, 'slot-secret-b'), 'ratio', {
                width,
                view: restored.view,
                group,
                measureText: (text, fontSize) => text.length * fontSize * 0.62 + 2
            });
            expect(scene.width).toBe(width);
            expect(scene.scaleRefusal).toBeUndefined();
            expect(scene.scales).toEqual({
                x: restored.view.x,
                overlay: restored.view.overlay,
                derived: restored.view.derived
            });
            expect(scene.primitives.length).toBeGreaterThan(0);
            const yTicks = scene.primitives.filter(
                (primitive): primitive is Extract<(typeof scene.primitives)[number], { kind: 'text' }> =>
                    primitive.kind === 'text' && primitive.anchor === 'end' && primitive.className.includes('nuke-reference-svg-tick')
            );
            expect(yTicks.length).toBeGreaterThan(0);
            for (const tick of yTicks) {
                expect(tick.x - (tick.text.length * tick.fontSize * 0.62 + 2)).toBeGreaterThanOrEqual(-1e-6);
            }
        }
    });
    it('lays out wrapped group export legend rows and notes without vertical overlap across widths', () => {
        const reference = fixtureReference();
        const longA = ('Long calculation label A with enough words to wrap across several legend rows ' + 'alpha '.repeat(10))
            .slice(0, 120)
            .trim();
        const longB = ('Long calculation label B with enough words to wrap across several legend rows ' + 'beta '.repeat(10))
            .slice(0, 120)
            .trim();
        expect(longA.length).toBeLessThanOrEqual(120);
        expect(longB.length).toBeLessThanOrEqual(120);
        const group = makeGroup(reference, [
            {
                calculation: fixtureCalc(longA, [9, 6, 0], 'csv', {
                    digest: '4'.repeat(64),
                    uncertainty: [0.5, 0.5, 0.5]
                }),
                slotId: 'slot-long-a'
            },
            {
                calculation: fixtureCalc(longB, [11, 4, 1], 'pin', { run: 'Run B', id: 'slot-long-b-source' }),
                slotId: 'slot-long-b'
            },
            {
                calculation: fixtureCalc('Hidden C', [8, 8, 2], 'output', {
                    run: 'Run C',
                    uncertainty: [5, 5, 5]
                }),
                slotId: 'slot-hidden-c'
            }
        ]);
        const view = viewOf(group, {
            metric: 'ratio',
            activeId: 'slot-long-a',
            visibleSlots: ['slot-long-a', 'slot-long-b'],
            uncertaintyIds: ['reference', 'slot-long-a']
        });
        const activePair = pairFor(group, 'slot-long-a');
        for (const width of [226, 360, 509, 760, 1040]) {
            const svg = buildReferenceFigureSvg(activePair, 'ratio', { width, view, group });
            expect(svg).not.toMatch(/NaN|Infinity/);
            expect(svg).not.toContain('slot-long');
            expect(svg).not.toContain('Slot-hidden');
            const boxes = assertGroupLegendLayout(svg, width);
            const joinedText = boxes
                .map((box) => box.text)
                .join(' ')
                .replace(/\s+/g, ' ');
            expect(joinedText).toContain('Hidden calculations: 1');
            expect(joinedText).toContain('Descriptive comparison:');
            expect(joinedText).not.toContain('unavailable (no supplied uncertainty)');
            if (width >= 760) {
                const labelBoxes = boxes.filter((box) => box.className.includes('nuke-reference-export-legend-label'));
                const hasWrappedLabelLines = labelBoxes.some((left, index) =>
                    labelBoxes.some(
                        (right, rightIndex) =>
                            rightIndex > index && Math.abs(left.x - right.x) < 0.01 && right.y > left.y && right.y - left.y < 20
                    )
                );
                expect(hasWrappedLabelLines).toBe(true);
            }
        }
    });
    it('formats zero-supplied reference uncertainty and missing calculation uncertainty cleanly in group readout', () => {
        const reference = fixtureReference({ absoluteStandardUncertainty: [0, 0, 0] });
        const group = makeGroup(reference, [
            {
                calculation: fixtureCalc('Calc A', [9, 6, 0], 'csv', { digest: '4'.repeat(64) }),
                slotId: 'slot-zero-readout'
            }
        ]);
        const view = viewOf(group, {
            metric: 'delta',
            activeId: 'slot-zero-readout',
            visibleSlots: ['slot-zero-readout']
        });
        const row = describeReferenceGroupRow(pairFor(group, 'slot-zero-readout'), 'delta', 0, group, view);
        expect(row.text).toContain(
            'Reference 10 1/source particle (supplied u 0 1/source particle; y \u00b1 u 10 1/source particle \u00b1 0 1/source particle)'
        );
        expect(row.text).toContain('Active Calculation 9 1/source particle (no supplied u)');
        expect(row.text).not.toMatch(/\(supplied u[^()]*\(supplied u/);
        expect((row.text.match(/\(supplied u/g) ?? []).length).toBe(1);
    });
});
