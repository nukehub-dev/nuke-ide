// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import * as React from '@theia/core/shared/react';
import { URI } from '@theia/core/lib/common';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));
import type { LiveWidgetState } from '../../common/nuke-notebook-protocol';
import { NotebookLiveWidgetView } from './notebook-live-widget-view';
import type { NotebookLiveWidgetViewProps } from './notebook-live-widget-view';
import { LIVE_WIDGET_ENABLE_WARNING, LIVE_WIDGET_STALE_NOTE } from './notebook-live-widget-model';

const URI_A = new URI('file:///workspace/demo.ipynb');

function slider(overrides: Partial<Extract<LiveWidgetState, { kind: 'slider' }>> = {}): Extract<LiveWidgetState, { kind: 'slider' }> {
    return {
        commId: 'comm-1',
        modelId: 'model-1',
        module: '@jupyter-widgets/controls',
        modelName: 'IntSliderModel',
        moduleVersion: '2.0.0',
        description: 'Level',
        disabled: false,
        revision: 1,
        origin: { runId: 'run-1', cellHandle: 1 },
        kind: 'slider',
        numericKind: 'integer',
        value: 4,
        min: 0,
        max: 10,
        step: 2,
        ...overrides
    };
}

function checkbox(overrides: Partial<Extract<LiveWidgetState, { kind: 'checkbox' }>> = {}): Extract<LiveWidgetState, { kind: 'checkbox' }> {
    return {
        commId: 'comm-cb',
        modelId: 'model-cb',
        module: '@jupyter-widgets/controls',
        modelName: 'CheckboxModel',
        moduleVersion: '2.0.0',
        description: 'Enable',
        disabled: false,
        revision: 1,
        origin: { runId: 'run-1', cellHandle: 1 },
        kind: 'checkbox',
        value: true,
        ...overrides
    };
}

function dropdown(overrides: Partial<Extract<LiveWidgetState, { kind: 'dropdown' }>> = {}): Extract<LiveWidgetState, { kind: 'dropdown' }> {
    return {
        commId: 'comm-dd',
        modelId: 'model-dd',
        module: '@jupyter-widgets/controls',
        modelName: 'DropdownModel',
        moduleVersion: '2.0.0',
        description: 'Material',
        disabled: false,
        revision: 1,
        origin: { runId: 'run-1', cellHandle: 1 },
        kind: 'dropdown',
        options: [
            { label: 'Water', value: 0 },
            { label: 'Concrete', value: 1 }
        ],
        value: 1,
        selectedIndex: 1,
        ...overrides
    };
}

function button(overrides: Partial<Extract<LiveWidgetState, { kind: 'button' }>> = {}): Extract<LiveWidgetState, { kind: 'button' }> {
    return {
        commId: 'comm-btn',
        modelId: 'model-btn',
        module: '@jupyter-widgets/controls',
        modelName: 'ButtonModel',
        moduleVersion: '2.0.0',
        description: 'Run callback',
        disabled: false,
        revision: 1,
        origin: { runId: 'run-1', cellHandle: 1 },
        kind: 'button',
        ...overrides
    };
}

function render(props: Partial<NotebookLiveWidgetViewProps> & { widget: LiveWidgetState }): string {
    return renderToStaticMarkup(
        React.createElement(NotebookLiveWidgetView, {
            notebookUri: URI_A,
            outputIdentity: { documentKey: 'doc-1', cellHandle: 1, outputId: 'out-1' },
            modelId: props.widget.modelId,
            enabled: true,
            sessionStatus: 'ready',
            trusted: true,
            onCopyText: () => undefined,
            onShowInResults: () => undefined,
            ...props
        })
    );
}

describe('NotebookLiveWidgetView SSR', () => {
    it('renders native accessible live controls visibly labeled as live', () => {
        const sliderHtml = render({ widget: slider() });
        expect(sliderHtml).toContain('Live · changes can run Python');
        expect(sliderHtml).toContain('aria-label="Live IntSliderModel control"');
        expect(sliderHtml).toContain('type="range"');
        expect(sliderHtml).toMatch(/type="range"[^>]*min="0"[^>]*max="10"[^>]*step="2"/);
        expect(sliderHtml).toContain('aria-label="Level"');
        expect(sliderHtml).toContain('aria-valuetext="4"');
        expect(sliderHtml).not.toMatch(/type="range"[^>]*disabled/);
        expect(sliderHtml).toContain(LIVE_WIDGET_STALE_NOTE);

        const checkboxHtml = render({ widget: checkbox() });
        expect(checkboxHtml).toContain('type="checkbox"');
        expect(checkboxHtml).toMatch(/type="checkbox"[^>]*checked/);
        expect(checkboxHtml).toContain('Enable');

        const dropdownHtml = render({ widget: dropdown() });
        expect(dropdownHtml).toContain('<select');
        expect(dropdownHtml).toContain('Concrete');
        expect(dropdownHtml).toMatch(/<option value="1" selected="">Concrete<\/option>/);

        const buttonHtml = render({ widget: button() });
        expect(buttonHtml).toContain('Run callback');
        expect(buttonHtml).toMatch(/<button type="button"[^>]*class="nuke-notebook-live-widget-control-button"/);
    });

    it('requires an explicit opt-in with warning text before exposing any control', () => {
        const html = render({ widget: slider(), enabled: false });
        expect(html).toContain('Enable live controls');
        expect(html).toContain(LIVE_WIDGET_ENABLE_WARNING);
        expect(html).toContain('No live controls are active until you enable them.');
        expect(html).not.toContain('type="range"');
        expect(html).not.toContain('type="checkbox"');
        expect(html).not.toContain('<select');
        expect(html).not.toContain('nuke-notebook-live-widget-control-button');
    });

    it('renders disabled controls with explicit reasons while busy or author-disabled', () => {
        const busyHtml = render({ widget: slider(), sessionStatus: 'busy' });
        expect(busyHtml).toMatch(/type="range"[^>]*disabled/);
        expect(busyHtml).toContain('Kernel is busy. Controls resume when idle.');
        const authorDisabled = render({ widget: checkbox({ disabled: true }) });
        expect(authorDisabled).toMatch(/type="checkbox"[^>]*disabled/);
        expect(authorDisabled).toContain('This widget is disabled by the notebook author.');
        const waitingInput = render({ widget: checkbox(), pendingInput: true });
        expect(waitingInput).toMatch(/type="checkbox"[^>]*disabled/);
        expect(waitingInput).toContain('Kernel is waiting for input. Controls resume when the prompt is answered.');
        const localBusy = render({ widget: dropdown(), busyActivity: true });
        expect(localBusy).toMatch(/<select[^>]*disabled/);
        expect(localBusy).toContain('Kernel is busy. Controls resume when idle.');
    });

    it('renders no live controls for untrusted workspaces or mismatched model ids', () => {
        const untrusted = render({ widget: slider(), trusted: false });
        expect(untrusted).toContain('trusted workspace');
        expect(untrusted).not.toContain('type="range"');
        expect(untrusted).not.toContain('Enable live controls');

        const mismatch = render({ widget: slider(), modelId: 'different-model' });
        expect(mismatch).toContain('does not match the live kernel model');
        expect(mismatch).toMatch(/type="range"[^>]*disabled/);
        expect(mismatch).not.toContain('Live · changes can run Python');
        expect(mismatch).toContain('Saved widget · disconnected');
    });

    it('falls back to the passive mirror when the host disallows a duplicate live control', () => {
        const html = render({ widget: slider(), allowLiveControl: false });
        expect(html).toContain('Saved widget · disconnected');
        expect(html).toContain('type="range"');
        expect(html).toMatch(/type="range"[^>]*disabled/);
        expect(html).not.toContain('Live · changes can run Python');
        expect(html).not.toContain('Enable live controls');
    });

    it('reflects reduced motion, actions and pending data attributes in markup', () => {
        const html = render({ widget: slider(), reducedMotion: true });
        expect(html).toContain('nuke-notebook-live-widget-reduced-motion');
        expect(html).toContain('data-reduced-motion="true"');
        expect(html).toContain('Copy text');
        expect(html).toContain('Show in Results');
        expect(html).toContain('aria-live="polite"');
    });
});
