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
 * Searchable keyboard-shortcut reference model for document and sketch modes.
 *
 * Every entry mirrors a real dispatcher: the viewport capture/bubble key
 * handlers, the overlay undo/redo listeners, the command-search `/`
 * launcher, the sketch-mode controller, and the `SKETCH_TOOL_SHORTCUTS`
 * table (the single source for sketch tool letters — future tools flow
 * through automatically). Display strings stay separate from normalized
 * match tokens: queries are case-folded, spacing around `+` and `/` is
 * removed, and `control`/`ctrl`, `cmd`, `return`/`enter`, `escape`/`esc`,
 * and `delete`/`del` are aliases, while literal `/`, `.`, and `+` survive.
 * Exact key matches rank before loose label matches; entries deduplicate
 * by action + mode, never by key alone (Escape and Ctrl+Z legitimately
 * appear in both modes).
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import { SKETCH_TOOL_SHORTCUTS, type SketchTool } from '../../sketch/sketch-session';
import {
    NAVIGATION_STYLES,
    navigationMouseButtons,
    navigationTouches,
    NAV_ACTION_DOLLY,
    NAV_ACTION_DOLLY_ROTATE,
    NAV_ACTION_PAN,
    NAV_ACTION_ROTATE,
    type NavigationStyle
} from './navigation-styles';

/** Where a shortcut works: document mode, sketch mode, or both (shared transitions/launchers). */
export type ShortcutReferenceMode = 'document' | 'sketch' | 'shared';

/** Keyboard bindings, pointer gestures, and toolbar controls that must not look like keys. */
export type ShortcutReferenceKind = 'keyboard' | 'gesture' | 'control';

/** One reference row. Display strings and match tokens are stored separately. */
export interface ShortcutReferenceEntry {
    readonly action: string;
    readonly displayKeys: readonly string[];
    readonly matchTokens: readonly string[];
    readonly mode: ShortcutReferenceMode;
    readonly scopeNote: string;
    readonly kind: ShortcutReferenceKind;
}

/** Which modes a query searches. */
export type ShortcutReferenceScope = 'current' | 'all';

export interface ShortcutReferenceFilter {
    readonly currentMode: 'document' | 'sketch';
    readonly scope: ShortcutReferenceScope;
}

export const SHORTCUT_MODE_LABELS: Readonly<Record<ShortcutReferenceMode, string>> = {
    document: 'Document',
    sketch: 'Sketch',
    shared: 'Shared'
};

export function shortcutModeLabel(mode: ShortcutReferenceMode): string {
    return SHORTCUT_MODE_LABELS[mode];
}

export const SHORTCUT_KIND_LABELS: Readonly<Record<ShortcutReferenceKind, string>> = {
    keyboard: 'Keyboard',
    gesture: 'Gesture',
    control: 'Toolbar control'
};

/** Human label for the result kind badge (`Gesture`, `Toolbar control`). */
export function shortcutKindLabel(kind: ShortcutReferenceKind): string {
    return SHORTCUT_KIND_LABELS[kind];
}

/** Explains where the listed keys work for the active mode/scope filter. */
export function shortcutReferenceContextText(currentMode: 'document' | 'sketch', scope: ShortcutReferenceScope): string {
    if (scope === 'all') {
        return 'Showing Document, Sketch, and Shared shortcuts.';
    }
    const label = currentMode === 'document' ? 'Document' : 'Sketch';
    return `Showing ${label} shortcuts (plus shared ones). Switch to All for the other mode.`;
}

/**
 * Normalize a query or display key for matching: case-folded, aliases
 * folded (`control` → `ctrl`, `return` → `enter`, `esc` → `escape`,
 * `del` → `delete`), whitespace collapsed, and spaces around `+` and `/`
 * removed. Literal `/`, `.`, and `+` characters are preserved.
 */
export function normalizeShortcutText(text: string): string {
    return text
        .toLowerCase()
        .trim()
        .replace(/\bcontrol\b/g, 'ctrl')
        .replace(/\bcommand\b/g, 'cmd')
        .replace(/\bmeta\b/g, 'cmd')
        .replace(/\boption\b/g, 'alt')
        .replace(/\breturn\b/g, 'enter')
        .replace(/\besc\b/g, 'escape')
        .replace(/\bdel\b/g, 'delete')
        .replace(/\s+/g, ' ')
        .replace(/\s*\+\s*/g, '+')
        .replace(/\s*\/\s*/g, '/');
}

function compactShortcutText(text: string): string {
    return normalizeShortcutText(text).replace(/[\s+/]/g, '');
}

/** Normalized key tokens (with alias and spaced-chord variants) for a set of display keys. */
export function shortcutKeyTokens(displayKeys: readonly string[]): readonly string[] {
    const tokens = new Set<string>();
    for (const display of displayKeys) {
        const normalized = normalizeShortcutText(display);
        tokens.add(normalized);
        tokens.add(normalized.replace(/\+/g, ' '));
        if (normalized === 'escape') {
            tokens.add('esc');
        }
        if (normalized === 'delete') {
            tokens.add('del');
        }
        if (normalized === 'enter') {
            tokens.add('return');
        }
        if (normalized.startsWith('ctrl+')) {
            tokens.add(`control+${normalized.slice('ctrl+'.length)}`);
        }
        if (normalized.startsWith('cmd+')) {
            tokens.add(`ctrl+${normalized.slice('cmd+'.length)}`);
        }
    }
    return [...tokens];
}

interface ShortcutEntryInit {
    readonly action: string;
    readonly displayKeys: readonly string[];
    readonly mode: ShortcutReferenceMode;
    readonly kind: ShortcutReferenceKind;
    readonly scopeNote: string;
    readonly extraTokens?: readonly string[];
}

function shortcutEntry(init: ShortcutEntryInit): ShortcutReferenceEntry {
    const tokens = new Set<string>(shortcutKeyTokens(init.displayKeys));
    for (const word of normalizeShortcutText(init.action).split(/[\s/]+/)) {
        if (word.length > 1) {
            tokens.add(word);
        }
    }
    for (const extra of init.extraTokens ?? []) {
        tokens.add(normalizeShortcutText(extra));
    }
    return {
        action: init.action,
        displayKeys: [...init.displayKeys],
        matchTokens: [...tokens],
        mode: init.mode,
        scopeNote: init.scopeNote,
        kind: init.kind
    };
}

const TOOL_LABELS: Readonly<Partial<Record<SketchTool, string>>> = {
    select: 'Select',
    line: 'Line',
    circle: 'Circle',
    arc3: '3-Point Arc',
    rectangle: 'Rectangle',
    slot: 'Slot',
    point: 'Point',
    ellipse: 'Ellipse',
    bspline: 'B-Spline',
    trim: 'Trim',
    extend: 'Extend',
    split: 'Split',
    sketchFillet: 'Sketch Fillet',
    sketchChamfer: 'Sketch Chamfer',
    polyline: 'Polyline',
    polygon: 'Polygon',
    arcSlot: 'Arc Slot',
    move: 'Move',
    copy: 'Copy',
    rotate: 'Rotate',
    mirrorTool: 'Mirror'
};

function toolLabel(tool: SketchTool): string {
    const known = TOOL_LABELS[tool];
    if (known !== undefined) {
        return known;
    }
    const spaced = tool.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function sketchToolEntries(): ShortcutReferenceEntry[] {
    return Object.entries(SKETCH_TOOL_SHORTCUTS).map(([key, tool]) =>
        shortcutEntry({
            action: `${toolLabel(tool)} tool`,
            displayKeys: [key.toUpperCase()],
            mode: 'sketch',
            kind: 'keyboard',
            scopeNote: 'Sketch mode drawing tools'
        })
    );
}

const NAV_BUTTON_NAMES: Readonly<Record<number, { readonly action: string; readonly display: string }>> = {
    [NAV_ACTION_ROTATE]: { action: 'Orbit', display: 'drag' },
    [NAV_ACTION_DOLLY]: { action: 'Zoom (dolly)', display: 'drag' },
    [NAV_ACTION_PAN]: { action: 'Pan', display: 'drag' }
};

const NAV_BUTTON_POSITIONS = [
    { button: 'left', display: 'Left-drag' },
    { button: 'middle', display: 'Middle-drag' },
    { button: 'right', display: 'Right-drag' }
] as const;

/** Mouse/touch navigation gestures for one navigation style (the style the viewport applies). */
function navigationEntries(style: NavigationStyle): ShortcutReferenceEntry[] {
    const styleLabel = NAVIGATION_STYLES.find((candidate) => candidate.id === style)?.label ?? style;
    const scopeNote = `Document 3D view (${styleLabel} navigation style)`;
    const buttons = navigationMouseButtons(style);
    const entries: ShortcutReferenceEntry[] = [];
    const seen = new Set<string>();
    const addButton = (code: number, display: string): void => {
        const info = NAV_BUTTON_NAMES[code];
        if (info === undefined || seen.has(info.action)) {
            return;
        }
        seen.add(info.action);
        entries.push(
            shortcutEntry({
                action: info.action,
                displayKeys: [display],
                mode: 'document',
                kind: 'gesture',
                scopeNote,
                extraTokens: [info.action.toLowerCase()]
            })
        );
    };
    for (const position of NAV_BUTTON_POSITIONS) {
        addButton(buttons[position.button], position.display);
    }
    entries.push(
        shortcutEntry({
            action: 'Zoom with wheel',
            displayKeys: ['Wheel'],
            mode: 'document',
            kind: 'gesture',
            scopeNote: `${scopeNote}; wheel zooms in every style`,
            extraTokens: ['scroll', 'mouse wheel']
        })
    );
    const touches = navigationTouches(style);
    entries.push(
        shortcutEntry({
            action: touches.one === NAV_ACTION_PAN ? 'Pan (one finger)' : 'Orbit (one finger)',
            displayKeys: ['One-finger drag'],
            mode: 'document',
            kind: 'gesture',
            scopeNote
        })
    );
    entries.push(
        shortcutEntry({
            action: touches.two === NAV_ACTION_DOLLY_ROTATE ? 'Dolly and rotate (two fingers)' : 'Dolly-pan (two fingers)',
            displayKeys: ['Two-finger drag'],
            mode: 'document',
            kind: 'gesture',
            scopeNote
        })
    );
    return entries;
}

const DOCUMENT_ENTRIES: readonly ShortcutReferenceEntry[] = [
    shortcutEntry({
        action: 'Fit view',
        displayKeys: ['F', '.'],
        mode: 'document',
        kind: 'keyboard',
        scopeNote: 'Document mode; blocked while a pick mode is active'
    }),
    shortcutEntry({
        action: 'Search CAD commands',
        displayKeys: ['/'],
        mode: 'document',
        kind: 'keyboard',
        scopeNote: 'Document mode; opens command search when no dialog, pick, or text field owns the keyboard'
    }),
    shortcutEntry({
        action: 'Undo',
        displayKeys: ['Ctrl+Z', 'Cmd+Z'],
        mode: 'document',
        kind: 'keyboard',
        scopeNote: 'Document mode; skipped in sketch mode, dialogs, picks, measure, and text fields'
    }),
    shortcutEntry({
        action: 'Redo',
        displayKeys: ['Ctrl+Shift+Z', 'Cmd+Shift+Z', 'Ctrl+Y', 'Cmd+Y'],
        mode: 'document',
        kind: 'keyboard',
        scopeNote: 'Document mode; Ctrl/Cmd+Y also works'
    }),
    shortcutEntry({
        action: 'Clear selection',
        displayKeys: ['Escape'],
        mode: 'document',
        kind: 'keyboard',
        scopeNote: 'Document mode with a selection; overlays, dialogs, picks, section view, and measure own Escape first'
    }),
    shortcutEntry({
        action: 'Exit section view',
        displayKeys: ['Escape'],
        mode: 'document',
        kind: 'keyboard',
        scopeNote: 'Document mode while section view is open; also closes a bottom-bar popover'
    }),
    shortcutEntry({
        action: 'Cycle overlapping faces',
        displayKeys: ['Alt+click'],
        mode: 'document',
        kind: 'gesture',
        scopeNote: 'Document mode; cycles Select Other candidates when more than one face is under the cursor'
    }),
    shortcutEntry({
        action: 'Toggle solid in multi-selection',
        displayKeys: ['Ctrl+click', 'Cmd+click'],
        mode: 'document',
        kind: 'gesture',
        scopeNote: 'Document mode click; additive solid selection'
    }),
    shortcutEntry({
        action: 'Box select solids',
        displayKeys: ['Ctrl+drag', 'Cmd+drag'],
        mode: 'document',
        kind: 'gesture',
        scopeNote:
            'Document mode; draws a selection box and adds solids inside it. Inactive in sketch, pick, measure, and precise face/edge/vertex filters'
    }),
    shortcutEntry({
        action: 'Select and frame solid',
        displayKeys: ['Double-click'],
        mode: 'document',
        kind: 'gesture',
        scopeNote: 'Document mode; double-click selects the solid and frames it'
    })
];

const SKETCH_ENTRIES: readonly ShortcutReferenceEntry[] = [
    shortcutEntry({
        action: 'Cycle tool mode',
        displayKeys: ['M'],
        mode: 'sketch',
        kind: 'keyboard',
        scopeNote: 'Sketch mode; rectangle corner/center/rounded, polyline line/arc, polygon sides 3–12'
    }),
    shortcutEntry({
        action: 'Finish in-progress entity',
        displayKeys: ['Enter'],
        mode: 'sketch',
        kind: 'keyboard',
        scopeNote: 'Sketch mode; commits the placed entity (for example B-spline poles). Focused buttons keep native Enter'
    }),
    shortcutEntry({
        action: 'Cancel, clear selection, back to Select',
        displayKeys: ['Escape'],
        mode: 'sketch',
        kind: 'keyboard',
        scopeNote: 'Sketch mode priority: dismiss the dimension input, cancel in-progress work, clear the selection, then return to Select'
    }),
    shortcutEntry({
        action: 'Delete selection',
        displayKeys: ['Delete', 'Backspace'],
        mode: 'sketch',
        kind: 'keyboard',
        scopeNote: 'Sketch mode; deletes the selected dimension or entities. Text fields keep their own Delete/Backspace'
    }),
    shortcutEntry({
        action: 'Undo',
        displayKeys: ['Ctrl+Z', 'Cmd+Z'],
        mode: 'sketch',
        kind: 'keyboard',
        scopeNote: 'Sketch mode; native text-field undo is preserved'
    }),
    shortcutEntry({
        action: 'Redo',
        displayKeys: ['Ctrl+Shift+Z', 'Cmd+Shift+Z', 'Ctrl+Y', 'Cmd+Y'],
        mode: 'sketch',
        kind: 'keyboard',
        scopeNote: 'Sketch mode; Ctrl/Cmd+Y also works'
    }),
    shortcutEntry({
        action: 'Fit sketch',
        displayKeys: ['F', '.'],
        mode: 'sketch',
        kind: 'keyboard',
        scopeNote: 'Sketch mode (Fit Sketch)'
    }),
    shortcutEntry({
        action: 'Multi-select entities',
        displayKeys: ['Ctrl+click', 'Cmd+click'],
        mode: 'sketch',
        kind: 'gesture',
        scopeNote: 'Select tool; toggles entities in the selection'
    }),
    shortcutEntry({
        action: 'Finish entity by double-click',
        displayKeys: ['Double-click'],
        mode: 'sketch',
        kind: 'gesture',
        scopeNote: 'Sketch mode; finishes the in-progress entity'
    }),
    shortcutEntry({
        action: 'Drag to move point',
        displayKeys: ['Drag'],
        mode: 'sketch',
        kind: 'gesture',
        scopeNote: 'Select tool; drag a point to move it'
    }),
    shortcutEntry({
        action: 'Magnet snapping toggle',
        displayKeys: ['Magnet'],
        mode: 'sketch',
        kind: 'control',
        scopeNote: 'Toolbar toggle, not a keyboard key'
    }),
    shortcutEntry({
        action: 'Snap radius presets',
        displayKeys: ['S / M / L'],
        mode: 'sketch',
        kind: 'control',
        scopeNote: 'Toolbar buttons for 6 / 12 / 24 px snap radius, not keyboard keys'
    })
];

const SHARED_ENTRIES: readonly ShortcutReferenceEntry[] = [
    shortcutEntry({
        action: 'Open shortcut bar',
        displayKeys: ['Q'],
        mode: 'shared',
        kind: 'keyboard',
        scopeNote:
            'Document and sketch; opens the context shortcut bar at the cursor when no text field, dialog, pick, or measure tool owns the key'
    }),
    shortcutEntry({
        action: 'Toggle sketch mode',
        displayKeys: ['Tab'],
        mode: 'shared',
        kind: 'keyboard',
        scopeNote:
            'Enter sketch mode from document mode; exit while sketching. Blocked in text fields, active pick modes, and modal dialogs'
    })
];

/** Deduplicate by action + mode (never by key alone), keeping the first occurrence. */
export function dedupeShortcutEntries(entries: readonly ShortcutReferenceEntry[]): ShortcutReferenceEntry[] {
    const seen = new Set<string>();
    const result: ShortcutReferenceEntry[] = [];
    for (const entry of entries) {
        const key = `${entry.mode}:${entry.action.toLowerCase()}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        result.push(entry);
    }
    return result;
}

/**
 * The full shortcut reference for a navigation style. Sketch tool letters
 * are generated from `SKETCH_TOOL_SHORTCUTS` at call time, so new tools
 * appear here automatically.
 */
export function shortcutReferenceEntries(navigationStyle: NavigationStyle = 'orbit'): readonly ShortcutReferenceEntry[] {
    return dedupeShortcutEntries([
        ...DOCUMENT_ENTRIES,
        ...navigationEntries(navigationStyle),
        ...sketchToolEntries(),
        ...SKETCH_ENTRIES,
        ...SHARED_ENTRIES
    ]);
}

/** The reference with the default (Orbit) navigation style. */
export const SHORTCUT_REFERENCE_ENTRIES: readonly ShortcutReferenceEntry[] = shortcutReferenceEntries('orbit');

/** Entries visible for a filter: the current mode plus shared entries, or everything for `all`. */
export function filterShortcutEntries(
    entries: readonly ShortcutReferenceEntry[],
    filter: ShortcutReferenceFilter
): ShortcutReferenceEntry[] {
    if (filter.scope === 'all') {
        return [...entries];
    }
    return entries.filter((entry) => entry.mode === filter.currentMode || entry.mode === 'shared');
}

function rankTier(entry: ShortcutReferenceEntry, query: string): number | undefined {
    const keyTokens = shortcutKeyTokens(entry.displayKeys);
    const compactQuery = compactShortcutText(query);
    if (keyTokens.some((token) => token === query || (compactQuery !== '' && compactShortcutText(token) === compactQuery))) {
        return 0;
    }
    if (keyTokens.some((token) => token.startsWith(query))) {
        return 1;
    }
    const labelText = normalizeShortcutText(`${entry.action} ${entry.scopeNote}`);
    if (labelText.includes(query)) {
        return 2;
    }
    if (entry.matchTokens.some((token) => token.includes(query))) {
        return 3;
    }
    return undefined;
}

/**
 * Search entries within a mode filter. A blank query restores the pool in
 * its natural order; a query ranks exact key matches first, then key
 * prefixes, then label matches, preserving pool order inside each tier.
 */
export function searchShortcutReference(
    entries: readonly ShortcutReferenceEntry[],
    query: string,
    filter: ShortcutReferenceFilter
): ShortcutReferenceEntry[] {
    const pool = filterShortcutEntries(entries, filter);
    const normalized = normalizeShortcutText(query);
    if (normalized === '') {
        return pool;
    }
    return pool
        .map((entry, index) => ({ entry, index, tier: rankTier(entry, normalized) }))
        .filter((ranked) => ranked.tier !== undefined)
        .sort((a, b) => (a.tier ?? 0) - (b.tier ?? 0) || a.index - b.index)
        .map((ranked) => ranked.entry);
}

export interface ShortcutReferenceGroup {
    readonly mode: ShortcutReferenceMode;
    readonly label: string;
    readonly entries: readonly ShortcutReferenceEntry[];
}

/** Group search results Document → Sketch → Shared, preserving rank order inside each group. */
export function groupShortcutReference(entries: readonly ShortcutReferenceEntry[]): ShortcutReferenceGroup[] {
    const order: readonly ShortcutReferenceMode[] = ['document', 'sketch', 'shared'];
    return order
        .map((mode) => ({
            mode,
            label: shortcutModeLabel(mode),
            entries: entries.filter((entry) => entry.mode === mode)
        }))
        .filter((group) => group.entries.length > 0);
}

/** Structural key-event surface the panel decision logic needs. */
export interface ShortcutReferenceKeyLike {
    readonly key: string;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
    readonly shiftKey?: boolean;
}

export type ShortcutReferenceKeyDecision = 'close' | 'stop' | 'allow';

/**
 * Typed-key isolation decision for the open panel:
 * - `close` — Escape closes this panel only (the component stops the event
 *   and calls `onClose`); it must never reach selection clearing, sketch
 *   cancel, or section exit behind the panel.
 * - `stop` — stop propagation without preventing the default (Tab still
 *   moves focus inside the panel; a focused button still activates), so
 *   viewport shortcut dispatchers never see the key. Text editing in the
 *   search field is exempt: letters type and Ctrl/Cmd+Z keeps native undo.
 * - `allow` — everything else (scroll/navigation keys, text editing).
 */
export function shortcutReferenceKeyDecision(event: ShortcutReferenceKeyLike, targetIsTextEditing: boolean): ShortcutReferenceKeyDecision {
    if (event.key === 'Escape' || event.key === 'Esc') {
        return 'close';
    }
    if (event.key === 'Tab') {
        return 'stop';
    }
    if (targetIsTextEditing) {
        return 'allow';
    }
    if (event.ctrlKey === true || event.metaKey === true || event.altKey === true) {
        return 'stop';
    }
    if (event.key.length === 1) {
        return 'stop';
    }
    if (event.key === 'Delete' || event.key === 'Backspace' || event.key === 'Enter') {
        return 'stop';
    }
    return 'allow';
}
