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
 * Tests the bounded OpenMC UI context store against a fake state manager: no
 * Theia boot and no DOM.
 */

import { describe, expect, it, vi } from 'vitest';
import { Emitter } from '@theia/core/lib/common/event';
import type { OpenMCStateManager } from '../openmc-state-manager';
import {
    OPENMC_UI_CONTEXT_MAX_LABEL,
    OPENMC_UI_CONTEXT_MAX_SELECTION,
    OpenMCUiContextService,
    openMCUiSurfaceForWidgetId,
    runStateForSimulationStatus,
    summarizeValidationIssues
} from './openmc-ui-context-service';

// The service imports the state manager for DI only; keep the suite in Node.
vi.mock('../openmc-state-manager', () => ({ OpenMCStateManager: class OpenMCStateManager {} }));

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

function createService(projectPath?: string): { state: FakeStateManager; service: OpenMCUiContextService } {
    const state = new FakeStateManager(projectPath);
    const service = new OpenMCUiContextService(state as unknown as OpenMCStateManager);
    return { state, service };
}

describe('OpenMCUiContextService', () => {
    it('maps widget ids to surfaces', () => {
        expect(openMCUiSurfaceForWidgetId('openmc-simulation-dashboard')).toBe('dashboard');
        expect(openMCUiSurfaceForWidgetId('openmc-csg-builder')).toBe('csg-builder');
        expect(openMCUiSurfaceForWidgetId('openmc-dagmc-editor')).toBe('dagmc-editor');
        expect(openMCUiSurfaceForWidgetId('openmc-tally-configurator')).toBe('tally-configurator');
        expect(openMCUiSurfaceForWidgetId('openmc-simulation-comparison')).toBe('comparison');
        expect(openMCUiSurfaceForWidgetId('other-widget')).toBeUndefined();
        expect(openMCUiSurfaceForWidgetId(undefined)).toBeUndefined();
    });

    it('publishes the saved project document and omits it for an unsaved project', () => {
        const { state, service } = createService('/workspace/pincell.nuke-openmc');
        expect(service.getSnapshot('dashboard').activeDocument).toEqual({
            kind: 'nuke-openmc',
            path: '/workspace/pincell.nuke-openmc',
            dirty: false
        });

        state.setDirty(true);
        expect(service.getSnapshot('dashboard').activeDocument?.dirty).toBe(true);

        state.setProjectPath(undefined);
        expect(service.getSnapshot('dashboard').activeDocument).toBeUndefined();
        service.dispose();
    });

    it('keeps each surface isolated and never leaks run or validation fields', () => {
        const { service } = createService();
        service.setActiveTab('dashboard', { id: 'settings', label: 'Settings' });
        service.setRunState('dashboard', 'running');
        service.setValidationSummary('dashboard', { errors: 2, warnings: 1, valid: false });
        service.setActiveTab('csg-builder', { id: 'cells', label: 'Cells' });
        service.setSelection('csg-builder', [{ kind: 'cell', id: 7, label: 'Cell #7' }]);
        service.setActivePath('csg-builder', 'openmc://cell/7');

        expect(service.getSnapshot('dashboard')).toEqual({
            activeTab: { id: 'settings', label: 'Settings' },
            runState: 'running',
            validationSummary: { errors: 2, warnings: 1, valid: false }
        });
        expect(service.getSnapshot('csg-builder')).toEqual({
            activeTab: { id: 'cells', label: 'Cells' },
            activePath: 'openmc://cell/7',
            selection: [{ kind: 'cell', id: 7, label: 'Cell #7' }]
        });
        expect(service.getSnapshot('dagmc-editor')).toEqual({});
        service.dispose();
    });

    it('bounds selection length, labels, and metadata', () => {
        const { service } = createService();
        const selection = Array.from({ length: OPENMC_UI_CONTEXT_MAX_SELECTION + 5 }, (_, index) => ({
            kind: 'tally',
            id: index + 1,
            label: `Tally ${index + 1}`,
            metadata: { index, enabled: true, note: 'x'.repeat(500) }
        }));
        service.setSelection('dashboard', [...selection, { kind: '', id: 1 }, { kind: 'broken', id: Number.NaN }]);

        const published = service.getSnapshot('dashboard').selection ?? [];
        expect(published).toHaveLength(OPENMC_UI_CONTEXT_MAX_SELECTION);
        expect(published[0].label).toBe('Tally 1');
        expect(published[0].metadata).toEqual({ index: 0, enabled: true, note: 'x'.repeat(128) });

        service.setSelection('dashboard', [{ kind: 'material', id: 1, label: 'x'.repeat(500) }]);
        expect(service.getSnapshot('dashboard').selection?.[0].label).toHaveLength(OPENMC_UI_CONTEXT_MAX_LABEL);
        service.dispose();
    });

    it('drops unknown run states and clamps validation counts', () => {
        const { service } = createService();
        service.setRunState('dashboard', 'running');
        expect(service.getSnapshot('dashboard').runState).toBe('running');

        service.setRunState('dashboard', 'paused' as never);
        expect(service.getSnapshot('dashboard').runState).toBeUndefined();

        service.setValidationSummary('dashboard', { errors: -3, warnings: 2.8, valid: false });
        expect(service.getSnapshot('dashboard').validationSummary).toEqual({ errors: 0, warnings: 2, valid: false });
        service.dispose();
    });

    it('drops unknown tabs and sanitizes the domain path', () => {
        const { service } = createService();
        service.setActiveTab('dashboard', { id: '  ', label: 'Missing' });
        expect(service.getSnapshot('dashboard').activeTab).toBeUndefined();

        service.setActiveTab('dashboard', { id: 'settings', label: 'x'.repeat(500) });
        expect(service.getSnapshot('dashboard').activeTab?.label).toHaveLength(OPENMC_UI_CONTEXT_MAX_LABEL);

        service.setActivePath('dashboard', 'openmc://material/1\u0000');
        expect(service.getSnapshot('dashboard').activePath).toBe('openmc://material/1');
        service.dispose();
    });

    it('fires onDidChange only when the bounded snapshot changes', () => {
        const { state, service } = createService();
        let changes = 0;
        const listener = service.onDidChange(() => {
            changes += 1;
        });

        service.setActiveTab('dashboard', { id: 'settings', label: 'Settings' });
        service.setActiveTab('dashboard', { id: 'settings', label: 'Settings' });
        expect(changes).toBe(1);

        state.setProjectPath('/workspace/pincell.nuke-openmc');
        expect(changes).toBe(2);

        service.clear('dashboard');
        service.clear('dashboard');
        expect(changes).toBe(3);

        listener.dispose();
        service.dispose();
    });

    it('maps runner statuses and validation issues', () => {
        expect(runStateForSimulationStatus(undefined)).toBe('idle');
        expect(runStateForSimulationStatus('starting')).toBe('running');
        expect(runStateForSimulationStatus('paused')).toBe('running');
        expect(runStateForSimulationStatus('completed')).toBe('succeeded');
        expect(runStateForSimulationStatus('failed')).toBe('failed');
        expect(runStateForSimulationStatus('cancelled')).toBe('cancelled');

        expect(
            summarizeValidationIssues([
                { severity: 'error', category: 'geometry', message: 'bad' },
                { severity: 'warning', category: 'materials', message: 'hmm' },
                { severity: 'info', category: 'general', message: 'note' }
            ])
        ).toEqual({ errors: 1, warnings: 1, valid: false });
        expect(summarizeValidationIssues([])).toEqual({ errors: 0, warnings: 0, valid: true });
    });
});
