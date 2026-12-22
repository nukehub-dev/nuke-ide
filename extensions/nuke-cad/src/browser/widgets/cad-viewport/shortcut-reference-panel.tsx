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
 * Read-only searchable keyboard-shortcut reference panel, adapting the
 * sketch shortcuts popover's draggable shell for both document and sketch
 * modes. Selecting a row runs nothing. The panel focuses its search field on
 * open, clears the previous query by remounting (the host renders it only
 * while open), isolates typed keys so viewport shortcuts never fire while it
 * is open, and returns focus to the element that opened it (or the viewport)
 * on close.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import * as React from '@theia/core/shared/react';
import { NukePanel, NukeSearchInput } from 'nuke-essentials/lib/theme/browser/components';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import { headerRegionTarget, useDraggablePanel } from './draggable-panel';
import type { DraggablePanelApi } from './draggable-panel';
import type { NavigationStyle } from './navigation-styles';
import {
    groupShortcutReference,
    searchShortcutReference,
    shortcutKindLabel,
    shortcutModeLabel,
    shortcutReferenceContextText,
    shortcutReferenceEntries,
    shortcutReferenceKeyDecision,
    type ShortcutReferenceScope
} from './shortcut-reference-model';

const header = headerRegionTarget('.nuke-panel-header');

export interface ShortcutReferencePanelProps {
    /** Active editor mode at open time; the default scope and its recomputation source. */
    readonly currentMode: 'document' | 'sketch';
    /** Navigation style whose mouse gestures are listed (defaults to Orbit). */
    readonly navigationStyle?: NavigationStyle;
    /** Optional host-owned drag state (same `useDraggablePanel` the sketch popovers use). */
    readonly drag?: DraggablePanelApi;
    /** Close request (Escape or the panel close button). The host owns focus return. */
    readonly onClose: () => void;
    readonly className?: string;
}

function isTextEditingTarget(target: EventTarget | null): boolean {
    return (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
    );
}

export function ShortcutReferencePanel(props: ShortcutReferencePanelProps): React.ReactElement {
    const [query, setQuery] = React.useState('');
    const [scope, setScope] = React.useState<ShortcutReferenceScope>('current');
    const rootRef = React.useRef<HTMLDivElement>(null);
    const fallbackDrag = useDraggablePanel({ canDrag: header, canResetFrom: header });
    const drag = props.drag ?? fallbackDrag;

    const entries = React.useMemo(() => shortcutReferenceEntries(props.navigationStyle ?? 'orbit'), [props.navigationStyle]);
    const results = React.useMemo(
        () => searchShortcutReference(entries, query, { currentMode: props.currentMode, scope }),
        [entries, query, props.currentMode, scope]
    );
    const groups = React.useMemo(() => groupShortcutReference(results), [results]);

    const focusInput = React.useCallback((): void => {
        rootRef.current?.querySelector<HTMLInputElement>('.nuke-search-input-field')?.focus();
    }, []);

    // Focus the search field on open and capture the trigger so closing returns
    // focus to it (or the viewport when the trigger is gone). The host remounts
    // per open, so a fresh mount also clears the previous query.
    React.useEffect(() => {
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const panelRoot = rootRef.current;
        const fallbackFocus = panelRoot?.closest<HTMLElement>('.cad-viewport') ?? null;
        focusInput();
        return () => {
            const target = previous !== null && previous.isConnected ? previous : fallbackFocus;
            if (target === null || !target.isConnected) {
                return;
            }
            window.requestAnimationFrame(() => {
                const active = document.activeElement;
                if (
                    active === null ||
                    active === document.body ||
                    active === document.documentElement ||
                    (panelRoot !== null && panelRoot.contains(active))
                ) {
                    target.focus({ preventScroll: true });
                }
            });
        };
    }, [focusInput]);

    // Typed-key isolation: Escape closes this panel only (stopping before any
    // viewport/sketch/document Escape handler); shortcut keys typed while focus
    // is on a panel control never reach the viewport dispatchers; Tab keeps its
    // native focus movement, and text editing in the search field is untouched.
    React.useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            const root = rootRef.current;
            const target = event.target;
            if (root === null || !(target instanceof Node) || !root.contains(target)) {
                return;
            }
            const decision = shortcutReferenceKeyDecision(event, isTextEditingTarget(target));
            if (decision === 'close') {
                event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation();
                props.onClose();
            } else if (decision === 'stop') {
                // Preserve the default action (Tab moves focus, focused buttons
                // still activate) while keeping viewport shortcuts out.
                event.stopPropagation();
                event.stopImmediatePropagation();
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [props.onClose]);

    const assignRef = (element: HTMLDivElement | null): void => {
        rootRef.current = element;
        drag.panelRef(element);
    };

    const currentLabel = props.currentMode === 'document' ? 'Document' : 'Sketch';

    return (
        <div
            ref={assignRef}
            {...drag.handleProps}
            onPointerDown={(event) => {
                drag.handleProps.onPointerDown(event);
                // Outside-pointerdown closers must not dismiss the panel while dragging it.
                event.stopPropagation();
            }}
            className={`cad-sketch-draggable cad-shortcut-reference-panel${props.className !== undefined ? ` ${props.className}` : ''}`}
            style={drag.style}
            role="dialog"
            aria-label="Keyboard Shortcuts"
        >
            <NukePanel title="Keyboard Shortcuts" onClose={props.onClose} bodyClassName="cad-shortcut-reference-body">
                <div className="cad-shortcut-reference-controls">
                    <NukeSearchInput
                        value={query}
                        onChange={setQuery}
                        placeholder="Search shortcuts…"
                        ariaLabel="Search keyboard shortcuts"
                        className="cad-shortcut-reference-search"
                    />
                    <div className="cad-shortcut-reference-scope" role="group" aria-label="Shortcut scope">
                        <Tooltip content={`Show ${currentLabel} shortcuts plus shared ones`} position="bottom">
                            <button
                                type="button"
                                className={`theia-button secondary cad-shortcut-reference-scope-button${scope === 'current' ? ' active' : ''}`}
                                aria-pressed={scope === 'current'}
                                onClick={() => setScope('current')}
                            >
                                Current mode
                            </button>
                        </Tooltip>
                        <Tooltip content="Show Document, Sketch, and Shared shortcuts" position="bottom">
                            <button
                                type="button"
                                className={`theia-button secondary cad-shortcut-reference-scope-button${scope === 'all' ? ' active' : ''}`}
                                aria-pressed={scope === 'all'}
                                onClick={() => setScope('all')}
                            >
                                All
                            </button>
                        </Tooltip>
                    </div>
                </div>
                <p className="cad-shortcut-reference-context">{shortcutReferenceContextText(props.currentMode, scope)}</p>
                <div className="cad-shortcut-reference-results">
                    {results.length === 0 ? (
                        <div className="cad-shortcut-reference-empty" role="status">
                            <span>No shortcuts match</span>
                            <button
                                type="button"
                                className="theia-button secondary cad-shortcut-reference-clear"
                                onClick={() => {
                                    setQuery('');
                                    focusInput();
                                }}
                            >
                                Clear search
                            </button>
                        </div>
                    ) : (
                        groups.map((group) => (
                            <div key={group.mode} className="cad-sketch-shortcuts-section cad-shortcut-reference-section">
                                <div className="cad-sketch-shortcuts-title cad-shortcut-reference-title" role="heading" aria-level={3}>
                                    {group.label}
                                </div>
                                {group.entries.map((entry) => (
                                    <div
                                        key={`${entry.mode}:${entry.action}`}
                                        className="cad-sketch-shortcuts-row cad-shortcut-reference-row"
                                    >
                                        <span className="cad-sketch-shortcuts-key cad-shortcut-reference-key">
                                            {entry.displayKeys.join(' · ')}
                                        </span>
                                        <span className="cad-shortcut-reference-action">
                                            {entry.action}
                                            <span className="cad-shortcut-reference-scope-note"> — {entry.scopeNote}</span>
                                        </span>
                                        {entry.kind !== 'keyboard' && (
                                            <span className="cad-shortcut-reference-kind">{shortcutKindLabel(entry.kind)}</span>
                                        )}
                                        {scope === 'all' && (
                                            <span className="cad-shortcut-reference-badge">{shortcutModeLabel(entry.mode)}</span>
                                        )}
                                    </div>
                                ))}
                            </div>
                        ))
                    )}
                </div>
            </NukePanel>
        </div>
    );
}
