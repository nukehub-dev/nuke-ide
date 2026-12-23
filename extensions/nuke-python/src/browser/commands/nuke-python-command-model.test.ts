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

import * as path from 'path';
import { describe, expect, it } from 'vitest';
import type { NukeEnvironment } from 'nuke-core/lib/common/nuke-core-protocol';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import {
    buildFileRunRequest,
    EDITOR_MENU_WHEN,
    EDITOR_TOOLBAR_WHEN,
    environmentActivationCommand,
    extractSelectionSource,
    findContainingRoot,
    formatPytestDiscoverySummary,
    formatPytestRunSummary,
    inferEnvironmentRoot,
    isNotebookCellUri,
    isPythonDocument,
    isTestFilePath,
    mapLintDiagnosticsToProblems,
    matchEnvironmentForTarget,
    normalizePythonArguments,
    NUKE_PYTHON_COMMAND_CATEGORY,
    NUKE_PYTHON_COMMAND_IDS,
    NUKE_PYTHON_COMMAND_LABELS,
    TOOLS_MENU_ACTIVE_WHEN,
    validatePytestInputTarget
} from './nuke-python-command-model';

const TARGET: PythonTargetRef = {
    id: 'target-1',
    kind: 'venv',
    displayName: 'Test Env',
    revision: 'rev-1'
};

describe('nuke-python command model', () => {
    it('defines the expected command ids, labels, and gated when expressions', () => {
        expect(NUKE_PYTHON_COMMAND_IDS).toEqual({
            runFile: 'nuke.python.runFile',
            runSelection: 'nuke.python.runSelection',
            openTerminal: 'nuke.python.openTerminal',
            startRepl: 'nuke.python.startRepl',
            stop: 'nuke.python.stop',
            stopAll: 'nuke.python.stopAll',
            formatDocument: 'nuke.python.formatDocument',
            lintDocument: 'nuke.python.lintDocument',
            discoverTests: 'nuke.python.discoverTests',
            runTests: 'nuke.python.runTests',
            startLanguageServer: 'nuke.python.startLanguageServer',
            stopLanguageServer: 'nuke.python.stopLanguageServer',
            showLanguageServerStatus: 'nuke.python.showLanguageServerStatus'
        });
        expect(NUKE_PYTHON_COMMAND_CATEGORY).toBe('Nuke Python');
        expect(Object.values(NUKE_PYTHON_COMMAND_LABELS)).toEqual([
            'Run Python File',
            'Run Selection',
            'Open Python Terminal',
            'Start Python REPL',
            'Stop Python',
            'Stop All Python',
            'Format Python Document',
            'Lint Python Document',
            'Discover Python Tests',
            'Run Python Tests',
            'Start Python Language Server',
            'Stop Python Language Server',
            'Show Python Language Server Status'
        ]);
        expect(EDITOR_TOOLBAR_WHEN).toContain('nukePython.toolsActive');
        expect(EDITOR_TOOLBAR_WHEN).toContain('python');
        expect(EDITOR_MENU_WHEN).toContain('nukePython.toolsActive');
        expect(EDITOR_MENU_WHEN).toContain('editorLangId == python');
        expect(TOOLS_MENU_ACTIVE_WHEN).toBe('nukePython.toolsActive');
    });

    it('detects notebook cells and python documents', () => {
        expect(isNotebookCellUri('vscode-notebook-cell:/workspace/a.ipynb#cell')).toBe(true);
        expect(isNotebookCellUri('vscode-notebook-cell:///a')).toBe(true);
        expect(isNotebookCellUri('file:///workspace/a.py')).toBe(false);
        expect(isPythonDocument('file:///workspace/a.py', 'python')).toBe(true);
        expect(isPythonDocument('file:///workspace/a.py', 'plaintext')).toBe(false);
        expect(isPythonDocument('vscode-notebook-cell:/a.ipynb#1', 'python')).toBe(false);
        expect(isPythonDocument(undefined, 'python')).toBe(false);
    });

    it('normalizes configured arguments without changing values', () => {
        expect(normalizePythonArguments(['--flag', 'two words', 'héllo 🚀', 7, null])).toEqual(['--flag', 'two words', 'héllo 🚀']);
        expect(normalizePythonArguments('not array')).toEqual([]);
        expect(normalizePythonArguments(undefined)).toEqual([]);
        expect(normalizePythonArguments(Array.from({ length: 250 }, (_, index) => `a${index}`))).toHaveLength(200);
    });

    it('finds workspace roots and builds file run requests', () => {
        expect(findContainingRoot('/ws/src/a.py', ['/ws'])).toBe('/ws');
        expect(findContainingRoot('/other/a.py', ['/ws'])).toBeUndefined();
        expect(findContainingRoot('/ws2/a.py', ['/ws'])).toBeUndefined();
        const request = buildFileRunRequest({
            target: TARGET,
            scriptPath: '/ws/src/a.py',
            roots: ['/ws'],
            configuredArgs: ['--flag', 'two words']
        });
        expect(request).toEqual({
            targetId: 'target-1',
            targetRevision: 'rev-1',
            scriptPath: '/ws/src/a.py',
            args: ['--flag', 'two words'],
            cwd: '/ws/src',
            workspaceRoot: '/ws'
        });
        const outside = buildFileRunRequest({
            target: TARGET,
            scriptPath: '/outside/a.py',
            roots: ['/ws'],
            configuredArgs: undefined
        });
        expect(outside.workspaceRoot).toBeUndefined();
        expect(outside.cwd).toBe('/outside');
        expect(outside.args).toEqual([]);
    });

    it('extracts selections and current lines preserving indentation', () => {
        const document = {
            getText: (range: { start: { line: number; character: number }; end: { line: number; character: number } }) =>
                `[${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}]`,
            getLineContent: (lineNumber: number) => `line ${lineNumber}:    indented`
        };
        expect(
            extractSelectionSource(document, {
                start: { line: 0, character: 0 },
                end: { line: 0, character: 0 }
            })
        ).toBe('line 1:    indented');
        expect(
            extractSelectionSource(document, {
                start: { line: 2, character: 4 },
                end: { line: 4, character: 1 }
            })
        ).toBe('[2:4-4:1]');
        expect(
            extractSelectionSource(document, {
                start: { line: 4, character: 1 },
                end: { line: 2, character: 4 }
            })
        ).toBe('[2:4-4:1]');
        expect(extractSelectionSource(document, undefined)).toBe('line 1:    indented');
    });

    it('maps lint diagnostics to zero-based problem markers', () => {
        const markers = mapLintDiagnosticsToProblems([
            {
                line: 2,
                column: 3,
                endLine: 3,
                endColumn: 5,
                severity: 'error',
                code: 'F401',
                message: 'unused import'
            },
            {
                line: 1,
                column: 4,
                endLine: 1,
                endColumn: 2,
                severity: 'info',
                message: 'x'.repeat(2000)
            }
        ]);
        expect(markers).toHaveLength(2);
        expect(markers[0]).toEqual({
            range: {
                start: { line: 1, character: 2 },
                end: { line: 2, character: 4 }
            },
            severity: 1,
            source: 'Ruff',
            code: 'F401',
            message: 'unused import'
        });
        expect(markers[1].severity).toBe(3);
        expect(markers[1].range).toEqual({
            start: { line: 0, character: 3 },
            end: { line: 0, character: 3 }
        });
        expect(markers[1].message.length).toBe(1000);
        expect(markers[1].code).toBeUndefined();
        expect(mapLintDiagnosticsToProblems([], 10)).toEqual([]);
    });

    it('identifies test files and validates pytest targets', () => {
        expect(isTestFilePath('/ws/tests/test_math.py')).toBe(true);
        expect(isTestFilePath('/ws/src/app_test.py')).toBe(true);
        expect(isTestFilePath('/ws/src/app.py')).toBe(false);
        expect(isTestFilePath('/ws/tests/conftest.py')).toBe(false);
        expect(isTestFilePath('/ws/tests/helpers.py')).toBe(true);
        expect(validatePytestInputTarget('tests/test_math.py')).toEqual({ ok: true, target: 'tests/test_math.py' });
        expect(validatePytestInputTarget('  tests/  ')).toEqual({ ok: true, target: 'tests/' });
        expect(validatePytestInputTarget('-k').ok).toBe(false);
        expect(validatePytestInputTarget('/abs/path.py').ok).toBe(false);
        expect(validatePytestInputTarget('../outside.py').ok).toBe(false);
        expect(validatePytestInputTarget('').ok).toBe(false);
        expect(validatePytestInputTarget('a\u0000b').ok).toBe(false);
    });

    it('formats bounded discovery and run summaries', () => {
        const discovery = formatPytestDiscoverySummary(
            {
                ok: true,
                tests: [
                    { nodeId: 'tests/test_a.py::test_x', file: '/ws/tests/test_a.py', name: 'test_x', line: 3 },
                    { nodeId: 'tests/test_a.py::test_y', file: '/ws/tests/test_a.py', name: 'test_y' }
                ]
            },
            1
        );
        expect(discovery).toContain('Discovered 2 Python test(s).');
        expect(discovery).toContain('tests/test_a.py::test_x');
        expect(discovery).toContain(':3');
        expect(discovery).toContain('1 more test');
        expect(discovery).not.toContain('test_y');
        expect(formatPytestDiscoverySummary({ ok: true, tests: [] })).toContain('No tests collected');
        expect(formatPytestDiscoverySummary({ ok: false, tests: [], error: 'boom' })).toContain('boom');

        const hugeMessage = `AssertionError: ${'x'.repeat(5000)}`;
        const summary = formatPytestRunSummary({
            ok: true,
            exitCode: 1,
            events: [
                { type: 'passed', nodeId: 't::pass', duration: 0.01 },
                { type: 'failed', nodeId: 't::fail', duration: 0.5, message: hugeMessage },
                { type: 'error', nodeId: 't::err', message: 'setup failed' }
            ]
        });
        expect(summary).toContain('1 passed, 1 failed, 1 error');
        expect(summary).toContain('exit code 1');
        expect(summary).toContain('FAILED t::fail');
        expect(summary).toContain('ERROR t::err');
        expect(summary).toContain('[truncated]');
        expect(summary.length).toBeLessThan(7000);
    });

    it('matches environments by active Python command and builds activation commands', () => {
        const conda: NukeEnvironment = {
            name: 'conda-env',
            pythonPath: '/opt/conda/envs/conda-env/bin/python',
            envPath: '/opt/conda/envs/conda-env',
            type: 'conda'
        };
        const venv: NukeEnvironment = {
            name: 'venv-env',
            pythonPath: '/ws/.venv/bin/python',
            envPath: '/ws/.venv',
            type: 'venv'
        };
        expect(matchEnvironmentForTarget([conda, venv], conda, venv.pythonPath)).toBe(venv);
        expect(matchEnvironmentForTarget([conda, venv], conda, '/unknown')).toBe(conda);
        expect(matchEnvironmentForTarget([conda, venv], undefined, undefined)).toBeUndefined();
        expect(inferEnvironmentRoot('/ws/.venv/bin/python')).toBe('/ws/.venv');
        expect(inferEnvironmentRoot('/usr/bin/python3')).toBe('/usr');
        expect(inferEnvironmentRoot('/opt/python')).toBeUndefined();
        expect(environmentActivationCommand(venv, false)).toBe(". '/ws/.venv/bin/activate'\n");
        expect(environmentActivationCommand({ ...venv, envPath: "/tmp/weird env's" }, false)).toContain("'\\''");
        expect(environmentActivationCommand(venv, true)).toContain('Activate.ps1');
        expect(environmentActivationCommand(conda, false)).toBeUndefined();
        expect(path.isAbsolute('/ws/.venv/bin/activate')).toBe(true);
    });
});
