# Nuke Notebook

## Purpose

Native scientific notebooks on the existing `jupyter-notebook` view type: standard `.ipynb` files, target-aware local Python execution, safe passive output, session UX, scientific results workflows and domain handoffs.

## Ownership

All files under `extensions/nuke-notebook/` except generated artifacts (`lib/`, `node_modules/`, `*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- Keep `vscode.ipynb` as the only `jupyter-notebook` serializer; never register a duplicate view type or proprietary format. New, open, save and templates use standard nbformat 4 `.ipynb`.
- New notebook creation opens an untitled model through the built-in notebook provider and never writes a destination file; keep one visible creation command, with `ipynb.newUntitledIpynb` as a hidden alias when nuke-notebook is present. See `docs/dev/notebook-ux.md`.
- Save As normalizes `.ipynb` paths, binds overwrite consent (including in-app Electron consent) to a
  backend identity/content token read before prompting, publishes only through staged
  `createFileExclusive`/`replaceFileConditional` no-replace operations, restores symlinks without
  replacement, and retains budgeted discoverable recovery copies for conflicts/late open-handle writes;
  keep changed or closed sources instead of reverting them. See `docs/dev/files-and-trust.md#save-as`.
- Frontend addresses Python by opaque target id + revision from Core; sessions use connection-scoped ownership derived by the backend, opaque session IDs and a monotonic generation. Never submit or persist executable paths, command lines or session IDs in notebooks.
- `src/common/nuke-notebook-protocol.ts` owns wire DTOs, limits, event schema version and the bounded error vocabulary; unknown schema versions and stale generations fail closed.
- `python/notebook_helper.py` is launched with the target interpreter in isolated mode (`-I`) and speaks 4-byte big-endian length-prefixed UTF-8 JSON frames on stdin/stdout only; kernel stdio must never corrupt frames. Use `jupyter_client` with an in-memory kernelspec; no global kernelspec or server.
- Backend checks workspace trust and session/document ownership; execution is explicit. Runtime files live in a private per-session directory with restrictive permissions and are removed on shutdown, crash and disconnect. No broad process-name kills.
- Output rendering is passive and bounded: plain text, traceback, safe images and JSON first; unknown MIME stays preserved and inert. Never execute HTML/JavaScript, command links or arbitrary saved-output paths.
- Rich results keep a canonical persisted MIME bundle separate from display projections; pins and comparisons are in-memory and never dirty the notebook. Provider/MIME selection is host-owned policy.
- Requirements live in `src/common/packages.json` and mirror `extensions/nuke-core/src/common/package-registry.json` and `applications/docker/environment.yml`.
- The `NotebookEnvironmentDeletionParticipant` registers with Core's `NukeEnvironmentDeletionRegistry` to report active notebook sessions using an environment before Core deletes it; matching uses target display name/path and never exposes executable launch records or stops sessions itself.
- Native execution UI activates for the default `native` and `native-with-python` profiles; `legacy`/`bridge` keep the existing
  Jupyter plugin route and `minimal` prunes optional native tools. Kernel registration waits for positive backend readiness
  (`ready` and native execution enabled) and fails closed otherwise. See `docs/dev/native-controller.md` and `docs/dev/runtime.md`.
- `nuke.notebook.interface` (unset/`workbench` default, explicit `classic` opt-out) is read when a notebook editor is
  created and captured per editor; never recreate or migrate an open model on preference change. Invalid/unreadable values,
  preference-read failures and Workbench shell/toolbar render failures fall back safely to Classic for that editor.
  Workbench binds an editor-local layout/context in the standard child container, keeps the stock
  widget/model/serializer/Monaco/viewport mounted in an editor-local header/outline/viewport/inspector grid, preserves
  stock/contributed actions, uses scoped theme-token CSS, real accessible buttons, shared `Tooltip` and local-only layout
  preferences. See `docs/dev/notebook-ux.md#workbench-interface`.
- Plugin profile staging and verification tools must refuse overlapping source/destination trees, symlinked or unmarked
  non-empty outputs, symlinked plugin directories at any depth and plugins outside the pinned extension-pack inventory
  instead of deleting or copying them.
  Standard `yarn download:plugins` resolves the default native built-ins only (built-in `.ipynb` serializer, notebook
  renderers and Python grammar kept; no Microsoft providers), downloads into an isolated verified directory, and only
  replaces `plugins/` after complete selected-inventory checks (required plugins, entrypoints, pins, allowed inventory,
  symlink refusal); cleanup only omits/prunes confirmed build-owned pinned providers while preserving unrelated entries,
  and symlinked plugin roots are refused. Compatibility providers come from the pinned manifest
  (`scripts/compatibility-plugins.json`) through explicit profile downloads such as
  `NUKE_PLUGIN_PROFILE=legacy yarn download:plugins` (or `--profile legacy`) for the explicit compatibility route and
  rollback builds, and every retained provider must match its exact pinned version/complete closure across download,
  staging, launch and packaged runtime; launches stage isolated per-launch trees so active IDEs survive later downloads,
  `native` is the default runtime profile, `legacy` remains explicit compatibility, reject unknown profiles, and
  validate profile/extension-set parity at launch and packaging.
- Profile and compatibility docs live in `docs/user/compatibility.md` and `docs/dev/profiles.md`; keep their profile
  matrix, download manifest, launch validation, personal plugin conflicts and unsupported-workflow boundaries in sync.
- `@theia/notebook` and `@theia/plugin-ext` lifecycle, dirty-discard, cell-list performance, output-webview and cell-document disposal fixes
  are carried by `patches/@theia+notebook+1.78.0.patch` and `patches/@theia+plugin-ext+1.78.0.patch` (applied by
  `postinstall` via `patch-package`); keep `src/**`/`lib/**` changes consistent with shipped-lib regression tests and
  rebase both patches on Theia upgrades.
- Workbench cell/code renderer replacement keeps stock menu visibility/args/contributions and real accessible buttons, uses
  one grouped undoable edit per cell operation, scopes CSS to Workbench containers only, and renders unified code/output
  cards host-side from passive results projections (the shared output webview is hidden only in Workbench; Classic is
  untouched). Cell action groups dock in the card rail without covering code and collapse to the persistent actions menu
  at narrow card widths; code wrapping is an optional locally remembered view toggle (Cell menu **Wrap Code**) that
  restores editor options without mutating notebooks; duplicate clears outputs/execution state, lossy conversions fail
  closed, and inline Plot/Table/Pin honors trust/limits with inert Show in Results fallback.
- Workbench charts stay local SVG with hover value readouts, linear/log-clamped zoom/pan/reset controls, bounded ticks
  for zoomed log ranges, unclipped numeric grouped bars and explicit PNG image export carrying the visible title and
  series legend (no server/plotting runtime); shared chart behavior and pure helpers live under `results/`. Notebook
  provenance inputs may offer verified **Open in Visualizer** only inside the workspace root containing that notebook
  and only through `NotebookArtifactService` single-use authorizations with fresh workspace fingerprints; unsaved/
  outside-workspace notebooks, missing/changed/unsupported destinations and other-root lookalikes fail closed.
- Workbench outline/inspector panes are editor-local: the outline reuses existing heading/section models and never executes
  on navigation, keeps scroll-spy in-view rows distinct from selected-section Run Section targets (markers + footer note),
  hides/refuses Run Section when native execution is unavailable (Classic outline too), shows only reviewed
  provenance-declared inputs, and the inspector shows genuine session/result facts and shares the in-memory pin
  store/comparison with Results. Show Output in Results and comparison routes revalidate current output identity before focusing.
- Declared numeric parameters live in `common/notebook-parameters.ts` as optional versioned metadata; validate exact schema,
  unique non-keyword Python name/stable cell id, one simple finite numeric literal (reject reserved names and unsafe integer
  precision), source digest, safe min<max/step>0/current range, integer-target bounds/step/drafts, step-grid alignment,
  reachable keyboard/End bounds and preserve float literal type on edits. Draft controls initialize/reset from and preview
  the exact source literal, and apply one undoable source edit without executing; never scan plain notebooks or store
  mutable values. See `docs/dev/notebook-ux.md`.
- Kernel variables are an explicit fixed request only on trusted live idle sessions (never on tab open). Disclose the empty
  silent non-history execute request and possible kernel execute hooks; read only bounded names/coarse types without
  repr/attributes, skip unsupported names with truncation, enforce 64 KiB before parsing, and invalidate in-memory snapshots
  on any run/edit/session/target/trust/transport change. See `docs/dev/runtime.md`, `docs/dev/notebook-ux.md`.
- Workbench runtime status derives only established state (suggested kernel never connected), sanitizes saved error
  summaries, keeps stale warnings view-scoped without mutating notebooks, dedupes announcements, hides healthy
  startup/idle strips already represented in the selector, and ignores delayed events after model/session/target
  replacement. Profile-disabled readiness shows neutral onboarding; missing helper (`helper-unavailable`) and failed
  or malformed probes (`error`) warn with Retry, while failed cells/sessions take precedence over neutral onboarding.
  Compatibility kernels keep failed-cell summaries and Jump to Failure visible while hiding native lifecycle actions.
  Saved error MIME outputs count as failed for navigation; pin notifications use friendly title/cell descriptions without
  MIME identifiers. Helper/transport failure recovery restart starts a fresh session on the same target without replaying cells.

## Work Guidance

- Follow `extensions/AGENTS.md` for layout, DI, CSS and license headers.
- Coordinator owns `nuke-notebook-frontend-module.ts`, `nuke-notebook-backend-module.ts`, manifests, app registration, CI, changelog and docs indexes.
- Prefer existing Theia notebook services (`NotebookService`, `NotebookKernelService`, `NotebookExecutionStateService`, `NotebookRendererRegistry`) over custom editors or duplicate controllers.
- Domain handoffs use the neutral `NukeAnalysisRecipeRegistry` from Core; recipes are reviewed templates, insert as one undoable edit and never execute code.

## Verification

```bash
npx lerna run build --scope nuke-notebook
npx vitest run extensions/nuke-notebook
yarn test:python
yarn lint
```

## Child NAD Index

- None
