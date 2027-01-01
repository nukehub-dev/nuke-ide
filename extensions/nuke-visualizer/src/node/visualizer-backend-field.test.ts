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

import { afterEach, describe, expect, it } from 'vitest';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { VisualizerBackendServiceImpl } from './visualizer-backend-service';
import { WOUT_REQUIREMENTS } from '../common/base-visualizer-protocol';
import { WOUT_FIELD_ANGLES_PER_PERIOD, WOUT_FIELD_MAX_JSON_BYTES, WOUT_FIELD_THETA_COUNT, WoutField } from '../common/wout-field-protocol';

interface ExecCall {
    script: string;
    args: string[];
    options: { requirements?: unknown; timeout?: number; maxBuffer?: number } | undefined;
}

const tempRoots: string[] = [];

function tempSource(content = 'synthetic-wout-bytes'): { dir: string; file: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-wout-field-source-'));
    tempRoots.push(dir);
    const file = path.join(dir, 'wout_case.nc');
    fs.writeFileSync(file, content);
    return { dir, file };
}

function digestOf(content: string): string {
    return crypto.createHash('sha256').update(content).digest('hex');
}

function basenameForDigest(digest: string): string {
    const key = crypto.createHash('sha256').update(`wout-v1\0${digest}`).digest('hex');
    return `wout_${key}.vtp`;
}

function fieldPayload(digest: string, rows = [1, 2, 4]): WoutField {
    return {
        version: 1,
        digest,
        ns: 9,
        nfp: 3,
        samples: { angles: WOUT_FIELD_ANGLES_PER_PERIOD, theta: WOUT_FIELD_THETA_COUNT },
        rows,
        interpolation: 'linear-half-grid',
        unit: 'T',
        magnitudes: Array.from({ length: WOUT_FIELD_ANGLES_PER_PERIOD }, () =>
            Array.from({ length: WOUT_FIELD_THETA_COUNT }, () => rows.map(() => 1.5))
        )
    };
}

function serviceWith(
    result:
        | { status: number | null; stdout: string; stderr: string }
        | ((args: string[]) => { status: number | null; stdout: string; stderr: string })
): { service: VisualizerBackendServiceImpl; calls: ExecCall[]; detectCalls: unknown[]; findScripts: string[] } {
    const service = Object.create(VisualizerBackendServiceImpl.prototype) as VisualizerBackendServiceImpl;
    const calls: ExecCall[] = [];
    const detectCalls: unknown[] = [];
    const findScripts: string[] = [];
    (service as unknown as { pythonHelper: unknown }).pythonHelper = {
        findScript: (name: string) => {
            findScripts.push(name);
            return `/python/${name}`;
        },
        detectPython: async (requirements: unknown) => {
            detectCalls.push(requirements);
            return { command: 'python-with-field' };
        },
        executeScript: async (script: string, args: string[], options?: ExecCall['options']) => {
            calls.push({ script, args, options });
            return typeof result === 'function' ? result(args) : result;
        }
    };
    return { service, calls, detectCalls, findScripts };
}

afterEach(() => {
    for (const root of tempRoots.splice(0)) {
        try {
            fs.rmSync(root, { recursive: true, force: true });
        } catch {
            // best effort cleanup
        }
    }
});

describe('VisualizerBackendServiceImpl WOUT field RPC', () => {
    it('calls base.wout-field with the geometry basename and WOUT requirements', async () => {
        const content = 'synthetic-wout-bytes';
        const source = tempSource(content);
        const digest = digestOf(content);
        const payload = fieldPayload(digest);
        const { service, calls, detectCalls, findScripts } = serviceWith({
            status: 0,
            stdout: `${JSON.stringify(payload)}\n`,
            stderr: ''
        });
        const expected = basenameForDigest(digest);

        const result = await service.loadWoutField(source.file, expected);

        expect(result).toEqual(payload);
        expect(findScripts).toEqual(['server.py']);
        expect(detectCalls).toEqual([WOUT_REQUIREMENTS]);
        expect(calls).toHaveLength(1);
        expect(calls[0].script).toBe('/python/server.py');
        expect(calls[0].args).toEqual(['base.wout-field', '--file', source.file, '--artifact-basename', expected]);
        expect(calls[0].options?.requirements).toBe(WOUT_REQUIREMENTS);
        expect(calls[0].options?.timeout).toBe(120_000);
        expect(calls[0].options?.maxBuffer).toBeGreaterThanOrEqual(WOUT_FIELD_MAX_JSON_BYTES);
        expect(calls[0].options?.maxBuffer).toBeLessThanOrEqual(16 * 1024 * 1024);
    });

    it('validates paths and artifact basenames before python detection', async () => {
        const source = tempSource();
        const expected = basenameForDigest(digestOf('synthetic-wout-bytes'));
        const { service, calls, detectCalls, findScripts } = serviceWith({ status: 0, stdout: '', stderr: '' });

        await expect(service.loadWoutField('', expected)).rejects.toThrow(/non-empty/);
        await expect(service.loadWoutField('relative/wout.nc', expected)).rejects.toThrow(/absolute/);
        await expect(service.loadWoutField(`/tmp/wout\0.nc`, expected)).rejects.toThrow(/NUL/);
        await expect(service.loadWoutField(source.file, '')).rejects.toThrow(/non-empty/);
        await expect(service.loadWoutField(source.file, 'wout_short.vtp')).rejects.toThrow(/content-keyed/);
        await expect(service.loadWoutField(source.file, '../' + expected)).rejects.toThrow(/content-keyed/);
        await expect(service.loadWoutField(source.file, `${expected}\0`)).rejects.toThrow(/invalid/);
        await expect(service.loadWoutField('/no/such/wout.nc', expected)).rejects.toThrow(/not found/);
        expect(calls).toEqual([]);
        expect(detectCalls).toEqual([]);
        expect(findScripts).toEqual([]);
    });

    it('rejects invalid field output, digest/basename mismatches and failed command messages', async () => {
        const content = 'synthetic-wout-bytes';
        const source = tempSource(content);
        const digest = digestOf(content);
        const expected = basenameForDigest(digest);
        const payload = JSON.parse(JSON.stringify(fieldPayload(digest)));
        payload.magnitudes[0][0][0] = -1;
        const bad = serviceWith({ status: 0, stdout: JSON.stringify(payload), stderr: '' });
        await expect(bad.service.loadWoutField(source.file, expected)).rejects.toThrow(/Invalid WOUT field output/);

        const wrongArtifact = fieldPayload(digest);
        const wrongArtifactBasename = basenameForDigest(digestOf('other-source'));
        const mismatch = serviceWith({ status: 0, stdout: JSON.stringify(wrongArtifact), stderr: '' });
        await expect(mismatch.service.loadWoutField(source.file, wrongArtifactBasename)).rejects.toThrow(
            /does not match the validated geometry artifact basename/
        );

        const wrongDigest = serviceWith({ status: 0, stdout: JSON.stringify(fieldPayload(digestOf('different'))), stderr: '' });
        await expect(wrongDigest.service.loadWoutField(source.file, expected)).rejects.toThrow(/Invalid WOUT field output/);

        const wrongSourceDigest = fieldPayload(digestOf('other-content'));
        const sourceMismatch = serviceWith({
            status: 0,
            stdout: JSON.stringify(fieldPayload(digestOf('other-content'))),
            stderr: ''
        });
        await expect(sourceMismatch.service.loadWoutField(source.file, basenameForDigest(wrongSourceDigest.digest))).rejects.toThrow(
            /does not match the original source file/
        );

        const failed = serviceWith({
            status: 1,
            stdout: '',
            stderr: '{"error": "Stale geometry artifact basename: reload the equilibrium"}'
        });
        await expect(failed.service.loadWoutField(source.file, expected)).rejects.toThrow('Stale geometry artifact basename');

        const malformed = serviceWith({ status: 0, stdout: 'not json', stderr: '' });
        await expect(malformed.service.loadWoutField(source.file, expected)).rejects.toThrow(/Invalid WOUT field output/);
    });

    it('rejects a source changed during evaluation', async () => {
        const content = 'synthetic-wout-bytes';
        const source = tempSource(content);
        const digest = digestOf(content);
        const expected = basenameForDigest(digest);
        const payload = fieldPayload(digest);
        const { service } = serviceWith((args) => {
            const file = args[2];
            const after = fs.statSync(file);
            fs.writeFileSync(file, 'changed-content-during-evaluation');
            fs.utimesSync(file, after.atime, new Date(after.mtimeMs + 5000));
            return { status: 0, stdout: JSON.stringify(payload), stderr: '' };
        });

        await expect(service.loadWoutField(source.file, expected)).rejects.toThrow(/changed during conversion/);
    });
});
