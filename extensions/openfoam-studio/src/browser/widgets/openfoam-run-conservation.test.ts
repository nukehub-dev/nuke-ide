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

import { describe, expect, it, vi } from 'vitest';
import type {
    OpenFOAMCaseOperation,
    OpenFOAMCaseOperationResult,
    OpenFOAMInterfaceSample,
    SavedFfnRun
} from '../../common/openfoam-studio-protocol';
import {
    conservationEvidenceForAssessment,
    createOpenFOAMRunConservationLoader,
    loadRunConservation,
    runConservationKind
} from './openfoam-run-conservation';
import { OPENFOAM_HEATED_ADDED_HEAT_KEY, OPENFOAM_HEATED_RESIDUAL_KEY, OPENFOAM_HEATED_STORAGE_KEY } from './openfoam-conservation-model';

function savedRun(overrides: Partial<SavedFfnRun> = {}): SavedFfnRun {
    return {
        id: 'run-1',
        templateId: 'custom',
        solver: 'chtMultiRegionFoam',
        startedAt: '2026-12-08T10:00:00.000Z',
        status: 'succeeded',
        snapshotFile: '/workspace/project.runs/run-1/input.json',
        caseDirectory: '/workspace/project.runs/run-1/case',
        ...overrides
    };
}

function interfaceSample(overrides: Partial<OpenFOAMInterfaceSample> = {}): OpenFOAMInterfaceSample {
    return { time: 0.1, fluidWatts: 28.5, solidWatts: -28.4, imbalanceWatts: 0.1, ...overrides };
}

function operationResult(overrides: Partial<OpenFOAMCaseOperationResult> = {}): OpenFOAMCaseOperationResult {
    return { success: true, findings: [], ...overrides };
}

function fakeService(handler: (request: OpenFOAMCaseOperation) => Promise<OpenFOAMCaseOperationResult>) {
    return { customCase: vi.fn(handler) };
}

function heatedSeries(): OpenFOAMCaseOperationResult['series'] {
    return [
        {
            time: 0.1,
            values: {
                [OPENFOAM_HEATED_ADDED_HEAT_KEY]: 100,
                [OPENFOAM_HEATED_STORAGE_KEY]: 40,
                'Sensible heat balance residual (W)': 1
            }
        },
        {
            time: 0.2,
            values: {
                [OPENFOAM_HEATED_ADDED_HEAT_KEY]: 100,
                [OPENFOAM_HEATED_STORAGE_KEY]: 39.5,
                'Net outward sensible heat (W)': 60,
                [OPENFOAM_HEATED_RESIDUAL_KEY]: 0.5
            }
        }
    ];
}

describe('runConservationKind', () => {
    it('classifies CHT and heated custom attempts only', () => {
        expect(runConservationKind(savedRun())).toBe('interface');
        expect(runConservationKind(savedRun({ solver: 'buoyantPimpleFoam' }))).toBe('heated');
        expect(runConservationKind(savedRun({ solver: 'icoFoam' }))).toBeUndefined();
        expect(runConservationKind(savedRun({ solver: 'buoyantPimpleFoam', templateId: 'generic-pwr' }))).toBeUndefined();
    });
});

describe('conservationEvidenceForAssessment', () => {
    it('passes only conclusive evidence to the assessment layer', () => {
        expect(conservationEvidenceForAssessment(undefined)).toBeUndefined();
        expect(conservationEvidenceForAssessment({ status: 'unavailable', reason: 'missing' })).toBeUndefined();
        const evidence = { imbalance: 0.1, tolerance: 1, unit: 'W' };
        expect(conservationEvidenceForAssessment({ status: 'available', evidence })).toBe(evidence);
    });
});

describe('loadRunConservation', () => {
    it('loads CHT interface evidence from the latest common write', async () => {
        const service = fakeService(async () =>
            operationResult({
                interfaceSeries: [
                    interfaceSample({ time: 0.1 }),
                    interfaceSample({ time: 0.2, fluidWatts: 29, solidWatts: -29.05, imbalanceWatts: -0.05 })
                ]
            })
        );
        const loaded = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun()
        });
        expect(loaded.status).toBe('available');
        expect(loaded.evidence).toMatchObject({
            imbalance: -0.05,
            unit: 'W',
            source: 'sampleInterface interface heat',
            window: { from: '0.2 s', to: '0.2 s' }
        });
        expect(service.customCase).toHaveBeenCalledWith({
            operation: 'sampleInterface',
            projectFile: '/workspace/project.nuke-openfoam',
            runId: 'run-1'
        });
    });

    it('loads heated evidence using the inlet and outlet from the attempt', async () => {
        const service = fakeService(async (request) =>
            request.operation === 'sampleCase' ? operationResult({ series: heatedSeries() }) : operationResult()
        );
        const loaded = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun({ solver: 'buoyantPimpleFoam' }),
            inlet: 'feed',
            outlet: 'drain'
        });
        expect(loaded.status).toBe('available');
        expect(loaded.evidence).toMatchObject({
            imbalance: 0.5,
            reference: 100,
            tolerance: 1,
            unit: 'W',
            source: 'sampleCase sensible heat balance',
            window: { from: '0.1 s', to: '0.2 s' }
        });
        expect(service.customCase).toHaveBeenCalledWith({
            operation: 'sampleCase',
            projectFile: '/workspace/project.nuke-openfoam',
            runId: 'run-1',
            region: 'default',
            inlet: 'feed',
            outlet: 'drain'
        });
    });

    it('resolves heated inlet and outlet patches by name when they are omitted', async () => {
        const service = fakeService(async (request) => {
            if (request.operation === 'casePatches') {
                return operationResult({
                    patches: [
                        { name: 'feed', type: 'patch', faces: 1 },
                        { name: 'channelInlet', type: 'patch', faces: 1 },
                        { name: 'drain', type: 'patch', faces: 1 }
                    ]
                });
            }
            return operationResult({ series: heatedSeries() });
        });
        const loaded = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun({ solver: 'buoyantPimpleFoam' })
        });
        expect(loaded.status).toBe('available');
        expect(service.customCase).toHaveBeenNthCalledWith(1, {
            operation: 'casePatches',
            projectFile: '/workspace/project.nuke-openfoam',
            runId: 'run-1',
            region: 'default'
        });
        expect(service.customCase).toHaveBeenNthCalledWith(2, expect.objectContaining({ inlet: 'feed', outlet: 'drain' }));
    });

    it('reports a heated attempt without balance rows', async () => {
        const service = fakeService(async () => operationResult({ series: [] }));
        const loaded = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun({ solver: 'buoyantPimpleFoam' }),
            inlet: 'feed',
            outlet: 'drain'
        });
        expect(loaded.status).toBe('unavailable');
        expect(loaded.evidence).toBeUndefined();
        expect(loaded.reason).toContain('no written thermal balance rows');
    });

    it('reports missing interface series without a verdict', async () => {
        const service = fakeService(async () => operationResult({ interfaceSeries: [] }));
        const loaded = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun()
        });
        expect(loaded.status).toBe('unavailable');
        expect(loaded.evidence).toBeUndefined();
        expect(loaded.reason).toContain('no common written');
    });

    it('bounds an RPC failure reason', async () => {
        const service = fakeService(async () => {
            throw new Error('x'.repeat(1000));
        });
        const loaded = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun()
        });
        expect(loaded.status).toBe('unavailable');
        expect(loaded.reason!.length).toBeLessThanOrEqual(240);
    });

    it('uses the backend finding when the operation fails', async () => {
        const service = fakeService(async () =>
            operationResult({
                success: false,
                findings: [{ severity: 'error', code: 'openfoam.interface-sampling', message: 'No paired samples.' }]
            })
        );
        const loaded = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun()
        });
        expect(loaded).toMatchObject({ status: 'unavailable', reason: 'No paired samples.' });
    });

    it('discards a result when the selected attempt changes in flight', async () => {
        let current = true;
        let resolve: (value: OpenFOAMCaseOperationResult) => void = () => undefined;
        const service = fakeService(
            () =>
                new Promise<OpenFOAMCaseOperationResult>((done) => {
                    resolve = done;
                })
        );
        const pending = loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun(),
            isCurrent: () => current
        });
        current = false;
        resolve(operationResult({ interfaceSeries: [interfaceSample(), interfaceSample({ time: 0.2 })] }));
        const loaded = await pending;
        expect(loaded.status).toBe('not-ready');
        expect(loaded.evidence).toBeUndefined();
        expect(loaded.reason).toContain('changed');
    });

    it('does not read an unsupported solver', async () => {
        const service = fakeService(async () => operationResult());
        const loaded = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun({ solver: 'icoFoam' })
        });
        expect(loaded.status).toBe('unsupported');
        expect(service.customCase).not.toHaveBeenCalled();
    });

    it('does not read a running, stopped, or undownloaded remote attempt', async () => {
        const service = fakeService(async () => operationResult());
        const running = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun({ status: 'running' })
        });
        expect(running.status).toBe('not-ready');
        const cancelled = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun({ status: 'cancelled' })
        });
        expect(cancelled.status).toBe('not-ready');
        const remote = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun({ remote: { host: 'cluster', mode: 'ssh' }, caseDirectory: undefined })
        });
        expect(remote.status).toBe('not-ready');
        expect(remote.reason).toContain('remote attempt has no local case copy');
        expect(service.customCase).not.toHaveBeenCalled();
    });

    it('honors an aborted read before the RPC starts', async () => {
        const service = fakeService(async () => operationResult());
        const controller = new AbortController();
        controller.abort();
        const loaded = await loadRunConservation(service, {
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun(),
            signal: controller.signal
        });
        expect(loaded.status).toBe('not-ready');
        expect(service.customCase).not.toHaveBeenCalled();
    });
});

describe('createOpenFOAMRunConservationLoader', () => {
    it('deduplicates in-flight reads and caches measured evidence by run id', async () => {
        const service = fakeService(async () => operationResult({ interfaceSeries: [interfaceSample(), interfaceSample({ time: 0.2 })] }));
        const loader = createOpenFOAMRunConservationLoader(service);
        const request = { projectFile: '/workspace/project.nuke-openfoam', saved: savedRun() };
        const [first, second] = await Promise.all([loader.load(request), loader.load(request)]);
        expect(first.status).toBe('available');
        expect(second).toEqual(first);
        expect(service.customCase).toHaveBeenCalledTimes(1);
        expect(loader.cached('/workspace/project.nuke-openfoam', 'run-1')).toEqual(first);
        await loader.load(request);
        expect(service.customCase).toHaveBeenCalledTimes(1);
    });

    it('keeps a late checkpoint read from repopulating an invalidated balance', async () => {
        let finishOld!: (result: OpenFOAMCaseOperationResult) => void;
        const old = new Promise<OpenFOAMCaseOperationResult>((complete) => {
            finishOld = complete;
        });
        let requests = 0;
        const service = fakeService(() =>
            ++requests === 1
                ? old
                : Promise.resolve(
                      operationResult({
                          interfaceSeries: [interfaceSample({ time: 0.1 }), interfaceSample({ time: 0.2 })]
                      })
                  )
        );
        const load = createOpenFOAMRunConservationLoader(service);
        const request = { projectFile: '/workspace/project.nuke-openfoam', saved: savedRun() };
        const previous = load.load(request);
        load.invalidate(request.projectFile, request.saved.id);
        await load.load(request);
        finishOld(operationResult({ interfaceSeries: [interfaceSample({ time: 0.05 }), interfaceSample({ time: 0.1 })] }));
        await previous;
        expect(load.cached(request.projectFile, request.saved.id)?.evidence?.window?.to).toBe('0.2 s');
    });

    it('does not cache a not-ready attempt and retries it later', async () => {
        const service = fakeService(async () => operationResult({ interfaceSeries: [interfaceSample(), interfaceSample({ time: 0.2 })] }));
        const loader = createOpenFOAMRunConservationLoader(service);
        const notReady = await loader.load({
            projectFile: '/workspace/project.nuke-openfoam',
            saved: savedRun({ status: 'running' })
        });
        expect(notReady.status).toBe('not-ready');
        expect(loader.cached('/workspace/project.nuke-openfoam', 'run-1')).toBeUndefined();
        const done = await loader.load({ projectFile: '/workspace/project.nuke-openfoam', saved: savedRun() });
        expect(done.status).toBe('available');
        expect(service.customCase).toHaveBeenCalledTimes(1);
    });

    it('keeps cached evidence across project paths by including the project in the key', async () => {
        const service = fakeService(async () => operationResult({ interfaceSeries: [interfaceSample(), interfaceSample({ time: 0.2 })] }));
        const loader = createOpenFOAMRunConservationLoader(service);
        await loader.load({ projectFile: '/workspace/a.nuke-openfoam', saved: savedRun() });
        await loader.load({ projectFile: '/workspace/b.nuke-openfoam', saved: savedRun() });
        expect(service.customCase).toHaveBeenCalledTimes(2);
        loader.clear();
        expect(loader.cached('/workspace/a.nuke-openfoam', 'run-1')).toBeUndefined();
    });
});
