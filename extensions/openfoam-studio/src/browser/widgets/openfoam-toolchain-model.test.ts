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
import type {
    NukeToolchainDescriptor,
    NukeToolchainHealthResult,
    NukeToolchainHealthState,
    NukeToolchainPlatform
} from 'nuke-core/lib/common';
import type { FfnEnvironmentStatus } from '../../common/openfoam-studio-protocol';
import {
    OPENFOAM_TOOLCHAIN_STATUS_LABELS,
    OPENFOAM_TOOLCHAIN_STATUS_TONES,
    buildOpenFOAMToolchainModel,
    formatOpenFOAMPlatform,
    formatOpenFOAMPlatformBackend,
    formatOpenFOAMToolchainCheckedAt,
    formatOpenFOAMToolchainVersions,
    openFOAMProvenanceLabel,
    openFOAMProvenanceTone,
    openFOAMToolchainActions,
    openFOAMToolchainCompatibility,
    openFOAMToolchainHealthLabel,
    openFOAMToolchainHealthTone,
    openFOAMToolchainIsDetected,
    openFOAMToolchainVersionEntries
} from './openfoam-toolchain-model';

const LINUX: NukeToolchainPlatform = { os: 'linux', arch: 'x86_64' };
const WINDOWS: NukeToolchainPlatform = { os: 'win32', arch: 'x86_64' };
const MACOS: NukeToolchainPlatform = { os: 'darwin', arch: 'arm64' };

function descriptor(overrides: Partial<NukeToolchainDescriptor> = {}): NukeToolchainDescriptor {
    return {
        version: 1,
        id: 'openfoam-v2606-ffn-v2512',
        provider: 'openfoam-studio',
        label: 'ESI OpenFOAM v2606 + foamForNuclear v2512',
        kind: 'mixed',
        backend: 'local',
        platform: LINUX,
        versions: { openfoam: 'v2606', ffn: 'v2512', foamlib: '0.9.1' },
        root: '/opt/OpenFOAM-v2606',
        paths: { bashrc: '/opt/OpenFOAM-v2606/etc/bashrc' },
        env: {},
        license: { name: 'GPL-3.0', spdx: 'GPL-3.0-only', notice: 'OpenFOAM and foamForNuclear are GPL-3.0.' },
        installedAt: '2026-12-01T00:00:00.000Z',
        validatedAt: '2026-12-02T00:00:00.000Z',
        health: 'ready',
        ...overrides
    };
}

function detected(overrides: Partial<NukeToolchainDescriptor> = {}): NukeToolchainDescriptor {
    return descriptor({ payload: { detected: true }, ...overrides });
}

function health(state: NukeToolchainHealthState, findings: NukeToolchainHealthResult['findings'] = []): NukeToolchainHealthResult {
    return { state, findings, checkedAt: '2026-12-09T10:30:00.000Z' };
}

function environmentStatus(overrides: Partial<FfnEnvironmentStatus> = {}): FfnEnvironmentStatus {
    return {
        success: true,
        ready: true,
        bashrc: '/opt/OpenFOAM-v2606/etc/bashrc',
        ffnAvailable: true,
        openfoamAvailable: true,
        solverAvailable: true,
        foamlibAvailable: true,
        mpiAvailable: true,
        missing: [],
        findings: [],
        ...overrides
    };
}

describe('OpenFOAM toolchain model', () => {
    it('marks provider-managed trees so identical labels remain distinguishable', () => {
        const model = buildOpenFOAMToolchainModel({
            toolchains: [descriptor({ payload: { openfoamManaged: true } }), detected({ payload: { detected: true } })]
        });
        expect(model.registered[0].managed).toBe(true);
        expect(model.detected[0].managed).toBe(false);
        expect(model.registered[0].rootLabel).toBe('/opt/OpenFOAM-v2606');
    });

    it('normalizes registered and detected groups with the active and pinned entries first', () => {
        const model = buildOpenFOAMToolchainModel({
            toolchains: [
                descriptor({ id: 'zeta', label: 'Zeta' }),
                detected({ id: 'detected', label: 'Detected install' }),
                descriptor({ id: 'alpha', label: 'Alpha' }),
                descriptor({ id: 'current', label: 'Current', validatedAt: '2026-12-02T00:00:00.000Z' })
            ],
            currentId: 'current',
            projectToolchainId: 'alpha'
        });

        expect(model.registeredCount).toBe(3);
        expect(model.detectedCount).toBe(1);
        expect(model.totalCount).toBe(4);
        expect(model.empty).toBe(false);
        expect(model.groups.map((group) => group.title)).toEqual(['Registered', 'Detected']);
        expect(model.registered.map((entry) => entry.id)).toEqual(['current', 'alpha', 'zeta']);
        expect(model.detected.map((entry) => entry.id)).toEqual(['detected']);
        expect(model.registered[0].current).toBe(true);
        expect(model.registered[1].projectPinned).toBe(true);
        expect(model.detected[0].detected).toBe(true);
        expect(model.detected[0].group).toBe('detected');
    });

    it('recognizes discovery hints without inventing a second descriptor schema', () => {
        expect(openFOAMToolchainIsDetected(descriptor())).toBe(false);
        expect(openFOAMToolchainIsDetected(detected())).toBe(true);
        expect(openFOAMToolchainIsDetected(descriptor({ payload: { registered: false } }))).toBe(true);
        expect(openFOAMToolchainIsDetected(descriptor({ payload: { registered: true } }))).toBe(false);
        expect(openFOAMToolchainIsDetected(descriptor({ payload: { registration: 'detected' } }))).toBe(true);
        expect(openFOAMToolchainIsDetected(descriptor({ payload: { detected: false } }))).toBe(false);
    });

    it('labels health states and assigns one tone per state', () => {
        const states: NukeToolchainHealthState[] = ['unknown', 'ready', 'incomplete', 'broken', 'incompatible'];
        expect(states.map(openFOAMToolchainHealthLabel)).toEqual(['Not checked', 'Ready', 'Incomplete', 'Broken', 'Incompatible']);
        expect(states.map(openFOAMToolchainHealthTone)).toEqual(['muted', 'ok', 'warning', 'error', 'error']);
    });

    it('labels resolution provenance and keeps explicit choices stronger than detected fallbacks', () => {
        expect(openFOAMProvenanceLabel(undefined)).toBe('Not resolved');
        expect(openFOAMProvenanceLabel('request')).toBe('Requested');
        expect(openFOAMProvenanceLabel('project')).toBe('Project pin');
        expect(openFOAMProvenanceLabel('setting')).toBe('Global selection');
        expect(openFOAMProvenanceLabel('managed')).toBe('Managed selection');
        expect(openFOAMProvenanceLabel('detected')).toBe('Detected fallback');
        expect(openFOAMProvenanceLabel('inherited')).toBe('Inherited environment');
        expect(openFOAMProvenanceTone('project')).toBe('info');
        expect(openFOAMProvenanceTone('setting')).toBe('info');
        expect(openFOAMProvenanceTone('managed')).toBe('ok');
        expect(openFOAMProvenanceTone('detected')).toBe('warning');
        expect(openFOAMProvenanceTone('inherited')).toBe('muted');
        expect(openFOAMProvenanceTone(undefined)).toBe('muted');
    });

    it('orders provider versions and names the OpenFOAM stack consistently', () => {
        const entries = openFOAMToolchainVersionEntries({
            offbeat: '2.0',
            foamlib: '0.9.1',
            ffn: 'v2512',
            openfoam: 'v2606',
            zeta: '1'
        });
        expect(entries.map((entry) => entry.label)).toEqual(['OpenFOAM', 'foamForNuclear', 'foamlib', 'OFFBEAT', 'zeta']);
        expect(formatOpenFOAMToolchainVersions({ openfoam: 'v2606', ffn: 'v2512', foamlib: '0.9.1' })).toBe(
            'OpenFOAM v2606 · foamForNuclear v2512 · foamlib 0.9.1'
        );
        expect(formatOpenFOAMToolchainVersions({ openfoamVersion: 'v2606', ffnVersion: 'v2512' })).toBe(
            'OpenFOAM v2606 · foamForNuclear v2512'
        );
        expect(formatOpenFOAMToolchainVersions({})).toBe('Version not recorded');
        expect(formatOpenFOAMToolchainVersions(undefined)).toBe('Version not recorded');
    });

    it('formats platform and backend labels for every supported host shape', () => {
        expect(formatOpenFOAMPlatform({ os: 'linux', arch: 'amd64' })).toBe('Linux x86_64');
        expect(formatOpenFOAMPlatform({ os: 'darwin', arch: 'aarch64' })).toBe('macOS arm64');
        expect(formatOpenFOAMPlatform({ os: 'linux', arch: 'x64', abi: 'glibc' })).toBe('Linux x86_64 (glibc)');
        expect(formatOpenFOAMPlatform(undefined)).toBe('Unknown platform');
        expect(formatOpenFOAMPlatformBackend(descriptor())).toBe('Linux x86_64 · Local');
        expect(formatOpenFOAMPlatformBackend(descriptor({ backend: 'wsl', platform: LINUX }))).toBe('Linux x86_64 · WSL');
        expect(formatOpenFOAMPlatformBackend(descriptor({ backend: 'container' }))).toBe('Linux x86_64 · Container');
    });

    it('applies the cross-OS policy instead of hiding incompatibility', () => {
        expect(openFOAMToolchainCompatibility(descriptor(), LINUX)).toEqual({ compatible: true, registrationOnly: false });

        const windowsTargetOnLinux = openFOAMToolchainCompatibility(descriptor({ platform: WINDOWS }), LINUX);
        expect(windowsTargetOnLinux.compatible).toBe(false);
        expect(windowsTargetOnLinux.reason).toContain('targets Windows');

        const nativeWindows = openFOAMToolchainCompatibility(descriptor({ platform: { os: 'win32', arch: 'x86_64' } }), WINDOWS);
        expect(nativeWindows.compatible).toBe(false);
        expect(nativeWindows.reason).toContain('cannot source a POSIX OpenFOAM');

        const wslOnLinux = openFOAMToolchainCompatibility(descriptor({ backend: 'wsl' }), LINUX);
        expect(wslOnLinux.compatible).toBe(false);
        expect(wslOnLinux.reason).toContain('Windows host');

        const wslOnWindows = openFOAMToolchainCompatibility(descriptor({ backend: 'wsl' }), WINDOWS);
        expect(wslOnWindows.compatible).toBe(true);

        const wrongWslGuest = openFOAMToolchainCompatibility(
            descriptor({ backend: 'wsl', platform: { os: 'win32', arch: 'x86_64' } }),
            WINDOWS
        );
        expect(wrongWslGuest.compatible).toBe(false);
        expect(wrongWslGuest.reason).toContain('Linux guest');

        const wrongWslArch = openFOAMToolchainCompatibility(descriptor({ backend: 'wsl' }), { os: 'win32', arch: 'arm64' });
        expect(wrongWslArch.compatible).toBe(false);
        expect(wrongWslArch.reason).toContain('WSL toolchain records x86_64');

        expect(openFOAMToolchainCompatibility(descriptor({ backend: 'container', platform: WINDOWS }), LINUX).compatible).toBe(true);
        expect(openFOAMToolchainCompatibility(descriptor({ backend: 'ssh', platform: WINDOWS }), MACOS).compatible).toBe(true);
        expect(openFOAMToolchainCompatibility(descriptor({ backend: 'slurm', platform: WINDOWS }), MACOS).compatible).toBe(true);

        const macLocal = openFOAMToolchainCompatibility(descriptor({ platform: MACOS }), MACOS);
        expect(macLocal).toEqual({
            compatible: true,
            registrationOnly: true,
            reason: 'macOS registration is available, but OpenFOAM solver runs are not qualified on macOS yet.'
        });
        expect(openFOAMToolchainCompatibility(descriptor({ platform: { os: 'darwin', arch: 'x86_64' } }), MACOS).registrationOnly).toBe(
            true
        );
    });

    it('enables the ordinary actions only for a compatible, healthy registered toolchain', () => {
        const actions = openFOAMToolchainActions(descriptor(), { currentId: 'other', hostPlatform: LINUX });
        expect(actions.validate).toMatchObject({ enabled: true, label: 'Validate' });
        expect(actions['use-for-project']).toMatchObject({ enabled: true, label: 'Use for this project' });
        expect(actions['use-globally']).toMatchObject({ enabled: true, label: 'Use globally' });
        expect(actions.remove).toMatchObject({ enabled: true, label: 'Remove' });
        expect(actions.register.enabled).toBe(false);
        expect(actions.register.reason).toContain('already registered');
    });

    it('blocks pinning an unregistered detected candidate and offers registration instead', () => {
        const candidate = detected();
        const actions = openFOAMToolchainActions(candidate, { currentId: 'other', hostPlatform: LINUX });
        expect(actions.validate.enabled).toBe(false);
        expect(actions.validate.reason).toContain('Register this detected toolchain');
        expect(actions.register.enabled).toBe(true);
        expect(actions['use-for-project'].enabled).toBe(false);
        expect(actions['use-for-project'].reason).toContain('Register this detected toolchain');
        expect(actions['use-globally'].enabled).toBe(false);
        expect(actions.remove.enabled).toBe(false);
        expect(actions.remove.reason).toContain('not registered');

        const currentFallback = openFOAMToolchainActions(candidate, {
            currentId: candidate.id,
            health: 'ready',
            hostPlatform: LINUX
        });
        expect(currentFallback.register.enabled).toBe(true);
        expect(currentFallback['use-for-project'].enabled).toBe(false);
        expect(currentFallback['use-for-project'].reason).toContain('Register this detected toolchain');
    });

    it('blocks the active entry from removal and respects an existing project pin', () => {
        const active = openFOAMToolchainActions(descriptor(), { currentId: 'openfoam-v2606-ffn-v2512', hostPlatform: LINUX });
        expect(active.remove.enabled).toBe(false);
        expect(active.remove.reason).toContain('Switch the active toolchain');

        const pinned = openFOAMToolchainActions(descriptor(), {
            currentId: 'other',
            projectToolchainId: 'openfoam-v2606-ffn-v2512',
            hostPlatform: LINUX
        });
        expect(pinned['use-for-project'].enabled).toBe(false);
        expect(pinned['use-for-project'].reason).toContain('already pins');
        expect(pinned.remove.enabled).toBe(false);
        expect(pinned.remove.reason).toContain('project pins');
    });

    it('requires a ready health result before a candidate can be selected', () => {
        const unchecked = openFOAMToolchainActions(descriptor(), { health: 'unknown', currentId: 'other', hostPlatform: LINUX });
        expect(unchecked.validate.enabled).toBe(true);
        expect(unchecked['use-for-project'].enabled).toBe(false);
        expect(unchecked['use-for-project'].reason).toContain('Validate this toolchain');
        expect(unchecked['use-globally'].enabled).toBe(false);

        const incomplete = openFOAMToolchainActions(descriptor(), { health: 'incomplete', currentId: 'other', hostPlatform: LINUX });
        expect(incomplete['use-globally'].enabled).toBe(false);
        expect(incomplete.remove.enabled).toBe(true);

        const incompatible = openFOAMToolchainActions(descriptor(), { health: 'incompatible', currentId: 'other', hostPlatform: LINUX });
        expect(incompatible.validate.enabled).toBe(true);
        expect(incompatible['use-for-project'].enabled).toBe(false);
        expect(incompatible['use-for-project'].reason).toContain('incompatible platform or ABI');
    });

    it('applies a fresh health result to the selected candidate without claiming the active entry is ready', () => {
        const current = descriptor({ id: 'current', label: 'Current', health: 'unknown', validatedAt: undefined });
        const candidate = descriptor({ id: 'candidate', label: 'Candidate', health: 'unknown', validatedAt: undefined });
        const model = buildOpenFOAMToolchainModel({
            toolchains: [current, candidate],
            currentId: 'current',
            selectedId: 'candidate',
            health: health('ready'),
            provenance: 'project',
            hostPlatform: LINUX
        });
        const selected = model.registered.find((view) => view.id === 'candidate');
        expect(selected?.health).toBe('ready');
        expect(selected?.checkedAt).toBe('2026-12-09T10:30:00.000Z');
        expect(selected?.actions['use-for-project'].enabled).toBe(true);
        expect(selected?.actions['use-globally'].enabled).toBe(true);
        expect(model.active.health).toBe('unknown');
        expect(model.active.ready).toBe(false);
    });

    it('names invalid, wrong-provider, missing-bashrc, busy, and platform blocks', () => {
        const invalid = openFOAMToolchainActions({} as NukeToolchainDescriptor, { hostPlatform: LINUX });
        expect(Object.values(invalid).every((entry) => !entry.enabled)).toBe(true);
        expect(invalid.validate.reason).toContain('incomplete or invalid');

        const wrongProvider = openFOAMToolchainActions(descriptor({ provider: 'moose-studio' }), { hostPlatform: LINUX });
        expect(wrongProvider.validate.enabled).toBe(false);
        expect(wrongProvider.validate.reason).toContain('belongs to moose-studio');

        const missingBashrc = openFOAMToolchainActions(descriptor({ paths: {} }), { hostPlatform: LINUX });
        expect(missingBashrc.validate.enabled).toBe(false);
        expect(missingBashrc.validate.reason).toContain('etc/bashrc');
        expect(missingBashrc.register.enabled).toBe(false);

        const containerWithoutBashrc = openFOAMToolchainActions(descriptor({ backend: 'container', paths: {} }), { hostPlatform: LINUX });
        expect(containerWithoutBashrc.validate.enabled).toBe(true);

        const busy = openFOAMToolchainActions(descriptor(), { busy: true, hostPlatform: LINUX });
        expect(Object.values(busy).every((entry) => !entry.enabled)).toBe(true);
        expect(busy.remove.reason).toContain('current toolchain operation');

        const incompatible = openFOAMToolchainActions(descriptor({ platform: WINDOWS }), { hostPlatform: LINUX });
        expect(incompatible.validate.enabled).toBe(false);
        expect(incompatible.validate.reason).toContain('targets Windows');
    });

    it('keeps macOS local toolchains registration-only for selection actions', () => {
        const actions = openFOAMToolchainActions(descriptor({ platform: MACOS }), { currentId: 'other', hostPlatform: MACOS });
        expect(actions.validate.enabled).toBe(true);
        expect(actions['use-for-project'].enabled).toBe(false);
        expect(actions['use-for-project'].reason).toContain('macOS registration');
        expect(actions.remove.enabled).toBe(true);
    });

    it('reports the active health, versions, warnings, findings, and provenance', () => {
        const activeDescriptor = descriptor({
            warnings: ['Built against a different MPI than the detected runtime.'],
            versions: { openfoam: 'v2606', ffn: 'v2512', foamlib: '0.9.1', offbeat: 'v2512' }
        });
        const model = buildOpenFOAMToolchainModel({
            toolchains: [activeDescriptor],
            currentId: activeDescriptor.id,
            provenance: 'project',
            health: health('incomplete', [
                { severity: 'warning', code: 'openfoam.mpi-mismatch', message: 'MPI is available but differs from the build MPI.' },
                { severity: 'error', code: 'openfoam.missing-offbeat', message: 'OFFBEAT is not on PATH.', path: 'paths.offbeat' }
            ])
        });

        expect(model.active.present).toBe(true);
        expect(model.active.health).toBe('incomplete');
        expect(model.active.healthLabel).toBe('Incomplete');
        expect(model.active.healthTone).toBe('warning');
        expect(model.active.ready).toBe(false);
        expect(model.active.provenanceLabel).toBe('Project pin');
        expect(model.active.provenanceTone).toBe('info');
        expect(model.active.versionsLabel).toBe('OpenFOAM v2606 · foamForNuclear v2512 · foamlib 0.9.1 · OFFBEAT v2512');
        expect(model.active.platformBackendLabel).toBe('Linux x86_64 · Local');
        expect(model.active.rootLabel).toBe('/opt/OpenFOAM-v2606');
        expect(model.active.bashrcLabel).toBe('/opt/OpenFOAM-v2606/etc/bashrc');
        expect(model.active.checkedAt).toBe('2026-12-09T10:30:00.000Z');
        expect(model.active.warnings).toEqual(['Built against a different MPI than the detected runtime.']);
        expect(model.active.findings.map((finding) => finding.code)).toEqual(['openfoam.mpi-mismatch', 'openfoam.missing-offbeat']);
        expect(model.active.findings[1].path).toBe('paths.offbeat');
        expect(model.active.summary).toContain('Incomplete');
    });

    it('never claims an active toolchain is ready without a health result', () => {
        const activeDescriptor = descriptor({ health: 'ready' });
        const model = buildOpenFOAMToolchainModel({
            toolchains: [activeDescriptor],
            currentId: activeDescriptor.id,
            provenance: 'detected',
            hostPlatform: LINUX
        });
        expect(model.active.health).toBe('unknown');
        expect(model.active.healthLabel).toBe('Not checked');
        expect(model.active.healthTone).toBe('muted');
        expect(model.active.ready).toBe(false);
        expect(model.active.provenanceLabel).toBe('Detected fallback');
        expect(model.active.provenanceTone).toBe('warning');

        const checked = buildOpenFOAMToolchainModel({
            toolchains: [activeDescriptor],
            currentId: activeDescriptor.id,
            health: health('ready'),
            hostPlatform: LINUX
        });
        expect(checked.active.health).toBe('ready');
        expect(checked.active.healthLabel).toBe('Ready');
        expect(checked.active.ready).toBe(true);

        const staleSelection = buildOpenFOAMToolchainModel({
            toolchains: [activeDescriptor],
            currentId: activeDescriptor.id,
            selectedId: 'stale-row',
            health: health('ready'),
            hostPlatform: LINUX
        });
        expect(staleSelection.active.health).toBe('ready');
        expect(staleSelection.active.ready).toBe(true);
    });

    it('keeps an incompatible or registration-only toolchain out of the ready state', () => {
        const mac = buildOpenFOAMToolchainModel({
            toolchains: [descriptor({ platform: MACOS })],
            currentId: 'openfoam-v2606-ffn-v2512',
            health: health('ready'),
            hostPlatform: MACOS
        });
        expect(mac.active.health).toBe('ready');
        expect(mac.active.ready).toBe(false);
        expect(mac.active.view?.compatibility.registrationOnly).toBe(true);

        const wrongPlatform = buildOpenFOAMToolchainModel({
            toolchains: [descriptor({ platform: WINDOWS })],
            currentId: 'openfoam-v2606-ffn-v2512',
            health: health('ready'),
            hostPlatform: LINUX
        });
        expect(wrongPlatform.active.ready).toBe(false);
    });

    it('names an unavailable active toolchain and an invalid descriptor', () => {
        const missing = buildOpenFOAMToolchainModel({ toolchains: [descriptor()], currentId: 'missing', provenance: 'project' });
        expect(missing.active.present).toBe(false);
        expect(missing.active.label).toBe('Unavailable toolchain missing');
        expect(missing.active.summary).toContain('not available');
        expect(missing.active.provenanceLabel).toBe('Project pin');

        const invalid = buildOpenFOAMToolchainModel({
            toolchains: [{} as NukeToolchainDescriptor],
            currentId: '(unknown id)'
        });
        expect(invalid.active.present).toBe(true);
        expect(invalid.active.label).toBe('Invalid toolchain');
        expect(invalid.active.healthLabel).toBe('Invalid descriptor');
        expect(invalid.active.healthTone).toBe('error');
        expect(invalid.active.findings[0].code).toBe('nuke.toolchain-invalid-descriptor');
        expect(invalid.active.ready).toBe(false);
        expect(invalid.totalCount).toBe(1);
    });

    it('offers Register existing even with no candidates', () => {
        const model = buildOpenFOAMToolchainModel({ toolchains: [] });
        expect(model.empty).toBe(true);
        expect(model.totalCount).toBe(0);
        expect(model.groups.every((group) => group.toolchains.length === 0)).toBe(true);
        expect(model.active.present).toBe(false);
        expect(model.active.label).toBe('No active toolchain');
        expect(model.registerExisting.enabled).toBe(true);

        const busy = buildOpenFOAMToolchainModel({ toolchains: [], busy: true });
        expect(busy.registerExisting.enabled).toBe(false);
        expect(busy.registerExisting.reason).toContain('current toolchain operation');
    });

    it('formats validation timestamps deterministically', () => {
        expect(formatOpenFOAMToolchainCheckedAt('2026-12-09T10:30:00.000Z')).toBe('2026-12-09 10:30:00 UTC');
        expect(formatOpenFOAMToolchainCheckedAt('not-a-date')).toBeUndefined();
        expect(formatOpenFOAMToolchainCheckedAt(undefined)).toBeUndefined();
    });

    it('shows the shared environment check for the active toolchain it probed, without inventing a validation', () => {
        const activeDescriptor = descriptor({ health: 'unknown', validatedAt: undefined });
        const model = buildOpenFOAMToolchainModel({
            toolchains: [activeDescriptor],
            currentId: activeDescriptor.id,
            environmentStatus: environmentStatus(),
            hostPlatform: LINUX
        });
        expect(model.active.health).toBe('ready');
        expect(model.active.healthLabel).toBe('Ready');
        expect(model.active.healthSource).toBe('environment-check');
        expect(model.active.ready).toBe(true);
        expect(model.active.checkedAt).toBeUndefined();
        expect(model.active.view?.healthDetail).toBe("Ready in this session's environment check.");
        expect(model.active.view?.actions['use-for-project'].enabled).toBe(true);
        expect(model.active.view?.actions['use-globally'].enabled).toBe(true);
    });

    it('shows a non-ready environment check for the active toolchain it probed', () => {
        const activeDescriptor = descriptor({ health: 'unknown', validatedAt: undefined });
        const model = buildOpenFOAMToolchainModel({
            toolchains: [activeDescriptor],
            currentId: activeDescriptor.id,
            environmentStatus: environmentStatus({
                ready: false,
                solverAvailable: false,
                missing: ['GeN-Foam'],
                findings: [{ severity: 'error', code: 'openfoam.missing-solver', message: 'GeN-Foam is not on PATH.' }]
            }),
            hostPlatform: LINUX
        });
        expect(model.active.health).toBe('incomplete');
        expect(model.active.healthSource).toBe('environment-check');
        expect(model.active.ready).toBe(false);
        expect(model.active.view?.healthDetail).toContain("Incomplete in this session's environment check");
        expect(model.active.findings.map((finding) => finding.code)).toEqual(['openfoam.missing-solver']);
    });

    it('does not attribute an environment check that probed another installation or none at all', () => {
        const activeDescriptor = descriptor({ health: 'unknown', validatedAt: undefined });
        for (const status of [
            environmentStatus({ bashrc: '/elsewhere/OpenFOAM-v2606/etc/bashrc' }),
            environmentStatus({ bashrc: undefined })
        ]) {
            const model = buildOpenFOAMToolchainModel({
                toolchains: [activeDescriptor],
                currentId: activeDescriptor.id,
                environmentStatus: status,
                hostPlatform: LINUX
            });
            expect(model.active.health).toBe('unknown');
            expect(model.active.healthSource).toBe('none');
            expect(model.active.ready).toBe(false);
            expect(model.active.view?.healthDetail).toContain('Not checked in this session');
        }
    });

    it('keeps a live Validate result ahead of the environment-check snapshot', () => {
        const activeDescriptor = descriptor({ health: 'unknown', validatedAt: undefined });
        const model = buildOpenFOAMToolchainModel({
            toolchains: [activeDescriptor],
            currentId: activeDescriptor.id,
            health: health('incomplete', [
                { severity: 'error', code: 'openfoam.missing-openfoam', message: 'Source the OpenFOAM environment.' }
            ]),
            environmentStatus: environmentStatus(),
            hostPlatform: LINUX
        });
        expect(model.active.health).toBe('incomplete');
        expect(model.active.healthSource).toBe('validate');
        expect(model.active.ready).toBe(false);
        expect(model.active.checkedAt).toBe('2026-12-09T10:30:00.000Z');
    });

    it('distinguishes the registered record from a live check for an unchecked active toolchain', () => {
        const activeDescriptor = descriptor({ health: 'ready' });
        const model = buildOpenFOAMToolchainModel({
            toolchains: [activeDescriptor],
            currentId: activeDescriptor.id,
            hostPlatform: LINUX
        });
        expect(model.active.health).toBe('unknown');
        expect(model.active.healthSource).toBe('none');
        expect(model.active.ready).toBe(false);
        expect(model.active.view?.healthDetail).toContain('Not checked in this session');
        expect(model.active.view?.healthDetail).toContain('the registered record says Ready');
        expect(model.active.view?.healthDetail).toContain('last checked 2026-12-02 00:00:00 UTC');
    });

    it('disambiguates same-named toolchains in display without renaming stored descriptors', () => {
        const manual = descriptor({
            id: 'manual',
            label: 'OpenFOAM-v2606',
            root: '/home/user/openfoam/OpenFOAM-v2606',
            paths: { bashrc: '/home/user/openfoam/OpenFOAM-v2606/etc/bashrc' }
        });
        const managed = descriptor({
            id: 'managed',
            label: 'OpenFOAM-v2606',
            root: '/home/user/.nuke-ide/toolchains/openfoam-studio/src/OpenFOAM-v2606',
            paths: { bashrc: '/home/user/.nuke-ide/toolchains/openfoam-studio/src/OpenFOAM-v2606/etc/bashrc' },
            payload: { openfoamManaged: true }
        });
        const unique = descriptor({ id: 'unique', label: 'Other toolchain' });
        const model = buildOpenFOAMToolchainModel({ toolchains: [manual, managed, unique], hostPlatform: LINUX });
        const byId = (id: string) => model.registered.find((view) => view.id === id);
        expect(byId('manual')?.label).toBe('OpenFOAM-v2606 · openfoam');
        expect(byId('managed')?.label).toBe('OpenFOAM-v2606 · src · Managed');
        expect(byId('unique')?.label).toBe('Other toolchain');
        expect(byId('manual')?.descriptor.label).toBe('OpenFOAM-v2606');
        expect(byId('managed')?.descriptor.label).toBe('OpenFOAM-v2606');
    });

    it('publishes the shared status badge labels and tones', () => {
        expect(OPENFOAM_TOOLCHAIN_STATUS_LABELS).toEqual({
            current: 'Active',
            selected: 'Selected',
            project: 'Project pin',
            detected: 'Not registered',
            registered: 'Registered'
        });
        expect(OPENFOAM_TOOLCHAIN_STATUS_TONES).toEqual({
            current: 'info',
            selected: 'info',
            project: 'info',
            detected: 'warning',
            registered: 'muted'
        });
    });
});
