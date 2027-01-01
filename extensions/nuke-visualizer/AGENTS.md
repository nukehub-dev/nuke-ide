# Nuke Visualizer

## Purpose

Plugin-based 3D/2D visualization framework for NukeIDE: native three.js viewers over headless Python converters.
Domain plugins: Base Visualizer (meshes/DAGMC/STEP/Gmsh/Exodus) and OpenMC (statepoints/tallies/geometry/outputs).

## Ownership

All files under `extensions/nuke-visualizer/` except generated artifacts (`lib/`, `node_modules/`, `*.tsbuildinfo`, `__pycache__`).

## Local Contracts

- TS layout follows `extensions/AGENTS.md`: `src/browser/`, `src/common/`, `src/node/` wired by
  `visualizer-frontend-module.ts` / `visualizer-backend-module.ts`; Python in `python/`, pytest in `tests/python/`.
- Declare `nuke-core` and `nuke-essentials` as workspace dependencies so clean builds compile their imported services first.
- Commands run as `python server.py <plugin>.<command> --file <path>` (e.g. `dagmc.info`); framework in
  `python/nuke_viz/` (`plugin.py` `@command`/`@arg`, registry, logging), plugins in `python/plugins/base|openmc/`.
- Keep Python scripts and version probes asynchronous. Serialize scripts through `PythonCommandHelper` to protect shared outputs.
  Load XS references only for a visible plot editor. See `docs/dev/shared-services.md`.
- Error contract: handlers print one JSON `{"error": ...}` and exit 1, never a traceback; base-plugin errors go to
  stderr, openmc-plugin errors to stdout; heavy imports stay lazy; node `executeCommandJson` is stdout-first and
  dependency-shaped failures render via `widgets/dependency-hints.ts`.
- Python requirements live in `src/common/packages.json` (single source; see parent contract) — never inline
  package lists; keep shared specs matching nuke-core `package-registry.json` spec-for-spec.
- No servers: never bind ports, spawn HTTP/trame/ParaView processes, or add proxy/iframe paths; every viewer
  converts headlessly and renders client-side.
- Native render rule is convert → read → render: backend writes VTK (XML or legacy ASCII) and exits, frontend reads
  via `readVtkText` (`native-vtk-data.ts`, 256 MB `NATIVE_VTK_MAX_READ_BYTES` budget — never bare `FileService.read`)
  and `parseNativeVtk`. Legacy volume cells emit only unshared boundary faces as triangles (no interior surface soup).
- Shared viewer is `NativeVtkViewerWidget` (+ `widgets/native-vtk/`); color-by (`Solid Color|Point:|Cell:`) maps through
  `viewer-core/scalar-mapping.ts` (34-preset generated `colormaps.ts` — never hand-edit); see `docs/dev/output-viewers.md`.
  Bivariate uncertainty (`viewer-core/bivariate-mapping.ts` + Viewer Settings `Uncertainty`) pairs `<score>-mean` with its
  `-std`/`-rel-err` companion and blends surfaces/voxel blocks toward the mask color; smooth volume/slice stays mean-only.
  DAGMC adds categorical `Material|Volume|Group` (`dagmc-color-by.ts` + shared `material-colors`): no scalar mapping or
  legend, and Viewer Settings hides the colormap/Invert/Log/range/threshold/legend rows (`colormap.disabled`).
  The tally drape's smooth volume carries its own second transfer state (`tallyVolumeTransfer`, session-only — DAGMC views
  have no saved-view channel) driving the shared Blend/Shade/Crop/opacity-curve rows in Display.
- `NativeFieldSeriesWidget` keeps an optional host-scoped derived overlay (`native-field-series-derived.ts`) rendered in
  the same scene as ordinary playback. Hosts own geometry generation and saved definitions; the shared overlay API only
  validates/publishes bounded VTP refs, preserves camera/clip/region state, and excludes overlay/seed objects from probe
  and measurement picking. See `docs/dev/output-viewers.md`.
- Native VTK hosts can retain per-cell faces for legacy volume inspection and fit the active cell threshold through
  `fitThresholdSelection()`. See `docs/dev/output-viewers.md`.
- Grid volumes use `viewer-core/volume-transfer.ts` + `volume-raycast.ts` (editable opacity stops, MIP/composite, gradient
  shade); Viewer Settings `ViewerVolumeSettings` keeps the ramp and defaults to the legacy MIP look.
- Orthoslices use `viewer-core/slice-view.ts`; `ViewerSettingsHost.getSlicePreview` returns RGBA for the Slice section,
  and `slice-preview.tsx` only paints it. Never move the 3D camera from the preview.
- Slice planes use `viewer-core/slice-extraction.ts` client-side over the decoded model and render as textured planes
  (with outlines; flat data slices to a thickened ribbon) in a scene-level group outside `dataGroup`; they ignore clipping,
  follow the active color-by mapping, and persist in saved views (`viewer-state.ts` `slicePlanes`). Planes drag along their
  own axis in 3D (`sliceDragAxisCoordinate` in `viewer-settings-model` maps the pointer ray; orbit disables during the drag,
  Escape cancels). The temporal field-series viewer opts in via `slicePlanesOffered()`; the Ortho preset renders one plane per
  axis at per-axis clamped positions. Volume transfer adds an opacity histogram and an axis crop box (raycast uniforms; the crop
  persists in saved views only when non-full, absent = full extent). Isosurface shells extract client-side
  (`viewer-core/isosurface.ts`, flat normals, shared triangle budget): tetrahedra direct, rectilinear grids via cube-to-six-
  tetrahedra decomposition with cell values averaged to corners; grid shells over the opaque (non-Smooth) volume surface a
  reveal hint in the panel note. The dockable Slice View pane (`widgets/slice-pane/`) paints
  the same extractions as 2D heatmaps, read-only. See `docs/user/base-visualizer.md`.
- Clip caps use `viewer-core/capped-clip.ts` on closed triangle soups; `clipCaps` defaults on, caps follow solid/block
  colors, and open/point/line data stays hollow. Rebuild caps from `applyClip()`, never a separate event.
- Dataset Inspector (`src/browser/dataset-inspector/`, `ViewerDatasetHost`) binds like Viewer Settings; hosts expose
  `getDatasetSummary`/`getDatasetTable` and optional `getDatasetStats`, the panel only renders the first 200 rows and
  copies that window as CSV; cell integrals use grid volume / triangle area from `viewer-core/dataset-inspector.ts`.
  DAGMC aggregates blocks through `dagmc-dataset.ts` (counts/bounds/arrays merged, tables cross block boundaries).
- Screenshots use `viewer-core/canvas-screenshot.ts` (`captureRendererScreenshot`, formats/scales/transparency) and the
  props-only `viewer-export-menu.tsx`; keep the one-click PNG path, accurate image-only vs dataset trigger labels, and
  never resize the canvas CSS permanently. Dataset CSV/VTK calls `base.export --stage` in a private owned temp dir,
  downloads and deletes only its returned artifact (never sibling files); both require `vtk`. Mesh Quality chooses a
  unique `.quality[-N]` path, never overwrites, and opens through `OpenerService`. Action gates live in
  `computeViewerActionCapabilities`; image-only/array-less viewers omit unsupported actions.
- Visualizer AI capabilities live in `src/browser/capabilities/visualizer-capabilities.ts`; previews capture the
  real DAGMC viewport, never the window; see `docs/dev/ai-capabilities.md`.
- Visualizer UI context lives in `src/browser/services/visualizer-ui-context-service.ts`: bounded dataset/tab/path, selection (20),
  color-by field, camera pose, probe summary, and comparison pane count. Read it on demand; never add matrices, tally arrays, or file
  contents. `VisualizerContextContribution` publishes `activeExtension`/`activeDocument`/`activeTab`/`activePath`/`selection` only while
  a visualizer surface is active, so CAD/FESTIM/OpenMC keys are never clobbered.
- View recipes live in `src/browser/ai/visualizer-recipes.ts` (pure validation/preview) and `visualizer-recipe-executor.ts` (apply).
  `colorBy`/`camera`/`clip`/`probe`/`analyze` are read steps; `open`/`compare`/`capture` are confirmation-gated writes.
  `nuke.viz.applyRecipe` previews first, confirms all writes in one dialog, and only then executes; missing viewers/APIs report unsupported.
- View state is not a schema: recipes are UI action lists, not `NukeChangeSet`s, and a recipe never mutates a statepoint or starts a solver.
  Keep clip positions as 0..1 fractions of dataset bounds and label programmatic probe points unsupported until a viewer API exists.
- Visualizer prompt actions live in `src/browser/ai/visualizer-prompt-actions.ts` and register through nuke-core's neutral registry.
  They are declarative only (no `capability`/`command`), never import nuke-ai, and the shared resolver hides them when the generic prompt
  command is absent. A host toolbar entry is deferred; call `resolveVisualizerPromptActions` when wiring `NukeAskAiMenu`.
- `nuke.viz.diagnoseStatepoint` triages loaded statepoint metadata only (k-effective uncertainty, batch counts, tally
  coverage); it never reads raw tally values or replaces the loaded file. See `docs/dev/ai-capabilities.md`.
- DAGMC and tally context menus append `visualizer.dagmc` / `visualizer.tally` actions from nuke-core's neutral registry;
  missing commands are omitted and the tally group needs a loaded dataset. The statepoint viewer header and empty loader
  also render `visualizer.tally` through the shared `NukeActionMenu`; rows stay enabled and the command preflight warns
  for a missing statepoint. See `nuke-core/docs/dev/context-actions.md`.
- `nuke.viz.compareStatepoints` / `nuke.viz.analyzeTallySeries` live in `visualizer-diagnostics-capabilities.ts` with
  pure thresholds in `visualizer-diagnostics.ts`; both use `OpenMCBackendService` only, never `OpenMCService.loadStatepoint`.
- Diagnostic paths stay absolute and inside a workspace root; series reads cap at 50 files and report aggregate steps
  only (no per-bin RPC). See `docs/dev/ai-capabilities.md`.
- Color legend title/vertical-label settings are native-viewer fields (`scalarBarTitle`/`scalarBarVertical`); keep the
  legend as the single source of truth and do not duplicate the title in the viewer header.
- Mesh quality (`viewer-quality-menu.tsx`) runs `base.mesh-quality` through `runBaseCommand` into the next unique
  `.quality[-N].<ext>` path without overwriting existing files, then opens the result via `OpenerService`; keep the
  metric list closed and surface/tet-mesh-only.
- Statistical plots use `viewer-core/statistics.ts` + `statistics-panel.tsx` (Plotly, 2D hist/scatter/box/parallel); the
  host supplies scalar arrays, the panel owns tab/bin state only.
- Plotly charts go through `plotly/plotly-component.tsx` + `plotly-theme.ts`; never hardcode `plotly_dark`/`theme="dark"`.
  The component follows the Theia body theme and owns primary-axis, legend, modebar, and background colors.
- Find Data uses `viewer-core/selection-query.ts` + props-only `find-data-dialog.tsx`; the native viewer keeps the
  selection transient and expands it through `selection-overlay.ts` into an orange always-on-top group.
- Axes grid uses `viewer-core/axes-grid.ts` + props-only `axes-grid-overlay.tsx`; lines live outside the data group so
  data clipping never cuts the axes, and label projection goes through the isolated overlay host (not per-frame widget
  re-renders).
- Saved views use `viewer-core/viewer-state.ts` (versioned camera + display schema) and `nukeVisualizer.viewerStates`
  keyed by viewer tab id; `orbit-controls.ts` owns `getPose`/`setPose`. Never store file paths or transient selections.
- Output routing uses `src/browser/output-viewer/` (`output-viewer-registry.ts` + `output-file-patterns.ts`); register
  with `bind(OutputViewerContribution).to(...)`; see `docs/dev/output-viewers.md`.
- DAGMC/STEP/Gmsh use `python/plugins/base/lib/dagmc.py`, `step.py`, and `gmsh_mesh.py` (`DagmcError`/`StepError`/
  `GmshMeshError`, `find_spec` probes, lazy loaders, cached converters); `.msh` imports as-is (no remeshing) via
  `base.convert-gmsh`; see `docs/dev/python-backends.md`.
- Analysis commands `base.integrate` / `base.describe` / `base.mesh-quality` live in
  `python/plugins/base/commands/analysis.py` (pure numpy in `lib/analysis.py`, lazy VTK); `base.export` lives in
  `commands/export.py` + `lib/export.py` (CSV/VTK/glTF). Register both in `base/plugin.py`.
- Shared time series: `base.exodus-series` (`lib/exodus_series.py`) and `base.xdmf-series` (`lib/xdmf.py`) emit
  `{sourceFile, nSteps, arrays, steps}`; one `ExodusTimeSliderWidget` (`FieldSeriesPayload`/`parseFieldSeries`) serves
  both. Share `TimeStepControls` with `NativeFieldSeriesWidget`, which loads region and quantity frames on demand
  through a provider and retains native display state. See `docs/dev/output-viewers.md`.
- Field-series hosts can change visible regions without changing the current time or quantity, and set the initial vector component
  and axis-aligned clip when opening a frame. See `docs/dev/architecture.md`.
- Field placement (`NativeFieldSeriesWidget.setPlacement`) accepts picks only on the displayed selection in one region with warp
  disabled. A plane uses the host-adjusted normal for both the marker and committed offsets. See `docs/dev/output-viewers.md`.
- The series widget captures the displayed selection and versioned view together, and restores view settings after the requested
  frame loads. OpenFOAM Studio owns saved comparison storage. See `docs/user/base-visualizer.md`.
- Field differences (`native-field-series-difference.ts`) are viewport-only current-minus-reference arrays over paired
  frames with equal unambiguous time, regions, quantity, explicit vector component, and ordered mesh id. The zero-centered scale
  withdraws the shared comparison range. A change to the displayed selection or peer restores the original frame.
- Native tagged surfaces use `NativeSurfaceSelectionWidget` with a caller-supplied cell-tag array and catalog.
  Face picks and keyboard selection report a tag to the caller. See `docs/dev/output-viewers.md`.
- XDMF/VTKHDF/VTX (`lib/xdmf.py`, `base.convert-xdmf` → native viewer for `*.xdmf`/`*.xmf`/`*.vtkhdf`/`*.bp`):
  `XdmfError`, reader probes, hash caching; multi-grid XDMF falls back to manual XML + `h5py`; VTKHDF Lagrange ids
  normalize and subdomains merge; species names stay verbatim; the contribution colour-bys the first array and opens
  **Viewer Settings**; generic viewers keep Solid Color. See `docs/dev/output-viewers.md`.
- Field playback: `XdmfViewerWidget` keeps the full-resolution latest step, probes `getFieldSeries`, and shows a
  **Playback** header action for >1 step (opens the time-series widget); probe failure keeps the viewer open with an
  inline notice. Static files never show the action. Tetrahedral series carry an optional boundary `surface`; the
  playback draws a translucent shell and `Points` shading in the latest-step view uses every source node (interior
  fields stay visible when the extracted boundary is a zero-condition surface). `TimeStepControls` owns in-viewer
  play/pause and 0.5×–4× speed; clipped tetra volumes render a colored cross-section heatmap from the retained
  tetra connectivity instead of the solid surface cap.
- Field probes: every loaded field shows **Field probe**; `getFieldProbe` runs `base.xdmf-probe` (`probe_xdmf_field`,
  full-resolution nearest-node samples at every step) and the props-only `FieldProbeDialog` owns the point/line form,
  temporal table, and CSV (`point,x,y,z,time,array,value`). Cell arrays skip with a finding; VTX reports one step.
- Headless geometry (`geometry_viz.py::extract_csg_mesh`, `slice_viz.py` via `openmc.geometry-mesh` /
  `openmc.geometry-slice-vtk` into `widgets/geometry-native/` and `widgets/tally-native/`); see `docs/dev/python-backends.md`.
- Tally series (`openmc.tally-series` in `commands/tally_series.py` + `lib/tally_series.py`) reads sibling
  statepoints through `widgets/statepoint/tally-series-widget.tsx`; preload no per-step mesh, and pass the
  series-wide `viewRange` as the custom 3D range when Shared color range is on.
- Derived tallies: the statepoint viewer discovers the sibling `.nuke-openmc` project, resolves
  `openmc-studio/python/derive_tallies.py` through nuke-core, and renders mean/std with a DERIVED badge
  (bins/plot/CSV/comparison). Definitions are analysis-only and never enter simulation XML/Python; keep the
  viewer free of OpenMC Studio TS imports. See `docs/user/openmc/statepoint-viewer.md`.
- Entropy convergence: `openmc.statepoint-info` returns `entropy`, `cmfdEntropy` (HDF5 `cmfd/entropy`, with a
  `cmfd_entropy` fallback), `cmfdEntropyStartBatch`, and `nInactive`/`nBatches`; the Entropy tab owns the
  inactive marker and the trend hint. Never infer convergence from k alone.
- Depletion analysis: `openmc.depletion-contact-dose` / `openmc.depletion-decay-spectrum` reuse
  `openmc.deplete.Results` + `openmc.Material` (no duplicated physics); chain resolution is
  `--chain-file` → `OPENMC_CHAIN_FILE` → `openmc.config`. Units live in labels and JSON (`Gy/h`, `Sv/h`, `Bq`).
  See `docs/user/openmc/depletion.md`.
- Comparison workspace (`viewer-core/comparison-session.ts`, `comparison-layout.ts`,
  `visualizer-comparison-contribution.ts`) groups already-open or browsed native/DAGMC viewers into split panes;
  four panes use a 2x2 grid, camera links apply direction only across files, and the shared range is the union of
  active-array data ranges. Never preload data or copy source camera distance.
- Field-series panes require matching physical quantity and vector component before sharing a range. They retain individual
  written times and compare cell-order identities when supplied by the source. See `docs/dev/output-viewers.md`.
- `browser/notebook/notebook-scene-provider.ts` mounts disposable inline Three.js scenes through Core, without file or kernel access.
  Preserve optional sRGB part colors, scalar color-by, camera presets and screenshots. See `docs/dev/output-viewers.md`.
- Symmetric VMEC `wout*.nc` files use `base.wout`, typed `loadWout`, validated private VTPs and guarded source reloads.
  Keep diagnostics visible, angle changes local, R–Z axes equally scaled and profiles linked by full-grid row.
  Rebuild the closed marker under `dataGroup` via `onDataGroupRebuilt`; keep image capture/reload/settings and omit
  dataset export, mesh quality, Find Data, Probe and Dataset Inspector (display-only derived surface).
- Reserve space for the 3D scene above stacked controls and identify the displayed surface. Size the exported cut
  from the panel width while preserving the equal-axis transform. See `docs/dev/output-viewers.md`.
- VMEC playback is a pure monotonic-clock controller (`wout-playback.ts`): one rAF per editor, paused default,
  6 s per period at 1×, 0.5×/1×/2×, Loop hold, speed rebasing, lifecycle/motion pauses and state-change announcements.
  Never add conversions, field requests or autoplay during playback. See `docs/dev/output-viewers.md`.
- VMEC field surfaces use `base.wout-field`/typed `loadWoutField` with digest/basename binding, host rehash,
  canonical Nyquist modes, half-grid interpolation and bounded 72×120×3 ≤1 MiB responses. Field loader caching/stale
  guards and interior-surface geometry/legend live in `wout-field-view.ts`/`wout-field-surface.ts`; never paint the
  boundary VTP, keep geometry usable on failure, and restore/dispose materials and camera on Boundary. See dev docs.
- VMEC **Export equilibrium figure** uses pure `wout-figure.ts` for the guarded 2400×1600+ composite PNG
  (3D panel, equal-scale cut, profiles, warnings/field metadata, wrapped attribution, pixel budget). Pause/stay
  paused, capture the painted revision, verify identity around every await and restore renderer state in `finally`.
  Keep Screenshot 3D-only and other viewers unchanged. See `docs/dev/output-viewers.md`.
- Generic probe (`viewer-core/probe-model.ts`, `widgets/probe-dialog.tsx`, `base.probe`) maps raycast hits by
  triangle/segment/voxel indices; keep point sampling client-side and line profiles file-backed, and never
  map derived overlay geometry (edges, caps, glyphs, selection) onto dataset tuples. Point samples render as
  world-anchored scene markers outside `dataGroup` (newest accented); clear them with history/dataset rebuilds.
- Shading modes live in `viewer-core/shading-mode.ts`; `edges` draws every triangle edge, `feature-edges` draws only
  creases above `FEATURE_EDGE_ANGLE_DEGREES` (30°), and DAGMC reuses its single edge overlay for both.
- Tally routing uses `python/plugins/openmc/lib/tally_vtk.py` (`openmc.tally-mesh-vtk` / `source-vtk` / `overlay-vtk` /
  `overlay-geometry-vtk`, XML only) via `openmc-service.ts::openTallyNativeWidget`; tabs open instantly with a loading
  status (`beginPendingLoad`) before conversion runs, failures land in-tab (`failPendingLoad`); probe/contour source
  fields are pre-filled from the tab context (`seedToolContext`, never overwriting typing); see `docs/dev/output-viewers.md`.
- File claims: `*.vtm`/`*.h5m` → `DagmcViewerWidget`, `geometry.xml` → `GeometryNativeViewerWidget`,
  `*voxel*.h5`/`plot_*.h5` → random-ray widget; plain random-ray `.vtk` opens only via `openmc.open-random-ray-results`.
- Kinetics IFP results stay in the statepoint viewer (no registry entry): conditional tab via
  `kinetics-utils.ts::hasIfpTallies`, lazy-loading `openmc.kinetics`; see `docs/dev/output-viewers.md`.
- Nuclear Data browser (`widgets/nuclear-data/`) covers the cross_sections.xml library, the read-only ICRP-74/116
  dose-coefficient tab (`openmc.dose-coefficients`; particle/geometry availability comes from OpenMC's table
  catalog), the NCrystal tab (`ncrystal-materials/info/xs`, optional dep), and the ENDF tab
  (`endf-evaluations/detail`, `nuke.endfLibrary` pref).
- Shared HDF5 readers live in `python/plugins/openmc/lib/output_readers.py` (pure JSON-safe dicts, `OutputReaderError`,
  limits/decimation server-side); see `docs/dev/output-viewers.md`.
- 3D navigation is `viewer-core/orbit-controls.ts` OrbitControls only (`ORBIT_DAMPING_FACTOR`,
  `fitBounds`/`setViewDirection`/`zoomBy`; `setEnabled` suspends orbit during slice-plane drags) — never hand-roll orbit math.
  Fit uses projected bounding-box corners with a margin and measured bottom-toolbar inset (`fitDistanceForBounds`;
  grid/voxel cell extents included); a container resize re-fits only while the camera still sits at the last fitted
  pose — navigation, snaps, linked drives, and saved-view restores clear that eligibility until the next explicit fit.
- Side panels bind one active viewer each: Viewer Settings (`ViewerSettingsHost`), DAGMC Outline (`DagmcOutlineHost`),
  CSG Outline (`CsgOutlineHost`), Dataset Inspector (`ViewerDatasetHost`) under `src/browser/<panel>/`. Settings rows
  reserve a nowrap 82 px label column with plain-integer section badges; DAGMC Outline mirrors Model Outline
  headers/24 px rows (see `docs/dev/widget-patterns.md`). Native bottom bars expose one-click Viewer Settings,
  Dataset Inspector, and (on DAGMC) Outline shortcuts; panel commands stay id-only in `commands/panel-commands.ts`
  to avoid cycles.
- `contributions/visualizer-tools-contribution.ts` exposes commands in the Nuke Tools sidebar under `Visualizer` and
  `Visualizer > OpenMC`; 3D chrome comes from `nuke-essentials` (`ViewCube`/`ViewerNavBar`/`ViewBadge`,
  `.nuke-viewer-status-line`) — never local gizmo/nav widgets.
- The empty Visualizer tab uses a responsive `NukeEmptyState` with **Browse files** and a collapsible format list.
- Panel empty states use `NukeEmptyState`, with `variant="illustration"` plus `icon` or an `iconNode` domain SVG,
  and stay top-aligned in tall sidebars. Reusable domain illustrations live in `src/browser/widgets/domain-icons.tsx`
  instead of generic repo/database codicons. Widget/command `iconClass` hooks and Nuke Tools rows use the matching
  `nuke-visualizer-icon-<domain>` CSS mask classes; the shared CSG glyph is `nuke-domain-icon-csg` from
  `nuke-essentials`, not a generic `fa`/`codicon` glyph.

## Work Guidance

- Add a plugin: create `python/plugins/<name>/` plus TS widget/open-handler wiring; follow `docs/dev/adding-a-plugin.md`.
- Add a command: `@command`/`@arg` handler with lazy imports plus error-path tests in `tests/python/test_command_error_paths.py`;
  keep `tests/python/test_command_contracts.py` green (every registered command supports `--help`, and missing
  input yields one JSON error with no traceback); follow `docs/dev/python-backends.md`.
- Reuse shared services, DI, and RPC patterns from `docs/dev/shared-services.md`, `docs/dev/di-wiring.md`, and
  `docs/dev/rpc-protocols.md` — never invent new plumbing.

## Verification

```bash
yarn test:python
npx lerna run build --scope nuke-visualizer
```

## Child NAD Index

- None
