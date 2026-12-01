# Nuke FESTIM Extension

No-code graphical workbench for FESTIM finite-element hydrogen and tritium transport simulations inside NukeIDE. The durable artifact is a NukeIDE-owned `.nuke-festim` JSON project schema; the extension generates a standalone `model.py` (FESTIM exposes a Python API only and ships no declarative file format to round-trip).

## Current State

Installable extension with the full FESTIM workflow:

- **Project schema** (`src/common/festim-state-schema.ts`) — typed `FestimState` with mesh, subdomains, materials, species, reactions, sources, initial conditions, boundary conditions, temperature, solver settings, exports, enclosures, interfaces, drift terms, and heat/coupled problem sections, plus `createDefaultFestimState()` and `validateFestimState()`.
- **Project lifecycle** — New Project opens a validated template picker (1D TDS, permeation barrier, ARC blanket, simple permeation, heat transfer, pumped interspace, advection-diffusion, microstructure 2D, 3D layered component, 3D monoblock, first-wall benchmark, blank), Open loads `.nuke-festim` files, and Save/Save As persist the project.
- **Schema migration** (`src/common/festim-state-migration.ts`) — `migrateProjectFile()` / `normalizeProjectFile()` with an empty step table so later schema bumps are no-ops until code lands.
- **State manager** (`src/browser/festim-state-manager.ts`) — deep-copy access, granular change events, dirty/project-path/active-project tracking, and backend-delegated validation.
- **RPC contract** (`src/common/festim-protocol.ts`) — `FestimBackendService` (`validate`, `generateModelPy`, `runCase`, `cancelJob`, `fitCase`, `fitCaseProgress`, `healthCheck`, `listHtmMaterials`, `listHtmProperties`, `getHtmMaterialCard`, `previewOpenMcHandoff`, `applyOpenMcHandoff`) over `/services/festim-studio`.
- **Python exporter** (`src/browser/script-generator/python-exporter.ts`) — pure `FestimPythonExporter.generate()` emitting standalone FESTIM scripts.
- **Run modes** — continuous/discontinuous hydrogen, standalone heat-only, steady heat handoff, and coupled heat + hydrogen, with per-run artifacts and a checkpoint restart.
- **Results** — export summary, bounded derived series and a multi-series chart, run comparison, TDS fitting, and portable Markdown/JSON run reports.
- **Material library** — optional `h_transport_materials` browser with explicit property picks, canonical units, and citations; the curated Fusion library stays the offline default.
- **Run command** (`src/common/festim-run-command.ts`) — pure `buildFestimRunCommand()` with `mpirun -np N` wrapping and serial result guards.
- **Dependencies** (`src/common/packages.json`) — `core` and `health` package groups consumed by health checks and environment validation.

## Dependencies

- `nuke-core` — Python environment management
- `nuke-essentials` — UI components and theming
- `nuke-visualizer` — 3D preview and output viewers
- `@theia/core`, `@theia/editor`, `@theia/filesystem`, `@theia/navigator`, `@theia/process`, `@theia/workspace` — Theia platform
- Python: the FESTIM 2.2 line, DOLFINx, and h5py; optional `scipy` for TDS fitting and `h-transport-materials` (pip) for the material browser

## License

BSD-2-Clause
