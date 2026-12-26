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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Pure presentation helpers for the Workbench Variables tab.
 *
 * The UI only offers explicit refresh on an already-running, trusted, idle
 * native session. Opening the tab never starts a kernel or sends a request;
 * explicit inspection uses a fixed silent request whose hook caveat is shown.
 *
 * @module nuke-notebook/browser/workbench/inspector
 */

import { formatPinTimestamp } from './notebook-workbench-inspector-model';
import type { InspectedVariableDetail } from '../../../common/nuke-notebook-protocol';
import type { VariableSnapshotView } from '../../notebook-session-service';
import type { InspectedVariable } from '../../../common/nuke-notebook-protocol';

export type VariableInspectionLabel = 'Inspect variables' | 'Refresh' | 'Inspecting…';

export const VARIABLE_INSPECTION_DISCLOSURE =
    'Inspection sends one fixed silent kernel request that does not run notebook cells, add history or emit notebook outputs, but registered kernel execute hooks such as post_execute may run.';

export const VARIABLE_INSPECTION_NOTE = `Variable summaries are requested explicitly from this notebook's live idle kernel. ${VARIABLE_INSPECTION_DISCLOSURE} Snapshots read names, types and safe bounded previews (scalar values, shapes and item counts); selecting a variable requests an on-demand array or DataFrame detail preview. Names and previews may be sensitive and stay in memory only — never in the notebook, logs, AI prompts or exports.`;

/** Filter variable rows by name, type label or preview without changing snapshot state. */
export function filterVariableRows(variables: readonly InspectedVariable[], query: string): InspectedVariable[] {
    const normalized = query.trim().toLowerCase();
    if (!normalized) {
        return [...variables];
    }
    return variables.filter((variable) =>
        [variable.name, formatVariableType(variable), variable.preview ?? ''].some((text) => text.toLowerCase().includes(normalized))
    );
}

export function formatVariableType(variable: Pick<InspectedVariable, 'type' | 'typeName'>): string {
    return variable.typeName && variable.typeName !== variable.type
        ? `${variable.typeName} (${variable.type})`
        : (variable.typeName ?? variable.type);
}

export function formatVariablePreview(variable: Pick<InspectedVariable, 'preview'>): string {
    return variable.preview && variable.preview.length > 0 ? variable.preview : '—';
}

export function numericValuesFromArray(detail: InspectedVariableDetail): Array<number | null> {
    if (detail.values) {
        return detail.values;
    }
    if (detail.grid) {
        return detail.grid.flat();
    }
    return [];
}

export function arrayValueRange(values: readonly (number | null)[]): { readonly min: number; readonly max: number } | undefined {
    let min = Infinity;
    let max = -Infinity;
    for (const value of values) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            continue;
        }
        if (value < min) {
            min = value;
        }
        if (value > max) {
            max = value;
        }
    }
    return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : undefined;
}

export interface NumericTableSeries {
    readonly label: string;
    readonly values: Array<number | null>;
}

/** Pick the first numeric DataFrame preview column for an explicit Plot action. */
export function numericSeriesFromTable(detail: InspectedVariableDetail): NumericTableSeries | undefined {
    if (detail.kind !== 'table' || !detail.columns || !detail.rows || detail.columns.length === 0) {
        return undefined;
    }
    for (let columnIndex = 0; columnIndex < detail.columns.length; columnIndex++) {
        const values = detail.rows.map((row) => {
            const cell = row[columnIndex];
            return typeof cell === 'number' && Number.isFinite(cell) ? cell : null;
        });
        if (values.filter((value) => value !== null).length >= 2) {
            return { label: detail.columns[columnIndex], values };
        }
    }
    return undefined;
}

export interface VariableInspectionAvailability {
    readonly enabled: boolean;
    readonly label: VariableInspectionLabel;
    readonly reason?: string;
}

export interface VariableInspectionAvailabilityInput {
    readonly sessionServiceAvailable: boolean;
    readonly trusted: boolean;
    readonly sessionPresent: boolean;
    readonly idle: boolean;
    readonly inspecting: boolean;
    readonly snapshotExists: boolean;
}

/** Resolve the explicit variable inspection control state and honest reason. */
export function resolveVariableInspectionAvailability(input: VariableInspectionAvailabilityInput): VariableInspectionAvailability {
    const baseLabel: VariableInspectionLabel = input.snapshotExists ? 'Refresh' : 'Inspect variables';
    if (!input.sessionServiceAvailable) {
        return { enabled: false, label: baseLabel, reason: 'Notebook session controls are unavailable in this build.' };
    }
    if (!input.trusted) {
        return { enabled: false, label: baseLabel, reason: 'Workspace trust is required to inspect kernel variables.' };
    }
    if (!input.sessionPresent) {
        return {
            enabled: false,
            label: baseLabel,
            reason: 'No live kernel session. Start or select a kernel, run code, and wait for it to become idle.'
        };
    }
    if (input.inspecting) {
        return { enabled: false, label: 'Inspecting…', reason: 'Inspecting a bounded variable summary in the idle kernel.' };
    }
    if (!input.idle) {
        return { enabled: false, label: baseLabel, reason: 'The kernel is busy. Wait for it to become idle before inspecting variables.' };
    }
    return { enabled: true, label: baseLabel };
}

export function formatVariableSnapshotMeta(snapshot: VariableSnapshotView, notebookName?: string): string {
    const parts: string[] = [];
    if (notebookName) {
        parts.push(notebookName);
    }
    parts.push(`Snapshot #${snapshot.snapshotSequence}`);
    if (snapshot.targetDisplayName) {
        parts.push(snapshot.targetDisplayName);
    }
    parts.push(formatPinTimestamp(snapshot.inspectedAt));
    return parts.join(' · ');
}

/** Concise polite live-region text for a completed or refreshed snapshot. */
export function formatVariableSnapshotAnnouncement(snapshot: VariableSnapshotView): string {
    const summary =
        snapshot.totalCount === 0
            ? 'no user variables'
            : snapshot.truncated
              ? `showing ${snapshot.variables.length} of ${snapshot.totalCount} variable names`
              : `${snapshot.totalCount} variable${snapshot.totalCount === 1 ? '' : 's'}`;
    return `Variable snapshot #${snapshot.snapshotSequence} ready: ${summary}.`;
}

export function variableCountLabel(snapshot: Pick<VariableSnapshotView, 'totalCount' | 'variables' | 'truncated'>): string {
    if (snapshot.totalCount === 0) {
        return 'No user variables are defined in this snapshot.';
    }
    if (snapshot.truncated) {
        return `Showing ${snapshot.variables.length} of ${snapshot.totalCount} variable names. Refresh for a current bounded snapshot.`;
    }
    return `${snapshot.totalCount} variable${snapshot.totalCount === 1 ? '' : 's'} in this snapshot.`;
}
