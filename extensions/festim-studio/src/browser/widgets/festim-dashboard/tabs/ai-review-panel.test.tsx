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
import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Event } from '@theia/core/lib/common/event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FestimAiReviewService, FestimRecentAiChange } from '../../../capabilities/festim-ai-review-service';
import type { FestimChangeProposal } from '../../../capabilities/festim-change-proposal-service';
import { NukeChangeSetReview } from 'nuke-essentials/lib/theme/browser/components/nuke-plan-review';
import { FestimAiReviewPanel } from './ai-review-panel';
import { buildFindingFixCard } from './ai-review-model';

const PENDING: FestimChangeProposal = {
    id: 'p-1',
    kind: 'finding-fix',
    scope: 'materials',
    summary: 'Fix missing-diffusion',
    changes: [
        {
            path: 'materials.1',
            label: 'Update material Tungsten',
            kind: 'update',
            before: { id: 1, name: 'Tungsten', d0: 1e-7 },
            after: { id: 1, name: 'Tungsten', d0: 2e-7 }
        }
    ],
    before: [{ id: 1, name: 'Tungsten', d0: 1e-7 }],
    after: [{ id: 1, name: 'Tungsten', d0: 2e-7 }],
    finding: { category: 'materials', code: 'missing-diffusion', path: 'materials.1', severity: 'error', message: 'Missing D0' },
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

function fakeService(
    pending: readonly FestimChangeProposal[],
    recent: readonly FestimRecentAiChange[] = []
): {
    service: FestimAiReviewService;
    apply: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    undo: ReturnType<typeof vi.fn>;
} {
    const apply = vi.fn(async () => ({ ok: true }));
    const cancel = vi.fn();
    const undo = vi.fn(async () => ({ ok: true }));
    const service = {
        onDidChange: Event.None,
        getPendingFindingFixes: () => pending,
        getPendingScopedChanges: () => [],
        getRecentChanges: () => recent.map((change) => ({ ...change, undoAvailable: false })),
        applyProposal: apply,
        applyFindingFix: apply,
        applyScopedChange: apply,
        cancelProposal: cancel,
        undo
    } as unknown as FestimAiReviewService;
    return { service, apply, cancel, undo };
}

function source(name: string): string {
    return readFileSync(join(__dirname, name), 'utf8');
}

describe('FestimAiReviewPanel', () => {
    it('renders nothing without pending or recent changes', () => {
        const { service } = fakeService([]);
        expect(renderToStaticMarkup(<FestimAiReviewPanel service={service} />)).toBe('');
    });

    it('renders pending proposals through the shared change-set review', () => {
        const { service, apply, cancel } = fakeService([PENDING]);
        const html = renderToStaticMarkup(<FestimAiReviewPanel service={service} />);
        expect(html).toContain('NukeAI changes');
        expect(html).toContain('Changes ready to review');
        expect(html).toContain('Fix missing-diffusion');
        expect(html).toContain('nuke-change-set-review');
        expect(html).toContain('materials.1');
        expect(html).toContain('Missing D0');
        expect(html).toContain('1 error \u2192 clean');
        expect(html).toContain('NukeAI finding-fix preview');
        expect(html).toContain('nuke.festim.suggestFindingFix');
        expect(html).toContain('nuke-review-apply');
        expect(html).toContain('nuke-review-cancel');
        expect(html).not.toContain('role="dialog"');
        expect(apply).not.toHaveBeenCalled();
        expect(cancel).not.toHaveBeenCalled();
    });

    it('keeps applied changes visible with a disabled undo and tooltip', () => {
        const recent: FestimRecentAiChange[] = [{ token: 'undo-1', title: 'Fix missing-diffusion', appliedAt: 1 }];
        const { service } = fakeService([], recent);
        const html = renderToStaticMarkup(<FestimAiReviewPanel service={service} />);
        expect(html).toContain('Recent AI changes');
        expect(html).toContain('Fix missing-diffusion');
        expect(html).toContain('Unavailable');
        expect(html).toContain('disabled=""');
        expect(html).toContain('aria-label="Undo Fix missing-diffusion"');
        expect(html).not.toContain('title=');
    });

    it('renders failure and busy updates through the shared status roles', () => {
        const card = buildFindingFixCard(PENDING);
        const failed = renderToStaticMarkup(
            <NukeChangeSetReview
                changeSet={card.changeSet}
                validationBefore={card.validationBefore}
                validationAfter={card.validationAfter}
                provenance={card.provenance}
                findings={card.findings}
                error="The preview expired."
                onApply={() => undefined}
            />
        );
        expect(failed).toContain('role="alert"');
        expect(failed).toContain('The preview expired.');
        const busy = renderToStaticMarkup(
            <NukeChangeSetReview
                changeSet={card.changeSet}
                validationBefore={card.validationBefore}
                validationAfter={card.validationAfter}
                provenance={card.provenance}
                findings={card.findings}
                busy
                onApply={() => undefined}
            />
        );
        expect(busy).toContain('role="status"');
        expect(busy).toContain('aria-busy="true"');
    });

    it('never imports NukeAI or a domain shell from the adapter', () => {
        for (const name of ['ai-review-panel.tsx', 'ai-review-model.ts']) {
            const content = source(name);
            expect(content).not.toMatch(/from\s+['"](?:nuke-ai|@theia\/ai)/);
            expect(content).not.toMatch(/require\(\s*['"](?:nuke-ai|@theia\/ai)/);
        }
    });
});
