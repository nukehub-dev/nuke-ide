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
 * OpenFOAM Studio backend service.
 *
 * Spawns `python/ffn_service.py` in the active nuke-core Python environment
 * and parses its single stdout JSON result. Progress and diagnostics are the
 * service's stderr stream.
 *
 * @module openfoam-studio/node
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { resolvePythonScript } from 'nuke-core/lib/node/utils/script-resolver';
import { NukeCoreBackendService, NukeCoreBackendServiceInterface } from 'nuke-core/lib/common';
import type { ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
    BuildFfnCaseRequest,
    BuildFfnCaseResult,
    FfnEnvironmentStatus,
    FfnFinding,
    FfnOpenMcApplyResult,
    FfnOpenMcHandoffRequest,
    FfnOpenMcPreviewResult,
    FfnOpenMcRange,
    FfnOpenMcZoneSummary,
    FfnProbeRequest,
    FfnResidual,
    FfnSolverDescriptor,
    FfnTemplateDescriptor,
    ListFfnSolversResult,
    ListFfnTutorialsResult,
    OpenFOAMStudioBackendService,
    RunFfnCaseRequest,
    RunFfnCaseResult,
    SummarizeFfnResultsRequest,
    SummarizeFfnResultsResult
} from '../common/openfoam-studio-protocol';
import type { OpenFOAMCaseState } from '../common/openfoam-state-schema';

/** Maximum characters of captured stdout/stderr kept in memory. */
export const MAX_CAPTURED_OUTPUT_CHARS = 1024 * 1024;

type AnyRecord = Record<string, unknown>;

interface RunningJob {
    child: ChildProcess;
    cancelled: boolean;
    timedOut: boolean;
    timer?: NodeJS.Timeout;
}

/** Append a chunk while keeping only the trailing capture window. */
export function appendOutputTail(buffer: string, chunk: string): string {
    const combined = buffer + chunk;
    return combined.length > MAX_CAPTURED_OUTPUT_CHARS ? combined.slice(combined.length - MAX_CAPTURED_OUTPUT_CHARS) : combined;
}

/**
 * Build the argument list for `python/ffn_service.py --request`.
 *
 * The request payload travels through a temp JSON file; only the path is an
 * argv entry.
 */
export function buildFfnArgs(scriptPath: string, requestPath: string): string[] {
    return [scriptPath, '--request', requestPath];
}

/** True for a plain record. */
function isRecord(value: unknown): value is AnyRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Normalize a string array. */
function stringArray(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

/** Normalize a finite number. */
function finiteNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Normalize one finding. */
function toFinding(value: unknown): FfnFinding | undefined {
    if (!isRecord(value) || typeof value.code !== 'string' || typeof value.message !== 'string') {
        return undefined;
    }
    const severity: FfnFinding['severity'] = value.severity === 'warning' || value.severity === 'info' ? value.severity : 'error';
    return {
        severity,
        code: value.code,
        message: value.message,
        ...(typeof value.suggestion === 'string' ? { suggestion: value.suggestion } : {}),
        ...(typeof value.path === 'string' ? { path: value.path } : {})
    };
}

/** Normalize a finding list. */
export function toFindings(value: unknown): FfnFinding[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.map(toFinding).filter((finding): finding is FfnFinding => finding !== undefined);
}

/** Normalize the environment probe result. */
export function toFfnEnvironmentStatus(raw: unknown): FfnEnvironmentStatus {
    const record = isRecord(raw) ? raw : {};
    return {
        success: record.success === true,
        ready: record.ready === true,
        ...(typeof record.pythonCommand === 'string' ? { pythonCommand: record.pythonCommand } : {}),
        ffnAvailable: record.ffnAvailable === true,
        ...(typeof record.ffnVersion === 'string' ? { ffnVersion: record.ffnVersion } : {}),
        openfoamAvailable: record.openfoamAvailable === true,
        ...(typeof record.openfoamVersion === 'string' ? { openfoamVersion: record.openfoamVersion } : {}),
        ...(typeof record.openfoamFlavour === 'string' ? { openfoamFlavour: record.openfoamFlavour } : {}),
        solverAvailable: record.solverAvailable === true,
        ...(typeof record.foamlibAvailable === 'boolean' ? { foamlibAvailable: record.foamlibAvailable } : {}),
        ...(typeof record.foamlibVersion === 'string' ? { foamlibVersion: record.foamlibVersion } : {}),
        mpiAvailable: record.mpiAvailable === true,
        missing: stringArray(record.missing),
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize a case build result. */
export function toFfnBuildResult(raw: unknown): BuildFfnCaseResult {
    const record = isRecord(raw) ? raw : {};
    const state = isRecord(record.state) ? (record.state as unknown as OpenFOAMCaseState) : undefined;
    return {
        success: record.success === true,
        ...(state === undefined ? {} : { state }),
        ...(typeof record.projectFile === 'string' ? { projectFile: record.projectFile } : {}),
        ...(typeof record.caseDirectory === 'string' ? { caseDirectory: record.caseDirectory } : {}),
        files: stringArray(record.files),
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize a solver run result. */
export function toFfnRunResult(raw: unknown): RunFfnCaseResult {
    const record = isRecord(raw) ? raw : {};
    const keff = finiteNumber(record.keff);
    const power = finiteNumber(record.power);
    return {
        success: record.success === true,
        ...(keff === undefined ? {} : { keff }),
        ...(power === undefined ? {} : { power }),
        ...(typeof record.logFile === 'string' ? { logFile: record.logFile } : {}),
        logTail: typeof record.logTail === 'string' ? record.logTail : '',
        artifacts: stringArray(record.artifacts),
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize a results summary. */
export function toFfnSummaryResult(raw: unknown): SummarizeFfnResultsResult {
    const record = isRecord(raw) ? raw : {};
    const keff = finiteNumber(record.keff);
    const power = finiteNumber(record.power);
    const residuals: FfnResidual[] = [];
    if (Array.isArray(record.residuals)) {
        for (const entry of record.residuals) {
            if (isRecord(entry) && typeof entry.label === 'string') {
                const value = finiteNumber(entry.value);
                if (value !== undefined) {
                    residuals.push({ label: entry.label, value });
                }
            }
        }
    }
    return {
        success: record.success === true,
        ...(keff === undefined ? {} : { keff }),
        ...(power === undefined ? {} : { power }),
        ...(residuals.length === 0 ? {} : { residuals }),
        artifacts: stringArray(record.artifacts),
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize one solver descriptor. */
function toSolverDescriptor(value: unknown): FfnSolverDescriptor | undefined {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.label !== 'string') {
        return undefined;
    }
    const kind = value.kind;
    if (kind !== 'neutronics' && kind !== 'thermalHydraulics' && kind !== 'fuelPerformance') {
        return undefined;
    }
    return {
        id: value.id,
        label: value.label,
        kind,
        description: typeof value.description === 'string' ? value.description : '',
        available: value.available === true
    };
}

/** Normalize the solver catalog result. */
export function toFfnSolverCatalogResult(raw: unknown): ListFfnSolversResult {
    const record = isRecord(raw) ? raw : {};
    const solvers = Array.isArray(record.solvers)
        ? record.solvers.map(toSolverDescriptor).filter((solver): solver is FfnSolverDescriptor => solver !== undefined)
        : [];
    return {
        success: record.success === true,
        solvers,
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize one template descriptor. */
function toTemplateDescriptor(value: unknown): FfnTemplateDescriptor | undefined {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') {
        return undefined;
    }
    const kind = value.kind;
    if (kind !== 'guided' && kind !== 'reactor' && kind !== 'fuel') {
        return undefined;
    }
    return {
        id: value.id,
        name: value.name,
        kind,
        description: typeof value.description === 'string' ? value.description : '',
        buildable: value.buildable === true,
        solver: typeof value.solver === 'string' ? value.solver : '',
        ...(typeof value.reference === 'string' ? { reference: value.reference } : {})
    };
}

/** Normalize the template catalog result. */
export function toFfnTemplateCatalogResult(raw: unknown): ListFfnTutorialsResult {
    const record = isRecord(raw) ? raw : {};
    const templates = Array.isArray(record.templates)
        ? record.templates.map(toTemplateDescriptor).filter((template): template is FfnTemplateDescriptor => template !== undefined)
        : [];
    return {
        success: record.success === true,
        templates,
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize a finite-number array. */
function finiteNumberArray(value: unknown): number[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const numbers = value.filter((entry): entry is number => typeof entry === 'number' && Number.isFinite(entry));
    return numbers.length === value.length ? numbers : undefined;
}

/** Normalize one min/max/mean range. */
function toOpenMcRange(value: unknown): FfnOpenMcRange | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    const min = finiteNumber(value.min);
    const max = finiteNumber(value.max);
    const mean = finiteNumber(value.mean);
    return min === undefined || max === undefined || mean === undefined ? undefined : { min, max, mean };
}

/** Normalize one converted-zone summary. */
function toOpenMcZoneSummary(value: unknown): FfnOpenMcZoneSummary | undefined {
    if (!isRecord(value) || typeof value.zone !== 'string' || value.zone.trim().length === 0) {
        return undefined;
    }
    const fuelFraction = finiteNumber(value.fuelFraction);
    const energyGroups = finiteNumber(value.energyGroups);
    const precGroups = finiteNumber(value.precGroups);
    if (fuelFraction === undefined || energyGroups === undefined || precGroups === undefined) {
        return undefined;
    }
    const removalXS = toOpenMcRange(value.removalXS);
    const nuFissionXS = toOpenMcRange(value.nuFissionXS);
    const diffusionCoefficient = toOpenMcRange(value.diffusionCoefficient);
    return {
        zone: value.zone,
        fuelFraction,
        energyGroups,
        precGroups,
        ...(removalXS === undefined ? {} : { removalXS }),
        ...(nuFissionXS === undefined ? {} : { nuFissionXS }),
        ...(diffusionCoefficient === undefined ? {} : { diffusionCoefficient })
    };
}

/** Normalize zone summaries in order, dropping malformed entries. */
function toOpenMcZoneSummaries(value: unknown): FfnOpenMcZoneSummary[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.map(toOpenMcZoneSummary).filter((zone): zone is FfnOpenMcZoneSummary => zone !== undefined);
}

/** Normalize the handoff preview result. */
export function toFfnOpenMcPreviewResult(raw: unknown): FfnOpenMcPreviewResult {
    const record = isRecord(raw) ? raw : {};
    const energyGroups = finiteNumberArray(record.energyGroups);
    const precGroups = finiteNumberArray(record.precGroups);
    return {
        success: record.success === true,
        ...(typeof record.stateName === 'string' ? { stateName: record.stateName } : {}),
        ...(energyGroups === undefined ? {} : { energyGroups }),
        ...(precGroups === undefined ? {} : { precGroups }),
        zones: toOpenMcZoneSummaries(record.zones),
        findings: toFindings(record.findings),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Normalize the handoff apply result. */
export function toFfnOpenMcApplyResult(raw: unknown): FfnOpenMcApplyResult {
    const record = isRecord(raw) ? raw : {};
    const state = isRecord(record.state) ? (record.state as unknown as OpenFOAMCaseState) : undefined;
    return {
        success: record.success === true,
        ...(state === undefined ? {} : { state }),
        ...(typeof record.projectFile === 'string' ? { projectFile: record.projectFile } : {}),
        ...(typeof record.patchedProjectFile === 'string' ? { patchedProjectFile: record.patchedProjectFile } : {}),
        zones: toOpenMcZoneSummaries(record.zones),
        findings: toFindings(record.findings),
        changedPaths: stringArray(record.changedPaths),
        ...(typeof record.error === 'string' ? { error: record.error } : {})
    };
}

/** Environment status for a missing script or interpreter. */
function environmentFailure(error: string, code: string): FfnEnvironmentStatus {
    return {
        success: false,
        ready: false,
        ffnAvailable: false,
        openfoamAvailable: false,
        solverAvailable: false,
        mpiAvailable: false,
        missing: [code === 'openfoam.missing-python' ? 'Python interpreter' : 'OpenFOAM bridge'],
        findings: [{ severity: 'error', code, message: error }],
        error
    };
}

/** Build result for a missing script or interpreter. */
function buildFailure(error: string, code: string): BuildFfnCaseResult {
    return { success: false, files: [], findings: [{ severity: 'error', code, message: error }], error };
}

/** Run result for a missing script or interpreter. */
function runFailure(error: string, code: string): RunFfnCaseResult {
    return { success: false, logTail: '', artifacts: [], findings: [{ severity: 'error', code, message: error }], error };
}

/** Summary result for a missing script or interpreter. */
function summaryFailure(error: string, code: string): SummarizeFfnResultsResult {
    return { success: false, artifacts: [], findings: [{ severity: 'error', code, message: error }], error };
}

/** Solver catalog failure. */
function solverCatalogFailure(error: string, code: string): ListFfnSolversResult {
    return { success: false, solvers: [], findings: [{ severity: 'error', code, message: error }], error };
}

/** Template catalog failure. */
function templateCatalogFailure(error: string, code: string): ListFfnTutorialsResult {
    return { success: false, templates: [], findings: [{ severity: 'error', code, message: error }], error };
}

/** Handoff preview failure. */
function openMcPreviewFailure(error: string, code: string): FfnOpenMcPreviewResult {
    return { success: false, zones: [], findings: [{ severity: 'error', code, message: error }], error };
}

/** Handoff apply failure. */
function openMcApplyFailure(error: string, code: string): FfnOpenMcApplyResult {
    return { success: false, zones: [], findings: [{ severity: 'error', code, message: error }], changedPaths: [], error };
}

/** Find the last complete JSON object line in a stdout buffer. */
function parseLastJsonLine(stdout: string): AnyRecord | undefined {
    const lines = stdout.split(/\r?\n/);
    for (let index = lines.length - 1; index >= 0; index--) {
        const candidate = lines[index].trim();
        if (!candidate.startsWith('{') || !candidate.endsWith('}')) {
            continue;
        }
        try {
            const parsed: unknown = JSON.parse(candidate);
            if (isRecord(parsed)) {
                return parsed;
            }
        } catch {
            // Keep scanning; solver chatter may contain brace characters.
        }
    }
    return undefined;
}

/**
 * Backend implementation for the OpenFOAM Studio contract.
 */
@injectable()
export class OpenFOAMBackendServiceImpl implements OpenFOAMStudioBackendService {
    /** Default backend process timeout: one hour. */
    protected static readonly DEFAULT_TIMEOUT_SECONDS = 3600;
    /** Grace period before a cancelled process group is SIGKILLed. */
    protected static readonly KILL_ESCALATION_MS = 1000;

    /** Disambiguates temp request files from concurrent calls. */
    private static tempFileCounter = 0;
    private static jobCounter = 0;

    private readonly runningJobs = new Map<string, RunningJob>();

    @inject(NukeCoreBackendService)
    protected readonly nukeCoreService: NukeCoreBackendServiceInterface;

    /** Resolve the bundled Python service; overridable for tests. */
    protected resolveScript(): string | undefined {
        return resolvePythonScript({ packageName: 'openfoam-studio', scriptName: 'ffn_service.py' });
    }

    /** Probe the complete FFN toolchain. */
    async checkEnvironment(request: FfnProbeRequest = {}): Promise<FfnEnvironmentStatus> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return environmentFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return environmentFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const payload = this.buildPayload(request, 'checkEnvironment');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            os.tmpdir(),
            'check'
        );
        return toFfnEnvironmentStatus(raw);
    }

    /** List the fixed foamForNuclear solver catalog. */
    async listSolvers(request: FfnProbeRequest = {}): Promise<ListFfnSolversResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return solverCatalogFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return solverCatalogFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const payload = this.buildPayload(request, 'listSolvers');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            os.tmpdir(),
            'solvers'
        );
        return toFfnSolverCatalogResult(raw);
    }

    /** List guided, reactor, and fuel template references. */
    async listTutorials(request: FfnProbeRequest = {}): Promise<ListFfnTutorialsResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return templateCatalogFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return templateCatalogFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const payload = this.buildPayload(request, 'listTutorials');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            os.tmpdir(),
            'tutorials'
        );
        return toFfnTemplateCatalogResult(raw);
    }

    /** Build a guided case through the foamForNuclear Python API. */
    async buildCase(request: BuildFfnCaseRequest): Promise<BuildFfnCaseResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return buildFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return buildFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const payload = this.buildPayload(request, 'buildCase');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            this.existingDirectory(request.workingDirectory),
            'build'
        );
        return toFfnBuildResult(raw);
    }

    /** Run an existing `.nuke-openfoam` project. */
    async runCase(request: RunFfnCaseRequest): Promise<RunFfnCaseResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return runFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return runFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const payload = this.buildPayload(request, 'runCase');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            this.existingDirectory(request.workingDirectory),
            'run'
        );
        return toFfnRunResult(raw);
    }

    /** Summarize an existing case directory and solver log. */
    async summarizeResults(request: SummarizeFfnResultsRequest): Promise<SummarizeFfnResultsResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return summaryFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = await this.nukeCoreService.getPythonCommand();
        if (!pythonCommand) {
            return summaryFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const payload = this.buildPayload(request, 'summarizeResults');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            this.existingDirectory(),
            'summarize'
        );
        return toFfnSummaryResult(raw);
    }

    /** Preview the OpenMC statepoint to FFN nuclear-data handoff without writing. */
    async previewOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcPreviewResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return openMcPreviewFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return openMcPreviewFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const payload = this.buildPayload(request, 'previewOpenMcNuclearData');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            this.existingDirectory(request.workingDirectory, request.modelDirectory),
            'openmc-preview'
        );
        return toFfnOpenMcPreviewResult(raw);
    }

    /** Apply the handoff and write a patched `.nuke-openfoam` copy. */
    async applyOpenMcNuclearData(request: FfnOpenMcHandoffRequest): Promise<FfnOpenMcApplyResult> {
        const scriptPath = this.resolveScript();
        if (!scriptPath) {
            return openMcApplyFailure('OpenFOAM service script not found.', 'openfoam.missing-service');
        }
        const pythonCommand = request?.pythonCommand ?? (await this.nukeCoreService.getPythonCommand());
        if (!pythonCommand) {
            return openMcApplyFailure(
                'No Python interpreter configured. Set a Python environment in Settings → Nuke Utils.',
                'openfoam.missing-python'
            );
        }
        const payload = this.buildPayload(request, 'applyOpenMcNuclearData');
        const raw = await this.runRequestFile<unknown>(
            pythonCommand,
            buildFfnArgs(scriptPath, '<request-file>'),
            payload,
            this.existingDirectory(request.workingDirectory, request.modelDirectory),
            'openmc-apply'
        );
        return toFfnOpenMcApplyResult(raw);
    }

    /** BackendApplicationContribution hook: kill jobs still running on shutdown. */
    onStop(): void {
        for (const job of this.runningJobs.values()) {
            job.cancelled = true;
            this.killJob(job);
        }
        this.runningJobs.clear();
    }

    /** Return the first existing directory, or the temp directory. */
    private existingDirectory(...candidates: Array<string | undefined>): string {
        for (const candidate of candidates) {
            if (typeof candidate !== 'string' || candidate.trim().length === 0) {
                continue;
            }
            const resolved = path.resolve(candidate);
            try {
                if (fs.statSync(resolved).isDirectory()) {
                    return resolved;
                }
            } catch {
                // Fall through to the next candidate.
            }
        }
        return os.tmpdir();
    }

    /** Copy a request, strip the interpreter field, and set the operation. */
    private buildPayload(request: object | undefined, operation: string): AnyRecord {
        const payload: AnyRecord = request === undefined ? {} : { ...(request as AnyRecord) };
        delete payload['pythonCommand'];
        if (payload['operation'] === undefined) {
            payload['operation'] = operation;
        }
        return payload;
    }

    private writeRequestFile(payload: AnyRecord, tag: string): string {
        const requestPath = path.join(
            os.tmpdir(),
            `.nuke-openfoam-${tag}-request-${Date.now()}-${OpenFOAMBackendServiceImpl.tempFileCounter++}.json`
        );
        fs.writeFileSync(requestPath, JSON.stringify(payload), { encoding: 'utf-8', mode: 0o600 });
        return requestPath;
    }

    private removeRequestFile(requestPath: string): void {
        try {
            fs.unlinkSync(requestPath);
        } catch {
            // Temporary request file cleanup is best-effort.
        }
    }

    private async runRequestFile<T>(command: string, argvTemplate: string[], payload: AnyRecord, cwd: string, tag: string): Promise<T> {
        const requestPath = this.writeRequestFile(payload, tag);
        const args = argvTemplate.map((entry) => (entry === '<request-file>' ? requestPath : entry));
        try {
            return await this.spawnJsonService<T>(command, args, cwd);
        } finally {
            this.removeRequestFile(requestPath);
        }
    }

    /** Spawn a one-result Python service and return the parsed JSON line. */
    private async spawnJsonService<T>(command: string, args: string[], cwd: string): Promise<T> {
        const { spawn } = await import('child_process');
        const jobId = `openfoam-job-${Date.now()}-${OpenFOAMBackendServiceImpl.jobCounter++}`;
        const timeoutSeconds = OpenFOAMBackendServiceImpl.DEFAULT_TIMEOUT_SECONDS;

        return new Promise<T>((resolve) => {
            const child = spawn(command, args, {
                cwd,
                env: this.buildPythonEnvironment(command),
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: process.platform !== 'win32'
            });

            let stdout = '';
            let stderr = '';
            let stdoutLineBuffer = '';
            let lastJson: AnyRecord | undefined;
            let settled = false;

            const job: RunningJob = { child, cancelled: false, timedOut: false };

            const finish = (result: T): void => {
                if (settled) {
                    return;
                }
                settled = true;
                if (job.timer) {
                    clearTimeout(job.timer);
                }
                this.runningJobs.delete(jobId);
                resolve(result);
            };

            const consumeLine = (line: string): void => {
                const candidate = line.trim();
                if (!candidate.startsWith('{') || !candidate.endsWith('}')) {
                    return;
                }
                try {
                    const parsed: unknown = JSON.parse(candidate);
                    if (isRecord(parsed)) {
                        lastJson = parsed;
                    }
                } catch {
                    // Ignore partial or non-JSON lines.
                }
            };

            job.timer = setTimeout(() => {
                job.timedOut = true;
                this.killJob(job);
                finish({
                    success: false,
                    error: `OpenFOAM service timed out after ${timeoutSeconds} seconds.`,
                    output: stderr,
                    stdout,
                    stderr
                } as unknown as T);
            }, timeoutSeconds * 1000);
            job.timer.unref?.();
            this.runningJobs.set(jobId, job);

            child.stdout?.on('data', (data: Buffer) => {
                const text = data.toString();
                stdout = appendOutputTail(stdout, text);
                stdoutLineBuffer += text;
                let newline = stdoutLineBuffer.indexOf('\n');
                while (newline >= 0) {
                    consumeLine(stdoutLineBuffer.slice(0, newline));
                    stdoutLineBuffer = stdoutLineBuffer.slice(newline + 1);
                    newline = stdoutLineBuffer.indexOf('\n');
                }
            });

            child.stderr?.on('data', (data: Buffer) => {
                stderr = appendOutputTail(stderr, data.toString());
            });

            child.on('error', (error) => {
                finish({
                    success: false,
                    error: `Failed to start OpenFOAM service: ${error.message}`,
                    output: stderr
                } as unknown as T);
            });

            child.on('close', (code) => {
                if (stdoutLineBuffer.trim().length > 0) {
                    consumeLine(stdoutLineBuffer);
                    stdoutLineBuffer = '';
                }
                const lifecycleError = job.cancelled
                    ? 'Job cancelled.'
                    : job.timedOut
                      ? `OpenFOAM service timed out after ${timeoutSeconds} seconds.`
                      : undefined;
                const parsed = lastJson ?? parseLastJsonLine(stdout);
                if (parsed !== undefined) {
                    const success = lifecycleError === undefined && code === 0 && parsed['success'] === true;
                    finish({
                        ...parsed,
                        success,
                        error:
                            lifecycleError ??
                            (typeof parsed['error'] === 'string'
                                ? parsed['error']
                                : success
                                  ? undefined
                                  : `OpenFOAM service exited with code ${code}`),
                        output: parsed['output'] ?? stderr,
                        stdout,
                        stderr,
                        exitCode: code
                    } as unknown as T);
                    return;
                }
                const detail = stderr.trim() || stdout.trim();
                finish({
                    success: false,
                    error: lifecycleError ?? `OpenFOAM service exited with code ${code}${detail ? `: ${detail.slice(-500)}` : ''}`,
                    output: stderr,
                    stdout,
                    stderr,
                    exitCode: code
                } as unknown as T);
            });
        });
    }

    /** Put the selected interpreter's directory first on PATH. */
    private buildPythonEnvironment(command: string): NodeJS.ProcessEnv {
        const environment: NodeJS.ProcessEnv = { ...process.env, PYTHONUNBUFFERED: '1' };
        const directory = path.dirname(command);
        if (directory && directory !== '.') {
            environment.PATH = `${directory}${path.delimiter}${environment.PATH ?? ''}`;
        }
        return environment;
    }

    /** Terminate a job's process group, escalating to SIGKILL. */
    private killJob(job: RunningJob): void {
        const signal = (name: NodeJS.Signals): void => {
            try {
                if (process.platform !== 'win32' && job.child.pid !== undefined) {
                    process.kill(-job.child.pid, name);
                } else {
                    job.child.kill(name);
                }
            } catch {
                // The process may already be gone.
            }
        };
        signal('SIGTERM');
        const timer = setTimeout(() => signal('SIGKILL'), OpenFOAMBackendServiceImpl.KILL_ESCALATION_MS);
        timer.unref?.();
    }
}
