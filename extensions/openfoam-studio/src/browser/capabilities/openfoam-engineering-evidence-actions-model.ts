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
 * Model for the contextual engineering-evidence AI action.
 *
 * The dashboard selects one mesh finding or one thermal term or gap and
 * resolves the action from the optional NukeAI action list. Without NukeAI the
 * action is absent, not disabled, so ordinary Studio workflows stay unchanged.
 *
 * @module openfoam-studio/browser/capabilities
 */

import type { NukeAskAiActionLike } from 'nuke-essentials/lib/theme/browser/components';
import { OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION } from './openfoam-prompt-actions';

/** Kind of selected engineering evidence row. */
export type OpenFOAMEngineeringEvidenceSelectionKind = 'mesh' | 'thermal';

/** Bounded label for the selected evidence row. */
export interface OpenFOAMEngineeringEvidenceSelection {
    readonly kind: OpenFOAMEngineeringEvidenceSelectionKind;
    readonly label: string;
    readonly detail?: string;
}

/** Inputs used to resolve the contextual action. */
export interface OpenFOAMEngineeringEvidenceActionOptions {
    /** Actions resolved by {@link OpenFOAMAiAskService}. */
    readonly actions: readonly NukeAskAiActionLike[];
    readonly selection?: OpenFOAMEngineeringEvidenceSelection;
    /** Opaque id returned by the capture call for the selected row. */
    readonly evidenceId?: string;
}

/** Resolved action plus its availability. */
export interface OpenFOAMEngineeringEvidenceActionModel {
    readonly action?: NukeAskAiActionLike;
    readonly selection?: OpenFOAMEngineeringEvidenceSelection;
    readonly disabledReason?: string;
}

/**
 * Resolve the contextual **Explain with AI** action.
 *
 * The dashboard passes the action returned by
 * `OpenFOAMAiAskService.getContextualAction`, which already hides the control
 * when NukeAI is absent. A selection without a captured id stays visible but
 * disabled with an actionable reason, so the dashboard can show the row-level
 * state without starting a chat request.
 */
export function resolveOpenFOAMEngineeringEvidenceAction(
    options: OpenFOAMEngineeringEvidenceActionOptions
): OpenFOAMEngineeringEvidenceActionModel {
    const action = options.actions.find((candidate) => candidate.id === OPENFOAM_EXPLAIN_ENGINEERING_EVIDENCE_PROMPT_ACTION);
    if (action === undefined) {
        return {};
    }
    if (options.selection === undefined) {
        return { action, disabledReason: 'Select a mesh finding, thermal term, or thermal gap first.' };
    }
    if (options.evidenceId === undefined || options.evidenceId.trim().length === 0) {
        return {
            action,
            selection: options.selection,
            disabledReason: 'The selected evidence could not be captured. Reopen the row from the current build or attempt.'
        };
    }
    return { action, selection: options.selection };
}
