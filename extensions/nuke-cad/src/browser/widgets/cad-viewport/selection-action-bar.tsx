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
 * Props-only contextual selection-action bar.
 *
 * Consumes an immutable {@link SelectionActionBarModel} from
 * `selection-actions-model.ts`, renders at most three primary buttons plus an
 * optional More overflow control, and reports activation through callbacks.
 * The component owns only transient roving focus and More-popover state; it
 * never touches the document store, selection, camera, or history.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import * as React from '@theia/core/shared/react';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components/tooltip';
import {
    resolveSelectionActionBarKey,
    type SelectionActionAnchor,
    type SelectionActionBarModel,
    type SelectionActionDescriptor,
    type SelectionActionMoreDescriptor
} from './selection-actions-model';

/** Stable class names expected by the viewport overlay stylesheet. */
export const SELECTION_ACTION_BAR_CLASSES = {
    root: 'cad-selection-action-bar',
    compact: 'cad-selection-action-bar-compact',
    anchorPointer: 'cad-selection-action-bar-pointer',
    anchorBox: 'cad-selection-action-bar-box',
    primary: 'cad-selection-action-bar-primary',
    action: 'cad-selection-action-button',
    actionDisabled: 'cad-selection-action-button-disabled',
    actionIcon: 'cad-selection-action-icon',
    actionLabel: 'cad-selection-action-label',
    more: 'cad-selection-action-more',
    moreMenu: 'cad-selection-action-bar-more-menu'
} as const;

/** Payload passed to `onMore`/`renderMoreMenu` when More is activated. */
export interface SelectionActionBarMoreRequest {
    readonly more: SelectionActionMoreDescriptor;
    readonly actions: readonly SelectionActionDescriptor[];
    readonly overflowActions: readonly SelectionActionDescriptor[];
    readonly anchor?: SelectionActionAnchor;
    readonly close: () => void;
}

/** Props for {@link SelectionActionBar}. */
export interface SelectionActionBarProps {
    readonly model: SelectionActionBarModel;
    /** Called for an enabled primary action; disabled actions are never activated. */
    readonly onActivate: (action: SelectionActionDescriptor) => void;
    /** Optional callback invoked when More is activated (e.g. open the existing context menu). */
    readonly onMore?: (request: SelectionActionBarMoreRequest) => void;
    /** Optional inline overflow menu renderer; receives the overflow actions and a close callback. */
    readonly renderMoreMenu?: (request: SelectionActionBarMoreRequest) => React.ReactNode;
    /** Escape/dismiss callback; the host hides the bar and restores focus without scrolling. */
    readonly onDismiss?: () => void;
    /** Controlled More menu state; when omitted the component tracks it locally. */
    readonly moreOpen?: boolean;
    readonly onMoreOpenChange?: (open: boolean) => void;
    /** Extra class on the toolbar root. */
    readonly className?: string;
    readonly style?: React.CSSProperties;
    /** Accessible toolbar label; defaults to `Selection actions`. */
    readonly ariaLabel?: string;
    /** Narrow-pane presentation modifier; CSS may hide labels while aria-label remains. */
    readonly compact?: boolean;
}

function actionTooltip(action: SelectionActionDescriptor): string {
    return action.enabled ? action.tooltip : (action.disabledReason ?? action.tooltip);
}

function actionAriaLabel(action: SelectionActionDescriptor): string {
    return action.enabled ? action.accessibleLabel : `${action.accessibleLabel} — ${action.disabledReason ?? action.tooltip}`;
}

/**
 * Contextual action bar consuming the pure selection-actions model. Primary
 * actions are limited to the model's first three; More exposes overflow via
 * callback or an optional inline menu. Roving keyboard navigation follows
 * {@link resolveSelectionActionBarKey} (arrows/Home/End, Enter/Space, Escape).
 */
export function SelectionActionBar(props: SelectionActionBarProps): React.ReactElement | null {
    const { model, onActivate } = props;
    const primaryActions = model.visible ? model.primaryActions.slice(0, 3) : [];
    const more = model.visible ? model.more : undefined;
    const itemRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
    const [activeIndex, setActiveIndex] = React.useState(0);
    const [internalMoreOpen, setInternalMoreOpen] = React.useState(false);
    const controlledMoreOpen = props.moreOpen;
    const moreOpen = controlledMoreOpen !== undefined ? controlledMoreOpen : internalMoreOpen;
    const setMoreOpen = React.useCallback(
        (open: boolean): void => {
            if (controlledMoreOpen === undefined) {
                setInternalMoreOpen(open);
            }
            props.onMoreOpenChange?.(open);
        },
        [controlledMoreOpen, props.onMoreOpenChange]
    );

    const itemCount = primaryActions.length + (more !== undefined ? 1 : 0);
    React.useEffect(() => {
        setActiveIndex((current) => Math.min(Math.max(current, 0), Math.max(itemCount - 1, 0)));
    }, [itemCount]);

    // A new selection/action model starts a fresh bar; keep the overflow closed
    // and focus target valid without touching document or camera state.
    React.useEffect(() => {
        setActiveIndex(0);
        if (controlledMoreOpen === undefined) {
            setInternalMoreOpen(false);
        }
    }, [model.selectionKey]);

    const focusItem = React.useCallback((index: number): void => {
        const target = itemRefs.current[index];
        target?.focus({ preventScroll: true });
    }, []);

    const closeMore = React.useCallback((): void => {
        setMoreOpen(false);
    }, [setMoreOpen]);

    const moreRequest = React.useCallback((): SelectionActionBarMoreRequest | undefined => {
        if (more === undefined) {
            return undefined;
        }
        return {
            more,
            actions: model.actions,
            overflowActions: model.overflowActions,
            ...(model.anchor !== undefined ? { anchor: model.anchor } : {}),
            close: closeMore
        };
    }, [closeMore, model.actions, model.anchor, model.overflowActions, more]);

    const activateMore = React.useCallback((): void => {
        const request = moreRequest();
        if (request === undefined) {
            return;
        }
        if (props.renderMoreMenu !== undefined) {
            setMoreOpen(!moreOpen);
        }
        props.onMore?.(request);
    }, [moreOpen, moreRequest, props.onMore, props.renderMoreMenu, setMoreOpen]);

    const activate = React.useCallback(
        (action: SelectionActionDescriptor): void => {
            if (!action.enabled) {
                return;
            }
            onActivate(action);
        },
        [onActivate]
    );

    const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        const effect = resolveSelectionActionBarKey(event.key, activeIndex, itemCount);
        if (effect.kind === 'unhandled') {
            return;
        }
        event.preventDefault();
        if (effect.kind === 'focus') {
            setActiveIndex(effect.index);
            focusItem(effect.index);
            return;
        }
        if (effect.kind === 'activate') {
            if (effect.index < primaryActions.length) {
                activate(primaryActions[effect.index]);
            } else if (effect.index === primaryActions.length) {
                activateMore();
            }
            return;
        }
        if (moreOpen) {
            setMoreOpen(false);
            focusItem(primaryActions.length);
        } else {
            event.stopPropagation();
            props.onDismiss?.();
        }
    };

    if (!model.visible || (primaryActions.length === 0 && more === undefined)) {
        return null;
    }

    const anchorClass =
        model.anchor?.kind === 'pointer'
            ? SELECTION_ACTION_BAR_CLASSES.anchorPointer
            : model.anchor?.kind === 'box'
              ? SELECTION_ACTION_BAR_CLASSES.anchorBox
              : undefined;
    const rootClassName = [
        SELECTION_ACTION_BAR_CLASSES.root,
        props.compact === true ? SELECTION_ACTION_BAR_CLASSES.compact : undefined,
        anchorClass,
        props.className
    ]
        .filter((value): value is string => value !== undefined && value.length > 0)
        .join(' ');

    const renderPrimaryAction = (action: SelectionActionDescriptor, index: number): React.ReactElement => (
        <Tooltip key={action.id} content={actionTooltip(action)} position="top">
            <button
                ref={(element) => {
                    itemRefs.current[index] = element;
                }}
                type="button"
                className={`${SELECTION_ACTION_BAR_CLASSES.action}${action.enabled ? '' : ` ${SELECTION_ACTION_BAR_CLASSES.actionDisabled}`}`}
                aria-label={actionAriaLabel(action)}
                aria-disabled={action.enabled ? undefined : true}
                data-action-id={action.id}
                tabIndex={activeIndex === index ? 0 : -1}
                onFocus={() => setActiveIndex(index)}
                onClick={() => activate(action)}
            >
                <span className={`codicon ${action.icon} ${SELECTION_ACTION_BAR_CLASSES.actionIcon}`} aria-hidden="true" />
                <span className={SELECTION_ACTION_BAR_CLASSES.actionLabel}>{action.label}</span>
            </button>
        </Tooltip>
    );

    const moreIndex = primaryActions.length;
    const request = moreOpen ? moreRequest() : undefined;

    return (
        <div
            className={rootClassName}
            style={props.style}
            role="toolbar"
            aria-label={props.ariaLabel ?? 'Selection actions'}
            aria-orientation="horizontal"
            data-selection-kind={model.selectionKind}
            data-anchor-kind={model.anchor?.kind}
            onKeyDown={onKeyDown}
        >
            <div className={SELECTION_ACTION_BAR_CLASSES.primary} role="group" aria-label="Primary selection actions">
                {primaryActions.map((action, index) => renderPrimaryAction(action, index))}
            </div>
            {more !== undefined && (
                <Tooltip content={more.tooltip} position="top">
                    <button
                        ref={(element) => {
                            itemRefs.current[moreIndex] = element;
                        }}
                        type="button"
                        className={`${SELECTION_ACTION_BAR_CLASSES.action} ${SELECTION_ACTION_BAR_CLASSES.more}`}
                        aria-label={more.accessibleLabel}
                        aria-haspopup="menu"
                        aria-expanded={moreOpen}
                        data-action-id="more"
                        tabIndex={activeIndex === moreIndex ? 0 : -1}
                        onFocus={() => setActiveIndex(moreIndex)}
                        onClick={activateMore}
                    >
                        <span className={`codicon ${more.icon} ${SELECTION_ACTION_BAR_CLASSES.actionIcon}`} aria-hidden="true" />
                        <span className={SELECTION_ACTION_BAR_CLASSES.actionLabel}>{more.label}</span>
                    </button>
                </Tooltip>
            )}
            {moreOpen && request !== undefined && props.renderMoreMenu !== undefined && (
                <div className={SELECTION_ACTION_BAR_CLASSES.moreMenu} role="menu" aria-label="More actions">
                    {props.renderMoreMenu(request)}
                </div>
            )}
        </div>
    );
}
