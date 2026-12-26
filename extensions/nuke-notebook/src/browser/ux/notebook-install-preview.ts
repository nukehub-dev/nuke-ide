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
 * Pure preview formatting for a target-scoped notebook support install plan.
 *
 * The preview is confirmation-only data: it never executes commands. It names
 * the exact environment, required/missing packages, skipped conda-only
 * entries, and the ordered commands with their package manager derived from
 * the Core-provided labels/commands. A stable request key suppresses duplicate
 * concurrent terminal installs of the same target revision and command list.
 *
 * @module nuke-notebook/browser/ux
 */

import type { DependencyInstallCommand } from 'nuke-core/lib/common/nuke-core-protocol';
import type { NotebookReadiness, PythonTargetRef, TargetedInstallPlan } from 'nuke-core/lib/common/python-target-protocol';
import { getNotebookRuntimePackages } from '../../common/packages';
import { formatTargetProvider, formatTargetPythonVersion } from './notebook-environment-picker-model';

export type InstallManager = 'conda' | 'pip' | 'other';

export interface InstallPreviewCommand {
    readonly label: string;
    readonly manager: InstallManager;
    readonly managerLabel: string;
    readonly command: string;
    readonly cwd: string;
}

export interface InstallPreviewModel {
    readonly targetId: string;
    readonly targetRevision: string;
    readonly targetLabel: string;
    readonly targetPath?: string;
    readonly targetDescription: string;
    readonly requiredPackages: readonly string[];
    readonly missingPackages: readonly string[];
    readonly skippedPackages: readonly string[];
    readonly commands: readonly InstallPreviewCommand[];
    readonly requestKey: string;
    readonly summary: string;
    readonly hasCommands: boolean;
}

export interface InstallPreviewItem {
    readonly kind: 'target' | 'required' | 'missing' | 'skipped' | 'command';
    readonly label: string;
    readonly description?: string;
    readonly detail?: string;
}

/** Derive manager from the structured Core command label first, then command shape. */
export function describeInstallManager(command: Pick<DependencyInstallCommand, 'label' | 'command'>): InstallManager {
    const label = typeof command?.label === 'string' ? command.label.toLowerCase() : '';
    if (/\b(?:conda|mamba)\b/.test(label)) {
        return 'conda';
    }
    if (/\b(?:pip|uv)\b/.test(label)) {
        return 'pip';
    }
    const raw = typeof command?.command === 'string' ? command.command : '';
    if (/(?:^|\s)-m\s+pip\b|(?:^|\s)(?:pip3?|uv)\s+/.test(raw)) {
        return 'pip';
    }
    if (/(?:^|\s)(?:conda|mamba)\s+(?:install|run|env)\b/.test(raw)) {
        return 'conda';
    }
    return 'other';
}

function managerLabel(manager: InstallManager): string {
    switch (manager) {
        case 'conda':
            return 'Conda';
        case 'pip':
            return 'pip';
        default:
            return 'Package manager';
    }
}

/** Stable key for duplicate in-flight install suppression. */
export function buildInstallRequestKey(
    target: Pick<PythonTargetRef, 'id' | 'revision'>,
    commands: readonly Pick<DependencyInstallCommand, 'command'>[]
): string {
    const commandKey = commands.map((command) => (typeof command?.command === 'string' ? command.command : '')).join('\u0001');
    return `${target.id}\u0000${target.revision}\u0000${commandKey}`;
}

function uniqueNames(values: readonly unknown[] | undefined): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const value of values ?? []) {
        const name =
            typeof value === 'string'
                ? value
                : value && typeof value === 'object' && typeof (value as { name?: unknown }).name === 'string'
                  ? (value as { name: string }).name
                  : '';
        const trimmed = name.trim();
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            result.push(trimmed);
        }
    }
    return result;
}

/** Build confirmation preview data for one exact target install plan. */
export function buildInstallPreviewModel(
    target: PythonTargetRef,
    plan: TargetedInstallPlan,
    readiness?: NotebookReadiness
): InstallPreviewModel {
    const targetLabel = (target.displayName || target.id).trim();
    const version = formatTargetPythonVersion(target.pythonVersion);
    const provider = formatTargetProvider(target.kind);
    const targetPath = target.displayPath?.trim() || undefined;
    const targetDescription = [targetLabel, provider, version, targetPath].filter((part): part is string => !!part).join(' · ');
    const requiredPackages = uniqueNames(getNotebookRuntimePackages());
    const missingPackages = uniqueNames(
        plan.missingPackages && plan.missingPackages.length > 0 ? plan.missingPackages : readiness?.missingPackages
    );
    const skippedPackages = uniqueNames(plan.skipped);
    const commands: InstallPreviewCommand[] = (plan.commands ?? []).map((command) => {
        const manager = describeInstallManager(command);
        return {
            label: (typeof command?.label === 'string' && command.label.trim()) || `Install notebook packages`,
            manager,
            managerLabel: managerLabel(manager),
            command: typeof command?.command === 'string' ? command.command : '',
            cwd: typeof command?.cwd === 'string' ? command.cwd : ''
        };
    });
    const requestKey = buildInstallRequestKey(target, plan.commands ?? []);
    const summaryLines = [
        `Install notebook support for ${targetLabel}${targetDescription !== targetLabel ? ` (${targetDescription})` : ''}.`,
        `Required packages: ${requiredPackages.join(', ') || 'None'}.`,
        `Missing packages: ${missingPackages.join(', ') || 'None'}.`,
        `Skipped conda-only entries: ${skippedPackages.join(', ') || 'None'}.`,
        `Commands: ${commands.length}${commands.length > 0 ? ` (${commands.map((entry, index) => `${index + 1}. ${entry.label} [${entry.managerLabel}]`).join('; ')})` : ''}.`
    ];
    return {
        targetId: target.id,
        targetRevision: target.revision,
        targetLabel,
        ...(targetPath ? { targetPath } : {}),
        targetDescription,
        requiredPackages,
        missingPackages,
        skippedPackages,
        commands,
        requestKey,
        summary: summaryLines.join('\n'),
        hasCommands: commands.length > 0
    };
}

/** Build the read-only preview rows shown above Install/Cancel confirmation actions. */
export function buildInstallPreviewItems(preview: InstallPreviewModel): InstallPreviewItem[] {
    const items: InstallPreviewItem[] = [
        {
            kind: 'target',
            label: `Target: ${preview.targetLabel}`,
            description: preview.targetDescription,
            ...(preview.targetPath ? { detail: preview.targetPath } : {})
        },
        {
            kind: 'required',
            label: 'Required packages',
            description: preview.requiredPackages.join(', ') || 'None'
        },
        {
            kind: 'missing',
            label: 'Missing packages',
            description: preview.missingPackages.join(', ') || 'None'
        }
    ];
    if (preview.skippedPackages.length > 0) {
        items.push({
            kind: 'skipped',
            label: 'Skipped conda-only entries',
            description: preview.skippedPackages.join(', ')
        });
    }
    preview.commands.forEach((command, index) => {
        items.push({
            kind: 'command',
            label: `Command ${index + 1}: ${command.label}`,
            description: command.managerLabel,
            ...(command.cwd ? { detail: command.cwd } : {})
        });
    });
    return items;
}
