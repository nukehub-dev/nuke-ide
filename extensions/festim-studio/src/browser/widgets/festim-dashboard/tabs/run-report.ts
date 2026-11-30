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

/**
 * Pure portable run-report model for the Results tab.
 *
 * A completed run is projected into a Markdown and JSON payload with project
 * metadata, environment/version, validation, mesh/settings/MPI/PETSc
 * summaries, export summary, run-level derived series, run comparison,
 * conservation result, artifacts, and a capped log tail. The report is
 * portable: artifact paths are reduced to basenames, the interpreter command
 * is never accepted, and free text is scrubbed of absolute paths before it is
 * rendered.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import {
    FESTIM_PETSC_PRESETS,
    matchFestimPetscPreset,
    normalizeFestimRunConfig,
    type FestimMesh,
    type FestimRunHistoryDerivedSeries,
    type FestimRunHistoryEntry,
    type FestimState,
    type FestimTCallableValue,
    type FestimValidationResult
} from '../../../../common/festim-state-schema';
import { describeFestimParallelism } from '../../../../common/festim-run-command';
import type { FestimConservationResult } from './conservation';
import { formatSummaryNumber, type FestimExportSummaryRow } from './results-summary';
import type { FestimRunComparisonRow } from './run-comparison';

/** Maximum log lines kept in the portable report. */
export const RUN_REPORT_LOG_TAIL_LINES = 80;

/** Maximum log characters kept after line capping. */
export const RUN_REPORT_LOG_TAIL_CHARS = 12000;

/** Maximum artifact basenames listed in the portable report. */
export const RUN_REPORT_ARTIFACT_LIMIT = 100;

/** Maximum validation findings detailed in the portable report. */
export const RUN_REPORT_FINDING_LIMIT = 50;

/** Environment fields safe to publish (never the interpreter path). */
export interface FestimRunReportEnvironment {
    /** Environment name. */
    name?: string;
    /** Environment type (`conda`, `venv`, ...). */
    type?: string;
    /** Environment Python version. */
    version?: string;
    /** Detected package versions keyed by import name. */
    versions?: Readonly<Record<string, string>>;
}

/** Run timestamps and launch width. */
export interface FestimRunReportRunInfo {
    /** ISO start timestamp. */
    startedAt?: string;
    /** ISO finish timestamp. */
    finishedAt?: string;
    /** MPI process count used by the run. */
    processes?: number;
    /** Optional MPI host list. */
    hosts?: readonly string[];
}

/** Baseline/candidate comparison captured by Results. */
export interface FestimRunReportComparison {
    /** Baseline run entry. */
    baseline: FestimRunHistoryEntry;
    /** Candidate run entry. */
    candidate: FestimRunHistoryEntry;
    /** Comparison rows from `compareRuns`. */
    rows: readonly FestimRunComparisonRow[];
}

/** Inputs for {@link buildFestimRunReport}. */
export interface FestimRunReportInput {
    /** Current project state. */
    state: FestimState;
    /** ISO generation timestamp; defaults to now. */
    generatedAt?: string;
    /** Selected environment summary (no interpreter path). */
    environment?: FestimRunReportEnvironment;
    /** Validation findings, backend or local schema. */
    validation?: FestimValidationResult;
    /** Which validator produced {@link validation}. */
    validationSource?: 'backend' | 'local';
    /** Run timestamps and launch width for this report. */
    run?: FestimRunReportRunInfo;
    /** Export summary rows from the current run CSV artifacts. */
    exports?: readonly FestimExportSummaryRow[];
    /** Run-level derived series saved with the current run. */
    derivedSeries?: readonly FestimRunHistoryDerivedSeries[];
    /** Run comparison when two recorded runs exist. */
    comparison?: FestimRunReportComparison;
    /** Conservation/balance result. */
    conservation?: FestimConservationResult;
    /** Run artifact paths; only basenames are published. */
    artifacts?: readonly string[];
    /** Full run log tail (already capped by Results); this module caps it again. */
    logTail?: string;
}

/** Project metadata published in JSON. */
export interface FestimRunReportProjectJson {
    name: string;
    description?: string;
    author?: string;
    created: string;
    modified: string;
    schemaVersion: string;
}

/** One validation finding in JSON. */
export interface FestimRunReportValidationIssueJson {
    severity: string;
    code?: string;
    message: string;
    path?: string;
    suggestion?: string;
}

/** Validation summary in JSON. */
export interface FestimRunReportValidationJson {
    available: boolean;
    source?: 'backend' | 'local';
    valid?: boolean;
    errors?: number;
    warnings?: number;
    info?: number;
    issues: FestimRunReportValidationIssueJson[];
    omittedIssues: number;
}

/** One mesh entry in JSON. */
export interface FestimRunReportMeshJson {
    kind: string;
    name?: string;
    dimension?: number;
    coordinateSystem?: string;
    volumeFile?: string;
    facetFile?: string;
    vertexCount?: number;
    blockCount?: number;
}

/** Solver settings summary in JSON. */
export interface FestimRunReportSettingsJson {
    transient: boolean;
    finalTime?: number;
    atol: string;
    rtol: string;
    maxIterations: number;
    elementDegree: number;
    elementImmobile?: string;
    convergenceCriterion: string;
    stepsize: {
        initialValue: number;
        growthFactor?: number;
        cutbackFactor?: number;
        targetNbIterations?: number;
        maxStepsize?: string;
        milestones?: number[];
        milestoneTolerance?: number;
    };
    exportTimeAtol?: number;
    exportTimeRtol?: number;
    petscPreset: string;
    petscPresetLabel: string;
    petscOptions: Record<string, string | number | boolean>;
    logLevel?: string;
}

/** Launch summary in JSON. */
export interface FestimRunReportRunJson {
    processes: number;
    hosts?: string[];
    parallelism: string;
    startedAt?: string;
    finishedAt?: string;
}

/** One export row in JSON. */
export interface FestimRunReportExportJson {
    kind: string;
    label: string;
    target?: string;
    unit?: string;
    file?: string;
    latest?: number;
    min?: number;
    max?: number;
    samples: number;
}

/** One CSV source recorded with a derived series in JSON. */
export interface FestimRunReportDerivedSourceJson {
    exportId?: number;
    name: string;
    label?: string;
    column?: string;
    file?: string;
}

/** One run-level derived series in JSON. */
export interface FestimRunReportDerivedSeriesJson {
    name: string;
    unit?: string;
    expression: string;
    latest?: number;
    min?: number;
    max?: number;
    samples: number;
    alignment?: 'exact' | 'interpolated';
    sources: FestimRunReportDerivedSourceJson[];
}

/** Comparison baseline/candidate metadata in JSON. */
export interface FestimRunReportComparisonEntryJson {
    id: number;
    label: string;
    recordedAt: string;
    finalTime?: number;
    processes?: number;
}

/** One comparison row in JSON. */
export interface FestimRunReportComparisonRowJson {
    kind: string;
    label: string;
    target?: string;
    unit?: string;
    baselineLatest?: number;
    candidateLatest?: number;
    delta?: number;
    relativePercent?: number;
    missing?: 'baseline' | 'candidate';
    exceedsTolerance: boolean;
}

/** Comparison payload in JSON. */
export interface FestimRunReportComparisonJson {
    baseline: FestimRunReportComparisonEntryJson;
    candidate: FestimRunReportComparisonEntryJson;
    rows: FestimRunReportComparisonRowJson[];
}

/** Conservation payload in JSON. */
export interface FestimRunReportConservationJson {
    available: boolean;
    status?: string;
    formula?: string;
    signConvention?: string;
    species?: { id: number; name: string };
    surface?: { id: number; name: string };
    window?: { start: number; end: number };
    inventoryDelta?: number;
    cumulativeSurface?: number;
    residual?: number;
    relativeResidual?: number;
    tolerancePercent?: number;
    exceedsTolerance?: boolean;
    missingTerms?: string[];
    dataIssues?: string[];
    notes?: string[];
}

/** Capped log payload in JSON. */
export interface FestimRunReportLogJson {
    lines: number;
    omittedLines: number;
    text: string;
}

/** Complete portable JSON payload. */
export interface FestimRunReportJson {
    schema: 'nuke-festim-run-report';
    schemaVersion: 1;
    generatedAt: string;
    project: FestimRunReportProjectJson;
    environment?: FestimRunReportEnvironment;
    validation: FestimRunReportValidationJson;
    mesh: {
        entries: FestimRunReportMeshJson[];
        volumeSubdomains: number;
        surfaceSubdomains: number;
    };
    settings: FestimRunReportSettingsJson;
    run: FestimRunReportRunJson;
    exports: FestimRunReportExportJson[];
    derivedSeries: FestimRunReportDerivedSeriesJson[];
    comparison?: FestimRunReportComparisonJson;
    conservation: FestimRunReportConservationJson;
    artifacts: string[];
    artifactsOmitted: number;
    log: FestimRunReportLogJson;
}

/** Built report with both payloads and portable file names. */
export interface FestimRunReport {
    /** ISO generation timestamp used by both payloads. */
    generatedAt: string;
    /** Markdown payload. */
    markdown: string;
    /** JSON payload. */
    json: FestimRunReportJson;
    /** Suggested `<project>-report.md` name. */
    markdownFileName: string;
    /** Suggested `<project>-report.json` name. */
    jsonFileName: string;
}

/** Basename that tolerates POSIX and Windows separators. */
function basename(value: string): string {
    const normalized = value.replace(/\\/g, '/');
    const index = normalized.lastIndexOf('/');
    return normalized.slice(index + 1);
}

/**
 * Remove absolute POSIX/Windows path prefixes from free text while keeping the
 * basename. Units and ratios (`atoms/m³`, `J/λ`) are left alone.
 */
export function redactAbsolutePaths(text: string): string {
    if (typeof text !== 'string' || text.length === 0) {
        return text;
    }
    return text
        .replace(/\b[A-Za-z]:\\(?:[^\\\s"'`<>|]+\\)*[^\\\s"'`<>|]+/g, (match) => basename(match))
        .replace(/\\\\[^\s"'`<>|]+/g, (match) => basename(match))
        .replace(/(^|[^\w/])((?:\/[^\s/`"'<>|]+){2,})/g, (match, prefix: string, path: string) => `${prefix}${basename(path)}`);
}

/** Scrub a free-text value before it enters the portable report. */
function safeText(text: string | undefined): string | undefined {
    return text === undefined ? undefined : redactAbsolutePaths(String(text));
}

/** Render one Markdown inline value, escaping syntax and flattening newlines. */
export function escapeMarkdownText(text: string): string {
    return redactAbsolutePaths(text)
        .replace(/\\/g, '\\\\')
        .replace(/`/g, '\\`')
        .replace(/\*/g, '\\*')
        .replace(/_/g, '\\_')
        .replace(/\[/g, '\\[')
        .replace(/\]/g, '\\]')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\|/g, '\\|')
        .replace(/\r?\n/g, ' ');
}

/** Escape one Markdown table cell. */
export function escapeMarkdownTableCell(text: string): string {
    return escapeMarkdownText(text);
}

/** Sanitize a project name into a portable `<project>-report` stem. */
export function reportFileStem(projectName: string): string {
    const raw = (projectName ?? '').trim();
    const cleaned = raw
        .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^[.-]+|[.-]+$/g, '');
    return cleaned.length > 0 ? cleaned : 'festim';
}

/** Suggested portable report filename for a project. */
export function formatFestimReportFileName(projectName: string, format: 'markdown' | 'json'): string {
    return `${reportFileStem(projectName)}-report.${format === 'markdown' ? 'md' : 'json'}`;
}

/** Cap a log tail by line count and characters; `omittedLines` is explicit. */
export function capReportLogTail(text: string | undefined): FestimRunReportLogJson {
    const normalized = (text ?? '').replace(/\r\n?/g, '\n');
    if (normalized.trim().length === 0) {
        return { lines: 0, omittedLines: 0, text: '' };
    }
    const allLines = normalized.split('\n');
    while (allLines.length > 0 && allLines[allLines.length - 1] === '') {
        allLines.pop();
    }
    const total = allLines.length;
    let kept = allLines.slice(Math.max(0, total - RUN_REPORT_LOG_TAIL_LINES));
    while (kept.length > 1 && kept.join('\n').length > RUN_REPORT_LOG_TAIL_CHARS) {
        kept = kept.slice(1);
    }
    if (kept.length === 1 && kept[0].length > RUN_REPORT_LOG_TAIL_CHARS) {
        kept = [kept[0].slice(-RUN_REPORT_LOG_TAIL_CHARS)];
    }
    const tail = kept.join('\n');
    return {
        lines: tail.length === 0 ? 0 : kept.length,
        omittedLines: Math.max(0, total - kept.length),
        text: tail
    };
}

/** Deduplicate artifact basenames and cap the published list. */
function portableArtifacts(paths: readonly string[] | undefined): { files: string[]; omitted: number } {
    const seen = new Set<string>();
    const files: string[] = [];
    for (const path of paths ?? []) {
        if (typeof path !== 'string' || path.trim().length === 0) {
            continue;
        }
        const name = redactAbsolutePaths(basename(path));
        if (name.length === 0 || seen.has(name)) {
            continue;
        }
        seen.add(name);
        files.push(name);
    }
    return { files: files.slice(0, RUN_REPORT_ARTIFACT_LIMIT), omitted: Math.max(0, files.length - RUN_REPORT_ARTIFACT_LIMIT) };
}

/** Describe one solver tolerance (constant or t-only callable). */
function describeTolerance(value: number | FestimTCallableValue | undefined): string {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    if (typeof value === 'object' && value !== null && value.kind === 'tCallable' && typeof value.expr === 'string') {
        return `lambda t: ${safeText(value.expr) ?? ''}`;
    }
    return 'not set';
}

/** Human label for a mesh kind. */
function meshKindLabel(kind: FestimMesh['kind']): string {
    switch (kind) {
        case 'mesh1d':
            return 'Mesh1D';
        case 'xdmf':
            return 'XDMF';
        case 'dolfinx':
            return 'DOLFINx';
        case 'external':
            return 'External';
        default:
            return String(kind);
    }
}

/** Markdown list label for one mesh. */
function describeMesh(mesh: FestimMesh): string {
    const label = `Mesh ${mesh.id}${mesh.name !== undefined && mesh.name.trim().length > 0 ? ` (${safeText(mesh.name)})` : ''}`;
    const dimensions = mesh.meshDimension !== undefined ? ` · ${mesh.meshDimension}D` : '';
    const coordinates = mesh.coordinateSystem !== undefined ? ` · ${mesh.coordinateSystem}` : '';
    if (mesh.kind === 'mesh1d') {
        const blockCount = mesh.blocks?.length ?? 0;
        const vertices = mesh.vertices?.length ?? 0;
        const blockVertices = mesh.blocks?.reduce((total, block) => total + block.length, 0) ?? 0;
        const count =
            vertices > 0 ? `${vertices} vertices` : `${blockCount} block${blockCount === 1 ? '' : 's'} · ${blockVertices} vertices`;
        return `${label}: ${meshKindLabel(mesh.kind)}${dimensions}${coordinates} · ${count}`;
    }
    if (mesh.kind === 'xdmf') {
        const volume = mesh.volumeFile !== undefined ? basename(mesh.volumeFile) : undefined;
        const facets = mesh.facetFile !== undefined ? basename(mesh.facetFile) : undefined;
        return `${label}: XDMF${dimensions}${coordinates} · volume ${safeText(volume) ?? 'missing'} · facets ${
            safeText(facets) ?? 'missing'
        }`;
    }
    if (mesh.kind === 'dolfinx') {
        return `${label}: DOLFINx${dimensions}${coordinates} · variable ${safeText(mesh.dolfinxMesh) ?? 'unset'}`;
    }
    return `${label}: ${meshKindLabel(mesh.kind)}${dimensions}${coordinates}`;
}

/** Sanitize one PETSc options body value by value. */
function sanitizeOptions(
    options: Readonly<Record<string, string | number | boolean>> | undefined
): Record<string, string | number | boolean> {
    const sanitized: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(options ?? {})) {
        sanitized[safeText(key) ?? key] = typeof value === 'string' ? (safeText(value) ?? '') : value;
    }
    return sanitized;
}

/** Sanitize a validation result into a portable JSON summary. */
function validationJson(input: FestimRunReportInput): FestimRunReportValidationJson {
    if (input.validation === undefined) {
        return { available: false, issues: [], omittedIssues: 0 };
    }
    const issues = input.validation.issues.map((issue) => ({
        severity: issue.severity,
        ...(issue.code !== undefined ? { code: safeText(issue.code) } : {}),
        message: safeText(issue.message) ?? issue.message,
        ...(issue.path !== undefined ? { path: safeText(issue.path) } : {}),
        ...(issue.suggestion !== undefined ? { suggestion: safeText(issue.suggestion) } : {})
    }));
    return {
        available: true,
        ...(input.validationSource !== undefined ? { source: input.validationSource } : {}),
        valid: input.validation.valid,
        errors: input.validation.summary.errors,
        warnings: input.validation.summary.warnings,
        info: input.validation.summary.info,
        issues: issues.slice(0, RUN_REPORT_FINDING_LIMIT),
        omittedIssues: Math.max(0, issues.length - RUN_REPORT_FINDING_LIMIT)
    };
}

/** Sanitize the environment summary; the interpreter path never enters the report. */
function environmentJson(input: FestimRunReportInput): FestimRunReportEnvironment | undefined {
    const environment = input.environment;
    if (environment === undefined) {
        return undefined;
    }
    const versions: Record<string, string> = {};
    for (const [key, value] of Object.entries(environment.versions ?? {})) {
        if (typeof value !== 'string' || value.trim().length === 0) {
            continue;
        }
        versions[safeText(key) ?? key] = safeText(value) ?? value;
    }
    const result: FestimRunReportEnvironment = {};
    if (environment.name !== undefined) {
        result.name = safeText(environment.name);
    }
    if (environment.type !== undefined) {
        result.type = safeText(environment.type);
    }
    if (environment.version !== undefined) {
        result.version = safeText(environment.version);
    }
    if (Object.keys(versions).length > 0) {
        result.versions = versions;
    }
    return Object.keys(result).length > 0 ? result : undefined;
}

/** Mesh summary JSON. */
function meshJson(state: FestimState): FestimRunReportJson['mesh'] {
    return {
        entries: state.mesh.map((mesh) => ({
            kind: mesh.kind,
            ...(mesh.name !== undefined ? { name: safeText(mesh.name) } : {}),
            ...(mesh.meshDimension !== undefined ? { dimension: mesh.meshDimension } : {}),
            ...(mesh.coordinateSystem !== undefined ? { coordinateSystem: mesh.coordinateSystem } : {}),
            ...(mesh.volumeFile !== undefined ? { volumeFile: redactAbsolutePaths(basename(mesh.volumeFile)) } : {}),
            ...(mesh.facetFile !== undefined ? { facetFile: redactAbsolutePaths(basename(mesh.facetFile)) } : {}),
            ...(mesh.vertices !== undefined ? { vertexCount: mesh.vertices.length } : {}),
            ...(mesh.blocks !== undefined ? { blockCount: mesh.blocks.length } : {})
        })),
        volumeSubdomains: state.subdomains.filter((subdomain) => subdomain.kind === 'volume').length,
        surfaceSubdomains: state.subdomains.filter((subdomain) => subdomain.kind === 'surface').length
    };
}

/** Settings summary JSON. */
function settingsJson(state: FestimState): FestimRunReportSettingsJson {
    const settings = state.settings;
    const presetId = matchFestimPetscPreset(settings.petscOptions);
    const presetLabel =
        presetId !== 'custom' && FESTIM_PETSC_PRESETS[presetId] !== undefined ? FESTIM_PETSC_PRESETS[presetId].label : 'Custom options';
    const stepsize = settings.stepsize;
    return {
        transient: settings.transient,
        ...(settings.finalTime !== undefined ? { finalTime: settings.finalTime } : {}),
        atol: describeTolerance(settings.atol),
        rtol: describeTolerance(settings.rtol),
        maxIterations: settings.maxIterations,
        elementDegree: settings.elementDegree,
        ...(settings.elementImmobile !== undefined ? { elementImmobile: settings.elementImmobile } : {}),
        convergenceCriterion: settings.convergenceCriterion,
        stepsize: {
            initialValue: stepsize.initialValue,
            ...(stepsize.growthFactor !== undefined ? { growthFactor: stepsize.growthFactor } : {}),
            ...(stepsize.cutbackFactor !== undefined ? { cutbackFactor: stepsize.cutbackFactor } : {}),
            ...(stepsize.targetNbIterations !== undefined ? { targetNbIterations: stepsize.targetNbIterations } : {}),
            ...(stepsize.maxStepsize !== undefined ? { maxStepsize: describeTolerance(stepsize.maxStepsize) } : {}),
            ...(stepsize.milestones !== undefined ? { milestones: [...stepsize.milestones] } : {}),
            ...(stepsize.milestoneTolerance !== undefined ? { milestoneTolerance: stepsize.milestoneTolerance } : {})
        },
        ...(settings.exportTimeAtol !== undefined ? { exportTimeAtol: settings.exportTimeAtol } : {}),
        ...(settings.exportTimeRtol !== undefined ? { exportTimeRtol: settings.exportTimeRtol } : {}),
        petscPreset: presetId,
        petscPresetLabel: presetLabel,
        petscOptions: sanitizeOptions(settings.petscOptions),
        ...(settings.logLevel !== undefined ? { logLevel: settings.logLevel } : {})
    };
}

/** Run summary JSON. */
function runJson(input: FestimRunReportInput): FestimRunReportRunJson {
    const runConfig = normalizeFestimRunConfig(input.state.run);
    const processes =
        input.run?.processes !== undefined && Number.isInteger(input.run.processes) && input.run.processes >= 1
            ? input.run.processes
            : (runConfig.processes ?? 1);
    const hosts = input.run?.hosts !== undefined ? input.run.hosts.map((host) => safeText(host) ?? host) : runConfig.hosts;
    return {
        processes,
        ...(hosts !== undefined && hosts.length > 0 ? { hosts } : {}),
        parallelism: describeFestimParallelism({
            ...(processes !== undefined ? { processes } : {}),
            ...(hosts !== undefined ? { hosts } : {})
        }),
        ...(input.run?.startedAt !== undefined ? { startedAt: safeText(input.run.startedAt) } : {}),
        ...(input.run?.finishedAt !== undefined ? { finishedAt: safeText(input.run.finishedAt) } : {})
    };
}

/** Export summary JSON; file paths become basenames. */
function exportsJson(rows: readonly FestimExportSummaryRow[] | undefined): FestimRunReportExportJson[] {
    return (rows ?? []).map((row) => ({
        kind: safeText(row.kind) ?? row.kind,
        label: safeText(row.label) ?? row.label,
        ...(row.target !== undefined ? { target: safeText(row.target) } : {}),
        ...(row.unit !== undefined ? { unit: safeText(row.unit) } : {}),
        ...(row.filename !== undefined ? { file: redactAbsolutePaths(basename(row.filename)) } : {}),
        ...(row.latest !== undefined ? { latest: row.latest } : {}),
        ...(row.min !== undefined ? { min: row.min } : {}),
        ...(row.max !== undefined ? { max: row.max } : {}),
        samples: row.rows
    }));
}

/** Run-level derived series JSON; source files become basenames. */
function derivedSeriesJson(rows: readonly FestimRunHistoryDerivedSeries[] | undefined): FestimRunReportDerivedSeriesJson[] {
    return (rows ?? []).map((row) => ({
        name: safeText(row.name) ?? row.name,
        ...(row.unit !== undefined ? { unit: safeText(row.unit) } : {}),
        expression: safeText(row.expression) ?? row.expression,
        ...(row.latest !== undefined ? { latest: row.latest } : {}),
        ...(row.min !== undefined ? { min: row.min } : {}),
        ...(row.max !== undefined ? { max: row.max } : {}),
        samples: row.samples,
        ...(row.alignment !== undefined ? { alignment: row.alignment } : {}),
        sources: row.sources.map((source) => ({
            ...(source.exportId !== undefined ? { exportId: source.exportId } : {}),
            name: safeText(source.name) ?? source.name,
            ...(source.label !== undefined ? { label: safeText(source.label) } : {}),
            ...(source.column !== undefined ? { column: safeText(source.column) } : {}),
            file: redactAbsolutePaths(basename(source.filename))
        }))
    }));
}

/** Comparison JSON with basename-free labels and run metadata. */
function comparisonJson(comparison: FestimRunReportComparison | undefined): FestimRunReportComparisonJson | undefined {
    if (comparison === undefined) {
        return undefined;
    }
    const entry = (run: FestimRunHistoryEntry): FestimRunReportComparisonEntryJson => ({
        id: run.id,
        label: safeText(run.label) ?? `Run ${run.id}`,
        recordedAt: safeText(run.recordedAt) ?? run.recordedAt,
        ...(run.finalTime !== undefined ? { finalTime: run.finalTime } : {}),
        ...(run.processes !== undefined ? { processes: run.processes } : {})
    });
    return {
        baseline: entry(comparison.baseline),
        candidate: entry(comparison.candidate),
        rows: comparison.rows.map((row) => ({
            kind: safeText(row.kind) ?? row.kind,
            label: safeText(row.label) ?? row.label,
            ...(row.target !== undefined ? { target: safeText(row.target) } : {}),
            ...(row.unit !== undefined ? { unit: safeText(row.unit) } : {}),
            ...(row.baselineLatest !== undefined ? { baselineLatest: row.baselineLatest } : {}),
            ...(row.candidateLatest !== undefined ? { candidateLatest: row.candidateLatest } : {}),
            ...(row.delta !== undefined ? { delta: row.delta } : {}),
            ...(row.relativePercent !== undefined ? { relativePercent: row.relativePercent } : {}),
            ...(row.missing !== undefined ? { missing: row.missing } : {}),
            exceedsTolerance: row.exceedsTolerance
        }))
    };
}

/** Conservation JSON. */
function conservationJson(result: FestimConservationResult | undefined): FestimRunReportConservationJson {
    if (result === undefined) {
        return { available: false };
    }
    return {
        available: true,
        status: result.status,
        formula: result.formula,
        signConvention: safeText(result.signConvention),
        ...(result.species !== undefined
            ? { species: { id: result.species.id, name: safeText(result.species.name) ?? result.species.name } }
            : {}),
        ...(result.surface !== undefined
            ? { surface: { id: result.surface.id, name: safeText(result.surface.name) ?? result.surface.name } }
            : {}),
        ...(result.window !== undefined ? { window: result.window } : {}),
        ...(result.inventoryDelta !== undefined ? { inventoryDelta: result.inventoryDelta } : {}),
        ...(result.cumulativeSurface !== undefined ? { cumulativeSurface: result.cumulativeSurface } : {}),
        ...(result.residual !== undefined ? { residual: result.residual } : {}),
        ...(result.relativeResidual !== undefined ? { relativeResidual: result.relativeResidual } : {}),
        tolerancePercent: result.tolerancePercent,
        exceedsTolerance: result.exceedsTolerance,
        missingTerms: result.missingTerms.map((term) => safeText(term) ?? term),
        dataIssues: result.dataIssues.map((issue) => safeText(issue) ?? issue),
        notes: result.notes.map((note) => safeText(note) ?? note)
    };
}

/** Percent label for a signed ratio; a defined zero residual shows the zero baseline. */
function formatRelative(relative: number | undefined, residual: number | undefined): string {
    if (relative === undefined || !Number.isFinite(relative)) {
        return residual === 0 ? 'n/a (zero baseline)' : 'n/a';
    }
    return `${(relative * 100).toFixed(2)}%`;
}

/** Markdown inline code span, sized to the longest backtick run in the body. */
function codeSpan(text: string): string {
    const safe = redactAbsolutePaths(text);
    const longest = Math.max(0, ...Array.from(safe.matchAll(/`+/g)).map((match) => match[0].length));
    const fence = '`'.repeat(Math.max(1, longest + 1));
    return longest === 0 ? `${fence}${safe}${fence}` : `${fence} ${safe} ${fence}`;
}

/** Markdown fenced block sized to the longest backtick run in the body. */
function fencedCode(text: string, language: string): string {
    const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g)).map((match) => match[0].length));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return `${fence}${language}\n${text}\n${fence}`;
}

/** Markdown list with an explicit empty placeholder. */
function markdownList(values: readonly string[], empty: string): string {
    return values.length > 0 ? values.map((value) => `- ${escapeMarkdownText(value)}`).join('\n') : `_${empty}_`;
}

/** Render the Markdown payload. */
function renderMarkdown(input: FestimRunReportInput, generatedAt: string, json: FestimRunReportJson): string {
    const state = input.state;
    const projectName = safeText(state.metadata.name) ?? state.metadata.name;
    const lines: string[] = [];
    lines.push(`# FESTIM run report - ${escapeMarkdownText(projectName)}`, '');
    lines.push(`Generated: ${escapeMarkdownText(generatedAt)}`, '');
    lines.push('## Project', '');
    lines.push(`- Name: ${escapeMarkdownText(projectName)}`);
    lines.push(`- Schema: ${escapeMarkdownText(json.project.schemaVersion)}`);
    if (state.metadata.description !== undefined && state.metadata.description.trim().length > 0) {
        lines.push(`- Description: ${escapeMarkdownText(state.metadata.description)}`);
    }
    if (state.metadata.author !== undefined && state.metadata.author.trim().length > 0) {
        lines.push(`- Author: ${escapeMarkdownText(state.metadata.author)}`);
    }
    lines.push(`- Created: ${escapeMarkdownText(state.metadata.created)}`);
    lines.push(`- Last modified: ${escapeMarkdownText(state.metadata.modified)}`, '');

    lines.push('## Environment', '');
    if (json.environment === undefined) {
        lines.push('_Not available._');
    } else {
        if (json.environment.name !== undefined) {
            lines.push(`- Name: ${escapeMarkdownText(json.environment.name)}`);
        }
        if (json.environment.type !== undefined) {
            lines.push(`- Type: ${escapeMarkdownText(json.environment.type)}`);
        }
        if (json.environment.version !== undefined) {
            lines.push(`- Python: ${escapeMarkdownText(json.environment.version)}`);
        }
        for (const [name, version] of Object.entries(json.environment.versions ?? {})) {
            lines.push(`- ${escapeMarkdownText(name)}: ${escapeMarkdownText(version)}`);
        }
    }
    lines.push('');

    lines.push('## Validation', '');
    const validation = json.validation;
    if (!validation.available) {
        lines.push('_Not run._');
    } else {
        lines.push(`- Source: ${escapeMarkdownText(validation.source ?? 'unknown')}`);
        lines.push(`- Result: ${validation.valid === true ? 'passed' : 'failed'}`);
        lines.push(`- Findings: ${validation.errors ?? 0} errors, ${validation.warnings ?? 0} warnings, ${validation.info ?? 0} info`);
        if (validation.issues.length > 0) {
            lines.push('', '| Severity | Code | Message | Suggestion |', '| --- | --- | --- | --- |');
            for (const issue of validation.issues) {
                lines.push(
                    `| ${escapeMarkdownTableCell(issue.severity)} | ${escapeMarkdownTableCell(issue.code ?? '')} | ${escapeMarkdownTableCell(
                        issue.message
                    )} | ${escapeMarkdownTableCell(issue.suggestion ?? '')} |`
                );
            }
        }
        if (validation.omittedIssues > 0) {
            lines.push('', `_${validation.omittedIssues} additional finding(s) omitted from the portable report._`);
        }
    }
    lines.push('');

    lines.push('## Mesh', '');
    if (state.mesh.length === 0) {
        lines.push('_No mesh authored._');
    } else {
        for (const mesh of state.mesh) {
            lines.push(`- ${escapeMarkdownText(describeMesh(mesh))}`);
        }
        lines.push(`- Subdomains: ${json.mesh.volumeSubdomains} volume(s), ${json.mesh.surfaceSubdomains} surface(s)`);
    }
    lines.push('');

    lines.push('## Solver, MPI, and PETSc', '');
    lines.push(`- Transient: ${json.settings.transient ? 'yes' : 'no'}`);
    if (json.settings.finalTime !== undefined) {
        lines.push(`- Final time: ${formatSummaryNumber(json.settings.finalTime)} s`);
    }
    lines.push(`- atol: ${escapeMarkdownText(json.settings.atol)}`);
    lines.push(`- rtol: ${escapeMarkdownText(json.settings.rtol)}`);
    lines.push(`- Maximum nonlinear iterations: ${json.settings.maxIterations}`);
    lines.push(
        `- Elements: degree ${json.settings.elementDegree}${json.settings.elementImmobile !== undefined ? ` (immobile ${json.settings.elementImmobile})` : ''}`
    );
    lines.push(`- Convergence criterion: ${escapeMarkdownText(json.settings.convergenceCriterion)}`);
    const stepsize = json.settings.stepsize;
    const stepParts = [`initial ${formatSummaryNumber(stepsize.initialValue)} s`];
    if (stepsize.growthFactor !== undefined) {
        stepParts.push(`growth ${formatSummaryNumber(stepsize.growthFactor)}`);
    }
    if (stepsize.cutbackFactor !== undefined) {
        stepParts.push(`cutback ${formatSummaryNumber(stepsize.cutbackFactor)}`);
    }
    if (stepsize.targetNbIterations !== undefined) {
        stepParts.push(`target ${stepsize.targetNbIterations} iterations`);
    }
    if (stepsize.maxStepsize !== undefined) {
        stepParts.push(`max ${escapeMarkdownText(stepsize.maxStepsize)} s`);
    }
    if (stepsize.milestones !== undefined && stepsize.milestones.length > 0) {
        stepParts.push(`milestones ${stepsize.milestones.map((value) => formatSummaryNumber(value)).join(', ')} s`);
    }
    lines.push(`- Stepsize: ${stepParts.join(' · ')}`);
    if (json.settings.exportTimeAtol !== undefined || json.settings.exportTimeRtol !== undefined) {
        lines.push(
            `- Export time tolerances: atol ${formatSummaryNumber(json.settings.exportTimeAtol)} · rtol ${formatSummaryNumber(
                json.settings.exportTimeRtol
            )}`
        );
    }
    lines.push(`- PETSc preset: ${escapeMarkdownText(json.settings.petscPresetLabel)}`);
    lines.push(`- PETSc options: ${codeSpan(JSON.stringify(json.settings.petscOptions))}`);
    if (json.settings.logLevel !== undefined) {
        lines.push(`- Log level: ${escapeMarkdownText(json.settings.logLevel)}`);
    }
    lines.push(`- MPI: ${escapeMarkdownText(json.run.parallelism)}`);
    if (json.run.hosts !== undefined && json.run.hosts.length > 0) {
        lines.push(`- Hosts: ${escapeMarkdownText(json.run.hosts.join(', '))}`);
    }
    if (json.run.startedAt !== undefined) {
        lines.push(`- Run started: ${escapeMarkdownText(json.run.startedAt)}`);
    }
    if (json.run.finishedAt !== undefined) {
        lines.push(`- Run finished: ${escapeMarkdownText(json.run.finishedAt)}`);
    }
    lines.push('');

    lines.push('## Exports', '');
    if (json.exports.length === 0) {
        lines.push('_No CSV export summary for this run._');
    } else {
        lines.push('| Export | Kind | Target | Latest | Range | Samples | File |', '| --- | --- | --- | --- | --- | --- | --- |');
        for (const row of json.exports) {
            const range =
                row.min !== undefined || row.max !== undefined ? `${formatSummaryNumber(row.min)} - ${formatSummaryNumber(row.max)}` : '';
            lines.push(
                `| ${escapeMarkdownTableCell(row.label)} | ${escapeMarkdownTableCell(row.kind)} | ${escapeMarkdownTableCell(
                    row.target ?? ''
                )} | ${escapeMarkdownTableCell(`${formatSummaryNumber(row.latest)}${row.unit !== undefined ? ` ${row.unit}` : ''}`)} | ${escapeMarkdownTableCell(
                    range
                )} | ${row.samples} | ${escapeMarkdownTableCell(row.file ?? '')} |`
            );
        }
    }
    lines.push('');

    lines.push('## Derived series', '');
    if (json.derivedSeries.length === 0) {
        lines.push('_No derived series saved for this run._');
    } else {
        lines.push(
            '| Series | Expression | Unit | Latest | Range | Samples | Alignment | Sources |',
            '| --- | --- | --- | --- | --- | --- | --- | --- |'
        );
        for (const row of json.derivedSeries) {
            const range =
                row.min !== undefined || row.max !== undefined ? `${formatSummaryNumber(row.min)} - ${formatSummaryNumber(row.max)}` : '';
            const sourceText = row.sources
                .map((source) => {
                    const file = source.file ?? source.name;
                    return source.column !== undefined && source.column !== source.name ? `${file} (${source.column})` : file;
                })
                .join(', ');
            lines.push(
                `| ${escapeMarkdownTableCell(row.name)} | ${escapeMarkdownTableCell(row.expression)} | ${escapeMarkdownTableCell(
                    row.unit ?? ''
                )} | ${formatSummaryNumber(row.latest)} | ${escapeMarkdownTableCell(range)} | ${row.samples} | ${escapeMarkdownTableCell(
                    row.alignment ?? ''
                )} | ${escapeMarkdownTableCell(sourceText)} |`
            );
        }
    }
    lines.push('');

    lines.push('## Run comparison', '');
    if (json.comparison === undefined) {
        lines.push('_No second recorded run yet._');
    } else {
        const baseline = json.comparison.baseline;
        const candidate = json.comparison.candidate;
        lines.push(`- Baseline: ${escapeMarkdownText(baseline.label)} (#${baseline.id}, ${escapeMarkdownText(baseline.recordedAt)})`);
        lines.push(`- Candidate: ${escapeMarkdownText(candidate.label)} (#${candidate.id}, ${escapeMarkdownText(candidate.recordedAt)})`);
        if (baseline.finalTime !== undefined || candidate.finalTime !== undefined) {
            lines.push(`- Final time: ${formatSummaryNumber(baseline.finalTime)} s -> ${formatSummaryNumber(candidate.finalTime)} s`);
        }
        if (json.comparison.rows.length > 0) {
            lines.push('', '| Export | Kind | Baseline | Candidate | Delta | Relative |', '| --- | --- | --- | --- | --- | --- |');
            for (const row of json.comparison.rows) {
                const relative =
                    row.missing !== undefined
                        ? `missing in ${row.missing}`
                        : row.relativePercent !== undefined
                          ? `${row.relativePercent.toFixed(2)}%`
                          : 'n/a';
                lines.push(
                    `| ${escapeMarkdownTableCell(row.label)} | ${escapeMarkdownTableCell(row.kind)} | ${escapeMarkdownTableCell(
                        formatSummaryNumber(row.baselineLatest)
                    )} | ${escapeMarkdownTableCell(formatSummaryNumber(row.candidateLatest))} | ${escapeMarkdownTableCell(
                        formatSummaryNumber(row.delta)
                    )} | ${escapeMarkdownTableCell(relative)}${row.exceedsTolerance ? ' (flagged)' : ''} |`
                );
            }
        }
    }
    lines.push('');

    lines.push('## Conservation', '');
    const conservation = json.conservation;
    if (!conservation.available) {
        lines.push('_Not evaluated._');
    } else {
        const status =
            conservation.status === 'checked'
                ? conservation.exceedsTolerance
                    ? 'Checked - WARNING: residual outside tolerance'
                    : conservation.relativeResidual !== undefined
                      ? 'Checked - residual within tolerance'
                      : 'Checked - zero residual (no relative scale)'
                : conservation.status === 'partial'
                  ? 'Partial - not a conservation claim'
                  : 'Unavailable - no matching exports';
        lines.push(`- Status: ${status}`);
        lines.push(`- Formula: ${codeSpan(conservation.formula ?? '')}`);
        lines.push(`- Sign convention: ${escapeMarkdownText(conservation.signConvention ?? '')}`);
        if (conservation.species !== undefined) {
            lines.push(`- Species: ${escapeMarkdownText(conservation.species.name)} (id ${conservation.species.id})`);
        }
        if (conservation.surface !== undefined) {
            lines.push(`- Surface: ${escapeMarkdownText(conservation.surface.name)}`);
        }
        if (conservation.window !== undefined) {
            lines.push(
                `- Window: ${formatSummaryNumber(conservation.window.start)} s to ${formatSummaryNumber(conservation.window.end)} s`
            );
        }
        lines.push(`- Inventory change: ${formatSummaryNumber(conservation.inventoryDelta)} particles`);
        lines.push(`- Cumulative outward flux: ${formatSummaryNumber(conservation.cumulativeSurface)} particles`);
        lines.push(`- Residual: ${formatSummaryNumber(conservation.residual)} particles`);
        lines.push(
            `- Relative residual: ${formatRelative(conservation.relativeResidual, conservation.residual)} (tolerance ${formatSummaryNumber(
                conservation.tolerancePercent
            )}%)`
        );
        lines.push('', '**Missing terms**', '', markdownList(conservation.missingTerms ?? [], 'none'));
        lines.push('', '**Data issues**', '', markdownList(conservation.dataIssues ?? [], 'none'));
        lines.push('', '**Notes**', '', markdownList(conservation.notes ?? [], 'none'));
    }
    lines.push('');

    lines.push('## Artifacts', '');
    if (json.artifacts.length === 0) {
        lines.push('_No artifacts recorded for this run._');
    } else {
        for (const artifact of json.artifacts) {
            lines.push(`- ${escapeMarkdownText(artifact)}`);
        }
        if (json.artifactsOmitted > 0) {
            lines.push(`- _${json.artifactsOmitted} additional artifact(s) omitted._`);
        }
    }
    lines.push('');

    lines.push('## Run log tail', '');
    if (json.log.text.length === 0) {
        lines.push('_No log output captured._');
    } else {
        if (json.log.omittedLines > 0) {
            lines.push(`_${json.log.omittedLines} earlier line(s) omitted; the newest ${json.log.lines} line(s) follow._`, '');
        }
        lines.push(fencedCode(json.log.text, 'text'));
    }
    lines.push('');
    return lines.join('\n');
}

/**
 * Build the portable Markdown and JSON report for one completed run.
 * Absolute paths are reduced to basenames and free text is scrubbed; the
 * interpreter command and environment secrets are never part of the input
 * shape or the output.
 */
export function buildFestimRunReport(input: FestimRunReportInput): FestimRunReport {
    const generatedAt = input.generatedAt ?? new Date().toISOString();
    const artifacts = portableArtifacts(input.artifacts);
    const log = capReportLogTail(input.logTail);
    log.text = redactAbsolutePaths(log.text);
    const environment = environmentJson(input);
    const comparison = comparisonJson(input.comparison);
    const json: FestimRunReportJson = {
        schema: 'nuke-festim-run-report',
        schemaVersion: 1,
        generatedAt: safeText(generatedAt) ?? generatedAt,
        project: {
            name: safeText(input.state.metadata.name) ?? input.state.metadata.name,
            ...(input.state.metadata.description !== undefined ? { description: safeText(input.state.metadata.description) } : {}),
            ...(input.state.metadata.author !== undefined ? { author: safeText(input.state.metadata.author) } : {}),
            created: safeText(input.state.metadata.created) ?? input.state.metadata.created,
            modified: safeText(input.state.metadata.modified) ?? input.state.metadata.modified,
            schemaVersion: safeText(input.state.metadata.version) ?? input.state.metadata.version
        },
        ...(environment !== undefined ? { environment } : {}),
        validation: validationJson(input),
        mesh: meshJson(input.state),
        settings: settingsJson(input.state),
        run: runJson(input),
        exports: exportsJson(input.exports),
        derivedSeries: derivedSeriesJson(input.derivedSeries),
        ...(comparison !== undefined ? { comparison } : {}),
        conservation: conservationJson(input.conservation),
        artifacts: artifacts.files,
        artifactsOmitted: artifacts.omitted,
        log
    };
    return {
        generatedAt,
        markdown: renderMarkdown(input, generatedAt, json),
        json,
        markdownFileName: formatFestimReportFileName(input.state.metadata.name, 'markdown'),
        jsonFileName: formatFestimReportFileName(input.state.metadata.name, 'json')
    };
}
