# User Documentation

Welcome! This section explains what the FESTIM workbench can do: build 1D and multi-domain hydrogen-transport cases in the dashboard, generate `model.py`, run them locally (guarded MPI when more than one process is requested), and let NukeAI inspect and edit the case schema.

## Guides

| Guide                                            | What You'll Learn                                                                                                                         |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [Getting Started](getting-started.md)            | Open the dashboard, create a 1D permeation case, and run it end to end                                                                    |
| [Simulation Dashboard](simulation-dashboard.md)  | Walk through all thirteen tabs and the Results run/preview loop                                                                           |
| [TDS Fitting](tds-fitting.md)                    | Fit numeric case parameters to a measured TDS CSV, read the objective history, and apply the best values to a copy                        |
| [Display Units and Coordinate Systems](units.md) | Read and enter engineering units while state and codegen stay canonical; use the coordinate-system and CAD-unit guidance                  |
| [OpenMC Handoff](openmc-handoff.md)              | Import OpenMC tallies and checkpoint temperatures as a previewed, one-shot source/temperature update                                      |
| [Accessibility](accessibility.md)                | Keyboard navigation, focus and dialog behavior, screen-reader live regions, reduced motion, and audited limits                            |
| [Coverage and Limitations](coverage.md)          | The source of truth for FESTIM coverage: every FESTIM class and its status, with boundary notes for what is limited or outside the schema |

## Status

The dashboard authors the mesh, materials, species and reactions, sources and initial conditions, boundary conditions, temperature and heat, enclosures, interfaces, manifolds, solver settings, and exports. `model.py` (plus `heat_model.py`/`coupled_model.py` for hydrogen heat and coupled cases; a heat-only case writes the heat script as `model.py`) is generated from the `.nuke-festim` project and runs locally (1 MPI process by default, `mpirun -np N` above that); field files open in the native viewer, and derived CSVs feed the Results export summary, derived-series combinations, run comparison, and chart. NukeAI exposes read-only case inspection (`summarizeCase`, `validateCase`, `getRunStatus`, `diagnoseRun`) plus scoped authoring for materials, species, boundary conditions, settings, mesh, and enclosures, and — through `previewScopedChange`/`applyScopedChange` — sources, initial conditions, temperature, heat/coupled problems, drift terms, interfaces, manifolds, and exports (`preview*Change` returns a diff, `apply*Change` confirms and returns an undo token); the model never authors raw `model.py` or shell commands.
