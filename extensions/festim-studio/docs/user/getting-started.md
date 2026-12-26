# Getting Started with Nuke FESTIM

This guide walks through installing Nuke FESTIM and running your first 1D permeation case end to end: mesh, material, species and boundary conditions, solver settings, then a run with inventory CSVs and a `model.py` preview.

---

## Prerequisites

- NukeIDE with Nuke Core enabled (Python environment detection and health checks).
- A Python environment with the FESTIM stack. FESTIM runs on FEniCSx (DOLFINx) and MPI:

  | Package                                    | Notes                                                                                                         |
  | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
  | `dolfinx`                                  | FEniCSx solver stack (`fenics-dolfinx >=0.8,<0.12`); conda-forge build                                        |
  | `festim`                                   | Hydrogen/tritium transport API (`festim >=2.2,<2.3`) that runs the generated `model.py`                       |
  | `scifem`                                   | FENiCSx finite-element helpers                                                                                |
  | `io4dolfinx`                               | Field-file writer (`.vtkhdf` output)                                                                          |
  | `h5py` (MPI)                               | MPI-enabled build required for the field-file writer                                                          |
  | `tqdm`                                     | Progress-bar backing                                                                                          |
  | `meshio` (optional)                        | XDMF tag reading for the `Grid` mesh-name variant                                                             |
  | `foam2dolfinx` + `pyvista` (optional, pip) | OpenFOAM reader stack for Mesh → **From CFD** only; installed by the dialog's **Install foam2dolfinx** action |

  Select the environment in Nuke Core (**Nuke: Switch Environment**), with **Tools → FESTIM Studio → Environment → Select Python Environment...**, from the **Environment** card in Results, or from the Nuke environment item in the status bar while the dashboard is open. The card also reports missing packages and offers **Install packages**, and it re-checks the new interpreter before Run re-enables. The dashboard resolves the interpreter through Nuke Core and never hard-codes one; a run reports a missing environment instead of failing silently.

---

## Open the FESTIM dashboard

1. Open the **Command Palette** (`Ctrl+Shift+P`).
2. Run **`nuke.festim.openDashboard`** (`Open FESTIM Dashboard`), or choose **Tools → FESTIM Studio → Open Dashboard**.
3. The dashboard opens in the main area. With no project loaded it shows the empty state and the **Starter templates** gallery:

   - Title: **No FESTIM project**
   - Actions: **Browse templates**, **Open project**, and **Create with AI** when NukeAI is installed
   - Cards: **1D TDS — tungsten with two traps**, **Permeation barrier**, **ARC blanket**, **ARC blanket sector (3D)**, **Simple permeation**, **Heat transfer**, **Pumped interspace**, **Advection-diffusion**, **Microstructure 2D**, **3D layered component**, **3D monoblock**, **First-wall tile benchmark**

Hover and focus hints use shared tooltips; the dashboard scrolls natively, collapses tab labels and action labels to icon-only in narrow panels (keeping **Browse templates** and **Open project** accessible names), and wraps the tab row so Results stays reachable.

---

## Create a project and Save As

Choose **Tools → FESTIM Studio → New Project** or run **`nuke.festim.newProject`**. The New Project dialog opens with **Blank project** selected by default and the twelve starter templates beside it. Pick a card, set the project name and any template parameters, then choose **Create Project**. With NukeAI installed, the header **Create with AI** button (the robot beside the plus) and the empty state's **Create with AI** button ask for the same name, path, and template in chat and create the project through the confirmed `nuke.festim.createProject` write. The dashboard opens the template on the Results tab (or Mesh for a blank project). Save it with **`nuke.festim.saveProject`** / **Tools → FESTIM Studio → Save Project**; the run working directory follows the saved file. The dashboard then shows thirteen tabs: **Mesh**, **Materials**, **Species & Reactions**, **Sources & ICs**, **Boundary Conditions**, **Drift**, **Temperature & Heat**, **Enclosures**, **Interfaces**, **Manifolds**, **Settings**, **Exports**, and **Results**. See [Simulation Dashboard](simulation-dashboard.md) for the tab-by-tab walkthrough. Enclosures, interfaces, and manifolds belong to the discontinuous (multi-domain) family and need dolfinx ≥ 0.11.

The twelve starter templates open already validated (the 1D cases are pinned to the FESTIM source commit with `FESTIM_TEMPLATE_REF`): **1D TDS — tungsten with two traps** (the workshop case with two Arrhenius traps, Gaussian implantation, an 8 K/s ramp, and inventory/flux/profile outputs), **Permeation barrier** (barrier/tungsten/barrier with two LTE interfaces), **ARC blanket** (cylindrical PbLi), **ARC blanket sector (3D)** (the bundled 10° ARC V3A FLiBe blanket mesh with a transient tritium source), **Simple permeation** (1D tungsten slab with a Sieverts upstream, zero downstream, and a 100 s transient flux), **Heat transfer** (2D steady conduction on the bundled unit square with a volumetric source and mixed thermal boundaries), **Pumped interspace** (two disconnected 1D tungsten membranes across an H2 gas gap with surface reactions and a pump opening), **Advection-diffusion** (2D unit-square transport with the parabolic channel velocity, a fixed inlet, and an outflow), **Microstructure 2D** (bundled six-grain Voronoi mesh with grain/grain-boundary materials and a steady permeation field), **3D layered component** (bundled tetrahedral slab with tagged front/back surfaces), **3D monoblock** (the FESTIM workshop task 08 half-monoblock with W/Cu/CuCrZr, a round coolant channel, and two LTE interfaces), and **First-wall tile benchmark** (the same bundled slab in a transient outgassing case with a checked reference inventory curve). The picker edits the numeric parameters of the 1D cards, the heat and advection-diffusion 2D cards, the 3D monoblock card, and the ARC blanket sector card before creation; the 3D layered component and benchmark cards copy their bundled mesh into `<workspace>/festim-meshes/cad-component-3d/`, the 3D monoblock card uses `<workspace>/festim-meshes/monoblock-3d/`, the ARC blanket sector card uses `<workspace>/festim-meshes/arc-blanket-sector/`, the heat and advection-diffusion cards share `<workspace>/festim-meshes/unit-square-2d/`, and the Microstructure 2D card uses `<workspace>/festim-meshes/microstructure-2d/`. The dashboard edits every result just like any other case.

NukeAI can create the same projects with `nuke.festim.createProject`: pass a project name, a `.nuke-festim` path (absolute or workspace-relative), and an optional template id plus numeric parameters. It refuses a dirty active project, requires `replaceExisting: true` for a clean one, saves the new file through the backend, and adopts the project only after the save succeeds. Project creation is a confirmed write and is **not undoable**; a template with a bundled mesh writes that mesh first and cleans up files it created if the save fails. See [Simulation Dashboard](simulation-dashboard.md#nukeai-authoring) for the full AI flow.

A CAD mesh handoff imports through `nuke.festim.importCadMesh` (or Mesh → **From CAD**). With a `projectPath` the scaffold is saved and adopted clean; without one it opens as an unsaved project that still needs **Save As** before a run. The scaffold intentionally carries missing-material/boundary-condition findings as warnings, so review them before running. A CAD surface whose region-manifest role is `interface` becomes an LTE penalty interface between its two volume tags, switches the scaffold to the discontinuous family, and is not added as a boundary surface; name per-volume boundary surfaces (`front`/`back`) in the manifest so boundary conditions stay assignable. A discontinuous scaffold exports one field file and one inventory per volume; open the volume you want in the native viewer.

With NukeAI installed, **Create a 3D case from CAD** in the dashboard’s Ask AI menu can run the whole handoff through one confirmed `nuke.festim.createProjectFromCad` capability: it meshes the saved CAD document with nuke-cad’s **Mesh for FESTIM**, then builds, saves, and adopts the tagged scaffold at the `.nuke-festim` path you choose. It is one confirmation with two internal steps, not an atomic transaction. A mesh failure creates no FESTIM project; if the mesh and handoff succeed but the project save fails, the mesh files stay on disk, no project is adopted, and the previous project is unchanged. A dirty saved CAD document is refused unless you explicitly allow saving it first (`saveDirty: true`); the flow never opens a save dialog. Without nuke-cad, the chat falls back to exporting the handoff and importing it from the Mesh tab.

### Import OpenFOAM fields

OpenFOAM Studio Results → **Send to FESTIM** opens the same dialog with the case marker and written time filled in. Open or create the FESTIM target project first, then review the material, species, and source mappings before applying.

**Same-mesh CFD handoff.** The import reads one single-region OpenFOAM `.foam` case (hexahedron or tetrahedron cells) and makes that case mesh the FESTIM mesh; it never interpolates across meshes. Start from a case with a mobile species and a material that carries `D_0`/`E_D` — the import never invents Arrhenius values — and leave the FESTIM mesh empty (or reuse the mesh from a previous CFD import).

1. Mesh → **From CFD** → **Import OpenFOAM fields…** (also **`nuke.festim.importCfdFields`** in the Command Palette and Nuke Tools).
2. Pick the `.foam` marker and choose **Read case**. Select the source time (the snapshot is frozen at that time), the fields for velocity (`U`), temperature (`T`), and turbulent viscosity (`nut`), and optionally one scalar source (`tritProd`, `heatGen`, or another field) with its kind, unit, scale, and target.
3. Choose the material and mobile species for the CFD-derived diffusivity, the turbulent Schmidt number `Sc_t > 0`, and the artificial-diffusion `delta >= 0`. `D_eff = D_fickian(T) + nut/Sc_t + delta · h · |U|`; clear the stabilization term to omit the last contribution.
4. **Preview** lists the mesh, field ranges, patches, findings, and planned state changes. **Apply** writes `<stem>.cfd-mesh.xdmf`, `<stem>.cfd-facets.xdmf`, and `<stem>.cfd-fields.h5` beside the project and adopts the updated state. It never runs OpenFOAM or FESTIM and never saves the project.
5. The Mesh tab shows the CFD import card. Volume subdomain `1` is the CFD domain; each OpenFOAM patch becomes a surface subdomain (`inlet`, `outlet`, `walls`, …), so map them in **Boundary Conditions**. The Drift tab holds the `U` advection checkpoint, Temperature & Heat holds the `T` checkpoint, Sources & ICs holds the source checkpoint, and the material reads `D_eff` as its diffusivity.

A different existing mesh blocks Apply: create a new FESTIM project for the CFD case. **Re-import…** updates the fields on the same mesh id; **Remove import** clears the CFD-owned mappings and leaves the mesh, subdomains, and written files on disk. The generated `model.py` reads the checkpoints with `F.read_function_from_file` and needs no OpenFOAM at run time. The missing `foam2dolfinx` dependency is a structured finding with the install hint and an **Install foam2dolfinx** action that opens the Nuke Core installer; read the case again when it finishes. DOLFINx 0.8 is reported as an upgrade finding (the reader needs 0.9 or newer).

![FESTIM Import OpenFOAM fields dialog with the channel case, field mapping, and CFD-derived diffusivity options](images/festim-cfd-handoff.png)

### 1D TDS

The **1D TDS — tungsten with two traps** card builds the FESTIM workshop thermal-desorption case. The wall is 20 µm of tungsten (`D_0 = 4.1×10⁻⁷ m²/s`, `E_D = 0.39 eV`) on a graded 698-point mesh: 200 points over the first 30 nm, 300 points to 3 µm, and 200 points to the far surface. Hydrogen is the only mobile species; `trapped_H1` and `trapped_H2` are immobile, and two implicit empty-trap species (`1.3×10⁻³` and `4×10⁻⁴` of the tungsten atom density, with `others` pointing at the trapped species) close the site balance. Two Arrhenius reactions (`k_0 = D_0 / (a² · 6 · N_W)`, `E_k = 0.39 eV`, `p_0 = 10¹³ s⁻¹`, and `E_p = 0.87` or `1.0 eV`) trap and detrap hydrogen. A Gaussian implantation source (`R_p = 4.5 nm`, `σ = 2.5 nm`, `2.5×10¹⁹/N_A mol m⁻² s⁻¹`) runs until the implant time, then the temperature holds at the implant temperature until `implant time + 50 s` and ramps at 8 K/s for the last 50 s. Both surfaces hold zero hydrogen concentration.

The transient runs to `implant time + 100 s` (500 s at the defaults) with `atol = rtol = 10⁻¹⁰`, a 0.5 s initial step, 1.1 growth, 0.9 cutback, four target iterations, a 0.5 s maximum step, and milestones at the implant end, the ramp start, and the final time. The picker edits wall thickness, implant temperature, TDS ramp rate, and implant time; the milestones and profile times follow those parameters. A constant 0.5 s maximum step replaces the workshop's conditional `None` branch (no cap before the ramp), so both generators emit a plain number. Exports are the mobile, `trapped_H1`, and `trapped_H2` inventories (`mobile_H_inventory.csv`, `trapped_H1_inventory.csv`, `trapped_H2_inventory.csv`), the left and right desorption fluxes (`left_flux.csv`, `right_flux.csv`), and `Profile1D` data for all three species at the three milestones (the profile stays in memory; FESTIM writes no profile file). Combine the two fluxes with a **Derived series** for the total desorption flux.

### Permeation barrier

The **Permeation barrier** card creates the discontinuous 1D multilayer case: a 1 µm barrier, a 3 mm tungsten substrate, and a 1 µm barrier, meshed as 50 points per block (148 vertices) so both block borders are actual vertices. At 600 K the barrier uses `D_0 = 1×10⁻⁸ m²/s`, `E_D = 0.39 eV`, `K_S_0 = 1×10²² m⁻³ Pa⁻⁰·⁵`, and `E_K_S = 1.04 eV`; tungsten uses `D_0 = 4.1×10⁻⁷ m²/s`, the same activation energies, and `K_S_0 = 1.87×10²⁴ m⁻³ Pa⁻⁰·⁵`. Hydrogen is mobile in all three volumes, the two LTE penalty interfaces couple `[1, 2]` and `[2, 3]` with a penalty of `10` raised to the penalty-exponent parameter (`10¹⁰` by default), the upstream surface applies a Sieverts boundary with the barrier solubility at 100 Pa, and the downstream surface holds zero concentration. The transient runs to `8×10⁵ s` with an adaptive stepsize (5 s initial, 1.1 growth, 0.9 cutback, four target iterations, and milestones at 100 s, 17,000 s, and `8×10⁵ s`). It writes the downstream `permeation_flux.csv` and one VTKHDF field per volume, and keeps a 1D profile export per volume at the milestone times.

Surfaces and interfaces share the FESTIM facet namespace: the two interfaces use the tags FESTIM derives from each coupled volume pair, so keep interface and boundary-surface ids distinct when editing the case. For the permeation-reduction factor, create a second case with the barriers removed — one tungsten volume from 1 µm to 3.001 mm, tungsten Sieverts `S_0`/`E_S`, the same temperature, boundary conditions, and settings — and export its downstream flux. The PRF is the no-barrier steady flux divided by the barrier steady flux; the theoretical estimate is `1 + 2 (D_W / D_barrier) (K_S,W / K_S,barrier) (t_barrier / t_substrate)`. The derived-series tool can chart or combine the two flux CSVs.

### Simple permeation

The **Simple permeation** card creates a 300 µm 1D tungsten slab with 201 uniformly spaced vertices, `D_0 = 1.9×10⁻⁷ m²/s`, and `E_D = 0.2 eV` at 500 K. The upstream surface applies a Sieverts boundary with `S_0 = 4.02×10²¹ m⁻³ Pa⁻⁰·⁵`, `E_S = 1.04 eV`, and 100 Pa; the downstream surface holds zero concentration. The case runs for 100 s with a 0.05 s initial step and writes `permeation_flux.csv` at the downstream surface for comparison with the workshop analytical solution. The picker edits the slab thickness, temperature, and upstream pressure; the transient settings stay fixed.

### Heat transfer

The **Heat transfer** card is the heat-only workshop case on the bundled 2D unit square: a 20 × 20 structured triangulation (441 nodes, 800 triangles) with facet tags `bottom` (1), `top` (2), `left` (3), and `right` (4), all named `Grid` in the volume and facet XDMF files. The template copies the mesh into `<workspace>/festim-meshes/unit-square-2d/`. The single material `Steel-like` keeps the workshop diffusion values (`D_0 = 4.1×10⁻⁷ m²/s`, `E_D = 0.39 eV`) for parity and carries a callable conductivity `3 + 0.1 T`. A volumetric `HeatSource` adds `1 + 0.1 x`; the left side holds `350 + 20 cos(x) sin(y)` K, the top and bottom apply the convective flux `(100 x)(300 + 3 y - T)` as two separate `HeatFluxBC` entries, and the right side receives `10 + 3 cos(x) + sin(y)`.

The project is **heat-only**: there are no hydrogen species and no coupled problem, so `model.py` is the runnable heat script and the setup checklist marks Species done with `No species — heat-only`. The steady heat problem runs with `atol = rtol = 10⁻⁹`, 10 maximum iterations, and the fixed degree-1 element. `TemperatureExport` writes `temperature.vtkhdf` for the native viewer. The picker edits **Source scale**, the **Left-side base temperature**, and the **Convection scale**; the default case solves to roughly 316–367 K. Heat-only is the current boundary: the card does not couple hydrogen transport or solve radiation, contact resistance, or moving boundaries, and a spatial source/flux must stay expressible as a Python/UFL callable.

### Pumped interspace

The **Pumped interspace** card creates the discontinuous two-membrane gas-gap case. Two disconnected 1D tungsten blocks (60 points each) sit either side of an H2 enclosure: the 1 mm left membrane spans 0–1 mm, the 1 mm gap spans 1–2 mm, and the 1 mm right membrane spans 2–3 mm. Hydrogen is mobile in both membranes, while the gap is the live `H2` gas species (initial pressure 0) in an enclosure with volume `1e-7 m³`, temperature 600 K, and both inner surfaces at `1e-2 m²`. The outer-left surface holds `1e21 m⁻³`; the outer-right surface holds zero. Both inner surfaces carry a `SurfaceReactionBC` for `2H ⇌ H₂` with `k_r0 = 1e-26`, `k_d0 = 1e14`, and zero activation energies, so dissolved hydrogen desorbs into the gap and re-adsorbs from it. The enclosure carries a `Pump` opening with the editable **Pumping speed** (`1e-3 m³/s` by default). The transient runs to 2000 s with a fixed 20 s step, `atol = 1e10`, and `rtol = 1e-10`.

Exports are the live enclosure pressure (`gas_pressure.csv`), one `Profile1D` per membrane at 2000 s, and one `TotalVolume` per membrane (`left_membrane_inventory.csv`, `right_membrane_inventory.csv`). The picker also edits the **Membrane thickness**, **Gap thickness**, and **Temperature** parameters; the surface positions, block lengths, and enclosure surfaces follow the membrane and gap values.

To reproduce the workshop's pump-versus-no-pump comparison, create the card, then use **Save As** to make a second project with **Pumping speed** set to 0 and run both. The pumped run ends at a lower `H2` partial pressure, so the inner surfaces stay further from equilibrium, less hydrogen enters the downstream membrane, and both the terminal pressure in `gas_pressure.csv` and the right-membrane inventory drop. Open both runs in **Results** and compare the terminal `GasPressure` rows and the right-membrane inventory (average downstream concentration is the inventory divided by the membrane thickness); the pressure and inventory reductions are the pump effect.

### Advection-diffusion

The **Advection-diffusion** card uses the same bundled 2D unit square and four facet tags as Heat transfer. A mobile `H` species diffuses in one material (`D_0 = 1 m²/s`, `E_D = 0`) at 500 K. The left boundary fixes concentration 1, the bottom and top boundaries fix 0 as two separate `FixedConcentrationBC` entries, and the right boundary is an `OutflowBC`. An `AdvectionTerm` carries the species in divergence form with the workshop's parabolic channel profile `u_x(y) = -4 u y (y - 1)`, `u_y = 0`; the picker's **Centerline velocity** (`velocityMmPerS`, default 1, 0–100 mm/s) is the peak speed at mid-channel and the **Temperature** controls the constant thermal field.

The velocity is authored as a static spatial expression with one component per ambient dimension. Both generators build a degree-2 vector `Lagrange` `fem.Function` on the model mesh and interpolate the components, so `F.AdvectionTerm(velocity=velocity, subdomain=..., species=...)` receives the field FESTIM requires; `velocityMagnitude` feeds the cell Peclet refinement advisory. The generated script contains `F.OutflowBC(...)`, uses `atol = rtol = 10⁻¹⁰`, and writes `hydrogen.vtkhdf` (`SpeciesExport`) for the viewer. The default 1 mm/s case stays diffusion-dominated with concentration between 0 and 1. The constant profile remains available from the **Drift** tab: set **Velocity source** to **Time callable** and enter a vector literal such as `[0.001, 0.0]`, or use **Uploaded function** for a `.h5`/`.bp` vector `fem.Function` checkpoint read on the model mesh; set the stored name, timestamp, backend, and family/order inline. **Limitations:** spatial expressions are static (a `t` reference is refused) and 2D/3D only; time-dependent velocity lives on the exact-`callable(t)` mode, and 1D advection keeps the constant/callable path. Uploaded checkpoints must be written on the model mesh (velocity fields are not interpolated across meshes); the same-mesh CFD import writes such a checkpoint automatically, and a high velocity on a coarse mesh can produce a boundary layer that needs refinement.

### Microstructure 2D

The **Microstructure 2D** card is the bundled polycrystalline teaching case. It uses a six-grain Voronoi mesh generated by nuke-cad's **Generate Microstructure** command (domain 1.0 m, grain-boundary thickness 0.01 m, mesh size 0.01 m, seed 7): 12,350 nodes, 24,298 triangles, volume tags `grain` (1) and `grain_boundary` (2), and facet tags `left` (1) and `right` (2), all named `Grid`. The template copies the four XDMF/HDF5 files into `<workspace>/festim-meshes/microstructure-2d/`. Top and bottom are untagged, so the solver sees natural zero flux there.

Both groups are volume materials: `grain` (`1`) and `grain boundary` (`2`). The grain boundary is a separate volume material with a shared conforming interface and continuous concentration — it is **not** an `F.Interface` with a segregation model. The Arrhenius pairs (`D_0 = 1×10⁻⁷ m²/s`/`0.5 eV` for grains and `1×10⁻⁶ m²/s`/`0.4 eV` for the boundary) are clearly labelled **placeholder teaching values, not material data**; replace them with measured or library values before drawing conclusions. The case has one mobile `H` species at 500 K, fixed concentration `0` on the left and `1` on the right, a steady solve with `atol = rtol = 10⁻¹⁰`, and no heat, source, drift, interface, or enclosure. `SpeciesExport` writes `hydrogen.vtkhdf` for the native viewer, and one `TotalVolume` per material writes `grain_inventory.csv` and `grain_boundary_inventory.csv`.

The bundled card is a fixed teaching case with no editable parameters. For a custom grain count, seed, domain size, or grain-boundary thickness, run **CAD → Geometry → Generate Microstructure…** (or the `nuke.cad.generateMicrostructure` command) with the parameters you want. The command writes a planar STEP, a gmsh mesh, the 2D XDMF volume/facet pair, a region manifest, a full report, and a neutral `.festim-mesh.json` handoff under `<workspace>/microstructures/`. Then open FESTIM Studio's Mesh tab and choose **From CAD**, or run `nuke.festim.importCadMesh` with the handoff. The scaffold creates a `MeshFromXDMF` case with one volume subdomain per emitted tag, one surface subdomain per facet tag, and name-only materials; assign real `D_0`/`E_D` values and boundary conditions before running. Every grain is deliberately collapsed into the single `grain` tag (the per-grain selectors stay in the generator report for provenance), so a 12-grain and a 150-grain case both arrive as two volume materials. See [Voronoi microstructure](../../../nuke-cad/docs/user/microstructure.md) for the generator parameters and limitations.

### 3D monoblock

The **3D monoblock** card creates the FESTIM workshop task 08 half-monoblock from a bundled mesh: tungsten armour, a 1 mm copper interlayer, and a CuCrZr tube around a 12 mm coolant channel. The state carries three volume tags (`6`, `7`, `8`), two LTE penalty interfaces (`16` W/Cu and `17` Cu/CuCrZr), per-volume hydrogen fields and inventories, a temperature field, surface-flux exports for the task 08 coolant and gap surfaces, and a temperature-dependent fixed-concentration top boundary. Material data and the steady heat solve follow the workshop case: the starter writes `heat_model.py`, runs the 10 MW/m² top flux with the convective coolant boundary, and hands `heat_model.u` to the hydrogen problem on the same mesh. The penalty-exponent parameter controls the LTE penalty term; the default `18` keeps the generated literal below the compiler warning threshold that `1e20` produces.

### ARC blanket sector (3D)

The **ARC blanket sector (3D)** card builds the Paramak ARC V3A 10° sector from the 2026 ARC paper (`arc_from_2026_paper`) and meshes its bulk FLiBe blanket: 3,228 nodes and 11,024 tetrahedra in a single volume tag (`1`), with facet tags `plasma-facing` (`1`), `wedge cuts` (`2`), and `outer` (`3`), all named `Grid`. The wedge cuts are the two 10° sector planes: they are periodicity/symmetry faces, so the starter leaves them without a boundary condition (natural no-flux) instead of applying the exterior sink to them. The template copies the four XDMF/HDF5 files into `<workspace>/festim-meshes/arc-blanket-sector/`. Unlike the five-body nuke-cad **ARC blanket sector (10°)** example project, this starter carries only the blanket volume, so it runs in FESTIM without trims or named flow surfaces.

The case is a transient tritium transport starter: one mobile `T` species in FLiBe (`D_0 = 6.75×10⁻⁶ m²/s`, `E_D = 0.615 eV`, representative values for the starter, not a validated material dataset), a uniform particle source over the blanket, zero initial concentration, and zero concentration on the plasma-facing and outer surfaces (the wedge cuts stay no-flux). The picker edits **Temperature**, **Final time**, and **Tritium source**; the defaults run 1,800 s with an adaptive controller (1 s initial step, 1.15 growth, 0.85 cutback, four target iterations, and a 30 s maximum step). Exports are a `SpeciesExport` (`tritium.vtkhdf`), a blanket inventory (`inventory.csv`), and the plasma-facing and outer surface fluxes (`plasma_flux.csv`, `outer_flux.csv`). The VTKHDF file carries one step per adaptive step and opens in the native viewer with **Playback**, so the concentration field can be scrubbed or animated across the transient. The geometry is an approximate 10° sector of the published device, not the paper's 745 s OpenFOAM mesh; use it as an authoring and visualization starter and replace the diffusion data before drawing material conclusions.

### 3D first-wall benchmark

The **First-wall tile benchmark** card builds the 0.5 mm W over 1.5 mm EUROFER97 slab, initializes `1e20 H/m³` uniformly, holds both faces at zero concentration, and runs a 20 s transient with a fixed 0.5 s step. It exports the armour inventory (`benchmark_armour_inventory.csv`) and the front-surface flux (`benchmark_front_flux.csv`). The reference inventory curve is committed with the extension tests and compared by the opt-in full-profile benchmark run at **2% relative tolerance per sample** (absolute floor `1e3` atoms); the reference environment is FESTIM 2.2 (`festim-dev/FESTIM@01f90bb2`), DOLFINx 0.11, P1 elements, `atol = 100`, `rtol = 1e-10`, and a serial run. The two benchmark materials use scaled diffusion coefficients chosen to keep the transient inside 20 s on the bundled mesh; they are benchmark inputs, not material data.

![FESTIM New Project dialog with the blank card, twelve validated starters, and the workshop/benchmark badges](images/festim-templates.png)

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
8. **Exports / Results.** Add **TotalVolume** and **Profile1DExport** in Exports, then open **Results**, choose **Review & Run** (or **Validate**), fix any error findings, and choose **Save & Run**. The log tail streams into the panel, the **Export summary** and inventory CSV chart read the written CSVs, and the **model.py preview** shows the generated script with **Copy**; **Export model.py** downloads it. Combine two or more CSV columns into a named **Derived series** (for example a TDS `left_flux + right_flux`) and chart them together. Each successful run is also recorded in **Run comparison** for manual mesh convergence: remesh, run again, then compare per-export deltas against the 5% warning.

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

FESTIM solves 1D, 2D, and 3D domains. For a 3D case, mesh the component volume in nuke-cad (volume + facet XDMF with 1-based tags), pick **MeshFromXDMF** in the Mesh tab, add a `SpeciesExport`/`TemperatureExport` with the `vtkhdf`, `xdmf`, or `vtx` format in Exports, and run. After the run, click the field-file chip in the Results **Artifacts** row; the native VTK viewer converts the file and renders it, with **Color by → Point: `H`** (or the exported species) for the concentration field. Temporal files show their latest step and offer **Playback** for the full time series. A FESTIM case is a material volume such as a monoblock, blanket module, or first-wall tile — not a whole tokamak or stellarator assembly.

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
| Import OpenFOAM Fields... | `nuke.festim.importCfdFields`   | Previews and applies a same-mesh OpenFOAM CFD field handoff           |
| Import OpenMC Tallies...  | `nuke.festim.openMcHandoff`     | Previews OpenMC tally sources/checkpoint temperature and applies them |
| Generate model.py         | `nuke.festim.generateModelPy`   | Writes `model.py` next to the project file                            |
| Validate FESTIM Case      | `nuke.festim.validateCase`      | Runs the backend validator without starting the solver                |
| Run FESTIM Case           | `nuke.festim.runCase`           | Generates and runs the case (run config: 1 MPI process by default)    |
| Open FESTIM Run Plan      | `nuke.festim.runPlan`           | Opens Results seeded with a run/sweep plan; never starts the solver   |
| Stop FESTIM Case          | `nuke.festim.stopCase`          | Cancels the active backend job                                        |
| Open FESTIM Dashboard     | `nuke.festim.openDashboard`     | Reveals the dashboard                                                 |
| Preview model.py          | `nuke.festim.openModelPy`       | Opens Results and jumps to the generated script                       |

All fourteen are also listed in the Nuke Tools sidebar under **FESTIM Studio**, alongside the three environment commands under **FESTIM Studio → Environment**. In the sidebar, **Save Project**, **Generate model.py**, **Validate Case**, **Run Case**, and **Preview model.py** stay dimmed until a project is active.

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
