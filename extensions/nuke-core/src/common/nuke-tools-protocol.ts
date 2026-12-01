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
 * Contract for contributing items to the Nuke Tools sidebar.
 *
 * Extensions register a {@link NukeToolsContribution} to declare searchable,
 * categorized tool entries and optional active-workbench shortcuts.
 *
 * @module nuke-core/common
 */

import { MaybePromise } from '@theia/core/lib/common/types';
import { Event } from '@theia/core/lib/common/event';

/**
 * A single entry shown in the Nuke Tools sidebar.
 */
export interface NukeToolsItem {
    /** Stable identifier, unique within the contributing extension. */
    id: string;

    /** Human-readable label rendered in the sidebar. */
    label: string;

    /** Theia command identifier executed when the item is clicked. */
    commandId: string;

    /** Category path used to group items. The first element is the top-level section. */
    category: string[];

    /** Lexicographic ordering within the deepest category. */
    order?: string;

    /** Lexicographic ordering for the top-level section relative to other sections. */
    sectionOrder?: string;

    /** Lexicographic ordering for the containing (deepest) category relative to its siblings. */
    categoryOrder?: string;

    /** Codicon name (e.g. `play-circle`) for the item row. */
    icon?: string;

    /** Full icon class list for custom theme-aware icons; takes precedence over `icon`. */
    iconClass?: string;

    /** Optional longer description shown as a tooltip. */
    description?: string;

    /** Optional search keywords in addition to label and description. */
    keywords?: string[];

    /**
     * Optional predicate that returns whether the item is currently visible.
     * Invisible items are omitted from the sidebar; use {@link enabled} to dim
     * a row that still needs to be discoverable.
     */
    visible?: () => boolean;

    /**
     * Optional predicate that returns whether the item is currently enabled.
     * Disabled items are visually dimmed and do not execute their command.
     */
    enabled?: () => boolean;

    /** Short prerequisite to display when the item's own enablement predicate is false. */
    disabledReason?: string;

    /**
     * Optional event that fires when the result of {@link enabled} may have changed.
     * The sidebar widget listens to this to refresh the item's disabled state.
     * The event payload is ignored, so any emitter can be wired here.
     */
    onDidChangeEnabled?: Event<unknown>;
}

/**
 * Registry passed to contributions so they can register {@link NukeToolsItem}s.
 */
export interface NukeToolsRegistry {
    /**
     * Register a tool item in the sidebar.
     *
     * @param item - The item to register.
     */
    registerItem(item: NukeToolsItem): void;
}

/** Shortcuts for a workbench visible in the main editor area. */
export interface NukeToolsWorkbench {
    /** The top-level category that owns these shortcuts. */
    section: string;
    detail?: string;
    /** Existing sidebar command IDs in display order. */
    commandIds: readonly string[];
}

/**
 * Contribution point for adding entries to the Nuke Tools sidebar.
 *
 * Extensions implement this interface and bind it to the
 * {@link NukeToolsContribution} contribution provider. The sidebar widget
 * resolves all contributions at startup and merges their items.
 */
export interface NukeToolsContribution {
    /**
     * Register tool items with the given registry.
     *
     * @param registry - The registry to populate.
     * @returns A promise or void.
     */
    registerTools(registry: NukeToolsRegistry): MaybePromise<void>;

    /** Return shortcuts when this contribution owns the selected editor widget. */
    getWorkbenchContext?(widget: { id: string; label: string }): NukeToolsWorkbench | undefined;
}

/**
 * DI symbol for the {@link NukeToolsContribution} provider.
 */
export const NukeToolsContribution = Symbol('NukeToolsContribution');
