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
 * Pure view model for the filterable Workbench notebook outline panel.
 *
 * Rows are keyed by the outline model's stable keys (document instance + cell
 * handle + heading ordinal), preserve heading hierarchy and collapse state by
 * surviving keys, and expose execution badges derived from the same state
 * helper as the outline picker. Nothing here mutates a notebook or runs code.
 *
 * @module nuke-notebook/browser/outline
 */

import type { OutlineCellState, OutlineModel, OutlineNode } from '../results/notebook-outline-model';

export interface OutlinePanelRow {
    readonly key: string;
    readonly kind: 'heading' | 'cell';
    readonly level: number;
    readonly title: string;
    readonly cellHandle: number;
    readonly depth: number;
    readonly state: OutlineCellState['state'];
    readonly stateLabel: string;
    readonly isCurrent: boolean;
    readonly collapsed: boolean;
    readonly hasChildren: boolean;
    readonly matching: boolean;
}

export interface OutlinePanelModel {
    readonly rows: readonly OutlinePanelRow[];
    readonly matchCount: number;
    readonly headingCount: number;
    readonly codeCount: number;
    readonly filter: string;
    readonly emptyReason?: 'no-items' | 'no-matches';
}

interface TreeItem {
    readonly node: OutlineNode;
    readonly children: TreeItem[];
}

const STATE_LABELS: Record<OutlineCellState['state'], string> = {
    running: 'Running',
    queued: 'Queued',
    failed: 'Failed',
    saved: 'Saved output',
    idle: '',
    interrupted: 'Interrupted',
    stale: 'Stale'
};

function buildTree(nodes: readonly OutlineNode[]): TreeItem[] {
    const roots: TreeItem[] = [];
    const headingStack: Array<{ level: number; item: TreeItem }> = [];
    let lastHeading: TreeItem | undefined;
    for (const node of nodes) {
        const item: TreeItem = { node, children: [] };
        if (node.kind === 'heading') {
            while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= node.level) {
                headingStack.pop();
            }
            const parent = headingStack[headingStack.length - 1];
            if (parent) {
                parent.item.children.push(item);
            } else {
                roots.push(item);
            }
            headingStack.push({ level: node.level, item });
            lastHeading = item;
        } else if (lastHeading) {
            lastHeading.children.push(item);
        } else {
            roots.push(item);
        }
    }
    return roots;
}

function matchesFilter(node: OutlineNode, normalizedFilter: string): boolean {
    if (!normalizedFilter) {
        return true;
    }
    const title = node.title.toLowerCase();
    if (title.includes(normalizedFilter)) {
        return true;
    }
    return node.kind === 'cell' && `#${node.cellHandle}`.includes(normalizedFilter);
}

function filterTree(items: readonly TreeItem[], normalizedFilter: string): { items: TreeItem[]; matchCount: number } {
    if (!normalizedFilter) {
        return { items: [...items], matchCount: 0 };
    }
    let matchCount = 0;
    const countMatches = (item: TreeItem): void => {
        if (matchesFilter(item.node, normalizedFilter)) {
            matchCount += 1;
        }
        for (const child of item.children) {
            countMatches(child);
        }
    };
    for (const item of items) {
        countMatches(item);
    }
    const filterItem = (item: TreeItem): TreeItem | undefined => {
        const selfMatches = matchesFilter(item.node, normalizedFilter);
        if (selfMatches) {
            // Keep the matching heading with its full subtree so hierarchy stays readable.
            return { node: item.node, children: [...item.children] };
        }
        const children = item.children.map(filterItem).filter((child): child is TreeItem => child !== undefined);
        return children.length > 0 ? { node: item.node, children } : undefined;
    };
    const filtered = items.map(filterItem).filter((item): item is TreeItem => item !== undefined);
    return { items: filtered, matchCount };
}

function flattenTree(
    items: readonly TreeItem[],
    collapsedKeys: ReadonlySet<string>,
    filterActive: boolean,
    selectedHandle: number | undefined,
    states: ReadonlyMap<number, OutlineCellState> | undefined,
    depth: number,
    rows: OutlinePanelRow[]
): void {
    for (const item of items) {
        const node = item.node;
        const collapsed = !filterActive && node.kind === 'heading' && collapsedKeys.has(node.key);
        const state = states?.get(node.cellHandle)?.state ?? 'idle';
        rows.push({
            key: node.key,
            kind: node.kind,
            level: node.level,
            title: node.title,
            cellHandle: node.cellHandle,
            depth,
            state,
            stateLabel: STATE_LABELS[state],
            isCurrent: selectedHandle !== undefined && node.cellHandle === selectedHandle,
            collapsed,
            hasChildren: item.children.length > 0,
            matching: filterActive
        });
        if (!collapsed && item.children.length > 0) {
            flattenTree(item.children, collapsedKeys, filterActive, selectedHandle, states, depth + 1, rows);
        }
    }
}

export function buildOutlinePanelModel(input: {
    readonly outline: OutlineModel;
    readonly states?: ReadonlyMap<number, OutlineCellState>;
    readonly collapsedKeys?: ReadonlySet<string>;
    readonly selectedHandle?: number;
    readonly filter?: string;
}): OutlinePanelModel {
    const filter = (input.filter ?? '').trim();
    const normalizedFilter = filter.toLowerCase();
    const headingCount = input.outline.nodes.filter((node) => node.kind === 'heading').length;
    const codeCount = input.outline.nodes.filter((node) => node.kind === 'cell').length;
    if (input.outline.nodes.length === 0) {
        return { rows: [], matchCount: 0, headingCount, codeCount, filter, emptyReason: 'no-items' };
    }
    const tree = buildTree(input.outline.nodes);
    const filtered = filterTree(tree, normalizedFilter);
    if (normalizedFilter && filtered.items.length === 0) {
        return { rows: [], matchCount: 0, headingCount, codeCount, filter, emptyReason: 'no-matches' };
    }
    const rows: OutlinePanelRow[] = [];
    flattenTree(filtered.items, input.collapsedKeys ?? new Set(), normalizedFilter.length > 0, input.selectedHandle, input.states, 0, rows);
    return {
        rows,
        matchCount: normalizedFilter ? filtered.matchCount : 0,
        headingCount,
        codeCount,
        filter
    };
}

export { STATE_LABELS as OUTLINE_PANEL_STATE_LABELS };
