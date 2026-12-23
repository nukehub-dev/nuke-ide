# Compatibility and trust

## Standard files first

Nuke Notebook uses `.ipynb` (nbformat 4) as its only notebook format. There is no Nuke-specific suffix, sidecar, required kernel or conversion step. A saved Python notebook runs in a matching JupyterLab environment without NukeIDE; document required scientific packages or external datasets beside the notebook when needed.

Nuke-generated analysis inserts standard Markdown and code cells. Optional provenance and declared-parameter metadata is namespaced, versioned, non-secret and dispensable; removing it leaves a useful notebook with ordinary Python source. Third-party output MIME bundles are never rewritten just to add a fallback.

## Plugin profiles

Native native-extension selection and Open VSX plugin selection are independent. The shipped default keeps the existing Microsoft Python and Jupyter plugin baseline until the compatibility gates below pass. Build-owned profiles stage a separate verified plugin directory without touching personal plugin folders:

| Profile              | Python plugin | Jupyter plugin | Native execution | Nuke Python editor actions |
| -------------------- | ------------- | -------------- | ---------------- | -------------------------- |
| `legacy`             | present       | present        | off              | Microsoft Python           |
| `bridge`             | absent        | present        | off              | Nuke Python                |
| `native`             | absent        | absent         | on               | Nuke Python                |
| `native-with-python` | present       | absent         | on               | Microsoft Python           |
| `minimal`            | absent        | absent         | pruned           | pruned                     |

Native notebook execution is enabled only in `native` and `native-with-python`. Nuke Python owns visible Python editor toolbar and context-menu actions only in `bridge` and `native`: `legacy` and `native-with-python` keep the Microsoft Python plugin as the visible action owner so actions are not duplicated, while `minimal` prunes optional native extensions. Explicit Nuke Python palette and Tools → Python commands stay available where the extension is installed.

Deleting a Core environment asks registered consumers about live work first. Active notebooks using that environment are listed in a confirmation warning with **Delete Anyway** / **Cancel** before the type-to-confirm deletion step; deletion does not stop unrelated processes.

Each profile also declares the provider plugins it requires: `legacy` requires `ms-python.python` and `ms-toolsai.jupyter`; `bridge` requires `ms-toolsai.jupyter`; `native-with-python` requires `ms-python.python`; `native` and `minimal` require neither. Staging and verification fail closed with a clear missing-provider error when the downloaded plugin tree lacks a required provider or a staged directory is verified under an incompatible profile, and staging does not write a success manifest for an incomplete profile.

Run `yarn download:plugins`, then stage and start with a profile:

```sh
export NUKE_PLUGIN_PROFILE=native
yarn --cwd applications/browser start
```

The start wrapper verifies the staged plugin tree and fails closed if a forbidden Microsoft plugin is still present, directly or through a dependency, or if a profile-required provider is missing. Staging refuses destinations inside or over the source tree, symlinked or unmarked non-empty destinations, and symlinked plugin directories, so a stale or shared download tree is never deleted by accident. Native kernels register only after a positive readiness response (`ready` and native execution enabled); pending, rejected or disabled readiness waits without registering.

`yarn ext:list` previews extension selection; `NUKE_EXTENSIONS` and `NUKE_EXCLUDE_EXTENSIONS` remain respected, and incompatible combinations (for example `minimal` with `NUKE_EXTENSIONS=all` or `native` without `nuke-notebook`/`nuke-python`) fail with an explicit error.

## Interoperability gates

Removing `ms-toolsai.jupyter` from the default bundle requires both real JupyterLab round trips:

1. Create, run and save a notebook in JupyterLab, edit and run it in NukeIDE, then reopen and rerun it in JupyterLab.
2. Create, run and save a portable notebook in NukeIDE with a standard rich-output fallback, edit and run it in JupyterLab, then reopen it in NukeIDE. Repeat with optional Nuke metadata stripped.

Both directions must validate with `nbformat`, preserve untouched cell IDs, attachments, MIME alternatives and metadata semantically, and show no silent content loss. A headless client test supplements the UI checks. Each platform and packaged shell has its own gate; an unresolved data-loss bug or a skipped platform keeps that target on its previous default.

## Workspace trust and passive output

Execution requires an explicit user gesture in a trusted workspace. Opening a notebook, rendering saved output, importing a saved view or duplicating a cell never executes code automatically. A file's own metadata or a filename cannot grant trust.

Untrusted workspaces allow passive viewing of text and bounded decoded images only: no kernel start, automatic workspace imports, setup, command links, executable HTML/JS or unprompted external loads. Live output is treated as untrusted too. Unknown MIME stays stored unchanged and inert, and a payload that exceeds size, pixel or node bounds falls back to a visible placeholder.

## Unsupported features

Remote Jupyter servers, non-Python execution, live widget interactivity, slide shows, notebook debugging and interactive windows keep compatibility options or a documented gap until measured parity exists. Non-Python notebooks remain editable with their metadata preserved, and their languages are never executed as Python.
