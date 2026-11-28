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
 * Static-render tests for the CSG validation banner AI entry points.
 */

import { describe, expect, it, vi } from 'vitest';
import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { GeometryIssueSummary } from '../../../common/geometry-editor';

vi.mock('nuke-essentials/lib/theme/browser/components', async () => {
    const react = (await vi.importActual('@theia/core/shared/react')) as typeof React;
    return {
        NukeBadge: ({ children }: { children?: React.ReactNode }) => react.createElement('span', null, children),
        Tooltip: ({ children }: { children?: React.ReactNode }) => react.createElement(react.Fragment, null, children)
    };
});

import { CSGValidationBanner } from './csg-validation-banner';

const SUMMARY: GeometryIssueSummary = {
    errors: 1,
    warnings: 0,
    groups: [
        {
            tab: 'surfaces',
            label: 'Surfaces',
            issues: [
                {
                    severity: 'error',
                    category: 'geometry',
                    code: 'unpaired-periodic',
                    message: 'Surface 1 periodic boundary has no partner surface',
                    suggestion: 'Pair the periodic surface with its opposite plane'
                }
            ]
        }
    ]
};

describe('CSGValidationBanner', () => {
    it('keeps the issue jump button beside per-issue AI actions', () => {
        const markup = renderToStaticMarkup(
            <CSGValidationBanner summary={SUMMARY} onIssueClick={vi.fn()} onExplainIssue={vi.fn()} onFixIssue={vi.fn()} />
        );
        expect(markup).toContain('csg-validation-issue-row');
        expect(markup).toContain('Explain finding: unpaired-periodic');
        expect(markup).toContain('Fix with AI: unpaired-periodic');
        expect(markup).toContain('Surface 1 periodic boundary has no partner surface');
        expect(markup).not.toContain('<button type="button" class="csg-validation-issue error"><button');
    });

    it('renders no AI actions when the host does not pass callbacks', () => {
        const markup = renderToStaticMarkup(<CSGValidationBanner summary={SUMMARY} onIssueClick={vi.fn()} />);
        expect(markup).not.toContain('Explain finding:');
        expect(markup).not.toContain('Fix with AI:');
        expect(markup).toContain('csg-validation-issue error');
    });
});
