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
 * Pure view model for the OpenFOAM toolchain picker.
 *
 * The model normalizes machine-local `NukeToolchainDescriptor` records into
 * Registered and Detected groups, derives health/provenance/version labels,
 * and gates every action with a visible reason. It never discovers, probes,
 * registers, or removes anything; the panel forwards the enabled action to
 * its host.
 *
 * The provider marks discovery-only candidates with `payload.detected: true`
 * (or `payload.registered: false`). A persisted manifest omits the hint and is
 * treated as Registered.
 *
 * A live Validate result is authoritative for its row. Failing that, the
 * shared environment-check snapshot supplies health only to a row whose
 * recorded `etc/bashrc` the snapshot actually probed; its source is reported
 * as `environment-check` so it never reads as a toolchain validation. The
 * active row without either stays unchecked, even when its registered record
 * was ready in an earlier session.
 *
 * @module openfoam-studio/browser/widgets
 */

import {
    isValidNukeToolchainDescriptor,
    type NukeToolchainBackend,
    type NukeToolchainDescriptor,
    type NukeToolchainFinding,
    type NukeToolchainHealthResult,
    type NukeToolchainHealthState,
    type NukeToolchainPlatform,
    type NukeToolchainResolution
} from 'nuke-core/lib/common';
import { isManagedOpenFOAMToolchain, mapOpenFOAMEnvironmentToHealth } from '../../common/openfoam-toolchain';
import type { FfnEnvironmentStatus } from '../../common/openfoam-studio-protocol';

/** Provider id owned by OpenFOAM Studio. */
export const OPENFOAM_TOOLCHAIN_PROVIDER = 'openfoam-studio';

/** User-level managed root for provider-owned toolchain manifests. */
export const OPENFOAM_TOOLCHAIN_MANAGED_ROOT = '~/.nuke-ide/toolchains/openfoam-studio';

/** Payload key a provider sets on discovery-only candidates. */
export const OPENFOAM_TOOLCHAIN_DETECTED_PAYLOAD_KEY = 'detected';

/** Visual tone shared by badges and inline hints. */
export type OpenFOAMToolchainTone = 'ok' | 'warning' | 'error' | 'muted' | 'info';

/** Candidate group shown by the panel. */
export type OpenFOAMToolchainGroupId = 'registered' | 'detected';

/**
 * Where a row's displayed health came from.
 *
 * `validate` is a live toolchain Validate result, `environment-check` is the
 * shared environment probe attributed by matching `etc/bashrc`, `recorded`
 * is the persisted manifest health of a non-active row, and `none` means no
 * live result backs the row.
 */
export type OpenFOAMToolchainHealthSource = 'validate' | 'environment-check' | 'recorded' | 'none';

/** One enabled or blocked panel action. */
export type OpenFOAMToolchainActionId = 'validate' | 'use-for-project' | 'use-globally' | 'remove' | 'register';

/** Labels used for status and selection badges. */
export const OPENFOAM_TOOLCHAIN_STATUS_LABELS = {
    current: 'Active',
    selected: 'Selected',
    project: 'Project pin',
    detected: 'Not registered',
    registered: 'Registered'
} as const;

/** Tones paired with the status badges. */
export const OPENFOAM_TOOLCHAIN_STATUS_TONES: Record<keyof typeof OPENFOAM_TOOLCHAIN_STATUS_LABELS, 'info' | 'warning' | 'muted'> = {
    current: 'info',
    selected: 'info',
    project: 'info',
    detected: 'warning',
    registered: 'muted'
};

const ACTION_LABELS: Record<OpenFOAMToolchainActionId, string> = {
    validate: 'Validate',
    'use-for-project': 'Use for this project',
    'use-globally': 'Use globally',
    remove: 'Remove',
    register: 'Register'
};

const VERSION_LABELS: Record<string, string> = {
    openfoam: 'OpenFOAM',
    openfoamversion: 'OpenFOAM',
    ffn: 'foamForNuclear',
    ffnversion: 'foamForNuclear',
    foamfornuclear: 'foamForNuclear',
    foamfornuclearversion: 'foamForNuclear',
    'foam-for-nuclear': 'foamForNuclear',
    foamlib: 'foamlib',
    foamlibversion: 'foamlib',
    genfoam: 'GeN-Foam',
    genfoamversion: 'GeN-Foam',
    'gen-foam': 'GeN-Foam',
    offbeat: 'OFFBEAT',
    offbeatversion: 'OFFBEAT',
    openmc: 'OpenMC',
    openmcversion: 'OpenMC',
    mpi: 'MPI'
};

const VERSION_ORDER = [
    'openfoam',
    'openfoamversion',
    'ffn',
    'ffnversion',
    'foamfornuclear',
    'foamfornuclearversion',
    'foam-for-nuclear',
    'foamlib',
    'foamlibversion',
    'genfoam',
    'genfoamversion',
    'gen-foam',
    'offbeat',
    'offbeatversion',
    'openmc',
    'openmcversion',
    'mpi'
];

const BACKEND_LABELS: Record<string, string> = {
    local: 'Local',
    wsl: 'WSL',
    container: 'Container',
    ssh: 'SSH',
    slurm: 'Slurm'
};

const OS_LABELS: Record<string, string> = {
    linux: 'Linux',
    darwin: 'macOS',
    win32: 'Windows'
};

/** One tool-specific version row. */
export interface OpenFOAMToolchainVersionEntry {
    key: string;
    label: string;
    version: string;
}

/** Platform/backend compatibility for this host. */
export interface OpenFOAMToolchainCompatibility {
    compatible: boolean;
    /** macOS local toolchains stay registration-only until the build is qualified. */
    registrationOnly: boolean;
    reason?: string;
}

/** One action state with the reason shown when it is blocked. */
export interface OpenFOAMToolchainActionState {
    id: OpenFOAMToolchainActionId;
    label: string;
    enabled: boolean;
    reason?: string;
}

/** Every action the panel can offer for one candidate. */
export type OpenFOAMToolchainActions = Record<OpenFOAMToolchainActionId, OpenFOAMToolchainActionState>;

/** Inputs that gate per-candidate actions. */
export interface OpenFOAMToolchainActionContext {
    provider?: string;
    currentId?: string;
    projectToolchainId?: string;
    busy?: boolean;
    detected?: boolean;
    /** Effective health for this candidate; defaults to the descriptor's recorded state. */
    health?: NukeToolchainHealthState;
    hostPlatform?: NukeToolchainPlatform;
}

/** Flattened health finding shown under the active toolchain. */
export interface OpenFOAMToolchainFindingView {
    severity: NukeToolchainFinding['severity'];
    code: string;
    message: string;
    path?: string;
}

/** One normalized candidate row. */
export interface OpenFOAMToolchainView {
    descriptor: NukeToolchainDescriptor;
    id: string;
    label: string;
    valid: boolean;
    detected: boolean;
    /** True when the tree belongs to the provider-managed toolchain root. */
    managed: boolean;
    group: OpenFOAMToolchainGroupId;
    current: boolean;
    selected: boolean;
    projectPinned: boolean;
    health: NukeToolchainHealthState;
    healthLabel: string;
    healthTone: OpenFOAMToolchainTone;
    healthSource: OpenFOAMToolchainHealthSource;
    checkedAt?: string;
    healthDetail: string;
    ready: boolean;
    versions: readonly OpenFOAMToolchainVersionEntry[];
    versionsLabel: string;
    platformLabel: string;
    backendLabel: string;
    platformBackendLabel: string;
    rootLabel: string;
    bashrcLabel: string;
    licenseLabel: string;
    compatibility: OpenFOAMToolchainCompatibility;
    warnings: readonly string[];
    findings: readonly OpenFOAMToolchainFindingView[];
    actions: OpenFOAMToolchainActions;
}

/** One group of candidates. */
export interface OpenFOAMToolchainGroup {
    id: OpenFOAMToolchainGroupId;
    title: string;
    toolchains: readonly OpenFOAMToolchainView[];
}

/** Active toolchain summary, including the unresolved state. */
export interface OpenFOAMToolchainActive {
    id?: string;
    present: boolean;
    label: string;
    view?: OpenFOAMToolchainView;
    provenance?: NukeToolchainResolution['provenance'];
    provenanceLabel: string;
    provenanceTone: OpenFOAMToolchainTone;
    health: NukeToolchainHealthState;
    healthLabel: string;
    healthTone: OpenFOAMToolchainTone;
    healthSource: OpenFOAMToolchainHealthSource;
    checkedAt?: string;
    versionsLabel: string;
    platformBackendLabel: string;
    rootLabel?: string;
    bashrcLabel?: string;
    licenseLabel?: string;
    warnings: readonly string[];
    findings: readonly OpenFOAMToolchainFindingView[];
    /** True only for a compatible toolchain whose current health result is ready. */
    ready: boolean;
    summary: string;
}

/** Full panel model. */
export interface OpenFOAMToolchainModel {
    active: OpenFOAMToolchainActive;
    groups: readonly OpenFOAMToolchainGroup[];
    registered: readonly OpenFOAMToolchainView[];
    detected: readonly OpenFOAMToolchainView[];
    totalCount: number;
    registeredCount: number;
    detectedCount: number;
    empty: boolean;
    registerExisting: OpenFOAMToolchainActionState;
}

/** Model inputs mirroring the panel props plus the host platform. */
export interface OpenFOAMToolchainModelInput {
    toolchains: readonly NukeToolchainDescriptor[];
    currentId?: string;
    selectedId?: string;
    projectToolchainId?: string;
    health?: NukeToolchainHealthResult;
    /**
     * Latest shared environment-check snapshot (the Case card probe). It is
     * attributed only to a row whose recorded `etc/bashrc` matches the
     * snapshot's probed source script; a Validate result for the row wins.
     */
    environmentStatus?: FfnEnvironmentStatus;
    provenance?: NukeToolchainResolution['provenance'];
    busy?: boolean;
    /** Backend platform when the host knows it; the panel leaves it unset rather than guessing from the browser. */
    hostPlatform?: NukeToolchainPlatform;
    provider?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function payloadBoolean(payload: unknown, key: string): boolean | undefined {
    if (!isRecord(payload)) {
        return undefined;
    }
    const value = payload[key];
    return typeof value === 'boolean' ? value : undefined;
}

/** Normalize the architecture label and comparison key. */
function normalizedArch(arch: string | undefined): string {
    const value = (arch ?? '').trim().toLowerCase();
    switch (value) {
        case 'amd64':
        case 'x64':
        case 'x86_64':
            return 'x86_64';
        case 'aarch64':
        case 'arm64':
            return 'arm64';
        case 'ia32':
        case 'x86':
            return 'x86';
        default:
            return value === '' ? 'unknown' : value;
    }
}

/** Friendly architecture label. */
export function formatOpenFOAMArch(arch: string | undefined): string {
    const normalized = normalizedArch(arch);
    return normalized === 'unknown' ? 'unknown architecture' : normalized;
}

/** Human platform label, for example `Linux x86_64`. */
export function formatOpenFOAMPlatform(platform: NukeToolchainPlatform | undefined): string {
    if (platform === undefined || typeof platform.os !== 'string' || typeof platform.arch !== 'string') {
        return 'Unknown platform';
    }
    const os = OS_LABELS[platform.os] ?? platform.os;
    const abi = safeString(platform.abi);
    return `${os} ${formatOpenFOAMArch(platform.arch)}${abi === undefined ? '' : ` (${abi})`}`;
}

/** Human backend label. */
export function formatOpenFOAMBackend(backend: NukeToolchainBackend | string | undefined): string {
    return (typeof backend === 'string' ? BACKEND_LABELS[backend] : undefined) ?? 'Unknown backend';
}

/** Platform and backend on one line. */
export function formatOpenFOAMPlatformBackend(descriptor: Pick<NukeToolchainDescriptor, 'platform' | 'backend'> | undefined): string {
    if (descriptor === undefined) {
        return 'Unknown platform';
    }
    return `${formatOpenFOAMPlatform(descriptor.platform)} · ${formatOpenFOAMBackend(descriptor.backend)}`;
}

/** Sort version rows with the OpenFOAM core first, then the provider extras. */
export function openFOAMToolchainVersionEntries(versions: Record<string, string> | undefined): OpenFOAMToolchainVersionEntry[] {
    if (!isRecord(versions)) {
        return [];
    }
    const entries: OpenFOAMToolchainVersionEntry[] = [];
    for (const [key, value] of Object.entries(versions)) {
        const trimmedKey = key.trim();
        const version = safeString(value);
        if (trimmedKey === '' || version === undefined) {
            continue;
        }
        const normalizedKey = trimmedKey.toLowerCase();
        entries.push({
            key: normalizedKey,
            label: VERSION_LABELS[normalizedKey] ?? trimmedKey,
            version
        });
    }
    return entries.sort((left, right) => {
        const leftIndex = VERSION_ORDER.indexOf(left.key);
        const rightIndex = VERSION_ORDER.indexOf(right.key);
        if (leftIndex !== rightIndex) {
            return (leftIndex < 0 ? Number.MAX_SAFE_INTEGER : leftIndex) - (rightIndex < 0 ? Number.MAX_SAFE_INTEGER : rightIndex);
        }
        return left.label.localeCompare(right.label) || left.key.localeCompare(right.key);
    });
}

/** Provider versions line, or an explicit missing-version label. */
export function formatOpenFOAMToolchainVersions(versions: Record<string, string> | undefined): string {
    const entries = openFOAMToolchainVersionEntries(versions);
    if (entries.length === 0) {
        return 'Version not recorded';
    }
    return entries.map((entry) => `${entry.label} ${entry.version}`).join(' · ');
}

/** Health label used by the panel and cards. */
export function openFOAMToolchainHealthLabel(state: NukeToolchainHealthState): string {
    switch (state) {
        case 'ready':
            return 'Ready';
        case 'incomplete':
            return 'Incomplete';
        case 'broken':
            return 'Broken';
        case 'incompatible':
            return 'Incompatible';
        default:
            return 'Not checked';
    }
}

/** Health tone used by badges and inline hints. */
export function openFOAMToolchainHealthTone(state: NukeToolchainHealthState): OpenFOAMToolchainTone {
    switch (state) {
        case 'ready':
            return 'ok';
        case 'incomplete':
            return 'warning';
        case 'broken':
        case 'incompatible':
            return 'error';
        default:
            return 'muted';
    }
}

/** Provenance label for the active toolchain. */
export function openFOAMProvenanceLabel(provenance: NukeToolchainResolution['provenance'] | undefined): string {
    switch (provenance) {
        case 'request':
            return 'Requested';
        case 'project':
            return 'Project pin';
        case 'setting':
            return 'Global selection';
        case 'managed':
            return 'Managed selection';
        case 'detected':
            return 'Detected fallback';
        case 'inherited':
            return 'Inherited environment';
        default:
            return 'Not resolved';
    }
}

/** Provenance tone: explicit choices read stronger than inherited fallbacks. */
export function openFOAMProvenanceTone(provenance: NukeToolchainResolution['provenance'] | undefined): OpenFOAMToolchainTone {
    switch (provenance) {
        case 'project':
        case 'setting':
        case 'request':
            return 'info';
        case 'managed':
            return 'ok';
        case 'detected':
            return 'warning';
        default:
            return 'muted';
    }
}

/** True when a descriptor came from discovery rather than a persisted manifest. */
export function openFOAMToolchainIsDetected(descriptor: Pick<NukeToolchainDescriptor, 'payload'> | undefined): boolean {
    const payload = descriptor?.payload;
    const detected = payloadBoolean(payload, OPENFOAM_TOOLCHAIN_DETECTED_PAYLOAD_KEY);
    if (detected !== undefined) {
        return detected;
    }
    const providerDetected = payloadBoolean(payload, 'openfoamDetected');
    if (providerDetected !== undefined) {
        return providerDetected;
    }
    const registered = payloadBoolean(payload, 'registered');
    if (registered !== undefined) {
        return !registered;
    }
    return isRecord(payload) && (payload.registration === 'detected' || payload.origin === 'detected');
}

/** Resolve the OpenFOAM `etc/bashrc` source script recorded by a descriptor. */
export function openFOAMToolchainBashrc(descriptor: NukeToolchainDescriptor): string | undefined {
    if (!isRecord(descriptor.paths)) {
        return undefined;
    }
    return safeString(descriptor.paths.bashrc);
}

/** True when this provider needs a POSIX source script for validation and runs. */
function requiresBashrc(descriptor: NukeToolchainDescriptor): boolean {
    return descriptor.backend !== 'container';
}

/**
 * OpenFOAM-specific compatibility policy on top of the generic platform check.
 *
 * Native Linux is supported. macOS local toolchains stay registration-only
 * until the native build is qualified. Windows requires WSL or a container.
 * SSH/Slurm descriptors are validated on the remote host, and container
 * descriptors carry their own command prefix. A host platform is optional:
 * the panel omits it because a browser frontend can run on a different OS than
 * the IDE backend, and provider validation reports that mismatch as
 * `incompatible` instead.
 */
export function openFOAMToolchainCompatibility(
    descriptor: NukeToolchainDescriptor,
    hostPlatform: NukeToolchainPlatform | undefined
): OpenFOAMToolchainCompatibility {
    if (!isValidNukeToolchainDescriptor(descriptor)) {
        return { compatible: false, registrationOnly: false, reason: 'The toolchain descriptor is invalid.' };
    }
    const platform = descriptor.platform;
    if (descriptor.backend === 'container' || descriptor.backend === 'ssh' || descriptor.backend === 'slurm') {
        return { compatible: true, registrationOnly: false };
    }
    if (descriptor.backend === 'wsl') {
        if (platform.os !== 'linux') {
            return {
                compatible: false,
                registrationOnly: false,
                reason: 'A WSL toolchain must record its Linux guest platform.'
            };
        }
        if (hostPlatform === undefined) {
            return { compatible: true, registrationOnly: false };
        }
        if (hostPlatform.os !== 'win32') {
            return {
                compatible: false,
                registrationOnly: false,
                reason: 'WSL toolchains require a Windows host. Register the Linux installation directly on this machine.'
            };
        }
        if (normalizedArch(platform.arch) !== normalizedArch(hostPlatform.arch)) {
            return {
                compatible: false,
                registrationOnly: false,
                reason: `The WSL toolchain records ${formatOpenFOAMArch(platform.arch)} but this host runs ${formatOpenFOAMArch(
                    hostPlatform.arch
                )}.`
            };
        }
        return { compatible: true, registrationOnly: false };
    }
    if (hostPlatform !== undefined) {
        if (hostPlatform.os === 'win32') {
            return {
                compatible: false,
                registrationOnly: false,
                reason: 'Windows cannot source a POSIX OpenFOAM etc/bashrc. Use a WSL or container toolchain instead.'
            };
        }
        // Browser architecture detection is unreliable on Apple Silicon
        // (Chromium reports MacIntel), so a macOS host compares the OS only and
        // keeps the toolchain registration-only until validation reports the ABI.
        const archMismatch = hostPlatform.os !== 'darwin' && normalizedArch(platform.arch) !== normalizedArch(hostPlatform.arch);
        if (archMismatch || platform.os !== hostPlatform.os) {
            return {
                compatible: false,
                registrationOnly: false,
                reason: `This toolchain targets ${formatOpenFOAMPlatform(platform)}, but this IDE runs on ${formatOpenFOAMPlatform(
                    hostPlatform
                )}.`
            };
        }
    }
    if (platform.os === 'win32') {
        return {
            compatible: false,
            registrationOnly: false,
            reason: 'Windows cannot source a POSIX OpenFOAM etc/bashrc. Use a WSL or container toolchain instead.'
        };
    }
    if (platform.os === 'darwin') {
        return {
            compatible: true,
            registrationOnly: true,
            reason: 'macOS registration is available, but OpenFOAM solver runs are not qualified on macOS yet.'
        };
    }
    return { compatible: true, registrationOnly: false };
}

function action(id: OpenFOAMToolchainActionId, enabled: boolean, reason?: string): OpenFOAMToolchainActionState {
    return {
        id,
        label: ACTION_LABELS[id],
        enabled,
        ...(reason === undefined ? {} : { reason })
    };
}

function commonActionBlockers(
    descriptor: NukeToolchainDescriptor,
    context: OpenFOAMToolchainActionContext
): { valid: boolean; detected: boolean; blocker?: string } {
    const valid = isValidNukeToolchainDescriptor(descriptor);
    const detected = context.detected ?? openFOAMToolchainIsDetected(descriptor);
    if (context.busy === true) {
        return { valid, detected, blocker: 'Wait for the current toolchain operation to finish.' };
    }
    if (!valid) {
        return { valid, detected, blocker: 'The toolchain descriptor is incomplete or invalid. Register the installation again.' };
    }
    const provider = context.provider ?? OPENFOAM_TOOLCHAIN_PROVIDER;
    if (descriptor.provider !== provider) {
        return {
            valid,
            detected,
            blocker: `This toolchain belongs to ${descriptor.provider}; OpenFOAM Studio operates only on ${provider} toolchains.`
        };
    }
    const compatibility = openFOAMToolchainCompatibility(descriptor, context.hostPlatform);
    if (!compatibility.compatible) {
        return { valid, detected, blocker: compatibility.reason ?? 'This toolchain is not compatible with this host.' };
    }
    if (requiresBashrc(descriptor) && openFOAMToolchainBashrc(descriptor) === undefined) {
        return {
            valid,
            detected,
            blocker: 'The descriptor does not include an OpenFOAM etc/bashrc source script. Register the installation with its etc/bashrc.'
        };
    }
    return { valid, detected };
}

/**
 * Gate every candidate action.
 *
 * Validate is available for a compatible registered descriptor. Register is
 * available only for detected candidates. Pinning actions require a ready
 * health result, and Remove refuses the active or project-pinned entry.
 */
export function openFOAMToolchainActions(
    descriptor: NukeToolchainDescriptor,
    context: OpenFOAMToolchainActionContext = {}
): OpenFOAMToolchainActions {
    const { detected, blocker } = commonActionBlockers(descriptor, context);
    if (blocker !== undefined) {
        const blocked = (['validate', 'use-for-project', 'use-globally', 'remove', 'register'] as const).map((id) =>
            action(id, false, blocker)
        );
        return Object.fromEntries(blocked.map((state) => [state.id, state])) as OpenFOAMToolchainActions;
    }
    const health = context.health ?? descriptor.health;
    const compatibility = openFOAMToolchainCompatibility(descriptor, context.hostPlatform);
    const isCurrent = context.currentId !== undefined && descriptor.id === context.currentId;
    const projectPinned = context.projectToolchainId !== undefined && descriptor.id === context.projectToolchainId;
    const registrationOnlyReason = compatibility.registrationOnly ? compatibility.reason : undefined;
    const useBlocker = detected
        ? 'Register this detected toolchain before using it for a project or globally.'
        : registrationOnlyReason !== undefined
          ? registrationOnlyReason
          : health === 'incompatible'
            ? 'The last validation reported an incompatible platform or ABI. Review the findings before retrying.'
            : health !== 'ready'
              ? 'Validate this toolchain and resolve its findings before selecting it.'
              : undefined;

    return {
        validate: action('validate', !detected, detected ? 'Register this detected toolchain before validating it.' : undefined),
        'use-for-project': action(
            'use-for-project',
            useBlocker === undefined && !projectPinned,
            projectPinned ? 'This project already pins this toolchain.' : useBlocker
        ),
        'use-globally': action('use-globally', useBlocker === undefined, useBlocker),
        remove: action(
            'remove',
            !detected && !isCurrent && !projectPinned,
            detected
                ? 'Detected installations are not registered yet. Register this toolchain to manage it here.'
                : isCurrent
                  ? 'Switch the active toolchain before removing it.'
                  : projectPinned
                    ? 'This project pins the toolchain. Pin another toolchain before removing it.'
                    : undefined
        ),
        register: action(
            'register',
            detected,
            detected ? undefined : 'This toolchain is already registered. Use Register existing… for another installation.'
        )
    };
}

function compareToolchains(left: OpenFOAMToolchainView, right: OpenFOAMToolchainView): number {
    if (left.current !== right.current) {
        return left.current ? -1 : 1;
    }
    if (left.projectPinned !== right.projectPinned) {
        return left.projectPinned ? -1 : 1;
    }
    return left.label.localeCompare(right.label) || left.id.localeCompare(right.id);
}

function findingView(finding: NukeToolchainFinding): OpenFOAMToolchainFindingView {
    return {
        severity: finding.severity,
        code: finding.code,
        message: finding.message,
        ...(finding.path === undefined ? {} : { path: finding.path })
    };
}

function invalidFinding(): OpenFOAMToolchainFindingView {
    return {
        severity: 'error',
        code: 'nuke.toolchain-invalid-descriptor',
        message: 'The toolchain descriptor is incomplete or uses an unsupported schema version.'
    };
}

function displayId(descriptor: NukeToolchainDescriptor): string {
    return safeString((descriptor as { id?: unknown } | null | undefined)?.id) ?? '(unknown id)';
}

function displayLabel(descriptor: NukeToolchainDescriptor, valid: boolean): string {
    const label = safeString((descriptor as { label?: unknown } | null | undefined)?.label);
    return label ?? (valid ? 'Unnamed toolchain' : 'Invalid toolchain');
}

function buildView(
    descriptor: NukeToolchainDescriptor,
    input: OpenFOAMToolchainModelInput,
    healthTargetId: string | undefined
): OpenFOAMToolchainView {
    const valid = isValidNukeToolchainDescriptor(descriptor);
    const id = displayId(descriptor);
    const detected = openFOAMToolchainIsDetected(descriptor);
    const current = input.currentId !== undefined && id === input.currentId;
    const selected = input.selectedId !== undefined && id === input.selectedId;
    const projectPinned = input.projectToolchainId !== undefined && id === input.projectToolchainId;
    // The latest validation belongs to the selected row, or to the active row
    // when there is no valid selection. A live check is authoritative. Failing
    // that, the shared environment-check snapshot counts only for the row
    // whose recorded source script it probed — the same attribution the Case
    // card makes. Without either, an active entry stays unchecked even when
    // its stored manifest says ready; a non-active row may show the health
    // recorded at validation.
    const freshHealth = id === healthTargetId ? input.health : undefined;
    const snapshotBashrc = safeString(input.environmentStatus?.bashrc);
    const rowBashrc = valid ? openFOAMToolchainBashrc(descriptor) : undefined;
    // The snapshot carries no check timestamp, so only its mapped state and
    // findings are used; never invent a checked-at time for it.
    const snapshotHealth =
        valid && input.environmentStatus !== undefined && snapshotBashrc !== undefined && rowBashrc === snapshotBashrc
            ? mapOpenFOAMEnvironmentToHealth(input.environmentStatus)
            : undefined;
    const healthSource: OpenFOAMToolchainHealthSource = !valid
        ? 'none'
        : freshHealth !== undefined
          ? 'validate'
          : snapshotHealth !== undefined
            ? 'environment-check'
            : current
              ? 'none'
              : 'recorded';
    const health: NukeToolchainHealthState = !valid
        ? 'broken'
        : freshHealth !== undefined
          ? freshHealth.state
          : snapshotHealth !== undefined
            ? snapshotHealth.state
            : current
              ? 'unknown'
              : descriptor.health;
    const checkedAt = valid ? (freshHealth?.checkedAt ?? (healthSource === 'recorded' ? descriptor.validatedAt : undefined)) : undefined;
    const healthLabel = valid ? openFOAMToolchainHealthLabel(health) : 'Invalid descriptor';
    const healthTone = valid ? openFOAMToolchainHealthTone(health) : 'error';
    const compatibility = openFOAMToolchainCompatibility(descriptor, input.hostPlatform);
    const versions = valid ? openFOAMToolchainVersionEntries(descriptor.versions) : [];
    const findings: OpenFOAMToolchainFindingView[] = valid
        ? (freshHealth?.findings ?? snapshotHealth?.findings ?? []).map(findingView)
        : [invalidFinding()];
    const warnings = valid ? (descriptor.warnings ?? []).filter((warning) => warning.trim().length > 0) : [];
    const checkedLabel = formatOpenFOAMToolchainCheckedAt(checkedAt);
    const recordedCheckedLabel = formatOpenFOAMToolchainCheckedAt(valid ? descriptor.validatedAt : undefined);
    const healthDetail = !valid
        ? 'This entry cannot be used until it is re-registered with a valid descriptor.'
        : freshHealth !== undefined
          ? checkedLabel === undefined
              ? 'Checked in this session.'
              : `Checked ${checkedLabel}.`
          : snapshotHealth !== undefined
            ? health === 'ready'
                ? "Ready in this session's environment check."
                : `${healthLabel} in this session's environment check. Run Validate for the toolchain findings.`
            : current
              ? descriptor.health !== 'unknown'
                  ? recordedCheckedLabel === undefined
                      ? `Not checked in this session; the registered record says ${openFOAMToolchainHealthLabel(descriptor.health)}. Run Validate before selecting it.`
                      : `Not checked in this session; the registered record says ${openFOAMToolchainHealthLabel(
                            descriptor.health
                        )} · last checked ${recordedCheckedLabel}. Run Validate before selecting it.`
                  : 'Not checked in this session. Run Validate before selecting it.'
              : checkedLabel === undefined
                ? 'No validation result is recorded.'
                : `Recorded health; last checked ${checkedLabel}.`;
    const ready = valid && compatibility.compatible && !compatibility.registrationOnly && health === 'ready';

    return {
        descriptor,
        id,
        label: displayLabel(descriptor, valid),
        valid,
        detected,
        managed: isManagedOpenFOAMToolchain(descriptor),
        group: detected ? 'detected' : 'registered',
        current,
        selected,
        projectPinned,
        health,
        healthLabel,
        healthTone,
        healthSource,
        checkedAt,
        healthDetail,
        ready,
        versions,
        versionsLabel: formatOpenFOAMToolchainVersions(valid ? descriptor.versions : undefined),
        platformLabel: valid ? formatOpenFOAMPlatform(descriptor.platform) : 'Unknown platform',
        backendLabel: valid ? formatOpenFOAMBackend(descriptor.backend) : 'Unknown backend',
        platformBackendLabel: valid ? formatOpenFOAMPlatformBackend(descriptor) : 'Unknown platform · Unknown backend',
        rootLabel: valid ? descriptor.root : 'Not recorded',
        bashrcLabel: valid ? (openFOAMToolchainBashrc(descriptor) ?? 'Not recorded') : 'Not recorded',
        licenseLabel: valid
            ? [descriptor.license.name, descriptor.license.spdx].filter((entry): entry is string => entry !== undefined).join(' · ')
            : 'Unknown',
        compatibility,
        warnings,
        findings,
        actions: openFOAMToolchainActions(descriptor, {
            provider: input.provider,
            currentId: input.currentId,
            projectToolchainId: input.projectToolchainId,
            busy: input.busy,
            detected,
            health,
            hostPlatform: input.hostPlatform
        })
    };
}

/** Format a health timestamp in one stable, readable form. */
export function formatOpenFOAMToolchainCheckedAt(value: string | undefined): string | undefined {
    if (value === undefined || value.trim() === '') {
        return undefined;
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return undefined;
    }
    return date
        .toISOString()
        .replace('T', ' ')
        .replace(/\.\d{3}Z$/, ' UTC');
}

function activeSummary(
    view: OpenFOAMToolchainView | undefined,
    id: string | undefined,
    provenance: NukeToolchainResolution['provenance'] | undefined
): OpenFOAMToolchainActive {
    const provenanceLabel = openFOAMProvenanceLabel(provenance);
    const provenanceTone = openFOAMProvenanceTone(provenance);
    if (view === undefined) {
        return {
            ...(id === undefined ? {} : { id }),
            present: false,
            label: id === undefined ? 'No active toolchain' : `Unavailable toolchain ${id}`,
            provenance,
            provenanceLabel,
            provenanceTone,
            health: 'unknown',
            healthLabel: openFOAMToolchainHealthLabel('unknown'),
            healthTone: 'muted',
            healthSource: 'none',
            versionsLabel: 'Version not recorded',
            platformBackendLabel: 'Unknown platform',
            warnings: [],
            findings: [],
            ready: false,
            summary: id === undefined ? 'No OpenFOAM toolchain is active.' : `The active toolchain ${id} is not available on this machine.`
        };
    }
    return {
        ...(id === undefined ? {} : { id }),
        present: true,
        label: view.label,
        view,
        provenance,
        provenanceLabel,
        provenanceTone,
        health: view.health,
        healthLabel: view.healthLabel,
        healthTone: view.healthTone,
        healthSource: view.healthSource,
        ...(view.checkedAt === undefined ? {} : { checkedAt: view.checkedAt }),
        versionsLabel: view.versionsLabel,
        platformBackendLabel: view.platformBackendLabel,
        rootLabel: view.rootLabel,
        bashrcLabel: view.bashrcLabel,
        licenseLabel: view.licenseLabel,
        warnings: view.warnings,
        findings: view.findings,
        ready: view.ready,
        summary: `${view.label} · ${view.healthLabel} · ${view.platformBackendLabel}`
    };
}

/** Parent segment of a toolchain root, for telling same-named trees apart. */
function rootParentSegment(root: unknown): string | undefined {
    const value = safeString(root);
    if (value === undefined) {
        return undefined;
    }
    const segments = value.split(/[\\/]+/).filter((segment) => segment.length > 0);
    return segments.length >= 2 ? segments[segments.length - 2] : undefined;
}

/**
 * Disambiguate display labels shared by several rows.
 *
 * Registration derives labels from the tree name, so two installs can share
 * one. Stored descriptors are never renamed; only the view label gains the
 * root's parent segment (and `Managed` for a provider-managed tree), which
 * the row's root line already shows in full.
 */
function disambiguateDuplicateLabels(views: readonly OpenFOAMToolchainView[]): void {
    const byLabel = new Map<string, OpenFOAMToolchainView[]>();
    for (const view of views) {
        const key = view.label.toLowerCase();
        const group = byLabel.get(key) ?? [];
        group.push(view);
        byLabel.set(key, group);
    }
    for (const group of byLabel.values()) {
        if (group.length < 2) {
            continue;
        }
        for (const view of group) {
            const parts: string[] = [];
            const parent = rootParentSegment(view.descriptor.root);
            if (parent !== undefined) {
                parts.push(parent);
            }
            if (view.managed) {
                parts.push('Managed');
            }
            if (parts.length === 0) {
                parts.push(view.detected ? 'Detected' : 'Registered');
            }
            view.label = `${view.label} · ${parts.join(' · ')}`;
        }
    }
}

/** Build the complete panel model from the shared descriptors and selection. */
export function buildOpenFOAMToolchainModel(input: OpenFOAMToolchainModelInput): OpenFOAMToolchainModel {
    const descriptors = Array.isArray(input.toolchains) ? input.toolchains : [];
    const ids = descriptors.map(displayId);
    const validSelection = input.selectedId !== undefined && ids.includes(input.selectedId) ? input.selectedId : undefined;
    const healthTargetId = validSelection ?? input.currentId;
    const views = descriptors.map((descriptor) => buildView(descriptor, input, healthTargetId));
    disambiguateDuplicateLabels(views);
    const registered = views.filter((view) => view.group === 'registered').sort(compareToolchains);
    const detected = views.filter((view) => view.group === 'detected').sort(compareToolchains);
    const activeView = input.currentId === undefined ? undefined : views.find((view) => view.id === input.currentId);
    const active = activeSummary(activeView, input.currentId, input.provenance);
    const busy = input.busy === true;
    return {
        active,
        groups: [
            { id: 'registered', title: 'Registered', toolchains: registered },
            { id: 'detected', title: 'Detected', toolchains: detected }
        ],
        registered,
        detected,
        totalCount: views.length,
        registeredCount: registered.length,
        detectedCount: detected.length,
        empty: views.length === 0,
        registerExisting: action('register', !busy, busy ? 'Wait for the current toolchain operation to finish.' : undefined)
    };
}
