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
// 3. Neither the name of the copyright holder nor the names of its contributors
//    may be used to endorse or promote products derived from this software
//    without specific prior written permission.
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
import { isValidNukeToolchainDescriptor } from 'nuke-core/lib/common';
import type { FfnEnvironmentStatus } from './openfoam-studio-protocol';
import {
    applyOpenFOAMToolchainHealth,
    createOpenFOAMToolchainDescriptor,
    mapOpenFOAMEnvironmentToHealth,
    openFOAMToolchainBaseId,
    openFOAMToolchainHash,
    openFOAMToolchainPayload,
    openFOAMToolchainVersions,
    openFOAMVersionFromRoot,
    OPENFOAM_TOOLCHAIN_LICENSE,
    OPENFOAM_TOOLCHAIN_PROVIDER_ID
} from './openfoam-toolchain';

const PLATFORM = { os: 'linux' as const, arch: 'x64' };
const ROOT = '/home/tester/openfoam/OpenFOAM-v2606';
const BASHRC = `${ROOT}/etc/bashrc`;

function environment(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: true,
        ffnAvailable: true,
        ffnVersion: 'v2512',
        openfoamAvailable: true,
        openfoamVersion: 'v2606',
        solverAvailable: true,
        foamlibAvailable: true,
        foamlibVersion: '2512.1',
        mpiAvailable: true,
        missing: [],
        findings: [],
        ...overrides
    };
}

describe('OpenFOAM toolchain descriptor', () => {
    it('creates a version-1 mixed local descriptor with the GPL notice', () => {
        const descriptor = createOpenFOAMToolchainDescriptor({
            id: 'openfoam-v2606',
            root: ROOT,
            bashrc: BASHRC,
            pythonCommand: '/opt/envs/nuke/bin/python',
            platform: PLATFORM,
            installedAt: '2026-12-09T00:00:00.000Z'
        });

        expect(isValidNukeToolchainDescriptor(descriptor)).toBe(true);
        expect(descriptor.version).toBe(1);
        expect(descriptor.provider).toBe(OPENFOAM_TOOLCHAIN_PROVIDER_ID);
        expect(descriptor.kind).toBe('mixed');
        expect(descriptor.backend).toBe('local');
        expect(descriptor.platform).toEqual(PLATFORM);
        expect(descriptor.root).toBe(ROOT);
        expect(descriptor.paths).toEqual({ bashrc: BASHRC });
        expect(descriptor.versions).toEqual({});
        expect(descriptor.health).toBe('unknown');
        expect(descriptor.license).toEqual(OPENFOAM_TOOLCHAIN_LICENSE);
        expect(descriptor.license.spdx).toBe('GPL-3.0-or-later');
        expect(openFOAMToolchainPayload(descriptor)).toEqual({
            openfoamRoot: ROOT,
            pythonCommand: '/opt/envs/nuke/bin/python'
        });
    });

    it('derives a stable provider-scoped slug from the source root', () => {
        expect(openFOAMVersionFromRoot('/opt/OpenFOAM-v2606')).toBe('v2606');
        expect(openFOAMVersionFromRoot('/opt/openfoam-10')).toBe('10');
        expect(openFOAMVersionFromRoot('/opt/openfoam')).toBeUndefined();
        expect(openFOAMToolchainBaseId('/opt/OpenFOAM-v2606')).toBe('openfoam-v2606');
        expect(openFOAMToolchainBaseId('/opt/OpenFOAM-v2606/')).toBe('openfoam-v2606');
        expect(openFOAMToolchainBaseId('/opt/OpenFOAM-v2606 (copy)')).toBe('openfoam-v2606-copy');
        expect(openFOAMToolchainBaseId('/opt/OpenFOAM')).toBe('openfoam');
    });

    it('produces deterministic bounded collision hashes', () => {
        expect(openFOAMToolchainHash(BASHRC, 8)).toMatch(/^[0-9a-f]{8}$/);
        expect(openFOAMToolchainHash(BASHRC, 8)).toBe(openFOAMToolchainHash(BASHRC, 8));
        expect(openFOAMToolchainHash(`${BASHRC}-other`, 8)).not.toBe(openFOAMToolchainHash(BASHRC, 8));
        expect(openFOAMToolchainHash(BASHRC, 12)).toHaveLength(12);
        expect(openFOAMToolchainHash(BASHRC, 99)).toHaveLength(16);
    });

    it('ignores malformed private payload detail', () => {
        const descriptor = createOpenFOAMToolchainDescriptor({ id: 'openfoam-v2606', root: ROOT, bashrc: BASHRC, platform: PLATFORM });
        descriptor.payload = { openfoamRoot: 42, pythonCommand: '', openfoamDetected: 'yes' };
        expect(openFOAMToolchainPayload(descriptor)).toEqual({});
    });
});

describe('OpenFOAM environment to toolchain health', () => {
    it('maps a ready probe to ready and records measured versions', () => {
        const status = environment();
        const health = mapOpenFOAMEnvironmentToHealth(status, '2026-12-09T01:00:00.000Z');
        expect(health.state).toBe('ready');
        expect(health.checkedAt).toBe('2026-12-09T01:00:00.000Z');
        expect(openFOAMToolchainVersions(status)).toEqual({
            openfoam: 'v2606',
            ffn: 'v2512',
            foamlib: '2512.1'
        });
    });

    it('maps missing components to incomplete but keeps the probe findings', () => {
        const status = environment({
            ready: false,
            solverAvailable: false,
            missing: ['GeN-Foam'],
            findings: [{ severity: 'error', code: 'openfoam.missing-solver', message: 'The GeN-Foam executable is not on PATH.' }]
        });
        const health = mapOpenFOAMEnvironmentToHealth(status);
        expect(health.state).toBe('incomplete');
        expect(health.findings).toEqual([
            { severity: 'error', code: 'openfoam.missing-solver', message: 'The GeN-Foam executable is not on PATH.' }
        ]);
    });

    it('adds one actionable finding when an incomplete probe reports none', () => {
        const health = mapOpenFOAMEnvironmentToHealth(environment({ ready: false, missing: ['foamlib'] }));
        expect(health.state).toBe('incomplete');
        expect(health.findings).toEqual([
            { severity: 'error', code: 'openfoam.toolchain-incomplete', message: 'Missing or unusable components: foamlib.' }
        ]);
    });

    it('treats an FFN or OpenFOAM version mismatch as incompatible', () => {
        expect(
            mapOpenFOAMEnvironmentToHealth(
                environment({ ready: false, findings: [{ severity: 'error', code: 'openfoam.mismatch-ffn', message: 'FFN is old.' }] })
            ).state
        ).toBe('incompatible');
        expect(
            mapOpenFOAMEnvironmentToHealth(
                environment({
                    ready: false,
                    findings: [{ severity: 'error', code: 'openfoam.mismatch-openfoam', message: 'OpenFOAM is old.' }]
                })
            ).state
        ).toBe('incompatible');
    });

    it('treats a failed probe as broken', () => {
        const health = mapOpenFOAMEnvironmentToHealth(
            environment({
                success: false,
                ready: false,
                error: 'python crashed',
                findings: [{ severity: 'error', code: 'openfoam.missing-python', message: 'No interpreter.' }]
            })
        );
        expect(health.state).toBe('broken');
        expect(health.findings[0].code).toBe('openfoam.missing-python');
    });

    it('adds a fallback finding when a failed probe has none', () => {
        const health = mapOpenFOAMEnvironmentToHealth(environment({ success: false, ready: false, error: 'python crashed' }));
        expect(health.state).toBe('broken');
        expect(health.findings).toEqual([{ severity: 'error', code: 'openfoam.toolchain-probe-failed', message: 'python crashed' }]);
    });

    it('applies health, measured versions, and checked time to a descriptor', () => {
        const descriptor = createOpenFOAMToolchainDescriptor({
            id: 'openfoam-v2606',
            root: ROOT,
            bashrc: BASHRC,
            platform: PLATFORM,
            installedAt: '2026-12-09T00:00:00.000Z'
        });
        const health = mapOpenFOAMEnvironmentToHealth(
            environment({
                findings: [{ severity: 'warning', code: 'openfoam.missing-mpi', message: 'mpirun is not on PATH.' }]
            }),
            '2026-12-09T02:00:00.000Z'
        );
        const updated = applyOpenFOAMToolchainHealth(descriptor, health, { openfoam: 'v2606' });
        expect(updated.health).toBe('ready');
        expect(updated.versions).toEqual({ openfoam: 'v2606' });
        expect(updated.validatedAt).toBe('2026-12-09T02:00:00.000Z');
        expect(updated.warnings).toEqual(['mpirun is not on PATH.']);
        expect(updated.installedAt).toBe('2026-12-09T00:00:00.000Z');
        expect(isValidNukeToolchainDescriptor(updated)).toBe(true);
    });
});
