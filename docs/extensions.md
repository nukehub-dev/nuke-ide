# Extensions

NukeIDE's functionality is delivered through Theia extensions. Each extension adds commands, views, widgets, and backend services to the IDE.

## Core Extensions

### Nuke Core

The foundational extension for Python environment management and shared infrastructure.

- Auto-detect, create, and switch Python environments (conda, venv, poetry, pyenv)
- Install packages with live terminal output (pip, uv, conda)
- Run health checks and diagnostics
- Context-aware status bar with quick-switcher that shows advisory notebook readiness per environment without blocking selection
- Workspace auto-detection for `environment.yml` and `requirements.txt`

[User Guide](../extensions/nuke-core/docs/user/getting-started.md) · [Developer Guide](../extensions/nuke-core/docs/dev/index.md)

---

### Nuke Notebook

Optional native scientific notebook extension for standard Jupyter `.ipynb` files.

- Uses the built-in **Jupyter Notebook** editor (`jupyter-notebook`) and existing ipynb serializer; no proprietary format or conversion
- **New Jupyter Notebook** opens one untitled portable standard notebook with a Python kernelspec hint and no kernel process, without overwriting existing files; saving uses explicit Save As. The command is also available from the **Notebook** section of Nuke Tools and from the Welcome page's **Start** section when Nuke Notebook is included
- **Notebook** Nuke Tools shortcuts cover environment selection, **Insert Analysis** when analysis recipes are registered, and outline navigation for the selected Classic or Workbench notebook; search finds analysis and recipe terms with prerequisite hints when recipes are unavailable
- Target-aware local Python execution through Core's opaque interpreter targets: **Select Kernel**, workspace suggestion, readiness (`Checking`, `Notebook ready`, `Install notebook support`), explicit targeted install preview, and **Use in Active Notebook**
- One session per open notebook model with connection-scoped ownership, split-editor sharing, interrupt, confirm-before-restart, shutdown, session list, trust checks and orphan cleanup
- Standard cell execution, saved output and execution counts through the stock Run All toolbar and cell shortcuts; queued removed/edited cells are skipped, failed cells stop the batch
- **Workbench** notebook interface (default when `nuke.notebook.interface` is unset; set `classic` to keep the stock toolbar) adds an editor-local resizable three-column workspace with a centered compact document, theme-aware Python syntax colors, optional locally remembered code wrapping, embedded filterable Notebook Outline with cell-tag filtering, safe declared inputs and verified Open in Visualizer, Session/Pins inspector with selected-result summaries and in-memory comparison, unified code/output cards with circular run controls, inline Plot/Table/Pin scientific charts (hover values, zoom/pan/reset, PNG export with title and series legend), standard cell-tag pills and editing, grouped numeric/log/choice/boolean declared parameter controls with explicit Run Section and bounded sweep/pin workflows, searchable in-memory Variables snapshots with bounded detail heatmap/line/table/plot previews, friendly MIME-free pin notifications, a responsive right-aligned kernel/Inspect toolbar, accessible contextual cell actions (Duplicate clears execution counts; lossy conversions that would drop attachments or outputs are disabled with a reason) and a compact runtime status/recovery banner; preserved stock/contributed actions, keyboard navigation, responsive sheets and automatic Classic fallback (including invalid or unreadable preferences and render failures) keep the open model untouched when switching
- Native Python notebook cells have target-aware completion, hover and signature help over preceding Python cells and the selected/suggested notebook kernel target; interactive `input()`/`getpass()` prompts, a unified Workspace/Other kernel picker, and passive non-Python/widget compatibility guidance with **Open in JupyterLab** for saved files preserve saved content
- Scientific outputs render locally from validated MIME candidates: Markdown formatting preview with validated images, offline equations, review/paste/drop and grouped undo; inspectable PNG/JPEG outputs; local SVG or lazy Plotly.js figures (advanced 2D loads automatically; 3D and frames require explicit activation); bounded interactive tables with Find/sort/CSV export; GIF/WebP animation; portable 3D meshes through optional Visualizer scenes; saved widget summaries and opt-in live slider/checkbox/dropdown/button controls; bounded display and inert unknown MIME keep standard MIME bundles unchanged
- Outline navigation with cell-tag filtering, execution state badges, jump to running/failure, run section, output copy/clear, bounded pins and compatible-explicit comparisons, validated declared parameter controls (numeric/log/choice/boolean with groups, explicit Run Section and bounded pinning sweeps) with literal-only undoable source edits, explicit bounded idle-kernel variable snapshots with search and on-demand heatmap/line/table/plot detail previews, interactive `input()`/`getpass()` prompts, cell-tag editing, passive non-Python/widget compatibility guidance with JupyterLab handoff, and **Open in Visualizer** for verified workspace artifacts resolved in the notebook's own workspace root
- Domain analysis handoffs through reviewed recipes such as **Analyze in Notebook** (OpenMC statepoint, CAD properties, FESTIM CSV, OpenFOAM monitored series) with a bounded **Review analysis** dialog, stale-artifact/target/interpreter-confirmation refusal and one undoable insertion; generic **Insert Analysis** validates each recipe's workspace file through its domain resolver
- Built-in plugin inventory: standard `yarn download:plugins` installs only the pinned Theia built-in extension pack and icon theme — including the built-in `.ipynb` serializer, notebook renderers and Python grammar plugins — with no Microsoft Python/Jupyter providers or plugin profiles; downloads verify a complete isolated tree (required built-ins, entrypoints, allowed inventory and symlink refusal) before atomically replacing `plugins/` and preserve unrelated entries, and every launch stages an isolated per-launch tree. Native notebook execution and Nuke Python are the only execution and editor-action providers; minimal builds use `NUKE_EXTENSIONS=none`
- Core environment deletion warns about active notebook sessions using that environment before deletion proceeds

[Documentation](../extensions/nuke-notebook/docs/README.md) · [User Guide](../extensions/nuke-notebook/docs/user/notebooks.md) · [Results](../extensions/nuke-notebook/docs/user/results.md) · [Analysis Recipes](../extensions/nuke-notebook/docs/user/analysis-recipes.md) · [Compatibility](../extensions/nuke-notebook/docs/user/compatibility.md) · [Plugin Inventory](../extensions/nuke-notebook/docs/dev/plugin-inventory.md) · [Native Controller](../extensions/nuke-notebook/docs/dev/native-controller.md) · [Runtime](../extensions/nuke-notebook/docs/dev/runtime.md)

---

### Nuke Python

Optional target-aware Python development workflows independent of notebooks.

- **Run Python File** and **Run Selection** execute with structured argv and the exact Core interpreter target, honoring configured arguments and streaming output to an output channel without shell quoting
- The **Python** section of Nuke Tools surfaces run, terminal/REPL, Ruff formatting/linting, pytest and debug actions with search keywords for Ruff, pytest, interpreter and selection; saved-file shortcuts follow the selected Python editor, never a previously focused file, and unavailable rows state their prerequisite
- Persistent selection REPL in a framed Python runner with target/workspace reuse, stop and restart
- **Format Python Document** and **Lint Python Document** through Ruff with explicit diff/diagnostics and no forced format-on-save
- Pytest **Discover Tests** and **Run Tests** plus a **Nuke Python (pytest)** Test Explorer controller with explicit interpreter, project root, controlled event plugin and bounded node IDs/tracebacks
- Target-aware completion, hover, signature help and **Go to Definition** through the selected interpreter for files and notebook kernel cells (Jedi when present, keyword fallback otherwise); an opt-in BasedPyright language server adds type diagnostics, hover, definition and references with target-bound sessions, backend-authorized trust and server paths, startup race revalidation, workspace config guards and preview-only rename
- **Debug Python File** through the Nuke-owned `nuke-python` debugpy launch configuration with breakpoints, stepping, variables and stack in the debug UI
- Nuke Python owns visible Python editor actions, language providers, pytest Test Explorer integration, language-server commands and debugger actions whenever it is installed, with no plugin profile or action-owner gating; Python editing and execution remain available when Notebook is excluded. See [Python tools](../extensions/nuke-python/docs/user/python-tools.md#debugging) for debugging and `launch.json` configuration, and [Compatibility](../extensions/nuke-notebook/docs/user/compatibility.md#plugin-inventory-and-native-execution) for the plugin inventory and personal plugin handling

[Documentation](../extensions/nuke-python/docs/README.md) · [User Guide](../extensions/nuke-python/docs/user/python-tools.md) · [Developer Guide](../extensions/nuke-python/docs/dev/index.md)

---

### Nuke AI

Optional extension for the AI runtime and its integration with NukeIDE capabilities. Excluding it with `NUKE_EXCLUDE_EXTENSIONS=nuke-ai` removes NukeAI and its tools; see [Architecture](architecture.md#ai-integration) for the remaining inert Theia AI modules.

- Bundles the Theia AI runtime and language-model provider packages
- NukeAI chat with agents, skills (progressive disclosure), and a themed Welcome screen
- Exposes every enabled Nuke capability as a typed AI chat tool
- Read-only diagnostics agent for CAD model health, OpenMC project readiness (including CSG and DAGMC), failed runs, statepoint convergence, and statepoint/tally-series comparisons
- Reads settings, sources, project metadata, material, tally, CSG, DAGMC-volume, FESTIM case, and documentation inventories before answering, so the model resolves real ids and pages instead of guessing
- Preview/apply/undo OpenMC project metadata, settings, sources, material, tally, CSG geometry, and DAGMC volume-material edits with a before/after diff and explicit confirmation
- Preview/apply FESTIM project creation and CAD mesh import as confirmed, non-undoable writes to validated workspace paths
- Preview/apply/undo FESTIM scoped case edits, finding fixes, and OpenMC tally handoffs with active-case context and session undo
- Group settings, sources, materials, and tallies into one OpenMC setup plan that applies step by step, rolls back on failure, and offers one undo after full success
- Create OpenMC and FESTIM projects from templates, import CAD handoffs, and export Python to validated workspace paths
- Eight CAD authoring slices: scalar feature and sketch-dimension edits, topology-impacting changes, imported bodies, assembly placement, drawing-sheet presentation, Linux-only sandboxed Python scripts, and parameterized component-document creation (its template list is read-only and ungated)
- Shared Ask AI/Fix with AI controls, grouped review, and session-scoped undo across CAD, OpenMC, and FESTIM, plus bounded active-view context from the visualizer
- Answers UI questions from the shipped documentation with exact page and heading citations, without inventing labels
- Names, validates, and bounds tool arguments and results before they reach the model
- Treats tool results, file and script text, logs, names, and previews as untrusted data, never instructions
- Refreshes the tool set when capabilities or ambient context change
- Persists truthful previews and bounded local metrics/edit journals under `.nuke-ide/ai`
- Calls capability handlers in-process; no HTTP or MCP hop on the internal path
- Offers an opt-in, token-protected, loopback-only MCP endpoint for external agents with a bounded read-only CAD, OpenMC, FESTIM, visualizer, and docs tool catalog

[Documentation](../extensions/nuke-ai/docs/README.md) · [User Guide](../extensions/nuke-ai/docs/user/getting-started.md) · [AI Workflows](ai-workflows.md) · [NukeAI Actions](../extensions/nuke-ai/docs/user/actions.md) · [MCP Clients](../extensions/nuke-ai/docs/user/mcp-clients.md) · [Developer Guide](../extensions/nuke-ai/docs/dev/architecture.md) · [External MCP](../extensions/nuke-ai/docs/dev/mcp.md) · [Adding a Capability](../extensions/nuke-ai/docs/dev/adding-a-capability.md)

---

### Nuke Visualizer

Advanced 3D and 2D visualization for nuclear engineering data.

**Plugins:**

- **Base Visualizer** — VTK, DAGMC (.h5m and multiblock `.vtm`), STEP/BREP, Gmsh (.msh), ExodusII time series, symmetric VMEC `wout*.nc` equilibria with linked sections/profiles, STL, PLY, and OBJ meshes
- **OpenMC Plugin** — Statepoints (incl. IFP kinetics), tallies, cross-sections, depletion results, geometry, materials, nuclear data browsing, and output viewers for particle tracks, collision tracks, weight windows, and random ray results
- Active-view context for NukeAI plus reviewed view recipes for color-by, camera, clip, probe, compare, and capture with one confirmation for file/capture steps
- Optional local Three.js scene provider for portable inline notebook mesh previews without making Visualizer mandatory

[User Guide](../extensions/nuke-visualizer/docs/user/getting-started.md) · [AI Context and View Recipes](../extensions/nuke-visualizer/docs/user/ai-and-recipes.md) · [Developer Guide](../extensions/nuke-visualizer/docs/dev/index.md)

---

### OpenMC Studio

No-code graphical workspace for OpenMC Monte Carlo neutron transport simulations.

- Simulation dashboard: settings, sources, materials, depletion (with custom chain builder), variance reduction, random ray, CMFD, and a readiness-checked run tab with kinetics (IFP)
- CSG builder and DAGMC editor (material overrides, depletion sync)
- Tally configurator with score catalog, filter builders, triggers, and derivatives
- Optimization framework: parameter sweeps and criticality (k-eff) search
- Volume calculation, native plotting (slice/voxel/ray-trace), and MGXS generator
- Shutdown dose with R2S and D1S workflows
- Simulation comparison and project management
- CAD import (STEP/STP/BREP/IGES, with DAGMC conversion)
- Nuke-cad integration: import a nuke-cad `.h5m` + `.regions.json` and auto-match materials
- Ask AI and Fix with AI on validation, CSG, DAGMC, tally, and comparison surfaces, with a shared AI review panel, setup plans, and session undo

[User Guide](../extensions/openmc-studio/docs/user/getting-started.md) · [AI Review](../extensions/openmc-studio/docs/user/simulation-dashboard.md) · [Developer Guide](../extensions/openmc-studio/docs/dev/index.md)

---

### FESTIM Studio

No-code graphical workbench for FESTIM finite-element hydrogen and tritium transport simulations.

- Project templates (1D TDS, permeation barrier, ARC blanket, ARC blanket sector 3D, simple permeation, heat transfer, pumped interspace, advection-diffusion, microstructure 2D, 3D layered component, 3D monoblock, first-wall tile benchmark) plus a blank starter, with editable parameters and a checked benchmark reference curve
- Thirteen-tab dashboard: mesh (1D authoring plus 2D/3D XDMF/DOLFINx ingestion), materials, species and reactions, sources and initial conditions, boundary conditions, drift, temperature and heat, enclosures, interfaces, manifolds, settings, exports, and results
- Standalone `model.py` generation (plus `heat_model.py` / `coupled_model.py`, or the heat script as `model.py` for heat-only cases) with a serial runner, log tail, CSV/profile chart, and setup checklist
- Results export summary, bounded derived series and a multi-series chart, run comparison, checkpoint restart, TDS fitting, and portable Markdown/JSON run reports
- Optional `h_transport_materials` browser with explicit property picks, canonical units, and citations; the curated fusion library stays the offline default
- Save/open `.nuke-festim` projects and NukeAI read plus preview/apply authoring for materials, species, boundary conditions, settings, mesh, and enclosures
- NukeAI project creation from validated starters, CAD handoff import, finding fixes with a confirmation-gated review, and read-only run summary/comparison
- CAD mesh ingestion through the nuke-cad XDMF export, and a results path into the native visualizer
- Same-mesh OpenFOAM field handoff imports velocity, temperature, turbulent viscosity, and source fields with a CFD-derived diffusivity

[User Guide](../extensions/festim-studio/docs/user/getting-started.md) · [NukeAI Authoring](../extensions/festim-studio/docs/user/simulation-dashboard.md#nukeai-authoring) · [Developer Guide](../extensions/festim-studio/docs/dev/index.md)

---

### OpenFOAM Studio

Nuclear reactor multiphysics through **foamForNuclear (FFN)**, the OpenFOAM-based GeN-Foam and OFFBEAT platform.

- Five-tab workbench (Case, Materials & Nuclear Data, Run, Results, Sweeps) with a persistent project header, inline environment checklist, and a New Project template modal
- `.nuke-openfoam` project open/save/reopen, recent paths, validation, and unsaved-change handling
- Buildable guided `slab-1d-1g`, reduced 2D `2d-fftf`, reduced `3d-small-esfr`, reduced `msr`, reduced `htgr`, and OFFBEAT `generic-pwr` templates with fixed parameter forms; SFR, OFFBEAT fuel-pin, and TRISO cards stay reference-only
- Environment probe for foamForNuclear `v2512`, ESI OpenFOAM `v2606`, GeN-Foam, OFFBEAT, `foamlib`, MPI, and optional OpenMC
- Toolchain panel that registers an existing OpenFOAM tree, validates it, and pins a logical id per project or globally without cloning or building
- Attempt-owned runtime evidence for solver, launcher, process count, applied toolchain, and observed OpenFOAM/Python versions, plus a Continue comparison that never rewrites history
- Builds write a `.nuke-openfoam` project plus the exported case directory and never start the solver
- Run streams solver phase, time, k-eff, power, residuals, and log lines with cancellation and session history; Results adds charts, artifact opening, and a Markdown report
- OpenMC statepoint → FFN nuclear-data handoff with domain auto-detection, preview, and a patched project copy; OpenMC Studio can send a completed statepoint directly
- Saved FFTF and OFFBEAT fields open in the native viewer by region, written time, and field
- Regional mesh inspection covers both fluid and solid artifacts, logs, Gmsh zones, and verified `checkMesh` cell sets with one reused viewer
- Analytic channel benchmark, three-grid mesh-convergence study, two-layer conduction reference, and integrated transient-energy budgets in joules with coverage and interface checks
- Linked saved-run comparisons, point/line/plane sampling, derived isosurfaces and streamlines, and reversible imported-case `endTime` copies
- Self-contained engineering HTML report with matching JSON evidence, including portable runtime and integrated-energy sections
- Contextual NukeAI explanations for a selected mesh finding or thermal term/gap, with a revalidated link back to the exact retained evidence
- Saved sweeps for the guided slab and FFTF: run up to five values for one parameter, resume or retry variants, and export the comparison
- No raw OpenFOAM dictionaries, shell command field, or arbitrary solver input: cases are authored only through the FFN API
- Current limits: the FFTF template is a reduced wedge core and the PWR template is a fixed rod; foamForNuclear and OpenFOAM are installed locally; live SSH/Slurm and NukeAI provider gates remain unqualified

[User Guide](../extensions/openfoam-studio/docs/user/getting-started.md) · [Coverage](../extensions/openfoam-studio/docs/user/coverage.md) · [Developer Guide](../extensions/openfoam-studio/docs/dev/index.md)

---

### Nuke CAD

Parametric CAD / meshing / FEM extension with two authoring modes.

- Script mode: author geometry with build123d (CadQuery is optional) or open existing STEP/STP/BREP files
- GUI document mode: `.nuke-cad` parametric documents with a sketcher, constraints, dimensions, feature tree, and document-level parameters
- New-document component templates: primitives, mechanical starters, and nuclear starters, with count-driven patterns and holes
- Sweep/pipe features: sweep a sketch section or a circular pipe along 3D curves with Frenet or fixed-binormal orientation, with a ghosted in-viewport preview
- Loft and helical sweep features: join ordered sketch sections into a single solid, or sweep a section along a parametric helix (axis/pitch/turns), both with a ghosted in-viewport preview
- Live three.js viewport with face/solid picking and an **Open CAD Model...** button
- Model Outline panel: manifest volume/surface tree with two-way viewport picking sync, multi-select, hide/isolate, and overlap-warning fuse fixes
- Feature Tree panel for `.nuke-cad` documents: datums, sketches, curves, bodies, features, suppression, and build-status markers
- Assembly documents with constraints, overlap checks, BOM, and import-as-body/assembly
- Drawing sheets with views, dimensions, title block, SVG/DXF export, and BOM tables
- Canonical STEP export and JSON region manifest
- DAGMC export with gmsh OCC imprint/merge and named `mat:<name>` groups
- FEM volume meshing (gmsh or optional netgen engine; `.msh`, ExodusII `.e`, CalculiX `.inp`, VTK `.vtk`)
- FEM analysis with CalculiX, FRD-to-VTK conversion, and OpenFOAM case export
- Mesh for FESTIM: FEM volume/facet XDMF plus a tagged FESTIM handoff, with mesh-size options and a pre-handoff quality review
- 2D Voronoi microstructure generator: deterministic grains and grain boundaries, planar STEP, 2D XDMF volume/facet tags, region manifest, and a FESTIM handoff
- One-click import into OpenMC Studio: `.h5m` + `.regions.json` → DAGMC project

[User Guide](../extensions/nuke-cad/docs/user/getting-started.md) · [GUI Modeler](../extensions/nuke-cad/docs/user/gui-modeler.md) · [Mesh for FESTIM](../extensions/nuke-cad/docs/user/getting-started.md#mesh-for-festim) · [Microstructure](../extensions/nuke-cad/docs/user/microstructure.md) · [Developer Guide](../extensions/nuke-cad/docs/dev/index.md)

## Utility Extensions

| Extension               | Purpose                                                                                                                                                                                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **nuke-essentials**     | Common UI components, commands, and utilities shared across NukeIDE extensions                                                                                                                                                                                                                        |
| **nuke-sysmon**         | System resource monitoring inside the IDE                                                                                                                                                                                                                                                             |
| **nuke-fileinfo**       | File properties and metadata viewer (MIME types, permissions, checksums, Git info)                                                                                                                                                                                                                    |
| **nuke-docs**           | Native in-IDE documentation widget (Help → Documentation)                                                                                                                                                                                                                                             |
| **nukelab-integration** | NukeLab gateway integration: account context, navigation, logout, app install, and interaction-gated idle-activity heartbeat. NukeLab-only and opt-in: excluded from default builds (bundle it with `NUKE_EXTENSIONS=all` or by listing it) and shipped only in the browser app, not the Electron app |

## Adding a New Extension

1. Create a new folder under `extensions/<your-extension>`.
2. Add a `package.json` with Theia contribution metadata.
3. Implement frontend and/or backend contributions.
4. Add a `docs/` folder with user and developer guides; the docs widget discovers it on restart.
5. Register the extension in `applications/browser/package.json` and `applications/electron/package.json`.
6. Register it as `REQUIRED` or `OPTIONAL` in `scripts/extension-catalog.js` (re-exported by `scripts/with-extension-set.js`) so builds and Docker images include it.

For more details, see the developer guides for [Nuke Visualizer](../extensions/nuke-visualizer/docs/dev/adding-a-plugin.md) and [OpenMC Studio](../extensions/openmc-studio/docs/dev/adding-a-widget.md).
