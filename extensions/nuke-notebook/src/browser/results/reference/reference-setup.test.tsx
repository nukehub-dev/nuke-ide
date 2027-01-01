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
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));
import { SYNTHETIC_POINT_CALCULATION_CSV, SYNTHETIC_POINT_REFERENCE_CSV, referenceUtf8 } from './reference-fixtures.test-support';
import type { Meaning, ReferenceCalculationOption, ResolveCalculation, SelectedRef } from './reference-types';
import type { ChartOutputProjection, TableOutputProjection } from '../notebook-results-service';
import { ReferenceSessionController } from './reference-session';
import type { ReferenceSessionControllerOptions } from './reference-session';
import type { ReferenceSetupProps } from './reference-setup';
import {
    applyCalculationTableMapping,
    calculationOptionKey,
    describeCalculationOption,
    ReferenceSetup,
    resetFileInputAfterCapture,
    restoreFocusAfterPickerCancel,
    stopEscapePropagation
} from './reference-setup';
import type { LocalFileLike } from './reference-source';

function memoryFile(name: string, content: string | Uint8Array): LocalFileLike {
    const bytes = typeof content === 'string' ? referenceUtf8(content) : content;
    return {
        name,
        size: bytes.byteLength,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    };
}

const POINT_MEANING = {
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
    uncertaintyMeaning: 'absolute-standard' as const
};

function makeController(
    options: {
        readonly resolver?: ResolveCalculation;
        readonly trusted?: boolean;
        readonly analysis?: ReferenceSessionControllerOptions['analysis'];
        readonly nextId?: () => string;
    } = {}
) {
    const trust = { value: options.trusted ?? true };
    let ids = 0;
    const controller = new ReferenceSessionController({
        isWorkspaceTrusted: () => trust.value,
        workspaceId: () => 'workspace-a',
        ...(options.resolver ? { resolveCalculation: options.resolver } : {}),
        ...(options.analysis ? { analysis: options.analysis } : {}),
        now: () => 1_700_000_000_000,
        nextId: options.nextId ?? (() => `source-${++ids}`)
    });
    return { controller, trust };
}

async function prepareCsvPair(controller: ReferenceSessionController): Promise<void> {
    await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
    await controller.chooseCsv('calculation', memoryFile('calculation.csv', SYNTHETIC_POINT_CALCULATION_CSV));
    controller.setEvidence('reference', 'synthetic');
    controller.setEvidence('calculation', 'synthetic');
    controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
    controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 });
    controller.setMeaning('reference', POINT_MEANING);
    controller.setMeaning('calculation', { ...POINT_MEANING, uncertaintyMeaning: '' });
    controller.confirm('reference', true);
    controller.confirm('calculation', true);
}

function renderSetup(controller: ReferenceSessionController, extra: Partial<ReferenceSetupProps> = {}): string {
    return renderToStaticMarkup(
        React.createElement(ReferenceSetup, {
            controller,
            calculationOptions: [],
            ...extra
        })
    );
}

function outputRef(payloadRevision = 'payload-1'): SelectedRef {
    return {
        kind: 'output',
        documentKey: 'doc-1',
        cellHandle: 2,
        outputId: 'out-1',
        identity: {
            documentKey: 'doc-1',
            cellHandle: 2,
            cellId: 'cell-2',
            outputId: 'out-1',
            runId: 'run-1',
            executionGeneration: 1,
            revision: 1,
            payloadRevision
        }
    };
}

function chartProjection(traces: Array<Record<string, unknown>>, shortened = false): ChartOutputProjection {
    return {
        kind: 'chart',
        mime: 'application/vnd.plotly.v1+json',
        chart: {
            kind: 'chart',
            traces: traces.map((trace) => ({
                name: String(trace.name ?? 'series'),
                type: trace.type === 'bar' ? 'bar' : 'scatter',
                mode: 'lines',
                x: Array.isArray(trace.x) ? (trace.x as Array<number | string | null>) : [0, 1],
                y: Array.isArray(trace.y) ? (trace.y as Array<number | null>) : [1, 2],
                numericX: trace.numericX !== false
            })),
            shortened,
            warnings: []
        },
        displayTruncated: false,
        outputLimited: false
    };
}

function tableProjection(
    columns: Array<{ id?: string; name: string; precisionLimited?: boolean; numeric?: boolean }>,
    rows: Array<Record<string, unknown>>,
    options: { totalRows?: number; truncated?: boolean } = {}
): TableOutputProjection {
    return {
        kind: 'table',
        mime: 'application/vnd.dataresource+json',
        table: {
            kind: 'table',
            columns,
            rows,
            totalRows: options.totalRows ?? rows.length,
            previewRows: rows.length,
            truncated: options.truncated ?? false,
            warnings: []
        },
        displayTruncated: false,
        outputLimited: false
    };
}

const POINT_HINTS = {
    quantity: 'Signal',
    unit: 'V',
    coordinate: 'Time',
    coordinateUnit: 's',
    sampling: 'point' as const,
    normalization: '1',
    region: 'whole domain',
    state: 'steady',
    spectral: 'non-spectral' as const
};

describe('ReferenceSetup accessible markup and trust state', () => {
    it('renders both groups, evidence first, local file chooser, live region and no native title hints', () => {
        const { controller } = makeController();
        const html = renderSetup(controller);
        expect(html).toContain('class="nuke-reference-setup"');
        expect(html).toContain('data-trusted="true"');
        expect(html).toContain('Reference data');
        expect(html).toContain('Calculation');
        expect(html).toContain('Reference evidence');
        expect(html).toContain('Calculation evidence');
        expect(html.indexOf('nuke-reference-evidence-reference')).toBeLessThan(html.indexOf('Choose CSV'));
        expect(html).toContain('Local file on this device');
        expect(html.match(/type="file"/g)).toHaveLength(2);
        expect(html.match(/accept="\.csv,text\/csv"/g)).toHaveLength(2);
        expect(html).toContain('Choose CSV');
        expect(html).toContain('Allow leading # comment lines before the header');
        expect(html).toContain('Compare reference');
        expect(html).toContain('Clear reference');
        expect(html).toContain('aria-live="polite"');
        expect(html).toContain('role="status"');
        expect(html).toContain('Review selection');
        expect(html).toContain('Scientific meaning');
        expect(html).toContain('provenance');
        expect(html.toLowerCase()).toContain('confirm reference scientific metadata above');
        expect(html.toLowerCase()).toContain('confirm calculation scientific metadata above');
        expect(html).not.toContain(' title=');
        expect(html).not.toContain('<script');
        const compareButton = html.match(/<button[^>]*class="nuke-reference-primary-button"[^>]*>/)?.[0] ?? '';
        expect(compareButton).toContain('disabled=""');
        expect(html).toContain('for="nuke-reference-evidence-reference"');
        expect(html).toContain('id="nuke-reference-evidence-reference"');
        expect(html).toContain('for="nuke-reference-confirm-reference"');
        expect(html).toContain('id="nuke-reference-confirm-reference"');
    });

    it('shows a clear blocked state without file inputs when the workspace is untrusted', () => {
        const { controller } = makeController({ trusted: false });
        const html = renderSetup(controller);
        expect(html).toContain('data-trusted="false"');
        expect(html).toContain('Reference comparison needs a trusted workspace');
        expect(html).toContain('Trust this workspace to choose local CSV files');
        expect(html).toContain('Ordinary Results remains available outside Reference mode.');
        expect(html).not.toContain('type="file"');
        expect(html).not.toContain('Choose CSV');
    });

    it('hides the host note on Electron hosts', () => {
        const { controller } = makeController();
        const html = renderSetup(controller, { host: 'electron' });
        expect(html).not.toContain('Local file on this device');
        expect(html).toContain('Choose CSV');
    });

    it('keeps setup CSS scoped with a two-group container query for wide docks and one column for narrow docks', () => {
        const cssPath = path.join(__dirname, 'reference-setup.css');
        const css = fs.readFileSync(cssPath, 'utf8');
        expect(css).toContain('.nuke-reference-setup');
        expect(css).toContain('@container notebook-results (min-width: 480px)');
        expect(css).toContain('grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)');
        expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
        expect(css).toContain('overflow-wrap: anywhere');
        expect(css).toContain('forced-colors');
    });

    it('treats Escape and focus restoration helpers safely', () => {
        const event = { key: 'Escape', stopPropagation: vi.fn() };
        stopEscapePropagation(event);
        expect(event.stopPropagation).toHaveBeenCalledTimes(1);
        const other = { key: 'Enter', stopPropagation: vi.fn() };
        stopEscapePropagation(other);
        expect(other.stopPropagation).not.toHaveBeenCalled();
        const focus = vi.fn();
        expect(restoreFocusAfterPickerCancel({ focus })).toBe(true);
        expect(focus).toHaveBeenCalledTimes(1);
        expect(restoreFocusAfterPickerCancel(null)).toBe(false);
        const input = { value: '/tmp/file.csv' };
        resetFileInputAfterCapture(input);
        expect(input.value).toBe('');
    });
});

describe('ReferenceSetup accessible errors and hints', () => {
    it('shows inline field errors and keeps inputs visible after a failed compare', async () => {
        const { controller } = makeController();
        const failed = controller.apply();
        expect(failed.ok).toBe(false);
        const html = renderSetup(controller);
        expect(html).toContain('Choose reference evidence.');
        expect(html).toContain('Choose calculation evidence.');
        expect(html).toContain('Choose a local CSV reference file.');
        expect(html).toContain('aria-invalid="true"');
        expect(html).toContain('aria-describedby="nuke-reference-evidence-error-reference"');
        expect(html).toContain('id="nuke-reference-evidence-error-reference"');
        expect(html).toContain('type="file"');
        expect(html).toContain('Choose CSV');
        expect(html).toMatch(/aria-live="polite"[^>]*>[^<]*need attention/);
    });

    it('keeps per-side confirmation errors accessible and shows uncertainty type only when uncertainty is mapped', async () => {
        const { controller } = makeController();
        await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        await controller.chooseCsv('calculation', memoryFile('calculation.csv', SYNTHETIC_POINT_CALCULATION_CSV));
        controller.setEvidence('reference', 'synthetic');
        controller.setEvidence('calculation', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1 });
        controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 });
        controller.setMeaning('reference', { ...POINT_MEANING, uncertaintyMeaning: '' });
        controller.setMeaning('calculation', { ...POINT_MEANING, uncertaintyMeaning: '' });
        expect(renderSetup(controller)).not.toContain('Uncertainty type');
        controller.setMappingField('reference', 'u', 2);
        controller.apply();
        const withUncertainty = renderSetup(controller);
        expect(withUncertainty).toContain('Uncertainty type');
        expect(withUncertainty).toContain('Choose the uncertainty type: absolute standard uncertainty in y units.');
        expect(withUncertainty).toContain('aria-describedby="nuke-reference-meaning-error-reference-uncertaintyMeaning"');
        expect(withUncertainty).toContain('Confirm reference scientific metadata above');
        expect(withUncertainty).toContain('Confirm calculation scientific metadata above');
        expect(withUncertainty).toContain('Confirm the reference metadata before comparing.');
        expect(withUncertainty).toContain('Confirm the calculation metadata before comparing.');
        expect(withUncertainty).toContain('nuke-reference-error');
    });

    it('shows read failure and collision notes while keeping the previous selected file', async () => {
        const { controller } = makeController();
        await controller.chooseCsv('reference', memoryFile('shared.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        await controller.chooseCsv('calculation', memoryFile('shared.csv', SYNTHETIC_POINT_CALCULATION_CSV));
        let html = renderSetup(controller);
        expect(html).toContain('Same file name as the other side, with different contents (distinct digests).');
        expect(html).toContain('SHA-256 ');
        expect(html).toContain('reference_V');
        expect(html).toContain('4 data rows');
        const bad: LocalFileLike = {
            name: 'shared.csv',
            size: 5,
            arrayBuffer: async () => {
                throw new Error('denied');
            }
        };
        expect(await controller.chooseCsv('reference', bad)).toBe(false);
        html = renderSetup(controller);
        expect(html).toContain('The selected file could not be read. Choose the file again.');
        expect(html).toContain('The previous selection was kept.');
        expect(html).toContain('nuke-reference-error');
        expect(html).toContain('shared.csv');
    });
});

describe('ReferenceSetup calculation options, mapping, constraints and hints', () => {
    it('offers no calculation output fallback but still supports a local CSV calculation', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        const html = renderSetup(controller);
        expect(html).toContain('Local CSV file');
        expect(html).toContain('reference.csv');
        expect(html).toContain('calculation.csv');
        expect(html).toContain('x_s');
        expect(html).toContain('calc_V');
    });

    it('locks source constraints visibly, keeps hints editable and previews a single-chart output', async () => {
        const ref = outputRef();
        const resolver: ResolveCalculation = () => ({
            ok: true,
            value: {
                label: 'Live output',
                run: 'Run 3',
                x: [0, 1, 2, 3],
                y: [3, 1, -3, 8e-7],
                hints: { ...POINT_HINTS, quantity: 'Suggested quantity' },
                constraints: { quantity: 'Signal', unit: 'V', sampling: 'point' }
            }
        });
        const { controller } = makeController({ resolver });
        const option: ReferenceCalculationOption = {
            ref,
            label: 'Live output',
            kind: 'output',
            projection: chartProjection([{ name: 'Signal', type: 'scatter', x: [0, 1, 2, 3], y: [3, 1, -3, 8e-7] }])
        };
        expect(controller.selectCalculationRef(ref, { kind: 'single-chart' })).toBe(true);
        controller.setEvidence('calculation', 'synthetic');
        const html = renderSetup(controller, { calculationOptions: [option] });
        expect(html).toContain(`value="${calculationOptionKey(option)}"`);
        expect(html).toContain('Live output');
        expect(html).toContain('Single complete numeric series');
        expect(html).toContain('Captured output identity');
        expect(html).toContain('Run:');
        expect(html).toContain('Calculation series preview');
        expect(html).toContain('4 data rows');
        expect(html).toContain('Locked by source metadata');
        expect(html).toContain('readOnly=""');
        expect(html).toContain('Suggested from the selected output; editable suggestion only.');
        expect(html).toContain('value="Signal"');
        expect(html).not.toContain('nuke-reference-grid-calculation');
    });

    it('maps table columns by stable column IDs and exposes precision-limited labels', async () => {
        const ref = outputRef('payload-table');
        const resolver: ResolveCalculation = () => ({
            ok: true,
            value: {
                label: 'Flux table',
                run: 'Run 8',
                x: [0, 1],
                y: [10, 20],
                hints: POINT_HINTS
            }
        });
        const { controller } = makeController({ resolver });
        const projection = tableProjection(
            [
                { id: 'col-x', name: 'x' },
                { id: 'col-y', name: 'flux [W]' },
                { id: 'col-u', name: 'u [W]', precisionLimited: true }
            ],
            [
                { 'col-x': 0, 'col-y': 10, 'col-u': 0.5 },
                { 'col-x': 1, 'col-y': 20, 'col-u': 0.6 }
            ]
        );
        const option: ReferenceCalculationOption = {
            ref,
            label: 'Flux table',
            kind: 'output',
            projection
        };
        expect(controller.selectCalculationRef(ref, { kind: 'table', xId: 'col-x', yId: 'col-y' })).toBe(true);
        const html = renderSetup(controller, { calculationOptions: [option] });
        expect(html).toContain('id="nuke-reference-calc-table-x"');
        expect(html).toContain('aria-label="Calculation table x column"');
        expect(html).toContain('value="col-x"');
        expect(html).toContain('value="col-y"');
        expect(html).toContain('flux [W]');
        expect(html).toContain('u [W] · precision-limited');
        expect(html).toContain('Calculation series preview');
        expect(html).toContain('2 data rows');
    });

    it('refuses ambiguous multi-trace charts and shortened tables instead of auto-picking', () => {
        const multi: ReferenceCalculationOption = {
            ref: outputRef('payload-multi'),
            label: 'Ambiguous chart',
            kind: 'output',
            projection: chartProjection([
                { name: 'Trace A', type: 'scatter', x: [0, 1], y: [1, 2] },
                { name: 'Trace B', type: 'scatter', x: [0, 1], y: [3, 4] }
            ])
        };
        const multiDescription = describeCalculationOption(multi);
        expect(multiDescription.selectable).toBe(false);
        expect(multiDescription.reason).toContain('multiple traces');
        const shortenedTable: ReferenceCalculationOption = {
            ref: outputRef('payload-truncated'),
            label: 'Shortened table',
            kind: 'pin',
            projection: tableProjection(
                [
                    { id: 'x', name: 'x' },
                    { id: 'y', name: 'y' }
                ],
                [
                    { x: 0, y: 1 },
                    { x: 1, y: 2 }
                ],
                { totalRows: 201, truncated: true }
            )
        };
        const tableDescription = describeCalculationOption(shortenedTable);
        expect(tableDescription.selectable).toBe(false);
        expect(tableDescription.reason).toContain('shortened');
        const { controller } = makeController();
        const html = renderSetup(controller, { calculationOptions: [multi, shortenedTable] });
        expect(html).toContain('unavailable:');
        expect(html).toContain('multiple traces');
        expect(html).toContain('shortened');
        expect(html).toContain('disabled=""');
    });
});

describe('ReferenceSetup applied summary, divergence and revert', () => {
    it('collapses a clean applied setup to a readable pair summary and exposes Revert plus divergence copy', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        const applied = controller.apply();
        expect(applied.ok).toBe(true);
        if (!applied.ok) {
            return;
        }
        let html = renderSetup(controller);
        expect(html).toContain('Applied comparison');
        expect(html).toContain('Revision 1');
        expect(html).toContain('reference.csv');
        expect(html).toContain('calculation.csv');
        expect(html).toContain('Synthetic');
        expect(html).toContain('SHA-256 ');
        expect(html).toContain('Applied snapshot is frozen');
        expect(html).toContain('data-collapsed="true"');
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain('Edit setup');
        expect(html).not.toContain('Choose CSV');
        expect(html).toContain('Compare reference');
        expect(html).toContain('Clear reference');
        expect(html).toContain('Revert');
        expect(html).not.toContain('Selection changed. Compare reference to update.');

        controller.setMeaningField('reference', 'quantity', 'Changed quantity');
        html = renderSetup(controller);
        expect(html).toContain('data-diverged="true"');
        expect(html).toContain('data-collapsed="false"');
        expect(html).toContain('Selection changed. Compare reference to update.');
        expect((html.match(/Selection changed\. Compare reference to update\./g) ?? []).length).toBe(1);
        expect(html).toContain('Changed quantity');
        expect(html).toContain('Choose CSV');
        expect(html).toContain('Revert');
        expect(html).toContain('reference.csv');
        const revertButton = html.match(/<button[^>]*>\s*Revert\s*<\/button>/)?.[0] ?? '';
        expect(revertButton).not.toContain('disabled=""');

        expect(controller.revert()).toBe(true);
        html = renderSetup(controller);
        expect(html).toContain('data-diverged="false"');
        expect(html).not.toContain('Selection changed. Compare reference to update.');
        expect(html).toContain('data-collapsed="true"');
    });

    it('shows applied calculation provenance for a frozen pin and keeps labels when the pin is unpinned', async () => {
        const pins = new Map<string, { readonly y: readonly number[] }>([['pin-1', { y: [3, 1, -3, 8e-7] }]]);
        const resolver: ResolveCalculation = (ref) =>
            ref.kind === 'pin' && pins.has(ref.pinId)
                ? {
                      ok: true,
                      value: {
                          label: 'Frozen run',
                          run: 'Run 4',
                          x: [0, 1, 2, 3],
                          y: pins.get(ref.pinId)!.y,
                          hints: POINT_HINTS
                      }
                  }
                : {
                      ok: false,
                      issues: [{ code: 'pin-missing', message: 'The selected pin is no longer available. Choose another pin.' }],
                      omitted: 0
                  };
        const { controller } = makeController({ resolver });
        await controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        controller.setEvidence('reference', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMeaning('reference', POINT_MEANING);
        controller.confirm('reference', true);
        expect(controller.selectCalculationRef({ kind: 'pin', pinId: 'pin-1' }, { kind: 'single-chart' })).toBe(true);
        controller.setEvidence('calculation', 'synthetic');
        controller.confirm('calculation', true);
        expect(controller.apply().ok).toBe(true);
        const html = renderSetup(controller);
        expect(html).toContain('Frozen run');
        expect(html).toContain('Frozen pin');
        expect(html).toContain('run Run 4');
        pins.delete('pin-1');
        expect(controller.refreshAvailability()).toBe(false);
        const unpinned = renderSetup(controller);
        expect(unpinned).toContain('Applied comparison');
        expect(unpinned).toContain('Frozen run');
        expect(unpinned).toContain('Selection changed. Compare reference to update.');
    });
});

describe('B review fixes: inline shared validation and table mapping interaction', () => {
    it('shows shared metadata validation errors inline on an initial invalid draft without a failed Compare attempt', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        expect(controller.setMeaningField('reference', 'quantity', 'unknown')).toBe(true);
        expect(controller.setMeaningField('reference', 'particle', 'unknown')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        expect(controller.getSnapshot().canApply).toBe(false);
        const html = renderSetup(controller);
        expect(html).toContain('Replace the quantity placeholder with an explicit scientific declaration');
        expect(html).toContain('id="nuke-reference-meaning-error-reference-quantity"');
        expect(html).toMatch(/<input id="nuke-reference-reference-meaning-quantity"[^>]*aria-invalid="true"/);
        expect(html).toMatch(
            /<input id="nuke-reference-reference-meaning-quantity"[^>]*aria-describedby="nuke-reference-meaning-error-reference-quantity"/
        );
        expect(html).toContain('id="nuke-reference-meaning-error-reference-particle"');
        expect(html).toContain('aria-live="polite"');
    });

    it('shows spectra particle/score requirements and shared source validation errors inline', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        controller.setMeaningField('reference', 'quantity', 'Leakage spectrum');
        controller.setMeaningField('calculation', 'quantity', 'Leakage spectrum');
        controller.setMeaningField('reference', 'spectral', 'spectral');
        controller.setMeaningField('calculation', 'spectral', 'spectral');
        controller.confirm('reference', true);
        controller.confirm('calculation', true);
        let html = renderSetup(controller);
        expect(html).toContain('Spectral data requires an explicit particle');
        expect(html).toContain('Spectral data requires an explicit score');
        expect(html).toContain('id="nuke-reference-meaning-error-reference-particle"');
        expect(html).toMatch(/<input id="nuke-reference-reference-meaning-particle"[^>]*aria-invalid="true"/);
        expect(html).toMatch(
            /<input id="nuke-reference-reference-meaning-particle"[^>]*aria-describedby="nuke-reference-meaning-error-reference-particle"/
        );
        expect(html).toContain('id="nuke-reference-meaning-error-calculation-score"');

        const badSource = makeController({ nextId: () => 'bad\u0001source-id' });
        await badSource.controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        html = renderSetup(badSource.controller);
        expect(html).toContain('source identifier contains control or bidirectional override characters');
        expect(html).toContain('id="nuke-reference-source-error-reference"');
        expect(badSource.controller.getSnapshot().canApply).toBe(false);
    });

    it('maps A CSV, mapping and grid issue codes into inline buckets', async () => {
        const csvController = makeController();
        await csvController.controller.chooseCsv('reference', memoryFile('reference.csv', SYNTHETIC_POINT_REFERENCE_CSV));
        expect(await csvController.controller.chooseCsv('reference', memoryFile('bad.csv', new Uint8Array([0x78, 0x0a, 0xff, 0xfe])))).toBe(
            false
        );
        let html = renderSetup(csvController.controller);
        expect(html).toContain('The file is not valid UTF-8 text.');
        expect(html).toContain('id="nuke-reference-source-error-reference"');

        const mappingController = makeController({
            analysis: {
                mapSeries: (_parsed, _mapping, _source, _meaning, role) => ({
                    ok: false,
                    issues: [
                        {
                            code: 'mapping-index-invalid',
                            role,
                            message: 'Choose an integer column index in range for the x mapping.'
                        }
                    ],
                    omitted: 0
                })
            }
        });
        await prepareCsvPair(mappingController.controller);
        expect(mappingController.controller.apply().ok).toBe(false);
        html = renderSetup(mappingController.controller);
        expect(html).toContain('Choose an integer column index in range for the x mapping.');
        expect(html).toContain('id="nuke-reference-mapping-error-reference"');
        expect(html).toMatch(/<select id="nuke-reference-reference-column-x"[^>]*aria-invalid="true"/);
        expect(html).toMatch(
            /<select id="nuke-reference-reference-column-x"[^>]*aria-describedby="nuke-reference-mapping-error-reference"/
        );
    });

    it('maps A series and uncertainty issue codes into inline mapping errors', async () => {
        const { controller } = makeController({
            analysis: {
                validateSeries: (_series, role) => ({
                    ok: false,
                    issues: [
                        {
                            code: 'uncertainty-negative',
                            role,
                            message: 'Row 1: absolute standard uncertainty cannot be negative.'
                        },
                        {
                            code: 'series-values-length',
                            role,
                            message: 'The series has 3 values for 4 grid rows.'
                        }
                    ],
                    omitted: 0
                })
            }
        });
        await prepareCsvPair(controller);
        expect(controller.apply().ok).toBe(false);
        const html = renderSetup(controller);
        expect(html).toContain('Row 1: absolute standard uncertainty cannot be negative.');
        expect(html).toContain('The series has 3 values for 4 grid rows.');
        expect(html).toContain('id="nuke-reference-mapping-error-reference"');
        expect(html).toContain('id="nuke-reference-mapping-error-calculation"');
    });

    it('renders notebook table mapping errors inline with aria attributes and restores a rejected mapping', async () => {
        const ref = outputRef('table-grid-error');
        let fail = false;
        const resolver: ResolveCalculation = (_selected, mapping) => {
            if (fail) {
                return {
                    ok: false,
                    issues: [
                        {
                            code: 'grid-not-increasing',
                            role: 'calculation',
                            message: 'Row 2: x coordinates must be strictly increasing.'
                        }
                    ],
                    omitted: 0
                };
            }
            const tableMapping = mapping.kind === 'table' ? mapping : undefined;
            return {
                ok: true,
                value: {
                    label: 'Flux table',
                    run: 'Run 8',
                    x: [0, 1],
                    y: tableMapping?.yId === 'col-y2' ? [11, 21] : [10, 20],
                    ...(tableMapping?.uId === 'col-u' ? { u: [0.5, 0.6] } : {}),
                    hints: POINT_HINTS
                }
            };
        };
        const { controller } = makeController({ resolver });
        const option: ReferenceCalculationOption = {
            ref,
            label: 'Flux table',
            kind: 'output',
            projection: tableProjection(
                [
                    { id: 'col-x', name: 'x' },
                    { id: 'col-y', name: 'flux' },
                    { id: 'col-y2', name: 'flux variant' },
                    { id: 'col-u', name: 'u' }
                ],
                [
                    { 'col-x': 0, 'col-y': 10, 'col-y2': 11, 'col-u': 0.5 },
                    { 'col-x': 1, 'col-y': 20, 'col-y2': 21, 'col-u': 0.6 }
                ]
            )
        };
        expect(controller.selectCalculationRef(ref, { kind: 'table', xId: 'col-x', yId: 'col-y' })).toBe(true);
        fail = true;
        const rejected = applyCalculationTableMapping(controller, option, {
            x: 'col-x',
            y: 'col-y2',
            u: ''
        });
        expect(rejected.accepted).toBe(false);
        expect(rejected.mapping).toEqual({ x: 'col-x', y: 'col-y', u: '' });
        expect(controller.getState().draft.calculation.notebookMapping).toEqual({
            kind: 'table',
            xId: 'col-x',
            yId: 'col-y'
        });
        const html = renderSetup(controller, { calculationOptions: [option] });
        expect(html).toContain('Row 2: x coordinates must be strictly increasing.');
        expect(html).toContain('id="nuke-reference-calc-mapping-error"');
        expect(html).toMatch(
            /<select id="nuke-reference-calc-table-x"[^>]*aria-invalid="true"[^>]*aria-describedby="nuke-reference-calc-mapping-error"/
        );
        expect(html).toContain('value="col-y"');
    });

    it('forwards table column changes including optional u to the controller and updates the applied draft', async () => {
        const ref = outputRef('table-interaction');
        const resolver: ResolveCalculation = (_selected, mapping) => {
            if (mapping.kind !== 'table') {
                return {
                    ok: false,
                    issues: [{ code: 'mapping-invalid', role: 'calculation', message: 'A table mapping is required.' }],
                    omitted: 0
                };
            }
            if (mapping.yId === 'col-bad') {
                return {
                    ok: false,
                    issues: [
                        {
                            code: 'precision-limited',
                            role: 'calculation',
                            message: 'Column "bad" contains rounded values and cannot be compared.'
                        }
                    ],
                    omitted: 0
                };
            }
            const y = mapping.yId === 'col-y2' ? [11, 21] : [10, 20];
            const u = mapping.uId === 'col-u' ? [0.5, 0.6] : undefined;
            return {
                ok: true,
                value: {
                    label: 'Flux table',
                    run: 'Run 8',
                    x: [0, 1],
                    y,
                    ...(u ? { u } : {}),
                    hints: POINT_HINTS
                }
            };
        };
        const { controller } = makeController({ resolver });
        const twoRowReference = 'x_s,reference_V,u_V\n0,2,0.2\n1,0,0.1\n';
        expect(await controller.chooseCsv('reference', memoryFile('reference.csv', twoRowReference))).toBe(true);
        controller.setEvidence('reference', 'synthetic');
        controller.setMapping('reference', { kind: 'points', x: 0, y: 1, u: 2 });
        controller.setMeaning('reference', POINT_MEANING);
        controller.confirm('reference', true);
        const option: ReferenceCalculationOption = {
            ref,
            label: 'Flux table',
            kind: 'output',
            projection: tableProjection(
                [
                    { id: 'col-x', name: 'x' },
                    { id: 'col-y', name: 'flux' },
                    { id: 'col-y2', name: 'flux variant' },
                    { id: 'col-bad', name: 'bad', precisionLimited: true },
                    { id: 'col-u', name: 'u' }
                ],
                [
                    { 'col-x': 0, 'col-y': 10, 'col-y2': 11, 'col-bad': 1, 'col-u': 0.5 },
                    { 'col-x': 1, 'col-y': 20, 'col-y2': 21, 'col-bad': 2, 'col-u': 0.6 }
                ]
            )
        };

        const initial = applyCalculationTableMapping(controller, option, { x: 'col-x', y: 'col-y', u: '' });
        expect(initial.accepted).toBe(true);
        expect(controller.getState().draft.calculation.notebookMapping).toEqual({
            kind: 'table',
            xId: 'col-x',
            yId: 'col-y'
        });
        expect(controller.getSnapshot().calculationPreview?.y).toEqual([10, 20]);
        expect(controller.getSnapshot().calculationPreview?.u).toBeUndefined();
        controller.setEvidence('calculation', 'synthetic');
        controller.confirm('calculation', true);
        const firstApplied = controller.apply();
        expect(firstApplied.ok).toBe(true);
        if (!firstApplied.ok) {
            return;
        }
        expect(firstApplied.applied.calculation.values).toEqual([10, 20]);
        expect(firstApplied.applied.calculation.absoluteStandardUncertainty).toBeUndefined();

        const withUncertainty = applyCalculationTableMapping(controller, option, {
            x: 'col-x',
            y: 'col-y',
            u: 'col-u'
        });
        expect(withUncertainty.accepted).toBe(true);
        expect(controller.getState().draft.calculation.notebookMapping).toEqual({
            kind: 'table',
            xId: 'col-x',
            yId: 'col-y',
            uId: 'col-u'
        });
        expect(controller.getSnapshot().calculationPreview?.u).toEqual([0.5, 0.6]);
        expect(
            controller
                .getSnapshot()
                .validationIssues.some((entry) => entry.role === 'calculation' && entry.code === 'uncertainty-meaning-required')
        ).toBe(true);
        expect(controller.getSnapshot().diverged).toBe(true);
        expect(controller.getState().applied).toBe(firstApplied.applied);
        controller.setMeaningField('calculation', 'uncertaintyMeaning', 'absolute-standard');
        controller.confirm('calculation', true);
        const secondApplied = controller.apply();
        expect(secondApplied.ok).toBe(true);
        if (!secondApplied.ok) {
            return;
        }
        expect(secondApplied.applied.revision).toBe(2);
        expect(secondApplied.applied.calculation.absoluteStandardUncertainty).toEqual([0.5, 0.6]);

        const changedY = applyCalculationTableMapping(controller, option, { x: 'col-x', y: 'col-y2', u: '' });
        expect(changedY.accepted).toBe(true);
        expect(controller.getState().draft.calculation.notebookMapping).toEqual({
            kind: 'table',
            xId: 'col-x',
            yId: 'col-y2'
        });
        expect(controller.getSnapshot().calculationPreview?.y).toEqual([11, 21]);
        expect(controller.getSnapshot().calculationPreview?.u).toBeUndefined();
        expect(controller.getSnapshot().diverged).toBe(true);
        expect(controller.getState().applied).toBe(secondApplied.applied);

        const rejected = applyCalculationTableMapping(controller, option, { x: 'col-x', y: 'col-bad', u: '' });
        expect(rejected.accepted).toBe(false);
        expect(rejected.mapping).toEqual({ x: 'col-x', y: 'col-y2', u: '' });
        expect(controller.getState().draft.calculation.notebookMapping).toEqual({
            kind: 'table',
            xId: 'col-x',
            yId: 'col-y2'
        });
        expect(controller.getSnapshot().calculationPreview?.y).toEqual([11, 21]);
        expect(controller.getState().issues.some((entry) => entry.code === 'precision-limited')).toBe(true);

        const incomplete = applyCalculationTableMapping(controller, option, { x: 'col-x', y: '', u: '' });
        expect(incomplete.accepted).toBe(false);
        expect(incomplete.mapping).toEqual({ x: 'col-x', y: '', u: '' });
        expect(controller.getState().draft.calculation.source.kind).toBe('');
        expect(controller.getSnapshot().calculationPreview).toBeUndefined();
        expect(controller.getState().applied).toBe(secondApplied.applied);
    });
});

describe('B review follow-up: CSV value issues, resolver codes and control deduplication', () => {
    it('renders A value-format and value-unsafe-integer failures inline beside mapping fields with aria attributes', async () => {
        const runCase = async (badValue: string, expectedIssueCode: string, expectedMessage: string): Promise<void> => {
            const { controller } = makeController();
            expect(await controller.chooseCsv('reference', memoryFile('reference.csv', `x_s,reference_V\n0,${badValue}\n1,2\n`))).toBe(
                true
            );
            expect(await controller.chooseCsv('calculation', memoryFile('calculation.csv', 'x_s,calc_V\n0,3\n1,4\n'))).toBe(true);
            controller.setEvidence('reference', 'synthetic');
            controller.setEvidence('calculation', 'synthetic');
            controller.setMapping('reference', { kind: 'points', x: 0, y: 1 });
            controller.setMapping('calculation', { kind: 'points', x: 0, y: 1 });
            controller.setMeaning('reference', { ...POINT_MEANING, uncertaintyMeaning: '' });
            controller.setMeaning('calculation', { ...POINT_MEANING, uncertaintyMeaning: '' });
            controller.confirm('reference', true);
            controller.confirm('calculation', true);
            const applied = controller.apply();
            expect(applied.ok).toBe(false);
            if (!applied.ok) {
                expect(applied.issues.some((entry) => entry.role === 'reference' && entry.code === expectedIssueCode)).toBe(true);
            }
            const html = renderSetup(controller);
            expect(html).toContain(expectedMessage);
            expect(html).toContain('id="nuke-reference-mapping-error-reference"');
            expect(html).toMatch(/<select id="nuke-reference-reference-column-x"[^>]*aria-invalid="true"/);
            expect(html).toMatch(
                /<select id="nuke-reference-reference-column-x"[^>]*aria-describedby="nuke-reference-mapping-error-reference"/
            );
            expect(html).not.toContain('id="nuke-reference-side-errors-reference"');
        };
        await runCase('NaN', 'value-format', 'enter a plain decimal or scientific number');
        await runCase('9007199254740993', 'value-unsafe-integer', 'exact JavaScript safe integer range');
    });

    it('classifies resolver mapping and source failure codes into inline errors', () => {
        const renderResolverFailure = (code: string): string => {
            const ref = outputRef(`resolver-${code}`);
            let activeFailure: string | undefined;
            const resolver: ResolveCalculation = () => {
                if (activeFailure) {
                    return {
                        ok: false,
                        issues: [
                            {
                                code: activeFailure,
                                role: 'calculation',
                                message: `Resolver failure ${activeFailure} message.`
                            }
                        ],
                        omitted: 0
                    };
                }
                return {
                    ok: true,
                    value: {
                        label: 'Flux table',
                        run: 'Run 8',
                        x: [0, 1],
                        y: [10, 20],
                        hints: POINT_HINTS
                    }
                };
            };
            const { controller } = makeController({ resolver });
            const option: ReferenceCalculationOption = {
                ref,
                label: 'Flux table',
                kind: 'output',
                projection: tableProjection(
                    [
                        { id: 'col-x', name: 'x' },
                        { id: 'col-y', name: 'flux' },
                        { id: 'col-y2', name: 'flux variant' }
                    ],
                    [
                        { 'col-x': 0, 'col-y': 10, 'col-y2': 11 },
                        { 'col-x': 1, 'col-y': 20, 'col-y2': 21 }
                    ]
                )
            };
            expect(controller.selectCalculationRef(ref, { kind: 'table', xId: 'col-x', yId: 'col-y' })).toBe(true);
            activeFailure = code;
            const update = applyCalculationTableMapping(controller, option, { x: 'col-x', y: 'col-y2', u: '' });
            expect(update.accepted).toBe(false);
            expect(update.mapping).toEqual({ x: 'col-x', y: 'col-y', u: '' });
            return renderSetup(controller, { calculationOptions: [option] });
        };
        for (const code of ['precision-limited', 'non-numeric-column', 'missing-column']) {
            const html = renderResolverFailure(code);
            expect(html).toContain(`Resolver failure ${code} message.`);
            expect(html).toContain('id="nuke-reference-calc-mapping-error"');
            expect(html).toMatch(/<select id="nuke-reference-calc-table-x"[^>]*aria-invalid="true"/);
            expect(html).toMatch(/<select id="nuke-reference-calc-table-x"[^>]*aria-describedby="nuke-reference-calc-mapping-error"/);
            expect(html).not.toContain('id="nuke-reference-side-errors-calculation"');
        }
        for (const code of [
            'truncated-table',
            'unsafe-integer',
            'notebook-not-selected',
            'ambiguous-traces',
            'incomplete-chart',
            'unsupported-projection',
            'unsupported-plotly'
        ]) {
            const html = renderResolverFailure(code);
            expect(html).toContain(`Resolver failure ${code} message.`);
            expect(html).toContain('id="nuke-reference-calc-source-error"');
            expect(html).not.toContain('id="nuke-reference-side-errors-calculation"');
        }
    });

    it('deduplicates local and shared control-character meaning errors to one inline message', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        controller.setMeaningField('reference', 'unit', 'V\u202e');
        controller.confirm('reference', true);
        const issues = controller
            .getSnapshot()
            .validationIssues.filter((entry) => entry.role === 'reference' && /control characters/i.test(entry.message));
        expect(issues.some((entry) => entry.code === 'meaning-invalid-unit')).toBe(true);
        expect(issues.some((entry) => entry.code === 'meaning-unit-invalid')).toBe(true);
        const html = renderSetup(controller);
        const inlineUnitError =
            /<p class="nuke-reference-error" id="nuke-reference-meaning-error-reference-unit">([^<]*)<\/p>/.exec(html)?.[1] ?? '';
        expect(inlineUnitError).toBe('Remove control characters or direction overrides from the unit field.');
        expect(html).not.toContain('>Remove control characters or direction overrides.<');
        expect(html.match(/Remove control characters or direction overrides/g) ?? []).toHaveLength(2);
        expect(html).toContain('id="nuke-reference-meaning-error-reference-unit"');
        expect(html).toMatch(/<input id="nuke-reference-reference-meaning-unit"[^>]*aria-invalid="true"/);
        expect(html).toMatch(
            /<input id="nuke-reference-reference-meaning-unit"[^>]*aria-describedby="nuke-reference-meaning-error-reference-unit"/
        );
    });
});

describe('B review fixes: collision wording when digests are unavailable', () => {
    it('does not claim matching digests when either CSV digest is unavailable', async () => {
        const { controller } = makeController();
        const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        try {
            Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
            expect(await controller.chooseCsv('reference', memoryFile('shared.csv', SYNTHETIC_POINT_REFERENCE_CSV))).toBe(true);
        } finally {
            if (original) {
                Object.defineProperty(globalThis, 'crypto', original);
            } else {
                delete (globalThis as { crypto?: unknown }).crypto;
            }
        }
        expect(await controller.chooseCsv('calculation', memoryFile('shared.csv', SYNTHETIC_POINT_CALCULATION_CSV))).toBe(true);
        const html = renderSetup(controller);
        expect(html).toContain('Same file name as the other side; digest comparison is unavailable or incomplete.');
        expect(html).not.toContain('Same file name and digest as the other side.');
        expect(html).not.toContain('with different contents (distinct digests)');
    });
});

describe('Scientific reference setup fixes: data type, uncertainty type and grid compatibility', () => {
    it('renders data type and uncertainty type selects with supported options and summary labels', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        const html = renderSetup(controller);
        expect(html).toContain('<label for="nuke-reference-reference-meaning-spectral">Data type</label>');
        expect(html).toContain('<label for="nuke-reference-calculation-meaning-spectral">Data type</label>');
        expect(html).toMatch(/<select id="nuke-reference-reference-meaning-spectral"[^>]*>/);
        expect(html).toContain('<option value="">Choose data type</option>');
        expect(html).toContain('<option value="non-spectral" selected="">Non-spectral</option>');
        expect(html).toContain('<option value="spectral">Spectral (particle and score required)</option>');
        expect(html).toContain('Spectral data requires explicit particle and score declarations.');
        expect(html).toMatch(/<select id="nuke-reference-reference-meaning-uncertaintyMeaning"[^>]*>/);
        expect(html).toContain('<label for="nuke-reference-reference-meaning-uncertaintyMeaning">Uncertainty type</label>');
        expect(html).toContain('<option value="">Choose uncertainty type</option>');
        expect(html).toContain('<option value="absolute-standard" selected="">Absolute standard uncertainty in y units</option>');
        expect(html).toContain('Only absolute standard uncertainty in y units is supported');
        expect(html).toContain('relative, percent or interval data require correction outside the tool.');
        expect(html).not.toContain('id="nuke-reference-calculation-meaning-uncertaintyMeaning"');
        expect(html).not.toMatch(/<option[^>]*value="[^"]*(?:relative|percent|interval)/i);
        expect(html).not.toMatch(/<input[^>]*id="nuke-reference-(?:reference|calculation)-meaning-(?:spectral|uncertaintyMeaning)"/);
        expect(html).toContain('Data type: Non-spectral');
        expect(html).toContain('Uncertainty type: Absolute standard uncertainty in y units');
    });

    it('disables Compare reference and shows accessible inline grid/sampling incompatibility', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        controller.setMeaning('reference', { ...POINT_MEANING, sampling: 'bin-integral' });
        controller.setMeaning('calculation', { ...POINT_MEANING, uncertaintyMeaning: '', sampling: 'bin-integral' });
        controller.confirm('reference', true);
        controller.confirm('calculation', true);
        expect(controller.getSnapshot().canApply).toBe(false);
        expect(controller.apply().ok).toBe(false);
        const html = renderSetup(controller);
        expect(html).toContain('Sampling bin-integral is not compatible with a points grid');
        expect(html).toContain('Choose a bins grid or a compatible sampling rule.');
        expect(html).toContain('id="nuke-reference-mapping-error-reference"');
        expect(html).toContain('id="nuke-reference-meaning-error-reference-sampling"');
        expect(html).toMatch(/<select id="nuke-reference-grid-reference"[^>]*aria-invalid="true"/);
        expect(html).toMatch(/<select id="nuke-reference-grid-reference"[^>]*aria-describedby="nuke-reference-mapping-error-reference"/);
        expect(html).toMatch(/<select id="nuke-reference-reference-meaning-sampling"[^>]*aria-invalid="true"/);
        expect(html).toMatch(
            /<select id="nuke-reference-reference-meaning-sampling"[^>]*aria-describedby="nuke-reference-meaning-error-reference-sampling"/
        );
        expect(html).toMatch(/<button[^>]*class="nuke-reference-primary-button"[^>]*disabled=""/);
    });

    it('shows unsupported uncertainty types inline without exposing arbitrary free text', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        expect(controller.setMeaningField('reference', 'uncertaintyMeaning', 'relative-percent')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        expect(controller.getSnapshot().canApply).toBe(false);
        const html = renderSetup(controller);
        expect(html).toContain('id="nuke-reference-meaning-error-reference-uncertaintyMeaning"');
        expect(html).toContain('Only absolute standard uncertainty in y units is supported');
        expect(html).toContain('relative, percent, interval or prose descriptions require correction outside the tool.');
        expect(html).toMatch(/<select id="nuke-reference-reference-meaning-uncertaintyMeaning"[^>]*aria-invalid="true"/);
        expect(html).toMatch(/<select id="nuke-reference-reference-meaning-uncertaintyMeaning"[^>]*aria-describedby=/);
        expect(html).toContain('aria-describedby="nuke-reference-meaning-error-reference-uncertaintyMeaning"');
        expect(html).toContain('<option value="" selected="">Choose uncertainty type</option>');
        expect(html).not.toContain('value="relative-percent"');
        expect(html).not.toMatch(/<input[^>]*id="nuke-reference-reference-meaning-uncertaintyMeaning"/);
    });

    it('requires explicit spectral declarations and allows non-spectral heat flux without particle or score', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        expect(controller.setMeaningField('reference', 'spectral', '')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        let html = renderSetup(controller);
        expect(html).toContain('Choose the data type: non-spectral or spectral.');
        expect(html).toContain('id="nuke-reference-meaning-error-reference-spectral"');
        expect(html).toMatch(/<select id="nuke-reference-reference-meaning-spectral"[^>]*aria-invalid="true"/);
        expect(html).toMatch(
            /<select id="nuke-reference-reference-meaning-spectral"[^>]*aria-describedby="nuke-reference-meaning-error-reference-spectral"/
        );

        expect(controller.setMeaningField('reference', 'spectral', 'spectral')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        html = renderSetup(controller);
        expect(html).toContain('Spectral data requires an explicit particle');
        expect(html).toContain('Spectral data requires an explicit score');
        expect(html).toContain('id="nuke-reference-meaning-error-reference-particle"');
        expect(html).toContain('id="nuke-reference-meaning-error-reference-score"');

        expect(controller.setMeaningField('reference', 'spectral', 'non-spectral')).toBe(true);
        expect(controller.setMeaningField('reference', 'quantity', 'Heat flux')).toBe(true);
        expect(controller.setMeaningField('calculation', 'quantity', 'Heat flux')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        expect(controller.confirm('calculation', true)).toBe(true);
        expect(controller.getSnapshot().validationIssues).toEqual([]);
        expect(controller.getSnapshot().canApply).toBe(true);
        html = renderSetup(controller);
        expect(html).not.toContain('Spectral data requires an explicit particle');
        expect(html).not.toContain('Spectral data requires an explicit score');
        expect(html).toContain('Data type: Non-spectral');
    });

    it('locks supported spectral and uncertainty constraints and ignores unsupported hints', () => {
        const constrainedRef = outputRef('enum-constraints');
        const constrainedResolver: ResolveCalculation = () => ({
            ok: true,
            value: {
                label: 'Constrained output',
                run: 'Run 5',
                x: [0, 1],
                y: [1, 2],
                u: [0.1, 0.2],
                hints: {
                    ...POINT_HINTS,
                    spectral: 'mystery' as unknown as Meaning['spectral'],
                    uncertaintyMeaning: 'relative-percent' as unknown as Meaning['uncertaintyMeaning']
                },
                constraints: {
                    quantity: 'Signal',
                    spectral: 'non-spectral',
                    uncertaintyMeaning: 'absolute-standard'
                }
            }
        });
        const constrained = makeController({ resolver: constrainedResolver });
        expect(constrained.controller.selectCalculationRef(constrainedRef, { kind: 'single-chart' })).toBe(true);
        const constrainedOption: ReferenceCalculationOption = {
            ref: constrainedRef,
            label: 'Constrained output',
            kind: 'output',
            projection: chartProjection([{ name: 'Signal', type: 'scatter', x: [0, 1], y: [1, 2] }])
        };
        const constrainedHtml = renderSetup(constrained.controller, { calculationOptions: [constrainedOption] });
        expect(constrainedHtml).toMatch(/<select id="nuke-reference-calculation-meaning-spectral"[^>]*disabled=""/);
        expect(constrainedHtml).toContain('<option value="non-spectral" selected="">Non-spectral</option>');
        expect(constrainedHtml).toContain('id="nuke-reference-calculation-meaning-spectral-lock"');
        expect(constrainedHtml).toMatch(/<select id="nuke-reference-calculation-meaning-uncertaintyMeaning"[^>]*disabled=""/);
        expect(constrainedHtml).toContain(
            '<option value="absolute-standard" selected="">Absolute standard uncertainty in y units</option>'
        );
        expect(constrainedHtml).toContain('id="nuke-reference-calculation-meaning-uncertaintyMeaning-lock"');
        expect(constrainedHtml).toContain('Locked by source metadata');
        expect(constrainedHtml).not.toContain('value="mystery"');
        expect(constrainedHtml).not.toContain('value="relative-percent"');

        const hintedRef = outputRef('invalid-hints');
        const hintedResolver: ResolveCalculation = () => ({
            ok: true,
            value: {
                label: 'Hinted output',
                run: 'Run 6',
                x: [0, 1],
                y: [1, 2],
                u: [0.1, 0.2],
                hints: {
                    ...POINT_HINTS,
                    spectral: 'mystery' as unknown as Meaning['spectral'],
                    uncertaintyMeaning: 'relative-percent' as unknown as Meaning['uncertaintyMeaning']
                }
            }
        });
        const hinted = makeController({ resolver: hintedResolver });
        expect(hinted.controller.selectCalculationRef(hintedRef, { kind: 'single-chart' })).toBe(true);
        const hintedOption: ReferenceCalculationOption = {
            ref: hintedRef,
            label: 'Hinted output',
            kind: 'output',
            projection: chartProjection([{ name: 'Signal', type: 'scatter', x: [0, 1], y: [1, 2] }])
        };
        const hintedHtml = renderSetup(hinted.controller, { calculationOptions: [hintedOption] });
        expect(hintedHtml).toContain('<option value="" selected="">Choose data type</option>');
        expect(hintedHtml).toContain('<option value="" selected="">Choose uncertainty type</option>');
        expect(hintedHtml).not.toContain('value="mystery"');
        expect(hintedHtml).not.toContain('value="relative-percent"');
        expect(hintedHtml).not.toContain('Locked by source metadata');
    });

    it('deduplicates local and shared control-character meaning errors for spectral and uncertainty fields', async () => {
        const { controller } = makeController();
        await prepareCsvPair(controller);
        expect(controller.setMeaningField('reference', 'spectral', 'spectral\u202e')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        let issues = controller
            .getSnapshot()
            .validationIssues.filter((entry) => entry.role === 'reference' && /control characters/i.test(entry.message));
        expect(issues.some((entry) => entry.code === 'meaning-invalid-spectral')).toBe(true);
        expect(issues.some((entry) => entry.code === 'meaning-spectral-invalid')).toBe(true);
        let html = renderSetup(controller);
        const spectralInline =
            /<p class="nuke-reference-error" id="nuke-reference-meaning-error-reference-spectral">([^<]*)<\/p>/.exec(html)?.[1] ?? '';
        expect(spectralInline).toContain('Remove control characters or direction overrides from the spectral declaration');
        expect(html).not.toContain('>Remove control characters or direction overrides.<');
        expect(html.match(/Remove control characters or direction overrides/g) ?? []).toHaveLength(2);

        expect(controller.setMeaningField('reference', 'spectral', 'non-spectral')).toBe(true);
        expect(controller.setMeaningField('reference', 'uncertaintyMeaning', 'absolute-standard\u202e')).toBe(true);
        expect(controller.confirm('reference', true)).toBe(true);
        issues = controller
            .getSnapshot()
            .validationIssues.filter((entry) => entry.role === 'reference' && /control characters/i.test(entry.message));
        expect(issues.some((entry) => entry.code === 'meaning-invalid-uncertaintyMeaning')).toBe(true);
        expect(issues.some((entry) => entry.code === 'meaning-uncertainty-meaning-invalid')).toBe(true);
        html = renderSetup(controller);
        const uncertaintyInline =
            /<p class="nuke-reference-error" id="nuke-reference-meaning-error-reference-uncertaintyMeaning">([^<]*)<\/p>/.exec(html)?.[1] ??
            '';
        expect(uncertaintyInline).toContain('Only absolute standard uncertainty in y units is supported');
        expect(uncertaintyInline).toContain('Remove control characters or direction overrides.');
        expect(html).not.toContain('>Remove control characters or direction overrides.<');
        expect(html.match(/Remove control characters or direction overrides/g) ?? []).toHaveLength(2);
    });
});
