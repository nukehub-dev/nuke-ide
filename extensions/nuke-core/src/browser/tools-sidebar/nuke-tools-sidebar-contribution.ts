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
 * Nuke Tools Sidebar View Contribution
 *
 * Registers the Nuke Tools sidebar as a first-class Theia view and exposes a
 * command to focus it from the command palette.
 *
 * @module nuke-core/browser/tools-sidebar
 */

import * as React from '@theia/core/shared/react';
import { inject, injectable } from '@theia/core/shared/inversify';
import { AbstractViewContribution, FrontendApplicationContribution, FrontendApplication } from '@theia/core/lib/browser';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { TabBarToolbarContribution, TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { codicon } from '@theia/core/lib/browser/widgets/widget';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { Emitter } from '@theia/core/lib/common/event';
import { MenuModelRegistry } from '@theia/core/lib/common/menu';
import { NUKE_TOOLS_LAYOUT_LABELS, NukeToolsLayout, NukeToolsSidebarWidget } from './nuke-tools-sidebar-widget';

export namespace NukeToolsSidebarCommands {
    export const FOCUS = {
        id: 'nuke.tools.focus',
        label: 'Nuke: Focus Tools Sidebar'
    };
}

/** Storage key tracking that the sidebar has been added to the layout once. */
const SIDEBAR_ADDED_KEY = 'nuke-tools-sidebar:added';
const LAYOUT_MENU = ['nuke-tools-sidebar-layout'];
const LAYOUTS = (Object.keys(NUKE_TOOLS_LAYOUT_LABELS) as NukeToolsLayout[]).map((layout) => ({
    layout,
    command: { id: `nuke.tools.layout.${layout}`, label: NUKE_TOOLS_LAYOUT_LABELS[layout] }
}));

@injectable()
export class NukeToolsSidebarContribution
    extends AbstractViewContribution<NukeToolsSidebarWidget>
    implements FrontendApplicationContribution, TabBarToolbarContribution
{
    @inject(ContextMenuRenderer)
    protected readonly contextMenus: ContextMenuRenderer;

    protected readonly layoutChanged = new Emitter<void>();

    constructor() {
        super({
            widgetId: NukeToolsSidebarWidget.ID,
            widgetName: NukeToolsSidebarWidget.LABEL,
            defaultWidgetOptions: {
                area: 'left',
                // Place the Nuke Tools icon between Source Control (Theia rank 300) and Extensions (Theia rank 500).
                rank: 400
            }
        });
    }

    override registerCommands(commands: CommandRegistry): void {
        super.registerCommands(commands);
        commands.registerCommand(NukeToolsSidebarCommands.FOCUS, {
            execute: () => this.openView({ activate: true })
        });
        for (const { layout, command } of LAYOUTS) {
            commands.registerCommand(command, {
                isVisible: (widget) => widget instanceof NukeToolsSidebarWidget,
                isEnabled: (widget) => widget instanceof NukeToolsSidebarWidget,
                isToggled: (widget) => widget instanceof NukeToolsSidebarWidget && widget.currentLayout === layout,
                execute: (widget: NukeToolsSidebarWidget) => {
                    widget.setLayout(layout);
                    this.layoutChanged.fire();
                }
            });
        }
    }

    override registerMenus(menus: MenuModelRegistry): void {
        super.registerMenus(menus);
        LAYOUTS.forEach(({ command }, index) => menus.registerMenuAction(LAYOUT_MENU, { commandId: command.id, order: String(index) }));
    }

    registerToolbarItems(registry: TabBarToolbarRegistry): void {
        registry.registerItem({
            id: 'nuke-tools-sidebar-layout',
            isVisible: (widget) => widget instanceof NukeToolsSidebarWidget,
            onDidChange: this.layoutChanged.event,
            render: (widget) => {
                if (!(widget instanceof NukeToolsSidebarWidget)) {
                    return undefined;
                }
                const label = NUKE_TOOLS_LAYOUT_LABELS[widget.currentLayout];
                return React.createElement(
                    'button',
                    {
                        type: 'button',
                        key: 'nuke-tools-sidebar-layout',
                        className: 'nuke-tools-layout-button',
                        'aria-label': `Sidebar layout, ${label}`,
                        'aria-haspopup': 'menu',
                        onClick: (event: React.MouseEvent<HTMLButtonElement>) => this.showLayoutMenu(widget, event.currentTarget)
                    },
                    label,
                    React.createElement('span', { className: codicon('chevron-down'), 'aria-hidden': true })
                );
            }
        });
    }

    protected showLayoutMenu(widget: NukeToolsSidebarWidget, button: HTMLButtonElement): void {
        const bounds = button.getBoundingClientRect();
        button.setAttribute('aria-expanded', 'true');
        this.contextMenus.render({
            menuPath: LAYOUT_MENU,
            anchor: { x: Math.max(0, bounds.right - 145), y: bounds.bottom + 2 },
            context: button,
            args: [widget],
            includeAnchorArg: false,
            onHide: () => {
                button.setAttribute('aria-expanded', 'false');
                if (button.isConnected) {
                    button.focus();
                }
            }
        });
    }

    async initializeLayout(app: FrontendApplication): Promise<void> {
        const widget = await this.widget;
        if (!widget.isAttached) {
            app.shell.addWidget(widget, this.defaultViewOptions);
            this.markSidebarAdded();
        }
    }

    async onDidInitializeLayout(app: FrontendApplication): Promise<void> {
        const widget = await this.widget;
        if (!widget.isAttached && !this.hasSidebarBeenAdded()) {
            app.shell.addWidget(widget, this.defaultViewOptions);
            this.markSidebarAdded();
        }
    }

    protected markSidebarAdded(): void {
        try {
            localStorage.setItem(SIDEBAR_ADDED_KEY, 'true');
        } catch {
            // Ignore storage errors (e.g. private browsing).
        }
    }

    protected hasSidebarBeenAdded(): boolean {
        try {
            return localStorage.getItem(SIDEBAR_ADDED_KEY) === 'true';
        } catch {
            return false;
        }
    }
}
