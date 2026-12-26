# NukeIDE Docker

All-in-one container for NukeIDE: the Theia browser IDE plus the `ide`
conda environment with every Python backend the extensions need
(OpenMC, headless VTK converters, gmsh/OCP/pythonocc-core CAD toolchain, DAGMC).

## Quick start

```bash
docker compose -f applications/docker/compose.yml up --build
```

Then open http://localhost:3000.

Or via the root package scripts:

```bash
yarn docker:build
yarn docker:up
```

## Plugin inventory and extension selection

The image stages and verifies the default built-in plugin inventory at build
time. Standard `yarn download:plugins` downloads only the built-in Theia pack
and Material icon theme — including the built-in `.ipynb` serializer
(`vscode.ipynb`), Python grammar (`vscode.python`), notebook renderers
(`vscode.builtin-notebook-renderers`) and icon theme
(`pkief.material-icon-theme`). No Microsoft Python or Jupyter compatibility
providers are downloaded or pinned. The verified tree is baked into `plugins/`
with a `.nuke-plugins.json` manifest (schema 1) listing the deployed plugin IDs.

The browser `lib/extension-set.json` manifest is baked into the image as well.
Container startup runs `node ../../scripts/plugin-inventory.js check-runtime
--dir ../../plugins --extension-set ./lib/extension-set.json` from
`applications/browser` before Theia starts, validating the baked plugin
inventory against the deployed plugin directories and verifying the
extension-set manifest. A missing, stale, or mismatched inventory or extension
set fails closed instead of silently loading unexpected plugins or native
extensions.

Optional extensions are selected at build time with `NUKE_EXTENSIONS` /
`NUKE_EXCLUDE_EXTENSIONS`, forwarded by `compose.yml`. By default every
optional extension is bundled except `nukelab-integration`. Use
`NUKE_EXTENSIONS=none` for a minimal build containing only the required
`nuke-core` and `nuke-essentials` extensions, for example
`NUKE_EXTENSIONS=none docker compose -f applications/docker/compose.yml up --build`,
or `NUKE_EXTENSIONS=all` to include `nukelab-integration`. Unknown extension
names and `none` combined with other extension names fail at build time.

There is no runtime plugin profile switch: the plugin inventory and extension
set are baked into the image. To roll back, run a previous release image
artifact. Workflows that relied on the removed Microsoft compatibility
providers should use an external JupyterLab server or run a previous release
artifact that still bundled those providers.

## What's inside

- **Stage 1 (build)** — `node:24-bookworm`: `yarn install`, `yarn build:browser`,
  `yarn download:plugins`, then plugin inventory staging/verification and
  runtime validation wiring.
- **Stage 2 (runtime)** — `condaforge/miniforge3` with the `ide` conda env
  (`environment.yml`): Python 3.13, Node 24, OpenMC, VTK,
  gmsh, OCP, `pythonocc-core` (`OCC`), pydagmc/moab, and
  build123d (pip-installed `--no-deps` by the Dockerfile with nuke-cad's OCP
  7.9 alias shim — see the CAD comment in `environment.yml` for why it is
  not a conda dependency). CadQuery is optional and is not bundled; install it
  separately if you need CadQuery scripts. VTK runs headless (`QT_QPA_PLATFORM=offscreen`,
  `VTK_USE_OFFSCREEN=1`); the IDE's native three.js viewers render the
  converted XML VTK client-side, so no server-side rendering stack ships.

The IDE's environment auto-detection finds the `ide` conda env because it
satisfies all package requirements — no in-container configuration needed.

## Workspace

`compose.yml` mounts `./workspace` (next to the compose file) to
`/root/workspace` in the container so your projects persist across rebuilds,
and a named volume (`nuke-ide-config`) to `/root/.nuke-ide` so IDE settings
survive container recreation.

## Nuclear data (real OpenMC runs)

The bundled pytest suite and most IDE features work without nuclear data, but
running an actual OpenMC simulation needs a cross-section library. Mount it
and set `OPENMC_CROSS_SECTIONS` — both lines are present, commented, in
`compose.yml`:

```yaml
- /path/to/nndc_hdf5:/data/nndc_hdf5:ro
# environment:
#   OPENMC_CROSS_SECTIONS: /data/nndc_hdf5/cross_sections.xml
```

## Notes

- The first build is slow (conda downloads VTK/OpenCASCADE; Theia
  bundles the browser app). Subsequent builds reuse cached layers.
- The Electron desktop app is not part of this image — Docker support targets
  the browser application only. Dev-only npm packages (electron, lerna,
  typescript, …) are pruned from the image to keep it lean.
