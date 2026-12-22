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

vi.mock('@theia/test/lib/browser/test-service', () => ({
    TestRunProfileKind: { Run: 1, Debug: 2, Coverage: 3 },
    TestExecutionState: { Queued: 1, Running: 2, Passed: 3, Failed: 4, Skipped: 5, Errored: 6 }
}));

import { Emitter } from '@theia/core/lib/common';
import { TestExecutionState, TestRunProfileKind } from '@theia/test/lib/browser/test-service';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import type { PytestDiscoveryResult, PytestRunResult, PythonExitEvent, PythonOutputEvent } from '../../common/nuke-python-protocol';
import { NukePytestTestController, NukePytestTestItem } from './nuke-pytest-test-controller';

const TARGET: PythonTargetRef = {
    id: 'target-1',
    kind: 'venv',
    displayName: 'Project venv',
    displayPath: '/workspace/.venv/bin/python',
    revision: 'rev-1'
};

function createHarness(options: { discovery?: PytestDiscoveryResult; run?: PytestRunResult } = {}) {
    const outputEmitter = new Emitter<PythonOutputEvent>();
    const exitEmitter = new Emitter<PythonExitEvent>();
    const outputLines: string[] = [];
    const frontend = {
        discoverTests: vi.fn(
            async (): Promise<PytestDiscoveryResult> =>
                options.discovery ?? {
                    ok: true,
                    tests: [
                        { nodeId: 'tests/test_a.py::test_one', file: '/workspace/tests/test_a.py', name: 'test_one', line: 3 },
                        { nodeId: 'tests/test_a.py::test_two', file: '/workspace/tests/test_a.py', name: 'test_two', line: 8 },
                        { nodeId: 'tests/test_b.py::test_three', file: '/workspace/tests/test_b.py', name: 'test_three', line: 1 }
                    ]
                }
        ),
        runTests: vi.fn(async (): Promise<PytestRunResult> => options.run ?? { ok: true, exitCode: 1, events: [] }),
        stop: vi.fn(async () => ({ ok: true, stopped: ['job-1'] })),
        onOutput: outputEmitter.event,
        onExit: exitEmitter.event
    };
    const workspaceService = {
        roots: Promise.resolve([{ resource: { path: { fsPath: () => '/workspace' } } }]),
        tryGetRoots: () => [{ resource: { path: { fsPath: () => '/workspace' } } }]
    };
    const workspaceTrustService = { getWorkspaceTrust: vi.fn(async () => true) };
    const nukeCore = {
        listPythonTargets: vi.fn(async () => ({ targets: [TARGET], selectedTargetId: TARGET.id })),
        resolvePythonTarget: vi.fn(async () => ({ target: TARGET }))
    };
    const outputController = {
        appendSystemLine: vi.fn((line: string) => outputLines.push(line)),
        reveal: vi.fn()
    };
    const controller = new NukePytestTestController({
        frontend: frontend as never,
        workspaceService: workspaceService as never,
        workspaceTrustService: workspaceTrustService as never,
        nukeCore: nukeCore as never,
        outputController: outputController as never
    });
    return { controller, frontend, nukeCore, workspaceTrustService, outputLines, outputEmitter, exitEmitter };
}

const token = { isCancellationRequested: false } as never;

describe('NukePytestTestController', () => {
    it('discovers tests into workspace-relative file and test items with target description', async () => {
        const harness = createHarness();
        await harness.controller.refreshTests(token);
        expect(harness.frontend.discoverTests).toHaveBeenCalledWith({
            targetId: TARGET.id,
            targetRevision: TARGET.revision,
            workspaceRoot: '/workspace',
            cwd: '/workspace',
            targets: ['.']
        });
        expect(harness.controller.tests).toHaveLength(1);
        const root = harness.controller.tests[0] as NukePytestTestItem;
        expect(root.kind).toBe('root');
        expect(root.description).toContain('Project venv');
        expect(root.description).toContain('/workspace');
        expect(root.tests.map((item) => item.label)).toEqual(['tests/test_a.py', 'tests/test_b.py']);
        const file = root.tests[0] as NukePytestTestItem;
        expect(file.tests.map((item) => item.label)).toEqual(['test_one', 'test_two']);
        const testItem = file.tests[0] as NukePytestTestItem;
        expect(testItem.uri?.toString()).toContain('tests/test_a.py');
        expect(testItem.range?.start.line).toBe(2);
        expect(testItem.parent).toBe(file);
        expect(testItem.controller).toBe(harness.controller);
        expect(harness.outputLines.some((line) => line.includes('Discovered 3 Python test(s).'))).toBe(true);
    });

    it('reports discovery failures on the root item without starting processes', async () => {
        const harness = createHarness();
        harness.nukeCore.listPythonTargets.mockResolvedValueOnce({ targets: [], selectedTargetId: undefined } as never);
        await harness.controller.refreshTests(token);
        const root = harness.controller.tests[0] as NukePytestTestItem;
        expect(root.error).toMatch(/No Python environment is selected/);
        expect(root.tests).toEqual([]);
        expect(harness.frontend.discoverTests).not.toHaveBeenCalled();
    });

    it('runs selected tests, maps outcomes, captures output and supports cancellation by job id', async () => {
        let resolveRun!: (result: PytestRunResult) => void;
        const runPromise = new Promise<PytestRunResult>((resolve) => {
            resolveRun = resolve;
        });
        const harness = createHarness();
        harness.frontend.runTests.mockImplementationOnce(() => runPromise);
        await harness.controller.refreshTests(token);
        const root = harness.controller.tests[0] as NukePytestTestItem;
        const file = root.tests[0] as NukePytestTestItem;

        harness.controller.testRunProfiles[0].run('Run 1', [file], [], false);
        await vi.waitFor(() => expect(harness.frontend.runTests).toHaveBeenCalledTimes(1));
        expect(harness.frontend.runTests).toHaveBeenCalledWith({
            targetId: TARGET.id,
            targetRevision: TARGET.revision,
            workspaceRoot: '/workspace',
            cwd: '/workspace',
            targets: ['tests/test_a.py']
        });
        await vi.waitFor(() => expect(harness.controller.testRuns).toHaveLength(1));
        const run = harness.controller.testRuns[0];
        expect(run.isRunning).toBe(true);
        expect(run.items).toHaveLength(2);
        harness.outputEmitter.fire({
            schema: 1,
            id: 'job-1',
            kind: 'pytest',
            stream: 'system',
            text: 'Running Python tests...\n'
        });
        expect(run.getTestState(run.items[0])?.state).toBe(TestExecutionState.Running);
        run.cancel();
        expect(harness.frontend.stop).toHaveBeenCalledWith({ id: 'job-1' });

        resolveRun({
            ok: true,
            exitCode: 1,
            events: [
                { type: 'started', nodeId: 'tests/test_a.py::test_one' },
                { type: 'passed', nodeId: 'tests/test_a.py::test_one', duration: 0.25 },
                { type: 'failed', nodeId: 'tests/test_a.py::test_two', message: 'assertion exploded', line: 9 }
            ]
        });
        await vi.waitFor(() => expect(run.isRunning).toBe(false));
        expect(run.getTestState(run.items[0])?.state).toBe(TestExecutionState.Passed);
        const failed = run.getTestState(run.items[1]);
        expect(failed?.state).toBe(TestExecutionState.Failed);
        expect((failed as unknown as { messages: { message: string }[] }).messages[0].message).toBe('assertion exploded');
        expect(
            run
                .getOutput()
                .map((output) => output.output)
                .join('')
        ).toContain('Running Python tests');
        expect(harness.outputLines.some((line) => line.includes('Python tests completed') && line.includes('1 passed'))).toBe(true);
        expect(TestRunProfileKind.Run).toBe(harness.controller.testRunProfiles[0].kind);
    });

    it('marks tests failed when target changes while a run is in flight and clears runs', async () => {
        let resolveRun!: (result: PytestRunResult) => void;
        const runPromise = new Promise<PytestRunResult>((resolve) => {
            resolveRun = resolve;
        });
        const harness = createHarness();
        harness.frontend.runTests.mockImplementationOnce(() => runPromise);
        await harness.controller.refreshTests(token);
        const root = harness.controller.tests[0] as NukePytestTestItem;
        harness.controller.testRunProfiles[0].run('Run stale', [root.tests[0]], [], false);
        await vi.waitFor(() => expect(harness.frontend.runTests).toHaveBeenCalledTimes(1));
        // Simulate a profile/target refresh that changes the target revision.
        const changed = { ...TARGET, revision: 'rev-2' };
        harness.nukeCore.listPythonTargets.mockResolvedValue({ targets: [changed], selectedTargetId: changed.id } as never);
        harness.nukeCore.resolvePythonTarget.mockResolvedValue({ target: changed } as never);
        await harness.controller.refreshTests(token);
        resolveRun({ ok: true, exitCode: 0, events: [{ type: 'passed', nodeId: 'tests/test_a.py::test_one' }] });
        await vi.waitFor(() => expect(harness.controller.testRuns[0].isRunning).toBe(false));
        expect(harness.controller.testRuns[0].getTestState(harness.controller.testRuns[0].items[0])?.state).toBe(
            TestExecutionState.Errored
        );
        harness.controller.clearRuns();
        expect(harness.controller.testRuns).toEqual([]);
        harness.controller.dispose();
    });
});
