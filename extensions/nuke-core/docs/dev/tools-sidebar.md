# Nuke Tools Sidebar

The **Nuke Tools** sidebar uses one contribution registry for the Launcher, Compact list, and global search. The sidebar header registers a view-scoped layout menu with Theia. Layout, pinned item identities, and Compact list expansion use browser-local storage.

## Registering tools

Extensions contribute items to the sidebar through the `NukeToolsContribution` provider. Each item declares a label, Theia command id, category path, optional ordering hints, icon, description, search keywords, and optional state-aware enablement.

### Section order

Top-level browsing uses one fixed workflow order:

| Order | Section              |
| ----- | -------------------- |
| 1     | NukeAI               |
| 2     | Notebook             |
| 3     | Python               |
| 4     | CAD                  |
| 5     | Visualizer           |
| 6     | OpenMC Studio        |
| 7     | FESTIM Studio        |
| 8     | OpenFOAM Studio      |
| 9     | Environment          |
| 10    | Health & Diagnostics |

Unknown top-level sections follow these, ordered by `sectionOrder` and then label. `categoryOrder` orders nested categories; it does not change the top-level workflow.

### Example

```typescript
import { injectable } from '@theia/core/shared/inversify';
import { NukeToolsContribution, NukeToolsRegistry } from 'nuke-core/lib/common/nuke-tools-protocol';
import { MyCommands } from '../commands';

@injectable()
export class MyToolsContribution implements NukeToolsContribution {
  registerTools(registry: NukeToolsRegistry): void {
    registry.registerItem({
      id: 'my-extension.openWidget',
      label: 'Open My Widget',
      commandId: MyCommands.OPEN_WIDGET.id,
      category: ['My Extension', 'Widgets'],
      sectionOrder: 'm',
      categoryOrder: 'a',
      order: 'a',
      icon: 'symbol-event',
      description: 'Open the main widget for my extension.',
      keywords: ['widget', 'panel']
    });
  }
}
```

### Wiring the contribution

Bind your contribution to the `NukeToolsContribution` provider in your frontend module:

```typescript
import { bindContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { NukeToolsContribution } from 'nuke-core/lib/common/nuke-tools-protocol';
import { MyToolsContribution } from './contributions/my-tools-contribution';

export default new ContainerModule((bind) => {
  bind(MyToolsContribution).toSelf().inSingletonScope();
  bind(NukeToolsContribution).toService(MyToolsContribution);
});
```

> Note: `nuke-core` already calls `bindContributionProvider(bind, NukeToolsContribution)` in its frontend module, so dependent extensions only need to bind their own contribution class.

## State-aware enablement

Items can be disabled when their command is not currently applicable. The sidebar dims disabled rows and ignores clicks.

```typescript
import { inject } from '@theia/core/shared/inversify';
import { Event, Emitter } from '@theia/core/lib/common/event';
import { OpenMCStateManager } from 'openmc-studio/lib/browser/openmc-state-manager';

@injectable()
export class MyToolsContribution implements NukeToolsContribution {
  @inject(OpenMCStateManager)
  protected readonly stateManager: OpenMCStateManager;

  protected readonly onDidChangeEnabledEmitter = new Emitter<unknown>();

  registerTools(registry: NukeToolsRegistry): void {
    registry.registerItem({
      id: 'openmc-studio.runSimulation',
      label: 'Run Simulation',
      commandId: OpenMCCommands.RUN_SIMULATION.id,
      category: ['OpenMC Studio', 'Simulation'],
      icon: 'play-circle',
      enabled: () => this.stateManager.projectPath !== undefined,
      onDidChangeEnabled: this.onDidChangeEnabledEmitter.event
    });

    this.stateManager.onProjectPathChange(() => this.onDidChangeEnabledEmitter.fire(undefined));
  }
}
```

- `enabled` — optional predicate returning `boolean`. The sidebar also checks enablement in the Theia command registry.
- `disabledReason` — optional short prerequisite shown in search results, Launcher, and the row tooltip when the command is unavailable.
- `onDidChangeEnabled` — optional `Event<unknown>` that tells the sidebar to re-evaluate `enabled`. Fire it whenever the predicate's result may have changed.
- `visible` — optional predicate returning `boolean`. A false result omits the row from the sidebar and from search; use it when the owning extension is absent (for example, NukeAI hides CAD, OpenMC, FESTIM, and Visualizer actions in builds without those extensions). Use `enabled` instead when the row should stay discoverable but dimmed.

## Active workbench shortcuts

Implement `getWorkbenchContext(widget)` on the contribution to provide shortcuts for its selected main-area widget. The argument contains that widget's id and visible label. Return `undefined` for other widgets. A context names its top-level section, can show a short detail such as a project name, and lists existing command ids in the desired shortcut order. The launcher displays the first matching contribution and includes only registered, visible, enabled sidebar commands.

The sidebar follows main-area tab changes and tab-title updates even while keyboard focus is in the sidebar. Use the registered items' `onDidChangeEnabled` events for state changes that affect their availability. The extension owns the shortcut choices and project prerequisites.

Built-in Python and Notebook contexts resolve the selected main widget by identity rather than label. Python offers **Run Python File**, **Run Selection** and **Lint Python Document** only for a selected standalone Python editor and never falls back to a previously focused file when a notebook, terminal, diff viewer or same-name split editor is selected. Notebook matches `notebook:` widget IDs (Classic, Workbench and split counters) and offers **Choose Notebook Environment**, **Insert Analysis** only while analysis recipes are registered, then **Toggle Notebook Outline**. Notebook commands and analysis resolve `ApplicationShell.getCurrentWidget('main')`, so an intentional sidebar, search or pinned invocation targets the selected main-area notebook and preserves stale-checks after asynchronous prompts.

## Categories and ordering

- The `category` array is a path. The first element becomes the top-level section; deeper elements become nested subcategories.
  - `['OpenMC Studio']` — one flat section.
  - `['OpenMC Studio', 'Simulation']` — a "Simulation" subcategory under "OpenMC Studio".
  - `['OpenMC Studio', 'Simulation', 'Run']` — a nested group under "Simulation".
- Use the extension display name as the top-level category (e.g. `OpenMC Studio`, `Visualizer`).
- Use subcategories when an extension has many commands; keep the tree shallow (two levels is usually enough).
- Keep labels concise; use the `description` field for longer explanations.

### Ordering

Ordering hints are lexicographic strings. Omitting them falls back to alphabetical sorting.

| Field           | Scope                                              | Example use                                                                                              |
| --------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `sectionOrder`  | Top-level section relative to other sections       | Put core/global sections first (`'a'`) and extension sections after (`'m'`).                             |
| `categoryOrder` | Containing (deepest) category relative to siblings | Keep a stable category order inside an extension (e.g. `Project` before `Geometry` before `Simulation`). |
| `order`         | Item within the deepest category                   | Order individual commands logically inside a category.                                                   |

Keep each item id stable. Pins use the command id and item id together so different entries for the same command can be pinned independently.

## Icons

Nuke Tools uses 16 px section icons. OpenMC, FESTIM, and OpenFOAM use their official monochrome marks with reduced opacity in the sidebar. NukeAI uses the same flat Torus icon as its agent controls; Notebook and Python use theme-aware codicons.

Use Theia `codicon` names without the `codicon-` prefix. The sidebar widget expands them with the `codicon()` helper. Examples: `tools`, `play-circle`, `package`, `server-environment`, `graph`, `dashboard`.

## Searching

Each word in the case-insensitive query must match the label, description, keywords, or category path. The flat result list ranks exact labels first, then label prefixes, then other label matches. Use keywords for related terms such as `conda`, `pip`, and `venv`.

## Source files

| File                                                                                                                                                                                            | Purpose                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [`src/common/nuke-tools-protocol.ts`](https://github.com/nukehub-dev/nuke-ide/blob/main/extensions/nuke-core/src/common/nuke-tools-protocol.ts)                                                 | `NukeToolsItem`, `NukeToolsContribution`, and `NukeToolsRegistry` contracts. |
| [`src/browser/tools-sidebar/nuke-tools-sidebar-widget.tsx`](https://github.com/nukehub-dev/nuke-ide/blob/main/extensions/nuke-core/src/browser/tools-sidebar/nuke-tools-sidebar-widget.tsx)     | React widget that renders the sidebar.                                       |
| [`src/browser/tools-sidebar/nuke-tools-sidebar-model.ts`](https://github.com/nukehub-dev/nuke-ide/blob/main/extensions/nuke-core/src/browser/tools-sidebar/nuke-tools-sidebar-model.ts)         | Pure grouping/filtering/sorting helpers.                                     |
| [`src/browser/tools-sidebar/nuke-core-tools-contribution.ts`](https://github.com/nukehub-dev/nuke-ide/blob/main/extensions/nuke-core/src/browser/tools-sidebar/nuke-core-tools-contribution.ts) | Nuke Core's own tool registrations.                                          |
