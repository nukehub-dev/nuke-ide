import { injectable } from '@theia/core/shared/inversify';
import { Command, CommandRegistry, MenuModelRegistry } from '@theia/core/lib/common';
import { AbstractViewContribution, CommonMenus } from '@theia/core/lib/browser';
import { DOCS_OPEN_COMMAND } from './docs-command-ids';
import { DocsWidget } from './docs-widget';

export namespace NukeDocsCommands {
    export const OPEN_DOCS: Command = {
        id: DOCS_OPEN_COMMAND,
        label: 'Documentation'
    };
}

@injectable()
export class DocsContribution extends AbstractViewContribution<DocsWidget> {
    constructor() {
        super({
            widgetId: DocsWidget.ID,
            widgetName: DocsWidget.LABEL,
            defaultWidgetOptions: {
                area: 'main'
            }
        });
    }

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(NukeDocsCommands.OPEN_DOCS, {
            execute: async (path?: unknown) => {
                const widget = await this.openView({ activate: true });
                if (widget && typeof path === 'string') {
                    await widget.openPath(path);
                }
            }
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerMenuAction(CommonMenus.HELP, {
            commandId: NukeDocsCommands.OPEN_DOCS.id,
            label: NukeDocsCommands.OPEN_DOCS.label,
            order: 'a11'
        });
    }
}
