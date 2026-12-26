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
 * Pure notebook outline/navigation helpers built on the outline model.
 *
 * These helpers map live cell shapes to outline cells, derive execution
 * visual states from cell metadata plus active/queued session handles, find
 * failure/running cells, resolve Run Section snapshots and build indented
 * outline picker rows. Navigation never triggers execution.
 *
 * @module nuke-notebook/browser/ux
 */

import { readCellTagsFromMetadata } from '../../common/notebook-cell-tags';
import { buildNotebookOutline, resolveOutlineSection, snapshotSectionHandles } from '../results/notebook-outline-model';
import type {
    CellExecutionVisualState,
    OutlineCellLike,
    OutlineCellState,
    OutlineModel,
    OutlineNode
} from '../results/notebook-outline-model';

export interface NavigationCellOutputItemLike {
    readonly mime?: string;
}

export interface NavigationCellOutputLike {
    readonly outputs?: readonly NavigationCellOutputItemLike[];
}

export interface NavigationCellInternalMetadataLike {
    readonly lastRunSuccess?: boolean;
    readonly runStartTime?: number;
    readonly runEndTime?: number;
    readonly executionOrder?: number;
}

export interface NavigationCellLike {
    readonly handle: number;
    readonly cellKind: number;
    readonly language?: string;
    readonly source?: string;
    readonly text?: string;
    readonly metadata?: unknown;
    readonly outputs?: readonly NavigationCellOutputLike[];
    readonly internalMetadata?: NavigationCellInternalMetadataLike;
}

export interface NavigationSessionStateLike {
    readonly activeCellHandles?: readonly number[];
    readonly queuedCellHandles?: readonly number[];
}

export function readNavigationCellSource(cell: NavigationCellLike): string {
    if (typeof cell.source === 'string') {
        return cell.source;
    }
    if (typeof cell.text === 'string') {
        return cell.text;
    }
    return '';
}

/** Derive simple, non-parsing output labels (Figure N / Output N) for outline rows. */
export function describeCellOutputNames(cell: NavigationCellLike): string[] {
    const names: string[] = [];
    let figureCount = 0;
    let outputCount = 0;
    for (const output of cell.outputs ?? []) {
        const items = output?.outputs ?? [];
        const hasImage = items.some((item) => typeof item?.mime === 'string' && item.mime.toLowerCase().startsWith('image/'));
        if (hasImage) {
            figureCount += 1;
            names.push(`Figure ${figureCount}`);
        } else {
            outputCount += 1;
            names.push(`Output ${outputCount}`);
        }
    }
    return names.slice(0, 4);
}

/** Map model cells to the outline model's cell shape without reading output data. */
export function toOutlineCells(cells: readonly NavigationCellLike[]): OutlineCellLike[] {
    return cells.map((cell) => {
        const outputNames = describeCellOutputNames(cell);
        const tags = readCellTagsFromMetadata(cell.metadata);
        return {
            handle: cell.handle,
            cellKind: cell.cellKind,
            ...(cell.language ? { language: cell.language } : {}),
            source: readNavigationCellSource(cell),
            ...(tags.length > 0 ? { tags } : {}),
            ...(outputNames.length > 0 ? { outputNames } : {})
        };
    });
}

export function hasCellOutputs(cell: NavigationCellLike): boolean {
    return Array.isArray(cell.outputs) && cell.outputs.length > 0;
}

/** True when a saved cell output contains an explicit notebook error MIME bundle. */
export function hasCellErrorOutput(cell: NavigationCellLike): boolean {
    for (const output of cell.outputs ?? []) {
        for (const item of output?.outputs ?? []) {
            const mime = typeof item?.mime === 'string' ? item.mime.toLowerCase() : '';
            if (mime === 'application/vnd.code.notebook.error' || mime === 'application/vnd.jupyter.error') {
                return true;
            }
        }
    }
    return false;
}

/**
 * Derive outline execution visual states from cell internal metadata and the
 * session service's active/queued handles.
 */
export function deriveCellStates(
    cells: readonly NavigationCellLike[],
    sessionState?: NavigationSessionStateLike
): Map<number, OutlineCellState> {
    const active = new Set(sessionState?.activeCellHandles ?? []);
    const queued = new Set(sessionState?.queuedCellHandles ?? []);
    const states = new Map<number, OutlineCellState>();
    for (const cell of cells) {
        const lastRunSuccess = cell.internalMetadata?.lastRunSuccess;
        const hasSavedOutput = hasCellOutputs(cell);
        let state: CellExecutionVisualState;
        if (active.has(cell.handle)) {
            state = 'running';
        } else if (queued.has(cell.handle)) {
            state = 'queued';
        } else if (lastRunSuccess === false || (lastRunSuccess === undefined && hasCellErrorOutput(cell))) {
            state = 'failed';
        } else if (hasSavedOutput) {
            state = 'saved';
        } else {
            state = 'idle';
        }
        states.set(cell.handle, {
            cellHandle: cell.handle,
            state,
            ...(lastRunSuccess !== undefined ? { lastRunSuccess } : {}),
            hasSavedOutput
        });
    }
    return states;
}

/**
 * Find the next/previous cell whose visual state is in `targetStates`.
 * With no `fromHandle`, `next` starts at the first cell and `previous` at the
 * last cell. With a `fromHandle`, search starts strictly after/before it.
 */
export function findCellWithState(
    cells: readonly NavigationCellLike[],
    states: ReadonlyMap<number, OutlineCellState>,
    targetStates: readonly CellExecutionVisualState[],
    fromHandle?: number,
    direction: 'next' | 'previous' = 'next'
): number | undefined {
    const targets = new Set(targetStates);
    if (fromHandle !== undefined && !cells.some((cell) => cell.handle === fromHandle)) {
        return undefined;
    }
    const ordered = direction === 'previous' ? [...cells].reverse() : [...cells];
    if (fromHandle === undefined) {
        for (const cell of ordered) {
            const state = states.get(cell.handle);
            if (state && targets.has(state.state)) {
                return cell.handle;
            }
        }
        return undefined;
    }
    const startIndex = cells.findIndex((cell) => cell.handle === fromHandle);
    const indexes: number[] = [];
    if (direction === 'next') {
        for (let index = startIndex + 1; index < cells.length; index++) {
            indexes.push(index);
        }
    } else {
        for (let index = startIndex - 1; index >= 0; index--) {
            indexes.push(index);
        }
    }
    for (const index of indexes) {
        const handle = cells[index].handle;
        const state = states.get(handle);
        if (state && targets.has(state.state)) {
            return handle;
        }
    }
    return undefined;
}

export interface RunSectionResolution {
    readonly handles: number[];
    readonly source: 'section' | 'cell' | 'none';
    readonly headingKey?: string;
    readonly headingTitle?: string;
    readonly headingLevel?: number;
}

const MARKDOWN_CELL_KIND = 1;

/**
 * Resolve handles for Run Notebook Section:
 * - Use the selected cell, or the first cell when nothing is selected.
 * - Use the nearest preceding Markdown heading (at or before the selected
 *   cell, taking the last heading in the same Markdown cell) and snapshot its
 *   section code cells.
 * - With no preceding heading, run only the current code cell. A selected
 *   Markdown cell with no heading resolves to no handles.
 */
export function resolveRunSectionHandles(
    documentKey: string,
    cells: readonly OutlineCellLike[],
    selectedHandle?: number
): RunSectionResolution {
    if (cells.length === 0) {
        return { handles: [], source: 'none' };
    }
    const outline = buildNotebookOutline(documentKey, cells);
    let currentIndex = cells.findIndex((cell) => cell.handle === selectedHandle);
    if (currentIndex < 0) {
        currentIndex = 0;
    }
    const currentCell = cells[currentIndex];
    if (!currentCell) {
        return { handles: [], source: 'none' };
    }
    let heading: OutlineNode | undefined;
    for (const node of outline.nodes) {
        if (node.kind !== 'heading' || node.index > currentIndex) {
            continue;
        }
        heading = node;
    }
    if (heading) {
        const section = resolveOutlineSection(outline, heading.key, cells);
        const handles = section ? snapshotSectionHandles(section) : [];
        if (handles.length === 0) {
            return {
                handles: [],
                source: 'none',
                headingKey: heading.key,
                headingTitle: heading.title,
                headingLevel: heading.level
            };
        }
        return {
            handles,
            source: 'section',
            headingKey: heading.key,
            headingTitle: heading.title,
            headingLevel: heading.level
        };
    }
    if (currentCell.cellKind !== MARKDOWN_CELL_KIND) {
        return { handles: [currentCell.handle], source: 'cell' };
    }
    return { handles: [], source: 'none' };
}

export interface OutlinePickerRow {
    readonly key: string;
    readonly kind: 'heading' | 'cell';
    readonly level: number;
    readonly cellHandle: number;
    readonly title: string;
    readonly indent: string;
    readonly label: string;
    readonly description: string;
    readonly detail?: string;
    readonly collapsed?: boolean;
}

/**
 * Build keyboard-accessible outline picker rows. Heading rows are indented by
 * heading level and code cells are indented under their nearest visible
 * heading. Children of collapsed heading keys are omitted from the list.
 */
export function buildOutlinePickerRows(outline: OutlineModel, collapsedKeys: ReadonlySet<string> = new Set()): OutlinePickerRow[] {
    const rows: OutlinePickerRow[] = [];
    let collapsedLevel: number | undefined;
    let currentHeadingLevel = 0;
    for (const node of outline.nodes) {
        if (node.kind === 'heading') {
            if (collapsedLevel !== undefined && node.level > collapsedLevel) {
                continue;
            }
            if (collapsedLevel !== undefined && node.level <= collapsedLevel) {
                collapsedLevel = undefined;
            }
            const collapsed = collapsedKeys.has(node.key);
            currentHeadingLevel = node.level;
            const indent = '  '.repeat(Math.max(0, node.level - 1));
            const marker = collapsed ? '▸ ' : '▾ ';
            rows.push({
                key: node.key,
                kind: 'heading',
                level: node.level,
                cellHandle: node.cellHandle,
                title: node.title,
                indent,
                label: `${indent}${marker}${node.title}`,
                description: `Heading level ${node.level}${collapsed ? ' · collapsed' : ''}`,
                collapsed
            });
            if (collapsed) {
                collapsedLevel = node.level;
            }
            continue;
        }
        if (collapsedLevel !== undefined) {
            continue;
        }
        const indent = '  '.repeat(currentHeadingLevel);
        const outputText = node.outputNames && node.outputNames.length > 0 ? node.outputNames.join(', ') : '';
        rows.push({
            key: node.key,
            kind: 'cell',
            level: 0,
            cellHandle: node.cellHandle,
            title: node.title,
            indent,
            label: `${indent}${node.title}`,
            description: 'Code cell',
            ...(outputText ? { detail: outputText } : {})
        });
    }
    return rows;
}

/** Keys for all heading nodes, used by collapse-all keyboard actions. */
export function outlineHeadingKeys(outline: OutlineModel): string[] {
    return outline.nodes.filter((node) => node.kind === 'heading').map((node) => node.key);
}
