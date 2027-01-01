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

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));
import {
    SYNTHETIC_BINS_REFERENCE_CSV,
    SYNTHETIC_POINT_CALCULATION_CSV,
    SYNTHETIC_POINT_REFERENCE_CSV,
    referenceUtf8
} from './reference-fixtures.test-support';
import type { ChartOutputProjection } from '../notebook-results-service';
import type { Meaning, ReferenceCalculationOption, ResolveCalculation, SelectedRef } from './reference-types';
import { ReferenceSessionController } from './reference-session';
import { ReferenceSetup } from './reference-setup';
import type { LocalFileLike } from './reference-source';

function memoryFile(name: string, content: string): LocalFileLike {
    const bytes = referenceUtf8(content);
    return {
        name,
        size: bytes.byteLength,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    };
}

const MEANING = {
    quantity: 'Signal',
    unit: 'V',
    coordinate: 'Time',
    coordinateUnit: 's',
    sampling: 'point' as const,
    normalization: '1',
    region: 'whole domain',
    state: 'steady',
    spectral: 'non-spectral' as const,
    particle: '',
    score: '',
    uncertaintyMeaning: '' as const
};

function makeController(options: { readonly resolver?: ResolveCalculation } = {}) {
    let ids = 0;
    return new ReferenceSessionController({
        isWorkspaceTrusted: () => true,
        workspaceId: () => 'workspace-a',
        ...(options.resolver ? { resolveCalculation: options.resolver } : {}),
        now: () => 1_700_000_000_000,
        nextId: () => `source-${++ids}`
    });
}

function render(controller: ReferenceSessionController, calculationOptions: readonly ReferenceCalculationOption[] = []): string {
    return renderToStaticMarkup(React.createElement(ReferenceSetup, { controller, calculationOptions }));
}

function chartProjection(): ChartOutputProjection {
    return {
        kind: 'chart',
        mime: 'application/vnd.plotly.v1+json',
        chart: {
            kind: 'chart',
            traces: [
                {
                    name: 'Series',
                    type: 'scatter',
                    mode: 'lines',
                    x: [0, 1, 2, 3],
                    y: [3, 1, -3, 8e-7],
                    numericX: true
                }
            ],
            shortened: false,
            warnings: []
        },
        displayTruncated: false,
        outputLimited: false
    };
}

async function fillSlot(controller: ReferenceSessionController, slotId: string | undefined, name: string, content: string): Promise<void> {
    await controller.chooseCsv('calculation', memoryFile(name, content), {}, slotId);
    controller.setEvidence('calculation', 'synthetic', slotId);
    controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 }, slotId);
    controller.setMeaning('calculation', MEANING, slotId);
    controller.confirm('calculation', true, slotId);
}

describe('ReferenceSetup multi-calculation cards', () => {
    it('adds named collapsible cards, distinguishes duplicate names, and shows per-card controls', async () => {
        const controller = makeController();
        await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        controller.setEvidence('reference', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMeaning('reference', { ...MEANING, uncertaintyMeaning: 'absolute-standard' as const });
        controller.confirm('reference', true);
        await fillSlot(controller, undefined, 'same.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const single = render(controller);
        expect(single).toContain('Add calculation');
        expect(single).toContain('Up to three calculations can share one reference.');
        expect(single).not.toContain('Remove Calculation');

        const added = controller.addCalculation();
        expect(added.ok).toBe(true);
        const secondSlot = added.slotId as string;
        await fillSlot(controller, secondSlot, 'same.csv', SYNTHETIC_POINT_CALCULATION_CSV.replace('3\n', '4\n'));
        const html = render(controller);
        expect(html).toContain('Calculation 1: same.csv');
        expect(html).toContain('Calculation 2: same.csv (2)');
        expect(html).toContain('Same file name as another side, with different contents (distinct digests).');
        expect(html).toContain('aria-label="Collapse Calculation 1: same.csv"');
        expect(html).toContain('aria-label="Remove Calculation 2: same.csv (2)"');
        expect(html).toContain('aria-label="Move Calculation 1: same.csv down"');
        expect(html).toContain('aria-label="Move Calculation 2: same.csv (2) up"');
        expect(html).toContain('Confirm calculation 1 scientific metadata above');
        expect(html).toContain('Confirm calculation 2 scientific metadata above');
        expect(html).toContain('value="same.csv"');
        expect((html.match(/type="file"/g) ?? []).length).toBe(3);
        expect((html.match(/for="nuke-reference-evidence-calculation-2"/g) ?? []).length).toBe(1);
        expect((html.match(/id="nuke-reference-confirm-calculation-2"/g) ?? []).length).toBe(1);
    });

    it('discloses the three-calculation cap and keeps one reference group', async () => {
        const controller = makeController();
        await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        controller.setEvidence('reference', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMeaning('reference', { ...MEANING, uncertaintyMeaning: 'absolute-standard' as const });
        controller.confirm('reference', true);
        await fillSlot(controller, undefined, 'one.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        controller.addCalculation();
        const third = controller.getSnapshot().activeSlotId;
        await fillSlot(controller, third, 'two.csv', SYNTHETIC_POINT_CALCULATION_CSV.replace('3\n', '5\n'));
        const added = controller.addCalculation();
        expect(added.ok).toBe(true);
        const fourth = controller.addCalculation();
        expect(fourth.ok).toBe(false);
        expect(fourth.reason).toMatch(/3|three|maximum|limit/i);
        await fillSlot(controller, added.slotId, 'three.csv', SYNTHETIC_POINT_CALCULATION_CSV.replace('3\n', '6\n'));
        const html = render(controller);
        expect(html).toContain('Maximum of three calculations reached.');
        const addButton = html.match(/<button[^>]*class="[^"]*nuke-reference-add-calculation[^"]*"[^>]*>/)?.[0] ?? '';
        expect(addButton).toContain('disabled=""');
        expect((html.match(/class="nuke-reference-group"/g) ?? []).length).toBe(4);
        expect(html).toContain('Calculation 3: three.csv');
        expect((html.match(/type="file"/g) ?? []).length).toBe(4);
    });

    it('shows applied multi-member summary provenance and row count', async () => {
        const controller = makeController();
        await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        controller.setEvidence('reference', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMeaning('reference', { ...MEANING, uncertaintyMeaning: 'absolute-standard' as const });
        controller.confirm('reference', true);
        await fillSlot(controller, undefined, 'calc-a.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const second = controller.addCalculation().slotId as string;
        await fillSlot(controller, second, 'calc-b.csv', SYNTHETIC_POINT_CALCULATION_CSV.replace('3\n', '4\n'));
        const applied = controller.apply();
        expect(applied.ok).toBe(true);
        const html = render(controller);
        expect(html).toContain('Applied comparison');
        expect(html).toContain('Revision 1');
        expect(html).toContain('calc-a.csv');
        expect(html).toContain('calc-b.csv');
        expect(html).toContain('Calculation 2');
        expect(html).toContain('Rows</dt><dd>4</dd>');
    });

    it('keeps non-active card preview, hints, uncertainty declaration and constraints', async () => {
        const ref: SelectedRef = { kind: 'pin', pinId: 'pin-2' };
        const resolver: ResolveCalculation = () => ({
            ok: true,
            value: {
                label: 'Second pin',
                run: 'Run 2',
                x: [0, 1, 2, 3],
                y: [3, 1, -3, 8e-7],
                u: [0.1, 0.2, 0.1, 0.2],
                hints: {
                    quantity: 'Suggested quantity',
                    unit: 'A',
                    coordinate: 'Time',
                    coordinateUnit: 's',
                    sampling: 'point',
                    normalization: '1',
                    region: 'whole domain',
                    state: 'steady',
                    spectral: 'non-spectral',
                    uncertaintyMeaning: 'absolute-standard'
                } satisfies Partial<Meaning>,
                constraints: { unit: 'A' } satisfies Partial<Meaning>
            }
        });
        const controller = makeController({ resolver });
        const firstSlot = controller.getSnapshot().activeSlotId as string;
        const secondSlot = controller.addCalculation().slotId as string;
        expect(controller.selectCalculationRef(ref, { kind: 'single-chart' }, secondSlot)).toBe(true);
        expect(controller.setActiveCalculation(firstSlot)).toBe(true);
        const option: ReferenceCalculationOption = {
            ref,
            label: 'Second pin',
            kind: 'pin',
            projection: chartProjection()
        };
        const html = render(controller, [option]);
        const card2 = html.slice(html.indexOf(`id="nuke-reference-calc-card-${secondSlot}"`));
        expect(html.indexOf(`id="nuke-reference-calc-card-${secondSlot}"`)).toBeGreaterThanOrEqual(0);
        expect(card2).toContain('Calculation series preview');
        expect(card2).toContain('Second pin');
        expect(card2).toContain('value="Suggested quantity"');
        expect(card2).toContain('Suggested from the selected output; editable suggestion only.');
        expect(card2).toMatch(/<input id="nuke-reference-calculation-2-meaning-unit"[^>]*readOnly=""/);
        expect(card2).toContain('id="nuke-reference-calculation-2-meaning-unit-lock"');
        expect(card2).toContain('id="nuke-reference-calculation-2-meaning-uncertaintyMeaning"');
    });

    it('keeps partial bins mapping values on a non-active CSV card', async () => {
        const controller = makeController();
        const firstSlot = controller.getSnapshot().activeSlotId as string;
        await fillSlot(controller, firstSlot, 'calc-one.csv', SYNTHETIC_POINT_CALCULATION_CSV);
        const secondSlot = controller.addCalculation().slotId as string;
        expect(
            await controller.chooseCsv('calculation', memoryFile('partial-bins.csv', SYNTHETIC_BINS_REFERENCE_CSV), {}, secondSlot)
        ).toBe(true);
        expect(controller.setGridKind('calculation', 'bins', secondSlot)).toBe(true);
        expect(controller.setMappingField('calculation', 'low', 0, secondSlot)).toBe(true);
        expect(controller.setMappingField('calculation', 'high', 1, secondSlot)).toBe(true);
        expect(controller.setActiveCalculation(firstSlot)).toBe(true);
        const html = render(controller);
        const start = html.indexOf(`id="nuke-reference-calc-card-${secondSlot}"`);
        expect(start).toBeGreaterThanOrEqual(0);
        const card2 = html.slice(start);
        expect(card2).toMatch(/<select id="nuke-reference-grid-calculation-2"[^>]*>[\s\S]*?<option value="bins" selected="">/);
        expect(card2).toMatch(/<select id="nuke-reference-calculation-2-column-low"[^>]*>[\s\S]*?<option value="0" selected="">/);
        expect(card2).toMatch(/<select id="nuke-reference-calculation-2-column-high"[^>]*>[\s\S]*?<option value="1" selected="">/);
    });
});
