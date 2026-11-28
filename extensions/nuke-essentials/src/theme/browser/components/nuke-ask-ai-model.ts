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
 * Pure model for the shared "Ask AI" controls.
 *
 * Kept free of React, Theia, nuke-ai, and domain imports so action grouping,
 * ordering, and icon resolution stay unit testable in the Node vitest
 * environment.
 */

/** Structural shape of a prompt action rendered by the shared controls. */
export interface NukeAskAiActionLike {
    /** Stable action id passed back to the host's execute callback. */
    readonly id: string;
    /** User-facing action title. */
    readonly title: string;
    /** Optional second line explaining what the action does. */
    readonly description?: string;
    /** Codicon short name, `codicon-*` class, or full `nuke-*` icon class. */
    readonly icon?: string;
    /** Optional menu group, for example `Fix`, `Explain`, or `Create`. */
    readonly group?: string;
    /** Sort key inside the group; omitted actions sort first. */
    readonly order?: number;
    /** Short transcript label supplied by the action protocol; rendered by the host. */
    readonly displayText?: string;
    /** When non-empty, the action is visible but disabled with this explanation. */
    readonly disabledReason?: string;
}

/** One labelled group of actions in the larger menu. */
export interface NukeAskAiGroup {
    /** Group key; empty for actions without a group. */
    readonly key: string;
    /** Display label; `Ask AI` for actions without a group. */
    readonly label: string;
    readonly actions: readonly NukeAskAiActionLike[];
}

/** Display label for actions that do not declare a group. */
export const NUKE_ASK_AI_DEFAULT_GROUP = 'Ask AI';

/** Icon used when an action does not declare one. */
export const NUKE_ASK_AI_DEFAULT_ICON = 'hubot';

/** Compare two strings with deterministic, locale-independent ordering. */
function compareStrings(left: string, right: string): number {
    if (left < right) {
        return -1;
    }
    if (left > right) {
        return 1;
    }
    return 0;
}

/** Stable action order: group, then order, then title, then id. */
export function compareNukeAskAiActions(left: NukeAskAiActionLike, right: NukeAskAiActionLike): number {
    const group = compareStrings(left.group ?? '', right.group ?? '');
    if (group !== 0) {
        return group;
    }
    const leftOrder = left.order ?? Number.NEGATIVE_INFINITY;
    const rightOrder = right.order ?? Number.NEGATIVE_INFINITY;
    if (leftOrder !== rightOrder) {
        return leftOrder < rightOrder ? -1 : 1;
    }
    return compareStrings(left.title, right.title) || compareStrings(left.id, right.id);
}

/**
 * Group actions by their declared group while keeping the stable
 * group/order/title/id order. Actions without a group come first and render
 * under the neutral `Ask AI` label.
 */
export function groupNukeAskAiActions(actions: readonly NukeAskAiActionLike[]): NukeAskAiGroup[] {
    const sorted = [...actions].sort(compareNukeAskAiActions);
    const groups: NukeAskAiGroup[] = [];
    const buckets = new Map<string, NukeAskAiActionLike[]>();
    for (const action of sorted) {
        const key = action.group?.trim() ?? '';
        let bucket = buckets.get(key);
        if (bucket === undefined) {
            bucket = [];
            buckets.set(key, bucket);
            groups.push({ key, label: key.length > 0 ? key : NUKE_ASK_AI_DEFAULT_GROUP, actions: bucket });
        }
        bucket.push(action);
    }
    return groups;
}

/** Whether the action is visible but disabled with a reason. */
export function isNukeAskAiActionDisabled(action: NukeAskAiActionLike): boolean {
    return typeof action.disabledReason === 'string' && action.disabledReason.trim().length > 0;
}

/**
 * Resolve the class list for an action icon.
 *
 * Accepts a codicon short name (`hubot`), a `codicon-*` class, a full
 * `codicon ...` class list, or a full `nuke-*` domain icon class. Hosts that
 * ship a differently named domain glyph can pass the complete class list with
 * a space. Falls back to the neutral assistant codicon.
 */
export function resolveNukeAskAiIconClass(icon: string | undefined): string {
    const value = icon?.trim();
    if (value === undefined || value.length === 0) {
        return `codicon codicon-${NUKE_ASK_AI_DEFAULT_ICON}`;
    }
    if (/\s/.test(value)) {
        return value;
    }
    if (value.startsWith('codicon-')) {
        return `codicon ${value}`;
    }
    if (value.startsWith('nuke-')) {
        return value;
    }
    return `codicon codicon-${value}`;
}

/** Resolve the visible button label, falling back to the action title. */
export function resolveNukeAskAiLabel(action: NukeAskAiActionLike | undefined, label: string | undefined): string | undefined {
    const explicit = label?.trim();
    if (explicit !== undefined && explicit.length > 0) {
        return explicit;
    }
    return action?.title;
}
