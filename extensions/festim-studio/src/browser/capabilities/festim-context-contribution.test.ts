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
import { Emitter } from '@theia/core/lib/common/event';
import type { NukeCapabilityContextContribution } from 'nuke-core/lib/common/nuke-capability-protocol';
import { FestimActiveCase } from './festim-capabilities';
import { FESTIM_CONTEXT_DOCUMENT_KIND, FestimContextContribution } from './festim-context-contribution';
import { FestimUiContextService } from './festim-ui-context-service';

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: class FileService {} }));

class FakeStateManager {
    projectPath?: string;
    hasProject = false;
    isDirty = false;
    private readonly projectPathEmitter = new Emitter<string | undefined>();
    private readonly dirtyEmitter = new Emitter<boolean>();

    readonly onProjectPathChange = this.projectPathEmitter.event;
    readonly onDirtyChange = this.dirtyEmitter.event;

    setProject(projectPath: string | undefined, hasProject: boolean): void {
        this.projectPath = projectPath;
        this.hasProject = hasProject;
        this.projectPathEmitter.fire(projectPath);
    }

    setDirty(dirty: boolean): void {
        this.isDirty = dirty;
        this.dirtyEmitter.fire(dirty);
    }
}

function harness(): {
    contribution: FestimContextContribution;
    activeCase: FestimActiveCase;
    uiContext: FestimUiContextService;
    stateManager: FakeStateManager;
} {
    const activeCase = new FestimActiveCase();
    const uiContext = new FestimUiContextService();
    const stateManager = new FakeStateManager();
    const contribution = new FestimContextContribution(
        activeCase,
        uiContext,
        stateManager as unknown as ConstructorParameters<typeof FestimContextContribution>[2]
    );
    return { contribution, activeCase, uiContext, stateManager };
}

describe('FestimContextContribution', () => {
    it('publishes the active extension and gates an empty FESTIM surface', () => {
        const { contribution } = harness();
        expect(contribution.getContext()).toEqual({
            activeExtension: 'festim-studio',
            hasFestimCase: false
        });
    });

    it('publishes the saved project, dirty flag, tab, run, validation, and selection', () => {
        const { contribution, uiContext, stateManager } = harness();
        stateManager.setProject('/workspace/case.nuke-festim', true);
        stateManager.setDirty(true);
        uiContext.setActiveTab({ id: 'results', label: 'Results' });
        uiContext.setActivePath('materials.1.d0');
        uiContext.setRunState('failed');
        uiContext.setValidationSummary({ errors: 1, warnings: 2, valid: false });
        uiContext.setSelection([{ kind: 'finding', id: 'missing-diffusion', label: 'Missing D0' }]);

        expect(contribution.getContext()).toEqual({
            activeExtension: 'festim-studio',
            activeFestimCase: '/workspace/case.nuke-festim',
            hasFestimCase: true,
            activeDocument: {
                kind: FESTIM_CONTEXT_DOCUMENT_KIND,
                path: '/workspace/case.nuke-festim',
                dirty: true
            },
            activeTab: { id: 'results', label: 'Results' },
            activePath: 'materials.1.d0',
            runState: 'failed',
            validationSummary: { errors: 1, warnings: 2, valid: false },
            selection: [{ kind: 'finding', id: 'missing-diffusion', label: 'Missing D0' }]
        });
    });

    it('omits activeDocument for an unsaved project but keeps hasFestimCase true', () => {
        const { contribution, stateManager } = harness();
        stateManager.setProject(undefined, true);
        expect(contribution.getContext()).toMatchObject({
            activeExtension: 'festim-studio',
            hasFestimCase: true
        });
        expect(contribution.getContext().activeDocument).toBeUndefined();
        expect(contribution.getContext().activeFestimCase).toBeUndefined();
    });

    it('forwards project, dirty, and UI change signals and disposes them together', () => {
        const { contribution, uiContext, stateManager } = harness();
        const listener = vi.fn();
        const subscription = contribution.onDidChangeContext!(listener);

        stateManager.setProject('/workspace/case.nuke-festim', true);
        stateManager.setDirty(true);
        uiContext.setActiveTab({ id: 'mesh' });
        expect(listener).toHaveBeenCalledTimes(3);

        subscription.dispose();
        stateManager.setDirty(false);
        uiContext.setRunState('succeeded');
        expect(listener).toHaveBeenCalledTimes(3);
    });

    it('merges last-wins with other contributions without dropping their keys', async () => {
        const { contribution } = harness();
        const other: NukeCapabilityContextContribution = {
            getContext: () => ({
                activeExtension: 'nuke-cad',
                activeDataset: '/workspace/data/run.h5',
                hasDagmcViewer: true
            })
        };
        const otherContext = await other.getContext();
        const context = { ...otherContext, ...contribution.getContext() };
        expect(context.activeExtension).toBe('festim-studio');
        expect(context.activeDataset).toBe('/workspace/data/run.h5');
        expect(context.hasDagmcViewer).toBe(true);
        expect(context.hasFestimCase).toBe(false);
    });
});
