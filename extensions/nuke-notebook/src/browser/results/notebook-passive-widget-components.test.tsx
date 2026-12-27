// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));
import { parseSavedWidgetState } from './notebook-passive-widget';
import { NotebookPassiveWidgetView } from './notebook-passive-widget-view';

const MODEL_ID = 'model-slider';

function widgetOf(modelName: string, state: Record<string, unknown>, module = '@jupyter-widgets/controls') {
    const metadata = {
        widgets: {
            'application/vnd.jupyter.widget-state+json': {
                version_major: 2,
                version_minor: 0,
                state: {
                    [MODEL_ID]: {
                        model_module: module,
                        model_name: modelName,
                        model_module_version: '2.0.0',
                        state
                    }
                }
            }
        }
    };
    return parseSavedWidgetState(metadata)!.models.get(MODEL_ID)!;
}

describe('NotebookPassiveWidgetView', () => {
    it('renders sliders, checkboxes, dropdowns and buttons as disabled disconnected summaries', () => {
        const slider = renderToStaticMarkup(
            React.createElement(NotebookPassiveWidgetView, {
                widget: widgetOf('IntSliderModel', { value: 4, min: 0, max: 10, step: 2, description: 'Level', disabled: false })
            })
        );
        expect(slider).toContain('Saved widget · disconnected');
        expect(slider).toContain('type="range"');
        expect(slider).toMatch(/type="range"[^>]*disabled/);
        expect(slider).toContain('max="10"');
        expect(slider).toContain('step="2"');
        expect(slider).toContain('Level');
        expect(slider).toContain('disabled');
        const checkbox = renderToStaticMarkup(
            React.createElement(NotebookPassiveWidgetView, {
                widget: widgetOf('CheckboxModel', { value: true, description: 'Enable' })
            })
        );
        expect(checkbox).toMatch(/type="checkbox"[^>]*disabled/);
        expect(checkbox).toContain('checked=""');
        const dropdown = renderToStaticMarkup(
            React.createElement(NotebookPassiveWidgetView, {
                widget: widgetOf('DropdownModel', {
                    value: 2,
                    description: 'Material',
                    options: [
                        ['Water', 1],
                        ['Concrete', 2]
                    ]
                })
            })
        );
        expect(dropdown).toContain('<select');
        expect(dropdown).toMatch(/<select[^>]*disabled/);
        expect(dropdown).toContain('Concrete');
        const button = renderToStaticMarkup(
            React.createElement(NotebookPassiveWidgetView, {
                widget: widgetOf('ButtonModel', { description: 'Apply filter' })
            })
        );
        expect(button).toContain('Apply filter');
        expect(button).toMatch(/<button type="button" class="nuke-notebook-saved-widget-button" disabled/);
    });

    it('never exposes enabled widget controls or kernel-backed actions', () => {
        for (const [modelName, state] of [
            ['IntSliderModel', { value: 1, min: 0, max: 2, step: 1, description: 'S' }],
            ['FloatSliderModel', { value: 0.5, min: 0, max: 1, step: 0.1, description: 'F' }],
            ['CheckboxModel', { value: false, description: 'C' }],
            ['DropdownModel', { value: 1, description: 'D', options: [['A', 1]] }],
            ['ButtonModel', { description: 'B' }]
        ] as const) {
            const html = renderToStaticMarkup(
                React.createElement(NotebookPassiveWidgetView, { widget: widgetOf(modelName, state as Record<string, unknown>) })
            );
            expect(html).toContain('Saved widget · disconnected');
            expect(html).toContain('Pressing or changing these controls has no effect');
            expect(html).not.toMatch(/<input(?![^>]*disabled)/);
            expect(html).not.toMatch(/<select(?![^>]*disabled)/);
            expect(html).not.toMatch(/<button(?![^>]*disabled)(?![^>]*nuke-notebook-saved-widget-link)/);
        }
    });
});
