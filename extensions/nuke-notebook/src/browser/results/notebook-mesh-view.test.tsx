// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { content?: string; children?: unknown }) =>
        React.createElement('span', { 'data-tooltip': props.content }, props.children as React.ReactNode),
    NukeDialog: (props: { children?: unknown }) => React.createElement('div', { role: 'dialog' }, props.children as React.ReactNode)
}));
vi.mock('nuke-core/lib/common/notebook-scene-protocol', () => ({
    NukeNotebookSceneRegistry: Symbol('NukeNotebookSceneRegistry'),
    NUKE_NOTEBOOK_SCENE_PROVIDER_VERSION: 1,
    NUKE_NOTEBOOK_SCENE_LIMITS: { maxActivePerEditor: 2, maxActiveApplicationWide: 4 }
}));
import { parseNukeMeshJson } from './notebook-mesh-model';
import { NotebookMeshView } from './notebook-mesh-view';

const mesh = (() => {
    const parsed = parseNukeMeshJson({
        version: 1,
        name: 'Tetrahedron',
        unit: 'cm',
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
        triangles: [0, 1, 2, 0, 1, 3, 1, 2, 3, 0, 2, 3],
        fields: [{ name: 'Flux', association: 'cell', values: [1, 2, 3, 4], unit: 'n/s' }]
    });
    if (!parsed.ok) throw new Error(parsed.reason);
    return parsed.mesh;
})();

const registryStub = {
    hasProvider: true,
    onDidChange: () => ({ dispose: () => undefined }),
    getProvider: () => ({
        id: 'test-scene',
        label: 'Test scene',
        version: 1,
        mount: vi.fn()
    }),
    listProviders: () => [],
    register: () => ({ dispose: () => undefined }),
    acquireSceneSlot: vi.fn(() => ({ dispose: () => undefined })),
    activeSceneCount: 0
};

describe('NotebookMeshView', () => {
    it('shows saved text fallback, summary and no dead 3D control when no provider exists', () => {
        const html = renderToStaticMarkup(
            React.createElement(NotebookMeshView, {
                mesh,
                fallback: {
                    kind: 'text',
                    mime: 'text/plain',
                    text: 'Tetrahedron fallback',
                    byteLength: 21,
                    previewByteLength: 21,
                    displayTruncated: false,
                    outputLimited: false
                }
            })
        );
        expect(html).toContain('Tetrahedron fallback');
        expect(html).toContain('4 vertices · 4 triangles');
        expect(html).toContain('Mesh field summary');
        expect(html).toContain('cell field Flux');
        expect(html).not.toContain('Interact in 3D');
        expect(html).toContain('Interactive 3D needs Nuke Visualizer');
        expect(html).toContain('data-mesh-phase="poster"');
    });

    it('offers explicit 3D activation with a provider without creating a scene on render', () => {
        const mount = registryStub.getProvider().mount;
        const html = renderToStaticMarkup(
            React.createElement(NotebookMeshView, {
                mesh,
                registry: registryStub as never,
                ownerKey: 'doc-1',
                title: 'Field mesh'
            })
        );
        expect(html).toContain('Interact in 3D');
        expect(html).toContain('data-tooltip="Create an interactive 3D scene only when you click"');
        expect(html).not.toContain('nuke-notebook-mesh-host');
        expect(mount).not.toHaveBeenCalled();
        expect(registryStub.acquireSceneSlot).not.toHaveBeenCalled();
        expect(html).toContain('No saved raster fallback');
    });

    it('renders a saved image poster with the shared image viewer', () => {
        const html = renderToStaticMarkup(
            React.createElement(NotebookMeshView, {
                mesh,
                fallback: {
                    kind: 'image',
                    mime: 'image/png',
                    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                    encoding: 'base64',
                    byteLength: 68,
                    width: 1,
                    height: 1,
                    pixels: 1,
                    displayTruncated: false,
                    outputLimited: false
                }
            })
        );
        expect(html).toContain('Inspect image');
        expect(html).toContain('Saved image');
        expect(html).toContain('1×1');
    });
});
