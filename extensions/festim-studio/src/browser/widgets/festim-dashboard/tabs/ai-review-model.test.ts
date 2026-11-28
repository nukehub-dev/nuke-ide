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

import { describe, expect, it } from 'vitest';
import type { NukeChange } from 'nuke-core/lib/common/nuke-capability-protocol';
import { buildFindingFixPrompt, findingPromptExcerpt } from '../../../capabilities/festim-ai-prompts';
import type { FestimChangeProposal } from '../../../capabilities/festim-change-proposal-service';
import {
    buildChangeReviewRows,
    buildFindingFixCard,
    buildFindingFixReview,
    buildInsightView,
    changeReviewFields,
    FESTIM_REVIEW_VALUE_MAX,
    flattenReviewLeaves,
    formatReviewValue,
    formatValidationTransition,
    reviewScopeLabel
} from './ai-review-model';

const proposal: FestimChangeProposal = {
    id: 'p-1',
    kind: 'finding-fix',
    scope: 'materials',
    summary: 'Fix missing-diffusion',
    changes: [
        {
            path: 'materials.1',
            label: 'Update material Tungsten',
            kind: 'update',
            before: { id: 1, name: 'Tungsten', d0: 1e-7, eD: 0.5 },
            after: { id: 1, name: 'Tungsten', d0: 2e-7, eD: 0.5 }
        }
    ],
    before: [{ id: 1, name: 'Tungsten', d0: 1e-7, eD: 0.5 }],
    after: [{ id: 1, name: 'Tungsten', d0: 2e-7, eD: 0.5 }],
    finding: { category: 'materials', code: 'missing-diffusion', path: 'materials.1' },
    provenance: {
        source: 'active-case',
        casePath: '/workspace/case.nuke-festim',
        candidate: 'model-edits',
        scope: 'materials',
        finding: { category: 'materials', code: 'missing-diffusion', path: 'materials.1' },
        matchedValidationIssue: true,
        validationBefore: { valid: false, errors: 1, warnings: 0, info: 0 },
        validationAfter: { valid: true, errors: 0, warnings: 0, info: 0 }
    },
    createdAt: 1
};

describe('AI review model', () => {
    it('groups changed leaves and keeps unchanged fields out of the review', () => {
        const fields = changeReviewFields(proposal.changes[0]);
        expect(fields).toEqual([{ key: 'd0', before: '1e-7', after: '2e-7' }]);
        expect(flattenReviewLeaves({ a: 1, nested: { b: 2 } }).get('nested.b')).toBe(2);
    });

    it('shows add and remove values without inventing a missing side', () => {
        const add: NukeChange = {
            path: 'species.1',
            label: 'Add species H',
            kind: 'add',
            after: { id: 1, name: 'H', mobile: true }
        };
        const remove: NukeChange = {
            path: 'species.2',
            label: 'Remove species D',
            kind: 'remove',
            before: { id: 2, name: 'D', mobile: true }
        };
        expect(changeReviewFields(add)).toEqual([
            { key: 'id', after: '1' },
            { key: 'name', after: 'H' },
            { key: 'mobile', after: 'true' }
        ]);
        expect(changeReviewFields(remove)).toEqual([
            { key: 'id', before: '2' },
            { key: 'name', before: 'D' },
            { key: 'mobile', before: 'true' }
        ]);
        expect(buildChangeReviewRows([add, remove]).map((row) => row.kind)).toEqual(['add', 'remove']);
    });

    it('renders primitive and array settings changes as one value field', () => {
        const scalar: NukeChange = {
            path: 'settings.atol',
            label: 'Absolute tolerance (atol)',
            kind: 'update',
            before: 1e10,
            after: 1e9
        };
        const array: NukeChange = {
            path: 'settings.stepsize.milestones',
            label: 'Stepsize milestones (s)',
            kind: 'update',
            before: [10, 100],
            after: [10, 50, 100]
        };
        expect(changeReviewFields(scalar)).toEqual([{ key: 'value', before: '10000000000', after: '1000000000' }]);
        expect(changeReviewFields(array)).toEqual([{ key: 'value', before: '[10,100]', after: '[10,50,100]' }]);
    });

    it('builds a finding-fix review with provenance and validation counts', () => {
        const review = buildFindingFixReview(proposal);
        expect(review).toMatchObject({
            proposalId: 'p-1',
            scope: 'materials',
            matchedValidationIssue: true,
            finding: { code: 'missing-diffusion' },
            validationBefore: { errors: 1 },
            validationAfter: { valid: true }
        });
        expect(review.rows).toHaveLength(1);
        expect(formatValidationTransition(review.validationBefore, review.validationAfter)).toBe('1 error → clean');
        expect(formatValidationTransition(undefined, undefined)).toBeUndefined();
    });

    it('maps a finding fix onto the shared change-set review model', () => {
        const card = buildFindingFixCard(proposal);
        expect(card.changeSet).toMatchObject({
            id: 'p-1',
            title: 'Fix missing-diffusion',
            domain: 'FESTIM'
        });
        expect(card.changeSet.summary).toContain('1 scoped materials state entry');
        expect(card.changeSet.summary).toContain('Matched the active validation result');
        expect(card.changeSet.changes).toHaveLength(1);
        expect(card.validationBefore).toEqual({ errors: 1, warnings: 0, valid: false });
        expect(card.validationAfter).toEqual({ errors: 0, warnings: 0, valid: true });
        expect(card.provenance).toEqual({
            source: 'NukeAI finding-fix preview',
            detail: 'Scoped to materials.',
            matchedValidationIssue: true
        });
        expect(card.findings).toEqual([{ severity: 'info', message: 'materials.1', capability: 'nuke.festim.suggestFindingFix' }]);
        expect(card.confirmation).toMatchObject({
            title: 'Apply finding fix?',
            summary: 'Fix missing-diffusion',
            applyLabel: 'Apply fix'
        });
        expect(card.confirmation.details).toContain('materials slice');
    });

    it('keeps an unmatched preview honest in the shared review model', () => {
        const unmatched: FestimChangeProposal = {
            ...proposal,
            finding: { category: 'materials', message: 'Missing D0', severity: 'warning' },
            provenance: proposal.provenance !== undefined ? { ...proposal.provenance, matchedValidationIssue: false } : undefined
        };
        const card = buildFindingFixCard(unmatched);
        expect(card.changeSet.summary).toContain('No exact active-case match');
        expect(card.provenance.matchedValidationIssue).toBe(false);
        expect(card.findings).toEqual([{ severity: 'warning', message: 'Missing D0', capability: 'nuke.festim.suggestFindingFix' }]);
    });

    it('maps a scoped-change proposal onto the shared review model', () => {
        const scoped: FestimChangeProposal = {
            id: 'p-2',
            kind: 'scoped-change',
            scope: 'driftTerms',
            summary: 'Add Soret term',
            changes: [
                {
                    path: 'driftTerms.1',
                    label: 'Add drift term Soret',
                    kind: 'add',
                    after: { id: 1, kind: 'soret', qStar: 0.1 }
                }
            ],
            before: [],
            after: [{ id: 1, kind: 'soret', qStar: 0.1 }],
            createdAt: 2
        };
        const card = buildFindingFixCard(scoped);
        expect(card.changeSet.summary).toContain('1 scoped drift terms state entry');
        expect(card.changeSet.summary).toContain('Review the scoped values before applying');
        expect(card.changeSet.summary).not.toContain('No exact active-case match');
        expect(card.provenance.source).toBe('NukeAI scoped preview');
        expect(card.confirmation).toMatchObject({
            title: 'Apply change?',
            summary: 'Add Soret term',
            applyLabel: 'Apply change'
        });
        expect(card.confirmation.details).toContain('drift terms slice');
        expect(card.findings).toEqual([]);
    });

    it('labels every authoring scope for the review surface', () => {
        expect(reviewScopeLabel('sources')).toBe('sources');
        expect(reviewScopeLabel('initialConditions')).toBe('initial conditions');
        expect(reviewScopeLabel('temperature')).toBe('temperature');
        expect(reviewScopeLabel('heatProblem')).toBe('the heat problem');
        expect(reviewScopeLabel('coupledProblem')).toBe('the coupled problem');
        expect(reviewScopeLabel('driftTerms')).toBe('drift terms');
        expect(reviewScopeLabel('interfaces')).toBe('interfaces');
        expect(reviewScopeLabel('manifolds')).toBe('manifolds');
        expect(reviewScopeLabel('exports')).toBe('exports');
        expect(reviewScopeLabel('settings')).toBe('solver settings');
    });

    it('formats values and prompts without dumping unbounded payloads', () => {
        expect(formatReviewValue(undefined)).toBe('—');
        expect(formatReviewValue({ a: 1 })).toBe('{"a":1}');
        const long = 'x'.repeat(FESTIM_REVIEW_VALUE_MAX + 10);
        expect(formatReviewValue(long).length).toBe(FESTIM_REVIEW_VALUE_MAX);
        expect(findingPromptExcerpt({ category: 'materials', message: 'm'.repeat(5000) }).length).toBeLessThanOrEqual(1201);
        const prompt = buildFindingFixPrompt(proposal.finding!, '/workspace/case.nuke-festim');
        expect(prompt).toContain('nuke_festim_suggestFindingFix');
        expect(prompt).toContain('nuke_festim_applyFindingFix');
        expect(prompt).toContain('explicitly confirm');
        expect(prompt).toContain('Never author raw model.py');
        expect(prompt).toContain('/workspace/case.nuke-festim');
    });

    it('formats explanation, run summary, and comparison results', () => {
        const explained = buildInsightView('explain', {
            ok: true,
            message: 'Explained',
            data: {
                source: 'validation',
                finding: {
                    severity: 'error',
                    code: 'missing-diffusion',
                    category: 'materials',
                    path: 'materials.1',
                    message: 'Missing D0'
                },
                cause: 'Missing D0',
                suggestion: 'Set D0 and ED',
                stateSlice: { path: 'materials.1', value: { name: 'Tungsten' } },
                validation: { valid: false, errors: 1, warnings: 0, info: 0 }
            }
        });
        expect(explained.title).toBe('FESTIM finding explanation');
        expect(explained.ok).toBe(true);
        expect(explained.sections.map((section) => section.title)).toEqual([
            'Finding',
            'Cause',
            'Suggested fix',
            'Validation',
            'State slice · materials.1'
        ]);
        expect(explained.sections[0].rows).toContainEqual({ label: 'Code', value: 'missing-diffusion' });

        const summarized = buildInsightView('run-summary', {
            ok: true,
            data: {
                selectedRun: { id: 2, label: 'fine', rowCount: 1 },
                exportSummary: [{ label: 'Total volume', latest: 3, unit: 'atoms', rows: 3 }],
                findings: [{ severity: 'error', code: 'snes-diverge', message: 'Diverged' }],
                runHistory: [{ id: 1, label: 'coarse', rowCount: 1 }],
                logTail: 'SNES: diverged'
            }
        });
        expect(summarized.title).toBe('FESTIM run summary');
        expect(summarized.sections.find((section) => section.title === 'Export summary')?.items?.[0]).toContain('Total volume');
        expect(summarized.sections.find((section) => section.title === 'Triage findings')?.items?.[0]).toContain('snes-diverge');

        const compared = buildInsightView('run-comparison', {
            ok: true,
            data: {
                baseline: { id: 1, label: 'coarse' },
                candidate: { id: 2, label: 'fine' },
                rows: [
                    { label: 'Total volume', baselineLatest: 1, candidateLatest: 2, delta: 1, relativePercent: 100, exceedsTolerance: true }
                ],
                flaggedCount: 1,
                missingCount: 0,
                thresholdPercent: 5
            }
        });
        expect(compared.title).toBe('FESTIM run comparison');
        expect(compared.sections.find((section) => section.title === 'Per-export comparison')?.items?.[0]).toContain('relative +100.0%');
    });

    it('shows a failed read without sections', () => {
        const failed = buildInsightView('explain', { ok: false, message: 'No FESTIM case loaded' });
        expect(failed.ok).toBe(false);
        expect(failed.message).toBe('No FESTIM case loaded');
        expect(failed.sections).toEqual([]);
    });
});
