# Plugin inventory

Developer contract for the single built-in Open VSX plugin inventory, verified downloads, isolated per-launch staging and packaged runtime validation. User-facing behavior, execution providers, trust boundaries and unsupported workflows live in [Compatibility and trust](../user/compatibility.md).

## Single built-in inventory

NukeIDE ships one plugin inventory defined by the root `package.json` `theiaPlugins` map and verified by `scripts/plugin-inventory.js`:

- `eclipse-theia.builtin-extension-pack` — the Theia built-in extension pack, including `vscode.ipynb` (the only `.ipynb` serializer), `vscode.builtin-notebook-renderers`, `vscode.python` (Python grammar) and the other built-in extensions the IDE expects.
- `pkief.material-icon-theme` — the icon theme.

There are no Microsoft Python/Jupyter compatibility providers, no compatibility pin manifest and no plugin profiles or profile selection. `scripts/plugin-inventory.js` explicitly rejects the retired Microsoft provider IDs and the `ms-python.`/`ms-toolsai.` namespaces everywhere: root pins, dependency closure, staged/deployed trees and declared dependency references. Those IDs stay in the plan's `excludeIds` so a cached extension pack cannot pull them back in through Theia's downloader. `scripts/plugin-inventory.js` is the single source of truth for the expected inventory, plugin identities, required entrypoints and inventory verification. The CLI is exposed as `yarn plugins:inventory` (`plan`, `verify`, `stage` or `check-runtime`). A staged or packaged plugin tree carries `.nuke-plugins.json` (schema 1) listing its deployed plugin IDs, excluded IDs and required IDs; `scripts/plugin-inventory.js` writes it during staging, and packaged/runtime validation checks it against the deployed directories.

Native notebook execution and Nuke Python are the only execution and visible editor-action providers:

- Native notebook kernels register only after a positive readiness response (`ready: true`); pending, missing-helper or failed/malformed readiness waits without registering.
- Missing native helpers (`helper-unavailable`) and rejected or malformed readiness probes (`error`) surface warnings with **Retry**; failed cells and session errors stay visible. There is no profile-disabled onboarding or compatibility-kernel route.
- Nuke Python always owns its visible editor actions when installed. Its commands, language providers, pytest Test Explorer controller, language-server commands and debugger actions are not gated by a plugin profile or `nukePython.toolsActive` context key.

## Download and atomic replacement

`yarn download:plugins` (`scripts/download-plugins.js` plus `scripts/plugin-inventory.js`) resolves only the pinned built-in inventory:

- It refuses symlinked or non-directory plugin roots before reading, writing or deleting anything.
- It seeds an isolated sibling directory from the existing tree without following symlinks, omitting only confirmed retired Microsoft provider directories and old marker files while preserving unrelated entries, including private project directories that contain a `package.json` and notes.
- It verifies the complete downloaded inventory before replacing `plugins/`: required built-ins, allowed plugin inventory (unexpected plugins fail), retired Microsoft provider exclusion, plugin manifest identities, `main`/`browser`/notebook-renderer entrypoints, declared dependency completeness (missing non-excluded dependencies fail; missing excluded IDs remain warnings) and symlink refusal at any depth.
- Only after every check passes is `plugins/` atomically swapped with the verified tree; the previous tree is kept as a backup and restored if the swap fails. A failed download or verification removes the isolated directory, leaves the existing shared tree untouched and never writes a success manifest.

## Isolated staging and safety

`scripts/start-with-isolated-plugins.js` backs both browser and Electron start scripts. Every launch stages and verifies a fresh, immutable per-launch plugin tree from the shared `plugins/` download through `scripts/plugin-inventory.js`, passes it to Theia as `--plugins=local-dir:...`, and removes only its own staging directory on exit or error. A later download or another launch can never mutate or disturb an active IDE. The wrapper refuses conflicting `--plugins`, `THEIA_DEFAULT_PLUGINS` or `THEIA_PLUGINS` sources, overlapping source/destination trees, destinations inside or over the source, symlinked or unmarked non-empty destinations, symlinked plugin directories at any depth, missing required plugins, retired Microsoft providers, plugins referencing one, missing non-excluded dependencies and plugins outside the pinned inventory. It validates the generated `lib/extension-set.json` manifest and fails closed when it is missing or malformed, and writes no success manifest for an incomplete tree.

Staging tools only create and clean build-owned directories. They never delete, move or edit personal plugin folders.

## Electron packaging and shared development

The Electron plugin environment is owned by `applications/electron/scripts/electron-main.js` and `electron-plugin-runtime.js` (no generated-file patching):

- Packaged apps read `resources/app/plugins/.nuke-plugins.json`, set `THEIA_DEFAULT_PLUGINS` to the packaged directory and verify the deployed plugin tree with the packaged shared `plugin-inventory.js`, including the manifest's excluded dependency IDs. A missing or invalid manifest, missing required plugin, missing non-excluded dependency, retired Microsoft provider, manifest/tree mismatch, symlink, or empty, partial or unverifiable tree fails closed. Packaged apps do not read a plugin profile or accept runtime profile overrides.
- `yarn stage:plugins`, `dist` and `dist:dir` stage `plugins/` into `applications/electron/.plugins-staged` through `scripts/stage-electron-plugins.js`, which validates the generated Electron `lib/extension-set.json` manifest and stages the verified built-in inventory. Missing or malformed manifests fail closed. electron-builder copies `.plugins-staged` to `resources/app/plugins` and includes `plugin-inventory.js` and `extension-catalog.js` under `resources/app/scripts`.
- Development launches receive the isolated per-launch tree from the start wrapper and skip adding shared checkout plugins. Direct shared development verifies the shared checkout plugin tree's actual plugin identities and completeness against the adjacent repo package when present, and fails closed on empty, partial or unverifiable directories instead of defaulting them.

## Docker and CI

Docker builds one image containing the verified built-in plugin inventory and generated browser extension-set manifest. The Dockerfile runs `yarn download:plugins`, stages and verifies the tree with `scripts/plugin-inventory.js` (writing `.nuke-plugins.json`), replaces `plugins/` with that staged tree and checks `plugins/.nuke-plugins.json`. Container startup runs `node ../../scripts/plugin-inventory.js check-runtime --dir ../../plugins --extension-set ./lib/extension-set.json` from `applications/browser`, validating the baked plugin inventory and extension-set manifest and failing closed before Theia starts. There is no profile build arg or runtime environment override.

`.github/workflows/docker.yml` builds and smoke-tests the single image with no profile matrix and archives one resolved-dependency snapshot. CI plugin caches key off `package.json` and `scripts/plugin-inventory.js` with no profile dimension and no restore-key fallbacks.

## Extension selection and minimal builds

Plugin inventory is independent of extension selection and has no profiles. Minimal builds use the standard extension selector: `NUKE_EXTENSIONS=none yarn build:browser` or `yarn build:electron` excludes every optional extension and bundles only the required `nuke-core` and `nuke-essentials` extensions. `NUKE_EXTENSIONS=all` includes every optional extension, including the opt-in `nukelab-integration`; explicit allow-lists and `NUKE_EXCLUDE_EXTENSIONS` behave as before, and `none` cannot be combined with other names. `yarn ext:list` previews the resolved set; the generated `lib/extension-set.json` controls docs navigation/search and packaged runtime validation. Docker exposes the same `NUKE_EXTENSIONS` and `NUKE_EXCLUDE_EXTENSIONS` build args. See [Installation](../../../../docs/installation.md#selecting-extensions-at-build-time).

## Personal Python and Jupyter plugins and rollback

NukeIDE never deletes or edits personal plugin folders; staging uses build-owned isolated directories. Personally installed Microsoft Python/Jupyter extensions are left untouched. If a personal extension overlaps Nuke Notebook or Nuke Python (for example duplicate editors, commands or kernels), disable it in NukeIDE's extensions view for that workspace and keep it for other editors or workspaces. There is no profile switch that installs bundled compatibility providers: keep or use the previous released NukeIDE artifact for rollback when those removed providers are needed, and use external JupyterLab on the same `.ipynb` files for unsupported workflows.
