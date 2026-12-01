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

import { describe, expect, it } from 'vitest';
import {
    FESTIM_DEFAULT_PETSC_OPTIONS,
    createDefaultFestimState,
    type FestimRunHistoryEntry,
    type FestimState,
    type FestimValidationResult
} from '../../../../common/festim-state-schema';
import { buildFestimConservation } from './conservation';
import {
    RUN_REPORT_ARTIFACT_LIMIT,
    RUN_REPORT_LOG_TAIL_CHARS,
    RUN_REPORT_LOG_TAIL_LINES,
    buildFestimRunReport,
    capReportLogTail,
    escapeMarkdownText,
    formatFestimReportFileName,
    redactAbsolutePaths,
    type FestimRunReportInput
} from './run-report';
import type { FestimExportSummaryRow } from './results-summary';
import type { FestimRunComparisonRow } from './run-comparison';

function syntheticState(): FestimState {
    const state = createDefaultFestimState();
    state.metadata = {
        version: '0.1.0',
        name: 'Arc blanket | case',
        description: 'Portable report from /home/alice/private/case.nuke-festim',
        author: 'A. Researcher',
        created: '2026-01-01T00:00:00.000Z',
        modified: '2026-01-02T00:00:00.000Z'
    };
    state.mesh = [
        {
            id: 1,
            kind: 'mesh1d',
            name: 'slab',
            coordinateSystem: 'cartesian',
            meshDimension: 1,
            vertices: [0, 0.01]
        }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'bulk' },
        { id: 2, kind: 'surface', name: 'left' }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.boundaryConditions = [{ id: 1, kind: 'fixed-concentration', speciesId: 1, surfaceId: 2 }];
    state.settings = {
        ...state.settings,
        transient: true,
        finalTime: 100,
        atol: 1e-10,
        rtol: 1e-8,
        maxIterations: 50,
        stepsize: {
            initialValue: 1,
            growthFactor: 1.2,
            cutbackFactor: 0.5,
            targetNbIterations: 4,
            maxStepsize: 10,
            milestones: [50, 100],
            milestoneTolerance: 1e-6
        },
        petscOptions: { ...FESTIM_DEFAULT_PETSC_OPTIONS },
        logLevel: 'INFO'
    };
    state.run = { processes: 4, hosts: ['node1', 'node2'] };
    state.exports = [
        { id: 1, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'inventory.csv' },
        { id: 2, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 2, filename: 'flux.csv' }
    ];
    return state;
}

function exportRows(): FestimExportSummaryRow[] {
    return [
        {
            exportId: 1,
            kind: 'TotalVolume',
            label: 'H | inventory',
            unit: 'atoms',
            filename: '/home/alice/case/inventory.csv',
            latest: 7,
            min: 7,
            max: 10,
            rows: 2,
            target: 'bulk',
            path: '/home/alice/case/inventory.csv'
        },
        {
            exportId: 2,
            kind: 'SurfaceFlux',
            label: 'H flux',
            unit: 'particles/m²/s',
            filename: 'flux.csv',
            latest: 3,
            min: 3,
            max: 3,
            rows: 2,
            target: 'left',
            path: '/home/alice/case/flux.csv'
        }
    ];
}

function comparisonInput(): { baseline: FestimRunHistoryEntry; candidate: FestimRunHistoryEntry; rows: FestimRunComparisonRow[] } {
    const baseline: FestimRunHistoryEntry = {
        id: 1,
        recordedAt: '2026-01-01T00:00:00.000Z',
        label: 'coarse',
        finalTime: 100,
        processes: 1,
        rows: []
    };
    const candidate: FestimRunHistoryEntry = {
        id: 2,
        recordedAt: '2026-01-02T00:00:00.000Z',
        label: 'fine',
        finalTime: 100,
        processes: 4,
        rows: []
    };
    const rows: FestimRunComparisonRow[] = [
        {
            key: 'id:1#0',
            exportId: 1,
            kind: 'TotalVolume',
            label: 'H inventory',
            unit: 'atoms',
            target: 'bulk',
            baselineLatest: 10,
            candidateLatest: 9,
            delta: -1,
            relativePercent: -10,
            exceedsTolerance: true,
            baselineZero: false
        }
    ];
    return { baseline, candidate, rows };
}

function validationInput(): FestimValidationResult {
    return {
        valid: true,
        issues: [
            {
                severity: 'warning',
                category: 'exports',
                code: 'exports.example',
                message: 'Mesh /home/alice/case/mesh.xdmf is coarse | refine it',
                suggestion: 'Refine *mesh* /home/alice/case/mesh.xdmf'
            }
        ],
        summary: { errors: 0, warnings: 1, info: 0 }
    };
}

function fullInput(): FestimRunReportInput {
    const state = syntheticState();
    const conservation = buildFestimConservation(state, [
        { path: '/home/alice/case/inventory.csv', csv: 't(s),Total H volume 1\n0,10\n1,7\n' },
        { path: '/home/alice/case/flux.csv', csv: 't(s),H flux surface 2\n0,3\n1,3\n' }
    ]);
    const logLines = Array.from({ length: 120 }, (_, index) => `line ${index} /home/alice/case/model.py`);
    logLines.push('```');
    return {
        state,
        generatedAt: '2026-01-03T00:00:00.000Z',
        environment: {
            name: 'festim-env',
            type: 'conda',
            version: '3.13',
            versions: { festim: '2.2.0', dolfinx: '0.9.0' }
        },
        validation: validationInput(),
        validationSource: 'backend',
        run: {
            startedAt: '2026-01-02T10:00:00.000Z',
            finishedAt: '2026-01-02T10:05:00.000Z',
            processes: 4,
            hosts: ['node1', 'node2']
        },
        exports: exportRows(),
        comparison: comparisonInput(),
        conservation,
        artifacts: [
            '/home/alice/case/inventory.csv',
            '/home/alice/case/flux.csv',
            'C:\\Users\\alice\\case\\field.vtkhdf',
            '/home/alice/case/inventory.csv'
        ],
        logTail: logLines.join('\n')
    };
}

describe('portable path and filename helpers', () => {
    it('redacts absolute POSIX and Windows paths to basenames', () => {
        expect(redactAbsolutePaths('see /home/alice/case/mesh.xdmf now')).toBe('see mesh.xdmf now');
        expect(redactAbsolutePaths('see C:\\Users\\alice\\case\\mesh.xdmf now')).toBe('see mesh.xdmf now');
        expect(redactAbsolutePaths('see \\\\server\\share\\mesh.xdmf now')).toBe('see mesh.xdmf now');
        expect(redactAbsolutePaths('`/home/alice/case/mesh.xdmf`')).toBe('`mesh.xdmf`');
        expect(redactAbsolutePaths('units atoms/m³ and J/λ stay')).toBe('units atoms/m³ and J/λ stay');
    });

    it('escapes Markdown table syntax and flattens newlines', () => {
        expect(escapeMarkdownText('H | inventory *hot* `x`\nnext')).toBe('H \\| inventory \\*hot\\* \\`x\\` next');
    });

    it('builds portable report file names', () => {
        expect(formatFestimReportFileName('Arc blanket | case', 'markdown')).toBe('Arc-blanket-case-report.md');
        expect(formatFestimReportFileName('  ', 'json')).toBe('festim-report.json');
        expect(formatFestimReportFileName('../weird/name', 'json')).toBe('weird-name-report.json');
    });
});

describe('capReportLogTail', () => {
    it('keeps the newest lines and reports the omission', () => {
        const text = Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\n');
        const capped = capReportLogTail(text);
        expect(capped.lines).toBe(RUN_REPORT_LOG_TAIL_LINES);
        expect(capped.omittedLines).toBe(200 - RUN_REPORT_LOG_TAIL_LINES);
        expect(capped.text.startsWith('line 120')).toBe(true);
        expect(capped.text.endsWith('line 199')).toBe(true);
    });

    it('caps characters as well and handles empty input', () => {
        const longLine = 'x'.repeat(RUN_REPORT_LOG_TAIL_CHARS + 50);
        const capped = capReportLogTail(longLine);
        expect(capped.text.length).toBe(RUN_REPORT_LOG_TAIL_CHARS);
        expect(capReportLogTail('   ')).toEqual({ lines: 0, omittedLines: 0, text: '' });
    });
});

describe('buildFestimRunReport', () => {
    it('builds a portable Markdown and JSON report', () => {
        const report = buildFestimRunReport(fullInput());
        expect(report.generatedAt).toBe('2026-01-03T00:00:00.000Z');
        expect(report.markdownFileName).toBe('Arc-blanket-case-report.md');
        expect(report.jsonFileName).toBe('Arc-blanket-case-report.json');
        expect(report.json.schema).toBe('nuke-festim-run-report');
        expect(report.json.schemaVersion).toBe(1);
        expect(report.json.environment).toEqual({
            name: 'festim-env',
            type: 'conda',
            version: '3.13',
            versions: { festim: '2.2.0', dolfinx: '0.9.0' }
        });
        expect(report.json.conservation.status).toBe('checked');
        expect(report.json.artifacts).toEqual(['inventory.csv', 'flux.csv', 'field.vtkhdf']);
        expect(report.json.log.omittedLines).toBeGreaterThan(0);
        expect(report.markdown).toContain('## Conservation');
        expect(report.markdown).toContain('`residual = [N(t_end) - N(t_start)] + integral(J_out dt)`');
        expect(report.markdown).toContain('## Run comparison');
        expect(report.markdown).toContain('## Artifacts');
        expect(report.markdown).toContain('## Run log tail');
    });

    it('publishes run-level derived series with basenames only', () => {
        const report = buildFestimRunReport({
            ...fullInput(),
            derivedSeries: [
                {
                    id: 1,
                    name: 'Total desorption flux',
                    unit: 'particles/m²/s',
                    expression: 'left_flux + right_flux',
                    sources: [
                        { exportId: 1, name: 'left_flux', label: 'left flux', column: 'left', filename: '/home/alice/case/left.csv' },
                        { exportId: 2, name: 'right_flux', label: 'right flux', column: 'right', filename: 'right.csv' }
                    ],
                    latest: 42,
                    min: 11,
                    max: 42,
                    samples: 4,
                    alignment: 'interpolated'
                }
            ]
        });
        expect(report.json.derivedSeries).toEqual([
            {
                name: 'Total desorption flux',
                unit: 'particles/m²/s',
                expression: 'left_flux + right_flux',
                latest: 42,
                min: 11,
                max: 42,
                samples: 4,
                alignment: 'interpolated',
                sources: [
                    { exportId: 1, name: 'left_flux', label: 'left flux', column: 'left', file: 'left.csv' },
                    { exportId: 2, name: 'right_flux', label: 'right flux', column: 'right', file: 'right.csv' }
                ]
            }
        ]);
        expect(report.markdown).toContain('## Derived series');
        expect(report.markdown).toContain('left\\_flux + right\\_flux');
        expect(report.markdown).toContain('left.csv (left)');
        expect(report.markdown).not.toContain('/home/alice');
    });

    it('matches the full synthetic report', () => {
        expect(buildFestimRunReport(fullInput()).markdown).toMatchInlineSnapshot(`
          "# FESTIM run report - Arc blanket \\| case

          Generated: 2026-01-03T00:00:00.000Z

          ## Project

          - Name: Arc blanket \\| case
          - Schema: 0.1.0
          - Description: Portable report from case.nuke-festim
          - Author: A. Researcher
          - Created: 2026-01-01T00:00:00.000Z
          - Last modified: 2026-01-02T00:00:00.000Z

          ## Environment

          - Name: festim-env
          - Type: conda
          - Python: 3.13
          - festim: 2.2.0
          - dolfinx: 0.9.0

          ## Validation

          - Source: backend
          - Result: passed
          - Findings: 0 errors, 1 warnings, 0 info

          | Severity | Code | Message | Suggestion |
          | --- | --- | --- | --- |
          | warning | exports.example | Mesh mesh.xdmf is coarse \\| refine it | Refine \\*mesh\\* mesh.xdmf |

          ## Mesh

          - Mesh 1 (slab): Mesh1D · 1D · cartesian · 2 vertices
          - Subdomains: 1 volume(s), 1 surface(s)

          ## Solver, MPI, and PETSc

          - Transient: yes
          - Final time: 100 s
          - atol: 1e-10
          - rtol: 1e-8
          - Maximum nonlinear iterations: 50
          - Elements: degree 1 (immobile CG)
          - Convergence criterion: residual
          - Stepsize: initial 1 s · growth 1.2 · cutback 0.5 · target 4 iterations · max 10 s · milestones 50, 100 s
          - Export time tolerances: atol 0 · rtol 1e-5
          - PETSc preset: Default (direct LU)
          - PETSc options: \`{"snes_type":"newtonls","snes_linesearch_type":"none","snes_stol":1.4901161193847657e-10,"snes_divergence_tolerance":"PETSC_UNLIMITED","ksp_type":"preonly","pc_type":"lu","snes_error_if_not_converged":true,"ksp_error_if_not_converged":true}\`
          - Log level: INFO
          - MPI: 4 MPI processes
          - Hosts: node1, node2
          - Run started: 2026-01-02T10:00:00.000Z
          - Run finished: 2026-01-02T10:05:00.000Z

          ## Exports

          | Export | Kind | Target | Latest | Range | Samples | File |
          | --- | --- | --- | --- | --- | --- | --- |
          | H \\| inventory | TotalVolume | bulk | 7 atoms | 7 - 10 | 2 | inventory.csv |
          | H flux | SurfaceFlux | left | 3 particles/m²/s | 3 - 3 | 2 | flux.csv |

          ## Derived series

          _No derived series saved for this run._

          ## Run comparison

          - Baseline: coarse (#1, 2026-01-01T00:00:00.000Z)
          - Candidate: fine (#2, 2026-01-02T00:00:00.000Z)
          - Final time: 100 s -> 100 s

          | Export | Kind | Baseline | Candidate | Delta | Relative |
          | --- | --- | --- | --- | --- | --- |
          | H inventory | TotalVolume | 10 | 9 | -1 | -10.00% (flagged) |

          ## Conservation

          - Status: Checked - residual within tolerance
          - Formula: \`residual = [N(t_end) - N(t_start)] + integral(J_out dt)\`
          - Sign convention: FESTIM SurfaceFlux is positive outward: J\\_out = -D grad(c) . n + c v . n with n the outward facet normal. A closed, source-free case therefore has residual ~ 0; a negative residual means more inventory left the domain than the exported flux accounts for, and a positive residual means less.
          - Species: H (id 1)
          - Window: 0 s to 1 s
          - Inventory change: -3 particles
          - Cumulative outward flux: 3 particles
          - Residual: 0 particles
          - Relative residual: 0.00% (tolerance 5%)

          **Missing terms**

          _none_

          **Data issues**

          _none_

          **Notes**

          _none_

          ## Artifacts

          - inventory.csv
          - flux.csv
          - field.vtkhdf

          ## Run log tail

          _41 earlier line(s) omitted; the newest 80 line(s) follow._

          \`\`\`\`text
          line 41 model.py
          line 42 model.py
          line 43 model.py
          line 44 model.py
          line 45 model.py
          line 46 model.py
          line 47 model.py
          line 48 model.py
          line 49 model.py
          line 50 model.py
          line 51 model.py
          line 52 model.py
          line 53 model.py
          line 54 model.py
          line 55 model.py
          line 56 model.py
          line 57 model.py
          line 58 model.py
          line 59 model.py
          line 60 model.py
          line 61 model.py
          line 62 model.py
          line 63 model.py
          line 64 model.py
          line 65 model.py
          line 66 model.py
          line 67 model.py
          line 68 model.py
          line 69 model.py
          line 70 model.py
          line 71 model.py
          line 72 model.py
          line 73 model.py
          line 74 model.py
          line 75 model.py
          line 76 model.py
          line 77 model.py
          line 78 model.py
          line 79 model.py
          line 80 model.py
          line 81 model.py
          line 82 model.py
          line 83 model.py
          line 84 model.py
          line 85 model.py
          line 86 model.py
          line 87 model.py
          line 88 model.py
          line 89 model.py
          line 90 model.py
          line 91 model.py
          line 92 model.py
          line 93 model.py
          line 94 model.py
          line 95 model.py
          line 96 model.py
          line 97 model.py
          line 98 model.py
          line 99 model.py
          line 100 model.py
          line 101 model.py
          line 102 model.py
          line 103 model.py
          line 104 model.py
          line 105 model.py
          line 106 model.py
          line 107 model.py
          line 108 model.py
          line 109 model.py
          line 110 model.py
          line 111 model.py
          line 112 model.py
          line 113 model.py
          line 114 model.py
          line 115 model.py
          line 116 model.py
          line 117 model.py
          line 118 model.py
          line 119 model.py
          \`\`\`
          \`\`\`\`
          "
        `);
    });

    it('never publishes absolute paths, interpreter paths, or environment secrets', () => {
        const input = fullInput() as FestimRunReportInput & { environment: { pythonCommand?: string } };
        input.environment.pythonCommand = '/home/alice/.conda/envs/festim/bin/python';
        const report = buildFestimRunReport(input);
        const serialized = `${report.markdown}\n${JSON.stringify(report.json)}`;
        expect(serialized).not.toContain('/home/alice');
        expect(serialized).not.toContain('C:\\Users');
        expect(serialized).not.toContain('pythonCommand');
        expect(serialized).not.toContain('SECRET_API_TOKEN');
    });

    it('escapes Markdown syntax in project and validation text', () => {
        const report = buildFestimRunReport(fullInput());
        expect(report.markdown).toContain('Arc blanket \\| case');
        expect(report.markdown).toContain('H \\| inventory');
        expect(report.markdown).toContain('\\| refine it');
        expect(report.markdown).not.toContain('/home/alice');
    });

    it('renders explicit placeholders when sections are missing', () => {
        const state = createDefaultFestimState();
        const report = buildFestimRunReport({ state, generatedAt: '2026-01-01T00:00:00.000Z' });
        expect(report.markdown).toContain('_Not available._');
        expect(report.markdown).toContain('_Not run._');
        expect(report.markdown).toContain('_No CSV export summary for this run._');
        expect(report.markdown).toContain('_No second recorded run yet._');
        expect(report.markdown).toContain('_Not evaluated._');
        expect(report.markdown).toContain('_No artifacts recorded for this run._');
        expect(report.markdown).toContain('_No log output captured._');
        expect(report.json.environment).toBeUndefined();
        expect(report.json.validation.available).toBe(false);
        expect(report.json.comparison).toBeUndefined();
        expect(report.json.conservation.available).toBe(false);
        expect(report.json.artifacts).toEqual([]);
    });

    it('uses a fence longer than any backtick run in the log', () => {
        const report = buildFestimRunReport({ state: createDefaultFestimState(), logTail: 'before\n````\nafter' });
        expect(report.markdown).toContain('`````text');
    });

    it('caps artifact basenames', () => {
        const artifacts = Array.from({ length: RUN_REPORT_ARTIFACT_LIMIT + 3 }, (_, index) => `/tmp/case/file-${index}.csv`);
        const report = buildFestimRunReport({ state: createDefaultFestimState(), artifacts });
        expect(report.json.artifacts).toHaveLength(RUN_REPORT_ARTIFACT_LIMIT);
        expect(report.json.artifactsOmitted).toBe(3);
    });

    it('keeps partial conservation language honest', () => {
        const state = syntheticState();
        const conservation = buildFestimConservation(state, [
            { path: '/home/alice/case/inventory.csv', csv: 't(s),Total H volume 1\n0,10\n1,7\n' }
        ]);
        const report = buildFestimRunReport({ state, conservation, generatedAt: '2026-01-01T00:00:00.000Z' });
        expect(report.markdown).toContain('Partial - not a conservation claim');
        expect(report.markdown).not.toContain('Checked - residual within tolerance');
    });

    it('does not claim a relative tolerance for a zero-baseline balance', () => {
        const state = syntheticState();
        const conservation = buildFestimConservation(state, [
            { path: '/home/alice/case/inventory.csv', csv: 't(s),Total H volume 1\n0,0\n1,0\n' },
            { path: '/home/alice/case/flux.csv', csv: 't(s),H flux surface 2\n0,0\n1,0\n' }
        ]);
        const report = buildFestimRunReport({ state, conservation, generatedAt: '2026-01-01T00:00:00.000Z' });
        expect(report.markdown).toContain('Checked - zero residual (no relative scale)');
        expect(report.markdown).toContain('n/a (zero baseline)');
    });
});
