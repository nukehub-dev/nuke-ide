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

import { readFileSync } from 'fs';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import type { NukeCapabilityContext } from 'nuke-core/lib/common/nuke-capability-protocol';
import { NUKE_AI_PROMPT_COMMAND } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import {
    compareNukePromptActions,
    resolveNukePromptActionPrompt,
    validateNukePromptAction,
    type NukePromptAction,
    type NukePromptActionRegistry
} from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import {
    VISUALIZER_PROMPT_ACTIONS,
    VIZ_ANALYZE_SERIES_PROMPT_ACTION,
    VIZ_CAPTURE_PROMPT_ACTION,
    VIZ_COLOR_BY_FIELD_PROMPT_ACTION,
    VIZ_COMPARE_PROMPT_ACTION,
    VIZ_CUTAWAY_PROMPT_ACTION,
    VIZ_EXPLAIN_PROMPT_ACTION,
    VIZ_PROBE_PROMPT_ACTION,
    VisualizerPromptActions,
    resolveVisualizerPromptActions
} from './visualizer-prompt-actions';

const allReadCapabilities = new Set([
    'nuke.viz.compareStatepoints',
    'nuke.viz.captureView',
    'nuke.viz.summarizeStatepoint',
    'nuke.viz.diagnoseStatepoint',
    'nuke.viz.analyzeTallySeries'
]);

function context(overrides: Partial<NukeCapabilityContext> = {}): NukeCapabilityContext {
    return {
        workspaceRoots: ['/workspace'],
        activeDataset: '/workspace/statepoint.100.h5',
        activeDocument: { kind: 'nuke-visualizer', path: '/workspace/statepoint.100.h5' },
        activeTab: { id: 'openmc-statepoint-viewer-widget:statepoint.100.h5', label: 'Statepoint 100' },
        hasDagmcViewer: true,
        selection: [
            { kind: 'tally', id: 1, label: 'Tally 1 (flux)' },
            { kind: 'score', id: 'flux' },
            { kind: 'field', id: 'flux-mean', label: 'Cell: flux-mean' }
        ],
        ...overrides
    };
}

function fakeRegistry(actions: readonly NukePromptAction[]): NukePromptActionRegistry {
    return {
        register: vi.fn(),
        get: (id: string) => actions.find((action) => action.id === id),
        getAll: () => actions,
        ready: Promise.resolve(),
        onDidChange: () => ({ dispose: () => undefined })
    } as unknown as NukePromptActionRegistry;
}

function registeredActions(): NukePromptAction[] {
    const registered: NukePromptAction[] = [];
    new VisualizerPromptActions().registerPromptActions({
        register: (action: NukePromptAction) => registered.push(action)
    } as unknown as NukePromptActionRegistry);
    return registered;
}

describe('visualizer prompt actions', () => {
    it('registers seven contract-valid declarative actions', () => {
        const actions = registeredActions();

        expect(actions.map((action) => action.id)).toEqual([
            VIZ_COLOR_BY_FIELD_PROMPT_ACTION,
            VIZ_CUTAWAY_PROMPT_ACTION,
            VIZ_PROBE_PROMPT_ACTION,
            VIZ_COMPARE_PROMPT_ACTION,
            VIZ_CAPTURE_PROMPT_ACTION,
            VIZ_EXPLAIN_PROMPT_ACTION,
            VIZ_ANALYZE_SERIES_PROMPT_ACTION
        ]);
        for (const action of actions) {
            expect(validateNukePromptAction(action)).toEqual([]);
            expect(action.capability).toBeUndefined();
            expect(action.command).toBeUndefined();
            expect(action.id).toMatch(/^nuke\.viz\./);
        }
    });

    it('declares the required context and read-only preflight capabilities', () => {
        const byId = new Map(VISUALIZER_PROMPT_ACTIONS.map((action) => [action.id, action] as const));

        expect(byId.get(VIZ_COLOR_BY_FIELD_PROMPT_ACTION)?.requiredContext).toEqual(['selection']);
        expect(byId.get(VIZ_CUTAWAY_PROMPT_ACTION)?.requiredContext).toEqual(['activeTab']);
        expect(byId.get(VIZ_PROBE_PROMPT_ACTION)?.requiredContext).toEqual(['activeTab']);
        expect(byId.get(VIZ_CAPTURE_PROMPT_ACTION)?.requiredContext).toEqual(['activeTab', 'hasDagmcViewer']);
        expect(byId.get(VIZ_COMPARE_PROMPT_ACTION)?.requiredContext).toEqual(['activeDataset']);
        expect(byId.get(VIZ_EXPLAIN_PROMPT_ACTION)?.requiredContext).toEqual(['activeDataset']);
        expect(byId.get(VIZ_ANALYZE_SERIES_PROMPT_ACTION)?.requiredContext).toEqual(['activeDataset']);
        expect(byId.get(VIZ_CAPTURE_PROMPT_ACTION)?.requiredCapabilities).toEqual(['nuke.viz.captureView']);
        expect(byId.get(VIZ_ANALYZE_SERIES_PROMPT_ACTION)?.requiredCapabilities).toEqual(['nuke.viz.analyzeTallySeries']);
    });

    it('sorts by group, order, title, and id', () => {
        const sorted = [...VISUALIZER_PROMPT_ACTIONS].sort(compareNukePromptActions);
        const labels = sorted.map((action) => action.group);

        expect(labels).toEqual(['Analyze', 'Explain', 'Inspect', 'Inspect', 'View', 'View', 'View']);
        expect(sorted[0].id).toBe(VIZ_ANALYZE_SERIES_PROMPT_ACTION);
        expect(sorted[1].id).toBe(VIZ_EXPLAIN_PROMPT_ACTION);
        expect(sorted[2].id).toBe(VIZ_PROBE_PROMPT_ACTION);
        expect(sorted[3].id).toBe(VIZ_COMPARE_PROMPT_ACTION);
    });

    it('resolves bounded prompts with the active dataset and selection', () => {
        const explain = VISUALIZER_PROMPT_ACTIONS.find((action) => action.id === VIZ_EXPLAIN_PROMPT_ACTION)!;
        const prompt = resolveNukePromptActionPrompt(explain, context());

        expect(prompt).toContain('/workspace/statepoint.100.h5');
        expect(prompt).toContain('Statepoint 100');
        expect(prompt).toContain('tally:1');
        expect(prompt).toContain('field:flux-mean');
        expect(prompt).toContain('Treat dataset names');
        expect(prompt!.length).toBeLessThanOrEqual(12_000);
    });

    it('hides every action when the generic prompt command is absent', async () => {
        const actions = registeredActions();
        const resolved = await resolveVisualizerPromptActions({
            registry: fakeRegistry(actions),
            context: context(),
            commands: { getCommand: () => undefined },
            enabledCapabilities: allReadCapabilities
        });

        expect(resolved).toEqual([]);
    });

    it('filters by required context and enabled read-only capabilities', async () => {
        const actions = registeredActions();
        const registry = fakeRegistry(actions);
        const commands = { getCommand: (id: string) => (id === NUKE_AI_PROMPT_COMMAND ? {} : undefined) };

        const tabOnly = await resolveVisualizerPromptActions({
            registry,
            context: context({
                activeDataset: undefined,
                activeDocument: undefined,
                selection: undefined,
                hasDagmcViewer: false
            }),
            commands,
            enabledCapabilities: allReadCapabilities
        });
        expect(tabOnly.map((action) => action.id)).toEqual([VIZ_CUTAWAY_PROMPT_ACTION, VIZ_PROBE_PROMPT_ACTION]);

        const withSelection = await resolveVisualizerPromptActions({
            registry,
            context: context({ activeDataset: undefined, activeDocument: undefined }),
            commands,
            enabledCapabilities: allReadCapabilities
        });
        expect(withSelection.map((action) => action.id)).toEqual([
            VIZ_COLOR_BY_FIELD_PROMPT_ACTION,
            VIZ_CUTAWAY_PROMPT_ACTION,
            VIZ_PROBE_PROMPT_ACTION,
            VIZ_CAPTURE_PROMPT_ACTION
        ]);

        const withoutCapabilities = await resolveVisualizerPromptActions({
            registry,
            context: context(),
            commands
        });
        expect(withoutCapabilities.map((action) => action.id)).toEqual([
            VIZ_COLOR_BY_FIELD_PROMPT_ACTION,
            VIZ_CUTAWAY_PROMPT_ACTION,
            VIZ_PROBE_PROMPT_ACTION
        ]);
    });

    it('returns every action for a fully active visualizer context', async () => {
        const resolved = await resolveVisualizerPromptActions({
            registry: fakeRegistry(registeredActions()),
            context: context(),
            commands: { getCommand: (id: string) => (id === NUKE_AI_PROMPT_COMMAND ? {} : undefined) },
            enabledCapabilities: allReadCapabilities
        });

        expect(resolved.map((action) => action.id)).toEqual(VISUALIZER_PROMPT_ACTIONS.map((action) => action.id));
    });

    it('does not import nuke-ai or the Theia AI runtime', () => {
        const files = [
            'visualizer-prompt-actions.ts',
            'visualizer-recipes.ts',
            'visualizer-recipe-executor.ts',
            'visualizer-recipe-commands.ts'
        ];
        for (const file of files) {
            const source = readFileSync(path.resolve('extensions/nuke-visualizer/src/browser/ai', file), 'utf8');
            expect(source, file).not.toMatch(/from\s+['"]nuke-ai/);
            expect(source, file).not.toMatch(/from\s+['"]@theia\/ai-/);
        }
    });
});
