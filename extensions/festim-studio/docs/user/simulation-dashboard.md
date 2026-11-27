# Simulation Dashboard

The Simulation Dashboard is the central workspace for building, configuring, and running FESTIM transport cases without writing DOLFINx/UFL. It groups the mesh (1D authoring plus 2D/3D ingestion), materials, species and reactions, sources and initial conditions, boundary conditions, drift, temperature and heat, enclosures, interfaces, manifolds, solver settings, exports, and run/results surfaces into focused tabs. See [Coverage and Limitations](coverage.md) for the exact FESTIM boundary.

---

## Opening the Dashboard

### Method 1: New Project

Choose **Tools → FESTIM Studio → New Project** or run **`nuke.festim.newProject`**. The New Project dialog opens with a blank project and the five validated starter templates; pick a card, set the name and parameters, then choose **Create Project**. Blank projects open on the Mesh tab; templates open on Results so the Setup Checklist is visible.

### Method 2: Open Existing Project

Choose **Tools → FESTIM Studio → Open Project...** or click any `.nuke-festim` file in the Explorer.

### Method 3: Command Palette

`Ctrl+Shift+P` → **`nuke.festim.openDashboard`** (`Open FESTIM Dashboard`).

Save with **`nuke.festim.saveProject`** (current path, or a prompt when unsaved) or **`nuke.festim.saveProjectAs`**. The run working directory follows the project file.

---

## Dashboard Layout

The dashboard is a single widget with a header (FESTIM Studio eyebrow, editable project name and description, case counts, and Save/Open/New icon actions) and a tab bar below. While the dashboard is active, the tab bar also shows **Validate**, **Run**, and **Stop** next to the widget title, matching OpenMC Studio. Results keeps **Validate**, **Save & Run**, **Stop**, **Export model.py**, and **Save project** in the Run panel above the run log. Tab buttons carry an icon and label; in a narrow docked panel the labels collapse to icon-only and stay available as tooltips. A dismissible **Quick start guide** sits at the top of the tab content on authoring tabs; Results has its own **How to run a simulation** guide so the checklist and run controls stay focused. Hover or click the project name to reveal the pencil; the inline form edits both name and description, Enter saves, and Escape cancels. The Theia tab title mirrors the project name and dirty state.

![FESTIM dashboard with the project header, wrapped tab bar, quick start guide, and 1D mesh editor](images/festim-dashboard.png)

### Tabs

| Tab                     | What It Covers                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Mesh**                | 1D vertices and presets, disconnected blocks, 2D/3D XDMF/DOLFINx ingestion, coordinate system, 1D volume/surface subdomains |
| **Materials**           | Single or per-species Arrhenius materials, solubility law, thermal triple, fusion library                                   |
| **Species & Reactions** | Mobile/immobile species, implicit species, `Trap` builder, all four reaction classes                                        |
| **Sources & ICs**       | Particle/heat sources (constant, implantation, expression, species-dependent), initial concentrations/temperatures          |
| **Boundary Conditions** | All eight boundary-condition classes with pressure dispatch and weak-enforcement penalty                                    |
| **Drift**               | Soret, electromigration, and advection terms (divergence form, `Pe` advisory, `OutflowBC` outlet hint)                      |
| **Temperature & Heat**  | Analytic temperature presets, standalone heat problem, steady handoff, coupled transient                                    |
| **Enclosures**          | Gas enclosures, gas species, surfaces (list/dict), pump/reservoir/flow/connection openings                                  |
| **Interfaces**          | LTE penalty/Nitsche coupling, `InterfaceReaction` kinetics with detailed-balance pre-flight                                 |
| **Manifolds**           | Codim-1 manifold volumes, codim-2 boundaries, bulk↔manifold exchange builder                                                |
| **Settings**            | Solver tolerances, transient time, element degrees, convergence criterion, stepsize, PETSc passthrough                      |
| **Exports**             | Full derived suite, custom quantities/fields, reaction rates, field files, 1D profile (GasPressure disabled)                |
| **Results**             | Export inventory (read-only), serial run/stop, log tail, CSV/profile chart, `model.py` preview                              |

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

The **Region links** audit lists the persisted CAD selector → subdomain `id` links (deterministic sorted-selector ids, remesh-stability note) with findings for unsorted order or unknown ids.

### From CAD

The **From CAD** section is the one-click handoff:

- **Mesh active CAD document** runs nuke-cad’s **Mesh for FESTIM (XDMF)** action, builds the FEM volume/facet pair, and opens the result here as a new project.
- **Import CAD mesh…** reads a `<stem>.festim-mesh.json` manifest written beside a previous XDMF pair (also available as **Tools → FESTIM Studio → Import CAD Mesh…**).

Either path creates a **scaffold**: the `MeshFromXDMF` source, one volume subdomain per volume tag, one surface subdomain per facet tag, region links, a mobile `H` species, a 573 K constant temperature, zero initial concentration per volume, and `hydrogen.vtkhdf` plus `hydrogen_inventory.csv` exports. Assign materials, boundary conditions, and sources, then run; the artifact chip opens the field in the native VTK viewer. Named CAD surfaces become surface subdomains; when the CAD manifest names none, the mesh carries one `exterior` surface subdomain covering every boundary face, so a boundary condition is always authorable. The **3D layered component** starter uses the same path with a bundled mesh and a complete two-material permeation case.

![FESTIM Mesh tab for the 3D layered component with the From CAD actions and project-relative XDMF volume and facet files](images/festim-cad-mesh.png)

**3D workflow:** author or import the geometry in nuke-cad, run **Mesh for FESTIM**, and the volume/facet `id`s come from the CAD writer’s 1-based sorted block/sideset tags. A FESTIM domain is a material volume — a monoblock, a blanket module, or a first-wall tile — not a whole tokamak or stellarator assembly; mesh the component, not the coils or the plasma.

---

## Materials Tab

Each material is Arrhenius: `D_0` (m²/s) and `E_D` (eV) give `D = D_0 exp(-E_D/k_B T)`. The **Solubility law** pick chooses **Sievert** (`P=(c/K_S)^2`, `K_S_0` m⁻³ Pa⁻⁰·⁵ with `E_K_S` eV), **Henry** (`P=c/K_H`), or **None**.

> A Sievert solubility cannot be converted to a Henry solubility by a constant factor — the law plus the dissolved species travel with every library value.

Materials author as single-species floats or per-species dict maps (keyed by species name; paired maps must share keys exactly). The **thermal triple** (`thermal_conductivity` W/m/K, `density` kg/m³, `heat_capacity` J/kg/K) feeds the heat problem. The **Fusion library** dialog lists tungsten, EUROFER97, beryllium, PbLi, and SiC, each with its law/units citation and starting values; uncurated imports stay user-owned. A direct `D: fem.Function` override stays outside the schema vocabulary (disabled boundary note; hand-edit `model.py` if needed).

---

## Species & Reactions Tab

### Species

A mobile species diffuses with the material `D`; an immobile species evolves only via reactions and sources. An **implicit species** carries the empty trap-site density `n` (float or `x`/`t` callable) and obeys no transport equation. Its **Others** field lists the trapped species subtracted from `n`; leave it empty for a constant site density. The **Trap** builder (mobile species, `k_0`/`E_k`/`p_0`/`E_p`, `n`, volume) writes the explicit triplet — immobile species, implicit species, Arrhenius reaction.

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

Pick a **Constant**, an **Implantation Gaussian** (`phi`, `Rp`, `sigma` → `phi/(sigma sqrt(2 pi)) exp(-((x-Rp)/sigma)^2/2)` emitted with `ufl`), a **Spatial expression** (`ufl` operators), or a **Species-dependent value** (species pick + contribution).

### Heat sources

A volumetric value (W/m³) plus an optional spatial expression. Temperature-dependent values are rejected.

### Initial conditions

**Concentration** and **temperature** entries accept constants, spatial expressions (`x`/`T` only, `t` rejected), and species-dependent values. Temperature accepts `x` only.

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

A value picks **Constant**, **Time-dependent (t-only)**, **Spatial (x/T, ufl)**, or **Conditional step (ufl)**. Time-only expressions are functions of `t` only (for example `1e20 if t < 100 else 0`) and must return a number; any `x` or `T` reference is rejected inline because spatial expressions need `ufl` operators. Weak enforcement needs an explicit dimensionless penalty (~10–100); weak without a penalty fails at solve time. `GasSpecies` pressures are live enclosure pressures (one global DOF in a real function space): couple them weakly with a penalty, and spatial enclosed values (`x`/`T` callable pressures) stay refused — pick the gas-species name in the Enclosures tab.

---

## Drift Tab

Drift terms assemble in **divergence form** (`J = -D ∇c + c v`); flux boundary conditions constrain the total flux, untagged boundaries are no-flux, and outlets carry the species out with an **`OutflowBC`** (the tab flags a missing outlet).

| Class                    | Fields                                                                                                                                                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SoretTerm**            | Species, subdomain, `Q*` (eV) as a constant or an `x`/`t`/`T` callable (`v = -D Q*/k_B T² ∇T`); warns when `T` is spatially uniform (the term vanishes) or when `Q* = 0` (zero drift velocity).                                                                             |
| **ElectromigrationTerm** | Species, subdomain, charge `z` (`+1` for a proton, `-1` for an electron), potential `φ` (V) as a constant or an `x`/`t`/`T` callable (`v = -z D/k_B T ∇φ`); warns for a spatially uniform potential or `z = 0`.                                                             |
| **AdvectionTerm**        | Species, subdomain, velocity as an uploaded `fem.Function` or exactly-`callable(t)` (x-bearing callables are refused), `velocityMagnitude` (m/s) feeding the cell Peclet `Pe = \|v\| h/D` advisory (refine where `Pe` is large — no stabilisation), zero-velocity warnings. |

The **Add** dialog opens the right editor per drift class and can also append the matching `OutflowBC` outlet. The deprecated `advectionTerms` alias is kept and merged at codegen with a warning.

---

## Temperature & Heat Tab

### Analytic temperature

Presets: **Constant** (K), **Spatial + time (x + t)** (for example `573 + 100 * x[0]`), **Conditional step** (for example `ufl.conditional(t < 100, 573, 773)`). Spatial forms use `ufl` operators; only `t`-only forms may use Python conditionals. A **checkpoint file** feeds `read_function_from_file` restart input.

### Standalone heat problem

The `HeatTransferProblem` solves T on its own (degree-1, read-only). Sources accept `HeatSource` only; boundary conditions accept `FixedTemperatureBC` / `HeatFluxBC` only; one `InitialTemperature`. Materials need `thermal_conductivity` always, plus `density` / `heat_capacity` when transient. Codegen emits `heat_model.py`.

### Steady handoff and coupled transient

Steady handoff passes `heat.u` to the hydrogen job on the same mesh; a mismatched mesh is refused with the `read_function_from_file` pointer. The **coupled transient** problem runs sequentially per step with equal final times and `dt = min(dt_heat, dt_hydrogen)`; matching meshes share `heat.u`, non-matching meshes interpolate with `nmm_interpolate` (emits `coupled_model.py`). `HydrogenTransportProblemDiscontinuous` / `…DiscontinuousChangeVar` stay an explained boundary.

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
`dolfinx.__version__` at runtime instead of version-string parsing. A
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
Conditions): an interface always couples two volumes.

---

## Manifolds Tab

Codim-1 `VolumeSubdomain(dim = mesh_dim-1)` volumes carry tangential
transport (the normal drift component is ignored); codim-2
`SurfaceSubdomain(dim = mesh_dim-2)` boundaries only accept
`FixedConcentrationBC` / `OutflowBC`. A manifold must sit wholly interior
or wholly exterior; without a codim-2 boundary (`ft=None`) manifold ends
get natural zero-flux and Dirichlet is refused. **Bulk↔manifold exchange**
builds the coupled pair — a bulk-side `ParticleFluxBC` plus a
manifold-side `ParticleSource` with `species_dependent_value` (`c_bulk` /
`c_man`) — converting flux (H/m²/s) to a volumetric source (H/m³/s) with
`J/λ`; manifold species may be areal or line densities. Inside the
discontinuous problem only integral exports run on manifolds, and a
manifold never shares facets with an interface.

---

## Settings Tab

| Setting                    | Meaning                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| **atol** / **rtol**        | Absolute/relative tolerances. `1e10`/`1e-10` is a common starting point for tritium concentrations. |
| **maxIterations**          | Maximum nonlinear iterations per step.                                                              |
| **Transient / Final time** | Transient problems require a final time (s).                                                        |
| **Stepsize initial value** | First timestep (s). Adaptive growth/cutback stays outside this editor.                              |
| **Element degree**         | Finite-element degree (1 by default).                                                               |
| **Immobile element**       | Immobile-species element (`CG` default, `DG` / `P→CG` supported).                                   |
| **Convergence criterion**  | SNES test (`residual` default, `incremental` supported).                                            |
| **Show progress bar**      | Maps to `show_progress_bar`; streams the run log tail in Results while the job runs.                |
| **PETSc options**          | Validated JSON passthrough (string/number/boolean values). Empty means curated defaults.            |

`snes_atol` / `snes_rtol` / `snes_max_it` are always taken from Settings; duplicates in the passthrough are rejected inline.

---

## Exports Tab

### Derived quantities (CSV)

| Export                                                                          | Output                                                                              |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **TotalVolume** / **AverageVolume** / **MaximumVolume** / **MinimumVolume**     | Derived CSV (`t(s),value`), charted after a run                                     |
| **TotalSurface** / **AverageSurface** / **MaximumSurface** / **MinimumSurface** | Surface CSV (`t(s),value`), charted after a run                                     |
| **SurfaceFlux**                                                                 | Surface flux CSV (`t(s),value`); the one derived quantity allowed outside Cartesian |
| **CustomQuantity**                                                              | Callable kwargs A/B/n/T/D/`D_<species>`/x/t → CSV                                   |

Derived filenames must end `.csv`/`.txt` with a `t(s)` header.

### Field exports and profile

Field exports write whole-field files per timestep across `vtx` / `vtkhdf` / `xdmf` / `checkpoint`. `CustomFieldExport` takes a callable over `t`, `x`, `T` plus species values. `ReactionRateExport` picks `both` / `forward` / `backward` and a reaction. `Profile1DExport` is the in-memory 1D profile. `checkpoint` (`.bp`/`.h5`) is a restart input for `read_function_from_file`, never a visualization format.

**Viewing field exports:** after a run, click the field-file chip in the Results **Artifacts** row (or open the written `.xdmf`, `.vtkhdf`, or `.bp` file in the Explorer). The native VTK viewer converts it (cached) and renders it with species colour-by (for example **Color by → Point: `H`**). Species exports keep the species name; a temperature export appears under DOLFINx's default function name `f`. Multi-subdomain VTKHDF files merge into one grid; temporal files render the latest step; derived CSVs and the 1D profile reuse the existing charts.

**Profile1DExport** is serial-only: parallel runs truncate it, so the runner stays at `mpirun -np 1`. **GasPressure** writes the live (Pa) pressure of the picked gas species and is enabled once an enclosure exists (see the Enclosures tab).

---

## Results Tab

### Environment

The **Environment** card checks only the Nuke Core–selected interpreter. It shows the environment name, interpreter path, FESTIM/DOLFINx versions, and any missing required packages. **Change environment** opens a quick pick of known Nuke Core environments; **Install packages** launches the shared install flow for missing FESTIM/FEniCSx dependencies. The same actions are under **Tools → FESTIM Studio → Environment** and the Nuke Tools sidebar. While the dashboard is open, the Nuke Core environment item also stays visible in the status bar; click it to switch interpreters, and the card updates to the new environment before Run is enabled again.

### Validate

**Validate** runs the backend validator without starting the solver and renders the findings inline: a green **Validation passed** summary or a red **Validation failed** summary with severity, message, and fix for the first findings. The Results Run panel runs the same validation and reports the counts.

### Run and stop

The Run panel holds **Validate**, **Save & Run** / **Run Simulation**, **Stop** while a job is active, **Export model.py**, and **Save project** when the case is unsaved, directly above the run log. **Save & Run** saves an unsaved project, generates `model.py` (plus `heat_model.py` / `coupled_model.py` when those problems are present), and executes it locally (serial), streaming the log tail into the Run panel and listing written artifacts. The run starts immediately after the save and scrolls the Run log into view. An unsaved case is saved into the workspace root as `<project>-<timestamp>.nuke-festim`; **Save project** and the header save action still prompt for a path. A saved project shows **Run Simulation** instead. **Stop** cancels the in-flight job. The working directory follows the project file. Below the run actions, **NukeAI · Validation** offers **Diagnose Case** and **Validate and Explain**, and **NukeAI · Run** offers **Diagnose Run** and **Explain Run**; each opens a read-only chat with the active case attached. If NukeAI is excluded from the build, the groups disappear.

### Chart and preview

The chart reads the first CSV the run writes (preferring a profile CSV when present) and plots it as a native line chart. The artifact chips show only files written by the current run (not unrelated files in the working directory) and cap the display at 12 files. A failed run shows a summary banner with the most useful error line, plus the full traceback in the log. The **model.py preview** shows the generated script with **Copy**; **Export model.py** in the run toolbar downloads the preview directly. The backend writes the run-path script from its Python generator, so keep the TypeScript preview and Python generator in sync when editing codegen.

---

## NukeAI authoring

NukeAI can edit Materials, Species & Reactions (name/mobility), Boundary Conditions, Settings, Mesh (kind, XDMF files and tag names, vertices, graded refinement, coordinate system), and Enclosures (volume, gas species, temperature, surfaces, openings, gas constant) through preview/apply: the preview returns a `changeSet` diff, you confirm, and apply returns an undo token. `petscOptions` stays in the Settings tab. The model never writes raw `model.py` or shell commands. See [Getting Started](getting-started.md) for the tool list.

---

## Project files

The durable artifact is the `.nuke-festim` JSON project. `model.py` is generated from it and may be hand-edited or run standalone, but the project file is the source of truth.
