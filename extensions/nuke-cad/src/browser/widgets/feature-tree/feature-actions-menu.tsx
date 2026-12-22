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

import * as React from '@theia/core/shared/react';
import * as ReactDOM from '@theia/core/shared/react-dom';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import { handleNukeActionMenuKey } from 'nuke-essentials/lib/theme/browser/components/nuke-action-menu-model';
import './feature-actions-menu.css';

interface FeatureActionsMenuProps {
    readonly name: string;
    readonly suppressed: boolean;
    readonly isFirst: boolean;
    readonly isLast: boolean;
    readonly filtered: boolean;
    readonly onRename: () => void;
    readonly onToggleSuppressed: () => void;
    readonly onMoveUp: () => void;
    readonly onMoveDown: () => void;
    readonly onDelete: () => void;
}

/** Use the shared action menu's keyboard model and render outside the scrolling sidebar. */
export function FeatureActionsMenu(props: FeatureActionsMenuProps): React.ReactElement {
    const [openAt, setOpenAt] = React.useState<'first' | 'last'>();
    const trigger = React.useRef<HTMLButtonElement>(null);
    const menu = React.useRef<HTMLDivElement>(null);
    const menuId = React.useId();
    const label = `More actions for ${props.name}`;

    const close = React.useCallback(() => {
        setOpenAt(undefined);
        trigger.current?.focus({ preventScroll: true });
    }, []);

    React.useLayoutEffect(() => {
        const anchor = trigger.current;
        const popup = menu.current;
        if (!openAt || !anchor || !popup) {
            return;
        }
        const position = (): void => {
            const rect = anchor.getBoundingClientRect();
            const top =
                rect.bottom + 4 + popup.offsetHeight <= window.innerHeight - 8 ? rect.bottom + 4 : rect.top - popup.offsetHeight - 4;
            popup.style.top = `${Math.max(8, top)}px`;
            popup.style.left = `${Math.max(8, Math.min(rect.right, window.innerWidth - 8) - popup.offsetWidth)}px`;
        };
        const enabledItems = (): HTMLButtonElement[] => Array.from(popup.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const onPointerDown = (event: PointerEvent): void => {
            if (!popup.contains(event.target as Node) && !anchor.contains(event.target as Node)) {
                close();
            }
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            // Capture Escape before the workbench handles it. For Tab, resume native traversal from the trigger.
            if (event.key === 'Tab') {
                close();
                return;
            }
            const buttons = enabledItems();
            const activeIndex = buttons.findIndex((button) => button === document.activeElement);
            const next = handleNukeActionMenuKey({ open: true, activeIndex }, event.key, buttons.length);
            if (!next) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (next.focus === 'trigger') {
                close();
            } else {
                buttons[next.state.activeIndex]?.focus();
            }
        };

        position();
        const buttons = enabledItems();
        buttons[openAt === 'last' ? buttons.length - 1 : 0].focus();
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('scroll', position, true);
        window.addEventListener('resize', position);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('scroll', position, true);
            window.removeEventListener('resize', position);
        };
    }, [openAt, close]);

    const item = (text: string, icon: string, run: () => void, disabled = false): React.ReactElement => (
        <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="nuke-action-menu-item"
            disabled={disabled}
            aria-describedby={disabled && props.filtered ? `${menuId}-reason` : undefined}
            onClick={() => {
                close();
                run();
            }}
        >
            <span aria-hidden="true" className={`codicon codicon-${icon}`} />
            {text}
        </button>
    );

    return (
        <>
            <Tooltip content={label} position="left">
                <button
                    ref={trigger}
                    type="button"
                    className="feature-tree-more"
                    aria-label={label}
                    aria-haspopup="menu"
                    aria-expanded={!!openAt}
                    aria-controls={openAt ? menuId : undefined}
                    onClick={(event) => {
                        event.stopPropagation();
                        setOpenAt(openAt ? undefined : 'first');
                    }}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                            event.preventDefault();
                            setOpenAt(event.key === 'ArrowUp' ? 'last' : 'first');
                        }
                    }}
                >
                    <span aria-hidden="true" className="codicon codicon-ellipsis" />
                </button>
            </Tooltip>
            {openAt &&
                ReactDOM.createPortal(
                    <div
                        ref={menu}
                        id={menuId}
                        role="menu"
                        aria-label={label}
                        className="nuke-action-menu-popup feature-tree-actions-menu"
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => event.stopPropagation()}
                    >
                        {item('Rename', 'edit', props.onRename)}
                        {item(
                            props.suppressed ? 'Unsuppress' : 'Suppress',
                            props.suppressed ? 'eye' : 'eye-closed',
                            props.onToggleSuppressed
                        )}
                        {item('Move up', 'arrow-up', props.onMoveUp, props.filtered || props.isFirst)}
                        {item('Move down', 'arrow-down', props.onMoveDown, props.filtered || props.isLast)}
                        {props.filtered && (
                            <span id={`${menuId}-reason`} className="nuke-action-menu-item-description">
                                Reset filters to reorder features.
                            </span>
                        )}
                        <div role="separator" />
                        {item('Delete', 'trash', props.onDelete)}
                    </div>,
                    document.body
                )}
        </>
    );
}
