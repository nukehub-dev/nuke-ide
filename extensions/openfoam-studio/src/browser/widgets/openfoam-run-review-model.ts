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
 * Pure Run Review assembly and saved-run assessments.
 *
 * Nothing in this module reads a file, contacts a backend, or starts a run.
 * The browser passes the data it already loaded from the Case, Run, and
 * Results surfaces; the coordinator owns the side effects behind the returned
 * next action.
 *
 * @module openfoam-studio/browser/widgets
 */

import type {
    OpenFOAMFindingLocation,
    OpenFOAMReviewFinding,
    OpenFOAMReviewScope,
    OpenFOAMReviewStage,
    OpenFOAMRunEvidence
} from '../../common/openfoam-evidence';
import { compareReviewFindings, isBlockingReviewFinding } from '../../common/openfoam-evidence';
import type { OpenFOAMFinding, OpenFOAMFindingSeverity } from '../../common/openfoam-state-schema';
import {
    OPENFOAM_REVIEW_STAGE_LABEL,
    isAttemptRelativePath,
    isReviewStale,
    parseRunEvidence,
    reviewLocationAction,
    stagedReviewFinding,
    type OpenFOAMReviewCounts,
    type OpenFOAMReviewEstimate,
    type OpenFOAMReviewFreshness,
    type OpenFOAMReviewGroup,
    type OpenFOAMReviewNextAction,
    type OpenFOAMReviewProbeAction,
    type OpenFOAMReviewSource,
    type OpenFOAMReviewState,
    type OpenFOAMRunReview
} from '../../common/openfoam-review';
import { runLogEvidence } from './openfoam-log-evidence';

export { parseRunEvidence };
export {
    OPENFOAM_CONVERGENCE_THRESHOLD,
    convergenceCriterion,
    deriveRunAssessments,
    type OpenFOAMConservationEvidence,
    type OpenFOAMFieldAvailability,
    type OpenFOAMRunAssessmentEvidence
} from '../../common/openfoam-review';

/** Project family reviewed before launch. */
export interface OpenFOAMReviewProjectInput {
    kind: 'template' | 'custom' | 'external' | 'draft';
    /** Display name, template id, draft name, or external source. */
    name?: string;
    templateId?: string;
    solver?: string;
    /** Read-only external case source. */
    source?: string;
}

/** Readiness response already scoped to the reviewed action. */
export interface OpenFOAMReviewReadinessInput {
    action: OpenFOAMReviewProbeAction;
    state: 'unchecked' | 'checking' | 'ready' | 'blocked';
    findings: readonly OpenFOAMFinding[];
    runtime?: { pythonCommand?: string; bashrc?: string; openfoamVersion?: string };
    tools?: readonly { name: string; available: boolean }[];
}

/** Retained build response and its owned log evidence. */
export interface OpenFOAMReviewBuildInput {
    success: boolean;
    /** Input revision the build used, when the producer records one. */
    revision?: string;
    /** True when the caller knows the retained build used the current inputs. */
    current?: boolean;
    cells?: number;
    quality?: {
        maxAspectRatio?: number;
        maxNonOrthogonality?: number;
        maxSkewness?: number;
        minCellVolume?: number;
        maxCellVolume?: number;
    };
    /** Retained checkMesh log text. */
    checkMeshLog?: string;
    /** Attempt- or case-relative checkMesh log name. */
    checkMeshLogName?: string;
    /** Owned mesh artifact, relative to the attempt or case. */
    meshArtifact?: string;
    findings?: readonly OpenFOAMFinding[];
}

/** Runtime selections used by the reviewed launch. */
export interface OpenFOAMReviewRuntimeInput {
    pythonCommand?: string;
    bashrc?: string;
    openfoamVersion?: string;
    processes?: number;
    target?: 'local' | 'remote';
    remoteHost?: string;
    remoteMode?: 'ssh' | 'slurm';
    /** Effective logical toolchain or inherited environment named by the resolver. */
    toolchain?: string;
}

/** Time and write controls seen by the review. */
export interface OpenFOAMReviewSettingsInput {
    endTime?: number;
    deltaT?: number;
    writeInterval?: number;
    writeControl?: string;
    adjustTimeStep?: boolean;
    processes?: number;
}

/** Saved-document state for the reviewed inputs. */
export interface OpenFOAMReviewSavedInput {
    projectFile?: string;
    dirty?: boolean;
    /** Current document revision recorded by the state manager. */
    revision?: string;
}

/** Optional live solver snapshot folded from the stream reducer. */
export interface OpenFOAMReviewStreamInput {
    running?: boolean;
    jobId?: string;
    logLines?: readonly string[];
    logText?: string;
}

/** Everything the review may read. Every field is optional except the project. */
export interface OpenFOAMRunReviewInputs {
    project: OpenFOAMReviewProjectInput;
    validation?: readonly OpenFOAMFinding[];
    readiness?: OpenFOAMReviewReadinessInput;
    build?: OpenFOAMReviewBuildInput;
    runtime?: OpenFOAMReviewRuntimeInput;
    settings?: OpenFOAMReviewSettingsInput;
    saved?: OpenFOAMReviewSavedInput;
    stream?: OpenFOAMReviewStreamInput;
}

/** Revisions and scope requested by the caller. */
export interface OpenFOAMReviewRequest {
    inputRevision: string;
    runtimeRevision: string;
    currentInputRevision?: string;
    currentRuntimeRevision?: string;
    /** Launch target being reviewed. Defaults to the runtime target or local. */
    action?: 'local' | 'remote';
    /** Retained solver log for a solver-stage finding. */
    solverLog?: { name: string; text: string };
}

interface FindingContext {
    scope: OpenFOAMReviewScope;
    source: string;
    forceStage?: OpenFOAMReviewStage;
    meshArtifact?: string;
}

const SETUP_CODES = new Set([
    'openfoam.invalid-solver',
    'openfoam.missing-custom-solver',
    'openfoam.missing-template',
    'openfoam.invalid-template',
    'openfoam.missing-state',
    'openfoam.missing-metadata-name',
    'openfoam.invalid-results-preferences',
    'openfoam.invalid-sampling',
    'openfoam.missing-nuclear-data',
    'openfoam.invalid-nuclear-data',
    'openfoam.duplicate-nuclear-zone'
]);

const RUNTIME_CODES = new Set([
    'openfoam.action-tool-unavailable',
    'openfoam.missing-python',
    'openfoam.invalid-bashrc',
    'openfoam.missing-service'
]);

const MESH_TOKENS = /(mesh|checkmesh|patches?|boundary|geometry|gmsh|\bcells?\b|polyMesh|heating)/i;
const SOLVER_TOKENS =
    /(solver|residual|converg|scheme|fvsolution|fvschemes|divergence|courant|\blog\b|run-|time-step|delta-t|\bwrite|process)/i;
const RUNTIME_TOKENS =
    /(python|runtime|environment|tool|executable|mpi|mpirun|decompose|reconstruct|ssh|slash|slurm|bashrc|pyvista|vtk|scipy|gmsh python)/i;
const ARTIFACT_EXTENSION = /\.(?:log|foam|msh|vtk|vtu|vtkhdf|xdmf|csv|json|h5|hdf5)$/i;
const PYTHON_TOOL = /(python|gmsh|scipy|pyvista|vtk)/i;
const MPI_TOOL = /(mpi|mpirun|decomposePar|reconstructPar)/i;
const OPENFOAM_TOOL = /(checkMesh|blockMesh|gmshToFoam|splitMeshRegions|icoFoam|buoyantPimpleFoam|chtMultiRegionFoam)/i;

function positive(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function firstText(...values: Array<string | undefined>): string | undefined {
    return values.find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim();
}

function stageLabel(stage: OpenFOAMReviewStage): string {
    return OPENFOAM_REVIEW_STAGE_LABEL[stage];
}

/** Normalize a producer finding into the review stage taxonomy. */
export function reviewStageFor(
    code: string,
    path: string | undefined,
    message: string,
    forceStage?: OpenFOAMReviewStage
): OpenFOAMReviewStage {
    if (forceStage !== undefined) {
        return forceStage;
    }
    if (SETUP_CODES.has(code)) {
        return 'setup';
    }
    if (RUNTIME_CODES.has(code)) {
        return 'runtime';
    }
    const pathText = path ?? '';
    if (/^(?:solver|templateId|metadata|thermal|viscosity|initialVelocity|inletVelocity|initialPressure|outletPressure)/.test(pathText)) {
        return 'setup';
    }
    if (/^(?:run|endTime|deltaT|writeInterval|processes)/.test(pathText)) {
        return 'solver';
    }
    if (/^(?:mesh|patches|boundaryConditions|heating|solidLayer)/.test(pathText)) {
        return 'mesh';
    }
    const text = `${code} ${pathText} ${message}`;
    if (MESH_TOKENS.test(text)) {
        return 'mesh';
    }
    if (SOLVER_TOKENS.test(text)) {
        return 'solver';
    }
    if (RUNTIME_TOKENS.test(text)) {
        return 'runtime';
    }
    return 'setup';
}

function artifactRole(path: string): 'mesh' | 'field' | 'log' | 'evidence' {
    if (/^(?:log\.|.*\.log$)/i.test(path)) {
        return 'log';
    }
    if (/\.(?:msh|foam)$/i.test(path)) {
        return 'mesh';
    }
    if (/\.json$/i.test(path)) {
        return 'evidence';
    }
    return 'field';
}

function artifactLocation(path: string | undefined): OpenFOAMFindingLocation | undefined {
    return path !== undefined && isAttemptRelativePath(path) && (ARTIFACT_EXTENSION.test(path) || /^log\./i.test(path))
        ? { kind: 'artifact', path, role: artifactRole(path) }
        : undefined;
}

function casePathLocation(path: string | undefined): OpenFOAMFindingLocation | undefined {
    if (path === undefined || path.length === 0) {
        return undefined;
    }
    if (isAttemptRelativePath(path) && (ARTIFACT_EXTENSION.test(path) || /^log\./i.test(path))) {
        return artifactLocation(path);
    }
    const patch = /^patches\.([A-Za-z][A-Za-z0-9_.-]*)$/.exec(path);
    if (patch) {
        return { kind: 'patch', patch: patch[1] };
    }
    if (/^[A-Za-z0-9_.-]+$/.test(path)) {
        return { kind: 'case-field', path };
    }
    return undefined;
}

function normalizeFinding(finding: OpenFOAMFinding, context: FindingContext): OpenFOAMReviewFinding {
    const stage = reviewStageFor(finding.code, finding.path, finding.message, context.forceStage);
    const toolCode = RUNTIME_CODES.has(finding.code);
    const fieldPath = finding.code === 'openfoam.missing-custom-solver' ? 'solver' : finding.path;
    const location = toolCode
        ? undefined
        : (casePathLocation(fieldPath) ??
          (stage === 'mesh' && context.meshArtifact !== undefined && isAttemptRelativePath(context.meshArtifact)
              ? { kind: 'artifact', path: context.meshArtifact, role: 'mesh' as const }
              : undefined));
    const normalized = stagedReviewFinding(finding, stage, context.scope, location);
    return { ...normalized, source: context.source };
}

function logFinding(
    text: string | undefined,
    logName: string | undefined,
    context: Pick<FindingContext, 'scope' | 'source'>,
    severity: OpenFOAMFindingSeverity,
    stage: 'mesh' | 'solver'
): OpenFOAMReviewFinding | undefined {
    const evidence = runLogEvidence(text);
    if (evidence === undefined) {
        return undefined;
    }
    const location: OpenFOAMFindingLocation | undefined =
        logName !== undefined && isAttemptRelativePath(logName) ? { kind: 'log', log: logName, line: evidence.line } : undefined;
    return {
        severity,
        code: evidence.code,
        stage,
        scope: context.scope,
        message: evidence.message,
        source: context.source,
        evidence: evidence.detail.slice(0, 1200),
        ...(location === undefined ? {} : { location })
    };
}

function deduplicateFindings(findings: readonly OpenFOAMReviewFinding[]): OpenFOAMReviewFinding[] {
    const seen = new Set<string>();
    const result: OpenFOAMReviewFinding[] = [];
    for (const finding of findings) {
        const key = `${finding.stage}|${finding.code}|${finding.message}|${finding.location ? JSON.stringify(finding.location) : ''}`;
        if (!seen.has(key)) {
            seen.add(key);
            result.push(finding);
        }
    }
    return result.sort(compareReviewFindings);
}

function countFindings(findings: readonly OpenFOAMReviewFinding[]): OpenFOAMReviewCounts {
    return findings.reduce<OpenFOAMReviewCounts>(
        (counts, finding) => ({
            ...counts,
            [finding.severity]: counts[finding.severity] + 1
        }),
        { error: 0, warning: 0, info: 0 }
    );
}

function groupFindings(findings: readonly OpenFOAMReviewFinding[]): OpenFOAMReviewGroup[] {
    const stages: readonly OpenFOAMReviewStage[] = ['setup', 'runtime', 'mesh', 'solver'];
    return stages
        .map((stage) => ({
            stage,
            label: stageLabel(stage),
            findings: findings.filter((finding) => finding.stage === stage)
        }))
        .filter((group) => group.findings.length > 0);
}

function buildMatches(state: OpenFOAMReviewState): boolean {
    return state === 'built-matching';
}

function cellEstimate(
    state: OpenFOAMReviewState,
    build: OpenFOAMReviewBuildInput | undefined,
    buildCurrent: boolean
): OpenFOAMReviewEstimate {
    if (build === undefined) {
        return { state: 'unavailable', reason: 'Build the case to read its cell count.' };
    }
    if (!build.success) {
        return { state: 'unavailable', reason: 'The retained build did not complete.' };
    }
    if (!buildMatches(state) && !buildCurrent) {
        return { state: 'unavailable', reason: 'The retained build belongs to earlier inputs.' };
    }
    if (!positive(build.cells)) {
        return { state: 'unavailable', reason: 'The retained build did not report a cell count.' };
    }
    return {
        state: 'available',
        value: Math.floor(build.cells),
        unit: 'cells',
        detail: 'From retained build'
    };
}

function writeEstimate(settings: OpenFOAMReviewSettingsInput | undefined): OpenFOAMReviewEstimate {
    if (settings === undefined || !positive(settings.endTime) || !positive(settings.writeInterval)) {
        return { state: 'unavailable', reason: 'Enter a positive end time and write interval.' };
    }
    const control = settings.writeControl?.trim();
    if (control !== undefined && control.length > 0 && !/^(?:adjustableRunTime|runTime|writeTime)$/i.test(control)) {
        return {
            state: 'unavailable',
            reason:
                control.toLowerCase() === 'timestep'
                    ? 'The write interval counts time steps, so it is not a fixed write cadence.'
                    : `The write control “${control}” is not a fixed time cadence.`
        };
    }
    if (settings.adjustTimeStep === true) {
        return { state: 'unavailable', reason: 'Adaptive time stepping changes the write schedule.' };
    }
    if (!positive(settings.deltaT)) {
        return { state: 'unavailable', reason: 'A fixed time step is required to estimate writes.' };
    }
    const writes = Math.floor(settings.endTime / settings.writeInterval);
    return {
        state: 'available',
        value: writes,
        unit: 'writes',
        detail: writes === 0 ? 'No write interval boundary is reached before the end time.' : 'Fixed write cadence'
    };
}

function meshSummary(
    caseKind: OpenFOAMReviewProjectInput['kind'],
    state: OpenFOAMReviewState,
    build: OpenFOAMReviewBuildInput | undefined,
    buildCurrent: boolean,
    hasMeshError: boolean
): {
    ready: boolean;
    label: string;
    detail?: string;
} {
    if (caseKind === 'external') {
        return { ready: false, label: 'External case reference' };
    }
    if (build !== undefined && !build.success) {
        return { ready: false, label: 'Build failed', detail: 'Fix the build findings before running.' };
    }
    if (state === 'unsaved-draft') {
        return {
            ready: false,
            label: buildCurrent ? 'Built from this draft' : 'Draft not built',
            detail: buildCurrent ? undefined : 'Build writes the mesh and runs checkMesh.'
        };
    }
    if (state === 'stale-build') {
        return { ready: false, label: 'Build does not match the current inputs' };
    }
    if (state === 'unchecked' || build === undefined) {
        return { ready: false, label: 'Build not checked' };
    }
    if (hasMeshError) {
        return { ready: false, label: 'Built mesh has issues', detail: 'Review the mesh findings before running.' };
    }
    const detail: string[] = [];
    if (positive(build.cells)) {
        detail.push(`${Math.floor(build.cells)} cells`);
    }
    if (positive(build.quality?.maxNonOrthogonality)) {
        detail.push(`max non-orthogonality ${build.quality.maxNonOrthogonality}`);
    }
    if (positive(build.quality?.maxSkewness)) {
        detail.push(`max skewness ${build.quality.maxSkewness}`);
    }
    return {
        ready: true,
        label: 'Mesh built',
        ...(detail.length === 0 ? {} : { detail: detail.join(' · ') })
    };
}

function targetSummary(inputs: OpenFOAMRunReviewInputs, request: OpenFOAMReviewRequest): { kind: 'local' | 'remote'; label: string } {
    const kind = request.action ?? inputs.runtime?.target ?? 'local';
    if (kind === 'local') {
        return { kind, label: 'Local' };
    }
    const host = inputs.runtime?.remoteHost?.trim();
    return { kind, label: host !== undefined && host.length > 0 ? `Remote · ${host}` : 'Remote' };
}

function solverLabel(project: OpenFOAMReviewProjectInput): string {
    return firstText(project.solver, project.templateId, project.name) ?? 'Not selected';
}

function subjectLabel(project: OpenFOAMReviewProjectInput): string {
    const name = firstText(project.name, project.templateId);
    if (name !== undefined) {
        return name;
    }
    switch (project.kind) {
        case 'custom':
            return 'Custom case';
        case 'draft':
            return 'Unsaved draft';
        case 'external':
            return firstText(project.source) ?? 'External case';
        case 'template':
            return 'Guided template';
    }
}

function actionForBlocker(
    blocker: OpenFOAMReviewFinding,
    request: OpenFOAMReviewRequest,
    readiness: OpenFOAMReviewReadinessInput | undefined
): OpenFOAMReviewNextAction {
    const fieldPath = blocker.location?.kind === 'case-field' ? blocker.location.path : undefined;
    if (blocker.code === 'openfoam.action-tool-unavailable') {
        const tool = firstText(fieldPath, blocker.message) ?? '';
        if (PYTHON_TOOL.test(tool)) {
            return { kind: 'choose-python', label: 'Choose Python environment' };
        }
        if (MPI_TOOL.test(tool) || OPENFOAM_TOOL.test(tool)) {
            return { kind: 'review-source', label: 'Review OpenFOAM source' };
        }
        if (/^ssh$/i.test(tool)) {
            return request.action === 'remote' || readiness?.action === 'remote'
                ? { kind: 'test-connection', label: 'Test connection' }
                : { kind: 'check-again', label: 'Check again' };
        }
        return { kind: 'review-source', label: 'Review OpenFOAM source' };
    }
    if (blocker.code === 'openfoam.missing-python') {
        return { kind: 'choose-python', label: 'Choose Python environment' };
    }
    if (blocker.code === 'openfoam.invalid-bashrc' || blocker.code === 'openfoam.missing-service') {
        return { kind: 'review-source', label: 'Review OpenFOAM source' };
    }
    if (request.action === 'remote' || readiness?.action === 'remote') {
        if (/(?:remote profile|configure.*(?:ssh|host)|host.*(?:required|invalid)|partition)/i.test(`${blocker.code} ${blocker.message}`)) {
            return { kind: 'edit-remote-profile', label: 'Edit remote profile' };
        }
        if (/(?:ssh|remote|connection)/i.test(blocker.code)) {
            return { kind: 'test-connection', label: 'Test connection' };
        }
    }
    if (blocker.location !== undefined) {
        return reviewLocationAction(blocker.location);
    }
    if (blocker.stage === 'runtime') {
        return { kind: 'review-source', label: 'Review OpenFOAM source' };
    }
    return { kind: 'check-again', label: 'Check again' };
}

function nextAction(
    reviewState: OpenFOAMReviewState,
    blockers: readonly OpenFOAMReviewFinding[],
    inputs: OpenFOAMRunReviewInputs,
    request: OpenFOAMReviewRequest,
    superseded: boolean
): OpenFOAMReviewNextAction {
    if (superseded) {
        return { kind: 'check-again', label: 'Check again' };
    }
    if (inputs.project.kind === 'external') {
        return { kind: 'none' };
    }
    if (blockers.length > 0) {
        return actionForBlocker(blockers[0], request, inputs.readiness);
    }
    const readiness = inputs.readiness;
    if (readiness?.state === 'checking') {
        return { kind: 'none' };
    }
    if (readiness?.state === 'unchecked') {
        return { kind: 'check-again', label: 'Check again' };
    }
    if (readiness?.state === 'blocked') {
        return { kind: 'check-again', label: 'Check again' };
    }
    if (reviewState === 'stale-build') {
        return { kind: 'run', label: 'Rebuild and run' };
    }
    return {
        kind: 'run',
        label: inputs.runtime?.target === 'remote' || request.action === 'remote' ? 'Run remotely' : 'Run case'
    };
}

function summaryHeadline(
    state: OpenFOAMReviewState,
    blockers: readonly OpenFOAMReviewFinding[],
    inputs: OpenFOAMRunReviewInputs,
    superseded: boolean
): { headline: string; detail?: string } {
    if (superseded) {
        return {
            headline: 'Review superseded',
            detail: 'The case or runtime changed after this review. Check again before running.'
        };
    }
    if (inputs.project.kind === 'external') {
        return {
            headline: 'Read-only case reference',
            detail: 'Open the referenced case in Results to inspect its fields and logs.'
        };
    }
    if (blockers.length > 0) {
        const count = blockers.length;
        return {
            headline: `${count} ${count === 1 ? 'issue blocks' : 'issues block'} this run`,
            detail: blockers[0].message
        };
    }
    if (inputs.readiness?.state === 'checking') {
        return { headline: 'Checking runtime…', detail: 'The selected runtime is being checked.' };
    }
    if (state === 'unsaved-draft') {
        return { headline: 'Unsaved draft', detail: 'The Run action saves this draft before it launches.' };
    }
    if (state === 'stale-build') {
        return {
            headline: 'Ready to rebuild',
            detail: 'The retained build belongs to earlier inputs. Run rebuilds the case before solving.'
        };
    }
    if (inputs.readiness?.state === 'unchecked') {
        return { headline: 'Runtime unchecked', detail: 'Check the selected runtime before launching.' };
    }
    return { headline: 'Ready to run', detail: 'No blocking issues were found for the reviewed inputs.' };
}

function reviewSources(inputs: OpenFOAMRunReviewInputs, request: OpenFOAMReviewRequest): OpenFOAMReviewSource[] {
    const sources: OpenFOAMReviewSource[] = [{ kind: 'validation', label: 'Case validation' }];
    if (inputs.readiness !== undefined && inputs.readiness.state !== 'unchecked') {
        sources.push({
            kind: 'readiness',
            label: `Runtime check (${inputs.readiness.action})`,
            action: inputs.readiness.action
        });
    }
    if (inputs.build !== undefined) {
        sources.push({
            kind: 'build',
            label: 'Build and checkMesh',
            ...(inputs.build.revision === undefined ? {} : { buildId: inputs.build.revision })
        });
    }
    const runtime = inputs.runtime;
    if (runtime !== undefined) {
        sources.push({
            kind: 'runtime',
            label: 'Runtime selection',
            ...(runtime.pythonCommand === undefined ? {} : { pythonCommand: runtime.pythonCommand }),
            ...(runtime.bashrc === undefined ? {} : { bashrc: runtime.bashrc }),
            ...(runtime.remoteHost === undefined ? {} : { remoteHost: runtime.remoteHost })
        });
    }
    if (inputs.stream?.running === true || (inputs.stream?.logLines?.length ?? 0) > 0) {
        sources.push({
            kind: 'live-stream',
            label: 'Live solver stream',
            ...(inputs.stream?.jobId === undefined ? {} : { jobId: inputs.stream.jobId })
        });
    }
    if (request.solverLog !== undefined) {
        sources.push({ kind: 'run', label: request.solverLog.name });
    }
    return sources;
}

/**
 * Assemble a read-only launch review from already-loaded data.
 *
 * The returned review contains at most one primary action. A review never
 * launches, saves, probes, or writes anything.
 */
export function assembleRunReview(inputs: OpenFOAMRunReviewInputs, request: OpenFOAMReviewRequest): OpenFOAMRunReview {
    const saved = inputs.saved ?? {};
    const build = inputs.build;
    const hasBuild = build !== undefined;
    const buildCurrent =
        hasBuild && build.success && (build.current === true || (build.revision !== undefined && build.revision === request.inputRevision));
    let state: OpenFOAMReviewState;
    if (inputs.project.kind === 'external') {
        state = 'unchecked';
    } else if (saved.projectFile === undefined) {
        state = 'unsaved-draft';
    } else if (!hasBuild || !build.success) {
        state = 'unchecked';
    } else if (buildCurrent) {
        state = 'built-matching';
    } else {
        state = 'stale-build';
    }

    const findings: OpenFOAMReviewFinding[] = [];
    for (const finding of inputs.validation ?? []) {
        findings.push(normalizeFinding(finding, { scope: 'draft', source: 'Case validation' }));
    }
    const readiness = inputs.readiness;
    if (readiness !== undefined) {
        const source = `Runtime check (${readiness.action})`;
        for (const finding of readiness.findings) {
            findings.push(normalizeFinding(finding, { scope: 'draft', source }));
        }
    }
    if (build !== undefined) {
        for (const finding of build.findings ?? []) {
            findings.push(
                normalizeFinding(finding, {
                    scope: 'draft',
                    source: 'Build and checkMesh',
                    meshArtifact: build.meshArtifact
                })
            );
        }
        const logName = firstText(build.checkMeshLogName) ?? 'log.checkMesh';
        const alreadyReported = (build.findings ?? []).some((finding) =>
            /(?:checkmesh|mesh check|failed.*mesh)/i.test(`${finding.code} ${finding.message}`)
        );
        if (!alreadyReported) {
            const evidence = logFinding(
                build.checkMeshLog,
                logName,
                { scope: 'draft', source: 'checkMesh log' },
                build.success ? 'warning' : 'error',
                'mesh'
            );
            if (evidence !== undefined) {
                findings.push(evidence);
            }
        }
    }
    const solverLog =
        request.solverLog ??
        (inputs.stream === undefined
            ? undefined
            : {
                  name: undefined,
                  text: inputs.stream.logText ?? (inputs.stream.logLines ?? []).join('\n')
              });
    if (solverLog !== undefined) {
        const evidence = logFinding(
            solverLog.text,
            solverLog.name,
            { scope: 'attempt', source: solverLog.name ?? 'Live solver stream' },
            'error',
            'solver'
        );
        if (evidence !== undefined) {
            findings.push(evidence);
        }
    }
    const ordered = deduplicateFindings(findings);
    const blockers = ordered.filter(isBlockingReviewFinding);
    const counts = countFindings(ordered);
    const meshError = ordered.some((finding) => finding.stage === 'mesh' && finding.severity === 'error');
    const target = targetSummary(inputs, request);
    const ranks = positive(inputs.runtime?.processes)
        ? Math.floor(inputs.runtime!.processes!)
        : positive(inputs.settings?.processes)
          ? Math.floor(inputs.settings!.processes!)
          : 1;
    const freshness: OpenFOAMReviewFreshness = {
        reviewedInputRevision: request.inputRevision,
        reviewedRuntimeRevision: request.runtimeRevision,
        currentInputRevision: request.currentInputRevision ?? request.inputRevision,
        currentRuntimeRevision: request.currentRuntimeRevision ?? request.runtimeRevision
    };
    const superseded = isReviewStale(
        { freshness },
        {
            inputRevision: freshness.currentInputRevision,
            runtimeRevision: freshness.currentRuntimeRevision
        }
    );
    const headline = summaryHeadline(state, blockers, inputs, superseded);
    const dirty = saved.dirty === true && state !== 'unsaved-draft';
    const detail = headline.detail === undefined || !dirty ? headline.detail : `${headline.detail} Unsaved edits are included.`;
    return {
        state,
        superseded,
        summary: {
            headline: headline.headline,
            ...(detail === undefined ? {} : { detail }),
            subject: subjectLabel(inputs.project),
            caseKind: inputs.project.kind,
            solver: solverLabel(inputs.project),
            target,
            ranks,
            ...(inputs.runtime?.toolchain === undefined ? {} : { toolchain: inputs.runtime.toolchain }),
            mesh: meshSummary(inputs.project.kind, state, build, buildCurrent, meshError),
            time: {
                unit: 's',
                ...(inputs.settings?.endTime === undefined ? {} : { endTime: inputs.settings.endTime }),
                ...(inputs.settings?.deltaT === undefined ? {} : { deltaT: inputs.settings.deltaT }),
                ...(inputs.settings?.writeInterval === undefined ? {} : { writeInterval: inputs.settings.writeInterval }),
                ...(inputs.settings?.writeControl === undefined ? {} : { writeControl: inputs.settings.writeControl }),
                ...(inputs.settings?.adjustTimeStep === undefined ? {} : { adjustTimeStep: inputs.settings.adjustTimeStep })
            },
            counts
        },
        groups: groupFindings(ordered),
        blockers,
        nextAction: nextAction(state, blockers, inputs, request, superseded),
        estimates: {
            cells: cellEstimate(state, build, buildCurrent),
            writes: writeEstimate(inputs.settings)
        },
        freshness,
        sources: reviewSources(inputs, request)
    };
}

/** Parse unknown JSON into the optional attempt evidence envelope. */
export function parseAttemptEvidence(value: unknown): OpenFOAMRunEvidence | undefined {
    return parseRunEvidence(value);
}
