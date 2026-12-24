# Compatibility and trust

## Standard files first

Nuke Notebook uses `.ipynb` (nbformat 4) as its only notebook format. There is no Nuke-specific suffix, sidecar, required kernel or conversion step. A saved Python notebook runs in a matching JupyterLab environment without NukeIDE; document required scientific packages or external datasets beside the notebook when needed.

Nuke-generated analysis inserts standard Markdown and code cells. Optional provenance and declared-parameter metadata is namespaced, versioned, non-secret and dispensable; removing it leaves a useful notebook with ordinary Python source. Third-party output MIME bundles are never rewritten just to add a fallback.

## Plugin profiles

Native extension selection and Open VSX plugin selection are independent. The shipped default keeps the existing Microsoft Python and Jupyter plugin baseline (`legacy`) until the compatibility gates below pass. Build-owned profiles stage a separate verified plugin directory without touching personal plugin folders:

| Profile              | Python plugin | Jupyter plugin | Native execution | Nuke Python editor actions |
| -------------------- | ------------- | -------------- | ---------------- | -------------------------- |
| `legacy`             | present       | present        | off              | Microsoft Python           |
| `bridge`             | absent        | present        | off              | Nuke Python                |
| `native`             | absent        | absent         | on               | Nuke Python                |
| `native-with-python` | present       | absent         | on               | Microsoft Python           |
| `minimal`            | absent        | absent         | pruned           | pruned                     |

Native notebook execution is enabled only in `native` and `native-with-python`. Nuke Python owns visible Python editor toolbar and context-menu actions only in `bridge` and `native`: `legacy` and `native-with-python` keep the Microsoft Python plugin as the visible action owner so actions are not duplicated, while `minimal` prunes optional native extensions. Explicit Nuke Python palette and Tools → Python commands stay available where the extension is installed.

Deleting a Core environment asks registered consumers about live work first. Active notebooks using that environment are listed in a confirmation warning with **Delete Anyway** / **Cancel** before the type-to-confirm deletion step; deletion does not stop unrelated processes.

Each profile also declares the provider plugins it requires: `legacy` requires `ms-python.python` and `ms-toolsai.jupyter`; `bridge` requires `ms-toolsai.jupyter`; `native-with-python` requires `ms-python.python`; `native` and `minimal` require neither. Staging and verification fail closed with a clear missing-provider error when the downloaded plugin tree lacks a required provider or a staged directory is verified under an incompatible profile, and staging does not write a success manifest for an incomplete profile. Every pinned compatibility provider retained by the profile must also match its exact manifest version and be present (including transitive providers such as `ms-python.debugpy`): download verification, staging, browser launch, Docker startup and packaged Electron runtime verification all enforce the same compatibility pins, so stale or incomplete plugin trees cannot pass one path only.

`yarn download:plugins` follows the selected profile (`NUKE_PLUGIN_PROFILE`, default `legacy`). Compatibility providers come from a tracked compatibility manifest that pins all eight Microsoft plugin IDs (Python, debugpy, Python environments and the Jupyter pack) to exact versions and Open VSX `.vsix` URLs; the downloader does not float transitive provider versions. `legacy` downloads both provider suites, `bridge` keeps only the Jupyter suite, `native-with-python` keeps only the Python suite, and `native`/`minimal` download only the built-in Theia pack and icon theme. Then build and start with a profile:

```sh
export NUKE_PLUGIN_PROFILE=native
yarn download:plugins
yarn build:browser
yarn --cwd applications/browser start
```

The start wrapper verifies the staged plugin tree and the generated `lib/extension-set.json` against the selected profile, and fails closed if a forbidden Microsoft plugin is still present, directly or through a dependency, if a profile-required provider is missing, or if the extension set is stale or mismatched. Docker startup validates both the baked plugin profile and the browser extension-set manifest, and Electron packaging validates the extension set for every profile including `legacy`. Unknown profile names fail with an actionable error instead of silently falling back to `legacy`. Staging refuses destinations inside or over the source tree, symlinked or unmarked non-empty destinations, and symlinked plugin directories, so a stale or shared download tree is never deleted by accident. Native kernels register only after a positive readiness response (`ready` and native execution enabled); pending, rejected or disabled readiness waits without registering.

`yarn ext:list` previews extension selection; `NUKE_EXTENSIONS` and `NUKE_EXCLUDE_EXTENSIONS` remain respected, and incompatible combinations (for example `minimal` with `NUKE_EXTENSIONS=all` or `native` without `nuke-notebook`/`nuke-python`, or `bridge` without `nuke-python`) fail with an explicit error. Never uninstall personal Microsoft Python/Jupyter plugins to try a profile; see the [migration guide](migration.md) for settings, launch.json, recovery copies and rollback.

## Interoperability gates

Removing `ms-toolsai.jupyter` from the default bundle requires both real JupyterLab round trips:

1. Create, run and save a notebook in JupyterLab, edit and run it in NukeIDE, then reopen and rerun it in JupyterLab.
2. Create, run and save a portable notebook in NukeIDE with a standard rich-output fallback, edit and run it in JupyterLab, then reopen it in NukeIDE. Repeat with optional Nuke metadata stripped.

Both directions must validate with `nbformat`, preserve untouched cell IDs, attachments, MIME alternatives and metadata semantically, and show no silent content loss. A headless client test supplements the UI checks and runs in a dedicated CI workflow that installs `jupyterlab`, `jupyter_server`, `nbclient`, `nbformat`, `jupyter_client` and `ipykernel` and fails if any interoperability test skips. Each platform and packaged shell has its own gate; an unresolved data-loss bug or a skipped platform keeps that target on its previous default.

## Workspace trust and passive output

Execution requires an explicit user gesture in a trusted workspace. Opening a notebook, rendering saved output, importing a saved view or duplicating a cell never executes code automatically. A file's own metadata or a filename cannot grant trust.

Untrusted workspaces allow passive viewing of text and bounded decoded images only: no kernel start, automatic workspace imports, setup, command links, executable HTML/JS or unprompted external loads. Live output is treated as untrusted too. Unknown MIME stays stored unchanged and inert, and a payload that exceeds size, pixel or node bounds falls back to a visible placeholder.

## Unsupported features

Remote Jupyter servers, non-Python execution, live widget interactivity, slide shows, notebook debugging and interactive windows keep compatibility options or a documented gap until measured parity exists. Non-Python notebooks remain editable with their metadata preserved, and their languages are never executed as Python.
