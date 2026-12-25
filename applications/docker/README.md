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

## Plugin profile

The image stages and verifies one plugin profile at build time. The default is
`native`: the build's standard `yarn download:plugins` downloads only the built-in
Theia pack and icon theme — including the built-in `.ipynb` serializer, notebook
renderers and Python grammar plugins — with no Microsoft providers. Select the
compatibility profile or another verified profile with the forwarded build arg,
for example `NUKE_PLUGIN_PROFILE=legacy docker compose -f applications/docker/compose.yml up --build`.
Explicit `legacy`/`bridge`/`native-with-python` builds download the pinned
compatibility manifest providers for their retained Microsoft suites through that
build arg, while `minimal` fetches only the built-ins. Stage validation rejects a
plugin tree outside the pinned inventory or missing a required provider.

The staged profile and the browser `lib/extension-set.json` are baked into the
image. Container startup runs `node ../../scripts/plugin-profiles.js check-runtime
--dir ../../plugins --extension-set ./lib/extension-set.json` from
`applications/browser` before Theia starts, checking the runtime `NUKE_PLUGIN_PROFILE` against both the
baked plugin manifest and the extension-set manifest. A mismatch or unknown
profile fails closed instead of silently loading the wrong providers or native
extensions, and stale/mismatched extension sets are rejected. A prebuilt image
cannot switch profiles through a runtime environment variable alone. To roll back
a deployed container to the `legacy` compatibility route, build and run an image with
`NUKE_PLUGIN_PROFILE=legacy` (which downloads and stages the pinned compatibility
providers) and keep the previous image available; a native-built image cannot switch
to legacy at runtime.

Build args `NUKE_EXTENSIONS` / `NUKE_EXCLUDE_EXTENSIONS` still control optional
extension pruning (forwarded by `compose.yml`); incompatible profile/extension
combinations fail at build time.

## What's inside

- **Stage 1 (build)** — `node:24-bookworm`: `yarn install`, `yarn build:browser`,
  profile-aware `yarn download:plugins`, then profile staging/verification and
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
