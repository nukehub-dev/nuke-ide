# Opt-in notebook E2E

`tests/ui/notebook-native.spec.ts`, `tests/ui/notebook-native-two-targets.spec.ts`, `tests/ui/notebook-creation-safety.spec.ts`, `tests/ui/notebook-dirty-discard-reopen.spec.ts`, `tests/ui/notebook-save-as-safety.spec.ts`, `tests/ui/notebook-scientific-workflow.spec.ts`, `tests/ui/notebook-python-tools.spec.ts`, `tests/ui/notebook-workbench.spec.ts`, `tests/ui/notebook-workbench-design.spec.ts`, `tests/ui/notebook-workbench-e2e.spec.ts`, `tests/ui/notebook-minimal-bundle.spec.ts`, `tests/ui/notebook-tools-discovery.spec.ts`, `tests/ui/notebook-reference-comparison.spec.ts`, `tests/ui/notebook-reference-expansion.spec.ts` and `tests/ui/notebook-jupyterlab-interop.spec.ts` are opt-in real-browser harnesses for native notebook execution, creation safety, Save As concurrency safety, scientific workflow, Python tools, workbench interface, Nuke Tools discovery, minimal-bundle and JupyterLab interoperability evidence. Each launches its own disposable browser backend (or JupyterLab server) with a staged built-in plugin directory; they are not part of `yarn test:ui`, and `playwright.config.ts` is unchanged.

## Run

```bash
NUKE_NOTEBOOK_E2E=1 npx playwright test -c playwright.notebook.config.ts
```

Save As concurrency safety (the async-output case uses the notebook Python target from `NUKE_NOTEBOOK_TEST_PYTHON`; the other cases need only the built bundle and plugins):

```bash
NUKE_NOTEBOOK_TEST_PYTHON=/path/to/python \
  NUKE_NOTEBOOK_E2E=1 npx playwright test -c playwright.notebook.config.ts \
  tests/ui/notebook-save-as-safety.spec.ts
```

Two-target and fault-path evidence against an existing copyable venv:

```bash
NUKE_NOTEBOOK_TEST_PYTHON=/path/to/python \
  NUKE_NOTEBOOK_E2E=1 npx playwright test -c playwright.notebook.config.ts \
  tests/ui/notebook-native.spec.ts tests/ui/notebook-native-two-targets.spec.ts
```

Workbench interface evidence (default Workbench with unset preference, explicit Classic opt-out, invalid-value fallback, live preference changes without open-DOM recreation, command forwarding, responsive tiers, dark/light, 200% zoom approximation, two editors, immediate untitled kernel run, Markdown equations and editing, installer review):

```bash
NUKE_NOTEBOOK_TEST_PYTHON=/path/to/python \
  NUKE_NOTEBOOK_E2E=1 npx playwright test -c playwright.notebook.config.ts \
  tests/ui/notebook-workbench.spec.ts
```

Python tools evidence:

```bash
NUKE_NOTEBOOK_TEST_PYTHON=/path/to/python \
  NUKE_NOTEBOOK_E2E=1 npx playwright test -c playwright.notebook.config.ts \
  tests/ui/notebook-python-tools.spec.ts
```

Nuke Tools discovery and contextual-shortcut evidence:

```bash
NUKE_NOTEBOOK_TEST_PYTHON=/path/to/python \
  NUKE_NOTEBOOK_E2E=1 npx playwright test -c playwright.notebook.config.ts \
  tests/ui/notebook-tools-discovery.spec.ts
```

Reference comparison and portable-session evidence (scales, supplied uncertainty, multi-calculation groups and local save/open snapshots):

```bash
NUKE_NOTEBOOK_TEST_PYTHON=/path/to/python \
  NUKE_NOTEBOOK_E2E=1 npx playwright test -c playwright.notebook.config.ts \
  tests/ui/notebook-reference-comparison.spec.ts tests/ui/notebook-reference-expansion.spec.ts
```

Scientific workflow evidence needs a Python target with the notebook runtime packages plus `openmc`, `h5py` and `numpy`:

```bash
NUKE_NOTEBOOK_TEST_PYTHON=/path/to/openmc-notebook-python \
  NUKE_NOTEBOOK_E2E=1 npx playwright test -c playwright.notebook.config.ts \
  tests/ui/notebook-scientific-workflow.spec.ts
```

Two-way JupyterLab interoperability (the JupyterLab Python env needs `jupyterlab`, `jupyter_server`, `nbclient`, `ipykernel`, `nbformat`, `nbformat`/`jupyter_client` and `pytest` for the headless test):

```bash
NUKE_NOTEBOOK_TEST_PYTHON=/path/to/python \
  NUKE_JUPYTERLAB_PYTHON=/path/to/jupyterlab-python \
  NUKE_NOTEBOOK_E2E=1 npx playwright test -c playwright.notebook.config.ts \
  tests/ui/notebook-jupyterlab-*.spec.ts
```

The separate config (`playwright.notebook.config.ts`) has no `webServer`, uses `workers: 1`, matches `tests/ui/notebook-*.spec.ts`, and writes artifacts under its configured notebook output directory. Notebook specs skip unless `NUKE_NOTEBOOK_E2E=1`. The genuinely pruned minimal-bundle check separately requires building with `NUKE_EXTENSIONS=none` and opting in with `NUKE_MINIMAL_BUNDLE_E2E=1`:

```bash
NUKE_EXTENSIONS=none yarn build:browser
NUKE_MINIMAL_BUNDLE_E2E=1 npx playwright test -c playwright.notebook.config.ts \
  tests/ui/notebook-minimal-bundle.spec.ts
# restore the default bundle afterwards
yarn build:browser
```

## Prerequisites

- Built browser bundle containing `nuke-notebook`: run `yarn build:browser` (leave `NUKE_EXTENSIONS` unset or include `nuke-notebook`). The harness refuses to launch if `applications/browser/lib/extension-set.json` excludes it. The minimal-bundle spec explicitly launches with `requireNotebookExtension: false` and refuses to run unless the bundle was built with `NUKE_EXTENSIONS=none`.
- Downloaded Open VSX plugins at the repo `plugins/` directory (or a tree named by `NUKE_PLUGINS_DIR`): standard `yarn download:plugins` provides the pinned built-in inventory (`vscode.ipynb`, `vscode.python`, `vscode.builtin-notebook-renderers`, `pkief.material-icon-theme` and the pinned Theia built-in pack closure). Tests never download plugins. The plugin tree is staged into a temp directory and verified with `scripts/plugin-inventory.js`; the staged `.nuke-plugins.json` manifest and installed IDs must match the required built-in inventory, and plugins outside the pinned inventory or symlinked content fail closed.
- A Python target with `jupyter_client`, `ipykernel`, and `nbformat`:
  - Set `NUKE_NOTEBOOK_TEST_PYTHON=/path/to/python` to reuse an existing interpreter (verified by imports; never modified), or
  - Leave it unset and let the harness create a disposable venv under a temp directory and `pip install` the pinned ranges (`ipykernel>=6.29,<8`, `jupyter-client>=8,<9`, `nbformat>=5.9,<6`). This needs Python 3 `venv` support and pip/PyPI access. `NUKE_NOTEBOOK_BOOTSTRAP_PYTHON` overrides the bootstrap executable (`python3`).
  - The two-target spec requires a **copyable virtual environment** when `NUKE_NOTEBOOK_TEST_PYTHON` is set (`pyvenv.cfg` beside `bin`/`Scripts`). It copies that venv into two disposable `nuke-notebook-target-*` roots, preserving relative symlinks so both share the same base binary identity, then writes `nuke_target_marker.py` with `TARGET = "alpha"` / `"beta"` into each copy's site-packages. The provided environment is never mutated. When unset, it creates one disposable venv with the pip bootstrap path, copies it twice, and removes the staging venv. A non-venv provided interpreter fails as a `python-venv-failed` prerequisite.
- Python tools specs need `pytest`, `debugpy>=1.8,<2` and `jedi>=0.18,<1` in the selected target for full Test Explorer/debug/completion coverage.
- JupyterLab UI interoperability needs `NUKE_JUPYTERLAB_PYTHON` pointing to an environment with JupyterLab 4.x, `jupyter_server`, `jupyter_client`, `ipykernel`, `nbclient` and `nbformat`; the spec skips cleanly with missing prerequisites. The headless pytest test (`extensions/nuke-notebook/tests/python/test_jupyterlab_interoperability.py`) uses the same JupyterLab environment and validates every save with `nbformat.validate`.
- Playwright Chromium: `npx playwright install chromium` once.

Missing prerequisites raise `NotebookHarnessPrerequisiteError` and skip with the exact missing item; assertion failures fail normally.

## What the specs verify (real browser)

Shared notebook checks in `notebook-native.spec.ts`:

- Staged plugin inventory identity (staged directory and `.nuke-plugins.json` manifest, not server logs alone).
- Isolated workspace `.nuke-ide/settings.json` sets `nuke.pythonPath` for the disposable target; no personal config/plugin/workspace paths are used.
- The built-in **Jupyter Notebook** editor opens `native-smoke.ipynb` through Quick Open and renders saved passive output before any kernel starts.
- Target selection via the stock **Select Kernel** picker (falls back to **Choose Notebook Environment** via the Command Palette) and toolbar target display.
- Stock **Run All** runs two dependent code cells through the native session; the output view shows `first 42` and `sys.executable`; saved JSON stays nbformat 4.5 with preserved cell IDs, source, metadata, Markdown attachments, execution counts 1 and 2, and stdout output.
- Editing the second code cell through Monaco and saving preserves IDs/metadata/attachments while persisting the edit.
- **Restart Notebook Kernel** confirmation clears variables; running only the dependent cell produces a `NameError` saved as error output.
- Closing the notebook leaves zero unexpected page console/page errors and no notebook backend errors in the captured server log.

Additional checks in `notebook-native-two-targets.spec.ts`:

- Stages the built-in plugin inventory and launches its backend with the workspace as cwd; the workspace contains a `.venv` link to the beta disposable target so Core discovers two distinct targets that share the same base Python binary but have different environment prefixes and marker modules.
- Selects target alpha, runs all cells, and verifies live/saved output contains `target alpha`, the exact alpha `sys.executable`, and the dependent `value from-alpha`; saved JSON keeps nbformat 4.5 IDs/metadata/outputs/counts.
- Switches to target beta through **Choose Notebook Environment**, confirms the **Switch Environment** live-session prompt (variables will be lost), and verifies the notebook toolbar display changes from `system` to `.venv (workspace)`.
- Runs the dependent cell first on beta and verifies a `NameError` (old alpha variable is gone), then runs the setup cell and verifies `target beta` plus the exact beta `sys.executable`; saved JSON keeps IDs/metadata and the updated output/error/counts.
- With workspace `files.autoSave: 'off'`, closes a dirty notebook, verifies the Save / Don't Save / Cancel prompt, and cancels so the tab, dirty state, and local edit stay visible while disk stays unchanged.
- Modifies the notebook externally before Ctrl+S and verifies conflict detection shows the **Notebook changed on disk** notification, keeps the dirty notebook and leaves the external bytes untouched, with zero unexpected page/server errors.

Additional checks in `notebook-creation-safety.spec.ts` (disposable workspace seeded with a three-cell `untitled.ipynb`):

- The command palette shows exactly one visible **New Jupyter Notebook** action (`Nuke Notebook: New Jupyter Notebook`); the built-in `Create: New Jupyter Notebook` command is hidden while its command id remains an executable alias.
- Command palette, File → New and Nuke Tools creation all open untitled `Untitled-notebook-N.ipynb` editors with one empty code cell, no output, no kernel launch and no workspace file writes; the seeded `untitled.ipynb` bytes and cell count stay unchanged.
- Cancelling Save As, or declining the overwrite confirmation for `untitled.ipynb` and then cancelling the re-prompt, leaves the original bytes, dirty untitled editor and file list untouched.
- Saving As `created-from-new.ipynb` (after entering a repeated `.ipynb` suffix) writes a valid standard nbformat 4.5 file with one empty code cell, kernelspec/language metadata and no outputs/execution count while the existing `untitled.ipynb` remains byte-identical; adding a code cell to an untitled notebook before its first Save As still saves unique valid cell ids and a suffix-less save name becomes `saved-without-suffix.ipynb`.
- Asserts zero unexpected page/server errors after triaging only the exact baseline upstream Theia plugin-host assertion shapes emitted while Save As replaces an untitled notebook with a file-backed model.

Additional checks in `notebook-save-as-safety.spec.ts` (disposable workspaces and real filesystem bytes; socket.io frame pairs are preserved while only the notebook-backend Save As reply is held):

- With the exclusive-creation reply delayed, editing the original cell, inserting a code cell and deleting the inserted cell keeps the dirty untitled source open; the saved snapshot stays at one untouched cell, a notification names its path, and retrying Save As writes the latest edited cell.
- A file created by another writer immediately before the backend write is preserved byte-for-byte, the source stays editable, cancelling the resulting re-prompt keeps the source and destination intact, and a subsequent Save As under another name succeeds without touching the competing file.
- Entering a suffix-less name that normalizes to an existing `.ipynb` requires explicit overwrite confirmation; cancelling the overwrite and then the Save As dialog leaves disk bytes and workspace entries unchanged.
- When an explicitly confirmed normalized destination is modified after overwrite consent and before the version-bound write, Save As does not overwrite it, warns that the destination changed, and re-prompts; cancelling preserves the newer bytes and the untitled editor.
- Mutating an existing normalized destination immediately after overwrite consent and before the first post-consent metadata read triggers the same changed-destination warning and re-prompt while preserving the replacement bytes and the untitled source.
- Mutating an existing normalized destination immediately before the `replaceFileConditional` backend RPC with a same-byte-length replacement and newer mtime proves the second writer ran before the RPC, preserves the replacement byte-for-byte, warns that the destination changed, and re-prompts for another name or fresh consent.
- Replacing the destination with a same-byte-length notebook that also preserves the original millisecond timestamp (different inode) immediately before `replaceFileConditional` is detected by the backend identity/content token, preserves the replacement, warns, and re-prompts without overwriting it.
- Replacing the destination with a directory containing a sentinel file immediately before `replaceFileConditional` leaves the directory and sentinel at the original pathname with no hidden temporary entry, warns, and re-prompts while the untitled source stays open.
- With the Save As write reply held, running a cell that blocks on a file marker and then releasing the marker lets initial and later asynchronous execution output reach the source notebook; the write completes without closing the now-dirty source, the notification names the saved snapshot, and the on-disk snapshot has no outputs.
- Closing the source tab while the write reply is delayed does not resurrect or replace the source; the notification names the saved snapshot, the file remains valid, and reopening it opens the saved snapshot.
- Backend writer unit/cleanup coverage stages new and replaced files privately and proves failed staged writes/closes keep competing destination bytes without leaving temporary entries; unchanged explicit overwrite remains supported. It also proves strong version tokens reject equal-metadata replacements and same-inode edits, directories are rejected or restored across the inspection/rename race, symlink restoration uses a no-replace link so a newcomer survives, late writes through an already-open handle are retained as recovered copies, long UTF-8, ASCII and mixed ASCII/emoji recovery names stay visible with complete basenames in bounded warnings (budgeted in UTF-16 units and UTF-8 bytes), and publication/restoration conflicts expose a discoverable recovered copy while keeping the competing file. Save As service unit coverage proves every existing Electron destination (including canonical `.ipynb` names) requires token-bound in-app confirmation, with decline/retry, token change and success paths, plus recovery warnings on successful open-handle recovery.
- Asserts zero unexpected page/server errors after triaging only exact baseline upstream Theia plugin-host assertions during Save As replacement and the exact Theia React unmount warning emitted by cell deletion.

Additional checks in `notebook-scientific-workflow.spec.ts` (disposable workspace containing the committed real OpenMC eigenvalue statepoint fixture):

- Opens the statepoint in Visualizer, runs **OpenMC: Analyze Statepoint in Notebook**, expands every generated cell in the **Review analysis** dialog and inspects the real preview metadata (run mode, batches, particles, k-effective, expected dependencies), confirms **New Jupyter Notebook**, and verifies the untitled notebook contains the Markdown origin plus three Python cells with no outputs and untouched artifact bytes.
- Saves through Save As, validates with `nbformat`, verifies portable relative paths/no machine paths and saved `nuke-notebook` provenance metadata, selects the real OpenMC target, runs all cells, edits a code cell in Monaco, reruns and saves.
- Compares live and saved output against an independent `h5py` read of the statepoint, reruns the saved code cells outside NukeIDE with the target interpreter, closes the viewer, then clicks the preview-issued **Open in Visualizer** action and verifies the verified artifact route reopens the statepoint view without changing notebook/artifact bytes.
- Asserts zero unexpected page/server errors.

Additional checks in `notebook-python-tools.spec.ts` (Python target with pytest/debugpy/jedi):

- Target-aware completion in Monaco resolves a workspace module through the selected environment (`greet_alpha` suggestion).
- Opens the Testing activity-bar container, runs **Refresh Tests**, expands **Nuke Python (pytest)** → workspace root → `tests/test_python_tools.py` → `test_alpha`, runs **Run All Tests** and verifies the passing test state in **Test Runs**.
- Runs **Nuke Python: Debug Python File** on a script, starts a real debugpy stdio session, toggles the Debug Console and verifies streamed script output.
- Asserts zero unexpected page/server errors (filtering only exact baseline plugin-host deprecation warnings and the upstream Theia TestTreeWidget React key warning).

Additional checks in `notebook-tools-discovery.spec.ts` (disposable workspace, one-target and two-target cases):

- Search Nuke Tools for **Run Python File**, **Run Selection**, **Ruff**, **pytest** and **Insert Analysis**; verify category paths, enabled states and disabled prerequisite reasons. Both Launcher and Compact list layouts are covered in `nuke-tools-sidebar.spec.ts`.
- With a saved Python file selected, **Active workbench** offers **Run Python File**, **Run Selection** and **Lint Python Document**; invoking them from the focused sidebar runs the selected file/line with the selected Core interpreter (never a stale editor), and same-name split Python files switch targets by widget identity.
- Pin **Run Python File**, execute it once from **Pinned**, then select a notebook and verify the pinned Python item and search result become disabled instead of executing the previous Python file.
- A dirty saved Python file's **Save and Run / Run Saved Version / Cancel** prompt cancelled with **Cancel** leaves disk bytes and output unchanged.
- With a notebook selected, **Active workbench** swaps to **Choose Notebook Environment**, **Insert Analysis** and **Toggle Notebook Outline**; **Insert Analysis** from the focused sidebar targets the selected notebook, opens the bounded **Review analysis** dialog for the committed CAD fixture, and Cancel leaves notebook bytes/cells unchanged. Replacing the artifact on disk while a second review is open and explicitly clicking **Insert Below Selected Cell** is refused with an artifact-changed warning and applies no edit to the previously selected notebook.
- Two disposable targets: select beta for the notebook, run the Python file through Nuke Tools search with Enter, and verify it prints the alpha Core interpreter (not beta), while returning to the notebook keeps its beta target and Notebook context.
- Asserts zero page/server errors after filtering only exact baseline plugin-host deprecation noise.

Additional checks in `notebook-workbench.spec.ts` (disposable workspaces; **7 tests**):

- Explicit `nuke.notebook.interface: "classic"` baseline measures the stock toolbar at content widths 1272/926/622/422/262 px, confirms bytes unchanged and no kernel session, and records the stock controls' tags/roles/tab indices. The stock notebook specs (`notebook-native`, `notebook-native-two-targets`, `notebook-creation-safety`, `notebook-save-as-safety`, `notebook-scientific-workflow`, `notebook-jupyterlab-interop`, `notebook-dirty-discard-reopen`) also pin explicit `classic` so their stock toolbar/layout coverage remains opt-out coverage.
- Unset `nuke.notebook.interface` opens Workbench by default with Workbench toolbar invariants and no stock toolbar. Writing explicit `classic` while a Workbench notebook is open keeps the same DOM node and Workbench toolbar until close/reopen, then opens stock Classic with unchanged bytes and remains Classic across another close/reopen. Removing the preference while Classic is open keeps the open DOM until reopen, when the Workbench default returns. An invalid preference value also leaves the open DOM untouched and automatically falls back to Classic on next open, with unchanged notebook bytes and clean page/server errors; render-failure fallback is covered by the toolbar unit tests.
- Workbench toolbar invariants: one named `role="toolbar"` per notebook, real `<button>` controls, no stock duplicate, no native `title` attributes, shared `NukeTooltip` on hover, single roving tab stop with Arrow/Home/End/Tab behavior, Enter/Escape menu and focus return, Select Kernel picker cancel, Outline opens the filterable Notebook Outline dock (filter count and Escape clear verified, closing via the toolbar control), Add Code/Markdown insertion, Monaco arrow keys stay in the editor, and an empty notebook's Clear All Outputs is absent or disabled/inert. Accessible workbench cell toolbars expose Insert/Cell/More and Show in Results as real buttons.
- Responsive layout checks all six measured width tiers from wide 1372 px through below-viable 300 px: no toolbar/document overflow, Run All directly reachable at ~422 px, Run All/kernel/More reachable at ~262 px, every stock and Nuke action reachable at every width, focus recovered when an action moves into More, dark and light themes via workspace setting, and a 200%-zoom approximate small viewport.
- Two open notebook tabs each get exactly one Workbench toolbar; Code/Markdown insertion targets the active model; closing a dirty editor discards only that editor and disposes its toolbar; reopening restores one toolbar with no duplicate action.
- Real Select Kernel opens the stock picker (cancel returns focus), selects a disposable Python target, updates kernel/status presentation, runs Run All through the native kernel, and saves nbformat 4.5 with preserved IDs/metadata/counts/outputs while pre-save disk bytes stay unchanged.
- Cell safety: a Markdown cell with an attachment and a code cell with saved output disable lossy conversions with visible reasons and no mutation; duplicating the executed cell inserts a cell with no copied output/execution count, and saving writes `execution_count: null`, empty outputs, a unique ID, preserved source/metadata and the attachment intact.
- Asserts zero unexpected page/server errors after filtering only exact baseline noise (plugin-host DEP0205 and DEP0040 deprecations; upstream Theia `NotebookCellActionBar` pre-mount React warning reproduced in Classic after adding a cell and dirty-closing; launcher process-group shutdown race line). Automatic Workbench toolbar render-failure fallback to the stock Classic toolbar is covered by the toolbar unit tests (`notebook-workbench-toolbar.test.tsx`) and preference normalization/fallback by the preferences unit tests (`notebook-workbench-preferences.test.ts`).

Additional checks in `notebook-workbench-e2e.spec.ts` (disposable workspace, default Workbench interface):

- Leaves `nuke.notebook.interface` unset so the real default resolves to Workbench and verifies toolbar defaults, the visible Outline **Run Section** action, kernel selection/presentation, real Run All execution, Monaco editing, Save As validation, and persisted reopen content with zero unexpected page/server errors.

Additional checks in `notebook-jupyterlab-interop.spec.ts` (JupyterLab + NukeIDE native notebook; **2 tests, 16 validated save stages**):

- JupyterLab UI → NukeIDE → JupyterLab: create/run/save notebook via JupyterLab UI, open in NukeIDE (passive output), edit/run all/save, reopen in JupyterLab, verify edit/result, edit/restart kernel/run all/save. Every save validates with `nbformat.validate` and records JupyterLab/kernel/nbformat versions.
- NukeIDE → JupyterLab → NukeIDE: portable Nuke fixture with attachments, metadata, PNG/text and custom MIME/fallback outputs opens in JupyterLab without executing the file, renders saved content, edits/re-runs from a clean kernel, saves; NukeIDE reopens and re-runs fresh. Untouched cell IDs, metadata, attachments and MIME alternatives are compared semantically.
- UI-created direction 2: creates an untitled notebook through the palette **New Jupyter Notebook**, authors Python/Markdown cells, saves through the real **Save As** dialog, edits/runs/saves in NukeIDE, round-trips through JupyterLab and NukeIDE, inserts real analysis cells through `CAD: Analyze Model in Notebook`, removes `metadata["nuke-notebook"]` provenance only, and confirms the stripped notebook still opens, runs and saves in both JupyterLab and NukeIDE without restoring provenance. Expected writer differences and the exact baseline plugin-host assertion triage are recorded in the spec/report.

Headless interoperability (`extensions/nuke-notebook/tests/python/test_jupyterlab_interoperability.py`) runs the same directions plus optional metadata removal (**3 tests**) using a real isolated JupyterLab Server, REST contents API, real kernel (`nbclient`/`ipykernel`) and real `notebook_helper.py`; minimal environments skip all 3 cleanly when optional packages are absent.

Known engine-side follow-ups discovered during this pass: newly added cells created before an untitled notebook's first Save As rely on plugin-host cell id assignment (the creation service now seeds final nbformat 4.5 metadata in the add-document delta), and analysis provenance must be nested in the Theia ipynb wrapper's inner metadata (fixed and asserted in the scientific workflow spec). Electron native save-dialog normalization/case-change confirmation remains a packaged-host follow-up; the browser spec covers the Theia overwrite dialog and the service unit tests cover the in-app normalized confirmation decision.

Genuinely pruned minimal bundle check (`notebook-minimal-bundle.spec.ts`):

- Verifies `applications/browser/lib/extension-set.json` excludes optional `nuke-notebook`/`nuke-python` while keeping required `nuke-core`/`nuke-essentials`, and the staged built-in plugin inventory contains the required built-ins.
- Boots the pruned bundle, opens a standard `.ipynb` through the required built-in editor/serializer, confirms there are no dead Nuke Notebook/Nuke Python palette commands or Nuke Tools entries, and confirms the stock built-in **Create: New Jupyter Notebook** command remains available and opens an untitled notebook with one cell.
- Asserts zero unexpected page/server errors after triaging only the exact baseline plugin-host assertion emitted by the stock built-in ipynb create command when nuke-notebook is pruned.

## Isolation, logs, and artifacts

`tests/ui/notebook-launcher.ts` creates a unique `nuke-notebook-e2e-*` temp root with dedicated workspace, `THEIA_CONFIG_DIR`, `XDG_RUNTIME_DIR`, `TMPDIR`, Jupyter runtime/config/data directories, isolated home, staged plugins, and `logs/server.log`. It starts `applications/browser/lib/backend/main.js` on a freshly allocated `127.0.0.1` port (never `localhost`, never an existing developer server), passes `--plugins=local-dir:<staged>`/`THEIA_DEFAULT_PLUGINS`, and stops only the exact spawned process group. Two-target disposable venv copies live in managed `nuke-notebook-target-*` roots; cleanup refuses any directory without a managed prefix.

Temp directories are removed on success, skip, and failure. On failure the server log and page errors are attached, and the temp layout is preserved under the test output directory (`notebook-artifacts`) when available; set `NUKE_KEEP_NOTEBOOK_ARTIFACTS=1` to preserve artifacts for any run.

## Pure contract tests

```bash
npx vitest run tests/contracts/notebook-plugin-harness.test.ts
```

These cover staged built-in plugin inventory verification and manifest tampering, symlink refusal, unpacked VSIX layouts, missing-plugin guidance, extension selection (including `NUKE_EXTENSIONS=none`), fixture write/read/ID preservation, path containment, workspace settings, isolated env/URL/args formatting, cleanup/preservation safety, bounded logs, server-error scanning, bundle prerequisites, picker target-row matching, two-target fixture/workspace settings, venv inspection/copy/site-packages/marker injection, workspace venv links, managed target cleanup safety, and disposable target pairs without spawning a browser or server.
