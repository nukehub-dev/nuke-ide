# Output Viewers

How OpenMC output files (`tracks.h5`, `weight_windows.h5`, …) become interactive 3D viewers: the **OutputViewerRegistry** routes files to contributions, each contribution **converts** the file to VTK via the Python backend, **parses** the VTK in the frontend, and **renders** it natively with three.js — no server, no port, no iframe.

---

## Inline notebook scenes

The notebook provider accepts only validated in-memory meshes through Core. Optional per-vertex sRGB bytes preserve solid part colors in linear Three.js material space. An explicit scalar field takes precedence. No workspace file is created.

## OutputViewerRegistry

`src/browser/output-viewer/output-viewer-registry.ts` collects `OutputViewerContribution` instances (DI, same provider pattern as other registries):

```typescript
interface OutputViewerContribution {
  readonly id: string;
  readonly label: string;
  readonly priority: number;
  canHandle(uri: URI): number; // score > 0 if this viewer claims the file
  open(uri: URI): Promise<void>;
}
```

- Filename matching lives in `src/browser/output-viewer/output-file-patterns.ts` — one place to add a new recognized pattern.
- Both open handlers consult the registry **first**: `VisualizerOpenHandler` ("Open in Nuke Visualizer") and the OpenMC plugin's `OpenMCContribution` ("OpenMC Files"). Double-clicking a recognized file therefore routes automatically — there is no manual "Open as" step (except random ray results, whose plain `.vtk`/`.h5` names are not distinctive; those open via the `openmc.open-random-ray-results` command).
- Built-in contributions: tracks, collision tracks, weight windows, particle restart (a React summary — no 3D conversion), voxel plots (`*voxel*.h5`, `plot_*.h5` → random-ray results widget), `summary.h5` (→ geometry 3D view), XDMF/VTKHDF/VTX field exports (`*.xdmf`/`*.xmf`/`*.vtkhdf`/`*.bp` → native VTK viewer, see below), and symmetric VMEC equilibria (`wout*.nc` → linked equilibrium viewer, see below).

To add a viewer: add a pattern, implement the contribution, bind it with `bind(OutputViewerContribution).to(...).inSingletonScope()`.

---

## Convert → Parse → Render

3D output viewers extend `NativeVtkViewerWidget` (`src/browser/plugins/openmc/widgets/native-vtk-viewer-widget.tsx`), which implements the whole pipeline; subclasses only provide `convert(filePath)` and panel content.

```
reload()
  └─ subclass.convert(filePath)            # RPC → OpenMCOutputService (node)
  │    └─ python server.py openmc.<cmd>    # plugins/openmc/lib/output_vtk.py
  │         tracks-vtk / collision-vtk / weight-windows-vtk [--mesh-id] / voxel-vtk
  │         → writes .vtp / .vtr / .vti (numpy-only geometry; vtk imports lazily for the write)
  └─ readVtkText(fileService, uri) → setVtkText(text)
       └─ parseNativeVtkXml → three.js scene (instant color-by, no restart)
```

Viewer tabs open instantly: the opener attaches the tab with `beginPendingLoad` (spinner + status) before the conversion
runs, then loads the converted file into it (`loadTallyIntoWidget` / `setVtmFile`); conversion failure lands in the
tab's error panel (`failPendingLoad`), never a toast-only dead end. Applies to tally mesh/slice/overlay/contour/source
tabs and the DAGMC tally drape — never block the open on the backend.

Tally series is the cross-statepoint path: `openmc.tally-series` reads one tally/score/nuclide from every sibling
statepoint (`statepoint*.h5` / `openmc_simulation_n<N>.h5`) and returns per-step aggregates plus the series-wide mesh
`viewRange`. `OpenMCTallySeriesWidget` charts that payload and converts only the chosen step on **Open 3D at this
step**, passing `viewRange` as a custom range when **Shared color range** is on; no per-step mesh is preloaded. The
tab and the widget header use the `graph-line` codicon.

### Time Series (Exodus, XDMF, VTKHDF, VTX)

`ExodusTimeSliderWidget` (`src/browser/plugins/openmc/widgets/exodus-series/exodus-time-slider-widget.tsx`) renders the
shared base-plugin series payload as a client-side step index: first/prev/slider/next/last controls, a labeled shared
`ViewCube`, a step-row **Fit view**, a faint XZ grid, and instant color-by/colormap changes. The payload shape lives in
`exodus-series-model.ts` (`FieldSeriesPayload` / `parseFieldSeries`), and the same widget serves both source families.
The `OpenMCExodusViewerContribution` claims `*.e`/`*.exo*`; extraction reads Exodus-II through `netCDF4`, with a
single-step `meshio` fallback.

Animation export (`animation-export.ts`) uses `canvas.captureStream` plus the browser `MediaRecorder` (VP9/WebM
preferred, 30 fps, 500 ms per step) and records the current color-by state against the current global range. Completion,
cancellation, and failure settle one inline dismissible notice, and the pre-export step index is restored. Failure also
raises one error notification; a shell without `MediaRecorder` refuses with a clear message. See
`docs/user/base-visualizer.md`.

The same widget hosts the shared `ViewerExportMenu` in its header with `placement="below"` (the popover opens under the
header trigger; the bottom-bar default opens upward). Capture runs `captureRendererScreenshot` over this widget's own
host-sized, `preserveDrawingBuffer: true`, `alpha: true` renderer, so the full PNG/JPEG/WebP × 1×/2×/4× pack (transparency,
clipboard copy) applies to the current step with no scale degradation; filenames are `<file>-step-<n>` plus the timestamp.
The menu disables while loading or while an animation export is recording, so a capture resize can never fight the recorder.

### Tagged surface picking

`NativeSurfaceSelectionWidget` consumes an owned native VTK surface, a scalar cell-tag array and a catalog. It maps clicks through the native triangle-to-cell table, respects clipping, and uses the selection overlay for the chosen group. The host owns the domain IDs, display labels, validation, and edits. Isolation uses native cell thresholding.

Legacy volume inspection can pass `retainVolumeCellFaces` to `NativeVtkViewerWidget.setVtkFile` so the cell threshold can reveal interior cells. It can exclude non-finite tuples from the threshold with `keepNonFiniteThresholdValues: false`. `fitThresholdSelection()` uses the active scalar cell threshold and the displayed coordinates to frame the surviving geometry. Ordinary file opening retains the exterior-surface rendering behavior.

### Managed native field series

`NativeFieldSeriesWidget` reuses the native VTK renderer and `TimeStepControls` from Exodus and XDMF playback. A caller supplies a `NativeFieldSeriesSource` with exact time labels, units, regions, compatible quantities, and opaque references to available region fields. The provider owns data access and converts only the requested region selection at one time. The widget reads that artifact through the native VTK budget, coalesces changes while loading and discards stale results. Frame loads preserve camera, clip, and active fixed range for the same field. Open series can participate in **Compare Open Views**. Frame and shared-range changes refresh the bound Viewer Settings panel. The inherited native bottom bar carries the shared `ViewerExportMenu` (Dataset CSV/VTK included, acting on the displayed frame file); `saveScreenshot` overrides the filename prefix to `<source label>-<step id>` because the parent derives it from the per-frame `fileUri`, and both screenshot paths refuse capture until the requested frame's revision is displayed.

A saved-results host can read and set visible region IDs on an open series without replacing its
time or quantity. A source selection can carry a vector component and an axis clip in world
coordinates. The viewer applies those display settings when the exact frame loads.

An initial `NativeSeriesSelection.regionIds` subset seeds visibility in source order. Unknown IDs are ignored and an empty intersection falls back to the first region. Without `regionIds`, known regions keep their visibility and new regions become visible. A missing `timeId` falls back to the latest step.

`setPlacement` and `getPlacement` arm a point or plane session for one region. After the selected frame is displayed, a mesh hit reports its exact time, quantity, region, and position in metres. Picks honor clipping and require warp to be disabled. The optional `planeNormal` callback can replace the face normal before the marker and offset use it. The **Offset along normal** slider spans ±25 % of the dataset diagonal in diagonal/200 steps, with positive defaults for degenerate bounds. It moves the marker continuously and commits a new position on pointer release, key release, or focus loss. Cancelling restores the previous visibility. Changes to the source, time, or quantity clear the marker and its offset.

### Derived overlays

A field-series host can add one computed PolyData layer beside ordinary playback through
`NativeFieldSeriesWidget.setDerivedOverlay` (`getDerivedOverlay`, `getDerivedOverlayState`,
`onDidChangeDerivedOverlay`, and `clearDerivedOverlay`). A
`NativeSeriesDerivedOverlay` names the artifact URI, `surface` or `lines` drawing, the point scalar
array and unit, an optional range and colormap, optional seed markers, and the exact frame identity
(`timeId`, optional `quantityId`, optional `regionId`).

The widget loads the VTP through `readVtkText` and `parseNativeVtk`, builds the group in
`native-field-series-derived.ts`, and mounts it under the current data group. The group is clipped
with the same planes as the dataset, never enters the ordinary recolor or shading passes, and is
rebuilt after every frame install so disposed geometry is never reused. A frame or quantity change
marks a ready overlay stale and hides it; hiding its region also hides it without calling it stale.
Each `setDerivedOverlay` increments a token, so a slower parse for an older request cannot replace a
newer layer. Removing or replacing the overlay cancels the pending load.

`NativeFieldSeriesWidget.selectSeries(selection, view?)` restores one exact step, quantity, region
visibility, component, and saved viewer state without replacing the source. Saved-view hosts use it
before setting the matching overlay. Derived overlays are not dataset arrays: probes, field
differences, and pair comparison keep resolving only the loaded frame.

### XDMF / VTKHDF / VTX Field Exports

`XdmfViewerContribution` (`src/browser/contributions/xdmf-viewer-contribution.ts`) claims `*.xdmf`/`*.xmf` and
`*.vtkhdf` at 1100 plus `*.bp` at 600, so field-export files route to the native VTK viewer through the registry
before the generic opener. The tab opens instantly with `beginPendingLoad`, converts with `base.convert-xdmf`
(hash-cached; `python/plugins/base/lib/xdmf.py` reads XDMF via `meshio`, falling back to manual XML + `h5py` for
DOLFINx/FESTIM multi-grid files, VTKHDF via `h5py`, VTX via the VTK ADIOS2 reader), then loads the converted
legacy ASCII VTK through `setVtkText`. Species scalars
keep their field names verbatim as `PointData` arrays (`Point: <species>` colour-by); the contribution selects the
first point (or cell) array for colour-by and opens **Viewer Settings** after the load. The settings panel shows a
loading state and re-reads the viewer until the dataset lands. VTKHDF subdomains merge into
one grid with the block names in the conversion JSON; temporal files render the latest step in this full-resolution
view.

The contribution creates `XdmfViewerWidget` (`src/browser/output-viewer/xdmf-viewer-widget.tsx`), a
`NativeVtkViewerWidget` subclass that probes `getFieldSeries` with a two-step/one-node budget after the dataset
lands. More than one step adds a **Playback** header action; clicking it extracts the full series with
`base.xdmf-series` and opens `ExodusTimeSliderWidget` (title `Time Series: <file>`). A single-step file shows no
action, and a failed probe leaves the native viewer untouched with an inline header notice. The series payload is
the same decimated shape as Exodus (`sourceFile`, `nSteps`, `arrays`, `steps`; playback nodes are capped at
`DEFAULT_MAX_POINTS` = 5,000 per step in `xdmf.py`, so large VTKHDF/XDMF series stay bounded while the
latest-step native viewer keeps full resolution); an optional `surface`
(`positions`, `triangles`) adds the translucent boundary shell and volume meshes keep every source node in the
latest-step viewer’s `Points` shading. Color-by, global ranges, and the animation export are reused unchanged.
Conversion failure lands in the tab’s error panel (`failPendingLoad`).

Every loaded field export also shows **Field probe** in the same header. The props-only `FieldProbeDialog`
(`output-viewer/field-probe-dialog.tsx` + `field-probe-model.ts`) edits a point or line (default 20 samples,
2–256), picks one/all point arrays from the latest-step model, and calls
`VisualizerBackendService.getFieldProbe` → `base.xdmf-probe`. `probe_xdmf_field` reuses the series readers to
obtain **full-resolution** point arrays per step, resolves each point to its nearest mesh node once, and samples
that node at every step (cell arrays are skipped with a `findings` note; multi-component arrays probe component 0;
VTX reports one latest step instead of inventing times). The table lists points against time columns (a step
selector above 8 steps) with per-array tabs; **Export CSV** writes `probe_<file>.csv`
(`point,x,y,z,time,array,value`). Errors stay in the dialog; the 3D view and Playback path are never replaced.
Checkpoints (`.bp`/`.h5` restart inputs) stay outside this viewer: `.h5` is refused by suffix in the converter with
the restart-input explanation. VTKHDF cell types from io4dolfinx are written as Lagrange ids (68-74) and
normalized to legacy fixed-cell ids; `vtkCellArray` uses `ImportLegacyFormat`, since VTK 9.6 removed the
three-argument `SetCells` overload.

Generic probe: `base.probe` samples a point/cell array at explicit points or a
polyline (`--path`, `--samples`). Point arrays use `vtkProbeFilter`
interpolation; cell arrays use the containing cell. The native viewer's
`ProbeDialog` is props-only; canvas clicks stay client-side and map
triangle/segment/voxel raycast hits to dataset tuples through
`viewer-core/probe-model.ts`, while line profiles call `runBaseCommand` only
for file-backed viewers. Picked samples render as world-anchored scene
markers (newest accented, older muted) outside the data group, so probe and
measure raycasts never hit them. The 430 px probe host clears the orientation
cube (top 92 px) and reserves the bottom navigation band (bottom 76 px covers
two wrapped nav rows); its `max-height` must stay clear of
`.nuke-viewer-nav-bar` so chart axes never run under the bar. The shared nav
bar wraps its buttons inside the viewarea (`max-width: calc(100% - 16px)`)
instead of clipping the leftmost controls on narrow views. Probe and Find Data
share that overlay slot and the host toggles close the other card and any
bottom-bar popover; only the card takes pointer events, so clicks on the
surrounding transparent host still reach the canvas.

Shading modes live in `viewer-core/shading-mode.ts`. `edges` draws every
triangle edge; `feature-edges` passes a 30° threshold to `EdgesGeometry` and
keeps sharp creases only. DAGMC reuses its single all-triangle-edge overlay
for both modes because its surface triangulation is the feature boundary.

Legacy ASCII VTK volume meshes (tetra/hexa/wedge/pyramid) emit their
unshared boundary faces as triangles, so FEM and Gmsh `.msh` imports render
as surfaces; shared interior faces never reach the triangle soup.

Comparison workspace groups already-open viewers, or files opened through
**Compare Files...**, into 2–4 Theia split panes
(`visualizer-comparison-contribution.ts`). `viewer-core/comparison-layout.ts`
owns the placement plan: two and three panes form one row, four panes form a
2×2 grid. `viewer-core/comparison-session.ts` owns the pane labels and a
per-session range bus; every pane publishes its **active-array data range** and the bus hands back the union,
which is applied as a custom range while _Shared color range_ is on. Camera links reuse `cameraLinkBus` under a
`comparison:<id>` key, applying direction only so differently scaled models keep their own framing. The generic
native viewer and the DAGMC viewer both implement the `ComparisonViewHost` surface; no data is preloaded.

Field-series hosts request quantity-aware sharing. Their range key includes the source quantity identity and the active vector component. The bus supplies a range only when all panes provide the same key and a usable range. A missing frame or an incompatible selection clears the union. Paired series match physical times in seconds while preserving original written labels and expose the source-supplied `orderedMeshId` as a cell correspondence check for the same visible regions and time.

A paired header offers **Show difference** when both displayed frames share one unambiguous physical write, the same visible region IDs, quantity and component count, and the same non-empty `orderedMeshId`. Each pane supplies its own vector component control. Difference requires matching explicit components. The viewer subtracts the reference cell array from the current array using the provider's lossless values. The derived scalar uses a zero-centered `[-maxAbs, +maxAbs]` range or `[-1, 1]` for a zero difference. The current pane's badge includes the quantity, selected component, unit, time, and regions. **Hide difference** or a change to the selection, source, or comparison restores the original frame and color settings.

### Symmetric VMEC Equilibria (`wout*.nc`)

`WoutViewerContribution` claims only basenames matching `/^wout(?:[_.][^/]+)?\.nc$/i` (case-insensitive
`wout.nc`, `wout_case.nc`, `wout.case.nc`) at a score above the generic opener; other `.nc` files, VTP/XDMF/VTKHDF
and statepoints keep their existing handlers. The contribution opens `WoutViewerWidget` per source URI
(`wout-viewer-widget:<path>`) immediately and uses `openSource` to show pending status and call the typed
`VisualizerBackendService.loadWout(filePath)` RPC (`base.wout --file <path>` with the dedicated
`WOUT_REQUIREMENTS` group: required netCDF4, numpy, vtk). Source data is read-only; the derivative VTP is a
private atomic content-keyed cache artifact validated by Node against `<tmp>/nuke-visualizer/wout/` and never
becomes the tab identity or reload source.

`src/common/wout-protocol.ts` owns the v1 `WoutSnapshot` schema and `decodeWoutSnapshot`/`parseWoutSnapshotJson`
bounds: ≤4 MiB JSON, 72 angles per field period, 120 poloidal samples, 2–4 levels (largest at boundary row
`s = 1`), flattened `[angle][theta][level][R,Z]` `rz`, monotone full-grid `profiles.s` 0→1, optional full-grid
`iotaf`/`presf` only, bounded warnings and a finite `ierFlag` or null. Node rejects wrong schema, mixed logs,
non-finite data, bad source identity and invalid/unsafe derivative paths before publishing. Python rejects
asymmetric files, invalid dimensions/masks/non-finite required samples, unsupported modes (`n % nfp`,
`|m| < 60`, `|n/nfp| < 36`), oversized declarations and non-positive radii, and emits one JSON error on stderr.
Levels are chosen once in Python from the supplied normalized flux grid `s = phi / phi[-1]` nearest `0.0625`,
`0.25`, `0.5625` and `1`, excluding the axis, lower index on ties and deduplicating; UI renders the returned true
`s` values/indices.

`WoutViewerWidget` overrides `viewerActionCapabilities()` to disable `datasetExport`, `meshQuality`, `findData`, `probe`
and `datasetInspector`: the derived VTP is display-only with no source arrays, while image capture, Reload from the
original NetCDF, view controls and Viewer Settings stay available. `WoutViewerWidget` extends `NativeVtkViewerWidget`, keeps the source URI and a monotonic load generation through
the `loadWout` → `readVtkText` (bounded native budget) → `parseNativeVtk` awaits, and installs only a successful
current parse; base `setVtkText` swallows parse errors so the widget does not use it for loading. Reload converts
the original NetCDF again, and disposal/supersession/source changes invalidate pending work, geometry, profiles and
markers together; failures stay in-tab with Retry and no stale chart. Angle state is local per editor: `k` steps
`0..72` sample `k % 72` and physical azimuth `k * periodDeg / 72`, so `k = 72` repeats the R–Z contours at the new
azimuth for `nfp > 1` while retaining the end marker. Movement uses precomputed `rz` only (zero RPC during
scrubbing), fixed equal-metre R/Z limits, closed contour paths, level `s` labels/focus readouts and a bounded
coordinate table. The table converts quarter-turn sample indices to degrees using the periodic theta count.
Use the selected level’s full-grid `index` to mark the profile row. Memoize profiles across angle changes
and mount each full table only when expanded. Missing profiles have an explicit unavailable state.

The boundary marker uses two screen-space `LineSegments2` strokes sharing one geometry under `dataGroup` with `userData.role =
'derived-overlay'` so existing probe/measure/statistics paths exclude it, positioned in the same boundary
transform and physical azimuth. `NativeVtkViewerWidget.onDataGroupRebuilt()` is the lifecycle seam called after
every scene build/replacement/reattach; the widget recreates the marker there and calls `reapplyClip()` so clip
planes and orbit/camera state survive angle, profile, layout and pane-width changes. Geometry/materials are
disposed on replacement/disposal.

`wout-playback.ts` is the pure monotonic-clock playback controller (default paused, one pass, 6 s per 72-step
period at `1×`, speeds `0.5×`/`1×`/`2×`, `Loop` endpoint-hold one step, fractional progress preserved on speed
change, one animation frame request per editor with token cancellation, stale callbacks ignored, manual stepping
pauses first). `WoutViewerWidget` wires it to the existing `setWoutStep` path without new conversions; number,
slider and keyboard edits pause first, and background/hidden editors, window blur, shell active/current loss,
detach, reload, context loss, environment changes, screenshot/figure export and reduced-motion preference changes
pause playback. Reduced motion still permits explicit **Play section**. Angle live status is suppressed while
playing and reports state changes only; the existing `.wout-announcement` keeps its visible text.

`wout-field-view.ts` is the pure field view/loader controller: `woutFieldArtifactBasename` validates the
`wout_<64-hex>.vtp` geometry basename, `woutFieldSurfaceLevels` lists interior levels, `buildWoutFieldLegend`
derives fixed-range Viridis legend/surface/interpolation labels, and `createWoutFieldLoader` caches one field per
editor/source generation, deduplicates in-flight requests, suppresses stale completions after reselect/reload/
environment/disposal, cancels on Boundary and retains boundary geometry on failure. The side panel's
`Field surface` select (`Boundary` default plus interior `s = … · row …`) explicitly triggers
`VisualizerBackendService.loadWoutField(sourcePath, artifactBasename)` (`base.wout-field --file <path>
--artifact-basename <name>` with `WOUT_REQUIREMENTS`). The Python `wout_field.py` reader validates symmetry,
uniform normalized flux, exact zero row-0 padding, canonical unique sorted finite signed `(m, n)` Nyquist mode
tables (`|m| < 60`, `|n/nfp| < 36`, strict sampling Nyquist limits), enforces positive finite magnitudes,
interpolates adjacent native half-grid rows `i`/`i+1` at interior full-grid rows (no axis/boundary
extrapolation), chunks evaluation over angles, rehashes the source before/after reading and requires the
expected geometry basename to equal `artifact_file_name(digest)`. The response payload (`wout-field-protocol.ts`)
uses exact keys (`version`, `digest`, `ns`, `nfp`, `samples`, `rows`, `interpolation: 'linear-half-grid'`,
`unit: 'T'`, `magnitudes`), at most 72 × 120 × 3 entries and 1 MiB compact JSON, no paths or geometry cache; Node
validates the schema, bounded options, source identity and independently rechecks both the digest→geometry
basename key and source SHA-256. The renderer hides boundary materials without mutating the outer VTP, adds one
`wout-field-surface` `THREE.Mesh` under `dataGroup` from the pure `wout-field-surface.ts` builder (exact geometry
level repeated by period, wrapped seam indices, fixed global Viridis range/constant midpoint, vertex colors
protected from base solid-color repaint), updates the side-panel selected-surface label/gradient/min-max T/
interpolation/unit and cut highlight, and disposes/restores geometry, materials, camera and actions on Boundary,
reload, detach, environment change or disposal. Solver work, time evolution and experimental field claims are
not added.

`wout-figure.ts` is the pure composite figure layout/text/SVG/identity/guard module for **Export equilibrium
figure** (image menu and context menu). `WoutViewerWidget` pauses playback, freezes source generation, renderer
revision, step, level, camera, clip, theme, profile visibility and optional active field metadata, waits for the
painted frame, captures the 3D scene through the narrow `captureSceneImageAtSize` base helper (restoring renderer
size/pixel ratio/camera projection/background in `finally`), and verifies the frozen identity after every wait,
decode and before download. The solid-background figure is 2400 px wide with a 1600 px base height that grows up
to 6000 px for the plots and wrapped attribution (else actionable failure) and composes the fitted 3D panel, equal-scale R–Z
cut, level styles/s, actual/physical angle, `nfp`, source basename, SI units, diagnostics/missing profiles,
optional field surface/interpolation/fixed range/T, and a no-accuracy-claim note. Temporary canvases/URLs are
revoked, duplicate clicks are disabled, and stale/blank/context-lost frames are rejected without viewport changes.
`ViewerExportMenu` accepts an opt-in extra-action context so other viewers are unchanged.

The 3D view owns the angle slider, degree field, five quarter-period stops and playback controls. The inspector
contains status, warnings, equal-axis contours, field surface selector/legend and profiles. Container queries in
`wout-viewer.css` stack the inspector below the viewport at editor widths up to 740 px and stack plots up to 605 px.
Reserve at least 460 px for the stacked viewport and its controls. Derive its description from the active field
legend. The composite cut plot reserves 65% of its width as height and still uses the fixed equal-axis transform.
Controls are real labels/buttons using the shared `Tooltip` (no native `title`), expose `.wout-viewer`,
`.wout-source-name`, `.wout-status`, `.wout-warning`, slider `Section angle`, spinbutton `Section angle in
degrees`, playback `.wout-playback-button`/`.wout-playback-state`/`.wout-playback-announcement`, `.wout-field-select`,
`.wout-field-legend`/`.wout-field-range-min`/`-max`/`.wout-field-meta`/`.wout-field-error`, `.wout-section-label`,
`.wout-marker-readout`, `.wout-contour-chart` with `.wout-contour-curve` paths (field selection adds
`.wout-contour-field-surface`), `.wout-figure-status`, and `.wout-profiles`; screenshots state that they capture
the 3D viewport. Browser coverage lives in `tests/ui/visualizer-wout.spec.ts` and
`tests/ui/visualizer-wout-expansion.spec.ts`.

### The Color-By Contract

Color-by is a pure client-side control: `'Solid Color' | 'Point: <array>' | 'Cell: <array>'`, validated against the arrays the parsed dataset actually has. Switching arrays re-colors instantly — no conversion re-run, no restart. Converters decide _which_ arrays exist — e.g. weight windows write one cell-data array per (bound, group) named `lower_g<i>` / `upper_g<i>`, which is what makes Color By act as the group/bound selector. Mesh tallies write `<score>-mean` first, followed by `<score>-std` and `<score>-rel-err` from the same `[sum, sum_sq]` moments; the overlay/slice paths sample all three on the same lattice. The DAGMC surface drape remains mean-only until its sampler contract grows a second array.

The DAGMC viewer adds three categorical modes, `Material`, `Volume`, and `Group` (`dagmc-color-by.ts`): per-volume material names, volume ids, and group memberships from `dagmc.info` map through the shared `nuke-essentials` `theme/browser/material-colors.ts` helpers (trim/lower-case + FNV-1a palette index) — `materialColor` mutes the graveyard material grey; `categoryColor` keys volumes as `volume:<id>` and groups as `group:<name>` without special-casing the graveyard (those modes are structural). Group mode uses the primary group per volume: the first group key in `info.groups` insertion order whose `volumeIds` include the volume; volumes in no group fall back to the solid color. Each categorical mode carries no scalar array, so `activeColorArray`/range/component stay undefined, `colormap.disabled` is true, the snapshot omits `scalarBar`, and the Viewer Settings panel hides the whole scalar-controls group (colormap, Invert/Log, range, threshold, legend) instead of rendering dead controls, leaving Color by plus a short `note` (`Color by material` / volume / group). Solid Color follows the same hide rule. `isCategoricalColorBy` guards the load-time array fallback so these modes survive a manifest load with no matching array; volumes without material info (or an unresolvable category) fall back to the solid color. The outline renders matching material and group swatches.

### Derived Fields (Calculator) + Histogram

The tracks/collision-track/weight-windows panels host a Calculator input plus an SVG histogram (`src/browser/plugins/openmc/widgets/derived-field-panel.tsx`, stateless render over props). The language lives in the pure `src/browser/viewer-core/derived-fields.ts` (vitest-covered): a closed grammar (`a/b`, `a-b`, `mag(v)`, `log10(a)` over dataset array names — no nesting, no literals; invalid input throws `DerivedFieldError`, which the panel shows inline and never commits). Operands resolve per tuple through `scalar-mapping.ts::tupleScalar` (magnitude default), so the transient single-component result (`derived(<expr>)`, finite-only `[min, max]` range) slots into the parsed model arrays and the existing recolor/legend/ Viewer-Settings paths consume it identically — divide-by-zero yields NaN per tuple and lands on the preset `nanColor`, same as `log10` of non-positive values. The host widget injects the array into `model.pointArrays`/`cellArrays`, re-runs `classifyNativeVtkArrays`, and switches color-by via the public `applyProps`; `Clear` removes it (restoring Solid Color when active) and each `reload()` re-applies the committed expression against the fresh dataset. Statistics (`min/max/mean/std`, population std, non-finite counts) and equal-width `histogram(nbins)` are pure helpers in the same module; the histogram always covers the active color-by array resolved with the current vector component (`resolveHistogramSource` in the panel file), with a 1–256 bin clamp and a log-y toggle. No Plotly, no new export machinery.

### Direction Glyphs

The tracks viewer draws decimated direction cones (`THREE.InstancedMesh`, one draw call) oriented along per-point vectors; the collision-track viewer shares the path. The math lives in the pure `src/browser/viewer-core/glyph-layout.ts` (vitest-covered): density decimation (`decimateGlyphIndices`, stride `round(1/density)` widened past `MAX_GLYPH_INSTANCES`), polyline tangents (`polylineTangents` — per-pair accumulation into both endpoints, zero-length segments and isolated points stay zero), the +Y apex quaternion (`quaternionFromUp`, undefined for zero/non-finite vectors — the skip), and `planGlyphs` (decimate + skip). The converted `.vtp` carries no explicit direction array (the HDF5 `u` never reaches the converter), so the tracks widget overrides the base `glyphVectors()` hook with cached tangents (explicit 3-component point array fallback); the collision widget resolves the first 3-component point array (none today, so its Glyphs rows stay hidden until a producer emits vectors). The base owns the cone lifecycle: `refreshGlyphs()` runs after the warp rewrite in every funnel (build, warp edits, threshold edits — cones sit on warped positions), drops threshold-hidden tuples (point arrays 1:1, cell arrays via the first incident segment's cell), colors instances from the active mapping, and sizes cones off the scene diagonal (`autoGlyphSize` × the scale slider). Viewer Settings drives it through `glyphEnabled`/`glyphDensity`/`glyphScale` patches with a `glyph` snapshot section (live/total counts) beside the Warp rows. Streamlines stay deferred: `glyph-layout.ts` carries the marked streamline seam (`GlyphVectorField`) but no integrator.

### Panel Shortcuts

`viewer-nav-extras.tsx::ViewerPanelActions` renders the bottom-bar gear (Viewer Settings), the optional
Dataset Inspector table button, and the DAGMC-only outline button. All execute id-only commands from
`commands/panel-commands.ts`; the widgets never
import command contributions, so the widget → contribution → widget module cycle stays out. The DAGMC Outline
panel drives `DagmcOutlinePatch.hideAll`/`focusVolume`: Hide all fills the hidden-volume set, and Frame fits only
that volume's visible block bounds without changing visibility. Filtering force-expands sections and reports
`matched/total` badges without mutating the stored collapse state.

### Canvas Context Menu

`viewer-core/viewer-context-menu.ts` owns the shared Fit / Screenshot / Clip / shading model and the imperative renderer (measured, clamped, Escape/outside dismissal). Geometry-native overrides the contents with its cell Hide/Isolate group (`geometry-native-model.ts::buildGeometryContextMenuItems`). DAGMC adds its volume group through `dagmc-context-menu.ts::buildDagmcContextMenuItems`: Hide/Isolate the current `selectedVolumeId`, plus Show All when any block is hidden; the action ids route to the same `excludeSelectedVolume` / `isolateSelectedVolume` / `showAllDagmc` setters as the bottom bar and outline. Keep new menu rows pure-model tested; the renderer stays DOM-only.

### Linked Cameras

The nav bar carries a `Link cameras` toggle (`widgets/viewer-nav-extras.tsx::LinkCamerasTrigger`, props-only — the host widget owns the per-widget flag, default off). The wiring lives in the native-VTK base: the orbit `change` hook publishes `{position, target}` (camera position plus a widget-mirrored target, exact except after a local pan) on the same-file bus (`src/browser/viewer-core/camera-link-bus.ts`, vitest-covered, no Theia imports), keyed by the viewed file path — different files never link. File-less tally tabs (mesh/slice/overlay/source/contour siblings load converted text) are keyed by their source statepoint (or source) file: `openmc-service.ts::openTallyNativeWidget` takes the source path as its link key at every call site, and `TallyNativeViewerWidget.setProbeContext` keys contour tabs from the probe context — so all tabs derived from one statepoint link together. Subscribers apply the pose direction through the existing `setViewDirection` handle after staging the linked distance on their own camera, so each view keeps its target and framing; display settings never cross views (camera-only sync, stated in code). Echo suppression is layered: the bus drops publishes equal to the last dispatched pose and never echoes to the sender, and the widget never publishes while applying (`applyingLinkedPose`). Subscriptions drop on detach and dispose.

### Lifecycle

- `reload()` converts, reads the file text, and re-parses; parameter changes (filters, mesh selection) re-run `reload()` — convert again, re-parse.
- There are no servers to start, wait for, or kill: conversion timeouts scale with file size via the `nukeVisualizer.serverTimeout` + `nukeVisualizer.serverTimeoutPerMB` preferences, and conversion/parse failure surfaces an error panel pointing at the generic VTK viewer instead of starting anything.

### Split Drag (`drag-split.ts`)

The resizable split between the 3D area and the data panel uses `src/browser/plugins/openmc/widgets/drag-split.ts::startSplitDrag`. During the drag it shields the 3D view's mouse capture (direct DOM writes — no per-pixel React renders; state commits once on mouseup). The Nuclear Data window's horizontal split uses the same helper.

### Summary Conversion

`summary.h5` opens in the geometry 3D view via `geometry_parser.convert_summary_to_xml()` (lazy `openmc.Summary` round-trip to `geometry.xml`/`materials.xml` in a temp dir). The `openmc.geometry` and `openmc.visualize-geometry` commands resolve any `.h5` input through it; errors (missing file, missing openmc, non-summary HDF5) return the standard error JSON without tracebacks.

### Multi-Mesh Weight Windows

`weight_windows_to_vtk(path, output_path, mesh_id)` anchors the conversion to one mesh; windows on other meshes are skipped and reported in the result (`convertedWindows` / `skippedWindows`). The widget shows a mesh selector when the file's info reports more than one mesh ID, and passes the selection through the `meshId` RPC parameter to the `--mesh-id` CLI argument.

### HDF5 Output Readers

`python/plugins/openmc/lib/output_readers.py` backs the tracks/collision-track/weight-windows/kinetics commands with pure functions returning JSON-safe dicts (raising `OutputReaderError` on failure); limits and decimation are enforced server-side.

### Kinetics (IFP) Tab

IFP kinetics results live in ordinary `statepoint*.h5` files, so they have no registry entry: the statepoint viewer shows a conditional tab when `kinetics-utils.ts::hasIfpTallies` matches, lazy-loading `openmc.kinetics` via `getKineticsParameters()`.

### Volume, Slice, Clip Caps

- **Volume** — `viewer-core/volume-transfer.ts` owns the opacity-stop model (`normalizeOpacityStops`,
  `sampleOpacity`, `buildVolumeTransferLut`), blend/shade options (`'mip' | 'minip' | 'composite'`:
  MinIP uniform 2 mirrors MIP with the minimum packed sample per ray, then reads the same LUT, so the
  opacity curve applies at the minimized sample; unknown persisted modes fall back to MIP), the pure
  crop-box model (`normalizeVolumeCropBox`, `intersectVolumeCropBox`, `volumeCropIsFull`), and the
  display-intensity histogram behind the opacity editor (`computeVolumeOpacityHistogram`: stride-capped
  sampling, bins over the LUT's `t`, log-unplaceable values skipped). `volume-raycast.ts` consumes the
  transfer function in the GLSL3 raycast and marches inside the crop ∩ clip window
  (`cropMin`/`cropMax` uniforms, full extent by default). `NativeVtkViewerWidget.volumeSmoothGrid()`
  returns a grid for any `rectilinear`/`image` model with axes, so `.vti`, `.vtr`, `.vts`, random-ray,
  weight-window and tally grids all expose the Viewer Settings **Volume** section; a tetrahedral model
  with a matching point color-by exposes the same section in tet-only form (`smoothAvailable: false`
  hides the raycast rows), and grid models with a resolvable point/cell field add the isosurface
  subsection beside the raycast rows. Defaults are the legacy boxes + MIP/unlit look; `opacityStops` is a
  display-intensity ramp (not raw data), and the global opacity slider is a separate multiplier. The crop
  window persists in saved views when non-full (`viewer-state.ts` additive `volume.crop`, absolute box
  clamped to the grid on restore; absent/full restores the full extent, so legacy payloads default full).
  The snapshot always reports the effective (full) crop + extent; capture omits full crops.
- **Isosurface shells (tetrahedra and grids)** — `viewer-core/isosurface.ts` marches the retained
  tetrahedra (`NativeVtkModel.tetrahedra` + positions) over the active **point** field (cell fields are
  constant per tet and never resolve there): linearly interpolated edge crossings, 1-triangle and
  2-inside-quad cuts, degenerate/zero-volume and NaN-corner tets skipped, zero-area output triangles
  dropped. Normals are flat per-triangle cross products oriented out of the `>= isovalue` region —
  smooth gradient normals are deferred (they need per-point field gradients accumulated over incident
  tets). The Volume section lists up to `MAX_ISOVALUES` (8) raw-field values, seeded at the range
  quartiles on first enable (empty list = off); each shell is colored through the active scalar mapping
  at its isovalue and rendered translucent at 0.6x the global opacity (xray ghosting included via the
  shading flags) in a scene-level group outside `dataGroup`, so probe/measure picking never maps derived
  triangles to tuples. All shells share `MAX_ISOSURFACE_TRIANGLES` (the 100,000 `MAX_CAP_TRIANGLES`
  viewer budget); hitting it truncates later shells and the panel shows the count plus a budget note.
  Shells follow clip planes and warp (extracted from scene positions), ignore the cell threshold
  (smooth-raycast parity), and are viewport state disposed on dataset change. Tally contours stay
  server-side (`openmc.tally-contour`, sibling tab).
  - **Grids (cube → tet decomposition, chosen over marching-cubes tables)** — rectilinear/image models
    with boundary `gridAxes` expose shells beside the smooth rows (`smoothAvailable` still gates only
    Smooth/Blend/Shade/Crop/opacity-curve rows; the subsection appears when a point/cell field resolves).
    Point corner values are direct; cell values are smoothed to corners by averaging adjacent cells
    (boundary corners average fewer; non-finite neighbours skipped, all-NaN corners stay NaN) — the
    seeding range is the corner-value range. Each cube decomposes into the six tetrahedra around the
    000–111 body diagonal (same diagonal everywhere, so face diagonals agree and the decomposition is
    conforming across neighbours) and reuses the tet marcher, inheriting its budget/NaN/degenerate
    semantics and flat normals. This avoids shipping/auditing the 256-case edge/triangle tables; the
    accepted cost is tet-diagonal faceting bias, pinned by analytic sphere radius/area tests
    (24³ grid, r=0.75: radius within 0.03, area within 6%). Grid shells extract from the boundary axes,
    so warp (a polydata scene-position concept) does not apply to them, and they coexist with the
    smooth raycast on the same dataset. With the opaque boxes showing (Smooth off, volume visible) the
    snapshot appends a visibility hint to the shell note ("Shells march inside the opaque volume — turn
    on Smooth or use Clip to reveal them."); it is computed in `getViewerSettingsSnapshot` from the
    cached grid field kind plus the live visible/smooth state (no shell rebuild on Smooth toggles, cheap
    reads), a stored budget-truncation note keeps precedence, and tetrahedral shells never get it.
- **DAGMC tally-volume drape transfer (second transfer state)** — `DagmcViewerWidget` carries its own
  `tallyVolumeTransfer: VolumeTransferOptions`, separate from the native grid `volumeTransfer`, plus a
  pack-time opacity-histogram cache. `ViewerTallyVolumeSettings` mirrors `ViewerVolumeSettings`
  additively (`smoothAvailable`, `opacityStops`, `blendMode`, `shade`, `crop`/`cropExtent`, `histogram`;
  legacy `visible`/`smooth` consumers unaffected), and the `tallyVolumeTransfer` partial patch normalizes
  through `applyVolumeTransferPatch` in `volume-transfer.ts` (stops sorted/clamped, unknown blend keeps
  the current mode, a full crop stores as undefined). Pure resolution/snapshot assembly lives in
  `dagmc-tally-transfer.ts` (`resolveTallyVolumeCellArray`, `tallyVolumeHistogramKey`,
  `buildTallyVolumeSettings`); the histogram is computed once per array/component/mapping identity at
  pack/recolor time in `syncTallyVolumeMode`, never on snapshot reads. The smooth path builds
  `buildVolumeTransferLut(mapping, range, tallyVolumeTransfer, opacity)` — editable stops times the
  global opacity multiplier, the same rule as the native volume LUT — passes blend/shade/crop into
  `createVolumeRaycastMesh`, and live-updates LUT + `setRenderOptions` on transfer edits and recolors
  without repacking scalars. Stencil footprint masking is the single `applyTallyVolumeStencilMask`
  helper applied on every (re)creation (EqualStencilFunc against the silhouette pass, renderOrder 10).
  Boxes mode is unchanged and the transfer state is stored independently of the handle, so smooth/box
  switches never lose it. Viewer Settings renders the shared Blend/Shade/Crop/opacity-curve rows under
  the tally Smooth row, gated on `smoothAvailable` (tally grid + mapped cell array) with native row
  gating inside (Blend/Crop disabled until Smooth is on). **Saved-view scope:** `DagmcViewerWidget`
  implements no `getViewerState`/`applyViewerState` (audit: no DAGMC view-state channel exists —
  comparison syncs camera direction + shared range only, and the DAGMC Outline state is
  visibility/selection), so drape transfer/crop is viewport-session state of the tab and is deliberately
  not persisted; tally meshes opened in `NativeVtkViewerWidget` keep persisting through the
  `viewer-state.ts` `volume.*` schema as before.
- **Slice** — `viewer-core/slice-view.ts` extracts cell-centered X/Y/Z slices (`extractGridSlice`, nearest
  or linear) and paints RGBA through the active `ScalarMapping`. `ViewerSettingsHost.getSlicePreview` is
  optional; `viewer-settings/slice-preview.tsx` only paints the returned buffer and never moves the camera.
  Solid Color falls back to the first one-tuple-per-cell array so a grid always has a useful preview.
- **Slice planes** — `viewer-core/slice-extraction.ts` extracts arbitrary-axis slices from the decoded
  `NativeVtkModel` client-side: rectilinear/image sampling (nearest cell, or trilinear for point arrays)
  and triangle–plane intersection segments rasterized onto the slice grid for polydata. A zero in-plane
  extent (flat data) yields a one-cell row/column instead of declining. `NativeVtkViewerWidget` renders
  each grid as a textured plane (same colormap/range/log mapping as color-by, `depthWrite: false`,
  scene-level group outside `dataGroup` so clip/caps/picking never touch it), rebuilt coalesced on
  settings patches; the `parallel` preset spaces counts 1/3/5 evenly across the axis extent, and the
  `ortho` preset (`orthoSlicePlanePositions`) renders exactly three planes at the shared position clamped
  into each axis extent. `NativeFieldSeriesWidget` overrides `slicePlanesOffered()` to opt temporal
  playback in: extraction runs on the displayed frame's decimated model only, rebuilt once per step
  change via `installVtkModel` → `buildScene` (clears the previous frame's planes) → `recolor` → the
  coalesced rAF rebuild. In-3D drag handles raycast the slice group (meshes + outlines, axis from mesh
  `userData['sliceAxis']`): pointer-down disables orbit (`OrbitControlsHandle.setEnabled`), moves map
  the pointer ray to the closest point on the plane's axis line (`sliceDragAxisCoordinate` in
  `viewer-settings-model.ts`) and patch `slicePlanesPosition` live through the coalesced rebuild
  (grab offset preserves parallel spacing); release commits and fires `viewerSettingsChanged`, Escape
  patches the drag-start position back. The releasing click is consumed so probe/measure never pick
  through a plane press; placement picking keeps priority. Hover/drag set the canvas cursor
  (`grab`/`grabbing`). Slice-plane position/preset ride the saved-view schema (`slicePlanes`); drags
  therefore stay in sync with the Slice View pane and saved views.
- **Clip caps** — `viewer-core/capped-clip.ts::buildClipCap` intersects a closed triangle soup with the
  clip plane, chains segments into loops, and ear-clips the cap. Both `NativeVtkViewerWidget` and
  `DagmcViewerWidget` rebuild caps from `applyClip()` (never a separate event), mark them
  `role: 'clip-cap'`, apply the other enabled planes as clipping planes, and use the solid/block color.
  Open shells, points and lines stay hollow; `clipCaps` defaults on. A clipped tetrahedral volume instead
  renders a colored cross-section heatmap from the retained tetra connectivity (`rebuildVolumeSlice`);
  past the shared `MAX_CAP_TRIANGLES` budget (100,000 tetrahedra) the scan is skipped, the cut stays
  hollow, and the status line carries a `Clip cross-section skipped` note. The series boundary shell
  keeps a fixed translucent opacity (0.16 mesh / 0.18 edges in `ExodusTimeSliderWidget.buildShell`);
  Viewer Settings **Opacity** drives only the point cloud (`pointOpacity`, clamped 0.05–1).

### Dataset Inspector, Statistics, Export

- **Dataset Inspector** — `src/browser/dataset-inspector/` binds to the active viewer through
  `ViewerDatasetHost` (`getDatasetSummary`, `getDatasetTable`, optional `getDatasetStats`). The pure core is
  `viewer-core/dataset-inspector.ts`; tables are capped at 200 rows, render a pinned row-number column with a
  sticky header, and Copy CSV copies that window without the row numbers.
  `NativeVtkViewerWidget` implements the host directly; `DagmcViewerWidget` opts in through
  `dagmc-dataset.ts`, which aggregates block counts/bounds, merges same-named arrays, pages tables across
  block boundaries, and sums per-block cell-area integrals.
- **Statistics** — `viewer-core/statistics.ts` provides `computeHistogram2D`, `computeQuantiles`,
  `sampleScatter`, `boxStatsByCategory`, and `parallelCoordinates`; `statistics-panel.tsx` renders them
  with Plotly. `derived-field-panel.tsx::resolveStatisticsArrays` flattens point/cell arrays to scalar
  series (first eight) and the Statistics card mounts lazily from the data panels.
- **Plotly theme** — all charts use `plotly/plotly-component.tsx`, which follows the Theia body theme via
  `plotly-theme.ts` and owns primary-axis, legend, modebar, and background colors. Do not force
  `theme="dark"` or a `plotly_dark` template in a widget; pass data/trace colors only.
- **Export** — `viewer-core/canvas-screenshot.ts` resolves format/scale/transparency, captures through a
  temporarily resized renderer (`captureRendererScreenshot`), and downloads/copies the data URL. Formats are the
  closed PNG/JPEG/WebP set at 1×/2×/4× (no SVG/PDF path exists). The props-only `viewer-export-menu.tsx` sits in
  `ViewerFileActions` on the native bottom bar (inherited by the field-series viewer), the DAGMC/geometry bars, and
  the Exodus header (`placement="below"`); the one-click PNG path stays. It labels the trigger/dialog through
  `viewerExportMenuCopy`: **Export screenshot or dataset** when `onExportData` is offered and **Export screenshot
  options** on image-only viewers; Escape dismisses the popover in capture phase and returns focus to the trigger.
  `viewerExportMenuCopy` and `computeViewerActionCapabilities`/`countUsableViewerArrays` gate dataset export, mesh
  quality, Find Data, Probe and Dataset Inspector on a file-backed model with usable arrays.
  `base.export` (Python) writes CSV/VTK/glTF for the CLI and automation path, refuses existing outputs and claims
  new files exclusively; `--stage` writes inside a fresh private `nuke-visualizer-export-*` directory and returns
  `path` plus `stagingDir`. The native viewer's Dataset CSV/VTK buttons call `base.export --stage` through
  `VisualizerBackendService.runBaseCommand`, download the staged file, and remove only the returned staged file
  and directory in cleanup, never targeting sibling files. The mesh-quality popover chooses the next unused
  `<file>.quality[-N].<vtk-ext>` path (existing files are never overwritten), calls `base.mesh-quality` (which also
  refuses existing outputs) and opens the returned dataset through `OpenerService.getOpener`, not
  `WorkspaceService.open`.

### Find Data, Axes Grid, Saved Views

- **Find Data** — `viewer-core/selection-query.ts` parses the closed `value`/`id`/`name` grammar
  (`and` only, inclusive `in [min, max]`), `find-data-dialog.tsx` is props-only, and
  `viewer-core/selection-overlay.ts` expands selected tuples into points/triangles/segments. The native
  viewer keeps the selection transient, adds an orange always-on-top group, and drops it on reload.
  Selection indices never mutate the dataset; CSV extraction uses `selectionToCsv`. Its host uses the
  same slot, pointer-events, and nav clearance as the probe host.
- **Axes grid** — `viewer-core/axes-grid.ts` builds box edges, low-face grid lines, and nice tick
  labels; `projectAxisLabels` projects/dedupes them; `axes-grid-overlay.tsx` paints them. The native
  viewer keeps `LineSegments` outside the data group (so data clipping doesn't cut the axes) and updates
  labels through an isolated ref-driven overlay, never a full-widget re-render per frame.
- **Saved views** — `viewer-core/viewer-state.ts` is the versioned camera + display schema;
  `viewerStateToPatch`/`viewerStateFromSnapshot` bridge to Viewer Settings. The panel stores serialized
  states in `nukeVisualizer.viewerStates` keyed by viewer tab id; Save/Restore sit in View → View state.
  `orbit-controls.ts` exposes `getPose`/`setPose` for the camera half.
- **Resize refit** — the orbit handle records the pose + bounds of its last `fitBounds` call.
  `NativeVtkViewerWidget.resizeRenderer` (the `ResizeObserver`/`onResize` funnel) calls
  `refitFittedBounds(fitBoundsOptions())`, which re-frames those bounds at the new camera aspect only while the
  current pose still equals the fitted pose within `ORBIT_POSE_EPSILON` (relative, `orbitPosesEqual`). A gesture
  ending away from the fitted pose, `setViewDirection`/`zoomBy` (nav-bar/ViewCube snaps, linked-pane
  drives), and `setPose` (saved-view restore) all clear eligibility until the next explicit fit, so a
  resize never fights navigation or restores. Fitting uses `fitDistanceForBounds(min, max, direction, options)`
  which projects all eight bounding-box corners through the real perspective frustum with a 5% margin and optional
  normalized overlay insets; `NativeVtkViewerWidget.fitBoundsOptions()` measures the bottom toolbar overlap and
  `fitView` widens the box by grid-axis/voxel cell extents before fitting. The legacy
  `fitDistanceForRadius(radius, aspect, fov)` remains exported for compatibility.

---

## Key Files

| Purpose                    | File                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| Viewer registry            | `src/browser/output-viewer/output-viewer-registry.ts`                                           |
| Filename patterns          | `src/browser/output-viewer/output-file-patterns.ts`                                             |
| Viewer base class          | `src/browser/plugins/openmc/widgets/native-vtk-viewer-widget.tsx`                               |
| Calculator + histogram UI  | `src/browser/plugins/openmc/widgets/derived-field-panel.tsx`                                    |
| Derived-field expressions  | `src/browser/viewer-core/derived-fields.ts` (pure, vitest-covered)                              |
| Glyph layout math          | `src/browser/viewer-core/glyph-layout.ts` (pure, vitest-covered)                                |
| Volume transfer + raycast  | `src/browser/viewer-core/volume-transfer.ts`, `volume-raycast.ts`                               |
| Orthoslice math + preview  | `src/browser/viewer-core/slice-view.ts`, `viewer-settings/slice-preview.tsx`                    |
| Capped clip geometry       | `src/browser/viewer-core/capped-clip.ts` (pure, vitest-covered)                                 |
| Dataset Inspector          | `src/browser/dataset-inspector/`                                                                |
| Statistics core + panel    | `src/browser/viewer-core/statistics.ts`, `widgets/statistics-panel.tsx`                         |
| Screenshot capture + menu  | `src/browser/viewer-core/canvas-screenshot.ts`, `widgets/viewer-export-menu.tsx`                |
| Find Data query + overlay  | `viewer-core/selection-query.ts`, `selection-overlay.ts`, `widgets/find-data-dialog.tsx`        |
| Axes grid math + overlay   | `viewer-core/axes-grid.ts`, `viewer-settings/axes-grid-overlay.tsx`                             |
| Saved viewer state         | `viewer-core/viewer-state.ts`, `viewer-settings/viewer-settings-widget.tsx`                     |
| Dataset export command     | `python/plugins/base/commands/export.py`, `lib/export.py`                                       |
| Mesh-quality popover       | `widgets/viewer-quality-menu.tsx`, `base.mesh-quality`                                          |
| Tally series command       | `python/plugins/openmc/commands/tally_series.py`, `lib/tally_series.py`                         |
| Tally series widget/model  | `widgets/statepoint/tally-series-widget.tsx`, `tally-series-model.ts`                           |
| Time-series widget         | `src/browser/plugins/openmc/widgets/exodus-series/exodus-time-slider-widget.tsx`                |
| Series payload model       | `src/browser/plugins/openmc/widgets/exodus-series/exodus-series-model.ts`                       |
| Animation export           | `src/browser/plugins/openmc/widgets/exodus-series/animation-export.ts`                          |
| XDMF viewer contribution   | `src/browser/contributions/xdmf-viewer-contribution.ts`                                         |
| XDMF viewer widget         | `src/browser/output-viewer/xdmf-viewer-widget.tsx`                                              |
| XDMF converter (Python)    | `python/plugins/base/lib/xdmf.py`, `commands/xdmf.py` (`base.convert-xdmf`, `base.xdmf-series`) |
| XDMF probe command         | `python/plugins/base/lib/xdmf.py` (`probe_xdmf_field`), `commands/xdmf.py` (`base.xdmf-probe`)  |
| XDMF field probe dialog    | `src/browser/output-viewer/field-probe-dialog.tsx`, `field-probe-model.ts`                      |
| Entropy convergence        | `python/plugins/openmc/commands/statepoint.py`, `widgets/statepoint/entropy-convergence*`       |
| Depletion analysis         | `python/plugins/openmc/lib/depletion_analysis.py`, `widgets/depletion/depletion-analysis.ts`    |
| Dose-coefficient reference | `python/plugins/openmc/commands/nuclear_data.py`, `widgets/nuclear-data/dose-*`                 |
| Comparison session/range   | `viewer-core/comparison-session.ts` (pure, vitest-covered)                                      |
| Comparison pane layout     | `viewer-core/comparison-layout.ts` (pure, vitest-covered)                                       |
| Comparison command         | `contributions/visualizer-comparison-contribution.ts`                                           |
| Probe command              | `python/plugins/base/commands/probe.py`, `lib/probe.py`                                         |
| Probe dialog/model         | `widgets/probe-dialog.tsx`, `viewer-core/probe-model.ts`                                        |
| Split-drag helper          | `src/browser/plugins/openmc/widgets/drag-split.ts`                                              |
| Backend conversion service | `src/node/plugins/openmc/services/openmc-output-service.ts`                                     |
| VTK converters (Python)    | `python/plugins/openmc/lib/output_vtk.py`                                                       |
| Summary → XML (Python)     | `python/plugins/openmc/lib/geometry_parser.py`                                                  |
