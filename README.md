# NukeIDE

[![CI](https://github.com/nukehub-dev/nuke-ide/actions/workflows/ci.yml/badge.svg)](https://github.com/nukehub-dev/nuke-ide/actions/workflows/ci.yml)
[![Docker](https://github.com/nukehub-dev/nuke-ide/actions/workflows/docker.yml/badge.svg)](https://github.com/nukehub-dev/nuke-ide/actions/workflows/docker.yml)
[![Latest release](https://img.shields.io/github/v/release/nukehub-dev/nuke-ide)](https://github.com/nukehub-dev/nuke-ide/releases)
[![License: BSD 2-Clause](https://img.shields.io/badge/License-BSD_2--Clause-blue.svg)](https://opensource.org/licenses/BSD-2-Clause)
[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-brightgreen)](https://nodejs.org/)

NukeIDE is an open-source IDE for nuclear simulation and engineering, built on the
[Theia](https://theia-ide.org/) platform. It brings CAD, neutronics, thermal-hydraulics,
finite-element transport, and CFD into one workspace — with native 3D visualization,
managed solver environments, and an AI assistant (NukeAI) that can inspect, explain,
and preview changes across all of them.

![NukeIDE workbench with the Nuke Tools sidebar and an OpenMC Studio project](docs/images/workbench.png)

## Studios at a glance

| Extension           | What it does                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **OpenMC Studio**   | No-code OpenMC modelling — CSG/DAGMC geometry, tallies, depletion, variance reduction, optimization, and runs, with real-physics starters (fusion TBR blanket, TRISO compact). |
| **FESTIM Studio**   | Finite-element hydrogen/tritium transport: 1D/3D permeation, heat, drift, interfaces, CAD/CFD field handoffs, and results — no `model.py` required.                            |
| **OpenFOAM Studio** | Guided foamForNuclear cases and structured OpenFOAM CFD (laminar, heated, fluid–solid) with streamed local/remote runs, engineering verification, and native field playback.   |
| **Nuke CAD**        | Parametric CAD with sketching, assemblies, drawings, DAGMC export, Gmsh meshing, and FEM handoffs.                                                                             |
| **Nuke Visualizer** | Native 3D/2D viewers for statepoints, tallies, meshes, DAGMC geometry, fields, and depletion output.                                                                           |
| **NukeAI**          | AI assistant with bounded, confirmation-gated tools across every studio — explain, diagnose, and preview edits with undo; works with your own provider/model.                  |
| **Nuke Core**       | Python environment management, package health checks and installs, toolchain registration, and the Nuke Tools sidebar launcher.                                                |
| **Nuke Docs**       | The full documentation set, readable in-IDE via **Help → Documentation**.                                                                                                      |

See the [extension catalogue](docs/extensions.md) for the complete list, including
optional/build-time-selectable extensions.

## Quick start

### Prerequisites

- **Node.js** >= 24.0.0
- **Yarn** 1.x (`>=1.7.0 <2`)
- **Python 3.13** for the tested backend profile (physics solvers such as OpenMC run in
  environments you select in the IDE; see [Installation](docs/installation.md))

### Browser application

```bash
git clone https://github.com/nukehub-dev/nuke-ide.git
cd nuke-ide
yarn                      # install dependencies and build all extensions
yarn download:plugins     # download native built-ins (no Microsoft providers)
yarn build:browser        # bundle the browser frontend
yarn start:browser        # serve on http://localhost:3000 (native profile default)
```

The default runtime profile is `native`: native notebook execution and Nuke Python editor actions, with no Microsoft providers staged. Standard `yarn download:plugins` downloads only the native built-ins — the Theia extension pack and icon theme, including the built-in `.ipynb` serializer, notebook renderers and Python grammar plugins — and no Microsoft Python/Jupyter providers. Downloads build and verify a complete isolated plugin tree (refusing symlinked plugin roots and incomplete entrypoints) before atomically replacing `plugins/`; only confirmed build-owned incompatible Microsoft providers are omitted, so unrelated entries stay and a failed download leaves the existing tree untouched. Each launch stages its own isolated plugin tree, so downloading another profile cannot disrupt an active IDE. For the explicit `legacy` compatibility route or a rollback build, download the pinned compatibility providers and launch with the matching profile:

```bash
NUKE_PLUGIN_PROFILE=legacy yarn download:plugins
NUKE_PLUGIN_PROFILE=legacy yarn start:browser
```

`yarn download:plugins --profile legacy` is equivalent; `bridge` and `native-with-python` use their own explicit profile downloads. Packaged Docker and Electron artifacts bake one profile: build them with `NUKE_PLUGIN_PROFILE=legacy` for a compatibility rollback and keep the previous artifact, as a packaged native app cannot switch profiles at runtime. See the [Notebook compatibility guide](extensions/nuke-notebook/docs/user/compatibility.md) and [Plugin profiles](extensions/nuke-notebook/docs/dev/profiles.md) for profile behavior, personal plugin conflicts, and build, staging and rollback details.

### Electron desktop application

```bash
yarn build:electron       # bundle the desktop frontend
yarn start:electron
```

### Docker (all-in-one)

```bash
docker compose -f applications/docker/compose.yml up --build
```

Then open the printed URL in your browser. The image bundles the IDE with its Python
backend environments and passes smoke tests in CI.

### Leaner builds

Extensions are optional at build time. The default `native` profile requires
`nuke-notebook` and `nuke-python`; include them in custom allow-lists or choose an
explicit compatible profile for builds that omit them. For example:

```bash
NUKE_EXTENSIONS=nuke-notebook,nuke-python,openmc-studio yarn build:browser
NUKE_EXCLUDE_EXTENSIONS=openfoam-studio yarn build:browser
NUKE_PLUGIN_PROFILE=legacy NUKE_EXTENSIONS=openmc-studio yarn build:browser
yarn ext:list             # preview the resolved extension set
```

## Documentation

In the IDE, open **Help → Documentation**. The same guides live in this repository:

- [Documentation index](docs/index.md)
- [Getting started](docs/getting-started.md)
- [Installation](docs/installation.md) — platform-specific setup and troubleshooting
- [Extension catalogue](docs/extensions.md)
- [Architecture](docs/architecture.md)

## Repository layout

- `applications/` — IDE shells: Theia browser app, Electron desktop app, Docker deployment.
- `extensions/` — custom Theia extensions; several ship Python backends under `python/`
  with pytest suites under `tests/python/`.
- `docs/` — product documentation, read natively in the IDE by `extensions/nuke-docs`.
- `tests/` — Playwright UI smoke tests and end-to-end fixtures.
- `resources/` — static assets (logos, preload templates, tips/quotes).
- `scripts/` — build and utility scripts (extension-set selection, screenshots, version bumps).
- `configs/` — shared TypeScript configuration.

## Development

The binding work contract for contributors (human and AI) is [AGENTS.md](AGENTS.md):
project conventions, per-extension contracts, and the pre-commit checks. In short:

```bash
yarn lint                 # formatting (prettier + ruff)
npx lerna run build       # compile all extensions
yarn test:python          # Python backend suites
yarn test:ts              # TypeScript unit tests
yarn test:ui              # Playwright GUI smoke (after yarn build:browser)
```

New to the codebase? Start with [Architecture](docs/architecture.md), then the
`docs/dev/` pages of the extension you are touching — they are the source of truth
for its contracts and workflows.

## Contributing

Issues and pull requests are welcome on [GitHub](https://github.com/nukehub-dev/nuke-ide/issues).
Please run the checks above before committing, and keep user-visible changes documented
in the owning pages under `docs/` or `extensions/*/docs/` in the same change.

## License

NukeIDE is released under the [BSD-2-Clause License](https://opensource.org/licenses/BSD-2-Clause).
