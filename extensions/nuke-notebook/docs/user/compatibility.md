# Compatibility and trust

## Standard files first

Nuke Notebook uses `.ipynb` (nbformat 4) as its only notebook format. Existing notebooks open without conversion: there is no Nuke-specific suffix, sidecar, required kernel or conversion step. A saved Python notebook runs in a matching JupyterLab environment without NukeIDE; document required scientific packages or external datasets beside the notebook when needed.

Nuke-generated analysis inserts standard Markdown and code cells. Optional provenance and declared-parameter metadata is namespaced, versioned, non-secret and dispensable; removing that single `metadata["nuke-notebook"]` namespace leaves a useful notebook with ordinary Python source, while cells, attachments, outputs and unknown MIME bundles are preserved. Third-party output MIME bundles are never rewritten just to add a fallback.

## Notebook interface and Classic fallback

`nuke.notebook.interface` selects the notebook interface when a notebook editor is created. Unset or `workbench` uses the default **Workbench** interface; explicit `classic` opts out to Theia's stock notebook toolbar and cell layout. Set it in user settings or `.nuke-ide/settings.json`:

```json
{
  "nuke.notebook.interface": "classic"
}
```

Close and reopen the notebook to apply the change. Changing the preference never converts, migrates or recreates an open notebook; split editors created before and after the change can keep their own Classic or Workbench interface. Invalid or unreadable preference values, preference-read failures and Workbench shell or toolbar render failures fall back safely to Classic for that editor. Workbench is independent of execution ownership and plugin selection. See [Notebooks](notebooks.md) for Workbench behavior and keyboard shortcuts and [Scientific results](results.md) for outline, pins and comparisons.

## Plugin inventory and native execution

NukeIDE ships one built-in Open VSX plugin inventory: the pinned Theia built-in extension pack and icon theme. It includes the built-in `.ipynb` serializer (`vscode.ipynb`), notebook renderers (`vscode.builtin-notebook-renderers`) and Python grammar (`vscode.python`). Standard `yarn download:plugins` downloads only that inventory. It does not download Microsoft Python/Jupyter providers, and there are no compatibility pins, plugin profiles or profile selection.

Downloads build and verify the complete isolated plugin tree (required built-ins, allowed inventory, entrypoints, declared dependencies and symlink refusal) before atomically replacing `plugins/`. A failed or incomplete download leaves the existing tree untouched, including when a non-excluded dependency is missing. Only confirmed retired Microsoft provider directories and old marker files are omitted; unrelated entries, including private project directories that happen to contain a `package.json` and notes, are preserved. Symlinked plugin roots are refused. Launches always stage a separate verified plugin tree per launch, so a subsequent download cannot disturb an active IDE and personal plugin folders are never touched.

Native notebook execution and Nuke Python are the only execution and visible editor-action providers; there is no compatibility fallback route:

- Native notebook kernels register only after a positive readiness response (`ready: true`); pending, missing-helper or failed/malformed readiness waits without registering. Missing native Python helpers (`helper-unavailable`) and failed or malformed backend readiness requests show a warning with **Retry**; failed cells and sessions stay visible.
- Nuke Python owns the visible Python editor toolbar and context-menu actions, Python language providers, pytest Test Explorer controller, language-server commands and debugger actions whenever it is installed. Explicit Nuke Python palette and Tools → Python commands are always available.

Minimal builds use standard extension selection: `NUKE_EXTENSIONS=none yarn build:browser` (or `yarn build:electron`) bundles only the required `nuke-core` and `nuke-essentials` extensions, with no plugin profile. See [Plugin inventory](../dev/plugin-inventory.md) for the download, staging, launch and packaging contract.

### Personal Python and Jupyter plugins

Personally installed extensions are preserved and are not removed automatically. Your personal extensions may be used by other editors or workspaces, and staging deliberately uses build-owned directories instead of deleting user plugin trees. A launch also refuses conflicting `--plugins`, `THEIA_DEFAULT_PLUGINS` or `THEIA_PLUGINS` arguments from the environment.

If you personally install Microsoft Python/Jupyter extensions and they overlap Nuke Notebook or Nuke Python (for example duplicate editors, commands or kernels), resolve the conflict without uninstalling anything:

- Disable the personal extension in NukeIDE's extensions view for that workspace, and re-enable it when returning to another workspace or editor; or
- Keep the personal extension installed for other editors and use Nuke Python and Nuke Notebook for NukeIDE's native execution.

NukeIDE no longer bundles the Microsoft Python/Jupyter compatibility providers. If you need those providers, keep or use the previous released NukeIDE artifact for rollback; there is no runtime profile switch. Your notebooks and Python files remain standard formats you can also open in an external editor or JupyterLab.

### Environment deletion

Deleting a Core environment asks registered consumers about live work first. Active notebooks using that environment are listed in a confirmation warning with **Delete Anyway** / **Cancel** before the type-to-confirm deletion step; deletion does not stop unrelated processes.

## Interoperability gates

The native notebook runtime keeps both real JupyterLab round trips as required compatibility gates for `.ipynb` interoperability and for changes to notebook saving or output behavior:

1. Create, run and save a notebook in JupyterLab, edit and run it in NukeIDE, then reopen and rerun it in JupyterLab.
2. Create, run and save a portable notebook in NukeIDE with a standard rich-output fallback, edit and run it in JupyterLab, then reopen it in NukeIDE. Repeat with optional Nuke metadata stripped.

Both directions must validate with `nbformat`, preserve untouched cell IDs, attachments, MIME alternatives and metadata semantically, and show no silent content loss. A headless client test supplements the UI checks and runs in a dedicated CI workflow that installs `jupyterlab`, `jupyter_server`, `nbclient`, `nbformat`, `jupyter_client` and `ipykernel` and fails if any interoperability test skips. Each platform and packaged shell has its own gate. An unresolved data-loss bug or a skipped platform gate is a release risk that must be resolved before the affected change ships; it does not silently restore an old default, and the previous released artifact remains available for rollback if compatibility providers are needed.

### Packaged builds and rollback

Docker images and packaged Electron apps bake the single verified built-in plugin inventory and extension-set manifest into the artifact. There is no plugin profile switch or runtime profile override: a Docker image verifies its baked plugin inventory and extension set before Theia starts, and an Electron package carries `.nuke-plugins.json` beside `resources/app/plugins` and fails closed when the deployed tree is missing, partial or mismatched. Do not edit the packaged plugin directory.

A packaged artifact cannot switch to the removed Microsoft compatibility providers at runtime. To roll back an installed Docker or Electron deployment to a release that bundled those providers, keep the previous released NukeIDE artifact and install or run it.

## Workspace trust and passive output

Execution requires an explicit user gesture in a trusted workspace. Opening a notebook, rendering saved output, importing a saved view or duplicating a cell never executes code automatically. A file's own metadata or a filename cannot grant trust.

IPython `IFrame` outputs cannot load external pages in the notebook. For a video, open its source URL in a browser. Workbench explains this when the only preview is an IPython frame address.

Untrusted workspaces allow passive viewing of text and bounded decoded PNG/JPEG images only: no kernel start, automatic workspace imports, setup, command links, executable HTML/SVG/JS or unprompted external loads. Markdown images from local workspace files and standalone `attachment:`/data URI images stay inert or display only after validation inside the saved cell/workspace; relative Markdown file reads require a trusted workspace and stay inside the notebook's own workspace root (symlinks, escapes and racing replacements fail closed). Structured rich output (charts, tables, bounded animation, portable mesh data, saved widget summaries) is decoded only in trusted workspaces from bounded closed schemas; untrusted output falls back to passive text/image or an inert placeholder. Live output is treated as untrusted too. Unknown MIME stays stored unchanged and inert, and a payload that exceeds size, pixel or node bounds falls back to a visible placeholder.

## Unsupported features

Nuke Notebook executes verified local Python targets. The following Jupyter workflows remain outside the native surface; use an external JupyterLab environment on the same standard `.ipynb` files:

- Remote Jupyter servers and remote kernel connections
- Interactive widgets outside the selected native set: only trusted live IntSlider, FloatSlider, Checkbox, Dropdown and Button controls from `@jupyter-widgets/controls` can be enabled explicitly with **Enable live controls**; saved widget state stays preserved and displays as a read-only **Saved widget · disconnected** summary, and other widget classes, containers, custom frontends and graph widgets remain available in JupyterLab
- Notebook-cell debugging and notebook-cell language-server features (Jedi-backed cell completion, hover and signature help are native; BasedPyright notebook mapping is not)
- Non-Python kernel execution (notebooks stay readable and editable with metadata preserved, but are never executed as Python)
- Slide-show presentation commands (standard cell tags themselves are editable in Workbench and filterable in the Outline)
- Interactive Python windows (use the notebook cell or an external interactive Python/JupyterLab session)

If Workbench flags a **Plain Text** cell containing Python code, select that cell and choose **Cell → Change Language → Python**, then run it. This works before saving. Other unsupported languages and saved widget bundles show compatibility guidance with **Open in JupyterLab** for saved local files. That action runs `jupyter lab <path>` in a terminal. The banner preserves saved outputs and metadata.

Local `input()` and `getpass()` in Python cells use an explicit prompt in the IDE; cancelling interrupts the running cell. Live widget controls require a trusted workspace, an explicitly enabled session capability and validated comm traffic from the current session; saved widget IDs never attach to another notebook automatically.

Your notebooks are standard `.ipynb` files with no Nuke-specific suffix or conversion step. To use an unsupported workflow, open the same file in JupyterLab with an environment that has `jupyterlab` installed or available, for example:

```sh
python -m pip install "jupyterlab>=4.2,<5"
jupyter lab path/to/notebook.ipynb
```

Non-Python notebooks remain editable with their metadata preserved, and their languages are never executed as Python. See [Interoperability gates](#interoperability-gates) for the two-way round-trip requirements.
