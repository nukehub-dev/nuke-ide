# Simulation Dashboard

The Simulation Dashboard is the central workspace for building, configuring, and running FESTIM transport cases without writing DOLFINx/UFL. It groups the mesh (1D authoring plus 2D/3D ingestion), materials, species and reactions, sources and initial conditions, boundary conditions, drift, temperature and heat, enclosures, interfaces, manifolds, solver settings, exports, and run/results surfaces into focused tabs. See [Coverage and Limitations](coverage.md) for the exact FESTIM boundary.

---

## Opening the Dashboard

### Method 1: New Project

Choose **Tools → FESTIM Studio → New Project** or run **`nuke.festim.newProject`**. The New Project dialog opens with a blank project and the twelve validated starter templates; pick a card, set the name and parameters, then choose **Create Project**. Blank projects open on the Mesh tab; templates open on Results so the Setup Checklist is visible.

### Method 2: Open Existing Project

Choose **Tools → FESTIM Studio → Open Project...** or click any `.nuke-festim` file in the Explorer.

### Method 3: Command Palette

`Ctrl+Shift+P` → **`nuke.festim.openDashboard`** (`Open FESTIM Dashboard`).

Save with **`nuke.festim.saveProject`** (current path, or a prompt when unsaved) or **`nuke.festim.saveProjectAs`**. The run working directory follows the project file.

---

## Dashboard Layout

The dashboard is a single widget with a header (FESTIM Studio eyebrow, editable project name and description, case counts, and Save/Open/New icon actions) and a tab bar below. Tab buttons carry an icon and label plus an error or warning count badge when validation findings belong to that tab; hover the tab for the full count. While the dashboard is active, the tab bar also shows **Validate**, **Run**, and **Stop** next to the widget title, matching OpenMC Studio. Results keeps **Validate**, **Save & Run**, **Stop**, **Export model.py**, and **Save project** in the Run panel above the run log. In a narrow docked panel the tab labels collapse to icon-only and stay available as tooltips. A dismissible **Quick start guide** sits at the top of the tab content on authoring tabs; Results has its own **How to run a simulation** guide so the checklist and run controls stay focused. Hover or click the project name to reveal the pencil; the inline form edits both name and description, Enter saves, and Escape cancels. The Theia tab title mirrors the project name and dirty state.

![FESTIM dashboard with the project header, wrapped tab bar, quick start guide, and 1D mesh editor](images/festim-dashboard.png)

### Tabs

| Tab                     | What It Covers                                                                                                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Mesh**                | 1D vertices and presets, disconnected blocks, 2D/3D XDMF/DOLFINx ingestion, coordinate system, 1D volume/surface subdomains, coverage summary with region links                                                                     |
| **Materials**           | Single or per-species Arrhenius materials, solubility law, thermal triple, fusion library                                                                                                                                           |
| **Species & Reactions** | Mobile/immobile species with volume-subdomain restrictions, implicit species, `Trap` builder, all four reaction classes                                                                                                             |
| **Sources & ICs**       | Particle/heat sources (constant, implantation, expression, species-dependent, checkpoint), initial concentrations/temperatures (constant, spatial, species-dependent, checkpoint)                                                   |
| **Boundary Conditions** | All eight boundary-condition classes with pressure dispatch and weak-enforcement penalty                                                                                                                                            |
| **Drift**               | Soret, electromigration, stress-assisted, and advection terms (divergence form, `Pe` advisory, `OutflowBC` outlet hint)                                                                                                             |
| **Temperature & Heat**  | Analytic temperature presets, checkpoint import, standalone heat problem, steady handoff, coupled transient                                                                                                                         |
| **Enclosures**          | Gas enclosures, gas species, surfaces (list/dict), pump/reservoir/flow/connection openings                                                                                                                                          |
| **Interfaces**          | LTE penalty/Nitsche coupling, `InterfaceReaction` kinetics with detailed-balance pre-flight                                                                                                                                         |
| **Manifolds**           | Codim-1 manifold volumes, codim-1 point manifolds on 1D meshes, codim-2 boundaries, bulk↔manifold exchange builder                                                                                                                  |
| **Settings**            | Problem family (continuous/discontinuous), constant/time-dependent tolerances, transient time, element degrees, convergence criterion, full adaptive stepsize, milestones, export-time matching, PETSc passthrough                  |
| **Exports**             | Full derived suite, custom quantities/fields, reaction rates, field files with export times, 1D profile, and GasPressure (enabled with an enclosure)                                                                                |
| **Results**             | Execution controls (MPI processes and hosts), export inventory (read-only), export summary, derived series, run comparison, checkpoint restart, TDS fitting, run/stop, log tail, multi-series CSV/profile chart, `model.py` preview |

### Narrow Panels

The dashboard responds to the width of its own editor panel, not just the browser window. In a split editor or a narrow dock:

- The header action labels collapse to icon-only.
- The tab labels collapse to icon-only; the label stays available as a tooltip.
- The tab bar wraps onto multiple rows instead of introducing a horizontal scrollbar; Results stays visible at narrow widths.
- Form rows and inline value controls wrap.

---

## Mesh Tab

### Coordinate system

| Choice          | Rule                         | Note                                       |
| --------------- | ---------------------------- | ------------------------------------------ |
| **Cartesian**   | Any 1D domain                | Unit integration weight                    |
| **Cylindrical** | 1D/2D only; `x[0]=r, x[1]=z` | Volume exports integrate with weight `r`   |
| **Spherical**   | 1D only; `x[0]=r`            | Volume exports integrate with weight `r^2` |

### Vertices and presets

The vertex list holds the `Mesh1D` vertices in metres (sorted strictly ascending, at least two, no duplicates). **Add vertex** appends after the last one; each row removes individually. The **Refinement preset** block generates the list from a domain and count: **Uniform** spreads vertices evenly, **Linear** refines toward the domain start (quadratic mapping).

### Subdomains

**Volume subdomains (1D)** carry borders `[x_min, x_max]` and a material pick. Borders must tile each mesh block contiguously. **Surface subdomains (1D)** sit at one position `x` and carry boundary conditions. Every subdomain id is non-zero and unique per namespace.

### Disconnected blocks

For gaps between 1D blocks, author them as **Disconnected blocks**: each block carries its own vertex list (at least two, strictly increasing). Blocks must not overlap. Gaps stay uncoupled; couple a gap through a gas enclosure in the discontinuous problem family (see Enclosures).

### 2D/3D ingestion

The **Mesh source** pick also covers 2D/3D meshes; **Mesh dimension** and the **Coordinate system** apply to every source.

| Source             | Editors                                                                                                                                                                                                                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **MeshFromXDMF**   | `volume_file` + `facet_file` (project-relative or absolute), tag-name toggle **Grid (meshio)** vs **mesh / mesh_tags (XDMFFile)**, `mesh_name` / `volume_meshtags_name` / `surface_meshtags_name` fields. Subdomain `id` values must equal the meshtag values; no locators needed.                                                                                 |
| **DOLFINx `Mesh`** | External mesh variable name, plus a **Locators** editor per subdomain: `x <= value`, `x >= value`, `x == value`, `min <= x <= max`, `isclose(x, value)`, or a custom predicate over `x`. Without a locator, a **single** bare volume/surface claims every cell/exterior facet; with several, the solver refuses ("locator mandatory") — the tab shows the finding. |

The **Region links** audit lists the persisted CAD selector → subdomain `id` links (deterministic sorted-selector ids, remesh-stability note) with findings for unsorted order or unknown ids. A surface link also shows the CAD surface role (for example `front → surface id 2 (plasma)`) so the boundary-condition intent stays visible after the mesh import.

### From CAD

The **From CAD** section is the one-click handoff:

- **Mesh active CAD document** runs nuke-cad’s **Mesh for FESTIM (XDMF)** action, builds the FEM volume/facet pair, and opens the result here as a new project.
- **Import CAD mesh…** reads a `<stem>.festim-mesh.json` manifest written beside a previous XDMF pair (also available as **Tools → FESTIM Studio → Import CAD Mesh…**).

With NukeAI installed, the **Create a 3D case from CAD** prompt action performs the same mesh-and-import sequence through one confirmed `nuke.festim.createProjectFromCad` capability. It reports the nuke-cad mesh step and the FESTIM save separately: a mesh failure creates no project, and a save failure after a successful mesh leaves the handoff on disk without adopting a project from it. The two steps are never presented as atomic.

Either path creates a **scaffold**: the `MeshFromXDMF` source, one volume subdomain per volume tag, one surface subdomain per facet tag, region links, one named material per unique CAD material name bound to its volume, a mobile `H` species, a 573 K constant temperature, zero initial concentration per volume, and `hydrogen.vtkhdf` plus `hydrogen_inventory.csv` exports. Review the imported materials, assign boundary conditions and sources, then run; the artifact chip opens the field in the native VTK viewer. Named CAD surfaces become surface subdomains, so a front surface and a back surface take independent boundary conditions (for example a fixed concentration on the plasma side and a particle flux on the coolant side); the region links keep the CAD selector names and surface roles next to each subdomain id. When the CAD manifest names none, the mesh carries one `exterior` surface subdomain covering every boundary face, so a boundary condition is always authorable; `exterior` is never mixed with named surfaces. A declared surface the mesher did not emit is reported as a warning instead of disappearing from the scaffold. The **3D layered component** starter uses the same path with a bundled mesh and a complete two-material permeation case; the **3D monoblock** starter uses a bundled task 08 mesh with three volumes, two LTE interfaces, and per-volume fields; the **ARC blanket sector (3D)** starter uses the bundled 10° ARC V3A FLiBe blanket mesh with a transient tritium source and a VTKHDF time series.

CAD material names create **name-only** materials: `D_0`/`E_D` stay empty, the scaffold warns that the values still need `D0/ED` or a fusion-library pick, and the validation/readiness report stays incomplete until they are filled. An exact case-insensitive match against a fusion-library name records only the library/citation marker for traceability; it never copies the library numbers into the project.

![FESTIM Mesh tab for the 3D layered component with the From CAD actions and project-relative XDMF volume and facet files](images/festim-cad-mesh.png)

**3D workflow:** author or import the geometry in nuke-cad, run **Mesh for FESTIM**, and the volume/facet `id`s come from the CAD writer’s 1-based sorted block/sideset tags. A FESTIM domain is a material volume — a monoblock, a blanket module, or a first-wall tile — not a whole tokamak or stellarator assembly; mesh the component, not the coils or the plasma.

### From CFD

The **From CFD** section imports an existing OpenFOAM case as the FESTIM mesh (same-mesh only):

- **Import OpenFOAM fields…** opens the preview/apply dialog (also **`nuke.festim.importCfdFields`** and Nuke Tools → FESTIM Studio → Mesh). The target case needs a mobile species and a material with `D_0`/`E_D`, and no mesh or the same CFD import.
- The dialog reads the `.foam` marker, lets you choose the source time, velocity (`U`), temperature (`T`), turbulent viscosity (`nut`), one optional scalar source, and the material/species plus `Sc_t`/`delta` for the CFD-derived diffusivity.
- **Apply** writes `<stem>.cfd-mesh.xdmf`, `<stem>.cfd-facets.xdmf`, and `<stem>.cfd-fields.h5` beside the project, attaches the XDMF pair, creates volume subdomain `1` and one surface subdomain per OpenFOAM patch (`inlet`, `outlet`, `walls`, …), fills the Drift/Temperature/Sources checkpoints, and records the material `D_eff` override.
- The import card shows the case, source time, cell count, and imported fields. For saved snapshots sent from OpenFOAM Studio, the project also records the producing attempt, mesh checksum, exact time folder, and any OpenMC heating tally. **Re-import…** updates the fields on the same mesh id; **Remove import** clears the CFD-owned mappings and leaves the mesh, subdomains, and files on disk.

A different existing mesh blocks Apply — create a new FESTIM project for that CFD case. Patches become surface tags, so map inlet/outlet/wall in Boundary Conditions after the import. The generated `model.py` reads the checkpoints; OpenFOAM is not needed at run time. If the selected environment lacks the optional `foam2dolfinx` reader, the preview offers **Install foam2dolfinx** through the Nuke Core installer; DOLFINx 0.8 is reported as an upgrade finding (the reader needs 0.9 or newer).

![FESTIM Import OpenFOAM fields dialog with the channel case, field mapping, and CFD-derived diffusivity options](images/festim-cfd-handoff.png)

### Coverage

The **Coverage** panel below the mesh editors summarizes every surface, volume, and region link so omissions are visible before a run:

- **Surfaces** report **Covered** when at least one boundary condition targets the surface `id`, **No-flux** when the linked CAD role is `symmetry` and no condition is needed, and **Unassigned** when a surface has no condition and no no-flux role. FESTIM still applies natural no-flux to an unassigned surface; the status is a warning to confirm that is intentional.
- **Volumes** report **Covered** when a material is bound (by `id` or authored name) and **Missing material** otherwise. Each row also shows the source and initial-condition counts.
- **Mesh links** list the selector ↔ subdomain `id` bindings with advisory findings for unknown ids, duplicate or missing selectors, an `exterior` fallback without a boundary condition, and named XDMF surfaces without a region link.

The summary lines read like `12 surfaces · 9 covered · 1 no-flux · 2 unassigned` and `4 volumes · 4 materials`. Click a row (or its status chip) to focus the owning card: a covered surface opens its first boundary condition, a covered volume opens its material, and an unassigned surface or missing-material volume opens the Mesh subdomain card. **Fix** uses the same target.

![FESTIM Mesh Coverage panel with two covered surfaces, a bound volume, and the coverage summary](images/festim-coverage.png)

**Show in CAD** selects the mapped body in the CAD document the mesh came from. It is enabled only when the project carries a CAD source (`cadSource`), the file still exists, and nuke-cad’s internal region-selection command is available in the build; otherwise the action stays disabled with a tooltip explaining whether to open the source CAD document or that CAD is not part of the build. A selector selects a body when it maps directly or through a CAD surface that names its parent volume, so the selection is body-level, never a face-level highlight. A row with no CAD selector keeps the action disabled, and a facet-only selector with no body mapping is reported as unresolved instead of being guessed. If CAD cannot select the region, the dashboard shows the reason and stays usable.

---

## Materials Tab

Each material is Arrhenius: `D_0` (m²/s) and `E_D` (eV) give `D = D_0 exp(-E_D/k_B T)`. The **Solubility law** pick chooses **Sievert** (`P=(c/K_S)^2`, `K_S_0` m⁻³ Pa⁻⁰·⁵ with `E_K_S` eV), **Henry** (`P=c/K_H`), or **None**.

> A Sievert solubility cannot be converted to a Henry solubility by a constant factor — the law plus the dissolved species travel with every library value.

Materials author as single-species floats or per-species dict maps (keyed by species name; paired maps must share keys exactly). The **thermal triple** (`thermal_conductivity` W/m/K, `density` kg/m³, `heat_capacity` J/kg/K) feeds the heat problem. The **Fusion library** dialog lists tungsten, EUROFER97, beryllium, PbLi, and SiC, each with its law/units citation and starting values; uncurated imports stay user-owned. A CAD-imported name-only material is visibly incomplete: set `D_0`/`E_D` or add a fusion-library material, because the CAD name alone never supplies Arrhenius numbers. An exact library-name match on import shows only the library/citation marker. A direct `D: fem.Function` override stays outside the schema vocabulary (disabled boundary note; hand-edit `model.py` if needed). A same-mesh CFD import records a `D_eff` checkpoint override on the selected material: both generators emit `F.Material(D=F.read_function_from_file(..., name="D_eff"))` and keep `D_0`/`E_D` in the project for the import calculation and provenance rather than emitting them.

**Browse h_transport_materials** opens the optional upstream database next to the Fusion library. Search a material name, inspect every diffusivity, solubility, and permeability entry with its author/year/isotope and citation, then pick one diffusivity and one solubility entry. When a material or property has more than one measured entry, the dialog lists them and requires a choice; it never averages a measured range or fills a missing property. The preview shows the canonical card (`D_0` m²/s, `E_D` eV, `K_S_0` m⁻³ Pa⁻⁰·⁵ for Sievert or m⁻³ Pa⁻¹ for Henry with `E_K_S` eV, and thermal conductivity W/m/K when the database carries one). **Use values** writes the card into a new material or replaces the Arrhenius values of an existing one; the upstream material name and citations stay traceable through the `h_transport_materials/<name>` library marker and the material citation. Nothing applies automatically, and the curated Fusion library remains the offline default.

The upstream package is optional and not installed by the required FESTIM package check. Install it in the selected environment with `python -m pip install "h-transport-materials>=0.18,<0.19"`; without it the dialog reports that the database is unavailable and keeps the install suggestion. The database ships `h_transport_materials` 0.18 data; a material without a diffusivity/solubility pair (or with unlisted upstream units) cannot produce a complete card.

---

## Species & Reactions Tab

### Species

A mobile species diffuses with the material `D`; an immobile species evolves only via reactions and sources. An **implicit species** carries the empty trap-site density `n` (float or `x`/`t` callable) and obeys no transport equation. Its **Others** field lists the trapped species subtracted from `n`; leave it empty for a constant site density. The **Trap** builder (mobile species, `k_0`/`E_k`/`p_0`/`E_p`, `n`, volume) writes the explicit triplet — immobile species, implicit species, Arrhenius reaction.

In the **discontinuous** problem family each species and implicit species carries a **Volume subdomains** picker. Switching the family fills every empty list with all volume ids; a species needs at least one volume, and **Use all volumes** restores the full list after a clear. The continuous family hides the picker and validation flags any leftover restriction. Selection is by volume `id`, never by label.

### Reactions

| Class                 | Fields                                                                                          |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| **ArrheniusReaction** | Reactants, product, `k_0`/`E_k`, `p_0`/`E_p` (product requires backward; no product forbids it) |
| **GenericReaction**   | Reactants, product, forward/backward rates, `arg_to_species` mapping                            |
| **ReactionBase**      | Reactants, product, net rate `R`, `arg_to_species` mapping                                      |
| **DecayReaction**     | Single reactant, product, `half_life` &gt; 0 (`R = λ c`), tritium preset `3.888e8` s            |

Duplicate reactants mean stoichiometry: listing a species twice squares its rate (for example 2H). `arg_to_species` maps callable argument names to species; mapping one argument twice is an error and an unused key warns.

---

## Sources & ICs Tab

### Particle sources

Pick a **Constant**, an **Implantation Gaussian** (`phi`, `Rp`, `sigma` → `phi/(sigma sqrt(2 pi)) exp(-((x-Rp)/sigma)^2/2)` emitted with `ufl`), a **Spatial expression** (`ufl` operators), a **Species-dependent value** (species pick + contribution), or a **Checkpoint import** (`read_function_from_file`). `ParticleSource` accepts a `fem.Function` value, so a checkpoint takes precedence over the stored constant/expression/implantation; keeping both shows a precedence warning.

**From OpenMC** opens the preview/apply handoff for tally means and a same-mesh checkpoint temperature; see [OpenMC Handoff](openmc-handoff.md). A same-mesh **From CFD** import writes its selected scalar field as a particle or heat source checkpoint on volume `1`; review the imported unit/scale on the card.

### Heat sources

A volumetric value (W/m³), an optional spatial expression, or a checkpoint import. Temperature-dependent values are rejected. `HeatSource` also accepts a `fem.Function`, so the checkpoint value is emitted as the source value.

### Initial conditions

**Concentration** and **temperature** entries pick one **Value source**: a constant, a spatial expression (`x`/`T` only, `t` rejected), a species-dependent value (concentration only), or a **Checkpoint import**. The checkpoint writes `condition.checkpoint` and takes precedence over the stored `value`; setting both warns because exactly one source is active. Temperature accepts `x` only. Initial-condition and source checkpoints require the stored function name (the species name for concentration restarts).

### Checkpoint imports

The shared editor reads a restart field with `read_function_from_file`:

| Field               | Behavior                                                                                                                                                                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Checkpoint file** | `.bp` or `.h5`, project-relative or absolute; **Browse…** opens a native picker. Visualisation formats (`.vtx`/`.vtkhdf`/`.xdmf`) are refused because they store mesh-node values, not a dofmap.    |
| **Mesh**            | **Same mesh** by default (uses the case mesh). Picking another mesh interpolates the checkpoint with `read_function_from_file(..., mesh=...)` and warns that the checkpoint mesh must be available. |
| **Backend**         | `adios2` for `.bp`, `h5py` for `.h5`; the filename sets it, and a mismatch is reported.                                                                                                             |
| **Advanced**        | Stored name (`f` for temperature), timestamp (s, finite ≥ 0), function-space family (`P`), order, and the read-only source format.                                                                  |

**Clear checkpoint** returns the owner to its non-checkpoint value source. Boundary-condition classes (`FixedConcentrationBC`, `ParticleFluxBC`, the flux/Dirichlet family) do not accept a checkpoint: their constructors convert a constant or callable, not a `fem.Function`, so the option stays out of the BC editor.

---

## Boundary Conditions Tab

Every condition sits on a surface subdomain; untagged boundaries are no-flux (zero flux).

| Class                    | Value editor                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| **FixedConcentrationBC** | Constant, `t`-only, or spatial (`x`/`T`) concentration (atoms/m³); weak-enforcement penalty                                  |
| **FixedTemperatureBC**   | Constant/`x`/`t` temperature (K)                                                                                             |
| **ParticleFluxBC**       | Constant, `t`-only, or spatial flux (particles/m²/s)                                                                         |
| **HeatFluxBC**           | Constant, `t`-only, or spatial heat flux (W/m²)                                                                              |
| **HenrysBC**             | `H_0`/`E_H`, pressure dispatch (constant, callable over `x`/`t`/`T`, or a live `GasSpecies` — weak + penalty required)       |
| **SievertsBC**           | `S_0`/`E_S`, pressure dispatch (constant, callable over `x`/`t`/`T`, or a live `GasSpecies`); `c = S P^1/2`, stoichiometry 2 |
| **SurfaceReactionBC**    | Reactants, `k_r0`/`E_kr`/`k_d0`/`E_kd`, gas pressure (float, `t`-only, or live `GasSpecies`); `2H ⇌ H₂` flux is `2K`         |
| **OutflowBC**            | No value; cancels the divergence-form boundary term (no-op without drift)                                                    |

A CAD-imported surface can carry a **role**, shown next to its name in the surface picker (for example `Surface 2 — front (plasma)`). When the role suggests a class, the card offers **Use suggested FixedConcentrationBC** or **Use suggested ParticleFluxBC**: `plasma`/`plasma-facing`/`gas`/`front` suggest a fixed concentration, and `coolant`/`back`/`vacuum`/`far-field` suggest a particle flux. The action changes only the class after you click it and preserves the selected surface and species; nothing is applied automatically. `symmetry` shows the intentional natural no-flux hint, while `wall`, `boundary`, and unknown roles stay inert.

The Mesh tab’s **Coverage** panel tracks the same assignment: a surface with a condition is **Covered**, a `symmetry` surface without one is **No-flux**, and any other surface without one is **Unassigned** (advisory only — FESTIM still treats it as natural no-flux). Clicking the surface row focuses its first boundary-condition card. **Show in CAD** selects the mapped body when the selector resolves and the CAD source is available; a row with no CAD selector keeps the action disabled, and a facet-only selector with no body mapping is reported rather than guessed.

A value picks **Constant**, **Time-dependent (t-only)**, **Spatial (x/T, ufl)**, or **Conditional step (ufl)**. Time-only expressions are functions of `t` only (for example `1e20 if t < 100 else 0`) and must return a number; any `x` or `T` reference is rejected inline because spatial expressions need `ufl` operators. Weak enforcement needs an explicit dimensionless penalty (~10–100); weak without a penalty fails at solve time. `GasSpecies` pressures are live enclosure pressures (one global DOF in a real function space): couple them weakly with a penalty, and spatial enclosed values (`x`/`T` callable pressures) stay refused — pick the gas-species name in the Enclosures tab.

---

## Drift Tab

Drift terms assemble in **divergence form** (`J = -D ∇c + c v`); flux boundary conditions constrain the total flux, untagged boundaries are no-flux, and outlets carry the species out with an **`OutflowBC`** (the tab flags a missing outlet).

| Class                    | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SoretTerm**            | Species, subdomain, `Q*` (eV) as a constant or an `x`/`t`/`T` callable (`v = -D Q*/k_B T² ∇T`); warns when `T` is spatially uniform (the term vanishes) or when `Q* = 0` (zero drift velocity).                                                                                                                                                                                                                                                                                                                                                                                     |
| **ElectromigrationTerm** | Species, subdomain, charge `z` (`+1` for a proton, `-1` for an electron), potential `φ` (V) as a constant or an `x`/`t`/`T` callable (`v = -z D/k_B T ∇φ`); warns for a spatially uniform potential or `z = 0`.                                                                                                                                                                                                                                                                                                                                                                     |
| **StressDriftTerm**      | Species, subdomain, partial molar volume `V_H` (m³/mol) and hydrostatic stress `σ_h` (Pa, positive in tension) as constants or `x`/`t`/`T` callables (`v = D V_H/(R T) ∇σ_h`); warns for `V_H = 0` and for a constant (uniform) stress, which has no gradient and makes the term inert. FESTIM does not solve mechanics: supply `σ_h` from a separate mechanics solve on the same mesh, or as a callable; a computed `fem.Function` is assigned in the script before `initialise()` because the schema stores the constant/callable form only.                                      |
| **AdvectionTerm**        | Species, subdomain, velocity as an uploaded `fem.Function`, exactly-`callable(t)`, or a **Spatial expression** with one component per ambient dimension (2D/3D only, static: a `t` reference is refused), `velocityMagnitude` (m/s) feeding the cell Peclet `Pe = \|v\| h/D` advisory (refine where `Pe` is large — no stabilisation), zero-velocity warnings. A numeric vector literal such as `[0.001, 0.0]` is emitted as a constant `fem.Function` on the problem mesh; spatial components are interpolated into a degree-2 vector `Lagrange` `fem.Function` on the model mesh. |

The **Velocity source** picker has three modes: **Time callable** (`lambda t:` returning a `fem.Function`; a numeric vector literal such as `[0.001, 0.0]` becomes a constant field on the problem mesh), **Spatial expression** (one scalar expression per ambient dimension over `x[0]`, `x[1]`, and `x[2]`; both generators emit `dolfinx.fem.functionspace` + `velocity.interpolate(...)` before the `F.AdvectionTerm`), and **Uploaded function** (a `.h5`/`.bp` vector `fem.Function` checkpoint written on the model mesh; the stored name, timestamp, backend, and family/order are editable inline). The parabolic template profile is `(-4 u x[1] (x[1] - 1), 0.0)` with `u` the centerline speed. A same-mesh **From CFD** import creates this uploaded term with the `U` checkpoint. Spatial expressions are static and 2D/3D only; time dependence belongs to the time-callable mode, 1D advection stays on the constant/callable path, and uploaded checkpoints must match the model mesh.

The **Add** dialog opens the right editor per drift class and can also append the matching `OutflowBC` outlet. The deprecated `advectionTerms` alias is kept and merged at codegen with a warning.

Stress-assisted drift uses a **supplied** hydrostatic stress field: FESTIM does not solve mechanics. Compute the stress in a separate solve on the same mesh and pass its hydrostatic part, or give a constant/`x`/`t`/`T` callable. The schema keeps the constant/callable form; to use a computed `dolfinx.fem.Function`, assign it in the generated script before `initialise()`. The class requires `festim 2.2` or newer.

---

## Temperature & Heat Tab

### Analytic temperature

Presets: **Constant** (K), **Spatial + time (x + t)** (for example `573 + 100 * x[0]`), **Conditional step** (for example `ufl.conditional(t < 100, 573, 773)`), and **Checkpoint import** (`read_function_from_file`). Spatial forms use `ufl` operators; only `t`-only forms may use Python conditionals. The checkpoint route uses the shared editor above: the stored name defaults to `f` (the heat solution), the mesh defaults to the case mesh, and the advanced timestamp/family/order must match the checkpoint export. An empty file is reported as `missing-checkpoint-file`, and a visualisation filename is refused. A same-mesh **From CFD** import sets the checkpoint to the case `T` field (`checkpointMeshId` = the CFD mesh id).

### Standalone heat problem

The `HeatTransferProblem` solves T on its own (degree-1, read-only). Sources accept `HeatSource` only; boundary conditions accept `FixedTemperatureBC` / `HeatFluxBC` only; one `InitialTemperature` (transient problems only). Materials need `thermal_conductivity` always, plus `density` / `heat_capacity` when transient. Heat settings come from the heat problem; when none are authored the project settings apply.

A project with a heat problem, no hydrogen species, and no coupled problem is **heat-only**: `model.py` is the runnable heat script (there is no separate hydrogen model or `heat_model.py`), and **Preview model.py** / **Export model.py** show that script. Steady heat-only cases are valid; a hydrogen project still requires transient settings for a heat problem unless it uses the steady handoff. The Setup Checklist marks **Species** done as `No species — heat-only` and reads sources, boundary conditions, exports, and settings from the heat side. A steady case with boundary conditions also counts **Sources** done as a steady boundary-value case, even without a source or initial condition. Attach a `TemperatureExport` (or `CustomFieldExport`) so the run writes `temperature.vtkhdf`; the Results artifact row opens it in the native viewer.

### Steady handoff and coupled transient

Steady handoff is for hydrogen cases: `model.py` imports `heat_model.py`, passes `heat.u` to the hydrogen job on the same mesh, and keeps the hydrogen boundary conditions separate from the heat solve; a mismatched mesh is refused with the `read_function_from_file` pointer. The **coupled transient** problem runs sequentially per step with equal final times and `dt = min(dt_heat, dt_hydrogen)`; matching meshes share `heat.u`, non-matching meshes interpolate with `nmm_interpolate` (emits `coupled_model.py`). The coupled run stays on the continuous `HydrogenTransportProblem`; the discontinuous families are refused there with an explanation. A heat-only project does not use the handoff path: its heat script is the primary `model.py`.

---

## Enclosures Tab

An **Enclosure** solves each gas pressure `P` as one global DOF,
`dP/dt = k_B T/V (Σ_Γ A_Γ ∫φ + Σ_openings Q)`:

| Field            | Meaning                                                                                                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**         | Human-readable enclosure name.                                                                                                                                                                                                                                                                          |
| **Volume**       | Gas volume (m³, positive).                                                                                                                                                                                                                                                                              |
| **Gas constant** | `k_B_SI` (per particle, J/K) or `R` (per mole, J/mol/K); numbers must match the species units.                                                                                                                                                                                                          |
| **Temperature**  | Enclosure temperature (K, constant or `t`-only callable).                                                                                                                                                                                                                                               |
| **Gas species**  | Rows of name + initial pressure (Pa); at least one.                                                                                                                                                                                                                                                     |
| **Surfaces**     | List form (implicit area 1.0, valid only where the mesh measures area fully: 3D Cartesian, 2D cylindrical, 1D spherical) or dict form with explicit positive areas.                                                                                                                                     |
| **Openings**     | `Pump` (pumping speed m³/s), `Reservoir` (conductance m³/s + pressure Pa), `PrescribedFlowRate` (particles/s, positive = into the enclosure), `EnclosureConnection` (conductance + exactly two gas species, declared once and mirrored at link time). All magnitudes are constant or `t`-only callable. |

The tab carries a banner: enclosures belong to the discontinuous problem
family and need dolfinx ≥ 0.11 (real function spaces); the run probes
`dolfinx.__version__` at runtime instead of version-string parsing. While the
case is continuous, the top notice warns and offers **Switch to
discontinuous**; after the switch it confirms the family. A
steady case with a lone `PrescribedFlowRate` opening shows a finding —
steady state there leaves the pressure undetermined (`ValueError`) — until
a pump or reservoir opening is added. Surfaces coupled to a live gas
pressure through Henry/Sievert conditions must enforce weakly with a
penalty (Boundary Conditions).

---

## Interfaces Tab

| Mode                  | Fields                                                                                                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **LTE (`Interface`)** | Exactly two coupled subdomains; `InterfaceMethod` **Penalty** or **Nitsche** with numeric `penaltyTerm` (default 10.0); species must exist on both sides.                                                                                      |
| **InterfaceReaction** | Reactants on the first subdomain, products on the second; `k_plus` / `k_minus` with the detailed-balance pre-flight (the ratio must match the two solubilities or equilibrium is never reached); duplicate species in a side list are squared. |

Surface kinetics on a boundary surface stay `SurfaceReactionBC` (Boundary
Conditions): an interface always couples two volumes. The top notice offers
**Switch to discontinuous** while the case is continuous.

---

## Manifolds Tab

Codim-1 `VolumeSubdomain(dim = mesh_dim-1)` volumes carry tangential
transport (the normal drift component is ignored); codim-2
`SurfaceSubdomain(dim = mesh_dim-2)` boundaries only accept
`FixedConcentrationBC` / `OutflowBC`. On a 1D mesh the codim-1 manifold is a
**point manifold** (`dim = 0`): it carries storage, sources, reactions, and
exchange but no tangential transport, so drift terms on it are refused. A
manifold must sit wholly interior or wholly exterior; without a codim-2
boundary (`ft=None`) manifold ends get natural zero-flux and Dirichlet is
refused. **Bulk↔manifold exchange** builds the coupled pair — a bulk-side
`ParticleFluxBC` plus a manifold-side `ParticleSource` with
`species_dependent_value` (`c_bulk` / `c_man`) — converting flux (H/m²/s) to
a volumetric source (H/m³/s) with `J/λ`; manifold species may be areal or
line densities. Inside the discontinuous problem only integral exports run
on manifolds, and a manifold never shares facets with an interface. The top
notice offers **Switch to discontinuous** while the case is continuous.

---

## Settings Tab

| Setting                      | Meaning                                                                                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Problem family**           | `Continuous (HydrogenTransportProblem)` or `Discontinuous (HydrogenTransportProblemDiscontinuous)`.                                                             |
| **atol** / **rtol**          | Absolute/relative tolerances as a constant or **Time-dependent (t-only)** expression. `1e10`/`1e-10` is a common starting point.                                |
| **maxIterations**            | Maximum nonlinear iterations per step.                                                                                                                          |
| **Transient / Final time**   | Transient problems require a final time (s).                                                                                                                    |
| **Stepsize initial value**   | First timestep (s).                                                                                                                                             |
| **Growth factor**            | Adaptive growth factor; must be greater than 1.                                                                                                                 |
| **Cutback factor**           | Adaptive cutback factor; must satisfy 0 < value < 1.                                                                                                            |
| **Target Newton iterations** | Newton iterations the controller aims for; above it cuts back, below it grows.                                                                                  |
| **Maximum stepsize**         | Optional upper bound: enable **Limit maximum stepsize**, then set a constant (>= the initial value) or a **Time-dependent (t-only)** expression.                |
| **Milestones**               | Comma-separated positive times, sorted and deduplicated. Adaptive export `times` are added automatically without duplicates.                                    |
| **Milestone tolerance**      | `numpy.isclose` relative tolerance for hitting milestones (`> 0`, default `1e-5`); tighten it when export times matter.                                         |
| **Element degree**           | Finite-element degree (1 by default).                                                                                                                           |
| **Immobile element**         | Immobile-species element (`CG` default, `DG` / `P→CG` supported).                                                                                               |
| **Convergence criterion**    | SNES test (`residual` default, `incremental` supported).                                                                                                        |
| **Export time matching**     | `export_time_atol` (s) / `export_time_rtol` for matching export `times`; `atol + rtol*\|t\|`, defaults `0` / `1e-5`.                                            |
| **Show progress bar**        | Maps to `show_progress_bar`; streams the run log tail in Results while the job runs.                                                                            |
| **3D solver preset**         | Replaces the PETSc passthrough with **Default (direct LU)**, **3D AMG (GAMG)**, or **Coupled fieldsplit (Schur)**; selecting **Custom** keeps hand-edited JSON. |
| **PETSc options**            | Validated JSON passthrough (string/number/boolean values). Empty means curated defaults.                                                                        |

The **Problem family** pick is the first Settings section. Switching to
discontinuous fills every empty species/implicit-species subdomain list with
all volume ids and keeps the authored content; switching back to continuous
keeps the data and lets validation flag the sections that need the family.

**Display units** selects the length, concentration, energy, pressure, and
time units shown by the authoring fields. Values and generated Python stay in
their canonical units; the preference only changes what is displayed and
typed. See [Display Units and Coordinate Systems](units.md).
`HydrogenTransportProblemDiscontinuousChangeVar` is refused with an
explanation, never generated.

Export times (and milestones) match when the current time is within
`atol + rtol * |t|` of the requested value. The relative part grows with the
current time, so at `t = 1e8` s the default `rtol = 1e-5` gives a `1e3` s
window and an export can fire several steps early. For long runs, set
`export_time_atol` and set `export_time_rtol` to 0. With an adaptive
stepsize, also tighten the milestone tolerance so the solver lands on the
requested times.

Adaptive stepsize follows `F.Stepsize`: growth and cutback work together,
`target_nb_iterations` chooses when to grow or cut back, and `max_stepsize`
caps the step as a constant or a time-dependent expression. Milestones need
an adaptive controller (both factors); export `times` are registered as
milestones automatically when it is adaptive, sorted and deduplicated.
`growth`/`cutback`/`target` values outside their rules and a maximum step below
the initial value show inline errors. `atol`/`rtol` as **Time-dependent
(t-only)** expressions must return a number and reject `x`/`T`; generated code
uses `atol=lambda t: ...`.

`snes_atol` / `snes_rtol` / `snes_max_it` are always taken from Settings; duplicates in the passthrough are rejected inline.

The **3D solver preset** pick is the quick path for large cases: **Default (direct LU)** keeps the curated Newton/direct solve, **3D AMG (GAMG)** switches to GMRES with an algebraic multigrid preconditioner, and **Coupled fieldsplit (Schur)** splits the linearized heat/hydrogen block into two boomeramg-preconditioned fields. Picking a preset replaces `petsc_options`; the JSON editor stays below it for overrides, and editing the JSON switches the pick to **Custom (edit JSON)** without discarding your options. A 3D or coupled case shows a hint when the matching preset is not selected. Both generators emit the selected body as `petsc_options=...` on the hydrogen problem; SNES tolerances still come from Settings.

---

## Exports Tab

### Derived quantities (CSV)

| Export                                                                          | Output                                                                              |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **TotalVolume** / **AverageVolume** / **MaximumVolume** / **MinimumVolume**     | Derived CSV (`t(s),value`), charted after a run                                     |
| **TotalSurface** / **AverageSurface** / **MaximumSurface** / **MinimumSurface** | Surface CSV (`t(s),value`), charted after a run                                     |
| **SurfaceFlux**                                                                 | Surface flux CSV (`t(s),value`); the one derived quantity allowed outside Cartesian |
| **CustomQuantity**                                                              | Callable kwargs A/B/n/T/D/`D_<species>`/x/t → CSV                                   |

Derived filenames must end `.csv`/`.txt` with a `t(s)` header. **CustomQuantity** also takes a **CSV title** (`title=...`); the other derived titles come from the class. On cylindrical or spherical meshes every derived quantity except **SurfaceFlux** is refused with the FESTIM explanation (derived integration is Cartesian-only); profile and field exports stay available. After a run, Results maps each derived CSV to its export and shows the latest value, finite range, sample count, units, and surface/volume target in the **Export summary** (see [Results Tab](#results-tab)).

### Field exports and profile

Field exports write whole-field files per timestep across `vtx` / `vtkhdf` / `xdmf` / `checkpoint`. `CustomFieldExport` takes a callable over `t`, `x`, `T` plus species values. `ReactionRateExport` picks `both` / `forward` / `backward` and a reaction. `Profile1DExport` is the in-memory 1D profile. `checkpoint` (`.bp`/`.h5`) is a restart input for `read_function_from_file`, never a visualization format.

**Times (s)** takes comma-separated finite positive times, sorts and dedupes them, and shows the count plus a preview; empty means every step. Times within the export-time tolerance (`exportTimeAtol + exportTimeRtol*|t|`) warn because FESTIM matches them to the same step. The times are emitted on `SpeciesExport`, `TemperatureExport`, `CustomFieldExport`, `ReactionRateExport`, and `Profile1DExport`, and adaptive milestones pick them up. For `checkpoint` exports the backend is inferred from the filename (`.bp` → adios2, `.h5` → h5py) and emitted explicitly. In a discontinuous problem a `CustomFieldExport` on a subdomain is evaluated on a submesh, where a `t`-dependent expression is unsupported (dolfinx#3207); times only select write steps, so the expression must stay time-independent.

**Viewing field exports:** after a run, click the field-file chip in the Results **Artifacts** row (or open the written `.xdmf`, `.vtkhdf`, or `.bp` file in the Explorer). The native VTK viewer converts it (cached) and renders it with species colour-by (for example **Color by → Point: `H`**). Species exports keep the species name; a temperature export appears under DOLFINx's default function name `f`. Multi-subdomain VTKHDF files merge into one grid; temporal files render the latest step; derived CSVs and the 1D profile reuse the existing charts.

**Profile1DExport** collects only the local rank's portion under `mpirun`; Results warns before a multi-process run and prefers the serial path for profiles. **GasPressure** writes the live (Pa) pressure of the picked gas species and is enabled once an enclosure exists (see the Enclosures tab).

---

## Results Tab

### Environment

The **Environment** card checks only the Nuke Core–selected interpreter. It shows the environment name, interpreter path, FESTIM/DOLFINx versions, and any missing required packages. **Change environment** opens a quick pick of known Nuke Core environments; **Install packages** launches the shared install flow for missing FESTIM/FEniCSx dependencies. The same actions are under **Tools → FESTIM Studio → Environment** and the Nuke Tools sidebar. While the dashboard is open, the Nuke Core environment item also stays visible in the status bar; click it to switch interpreters, and the card updates to the new environment before Run is enabled again.

### Validate

**Validate** runs the backend validator without starting the solver and renders every finding inline: a green **Validation passed** summary or a red **Validation failed** summary with severity, the stable code, the message, the suggested fix, and a **Fix** button. **Previous issue** and **Next issue** walk the findings in error-then-warning order and report the current position (`Fix error 2 of 5`); both are disabled at the ends. **Fix** or a Next/Previous jump switches to the owning tab, scrolls the affected card into view, and focuses its first editable control, so the field that needs attention is ready for input. The Results Run panel runs the same validation and reports the counts; tab badges summarize the same ownership across the authoring tabs. The **Setup Checklist** Fix chips and **First missing** action use the same tab/card navigation, even before Validate has run.

Each finding also offers **Explain** and, when NukeAI is installed, **Fix with AI**. **Explain** calls the read-only `nuke.festim.explainFinding` capability and opens a dialog with the cause, the suggested fix, the relevant state slice, and the validation counts; it never changes the case. **Fix with AI** opens a NukeAI chat with the finding and active case attached and asks the model to preview a scoped fix with `nuke.festim.suggestFindingFix`. A returned preview appears in the **NukeAI changes** panel below the findings and is stored in the same proposal service as the chat card. The Run panel also shows an **Ask AI about this case** menu with the available read/fix/create actions and a **Suggested next** row (for example **Make this case runnable** after validation errors, or **Summarize the run** after a successful run); the suggestions only open a prompt and never apply an edit.

![FESTIM Results Run panel with the Ask AI about this case menu open, grouped into Create, Explain, Fix, and Run actions](images/ai-menu.png)

_The **Ask AI about this case** menu in the Results Run panel groups the prompts available for the active case; the menu scrolls to the remaining Run actions, and choosing an entry opens a prepared chat request that never changes the case._

The **NukeAI changes** panel shows each pending change preview with its scope, matched validation issue (for a finding fix), validation before/after counts, and field-level before/after values grouped by state path. Scoped authoring previews from sources, ICs, temperature/heat/coupled, drift, interfaces, manifolds, and exports appear in the same panel and apply through their own confirmed slice path; finding fixes keep **Apply fix**. **Apply** opens a confirmation; only the confirmed action runs the scoped apply, which re-checks the case for staleness and registers an undo token. **Cancel** discards the preview and never writes. **Recent AI changes** lists applied changes from this session with **Undo**; a token that expired or was already used stays visible as **Unavailable**. Undo tokens are in memory only and never survive a reload.

### Review & Run

**Review & Run** in the Run panel opens a preflight sheet before the solver starts. It projects the selected environment and package health, mesh kind/dimension/coordinates and tagged subdomains, material count with missing `D_0`/`E_D` or thermal values, species counts and discontinuous restrictions, boundary-condition coverage of surface subdomains, source and initial-condition counts, temperature plus heat/coupled presence, solver settings and PETSc preset, MPI processes/hosts with the parallel guards, export kinds and field formats, and the first three validation findings. A heat-only case reports the species section as ready with no hydrogen species, uses the heat problem's settings and heat-side sources/boundary conditions/exports, and does not ask for diffusion values that only the hydrogen problem uses. Each section carries a Ready/Warning/Error chip; **Fix** closes the sheet, switches to the owning tab, and focuses the affected card or field, while **Change environment**, **Install packages**, and **Run serially** reuse the existing environment and run-configuration actions. Finding rows also offer **Explain** and **Fix with AI**; both close the sheet first so the read-only dialog or NukeAI chat is not hidden behind it. The footer offers **Validate**, **Cancel**, and **Save & Run**: Save & Run is disabled only while an error section exists, so warnings such as an uncovered surface or a truncated parallel profile never block a run. When local schema validation reports errors, the Results **Save & Run** button opens this sheet instead of starting the run; the toolbar and Command Palette keep their direct path.

![FESTIM Review & Run sheet with the environment, mesh, materials, species, boundary, and settings sections](images/festim-review.png)

### Run and stop

The Run panel starts with an **Execution** section: **Processes** (1–128, persisted in the project) and an optional **MPI hosts** disclosure for `mpirun --host a,b`. The summary reads **Serial (1 MPI process)** with the serial banner, or **N MPI processes** with the host list. Above 1 process the preflight uses the backend's parallel guards: a `Profile1D` export warns that parallel profiles are silently truncated, derived CSVs note that per-rank rows fold to one canonical file, and interior manifolds block the run with the `initialise()` explanation plus **Run serially** and **Review manifolds** actions. The settings survive save/reopen; `N > 1` launches `mpirun -np N`, `1` keeps the plain Python launch.

The Run panel holds **Validate**, **Review & Run**, **Save & Run** / **Run Simulation**, **Stop** while a job is active, **Export model.py**, and **Save project** when the case is unsaved, directly above the run log. **Save & Run** saves an unsaved project, generates `model.py` (plus `heat_model.py` / `coupled_model.py` when those problems are present; a heat-only case writes the heat model as `model.py` with no hydrogen script), and executes it locally, streaming the log tail into the Run panel and listing written artifacts. The run starts immediately after the save and scrolls the Run log into view. An unsaved case is saved into the workspace root as `<project>-<timestamp>.nuke-festim`; **Save project** and the header save action still prompt for a path. A saved project shows **Run Simulation** instead. **Stop** cancels the in-flight job. The working directory follows the project file. Below the run actions, **NukeAI · Validation** offers **Diagnose Case** and **Validate and Explain**, and **NukeAI · Run** offers **Diagnose Run** and **Explain Run**; each opens a read-only chat with the active case attached. If NukeAI is excluded from the build, the groups disappear.

### Run plans

A run plan lets NukeAI prepare a local run or a bounded scalar sweep without starting the solver. Ask for **Preview a run or sweep plan**, or call `nuke.festim.previewRunPlan` directly. The preview resolves the loaded (or explicitly named workspace) `.nuke-festim` case, checks the selected environment and package health, applies the same parallel/process guards as the Run panel, validates the sweep path, values, labels, and target with the same rules as **Scalar sweep…**, and reports the artifact directory. It returns a reviewable diff with processes, hosts, save behavior, sweep values and labels, and the output folder; it writes no state or files and starts nothing.

**Apply** is a separate confirmation-gated step (`nuke.festim.applyRunPlan`). It re-checks the environment and guards immediately before acting, then queues the run or every sweep row through the existing Results queue. The job is therefore visible and cancellable in Results and uses the normal monitor, log, artifacts, run history, Stop, and queue controls; sweep rows still write under `sweep-runs/<plan>-<timestamp>/<run-N-label>/`. A missing case, unavailable environment, refused parallel guard, invalid sweep, full queue, or failed save refuses the apply and queues nothing. A run plan is never undoable: stopping or cancelling the job is the recovery path, not an undo token. An unsaved case is saved into the workspace root before launch unless `save` is explicitly false, in which case the preview blocks.

The **`nuke.festim.runPlan`** command (also in the Command Palette, the Nuke Tools **Run** section, and **Tools → FESTIM Studio**) only opens or activates Results with the plan: it seeds Processes, MPI hosts, the sweep path/values/labels, and the plan name. Opening the plan never starts the solver; use **Save & Run**/**Queue Run** or confirm the capability apply. The model never authors `model.py`, shell commands, or `mpirun` arguments.

### Run monitor

Above the Run log, the **Run monitor** reports the live values the solver prints: the current phase (generate, run, collect, or validate), step and step total, simulated time and final time, timestep (`dt`), Newton iteration and cap, residual, nonlinear-solver status, elapsed time, ETA, and the process count. The values come from the log tail, and fields the solver does not print stay blank; the monitor never invents a residual or iteration. The ETA appears only when the log supplies a step or time fraction, and the existing progress bar still falls back from step to time. **Jump to first error** clears an active log filter and scrolls to the first error, failure, exception, or traceback line; it is disabled when the log has no failure line. Jumping pauses auto-scroll so the line stays in view; scroll to the bottom or use **Follow** to resume. **Cancel** in the monitor uses the same cancel path as **Stop**. The log remains the source of truth for every value.

![FESTIM Results Run monitor in the idle state above the Run log and the Queue controls](images/festim-run-monitor.png)

### Run queue

The **Queue** panel runs a sequential set of local cases through the same generate/run/collect path. **Add current case** snapshots the case with the plan name and appends it to the queue; while the queue has pending rows, the Run panel button reads **Queue Run** and appends instead of starting immediately (it shows **Running...** while a case is active). **Run queue** starts or resumes the next row, **Cancel current** cancels the running job, pauses the remaining rows, and never starts the next case on its own, and **Clear completed** removes finished rows. Each row shows its queued/running/done/failed/cancelled state, plan, working folder, duration, and error. Successful runs record the usual run-history export summary under the row label, so a queued case is labeled instead of becoming another anonymous `Run N`.

Queue state is in memory for the dashboard session only and is not saved into the project. Results stays mounted while the queue holds rows, so switching authoring tabs does not lose the queue. If the dashboard unloads during a run, Results reports on its next mount that the job is not reattached instead of claiming it is still running; check the working-directory log before starting another run.

### Scalar sweep

**Scalar sweep…** in the Queue panel plans a bounded parameter study without a new solver or remote execution. Pick one scalar path: Settings final time, `atol`, `rtol`, the constant temperature, or a boundary-condition value. Enter up to eight distinct values and review the preview before enqueueing. Each value becomes an independent state clone with a stable label (`T=600K`, `finalTime=7200s`, `BC#1=…`), and the completed run records that label with the existing export summary in run history. Callable tolerances, a non-constant temperature, and callable or value-less boundary conditions are rejected; a final-time sweep requires a transient problem.

Each sweep run writes `model.py` and its exports into its own folder under `sweep-runs/<plan>-<timestamp>/<run-N-label>/`, so outputs never overwrite another run. The plan is capped at eight runs and enqueues only when the queue has room. Mesh and CAD sweeps are not part of this panel: remeshing stays a manual Mesh tab workflow.

### Restart from checkpoint

**Restart from checkpoint…** in the Run panel builds a **new unsaved case** from a checkpoint field; the original project and its file stay untouched, and nothing runs automatically. After a run that wrote a `.bp`/`.h5` checkpoint export, the dialog preselects those artifacts; a saved project can also browse for any checkpoint file. Confirm the stored function name (defaults to the first species name), the stored timestamp, the inferred backend, and the current mesh, then set the new end time, keep or reset the adaptive stepsize, and name the case (default `<project>-restart-<time>`).

Applying the restart replaces every concentration initial condition with a `read_function_from_file` import for each species and authored volume, keeps materials, boundary conditions, sources, temperature, exports, enclosures, interfaces, and drift terms, sets the problem transient at the new end time, and clears the new case's run history. The dashboard opens **Sources & ICs** so the imported conditions can be reviewed; run from Results when ready. FESTIM starts the restarted run at `t = 0` and reads the stored function at the confirmed timestamp, so the end time is the duration integrated from the checkpoint state. Visualisation files (`.vtkhdf`/`.vtx`/`.xdmf`) are refused because they store mesh-node values, not a dofmap.

### TDS fitting

**Fit…** in the Run panel fits a curated set of numeric parameters (material Arrhenius values, implicit-species and trap densities, reaction rates and energies, constant boundary/source values, and a constant temperature) to a measured CSV. It is enabled after a run has written a CSV export. Choose the target export or run CSV, measured time/value series (comma or semicolon, optional weight column), time or temperature comparison, parameter rows and bounds, and the Nelder-Mead evaluation budget; progress streams into the dialog and **Cancel fit** keeps the partial history. The result shows the measured, initial, and best curves plus the objective history, and writes `fits/<timestamp>/` artifacts beside the project. **Apply best parameters to a copy** builds a new unsaved case; the original project and its file are never changed. Temperature mode supports analytic constant/expression/conditional temperatures, not the heat handoff, and a fit is not a unique material measurement. See [TDS Fitting](tds-fitting.md).

### Export summary

The **Export summary** panel above the chart lists one row per CSV export that matches an authored export:

| Field      | Meaning                                                                                                                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Export** | The export name when authored, otherwise the kind label; the raw kind stays visible beside it.                                                                                                              |
| **Target** | Surface or volume subdomain name resolved from the export's `surfaceId` / `volumeId` / `subdomainId`. When the target has no authored name, the CSV filename is shown instead; `GasPressure` has no target. |
| **Latest** | Last finite value in the file, with the kind's unit.                                                                                                                                                        |
| **Range**  | Smallest–largest finite value and the number of data rows that carry at least one finite value.                                                                                                             |

Units by kind: **SurfaceFlux** particles/m²/s; **TotalVolume** atoms; **AverageVolume** / **MaximumVolume** / **MinimumVolume** atoms/m³; **TotalSurface** `atoms (surface integral)` because it integrates the surface field over the surface (a dimension-safe label, not a per-area density); **AverageSurface** / **MaximumSurface** / **MinimumSurface** atoms/m² as surface densities; **GasPressure** Pa. **CustomQuantity** and **ReactionRateExport** omit the unit because their authored expression or rate convention does not map to one fixed display unit. **Profile1D** stays in the chart and is not duplicated in the summary.

The panel reads each run CSV once per artifact change and tolerates variable column counts, repeated headers, blank cells, malformed rows, and non-finite values, so a partially written or hand-edited CSV never breaks Results. Editing an export name or a subdomain label re-labels the existing rows without re-reading the files. The filename chip opens the artifact through the standard opener chain; CSVs open in the editor and field files route to the native VTK viewer.

### Analyze in Notebook

Run **FESTIM: Analyze Run CSV in Notebook** (`nuke.festim.analyzeRunInNotebook`) from the Command Palette and choose a workspace `.csv` result export. The same **FESTIM Results CSV** recipe and validation are available through generic **Insert Analysis** in Nuke Notebook. The insertion preview reads a bounded header and sample rows, preserves the verified column names without inventing units, and warns before inserting cells when fewer than two numeric columns are available for the optional plot. The Markdown and Python cells insert as one undoable edit after confirmation and never run FESTIM, install packages, or modify `model.py`. Rerunning the cells reads the file as stored. See [Analysis recipes](../../../nuke-notebook/docs/user/analysis-recipes.md).

### Derived series

The **Derived series** panel below the export summary combines the run's CSV columns into named post-processing curves. **Add series** opens a small form:

- **Name** — the label used in the chart legend, saved list, and run report.
- **Unit (optional)** — a display unit. When it is left blank, an unambiguous unit is suggested from the sources (`left_flux + right_flux` keeps `particles/m²/s`; a ratio has no unit).
- **Expression** — a bounded arithmetic expression over the loaded source identifiers.
- **Sources** — one chip per CSV column. Click a chip to insert its identifier at the cursor. Multi-column CSVs contribute one chip per column; `Profile1D` files stay in the profile chart and are not offered as time-series sources.

The grammar is deliberately small: `+`, `-`, `*`, `/`, parentheses, unary minus, numeric literals, and `abs`, `min`, and `max`. Nothing is evaluated as Python or JavaScript. Typical workshop combinations are:

```text
left_flux + right_flux          # 1D TDS total desorption flux
no_barrier / barrier            # permeation reduction factor
abs(left_flux - right_flux)     # asymmetry between two surfaces
min(left_flux, right_flux)      # conservative lower envelope
```

The evaluator rejects unknown identifiers, missing or non-numeric columns, duplicate or non-monotonic time samples, division by zero, and non-finite results with an inline message that names the source and sample; it never charts `NaN` or `Infinity`. Series with different time grids align on their common window and interpolate linearly. Extrapolation is never performed, so a derived series covers only the time range every source provides. The preview chart updates as the expression changes; **Save series** stores it with the current run.

Saved series are **run-level** records, not project physics. They live on the newest run-history entry, survive save and reopen with the run, never change `model.py`, and are capped at four per run. Each row shows the expression, unit, latest value, finite range, aligned sample count, whether the grid matched exactly or was interpolated, and its source files. **Download CSV** writes a portable two-column `t(s),<series>` file; **Remove** deletes the series from the run. A series can be saved only while the loaded CSV artifacts belong to a successful recorded run; after a failed or unrecorded run the saved definitions stay visible but editing waits for the next successful run.

### Conservation

The **Conservation** panel turns the run's `TotalVolume` inventory and `SurfaceFlux` CSVs into an honest balance card. It selects one species and, when more than one surface is exported, either every exported surface or one surface. The signed formula is:

```text
residual = [N(t_end) - N(t_start)] + integral(J_out dt)
```

`TotalVolume` is the field integral over a volume subdomain (particles), and FESTIM's `SurfaceFlux` integrates `-D grad(c) . n + c v . n` with `n` the outward facet normal. A positive flux therefore leaves the domain; a closed, source-free case has a residual near zero. A negative residual means more inventory left the domain than the exported flux accounts for, and a positive residual means less. Results integrates the exported flux with the trapezoid rule and evaluates both terms over the overlapping time window.

The card reports one of three states:

- **Checked** — both exports exist, every volume of the selected species and every surface with a particle boundary condition is covered, the CSVs have at least two finite samples in a positive common window, and the case has no particle sources, traps, or reactions that move the species. The card shows inventory change, cumulative outward flux, residual, relative residual, and the time window. A warning appears when `|residual| / max(|inventory change|, |cumulative flux|) > 5%`; a zero baseline has no defined percentage and shows `n/a`.
- **Partial** — the balance cannot be closed: one of the two exports is missing, a source, trap, or reaction moves the species, an expected volume or surface has no export, a run CSV is missing, or a term cannot be integrated. Computed terms stay visible, and **Missing terms** and **Data issues** list exactly what is absent. A partial case is never called conserved.
- **Unavailable** — no matching `TotalVolume` or `SurfaceFlux` export targets a known species. **Open Exports** jumps to the Exports tab.

Malformed rows, empty cells, `NaN`, and infinite values are reported instead of being replaced by zero. The panel never invents a volume integral for a 3D source; a source is an unexported term until a later model includes it. Field-to-field comparison is not part of this card.

### Run comparison

The **Run comparison** panel records each successful run's export summary so repeated mesh sizes can be compared. Recording is automatic: after a run completes and its CSV artifacts load, Results stores one entry with the summary rows, the hydrogen-problem final time, and the MPI process count. Failed runs, cancelled runs, and runs that wrote no CSV sample rows are not recorded. The project keeps the newest 20 entries; the next successful run drops the oldest. Entries store summary values, units, targets, and CSV file names only, never artifact paths or raw field data.

This is a **manual mesh-convergence** workflow. Remesh with the Mesh tab's **Mesh for FESTIM** dialog, run the case, and repeat for each mesh size. The Queue can repeat scalar cases on the same mesh, but the IDE never remeshes or changes the mesh automatically.

Recorded runs appear with an inline label field. Use it to name the mesh sequence, for example `coarse`, `medium`, and `fine`. Label edits are project state and survive save/reopen. **Clear history** removes every recorded run summary after a confirmation; the CSV files on disk stay untouched.

**Summarize run** and **Compare runs** sit beside the recorded runs. Both call the read-only FESTIM capabilities and open a compact result dialog; neither starts, changes, or cancels a run and neither calls a language model. **Summarize run** reports the selected run, its latest export summary, triage findings from the bounded log tail, and the recorded history. **Compare runs** compares the chosen baseline and candidate per export with the same delta, relative-change, missing-row, and 5% flag rules shown below. Both are also available through MCP.

With two or more runs, **Baseline** and **Candidate** pick the runs to compare. The candidate defaults to the newest run and the baseline to the previous one. Each matching export row shows the baseline latest value, candidate latest value, absolute delta (candidate minus baseline), and relative change:

- Relative change is `(candidate - baseline) / |baseline| × 100%`.
- A zero baseline has no defined percentage; the row shows `n/a` and is flagged when the candidate is nonzero.
- Exports with `|relative| > 5%` show a convergence warning and the panel summarizes the flagged count. A large change usually means the mesh still controls the result; refine the mesh and compare again.
- Exports that exist in only one of the two runs stay visible as **Missing** with a "present only in the baseline/candidate run" note instead of disappearing.

Exports match by authored export id first, then by kind plus target, so a re-authored export keeps its place in the comparison. Derived series saved on both runs appear as extra **Derived series** rows matched by name, using their recorded latest values. `Profile1D` stays in the chart and is not recorded in the comparison.

### Run report

**Run report** exports the completed run as a portable summary beside the saved project. **Export Markdown report** writes `<project>-report.md`; **Export JSON report** writes `<project>-report.json`. The report is solver-free: it never runs the model, changes the case, or adds an export kind to the project. An unsaved case shows a save prompt instead of the buttons; save the project with **Save project** or **Save & Run** first.

The report covers project metadata and timestamps, environment name/type/Python and detected package versions, the validation source and findings, mesh/domain counts, solver settings, stepsize, export-time tolerances, the PETSc preset and options, MPI processes and hosts, the export summary, run-level derived series, the current run comparison when two runs are recorded, the conservation result, the artifact list, and the newest 80 log lines. Long runs report how many earlier log lines were omitted.

The Markdown and JSON payloads are portable by construction: artifact and mesh-file paths are reduced to basenames, free text is scrubbed of absolute paths, and the interpreter command is never included. The report does not perform a field-to-field diff.

### Chart and preview

The chart reads the first CSV the run writes (preferring a profile CSV when present) and plots it as a native line chart. When derived series are saved, the chart overlays them on the same time axis with a legend and a stable palette color per saved series; a profile chart stays single-series because profile depth and time are different axes. The artifact chips show only files written by the current run (not unrelated files in the working directory) and cap the display at 12 files. A failed run shows a summary banner with the most useful error line, plus the full traceback in the log.

Use **Preview model.py** from the Command Palette, the Tools menu, or **Nuke Tools → FESTIM Studio → View** to jump to the generated script in Results. Preview is available for unsaved cases and works without a FESTIM Python environment. A heat-only case previews the runnable heat model and labels the panel **model.py preview (heat model)**. Use **Copy** in the preview or **Export model.py** in the run toolbar to take the script out of the dashboard.

---

## NukeAI authoring

NukeAI can create a project from a template (`nuke.festim.createProject`), create one directly from a saved CAD document (`nuke.festim.createProjectFromCad`), and import a CAD mesh scaffold (`nuke.festim.importCadMesh`) as well as edit the loaded case. The header **Create with AI** button and the empty project state's **Create with AI** button open the same confirmed creation prompt. Creation is a confirmed write that adopts the project only after the backend save succeeds and is **not undoable**; a dirty active project is refused and a clean one needs `replaceExisting`. A template with a bundled mesh writes that mesh into the workspace first; the heat and advection-diffusion starters share `festim-meshes/unit-square-2d/`, the microstructure starter uses `festim-meshes/microstructure-2d/`, the 3D layered component and benchmark use `festim-meshes/cad-component-3d/`, the monoblock uses `festim-meshes/monoblock-3d/`, and the ARC blanket sector uses `festim-meshes/arc-blanket-sector/`.

`createProjectFromCad` runs two internal steps under one confirmation: it invokes nuke-cad's `nuke.cad.meshForFestim` command for the active or explicitly supplied saved CAD document, then builds, saves, and adopts the tagged scaffold. It is not atomic across extensions: a mesh failure creates no FESTIM project, and a save failure after a successful mesh leaves the mesh and `.festim-mesh.json` handoff on disk while the previous project stays active. The capability reports both outcomes plainly. A dirty saved CAD document is refused unless `saveDirty: true` is explicitly passed, and the flow never opens a save dialog; without nuke-cad it returns the manual fallback to export the handoff and import it from the Mesh tab.

CAD import accepts a handoff payload or a `.festim-mesh.json` manifest; with a `projectPath` it saves and adopts the scaffold, and without one it opens an unsaved scaffold that still needs **Save As**. The scaffold's missing-material and boundary-condition findings are warnings, not import failures.

NukeAI can edit Materials, Species & Reactions (name/mobility), Boundary Conditions, Settings (tolerances including time-dependent `atol`/`rtol`, the full stepsize controller, milestones, and milestone tolerance), Mesh (kind, XDMF files and tag names, vertices, graded refinement, coordinate system), Enclosures (volume, gas species, temperature, surfaces, openings, gas constant), Sources & ICs (particle/heat sources, initial conditions, implantation, species-dependent values, and checkpoint imports), Temperature & Heat (constant/`x`+`t`/conditional/expression/checkpoint/heat-handoff temperature, the heat problem with bounded settings, and the coupled transient problem), Drift (Soret, electromigration, advection, stress), Interfaces (two volumes, method, penalty, reaction rates/species), Manifolds (existing `dim` entries: name, dim, placement, material, species restrictions), and Exports (existing export classes, filenames, targets, formats, times, expressions) through preview/apply: the preview returns a `changeSet` diff, you confirm, and apply returns an undo token. The scoped-change capabilities reuse one adapter registry per collection, validate the full case, and apply only that slice. `petscOptions` stays in the Settings tab, and manifolds are created in the Manifolds tab (the AI scope edits existing dim-set entries only). The model never writes raw `model.py` or shell commands. See [Getting Started](getting-started.md) for the tool list.

Finding fixes use a narrower version of the same flow. **Explain** is a read-only capability call. **Fix with AI** opens the chat and asks the model to call `nuke.festim.suggestFindingFix` with edits scoped to the finding category (materials, species, boundary conditions, settings, mesh, enclosures, sources, initial conditions, temperature, heat/coupled problems, drift terms, interfaces, or exports); unsupported categories and cross-domain edits are rejected. Any returned preview is visible in **NukeAI changes**, where **Apply** confirmation and **Cancel**/undo follow the same stale-checked scoped proposal path as the other edits. A preview created in chat and a preview shown in Results share one in-memory proposal service, so neither surface invents a second suggestion.

---

## Project files

The durable artifact is the `.nuke-festim` JSON project. `model.py` is generated from it and may be hand-edited or run standalone, but the project file is the source of truth.
