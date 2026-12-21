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
 * CAD command search: a floating launcher over the viewport canvas plus its
 * popover.
 *
 * Filters the shared CAD command registry (including the menu-only tails) and
 * runs the chosen action on Enter/click. Disabled rows stay listed, state why
 * they cannot run, and are inert. Escape closes the popover. Tab reaches
 * the history and pin controls before leaving the popover. The launcher sits
 * bottom-left, outside the document toolbar, so a dense ribbon never pushes a
 * section under the trigger; the popover is absolutely positioned against the
 * viewport overlay — never portaled.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import * as React from '@theia/core/shared/react';
import { NukeSearchInput } from 'nuke-essentials/lib/theme/browser/components';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import { CAD_COMMAND_IDS } from '../../cad-command-registry';
import { cadCommandSearchRows, recentCadCommandIds, type CadCommandSearchAction } from './cad-command-search-model';

const historyKey = 'nuke-cad.recentCommands';

/** The toolbar unmounts during sketching. Keep IDs for this window through those transitions. */
export function useRecentCadCommands() {
    const [ids, setIds] = React.useState<string[]>(() => {
        try {
            return recentCadCommandIds(JSON.parse(window.sessionStorage.getItem(historyKey) ?? '[]'), CAD_COMMAND_IDS);
        } catch {
            return [];
        }
    });
    const update = (next: string[]): void => {
        setIds(next);
        try {
            if (next.length) {
                window.sessionStorage.setItem(historyKey, JSON.stringify(next));
            } else {
                window.sessionStorage.removeItem(historyKey);
            }
        } catch {
            // Storage can be unavailable. The current toolbar still has its in-memory history.
        }
    };
    return { ids, remember: (id: string) => update(recentCadCommandIds([id, ...ids], CAD_COMMAND_IDS)), clear: () => update([]) };
}

interface CommandListProps {
    readonly actions: readonly CadCommandSearchAction[];
    readonly recentIds: readonly string[];
    readonly onClearRecent: () => void;
    readonly onTogglePin: (id: string) => void;
}

export interface CadCommandSearchProps extends CommandListProps {
    readonly open: boolean;
    readonly onClose: () => void;
}

export interface CadCommandSearchLauncherProps extends CommandListProps {
    /** A task panel/dialog/pick mode owns the keyboard: `/` and the popover stay inert. */
    readonly blocked: boolean;
    /** Optional controls rendered in the same floating pill row, for example the NukeAI menu. */
    readonly children?: React.ReactNode;
}

/** Marks the launcher trigger so the outside-pointerdown closer ignores it (its click toggles). */
export const CAD_COMMAND_SEARCH_TRIGGER_ATTRIBUTE = 'data-cad-command-search-trigger';

/** True for controls that own their keystrokes (`/` must type, never open search). */
function isTextEntryTarget(target: EventTarget | null): boolean {
    return (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
    );
}

/**
 * Floating command-search launcher over the viewport canvas (bottom-left).
 *
 * Deliberately outside the document toolbar: a dense ribbon can then never
 * slide a section underneath the trigger. `/` still opens the same popover in
 * document mode, with the same text-field/task-panel guards.
 */
export function CadCommandSearchLauncher(props: CadCommandSearchLauncherProps): React.ReactElement {
    const [open, setOpen] = React.useState(false);
    const close = React.useCallback(() => setOpen(false), []);

    // A task panel/dialog/pick mode that starts while the popover is open owns
    // the keyboard next: get the search card out of its way.
    React.useEffect(() => {
        if (props.blocked) {
            setOpen(false);
        }
    }, [props.blocked]);

    // Document-mode `/` shortcut. Window bubble phase is enough: `/` has no
    // viewport/Theia binding to pre-empt, and the guards keep it out of every
    // input. `blocked` covers the task panel/dialog/pick/measure states the
    // viewport host owns.
    React.useEffect(() => {
        const onSearchKey = (event: KeyboardEvent): void => {
            if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
                return;
            }
            const target = event.target;
            // Only inside this CAD viewport: another editor or a non-text
            // control elsewhere must keep its own `/` key.
            if (!(target instanceof Element) || target.closest('.cad-viewport') === null) {
                return;
            }
            if (isTextEntryTarget(target) || open || props.blocked) {
                return;
            }
            event.preventDefault();
            setOpen(true);
        };
        window.addEventListener('keydown', onSearchKey);
        return () => window.removeEventListener('keydown', onSearchKey);
    }, [open, props.blocked]);

    return (
        <>
            <div className="cad-command-search-launcher">
                <Tooltip content="Search CAD commands (/)" position="top">
                    <button
                        type="button"
                        className="cad-command-search-trigger"
                        aria-label="Search CAD commands"
                        aria-haspopup="dialog"
                        aria-expanded={open}
                        {...{ [CAD_COMMAND_SEARCH_TRIGGER_ATTRIBUTE]: '' }}
                        onMouseDown={(event) => {
                            // Keep focus inside the card until the toggle click closes it.
                            if (open) {
                                event.preventDefault();
                            }
                        }}
                        onClick={() => setOpen((current) => !current)}
                    >
                        <span className="codicon codicon-search" />
                        <span className="cad-command-search-trigger-label">Search</span>
                        <kbd className="cad-command-search-trigger-key" aria-hidden="true">
                            /
                        </kbd>
                    </button>
                </Tooltip>
                {props.children}
            </div>
            <CadCommandSearch
                open={open}
                actions={props.actions}
                recentIds={props.recentIds}
                onClearRecent={props.onClearRecent}
                onTogglePin={props.onTogglePin}
                onClose={close}
            />
        </>
    );
}

export function CadCommandSearch(props: CadCommandSearchProps): React.ReactElement | null {
    const [query, setQuery] = React.useState('');
    const [activeId, setActiveId] = React.useState<string>();
    const rootRef = React.useRef<HTMLDivElement>(null);
    const focusInput = (): void => rootRef.current?.querySelector<HTMLInputElement>('.nuke-search-input-field')?.focus();
    const matches = React.useMemo(
        () => (props.open ? cadCommandSearchRows(props.actions, query, props.recentIds) : []),
        [props.open, props.actions, query, props.recentIds]
    );
    const index = Math.max(
        0,
        matches.findIndex((row) => row.action.id === activeId)
    );
    const active = matches[index]?.action;
    React.useLayoutEffect(() => {
        if (index === 0) {
            rootRef.current?.querySelector('.cad-command-search-results')?.scrollTo(0, 0);
        } else {
            rootRef.current?.querySelector('.cad-command-search-item.active')?.scrollIntoView({ block: 'nearest' });
        }
    }, [index, active?.id]);

    const runAction = React.useCallback(
        (action: CadCommandSearchAction | undefined): void => {
            if (action === undefined || action.disabled === true) {
                return;
            }
            // The row unmounts with the popover, so the browser would leave
            // focus on <body>. Viewport-scoped keys (Escape ending Measure,
            // F fitting, sketch tool keys) would then be ignored. Focus the
            // viewport before running the action; a dialog opened by the
            // action takes focus back when it mounts.
            const viewport = rootRef.current?.closest<HTMLElement>('.cad-viewport');
            // Close first: the action may open a feature dialog that owns focus
            // and Escape from here on.
            props.onClose();
            viewport?.focus({ preventScroll: true });
            action.onClick();
        },
        [props.onClose]
    );

    // Every open starts a fresh query and puts the caret in the search field.
    React.useEffect(() => {
        if (!props.open) {
            return;
        }
        setQuery('');
        setActiveId(undefined);
        focusInput();
    }, [props.open]);

    // Window CAPTURE phase: claim navigation/Enter/Escape/Tab before the
    // viewport's capture handler and Theia's keybinding registry see them.
    React.useEffect(() => {
        if (!props.open) {
            return undefined;
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (!(event.target instanceof Node && rootRef.current?.contains(event.target))) {
                return;
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                props.onClose();
                rootRef.current?.closest('.cad-viewport')?.querySelector<HTMLButtonElement>('.cad-command-search-trigger')?.focus();
                return;
            }
            if (event.key === 'Tab') {
                event.stopPropagation();
                return;
            }
            if (!(event.target instanceof HTMLInputElement)) {
                return;
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                if (matches.length === 0) {
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                const delta = event.key === 'ArrowDown' ? 1 : -1;
                setActiveId(matches[(index + delta + matches.length) % matches.length].action.id);
                return;
            }
            if (event.key === 'Enter') {
                // The search owns Enter even on a disabled/no-match selection:
                // never let it fall through to a default button or Theia.
                event.preventDefault();
                event.stopPropagation();
                if (active === undefined || active.disabled === true) {
                    return;
                }
                runAction(active);
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [props.open, props.onClose, matches, index, active, runAction]);

    // Pointerdown outside the card closes it; the toolbar trigger is excluded
    // because its own click toggles (closing on pointerdown first would make the
    // following click reopen it).
    React.useEffect(() => {
        if (!props.open) {
            return undefined;
        }
        const onPointerDown = (event: PointerEvent): void => {
            const target = event.target;
            if (target instanceof Node && rootRef.current?.contains(target) === true) {
                return;
            }
            if (target instanceof Element && target.closest(`[${CAD_COMMAND_SEARCH_TRIGGER_ATTRIBUTE}]`) !== null) {
                return;
            }
            props.onClose();
        };
        document.addEventListener('pointerdown', onPointerDown);
        return () => document.removeEventListener('pointerdown', onPointerDown);
    }, [props.open, props.onClose]);

    if (!props.open) {
        return null;
    }

    return (
        <div
            ref={rootRef}
            className="cad-command-search-popover"
            role="dialog"
            aria-label="Search CAD commands"
            onBlur={(event) => {
                if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
                    props.onClose();
                }
            }}
        >
            <div className="cad-command-search-header">
                <NukeSearchInput
                    value={query}
                    onChange={(value) => {
                        setQuery(value);
                        setActiveId(undefined);
                    }}
                    placeholder="Search CAD commands…"
                    ariaLabel="Search CAD commands"
                    className="cad-command-search-input"
                />
                {!query.trim() && props.recentIds.length > 0 && (
                    <button
                        type="button"
                        className="cad-command-search-clear"
                        onClick={() => {
                            setActiveId(undefined);
                            props.onClearRecent();
                            focusInput();
                        }}
                    >
                        Clear recent
                    </button>
                )}
            </div>
            <div className="cad-command-search-results" role="group" aria-label="CAD commands">
                {matches.length === 0 && <div className="cad-command-search-empty">No matching commands</div>}
                {matches.map(({ action, heading }) => {
                    const pinLabel = action.pinned ? 'Unpin from toolbar' : 'Pin to toolbar';
                    return (
                        <React.Fragment key={action.id}>
                            {heading && <div className="cad-command-search-heading">{heading}</div>}
                            <div className="cad-command-search-row" onMouseMove={() => setActiveId(action.id)}>
                                <button
                                    type="button"
                                    tabIndex={-1}
                                    aria-current={action === active}
                                    className={`cad-command-search-item${action === active ? ' active' : ''}`}
                                    disabled={action.disabled === true}
                                    onClick={() => runAction(action)}
                                >
                                    <span className={`codicon ${action.icon} cad-command-search-icon`} aria-hidden="true" />
                                    <span className="cad-command-search-text">
                                        <span className="cad-command-search-label">{action.label}</span>
                                        {action.disabled === true && action.disabledReason !== undefined && (
                                            <span className="cad-command-search-reason">{action.disabledReason}</span>
                                        )}
                                    </span>
                                    <span className="cad-command-search-group">{action.group}</span>
                                </button>
                                {action.transient !== true && (
                                    <Tooltip content={pinLabel} position="left">
                                        <button
                                            type="button"
                                            className="cad-command-search-pin"
                                            tabIndex={action === active ? 0 : -1}
                                            aria-pressed={!!action.pinned}
                                            aria-label={`${pinLabel} — ${action.label}`}
                                            onClick={() => {
                                                setActiveId(action.id);
                                                props.onTogglePin(action.id);
                                                focusInput();
                                            }}
                                        >
                                            <span
                                                className={`codicon ${action.pinned ? 'codicon-pinned' : 'codicon-pin'}`}
                                                aria-hidden="true"
                                            />
                                        </button>
                                    </Tooltip>
                                )}
                            </div>
                        </React.Fragment>
                    );
                })}
            </div>
        </div>
    );
}
