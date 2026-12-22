# Notebook UX Commands and Environment Flow

Developer contract for the notebook UX contribution: commands, environment picker and readiness flow,
target-scoped install confirmation, session list, new notebook creation, outline/error navigation, and
Nuke Tools/menu entries. All handlers resolve the active notebook at execution time so disposed models
are never captured.

## Command IDs and labels

`src/browser/commands/nuke-notebook-command-contribution.ts` registers the command IDs from
`src/common/notebook-commands.ts` with labels from `src/browser/ux/notebook-command-labels.ts` in
category `Nuke Notebook`:

| ID                                      | Label                       |
| --------------------------------------- | --------------------------- |
| `nuke.notebook.newJupyterNotebook`      | New Jupyter Notebook        |
| `nuke.notebook.chooseEnvironment`       | Choose Notebook Environment |
| `nuke.notebook.useWorkspaceEnvironment` | Use Workspace Environment   |
| `nuke.notebook.installSupport`          | Install Notebook Support    |
| `nuke.notebook.restart`                 | Restart Notebook Kernel     |
| `nuke.notebook.interrupt`               | Interrupt Notebook          |
| `nuke.notebook.shutdown`                | Shutdown Notebook Session   |
| `nuke.notebook.showSessions`            | Show Notebook Sessions      |
| `nuke.notebook.toggleOutline`           | Toggle Notebook Outline     |
| `nuke.notebook.jumpToFailure`           | Jump to Failure             |
| `nuke.notebook.jumpToRunning`           | Jump to Running             |
| `nuke.notebook.nextError`               | Next Error                  |
| `nuke.notebook.previousError`           | Previous Error              |
| `nuke.notebook.runSection`              | Run Notebook Section        |

Results/output commands (`TOGGLE_RESULTS`, `INSERT_ANALYSIS`, `OPEN_ARTIFACT`, `PIN_OUTPUT`,
`UNPIN_OUTPUT`, `COMPARE_OUTPUTS`, `COPY_OUTPUT_TEXT`) are reserved for the results workflow and are
not registered here, so the results contribution can register them without duplicate command errors.

## Environment picker and readiness

`src/browser/ux/notebook-environment-picker-model.ts` is the pure picker model:

- Rows are deduplicated by opaque target id and ordered: workspace/Core-selected target, previous
  notebook choice, then remaining rows sorted by kind, display name, display path and id.
- Each row exposes display name, Python version, provider/kind, distinguishing path only when names
  collide, and readiness text: `Checking`, `Notebook ready`, `Install notebook support`,
  `Unsupported version (<3.9)`, or `Unavailable — <reason>`. Missing readiness or readiness for a
  different target revision is treated as `Checking`.
- `PickerInstance` identities guard asynchronous probe updates: `isPickerProbeApplicable` requires the
  same live picker instance, target id and target revision; `applyPickerProbeUpdate` returns the
  original model for stale updates. `updateEnvironmentPickerModel` preserves keyboard focus by target
  id when rows change and can mint a fresh instance for Refresh.
- The picker ends with `Refresh` and the Core `Create Environment` action. Refresh re-lists with
  `listTargetsWithReadiness({ refresh: true })`; Create Environment executes
  `NukeCoreCommands.CREATE_ENVIRONMENT.id` when the Core command is registered.

`Choose Notebook Environment` resolves the active notebook first. Selecting a `ready` target calls
`NotebookSessionService.selectTargetForNotebook(uri, target, { confirmSwitch: liveSessionExists })`.
When a live session exists and the target differs, a confirmation picker explicitly warns that
variables will be lost; dismissal keeps the old target. A rejected service result is shown with its
bounded `NotebookError.message` and does not change the binding.

Non-ready targets explain the target path and reason, then offer `Choose another environment` and
`Cancel`. `needsInstall` additionally offers `Install notebook support`; `unsupported` and
`unavailable` do not. Nothing is switched or started on cancellation. When a `needsInstall` install
finishes and the target reports `ready`, the picker continues selecting that target (including live
switch confirmation).

After a successful selection, the contribution synchronizes Theia's kernel binding through
`NotebookKernelController.refreshKernels()`/`getKernelForTarget()` and
`selectKernelForNotebook(kernel, model, { confirmSwitch: true })` when a kernel is registered. The
controller's public option is `confirmSwitch`, not an `explicit` flag.

## Install notebook support

`src/browser/ux/notebook-install-preview.ts` formats the confirmation preview and request key. The
preview names the exact target path, required packages, missing packages, skipped conda-only entries,
and each ordered command with its package manager derived from the Core command label (`conda`/`mamba`
or `pip`/`uv`) with command-shape fallback.

`Install Notebook Support` uses the live notebook target when present, otherwise the workspace-selected
target. It calls `NotebookSessionService.prepareInstall(target)` and requires explicit confirmation of
the preview. A plan error or empty command list shows a bounded error and keeps the notebook editable.
Commands run sequentially in live terminals through `EnvironmentActionsHelper.runCommandInTerminal`,
with arguments parsed by `EnvironmentActionsHelper.parseCommandString` (no shell concatenation).
Concurrent installs with the same `target id + revision + commands` request key are suppressed until
the first finishes. After terminal completion or failure (and never on confirmation cancel), the exact
target is re-probed with `getTargetReadiness(target, { force: true })`, its cached readiness is
invalidated with `invalidateTargetReadiness(target)`, and the result is reported. There is no fallback
to another environment, automatic retry loop, or auto-upgrade.

`EnvironmentActionsHelper.runCommandInTerminal` returns `false` on a non-zero exit code and `true`
when no exit status is recorded (including a user-closed terminal); notifications therefore report
"failed or was cancelled" and point to the terminal.

## New notebook and active context

`src/browser/ux/notebook-new-notebook.ts` generates a blank standard nbformat 4.5 document (one empty
code cell with a valid id, `execution_count: null`, empty `outputs`/`metadata`/`source`, portable
Python kernelspec metadata) and normalizes save paths to one `.ipynb` suffix. `NotebookSaveableService`
uses that normalization for Save As, binds explicit overwrite consent to the version observed before
prompting, publishes new and replaced files through the backend staged no-replace writers and keeps
changed sources instead of reverting them (see [Files and trust](files-and-trust.md#save-as)).

`src/browser/ux/notebook-creation-service.ts` creates untitled notebooks through the built-in Theia
notebook provider: it waits for the `jupyter-notebook` serializer, converts the blank nbformat JSON
through that serializer, allocates the next free `untitled:Untitled-notebook-N.ipynb?jupyter-notebook`
URI through `ResourceProvider`, and calls `NotebookService.createNotebookModel` with the final
document data directly. Seeding the final metadata/cells in the add-document delta lets the plugin
host see nbformat 4.5 metadata before new cells are added, so cell ids remain assigned before the
first Save As. Creation marks the model dirty, optionally prepares it, and opens it through
`NotebookOpenHandler.open(uri, { notebookType: 'jupyter-notebook', mode: 'activate' })`. It never
opens a save dialog or writes a workspace file, so accepting a default name cannot overwrite an
existing notebook. Saving uses the normal Save As flow, which confirms before replacing an existing
file. If serialization or opening fails, the untitled model is disposed and the command reports a
bounded error.

`src/browser/commands/notebook-creation-command-owner.ts` keeps one visible creation action when
nuke-notebook is present: it replaces the built-in `vscode.ipynb` `ipynb.newUntitledIpynb` command
(removing its palette label) with a hidden executable alias to `nuke.notebook.newJupyterNotebook`.
Programmatic callers of the plugin command still execute the Nuke creation flow, and builds where
nuke-notebook is pruned keep the stock plugin command unchanged.

`src/browser/ux/notebook-active-context.ts` resolves the active notebook from
`ApplicationShell.currentWidget` (with `NotebookEditorWidgetService.focusedEditor`/`currentEditor`
fallback): it reads the widget model, awaits `ready` when needed, and falls back to
`NotebookService.getNotebookEditorModel(uri)` via the widget resource URI. Commands that need a
notebook show a bounded info message when none is active.

`Use Workspace Environment` selects the workspace/Core-selected target when there is no live session.
With a live session on a different target it asks for switch confirmation; dismissal or cancel leaves
the notebook pinned to its live target.

## Lifecycle and session list

- `Interrupt Notebook` calls `interruptNotebook(uri)` and shows a bounded error on failure.
- `Restart Notebook Kernel` requires explicit `Restart Notebook Kernel` confirmation (variables are
  lost), calls `restartNotebook(uri, true)`, and reports the new generation or a bounded error.
- `Shutdown Notebook Session` requires confirmation, calls `shutdownNotebook(uri)`, and cancel leaves
  the session running.
- `src/browser/ux/notebook-session-list-model.ts` formats only the caller-scoped summaries returned by
  `NotebookSessionService.listSessions()`: notebook name, state, elapsed running time (compact
  `3s`/`1m 5s`/`2h 3m`), interpreter display, and a workspace-relative or full disambiguating path when
  multiple notebooks share a basename. `Show Notebook Sessions` shows a picker; choosing a session
  shows a second picker with `Focus` (opens the notebook via `NotebookOpenHandler.open`) and `Shutdown`
  (calls `shutdownNotebook`). Cancel leaves the session untouched. There is no variable inspector.

## Outline and navigation

`src/browser/ux/notebook-outline-navigation.ts` builds on `src/browser/results/notebook-outline-model.ts`:

- `toOutlineCells` maps live cells to outline cells (source/text plus simple `Figure N`/`Output N`
  labels derived from output MIME types without parsing output data).
- `deriveCellStates` combines cell internal metadata (`lastRunSuccess`), saved outputs, and session
  `activeCellHandles`/`queuedCellHandles` into running, queued, failed, saved and idle states.
- `Toggle Notebook Outline` opens a keyboard-accessible picker with heading-level indentation and code
  fallback labels. Selecting a row selects/focuses the cell through the notebook view model
  (`setSelectedCell(cell, true)`) and never executes code. Collapse keys live in an in-memory map keyed
  by document URI and model instance; `Collapse all headings`/`Expand all headings` actions mutate the
  map. The outline is a command-driven picker until a results dock/outline widget arrives.
- `Jump to Failure`/`Jump to Running` and `Next Error`/`Previous Error` locate cells with
  `findCellWithState` relative to the selected cell and select them without executing.
- `Run Notebook Section` resolves the selected cell (or first cell), finds the nearest preceding
  Markdown heading at or before it, snapshots that section's code handles with
  `resolveOutlineSection`/`snapshotSectionHandles`, and calls `executeCellsFromKernel(uri, handles)`.
  With no preceding heading, only the current code cell runs; a Markdown cell with no heading resolves
  to no handles and shows an info message. Execution is an explicit command gesture; the session
  service owns first-run target confirmation and queueing.

## Menu, Nuke Tools and keybindings

- `MenuContribution` registers **New Jupyter Notebook** under `CommonMenus.FILE_NEW_TEXT` (File →
  New, order `a2`). The built-in `vscode.ipynb` creation command is hidden from the palette and its
  `file/newFile` menu entry while nuke-notebook owns creation, so File, palette, Nuke Tools and the
  analysis **New Jupyter Notebook** action all use the same untitled creation flow. No toolbar Run
  All/Run buttons are added; notebook execution stays on Theia's stock Run/Interrupt/Select Kernel
  toolbar and the stock `Shift+Enter`, `Ctrl+Enter`, `Alt+Enter` shortcuts. This contribution adds no
  keybindings.
- `src/browser/ux/nuke-notebook-tools-contribution.ts` contributes a `Nuke Notebook` Nuke Tools
  section with New Jupyter Notebook, Choose Notebook Environment, Use Workspace Environment, Install
  Notebook Support, Show Notebook Sessions and Toggle Notebook Outline. All items are visible when the
  extension is present and use the registered command ids.
- `Toggle Notebook Results` and the result/output commands remain owned by the results workflow.

## DI Bindings

Bind the command and tools contributions in the frontend module (existing Theia/Core symbols are
already bound):

```ts
import { CommandContribution, MenuContribution } from '@theia/core/lib/common';
import { FrontendApplicationContribution, SaveableService } from '@theia/core/lib/browser';
import { NukeToolsContribution } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NukeNotebookCommandContribution } from './commands/nuke-notebook-command-contribution';
import { NotebookCreationCommandOwner } from './commands/notebook-creation-command-owner';
import { NotebookSaveableService } from './editor/notebook-saveable-service';
import { NotebookCreationService } from './ux/notebook-creation-service';
import { NukeNotebookToolsContribution } from './ux/nuke-notebook-tools-contribution';

bind(NotebookCreationService).toSelf().inSingletonScope();
bind(NukeNotebookCommandContribution).toSelf().inSingletonScope();
bind(CommandContribution).toService(NukeNotebookCommandContribution);
bind(MenuContribution).toService(NukeNotebookCommandContribution);
bind(NotebookCreationCommandOwner).toSelf().inSingletonScope();
bind(FrontendApplicationContribution).toService(NotebookCreationCommandOwner);
bind(NukeNotebookToolsContribution).toSelf().inSingletonScope();
bind(NukeToolsContribution).toService(NukeNotebookToolsContribution);
rebind(SaveableService).to(NotebookSaveableService).inSingletonScope();
```

`NukeNotebookCommandContribution` injects: `ApplicationShell`, `NotebookSessionService`,
`NotebookKernelController`, `NotebookService`, `NotebookEditorWidgetService`, `NotebookOpenHandler`,
`CommandRegistry`, `MessageService`, `QuickPickService`, `NotebookCreationService`, `WorkspaceService`
and `EnvironmentActionsHelper`.

## Verification

```bash
npx vitest run extensions/nuke-notebook/src/browser/ux extensions/nuke-notebook/src/browser/commands
npx tsc -p extensions/nuke-notebook/tsconfig.json --noEmit
```
