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
import {
    compareOpenFOAMRuntime,
    createOpenFOAMAttemptRuntime,
    mergeOpenFOAMRuntimeObservations,
    OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE,
    openFOAMRuntimeSummary,
    parseOpenFOAMAttemptRuntime,
    parseOpenFOAMRuntimeObservationReport,
    toOpenFOAMRuntimeEvidence,
    unavailableOpenFOAMRuntimeObservations
} from './openfoam-runtime-provenance';
import type { OpenFOAMAttemptRuntime, OpenFOAMRuntimeObservationReport, OpenFOAMRuntimeProposal } from './openfoam-runtime-provenance';

const CAPTURED_AT = '2026-12-09T10:00:00.000Z';
const OBSERVED_AT = '2026-12-09T10:00:05.000Z';

function observationReport(overrides: Partial<OpenFOAMRuntimeObservationReport> = {}): OpenFOAMRuntimeObservationReport {
    return {
        version: 1,
        source: 'bridge',
        capturedAt: OBSERVED_AT,
        solverDistribution: { status: 'observed', value: 'esi' },
        solverVersion: { status: 'observed', value: 'v2606' },
        pythonBridge: {
            pythonVersion: { status: 'observed', value: '3.13.5' },
            ffnVersion: { status: 'observed', value: 'v2512' }
        },
        ...overrides
    };
}

function runtimeRecord(overrides: Partial<OpenFOAMAttemptRuntime> = {}): OpenFOAMAttemptRuntime {
    return {
        version: 1,
        capturedAt: CAPTURED_AT,
        launch: {
            solver: 'icoFoam',
            executionMode: 'local',
            processes: 2,
            toolchain: { state: 'applied', provenance: 'project', toolchainId: 'openfoam-v2606' }
        },
        observations: observationReport(),
        ...overrides
    };
}

function proposal(overrides: Partial<OpenFOAMRuntimeProposal> = {}): OpenFOAMRuntimeProposal {
    return {
        launch: {
            solver: 'icoFoam',
            executionMode: 'local',
            processes: 2,
            toolchain: { state: 'applied', provenance: 'project', toolchainId: 'openfoam-v2606' }
        },
        observations: observationReport(),
        ...overrides
    };
}

describe('runtime record parsing', () => {
    it('round-trips a complete version-1 record', () => {
        const runtime = runtimeRecord();
        const parsed = parseOpenFOAMAttemptRuntime(JSON.parse(JSON.stringify(runtime)));
        expect(parsed).toEqual(runtime);
        expect(parsed?.version).toBe(1);
    });

    it('keeps a launch-only record and marks observations absent', () => {
        const parsed = parseOpenFOAMAttemptRuntime({
            version: 1,
            capturedAt: CAPTURED_AT,
            launch: { solver: 'buoyantPimpleFoam', executionMode: 'slurm', processes: 4, toolchain: { state: 'ambient' } }
        });
        expect(parsed).toEqual({
            version: 1,
            capturedAt: CAPTURED_AT,
            launch: { solver: 'buoyantPimpleFoam', executionMode: 'slurm', processes: 4, toolchain: { state: 'ambient' } }
        });
        expect(parsed?.observations).toBeUndefined();
    });

    it('rejects unsupported versions and unsafe launch fields', () => {
        expect(parseOpenFOAMAttemptRuntime(undefined)).toBeUndefined();
        expect(parseOpenFOAMAttemptRuntime({ version: 2, capturedAt: CAPTURED_AT, launch: runtimeRecord().launch })).toBeUndefined();
        expect(parseOpenFOAMAttemptRuntime({ version: 1, capturedAt: 'not-a-time', launch: runtimeRecord().launch })).toBeUndefined();
        expect(
            parseOpenFOAMAttemptRuntime({
                version: 1,
                capturedAt: CAPTURED_AT,
                launch: { ...runtimeRecord().launch, processes: 0 }
            })
        ).toBeUndefined();
        expect(
            parseOpenFOAMAttemptRuntime({
                version: 1,
                capturedAt: CAPTURED_AT,
                launch: { ...runtimeRecord().launch, executionMode: 'kubernetes' }
            })
        ).toBeUndefined();
    });

    it('drops unreadable observations but keeps the valid launch', () => {
        const parsed = parseOpenFOAMAttemptRuntime({
            version: 1,
            capturedAt: CAPTURED_AT,
            launch: runtimeRecord().launch,
            observations: { version: 1, source: 'elsewhere', capturedAt: OBSERVED_AT }
        });
        expect(parsed).toEqual({ version: 1, capturedAt: CAPTURED_AT, launch: runtimeRecord().launch });
    });

    it('turns partial observation values into explicit unavailable states', () => {
        const parsed = parseOpenFOAMAttemptRuntime({
            version: 1,
            capturedAt: CAPTURED_AT,
            launch: runtimeRecord().launch,
            observations: {
                version: 1,
                source: 'bridge',
                capturedAt: OBSERVED_AT,
                solverDistribution: { status: 'observed', value: 'other' },
                solverVersion: { status: 'observed', value: '/home/alice/OpenFOAM' },
                pythonBridge: {
                    pythonVersion: { status: 'observed', value: '3.13.5' },
                    ffnVersion: { status: 'unavailable', reason: 'not-reported' }
                }
            }
        });
        expect(parsed?.observations).toEqual({
            version: 1,
            source: 'bridge',
            capturedAt: OBSERVED_AT,
            solverDistribution: { status: 'unavailable', reason: 'record-partial' },
            solverVersion: { status: 'unavailable', reason: 'record-partial' },
            pythonBridge: {
                pythonVersion: { status: 'observed', value: '3.13.5' },
                ffnVersion: { status: 'unavailable', reason: 'not-reported' }
            }
        });
    });

    it('accepts unknown toolchain records without inventing an id', () => {
        const parsed = parseOpenFOAMAttemptRuntime({
            version: 1,
            capturedAt: CAPTURED_AT,
            launch: { ...runtimeRecord().launch, toolchain: { state: 'applied', provenance: 'project', toolchainId: '/home/alice' } }
        });
        expect(parsed?.launch.toolchain).toEqual({ state: 'applied', provenance: 'project' });
        expect(
            parseOpenFOAMAttemptRuntime({
                version: 1,
                capturedAt: CAPTURED_AT,
                launch: { ...runtimeRecord().launch, toolchain: { state: 'somewhere' } }
            })?.launch.toolchain
        ).toEqual({ state: 'unknown' });
    });
});

describe('runtime observation merging', () => {
    it('upgrades an absent or unavailable observation with a real report', () => {
        const launchOnly = runtimeRecord({ observations: undefined });
        expect(mergeOpenFOAMRuntimeObservations(launchOnly, observationReport()).observations).toEqual(observationReport());

        const unavailable = runtimeRecord({
            observations: unavailableOpenFOAMRuntimeObservations('not-reported', 'bridge', CAPTURED_AT)
        });
        expect(mergeOpenFOAMRuntimeObservations(unavailable, observationReport()).observations).toEqual(observationReport());
    });

    it('never erases an observed value with a later unavailable poll', () => {
        const observed = runtimeRecord();
        const later = unavailableOpenFOAMRuntimeObservations('not-reported', 'remote-job', '2026-12-09T10:05:00.000Z');
        expect(mergeOpenFOAMRuntimeObservations(observed, later)).toBe(observed);
    });

    it('keeps the newest report when neither side observed a value', () => {
        const older = runtimeRecord({ observations: unavailableOpenFOAMRuntimeObservations('not-reported', 'bridge', CAPTURED_AT) });
        const newer = unavailableOpenFOAMRuntimeObservations('launch-failed', 'bridge', '2026-12-09T10:01:00.000Z');
        expect(mergeOpenFOAMRuntimeObservations(older, newer).observations).toEqual(newer);
    });
});

describe('runtime comparison', () => {
    it('reports Runtime history unavailable for an older attempt', () => {
        const comparison = compareOpenFOAMRuntime(undefined, proposal());
        expect(comparison).toMatchObject({
            available: false,
            outcome: 'unavailable',
            fields: [],
            message: OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE
        });
    });

    it('lists changed solver, launcher, toolchain, distribution, version, and Python bridge fields', () => {
        const comparison = compareOpenFOAMRuntime(
            runtimeRecord(),
            proposal({
                launch: {
                    solver: 'buoyantPimpleFoam',
                    executionMode: 'ssh',
                    processes: 4,
                    toolchain: { state: 'applied', provenance: 'request', toolchainId: 'openfoam-v2506' }
                },
                observations: observationReport({
                    solverDistribution: { status: 'observed', value: 'foundation' },
                    solverVersion: { status: 'observed', value: 'v2506' },
                    pythonBridge: {
                        pythonVersion: { status: 'observed', value: '3.12.9' },
                        ffnVersion: { status: 'observed', value: 'v2512' }
                    }
                })
            })
        );
        expect(comparison.outcome).toBe('changed');
        expect(comparison.changed).toBe(6);
        expect(comparison.unavailable).toBe(0);
        expect(comparison.fields.map(({ id, state }) => ({ id, state }))).toEqual([
            { id: 'solver', state: 'changed' },
            { id: 'launcher', state: 'changed' },
            { id: 'toolchain', state: 'changed' },
            { id: 'solverDistribution', state: 'changed' },
            { id: 'solverVersion', state: 'changed' },
            { id: 'pythonBridge', state: 'changed' }
        ]);
        expect(comparison.fields[1]).toMatchObject({ original: 'Local · 2 processes', proposed: 'SSH · 4 processes' });
        expect(comparison.fields[2]).toMatchObject({ original: 'project · openfoam-v2606', proposed: 'request · openfoam-v2506' });
    });

    it('keeps missing observations explicit instead of fabricating values', () => {
        const comparison = compareOpenFOAMRuntime(runtimeRecord(), proposal({ observations: undefined }));
        expect(comparison.outcome).toBe('unchanged');
        expect(comparison.changed).toBe(0);
        expect(comparison.unavailable).toBe(3);
        const fields = new Map(comparison.fields.map((field) => [field.id, field]));
        expect(fields.get('solverDistribution')).toMatchObject({ state: 'unavailable', original: 'esi', proposed: 'Unavailable' });
        expect(fields.get('solverVersion')?.detail).toContain('no observation');
        expect(fields.get('pythonBridge')).toMatchObject({ state: 'unavailable' });
    });

    it('keeps launcher-only records explicitly incomplete', () => {
        const original = runtimeRecord({
            launch: { executionMode: 'local', processes: 1, toolchain: { state: 'unknown' } },
            observations: undefined
        });
        const comparison = compareOpenFOAMRuntime(original, {
            launch: { executionMode: 'local', processes: 1, toolchain: { state: 'unknown' } }
        });
        expect(comparison.outcome).toBe('unchanged');
        expect(comparison.unavailable).toBe(5);
        expect(comparison.changed).toBe(0);
        expect(comparison.message).toContain('remain unavailable');
    });
});

describe('portable runtime evidence', () => {
    it('summarizes a complete record without paths or host details', () => {
        expect(openFOAMRuntimeSummary(runtimeRecord())).toBe('icoFoam · Local · 2 processes · project · openfoam-v2606 · ESI v2606');
        expect(openFOAMRuntimeSummary(undefined)).toBe(OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE);
    });

    it('projects only allow-listed fields and drops smuggled machine context', () => {
        const parsed = parseOpenFOAMAttemptRuntime({
            version: 1,
            capturedAt: CAPTURED_AT,
            launch: {
                solver: 'icoFoam',
                executionMode: 'ssh',
                processes: 2,
                toolchain: {
                    state: 'applied',
                    provenance: 'project',
                    toolchainId: 'openfoam-v2606',
                    bashrc: '/home/alice/OpenFOAM-v2606/etc/bashrc',
                    host: 'cluster.example.com',
                    sshAlias: 'alice@cluster.example.com'
                },
                environment: { SSH_AUTH_SOCK: '/tmp/agent.sock', TOKEN: 'secret' }
            },
            observations: {
                version: 1,
                source: 'remote-job',
                capturedAt: OBSERVED_AT,
                solverDistribution: { status: 'observed', value: 'esi' },
                solverVersion: { status: 'observed', value: 'v2606' },
                pythonBridge: {
                    pythonVersion: { status: 'observed', value: '/home/alice/python' },
                    ffnVersion: { status: 'observed', value: 'v2512; password=hunter2' }
                },
                hostname: 'cluster.example.com',
                sshAlias: 'alice@cluster.example.com'
            }
        });
        const evidence = toOpenFOAMRuntimeEvidence(parsed);
        const serialized = JSON.stringify(evidence);
        expect(evidence).toMatchObject({
            available: true,
            solver: 'icoFoam',
            executionMode: 'ssh',
            processes: 2,
            toolchainState: 'applied',
            toolchainProvenance: 'project',
            toolchainId: 'openfoam-v2606',
            solverDistribution: 'esi',
            solverVersion: 'v2606',
            unavailable: ['pythonVersion', 'ffnVersion']
        });
        expect(serialized).not.toContain('/home/');
        expect(serialized).not.toContain('cluster.example.com');
        expect(serialized).not.toContain('alice');
        expect(serialized).not.toContain('SSH_AUTH_SOCK');
        expect(serialized).not.toContain('hunter2');
    });

    it('keeps unavailable values explicit in comparison and evidence output', () => {
        const comparison = compareOpenFOAMRuntime(undefined, proposal());
        const evidence = toOpenFOAMRuntimeEvidence(undefined);
        expect(JSON.stringify(comparison)).not.toContain('/home/');
        expect(evidence).toMatchObject({ available: false, message: OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE, unavailable: ['runtime'] });
    });

    it('creates a frozen record with a caller-supplied timestamp', () => {
        expect(createOpenFOAMAttemptRuntime(runtimeRecord().launch, CAPTURED_AT)).toEqual({
            version: 1,
            capturedAt: CAPTURED_AT,
            launch: runtimeRecord().launch
        });
        expect(parseOpenFOAMRuntimeObservationReport(observationReport())).toEqual(observationReport());
        expect(parseOpenFOAMRuntimeObservationReport({ version: 1, source: 'bridge' })).toBeUndefined();
    });
});
