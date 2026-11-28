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
import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NukeChangeSetReview, NukePlanReview, NukeReviewConfirmation } from './nuke-plan-review';
import { summarizeNukeReview, type NukeReviewPlanLike } from './nuke-plan-review-model';

const PLAN: NukeReviewPlanLike = {
    id: 'plan-1',
    title: 'Fix FESTIM case',
    summary: 'Two scoped edits from the finding preview.',
    status: 'previewed',
    domain: 'festim',
    steps: [
        {
            id: 'step-1',
            title: 'Fix boundary condition',
            status: 'previewed',
            changes: [
                {
                    path: 'boundaryConditions.1',
                    label: 'Boundary condition',
                    kind: 'update',
                    before: { value: 0.1, temperature: 300 },
                    after: { value: 0.2, temperature: 300 }
                }
            ],
            validationBefore: { errors: 2, warnings: 0 },
            validationAfter: { errors: 1, warnings: 0 },
            provenance: { source: 'nuke.festim.previewFindingFix' },
            warnings: ['Scoped to the finding category.'],
            findings: [{ severity: 'warning', message: 'Check the boundary value units.', stepId: 'step-1' }]
        },
        {
            id: 'step-2',
            title: 'Refresh material',
            status: 'applied',
            changes: [
                {
                    path: 'materials.1',
                    label: 'Material',
                    kind: 'add',
                    after: { D0: 1e-7 }
                },
                {
                    path: 'materials.stale',
                    label: 'Stale material',
                    kind: 'remove',
                    before: { D0: 1e-9 }
                }
            ]
        }
    ]
};

function source(name: string): string {
    return readFileSync(join(__dirname, name), 'utf8');
}

describe('NukePlanReview', () => {
    it('renders nothing when the plan has no steps', () => {
        const html = renderToStaticMarkup(<NukePlanReview plan={{ ...PLAN, steps: [] }} />);
        expect(html).toBe('');
    });

    it('renders the plan header, step groups, and leaf before/after values', () => {
        const html = renderToStaticMarkup(<NukePlanReview plan={PLAN} />);
        expect(html).toContain('Fix FESTIM case');
        expect(html).toContain('Two scoped edits from the finding preview.');
        expect(html).toContain('2 steps \u00b7 3 changes \u00b7 domain festim \u00b7 1 removal');
        expect(html).toContain('Fix boundary condition');
        expect(html).toContain('boundaryConditions.1');
        expect(html).toContain('nuke-review-before');
        expect(html).toContain('0.1');
        expect(html).toContain('0.2');
        expect(html).not.toContain('temperature');
        expect(html).toContain('2 errors \u2192 1 error');
        expect(html).toContain('nuke.festim.previewFindingFix');
        expect(html).toContain('Scoped to the finding category.');
        expect(html).toContain('Check the boundary value units.');
        expect(html).toContain('nuke-review-kind kind-add');
        expect(html).toContain('nuke-review-kind kind-remove');
        expect(html).not.toContain('title=');
    });

    it('renders the domain slot for each step that supplies content', () => {
        const html = renderToStaticMarkup(
            <NukePlanReview
                plan={PLAN}
                renderDomainSection={(stepId) => (stepId === 'step-1' ? <div className="cad-build-impact">CAD build impact</div> : null)}
            />
        );
        expect(html).toContain('nuke-review-domain-section');
        expect(html).toContain('CAD build impact');
        expect(html.match(/nuke-review-domain-section/g)).toHaveLength(1);
    });

    it('shows errors as alerts without auto-applying', () => {
        let applied = 0;
        const html = renderToStaticMarkup(
            <NukePlanReview
                plan={PLAN}
                error="The plan expired."
                onApply={() => {
                    applied += 1;
                }}
            />
        );
        expect(html).toContain('role="alert"');
        expect(html).toContain('The plan expired.');
        expect(html).toContain('nuke-review-apply');
        expect(html).not.toContain('role="dialog"');
        expect(applied).toBe(0);
    });

    it('marks busy and applied updates as status regions', () => {
        const busy = renderToStaticMarkup(<NukePlanReview plan={PLAN} busy />);
        expect(busy).toContain('role="status"');
        expect(busy).toContain('aria-busy="true"');

        const applied = renderToStaticMarkup(
            <NukePlanReview plan={PLAN} appliedMessage="Applied 3 changes." undoToken="token" onUndo={() => undefined} />
        );
        expect(applied).toContain('role="status"');
        expect(applied).toContain('Applied 3 changes.');
        expect(applied).toContain('nuke-review-undo');
        expect(applied).not.toContain('Undo unavailable');
    });

    it('keeps Undo visible but disabled when the token is unavailable', () => {
        const html = renderToStaticMarkup(
            <NukePlanReview
                plan={PLAN}
                appliedMessage="Applied 3 changes."
                undoToken="token"
                undoAvailable={false}
                onUndo={() => undefined}
            />
        );
        expect(html).toContain('nuke-review-undo is-unavailable');
        expect(html).toContain('Undo unavailable');
        expect(html).toContain('disabled=""');
    });

    it('renders the Apply action without opening the confirmation dialog', () => {
        const html = renderToStaticMarkup(<NukePlanReview plan={PLAN} onApply={() => undefined} onCancel={() => undefined} />);
        expect(html).toContain('nuke-review-apply');
        expect(html).toContain('nuke-review-cancel');
        expect(html).not.toContain('role="dialog"');
        expect(html).not.toContain('nuke-review-confirm');
    });
});

describe('NukeChangeSetReview', () => {
    it('renders nothing when the change set has no changes', () => {
        const html = renderToStaticMarkup(
            <NukeChangeSetReview changeSet={{ title: 'Empty change set', summary: 'Nothing to review.', changes: [] }} />
        );
        expect(html).toBe('');
    });

    it('renders one change set without a duplicate step heading', () => {
        const html = renderToStaticMarkup(
            <NukeChangeSetReview
                changeSet={{
                    id: 'changes-1',
                    title: 'Merge boundary condition',
                    summary: 'One entry will change.',
                    domain: 'festim',
                    changes: [{ path: 'boundaryConditions.1', label: 'Boundary condition', kind: 'update', before: 0.1, after: 0.2 }]
                }}
                validationBefore={{ errors: 1, warnings: 0 }}
                validationAfter={{ errors: 0, warnings: 0 }}
                provenance={{ source: 'nuke.festim.previewChange', matchedValidationIssue: true }}
                warnings={['Preview only.']}
                onApply={() => undefined}
            />
        );
        expect(html).toContain('Merge boundary condition');
        expect(html).toContain('One entry will change.');
        expect(html).toContain('nuke-change-set-review');
        expect(html).toContain('1 error \u2192 clean');
        expect(html).toContain('matched active validation');
        expect(html).toContain('Preview only.');
        expect(html).not.toContain('nuke-review-step-title');
    });
});

describe('NukeReviewConfirmation', () => {
    const summary = summarizeNukeReview({ domain: 'festim', steps: PLAN.steps });

    it('renders an explicit dialog summary with step, change, domain, and removal counts', () => {
        const html = renderToStaticMarkup(
            <NukeReviewConfirmation
                title="Fix FESTIM case"
                summary={summary}
                domain="festim"
                onCancel={() => undefined}
                onConfirm={() => undefined}
            />
        );
        expect(html).toContain('role="dialog"');
        expect(html).toContain('Apply changes?');
        expect(html).toContain('2 steps \u00b7 3 changes \u00b7 domain festim \u00b7 1 removal');
        expect(html).toContain('This removes one entry.');
        expect(html).toContain('Cancel');
        expect(html).toContain('nuke-review-confirm-apply');
    });

    it('uses host confirmation copy and an explicit destructive count', () => {
        const html = renderToStaticMarkup(
            <NukeReviewConfirmation
                title="Fix FESTIM case"
                summary={summary}
                domain="festim"
                confirmation={{
                    title: 'Apply scoped fix?',
                    summary: 'Review the diff once more.',
                    details: 'A backup is kept.',
                    applyLabel: 'Apply fix',
                    cancelLabel: 'Keep reviewing',
                    destructiveCount: 2
                }}
                busy
                onCancel={() => undefined}
                onConfirm={() => undefined}
            />
        );
        expect(html).toContain('Apply scoped fix?');
        expect(html).toContain('Review the diff once more.');
        expect(html).toContain('A backup is kept.');
        expect(html).toContain('2 removals');
        expect(html).toContain('Keep reviewing');
        expect(html).toContain('Apply fix');
        expect(html).toContain('Applying\u2026');
        expect(html).toContain('disabled=""');
    });
});

describe('shared review source', () => {
    it('does not import AI or domain packages', () => {
        for (const name of ['nuke-plan-review.tsx', 'nuke-plan-review-model.ts']) {
            const content = source(name);
            expect(content).not.toMatch(/from\s+['"](?:nuke-ai|@theia\/ai)/);
            expect(content).not.toMatch(/from\s+['"][^'"]*(?:festim-studio|openmc-studio|nuke-cad|nuke-visualizer)/);
            expect(content).not.toMatch(/require\(\s*['"](?:nuke-ai|@theia\/ai)/);
        }
    });
});
