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

import { describe, expect, it } from 'vitest';
import { SKETCH_TOOL_SHORTCUTS } from '../../sketch/sketch-session';
import {
    dedupeShortcutEntries,
    filterShortcutEntries,
    groupShortcutReference,
    normalizeShortcutText,
    searchShortcutReference,
    shortcutKeyTokens,
    shortcutKindLabel,
    shortcutModeLabel,
    shortcutReferenceContextText,
    shortcutReferenceEntries,
    shortcutReferenceKeyDecision,
    SHORTCUT_REFERENCE_ENTRIES,
    type ShortcutReferenceEntry
} from './shortcut-reference-model';

const docCurrent = { currentMode: 'document' as const, scope: 'current' as const };
const sketchCurrent = { currentMode: 'sketch' as const, scope: 'current' as const };
const allFromSketch = { currentMode: 'sketch' as const, scope: 'all' as const };

function actions(entries: readonly ShortcutReferenceEntry[]): string[] {
    return entries.map((entry) => entry.action);
}

describe('shortcut reference inventory', () => {
    it('registers every sketch tool key from SKETCH_TOOL_SHORTCUTS exactly once', () => {
        const toolEntries = SHORTCUT_REFERENCE_ENTRIES.filter(
            (entry) => entry.mode === 'sketch' && entry.kind === 'keyboard' && entry.scopeNote === 'Sketch mode drawing tools'
        );
        const expected = Object.entries(SKETCH_TOOL_SHORTCUTS);
        expect(toolEntries).toHaveLength(expected.length);
        for (const [key, tool] of expected) {
            const matches = toolEntries.filter((entry) => entry.displayKeys.includes(key.toUpperCase()));
            expect(matches, `tool key ${key} (${tool})`).toHaveLength(1);
        }
        // Spot-check the letters most likely to drift.
        const byKey = new Map(toolEntries.map((entry) => [entry.displayKeys[0], entry.action]));
        expect(byKey.get('T')).toContain('Trim');
        expect(byKey.get('J')).toContain('Sketch Fillet');
        expect(byKey.get('K')).toContain('Sketch Chamfer');
        expect(byKey.get('G')).toContain('Copy');
        expect(byKey.get('V')).toContain('Move');
    });
    it('contains only real dispatchers, deduplicated by action + mode', () => {
        const keys = SHORTCUT_REFERENCE_ENTRIES.map((entry) => `${entry.mode}:${entry.action}`);
        expect(new Set(keys).size).toBe(keys.length);
        expect(dedupeShortcutEntries(SHORTCUT_REFERENCE_ENTRIES)).toHaveLength(SHORTCUT_REFERENCE_ENTRIES.length);
        // The same key legitimately appears in both modes (dedupe never keys on the key alone).
        expect(SHORTCUT_REFERENCE_ENTRIES.filter((e) => e.mode === 'document' && e.action === 'Undo')).toHaveLength(1);
        expect(SHORTCUT_REFERENCE_ENTRIES.filter((e) => e.mode === 'sketch' && e.action === 'Undo')).toHaveLength(1);
        expect(SHORTCUT_REFERENCE_ENTRIES.filter((e) => e.displayKeys.includes('Escape')).map((e) => e.mode)).toEqual([
            'document',
            'document',
            'sketch'
        ]);
    });
    it('separates toolbar controls from keyboard bindings', () => {
        const magnet = SHORTCUT_REFERENCE_ENTRIES.find((e) => e.action.includes('Magnet'));
        const snap = SHORTCUT_REFERENCE_ENTRIES.find((e) => e.action.includes('Snap radius'));
        expect(magnet?.kind).toBe('control');
        expect(snap?.kind).toBe('control');
        expect(SHORTCUT_REFERENCE_ENTRIES.filter((e) => e.kind === 'control')).toHaveLength(2);
    });
    it('tailors mouse navigation entries to the navigation style', () => {
        const nav = (style: 'orbit' | 'solidworks' | 'tinkercad' | 'touchpad') =>
            shortcutReferenceEntries(style).filter((e) => e.kind === 'gesture' && e.scopeNote.includes('navigation style'));
        const orbit = nav('orbit');
        expect(orbit.find((e) => e.action === 'Orbit')?.displayKeys).toEqual(['Left-drag']);
        expect(orbit.find((e) => e.action === 'Zoom with wheel')?.displayKeys).toEqual(['Wheel']);
        expect(nav('solidworks').find((e) => e.action === 'Orbit')?.displayKeys).toEqual(['Middle-drag']);
        expect(nav('tinkercad').find((e) => e.action === 'Orbit')?.displayKeys).toEqual(['Right-drag']);
        expect(nav('tinkercad').find((e) => e.action === 'Pan')?.displayKeys).toEqual(['Middle-drag']);
        expect(nav('touchpad').find((e) => e.action === 'Pan (one finger)')?.displayKeys).toEqual(['One-finger drag']);
        // The sketch tool table flows through unchanged at every style.
        expect(shortcutReferenceEntries('solidworks').filter((e) => e.scopeNote === 'Sketch mode drawing tools')).toHaveLength(
            Object.keys(SKETCH_TOOL_SHORTCUTS).length
        );
    });
});

describe('normalization', () => {
    it('folds case, spacing, and modifier/word aliases while preserving literal punctuation', () => {
        expect(normalizeShortcutText('  Ctrl + Z ')).toBe('ctrl+z');
        expect(normalizeShortcutText('CONTROL+Z')).toBe('ctrl+z');
        expect(normalizeShortcutText('Cmd+Shift+Z')).toBe('cmd+shift+z');
        expect(normalizeShortcutText('Command+Z')).toBe('cmd+z');
        expect(normalizeShortcutText('Meta+Z')).toBe('cmd+z');
        expect(normalizeShortcutText('Option+click')).toBe('alt+click');
        expect(normalizeShortcutText('Return')).toBe('enter');
        expect(normalizeShortcutText('ESC')).toBe('escape');
        expect(normalizeShortcutText('Del')).toBe('delete');
        expect(normalizeShortcutText('/')).toBe('/');
        expect(normalizeShortcutText(' . ')).toBe('.');
        expect(shortcutKeyTokens(['Escape'])).toContain('esc');
        expect(shortcutKeyTokens(['Delete'])).toContain('del');
        expect(shortcutKeyTokens(['Enter'])).toContain('return');
        expect(shortcutKeyTokens(['Ctrl+Z'])).toContain('ctrl+z');
    });
});

describe('search', () => {
    it('restores the current-mode pool (plus shared) for a blank query', () => {
        const docPool = filterShortcutEntries(SHORTCUT_REFERENCE_ENTRIES, docCurrent);
        expect(docPool.every((e) => e.mode !== 'sketch')).toBe(true);
        expect(docPool.filter((e) => e.mode === 'shared')).toHaveLength(2);
        expect(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, '  ', docCurrent)).toEqual(docPool);
        const sketchPool = filterShortcutEntries(SHORTCUT_REFERENCE_ENTRIES, sketchCurrent);
        expect(sketchPool.every((e) => e.mode !== 'document')).toBe(true);
    });
    it('ranks exact key matches before loose label matches', () => {
        // 'f' is the exact Fit key; label matches mentioning f come after.
        const fit = searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'f', docCurrent);
        expect(fit[0]?.action).toBe('Fit view');
        // 'copy' is a loose label search for the G tool in sketch mode.
        const copy = searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'copy', sketchCurrent);
        expect(copy[0]?.action).toContain('Copy');
        // An exact chord beats entries whose labels merely mention undo.
        const undo = searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'ctrl+z', sketchCurrent);
        expect(undo[0]).toMatchObject({ action: 'Undo', mode: 'sketch' });
    });
    it('matches aliases: esc/escape, del/delete, return/enter, control/cmd', () => {
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'esc', sketchCurrent))).toContain(
            'Cancel, clear selection, back to Select'
        );
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'escape', sketchCurrent))).toContain(
            'Cancel, clear selection, back to Select'
        );
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'del', sketchCurrent))).toContain('Delete selection');
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'return', sketchCurrent))).toContain(
            'Finish in-progress entity'
        );
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'control+z', docCurrent))).toContain('Undo');
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'cmd+z', docCurrent))).toContain('Undo');
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'command+z', docCurrent))).toContain('Undo');
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'meta+z', docCurrent))).toContain('Undo');
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'option+click', docCurrent))).toContain(
            'Cycle overlapping faces'
        );
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'ctrl+drag', docCurrent))).toContain('Box select solids');
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'ctrl shift z', docCurrent))).toContain('Redo');
    });
    it('preserves literal punctuation queries: slash, period, plus chords', () => {
        const slash = searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, '/', docCurrent);
        expect(slash[0]?.action).toBe('Search CAD commands');
        const period = searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, '.', docCurrent);
        expect(period[0]?.action).toBe('Fit view');
        const chord = searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'alt+click', docCurrent);
        expect(chord[0]?.action).toBe('Cycle overlapping faces');
    });
    it('finds tool letters in sketch mode and keeps document results out of the current pool', () => {
        const trim = searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 't', sketchCurrent);
        expect(trim[0]?.action).toContain('Trim');
        const inAll = searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'finish', allFromSketch);
        expect(actions(inAll)).toContain('Finish in-progress entity');
        // Document-only actions are absent from the sketch-current pool.
        expect(actions(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'search cad', sketchCurrent))).toEqual([]);
    });
    it('returns no matches for nonsense and groups All results Document/Sketch/Shared', () => {
        expect(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'zzzzqq', allFromSketch)).toEqual([]);
        const groups = groupShortcutReference(searchShortcutReference(SHORTCUT_REFERENCE_ENTRIES, 'escape', allFromSketch));
        expect(groups.map((g) => g.mode)).toEqual(['document', 'sketch']);
        expect(groups.map((g) => g.label)).toEqual(['Document', 'Sketch']);
        const all = groupShortcutReference(SHORTCUT_REFERENCE_ENTRIES);
        expect(all.map((g) => g.mode)).toEqual(['document', 'sketch', 'shared']);
    });
});

describe('panel labels', () => {
    it('separates keyboard bindings from gestures and toolbar controls', () => {
        expect(shortcutKindLabel('keyboard')).toBe('Keyboard');
        expect(shortcutKindLabel('gesture')).toBe('Gesture');
        expect(shortcutKindLabel('control')).toBe('Toolbar control');
        expect(shortcutModeLabel('document')).toBe('Document');
        expect(shortcutModeLabel('sketch')).toBe('Sketch');
        expect(shortcutModeLabel('shared')).toBe('Shared');
    });
    it('explains the active mode/scope in the panel context line', () => {
        expect(shortcutReferenceContextText('document', 'current')).toContain('Showing Document shortcuts (plus shared ones)');
        expect(shortcutReferenceContextText('sketch', 'current')).toContain('Showing Sketch shortcuts (plus shared ones)');
        expect(shortcutReferenceContextText('sketch', 'all')).toBe('Showing Document, Sketch, and Shared shortcuts.');
    });
});

describe('typed-key isolation decision', () => {
    it('closes the panel first on Escape, even from text editing', () => {
        expect(shortcutReferenceKeyDecision({ key: 'Escape' }, false)).toBe('close');
        expect(shortcutReferenceKeyDecision({ key: 'Escape' }, true)).toBe('close');
        expect(shortcutReferenceKeyDecision({ key: 'Esc' }, false)).toBe('close');
    });
    it('stops Tab propagation so focus moves inside the panel without toggling sketch mode', () => {
        expect(shortcutReferenceKeyDecision({ key: 'Tab' }, false)).toBe('stop');
        expect(shortcutReferenceKeyDecision({ key: 'Tab', shiftKey: true }, false)).toBe('stop');
    });
    it('leaves text editing alone (typing and native text undo)', () => {
        expect(shortcutReferenceKeyDecision({ key: 'q' }, true)).toBe('allow');
        expect(shortcutReferenceKeyDecision({ key: 'z', ctrlKey: true }, true)).toBe('allow');
        expect(shortcutReferenceKeyDecision({ key: '/' }, true)).toBe('allow');
    });
    it('stops shortcut keys and modifier chords outside text fields', () => {
        for (const key of ['q', 'f', '/', '.', 'm', 'Delete', 'Backspace', 'Enter']) {
            expect(shortcutReferenceKeyDecision({ key }, false), key).toBe('stop');
        }
        expect(shortcutReferenceKeyDecision({ key: 'z', ctrlKey: true }, false)).toBe('stop');
        expect(shortcutReferenceKeyDecision({ key: 'z', metaKey: true }, false)).toBe('stop');
        expect(shortcutReferenceKeyDecision({ key: 'click', altKey: true }, false)).toBe('stop');
    });
    it('allows scrolling and navigation keys', () => {
        for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp']) {
            expect(shortcutReferenceKeyDecision({ key }, false), key).toBe('allow');
        }
    });
});
