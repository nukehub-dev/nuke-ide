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

/**
 * Tests OpenMC context gating: the neutral UI fields appear only while an
 * OpenMC widget is active, and the legacy project key stays available for
 * capability preconditions.
 */

import { describe, expect, it, vi } from 'vitest';
import { Emitter } from '@theia/core/lib/common/event';
import type { OpenMCStateManager } from '../openmc-state-manager';
import { OpenMCContextContribution } from './openmc-capabilities';
import { OpenMCActiveWidgetProvider, OpenMCUiContextService } from './openmc-ui-context-service';

// Keep the suite in the Node environment: these services pull in browser DOM modules.
vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));
vi.mock('../openmc-state-manager', () => ({ OpenMCStateManager: class OpenMCStateManager {} }));
vi.mock('../services/openmc-environment-service', () => ({ OpenMCEnvironmentService: class OpenMCEnvironmentService {} }));
vi.mock('../widgets/simulation-dashboard/simulation-runner', () => ({ OpenMCSimulationRunner: class OpenMCSimulationRunner {} }));
vi.mock('../xml-generator/xml-generation-service', () => ({ OpenMCXMLGenerationService: class OpenMCXMLGenerationService {} }));

class FakeStateManager {
    dirty = false;
    protected readonly projectPathEmitter = new Emitter<string | undefined>();
    protected readonly dirtyEmitter = new Emitter<boolean>();

    readonly onProjectPathChange = this.projectPathEmitter.event;
    readonly onDirtyChange = this.dirtyEmitter.event;

    constructor(public projectPathValue?: string) {}

    get projectPath(): string | undefined {
        return this.projectPathValue;
    }

    get isDirty(): boolean {
        return this.dirty;
    }

    setProjectPath(value: string | undefined): void {
        this.projectPathValue = value;
        this.projectPathEmitter.fire(value);
    }

    setDirty(value: boolean): void {
        this.dirty = value;
        this.dirtyEmitter.fire(value);
    }
}

class FakeShell {
    activeWidget?: { id: string };
    protected readonly activeWidgetEmitter = new Emitter<void>();
    readonly onDidChangeActiveWidget = this.activeWidgetEmitter.event;

    setActiveWidget(id: string | undefined): void {
        this.activeWidget = id === undefined ? undefined : { id };
        this.activeWidgetEmitter.fire();
    }
}

interface Harness {
    state: FakeStateManager;
    shell: FakeShell;
    service: OpenMCUiContextService;
    contribution: OpenMCContextContribution;
}

function createHarness(projectPath?: string): Harness {
    const state = new FakeStateManager(projectPath);
    const shell = new FakeShell();
    const service = new OpenMCUiContextService(state as unknown as OpenMCStateManager);
    const contribution = new OpenMCContextContribution(
        state as unknown as OpenMCStateManager,
        service,
        shell as unknown as OpenMCActiveWidgetProvider
    );
    return { state, shell, service, contribution };
}

describe('OpenMCContextContribution', () => {
    it('publishes the legacy project key only when no OpenMC surface is active', () => {
        const { contribution } = createHarness('/workspace/pincell.nuke-openmc');
        expect(contribution.getContext()).toEqual({ activeOpenmcProject: '/workspace/pincell.nuke-openmc' });
    });

    it('publishes the dashboard document, tab, run state, and validation summary', () => {
        const { state, shell, service, contribution } = createHarness('/workspace/pincell.nuke-openmc');
        service.setActiveTab('dashboard', { id: 'settings', label: 'Settings' });
        service.setSelection('dashboard', [{ kind: 'material', id: 1, label: 'Water' }]);
        service.setActivePath('dashboard', 'openmc://material/1');
        service.setRunState('dashboard', 'succeeded');
        service.setValidationSummary('dashboard', { errors: 0, warnings: 2, valid: true });
        shell.setActiveWidget('openmc-simulation-dashboard');

        expect(contribution.getContext()).toEqual({
            activeOpenmcProject: '/workspace/pincell.nuke-openmc',
            activeExtension: 'openmc-studio',
            activeDocument: { kind: 'nuke-openmc', path: '/workspace/pincell.nuke-openmc', dirty: false },
            activeTab: { id: 'settings', label: 'Settings' },
            activePath: 'openmc://material/1',
            selection: [{ kind: 'material', id: 1, label: 'Water' }],
            runState: 'succeeded',
            validationSummary: { errors: 0, warnings: 2, valid: true }
        });

        state.setDirty(true);
        expect(contribution.getContext().activeDocument?.dirty).toBe(true);
    });

    it('does not invent a document path for an unsaved project', () => {
        const { shell, service, contribution } = createHarness();
        service.setActiveTab('csg-builder', { id: 'cells', label: 'Cells' });
        shell.setActiveWidget('openmc-csg-builder');

        const context = contribution.getContext();
        expect(context).toHaveProperty('activeOpenmcProject', undefined);
        expect(context).toMatchObject({
            activeExtension: 'openmc-studio',
            activeTab: { id: 'cells', label: 'Cells' }
        });
        expect(context.activeDocument).toBeUndefined();
    });

    it('publishes only the active surface fields so another widget cannot clobber them', () => {
        const { shell, service, contribution } = createHarness('/workspace/pincell.nuke-openmc');
        service.setActiveTab('dashboard', { id: 'settings' });
        service.setRunState('dashboard', 'running');
        service.setValidationSummary('dashboard', { errors: 1, warnings: 0, valid: false });
        service.setActiveTab('csg-builder', { id: 'cells', label: 'Cells' });
        service.setSelection('csg-builder', [{ kind: 'cell', id: 4 }]);
        service.setActivePath('csg-builder', 'openmc://cell/4');
        shell.setActiveWidget('openmc-csg-builder');

        expect(contribution.getContext()).toEqual({
            activeOpenmcProject: '/workspace/pincell.nuke-openmc',
            activeExtension: 'openmc-studio',
            activeDocument: { kind: 'nuke-openmc', path: '/workspace/pincell.nuke-openmc', dirty: false },
            activeTab: { id: 'cells', label: 'Cells' },
            activePath: 'openmc://cell/4',
            selection: [{ kind: 'cell', id: 4 }]
        });

        shell.setActiveWidget('some-cad-widget');
        expect(contribution.getContext()).toEqual({ activeOpenmcProject: '/workspace/pincell.nuke-openmc' });
    });

    it('never publishes other domains or the visualizer dataset', () => {
        const { shell, service, contribution } = createHarness('/workspace/pincell.nuke-openmc');
        service.setActiveTab('dagmc-editor', { id: 'volumes', label: 'Volumes' });
        service.setSelection('dagmc-editor', [{ kind: 'dagmc-volume', id: 3, label: 'Volume #3' }]);
        shell.setActiveWidget('openmc-dagmc-editor');

        const context = contribution.getContext();
        expect(context).not.toHaveProperty('activeCadDocument');
        expect(context).not.toHaveProperty('activeFestimCase');
        expect(context).not.toHaveProperty('activeDataset');
    });

    it('fires when the project, UI snapshot, or active widget changes and stops after dispose', () => {
        const { state, shell, service, contribution } = createHarness('/workspace/pincell.nuke-openmc');
        let changes = 0;
        const listener = contribution.onDidChangeContext(() => {
            changes += 1;
        });

        state.setProjectPath('/workspace/other.nuke-openmc');
        expect(changes).toBe(1);

        state.setDirty(true);
        expect(changes).toBe(2);

        service.setActiveTab('dashboard', { id: 'settings' });
        expect(changes).toBe(3);

        shell.setActiveWidget('openmc-simulation-dashboard');
        expect(changes).toBe(4);

        listener.dispose();
        state.setProjectPath('/workspace/third.nuke-openmc');
        service.setRunState('dashboard', 'running');
        expect(changes).toBe(4);

        service.dispose();
    });
});
