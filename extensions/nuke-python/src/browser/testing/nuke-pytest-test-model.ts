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
 * Pure pytest tree and outcome mapping for the Theia Test Explorer.
 *
 * Kept free of Theia and DOM imports so discovery grouping, workspace
 * containment and event-to-state mapping are testable in isolation.
 *
 * @module nuke-python/browser/testing
 */

import * as path from 'path';
import type { PytestEvent, PytestTestInfo } from '../../common/nuke-python-protocol';

export interface PytestTestNodeData {
    readonly nodeId: string;
    readonly name: string;
    readonly relativeFile: string;
    readonly absoluteFile: string;
    readonly line?: number;
}

export interface PytestTestFileData {
    readonly relativeFile: string;
    readonly absoluteFile: string;
    readonly tests: readonly PytestTestNodeData[];
}

function normalizeWorkspaceRelative(workspaceRoot: string, file: string): string | undefined {
    if (!workspaceRoot || !file) {
        return undefined;
    }
    const resolvedRoot = path.resolve(workspaceRoot);
    const resolvedFile = path.resolve(file);
    const relative = path.relative(resolvedRoot, resolvedFile);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        return undefined;
    }
    return relative.split(path.sep).join('/');
}

function compareTests(left: PytestTestNodeData, right: PytestTestNodeData): number {
    return (
        (left.line ?? Number.MAX_SAFE_INTEGER) - (right.line ?? Number.MAX_SAFE_INTEGER) ||
        left.name.localeCompare(right.name) ||
        left.nodeId.localeCompare(right.nodeId)
    );
}

/**
 * Group discovered pytest tests by workspace-relative file. Duplicate node ids
 * keep the first occurrence and paths outside the workspace are ignored.
 */
export function buildPytestTestGroups(tests: readonly PytestTestInfo[], workspaceRoot: string): PytestTestFileData[] {
    const groups = new Map<string, PytestTestNodeData[]>();
    const seenNodeIds = new Set<string>();
    for (const test of tests ?? []) {
        if (!test || typeof test.nodeId !== 'string' || test.nodeId.length === 0) {
            continue;
        }
        if (seenNodeIds.has(test.nodeId)) {
            continue;
        }
        const relativeFile = normalizeWorkspaceRelative(workspaceRoot, test.file);
        if (!relativeFile) {
            continue;
        }
        seenNodeIds.add(test.nodeId);
        const absoluteFile = path.resolve(workspaceRoot, relativeFile);
        const node: PytestTestNodeData = {
            nodeId: test.nodeId,
            name: typeof test.name === 'string' && test.name.length > 0 ? test.name : test.nodeId.split('::').slice(-1)[0] || test.nodeId,
            relativeFile,
            absoluteFile,
            ...(typeof test.line === 'number' && Number.isInteger(test.line) && test.line >= 1 ? { line: test.line } : {})
        };
        const list = groups.get(relativeFile);
        if (list) {
            list.push(node);
        } else {
            groups.set(relativeFile, [node]);
        }
    }
    return [...groups.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([relativeFile, list]) => ({
            relativeFile,
            absoluteFile: path.resolve(workspaceRoot, relativeFile),
            tests: list.slice().sort(compareTests)
        }));
}

export type PytestOutcomeState = 'running' | 'passed' | 'failed' | 'skipped' | 'errored';

export interface PytestOutcomeUpdate {
    readonly nodeId: string;
    readonly state: PytestOutcomeState;
    readonly message?: string;
    readonly duration?: number;
    readonly line?: number;
}

function stateForEvent(event: PytestEvent): PytestOutcomeState | undefined {
    switch (event.type) {
        case 'started':
            return 'running';
        case 'passed':
        case 'xpassed':
            return 'passed';
        case 'failed':
            return 'failed';
        case 'skipped':
        case 'xfailed':
            return 'skipped';
        case 'error':
            return 'errored';
        default:
            return undefined;
    }
}

function updateForEvent(event: PytestEvent): PytestOutcomeUpdate | undefined {
    if (!event || typeof event.nodeId !== 'string' || event.nodeId.length === 0) {
        return undefined;
    }
    const state = stateForEvent(event);
    if (!state) {
        return undefined;
    }
    const update: PytestOutcomeUpdate = { nodeId: event.nodeId, state };
    if (typeof event.message === 'string' && event.message.length > 0) {
        (update as { message?: string }).message = event.message;
    }
    if (typeof event.duration === 'number' && Number.isFinite(event.duration) && event.duration >= 0) {
        (update as { duration?: number }).duration = event.duration;
    }
    if (typeof event.line === 'number' && Number.isInteger(event.line) && event.line >= 1) {
        (update as { line?: number }).line = event.line;
    }
    return update;
}

/**
 * Fold ordered pytest events into the final outcome per test node. A
 * collection error applies to the file node (or has no node id) and is omitted
 * from per-test state.
 */
export function mapPytestEventsToOutcomes(events: readonly PytestEvent[]): PytestOutcomeUpdate[] {
    const byNodeId = new Map<string, PytestOutcomeUpdate>();
    const order: string[] = [];
    for (const event of events ?? []) {
        const update = updateForEvent(event);
        if (!update) {
            continue;
        }
        if (!byNodeId.has(update.nodeId)) {
            order.push(update.nodeId);
        }
        const existing = byNodeId.get(update.nodeId);
        if (existing && existing.state !== 'running' && update.state === 'running') {
            continue;
        }
        byNodeId.set(update.nodeId, update);
    }
    return order.map((nodeId) => byNodeId.get(nodeId)!).filter((update) => update.state !== 'running');
}

/** Collect explicit pytest targets for a selected subset of discovered test nodes. */
export function buildPytestTargets(
    selection: readonly { kind: 'root' | 'file' | 'test'; relativeFile?: string; nodeId?: string }[],
    groups: readonly PytestTestFileData[]
): string[] {
    const targets: string[] = [];
    const seen = new Set<string>();
    const add = (target: string | undefined): void => {
        if (!target || target.startsWith('-') || target.includes('\u0000') || seen.has(target)) {
            return;
        }
        seen.add(target);
        targets.push(target);
    };
    const hasRoot = selection.some((item) => item.kind === 'root');
    if (hasRoot) {
        for (const group of groups) {
            add(group.relativeFile);
        }
        return targets;
    }
    for (const item of selection) {
        if (item.kind === 'test') {
            add(item.nodeId);
        } else if (item.kind === 'file') {
            add(item.relativeFile);
        }
    }
    return targets;
}

/** Format a concise test item description containing line and optional duration. */
export function formatPytestTestDescription(line: number | undefined, duration: number | undefined): string | undefined {
    const parts: string[] = [];
    if (typeof line === 'number' && line >= 1) {
        parts.push(`line ${line}`);
    }
    if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) {
        parts.push(`${duration.toFixed(3)}s`);
    }
    return parts.length > 0 ? parts.join(' · ') : undefined;
}
