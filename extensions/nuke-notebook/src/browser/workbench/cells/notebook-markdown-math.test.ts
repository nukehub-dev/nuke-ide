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
import { collectEquations } from './notebook-markdown-math';

describe('Workbench Markdown equations', () => {
    it('preserves TeX escaping, emphasis characters and multiline display math', () => {
        const block = '$$\n\\frac{a_i}{b_j} = x*y*z\n$$';
        const result = collectEquations('Energy $E=mc^2$\n\n' + block);
        expect(result?.equations).toEqual([
            { source: '$E=mc^2$', tex: 'E=mc^2', displayMode: false },
            { source: block, tex: block.slice(2, -2).trim(), displayMode: true }
        ]);
        expect(result?.markdown).not.toContain('a_i');
    });

    it('leaves literal dollars, currency, code, and unfinished input alone', () => {
        const code = ['`$x$`', '~~~python', '$x$', '~~~', '```', '$$x$$', '```'].join('\n');
        expect(collectEquations(code)).toBeUndefined();
        expect(collectEquations('\\$5 and \\$8, or $5 to $8')).toBeUndefined();
        expect(collectEquations('$$unfinished\n')).toBeUndefined();
        expect(collectEquations('$incomplete\n$x$')?.equations.map((e) => e.tex)).toEqual(['x']);
        expect(collectEquations(code + '\n$y$')?.equations.map((e) => e.tex)).toEqual(['y']);
    });

    it('bounds work per equation and cell and avoids placeholder collisions', () => {
        expect(collectEquations('$' + 'x'.repeat(2049) + '$')).toBeUndefined();
        expect(collectEquations('x'.repeat(65536) + '$a$')).toBeUndefined();
        expect(collectEquations('NukeNotebookMathToken0End $x$')).toBeUndefined();
        expect(collectEquations('$x$ '.repeat(49))?.equations).toHaveLength(48);
    });
});
