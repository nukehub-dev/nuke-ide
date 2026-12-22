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
import { beforeAll, describe, expect, it } from 'vitest';
import type { FeatureDef, NukeCadDocument } from '../../../common/cad-document';
import type { EdgeFingerprint, TopologyRef } from '../../../common/topology-refs';
import type { CadDocumentStore } from '../../document/cad-document-store';
import type { DimensionHandleUpdate } from './dimension-handle';
import type { DimensionAnchorResolution, FilletPrePreviewSource } from './dimension-anchors';
import type { ParsedTessData } from './tess-reuse';
import type { PadDraft } from './pad-draft';

let dialogs: typeof import('./feature-editor-dialogs');
let host: typeof import('./feature-editor-host');
let padDialog: typeof import('./pad-dialog');
let anchors: typeof import('./dimension-anchors');

beforeAll(async () => {
    const g = globalThis as Record<string, unknown>;
    if (g['Element'] === undefined) {
        g['Element'] = class {};
    }
    if (g['HTMLElement'] === undefined) {
        g['HTMLElement'] = class {};
    }
    if (g['DragEvent'] === undefined) {
        g['DragEvent'] = class extends Event {};
    }
    const stubElement = (): unknown => ({
        classList: { add: (): void => undefined, remove: (): void => undefined, contains: (): boolean => false },
        style: {},
        dataset: {},
        appendChild: (): void => undefined,
        removeChild: (): void => undefined,
        addEventListener: (): void => undefined,
        removeEventListener: (): void => undefined,
        setAttribute: (): void => undefined,
        removeAttribute: (): void => undefined,
        getAttribute: (): string | null => null,
        querySelector: (): null => null,
        querySelectorAll: (): unknown[] => [],
        matches: (): boolean => false,
        attachShadow: (): unknown => ({})
    });
    if (g['document'] === undefined) {
        g['document'] = {
            createElement: stubElement,
            createElementNS: stubElement,
            documentElement: { style: {} },
            body: stubElement(),
            head: stubElement(),
            addEventListener: (): void => undefined,
            removeEventListener: (): void => undefined,
            querySelector: (): null => null
        };
    }
    if (g['window'] === undefined) {
        g['window'] = globalThis;
    }
    if (g['localStorage'] === undefined) {
        const store = new Map<string, string>();
        g['localStorage'] = {
            getItem: (key: string): string | null => store.get(key) ?? null,
            setItem: (key: string, value: string): void => {
                store.set(key, value);
            },
            removeItem: (key: string): void => {
                store.delete(key);
            },
            clear: (): void => {
                store.clear();
            }
        };
    }
    dialogs = await import('./feature-editor-dialogs.js');
    host = await import('./feature-editor-host.js');
    padDialog = await import('./pad-dialog.js');
    anchors = await import('./dimension-anchors.js');
});

const noop = (): void => undefined;

const EDGE: TopologyRef = {
    featureId: 'pad-1',
    kind: 'edge',
    fingerprint: {
        curveType: 'line',
        length: 5,
        start: [0, 0, 0],
        end: [5, 0, 0]
    } satisfies EdgeFingerprint
};

const PREFILL: import('./selection-action-context').FeatureEditorPrefill = {
    type: 'fillet',
    bodyId: 'body-1',
    edges: [EDGE],
    tangentChain: false
};

function sketchPrimitives(): Record<string, unknown>[] {
    return [
        { id: 'p1', type: 'point', x: 0, y: 0 },
        { id: 'p2', type: 'point', x: 4, y: 0 },
        { id: 'p3', type: 'point', x: 4, y: 2 },
        { id: 'p4', type: 'point', x: 0, y: 2 },
        { id: 'l1', type: 'line', p1_id: 'p1', p2_id: 'p2' },
        { id: 'l2', type: 'line', p1_id: 'p2', p2_id: 'p3' },
        { id: 'l3', type: 'line', p1_id: 'p3', p2_id: 'p4' },
        { id: 'l4', type: 'line', p1_id: 'p4', p2_id: 'p1' }
    ];
}

const DOC: NukeCadDocument = {
    version: 3,
    name: 'dimension-adjustment-test',
    parameters: {},
    datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY' }],
    bodies: [{ id: 'body-1', name: 'Bracket' }],
    sketches: [
        {
            id: 'sketch-1',
            name: 'Sketch 1',
            datumId: 'datum-xy',
            primitives: sketchPrimitives(),
            constraints: []
        }
    ],
    features: [
        {
            id: 'pad-1',
            name: 'pad 1',
            type: 'pad',
            body: 'body-1',
            sketchId: 'sketch-1',
            params: { length: 2 },
            suppressed: false,
            dependsOn: []
        }
    ],
    curves: []
};

function store(): CadDocumentStore {
    return {
        document: DOC,
        documentEpoch: 3,
        revision: 7
    } as unknown as CadDocumentStore;
}

function tessDataWithEdge(): ParsedTessData {
    return {
        version: 1,
        tolerance: 0.01,
        boundingBox: { min: [0, 0, 0], max: [5, 0, 0] },
        solids: [{ solidId: 1, bodyId: 'body-1', faceCount: 0, edgeCount: 1, triangleCount: 0 }],
        faces: [],
        edges: [
            {
                edgeId: 1,
                solidId: 1,
                bodyId: 'body-1',
                fingerprint: EDGE.fingerprint as EdgeFingerprint,
                pointCount: 2,
                positions: new Float32Array([0, 0, 0, 5, 0, 0])
            }
        ],
        curves: []
    };
}

const basePadProps = {
    type: 'pad' as const,
    documentStore: store(),
    onCancel: noop,
    onConfirm: () => undefined,
    onEditFeature: () => undefined,
    onStartDressUpPick: () => undefined,
    onDressUpPickCancel: noop,
    onStartHolePick: () => undefined,
    onHolePickCancel: noop,
    onStartCurvePick: () => undefined,
    onCurvePickCancel: noop,
    onStartBooleanToolPick: () => undefined,
    onBooleanToolPickCancel: noop
};

function validPadResolution(): DimensionAnchorResolution {
    return anchors.resolvePadAnchor({
        document: DOC,
        sketchId: 'sketch-1',
        draft: padDialog.padDialogInitialDraft(undefined, { length: '3', symmetric: true })
    });
}

function buttonTag(html: string, ariaLabel: string): string | undefined {
    return html.match(new RegExp(`<button[^>]*aria-label="${ariaLabel}"[^>]*>`))?.[0];
}

describe('dimension adjustment editor integration', () => {
    it('reports unavailable reasons, view gates, pick precedence and disconnected state', () => {
        const resolution = validPadResolution();
        expect(dialogs.resolveDimensionAdjustmentAvailability({ resolution, connected: true })).toEqual({ available: true });
        expect(dialogs.resolveDimensionAdjustmentAvailability({ resolution, connected: false })).toEqual({
            available: false,
            reason: dialogs.DIMENSION_ADJUSTMENT_NOT_CONNECTED_REASON
        });
        expect(
            dialogs.resolveDimensionAdjustmentAvailability({
                resolution,
                view: { exploded: true },
                connected: true
            })
        ).toEqual({ available: false, reason: 'Reset Explode before adjusting dimensions in the viewport.' });
        expect(
            dialogs.resolveDimensionAdjustmentAvailability({
                resolution,
                picking: true,
                connected: true
            })
        ).toEqual({ available: false, reason: dialogs.DIMENSION_ADJUSTMENT_PICKING_REASON });

        const nonBlind = anchors.resolvePadAnchor({
            document: DOC,
            sketchId: 'sketch-1',
            draft: padDialog.padDialogInitialDraft(undefined, { end: 'throughAll' })
        });
        expect(dialogs.resolveDimensionAdjustmentAvailability({ resolution: nonBlind, connected: true })).toEqual({
            available: false,
            reason: 'Only blind Pad ends can be adjusted in the viewport; type the length for this end condition.'
        });
    });

    it('orders Escape ownership so drag defers, adjustment leaves, picks cancel and drafts close last', () => {
        expect(dialogs.resolveEditorEscapeAction({})).toBe('cancel-dialog');
        expect(dialogs.resolveEditorEscapeAction({ isPicking: true })).toBe('cancel-pick');
        expect(dialogs.resolveEditorEscapeAction({ isPicking: true, adjustmentActive: true })).toBe('cancel-pick');
        expect(dialogs.resolveEditorEscapeAction({ adjustmentActive: true })).toBe('leave-adjustment');
        expect(dialogs.resolveEditorEscapeAction({ adjustmentActive: true, adjustmentDragging: true })).toBe('defer-to-drag');
    });

    it('builds editor descriptors with sanitized provenance and disabled reasons', () => {
        const resolution = validPadResolution();
        const valid = dialogs.buildEditorDimensionHandleDescriptor({
            resolution,
            editorToken: 'pad-editor-1',
            documentEpoch: 4.9,
            revision: -2,
            geometryGeneration: 6.2,
            text: '3',
            unitLabel: 'mm',
            decimals: 3,
            callbacks: { applyUpdate: noop }
        });
        expect(valid).toMatchObject({
            valid: true,
            editorToken: 'pad-editor-1',
            documentEpoch: 4,
            revision: 0,
            geometryGeneration: 6,
            fieldKind: 'padLength',
            scaling: 'symmetric',
            text: '3',
            unitLabel: 'mm',
            decimals: 3,
            draftDecimals: 3,
            anchor: { x: 2, y: 1, z: 0 },
            direction: { x: 0, y: 0, z: 1 },
            value: 3
        });
        const duplicated = dialogs.buildEditorDimensionHandleDescriptor({
            resolution,
            editorToken: 'pad-editor-1',
            documentEpoch: 4,
            revision: 0,
            geometryGeneration: 6,
            text: '3',
            unitLabel: 'mm',
            decimals: 3,
            callbacks: { applyUpdate: noop }
        });
        expect(dialogs.dimensionHandleDescriptorSignature(valid)).toBe(dialogs.dimensionHandleDescriptorSignature(duplicated));

        const disabled = dialogs.buildEditorDimensionHandleDescriptor({
            resolution: {
                ok: false,
                fieldKind: 'filletRadius',
                scaling: 'total',
                unavailableReason: 'Original edge was consumed.'
            },
            editorToken: 'fillet-editor-1',
            documentEpoch: 1,
            revision: 2,
            text: '1',
            callbacks: { applyUpdate: noop }
        });
        expect(disabled).toMatchObject({
            valid: false,
            disabledReason: 'Original edge was consumed.',
            fieldKind: 'filletRadius',
            scaling: 'total'
        });
        expect(dialogs.dimensionHandleDescriptorSignature(disabled)).toContain('Original edge was consumed.');
    });

    it('routes descriptor callbacks through the same draft helper and invalidates previews before updates', () => {
        let draft: PadDraft = padDialog.padDialogInitialDraft(undefined, {
            length: '3',
            angle: '-4.5',
            symmetric: true
        });
        const events: string[] = [];
        const applyUpdate = dialogs.createDimensionHandleUpdateHandler<PadDraft>({
            onDraftChange: (update) => {
                draft = typeof update === 'function' ? update(draft) : update;
                events.push('draft');
            },
            withHandleText: anchors.padDraftWithHandleText,
            onInvalidatePreview: () => events.push('invalidate')
        });
        const descriptor = dialogs.buildEditorDimensionHandleDescriptor({
            resolution: validPadResolution(),
            editorToken: 'pad-editor-1',
            documentEpoch: 0,
            revision: 0,
            text: draft.length,
            unitLabel: 'mm',
            callbacks: { applyUpdate }
        });
        expect(descriptor.valid).toBe(true);

        const dragUpdate: DimensionHandleUpdate = {
            editorToken: 'pad-editor-1',
            fieldKind: 'padLength',
            text: '2.',
            value: 2,
            source: 'drag',
            scaling: 'symmetric'
        };
        descriptor.callbacks.applyUpdate(dragUpdate);
        expect(events).toEqual(['invalidate', 'draft']);
        expect(draft.length).toBe('2.');
        expect(draft.angle).toBe('-4.5');
        expect(draft.symmetric).toBe(true);

        descriptor.callbacks.applyUpdate({
            ...dragUpdate,
            text: '3',
            source: 'escape-restore'
        });
        expect(events).toEqual(['invalidate', 'draft', 'invalidate', 'draft']);
        expect(draft.length).toBe('3');
        expect(draft.angle).toBe('-4.5');
    });

    it('moves untouched dialogs aside during adjustment while preserving user drag offsets', () => {
        expect(dialogs.dimensionAdjustmentDialogStyle(false, undefined)).toBeUndefined();
        const compact = dialogs.dimensionAdjustmentDialogStyle(true, undefined);
        expect(compact).toMatchObject({
            position: 'absolute',
            left: '12px',
            bottom: '12px',
            top: 'auto',
            right: 'auto'
        });
        const dragged = { top: 44, left: 88 };
        expect(dialogs.dimensionAdjustmentDialogStyle(true, dragged)).toEqual(dragged);
        expect(dialogs.dimensionAdjustmentDialogStyle(false, dragged)).toEqual(dragged);
    });

    it('renders the Adjust control with accessible state and Exit/Reset affordances', () => {
        const api = {
            active: true,
            dragging: false,
            available: true,
            enter: noop,
            leave: noop,
            toggle: noop
        };
        const status = renderToStaticMarkup(
            React.createElement(dialogs.DimensionAdjustmentStatus, {
                adjustment: api,
                idPrefix: 'test',
                dragged: true,
                onLeave: noop,
                onResetPosition: noop
            })
        );
        expect(status).toContain('Adjusting in viewport');
        expect(status).toContain('Exit adjustment');
        expect(status).toContain('Reset Position');

        const unavailable = renderToStaticMarkup(
            React.createElement(dialogs.DimensionAdjustButton, {
                adjustment: {
                    ...api,
                    active: false,
                    available: false,
                    unavailableReason: 'Consumed edge.'
                },
                fieldLabel: 'Radius',
                idPrefix: 'test',
                onToggle: noop
            })
        );
        expect(unavailable).toContain('Adjust radius in viewport');
        expect(unavailable).toContain('aria-describedby="test-adjust-reason"');
        expect(unavailable).toContain('disabled=""');
    });

    it('renders Pad adjustment eligibility and unavailable reasons beside Length', () => {
        const validHtml = renderToStaticMarkup(
            React.createElement(padDialog.PadDialog, {
                ...basePadProps,
                sketchId: 'sketch-1',
                onDimensionHandleChange: noop
            })
        );
        const validButton = buttonTag(validHtml, 'Adjust length in viewport');
        expect(validButton).toBeDefined();
        expect(validButton).not.toContain('disabled');
        expect(validHtml).not.toContain('Exit adjustment');

        const nonBlindHtml = renderToStaticMarkup(
            React.createElement(padDialog.PadDialog, {
                ...basePadProps,
                sketchId: 'sketch-1',
                initialDraft: { end: 'throughAll' },
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(nonBlindHtml, 'Adjust length in viewport')).toContain('disabled=""');
        expect(nonBlindHtml).toContain('Only blind Pad ends can be adjusted in the viewport');

        const explodedHtml = renderToStaticMarkup(
            React.createElement(padDialog.PadDialog, {
                ...basePadProps,
                sketchId: 'sketch-1',
                dimensionHandleView: { exploded: true },
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(explodedHtml, 'Adjust length in viewport')).toContain('disabled=""');
        expect(explodedHtml).toContain('Reset Explode before adjusting dimensions in the viewport.');

        const transformedHtml = renderToStaticMarkup(
            React.createElement(padDialog.PadDialog, {
                ...basePadProps,
                sketchId: 'sketch-1',
                transformedInstance: true,
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(transformedHtml, 'Adjust length in viewport')).toContain('disabled=""');
        expect(transformedHtml).toContain('Transformed assembly instances are not supported');

        const notConnectedHtml = renderToStaticMarkup(
            React.createElement(padDialog.PadDialog, {
                ...basePadProps,
                sketchId: 'sketch-1'
            })
        );
        expect(buttonTag(notConnectedHtml, 'Adjust length in viewport')).toContain('disabled=""');
        expect(notConnectedHtml).toContain(dialogs.DIMENSION_ADJUSTMENT_NOT_CONNECTED_REASON);

        const invalidLengthHtml = renderToStaticMarkup(
            React.createElement(padDialog.PadDialog, {
                ...basePadProps,
                sketchId: 'sketch-1',
                initialDraft: { length: '' },
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(invalidLengthHtml, 'Adjust length in viewport')).toContain('disabled=""');
        expect(invalidLengthHtml).toContain('Enter a length greater than zero.');

        const unresolvedDatumStore = {
            document: { ...DOC, datums: [] },
            documentEpoch: 3,
            revision: 7
        } as unknown as CadDocumentStore;
        const unresolvedDatumHtml = renderToStaticMarkup(
            React.createElement(padDialog.PadDialog, {
                ...basePadProps,
                documentStore: unresolvedDatumStore,
                sketchId: 'sketch-1',
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(unresolvedDatumHtml, 'Adjust length in viewport')).toContain('disabled=""');
        expect(unresolvedDatumHtml).toContain('The sketch datum is unresolved');
    });

    it('wires blind Pocket eligibility and declines Through All with its reason', () => {
        const blindHtml = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'pocket',
                documentStore: store(),
                sketchId: 'sketch-1',
                onCancel: noop,
                onConfirm: () => undefined,
                onDimensionHandleChange: noop
            })
        );
        const blindButton = buttonTag(blindHtml, 'Adjust length in viewport');
        expect(blindButton).toBeDefined();
        expect(blindButton).not.toContain('disabled');

        const throughAll: FeatureDef = {
            id: 'pocket-existing',
            name: 'pocket 1',
            type: 'pocket',
            body: 'body-1',
            sketchId: 'sketch-1',
            params: { axis: 'z', end: 'throughAll' },
            suppressed: false,
            dependsOn: []
        };
        const nonBlindHtml = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'pocket',
                editFeature: throughAll,
                documentStore: store(),
                onCancel: noop,
                onConfirm: () => undefined,
                onEditFeature: () => undefined,
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(nonBlindHtml, 'Adjust length in viewport')).toContain('disabled=""');
        expect(nonBlindHtml).toContain('Through All Pocket depth is derived from geometry');
    });

    it('wires Fillet create/edit geometry sources and consumed-edge/transformed reasons', () => {
        const createHtml = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'fillet',
                documentStore: store(),
                prefill: PREFILL,
                tessData: tessDataWithEdge(),
                meshGeneration: 9,
                onCancel: noop,
                onConfirm: () => undefined,
                onDimensionHandleChange: noop
            })
        );
        const createButton = buttonTag(createHtml, 'Adjust radius in viewport');
        expect(createButton).toBeDefined();
        expect(createButton).not.toContain('disabled');
        expect(createHtml).toContain('Edges (1)');
        expect(createHtml).toContain('Bracket');
        expect(createHtml).toContain('pad-1');

        const editFeature: FeatureDef = {
            id: 'fillet-existing',
            name: 'fillet 1',
            type: 'fillet',
            body: 'body-1',
            params: { edges: [EDGE], radius: 2 },
            suppressed: false,
            dependsOn: []
        };
        const consumedHtml = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'fillet',
                editFeature,
                documentStore: store(),
                onCancel: noop,
                onConfirm: () => undefined,
                onEditFeature: () => undefined,
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(consumedHtml, 'Adjust radius in viewport')).toContain('disabled=""');
        expect(consumedHtml).toContain('The original edge was consumed by the existing fillet');

        const verifiedSource: FilletPrePreviewSource = {
            kind: 'pre-feature',
            edges: [
                {
                    edgeId: 1,
                    solidId: 1,
                    bodyId: 'body-1',
                    fingerprint: EDGE.fingerprint as EdgeFingerprint,
                    positions: new Float32Array([0, 0, 0, 5, 0, 0]),
                    pointCount: 2
                }
            ]
        };
        const verifiedHtml = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'fillet',
                editFeature,
                documentStore: store(),
                filletPreFeatureSource: verifiedSource,
                onCancel: noop,
                onConfirm: () => undefined,
                onEditFeature: () => undefined,
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(verifiedHtml, 'Adjust radius in viewport')).not.toContain('disabled');

        const finalMeshHtml = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'fillet',
                editFeature,
                documentStore: store(),
                filletPreFeatureSource: { kind: 'final' },
                onCancel: noop,
                onConfirm: () => undefined,
                onEditFeature: () => undefined,
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(finalMeshHtml, 'Adjust radius in viewport')).toContain('disabled=""');
        expect(finalMeshHtml).toContain('the final fillet mesh is not preview evidence');

        const transformedHtml = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'fillet',
                documentStore: store(),
                prefill: PREFILL,
                tessData: tessDataWithEdge(),
                transformedInstance: true,
                onCancel: noop,
                onConfirm: () => undefined,
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(transformedHtml, 'Adjust radius in viewport')).toContain('disabled=""');
        expect(transformedHtml).toContain('Transformed assembly instances are not supported');

        const missingGeometryHtml = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'fillet',
                documentStore: store(),
                prefill: PREFILL,
                onCancel: noop,
                onConfirm: () => undefined,
                onDimensionHandleChange: noop
            })
        );
        expect(buttonTag(missingGeometryHtml, 'Adjust radius in viewport')).toContain('disabled=""');
        expect(missingGeometryHtml).toContain('Current model edge geometry is unavailable');
    });
});
