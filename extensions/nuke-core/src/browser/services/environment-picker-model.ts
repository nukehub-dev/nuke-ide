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
 * Shared environment quick-pick model and notebook readiness display mapping.
 *
 * Kept free of Theia/inversify runtime imports so the grouping and readiness
 * presentation rules can be exercised directly in unit tests.
 *
 * @module nuke-core/browser
 */

import type { QuickPickItem, QuickPickSeparator } from '@theia/core/lib/common/quick-pick-service';
import type { NukeEnvironment } from '../../common/nuke-core-protocol';
import type { NotebookReadiness, NotebookTargetState, PythonTargetRef } from '../../common/python-target-protocol';

/** Maximum length of the bounded readiness reason appended to a picker row. */
export const NOTEBOOK_READINESS_MAX_REASON_LENGTH = 120;

/** Readiness state shown on one environment picker row. */
export type NotebookReadinessDisplayState = 'checking' | NotebookTargetState;

/** Bounded, user-facing readiness summary for one environment picker row. */
export interface NotebookReadinessDisplay {
    state: NotebookReadinessDisplayState;
    label: string;
    reason?: string;
}

/** Action row appended after the environment groups. */
export interface EnvironmentPickerAction {
    label: string;
    value: unknown;
}

/** Quick-pick item carrying an environment or action value. */
export interface EnvironmentPickerItem extends QuickPickItem {
    value?: unknown;
}

/** Quick-pick entry returned by the shared environment picker builder. */
export type EnvironmentPickerEntry = EnvironmentPickerItem | QuickPickSeparator;

/** Options for the shared grouped environment picker builder. */
export interface EnvironmentPickerBuildOptions {
    current?: NukeEnvironment;
    includeActions?: boolean;
    actions?: ReadonlyArray<EnvironmentPickerAction>;
    readiness?: ReadonlyMap<string, NotebookReadinessDisplay>;
}

function boundedText(value: unknown, maxLength: number): string {
    if (typeof value !== 'string') {
        return '';
    }
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 3)}...` : cleaned;
}

function formatNameList(names: string[]): string {
    const limited = names.slice(0, 6).join(', ');
    return names.length > 6 ? `${limited}, ...` : limited;
}

function uniqueNames(values: unknown): string[] {
    if (!Array.isArray(values)) {
        return [];
    }
    const seen = new Set<string>();
    const names: string[] = [];
    for (const value of values) {
        if (typeof value !== 'string') {
            continue;
        }
        const name = value.trim();
        if (!name || seen.has(name)) {
            continue;
        }
        seen.add(name);
        names.push(name);
    }
    return names;
}

function missingPackagesReason(missingPackages: unknown, versionMismatches: unknown): string | undefined {
    const parts: string[] = [];
    const missing = uniqueNames(missingPackages);
    if (missing.length > 0) {
        parts.push(`Missing packages: ${formatNameList(missing)}.`);
    }
    const mismatchNames = uniqueNames(
        Array.isArray(versionMismatches)
            ? versionMismatches.map((item) => (item && typeof item === 'object' ? (item as { name?: unknown }).name : undefined))
            : []
    );
    if (mismatchNames.length > 0) {
        parts.push(`Version requirements not met: ${formatNameList(mismatchNames)}.`);
    }
    return parts.length > 0 ? parts.join(' ') : undefined;
}

/**
 * Map a backend readiness result (or absence of one) to bounded picker text.
 * The reason is sanitized and truncated so picker rows stay readable.
 */
export function formatNotebookReadinessDisplay(readiness?: NotebookReadiness | null): NotebookReadinessDisplay {
    if (!readiness) {
        return { state: 'checking', label: 'Checking' };
    }
    const state = readiness.state;
    const message = boundedText(readiness.message, NOTEBOOK_READINESS_MAX_REASON_LENGTH);
    switch (state) {
        case 'ready':
            return { state: 'ready', label: 'Notebook ready' };
        case 'needsInstall': {
            const derived =
                missingPackagesReason(readiness.missingPackages, readiness.versionMismatches) || 'Required notebook packages are missing.';
            const reason = message || boundedText(derived, NOTEBOOK_READINESS_MAX_REASON_LENGTH);
            return { state: 'needsInstall', label: 'Install notebook support', reason };
        }
        case 'unsupported':
            return {
                state: 'unsupported',
                label: 'Unsupported version',
                reason: message || 'Python 3.9 or newer is required.'
            };
        case 'unavailable':
            return {
                state: 'unavailable',
                label: 'Unavailable',
                reason: message || 'Notebook support could not be checked.'
            };
        default:
            return {
                state: 'unavailable',
                label: 'Unavailable',
                reason: 'Unknown notebook readiness state.'
            };
    }
}

/** Render one display summary as `Label` or `Label — reason`. */
export function formatNotebookReadinessText(display: NotebookReadinessDisplay): string {
    return display.reason ? `${display.label} — ${display.reason}` : display.label;
}

/** True only when a readiness result belongs to the exact target id and revision. */
export function isReadinessForTarget(
    readiness: NotebookReadiness | null | undefined,
    target: Pick<PythonTargetRef, 'id' | 'revision'>
): readiness is NotebookReadiness {
    return !!readiness && typeof readiness === 'object' && readiness.targetId === target.id && readiness.revision === target.revision;
}

/** Build a bounded unavailable readiness result for an exact target revision. */
export function unavailableNotebookReadiness(target: Pick<PythonTargetRef, 'id' | 'revision'>, message: string): NotebookReadiness {
    return {
        targetId: target.id,
        revision: target.revision,
        state: 'unavailable',
        missingPackages: [],
        versionMismatches: [],
        message: boundedText(message, 240) || 'Notebook support could not be checked.'
    };
}

/** Stable lookup key for one environment picker row. */
export function environmentPickerKey(environment: NukeEnvironment): string {
    return [environment.type, environment.pythonPath, environment.envPath ?? '', environment.name].join('\u0000');
}

function basename(rawPath: string): string {
    const trimmed = rawPath.replace(/[\\/]+$/, '');
    const parts = trimmed.split(/[\\/]/);
    return parts[parts.length - 1] || '';
}

function inferEnvironmentRoot(pythonPath: string): string | undefined {
    const trimmed = pythonPath.replace(/[\\/]+$/, '');
    const separatorIndex = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    if (separatorIndex < 0) {
        return undefined;
    }
    const parent = trimmed.slice(0, separatorIndex);
    const parentName = basename(parent).toLowerCase();
    if (parentName === 'bin' || parentName === 'scripts') {
        const grandparentIndex = Math.max(parent.lastIndexOf('/'), parent.lastIndexOf('\\'));
        return grandparentIndex >= 0 ? parent.slice(0, grandparentIndex) : undefined;
    }
    return parent;
}

function environmentDisplayName(environment: NukeEnvironment): string {
    const name = boundedText(environment.name, 200);
    if (name) {
        return name;
    }
    const fallbackPath = environment.envPath || inferEnvironmentRoot(environment.pythonPath) || environment.pythonPath;
    return boundedText(basename(fallbackPath), 200) || boundedText(environment.type, 200);
}

function environmentDisplayPath(environment: NukeEnvironment): string {
    return boundedText(environment.envPath || environment.pythonPath, 512);
}

/**
 * Match discovered environments to target refs by kind/display name, using the
 * backend-provided display path to disambiguate colliding names.
 */
export function matchEnvironmentTargets(environments: NukeEnvironment[], targets: PythonTargetRef[]): Map<string, PythonTargetRef> {
    const groupedTargets = new Map<string, PythonTargetRef[]>();
    for (const target of Array.isArray(targets) ? targets : []) {
        if (!target || typeof target.id !== 'string' || typeof target.revision !== 'string') {
            continue;
        }
        const groupKey = `${target.kind}\u0000${target.displayName}`;
        const group = groupedTargets.get(groupKey);
        if (group) {
            group.push(target);
        } else {
            groupedTargets.set(groupKey, [target]);
        }
    }

    const matched = new Map<string, PythonTargetRef>();
    const matchedByKey = new Map<string, PythonTargetRef>();
    const usedTargetIds = new Set<string>();
    for (const environment of Array.isArray(environments) ? environments : []) {
        if (!environment) {
            continue;
        }
        const key = environmentPickerKey(environment);
        const existing = matchedByKey.get(key);
        if (existing) {
            matched.set(key, existing);
            continue;
        }
        const candidates = groupedTargets.get(`${environment.type}\u0000${environmentDisplayName(environment)}`) ?? [];
        if (candidates.length === 0) {
            continue;
        }
        let target: PythonTargetRef | undefined;
        if (candidates.length === 1) {
            target = candidates[0];
        } else {
            const displayPath = environmentDisplayPath(environment);
            target =
                candidates.find((candidate) => candidate.displayPath === displayPath) ??
                candidates.find((candidate) => !usedTargetIds.has(candidate.id));
        }
        if (!target) {
            continue;
        }
        usedTargetIds.add(target.id);
        matchedByKey.set(key, target);
        matched.set(key, target);
    }
    return matched;
}

/** Combine environment version and readiness text for a picker row description. */
export function formatEnvironmentPickerDescription(version: string | undefined, readiness?: NotebookReadinessDisplay): string {
    const parts: string[] = [];
    const cleanVersion = typeof version === 'string' ? version.trim() : '';
    if (cleanVersion) {
        parts.push(cleanVersion);
    }
    if (readiness) {
        parts.push(formatNotebookReadinessText(readiness));
    }
    return parts.join(' · ');
}

/**
 * Build grouped environment quick-pick items shared by the status bar and
 * environment commands. Environments are never filtered or disabled by
 * readiness; readiness is advisory text on the row.
 */
export function buildEnvironmentPickerItems(
    environments: NukeEnvironment[],
    options: EnvironmentPickerBuildOptions = {}
): EnvironmentPickerEntry[] {
    const condaEnvs = environments.filter((environment) => environment.type === 'conda');
    const venvEnvs = environments.filter((environment) => environment.type === 'venv' || environment.type === 'virtualenv');
    const otherEnvs = environments.filter((environment) => !['conda', 'venv', 'virtualenv'].includes(environment.type));

    const items: EnvironmentPickerEntry[] = [];
    const current = options.current;
    const readiness = options.readiness;

    const addGroup = (label: string, envs: NukeEnvironment[], icon: string) => {
        if (envs.length === 0) {
            return;
        }
        const separator: QuickPickSeparator = { type: 'separator', label };
        items.push(separator);
        for (const environment of envs) {
            const isActive = current?.pythonPath === environment.pythonPath;
            const display = readiness?.get(environmentPickerKey(environment));
            const item: EnvironmentPickerItem = {
                label: `${isActive ? '✓ ' : ''}${icon} ${environment.name}`,
                description: formatEnvironmentPickerDescription(environment.version, display),
                detail: environment.pythonPath,
                value: environment
            };
            items.push(item);
        }
    };

    addGroup('Conda Environments', condaEnvs, '🐍');
    addGroup('Virtual Environments', venvEnvs, '📦');
    addGroup('Other', otherEnvs, '🐧');

    const actions = options.actions ?? [];
    if (options.includeActions !== false && actions.length > 0) {
        const separator: QuickPickSeparator = { type: 'separator', label: 'Actions' };
        items.push(separator);
        for (const action of actions) {
            items.push({ label: action.label, value: action.value });
        }
    }

    return items;
}
