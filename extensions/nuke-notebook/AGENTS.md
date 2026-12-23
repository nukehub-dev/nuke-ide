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
- Native execution UI activates for `native` and `native-with-python` profiles; `legacy`/`bridge` keep the existing Jupyter
  plugin route and `minimal` prunes optional native tools. See `docs/dev/native-controller.md` and `docs/dev/runtime.md`.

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
