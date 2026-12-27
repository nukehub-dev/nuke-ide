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
 * Pure environment picker model for notebooks.
 *
 * The model merges Core target rows with notebook readiness, deduplicates by
 * opaque target id, orders workspace/previous/remaining entries, and guards
 * asynchronous readiness updates with picker instance, target id and target
 * revision checks. It has no Theia or DOM dependencies so ordering, labels,
 * readiness text and stale-result behavior are unit-testable in isolation.
 *
 * @module nuke-notebook/browser/ux
 */

import type {
    NotebookReadiness,
    NotebookTargetState,
    PythonTargetKind,
    PythonTargetRef
} from 'nuke-core/lib/common/python-target-protocol';

/** Placeholder shown by the notebook environment picker. */
export const ENVIRONMENT_PICKER_PLACEHOLDER = 'Select Python environment for this notebook';

/** Minimal readiness row shape matching `NotebookTargetReadinessRow`. */
export interface PickerReadinessRow {
    readonly target: PythonTargetRef;
    readonly selected?: boolean;
    readonly readiness?: NotebookReadiness;
}

/** Notebook context that owns a picker instance. */
export interface PickerNotebookContext {
    readonly uri: string;
    readonly name?: string;
    readonly currentTargetId?: string;
}

/**
 * Identity of one picker interaction. Pending probe results carry the picker
 * they were requested for and are ignored once the picker is replaced.
 */
export interface PickerInstance {
    readonly id: number;
    readonly notebookUri?: string;
}

let nextPickerInstanceId = 0;

/** Create a fresh picker instance identity. */
export function createPickerInstance(notebookUri?: string): PickerInstance {
    return { id: ++nextPickerInstanceId, notebookUri };
}

/** True when two picker instance identities refer to the same picker. */
export function isSamePickerInstance(a: PickerInstance | undefined, b: PickerInstance | undefined): boolean {
    return !!a && !!b && a.id === b.id && a.notebookUri === b.notebookUri;
}

export type PickerReadinessState = 'checking' | NotebookTargetState;

export interface EnvironmentPickerRow {
    readonly kind: 'target';
    /** Opaque target id; unique in the model. */
    readonly id: string;
    readonly target: PythonTargetRef;
    readonly label: string;
    readonly pythonVersion: string;
    readonly provider: string;
    /** Distinguishing path, present only when names are ambiguous. */
    readonly path?: string;
    readonly description: string;
    readonly detail: string;
    /** Raw readiness for this exact target revision, when probed. */
    readonly readiness?: NotebookReadiness;
    readonly readinessState: PickerReadinessState;
    readonly readinessText: string;
    readonly readinessDetail?: string;
    readonly isWorkspace: boolean;
    readonly isPrevious: boolean;
    readonly isCurrent: boolean;
    readonly section: 'workspace' | 'other';
    readonly needsInstall: boolean;
}

export interface EnvironmentPickerAction {
    readonly kind: 'refresh' | 'create';
    readonly id: 'refresh' | 'create';
    readonly label: string;
    readonly description: string;
}

export interface EnvironmentPickerModel {
    readonly instance: PickerInstance;
    readonly notebook?: PickerNotebookContext;
    readonly rows: readonly EnvironmentPickerRow[];
    readonly actions: readonly EnvironmentPickerAction[];
    /** Keyboard-focused target id; preserved by id across row updates. */
    readonly activeTargetId?: string;
    readonly workspaceTargetId?: string;
    readonly previousTargetId?: string;
    readonly currentTargetId?: string;
}

export interface EnvironmentPickerInput {
    readonly rows: readonly PickerReadinessRow[];
    readonly workspaceTargetId?: string;
    readonly previousTargetId?: string;
    readonly currentTargetId?: string;
    readonly notebook?: PickerNotebookContext;
    readonly instance?: PickerInstance;
    readonly activeTargetId?: string;
}

export interface EnvironmentPickerProbeUpdate {
    readonly picker: PickerInstance;
    readonly targetId: string;
    readonly targetRevision: string;
    readonly readiness: NotebookReadiness;
}

export interface EnvironmentPickerDisplayItem {
    readonly kind: 'target' | 'refresh' | 'create' | 'separator';
    readonly id: string;
    readonly label: string;
    readonly description?: string;
    readonly detail?: string;
    readonly row?: EnvironmentPickerRow;
    readonly action?: EnvironmentPickerAction;
}

/** Format a target's Python version for display. */
export function formatTargetPythonVersion(version: string | undefined): string {
    if (!version || !version.trim()) {
        return '';
    }
    const trimmed = version.trim();
    return /^python/i.test(trimmed) ? trimmed : `Python ${trimmed}`;
}

const PROVIDER_LABELS: Record<PythonTargetKind, string> = {
    system: 'System Python',
    conda: 'Conda',
    venv: 'venv',
    virtualenv: 'virtualenv',
    pyenv: 'pyenv',
    poetry: 'Poetry'
};

/** Human-readable provider/kind label for a Python target. */
export function formatTargetProvider(kind: PythonTargetKind | string | undefined): string {
    if (!kind) {
        return 'Python';
    }
    return (PROVIDER_LABELS as Record<string, string>)[kind] ?? kind;
}

function sanitizeReason(message: string | undefined, maxLength = 160): string {
    if (!message) {
        return '';
    }
    const normalized = message.replace(/\s+/g, ' ').trim();
    if (!normalized) {
        return '';
    }
    return normalized.length > maxLength ? `${normalized.slice(0, maxLength - 3)}...` : normalized;
}

/**
 * Resolve the readiness state for a target. Missing readiness, or readiness
 * returned for another target id/revision, is treated as pending `Checking`.
 */
export function resolvePickerReadinessState(target: PythonTargetRef, readiness: NotebookReadiness | undefined): PickerReadinessState {
    if (!readiness || readiness.targetId !== target.id || readiness.revision !== target.revision) {
        return 'checking';
    }
    return readiness.state;
}

/** User-visible readiness text for one picker row. */
export function formatPickerReadinessText(state: PickerReadinessState, readiness?: NotebookReadiness): string {
    switch (state) {
        case 'checking':
            return 'Checking';
        case 'ready':
            return 'Notebook ready';
        case 'needsInstall':
            return 'Install notebook support';
        case 'unsupported':
            return 'Unsupported version (<3.9)';
        case 'unavailable': {
            const reason = sanitizeReason(readiness?.message);
            return reason ? `Unavailable — ${reason}` : 'Unavailable';
        }
    }
}

function readinessDetailText(state: PickerReadinessState, readiness: NotebookReadiness | undefined): string | undefined {
    if (state === 'ready' || state === 'checking') {
        return undefined;
    }
    const message = sanitizeReason(readiness?.message);
    return message || undefined;
}

function compareText(a: string | undefined, b: string | undefined): number {
    const left = a ?? '';
    const right = b ?? '';
    const leftLower = left.toLowerCase();
    const rightLower = right.toLowerCase();
    if (leftLower < rightLower) {
        return -1;
    }
    if (leftLower > rightLower) {
        return 1;
    }
    if (left < right) {
        return -1;
    }
    if (left > right) {
        return 1;
    }
    return 0;
}

function compareRows(a: PickerReadinessRow, b: PickerReadinessRow): number {
    const targetA = a.target;
    const targetB = b.target;
    return (
        compareText(targetA.kind, targetB.kind) ||
        compareText(targetA.displayName || targetA.id, targetB.displayName || targetB.id) ||
        compareText(targetA.displayPath, targetB.displayPath) ||
        compareText(targetA.id, targetB.id)
    );
}

function dedupeRows(rows: readonly PickerReadinessRow[]): PickerReadinessRow[] {
    const byId = new Map<string, PickerReadinessRow>();
    const order: string[] = [];
    for (const row of rows ?? []) {
        const target = row?.target;
        if (!target || typeof target.id !== 'string' || target.id.length === 0) {
            continue;
        }
        const existing = byId.get(target.id);
        if (!existing) {
            byId.set(target.id, {
                target: { ...target },
                ...(row.selected ? { selected: true } : {}),
                ...(row.readiness ? { readiness: row.readiness } : {})
            });
            order.push(target.id);
            continue;
        }
        let readiness = existing.readiness;
        if (
            !readiness &&
            row.readiness &&
            row.readiness.targetId === existing.target.id &&
            row.readiness.revision === existing.target.revision
        ) {
            readiness = row.readiness;
        }
        byId.set(target.id, {
            target: existing.target,
            ...(existing.selected || row.selected ? { selected: true } : {}),
            ...(readiness ? { readiness } : {})
        });
    }
    return order.map((id) => byId.get(id)!);
}

function displayNameFor(target: PythonTargetRef): string {
    const trimmed = typeof target.displayName === 'string' ? target.displayName.trim() : '';
    return trimmed || target.id;
}

function readinessMatchesRow(row: PickerReadinessRow): row is PickerReadinessRow & { readiness: NotebookReadiness } {
    const readiness = row.readiness;
    return !!readiness && readiness.targetId === row.target.id && readiness.revision === row.target.revision;
}

function boundedList(values: readonly unknown[], maxItems = 6): string {
    const names: string[] = [];
    for (const value of values) {
        const name = typeof value === 'string' ? value.trim() : '';
        if (name && !names.includes(name)) {
            names.push(name);
        }
        if (names.length >= maxItems) {
            break;
        }
    }
    return names.join(', ');
}

function createRow(
    row: PickerReadinessRow,
    flags: { isWorkspace: boolean; isPrevious: boolean; isCurrent: boolean }
): EnvironmentPickerRow {
    const target = row.target;
    const label = displayNameFor(target);
    const pythonVersion = formatTargetPythonVersion(target.pythonVersion);
    const provider = formatTargetProvider(target.kind);
    const path = typeof target.displayPath === 'string' && target.displayPath.trim() ? target.displayPath.trim() : undefined;
    const readinessState = resolvePickerReadinessState(target, row.readiness);
    const readinessText = formatPickerReadinessText(readinessState, row.readiness);
    const readinessDetail = readinessDetailText(readinessState, row.readiness);
    const description = [pythonVersion, provider, readinessText].filter((part): part is string => !!part).join(' · ');
    const missingPackages = readinessMatchesRow(row) ? boundedList(row.readiness.missingPackages ?? []) : '';
    const detailParts: string[] = [];
    if (path) {
        detailParts.push(path);
    }
    if (flags.isWorkspace) {
        detailParts.push('Workspace environment');
    }
    if (flags.isCurrent) {
        detailParts.push('Current notebook environment');
    }
    if (flags.isPrevious && !flags.isCurrent) {
        detailParts.push('Previous notebook choice');
    }
    if (readinessDetail && !readinessText.includes(readinessDetail)) {
        detailParts.push(readinessDetail);
    }
    if (missingPackages && !readinessDetail?.includes(`Missing packages: ${missingPackages}`)) {
        detailParts.push(`Missing packages: ${missingPackages}`);
    }
    return {
        kind: 'target',
        id: target.id,
        target,
        label,
        pythonVersion,
        provider,
        ...(path ? { path } : {}),
        description,
        detail: detailParts.join(' · '),
        ...(readinessMatchesRow(row) ? { readiness: row.readiness } : {}),
        readinessState,
        readinessText,
        ...(readinessDetail ? { readinessDetail } : {}),
        isWorkspace: flags.isWorkspace,
        isPrevious: flags.isPrevious,
        isCurrent: flags.isCurrent,
        section: flags.isWorkspace ? 'workspace' : 'other',
        needsInstall: readinessState === 'needsInstall'
    };
}

/** Build the complete environment picker model for one picker instance. */
export function buildEnvironmentPickerModel(input: EnvironmentPickerInput): EnvironmentPickerModel {
    const rows = dedupeRows(input.rows);
    const rowIds = new Set(rows.map((row) => row.target.id));
    const instance = input.instance ?? createPickerInstance(input.notebook?.uri);
    const workspaceTargetId =
        input.workspaceTargetId && rowIds.has(input.workspaceTargetId)
            ? input.workspaceTargetId
            : rows.find((row) => row.selected)?.target.id;
    const previousTargetId = input.previousTargetId && rowIds.has(input.previousTargetId) ? input.previousTargetId : undefined;
    const currentTargetId = input.currentTargetId && rowIds.has(input.currentTargetId) ? input.currentTargetId : undefined;
    const ordered: PickerReadinessRow[] = [];
    const orderedIds = new Set<string>();
    const push = (id: string | undefined): void => {
        if (!id || orderedIds.has(id)) {
            return;
        }
        const row = rows.find((entry) => entry.target.id === id);
        if (row) {
            ordered.push(row);
            orderedIds.add(id);
        }
    };
    push(workspaceTargetId);
    push(previousTargetId);
    const remaining = rows.filter((row) => !orderedIds.has(row.target.id)).sort(compareRows);
    for (const row of remaining) {
        ordered.push(row);
        orderedIds.add(row.target.id);
    }

    const pickerRows = ordered.map((row) =>
        createRow(row, {
            isWorkspace: row.target.id === workspaceTargetId,
            isPrevious: row.target.id === previousTargetId,
            isCurrent: row.target.id === currentTargetId
        })
    );
    const activeTargetId =
        input.activeTargetId && orderedIds.has(input.activeTargetId)
            ? input.activeTargetId
            : (currentTargetId ?? workspaceTargetId ?? pickerRows[0]?.id);
    const actions: EnvironmentPickerAction[] = [
        {
            kind: 'refresh',
            id: 'refresh',
            label: 'Refresh',
            description: 'Recheck Python environments and notebook readiness'
        },
        {
            kind: 'create',
            id: 'create',
            label: 'Create Environment',
            description: 'Create a new conda or virtualenv Python environment'
        }
    ];
    return {
        instance,
        ...(input.notebook ? { notebook: input.notebook } : {}),
        rows: pickerRows,
        actions,
        ...(activeTargetId ? { activeTargetId } : {}),
        ...(workspaceTargetId ? { workspaceTargetId } : {}),
        ...(previousTargetId ? { previousTargetId } : {}),
        ...(currentTargetId ? { currentTargetId } : {})
    };
}

/**
 * Rebuild a picker model with updated rows while keeping its picker instance
 * and keyboard focus on the same target id when that target still exists.
 */
export function updateEnvironmentPickerModel(
    previous: EnvironmentPickerModel,
    input: Omit<EnvironmentPickerInput, 'instance' | 'activeTargetId'> & { readonly refreshInstance?: boolean }
): EnvironmentPickerModel {
    const instance =
        input.refreshInstance === true ? createPickerInstance(input.notebook?.uri ?? previous.notebook?.uri) : previous.instance;
    return buildEnvironmentPickerModel({
        ...input,
        instance,
        activeTargetId: previous.activeTargetId
    });
}

/** True when a pending readiness probe still belongs to the live picker and target revision. */
export function isPickerProbeApplicable(
    model: EnvironmentPickerModel,
    activeInstance: PickerInstance | undefined,
    update: EnvironmentPickerProbeUpdate
): boolean {
    if (!activeInstance || !isSamePickerInstance(activeInstance, model.instance)) {
        return false;
    }
    if (!isSamePickerInstance(update.picker, model.instance)) {
        return false;
    }
    if (update.readiness.targetId !== update.targetId || update.readiness.revision !== update.targetRevision) {
        return false;
    }
    return model.rows.some((row) => row.id === update.targetId && row.target.revision === update.targetRevision);
}

/**
 * Apply one pending readiness result only when picker instance, target id and
 * target revision still match. Returns the same model when the update is stale.
 */
export function applyPickerProbeUpdate(
    model: EnvironmentPickerModel,
    activeInstance: PickerInstance | undefined,
    update: EnvironmentPickerProbeUpdate
): EnvironmentPickerModel {
    if (!isPickerProbeApplicable(model, activeInstance, update)) {
        return model;
    }
    const rows = model.rows.map((row) => {
        if (row.id !== update.targetId || row.target.revision !== update.targetRevision) {
            return row;
        }
        const updated: PickerReadinessRow = {
            target: row.target,
            selected: row.isWorkspace,
            readiness: update.readiness
        };
        return createRow(updated, {
            isWorkspace: row.isWorkspace,
            isPrevious: row.isPrevious,
            isCurrent: row.isCurrent
        });
    });
    const activeTargetId = resolvePickerActiveTargetId(rows, model.activeTargetId);
    return {
        ...model,
        rows,
        ...(activeTargetId ? { activeTargetId } : {})
    };
}

/** Keep the active target id if it still exists; otherwise fall back to the first row. */
export function resolvePickerActiveTargetId(rows: readonly EnvironmentPickerRow[], activeTargetId: string | undefined): string | undefined {
    if (activeTargetId && rows.some((row) => row.id === activeTargetId)) {
        return activeTargetId;
    }
    return rows[0]?.id;
}

/** Flatten the picker model into ordered display items (targets then actions). */
export function buildEnvironmentPickerItems(model: EnvironmentPickerModel): EnvironmentPickerDisplayItem[] {
    const items: EnvironmentPickerDisplayItem[] = [];
    let currentSection: EnvironmentPickerRow['section'] | undefined;
    for (const row of model.rows) {
        if (row.section !== currentSection) {
            currentSection = row.section;
            items.push({
                kind: 'separator',
                id: `separator:${row.section}`,
                label: row.section === 'workspace' ? 'Workspace' : 'Other environments'
            });
        }
        items.push({
            kind: 'target',
            id: row.id,
            label: row.label,
            description: row.description,
            ...(row.detail ? { detail: row.detail } : {}),
            row
        });
    }
    if (model.actions.length > 0) {
        items.push({ kind: 'separator', id: 'separator:actions', label: '' });
    }
    for (const action of model.actions) {
        items.push({
            kind: action.kind,
            id: action.id,
            label: action.label,
            description: action.description,
            action
        });
    }
    return items;
}
