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

Close and reopen the notebook to apply the change. Changing the preference never converts, migrates or recreates an open notebook; split editors created before and after the change can keep their own Classic or Workbench interface. Invalid or unreadable preference values, preference-read failures and Workbench shell or toolbar render failures fall back safely to Classic for that editor. Workbench is independent of plugin profiles and execution ownership; `legacy` remains the default plugin profile. See [Notebooks](notebooks.md) for Workbench behavior and keyboard shortcuts and [Scientific results](results.md) for outline, pins and comparisons.

## Plugin profiles and execution providers

Native extension selection (`NUKE_EXTENSIONS` / `NUKE_EXCLUDE_EXTENSIONS`) and Open VSX plugin selection (`NUKE_PLUGIN_PROFILE`) are independent. The shipped default keeps the existing Microsoft Python and Jupyter plugin baseline (`legacy`) until the compatibility gates below pass. Build-owned profiles stage a separate verified plugin directory without touching personal plugin folders:

| Profile              | Python plugin | Jupyter plugin | Native execution | Nuke Python editor actions |
| -------------------- | ------------- | -------------- | ---------------- | -------------------------- |
| `legacy` (default)   | present       | present        | off              | Microsoft Python           |
| `bridge`             | absent        | present        | off              | Nuke Python                |
| `native`             | absent        | absent         | on               | Nuke Python                |
| `native-with-python` | present       | absent         | on               | Microsoft Python           |
| `minimal`            | absent        | absent         | pruned           | pruned                     |

Native notebook execution is enabled only in `native` and `native-with-python`. Nuke Python owns visible Python editor toolbar and context-menu actions only in `bridge` and `native`: `legacy` and `native-with-python` keep the Microsoft Python plugin as the visible action owner so actions are not duplicated, while `minimal` prunes optional native extensions. Explicit Nuke Python palette and Tools → Python commands stay available where the extension is installed.

Each profile also declares the provider plugins it requires: `legacy` requires `ms-python.python` and `ms-toolsai.jupyter`; `bridge` requires `ms-toolsai.jupyter`; `native-with-python` requires `ms-python.python`; `native` and `minimal` require neither. Staging and verification fail closed with a clear missing-provider error when the downloaded plugin tree lacks a required provider or a staged directory is verified under an incompatible profile, and staging does not write a success manifest for an incomplete profile. Every pinned compatibility provider retained by the profile must also match its exact manifest version and be present (including transitive providers such as `ms-python.debugpy`): download verification, staging, browser launch, Docker startup and packaged Electron runtime verification all enforce the same compatibility pins, so stale or incomplete plugin trees cannot pass one path only.

Native kernels register only after a positive readiness response (`ready` and native execution enabled); pending, rejected or disabled readiness waits without registering. Build-owned profiles, pinned compatibility downloads, staging, launch validation and extension-set pruning are covered in [Plugin profiles](../dev/profiles.md).

### Personal Python and Jupyter plugins

Never uninstall your personal Microsoft Python or Jupyter plugins to try a NukeIDE profile. Your personal extensions may be used by other editors or other workspaces, and profile staging deliberately uses build-owned directories instead of deleting user plugin trees. A profile launch also refuses conflicting `--plugins`, `THEIA_DEFAULT_PLUGINS` or `THEIA_PLUGINS` arguments from the environment.

If you install the Microsoft Python/Jupyter extensions personally and also select `native` or `bridge`, the personal copy can overlap the Nuke-provided providers (duplicate editors, status commands or kernels). Resolve conflicts without uninstalling anything:

- Start NukeIDE with the intended profile and let its staged plugin directory own the providers; or
- Disable the personal extension in NukeIDE's extensions view for that workspace, and re-enable it when returning to a personal or `legacy` setup.

The same rule applies to personal Jupyter plugin folders: keep them, but use the profile-aware wrapper instead of pointing `--plugins` at a shared tree.

### Environment deletion

Deleting a Core environment asks registered consumers about live work first. Active notebooks using that environment are listed in a confirmation warning with **Delete Anyway** / **Cancel** before the type-to-confirm deletion step; deletion does not stop unrelated processes.

## Interoperability gates

Removing `ms-toolsai.jupyter` from the default bundle requires both real JupyterLab round trips:

1. Create, run and save a notebook in JupyterLab, edit and run it in NukeIDE, then reopen and rerun it in JupyterLab.
2. Create, run and save a portable notebook in NukeIDE with a standard rich-output fallback, edit and run it in JupyterLab, then reopen it in NukeIDE. Repeat with optional Nuke metadata stripped.

Both directions must validate with `nbformat`, preserve untouched cell IDs, attachments, MIME alternatives and metadata semantically, and show no silent content loss. A headless client test supplements the UI checks and runs in a dedicated CI workflow that installs `jupyterlab`, `jupyter_server`, `nbclient`, `nbformat`, `jupyter_client` and `ipykernel` and fails if any interoperability test skips. Each platform and packaged shell has its own gate; an unresolved data-loss bug or a skipped platform keeps that target on its previous default.

## Workspace trust and passive output

Execution requires an explicit user gesture in a trusted workspace. Opening a notebook, rendering saved output, importing a saved view or duplicating a cell never executes code automatically. A file's own metadata or a filename cannot grant trust.

Untrusted workspaces allow passive viewing of text and bounded decoded images only: no kernel start, automatic workspace imports, setup, command links, executable HTML/JS or unprompted external loads. Live output is treated as untrusted too. Unknown MIME stays stored unchanged and inert, and a payload that exceeds size, pixel or node bounds falls back to a visible placeholder.

## Unsupported features

Nuke Notebook executes verified local Python targets. The following Jupyter workflows remain outside the native surface and need an external JupyterLab environment (or the compatibility `legacy`/`bridge` plugin route where the Microsoft Jupyter plugin is present):

- Remote Jupyter servers and remote kernel connections
- Live interactive Jupyter widgets
- Notebook-cell debugging and notebook-cell language-server features
- Non-Python kernel execution (notebooks stay readable and editable with metadata preserved, but are never executed as Python)
- Cell tag editing and slide-show presentation commands
- Interactive windows

Your notebooks are standard `.ipynb` files with no Nuke-specific suffix or conversion step. To use an unsupported workflow, open the same file in JupyterLab with an environment that has `jupyterlab` installed or available, for example:

```sh
python -m pip install "jupyterlab>=4.2,<5"
jupyter lab path/to/notebook.ipynb
```

You can also use the `legacy` profile, which retains Microsoft Jupyter and Python providers. Non-Python notebooks remain editable with their metadata preserved, and their languages are never executed as Python. See [Interoperability gates](#interoperability-gates) for the two-way round-trip requirements.
