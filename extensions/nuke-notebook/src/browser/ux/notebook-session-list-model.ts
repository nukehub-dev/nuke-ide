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
 * Pure formatting for the caller-scoped notebook session list.
 *
 * The service supplies only sessions owned by this connection; this model
 * never discovers sessions itself and never inspects variables or kernels.
 * Rows expose the notebook basename, a disambiguating workspace-relative path
 * when basenames collide, interpreter display, state, elapsed running time and
 * the Focus/Shutdown actions.
 *
 * @module nuke-notebook/browser/ux
 */

import type { SessionStatus } from '../../common/nuke-notebook-protocol';

/** Minimal session summary shape matching `NotebookSessionSummary`. */
export interface SessionSummaryLike {
    readonly notebookUri: string;
    readonly notebookName: string;
    readonly targetId?: string;
    readonly targetDisplayName?: string;
    readonly interpreterDisplay?: string;
    readonly status: SessionStatus;
    readonly startedAt?: number;
    readonly session?: { readonly sessionId: string; readonly generation: number };
}

export interface SessionListModelInput {
    readonly sessions: readonly SessionSummaryLike[];
    /** Current clock value in milliseconds; injected for deterministic tests. */
    readonly now: number;
    /** Workspace root URIs or filesystem paths used to show relative paths. */
    readonly workspaceRoots?: readonly string[];
}

export interface SessionListEntry {
    readonly id: string;
    readonly notebookUri: string;
    readonly notebookName: string;
    readonly label: string;
    /** Workspace-relative or otherwise disambiguating path, present when basenames collide. */
    readonly pathLabel?: string;
    readonly interpreterDisplay: string;
    readonly state: SessionStatus;
    readonly stateText: string;
    readonly startedAt?: number;
    readonly elapsedMs?: number;
    readonly elapsedText: string;
    /** Compact second line: state, elapsed time and (when needed) path. */
    readonly description: string;
    /** Interpreter display plus target name. */
    readonly detail: string;
    readonly canFocus: boolean;
    readonly canShutdown: boolean;
}

export type SessionListAction = 'focus' | 'shutdown';

export interface SessionActionItem {
    readonly id: 'focus' | 'shutdown';
    readonly label: string;
    readonly description: string;
    readonly value: SessionListAction;
}

function safeDecode(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/** Extract a filesystem-like path from a URI string without requiring Theia's URI. */
export function sessionNotebookPath(notebookUri: string): string {
    const raw = typeof notebookUri === 'string' ? notebookUri : '';
    const withoutQuery = raw.replace(/[?#].*$/, '');
    const hierarchical = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:[^/]*)(\/.*)$/.exec(withoutQuery);
    if (hierarchical) {
        return safeDecode(hierarchical[1]);
    }
    const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:(.*)$/.exec(withoutQuery);
    if (scheme) {
        const rest = scheme[1];
        return safeDecode(rest.startsWith('/') ? rest : `/${rest}`);
    }
    return safeDecode(withoutQuery);
}

function basenameOf(path: string): string {
    const trimmed = path.replace(/[\\/]+$/, '');
    const segments = trimmed.split(/[\\/]/);
    return segments[segments.length - 1] || trimmed;
}

function normalizeRoot(root: string): string {
    const path = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(root) ? sessionNotebookPath(root) : safeDecode(root);
    const withoutTrailing = path.replace(/[\\/]+$/, '');
    return withoutTrailing || path;
}

function relativeToWorkspace(path: string, workspaceRoots: readonly string[] | undefined): string | undefined {
    if (!workspaceRoots || workspaceRoots.length === 0) {
        return undefined;
    }
    let best: string | undefined;
    for (const rawRoot of workspaceRoots) {
        if (typeof rawRoot !== 'string' || !rawRoot.trim()) {
            continue;
        }
        const root = normalizeRoot(rawRoot);
        if (!root) {
            continue;
        }
        const prefix = root.endsWith('/') ? root : `${root}/`;
        if (path === root) {
            if (!best || root.length > best.length) {
                best = '';
            }
        } else if (path.startsWith(prefix) && (!best || root.length > best.length)) {
            best = path.slice(prefix.length);
        }
    }
    return best;
}

/** Format elapsed running time as compact `3s`, `1m 5s` or `2h 3m`. */
export function formatElapsedDuration(ms: number | undefined): string {
    if (ms === undefined || !Number.isFinite(ms) || ms < 0) {
        return '—';
    }
    const totalSeconds = Math.floor(ms / 1000);
    if (totalSeconds < 60) {
        return `${totalSeconds}s`;
    }
    const totalMinutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (totalMinutes < 60) {
        return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`;
    }
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

const SESSION_STATE_LABELS: Record<SessionStatus, string> = {
    starting: 'Starting',
    ready: 'Ready',
    busy: 'Running',
    interrupting: 'Interrupting',
    restarting: 'Restarting',
    shuttingDown: 'Shutting down',
    stopped: 'Stopped',
    failed: 'Failed'
};

/** User-visible state label for a session status. */
export function formatSessionState(status: SessionStatus): string {
    return SESSION_STATE_LABELS[status] ?? status;
}

/** Build formatted session rows from caller-scoped service summaries. */
export function buildSessionListModel(input: SessionListModelInput): SessionListEntry[] {
    const sessions = Array.isArray(input.sessions) ? input.sessions : [];
    const prepared = sessions.map((summary) => {
        const path = sessionNotebookPath(summary.notebookUri);
        const fallbackName = basenameOf(path);
        const notebookName = (summary.notebookName || fallbackName || summary.notebookUri || '').trim();
        return { summary, path, notebookName };
    });
    const basenameCounts = new Map<string, number>();
    for (const entry of prepared) {
        const key = entry.notebookName.toLowerCase();
        basenameCounts.set(key, (basenameCounts.get(key) ?? 0) + 1);
    }
    return prepared.map(({ summary, path, notebookName }) => {
        const duplicate = (basenameCounts.get(notebookName.toLowerCase()) ?? 0) > 1;
        const relative = relativeToWorkspace(path, input.workspaceRoots);
        const pathLabel = duplicate ? relative || path || summary.notebookUri : undefined;
        const interpreterDisplay =
            (typeof summary.interpreterDisplay === 'string' && summary.interpreterDisplay.trim()) ||
            (typeof summary.targetDisplayName === 'string' && summary.targetDisplayName.trim()) ||
            'Python environment';
        const stateText = formatSessionState(summary.status);
        const startedAt = typeof summary.startedAt === 'number' && Number.isFinite(summary.startedAt) ? summary.startedAt : undefined;
        const elapsedMs = startedAt !== undefined ? Math.max(0, input.now - startedAt) : undefined;
        const elapsedText = formatElapsedDuration(elapsedMs);
        const description = [stateText, elapsedText, pathLabel].filter((part): part is string => !!part).join(' · ');
        const detailParts = [interpreterDisplay];
        if (summary.targetDisplayName && !interpreterDisplay.includes(summary.targetDisplayName)) {
            detailParts.push(summary.targetDisplayName);
        }
        return {
            id: summary.notebookUri,
            notebookUri: summary.notebookUri,
            notebookName,
            label: notebookName || summary.notebookUri,
            ...(pathLabel ? { pathLabel } : {}),
            interpreterDisplay,
            state: summary.status,
            stateText,
            ...(startedAt !== undefined ? { startedAt } : {}),
            ...(elapsedMs !== undefined ? { elapsedMs } : {}),
            elapsedText,
            description,
            detail: detailParts.join(' · '),
            canFocus: summary.status !== 'stopped' && summary.status !== 'failed',
            canShutdown: summary.status !== 'shuttingDown' && summary.status !== 'stopped' && summary.status !== 'failed'
        };
    });
}

/** Second-level keyboard-accessible session actions for one row. */
export function buildSessionActionItems(entry: SessionListEntry): SessionActionItem[] {
    return [
        {
            id: 'focus',
            label: 'Focus',
            description: entry.canFocus ? 'Open this notebook and bring its session to the front.' : 'This session is no longer active.',
            value: 'focus'
        },
        {
            id: 'shutdown',
            label: 'Shutdown',
            description: entry.canShutdown
                ? 'Stop this kernel session and remove its runtime files.'
                : 'This session is already stopping or stopped.',
            value: 'shutdown'
        }
    ];
}
