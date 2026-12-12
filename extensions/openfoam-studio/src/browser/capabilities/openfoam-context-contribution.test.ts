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
import { createDefaultOpenFOAMState } from '../../common/openfoam-state-schema';
import type { OpenFOAMCaseState } from '../../common/openfoam-state-schema';
import type { OpenFOAMStateManager } from '../openfoam-state-manager';
import { OpenFOAMContextContribution } from './openfoam-context-contribution';
import { OpenFOAMUiContextService } from './openfoam-ui-context-service';

vi.mock('@theia/filesystem/lib/browser/file-service', () => ({ FileService: Symbol('FileService') }));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: Symbol('WorkspaceService') }));

interface FakeStateManager {
    manager: OpenFOAMStateManager;
    state: OpenFOAMCaseState;
    projectPath?: string;
    dirty: boolean;
    fireState(): void;
    firePath(): void;
    fireDirty(): void;
}

function fakeStateManager(projectPath?: string): FakeStateManager {
    const stateEmitter = new Emitter<OpenFOAMCaseState>();
    const pathEmitter = new Emitter<string | undefined>();
    const dirtyEmitter = new Emitter<boolean>();
    const fake: FakeStateManager = {
        state: createDefaultOpenFOAMState(),
        projectPath,
        dirty: false,
        fireState: () => stateEmitter.fire(createDefaultOpenFOAMState()),
        firePath: () => pathEmitter.fire(fake.projectPath),
        fireDirty: () => dirtyEmitter.fire(fake.dirty),
        manager: undefined as unknown as OpenFOAMStateManager
    };
    fake.manager = {
        get hasProject() {
            return true;
        },
        get projectPath() {
            return fake.projectPath;
        },
        get dirty() {
            return fake.dirty;
        },
        getState: () => JSON.parse(JSON.stringify(fake.state)) as OpenFOAMCaseState,
        onStateChange: stateEmitter.event,
        onProjectPathChange: pathEmitter.event,
        onDirtyChange: dirtyEmitter.event
    } as unknown as OpenFOAMStateManager;
    return fake;
}

describe('OpenFOAMContextContribution', () => {
    it('returns an empty context while the dashboard is hidden', () => {
        const state = fakeStateManager('/workspace/case.nuke-openfoam');
        const uiContext = new OpenFOAMUiContextService();
        const contribution = new OpenFOAMContextContribution(state.manager, uiContext);
        expect(contribution.getContext()).toEqual({});
        uiContext.dispose();
    });

    it('publishes the active extension, saved document, tab, run, and validation state', () => {
        const state = fakeStateManager('/workspace/case.nuke-openfoam');
        const uiContext = new OpenFOAMUiContextService();
        const contribution = new OpenFOAMContextContribution(state.manager, uiContext);
        uiContext.publish({
            dashboardVisible: true,
            activeTab: { id: 'results', label: 'Results' },
            runState: 'succeeded',
            validationSummary: { errors: 0, warnings: 1, valid: true }
        });

        expect(contribution.getContext()).toEqual({
            activeExtension: 'openfoam-studio',
            activeDocument: { kind: 'nuke-openfoam', path: '/workspace/case.nuke-openfoam', dirty: false },
            activeTab: { id: 'results', label: 'Results' },
            runState: 'succeeded',
            validationSummary: { errors: 0, warnings: 1, valid: true }
        });
        uiContext.dispose();
    });

    it('omits activeDocument for an unsaved project', () => {
        const state = fakeStateManager(undefined);
        const uiContext = new OpenFOAMUiContextService();
        const contribution = new OpenFOAMContextContribution(state.manager, uiContext);
        uiContext.publish({ dashboardVisible: true, activeTab: { id: 'case', label: 'Case' } });

        expect(contribution.getContext()).toEqual({
            activeExtension: 'openfoam-studio',
            activeTab: { id: 'case', label: 'Case' }
        });
        uiContext.dispose();
    });

    it('forwards UI, state, path, and dirty changes', () => {
        const state = fakeStateManager('/workspace/case.nuke-openfoam');
        const uiContext = new OpenFOAMUiContextService();
        const contribution = new OpenFOAMContextContribution(state.manager, uiContext);
        const listener = vi.fn();
        const subscription = contribution.onDidChangeContext?.(listener);

        uiContext.publish({ dashboardVisible: true });
        state.fireState();
        state.firePath();
        state.fireDirty();
        expect(listener).toHaveBeenCalledTimes(4);

        subscription?.dispose();
        uiContext.requestSessionReset();
        expect(listener).toHaveBeenCalledTimes(4);
        uiContext.dispose();
    });
});
