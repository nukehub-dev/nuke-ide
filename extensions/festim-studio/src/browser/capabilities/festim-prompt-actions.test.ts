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
import type { NukeCapabilityContext } from 'nuke-core/lib/common/nuke-capability-protocol';
import {
    NUKE_PROMPT_ACTION_MAX_DISPLAY_TEXT_LENGTH,
    NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH,
    validateNukePromptAction,
    type NukePromptAction,
    type NukePromptActionRegistry
} from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import {
    FESTIM_COMPARE_RUNS_PROMPT_ACTION,
    FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION,
    FESTIM_CREATE_PROJECT_PROMPT_ACTION,
    FESTIM_EXPLAIN_CAD_IMPORT_PROMPT_ACTION,
    FESTIM_EXPLAIN_CFD_IMPORT_PROMPT_ACTION,
    FESTIM_EXPLAIN_FINDING_PROMPT_ACTION,
    FESTIM_FIX_FINDING_PROMPT_ACTION,
    FESTIM_MAKE_RUNNABLE_PROMPT_ACTION,
    FESTIM_PREVIEW_RUN_PLAN_PROMPT_ACTION,
    FESTIM_PROMPT_ACTIONS,
    FESTIM_SUMMARIZE_RUN_PROMPT_ACTION,
    FestimPromptActions,
    suggestFestimAskAiActions
} from './festim-prompt-actions';

const CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeCadDocument: '/workspace/part.nuke-cad',
    activeFestimCase: '/workspace/case.nuke-festim',
    hasFestimCase: true,
    activeExtension: 'festim-studio',
    activeDocument: { kind: 'nuke-festim', path: '/workspace/case.nuke-festim', dirty: true },
    activeTab: { id: 'results', label: 'Results' },
    activePath: 'materials.1',
    runState: 'failed',
    validationSummary: { errors: 2, warnings: 1, valid: false }
};

function actionLike(action: NukePromptAction): NukeAskAiActionLike {
    return {
        id: action.id,
        title: action.title,
        ...(action.description !== undefined ? { description: action.description } : {}),
        ...(action.group !== undefined ? { group: action.group } : {}),
        ...(action.order !== undefined ? { order: action.order } : {})
    };
}

function resolvePrompt(action: NukePromptAction): string {
    return typeof action.prompt === 'function' ? action.prompt(CONTEXT) : action.prompt;
}

describe('FESTIM prompt actions', () => {
    it('registers valid declarative actions with the expected ids and groups', () => {
        const ids = FESTIM_PROMPT_ACTIONS.map((action) => action.id);
        expect(ids).toEqual([
            FESTIM_FIX_FINDING_PROMPT_ACTION,
            FESTIM_EXPLAIN_FINDING_PROMPT_ACTION,
            FESTIM_EXPLAIN_CFD_IMPORT_PROMPT_ACTION,
            FESTIM_EXPLAIN_CAD_IMPORT_PROMPT_ACTION,
            FESTIM_MAKE_RUNNABLE_PROMPT_ACTION,
            FESTIM_CREATE_PROJECT_PROMPT_ACTION,
            FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION,
            FESTIM_SUMMARIZE_RUN_PROMPT_ACTION,
            FESTIM_COMPARE_RUNS_PROMPT_ACTION,
            FESTIM_PREVIEW_RUN_PLAN_PROMPT_ACTION
        ]);
        for (const action of FESTIM_PROMPT_ACTIONS) {
            expect(validateNukePromptAction(action), action.id).toEqual([]);
            expect(action.command, action.id).toBeUndefined();
            expect(action.capability, action.id).toBeUndefined();
            expect(action.displayText.length, action.id).toBeLessThanOrEqual(NUKE_PROMPT_ACTION_MAX_DISPLAY_TEXT_LENGTH);
            const prompt = resolvePrompt(action);
            expect(prompt.length, action.id).toBeGreaterThan(0);
            expect(prompt.length, action.id).toBeLessThanOrEqual(NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH);
        }
        expect(FESTIM_PROMPT_ACTIONS.filter((action) => action.group === 'Create').map((action) => action.id)).toEqual([
            FESTIM_CREATE_PROJECT_PROMPT_ACTION,
            FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION
        ]);
    });

    it('requires the active case, workspace, and CAD context the prompts depend on', () => {
        const byId = new Map(FESTIM_PROMPT_ACTIONS.map((action) => [action.id, action]));
        expect(byId.get(FESTIM_FIX_FINDING_PROMPT_ACTION)?.requiredContext).toEqual(['hasFestimCase']);
        expect(byId.get(FESTIM_CREATE_PROJECT_PROMPT_ACTION)?.requiredContext).toEqual(['workspaceRoots']);
        expect(byId.get(FESTIM_CREATE_PROJECT_PROMPT_ACTION)?.requiredCapabilities).toBeUndefined();
        expect(byId.get(FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION)?.requiredContext).toEqual(['workspaceRoots']);
        expect(byId.get(FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION)?.requiredCapabilities).toBeUndefined();
        expect(byId.get(FESTIM_EXPLAIN_CFD_IMPORT_PROMPT_ACTION)?.requiredContext).toEqual(['hasFestimCase']);
        expect(byId.get(FESTIM_EXPLAIN_CFD_IMPORT_PROMPT_ACTION)?.requiredCapabilities).toEqual(['nuke.festim.explainCfdImport']);
        expect(byId.get(FESTIM_EXPLAIN_CFD_IMPORT_PROMPT_ACTION)?.group).toBe('Explain');
        expect(byId.get(FESTIM_EXPLAIN_CFD_IMPORT_PROMPT_ACTION)?.capability).toBeUndefined();
        expect(byId.get(FESTIM_EXPLAIN_CFD_IMPORT_PROMPT_ACTION)?.command).toBeUndefined();
        const explainCfd = resolvePrompt(byId.get(FESTIM_EXPLAIN_CFD_IMPORT_PROMPT_ACTION)!);
        expect(explainCfd).toContain('nuke_festim_explainCfdImport');
        expect(explainCfd).toContain('D_eff');
        expect(explainCfd).toContain('same-mesh');
        expect(explainCfd).toContain('no active preview');
        expect(explainCfd).toContain('Do not preview, apply, or edit anything');
        expect(byId.get(FESTIM_EXPLAIN_CAD_IMPORT_PROMPT_ACTION)?.requiredContext).toEqual(['hasFestimCase']);
        expect(byId.get(FESTIM_EXPLAIN_CAD_IMPORT_PROMPT_ACTION)?.requiredCapabilities).toEqual(['nuke.festim.explainCadImport']);
        expect(byId.get(FESTIM_EXPLAIN_CAD_IMPORT_PROMPT_ACTION)?.group).toBe('Explain');
        expect(byId.get(FESTIM_EXPLAIN_CAD_IMPORT_PROMPT_ACTION)?.capability).toBeUndefined();
        expect(byId.get(FESTIM_EXPLAIN_CAD_IMPORT_PROMPT_ACTION)?.command).toBeUndefined();
        const explainCad = resolvePrompt(byId.get(FESTIM_EXPLAIN_CAD_IMPORT_PROMPT_ACTION)!);
        expect(explainCad).toContain('nuke_festim_explainCadImport');
        expect(explainCad).toContain('source CAD document');
        expect(explainCad).toContain('mesh quality');
        expect(explainCad).toContain('skipped surfaces');
        expect(explainCad).toContain('no active import');
        expect(explainCad).toContain('never re-read the CAD document');
        expect(byId.get(FESTIM_PREVIEW_RUN_PLAN_PROMPT_ACTION)?.requiredContext).toEqual(['hasFestimCase']);
        expect(byId.get(FESTIM_PREVIEW_RUN_PLAN_PROMPT_ACTION)?.requiredCapabilities).toEqual(['nuke.festim.previewRunPlan']);
        expect(byId.get(FESTIM_PREVIEW_RUN_PLAN_PROMPT_ACTION)?.command).toBeUndefined();
        expect(byId.get(FESTIM_PREVIEW_RUN_PLAN_PROMPT_ACTION)?.capability).toBeUndefined();
        const runPlan = resolvePrompt(byId.get(FESTIM_PREVIEW_RUN_PLAN_PROMPT_ACTION)!);
        expect(runPlan).toContain('nuke_festim_previewRunPlan');
        expect(runPlan).toContain('nuke_festim_applyRunPlan');
        expect(runPlan).toContain('never undoable');
        expect(runPlan).toContain('no raw model.py');
        const create3d = resolvePrompt(byId.get(FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION)!);
        expect(create3d).toContain('nuke_festim_createProjectFromCad');
        expect(create3d).toContain('If no saved CAD document is active');
        expect(create3d).toContain('nuke.cad.meshForFestim');
        expect(create3d).toContain('nuke_festim_importCadMesh');
        expect(create3d).toContain('two internal steps');
        expect(create3d).toContain('Do not claim the two internal steps are atomic');
        expect(create3d).toContain('no project was adopted');
    });

    it('keeps finding fixes scoped, confirmed, and free of raw-file authoring', () => {
        const fix = resolvePrompt(FESTIM_PROMPT_ACTIONS[0]);
        expect(fix).toContain('nuke_festim_validateCase');
        expect(fix).toContain('nuke_festim_suggestFindingFix');
        expect(fix).toContain('nuke_festim_applyFindingFix');
        expect(fix).toContain('explicitly confirm');
        expect(fix).toContain('Never author raw model.py');
        expect(fix).toContain('/workspace/case.nuke-festim');
        expect(fix).toContain('materials.1');

        const makeRunnable = resolvePrompt(FESTIM_PROMPT_ACTIONS.find((action) => action.id === FESTIM_MAKE_RUNNABLE_PROMPT_ACTION)!);
        expect(makeRunnable).toContain('nuke_festim_previewFestimChange');
        expect(makeRunnable).toContain('nuke_festim_previewScopedChange');
        expect(makeRunnable).toContain('drift terms');
        expect(makeRunnable).toContain('smallest');
        expect(makeRunnable).toContain('Do not apply anything until I explicitly confirm');
    });

    it('registers every action through the contribution', () => {
        const register = vi.fn();
        const registry: NukePromptActionRegistry = {
            register,
            get: () => undefined,
            getAll: () => [],
            ready: Promise.resolve(),
            onDidChange: () => ({ dispose: () => undefined })
        };
        new FestimPromptActions().registerPromptActions(registry);
        expect(register).toHaveBeenCalledTimes(FESTIM_PROMPT_ACTIONS.length);
    });
});

describe('suggestFestimAskAiActions', () => {
    const actions = FESTIM_PROMPT_ACTIONS.map(actionLike);

    it('ranks the blocking validation fix and run diagnosis', () => {
        expect(suggestFestimAskAiActions(actions, { errors: 2, warnings: 1, runState: 'failed' })[0]).toMatchObject({
            action: { id: FESTIM_MAKE_RUNNABLE_PROMPT_ACTION },
            reason: '2 validation errors block the active case.'
        });
    });

    it('summarizes a successful run without duplicating actions', () => {
        const suggestions = suggestFestimAskAiActions(actions, { errors: 0, warnings: 0, runState: 'succeeded' });
        expect(suggestions.map((entry) => entry.action.id)).toEqual([
            FESTIM_SUMMARIZE_RUN_PROMPT_ACTION,
            FESTIM_COMPARE_RUNS_PROMPT_ACTION
        ]);
        expect(new Set(suggestions.map((entry) => entry.action.id)).size).toBe(suggestions.length);
    });

    it('offers project creation from CAD only when that action is available', () => {
        const noCase = suggestFestimAskAiActions(actions, {
            errors: 0,
            warnings: 0,
            hasFestimCase: false,
            hasActiveCadDocument: true
        });
        expect(noCase.map((entry) => entry.action.id)).toEqual([
            FESTIM_CREATE_3D_FROM_CAD_PROMPT_ACTION,
            FESTIM_CREATE_PROJECT_PROMPT_ACTION
        ]);
        const withoutCreate = noCase.filter((entry) => entry.action.id !== FESTIM_CREATE_PROJECT_PROMPT_ACTION);
        const fallback = suggestFestimAskAiActions(
            withoutCreate.map((entry) => entry.action),
            {
                errors: 0,
                warnings: 0,
                hasFestimCase: false
            }
        );
        expect(fallback.map((entry) => entry.action.id)).not.toContain(FESTIM_CREATE_PROJECT_PROMPT_ACTION);
    });

    it('bounds the suggestion count and tolerates missing actions', () => {
        expect(suggestFestimAskAiActions(actions, { errors: 1, warnings: 0, runState: 'failed' }, 1)).toHaveLength(1);
        expect(suggestFestimAskAiActions(actions, { errors: 1, warnings: 0 }, 0)).toEqual([]);
        expect(suggestFestimAskAiActions([], { errors: 1, warnings: 0 })).toEqual([]);
    });
});
