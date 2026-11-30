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
import type { FitCaseResult } from '../../../../common/festim-protocol';
import { FitResultPanel } from './fit-result-panel';

const RESULT: FitCaseResult = {
    success: true,
    status: 'converged',
    objective: 'rmse',
    mode: 'time',
    xLabel: 't (s)',
    initialObjective: 3.2e16,
    bestObjective: 2.4e15,
    elapsedSeconds: 42.5,
    parameters: [
        { path: 'implicitSpecies.4.n', initial: 1.3e25, current: 1.3e25, best: 1.1e25, min: 6.5e24, max: 2.6e25, fit: true },
        { path: 'reactions.1.eP', initial: 0.87, current: 0.87, best: 0.84, min: 0.67, max: 1.07, fit: true }
    ],
    measuredCurve: [
        { x: 0, value: 1 },
        { x: 1, value: 2 }
    ],
    initialCurve: [
        { x: 0, value: 1.2 },
        { x: 1, value: 2.3 }
    ],
    bestCurve: [
        { x: 0, value: 1.01 },
        { x: 1, value: 1.99 }
    ],
    history: [
        {
            iteration: 1,
            objective: 3.2e16,
            parameters: { 'implicitSpecies.4.n': 1.3e25, 'reactions.1.eP': 0.87 }
        },
        {
            iteration: 2,
            objective: 2.4e15,
            parameters: { 'implicitSpecies.4.n': 1.1e25, 'reactions.1.eP': 0.84 }
        }
    ],
    artifactDirectory: '/tmp/project/fits/20260101T000000Z',
    warnings: ['One evaluation hit the penalty objective.'],
    report: '# Fit report'
};

describe('FitResultPanel', () => {
    it('renders measured/initial/best curves, parameter deltas, history, and apply-to-copy', () => {
        const html = renderToStaticMarkup(<FitResultPanel result={RESULT} onApply={vi.fn()} />);
        expect(html).toContain('Converged');
        expect(html).toContain('Measured');
        expect(html).toContain('Initial');
        expect(html).toContain('Best');
        expect(html).toContain('implicitSpecies.4.n');
        expect(html).toContain('reactions.1.eP');
        expect(html).toContain('Objective history');
        expect(html).toContain('Apply best parameters to a copy');
        expect(html).toContain('fits/20260101T000000Z');
        expect(html).toContain('One evaluation hit the penalty objective.');
        expect(html).not.toContain(' title=');
    });

    it('renders partial history without apply when the fit failed', () => {
        const html = renderToStaticMarkup(
            <FitResultPanel
                result={{
                    success: false,
                    status: 'cancelled',
                    error: 'Fit cancelled.',
                    history: RESULT.history,
                    parameters: RESULT.parameters,
                    artifacts: {}
                }}
                onApply={vi.fn()}
            />
        );
        expect(html).toContain('Cancelled');
        expect(html).not.toContain('Fit did not complete');
        expect(html).toContain('Objective history');
        expect(html).toContain('disabled=""');
    });
});
