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
import type { EdgeFingerprint, TopologyRef } from '../../../common/topology-refs';
import type { NukeCadDocument, FeatureDef } from '../../../common/cad-document';
import type { CadDocumentStore } from '../../document/cad-document-store';
import type { FeatureEditorPrefill } from './selection-action-context';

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

const OTHER_EDGE: TopologyRef = {
    featureId: 'pad-2',
    kind: 'edge',
    fingerprint: {
        curveType: 'line',
        length: 8,
        start: [0, 1, 0],
        end: [8, 1, 0]
    }
};

const DOC: NukeCadDocument = {
    version: 3,
    name: 'prefill-test',
    parameters: {},
    datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY' }],
    bodies: [
        { id: 'body-1', name: 'Bracket' },
        { id: 'body-2', name: 'Clamp' }
    ],
    sketches: [],
    features: [
        {
            id: 'pad-1',
            name: 'pad 1',
            type: 'pad',
            body: 'body-1',
            params: { length: 1 },
            suppressed: false,
            dependsOn: []
        }
    ],
    curves: []
};

const PREFILL: FeatureEditorPrefill = {
    type: 'fillet',
    bodyId: 'body-2',
    edges: [EDGE],
    tangentChain: false
};

let dialogs: typeof import('./feature-editor-dialogs');
let host: typeof import('./feature-editor-host');
let padDialog: typeof import('./pad-dialog');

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
            removeEventListener: (): void => undefined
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
});

function store(): CadDocumentStore {
    return { document: DOC } as unknown as CadDocumentStore;
}

const noop = (): void => undefined;
const baseCreationProps = {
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

describe('feature editor prefill helpers', () => {
    it('resolves valid Fillet/Chamfer prefill and ignores invalid or mismatched prefill', () => {
        expect(dialogs.resolveFeatureEditorPrefill('fillet', PREFILL, ['body-1', 'body-2'])).toEqual({
            bodyId: 'body-2',
            edges: [EDGE],
            tangentChain: false
        });
        expect(dialogs.resolveFeatureEditorPrefill('chamfer', PREFILL, ['body-1', 'body-2'])).toBeUndefined();
        expect(dialogs.resolveFeatureEditorPrefill('pocket', PREFILL, ['body-1', 'body-2'])).toBeUndefined();
        expect(
            dialogs.resolveFeatureEditorPrefill('fillet', { ...PREFILL, tangentChain: true as unknown as false }, ['body-2'])
        ).toBeUndefined();
        expect(dialogs.resolveFeatureEditorPrefill('fillet', { ...PREFILL, bodyId: 'missing' }, ['body-1'])).toBeUndefined();
        expect(dialogs.resolveFeatureEditorPrefill('fillet', { ...PREFILL, edges: [] }, ['body-2'])).toBeUndefined();
        expect(
            dialogs.resolveFeatureEditorPrefill('fillet', { ...PREFILL, edges: [{ ...EDGE, kind: 'face' }] }, ['body-2'])
        ).toBeUndefined();
        expect(
            dialogs.resolveFeatureEditorPrefill(
                'fillet',
                { ...PREFILL, edges: [{ ...EDGE, fingerprint: { ...EDGE.fingerprint, start: [0, 0, 0], end: [0, 0, 0], length: 0 } }] },
                ['body-2']
            )
        ).toBeUndefined();

        const resolved = dialogs.resolveFeatureEditorPrefill('fillet', PREFILL, ['body-2'])!;
        const resolvedFingerprint = resolved.edges[0].fingerprint as EdgeFingerprint;
        resolvedFingerprint.start[0] = 99;
        expect((EDGE.fingerprint as EdgeFingerprint).start[0]).toBe(0);
    });

    it('seeds one exact edge ref while preserving normal Fillet/Chamfer defaults and tangentChain false', () => {
        const prefill = dialogs.resolveFeatureEditorPrefill('fillet', PREFILL, ['body-2'])!;
        const fillet = dialogs.prefilledEditorDraft('fillet', prefill);
        expect(fillet).toEqual({
            radius: '1',
            edges: [EDGE],
            tangentChain: false
        });
        expect(fillet.edges).not.toBe(prefill.edges);

        const chamfer = dialogs.prefilledEditorDraft('chamfer', prefill);
        expect(chamfer).toEqual({
            mode: 'symmetric',
            distance: '1',
            distance2: '1',
            angle: '45',
            edges: [EDGE],
            tangentChain: false
        });
    });

    it('resolves host initial create state from prefill, edit params, and normal defaults', () => {
        const seeded = host.featureEditorInitialState({
            type: 'fillet',
            prefill: PREFILL,
            availableBodyIds: ['body-1', 'body-2']
        });
        expect(seeded).toMatchObject({
            bodyId: 'body-2',
            prefillApplied: true,
            draft: { radius: '1', edges: [EDGE], tangentChain: false }
        });

        const normal = host.featureEditorInitialState({
            type: 'fillet',
            initialBodyId: 'body-1',
            availableBodyIds: ['body-1', 'body-2']
        });
        expect(normal).toMatchObject({
            bodyId: 'body-1',
            prefillApplied: false,
            draft: { radius: '1', edges: [], tangentChain: false }
        });

        const chamfer = host.featureEditorInitialState({
            type: 'chamfer',
            prefill: { ...PREFILL, type: 'chamfer' },
            availableBodyIds: ['body-1', 'body-2']
        });
        expect(chamfer).toMatchObject({
            bodyId: 'body-2',
            prefillApplied: true,
            draft: { mode: 'symmetric', distance: '1', edges: [EDGE], tangentChain: false }
        });

        const editFeature: FeatureDef = {
            id: 'fillet-existing',
            name: 'fillet 1',
            type: 'fillet',
            body: 'body-1',
            params: { edges: [OTHER_EDGE], radius: 3 },
            suppressed: false,
            dependsOn: []
        };
        const edited = host.featureEditorInitialState({
            type: 'fillet',
            editFeature,
            prefill: PREFILL,
            availableBodyIds: ['body-1', 'body-2']
        });
        expect(edited).toMatchObject({
            bodyId: 'body-1',
            prefillApplied: false,
            draft: { radius: '3', edges: [OTHER_EDGE], tangentChain: false }
        });

        const ignored = host.featureEditorInitialState({
            type: 'fillet',
            prefill: { ...PREFILL, bodyId: 'missing' },
            initialBodyId: 'body-1',
            availableBodyIds: ['body-1', 'body-2']
        });
        expect(ignored).toMatchObject({
            bodyId: 'body-1',
            prefillApplied: false,
            draft: { radius: '1', edges: [], tangentChain: false }
        });
    });

    it('changes the editor session key for a new editor/prefill and keeps equivalent prefills stable', () => {
        const first = host.featureEditorSessionKey('fillet', undefined, PREFILL, ['body-1', 'body-2']);
        expect(host.featureEditorSessionKey('fillet', undefined, { ...PREFILL, edges: [EDGE] }, ['body-1', 'body-2'])).toBe(first);
        expect(host.featureEditorSessionKey('chamfer', undefined, { ...PREFILL, type: 'chamfer' }, ['body-1', 'body-2'])).not.toBe(first);
        expect(host.featureEditorSessionKey('fillet', undefined, { ...PREFILL, edges: [OTHER_EDGE] }, ['body-1', 'body-2'])).not.toBe(
            first
        );
        expect(host.featureEditorSessionKey('fillet', undefined, undefined, ['body-1', 'body-2'])).not.toBe(first);
    });

    it('seeds PadDialog initial draft only in create mode and preserves edit/default flows', () => {
        const defaults = padDialog.padDialogInitialDraft(undefined, undefined);
        expect(defaults).toMatchObject({
            length: '1',
            axis: 'normal',
            end: 'blind',
            symmetric: false,
            twoSided: false,
            angle: '',
            upToBody: ''
        });
        expect(padDialog.padDialogInitialDraft(undefined, { length: '4', axis: 'y', end: 'throughAll' })).toEqual({
            ...defaults,
            length: '4',
            axis: 'y',
            end: 'throughAll'
        });
        const face = { featureId: 'pad-1', kind: 'face', fingerprint: { surfaceType: 'plane', area: 1, center: [0, 0, 0] } } as TopologyRef;
        const seededFace = padDialog.padDialogInitialDraft(undefined, { end: 'upToFace', upToFace: face });
        expect(seededFace.upToFace).toEqual(face);
        expect(seededFace.upToFace).not.toBe(face);

        const editFeature: FeatureDef = {
            id: 'pad-existing',
            name: 'pad 1',
            type: 'pad',
            body: 'body-1',
            params: { length: 9, angle: 5 },
            suppressed: false,
            dependsOn: []
        };
        const edited = padDialog.padDialogInitialDraft(editFeature, { length: '4', axis: 'x' });
        expect(edited).toMatchObject({ length: '9', angle: '5', axis: 'normal' });
    });
});

describe('feature editor prefill rendering', () => {
    it('renders a seeded Fillet dialog with one edge and normal radius default', () => {
        const html = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'fillet',
                documentStore: store(),
                prefill: PREFILL,
                onCancel: noop,
                onConfirm: () => undefined
            })
        );
        expect(html).toContain('Fillet');
        expect(html).toContain('Edges (1)');
        expect(html).toContain('pad-1');
        expect(html).toContain('value="1"');
        // body selector displays the prefilled body name (Clamp = body-2).
        expect(html).toContain('Clamp');
        expect(html).not.toContain('Edges (0)');
    });

    it('renders a seeded Chamfer dialog with one edge and normal distance default', () => {
        const html = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'chamfer',
                documentStore: store(),
                prefill: { ...PREFILL, type: 'chamfer' },
                onCancel: noop,
                onConfirm: () => undefined
            })
        );
        expect(html).toContain('Chamfer');
        expect(html).toContain('Edges (1)');
        expect(html).toContain('pad-1');
        expect(html).toContain('value="1"');
        expect(html).not.toContain('Edges (0)');
    });

    it('keeps normal default create and edit flows intact without prefill', () => {
        const defaultHtml = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'fillet',
                documentStore: store(),
                onCancel: noop,
                onConfirm: () => undefined
            })
        );
        expect(defaultHtml).toContain('Edges (0)');
        expect(defaultHtml).toContain('Bracket');

        const editFeature: FeatureDef = {
            id: 'fillet-existing',
            name: 'fillet 1',
            type: 'fillet',
            body: 'body-1',
            params: { edges: [OTHER_EDGE], radius: 3 },
            suppressed: false,
            dependsOn: []
        };
        const editHtml = renderToStaticMarkup(
            React.createElement(host.FeatureEditorHost, {
                type: 'fillet',
                editFeature,
                documentStore: store(),
                prefill: PREFILL,
                onCancel: noop,
                onConfirm: () => undefined,
                onEditFeature: () => undefined
            })
        );
        expect(editHtml).toContain('Edit Fillet');
        expect(editHtml).toContain('Edges (1)');
        expect(editHtml).toContain('pad-2');
        expect(editHtml).toContain('value="3"');
        expect(editHtml).not.toContain('pad-1');
    });

    it('renders PadDialog with a narrow initialDraft while keeping normal defaults clean', () => {
        const seeded = renderToStaticMarkup(
            React.createElement(padDialog.PadDialog, {
                ...baseCreationProps,
                sketchId: 'sketch-1',
                initialDraft: { length: '4', axis: 'y' }
            })
        );
        expect(seeded).toContain('Pad');
        expect(seeded).toContain('aria-label="Length"');
        expect(seeded).toContain('value="4"');

        const normal = renderToStaticMarkup(
            React.createElement(padDialog.PadDialog, {
                ...baseCreationProps,
                sketchId: 'sketch-1'
            })
        );
        expect(normal).toContain('value="1"');
        expect(normal).not.toContain('value="4"');
    });
});
