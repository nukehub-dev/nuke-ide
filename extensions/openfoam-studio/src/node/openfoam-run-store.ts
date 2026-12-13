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

/** On-disk storage for isolated solver attempts. */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
    FfnFinding,
    FfnRunDisplayResult,
    FfnRunEngineeringInputs,
    ListSavedFfnRunsResult,
    OpenFOAMRemoteTarget,
    RunFfnCaseResult,
    SavedFfnRun,
    UpdateFfnRunDisplayRequest
} from '../common/openfoam-studio-protocol';
import { hasStoppedCustomCase } from '../common/openfoam-studio-protocol';
import type { OpenFOAMReportMesh } from '../common/openfoam-benchmark';
import type { CustomSolver, OpenFOAMProjectState, OpenFOAMRestartPoint } from '../common/openfoam-custom-state';
import { isCustomProject } from '../common/openfoam-custom-state';
import { isOpenFOAMRunId, normalizeOpenFOAMRunName, normalizeOpenFOAMRunNotes } from '../common/openfoam-results';
import { OPENFOAM_PROJECT_SUFFIX, OPENFOAM_STATE_SCHEMA_VERSION } from '../common/openfoam-state-schema';
import type { FfnSweepRunLink } from '../common/openfoam-sweep';
import type { OpenFOAMAttemptRuntime, OpenFOAMRuntimeLaunch } from '../common/openfoam-runtime-provenance';
import {
    createOpenFOAMAttemptRuntime,
    mergeOpenFOAMRuntimeObservations,
    parseOpenFOAMAttemptRuntime,
    parseOpenFOAMRuntimeObservationReport,
    unavailableOpenFOAMRuntimeObservations
} from '../common/openfoam-runtime-provenance';

interface RunRecord {
    version: 1;
    ownerPid: number;
    /** Linux start-time ticks of the owner at creation; absent on older records and other platforms. */
    ownerStartedAt?: string;
    startedAt: string;
    templateId?: string;
    solver?: CustomSolver;
    processes?: number;
    remote?: OpenFOAMRemoteTarget;
    fieldsDownloaded?: boolean;
    finishedAt?: string;
    status: SavedFfnRun['status'];
    result?: RunFfnCaseResult;
    sweep?: FfnSweepRunLink;
    restart?: OpenFOAMRestartPoint;
    /** Frozen launch provenance; absent on older attempts and unsaved runs. */
    runtime?: OpenFOAMAttemptRuntime;
}

export interface PendingFfnRun {
    directory: string;
    snapshotFile: string;
    logName: string;
    record: RunRecord;
}

function resolveProjectFile(projectFile: string): string {
    const source = typeof projectFile === 'string' ? fs.realpathSync(projectFile) : '';
    if (!source.toLowerCase().endsWith(OPENFOAM_PROJECT_SUFFIX)) {
        throw new Error('Expected a saved .nuke-openfoam project.');
    }
    return source;
}

export function runsDirectory(projectFile: string): string {
    return resolveProjectFile(projectFile).slice(0, -OPENFOAM_PROJECT_SUFFIX.length) + '.runs';
}

function recordFile(directory: string): string {
    return path.join(directory, 'run.json');
}

function writeRecord(directory: string, record: RunRecord): void {
    const pending = path.join(directory, `.run.json.${randomUUID()}.tmp`);
    fs.writeFileSync(pending, JSON.stringify(record, undefined, 2), { mode: 0o600, flag: 'wx' });
    try {
        fs.renameSync(pending, recordFile(directory));
    } finally {
        fs.rmSync(pending, { force: true });
    }
}

function existingOwnedPath(directory: string, file: string): string | undefined {
    const candidate = path.resolve(directory, file);
    try {
        const actual = fs.realpathSync(candidate);
        const relative = path.relative(directory, actual);
        return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) ? actual : undefined;
    } catch {
        return undefined;
    }
}

/** Attempt-owned display metadata. */
interface RunDisplay {
    name?: string;
    notes?: string;
}

/** Stable warning code for malformed attempt display metadata. */
const RUN_DISPLAY_WARNING = 'openfoam.run-display-unreadable';

/** Stable warning code for malformed but optional attempt runtime metadata. */
const RUN_RUNTIME_WARNING = 'openfoam.runtime-record-unreadable';

/** Regular display file owned by the attempt, or undefined when it is absent. */
function displayFile(directory: string): string | undefined {
    const candidate = path.join(directory, 'display.json');
    let entry: fs.Stats;
    try {
        entry = fs.lstatSync(candidate);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return undefined;
        }
        throw error;
    }
    if (!entry.isFile() || entry.isSymbolicLink()) {
        throw new Error('display.json must be a regular file.');
    }
    const actual = fs.realpathSync(candidate);
    const relative = path.relative(directory, actual);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        throw new Error('display.json resolves outside the saved attempt.');
    }
    return actual;
}

/** Read and validate attempt display metadata. */
function readDisplay(directory: string): RunDisplay {
    const file = displayFile(directory);
    if (file === undefined) {
        return {};
    }
    const payload: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('The display metadata is not an object.');
    }
    const record = payload as { version?: unknown; name?: unknown; notes?: unknown };
    if (record.version !== 1) {
        throw new Error('The display metadata version is unsupported.');
    }
    const display: RunDisplay = {};
    if (record.name !== undefined) {
        const name = normalizeOpenFOAMRunName(record.name);
        if (name === undefined) {
            throw new Error('The display name is invalid.');
        }
        if (name.length > 0) {
            display.name = name;
        }
    }
    if (record.notes !== undefined) {
        const notes = normalizeOpenFOAMRunNotes(record.notes);
        if (notes === undefined) {
            throw new Error('The display notes are invalid.');
        }
        if (notes.length > 0) {
            display.notes = notes;
        }
    }
    return display;
}

/** Write attempt display metadata atomically with private permissions. */
function writeDisplay(directory: string, display: RunDisplay): void {
    const existing = displayFile(directory);
    const target = existing ?? path.join(directory, 'display.json');
    const pending = path.join(directory, `.display.json.${randomUUID()}.tmp`);
    const payload = {
        version: 1,
        ...(display.name === undefined ? {} : { name: display.name }),
        ...(display.notes === undefined ? {} : { notes: display.notes })
    };
    fs.writeFileSync(pending, JSON.stringify(payload, undefined, 2), { mode: 0o600, flag: 'wx' });
    try {
        fs.renameSync(pending, target);
    } finally {
        fs.rmSync(pending, { force: true });
    }
}

/** Remove attempt display metadata when both fields are cleared. */
function removeDisplay(directory: string): void {
    const file = displayFile(directory);
    if (file !== undefined) {
        fs.rmSync(file);
    }
}

/** Resolve one direct, real attempt directory beneath the run store. */
function ownedAttemptDirectory(root: string, runId: string): string {
    const candidate = path.join(root, runId);
    let entry: fs.Stats;
    try {
        entry = fs.lstatSync(candidate);
    } catch {
        throw new Error('The selected saved run is unavailable.');
    }
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
        throw new Error('The selected saved run is unavailable.');
    }
    const actual = fs.realpathSync(candidate);
    const relative = path.relative(root, actual);
    if (
        !relative ||
        relative === '..' ||
        relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative) ||
        relative.includes(path.sep)
    ) {
        throw new Error('The selected saved run is outside the project run store.');
    }
    return actual;
}

export function savedProjectState(projectFile: string): OpenFOAMProjectState {
    const payload = JSON.parse(fs.readFileSync(resolveProjectFile(projectFile), 'utf8'));
    const state = payload?.state ?? payload;
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
        throw new Error('The project does not contain OpenFOAM case state.');
    }
    return state as OpenFOAMProjectState;
}

export function ensureOwnedDirectory(directory: string): void {
    fs.mkdirSync(directory, { recursive: true });
    if (!fs.lstatSync(directory).isDirectory()) {
        throw new Error('The saved-run location must be a project directory.');
    }
}

export function prepareSavedRun(projectFile: string, processes?: number, remote?: OpenFOAMRemoteTarget): PendingFfnRun {
    const state = savedProjectState(projectFile);
    if (isCustomProject(state)) {
        if (state.kind === 'external') {
            throw new Error('Register an authored project to run a new OpenFOAM case.');
        }
        if (state.mesh?.kind === 'gmsh' && state.mesh.file) {
            state.mesh.file = path.resolve(path.dirname(resolveProjectFile(projectFile)), state.mesh.file);
        }
        return prepareRunSnapshot(runsDirectory(projectFile), randomUUID(), state, undefined, undefined, remote);
    }
    if (remote) {
        throw new Error('Choose an authored custom case for remote execution.');
    }
    if (typeof processes === 'number' && Number.isInteger(processes) && processes > 0 && state.run) {
        state.run.processes = processes;
    }
    return prepareRunSnapshot(runsDirectory(projectFile), randomUUID(), state);
}

export function prepareRestartRun(projectFile: string, point: OpenFOAMRestartPoint, source: SavedFfnRun | undefined): PendingFfnRun {
    const time = Number(point.timeId);
    if (
        !hasStoppedCustomCase(source) ||
        typeof point.timeId !== 'string' ||
        point.timeId.length > 64 ||
        !/^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(point.timeId) ||
        !Number.isFinite(time) ||
        time <= 0 ||
        !Number.isFinite(point.endTime) ||
        point.endTime <= time
    ) {
        throw new Error('Select a written time from a stopped custom run and enter a later end time.');
    }
    const state = JSON.parse(fs.readFileSync(source.snapshotFile, 'utf8')).state as OpenFOAMProjectState;
    if (!isCustomProject(state) || state.kind !== 'custom') {
        throw new Error('The original attempt does not contain a custom case snapshot.');
    }
    if (state.mesh?.kind === 'gmsh' && state.mesh.file) {
        const mesh = existingOwnedPath(path.dirname(source.snapshotFile), 'mesh.msh');
        if (!mesh) {
            throw new Error('The original attempt mesh snapshot is missing.');
        }
        state.mesh.file = mesh;
    }
    state.endTime = point.endTime;
    return prepareRunSnapshot(runsDirectory(projectFile), randomUUID(), state, undefined, { point, caseDirectory: source.caseDirectory });
}

export function prepareRunSnapshot(
    root: string,
    id: string,
    state: OpenFOAMProjectState,
    sweep?: FfnSweepRunLink,
    restart?: { point: OpenFOAMRestartPoint; caseDirectory: string },
    remote?: OpenFOAMRemoteTarget
): PendingFfnRun {
    state.artifacts = { caseDirectory: 'case' };
    ensureOwnedDirectory(root);
    const directory = path.join(root, id);
    const snapshotFile = path.join(directory, 'input.json');
    const record = {
        version: 1,
        ownerPid: process.pid,
        ownerStartedAt: processStartMarker(process.pid),
        startedAt: new Date().toISOString(),
        status: 'running',
        templateId: isCustomProject(state) ? state.kind : state.templateId,
        sweep,
        restart: restart?.point,
        solver: isCustomProject(state) && state.kind === 'custom' ? state.solver : undefined,
        processes: isCustomProject(state) && state.kind === 'custom' ? (state.processes ?? 1) : undefined,
        remote
    } as const;
    const staging = fs.mkdtempSync(path.join(root, '.attempt-'));
    try {
        if (restart) {
            const destination = path.join(staging, 'case');
            fs.mkdirSync(destination);
            const copyDirectory = (name: string) => {
                const folder = path.join(restart.caseDirectory, name);
                if (!fs.lstatSync(folder).isDirectory()) {
                    throw new Error(`The original case directory ${name} is unavailable.`);
                }
                fs.cpSync(folder, path.join(destination, name), {
                    recursive: true,
                    filter: (file) => {
                        const entry = fs.lstatSync(file);
                        if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) {
                            throw new Error('The restart folders must contain regular case files.');
                        }
                        return true;
                    }
                });
            };
            for (const name of ['0', 'constant', 'system']) {
                copyDirectory(name);
            }
            const time = restart.point.timeId;
            if (fs.existsSync(path.join(restart.caseDirectory, time))) {
                copyDirectory(time);
            } else if (
                isCustomProject(state) &&
                state.kind === 'custom' &&
                state.processes &&
                Number.isInteger(state.processes) &&
                state.processes > 1 &&
                state.processes <= 64
            ) {
                for (let rank = 0; rank < state.processes; rank++) {
                    const processor = `processor${rank}`;
                    if (!fs.lstatSync(path.join(restart.caseDirectory, processor)).isDirectory()) {
                        throw new Error(`The original ${processor} directory is unavailable.`);
                    }
                    fs.mkdirSync(path.join(destination, processor));
                    const initial = path.join(restart.caseDirectory, processor, '0');
                    for (const name of ['constant', time, ...(fs.existsSync(initial) ? ['0'] : [])]) {
                        copyDirectory(path.join(processor, name));
                    }
                }
            } else {
                throw new Error('The selected written time is unavailable.');
            }
        }
        if (isCustomProject(state) && state.kind === 'custom' && state.mesh?.kind === 'gmsh' && state.mesh.file) {
            const mesh = fs.realpathSync(state.mesh.file);
            if (path.extname(mesh).toLowerCase() !== '.msh' || !fs.statSync(mesh).isFile()) {
                throw new Error('Choose a Gmsh .msh file for the saved attempt.');
            }
            fs.copyFileSync(mesh, path.join(staging, 'mesh.msh'), fs.constants.COPYFILE_EXCL);
            state.mesh.file = 'mesh.msh';
        }
        fs.writeFileSync(
            path.join(staging, 'input.json'),
            JSON.stringify({ version: OPENFOAM_STATE_SCHEMA_VERSION, state }, undefined, 2),
            {
                mode: 0o600,
                flag: 'wx'
            }
        );
        writeRecord(staging, record);
        // A competing worker cannot replace a non-empty attempt directory.
        fs.renameSync(staging, directory);
    } finally {
        fs.rmSync(staging, { recursive: true, force: true });
    }
    return {
        directory,
        snapshotFile,
        logName: isCustomProject(state) ? customLogName(record.solver) : state.solver === 'OFFBEAT' ? 'log.offbeat' : 'log.GeN-Foam',
        record
    };
}

function customLogName(solver: unknown): string {
    return solver === 'buoyantPimpleFoam' || solver === 'chtMultiRegionFoam' ? `log.${solver}` : 'log.icoFoam';
}

/**
 * Freeze the runtime configuration of one prepared attempt before launch.
 *
 * The launch is written once. A later preference change, reopen, reconnect, or
 * download only adds observations and never rewrites these fields.
 */
export function freezeAttemptRuntime(
    run: PendingFfnRun,
    launch: OpenFOAMRuntimeLaunch,
    capturedAt: string = new Date().toISOString()
): boolean {
    if (run.record.runtime !== undefined) {
        return false;
    }
    const runtime = parseOpenFOAMAttemptRuntime(createOpenFOAMAttemptRuntime(launch, capturedAt));
    if (runtime === undefined) {
        return false;
    }
    const record: RunRecord = { ...run.record, runtime };
    writeRecord(run.directory, record);
    run.record = record;
    return true;
}

/**
 * Attach one late observation to an attempt that already owns a runtime record.
 *
 * Returns false for a historical attempt without a frozen launch and for an
 * unreadable report; neither case creates fabricated evidence.
 */
export function recordAttemptRuntimeObservation(run: PendingFfnRun, report: unknown): boolean {
    const existing = run.record.runtime;
    if (existing === undefined) {
        return false;
    }
    const observations = parseOpenFOAMRuntimeObservationReport(report);
    if (observations === undefined) {
        return false;
    }
    const runtime = mergeOpenFOAMRuntimeObservations(existing, observations);
    if (runtime === existing) {
        return false;
    }
    const record: RunRecord = { ...run.record, runtime };
    writeRecord(run.directory, record);
    run.record = record;
    return true;
}

/** Read the frozen project state of one prepared attempt. */
export function readPendingRunState(run: PendingFfnRun): OpenFOAMProjectState {
    const document = JSON.parse(fs.readFileSync(run.snapshotFile, 'utf8'));
    const state = document.state ?? document;
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
        throw new Error('The saved attempt does not contain OpenFOAM case state.');
    }
    return state as OpenFOAMProjectState;
}

export function readRemoteAttempt(projectFile: string, runId: string | undefined, target: OpenFOAMRemoteTarget): PendingFfnRun {
    if (typeof runId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(runId)) {
        throw new Error('Select a saved remote attempt.');
    }
    const root = runsDirectory(projectFile);
    const directory = path.join(root, runId);
    const snapshotFile = path.join(directory, 'input.json');
    const file = recordFile(directory);
    if (
        !fs.lstatSync(root).isDirectory() ||
        !fs.lstatSync(directory).isDirectory() ||
        !fs.lstatSync(snapshotFile).isFile() ||
        !fs.lstatSync(file).isFile()
    ) {
        throw new Error('The remote run record is unavailable.');
    }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as RunRecord;
    if (parsed.version !== 1 || parsed.remote?.host !== target.host || parsed.remote?.mode !== target.mode) {
        throw new Error('Configure the SSH host and mode used by this attempt before reconnecting.');
    }
    const runtime = parsed.runtime === undefined ? undefined : parseOpenFOAMAttemptRuntime(parsed.runtime);
    const record: RunRecord = { ...parsed, runtime };
    return { directory, snapshotFile, logName: customLogName(record.solver), record };
}

function meshCheckLogs(directory: string): string[] {
    return ['log.checkMesh', 'log.checkMesh.fluid', 'log.checkMesh.solid'].flatMap((name) => {
        const log = existingOwnedPath(directory, path.join('case', name));
        return log && fs.lstatSync(log, { throwIfNoEntry: false })?.isFile() ? [log] : [];
    });
}

/** Finding codes that mean the solver environment was never observed. */
const RUNTIME_LAUNCH_FAILURE_CODES = new Set([
    'openfoam.source-script-failed',
    'openfoam.invalid-bashrc',
    'openfoam.missing-python',
    'openfoam.missing-service',
    'openfoam.stream-start-failed'
]);

/**
 * Merge runtime observations reported by the finishing process.
 *
 * A stored launch is never rewritten. Missing observations become explicit
 * unavailable values; an observation that already arrived from a remote status
 * poll is preserved rather than replaced by a later placeholder.
 */
function finishRuntimeRecord(run: PendingFfnRun, result: RunFfnCaseResult): OpenFOAMAttemptRuntime | undefined {
    const existing = run.record.runtime;
    if (existing === undefined) {
        return undefined;
    }
    const report =
        result.runtimeObservation ??
        unavailableOpenFOAMRuntimeObservations(
            result.findings.some(({ code }) => RUNTIME_LAUNCH_FAILURE_CODES.has(code))
                ? 'launch-failed'
                : result.findings.some(({ code }) => code === 'openfoam.environment-not-ready')
                  ? 'environment-blocked'
                  : 'not-reported',
            run.record.remote === undefined ? 'bridge' : 'remote-job'
        );
    return mergeOpenFOAMRuntimeObservations(existing, report);
}

export function finishSavedRun(
    run: PendingFfnRun,
    result: RunFfnCaseResult,
    cancelled = false,
    fieldsDownloaded?: boolean
): RunFfnCaseResult {
    const owned = (file: string) => existingOwnedPath(run.directory, file);
    const artifactPaths = [
        ...new Set([...result.artifacts.map(owned).filter((file): file is string => file !== undefined), ...meshCheckLogs(run.directory)])
    ];
    const logFile = (result.logFile && owned(result.logFile)) || owned(path.join('case', run.logName));
    if (logFile !== undefined && !artifactPaths.includes(logFile)) {
        artifactPaths.unshift(logFile);
    }
    const storedResult: RunFfnCaseResult = {
        ...result,
        ...(logFile === undefined ? { logFile: undefined } : { logFile: path.relative(run.directory, logFile) }),
        artifacts: artifactPaths.map((file) => path.relative(run.directory, file))
    };
    const runtime = finishRuntimeRecord(run, result);
    const record: RunRecord = {
        ...run.record,
        finishedAt: run.record.finishedAt ?? new Date().toISOString(),
        fieldsDownloaded: fieldsDownloaded ?? run.record.fieldsDownloaded,
        status: cancelled ? 'cancelled' : result.success ? 'succeeded' : 'failed',
        result: storedResult,
        ...(runtime === undefined ? {} : { runtime })
    };
    try {
        writeRecord(run.directory, record);
        run.record = record;
        return { ...result, logFile, artifacts: artifactPaths };
    } catch (error) {
        return {
            ...result,
            logFile,
            artifacts: artifactPaths,
            findings: [
                ...result.findings,
                {
                    severity: 'warning',
                    code: 'openfoam.run-history-write-failed',
                    message: `Could not save the run record: ${String(error)}`
                }
            ]
        };
    }
}

/** Reads the start-time marker of one process, or undefined when unavailable. */
export type ProcessStartMarkerReader = (pid: number) => string | undefined;

/**
 * Read one process's start-time marker: field 22 of `/proc/<pid>/stat` on
 * Linux. The raw tick value is only ever compared with another reading of
 * the same field, never converted to a wall-clock time. Returns undefined
 * on other platforms, for an invalid pid, and on any read or parse error.
 */
export function processStartMarker(pid: number): string | undefined {
    if (!Number.isSafeInteger(pid) || pid < 1 || process.platform !== 'linux') {
        return undefined;
    }
    try {
        const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
        // The comm field is parenthesised and may contain spaces or parens,
        // so fields are counted from the closing paren: what follows starts
        // at field 3 (state), putting field 22 at index 19 of the remainder.
        const close = stat.lastIndexOf(')');
        if (close < 0) {
            return undefined;
        }
        const marker = stat
            .slice(close + 2)
            .trim()
            .split(/\s+/)[19];
        return marker !== undefined && /^\d+$/.test(marker) ? marker : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Whether the process that owns a record is still that same process. When
 * the record carries a start-time marker and the current marker for the pid
 * differs, the pid was reused and the owner is dead. Records without a
 * marker keep the pid-only check.
 */
export function ownerIsAlive(
    record: Pick<RunRecord, 'ownerPid' | 'ownerStartedAt'>,
    readStartMarker: ProcessStartMarkerReader = processStartMarker
): boolean {
    const pid = record.ownerPid;
    if (!Number.isSafeInteger(pid) || pid < 1) {
        return false;
    }
    if (typeof record.ownerStartedAt === 'string' && record.ownerStartedAt.length > 0) {
        const current = readStartMarker(pid);
        if (current !== undefined && current !== record.ownerStartedAt) {
            return false;
        }
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

function customRunContext(snapshot: string): { solver?: CustomSolver; processes?: number } {
    try {
        const state = JSON.parse(fs.readFileSync(snapshot, 'utf8')).state as OpenFOAMProjectState;
        if (isCustomProject(state) && state.kind === 'custom') {
            return { solver: state.solver, processes: state.processes };
        }
    } catch {
        // A damaged snapshot can still have a readable run log.
    }
    return {};
}

export function listSavedRuns(
    projectFile: string,
    normalizeResult: (value: unknown) => RunFfnCaseResult,
    readStartMarker: ProcessStartMarkerReader = processStartMarker
): ListSavedFfnRunsResult {
    const runs: SavedFfnRun[] = [];
    const findings: FfnFinding[] = [];
    try {
        const root = runsDirectory(projectFile);
        if (!fs.existsSync(root)) {
            return { success: true, runs, findings };
        }
        if (!fs.lstatSync(root).isDirectory()) {
            throw new Error('The saved-run location must be a project directory.');
        }
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name.startsWith('.')) {
                continue;
            }
            const directory = path.join(root, entry.name);
            try {
                const info = recordFile(directory);
                const snapshotFile = existingOwnedPath(directory, 'input.json');
                if (!snapshotFile || !fs.lstatSync(info).isFile()) {
                    throw new Error('The record or input snapshot is missing.');
                }
                const record = JSON.parse(fs.readFileSync(info, 'utf8')) as RunRecord;
                if (
                    record.version !== 1 ||
                    !Number.isFinite(Date.parse(record.startedAt)) ||
                    !['running', 'succeeded', 'failed', 'cancelled'].includes(record.status)
                ) {
                    throw new Error('The run record is invalid or has an unsupported version.');
                }
                const result = record.result === undefined ? undefined : normalizeResult(record.result);
                if (result) {
                    result.logFile =
                        result.logFile && !path.isAbsolute(result.logFile) ? existingOwnedPath(directory, result.logFile) : undefined;
                    result.artifacts = [
                        ...new Set([
                            ...result.artifacts
                                .map((file) => (path.isAbsolute(file) ? undefined : existingOwnedPath(directory, file)))
                                .filter((file): file is string => file !== undefined),
                            ...meshCheckLogs(directory)
                        ])
                    ];
                }
                // A still-running record loses its live claim when the owning backend is
                // gone. This also covers remote attempts: the frozen remote target stays
                // on the listed run for reconnect, but the attempt is no longer presented
                // as live-monitored by a process that no longer exists.
                const status = record.status === 'running' && !ownerIsAlive(record, readStartMarker) ? 'interrupted' : record.status;
                const context =
                    record.templateId === 'custom' && (!record.solver || !Number.isInteger(record.processes))
                        ? customRunContext(snapshotFile)
                        : undefined;
                const processes = record.processes ?? context?.processes;
                let runtime: OpenFOAMAttemptRuntime | undefined;
                if (record.runtime !== undefined) {
                    runtime = parseOpenFOAMAttemptRuntime(record.runtime);
                    if (runtime === undefined) {
                        findings.push({
                            severity: 'warning',
                            code: RUN_RUNTIME_WARNING,
                            message: `Could not read runtime provenance for run ${entry.name}.`
                        });
                    }
                }
                let display: RunDisplay = {};
                try {
                    display = readDisplay(directory);
                } catch (error) {
                    findings.push({
                        severity: 'warning',
                        code: RUN_DISPLAY_WARNING,
                        message: `Could not read display metadata for run ${entry.name}: ${String(error)}`
                    });
                }
                runs.push({
                    id: entry.name,
                    templateId: typeof record.templateId === 'string' ? record.templateId : undefined,
                    snapshotFile,
                    caseDirectory: !record.remote || record.fieldsDownloaded ? existingOwnedPath(directory, 'case') : undefined,
                    startedAt: record.startedAt,
                    finishedAt: record.finishedAt,
                    status,
                    solver: record.solver ?? context?.solver,
                    ...(Number.isInteger(processes) ? { processes } : {}),
                    remote: record.remote,
                    sweep: record.sweep,
                    restart: record.restart,
                    result,
                    ...(runtime === undefined ? {} : { runtime }),
                    ...(display.name === undefined ? {} : { displayName: display.name }),
                    ...(display.notes === undefined ? {} : { notes: display.notes })
                });
            } catch (error) {
                findings.push({
                    severity: 'warning',
                    code: 'openfoam.run-record-unreadable',
                    message: `Could not read run ${entry.name}: ${String(error)}`
                });
            }
        }
    } catch (error) {
        findings.push({
            severity: 'warning',
            code: 'openfoam.run-history-unreadable',
            message: `Could not read saved runs: ${String(error)}`
        });
        return { success: false, runs, findings };
    }
    runs.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || a.id.localeCompare(b.id));
    return { success: true, runs, findings };
}

/**
 * Update the display name and notes stored beside one saved attempt.
 *
 * The attempt's `input.json`, case, and result are never touched. The current
 * display file is read inside this call so an existing name or notes value
 * survives an update that changes only the other field.
 */
export function updateRunDisplay(request: UpdateFfnRunDisplayRequest): FfnRunDisplayResult {
    const failure = (message: string): FfnRunDisplayResult => ({
        success: false,
        findings: [{ severity: 'error', code: 'openfoam.run-display-update-failed', message }]
    });
    try {
        const root = runsDirectory(request.projectFile);
        if (!isOpenFOAMRunId(request.runId)) {
            throw new Error('Select a saved run to update.');
        }
        const directory = ownedAttemptDirectory(root, request.runId);
        const nameProvided = request.name !== undefined;
        let name: string | undefined;
        if (nameProvided) {
            name = normalizeOpenFOAMRunName(request.name);
            if (name === undefined) {
                throw new Error('Run names must be 1-80 characters without control characters.');
            }
        }
        const notesProvided = request.notes !== undefined;
        let notes: string | undefined;
        if (notesProvided) {
            notes = normalizeOpenFOAMRunNotes(request.notes);
            if (notes === undefined) {
                throw new Error('Run notes must be at most 2000 characters.');
            }
        }
        const findings: FfnFinding[] = [];
        let current: RunDisplay = {};
        try {
            current = readDisplay(directory);
        } catch (error) {
            findings.push({
                severity: 'warning',
                code: RUN_DISPLAY_WARNING,
                message: `Replacing unreadable display metadata for ${request.runId}: ${String(error)}`
            });
        }
        const merged: RunDisplay = {
            name: nameProvided ? name || undefined : current.name,
            notes: notesProvided ? notes || undefined : current.notes
        };
        if (merged.name === undefined && merged.notes === undefined) {
            removeDisplay(directory);
            return { success: true, findings };
        }
        writeDisplay(directory, merged);
        return {
            success: true,
            findings,
            ...(merged.name === undefined ? {} : { displayName: merged.name }),
            ...(merged.notes === undefined ? {} : { notes: merged.notes })
        };
    } catch (error) {
        return failure(String(error));
    }
}

/** Read an input snapshot already resolved through the attempt store. */
export function readSavedRunInput(run: SavedFfnRun): Record<string, unknown> {
    const info = fs.lstatSync(run.snapshotFile);
    if (!info.isFile() || info.size > 32 * 1024 * 1024) {
        throw new Error('The saved input snapshot is unavailable or too large to compare.');
    }
    const document = JSON.parse(fs.readFileSync(run.snapshotFile, 'utf8'));
    const state = document.state ?? document;
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
        throw new Error('The saved input snapshot is invalid.');
    }
    return state;
}

/** Read bounded checkMesh evidence. Each reported count belongs to the checked regional or single-region mesh. */
export function readSavedRunMesh(run: SavedFfnRun): OpenFOAMReportMesh {
    const directory = path.dirname(run.snapshotFile);
    const logs = meshCheckLogs(directory).flatMap((file) => {
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        if (!stat || stat.size > 4 * 1024 * 1024) {
            return [];
        }
        const content = fs.readFileSync(file, 'utf8');
        const name = path.basename(file);
        return [
            {
                label: name,
                path: 'case/' + name,
                ok: /^\s*Mesh OK\.\s*$/m.test(content),
                failed: /^\s*Failed\s+\d+\s+mesh checks?\./m.test(content),
                cells: numericLogValue(content, /^\s*cells:\s+(\d+)\s*$/m),
                maxAspectRatio: numericLogValue(content, /Max aspect ratio\s*=\s*([\d.eE+\-]+)/i),
                maxNonOrthogonality: numericLogValue(content, /non-orthogonality Max:\s*([\d.eE+\-]+)/i),
                maxSkewness: numericLogValue(content, /Max skewness\s*=\s*([\d.eE+\-]+)/i)
            }
        ];
    });
    const regional = run.solver === 'chtMultiRegionFoam';
    const checked = regional
        ? logs.filter(({ label }) => /^log\.checkMesh\.(fluid|solid)$/.test(label))
        : logs.filter(({ label }) => label === 'log.checkMesh');
    const complete = checked.length === (regional ? 2 : 1) && checked.every(({ cells, ok }) => ok && cells !== undefined);
    const maximum = (key: 'maxAspectRatio' | 'maxNonOrthogonality' | 'maxSkewness'): number | undefined => {
        const values = checked.flatMap((log) => (log[key] === undefined ? [] : [log[key]]));
        return values.length ? Math.max(...values) : undefined;
    };
    return {
        checks: checked.map(({ label, ok, failed, path: logPath }) => ({
            id: label,
            label,
            state: ok ? 'passed' : failed ? 'failed' : 'unavailable',
            source: logPath
        })),
        ...(complete ? { cells: checked.reduce((total, log) => total + log.cells!, 0) } : {}),
        source: checked.map(({ path: logPath }) => logPath).join(', ') || undefined,
        maxAspectRatio: maximum('maxAspectRatio'),
        maxNonOrthogonality: maximum('maxNonOrthogonality'),
        maxSkewness: maximum('maxSkewness')
    };
}

function numericLogValue(text: string, pattern: RegExp): number | undefined {
    const match = pattern.exec(text);
    const value = match === null ? Number.NaN : Number(match[1].replace(/\.$/, ''));
    return Number.isFinite(value) ? value : undefined;
}

export function readSavedRunEngineeringInputs(run: SavedFfnRun): FfnRunEngineeringInputs {
    const state = readSavedRunInput(run) as unknown as OpenFOAMProjectState;
    const custom = isCustomProject(state) && state.kind === 'custom' ? state : undefined;
    return {
        success: true,
        findings: [],
        name: state.metadata?.name,
        solver: custom?.solver ?? (!isCustomProject(state) ? state.solver : undefined),
        description: state.metadata?.description,
        processes: run.processes ?? (custom ? custom.processes : !isCustomProject(state) ? state.run?.processes : undefined),
        mesh: readSavedRunMesh(run),
        ...(run.runtime === undefined ? {} : { runtime: run.runtime }),
        ...(custom
            ? {
                  custom: {
                      solver: custom.solver,
                      mesh: custom.mesh,
                      viscosity: custom.viscosity,
                      inletVelocity: custom.inletVelocity,
                      patches: custom.patches
                  }
              }
            : {})
    };
}

export function compareRunInputs(
    current: SavedFfnRun,
    reference: SavedFfnRun
): import('../common/openfoam-studio-protocol').FfnRunInputComparison {
    const fields = [
        'templateId',
        'solver',
        'mesh',
        'run',
        'boundaryConditions',
        'patches',
        'thermal',
        'solidLayer',
        'viscosity',
        'initialVelocity',
        'initialPressure',
        'inletVelocity',
        'outletPressure',
        'processes',
        'endTime',
        'deltaT',
        'writeInterval'
    ];
    const left = readSavedRunInput(reference);
    const right = readSavedRunInput(current);
    const changes: import('../common/openfoam-studio-protocol').FfnRunInputComparison['changes'] = [];
    let truncated = false;
    const format = (value: unknown): string => JSON.stringify(value)?.slice(0, 200) ?? '—';
    const object = (value: unknown): value is Record<string, unknown> =>
        value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value);
    const compare = (key: string, a: unknown, b: unknown, depth: number) => {
        if (changes.length >= 60) {
            truncated = true;
            return;
        }
        if (object(a) && object(b) && depth < 5) {
            for (const name of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
                compare(`${key}.${name}`, a[name], b[name], depth + 1);
            }
        } else if (JSON.stringify(a) !== JSON.stringify(b)) {
            changes.push({ path: key.slice(0, 160), reference: format(a), current: format(b) });
        }
    };
    for (const name of fields) {
        compare(name, left[name], right[name], 0);
    }
    const template = (state: Record<string, unknown>) => (object(state.metadata) ? state.metadata.templateParameters : undefined);
    compare('templateParameters', template(left), template(right), 0);
    return { success: true, findings: [], changes, truncated };
}
