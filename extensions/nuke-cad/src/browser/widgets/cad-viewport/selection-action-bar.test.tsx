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
import { NUKE_CAD_SCHEMA_VERSION, type NukeCadDocument } from '../../../common/cad-document';
import type { FaceFingerprint } from '../../../common/topology-refs';
import {
    buildSelectionActions,
    createBoxSelectionActionAnchor,
    createPointerSelectionActionAnchor,
    type SelectionActionBarModel
} from './selection-actions-model';
import { SELECTION_ACTION_BAR_CLASSES, SelectionActionBar } from './selection-action-bar';

const STAMP = { documentEpoch: 1, documentRevision: 2, meshGeneration: 3, buildStamp: 'b1' };
const PLANAR_FP: FaceFingerprint = { surfaceType: 'plane', area: 4, center: [0, 0, 0], normal: [0, 0, 1] };
const DOCUMENT: NukeCadDocument = {
    version: NUKE_CAD_SCHEMA_VERSION,
    name: 'bar',
    parameters: {},
    datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY' }],
    bodies: [{ id: 'body-1', name: 'Bracket' }],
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

function planarModel(anchor?: SelectionActionBarModel['anchor']): SelectionActionBarModel {
    return buildSelectionActions({
        hasModel: true,
        document: DOCUMENT,
        stamp: { ...STAMP },
        trigger: 'viewport-pick',
        detail: { generation: 3, solidId: 1, kind: 'face', localId: 2 },
        selection: { solidId: 1 },
        visibleSolidIds: [1, 2],
        target: {
            solidId: 1,
            localId: 2,
            bodyId: 'body-1',
            featureId: 'pad-1',
            face: { planar: true, fingerprint: PLANAR_FP },
            point: [0, 0, 0]
        },
        ...(anchor !== undefined ? { anchor } : {})
    });
}

function importedModel(anchor?: SelectionActionBarModel['anchor']): SelectionActionBarModel {
    return buildSelectionActions({
        hasModel: true,
        document: undefined,
        stamp: { ...STAMP },
        trigger: 'viewport-pick',
        detail: { generation: 3, solidId: 1, kind: 'face', localId: 2 },
        selection: { solidId: 1 },
        visibleSolidIds: [1],
        target: {
            solidId: 1,
            localId: 2,
            face: { planar: true, fingerprint: PLANAR_FP },
            point: [1, 2, 3]
        },
        resolvedCommands: [{ id: 'measure', label: 'Measure', icon: 'codicon-nuke-cad-measure', enabled: true }],
        ...(anchor !== undefined ? { anchor } : {})
    });
}

function legacyEdgeModel(): SelectionActionBarModel {
    return buildSelectionActions({
        hasModel: true,
        document: DOCUMENT,
        stamp: { ...STAMP },
        trigger: 'viewport-pick',
        detail: { generation: 3, solidId: 1, kind: 'edge', localId: 4 },
        selection: { solidId: 1 },
        visibleSolidIds: [1],
        target: { solidId: 1, localId: 4, bodyId: 'body-1', featureId: 'pad-1', edge: {} },
        resolvedCommands: [
            { id: 'fillet', label: 'Fillet', icon: 'codicon-nuke-cad-fillet', enabled: true },
            { id: 'chamfer', label: 'Chamfer', icon: 'codicon-nuke-cad-chamfer', enabled: true },
            { id: 'measure', label: 'Measure', icon: 'codicon-nuke-cad-measure', enabled: true }
        ]
    });
}

function render(element: React.ReactElement): string {
    return renderToStaticMarkup(element);
}

describe('SelectionActionBar', () => {
    it('renders nothing for a hidden or empty model', () => {
        const hidden = buildSelectionActions({ hasModel: false, stamp: { ...STAMP } });
        expect(
            render(
                React.createElement(SelectionActionBar, {
                    model: hidden,
                    onActivate: vi.fn()
                })
            )
        ).toBe('');
    });

    it('renders up to three primary actions with accessible labels, shared tooltips, and no native titles', () => {
        const model = planarModel(
            createPointerSelectionActionAnchor({ pointer: { x: 10, y: 20 }, world: { x: 0, y: 0, z: 0 }, solidId: 1 })!
        );
        const html = render(
            React.createElement(SelectionActionBar, {
                model,
                onActivate: vi.fn(),
                ariaLabel: 'Face actions',
                className: 'overlay-bar',
                style: { left: 12, top: 24 }
            })
        );

        expect(html).toContain(`class="${SELECTION_ACTION_BAR_CLASSES.root} ${SELECTION_ACTION_BAR_CLASSES.anchorPointer} overlay-bar"`);
        expect(html).toContain('style="left:12px;top:24px"');
        expect(html).toContain('role="toolbar"');
        expect(html).toContain('aria-label="Face actions"');
        expect(html).toContain('aria-orientation="horizontal"');
        expect(html).toContain('data-selection-kind="planar-face"');
        expect(html).toContain('data-anchor-kind="pointer"');
        expect(html).toContain(`class="${SELECTION_ACTION_BAR_CLASSES.primary}"`);
        expect(html).toContain('aria-label="Primary selection actions"');
        for (const [id, label, accessible] of [
            ['sketchOnFace', 'Sketch on Face', 'Sketch on Face'],
            ['measure', 'Measure', 'Measure'],
            ['fit', 'Fit', 'Fit selected face']
        ]) {
            expect(html).toContain(`data-action-id="${id}"`);
            expect(html).toContain(`aria-label="${accessible}"`);
            expect(html).toContain(`>${label}<`);
            expect(html).toContain(SELECTION_ACTION_BAR_CLASSES.action);
        }
        expect(html).toContain('tabindex="0"');
        expect(html).toContain('tabindex="-1"');
        expect(html).toContain(SELECTION_ACTION_BAR_CLASSES.actionIcon);
        expect(html).toContain('aria-hidden="true"');
        expect(html.match(/data-action-id=/g)).toHaveLength(3);
        expect(html).not.toContain('data-action-id="more"');
        expect(html).not.toContain('title=');
    });

    it('renders More overflow with optional inline menu rendering and compact/box modifiers', () => {
        const model = importedModel(
            createBoxSelectionActionAnchor({
                bounds: { left: 1, top: 2, right: 30, bottom: 40 },
                release: { x: 30, y: 40 }
            })!
        );
        const html = render(
            React.createElement(SelectionActionBar, {
                model,
                compact: true,
                moreOpen: true,
                onActivate: vi.fn(),
                renderMoreMenu: (request) =>
                    React.createElement(
                        'button',
                        { type: 'button', role: 'menuitem' },
                        `${request.overflowActions.map((action) => action.label).join(', ')} (${request.anchor?.kind})`
                    )
            })
        );

        expect(html).toContain(SELECTION_ACTION_BAR_CLASSES.compact);
        expect(html).toContain(SELECTION_ACTION_BAR_CLASSES.anchorBox);
        expect(html).toContain('data-anchor-kind="box"');
        expect(html).toContain('data-action-id="more"');
        expect(html).toContain(SELECTION_ACTION_BAR_CLASSES.more);
        expect(html).toContain('aria-haspopup="menu"');
        expect(html).toContain('aria-expanded="true"');
        expect(html).toContain(`class="${SELECTION_ACTION_BAR_CLASSES.moreMenu}"`);
        expect(html).toContain('role="menu"');
        expect(html).toContain('Measure (box)');
        expect(html.match(/data-action-id=/g)).toHaveLength(4);
    });

    it('renders disabled action state and reason accessibly without native disabled focus loss', () => {
        const html = render(
            React.createElement(SelectionActionBar, {
                model: legacyEdgeModel(),
                onActivate: vi.fn()
            })
        );

        expect(html).toContain(`data-action-id="fillet"`);
        expect(html).toContain(`aria-disabled="true"`);
        expect(html).toContain(SELECTION_ACTION_BAR_CLASSES.actionDisabled);
        expect(html).toContain('Edge reference unavailable; rebuild the model first.');
        expect(html).toContain(`data-action-id="measure"`);
        expect(html).toContain('Measure');
        expect(html.match(/aria-disabled="true"/g)).toHaveLength(2);
        expect(html).not.toContain('title=');
    });
});
