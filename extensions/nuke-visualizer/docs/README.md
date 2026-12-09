# Nuke Visualizer Documentation

Welcome to the `nuke-visualizer` documentation. This extension provides advanced 3D and 2D visualization for nuclear engineering data inside NukeIDE.

## 📖 Choose Your Path

### 👤 I want to use the visualizer

→ Start with [**User Documentation**](user/index.md)

Covers everything from opening your first DAGMC file to analyzing OpenMC statepoints, plotting cross-sections, and inspecting geometry hierarchies.

### 🛠️ I want to develop or extend it

→ Start with [**Developer Documentation**](dev/index.md)

Covers architecture, shared services, RPC protocols, DI wiring, and how to add new visualization plugins.

### 🔧 I ran into a problem

→ Jump to [**Troubleshooting**](user/troubleshooting.md)

---

## Quick Overview

**Nuke Visualizer** is a plugin-based visualization framework with two built-in plugins:

| Plugin              | What It Visualizes                                                    | File Types                                                                                                                                                      |
| ------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Base Visualizer** | 3D meshes, DAGMC geometry, VTK data                                   | `.h5m`, `.vtk`, `.vti`, `.step`, `.stp`, `.brep`, `.msh`, `.stl`, `.ply`, `.obj`, `.e`, `.exo*`                                                                 |
| **OpenMC**          | Monte Carlo results, tallies, cross-sections, depletion, output files | `statepoint*.h5`, `openmc_simulation_n<N>.h5`, `geometry.xml`, `materials.xml`, `depletion_results.h5`, `tracks.h5`, `collision_track*.h5`, `weight_windows.h5` |

---

## Documentation Structure

| Guide           | Start here                      | What it covers                                                                           |
| --------------- | ------------------------------- | ---------------------------------------------------------------------------------------- |
| User guide      | [User index](user/index.md)     | Native viewers, OpenMC statepoint/tally/depletion views, AI recipes, and troubleshooting |
| Developer guide | [Developer index](dev/index.md) | Viewer architecture, shared services, plugin contracts, and the output-viewer API        |

---

## Maintenance Note

API reference is **not duplicated** in these docs. Instead:

- Key interfaces and services have enhanced **JSDoc** in the source code.
- Developer docs explain **concepts and patterns**, then link directly to source files.
- User docs describe **workflows and UI actions**, which stay stable even when internal APIs change.
