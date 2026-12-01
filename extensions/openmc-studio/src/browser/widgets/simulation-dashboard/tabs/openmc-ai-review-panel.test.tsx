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
 * Static-render tests for the OpenMC review panel. No DOM and no Theia boot.
 */

import { describe, expect, it, vi } from 'vitest';
import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Event } from '@theia/core/lib/common/event';
import type { NukePlan } from 'nuke-core/lib/common/nuke-plan-protocol';
import type { OpenMCAiReviewService, OpenMcAiRecentChange } from '../../../capabilities/openmc-ai-review-service';
import type { OpenMCChangeProposal } from '../../../capabilities/openmc-change-proposal-service';
import { OpenMcAiReviewPanel } from './openmc-ai-review-panel';

const PROPOSAL: OpenMCChangeProposal = {
    id: 'proposal-1',
    kind: 'finding-fix',
    scope: 'materials',
    summary: 'Fix missing nuclides',
    changes: [{ path: 'materials.1', label: 'Update material', kind: 'update', before: { id: 1 }, after: { id: 2 } }],
    before: [],
    after: [],
    finding: { category: 'materials', message: 'Material 1 has no nuclides', severity: 'error' },
    createdAt: 1
};

const PLAN: NukePlan = {
    id: 'plan-1',
    title: 'OpenMC setup plan',
    summary: 'Set up settings and tallies',
    status: 'previewed',
    createdAt: 2,
    domain: 'openmc',
    applyMode: 'sequential-rollback',
    steps: [
        {
            id: 'settings',
            title: 'OpenMC settings',
            previewCapability: 'nuke.openmc.previewSettings',
            previewInput: {},
            status: 'previewed',
            changeSet: {
                id: 'settings-preview',
                title: 'Settings',
                summary: 'Set batches',
                changes: [{ path: 'run.batches', label: 'Set batches', kind: 'update', before: 10, after: 50 }]
            }
        }
    ]
};

function fakeService(options: {
    proposals?: readonly OpenMCChangeProposal[];
    plans?: readonly NukePlan[];
    recent?: readonly OpenMcAiRecentChange[];
}): OpenMCAiReviewService {
    return {
        onDidChange: Event.None,
        getPendingProposals: () => options.proposals ?? [],
        getPendingPlans: () => options.plans ?? [],
        getRecentChanges: () => options.recent ?? [],
        applyProposal: vi.fn(async () => ({ ok: true })),
        applyPlan: vi.fn(async () => ({ ok: true })),
        cancelProposal: vi.fn(),
        cancelPlan: vi.fn(),
        undo: vi.fn(async () => ({ ok: true })),
        dispose: vi.fn()
    } as unknown as OpenMCAiReviewService;
}

describe('OpenMcAiReviewPanel', () => {
    it('renders pending proposals and plans through the shared review surfaces', () => {
        const markup = renderToStaticMarkup(<OpenMcAiReviewPanel service={fakeService({ proposals: [PROPOSAL], plans: [PLAN] })} />);
        expect(markup).toContain('AI review');
        expect(markup).toContain('Fix missing nuclides');
        expect(markup).toContain('OpenMC setup plan');
        expect(markup).toContain('OpenMC');
        expect(markup).toContain('Apply');
        expect(markup).toContain('Cancel');
        expect(markup).toContain('Previewed changes');
    });

    it('renders recent changes with a disabled unavailable undo token', () => {
        const recent: OpenMcAiRecentChange = {
            token: 'token-1',
            title: 'Fix missing nuclides',
            domain: 'openmc',
            at: 1,
            undoAvailable: false
        };
        const markup = renderToStaticMarkup(<OpenMcAiReviewPanel service={fakeService({ recent: [recent] })} />);
        expect(markup).toContain('Recent AI changes');
        expect(markup).toContain('Unavailable');
        expect(markup).toContain('Undo Fix missing nuclides');
    });

    it('renders nothing when there is no pending or recent change', () => {
        expect(renderToStaticMarkup(<OpenMcAiReviewPanel service={fakeService({})} />)).toBe('');
    });
});
