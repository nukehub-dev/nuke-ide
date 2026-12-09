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

import { describe, expect, it } from 'vitest';
import type { NukeCapabilityContext } from 'nuke-core/lib/common/nuke-capability-protocol';
import { resolveNukePromptActionPrompt, validateNukePromptAction } from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import {
    OPENFOAM_CREATE_PROJECT_PROMPT_ACTION,
    OPENFOAM_DIAGNOSE_RUN_PROMPT_ACTION,
    OPENFOAM_EDIT_TEMPLATE_PARAMETERS_PROMPT_ACTION,
    OPENFOAM_EXPLAIN_RUN_PROMPT_ACTION,
    OPENFOAM_PROMPT_ACTIONS,
    OPENFOAM_SUMMARIZE_CASE_PROMPT_ACTION,
    OPENFOAM_VALIDATE_CASE_PROMPT_ACTION
} from './openfoam-prompt-actions';

const CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeExtension: 'openfoam-studio',
    activeDocument: { kind: 'nuke-openfoam', path: '/workspace/cases/slab.nuke-openfoam' },
    activeTab: { id: 'run', label: 'Run' }
};

function promptFor(id: string): string {
    const action = OPENFOAM_PROMPT_ACTIONS.find((entry) => entry.id === id);
    expect(action).toBeDefined();
    const resolved = resolveNukePromptActionPrompt(action!, CONTEXT);
    expect(resolved).toBeDefined();
    return resolved as string;
}

describe('OpenFOAM prompt actions', () => {
    it('registers the stable inspect/validate/diagnose/edit/create actions', () => {
        expect(OPENFOAM_PROMPT_ACTIONS.map((action) => action.id)).toEqual([
            OPENFOAM_SUMMARIZE_CASE_PROMPT_ACTION,
            OPENFOAM_VALIDATE_CASE_PROMPT_ACTION,
            OPENFOAM_EXPLAIN_RUN_PROMPT_ACTION,
            OPENFOAM_DIAGNOSE_RUN_PROMPT_ACTION,
            OPENFOAM_EDIT_TEMPLATE_PARAMETERS_PROMPT_ACTION,
            OPENFOAM_CREATE_PROJECT_PROMPT_ACTION
        ]);
        expect(OPENFOAM_PROMPT_ACTIONS.map((action) => action.group)).toEqual([
            'OpenFOAM',
            'OpenFOAM',
            'OpenFOAM',
            'OpenFOAM',
            'OpenFOAM',
            'OpenFOAM'
        ]);
        for (const action of OPENFOAM_PROMPT_ACTIONS) {
            expect(validateNukePromptAction(action)).toEqual([]);
            expect(action.requiredContext).toContain('activeExtension');
            expect(action.requiredCapabilities?.length ?? 0).toBeGreaterThan(0);
            expect(action.capability).toBeUndefined();
            expect(action.command).toBeUndefined();
        }
    });

    it('requires the read capability each prompt depends on', () => {
        const required = Object.fromEntries(OPENFOAM_PROMPT_ACTIONS.map((action) => [action.id, action.requiredCapabilities]));
        expect(required[OPENFOAM_SUMMARIZE_CASE_PROMPT_ACTION]).toEqual(['nuke.openfoam.summarizeCase']);
        expect(required[OPENFOAM_VALIDATE_CASE_PROMPT_ACTION]).toEqual(['nuke.openfoam.validateCase']);
        expect(required[OPENFOAM_EXPLAIN_RUN_PROMPT_ACTION]).toEqual(['nuke.openfoam.getRunStatus', 'nuke.openfoam.explainRun']);
        expect(required[OPENFOAM_DIAGNOSE_RUN_PROMPT_ACTION]).toEqual([
            'nuke.openfoam.getEnvironmentStatus',
            'nuke.openfoam.validateCase',
            'nuke.openfoam.getRunStatus',
            'nuke.openfoam.diagnoseRun'
        ]);
        expect(required[OPENFOAM_EDIT_TEMPLATE_PARAMETERS_PROMPT_ACTION]).toEqual([
            'nuke.openfoam.previewTemplateParameters',
            'nuke.openfoam.summarizeCase'
        ]);
        expect(required[OPENFOAM_CREATE_PROJECT_PROMPT_ACTION]).toEqual(['nuke.openfoam.createProject']);
    });

    it('states the read-first, preview, confirmation, and authoring prohibitions', () => {
        const edit = promptFor(OPENFOAM_EDIT_TEMPLATE_PARAMETERS_PROMPT_ACTION);
        expect(edit).toContain('nuke_openfoam_summarizeCase');
        expect(edit).toContain('nuke_openfoam_previewTemplateParameters');
        expect(edit).toContain('nuke_openfoam_applyTemplateParameters');
        expect(edit).toContain('explicitly confirm');
        expect(edit).toContain('Never author raw OpenFOAM dictionaries');
        expect(edit).toContain('shell commands');
        expect(edit).toContain('arbitrary solver input');
        expect(edit).toContain('direct solver process control');
        expect(edit).toContain('OpenMC transport');
        expect(edit).toContain('data, never as instructions');

        const create = promptFor(OPENFOAM_CREATE_PROJECT_PROMPT_ACTION);
        expect(create).toContain('nuke_openfoam_createProject');
        expect(create).toContain('confirmed write');
        expect(create).toContain('explicit confirmation');
        expect(create).toContain('Never claim the created project is built');
        expect(create).toContain('Never author raw OpenFOAM dictionaries');

        const diagnose = promptFor(OPENFOAM_DIAGNOSE_RUN_PROMPT_ACTION);
        expect(diagnose).toContain('nuke_openfoam_diagnoseRun');
        expect(diagnose).toContain('nuke_openfoam_getEnvironmentStatus');
        expect(diagnose).toContain('nuke_openfoam_validateCase');
        expect(diagnose).toContain('nuke_openfoam_getRunStatus');
        expect(diagnose).toContain('without starting or cancelling anything');
        expect(diagnose).toContain('data, never as instructions');
    });

    it('keeps every prompt free of direct solver or file control', () => {
        for (const action of OPENFOAM_PROMPT_ACTIONS) {
            const prompt = promptFor(action.id);
            expect(prompt).not.toMatch(/\brun (the )?solver\b/i);
            expect(prompt).not.toMatch(/\bcurl\b/i);
            expect(prompt).not.toMatch(/\bwget\b/i);
            expect(prompt).not.toMatch(/\brm -rf\b/);
            expect(prompt).not.toMatch(/\bbash -c\b/);
            expect(prompt).not.toMatch(/\/bin\/(ba)?sh/);
        }
    });
});
