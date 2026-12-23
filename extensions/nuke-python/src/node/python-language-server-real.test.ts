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
 * Opt-in integration check against a real BasedPyright stdio server.
 *
 * Skipped unless `NUKE_TEST_BASEDPYRIGHT_SERVER` points at a local language
 * server executable (or npm `langserver.index.js`), and a Python interpreter is
 * available via `NUKE_TEST_PYTHON`/`python3`. Creates throwaway virtual
 * environments in the temporary directory; no project dependency is added.
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { describe, expect, it, vi } from 'vitest';
import type { PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import { PythonLanguageServerEvent } from '../common/nuke-python-language-server';
import { PythonLanguageServerService } from './python-language-server-service';
import { PythonTargetLookup } from './python-target-lookup';

function findPython(): string | undefined {
    const candidates = [process.env.NUKE_TEST_PYTHON, 'python3', 'python'].filter((candidate): candidate is string => Boolean(candidate));
    for (const candidate of candidates) {
        const probe = spawnSync(candidate, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
        if (probe.status === 0 && probe.stdout.trim().startsWith('3')) {
            return candidate;
        }
    }
    return undefined;
}

const SERVER = process.env.NUKE_TEST_BASEDPYRIGHT_SERVER;
const PYTHON = findPython();
const runnableIt = SERVER && PYTHON ? it : it.skip;

async function waitFor(condition: () => boolean, timeoutMs = 30_000): Promise<void> {
    const started = Date.now();
    while (!condition()) {
        if (Date.now() - started > timeoutMs) {
            throw new Error('Timed out waiting for basedpyright response');
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

describe('PythonLanguageServerService with real BasedPyright', () => {
    runnableIt(
        'uses two disjoint environments for diagnostics, hover markers, references and rename previews without disk edits',
        async () => {
            const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-basedpyright-e2e-'));
            const workspace = path.join(root, 'workspace');
            fs.mkdirSync(workspace, { recursive: true });
            const file = path.join(workspace, 'analysis.py');
            const diskContent = '# on disk\n';
            fs.writeFileSync(file, diskContent, 'utf8');
            const uri = pathToFileURL(file).href;
            const source = [
                'import labmarker',
                'made = labmarker.make()',
                'def scale(value: int) -> int:',
                '    return value * 2',
                'result = scale(3)',
                'bad: int = "oops"',
                ''
            ].join('\n');
            const targets = new Map<string, PythonTargetResolution>();
            let service: PythonLanguageServerService | undefined;
            try {
                for (const tag of ['alpha', 'beta']) {
                    const env = path.join(root, `${tag}-env`);
                    fs.mkdirSync(env, { recursive: true });
                    const venv = spawnSync(PYTHON as string, ['-m', 'venv', '--without-pip', env], { encoding: 'utf8' });
                    if (venv.status !== 0) {
                        throw new Error('Could not create disposable virtual environment.');
                    }
                    const python = path.join(env, 'bin', 'python');
                    const site = spawnSync(python, ['-I', '-c', 'import sysconfig; print(sysconfig.get_paths()["purelib"])'], {
                        encoding: 'utf8'
                    });
                    expect(site.status).toBe(0);
                    const purelib = site.stdout.trim();
                    const markerClass = tag === 'alpha' ? 'AlphaMarker' : 'BetaMarker';
                    fs.writeFileSync(
                        path.join(purelib, 'labmarker.py'),
                        `class ${markerClass}:\n    pass\n\ndef make() -> ${markerClass}:\n    return ${markerClass}()\n`,
                        'utf8'
                    );
                    const targetId = `target-${tag}`;
                    const revision = `rev-${tag}`;
                    targets.set(targetId, {
                        target: { id: targetId, kind: 'venv', displayName: `${tag} env`, revision },
                        launch: {
                            targetId,
                            revision,
                            executable: python,
                            kind: 'venv',
                            envPath: env,
                            cwdPolicy: 'document',
                            environment: { PATH: process.env.PATH ?? '' }
                        }
                    });
                }
                const lookup: PythonTargetLookup = {
                    resolveExactTarget: vi.fn(async (targetId: string, revision: string) => {
                        const entry = targets.get(targetId);
                        if (!entry || entry.target?.revision !== revision) {
                            return { error: 'staleTarget' as const };
                        }
                        return entry;
                    })
                };
                service = new PythonLanguageServerService({
                    lookup,
                    userPreferences: {
                        ready: Promise.resolve(),
                        getPreferences: () => ({ 'nuke.python.basedPyright.serverPath': SERVER })
                    },
                    initializeTimeoutMs: 30_000,
                    requestTimeoutMs: 20_000,
                    shutdownGraceMs: 2_000
                });
                const events: PythonLanguageServerEvent[] = [];
                const emit = (event: PythonLanguageServerEvent): void => {
                    events.push(event);
                };

                for (const tag of ['alpha', 'beta']) {
                    const targetId = `target-${tag}`;
                    const revision = `rev-${tag}`;
                    const started = await service.start(
                        'owner-real',
                        { targetId, targetRevision: revision, workspaceRoot: workspace },
                        emit
                    );
                    expect(started.ok).toBe(true);
                    expect(started.session?.serverName).toBe('basedpyright');
                    const sessionId = started.session!.sessionId;
                    const opened = await service.updateDocument('owner-real', {
                        sessionId,
                        uri,
                        version: 1,
                        source
                    });
                    expect(opened.ok).toBe(true);

                    const expectedClass = tag === 'alpha' ? 'AlphaMarker' : 'BetaMarker';
                    const hover = await service.hover('owner-real', {
                        sessionId,
                        uri,
                        line: 2,
                        column: 19,
                        documentVersion: 1
                    });
                    expect(hover.ok).toBe(true);
                    expect(hover.contents.join('\n')).toContain(expectedClass);
                    expect(hover.contents.join('\n')).not.toContain(tag === 'alpha' ? 'BetaMarker' : 'AlphaMarker');

                    const definition = await service.definition('owner-real', {
                        sessionId,
                        uri,
                        line: 2,
                        column: 19,
                        documentVersion: 1
                    });
                    expect(definition.ok).toBe(true);
                    expect(definition.locations.length).toBeGreaterThan(0);
                    expect(definition.locations.some((location) => decodeURIComponent(location.uri).includes(`${tag}-env`))).toBe(true);

                    const references = await service.references('owner-real', {
                        sessionId,
                        uri,
                        line: 5,
                        column: 10,
                        documentVersion: 1
                    });
                    expect(references.ok).toBe(true);
                    expect(references.locations.length).toBeGreaterThanOrEqual(2);
                    expect(references.locations.every((location) => location.uri === uri)).toBe(true);

                    const rename = await service.rename('owner-real', {
                        sessionId,
                        uri,
                        line: 5,
                        column: 10,
                        documentVersion: 1,
                        newName: 'rescaled'
                    });
                    expect(rename.ok).toBe(true);
                    expect(rename.applied).toBe(false);
                    expect(rename.totalEdits).toBeGreaterThanOrEqual(2);
                    expect(rename.files.some((entry) => entry.edits.some((edit) => edit.newText === 'rescaled'))).toBe(true);

                    await waitFor(() => {
                        const latest = events.filter(
                            (event) =>
                                event.kind === 'diagnostics' &&
                                event.sessionId === sessionId &&
                                event.uri === uri &&
                                event.diagnostics.length > 0
                        );
                        const last = latest[latest.length - 1];
                        return (
                            last?.kind === 'diagnostics' &&
                            last.diagnostics.some((diagnostic) => diagnostic.code === 'reportAssignmentType')
                        );
                    });
                    const diagnostics = await service.diagnostics('owner-real', { sessionId, uri });
                    expect(diagnostics.ok).toBe(true);
                    expect(diagnostics.diagnostics.some((diagnostic) => diagnostic.code === 'reportAssignmentType')).toBe(true);
                    expect(fs.readFileSync(file, 'utf8')).toBe(diskContent);

                    const changedSource = source.replace('bad: int = "oops"', 'bad: int = 42');
                    const changed = await service.updateDocument('owner-real', {
                        sessionId,
                        uri,
                        version: 2,
                        source: changedSource
                    });
                    expect(changed.ok).toBe(true);
                    await waitFor(() => {
                        const updated = events.filter(
                            (event) =>
                                event.kind === 'diagnostics' && event.sessionId === sessionId && event.uri === uri && event.version === 2
                        );
                        const last = updated[updated.length - 1];
                        return (
                            last?.kind === 'diagnostics' &&
                            !last.diagnostics.some((diagnostic) => diagnostic.code === 'reportAssignmentType')
                        );
                    });
                    const changedHover = await service.hover('owner-real', {
                        sessionId,
                        uri,
                        line: 2,
                        column: 19,
                        documentVersion: 2
                    });
                    expect(changedHover.ok).toBe(true);
                    expect(changedHover.contents.join('\n')).toContain(expectedClass);
                    expect(fs.readFileSync(file, 'utf8')).toBe(diskContent);

                    const stopped = await service.stop('owner-real', { sessionId });
                    expect(stopped).toMatchObject({ ok: true, stopped: true, sessionId });
                }
            } finally {
                await service?.disposeOwner('owner-real').catch(() => undefined);
                fs.rmSync(root, { recursive: true, force: true });
            }
        },
        90_000
    );
});
