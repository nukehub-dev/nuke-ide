# Migration guide

Nuke Notebook and Nuke Python are opt-in additions to NukeIDE. They keep standard `.ipynb` and `.py` files, do not rewrite existing notebooks or launch configurations, and leave the current defaults in place: the Classic notebook interface and the `legacy` plugin profile remain the fallback until compatibility gates pass. This guide covers moving a workspace from the Microsoft Python/Jupyter plugins or the Classic notebook interface to NukeIDE's native options, and how to fall back when a workflow still needs JupyterLab.

Keep backups or version control for your workspaces before changing settings or launch configurations.

## Workbench interface opt-in

`nuke.notebook.interface` selects the notebook interface when a notebook editor is created. `classic` is the default and keeps Theia's stock toolbar and cell layout; `workbench` is the opt-in integrated workspace with an editor-local outline, inspector, unified code/output cards, inline scientific results and explicit runtime status.

Set it in user settings or in the workspace file `.nuke-ide/settings.json`:

```json
{
  "nuke.notebook.interface": "workbench"
}
```

Close and reopen the notebook to apply the change. Changing the preference never converts or migrates an open notebook, and split editors created before/after the change can keep their own Classic or Workbench interface. Workbench remembers pane widths, visibility and code wrapping locally (not in notebook metadata). If the Workbench shell fails to render, that editor falls back to Classic automatically; setting the preference back to `classic` restores the stock surface.

See [Notebooks](notebooks.md) for the complete Workbench behavior and [Scientific results](results.md) for outline, pins and comparisons.

## Workspace settings: `.nuke-ide` instead of `.theia`

NukeIDE reads workspace settings, tasks, launch configurations and snippets from `.nuke-ide/` instead of `.theia/`. `.vscode/` remains a secondary location, and `.vscode/launch.json` files are still recognized. Existing `.theia/settings.json` files are not copied automatically, so move values you still need into `.nuke-ide/settings.json` by hand.

Settings that commonly need migrating:

| Setting                   | Purpose                                                              |
| ------------------------- | -------------------------------------------------------------------- |
| `nuke.pythonPath`         | Selected workspace Python interpreter (absolute path preferred)      |
| `nuke.python.arguments`   | Structured argv list passed to **Run Python File**                   |
| `nuke.notebook.interface` | `classic` (default) or `workbench` notebook interface                |
| `files.autoSave`          | Save policy used by notebook and Python workflows                    |
| `editor.fontSize`, themes | Ordinary editor preferences, unchanged by migration                  |
| `python.*`                | Preserved for the Microsoft Python plugin when you use `legacy` mode |

Personal user settings stay outside the workspace. Do not paste workspace-specific interpreter paths into user settings when a project should use its own environment.

## Plugin profiles and compatibility route

Native extension selection (`NUKE_EXTENSIONS` / `NUKE_EXCLUDE_EXTENSIONS`) and Open VSX plugin profiles (`NUKE_PLUGIN_PROFILE`) are independent. The shipped default is still `legacy`; select another profile explicitly when you want to test or adopt the native route:

| Profile              | Microsoft Python | Microsoft Jupyter | Native execution | Nuke Python editor actions |
| -------------------- | ---------------- | ----------------- | ---------------- | -------------------------- |
| `legacy` (default)   | present          | present           | off              | Microsoft Python           |
| `bridge`             | absent           | present           | off              | Nuke Python                |
| `native`             | absent           | absent            | on               | Nuke Python                |
| `native-with-python` | present          | absent            | on               | Microsoft Python           |
| `minimal`            | absent           | absent            | pruned           | pruned                     |

`yarn download:plugins` follows the selected profile and reads the pinned compatibility manifest for the Microsoft provider suite. `legacy` keeps both provider suites, `bridge` keeps only the Jupyter suite, `native-with-python` keeps only the Python suite, and `native`/`minimal` fetch only the built-in Theia pack and icon theme. The six transitive Microsoft plugins are pinned to exact versions rather than resolved as floating latest releases, so compatibility and rollback builds are reproducible. The generated extension-set manifest is validated against the selected profile at browser launch, Docker startup and Electron packaging; unknown profile names fail with an actionable error instead of silently falling back.

Run and stage a profile from a source checkout:

```sh
export NUKE_PLUGIN_PROFILE=native
yarn download:plugins
yarn build:browser
yarn --cwd applications/browser start
```

Use `unset NUKE_PLUGIN_PROFILE` (or `NUKE_PLUGIN_PROFILE=legacy`) and `yarn download:plugins` again to return to the compatibility baseline. The start wrapper stages an isolated per-launch plugin directory and verifies its manifest; it never deletes or edits your personal plugin folders. For Docker, the profile is a build arg baked into the image (`NUKE_PLUGIN_PROFILE=native docker compose -f applications/docker/compose.yml up --build`), and a runtime value that disagrees with the baked profile and extension set fails closed. See [Compatibility and trust](compatibility.md) and [Installation](../../../../docs/installation.md#selecting-extensions-at-build-time).

`yarn ext:list` previews extension selection before building. Incompatible combinations fail explicitly: `minimal` cannot be combined with `NUKE_EXTENSIONS`, `bridge` requires `nuke-python`, and `native`/`native-with-python` require both `nuke-notebook` and `nuke-python`.

## Personal Python and Jupyter plugins

Never uninstall your personal Microsoft Python or Jupyter plugins to try a NukeIDE profile. Your personal extensions may be used by other editors or other workspaces, and profile staging deliberately uses build-owned directories instead of deleting user plugin trees. A profile launch also refuses conflicting `--plugins`, `THEIA_DEFAULT_PLUGINS` or `THEIA_PLUGINS` arguments from the environment.

If you install the Microsoft Python/Jupyter extensions personally and also select `native` or `bridge`, the personal copy can overlap the Nuke-provided providers (duplicate editors, status commands or kernels). Resolve conflicts without uninstalling anything:

- Start NukeIDE with the intended profile and let its staged plugin directory own the providers; or
- Disable the personal extension in NukeIDE's extensions view for that workspace, and re-enable it when returning to a personal or `legacy` setup.

The same rule applies to personal Jupyter plugin folders: keep them, but use the profile-aware wrapper instead of pointing `--plugins` at a shared tree.

## Converting `launch.json` to Nuke Python

Existing `.vscode/launch.json` files are never rewritten automatically. Nuke Python uses its own `nuke-python` launch type, backed by debugpy's private stdio adapter and the Core-selected interpreter target. A legacy Microsoft Python launch configuration such as:

```json
{
  "type": "python",
  "request": "launch",
  "name": "Run train.py",
  "program": "${file}",
  "args": ["--epochs", "5"],
  "cwd": "${workspaceFolder}"
}
```

can be kept as a reference and copied to a new Nuke Python entry:

```json
{
  "type": "nuke-python",
  "request": "launch",
  "name": "Nuke Python: train.py",
  "program": "${file}",
  "args": ["--epochs", "5"],
  "cwd": "${workspaceFolder}",
  "justMyCode": true,
  "console": "internalConsole"
}
```

Supported fields are `program` (required after `${file}` substitution), `args` (string array), `cwd`, `env` (string/null map), `justMyCode`, `console` and optional `targetId`/`targetRevision`; omitting the target uses the Core-selected environment. The backend resolves and overwrites `python`/interpreter paths, so do not rely on a `python` field from the client. Only `request: "launch"` is supported: attach, module/code launches, subprocess auto-attach and legacy Microsoft Python-only fields are not migrated. For the quickest path, use **Nuke Python: Debug Python File** and then save the generated configuration if you need a reusable entry.

See [Python tools](../../../nuke-python/docs/user/python-tools.md) for debugging and launch details.

## Python tooling: pytest, REPL and debugging

Nuke Python commands are explicit and lazy; opening a file or folder never starts Python tooling or collects tests. Select the interpreter in **Settings → Nuke Utils** or with **Nuke: Switch Environment**, then:

- **Run Python File** / **Run Selection** execute against that exact opaque Core target with structured arguments and a persistent framed REPL.
- **Format Python Document** / **Lint Python Document** use Ruff with explicit results; nothing formats on save or installs Ruff automatically.
- **Discover Python Tests** / **Run Python Tests** and the **Nuke Python (pytest)** Test Explorer controller use a controlled pytest event plugin. The Test Explorer controller and visible editor actions activate in `bridge` and `native` profiles; explicit palette/Tools → Python commands remain available where the extension is installed.
- Completion, hover and **Go to Definition** use target-specific Jedi when installed and fall back to keywords/built-ins. **Start Python Language Server** enables an opt-in BasedPyright session for saved workspace files; it is not started automatically.
- **Nuke Python: Debug Python File** launches a `nuke-python` debugpy session for launch configurations only.

Install optional tools in the selected environment when you need them (`pytest`, `ruff`, `debugpy>=1.8,<2`, `jedi>=0.18,<1`); NukeIDE does not silently modify environments. Current limits are documented in the Python guide: no REPL input editor (Start Python REPL opens the session and Run Selection drives it), rename is a preview only (not applied), BasedPyright is explicit-start and has no completion provider, no automatic diagnostics, and no attach/module/code launch or notebook-cell debugging/intelligence through Nuke Python. See [Python tools](../../../nuke-python/docs/user/python-tools.md#troubleshooting).

## Recovery copies and Save As

Notebook Save As adds or normalizes one `.ipynb` suffix and always asks before replacing an existing file. Writes are staged privately and published without replacing a file that changed concurrently.

- If another writer replaces or creates the destination, or another program writes through an already-open handle, the conflicting bytes are kept beside the destination as `<name>.recovered-<timestamp>-<short-id>.ipynb`. The notification includes the complete recovery basename, even for long Unicode names; open that copy and compare it with the saved snapshot before choosing which to keep.
- If publication or restoration cannot put the original back, the displaced original is retained as a recovery copy instead of being deleted. Your newer open source stays open and dirty when Save As was interrupted by edits or a close.
- A process exit in the short interval after moving a destination aside leaves the original bytes in a same-directory `.nuke-notebook-<id>.displaced.tmp` file. There is no automatic startup recovery; rename or copy that file manually.
- Recovery copies are ordinary nbformat files in your workspace. Manage them like any other notebook backup; NukeIDE never silently deletes them.

See [Files and trust](../dev/files-and-trust.md#save-as) for the storage contract and [Notebooks](notebooks.md#create-open-and-save) for the user flow.

## Unsupported Jupyter workflows and external JupyterLab fallback

Nuke Notebook executes verified local Python targets. The following Jupyter workflows remain outside the native surface and need an external JupyterLab environment (or the compatibility `legacy`/`bridge` plugin route where the Microsoft Jupyter plugin is present):

- Remote Jupyter servers and remote kernel connections
- Live interactive Jupyter widgets
- Notebook-cell debugging and notebook-cell language-server features
- Non-Python kernel execution (notebooks stay readable and editable with metadata preserved, but are never executed as Python)
- Cell tag editing and slide-show presentation commands

Your notebooks are standard `.ipynb` files with no Nuke-specific suffix or conversion step. To use an unsupported workflow, open the same file in JupyterLab with an environment that has `jupyterlab` installed or available, for example:

```sh
python -m pip install "jupyterlab>=4.2,<5"
jupyter lab path/to/notebook.ipynb
```

You can also use the `legacy` profile, which retains Microsoft Jupyter and Python providers. Optional `metadata["nuke-notebook"]` provenance and declared-parameter blocks are dispensable: removing that single metadata namespace leaves a normal runnable notebook, and cells, attachments, outputs and unknown MIME bundles are preserved. The two-way interoperability tests in `extensions/nuke-notebook/tests/python/test_jupyterlab_interoperability.py` run in a dedicated CI workflow that installs `jupyterlab`, `jupyter_server`, `nbclient`, `nbformat`, `jupyter_client` and `ipykernel` and fails if any test skips.

See [Compatibility and trust](compatibility.md#unsupported-features) for the support boundary and trust rules.
