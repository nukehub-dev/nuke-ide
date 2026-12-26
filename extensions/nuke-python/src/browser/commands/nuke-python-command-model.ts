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
 * Pure command model/helpers for Nuke Python.
 *
 * Kept free of DOM and Theia runtime imports so vitest can exercise request
 * building, precondition checks, lint marker mapping and result formatting.
 *
 * @module nuke-python/browser/commands
 */

import * as path from 'path';
import type { NukeEnvironment } from 'nuke-core/lib/common/nuke-core-protocol';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import type {
    PytestDiscoveryResult,
    PytestEvent,
    PytestRunResult,
    PythonLintDiagnostic,
    PythonRunRequest
} from '../../common/nuke-python-protocol';

/** Command ids owned by Nuke Python. */
export const NUKE_PYTHON_COMMAND_IDS = {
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
} as const;

/** Palette labels (grouped under the `Nuke Python` category). */
export const NUKE_PYTHON_COMMAND_LABELS = {
    runFile: 'Run Python File',
    runSelection: 'Run Selection',
    openTerminal: 'Open Python Terminal',
    startRepl: 'Start Python REPL',
    stop: 'Stop Python',
    stopAll: 'Stop All Python',
    formatDocument: 'Format Python Document',
    lintDocument: 'Lint Python Document',
    discoverTests: 'Discover Python Tests',
    runTests: 'Run Python Tests',
    startLanguageServer: 'Start Python Language Server',
    stopLanguageServer: 'Stop Python Language Server',
    showLanguageServerStatus: 'Show Python Language Server Status'
} as const;

export const NUKE_PYTHON_COMMAND_CATEGORY = 'Nuke Python';
export const PYTHON_LANGUAGE_ID = 'python';
export const RUFF_MARKER_OWNER = 'nuke-python-ruff';
export const EDITOR_TOOLBAR_WHEN = 'resourceLangId == python';
export const EDITOR_MENU_WHEN = 'editorLangId == python';

/** True when the URI belongs to a notebook cell rather than a standalone editor. */
export function isNotebookCellUri(uriString: string | undefined): boolean {
    return typeof uriString === 'string' && uriString.trim().toLowerCase().startsWith('vscode-notebook-cell:');
}

/** True when the URI belongs to a diff viewer rather than a standalone document. */
export function isDiffUri(uriString: string | undefined): boolean {
    return typeof uriString === 'string' && uriString.trim().toLowerCase().startsWith('diff:');
}

/** True for a standalone Python language document (never notebook cells or diff viewers). */
export function isPythonDocument(uriString: string | undefined, languageId: string | undefined): boolean {
    if (!uriString || isNotebookCellUri(uriString) || isDiffUri(uriString)) {
        return false;
    }
    return languageId === PYTHON_LANGUAGE_ID;
}

/** Normalize the configured arguments preference into a bounded string array. */
export function normalizePythonArguments(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const args: string[] = [];
    for (const entry of value) {
        if (typeof entry === 'string') {
            args.push(entry);
            if (args.length >= 200) {
                break;
            }
        }
    }
    return args;
}

/** Find the workspace root containing a file path, if any. */
export function findContainingRoot(filePath: string, roots: string[]): string | undefined {
    if (!filePath) {
        return undefined;
    }
    const resolvedFile = path.resolve(filePath);
    for (const root of roots) {
        if (!root) {
            continue;
        }
        const resolvedRoot = path.resolve(root);
        const relative = path.relative(resolvedRoot, resolvedFile);
        if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
            return resolvedRoot;
        }
    }
    return undefined;
}

/** Build the backend file-run request for a script path and preferences. */
export function buildFileRunRequest(options: {
    target: PythonTargetRef;
    scriptPath: string;
    roots: string[];
    configuredArgs: unknown;
}): PythonRunRequest {
    const resolvedScript = path.resolve(options.scriptPath);
    const workspaceRoot = findContainingRoot(resolvedScript, options.roots);
    const request: PythonRunRequest = {
        targetId: options.target.id,
        targetRevision: options.target.revision,
        scriptPath: resolvedScript,
        args: normalizePythonArguments(options.configuredArgs),
        cwd: path.dirname(resolvedScript)
    };
    if (workspaceRoot) {
        request.workspaceRoot = workspaceRoot;
    }
    return request;
}

/** Minimal document/selection surface used to extract selection source. */
export interface SelectionDocumentLike {
    getText(range: { start: { line: number; character: number }; end: { line: number; character: number } }): string;
    getLineContent(lineNumber: number): string;
}

export interface SelectionLike {
    start: { line: number; character: number };
    end: { line: number; character: number };
}

/**
 * Extract the selected text (or the current line when the selection is empty),
 * preserving indentation and trailing structure.
 */
export function extractSelectionSource(document: SelectionDocumentLike, selection: SelectionLike | undefined): string {
    const start = selection?.start ?? { line: 0, character: 0 };
    const end = selection?.end ?? start;
    const reversed = start.line > end.line || (start.line === end.line && start.character > end.character);
    const first = reversed ? end : start;
    const last = reversed ? start : end;
    if (first.line === last.line && first.character === last.character) {
        const lineContent = document.getLineContent(first.line + 1);
        return typeof lineContent === 'string' ? lineContent : '';
    }
    return document.getText({ start: first, end: last });
}

export interface ProblemDiagnosticLike {
    range: {
        start: { line: number; character: number };
        end: { line: number; character: number };
    };
    severity: 1 | 2 | 3;
    code?: string;
    source: string;
    message: string;
}

/** Convert protocol lint diagnostics (1-based) into 0-based problem markers. */
export function mapLintDiagnosticsToProblems(diagnostics: PythonLintDiagnostic[], max = 1000): ProblemDiagnosticLike[] {
    if (!Array.isArray(diagnostics)) {
        return [];
    }
    const result: ProblemDiagnosticLike[] = [];
    for (const diagnostic of diagnostics) {
        if (result.length >= max) {
            break;
        }
        if (!diagnostic || typeof diagnostic !== 'object') {
            continue;
        }
        const line = Math.max(0, Math.floor(Number(diagnostic.line) || 1) - 1);
        const column = Math.max(0, Math.floor(Number(diagnostic.column) || 1) - 1);
        let endLine = Math.max(0, Math.floor(Number(diagnostic.endLine) || line + 1) - 1);
        let endColumn = Math.max(0, Math.floor(Number(diagnostic.endColumn) || column + 1) - 1);
        if (endLine < line) {
            endLine = line;
            endColumn = column;
        } else if (endLine === line && endColumn < column) {
            endColumn = column;
        }
        const severity: 1 | 2 | 3 = diagnostic.severity === 'warning' ? 2 : diagnostic.severity === 'info' ? 3 : 1;
        const messageText = typeof diagnostic.message === 'string' ? diagnostic.message : '';
        const marker: ProblemDiagnosticLike = {
            range: {
                start: { line, character: column },
                end: { line: endLine, character: endColumn }
            },
            severity,
            source: 'Ruff',
            message: messageText.length > 1000 ? `${messageText.slice(0, 997)}...` : messageText
        };
        if (typeof diagnostic.code === 'string' && diagnostic.code.length > 0) {
            marker.code = diagnostic.code;
        }
        result.push(marker);
    }
    return result;
}

/** True when the file path looks like a pytest target file. */
export function isTestFilePath(filePath: string): boolean {
    const base = path.basename(filePath).toLowerCase();
    if (!base.endsWith('.py') || base === 'conftest.py' || base === '__init__.py') {
        return false;
    }
    if (base.startsWith('test_') || base.endsWith('_test.py')) {
        return true;
    }
    const segments = filePath
        .split(/[\\/]+/)
        .map((segment) => segment.toLowerCase())
        .filter((segment) => segment.length > 0);
    return segments.includes('tests') || segments.includes('test');
}

/** Validate a user-entered pytest target relative to the workspace root. */
export function validatePytestInputTarget(raw: string | undefined): { ok: true; target: string } | { ok: false; error: string } {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (trimmed.length === 0) {
        return { ok: false, error: 'Enter a test file or directory.' };
    }
    if (trimmed.startsWith('-')) {
        return { ok: false, error: 'Test targets cannot start with "-".' };
    }
    if (trimmed.includes('\u0000')) {
        return { ok: false, error: 'Test target path is invalid.' };
    }
    if (path.isAbsolute(trimmed)) {
        return { ok: false, error: 'Enter a path relative to the workspace root.' };
    }
    const segments = trimmed.split(/[\\/]+/);
    if (segments.includes('..')) {
        return { ok: false, error: 'Test target must stay inside the workspace.' };
    }
    return { ok: true, target: trimmed };
}

/** Format a bounded pytest discovery summary for the output channel. */
export function formatPytestDiscoverySummary(result: PytestDiscoveryResult, maxTests = 200): string {
    if (!result || !result.ok) {
        return `Python test discovery failed: ${result?.error ?? 'Unknown error.'}`;
    }
    const tests = Array.isArray(result.tests) ? result.tests : [];
    const lines: string[] = [`Discovered ${tests.length} Python test(s).`];
    if (tests.length === 0) {
        lines.push('No tests collected.');
        return lines.join('\n');
    }
    for (const test of tests.slice(0, maxTests)) {
        const location = test.file ? `${test.file}${test.line !== undefined ? `:${test.line}` : ''}` : '';
        const suffix = location ? ` (${location})` : '';
        lines.push(`  ${test.nodeId}${suffix}`);
    }
    if (tests.length > maxTests) {
        lines.push(`  ... ${tests.length - maxTests} more test(s)`);
    }
    return lines.join('\n');
}

function boundedTraceback(message: string, limit = 4096): string {
    if (message.length <= limit) {
        return message;
    }
    const marker = '\n... [truncated]';
    return `${message.slice(0, Math.max(0, limit - marker.length))}${marker}`;
}

/** Format a bounded pytest run summary with outcomes and tracebacks. */
export function formatPytestRunSummary(result: PytestRunResult, maxEvents = 500): string {
    const events = result && Array.isArray(result.events) ? result.events : [];
    const counts: Record<string, number> = {
        passed: 0,
        failed: 0,
        skipped: 0,
        xfailed: 0,
        xpassed: 0,
        error: 0
    };
    for (const event of events) {
        if (event && event.type in counts) {
            counts[event.type] += 1;
        }
    }
    const countSummary = Object.entries(counts)
        .filter(([, value]) => value > 0)
        .map(([key, value]) => `${value} ${key}`)
        .join(', ');
    const exitPart = typeof result?.exitCode === 'number' ? ` (exit code ${result.exitCode})` : '';
    const header = `Python tests ${result?.ok ? 'completed' : 'failed'}${exitPart}${countSummary ? `: ${countSummary}` : ''}`;
    const lines: string[] = [header];
    if (result?.error) {
        lines.push(`Error: ${boundedTraceback(result.error, 1000)}`);
    }
    const outcomeEvents = events.filter(
        (event): event is PytestEvent =>
            Boolean(event) &&
            (event.type === 'passed' ||
                event.type === 'failed' ||
                event.type === 'skipped' ||
                event.type === 'xfailed' ||
                event.type === 'xpassed' ||
                event.type === 'error')
    );
    for (const event of outcomeEvents.slice(0, maxEvents)) {
        const id = event.nodeId ?? '(unknown test)';
        const duration = typeof event.duration === 'number' ? ` [${event.duration.toFixed(3)}s]` : '';
        lines.push(`  ${event.type.toUpperCase()} ${id}${duration}`);
        if (event.message) {
            for (const messageLine of boundedTraceback(event.message).split(/\r?\n/)) {
                lines.push(`    ${messageLine}`);
            }
        }
    }
    if (outcomeEvents.length > maxEvents) {
        lines.push(`  ... ${outcomeEvents.length - maxEvents} more outcome(s)`);
    }
    return lines.join('\n');
}

/** Match the selected/active Python command to an environment list entry. */
export function matchEnvironmentForTarget(
    environments: NukeEnvironment[],
    selected: NukeEnvironment | undefined,
    activePythonCommand: string | undefined
): NukeEnvironment | undefined {
    const list = Array.isArray(environments) ? environments : [];
    if (activePythonCommand) {
        const match = list.find((environment) => environment.pythonPath === activePythonCommand);
        if (match) {
            return match;
        }
    }
    if (selected) {
        const match = list.find((environment) => environment.pythonPath === selected.pythonPath && environment.name === selected.name);
        return match ?? selected;
    }
    return undefined;
}

/** Infer the environment root from a Python executable path (bin/ or Scripts/). */
export function inferEnvironmentRoot(pythonPath: string): string | undefined {
    if (!pythonPath) {
        return undefined;
    }
    const parent = path.dirname(pythonPath);
    const parentName = path.basename(parent).toLowerCase();
    if (parentName === 'bin' || parentName === 'scripts') {
        return path.dirname(parent);
    }
    return undefined;
}

/** Shell command activating a venv/virtualenv in a terminal (trusted env path only). */
export function environmentActivationCommand(
    environment: Pick<NukeEnvironment, 'type' | 'envPath' | 'pythonPath'>,
    isWindows: boolean
): string | undefined {
    if (environment.type !== 'venv' && environment.type !== 'virtualenv') {
        return undefined;
    }
    const root = environment.envPath ?? inferEnvironmentRoot(environment.pythonPath);
    if (!root) {
        return undefined;
    }
    if (isWindows) {
        const script = path.win32.join(root, 'Scripts', 'Activate.ps1');
        return `& '${script.replace(/'/g, "''")}'\r\n`;
    }
    const script = path.posix.join(root, 'bin', 'activate');
    const quoted = `'${script.replace(/'/g, "'\\''")}'`;
    return `. ${quoted}\n`;
}
