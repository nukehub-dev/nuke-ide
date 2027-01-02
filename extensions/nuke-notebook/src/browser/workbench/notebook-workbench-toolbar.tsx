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
 * Nuke Notebook Workbench main toolbar.
 *
 * The renderer is bound in place of the stock `NotebookMainToolbarRenderer`
 * for standard notebooks in workbench mode. It keeps one editor and one model,
 * renders live actions collected from the stock notebook toolbar menu plus
 * registered Nuke commands, and falls back to the stock toolbar inside an error
 * boundary if rendering fails.
 *
 * @module nuke-notebook/browser/workbench
 */

import * as React from '@theia/core/shared/react';
import * as ReactDOM from '@theia/core/shared/react-dom';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { CommandRegistry, MenuModelRegistry } from '@theia/core/lib/common';
import { MessageService } from '@theia/core/lib/common/message-service';
import { ContextMenuRenderer } from '@theia/core/lib/browser';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { NotebookCommands, NotebookMenus } from '@theia/notebook/lib/browser/contributions/notebook-actions-contribution';
import { NotebookKernelService } from '@theia/notebook/lib/browser/service/notebook-kernel-service';
import { NotebookContextManager } from '@theia/notebook/lib/browser/service/notebook-context-manager';
import { NotebookExecutionStateService } from '@theia/notebook/lib/browser/service/notebook-execution-state-service';
import { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import { NotebookMainToolbar, NotebookMainToolbarRenderer } from '@theia/notebook/lib/browser/view/notebook-main-toolbar';
import type { NotebookMainToolbarProps } from '@theia/notebook/lib/browser/view/notebook-main-toolbar';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { NOTEBOOK_COMMANDS, NOTEBOOK_LABELS } from '../../common/notebook-commands';
import { NOTEBOOK_COMMAND_LABELS } from '../ux/notebook-command-labels';
import { NotebookKernelController } from '../kernel/kernel-controller';
import { isNativeExecutionAvailable } from '../kernel/notebook-readiness';
import { NotebookSessionService } from '../notebook-session-service';
import type { NotebookSessionState } from '../notebook-session-service';
import {
    CLOSED_TOOLBAR_MENU,
    buildMenuEntries,
    buildWorkbenchToolbarViewModel,
    boundedCommandErrorMessage,
    findMenuControlKeyForAction,
    findToolbarActionByKey,
    handleToolbarMenuKey,
    moveRovingFocusKey,
    openToolbarMenu,
    resolveActiveToolbarKey,
    resolveRovingRecoveryKey,
    resolveRovingTabIndex,
    toolbarControlKeys
} from './notebook-workbench-toolbar-model';
import type {
    KernelPresentation,
    KernelSessionStateLike,
    ToolbarActionDescriptor,
    ToolbarCommandLookup,
    ToolbarContextMatcher,
    ToolbarControlDescriptor,
    ToolbarMenuControl,
    ToolbarMenuEntry,
    ToolbarMenuState,
    ToolbarMenuNodeLike,
    WorkbenchToolbarBuildInput,
    WorkbenchToolbarConfig,
    WorkbenchToolbarViewModel
} from './notebook-workbench-toolbar-model';
import { WorkbenchNotebookRuntimeStatus } from './notebook-workbench-runtime-status';
import { WorkbenchNotebookCompatibilityBanner } from './notebook-workbench-compatibility-banner';
import { NotebookWorkbenchContext } from './notebook-workbench-context';
import { WorkbenchNotebookShell } from './notebook-workbench-shell';
import type { DerivedWorkbenchLayout } from './layout/notebook-workbench-layout-model';
import type { WorkbenchLayoutController } from './layout/notebook-workbench-layout-controller';
import './notebook-workbench.css';

/** Live command ids, labels and icons for the workbench toolbar. */
export const WORKBENCH_TOOLBAR_CONFIG: WorkbenchToolbarConfig = {
    stock: {
        selectKernel: NotebookCommands.SELECT_KERNEL_COMMAND.id,
        addCodeCell: NotebookCommands.ADD_NEW_CODE_CELL_COMMAND.id,
        addMarkdownCell: NotebookCommands.ADD_NEW_MARKDOWN_CELL_COMMAND.id,
        executeNotebook: NotebookCommands.EXECUTE_NOTEBOOK_COMMAND.id,
        clearAllOutputs: NotebookCommands.CLEAR_ALL_OUTPUTS_COMMAND.id
    },
    nuke: {
        outline: NOTEBOOK_COMMANDS.TOGGLE_OUTLINE,
        inspect: 'nuke.notebook.toggleInspector',
        runSection: NOTEBOOK_COMMANDS.RUN_SECTION,
        results: NOTEBOOK_COMMANDS.TOGGLE_RESULTS,
        restart: NOTEBOOK_COMMANDS.RESTART,
        shutdown: NOTEBOOK_COMMANDS.SHUTDOWN,
        interrupt: NOTEBOOK_COMMANDS.INTERRUPT
    },
    labels: {
        toolbar: 'Notebook actions',
        outline: 'Outline',
        outlineTooltip: NOTEBOOK_COMMAND_LABELS.TOGGLE_OUTLINE,
        inspect: 'Inspect',
        inspectTooltip: 'Toggle notebook inspector',
        code: 'Code',
        codeTooltip: 'Add Code cell',
        codeAccessible: 'Code — Add Code cell',
        markdown: 'Text',
        markdownTooltip: 'Add Markdown cell',
        markdownAccessible: 'Text — Add Markdown cell',
        add: 'Add',
        runAll: 'Run All',
        runSection: 'Run Section',
        runSectionTooltip: NOTEBOOK_COMMAND_LABELS.RUN_SECTION,
        interrupt: 'Interrupt',
        interruptTooltip: NOTEBOOK_COMMAND_LABELS.INTERRUPT,
        more: 'More',
        actions: 'Actions',
        selectKernel: NOTEBOOK_LABELS.SELECT_KERNEL,
        results: 'Results',
        resultsTooltip: NOTEBOOK_COMMAND_LABELS.TOGGLE_RESULTS,
        clearAllOutputs: 'Clear All Outputs',
        restart: NOTEBOOK_COMMAND_LABELS.RESTART,
        shutdown: NOTEBOOK_COMMAND_LABELS.SHUTDOWN
    },
    icons: {
        outline: 'codicon codicon-list-tree',
        inspect: 'codicon codicon-layout-sidebar-right',
        runAll: 'codicon codicon-play',
        runSection: 'codicon codicon-run',
        results: 'codicon codicon-nuke-notebook-results',
        restart: 'codicon codicon-debug-restart',
        shutdown: 'codicon codicon-debug-disconnect',
        interrupt: 'codicon codicon-debug-stop',
        selectKernel: 'codicon codicon-server-environment',
        add: 'codicon codicon-add',
        more: 'codicon codicon-ellipsis',
        actions: 'codicon codicon-ellipsis',
        chevronDown: 'codicon codicon-chevron-down'
    }
};

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

/** Props for the presentational workbench toolbar. */
export interface WorkbenchNotebookMainToolbarProps {
    readonly notebookModel: NotebookModel;
    readonly editorNode: HTMLElement;
    readonly menuRegistry: MenuModelRegistry;
    readonly notebookKernelService: NotebookKernelService;
    readonly commandRegistry: CommandRegistry;
    readonly contextKeyService: ContextKeyService;
    readonly sessionService?: NotebookSessionService;
    readonly kernelController?: NotebookKernelController;
    readonly executionStateService?: NotebookExecutionStateService;
    readonly notebookService?: NotebookService;
    readonly messageService?: MessageService;
    readonly layout?: WorkbenchLayoutController;
    readonly outlineVisible?: boolean;
    readonly inspectorVisible?: boolean;
    readonly outlinePaneId?: string;
    readonly inspectorPaneId?: string;
}

interface WorkbenchToolbarErrorBoundaryProps extends NotebookMainToolbarProps {
    readonly messageService?: MessageService;
    readonly children?: React.ReactNode;
}

interface WorkbenchToolbarErrorBoundaryState {
    readonly failed: boolean;
}

export class WorkbenchToolbarErrorBoundary extends React.Component<WorkbenchToolbarErrorBoundaryProps, WorkbenchToolbarErrorBoundaryState> {
    constructor(props: WorkbenchToolbarErrorBoundaryProps) {
        super(props);
        this.state = { failed: false };
    }

    static getDerivedStateFromError(): WorkbenchToolbarErrorBoundaryState {
        return { failed: true };
    }

    componentDidCatch(): void {
        const message = 'The Notebook workbench toolbar could not be displayed. Showing the Classic toolbar instead.';
        const messageService = this.props.messageService;
        if (messageService && typeof messageService.warn === 'function') {
            try {
                const result = messageService.warn(message);
                if (result && typeof (result as Promise<unknown>).catch === 'function') {
                    void (result as Promise<unknown>).catch(() => console.warn('[NukeNotebook]', message));
                }
            } catch {
                console.warn('[NukeNotebook]', message);
            }
        } else {
            console.warn('[NukeNotebook]', message);
        }
    }

    render(): React.ReactNode {
        if (this.state.failed) {
            return (
                <NotebookMainToolbar
                    notebookModel={this.props.notebookModel}
                    menuRegistry={this.props.menuRegistry}
                    notebookKernelService={this.props.notebookKernelService}
                    commandRegistry={this.props.commandRegistry}
                    contextKeyService={this.props.contextKeyService}
                    editorNode={this.props.editorNode}
                    notebookContextManager={this.props.notebookContextManager}
                    contextMenuRenderer={this.props.contextMenuRenderer}
                />
            );
        }
        return this.props.children;
    }
}

function executionEventForNotebook(event: unknown, notebookUri: string): boolean {
    if (!event || typeof event !== 'object') {
        return true;
    }
    const candidate = event as { notebook?: { toString?: () => string } };
    if (candidate.notebook && typeof candidate.notebook.toString === 'function') {
        return candidate.notebook.toString() === notebookUri;
    }
    return true;
}

function toolbarIconClass(icon: string | undefined): string {
    return icon ? `nuke-notebook-workbench-icon ${icon}` : 'nuke-notebook-workbench-icon';
}

function menuEntryRef(
    itemRefs: React.MutableRefObject<Array<HTMLButtonElement | null>>,
    index: number
): (element: HTMLButtonElement | null) => void {
    return (element) => {
        itemRefs.current[index] = element;
    };
}

interface ToolbarMenuItemProps {
    readonly entry: Extract<ToolbarMenuEntry, { readonly kind: 'item' }>;
    readonly itemRef: (element: HTMLButtonElement | null) => void;
    readonly onFocusIndex: (index: number) => void;
    readonly onExecute: (action: ToolbarActionDescriptor) => void;
}

const ToolbarMenuItem: React.FC<ToolbarMenuItemProps> = ({ entry, itemRef, onFocusIndex, onExecute }) => {
    const action = entry.action;
    const disabled = !action.enabled;
    const description = disabled ? action.disabledReason : action.description;
    const isToggle = action.category === 'outline' || action.category === 'inspect';
    const checked = action.checked === true;
    const button = (
        <button
            ref={itemRef}
            type="button"
            role={isToggle ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={isToggle ? (checked ? 'true' : 'false') : undefined}
            aria-label={action.accessibleName ?? action.label}
            tabIndex={-1}
            className={`nuke-notebook-workbench-menu-item${checked ? ' nuke-notebook-workbench-menu-item-checked' : ''}`}
            aria-disabled={disabled ? 'true' : undefined}
            onFocus={() => onFocusIndex(entry.actionIndex)}
            onClick={() => {
                if (disabled) {
                    return;
                }
                onExecute(action);
            }}
        >
            {action.icon && <span className={toolbarIconClass(action.icon)} aria-hidden="true" />}
            <span className="nuke-notebook-workbench-menu-item-text">
                <span className="nuke-notebook-workbench-menu-item-label">{action.label}</span>
                {description && <span className="nuke-notebook-workbench-menu-item-description">{description}</span>}
            </span>
            {isToggle && (
                <span
                    className={`nuke-notebook-workbench-menu-item-check codicon ${checked ? 'codicon-check' : 'codicon-blank'}`}
                    aria-hidden="true"
                />
            )}
        </button>
    );
    if (!disabled) {
        return button;
    }
    return (
        <Tooltip content={action.disabledReason ?? action.tooltip} position="right" stretch>
            {button}
        </Tooltip>
    );
};

interface WorkbenchMenuControlProps {
    readonly control: ToolbarMenuControl;
    readonly tabIndex: 0 | -1;
    readonly registerControl: (key: string, element: HTMLButtonElement | null) => void;
    readonly onFocusControl: (key: string) => void;
    readonly onExecute: (action: ToolbarActionDescriptor) => void;
}

/**
 * Accessible toolbar menu following the shared `NukeActionMenu` keyboard and
 * focus-return contract (Arrow keys/Home/End, Escape returns focus to the
 * trigger, outside click/resize/scroll dismissal). A local menu is used here
 * because the shared descriptor component has no icon, disabled-reason or
 * group-separator rows, and the popup is hosted in a body portal so the
 * toolbar root can clip horizontal overflow without clipping its menus.
 */

const WorkbenchMenuControl: React.FC<WorkbenchMenuControlProps> = ({ control, tabIndex, registerControl, onFocusControl, onExecute }) => {
    const entries = buildMenuEntries(control.groups);
    const actionCount = entries.reduce((count, entry) => (entry.kind === 'item' ? Math.max(count, entry.actionIndex + 1) : count), 0);
    const signature = entries.map((entry) => (entry.kind === 'item' ? `i:${entry.action.key}` : `s:${entry.key}`)).join('|');
    const [state, setState] = React.useState<ToolbarMenuState>(CLOSED_TOOLBAR_MENU);
    const stateRef = React.useRef(state);
    stateRef.current = state;
    const [position, setPosition] = React.useState<React.CSSProperties>({});
    const wrapperRef = React.useRef<HTMLDivElement>(null);
    const triggerRef = React.useRef<HTMLButtonElement>(null);
    const layerRef = React.useRef<HTMLDivElement>(null);
    const itemRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
    const menuId = React.useId();

    const closeMenu = React.useCallback((returnFocus: boolean): void => {
        setState(CLOSED_TOOLBAR_MENU);
        if (returnFocus) {
            triggerRef.current?.focus();
        }
    }, []);

    const computePosition = (trigger: HTMLButtonElement): React.CSSProperties => {
        const rect = trigger.getBoundingClientRect();
        const margin = 8;
        const viewportWidth = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : rect.right + 320;
        const viewportHeight =
            typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : rect.bottom + 480;
        const top = Math.min(Math.max(rect.bottom + 4, margin), Math.max(margin, viewportHeight - margin - 80));
        const maxHeight = Math.max(80, viewportHeight - top - margin);
        const style: React.CSSProperties = { position: 'fixed', top, maxHeight, overflowY: 'hidden' };
        const alignEnd = control.menuKind === 'more' || rect.left > viewportWidth / 2;
        if (alignEnd) {
            style.right = Math.max(margin, viewportWidth - rect.right);
        } else {
            style.left = Math.max(margin, Math.min(rect.left, Math.max(margin, viewportWidth - margin - 220)));
        }
        return style;
    };

    const openMenu = (edge: 'first' | 'last'): void => {
        if (actionCount <= 0) {
            return;
        }
        const trigger = triggerRef.current;
        if (trigger) {
            setPosition(computePosition(trigger));
        }
        setState(openToolbarMenu(actionCount, edge).state);
    };

    React.useEffect(() => {
        if (!state.open || state.activeIndex < 0) {
            return;
        }
        itemRefs.current[state.activeIndex]?.focus();
    }, [state.open, state.activeIndex]);

    const previousSignatureRef = React.useRef(signature);
    React.useEffect(() => {
        if (previousSignatureRef.current === signature) {
            return;
        }
        previousSignatureRef.current = signature;
        if (!stateRef.current.open) {
            return;
        }
        setState(CLOSED_TOOLBAR_MENU);
        triggerRef.current?.focus();
    }, [signature]);

    React.useEffect(() => {
        if (!state.open || typeof document === 'undefined' || typeof window === 'undefined') {
            return undefined;
        }
        const onPointerDown = (event: MouseEvent): void => {
            const target = event.target;
            if (!(target instanceof Node)) {
                return;
            }
            if (wrapperRef.current?.contains(target) || layerRef.current?.contains(target)) {
                return;
            }
            closeMenu(false);
        };
        // Theia keybindings can consume Escape before it bubbles through the
        // React root, so close from the capture phase while the menu is open.
        const onEscapeKey = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            closeMenu(true);
        };
        const onResize = (): void => closeMenu(true);
        const onScroll = (event: Event): void => {
            const target = event.target;
            if (target instanceof Node && layerRef.current?.contains(target)) {
                return;
            }
            closeMenu(true);
        };
        document.addEventListener('mousedown', onPointerDown, true);
        document.addEventListener('keydown', onEscapeKey, true);
        window.addEventListener('resize', onResize);
        window.addEventListener('scroll', onScroll, true);
        return () => {
            document.removeEventListener('mousedown', onPointerDown, true);
            document.removeEventListener('keydown', onEscapeKey, true);
            window.removeEventListener('resize', onResize);
            window.removeEventListener('scroll', onScroll, true);
        };
    }, [state.open, closeMenu]);

    const assignTriggerRef = React.useCallback(
        (element: HTMLButtonElement | null): void => {
            triggerRef.current = element;
            registerControl(control.key, element);
        },
        [control.key, registerControl]
    );

    const onTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            if (!state.open) {
                openMenu(event.key === 'ArrowUp' ? 'last' : 'first');
                return;
            }
            const transition = handleToolbarMenuKey(state, event.key, actionCount);
            if (transition) {
                setState(transition.state);
                if (transition.focus === 'trigger') {
                    triggerRef.current?.focus();
                }
            }
        } else if (event.key === 'Escape' && state.open) {
            event.preventDefault();
            event.stopPropagation();
            closeMenu(true);
        }
    };

    const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        if (!state.open) {
            return;
        }
        if (event.key === 'Tab') {
            // Restore focus to the trigger before the browser's default Tab
            // advances, so focus moves to the control after the trigger rather
            // than escaping the popup portal to the application menu.
            closeMenu(true);
            return;
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.stopPropagation();
            return;
        }
        const transition = handleToolbarMenuKey(state, event.key, actionCount);
        if (!transition) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        setState(transition.state);
        if (transition.focus === 'trigger') {
            triggerRef.current?.focus();
        }
    };

    const triggerClassName = `nuke-notebook-workbench-control nuke-notebook-workbench-menu-trigger${
        control.display === 'icon' ? ' nuke-notebook-workbench-control-icon-only' : ''
    }`;

    const portal =
        state.open && typeof document !== 'undefined'
            ? ReactDOM.createPortal(
                  <div ref={layerRef} className="nuke-notebook-workbench nuke-notebook-workbench-menu-layer" style={position}>
                      <div
                          id={menuId}
                          className="nuke-notebook-workbench-menu-popup"
                          role="menu"
                          aria-label={control.label}
                          onKeyDown={onMenuKeyDown}
                      >
                          {entries.map((entry) =>
                              entry.kind === 'separator' ? (
                                  <div key={entry.key} role="separator" className="nuke-notebook-workbench-menu-separator" />
                              ) : (
                                  <ToolbarMenuItem
                                      key={entry.action.key}
                                      entry={entry}
                                      itemRef={menuEntryRef(itemRefs, entry.actionIndex)}
                                      onFocusIndex={(index) =>
                                          setState((previous) =>
                                              previous.open && previous.activeIndex !== index
                                                  ? { ...previous, activeIndex: index }
                                                  : previous
                                          )
                                      }
                                      onExecute={(action) => {
                                          closeMenu(true);
                                          onExecute(action);
                                      }}
                                  />
                              )
                          )}
                      </div>
                  </div>,
                  document.body
              )
            : null;

    return (
        <div ref={wrapperRef} className="nuke-notebook-workbench-menu-root">
            <Tooltip content={control.tooltip} position="bottom">
                <button
                    ref={assignTriggerRef}
                    type="button"
                    className={triggerClassName}
                    aria-label={control.label}
                    aria-haspopup="menu"
                    aria-expanded={state.open}
                    aria-controls={state.open ? menuId : undefined}
                    tabIndex={tabIndex}
                    data-nuke-workbench-control="true"
                    data-nuke-workbench-key={control.key}
                    onFocus={() => onFocusControl(control.key)}
                    onClick={() => {
                        if (state.open) {
                            closeMenu(false);
                        } else {
                            openMenu('first');
                        }
                    }}
                    onKeyDown={onTriggerKeyDown}
                >
                    {control.icon && <span className={toolbarIconClass(control.icon)} aria-hidden="true" />}
                    {control.display === 'label' && <span className="nuke-notebook-workbench-control-label">{control.label}</span>}
                </button>
            </Tooltip>
            {portal}
        </div>
    );
};

const WorkbenchActionControl: React.FC<{
    readonly control: Extract<ToolbarControlDescriptor, { readonly type: 'action' }>;
    readonly tabIndex: 0 | -1;
    readonly expanded?: boolean;
    readonly controlsId?: string;
    readonly registerControl: (key: string, element: HTMLButtonElement | null) => void;
    readonly onFocusControl: (key: string) => void;
    readonly onActivate: (action: ToolbarActionDescriptor) => void;
}> = ({ control, tabIndex, expanded, controlsId, registerControl, onFocusControl, onActivate }) => {
    const action = control.action;
    const disabled = !action.enabled;
    const showLabel = control.display === 'label' || !action.icon;
    const tooltip = disabled ? (action.disabledReason ?? action.tooltip) : action.tooltip;
    const isPaneToggle = action.category === 'outline' || action.category === 'inspect';
    const active = isPaneToggle && expanded === true;
    const assignRef = React.useCallback(
        (element: HTMLButtonElement | null): void => registerControl(control.key, element),
        [control.key, registerControl]
    );
    const className = [
        'nuke-notebook-workbench-control',
        control.variant === 'primary' ? 'nuke-notebook-workbench-action-primary' : '',
        action.category === 'interrupt' ? 'nuke-notebook-workbench-action-interrupt' : '',
        active ? 'nuke-notebook-workbench-control-active' : '',
        showLabel ? '' : 'nuke-notebook-workbench-control-icon-only'
    ]
        .filter((part) => part.length > 0)
        .join(' ');
    return (
        <div className="nuke-notebook-workbench-control-slot">
            <Tooltip content={tooltip || action.label} position="bottom">
                <button
                    ref={assignRef}
                    type="button"
                    className={className}
                    aria-label={action.accessibleName ?? action.label}
                    aria-expanded={isPaneToggle ? (expanded ? 'true' : 'false') : undefined}
                    aria-controls={isPaneToggle && expanded ? controlsId : undefined}
                    aria-disabled={disabled ? 'true' : undefined}
                    aria-pressed={!isPaneToggle && action.checked ? 'true' : undefined}
                    tabIndex={tabIndex}
                    data-nuke-workbench-control="true"
                    data-nuke-workbench-key={control.key}
                    onFocus={() => onFocusControl(control.key)}
                    onClick={() => {
                        if (disabled) {
                            return;
                        }
                        onActivate(action);
                    }}
                >
                    {action.icon && <span className={toolbarIconClass(action.icon)} aria-hidden="true" />}
                    {showLabel && <span className="nuke-notebook-workbench-control-label">{action.label}</span>}
                </button>
            </Tooltip>
        </div>
    );
};

const WorkbenchKernelControl: React.FC<{
    readonly control: Extract<ToolbarControlDescriptor, { readonly type: 'kernel' }>;
    readonly tabIndex: 0 | -1;
    readonly registerControl: (key: string, element: HTMLButtonElement | null) => void;
    readonly onFocusControl: (key: string) => void;
    readonly onActivate: (action: ToolbarActionDescriptor) => void;
}> = ({ control, tabIndex, registerControl, onFocusControl, onActivate }) => {
    const presentation: KernelPresentation = control.presentation;
    const action = control.action;
    const disabled = !action.enabled;
    const display = control.display;
    const showLabel = display !== 'icon';
    const showStatusText = presentation.showStatusText;
    const tooltip = disabled ? (action.disabledReason ?? presentation.tooltip) : presentation.tooltip;
    const assignRef = React.useCallback(
        (element: HTMLButtonElement | null): void => registerControl(control.key, element),
        [control.key, registerControl]
    );
    const className = [
        'nuke-notebook-workbench-control',
        'nuke-notebook-workbench-kernel',
        display === 'icon' ? 'nuke-notebook-workbench-control-icon-only' : ''
    ]
        .filter((part) => part.length > 0)
        .join(' ');
    return (
        <div
            className={`nuke-notebook-workbench-control-slot nuke-notebook-workbench-kernel-slot nuke-notebook-workbench-kernel-${display}`}
        >
            <Tooltip content={tooltip || presentation.accessibleName} position="bottom">
                <button
                    ref={assignRef}
                    type="button"
                    className={className}
                    aria-label={presentation.accessibleName}
                    aria-disabled={disabled ? 'true' : undefined}
                    tabIndex={tabIndex}
                    data-nuke-workbench-control="true"
                    data-nuke-workbench-key={control.key}
                    onFocus={() => onFocusControl(control.key)}
                    onClick={() => {
                        if (disabled) {
                            return;
                        }
                        onActivate(action);
                    }}
                >
                    {display === 'icon' ? (
                        <>
                            {action.icon && <span className={toolbarIconClass(action.icon)} aria-hidden="true" />}
                            <span
                                className={`nuke-notebook-workbench-kernel-status-dot nuke-notebook-workbench-status-${presentation.status}`}
                                aria-hidden="true"
                            />
                        </>
                    ) : (
                        <>
                            <span
                                className={`nuke-notebook-workbench-kernel-status-dot nuke-notebook-workbench-status-${presentation.status}`}
                                aria-hidden="true"
                            />
                            {showLabel && <span className="nuke-notebook-workbench-kernel-label">{presentation.label}</span>}
                            {showStatusText && presentation.statusText && (
                                <span className="nuke-notebook-workbench-kernel-status-text">{presentation.statusText}</span>
                            )}
                            <span
                                className={
                                    toolbarIconClass(WORKBENCH_TOOLBAR_CONFIG.icons.chevronDown) + ' nuke-notebook-workbench-kernel-chevron'
                                }
                                aria-hidden="true"
                            />
                        </>
                    )}
                </button>
            </Tooltip>
        </div>
    );
};

function buildRowKey(control: ToolbarControlDescriptor): string {
    return control.key;
}

/** Presentational Nuke Notebook Workbench main toolbar. */
const WorkbenchNotebookMainToolbarView: React.FC<WorkbenchNotebookMainToolbarProps> = (props) => {
    const rootRef = React.useRef<HTMLDivElement>(null);
    const [width, setWidth] = React.useState<number | undefined>(undefined);
    const [, setRevision] = React.useState(0);
    const [activeKey, setActiveKey] = React.useState<string | undefined>(undefined);
    const activeKeyRef = React.useRef<string | undefined>(undefined);
    activeKeyRef.current = activeKey;
    const modelDisposedRef = React.useRef(false);
    const controlRefs = React.useRef(new Map<string, HTMLButtonElement>());
    const latestControlsRef = React.useRef<readonly ToolbarControlDescriptor[]>([]);
    const previousVisibleKeysSignatureRef = React.useRef<string | undefined>(undefined);

    const registerControl = React.useCallback((key: string, element: HTMLButtonElement | null): void => {
        if (element) {
            controlRefs.current.set(key, element);
        } else {
            controlRefs.current.delete(key);
        }
    }, []);

    const focusControl = React.useCallback((key: string): void => {
        setActiveKey(key);
        activeKeyRef.current = key;
        controlRefs.current.get(key)?.focus();
    }, []);

    const handleControlFocus = React.useCallback((key: string): void => {
        setActiveKey(key);
        activeKeyRef.current = key;
    }, []);

    // Measure the toolbar root, not the window. Default to the wide layout
    // until the first measurement (for server rendering and tests).
    useIsomorphicLayoutEffect(() => {
        const root = rootRef.current;
        if (!root) {
            return undefined;
        }
        let disposed = false;
        let frame: number | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const apply = (value: number | undefined): void => {
            if (disposed || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
                return;
            }
            setWidth((previous) => (previous !== undefined && Math.abs(previous - value) < 0.5 ? previous : Math.round(value * 100) / 100));
        };
        const measure = (): void => {
            if (disposed) {
                return;
            }
            try {
                const rect = root.getBoundingClientRect();
                apply(rect.width > 0 ? rect.width : root.clientWidth);
            } catch {
                // Measurement can fail while detaching.
            }
        };
        const scheduleMeasure = (): void => {
            if (disposed || frame !== undefined || timer !== undefined) {
                return;
            }
            if (typeof requestAnimationFrame === 'function') {
                frame = requestAnimationFrame(() => {
                    frame = undefined;
                    measure();
                });
            } else {
                timer = setTimeout(() => {
                    timer = undefined;
                    measure();
                }, 0);
            }
        };
        if (typeof ResizeObserver === 'undefined') {
            scheduleMeasure();
            return () => {
                disposed = true;
                if (frame !== undefined && typeof cancelAnimationFrame === 'function') {
                    cancelAnimationFrame(frame);
                }
                if (timer !== undefined) {
                    clearTimeout(timer);
                }
            };
        }
        const onResize = (entries: ResizeObserverEntry[]): void => {
            if (disposed) {
                return;
            }
            const entry =
                Array.isArray(entries) && entries.length > 0
                    ? (entries.find((candidate) => candidate.target === root) ?? entries[0])
                    : undefined;
            const borderBoxSize = entry
                ? (entry as unknown as { borderBoxSize?: ResizeObserverSize | readonly ResizeObserverSize[] }).borderBoxSize
                : undefined;
            const size = Array.isArray(borderBoxSize) ? borderBoxSize[0] : borderBoxSize;
            const width = size && typeof size.inlineSize === 'number' ? size.inlineSize : entry?.contentRect?.width;
            if (typeof width === 'number' && Number.isFinite(width) && width > 0) {
                apply(width);
            } else {
                scheduleMeasure();
            }
        };
        const observer = new ResizeObserver(onResize);
        observer.observe(root);
        return () => {
            disposed = true;
            observer.disconnect();
            if (frame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(frame);
            }
            if (timer !== undefined) {
                clearTimeout(timer);
            }
        };
    }, []);

    // Subscribe to live menu, command, context, kernel, session and execution
    // changes. All subscriptions are disposed on unmount; state changes only
    // schedule a re-render and never invoke commands.
    React.useEffect(() => {
        modelDisposedRef.current = false;
        let disposed = false;
        let frame: number | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let pending = false;
        const disposers: Array<() => void> = [];
        const schedule = (): void => {
            if (disposed || pending) {
                return;
            }
            pending = true;
            const run = (): void => {
                frame = undefined;
                timer = undefined;
                pending = false;
                if (!disposed) {
                    setRevision((value) => value + 1);
                }
            };
            if (typeof requestAnimationFrame === 'function') {
                frame = requestAnimationFrame(run);
            } else {
                timer = setTimeout(run, 0);
            }
        };
        const keep = (eventLike: unknown, listener: (...args: any[]) => void): void => {
            if (typeof eventLike !== 'function') {
                return;
            }
            try {
                const result = (eventLike as (callback: (...args: any[]) => void) => unknown)(listener);
                if (result && typeof result === 'object' && typeof (result as { dispose?: unknown }).dispose === 'function') {
                    const disposable = result as { dispose(): void };
                    disposers.push(() => disposable.dispose());
                } else if (typeof result === 'function') {
                    disposers.push(result as () => void);
                }
            } catch {
                // Optional service event unavailable in this host.
            }
        };

        const kernelService = props.notebookKernelService;
        keep(kernelService.onDidChangeSelectedKernel, schedule);
        keep(kernelService.onDidAddKernel, schedule);
        keep(kernelService.onDidRemoveKernel, schedule);
        const kernelExtras = kernelService as unknown as {
            onDidChangeNotebookAffinity?: unknown;
            onDidChangeAffinity?: unknown;
        };
        keep(kernelExtras.onDidChangeNotebookAffinity ?? kernelExtras.onDidChangeAffinity, schedule);
        keep(props.menuRegistry.onDidChange, schedule);
        keep(props.contextKeyService.onDidChange, schedule);
        keep((props.commandRegistry as unknown as { onCommandsChanged?: unknown }).onCommandsChanged, schedule);
        if (props.sessionService) {
            keep(props.sessionService.onDidChangeSessions, schedule);
        }
        if (props.executionStateService) {
            keep(props.executionStateService.onDidChangeExecution, (event: unknown) => {
                let uri = '';
                try {
                    uri = props.notebookModel.uri.toString();
                } catch {
                    return;
                }
                if (executionEventForNotebook(event, uri)) {
                    schedule();
                }
            });
        }
        if (props.kernelController) {
            keep((listener: () => void) => props.kernelController!.onDidChangeReadiness(listener), schedule);
        }
        const modelExtras = props.notebookModel as unknown as { onDidDispose?: unknown };
        keep(modelExtras.onDidDispose, () => {
            modelDisposedRef.current = true;
            schedule();
        });

        return () => {
            disposed = true;
            if (frame !== undefined && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(frame);
            }
            if (timer !== undefined) {
                clearTimeout(timer);
            }
            for (const dispose of disposers) {
                try {
                    dispose();
                } catch {
                    // Ignore disposal errors from already-disposed services.
                }
            }
        };
    }, [
        props.notebookModel,
        props.menuRegistry,
        props.notebookKernelService,
        props.commandRegistry,
        props.contextKeyService,
        props.sessionService,
        props.executionStateService,
        props.kernelController
    ]);

    const buildViewModel = (measuredWidth: number | undefined): WorkbenchToolbarViewModel => {
        let menuChildren: readonly ToolbarMenuNodeLike[] = [];
        try {
            const menu = props.menuRegistry.getMenu(NotebookMenus.NOTEBOOK_MAIN_TOOLBAR);
            menuChildren = (menu?.children ?? []) as unknown as readonly ToolbarMenuNodeLike[];
        } catch {
            menuChildren = [];
        }

        let selectedKernel: ReturnType<NotebookKernelService['getSelectedNotebookKernel']>;
        try {
            selectedKernel = props.notebookKernelService.getSelectedNotebookKernel(props.notebookModel);
        } catch {
            selectedKernel = undefined;
        }

        let sessionState: NotebookSessionState | undefined;
        if (props.sessionService && typeof props.sessionService.getSessionState === 'function') {
            try {
                const candidate = props.sessionService.getSessionState(props.notebookModel.uri);
                const expectedUri = props.notebookModel.uri.toString();
                if (candidate && (typeof candidate.notebookUri !== 'string' || candidate.notebookUri === expectedUri)) {
                    let live = true;
                    if (props.notebookService && typeof props.notebookService.getNotebookEditorModel === 'function') {
                        try {
                            live = props.notebookService.getNotebookEditorModel(props.notebookModel.uri) === props.notebookModel;
                        } catch {
                            live = true;
                        }
                    }
                    if (live) {
                        sessionState = candidate;
                    }
                }
            } catch {
                sessionState = undefined;
            }
        }

        let executionRunning = false;
        if (props.executionStateService && typeof props.executionStateService.getCellExecution === 'function') {
            const cells = Array.isArray(props.notebookModel.cells) ? props.notebookModel.cells : [];
            for (const cell of cells) {
                const cellUri = (cell as { uri?: unknown }).uri;
                if (!cellUri) {
                    continue;
                }
                try {
                    const execution = props.executionStateService.getCellExecution(
                        cellUri as Parameters<NotebookExecutionStateService['getCellExecution']>[0]
                    );
                    if (execution) {
                        executionRunning = true;
                        break;
                    }
                } catch {
                    // Ignore cells that are not valid execution targets.
                }
            }
        }

        const nativeExecutionEnabled = isNativeExecutionAvailable(props.kernelController);

        const kernelConnectionState = (selectedKernel as unknown as { connectionState?: unknown } | undefined)?.connectionState;
        const selectedKernelLike = selectedKernel
            ? {
                  ...(selectedKernel.label ? { label: selectedKernel.label } : {}),
                  ...(selectedKernel.description ? { description: selectedKernel.description } : {}),
                  ...(selectedKernel.detail ? { detail: selectedKernel.detail } : {}),
                  ...(kernelConnectionState !== undefined ? { connectionState: kernelConnectionState } : {})
              }
            : undefined;

        const input: WorkbenchToolbarBuildInput = {
            config: WORKBENCH_TOOLBAR_CONFIG,
            menuPath: [...NotebookMenus.NOTEBOOK_MAIN_TOOLBAR],
            menuChildren,
            contextMatcher: props.contextKeyService as unknown as ToolbarContextMatcher,
            editorNode: props.editorNode,
            notebookUri: props.notebookModel.uri,
            selectKernelModel: props.notebookModel,
            commandRegistry: props.commandRegistry as unknown as ToolbarCommandLookup,
            nativeExecutionEnabled,
            readOnly: !!props.notebookModel.readOnly,
            ...(selectedKernelLike ? { selectedKernel: selectedKernelLike } : {}),
            ...(sessionState ? { sessionState: sessionState as unknown as KernelSessionStateLike } : {}),
            executionRunning,
            outlineVisible: props.outlineVisible === true,
            inspectorVisible: props.inspectorVisible === true,
            ...(measuredWidth !== undefined ? { width: measuredWidth } : {})
        };
        return buildWorkbenchToolbarViewModel(input);
    };

    const reportError = (message: string): void => {
        const messageService = props.messageService;
        if (messageService && typeof messageService.warn === 'function') {
            try {
                const result = messageService.warn(message);
                if (result && typeof (result as Promise<unknown>).catch === 'function') {
                    void (result as Promise<unknown>).catch(() => console.warn('[NukeNotebook]', message));
                }
            } catch {
                console.warn('[NukeNotebook]', message);
            }
        } else {
            console.warn('[NukeNotebook]', message);
        }
    };

    const invokeDescriptor = async (candidate: ToolbarActionDescriptor): Promise<void> => {
        if (modelDisposedRef.current) {
            return;
        }
        let fresh: WorkbenchToolbarViewModel;
        try {
            fresh = buildViewModel(width);
        } catch (error) {
            reportError(boundedCommandErrorMessage(candidate.label, error));
            return;
        }
        const action = findToolbarActionByKey(fresh, candidate.key);
        if (!action || !action.enabled || !action.visible) {
            return;
        }
        try {
            if (action.invocation.kind === 'pane') {
                // Embedded panes are toggled on the editor-local layout controller;
                // never execute the global outline/results dock command from here.
                props.layout?.togglePane(action.invocation.pane);
            } else if (action.invocation.kind === 'menu') {
                const run = action.invocation.node.run;
                if (typeof run !== 'function') {
                    throw new Error('The command is no longer available.');
                }
                await run.call(action.invocation.node, [...action.invocation.menuPath], action.invocation.uri);
            } else {
                await props.commandRegistry.executeCommand(action.invocation.commandId, ...action.invocation.args);
            }
        } catch (error) {
            reportError(boundedCommandErrorMessage(action.label, error));
        }
    };

    const viewModel = buildViewModel(width);
    const visibleKeys = toolbarControlKeys(viewModel);
    const visibleKeysSignature = visibleKeys.join('\u0000');
    latestControlsRef.current = viewModel.controls;

    React.useEffect(() => {
        const previousSignature = previousVisibleKeysSignatureRef.current;
        previousVisibleKeysSignatureRef.current = visibleKeysSignature;
        if (previousSignature === undefined || previousSignature === visibleKeysSignature) {
            return;
        }
        const previousActive = activeKeyRef.current;
        if (!previousActive || visibleKeys.includes(previousActive)) {
            return;
        }
        const hostKey = findMenuControlKeyForAction(latestControlsRef.current, previousActive);
        const moreKey = latestControlsRef.current.find((control) => control.type === 'menu' && control.menuKind === 'more')?.key;
        const recovery = resolveRovingRecoveryKey(previousActive, visibleKeys, hostKey ?? moreKey);
        if (!recovery) {
            return;
        }
        setActiveKey(recovery);
        activeKeyRef.current = recovery;
        const root = rootRef.current;
        if (root && typeof document !== 'undefined') {
            const active = document.activeElement;
            const focusLostFromToolbar = !active || active === document.body;
            if (root.contains(active) || focusLostFromToolbar) {
                controlRefs.current.get(recovery)?.focus();
            }
        }
    }, [visibleKeysSignature]);

    const onToolbarKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        const key = event.key;
        if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') {
            return;
        }
        const target = event.target as HTMLElement | null;
        if (!target) {
            return;
        }
        if (target.closest('[role="menu"]')) {
            return;
        }
        const controlElement = target.closest<HTMLElement>('[data-nuke-workbench-control="true"]');
        if (!controlElement) {
            return;
        }
        const currentKey = controlElement.dataset.nukeWorkbenchKey || resolveActiveToolbarKey(activeKey, visibleKeys);
        const nextKey = moveRovingFocusKey(visibleKeys, currentKey, key);
        if (!nextKey) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        focusControl(nextKey);
    };

    const renderControl = (control: ToolbarControlDescriptor): React.ReactNode => {
        const tabIndex = resolveRovingTabIndex(activeKey, visibleKeys, control.key);
        if (control.type === 'action') {
            const paneExpanded =
                control.action.category === 'outline'
                    ? props.outlineVisible === true
                    : control.action.category === 'inspect'
                      ? props.inspectorVisible === true
                      : undefined;
            const paneControlsId =
                control.action.category === 'outline'
                    ? props.outlinePaneId
                    : control.action.category === 'inspect'
                      ? props.inspectorPaneId
                      : undefined;
            return (
                <WorkbenchActionControl
                    key={buildRowKey(control)}
                    control={control}
                    tabIndex={tabIndex}
                    expanded={paneExpanded}
                    controlsId={paneControlsId}
                    registerControl={registerControl}
                    onFocusControl={handleControlFocus}
                    onActivate={(action) => {
                        void invokeDescriptor(action);
                    }}
                />
            );
        }
        if (control.type === 'kernel') {
            return (
                <WorkbenchKernelControl
                    key={buildRowKey(control)}
                    control={control}
                    tabIndex={tabIndex}
                    registerControl={registerControl}
                    onFocusControl={handleControlFocus}
                    onActivate={(action) => {
                        void invokeDescriptor(action);
                    }}
                />
            );
        }
        return (
            <WorkbenchMenuControl
                key={buildRowKey(control)}
                control={control}
                tabIndex={tabIndex}
                registerControl={registerControl}
                onFocusControl={handleControlFocus}
                onExecute={(action) => {
                    void invokeDescriptor(action);
                }}
            />
        );
    };

    const groupedNodes: Array<{ id: string; items: React.ReactNode[]; index: number }> = [];
    let currentGroup: { id: string; items: React.ReactNode[]; index: number } | undefined;
    for (const control of viewModel.controls) {
        if (!currentGroup || currentGroup.id !== control.group) {
            if (currentGroup) {
                groupedNodes.push(currentGroup);
            }
            currentGroup = { id: control.group, items: [], index: groupedNodes.length };
        }
        currentGroup.items.push(renderControl(control));
    }
    if (currentGroup) {
        groupedNodes.push(currentGroup);
    }
    const rightGroupIds = new Set(['session', 'inspect']);
    const leftGroups = groupedNodes.filter((group) => !rightGroupIds.has(group.id));
    const rightGroups = groupedNodes.filter((group) => rightGroupIds.has(group.id));
    const leftNodes = leftGroups.map((group, index) => {
        const separator = index > 0 && (group.id === 'insertion' || group.id === 'execution');
        return (
            <React.Fragment key={`group:${group.id}:${group.index}`}>
                {separator && (
                    <span
                        className="nuke-notebook-workbench-toolbar-separator"
                        role="separator"
                        aria-orientation="vertical"
                        aria-hidden="true"
                    />
                )}
                <div className="nuke-notebook-workbench-group" data-nuke-workbench-group={group.id}>
                    {group.items}
                </div>
            </React.Fragment>
        );
    });
    const rightNodes = rightGroups.map((group) => (
        <div key={`group:${group.id}:${group.index}`} className="nuke-notebook-workbench-group" data-nuke-workbench-group={group.id}>
            {group.items}
        </div>
    ));

    const toolbarClassName = [
        'nuke-notebook-workbench',
        'nuke-notebook-workbench-toolbar',
        `nuke-notebook-workbench-tier-${viewModel.layout.tier}`,
        viewModel.layout.allowWrap ? 'nuke-notebook-workbench-allow-wrap' : ''
    ]
        .filter((part) => part.length > 0)
        .join(' ');

    return (
        <div
            ref={rootRef}
            className={toolbarClassName}
            role="toolbar"
            aria-label={WORKBENCH_TOOLBAR_CONFIG.labels.toolbar}
            aria-orientation="horizontal"
            onKeyDown={onToolbarKeyDown}
        >
            <div className="nuke-notebook-workbench-toolbar-left">{leftNodes}</div>
            {rightGroups.length > 0 && leftGroups.length > 0 && (
                <div className="nuke-notebook-workbench-toolbar-spacer" aria-hidden="true" />
            )}
            {rightGroups.length > 0 && <div className="nuke-notebook-workbench-toolbar-right">{rightNodes}</div>}
        </div>
    );
};

export const WorkbenchNotebookMainToolbar = React.memo(WorkbenchNotebookMainToolbarView);

/**
 * Workbench replacement for `NotebookMainToolbarRenderer`. Bound in the
 * per-editor child container for standard notebooks in workbench mode.
 *
 * It extends the stock renderer only so the child-container `rebind` accepts
 * the class as the renderer token type; `render` is fully replaced and the
 * stock toolbar component is used only by the error-boundary fallback.
 */
@injectable()
export class WorkbenchNotebookMainToolbarRenderer extends NotebookMainToolbarRenderer {
    @inject(NotebookKernelService)
    protected readonly notebookKernelService: NotebookKernelService;

    @inject(CommandRegistry)
    protected readonly commandRegistry: CommandRegistry;

    @inject(MenuModelRegistry)
    protected readonly menuRegistry: MenuModelRegistry;

    @inject(ContextKeyService)
    protected readonly contextKeyService: ContextKeyService;

    @inject(NotebookContextManager)
    protected readonly notebookContextManager: NotebookContextManager;

    @inject(ContextMenuRenderer)
    protected readonly contextMenuRenderer: ContextMenuRenderer;

    @inject(NotebookSessionService)
    @optional()
    protected readonly notebookSessionService?: NotebookSessionService;

    @inject(NotebookKernelController)
    @optional()
    protected readonly notebookKernelController?: NotebookKernelController;

    @inject(NotebookExecutionStateService)
    @optional()
    protected readonly executionStateService?: NotebookExecutionStateService;

    @inject(NotebookService)
    @optional()
    protected readonly notebookService?: NotebookService;

    @inject(MessageService)
    @optional()
    protected readonly messageService?: MessageService;

    @inject(NotebookWorkbenchContext)
    @optional()
    protected readonly workbenchContext?: NotebookWorkbenchContext;

    render(notebookModel: NotebookModel, editorNode: HTMLElement): React.ReactNode {
        const stockProps: NotebookMainToolbarProps = {
            notebookModel,
            menuRegistry: this.menuRegistry,
            notebookKernelService: this.notebookKernelService,
            commandRegistry: this.commandRegistry,
            contextKeyService: this.contextKeyService,
            editorNode,
            notebookContextManager: this.notebookContextManager,
            contextMenuRenderer: this.contextMenuRenderer
        };
        const toolbarElements = {
            notebookModel,
            editorNode,
            menuRegistry: this.menuRegistry,
            notebookKernelService: this.notebookKernelService,
            commandRegistry: this.commandRegistry,
            contextKeyService: this.contextKeyService,
            sessionService: this.notebookSessionService,
            kernelController: this.notebookKernelController,
            executionStateService: this.executionStateService,
            notebookService: this.notebookService,
            messageService: this.messageService
        };
        const runtimeStatus = (
            <>
                <WorkbenchNotebookCompatibilityBanner
                    notebookModel={notebookModel}
                    commandRegistry={this.commandRegistry}
                    messageService={this.messageService}
                />
                <WorkbenchNotebookRuntimeStatus
                    notebookModel={notebookModel}
                    commandRegistry={this.commandRegistry}
                    notebookKernelService={this.notebookKernelService}
                    contextKeyService={this.contextKeyService}
                    sessionService={this.notebookSessionService}
                    kernelController={this.notebookKernelController}
                    executionStateService={this.executionStateService}
                    notebookService={this.notebookService}
                    messageService={this.messageService}
                    {...(this.workbenchContext ? { parameterSweep: this.workbenchContext.parameterSweep } : {})}
                />
            </>
        );
        const context = this.workbenchContext;
        if (context) {
            return (
                <WorkbenchToolbarErrorBoundary {...stockProps} messageService={this.messageService}>
                    <WorkbenchNotebookShell
                        notebookModel={notebookModel}
                        editorNode={editorNode}
                        context={context}
                        runtimeStatus={runtimeStatus}
                        kernelController={this.notebookKernelController}
                        renderToolbar={(layout: DerivedWorkbenchLayout, paneIds) => (
                            <WorkbenchNotebookMainToolbar
                                {...toolbarElements}
                                layout={context.layout}
                                outlineVisible={layout.outlineVisible}
                                inspectorVisible={layout.inspectorVisible}
                                outlinePaneId={paneIds.outline}
                                inspectorPaneId={paneIds.inspector}
                            />
                        )}
                    />
                </WorkbenchToolbarErrorBoundary>
            );
        }
        return (
            <>
                <WorkbenchToolbarErrorBoundary {...stockProps} messageService={this.messageService}>
                    <WorkbenchNotebookMainToolbar {...toolbarElements} />
                </WorkbenchToolbarErrorBoundary>
                {runtimeStatus}
            </>
        );
    }
}
