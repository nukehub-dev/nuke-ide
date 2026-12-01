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

import { describe, expect, it, vi } from 'vitest';
import {
    FESTIM_CHANGE_PROPOSAL_TTL_MS,
    FestimChangeProposalService,
    festimScopeLabel,
    isFestimScopedChangeScope,
    scopeError
} from './festim-change-proposal-service';

class TestProposalService extends FestimChangeProposalService {
    readonly clock = { now: 1_000_000 };
    protected counter = 0;

    protected override now(): number {
        return this.clock.now;
    }

    protected override createId(): string {
        this.counter += 1;
        return `proposal-${this.counter}`;
    }
}

describe('FestimChangeProposalService', () => {
    it('stores finding-fix metadata, lists newest first, and clones reads', () => {
        const service = new TestProposalService();
        const scoped = service.create({
            scope: 'settings',
            summary: 'Scoped',
            changes: [{ path: 'settings.atol', label: 'atol', kind: 'update', before: 1, after: 2 }],
            before: { atol: 1 },
            after: { atol: 2 }
        });
        const fix = service.create({
            kind: 'finding-fix',
            scope: 'materials',
            summary: 'Fix',
            changes: [{ path: 'materials.1', label: 'Material 1', kind: 'update', after: { d0: 1e-7 } }],
            before: [],
            after: [{ id: 1, d0: 1e-7 }],
            finding: { code: 'missing-diffusion', category: 'materials', path: 'materials.1' },
            provenance: {
                source: 'active-case',
                casePath: '/workspace/case.nuke-festim',
                candidate: 'model-edits',
                scope: 'materials',
                finding: { code: 'missing-diffusion', category: 'materials', path: 'materials.1' },
                matchedValidationIssue: true,
                validationBefore: { valid: false, errors: 1, warnings: 0, info: 0 },
                validationAfter: { valid: true, errors: 0, warnings: 0, info: 0 }
            }
        });

        expect(scoped.kind).toBe('scoped-change');
        expect(fix.kind).toBe('finding-fix');
        expect(fix.finding?.code).toBe('missing-diffusion');
        expect(service.all().map((proposal) => proposal.id)).toEqual([fix.id, scoped.id]);
        const copy = service.get(fix.id)!;
        (copy as { summary: string }).summary = 'mutated';
        expect(service.get(fix.id)?.summary).toBe('Fix');
        expect(service.all().filter((proposal) => proposal.kind === 'finding-fix')).toHaveLength(1);
    });

    it('labels the extended scopes and rejects cross-scope applies', () => {
        expect(festimScopeLabel('sources')).toBe('sources');
        expect(festimScopeLabel('initialConditions')).toBe('initial conditions');
        expect(festimScopeLabel('heatProblem')).toBe('the heat problem');
        expect(festimScopeLabel('manifolds')).toBe('manifolds');
        expect(isFestimScopedChangeScope('sources')).toBe(true);
        expect(isFestimScopedChangeScope('exports')).toBe(true);
        expect(isFestimScopedChangeScope('materials')).toBe(false);
        expect(isFestimScopedChangeScope('settings')).toBe(false);
        expect(scopeError({ id: 'p-1', scope: 'sources' }, 'temperature')).toBe('Proposal p-1 is for sources, not temperature.');
        expect(scopeError({ id: 'p-1', scope: 'sources' }, 'sources')).toBeUndefined();
    });

    it('fires change events on create and remove, and drops expired proposals', () => {
        const service = new TestProposalService();
        const listener = vi.fn();
        const subscription = service.onDidChange(listener);

        const proposal = service.create({
            scope: 'settings',
            summary: 'Scoped',
            changes: [{ path: 'settings.atol', label: 'atol', kind: 'update', before: 1, after: 2 }],
            before: { atol: 1 },
            after: { atol: 2 }
        });
        expect(listener).toHaveBeenCalledTimes(1);
        expect(service.remove('missing')).toBe(false);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(service.remove(proposal.id)).toBe(true);
        expect(listener).toHaveBeenCalledTimes(2);

        const expiring = service.create({
            scope: 'settings',
            summary: 'Expiring',
            changes: [{ path: 'settings.rtol', label: 'rtol', kind: 'update', before: 1e-9, after: 2e-9 }],
            before: { rtol: 1e-9 },
            after: { rtol: 2e-9 }
        });
        service.clock.now += FESTIM_CHANGE_PROPOSAL_TTL_MS;
        expect(service.has(expiring.id)).toBe(false);
        expect(service.all()).toEqual([]);
        subscription.dispose();
    });
});
