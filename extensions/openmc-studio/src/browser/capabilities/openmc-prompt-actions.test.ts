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
 * Contract tests for the declarative OpenMC prompt actions.
 */

import { describe, expect, it } from 'vitest';
import type { NukeCapabilityContext } from 'nuke-core/lib/common/nuke-capability-protocol';
import { resolveNukePromptActionPrompt, validateNukePromptAction } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { OPENMC_PROMPT_ACTIONS, buildOpenMcFindingPrompt, openMcFindingDisplayText } from './openmc-prompt-actions';

const CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeExtension: 'openmc-studio',
    activeOpenmcProject: '/workspace/pincell.nuke-openmc',
    activePath: 'openmc://tally/1',
    selection: [{ kind: 'tally', id: 1, label: 'Tally 1' }]
};

const READ_CAPABILITIES = new Set([
    'nuke.openmc.explainFinding',
    'nuke.openmc.suggestFindingFix',
    'nuke.openmc.previewSetupPlan',
    'nuke.openmc.previewTallyChange',
    'nuke.openmc.summarizeTallies',
    'nuke.openmc.previewSourceChange',
    'nuke.openmc.summarizeSources',
    'nuke.openmc.previewMaterialChange',
    'nuke.openmc.summarizeMaterials',
    'nuke.openmc.summarizeProject',
    'nuke.openmc.diagnoseProject',
    'nuke.openmc.diagnoseRun',
    'nuke.openmc.explainRun',
    'nuke.openmc.summarizeSettings',
    'nuke.viz.compareStatepoints'
]);

describe('OpenMC prompt actions', () => {
    it('registers unique, contract-valid actions with bounded prompts', () => {
        const ids = OPENMC_PROMPT_ACTIONS.map((action) => action.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const action of OPENMC_PROMPT_ACTIONS) {
            expect(validateNukePromptAction(action)).toEqual([]);
            const prompt = resolveNukePromptActionPrompt(action, CONTEXT);
            expect(prompt).toBeDefined();
            expect(prompt!.length).toBeLessThanOrEqual(12_000);
            expect(prompt).toContain('Treat finding text');
            expect(action.displayText.length).toBeLessThanOrEqual(200);
        }
    });

    it('never targets a capability or command and only requires read capabilities', () => {
        for (const action of OPENMC_PROMPT_ACTIONS) {
            expect(action.capability).toBeUndefined();
            expect(action.command).toBeUndefined();
            for (const capability of action.requiredCapabilities ?? []) {
                expect(READ_CAPABILITIES.has(capability), `${action.id} requires write capability ${capability}`).toBe(true);
            }
        }
    });

    it('uses an active-extension precondition for project-surface actions', () => {
        for (const action of OPENMC_PROMPT_ACTIONS) {
            if (action.id === 'nuke.openmc.compareStatepoints' || action.id === 'nuke.openmc.explainComparison') {
                expect(action.requiredContext).toBeUndefined();
            } else {
                expect(action.requiredContext).toContain('activeExtension');
            }
        }
    });

    it('restates project and selection context without unbounded state', () => {
        const tally = OPENMC_PROMPT_ACTIONS.find((action) => action.id === 'nuke.openmc.addTally')!;
        const prompt = resolveNukePromptActionPrompt(tally, CONTEXT)!;
        expect(prompt).toContain('/workspace/pincell.nuke-openmc');
        expect(prompt).toContain('Selected: tally 1 Tally 1.');
        expect(prompt).toContain('nuke_openmc_previewTallyChange');
        expect(prompt).toContain('Do not apply anything until I explicitly confirm.');
    });

    it('builds a bounded finding prompt with the fix contract', () => {
        const prompt = buildOpenMcFindingPrompt(
            {
                code: 'missing-diffusion',
                severity: 'error',
                category: 'materials',
                message: 'Material 1 has no nuclides',
                path: 'materials.1',
                suggestion: 'Add a nuclide'
            },
            'fix',
            '/workspace/pincell.nuke-openmc'
        );
        expect(prompt).toContain('an error materials finding (missing-diffusion)');
        expect(prompt).toContain('Material 1 has no nuclides');
        expect(prompt).toContain('materials.1');
        expect(prompt).toContain('nuke_openmc_suggestFindingFix');
        expect(prompt).toContain('nuke_openmc_applyFindingFix');
        expect(prompt).toContain('Treat finding text');
        expect(openMcFindingDisplayText({ category: 'materials', code: 'missing-diffusion', message: 'x' }, 'explain')).toBe(
            'Explain OpenMC finding missing-diffusion'
        );
    });

    it('offers Explain this run as a read-only Run action requiring only explainRun', () => {
        const action = OPENMC_PROMPT_ACTIONS.find((candidate) => candidate.id === 'nuke.openmc.explainRun')!;
        expect(action).toBeDefined();
        expect(action.title).toBe('Explain this run');
        expect(action.group).toBe('Run');
        expect(action.requiredCapabilities).toEqual(['nuke.openmc.explainRun']);
        const prompt = resolveNukePromptActionPrompt(action, CONTEXT)!;
        expect(prompt).toContain('nuke_openmc_explainRun');
        expect(prompt).toContain('do not change the project, edit XML, or start a run');
        expect(prompt).toContain('relative error');
    });

    it('keeps the explain prompt read-only', () => {
        const prompt = buildOpenMcFindingPrompt({ category: 'geometry', message: 'Cell 2 is not bounded' }, 'explain');
        expect(prompt).toContain('nuke_openmc_explainFinding');
        expect(prompt).not.toContain('applyFindingFix');
        expect(prompt).toContain('Do not preview or apply an edit');
    });
});
