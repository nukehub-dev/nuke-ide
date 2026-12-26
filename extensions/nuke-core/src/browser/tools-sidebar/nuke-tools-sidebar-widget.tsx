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

import * as React from '@theia/core/shared/react';
import { inject, injectable, named, postConstruct } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { codicon, Message } from '@theia/core/lib/browser/widgets/widget';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { Disposable } from '@theia/core/lib/common/disposable';
import { MessageService } from '@theia/core/lib/common/message-service';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { NukeToolsContribution, NukeToolsItem, NukeToolsRegistry, NukeToolsWorkbench } from '../../common/nuke-tools-protocol';
import { CategoryKey, groupItems, NukeToolsCategory, searchItems, sortItems } from './nuke-tools-sidebar-model';
import './nuke-tools-sidebar.css';

export const NUKE_TOOLS_LAYOUT_LABELS = {
    launcher: 'Launcher',
    compact: 'Compact list'
} as const;

export type NukeToolsLayout = keyof typeof NUKE_TOOLS_LAYOUT_LABELS;

const LAYOUT_STORAGE_KEY = 'nuke-tools-sidebar:layout';
const PINNED_STORAGE_KEY = 'nuke-tools-sidebar:pinned';
const EXPANDED_STORAGE_KEY = 'nuke-tools-sidebar:expanded';

const SECTION_ICONS = new Map([
    ['nukeai', codicon('nuke-ai-torus')],
    ['cad', codicon('nuke-cad-cube')],
    ['openmc studio', 'openmc-brand openmc-brand-openmc'],
    ['festim studio', 'nuke-domain-icon-festim'],
    ['openfoam studio', 'nuke-domain-icon-openfoam'],
    ['visualizer', codicon('graph')],
    ['environment', codicon('terminal')],
    ['health & diagnostics', codicon('pulse')],
    ['notebook', codicon('notebook')],
    ['python', codicon('python')]
]);

/** Top-level browse order: assistant, authoring, viewing, studios, then shared setup. */
const SECTION_ORDER = [
    'nukeai',
    'notebook',
    'python',
    'cad',
    'visualizer',
    'openmc studio',
    'festim studio',
    'openfoam studio',
    'environment',
    'health & diagnostics'
] as const;

const toolKey = (item: NukeToolsItem): string => `${item.commandId}:${item.id}`;

function loadKeys(key: string): string[] | undefined {
    try {
        const items: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
        return Array.isArray(items) ? items.filter((item): item is string => typeof item === 'string') : undefined;
    } catch {
        return undefined;
    }
}

function store(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        // The controls also work when browser storage is unavailable.
    }
}

@injectable()
export class NukeToolsSidebarWidget extends ReactWidget {
    static readonly ID = 'nuke-tools-sidebar';
    static readonly LABEL = 'Nuke Tools';

    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    @inject(MessageService)
    protected readonly messages: MessageService;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(ContributionProvider)
    @named(NukeToolsContribution)
    protected readonly contributionProvider: ContributionProvider<NukeToolsContribution>;

    protected items: NukeToolsItem[] = [];
    protected contributions: readonly NukeToolsContribution[] = [];
    protected loadingStarted = false;
    protected query = '';
    protected viewMode: NukeToolsLayout = 'launcher';
    protected pinned = new Set<string>();
    protected expanded = new Set<CategoryKey>();
    protected launcherSection?: CategoryKey;
    protected pendingFocus?: string;

    protected readonly searchInput = React.createRef<HTMLInputElement>();
    protected readonly content = React.createRef<HTMLDivElement>();

    constructor() {
        super();
        this.scrollOptions = undefined;
        this.id = NukeToolsSidebarWidget.ID;
        this.title.label = NukeToolsSidebarWidget.LABEL;
        this.title.caption = NukeToolsSidebarWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = codicon('tools');
        this.node.classList.add('nuke-tools-sidebar');
    }

    @postConstruct()
    protected init(): void {
        try {
            if (localStorage.getItem(LAYOUT_STORAGE_KEY) === 'compact') {
                this.viewMode = 'compact';
            }
        } catch {
            // Use Launcher when browser storage is unavailable.
        }
        this.expanded = new Set(loadKeys(EXPANDED_STORAGE_KEY));
        const topLevel = [...this.expanded].filter((key) => !key.includes('/'));
        topLevel.slice(0, -1).forEach((key) => this.expanded.delete(key));
        this.pinned = new Set(loadKeys(PINNED_STORAGE_KEY) ?? ['nuke.ai.ask:nuke.ai.ask', 'nuke-visualizer.widget:nuke-visualizer.open']);
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        const mainPanel = this.shell.mainPanel;
        let title = mainPanel.currentTitle;
        const refresh = (): void => this.update();
        title?.changed.connect(refresh);
        this.toDisposeOnDetach.pushAll([
            mainPanel.onDidChangeCurrent((next) => {
                title?.changed.disconnect(refresh);
                title = next;
                title?.changed.connect(refresh);
                this.update();
            }),
            Disposable.create(() => title?.changed.disconnect(refresh)),
            this.shell.onDidChangeCurrentWidget(refresh)
        ]);

        if (!this.loadingStarted) {
            this.loadingStarted = true;
            void this.loadItems();
        }
    }

    protected async loadItems(): Promise<void> {
        this.contributions = this.contributionProvider.getContributions();
        const items: NukeToolsItem[] = [];
        const registry: NukeToolsRegistry = { registerItem: (item) => items.push(item) };
        for (const contribution of this.contributions) {
            try {
                await contribution.registerTools(registry);
            } catch (error) {
                console.warn('Failed to register Nuke Tools commands', error);
            }
        }
        if (this.isDisposed) {
            return;
        }
        sortItems(items);
        this.items = items;
        const events = new Set(items.flatMap((item) => (item.onDidChangeEnabled ? [item.onDidChangeEnabled] : [])));
        for (const event of events) {
            this.toDispose.push(event(() => this.update()));
        }
        this.update();
    }

    get currentLayout(): NukeToolsLayout {
        return this.viewMode;
    }

    setLayout(layout: NukeToolsLayout): void {
        this.viewMode = layout;
        store(LAYOUT_STORAGE_KEY, layout);
        if (this.content.current) {
            this.content.current.scrollTop = 0;
        }
        this.update();
    }

    protected toggleCategory(key: CategoryKey): void {
        if (this.expanded.delete(key) === false) {
            if (!key.includes('/')) {
                for (const open of this.expanded) {
                    if (!open.includes('/')) {
                        this.expanded.delete(open);
                    }
                }
            }
            this.expanded.add(key);
        }
        store(EXPANDED_STORAGE_KEY, JSON.stringify([...this.expanded]));
        this.update();
    }

    protected togglePin(item: NukeToolsItem): void {
        const key = toolKey(item);
        if (!this.pinned.delete(key)) {
            this.pinned.add(key);
        }
        store(PINNED_STORAGE_KEY, JSON.stringify([...this.pinned]));
        this.update();
    }

    protected showSection(section?: CategoryKey, focus = 'back'): void {
        this.launcherSection = section;
        this.pendingFocus = focus;
        if (this.content.current) {
            this.content.current.scrollTop = 0;
        }
        this.update();
    }

    protected restoreFocus = (key: string, element: HTMLElement | null): void => {
        if (element && this.pendingFocus === key) {
            this.pendingFocus = undefined;
            element.focus();
        }
    };

    protected get visibleItems(): NukeToolsItem[] {
        return this.items.filter((item) => item.visible?.() !== false);
    }

    protected canExecute(item: NukeToolsItem): boolean {
        return item.enabled?.() !== false && this.commands.isEnabled(item.commandId);
    }

    protected executeItem(item: NukeToolsItem): void {
        if (item.visible?.() !== false && this.canExecute(item)) {
            void this.commands.executeCommand(item.commandId).catch((error: unknown) => {
                void this.messages.error(`Could not run ${item.label}. ${error instanceof Error ? error.message : String(error)}`);
            });
        }
    }

    protected handleSearchKeys = (event: React.KeyboardEvent): void => {
        const target = event.target;
        const input = this.searchInput.current;
        if (
            event.nativeEvent.isComposing ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            !this.query.trim() ||
            !(target instanceof HTMLElement) ||
            (target !== input && !target.matches('.nuke-tools-result .nuke-tools-item'))
        ) {
            return;
        }

        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            this.query = '';
            if (input) {
                input.value = '';
            }
            this.update();
            input?.focus();
        } else if (event.key === 'Enter' && target === input) {
            event.preventDefault();
            const item = searchItems(this.visibleItems, this.query).find((candidate) => this.canExecute(candidate));
            if (item) {
                this.executeItem(item);
            }
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            const results = Array.from(
                this.node.querySelectorAll<HTMLButtonElement>('.nuke-tools-result .nuke-tools-item[aria-disabled="false"]')
            );
            const index = results.findIndex((result) => result === target);
            const next = event.key === 'ArrowDown' ? results[index + 1] : target === input ? results.at(-1) : results[index - 1];
            (next ?? input)?.focus();
        }
    };

    protected render(): React.ReactNode {
        const items = this.visibleItems;
        return (
            <div className="nuke-tools-sidebar-container" onKeyDown={this.handleSearchKeys}>
                <label className="nuke-tools-search">
                    <span className={codicon('search')} aria-hidden="true" />
                    <input
                        ref={this.searchInput}
                        type="search"
                        placeholder="Search Nuke tools..."
                        aria-label="Search Nuke tools"
                        onChange={(event) => {
                            this.query = event.currentTarget.value;
                            this.update();
                        }}
                    />
                </label>
                <div className="nuke-tools-content" ref={this.content}>
                    {this.query.trim() ? this.renderResults(items) : this.renderBrowse(items)}
                </div>
            </div>
        );
    }

    protected renderResults(items: readonly NukeToolsItem[]): React.ReactNode {
        const results = searchItems(items, this.query);
        const first = results.find((item) => this.canExecute(item));
        return (
            <>
                <div className="nuke-tools-results-heading">
                    <h3 className="nuke-tools-caption">Search results</h3>
                    {first && <span aria-hidden="true">↑ ↓ &nbsp; Enter</span>}
                </div>
                <div className="nuke-tools-sr-only" role="status">
                    {results.length ? `${results.length} ${results.length === 1 ? 'result' : 'results'}` : 'No tools found.'}
                </div>
                {results.length ? (
                    results.map((item) => this.renderItem(item, { search: true, first: item === first }))
                ) : (
                    <div className="nuke-tools-empty">No tools found.</div>
                )}
            </>
        );
    }

    protected renderBrowse(items: NukeToolsItem[]): React.ReactNode {
        const groups = groupItems(items);
        if (!groups.size) {
            return null;
        }
        const entries = this.sortCategories(groups, true);
        if (this.viewMode === 'compact') {
            return entries.map(([key, group]) => this.renderCategory([key], group));
        }

        const selected = this.launcherSection && groups.get(this.launcherSection);
        if (selected) {
            const key = this.launcherSection!;
            return (
                <>
                    <button
                        ref={(el) => this.restoreFocus('back', el)}
                        type="button"
                        className="nuke-tools-back"
                        onClick={() => this.showSection(undefined, key)}
                    >
                        <span className={codicon('arrow-left')} aria-hidden="true" />
                        All tools
                    </button>
                    <h3 className="nuke-tools-section-title">
                        {this.renderSectionIcon(key)}
                        {selected.label}
                    </h3>
                    {selected.items.map((item) => this.renderItem(item))}
                    {this.sortCategories(selected.subcategories).map(([childKey, group]) =>
                        this.renderCategory([key, childKey], group, true)
                    )}
                </>
            );
        }

        const byKey = new Map(items.map((item) => [toolKey(item), item]));
        const pinned = [...this.pinned].flatMap((key) => byKey.get(key) ?? []);
        return (
            <>
                {this.renderWorkbench(items)}
                {!!pinned.length && (
                    <section className="nuke-tools-pinned" aria-label="Pinned">
                        <h3 className="nuke-tools-caption">Pinned</h3>
                        {pinned.map((item) => this.renderItem(item, { showPath: true }))}
                    </section>
                )}
                <h3 className="nuke-tools-caption">Browse tools</h3>
                <div className="nuke-tools-tiles">
                    {entries.map(([key, group]) => (
                        <button
                            key={key}
                            ref={(el) => this.restoreFocus(key, el)}
                            type="button"
                            className="nuke-tools-tile"
                            onClick={() => this.showSection(key)}
                        >
                            <span className="nuke-tools-tile-icon">{this.renderSectionIcon(key)}</span>
                            <span className="nuke-tools-tile-label">{group.label}</span>
                        </button>
                    ))}
                </div>
            </>
        );
    }

    protected renderWorkbench(items: readonly NukeToolsItem[]): React.ReactNode {
        const widget = this.shell.getCurrentWidget('main');
        if (!widget) {
            return null;
        }
        let workbench: NukeToolsWorkbench | undefined;
        for (const contribution of this.contributions) {
            workbench = contribution.getWorkbenchContext?.({ id: widget.id, label: widget.title.label });
            if (workbench) {
                break;
            }
        }
        if (!workbench) {
            return null;
        }
        const actions = workbench.commandIds.flatMap((id) => items.find((item) => item.commandId === id && this.canExecute(item)) ?? []);
        if (!actions.length) {
            return null;
        }
        return (
            <section className="nuke-tools-workbench" aria-label="Active workbench">
                <h3 className="nuke-tools-caption">Active workbench</h3>
                <div className="nuke-tools-workbench-title">
                    {this.renderSectionIcon(workbench.section.toLowerCase())}
                    {workbench.section}
                </div>
                {workbench.detail && <div className="nuke-tools-detail">{workbench.detail}</div>}
                <div className="nuke-tools-workbench-actions">
                    {actions.map((item) => (
                        <button
                            key={toolKey(item)}
                            type="button"
                            className="nuke-tools-quick-action"
                            onClick={() => this.executeItem(item)}
                        >
                            <span className={this.itemIcon(item)} aria-hidden="true" />
                            {item.label}
                        </button>
                    ))}
                </div>
            </section>
        );
    }

    protected sortCategories(map: Map<CategoryKey, NukeToolsCategory>, topLevel = false): [CategoryKey, NukeToolsCategory][] {
        if (!topLevel) {
            return [...map].sort(([, a], [, b]) => (a.order ?? a.label).localeCompare(b.order ?? b.label));
        }
        const rank = (label: string): number => {
            const index = SECTION_ORDER.indexOf(label.trim().toLowerCase() as (typeof SECTION_ORDER)[number]);
            return index < 0 ? SECTION_ORDER.length : index;
        };
        return [...map].sort(([, a], [, b]) => {
            const order = rank(a.label) - rank(b.label);
            return order !== 0 ? order : (a.order ?? a.label).localeCompare(b.order ?? b.label);
        });
    }

    protected renderSectionIcon(key: CategoryKey): React.ReactNode {
        return <span className={`nuke-tools-section-icon ${SECTION_ICONS.get(key) ?? codicon('tools')}`} aria-hidden="true" />;
    }

    protected renderCategory(path: CategoryKey[], group: NukeToolsCategory, showAll = false): React.ReactNode {
        const key = path.join('/');
        const expanded = showAll || this.expanded.has(key);
        return (
            <section className={`nuke-tools-category${showAll ? ' nuke-tools-category-open' : ''}`} key={key}>
                {showAll ? (
                    <h4 className="nuke-tools-caption">{group.label}</h4>
                ) : (
                    <button
                        type="button"
                        className="nuke-tools-category-header"
                        aria-expanded={expanded}
                        onClick={() => this.toggleCategory(key)}
                    >
                        {path.length === 1 && this.renderSectionIcon(key)}
                        <span className="nuke-tools-category-label">{group.label}</span>
                        <span className={codicon(expanded ? 'chevron-down' : 'chevron-right')} aria-hidden="true" />
                    </button>
                )}
                {expanded && (
                    <div className="nuke-tools-category-items">
                        {group.items.map((item) => this.renderItem(item))}
                        {this.sortCategories(group.subcategories).map(([subKey, category]) =>
                            this.renderCategory([...path, subKey], category, showAll)
                        )}
                    </div>
                )}
            </section>
        );
    }

    protected itemIcon(item: NukeToolsItem): string {
        return item.iconClass ?? codicon(item.icon ?? 'circle-small');
    }

    protected renderItem(item: NukeToolsItem, options: { search?: boolean; first?: boolean; showPath?: boolean } = {}): React.ReactNode {
        const disabled = !this.canExecute(item);
        const reason = disabled
            ? ((item.enabled?.() === false ? item.disabledReason : undefined) ?? 'Command unavailable in the current context.')
            : undefined;
        const pinned = this.pinned.has(toolKey(item));
        const pinLabel = `${pinned ? 'Unpin' : 'Pin'} ${item.label}`;
        return (
            <div key={toolKey(item)} className={`nuke-tools-row${options.search ? ' nuke-tools-result' : ''}`}>
                <div className="nuke-tools-row-main">
                    <Tooltip content={reason ?? item.description ?? item.label} position="right" stretch>
                        <button
                            type="button"
                            className={`nuke-tools-item${options.first ? ' nuke-tools-item-first' : ''}`}
                            aria-disabled={disabled}
                            tabIndex={disabled ? -1 : undefined}
                            onClick={() => this.executeItem(item)}
                        >
                            <span className={`nuke-tools-item-icon ${this.itemIcon(item)}`} aria-hidden="true" />
                            <span className="nuke-tools-item-text">
                                <span className="nuke-tools-item-label">{item.label}</span>
                                {(options.search || options.showPath) && (
                                    <span className="nuke-tools-detail">{item.category.join(' / ') || 'Other'}</span>
                                )}
                                {reason && (options.search || this.viewMode === 'launcher') && (
                                    <span className="nuke-tools-detail">{reason}</span>
                                )}
                            </span>
                        </button>
                    </Tooltip>
                </div>
                {this.viewMode === 'launcher' && (
                    <Tooltip content={pinLabel} position="right">
                        <button
                            type="button"
                            className="nuke-tools-pin"
                            aria-label={pinLabel}
                            aria-pressed={pinned}
                            onClick={() => {
                                this.togglePin(item);
                                if (options.showPath && pinned) {
                                    this.searchInput.current?.focus();
                                }
                            }}
                        >
                            <span className={codicon(pinned ? 'pinned' : 'pin')} aria-hidden="true" />
                        </button>
                    </Tooltip>
                )}
            </div>
        );
    }
}
