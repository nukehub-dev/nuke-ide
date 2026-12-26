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
 * Model-side notebook outline and section helpers.
 *
 * Outline rows use document instance + cell handle keys (never heading text or
 * array index) so reordering cells preserves collapse state and navigation
 * never runs code.
 */

export interface OutlineCellLike {
    handle: number;
    cellKind: number;
    language?: string;
    source: string;
    tags?: string[];
    outputNames?: string[];
}

export interface ParsedHeading {
    level: number;
    text: string;
    line: number;
}

export interface OutlineNode {
    /** Stable key: document instance + cell handle + heading ordinal within the cell. */
    key: string;
    kind: 'heading' | 'cell';
    level: number;
    title: string;
    cellHandle: number;
    /** Index in the model cell array at build time; navigation resolves handles, not this index. */
    index: number;
    tags?: string[];
    outputNames?: string[];
}

export interface OutlineModel {
    documentKey: string;
    nodes: OutlineNode[];
}

export interface OutlineSection {
    headingKey: string;
    title: string;
    level: number;
    cellHandles: number[];
    startIndex: number;
    endIndex: number;
}

const MARKDOWN_CELL_KIND = 1;

/** Parse ATX Markdown headings while ignoring fenced code blocks and escaped markers. */
export function parseMarkdownHeadings(source: string): ParsedHeading[] {
    const headings: ParsedHeading[] = [];
    const lines = source.split(/\r?\n/);
    let fenceCharacter = '';
    let fenceLength = 0;
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        const line = lines[lineIndex];
        const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
        if (fence) {
            const marker = fence[1];
            if (!fenceCharacter) {
                fenceCharacter = marker[0];
                fenceLength = marker.length;
                continue;
            }
            if (marker[0] === fenceCharacter && marker.length >= fenceLength && /^\s{0,3}[`~]+\s*$/.test(line)) {
                fenceCharacter = '';
                fenceLength = 0;
                continue;
            }
        }
        if (fenceCharacter) {
            continue;
        }
        const heading = /^\s{0,3}(#{1,6})(?:[ \t]+|$)(.*)$/.exec(line);
        if (!heading) {
            continue;
        }
        if (lineIndex >= 0 && line.trimStart().startsWith('\\')) {
            continue;
        }
        let text = heading[2].replace(/[ \t]+#+[ \t]*$/, '').trim();
        if (!text) {
            text = `Heading ${lineIndex + 1}`;
        }
        headings.push({ level: heading[1].length, text, line: lineIndex });
    }
    return headings;
}

function fallbackCellTitle(cell: OutlineCellLike, ordinal: number): string {
    const firstLine = cell.source
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
    if (firstLine) {
        return firstLine.length > 64 ? `${firstLine.slice(0, 61)}...` : firstLine;
    }
    return `Code cell ${ordinal}`;
}

/** Build a model-side outline. Markdown headings become heading rows; code cells get fallback labels. */
export function buildNotebookOutline(documentKey: string, cells: readonly OutlineCellLike[]): OutlineModel {
    const nodes: OutlineNode[] = [];
    let codeOrdinal = 0;
    cells.forEach((cell, index) => {
        if (cell.cellKind === MARKDOWN_CELL_KIND) {
            const headings = parseMarkdownHeadings(cell.source);
            headings.forEach((heading, headingIndex) => {
                nodes.push({
                    key: `${documentKey}:${cell.handle}:h${headingIndex}`,
                    kind: 'heading',
                    level: heading.level,
                    title: heading.text,
                    cellHandle: cell.handle,
                    index,
                    ...(cell.tags && cell.tags.length > 0 ? { tags: [...cell.tags] } : {})
                });
            });
            return;
        }
        codeOrdinal++;
        nodes.push({
            key: `${documentKey}:${cell.handle}:cell`,
            kind: 'cell',
            level: 0,
            title: fallbackCellTitle(cell, codeOrdinal),
            cellHandle: cell.handle,
            index,
            ...(cell.tags && cell.tags.length > 0 ? { tags: [...cell.tags] } : {}),
            outputNames: cell.outputNames?.slice(0, 4)
        });
    });
    return { documentKey, nodes };
}

/**
 * Resolve the code cells in one section, up to the next heading with equal or
 * higher level. The heading cell itself is included only when it is a code cell.
 */
export function resolveOutlineSection(
    model: OutlineModel,
    headingKey: string,
    cells: readonly OutlineCellLike[]
): OutlineSection | undefined {
    const headingIndex = model.nodes.findIndex((node) => node.key === headingKey && node.kind === 'heading');
    if (headingIndex < 0) {
        return undefined;
    }
    const heading = model.nodes[headingIndex];
    let endIndex = cells.length;
    for (let i = headingIndex + 1; i < model.nodes.length; i++) {
        const node = model.nodes[i];
        if (node.kind === 'heading' && node.level <= heading.level) {
            endIndex = node.index;
            break;
        }
    }
    const startIndex = heading.index;
    const startHandle = heading.cellHandle;
    const cellHandles: number[] = [];
    for (let index = 0; index < cells.length; index++) {
        const cell = cells[index];
        if (index < startIndex || index >= endIndex) {
            continue;
        }
        if (cell.cellKind !== MARKDOWN_CELL_KIND && (index > startIndex || cell.handle === startHandle)) {
            cellHandles.push(cell.handle);
        }
    }
    return {
        headingKey,
        title: heading.title,
        level: heading.level,
        cellHandles,
        startIndex,
        endIndex
    };
}

/** Snapshot of a section's code cells at dispatch time. */
export function snapshotSectionHandles(section: OutlineSection): number[] {
    return [...section.cellHandles];
}

/** Toggle collapse state by stable key; collapsing changes view only. */
export function toggleCollapsedKey(collapsed: ReadonlySet<string>, key: string): Set<string> {
    const next = new Set(collapsed);
    if (next.has(key)) {
        next.delete(key);
    } else {
        next.add(key);
    }
    return next;
}

/** Drop collapse keys that no longer exist while preserving surviving keys across reorder. */
export function pruneCollapsedKeys(collapsed: ReadonlySet<string>, model: OutlineModel): Set<string> {
    const existing = new Set(model.nodes.map((node) => node.key));
    return new Set([...collapsed].filter((key) => existing.has(key)));
}

export type CellExecutionVisualState = 'running' | 'queued' | 'failed' | 'interrupted' | 'stale' | 'saved' | 'idle';

export interface OutlineCellState {
    cellHandle: number;
    state: CellExecutionVisualState;
    lastRunSuccess?: boolean;
    hasSavedOutput?: boolean;
}

/** Find the nearest running/failed/saved cell relative to a handle in document order. */
export function findCellByState(
    cells: readonly OutlineCellLike[],
    states: ReadonlyMap<number, OutlineCellState>,
    fromHandle: number | undefined,
    direction: 'next' | 'previous' = 'next'
): number | undefined {
    const ordered = [...cells];
    if (direction === 'previous') {
        ordered.reverse();
    }
    if (fromHandle === undefined) {
        for (const cell of ordered) {
            const state = states.get(cell.handle);
            if (state && (state.state === 'running' || state.state === 'failed' || state.hasSavedOutput)) {
                return cell.handle;
            }
        }
        return undefined;
    }
    const start = cells.findIndex((cell) => cell.handle === fromHandle);
    if (start < 0) {
        return undefined;
    }
    const indexes: number[] = [];
    if (direction === 'next') {
        for (let i = start + 1; i < cells.length; i++) {
            indexes.push(i);
        }
    } else {
        for (let i = start - 1; i >= 0; i--) {
            indexes.push(i);
        }
    }
    for (const index of indexes) {
        const handle = cells[index].handle;
        const state = states.get(handle);
        if (state && (state.state === 'running' || state.state === 'failed' || state.hasSavedOutput)) {
            return handle;
        }
    }
    return undefined;
}
