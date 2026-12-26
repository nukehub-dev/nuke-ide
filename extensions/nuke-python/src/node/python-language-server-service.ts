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
 * Explicitly owned Python language server sessions.
 *
 * The service resolves the exact Core target id + revision, validates the
 * trusted workspace root and resolves an optional server executable without
 * trusting frontend paths, arguments or environment variables. Each session
 * is scoped to one connection owner + target revision + workspace root and
 * owns only the child process it spawned. Diagnostics are bounded and pushed
 * to the connection; hover, definition, references and rename preview data
 * are returned on demand. Rename edits are never applied to disk.
 *
 * @module nuke-python/node
 */

import { ChildProcess, SpawnOptions } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Readable, Writable } from 'stream';
import { fileURLToPath, pathToFileURL } from 'url';
import {
    buildPythonLanguageServerSettings,
    PYTHON_LANGUAGE_SERVER_LIMITS,
    PYTHON_LANGUAGE_SERVER_SCHEMA_VERSION,
    PYTHON_LANGUAGE_SERVER_UNAVAILABLE_MESSAGE,
    PythonLanguageServerCloseDocumentRequest,
    PythonLanguageServerCloseDocumentResult,
    PythonLanguageServerDefinitionResult,
    PythonLanguageServerDiagnostic,
    PythonLanguageServerDiagnosticsEvent,
    PythonLanguageServerDiagnosticsRequest,
    PythonLanguageServerDiagnosticsResult,
    PythonLanguageServerDocumentResult,
    PythonLanguageServerDocumentUpdateRequest,
    PythonLanguageServerEvent,
    PythonLanguageServerFileEdit,
    PythonLanguageServerHoverResult,
    PythonLanguageServerLocation,
    PythonLanguageServerPositionRequest,
    PythonLanguageServerRange,
    PythonLanguageServerReferencesResult,
    PythonLanguageServerRenameRequest,
    PythonLanguageServerRenameResult,
    PythonLanguageServerSessionInfo,
    PythonLanguageServerStartRequest,
    PythonLanguageServerStartResult,
    PythonLanguageServerStatus,
    PythonLanguageServerStatusEvent,
    PythonLanguageServerStatusRequest,
    PythonLanguageServerStatusResult,
    PythonLanguageServerStopRequest,
    PythonLanguageServerStopResult,
    PythonLanguageServerTextEdit
} from '../common/nuke-python-language-server';
import { PythonToolError } from '../common/nuke-python-protocol';
import {
    ChildExitTracker,
    defaultSpawn,
    isPathInside,
    makePythonError,
    realpathDirectory,
    realpathFile,
    signalProcessTree,
    SpawnFunction
} from './python-process-utils';
import { isJsonRecord, PythonLanguageServerClient, PythonLanguageServerClientError } from './python-language-server-client';
import {
    configSearchDirectoryForDocument,
    findPythonLanguageServerInterpreterOverride,
    PYTHON_LANGUAGE_SERVER_TARGET_OVERRIDE_MESSAGE
} from './python-language-server-config';
import {
    authorizePythonLanguageServer,
    PythonLanguageServerAuthorization,
    PythonLanguageServerUserPreferences
} from './python-language-server-authorization';
import { resolvePythonLanguageServerCommand } from './python-language-server-resolver';
import { PythonTargetLookup, resolveLaunchOrError } from './python-target-lookup';

export type PythonLanguageServerEventEmitter = (event: PythonLanguageServerEvent) => void;

export interface PythonLanguageServerServiceOptions {
    lookup: PythonTargetLookup;
    spawn?: SpawnFunction;
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    /** IDE-owned explicit server executable (highest priority; never from workspace settings). */
    serverPath?: string;
    /** Authoritative user-scope preferences; absent/malformed preferences fail closed. */
    userPreferences?: PythonLanguageServerUserPreferences;
    /** NukeIDE shells default workspace trust to disabled; tests may override. */
    trustEnabledDefault?: boolean;
    initializeTimeoutMs?: number;
    requestTimeoutMs?: number;
    shutdownGraceMs?: number;
    processExecPath?: string;
}

interface OpenDocument {
    editorUri: string;
    canonicalUri: string;
    realPath: string;
    version: number;
}

interface PendingOwnerStart {
    cancelled: boolean;
}

interface Session {
    ownerId: string;
    sessionId: string;
    targetId: string;
    targetRevision: string;
    workspaceRoot: string;
    targetExecutable: string;
    state: 'starting' | 'running';
    serverName?: string;
    serverVersion?: string;
    child?: ChildProcess;
    tracker?: ChildExitTracker;
    client?: PythonLanguageServerClient;
    emit: PythonLanguageServerEventEmitter;
    documents: Map<string, OpenDocument>;
    diagnostics: Map<string, { version: number; diagnostics: PythonLanguageServerDiagnostic[] }>;
    stopping: boolean;
    aborted: boolean;
    closedHandled: boolean;
    spawnError: boolean;
    stopPromise?: Promise<void>;
}

const RENAME_PREVIEW_BLOCKED_REASON = 'Rename preview only; Nuke Python does not apply language server workspace edits.';
const MAX_LINE_COLUMN = 1_000_000;
const MAX_VERSION = 1_000_000_000;

function boundedText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string' || value.length === 0) {
        return undefined;
    }
    const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
    if (!cleaned) {
        return undefined;
    }
    return cleaned.length > maxLength ? `${cleaned.slice(0, Math.max(0, maxLength - 3))}...` : cleaned;
}

function boundedLine(value: unknown, maxLength = 240): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const compact = value
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!compact) {
        return undefined;
    }
    return compact.length > maxLength ? `${compact.slice(0, Math.max(0, maxLength - 1))}…` : compact;
}

function validVersion(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_VERSION) {
        return undefined;
    }
    return value;
}

function validPosition(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_LINE_COLUMN) {
        return undefined;
    }
    return value;
}

function validNewName(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    if (value.length === 0 || value.length > PYTHON_LANGUAGE_SERVER_LIMITS.maxNewNameLength) {
        return undefined;
    }
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value) ? value : undefined;
}

function parseFileUriPath(rawUri: unknown): string | undefined {
    if (
        typeof rawUri !== 'string' ||
        rawUri.length === 0 ||
        rawUri.length > PYTHON_LANGUAGE_SERVER_LIMITS.maxUriLength ||
        /[\u0000-\u001f\u007f]/.test(rawUri)
    ) {
        return undefined;
    }
    let parsed: URL;
    try {
        parsed = new URL(rawUri);
    } catch {
        return undefined;
    }
    if (parsed.protocol !== 'file:' || parsed.hostname.length > 0) {
        return undefined;
    }
    try {
        const fsPath = fileURLToPath(parsed);
        return path.isAbsolute(fsPath) ? fsPath : undefined;
    } catch {
        return undefined;
    }
}

function canonicalFileUri(rawUri: unknown): string | undefined {
    const fsPath = parseFileUriPath(rawUri);
    if (!fsPath) {
        return undefined;
    }
    try {
        return pathToFileURL(path.resolve(fsPath)).href;
    } catch {
        return undefined;
    }
}

function isPythonFile(filePath: string): boolean {
    const extension = path.extname(filePath).toLowerCase();
    return extension === '.py' || extension === '.pyi';
}

function normalizeLspPosition(value: unknown, requirePositive = false): { line: number; character: number } | undefined {
    if (!isJsonRecord(value)) {
        return undefined;
    }
    const line = value.line;
    const character = value.character;
    if (
        typeof line !== 'number' ||
        !Number.isInteger(line) ||
        line < 0 ||
        line > MAX_LINE_COLUMN ||
        typeof character !== 'number' ||
        !Number.isInteger(character) ||
        character < (requirePositive ? 1 : 0) ||
        character > MAX_LINE_COLUMN
    ) {
        return undefined;
    }
    return { line, character };
}

function normalizeLspRange(rawRange: unknown): PythonLanguageServerRange | undefined {
    if (!isJsonRecord(rawRange)) {
        return undefined;
    }
    const start = normalizeLspPosition(rawRange.start);
    const end = normalizeLspPosition(rawRange.end);
    if (!start || !end) {
        return undefined;
    }
    if (end.line < start.line || (end.line === start.line && end.character < start.character)) {
        return undefined;
    }
    return {
        start: { line: start.line + 1, column: start.character + 1 },
        end: { line: end.line + 1, column: end.character + 1 }
    };
}

function normalizeLocationUri(rawUri: unknown): string | undefined {
    return canonicalFileUri(rawUri);
}

function normalizeLocation(rawLocation: unknown): PythonLanguageServerLocation | undefined {
    if (!isJsonRecord(rawLocation)) {
        return undefined;
    }
    if (typeof rawLocation.targetUri === 'string') {
        const uri = normalizeLocationUri(rawLocation.targetUri);
        const range = normalizeLspRange(rawLocation.targetSelectionRange ?? rawLocation.targetRange);
        return uri && range ? { uri, range } : undefined;
    }
    if (typeof rawLocation.uri === 'string') {
        const uri = normalizeLocationUri(rawLocation.uri);
        const range = normalizeLspRange(rawLocation.range);
        return uri && range ? { uri, range } : undefined;
    }
    return undefined;
}

function normalizeLocations(raw: unknown, maxLocations: number): PythonLanguageServerLocation[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const locations: PythonLanguageServerLocation[] = [];
    for (const entry of raw) {
        if (locations.length >= maxLocations) {
            break;
        }
        const location = normalizeLocation(entry);
        if (location) {
            locations.push(location);
        }
    }
    return locations;
}

function normalizeHoverContents(rawResult: unknown): string[] {
    if (!isJsonRecord(rawResult)) {
        return [];
    }
    const contents: string[] = [];
    let totalLength = 0;
    const append = (value: unknown): void => {
        if (contents.length >= PYTHON_LANGUAGE_SERVER_LIMITS.maxHoverEntries) {
            return;
        }
        let text: string | undefined;
        if (typeof value === 'string') {
            text = value;
        } else if (isJsonRecord(value) && typeof value.value === 'string') {
            text = value.value;
        }
        if (!text || text.length === 0) {
            return;
        }
        const remaining = PYTHON_LANGUAGE_SERVER_LIMITS.maxHoverChars - totalLength;
        if (remaining <= 0) {
            return;
        }
        const bounded = boundedText(text, remaining);
        if (!bounded) {
            return;
        }
        contents.push(bounded);
        totalLength += bounded.length;
    };
    const rawContents = rawResult.contents;
    if (Array.isArray(rawContents)) {
        for (const entry of rawContents) {
            append(entry);
        }
    } else {
        append(rawContents);
    }
    return contents;
}

function mapDiagnosticSeverity(rawSeverity: unknown): PythonLanguageServerDiagnostic['severity'] {
    if (rawSeverity === 1) {
        return 'error';
    }
    if (rawSeverity === 2) {
        return 'warning';
    }
    if (rawSeverity === 3) {
        return 'info';
    }
    if (rawSeverity === 4) {
        return 'hint';
    }
    return 'error';
}

function normalizeDiagnostics(raw: unknown): PythonLanguageServerDiagnostic[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const diagnostics: PythonLanguageServerDiagnostic[] = [];
    for (const entry of raw) {
        if (diagnostics.length >= PYTHON_LANGUAGE_SERVER_LIMITS.maxDiagnosticsPerDocument) {
            break;
        }
        if (!isJsonRecord(entry)) {
            continue;
        }
        const range = normalizeLspRange(entry.range);
        if (!range) {
            continue;
        }
        const rawMessage =
            typeof entry.message === 'string'
                ? entry.message
                : isJsonRecord(entry.message) && typeof entry.message.value === 'string'
                  ? entry.message.value
                  : '';
        const message = boundedText(rawMessage, PYTHON_LANGUAGE_SERVER_LIMITS.maxDiagnosticMessageChars) ?? 'Python diagnostic';
        const diagnostic: PythonLanguageServerDiagnostic = {
            severity: mapDiagnosticSeverity(entry.severity),
            message,
            range
        };
        if (typeof entry.code === 'string' || typeof entry.code === 'number') {
            const code = boundedLine(String(entry.code), 128);
            if (code) {
                diagnostic.code = code;
            }
        }
        if (typeof entry.source === 'string') {
            const source = boundedLine(entry.source, 64);
            if (source) {
                diagnostic.source = source;
            }
        }
        diagnostics.push(diagnostic);
    }
    return diagnostics;
}

export class PythonLanguageServerService {
    private readonly lookup: PythonTargetLookup;
    private readonly spawn: SpawnFunction;
    private readonly platform: NodeJS.Platform;
    private readonly env: NodeJS.ProcessEnv;
    private readonly serverPath?: string;
    private readonly userPreferences?: PythonLanguageServerUserPreferences;
    private readonly trustEnabledDefault: boolean;
    private readonly initializeTimeoutMs: number;
    private readonly requestTimeoutMs: number;
    private readonly shutdownGraceMs: number;
    private readonly processExecPath: string;
    private readonly sessions = new Map<string, Session>();
    private readonly lastStatuses = new Map<string, PythonLanguageServerStatus>();
    private readonly pendingStarts = new Map<string, Set<PendingOwnerStart>>();

    constructor(options: PythonLanguageServerServiceOptions);
    constructor(lookup: PythonTargetLookup, options?: Omit<PythonLanguageServerServiceOptions, 'lookup'>);
    constructor(
        optionsOrLookup: PythonLanguageServerServiceOptions | PythonTargetLookup,
        maybeOptions?: Omit<PythonLanguageServerServiceOptions, 'lookup'>
    ) {
        const options: PythonLanguageServerServiceOptions =
            'lookup' in optionsOrLookup ? optionsOrLookup : { ...(maybeOptions ?? {}), lookup: optionsOrLookup };
        this.lookup = options.lookup;
        this.spawn = options.spawn ?? defaultSpawn;
        this.platform = options.platform ?? process.platform;
        this.env = options.env ?? process.env;
        const configured = (options.serverPath ?? '').trim();
        this.serverPath = configured.length > 0 ? configured : undefined;
        this.userPreferences = options.userPreferences;
        this.trustEnabledDefault = options.trustEnabledDefault ?? false;
        this.initializeTimeoutMs = Math.max(1, options.initializeTimeoutMs ?? PYTHON_LANGUAGE_SERVER_LIMITS.initializeTimeoutMs);
        this.requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? PYTHON_LANGUAGE_SERVER_LIMITS.requestTimeoutMs);
        this.shutdownGraceMs = Math.max(1, options.shutdownGraceMs ?? PYTHON_LANGUAGE_SERVER_LIMITS.shutdownGraceMs);
        this.processExecPath = options.processExecPath ?? process.execPath;
    }

    async start(
        ownerId: string,
        request: PythonLanguageServerStartRequest,
        emit: PythonLanguageServerEventEmitter
    ): Promise<PythonLanguageServerStartResult> {
        const failure = (error: PythonToolError): PythonLanguageServerStartResult => ({ ok: false, error });
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return failure(makePythonError('denied', 'Python language server owner is missing.'));
        }
        if (!request || typeof request !== 'object') {
            return failure(makePythonError('failed', 'Python language server request is invalid.'));
        }
        const pendingStart = this.beginOwnerStart(ownerId);
        try {
            const cancelled = (): PythonToolError | undefined =>
                pendingStart.cancelled
                    ? makePythonError(
                          'staleSession',
                          'Python language server start was cancelled because the owner was stopped or disposed.'
                      )
                    : undefined;
            const resolved = await resolveLaunchOrError(this.lookup, request.targetId, request.targetRevision);
            const cancelledAfterTarget = cancelled();
            if (cancelledAfterTarget) {
                return failure(cancelledAfterTarget);
            }
            if (!resolved.ok) {
                return failure(resolved.error);
            }
            if (
                typeof request.workspaceRoot !== 'string' ||
                request.workspaceRoot.length === 0 ||
                /[\u0000-\u001f\u007f]/.test(request.workspaceRoot) ||
                !path.isAbsolute(request.workspaceRoot)
            ) {
                return failure(makePythonError('denied', 'Workspace root must be an absolute path.'));
            }
            const workspaceReal = await realpathDirectory(request.workspaceRoot);
            const cancelledAfterWorkspace = cancelled();
            if (cancelledAfterWorkspace) {
                return failure(cancelledAfterWorkspace);
            }
            if (!workspaceReal) {
                return failure(makePythonError('denied', 'Workspace root is unavailable.'));
            }
            if (await findPythonLanguageServerInterpreterOverride(workspaceReal, workspaceReal)) {
                return failure(makePythonError('unsupported', PYTHON_LANGUAGE_SERVER_TARGET_OVERRIDE_MESSAGE));
            }
            const authorization = await this.authorizeWorkspace(workspaceReal);
            const cancelledAfterAuth = cancelled();
            if (cancelledAfterAuth) {
                return failure(cancelledAfterAuth);
            }
            if (!authorization.ok) {
                return failure(authorization.error);
            }
            const server = await this.resolveServer(authorization.serverPath, resolved.launch.executable, resolved.launch.envPath);
            const cancelledAfterServer = cancelled();
            if (cancelledAfterServer) {
                return failure(cancelledAfterServer);
            }
            if (!server.ok) {
                return failure(server.error);
            }
            const existing = this.sessions.get(ownerId);
            if (existing) {
                await this.stopSessionInternal(existing, {
                    graceful: true,
                    reason: 'restart',
                    notify: true,
                    emitDiagnostics: true
                });
            }
            const cancelledBeforeSpawn = cancelled();
            if (cancelledBeforeSpawn) {
                return failure(cancelledBeforeSpawn);
            }
            const session: Session = {
                ownerId,
                sessionId: randomUUID(),
                targetId: resolved.target.id,
                targetRevision: resolved.target.revision,
                workspaceRoot: workspaceReal,
                targetExecutable: resolved.launch.executable,
                state: 'starting',
                emit,
                documents: new Map(),
                diagnostics: new Map(),
                stopping: false,
                aborted: false,
                closedHandled: false,
                spawnError: false
            };
            this.sessions.set(ownerId, session);
            this.lastStatuses.delete(ownerId);

            const environment: Record<string, string> = { ...resolved.launch.environment };
            if (server.spec.nodeMode) {
                environment.ELECTRON_RUN_AS_NODE = '1';
            }
            const spawnOptions: SpawnOptions = {
                cwd: workspaceReal,
                env: environment,
                shell: false,
                detached: this.platform !== 'win32',
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true
            };
            let child: ChildProcess;
            try {
                child = this.spawn(server.spec.command, server.spec.args.slice(), spawnOptions);
            } catch {
                this.removeSession(ownerId, session);
                const error = makePythonError('unavailableServer', PYTHON_LANGUAGE_SERVER_UNAVAILABLE_MESSAGE);
                this.setFailedStatus(ownerId, session, error.message);
                return failure(error);
            }
            session.child = child;
            const tracker = new ChildExitTracker(child);
            session.tracker = tracker;
            child.stderr?.on('data', () => {
                // Drain stderr; stderr is never echoed to clients or used as protocol.
            });
            child.once('error', () => {
                session.spawnError = true;
                this.closeClientForFailure(session, 'Python language server could not be started.');
            });
            child.once('close', () => {
                this.handleChildClose(session);
            });

            const folderUri = pathToFileURL(workspaceReal).href;
            const workspaceFolders = [{ uri: folderUri, name: path.basename(workspaceReal) || 'workspace' }];
            const client = new PythonLanguageServerClient({
                input: child.stdin as Writable,
                output: child.stdout as Readable,
                defaultTimeoutMs: this.requestTimeoutMs,
                configurationProvider: () => buildPythonLanguageServerSettings(session.targetExecutable),
                workspaceFoldersProvider: () => workspaceFolders,
                onNotification: (method, params) => {
                    if (method === 'textDocument/publishDiagnostics') {
                        this.handlePublishDiagnostics(session, params);
                    }
                },
                onClose: (error) => {
                    this.handleClientClosed(session, error);
                }
            });
            session.client = client;

            try {
                const initializeResult = await client.sendRequest(
                    'initialize',
                    {
                        processId: process.pid,
                        clientInfo: { name: 'Nuke Python', version: '0.4.0' },
                        rootUri: folderUri,
                        workspaceFolders,
                        capabilities: {
                            workspace: {
                                configuration: true,
                                workspaceFolders: true,
                                workspaceEdit: { documentChanges: true }
                            },
                            textDocument: {
                                synchronization: { dynamicRegistration: false },
                                publishDiagnostics: {},
                                hover: { contentFormat: ['markdown', 'plaintext'] },
                                definition: { linkSupport: true },
                                references: {},
                                rename: { prepareSupport: false }
                            },
                            general: { positionEncodings: ['utf-16'] }
                        },
                        trace: 'off'
                    },
                    { timeoutMs: this.initializeTimeoutMs }
                );
                if (pendingStart.cancelled || session.stopping || session.aborted || this.sessions.get(ownerId) !== session) {
                    await this.stopSessionInternal(session, {
                        graceful: false,
                        reason: 'stop',
                        notify: false,
                        emitDiagnostics: false
                    });
                    return failure(makePythonError('staleSession', 'Python language server initialization was interrupted.'));
                }
                if (!isJsonRecord(initializeResult)) {
                    throw new PythonLanguageServerClientError('failed', 'Language server returned an invalid initialize response.');
                }
                // Revalidate workspace trust, target revision and environment
                // after the potentially long initialize round trip; a change
                // during startup must not leave a session running stale context.
                const staleContext = await this.ensureSessionValid(session);
                if (staleContext) {
                    return failure(staleContext);
                }
                if (pendingStart.cancelled || session.stopping || session.aborted) {
                    await this.stopSessionInternal(session, {
                        graceful: false,
                        reason: 'stop',
                        notify: false,
                        emitDiagnostics: false
                    });
                    return failure(
                        makePythonError(
                            'staleSession',
                            'Python language server start was cancelled because the owner was stopped or disposed.'
                        )
                    );
                }
                const serverInfo = isJsonRecord(initializeResult.serverInfo) ? initializeResult.serverInfo : {};
                session.serverName = boundedLine(serverInfo.name, 64);
                session.serverVersion = boundedLine(serverInfo.version, 64);
                if (!client.sendNotification('initialized', {})) {
                    throw new PythonLanguageServerClientError('closed', 'Python language server connection was lost.');
                }
                if (
                    !client.sendNotification('workspace/didChangeConfiguration', {
                        settings: buildPythonLanguageServerSettings(session.targetExecutable)
                    })
                ) {
                    throw new PythonLanguageServerClientError('closed', 'Python language server connection was lost.');
                }
                session.state = 'running';
                this.lastStatuses.delete(ownerId);
                return { ok: true, session: this.sessionInfo(session) };
            } catch (error) {
                if (pendingStart.cancelled || session.stopping || session.aborted || this.sessions.get(ownerId) !== session) {
                    await this.stopSessionInternal(session, {
                        graceful: false,
                        reason: 'stop',
                        notify: false,
                        emitDiagnostics: false
                    });
                    return failure(makePythonError('staleSession', 'Python language server initialization was interrupted.'));
                }
                let failureError: PythonToolError;
                if (session.spawnError) {
                    failureError = makePythonError('unavailableServer', PYTHON_LANGUAGE_SERVER_UNAVAILABLE_MESSAGE);
                } else if (error instanceof PythonLanguageServerClientError && error.code === 'timeout') {
                    failureError = makePythonError('timeout', 'Python language server initialization timed out.');
                } else if (error instanceof PythonLanguageServerClientError && error.code === 'rpc') {
                    failureError = makePythonError('failed', error.message);
                } else {
                    failureError = makePythonError('failed', 'Python language server failed to initialize.');
                }
                session.closedHandled = true;
                await this.stopSessionInternal(session, {
                    graceful: false,
                    reason: 'failed',
                    lastError: failureError.message,
                    notify: true,
                    emitDiagnostics: false
                });
                return failure(failureError);
            }
        } finally {
            this.endOwnerStart(ownerId, pendingStart);
        }
    }

    async stop(ownerId: string, request?: PythonLanguageServerStopRequest): Promise<PythonLanguageServerStopResult> {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return { ok: false, stopped: false, error: makePythonError('denied', 'Python language server owner is missing.') };
        }
        if (request !== undefined && (!request || typeof request !== 'object')) {
            return { ok: false, stopped: false, error: makePythonError('failed', 'Python language server stop request is invalid.') };
        }
        const requestedSessionId = request && typeof request.sessionId === 'string' ? request.sessionId : undefined;
        const session = this.sessions.get(ownerId);
        if (!session) {
            if (requestedSessionId !== undefined) {
                return { ok: false, stopped: false, error: makePythonError('staleSession') };
            }
            // Owner-level stop cancels pending starts; session-specific cleanup
            // must never touch a newer pending start.
            this.cancelPendingOwnerStarts(ownerId);
            return { ok: true, stopped: false };
        }
        if (requestedSessionId !== undefined) {
            if (requestedSessionId !== session.sessionId) {
                return { ok: false, stopped: false, error: makePythonError('staleSession') };
            }
            await this.stopSessionInternal(session, {
                graceful: true,
                reason: 'stop',
                notify: true,
                emitDiagnostics: true
            });
            return { ok: true, stopped: true, sessionId: session.sessionId };
        }
        this.cancelPendingOwnerStarts(ownerId);
        await this.stopSessionInternal(session, {
            graceful: true,
            reason: 'stop',
            notify: true,
            emitDiagnostics: true
        });
        return { ok: true, stopped: true, sessionId: session.sessionId };
    }

    async status(ownerId: string, request?: PythonLanguageServerStatusRequest): Promise<PythonLanguageServerStatusResult> {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return {
                ok: false,
                status: { state: 'stopped' },
                error: makePythonError('denied', 'Python language server owner is missing.')
            };
        }
        const requestedSessionId = request && typeof request.sessionId === 'string' ? request.sessionId : undefined;
        const session = this.sessions.get(ownerId);
        if (!session) {
            const status = this.lastStatuses.get(ownerId) ?? { state: 'stopped' as const };
            if (requestedSessionId !== undefined) {
                return { ok: false, status, error: makePythonError('staleSession') };
            }
            return { ok: true, status };
        }
        if (requestedSessionId !== undefined && requestedSessionId !== session.sessionId) {
            return { ok: false, status: this.currentStatus(session), error: makePythonError('staleSession') };
        }
        if (session.state === 'running') {
            const alive = await this.ensureSessionValid(session);
            if (alive) {
                return { ok: true, status: this.lastStatuses.get(ownerId) ?? this.currentStatus(session) };
            }
        }
        if (this.sessions.get(ownerId) !== session) {
            return { ok: true, status: this.lastStatuses.get(ownerId) ?? { state: 'stopped' } };
        }
        return { ok: true, status: this.currentStatus(session) };
    }

    async updateDocument(ownerId: string, request: PythonLanguageServerDocumentUpdateRequest): Promise<PythonLanguageServerDocumentResult> {
        const failure = (error: PythonToolError): PythonLanguageServerDocumentResult => ({ ok: false, error });
        const validated = this.validateSession(ownerId, request?.sessionId);
        if (!validated.ok) {
            return failure(validated.error);
        }
        const session = validated.session;
        if (session.state !== 'running') {
            return failure(makePythonError('busy', 'Python language server is still starting.'));
        }
        const alive = await this.ensureSessionValid(session);
        if (alive) {
            return failure(alive);
        }
        const version = validVersion(request.version);
        if (!version) {
            return failure(makePythonError('failed', 'Python document version is invalid.'));
        }
        if (typeof request.source !== 'string') {
            return failure(makePythonError('failed', 'Python source must be a string.'));
        }
        if (Buffer.byteLength(request.source, 'utf8') > PYTHON_LANGUAGE_SERVER_LIMITS.maxSourceBytes) {
            return failure(makePythonError('failed', 'Python source exceeds the maximum size.'));
        }
        const document = await this.resolveDocumentForUpdate(session, request.uri);
        if (!document.ok) {
            return failure(document.error);
        }
        if (
            await findPythonLanguageServerInterpreterOverride(
                configSearchDirectoryForDocument(document.realPath, session.workspaceRoot),
                session.workspaceRoot
            )
        ) {
            return failure(makePythonError('unsupported', PYTHON_LANGUAGE_SERVER_TARGET_OVERRIDE_MESSAGE));
        }
        const existing = session.documents.get(document.canonicalUri);
        if (!existing && session.documents.size >= PYTHON_LANGUAGE_SERVER_LIMITS.maxOpenDocuments) {
            return failure(makePythonError('busy', 'Too many open Python documents for the language server.'));
        }
        if (existing && version <= existing.version) {
            return failure(makePythonError('staleDocument', 'Python document version is stale.'));
        }
        if (!session.client || session.client.isClosed) {
            return failure(makePythonError('transportLost', 'Python language server connection was lost.'));
        }
        const opened = !existing;
        if (opened) {
            const sent = session.client.sendNotification('textDocument/didOpen', {
                textDocument: {
                    uri: document.canonicalUri,
                    languageId: 'python',
                    version,
                    text: request.source
                }
            });
            if (!sent) {
                return failure(makePythonError('transportLost', 'Python language server connection was lost.'));
            }
            session.documents.set(document.canonicalUri, {
                editorUri: request.uri,
                canonicalUri: document.canonicalUri,
                realPath: document.realPath,
                version
            });
            session.diagnostics.set(request.uri, { version, diagnostics: [] });
        } else if (existing) {
            const sent = session.client.sendNotification('textDocument/didChange', {
                textDocument: {
                    uri: document.canonicalUri,
                    version
                },
                contentChanges: [{ text: request.source }]
            });
            if (!sent) {
                return failure(makePythonError('transportLost', 'Python language server connection was lost.'));
            }
            existing.version = version;
            existing.editorUri = request.uri;
            session.documents.set(document.canonicalUri, existing);
        }
        return { ok: true, uri: request.uri, version, opened };
    }

    async closeDocument(
        ownerId: string,
        request: PythonLanguageServerCloseDocumentRequest
    ): Promise<PythonLanguageServerCloseDocumentResult> {
        const validated = this.validateSession(ownerId, request?.sessionId);
        if (!validated.ok) {
            return { ok: false, error: validated.error };
        }
        const session = validated.session;
        if (typeof request?.uri !== 'string' || request.uri.length === 0) {
            return { ok: false, error: makePythonError('failed', 'Python document URI is invalid.') };
        }
        const alive = await this.ensureSessionValid(session);
        if (alive) {
            return { ok: false, error: alive };
        }
        let document: OpenDocument | undefined;
        for (const candidate of session.documents.values()) {
            if (candidate.editorUri === request.uri || candidate.canonicalUri === request.uri) {
                document = candidate;
                break;
            }
        }
        if (!document) {
            const canonical = canonicalFileUri(request.uri);
            if (canonical) {
                document = session.documents.get(canonical);
            }
        }
        if (!document) {
            return { ok: true };
        }
        if (session.client && !session.client.isClosed) {
            const sent = session.client.sendNotification('textDocument/didClose', {
                textDocument: { uri: document.canonicalUri }
            });
            if (!sent) {
                return { ok: false, error: makePythonError('transportLost', 'Python language server connection was lost.') };
            }
        }
        session.documents.delete(document.canonicalUri);
        session.diagnostics.delete(document.editorUri);
        this.emitDiagnostics(session, document.editorUri, document.version, []);
        return { ok: true };
    }

    async hover(ownerId: string, request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerHoverResult> {
        const failure = (error: PythonToolError): PythonLanguageServerHoverResult => ({ ok: false, contents: [], error });
        const prepared = await this.preparePositionRequest(ownerId, request);
        if (!prepared.ok) {
            return failure(prepared.error);
        }
        const { session, document, line, column, requestedVersion } = prepared;
        const response = await this.sendSessionRequest(session, 'textDocument/hover', {
            textDocument: { uri: document.canonicalUri },
            position: { line: line - 1, character: column - 1 }
        });
        if (!response.ok) {
            return failure(response.error);
        }
        const stale = this.checkRequestStillCurrent(session, document, request, requestedVersion);
        if (stale) {
            return failure(stale);
        }
        return { ok: true, contents: normalizeHoverContents(response.result) };
    }

    async definition(ownerId: string, request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerDefinitionResult> {
        const failure = (error: PythonToolError): PythonLanguageServerDefinitionResult => ({ ok: false, locations: [], error });
        const prepared = await this.preparePositionRequest(ownerId, request);
        if (!prepared.ok) {
            return failure(prepared.error);
        }
        const { session, document, line, column, requestedVersion } = prepared;
        const response = await this.sendSessionRequest(session, 'textDocument/definition', {
            textDocument: { uri: document.canonicalUri },
            position: { line: line - 1, character: column - 1 }
        });
        if (!response.ok) {
            return failure(response.error);
        }
        const stale = this.checkRequestStillCurrent(session, document, request, requestedVersion);
        if (stale) {
            return failure(stale);
        }
        let locations: PythonLanguageServerLocation[] = [];
        if (Array.isArray(response.result)) {
            locations = normalizeLocations(response.result, PYTHON_LANGUAGE_SERVER_LIMITS.maxDefinitions);
        } else if (response.result !== null && response.result !== undefined) {
            const location = normalizeLocation(response.result);
            if (location) {
                locations = [location];
            }
        }
        return { ok: true, locations };
    }

    async references(ownerId: string, request: PythonLanguageServerPositionRequest): Promise<PythonLanguageServerReferencesResult> {
        const failure = (error: PythonToolError): PythonLanguageServerReferencesResult => ({ ok: false, locations: [], error });
        const prepared = await this.preparePositionRequest(ownerId, request);
        if (!prepared.ok) {
            return failure(prepared.error);
        }
        const { session, document, line, column, requestedVersion } = prepared;
        const response = await this.sendSessionRequest(session, 'textDocument/references', {
            textDocument: { uri: document.canonicalUri },
            position: { line: line - 1, character: column - 1 },
            context: { includeDeclaration: true }
        });
        if (!response.ok) {
            return failure(response.error);
        }
        const stale = this.checkRequestStillCurrent(session, document, request, requestedVersion);
        if (stale) {
            return failure(stale);
        }
        return {
            ok: true,
            locations: normalizeLocations(response.result, PYTHON_LANGUAGE_SERVER_LIMITS.maxReferences)
        };
    }

    async rename(ownerId: string, request: PythonLanguageServerRenameRequest): Promise<PythonLanguageServerRenameResult> {
        const failure = (error: PythonToolError): PythonLanguageServerRenameResult => ({
            ok: false,
            applied: false,
            files: [],
            totalEdits: 0,
            error
        });
        const newName = validNewName(request?.newName);
        if (!newName) {
            return failure(makePythonError('failed', 'Rename name must be a valid Python identifier.'));
        }
        const prepared = await this.preparePositionRequest(ownerId, request);
        if (!prepared.ok) {
            return failure(prepared.error);
        }
        const { session, document, line, column, requestedVersion } = prepared;
        const response = await this.sendSessionRequest(session, 'textDocument/rename', {
            textDocument: { uri: document.canonicalUri },
            position: { line: line - 1, character: column - 1 },
            newName
        });
        if (!response.ok) {
            return failure(response.error);
        }
        const stale = this.checkRequestStillCurrent(session, document, request, requestedVersion);
        if (stale) {
            return failure(stale);
        }
        const preview = await this.normalizeRenamePreview(session, response.result);
        if (!preview.ok) {
            return failure(preview.error);
        }
        return {
            ok: true,
            applied: false,
            blockedReason: RENAME_PREVIEW_BLOCKED_REASON,
            files: preview.files,
            totalEdits: preview.totalEdits
        };
    }

    async diagnostics(ownerId: string, request: PythonLanguageServerDiagnosticsRequest): Promise<PythonLanguageServerDiagnosticsResult> {
        const validated = this.validateSession(ownerId, request?.sessionId);
        if (!validated.ok) {
            return { ok: false, diagnostics: [], error: validated.error };
        }
        const session = validated.session;
        const alive = await this.ensureSessionValid(session);
        if (alive) {
            return { ok: false, diagnostics: [], error: alive };
        }
        if (typeof request.uri !== 'string' || request.uri.length === 0) {
            return { ok: false, diagnostics: [], error: makePythonError('failed', 'Python document URI is invalid.') };
        }
        let document: OpenDocument | undefined;
        for (const candidate of session.documents.values()) {
            if (candidate.editorUri === request.uri || candidate.canonicalUri === request.uri) {
                document = candidate;
                break;
            }
        }
        if (!document) {
            const canonical = canonicalFileUri(request.uri);
            if (canonical) {
                document = session.documents.get(canonical);
            }
        }
        if (!document) {
            return {
                ok: false,
                diagnostics: [],
                error: makePythonError('notFound', 'Python document is not open in the language server.')
            };
        }
        const cached = session.diagnostics.get(document.editorUri);
        return {
            ok: true,
            sessionId: session.sessionId,
            uri: document.editorUri,
            version: cached?.version ?? document.version,
            diagnostics: cached?.diagnostics ?? []
        };
    }

    async disposeOwner(ownerId: string): Promise<void> {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return;
        }
        this.cancelPendingOwnerStarts(ownerId);
        const session = this.sessions.get(ownerId);
        if (session) {
            await this.stopSessionInternal(session, {
                graceful: false,
                reason: 'dispose',
                notify: false,
                emitDiagnostics: false
            });
        }
        this.lastStatuses.delete(ownerId);
    }

    private beginOwnerStart(ownerId: string): PendingOwnerStart {
        let pending = this.pendingStarts.get(ownerId);
        if (pending) {
            // A newer start supersedes every older in-flight start for this owner.
            // Cancelled older starts abort before they can touch the new session.
            for (const token of pending) {
                token.cancelled = true;
            }
        } else {
            pending = new Set();
            this.pendingStarts.set(ownerId, pending);
        }
        const token: PendingOwnerStart = { cancelled: false };
        pending.add(token);
        return token;
    }

    private endOwnerStart(ownerId: string, token: PendingOwnerStart): void {
        const pending = this.pendingStarts.get(ownerId);
        if (!pending) {
            return;
        }
        pending.delete(token);
        if (pending.size === 0) {
            this.pendingStarts.delete(ownerId);
        }
    }

    private cancelPendingOwnerStarts(ownerId: string): void {
        const pending = this.pendingStarts.get(ownerId);
        if (!pending) {
            return;
        }
        for (const token of pending) {
            token.cancelled = true;
        }
    }

    private authorizeWorkspace(workspaceReal: string): Promise<PythonLanguageServerAuthorization> {
        return authorizePythonLanguageServer(this.userPreferences, workspaceReal, {
            platform: this.platform,
            trustEnabledDefault: this.trustEnabledDefault
        });
    }

    private async resolveServer(
        preferredServerPath: string | undefined,
        targetExecutable: string,
        targetEnvPath: string | undefined
    ): Promise<{ ok: true; spec: { command: string; args: string[]; nodeMode: boolean } } | { ok: false; error: PythonToolError }> {
        let configured: string | undefined = this.serverPath ?? preferredServerPath;
        if (!configured) {
            const envCandidate = (this.env.NUKE_PYTHON_BASEDPYRIGHT_SERVER ?? '').trim();
            if (envCandidate.length > 0) {
                configured = envCandidate;
            }
        }
        const resolution = await resolvePythonLanguageServerCommand({
            configuredPath: configured,
            targetExecutable,
            targetEnvPath,
            platform: this.platform,
            processExecPath: this.processExecPath
        });
        if (!resolution.ok) {
            return {
                ok: false,
                error: makePythonError('unavailableServer', PYTHON_LANGUAGE_SERVER_UNAVAILABLE_MESSAGE)
            };
        }
        return {
            ok: true,
            spec: {
                command: resolution.spec.command,
                args: resolution.spec.args,
                nodeMode: resolution.spec.nodeMode
            }
        };
    }

    private validateSession(ownerId: string, sessionId: unknown): { ok: true; session: Session } | { ok: false; error: PythonToolError } {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return { ok: false, error: makePythonError('denied', 'Python language server owner is missing.') };
        }
        const session = this.sessions.get(ownerId);
        if (!session) {
            return { ok: false, error: makePythonError('staleSession') };
        }
        if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId !== session.sessionId) {
            return { ok: false, error: makePythonError('staleSession') };
        }
        if (session.stopping || session.aborted) {
            return { ok: false, error: makePythonError('transportLost', 'Python language server is stopping.') };
        }
        return { ok: true, session };
    }

    private async resolveDocumentForUpdate(
        session: Session,
        rawUri: unknown
    ): Promise<{ ok: true; realPath: string; canonicalUri: string } | { ok: false; error: PythonToolError }> {
        const fsPath = parseFileUriPath(rawUri);
        if (!fsPath) {
            return {
                ok: false,
                error: makePythonError('unsupported', 'Python language server supports saved file:// Python documents only.')
            };
        }
        if (!isPythonFile(fsPath)) {
            return {
                ok: false,
                error: makePythonError('unsupported', 'Python language server supports .py and .pyi files only.')
            };
        }
        const realFile = await realpathFile(fsPath);
        if (!realFile) {
            return { ok: false, error: makePythonError('notFound', 'Python document is unavailable on disk.') };
        }
        if (!isPathInside(session.workspaceRoot, realFile)) {
            return { ok: false, error: makePythonError('denied', 'Python document must be inside the trusted workspace.') };
        }
        let canonicalUri: string;
        try {
            canonicalUri = pathToFileURL(realFile).href;
        } catch {
            return { ok: false, error: makePythonError('failed', 'Python document URI is invalid.') };
        }
        return { ok: true, realPath: realFile, canonicalUri };
    }

    private async preparePositionRequest(
        ownerId: string,
        request: PythonLanguageServerPositionRequest
    ): Promise<
        | { ok: true; session: Session; document: OpenDocument; line: number; column: number; requestedVersion: number }
        | { ok: false; error: PythonToolError }
    > {
        const validated = this.validateSession(ownerId, request?.sessionId);
        if (!validated.ok) {
            return { ok: false, error: validated.error };
        }
        const session = validated.session;
        if (session.state !== 'running') {
            return { ok: false, error: makePythonError('busy', 'Python language server is still starting.') };
        }
        const alive = await this.ensureSessionValid(session);
        if (alive) {
            return { ok: false, error: alive };
        }
        const line = validPosition(request.line);
        const column = validPosition(request.column);
        if (!line || !column) {
            return { ok: false, error: makePythonError('failed', 'Python editor position is invalid.') };
        }
        const parsedPath = parseFileUriPath(request.uri);
        if (!parsedPath) {
            return {
                ok: false,
                error: makePythonError('unsupported', 'Python language server supports saved file:// Python documents only.')
            };
        }
        let document: OpenDocument | undefined;
        for (const candidate of session.documents.values()) {
            if (candidate.editorUri === request.uri) {
                document = candidate;
                break;
            }
        }
        if (!document) {
            const canonical = canonicalFileUri(request.uri);
            if (canonical) {
                document = session.documents.get(canonical);
            }
        }
        if (!document) {
            return { ok: false, error: makePythonError('notFound', 'Python document is not open in the language server.') };
        }
        if (
            await findPythonLanguageServerInterpreterOverride(
                configSearchDirectoryForDocument(document.realPath, session.workspaceRoot),
                session.workspaceRoot
            )
        ) {
            const error = makePythonError('unsupported', PYTHON_LANGUAGE_SERVER_TARGET_OVERRIDE_MESSAGE);
            await this.stopSessionInternal(session, {
                graceful: false,
                reason: 'failed',
                lastError: error.message,
                notify: true,
                emitDiagnostics: true
            });
            return { ok: false, error };
        }
        if (request.documentVersion !== undefined) {
            const requestedVersion = validVersion(request.documentVersion);
            if (!requestedVersion) {
                return { ok: false, error: makePythonError('failed', 'Python document version is invalid.') };
            }
            if (requestedVersion !== document.version) {
                return { ok: false, error: makePythonError('staleDocument', 'Python document changed; refresh and try again.') };
            }
        }
        return { ok: true, session, document, line, column, requestedVersion: document.version };
    }

    private async sendSessionRequest(
        session: Session,
        method: string,
        params: unknown
    ): Promise<{ ok: true; result: unknown } | { ok: false; error: PythonToolError }> {
        if (!session.client || session.client.isClosed) {
            await this.handleUnexpectedFailure(session, 'Python language server connection was lost.');
            return { ok: false, error: makePythonError('transportLost', 'Python language server connection was lost.') };
        }
        try {
            const result = await session.client.sendRequest(method, params, { timeoutMs: this.requestTimeoutMs });
            return { ok: true, result };
        } catch (error) {
            if (error instanceof PythonLanguageServerClientError) {
                if (error.code === 'timeout') {
                    return { ok: false, error: makePythonError('timeout', 'Python language server request timed out.') };
                }
                if (error.code === 'busy') {
                    return { ok: false, error: makePythonError('busy', 'Python language server request queue is full.') };
                }
                if (error.code === 'rpc') {
                    return { ok: false, error: makePythonError('failed', error.message) };
                }
                if (error.code === 'cancelled') {
                    return { ok: false, error: makePythonError('failed', 'Python language server request was cancelled.') };
                }
                await this.handleUnexpectedFailure(session, 'Python language server connection was lost.');
                return { ok: false, error: makePythonError('transportLost', 'Python language server connection was lost.') };
            }
            return { ok: false, error: makePythonError('failed', 'Python language server request failed.') };
        }
    }

    private checkRequestStillCurrent(
        session: Session,
        document: OpenDocument,
        request: PythonLanguageServerPositionRequest,
        requestedVersion: number
    ): PythonToolError | undefined {
        if (this.sessions.get(session.ownerId) !== session || session.stopping || session.aborted) {
            return makePythonError('staleSession');
        }
        const current = session.documents.get(document.canonicalUri);
        if (!current) {
            return makePythonError('staleDocument', 'Python document was closed while the language server request was running.');
        }
        if (
            current.version !== requestedVersion ||
            (request.documentVersion !== undefined && current.version !== request.documentVersion)
        ) {
            return makePythonError('staleDocument', 'Python document changed while the language server request was running.');
        }
        return undefined;
    }

    private async ensureSessionValid(session: Session): Promise<PythonToolError | undefined> {
        if (this.sessions.get(session.ownerId) !== session || session.stopping || session.aborted) {
            return makePythonError('staleSession');
        }
        const authorization = await this.authorizeWorkspace(session.workspaceRoot);
        if (!authorization.ok) {
            await this.stopSessionInternal(session, {
                graceful: false,
                reason: 'failed',
                lastError: authorization.error.message,
                notify: true,
                emitDiagnostics: true
            });
            return authorization.error;
        }
        const workspaceReal = await realpathDirectory(session.workspaceRoot);
        if (!workspaceReal || workspaceReal !== session.workspaceRoot) {
            const error = makePythonError('denied', 'Workspace folder is no longer available.');
            await this.stopSessionInternal(session, {
                graceful: false,
                reason: 'workspaceLost',
                lastError: error.message,
                notify: true,
                emitDiagnostics: true
            });
            return error;
        }
        const resolved = await resolveLaunchOrError(this.lookup, session.targetId, session.targetRevision);
        if (!resolved.ok) {
            await this.stopSessionInternal(session, {
                graceful: false,
                reason: 'targetLost',
                lastError: resolved.error.message,
                notify: true,
                emitDiagnostics: true
            });
            return resolved.error;
        }
        if (resolved.launch.executable !== session.targetExecutable) {
            const error = makePythonError('staleTarget', 'Selected Python target changed; refresh targets and try again.');
            await this.stopSessionInternal(session, {
                graceful: false,
                reason: 'targetLost',
                lastError: error.message,
                notify: true,
                emitDiagnostics: true
            });
            return error;
        }
        return undefined;
    }

    private handlePublishDiagnostics(session: Session, params: unknown): void {
        if (
            this.sessions.get(session.ownerId) !== session ||
            session.stopping ||
            session.aborted ||
            session.state !== 'running' ||
            !isJsonRecord(params)
        ) {
            return;
        }
        const canonical = canonicalFileUri(params.uri);
        if (!canonical) {
            return;
        }
        const document = session.documents.get(canonical);
        if (!document) {
            return;
        }
        if (typeof params.version === 'number' && params.version !== document.version) {
            return;
        }
        const diagnostics = normalizeDiagnostics(params.diagnostics);
        session.diagnostics.set(document.editorUri, { version: document.version, diagnostics });
        this.emitDiagnostics(session, document.editorUri, document.version, diagnostics);
    }

    private emitDiagnostics(
        session: Session,
        uri: string,
        version: number | undefined,
        diagnostics: PythonLanguageServerDiagnostic[]
    ): void {
        const event: PythonLanguageServerDiagnosticsEvent = {
            schema: PYTHON_LANGUAGE_SERVER_SCHEMA_VERSION,
            kind: 'diagnostics',
            sessionId: session.sessionId,
            uri,
            diagnostics,
            ...(version !== undefined ? { version } : {})
        };
        this.emitEvent(session, event);
    }

    private emitStatus(session: Session, status: PythonLanguageServerStatus): void {
        const event: PythonLanguageServerStatusEvent = {
            schema: PYTHON_LANGUAGE_SERVER_SCHEMA_VERSION,
            kind: 'status',
            sessionId: session.sessionId,
            status
        };
        this.emitEvent(session, event);
    }

    private emitEvent(session: Session, event: PythonLanguageServerEvent): void {
        try {
            session.emit(event);
        } catch {
            // Client notification failures must not affect server supervision.
        }
    }

    private sessionInfo(session: Session): PythonLanguageServerSessionInfo {
        const info: PythonLanguageServerSessionInfo = {
            sessionId: session.sessionId,
            targetId: session.targetId,
            targetRevision: session.targetRevision,
            workspaceRoot: session.workspaceRoot
        };
        if (session.serverName) {
            info.serverName = session.serverName;
        }
        if (session.serverVersion) {
            info.serverVersion = session.serverVersion;
        }
        return info;
    }

    private currentStatus(session: Session): PythonLanguageServerStatus {
        const status: PythonLanguageServerStatus = {
            state: session.state === 'running' ? 'running' : 'starting',
            sessionId: session.sessionId,
            targetId: session.targetId,
            targetRevision: session.targetRevision,
            workspaceRoot: session.workspaceRoot,
            openDocuments: session.documents.size
        };
        if (session.serverName) {
            status.serverName = session.serverName;
        }
        if (session.serverVersion) {
            status.serverVersion = session.serverVersion;
        }
        return status;
    }

    private closeClientForFailure(session: Session, message: string): void {
        if (!session.client) {
            return;
        }
        if (!session.client.isClosed) {
            session.client.close(new PythonLanguageServerClientError('closed', message));
        }
    }

    private handleClientClosed(session: Session, error: PythonLanguageServerClientError): void {
        if (session.closedHandled || session.stopping) {
            return;
        }
        if (this.sessions.get(session.ownerId) !== session) {
            return;
        }
        if (session.state === 'starting') {
            // Initialization owns failure cleanup and start-result reporting.
            return;
        }
        const message =
            error.code === 'protocol' ? 'Python language server connection failed.' : 'Python language server connection was lost.';
        void this.handleUnexpectedFailure(session, message);
    }

    private handleChildClose(session: Session): void {
        if (session.closedHandled || session.stopping) {
            return;
        }
        if (this.sessions.get(session.ownerId) !== session) {
            return;
        }
        if (session.state === 'starting') {
            this.closeClientForFailure(session, 'Python language server exited during initialization.');
            return;
        }
        this.closeClientForFailure(session, 'Python language server exited unexpectedly.');
        void this.handleUnexpectedFailure(session, 'Python language server exited unexpectedly.');
    }

    private async handleUnexpectedFailure(session: Session, lastError: string): Promise<void> {
        if (session.stopping || this.sessions.get(session.ownerId) !== session) {
            return;
        }
        await this.stopSessionInternal(session, {
            graceful: false,
            reason: 'failed',
            lastError,
            notify: true,
            emitDiagnostics: true
        });
    }

    private async stopSessionInternal(
        session: Session,
        options: {
            graceful: boolean;
            reason: 'stop' | 'restart' | 'dispose' | 'failed' | 'targetLost' | 'workspaceLost';
            lastError?: string;
            notify: boolean;
            emitDiagnostics: boolean;
            preserveError?: boolean;
        }
    ): Promise<void> {
        if (session.stopPromise) {
            return session.stopPromise;
        }
        session.stopping = true;
        session.aborted = true;
        session.closedHandled = true;
        session.stopPromise = this.doStopSession(session, options);
        return session.stopPromise;
    }

    private async doStopSession(
        session: Session,
        options: {
            graceful: boolean;
            reason: 'stop' | 'restart' | 'dispose' | 'failed' | 'targetLost' | 'workspaceLost';
            lastError?: string;
            notify: boolean;
            emitDiagnostics: boolean;
        }
    ): Promise<void> {
        const openDocuments = [...session.documents.values()];
        const wasStarting = session.state === 'starting';
        if (options.graceful && session.state === 'running' && session.client && !session.client.isClosed) {
            try {
                await session.client.sendRequest('shutdown', null, { timeoutMs: Math.min(this.shutdownGraceMs, 1000) });
            } catch {
                // Forceful cleanup follows below.
            }
            session.client.sendNotification('exit');
        }
        const tracker = session.tracker;
        if (tracker && !tracker.exited) {
            if (options.graceful && !wasStarting) {
                const exited = await tracker.wait(this.shutdownGraceMs);
                if (!exited && session.child) {
                    signalProcessTree(session.child, 'SIGTERM', this.platform);
                    const terminated = await tracker.wait(500);
                    if (!terminated && session.child) {
                        signalProcessTree(session.child, 'SIGKILL', this.platform);
                        await tracker.wait(500);
                    }
                }
            } else if (session.child) {
                signalProcessTree(session.child, 'SIGTERM', this.platform);
                const terminated = await tracker.wait(500);
                if (!terminated && session.child) {
                    signalProcessTree(session.child, 'SIGKILL', this.platform);
                    await tracker.wait(500);
                }
            }
        }
        if (session.client) {
            session.client.dispose();
        }
        try {
            session.child?.stdin?.destroy();
            session.child?.stdout?.destroy();
            session.child?.stderr?.destroy();
        } catch {
            // Streams may already be closed.
        }
        const wasCurrent = this.sessions.get(session.ownerId) === session;
        this.removeSession(session.ownerId, session);
        const hasNewerSession = Boolean(this.sessions.get(session.ownerId));
        const failed = options.reason === 'failed' || options.reason === 'targetLost' || options.reason === 'workspaceLost';
        let status: PythonLanguageServerStatus;
        if (failed) {
            status = {
                state: 'failed',
                sessionId: session.sessionId,
                targetId: session.targetId,
                targetRevision: session.targetRevision,
                workspaceRoot: session.workspaceRoot,
                lastError: options.lastError
            };
        } else {
            status = { state: 'stopped' };
        }
        // A superseded session's cleanup must not clobber the status of the
        // newer current session for the same owner.
        if (wasCurrent || !hasNewerSession) {
            this.lastStatuses.set(session.ownerId, status);
        }
        if (options.emitDiagnostics) {
            for (const document of openDocuments) {
                this.emitDiagnostics(session, document.editorUri, document.version, []);
            }
        }
        session.documents.clear();
        session.diagnostics.clear();
        if (options.notify) {
            this.emitStatus(session, status);
        }
    }

    private removeSession(ownerId: string, session: Session): void {
        if (this.sessions.get(ownerId) === session) {
            this.sessions.delete(ownerId);
        }
    }

    private setFailedStatus(ownerId: string, session: Session, message: string): void {
        const wasCurrent = this.sessions.get(ownerId) === session;
        if (wasCurrent) {
            this.sessions.delete(ownerId);
        }
        if (!wasCurrent && this.sessions.has(ownerId)) {
            return;
        }
        this.lastStatuses.set(ownerId, {
            state: 'failed',
            sessionId: session.sessionId,
            targetId: session.targetId,
            targetRevision: session.targetRevision,
            workspaceRoot: session.workspaceRoot,
            lastError: message
        });
    }

    private async normalizeRenamePreview(
        session: Session,
        rawEdit: unknown
    ): Promise<{ ok: true; files: PythonLanguageServerFileEdit[]; totalEdits: number } | { ok: false; error: PythonToolError }> {
        if (rawEdit === null || rawEdit === undefined) {
            return { ok: true, files: [], totalEdits: 0 };
        }
        if (!isJsonRecord(rawEdit)) {
            return { ok: false, error: makePythonError('failed', 'Language server returned an invalid rename edit.') };
        }
        const rawEntries: Array<{ uri: unknown; edits: unknown[]; declaredVersion?: unknown }> = [];
        if (rawEdit.changes !== undefined) {
            if (!isJsonRecord(rawEdit.changes)) {
                return { ok: false, error: makePythonError('failed', 'Language server returned an invalid rename edit.') };
            }
            for (const [uri, edits] of Object.entries(rawEdit.changes)) {
                if (!Array.isArray(edits)) {
                    return { ok: false, error: makePythonError('failed', 'Language server returned an invalid rename edit.') };
                }
                rawEntries.push({ uri, edits });
            }
        }
        if (rawEdit.documentChanges !== undefined) {
            if (!Array.isArray(rawEdit.documentChanges)) {
                return { ok: false, error: makePythonError('failed', 'Language server returned an invalid rename edit.') };
            }
            for (const entry of rawEdit.documentChanges) {
                if (!isJsonRecord(entry)) {
                    return { ok: false, error: makePythonError('failed', 'Language server returned an invalid rename edit.') };
                }
                if (entry.kind !== undefined) {
                    return {
                        ok: false,
                        error: makePythonError('unsupported', 'Rename includes unsupported file operations.')
                    };
                }
                const textDocument = entry.textDocument;
                if (!isJsonRecord(textDocument) || typeof textDocument.uri !== 'string' || !Array.isArray(entry.edits)) {
                    return { ok: false, error: makePythonError('failed', 'Language server returned an invalid rename edit.') };
                }
                rawEntries.push({ uri: textDocument.uri, edits: entry.edits, declaredVersion: textDocument.version });
            }
        }
        if (rawEntries.length > PYTHON_LANGUAGE_SERVER_LIMITS.maxRenameFiles * 2) {
            return { ok: false, error: makePythonError('unsupported', 'Rename affects too many files.') };
        }
        const files = new Map<string, PythonLanguageServerFileEdit>();
        let totalEdits = 0;
        for (const rawEntry of rawEntries) {
            const fsPath = parseFileUriPath(rawEntry.uri);
            if (!fsPath) {
                return { ok: false, error: makePythonError('unsupported', 'Rename edit URI is invalid.') };
            }
            const realFile = await realpathFile(fsPath);
            if (!realFile) {
                return { ok: false, error: makePythonError('notFound', 'Rename target file is unavailable.') };
            }
            if (!isPathInside(session.workspaceRoot, realFile)) {
                return {
                    ok: false,
                    error: makePythonError('denied', 'Rename edits must stay inside the trusted workspace.')
                };
            }
            try {
                const stat = await fs.promises.stat(realFile);
                if (!stat.isFile()) {
                    return { ok: false, error: makePythonError('unsupported', 'Rename target is not a regular file.') };
                }
                if (this.platform !== 'win32' && (stat.mode & 0o222) === 0) {
                    return {
                        ok: false,
                        error: makePythonError('denied', 'Rename preview is unavailable for read-only files.')
                    };
                }
                await fs.promises.access(realFile, fs.constants.W_OK);
            } catch {
                return {
                    ok: false,
                    error: makePythonError('denied', 'Rename preview is unavailable for read-only files.')
                };
            }
            const openDocument = [...session.documents.values()].find((document) => document.realPath === realFile);
            let documentVersion: number | undefined;
            if (openDocument) {
                documentVersion = openDocument.version;
                if (typeof rawEntry.declaredVersion === 'number' && rawEntry.declaredVersion !== openDocument.version) {
                    return {
                        ok: false,
                        error: makePythonError('staleDocument', 'Rename edit is stale for an open document.')
                    };
                }
            } else if (typeof rawEntry.declaredVersion === 'number') {
                const declared = validVersion(rawEntry.declaredVersion);
                if (declared) {
                    documentVersion = declared;
                }
            }
            const existingFile = files.get(realFile);
            if (!existingFile && files.size >= PYTHON_LANGUAGE_SERVER_LIMITS.maxRenameFiles) {
                return { ok: false, error: makePythonError('unsupported', 'Rename affects too many files.') };
            }
            const edits: PythonLanguageServerTextEdit[] = existingFile ? existingFile.edits : [];
            if (edits.length + rawEntry.edits.length > PYTHON_LANGUAGE_SERVER_LIMITS.maxRenameEditsPerFile) {
                return { ok: false, error: makePythonError('unsupported', 'Rename affects too many edits in one file.') };
            }
            if (totalEdits + rawEntry.edits.length > PYTHON_LANGUAGE_SERVER_LIMITS.maxRenameTotalEdits) {
                return { ok: false, error: makePythonError('unsupported', 'Rename affects too many edits.') };
            }
            for (const rawTextEdit of rawEntry.edits) {
                if (!isJsonRecord(rawTextEdit) || typeof rawTextEdit.newText !== 'string') {
                    return { ok: false, error: makePythonError('failed', 'Rename edit is invalid.') };
                }
                const range = normalizeLspRange(rawTextEdit.range);
                if (!range) {
                    return { ok: false, error: makePythonError('failed', 'Rename edit range is invalid.') };
                }
                if (Buffer.byteLength(rawTextEdit.newText, 'utf8') > PYTHON_LANGUAGE_SERVER_LIMITS.maxSourceBytes) {
                    return { ok: false, error: makePythonError('unsupported', 'Rename edit text exceeds the maximum size.') };
                }
                edits.push({ range, newText: rawTextEdit.newText });
            }
            totalEdits += rawEntry.edits.length;
            let canonicalUri: string;
            try {
                canonicalUri = pathToFileURL(realFile).href;
            } catch {
                return { ok: false, error: makePythonError('failed', 'Rename target URI is invalid.') };
            }
            files.set(realFile, {
                uri: openDocument?.editorUri ?? canonicalUri,
                ...(documentVersion !== undefined ? { documentVersion } : {}),
                open: Boolean(openDocument),
                edits
            });
        }
        return { ok: true, files: [...files.values()], totalEdits };
    }
}
