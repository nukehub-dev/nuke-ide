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
import { NukeAskAiButton, NukeAskAiMenu } from './nuke-ask-ai';
import type { NukeAskAiActionLike } from './nuke-ask-ai-model';

const ACTION: NukeAskAiActionLike = {
    id: 'nuke.festim.fixFinding',
    title: 'Fix with AI',
    description: 'Preview a scoped fix for this finding.',
    group: 'Fix',
    displayText: 'Fix a FESTIM finding'
};

const ACTIONS: readonly NukeAskAiActionLike[] = [
    ACTION,
    { id: 'nuke.festim.explainFinding', title: 'Explain finding', group: 'Explain', order: 1 },
    { id: 'nuke.festim.summarizeRun', title: 'Summarize run', group: 'Run' }
];

function source(name: string): string {
    return readFileSync(join(__dirname, name), 'utf8');
}

describe('NukeAskAiButton', () => {
    it('renders nothing without an action or execute callback', () => {
        expect(renderToStaticMarkup(<NukeAskAiButton onExecute={() => undefined} />)).toBe('');
        expect(renderToStaticMarkup(<NukeAskAiButton action={ACTION} />)).toBe('');
    });

    it('renders a labelled secondary button with the shared icon', () => {
        const html = renderToStaticMarkup(<NukeAskAiButton action={ACTION} onExecute={() => undefined} />);
        expect(html).toContain('theia-button secondary');
        expect(html).toContain('nuke-ask-ai-button-secondary');
        expect(html).toContain('aria-label="Fix with AI"');
        expect(html).toContain('Fix with AI');
        expect(html).toContain('codicon-hubot');
        expect(html).not.toContain('title=');
    });

    it('renders an icon-only variant that keeps the accessible name', () => {
        const html = renderToStaticMarkup(<NukeAskAiButton action={ACTION} variant="icon" onExecute={() => undefined} />);
        expect(html).toContain('nuke-ask-ai-button-icon');
        expect(html).toContain('aria-label="Fix with AI"');
        expect(html).not.toContain('nuke-ask-ai-label');
    });

    it('uses an explicit label and domain icon class', () => {
        const html = renderToStaticMarkup(
            <NukeAskAiButton action={{ ...ACTION, icon: 'nuke-domain-icon-festim' }} label="Fix case" onExecute={() => undefined} />
        );
        expect(html).toContain('aria-label="Fix case"');
        expect(html).toContain('nuke-domain-icon-festim');
    });

    it('disables the button for the prop or the action reason', () => {
        const propDisabled = renderToStaticMarkup(<NukeAskAiButton action={ACTION} disabled onExecute={() => undefined} />);
        expect(propDisabled).toContain('disabled=""');
        const reasonDisabled = renderToStaticMarkup(
            <NukeAskAiButton action={{ ...ACTION, disabledReason: 'No active FESTIM case.' }} onExecute={() => undefined} />
        );
        expect(reasonDisabled).toContain('disabled=""');
    });
});

describe('NukeAskAiMenu', () => {
    it('renders nothing for an empty list or a missing execute callback', () => {
        expect(renderToStaticMarkup(<NukeAskAiMenu actions={[]} onExecute={() => undefined} />)).toBe('');
        expect(renderToStaticMarkup(<NukeAskAiMenu actions={ACTIONS} />)).toBe('');
    });

    it('exposes a menu trigger with an accessible name and no native title', () => {
        const html = renderToStaticMarkup(<NukeAskAiMenu actions={ACTIONS} label="AI actions" onExecute={() => undefined} />);
        expect(html).toContain('aria-label="AI actions"');
        expect(html).toContain('aria-haspopup="menu"');
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain('nuke-ask-ai-menu-label');
        expect(html).not.toContain('role="menu"');
        expect(html).not.toContain('title=');
    });

    it('uses the host icon and supports a compact trigger with a chevron', () => {
        const html = renderToStaticMarkup(
            <NukeAskAiMenu
                actions={ACTIONS}
                label="AI actions"
                iconClass="codicon-git-compare"
                showLabel={false}
                showChevron
                onExecute={() => undefined}
            />
        );
        expect(html).toContain('codicon-git-compare');
        expect(html).toContain('nuke-ask-ai-menu-trigger-icon-only');
        expect(html).toContain('codicon-chevron-down');
        expect(html).toContain('aria-label="AI actions"');
        expect(html).not.toContain('nuke-ask-ai-menu-label');
    });
});

describe('shared Ask AI source', () => {
    it('does not import nuke-ai or Theia AI modules', () => {
        const component = source('nuke-ask-ai.tsx');
        expect(component).not.toMatch(/from\s+['"](?:nuke-ai|@theia\/ai)/);
        expect(component).not.toMatch(/require\(\s*['"](?:nuke-ai|@theia\/ai)/);
    });
});
