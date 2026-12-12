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
// 3. Neither the name of the copyright holder nor the names of its contributors
//    may be used to endorse or promote products derived from this software
//    without specific prior written permission.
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
 * Generic toolchain provisioning contract.
 *
 * A toolchain descriptor is a machine-local record of a resolved toolchain.
 * Projects store only a logical id. Extensions contribute providers that
 * discover, validate, register, and resolve their own tools; nuke-core never
 * contains a tool-specific path or startup probe.
 *
 * @module nuke-core/common
 */

import type { MaybePromise } from '@theia/core/lib/common/types';

/** Current toolchain descriptor schema version. */
export const NUKE_TOOLCHAIN_DESCRIPTOR_VERSION = 1;

/** Broad shape of a toolchain. */
export type NukeToolchainKind = 'python' | 'native' | 'mixed' | 'container' | 'data' | 'remote';

/** Where a toolchain executes. */
export type NukeToolchainBackend = 'local' | 'wsl' | 'container' | 'ssh' | 'slurm';

/** Normalized health of one resolved toolchain. */
export type NukeToolchainHealthState = 'unknown' | 'ready' | 'incomplete' | 'broken' | 'incompatible';

/** Platform and ABI constraints recorded by a provider. */
export interface NukeToolchainPlatform {
    os: 'linux' | 'darwin' | 'win32';
    arch: string;
    abi?: string;
}

/** License notice that must stay visible before install or use. */
export interface NukeToolchainLicense {
    name: string;
    spdx?: string;
    notice: string;
}

/** Optional source provenance for a built or downloaded toolchain. */
export interface NukeToolchainSource {
    url: string;
    commit?: string;
    checksum?: string;
}

/**
 * One machine-local toolchain record.
 *
 * `root` may be absolute for an external registration, or relative to the
 * provider's managed root. `paths` are resolved against `root` unless absolute.
 * Keep provider-private detail in the bounded `payload`.
 */
export interface NukeToolchainDescriptor {
    version: typeof NUKE_TOOLCHAIN_DESCRIPTOR_VERSION;
    /** Immutable, provider-scoped id. Projects store this value. */
    id: string;
    /** Contributing extension/provider id. */
    provider: string;
    label: string;
    kind: NukeToolchainKind;
    backend: NukeToolchainBackend;
    platform: NukeToolchainPlatform;
    /** Tool-specific versions, for example `{ openfoam: 'v2606' }`. */
    versions: Record<string, string>;
    root: string;
    paths: Record<string, string>;
    env: Record<string, string>;
    source?: NukeToolchainSource;
    license: NukeToolchainLicense;
    installedAt: string;
    validatedAt?: string;
    health: NukeToolchainHealthState;
    warnings?: string[];
    payload?: Record<string, unknown>;
}

/** One structured toolchain finding. */
export interface NukeToolchainFinding {
    severity: 'error' | 'warning' | 'info';
    code: string;
    message: string;
    path?: string;
}

/** Result of validating one descriptor. */
export interface NukeToolchainHealthResult {
    state: NukeToolchainHealthState;
    findings: NukeToolchainFinding[];
    checkedAt: string;
}

/** A resolved descriptor and why it was selected. */
export interface NukeToolchainResolution {
    descriptor: NukeToolchainDescriptor;
    provenance: 'request' | 'project' | 'setting' | 'managed' | 'detected' | 'inherited';
    warnings: string[];
    health?: NukeToolchainHealthResult;
}

/** Inputs for generic resolution. A provider may add its own semantics. */
export interface NukeToolchainResolveRequest {
    provider: string;
    /** Explicit request from the caller; highest priority. */
    explicitToolchainId?: string;
    /** Logical id pinned by a project. */
    projectToolchainId?: string;
    /** Logical id selected in a global setting. */
    preferenceToolchainId?: string;
}

/** Provider-specific removal result. */
export interface NukeToolchainOperationResult {
    success: boolean;
    findings: NukeToolchainFinding[];
}

/**
 * One script step of an install plan.
 *
 * Data only: producing a plan never executes it. A host may launch a script
 * step in a terminal only on explicit user action; there is no background
 * executor in v1.
 */
export interface NukeToolchainScriptInstallStep {
    kind: 'script';
    description: string;
    /** Script to run, normally an absolute path resolved by the provider. */
    script: string;
    args: string[];
}

/** One manual step of an install plan, shown to the user as instructions. */
export interface NukeToolchainManualInstallStep {
    kind: 'manual';
    description: string;
    instructions: string;
}

/** One ordered, data-only install-plan step. */
export type NukeToolchainInstallStep = NukeToolchainScriptInstallStep | NukeToolchainManualInstallStep;

/** Context for one install-plan request. Providers may ignore fields they do not use. */
export interface NukeToolchainInstallRequest {
    /** Desired toolchain kind, when a provider offers more than one shape. */
    kind?: NukeToolchainKind;
    /** Bounded provider-private options. */
    options?: Record<string, unknown>;
}

/** An ordered, pure install plan for one provider. Returning it executes nothing. */
export interface NukeToolchainInstallPlan {
    provider: string;
    steps: NukeToolchainInstallStep[];
    findings?: NukeToolchainFinding[];
}

/**
 * Result of asking the registry for an install plan.
 *
 * Fail-closed: an unknown provider, a provider without a plan hook, an empty
 * plan, or a throwing hook is `success: false` with a structured finding —
 * never an empty success.
 */
export interface NukeToolchainInstallPlanResult {
    success: boolean;
    plan?: NukeToolchainInstallPlan;
    findings: NukeToolchainFinding[];
}

/**
 * One extension-owned toolchain provider.
 *
 * Providers must be side-effect free until the user explicitly asks to
 * register, validate, install, or remove a toolchain. `discover` must be
 * bounded and must never mutate the manifest root.
 */
export interface NukeToolchainProvider {
    /** Stable provider id; normally the owning extension id. */
    readonly id: string;
    /** List registered and detected candidates. */
    discover(): Promise<NukeToolchainDescriptor[]>;
    /** Validate one descriptor without changing a project. */
    validate(descriptor: NukeToolchainDescriptor): Promise<NukeToolchainHealthResult>;
    /** Optional provider-specific resolution order. */
    resolve?(request: Omit<NukeToolchainResolveRequest, 'provider'>): Promise<NukeToolchainResolution | undefined>;
    /** Optional id of the provider's managed `current` toolchain. */
    currentId?(): Promise<string | undefined>;
    /** Optional removal of a managed descriptor. */
    remove?(id: string): Promise<NukeToolchainOperationResult>;
    /**
     * Optional pure install plan.
     *
     * Must return data-only steps and must not execute, download, or build
     * anything; the host decides how a confirmed plan is launched.
     */
    planInstall?(request?: NukeToolchainInstallRequest): Promise<NukeToolchainInstallPlan>;
}

/** Contribution point for optional extensions to register a provider. */
export const NukeToolchainContribution = Symbol('NukeToolchainContribution');

/** Extension contribution that registers one or more toolchain providers. */
export interface NukeToolchainContribution {
    registerToolchains(registry: NukeToolchainRegistry): MaybePromise<void>;
}

/** Browser-side registry contract exposed to optional extensions. */
export const NukeToolchainRegistry = Symbol('NukeToolchainRegistry');

/** Read-only registry and generic resolver. */
export interface NukeToolchainRegistry {
    readonly ready: Promise<void>;
    /** Register one extension-owned provider. */
    register(provider: NukeToolchainProvider): void;
    /** Provider ids currently registered by loaded extensions. */
    listProviders(): string[];
    /** Whether at least one optional extension registered a provider. */
    readonly hasProviders: boolean;
    /** Registered descriptor list, including detected candidates. */
    discover(provider?: string): Promise<NukeToolchainDescriptor[]>;
    /** Validate one descriptor through its owning provider. */
    validate(provider: string, descriptor: NukeToolchainDescriptor): Promise<NukeToolchainHealthResult>;
    /** Resolve explicit, project, preference, managed, detected order. */
    resolve(request: NukeToolchainResolveRequest): Promise<NukeToolchainResolution | undefined>;
    /** Remove a provider-owned managed descriptor. */
    remove(provider: string, id: string): Promise<NukeToolchainOperationResult>;
    /** Ask one provider for its pure, fail-closed install plan. Executes nothing. */
    planToolchainInstall(provider: string, request?: NukeToolchainInstallRequest): Promise<NukeToolchainInstallPlanResult>;
}

/** Valid provider/descriptor ids are stable and path-free. */
export const NUKE_TOOLCHAIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** True for a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, max = 2048): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function stringRecord(value: unknown, maxEntries: number, maxValue: number): value is Record<string, string> {
    if (!isRecord(value) || Object.keys(value).length > maxEntries) {
        return false;
    }
    return Object.values(value).every((entry) => typeof entry === 'string' && entry.length <= maxValue);
}

function validDate(value: unknown): value is string {
    return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function validPlatform(value: unknown): value is NukeToolchainPlatform {
    return (
        isRecord(value) &&
        ['linux', 'darwin', 'win32'].includes(value.os as string) &&
        boundedString(value.arch, 64) &&
        (value.abi === undefined || boundedString(value.abi, 64))
    );
}

function validLicense(value: unknown): value is NukeToolchainLicense {
    return (
        isRecord(value) &&
        boundedString(value.name, 256) &&
        boundedString(value.notice, 4096) &&
        (value.spdx === undefined || boundedString(value.spdx, 64))
    );
}

/**
 * Validate the JSON-safe descriptor contract.
 *
 * Unknown keys are ignored by the caller but payload detail stays bounded.
 * Absolute paths are allowed only in the machine-local descriptor, never in a
 * project document.
 */
export function isValidNukeToolchainDescriptor(value: unknown): value is NukeToolchainDescriptor {
    if (!isRecord(value) || value.version !== NUKE_TOOLCHAIN_DESCRIPTOR_VERSION) {
        return false;
    }
    const descriptor = value as Partial<NukeToolchainDescriptor>;
    if (
        !boundedString(descriptor.id, 128) ||
        !NUKE_TOOLCHAIN_ID_PATTERN.test(descriptor.id) ||
        !boundedString(descriptor.provider, 128) ||
        !NUKE_TOOLCHAIN_ID_PATTERN.test(descriptor.provider) ||
        !boundedString(descriptor.label, 256) ||
        !['python', 'native', 'mixed', 'container', 'data', 'remote'].includes(descriptor.kind as string) ||
        !['local', 'wsl', 'container', 'ssh', 'slurm'].includes(descriptor.backend as string) ||
        !validPlatform(descriptor.platform) ||
        !stringRecord(descriptor.versions, 32, 256) ||
        !boundedString(descriptor.root, 4096) ||
        !stringRecord(descriptor.paths, 64, 4096) ||
        !stringRecord(descriptor.env, 128, 8192) ||
        !validLicense(descriptor.license) ||
        !validDate(descriptor.installedAt) ||
        (descriptor.validatedAt !== undefined && !validDate(descriptor.validatedAt)) ||
        !['unknown', 'ready', 'incomplete', 'broken', 'incompatible'].includes(descriptor.health as string)
    ) {
        return false;
    }
    if (descriptor.source !== undefined) {
        const source = descriptor.source;
        if (
            !isRecord(source) ||
            !boundedString(source.url, 4096) ||
            (source.commit !== undefined && !boundedString(source.commit, 256)) ||
            (source.checksum !== undefined && !boundedString(source.checksum, 256))
        ) {
            return false;
        }
    }
    if (descriptor.warnings !== undefined) {
        if (
            !Array.isArray(descriptor.warnings) ||
            descriptor.warnings.length > 32 ||
            !descriptor.warnings.every((warning) => typeof warning === 'string' && warning.length <= 1024)
        ) {
            return false;
        }
    }
    if (descriptor.payload !== undefined) {
        if (!isRecord(descriptor.payload)) {
            return false;
        }
        try {
            if (JSON.stringify(descriptor.payload).length > 32768) {
                return false;
            }
        } catch {
            return false;
        }
    }
    return true;
}

/** Normalize a user-entered toolchain id or return undefined. */
export function normalizeNukeToolchainId(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return NUKE_TOOLCHAIN_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

/** Human label for a health state. */
export function nukeToolchainHealthLabel(state: NukeToolchainHealthState): string {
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

/** True when the descriptor targets this host platform/backend. */
export function nukeToolchainPlatformMatches(
    descriptor: Pick<NukeToolchainDescriptor, 'platform' | 'backend'>,
    platform: NukeToolchainPlatform
): boolean {
    if (descriptor.backend !== 'local' && descriptor.backend !== 'wsl') {
        return true;
    }
    return descriptor.platform.os === platform.os && descriptor.platform.arch === platform.arch;
}

/** Collect errors for a descriptor before showing it in a picker. */
export function nukeToolchainDescriptorErrors(value: unknown): string[] {
    if (isValidNukeToolchainDescriptor(value)) {
        return [];
    }
    return ['The toolchain descriptor is incomplete or uses an unsupported schema version.'];
}

/** Stable one-line summary shared by pickers and status surfaces. */
export function nukeToolchainSummary(descriptor: NukeToolchainDescriptor): string {
    const versions = Object.entries(descriptor.versions)
        .map(([name, version]) => `${name} ${version}`)
        .join(' · ');
    return `${descriptor.label}${versions ? ` · ${versions}` : ''} · ${descriptor.backend}`;
}
