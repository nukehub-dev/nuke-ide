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
 * OpenFOAM toolchain descriptor, health mapping, and RPC request/result shapes.
 *
 * Every persisted runtime is a `NukeToolchainDescriptor` from nuke-core. This
 * module adds only the OpenFOAM-specific private detail and the translation
 * from the existing environment probe to the generic health contract.
 *
 * @module openfoam-studio/common
 */

import type {
    NukeToolchainDescriptor,
    NukeToolchainFinding,
    NukeToolchainHealthResult,
    NukeToolchainLicense,
    NukeToolchainOperationResult,
    NukeToolchainPlatform,
    NukeToolchainResolution
} from 'nuke-core/lib/common';
import { NUKE_TOOLCHAIN_DESCRIPTOR_VERSION } from 'nuke-core/lib/common';
import type { FfnEnvironmentStatus, FfnFinding } from './openfoam-studio-protocol';

/** Provider id registered with the nuke-core toolchain registry. */
export const OPENFOAM_TOOLCHAIN_PROVIDER_ID = 'openfoam-studio';

/** Maximum accepted user label length, matching the descriptor contract. */
export const OPENFOAM_TOOLCHAIN_LABEL_MAX_LENGTH = 256;

/** Probe finding codes that make an otherwise usable tree incompatible. */
export const OPENFOAM_TOOLCHAIN_INCOMPATIBLE_CODES = ['openfoam.mismatch-ffn', 'openfoam.mismatch-openfoam'] as const;

/** GPL-3.0 notice shown before a source tree is registered or built. */
export const OPENFOAM_TOOLCHAIN_LICENSE: NukeToolchainLicense = {
    name: 'GNU General Public License v3.0 or later',
    spdx: 'GPL-3.0-or-later',
    notice:
        'OpenFOAM and foamForNuclear are free software distributed under the GNU General Public License v3.0 or later. ' +
        'The IDE registers the source tree you selected; it does not redistribute the binaries. ' +
        'Keep the upstream source and license available for any installed build.'
};

/** Provider-private descriptor payload understood by OpenFOAM Studio. */
export interface OpenFOAMToolchainPayload {
    /** OpenFOAM source root derived from the canonical `etc/bashrc`. */
    openfoamRoot?: string;
    /** Optional Python interpreter used for the foamForNuclear bridge probe. */
    pythonCommand?: string;
    /** True only on in-memory discovery candidates that have no manifest. */
    openfoamDetected?: boolean;
    /** True when the tree lives under the managed toolchain root. */
    openfoamManaged?: boolean;
}

/** One registered or detected toolchain. */
export interface OpenFOAMToolchainCandidate {
    descriptor: NukeToolchainDescriptor;
    /** Whether a manifest owns this entry. Detected entries are unregistered. */
    registered: boolean;
    /** Whether this id is the provider's current pointer. */
    current: boolean;
}

/** Result of listing registered and detected OpenFOAM toolchains. */
export interface OpenFOAMToolchainListResult {
    success: boolean;
    toolchains: OpenFOAMToolchainCandidate[];
    currentId?: string;
    findings: NukeToolchainFinding[];
    error?: string;
}

/** Register one user-selected OpenFOAM `etc/bashrc`. */
export interface OpenFOAMToolchainRegisterRequest {
    /** Absolute path selected by the user; canonicalized before writing. */
    bashrc: string;
    /** Optional Python interpreter used by the foamForNuclear bridge. */
    pythonCommand?: string;
    /** Optional display label for the manifest. */
    label?: string;
}

/** Result of registering one existing OpenFOAM tree. */
export interface OpenFOAMToolchainRegisterResult {
    success: boolean;
    toolchain?: OpenFOAMToolchainCandidate;
    /** False when the same canonical bashrc was already registered. */
    created: boolean;
    findings: NukeToolchainFinding[];
    error?: string;
}

/** Request one registered toolchain by its opaque id. */
export interface OpenFOAMToolchainIdRequest {
    id: string;
}

/** Result of validating one registered toolchain. */
export interface OpenFOAMToolchainValidateResult {
    success: boolean;
    toolchain?: OpenFOAMToolchainCandidate;
    health?: NukeToolchainHealthResult;
    findings: NukeToolchainFinding[];
    error?: string;
}

/** Result of removing one registered toolchain. */
export interface OpenFOAMToolchainOperationResult extends NukeToolchainOperationResult {
    error?: string;
}

/** Set or clear the provider's current pointer. */
export interface OpenFOAMToolchainCurrentRequest {
    /** Opaque id, or null/empty to clear the pointer. */
    id?: string | null;
}

/** Result of changing the current pointer. */
export interface OpenFOAMToolchainCurrentResult {
    success: boolean;
    currentId?: string;
    findings: NukeToolchainFinding[];
    error?: string;
}

/** Logical ids used for provider-specific resolution. */
export interface OpenFOAMToolchainResolveOptions {
    explicitToolchainId?: string;
    projectToolchainId?: string;
    preferenceToolchainId?: string;
}

/** Result of resolving explicit, project, preference, then current. */
export interface OpenFOAMToolchainResolveResult {
    success: boolean;
    resolution?: NukeToolchainResolution;
    findings: NukeToolchainFinding[];
    error?: string;
}

/** Inputs for the canonical descriptor builder. */
export interface OpenFOAMToolchainDescriptorInput {
    id: string;
    /** OpenFOAM source root; normally the parent of the canonical `etc`. */
    root: string;
    /** Canonical `etc/bashrc` path. */
    bashrc: string;
    label?: string;
    pythonCommand?: string;
    platform?: NukeToolchainPlatform;
    installedAt?: string;
}

/** True for a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Basename without importing Node's path module into browser bundles. */
function basename(value: string): string {
    const trimmed = value.replace(/[\\/]+$/, '');
    const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    return index < 0 ? trimmed : trimmed.slice(index + 1);
}

/** Map a Node platform to the descriptor's closed OS set. */
export function openFOAMToolchainPlatform(
    platform: string = typeof process === 'undefined' ? 'linux' : process.platform,
    arch: string = typeof process === 'undefined' ? 'unknown' : process.arch
): NukeToolchainPlatform {
    return {
        os: platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'win32' : 'linux',
        arch: arch || 'unknown'
    };
}

/** Version-looking suffix of an OpenFOAM root directory, e.g. `v2606`. */
export function openFOAMVersionFromRoot(root: string): string | undefined {
    const match = /^openfoam(?:[-_](.+))?$/i.exec(basename(root));
    const version = match?.[1]?.trim();
    return version ? version : undefined;
}

/** Path-safe slug fragment. */
export function openFOAMToolchainSlug(value: string): string {
    const slug = value
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[^a-z0-9]+/, '')
        .replace(/[^a-z0-9]+$/, '')
        .replace(/[-_.]{2,}/g, '-');
    return slug || 'toolchain';
}

/**
 * Stable provider-scoped base id for one source root.
 *
 * A version-looking directory name gives `openfoam-v2606`; a root without a
 * version falls back to `openfoam` and receives a path hash on collision.
 */
export function openFOAMToolchainBaseId(root: string): string {
    const version = openFOAMVersionFromRoot(root);
    return version ? `openfoam-${openFOAMToolchainSlug(version)}` : 'openfoam';
}

/** Deterministic short hash used only to disambiguate colliding slugs. */
export function openFOAMToolchainHash(value: string, length = 8): string {
    let first = 0x811c9dc5;
    let second = 5381;
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        first ^= code;
        first = Math.imul(first, 0x01000193) >>> 0;
        second = (Math.imul(second, 33) + code) >>> 0;
    }
    const hex = first.toString(16).padStart(8, '0') + second.toString(16).padStart(8, '0');
    return hex.slice(0, Math.max(4, Math.min(16, length)));
}

/** Human label from the source root's directory name. */
export function openFOAMToolchainLabel(root: string): string {
    return basename(root) || 'OpenFOAM';
}

/** Read the provider-private payload without trusting its shape. */
export function openFOAMToolchainPayload(descriptor: NukeToolchainDescriptor): OpenFOAMToolchainPayload {
    const payload = isRecord(descriptor.payload) ? descriptor.payload : {};
    const result: OpenFOAMToolchainPayload = {};
    if (typeof payload.openfoamRoot === 'string' && payload.openfoamRoot.length > 0) {
        result.openfoamRoot = payload.openfoamRoot;
    }
    if (typeof payload.pythonCommand === 'string' && payload.pythonCommand.length > 0) {
        result.pythonCommand = payload.pythonCommand;
    }
    if (payload.openfoamDetected === true) {
        result.openfoamDetected = true;
    }
    if (payload.openfoamManaged === true) {
        result.openfoamManaged = true;
    }
    return result;
}

/** True when the descriptor belongs to the managed toolchain root. */
export function isManagedOpenFOAMToolchain(descriptor: NukeToolchainDescriptor): boolean {
    return openFOAMToolchainPayload(descriptor).openfoamManaged === true;
}

/** Source root recorded on a descriptor, falling back to its `root`. */
export function openFOAMToolchainRoot(descriptor: NukeToolchainDescriptor): string {
    return openFOAMToolchainPayload(descriptor).openfoamRoot ?? descriptor.root;
}

/** Canonical source script recorded on a descriptor. */
export function openFOAMToolchainBashrc(descriptor: NukeToolchainDescriptor): string | undefined {
    const bashrc = descriptor.paths.bashrc;
    return typeof bashrc === 'string' && bashrc.length > 0 ? bashrc : undefined;
}

/** Build the canonical descriptor for one registered or detected tree. */
export function createOpenFOAMToolchainDescriptor(input: OpenFOAMToolchainDescriptorInput): NukeToolchainDescriptor {
    const label = input.label?.trim().slice(0, OPENFOAM_TOOLCHAIN_LABEL_MAX_LENGTH) || openFOAMToolchainLabel(input.root);
    const pythonCommand = input.pythonCommand?.trim();
    return {
        version: NUKE_TOOLCHAIN_DESCRIPTOR_VERSION,
        id: input.id,
        provider: OPENFOAM_TOOLCHAIN_PROVIDER_ID,
        label,
        kind: 'mixed',
        backend: 'local',
        platform: input.platform ?? openFOAMToolchainPlatform(),
        versions: {},
        root: input.root,
        paths: { bashrc: input.bashrc },
        env: {},
        license: { ...OPENFOAM_TOOLCHAIN_LICENSE },
        installedAt: input.installedAt ?? new Date().toISOString(),
        health: 'unknown',
        payload: {
            openfoamRoot: input.root,
            ...(pythonCommand ? { pythonCommand } : {})
        }
    };
}

/** Tool versions the probe confirmed for one environment. */
export function openFOAMToolchainVersions(status: FfnEnvironmentStatus): Record<string, string> {
    const versions: Record<string, string> = {};
    const add = (name: string, value: unknown): void => {
        if (typeof value === 'string') {
            const trimmed = value.trim();
            if (trimmed.length > 0 && trimmed.length <= 256) {
                versions[name] = trimmed;
            }
        }
    };
    add('openfoam', status.openfoamVersion);
    add('ffn', status.ffnVersion);
    add('foamlib', status.foamlibVersion);
    return versions;
}

/** One probe finding in the generic toolchain finding shape. */
function toOpenFOAMToolchainFinding(finding: FfnFinding): NukeToolchainFinding {
    return {
        severity: finding.severity,
        code: finding.code,
        message: finding.message,
        ...(finding.path ? { path: finding.path } : {})
    };
}

/**
 * Map the existing environment probe to a generic health result.
 *
 * A failed probe is `broken`; the FFN/OpenFOAM version mismatch findings are
 * `incompatible`; only a probe whose own `ready` flag is true is `ready`.
 * Everything else missing a component is `incomplete`.
 */
export function mapOpenFOAMEnvironmentToHealth(
    status: FfnEnvironmentStatus,
    checkedAt = new Date().toISOString()
): NukeToolchainHealthResult {
    const findings = status.findings.map(toOpenFOAMToolchainFinding);
    if (!status.success) {
        if (findings.length === 0) {
            findings.push({
                severity: 'error',
                code: 'openfoam.toolchain-probe-failed',
                message: status.error?.trim() || 'The OpenFOAM environment probe failed.'
            });
        }
        return { state: 'broken', findings, checkedAt };
    }
    if (findings.some((finding) => (OPENFOAM_TOOLCHAIN_INCOMPATIBLE_CODES as readonly string[]).includes(finding.code))) {
        return { state: 'incompatible', findings, checkedAt };
    }
    if (status.ready) {
        return { state: 'ready', findings, checkedAt };
    }
    if (findings.length === 0) {
        findings.push({
            severity: 'error',
            code: 'openfoam.toolchain-incomplete',
            message:
                status.missing.length > 0
                    ? `Missing or unusable components: ${status.missing.join(', ')}.`
                    : 'The OpenFOAM environment probe reported that the toolchain is not ready.'
        });
    }
    return { state: 'incomplete', findings, checkedAt };
}

/** Apply one validation result to a descriptor, replacing measured versions. */
export function applyOpenFOAMToolchainHealth(
    descriptor: NukeToolchainDescriptor,
    health: NukeToolchainHealthResult,
    versions: Record<string, string>
): NukeToolchainDescriptor {
    const warnings = health.findings
        .filter((finding) => finding.severity === 'warning')
        .map((finding) => finding.message.slice(0, 1024))
        .slice(0, 32);
    return {
        ...descriptor,
        versions,
        health: health.state,
        validatedAt: health.checkedAt,
        warnings
    };
}
