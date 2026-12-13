# Nuke FESTIM Documentation

Welcome to the `festim-studio` documentation. This extension is a graphical workbench for FESTIM finite-element hydrogen and tritium transport simulations inside NukeIDE. The durable artifact is a NukeIDE-owned `.nuke-festim` JSON project; the extension generates a standalone `model.py` because FESTIM exposes a Python API only.

## Current state

The extension ships the full project workflow: a frozen `0.1.0` schema, schema migration, state manager, JSON-RPC contract, pure Python exporter, twelve-template picker, save/open lifecycle, the thirteen-tab dashboard, guarded local runs (1 MPI process by default), heat-only and coupled heat/hydrogen modes, OpenMC tally/checkpoint handoff, same-mesh OpenFOAM field handoff, derived series and TDS fitting, an optional h_transport_materials browser, and NukeAI read/authoring capabilities. New projects start from a validated template or a blank state, open in the dashboard, and save as `.nuke-festim` files; generated `model.py` (plus `heat_model.py` / `coupled_model.py` for hydrogen heat and coupled cases; a heat-only case writes the heat script as `model.py`) remains an export, never the durable artifact.

## Choose your path

**I want to create or inspect a project**

→ Start with [Getting Started](user/getting-started.md) and [Coverage and Limitations](user/coverage.md).

**I want to develop or extend it**

→ Start with the [Developer Documentation](dev/index.md).

## Documentation structure

```text
docs/
├── README.md              # You are here
├── user/                  # End-user guides
│   ├── index.md
│   ├── getting-started.md
│   ├── simulation-dashboard.md
│   ├── tds-fitting.md
│   ├── openmc-handoff.md
│   ├── units.md
│   ├── accessibility.md
│   └── coverage.md
└── dev/                   # Developer guides
    ├── index.md
    ├── architecture.md
    ├── state-model.md
    ├── python-backends.md
    ├── testing.md
    └── ai-capabilities.md
```
