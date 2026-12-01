// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * Pure prompt text for the FESTIM Results AI entry points.
 *
 * FESTIM owns the prompt because it owns the finding and run vocabulary; the
 * prompt is forwarded through nuke-core's neutral command bridge to the
 * optional nuke-ai extension. Every instruction names the capability tools and
 * keeps apply behind an explicit user confirmation.
 *
 * @module festim-studio/browser/capabilities
 */

/** Structural finding description accepted by the Results AI actions. */
export interface FestimReviewFinding {
    readonly code?: string;
    readonly path?: string;
    readonly message?: string;
    readonly category: string;
    readonly suggestion?: string;
    readonly severity?: 'error' | 'warning' | 'info';
}

/** Longest finding excerpt embedded in a prompt, in characters. */
export const FESTIM_AI_FINDING_EXCERPT_MAX = 1_200;

/** Compact the finding text without dropping its identity fields. */
export function findingPromptExcerpt(finding: FestimReviewFinding): string {
    const text = JSON.stringify({
        category: finding.category,
        ...(finding.code !== undefined ? { code: finding.code } : {}),
        ...(finding.path !== undefined ? { path: finding.path } : {}),
        ...(finding.message !== undefined ? { message: finding.message } : {}),
        ...(finding.suggestion !== undefined ? { suggestion: finding.suggestion } : {}),
        ...(finding.severity !== undefined ? { severity: finding.severity } : {})
    });
    return text.length <= FESTIM_AI_FINDING_EXCERPT_MAX ? text : `${text.slice(0, FESTIM_AI_FINDING_EXCERPT_MAX - 1)}…`;
}

/**
 * Prompt for the "Fix with AI" action. It directs the model to preview a scoped
 * schema edit through `suggestFindingFix` and to apply only after the user
 * confirms the returned proposal.
 */
export function buildFindingFixPrompt(finding: FestimReviewFinding, casePath?: string): string {
    const caseHint =
        casePath !== undefined && casePath.trim().length > 0 ? `The active case is ${casePath.trim()}.` : 'Use the active FESTIM case.';
    return [
        'Help me fix one FESTIM validation finding.',
        caseHint,
        `Finding: ${findingPromptExcerpt(finding)}.`,
        'Call nuke_festim_summarizeCase and nuke_festim_validateCase first if you need the current values or the complete finding list.',
        'Call nuke_festim_suggestFindingFix with that exact finding and one to twenty scoped schema actions (materials, species, boundary conditions, mesh, enclosures, sources, initial conditions, temperature, heat/coupled problems, drift, interfaces, or exports) or settings path/value changes for settings findings.',
        'Use only supported editable fields. Do not invent Arrhenius values, tolerances, or other physics values; explain any value you propose and where it comes from.',
        'Show the returned before/after changeSet, its provenance, and the validation counts. Do not apply anything until I explicitly confirm.',
        'After I confirm, call nuke_festim_applyFindingFix with only that proposalId. If the preview is stale or cross-domain, preview again instead of widening the scope.',
        'Never author raw model.py, shell commands, or solver files.'
    ].join(' ');
}

/** Short transcript label for the finding-fix action. */
export function findingFixDisplayText(finding: FestimReviewFinding): string {
    const label = finding.code ?? finding.category;
    return `Fix FESTIM finding ${label}`.slice(0, 200);
}
