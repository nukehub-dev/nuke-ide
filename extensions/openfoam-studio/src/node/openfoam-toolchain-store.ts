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
 * Machine-local OpenFOAM toolchain manifests.
 *
 * Layout: `<root>/<id>/toolchain.json` plus a `current` pointer file. The
 * store only registers and validates user-selected source trees; it never
 * clones, builds, or runs a solver.
 *
 * @module openfoam-studio/node
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
    NukeToolchainDescriptor,
    NukeToolchainFinding,
    NukeToolchainHealthResult,
    NukeToolchainOperationResult,
    NukeToolchainResolution
} from 'nuke-core/lib/common';
import { isValidNukeToolchainDescriptor, normalizeNukeToolchainId } from 'nuke-core/lib/common';
import type {
    OpenFOAMToolchainCandidate,
    OpenFOAMToolchainResolveOptions,
    OpenFOAMToolchainResolveResult
} from '../common/openfoam-toolchain';
import {
    applyOpenFOAMToolchainHealth,
    createOpenFOAMToolchainDescriptor,
    mapOpenFOAMEnvironmentToHealth,
    openFOAMToolchainBaseId,
    openFOAMToolchainHash,
    openFOAMToolchainPayload,
    openFOAMToolchainVersions,
    OPENFOAM_TOOLCHAIN_PROVIDER_ID
} from '../common/openfoam-toolchain';
import type { FfnEnvironmentStatus, FfnProbeRequest } from '../common/openfoam-studio-protocol';

/** Directory name below the user toolchain root. */
export const OPENFOAM_TOOLCHAIN_STORE_DIRECTORY = 'openfoam-studio';

/** Manifest file name inside one toolchain directory. */
export const OPENFOAM_TOOLCHAIN_MANIFEST_FILE = 'toolchain.json';
const REMOVED_TOOLCHAIN_PREFIX = '.removed-';

/** Current-pointer file name inside the toolchain root. */
export const OPENFOAM_TOOLCHAIN_CURRENT_FILE = 'current';

/** Maximum accepted manifest size. */
export const OPENFOAM_TOOLCHAIN_MANIFEST_MAX_BYTES = 64 * 1024;

/** Maximum entries inspected in one discovery directory. */
export const OPENFOAM_TOOLCHAIN_SCAN_MAX_ENTRIES = 256;

/** Maximum detected candidates retained from one discovery pass. */
export const OPENFOAM_TOOLCHAIN_DISCOVERY_MAX_CANDIDATES = 128;

/** Probe used by validation; the backend supplies its normal environment check. */
export type OpenFOAMToolchainProbe = (request: FfnProbeRequest) => Promise<FfnEnvironmentStatus>;

/** Store construction options; tests supply isolated roots and search paths. */
export interface OpenFOAMToolchainStoreOptions {
    /** Overrides `NUKE_OPENFOAM_TOOLCHAIN_ROOT` and the home-directory default. */
    root?: string;
    /** Home directory used for bounded `~/openfoam` discovery. */
    homeDirectory?: string;
    /** Environment used for `NUKE_OPENFOAM_TOOLCHAIN_ROOT`, `WM_PROJECT_DIR`, and `NUKE_DIR`. */
    environment?: NodeJS.ProcessEnv;
    /** Host platform recorded on new descriptors. */
    platform?: string;
    /** Host architecture recorded on new descriptors. */
    arch?: string;
    /** Root scanned for `openfoam*` trees; tests override `/opt`. */
    optRoot?: string;
    /** Root scanned for `openfoam*` trees; tests override `/usr/lib/openfoam`. */
    usrLibRoot?: string;
}

/** Registered manifests plus bounded detected candidates. */
export interface OpenFOAMToolchainDiscovery {
    success: boolean;
    candidates: OpenFOAMToolchainCandidate[];
    findings: NukeToolchainFinding[];
}

/** Registration outcome before it is wrapped in the RPC result. */
export interface OpenFOAMToolchainRegisterOutcome {
    descriptor?: NukeToolchainDescriptor;
    created: boolean;
    findings: NukeToolchainFinding[];
}

/** Validation outcome before it is wrapped in the RPC result. */
export interface OpenFOAMToolchainValidateOutcome {
    descriptor?: NukeToolchainDescriptor;
    health?: NukeToolchainHealthResult;
    findings: NukeToolchainFinding[];
}

/** Current-pointer outcome. */
export interface OpenFOAMToolchainCurrentOutcome {
    success: boolean;
    currentId?: string;
    findings: NukeToolchainFinding[];
}

/** Store failure with a stable finding code. */
class ToolchainStoreError extends Error {
    constructor(
        readonly code: string,
        message: string,
        readonly severity: 'error' | 'warning' = 'error'
    ) {
        super(message);
    }
}

/** Build one structured finding. */
function finding(severity: NukeToolchainFinding['severity'], code: string, message: string, file?: string): NukeToolchainFinding {
    return { severity, code, message, ...(file === undefined ? {} : { path: file }) };
}

/** Convert an unknown error to a finding. */
function errorFinding(error: unknown, fallbackCode: string, file?: string): NukeToolchainFinding {
    if (error instanceof ToolchainStoreError) {
        return finding(error.severity, error.code, error.message, file);
    }
    return finding('error', fallbackCode, error instanceof Error ? error.message : String(error), file);
}

/** Resolve the user-level toolchain root. */
export function resolveOpenFOAMToolchainRoot(environment: NodeJS.ProcessEnv = process.env, homeDirectory: string = os.homedir()): string {
    const configured = environment.NUKE_OPENFOAM_TOOLCHAIN_ROOT?.trim();
    return configured ? path.resolve(configured) : path.join(homeDirectory, '.nuke-ide', 'toolchains', OPENFOAM_TOOLCHAIN_STORE_DIRECTORY);
}

function isSafeId(id: string): boolean {
    return normalizeNukeToolchainId(id) === id;
}

function isMissing(error: unknown): boolean {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

/** True when `candidate` is a direct child of `root` with the expected name. */
function isDirectChild(root: string, candidate: string, name: string): boolean {
    return path.dirname(candidate) === root && path.basename(candidate) === name;
}

/**
 * Read one canonical `etc/bashrc` and derive its source root.
 *
 * The path must resolve to a non-empty regular file in an `etc` directory; the
 * source root is the parent of that `etc` directory.
 */
function canonicalOpenFOAMTree(bashrc: unknown, platform: string): { bashrc: string; root: string } {
    if (typeof bashrc !== 'string' || bashrc.trim().length === 0) {
        throw new ToolchainStoreError('openfoam.toolchain-invalid-bashrc', 'Select an OpenFOAM etc/bashrc file.');
    }
    if (platform === 'win32') {
        throw new ToolchainStoreError(
            'openfoam.toolchain-unsupported-platform',
            'OpenFOAM source scripts are only supported on Linux and macOS.'
        );
    }
    const requested = path.resolve(bashrc.trim());
    let canonical: string;
    try {
        canonical = fs.realpathSync(requested);
    } catch {
        throw new ToolchainStoreError('openfoam.toolchain-invalid-bashrc', `The selected bashrc does not exist: ${requested}`);
    }
    let entry: fs.Stats;
    try {
        entry = fs.statSync(canonical);
    } catch {
        throw new ToolchainStoreError('openfoam.toolchain-invalid-bashrc', `The selected bashrc cannot be read: ${canonical}`);
    }
    if (!entry.isFile()) {
        throw new ToolchainStoreError('openfoam.toolchain-invalid-bashrc', `The selected bashrc is not a regular file: ${canonical}`);
    }
    if (entry.size === 0) {
        throw new ToolchainStoreError('openfoam.toolchain-invalid-bashrc', `The selected bashrc is empty: ${canonical}`);
    }
    if (path.basename(canonical) !== 'bashrc' || path.basename(path.dirname(canonical)) !== 'etc') {
        throw new ToolchainStoreError('openfoam.toolchain-invalid-bashrc', `Select the canonical OpenFOAM etc/bashrc file: ${canonical}`);
    }
    return { bashrc: canonical, root: path.dirname(path.dirname(canonical)) };
}

/** Existing, non-empty regular bashrc candidate, or undefined. */
function existingBashrc(bashrc: string): string | undefined {
    try {
        const canonical = fs.realpathSync(bashrc);
        const entry = fs.statSync(canonical);
        return entry.isFile() && entry.size > 0 ? canonical : undefined;
    } catch {
        return undefined;
    }
}

/** Absolute bashrc recorded on a descriptor; relative paths resolve against its root. */
function descriptorBashrc(descriptor: NukeToolchainDescriptor): string | undefined {
    const value = descriptor.paths.bashrc;
    if (typeof value !== 'string' || value.length === 0) {
        return undefined;
    }
    return path.isAbsolute(value) ? value : path.resolve(descriptor.root, value);
}

/** Atomic private file write inside an existing directory. */
function writePrivateFile(directory: string, name: string, contents: string): void {
    const target = path.join(directory, name);
    try {
        const entry = fs.lstatSync(target);
        if (!entry.isFile() || entry.isSymbolicLink()) {
            throw new ToolchainStoreError('openfoam.toolchain-manifest-invalid', `${target} must be a regular file.`);
        }
    } catch (error) {
        if (!isMissing(error)) {
            throw error;
        }
    }
    const pending = path.join(directory, `.${name}.${randomUUID()}.tmp`);
    fs.writeFileSync(pending, contents, { mode: 0o600, flag: 'wx' });
    try {
        fs.renameSync(pending, target);
        fs.chmodSync(target, 0o600);
    } finally {
        fs.rmSync(pending, { force: true });
    }
}

/** Read the plain-text current pointer without trusting its contents. */
function readCurrentFile(root: string): { id?: string; finding?: NukeToolchainFinding } {
    const file = path.join(root, OPENFOAM_TOOLCHAIN_CURRENT_FILE);
    let text: string;
    try {
        const entry = fs.lstatSync(file);
        if (!entry.isFile() || entry.isSymbolicLink() || entry.size === 0 || entry.size > 256) {
            return { finding: finding('warning', 'openfoam.toolchain-current-invalid', `The current pointer is invalid: ${file}`, file) };
        }
        text = fs.readFileSync(file, 'utf8').trim();
    } catch (error) {
        if (isMissing(error)) {
            return {};
        }
        return {
            finding: finding('warning', 'openfoam.toolchain-current-unreadable', `The current pointer cannot be read: ${file}`, file)
        };
    }
    const id = normalizeNukeToolchainId(text);
    if (id === undefined) {
        return {
            finding: finding('warning', 'openfoam.toolchain-current-invalid', `The current pointer is not a toolchain id: ${text}`, file)
        };
    }
    return { id };
}

/** One discovery search location and the directory-name prefix it accepts. */
interface DiscoveryScan {
    directory: string;
    prefixes: readonly string[];
}

/** Machine-local OpenFOAM toolchain manifest store. */
export class OpenFOAMToolchainStore {
    protected readonly root: string;
    protected readonly homeDirectory: string;
    protected readonly environment: NodeJS.ProcessEnv;
    protected readonly platform: string;
    protected readonly arch: string;
    protected readonly optRoot: string;
    protected readonly usrLibRoot: string;

    constructor(options: OpenFOAMToolchainStoreOptions = {}) {
        this.environment = options.environment ?? process.env;
        this.homeDirectory = options.homeDirectory ?? os.homedir();
        this.platform = options.platform ?? process.platform;
        this.arch = options.arch ?? process.arch;
        this.root = options.root ?? resolveOpenFOAMToolchainRoot(this.environment, this.homeDirectory);
        this.optRoot = options.optRoot ?? '/opt';
        this.usrLibRoot = options.usrLibRoot ?? path.join('/usr', 'lib', 'openfoam');
    }

    /** Absolute manifest root, whether or not it exists yet. */
    get manifestRoot(): string {
        return this.root;
    }

    /** Create the private root if needed and return its real path. */
    protected ensureRoot(): string {
        try {
            const entry = fs.statSync(this.root);
            if (!entry.isDirectory()) {
                throw new ToolchainStoreError('openfoam.toolchain-root-invalid', `The toolchain root is not a directory: ${this.root}`);
            }
        } catch (error) {
            if (!isMissing(error)) {
                throw error;
            }
            fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
        }
        return fs.realpathSync(this.root);
    }

    /** True when an OpenFOAM tree lives under this store's managed root. */
    protected isManagedRoot(root: string): boolean {
        const relative = path.relative(this.root, path.resolve(root));
        return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
    }

    /** Existing real root, if any. */
    protected existingRoot(): string | undefined {
        try {
            const entry = fs.statSync(this.root);
            if (!entry.isDirectory()) {
                throw new ToolchainStoreError('openfoam.toolchain-root-invalid', `The toolchain root is not a directory: ${this.root}`);
            }
            return fs.realpathSync(this.root);
        } catch (error) {
            if (isMissing(error)) {
                return undefined;
            }
            throw error;
        }
    }

    /** Direct child directory for one safe id. */
    protected directoryFor(root: string, id: string): string {
        if (!isSafeId(id)) {
            throw new ToolchainStoreError('openfoam.toolchain-invalid-id', `The toolchain id is not path-safe: ${id}`);
        }
        const directory = path.join(root, id);
        if (!isDirectChild(root, directory, id)) {
            throw new ToolchainStoreError('openfoam.toolchain-invalid-id', `The toolchain id escapes the manifest root: ${id}`);
        }
        return directory;
    }

    /** Manifest file for one safe id. */
    protected manifestPath(root: string, id: string): string {
        return path.join(this.directoryFor(root, id), OPENFOAM_TOOLCHAIN_MANIFEST_FILE);
    }

    /** Load one manifest, rejecting symlinked or malformed records. */
    protected loadManifest(root: string, id: string, severity: 'error' | 'warning'): NukeToolchainDescriptor {
        const directory = this.directoryFor(root, id);
        let directoryEntry: fs.Stats;
        try {
            directoryEntry = fs.lstatSync(directory);
        } catch (error) {
            if (isMissing(error)) {
                throw new ToolchainStoreError('openfoam.toolchain-missing', `The toolchain ${id} is not registered.`, severity);
            }
            throw error;
        }
        if (!directoryEntry.isDirectory() || directoryEntry.isSymbolicLink()) {
            throw new ToolchainStoreError(
                'openfoam.toolchain-manifest-invalid',
                `The toolchain directory is not private: ${directory}`,
                severity
            );
        }
        let realDirectory: string;
        try {
            realDirectory = fs.realpathSync(directory);
        } catch {
            throw new ToolchainStoreError(
                'openfoam.toolchain-manifest-invalid',
                `The toolchain directory cannot be read: ${directory}`,
                severity
            );
        }
        if (!isDirectChild(root, realDirectory, id)) {
            throw new ToolchainStoreError(
                'openfoam.toolchain-manifest-invalid',
                `The toolchain directory escapes the manifest root: ${directory}`,
                severity
            );
        }
        const file = path.join(realDirectory, OPENFOAM_TOOLCHAIN_MANIFEST_FILE);
        let entry: fs.Stats;
        try {
            entry = fs.lstatSync(file);
        } catch (error) {
            if (isMissing(error)) {
                throw new ToolchainStoreError('openfoam.toolchain-manifest-missing', `The toolchain ${id} has no manifest.`, severity);
            }
            throw error;
        }
        if (!entry.isFile() || entry.isSymbolicLink() || entry.size === 0 || entry.size > OPENFOAM_TOOLCHAIN_MANIFEST_MAX_BYTES) {
            throw new ToolchainStoreError('openfoam.toolchain-manifest-invalid', `The toolchain manifest is invalid: ${file}`, severity);
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {
            throw new ToolchainStoreError(
                'openfoam.toolchain-manifest-invalid',
                `The toolchain manifest is not valid JSON: ${file}`,
                severity
            );
        }
        if (!isValidNukeToolchainDescriptor(parsed)) {
            throw new ToolchainStoreError(
                'openfoam.toolchain-manifest-invalid',
                `The toolchain manifest is not a valid descriptor: ${file}`,
                severity
            );
        }
        if (parsed.id !== id || parsed.provider !== OPENFOAM_TOOLCHAIN_PROVIDER_ID) {
            throw new ToolchainStoreError(
                'openfoam.toolchain-manifest-invalid',
                `The toolchain manifest does not belong to ${id}: ${file}`,
                severity
            );
        }
        return parsed;
    }

    /** Persist one descriptor atomically with private permissions. */
    protected saveManifest(descriptor: NukeToolchainDescriptor): void {
        if (!isValidNukeToolchainDescriptor(descriptor) || descriptor.provider !== OPENFOAM_TOOLCHAIN_PROVIDER_ID) {
            throw new ToolchainStoreError('openfoam.toolchain-manifest-invalid', 'The toolchain descriptor is invalid.');
        }
        const root = this.ensureRoot();
        const directory = this.directoryFor(root, descriptor.id);
        let entry: fs.Stats | undefined;
        try {
            entry = fs.lstatSync(directory);
        } catch (error) {
            if (!isMissing(error)) {
                throw error;
            }
        }
        if (entry === undefined) {
            fs.mkdirSync(directory, { mode: 0o700 });
        } else if (!entry.isDirectory() || entry.isSymbolicLink()) {
            throw new ToolchainStoreError('openfoam.toolchain-manifest-invalid', `The toolchain directory is not private: ${directory}`);
        }
        fs.chmodSync(directory, 0o700);
        const payload = JSON.stringify(descriptor, undefined, 2);
        if (Buffer.byteLength(payload, 'utf8') > OPENFOAM_TOOLCHAIN_MANIFEST_MAX_BYTES) {
            throw new ToolchainStoreError('openfoam.toolchain-manifest-too-large', 'The toolchain manifest is too large to save.');
        }
        writePrivateFile(directory, OPENFOAM_TOOLCHAIN_MANIFEST_FILE, payload);
    }

    /** Valid manifests currently on disk, with warnings for malformed entries. */
    protected registered(root: string | undefined, findings: NukeToolchainFinding[]): NukeToolchainDescriptor[] {
        if (root === undefined) {
            return [];
        }
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(root, { withFileTypes: true });
        } catch (error) {
            throw new ToolchainStoreError('openfoam.toolchain-root-unreadable', `The toolchain root cannot be read: ${root}`);
        }
        const descriptors: NukeToolchainDescriptor[] = [];
        const sorted = entries
            .filter((entry) => entry.isDirectory() && isSafeId(entry.name))
            .sort((left, right) => left.name.localeCompare(right.name));
        if (sorted.length > OPENFOAM_TOOLCHAIN_SCAN_MAX_ENTRIES) {
            findings.push(
                finding(
                    'warning',
                    'openfoam.toolchain-discovery-truncated',
                    `Only the first ${OPENFOAM_TOOLCHAIN_SCAN_MAX_ENTRIES} toolchain manifests were inspected.`,
                    root
                )
            );
        }
        for (const entry of sorted.slice(0, OPENFOAM_TOOLCHAIN_SCAN_MAX_ENTRIES)) {
            try {
                descriptors.push(this.loadManifest(root, entry.name, 'warning'));
            } catch (error) {
                findings.push(errorFinding(error, 'openfoam.toolchain-manifest-invalid', path.join(root, entry.name)));
            }
        }
        return descriptors;
    }

    /** Active, malformed, and retired registrations all reserve their ids. */
    protected usedIds(root: string | undefined): Set<string> {
        const used = new Set<string>();
        if (root === undefined) {
            return used;
        }
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(root, { withFileTypes: true });
        } catch {
            return used;
        }
        for (const entry of entries) {
            if (entry.isDirectory()) {
                const name = entry.name.startsWith(REMOVED_TOOLCHAIN_PREFIX)
                    ? entry.name.slice(REMOVED_TOOLCHAIN_PREFIX.length)
                    : entry.name;
                const id = normalizeNukeToolchainId(name);
                if (id !== undefined) {
                    used.add(id);
                }
            }
        }
        return used;
    }

    /** Allocate one unique id for a detected or newly registered tree. */
    protected uniqueId(base: string, bashrc: string, used: Set<string>): string {
        const trimmed = base.slice(0, 100);
        if (!used.has(trimmed)) {
            return trimmed;
        }
        for (const length of [8, 12, 16]) {
            const candidate = `${trimmed}-${openFOAMToolchainHash(bashrc, length)}`;
            if (!used.has(candidate)) {
                return candidate;
            }
        }
        let counter = 2;
        while (used.has(`${trimmed}-${openFOAMToolchainHash(bashrc, 16)}-${counter}`)) {
            counter += 1;
        }
        return `${trimmed}-${openFOAMToolchainHash(bashrc, 16)}-${counter}`;
    }

    /** Bounded one-level scan for directories with one of the accepted prefixes. */
    protected scanDirectories(directory: string, prefixes: readonly string[], findings: NukeToolchainFinding[]): string[] {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(directory, { withFileTypes: true });
        } catch (error) {
            if (!isMissing(error)) {
                findings.push(
                    finding(
                        'warning',
                        'openfoam.toolchain-discovery-unreadable',
                        `The discovery folder cannot be read: ${directory}`,
                        directory
                    )
                );
            }
            return [];
        }
        const sorted = entries.sort((left, right) => left.name.localeCompare(right.name));
        if (sorted.length > OPENFOAM_TOOLCHAIN_SCAN_MAX_ENTRIES) {
            findings.push(
                finding(
                    'warning',
                    'openfoam.toolchain-discovery-truncated',
                    `Only the first ${OPENFOAM_TOOLCHAIN_SCAN_MAX_ENTRIES} entries were inspected in ${directory}.`,
                    directory
                )
            );
        }
        const matches: string[] = [];
        for (const entry of sorted.slice(0, OPENFOAM_TOOLCHAIN_SCAN_MAX_ENTRIES)) {
            if (!entry.isDirectory() && !entry.isSymbolicLink()) {
                continue;
            }
            const name = entry.name.toLowerCase();
            if (prefixes.some((prefix) => name.startsWith(prefix))) {
                matches.push(path.join(directory, entry.name));
            }
        }
        return matches;
    }

    /** Bounded search locations in stable order. */
    protected discoveryScans(): DiscoveryScan[] {
        const scans: DiscoveryScan[] = [];
        const nukeDir = this.environment.NUKE_DIR?.trim();
        if (nukeDir) {
            scans.push({ directory: path.resolve(nukeDir), prefixes: ['openfoam'] });
        }
        scans.push({ directory: path.join(this.homeDirectory, 'openfoam'), prefixes: ['openfoam-'] });
        scans.push({ directory: path.join(this.homeDirectory, 'OpenFOAM'), prefixes: ['openfoam-'] });
        // Managed source trees installed by the copyable setup command.
        scans.push({ directory: path.join(this.root, 'src'), prefixes: ['openfoam'] });
        scans.push({ directory: this.optRoot, prefixes: ['openfoam'] });
        scans.push({ directory: this.usrLibRoot, prefixes: ['openfoam'] });
        return scans;
    }

    /** Canonical bashrc candidates from explicit roots and bounded scans. */
    protected detectBashrcs(findings: NukeToolchainFinding[]): string[] {
        const found = new Set<string>();
        const add = (bashrc: string): void => {
            const canonical = existingBashrc(bashrc);
            if (canonical !== undefined) {
                found.add(canonical);
            }
        };
        const addRoot = (root: string | undefined): void => {
            if (root && root.trim().length > 0) {
                add(path.join(path.resolve(root.trim()), 'etc', 'bashrc'));
            }
        };
        addRoot(this.environment.WM_PROJECT_DIR);
        addRoot(this.environment.NUKE_DIR);
        for (const scan of this.discoveryScans()) {
            for (const directory of this.scanDirectories(scan.directory, scan.prefixes, findings)) {
                addRoot(directory);
            }
        }
        return [...found].sort((left, right) => left.localeCompare(right));
    }

    /** List registered manifests and unregistered detected candidates. */
    discover(): OpenFOAMToolchainDiscovery {
        const findings: NukeToolchainFinding[] = [];
        let root: string | undefined;
        let success = true;
        try {
            root = this.existingRoot();
        } catch (error) {
            findings.push(errorFinding(error, 'openfoam.toolchain-root-unreadable', this.root));
            return { success: false, candidates: [], findings };
        }
        const current = root === undefined ? {} : readCurrentFile(root);
        if (current.finding !== undefined) {
            findings.push(current.finding);
        }
        let registered: NukeToolchainDescriptor[] = [];
        try {
            registered = this.registered(root, findings);
        } catch (error) {
            findings.push(errorFinding(error, 'openfoam.toolchain-root-unreadable', this.root));
            return { success: false, candidates: [], findings };
        }
        const candidates: OpenFOAMToolchainCandidate[] = registered.map((descriptor) => ({
            descriptor,
            registered: true,
            current: descriptor.id === current.id
        }));
        if (current.id !== undefined && !registered.some((descriptor) => descriptor.id === current.id)) {
            findings.push(
                finding('warning', 'openfoam.toolchain-current-missing', `The current pointer refers to a missing toolchain: ${current.id}`)
            );
        }
        const registeredBashrcs = new Set<string>();
        for (const descriptor of registered) {
            const bashrc = descriptorBashrc(descriptor);
            if (bashrc !== undefined) {
                registeredBashrcs.add(existingBashrc(bashrc) ?? path.resolve(bashrc));
            }
        }
        const used = this.usedIds(root);
        for (const descriptor of registered) {
            used.add(descriptor.id);
        }
        const detected = this.detectBashrcs(findings).filter((bashrc) => !registeredBashrcs.has(bashrc));
        for (const bashrc of detected) {
            if (candidates.length >= OPENFOAM_TOOLCHAIN_DISCOVERY_MAX_CANDIDATES) {
                findings.push(
                    finding(
                        'warning',
                        'openfoam.toolchain-discovery-truncated',
                        `Only the first ${OPENFOAM_TOOLCHAIN_DISCOVERY_MAX_CANDIDATES} toolchain candidates were reported.`
                    )
                );
                break;
            }
            const rootPath = path.dirname(path.dirname(bashrc));
            const id = this.uniqueId(openFOAMToolchainBaseId(rootPath), bashrc, used);
            used.add(id);
            const descriptor = createOpenFOAMToolchainDescriptor({
                id,
                root: rootPath,
                bashrc,
                platform: { os: this.platform === 'darwin' ? 'darwin' : this.platform === 'win32' ? 'win32' : 'linux', arch: this.arch }
            });
            descriptor.payload = {
                ...descriptor.payload,
                openfoamDetected: true,
                ...(this.isManagedRoot(rootPath) ? { openfoamManaged: true } : {})
            };
            candidates.push({ descriptor, registered: false, current: false });
        }
        return { success, candidates, findings };
    }

    /** One registered descriptor and whether it is current. */
    get(id: unknown): { descriptor?: NukeToolchainDescriptor; current: boolean; findings: NukeToolchainFinding[] } {
        const normalized = normalizeNukeToolchainId(id);
        if (normalized === undefined) {
            return {
                current: false,
                findings: [finding('error', 'openfoam.toolchain-invalid-id', 'The selected toolchain id is invalid.')]
            };
        }
        const findings: NukeToolchainFinding[] = [];
        let root: string | undefined;
        try {
            root = this.existingRoot();
        } catch (error) {
            return { current: false, findings: [errorFinding(error, 'openfoam.toolchain-root-unreadable', this.root)] };
        }
        if (root === undefined) {
            return {
                current: false,
                findings: [finding('error', 'openfoam.toolchain-missing', 'No OpenFOAM toolchain is registered.', this.root)]
            };
        }
        const current = readCurrentFile(root);
        if (current.finding !== undefined) {
            findings.push(current.finding);
        }
        try {
            const descriptor = this.loadManifest(root, normalized, 'error');
            return { descriptor, current: normalized === current.id, findings };
        } catch (error) {
            return { current: false, findings: [...findings, errorFinding(error, 'openfoam.toolchain-missing')] };
        }
    }

    /** Register one existing canonical `etc/bashrc` without running it. */
    registerExisting(
        request: { bashrc?: unknown; pythonCommand?: unknown; label?: unknown } | undefined
    ): OpenFOAMToolchainRegisterOutcome {
        try {
            const tree = canonicalOpenFOAMTree(request?.bashrc, this.platform);
            const pythonCommand = typeof request?.pythonCommand === 'string' ? request.pythonCommand.trim() : undefined;
            if (pythonCommand !== undefined && (pythonCommand.length === 0 || pythonCommand.length > 4096)) {
                throw new ToolchainStoreError(
                    'openfoam.toolchain-invalid-python',
                    'The Python interpreter path must be between 1 and 4096 characters.'
                );
            }
            const label = typeof request?.label === 'string' ? request.label.trim().slice(0, 256) : undefined;
            if (request?.label !== undefined && typeof request.label !== 'string') {
                throw new ToolchainStoreError('openfoam.toolchain-invalid-label', 'The toolchain label must be text.');
            }
            const root = this.ensureRoot();
            const registered = this.registered(root, []);
            const existing = registered.find((descriptor) => {
                const bashrc = descriptorBashrc(descriptor);
                return bashrc !== undefined && (existingBashrc(bashrc) ?? path.resolve(bashrc)) === tree.bashrc;
            });
            if (existing !== undefined) {
                const payload = openFOAMToolchainPayload(existing);
                const updated = createOpenFOAMToolchainDescriptor({
                    id: existing.id,
                    root: tree.root,
                    bashrc: tree.bashrc,
                    label: label || existing.label,
                    pythonCommand: pythonCommand ?? payload.pythonCommand,
                    platform: existing.platform,
                    installedAt: existing.installedAt
                });
                if (this.isManagedRoot(tree.root)) {
                    updated.payload = { ...updated.payload, openfoamManaged: true };
                }
                this.saveManifest(updated);
                return {
                    descriptor: updated,
                    created: false,
                    findings: [
                        finding('info', 'openfoam.toolchain-already-registered', `OpenFOAM is already registered as ${existing.id}.`)
                    ]
                };
            }
            const used = this.usedIds(root);
            for (const descriptor of registered) {
                used.add(descriptor.id);
            }
            const id = this.uniqueId(openFOAMToolchainBaseId(tree.root), tree.bashrc, used);
            const descriptor = createOpenFOAMToolchainDescriptor({
                id,
                root: tree.root,
                bashrc: tree.bashrc,
                ...(label ? { label } : {}),
                ...(pythonCommand ? { pythonCommand } : {}),
                platform: { os: this.platform === 'darwin' ? 'darwin' : this.platform === 'win32' ? 'win32' : 'linux', arch: this.arch }
            });
            if (this.isManagedRoot(tree.root)) {
                descriptor.payload = { ...descriptor.payload, openfoamManaged: true };
            }
            this.saveManifest(descriptor);
            return { descriptor, created: true, findings: [] };
        } catch (error) {
            return {
                created: false,
                findings: [errorFinding(error, 'openfoam.toolchain-register-failed')]
            };
        }
    }

    /** Probe one registered tree and persist its new health, versions, and time. */
    async validate(id: unknown, probe: OpenFOAMToolchainProbe): Promise<OpenFOAMToolchainValidateOutcome> {
        const normalized = normalizeNukeToolchainId(id);
        if (normalized === undefined) {
            return { findings: [finding('error', 'openfoam.toolchain-invalid-id', 'The selected toolchain id is invalid.')] };
        }
        const findings: NukeToolchainFinding[] = [];
        let root: string | undefined;
        try {
            root = this.existingRoot();
        } catch (error) {
            return { findings: [errorFinding(error, 'openfoam.toolchain-root-unreadable', this.root)] };
        }
        if (root === undefined) {
            return { findings: [finding('error', 'openfoam.toolchain-missing', 'No OpenFOAM toolchain is registered.', this.root)] };
        }
        let descriptor: NukeToolchainDescriptor;
        try {
            descriptor = this.loadManifest(root, normalized, 'error');
        } catch (error) {
            return { findings: [errorFinding(error, 'openfoam.toolchain-missing')] };
        }
        const payload = openFOAMToolchainPayload(descriptor);
        const recordedBashrc = descriptorBashrc(descriptor);
        let health: NukeToolchainHealthResult;
        let status: FfnEnvironmentStatus | undefined;
        try {
            status = await probe({
                ...(recordedBashrc ? { bashrc: recordedBashrc } : {}),
                ...(payload.pythonCommand ? { pythonCommand: payload.pythonCommand } : {})
            });
            health = mapOpenFOAMEnvironmentToHealth(status);
        } catch (error) {
            health = {
                state: 'broken',
                findings: [
                    finding(
                        'error',
                        'openfoam.toolchain-probe-failed',
                        error instanceof Error ? error.message : String(error),
                        descriptor.paths.bashrc
                    )
                ],
                checkedAt: new Date().toISOString()
            };
        }
        try {
            const current = this.loadManifest(root, normalized, 'error');
            if (descriptorBashrc(current) !== recordedBashrc || openFOAMToolchainPayload(current).pythonCommand !== payload.pythonCommand) {
                throw new ToolchainStoreError(
                    'openfoam.toolchain-registration-changed',
                    'The toolchain changed during validation. Validate it again.'
                );
            }
            const updated = applyOpenFOAMToolchainHealth(current, health, status === undefined ? {} : openFOAMToolchainVersions(status));
            this.saveManifest(updated);
            return { descriptor: updated, health, findings };
        } catch (error) {
            findings.push(errorFinding(error, 'openfoam.toolchain-manifest-write', this.manifestPath(root, normalized)));
            return { findings };
        }
    }

    /** Set or clear the current pointer without ever leaving it dangling. */
    setCurrent(id: unknown): OpenFOAMToolchainCurrentOutcome {
        const normalized =
            id === undefined || id === null || (typeof id === 'string' && id.trim().length === 0)
                ? undefined
                : normalizeNukeToolchainId(id);
        if (id !== undefined && id !== null && !(typeof id === 'string' && id.trim().length === 0) && normalized === undefined) {
            return {
                success: false,
                findings: [finding('error', 'openfoam.toolchain-invalid-id', 'The selected toolchain id is invalid.')]
            };
        }
        let root: string;
        try {
            root = this.ensureRoot();
        } catch (error) {
            return { success: false, findings: [errorFinding(error, 'openfoam.toolchain-root-unreadable', this.root)] };
        }
        const file = path.join(root, OPENFOAM_TOOLCHAIN_CURRENT_FILE);
        if (normalized === undefined) {
            try {
                fs.rmSync(file, { force: true });
                return { success: true, findings: [] };
            } catch (error) {
                return { success: false, findings: [errorFinding(error, 'openfoam.toolchain-current-write', file)] };
            }
        }
        try {
            this.loadManifest(root, normalized, 'error');
        } catch (error) {
            return { success: false, findings: [errorFinding(error, 'openfoam.toolchain-missing')] };
        }
        try {
            writePrivateFile(root, OPENFOAM_TOOLCHAIN_CURRENT_FILE, `${normalized}\n`);
            return { success: true, currentId: normalized, findings: [] };
        } catch (error) {
            return { success: false, findings: [errorFinding(error, 'openfoam.toolchain-current-write', file)] };
        }
    }

    /** Retire one registration atomically, reserving its id for existing project pins. */
    remove(id: unknown): NukeToolchainOperationResult {
        const normalized = normalizeNukeToolchainId(id);
        if (normalized === undefined) {
            return {
                success: false,
                findings: [finding('error', 'openfoam.toolchain-invalid-id', 'The selected toolchain id is invalid.')]
            };
        }
        let root: string;
        try {
            root = this.ensureRoot();
        } catch (error) {
            return { success: false, findings: [errorFinding(error, 'openfoam.toolchain-root-unreadable', this.root)] };
        }
        const current = readCurrentFile(root);
        if (current.id === normalized) {
            return {
                success: false,
                findings: [
                    finding('error', 'openfoam.toolchain-current-in-use', `Select another current toolchain before removing ${normalized}.`)
                ]
            };
        }
        const directory = this.directoryFor(root, normalized);
        let entry: fs.Stats;
        try {
            entry = fs.lstatSync(directory);
        } catch (error) {
            return { success: false, findings: [errorFinding(error, 'openfoam.toolchain-missing', directory)] };
        }
        if (!entry.isDirectory() || entry.isSymbolicLink()) {
            return {
                success: false,
                findings: [
                    finding(
                        'error',
                        'openfoam.toolchain-manifest-invalid',
                        `The toolchain directory is not private: ${directory}`,
                        directory
                    )
                ]
            };
        }
        const real = fs.realpathSync(directory);
        if (!isDirectChild(root, real, normalized)) {
            return {
                success: false,
                findings: [
                    finding(
                        'error',
                        'openfoam.toolchain-manifest-invalid',
                        `The toolchain directory escapes the manifest root: ${directory}`,
                        directory
                    )
                ]
            };
        }
        try {
            fs.renameSync(real, path.join(root, REMOVED_TOOLCHAIN_PREFIX + normalized));
            return { success: true, findings: [] };
        } catch (error) {
            return { success: false, findings: [errorFinding(error, 'openfoam.toolchain-remove-failed', real)] };
        }
    }

    /** Current registered id, if the pointer resolves. */
    currentId(): string | undefined {
        let root: string | undefined;
        try {
            root = this.existingRoot();
        } catch {
            return undefined;
        }
        if (root === undefined) {
            return undefined;
        }
        const current = readCurrentFile(root);
        if (current.id === undefined) {
            return undefined;
        }
        try {
            this.loadManifest(root, current.id, 'error');
            return current.id;
        } catch {
            return undefined;
        }
    }

    /** Resolve explicit, project, preference, then the current pointer. */
    resolve(options: OpenFOAMToolchainResolveOptions = {}): OpenFOAMToolchainResolveResult {
        const findings: NukeToolchainFinding[] = [];
        for (const raw of [options.explicitToolchainId, options.projectToolchainId, options.preferenceToolchainId]) {
            if (
                raw !== undefined &&
                raw !== null &&
                !(typeof raw === 'string' && raw.trim().length === 0) &&
                normalizeNukeToolchainId(raw) === undefined
            ) {
                return {
                    success: false,
                    findings: [finding('error', 'openfoam.toolchain-invalid-id', 'A pinned toolchain id is invalid.')]
                };
            }
        }
        let root: string | undefined;
        try {
            root = this.existingRoot();
        } catch (error) {
            return { success: false, findings: [errorFinding(error, 'openfoam.toolchain-root-unreadable', this.root)] };
        }
        const registered = root === undefined ? [] : this.registered(root, findings);
        const byId = new Map(registered.map((descriptor) => [descriptor.id, descriptor]));
        const requested: Array<[unknown, NukeToolchainResolution['provenance']]> = [
            [options.explicitToolchainId, 'request'],
            [options.projectToolchainId, 'project'],
            [options.preferenceToolchainId, 'setting']
        ];
        for (const [raw, provenance] of requested) {
            if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim().length === 0)) {
                continue;
            }
            const id = normalizeNukeToolchainId(raw);
            if (id === undefined) {
                return {
                    success: false,
                    findings: [...findings, finding('error', 'openfoam.toolchain-invalid-id', 'A pinned toolchain id is invalid.')]
                };
            }
            const descriptor = byId.get(id);
            if (descriptor === undefined) {
                return {
                    success: false,
                    findings: [
                        ...findings,
                        finding(
                            'error',
                            'openfoam.toolchain-unresolved',
                            `The ${provenance} toolchain ${id} is not registered on this machine.`
                        )
                    ]
                };
            }
            return {
                success: true,
                resolution: { descriptor, provenance, warnings: descriptor.warnings ?? [] },
                findings
            };
        }
        if (root === undefined) {
            return { success: true, findings };
        }
        const current = readCurrentFile(root);
        if (current.finding !== undefined) {
            findings.push(current.finding);
        }
        if (current.id === undefined) {
            return { success: true, findings };
        }
        const descriptor = byId.get(current.id);
        if (descriptor === undefined) {
            return {
                success: false,
                findings: [
                    ...findings,
                    finding(
                        'error',
                        'openfoam.toolchain-current-missing',
                        `The current toolchain ${current.id} is not registered on this machine.`
                    )
                ]
            };
        }
        return {
            success: true,
            resolution: { descriptor, provenance: 'managed', warnings: descriptor.warnings ?? [] },
            findings
        };
    }
}
