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
import type { FestimValidationIssue } from '../../../../common/festim-state-schema';
import type { FestimChecklistItem } from '../../../../common/run-readiness';
import type { FestimDashboardTabId } from './tab-registry';
import { badgeCounts, checklistTarget, findingTarget, isFestimDashboardTabId, orderedFindings } from './validation-navigation';

function issue(
    category: FestimValidationIssue['category'],
    overrides: Partial<Omit<FestimValidationIssue, 'category'>> = {}
): FestimValidationIssue {
    return {
        category,
        severity: 'error',
        message: `${category} finding`,
        ...overrides
    };
}

function checklistItem(fixAction: string | undefined, done = false): FestimChecklistItem {
    return { id: 'materials', label: 'Materials', done, fixAction };
}

describe('findingTarget category map', () => {
    const expectations: Array<[FestimValidationIssue['category'], FestimDashboardTabId]> = [
        ['mesh', 'mesh'],
        ['subdomains', 'mesh'],
        ['materials', 'materials'],
        ['species', 'species-reactions'],
        ['implicitSpecies', 'species-reactions'],
        ['traps', 'species-reactions'],
        ['reactions', 'species-reactions'],
        ['sources', 'sources-ics'],
        ['initialConditions', 'sources-ics'],
        ['boundaryConditions', 'boundary-conditions'],
        ['temperature', 'temperature-heat'],
        ['heatProblem', 'temperature-heat'],
        ['coupledProblem', 'temperature-heat'],
        ['driftTerms', 'drift'],
        ['enclosures', 'enclosures'],
        ['interfaces', 'interfaces'],
        ['settings', 'settings'],
        ['run', 'settings'],
        ['exports', 'exports'],
        ['general', 'results']
    ];

    it.each(expectations)('maps %s to %s', (category, tabId) => {
        expect(findingTarget(issue(category)).tabId).toBe(tabId);
    });
});

describe('findingTarget path normalization', () => {
    function focusPath(category: FestimValidationIssue['category'], path?: string): string | undefined {
        return findingTarget(issue(category, { path })).focusPath;
    }

    it('keeps the collection and entry id for list findings', () => {
        expect(focusPath('materials', 'materials.3.d0')).toBe('materials.3');
        expect(focusPath('boundaryConditions', 'boundaryConditions.2.value')).toBe('boundaryConditions.2');
        expect(focusPath('subdomains', 'subdomains.4')).toBe('subdomains.4');
        expect(focusPath('traps', 'traps.12.n')).toBe('traps.12');
    });

    it('accepts bracket indexers from backend paths', () => {
        expect(focusPath('boundaryConditions', 'boundaryConditions[2].value')).toBe('boundaryConditions.2');
        expect(focusPath('driftTerms', 'driftTerms[0]')).toBe('driftTerms.0');
    });

    it('keeps the section root for settings and run', () => {
        expect(focusPath('settings', 'settings.stepsize.growthFactor')).toBe('settings');
        expect(focusPath('run', 'run.hosts')).toBe('run');
    });

    it('uses the single segment of a one-segment list path', () => {
        expect(focusPath('materials', 'materials')).toBe('materials');
        expect(focusPath('initialConditions', 'initialConditions')).toBe('initialConditions');
    });

    it('drops empty, whitespace, and separator-only paths', () => {
        expect(focusPath('materials')).toBeUndefined();
        expect(focusPath('materials', '')).toBeUndefined();
        expect(focusPath('materials', '   ')).toBeUndefined();
        expect(focusPath('materials', '..')).toBeUndefined();
    });

    it('skips empty segments and deep suffixes defensively', () => {
        expect(focusPath('materials', 'materials..3.d0')).toBe('materials.3');
        expect(focusPath('materials', '.materials.3.d0')).toBe('materials.3');
        expect(focusPath('mesh', 'mesh.1.vertices.0.x')).toBe('mesh.1');
    });

    it('does not invent a focus path for case-wide findings', () => {
        expect(findingTarget(issue('general', { path: 'state' }))).toEqual({ tabId: 'results' });
        expect(findingTarget(issue('general', { path: 'settings.atol' }))).toEqual({ tabId: 'results' });
    });

    it('never throws for unusual segments', () => {
        expect(() => findingTarget(issue('materials', { path: 'materials?.3.d0' }))).not.toThrow();
        expect(() => findingTarget(issue('materials', { path: '   .   ' }))).not.toThrow();
        expect(() => findingTarget(issue('materials', { path: 'a[b[c]]' }))).not.toThrow();
    });

    it('falls back to Results for an unknown category', () => {
        const unusual = { ...issue('general', { path: 'materials.1' }), category: 'unexpected' as FestimValidationIssue['category'] };
        expect(findingTarget(unusual)).toEqual({ tabId: 'results' });
    });
});

describe('badgeCounts', () => {
    it('counts errors and warnings per tab and zero-fills every tab', () => {
        const counts = badgeCounts([
            issue('materials', { path: 'materials.1.d0' }),
            issue('materials', { severity: 'warning', path: 'materials.2' }),
            issue('materials', { severity: 'warning', path: 'materials.3' }),
            issue('boundaryConditions'),
            issue('general', { severity: 'warning' })
        ]);
        expect(counts.materials).toEqual({ errors: 1, warnings: 2 });
        expect(counts['boundary-conditions']).toEqual({ errors: 1, warnings: 0 });
        expect(counts.results).toEqual({ errors: 0, warnings: 1 });
        expect(counts.mesh).toEqual({ errors: 0, warnings: 0 });
        expect(Object.keys(counts)).toHaveLength(13);
    });

    it('ignores informational findings', () => {
        const counts = badgeCounts([issue('settings', { severity: 'info' }), issue('exports', { severity: 'info' })]);
        expect(counts.settings).toEqual({ errors: 0, warnings: 0 });
        expect(counts.exports).toEqual({ errors: 0, warnings: 0 });
        expect(Object.values(counts).every((entry) => entry.errors === 0 && entry.warnings === 0)).toBe(true);
    });
});

describe('orderedFindings', () => {
    it('orders errors before warnings before info, then by path and message', () => {
        const input = [
            issue('materials', { severity: 'info', path: 'materials.1', message: 'info a' }),
            issue('materials', { severity: 'warning', path: 'materials.2', message: 'warning b' }),
            issue('materials', { path: 'materials.2', message: 'error b' }),
            issue('materials', { path: 'materials.1', message: 'error a' }),
            issue('materials', { path: 'boundaryConditions.0', message: 'error c' })
        ];
        const ordered = orderedFindings(input);
        expect(ordered.map((entry) => entry.message)).toEqual(['error c', 'error a', 'error b', 'warning b', 'info a']);
    });

    it('is deterministic for equal sort keys and does not mutate the input', () => {
        const first = issue('materials', { path: 'materials.1', message: 'same', code: 'b' });
        const second = issue('materials', { path: 'materials.1', message: 'same', code: 'a' });
        const input = [first, second];
        expect(orderedFindings(input).map((entry) => entry.code)).toEqual(['a', 'b']);
        expect(orderedFindings(input).map((entry) => entry.code)).toEqual(['a', 'b']);
        expect(input).toEqual([first, second]);
    });
});

describe('checklistTarget', () => {
    it('prefers the first ordered finding that targets the checklist tab', () => {
        const issues = [
            issue('materials', { path: 'materials.2.d0', message: 'second' }),
            issue('materials', { path: 'materials.1.eD', message: 'first' }),
            issue('boundaryConditions', { path: 'boundaryConditions.1.value' })
        ];
        expect(checklistTarget(checklistItem('materials'), issues)).toEqual({
            tabId: 'materials',
            focusPath: 'materials.1'
        });
    });

    it('skips a pathless matching finding when a later finding has a card path', () => {
        const issues = [issue('materials', { message: 'section only' }), issue('materials', { path: 'materials.4.d0' })];
        expect(checklistTarget(checklistItem('materials'), issues)).toEqual({
            tabId: 'materials',
            focusPath: 'materials.4'
        });
    });

    it('falls back to the tab when no finding matches', () => {
        expect(checklistTarget(checklistItem('materials'), [issue('mesh')])).toEqual({ tabId: 'materials' });
    });

    it('falls back to the tab when no findings were computed yet', () => {
        expect(checklistTarget(checklistItem('species-reactions'), [])).toEqual({ tabId: 'species-reactions' });
    });

    it('validates the fixAction before treating it as a tab', () => {
        expect(checklistTarget(checklistItem('not-a-tab'), [])).toEqual({ tabId: 'results' });
        expect(checklistTarget(checklistItem(undefined), [])).toEqual({ tabId: 'results' });
        expect(isFestimDashboardTabId('materials')).toBe(true);
        expect(isFestimDashboardTabId('not-a-tab')).toBe(false);
        expect(isFestimDashboardTabId(7)).toBe(false);
    });
});
