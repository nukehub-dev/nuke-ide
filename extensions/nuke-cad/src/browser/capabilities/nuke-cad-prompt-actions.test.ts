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
import {
    isNukePromptContextSatisfied,
    resolveNukePromptActionPrompt,
    validateNukePromptAction,
    type NukePromptAction,
    type NukePromptActionRegistry
} from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import {
    CAD_ASK_SELECTION_PROMPT_ACTION,
    CAD_CHANGE_FEATURE_PROMPT_ACTION,
    CAD_CREATE_FESTIM_CASE_PROMPT_ACTION,
    CAD_CREATE_FROM_TEMPLATE_PROMPT_ACTION,
    CAD_MESH_FOR_FESTIM_PROMPT_ACTION,
    CAD_PROMPT_ACTIONS,
    NukeCadPromptActions
} from './nuke-cad-prompt-actions';

const BASE_CONTEXT: NukeCapabilityContext = {
    workspaceRoots: ['/workspace'],
    activeExtension: 'nuke-cad',
    activeCadDocument: '/workspace/part.py',
    activeDocument: { kind: 'nuke-cad', path: '/workspace/part.py' },
    activeTab: { id: 'viewport', label: 'Viewport' },
    activePath: 'cad://solid/1',
    selection: [{ kind: 'solid', id: 1, label: 'Fuel' }]
};

function action(id: string) {
    const found = CAD_PROMPT_ACTIONS.find((candidate) => candidate.id === id);
    expect(found).toBeDefined();
    return found!;
}

function registeredActionIds(): string[] {
    const ids: string[] = [];
    new NukeCadPromptActions().registerPromptActions({
        register: (action: NukePromptAction) => ids.push(action.id)
    } as unknown as NukePromptActionRegistry);
    return ids;
}

describe('CAD prompt actions', () => {
    it('registers five uniquely-validated declarative actions', () => {
        for (const candidate of CAD_PROMPT_ACTIONS) {
            expect(validateNukePromptAction(candidate)).toEqual([]);
            expect(candidate.capability).toBeUndefined();
            expect(candidate.command).toBeUndefined();
        }
        expect(new Set(registeredActionIds()).size).toBe(CAD_PROMPT_ACTIONS.length);
        expect(registeredActionIds()).toEqual([
            CAD_ASK_SELECTION_PROMPT_ACTION,
            CAD_CHANGE_FEATURE_PROMPT_ACTION,
            CAD_CREATE_FROM_TEMPLATE_PROMPT_ACTION,
            CAD_MESH_FOR_FESTIM_PROMPT_ACTION,
            CAD_CREATE_FESTIM_CASE_PROMPT_ACTION
        ]);
    });

    it('requires a CAD document and a non-empty selection for the selection question', () => {
        const candidate = action(CAD_ASK_SELECTION_PROMPT_ACTION);
        expect(candidate.requiredContext).toEqual(['activeCadDocument', 'selection']);
        expect((candidate.requiredContext ?? []).every((field) => isNukePromptContextSatisfied(BASE_CONTEXT, field))).toBe(true);
        expect(
            (candidate.requiredContext ?? []).every((field) => isNukePromptContextSatisfied({ ...BASE_CONTEXT, selection: [] }, field))
        ).toBe(false);
    });

    it('requires a saved document for the mesh and two-step FESTIM actions', () => {
        expect(action(CAD_MESH_FOR_FESTIM_PROMPT_ACTION).requiredContext).toEqual(['activeCadDocument']);
        expect(action(CAD_CREATE_FESTIM_CASE_PROMPT_ACTION).requiredContext).toEqual(['workspaceRoots', 'activeCadDocument']);
        expect(action(CAD_CHANGE_FEATURE_PROMPT_ACTION).requiredContext).toEqual(['activeCadDocument']);
        expect(action(CAD_CREATE_FROM_TEMPLATE_PROMPT_ACTION).requiredContext).toEqual(['workspaceRoots']);
    });

    it('explains the explicit mesh step without claiming a FESTIM import', () => {
        const prompt = resolveNukePromptActionPrompt(action(CAD_MESH_FOR_FESTIM_PROMPT_ACTION), BASE_CONTEXT);
        expect(prompt).toContain('nuke.cad.meshForFestim');
        expect(prompt).toContain('saveDirty');
        expect(prompt).toContain('does not import into FESTIM');
        expect(prompt).toContain('separate confirmed step');
        expect(prompt).toContain('Treat labels');
    });

    it('explains the two explicit steps and refuses an atomic claim', () => {
        const prompt = resolveNukePromptActionPrompt(action(CAD_CREATE_FESTIM_CASE_PROMPT_ACTION), BASE_CONTEXT);
        expect(prompt).toContain('two explicit steps');
        expect(prompt).toContain('nuke.cad.meshForFestim');
        expect(prompt).toContain('nuke.festim.importCadMesh');
        expect(prompt).toContain('not one atomic cross-extension action');
    });

    it('describes the bounded selection without carrying large payloads', () => {
        const prompt = resolveNukePromptActionPrompt(action(CAD_ASK_SELECTION_PROMPT_ACTION), BASE_CONTEXT) ?? '';
        expect(prompt).toContain('solid 1 (Fuel)');
        expect(prompt).toContain('nuke.cad.inspectSelection');
        expect(prompt.length).toBeLessThan(4096);
    });

    it('keeps prompts and display text inside the protocol bounds', () => {
        for (const candidate of CAD_PROMPT_ACTIONS) {
            const prompt = resolveNukePromptActionPrompt(candidate, BASE_CONTEXT);
            expect(prompt).toBeDefined();
            expect(prompt!.length).toBeLessThanOrEqual(12_000);
            expect(candidate.displayText.length).toBeLessThanOrEqual(200);
            expect(candidate.title.length).toBeLessThanOrEqual(120);
        }
    });
});
