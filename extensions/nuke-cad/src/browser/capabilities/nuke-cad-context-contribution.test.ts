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

import { describe, expect, it, vi } from 'vitest';

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));

import { Event } from '@theia/core/lib/common/event';
import type { CadModel, NukeCadStateManager } from '../state/nuke-cad-state-manager';
import { NukeCadContextContribution } from './nuke-cad-capabilities';
import type { NukeCadActiveWidgetProvider, NukeCadUiContextService, NukeCadUiContextSnapshot } from './nuke-cad-ui-context-service';

const DOCUMENT_PATH = '/workspace/part.py';

interface Harness {
    contribution: NukeCadContextContribution;
    setActiveWidget: (id: string | undefined) => void;
    setSnapshot: (snapshot: NukeCadUiContextSnapshot) => void;
}

function createHarness(initial: { model?: CadModel; widgetId?: string; snapshot?: NukeCadUiContextSnapshot } = {}): Harness {
    let model = initial.model;
    let activeWidget = initial.widgetId !== undefined ? { id: initial.widgetId } : undefined;
    let snapshot: NukeCadUiContextSnapshot = initial.snapshot ?? {};
    const stateManager = {
        get model(): CadModel | undefined {
            return model;
        },
        get scriptPath(): string | undefined {
            return model?.scriptPath;
        },
        onModelChange: Event.None
    };
    const uiContext = {
        getSnapshot: () => snapshot,
        onDidChange: Event.None
    };
    const shell: NukeCadActiveWidgetProvider = {
        get activeWidget() {
            return activeWidget;
        },
        onDidChangeActiveWidget: Event.None
    };
    const contribution = new NukeCadContextContribution(
        stateManager as unknown as NukeCadStateManager,
        uiContext as unknown as NukeCadUiContextService,
        shell
    );
    return {
        contribution,
        setActiveWidget: (id) => {
            activeWidget = id !== undefined ? { id } : undefined;
        },
        setSnapshot: (next) => {
            snapshot = next;
        }
    };
}

describe('NukeCadContextContribution', () => {
    it('keeps only the legacy script path while another domain is active', () => {
        const harness = createHarness({
            model: { scriptPath: DOCUMENT_PATH, result: { success: true, solidCount: 2 } },
            widgetId: 'festim-dashboard',
            snapshot: {
                activeTab: { id: 'viewport', label: 'Viewport' },
                activePath: 'cad://solid/1',
                selection: [{ kind: 'solid', id: 1 }],
                buildStatus: 'succeeded'
            }
        });

        expect(harness.contribution.getContext()).toEqual({ activeCadDocument: DOCUMENT_PATH });
    });

    it('publishes the neutral CAD surface fields while a CAD widget is active', () => {
        const harness = createHarness({
            model: { scriptPath: DOCUMENT_PATH, result: { success: true, solidCount: 2 } },
            widgetId: 'nuke-cad-viewport-widget',
            snapshot: {
                activeDocument: { kind: 'nuke-cad', path: DOCUMENT_PATH },
                activeTab: { id: 'viewport', label: 'Viewport' },
                activePath: 'cad://solid/1',
                selection: [{ kind: 'solid', id: 1 }],
                buildStatus: 'building'
            }
        });

        expect(harness.contribution.getContext()).toEqual({
            activeCadDocument: DOCUMENT_PATH,
            activeExtension: 'nuke-cad',
            activeDocument: { kind: 'nuke-cad', path: DOCUMENT_PATH },
            activeTab: { id: 'viewport', label: 'Viewport' },
            activePath: 'cad://solid/1',
            selection: [{ kind: 'solid', id: 1 }],
            runState: 'running'
        });
    });

    it('reports an unsaved GUI document without inventing a path', () => {
        const harness = createHarness({
            widgetId: 'nuke-cad-outline-panel-widget',
            snapshot: {
                activeDocument: { kind: 'nuke-cad', dirty: true },
                activeTab: { id: 'outline', label: 'Model Outline' },
                buildStatus: 'idle'
            }
        });

        const context = harness.contribution.getContext();
        expect(context.activeExtension).toBe('nuke-cad');
        expect(context.activeDocument).toBeUndefined();
        expect(context.activeTab).toEqual({ id: 'outline', label: 'Model Outline' });
        expect(context.runState).toBe('idle');
    });

    it('clears the neutral fields again when the CAD surface loses focus', () => {
        const harness = createHarness({
            model: { scriptPath: DOCUMENT_PATH, result: { success: true } },
            widgetId: 'nuke-cad-viewport-widget',
            snapshot: { activeTab: { id: 'viewport' }, buildStatus: 'succeeded' }
        });
        expect(harness.contribution.getContext().activeExtension).toBe('nuke-cad');

        harness.setActiveWidget('openmc-simulation-dashboard');
        expect(harness.contribution.getContext()).toEqual({ activeCadDocument: DOCUMENT_PATH });
    });

    it('maps the failed build status to the neutral failed run state', () => {
        const harness = createHarness({
            model: { scriptPath: DOCUMENT_PATH, result: { success: false } },
            widgetId: 'nuke-cad-viewport-widget',
            snapshot: { buildStatus: 'failed' }
        });

        expect(harness.contribution.getContext().runState).toBe('failed');
    });
});
