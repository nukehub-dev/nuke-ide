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

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import { PythonIntelligenceService } from './python-intelligence-service';
import type { PythonTargetLookup } from './python-target-lookup';

const TARGET = {
    id: 'target-intel',
    kind: 'venv' as const,
    displayName: 'Intel venv',
    revision: 'rev-intel'
};

function findPython(requireJedi: boolean): string | undefined {
    const candidates = [process.env.NUKE_TEST_PYTHON, 'python3', 'python'].filter((candidate): candidate is string => Boolean(candidate));
    for (const candidate of candidates) {
        const probe = spawnSync(
            candidate,
            ['-c', requireJedi ? 'import jedi, sys; print(sys.executable)' : 'import sys; print(sys.executable)'],
            { encoding: 'utf8' }
        );
        if (probe.status === 0) {
            return probe.stdout.trim() || candidate;
        }
    }
    return undefined;
}

const PYTHON = findPython(false);
const PYTHON_WITH_JEDI = findPython(true);
const runnableIt = PYTHON ? it : it.skip;
const tempDirs: string[] = [];

function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-python-intel-'));
    tempDirs.push(dir);
    return dir;
}

function lookupFor(executable: string): PythonTargetLookup {
    const resolution: PythonTargetResolution = {
        target: TARGET,
        launch: {
            targetId: TARGET.id,
            revision: TARGET.revision,
            executable,
            kind: 'venv',
            cwdPolicy: 'document',
            environment: { PATH: process.env.PATH ?? '' }
        }
    };
    return { resolveExactTarget: vi.fn(async () => resolution) };
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('PythonIntelligenceService', () => {
    runnableIt('returns target evaluator completions and validates requests', async () => {
        const dir = makeTempDir();
        const service = new PythonIntelligenceService({ lookup: lookupFor(PYTHON as string), timeoutMs: 5000 });
        const result = await service.complete({
            targetId: TARGET.id,
            targetRevision: TARGET.revision,
            source: 'pri',
            line: 1,
            column: 4,
            cwd: dir
        });
        expect(result.ok).toBe(true);
        expect(result.items.map((item) => item.label)).toContain('print');
        const invalidPosition = await service.complete({
            targetId: TARGET.id,
            targetRevision: TARGET.revision,
            source: 'x',
            line: 0,
            column: 1,
            cwd: dir
        });
        expect(invalidPosition.ok).toBe(false);
        expect(invalidPosition.items).toEqual([]);
        const tooLarge = await service.hover({
            targetId: TARGET.id,
            targetRevision: TARGET.revision,
            source: 'x'.repeat(1024 * 1024 + 1),
            line: 1,
            column: 1,
            cwd: dir
        });
        expect(tooLarge.ok).toBe(false);
        expect(tooLarge.contents).toEqual([]);
        const signature = await service.signature({
            targetId: TARGET.id,
            targetRevision: TARGET.revision,
            source: 'print(',
            line: 1,
            column: 7,
            cwd: dir
        });
        expect(signature.ok).toBe(true);
        expect(Array.isArray(signature.signatures)).toBe(true);
        const invalidSignature = await service.signature({
            targetId: TARGET.id,
            targetRevision: TARGET.revision,
            source: 'x',
            line: 0,
            column: 1,
            cwd: dir
        });
        expect(invalidSignature.ok).toBe(false);
        expect(invalidSignature.signatures).toEqual([]);
    });

    const jediIt = PYTHON_WITH_JEDI ? it : it.skip;
    jediIt(
        'completes target-specific imports, hover and definitions using the selected environment',
        async () => {
            const dir = makeTempDir();
            fs.writeFileSync(
                path.join(dir, 'alpha_mod.py'),
                'def greet_alpha(who: str) -> str:\n    """Return an alpha greeting."""\n    return "alpha " + who\n',
                'utf8'
            );
            const service = new PythonIntelligenceService({ lookup: lookupFor(PYTHON_WITH_JEDI as string), timeoutMs: 10_000 });
            const filePath = path.join(dir, 'main.py');
            const completion = await service.complete({
                targetId: TARGET.id,
                targetRevision: TARGET.revision,
                source: 'import alpha_mod\nalpha_mod.gr',
                line: 2,
                column: 13,
                filePath,
                cwd: dir
            });
            expect(completion.ok).toBe(true);
            expect(completion.engine).toBe('jedi');
            expect(completion.items.some((item) => item.label === 'greet_alpha')).toBe(true);

            const hover = await service.hover({
                targetId: TARGET.id,
                targetRevision: TARGET.revision,
                source: "import alpha_mod\nalpha_mod.greet_alpha('x')",
                line: 2,
                column: 12,
                filePath,
                cwd: dir
            });
            expect(hover.ok).toBe(true);
            expect(hover.contents.join('\n')).toContain('greet_alpha');

            const definition = await service.definition({
                targetId: TARGET.id,
                targetRevision: TARGET.revision,
                source: "import alpha_mod\nalpha_mod.greet_alpha('x')",
                line: 2,
                column: 12,
                filePath,
                cwd: dir
            });
            expect(definition.ok).toBe(true);
            expect(definition.locations[0]).toMatchObject({
                filePath: path.join(dir, 'alpha_mod.py'),
                line: 1
            });
            expect(definition.locations[0].column).toBeGreaterThan(0);

            const signature = await service.signature({
                targetId: TARGET.id,
                targetRevision: TARGET.revision,
                source: 'import alpha_mod\nalpha_mod.greet_alpha(',
                line: 2,
                column: 23,
                filePath,
                cwd: dir
            });
            expect(signature.ok).toBe(true);
            expect(signature.signatures.length).toBeGreaterThan(0);
            expect(
                signature.signatures.some(
                    (entry) => entry.label.includes('greet_alpha') || entry.parameters.some((parameter) => parameter.label.includes('who'))
                )
            ).toBe(true);
        },
        30_000
    );
});
