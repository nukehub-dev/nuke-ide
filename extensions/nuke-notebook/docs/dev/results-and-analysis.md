# Results, artifacts and analysis handoffs

Developer contract for the Notebook Results dock, frozen pins and comparisons, verified workspace artifact routing, and domain analysis recipe insertion. Pure contracts live under `src/browser/results/` and `src/browser/analysis/`; the coordinator owns `src/browser/nuke-notebook-frontend-module.ts`.

## Results service

`src/browser/results/notebook-results-service.ts` owns in-memory projections, pins and comparisons without mutating notebooks:

- `NotebookResultsService.listOutputs(model, { workspaceTrusted })` reads cells and outputs into `NotebookOutputRecord`s. Each record has a transient identity (`documentKey` from `NotebookDocumentIdentityTracker` plus workspace id, `cellHandle`, optional `cellId`, `outputId`, run/execution revision) and keeps the canonical MIME bundle (`items` with `utf8`/`base64` encoding and byte lengths) separate from its passive display projection.
- `projectOutputBundle(bundle, { workspaceTrusted })` calls `selectSafeOutputProjection` from `src/common/notebook-trust-policy.ts` for bounded text/image/JSON/placeholder output. In trusted workspaces it additionally parses `application/vnd.plotly.v1+json` with `parsePlotlyJson` and `application/vnd.dataresource+json` with `parseDataResourceJson` into chart/table projections. Unknown MIME stays inert and preserved in the canonical bundle; untrusted workspaces do not expose chart/table projections.
- `pinOutput(record, overrides)` builds a `ResultPinInput` and stores it in `ResultPinStore`. Pins freeze a deep clone of canonical data; later output changes never mutate them. Capacity errors (`maxPins`/`maxBytes`) are returned with an explicit message and never evict silently. `unpinOutput`, `listPins` and `getPin` delegate to the store.
- `handleModelRemoved(model)` (also subscribed to `NotebookService.onDidRemoveNotebookDocument` and per-model `onDidDispose`) detaches all pins for that document, drops current outputs and clears a comparison that references them. `identity.forget(model)` prevents reuse.
- `getProjectionForIdentity`, `isIdentityCurrent` and `pinOutputByIdentity` ignore stale output identities from a replaced output or reopened model. `requestOutputFocus(identity)` validates the identity is still current and emits `onDidRequestOutputFocus` for the dock; the widget selects that output on its Live tab (across tab changes via a monotonic focus token).
- `extractCopyTextFromBundle` returns bounded safe `text/plain` or stream MIME previews (never HTML/raw payloads). `getCopyTextForOutput`, `getCopyTextForPin` and `getCopyTextForRef` expose it to commands and the widget.
- `buildClearCellOutputsEdit(cellIndex, deleteCount)` is the pure helper for clearing a cell's outputs via `NotebookModel.applyEdits`.
- `compareRefs(baselineRef, latestRef, options)` / `compareItems(...)` extract numeric series from chart traces or from table columns using explicit `xColumn`/`yColumn` mapping, then call `checkSeriesCompatibility`, `computeSignedDifference` and `computeRelativeDifference` from `notebook-results-pins.ts`. Compatible results include aligned arrays and signed/relative differences with masks; incompatible results include reasons and side-by-side projections. Units and labels come only from present metadata, chart titles or column names; nothing is converted, interpolated, resampled or tested for statistical significance. `compareRefs` publishes the request through `onDidChangeComparison` for the Results dock.
- `projectRef(ref)` and `chartTableForProjection(projection)` provide stable projections and the chart-to-table route.

Pins and comparison state are memory-only. Nothing in this service calls `applyEdits`, marks a model dirty or writes files.

## Results dock UI

Files: `notebook-results-widget.tsx`, `notebook-chart-svg.tsx`, `notebook-table-view.tsx`, `notebook-results-widget-model.ts`, `notebook-results.css`.

- `NotebookResultsWidget` extends `ReactWidget`, id `nuke-notebook-results`, label `Notebook Results`. It has no permanent second toolbar: a compact header holds tabs (**Live output**, **Pinned**, **Compare**) and an accessible overflow menu. The widget tracks the active notebook through `ApplicationShell.currentWidget` plus the results service's active model fallback, observes model/cell output events for live previews, subscribes to `resultsService.onDidRequestOutputFocus` to focus a requested output on the Live tab, and disposes all subscriptions and React observers on `dispose()`.
- `NotebookChartSvg` renders charts as local inline SVG (no Plotly runtime, CDN, webview or saved HTML). It supports scatter/line/bar and bounded heatmaps, axes/ticks, present titles/units, log axes (decade powers with bounded `2..9 × 10^k` minor or positive linear fallback ticks so zoomed ranges between powers of ten keep labels), line dash patterns plus legend labels, larger theme-aware tick/title/label typography, keyboard Left/Right sample inspection with an `aria-live` readout, bounded drawing samples and explicit sampled/shortened summary text. Numeric grouped bars pad the x domain by the exact half-group pixel fraction so the outermost bars are never clipped at the plot edges. Interactive controls use `notebook-chart-interaction.ts` pure helpers: pointer hover snaps a guide line/circles and value tooltip to the nearest drawn x sample per trace (heatmap cells show their value), **Zoom in/out** and `Ctrl`/`Cmd`+scroll zoom around the pointer/center in linear or log10 domain space clamped to full bounds, drag-to-pan works while zoomed (with pointer capture, clipped plot geometry), **Reset zoom**/double-click/`0` restore full bounds, and **Export PNG** uses `notebook-chart-export.ts` to clone the current local SVG, inline computed paint/font styles, add the resolved theme background, prepend the card's hidden inline title when needed and append a wrapped series legend (with dash/marker/bar swatches) before rasterizing through an explicit browser canvas download sized to the taller exported figure (`chartExportFilename` keeps safe bounded names). The chart toolbar is keyboard/focus accessible with shared Tooltips, one roving tab stop (Left/Right/Home/End), and `aria-disabled` controls so **Reset zoom** keeps focus after reset while disabled actions stay guarded; export never contacts a server or mutates notebook data. `NotebookChartPanel` adds a chart-to-table toggle when `chartToTable` returns a table; `identityKey` stays stable across the toggle.
- `NotebookTableView` displays the bounded table preview (200 rows) with visible scope messaging: complete data says search/sort cover all rows; truncated data says search/sort cover preview rows only. Sorting is stable with nulls last, numeric precision is preserved for copy/export, arrow keys/Shift move and extend a selection range, Ctrl/Cmd+C copies the selected range as TSV through a guarded clipboard write, and two explicit CSV actions export raw-numeric or spreadsheet-safe CSV through a host save callback. It never modifies saved output.
- Pins show label, frozen timestamp, target, field/axes/units and optional quantity/normalization/score/region when present, source-cell link, detached state text, unpin, copy and explicit CSV (raw/spreadsheet-safe) / JSON export. The source-cell link activates the matching notebook editor and selects the cell when available.
- Compare provides baseline/latest pickers from pins and current outputs, explicit x/y column mapping controls for table results, an overlay chart distinguished by line dash patterns, a signed/relative difference toggle with masked entry reasons and denominator note, an aligned data table route, sampled/shortened labels, and a side-by-side fallback with compatibility reasons. Every compatible comparison states that no statistical significance is inferred.
- Theme colors use Theia variables (`--theia-sideBar-*`, `--theia-panel-border`, `--theia-charts-*`, etc.), layout wraps at narrow widths and 200% zoom, and controls have visible focus outlines. `.css` is copied by `copy-css`.

## Workbench inline results and inspector

- Workbench code cells are rendered by `workbench/cells/notebook-workbench-code-cell-renderer.tsx`, a per-editor child-container override of `NotebookCodeCellRenderer`. It keeps the stock `CellEditor` (Monaco editing/find/completion) and renders host-owned outputs inside the same card. The shared absolute-positioned output webview stays mounted for Classic compatibility but is hidden only under Workbench containers, so every Workbench output has exactly one host-owned presentation and source/output height alignment no longer depends on fixed webview offsets.
- `workbench/outputs/` reads passive `NotebookOutputRecord`s from `NotebookWorkbenchContext.getOutputsForCell` (cached trust-aware projections from `NotebookResultsService.listOutputs`). Charts render with the existing `NotebookChartSvg` (no second plotting runtime), switch to `chartToTable`/`NotebookTableView` without reading raw MIME again, and expose **Plot** / **Table** / **Pin**. PNG-only outputs have no table toggle; tables preserve null/precision handling and preview-scope messaging (`totalRows` vs `previewRows`). Plain text/stream/error/image/JSON projections render passively; placeholders for unsupported/untrusted data stay inert with **Show in Results** invoking the identity-revalidated result route. View-only controls never call `applyEdits`, mark dirty or change saved bytes.
- `workbench/inspector/` shares `NotebookResultsService` pins/comparisons with the dock. Its pure endpoint-summary helper only compares aligned numeric chart traces that share an explicit common last x-value within tolerance, reads units from present titles/fields without rescaling values (percent values are not multiplied again), exposes full-precision values accessibly, and falls back to series/sample counts when grids or units are ambiguous. Session state comes from `NotebookSessionService`/execution state; Pins uses the same store/capacity errors as the dock, explains in-memory lifetime, and opens the larger Results dock on comparison after revalidation. Declared numeric parameter controls, explicit idle-kernel variable snapshots (fixed silent execute request with disclosed kernel execute-hook caveat), single-flight/trust/context invalidation and stale lifecycle are documented in `notebook-ux.md` and `runtime.md`; snapshots stay in memory only and never enter notebooks, logs, exports or AI context.
- Pin/unpin notifications use `describeOutputForNotice`/`describePinForNotice` from `notebook-results-widget-model.ts` so they say e.g. `"Transmission" chart from Cell 5` or `text output from Cell 3` instead of printing MIME identifiers; pin labels themselves remain unchanged for comparison/persistence semantics.
- Workbench **Notebook inputs** verified Visualizer routing lives in `workbench/notebook-workbench-artifact-handoff.ts`: provenance contributes only a normalized relative path; `openNotebookArtifactInVisualizer` requires a registered `nuke.viz.openVerifiedArtifact` command, `NotebookArtifactService` and the open notebook's URI, resolves only the workspace root containing that notebook (preferring the longest nested root), registers a fresh fingerprint-bound authorization with exact URI arguments and immediately opens it with the single-use token. Unsaved/out-of-workspace notebooks, missing workspace/command, unsafe paths, validation failures, changed fingerprints or unsupported destinations return bounded failures and leave the notebook unchanged without trying identically named files in another root. `NotebookWorkbenchContext` injects optional `NotebookArtifactService`/`WorkspaceService` and exposes `canOpenNotebookArtifact`/`openNotebookArtifact`.

## Results commands

`src/browser/results/notebook-results-commands.ts` exports `NotebookResultsCommandContribution` and registers only the reserved `NOTEBOOK_COMMANDS` ids:

| Command id                          | Label                            | Behavior                                                                                                                                                                            |
| ----------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nuke.notebook.toggleResults`       | Toggle Notebook Results          | Requires an active `NotebookEditorWidget` with a model; updates the active notebook, opens/focuses the dock or closes it when visible. No code runs.                                |
| `nuke.notebook.showOutputInResults` | Show Output in Results           | Picks or accepts a current output/cell handle, revalidates it against freshly listed outputs, opens/activates the dock and focuses that exact output; stale identities are refused. |
| `nuke.notebook.pinOutput`           | Pin Output                       | QuickPick of current active notebook outputs; pins via `NotebookResultsService` with explicit capacity errors; never dirties the notebook.                                          |
| `nuke.notebook.unpinOutput`         | Unpin Output                     | QuickPick of in-memory pins; removes the selected pin.                                                                                                                              |
| `nuke.notebook.compareOutputs`      | Compare Outputs                  | QuickPicks baseline/latest from pins and current outputs; guides when fewer than two exist; publishes the comparison to the dock and shows bounded incompatibility reasons.         |
| `nuke.notebook.copyOutputText`      | Copy Output Text                 | QuickPick of pins/current outputs; copies safe text/stream preview through `NotebookResultsClipboard` (guarded `navigator.clipboard`).                                              |
| `nuke.notebook.openArtifact`        | Open Verified Workspace Artifact | Delegates the optional request object to `NotebookArtifactService.openArtifactRequest`; failures show bounded warnings.                                                             |

`NotebookResultsClipboard` is an injectable wrapper around guarded `navigator.clipboard.writeText` and returns `false` when unavailable.

## Verified workspace artifact routing

`src/browser/results/notebook-artifact-service.ts` implements `NotebookArtifactService`:

- `validateArtifact(uriOrPath)` accepts only normalized absolute paths or `file:` URIs (no query/fragment/traversal), resolves them through `FileService.resolve(..., { resolveMetadata: true })`, requires a regular existing file inside a `WorkspaceService` file root, rejects symlink segments/files and mismatched resolved resource paths, and optionally checks a host `realpath` hook. It returns a fingerprint `{ size, mtime, etag }`.
- Commands must be explicitly allowed with `allowCommand(commandId)` (or the constructor `allowedCommands` option) and present in `CommandRegistry.getCommand`. There is no wildcard and no command invocation from notebook metadata, outputs or printed text.
- `registerArtifactAction({ uri, commandId, invokeArgs, ttlMs })` validates the workspace artifact, allowlisted registered command and JSON-safe bounded arguments, then issues an in-memory authorization token bound to the exact canonical URI, command id, argument array and artifact fingerprint. TTL defaults to 5 minutes (clamped 1 second to 10 minutes); capacity is bounded (default 64) with explicit refusal, never eviction.
- `openArtifact({ uri, commandId, invokeArgs, authorizationToken })` requires an unexpired token matching the canonical URI, command, arguments and fingerprint, re-validates and re-stats the file immediately before acting, refuses changed fingerprints or missing/symlink/outside files, consumes the token (single-use), and calls the exact command with the validated arguments. The result is returned to the caller. Rejections use bounded reasons: `invalidRequest`, `invalidUri`, `unsupportedScheme`, `outsideWorkspace`, `symlink`, `missing`, `notFile`, `stale`, `fingerprintChanged`, `unauthorized`, `commandNotAllowed`, `missingCommand`, `capacity`, `commandFailed`.
- `OPEN_ARTIFACT` accepts `{ uri, commandId, invokeArgs?, authorizationToken? }` and never opens an artifact without a matching preview-issued token.

## Analysis preview and insertion

`src/browser/analysis/notebook-analysis-service.ts` and `notebook-analysis-commands.ts` integrate Core's `NukeAnalysisRecipeRegistry`:

- Pure helpers: `parseInsertAnalysisArgs`, `validateAnalysisPreview`, `previewAnalysis`, `buildAnalysisCells`, `buildAnalysisProvenance`, `buildAnalysisDocumentMetadata`, `stripOptionalProvenance`, `buildAnalysisInsertionEdits`, `createAnalysisAnchor`, `checkAnalysisSessionFresh`, `formatAnalysisPreviewMessage` and `artifactFingerprint`.
- Preview validation requires matching `recipeId`/`recipeVersion`, 1–200 cells of kind `markdown`/`code`, each source within `NOTEBOOK_LIMITS.maxSourceBytes`, no `outputs` property, bounded dependencies/warnings/title/origin, matching artifact kind/resource, optional sanitized provenance and a valid optional `openArtifactCommandId`. Invalid or mismatched previews fail before any confirmation or edit.
- `nuke.notebook.insertAnalysis` accepts optional `{ recipeId, artifact, destination?: 'insert' | 'new' }`. Without args it shows a recipe QuickPick, a workspace file dialog and infers a candidate artifact kind from optional recipe `artifactKinds`/`acceptedKinds`, the recipe id or common example kinds, checking `recipe.canHandle`; because the neutral protocol has no artifact-kind catalog, domain commands should pass explicit args with the artifact kind.
- The service validates the artifact through `NotebookArtifactService.validateArtifact`, resolves workspace root/notebook URI/target display name from the active notebook/session or Core's selected target, calls `recipe.preview(...)` and shows a bounded confirmation message with exact file, relative path, origin, recipe/version, target notebook, interpreter, expected dependencies, warnings, cell count and bounded code/Markdown text. Actions are `Insert Below Selected Cell`, `New Jupyter Notebook` and `Cancel` (restricted when `destination` is given). Cancel is side-effect free.
- On confirmation the artifact is re-validated and fingerprinted fresh, `recipe.revalidate(artifact, preview)` is called when present, and for insertion the current active notebook model/anchor is compared against the preview snapshot (document key/model id, revision, selected cell handle/id/source version and insertion index). Any artifact, recipe, document or anchor change returns a stale outcome and requires a new preview. Read-only notebooks are refused.
- Insertion converts cells to Theia `CellData` (`CellKind.Markup`/`Code`, language `markdown`/`python`, `outputs: []`, `metadata: {}`) and calls `model.applyEdits(edits, true)` once with a `CellEditType.Replace` edit (`count: 0`) plus one `CellEditType.DocumentMetadata` edit when sanitized provenance is non-empty. Existing metadata and other `nuke-notebook` namespace fields are preserved; provenance is sanitized by `sanitizeOptionalProvenance` (no machine paths, secrets or credentials, bounded nodes) and stored under `metadata["nuke-notebook"].provenance` with `schemaVersion`, `recipeId`, `recipeVersion`, `title`, `origin`, `artifactKind`, `artifactPath` (relative), `capturedAt`, optional `targetDisplayName`, `dependencies` and `recipeProvenance`. The Theia `vscode.ipynb` serializer keeps the raw ipynb wrapper (`{ cells, metadata, nbformat, nbformat_minor }`) in `NotebookData.metadata`, so `buildAnalysisDocumentMetadata`/`stripOptionalProvenance` merge into the inner `metadata` object when that wrapper is present (and still work for bare metadata objects); otherwise the serializer discards the namespace on save. The model is marked dirty. Nothing is executed, installed or launched.
- Theia `NotebookModel.applyEdits` ignores `computeUndoRedo` for `CellEditType.DocumentMetadata`: the inserted cell Replace is undoable as one edit, while the optional provenance metadata update is outside that undo snapshot. `stripOptionalProvenance(metadata)` removes only that provenance payload while preserving other metadata; `stripOptionalNukeMetadata` remains the document-level stripper.
- `New Jupyter Notebook` creates an untitled standard nbformat 4.5 notebook through `NotebookCreationService` with no initial blank cell, inserts the recipe cells/provenance at index 0 in the prepare step, marks the model dirty and opens the stock editor. It never writes a workspace file; the user saves explicitly through the normal Save As flow. Creation failure reports a bounded error without modifying the active notebook or authorizing the artifact.
- On successful insertion/creation, an `openArtifactCommandId` from the trusted recipe preview is added to the artifact allowlist and registered with `NotebookArtifactService.registerArtifactAction` using `invokeArgs: [canonicalFileUri]` and the fresh fingerprint. The result message offers `Open in Visualizer`; choosing it calls `openAuthorizedArtifact`, which uses the verified single-use routing. It is never called automatically and cannot be triggered from notebook metadata or output text.
- Domain extensions contribute recipes through Core's `NukeAnalysisRecipeContribution` and `NukeAnalysisRecipeRegistry`. A recipe provides `id`, `version`, `label`, `ownerExtension`, `canHandle`, `preview` and optional `revalidate`/`openArtifactCommandId`; its preview must return the validated shape above. Domain commands can call `nuke.notebook.insertAnalysis` with explicit `{ recipeId, artifact }`.

## DI bindings for the coordinator

Required new bindings in `src/browser/nuke-notebook-frontend-module.ts` (existing Theia/Core bindings supply all constructor/injected dependencies):

```ts
import { CommandContribution } from '@theia/core/lib/common/command';
import { bindViewContribution, WidgetFactory } from '@theia/core/lib/browser';
import { NotebookResultsService } from './results/notebook-results-service';
import { NotebookArtifactService } from './results/notebook-artifact-service';
import { NotebookResultsClipboard, NotebookResultsCommandContribution } from './results/notebook-results-commands';
import { NotebookResultsViewContribution, NotebookResultsWidget } from './results/notebook-results-widget';
import { NotebookAnalysisService } from './analysis/notebook-analysis-service';
import { NotebookAnalysisCommandContribution } from './analysis/notebook-analysis-commands';
import { NotebookCreationService } from './ux/notebook-creation-service';

bind(NotebookCreationService).toSelf().inSingletonScope();
bind(NotebookResultsService).toSelf().inSingletonScope();
bind(NotebookArtifactService).toSelf().inSingletonScope();
bind(NotebookResultsClipboard).toSelf().inSingletonScope();

bind(NotebookResultsCommandContribution).toSelf().inSingletonScope();
bind(CommandContribution).toService(NotebookResultsCommandContribution);

bind(NotebookResultsWidget).toSelf();
bind(WidgetFactory)
  .toDynamicValue((ctx) => ({
    id: NotebookResultsWidget.ID,
    createWidget: () => ctx.container.get(NotebookResultsWidget)
  }))
  .inSingletonScope();
// Optional: exposes AbstractViewContribution openView()/toggleView(); it registers no duplicate command ids.
bindViewContribution(bind, NotebookResultsViewContribution);

bind(NotebookAnalysisService).toSelf().inSingletonScope();
bind(NotebookAnalysisCommandContribution).toSelf().inSingletonScope();
bind(CommandContribution).toService(NotebookAnalysisCommandContribution);
```

`NotebookArtifactService` constructor-injects `FileService`, `WorkspaceService` and `CommandRegistry`. `NotebookAnalysisService` property-injects `NukeAnalysisRecipeRegistry`, `NotebookService`, `NotebookCreationService`, `WorkspaceService`, `QuickPickService`, `MessageService`, optional `NukeCoreService`, optional `NotebookSessionService`, `NotebookArtifactService`, `ApplicationShell` and `FileDialogService`. `NotebookResultsWidget` injects `NotebookResultsService`, `ApplicationShell`, `WorkspaceTrustService`, `FileDialogService`, `FileService`, `MessageService` and optional `NotebookSessionService`. `NotebookResultsCommandContribution` injects `NotebookResultsService`, `ApplicationShell`, `WidgetManager`, `QuickPickService`, `MessageService`, `WorkspaceTrustService`, `NotebookArtifactService` and optional `NotebookSessionService`/`NotebookResultsClipboard`.

`NotebookResultsViewContribution` overrides `registerCommands`/`registerMenus` as no-ops because `TOGGLE_RESULTS` is registered by `NotebookResultsCommandContribution`; do not bind a second toggle command id. If the coordinator does not need `AbstractViewContribution`, the WidgetFactory and command contribution bindings alone are sufficient.

## Known gaps

- Pin/comparison state is in-memory only; users explicitly export CSV/JSON. No automatic persistence.
- Plotly uncertainty/error-bar fields are not part of the passive parsed chart model; none are rendered or invented. Unsupported trace fields fail closed in `parsePlotlyJson`.
- Charts draw bounded samples (600 per trace, 2,000 total, 48×48 heatmap grid) and label sampling/shortening; tables search/sort the 200-row preview only and state that scope.
- No unit conversion, rebinning, interpolation, nearest-index matching or statistical-significance claims exist in comparisons. Relative differences mask zero/non-finite baselines with reasons.
- Theia's notebook model metadata edit is outside Undo; provenance metadata remains removable with `stripOptionalProvenance`/`stripOptionalNukeMetadata`.
- Browser `FileService` has no realpath call, so all symlink segments are rejected rather than resolved; a host `realpath` hook can be supplied through the service options for additional containment checks.
- The no-argument analysis picker cannot discover arbitrary artifact kinds from the neutral protocol; domain commands should pass explicit `{ recipeId, artifact }` args.

## Verification

```bash
npx vitest run extensions/nuke-notebook/src/browser/results extensions/nuke-notebook/src/browser/analysis
npx tsc -p extensions/nuke-notebook/tsconfig.json --noEmit
```
