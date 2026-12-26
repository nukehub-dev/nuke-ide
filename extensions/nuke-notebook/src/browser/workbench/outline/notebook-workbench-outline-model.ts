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
 * Pure embedded Workbench outline model.
 *
 * Reuses the canonical outline parser and navigation helpers. It suppresses a
 * single leading H1 as the document label, numbers visible section headings,
 * preserves hierarchy, hides code rows behind an explicit toggle or filter,
 * derives execution badges and resolves the active section without executing
 * anything. Optional notebook inputs come only from validated, namespaced
 * recipe provenance metadata; no Python source is scanned and stored metadata
 * never grants actions.
 *
 * @module nuke-notebook/browser/workbench/outline
 */

import { sanitizeOptionalProvenance } from '../../../common/notebook-file-contract';
import { buildNotebookOutline } from '../../results/notebook-outline-model';
import type { CellExecutionVisualState, OutlineCellState, OutlineModel, OutlineNode } from '../../results/notebook-outline-model';
import { deriveCellStates, findCellWithState, resolveRunSectionHandles, toOutlineCells } from '../../ux/notebook-outline-navigation';
import type { NavigationCellLike, NavigationSessionStateLike } from '../../ux/notebook-outline-navigation';

export const OUTLINE_INSERT_COMMANDS = {
    code: 'notebook.add-new-code-cell',
    markdown: 'notebook.add-new-markdown-cell'
} as const;

const NUKE_NOTEBOOK_METADATA_NAMESPACE = 'nuke-notebook';
const SUPPORTED_PROVENANCE_VERSION = 1;
const MAX_PATH_LENGTH = 512;
const MAX_FIELD_LENGTH = 512;
const MAX_INPUT_ITEMS = 16;
const ABSOLUTE_PATH_PATTERN = /^(?:\/|~[\\/]|\\\\|[A-Za-z]:[\\/])/;
const URI_SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export type OutlineBadgeTone = 'running' | 'failed' | 'queued';

export interface EmbeddedOutlineRow {
    readonly key: string;
    readonly kind: 'heading' | 'cell';
    readonly level: number;
    readonly depth: number;
    readonly title: string;
    readonly cellHandle: number;
    readonly cellIndex: number;
    readonly indexLabel?: string;
    readonly hasChildren: boolean;
    readonly collapsed: boolean;
    readonly state: CellExecutionVisualState;
    readonly badgeTone?: OutlineBadgeTone;
    readonly badgeLabel?: string;
    readonly isCurrent: boolean;
    readonly isRunTarget: boolean;
    readonly matching: boolean;
}

export interface EmbeddedOutlineSectionAction {
    readonly scope: 'section' | 'cell' | 'none';
    readonly label: string;
    readonly handles: readonly number[];
    readonly enabled: boolean;
    readonly headingKey?: string;
    readonly headingTitle?: string;
    readonly disabledReason?: string;
}

export interface NotebookInputItem {
    readonly id: string;
    readonly name: string;
    readonly path?: string;
    readonly kind?: string;
    readonly origin?: string;
    readonly title?: string;
    readonly recipeId?: string;
    readonly recipeVersion?: string;
}

export interface EmbeddedOutlineModel {
    readonly documentKey: string;
    readonly documentTitle?: string;
    readonly rows: readonly EmbeddedOutlineRow[];
    readonly headingCount: number;
    readonly codeCount: number;
    readonly matchCount: number;
    readonly filter: string;
    readonly filterActive: boolean;
    readonly showCode: boolean;
    readonly effectiveShowCode: boolean;
    readonly hasCells: boolean;
    readonly hasHeadings: boolean;
    readonly emptyReason?: 'no-cells' | 'no-matches';
    readonly currentKey?: string;
    /** Row key of the section (or standalone cell) Run Section will execute. */
    readonly runTargetKey?: string;
    readonly runningHandle?: number;
    readonly failureHandle?: number;
    readonly sectionAction?: EmbeddedOutlineSectionAction;
    readonly inputs: readonly NotebookInputItem[];
}

export interface BuildEmbeddedOutlineInput {
    readonly documentKey: string;
    readonly cells: readonly NavigationCellLike[];
    readonly sessionState?: NavigationSessionStateLike;
    readonly selectedHandle?: number;
    readonly visibleHandle?: number;
    readonly preferSelected?: boolean;
    readonly preferredKey?: string;
    readonly filter?: string;
    readonly showCode?: boolean;
    readonly collapsedKeys?: ReadonlySet<string>;
    readonly inputs?: readonly NotebookInputItem[];
    readonly sectionUnavailableReason?: string;
    readonly runSectionAvailable?: boolean;
}

interface TreeEntry {
    readonly node: OutlineNode;
    readonly children: TreeEntry[];
    readonly depth: number;
    indexLabel?: string;
}

const BADGE_LABELS: Readonly<Record<OutlineBadgeTone, string>> = {
    running: 'Running',
    failed: 'Failed',
    queued: 'Queued'
};

function findDocumentTitleNode(nodes: readonly OutlineNode[]): OutlineNode | undefined {
    if (nodes.length === 0) {
        return undefined;
    }
    const first = nodes[0];
    if (first.kind !== 'heading' || first.level !== 1) {
        return undefined;
    }
    const h1Count = nodes.filter((node) => node.kind === 'heading' && node.level === 1).length;
    return h1Count === 1 ? first : undefined;
}

function buildTree(nodes: readonly OutlineNode[], titleKey: string | undefined): TreeEntry[] {
    const roots: TreeEntry[] = [];
    const stack: TreeEntry[] = [];
    let lastHeading: TreeEntry | undefined;
    for (const node of nodes) {
        if (node.kind === 'heading') {
            if (node.key === titleKey) {
                continue;
            }
            while (stack.length > 0 && stack[stack.length - 1].node.level >= node.level) {
                stack.pop();
            }
            const parent = stack[stack.length - 1];
            const entry: TreeEntry = {
                node,
                children: [],
                depth: parent ? parent.depth + 1 : 0
            };
            if (parent) {
                parent.children.push(entry);
            } else {
                roots.push(entry);
            }
            stack.push(entry);
            lastHeading = entry;
            continue;
        }
        const entry: TreeEntry = {
            node,
            children: [],
            depth: lastHeading ? lastHeading.depth + 1 : 0
        };
        if (lastHeading) {
            lastHeading.children.push(entry);
        } else {
            roots.push(entry);
        }
    }
    return roots;
}

function assignSectionLabels(entries: readonly TreeEntry[]): void {
    let rootOrdinal = 0;
    const visit = (items: readonly TreeEntry[], parentLabel: string | undefined, depth: number): void => {
        let childOrdinal = 0;
        for (const entry of items) {
            if (entry.node.kind !== 'heading') {
                continue;
            }
            let label: string;
            if (depth === 0) {
                rootOrdinal += 1;
                label = String(rootOrdinal).padStart(2, '0');
            } else {
                childOrdinal += 1;
                label = `${parentLabel ?? '00'}.${childOrdinal}`;
            }
            entry.indexLabel = label;
            visit(entry.children, label, depth + 1);
        }
    };
    visit(entries, undefined, 0);
}

function nodeMatchesFilter(node: OutlineNode, normalizedFilter: string): boolean {
    const title = node.title.toLowerCase();
    if (title.includes(normalizedFilter)) {
        return true;
    }
    if (node.tags?.some((tag) => tag.toLowerCase().includes(normalizedFilter))) {
        return true;
    }
    return node.kind === 'cell' && `#${node.cellHandle}`.includes(normalizedFilter);
}

function countMatchingEntries(entries: readonly TreeEntry[], normalizedFilter: string): number {
    let count = 0;
    for (const entry of entries) {
        if (nodeMatchesFilter(entry.node, normalizedFilter)) {
            count += 1;
        }
        count += countMatchingEntries(entry.children, normalizedFilter);
    }
    return count;
}

function filterEntries(entries: readonly TreeEntry[], normalizedFilter: string): TreeEntry[] {
    if (!normalizedFilter) {
        return [...entries];
    }
    const result: TreeEntry[] = [];
    for (const entry of entries) {
        if (nodeMatchesFilter(entry.node, normalizedFilter)) {
            result.push({ ...entry, children: [...entry.children] });
            continue;
        }
        const children = filterEntries(entry.children, normalizedFilter);
        if (children.length > 0) {
            result.push({ ...entry, children });
        }
    }
    return result;
}

function badgeToneForState(state: CellExecutionVisualState): OutlineBadgeTone | undefined {
    if (state === 'running' || state === 'failed' || state === 'queued') {
        return state;
    }
    return undefined;
}

interface SectionBadgeFlags {
    running: boolean;
    failed: boolean;
    queued: boolean;
}

function aggregateHeadingBadges(
    entries: readonly TreeEntry[],
    states: ReadonlyMap<number, OutlineCellState>,
    badges: Map<string, OutlineBadgeTone>
): SectionBadgeFlags {
    const totals: SectionBadgeFlags = { running: false, failed: false, queued: false };
    for (const entry of entries) {
        if (entry.node.kind === 'cell') {
            const state = states.get(entry.node.cellHandle)?.state;
            if (state === 'running') {
                totals.running = true;
            } else if (state === 'failed') {
                totals.failed = true;
            } else if (state === 'queued') {
                totals.queued = true;
            }
            continue;
        }
        const children = aggregateHeadingBadges(entry.children, states, badges);
        if (children.running || children.failed || children.queued) {
            totals.running = totals.running || children.running;
            totals.failed = totals.failed || children.failed;
            totals.queued = totals.queued || children.queued;
        }
        const tone: OutlineBadgeTone | undefined = children.running
            ? 'running'
            : children.failed
              ? 'failed'
              : children.queued
                ? 'queued'
                : undefined;
        if (tone) {
            badges.set(entry.node.key, tone);
        }
    }
    return totals;
}

function flattenRows(
    entries: readonly TreeEntry[],
    options: {
        readonly headingBadges: ReadonlyMap<string, OutlineBadgeTone>;
        readonly states: ReadonlyMap<number, OutlineCellState>;
        readonly codeVisible: boolean;
        readonly filterActive: boolean;
        readonly collapsedKeys: ReadonlySet<string>;
    },
    rows: EmbeddedOutlineRow[]
): void {
    for (const entry of entries) {
        const node = entry.node;
        if (node.kind === 'cell') {
            if (!options.codeVisible) {
                continue;
            }
            const state = options.states.get(node.cellHandle)?.state ?? 'idle';
            const tone = badgeToneForState(state);
            rows.push({
                key: node.key,
                kind: 'cell',
                level: 0,
                depth: entry.depth,
                title: node.title,
                cellHandle: node.cellHandle,
                cellIndex: node.index,
                hasChildren: false,
                collapsed: false,
                state,
                ...(tone ? { badgeTone: tone, badgeLabel: BADGE_LABELS[tone] } : {}),
                isCurrent: false,
                isRunTarget: false,
                matching: options.filterActive
            });
            continue;
        }
        const visibleChildren = entry.children.filter((child) => child.node.kind === 'heading' || options.codeVisible);
        const hasChildren = visibleChildren.length > 0;
        const collapsed = !options.filterActive && hasChildren && options.collapsedKeys.has(node.key);
        const tone = options.headingBadges.get(node.key);
        rows.push({
            key: node.key,
            kind: 'heading',
            level: node.level,
            depth: entry.depth,
            title: node.title,
            cellHandle: node.cellHandle,
            cellIndex: node.index,
            ...(entry.indexLabel ? { indexLabel: entry.indexLabel } : {}),
            hasChildren,
            collapsed,
            state: 'idle',
            ...(tone ? { badgeTone: tone, badgeLabel: BADGE_LABELS[tone] } : {}),
            isCurrent: false,
            isRunTarget: false,
            matching: options.filterActive
        });
        if (!collapsed && hasChildren) {
            flattenRows(visibleChildren, options, rows);
        }
    }
}

function findActiveHeadingKey(outline: OutlineModel, titleKey: string | undefined, cellIndex: number): string | undefined {
    let found: OutlineNode | undefined;
    for (const node of outline.nodes) {
        if (node.kind !== 'heading' || node.key === titleKey) {
            continue;
        }
        if (node.index <= cellIndex) {
            found = node;
        } else {
            break;
        }
    }
    return found?.key;
}

function resolveCurrentKey(input: {
    readonly outline: OutlineModel;
    readonly titleKey?: string;
    readonly cells: readonly NavigationCellLike[];
    readonly rowKeys: ReadonlySet<string>;
    readonly selectedHandle?: number;
    readonly visibleHandle?: number;
    readonly preferSelected: boolean;
    readonly preferredKey?: string;
}): string | undefined {
    const { outline, titleKey, cells, rowKeys, selectedHandle, visibleHandle, preferSelected, preferredKey } = input;
    if (preferredKey && rowKeys.has(preferredKey)) {
        const preferredNode = outline.nodes.find((node) => node.key === preferredKey);
        if (preferredNode && (selectedHandle === undefined || preferredNode.cellHandle === selectedHandle)) {
            return preferredKey;
        }
    }
    const targetHandle = preferSelected ? selectedHandle : (visibleHandle ?? selectedHandle);
    if (targetHandle === undefined) {
        return undefined;
    }
    const cellIndex = cells.findIndex((cell) => cell.handle === targetHandle);
    if (cellIndex < 0) {
        return undefined;
    }
    const headingKey = findActiveHeadingKey(outline, titleKey, cellIndex);
    if (headingKey && rowKeys.has(headingKey)) {
        return headingKey;
    }
    const codeNode = outline.nodes.find((node) => node.kind === 'cell' && node.cellHandle === targetHandle);
    if (codeNode && rowKeys.has(codeNode.key)) {
        return codeNode.key;
    }
    return headingKey && rowKeys.has(headingKey) ? headingKey : undefined;
}

/**
 * Resolve the outline row that Run Section will execute. Section targets use
 * the selected cell/heading's section key; standalone code cells use their
 * code row key. Kept separate from `currentKey`, which may follow passive
 * scroll position, so the UI can distinguish "in view" from "run target".
 */
function resolveRunTargetKey(
    outline: OutlineModel,
    sectionAction: EmbeddedOutlineSectionAction | undefined,
    selectedHandle: number | undefined
): string | undefined {
    if (!sectionAction) {
        return undefined;
    }
    if (sectionAction.headingKey) {
        return sectionAction.headingKey;
    }
    if (sectionAction.scope === 'cell' && selectedHandle !== undefined) {
        const codeNode = outline.nodes.find((node) => node.kind === 'cell' && node.cellHandle === selectedHandle);
        if (codeNode) {
            return codeNode.key;
        }
    }
    return undefined;
}

function buildSectionAction(
    input: BuildEmbeddedOutlineInput,
    documentKey: string,
    outlineCells: ReturnType<typeof toOutlineCells>,
    cells: readonly NavigationCellLike[]
): EmbeddedOutlineSectionAction | undefined {
    if (cells.length === 0) {
        return undefined;
    }
    const resolution = resolveRunSectionHandles(documentKey, outlineCells, input.selectedHandle);
    const handles = [...resolution.handles];
    let scope: EmbeddedOutlineSectionAction['scope'] = resolution.source;
    let label: string;
    if (resolution.source === 'section') {
        label = `Selected section · ${resolution.headingTitle ?? 'Heading'}`;
    } else if (resolution.source === 'cell') {
        label = 'Selected cell';
    } else if (resolution.headingKey) {
        label = `Selected section · ${resolution.headingTitle ?? 'Heading'}`;
    } else {
        scope = 'none';
        label = 'No section selected';
    }
    let disabledReason: string | undefined;
    if (handles.length === 0) {
        disabledReason = resolution.headingKey
            ? 'This section has no code cells to run.'
            : 'Select a code cell or a heading section to run.';
    } else if (input.sectionUnavailableReason) {
        disabledReason = input.sectionUnavailableReason;
    }
    return {
        scope,
        label,
        handles,
        enabled: handles.length > 0 && !disabledReason,
        ...(resolution.headingKey ? { headingKey: resolution.headingKey } : {}),
        ...(resolution.headingTitle ? { headingTitle: resolution.headingTitle } : {}),
        ...(disabledReason ? { disabledReason } : {})
    };
}

/** Revalidate a snapshotted section's handles against the current live cell handles. */
export function revalidateSectionHandles(
    snapshot: readonly number[],
    liveHandles: Iterable<number>
): { readonly ok: true; readonly handles: number[] } | { readonly ok: false; readonly missing: number[] } {
    const live = new Set(liveHandles);
    const missing = snapshot.filter((handle) => !live.has(handle));
    if (missing.length > 0) {
        return { ok: false, missing };
    }
    return { ok: true, handles: [...snapshot] };
}

/** Build the embedded outline view model from live cells and session state. */
export function buildEmbeddedOutlineModel(input: BuildEmbeddedOutlineInput): EmbeddedOutlineModel {
    const documentKey = input.documentKey;
    const cells = input.cells;
    const filterRaw = input.filter ?? '';
    const filter = filterRaw.trim();
    const normalizedFilter = filter.toLowerCase();
    const filterActive = normalizedFilter.length > 0;
    const showCode = input.showCode === true;
    const outlineCells = toOutlineCells(cells);
    const outline = buildNotebookOutline(documentKey, outlineCells);
    const titleNode = findDocumentTitleNode(outline.nodes);
    const titleKey = titleNode?.key;
    const tree = buildTree(outline.nodes, titleKey);
    assignSectionLabels(tree);

    const headingCount = outline.nodes.filter((node) => node.kind === 'heading' && node.key !== titleKey).length;
    const codeCount = outline.nodes.filter((node) => node.kind === 'cell').length;
    const hasHeadings = headingCount > 0;
    const effectiveShowCode = showCode || filterActive || !hasHeadings;
    const states = deriveCellStates(cells, input.sessionState);
    const headingBadges = new Map<string, OutlineBadgeTone>();
    aggregateHeadingBadges(tree, states, headingBadges);
    const matchCount = filterActive ? countMatchingEntries(tree, normalizedFilter) : 0;
    const filteredTree = filterEntries(tree, normalizedFilter);
    const rows: EmbeddedOutlineRow[] = [];
    flattenRows(
        filteredTree,
        {
            headingBadges,
            states,
            codeVisible: effectiveShowCode,
            filterActive,
            collapsedKeys: input.collapsedKeys ?? new Set()
        },
        rows
    );

    let emptyReason: EmbeddedOutlineModel['emptyReason'];
    if (cells.length === 0) {
        emptyReason = 'no-cells';
    } else if (filterActive && matchCount === 0) {
        emptyReason = 'no-matches';
    }

    const rowKeys = new Set(rows.map((row) => row.key));
    const currentKey = resolveCurrentKey({
        outline,
        ...(titleKey ? { titleKey } : {}),
        cells,
        rowKeys,
        ...(input.selectedHandle !== undefined ? { selectedHandle: input.selectedHandle } : {}),
        ...(input.visibleHandle !== undefined ? { visibleHandle: input.visibleHandle } : {}),
        preferSelected: input.preferSelected !== false,
        ...(input.preferredKey ? { preferredKey: input.preferredKey } : {})
    });
    const runningHandle = findCellWithState(cells, states, ['running'], undefined, 'next');
    const failureHandle = findCellWithState(cells, states, ['failed'], undefined, 'next');
    const sectionAction = input.runSectionAvailable === false ? undefined : buildSectionAction(input, documentKey, outlineCells, cells);
    const runTargetKey = resolveRunTargetKey(outline, sectionAction, input.selectedHandle);
    const currentRows = rows.map((row) => ({
        ...row,
        isCurrent: row.key === currentKey,
        isRunTarget: row.key === runTargetKey
    }));

    return {
        documentKey,
        ...(titleNode ? { documentTitle: titleNode.title } : {}),
        rows: currentRows,
        headingCount,
        codeCount,
        matchCount,
        filter,
        filterActive,
        showCode,
        effectiveShowCode,
        hasCells: cells.length > 0,
        hasHeadings,
        ...(emptyReason ? { emptyReason } : {}),
        ...(currentKey ? { currentKey } : {}),
        ...(runTargetKey ? { runTargetKey } : {}),
        ...(runningHandle !== undefined ? { runningHandle } : {}),
        ...(failureHandle !== undefined ? { failureHandle } : {}),
        ...(sectionAction ? { sectionAction } : {}),
        inputs: input.inputs ?? []
    };
}

/** Existing filter/count announcement wording, kept for live-region parity. */
export function outlineAnnouncement(model: Pick<EmbeddedOutlineModel, 'filter' | 'matchCount' | 'headingCount' | 'codeCount'>): string {
    const filter = model.filter.trim();
    if (filter.length > 0) {
        return `${model.matchCount} ${model.matchCount === 1 ? 'match' : 'matches'} for "${filter}"`;
    }
    return `${model.headingCount} heading${model.headingCount === 1 ? '' : 's'}, ${model.codeCount} code cell${model.codeCount === 1 ? '' : 's'}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedDisplayString(value: unknown, maxLength = MAX_FIELD_LENGTH): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    if (CONTROL_CHAR_PATTERN.test(value)) {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return undefined;
    }
    return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

/** Accept only normalized, workspace-relative artifact paths for display/copy. */
export function sanitizeRelativeArtifactPath(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    if (CONTROL_CHAR_PATTERN.test(value)) {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > MAX_PATH_LENGTH) {
        return undefined;
    }
    if (ABSOLUTE_PATH_PATTERN.test(trimmed) || URI_SCHEME_PATTERN.test(trimmed) || trimmed.includes('\0')) {
        return undefined;
    }
    const normalized = trimmed.replace(/\\/g, '/');
    const segments = normalized.split('/');
    if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
        return undefined;
    }
    if (segments.some((segment) => segment.length > 200)) {
        return undefined;
    }
    return segments.join('/');
}

function metadataHost(metadata: unknown): Record<string, unknown> | undefined {
    if (!isPlainObject(metadata)) {
        return undefined;
    }
    // The Theia vscode.ipynb serializer keeps the raw nbformat wrapper in metadata.
    if (typeof metadata.nbformat === 'number' && isPlainObject(metadata.metadata)) {
        return metadata.metadata;
    }
    return metadata;
}

/**
 * Read optional, reviewed recipe provenance from the namespaced metadata and
 * expose a bounded read-only input list. Unknown schemas and unsafe paths are
 * ignored; nothing here authorizes opening or executing anything.
 */
export function parseNotebookInputsMetadata(metadata: unknown): NotebookInputItem[] {
    const host = metadataHost(metadata);
    if (!host) {
        return [];
    }
    const namespace = host[NUKE_NOTEBOOK_METADATA_NAMESPACE];
    if (!isPlainObject(namespace)) {
        return [];
    }
    if (namespace.version !== undefined && namespace.version !== SUPPORTED_PROVENANCE_VERSION) {
        return [];
    }
    const rawProvenance = namespace.provenance;
    if (!isPlainObject(rawProvenance)) {
        return [];
    }
    if (Array.isArray(rawProvenance.inputs)) {
        // Provenance describes one reviewed artifact; legacy arrays are not accepted.
        return [];
    }
    const provenance = sanitizeOptionalProvenance(rawProvenance);
    if (!provenance) {
        return [];
    }
    if (provenance.schemaVersion !== SUPPORTED_PROVENANCE_VERSION) {
        return [];
    }
    const recipeId = boundedDisplayString(provenance.recipeId, 200);
    if (!recipeId) {
        return [];
    }
    const recipeVersion = boundedDisplayString(provenance.recipeVersion, 80);
    const title = boundedDisplayString(provenance.title);
    const origin = boundedDisplayString(provenance.origin);
    const kind = boundedDisplayString(provenance.artifactKind, 120);
    const rawPath = provenance.artifactPath;
    const path = rawPath === undefined ? undefined : sanitizeRelativeArtifactPath(rawPath);
    if (!path && !title && !origin && !kind) {
        return [];
    }
    const basename = path ? (path.split('/').pop() ?? path) : undefined;
    const name = basename ?? title ?? origin ?? 'Notebook input';
    const items: NotebookInputItem[] = [];
    items.push({
        id: `${recipeId}:${path ?? title ?? origin ?? kind}`,
        name,
        ...(path ? { path } : {}),
        ...(kind ? { kind } : {}),
        ...(origin ? { origin } : {}),
        ...(title ? { title } : {}),
        recipeId,
        ...(recipeVersion ? { recipeVersion } : {})
    });
    return items.slice(0, MAX_INPUT_ITEMS);
}
