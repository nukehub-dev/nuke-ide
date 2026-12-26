# Changelog

All notable changes to NukeIDE are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- nuke-cad: Search the Feature Tree by name, type or material and filter features by build status or suppression.
- nuke-cad: Solver Diagnostics explains conflicts and redundancies and highlights individual constraints without changing your selection.
- nuke-cad: Build errors let you find a failed feature in the tree or edit its parameters even when other solids still render.
- nuke-cad: An optional first-solid guide walks you through drawing a rectangle, saving the sketch and building a box with Pad.
- nuke-cad: Command search shows pinned favorites and recent commands. Pin a result or clear your history directly in search.
- nuke-cad: Pocket, Revolve, Groove, Fillet and Chamfer open in Pad-style editors with diagrams, validation and preview status.
- nuke-cad: A Select filter picks body, face, edge or vertex precisely, using optional topological vertex data from builds.
- nuke-cad: Keyboard Shortcuts offers a searchable reference of document and sketch bindings from Inspect, search and the sketch toolbar.
- nuke-cad: Repeat last feature reopens a fresh dialog for the last accepted creation against the current selection.
- nuke-cad: The welcome card lists up to five workspace-scoped recent models with removal, clearing and script confirmation.
- nuke-cad: Model Outline parameter uses expand to a grouped Show in Feature Tree list.
- nuke-cad: Sketch placement accepts typed width/height, length/angle and radius values with editable fields,
  driving dimensions and a placement-only angle note.
- nuke-cad: Pad, blind Pocket and Fillet editors adjust their dimension by dragging a viewport handle with a live
  guide, optional preview and exact Escape restore.
- nuke-cad: Repair candidates highlight their matched face or edge on hover or focus and explain when a preview is
  unavailable instead of guessing.
- nuke-cad: A selection action bar beside a pick offers up to three relevant actions — including prefilled
  Fillet/Chamfer, Sketch on Face, Measure, Fit and Hide/Isolate — plus More.
- nuke-cad: Fit frames all visible selected solids and Previous View restores up to 10 prior camera poses without
  changing the document.
- nuke-cad: An opt-in Keep local recovery setting keeps unsaved CAD drafts and stable sketches per workspace on the
  device for explicit Open copy, Discard copy, Clear recovery copies or Later.
- nuke-core: Python targets have stable opaque identities and revisions, targeted readiness and install previews, and filtered
  launch environments that keep venvs sharing a Python binary distinct.
- nuke-core: Deleting an environment warns about registered active work with Delete Anyway/Cancel before type-to-confirm.
- nuke-core: Core's environment pickers show advisory notebook readiness next to each Python environment without blocking selection or starting kernels.
- nuke-essentials: The standard Debug and Testing views, commands and keybindings are enabled for Nuke Python's debugpy
  sessions and pytest Test Explorer controller.
- nuke-essentials: NukeIDE light and dark themes add explicit syntax token colors for Python keywords, strings, numbers,
  calls, builtins, types, parameters, decorators, comments and language constants.
- nuke-notebook: Workbench notebook interface (`nuke.notebook.interface`) opens a resizable editor-local three-column workspace with a centered compact document, embedded filterable outline and safe notebook inputs, Session/Pins inspector with result summaries and comparison, unified code/output cards with circular run controls and inline Plot/Table/Pin scientific results, a right-aligned kernel and Inspect toolbar, responsive narrow sheets, keyboard navigation, explicit in-view versus selected-section Run Section targets and Classic fallback.
- nuke-notebook: Workbench cell actions and runtime status keep stock/contributed menu fidelity, duplicate/convert safety, contextual aligned actions, actionable failed-cell/recovery/stale banners without repeated healthy startup strips, and a host-rendered output path that keeps long-notebook outputs aligned with their source.
- nuke-notebook: Workbench adds optional remembered Wrap Code line wrapping in the Cell menu, lighter selected-cell tint, larger readable chart and inspector typography, and friendly title/cell pin notifications without MIME identifiers.
- nuke-notebook: Inline and dock charts support hover value readouts, local zoom/pan/reset controls, Ctrl/Cmd+scroll zoom,
  log-axis ticks through zoomed ranges, unclipped numeric grouped bars, and PNG image export that includes the visible
  title and series legend.
- nuke-notebook: Verified Notebook inputs open in Nuke Visualizer only from the workspace root containing the open
  notebook through single-use fingerprint authorization, so another root's identically named file is never substituted.
- nuke-notebook: Workbench inspector adds grouped schema 2 declared parameter controls (numeric/log sliders, dropdown choices, checkboxes, units) with exact literal previews, undoable literal-only edits, explicit scoped Run Section and bounded pinning sweeps; schema 1 numeric metadata remains compatible.
- nuke-notebook: Workbench inspector adds a searchable in-memory Variables snapshot tab for a trusted idle native kernel with bounded previews and explicit on-demand scalar/array heatmap/line/DataFrame table-plot detail previews, disclosed silent-request hook semantics, timeout and stale-context invalidation.
- nuke-notebook: The stock Select Kernel command opens the unified native environment picker with Workspace/Other sections, target location, readiness and missing-package hints without duplicating rows or starting kernels on open.
- nuke-notebook: Notebook code cells get target-aware completion, hover and signature help over prior Python cells and the selected/suggested notebook kernel target, with keyword/built-in fallback when Jedi is absent.
- nuke-notebook: Interactive `input()` and `getpass()` prompts respond in the same kernel through bounded input frames with masked passwords, cancel-to-interrupt and stale prompt/reply dropping.
- nuke-notebook: Standard cell tags are editable from the Workbench Cell menu, shown on code cards and searchable/filterable in the Outline while preserving unknown metadata.
- nuke-notebook: Passive compatibility guidance detects non-Python kernels/cell languages and saved widget outputs, preserves saved content and offers Open in JupyterLab for saved notebooks.
- nuke-notebook: Standard `.ipynb` files run in explicit local Python environments through a native kernel controller with
  interrupt, restart, shutdown, safe saves, passive output policy, outline navigation, frozen pins and explicit comparisons.
- nuke-notebook: Analyze in Notebook recipes preview and insert editable Markdown and Python cells for OpenMC statepoints,
  CAD models, FESTIM CSVs and OpenFOAM series without running simulations or installing packages.
- nuke-notebook: Two-way JupyterLab interoperability tests run in a dedicated CI gate that fails if required packages would skip them.
- nuke-notebook: Deleting an environment warns about active notebook sessions using it before deletion proceeds.
- nuke-python: Python files gain target-aware completion, hover and go-to-definition, pytest Test Explorer integration and
  debugpy launch/breakpoint debugging; Nuke Python owns visible Python editor actions whenever installed.
- nuke-python: An experimental opt-in BasedPyright language server adds target-bound diagnostics, hover, definition and references with explicit start/stop/status commands, workspace config guards and preview-only rename.
- nuke-python: Python files and selections run against the selected Core interpreter with structured arguments, a framed
  persistent REPL, Ruff diagnostics and explicit pytest discovery and execution without the notebook extension.

### Changed

- nuke-cad: New Document adds search, category filters and shape drawings to help you find components and example projects.
- nuke-cad: Sketch tools show names and step-by-step prompts as you draw, with a compact palette for narrow panes.
- nuke-cad: Click a ribbon section name to see every command. Section names stay readable as you resize the viewport.
- nuke-cad: Feature rows keep Edit visible and group other actions in a keyboard-accessible menu so names fit in narrow panels.
- nuke-cad: Pad shows the extrusion extent, highlights invalid fields and reports preview progress beside the controls.
- nuke-cad: Empty assemblies start with a compact Add Instance button, leaving more space for the model.
- nuke-cad: Select sketch geometry to see named constraint suggestions in the top bar, with checks for relations already applied.
- nuke-cad: Undo and Redo tooltips, menus and search results name the next step (for example Undo Create Pad), including sketch actions.
- nuke-cad: Exploded-view measurements show a warning with Reset Explode, keep temporary readings unpinnable and announce cleared picks.
- nuke-cad: Creating a feature with a new body is one Undo step for the feature and generated body together; explicitly added bodies remain separate.
- nuke-cad: Sectioned models pick, hover, cycle, box-select, measure and highlight only geometry retained on the visible
  side of the cut; changing the cut clears stale hover and pending picks.
- nuke-cad: Isolate remembers the hidden set from session start; Exit Isolation restores it from the viewport status
  chip or Model Outline, while Show All clears it.
- nuke-cad: Model switches, file opens, recovery restores and viewport close confirm Save and continue / Discard /
  Cancel, protect live sketches and editors, validate candidates first and keep newer edits safe from stale saves.
- nuke-core: Native notebook execution and Nuke Python are the only execution and editor-action providers, with no plugin
  profile gating or compatibility fallback.
- nuke-core: Standard `yarn download:plugins` fetches only the pinned built-in Theia extension pack and icon theme (the
  built-in `.ipynb` serializer, notebook renderers and Python grammar plugins stay), verifies a complete isolated tree
  (entrypoints, allowed inventory and symlink refusal) before atomically replacing `plugins/`, refuses symlinked plugin
  roots and preserves unrelated entries; failed downloads leave the existing tree untouched.
- nuke-core: Launch wrappers always stage immutable isolated per-launch plugin trees so later downloads cannot disturb an
  active IDE; Electron shared development rejects empty or partial plugin directories, and Docker/Electron artifacts bake
  only the built-in plugin inventory.
- nuke-core: Minimal builds use standard extension selection (`NUKE_EXTENSIONS=none`, shipping only `nuke-core` and
  `nuke-essentials`) instead of a minimal plugin profile.
- nuke-notebook: Notebook Workbench is default for standard Jupyter notebooks; `.ipynb` files open without conversion; Classic in Settings.

### Removed

- nuke-core: Bundled Microsoft Python/Jupyter compatibility providers, compatibility version pins and plugin profiles are removed; plugin profile selection no longer exists.
- nuke-core: Users who need the removed Microsoft compatibility providers should keep or use the previous released
  NukeIDE artifact for rollback; personally installed Python/Jupyter extensions are preserved and never removed
  automatically.
- nuke-notebook: Unsupported Jupyter workflows (remote servers, interactive widgets, non-Python kernels, notebook-cell debugging/language-server mapping, slide-show presentation commands and interactive Python windows) are not provided in-IDE; open the same standard `.ipynb` files in external JupyterLab instead, with passive guidance preserving saved non-Python/widget content.

### Fixed

- nuke-ai: Packaged desktop app loads bundled skills from an unpacked physical directory without triggering a misleading large-workspace watcher warning.
- nuke-cad: Creating a feature on an existing body keeps that body's saved label instead of renaming it to the feature default.
- nuke-cad: Refused new-body feature creation leaves no temporary body in the document or undo history.
- nuke-cad: You can switch recent models while one opens. Only the latest selection loads into the viewport.
- nuke-cad: Removing a pending recent model or clearing the list keeps it from opening.
- nuke-cad: Cancelling Open CAD Model leaves an existing load running and clears the loading indicator when it finishes.
- nuke-cad: Retry asks for confirmation again before running a recent Python model.
- nuke-cad: Feature editors show the disabled preview prompt instead of Building… until preview is turned on.
- nuke-cad: Clear recent also disables Repeat, and the transient Repeat search row no longer shows a pin button.
- nuke-cad: Body selection excludes hidden solids when grouping a body's visible solids.
- nuke-cad: Find in Feature Tree reveals collapsed or filtered features and lets you return to your results.
- nuke-cad: The Feature Tree shows the Built checkmark for geometry restored from the cache.
- nuke-cad: Editing a Pad now clears the previous axis, end limits and draft angle when you reset those options.
- nuke-cad: Document rebuild notifications now use singular labels for one solid or triangle.
- nuke-cad: Icons now line up with their labels on dialog and assembly buttons, including Save and Cancel.
- nuke-cad: Changing a feature draft or switching documents prevents an outdated preview from replacing the current one.
- nuke-cad: Deleting a feature previews all transitive dependents, rejects stale confirmations and undoes in one step.
- nuke-cad: Queued saves, late model loads, AI rollback and recovered-copy saves keep newer edits instead of replacing or clearing them.
- nuke-cad: Component and example documents write their destination first and keep the current model if the write fails.
- nuke-cad: Recovery keeps completed sketch geometry across gestures, notifies once per draft set and drops only the restored draft on save.
- nuke-cad: Headless FESTIM/region commands return errors instead of replacement dialogs; repair Escape works despite keybindings.
- nuke-cad: Explorer native opens and AI template creation keep edits made while loading or choosing a destination.
- nuke-cad: Recovery cleanup conditionally deletes only the validated draft inside one IndexedDB transaction, preserving newer checkpoints.
- nuke-cad: Newly created component templates and example projects appear in Recent Models.
- nuke-cad: Large STEP files use a scale-aware display tolerance on first open, and killed model processes report their signal or likely out-of-memory cause instead of a null exit code.
- nuke-core: Background package detection no longer overrides a newly configured Python environment.
- nuke-core: Python environment and package checks no longer block file opening and other IDE requests during startup.
- nuke-core: Plugin staging rejects plugins outside the pinned inventory and unsafe or symlinked trees, Docker startup rejects a missing or mismatched baked plugin inventory or extension set, Electron verifies packaged plugin contents and extension sets, and CI plugin caches use exact inventory keys without profile dimensions.
- nuke-core: Plugin downloads preserve unrelated private project directories, reject retired Microsoft providers even from cached extension packs, and fail inventory verification when a non-excluded dependency is missing.
- nuke-core: Packaged Electron apps unpack every extension Python backend so notebook, CAD, FESTIM, OpenFOAM and Python helper tools launch from installed builds.
- nuke-core: Electron shared development launches verify actual plugin identities against the built-in inventory and reject empty, partial or unverified shared plugin directories instead of defaulting them.
- nuke-essentials: The status bar compacts spacing and truncates long labels at narrow and 200%-zoomed widths so shell chrome no longer widens the document or clips rightmost controls.
- nuke-notebook: Parameter sweeps require the parameter assignment to lead its section, re-resolve edited cell handles and live section cells after each literal edit, stop without collecting or pinning when section cells change during a run (including edit-then-restore via monotonic source revisions) or on failed/skipped/cancelled runs, exclude stale-output notices, and preserve progress, results and Stop across inspector tab switches.
- nuke-notebook: Interactive input enforces the 64 KiB UTF-8 limit before submission with a retained correction prompt, and cancelling input interrupts the blocked kernel read without sending an empty reply that could execute the next statement.
- nuke-notebook: Variable previews preserve DataFrame numeric precision and integer column labels, read bounded DataFrame/Series slices without full-dataset conversion or user-namespace builtin shadowing, use identity-based type checks with passive unsupported-object fallbacks (no metaclass name/attribute hooks or DataFrame attrs copies), decline numeric previews for arrays/Series with integers outside JavaScript's safe range, propagate and display scalar/table-text truncation, and validate supplementary-Unicode names and content by code point with nonterminal missing detail responses.
- nuke-notebook: Cell-tag editing keeps display bounds separate from stored metadata, preserves existing tags beyond those bounds, and rejects unsupported edits explicitly instead of truncating.
- nuke-notebook: New Jupyter Notebook opens an untitled notebook without overwriting existing files, exposes one creation action and normalizes `.ipynb` suffixes on Save As.
- nuke-notebook: Save As keeps newer edits/outputs and open sources, binds overwrite consent to the observed file version, and preserves competing or concurrently replaced files.
- nuke-notebook: Save As detects equal-size/timestamp replacements, requires Electron overwrite confirmation for occupied names, preserves open-handle and symlink conflicts as visible recovery copies, and keeps folder replacements in place.
- nuke-notebook: Analysis provenance metadata is saved inside the notebook's standard metadata and remains removable without changing cells or rerun behavior.
- nuke-notebook: Native kernels register only after verified native runtime readiness, and plugin staging or verification rejects symlinked, overlapping or unmarked plugin trees instead of deleting them.
- nuke-notebook: Outline Run Section is hidden and refused before execution state changes when native execution is unavailable, and Workbench runtime warnings distinguish missing helpers or failed or malformed readiness checks while keeping failed-cell summaries visible.
- nuke-notebook: Explicit Restart after a helper crash or lost connection starts a fresh session on the same confirmed environment without replaying cells, and saved error outputs count as failed for failure navigation.
- nuke-notebook: Duplicating a cell clears its saved execution count and outputs, and conversions that would drop Markdown attachments or code outputs are disabled with an explanation instead of losing data on save.
- nuke-notebook: Workbench keyboard navigation fixes Enter activation on in-cell output/chart controls, preserves modified Enter shortcuts and split-editor scope for Escape capture, and fixes sheet/menu focus return, parameter Apply focus retention, and accessible contrast/ARIA state across themes and forced colors.
- nuke-notebook: Workbench charts keep one roving toolbar tab stop, and Reset zoom keeps keyboard focus on the toolbar.
- nuke-notebook: Workbench pane separators have 24 px pointer targets and outline rows share one roving tab stop.
- nuke-notebook: Inspector endpoint values expose full precision to screen readers and completed variable snapshots announce politely.
- nuke-notebook: Workbench scopes styles through its container class instead of per-cell `:has()` ancestor selectors, sharply reducing selection and scroll lag in large notebooks.
- nuke-notebook: Closing a dirty-discarded notebook and reopening it immediately reliably restores the original file and model, and repeated open/close cycles release notebook DOM, cell listeners, observers, output-webview widgets and retained cell/document models.
- nuke-notebook: Cell selection and streamed outputs update only affected cells instead of re-rendering every cell or Monaco editor.
- nuke-notebook: Notebook model resolution waits for pending initialization instead of returning a disposed partial model, and late Monaco editor initialization after unmount is ignored.
- nuke-python: The BasedPyright language server independently authorizes workspace trust and server paths on the backend, lets newer starts supersede older pending starts, scopes session-specific stops/cleanup to the matching session, and ensures Stop during replacement or pending startup cancels the replacement before it can launch.
- nuke-python: Python file intelligence ignores notebook-cell and other non-`file:` models so notebook intelligence never uses the Core-selected file target instead of the notebook kernel target.
- nuke-visualizer: Cross-section options load on demand, and the IDE stays responsive while Visualizer scripts run.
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

[Unreleased]: https://github.com/nukehub-dev/nuke-ide/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.3.0
[0.2.1]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.2.1
[0.2.0]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.2.0
[0.1.3]: https://github.com/nukehub-dev/nuke-ide/releases/tag/v0.1.3
