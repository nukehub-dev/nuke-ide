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
 * Verified workspace artifact routing for notebook results and analysis
 * previews.
 *
 * A saved notebook can mention any path, MIME or command id, but nothing in an
 * output, metadata or printed string can trigger a command. Opening an
 * artifact requires a workspace-contained regular file, an explicit command
 * allowlist entry, an unexpired in-memory authorization bound to the exact
 * artifact fingerprint (`size`, `mtime`, `etag`), command id and arguments,
 * and a fresh stat immediately before the command runs. Tokens are
 * single-use. Symlink segments and paths outside workspace roots fail closed.
 *
 * @module nuke-notebook/browser/results
 */

import { inject, injectable, unmanaged } from '@theia/core/shared/inversify';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { Disposable } from '@theia/core/lib/common/disposable';
import { URI } from '@theia/core/lib/common/uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';

export interface ArtifactFingerprint {
    readonly size: number;
    readonly mtime: number;
    readonly etag: string;
}

export type ArtifactFailureReason =
    | 'invalidRequest'
    | 'invalidUri'
    | 'unsupportedScheme'
    | 'outsideWorkspace'
    | 'symlink'
    | 'missing'
    | 'notFile'
    | 'stale'
    | 'fingerprintChanged'
    | 'unauthorized'
    | 'commandNotAllowed'
    | 'missingCommand'
    | 'capacity'
    | 'commandFailed';

export interface ArtifactFailure {
    readonly ok: false;
    readonly reason: ArtifactFailureReason;
    readonly message: string;
}

export interface ArtifactValidationSuccess {
    readonly ok: true;
    readonly uri: URI;
    readonly canonicalUri: string;
    readonly path: string;
    readonly relativePath: string;
    readonly rootPath: string;
    readonly fingerprint: ArtifactFingerprint;
    readonly stat: ArtifactStatLike;
}

export type ArtifactValidationResult = ArtifactValidationSuccess | ArtifactFailure;

export interface ArtifactStatLike {
    readonly isFile?: boolean;
    readonly isDirectory?: boolean;
    readonly isSymbolicLink?: boolean;
    readonly size?: number;
    readonly mtime?: number;
    readonly etag?: string;
    readonly resource?: { readonly path?: { toString(): string }; toString?(): string };
}

export interface RegisterArtifactActionInput {
    readonly uri: string;
    readonly commandId: string;
    readonly invokeArgs?: readonly unknown[];
    readonly ttlMs?: number;
}

export type RegisterArtifactActionResult =
    | {
          readonly ok: true;
          readonly authorizationToken: string;
          readonly expiresAt: number;
          readonly fingerprint: ArtifactFingerprint;
          readonly uri: string;
          readonly relativePath: string;
          readonly commandId: string;
      }
    | ArtifactFailure;

export interface OpenArtifactRequest {
    readonly uri: string;
    readonly commandId: string;
    readonly invokeArgs?: readonly unknown[];
    readonly authorizationToken?: string;
}

export type OpenArtifactResult =
    | {
          readonly ok: true;
          readonly uri: string;
          readonly relativePath: string;
          readonly commandId: string;
          readonly result: unknown;
          readonly message: string;
      }
    | ArtifactFailure;

export interface NotebookArtifactServiceOptions {
    /** Explicit allowlist of commands that may open verified workspace artifacts. */
    readonly allowedCommands?: readonly string[];
    readonly authorizationTtlMs?: number;
    readonly maxAuthorizations?: number;
    readonly now?: () => number;
    /** Optional host realpath resolver; symlink segments are rejected even without it. */
    readonly realpath?: (path: string) => Promise<string | undefined>;
}

export interface ArtifactAuthorizationSummary {
    readonly token: string;
    readonly uri: string;
    readonly commandId: string;
    readonly fingerprint: ArtifactFingerprint;
    readonly expiresAt: number;
}

interface StoredAuthorization extends ArtifactAuthorizationSummary {
    readonly invokeArgs: readonly unknown[];
}

interface FileServiceLike {
    resolve(resource: URI, options?: { readonly resolveMetadata?: boolean }): Promise<ArtifactStatLike>;
}

interface WorkspaceServiceLike {
    tryGetRoots?(): ReadonlyArray<{ readonly resource?: URI }>;
    readonly roots?: Promise<ReadonlyArray<{ readonly resource?: URI }>>;
    readonly workspace?: { readonly resource?: URI };
}

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const MIN_TTL_MS = 1_000;
const MAX_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_AUTHORIZATIONS = 64;
const MAX_AUTHORIZATION_ARGS = 16;
const MAX_ARG_DEPTH = 8;
const MAX_ARG_NODES = 512;
const MAX_ARG_STRING = 4_096;
const MAX_MESSAGE_LENGTH = 240;
const COMMAND_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

let fallbackTokenCounter = 0;

function failure(reason: ArtifactFailureReason, message: string): ArtifactFailure {
    return { ok: false, reason, message: message.length > MAX_MESSAGE_LENGTH ? `${message.slice(0, MAX_MESSAGE_LENGTH - 3)}...` : message };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

/** Derive a serializable fingerprint from a stat-like value. */
export function artifactFingerprintFromStat(stat: ArtifactStatLike | undefined | null): ArtifactFingerprint | undefined {
    if (!stat || typeof stat !== 'object') {
        return undefined;
    }
    if (typeof stat.size !== 'number' || !Number.isFinite(stat.size) || stat.size < 0) {
        return undefined;
    }
    if (typeof stat.mtime !== 'number' || !Number.isFinite(stat.mtime) || stat.mtime < 0) {
        return undefined;
    }
    const etag = typeof stat.etag === 'string' ? stat.etag : '';
    return { size: stat.size, mtime: stat.mtime, etag };
}

export function artifactFingerprintsEqual(left: ArtifactFingerprint | undefined, right: ArtifactFingerprint | undefined): boolean {
    return !!left && !!right && left.size === right.size && left.mtime === right.mtime && left.etag === right.etag;
}

function normalizePathForContainment(path: string): string {
    const normalized = path.replace(/\\/g, '/');
    if (normalized.length > 1 && normalized.endsWith('/')) {
        return normalized.slice(0, -1);
    }
    return normalized;
}

function isPathContained(target: string, root: string): boolean {
    const normalizedTarget = normalizePathForContainment(target);
    const normalizedRoot = normalizePathForContainment(root);
    if (normalizedRoot === '/') {
        return normalizedTarget.startsWith('/');
    }
    if (normalizedTarget === normalizedRoot) {
        return true;
    }
    return normalizedTarget.startsWith(`${normalizedRoot}/`);
}

function hasTraversalSegment(raw: string): boolean {
    return raw
        .replace(/\\/g, '/')
        .split('/')
        .some((segment) => segment === '..' || segment === '.');
}

function parseFileUri(input: unknown): { ok: true; uri: URI; path: string } | ArtifactFailure {
    if (typeof input !== 'string') {
        return failure('invalidRequest', 'An artifact URI is required.');
    }
    const raw = input.trim();
    if (!raw || raw.length > 4_096 || /[\u0000-\u001f\u007f]/.test(raw)) {
        return failure('invalidUri', 'The artifact URI is invalid.');
    }
    const schemeMatch = /^[A-Za-z][A-Za-z0-9+.-]*:/.exec(raw);
    let uri: URI;
    if (schemeMatch) {
        try {
            uri = new URI(raw);
        } catch {
            return failure('invalidUri', 'The artifact URI is malformed.');
        }
        if (uri.scheme !== 'file') {
            return failure('unsupportedScheme', 'Artifact actions accept file workspace artifacts only.');
        }
    } else {
        const absolute = /^(?:\/|[A-Za-z]:[\\/])/.test(raw);
        if (!absolute || raw.startsWith('//')) {
            return failure('invalidUri', 'Artifact paths must be absolute workspace files.');
        }
        try {
            uri = URI.fromFilePath(raw);
        } catch {
            return failure('invalidUri', 'The artifact path is malformed.');
        }
        if (uri.scheme !== 'file') {
            return failure('unsupportedScheme', 'Artifact actions accept file workspace artifacts only.');
        }
    }
    if (uri.query || uri.fragment) {
        return failure('invalidUri', 'Artifact URIs must not carry query or fragment components.');
    }
    const decodedPath = uri.path.toString();
    if (!decodedPath || !decodedPath.startsWith('/') || hasTraversalSegment(decodedPath) || hasTraversalSegment(raw)) {
        return failure('invalidUri', 'Artifact paths must be normalized absolute workspace paths.');
    }
    const canonical = uri.normalizePath();
    const path = canonical.path.toString();
    if (!path.startsWith('/') || hasTraversalSegment(path)) {
        return failure('invalidUri', 'Artifact paths must be normalized absolute workspace paths.');
    }
    return { ok: true, uri: canonical, path };
}

function validateCommandId(commandId: unknown): string | ArtifactFailure {
    if (typeof commandId !== 'string') {
        return failure('invalidRequest', 'An artifact command id is required.');
    }
    const trimmed = commandId.trim();
    if (!COMMAND_ID_PATTERN.test(trimmed)) {
        return failure('commandNotAllowed', 'The artifact action command id is invalid.');
    }
    return trimmed;
}

function cloneValidatedArgs(input: unknown): { ok: true; args: unknown[] } | ArtifactFailure {
    if (input === undefined) {
        return { ok: true, args: [] };
    }
    if (!Array.isArray(input)) {
        return failure('invalidRequest', 'Artifact action arguments must be an array.');
    }
    if (input.length > MAX_AUTHORIZATION_ARGS) {
        return failure('invalidRequest', 'Artifact action has too many arguments.');
    }
    let nodes = 0;
    const visit = (value: unknown, depth: number): { ok: true; value: unknown } | ArtifactFailure => {
        nodes += 1;
        if (nodes > MAX_ARG_NODES) {
            return failure('invalidRequest', 'Artifact action arguments exceed the size limit.');
        }
        if (depth > MAX_ARG_DEPTH) {
            return failure('invalidRequest', 'Artifact action arguments are nested too deeply.');
        }
        if (value === null || typeof value === 'boolean') {
            return { ok: true, value };
        }
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) {
                return failure('invalidRequest', 'Artifact action arguments must be finite numbers.');
            }
            return { ok: true, value };
        }
        if (typeof value === 'string') {
            if (value.length > MAX_ARG_STRING) {
                return failure('invalidRequest', 'Artifact action arguments contain an oversized string.');
            }
            return { ok: true, value };
        }
        if (Array.isArray(value)) {
            if (value.length > 64) {
                return failure('invalidRequest', 'Artifact action arguments contain an oversized array.');
            }
            const result: unknown[] = [];
            for (const entry of value) {
                const child = visit(entry, depth + 1);
                if (!child.ok) {
                    return child;
                }
                result.push(child.value);
            }
            return { ok: true, value: result };
        }
        if (isPlainObject(value)) {
            const keys = Object.keys(value);
            if (keys.length > 64) {
                return failure('invalidRequest', 'Artifact action arguments contain an oversized object.');
            }
            const result: Record<string, unknown> = {};
            for (const key of keys) {
                if (key === '__proto__' || key === 'constructor' || key === 'prototype' || key.length > 128) {
                    return failure('invalidRequest', 'Artifact action arguments contain an unsupported key.');
                }
                const child = visit(value[key], depth + 1);
                if (!child.ok) {
                    return child;
                }
                result[key] = child.value;
            }
            return { ok: true, value: result };
        }
        return failure('invalidRequest', 'Artifact action arguments must be JSON-safe values.');
    };
    const result: unknown[] = [];
    for (const entry of input) {
        const validated = visit(entry, 1);
        if (!validated.ok) {
            return validated;
        }
        result.push(validated.value);
    }
    return { ok: true, args: result };
}

function deepEqual(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) {
        return true;
    }
    if (Array.isArray(left) && Array.isArray(right)) {
        if (left.length !== right.length) {
            return false;
        }
        for (let index = 0; index < left.length; index += 1) {
            if (!deepEqual(left[index], right[index])) {
                return false;
            }
        }
        return true;
    }
    if (isPlainObject(left) && isPlainObject(right)) {
        const leftKeys = Object.keys(left);
        const rightKeys = Object.keys(right);
        if (leftKeys.length !== rightKeys.length) {
            return false;
        }
        for (const key of leftKeys) {
            if (!Object.prototype.hasOwnProperty.call(right, key) || !deepEqual(left[key], right[key])) {
                return false;
            }
        }
        return true;
    }
    return false;
}

function createToken(): string {
    const globalCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (globalCrypto?.randomUUID) {
        try {
            return globalCrypto.randomUUID();
        } catch {
            // fall through to the bounded local token
        }
    }
    fallbackTokenCounter += 1;
    return `artifact-action-${fallbackTokenCounter}-${Math.random().toString(36).slice(2, 12)}`;
}

@injectable()
export class NotebookArtifactService implements Disposable {
    protected readonly fileService: FileServiceLike;
    protected readonly workspaceService: WorkspaceServiceLike;
    protected readonly commands: Pick<CommandRegistry, 'getCommand' | 'executeCommand'>;
    protected readonly allowedCommands = new Set<string>();
    protected readonly authorizations = new Map<string, StoredAuthorization>();
    protected readonly ttlMs: number;
    protected readonly maxAuthorizations: number;
    protected readonly now: () => number;
    protected readonly realpath?: (path: string) => Promise<string | undefined>;
    protected disposed = false;

    constructor(
        @inject(FileService) fileService: FileService,
        @inject(WorkspaceService) workspaceService: WorkspaceService,
        @inject(CommandRegistry) commands: CommandRegistry,
        @unmanaged() options: NotebookArtifactServiceOptions = {}
    ) {
        this.fileService = fileService as unknown as FileServiceLike;
        this.workspaceService = workspaceService as unknown as WorkspaceServiceLike;
        this.commands = commands;
        for (const commandId of options.allowedCommands ?? []) {
            this.allowCommand(commandId);
        }
        // Nuke Visualizer's verified artifact opener is the built-in handoff
        // target; callers still need a preview-issued single-use authorization.
        this.allowCommand('nuke.viz.openVerifiedArtifact');
        const requestedTtl = options.authorizationTtlMs;
        this.ttlMs =
            typeof requestedTtl === 'number' && Number.isFinite(requestedTtl)
                ? Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Math.floor(requestedTtl)))
                : DEFAULT_TTL_MS;
        const requestedMax = options.maxAuthorizations;
        this.maxAuthorizations =
            typeof requestedMax === 'number' && Number.isFinite(requestedMax) && requestedMax > 0
                ? Math.floor(requestedMax)
                : DEFAULT_MAX_AUTHORIZATIONS;
        this.now = options.now ?? (() => Date.now());
        this.realpath = options.realpath;
    }

    dispose(): void {
        this.disposed = true;
        this.authorizations.clear();
    }

    /** Add a command id to the explicit artifact-action allowlist. */
    allowCommand(commandId: string): boolean {
        if (typeof commandId !== 'string') {
            return false;
        }
        const trimmed = commandId.trim();
        if (!COMMAND_ID_PATTERN.test(trimmed)) {
            return false;
        }
        this.allowedCommands.add(trimmed);
        return true;
    }

    removeAllowedCommand(commandId: string): boolean {
        return this.allowedCommands.delete(commandId.trim());
    }

    isCommandAllowed(commandId: string): boolean {
        return this.allowedCommands.has(commandId.trim());
    }

    getAuthorizationSummaries(): readonly ArtifactAuthorizationSummary[] {
        this.pruneExpired();
        return [...this.authorizations.values()].map((entry) => ({
            token: entry.token,
            uri: entry.uri,
            commandId: entry.commandId,
            fingerprint: entry.fingerprint,
            expiresAt: entry.expiresAt
        }));
    }

    protected async workspaceRoots(): Promise<Array<{ uri: URI; path: string }>> {
        let roots: ReadonlyArray<{ readonly resource?: URI }> = [];
        try {
            roots = this.workspaceService.tryGetRoots?.() ?? [];
        } catch {
            roots = [];
        }
        if (roots.length === 0) {
            try {
                roots = (await this.workspaceService.roots) ?? [];
            } catch {
                roots = [];
            }
        }
        const result: Array<{ uri: URI; path: string }> = [];
        for (const root of roots) {
            const resource = root?.resource;
            if (!resource || resource.scheme !== 'file') {
                continue;
            }
            const path = rootPathOf(resource);
            if (path) {
                result.push({ uri: resource, path });
            }
        }
        return result;
    }

    /**
     * Validate that a URI/path addresses an existing regular file inside a
     * workspace root with no symlink segments, and return its fingerprint.
     */
    async validateArtifact(input: string): Promise<ArtifactValidationResult> {
        const parsed = parseFileUri(input);
        if (!parsed.ok) {
            return parsed;
        }
        const roots = await this.workspaceRoots();
        if (roots.length === 0) {
            return failure('outsideWorkspace', 'No workspace folder is open for verified artifact actions.');
        }
        const matchingRoots = roots
            .filter((root) => isPathContained(parsed.path, root.path))
            .sort((left, right) => right.path.length - left.path.length);
        if (matchingRoots.length === 0) {
            return failure('outsideWorkspace', 'The artifact is outside the open workspace.');
        }
        const root = matchingRoots[0];
        if (parsed.path === root.path) {
            return failure('notFile', 'The artifact path names a workspace folder, not a file.');
        }
        const relativePath = normalizePathForContainment(parsed.path)
            .slice(normalizePathForContainment(root.path).length)
            .replace(/^\/+/, '');
        if (!relativePath) {
            return failure('notFile', 'The artifact path names a workspace folder, not a file.');
        }
        const segments = relativePath.split('/').filter((segment) => segment.length > 0);
        if (segments.length === 0) {
            return failure('notFile', 'The artifact path names a workspace folder, not a file.');
        }
        if (this.realpath) {
            try {
                const realTarget = await this.realpath(parsed.path);
                if (!realTarget) {
                    return failure('missing', 'The artifact could not be resolved on disk.');
                }
                const realRoots: string[] = [];
                for (const candidate of roots) {
                    const realRoot = await this.realpath(candidate.path);
                    if (realRoot) {
                        realRoots.push(realRoot);
                    }
                }
                if (!realRoots.some((candidate) => isPathContained(realTarget, candidate))) {
                    return failure('symlink', 'The artifact resolves outside the workspace.');
                }
            } catch {
                return failure('missing', 'The artifact could not be resolved on disk.');
            }
        }
        let currentPath = normalizePathForContainment(root.path);
        let finalStat: ArtifactStatLike | undefined;
        for (let index = 0; index < segments.length; index += 1) {
            currentPath = currentPath === '/' ? `/${segments[index]}` : `${currentPath}/${segments[index]}`;
            let segmentUri: URI;
            try {
                segmentUri = URI.fromFilePath(currentPath);
            } catch {
                return failure('invalidUri', 'The artifact path could not be resolved.');
            }
            let stat: ArtifactStatLike;
            try {
                stat = await this.fileService.resolve(segmentUri, { resolveMetadata: true });
            } catch {
                return failure('missing', 'The artifact does not exist in the workspace.');
            }
            if (!stat || typeof stat !== 'object') {
                return failure('missing', 'The artifact does not exist in the workspace.');
            }
            if (stat.isSymbolicLink === true) {
                return failure('symlink', 'Symbolic links are not accepted as verified artifacts.');
            }
            if (index < segments.length - 1) {
                if (stat.isDirectory === false || stat.isFile === true) {
                    return failure('notFile', 'An artifact parent path is not a directory.');
                }
                continue;
            }
            finalStat = stat;
        }
        if (!finalStat) {
            return failure('missing', 'The artifact does not exist in the workspace.');
        }
        if (finalStat.isDirectory === true) {
            return failure('notFile', 'The artifact must be a regular file.');
        }
        if (finalStat.isFile !== true) {
            return failure('notFile', 'The artifact must be a regular file.');
        }
        if (finalStat.isSymbolicLink === true) {
            return failure('symlink', 'Symbolic links are not accepted as verified artifacts.');
        }
        const resolvedResourcePath = finalStat.resource?.path?.toString?.();
        if (resolvedResourcePath && normalizePathForContainment(resolvedResourcePath) !== normalizePathForContainment(parsed.path)) {
            return failure('symlink', 'The artifact resolves to a different path than requested.');
        }
        const fingerprint = artifactFingerprintFromStat(finalStat);
        if (!fingerprint) {
            return failure('missing', 'The artifact metadata is incomplete.');
        }
        return {
            ok: true,
            uri: parsed.uri,
            canonicalUri: parsed.uri.toString(),
            path: parsed.path,
            relativePath,
            rootPath: normalizePathForContainment(root.path),
            fingerprint,
            stat: finalStat
        };
    }

    protected pruneExpired(): void {
        const current = this.now();
        for (const [token, entry] of [...this.authorizations]) {
            if (entry.expiresAt <= current) {
                this.authorizations.delete(token);
            }
        }
    }

    /**
     * Issue a bounded, in-memory, single-use authorization bound to the exact
     * artifact fingerprint, allowlisted command id and validated arguments.
     */
    async registerArtifactAction(input: RegisterArtifactActionInput): Promise<RegisterArtifactActionResult> {
        if (this.disposed) {
            return failure('unauthorized', 'Artifact actions are unavailable.');
        }
        if (!input || typeof input !== 'object' || typeof input.uri !== 'string') {
            return failure('invalidRequest', 'An artifact URI is required for the action.');
        }
        const commandId = validateCommandId(input.commandId);
        if (typeof commandId !== 'string') {
            return commandId;
        }
        if (!this.allowedCommands.has(commandId)) {
            return failure('commandNotAllowed', 'The artifact action command is not allowlisted for notebook artifacts.');
        }
        if (!this.commands.getCommand(commandId)) {
            return failure('missingCommand', 'The artifact action command is not registered.');
        }
        const args = cloneValidatedArgs(input.invokeArgs);
        if (!args.ok) {
            return args;
        }
        const validation = await this.validateArtifact(input.uri);
        if (!validation.ok) {
            return validation;
        }
        this.pruneExpired();
        if (this.authorizations.size >= this.maxAuthorizations) {
            return failure('capacity', 'Too many pending artifact actions. Finish or expire an existing action before trying again.');
        }
        const requestedTtl = input.ttlMs;
        const ttl =
            typeof requestedTtl === 'number' && Number.isFinite(requestedTtl)
                ? Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Math.floor(requestedTtl)))
                : this.ttlMs;
        const token = createToken();
        const expiresAt = this.now() + ttl;
        const entry: StoredAuthorization = {
            token,
            uri: validation.canonicalUri,
            commandId,
            invokeArgs: args.args,
            fingerprint: validation.fingerprint,
            expiresAt
        };
        this.authorizations.set(token, entry);
        return {
            ok: true,
            authorizationToken: token,
            expiresAt,
            fingerprint: validation.fingerprint,
            uri: validation.canonicalUri,
            relativePath: validation.relativePath,
            commandId
        };
    }

    /**
     * Re-validate a previously authorized artifact action and execute the exact
     * allowlisted command with the exact validated arguments. Tokens are
     * single-use; changed artifacts fail closed before any command runs.
     */
    async openArtifact(request: OpenArtifactRequest): Promise<OpenArtifactResult> {
        if (this.disposed) {
            return failure('unauthorized', 'Artifact actions are unavailable.');
        }
        if (!request || typeof request !== 'object' || typeof request.uri !== 'string') {
            return failure('invalidRequest', 'An artifact action request is required.');
        }
        const commandId = validateCommandId(request.commandId);
        if (typeof commandId !== 'string') {
            return commandId;
        }
        if (!this.allowedCommands.has(commandId)) {
            return failure('commandNotAllowed', 'The artifact action command is not allowlisted for notebook artifacts.');
        }
        if (!this.commands.getCommand(commandId)) {
            return failure('missingCommand', 'The artifact action command is not registered.');
        }
        const token = typeof request.authorizationToken === 'string' ? request.authorizationToken.trim() : '';
        if (!token) {
            return failure('unauthorized', 'Artifact actions require an explicit preview authorization.');
        }
        this.pruneExpired();
        const authorization = this.authorizations.get(token);
        if (!authorization) {
            return failure('stale', 'The artifact preview authorization expired or was already used. Preview the action again.');
        }
        const args = cloneValidatedArgs(request.invokeArgs);
        if (!args.ok) {
            this.authorizations.delete(token);
            return args;
        }
        const parsed = parseFileUri(request.uri);
        if (!parsed.ok) {
            this.authorizations.delete(token);
            return parsed;
        }
        if (parsed.uri.toString() !== authorization.uri) {
            this.authorizations.delete(token);
            return failure('unauthorized', 'The artifact path does not match the authorized workspace file.');
        }
        if (authorization.commandId !== commandId) {
            this.authorizations.delete(token);
            return failure('unauthorized', 'The artifact command does not match the authorized action.');
        }
        if (!deepEqual(args.args, authorization.invokeArgs)) {
            this.authorizations.delete(token);
            return failure('unauthorized', 'The artifact action arguments do not match the authorized action.');
        }
        if (this.now() >= authorization.expiresAt) {
            this.authorizations.delete(token);
            return failure('stale', 'The artifact preview authorization expired. Preview the action again.');
        }
        const validation = await this.validateArtifact(request.uri);
        if (!validation.ok) {
            this.authorizations.delete(token);
            return validation;
        }
        if (!artifactFingerprintsEqual(validation.fingerprint, authorization.fingerprint)) {
            this.authorizations.delete(token);
            return failure('fingerprintChanged', 'The artifact changed after preview approval. Preview the action again.');
        }
        if (!this.commands.getCommand(commandId)) {
            this.authorizations.delete(token);
            return failure('missingCommand', 'The artifact action command is no longer registered.');
        }
        this.authorizations.delete(token);
        try {
            const result = await this.commands.executeCommand(commandId, ...args.args);
            return {
                ok: true,
                uri: validation.canonicalUri,
                relativePath: validation.relativePath,
                commandId,
                result,
                message: 'Verified workspace artifact action completed.'
            };
        } catch {
            return failure('commandFailed', 'The verified artifact action failed.');
        }
    }

    /** Convenience helper for the notebook command adapter. */
    async openArtifactRequest(input: unknown): Promise<OpenArtifactResult> {
        if (!input || typeof input !== 'object') {
            return failure('invalidRequest', 'Artifact actions require an explicit action object.');
        }
        const candidate = input as Record<string, unknown>;
        if (typeof candidate.uri !== 'string' || candidate.uri.trim().length === 0 || typeof candidate.commandId !== 'string') {
            return failure('invalidRequest', 'Artifact actions require an explicit workspace artifact URI and command id.');
        }
        return this.openArtifact({
            uri: candidate.uri,
            commandId: candidate.commandId,
            ...(candidate.invokeArgs !== undefined ? { invokeArgs: candidate.invokeArgs as readonly unknown[] } : {}),
            ...(typeof candidate.authorizationToken === 'string' ? { authorizationToken: candidate.authorizationToken } : {})
        });
    }
}

function rootPathOf(uri: URI): string | undefined {
    try {
        const path = uri.path.toString();
        return path ? normalizePathForContainment(path) : undefined;
    } catch {
        return undefined;
    }
}

/** Re-export helper so callers can test command registry presence consistently. */
export function isRegisteredArtifactCommand(commands: Pick<CommandRegistry, 'getCommand'>, commandId: string): boolean {
    return !!commands.getCommand(commandId);
}
