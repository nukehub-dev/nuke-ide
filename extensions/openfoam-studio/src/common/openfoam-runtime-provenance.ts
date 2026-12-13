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

/**
 * Attempt-owned runtime provenance for saved OpenFOAM runs.
 *
 * The launch configuration is frozen before a solver process starts. Runtime
 * observations are recorded from the process that actually ran the case, never
 * from the current preference or a later environment probe. Missing values stay
 * explicit and every stored or exported field is path-free, host-free, and
 * credential-free so the same record can leave the machine.
 *
 * @module openfoam-studio/common
 */

/** Version of the attempt-owned runtime record and observation report. */
export const OPENFOAM_RUNTIME_PROVENANCE_VERSION = 1;

/** User-facing label for an attempt that predates runtime records. */
export const OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE = 'Runtime history unavailable';

/** Upper bound accepted for a recorded process count. */
export const OPENFOAM_RUNTIME_MAX_PROCESSES = 4096;

/** Safe, path-free version token accepted in observations. */
export const OPENFOAM_RUNTIME_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

/** Safe logical toolchain id accepted in a recorded selection. */
export const OPENFOAM_RUNTIME_TOOLCHAIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Where a solver attempt ran. */
export type OpenFOAMRuntimeExecutionMode = 'local' | 'ssh' | 'slurm';

/** Why a logical toolchain supplied the launch environment. */
export type OpenFOAMRuntimeSelectionProvenance = 'request' | 'project' | 'setting' | 'managed';

/** Solver distribution observed from the launching process. */
export type OpenFOAMRuntimeDistribution = 'esi' | 'foundation';

/** Closed reasons for an unavailable runtime observation. */
export type OpenFOAMRuntimeObservationReason =
    'not-reported' | 'not-collected' | 'not-run' | 'launch-failed' | 'environment-blocked' | 'record-partial';

/** One observed or explicitly unavailable runtime value. */
export type OpenFOAMRuntimeObservation =
    { status: 'observed'; value: string } | { status: 'unavailable'; reason: OpenFOAMRuntimeObservationReason };

/** One observed or explicitly unavailable solver distribution. */
export type OpenFOAMRuntimeDistributionObservation =
    { status: 'observed'; value: OpenFOAMRuntimeDistribution } | { status: 'unavailable'; reason: OpenFOAMRuntimeObservationReason };

/** The launch toolchain actually applied to one attempt. */
export type OpenFOAMRuntimeToolchain =
    | { state: 'applied'; provenance: OpenFOAMRuntimeSelectionProvenance; toolchainId?: string }
    | { state: 'ambient' }
    | { state: 'unknown' };

/** Frozen launch configuration owned by one saved attempt. */
export interface OpenFOAMRuntimeLaunch {
    /** Solver application. Absent only for a partial historical record. */
    solver?: string;
    /** Local, SSH, or Slurm execution. */
    executionMode: OpenFOAMRuntimeExecutionMode;
    /** Process count frozen for the launch. */
    processes: number;
    /** Toolchain selection applied when the launch used one. */
    toolchain: OpenFOAMRuntimeToolchain;
}

/** Observed values reported by the process that launched the solver. */
export interface OpenFOAMRuntimeObservationReport {
    version: typeof OPENFOAM_RUNTIME_PROVENANCE_VERSION;
    /** The bridge observed its own process, or a remote worker observed the job. */
    source: 'bridge' | 'remote-job';
    capturedAt: string;
    solverDistribution: OpenFOAMRuntimeDistributionObservation;
    solverVersion: OpenFOAMRuntimeObservation;
    pythonBridge: {
        pythonVersion: OpenFOAMRuntimeObservation;
        ffnVersion: OpenFOAMRuntimeObservation;
    };
}

/** Versioned runtime record owned by one saved attempt. */
export interface OpenFOAMAttemptRuntime {
    version: typeof OPENFOAM_RUNTIME_PROVENANCE_VERSION;
    /** ISO timestamp when the launch configuration was frozen. */
    capturedAt: string;
    launch: OpenFOAMRuntimeLaunch;
    /** Present once the launching process reported its environment. */
    observations?: OpenFOAMRuntimeObservationReport;
}

/** Proposed runtime used only to preview a Continue launch. */
export interface OpenFOAMRuntimeProposal {
    launch: OpenFOAMRuntimeLaunch;
    /** Current probe values; these are never stored as attempt evidence. */
    observations?: OpenFOAMRuntimeObservationReport;
}

/** Portable projection of one attempt's runtime evidence. */
export interface OpenFOAMRuntimeEvidence {
    version: typeof OPENFOAM_RUNTIME_PROVENANCE_VERSION;
    available: boolean;
    message: string;
    capturedAt?: string;
    source?: string;
    solver?: string;
    executionMode?: string;
    processes?: number;
    toolchainState?: string;
    toolchainProvenance?: string;
    toolchainId?: string;
    solverDistribution?: string;
    solverVersion?: string;
    pythonVersion?: string;
    ffnVersion?: string;
    /** Names of runtime values that were not observed, kept explicit. */
    unavailable: readonly string[];
}

/** One field in a bounded runtime comparison. */
export interface OpenFOAMRuntimeComparisonField {
    id: 'solver' | 'launcher' | 'toolchain' | 'solverDistribution' | 'solverVersion' | 'pythonBridge';
    label: string;
    original: string;
    proposed: string;
    state: 'same' | 'changed' | 'unavailable';
    /** Portable explanation when either side is unavailable. */
    detail?: string;
}

/** Bounded comparison of an original attempt with a proposed Continue launch. */
export interface OpenFOAMRuntimeComparison {
    version: typeof OPENFOAM_RUNTIME_PROVENANCE_VERSION;
    available: boolean;
    outcome: 'unchanged' | 'changed' | 'unavailable';
    fields: OpenFOAMRuntimeComparisonField[];
    changed: number;
    unavailable: number;
    message: string;
}

const EXECUTION_MODES: readonly OpenFOAMRuntimeExecutionMode[] = ['local', 'ssh', 'slurm'];
const SELECTION_PROVENANCES: readonly OpenFOAMRuntimeSelectionProvenance[] = ['request', 'project', 'setting', 'managed'];
const DISTRIBUTIONS: readonly OpenFOAMRuntimeDistribution[] = ['esi', 'foundation'];
const OBSERVATION_REASONS: readonly OpenFOAMRuntimeObservationReason[] = [
    'not-reported',
    'not-collected',
    'not-run',
    'launch-failed',
    'environment-blocked',
    'record-partial'
];

const REASON_LABELS: Record<OpenFOAMRuntimeObservationReason, string> = {
    'not-reported': 'the launching process did not report it',
    'not-collected': 'it was not collected for this attempt',
    'not-run': 'no solver process ran for this attempt',
    'launch-failed': 'the launch failed before the environment was observed',
    'environment-blocked': 'the environment check blocked the launch',
    'record-partial': 'the saved runtime record is partial'
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

function isIsoTimestamp(value: unknown): value is string {
    return typeof value === 'string' && ISO_TIMESTAMP.test(value) && Number.isFinite(Date.parse(value));
}

/** Trim a portable version token; undefined when it is unsafe to persist. */
export function normalizeOpenFOAMRuntimeVersion(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return OPENFOAM_RUNTIME_VERSION_PATTERN.test(trimmed) ? trimmed : undefined;
}

/** Normalize one logical toolchain id; undefined when it is unsafe to persist. */
export function normalizeOpenFOAMRuntimeToolchainId(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return OPENFOAM_RUNTIME_TOOLCHAIN_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

function clip(value: string, maximum = 140): string {
    return value.length <= maximum ? value : value.slice(0, maximum - 1) + '…';
}

function parseReason(value: unknown): OpenFOAMRuntimeObservationReason {
    return typeof value === 'string' && (OBSERVATION_REASONS as readonly string[]).includes(value)
        ? (value as OpenFOAMRuntimeObservationReason)
        : 'record-partial';
}

/** Parse one observed version value, keeping an unavailable state explicit. */
function parseVersionObservation(value: unknown): OpenFOAMRuntimeObservation {
    if (!isRecord(value)) {
        return { status: 'unavailable', reason: 'record-partial' };
    }
    if (value.status === 'observed') {
        const observed = normalizeOpenFOAMRuntimeVersion(value.value);
        return observed === undefined ? { status: 'unavailable', reason: 'record-partial' } : { status: 'observed', value: observed };
    }
    return { status: 'unavailable', reason: parseReason(value.reason) };
}

/** Parse one distribution value, keeping an unavailable state explicit. */
function parseDistributionObservation(value: unknown): OpenFOAMRuntimeDistributionObservation {
    if (!isRecord(value)) {
        return { status: 'unavailable', reason: 'record-partial' };
    }
    if (value.status === 'observed') {
        return typeof value.value === 'string' && (DISTRIBUTIONS as readonly string[]).includes(value.value)
            ? { status: 'observed', value: value.value as OpenFOAMRuntimeDistribution }
            : { status: 'unavailable', reason: 'record-partial' };
    }
    return { status: 'unavailable', reason: parseReason(value.reason) };
}

/** Parse one launch toolchain selection. */
export function parseOpenFOAMRuntimeToolchain(value: unknown): OpenFOAMRuntimeToolchain | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    if (value.state === 'ambient') {
        return { state: 'ambient' };
    }
    if (value.state === 'unknown') {
        return { state: 'unknown' };
    }
    if (value.state !== 'applied' || typeof value.provenance !== 'string') {
        return undefined;
    }
    if (!(SELECTION_PROVENANCES as readonly string[]).includes(value.provenance)) {
        return undefined;
    }
    const toolchainId = normalizeOpenFOAMRuntimeToolchainId(value.toolchainId);
    return {
        state: 'applied',
        provenance: value.provenance as OpenFOAMRuntimeSelectionProvenance,
        ...(toolchainId === undefined ? {} : { toolchainId })
    };
}

function parseLaunch(value: unknown): OpenFOAMRuntimeLaunch | undefined {
    if (!isRecord(value) || typeof value.executionMode !== 'string') {
        return undefined;
    }
    if (!(EXECUTION_MODES as readonly string[]).includes(value.executionMode)) {
        return undefined;
    }
    const processes = value.processes;
    if (typeof processes !== 'number' || !Number.isInteger(processes) || processes < 1 || processes > OPENFOAM_RUNTIME_MAX_PROCESSES) {
        return undefined;
    }
    const solver = normalizeOpenFOAMRuntimeVersion(value.solver);
    const toolchain = parseOpenFOAMRuntimeToolchain(value.toolchain) ?? { state: 'unknown' as const };
    return {
        ...(solver === undefined ? {} : { solver }),
        executionMode: value.executionMode as OpenFOAMRuntimeExecutionMode,
        processes,
        toolchain
    };
}

/** Create one frozen launch record with a capture timestamp. */
export function createOpenFOAMAttemptRuntime(
    launch: OpenFOAMRuntimeLaunch,
    capturedAt: string = new Date().toISOString()
): OpenFOAMAttemptRuntime {
    return { version: OPENFOAM_RUNTIME_PROVENANCE_VERSION, capturedAt, launch };
}

/** Parse a stored attempt runtime record. Returns undefined for unsupported or invalid records. */
export function parseOpenFOAMAttemptRuntime(value: unknown): OpenFOAMAttemptRuntime | undefined {
    if (!isRecord(value) || value.version !== OPENFOAM_RUNTIME_PROVENANCE_VERSION || !isIsoTimestamp(value.capturedAt)) {
        return undefined;
    }
    const launch = parseLaunch(value.launch);
    if (launch === undefined) {
        return undefined;
    }
    const observations = value.observations === undefined ? undefined : parseOpenFOAMRuntimeObservationReport(value.observations);
    return {
        version: OPENFOAM_RUNTIME_PROVENANCE_VERSION,
        capturedAt: value.capturedAt,
        launch,
        ...(observations === undefined ? {} : { observations })
    };
}

/** Parse one observation report from the launching bridge or remote worker. */
export function parseOpenFOAMRuntimeObservationReport(value: unknown): OpenFOAMRuntimeObservationReport | undefined {
    if (
        !isRecord(value) ||
        value.version !== OPENFOAM_RUNTIME_PROVENANCE_VERSION ||
        (value.source !== 'bridge' && value.source !== 'remote-job') ||
        !isIsoTimestamp(value.capturedAt)
    ) {
        return undefined;
    }
    const pythonBridge = isRecord(value.pythonBridge) ? value.pythonBridge : {};
    return {
        version: OPENFOAM_RUNTIME_PROVENANCE_VERSION,
        source: value.source,
        capturedAt: value.capturedAt,
        solverDistribution: parseDistributionObservation(value.solverDistribution),
        solverVersion: parseVersionObservation(value.solverVersion),
        pythonBridge: {
            pythonVersion: parseVersionObservation(pythonBridge.pythonVersion),
            ffnVersion: parseVersionObservation(pythonBridge.ffnVersion)
        }
    };
}

function hasObservedValue(report: OpenFOAMRuntimeObservationReport): boolean {
    return (
        report.solverDistribution.status === 'observed' ||
        report.solverVersion.status === 'observed' ||
        report.pythonBridge.pythonVersion.status === 'observed' ||
        report.pythonBridge.ffnVersion.status === 'observed'
    );
}

function reportTime(report: OpenFOAMRuntimeObservationReport): number {
    const value = Date.parse(report.capturedAt);
    return Number.isFinite(value) ? value : 0;
}

/**
 * Merge one later observation into a runtime record.
 *
 * A real observation may replace an earlier unavailable placeholder. An
 * unavailable report never replaces an observed value, so a later status poll
 * cannot erase an observation that arrived first.
 */
export function mergeOpenFOAMRuntimeObservations(
    runtime: OpenFOAMAttemptRuntime,
    next: OpenFOAMRuntimeObservationReport
): OpenFOAMAttemptRuntime {
    const existing = runtime.observations;
    if (existing === undefined) {
        return { ...runtime, observations: next };
    }
    const existingObserved = hasObservedValue(existing);
    const nextObserved = hasObservedValue(next);
    if (existingObserved && !nextObserved) {
        return runtime;
    }
    if (nextObserved && !existingObserved) {
        return { ...runtime, observations: next };
    }
    return reportTime(next) >= reportTime(existing) ? { ...runtime, observations: next } : runtime;
}

/** Build one explicit all-unavailable observation report. */
export function unavailableOpenFOAMRuntimeObservations(
    reason: OpenFOAMRuntimeObservationReason,
    source: 'bridge' | 'remote-job',
    capturedAt: string = new Date().toISOString()
): OpenFOAMRuntimeObservationReport {
    return {
        version: OPENFOAM_RUNTIME_PROVENANCE_VERSION,
        source,
        capturedAt,
        solverDistribution: { status: 'unavailable', reason },
        solverVersion: { status: 'unavailable', reason },
        pythonBridge: {
            pythonVersion: { status: 'unavailable', reason },
            ffnVersion: { status: 'unavailable', reason }
        }
    };
}

function formatToolchain(toolchain: OpenFOAMRuntimeToolchain): string {
    if (toolchain.state === 'ambient') {
        return 'Ambient OpenFOAM';
    }
    if (toolchain.state === 'unknown') {
        return 'Unavailable';
    }
    return toolchain.toolchainId === undefined ? toolchain.provenance : toolchain.provenance + ' · ' + toolchain.toolchainId;
}

function formatLauncher(launch: OpenFOAMRuntimeLaunch): string {
    const mode = launch.executionMode === 'ssh' ? 'SSH' : launch.executionMode === 'slurm' ? 'Slurm' : 'Local';
    return mode + ' · ' + launch.processes + (launch.processes === 1 ? ' process' : ' processes');
}

function formatObservation(observation: OpenFOAMRuntimeObservation | undefined): string | undefined {
    return observation?.status === 'observed' ? observation.value : undefined;
}

function formatDistribution(observation: OpenFOAMRuntimeDistributionObservation | undefined): string | undefined {
    return observation?.status === 'observed' ? observation.value : undefined;
}

/** Compact, portable one-line attempt runtime summary. */
export function openFOAMRuntimeSummary(runtime: OpenFOAMAttemptRuntime | undefined): string {
    if (runtime === undefined) {
        return OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE;
    }
    const parts: string[] = [];
    if (runtime.launch.solver !== undefined) {
        parts.push(runtime.launch.solver);
    }
    parts.push(formatLauncher(runtime.launch));
    if (runtime.launch.toolchain.state === 'applied') {
        parts.push(formatToolchain(runtime.launch.toolchain));
    }
    const distribution = formatDistribution(runtime.observations?.solverDistribution);
    const version = formatObservation(runtime.observations?.solverVersion);
    if (distribution !== undefined && version !== undefined) {
        parts.push(distribution.toUpperCase() + ' ' + version);
    } else if (version !== undefined) {
        parts.push('OpenFOAM ' + version);
    }
    return clip(parts.join(' · '), 180);
}

/**
 * Project one runtime record into portable evidence.
 *
 * The input is already normalized by {@link parseOpenFOAMAttemptRuntime}; the
 * projection repeats only allow-listed, path-free values so reports and exports
 * never carry a machine path, host, user, alias, credential, or raw environment.
 */
export function toOpenFOAMRuntimeEvidence(runtime: OpenFOAMAttemptRuntime | undefined): OpenFOAMRuntimeEvidence {
    if (runtime === undefined) {
        return {
            version: OPENFOAM_RUNTIME_PROVENANCE_VERSION,
            available: false,
            message: OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE,
            unavailable: ['runtime']
        };
    }
    const unavailable: string[] = [];
    const distribution = formatDistribution(runtime.observations?.solverDistribution);
    if (distribution === undefined) {
        unavailable.push('solverDistribution');
    }
    const solverVersion = formatObservation(runtime.observations?.solverVersion);
    if (solverVersion === undefined) {
        unavailable.push('solverVersion');
    }
    const pythonVersion = formatObservation(runtime.observations?.pythonBridge.pythonVersion);
    if (pythonVersion === undefined) {
        unavailable.push('pythonVersion');
    }
    const ffnVersion = formatObservation(runtime.observations?.pythonBridge.ffnVersion);
    if (ffnVersion === undefined) {
        unavailable.push('ffnVersion');
    }
    if (runtime.launch.solver === undefined) {
        unavailable.push('solver');
    }
    if (runtime.launch.toolchain.state === 'unknown') {
        unavailable.push('toolchain');
    }
    const toolchain = runtime.launch.toolchain;
    return {
        version: OPENFOAM_RUNTIME_PROVENANCE_VERSION,
        available: true,
        message:
            runtime.observations === undefined
                ? 'Launch configuration recorded; runtime observations are unavailable.'
                : hasObservedValue(runtime.observations)
                  ? 'Runtime observations recorded from the launching process.'
                  : 'Launch configuration recorded; the launching process reported no runtime values.',
        capturedAt: runtime.capturedAt,
        ...(runtime.observations === undefined ? {} : { source: runtime.observations.source }),
        ...(runtime.launch.solver === undefined ? {} : { solver: runtime.launch.solver }),
        executionMode: runtime.launch.executionMode,
        processes: runtime.launch.processes,
        toolchainState: toolchain.state,
        ...(toolchain.state === 'applied'
            ? {
                  toolchainProvenance: toolchain.provenance,
                  ...(toolchain.toolchainId === undefined ? {} : { toolchainId: toolchain.toolchainId })
              }
            : {}),
        ...(distribution === undefined ? {} : { solverDistribution: distribution }),
        ...(solverVersion === undefined ? {} : { solverVersion }),
        ...(pythonVersion === undefined ? {} : { pythonVersion }),
        ...(ffnVersion === undefined ? {} : { ffnVersion }),
        unavailable
    };
}

interface FieldSide {
    state: 'available' | 'unavailable';
    text: string;
    detail?: string;
}

function available(text: string): FieldSide {
    return { state: 'available', text };
}

function unavailable(detail: string): FieldSide {
    return { state: 'unavailable', text: 'Unavailable', detail };
}

function reasonDetail(reason: OpenFOAMRuntimeObservationReason, side: 'original' | 'proposed'): string {
    const label = REASON_LABELS[reason];
    return side === 'original'
        ? 'The original attempt did not record this value because ' + label + '.'
        : 'The proposed runtime does not provide this value before launch (' + label + ').';
}

function observationSide(
    observation: OpenFOAMRuntimeObservation | undefined,
    side: 'original' | 'proposed',
    missingDetail: string
): FieldSide {
    if (observation === undefined) {
        return unavailable(missingDetail);
    }
    if (observation.status === 'unavailable') {
        return unavailable(reasonDetail(observation.reason, side));
    }
    return available(observation.value);
}

function distributionSide(
    observation: OpenFOAMRuntimeDistributionObservation | undefined,
    side: 'original' | 'proposed',
    missingDetail: string
): FieldSide {
    if (observation === undefined) {
        return unavailable(missingDetail);
    }
    if (observation.status === 'unavailable') {
        return unavailable(reasonDetail(observation.reason, side));
    }
    return available(observation.value);
}

function toolchainSide(toolchain: OpenFOAMRuntimeToolchain): FieldSide {
    return toolchain.state === 'unknown'
        ? unavailable('The toolchain selection was not recorded for this runtime.')
        : available(formatToolchain(toolchain));
}

function comparisonField(
    id: OpenFOAMRuntimeComparisonField['id'],
    label: string,
    original: FieldSide,
    proposed: FieldSide
): OpenFOAMRuntimeComparisonField {
    if (original.state === 'unavailable' || proposed.state === 'unavailable') {
        const details = [
            original.state === 'unavailable' ? original.detail : undefined,
            proposed.state === 'unavailable' ? proposed.detail : undefined
        ]
            .filter((detail): detail is string => detail !== undefined)
            .join(' ');
        return {
            id,
            label,
            original: original.text,
            proposed: proposed.text,
            state: 'unavailable',
            ...(details.length === 0 ? {} : { detail: clip(details, 280) })
        };
    }
    return {
        id,
        label,
        original: clip(original.text, 120),
        proposed: clip(proposed.text, 120),
        state: original.text === proposed.text ? 'same' : 'changed'
    };
}

function pythonBridgeSide(report: OpenFOAMRuntimeObservationReport | undefined, side: 'original' | 'proposed'): FieldSide {
    if (report === undefined) {
        return unavailable(
            side === 'original'
                ? 'The original attempt did not record Python bridge observations.'
                : 'The proposed runtime has no Python bridge observation before launch.'
        );
    }
    const python = report.pythonBridge.pythonVersion;
    const ffn = report.pythonBridge.ffnVersion;
    const text =
        'Python ' +
        (python.status === 'observed' ? python.value : 'unavailable') +
        ' · foamForNuclear ' +
        (ffn.status === 'observed' ? ffn.value : 'unavailable');
    if (python.status === 'unavailable' || ffn.status === 'unavailable') {
        const reason = python.status === 'unavailable' ? python.reason : ffn.status === 'unavailable' ? ffn.reason : 'record-partial';
        return { state: 'unavailable', text, detail: reasonDetail(reason, side) };
    }
    return available(text);
}

/**
 * Compare an original attempt's observed runtime with a proposed Continue
 * launch. The model never launches anything and never rewrites historical
 * evidence; the caller keeps the existing explicit Continue action.
 */
export function compareOpenFOAMRuntime(
    original: OpenFOAMAttemptRuntime | undefined,
    proposed: OpenFOAMRuntimeProposal
): OpenFOAMRuntimeComparison {
    if (original === undefined) {
        return {
            version: OPENFOAM_RUNTIME_PROVENANCE_VERSION,
            available: false,
            outcome: 'unavailable',
            fields: [],
            changed: 0,
            unavailable: 0,
            message: OPENFOAM_RUNTIME_HISTORY_UNAVAILABLE
        };
    }
    const originalReport = original.observations;
    const proposedReport = proposed.observations;
    const missingOriginal = 'The original attempt did not record runtime observations.';
    const missingProposed = 'The proposed runtime has no observation before launch.';
    const fields: OpenFOAMRuntimeComparisonField[] = [
        comparisonField(
            'solver',
            'Solver',
            original.launch.solver === undefined
                ? unavailable('The original attempt did not record a solver.')
                : available(original.launch.solver),
            proposed.launch.solver === undefined ? unavailable('The proposed launch has no solver.') : available(proposed.launch.solver)
        ),
        comparisonField('launcher', 'Launcher', available(formatLauncher(original.launch)), available(formatLauncher(proposed.launch))),
        comparisonField('toolchain', 'Toolchain', toolchainSide(original.launch.toolchain), toolchainSide(proposed.launch.toolchain)),
        comparisonField(
            'solverDistribution',
            'OpenFOAM distribution',
            distributionSide(originalReport?.solverDistribution, 'original', missingOriginal),
            distributionSide(proposedReport?.solverDistribution, 'proposed', missingProposed)
        ),
        comparisonField(
            'solverVersion',
            'OpenFOAM version',
            observationSide(originalReport?.solverVersion, 'original', missingOriginal),
            observationSide(proposedReport?.solverVersion, 'proposed', missingProposed)
        ),
        comparisonField(
            'pythonBridge',
            'Python bridge',
            pythonBridgeSide(originalReport, 'original'),
            pythonBridgeSide(proposedReport, 'proposed')
        )
    ];
    const changed = fields.filter(({ state }) => state === 'changed').length;
    const unavailableFields = fields.filter(({ state }) => state === 'unavailable').length;
    const outcome = changed > 0 ? 'changed' : 'unchanged';
    const message =
        outcome === 'changed'
            ? 'The proposed runtime differs from the original attempt.'
            : unavailableFields > 0
              ? 'No recorded runtime difference; some values remain unavailable.'
              : 'No recorded runtime difference.';
    return {
        version: OPENFOAM_RUNTIME_PROVENANCE_VERSION,
        available: true,
        outcome,
        fields,
        changed,
        unavailable: unavailableFields,
        message
    };
}
