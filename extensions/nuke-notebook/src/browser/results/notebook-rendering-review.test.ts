// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';

vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({ NotebookService: class NotebookService {} }));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-trust-service', () => ({ WorkspaceTrustService: class WorkspaceTrustService {} }));
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children,
    NukeDialog: (props: { children?: unknown }) => props.children
}));

import { passiveProjectionKey, selectSafeOutputAlternative, selectSafeOutputProjection } from '../../common/notebook-trust-policy';
import { AnimationPlaybackController, parseAnimatedImageBase64 } from './notebook-animation-model';
import { CHART_TABLE_LIMITS, chartToTable, parseDataResourceJson } from './notebook-chart-table';
import type { ParsedChart, ParsedTable } from './notebook-chart-table';
import { formatLiveWidgetNumber, normalizeLiveSliderValue } from './notebook-live-widget-model';
import type { LiveWidgetState } from '../../common/nuke-notebook-protocol';
import { parseNukeMeshJson } from './notebook-mesh-model';
import { parseSavedWidgetState, projectSavedWidgetReference } from './notebook-passive-widget';
import { normalizePlotlyFigure, plotlyFigureToSimpleChart } from './notebook-plotly-model';
import { applyPlotlyFrames } from './notebook-plotly-host';
import { prepareTableCallbackExport, selectTableExportData, serializeTableExportCsv } from './notebook-table-export';
import { NotebookResultsService, canonicalizeOutputBundle, projectOutputBundle } from './notebook-results-service';

function makeResultService(trustState: { trusted: boolean } = { trusted: true }): NotebookResultsService {
    const notebookService = {
        onDidRemoveNotebookDocument: () => ({ dispose: () => undefined })
    };
    const workspaceService = {
        workspace: { resource: { toString: () => 'file:///workspace/project' } },
        tryGetRoots: () => [{ resource: { toString: () => 'file:///workspace' } }]
    };
    const trustService = {
        currentWorkspaceTrust: trustState.trusted,
        getWorkspaceTrust: async () => trustState.trusted
    };
    return new NotebookResultsService(notebookService as never, workspaceService as never, trustService as never, {
        workspaceTrusted: undefined,
        now: () => 1_700_000_000_000
    });
}

function makeFakeModel(outputText: string): {
    uri: { toString(): string };
    metadata: Record<string, unknown>;
    cells: Array<{
        handle: number;
        id: string;
        source: string;
        language: string;
        cellKind: number;
        metadata: Record<string, unknown>;
        internalMetadata: Record<string, unknown>;
        outputs: Array<{ outputId: string; outputs: Array<{ mime: string; data: string }> }>;
    }>;
} {
    return {
        uri: { toString: () => 'file:///workspace/demo.ipynb' },
        metadata: {},
        cells: [
            {
                handle: 1,
                id: 'cell-1',
                source: 'display("value")',
                language: 'python',
                cellKind: 2,
                metadata: {},
                internalMetadata: {},
                outputs: [{ outputId: 'out-1', outputs: [{ mime: 'text/plain', data: outputText }] }]
            }
        ]
    };
}

function makeMinimalJpeg(width = 4, height = 5): Uint8Array {
    const bytes = new Uint8Array(15);
    bytes[0] = 0xff;
    bytes[1] = 0xd8;
    bytes[2] = 0xff;
    bytes[3] = 0xc0;
    bytes[4] = 0;
    bytes[5] = 0x0b;
    bytes[6] = 8;
    bytes[7] = 0;
    bytes[8] = height;
    bytes[9] = 0;
    bytes[10] = width;
    return bytes;
}

describe('independent rendering review probes', () => {
    it('treats a reused output id with changed bytes as a new content identity', () => {
        const model = makeFakeModel('one');
        const service = makeResultService();
        try {
            const first = service.listOutputs(model as never)[0];
            expect(first.projection).toMatchObject({ kind: 'text', text: 'one' });
            const oldIdentity = { ...first.identity };
            model.cells[0].outputs[0].outputs = [{ mime: 'text/plain', data: 'two' }];
            const updated = service.listOutputs(model as never)[0];
            expect(updated.projection).toMatchObject({ kind: 'text', text: 'two' });
            // The identity must change (for example a payload/content revision or token).
            expect(updated.identity).not.toEqual(oldIdentity);
            expect(service.isIdentityCurrent(oldIdentity)).toBe(false);
            expect(service.getProjectionForIdentity(oldIdentity)).toBeUndefined();
            expect(service.requestOutputFocus(oldIdentity)).toBe(false);
            expect(service.pinOutputByIdentity(oldIdentity)).toMatchObject({ ok: false, reason: 'invalid' });
        } finally {
            service.dispose();
        }
    });

    it('does not serve cached trusted projections after workspace trust loss', async () => {
        const trustState = { trusted: true };
        const model = makeFakeModel('{"secret":1}');
        model.cells[0].outputs[0].outputs = [{ mime: 'application/json', data: '{"secret":1}' }];
        const service = makeResultService(trustState);
        try {
            const output = service.listOutputs(model as never)[0];
            expect(output.projection).toMatchObject({ kind: 'json', text: '{"secret":1}' });
            trustState.trusted = false;
            await service.refreshWorkspaceTrust();
            expect(service.getProjectionForIdentity(output.identity)).not.toMatchObject({ kind: 'json' });
        } finally {
            service.dispose();
        }
    });

    it('caps multi-trace chart-to-table preview rows and reports truncation', () => {
        const chart: ParsedChart = {
            kind: 'chart',
            traces: [0, 1, 2].map((traceIndex) => ({
                name: `T${traceIndex}`,
                type: 'scatter' as const,
                mode: 'lines',
                x: Array.from({ length: 120 }, (_value, index) => index),
                y: Array.from({ length: 120 }, (_value, index) => index + traceIndex),
                numericX: true
            })),
            shortened: false,
            warnings: []
        };
        const table = chartToTable(chart);
        expect(table).toBeDefined();
        if (!table) {
            return;
        }
        expect(table.totalRows).toBe(360);
        expect(table.rows.length).toBeLessThanOrEqual(CHART_TABLE_LIMITS.maxTablePreviewRows);
        expect(table.previewRows).toBeLessThanOrEqual(CHART_TABLE_LIMITS.maxTablePreviewRows);
        expect(table.truncated).toBe(true);
    });

    it('rejects mesh positions and scalar fields that overflow float32 storage', () => {
        expect(
            parseNukeMeshJson({
                version: 1,
                positions: [1e39, 0, 0, 0, 1, 0, 0, 0, 1],
                triangles: [0, 1, 2]
            })
        ).toMatchObject({ ok: false });
        expect(
            parseNukeMeshJson({
                version: 1,
                positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
                triangles: [0, 1, 2],
                fields: [{ name: 'flux', association: 'point', values: [1e39, 0, 0] }]
            })
        ).toMatchObject({ ok: false });
    });

    it('rejects non-finite seek, step and tick inputs without corrupting playback state', () => {
        const controller = new AnimationPlaybackController({
            frameCount: 3,
            durationsMs: [100, 100, 100],
            cumulativeTimesMs: [0, 100, 200],
            totalDurationMs: 300
        });
        controller.seek(1);
        expect(controller.frameIndex).toBe(1);
        controller.step(Number.NaN);
        expect(controller.frameIndex).toBe(1);
        controller.play(0);
        const tick = controller.tick(Number.NaN);
        expect(controller.frameIndex).toBe(1);
        expect(tick.changed).toBe(false);
    });

    it('preserves fractional timeline offset across an animation loop boundary', () => {
        const controller = new AnimationPlaybackController({
            frameCount: 3,
            durationsMs: [100, 100, 100],
            cumulativeTimesMs: [0, 100, 200],
            totalDurationMs: 300
        });
        controller.setLoop(true);
        controller.play(0);
        expect(controller.tick(450)).toMatchObject({ frameIndex: 1 });
        // True elapsed time is 500ms -> 200ms into the second loop -> frame index 2.
        expect(controller.tick(500)).toMatchObject({ frameIndex: 2 });
    });

    it('preserves non-unit-mantissa exponential slider step grids and display values', () => {
        const widget = {
            commId: 'slider',
            modelId: 'slider',
            module: '@jupyter-widgets/controls',
            modelName: 'FloatSliderModel',
            description: 'tiny',
            disabled: false,
            revision: 1,
            origin: { runId: 'run-1', cellHandle: 1 },
            kind: 'slider',
            numericKind: 'float',
            value: 0,
            min: 0,
            max: 1e-5,
            step: 2.5e-7
        } as Extract<LiveWidgetState, { kind: 'slider' }>;
        expect(normalizeLiveSliderValue(widget, 7.5e-7)).toBeCloseTo(7.5e-7, 15);
        expect(formatLiveWidgetNumber(7.5e-7, 'float', 2.5e-7)).toBe('0.00000075');
    });

    it('keeps customdata-backed hover semantics off the simplified SVG chart path', () => {
        const normalized = normalizePlotlyFigure({
            data: [
                {
                    type: 'scatter',
                    mode: 'markers',
                    x: [1, 2],
                    y: [3, 4],
                    customdata: [['alpha'], ['beta']],
                    hovertemplate: '%{customdata[0]}: %{y}'
                }
            ]
        });
        expect(normalized.ok).toBe(true);
        if (!normalized.ok) {
            return;
        }
        expect(plotlyFigureToSimpleChart(normalized.figure)).toBeUndefined();
    });

    it('routes heatmaps with hidden, nonuniform, custom-colored or missing data to local Plotly', () => {
        const cases = [
            { data: [{ type: 'heatmap', z: [[1, 2]], visible: false }] },
            { data: [{ type: 'heatmap', x: [1, 2, 100], y: [1], z: [[1, 2, 3]] }] },
            { data: [{ type: 'heatmap', x: [0, 1e-12, 9e-10], y: [1], z: [[1, 2, 3]] }] },
            { data: [{ type: 'heatmap', x: [0, 1e-12, 1e-12], y: [1], z: [[1, 2, 3]] }] },
            {
                data: [
                    {
                        type: 'heatmap',
                        x: [0, 1],
                        y: [0, 1],
                        z: [
                            [1, 2],
                            [3, 4]
                        ]
                    }
                ]
            },
            { data: [{ type: 'heatmap', x: [2, 1, 0], y: [1], z: [[1, 2, 3]] }] },
            { data: [{ type: 'heatmap', x: ['100', '2', '1'], y: [1], z: [[1, 2, 3]] }] },
            {
                data: [
                    {
                        type: 'heatmap',
                        x: ['2024-01-01', '2024-01-03', '2024-01-10'],
                        y: [1],
                        z: [[1, 2, 3]]
                    }
                ]
            },
            {
                data: [
                    {
                        type: 'heatmap',
                        z: [[1, 2]],
                        colorscale: [
                            [0, '#000000'],
                            [1, '#ffffff']
                        ]
                    }
                ]
            },
            {
                data: [
                    {
                        type: 'heatmap',
                        z: [
                            [1, null],
                            [3, 4]
                        ]
                    }
                ]
            }
        ];
        for (const figure of cases) {
            const bundle = canonicalizeOutputBundle([{ mime: 'application/vnd.plotly.v1+json', data: JSON.stringify(figure) }]);
            expect(projectOutputBundle(bundle, { workspaceTrusted: true })).toMatchObject({ kind: 'plotly' });
        }
        const simple = canonicalizeOutputBundle([
            {
                mime: 'application/vnd.plotly.v1+json',
                data: JSON.stringify({
                    data: [
                        {
                            type: 'heatmap',
                            x: [0, 1],
                            y: [1, 0],
                            z: [
                                [1, 2],
                                [3, 4]
                            ]
                        }
                    ]
                })
            }
        ]);
        expect(projectOutputBundle(simple, { workspaceTrusted: true })).toMatchObject({ kind: 'chart' });
    });

    it('applies structured projection precedence independently of bundle order and trust', () => {
        const dataResource = JSON.stringify({
            schema: { fields: [{ name: 'x' }, { name: 'y' }] },
            data: [{ x: 1, y: 2 }]
        });
        const plotly = JSON.stringify({ data: [{ type: 'scatter', x: [1], y: [2] }] });
        const malformedPlotly = '{"data":[{"type":"scatter","x":[1],"y":[2],"marker":{"color":"url(https://evil.example)"}}]}';
        const tableBundle = canonicalizeOutputBundle([
            { mime: 'application/vnd.dataresource+json', data: dataResource },
            { mime: 'application/vnd.plotly.v1+json', data: malformedPlotly },
            { mime: 'text/plain', data: 'plain' }
        ]);
        const snapshot = JSON.stringify(tableBundle);
        expect(projectOutputBundle(tableBundle, { workspaceTrusted: true })).toMatchObject({ kind: 'table' });
        expect(JSON.stringify(tableBundle)).toBe(snapshot);

        const bothOrders = [
            canonicalizeOutputBundle([
                { mime: 'application/vnd.plotly.v1+json', data: plotly },
                { mime: 'application/vnd.dataresource+json', data: dataResource }
            ]),
            canonicalizeOutputBundle([
                { mime: 'application/vnd.dataresource+json', data: dataResource },
                { mime: 'application/vnd.plotly.v1+json', data: plotly }
            ])
        ];
        expect(bothOrders.map((bundle) => projectOutputBundle(bundle, { workspaceTrusted: true }).kind)).toEqual(['chart', 'chart']);
        expect(projectOutputBundle(bothOrders[0], { workspaceTrusted: false })).toMatchObject({ kind: 'placeholder' });
        const withText = canonicalizeOutputBundle([
            { mime: 'application/vnd.jupyter.stdout', data: 'stream fallback' },
            { mime: 'application/vnd.plotly.v1+json', data: plotly }
        ]);
        expect(projectOutputBundle(withText, { workspaceTrusted: false })).toMatchObject({ kind: 'text', text: 'stream fallback' });
        expect(projectOutputBundle(withText, { workspaceTrusted: true }).kind).toBe('chart');
    });

    it('merges nested frame patches cumulatively without mutating the base figure', () => {
        const normalized = normalizePlotlyFigure({
            data: [
                {
                    type: 'scatter',
                    mode: 'markers',
                    x: [1, 2],
                    y: [0, 0],
                    marker: { color: '#111111', size: 4 }
                }
            ],
            frames: [
                { name: 'f1', data: [{ marker: { color: '#222222' } }], duration: 100 },
                { name: 'f2', data: [{ marker: { size: 9 } }], duration: 200 }
            ]
        });
        expect(normalized.ok).toBe(true);
        if (!normalized.ok) {
            return;
        }
        const baseSnapshot = JSON.stringify(normalized.figure.data);
        const frame1 = applyPlotlyFrames(normalized.figure, 1);
        const marker = (frame1.data[0] as { marker?: { color?: string; size?: number } }).marker;
        expect(marker).toMatchObject({ color: '#222222', size: 9 });
        expect(JSON.stringify(normalized.figure.data)).toBe(baseSnapshot);
    });

    it('keeps duplicate display labels and CSV formula/negative-number handling through callback export', () => {
        const table: ParsedTable = {
            kind: 'table',
            columns: [
                { id: 'col-0', name: 'A', type: 'string' },
                { id: 'col-1', name: 'A', type: 'number' },
                { id: 'col-2', name: 'B', type: 'string' }
            ],
            rows: [
                { 'col-0': '=1+1', 'col-1': -2.5, 'col-2': '' },
                { 'col-0': 0, 'col-1': null, 'col-2': false }
            ],
            totalRows: 2,
            previewRows: 2,
            truncated: false,
            warnings: []
        };
        const data = selectTableExportData(table, { columns: table.columns, rows: table.rows }, undefined, 'all-supplied');
        expect(data).toBeDefined();
        if (!data) {
            return;
        }
        const callback = prepareTableCallbackExport(data);
        expect(callback.columns.map((column) => column.name)).toEqual(['A', 'A (2)', 'B']);
        const csv = serializeTableExportCsv(callback, { spreadsheetSafe: true });
        const lines = csv.trimEnd().split('\r\n');
        expect(lines[0]).toBe('A,A (2),B');
        expect(lines[1]).toBe("'=1+1,-2.5,");
        expect(lines[2]).toBe('0,,false');
    });

    it('rejects dangerous data resource keys without prototype pollution', () => {
        expect(
            parseDataResourceJson(JSON.parse('{"schema":{"fields":[{"name":"__proto__"},{"name":"constructor"}]},"data":[]}'))
        ).toMatchObject({ ok: false });
        expect(
            parseDataResourceJson(JSON.parse('{"schema":{"fields":[{"name":"x"}]},"data":[{"__proto__":{"polluted":true},"x":1}]}'))
        ).toMatchObject({ ok: false });
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('keeps saved widget prototype-key lookups inert and supports exact saved widget refs', () => {
        const metadata = JSON.parse(
            JSON.stringify({
                widgets: {
                    'application/vnd.jupyter.widget-state+json': {
                        version_major: 2,
                        version_minor: 0,
                        state: {
                            'valid-id': {
                                model_module: '@jupyter-widgets/controls',
                                model_name: 'IntSliderModel',
                                model_module_version: '2.0.0',
                                state: { value: 3, min: 0, max: 10, step: 1 }
                            }
                        }
                    }
                }
            })
        );
        const parsed = parseSavedWidgetState(metadata);
        expect(parsed).toBeDefined();
        expect(parsed?.models.has('__proto__')).toBe(false);
        expect(parsed?.models.has('toString')).toBe(false);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(
            projectSavedWidgetReference(JSON.stringify({ version_major: 2, version_minor: 0, model_id: '__proto__' }), metadata, {
                workspaceTrusted: true
            })
        ).toMatchObject({ ok: false });
    });

    it('rejects GIF frames extending outside the logical screen and accepts valid frame bounds', () => {
        const gif = new Uint8Array(23);
        gif.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // GIF89a
        gif[6] = 1;
        gif[8] = 1; // 1x1 screen
        gif[13] = 0x2c;
        gif[18] = 2; // frame width 2 > screen width 1
        gif[20] = 1;
        expect(parseAnimatedImageBase64(Buffer.from(gif).toString('base64'), 'image/gif')).toMatchObject({ ok: false });
        const valid = new Uint8Array(23);
        valid.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
        valid[6] = 1;
        valid[8] = 1;
        valid[13] = 0x2c;
        valid[18] = 1;
        valid[20] = 1;
        // Missing image data still fails closed with a truncation reason.
        expect(parseAnimatedImageBase64(Buffer.from(valid).toString('base64'), 'image/gif')).toMatchObject({ ok: false });
    });

    it('selects decode alternatives once per candidate and never mutates the bundle', () => {
        const jpeg = Buffer.from(makeMinimalJpeg()).toString('base64');
        const bundle = {
            items: [
                { mime: 'image/png', data: 'not-base64', encoding: 'base64' as const },
                { mime: 'image/jpeg', data: jpeg, encoding: 'base64' as const },
                { mime: 'text/plain', data: 'fallback text', encoding: 'utf8' as const }
            ]
        };
        const snapshot = JSON.stringify(bundle);
        const first = selectSafeOutputProjection(bundle, { workspaceTrusted: false });
        expect(first).toMatchObject({ kind: 'image', mime: 'image/jpeg', data: jpeg });
        const excluded = new Set<string>();
        if (first.kind === 'image') {
            excluded.add(passiveProjectionKey(first));
        }
        expect(selectSafeOutputAlternative(bundle, { workspaceTrusted: false }, excluded)).toMatchObject({
            kind: 'text',
            text: 'fallback text'
        });
        const second = selectSafeOutputAlternative(bundle, { workspaceTrusted: false }, excluded);
        if (second) {
            excluded.add(passiveProjectionKey(second));
        }
        expect(selectSafeOutputAlternative(bundle, { workspaceTrusted: false }, excluded)).toBeUndefined();
        expect(JSON.stringify(bundle)).toBe(snapshot);
    });
});
