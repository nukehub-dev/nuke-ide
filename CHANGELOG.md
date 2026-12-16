# Changelog

All notable changes to NukeIDE are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- festim-studio: New Project offers eleven validated starters plus blank, replacing permeator-probe and monoblock-permeation
- festim-studio: the 3D layered component starter copies its bundled tetrahedral mesh into the workspace and opens runnable
- festim-studio: 3D monoblock starter uses the task 08 mesh and heat solve, three materials, two LTE interfaces, and per-volume fields
- festim-studio: ARC blanket sector (3D) starter uses a bundled 10° ARC V3A FLiBe mesh with a transient tritium source and VTKHDF playback
- festim-studio: Mesh → From CAD meshes the active CAD document or imports a `.festim-mesh.json` handoff into a tagged 3D project
- festim-studio: a Quick Start guide, starter gallery, wrapped tab bar, and Results checklist Fix actions walk first-time users to a run
- festim-studio: Quick Start and validation findings sit below the tab header, and Results has its own run guide
- festim-studio: Save and Save As persist `.nuke-festim` projects from the dashboard and menu
- festim-studio: inline header rename edits name and description, header Save/Open/New actions, and an in-tab guide on every physics tab
- festim-studio: the Theia tab title follows the project name and dirty state
- festim-studio: the Environment card, Tools commands, and status bar pick the interpreter and install missing FESTIM/DOLFINx packages
- festim-studio: the dashboard tab bar shows Validate, Run, and Stop while the dashboard is active
- festim-studio: Results leads with Validate and Save & Run plus an inline findings report
- festim-studio: validation Fix and Previous/Next issue jump to the owning tab, card, and first field, and tab badges count errors and warnings
- festim-studio: Save & Run auto-saves an unsaved case and starts the run with the log in view
- festim-studio: Export model.py downloads the current generated script, and run actions stay in sync while a job runs
- festim-studio: Results artifact chips open run files, so XDMF/VTKHDF/VTX field exports render in the native viewer from the dashboard
- festim-studio: Results adds NukeAI Diagnose Case, Validate and Explain, Diagnose Run, and Explain Run
- festim-studio: the 1D TDS starter is the workshop two-trap tungsten case with Gaussian implantation and an 8 K/s ramp
- festim-studio: the continuous or discontinuous problem family is selectable, with species volume restrictions and 1D point manifolds
- festim-studio: imported CAD meshes keep named surfaces as separate surface subdomains, so front and back boundary conditions differ
- festim-studio: stress-assisted drift (`StressDriftTerm`) is authorable with V_H and σ_h, with inert warnings
- festim-studio: export-time tolerances and `Stepsize.milestone_tolerance` are authorable in Settings and emitted
- festim-studio: Results runs MPI cases with guarded process counts, adaptive stepsize, and callable solver tolerances
- festim-studio: reopening a project keeps the problem family, implicit species, traps, gas species, and run configuration
- festim-studio: checkpoint imports cover temperature, initial conditions, and particle/heat sources with backend inference and format refusal
- festim-studio: field exports accept sorted times with near-duplicate warnings and preflight mixed-domain custom-field time dependence
- festim-studio: non-Cartesian derived quantities are refused except `SurfaceFlux`, while profile and field exports remain available
- festim-studio: OpenMC tallies and checkpoint temperatures import into the active case with preview, apply, and a patched project copy
- festim-studio: same-mesh unstructured tallies import as DG0 source checkpoints with rate, scale, and units, falling back to uniform on mismatch
- festim-studio: OpenFOAM velocity, temperature, turbulent viscosity, and source fields import same-mesh with CFD-derived diffusivity
- festim-studio: the CFD field handoff dialog gains Explain CFD import with AI from bounded preview evidence
- festim-studio: Mesh → From CAD gains Explain CAD import with AI, and case summaries list resolvable entry ids for AI authoring
- festim-studio: FESTIM joins the environment health checks and the bundled container image
- festim-studio: Results summarizes each CSV export with its latest value, finite range, sample count, units, and surface/volume label
- festim-studio: CAD mesh scaffolds create named materials and surface-role boundary-condition hints without inventing Arrhenius values
- festim-studio: CAD interface surfaces create LTE interfaces, per-volume boundary surfaces, and a discontinuous scaffold with per-volume field exports
- festim-studio: Results records successful-run export summaries and compares labeled runs with deltas and a 5% mesh-convergence warning
- festim-studio: PETSc presets tune large 3D and coupled heat/hydrogen solves from Settings
- festim-studio: Results restarts a case from a checkpoint into a new unsaved project without touching the original
- festim-studio: Review & Run projects the configured case before a run, links each error to its owning card, and blocks Save & Run only on errors
- festim-studio: Mesh Coverage lists surface, volume, and region-link completeness, and Show in CAD selects the mapped CAD body from a coverage row
- festim-studio: display units (mm, mol/m³, J, bar, hours) are editable while saved values and model.py stay canonical, with CAD unit guidance
- festim-studio: Results shows live step/time/dt, Newton/residual, elapsed/ETA, process count, and a first-error jump while a case runs
- festim-studio: Results queues up to eight labeled local runs, cancels the current case, pauses the rest, and keeps the queue across tab switches
- festim-studio: Results plans bounded scalar sweeps over final time, tolerances, temperature, or a BC value with per-run folders and history labels
- festim-studio: Results adds an honest conservation card and exports a portable Markdown/JSON run report without absolute paths
- festim-studio: a first-wall tile benchmark template ships with a checked inventory reference and an opt-in full-profile run
- festim-studio: NukeAI creates projects (with bundled 3D meshes), imports CAD handoffs, and starts Ask AI actions from the active case
- festim-studio: NukeAI previews and applies sources, initial conditions, temperature/heat, coupled problems, drift, interfaces, manifolds, and exports in the shared review with session undo
- festim-studio: NukeAI creates a tagged FESTIM project from a saved CAD document in one confirmed flow and reports the mesh and import steps separately
- festim-studio: NukeAI previews run and sweep settings with environment and guard checks, then starts the existing Results queue after confirmation and keeps it cancellable
- festim-studio: Results adds Explain/Fix with AI, a confirmation-gated finding-fix review with session undo, and read-only run summary/comparison
- festim-studio: tabs, dialogs, and Results surfaces are keyboard- and screen-reader-correct, with reduced motion and an axe UI audit
- festim-studio: new starters add 1D permeation, a barrier stack, 2D heat, a pumped H2 gap, 2D advection, and a Voronoi microstructure
- festim-studio: heat-only projects generate and run the heat model as model.py without a hydrogen species
- festim-studio: Results adds bounded derived CSV series, a multi-series chart, and run-history/report persistence
- festim-studio: Results adds a TDS Fit workflow with parameter bounds, a measured CSV objective, and apply-to-copy
- festim-studio: the Drift tab adds a static spatial-expression velocity mode emitted as a vector fem.Function
- festim-studio: uploaded vector velocity checkpoints are read on the model mesh for an AdvectionTerm
- festim-studio: Materials adds an optional h_transport_materials browser with explicit picks and citations
- nuke-cad: Generate Microstructure builds a deterministic 2D Voronoi mesh with grain/grain-boundary tags and XDMF
- nuke-cad: the microstructure command exports STEP, tessellation, region manifest, and a FESTIM mesh handoff
- nuke-cad: Example projects adds a full 360° tokamak with 12 TF coils, patterned inner legs, and a full-torus build
- nuke-cad: Example projects adds an ARC V3A 10° blanket-sector sample with FLiBe, tungsten, shield, and outer-wall layers
- nuke-cad: Primitive, Defeature, and MultiTransform can now be created from the ribbon, shortcut bar, and command palette
- nuke-cad: boolean tool bodies can be picked directly in the viewport (dialog dropdowns remain as fallback)
- nuke-cad: feature dialogs explain preview failures and CoilSweep previews live; Distance X/Y and Block sketch tools join the
  More menu
- nuke-cad: Feature Tree and Model Outline rows are keyboard-navigable (Enter/Space selects)
- nuke-cad: drawings export PDF and support portrait A4/A3 sheets
- nuke-cad: pad/pocket draft angle, revolve/groove up-to ends, subtractive sweep/pipe/loft, and multi-hole patterns
- nuke-cad: drawings add A5/A2 sheet sizes in both orientations
- nuke-cad: named configurations switch whole parameter sets with sketches re-solved and curves resampled in one undoable commit
- nuke-cad: Export Python cuts subtractive pattern/lattice instances instead of merging them
- nuke-ai: the Nuke Tools sidebar lists Validate, Explain, and Diagnose FESTIM actions beside the CAD, OpenMC, and statepoint actions
- nuke-ai: domain actions and welcome quick starts disappear when their extension is not part of the build
- nuke-ai: Ask AI/Fix with AI, active context, grouped review, one confirmation, and session undo are shared across CAD, OpenMC, and FESTIM
- nuke-ai: external MCP exposes 44 read-only tools (cap raised to 50), including run explanations and CAD/OpenMC/OpenFOAM summaries
- nuke-ai: FESTIM finding-fix and run-insight tools are available in chat, with read-only MCP previews and no MCP apply path
- nuke-ai: chat falls back to a ready model when no default is configured, so Ask AI prompt actions work in fresh sessions
- nuke-ai: chat session naming uses the same ready-model fallback, and fallback-served sessions show the serving model
- nuke-ai: preview and apply OpenMC→FESTIM handoffs; preview is MCP read-only, apply is confirmed and never MCP
- nuke-ai: the opt-in MCP endpoint serves up to 30 read-only tools, including FESTIM and docs, with no apply, run, or write path
- nuke-cad: CAD Ask AI adds selection, feature, template, and two-step FESTIM prompts plus a confirmed mesh-to-handoff capability
- nuke-cad: Mesh for FESTIM builds the FEM volume/facet XDMF pair and opens a tagged FESTIM scaffold
- nuke-cad: named surfaces in the region manifest become distinct FESTIM boundary targets, with a warning when the mesher skips one
- nuke-cad: region manifests mark internal surfaces as FESTIM interfaces with two volume references
- nuke-cad: Mesh for FESTIM adds size/order/refinement options, a pre-handoff quality review, and quality/material/role metadata in the handoff
- nuke-docs: consistent sidebar names/order, full-width search, focus-returning screenshot previews, and an optional Ask AI page action
- nuke-docs: NukeAI searches and reads the shipped docs, cites the page and heading, and keeps the lookup read-only
- nuke-visualizer: temporal XDMF/VTKHDF/VTX exports gain Playback with sorted steps in the shared time-series viewer
- nuke-visualizer: Playback opens large VTKHDF series with hundreds of steps without an extraction buffer failure
- nuke-visualizer: Playback keeps a translucent boundary shell with adjustable point opacity, and Points shading exposes interior volume
  nodes with log-scale fields
- nuke-visualizer: time-series Playback gains play/pause with 0.5×–4× speed, and clipped tetrahedral volumes show a colored cross-section
  heatmap
- nuke-visualizer: XDMF/VTKHDF/VTX field viewers probe point/line values across every exported time with CSV export
- nuke-visualizer: active-view context and prompt actions give NukeAI the dataset, tab, selection, color-by, camera, and probe state
- nuke-visualizer: view recipes replay color-by, camera, clip, probe, compare, and capture steps with one confirmation for writes
- nuke-visualizer: native viewer gains slice planes (axis/position/resolution, 1/3/5 parallel planes) colored by the active field
- nuke-visualizer: slice planes follow temporal playback, gain an Ortho preset, and volume rendering adds an opacity histogram
  and crop box
- nuke-visualizer: temporal field-series and Exodus viewers gain the shared screenshot export menu
- nuke-visualizer: rectilinear grids gain isosurface shells, slice planes drag along their axis in 3D, and the volume crop
  persists in saved views
- nuke-visualizer: pane resizes (including opening Viewer Settings) re-fit narrow views to the available canvas until you
  navigate the camera yourself
- nuke-visualizer: grid isosurface shells hint to enable Smooth or Clip when they are hidden inside the opaque volume
- nuke-visualizer: DAGMC tally drape gains the full volume transfer controls (opacity curve, blend, shade, crop, histogram)
- openfoam-studio: a five-tab workbench opens, saves, and reopens `.nuke-openfoam` projects, with guided slab, FFTF, and OFFBEAT templates
- openfoam-studio: the custom Case tab adds a numbered build/check guide, and copy actions report through IDE notifications
- openfoam-studio: the Environment card labels runtime paths, and toolchain setup opens the managed installer in a terminal or a focused
  Manage toolchains dialog
- openfoam-studio: toolchain rows name their root and Managed state, validate detected trees on registration, and offer Repair in terminal
- openfoam-studio: an environment checklist and registered toolchains select foamForNuclear, OpenFOAM, GeN-Foam, OFFBEAT, MPI, and OpenMC
- openfoam-studio: Nuke Tools lists OpenFOAM Toolchains to open the register, validate, pin, and remove panel
- openfoam-studio: a Sweeps tab runs up to five values for one guided-slab or FFTF parameter, resumes variants, and exports the comparison
- openfoam-studio: streamed runs report phase, time, k-eff, power, residuals, and logs with cancellation and saved attempt snapshots
- openfoam-studio: custom laminar, heated, and fluid–solid cases use block or named Gmsh meshes, MPI, named boundaries, and OpenMC heating
- openfoam-studio: external cases open read-only with fields, patch histories, CSV export, and a same-mesh FESTIM snapshot handoff
- openfoam-studio: the OpenMC statepoint handoff detects zones, materials, and universes, previews ranges, and writes a patched project copy
- openfoam-studio: Results plays saved fields, compares attempts in linked panes, and samples points, lines, and cut planes at exact writes
- openfoam-studio: temperature isosurfaces and inlet-seeded streamlines save named views that reopen at the exact solve write
- openfoam-studio: remote SSH and Slurm runs reconnect to jobs and download selected checkpoints in bounded batches with per-write status
- openfoam-studio: Run Review groups setup, runtime, mesh, and solver findings and opens the exact field, patch, log line, or artifact
- openfoam-studio: a dockable run monitor and Results outline chart residuals and Courant number and focus exact attempts and writes
- openfoam-studio: the channel benchmark, three-grid GCI study, two-layer fixture, and integrated transient heat budgets report verdicts
- openfoam-studio: a docked mesh inspector shows both fluid and solid artifacts, logs, metrics, Gmsh zones, and verified checkMesh cell sets
- openfoam-studio: one engineering HTML report and matching JSON evidence include the attempt, mesh, runtime, and verification
- openfoam-studio: existing OpenFOAM trees register as logical toolchains, validate, and pin per project or globally
- openfoam-studio: attempts record launcher, toolchain, and observed runtime; Continue compares changes before an explicit launch
- openfoam-studio: NukeAI explains cases, runs, findings, studies, mesh findings, and thermal terms with exact retained links
- openfoam-studio: NukeAI previews template and custom-case edits, run plans, view recipes, and project creation with confirmation and undo
- openfoam-studio: NukeAI gains Explain this sweep and Fix readiness with AI actions, and run explanations fall back to the latest
  saved attempt
- openfoam-studio: the MSFR starter is now buildable (reduced wedge-sector model ported from the FFN 2D_MSFR tutorial and
  qualified by a real run)
- openfoam-studio: the SmallESFR starter is now buildable (reduced wedge-sector model ported from the FFN tutorial and qualified
  by a real run)
- openfoam-studio: the HTGR starter is now buildable (reduced pebble-bed wedge sector ported from the FFN 3D_HTR-10 tutorial and
  qualified by a real run)
- openfoam-studio: SmallESFR, MSFR, and HTGR runs report wedge model metrics (sector power and inlet/outlet temperatures; HTGR
  adds peak pebble fuel temperature)
- openfoam-studio: imported cases can become editable copies with one reversible `controlDict` end-time edit without changing the source
- openmc-studio: the Simulation tab shows a Nuke Core environment card with change and install actions
- openmc-studio: send a comparison statepoint or tally to FESTIM Studio's handoff dialog
- openmc-studio: completed statepoints offer Send to OpenFOAM Studio when the optional extension is installed, prefilling the handoff dialog
- openmc-studio: the Simulation tab gains Explain this run with AI (k-eff and entropy trends, tally warnings)
- openmc-studio: validation, CSG, DAGMC, tally, and comparison add Ask AI, Explain, and Fix with AI, with previews in the AI review panel
- openmc-studio: Ask AI groups settings, sources, materials, and tallies into one setup plan with one confirmation and one plan-level undo
- openmc-studio: the Simulation Dashboard opens to templates, project open, and XML import when no project is active
- openmc-studio: the New Project gallery adds a fusion TBR blanket starter with tunable Li-6 enrichment, first-wall thickness, and breeder
  thickness
- openmc-studio: the New Project gallery adds a TRISO fuel compact starter with tunable enrichment and particle pitch

### Changed

- festim-studio: Validate, Run, and Stop stay in the Results Run panel; the header keeps Save, Open, and New
- festim-studio: the project rename pencil and 2px active-tab marker match OpenMC Studio
- festim-studio: the dashboard uses the official colored FESTIM mark
- festim-studio: the environment installs the supported FESTIM 2.2 line (`>=2.2,<2.3`) and flags builds outside it
- festim-studio: the empty dashboard keeps project actions centered when they wrap
- festim-studio: heat handoff and heat-only runs use the heat problem settings, and steady heat-only cases are valid
- festim-studio: GasPressure resolves the named gas species in both preview and run codegen
- nuke-ai: AI Chat uses the Torus icon and a theme-colored 3D welcome mascot with a soft glow and click reactions
- nuke-cad: the viewport groups NukeAI context commands and prompts in one menu beside Search
- nuke-cad: the Tokamak with divertor example is now the 180° sector card beside the full 360° variant
- nuke-core: Nuke Tools adds a launcher with pins, workbench shortcuts, ranked keyboard search, and a header layout switch
- nuke-core: Nuke Tools uses softened official OpenMC and FESTIM marks and the flat NukeAI Torus icon
- nuke-core: Nuke Tools browse order puts NukeAI, CAD, and Visualizer before the studio workspaces, with nested compact-list groups visually
  separated
- nuke-core: optional toolchain providers register machine-local descriptors and resolve logical project pins with no providers or probes in
  a bare build
- nuke-docs: docs navigation and search follow the built extension set, hiding excluded extensions while cross-links still resolve
- nuke-visualizer: the empty viewer adapts to narrow panes and lists supported formats on demand
- openfoam-studio: the Case tab focuses on the active project, and readiness rows name the interpreter, source script, or remote host
- openfoam-studio: thermal and OpenMC heating forms share aligned grids, run and remote actions sit in bordered footers, and blocked runs
  notify instead of pinning inline text
- openfoam-studio: local run timeout is a user setting (`openfoamStudio.runTimeoutSeconds`, default 3600s, up to 7 days)
- openfoam-studio: sweeps freeze the configured run timeout at creation, and remote profiles gain a transfer timeout (default 1800s)
- openfoam-studio: named Gmsh fluid–solid cases support local MPI with per-region decomposition
- openfoam-studio: editable case copies edit any simple numeric `controlDict` entry, not only `endTime`
- openmc-studio: the dashboard header uses the official colored OpenMC mark
- openmc-studio: the dashboard header adds the OpenMC Studio eyebrow and groups project actions
- openmc-studio: the dashboard and DAGMC Editor each group NukeAI actions in a single header dropdown
- openmc-studio: the rename tooltip anchors to the pencil instead of the project name
- openmc-studio: the environment installs the supported OpenMC 0.15.3–0.16 line and warns on newer builds

### Fixed

- festim-studio: steady heat handoffs no longer require a transient case, and heat BCs stay in heat_model.py
- festim-studio: Preview model.py opens the current case's generated script in Results
- festim-studio: every dashboard section keeps an add action in empty and populated states
- festim-studio: Save & Run on a new case runs in the saved project's folder instead of failing with a spawn error
- festim-studio: generated and previewed templates run as written (material bindings, trap names, export volumes)
- festim-studio: monoblock, ARC blanket, and permeator templates run on their authored meshes and coordinate systems
- festim-studio: the dashboard tab bar keeps a stable height across tabs
- festim-studio: Results shows only artifacts written by the current run and surfaces the failing error line
- festim-studio: readiness sits before Run, the Mesh summary icon renders, and the model.py preview no longer duplicates Export
- festim-studio: Run log sits under the run controls, artifacts render as compact chips, and the chart has axes and grid lines
- festim-studio: the 1D TDS starter validates cleanly; implicit species without shared sites warn instead of failing validation
- festim-studio: readiness reflects the latest validation result instead of claiming Ready to run
- festim-studio: surface-derived exports (SurfaceFlux, TotalSurface, and the other surface quantities) launch with FESTIM's `surface=` keyword
- festim-studio: Run uses the Environment card's interpreter and reports a missing interpreter with a clear message
- festim-studio: creating a new project clears the previous active case and tab-local run state
- festim-studio: UFL and Python expression fields span the form width, grow with their content, and show a valid example when empty
- festim-studio: MPI runs fold per-rank derived CSV rows into one canonical profile even when the writer emits a single header
- festim-studio: heat and coupled model generation no longer sends PETSc options to the heat problem
- festim-studio: the run log header shows the active run phase and names the generated script without an absolute path
- festim-studio: the one-run comparison card keeps spacing below the recorded-run row
- festim-studio: Results charts label both axes and use the CSV quantity for the y axis
- festim-studio: discontinuous cases no longer pass the continuous-only `element_immobile` argument to FESTIM
- festim-studio: CAD handoff import no longer waits on dashboard focus before adopting the scaffold
- festim-studio: NukeAI case summaries expose material, species, and temperature entry ids for scoped previews
- festim-studio: SurfaceFlux exports whose surface id matches a volume id no longer fail validation
- festim-studio: CSV export summary values, ranges, and file names stay aligned across rows
- festim-studio: the template picker scrolls its card gallery internally so Parameters and Create stay visible
- festim-studio: the New Project template details pane accepts keyboard focus so scrollable content is reachable
- openmc-studio: the template picker scrolls its card gallery internally so Parameters and Create stay visible
- festim-studio: the Python GasPressure path resolves top-level speciesIds and emits gas_constant like the preview
- festim-studio: heat transient/finalTime authored in the Temperature & Heat tab are honored by both generators
- festim-studio: the TS generator registers boundary surfaces in the hydrogen problem, fixing a TDS run divergence
- festim-studio: heat-only runs no longer emit a hydrogen model or require a species
- festim-studio: the ARC blanket-sector wedge cut faces are no-flux symmetry planes, with plasma-facing and outer fluxes reported
  separately
- festim-studio: CFD field handoff refuses fields it cannot verify instead of copying mismatched dofs
- festim-studio: New Project numeric parameters display very large and small values in scientific notation
- nuke-cad: 2D microstructure facet XDMF uses line topology that DOLFINx/FESTIM read
- nuke-cad: multi-block triangle facet XDMF is written as one Triangle topology so FESTIM can read 3D CAD meshes
- nuke-cad: Mesh for FESTIM is hidden from the menu, palette, and Nuke Tools when FESTIM Studio is excluded from the build
- nuke-cad: Mesh for FESTIM writes one `exterior` facet group for models without named surfaces, so the mesh loads in FESTIM and boundary conditions stay authorable
- nuke-cad: per-volume refinement fields in Mesh for FESTIM follow the active theme's input background, border, and text colors
- nuke-core: Nuke Tools tiles wrap labels at word boundaries instead of breaking them mid-word
- nuke-essentials: decorative section icons are hidden from screen readers so section headings stay clean
- nuke-cad: boolean preview failures show their reason, shortcut-bar disabled tools explain why, and the last native title
  attributes use shared tooltips
- nuke-cad: spreadsheet parameter edits are refused while a referencing sketch is open, and Export Python emits
  MultiTransform compositions
- nuke-essentials: tooltips flip and clamp by their measured box to stay fully inside the viewport instead of clipping at
  screen edges
- nuke-essentials: the notification center stacks flat rows with separators instead of applying toast shadows and rounding to every entry
- nuke-visualizer: XDMF/VTKHDF/VTX field files open with the first array selected for colour-by and the Viewer Settings sidebar visible, with a loading state while the field is prepared
- nuke-visualizer: DOLFINx/FESTIM XDMF and VTKHDF field exports convert on VTK 9.6+ and multi-grid XDMF is read instead of rejected
- nuke-visualizer: the time-series Reload action re-extracts the series through the backend instead of reading the data file as JSON
- nuke-visualizer: saved-field differences preserve solver precision and compare the same selected vector component
- nuke-visualizer: sample placement waits for the selected frame and offsets along the stored plane normal
- nuke-visualizer: clipped volumes over 100k cells keep a hollow cut with a status note instead of stalling, and playback reuses
  the boundary shell across steps
- nuke-visualizer: the slice position readout and slider follow in-3D plane drags live instead of updating only on release
- openfoam-studio: benchmarks, reports, sweeps, and heat budgets follow the selected attempt inputs and exact write
- openfoam-studio: the installer builds OpenFOAM and FFN under the managed root; the environment card links to toolchain selection
- openfoam-studio: remote batches start before downloads and incomplete checkpoints stay scoped to the affected write
- openfoam-studio: toolchain pins, removed records, and editable-copy includes fail closed instead of attaching elsewhere
- openfoam-studio: Results, the monitor, and the outline keep exact field, patch, log, and write selections across reloads
- openfoam-studio: mesh selection, derived-view cache eviction, OFFBEAT hour labels, and line exports stay consistent
- openfoam-studio: Run readiness reports missing utilities, parallel templates partition correctly, and OFFBEAT shows fission gas release
- openfoam-studio: streamed runs preserve pending progress and cancellation, and starter actions stay readable in both themes
- openfoam-studio: the recent-project popover drops removed files, keeps its empty state inside the popover, and closes when another header
  menu opens
- openfoam-studio: workspace settings can no longer select the sourced OpenFOAM script, and failed remote submissions no longer leave
  attempts running
- openfoam-studio: guided forms cap meshes at 2M cells and 64 processes, and the managed installer pins its foamForNuclear commit and
  verifies the OpenFOAM tarball checksum
- openfoam-studio: remote downloads verify a SHA-256 manifest before publishing, stopped remote working directories can be cleaned
  up, and stale-run detection is no longer fooled by reused PIDs
- openfoam-studio: the toolchain dialog reflects the session environment check, and Repair is de-emphasized while the active
  toolchain is ready
- openfoam-studio: dashboard action outcomes now appear as IDE notifications instead of inline status boxes
- openfoam-studio: Results summary accepts the case directory recorded by the active project, not only saved-run cases
- openfoam-studio: AI project creation lists all six buildable starters (SmallESFR, MSFR, and HTGR included)
- openfoam-studio: wedge templates run on a 10-degree sector so near-axis cells stay well conditioned for coupled solver
  mapping
- openmc-studio: source summaries and Quick Position controls keep bottom spacing in narrow panels
- openmc-studio: the dashboard keeps its NukeAI menu available when project prompts are unavailable
- openmc-studio: materials generation falls back to a natural element such as C0 when the cross-section library has no isotopes of that
  element

## [0.4.0] - 2026-11-07

NukeIDE 0.4.0 introduces festim-studio, a no-code workbench for FESTIM finite-element hydrogen transport (heat, multi-material, drift, enclosures, interfaces, manifolds, checkpoints) with CAD mesh ingestion, a native results viewer, and NukeAI-assisted authoring, alongside a CAD XDMF export.

### Added

- festim-studio: drift editing, 2D/3D ingestion and responsive dashboard
- festim-studio: AI-assisted case editing, templates and parallel runs ship
- festim-studio: enclosures, interfaces and manifolds run in-IDE
- nuke-cad: gmsh meshes export to XDMF with tagged volumes and facets for finite-element transport
- festim-studio: CAD meshes, drift analysis and checkpoint restarts run in-IDE
- nuke-visualizer: XDMF, VTKHDF and VTX results open in the native viewer
- festim-studio: heat, multi-material transport and full physics vocabulary run in-IDE
- festim-studio: 1D permeation runs in-IDE with 1D mesh, materials, BCs and CSV/profile results

## [0.3.0] - 2026-11-05

NukeIDE 0.3.0 unifies NukeAI behind one capability catalog, extends safe OpenMC edits to project metadata, advanced settings, and fixed-source sources, adds a parametric CAD component library, and completes a theme-and-accessibility pass across empty states, action menus, and viewers.

### Added

- nuke-ai: safe edits preview and apply OpenMC project name, description, and author changes with confirmation and session-scoped undo.
- openmc-studio: NukeAI reads the run mode and every supported OpenMC settings value before previewing an edit.
- openmc-studio: NukeAI advanced settings edits cover output, particle cutoffs, and kinetics (IFP) with nested-safe undo and IFP/inactive cross-checks.
- openmc-studio: NukeAI previews, applies, and undoes independent OpenMC source add/update/remove edits for fixed-source runs, with a read-only source inventory.
- nuke-cad: parametric components add box, cylinder, tube, sphere, cone, and plate-with-hole templates with editable dimensions and radius/diameter aliases.
- nuke-cad: mechanical component templates add L bracket, flange, stepped shaft, pipe with bore, and bolt-circle plate starters.
- nuke-cad: nuclear component templates add hex cell, control-rod guide tube, and assembly grid plate starters.
- nuke-essentials: a shared compact action menu supports host icons, icon-only triggers, keyboard navigation, focus return, and top/bottom placement.
- nuke-ai: embedded action menus make the read-only context actions visible in the statepoint loader, CAD search launcher, and DAGMC editor.
- nuke-visualizer: the statepoint viewer header and empty loader expose Ask About Context, Explain Statepoint, and Diagnose Statepoint.
- openmc-studio: the DAGMC editor header exposes NukeAI actions while the Simulation tab keeps its validation and run groups.

### Changed

- nuke-ai: the chat prompt, chat tool list, Diagnostics tool list, skill allowlists, and MCP read-only allowlist are generated from one capability catalog, so enabled capabilities cannot silently disappear.
- nuke-cad: component-template count parameters rebuild the requested pattern or hole array at creation time instead of staying at the shipped count.
- nuke-cad: NukeAI actions move beside the floating CAD search launcher and open upward, keeping the ribbon uncluttered and the menu clear of dialogs.
- nuke-cad: Feature Tree uses an indented tree-list glyph, distinct from OpenMC Geometry's cell hierarchy.
- nuke-cad: BOM, Model Outline, and Feature Tree empty states use the shared card, drop duplicate status rows, and offer New CAD Document/Open CAD Viewport actions.
- nuke-visualizer: CSG/DAGMC outlines, Dataset Inspector, and Viewer Settings use the shared empty-state card; OpenMC geometry/tally cards align at the top.
- nuke-visualizer: CSG Outline uses one overlapping-primitives glyph in its empty card, sidebar/tab icon, and Nuke Tools entry, keeping it distinct from OpenMC Geometry.
- nuke-visualizer: OpenMC Geometry uses the same cell-node glyph in its tab, Nuke Tools entry, and empty card.
- nuke-ai: Diagnose CSG Geometry uses the shared CSG primitives glyph instead of the old symbol icon.
- nuke-essentials: the generic code Outline view is closed in the default shell; reopen it from View → Outline for code files.

### Fixed

- nuke-cad: the Appearance opacity field uses the themed input chrome instead of a white native number field, and opacity-only edits keep the theme body color.
- nuke-cad: the duplicate unsaved dot behind the document toolbar is removed; the toolbar's own dot is the single indicator.
- nuke-essentials: the Welcome page scrolls vertically when walkthroughs and recent workspaces exceed the viewport.
- nuke-essentials: recent-workspace rows keep a flat hover surface instead of underlining the path.
- nuke-essentials: illustrated empty-state icons and CAD mask glyphs render at the intended size instead of Theia's 16px codicon default.
- nuke-essentials: shared dialogs, color picker, viewer bar, ViewCube, and view badges expose screen-reader names and keyboard-focus tooltips.
- nuke-ai: NukeAI action menus use an icon-only bot trigger with a tooltip, and dashboard groups use the bot icon and sentence-case labels.
- nuke-ai: detached chat windows keep the NukeAI welcome and tool-card styling.
- openmc-studio: tally and dashboard checkboxes follow the active theme, checkbox labels stay sentence case, and icon-only actions expose screen-reader names.
- nuke-visualizer: probe and find-data cards share one slot without covering each other or the bottom bar, the viewer bar wraps on narrow panels, and icon-only controls expose screen-reader names.

## [0.2.1] - 2026-11-04

### Added

- nuke-ai: Diagnose CSG Geometry and Diagnose DAGMC Model focus OpenMC project validation and diagnosis on CSG and DAGMC findings.

### Fixed

- nuke-ai: Nuke Diagnostics can call its read-only CAD, OpenMC, CSG, DAGMC, and statepoint tools again after the allowlist guard compared sanitized tool names to dotted capability ids.
- nuke-ai: contextual actions verify the active CAD document, OpenMC project, run, statepoint, or DAGMC viewer first and show the missing prerequisite instead of opening a chat or calling a model.

## [0.2.0] - 2026-11-04

NukeIDE 0.2.0 is the first release with NukeAI: an in-IDE agent that reads CAD, OpenMC, and visualization state, previews changes, and applies them with confirmation. The release also adds a complete CAD authoring loop, broader OpenMC 0.16 coverage, fully native visualization, and refreshed build and verification infrastructure.

### Upgrade notes

- NukeAI ships as an optional extension. Configure an OpenAI-compatible model provider before first use; no model is bundled.
- Workspace settings now live in `<project>/.nuke-ide/`; older workspace files still open.
- CAD AI authoring and script authoring are off by default. External MCP is off by default and read-only when enabled.

### Known limitations

- Undo is session-scoped and is discarded when the IDE session ends.
- CAD AI authoring requires an enabled setting and a saved document; script authoring is Linux-only.
- External MCP is opt-in, token-protected, read-only, and backend-global for multi-user deployments.
- NukeAI requires a configured model provider.
- Prompt-injection mitigation is an instruction hierarchy that treats tool output, files, scripts, logs, names, and labels as untrusted data; it does not sanitize content, so review proposed actions before confirming.

### Added

- build: optional extensions are selectable per build with allow/deny lists, so NukeAI and other optional features can be omitted.
- docs: screenshots cover OpenMC Studio settings, runs, materials, tallies, CSG/DAGMC, dose, CAD sketch tools, and Visualizer comparison.
- nuke-ai: the AI runtime, providers, and chat theming ship as an optional extension that can be excluded from a build.
- nuke-ai: a dedicated NukeAI agent with domain skills, a workspace context variable, read-only project resources, and Nuke Tools actions.
- nuke-ai: a one-click context chip, welcome quick actions, model setup guidance, run-status refresh, and a read-only preview gallery.
- nuke-ai: tool results render as compact cards with status, counts, warnings, previews, artifacts, and next actions; writes confirm.
- nuke-ai: truthful viewport previews and a reviewable command-to-preview history.
- nuke-ai: a read-only diagnostics agent for CAD, OpenMC projects and failed runs, statepoints, tally series, and statepoint comparison.
- nuke-ai: safe edits preview as diffs and apply with confirmation for OpenMC settings, materials, and tallies, with session-scoped undo.
- nuke-ai: reads OpenMC material, tally, geometry, and DAGMC inventories before editing, and exposes the same read-only tools over MCP.
- nuke-ai: an opt-in, token-protected MCP endpoint serves a live read-only CAD/OpenMC/Visualizer catalog with prompts and audit logging.
- nuke-ai: tool results, files, scripts, logs, names, and labels are treated as untrusted data; MCP clients receive the same rule.
- nuke-ai: NukeAI actions appear directly in CAD viewport, OpenMC validation/run, DAGMC, and tally menus.
- nuke-ai: the chat welcome, cards, and composer adapt to narrow panels, and Help opens a NukeAI-branded getting-started walkthrough.
- nuke-cad: script-first parametric CAD (build123d/CadQuery) with a live viewport and STEP export; .nuke-cad documents share the build path.
- nuke-cad: an interactive 2D sketcher with snap, constraints, driving/reference dimensions, drag solving, and sketch-local undo.
- nuke-cad: sketch tools: trim, extend, split, fillet/chamfer, slots, ellipses, B-splines, transforms, arrays, offset, external geometry.
- nuke-cad: constraint chips, valid-only context menus, snap magnet/radius, auto-dimension, a Q context bar, and relation popovers.
- nuke-cad: pad, pocket, revolve, groove, dress-ups, patterns, mirror, holes, booleans, and up-to-body/through-all ends build in order.
- nuke-cad: loft, helical sweep, sweep/pipe, lattice, 3D curves, multi-transform chains, defeature, datum planes, and modeled threads.
- nuke-cad: Feature Tree and Model Outline show datums, sketches, features, suppression, references, units, parameters, and properties.
- nuke-cad: deterministic references with fingerprint-based repair, sketch-on-face datums, and broken-reference badges keep models stable.
- nuke-cad: STEP/IGES/BREP/glTF/STL import and export, editable bodies or grounded instances, plus STEP files opening in CAD by default.
- nuke-cad: multi-part assemblies with instances, connector-frame mates, BOM, explode, STEP-assembly export, and placed-solid DAGMC export.
- nuke-cad: the W7-X generator builds 10 exact coil bodies and 5 shells as 55 instances, with a downloadable MIT-licensed STEP.
- nuke-cad: a W7-X coil study builds 4/5/6-module layouts with interference reports; a native coil sweep builds editable twisted coils.
- nuke-cad: single-sheet drawings with base/projected/section/detail views, SVG/DXF export, framed sheets, title blocks, and an inspector.
- nuke-cad: New Document templates and an example gallery include editable pincell and tokamak starters plus a downloadable W7-X sample.
- nuke-cad: Export as Python emits runnable document, imported-body, and assembly scripts that preserve units and placements.
- nuke-cad: DAGMC export uses gmsh imprint/merge with material groups and a staged log; graveyards must be flagged explicitly.
- nuke-cad: STEP carries per-solid labels and face colors, manifests accept physical-model UUIDs, and pre-export deviation gates run.
- nuke-cad: bodies carry material tags from the Feature Tree into manifest volumes, and openmc-studio receives them as material links.
- nuke-cad: FEM meshing to gmsh/Exodus/INP/VTK with gmsh or netgen, material property cards, CalculiX analysis, and OpenFOAM scaffolding.
- nuke-cad: shading modes, section planes, 3D measurements, named views, appearance overrides, material color-by, and an origin triad.
- nuke-cad: multi-select and box select, Select Other, Hide/Isolate, and a viewport context menu with fit, measure, and feature editing.
- nuke-cad: command search, pinnable ribbon sections, compact narrow toolbars, and disabled actions that explain why they cannot run.
- nuke-cad: preferences for display faceting, viewport background, navigation style, rebuild-on-edit, and cache size, plus units.
- nuke-cad: NukeAI diagnoses the active model and summarizes, inspects, and exports CAD documents to DAGMC.
- nuke-cad: CAD Edit Review ghosts pending AI proposals; a default-off setting lets NukeAI edit features, sketches, holes, and patterns.
- nuke-cad: NukeAI imports STEP/IGES/BREP bodies and adds, removes, or repositions assembly instances with review, checks, and undo.
- nuke-cad: NukeAI edits drawing sheets, sandbox-previews Python scripts on Linux, and creates Pincell component documents.
- nuke-core: the Nuke Tools sidebar aggregates every Nuke command in a searchable, state-aware view ordered design → simulate → inspect.
- nuke-essentials: shared dialog, toolbar, empty state, loading, panel, form, and viewer-chrome components unify the product UI.
- nuke-visualizer: native in-IDE viewers for tracks, collision tracks, weight windows, and voxel plots render instantly with color-by.
- nuke-visualizer: tally, source, overlay/slice, geometry.xml, multiblock, VTK, and tree View 3D viewers open with clip and pick sync.
- nuke-visualizer: DAGMC opens with volume/material/group isolation and color-by, per-axis clip, an outline tree, and graveyard filtering.
- nuke-visualizer: a labeled orientation cube, distance measure, camera controls, and a Viewer Settings sidebar serve every native viewer.
- nuke-visualizer: ParaView-style color mapping with 34 presets, custom ranges, invert/log, and volume opacity with MIP/composite blending.
- nuke-visualizer: CSG Outline offers per-cell visibility, a material tree, a Void switch, search, and selection sync.
- nuke-visualizer: tally overlays paint onto DAGMC or CSG models, including full 3D and smooth volumes, with source overlay and fading.
- nuke-visualizer: tally series charts one score across statepoints with error bars, aggregation switching, and shared-range 3D handoff.
- nuke-visualizer: a comparison workspace splits 2–4 views with linked cameras, shared color ranges, A/B labels, and a 2×2 grid.
- nuke-visualizer: point/line probes, contours, thresholds, derived fields, warp, mesh quality, statistical plots, and CSV/VTK export.
- nuke-visualizer: Dataset Inspector, Find Data, a bounding-box axes grid, color legends, and save/restore view state aid inspection.
- nuke-visualizer: screenshot export to PNG/JPEG/WebP at 1x/2x/4x with transparency and clipboard copy; Exodus exports WebM.
- nuke-visualizer: nuclear data browser with nuclide search and XS plots, NCrystal S(a,b), ENDF libraries, and material CSV export.
- nuke-visualizer: IFP kinetics, restart-preview, random-ray, and depletion per-step statepoint viewers are built in.
- nuke-visualizer: OpenMC analysis adds entropy convergence, photon contact dose, decay-photon spectra, and ICRP dose coefficients.
- nuke-visualizer: headless base.integrate, describe, export, and mesh-quality commands operate on VTK datasets.
- nuke-visualizer: Gmsh .msh files import directly, and vtk is a required dependency with a guided install when missing.
- nuke-visualizer: NukeAI summarizes and opens statepoints, captures the DAGMC viewport, and diagnoses convergence and tally coverage.
- openmc-studio: NukeAI creates template projects and exports Python; CSG geometry and DAGMC material changes preview and undo.
- openmc-studio: NukeAI summarizes and validates projects, previews and undoes run settings, diagnoses failures, and polls runs.
- openmc-studio: a full source model with file/compiled/multi sources, per-distribution bias, mesh/Tokamak sources, and surface source I/O.
- openmc-studio: rect/hex lattices, cell transforms and density, periodic pairs, boundary albedo, and CSG builder validation.
- openmc-studio: DAGMC authoring with Import CAD, one-click graveyard, optional imprint/merge refacet, and material overrides.
- openmc-studio: CE/multi-group conversion with lossless revert, macroscopic and nuclide-wise random ray, MGXS mode, and NCrystal imports.
- openmc-studio: random ray, CMFD acceleration, criticality search, FW-CADIS weight windows, and IFP kinetics workflows.
- openmc-studio: a 79-score tally catalog with every 0.16 filter type, descriptor editors, per-tally triggers, and derived tallies.
- openmc-studio: depletion advanced controls (CRAM, keff-search, feed/removal, continuation) and a custom ENDF chain builder.
- openmc-studio: a Shutdown Dose wizard runs cell/mesh R2S and D1S with dose tallies, activity/decay heat, and resumable results.
- openmc-studio: volume calculation with triggers and adopt-into-materials, plus native PNG plotting from the IDE.
- openmc-studio: advanced settings, event-based transport, photon creation, biasing, lost-particle limits, OpenMP/MPI launch, and restarts.
- openmc-studio: rectilinear and unstructured mesh authoring with library-aware checks and mesh-filter transforms.
- openmc-studio: runnable pin-cell, PWR assembly, demonstration-core, shielding, and criticality-safety templates.
- openmc-studio: XML import round-trips geometry, meshes, tallies, sources, variance reduction, depletion, settings, and plots.
- openmc-studio: a coverage page documents supported, partial, and unsupported OpenMC surfaces and what still needs Python.
- openmc-studio: dashboard tabs, domain icons, and responsive layouts fit narrow editor panels.

### Changed

- build: Theia 1.73.1 → 1.76.0, Electron 43.8.5, Node.js ≥24, React 19, lerna 10, esbuild bundling, and refreshed test tooling.
- docs: product and extension guides match the current UI, OpenMC 0.16 support, CAD schema, and actual OpenMC coverage limits.
- nuke-ai: the chat welcome uses a responsive animated bot with pointer tracking and reduced motion, and links to the in-IDE guide.
- nuke-cad: CadQuery is optional and no longer bundled; build123d/OCP remains the default CAD and scripting stack.
- nuke-cad: large-model rebuilds are faster through worker tessellation parsing, incremental scenes, and reused overlap verdicts.
- nuke-cad: overlapping additive pattern/mirror instances union instead of erroring, and cross-body overlaps warn instead of aborting.
- nuke-cad: STEP imports skip DAGMC/FEM export by default for fast loads; script builds still export.
- nuke-cad: DAGMC surface-sense verification is a hard error, while watertightness and overlap remain reported diagnostics.
- nuke-cad: viewport chrome gains grouped labelled toolbars, overflow menus, icon-only document actions, and a Start a model launcher.
- nuke-cad: New Document is disabled while a document is open, and the Empty template opens the Create Sketch plane picker directly.
- nuke-cad: saving a script-source model rebuilds the viewport; STEP-source models are unaffected.
- nuke-core: spec-aware dependency installs use a canonical package registry with drift detection.
- nuke-docs: Documentation can open a specific guide page from an in-IDE link.
- nuke-essentials: workspace settings live in `<project>/.nuke-ide/`; Save Workspace As defaults to `*.nuke-workspace` (older formats open).
- nuke-visualizer: viewer headers simplify, sidebars match CAD, tab titles drop Native, and Dataset Inspector tables gain sticky headers.
- openmc-studio: OpenMC 0.16 is supported with typed plots, PPM fallback, and updated TokamakSource gates.
- openmc-studio: source bias moves to each source distribution, with legacy energy bias migrating on load.
- openmc-studio: dashboard, geometry, tally, optimization, and comparison windows reflow to narrow editor panels.
- openmc-studio: the installer drops the obsolete OpenMC Plotter option; native plotting covers that workflow.
- openmc-studio: native plotting uses one plot-type chooser when empty, keeps a live plot selected, and clears stale outputs.

### Removed

- nuke-visualizer: the trame/ParaView server, reverse proxy, and dependencies are removed; converters and native viewers cover the seam.

### Fixed

- app: the startup splash tracks real loading progress and never blanks out on slow connections.
- docker: the image Python environment ships working build123d with the OCP 7.9 shim and a version guard.
- docs: GitHub-rendered guides use portable relative links; images, anchors, and cross-extension links resolve, and CAD notes are corrected.
- nuke-ai: capability tools appear when a document opens, script authoring follows its switch, and CAD/OpenMC tools are advertised.
- nuke-ai: NukeAI is the default chat agent on a fresh profile, and the general agent can run CAD, OpenMC, and statepoint diagnostics.
- nuke-ai: script source inspection asks before text leaves the IDE, and MCP reads share session rate limits and the audit ring.
- nuke-ai: preview writes reject symlinks, history redacts credentials and undo tokens, and oversized previews fall back to bounded text.
- nuke-ai: MCP rejects initialize bursts beyond 16 sessions, and Clear Preview History deletes the validated folder after confirmation.
- nuke-cad: sketch selections, transforms, snapping, construction toggles, external-geometry picks, and dimensions stay in sync.
- nuke-cad: sketch entry/exit focuses the viewport, frames saved bounds, saves new sketches, and its chrome no longer overlaps.
- nuke-cad: drawing views select and drag reliably, keep positions, auto-fit tiny views, and follow document switches.
- nuke-cad: drawing builds use the saved path, auto-save pending edits, capture long service output, and offer Refresh imports.
- nuke-cad: document open/switch/close is generation-safe: no stale rebuilds or empty flashes, and cached opens skip full rebuilds.
- nuke-cad: edits rebuild only dirty features, full builds prime the cache, large documents open viewport-only, and clip planes scale.
- nuke-cad: viewport chrome, popovers, warnings, status pills, and measure markers adapt to theme and narrow widths without clipping.
- nuke-cad: modeling validation catches pad/pocket islands, revolve axes, disjoint cuts, unsupported parameters, and stale consumed bodies.
- nuke-cad: topology repair is atomic with clickable fingerprints, unique feature ids, and rejected pattern-above-source reorders.
- nuke-cad: DAGMC export imprints document-built pincells, tracks volumes through tag renumbering, and avoids needle or zero-area faces.
- nuke-cad: geometry scripts run isolated with timeouts on OCP 7.9, Python files stay in the text editor, and mesh/FEM jobs are cancellable.
- nuke-cad: command search floats clear of the ribbon and returns viewport focus; Edit Selected Sketch reopens on its stored datum.
- nuke-essentials: Welcome renders immediately, empty states center, ribbon contrast holds in light themes, and inputs size predictably.
- nuke-essentials: shared selects, checkboxes, sliders, search, switches, badges, and tooltips replace built-ins so controls never clip.
- nuke-essentials: shared sidebar panels scroll natively without overlay scrollbars covering content across CAD, OpenMC, and Visualizer.
- nuke-visualizer: tally numbers divide by realizations, smooth volumes stay in the model, and CSG cell boxes follow OpenMC plane senses.
- nuke-visualizer: tally overlay, slice, contour, source, and geometry tabs open instantly and render 3D, source, voxel, and grid data.
- nuke-visualizer: DAGMC outline, graveyard toggle, viewer settings, and status counts bind on open instead of staying empty.
- nuke-visualizer: viewer chrome, probe layout, step controls, ViewCube, legends, context menus, and bottom bars stay clear and themed.
- nuke-visualizer: depletion axes start at the initial state in days, orbits stay smooth on large models, and Escape works after clicks.
- nuke-visualizer: headless commands return one JSON error without tracebacks, slices render smooth, and round points replace square pixels.
- nukelab-integration: expired server tokens re-mint silently so file transfers never hang on Preparing download.
- openmc-studio: particle selectors, tally filters, mesh boundaries, source-bias and weight-window fields, derived inputs, ID chips, cards, buttons, and tabs follow the theme and fit narrow panels.
- openmc-studio: New Project cards preview their own defaults, source cards expand, and empty-state actions clear their text.
- openmc-studio: coupled DAGMC depletion runs, CAD conversions stop duplicating graveyards, and FW-CADIS checks random ray.
- openmc-studio: CE/multi-group, MGXS, k-eff search, macro materials, surfaces, cylinders, kinetics tallies, and ray_source emit valid code.
- openmc-studio: tallies, plots, weight windows, and trigger settings round-trip through XML and Python export.
- openmc-studio: project-relative DAGMC/MGXS paths survive moves, run output is excluded from the watcher, and health checks report Pillow.

## [0.1.3] - 2026-07-28

First tagged release.

### Added

- IDE shells: Theia browser application, Electron desktop application, and an
  all-in-one Docker deployment (`applications/`).
- Extensions (`extensions/`):
  - `nuke-core` — shared services, environment detection, and health checks.
  - `nuke-essentials` — core IDE workflow features.
  - `nuke-docs` — product documentation readable inside the IDE.
  - `nuke-sysmon` — system monitor widget.
  - `nuke-fileinfo` — file information views.
  - `nuke-visualizer` — trame/ParaView visualization backends with
    local (vtk.js) / remote (server-rendered) view modes.
  - `openmc-studio` — OpenMC workspace: CAD import/conversion, DAGMC tooling,
    statepoint reading, depletion and optimization runners.
  - `nukelab-integration` — NukeLab service integration.
- Python backend test suites with tiered coverage policy (lightweight
  pytest profile for logic, full-dependency profile exercised in Docker).
- CI/CD: fast PR checks (`ci.yml`), cross-platform Electron packaging with
  draft GitHub Releases on `v*` tags (`build.yml`), weekly all-in-one
  container build + smoke test (`docker.yml`), and a weekly latest-upstream
  early-warning job (`upstream-latest.yml`).
- Functional rendering smoke test (`applications/docker/render_smoke_test.py`)
  gating the trame/ParaView/VTK seam in the container.

### Fixed

- Container image now renders headless: `libosmesa6` provides the OSMesa
  software-GL backend (no X server / EGL device in the image).
- `create_view_widget` no longer requires trame-vtk at import time, so the
  lightweight test profile runs without the rendering stack.

### Changed

- Backend conda environment (`applications/docker/environment.yml`) moved to
  an all-conda-forge visualization/CAD stack (paraview 6.1.1, trame, gmsh,
  cadquery, pythonocc-core sharing conda's VTK 9.6.1); the pip
  `cadquery-ocp`/`cadquery_vtk` pins and the Dockerfile's VTK force-reinstall
  repair step are gone.

[Unreleased]: https://github.com/nukehub-dev/nuke-ide/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.3.0
[0.2.1]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.2.1
[0.2.0]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.2.0
[0.1.3]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.1.3
