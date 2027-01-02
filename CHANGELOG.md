# Changelog

All notable changes to NukeIDE are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.0] - 2027-01-02

NukeIDE 0.6.0 adds scientific reference comparisons in Nuke Notebook with multi-calculation overlays, scale and uncertainty
controls and portable sessions, and brings symmetric VMEC equilibria to Nuke Visualizer with linked sections, field-period
playback and composite figure export. Notebook sweeps, pin routing and Results layouts receive UX refinements.

### Added

- nuke-notebook: Expand a Reference comparison into a main-area analysis tab and return to the same Results view.
- nuke-notebook: Positive spectra spanning several decades offer a log10 X shortcut without changing the default scale.
- nuke-notebook: Compare one reference with up to three calculations using legends, separate masks, expanded tables and long exports.
- nuke-notebook: Switch Reference charts between linear, log10 and symlog axes with guarded refusals.
- nuke-notebook: Toggle supplied reference and calculation uncertainty bars with exact readouts.
- nuke-notebook: Save and reopen portable local `.nuke-comparison.json` sessions as detached frozen comparisons with fresh IDs.
- nuke-visualizer: Explore symmetric VMEC equilibria with 3D angle shortcuts, equal-scale R–Z cuts and linked radial profile values.
- nuke-visualizer: Play one VMEC field period with paused defaults, speeds, loop and pause-on-inactivity without new conversions.
- nuke-visualizer: Export composite VMEC equilibrium figures and inspect interior field surfaces with a fixed Viridis tesla legend.

### Changed

- nuke-notebook: Reference charts appear after applying, with collapsible metadata and shorter uncertainty legends.
- nuke-notebook: Reference CSV exports use file-local source labels in the existing ID columns.
- nuke-notebook: Comparison charts keep lines unfilled, label applied pairs in PNG exports, warn on pending edits and compact narrow tables.
- nuke-notebook: Sweeps show progress/Stop in run strip, explain notebook-wide edit cancellation, Previous sweep rows and distinct pin runs.
- nuke-notebook: Edits in any notebook section now stop a sweep with a notebook-scoped warning.
- nuke-notebook: Narrow Results rows give previews more room and Pinned identifies the selected snapshot’s source notebook.
- nuke-notebook: Pin cards use captured cell labels and runs distinguish repeated sweep values.
- nuke-notebook: Result pickers show readable cell, run, output and result-kind labels with technical MIME values kept in details.
- nuke-notebook: Source checks use one batch snapshot instead of rescanning per cell.
- nuke-visualizer: Dataset exports never overwrite existing files, VMEC hides unsupported actions, and Fit view frames full geometry.
- build: Refresh dependencies (Theia 1.78.1, Vitest 5.1.2, Vite 8.4.6, Three 0.188, Plotly 4.4, KaTeX 0.19, systeminformation 6.8).

### Fixed

- nuke-notebook: Aligned Reference tables keep numbers on one line and scroll under fixed headers.
- nuke-notebook: Pin Output and Show Output in Results follow the selected main notebook from Nuke Tools, the Results dock or a terminal and refuse replaced or stale outputs.
- nuke-visualizer: Narrow VMEC editors keep more room for 3D and composite figures show a larger equal-scale R–Z section.

## [0.5.0] - 2026-12-30

NukeIDE 0.5.0 introduces native Notebook Workbench and Nuke Python with scientific rendering and opt-in live widgets, plus
CAD guided sketching, local recovery, CadQuery previews and directed explode views.

**Upgrading from 0.4.0**

- Nuke Notebook and Nuke Python replace the bundled Microsoft Python and Jupyter extensions. Personal extensions stay installed.
- Open an existing `.ipynb` file without conversion and choose **Select Kernel** to run it with a local Python environment.
- For remote kernels, unsupported widgets, non-Python execution or notebook debugging, open the same file in JupyterLab.
- To debug Python files, create a `nuke-python` launch configuration. NukeIDE leaves existing configurations untouched.
- Keep a copy of NukeIDE 0.4.0 if your workflow requires the bundled Microsoft extensions.

### Added

- nuke-cad: Follow the first-solid guide to sketch a rectangle, save it and build a box with Pad.
- nuke-cad: Reopen up to five recent models per workspace and review Python scripts before running them.
- nuke-cad: Search the Feature Tree by name, type or material and filter by build status or suppression.
- nuke-cad: Trace parameter uses from Model Outline to the affected features in the tree.
- nuke-cad: Solver Diagnostics highlights conflicting or redundant constraints without changing your selection.
- nuke-cad: Jump from build errors to the failed feature and edit its parameters while other solids remain visible.
- nuke-cad: Preview the matching face or edge before applying a repair.
- nuke-cad: Enter width, height, length, angle or radius directly while placing sketch geometry.
- nuke-cad: Preview and validate Pocket, Revolve, Groove, Fillet and Chamfer in dedicated editors.
- nuke-cad: Drag a handle to adjust Pad length, blind Pocket depth or Fillet radius. Press Escape to restore the value.
- nuke-cad: Filter picks by body, face, edge or vertex and use contextual actions to sketch, measure, isolate or edit.
- nuke-cad: Fit all selected visible solids or use Previous View to revisit up to ten camera positions.
- nuke-cad: Repeat the last feature with a fresh dialog and the current selection.
- nuke-cad: Pin favorite commands, revisit recent commands and search keyboard shortcuts in document and sketch modes.
- nuke-cad: Turn on local recovery to reopen unsaved models and completed sketch geometry as separate copies.
- nuke-core: Environment pickers show notebook readiness and let you distinguish environments that share a Python executable.
- nuke-core: Deleting a Python environment warns you about active notebook sessions that use it.
- nuke-essentials: The Welcome page offers a New Jupyter Notebook shortcut when Nuke Notebook is included.
- nuke-notebook: Run local Python kernels, preview missing packages and install notebook support in the selected environment.
- nuke-notebook: Navigate headings and cells in the Outline. Run Section follows the selection even as you scroll.
- nuke-notebook: Interrupt, restart or shut down a kernel and jump directly to running or failed cells.
- nuke-notebook: After a lost connection, restart in the same environment without automatically rerunning cells.
- nuke-notebook: Use completion, hover and signature help with the notebook kernel and preceding Python cells.
- nuke-notebook: Answer `input()` and masked `getpass()` prompts in the editor. Cancel interrupts the waiting cell.
- nuke-notebook: Format Markdown with a toolbar and live preview that stacks below the source in narrow editors.
- nuke-notebook: Insert inline and display LaTeX equations in Markdown and preview them offline without a kernel.
- nuke-notebook: Edit standard cell tags, filter the Outline by tag and remember your Wrap Code preference.
- nuke-notebook: Switch between plots and tables, inspect values, zoom, pan and export charts as PNG images.
- nuke-notebook: Pin results in memory and compare compatible snapshots across runs.
- nuke-notebook: Copy visible text, tracebacks, JSON and Markdown directly from a cell's output in Workbench.
- nuke-notebook: Search variables in an idle kernel and preview scalars, arrays and DataFrames as text, charts or tables.
- nuke-notebook: Adjust declared parameters with sliders, dropdowns and checkboxes. Preview and undo edits without running code.
- nuke-notebook: Run a section with up to eight parameter values and pin successful results. Editing the section stops the sweep.
- nuke-notebook: Analyze OpenMC statepoints, CAD models, FESTIM results and OpenFOAM series in editable notebook cells.
- nuke-notebook: Find Insert Analysis in Nuke Tools with notebook shortcuts for environment selection, analysis and outline.
- nuke-notebook: Open verified notebook inputs in Nuke Visualizer from the workspace that contains the notebook.
- nuke-notebook: Markdown cells render validated attachment, data-URI and trusted workspace images with review, paste/drop and grouped undo.
- nuke-notebook: Matplotlib, Seaborn, Pillow and PyVista images rank validated formats, with original-byte download and decode fallback.
- nuke-notebook: Inspect images in outputs, Results and Markdown: zoom, fit, actual size, fullscreen, copy, download and keyboard controls.
- nuke-notebook: Advanced Plotly 2D figures load local Plotly.js automatically; 3D/frames activate explicitly; simple charts keep SVG.
- nuke-notebook: Structured Pandas data-resource tables: indexes, Find/sort, CSV, plots, Inspect as table; `display(df)` HTML stays inert.
- nuke-notebook: Bounded GIF/WebP and Plotly players open paused with play, speed, stepping, reduced-motion pause, full view and frame save.
- nuke-notebook: Preview CadQuery solids and colored assemblies in 3D without a setup cell or file export.
- nuke-notebook: Inline 3D meshes show saved fallbacks and field summaries; optional Visualizer Interact shares context budgets.
- nuke-notebook: Saved widgets stay disconnected; trusted sessions enable rate-limited, revocable slider/checkbox/dropdown/button controls.
- nuke-python: Run Python files with arguments or send selected code to a persistent REPL in the selected environment.
- nuke-python: Use Jedi for completion, hover, signature help and Go to Definition in Python files.
- nuke-python: Format and lint Python with Ruff and review diagnostics in the Problems panel.
- nuke-python: Discover and run pytest tests in Test Explorer and inspect failures by file or test case.
- nuke-python: Debug saved Python files with debugpy using breakpoints, stepping, variables and the call stack.
- nuke-python: Optionally start experimental BasedPyright support for diagnostics, references and rename previews.
- nuke-python: Find Run Python File, Run Selection, terminal/REPL, Ruff, pytest and debug in Nuke Tools with selected-file shortcuts.

### Changed

- nuke-cad: Search and filter components and example projects by category in New Document.
- nuke-cad: Sketch tools show names, placement prompts and suggested constraints for the selected geometry.
- nuke-cad: Ribbon sections, feature actions and the sketch palette adapt to narrow panes.
- nuke-cad: Pad shows the extrusion extent, highlights invalid fields and reports preview progress beside the controls.
- nuke-cad: Empty assemblies start with a compact Add Instance button.
- nuke-cad: Undo and Redo name the action. Creating a feature and its new body takes one Undo step.
- nuke-cad: Preview dependent features before deletion and undo the entire deletion in one step.
- nuke-cad: Section cuts limit picking, box selection and measurement to visible geometry.
- nuke-cad: Exit Isolation restores the previous visibility settings. Show All clears isolation.
- nuke-cad: Exploded measurements are temporary and cannot be pinned. Reset Explode restores normal measurements.
- nuke-cad: Explode separates crowded and nested bodies at 100% and adds Auto, X, Y, Z and custom direction choices.
- nuke-cad: Switching models or closing a viewport prompts you to resolve unsaved work and active edits.
- nuke-core: Plugin downloads verify built-ins before replacement and leave running IDE sessions and private projects untouched.
- nuke-core: Nuke Tools places Notebook and Python after NukeAI and explains prerequisites on unavailable workflow rows.
- nuke-essentials: Light and dark themes distinguish Python keywords, numbers, strings, functions and types.
- nuke-notebook: Workbench opens by default with a resizable Outline and inspector. Select Classic in Settings and reopen to switch.
- nuke-notebook: Review missing packages and terminal commands in a dialog before installing notebook support.
- nuke-notebook: Workbench uses native scrolling, shared tooltips and clearer cell menus.
- nuke-notebook: Saved outputs display without a kernel. Unsupported notebooks and widgets outside the native set offer Open in JupyterLab.
- nuke-notebook: Output selection ranks validated formats instead of MIME order, and malformed images fall through to a safe alternative.
- nuke-notebook: Advanced 2D Plotly figures add an explicit Wheel zoom toggle, and Results mirrors live widget values read-only.
- nuke-notebook: Results dock rows show readable captions in a scrollable list with preview actions and collapsible details.
- nuke-visualizer: Contributes an optional local Three.js provider for inline notebook mesh previews without making Visualizer mandatory.

### Removed

- nuke-core: The default installation no longer includes `ms-python.python`, `ms-toolsai.jupyter` or their companion extensions.

### Fixed

- festim-studio: FESTIM dashboard empty-state actions keep accessible names and tooltips when compact labels are hidden.
- nuke-ai: Bundled desktop skills load without triggering a misleading large-workspace warning.
- nuke-cad: Editing a feature preserves existing body names. Rejected features leave no temporary body or undo entry.
- nuke-cad: New Document stays available with an open model and confirms before replacing unsaved or active work.
- nuke-cad: Recent models include new templates and examples. A delayed open can no longer replace a newer selection.
- nuke-cad: Retrying a recent Python model asks for confirmation again. Removing a pending entry cancels its open.
- nuke-cad: Clearing recent commands also clears Repeat. Cancelling the file picker lets an existing model load finish.
- nuke-cad: Changing a draft or switching documents clears outdated previews. Disabled previews show the correct prompt.
- nuke-cad: Body selection skips hidden solids and Find in Feature Tree reveals collapsed or filtered features.
- nuke-cad: Cached builds show their Built checkmark and Pad resets clear old extent, direction and draft settings.
- nuke-cad: Dialog icons align with their labels and build messages use the correct singular and plural forms.
- nuke-cad: Saves, model opens and template creation preserve edits made while those operations are in progress.
- nuke-cad: Recovery keeps the latest draft when an older copy is saved or discarded.
- nuke-cad: Headless FESTIM and region selection commands report errors without opening dialogs. Escape closes the repair menu.
- nuke-cad: Large STEP files open with a more suitable display tolerance. Interrupted builds explain possible memory pressure.
- nuke-core: Conda and uv package installs use the chosen interpreter even when the workspace uses another environment.
- nuke-core: Python package checks keep the IDE responsive at startup and preserve your selected environment.
- nuke-core: Incomplete plugin downloads leave the existing installation intact. Packaged apps check for missing plugins at startup.
- nuke-core: Desktop installations can launch Python tools for notebooks, CAD, FESTIM and OpenFOAM.
- nuke-essentials: Status bar controls stay reachable in narrow windows and at 200% zoom.
- nuke-essentials: Theme text, controls and switch states meet contrast targets across all six themes.
- nuke-essentials: The Welcome switch has an accessible name, saves the latest rapid choice after closing and reverts failed saves.
- nuke-notebook: Reselecting an updated environment uses its new kernel and startup errors no longer pile up in cell output.
- nuke-notebook: Run All waits for your kernel selection to finish without asking you to choose twice.
- nuke-notebook: Adding code after the last Python cell is removed or converted to Markdown keeps the new cell runnable before saving.
- nuke-notebook: Installation checks finish when the installer exits without waiting for you to close a shell.
- nuke-notebook: Code cells keep their height as you hover or select them.
- nuke-notebook: Python errors show readable tracebacks in cells and Results. Copied errors omit JSON wrappers and terminal color codes.
- nuke-notebook: New notebooks stay untitled until saved. Save As protects newer edits and detects competing file changes.
- nuke-notebook: Save As identifies recovery copies when a conflict prevents restoring the original file.
- nuke-notebook: Saved analysis cells keep their source information when you reopen a notebook in NukeIDE or JupyterLab.
- nuke-notebook: Opening the Notebook Results dock renders existing outputs and pinned results immediately.
- nuke-notebook: Results comparison charts stack the title above the y-axis label instead of overlapping it.
- nuke-notebook: Duplicating a cell clears its outputs and count. Conversions that would lose attachments or outputs are blocked.
- nuke-notebook: Reopening after discarding edits restores the saved file. Large notebooks respond faster during runs and scrolling.
- nuke-notebook: Keyboard focus returns to the correct editor after closing a menu or pane, including in split views.
- nuke-notebook: Screen readers can access precise result values and hear when a variable snapshot is ready.
- nuke-notebook: Plotly heatmaps announce samples; DataFrame tables keep duplicate columns and rounded-value warnings distinct.
- nuke-notebook: Saved widget guidance stays one passive banner and unsupported widget bundles keep safe text or image fallbacks.
- nuke-notebook: Unsupported frames and older CadQuery outputs explain how to proceed instead of showing object addresses.
- nuke-notebook: Saving an output with blocked content keeps its original plain-text alternative across reopens.
- nuke-notebook: Markdown editing keeps space below the caret with the preview hidden.
- nuke-notebook: Cell menus stay inside the editor when Notebook Results or another sidebar is open.
- nuke-notebook: Rotating a 3D preview no longer drags the cell. Plotly Full view fills the window above the notebook controls.
- nuke-notebook: Literal HTML in Markdown stays inert even with encoded angle brackets; code fences and inline code stay literal.
- nuke-notebook: Heatmaps: hidden traces, nonuniform/duplicate/ambiguous coordinates, missing cells, colors or axis mismatch use Plotly.js.
- nuke-notebook: Animation save/full view wait for drawing; decode errors stay by last frame; stepping labels match; unmount cleanup runs.
- nuke-notebook: Live widget callbacks disable other controls/inspection until idle, reject duplicates and clear controls on output changes.
- nuke-notebook: Notebook shortcuts and Insert Analysis act on the selected notebook when Nuke Tools is focused and reject stale previews.
- nuke-notebook: Insert Analysis resolves validated per-recipe artifacts so FESTIM CSV/OpenFOAM monitor files preview like direct commands.
- nuke-notebook: Review analysis uses a bounded scrollable dialog with warnings, generated cells and the selected cell's current position.
- nuke-notebook: Analysis confirmation refuses stale artifacts, recipes, notebooks and interpreter targets; new previews refresh.
- nuke-notebook: Analysis review resolves Suggested environment per destination and qualifies multi-root nested target paths.
- nuke-python: Run, selection, Ruff and debug commands stay bound to the selected Python editor instead of a previously focused file.
- nuke-visualizer: Cross-section options load on demand and the IDE stays responsive while Visualizer scripts run.
- nuke-visualizer: The thermal scattering picker lists materials from your OpenMC library and flags fallback choices.

## [0.4.0] - 2026-12-19

NukeIDE 0.4.0 introduces OpenFOAM Studio, a five-tab foamForNuclear/GeN-Foam/OFFBEAT workbench with templates, managed toolchains, live runs, sweeps, field results, verification, and OpenMC/FESTIM handoffs; completes FESTIM Studio with full physics, 3D CAD meshing, results/AI workflows, and eleven starters; and adds named CAD configurations, microstructure generation, drawing PDF/sheet sizes, native Visualizer playback/slices/probes, shared NukeAI plan review, expanded read-only MCP, and the Theia 1.78/Electron 45.4.1 refresh.

### Added

- festim-studio: eleven validated starters plus blank cover 1D permeation/TDS, barrier stacks, 2D/3D heat and monoblock, ARC blanket sector, first-wall
  tile, pumped H2 gap, 2D advection, Voronoi microstructure, and bundled 3D layered meshes
- festim-studio: full physics authoring covers continuous/discontinuous families, species volume restrictions and 1D point manifolds, enclosures,
  interfaces, gas pressure, stress-assisted drift, static and checkpoint velocity fields, heat-only cases, and export/milestone tolerances
- festim-studio: Mesh → From CAD and `.festim-mesh.json` handoffs create tagged 3D projects with named surface subdomains, LTE interfaces,
  per-volume boundary surfaces, material/BC hints, Mesh Coverage with Show in CAD, and quality/material/role metadata
- festim-studio: Materials h_transport_materials browser, display units, PETSc presets, Environment card with FESTIM 2.2 line support, checkpoint
  restarts, and complete checkpoint/export/import authoring
- festim-studio: OpenMC tally and checkpoint-temperature imports, same-mesh unstructured DG0 tallies, and OpenFOAM CFD field handoff with
  CFD-derived diffusivity and Explain CFD import with AI
- festim-studio: Results adds Review & Run preflight, live step/residual/ETA monitoring, an eight-run queue, bounded sweeps, checkpoint restart,
  labeled run comparison, conservation card, derived CSV charts, TDS Fit, CSV summaries, and portable Markdown/JSON reports
- festim-studio: NukeAI creates projects, previews and applies physics, run, sweep, and export changes with shared review and session undo, and
  offers Explain/Fix finding review and read-only run summaries
- nuke-ai: shared plan review gives Ask AI/Fix with AI active context, grouped diffs, one confirmation, and session undo across CAD, OpenMC,
  FESTIM, OpenFOAM, and Visualizer recipes
- nuke-ai: external MCP exposes 44 read-only tools (cap raised to 50), including run explanations and CAD/OpenMC/OpenFOAM summaries, with no
  apply, run, or write path; chat falls back to a ready model when no default is configured
- nuke-cad: Mesh for FESTIM builds FEM volume/facet XDMF with size/order/refinement options, quality review, named surface boundaries, internal
  interfaces, and material/role metadata
- nuke-cad: Generate Microstructure builds a deterministic 2D Voronoi mesh with grain/grain-boundary tags and exports STEP, tessellation, region
  manifest, and a FESTIM mesh handoff; examples add the 360° 12-TF-coil tokamak and 10° ARC V3A blanket sector
- nuke-cad: drawings export PDF and add portrait A4/A3 plus A5/A2 sheet sizes in both orientations
- nuke-cad: named configurations switch whole parameter sets with sketches re-solved and curves resampled in one undoable commit; Export Python
  emits MultiTransform compositions and cuts subtractive pattern/lattice instances
- nuke-cad: feature authoring adds pad/pocket draft angles, up-to revolve/groove ends, subtractive sweep/pipe/loft, multi-hole patterns, more
  entry points, viewport boolean tool picking, live CoilSweep previews, keyboard-navigable trees, and CAD Ask AI prompts/handoff capability
- nuke-core: Nuke Tools adds a launcher with pins, workbench shortcuts, ranked keyboard search, a header layout switch, and refreshed domain
  marks/order; optional toolchain providers register machine-local descriptors and resolve logical pins without probes in a bare build
- nuke-docs: docs navigation/search follow the built extension set while cross-links resolve; NukeAI reads and searches shipped docs with
  page/heading citations, and screenshot previews and the optional Ask AI page action are focus-returning
- nuke-visualizer: XDMF/VTKHDF/VTX exports open natively with time-series Playback (sorted steps, 0.5×–4× speed, large series), translucent
  boundary shells with point opacity, clipped-volume cross-sections, and point/line probes across every exported time with CSV export
- nuke-visualizer: slice planes (1/3/5 planes, Ortho preset) follow playback, rectilinear isosurface shells and in-3D slice drag work, opacity
  histogram/crop box and saved-view persistence land, and DAGMC tally drape gains full volume transfer controls
- nuke-visualizer: NukeAI active-view context and replayable view recipes cover color-by, camera, clip, probe, compare, and capture steps with one
  confirmation for writes
- openfoam-studio: five-tab workbench opens/saves `.nuke-openfoam` projects with guided slab, FFTF, OFFBEAT, and buildable MSFR/SmallESFR/HTGR
  wedge templates with wedge model metrics
- openfoam-studio: Environment card, Nuke Tools toolchains, and managed installer register/detect/validate/repair/pin/remove OpenFOAM trees with
  frozen runtime provenance
- openfoam-studio: custom laminar, heated, and fluid–solid cases use block or named Gmsh meshes, local MPI, named boundaries, OpenMC heating,
  external read-only intake, and editable copies
- openfoam-studio: streamed runs report phase/time/k-eff/power/residuals/logs with cancellation, saved attempts, five-value sweeps, remote
  SSH/Slurm reconnect, and bounded checkpoint downloads
- openfoam-studio: Results plays saved fields, linked attempt comparison, point/line/cut-plane sampling at exact writes, temperature isosurfaces,
  inlet streamlines, and named views; Run Review, run monitor/outline, docked mesh inspector, benchmarks/GCI/thermal budgets, engineering
  HTML/JSON reports, OpenMC statepoint handoff, and FESTIM snapshot handoff round out verification
- openfoam-studio: NukeAI explains cases, runs, findings, studies, mesh findings, and thermal terms, and previews edits, run plans, view recipes,
  project creation, Explain sweep, and Fix readiness with confirmation and undo
- openmc-studio: Simulation tab adds an environment card, Explain this run with AI, grouped Ask AI setup plan with one confirmation/undo, and
  Ask AI/Explain/Fix across validation, CSG, DAGMC, tally, and comparison; statepoints and comparisons send to FESTIM or OpenFOAM Studio
  handoff dialogs, and the dashboard opens to templates/open/XML import with fusion TBR and TRISO starters

### Changed

- build: Theia 1.78.0, Electron 45.4.1, TypeScript 7.1, Playwright 1.66, Prettier 3.10, and refreshed workspace tooling
- festim-studio: dashboard uses the official colored FESTIM mark and OpenMC-aligned chrome; heat-only settings/BCs stay in heat_model.py and
  GasPressure resolves named gas species
- nuke-ai: AI Chat uses the Torus icon and theme-colored 3D welcome mascot; chat session naming follows the ready-model fallback
- nuke-cad: the viewport groups NukeAI context commands beside Search, and the Tokamak with divertor example is the 180° sector card beside the
  full 360° variant
- openfoam-studio: Case tab focuses the active project, local run timeout and remote transfer timeout are settings, editable copies cover numeric
  controlDict entries, named Gmsh fluid–solid cases support per-region MPI, and notifications replace inline status boxes
- openmc-studio: dashboard header uses the official colored OpenMC mark/eyebrow and grouped project actions; NukeAI actions sit in one header
  dropdown; the environment installs OpenMC 0.15.3–0.16 and warns on newer builds
- nuke-visualizer: the empty viewer adapts to narrow panes and lists supported formats on demand

### Fixed

- festim-studio: generated/previewed templates and starters run as authored (material bindings, traps, export volumes, meshes, heat BCs),
  steady heat-only cases validate, and surface-derived exports use FESTIM's `surface=` keyword
- festim-studio: validation, readiness, and Results stay in sync (artifact-only current runs, failing error line, interpreter selection, new
  project state reset, stable charts/tab heights), and the 1D TDS starter validates cleanly
- festim-studio: MPI derived CSV rows merge canonically, discontinuous cases omit continuous-only arguments, CAD handoff adopts without focus
  wait, CFD handoff refuses unverifiable fields, ARC wedge cut faces are no-flux symmetry planes, and template picker/details stay keyboard-usable
- nuke-cad: multi-block and microstructure facet XDMF use DOLFINx/FESTIM-readable topology; Mesh for FESTIM handles unnamed surfaces with an
  `exterior` facet group and stays hidden when FESTIM Studio is excluded
- nuke-cad: boolean previews explain failures, disabled tools explain why, native titles use shared tooltips, spreadsheet edits are guarded
  against open sketches, and per-volume refinement fields follow the active theme
- nuke-core: Nuke Tools tiles wrap labels at word boundaries
- nuke-essentials: decorative section icons are hidden from screen readers, tooltips clamp by their measured box, and notification rows stack flat
- nuke-visualizer: field files open with the first array selected and Viewer Settings visible; DOLFINx/FESTIM XDMF/VTKHDF and multi-grid XDMF
  read on VTK 9.6+; reload re-extracts series; field differences keep precision/component selection; sample placement follows the selected
  frame; large clipped volumes stay responsive; slice readouts follow in-3D drags
- openfoam-studio: benchmarks, reports, sweeps, heat budgets, Results, monitor, and outline follow selected attempt inputs and exact writes;
  remote batches verify SHA-256 and clean up stopped directories; toolchain pins, removed records, and editable-copy includes fail closed
- openfoam-studio: streamed runs preserve pending progress/cancellation; readiness reports missing utilities; parallel templates partition;
  OFFBEAT hour labels and fission gas release stay consistent; guided forms cap meshes at 2M cells and 64 processes; the installer pins its FFN
  commit and verifies tarball checksums; Results accepts the active project case directory; AI project creation lists all six buildable starters;
  wedge templates use a 10° sector
- openmc-studio: source summaries and Quick Position controls keep bottom spacing in narrow panels, the dashboard keeps its NukeAI menu when
  project prompts are unavailable, and materials generation falls back to a natural element such as C0 when the library lacks isotopes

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

[Unreleased]: https://github.com/nukehub-dev/nuke-ide/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.4.0
[0.3.0]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.3.0
[0.2.1]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.2.1
[0.2.0]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.2.0
[0.1.3]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.1.3
