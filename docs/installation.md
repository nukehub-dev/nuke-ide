# Installation

This page covers how to install NukeIDE from source.

## Prerequisites

| Tool    | Version      | Purpose                                                 |
| ------- | ------------ | ------------------------------------------------------- |
| Node.js | >= 24.0.0    | Theia frontend and build tooling                        |
| Yarn    | >= 1.7.0 < 2 | Package manager (monorepo hoisting)                     |
| Python  | 3.13         | Tested backend profile; OpenMC 0.16 needs 3.12 or newer |
| Git     | any          | Cloning the repository                                  |

Optional but recommended:

| Tool          | Purpose                                                                |
| ------------- | ---------------------------------------------------------------------- |
| OpenMC        | Monte Carlo simulations (required for OpenMC Studio; 0.15.3 or 0.16.x) |
| DAGMC         | Faceted geometry workflows                                             |
| Conda / Mamba | Python environment management                                          |

### Nuke CAD Python toolchain

The nuke-cad extension (parametric CAD / meshing / FEM) needs these packages
in the active Python environment; the Nuke Tools environment health check
reports them as required or optional:

| Package                                                             | Required | Purpose                                                                 |
| ------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------- |
| OCP (`ocp=7.9.3.1`)                                                 | yes      | OpenCASCADE B-rep kernel bindings                                       |
| `build123d==0.9.1`                                                  | yes      | Script-based geometry authoring (install `--no-deps`)                   |
| `gmsh` (`python-gmsh`)                                              | yes      | DAGMC imprint/merge and tetrahedral meshing                             |
| `svgpathtools`, `svgelements`, `anytree`, `ezdxf`, `trianglesolver` | yes      | build123d script dependencies                                           |
| `ocpsvg==0.6.0`, `py-lib3mf`                                        | yes      | build123d SVG and 3MF import/export helpers                             |
| `ipython<9`                                                         | yes      | Script-mode introspection helpers                                       |
| `cadquery`                                                          | optional | CadQuery script support (not bundled; install separately)               |
| `meshio`                                                            | optional | CalculiX/VTK mesh export                                                |
| `netCDF4`                                                           | optional | ExodusII mesh export                                                    |
| `scipy`                                                             | optional | Voronoi seeds for the 2D microstructure generator                       |
| `shapely >= 2.0,<3`                                                 | optional | Polygon clipping/shrinking for the 2D microstructure generator          |
| `moab` + `h5py`                                                     | optional | DAGMC `.h5m` export (`moab` wheels are on the index below)              |
| `netgen` / `ngsolve`                                                | optional | Alternative meshing engine (conda-forge `ngsolve` preferred; see below) |

```bash
conda install -c conda-forge "ocp=7.9.3.1" python-gmsh meshio netcdf4 \
    svgpathtools svgelements anytree ezdxf trianglesolver "ipython<9" \
    scipy "shapely>=2.0,<3"
pip install --no-deps "build123d==0.9.1" "ocpsvg==0.6.0"
pip install py-lib3mf
pip install moab --extra-index-url https://shimwell.github.io/wheels
```

In a plain pip/venv environment:

```bash
pip install "cadquery-ocp<7.9" gmsh meshio netCDF4 h5py \
    svgpathtools svgelements anytree ezdxf trianglesolver "ipython<9" py-lib3mf \
    scipy "shapely>=2.0,<3"
pip install --no-deps "build123d==0.9.1" "ocpsvg==0.6.0"
```

Never mix pip `cadquery-ocp` into a conda OCP environment — it replaces conda's
OCCT binaries and breaks the stack (see below).

All required packages above are preinstalled in the Docker image. CadQuery is
optional and is not bundled; install it separately if you need CadQuery
scripts. The FEM analysis panel additionally needs the external `ccx` (CalculiX)
executable on `PATH` or pointed to with `NUKE_CCX` — it is not a Python
package.

### Notebook and Python tooling runtime

Nuke Notebook and Nuke Python follow the interpreter selected in Nuke Core. The
full Docker/CI environment installs the supported runtime lines, including the
optional per-target `debugpy` debugger and `jedi` completion helper below; a
selected target can preview and install missing notebook support explicitly.

| Package                             | Supported line  | Purpose                                                     |
| ----------------------------------- | --------------- | ----------------------------------------------------------- |
| `ipykernel`                         | `>=6.29,<8`     | Local Python kernel launched by the notebook helper         |
| `jupyter-client` (`jupyter_client`) | `>=8,<9`        | Kernel supervision, messaging and cleanup in Nuke Notebook  |
| `ipython<9`                         | `>=8,<9`        | Interactive runtime; kept below 9 for CAD/FESTIM parity     |
| `pytest`                            | `>=7,<9`        | Explicit Python test discovery and execution                |
| `ruff`                              | current release | Python formatting and lint diagnostics                      |
| `debugpy`                           | `>=1.8,<2`      | Optional launch debugging for standalone Python files       |
| `jedi`                              | `>=0.18,<1`     | Optional target-specific Python completion/hover/definition |

```bash
conda install -c conda-forge ipykernel jupyter_client "ipython<9" pytest ruff "debugpy>=1.8,<2" "jedi>=0.18,<1"
# or, inside a plain venv selected for a notebook:
python -m pip install "ipykernel>=6.29,<8" "jupyter-client>=8,<9" "ipython<9" "debugpy>=1.8,<2" "jedi>=0.18,<1"
```

Nuke Notebook never starts a kernel or installs dependencies on open. Nuke
Python and notebook execution stay optional: excluding `nuke-notebook` does
not affect Python file tools, and excluding both does not affect CAD, OpenMC
or FESTIM backends. Native notebook execution and Nuke Python are the only
runtime providers (there are no plugin profiles); see the
[Notebook compatibility guide](../extensions/nuke-notebook/docs/user/compatibility.md),
[Plugin inventory](../extensions/nuke-notebook/docs/dev/plugin-inventory.md)
and the [Python tools guide](../extensions/nuke-python/docs/user/python-tools.md).

### FESTIM Studio Python toolchain

FESTIM Studio uses the FESTIM 2.2 line, DOLFINx, and h5py from the selected
environment; the extension's `packages.json` and the [FESTIM user guide](../extensions/festim-studio/docs/user/simulation-dashboard.md)
document the supported ranges and checks. Optional extras:

| Package                 | Install                                                                | Purpose                               |
| ----------------------- | ---------------------------------------------------------------------- | ------------------------------------- |
| `scipy`                 | conda/pip                                                              | TDS fitting (`Results → Fit…`)        |
| `h-transport-materials` | `python -m pip install "h-transport-materials>=0.18,<0.19"` (pip only) | Browse/import upstream material cards |
| `foam2dolfinx`          | `python -m pip install --no-deps "foam2dolfinx>=1.1,<1.2"` (pip only)  | Same-mesh OpenFOAM CFD field import   |

The Docker image includes all three. Install `foam2dolfinx` with `--no-deps` so pip cannot replace the environment's conda `fenics-dolfinx`/`pyvista`/`vtk` stack with pip wheels. A local environment can omit them; the UI
reports the missing optional package without failing the core FESTIM health
check. The CFD import additionally needs DOLFINx 0.9 or newer; FESTIM itself
supports the 0.8 line, so the dialog reports the older stack with an upgrade
finding instead of trying to read the case.

### OpenFOAM Studio / foamForNuclear toolchain

OpenFOAM Studio targets the **foamForNuclear (FFN) `v2512`** Python API on
**ESI/OpenCFD OpenFOAM `v2606`**. This is a source-install path: foamForNuclear
is not published on PyPI, and the Docker image does not bundle the
FFN/OpenFOAM runtime yet.

1. Open **Case → Environment → OpenFOAM toolchain → Manage toolchains** and
   choose **Install in terminal** (or **Copy install command** for a manual
   shell), with the Python environment selected in **Settings → Nuke Utils**. It
   installs ESI OpenFOAM `v2606`, foamForNuclear, GeN-Foam, and OFFBEAT under
   NukeIDE's machine-local root and needs `git`, `curl`, `tar`, a C++ compiler,
   and `make`:

   ```bash
   bash extensions/openfoam-studio/python/install_openfoam_toolchain.sh --python "/path/to/nuke/bin/python"
   ```

   The toolchain dialog's **Copy install command** copies the extension's
   absolute installer path, so it works without a source-checkout working
   directory.
   Everything lives under `~/.nuke-ide/toolchains/openfoam-studio`; removing
   that directory removes the managed OpenFOAM and FFN source trees. Upstream
   declares `v2512` in `pythonapi/pyproject.toml` but publishes no Git release
   tags, so the installer pins the foamForNuclear checkout to a specific
   commit instead of following the default branch; set `FFN_REF` to a
   branch, tag, or commit to install a different ref. The script supports
   Linux, macOS, and WSL; native Windows is not supported.

2. Register the managed tree in **Case → Environment → OpenFOAM toolchain →
   Manage toolchains** or **Nuke Tools → Environment → OpenFOAM Toolchains**: choose
   `$HOME/.nuke-ide/toolchains/openfoam-studio/src/OpenFOAM-v2606/etc/bashrc`,
   then **Validate** and pin it per project or globally. Another OpenFOAM line
   is reported as a blocking mismatch.

3. To use an OpenFOAM tree you already built, pass
   `--openfoam-root /path/to/OpenFOAM-v2606` to the installer; the download and
   OpenFOAM build steps are skipped. Registration still points at that tree's
   `etc/bashrc`.

4. `mpirun` is optional. Without MPI, keep **MPI processes** at 1; the
   dashboard disables parallel process counts and reports serial-only runs.

**OpenFOAM Studio → Check environment** reports the interpreter,
foamForNuclear version, `WM_PROJECT_VERSION`, the OpenFOAM flavour, the
`GeN-Foam` executable, `foamlib`, and `mpirun`. foamForNuclear, GeN-Foam,
OFFBEAT, and OpenFOAM are **GPL-3.0**; redistributing a bundled runtime carries
the corresponding source and notice obligations. See the
[OpenFOAM Studio user guide](../extensions/openfoam-studio/docs/user/getting-started.md).

### Dedicated dev/test environment

CI and the Docker image run the Python suites in the full `ide` environment
from `applications/docker/environment.yml` (Python 3.13, OpenMC, VTK, and the
CAD toolchain). To reproduce it locally:

```bash
conda env create -f applications/docker/environment.yml
SP="$HOME/.conda/envs/ide/lib/python3.13/site-packages"
cp extensions/nuke-cad/python/ocp_compat.py "$SP/ocp_compat.py"
echo 'import ocp_compat; ocp_compat.install_build123d_import_hook()' > "$SP/_nuke_ocp79.pth"
"$HOME/.conda/envs/ide/bin/pip" install --no-deps "build123d==0.9.1" "ocpsvg==0.6.0"
"$HOME/.conda/envs/ide/bin/pip" install pytest pytest-cov
```

The OCP pin matters: build123d 0.9.1 and nuke-cad's compatibility shim target
the OCP 7.9 line. OCP 7.9 removed the `TopoDS.*_s` downcast statics that
build123d expects, so the Docker image and nuke-cad install the pure-Python
build123d package with `--no-deps` and re-attach those aliases through
`extensions/nuke-cad/python/ocp_compat.py` (activated image-wide by a
site-packages `.pth` hook). Never install a conda `build123d`: it tracks a
different OCP flavor and conflicts with this stack. Install `build123d` and
`ocpsvg` with `--no-deps` so pip cannot replace conda's `ocp`.

Keep netgen out of this env. Conda netgen and conda OCP register the same
OCCT types with pybind11 in one process ("type gp_Pnt is already registered!"
in either import order), and the pip `ngsolve` wheel dumps its own OCCT .so
files into the env's `lib/`, clobbering conda's occt (the OCP stack then fails
to import with undefined-symbol errors). Run netgen engine tests in a separate
pip-OCP env instead — pip `cadquery-ocp` and pip `ngsolve` coexist fine.

## Clone and Install

```bash
# Clone the repository
git clone https://github.com/nukehub-dev/nuke-ide.git
cd nuke-ide

# Install dependencies and build all workspaces
yarn

# Download the built-in plugin inventory (no Microsoft providers)
yarn download:plugins
```

Standard `yarn download:plugins` installs only the pinned built-in Theia extension pack and icon theme, including the built-in `.ipynb` serializer, notebook renderers and Python grammar plugins; no Microsoft Python/Jupyter providers or plugin profiles are included. Downloads run in an isolated sibling directory and verify the complete inventory (required built-ins, entrypoints, allowed plugins and symlink refusal) before atomically replacing `plugins/`; a failed or incomplete download leaves the existing tree untouched, unrelated non-plugin entries are preserved and symlinked plugin roots are refused. Each launch stages its own isolated plugin tree, so a later download cannot disturb an active IDE.

Native notebook execution and Nuke Python are the only execution and editor-action providers. If you need the removed Microsoft compatibility providers, keep or use a previous released NukeIDE artifact for rollback; unsupported Jupyter workflows open in external JupyterLab on the same `.ipynb` files. See [Notebook compatibility](../extensions/nuke-notebook/docs/user/compatibility.md) and [Plugin inventory](../extensions/nuke-notebook/docs/dev/plugin-inventory.md) for plugin, personal-extension and rollback details.

The `yarn` command will:

1. Install root dependencies
2. Hoist shared packages
3. Run `lerna run prepare` to compile all extensions (the applications are bundled separately)

## Workspace settings

NukeIDE reads workspace settings, tasks, launch configurations and snippets from `.nuke-ide/` instead of `.theia/`. `.vscode/` remains a secondary location and `.vscode/launch.json` files are still recognized. Existing `.theia/settings.json` files are not copied automatically, so move values you still need into `.nuke-ide/settings.json` by hand.

Common settings:

| Setting                   | Purpose                                                         |
| ------------------------- | --------------------------------------------------------------- |
| `nuke.pythonPath`         | Selected workspace Python interpreter (absolute path preferred) |
| `nuke.python.arguments`   | Structured argv list passed to **Run Python File**              |
| `nuke.notebook.interface` | `workbench` (default) or explicit `classic` notebook interface  |
| `files.autoSave`          | Save policy used by notebook and Python workflows               |
| `python.*`                | Left untouched for personally installed Python extensions       |

For example, opt out of Workbench for one workspace by setting `"nuke.notebook.interface": "classic"` in `.nuke-ide/settings.json` and reopening the notebook. Personal user settings stay outside the workspace; do not paste workspace-specific interpreter paths into user settings when a project should use its own environment. See [Notebook compatibility](../extensions/nuke-notebook/docs/user/compatibility.md) for interface fallback and native execution, [Plugin inventory](../extensions/nuke-notebook/docs/dev/plugin-inventory.md) for plugin build/staging, and [Python tools](../extensions/nuke-python/docs/user/python-tools.md#debugging) for launch configuration details.

## Running

### Docker (all-in-one)

A ready-to-use image with the browser IDE and the full Python backend
environment (`ide` conda env: OpenMC, headless VTK converters, CAD toolchain) is
available:

```bash
docker compose -f applications/docker/compose.yml up --build
```

Then open `http://localhost:3000`. See `applications/docker/README.md` for details.

### Browser Application

The start scripts serve the built application bundle, so bundle first (the extension compile from the initial `yarn` alone is not enough):

```bash
yarn build:browser
yarn start:browser
```

By default the server listens on `http://localhost:3000`.

### Electron Application

```bash
yarn build:electron
yarn start:electron
```

## Building for Production

### Browser Bundle

```bash
yarn build:browser
```

Output goes to `applications/browser/lib/`.

### Electron Bundle

```bash
yarn build:electron
```

Output goes to `applications/electron/lib/`. `yarn build:electron:prod` additionally downloads the built-in plugin inventory first and builds in production mode. Packaged installers are a separate step: `yarn dist` (or `yarn package:electron`, which runs the production build first) writes them to `applications/electron/dist/`; Electron packaging validates the generated extension-set manifest and verified built-in plugin inventory before staging plugins into `.plugins-staged`. There is no plugin profile or profile override.

### All Extensions

```bash
npx lerna run build
```

## Selecting Extensions at Build Time

Optional extensions can be left out of a bundle via environment variables:

```bash
# Default: everything except the NukeLab-only nukelab-integration
yarn build:browser

# Everything, including nukelab-integration
NUKE_EXTENSIONS=all yarn build:browser

# Minimal build: only required nuke-core and nuke-essentials extensions
NUKE_EXTENSIONS=none yarn build:browser

# Bundle openmc-studio with the notebook/Python extensions
NUKE_EXTENSIONS=nuke-notebook,nuke-python,openmc-studio yarn build:browser

# Drop additional extensions from the default set
NUKE_EXCLUDE_EXTENSIONS=nuke-sysmon yarn build:browser
```

- `NUKE_EXTENSIONS` — comma-separated allow-list of optional extensions to bundle (`all` = every optional extension, `none` = no optional extensions, only required extensions).
- `NUKE_EXCLUDE_EXTENSIONS` — comma-separated deny-list applied to the default set (ignored when `NUKE_EXTENSIONS` is set).
- Unset: every extension is bundled except `nukelab-integration`, which only applies to NukeLab deployments and is opt-in.
- `NUKE_EXTENSIONS=none` is the minimal build: it excludes all optional extensions, including `nuke-notebook` and `nuke-python`, and cannot be combined with other extension names. There is no plugin profile switch.
- `nuke-core` and `nuke-essentials` are required and always ship. Local dependencies resolve automatically: selecting `openmc-studio`, `festim-studio`, or `openfoam-studio` pulls in `nuke-visualizer`; excluding `nuke-visualizer` also drops all three.
- Run `yarn ext:list` to preview the resolved set per app without building.

The same variables are exposed as Docker build args (also passed through by `compose.yml`):

```bash
NUKE_EXTENSIONS=all yarn docker:build
```

The selection only affects the bundled IDE; it does not change the Docker Python environment. Docker images and packaged Electron apps bake the single verified built-in plugin inventory (including the built-in `.ipynb` serializer, notebook renderers and Python grammar) and the generated extension-set manifest into the artifact. Startup validates the deployed plugin inventory and extension-set manifest and fails closed on a missing, stale or mismatched tree; there is no profile build arg or runtime switch. To roll back an installed deployment to a release that bundled the removed Microsoft compatibility providers, keep and run the previous packaged artifact.

## Troubleshooting

**`yarn` fails with engine errors**

> Make sure you're using Yarn classic (`1.x`) and Node.js >= 24.0.0.

**Plugins fail to download**

> Run `yarn download:plugins` again with a stable internet connection. The wrapper resolves the built-in plugin inventory, downloads into an isolated directory, verifies the complete inventory (required built-ins, entrypoints, allowed plugins and symlink refusal), and fails hard rather than ignoring errors or replacing an unverified tree. Standard `yarn download:plugins` fetches only the built-in inventory and atomically installs the verified tree after success; failed downloads leave the existing tree untouched. If an unexpected plugin directory in `plugins/` fails verification, remove only that directory and rerun; unrelated non-plugin entries are preserved automatically. Some Open VSX requests may time out.

**Python backends not found**

> Use the command `Nuke: Switch Environment` to select the correct Python interpreter. If OpenMC is missing, install it via `pip install openmc --extra-index-url https://shimwell.github.io/wheels` (or `conda install -c conda-forge openmc`).

**Visualizer reports missing `vtk`**

> The converter backends need `vtk` for VTK export (`conda install -c conda-forge vtk`); geometry extraction itself is numpy-only. Run the health check (`Visualizer: Run Health Check`) and follow the suggested install commands.

**Build errors in extensions**

> Run `npx lerna run build` from the root. If a single extension fails, navigate to it and run `yarn build` or `tsc` directly to see the error.
