// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children,
    NukeDialog: (props: { children?: unknown }) => React.createElement('div', { role: 'dialog' }, props.children as React.ReactNode)
}));
import { NotebookImageView, sanitizeImageFilename } from './notebook-image-viewer';
import type { NotebookImageDescriptor } from './notebook-image-viewer';

const PNG: NotebookImageDescriptor = {
    mime: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    encoding: 'base64',
    byteLength: 68,
    width: 1,
    height: 1,
    pixels: 1
};

describe('NotebookImageView', () => {
    it('sanitizes download basenames without paths or control characters', () => {
        expect(sanitizeImageFilename('  ../evil\\name:plot?.png  ')).toBe('evil-name-plot-.png');
        expect(sanitizeImageFilename('')).toBe('notebook-image');
        expect(sanitizeImageFilename('plot\u0000name')).toBe('plot-name');
        expect(sanitizeImageFilename('📈 flux profile')).toBe('📈 flux profile');
        expect(sanitizeImageFilename('x'.repeat(200)).length).toBeLessThanOrEqual(80);
    });

    it('renders exact dimensions, accessible control names, pin/results hooks and no data URL in labels', () => {
        const html = renderToStaticMarkup(
            React.createElement(NotebookImageView, {
                image: PNG,
                title: 'Flux map',
                label: 'Flux map plot',
                filenameBase: 'flux-map',
                pinned: true,
                onPin: () => undefined,
                onShowInResults: () => undefined,
                onCopyText: () => undefined
            })
        );
        expect(html).toContain('Flux map');
        expect(html).toContain('1×1');
        expect(html).toContain('Inspect image');
        expect(html).toContain('Unpin result');
        expect(html).toContain('Show in Results');
        expect(html).toContain('More image actions');
        expect(html).toContain('aria-label="Flux map plot, 1 by 1 pixels. Inspect image."');
        expect(html.match(/data:image\/png;base64/g)).toHaveLength(1);
        expect(html).not.toContain('title="');
        // Original bytes stay in the image src only; every label/tooltip stays short.
        expect(html).toContain(`src="data:image/png;base64,${PNG.data}"`);
        for (const match of html.matchAll(/aria-label="([^"]*)"/g)) {
            expect(match[1]).not.toContain(PNG.data);
        }
    });

    it('omits optional host actions when not provided and renders download fallback in the header overflow', () => {
        const html = renderToStaticMarkup(React.createElement(NotebookImageView, { image: PNG }));
        expect(html).toContain('Image');
        expect(html).toContain('Inspect image');
        expect(html).not.toContain('Show in Results');
        expect(html).not.toContain('Pin result');
    });
});
