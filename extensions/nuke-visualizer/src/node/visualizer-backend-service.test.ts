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

import { describe, expect, it } from 'vitest';
import { VisualizerBackendServiceImpl } from './visualizer-backend-service';
import { EXODUS_REQUIREMENTS, FieldProbeResult, FieldSeries, XDMF_REQUIREMENTS } from '../common/base-visualizer-protocol';

interface ExecResult {
    status: number | null;
    stdout: string;
    stderr: string;
}

interface ExecCall {
    script: string;
    args: string[];
    options: { requirements?: unknown } | undefined;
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
        executeScript: async (script: string, args: string[], options?: { requirements?: unknown; maxBuffer?: number }) => {
            fake.calls.push({ script, args, options });
            return result;
        }
    };
    return { service, fake };
}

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
