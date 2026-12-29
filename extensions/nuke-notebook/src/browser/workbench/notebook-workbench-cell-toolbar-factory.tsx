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
 * Workbench replacement for Theia's `NotebookCellToolbarFactory`.
 *
 * Bound in the per-editor notebook child container only for standard notebooks
 * in workbench mode. Stock cell/sidebar commands, contributed submenus and
 * context expressions are preserved; the rendered controls are real accessible
 * buttons with shared tooltips, roving toolbar focus, compact overflow and
 * keyboard-accessible local Insert/Cell menus. Workbench-only insertion
 * actions delegate to the stock notebook commands and cell operations use the
 * single grouped model edits from `notebook-workbench-cell-model`.
 *
 * @module nuke-notebook/browser/workbench
 */

import * as React from '@theia/core/shared/react';
import * as ReactDOM from '@theia/core/shared/react-dom';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import {
    CommandMenu,
    CommandRegistry,
    CompoundMenuNode,
    DisposableCollection,
    Emitter,
    Event as TheiaEvent,
    MenuModelRegistry,
    RenderedMenuNode
} from '@theia/core/lib/common';
import { ContextMenuRenderer } from '@theia/core/lib/browser';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import { formatCellTagsForEdit, parseCellTagsInput } from '../../common/notebook-cell-tags';
import { NotebookCellCommands } from '@theia/notebook/lib/browser/contributions/notebook-cell-actions-contribution';
import { NotebookContextManager } from '@theia/notebook/lib/browser/service/notebook-context-manager';
import { NotebookEditorWidgetService } from '@theia/notebook/lib/browser/service/notebook-editor-widget-service';
import { NotebookCellToolbarFactory } from '@theia/notebook/lib/browser/view/notebook-cell-toolbar-factory';
import type { toolbarItemOptions } from '@theia/notebook/lib/browser/view/notebook-cell-toolbar-factory';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { CellKind } from '@theia/notebook/lib/common';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { NotebookWorkbenchContext } from './notebook-workbench-context';
import {
    WORKBENCH_CELL_COMMANDS,
    WORKBENCH_CELL_COMPACT_INLINE_LIMIT,
    WORKBENCH_CELL_LABELS,
    buildCellToolbarLayout,
    buildWorkbenchCellMenu,
    buildWorkbenchInsertMenu,
    cellToolbarTabIndex,
    convertCell,
    duplicateCell,
    flattenCellToolbarActions,
    handleCellMenuKey,
    insertCellRelative,
    mapStockCellMenuEntry,
    moveCell,
    moveCellToolbarFocus,
    openCellMenu,
    resolveCellToolbarActiveKey,
    setCellTags
} from './notebook-workbench-cell-model';
import type {
    CellActionKind,
    CellInsertDirection,
    CellMenuActionDescriptor,
    CellMenuKey,
    CellMenuState,
    CellToolbarLayout,
    StockCellMenuEntryKind,
    WorkbenchCellOperationId
} from './notebook-workbench-cell-model';
import './notebook-workbench-cells.css';

interface MenuAccessLike {
    readonly onDispose?: (listener: () => void) => { dispose(): void };
}

interface CellActionHost {
    readonly onStockCommand: (entry: CellMenuActionDescriptor) => void;
    readonly onStockSubmenu: (
        entry: CellMenuActionDescriptor,
        anchor: MouseEvent,
        fallbackContext?: HTMLElement
    ) => MenuAccessLike | undefined;
    readonly onWorkbenchCommand: (entry: CellMenuActionDescriptor) => void;
}

interface OpenLocalMenu {
    readonly key: string;
    readonly menuKey: CellMenuKey;
    readonly label: string;
    readonly items: readonly CellMenuActionDescriptor[];
    readonly edge: 'first' | 'last';
    readonly trigger: HTMLButtonElement;
}

interface CellActionButtonProps {
    readonly item: CellMenuActionDescriptor;
    readonly className: string;
    readonly showLabel: boolean;
    readonly tabIndex: number;
    readonly expanded: boolean;
    readonly controlsId?: string;
    readonly buttonRef?: (element: HTMLButtonElement | null) => void;
    readonly onFocus?: () => void;
    readonly onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
    readonly onKeyDown?: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
}

const isMenuKind = (kind: CellActionKind): boolean => kind === 'stock-submenu' || kind === 'workbench-menu';

const CellActionButton: React.FC<CellActionButtonProps> = ({
    item,
    className,
    showLabel,
    tabIndex,
    expanded,
    controlsId,
    buttonRef,
    onFocus,
    onClick,
    onKeyDown
}) => {
    const showIcon = Boolean(item.icon);
    const labeled = showLabel && (showIcon || item.label.length > 0);
    const buttonClassName = [
        className,
        showLabel ? 'nuke-notebook-workbench-cell-button-labeled' : 'nuke-notebook-workbench-cell-button-icon-only'
    ].join(' ');
    const button = (
        <button
            ref={buttonRef}
            type="button"
            className={buttonClassName}
            aria-label={item.accessibleName}
            aria-description={!item.enabled && item.disabledReason ? item.disabledReason : undefined}
            aria-disabled={!item.enabled ? 'true' : undefined}
            aria-pressed={item.toggled ? 'true' : undefined}
            aria-haspopup={isMenuKind(item.kind) ? 'menu' : undefined}
            aria-expanded={isMenuKind(item.kind) ? (expanded ? 'true' : 'false') : undefined}
            aria-controls={controlsId}
            tabIndex={tabIndex}
            onFocus={onFocus}
            onClick={onClick}
            onKeyDown={onKeyDown}
        >
            {item.icon && <span className={`${item.icon} nuke-notebook-workbench-cell-icon`} aria-hidden="true" />}
            {labeled && <span className="nuke-notebook-workbench-cell-toolbar-label">{item.label}</span>}
        </button>
    );
    return (
        <Tooltip content={item.tooltip} position="bottom">
            {button}
        </Tooltip>
    );
};

// The popup is portaled to the owning editor. Its visible area can be much
// smaller than the window when a dock or another editor is open.
function positionCellMenu(layer: HTMLElement, trigger: HTMLElement, editor: HTMLElement): void {
    const anchor = trigger.getBoundingClientRect();
    const bounds = editor.getBoundingClientRect();
    const left = Math.max(0, bounds.left) + 8;
    const right = Math.min(window.innerWidth, bounds.right) - 8;
    const top = Math.max(0, bounds.top) + 8;
    const bottom = Math.min(window.innerHeight, bounds.bottom) - 8;
    const width = Math.max(0, right - left);
    layer.style.minWidth = Math.min(210, width) + 'px';
    layer.style.maxWidth = Math.min(320, width) + 'px';
    const above = anchor.top - 4 - top;
    const below = bottom - anchor.bottom - 4;
    const space = Math.max(above, below);
    // On very short editors use the entire visible area, even over the trigger.
    layer.style.maxHeight = Math.max(0, Math.min(360, space < 80 ? bottom - top : space)) + 'px';
    const size = layer.getBoundingClientRect();
    const x = anchor.left + size.width <= right ? anchor.left : anchor.right - size.width;
    const y = below >= size.height || below >= above ? anchor.bottom + 4 : anchor.top - size.height - 4;
    layer.style.left = Math.max(left, Math.min(x, right - size.width)) - bounds.left + 'px';
    layer.style.top = Math.max(top, Math.min(y, bottom - size.height)) - bounds.top + 'px';
}

interface LocalCellMenuProps {
    readonly id: string;
    readonly menu: OpenLocalMenu;
    readonly host: CellActionHost;
    readonly onClose: (restoreFocus: boolean) => void;
}

const LocalCellMenu: React.FC<LocalCellMenuProps> = ({ id, menu, host, onClose }) => {
    const [state, setState] = React.useState<CellMenuState>(() => openCellMenu(menu.items.length, menu.edge).state);
    const layerRef = React.useRef<HTMLDivElement>(null);
    const itemRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
    const portalTarget = menu.trigger.closest<HTMLElement>('.theia-notebook-main-container');

    React.useLayoutEffect(() => {
        const layer = layerRef.current;
        if (!layer || !portalTarget) {
            return;
        }
        const position = (): void => positionCellMenu(layer, menu.trigger, portalTarget);
        position();
        const observer = new ResizeObserver(position);
        observer.observe(portalTarget);
        return () => observer.disconnect();
    }, [menu.trigger, portalTarget]);

    React.useEffect(() => {
        if (state.activeIndex >= 0) {
            itemRefs.current[state.activeIndex]?.focus();
        }
    }, [state.activeIndex]);

    React.useEffect(() => {
        const onPointerDown = (event: MouseEvent): void => {
            const target = event.target as Node | null;
            if (layerRef.current?.contains(target)) {
                return;
            }
            if (menu.trigger && target && menu.trigger.contains(target)) {
                return;
            }
            onClose(false);
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            onClose(true);
        };
        const onScroll = (event: Event): void => {
            const target = event.target as Node | null;
            if (layerRef.current && target && layerRef.current.contains(target)) {
                return;
            }
            onClose(false);
        };
        const onResize = (): void => onClose(false);
        document.addEventListener('mousedown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', onResize);
        return () => {
            document.removeEventListener('mousedown', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('scroll', onScroll, true);
            window.removeEventListener('resize', onResize);
        };
    }, [menu.trigger, onClose]);

    const onLayerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        if (event.key === 'Tab') {
            onClose(true);
            return;
        }
        const transition = handleCellMenuKey(state, event.key, menu.items.length);
        if (!transition) {
            return;
        }
        event.preventDefault();
        if (event.key === 'Escape') {
            event.stopPropagation();
        }
        if (transition.focus === 'trigger') {
            onClose(true);
            return;
        }
        setState(transition.state);
    };

    const activate = (item: CellMenuActionDescriptor, event: React.MouseEvent<HTMLButtonElement>): void => {
        if (!item.enabled) {
            return;
        }
        if (item.kind === 'stock-submenu') {
            const anchor = event.nativeEvent;
            const fallbackContext = event.currentTarget;
            onClose(true);
            host.onStockSubmenu(item, anchor, fallbackContext);
            return;
        }
        onClose(true);
        if (item.kind === 'stock-command') {
            host.onStockCommand(item);
        } else if (item.kind === 'workbench-command' || item.kind === 'workbench-operation') {
            host.onWorkbenchCommand(item);
        }
    };

    const content = (
        <div
            ref={layerRef}
            id={id}
            className="nuke-notebook-workbench-cell-menu-popup"
            role="menu"
            aria-label={menu.label}
            onKeyDown={onLayerKeyDown}
        >
            {menu.items.map((item, index) => (
                <button
                    key={item.key}
                    ref={(element) => {
                        itemRefs.current[index] = element;
                    }}
                    type="button"
                    role={item.toggled !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                    tabIndex={-1}
                    className="nuke-notebook-workbench-cell-menu-item"
                    aria-label={item.accessibleName}
                    aria-description={!item.enabled && item.disabledReason ? item.disabledReason : undefined}
                    aria-describedby={!item.enabled && item.disabledReason ? `${id}-desc-${index}` : undefined}
                    aria-disabled={!item.enabled ? 'true' : undefined}
                    aria-haspopup={item.kind === 'stock-submenu' ? 'menu' : undefined}
                    aria-checked={item.toggled !== undefined ? (item.toggled ? 'true' : 'false') : undefined}
                    onFocus={() =>
                        setState((previous) =>
                            previous.open && previous.activeIndex !== index ? { ...previous, activeIndex: index } : previous
                        )
                    }
                    onClick={(event) => activate(item, event)}
                >
                    {item.icon && <span className={`${item.icon} nuke-notebook-workbench-cell-icon`} aria-hidden="true" />}
                    <span className="nuke-notebook-workbench-cell-menu-item-text">
                        <span className="nuke-notebook-workbench-cell-menu-item-label">{item.label}</span>
                        {!item.enabled && item.disabledReason && (
                            <span id={`${id}-desc-${index}`} className="nuke-notebook-workbench-cell-menu-item-description">
                                {item.disabledReason}
                            </span>
                        )}
                    </span>
                    {item.toggled !== undefined && (
                        <span
                            className={`codicon ${item.toggled ? 'codicon-check' : 'codicon-blank'} nuke-notebook-workbench-cell-menu-item-check`}
                            aria-hidden="true"
                        />
                    )}
                </button>
            ))}
        </div>
    );
    // Stay above the outline and inspector without leaving this editor.
    return portalTarget ? ReactDOM.createPortal(content, portalTarget) : content;
};

interface WorkbenchCellToolbarViewProps {
    readonly getSnapshot: () => CellToolbarLayout;
    readonly onContextChanged: TheiaEvent<void>;
    readonly host: CellActionHost;
}

const WorkbenchCellToolbarView: React.FC<WorkbenchCellToolbarViewProps> = ({ getSnapshot, onContextChanged, host }) => {
    const [, forceUpdate] = React.useReducer((value: number) => value + 1, 0);
    const [activeKey, setActiveKey] = React.useState<string | undefined>(undefined);
    const [openStockKey, setOpenStockKey] = React.useState<string | undefined>(undefined);
    const [openMenu, setOpenMenu] = React.useState<OpenLocalMenu | undefined>(undefined);
    const buttonsRef = React.useRef(new Map<string, HTMLButtonElement>());
    const stockSubscriptionRef = React.useRef<{ dispose(): void } | undefined>(undefined);
    const openMenuRef = React.useRef<OpenLocalMenu | undefined>(undefined);
    openMenuRef.current = openMenu;
    const menuId = React.useId();

    React.useEffect(() => {
        const disposable = onContextChanged(() => forceUpdate());
        return () => disposable.dispose();
    }, [onContextChanged]);

    React.useEffect(
        () => () => {
            stockSubscriptionRef.current?.dispose();
            stockSubscriptionRef.current = undefined;
        },
        []
    );

    const closeLocalMenu = React.useCallback((restoreFocus: boolean): void => {
        const current = openMenuRef.current;
        openMenuRef.current = undefined;
        setOpenMenu(undefined);
        if (restoreFocus && current?.trigger && current.trigger.isConnected) {
            current.trigger.focus();
        }
    }, []);

    const openLocalMenu = React.useCallback((item: CellMenuActionDescriptor, trigger: HTMLButtonElement, edge: 'first' | 'last'): void => {
        if (!item.menuKey || !item.items || item.items.length === 0) {
            return;
        }
        const next: OpenLocalMenu = {
            key: item.key,
            menuKey: item.menuKey,
            label: item.accessibleName,
            items: item.items,
            edge,
            trigger
        };
        openMenuRef.current = next;
        setOpenMenu(next);
    }, []);

    const openStockMenu = (item: CellMenuActionDescriptor, anchor: MouseEvent, fallbackContext?: HTMLElement): void => {
        const access = host.onStockSubmenu(item, anchor, fallbackContext);
        if (!access) {
            return;
        }
        closeLocalMenu(false);
        setOpenStockKey(item.key);
        stockSubscriptionRef.current?.dispose();
        stockSubscriptionRef.current = undefined;
        if (typeof access.onDispose === 'function') {
            stockSubscriptionRef.current = access.onDispose(() => {
                setOpenStockKey((current) => (current === item.key ? undefined : current));
            });
        }
    };

    const onItemClick = (item: CellMenuActionDescriptor, event: React.MouseEvent<HTMLButtonElement>): void => {
        if (!item.enabled) {
            return;
        }
        if (item.kind === 'stock-submenu') {
            openStockMenu(item, event.nativeEvent, event.currentTarget);
            return;
        }
        if (item.kind === 'stock-command') {
            host.onStockCommand(item);
            return;
        }
        if (item.kind === 'workbench-menu') {
            if (openMenu?.key === item.key) {
                closeLocalMenu(false);
                return;
            }
            openLocalMenu(item, event.currentTarget, 'first');
        }
    };

    const onItemKeyDown = (item: CellMenuActionDescriptor, event: React.KeyboardEvent<HTMLButtonElement>): void => {
        if (item.kind !== 'workbench-menu') {
            return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            if (openMenu?.key !== item.key) {
                openLocalMenu(item, event.currentTarget, event.key === 'ArrowUp' ? 'last' : 'first');
            }
            return;
        }
        if (event.key === 'Escape' && openMenu?.key === item.key) {
            event.preventDefault();
            event.stopPropagation();
            closeLocalMenu(true);
        }
    };

    const layout = getSnapshot();
    const topItems = layout.overflowButton ? [...layout.inline, layout.overflowButton] : layout.inline;
    const keys = topItems.map((item) => item.key);
    const resolvedActiveKey = resolveCellToolbarActiveKey(keys, activeKey);
    const persistentKey =
        layout.overflowButton?.key ?? layout.inline.find((item) => item.kind === 'workbench-menu' && item.menuKey === 'cell')?.key;

    const onToolbarKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        const target = event.target as HTMLElement | null;
        if (!target || target.closest('[role="menu"]')) {
            return;
        }
        const nextKey = moveCellToolbarFocus(keys, resolvedActiveKey, event.key);
        if (!nextKey) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        setActiveKey(nextKey);
        buttonsRef.current.get(nextKey)?.focus();
    };

    return (
        <div
            className="theia-notebook-cell-toolbar nuke-notebook-workbench-cell-toolbar"
            role="toolbar"
            aria-label={WORKBENCH_CELL_LABELS.toolbar}
            onKeyDown={onToolbarKeyDown}
        >
            {topItems.map((item) => {
                const showLabel = !item.icon;
                const persistent = item.key === persistentKey;
                const expanded =
                    item.kind === 'stock-submenu'
                        ? openStockKey === item.key
                        : item.kind === 'workbench-menu' && openMenu?.key === item.key;
                const controlsId = item.kind === 'workbench-menu' && openMenu?.key === item.key ? menuId : undefined;
                const buttonClass = [
                    'theia-notebook-cell-toolbar-item',
                    'nuke-notebook-workbench-cell-toolbar-button',
                    persistent ? 'nuke-notebook-workbench-cell-toolbar-persistent' : ''
                ]
                    .filter(Boolean)
                    .join(' ');
                return (
                    <CellActionButton
                        key={item.key}
                        item={item}
                        className={buttonClass}
                        showLabel={showLabel}
                        tabIndex={persistent ? 0 : cellToolbarTabIndex(keys, resolvedActiveKey, item.key)}
                        expanded={expanded}
                        controlsId={controlsId}
                        buttonRef={(element) => {
                            if (element) {
                                buttonsRef.current.set(item.key, element);
                            } else {
                                buttonsRef.current.delete(item.key);
                            }
                        }}
                        onFocus={() => setActiveKey(item.key)}
                        onClick={(event) => onItemClick(item, event)}
                        onKeyDown={(event) => onItemKeyDown(item, event)}
                    />
                );
            })}
            {openMenu && <LocalCellMenu id={menuId} menu={openMenu} host={host} onClose={closeLocalMenu} />}
        </div>
    );
};

interface WorkbenchCellActionsTriggerProps {
    readonly getSnapshot: () => CellToolbarLayout;
    readonly host: CellActionHost;
}

const WorkbenchCellActionsTrigger: React.FC<WorkbenchCellActionsTriggerProps> = ({ getSnapshot, host }) => {
    const [openMenu, setOpenMenu] = React.useState<OpenLocalMenu | undefined>(undefined);
    const buttonRef = React.useRef<HTMLButtonElement | null>(null);
    const openMenuRef = React.useRef<OpenLocalMenu | undefined>(undefined);
    openMenuRef.current = openMenu;
    const menuId = React.useId();

    const closeLocalMenu = React.useCallback((restoreFocus: boolean): void => {
        const current = openMenuRef.current;
        openMenuRef.current = undefined;
        setOpenMenu(undefined);
        if (restoreFocus && current?.trigger && current.trigger.isConnected) {
            current.trigger.focus();
        }
    }, []);

    const onTriggerClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
        event.preventDefault();
        event.stopPropagation();
        if (openMenuRef.current) {
            closeLocalMenu(false);
            return;
        }
        const items = flattenCellToolbarActions(getSnapshot());
        if (items.length === 0) {
            return;
        }
        const next: OpenLocalMenu = {
            key: 'persistent-cell-actions',
            menuKey: 'overflow',
            label: WORKBENCH_CELL_LABELS.toolbar,
            items,
            edge: 'first',
            trigger: event.currentTarget
        };
        openMenuRef.current = next;
        setOpenMenu(next);
    };

    const button = (
        <button
            ref={buttonRef}
            type="button"
            className="nuke-notebook-workbench-cell-actions-trigger"
            aria-label={WORKBENCH_CELL_LABELS.toolbar}
            aria-haspopup="menu"
            aria-expanded={openMenu ? 'true' : 'false'}
            aria-controls={openMenu ? menuId : undefined}
            onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
            }}
            onClick={onTriggerClick}
        >
            <span className="codicon codicon-ellipsis nuke-notebook-workbench-cell-icon" aria-hidden="true" />
        </button>
    );

    return (
        <>
            <Tooltip content={WORKBENCH_CELL_LABELS.cellTooltip} position="bottom">
                {button}
            </Tooltip>
            {openMenu && <LocalCellMenu id={menuId} menu={openMenu} host={host} onClose={closeLocalMenu} />}
        </>
    );
};

interface WorkbenchCellSidebarViewProps {
    readonly getSnapshot: () => readonly CellMenuActionDescriptor[];
    readonly onContextChanged: TheiaEvent<void>;
    readonly host: CellActionHost;
}

const WorkbenchCellSidebarView: React.FC<WorkbenchCellSidebarViewProps> = ({ getSnapshot, onContextChanged, host }) => {
    const [, forceUpdate] = React.useReducer((value: number) => value + 1, 0);
    const [openStockKey, setOpenStockKey] = React.useState<string | undefined>(undefined);
    const stockSubscriptionRef = React.useRef<{ dispose(): void } | undefined>(undefined);

    React.useEffect(() => {
        const disposable = onContextChanged(() => forceUpdate());
        return () => disposable.dispose();
    }, [onContextChanged]);

    React.useEffect(
        () => () => {
            stockSubscriptionRef.current?.dispose();
            stockSubscriptionRef.current = undefined;
        },
        []
    );

    const items = getSnapshot();
    const openStockMenu = (item: CellMenuActionDescriptor, anchor: MouseEvent, fallbackContext?: HTMLElement): void => {
        const access = host.onStockSubmenu(item, anchor, fallbackContext);
        if (!access) {
            return;
        }
        setOpenStockKey(item.key);
        stockSubscriptionRef.current?.dispose();
        stockSubscriptionRef.current = undefined;
        if (typeof access.onDispose === 'function') {
            stockSubscriptionRef.current = access.onDispose(() => {
                setOpenStockKey((current) => (current === item.key ? undefined : current));
            });
        }
    };

    return (
        <div
            className="theia-notebook-cell-sidebar-toolbar nuke-notebook-workbench-cell-sidebar-actions"
            role="toolbar"
            aria-orientation="vertical"
            aria-label={WORKBENCH_CELL_LABELS.sidebar}
        >
            {items.map((item) => (
                <CellActionButton
                    key={item.key}
                    item={item}
                    className="theia-notebook-cell-toolbar-item nuke-notebook-workbench-cell-sidebar-button"
                    showLabel={!item.icon}
                    tabIndex={0}
                    expanded={item.kind === 'stock-submenu' && openStockKey === item.key}
                    onClick={(event) => {
                        if (!item.enabled) {
                            return;
                        }
                        if (item.kind === 'stock-submenu') {
                            openStockMenu(item, event.nativeEvent, event.currentTarget);
                        } else if (item.kind === 'stock-command') {
                            host.onStockCommand(item);
                        }
                    }}
                />
            ))}
        </div>
    );
};

function readOnlyState(model: NotebookModel | undefined): boolean {
    return Boolean(model && (model as { readOnly?: unknown }).readOnly);
}

function cellModelFor(cell: NotebookCellModel | undefined): NotebookCellModel | undefined {
    return cell && typeof cell === 'object' ? cell : undefined;
}

/**
 * Workbench cell toolbar/sidebar factory. Extends the stock factory for
 * per-editor child-container assignability; all rendering is replaced and
 * every required service is injected on this class.
 */
@injectable()
export class WorkbenchNotebookCellToolbarFactory extends NotebookCellToolbarFactory {
    @inject(MenuModelRegistry)
    protected readonly workbenchMenuRegistry: MenuModelRegistry;

    @inject(ContextKeyService)
    protected readonly workbenchContextKeyService: ContextKeyService;

    @inject(ContextMenuRenderer)
    protected readonly workbenchContextMenuRenderer: ContextMenuRenderer;

    @inject(CommandRegistry)
    protected readonly workbenchCommandRegistry: CommandRegistry;

    @inject(NotebookContextManager)
    protected readonly workbenchNotebookContextManager: NotebookContextManager;

    @inject(NotebookEditorWidgetService)
    @optional()
    protected readonly workbenchNotebookEditorWidgetService?: NotebookEditorWidgetService;

    @inject(NotebookWorkbenchContext)
    @optional()
    protected readonly workbenchContext?: NotebookWorkbenchContext;

    @inject(QuickInputService)
    @optional()
    protected readonly workbenchQuickInputService?: QuickInputService;

    private readonly workbenchContextChangeEmitter = new Emitter<void>();
    private readonly workbenchContextChange = this.workbenchContextChangeEmitter.event;
    private workbenchContextSubscription = new DisposableCollection();

    renderCellToolbar(menuPath: string[], cell: NotebookCellModel, itemOptions: toolbarItemOptions): React.ReactNode {
        const host = this.createHost(menuPath, cell, itemOptions);
        const getSnapshot = (): CellToolbarLayout => this.buildToolbarLayout(menuPath, cell, itemOptions);
        return <WorkbenchCellToolbarView getSnapshot={getSnapshot} onContextChanged={this.workbenchContextChange} host={host} />;
    }

    renderSidebar(menuPath: string[], cell: NotebookCellModel, itemOptions: toolbarItemOptions): React.ReactNode {
        const host = this.createHost(menuPath, cell, itemOptions);
        const getSnapshot = (): readonly CellMenuActionDescriptor[] => {
            this.refreshContextSubscription();
            const args = itemOptions.commandArgs?.() ?? [];
            return this.collectStockEntries(menuPath, cell, args);
        };
        return <WorkbenchCellSidebarView getSnapshot={getSnapshot} onContextChanged={this.workbenchContextChange} host={host} />;
    }

    /**
     * Persistent ellipsis trigger rendered inside idle Workbench code cards.
     * Opens the same stock/workbench actions as the contextual toolbar.
     */
    renderCellActionsTrigger(menuPath: string[], cell: NotebookCellModel, itemOptions: toolbarItemOptions): React.ReactNode {
        const host = this.createHost(menuPath, cell, itemOptions);
        const getSnapshot = (): CellToolbarLayout => this.buildToolbarLayout(menuPath, cell, itemOptions);
        return <WorkbenchCellActionsTrigger getSnapshot={getSnapshot} host={host} />;
    }

    private refreshContextSubscription(): void {
        this.workbenchContextSubscription.dispose();
        this.workbenchContextSubscription = new DisposableCollection();
        const manager = this.workbenchNotebookContextManager;
        const scopedStore = manager ? manager.scopedStore : undefined;
        if (scopedStore && typeof scopedStore.onDidChangeContext === 'function') {
            const subscription = scopedStore.onDidChangeContext(() => this.workbenchContextChangeEmitter.fire());
            if (subscription && typeof subscription.dispose === 'function') {
                this.workbenchContextSubscription.push(subscription);
            }
        }
    }

    private collectStockEntries(menuPath: string[], cell: NotebookCellModel, args: readonly unknown[]): CellMenuActionDescriptor[] {
        const model = args[0] as NotebookModel | undefined;
        const readOnly = readOnlyState(model);
        const menu = this.workbenchMenuRegistry.getMenu(menuPath);
        const entries: CellMenuActionDescriptor[] = [];
        if (!menu) {
            return entries;
        }
        const manager = this.workbenchNotebookContextManager;
        const context = manager.context;
        const cellContext = manager.getCellContext(cell.handle);
        for (const menuNode of menu.children) {
            const itemPath = [...menuPath, menuNode.id];
            if (!menuNode.isVisible(itemPath, cellContext, context, ...args)) {
                continue;
            }
            if (!RenderedMenuNode.is(menuNode)) {
                continue;
            }
            let kind: StockCellMenuEntryKind;
            let enabled = true;
            let toggled: boolean | undefined;
            if (CompoundMenuNode.is(menuNode)) {
                if (menuNode.id === 'more') {
                    // Theia always registers this group, even when its linked submenu has no actions.
                    const hasAction = (group: CompoundMenuNode, path: string[]): boolean =>
                        group.children.some((child) => {
                            const childPath = [...path, child.id];
                            if (!child.isVisible(childPath, cellContext, context, ...args)) return false;
                            return CompoundMenuNode.is(child) ? hasAction(child, childPath) : CommandMenu.is(child);
                        });
                    if (!hasAction(menuNode, itemPath)) continue;
                }
                kind = 'submenu';
            } else if (CommandMenu.is(menuNode)) {
                kind = 'command';
                enabled = menuNode.isEnabled(itemPath, ...args);
                toggled = typeof menuNode.isToggled === 'function' ? menuNode.isToggled(itemPath, ...args) : undefined;
            } else {
                kind = 'unknown';
                enabled = false;
            }
            entries.push(
                mapStockCellMenuEntry({
                    id: menuNode.id,
                    label: kind === 'submenu' && menuNode.id === 'more' ? 'Extension actions' : menuNode.label,
                    icon: menuNode.icon,
                    kind,
                    menuPath: itemPath,
                    enabled,
                    toggled,
                    readOnly,
                    source: menuNode
                })
            );
        }
        return entries;
    }

    private buildToolbarLayout(menuPath: string[], cell: NotebookCellModel, itemOptions: toolbarItemOptions): CellToolbarLayout {
        this.refreshContextSubscription();
        const args = itemOptions.commandArgs?.() ?? [];
        const stockEntries = this.collectStockEntries(menuPath, cell, args);
        const model = args[0] as NotebookModel | undefined;
        const readOnly = readOnlyState(model);
        const commandIds = {
            codeAbove: NotebookCellCommands.INSERT_NEW_CELL_ABOVE_COMMAND.id,
            codeBelow: NotebookCellCommands.INSERT_NEW_CELL_BELOW_COMMAND.id,
            markdownAbove: NotebookCellCommands.INSERT_MARKDOWN_CELL_ABOVE_COMMAND.id,
            markdownBelow: NotebookCellCommands.INSERT_MARKDOWN_CELL_BELOW_COMMAND.id
        };
        const availability = {
            codeAbove: this.hasCommand(commandIds.codeAbove),
            codeBelow: this.hasCommand(commandIds.codeBelow),
            markdownAbove: this.hasCommand(commandIds.markdownAbove),
            markdownBelow: this.hasCommand(commandIds.markdownBelow)
        };
        const insertMenu = buildWorkbenchInsertMenu({ readOnly, commandIds, availability });
        const cellExists = Boolean(model && cellModelFor(cell) && model.cells.indexOf(cell) >= 0);
        const cellIndex = cellExists && model ? model.cells.indexOf(cell) : -1;
        const cellMetadata = (cell as { metadata?: { attachments?: unknown } } | undefined)?.metadata;
        const attachmentRecord = cellMetadata?.attachments;
        const hasAttachments = Boolean(
            attachmentRecord &&
            typeof attachmentRecord === 'object' &&
            !Array.isArray(attachmentRecord) &&
            Object.keys(attachmentRecord as Record<string, unknown>).length > 0
        );
        const cellMenu = buildWorkbenchCellMenu({
            readOnly,
            cellExists,
            cellIndex,
            cellCount: model ? model.cells.length : 0,
            cellKind: typeof cell?.cellKind === 'number' ? cell.cellKind : -1,
            hasAttachments,
            canToggleOutputs: this.hasCommand(NotebookCellCommands.TOGGLE_CELL_OUTPUT.id),
            canShowInResults: this.hasCommand(WORKBENCH_CELL_COMMANDS.showOutputInResults),
            canChangeLanguage: this.hasCommand(NotebookCellCommands.CHANGE_CELL_LANGUAGE?.id ?? WORKBENCH_CELL_COMMANDS.changeLanguage),
            hasOutputs: Boolean(cell && Array.isArray(cell.outputs) && cell.outputs.length > 0),
            outputVisible: (cell as { outputVisible?: boolean } | undefined)?.outputVisible !== false,
            ...(this.workbenchContext ? { codeWrapping: this.workbenchContext.codeWrapping === true } : {})
        });
        return buildCellToolbarLayout({ stockEntries, insertMenu, cellMenu, inlineLimit: WORKBENCH_CELL_COMPACT_INLINE_LIMIT });
    }

    private hasCommand(id: string): boolean {
        if (!id) {
            return false;
        }
        const registry = this.workbenchCommandRegistry as unknown as {
            getCommand?: (commandId: string) => unknown;
            commandIds?: readonly string[];
        };
        if (typeof registry.getCommand === 'function') {
            return Boolean(registry.getCommand(id));
        }
        return Array.isArray(registry.commandIds) && registry.commandIds.includes(id);
    }

    private createHost(menuPath: string[], cell: NotebookCellModel, itemOptions: toolbarItemOptions): CellActionHost {
        return {
            onStockCommand: (entry) => this.invokeStockCommand(entry, menuPath, itemOptions),
            onStockSubmenu: (entry, anchor, fallbackContext) =>
                this.openStockSubmenu(entry, menuPath, itemOptions, anchor, fallbackContext),
            onWorkbenchCommand: (entry) => this.invokeWorkbenchCommand(entry, cell, itemOptions)
        };
    }

    private async editCellTags(model: NotebookModel, cell: NotebookCellModel): Promise<void> {
        if (readOnlyState(model) || model.cells.indexOf(cell) < 0) {
            return;
        }
        const quickInput = this.workbenchQuickInputService;
        if (!quickInput || typeof quickInput.input !== 'function') {
            this.workbenchContext?.notify('Cell tag editing is unavailable in this host.', 'warning');
            return;
        }
        const formatted = formatCellTagsForEdit(cell.metadata);
        if (!formatted.ok || formatted.value === undefined) {
            this.workbenchContext?.notify(formatted.message ?? 'Existing cell tags cannot be edited safely here.', 'warning');
            return;
        }
        let value: string | undefined;
        try {
            value = await quickInput.input({
                title: 'Edit Cell Tags',
                prompt: 'Enter cell tags separated by commas.',
                placeHolder: 'e.g. parameters, tutorial',
                value: formatted.value,
                validateInput: async (input: string) => {
                    const parsed = parseCellTagsInput(input);
                    return parsed.ok ? undefined : parsed.message;
                }
            });
        } catch {
            value = undefined;
        }
        if (value === undefined || model.cells.indexOf(cell) < 0) {
            return;
        }
        const parsed = parseCellTagsInput(value);
        if (!parsed.ok || !parsed.tags) {
            this.workbenchContext?.notify(parsed.message ?? 'Cell tags could not be updated.', 'warning');
            return;
        }
        const result = setCellTags(model, cell, parsed.tags);
        if (!result.applied) {
            this.workbenchContext?.notify(result.reason ?? 'Cell tags could not be updated.', 'warning');
        }
    }

    private invokeStockCommand(entry: CellMenuActionDescriptor, menuPath: string[], itemOptions: toolbarItemOptions): void {
        if (!entry.enabled) {
            return;
        }
        const source = entry.source as { run?: (effectiveMenuPath: string[], ...args: unknown[]) => Promise<void> } | undefined;
        if (!source || typeof source.run !== 'function') {
            return;
        }
        const path = entry.menuPath ? [...entry.menuPath] : [...menuPath, entry.id];
        const args = itemOptions.commandArgs?.() ?? [];
        void source.run(path, ...args);
    }

    private openStockSubmenu(
        entry: CellMenuActionDescriptor,
        menuPath: string[],
        itemOptions: toolbarItemOptions,
        anchor: MouseEvent,
        fallbackContext?: HTMLElement
    ): MenuAccessLike | undefined {
        if (!entry.enabled) {
            return undefined;
        }
        const node = entry.source as CompoundMenuNode | undefined;
        if (!node || !CompoundMenuNode.is(node)) {
            return undefined;
        }
        const manager = this.workbenchNotebookContextManager;
        const context = manager.context || fallbackContext;
        if (!context) {
            return undefined;
        }
        const path = entry.menuPath ? [...entry.menuPath] : [...menuPath, entry.id];
        return this.workbenchContextMenuRenderer.render({
            anchor,
            menuPath: path,
            menu: node,
            includeAnchorArg: false,
            args: itemOptions.contextMenuArgs?.(),
            context
        }) as unknown as MenuAccessLike;
    }

    private invokeWorkbenchCommand(entry: CellMenuActionDescriptor, cell: NotebookCellModel, itemOptions: toolbarItemOptions): void {
        if (!entry.enabled) {
            return;
        }
        const args = itemOptions.commandArgs?.() ?? [];
        const model = args[0] as NotebookModel | undefined;
        if (!model || !cell) {
            return;
        }
        if (entry.kind === 'workbench-command') {
            this.invokeInsertCommand(entry, model, cell, itemOptions, args);
            return;
        }
        if (entry.kind === 'workbench-operation') {
            this.invokeCellOperation(entry.id as WorkbenchCellOperationId, model, cell);
        }
    }

    private invokeInsertCommand(
        entry: CellMenuActionDescriptor,
        model: NotebookModel,
        cell: NotebookCellModel,
        itemOptions: toolbarItemOptions,
        initialArgs: readonly unknown[]
    ): void {
        const mappings: ReadonlyArray<{
            readonly id: string;
            readonly cellKind: CellKind;
            readonly direction: CellInsertDirection;
        }> = [
            { id: NotebookCellCommands.INSERT_NEW_CELL_ABOVE_COMMAND.id, cellKind: CellKind.Code, direction: 'above' },
            { id: NotebookCellCommands.INSERT_NEW_CELL_BELOW_COMMAND.id, cellKind: CellKind.Code, direction: 'below' },
            { id: NotebookCellCommands.INSERT_MARKDOWN_CELL_ABOVE_COMMAND.id, cellKind: CellKind.Markup, direction: 'above' },
            { id: NotebookCellCommands.INSERT_MARKDOWN_CELL_BELOW_COMMAND.id, cellKind: CellKind.Markup, direction: 'below' }
        ];
        const mapping = mappings.find((candidate) => candidate.id === entry.id);
        if (!mapping) {
            return;
        }
        const currentArgs = itemOptions.commandArgs?.() ?? initialArgs;
        const currentModel = currentArgs[0] as NotebookModel | undefined;
        if (currentModel !== model || readOnlyState(model) || model.cells.indexOf(cell) < 0) {
            return;
        }
        if (!this.hasCommand(entry.id)) {
            return;
        }
        const editorService = this.workbenchNotebookEditorWidgetService;
        const focusedEditor = editorService?.focusedEditor;
        const stockCommandTargetsCell =
            !editorService || (focusedEditor?.model === model && focusedEditor?.viewModel?.selectedCell === cell);
        if (stockCommandTargetsCell) {
            void this.workbenchCommandRegistry.executeCommand(entry.id, ...currentArgs);
            return;
        }
        insertCellRelative(model, cell, mapping.cellKind, mapping.direction);
    }

    private invokeCellOperation(operationId: WorkbenchCellOperationId, model: NotebookModel, cell: NotebookCellModel): void {
        switch (operationId) {
            case 'move-up':
                moveCell(model, cell, 'up');
                break;
            case 'move-down':
                moveCell(model, cell, 'down');
                break;
            case 'duplicate':
                duplicateCell(model, cell);
                break;
            case 'convert-to-code':
                convertCell(model, cell, 'code');
                break;
            case 'convert-to-markdown':
                convertCell(model, cell, 'markdown');
                break;
            case 'edit-tags':
                void this.editCellTags(model, cell);
                break;
            case 'change-language': {
                const commandId = WORKBENCH_CELL_COMMANDS.changeLanguage;
                if (this.hasCommand(commandId) && model.cells.indexOf(cell) >= 0) {
                    void this.workbenchCommandRegistry.executeCommand(commandId, model, cell);
                }
                break;
            }
            case 'wrap-code':
                this.workbenchContext?.toggleCodeWrapping();
                break;
            case 'toggle-outputs': {
                const commandId = NotebookCellCommands.TOGGLE_CELL_OUTPUT.id;
                const editorService = this.workbenchNotebookEditorWidgetService;
                const focusedEditor = editorService?.focusedEditor;
                const stockCommandTargetsCell =
                    !editorService || (focusedEditor?.model === model && focusedEditor?.viewModel?.selectedCell === cell);
                if (this.hasCommand(commandId) && stockCommandTargetsCell) {
                    void this.workbenchCommandRegistry.executeCommand(commandId);
                } else {
                    cell.outputVisible = !cell.outputVisible;
                }
                break;
            }
            case 'show-in-results': {
                const commandId = 'nuke.notebook.showOutputInResults';
                if (!this.hasCommand(commandId) || model.cells.indexOf(cell) < 0) {
                    return;
                }
                void this.workbenchCommandRegistry.executeCommand(commandId, { cellHandle: cell.handle });
                break;
            }
            default:
                break;
        }
    }
}
