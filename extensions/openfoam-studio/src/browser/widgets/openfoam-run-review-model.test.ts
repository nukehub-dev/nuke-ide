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

import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OpenFOAMAssessment, OpenFOAMRunEvidence } from '../../common/openfoam-evidence';
import { isReviewStale, supersedeReview } from '../../common/openfoam-review';
import type { SavedFfnRun } from '../../common/openfoam-studio-protocol';
import { assembleRunReview, deriveRunAssessments, parseRunEvidence, type OpenFOAMRunReviewInputs } from './openfoam-run-review-model';

const FIXTURES = path.resolve(__dirname, '../../../tests/fixtures/review');
const FIXED_SETTINGS = { endTime: 1, deltaT: 0.001, writeInterval: 0.1, adjustTimeStep: false, processes: 2 };

function fixture(name: string): string {
    return fs.readFileSync(path.join(FIXTURES, name), 'utf8');
}

function lineOf(text: string, needle: string): number {
    const line = text.split(/\r\n|\n|\r/).findIndex((entry) => entry.includes(needle));
    return line < 0 ? -1 : line + 1;
}

function request(
    overrides: Partial<{
        inputRevision: string;
        runtimeRevision: string;
        currentInputRevision: string;
        currentRuntimeRevision: string;
    }> = {}
) {
    return { inputRevision: 'rev-1', runtimeRevision: 'runtime-1', ...overrides };
}

function input(overrides: Partial<OpenFOAMRunReviewInputs> = {}): OpenFOAMRunReviewInputs {
    return {
        project: { kind: 'custom', name: 'heated-channel', solver: 'icoFoam' },
        saved: { projectFile: '/workspace/heated-channel.nuke-openfoam' },
        readiness: { action: 'local', state: 'ready', findings: [], tools: [{ name: 'icoFoam', available: true }] },
        runtime: { pythonCommand: 'python3', processes: 2, toolchain: 'project · openfoam-v2606' },
        settings: FIXED_SETTINGS,
        ...overrides
    };
}

function savedRun(overrides: Partial<SavedFfnRun> = {}): SavedFfnRun {
    return {
        id: 'run-1',
        startedAt: '2026-12-08T10:00:00.000Z',
        status: 'succeeded',
        snapshotFile: '/workspace/heated-channel.runs/run-1/input.json',
        ...overrides
    };
}

function result(overrides: Partial<NonNullable<SavedFfnRun['result']>> = {}): NonNullable<SavedFfnRun['result']> {
    return {
        success: true,
        logTail: '',
        artifacts: [],
        findings: [],
        ...overrides
    };
}

function assessment(assessments: readonly OpenFOAMAssessment[], id: OpenFOAMAssessment['id']): OpenFOAMAssessment {
    const found = assessments.find((entry) => entry.id === id);
    if (found === undefined) {
        throw new Error(`Missing assessment ${id}`);
    }
    return found;
}

function evidence(overrides: Partial<OpenFOAMRunEvidence> = {}): OpenFOAMRunEvidence {
    return {
        version: 1,
        runId: 'run-1',
        generatedAt: '2026-12-08T10:10:00.000Z',
        status: 'succeeded',
        assessments: [],
        ...overrides
    };
}

describe('Run Review assembly', () => {
    it('normalizes a patch validation finding into a mesh row with a precise patch location', () => {
        const review = assembleRunReview(
            input({
                validation: [
                    {
                        severity: 'error',
                        code: 'openfoam.custom-case-input',
                        message: 'Assign a role to inlet.',
                        path: 'patches.inlet'
                    }
                ]
            }),
            request()
        );
        const finding = review.groups[0].findings[0];
        expect(review.groups[0].stage).toBe('mesh');
        expect(finding.stage).toBe('mesh');
        expect(finding.location).toEqual({ kind: 'patch', patch: 'inlet' });
        expect(review.blockers).toHaveLength(1);
        expect(review.nextAction).toEqual({ kind: 'focus-case-field', label: 'Review patch inlet', path: 'patches.inlet' });
        expect(review.summary.ranks).toBe(2);
        expect(review.summary.toolchain).toBe('project · openfoam-v2606');
        expect(review.summary.headline).toBe('1 issue blocks this run');
    });

    it('routes a missing Python dependency to the existing Python picker', () => {
        const review = assembleRunReview(
            input({
                readiness: {
                    action: 'build',
                    state: 'blocked',
                    findings: [
                        {
                            severity: 'error',
                            code: 'openfoam.action-tool-unavailable',
                            path: 'Gmsh Python package',
                            message: 'Gmsh Python package is unavailable in the selected runtime.'
                        }
                    ]
                }
            }),
            request()
        );
        const finding = review.groups[0].findings[0];
        expect(finding.stage).toBe('runtime');
        expect(finding.location).toBeUndefined();
        expect(review.nextAction).toEqual({ kind: 'choose-python', label: 'Choose Python environment' });
    });

    it('routes a missing checkMesh executable to the OpenFOAM source review', () => {
        const review = assembleRunReview(
            input({
                readiness: {
                    action: 'local',
                    state: 'blocked',
                    findings: [
                        {
                            severity: 'error',
                            code: 'openfoam.action-tool-unavailable',
                            path: 'checkMesh',
                            message: 'checkMesh is unavailable in the selected runtime.'
                        }
                    ]
                }
            }),
            request()
        );
        expect(review.groups[0].stage).toBe('runtime');
        expect(review.nextAction).toEqual({ kind: 'review-source', label: 'Review OpenFOAM source' });
    });

    it('focuses the solver field when a custom solver is missing', () => {
        const review = assembleRunReview(
            input({
                readiness: {
                    action: 'local',
                    state: 'blocked',
                    findings: [{ severity: 'error', code: 'openfoam.missing-custom-solver', message: 'Choose a supported solver.' }]
                }
            }),
            request()
        );
        expect(review.groups[0].stage).toBe('setup');
        expect(review.groups[0].findings[0].location).toEqual({ kind: 'case-field', path: 'solver' });
        expect(review.nextAction).toEqual({ kind: 'focus-case-field', label: 'Review solver', path: 'solver' });
    });

    it('offers the remote profile editor for an invalid remote configuration', () => {
        const review = assembleRunReview(
            input({
                readiness: {
                    action: 'remote',
                    state: 'blocked',
                    findings: [
                        {
                            severity: 'error',
                            code: 'openfoam.remote-profile',
                            message: 'Enter a configured SSH alias or user@host.'
                        }
                    ]
                }
            }),
            { ...request(), action: 'remote' }
        );
        expect(review.groups[0].stage).toBe('runtime');
        expect(review.nextAction).toEqual({ kind: 'edit-remote-profile', label: 'Edit remote profile' });
    });

    it('opens the owned checkMesh log at its failed line when the build failed', () => {
        const log = fixture('checkmesh-failure.log');
        const review = assembleRunReview(
            input({
                build: {
                    success: false,
                    current: true,
                    checkMeshLog: log,
                    checkMeshLogName: 'case/log.checkMesh'
                }
            }),
            request()
        );
        const finding = review.groups.find((group) => group.stage === 'mesh')?.findings[0];
        expect(finding?.severity).toBe('error');
        expect(finding?.location).toEqual({
            kind: 'log',
            log: 'case/log.checkMesh',
            line: lineOf(log, 'Failed 1 mesh checks.')
        });
        expect(review.blockers).toHaveLength(1);
        expect(review.nextAction).toEqual({
            kind: 'open-log',
            label: 'Open log',
            log: 'case/log.checkMesh',
            line: lineOf(log, 'Failed 1 mesh checks.')
        });
        expect(review.estimates.cells.state).toBe('unavailable');
    });

    it('keeps a completed build with a checkMesh warning runnable', () => {
        const review = assembleRunReview(
            input({
                build: {
                    success: true,
                    current: true,
                    cells: 6400,
                    checkMeshLog: fixture('checkmesh-failure.log'),
                    checkMeshLogName: 'log.checkMesh'
                }
            }),
            request()
        );
        expect(review.state).toBe('built-matching');
        expect(review.groups.find((group) => group.stage === 'mesh')?.findings[0].severity).toBe('warning');
        expect(review.blockers).toHaveLength(0);
        expect(review.nextAction).toEqual({ kind: 'run', label: 'Run case' });
        expect(review.summary.mesh.label).toBe('Mesh built');
        expect(review.estimates.cells).toEqual({ state: 'available', value: 6400, unit: 'cells', detail: 'From retained build' });
        expect(review.estimates.writes).toEqual({
            state: 'available',
            value: 10,
            unit: 'writes',
            detail: 'Fixed write cadence'
        });
    });

    it('opens a fatal solver log at its precise line', () => {
        const log = fixture('fatal-dictionary-error.log');
        const review = assembleRunReview(input({ readiness: { action: 'local', state: 'ready', findings: [] } }), {
            ...request(),
            solverLog: { name: 'case/log.buoyantPimpleFoam', text: log }
        });
        const finding = review.groups.find((group) => group.stage === 'solver')?.findings[0];
        expect(finding?.scope).toBe('attempt');
        expect(finding?.source).toBe('case/log.buoyantPimpleFoam');
        expect(finding?.location).toEqual({
            kind: 'log',
            log: 'case/log.buoyantPimpleFoam',
            line: lineOf(log, 'keyword nu is undefined')
        });
        expect(review.nextAction.kind).toBe('open-log');
    });

    it('does not turn live buffer line numbers into file locations', () => {
        const review = assembleRunReview(
            input({
                stream: { running: true, logText: fixture('fatal-dictionary-error.log') }
            }),
            request()
        );
        const finding = review.groups.find((group) => group.stage === 'solver')?.findings[0];
        expect(finding).toMatchObject({ source: 'Live solver stream' });
        expect(finding?.location).toBeUndefined();
    });

    it('distinguishes an unsaved draft, a matching build, and a stale build', () => {
        const unsaved = assembleRunReview(input({ saved: {}, build: undefined }), request());
        expect(unsaved.state).toBe('unsaved-draft');
        expect(unsaved.summary.mesh.label).toBe('Draft not built');
        expect(unsaved.estimates.cells).toEqual({
            state: 'unavailable',
            reason: 'Build the case to read its cell count.'
        });

        const matching = assembleRunReview(input({ build: { success: true, revision: 'rev-1', cells: 120, current: false } }), request());
        expect(matching.state).toBe('built-matching');

        const stale = assembleRunReview(input({ build: { success: true, revision: 'rev-old', cells: 120 } }), request());
        expect(stale.state).toBe('stale-build');
        expect(stale.summary.mesh.label).toBe('Build does not match the current inputs');
        expect(stale.estimates.cells).toEqual({
            state: 'unavailable',
            reason: 'The retained build belongs to earlier inputs.'
        });
        expect(stale.nextAction).toEqual({ kind: 'run', label: 'Rebuild and run' });
    });

    it('keeps validation findings visible when an estimate is unavailable', () => {
        const review = assembleRunReview(
            input({
                validation: [
                    {
                        severity: 'warning',
                        code: 'openfoam.custom-case-input',
                        message: 'Check the outlet pressure.',
                        path: 'outletPressure'
                    }
                ],
                build: { success: true, current: true }
            }),
            request()
        );
        expect(review.groups[0].findings).toHaveLength(1);
        expect(review.estimates.cells).toEqual({
            state: 'unavailable',
            reason: 'The retained build did not report a cell count.'
        });
    });

    it('labels adaptive and time-step write schedules honestly', () => {
        const adaptive = assembleRunReview(input({ settings: { ...FIXED_SETTINGS, adjustTimeStep: true } }), request());
        expect(adaptive.estimates.writes).toEqual({
            state: 'unavailable',
            reason: 'Adaptive time stepping changes the write schedule.'
        });
        const timeStep = assembleRunReview(input({ settings: { ...FIXED_SETTINGS, writeControl: 'timeStep' } }), request());
        expect(timeStep.estimates.writes.state).toBe('unavailable');
        expect(timeStep.estimates.writes).toMatchObject({ reason: expect.stringContaining('counts time steps') });
        const missingDelta = assembleRunReview(input({ settings: { endTime: 1, writeInterval: 0.1 } }), request());
        expect(missingDelta.estimates.writes).toMatchObject({ reason: expect.stringContaining('fixed time step') });
    });

    it('marks an async result from before an edit as superseded and offers one recheck', () => {
        const review = assembleRunReview(input(), request({ currentInputRevision: 'rev-2' }));
        expect(review.superseded).toBe(true);
        expect(review.summary.headline).toBe('Review superseded');
        expect(review.nextAction).toEqual({ kind: 'check-again', label: 'Check again' });
        expect(isReviewStale(review, { inputRevision: 'rev-2', runtimeRevision: 'runtime-1' })).toBe(true);
        expect(isReviewStale(review, { inputRevision: 'rev-1', runtimeRevision: 'runtime-1' })).toBe(false);

        const later = supersedeReview(review, { inputRevision: 'rev-3', runtimeRevision: 'runtime-1' });
        expect(later.superseded).toBe(true);
        expect(later.freshness.currentInputRevision).toBe('rev-3');
        expect(later.nextAction.kind).toBe('check-again');
    });

    it('marks an external case as read-only and never offers a launch', () => {
        const review = assembleRunReview(
            input({
                project: { kind: 'external', name: 'imported', source: '/cases/channel' },
                saved: { projectFile: '/workspace/imported.nuke-openfoam' }
            }),
            request()
        );
        expect(review.summary.caseKind).toBe('external');
        expect(review.nextAction).toEqual({ kind: 'none' });
        expect(review.summary.mesh.label).toBe('External case reference');
    });
});

describe('saved-run assessments', () => {
    it('separates a successful process from a failed conservation budget', () => {
        const assessments = deriveRunAssessments(savedRun({ result: result({ residuals: [{ label: 'U', value: 1e-6 }] }) }), {
            conservation: { imbalance: 12.5, reference: 1000, tolerance: 5, unit: 'W', terms: ['wall heat flux'] }
        });
        expect(assessment(assessments, 'completion').state).toBe('passed');
        expect(assessment(assessments, 'convergence').state).toBe('passed');
        expect(assessment(assessments, 'conservation').state).toBe('failed');
        expect(assessment(assessments, 'conservation').criterion).toBe('|imbalance| ≤ 5 W');
        expect(assessment(assessments, 'conservation').detail).toContain('Signed imbalance 12.5 W');
    });

    it('applies the documented initial-residual criterion and reports the worst residual', () => {
        const assessments = deriveRunAssessments(
            savedRun({
                result: result({
                    residuals: [
                        { label: 'U', value: 2e-6 },
                        { label: 'p', value: 4e-4 }
                    ]
                })
            })
        );
        const convergence = assessment(assessments, 'convergence');
        expect(convergence.state).toBe('failed');
        expect(convergence.criterion).toContain('1e-5');
        expect(convergence.unit).toBe('initial residual');
        expect(convergence.detail).toContain('4e-4');
    });

    it('does not evaluate convergence while the solver is still running', () => {
        const assessments = deriveRunAssessments(
            savedRun({ status: 'running', result: result({ residuals: [{ label: 'U', value: 1e-3 }] }) })
        );
        expect(assessment(assessments, 'completion').state).toBe('notEvaluated');
        expect(assessment(assessments, 'convergence').state).toBe('notEvaluated');
    });

    it('reports missing residuals, conservation, and fields as unavailable with reasons', () => {
        const assessments = deriveRunAssessments(savedRun({ result: result() }));
        expect(assessment(assessments, 'convergence')).toMatchObject({
            state: 'unavailable',
            detail: expect.stringContaining('No residual history')
        });
        expect(assessment(assessments, 'conservation')).toMatchObject({
            state: 'unavailable',
            detail: expect.stringContaining('Missing')
        });
        expect(assessment(assessments, 'fields')).toMatchObject({
            state: 'unavailable',
            detail: expect.stringContaining('no readable local fields')
        });
    });

    it('reports partially measured conservation as not evaluated with the missing terms', () => {
        const assessments = deriveRunAssessments(savedRun(), {
            conservation: {
                imbalance: 0,
                tolerance: 1,
                unit: 'kg/s',
                terms: ['inlet mass flow'],
                missingTerms: ['outlet mass flow', 'wall mass flux']
            }
        });
        expect(assessment(assessments, 'conservation')).toMatchObject({
            state: 'notEvaluated',
            detail: expect.stringContaining('outlet mass flow')
        });
    });

    it('keeps a cancelled attempt distinguishable from a completed one with a complete write', () => {
        const cancelled = deriveRunAssessments(savedRun({ status: 'cancelled' }), {
            fields: { available: true, complete: true, writes: 2, regions: 1, lastWrite: '0.2' }
        });
        expect(assessment(cancelled, 'completion').state).toBe('failed');
        expect(assessment(cancelled, 'completion').detail).toContain('cancelled');
        expect(assessment(cancelled, 'fields').state).toBe('passed');
        expect(assessment(cancelled, 'fields').detail).toContain('2 writes');
    });

    it('keeps a stopped local attempt inspectable without claiming a read write', () => {
        const assessments = deriveRunAssessments(savedRun({ status: 'interrupted', caseDirectory: '/workspace/case' }));
        expect(assessment(assessments, 'completion').state).toBe('failed');
        expect(assessment(assessments, 'fields').state).toBe('notEvaluated');
        expect(assessment(assessments, 'fields').detail).toContain('local case directory');
    });

    it('reports an undownloaded remote write as unavailable', () => {
        const assessments = deriveRunAssessments(
            savedRun({ status: 'succeeded', remote: { host: 'cluster', mode: 'ssh' }, caseDirectory: undefined })
        );
        expect(assessment(assessments, 'fields')).toMatchObject({
            state: 'unavailable',
            detail: expect.stringContaining('Download a written time')
        });
    });

    it('uses persisted evidence when live result data is absent', () => {
        const record = evidence({
            assessments: [
                { id: 'convergence', label: 'Convergence', state: 'passed', criterion: 'persisted' },
                { id: 'conservation', label: 'Conservation', state: 'failed', detail: 'Persisted imbalance.' },
                { id: 'fields', label: 'Field availability', state: 'passed', detail: 'Persisted write.' }
            ]
        });
        const assessments = deriveRunAssessments(savedRun({ result: result() }), { record });
        expect(assessment(assessments, 'convergence').state).toBe('passed');
        expect(assessment(assessments, 'conservation').state).toBe('failed');
        expect(assessment(assessments, 'fields').state).toBe('passed');
    });
});

describe('persisted run evidence parsing', () => {
    it('accepts a valid envelope and preserves unknown additive fields', () => {
        const parsed = parseRunEvidence({
            ...evidence(),
            producer: 'fixture',
            assessments: [{ id: 'completion', label: 'Completion', state: 'passed' }],
            writer: { version: 2 }
        }) as (OpenFOAMRunEvidence & { producer?: string; writer?: { version: number } }) | undefined;
        expect(parsed?.version).toBe(1);
        expect(parsed?.runId).toBe('run-1');
        expect(parsed?.assessments).toHaveLength(1);
        expect(parsed?.producer).toBe('fixture');
        expect(parsed?.writer?.version).toBe(2);
    });

    it('rejects older, malformed, and absolute-path evidence', () => {
        expect(parseRunEvidence({ ...evidence(), version: 0 })).toBeUndefined();
        expect(parseRunEvidence({ ...evidence(), runId: '' })).toBeUndefined();
        expect(parseRunEvidence({ ...evidence(), generatedAt: 'not-a-date' })).toBeUndefined();
        expect(parseRunEvidence({ ...evidence(), status: 'unknown' })).toBeUndefined();
        expect(parseRunEvidence(undefined)).toBeUndefined();
        const parsed = parseRunEvidence({
            ...evidence(),
            references: [
                { path: '../escape.log', role: 'log' },
                { path: '/absolute.log', role: 'log' },
                { path: 'case/log.checkMesh', role: 'log' }
            ]
        });
        expect(parsed?.references).toEqual([{ path: 'case/log.checkMesh', role: 'log' }]);
    });
});
