# Getting Started with Nuke FESTIM

This guide walks through installing Nuke FESTIM and running your first 1D permeation case end to end: mesh, material, species and boundary conditions, solver settings, then a run with inventory CSVs and a `model.py` preview.

---

## Prerequisites

- NukeIDE with Nuke Core enabled (Python environment detection and health checks).
- A Python environment with the FESTIM stack. FESTIM runs on FEniCSx (DOLFINx) and MPI:

  | Package      | Notes                                                             |
  | ------------ | ----------------------------------------------------------------- |
  | `dolfinx`    | FEniCSx solver stack (`fenics-dolfinx`); conda-forge build        |
  | `festim`     | Hydrogen/tritium transport API that runs the generated `model.py` |
  | `scifem`     | FENiCSx finite-element helpers                                    |
  | `io4dolfinx` | Field-file writer (`.vtkhdf` output)                              |
  | `h5py` (MPI) | MPI-enabled build required for the field-file writer              |
  | `tqdm`       | Progress-bar backing                                              |

  Select the environment in Nuke Core (**Nuke: Switch Environment**), with **Tools → FESTIM Studio → Environment → Select Python Environment...**, from the **Environment** card in Results, or from the Nuke environment item in the status bar while the dashboard is open. The card also reports missing packages and offers **Install packages**, and it re-checks the new interpreter before Run re-enables. The dashboard resolves the interpreter through Nuke Core and never hard-codes one; a run reports a missing environment instead of failing silently.

---

## Open the FESTIM dashboard

1. Open the **Command Palette** (`Ctrl+Shift+P`).
2. Run **`nuke.festim.openDashboard`** (`Open FESTIM Dashboard`), or choose **Tools → FESTIM Studio → Open Dashboard**.
3. The dashboard opens in the main area. With no project loaded it shows the empty state and the **Starter templates** gallery:

   - Title: **No FESTIM project**
   - Actions: **Browse templates**, **Open project**, and **Create with AI** when NukeAI is installed
   - Cards: **1D TDS**, **Monoblock permeation**, **ARC blanket**, **Permeator probe**, **3D layered component**, **First-wall tile benchmark**

Hover and focus hints use shared tooltips; the dashboard scrolls natively, collapses tab labels to icon-only in narrow panels, and wraps the tab row so Results stays reachable.

---

## Create a project and Save As

Choose **Tools → FESTIM Studio → New Project** or run **`nuke.festim.newProject`**. The New Project dialog opens with **Blank project** selected by default and the six starter templates beside it. Pick a card, set the project name and any template parameters, then choose **Create Project**. With NukeAI installed, the header **Create with AI** button (the robot beside the plus) and the empty state's **Create with AI** button ask for the same name, path, and template in chat and create the project through the confirmed `nuke.festim.createProject` write. The dashboard opens the template on the Results tab (or Mesh for a blank project). Save it with **`nuke.festim.saveProject`** / **Tools → FESTIM Studio → Save Project**; the run working directory follows the saved file. The dashboard then shows thirteen tabs: **Mesh**, **Materials**, **Species & Reactions**, **Sources & ICs**, **Boundary Conditions**, **Drift**, **Temperature & Heat**, **Enclosures**, **Interfaces**, **Manifolds**, **Settings**, **Exports**, and **Results**. See [Simulation Dashboard](simulation-dashboard.md) for the tab-by-tab walkthrough. Enclosures, interfaces, and manifolds belong to the discontinuous (multi-domain) family and need dolfinx ≥ 0.11.

The six starter templates open already validated (the 1D cases are pinned to the FESTIM source commit with `FESTIM_TEMPLATE_REF`): **1D TDS** (tungsten wall with a trap, a 0.1 K/s ramp, and a desorption-flux export), **Monoblock permeation** (tungsten over EUROFER97), **ARC blanket** (cylindrical PbLi), **Permeator probe** (steady spherical pebble), **3D layered component** (bundled tetrahedral slab with tagged front/back surfaces), and **First-wall tile benchmark** (the same bundled slab in a transient outgassing case with a checked reference inventory curve). The picker edits the numeric parameters of the 1D cards before creation; the two 3D cards copy their bundled mesh into `<workspace>/festim-meshes/cad-component-3d/` when created. The dashboard edits every result just like any other case.

NukeAI can create the same projects with `nuke.festim.createProject`: pass a project name, a `.nuke-festim` path (absolute or workspace-relative), and an optional template id plus numeric parameters. It refuses a dirty active project, requires `replaceExisting: true` for a clean one, saves the new file through the backend, and adopts the project only after the save succeeds. Project creation is a confirmed write and is **not undoable**; a 3D template writes its bundled mesh first and cleans up files it created if the save fails. See [Simulation Dashboard](simulation-dashboard.md#nukeai-authoring) for the full AI flow.

A CAD mesh handoff imports through `nuke.festim.importCadMesh` (or Mesh → **From CAD**). With a `projectPath` the scaffold is saved and adopted clean; without one it opens as an unsaved project that still needs **Save As** before a run. The scaffold intentionally carries missing-material/boundary-condition findings as warnings, so review them before running. A CAD surface whose region-manifest role is `interface` becomes an LTE penalty interface between its two volume tags, switches the scaffold to the discontinuous family, and is not added as a boundary surface; name per-volume boundary surfaces (`front`/`back`) in the manifest so boundary conditions stay assignable. A discontinuous scaffold exports one field file and one inventory per volume; open the volume you want in the native viewer.

With NukeAI installed, **Create a 3D case from CAD** in the dashboard’s Ask AI menu can run the whole handoff through one confirmed `nuke.festim.createProjectFromCad` capability: it meshes the saved CAD document with nuke-cad’s **Mesh for FESTIM**, then builds, saves, and adopts the tagged scaffold at the `.nuke-festim` path you choose. It is one confirmation with two internal steps, not an atomic transaction. A mesh failure creates no FESTIM project; if the mesh and handoff succeed but the project save fails, the mesh files stay on disk, no project is adopted, and the previous project is unchanged. A dirty saved CAD document is refused unless you explicitly allow saving it first (`saveDirty: true`); the flow never opens a save dialog. Without nuke-cad, the chat falls back to exporting the handoff and importing it from the Mesh tab.

### 3D first-wall benchmark

The **First-wall tile benchmark** card builds the 0.5 mm W over 1.5 mm EUROFER97 slab, initializes `1e20 H/m³` uniformly, holds both faces at zero concentration, and runs a 20 s transient with a fixed 0.5 s step. It exports the armour inventory (`benchmark_armour_inventory.csv`) and the front-surface flux (`benchmark_front_flux.csv`). The reference inventory curve is committed with the extension tests and compared by the opt-in full-profile benchmark run at **2% relative tolerance per sample** (absolute floor `1e3` atoms); the reference environment is FESTIM 2.2 (`festim-dev/FESTIM@01f90bb2`), DOLFINx 0.11, P1 elements, `atol = 100`, `rtol = 1e-10`, and a serial run. The two benchmark materials use scaled diffusion coefficients chosen to keep the transient inside 20 s on the bundled mesh; they are benchmark inputs, not material data.

![FESTIM New Project dialog with the blank card, six validated starters, and the Benchmark badge on the first-wall tile](images/festim-templates.png)

---

## Rename, validate, and run

- Hover or click the project name in the header, then click the pencil. The inline form edits both the name and description; Enter saves, Escape cancels. The Theia tab title follows the project name and dirty state.
- The header icons save (disk), open a project (folder), start a new project (plus), and, when NukeAI is installed, create one from a chat prompt (robot). Validate, Run, and Stop also appear in the widget's tab-bar toolbar while the dashboard is active, and in the Results Run panel.
- Open **Results** and use the Run panel actions: **Validate** checks the case, then **Save & Run** writes the project and `model.py` and starts the solver (1 MPI process by default; set **Processes** above 1 for `mpirun -np N`). **Stop** appears while a job is active.
- **Review & Run** shows the whole case before starting: environment, mesh, materials, species, boundary coverage, sources, temperature, settings, MPI, exports, and the first validation findings. **Fix** jumps to the owning field, and only error sections disable the sheet's **Save & Run**; warnings stay runnable.
- The same **Validate** action renders the full findings list with severities, stable codes, suggestions, and Fix buttons; tab badges show which sections still carry errors or warnings, and Previous issue / Next issue walk the list.

![FESTIM Results tab with the environment card, setup checklist, and run controls](images/festim-results.png)

---

## First 1D permeation case (tungsten walkthrough)

The walkthrough below is the smallest runnable 1D permeation job — a millimetre-thick tungsten wall with hydrogen on one side and vacuum on the other.

1. **Mesh.** Keep **Cartesian**, apply the **Uniform** preset over `0` to `0.001` m with 100 vertices, add one **Volume** (material `Tungsten`) and two **Surfaces** (left at `0`, right at `0.001`).
2. **Materials.** Add `Tungsten`, set `D_0 = 1e-7` m²/s and `E_D = 0.5` eV, law **Sievert** with `K_S_0 = 1e24` m⁻³ Pa⁻⁰·⁵ and `E_K_S = 0.25` eV. (Or pick a curated fusion material from the **Fusion library** dialog.)
3. **Species & Reactions.** Add species `H` (mobile); add a **Trap** on `H` for the TDS-style inventory holdup (immobile + implicit + Arrhenius triplet).
4. **Sources & ICs.** Add a **Particle source** of `0` particles/m³/s (or an implantation Gaussian).
5. **Boundary Conditions.** Add **Fixed concentration** `1e20` atoms/m³ on the left surface and **Particle flux** `0` on the right surface.
6. **Temperature & Heat.** Keep the **Constant** temperature at `573` K.
7. **Settings.** Keep `atol = 1e10`, `rtol = 1e-10`, `maxIterations = 30`; enable **Transient**, set **Final time** to `3600` s and the stepsize initial value to `1` s.
8. **Exports / Results.** Add **TotalVolume** and **Profile1DExport** in Exports, then open **Results**, choose **Review & Run** (or **Validate**), fix any error findings, and choose **Save & Run**. The log tail streams into the panel, the **Export summary** and inventory CSV chart read the written CSVs, and the **model.py preview** shows the generated script with **Copy**; **Export model.py** downloads it. Each successful run is also recorded in **Run comparison** for manual mesh convergence: remesh, run again, then compare per-export deltas against the 5% warning.

See [Coverage and Limitations](coverage.md) for exactly which FESTIM classes the dashboard authors and which stay outside it.

---

## Author a discontinuous case

1. **Mesh.** Add the volume subdomains the case needs; an interface couples two distinct volumes, and a point manifold needs a 1D mesh. Importing a CAD mesh with interface surfaces prefills the LTE interfaces and switches the scaffold to this family, but boundary conditions still need named per-volume boundary surfaces.
2. **Settings → Problem family.** Pick **Discontinuous (HydrogenTransportProblemDiscontinuous)**, or use **Switch to discontinuous** on the Enclosures, Interfaces, or Manifolds tab. Empty species and implicit-species subdomain lists fill with all volume ids; authored restrictions are kept.
3. **Species & Reactions.** Check each species' **Volume subdomains** picker. A species needs at least one volume; **Use all volumes** restores the full list after a clear.
4. **Enclosures / Interfaces / Manifolds.** Add the enclosure (gas species, surfaces, openings), the LTE or reaction interface, and the manifold. On a 1D mesh use **Add point manifold** for the codim-1 point (`dim = 0`); it carries storage, sources, reactions, and exchange, but no tangential drift.
5. **Results.** **Validate** must not ask for the discontinuous family, and the **model.py preview** shows `F.HydrogenTransportProblemDiscontinuous` with `subdomains=[...]` on each restricted species.

Enclosures, interfaces, and manifolds need dolfinx ≥ 0.11; the enclosure runtime probe explains the boundary when the environment is older.

---

## View 3D field results

FESTIM solves 1D, 2D, and 3D domains. For a 3D case, mesh the component volume in nuke-cad (volume + facet XDMF with 1-based tags), pick **MeshFromXDMF** in the Mesh tab, add a `SpeciesExport`/`TemperatureExport` with the `vtkhdf`, `xdmf`, or `vtx` format in Exports, and run. After the run, click the field-file chip in the Results **Artifacts** row; the native VTK viewer converts the file and renders it, with **Color by → Point: `H`** (or the exported species) for the concentration field. Temporal files show their latest step. A FESTIM case is a material volume such as a monoblock, blanket module, or first-wall tile — not a whole tokamak or stellarator assembly.

---

## Open a project file

Choose **Tools → FESTIM Studio → Open Project...** or open a `*.nuke-festim` file from the Explorer. The open handler parses the file, migrates and normalizes it to the current schema, publishes the active case for AI capabilities, and reveals the dashboard.

---

## Project commands

| Command                   | ID                              | What it does today                                                    |
| ------------------------- | ------------------------------- | --------------------------------------------------------------------- |
| New FESTIM Project        | `nuke.festim.newProject`        | Opens the template picker and creates the project state               |
| Open FESTIM Project...    | `nuke.festim.openProject`       | Prompts for a `.nuke-festim` file and loads it                        |
| Save FESTIM Project       | `nuke.festim.saveProject`       | Saves to the current path, or prompts for one                         |
| Save FESTIM Project As... | `nuke.festim.saveProjectAs`     | Saves under a new path                                                |
| Import CAD Mesh...        | `nuke.festim.importCadMeshFile` | Opens a `.festim-mesh.json` handoff and builds a scaffold             |
| Import OpenMC Tallies...  | `nuke.festim.openMcHandoff`     | Previews OpenMC tally sources/checkpoint temperature and applies them |
| Generate model.py         | `nuke.festim.generateModelPy`   | Writes `model.py` next to the project file                            |
| Validate FESTIM Case      | `nuke.festim.validateCase`      | Runs the backend validator without starting the solver                |
| Run FESTIM Case           | `nuke.festim.runCase`           | Generates and runs the case (run config: 1 MPI process by default)    |
| Stop FESTIM Case          | `nuke.festim.stopCase`          | Cancels the active backend job                                        |
| Open FESTIM Dashboard     | `nuke.festim.openDashboard`     | Reveals the dashboard                                                 |
| Preview model.py          | `nuke.festim.openModelPy`       | Opens Results and jumps to the generated script                       |

All twelve are also listed in the Nuke Tools sidebar under **FESTIM Studio**; the three environment commands sit under **FESTIM Studio → Environment**. In the sidebar, **Save Project**, **Generate model.py**, **Validate Case**, **Run Case**, and **Preview model.py** stay dimmed until a project is active.

---

## Ask NukeAI

When a workspace is open, NukeAI can create or import a project and, when a case is loaded, inspect and edit it through these tools. The Results **Ask AI about this case** menu exposes the same prompt actions (fix, explain, make runnable, create, summarize, compare) as the shared controls; each opens a chat request and none applies an edit directly. **Validate FESTIM Case**, **Explain FESTIM Run**, **Diagnose FESTIM Case**, and **Diagnose FESTIM Run** also appear in the Nuke Tools sidebar under **NukeAI**, next to the CAD and OpenMC actions:

- `nuke_festim_createProject` — create a blank or starter project at a workspace path, with optional template parameters. Confirmed write, not undoable.
- `nuke_festim_createProjectFromCad` — mesh the active or explicit saved CAD document through nuke-cad and build, save, and adopt the FESTIM scaffold in one confirmed write. Two internal steps; a mesh failure creates nothing, and a save failure after the mesh reports the written handoff without adopting a project.
- `nuke_festim_importCadMesh` — build a scaffold from a CAD mesh handoff payload or a `.festim-mesh.json` manifest. Saved when `projectPath` is supplied, otherwise unsaved until Save As.
- `nuke_festim_summarizeCase` — active path, input counts, mesh, materials, species, and solver settings. Call this first; never guess an id.
- `nuke_festim_validateCase` — schema and semantic findings with fixes.
- `nuke_festim_getRunStatus` — run state and a bounded log tail (never starts a run).
- `nuke_festim_diagnoseRun` — SNES log triage with dt/mesh and absolute-tolerance guidance.
- `nuke_festim_previewMaterialChange` / `nuke_festim_applyMaterialChange` (`previewSpeciesChange`, `previewBcChange`, `previewSettingsChange`, `previewMeshChange`, `previewEnclosureChange` and their applies) — preview a diff, confirm, and apply with undo. The generic pair (`previewFestimChange` with a `scope`) routes the same scopes.
- `nuke_festim_previewScopedChange` / `nuke_festim_applyScopedChange` — the same preview/confirm/undo flow for sources, initial conditions, temperature, heat and coupled problems, drift terms, interfaces, manifolds (existing `dim` entries only), and exports. Pass `scope` plus 1–20 actions; validation and scope-specific warnings come back before anything is written.
- `nuke_festim_previewOpenMcHandoff` / `nuke_festim_applyOpenMcHandoff` — import OpenMC tallies as uniform-per-volume sources or a same-mesh DG0 source field, and plan a same-mesh checkpoint temperature; preview, confirm, and apply with undo. See [OpenMC Handoff](openmc-handoff.md).

Paths must be absolute and inside the workspace. The model never authors raw `model.py`, shell commands, or solver files.
