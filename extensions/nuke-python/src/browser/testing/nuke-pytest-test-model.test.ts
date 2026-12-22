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
import {
    buildPytestTargets,
    buildPytestTestGroups,
    formatPytestTestDescription,
    mapPytestEventsToOutcomes
} from './nuke-pytest-test-model';

describe('Nuke pytest Test Explorer model', () => {
    it('groups discovered tests by workspace-relative file and ignores outside paths', () => {
        const root = '/workspace';
        const groups = buildPytestTestGroups(
            [
                { nodeId: 'tests/test_b.py::test_b', file: '/workspace/tests/test_b.py', name: 'test_b', line: 8 },
                { nodeId: 'tests/test_a.py::test_later', file: '/workspace/tests/test_a.py', name: 'test_later', line: 12 },
                { nodeId: 'tests/test_a.py::test_early', file: '/workspace/tests/test_a.py', name: 'test_early', line: 2 },
                { nodeId: 'tests/test_a.py::test_early', file: '/workspace/tests/test_a.py', name: 'duplicate', line: 99 },
                { nodeId: '/outside.py::test_out', file: '/outside.py', name: 'test_out', line: 1 }
            ],
            root
        );
        expect(groups.map((group) => group.relativeFile)).toEqual(['tests/test_a.py', 'tests/test_b.py']);
        expect(groups[0].tests.map((test) => test.nodeId)).toEqual(['tests/test_a.py::test_early', 'tests/test_a.py::test_later']);
        expect(groups[0].tests[0].line).toBe(2);
        expect(groups[0].absoluteFile).toBe('/workspace/tests/test_a.py');
    });

    it('maps pytest events to per-test outcomes and omits file collection errors', () => {
        const outcomes = mapPytestEventsToOutcomes([
            { type: 'collected', nodeId: 'a.py::test_a' },
            { type: 'started', nodeId: 'a.py::test_a' },
            { type: 'passed', nodeId: 'a.py::test_a', duration: 0.25 },
            { type: 'failed', nodeId: 'a.py::test_b', message: 'assertion failed', line: 10 },
            { type: 'skipped', nodeId: 'a.py::test_c' },
            { type: 'xfailed', nodeId: 'a.py::test_d' },
            { type: 'xpassed', nodeId: 'a.py::test_e' },
            { type: 'error', nodeId: 'a.py::test_f', message: 'fixture boom' },
            { type: 'error', message: 'collection failed' }
        ]);
        expect(outcomes).toEqual([
            { nodeId: 'a.py::test_a', state: 'passed', duration: 0.25 },
            { nodeId: 'a.py::test_b', state: 'failed', message: 'assertion failed', line: 10 },
            { nodeId: 'a.py::test_c', state: 'skipped' },
            { nodeId: 'a.py::test_d', state: 'skipped' },
            { nodeId: 'a.py::test_e', state: 'passed' },
            { nodeId: 'a.py::test_f', state: 'errored', message: 'fixture boom' }
        ]);
    });

    it('builds deduplicated run targets from root, file and case selections', () => {
        const groups = buildPytestTestGroups(
            [
                { nodeId: 'tests/test_a.py::test_one', file: '/workspace/tests/test_a.py', name: 'test_one', line: 1 },
                { nodeId: 'tests/test_a.py::test_two', file: '/workspace/tests/test_a.py', name: 'test_two', line: 5 },
                { nodeId: 'tests/test_b.py::test_three', file: '/workspace/tests/test_b.py', name: 'test_three', line: 1 }
            ],
            '/workspace'
        );
        expect(buildPytestTargets([{ kind: 'root' }], groups)).toEqual(['tests/test_a.py', 'tests/test_b.py']);
        expect(
            buildPytestTargets(
                [
                    { kind: 'test', nodeId: 'tests/test_a.py::test_one' },
                    { kind: 'file', relativeFile: 'tests/test_a.py' },
                    { kind: 'test', nodeId: 'tests/test_a.py::test_one' },
                    { kind: 'test', nodeId: '-k' }
                ],
                groups
            )
        ).toEqual(['tests/test_a.py::test_one', 'tests/test_a.py']);
        expect(formatPytestTestDescription(4, 0.125)).toBe('line 4 · 0.125s');
        expect(formatPytestTestDescription(undefined, undefined)).toBeUndefined();
    });
});
