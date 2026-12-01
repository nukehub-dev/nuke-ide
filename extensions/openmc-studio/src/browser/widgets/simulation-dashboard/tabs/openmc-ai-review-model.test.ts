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
 * Pure mapping tests for the OpenMC review panel.
 */

import { describe, expect, it } from 'vitest';
import type { NukePlan } from 'nuke-core/lib/common/nuke-plan-protocol';
import type { OpenMCChangeProposal } from '../../../capabilities/openmc-change-proposal-service';
import { buildOpenMcPlanReview, buildOpenMcProposalReviewCard, toOpenMcReviewValidation } from './openmc-ai-review-model';

const PROPOSAL: OpenMCChangeProposal = {
    id: 'proposal-1',
    kind: 'finding-fix',
    scope: 'materials',
    summary: 'Fix missing nuclides',
    changes: [
        {
            path: 'materials.1',
            label: 'Update material Water',
            kind: 'update',
            before: { id: 1, name: 'Water', nuclides: [] },
            after: { id: 1, name: 'Water', nuclides: [{ name: 'H1', fraction: 2, fractionType: 'ao' }] }
        }
    ],
    before: [],
    after: [],
    finding: {
        code: 'missing-nuclides',
        severity: 'error',
        category: 'materials',
        message: 'Material 1 has no nuclides',
        path: 'materials.1'
    },
    provenance: {
        source: 'validation',
        projectPath: '/workspace/pincell.nuke-openmc',
        scope: 'materials',
        matchedIssue: { category: 'materials', code: 'missing-nuclides', message: 'Material 1 has no nuclides' },
        matchedBy: 'code',
        validationBefore: { valid: false, errors: 1, warnings: 0, info: 0 },
        validationAfter: { valid: true, errors: 0, warnings: 0, info: 0 }
    },
    createdAt: 1
};

describe('OpenMC review mapping', () => {
    it('maps a finding fix onto the shared change-set model', () => {
        const card = buildOpenMcProposalReviewCard(PROPOSAL);
        expect(card.changeSet.id).toBe('proposal-1');
        expect(card.changeSet.title).toBe('Fix missing nuclides');
        expect(card.changeSet.domain).toBe('OpenMC');
        expect(card.changeSet.changes).toHaveLength(1);
        expect(card.validationBefore).toEqual({ errors: 1, warnings: 0, valid: false });
        expect(card.validationAfter).toEqual({ errors: 0, warnings: 0, valid: true });
        expect(card.provenance).toMatchObject({ source: 'NukeAI finding-fix preview', matchedValidationIssue: true });
        expect(card.provenance.detail).toContain('Scoped to materials.');
        expect(card.provenance.detail).toContain('Matched by code.');
        expect(card.findings[0]).toMatchObject({ severity: 'error', capability: 'nuke.openmc.suggestFindingFix' });
        expect(card.confirmation.title).toBe('Apply finding fix?');
        expect(card.confirmation.details).toContain('materials slice');
    });

    it('maps a scoped change without inventing a finding', () => {
        const card = buildOpenMcProposalReviewCard({ ...PROPOSAL, kind: 'scoped-change', finding: undefined, provenance: undefined });
        expect(card.findings).toEqual([]);
        expect(card.validationBefore).toBeUndefined();
        expect(card.provenance.source).toBe('OpenMC change preview');
        expect(card.confirmation.title).toBe('Apply OpenMC change?');
    });

    it('maps a previewed plan step with its change set and status', () => {
        const plan: NukePlan = {
            id: 'plan-1',
            title: 'OpenMC setup plan',
            summary: 'Two scopes',
            status: 'previewed',
            createdAt: 1,
            domain: 'openmc',
            applyMode: 'sequential-rollback',
            steps: [
                {
                    id: 'settings',
                    title: 'OpenMC settings',
                    previewCapability: 'nuke.openmc.previewSettings',
                    previewInput: {},
                    proposalId: 'proposal-settings',
                    status: 'previewed',
                    changeSet: {
                        id: 'proposal-settings',
                        title: 'Settings',
                        summary: 'Set batches',
                        changes: [{ path: 'run.batches', label: 'Set batches', kind: 'update', before: 10, after: 50 }]
                    }
                },
                {
                    id: 'materials',
                    title: 'OpenMC materials',
                    previewCapability: 'nuke.openmc.previewMaterialChange',
                    previewInput: {},
                    status: 'failed',
                    error: 'Missing material'
                }
            ]
        };
        const view = buildOpenMcPlanReview(plan);
        expect(view.id).toBe('plan-1');
        expect(view.domain).toBe('OpenMC');
        expect(view.steps).toHaveLength(2);
        expect(view.steps[0].changes).toHaveLength(1);
        expect(view.steps[0].provenance?.source).toBe('nuke.openmc.previewSettings');
        expect(view.steps[0].provenance?.detail).toBe('Proposal proposal-settings.');
        expect(view.steps[1]).toMatchObject({ status: 'failed', error: 'Missing material', changes: [] });
    });

    it('maps validation counts and leaves absent counts undefined', () => {
        expect(toOpenMcReviewValidation(undefined)).toBeUndefined();
        expect(toOpenMcReviewValidation({ valid: false, errors: 2, warnings: 1, info: 3 })).toEqual({
            valid: false,
            errors: 2,
            warnings: 1
        });
    });
});
