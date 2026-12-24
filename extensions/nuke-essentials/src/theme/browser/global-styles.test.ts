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

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Raw declaration block of the first `selector { ... }` rule in `css`, comments stripped. */
function cssRuleBlock(css: string, selector: string): string {
    const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const pattern = new RegExp(`(?:^|\\})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`);
    const match = pattern.exec(flat);
    if (!match) {
        throw new Error(`missing ${selector} rule in global-styles.css`);
    }
    const open = flat.indexOf('{', match.index);
    const close = flat.indexOf('}', open);
    return flat.slice(open + 1, close);
}

/** Raw declaration block of the first `@media ... {}` at-rule with the given prefix, comments stripped. */
function cssAtRuleBlock(css: string, prefix: string): string {
    const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const start = flat.indexOf(prefix);
    if (start < 0) {
        throw new Error(`missing ${prefix} rule in global-styles.css`);
    }
    const open = flat.indexOf('{', start);
    if (open < 0) {
        throw new Error(`missing opening brace for ${prefix} in global-styles.css`);
    }
    let depth = 0;
    for (let index = open; index < flat.length; index++) {
        if (flat[index] === '{') {
            depth++;
        } else if (flat[index] === '}') {
            depth--;
            if (depth === 0) {
                return flat.slice(open + 1, index);
            }
        }
    }
    throw new Error(`unterminated ${prefix} rule in global-styles.css`);
}

describe('global shell styles', () => {
    it('clips status bar overflow so shell chrome cannot widen document scrollWidth at narrow widths', () => {
        const css = readFileSync(join(__dirname, 'global-styles.css'), 'utf8');
        const block = cssRuleBlock(css, '#theia-statusBar');
        expect(block).toMatch(/(?:^|;)\s*overflow\s*:\s*(?:clip|hidden)\s*(?:;|$)/);
    });

    it('compacts narrow status bar spacing while preserving command targets and ellipsizing labels', () => {
        const css = readFileSync(join(__dirname, 'global-styles.css'), 'utf8');
        const media = cssAtRuleBlock(css, '@media (max-width: 800px)');
        expect(media).toMatch(/#theia-statusBar \.area\.left\s*\{[^}]*flex\s*:\s*0 1 auto/);
        expect(media).toMatch(/#theia-statusBar \.area\.right\s*\{[^}]*min-width\s*:\s*0/);
        expect(media).toMatch(/#theia-statusBar \.area \.element\s*\{[^}]*min-width\s*:\s*0;[^}]*padding\s*:\s*2px 5px/);
        expect(media).toMatch(/> \.codicon\s*\{[^}]*flex\s*:\s*0 0 auto/);
        expect(media).toMatch(/> span:not\(\.codicon\)\s*\{[^}]*text-overflow\s*:\s*ellipsis/);
        expect(media).toMatch(/#status-bar-bottom-panel-toggle/);
        expect(media).toMatch(/#status-bar-theia-notification-center/);
        expect(media).toMatch(/flex-shrink\s*:\s*0/);
    });
});
