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
import { Tooltip } from './tooltip';
import {
    CLOSED_NUKE_ACTION_MENU,
    closeNukeActionMenu,
    handleNukeActionMenuKey,
    openNukeActionMenu,
    type NukeActionMenuState
} from './nuke-action-menu-model';
import {
    groupNukeAskAiActions,
    isNukeAskAiActionDisabled,
    resolveNukeAskAiIconClass,
    resolveNukeAskAiLabel,
    type NukeAskAiActionLike
} from './nuke-ask-ai-model';

export type { NukeAskAiActionLike } from './nuke-ask-ai-model';

/** Props for {@link NukeAskAiButton}. */
export interface NukeAskAiButtonProps {
    /** Resolved prompt action; when absent the button renders nothing. */
    readonly action?: NukeAskAiActionLike;
    /** Override the visible label; defaults to the action title. */
    readonly label?: string;
    /** Override the shared Tooltip text; defaults to the action description. */
    readonly tooltip?: string;
    /** `secondary` shows the label, `icon` is a compact icon-only control. */
    readonly variant?: 'secondary' | 'icon';
    /** Disable the control even when the action itself is enabled. */
    readonly disabled?: boolean;
    /** Host executor; when absent the button renders nothing. */
    readonly onExecute?: (action: NukeAskAiActionLike) => void;
    /** Extra class on the button. */
    readonly className?: string;
}

/**
 * Presentational "Ask AI" button.
 *
 * The host resolves the neutral prompt-action registry and command
 * availability, then maps the selected action into {@link NukeAskAiActionLike}.
 * With no action or no execute callback the button renders nothing, so builds
 * without the optional AI extension never show an empty control. The action's
 * `disabledReason` fills the disabled Tooltip; no AI or domain module is
 * imported here.
 */
export const NukeAskAiButton: React.FC<NukeAskAiButtonProps> = ({
    action,
    label,
    tooltip,
    variant = 'secondary',
    disabled = false,
    onExecute,
    className
}) => {
    if (action === undefined || onExecute === undefined) {
        return null;
    }
    const visibleLabel = resolveNukeAskAiLabel(action, label) ?? action.title;
    const actionDisabled = isNukeAskAiActionDisabled(action);
    const isDisabled = disabled || actionDisabled;
    const tooltipText = tooltip ?? (actionDisabled ? action.disabledReason : undefined) ?? action.description ?? visibleLabel;
    const buttonClass = variant === 'icon' ? 'nuke-ask-ai-button-icon' : 'nuke-ask-ai-button-secondary';
    return (
        <Tooltip content={tooltipText} position="top">
            <button
                type="button"
                className={`theia-button secondary nuke-ask-ai-button ${buttonClass}${className !== undefined ? ` ${className}` : ''}`}
                aria-label={visibleLabel}
                disabled={isDisabled}
                onClick={() => onExecute(action)}
            >
                <span className={`${resolveNukeAskAiIconClass(action.icon)} nuke-ask-ai-icon`} aria-hidden="true" />
                {variant === 'secondary' && <span className="nuke-ask-ai-label">{visibleLabel}</span>}
            </button>
        </Tooltip>
    );
};

/** Props for {@link NukeAskAiMenu}. */
export interface NukeAskAiMenuProps {
    /** Resolved actions in the host's registry order. */
    readonly actions: readonly NukeAskAiActionLike[];
    /** Trigger text; also the accessible name and Tooltip. Defaults to `Ask AI`. */
    readonly label?: string;
    /** Codicon or domain icon class on the trigger; defaults to the assistant glyph. */
    readonly iconClass?: string;
    /** Show the visible label beside the icon; defaults to true. */
    readonly showLabel?: boolean;
    /** Add a chevron to indicate the trigger opens a list of actions. */
    readonly showChevron?: boolean;
    /** Host executor; when absent the menu renders nothing. */
    readonly onExecute?: (action: NukeAskAiActionLike) => void;
    /** Extra class on the root (spacing for the host toolbar). */
    readonly className?: string;
    readonly placement?: 'top' | 'bottom';
    readonly align?: 'start' | 'end';
}

/**
 * Grouped presentational "Ask AI" menu for host toolbars.
 *
 * Actions are grouped by their `group` field and ordered by group, order,
 * title, and id. Rows whose `disabledReason` is set stay visible and focusable
 * (so the reason is readable) but cannot be executed. Keyboard contract: Enter
 * or Space opens the menu, ArrowDown/ArrowUp open and move between items
 * (wrapping), Home/End jump, Escape closes, outside clicks close, and every
 * close returns focus to the trigger. With no actions or no execute callback
 * the menu renders nothing.
 */
export const NukeAskAiMenu: React.FC<NukeAskAiMenuProps> = ({
    actions,
    label = 'Ask AI',
    iconClass = 'hubot',
    showLabel = true,
    showChevron = false,
    onExecute,
    className,
    placement = 'bottom',
    align = 'end'
}) => {
    const [state, setState] = React.useState<NukeActionMenuState>(CLOSED_NUKE_ACTION_MENU);
    const rootRef = React.useRef<HTMLDivElement>(null);
    const triggerRef = React.useRef<HTMLButtonElement>(null);
    const itemRefs = React.useRef<Map<string, HTMLButtonElement | null>>(new Map());
    const menuId = React.useId();

    const actionKey = actions
        .map(
            (action, index) =>
                `${index}:${action.id}:${action.title}:${action.group ?? ''}:${action.order ?? ''}:${action.disabledReason ?? ''}`
        )
        .join('\u0000');
    const groups = React.useMemo(() => groupNukeAskAiActions(actions), [actionKey]);
    const orderedActions = React.useMemo(() => groups.flatMap((group) => group.actions), [groups]);

    React.useEffect(() => {
        setState(CLOSED_NUKE_ACTION_MENU);
    }, [actionKey]);

    React.useEffect(() => {
        if (!state.open || state.activeIndex < 0) {
            return;
        }
        const active = orderedActions[state.activeIndex];
        if (active !== undefined) {
            itemRefs.current.get(active.id)?.focus();
        }
    }, [state.open, state.activeIndex, orderedActions]);

    const close = React.useCallback(() => {
        const transition = closeNukeActionMenu();
        setState(transition.state);
        if (transition.focus === 'trigger') {
            triggerRef.current?.focus();
        }
    }, []);

    React.useEffect(() => {
        if (!state.open) {
            return undefined;
        }
        const onPointerDown = (event: MouseEvent): void => {
            if (!rootRef.current?.contains(event.target as Node)) {
                close();
            }
        };
        // Theia keybindings can consume Escape before it bubbles through the
        // React root, so close from the capture phase while the menu is open.
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            close();
        };
        document.addEventListener('mousedown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
            document.removeEventListener('mousedown', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown, true);
        };
    }, [state.open, close]);

    if (actions.length === 0 || onExecute === undefined) {
        return null;
    }

    const open = (edge: 'first' | 'last' = 'first'): void => {
        setState(openNukeActionMenu(orderedActions.length, edge).state);
    };

    const toggle = (): void => {
        if (state.open) {
            close();
        } else {
            open();
        }
    };

    const onTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            open(event.key === 'ArrowUp' ? 'last' : 'first');
        }
    };

    const onRootKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        const transition = handleNukeActionMenuKey(state, event.key, orderedActions.length);
        if (transition === undefined) {
            return;
        }
        event.preventDefault();
        if (event.key === 'Escape') {
            event.stopPropagation();
        }
        setState(transition.state);
        if (transition.focus === 'trigger') {
            triggerRef.current?.focus();
        }
    };

    const execute = (action: NukeAskAiActionLike): void => {
        if (isNukeAskAiActionDisabled(action)) {
            return;
        }
        close();
        onExecute(action);
    };

    return (
        <div ref={rootRef} className={`nuke-ask-ai-menu${className !== undefined ? ` ${className}` : ''}`} onKeyDown={onRootKeyDown}>
            <Tooltip content={label} position="bottom">
                <button
                    ref={triggerRef}
                    type="button"
                    className={`theia-button secondary nuke-ask-ai-menu-trigger${showLabel ? '' : ' nuke-ask-ai-menu-trigger-icon-only'}${showChevron ? ' nuke-ask-ai-menu-trigger-with-chevron' : ''}`}
                    aria-label={label}
                    aria-haspopup="menu"
                    aria-expanded={state.open}
                    aria-controls={state.open ? menuId : undefined}
                    onClick={toggle}
                    onKeyDown={onTriggerKeyDown}
                >
                    <span className={`${resolveNukeAskAiIconClass(iconClass)} nuke-ask-ai-icon`} aria-hidden="true" />
                    {showLabel && <span className="nuke-ask-ai-menu-label">{label}</span>}
                    {showChevron && <span className="codicon codicon-chevron-down nuke-ask-ai-menu-chevron" aria-hidden="true" />}
                </button>
            </Tooltip>
            {state.open && (
                <div
                    id={menuId}
                    className={`nuke-ask-ai-menu-popup nuke-ask-ai-menu-popup-${placement} nuke-ask-ai-menu-popup-${align}`}
                    role="menu"
                    aria-label={label}
                >
                    {groups.map((group) => (
                        <div key={group.key} className="nuke-ask-ai-menu-group" role="group" aria-label={group.label}>
                            <div className="nuke-ask-ai-menu-group-label" aria-hidden="true">
                                {group.label}
                            </div>
                            {group.actions.map((action) => {
                                const actionDisabled = isNukeAskAiActionDisabled(action);
                                const orderedIndex = orderedActions.indexOf(action);
                                return (
                                    <button
                                        key={action.id}
                                        ref={(element) => {
                                            itemRefs.current.set(action.id, element);
                                        }}
                                        type="button"
                                        className={`nuke-ask-ai-menu-item${actionDisabled ? ' is-disabled' : ''}`}
                                        role="menuitem"
                                        tabIndex={-1}
                                        aria-disabled={actionDisabled ? true : undefined}
                                        onFocus={() => {
                                            if (orderedIndex >= 0) {
                                                setState((previous) => ({ ...previous, activeIndex: orderedIndex }));
                                            }
                                        }}
                                        onClick={() => execute(action)}
                                    >
                                        {action.icon !== undefined && (
                                            <span
                                                className={`${resolveNukeAskAiIconClass(action.icon)} nuke-ask-ai-menu-item-icon`}
                                                aria-hidden="true"
                                            />
                                        )}
                                        <span className="nuke-ask-ai-menu-item-body">
                                            <span className="nuke-ask-ai-menu-item-label">{action.title}</span>
                                            {action.description !== undefined && (
                                                <span className="nuke-ask-ai-menu-item-description">{action.description}</span>
                                            )}
                                            {actionDisabled && (
                                                <span className="nuke-ask-ai-menu-item-disabled-reason">{action.disabledReason}</span>
                                            )}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};
