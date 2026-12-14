// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * Pure Results-outline tree for attempts, regions, patches, writes, saved
 * samples, and the saved comparison. Selection and visibility are separate
 * values; the model never reads the filesystem and never invents a write.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { FfnRunFieldsResult, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMDerivedViewDescriptor } from '../../common/openfoam-derived-view';
import { derivedViewSummary } from '../../common/openfoam-derived-view';
import type { OpenFOAMSavedComparison } from '../../common/openfoam-results';
import type { OpenFOAMSample } from '../../common/openfoam-sampling';
import { savedRunDescription, savedRunLabel } from './openfoam-results-model';

export type OpenFOAMOutlineKind = 'comparison' | 'derived-view' | 'attempt' | 'region' | 'patch' | 'write' | 'field' | 'sample' | 'group';

/** One row in the Results outline. */
export interface OpenFOAMOutlineItem {
    id: string;
    kind: OpenFOAMOutlineKind;
    label: string;
    depth: number;
    parentId?: string;
    runId?: string;
    region?: string;
    patch?: string;
    write?: string;
    field?: string;
    sampleId?: string;
    derivedViewId?: string;
    detail?: string;
    /** True when selecting the row has a meaningful selection. */
    selectable: boolean;
    /** True when the row has children. */
    expandable: boolean;
    /** Expanded before the user interacts. */
    expandedByDefault: boolean;
    /** Region and patch rows expose an eye control. */
    controlsVisibility: boolean;
}

/** Selection carried by an outline row. Visibility is a separate prop. */
export type OpenFOAMOutlineSelection =
    | { kind: 'comparison' }
    | { kind: 'attempt'; runId: string }
    | { kind: 'region'; runId: string; region: string }
    | { kind: 'patch'; runId: string; region: string; patch: string }
    | { kind: 'write'; runId: string; region: string; write: string }
    | { kind: 'field'; runId: string; region: string; write: string; field: string }
    | { kind: 'derived-view'; derivedViewId: string }
    | { kind: 'sample'; sampleId: string };

/** Selected identifiers used to expand a write's field rows. */
export interface OpenFOAMOutlineTarget {
    runId?: string;
    region?: string;
    write?: string;
    field?: string;
    sampleId?: string;
    derivedViewId?: string;
}

/** Inputs for one outline build. */
export interface OpenFOAMResultsOutlineInput {
    attempts: readonly SavedFfnRun[];
    inventories: Readonly<Record<string, FfnRunFieldsResult | undefined>>;
    samples?: readonly OpenFOAMSample[];
    derivedViews?: readonly OpenFOAMDerivedViewDescriptor[];
    comparison?: OpenFOAMSavedComparison;
    pinnedRunId?: string;
    patchesByRegion?: Readonly<Record<string, readonly string[]>>;
    target?: OpenFOAMOutlineTarget;
}

/** Maximum writes listed per region before a truncation row appears. */
export const OPENFOAM_OUTLINE_MAX_WRITES = 200;

function encoded(value: string): string {
    return encodeURIComponent(value);
}

function sortAttempts(attempts: readonly SavedFfnRun[]): SavedFfnRun[] {
    return [...attempts].sort((left, right) => {
        const a = Date.parse(left.startedAt);
        const b = Date.parse(right.startedAt);
        return (Number.isFinite(b) ? b : 0) - (Number.isFinite(a) ? a : 0) || left.id.localeCompare(right.id);
    });
}

/** True when an attempt can expose a local field inventory. */
export function attemptHasLocalFields(run: SavedFfnRun | undefined): run is SavedFfnRun {
    if (run === undefined || run.status === 'running') {
        return false;
    }
    if (run.templateId === 'custom') {
        return run.caseDirectory !== undefined;
    }
    return (
        run.status === 'succeeded' &&
        run.caseDirectory !== undefined &&
        ['2d-fftf', '3d-small-esfr', 'msr', 'htgr', 'generic-pwr', 'external'].includes(run.templateId ?? '')
    );
}

/** Build the flat, ordered tree. */
export function buildResultsOutline(input: OpenFOAMResultsOutlineInput): OpenFOAMOutlineItem[] {
    const items: OpenFOAMOutlineItem[] = [];
    const comparison = input.comparison;
    if (comparison !== undefined) {
        items.push({
            id: 'comparison',
            kind: 'comparison',
            label: 'Saved comparison',
            detail: comparison.panes
                .map((pane, index) => `Pane ${index + 1} · ${attemptLabel(input.attempts, pane.runId)} · ${pane.selection.timeId}`)
                .join(' · '),
            depth: 0,
            selectable: true,
            expandable: true,
            expandedByDefault: true,
            controlsVisibility: false
        });
        comparison.panes.forEach((pane, index) => {
            const region = pane.selection.regionIds?.[0];
            const field = fieldNameFromQuantity(pane.selection.quantityId);
            items.push({
                id: `comparison/pane:${index}`,
                kind: field === undefined ? 'write' : 'field',
                parentId: 'comparison',
                label: `Pane ${index + 1} · ${attemptLabel(input.attempts, pane.runId)}`,
                detail: `write ${pane.selection.timeId}${region === undefined ? '' : ` · ${region}`}${
                    field === undefined ? '' : ` · ${field}`
                }`,
                depth: 1,
                runId: pane.runId,
                ...(region === undefined ? {} : { region }),
                ...(field === undefined ? {} : { field }),
                write: pane.selection.timeId,
                selectable: true,
                expandable: false,
                expandedByDefault: false,
                controlsVisibility: false
            });
        });
    }

    const derivedViews = input.derivedViews ?? [];
    if (derivedViews.length > 0) {
        items.push({
            id: 'derived-views',
            kind: 'group',
            label: 'Saved derived views',
            detail: `${derivedViews.length} named isosurface or streamline view${derivedViews.length === 1 ? '' : 's'}`,
            depth: 0,
            selectable: false,
            expandable: true,
            expandedByDefault: true,
            controlsVisibility: false
        });
        for (const view of derivedViews) {
            items.push({
                id: `derived-view:${encoded(view.id)}`,
                kind: 'derived-view',
                parentId: 'derived-views',
                label: view.label,
                detail: derivedViewSummary(view),
                depth: 1,
                runId: view.frame.runId,
                region: view.frame.regionId,
                write: view.frame.timeId,
                derivedViewId: view.id,
                selectable: true,
                expandable: false,
                expandedByDefault: false,
                controlsVisibility: false
            });
        }
    }

    const target = input.target;
    for (const attempt of sortAttempts(input.attempts)) {
        const attemptId = `attempt:${encoded(attempt.id)}`;
        const inventory = input.inventories[attempt.id];
        const regions = inventory?.success ? inventory.regions : [];
        const pinned = attempt.id === input.pinnedRunId;
        items.push({
            id: attemptId,
            kind: 'attempt',
            label: savedRunLabel(attempt),
            detail: `${savedRunDescription(attempt)}${pinned ? ' · pinned reference' : ''}${
                attemptHasLocalFields(attempt) && !inventory ? ' · regions load when selected' : ''
            }`,
            depth: 0,
            runId: attempt.id,
            selectable: true,
            expandable: regions.length > 0,
            expandedByDefault: target?.runId === attempt.id || pinned,
            controlsVisibility: false
        });
        for (const region of regions) {
            const regionId = `${attemptId}/region:${encoded(region.id)}`;
            const patches = region.patches ?? input.patchesByRegion?.[region.id] ?? [];
            const writes = [...region.times].sort((left, right) => left.value - right.value || left.id.localeCompare(right.id));
            const visibleWrites = writes.slice(Math.max(0, writes.length - OPENFOAM_OUTLINE_MAX_WRITES));
            items.push({
                id: regionId,
                kind: 'region',
                parentId: attemptId,
                label: `Region · ${region.label}`,
                detail: `${writes.length} writes${patches.length === 0 ? '' : ` · ${patches.length} patches`}`,
                depth: 1,
                runId: attempt.id,
                region: region.id,
                selectable: true,
                expandable: writes.length > 0 || patches.length > 0,
                expandedByDefault: target?.runId === attempt.id && target.region === region.id,
                controlsVisibility: true
            });
            for (const patch of patches) {
                items.push({
                    id: `${regionId}/patch:${encoded(patch)}`,
                    kind: 'patch',
                    parentId: regionId,
                    label: `Patch · ${patch}`,
                    depth: 2,
                    runId: attempt.id,
                    region: region.id,
                    patch,
                    selectable: true,
                    expandable: false,
                    expandedByDefault: false,
                    controlsVisibility: true
                });
            }
            if (writes.length > visibleWrites.length) {
                items.push({
                    id: `${regionId}/write-limit`,
                    kind: 'group',
                    parentId: regionId,
                    label: `${writes.length - visibleWrites.length} older writes not listed`,
                    detail: 'Narrow the outline filter or use Results to select an exact write.',
                    depth: 2,
                    runId: attempt.id,
                    region: region.id,
                    selectable: false,
                    expandable: false,
                    expandedByDefault: false,
                    controlsVisibility: false
                });
            }
            for (const time of visibleWrites) {
                const writeId = `${regionId}/write:${encoded(time.id)}`;
                const selectedWrite = target?.runId === attempt.id && target.region === region.id && target.write === time.id;
                items.push({
                    id: writeId,
                    kind: 'write',
                    parentId: regionId,
                    label: `write ${time.id}${inventory?.timeUnit === undefined ? '' : ` ${inventory.timeUnit}`}`,
                    detail: `${time.fields.length} fields`,
                    depth: 2,
                    runId: attempt.id,
                    region: region.id,
                    write: time.id,
                    selectable: true,
                    expandable: selectedWrite && time.fields.length > 0,
                    expandedByDefault: selectedWrite,
                    controlsVisibility: false
                });
                if (!selectedWrite) {
                    continue;
                }
                for (const field of [...time.fields].sort((left, right) => left.name.localeCompare(right.name))) {
                    items.push({
                        id: `${writeId}/field:${encoded(field.name)}`,
                        kind: 'field',
                        parentId: writeId,
                        label: `${field.label} (${field.name})`,
                        detail: `${field.unit} · ${field.components === 3 ? 'vector' : 'scalar'} · ${field.association}`,
                        depth: 3,
                        runId: attempt.id,
                        region: region.id,
                        write: time.id,
                        field: field.name,
                        selectable: true,
                        expandable: false,
                        expandedByDefault: false,
                        controlsVisibility: false
                    });
                }
            }
        }
    }

    const samples = input.samples ?? [];
    if (samples.length > 0) {
        items.push({
            id: 'samples',
            kind: 'group',
            label: 'Saved samples',
            detail: `${samples.length} named point, plane, or line definitions`,
            depth: 0,
            selectable: false,
            expandable: true,
            expandedByDefault: true,
            controlsVisibility: false
        });
        for (const sample of samples) {
            items.push({
                id: `sample:${encoded(sample.id)}`,
                kind: 'sample',
                parentId: 'samples',
                label: sample.label,
                detail: `${sample.kind} · ${sample.region} · ${sample.field.name} (${sample.field.unit})`,
                depth: 1,
                region: sample.region,
                sampleId: sample.id,
                selectable: true,
                expandable: false,
                expandedByDefault: false,
                controlsVisibility: false
            });
        }
    }
    return items;
}

function attemptLabel(attempts: readonly SavedFfnRun[], runId: string): string {
    const attempt = attempts.find((entry) => entry.id === runId);
    return attempt === undefined ? runId : savedRunLabel(attempt);
}

/** Extract the field name from the opaque field-series quantity id. */
function fieldNameFromQuantity(quantityId: string | undefined): string | undefined {
    if (quantityId === undefined) {
        return undefined;
    }
    try {
        const parsed: unknown = JSON.parse(quantityId);
        return Array.isArray(parsed) && typeof parsed[1] === 'string' && parsed[1].length > 0 ? parsed[1] : undefined;
    } catch {
        return undefined;
    }
}

/** Ancestor ids for one row, nearest first. */
export function outlineAncestors(items: readonly OpenFOAMOutlineItem[], id: string): string[] {
    const byId = new Map(items.map((item) => [item.id, item]));
    const ancestors: string[] = [];
    let current = byId.get(id);
    while (current?.parentId !== undefined) {
        ancestors.push(current.parentId);
        current = byId.get(current.parentId);
    }
    return ancestors;
}

/** All descendants of one row. */
export function outlineDescendants(items: readonly OpenFOAMOutlineItem[], id: string): string[] {
    const descendants: string[] = [];
    const collect = (parentId: string) => {
        for (const item of items) {
            if (item.parentId !== parentId) {
                continue;
            }
            descendants.push(item.id);
            collect(item.id);
        }
    };
    collect(id);
    return descendants;
}

/** Filter that keeps matches and their ancestors, preserving order. */
export function filterOutlineItems(items: readonly OpenFOAMOutlineItem[], query: string): OpenFOAMOutlineItem[] {
    const text = query.trim().toLowerCase();
    if (text.length === 0) {
        return [...items];
    }
    const keep = new Set<string>();
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const item of items) {
        if (![item.label, item.detail, item.kind].filter(Boolean).join(' ').toLowerCase().includes(text)) {
            continue;
        }
        keep.add(item.id);
        let parent = item.parentId;
        while (parent !== undefined && !keep.has(parent)) {
            keep.add(parent);
            parent = byId.get(parent)?.parentId;
        }
    }
    return items.filter((item) => keep.has(item.id));
}

/** Rows rendered while honoring expansion (filtered rows ignore expansion). */
export function outlineVisibleItems(
    items: readonly OpenFOAMOutlineItem[],
    expanded: ReadonlySet<string>,
    query: string
): OpenFOAMOutlineItem[] {
    if (query.trim().length > 0) {
        return filterOutlineItems(items, query);
    }
    const byId = new Map(items.map((item) => [item.id, item]));
    return items.filter((item) => {
        let parent = item.parentId;
        while (parent !== undefined) {
            if (!expanded.has(parent)) {
                return false;
            }
            parent = byId.get(parent)?.parentId;
        }
        return true;
    });
}

/** Default expanded ids for one built tree and target. */
export function defaultOutlineExpansion(items: readonly OpenFOAMOutlineItem[], target?: OpenFOAMOutlineTarget): Set<string> {
    const expanded = new Set<string>();
    for (const item of items) {
        if (item.expandedByDefault) {
            expanded.add(item.id);
        }
    }
    if (target !== undefined) {
        const match = items.find(
            (item) =>
                (target.derivedViewId === undefined || item.derivedViewId === target.derivedViewId) &&
                (target.runId === undefined || item.runId === target.runId) &&
                (target.region === undefined || item.region === target.region) &&
                (target.write === undefined || item.write === target.write) &&
                (target.field === undefined || item.field === target.field)
        );
        if (match !== undefined) {
            for (const ancestor of outlineAncestors(items, match.id)) {
                expanded.add(ancestor);
            }
            if (match.expandable) {
                expanded.add(match.id);
            }
        }
    }
    return expanded;
}

/** Selection represented by a row. */
export function outlineSelectionForItem(item: OpenFOAMOutlineItem): OpenFOAMOutlineSelection | undefined {
    switch (item.kind) {
        case 'comparison':
            return { kind: 'comparison' };
        case 'attempt':
            return item.runId === undefined ? undefined : { kind: 'attempt', runId: item.runId };
        case 'region':
            return item.runId === undefined || item.region === undefined
                ? undefined
                : { kind: 'region', runId: item.runId, region: item.region };
        case 'patch':
            return item.runId === undefined || item.region === undefined || item.patch === undefined
                ? undefined
                : { kind: 'patch', runId: item.runId, region: item.region, patch: item.patch };
        case 'write':
            return item.runId === undefined || item.region === undefined || item.write === undefined
                ? undefined
                : { kind: 'write', runId: item.runId, region: item.region, write: item.write };
        case 'field':
            return item.runId === undefined || item.region === undefined || item.write === undefined || item.field === undefined
                ? undefined
                : { kind: 'field', runId: item.runId, region: item.region, write: item.write, field: item.field };
        case 'derived-view':
            return item.derivedViewId === undefined ? undefined : { kind: 'derived-view', derivedViewId: item.derivedViewId };
        case 'sample':
            return item.sampleId === undefined ? undefined : { kind: 'sample', sampleId: item.sampleId };
        case 'group':
            return undefined;
    }
}

/** Keyboard result for one tree key press. */
export interface OpenFOAMOutlineNavigation {
    id: string;
    action: 'focus' | 'expand' | 'collapse';
}

/** Roving tree navigation over already-visible rows. */
export function outlineKeyboardNavigation(
    visible: readonly OpenFOAMOutlineItem[],
    expanded: ReadonlySet<string>,
    currentId: string | undefined,
    key: string
): OpenFOAMOutlineNavigation | undefined {
    if (visible.length === 0) {
        return undefined;
    }
    const index = currentId === undefined ? -1 : visible.findIndex((item) => item.id === currentId);
    const current = index >= 0 ? visible[index] : undefined;
    switch (key) {
        case 'ArrowDown':
            return { id: visible[Math.min(visible.length - 1, index + 1)].id, action: 'focus' };
        case 'ArrowUp':
            return { id: visible[Math.max(0, index - 1)].id, action: 'focus' };
        case 'Home':
            return { id: visible[0].id, action: 'focus' };
        case 'End':
            return { id: visible[visible.length - 1].id, action: 'focus' };
        case 'ArrowRight': {
            if (current === undefined) {
                return { id: visible[0].id, action: 'focus' };
            }
            if (current.expandable && !expanded.has(current.id)) {
                return { id: current.id, action: 'expand' };
            }
            const child = visible.find((item) => item.parentId === current.id);
            return child === undefined ? undefined : { id: child.id, action: 'focus' };
        }
        case 'ArrowLeft': {
            if (current === undefined) {
                return undefined;
            }
            if (expanded.has(current.id) && current.expandable) {
                return { id: current.id, action: 'collapse' };
            }
            return current.parentId === undefined ? undefined : { id: current.parentId, action: 'focus' };
        }
        default:
            return undefined;
    }
}
