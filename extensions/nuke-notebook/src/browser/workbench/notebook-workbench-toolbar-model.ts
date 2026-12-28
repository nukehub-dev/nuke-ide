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
 * Pure policy and presentation model for the Nuke Notebook Workbench main
 * toolbar.
 *
 * This module intentionally has no React or Theia imports so width policy,
 * stock menu retention, kernel/status presentation, menu separators, disabled
 * reasons and roving focus helpers stay testable in the Node vitest
 * environment. The React toolbar supplies live Theia services through the
 * structural interfaces below.
 *
 * @module nuke-notebook/browser/workbench
 */

import { restartDisabledReason } from '../ux/notebook-restart';
/** Command ids for the stock Theia notebook toolbar commands. */
export interface StockToolbarCommandIds {
    readonly selectKernel: string;
    readonly addCodeCell: string;
    readonly addMarkdownCell: string;
    readonly executeNotebook: string;
    readonly clearAllOutputs: string;
}

/** Command ids registered by the native notebook extension. */
export interface NukeToolbarCommandIds {
    readonly outline: string;
    readonly inspect: string;
    readonly runSection: string;
    readonly results: string;
    readonly restart: string;
    readonly shutdown: string;
    readonly interrupt: string;
}

/** User-visible labels used by the toolbar. */
export interface WorkbenchToolbarLabels {
    readonly toolbar: string;
    readonly outline: string;
    readonly outlineTooltip: string;
    readonly inspect: string;
    readonly inspectTooltip: string;
    readonly code: string;
    readonly codeTooltip: string;
    readonly codeAccessible: string;
    readonly markdown: string;
    readonly markdownTooltip: string;
    readonly markdownAccessible: string;
    readonly add: string;
    readonly runAll: string;
    readonly runSection: string;
    readonly runSectionTooltip: string;
    readonly interrupt: string;
    readonly interruptTooltip: string;
    readonly more: string;
    readonly actions: string;
    readonly selectKernel: string;
    readonly results: string;
    readonly resultsTooltip: string;
    readonly clearAllOutputs: string;
    readonly restart: string;
    readonly shutdown: string;
}

/** Codicon class strings used by toolbar actions. */
export interface WorkbenchToolbarIcons {
    readonly outline: string;
    readonly inspect: string;
    readonly runAll: string;
    readonly runSection: string;
    readonly results: string;
    readonly restart: string;
    readonly shutdown: string;
    readonly interrupt: string;
    readonly selectKernel: string;
    readonly add: string;
    readonly more: string;
    readonly actions: string;
    readonly chevronDown: string;
}

/** Live ids, labels and icons supplied by the Theia-facing toolbar host. */
export interface WorkbenchToolbarConfig {
    readonly stock: StockToolbarCommandIds;
    readonly nuke: NukeToolbarCommandIds;
    readonly labels: WorkbenchToolbarLabels;
    readonly icons: WorkbenchToolbarIcons;
}

/** Minimal command metadata shape read from the Theia command registry. */
export interface ToolbarCommandInfo {
    readonly id?: string;
    readonly label?: string;
    readonly iconClass?: string;
}

/** Minimal command registry shape used by the pure adapter. */
export interface ToolbarCommandLookup {
    getCommand(id: string): ToolbarCommandInfo | undefined;
    isEnabled?(id: string, ...args: unknown[]): boolean;
    isVisible?(id: string, ...args: unknown[]): boolean;
    isToggled?(id: string, ...args: unknown[]): boolean;
}

/** Minimal context expression matcher shape (Theia's ContextKeyService fits). */
export interface ToolbarContextMatcher {
    match(expression: string, context?: unknown): boolean;
}

/** Structural Theia menu node used for traversal without importing Theia. */
export interface ToolbarMenuNodeLike {
    readonly id: string;
    readonly when?: string;
    readonly label?: string;
    readonly icon?: string;
    readonly commandId?: string;
    readonly children?: readonly ToolbarMenuNodeLike[];
    isVisible?(effectiveMenuPath: string[], contextMatcher: ToolbarContextMatcher, context: unknown, ...args: unknown[]): boolean;
    isEnabled?(effectiveMenuPath: string[], ...args: unknown[]): boolean;
    isToggled?(effectiveMenuPath: string[], ...args: unknown[]): boolean;
    run?(effectiveMenuPath: string[], ...args: unknown[]): Promise<void>;
}

export type ToolbarActionCategory =
    | 'add-code'
    | 'add-markdown'
    | 'run-all'
    | 'run-section'
    | 'clear-outputs'
    | 'interrupt'
    | 'restart'
    | 'shutdown'
    | 'outline'
    | 'inspect'
    | 'results'
    | 'select-kernel'
    | 'unknown';

export type ToolbarInvocation =
    | {
          readonly kind: 'menu';
          readonly node: ToolbarMenuNodeLike;
          readonly menuPath: readonly string[];
          readonly uri: unknown;
      }
    | {
          readonly kind: 'command';
          readonly commandId: string;
          readonly args: readonly unknown[];
      }
    | {
          readonly kind: 'pane';
          readonly pane: 'outline' | 'inspector';
      };

/** Typed, presentation-independent action descriptor. */
export interface ToolbarActionDescriptor {
    /** Stable key across refreshes; used by roving focus and re-validation. */
    readonly key: string;
    readonly commandId: string;
    readonly label: string;
    readonly accessibleName?: string;
    readonly tooltip: string;
    readonly description?: string;
    readonly icon?: string;
    readonly category: ToolbarActionCategory;
    readonly groupId: string;
    readonly order: number;
    readonly enabled: boolean;
    readonly disabledReason?: string;
    readonly visible: boolean;
    readonly when?: string;
    readonly checked?: boolean;
    readonly invocation: ToolbarInvocation;
}

/** One ordered menu group; empty groups are filtered before rendering. */
export interface ToolbarMenuGroup {
    readonly id: string;
    readonly actions: readonly ToolbarActionDescriptor[];
}

export type ToolbarMenuEntry =
    | {
          readonly kind: 'separator';
          readonly key: string;
          readonly groupId: string;
      }
    | {
          readonly kind: 'item';
          readonly key: string;
          readonly groupId: string;
          readonly action: ToolbarActionDescriptor;
          readonly actionIndex: number;
      };

/** Drop groups that have no actions. */
export function nonEmptyMenuGroups(groups: readonly ToolbarMenuGroup[]): ToolbarMenuGroup[] {
    return groups.filter((group) => group.actions.length > 0);
}

/**
 * Flatten menu groups into item rows and separators. A separator appears only
 * between two non-empty groups, never at the start, end or between empty ones.
 */
export function buildMenuEntries(groups: readonly ToolbarMenuGroup[]): ToolbarMenuEntry[] {
    const nonEmpty = nonEmptyMenuGroups(groups);
    const entries: ToolbarMenuEntry[] = [];
    let actionIndex = 0;
    nonEmpty.forEach((group, groupIndex) => {
        if (groupIndex > 0) {
            entries.push({ kind: 'separator', key: `separator:${group.id}:${groupIndex}`, groupId: group.id });
        }
        for (const action of group.actions) {
            entries.push({ kind: 'item', key: `item:${action.key}`, groupId: group.id, action, actionIndex: actionIndex++ });
        }
    });
    return entries;
}

/** All actions in menu order (separators omitted). */
export function collectMenuActions(groups: readonly ToolbarMenuGroup[]): ToolbarActionDescriptor[] {
    const actions: ToolbarActionDescriptor[] = [];
    for (const entry of buildMenuEntries(groups)) {
        if (entry.kind === 'item') {
            actions.push(entry.action);
        }
    }
    return actions;
}

// -----------------------------------------------------------------------------
// Menu state and keyboard helpers
// -----------------------------------------------------------------------------

export interface ToolbarMenuState {
    readonly open: boolean;
    /** Index among menu actions (separators excluded); -1 when closed. */
    readonly activeIndex: number;
}

export const CLOSED_TOOLBAR_MENU: ToolbarMenuState = { open: false, activeIndex: -1 };

export type ToolbarMenuFocus = 'none' | 'item' | 'trigger';

export interface ToolbarMenuTransition {
    readonly state: ToolbarMenuState;
    readonly focus: ToolbarMenuFocus;
}

export function openToolbarMenu(actionCount: number, edge: 'first' | 'last' = 'first'): ToolbarMenuTransition {
    if (actionCount <= 0) {
        return { state: CLOSED_TOOLBAR_MENU, focus: 'none' };
    }
    return {
        state: { open: true, activeIndex: edge === 'last' ? actionCount - 1 : 0 },
        focus: 'item'
    };
}

export function closeToolbarMenu(): ToolbarMenuTransition {
    return { state: CLOSED_TOOLBAR_MENU, focus: 'trigger' };
}

export function handleToolbarMenuKey(state: ToolbarMenuState, key: string, actionCount: number): ToolbarMenuTransition | undefined {
    if (!state.open) {
        return undefined;
    }
    if (actionCount <= 0) {
        return key === 'Escape' ? closeToolbarMenu() : undefined;
    }
    switch (key) {
        case 'Escape':
            return closeToolbarMenu();
        case 'ArrowDown': {
            const current = state.activeIndex >= 0 ? state.activeIndex : 0;
            return { state: { open: true, activeIndex: (current + 1) % actionCount }, focus: 'item' };
        }
        case 'ArrowUp': {
            const current = state.activeIndex >= 0 ? state.activeIndex : 0;
            return { state: { open: true, activeIndex: (current - 1 + actionCount) % actionCount }, focus: 'item' };
        }
        case 'Home':
            return { state: { open: true, activeIndex: 0 }, focus: 'item' };
        case 'End':
            return { state: { open: true, activeIndex: actionCount - 1 }, focus: 'item' };
        default:
            return undefined;
    }
}

// -----------------------------------------------------------------------------
// Roving focus helpers
// -----------------------------------------------------------------------------

export type ToolbarRovingKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End';

/** Resolve the single toolbar tab stop, defaulting to the first control. */
export function resolveActiveToolbarKey(activeKey: string | undefined, visibleKeys: readonly string[]): string | undefined {
    if (visibleKeys.length === 0) {
        return undefined;
    }
    if (activeKey && visibleKeys.includes(activeKey)) {
        return activeKey;
    }
    return visibleKeys[0];
}

/** Roving tabIndex for one toolbar control. */
export function resolveRovingTabIndex(activeKey: string | undefined, visibleKeys: readonly string[], key: string): 0 | -1 {
    return resolveActiveToolbarKey(activeKey, visibleKeys) === key ? 0 : -1;
}

/** Move the roving focus with Left/Right wrapping and Home/End edges. */
export function moveRovingFocusKey(
    visibleKeys: readonly string[],
    activeKey: string | undefined,
    key: ToolbarRovingKey
): string | undefined {
    if (visibleKeys.length === 0) {
        return undefined;
    }
    const active = resolveActiveToolbarKey(activeKey, visibleKeys);
    const currentIndex = active ? visibleKeys.indexOf(active) : 0;
    switch (key) {
        case 'Home':
            return visibleKeys[0];
        case 'End':
            return visibleKeys[visibleKeys.length - 1];
        case 'ArrowLeft': {
            const next = currentIndex <= 0 ? visibleKeys.length - 1 : currentIndex - 1;
            return visibleKeys[next];
        }
        case 'ArrowRight': {
            const next = currentIndex < 0 || currentIndex >= visibleKeys.length - 1 ? 0 : currentIndex + 1;
            return visibleKeys[next];
        }
        default:
            return active;
    }
}

/**
 * Choose the next roving key when the previously active control disappears
 * (for example because it moved into a menu). Prefer the menu trigger that
 * now hosts the action, then any preferred fallback, then the first control.
 */
export function resolveRovingRecoveryKey(
    previousKey: string | undefined,
    visibleKeys: readonly string[],
    preferredKey?: string
): string | undefined {
    if (previousKey && visibleKeys.includes(previousKey)) {
        return previousKey;
    }
    if (preferredKey && visibleKeys.includes(preferredKey)) {
        return preferredKey;
    }
    return visibleKeys[0];
}

// -----------------------------------------------------------------------------
// Width policy
// -----------------------------------------------------------------------------

export const WORKBENCH_TOOLBAR_WIDTHS = {
    wide: 900,
    medium: 760,
    compact: 480,
    narrow: 320,
    iconic: 240
} as const;

export type ToolbarWidthTier = 'wide' | 'medium' | 'compact' | 'narrow' | 'iconic' | 'minimal';

export interface ToolbarOverflowAssignment {
    readonly outline: boolean;
    readonly inspect: boolean;
    readonly results: boolean;
    readonly runSection: boolean;
    readonly insertion: boolean;
}

export interface ToolbarLayout {
    readonly tier: ToolbarWidthTier;
    readonly singleActionsMenu: boolean;
    readonly showOutline: boolean;
    readonly showInspect: boolean;
    readonly showInsertionButtons: boolean;
    readonly showAddMenu: boolean;
    readonly showRun: boolean;
    readonly runDisplay: 'label' | 'icon';
    readonly showRunSection: boolean;
    readonly runSectionDisplay: 'label' | 'icon';
    readonly showKernel: boolean;
    readonly kernelDisplay: 'named' | 'compact' | 'abbreviated' | 'icon';
    readonly showMore: boolean;
    readonly moreDisplay: 'label' | 'icon';
    readonly overflow: ToolbarOverflowAssignment;
    readonly allowWrap: boolean;
}

/** Map a measured container width to a responsive tier. Unknown width starts wide. */
export function resolveToolbarWidthTier(width: number | undefined): ToolbarWidthTier {
    if (width === undefined || !Number.isFinite(width)) {
        return 'wide';
    }
    if (width >= WORKBENCH_TOOLBAR_WIDTHS.wide) {
        return 'wide';
    }
    if (width >= WORKBENCH_TOOLBAR_WIDTHS.medium) {
        return 'medium';
    }
    if (width >= WORKBENCH_TOOLBAR_WIDTHS.compact) {
        return 'compact';
    }
    if (width >= WORKBENCH_TOOLBAR_WIDTHS.narrow) {
        return 'narrow';
    }
    if (width >= WORKBENCH_TOOLBAR_WIDTHS.iconic) {
        return 'iconic';
    }
    return 'minimal';
}

/**
 * Responsive toolbar policy driven by the measured toolbar container width.
 * Width decides placement and presentation only; availability of an action is
 * decided later from live menu/command state.
 */
export function resolveToolbarLayout(width: number | undefined): ToolbarLayout {
    const tier = resolveToolbarWidthTier(width);
    switch (tier) {
        case 'wide':
            return {
                tier,
                singleActionsMenu: false,
                showOutline: true,
                showInspect: true,
                showInsertionButtons: true,
                showAddMenu: false,
                showRun: true,
                runDisplay: 'label',
                showRunSection: true,
                runSectionDisplay: 'label',
                showKernel: true,
                kernelDisplay: 'named',
                showMore: true,
                moreDisplay: 'label',
                overflow: { outline: false, inspect: false, results: false, runSection: false, insertion: false },
                allowWrap: false
            };
        case 'medium':
            return {
                tier,
                singleActionsMenu: false,
                showOutline: true,
                showInspect: true,
                showInsertionButtons: false,
                showAddMenu: true,
                showRun: true,
                runDisplay: 'label',
                showRunSection: true,
                runSectionDisplay: 'icon',
                showKernel: true,
                kernelDisplay: 'compact',
                showMore: true,
                moreDisplay: 'icon',
                overflow: { outline: false, inspect: false, results: false, runSection: false, insertion: false },
                allowWrap: false
            };
        case 'compact':
            return {
                tier,
                singleActionsMenu: false,
                showOutline: false,
                showInspect: false,
                showInsertionButtons: false,
                showAddMenu: false,
                showRun: true,
                runDisplay: 'label',
                showRunSection: false,
                runSectionDisplay: 'icon',
                showKernel: true,
                kernelDisplay: 'abbreviated',
                showMore: true,
                moreDisplay: 'label',
                overflow: { outline: true, inspect: true, results: true, runSection: true, insertion: true },
                allowWrap: false
            };
        case 'narrow':
            return {
                tier,
                singleActionsMenu: false,
                showOutline: false,
                showInspect: false,
                showInsertionButtons: false,
                showAddMenu: false,
                showRun: true,
                runDisplay: 'label',
                showRunSection: false,
                runSectionDisplay: 'icon',
                showKernel: true,
                kernelDisplay: 'abbreviated',
                showMore: true,
                moreDisplay: 'label',
                overflow: { outline: true, inspect: true, results: true, runSection: true, insertion: true },
                allowWrap: false
            };
        case 'iconic':
            return {
                tier,
                singleActionsMenu: false,
                showOutline: false,
                showInspect: false,
                showInsertionButtons: false,
                showAddMenu: false,
                showRun: true,
                runDisplay: 'icon',
                showRunSection: false,
                runSectionDisplay: 'icon',
                showKernel: true,
                kernelDisplay: 'icon',
                showMore: true,
                moreDisplay: 'icon',
                overflow: { outline: true, inspect: true, results: true, runSection: true, insertion: true },
                allowWrap: false
            };
        default:
            return {
                tier: 'minimal',
                singleActionsMenu: true,
                showOutline: false,
                showInspect: false,
                showInsertionButtons: false,
                showAddMenu: false,
                showRun: false,
                runDisplay: 'icon',
                showRunSection: false,
                runSectionDisplay: 'icon',
                showKernel: false,
                kernelDisplay: 'icon',
                showMore: false,
                moreDisplay: 'label',
                overflow: { outline: true, inspect: true, results: true, runSection: true, insertion: true },
                allowWrap: false
            };
    }
}

// -----------------------------------------------------------------------------
// Kernel and session presentation
// -----------------------------------------------------------------------------

export type KernelStatus =
    'none' | 'ready' | 'starting' | 'queued' | 'running' | 'failed' | 'disconnected' | 'interrupting' | 'restarting' | 'shuttingDown';

export interface KernelTargetLike {
    readonly displayName?: string;
    readonly displayPath?: string;
    readonly pythonVersion?: string;
    readonly id?: string;
}

export interface KernelSessionStateLike {
    readonly targetConfirmed?: boolean;
    readonly notebookUri?: string;
    readonly status?: string;
    readonly target?: KernelTargetLike;
    readonly session?: unknown;
    readonly activeCellHandles?: readonly number[];
    readonly queuedCellHandles?: readonly number[];
    readonly error?: unknown;
}

export interface SelectedKernelLike {
    readonly label?: string;
    readonly description?: string;
    readonly detail?: string;
    readonly connectionState?: unknown;
}

export interface KernelPresentationInput {
    readonly selectedKernel?: SelectedKernelLike;
    readonly sessionState?: KernelSessionStateLike;
    readonly executionRunning?: boolean;
    readonly selectKernelLabel?: string;
}

export interface KernelPresentation {
    readonly selected: boolean;
    readonly label: string;
    readonly status: KernelStatus;
    readonly statusText: string;
    readonly showStatusText: boolean;
    readonly running: boolean;
    readonly tooltip: string;
    readonly accessibleName: string;
    readonly fullIdentity: string;
}

const KERNEL_STATUS_TEXT: Readonly<Record<KernelStatus, string>> = {
    none: '',
    ready: 'Ready',
    starting: 'Starting',
    queued: 'Queued',
    running: 'Running',
    failed: 'Failed',
    disconnected: 'Disconnected',
    interrupting: 'Interrupting',
    restarting: 'Restarting',
    shuttingDown: 'Shutting down'
};

function trimmed(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const normalized = value.replace(/\s+/g, ' ').trim();
    return normalized.length > 0 ? normalized : undefined;
}

function boundText(value: string, limit: number): string {
    if (value.length <= limit) {
        return value;
    }
    return `${value.slice(0, Math.max(0, limit - 3))}...`;
}

function normalizedSessionStatus(status: string | undefined): string {
    return (status ?? '').trim().toLowerCase();
}

function formatPythonVersion(raw: unknown): string | undefined {
    const value = trimmed(raw);
    if (!value) {
        return undefined;
    }
    const withoutPrefix = value.replace(/^python\s*/i, '');
    const match = /^(\d+\.\d+)/.exec(withoutPrefix);
    const version = match ? match[1] : withoutPrefix;
    return version ? `Python ${version}` : undefined;
}

function isDisconnectedConnectionState(connectionState: unknown): boolean {
    if (typeof connectionState === 'string') {
        return connectionState.trim().toLowerCase() === 'disconnected';
    }
    // Theia's ProxyKernelState.Disconnected === 1.
    return typeof connectionState === 'number' && connectionState === 1;
}

/**
 * Build an honest kernel/session presentation. Only a real selected kernel
 * supplies the kernel label; a suggested kernel is never treated as connected.
 */
export function buildKernelPresentation(input: KernelPresentationInput): KernelPresentation {
    const selectKernelLabel = trimmed(input.selectKernelLabel) ?? 'Select Kernel';
    const selectedKernel = input.selectedKernel;
    const selected = !!selectedKernel;
    const selectedLabel = selected ? (trimmed(selectedKernel?.label) ?? 'Kernel') : selectKernelLabel;
    const sessionState = input.sessionState;
    const rawStatus = normalizedSessionStatus(sessionState?.status);
    const activeHandles = sessionState?.activeCellHandles?.length ?? 0;
    const queuedHandles = sessionState?.queuedCellHandles?.length ?? 0;
    const executionRunning = input.executionRunning === true;
    const disconnected = rawStatus === 'disconnected' || isDisconnectedConnectionState(selectedKernel?.connectionState);

    let status: KernelStatus;
    if (rawStatus === 'failed') {
        status = 'failed';
    } else if (disconnected) {
        status = 'disconnected';
    } else if (rawStatus === 'starting') {
        status = 'starting';
    } else if (rawStatus === 'restarting') {
        status = 'restarting';
    } else if (rawStatus === 'shuttingdown' || rawStatus === 'shutting_down' || rawStatus === 'stopping') {
        status = 'shuttingDown';
    } else if (rawStatus === 'interrupting') {
        status = 'interrupting';
    } else if (rawStatus === 'busy' || rawStatus === 'running' || activeHandles > 0 || executionRunning) {
        status = 'running';
    } else if (rawStatus === 'queued' || queuedHandles > 0) {
        status = 'queued';
    } else if (rawStatus === 'ready') {
        status = 'ready';
    } else {
        const bound = selected || !!sessionState?.target || !!sessionState?.session;
        status = bound ? 'ready' : 'none';
    }

    const statusText = KERNEL_STATUS_TEXT[status];
    const showStatusText = status !== 'none' && status !== 'ready';
    const running =
        status !== 'failed' &&
        status !== 'disconnected' &&
        (status === 'running' || status === 'interrupting' || executionRunning || activeHandles > 0 || rawStatus === 'busy');

    const target = sessionState?.target;
    const targetName = trimmed(target?.displayName);
    const targetPath = trimmed(target?.displayPath);
    const rawPythonVersion = trimmed(target?.pythonVersion);
    const pythonVersion = formatPythonVersion(rawPythonVersion);
    const shortTarget = targetName ?? selectedLabel;
    const versionSuffix = pythonVersion && !/\bpython\s+\d/i.test(shortTarget) ? ` · ${pythonVersion}` : '';
    const label = selected ? boundText(`${shortTarget}${versionSuffix}`, 56) : selectKernelLabel;

    const identityParts: string[] = [];
    if (selected) {
        identityParts.push(selectedLabel);
        const description = trimmed(selectedKernel?.description);
        if (description && description !== selectedLabel) {
            identityParts.push(description);
        }
        const detail = trimmed(selectedKernel?.detail);
        if (detail && detail !== selectedLabel && detail !== description) {
            identityParts.push(detail);
        }
    } else {
        identityParts.push(selectKernelLabel);
    }
    if (target) {
        if (targetName && !identityParts.includes(targetName)) {
            identityParts.push(targetName);
        }
        if (rawPythonVersion) {
            const versionPart = pythonVersion ?? `Python ${rawPythonVersion}`;
            if (!identityParts.some((part) => part.includes(versionPart))) {
                identityParts.push(versionPart);
            }
        }
        if (targetPath && !identityParts.some((part) => part.includes(targetPath))) {
            identityParts.push(targetPath);
        }
    }
    const fullIdentity = boundText(identityParts.join(' · '), 260);
    const tooltip = statusText ? boundText(`${fullIdentity} · ${statusText}`, 300) : fullIdentity;
    const accessibleName = statusText && status !== 'none' ? `${label}, ${statusText}` : label;

    return {
        selected,
        label,
        status,
        statusText,
        showStatusText,
        running,
        tooltip,
        accessibleName,
        fullIdentity
    };
}

// -----------------------------------------------------------------------------
// Action adapter and view model
// -----------------------------------------------------------------------------

export interface WorkbenchToolbarBuildInput {
    readonly config: WorkbenchToolbarConfig;
    readonly menuPath: readonly string[];
    readonly menuChildren: readonly ToolbarMenuNodeLike[];
    readonly contextMatcher: ToolbarContextMatcher;
    readonly editorNode: unknown;
    readonly notebookUri: unknown;
    readonly selectKernelModel: unknown;
    readonly commandRegistry: ToolbarCommandLookup;
    readonly nativeExecutionEnabled?: boolean;
    readonly readOnly?: boolean;
    readonly selectedKernel?: SelectedKernelLike;
    readonly sessionState?: KernelSessionStateLike;
    readonly executionRunning?: boolean;
    readonly outlineVisible?: boolean;
    readonly inspectorVisible?: boolean;
    readonly width?: number;
}

export interface ToolbarActionControl {
    readonly type: 'action';
    readonly key: string;
    readonly group: string;
    readonly display: 'label' | 'icon';
    readonly variant: 'default' | 'primary';
    readonly action: ToolbarActionDescriptor;
}

export interface ToolbarMenuControl {
    readonly type: 'menu';
    readonly key: string;
    readonly group: string;
    readonly display: 'label' | 'icon';
    readonly label: string;
    readonly icon: string;
    readonly tooltip: string;
    readonly menuKind: 'add' | 'more' | 'actions';
    readonly groups: readonly ToolbarMenuGroup[];
}

export interface ToolbarKernelControl {
    readonly type: 'kernel';
    readonly key: string;
    readonly group: string;
    readonly display: 'named' | 'compact' | 'abbreviated' | 'icon';
    readonly presentation: KernelPresentation;
    readonly action: ToolbarActionDescriptor;
}

export type ToolbarControlDescriptor = ToolbarActionControl | ToolbarMenuControl | ToolbarKernelControl;

export interface WorkbenchToolbarViewModel {
    readonly layout: ToolbarLayout;
    readonly controls: readonly ToolbarControlDescriptor[];
    readonly kernel: KernelPresentation;
    readonly addMenuGroups: readonly ToolbarMenuGroup[];
    readonly moreGroups: readonly ToolbarMenuGroup[];
    readonly singleActionsGroups: readonly ToolbarMenuGroup[];
    readonly overflowActionKeys: readonly string[];
}

interface CollectedStockActions {
    readonly all: readonly ToolbarActionDescriptor[];
    readonly insertion: readonly ToolbarActionDescriptor[];
    readonly primaryRunAll?: ToolbarActionDescriptor;
    /** All visible stock actions grouped by their original menu group. */
    readonly allGroups: readonly ToolbarMenuGroup[];
}

function classifyStockCommand(commandId: string, config: WorkbenchToolbarConfig): ToolbarActionCategory {
    if (commandId === config.stock.addCodeCell) {
        return 'add-code';
    }
    if (commandId === config.stock.addMarkdownCell) {
        return 'add-markdown';
    }
    if (commandId === config.stock.executeNotebook) {
        return 'run-all';
    }
    if (commandId === config.stock.clearAllOutputs) {
        return 'clear-outputs';
    }
    return 'unknown';
}

function defaultStockLabel(category: ToolbarActionCategory, config: WorkbenchToolbarConfig): string | undefined {
    switch (category) {
        case 'add-code':
            return config.labels.code;
        case 'add-markdown':
            return config.labels.markdown;
        case 'run-all':
            return config.labels.runAll;
        case 'clear-outputs':
            return config.labels.clearAllOutputs;
        default:
            return undefined;
    }
}

function orderInsertionActions(actions: readonly ToolbarActionDescriptor[]): ToolbarActionDescriptor[] {
    const priority = (action: ToolbarActionDescriptor): number => {
        if (action.category === 'add-markdown') {
            return 0;
        }
        if (action.category === 'add-code') {
            return 1;
        }
        return 2;
    };
    return actions
        .map((action, index) => ({ action, index }))
        .sort((left, right) => priority(left.action) - priority(right.action) || left.index - right.index)
        .map((entry) => entry.action);
}

function stockDisabledReason(readOnly: boolean): string {
    return readOnly ? 'This notebook is read-only.' : 'This action is unavailable for the current notebook.';
}

function commandDisabledReason(readOnly: boolean): string {
    return readOnly ? 'This notebook is read-only.' : 'This action is unavailable in the current notebook context.';
}

function evaluateNodeVisibility(
    node: ToolbarMenuNodeLike,
    path: string[],
    contextMatcher: ToolbarContextMatcher,
    editorNode: unknown
): boolean {
    if (typeof node.isVisible !== 'function') {
        return true;
    }
    try {
        return node.isVisible(path, contextMatcher, editorNode) === true;
    } catch {
        return false;
    }
}

function evaluateNodeEnabled(
    node: ToolbarMenuNodeLike,
    path: string[],
    editorNode: unknown,
    commandRegistry: ToolbarCommandLookup,
    commandId: string
): boolean {
    try {
        if (typeof node.isEnabled === 'function') {
            return node.isEnabled(path, editorNode) !== false;
        }
        if (typeof commandRegistry.isEnabled === 'function') {
            return commandRegistry.isEnabled(commandId, editorNode) !== false;
        }
        return true;
    } catch {
        return false;
    }
}

function evaluateNodeToggled(node: ToolbarMenuNodeLike, path: string[], editorNode: unknown): boolean {
    if (typeof node.isToggled !== 'function') {
        return false;
    }
    try {
        return node.isToggled(path, editorNode) === true;
    } catch {
        return false;
    }
}

function evaluateCommandEnabled(commandRegistry: ToolbarCommandLookup, commandId: string, args: readonly unknown[]): boolean {
    if (typeof commandRegistry.isEnabled !== 'function') {
        return true;
    }
    try {
        return commandRegistry.isEnabled(commandId, ...args) !== false;
    } catch {
        return false;
    }
}

function collectStockActions(input: WorkbenchToolbarBuildInput): CollectedStockActions {
    const { config, menuPath, commandRegistry, contextMatcher, editorNode, notebookUri, readOnly } = input;
    const actions: ToolbarActionDescriptor[] = [];
    const groupOrder: string[] = [];
    const groupActions = new Map<string, ToolbarActionDescriptor[]>();
    let order = 0;

    const addGroupAction = (groupId: string, action: ToolbarActionDescriptor): void => {
        let list = groupActions.get(groupId);
        if (!list) {
            list = [];
            groupActions.set(groupId, list);
            groupOrder.push(groupId);
        }
        list.push(action);
    };

    const walk = (nodes: readonly ToolbarMenuNodeLike[], parentPath: string[], currentGroupId: string | undefined): void => {
        for (const node of nodes) {
            if (!node || typeof node !== 'object' || typeof node.id !== 'string' || node.id.length === 0) {
                continue;
            }
            const path = [...parentPath, node.id];
            if (Array.isArray(node.children)) {
                if (!evaluateNodeVisibility(node, path, contextMatcher, editorNode)) {
                    continue;
                }
                const relative = path.slice(menuPath.length).join('/') || 'group';
                walk(node.children, path, `stock:${relative}`);
                continue;
            }
            if (!evaluateNodeVisibility(node, path, contextMatcher, editorNode)) {
                continue;
            }
            const commandId = trimmed(node.commandId) ?? node.id;
            const groupId = currentGroupId ?? 'stock:top-level';
            const category = classifyStockCommand(commandId, config);
            const command = commandRegistry.getCommand(commandId);
            const baseLabel = trimmed(node.label) ?? trimmed(command?.label) ?? defaultStockLabel(category, config) ?? commandId;
            const label = category === 'add-code' ? config.labels.code : category === 'add-markdown' ? config.labels.markdown : baseLabel;
            const accessibleName =
                category === 'add-code'
                    ? config.labels.codeAccessible
                    : category === 'add-markdown'
                      ? config.labels.markdownAccessible
                      : undefined;
            const tooltip =
                category === 'add-code' ? config.labels.codeTooltip : category === 'add-markdown' ? config.labels.markdownTooltip : label;
            const icon =
                category === 'run-all'
                    ? config.icons.runAll
                    : category === 'add-code' || category === 'add-markdown'
                      ? (trimmed(node.icon) ?? config.icons.add)
                      : (trimmed(node.icon) ?? trimmed(command?.iconClass));
            const enabled = evaluateNodeEnabled(node, path, editorNode, commandRegistry, commandId);
            const disabledReason = enabled ? undefined : stockDisabledReason(readOnly === true);
            const checked = evaluateNodeToggled(node, path, editorNode);
            const invocation: ToolbarInvocation =
                typeof node.run === 'function'
                    ? { kind: 'menu', node, menuPath: path, uri: notebookUri }
                    : { kind: 'command', commandId, args: [notebookUri] };
            const action: ToolbarActionDescriptor = {
                key: `stock:${path.slice(menuPath.length).join('/') || commandId}`,
                commandId,
                label,
                ...(accessibleName ? { accessibleName } : {}),
                tooltip,
                ...(icon ? { icon } : {}),
                category,
                groupId,
                order: order++,
                enabled,
                ...(disabledReason ? { disabledReason } : {}),
                visible: true,
                ...(typeof node.when === 'string' && node.when.length > 0 ? { when: node.when } : {}),
                ...(checked ? { checked: true } : {}),
                invocation
            };
            actions.push(action);
            addGroupAction(groupId, action);
        }
    };

    walk(input.menuChildren, [...menuPath], undefined);

    const insertion = orderInsertionActions(
        actions.filter((action) => action.category === 'add-code' || action.category === 'add-markdown')
    );
    const primaryRunAll = actions.find((action) => action.category === 'run-all');
    const allGroups: ToolbarMenuGroup[] = [];
    for (const groupId of groupOrder) {
        const groupEntries = groupActions.get(groupId) ?? [];
        if (groupEntries.length > 0) {
            const containsInsertion = groupEntries.some((action) => action.category === 'add-code' || action.category === 'add-markdown');
            allGroups.push({ id: groupId, actions: containsInsertion ? orderInsertionActions(groupEntries) : groupEntries });
        }
    }
    return { all: actions, insertion, primaryRunAll, allGroups };
}

interface CommandActionInput {
    readonly key: string;
    readonly commandId: string;
    readonly label: string;
    readonly accessibleName?: string;
    readonly tooltip: string;
    readonly description?: string;
    readonly icon?: string;
    readonly category: ToolbarActionCategory;
    readonly groupId: string;
    readonly order: number;
    readonly args?: readonly unknown[];
    readonly enabledArgs?: readonly unknown[];
}

function makeCommandAction(input: WorkbenchToolbarBuildInput, spec: CommandActionInput): ToolbarActionDescriptor | undefined {
    if (!input.commandRegistry.getCommand(spec.commandId)) {
        return undefined;
    }
    const args = spec.args ?? [];
    const enabledArgs = spec.enabledArgs ?? args;
    const lifecycleReason =
        spec.category === 'restart'
            ? restartDisabledReason(input.sessionState)
            : spec.category === 'shutdown' && !input.sessionState?.session
              ? 'No running kernel to shut down.'
              : undefined;
    const enabled = !lifecycleReason && evaluateCommandEnabled(input.commandRegistry, spec.commandId, enabledArgs);
    const disabledReason = enabled ? undefined : (lifecycleReason ?? commandDisabledReason(input.readOnly === true));
    return {
        key: spec.key,
        commandId: spec.commandId,
        label: spec.label,
        ...(spec.accessibleName ? { accessibleName: spec.accessibleName } : {}),
        tooltip: spec.tooltip,
        ...(spec.description ? { description: spec.description } : {}),
        ...(spec.icon ? { icon: spec.icon } : {}),
        category: spec.category,
        groupId: spec.groupId,
        order: spec.order,
        enabled,
        ...(disabledReason ? { disabledReason } : {}),
        visible: true,
        invocation: { kind: 'command', commandId: spec.commandId, args }
    };
}

interface PaneActionInput {
    readonly key: string;
    readonly commandId: string;
    readonly pane: 'outline' | 'inspector';
    readonly label: string;
    readonly tooltip: string;
    readonly icon: string;
    readonly category: 'outline' | 'inspect';
    readonly groupId: string;
    readonly order: number;
    readonly expanded: boolean;
}

function makePaneAction(spec: PaneActionInput): ToolbarActionDescriptor {
    return {
        key: spec.key,
        commandId: spec.commandId,
        label: spec.label,
        accessibleName: spec.label,
        tooltip: spec.tooltip,
        icon: spec.icon,
        category: spec.category,
        groupId: spec.groupId,
        order: spec.order,
        enabled: true,
        visible: true,
        checked: spec.expanded,
        invocation: { kind: 'pane', pane: spec.pane }
    };
}

/** Find the live descriptor for a key anywhere in the current view model. */
export function findToolbarActionByKey(viewModel: WorkbenchToolbarViewModel, key: string): ToolbarActionDescriptor | undefined {
    for (const control of viewModel.controls) {
        if (control.type === 'action' && control.action.key === key) {
            return control.action;
        }
        if (control.type === 'kernel' && control.action.key === key) {
            return control.action;
        }
        if (control.type === 'menu') {
            for (const group of control.groups) {
                const found = group.actions.find((action) => action.key === key);
                if (found) {
                    return found;
                }
            }
        }
    }
    return undefined;
}

/** Find the menu control that currently hosts an action key, if any. */
export function findMenuControlKeyForAction(controls: readonly ToolbarControlDescriptor[], actionKey: string): string | undefined {
    for (const control of controls) {
        if (control.type !== 'menu') {
            continue;
        }
        for (const group of control.groups) {
            if (group.actions.some((action) => action.key === actionKey)) {
                return control.key;
            }
        }
    }
    return undefined;
}

/** Keys of all toolbar controls in DOM order. */
export function toolbarControlKeys(viewModel: WorkbenchToolbarViewModel): string[] {
    return viewModel.controls.map((control) => control.key);
}

function groupById(id: string, actions: ReadonlyArray<ToolbarActionDescriptor | undefined>): ToolbarMenuGroup | undefined {
    const present = actions.filter((action): action is ToolbarActionDescriptor => !!action);
    return present.length > 0 ? { id, actions: present } : undefined;
}

function compactGroups(groups: ReadonlyArray<ToolbarMenuGroup | undefined>): ToolbarMenuGroup[] {
    return nonEmptyMenuGroups(groups.filter((group): group is ToolbarMenuGroup => !!group));
}

/**
 * Build the complete presentational toolbar view model from live inputs. The
 * function is pure: no command is executed and no state is retained.
 */
export function buildWorkbenchToolbarViewModel(input: WorkbenchToolbarBuildInput): WorkbenchToolbarViewModel {
    const { config } = input;
    const layout = resolveToolbarLayout(input.width);
    const kernel = buildKernelPresentation({
        ...(input.selectedKernel ? { selectedKernel: input.selectedKernel } : {}),
        ...(input.sessionState ? { sessionState: input.sessionState } : {}),
        ...(input.executionRunning !== undefined ? { executionRunning: input.executionRunning } : {}),
        selectKernelLabel: config.labels.selectKernel
    });
    const stock = collectStockActions(input);

    let order = 0;
    const nextOrder = (): number => order++;
    const outlineAction = makePaneAction({
        key: 'nuke:outline',
        commandId: config.nuke.outline,
        pane: 'outline',
        label: config.labels.outline,
        tooltip: config.labels.outlineTooltip,
        icon: config.icons.outline,
        category: 'outline',
        groupId: 'nuke:outline',
        order: nextOrder(),
        expanded: input.outlineVisible === true
    });
    const inspectAction = makePaneAction({
        key: 'nuke:inspect',
        commandId: config.nuke.inspect,
        pane: 'inspector',
        label: config.labels.inspect,
        tooltip: config.labels.inspectTooltip,
        icon: config.icons.inspect,
        category: 'inspect',
        groupId: 'nuke:inspect',
        order: nextOrder(),
        expanded: input.inspectorVisible === true
    });
    const runSectionAction =
        input.nativeExecutionEnabled === false
            ? undefined
            : makeCommandAction(input, {
                  key: 'nuke:run-section',
                  commandId: config.nuke.runSection,
                  label: config.labels.runSection,
                  tooltip: config.labels.runSectionTooltip,
                  icon: config.icons.runSection,
                  category: 'run-section',
                  groupId: 'nuke:execution',
                  order: nextOrder()
              });
    const resultsAction = makeCommandAction(input, {
        key: 'nuke:results',
        commandId: config.nuke.results,
        label: config.labels.results,
        tooltip: config.labels.resultsTooltip,
        icon: config.icons.results,
        category: 'results',
        groupId: 'nuke:results',
        order: nextOrder()
    });
    const restartAction = makeCommandAction(input, {
        key: 'nuke:restart',
        commandId: config.nuke.restart,
        label: config.labels.restart,
        tooltip: config.labels.restart,
        icon: config.icons.restart,
        category: 'restart',
        groupId: 'nuke:lifecycle',
        order: nextOrder()
    });
    const shutdownAction = makeCommandAction(input, {
        key: 'nuke:shutdown',
        commandId: config.nuke.shutdown,
        label: config.labels.shutdown,
        tooltip: config.labels.shutdown,
        icon: config.icons.shutdown,
        category: 'shutdown',
        groupId: 'nuke:lifecycle',
        order: nextOrder()
    });
    const interruptAction = makeCommandAction(input, {
        key: 'nuke:interrupt',
        commandId: config.nuke.interrupt,
        label: config.labels.interrupt,
        tooltip: config.labels.interruptTooltip,
        icon: config.icons.interrupt,
        category: 'interrupt',
        groupId: 'nuke:lifecycle',
        order: nextOrder()
    });
    const selectKernelAction = makeCommandAction(input, {
        key: 'select-kernel',
        commandId: config.stock.selectKernel,
        label: kernel.label,
        accessibleName: kernel.accessibleName,
        tooltip: kernel.tooltip,
        ...(kernel.statusText ? { description: `Kernel · ${kernel.statusText}` } : {}),
        icon: config.icons.selectKernel,
        category: 'select-kernel',
        groupId: 'nuke:session',
        order: nextOrder(),
        args: [input.selectKernelModel],
        enabledArgs: [input.selectKernelModel]
    });

    const primaryRunAction: ToolbarActionDescriptor | undefined = kernel.running ? interruptAction : stock.primaryRunAll;
    const interruptIsPrimary = kernel.running && primaryRunAction?.key === interruptAction?.key;
    const interruptInMore = interruptIsPrimary ? undefined : interruptAction;
    const lifecycleActions = [restartAction, shutdownAction, interruptInMore].filter(
        (action): action is ToolbarActionDescriptor => !!action
    );
    const viewsOverflowActions = [
        layout.overflow.outline ? outlineAction : undefined,
        layout.overflow.inspect ? inspectAction : undefined,
        resultsAction
    ];
    const isInsertionCategory = (action: ToolbarActionDescriptor): boolean =>
        action.category === 'add-code' || action.category === 'add-markdown';
    const stockSecondaryGroups = nonEmptyMenuGroups(
        stock.allGroups.map((group) => ({
            id: group.id,
            actions: group.actions.filter((action) => action.key !== stock.primaryRunAll?.key && !isInsertionCategory(action))
        }))
    );
    const moreStockGroups = nonEmptyMenuGroups(
        stock.allGroups.map((group) => ({
            id: group.id,
            actions: group.actions.filter(
                (action) => action.key !== stock.primaryRunAll?.key && (layout.overflow.insertion || !isInsertionCategory(action))
            )
        }))
    );

    const addMenuGroups = compactGroups([groupById('menu:add', stock.insertion)]);
    const moreGroups = compactGroups([
        groupById('more:views', viewsOverflowActions),
        layout.overflow.runSection ? groupById('more:execution', [runSectionAction]) : undefined,
        ...moreStockGroups,
        groupById('nuke:lifecycle', lifecycleActions)
    ]);
    const singleActionsGroups = compactGroups([
        groupById('actions:insertion', stock.insertion),
        groupById('actions:execution', [primaryRunAction, runSectionAction]),
        groupById('actions:kernel', [selectKernelAction]),
        groupById('actions:views', [outlineAction, inspectAction, resultsAction]),
        ...stockSecondaryGroups,
        groupById('actions:lifecycle', lifecycleActions)
    ]);

    const controls: ToolbarControlDescriptor[] = [];
    if (layout.singleActionsMenu) {
        if (singleActionsGroups.length > 0) {
            controls.push({
                type: 'menu',
                key: 'menu:actions',
                group: 'actions',
                display: 'label',
                label: config.labels.actions,
                icon: config.icons.actions,
                tooltip: config.labels.actions,
                menuKind: 'actions',
                groups: singleActionsGroups
            });
        }
    } else {
        if (layout.showOutline) {
            controls.push({
                type: 'action',
                key: outlineAction.key,
                group: 'outline',
                display: 'label',
                variant: 'default',
                action: outlineAction
            });
        }
        if (layout.showInsertionButtons) {
            for (const action of stock.insertion) {
                controls.push({
                    type: 'action',
                    key: action.key,
                    group: 'insertion',
                    display: 'label',
                    variant: 'default',
                    action
                });
            }
        } else if (layout.showAddMenu && addMenuGroups.length > 0) {
            controls.push({
                type: 'menu',
                key: 'menu:add',
                group: 'insertion',
                display: 'label',
                label: config.labels.add,
                icon: config.icons.add,
                tooltip: config.labels.add,
                menuKind: 'add',
                groups: addMenuGroups
            });
        }
        if (layout.showRun && primaryRunAction) {
            controls.push({
                type: 'action',
                key: primaryRunAction.key,
                group: 'execution',
                display: layout.runDisplay,
                variant: 'primary',
                action: primaryRunAction
            });
        }
        if (layout.showRunSection && runSectionAction) {
            controls.push({
                type: 'action',
                key: runSectionAction.key,
                group: 'execution',
                display: layout.runSectionDisplay,
                variant: 'default',
                action: runSectionAction
            });
        }
        if (layout.showMore && moreGroups.length > 0) {
            controls.push({
                type: 'menu',
                key: 'menu:more',
                group: 'overflow',
                display: layout.moreDisplay,
                label: config.labels.more,
                icon: config.icons.more,
                tooltip: config.labels.more,
                menuKind: 'more',
                groups: moreGroups
            });
        }
        if (layout.showKernel && selectKernelAction) {
            controls.push({
                type: 'kernel',
                key: selectKernelAction.key,
                group: 'session',
                display: layout.kernelDisplay,
                presentation: kernel,
                action: selectKernelAction
            });
        }
        if (layout.showInspect) {
            controls.push({
                type: 'action',
                key: inspectAction.key,
                group: 'inspect',
                display: 'label',
                variant: 'default',
                action: inspectAction
            });
        }
    }

    const overflowActionKeys: string[] = [];
    for (const control of controls) {
        if (control.type === 'menu') {
            for (const action of collectMenuActions(control.groups)) {
                overflowActionKeys.push(action.key);
            }
        }
    }

    return {
        layout,
        controls,
        kernel,
        addMenuGroups,
        moreGroups,
        singleActionsGroups,
        overflowActionKeys
    };
}

/** Bound a command failure message for the notification area. */
export function boundedCommandErrorMessage(label: string, error: unknown): string {
    const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    const normalized = detail.replace(/\s+/g, ' ').trim();
    const prefix = `${label} failed`;
    if (!normalized) {
        return `${prefix}.`;
    }
    const terminated = /[.!?]$/.test(normalized) ? normalized : `${normalized}.`;
    return boundText(`${prefix}: ${terminated}`, 300);
}
