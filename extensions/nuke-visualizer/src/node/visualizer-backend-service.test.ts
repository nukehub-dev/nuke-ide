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
 * Tests for the series RPC seam in `VisualizerBackendServiceImpl`: the
 * shared `base.xdmf-series` / `base.exodus-series` commands must run with
 * their own requirement sets, pass the decimation options through, parse the
 * stdout payload, and surface the base-plugin JSON error text on failure.
 */

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { VisualizerBackendServiceImpl } from './visualizer-backend-service';
import {
    EXODUS_REQUIREMENTS,
    FieldProbeResult,
    FieldSeries,
    WOUT_REQUIREMENTS,
    XDMF_REQUIREMENTS
} from '../common/base-visualizer-protocol';
import {
    WOUT_ANGLES_PER_PERIOD,
    WOUT_MAX_JSON_BYTES,
    WOUT_MAX_SOURCE_BYTES,
    WOUT_MAX_VTK_PATH_LENGTH,
    WOUT_MAX_VTP_BYTES,
    WOUT_THETA_COUNT,
    WoutSnapshot
} from '../common/wout-protocol';

interface ExecResult {
    status: number | null;
    stdout: string;
    stderr: string;
}

interface ExecOptions {
    requirements?: unknown;
    timeout?: number;
    maxBuffer?: number;
}

interface ExecCall {
    script: string;
    args: string[];
    options: ExecOptions | undefined;
}

interface FakePython {
    calls: ExecCall[];
    detectCalls: unknown[];
}

function seriesPayload(): FieldSeries {
    return {
        sourceFile: '/tmp/field.xdmf',
        nSteps: 1,
        arrays: [{ name: 'H', location: 'node', range: [0, 1] }],
        steps: [
            {
                index: 0,
                time: 0,
                mesh: {
                    nNodes: 2,
                    nElements: 1,
                    nodes: [
                        [0, 0, 0],
                        [1, 0, 0]
                    ],
                    blocks: [{ name: 'mesh', count: 1 }]
                },
                values: { H: { min: 0, max: 1, mean: 0.5, count: 2, samples: [0, 1] } }
            }
        ]
    };
}

function fieldProbePayload(): FieldProbeResult {
    return {
        sourceFile: '/tmp/field.xdmf',
        points: [[1, 0, 0]],
        arrays: ['H', 'T'],
        findings: [],
        steps: [
            { time: 0.5, values: { H: [0.2], T: [310] } },
            { time: 1, values: { H: [0.4], T: [360] } },
            { time: 2, values: { H: [0.6], T: [420] } }
        ]
    };
}

function serviceWith(result: ExecResult): { service: VisualizerBackendServiceImpl; fake: FakePython } {
    // Bypass DI: the command methods only touch pythonHelper and the logger.
    const service = Object.create(VisualizerBackendServiceImpl.prototype) as VisualizerBackendServiceImpl;
    const fake: FakePython = { calls: [], detectCalls: [] };
    (service as unknown as { pythonHelper: unknown }).pythonHelper = {
        findScript: (name: string) => `/python/${name}`,
        detectPython: async (requirements: unknown) => {
            fake.detectCalls.push(requirements);
            return { command: 'python-with-xdmf' };
        },
        executeScript: async (script: string, args: string[], options?: ExecOptions) => {
            fake.calls.push({ script, args, options });
            return result;
        }
    };
    return { service, fake };
}

const woutPrivateRoot = path.join(os.tmpdir(), 'nuke-visualizer');
const woutPrivateDir = path.join(woutPrivateRoot, 'wout');
let createdPrivateRoot = false;
let createdPrivateDir = false;
let woutPrivateDirsReady = false;
const trackedArtifacts = new Set<string>();
const trackedSourceRoots: string[] = [];

interface WoutFakePython {
    calls: ExecCall[];
    detectCalls: unknown[];
    findScripts: string[];
}

interface WoutLoadHandle {
    service: VisualizerBackendServiceImpl;
    fake: WoutFakePython;
}

function ensureWoutPrivateDirs(): void {
    if (woutPrivateDirsReady) {
        return;
    }
    if (!fs.existsSync(woutPrivateRoot)) {
        fs.mkdirSync(woutPrivateRoot, { mode: 0o700 });
        fs.chmodSync(woutPrivateRoot, 0o700);
        createdPrivateRoot = true;
    }
    if (!fs.existsSync(woutPrivateDir)) {
        fs.mkdirSync(woutPrivateDir, { mode: 0o700 });
        fs.chmodSync(woutPrivateDir, 0o700);
        createdPrivateDir = true;
    }
    woutPrivateDirsReady = true;
}

function nextWoutArtifactName(): string {
    return `wout_${crypto.randomBytes(32).toString('hex')}.vtp`;
}

function createWoutArtifact(content = 'valid-vtp-bytes'): string {
    ensureWoutPrivateDirs();
    const artifactPath = path.join(woutPrivateDir, nextWoutArtifactName());
    fs.writeFileSync(artifactPath, content, { mode: 0o600 });
    trackedArtifacts.add(artifactPath);
    return artifactPath;
}

function makeWoutSource(
    content = 'synthetic-wout-netCDF-bytes',
    name = 'wout_case.nc',
    prefix = 'nuke-wout-source-'
): { dir: string; file: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    trackedSourceRoots.push(dir);
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return { dir, file };
}

function makeTempDir(prefix = 'nuke-wout-temp-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    trackedSourceRoots.push(dir);
    return dir;
}

function validWoutSnapshot(vtkPath: string): WoutSnapshot {
    const levels = [
        { index: 1, s: 0.5 },
        { index: 2, s: 1 }
    ];
    return {
        version: 1,
        vtkPath,
        nfp: 3,
        ns: 3,
        periodDeg: 120,
        ierFlag: 0,
        levels,
        anglesPerPeriod: WOUT_ANGLES_PER_PERIOD,
        thetaCount: WOUT_THETA_COUNT,
        rz: new Array(WOUT_ANGLES_PER_PERIOD * WOUT_THETA_COUNT * levels.length * 2).fill(0.25),
        profiles: { s: [0, 0.5, 1], iotaf: [0.7, 0.8, 0.9], presf: [100000, 50000, 0] },
        warnings: []
    };
}

function woutSuccessResult(vtkPath: string): ExecResult {
    return { status: 0, stdout: `${JSON.stringify(validWoutSnapshot(vtkPath))}\n`, stderr: '' };
}

function woutServiceWith(
    result: ExecResult | ((script: string, args: string[], options?: ExecOptions) => ExecResult | Promise<ExecResult>),
    options?: { detectError?: Error }
): WoutLoadHandle {
    const service = Object.create(VisualizerBackendServiceImpl.prototype) as VisualizerBackendServiceImpl;
    const fake: WoutFakePython = { calls: [], detectCalls: [], findScripts: [] };
    (service as unknown as { pythonHelper: unknown }).pythonHelper = {
        findScript: (name: string) => {
            fake.findScripts.push(name);
            return `/python/${name}`;
        },
        detectPython: async (requirements: unknown) => {
            fake.detectCalls.push(requirements);
            if (options?.detectError) {
                throw options.detectError;
            }
            return { command: 'python-with-wout' };
        },
        executeScript: async (script: string, args: string[], execOptions?: ExecOptions) => {
            fake.calls.push({ script, args, options: execOptions });
            return typeof result === 'function' ? await result(script, args, execOptions) : result;
        }
    };
    return { service, fake };
}

afterEach(() => {
    for (const artifactPath of Array.from(trackedArtifacts)) {
        try {
            const stat = fs.lstatSync(artifactPath);
            if (stat.isSymbolicLink() || stat.isFile()) {
                fs.unlinkSync(artifactPath);
            } else if (stat.isDirectory()) {
                fs.rmdirSync(artifactPath);
            }
        } catch {
            // Already removed by the test.
        }
    }
    trackedArtifacts.clear();
    for (const root of trackedSourceRoots.splice(0)) {
        try {
            fs.rmSync(root, { recursive: true, force: true });
        } catch {
            // Best-effort cleanup of test-owned temp trees.
        }
    }
});

afterAll(() => {
    if (createdPrivateDir) {
        try {
            if (fs.readdirSync(woutPrivateDir).length === 0) {
                fs.rmdirSync(woutPrivateDir);
            }
        } catch {
            // Preserve the directory if anything else created an entry.
        }
    }
    if (createdPrivateRoot) {
        try {
            if (fs.readdirSync(woutPrivateRoot).length === 0) {
                fs.rmdirSync(woutPrivateRoot);
            }
        } catch {
            // Preserve the directory if anything else created an entry.
        }
    }
});

describe('VisualizerBackendServiceImpl field series RPC', () => {
    it('runs base.xdmf-series with the XDMF requirements and option caps', async () => {
        const payload = seriesPayload();
        const { service, fake } = serviceWith({ status: 0, stdout: JSON.stringify(payload), stderr: '' });

        const series = await service.getFieldSeries('/tmp/field.xdmf', 2, 50);

        expect(series).toEqual(payload);
        expect(fake.detectCalls).toEqual([XDMF_REQUIREMENTS]);
        expect(fake.calls).toHaveLength(1);
        expect(fake.calls[0].script).toBe('/python/server.py');
        expect(fake.calls[0].args).toEqual(['base.xdmf-series', '--file', '/tmp/field.xdmf', '--max-steps', '2', '--max-points', '50']);
        expect(fake.calls[0].options?.requirements).toBe(XDMF_REQUIREMENTS);
        expect((fake.calls[0].options as { maxBuffer?: number } | undefined)?.maxBuffer).toBe(256 * 1024 * 1024);
    });

    it('omits the optional caps when the caller leaves them undefined', async () => {
        const { service, fake } = serviceWith({ status: 0, stdout: JSON.stringify(seriesPayload()), stderr: '' });

        await service.getFieldSeries('/tmp/field.xdmf');

        expect(fake.calls[0].args).toEqual(['base.xdmf-series', '--file', '/tmp/field.xdmf']);
    });

    it('surfaces the stderr JSON error text for a failed extraction', async () => {
        const { service } = serviceWith({
            status: 1,
            stdout: '',
            stderr: '{"error": "h5py is not installed (required for VTKHDF series)"}'
        });

        await expect(service.getFieldSeries('/tmp/field.vtkhdf')).rejects.toThrow('h5py is not installed');
    });

    it('keeps getExodusSeries on its own requirement set', async () => {
        const payload = seriesPayload();
        const { service, fake } = serviceWith({ status: 0, stdout: JSON.stringify(payload), stderr: '' });

        await service.getExodusSeries('/tmp/series.e', 3);

        expect(fake.detectCalls).toEqual([EXODUS_REQUIREMENTS]);
        expect(fake.calls[0].args).toEqual(['base.exodus-series', '--file', '/tmp/series.e', '--max-steps', '3']);
        expect(fake.calls[0].options?.requirements).toBe(EXODUS_REQUIREMENTS);
    });
});

describe('VisualizerBackendServiceImpl field probe RPC', () => {
    it('runs base.xdmf-probe with points and comma-joined arrays', async () => {
        const payload = fieldProbePayload();
        const { service, fake } = serviceWith({ status: 0, stdout: JSON.stringify(payload), stderr: '' });

        const result = await service.getFieldProbe('/tmp/field.xdmf', [[1, 0, 0]], ['H', 'T']);

        expect(result).toEqual(payload);
        expect(fake.detectCalls).toEqual([XDMF_REQUIREMENTS]);
        expect(fake.calls).toHaveLength(1);
        expect(fake.calls[0].script).toBe('/python/server.py');
        expect(fake.calls[0].args).toEqual(['base.xdmf-probe', '--file', '/tmp/field.xdmf', '--points', '[[1,0,0]]', '--arrays', 'H,T']);
        expect(fake.calls[0].options?.requirements).toBe(XDMF_REQUIREMENTS);
    });

    it('omits --arrays when every point array should be probed', async () => {
        const { service, fake } = serviceWith({ status: 0, stdout: JSON.stringify(fieldProbePayload()), stderr: '' });

        await service.getFieldProbe('/tmp/field.xdmf', [
            [0, 0, 0],
            [1, 0, 0]
        ]);
        await service.getFieldProbe('/tmp/field.xdmf', [[0, 0, 0]], []);

        expect(fake.calls[0].args).toEqual(['base.xdmf-probe', '--file', '/tmp/field.xdmf', '--points', '[[0,0,0],[1,0,0]]']);
        expect(fake.calls[1].args).toEqual(['base.xdmf-probe', '--file', '/tmp/field.xdmf', '--points', '[[0,0,0]]']);
    });

    it('surfaces the command JSON error text for a failed probe', async () => {
        const { service } = serviceWith({
            status: 1,
            stdout: '',
            stderr: '{"error": "probe points must contain 1-256 [x, y, z] triples (got 0)"}'
        });

        await expect(service.getFieldProbe('/tmp/field.xdmf', [[0, 0, 0]])).rejects.toThrow('1-256');
    });

    it('parses the stdout payload even when the command echoed log lines', async () => {
        const payload = fieldProbePayload();
        const { service } = serviceWith({
            status: 0,
            stdout: `[XDMF] reading\n${JSON.stringify(payload)}`,
            stderr: ''
        });

        await expect(service.getFieldProbe('/tmp/field.xdmf', [[1, 0, 0]])).resolves.toEqual(payload);
    });
});

describe('VisualizerBackendServiceImpl WOUT RPC', () => {
    it('uses dedicated WOUT requirements without new default environment requirements', () => {
        expect(WOUT_REQUIREMENTS.map((requirement) => requirement.name)).toEqual(['netCDF4', 'numpy', 'vtk']);
        expect(WOUT_REQUIREMENTS.every((requirement) => requirement.required === true)).toBe(true);
        const names = WOUT_REQUIREMENTS.map((requirement) => requirement.name.toLowerCase());
        for (const forbidden of ['scipy', 'openmc', 'pymoab', 'moab', 'gmsh', 'parastell']) {
            expect(names).not.toContain(forbidden);
        }
    });

    it('runs base.wout with separate arguments, bounded options and the dedicated requirements', async () => {
        const source = makeWoutSource();
        const artifact = createWoutArtifact('vtk-payload');
        const snapshot = validWoutSnapshot(artifact);
        const { service, fake } = woutServiceWith({ status: 0, stdout: `${JSON.stringify(snapshot)}\n`, stderr: '' });

        const result = await service.loadWout(source.file);

        expect(result).toEqual(snapshot);
        expect(fake.findScripts).toEqual(['server.py']);
        expect(fake.detectCalls).toEqual([WOUT_REQUIREMENTS]);
        expect(fake.calls).toHaveLength(1);
        expect(fake.calls[0].script).toBe('/python/server.py');
        expect(fake.calls[0].args).toEqual(['base.wout', '--file', source.file]);
        expect(fake.calls[0].options?.requirements).toBe(WOUT_REQUIREMENTS);
        expect(fake.calls[0].options?.timeout).toBe(120_000);
        expect(fake.calls[0].options?.maxBuffer).toBeGreaterThanOrEqual(WOUT_MAX_JSON_BYTES);
        expect(fake.calls[0].options?.maxBuffer).toBeLessThanOrEqual(16 * 1024 * 1024);
        expect(fs.readFileSync(source.file, 'utf8')).toBe('synthetic-wout-netCDF-bytes');
        expect(fs.readFileSync(artifact, 'utf8')).toBe('vtk-payload');
    });

    it('preserves a source path containing spaces as one argument', async () => {
        const source = makeWoutSource('spaced source', 'wout file with spaces.nc', 'nuke wout source-');
        const artifact = createWoutArtifact();
        const { service, fake } = woutServiceWith(woutSuccessResult(artifact));

        await service.loadWout(source.file);

        expect(fake.calls[0].args).toEqual(['base.wout', '--file', source.file]);
        expect(fake.calls[0].args).toHaveLength(3);
        expect(fake.calls[0].args[2]).toContain(' ');
    });

    it('decodes a valid v1 payload with null status, omitted optional profiles and warnings', async () => {
        const source = makeWoutSource();
        const artifact = createWoutArtifact();
        const snapshot = validWoutSnapshot(artifact);
        snapshot.ierFlag = null;
        snapshot.profiles = { s: [0, 0.5, 1] };
        snapshot.warnings = ['diagnostic geometry warning'];
        const { service } = woutServiceWith({ status: 0, stdout: JSON.stringify(snapshot), stderr: '' });

        const result = await service.loadWout(source.file);

        expect(result).toEqual(snapshot);
        expect(result.ierFlag).toBeNull();
        expect(result.profiles.iotaf).toBeUndefined();
        expect(result.profiles.presf).toBeUndefined();
        expect(result.warnings).toEqual(['diagnostic geometry warning']);
    });

    it('rejects invalid WOUT source paths before Python detection', async () => {
        const { service, fake } = woutServiceWith({ status: 0, stdout: '', stderr: '' });

        await expect(service.loadWout('')).rejects.toThrow(/non-empty/);
        await expect(service.loadWout('relative/wout.nc')).rejects.toThrow(/absolute/);
        await expect(service.loadWout('/tmp/wout\0.nc')).rejects.toThrow(/NUL/);
        await expect(service.loadWout(`/${'x'.repeat(WOUT_MAX_VTK_PATH_LENGTH)}`)).rejects.toThrow(/exceeds/);
        await expect(service.loadWout(path.join(os.tmpdir(), `nuke-wout-missing-${process.pid}-${Date.now()}.nc`))).rejects.toThrow(
            /not found/
        );

        const directory = makeTempDir();
        await expect(service.loadWout(directory)).rejects.toThrow(/regular file/);

        const empty = makeWoutSource('');
        await expect(service.loadWout(empty.file)).rejects.toThrow(/empty/);

        const huge = makeWoutSource('x');
        const hugePath = path.join(huge.dir, 'wout_huge.nc');
        const fd = fs.openSync(hugePath, 'w');
        try {
            fs.ftruncateSync(fd, WOUT_MAX_SOURCE_BYTES + 1);
        } finally {
            fs.closeSync(fd);
        }
        await expect(service.loadWout(hugePath)).rejects.toThrow(/128 MiB|limit/);

        expect(fake.findScripts).toEqual([]);
        expect(fake.detectCalls).toEqual([]);
        expect(fake.calls).toEqual([]);
    });

    it('rejects wrong schema, shape, version and non-finite payload fields before publishing', async () => {
        const source = makeWoutSource();
        const artifact = createWoutArtifact();
        const mutations: Array<(snapshot: any) => void> = [
            (snapshot) => (snapshot.version = 2),
            (snapshot) => (snapshot.nfp = 4),
            (snapshot) => snapshot.levels.reverse(),
            (snapshot) => snapshot.rz.pop(),
            (snapshot) => (snapshot.rz[3] = null),
            (snapshot) => (snapshot.rz[3] = 'not-a-number'),
            (snapshot) => (snapshot.profiles.iotaf = [1, 2]),
            (snapshot) => (snapshot.profiles.presf[1] = null),
            (snapshot) => (snapshot.warnings = ['x'.repeat(513)]),
            (snapshot) => (snapshot.extra = true)
        ];
        for (const mutate of mutations) {
            const snapshot = validWoutSnapshot(artifact);
            mutate(snapshot);
            const { service } = woutServiceWith({ status: 0, stdout: JSON.stringify(snapshot), stderr: '' });
            await expect(service.loadWout(source.file)).rejects.toThrow(/Invalid WOUT conversion output/);
        }
        expect(fs.readFileSync(artifact, 'utf8')).toBe('valid-vtp-bytes');
    });

    it('rejects malformed JSON, NaN JSON tokens, mixed log lines, wrong error objects and oversized stdout', async () => {
        const source = makeWoutSource();
        const artifact = createWoutArtifact();
        const snapshot = validWoutSnapshot(artifact);
        const cases = [
            '{not json',
            `${JSON.stringify(snapshot)}\n{"extra":true}`,
            `[XDMF] reading\n${JSON.stringify(snapshot)}`,
            JSON.stringify({ error: 'unexpected error object' }),
            ' '.repeat(WOUT_MAX_JSON_BYTES + 1)
        ];
        for (const stdout of cases) {
            const { service } = woutServiceWith({ status: 0, stdout, stderr: '' });
            await expect(service.loadWout(source.file)).rejects.toThrow(/Invalid WOUT conversion output/);
        }
        const nanSnapshot = JSON.stringify(snapshot);
        const nanPayload = nanSnapshot.replace('"rz":[', '"rz":[NaN,');
        const { service: nanService } = woutServiceWith({ status: 0, stdout: nanPayload, stderr: '' });
        await expect(nanService.loadWout(source.file)).rejects.toThrow(/Invalid WOUT conversion output/);
    });

    it('surfaces the single stderr JSON error and keeps the source unchanged', async () => {
        const source = makeWoutSource('original-source-bytes');
        const { service } = woutServiceWith({
            status: 1,
            stdout: '',
            stderr: '{"error": "netCDF4 is not installed (required to read VMEC wout files)"}\n'
        });

        await expect(service.loadWout(source.file)).rejects.toThrow('netCDF4 is not installed (required to read VMEC wout files)');
        expect(fs.readFileSync(source.file, 'utf8')).toBe('original-source-bytes');
    });

    it('prefers stderr JSON, falls back to stdout JSON, and falls back from malformed tracebacks', async () => {
        const source = makeWoutSource();
        const stderrFirst = woutServiceWith({
            status: 1,
            stdout: '{"error": "stdout error"}',
            stderr: '{"error": "stderr error"}'
        });
        await expect(stderrFirst.service.loadWout(source.file)).rejects.toThrow('stderr error');

        const stdoutFallback = woutServiceWith({
            status: 2,
            stdout: '{"error": "stdout error"}',
            stderr: 'plain malformed stderr'
        });
        await expect(stdoutFallback.service.loadWout(source.file)).rejects.toThrow('stdout error');

        const longTail = 'x'.repeat(5000);
        const malformed = woutServiceWith({
            status: 1,
            stdout: '',
            stderr: `Traceback (most recent call last):\n  File "wout.py", line 12, in read\n    raise RuntimeError("boom")\nRuntimeError: ${longTail}`
        });
        let caught: unknown;
        try {
            await malformed.service.loadWout(source.file);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(Error);
        const message = (caught as Error).message;
        expect(message).toContain('WOUT conversion failed with status 1');
        expect(message).toContain('RuntimeError');
        expect(message.length).toBeLessThan(450);
        expect(message).not.toContain('Traceback (most recent call last)');
        expect(message).not.toContain('x'.repeat(350));
        expect(message).toContain('…');
    });

    it('reports bounded timeout-like errors for status null', async () => {
        const source = makeWoutSource();
        const { service } = woutServiceWith({ status: null, stdout: '', stderr: '' });

        await expect(service.loadWout(source.file)).rejects.toThrow(/status null.*timed out|timed out.*status null/i);
    });

    it('reports Python detection failures without running the command', async () => {
        const source = makeWoutSource();
        const { service, fake } = woutServiceWith(woutSuccessResult(createWoutArtifact()), {
            detectError: new Error('Failed to detect Python environment with netCDF4, numpy, vtk.')
        });

        await expect(service.loadWout(source.file)).rejects.toThrow(/Failed to detect Python environment/);
        expect(fake.detectCalls).toEqual([WOUT_REQUIREMENTS]);
        expect(fake.calls).toEqual([]);
    });

    it('rejects unsafe, missing, malformed, symlinked and oversized derivative paths', async () => {
        ensureWoutPrivateDirs();
        const source = makeWoutSource();
        const load = (vtkPath: string) => woutServiceWith(woutSuccessResult(vtkPath)).service.loadWout(source.file);

        const relative = `relative/${nextWoutArtifactName()}`;
        await expect(load(relative)).rejects.toThrow(/absolute/);

        const mismatched = path.join(woutPrivateDir, 'not_wout.vtp');
        fs.writeFileSync(mismatched, 'x');
        trackedArtifacts.add(mismatched);
        await expect(load(mismatched)).rejects.toThrow(/basename/);

        const missing = path.join(woutPrivateDir, nextWoutArtifactName());
        await expect(load(missing)).rejects.toThrow(/not found/);

        const empty = createWoutArtifact('');
        await expect(load(empty)).rejects.toThrow(/empty/);

        const directoryArtifact = path.join(woutPrivateDir, nextWoutArtifactName());
        fs.mkdirSync(directoryArtifact);
        trackedArtifacts.add(directoryArtifact);
        await expect(load(directoryArtifact)).rejects.toThrow(/regular file/);

        const target = makeWoutSource('outside-target');
        const symlinkTarget = path.join(target.dir, 'target.vtp');
        fs.writeFileSync(symlinkTarget, 'target-bytes');
        const symlinkArtifact = path.join(woutPrivateDir, nextWoutArtifactName());
        fs.symlinkSync(symlinkTarget, symlinkArtifact);
        trackedArtifacts.add(symlinkArtifact);
        await expect(load(symlinkArtifact)).rejects.toThrow(/symlink/);
        expect(fs.readFileSync(symlinkTarget, 'utf8')).toBe('target-bytes');

        const outside = path.join(target.dir, nextWoutArtifactName());
        fs.writeFileSync(outside, 'outside-bytes');
        await expect(load(outside)).rejects.toThrow(/outside|private artifact/);

        const traversal = `${woutPrivateDir}/../${nextWoutArtifactName()}`;
        await expect(load(traversal)).rejects.toThrow(/traversal/);

        const oversized = path.join(woutPrivateDir, nextWoutArtifactName());
        const fd = fs.openSync(oversized, 'w');
        try {
            fs.ftruncateSync(fd, WOUT_MAX_VTP_BYTES + 1);
        } finally {
            fs.closeSync(fd);
        }
        trackedArtifacts.add(oversized);
        await expect(load(oversized)).rejects.toThrow(/32 MiB|limit/);
    });

    it('does not delete cache artifacts on Node validation failures', async () => {
        ensureWoutPrivateDirs();
        const source = makeWoutSource();
        const artifact = createWoutArtifact('kept-artifact');
        const snapshot = validWoutSnapshot(artifact);
        snapshot.rz.pop();
        const { service } = woutServiceWith({ status: 0, stdout: JSON.stringify(snapshot), stderr: '' });

        await expect(service.loadWout(source.file)).rejects.toThrow(/Invalid WOUT conversion output/);
        expect(fs.readFileSync(artifact, 'utf8')).toBe('kept-artifact');
    });

    it('rejects a source changed during conversion (size or mtime)', async () => {
        const source = makeWoutSource('original-source-content');
        const artifact = createWoutArtifact();
        const changedContent = woutServiceWith(async () => {
            fs.appendFileSync(source.file, '-mutated');
            return woutSuccessResult(artifact);
        });
        await expect(changedContent.service.loadWout(source.file)).rejects.toThrow(/changed during conversion/);

        const sameSize = makeWoutSource('same-size-content');
        const changedMtime = woutServiceWith(async () => {
            fs.writeFileSync(sameSize.file, 'same-size-CONTENT');
            const future = new Date(Date.now() + 5000);
            fs.utimesSync(sameSize.file, future, future);
            return woutSuccessResult(artifact);
        });
        await expect(changedMtime.service.loadWout(sameSize.file)).rejects.toThrow(/changed during conversion/);
    });

    it('handles two directories with the same basename and concurrent requests without collision', async () => {
        const first = makeWoutSource('first-content', 'wout.nc');
        const second = makeWoutSource('second-content', 'wout.nc');
        const firstArtifact = createWoutArtifact('first-vtp');
        const secondArtifact = createWoutArtifact('second-vtp');
        expect(path.basename(first.file)).toBe(path.basename(second.file));
        const byFile = new Map<string, ExecResult>([
            [first.file, woutSuccessResult(firstArtifact)],
            [second.file, woutSuccessResult(secondArtifact)]
        ]);
        const { service, fake } = woutServiceWith(async (_script, args) => {
            const result = byFile.get(args[2]);
            if (!result) {
                throw new Error(`unexpected file ${args[2]}`);
            }
            return result;
        });

        const [firstResult, secondResult] = await Promise.all([service.loadWout(first.file), service.loadWout(second.file)]);

        expect(firstResult.vtkPath).toBe(firstArtifact);
        expect(secondResult.vtkPath).toBe(secondArtifact);
        expect(firstResult.vtkPath).not.toBe(secondResult.vtkPath);
        expect(fs.readFileSync(firstArtifact, 'utf8')).toBe('first-vtp');
        expect(fs.readFileSync(secondArtifact, 'utf8')).toBe('second-vtp');
        expect(fake.calls.map((call) => call.args[2]).sort()).toEqual([first.file, second.file].sort());
    });

    it('supports an immediate retry after a failed conversion without shared state', async () => {
        const source = makeWoutSource('retry-source');
        const artifact = createWoutArtifact('retry-vtp');
        let attempts = 0;
        const { service, fake } = woutServiceWith(() => {
            attempts += 1;
            if (attempts === 1) {
                return { status: 1, stdout: '', stderr: '{"error": "synthetic failure"}' };
            }
            return woutSuccessResult(artifact);
        });

        await expect(service.loadWout(source.file)).rejects.toThrow('synthetic failure');
        expect(fs.readFileSync(source.file, 'utf8')).toBe('retry-source');
        const result = await service.loadWout(source.file);
        expect(result.vtkPath).toBe(artifact);
        expect(fake.calls).toHaveLength(2);
        expect(fake.detectCalls).toHaveLength(2);
    });

    it('keeps base.wout out of the generic runBaseCommand allowlist', async () => {
        const { service, fake } = woutServiceWith({ status: 0, stdout: '', stderr: '' });

        await expect(service.runBaseCommand('base.wout', ['--file', '/tmp/wout.nc'])).rejects.toThrow(
            'Unsupported base command: base.wout'
        );
        expect(fake.findScripts).toEqual([]);
        expect(fake.calls).toEqual([]);
    });
});
