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

Results/output commands (`TOGGLE_RESULTS`, `OPEN_ARTIFACT`, `PIN_OUTPUT`, `UNPIN_OUTPUT`,
`COMPARE_OUTPUTS`, `COPY_OUTPUT_TEXT`) are reserved for the results workflow and are not registered here, so
the results contribution can register them without duplicate command errors. `nuke.notebook.insertAnalysis`
is registered separately by `NotebookAnalysisCommandContribution` (see
[Results, artifacts and analysis handoffs](results-and-analysis.md#analysis-preview-and-insertion)).

## Environment picker and readiness

A pending kernel selection belongs to one model. If Run requests the same picker during
registration, await that selection and recheck the active model before running.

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

`Choose Notebook Environment`, **Use Workspace Environment** and **Install Notebook Support** use the
native notebook execution route. There is no compatibility provider fallback; when the native runtime
is not ready, the commands explain the readiness error and the notebook remains editable.

`Choose Notebook Environment` resolves the selected notebook and asks before switching a live
session. Dismissal keeps the old binding. Before binding a ready selection, match both id and
revision against `NotebookKernelController.getKernelForTarget`. Refresh stale registrations and
reject a remaining mismatch or a replaced model. Bind once through `selectKernelForNotebook`,
which delegates to `NotebookSessionService.selectTargetForNotebook` before selecting Theia's kernel.

Non-ready targets offer **Choose another environment** and **Cancel**. Only `needsInstall`
offers **Install notebook support**. A successful probe of the original revision resumes the
selection flow, including live switch confirmation. Changed revisions require a fresh choice.

## Install notebook support

`src/browser/ux/notebook-install-preview.ts` formats the confirmation preview and request key. The
preview shows the target, its path for duplicate names, required and missing packages, skipped conda-only entries,
and each ordered command with its package manager derived from the Core command label (`conda`/`mamba`
or `pip`/`uv`) with command-shape fallback.

`Install Notebook Support` uses the live notebook target when present, otherwise the workspace-selected
target. It calls `NotebookSessionService.prepareInstall(target)` and requires explicit confirmation of
the preview. `notebook-install-dialog.tsx` uses a shared `NukeDialog` with initial focus on Cancel,
read-only package details and expandable commands. Show a single list when all required packages
are missing. Only **Install in terminal** authorizes execution. Never wait for a status notification
to be dismissed before binding a ready kernel or letting the user retry.
Resolve the target again after confirmation and refuse an unavailable or changed revision. If there
are no commands, report already-installed support only after a fresh ready probe with no missing or
skipped packages. Otherwise report the bounded plan error.
Commands run sequentially in live terminals through `EnvironmentActionsHelper.runInstallerInTerminal`,
with arguments parsed by `EnvironmentActionsHelper.parseCommandString` (no shell concatenation).
Concurrent installs with the same `target id + revision + commands` request key are suppressed until
the first finishes. After a successful command that changes the target revision, invalidate cached
readiness and reopen selection. Otherwise after terminal completion or failure, the exact
target is re-probed with `getTargetReadiness(target, { force: true })`, its cached readiness is
invalidated with `invalidateTargetReadiness(target)`, and the result is reported. There is no fallback
to another environment, automatic retry loop, or auto-upgrade.

The approved installer runs directly as the transient terminal process. Observe that terminal's
exit, including a fast exit during startup, and release listeners on completion or cancellation.
Only exit code zero indicates success. The subsequent readiness probe verifies package availability.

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

`src/browser/ux/notebook-active-context.ts` owns selected-notebook resolution.
`resolveSelectedNotebookWidget(shell)` reads `ApplicationShell.getCurrentWidget('main')` as the selected
main-area source (falling back to `shell.currentWidget` only when no main-area widget is reported or the
shell has no lookup), and `resolveSelectedNotebookContext(shell, lookup)` resolves `{ model, uri, viewModel }` from that
widget, awaits `ready` when needed, and falls back to `NotebookService.getNotebookEditorModel(uri)` via the
widget resource URI. It never consults `NotebookEditorWidgetService.focusedEditor`/`currentEditor`, because
those caches can remain on a previously focused notebook after the main area switches to a Python editor,
terminal, or another notebook. When keyboard focus is in the Nuke Tools sidebar or another panel, the
selected main notebook still resolves; a non-notebook main widget resolves to no active notebook. Command
handlers and `NotebookAnalysisService.activeEditor()` share this helper so toolbar, palette, pinned/search
invocations, and sidebar shortcuts agree. Commands that need a notebook show a bounded info message when
none is active. Analysis insertion revalidates the selected main notebook/model, anchor, revision, artifact
fingerprint, and recipe after the review dialog; switching, closing or replacing the artifact during review returns stale
without editing, and Cancel changes nothing.

`Use Workspace Environment` selects the workspace/Core-selected target when there is no live session.
With a live session on a different target it asks for switch confirmation; dismissal or cancel leaves
the notebook pinned to its live target.

## Lifecycle and session list

- `Interrupt Notebook` calls `interruptNotebook(uri)` and shows a bounded error on failure.
- `Restart Notebook Kernel` requires explicit `Restart Notebook Kernel` confirmation (variables are
  lost), calls `restartNotebook(uri, true)`, and reports the new generation or a bounded error. If a
  helper/transport failure cleared the live session but the confirmed target remains, an explicit
  restart starts a fresh session on that exact target revision without replaying cells.
- `Shutdown Notebook Session` requires confirmation, calls `shutdownNotebook(uri)`, and cancel leaves
  the session running.
- `src/browser/ux/notebook-session-list-model.ts` formats only the caller-scoped summaries returned by
  `NotebookSessionService.listSessions()`: notebook name, state, elapsed running time (compact
  `3s`/`1m 5s`/`2h 3m`), interpreter display, and a workspace-relative or full disambiguating path when
  multiple notebooks share a basename. `Show Notebook Sessions` shows a picker; choosing a session
  shows a second picker with `Focus` (opens the notebook via `NotebookOpenHandler.open`) and `Shutdown`
  (calls `shutdownNotebook`). Cancel leaves the session untouched. The Workbench inspector's explicit **Variables**
  tab is separate from this picker (see `Workbench interface` below); Classic keeps the stock editor.

## Outline and navigation

`src/browser/ux/notebook-outline-navigation.ts` builds on `src/browser/results/notebook-outline-model.ts`:

- `toOutlineCells` maps live cells to outline cells (source/text plus simple `Figure N`/`Output N`
  labels derived from output MIME types without parsing output data).
- `deriveCellStates` combines cell internal metadata (`lastRunSuccess`), saved outputs, and session
  `activeCellHandles`/`queuedCellHandles` into running, queued, failed, saved and idle states. Saved
  output bundles with explicit notebook error MIME types (`application/vnd.code.notebook.error`,
  `application/vnd.jupyter.error`) count as failed when runtime metadata is absent.
- `Toggle Notebook Outline` routes by the active editor's captured interface mode. In Classic mode it
  keeps the keyboard-accessible QuickPick picker: selecting a row selects/focuses the cell through the
  notebook view model (`setSelectedCell(cell, true)`) and never executes code. Collapse keys live in an
  in-memory map keyed by document URI and model instance; `Collapse all headings`/`Expand all headings`
  actions mutate the map.
- In Workbench mode the command toggles the editor-local embedded **Notebook outline** pane through
  `NotebookWorkbenchRegistry.toggleOutline(model)` and never materializes the standalone outline dock
  (`src/browser/outline/`). That standalone widget/model pair builds nested heading/code rows with stable
  keys, collapse state, execution badges, current-selection highlight and hierarchy-preserving filtering
  (match count announced; Escape clears the filter first); navigation jumps without executing and shows a
  Run Section footer using `resolveRunSectionHandles` (rechecking surviving handles and calling the session
  service's explicit execution path; empty sections explain why Run is unavailable).
  `notebook-outline-constants.ts` keeps widget IDs free of React/CSS imports.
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
  analysis **New Jupyter Notebook** action all use the same untitled creation flow. Notebook
  execution stays on the stock `Shift+Enter`, `Ctrl+Enter`, `Alt+Enter` shortcuts. Classic keeps
  Theia's stock main toolbar; the default Workbench interface replaces only that toolbar (see below).
  This contribution adds no keybindings.
- `src/browser/ux/nuke-notebook-tools-contribution.ts` contributes the `Notebook` Nuke Tools section
  (`sectionOrder: 'a'`, retaining the separate `Nuke Notebook` command-palette category) with stable item
  ids: New Jupyter Notebook, Choose Notebook Environment, Open in JupyterLab, Use Workspace Environment,
  Install Notebook Support, Show Notebook Sessions, Toggle Notebook Outline, and Insert Analysis (order
  `g`). Existing ids, orders, and pins stay stable. Labels come from `NOTEBOOK_COMMAND_LABELS` and command
  ids from `NOTEBOOK_COMMANDS`. Copy states that New Jupyter Notebook opens an untitled notebook without
  writing a file (save explicitly with Save As) and that Toggle Notebook Outline toggles the Workbench
  outline pane or opens the Classic outline navigation picker.
- Insert Analysis reuses `NOTEBOOK_COMMANDS.INSERT_ANALYSIS` and
  `NOTEBOOK_COMMAND_LABELS.INSERT_ANALYSIS` and searches `analysis`, `recipe`, `artifact`, `statepoint`,
  `hdf5`, `cad`, `festim`, `csv`, `openfoam`, `series`, and `monitor`. Its `enabled` predicate reads Core's
  `NukeAnalysisRecipeRegistry.list()`; when no recipes are registered, the row stays visible but disabled
  with an actionable `disabledReason`, and `onDidChangeEnabled` is wired to `registry.onDidChange` so the
  sidebar refreshes. Pruned builds never add domain-specific actions for absent extensions.
- `getWorkbenchContext({ id, label })` returns a `Notebook` context (`detail: label`) only for actual
  `notebook:` widget ids (Classic and Workbench, including split-instance counters), never by label, and
  returns `undefined` for non-notebook widgets so CAD/OpenMC/FESTIM contributions keep precedence. Command
  order is `CHOOSE_ENVIRONMENT`, `INSERT_ANALYSIS` only while recipes exist, then `TOGGLE_OUTLINE`; the
  sidebar additionally enforces registered, visible, and enabled items. The selected main-area widget
  remains the target while keyboard focus is in the sidebar (see active context above).
- `Toggle Notebook Results` and the result/output commands remain owned by the results workflow.

## Workbench interface

`nuke.notebook.interface` selects `workbench` (the default when unset; the schema default is
`workbench`) or `classic` (explicit opt-out). It is read once when a notebook editor widget is
created and recorded on that editor (`editor/notebook-interface-mode.ts`); changing it takes effect
the next time a notebook is opened and never recreates, migrates or dirties an open model. Commands
resolve the captured mode from the live editor widget, so two tabs created before and after a
settings change keep their own routing. Invalid or unreadable preference values and preference-read
failures fall back safely to Classic; a Workbench shell/toolbar render failure also falls back to
the stock toolbar for that editor.

`nuke-notebook-frontend-module.ts` rebinds Theia's `NotebookEditorWidgetContainerFactory` and mirrors
the installed factory: for `jupyter-notebook` editors in Workbench mode it binds
`NotebookWorkbenchContext` and rebinds `NotebookMainToolbarRenderer`, `NotebookCellToolbarFactory`,
`NotebookCodeCellRenderer`, `NotebookMarkdownCellRenderer` and the editor widget inside the per-editor child container before resolving
`NotebookEditorWidget` once, and registers the editor in the singleton `NotebookWorkbenchRegistry`
for command routing (`Toggle Notebook Outline`, inspector tab opening). Every other notebook type and
Classic resolve the stock widget untouched, so widget identity, the model/serializer, Save As,
analysis and results bindings remain shared. This depends on Theia 1.78 internals
(`createNotebookEditorWidgetContainer`, renderer tokens and `CellEditor`); recheck
`src/browser/editor/notebook-editor-container.ts` and the Workbench browser spec after upgrading
`@theia/notebook`.

### Editor-local layout and context

- `workbench/layout/notebook-workbench-layout-model.ts` is the pure layout reducer: pane intent
  (outline/inspector), preferred widths, active inspector tab, transient narrow-width sheet, pointer
  resize preview/cancel/commit and local-preference validation. Policy: `>=1120px` shows both
  requested panes inline while reserving at least 600px for the center (shrinking side panes within
  bounds or temporarily dropping to the last opened pane); `800–1119px` keeps one inline pane (last
  opened, preferring Outline) while reserving 520px; `480–799px` keeps the notebook full width and
  opens one dismissible overlay sheet on demand; `<480px` uses a full-width panel with labelled
  close/back. A user-closed pane stays closed across resizes. Widths are clamped to
  outline 184–280px (default 208) and inspector 248–340px (default 284) and local preferences persist
  only safe layout fields under `nuke.notebook.workbench.layout.v1` (never notebook data).
- `notebook-workbench-layout-controller.ts` owns the reducer, coalesced notifications and bounded
  `localStorage` persistence; listeners are disposed per editor. `notebook-workbench-separator.tsx`
  renders accessible `role="separator"` hit targets (1 px visible rule, transparent 25 px pointer
  target spanning the border edge plus 24 px) with pointer capture, rAF coalescing, Escape cancel,
  double-click reset and Arrow/Home/End/Shift keyboard resizing.
- `notebook-workbench-context.ts` is the per-editor DI service shared by shell, toolbar, cells,
  renderers and panes. It tracks the live model/viewModel/editor node, registers layout command
  routing, provides cached trust-aware passive `NotebookOutputRecord`s for the model/cells, notifies
  on output/selection changes, owns explicit selected-output identity for the inspector and routes
  pin/comparison/Results opening through `NotebookResultsService`. It never mutates notebook content
  or metadata.
- `notebook-workbench-shell.tsx` is rendered by `WorkbenchNotebookMainToolbarRenderer` inside the
  existing error boundary. It adds a direct header (toolbar + runtime status), optional sheet scrim,
  outline/inspector asides and separators as siblings in `.theia-notebook-main-container`, and applies
  grid areas plus measured CSS custom properties (`--nuke-wb-outline-track`,
  `--nuke-wb-inspector-track`) on that existing container in layout effects. The stock
  `.theia-notebook-viewport`, scroll container, cell list and webview remain mounted in the center
  grid area; nothing is reparented or polled. A `ResizeObserver` updates the layout controller with the
  actual editor width; layout class/theme attributes are removed on unmount or fallback. Pane render
  errors are isolated by per-pane error boundaries; main shell/toolbar failure falls back to the stock
  toolbar for the same model.
- `notebook-workbench-layout.css` scopes the grid, pane chrome, sheet/backdrop, separator hit targets
  and semantic Workbench tokens under Workbench containers only; Classic keeps the stock surface.

### Toolbar, kernel and runtime status

- `notebook-workbench-toolbar-model.ts` is a pure adapter: it walks `NotebookMenus.NOTEBOOK_MAIN_TOOLBAR`
  recursively retaining each contribution's path, order, visibility, enablement, groups and
  invocation; stock actions run `node.run(path, model.uri)` and Select Kernel receives the model.
  Nuke actions (`Outline`, `Run Section`, `Results`, restart/shutdown/interrupt lifecycle entries in
  More) are exposed only when their commands are registered and Run Section honours native execution
  readiness. Unknown visible stock actions are retained under More with separators only between
  non-empty groups. Running state replaces Run All with Interrupt in the primary slot. Missing
  commands are omitted rather than faked, and disabled reasons are preserved.
- `commands/notebook-kernel-command-owner.ts` registers a `NotebookKernelCommandOwner` for stock
  `notebook.selectKernel` and redirects it to `nuke.notebook.chooseEnvironment`, so the toolbar/kernel
  menu selector and any stock command invocation share the unified native environment picker.
  `ux/notebook-environment-picker-model.ts` builds **Workspace** and **Other** sections with
  location, Python version, provider, colliding path detail, readiness and missing-package hints;
  picker rows refresh from live environment/readiness/session events without duplicating targets,
  temporary rows or starting kernels on open.
- `notebook-workbench-toolbar.tsx` renders real buttons in a named `role="toolbar"`: Outline, Text,
  Code, primary Run All/Interrupt, Run Section, More on the left, a flexible spacer, then the kernel
  selector and Inspect toggle at the right edge. Outline/Inspect toggle the embedded panes with
  `aria-expanded`, `aria-controls` pointing at the per-editor pane ids and `data-nuke-workbench-key`
  hooks for focus return. Visible **Text** retains the stock Markdown command id with an accessible
  name/tooltip explaining Markdown. Results lives in More/inspector instead of a competing primary
  control. The toolbar has one roving tab stop, Left/Right/Home/End navigation, Escape/Enter/Space
  menu behavior returning focus to the invoker, a body-portal accessible menu matching the shared
  `NukeActionMenu` contract, shared `Tooltip` hints and no native `title` attributes. It subscribes
  once to menu, command, context, kernel, session, execution and model-dispose events and disposes
  everything on unmount.
- Compact kernel presentation shows a real selected kernel and live session state (`Ready`,
  `Starting`, `Queued`, `Running`, `Failed`, `Disconnected`, etc.); a merely suggested kernel is
  never shown as connected. The pill combines short target and Python version when known, a status
  dot/chevron and full identity on focus/tooltip.
- `ResizeObserver` measures the toolbar container and selects six width tiers (`>=900`, `760–899`,
  `480–759`, `320–479`, `240–319`, below `240`): insertion collapses into `Add`, secondary/Outline/
  Inspect controls move to More, Run/Interrupt and kernel remain directly reachable at ~422 px and
  ~262 px, and extreme widths expose a single labelled `Actions` menu containing every live action.
  The toolbar never scrolls or clips actions horizontally; roving focus follows an action displaced to
  More.
- `notebook-workbench.css` scopes every selector under `.nuke-notebook-workbench` and uses Theia
  theme tokens with exact variable case; it does not override global notebook IDs.
- `notebook-workbench-runtime-model.ts` builds honest runtime presentation only from established
  state and tracks view-scoped output provenance, queue snapshots and deduped announcements.
  `notebook-workbench-runtime-status.tsx` renders inside the shell header with its own hide-on-error
  boundary. Healthy startup/idle/queue progress already shown by the kernel selector is not repeated
  as a strip; actionable failures, recovery, stale output, trust restrictions and provider issues keep
  bounded traceback/copy/jump controls. Delayed events after model/session/target replacement are
  ignored.

### Cells, context actions and inline scientific output

- For standard Jupyter notebooks, `NukeNotebookService.getCodeCellLanguage` routes Theia's insert and conversion
  commands through the same `resolveNotebookCodeLanguage` helper as Workbench cell actions. When the first code
  cell is missing or uses Plain Text, use the declared Python kernel from direct or wrapped notebook metadata.
  Existing cells keep their own language until explicitly changed. Other notebook providers use Theia's rule.
- `workbench/cells/notebook-workbench-code-cell-renderer.tsx` exports
  `WorkbenchNotebookCodeCellRenderer`, a Workbench-bound subclass of `NotebookCodeCellRenderer` that
  reuses the stock `CellEditor` (Monaco editing, focus, find, completion) and renders one unified card
  per code cell: circular Run/Stop button and real execution count in the gutter, real duration and
  success/failure metadata, source, and host-owned outputs. It overrides `renderSidebar` so the stock
  webview height-reservation/sidebar is not used; the shared absolute output webview is hidden only
  under Workbench containers by scoped CSS. Outputs come from the context's passive projection list in
  model order, so long-notebook card/output alignment is structural rather than an offset calculation.
  Code defaults to Monaco horizontal scrolling (`wordWrap: 'off'`); `NotebookWorkbenchContext` owns the
  view-only `codeWrapping` flag persisted under `nuke.notebook.workbench.codeWrapping.v1` and broadcasts
  `onDidChangeViewState`. The cell **Cell** menu's checkable **Wrap Code** operation toggles it; code
  cells apply `wordWrap: 'on'` with `wrappingIndent: 'indent'` through `cell.editorOptions` and restore
  the previous options on unmount. Syntax colors come from the NukeIDE theme `tokenColors` (a shared
  light/dark palette in `nuke-essentials/src/theme/browser/themes/token-colors.ts`), while Workbench
  selection wash uses a restrained 8% (light) / 6% (dark) accent tint plus the accent card border.
- Standard cell tags (`metadata.tags`) are owned by `common/notebook-cell-tags.ts`. Display
  normalization (20 tags/48 chars) applies only to card pills and outline chips; stored metadata is
  never truncated. `formatCellTagsForEdit` reads exact stored tags (refusing structurally unsafe
  comma/control/duplicate cases), `parseCellTagsInput` rejects invalid/duplicate edits explicitly,
  and `updateCellMetadataTags` stores validated tags exactly (including counts/lengths beyond display
  limits) via one undoable metadata edit, clearing tags when empty and leaving unrelated metadata
  untouched. The Cell menu **Edit Tags** QuickInput uses `validateInput` and never rewrites on an
  invalid edit.
- `workbench/outputs/` renders inline projection views: genuine chart titles plus Plot/Table/Pin
  controls, bounded local SVG charts (existing chart viewport/sampling/keyboard sample inspection),
  chart-to-table switching through `chartToTable` with honest preview/row counts, host table view,
  passive text/stream/error/JSON rendering, collapsed-output affordance and inert placeholder
  with **Show in Results** for unsupported/untrusted MIME. Inline images use the shared
  `NotebookImageView` card and inspection dialog; advanced Plotly figures use `NotebookPlotlyHost`
  (explicit Interact for 3D/frames, explicit Wheel zoom toggle for 2D, host toolbar, focus-trapped
  full view with focus return, frame playback, poster fallback, WebGL slot release on failure); GIF/WebP
  animation uses `NotebookAnimationView` (paused poster, explicit Play, bounded decoder/cache,
  reduced-motion/hidden pause); portable meshes use `NotebookMeshView` (fallback + explicit
  activation, optional Visualizer provider, scene budgets); saved widgets use
  `NotebookPassiveWidgetView`; live widget controls appear only in the active originating cell after
  explicit **Enable live controls** with passive mirrors elsewhere (Results mirrors current values
  read-only) and never create hidden kernel executions. Widths at 720/520/320 px, 200% zoom, theme tokens, forced colors and reduced motion
  follow the shared responsive rules without hover height shifts or a second notebook scroller.
  View-only actions never mutate the notebook; trust changes re-project outputs; Plot/Table toggles
  never rerun code.
- `editor/notebook-workbench-editor-widget.tsx` replaces the Theia 1.78 PerfectScrollbar wrapper
  with a native scrolling element. Forward scroll events to the viewport service and preserve
  the original cell list. Delegate add-cell and find hints to the shared tooltip within this editor.
- `workbench/cells/notebook-workbench-markdown-renderer.tsx` keeps Theia's rendered view and
  find behavior. During editing, formatting applies one Monaco edit with undo stops. The optional
  debounced, inert preview disables trusted HTML and disposes previous renders and subscriptions;
  container width determines side-by-side or stacked layout. Read mode and live preview share
  `NotebookMarkdownImageCellRuntime`, which neutralizes image Markdown before DOM and mounts
  validated `NotebookImageView` cards (attachments, bounded data URIs, trusted workspace-relative
  files) or inert alt/Retry fallbacks. The **Image** toolbar button (beside **Link**) opens the
  accessible review dialog; focused editor paste/drop use the same embed review path, and one
  grouped Replace edit preserves source/metadata Undo. See
  [Files, saving and trust](files-and-trust.md#markdown-image-trust-and-editing).
- `workbench/cells/notebook-markdown-math.ts` protects inline and display equations from Markdown
  parsing, skips fenced and inline code, then typesets only text nodes with local KaTeX and MathML.
  Both views use `trust: false`, bounded expansion and sizing, and literal fallback on parse errors.
  Limit scanning to 65,536 UTF-16 units per cell, 48 formulas and 2,048 units per formula.
  The notebook model, serializer and code output MIME handlers stay unchanged.
- `notebook-workbench-cell-toolbar-factory.tsx` keeps stock menu fidelity, real accessible buttons,
  shared Tooltip, roving focus, local accessible menus, compact overflow and stock menu
  visibility/args/contributions. The contextual action group lives in the reserved card rail below
  the duration row so it never covers code or its horizontal scrollbar; narrow cards collapse it into
  the persistent **Cell actions** trigger in the rail, while Markdown cell actions use a floated
  spacer so the selected first line wraps before the group. Insert/Move/Duplicate/Convert/
  output-collapse/Show in Results keep their safe grouped undoable edits and disabled reasons.
  Menus portal into the editor container so they paint above embedded panes. Measure the popup
  and fit it to the visible editor on open and pane resize. Scroll tall menus internally. The persistent
  trigger and both local menus reuse `notebook-workbench-cell-model.ts` pure menu/layout/edit helpers
  and tests. Reserve the trigger height during hover and selection. Omit empty stock More submenus
  and label populated ones **Extension actions**.
- `notebook-workbench-cells.css` and the Workbench output CSS are scoped under
  `.theia-notebook-main-container.nuke-notebook-workbench-layout` (set synchronously by the shell) so
  Classic is unaffected without expensive `:has()` ancestor selectors on every cell rule. They own
  centered page alignment, compact Markdown rhythm/typography, unified card styling, light/dark token
  mapping, circular run/status controls, contextual action alignment, inline result styling and
  responsive/narrow overflow without fixed editor heights or overriding Monaco colors. The shell's
  key guards are scoped to their owning `.theia-notebook-main-container` (split editors stay
  independent): unmodified Enter activates in-cell buttons instead of Theia's edit keybinding while
  Shift/Ctrl/Cmd/Alt+Enter shortcuts pass through, and Escape dismisses an open sheet from its toolbar
  trigger while inline panes, menus, filters and editors keep their own Escape behavior. Muted text, primary actions, active toggles and forced-colors state use
  accessible theme-derived tokens; inspector tabs/kernel menus only publish `aria-controls` while
  their target exists, and applying a parameter keeps keyboard focus on Apply.

### Embedded outline and inspector panes

- `workbench/outline/` implements the embedded Notebook Outline pane: numbered heading sections with
  a leading document H1 treated as document label, nested hierarchy, scroll-spy in-view highlight,
  on-demand free-text/tag filter (matches headings, code text and standard `metadata.tags` with
  match announcements and Escape-clears-filter-first behavior), running/failed indicators,
  jump-to-running/failure and Run Section using existing outline/section models. Run
  Section and its target markers are hidden and refused before dispatch when native execution is
  unavailable; the Classic outline widget applies the same gate and rechecks readiness on dispatch.
  Outline
  rows share one roving tab stop with Arrow/Home/End focus movement while heading disclosure controls
  remain individually focusable. The model
  keeps `currentKey` (in-view/active row) separate from `runTargetKey`/`isRunTarget` (the selected
  cell or heading's section that Run Section executes); when passive scrolling highlights a different
  row, both get distinct markers/descriptions and the footer names the selected target plus an
  `In view:` note so passive scroll never silently retargets an expensive run. It reuses
  `results/notebook-outline-model.ts` and `ux/notebook-outline-navigation.ts` without a second Markdown
  parser; navigation never executes. A lower **Notebook inputs** block reads only bounded, reviewed
  `nuke-notebook.provenance` metadata (handling the serializer wrapper shape), shows the declared file
  safely/copyable, and never turns saved metadata or printed source into command execution. When the
  verified Visualizer command is registered, `notebook-workbench-artifact-handoff.ts` resolves only the
  workspace root containing the open notebook (preferring the longest nested root), calls
  `NotebookArtifactService.registerArtifactAction` for `nuke.viz.openVerifiedArtifact` with the fresh
  file fingerprint and exact URI arguments, then opens through the single-use token; unsafe paths,
  unsaved/out-of-workspace notebooks, missing/changed/symlinked/unsupported files and absent commands
  fail closed with bounded feedback and no notebook mutation, without falling back to identically named
  files in another root.
- `workbench/inspector/` implements the embedded inspector with underlined **Session**, **Pins** and
  **Variables** tabs. Session shows genuine target/Python/state, Select Kernel/lifecycle actions,
  run/failure context, declared parameter controls when validated recipe metadata resolves, and the
  selected/current result's factual summary; the pure summary helper computes endpoint values only for
  aligned numeric charts with a common explicit last x-value, derives units from titles without
  double-scaling percentages, exposes full precision accessibly through visually hidden per-row text
  and the full-precision disclosure, and falls back to series/sample facts when ambiguous. Pins lists
  the shared in-memory pin store with time/target/detached scope using the captured user-facing
  `sourceCellLabel` (never internal handles); `buildCompareChoices` appends the captured run once so
  repeated sweep values stay distinguishable. It supports inspect/unpin, baseline/latest selection and
  Compare, and opens the larger Results dock on comparison. It reports capacity errors without eviction
  and explains that pins are in-memory.
  Inspector typography uses 12.5–14 px body/title text with clear hierarchy and spacing.
- Declared parameters are owned by `common/notebook-parameters.ts`: optional
  `metadata["nuke-notebook"].parameters` supports schema version 1 (numeric declarations only) and
  schema version 2 (adds optional `group`, numeric `scale: "log"` with positive minimum, string
  `type: "choice"` with 2–12 declared option values/labels, and `type: "boolean"` with optional
  true/false labels/unit). It carries bounded recipe id/version and up to eight unique declarations
  with exact per-type keys only. Choice values are bounded ASCII-safe tokens; string literals are
  simple unescaped single/double-quoted strings and boolean literals are exactly `True`/`False`.
  `sourceVersion` is a stable digest of the assignment template with only the literal normalized
  (line endings normalized), not a mutable stored value. Validation resolves exact cell ids, rejects
  non-code/non-Python/duplicate/missing cells, parses one dedicated simple literal assignment plus
  comments/blank lines only (no expressions, calls, annotations, semicolons or multiple assignments),
  rejects hard Python keywords and `__debug__`, checks name/sourceVersion/type/value range or choice
  option, and treats metadata/wrapper input as untrusted. Integer literals and integer-valued
  min/max/step bounds must be JS safe integers so validation never silently rounds large Python ints;
  integer-literal targets additionally require integer min/max/step bounds and whole-number drafts and
  edits, rejected consistently by the field, slider fallback and Apply preparation. Integer-target
  drafts are parsed from their decimal text without JS rounding first, so values such as
  `24.999999999999999` cannot collapse to `25`. Float literals (`.`/exponent) retain Python float
  syntax when an integer-valued draft is applied (e.g. `2` -> `2.0`). When the current source value
  lies on the declared min/step grid, drafts/edits are validated against that grid too: off-grid
  values (for example 20.5 with step 1) show an error, keep the slider on the current valid value and
  are rejected by Apply, so field, slider and Apply agree. Arrow stepping and End clamp to the highest
  reachable min/step grid value (never an off-grid max such as 25 with min 0/step 10). An off-grid
  legacy current literal keeps its exact value representable: legacy integer sliders use `step="1"` so
  they emit whole numbers, while legacy float sliders retain `step="any"`. Draft validation rejects
  unsafe integer drafts. `notebook-workbench-parameter-controls.tsx` renders linked labelled text
  spinbutton and range slider with unit, min/max/step, local drafts initialized/reset from the exact
  source literal (intermediate typing preserved, ArrowUp/Down with decimal and scientific-notation
  rounding that does not flatten small steps to zero, Home/End, Escape, Reset, invalid state, shared
  Tooltip), a one-line exact before/after literal preview (`ratio = 1e-3` is previewed as written, not
  reformatted) and named cell/recipe scope. Apply rechecks the live
  model/cell/declaration/sourceVersion/current value/read-only state, replaces only the literal token
  preserving comments/formatting/metadata and numeric type, and uses one undoable
  `applyEdits(..., true)` cell replacement; it never runs code and reports old results may be stale.
  Schema 2 controls group by optional label, render a `<select>` dropdown or checkbox with exact
  literal previews (preserving string quote style) and map logarithmic sliders in log10 position back
  onto the declared linear step grid. Each control offers explicit **Run section** using the parameter
  cell's heading section (or its own cell when no heading precedes it), naming the section scope and
  requiring trusted native execution; it runs only on click through `executeCellsFromKernel`.
  A bounded **Sweep** panel appears for numeric parameters and is owned by the persistent per-editor
  `NotebookParameterSweepController` on `NotebookWorkbenchContext`, so switching inspector tabs
  preserves configuration, running progress, results and stop-after-current-run while keeping
  concurrency protection. A sweep requires the parameter assignment to be the first executable cell in
  its section (markdown/headings before it are allowed); earlier code cells disable **Run sweep** with
  an explanation, and the controller refuses defensively before entering running state. Comma/newline-
  separated values are capped at eight unique grid-aligned entries, applied in order with one undoable
  literal edit per value, and after every edit the live parameter assignment and section handles are
  re-resolved because Theia replaces edited cells with new handles. Before execution each iteration
  captures the post-edit section's ordered cell snapshot (handles, stable cell ids, sources, kinds,
  languages, the whole section region, monotonic document revision and per-cell source versions from
  `NotebookDocumentIdentityTracker` fed by model content/content-changed events) and rechecks it
  before and after running. Each capture or check reads one detached `captureSourceVersions(model, handles)`
  batch snapshot: one `syncModelSources` call returns the monotonic document revision and copied
  per-handle versions, with controlled `invalid-handle`/`duplicate-handle`/`missing-handle`/`disposed-handle`
  failures; capture plus the two checks therefore synchronize at most three times regardless of section
  or notebook size. Missing/duplicate/invalid handles, model replacement or disposed contexts fail closed.
  Any source edit in any notebook section during a run (including edit-then-restore), move, insertion or
  removal during execution stops the sweep with `The notebook changed during this run. An edit in any
section stops the sweep. No results were collected or pinned for this run.`, skips outcome
  handling/output collection/pinning and never reports complete; changes between runs use the shorter
  between-runs wording while prior successful results survive. Output/metadata events do not bump those
  revisions. Execution uses
  `executeCellsWithOutcome` (structured `ok`/`failed`/`skipped`/`cancelled` per-cell outcomes from one
  batch) rather than treating promise resolution as success: any non-ok cell, mismatch or model change
  stops the sweep, reports the failed/skipped/cancelled outcome and collects/pins nothing for that
  run; synthetic stale-output notices (stale metadata or notice output IDs/text) are also excluded
  from sweep pins. Successful
  runs optionally pin fresh outputs with `Sweep name = value` labels for existing Pins/Compare
  compatibility guards, report per-run output/pin counts and leave the last applied value in the
  notebook. The runtime strip (`notebook-workbench-runtime-model/status`) subscribes to the sweep
  controller and shows `Sweep N of M · <label> <value> <unit>` with keyboard-reachable **Stop after
  current run** while keeping kernel **Interrupt**; `Stopping after the current run…` is announced,
  and the inspector runs compact controls/validation/actions together and labels retained rows
  **Previous sweep** after configuration edits (`resultsContext`). Pre-run help states the exact
  notebook-wide edit/undo rule and first-executable prerequisite matching the runtime warning.
  Apply never starts execution or a sweep.
  Invalid declarations produce a generic note instead of controls; plain notebooks are never scanned;
  optional metadata injection/stripping preserves ordinary Python.
- Kernel variables use the explicit `InspectVariablesRequest` (`schemaVersion`, session, document,
  optional `variableName`) RPC in `nuke-notebook-protocol.ts`, supervisor and backend service.
  Frontend `NotebookSessionService.inspectVariables`/`inspectVariableDetail` require workspace trust
  and an already-running idle session, are single-flight per notebook and store an in-memory
  `VariableSnapshotView` only (never notebook metadata, logs, exports or AI context). Snapshots are
  marked stale and emitted through `onDidChangeVariables` after runs, edits, interrupts,
  target/session/restart/shutdown, transport loss or trust changes; in-flight replies are dropped by a
  context version + session/generation/target/model check. `inspectVariables` sends one fixed
  `inspectVariables` schema-versioned frame with no caller-supplied code; the supervisor requires
  owner/document/generation/ready/idle state, rejects concurrent inspection or batch dispatch during
  inspection, and validates helper responses (100 rows, 80-Unicode-code-point names counted like
  Python `len` on both runtimes, 24-char coarse types, 64-char type names/160-char previews, 64 KiB,
  sequence/generation; all summary/detail content length limits count Unicode code points through
  `unicodeCodePointLength`, matching Python `len`). `python/notebook_helper.py` evaluates one fixed
  `nuke-variables-v2` `user_expressions` expression through an empty silent execute request
  (`silent=True`, `store_history=False`) while the runner is idle: it reads the namespace mapping, uses
  identity-based type checks (`is`, never type tuple membership/equality or `isinstance`) to build
  bounded previews (scalar text, ndarray shape/dtype, DataFrame/Series dimensions, container item
  counts) without invoking custom metaclass equality/name/attribute hooks, arbitrary
  repr/str/attribute/property access or object evaluation, uses captured builtins through `b.*` (no
  bare `object`/builtin identifiers, so notebook variables shadowing builtins cannot alter values),
  excludes private names and IPython internals, and never emits notebook events or changes execution
  counts/history. Unsupported/custom types use a passive `object` label for typeName/preview and
  `<object>` detail summaries; known exact builtins/ndarray/DataFrame/Series keep their labels.
  Explicit detail requests add a validated `variableName` encoded with `repr(name)` (supplementary
  Unicode safe, including nonterminal `missing` responses) and a separate fixed
  `build_variable_detail_expression(name)` evaluation for bounded scalar text (4,000 chars, with
  `truncated` when shortened), numeric ndarray heatmap/line data (max 32×32 or 256 values), Series
  data, or explicit primitive-only DataFrame preview serialization: labels from `v.columns[:8]`,
  position-based bounded column slices via `v._get_column_array(j)[:row_count].tolist()` (Series via
  `v._values[:256].tolist()`), cell identity checks, full float precision through `json.dumps`,
  integer columns normalized to strings, max 12×8 cells. This bounds allocations to preview slices
  even for huge datasets and avoids `to_numpy` full conversion, `iloc`/`itertuples` and container attrs
  deepcopy. Unsafe integers outside JavaScript's safe range (±9007199254740991) in an ndarray or
  Series preview return an explicit summary that disables numeric preview instead of emitting lossy
  JSON numbers. Table `truncated` is true when preview dimensions are capped or any cell string is
  shortened to 200 chars or any column label to 120 chars; unsupported objects/cells never have
  methods or properties invoked and fall back to passive summary/`<unsupported>` values. The helper
  parser preserves `truncated` for value/summary/array/table details, and supervisor, service and UI
  propagate it. This is not a read-only guarantee: because it uses kernel execute requests, registered
  IPython execute hooks such as `post_execute` may run; the Variables tab copy and user docs disclose
  this execution semantics. The 64 KiB summary byte limit is enforced before literal parsing, and
  unsupported names (over 80 chars or control characters) are skipped individually with `truncated`
  reported and `totalCount` retaining all eligible user names rather than failing the whole namespace.
  Helper and supervisor timeouts are bounded (2 s / 2.5 s), and malformed/unsupported responses fail
  closed. `notebook-workbench-variables-model.ts` owns availability/status copy, search filter,
  preview/type formatting, numeric range/series derivation and the polite live-region announcement
  for completed or refreshed snapshots (failures remain alerts). `notebook-workbench-variable-detail.tsx`
  renders passive scalar text, SVG heatmap/line plots and bounded DataFrame table/plot from the
  validated detail DTO with clear truncation notices for scalar/summary text, row/column caps and
  shortened table cell/label text. The tab never inspects or starts a kernel on open,
  shows explicit Inspect/Refresh, busy/trust/no-session reasons, stale explanations, searchable
  names/types/previews table, on-demand detail preview and Return to Notebook focus.
- `workbench/notebook-compatibility-guidance.ts` is a passive detector over notebook metadata,
  cell languages and saved output MIME identities only (non-Python kernelspec/cell language and
  widget state/view MIME). `notebook-workbench-compatibility-banner.tsx` renders a `role="note"`
  banner preserving all content and offering **Open in JupyterLab** for saved `file:` notebooks via
  `nuke.notebook.openInJupyterLab` (spawns `jupyter lab <path>` in a terminal); it never modifies
  metadata, rewrites widget bundles or executes non-Python cells. For a Plain Text code cell, identify the cell
  by position and explain **Cell → Change Language → Python**. Show external actions only for independent compatibility issues.
- Interactive `input()` uses `allow_stdin=True` in the helper's kernel execute request, validated
  `inputRequest` (runId, cellHandle, inputId, sanitized/bounded prompt, password flag) and
  `inputReply` (session/document/inputId/value or cancelled) frames plus `NotebookSessionService`
  QuickInput prompts. `handleInputRequest` validates UTF-8 ≤64 KiB through `validateInput` and after
  prompt resolution, re-opening/retaining the prompt for correction or cancel instead of submitting
  an oversized value; backend `unsupported` reply rejections re-prompt when still active. Cancel
  interrupts the blocked kernel read directly without sending an empty `input_reply` first, so the
  following statement can never run in the race window. Reply resolves only the pending input for
  the matching active cell/session generation; stale/late prompts/replies after run end, restart,
  shutdown, target change or transport loss are dropped. Helper process protocol stdin remains
  separate from kernel stdin.

Workbench mode is independent of execution ownership; it does not change native execution gating.
The stock built-in pack, `vscode.ipynb`, `vscode.builtin-notebook-renderers` and `vscode.python` are
never disabled for it.

Native notebook execution is the only runtime route; there is no compatibility kernel path. A missing
native helper (`helper-unavailable`) or rejected/malformed readiness probe (`error`) renders a warning
with Retry; failed-cell, session-error, activity and stale-output states take precedence over the hidden
no-target state. With no bound kernel or live session, the runtime model stays hidden and the toolbar
exposes **Select Kernel**.

## Lifecycle and rendering performance

Stable `@theia/notebook` and `@theia/plugin-ext` lifecycle and cell-list fixes are tracked in
`patches/@theia+notebook+1.78.1.patch` and `patches/@theia+plugin-ext+1.78.1.patch`, applied by the
root `postinstall` via `patch-package`. They make model registration/disposal identity-safe for
immediate dirty-discard reopen, coalesce concurrent resolver calls, dispose cell/status/listener/
observer resources, cell-output webview widgets and per-cell document model disposables on close,
clear outline/context references to closed editors, and isolate cell-list selection and output updates so untouched cells and Monaco
editors do not re-render.
When changing these paths, keep the patched `src/**` and shipped `lib/**` files consistent and keep
the shipped-lib lifecycle and render-isolation tests passing.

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
import { NotebookWorkbenchRegistry } from './workbench/notebook-workbench-registry';

bind(NotebookWorkbenchRegistry).toSelf().inSingletonScope();
bind(NotebookCreationService).toSelf().inSingletonScope();
bind(NukeNotebookCommandContribution).toSelf().inSingletonScope();
bind(CommandContribution).toService(NukeNotebookCommandContribution);
bind(MenuContribution).toService(NukeNotebookCommandContribution);
bind(NotebookCreationCommandOwner).toSelf().inSingletonScope();
bind(FrontendApplicationContribution).toService(NotebookCreationCommandOwner);
bind(NukeNotebookToolsContribution).toSelf().inSingletonScope();
bind(NukeToolsContribution).toService(NukeNotebookToolsContribution);
rebind(SaveableService).to(NotebookSaveableService).inSingletonScope();
bindNukeNotebookPreferences(bind);
rebind(NotebookEditorWidgetContainerFactory).toFactory((ctx) => (props: NotebookEditorProps) => {
  let mode = resolveNotebookInterfaceMode(undefined); // unset defaults to workbench
  try {
    const preferences = ctx.container.get(NukeNotebookPreferences) as Record<string, unknown>;
    mode = resolveNotebookInterfaceMode(preferences[NOTEBOOK_INTERFACE_PREFERENCE]);
  } catch {
    mode = 'classic'; // preference-read failure falls back to classic
  }
  return createNukeNotebookEditorWidget(ctx.container, props, mode);
});
// In configureNotebookEditorContainer, workbench mode also rebinds:
child.rebind(NotebookCellToolbarFactory).to(WorkbenchNotebookCellToolbarFactory).inSingletonScope();
child.rebind(NotebookCodeCellRenderer).to(WorkbenchNotebookCodeCellRenderer).inSingletonScope();
// createNukeNotebookEditorWidget binds the per-editor context before resolving the widget:
child.bind(NotebookWorkbenchContext).toSelf().inSingletonScope();
// Outline dock (Classic outline picker fallback/extension view):
bind(NotebookOutlineWidget).toSelf();
bind(WidgetFactory)
  .toDynamicValue((ctx) => ({
    id: NotebookOutlineWidget.ID,
    createWidget: () => ctx.container.get(NotebookOutlineWidget)
  }))
  .inSingletonScope();
```

`NukeNotebookCommandContribution` injects: `ApplicationShell`, `NotebookSessionService`,
`NotebookKernelController`, `NotebookService`, `NotebookOpenHandler`, `CommandRegistry`, `MessageService`,
`QuickPickService`, `NotebookCreationService`, `WorkspaceService` and `EnvironmentActionsHelper`, plus
optional `NukeNotebookPreferences`, `WidgetManager` and `NotebookWorkbenchRegistry`.
`NukeNotebookToolsContribution` optionally property-injects Core's `NukeAnalysisRecipeRegistry` to gate
Insert Analysis and its context shortcut (the registry symbol is already bound by Core). `Toggle Notebook
Outline` reads the active editor's captured interface mode: Workbench toggles the embedded pane through
the registry and never materializes the global outline dock; Classic keeps the keyboard QuickPick picker.

## Verification

```bash
npx vitest run extensions/nuke-notebook/src/browser/ux extensions/nuke-notebook/src/browser/commands
npx tsc -p extensions/nuke-notebook/tsconfig.json --noEmit
```
