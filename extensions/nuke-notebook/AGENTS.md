# Nuke Notebook

## Purpose

Native scientific notebooks on the existing `jupyter-notebook` view type: standard `.ipynb` files, target-aware local Python execution, safe passive output, session UX, scientific results workflows and domain handoffs.

## Ownership

All files under `extensions/nuke-notebook/` except generated artifacts (`lib/`, `node_modules/`, `*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- Keep `vscode.ipynb` as the only `jupyter-notebook` serializer; never register a duplicate view type or proprietary format. New, open, save and templates use standard nbformat 4 `.ipynb`.
- New notebook creation opens an untitled model through the built-in notebook provider and never writes a destination file; keep one visible creation command, with `ipynb.newUntitledIpynb` as a hidden alias when nuke-notebook is present. See `docs/dev/notebook-ux.md`.
- Workbench and Classic use the declared Python language for new code cells when the first code cell is absent or Plain Text.
  Existing Plain Text cells require an explicit language change. See `docs/dev/notebook-ux.md`.
- Save As normalizes `.ipynb` paths, binds overwrite consent (including in-app Electron consent) to a
  backend identity/content token read before prompting, publishes only through staged
  `createFileExclusive`/`replaceFileConditional` no-replace operations, restores symlinks without
  replacement, and retains budgeted discoverable recovery copies for conflicts/late open-handle writes;
  keep changed or closed sources instead of reverting them. See `docs/dev/files-and-trust.md#save-as`.
- Frontend addresses Python by opaque target id + revision from Core; sessions use connection-scoped ownership derived by the backend, opaque session IDs and a monotonic generation. Never submit or persist executable paths, command lines or session IDs in notebooks.
- `src/common/nuke-notebook-protocol.ts` owns wire DTOs, limits, event schema version and the bounded error vocabulary; unknown schema versions and stale generations fail closed.
- `python/notebook_helper.py` is launched with the target interpreter in isolated mode (`-I`) and speaks 4-byte big-endian length-prefixed UTF-8 JSON frames on stdin/stdout only; kernel stdio must never corrupt frames. Use `jupyter_client` with an in-memory kernelspec; no global kernelspec or server.
- Keep `python/notebook_kernel.py` beside the helper. Register CadQuery display lazily and save bounded Plotly geometry and text only.
  Visualizer activation stays explicit and inline. See `docs/dev/results-and-analysis.md`.
- Keep viewer gestures local to the plot or mesh surface. Plotly Full view must keep the same canvas above the shell,
  resize with the viewport and release the overlay on exit. See `docs/dev/results-and-analysis.md`.
- Backend checks workspace trust and session/document ownership; execution is explicit. Runtime files live in a private per-session directory with restrictive permissions and are removed on shutdown, crash and disconnect. No broad process-name kills.
- Output rendering is passive and bounded: representation priority is order-independent (validated specialized projection, PNG, JPEG, allowed semantic JSON/Markdown/text, inert placeholder); unknown MIME stays preserved and inert. Never execute HTML/JavaScript, command links, arbitrary saved-output paths or network-loaded renderers. Plotly.js is a lazy local dependency; 3D/frames require explicit activation and saved fallback; GIF/WebP and inline mesh data use closed bounded validators; passive saved widgets never contact a kernel and opt-in live controls validate owner/session/document/generation/trust with helper single-router comm handling and rate limits.
- Rich results keep a canonical persisted MIME bundle separate from display projections; pins and comparisons are in-memory and never dirty the notebook. Provider/MIME selection is host-owned policy. The simple heatmap SVG path rejects hidden traces, nonuniform/duplicate coordinates, ambiguous string coordinates without explicit category axes, misleading axis orientations, custom colorscales and missing cells; animation export/full view waits for decoded frame draw and decode failures use drawn-state labels; live widget callbacks keep competing actions and variable inspection busy until matching kernel idle and placement requires current output identity.
- Decode error MIME and strip terminal styling from errors and streams in passive projections. Inline **Copy output** copies
  only the visible preview. Preserve plain-text alternatives when filtering active MIME. See `docs/dev/results-and-analysis.md`.
- Markdown images share one resolver in read and live-preview modes; neutralize destinations before DOM, bind attachments to the current cell only, read workspace-relative files only when trusted and inside the notebook's own root with bounded no-symlink reads, and insert source plus embedded attachment in one grouped undoable Replace edit. See `docs/dev/files-and-trust.md#markdown-image-trust-and-editing`.
- Structured tables use `application/vnd.dataresource+json` with stable column IDs, explicit precision-limited columns, preview-scope disclosures and scoped CSV exports; default Pandas text/HTML is never parsed into a grid. `Inspect as table` projects validated live variable snapshots with capture/stale metadata.
- Requirements live in `src/common/packages.json` and mirror `extensions/nuke-core/src/common/package-registry.json` and `applications/docker/environment.yml`.
- The `NotebookEnvironmentDeletionParticipant` registers with Core's `NukeEnvironmentDeletionRegistry` to report active notebook sessions using an environment before Core deletes it; matching uses target display name/path and never exposes executable launch records or stops sessions itself.
- Native notebook execution is the only runtime route: there are no plugin profiles and no compatibility fallback route.
  Kernel registration waits for positive backend readiness (`ready: true`) and fails closed while pending, helper-unavailable
  or error. See `docs/dev/native-controller.md` and `docs/dev/runtime.md`.
- `nuke.notebook.interface` (unset/`workbench` default, explicit `classic` opt-out) is read when a notebook editor is
  created and captured per editor; never recreate or migrate an open model on preference change. Invalid/unreadable values,
  preference-read failures and Workbench shell/toolbar render failures fall back safely to Classic for that editor.
  Workbench binds an editor-local layout/context in the standard child container, keeps the stock
  model/serializer/Monaco/viewport mounted in an editor-local header/outline/viewport/inspector grid, preserves
  stock/contributed actions, uses scoped theme-token CSS, real accessible buttons, shared `Tooltip` and local-only layout
  preferences. See `docs/dev/notebook-ux.md#workbench-interface`.
- Workbench uses native document scrolling and shared hints for editor controls. Markdown editing keeps the cell's Monaco
  model and undo history with an inert, removable preview. Classic retains Theia's UI. See `docs/dev/notebook-ux.md`.
- Render Markdown equations locally in both Workbench views using bounded, untrusted KaTeX. Preserve literal Markdown
  in the model and keep code outputs separate. See `docs/dev/notebook-ux.md`.
- Plugin inventory staging and verification tools must refuse overlapping source/destination trees, symlinked or unmarked
  non-empty outputs, symlinked plugin directories at any depth and plugins outside the pinned extension-pack inventory
  instead of deleting or copying them.
  Standard `yarn download:plugins` resolves the built-in `.ipynb` serializer, notebook renderers and Python grammar only
  (no retired `ms-python.`/`ms-toolsai.` providers), downloads into an isolated verified directory, and only replaces
  `plugins/` after complete inventory checks (required plugins, entrypoints, allowed inventory, dependencies, symlink
  refusal); unrelated entries such as private projects are preserved and symlinked plugin roots are refused. Launches
  stage isolated per-launch trees so active IDEs survive later downloads; there are no plugin profiles or compatibility
  provider downloads.
- `@theia/notebook` and `@theia/plugin-ext` lifecycle, dirty-discard, cell-list performance, output-webview and cell-document disposal fixes
  are carried by `patches/@theia+notebook+1.78.0.patch` and `patches/@theia+plugin-ext+1.78.0.patch` (applied by
  `postinstall` via `patch-package`); keep `src/**`/`lib/**` changes consistent with shipped-lib regression tests and
  rebase both patches on Theia upgrades.
- Workbench cell/code renderer replacement keeps stock menu visibility/args/contributions and real accessible buttons, uses
  one grouped undoable edit per cell operation, scopes CSS to Workbench containers only, and renders unified code/output
  cards host-side from passive results projections (the shared output webview is hidden only in Workbench; Classic is
  untouched). Keep local menus within the visible editor bounds when docks or split editors change its width.
  Cell action groups dock in the card rail without covering code and collapse to the persistent actions menu
  at narrow card widths; code wrapping is an optional locally remembered view toggle (Cell menu **Wrap Code**) that
  restores editor options without mutating notebooks; duplicate clears outputs/execution state, lossy conversions fail
  closed, and inline Plot/Table/Pin honors trust/limits with inert Show in Results fallback.
- Workbench charts stay local SVG with hover value readouts, linear/log-clamped zoom/pan/reset controls, bounded ticks
  for zoomed log ranges, unclipped numeric grouped bars, mark-scoped paint (lines unfilled; bars/markers own series
  fill; padded marker clip) and explicit PNG export carrying the visible/applied-pair title (wrapped, not truncated)
  and series legend (no server/plotting runtime); shared helpers live under `results/`. Notebook
  provenance inputs may offer verified **Open in Visualizer** only inside the workspace root containing that notebook
  and only through `NotebookArtifactService` single-use authorizations with fresh workspace fingerprints; unsaved/
  outside-workspace notebooks, missing/changed/unsupported destinations and other-root lookalikes fail closed.
- Workbench outline/inspector panes are editor-local: the outline reuses existing heading/section models and never executes
  on navigation, keeps scroll-spy in-view rows distinct from selected-section Run Section targets (markers + footer note),
  hides/refuses Run Section when native execution is unavailable (Classic outline too), shows only reviewed
  provenance-declared inputs, and the inspector shows genuine session/result facts and shares the in-memory pin
  store/comparison with Results. Results, Show Output in Results and comparison routes follow the selected main
  notebook, refresh live listings and require a unique strict identity match (cell/run/revision/payload presence);
  stale refusals keep prior state and pickers show human labels with MIME only in details.
  Comparison views freeze the applied pair, announce picker/mapping divergence until reapplied/reverted, and keep
  the applied pair in exported PNGs; narrow aligned tables lead with x + selected metric and expand explicitly.
  The Pinned header uses the selected snapshot’s safe source label, including after detach; pin cards/pickers use
  captured user-facing `sourceCellLabel` + run context and never expose internal cell handles as cell numbers.
- Reference comparison is an independent Compare mode beside ordinary Outputs, with a dedicated **Compare Reference Data** command for CSV-only work without an open notebook; the mode switch sits before the two-output guard and ordinary Toggle/Pin/Compare behavior is unchanged. Strict CSV limits (1 MiB, 200 rows, 32 headers, 256-char fields, 32 optional leading comments), trimmed NFC headers, whole-token binary64 parsing (no unsafe integers), exact point/bin grids with sampling compatibility, explicit per-side metadata (including required spectral/non-spectral declaration and only absolute-standard uncertainty type), supplied source uncertainty on the reference overlay only, signed residual/relative/ratio masks, C/E only for experiment references, descriptive-only wording, adaptive/offset chart ticks and precision-aware ratio span, frozen applied snapshots with `Selection changed. Compare reference to update.`/Revert and formula-safe aligned CSV/PNG exports. Pure modules live under `results/reference/`; Reference requires trusted workspace, in-memory state only, no kernel/notebook mutations or paths. See `docs/dev/results-and-analysis.md`.
- Declared parameters live in `common/notebook-parameters.ts` as optional schema 1/2 metadata; validate exact schemas,
  unique non-keyword names/stable cell ids, source digests and one simple literal assignment (number, quoted choice or
  True/False), preserving integer/float types, step grids, values and options. Controls group by optional label, render
  numeric/log sliders, dropdowns and checkboxes, preview literal-only undoable edits without running, and make Run Section
  and bounded sweeps explicit actions. Sweep ownership is persistent per-editor context state: require the parameter
  assignment to be the first executable cell in its section, re-resolve live parameter and section handles after every edit,
  snapshot ordered cell identities/sources plus monotonic document/cell revisions via one detached batch source-version
  read per capture/check (≤3 syncs total), and stop with no new pins on any mid-run notebook source edit (including another
  section or edit-then-restore)/moves/insertions/removals, stale notices or failed/skipped/cancelled outcomes while
  preserving prior results and progress/cancellation across tab switches and inspector close. Show sweep progress
  (`Sweep N of M · …`) and keyboard-reachable Stop after current run in the runtime strip beside kernel Interrupt,
  announce pending stop, label retained rows Previous sweep after config edits, keep compact controls/validation/
  actions together, and state the notebook-wide edit/undo help copy. Never scan plain notebooks or store mutable
  values. See `docs/dev/notebook-ux.md`.
- The stock notebook Select Kernel command is owned by `NotebookKernelCommandOwner` and routed to the unified native
  environment picker; keep readiness, missing packages, location and Workspace/Other sections honest without starting kernels
  on picker open. Lists update from live environment/session/readiness events without duplicate rows. See `docs/dev/notebook-ux.md`.
- Match kernel id and target revision before binding a picker choice. Keep environment setup errors out of cell outputs.
  Review install commands in `NukeDialog`, recheck the target before launch and require reselection after revision changes.
  See `docs/dev/notebook-ux.md`.
- Notebook cells use Nuke Python's editor intelligence provider for completion, hover and signature help over a synthetic
  source of prior Python cells plus the notebook's selected/suggested native kernel target; never send notebook cells to
  Core's file target or a notebook-incapable language server. See `extensions/nuke-python/AGENTS.md`.
- Interactive `input()` uses `allow_stdin=True` with validated `inputRequest`/`inputReply` frames and a QuickInput prompt;
  validate UTF-8 ≤64 KiB before submission and retain/reopen the prompt for correction or cancellation. Cancel interrupts
  the blocked kernel read directly without sending an empty reply; stale prompts/replies are dropped and helper protocol
  stdin stays separate from kernel stdio. See `docs/dev/runtime.md`.
- Cell tags live only in standard `metadata.tags`; Workbench edits them through the Cell menu, displays bounded tags on code
  cards and filters the outline. Display caps stay separate from stored metadata: preserve existing tags (including beyond
  caps), reject unsupported edits explicitly and never rewrite unknown tags or proprietary metadata. See `docs/dev/notebook-ux.md`.
- Unsupported non-Python language and saved widget guidance is passive detection only: preserve saved outputs/metadata and
  offer **Open in JupyterLab** for saved `file:` notebooks through the explicit external terminal command. Never execute
  non-Python cells or rewrite output MIME bundles. See `docs/dev/notebook-ux.md`.
- Kernel variables are an explicit fixed request only on trusted live idle sessions (never on tab open). Disclose the empty
  silent non-history execute request and possible kernel execute hooks; use identity-based type checks, return bounded
  names/coarse types/safe previews, and bound explicit scalar/array/primitive-only table previews preserving float precision,
  integer column labels and supplementary-Unicode names without arbitrary object evaluation/user hooks/methods. Unsupported
  and custom types use passive `object` labels (never metaclass name/attribute hooks or DataFrame attrs copies); pandas
  previews read bounded per-column/value slices before conversion so large datasets stay bounded; captured builtins (`b.*`)
  resist notebook namespace shadowing; unsafe integer arrays/Series decline numeric preview; scalar/table-text truncation
  flags propagate and display clearly; content length limits count Unicode code points on both runtimes. Skip unsupported
  names with truncation, enforce byte limits before parsing and invalidate in-memory snapshots on any
  run/edit/session/target/trust/transport change. See `docs/dev/runtime.md`, `docs/dev/notebook-ux.md`.
- Workbench runtime status derives only established state (suggested kernel never connected), sanitizes saved error
  summaries, keeps stale warnings view-scoped without mutating notebooks, dedupes announcements, hides healthy
  startup/idle strips already represented in the selector, and ignores delayed events after model/session/target
  replacement. Missing helper (`helper-unavailable`) and failed or malformed probes (`error`) warn with Retry, while
  failed cells and session errors take precedence over the hidden no-target state. Saved error MIME outputs count as
  failed for navigation; pin notifications use friendly title/cell descriptions without MIME identifiers.
  Helper/transport failure recovery restart starts a fresh session on the same target without replaying cells.

## Work Guidance

- Follow `extensions/AGENTS.md` for layout, DI, CSS and license headers.
- Coordinator owns `nuke-notebook-frontend-module.ts`, `nuke-notebook-backend-module.ts`, manifests, app registration, CI, changelog and docs indexes.
- Prefer existing Theia notebook services (`NotebookService`, `NotebookKernelService`, `NotebookExecutionStateService`, `NotebookRendererRegistry`) over custom editors or duplicate controllers.
- Domain handoffs use the neutral `NukeAnalysisRecipeRegistry` from Core; recipes are reviewed templates, insert as one undoable edit and never execute code.
  Generic Insert Analysis delegates file selection to the recipe's optional `resolveArtifact` (legacy recipes keep exact-id compatibility), validates the descriptor path/kind,
  rechecks registration/fingerprint/revalidation/anchor/target, resolves the target per destination, and previews a new destination when generated paths would differ.
- Analysis confirmation uses the bounded accessible `NukeDialog` review flow (relative path/root label, workspace-root-qualified nested target labels, warnings,
  capped generated cells, fixed header/footer, single settlement, focus return and stale refusal of changed target identity/revision/confirmation);
  generic notifications are reserved for short statuses. See `docs/dev/results-and-analysis.md`.
- Nuke Tools contributes the `Notebook` section with stable item ids and registry-gated Insert Analysis; contextual shortcuts follow selected main-area notebook widget ids.
  Commands and analysis resolve `ApplicationShell.getCurrentWidget('main')`, never stale focused-editor caches. See `docs/dev/notebook-ux.md` and `docs/dev/results-and-analysis.md`.

## Verification

```bash
npx lerna run build --scope nuke-notebook
npx vitest run extensions/nuke-notebook
yarn test:python
yarn lint
```

## Child NAD Index

- None
