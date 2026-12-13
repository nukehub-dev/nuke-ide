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
import type { FfnEnvironmentStatus } from '../common/openfoam-studio-protocol';
import { firstMissingToolchainLabel, OpenFOAMToolchainStatusService, toolchainStatusLabel } from './openfoam-toolchain-status';

function status(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: false,
        ffnAvailable: true,
        openfoamAvailable: true,
        solverAvailable: true,
        foamlibAvailable: true,
        missing: [],
        findings: [],
        ...overrides
    } as FfnEnvironmentStatus;
}

describe('toolchainStatusLabel', () => {
    it('keeps an unchecked probe muted', () => {
        expect(toolchainStatusLabel(undefined)).toMatchObject({ text: 'OpenFOAM: Not checked', tone: 'muted' });
    });

    it('reports ready when every required component is available', () => {
        expect(toolchainStatusLabel(status({ ready: true }))).toMatchObject({ text: 'OpenFOAM: Ready', tone: 'ok' });
    });

    it('names the first missing component and keeps the finding detail', () => {
        const label = toolchainStatusLabel(
            status({
                missing: ['ESI OpenFOAM v2606', 'GeN-Foam'],
                findings: [{ severity: 'error', code: 'openfoam.missing-openfoam', message: 'Source the OpenFOAM environment.' }]
            })
        );
        expect(label.text).toBe('OpenFOAM: Missing ESI OpenFOAM v2606');
        expect(label.tone).toBe('warning');
        expect(label.tooltip).toContain('Source the OpenFOAM environment.');
    });

    it('falls back to availability flags when the probe omits missing labels', () => {
        expect(firstMissingToolchainLabel(status({ solverAvailable: false }))).toBe('GeN-Foam');
        expect(firstMissingToolchainLabel(status({ ffnAvailable: false }))).toBe('foamForNuclear');
        expect(firstMissingToolchainLabel(status({ ready: true }))).toBeUndefined();
    });

    it('marks a failed probe as an error', () => {
        expect(toolchainStatusLabel(status({ success: false, error: 'Probe crashed.' }))).toMatchObject({
            text: 'OpenFOAM: Missing toolchain incomplete',
            tone: 'error'
        });
    });
});

describe('OpenFOAMToolchainStatusService', () => {
    it('switches readiness between solvers without probing the same environment again', () => {
        const service = new OpenFOAMToolchainStatusService();
        const probe = status({
            ready: false,
            solverAvailable: false,
            offbeatAvailable: true,
            offbeatReady: true,
            missing: ['GeN-Foam']
        });
        service.publish(probe, 'OFFBEAT');
        expect(service.status).toMatchObject({ ready: true, missing: [] });
        expect(toolchainStatusLabel(service.status, service.solver).tooltip).toContain('OFFBEAT');
        service.publish(probe, 'GeN-Foam');
        expect(service.status).toMatchObject({ ready: false, missing: ['GeN-Foam'] });
        service.publish(status({ offbeatAvailable: false }), 'OFFBEAT');
        expect(service.status).toMatchObject({ ready: false, missing: ['OFFBEAT'] });
    });

    it('publishes the latest probe and visibility once per change', () => {
        const service = new OpenFOAMToolchainStatusService();
        let changes = 0;
        service.onDidChange(() => (changes += 1));
        service.setDashboardVisible(true);
        service.setDashboardVisible(true);
        service.publish(status({ ready: true }));
        expect(service.dashboardVisible).toBe(true);
        expect(service.status?.ready).toBe(true);
        expect(changes).toBe(2);
    });
});
