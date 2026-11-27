// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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

import { describe, it, expect } from 'vitest';
import {
    buildFestimMpiLaunchPrefix,
    buildFestimRunCommand,
    describeFestimParallelism,
    describeSerialFestimBanner,
    isSerialFestimRun
} from './festim-run-command';

describe('FESTIM run command construction', () => {
    it('runs serially without runtime flags when nothing is configured', () => {
        expect(buildFestimRunCommand({ python: '/env/bin/python', script: 'model.py' })).toEqual({
            command: '/env/bin/python',
            args: ['model.py']
        });
    });

    it('wraps the script in mpirun with process count', () => {
        expect(buildFestimRunCommand({ python: '/env/bin/python', script: 'model.py', mpi: { processes: 4 } })).toEqual({
            command: 'mpirun',
            args: ['-np', '4', '/env/bin/python', 'model.py']
        });
    });

    it('passes an MPI host list to mpirun and keeps extra args', () => {
        expect(
            buildFestimRunCommand({
                python: 'python',
                script: 'model.py',
                mpi: { processes: 2, hosts: ['node1', 'node2'] },
                extraArgs: ['--seed', '42']
            })
        ).toEqual({
            command: 'mpirun',
            args: ['-np', '2', '--host', 'node1,node2', 'python', 'model.py', '--seed', '42']
        });
    });

    it('falls back to a serial launch for a single MPI process', () => {
        expect(buildFestimRunCommand({ python: 'python', script: 'model.py', mpi: { processes: 1 } })).toEqual({
            command: 'python',
            args: ['model.py']
        });
    });

    it('ignores non-positive process counts', () => {
        expect(buildFestimRunCommand({ python: 'python', script: 'model.py', mpi: { processes: 0 } })).toEqual({
            command: 'python',
            args: ['model.py']
        });
        expect(buildFestimMpiLaunchPrefix({ processes: 0 })).toEqual([]);
        expect(buildFestimMpiLaunchPrefix(undefined)).toEqual([]);
    });

    it('describes MPI parallelism for logs and the run summary', () => {
        expect(describeFestimParallelism(undefined)).toBe('Serial (1 MPI process)');
        expect(describeFestimParallelism({ processes: 1 })).toBe('Serial (1 MPI process)');
        expect(describeFestimParallelism({ processes: 8 })).toBe('8 MPI processes');
    });

    it('classifies serial runs for the Results banner', () => {
        expect(isSerialFestimRun(undefined)).toBe(true);
        expect(isSerialFestimRun({ processes: 1 })).toBe(true);
        expect(isSerialFestimRun({ processes: 0 })).toBe(true);
        expect(isSerialFestimRun({ processes: 2 })).toBe(false);
        expect(describeSerialFestimBanner({ processes: 1 })).toContain('Serial');
        expect(describeSerialFestimBanner({ processes: 2 })).toBe(undefined);
    });
});
