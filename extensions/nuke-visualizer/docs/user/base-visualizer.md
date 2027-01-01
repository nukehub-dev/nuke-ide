# Base Visualizer — 3D Mesh & DAGMC Viewer

The Base Visualizer renders 3D geometry and scientific datasets with **native in-IDE viewers**. Files are converted to VTK by short-lived headless Python commands and rendered directly by three.js — no visualization server, no ports, no iframes.

---

## Supported File Formats

| Format              | Extension                                                | Notes                                                                     |
| ------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------- |
| VTK legacy          | `.vtk`                                                   | Structured and unstructured grids                                         |
| VTK XML             | `.vtu`, `.vtp`, `.vts`, `.vtr`, `.vti`, `.pvtu`, `.pvtp` | Parallel and serial XML formats, including image data                     |
| DAGMC               | `.h5m`                                                   | Nuclear CAD geometry; auto-converted to VTK                               |
| DAGMC multiblock    | `.vtm`                                                   | Converted volume manifest; opens in the DAGMC viewer                      |
| STEP                | `.step`, `.stp`                                          | CAD exchange format; auto-converted to VTK                                |
| BREP                | `.brep`                                                  | OpenCASCADE native; auto-converted to VTK                                 |
| Gmsh mesh           | `.msh`                                                   | Imported as-is; auto-converted to ASCII VTK                               |
| STL                 | `.stl`                                                   | Stereolithography meshes                                                  |
| PLY                 | `.ply`                                                   | Polygon file format                                                       |
| OBJ                 | `.obj`                                                   | Wavefront OBJ                                                             |
| ExodusII            | `.e`, `.exo*`                                            | Time series; opens in the time-slider viewer                              |
| XDMF field export   | `.xdmf`, `.xmf`                                          | Mesh + field data with an HDF5 companion; auto-converted to VTK           |
| VTKHDF field export | `.vtkhdf`                                                | Multi-block field export (one block per subdomain); auto-converted to VTK |
| VTX field export    | `.bp`                                                    | ADIOS2 field export directory; auto-converted to VTK                      |
| VMEC equilibrium    | `wout.nc`, `wout_case.nc`, `wout.case.nc`                | Read-only symmetric equilibrium boundary, linked sections and profiles    |

Temporal field exports additionally offer **Playback** in the field viewer
header, and every field export offers **Probe**; see
[XDMF, VTKHDF, and VTX Field Exports](#xdmf-vtkhdf-and-vtx-field-exports).

> **Priority:** `.h5m` files open with the highest priority. If a statepoint exists in the same folder, NukeIDE may offer to overlay tally results instead.
>
> **Note:** With Nuke CAD installed, `.step`, `.stp`, and `.brep` files open in the Nuke CAD viewport by default (its open handler has higher priority). Use **Open With… → Open in Nuke Visualizer** to run this viewer's CAD converter. `.msh` files still open directly in the Visualizer.

---

## Opening Files

### From the Explorer

Click any supported file in the workspace Explorer. A new **Visualizer** tab opens.

### From the Menu

1. Go to `Tools → Visualizer → Open Visualizer`.
2. Choose **Browse files** to pick a file. Expand **Supported file formats** to see the extensions you can open here.

### Multiple Files

The visualizer supports **multi-instance** tabs. Each file gets its own tab with a unique ID. Re-opening the same file activates the existing tab instead of duplicating it.

---

## Comparison Workspace

Use the comparison workspace to compare two to four cases side by side without
manually matching cameras or color scales.

1. Choose one flow:
   - `Tools → Visualizer → Compare Files...` (also in the Nuke Tools
     sidebar) browses for 2–4 VTK, DAGMC, CAD, Gmsh, STL, PLY, or OBJ files
     and opens each in its own viewer.
   - Open each case first (VTK, DAGMC, Gmsh, or tally-native), then run
     `Tools → Visualizer → Compare Open Views...` and multi-select 2–4 open
     viewers.
2. The views split into A/B/C/D panes; four panes form a 2×2 grid (A/B on top,
   C/D below). Cameras stay linked across different files (orientation only,
   so each pane keeps its own framing distance), and the color range uses the
   union of each pane's active-array data range.
3. Viewer Settings opens with a **Comparison** section for the active pane.

![Four-pane comparison workspace with A/B/C/D labels and linked cameras](images/comparison-workspace.png)

_Four viewers split into a 2×2 A/B/C/D workspace; cameras and the color range are linked while each pane keeps its own framing distance._

| Control                | What It Does                                                            |
| ---------------------- | ----------------------------------------------------------------------- |
| **Link cameras**       | Sync the orbit direction across panes; each pane keeps its own distance |
| **Shared color range** | Map every pane on the union of active-array data ranges                 |
| **Show pane labels**   | Show each pane's A/B/C/D badge                                          |
| **Leave comparison**   | Unlink this pane and restore its previous camera link and range mode    |

Shared color range unions the active arrays' data ranges; it does not change
which array each pane colors by. Choose comparable arrays (for example the same
score in two cases) or turn the shared range off for unrelated quantities.

Run `Stop Comparison` (command palette or Nuke Tools) to unlink every pane.
Panes stay open and split. Comparison is a session-only workspace state: it is
not saved with the viewer state.

---

## Interactive Controls

Once the file loads, the visualization panel shows an interactive 3D view with a control sidebar:

Right-click the 3D canvas for **Fit to View**, **Save Screenshot**, **Clip
Planes**, and the shading modes. In a DAGMC viewer with a volume selected, the
same menu adds **Hide Volume N** / **Isolate Volume N**, plus **Show All
Volumes** when any volume, material, or group is hidden.

The bottom bar also carries one-click **Viewer Settings**, **Dataset
Inspector**, and, in DAGMC viewers, **DAGMC Outline** shortcuts beside the
clip/shading/link controls.

**Viewer Settings** is a narrow sidebar panel built like the CAD outline:
every row reserves a visible label column, so **Background**, **Point size**,
**Line width**, and **Opacity** keep their full text at the default 250 px
width, and section headers are 11 px uppercase with plain-integer count
badges. Dense rows wrap their extra controls only when the panel is too
narrow. Controls appear only when they apply: **Solid Color** and the DAGMC
categorical modes hide the scalar mapping rows (Color Map, Invert/Log, Range,
Threshold, Scalar Bar) instead of showing them disabled.

![Native VTK viewer with the Viewer Settings sidebar showing display, clip, measure, and view sections](images/native-viewer.png)

_Viewer Settings keeps display controls, clipping, measurement, and saved views beside the canvas; rows appear only for the data and controls the active viewer supports._

### Appearance

| Control        | What It Does                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Opacity**    | Slider from 0 (invisible) to 1 (fully opaque)                                                                                                                        |
| **Shading**    | Shaded / Shaded + Edges / Feature Edges / Wireframe / Points / X-Ray                                                                                                 |
| **Color By**   | Choose a data array (e.g., temperature, flux) or "Solid Color"                                                                                                       |
| **Component**  | For multi-component arrays: Magnitude or a single component (X / Y / Z)                                                                                              |
| **Color Map**  | Full ParaView preset list (34 maps — Viridis, Cool to Warm, Jet, RdBu, …)                                                                                            |
| **Invert/Log** | Reverse the colormap, or map values log-scaled; a zero or tiny-negative minimum uses a positive floor                                                                |
| **Range**      | Auto (data range) or a custom min/max the colormap clamps to                                                                                                         |
| **Threshold**  | Hide cells whose active-array value falls outside a min/max window (row appears beside Range)                                                                        |
| **Scalar Bar** | Toggle the floating color-legend card (array name, gradient, min/max) on/off; when on, **Title** overrides the array name and **Vertical labels** stacks the min/max |
| **Warp**       | Displace the mesh along a 3-component vector array (FEM deformation; row appears only when such an array exists)                                                     |
| **Colors**     | Solid-color and background pickers                                                                                                                                   |
| **Sizes**      | Point size and line width sliders (line width is driver-dependent); points render as round soft sprites                                                              |

**Feature Edges** keeps the shaded surface and draws only creases whose
dihedral angle exceeds 30°, so smooth tessellations stay clean while sharp
corners remain readable. **Shaded + Edges** still draws every triangle edge.
DAGMC viewers use their single surface-edge overlay for both edge modes.

### Warp (FEM Deformation)

Meshes from FEM exports carry a nodal displacement array (typically `DISP`).
The **Warp** row in Viewer Settings (visible only when the file has a
3-component point array) deforms the mesh client-side so small strains become
visible, with mesh normals recomputed so lighting stays correct:

| Control          | What It Does                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Warp switch**  | Turn the deformation on/off                                                                                                                                                 |
| **Vector array** | Which 3-component point array displaces the mesh                                                                                                                            |
| **Scale mode**   | `True scale (x1)` for real displacement, `Auto (10% of size)` to magnify the largest displacement to a tenth of the model size, or `Capped exaggeration` for a custom value |
| **Exaggeration** | Slider + numeric input for the custom value (editing either switches to Capped); the reset button restores the auto scale                                                   |

Warp applies instantly with no reload: fit, clip planes, and the measure tool
follow the deformed mesh, and the status line reports the applied factor
(e.g. `warped x23.5`). Voxel-block grids keep their layout (their positions
are cell centers, not displaceable nodes).

### Threshold (Hide Cells)

The **Threshold** row in Viewer Settings (beside Range, visible whenever a
data array is the active color-by) hides cells whose active-array value
falls outside a min/max window — flux below a cutoff, for example. The
window follows the Range dual-control pattern: an enable switch, numeric
min/max inputs with per-side data resets, a full-range reset, and a
dual-thumb slider over the data range.

Threshold tests the active color-by array, including transient derived
fields, and combines with warp (warp displaces first, then cells hide).
Switching the color-by array clears a custom window back to the new data
range (so a stale window cannot blank the scene) while the switch stays
on. The status line reports the coverage (e.g. `threshold 8,412 of 10,000
shown`); non-finite values stay visible, matching the NaN-color rule. The
smooth raycast volume and the grid cell-center cloud ignore the window.

### Clipping

| Control         | What It Does                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| **Enable Clip** | Turn the clipping planes on/off                                                      |
| **Clip Axis**   | X / Y / Z tabs, each remembering its own setting                                     |
| **Position**    | Slider moving the plane through the volume                                           |
| **Unflip**      | Swap which side of the plane is visible                                              |
| **Cap cut**     | Fill the clipped cross-section of a closed triangle mesh so the cut reads as a solid |

Caps are built per enabled plane from closed surface meshes (DAGMC volumes,
VTK/STL/FEM surfaces). Open shells and point/line data stay hollow. Cap
color follows the solid or categorical block color and the current opacity.

### Volume

Axis-aligned 3D grids (`.vti`, `.vtr`, tally meshes, weight-window grids)
gain a **Volume** section in Viewer Settings:

| Control           | What It Does                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| **Volume**        | Show or hide the volume (boxes or smooth raycast)                                                      |
| **Smooth**        | Trilinear raycast volume instead of per-cell voxel boxes (WebGL2)                                      |
| **Blend**         | `MIP` keeps the hottest sample per ray; `Composite` accumulates front-to-back alpha                    |
| **Shade**         | Gradient headlight shading inside the volume                                                           |
| **Crop**          | Absolute min/max window per axis for the smooth raycast (defaults are the full grid extent)            |
| **Opacity curve** | Piecewise-linear alpha over display intensity; add/remove points, Reset returns to the linear ramp     |
| **Isosurfaces**   | Translucent shells at up to eight field values (Add/Remove shells; enabling seeds the range quartiles) |

The opacity curve is the volume transfer function: the x position is display
intensity after the active colormap range/log mapping, and the alpha is the
sample opacity. Behind the curve, a display-intensity histogram shows how
many sampled volume values fall in each intensity bin (large grids are
stride-sampled), so you can place opacity points where the data actually
is. The **Crop** window limits the smooth raycast to an axis-aligned box:
samples outside it never render, and the window intersects the Clip
section's planes. Crop values clamp to each dataset's grid extent, and the
controls are disabled while the voxel-box representation is showing. MIP
remains the default so existing tally views look unchanged.

The **Isosurfaces** subsection draws translucent shells where the active
field crosses each listed value, colored through the active colormap. On
grids it appears beside the smooth raycast rows (the two can show together)
whenever Color by is a point or cell array: point fields march between grid
points directly, while cell fields are first smoothed to the grid corners
by averaging neighbouring cells, so cell-data shells are approximate at
cell scale. Tetrahedral datasets show the same subsection over their point
field. All shells share one triangle budget; when it is reached the panel
reports the count and later shells are cut short. Turning the switch off
(or emptying the list) hides the shells. On grids the shells march inside
the opaque voxel volume, so with **Smooth** off they stay hidden behind the
boxes: the panel then notes "Shells march inside the opaque volume — turn on
Smooth or use Clip to reveal them." (Tetrahedral shells need no such note.)

### Slice

For cell-centered grids the Viewer Settings sidebar also shows **Slice**:
X/Y/Z orthoslices, a position slider, a Smooth switch (linear blend between
two cell layers), and a live 2D preview painted with the active colormap.
The preview is a data inspection aid; the 3D camera never moves.

### Slice planes

The native viewer also draws cross-sections **in the 3D view** as textured
planes, for any dataset with sliceable geometry (grids, polydata, meshes):

| Control          | What It Does                                                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Slice planes** | Show or hide the planes                                                                                                                                   |
| **Preset**       | `Parallel` (planes along one axis) or `Ortho` (one plane per axis, X/Y/Z)                                                                                 |
| **Axis**         | X / Y / Z plane normal (Parallel only)                                                                                                                    |
| **Position**     | Absolute coordinate along the axis; in Ortho the shared value clamps into each axis extent (planes ignore clipping; clipping still hides the 3D geometry) |
| **Resolution**   | Slice grid resolution across the plane (128–512)                                                                                                          |
| **Sampling**     | Nearest or linear interpolation (grids only; triangle data is always nearest)                                                                             |
| **Planes**       | 1, 3, or 5 evenly spaced parallel planes across the axis extent (Parallel only; Ortho is always 3)                                                        |
| **Opacity**      | Plane opacity                                                                                                                                             |

Planes are colored by the active color-by field with the same colormap, range,
and log/invert state as the 3D geometry. A plane outside the data (or with no
intersection) simply does not appear, and the section reports
"No slice data at this position." Flat surfaces slice to a line along the
intersection. In temporal field-series playback (Run fields), slice planes
follow the displayed step: changing step, field, or regions rebuilds the
planes from that frame, so a plane never shows a previous frame's data.

You can also drag a plane directly in the 3D view: press on a plane (or its
outline) and slide — the cursor shows a grab hand over planes and grabbing
while dragging — and the plane follows along its own axis (each Ortho plane
drags along its own axis; parallel planes keep their spacing). Releasing
commits the new position in Viewer Settings and the Slice View pane;
pressing **Escape** mid-drag cancels back to the position where the drag
started. Dragging never zooms or orbits the camera, and a press that starts
on a plane does not probe or measure the data behind it.

**Slice View pane.** Open **Slice View** from the View menu or the command
palette (`Visualizer: Open Slice View`) to see the current slice planes as
2D heatmaps in a dockable sidebar panel. In Parallel mode the pane shows
the single current plane; in Ortho mode it stacks the three planes
(**YZ**, **XZ**, **XY**) at the shared position clamped into each axis
extent, with the in-plane axis ranges under each heatmap. The pane follows
the active viewer tab and updates live with the Slice planes controls;
it is read-only — it never moves the 3D camera or changes settings, so
drag the planes in the 3D view or use Viewer Settings → Slice planes to
move them. With no viewer
open, no sliceable data, or slice planes disabled, the pane shows a muted
hint instead of a heatmap.

### Find Data

The magnifier button on the native VTK/tally viewer bottom bar opens
**Find Data**. Pick a point or cell array, then query it with the small
closed grammar:

- `value >= 1.5`, `value < 0`, `value == 10`, `value != 0`
- `value in [min, max]` (inclusive)
- `id == 42` (explicit ids or the 0-based tuple index)
- `name contains fuel` (case-insensitive, when the dataset carries names)
- combine predicates with `and` (no OR/nesting)

**Select** highlights the matching tuples in orange on the canvas; **Clear**
drops the highlight; **Extract CSV** downloads index/value rows for the
selection. Non-finite values never match. The highlight is view-only and is
cleared when the dataset reloads. Find Data shares the upper-right overlay
slot with Probe, so opening one closes the other; opening the bottom-bar Clip
or Shading card closes both as well.

### Probe

The pulse button on the native viewer bottom bar opens **Probe** as a floating card in the canvas's
upper-right. The card scrolls internally and keeps its point history and line chart clear of the
bottom navigation bar. It shares that overlay slot with Find Data, so opening Probe closes an open
Find Data card:

- **Point** tab: click **Pick points**, then click the canvas. Each sample
  records X/Y/Z, the active array, and its value; **Clear** resets the list and
  **Export CSV** downloads it. Solid Color still records coordinates, with an
  empty value. Every picked point leaves a world-anchored marker on the
  canvas; the newest marker is larger and accented, older samples stay muted,
  and all markers clear with **Clear** or a dataset reload.
- **Line** tab: choose a point/cell array, two endpoints (`x, y, z`), and a
  sample count, then **Run profile**. The headless `base.probe` command samples
  the line and returns a distance-vs-value chart, table, and CSV export. Point
  arrays interpolate between vertices; cell arrays use the containing cell.
  Line profiles need a file-backed viewer — converted tally tabs keep their
  existing tally line probe.

Probe state is view-only and cleared when the dataset reloads. `vtk` must be
installed in the active Python environment for line profiles; point probing is
client-side. For full-resolution values across **every exported time** on a
field file, use the header **Field probe** described under
[Field probes](#field-probes) instead; the bottom-bar Probe samples the
currently displayed dataset.

### Mesh quality

The checklist button on the native viewer bottom bar opens **Mesh quality**.
Pick `Aspect ratio`, `Area`, `Min angle`, or `Volume`; the viewer runs the
headless `base.mesh-quality` command, writes `mesh_quality_<metric>` as a cell
array, and opens the result in a new viewer tab ready for Color by. This needs
`vtk` in the active Python environment and a surface/tetrahedral mesh. Existing
quality files are never overwritten: a new `<file>.quality-2.<ext>` (and so on)
name is chosen when `<file>.quality.<ext>` already exists.

### Axes grid

Viewer Settings → **View → Grid** draws a bounding-box axes grid with nice
tick labels for the active dataset. Labels follow the camera and drop out
when they overlap or leave the viewport. The grid is view-only and is not
saved into the dataset.

### Saved views

Viewer Settings → **View → View state** has **Save** and **Restore**. Save
captures the camera, color mapping, shading, opacity, clip/threshold/warp,
volume, slice, slice planes, legend, and grid settings for that viewer tab;
Restore applies them again after a reload. Entries live in the
`nukeVisualizer.viewerStates` preference, keyed by the viewer tab. Saved
views written before slice planes were captured restore with slice planes
off and the Parallel preset. A non-full volume **Crop** window is saved
with the view and reapplies on restore (clamped to the dataset's grid
extent); views saved before crop persistence — and views whose crop covers
the whole grid — restore with the full extent.

### Camera

Drag to orbit, use the wheel to zoom, and right-drag to pan. The labeled **ViewCube** snaps to a standard
orientation when you click a face or knob, and the bottom bar offers **ISO**, **T**, **F**, **R**, **Fit view**, and
zoom. Viewer Settings → **View** adds explicit X/Y/Z axis snaps. On narrow editor panels the bottom-bar
buttons wrap into a second row instead of running off the left edge. **Fit view** projects the full bounding
box into the visible canvas with a small margin and clears the bottom toolbar, including volume and voxel
extents. Resizing the canvas (for example, opening Viewer Settings) automatically re-fits the dataset — but
only while the camera still sits at the last fit: once you orbit, zoom, pan, snap, or restore a saved view,
resizing leaves your camera exactly where you put it until you fit again.

### Background

- Choose a solid background color (default dark blue-gray for dark theme, light for light theme).
- The IDE theme is automatically propagated to the visualizer.

---

## Screenshots

The bottom bar has a one-click **Screenshot** button (PNG at the current
viewport) and an **Export** menu for the rest:

- **Format:** PNG, JPEG, or WebP
- **Scale:** 1×, 2×, or 4× the viewport resolution
- **Transparent Background:** PNG/WebP only (JPEG has no alpha)
- **Copy:** copy the image to the clipboard where the browser shell supports
  `ClipboardItem`; otherwise a warning suggests downloading instead

Files download with the dataset name and a timestamp, e.g.
`fuel_pin.vtk-20261028-120000.png`. The format list is closed: PNG, JPEG, and
WebP only — there is no SVG or PDF screenshot export.

The same export menu rides the temporal series viewers: the **Run fields**
playback bottom bar and the Exodus time-series header. Series filenames also
carry the current step — `<dataset>-<written time>-<timestamp>.<ext>` for run
fields and `<dataset>-step-<n>-<timestamp>.<ext>` for the time-series viewer.

The native viewer's bottom-bar menu also has a **Dataset** section with **CSV**
and **VTK** buttons when the loaded representation is a file-backed dataset
with dataset export available. They run the headless `base.export` command in a
private staging location and download the result, so existing files beside the
dataset are never overwritten or removed. This needs `vtk` in the active Python
environment; a missing dependency shows an error instead of a partial file. The
export trigger is labelled **Export screenshot or dataset** when Dataset actions
are present and **Export screenshot options** on image-only viewers such as the
symmetric VMEC equilibrium viewer. Run fields playback keeps that native bottom
bar, Dataset section included; the time-series viewer's header menu offers the
screenshot export only.

---

## OpenFOAM boundary preview

Use **Open boundary preview** from the [OpenFOAM Case editor](../../../openfoam-studio/docs/user/getting-started.md#assign-a-boundary-from-the-3d-preview). Click a surface or use **Pick boundary** to highlight its patch. **Isolate boundary** shows a selected patch by itself. Patch roles are edited in OpenFOAM Studio.

## OpenFOAM run playback

From an attempt in [OpenFOAM Studio Results](../../../openfoam-studio/docs/user/getting-started.md#play-saved-fields-in-nuke-visualizer), choose **Open run in Visualizer**. Use **Run field** and the region checkboxes to select the quantity and meshes. The timeline shows the exact written times and units. **Play** steps through those writes. The canvas badge identifies the displayed time and regions, including the previous frame while a new selection is loading or unavailable.

Use **Fixed color range** to keep the current scale as you play. The native camera and clipping controls stay in place while the frames change. **Viewer Settings** lets you choose a vector component or edit the fixed scale.

For two attempts, choose **Compare with saved attempt** in OpenFOAM Studio. The panes can show the same written time or independent times. **Match written time** jumps to the other pane's write when available. The color range is shared when both displayed fields have the same physical quantity and vector component. Use **Viewer Settings → Comparison** to control linking. In OpenFOAM Results, **Save comparison view** keeps both selections and their camera, clip, and color settings. Use **Reopen saved comparison** there to restore the panes.

**Show difference** renders current minus reference when both panes share the same unambiguous write, visible regions, field, and verified cell order. For vectors, change **Magnitude** to the same **X**, **Y**, or **Z** in each pane's header. The zero-centered scale uses the saved cell values at solver precision. **Hide difference** restores the original field view.

## Exodus Time Series

Opening a `.e` / `.exo*` file loads its steps into the **time-slider
viewer**: first/prev/slider/next/last stepping (the end buttons disable at
the series limits), a **Fit view** action that frames the current step, a
labeled, clickable **ViewCube**, and a faint XZ grid for scale and
orientation, plus an instant per-step array switch (no reload), with the same
Color by / Map / legend / background controls as the other viewers and the
step in the Viewer Settings Playback section. Extraction needs `netCDF4` (or
`meshio` for the single-step fallback) in the Python environment. XDMF,
VTKHDF, and VTX field exports use the same viewer through **Playback** in the
field viewer header; see below. The header's export (camera) button opens the
shared screenshot menu for the current step (see [Screenshots](#screenshots));
the record button beside it is the animation export below.

### Animation Export

The header **Export** button records the loaded steps to a `.webm` file
through the browser-built-in `MediaRecorder` (VP9 preferred — no encoder
to install). Each step paints at the slider's decimated resolution with
the current color-by state and stays on screen half a second while a
header progress row with **Cancel** tracks the capture; the file
downloads when the last step is recorded and the slider returns to its
starting step.

- The export is WYSIWYG: colors use the current global range and
  per-step re-ranging is off, so brightness may flicker between steps.
- Completion and cancellation leave one dismissible status row in the
  viewer instead of a duplicate notification; failures also raise an
  error notification.
- Shells without `MediaRecorder` (headless builds) cannot record — the
  export reports a clear error instead of silently doing nothing.

---

## CAD Specifics (STEP / BREP)

> Nuke CAD owns the default open for `.step`, `.stp`, and `.brep` when it is installed. The conversion below runs when the same file is opened in Nuke Visualizer via **Open With… → Open in Nuke Visualizer**.

### Auto-Conversion

When a `.step`, `.stp`, or `.brep` file opens in Nuke Visualizer:

1. The backend detects the format.
2. It runs `python server.py base.convert-step` (using **gmsh** + OpenCASCADE) to mesh the geometry into VTK.
3. The VTK file is parsed and rendered natively in the IDE.

> Conversion time depends on model complexity and mesh density. A loading spinner is shown while gmsh generates the surface mesh. The result is cached, so re-opening the same file is instant.

### Requirements

CAD conversion requires **gmsh** in your Python environment:

```bash
pip install gmsh
# or
conda install -c conda-forge gmsh
```

---

## Gmsh Mesh Specifics

Opening a `.msh` file imports the existing Gmsh mesh and writes a legacy
ASCII VTK file for the native viewer. The mesh is never regenerated or
re-meshed, and the converted file is cached so reopening the same file is
instant. Volumetric meshes render their outer boundary surface, with shared
interior faces omitted. This requires **gmsh** in the active Python
environment:

```bash
pip install gmsh
# or
conda install -c conda-forge gmsh
```

---

## XDMF, VTKHDF, and VTX Field Exports

Opening a `.xdmf`, `.xmf`, `.vtkhdf`, or `.bp` file opens the native VTK viewer
after a headless conversion (`base.convert-xdmf`, cached). Species scalars keep
their field names, so **Color by → Point: `\<species\>`** colors by
concentration directly; the viewer selects the first point (or cell) array and
opens the **Viewer Settings** sidebar on load. The sidebar shows a loading state
while the field is prepared and switches to the display controls once the
dataset lands. Temporal files render the latest step in this full-resolution
viewer (the viewer shows that step’s values, with the step times reported in
the conversion log). When the file carries more than one exported time, the
field viewer header also shows **Playback** (**Time series**): it
opens the shared time-series viewer with every step sorted by simulation
time, the same first/prev/slider/next/last controls, a **Play/Pause** button with
0.5×–4× speed, species color-by, and WebM animation export as the Exodus viewer. Playback uses the decimated series
payload (at most 5,000 nodes per step by default, so a large series stays responsive), so keep the native latest-step viewer open for clip/slice work and
full-resolution values. Volume exports with tetrahedral cells add a translucent
boundary shell behind the playback points, so the 3D shape stays readable while
the interior nodes carry the colors; the shell keeps a fixed translucent
opacity, while **Viewer Settings → Opacity** thins or strengthens the point cloud only, and **Log** spreads a field
whose range contains zeros or tiny numerical negatives. In the full-resolution
viewer, volume-derived surfaces open in **Shading → Points**, which shows every
source node (not just the extracted boundary) and is the way to inspect the
interior of a FEM volume whose exterior facets sit on a zero boundary
condition; switch to **Shaded** to see the extracted surface itself. Clipping a
tetrahedral volume (**Clip → X/Y/Z**) fills the cut with a colored cross-section
heatmap instead of a solid cap, so the interior field reads as a continuous slice.
Past 100,000 tetrahedra the live cross-section is skipped and the cut stays
hollow, with a status note saying why. Static files never show the
action; if the series probe fails, the native viewer stays open and the header
names the reason.

### Field probes

The field viewer header shows **Field probe** whenever a dataset is open. It
samples the **full-resolution** point arrays (not the decimated playback
series) and keeps those values across every exported time. This is separate
from the bottom-bar **Probe**, which samples the currently displayed dataset
interactively:

- **Point** enters X/Y/Z; **Line** enters start and end as `x, y, z` plus a
  sample count (2–256, default 20). Pick one array or **All point arrays**.
- Each point resolves to its nearest mesh node once and keeps that node for
  every step, so a line is a grid of nearest-node samples, not an interpolated
  profile. The results table lists one row per point and one column per
  exported time; long series switch to a step selector, and the tabs above the
  table switch arrays when more than one was probed.
- **Export CSV** writes `probe_<file>.csv` with point coordinates, time,
  array, and value; **Clear** drops the result and **Cancel** closes the
  dialog. Probe errors stay inside the dialog and never replace the 3D view.
- Cell-centered arrays are skipped with a note (this probe samples nodes),
  multi-component arrays probe their first component, and VTX (`*.bp`) files
  report their single latest step instead of inventing times.

![Field probe dialog sampling a temporal XDMF node with values across the exported times](images/field-probe.png)

Probing needs the same **meshio** or **h5py** (XDMF/VTKHDF) or ADIOS2-capable
**vtk** (VTX) environment as the conversion below.

VTKHDF multi-block files merge their subdomains into one grid. DOLFINx- and
FESTIM-written multi-grid XDMF files (a geometry grid plus a temporal
collection) are read through the manual fallback instead of being rejected by
meshio. This path needs **meshio** or **h5py** (XDMF/VTKHDF) or an
ADIOS2-capable **vtk** (VTX), plus **vtk** for the VTK write, in the active
Python environment:

```bash
conda install -c conda-forge meshio h5py vtk
# VTX (.bp) files additionally need a VTK build with the ADIOS2 VTX reader.
```

Checkpoint files (`.bp`/`.h5` restart inputs) are not visualization formats:
`.h5` checkpoints are refused by the converter with the restart-input
explanation, and VTX checkpoints share the `.bp` suffix — use them through the
checkpoint restart path, not the viewer.

---

## DAGMC Specifics

### Auto-Conversion

When you open a `.h5m` file:

1. The viewer tab opens immediately with a loading overlay.
2. The backend converts the file (`base.convert-dagmc-multiblock`, cached) while the spinner shows.
3. The multiblock volumes load into the tab; conversion failure shows the
   error panel in the same tab with a jump to the generic viewer.

> Conversion may take a few seconds for large models. Re-opening the same file is instant (cached conversion, live tab reused).

This path needs **pydagmc** and the **moab** package (which provides `pymoab`), plus `vtk`, in the active Python environment. The health check's install action sets both up.

### Volume Visibility

Select a volume in the canvas or the DAGMC Outline, then hide, isolate, or frame it. The viewer still loads the full
multiblock model; visibility changes never re-run the conversion. See **DAGMC Outline Sidebar** below.

### NukeAI Actions

DAGMC viewers keep **Capture View**, **Diagnose Statepoint**, and **Ask About
Context** in the right-click canvas menu. The DAGMC Editor header also exposes
the same rows in a compact **NukeAI actions** menu; **Diagnose Statepoint**
appears after a statepoint is loaded. The same rows remain in the NukeAI
sidebar. Rows stay enabled: if no DAGMC viewer or statepoint is available, the
command's existing preflight warning explains what to open first and no chat
starts.

For a reviewed sequence of color-by, camera, clip, probe, compare, or capture
steps, see [AI Context and View Recipes](ai-and-recipes.md).

### Color by Material, Volume, and Group

Converted `.h5m` files carry per-volume material names and group membership
from `dagmc.info`, so **Viewer Settings → Color by** also offers **Material**,
**Volume**, and **Group**:

- **Material** paints every volume with one deterministic color per material
  name (case and surrounding whitespace are ignored — `Fuel` and `fuel`
  match; the Graveyard termination material is muted grey). Volumes without a
  material fall back to the solid color.
- **Volume** paints every volume with its own deterministic color (keyed by
  volume id), so neighboring volumes stay visually distinct.
- **Group** paints each volume with the color of its primary group — the
  first group (in model order) containing the volume. Volumes in no group
  fall back to the solid color.

These modes have no scalar mapping, so the colormap, component, range,
threshold, and color legend rows are hidden (not shown disabled) and the
panel shows a muted `Color by material`, `Color by volume`, or `Color by
group` note. Unlike Material mode, Volume and Group are structural: graveyard
volumes keep their normal category color (the Graveyard switch still hides
them). The same colors appear as swatches on the DAGMC Outline material and
group rows; picking a data array in Color by switches back to scalar mapping
instantly. **Solid Color** follows the same rule: only the Color by row and
the solid-color picker remain among the mapping controls.

### DAGMC Outline Sidebar

The **DAGMC Outline** sidebar opens automatically with every DAGMC viewer
tab. Reopen it from the Nuke Tools sidebar (`Visualizer → DAGMC Outline`) or
the command palette (**Visualizer: Open DAGMC Outline**); it stays bound to
the active DAGMC viewer tab. Like the CAD panels it has an icon + subtitle header
(the bound viewer tab) and collapsible count-badge sections with 11 px
uppercase headers and 24 px rows:

- **Volumes** — one row per `Volume_<id>` block: per-row icon plus a live
  status dot (green visible, muted hidden), the checkbox toggles
  visibility, clicking the row highlights the volume in the 3D canvas
  (click again to clear); picking a volume in the canvas selects its row.
  Hidden rows dim with an eye-closed marker. Hovering a row reveals an eye
  button isolating that volume (hide the rest). The material rides as a
  muted suffix — never repeated in the name.
- **Materials / Groups** — one row per name with the same icon, status
  dot, checkbox, and hover isolate button; unchecking hides every member
  volume. Material and group rows carry a small swatch matching the canvas
  color used by **Color by → Material** / **Group**. These sections need the
  `dagmc.info` model metadata (present for converted `.h5m` files); without
  it an info banner says so instead of bare text.
- **Graveyard** — show or hide the graveyard termination volumes (hidden
  by default; conversion keeps the block so the toggle takes effect on
  either setting). Isolating a graveyard row with the hover eye also turns
  this switch on, so the canvas shows the graveyard instead of going blank
  (`Show all` still keeps it off).
- **Show all / Hide all** — restore every volume or hide all loaded volumes
  in one click. Hide all disables once the canvas is empty.
- **Selected-volume strip** — selecting a volume (row click or canvas pick)
  adds Frame, Hide/Show, Isolate, and Clear actions directly under the
  filter. Double-clicking a visible volume row also frames it.
- **Filter** — search box matching volume id, material, or group (for 20+-volume models). Sections force-expand while filtering
  so matches never hide inside a collapsed group; the section badge shows
  `matched/total`, and clearing the filter restores your collapse state.

Display settings (color-by, shading, clip) stay in the **Viewer Settings** sidebar; the viewer itself keeps an `N of M volumes` status line.

---

## Symmetric VMEC Equilibria

Opening a file whose basename matches `wout*.nc` (`wout.nc`, `wout_case.nc`, `wout.case.nc`, case-insensitive;
ordinary `.nc` files keep their existing handlers) opens a read-only equilibrium viewer without installing or
running a solver. It needs **netCDF4**, **NumPy** and **VTK** in the active Python environment
(`conda install -c conda-forge netcdf4 numpy vtk`); no SciPy, VMEC++ or OpenMC package is required. The source
file is never modified and no sidecars are created beside it.

- **3D boundary** — A teal surface shows the plasma boundary. The gold ring and angle badge mark the physical cut.
  The solid color is a display setting. The header lists the source, field periods and radial level count.
  A diagnostic warning appears if the VMEC status is unknown or nonzero, or the stored residual exceeds the reported tolerance.
  The screenshot action captures the 3D canvas only.
- **Toroidal angle φ** — Use the slider below the viewport, type degrees and press Enter, or choose one of five
  shortcuts spaced a quarter period apart. Arrow keys step between samples. Home and End on the slider jump to
  the endpoints. Escape cancels an edit. Values snap to the nearest of 72 steps from 0° through `360° / nfp`.
  The last step repeats the first R–Z shape at the physical end of the period. The camera stays in place.
- **Spatial section sweep** — **Play section** / **Pause**, speed (`0.5×`, `1×`, `2×`) and **Loop** sit beside the
  angle control. The default is paused, one pass at `1×`, taking 6 seconds for the 72-step period. Playback moves
  the angle and boundary marker through the loaded samples using the existing geometry without any new conversion
  or field request; it is a spatial section sweep, not time evolution. Manual slider, number entry or keyboard
  stepping pauses first. The loop mode holds the endpoint for one step before returning to 0°, and playback pauses
  automatically on hidden/inactive editors, focus loss, reload, context loss, environment change, screenshot/figure
  export and reduced-motion preference changes. With reduced motion enabled, manual stepping works and only an
  explicit **Play section** starts the sweep. Live status announcements report state changes rather than every
  intermediate step.
- **Interior magnetic field surface** — **Field surface** defaults to **Boundary** and lists the validated
  interior surfaces (`s = … · row …`). Choosing an interior surface explicitly loads bounded field magnitudes
  once for the current source/editor and replaces the opaque boundary display with that interior surface colored
  by a fixed perceptually uniform Viridis scale over the file's full interior range. The side-panel cut identifies
  the selected surface and displays the range in tesla, interpolation (`linear half-grid`) and unit, with an
  explicit note when the field is constant. Field values are evaluated from stored symmetric `bmnc` Fourier
  coefficients at 72 angles × 120 poloidal samples with linear half-grid radial interpolation; no axis or
  boundary extrapolation is performed and no outer boundary vertices receive interior samples. Unsupported,
  missing or malformed field data leaves the boundary geometry usable with an inline error; selecting
  **Boundary** restores the original geometry, camera, materials and actions. The field cache lives only in the
  editor for the current source and is discarded on reload, environment change or disposal.
- **R–Z cross-section** — Click a curve or select a level button to highlight a flux surface. The dot marks
  poloidal angle θ = 0° on that curve. Read R and Z in metres below the buttons or expand **Section coordinates**
  for all levels at 0°, 90°, 180° and 270°. Both axes use the same fixed scale across cuts.
  The reader chooses the nearest non-axis rows to normalized toroidal flux `s` = 0.0625, 0.25, 0.5625 and 1,
  preferring the lower row on ties and combining duplicates. The outermost level is the boundary.
- **Radial profiles** — Selecting a level also marks the corresponding stored row on the rotational transform
  (`iotaf`, dimensionless) and pressure (`presf`, Pa) charts. Each chart shows the value at that level and
  uses its own vertical scale. Expand its values to inspect the full grid. Missing or malformed profiles show
  as unavailable. Only full-grid values are used.
- **Export equilibrium figure** — The equilibrium image menu and context menu add **Export equilibrium figure**.
  It pauses playback and captures a solid-background PNG 2400 px wide. Height ranges from 1600 to 6000 px to
  accommodate the larger cross-section, profiles and wrapped attribution. The figure includes the 3D panel, an
  equal-scale R–Z cut, level styles, selected `s`, actual section angle, `nfp`, source basename, SI units,
  diagnostic warnings, missing-profile reasons and—when active—the selected field surface, interpolation, fixed
  range and tesla unit. The figure is frozen from the last painted step and rejected if the source, step, level,
  camera, clipping, theme, profiles or active field change during capture; temporary renderer changes are restored
  in all outcomes. **Screenshot** still captures only the 3D viewport.
- **Available actions:** The equilibrium viewer keeps image capture, **Export equilibrium figure**, **Reload** from
  the original NetCDF, view navigation/zoom/**Fit view**, clip/shading controls and Viewer Settings. Dataset
  CSV/VTK export, Mesh quality, Find Data, Probe and Dataset Inspector are omitted because the displayed surface is
  a derived display-only surface with no source point/cell arrays. The export button is labelled
  **Export screenshot options**.
- **Limits:** symmetric equilibria only (`lasym__logical__` false); fixed 72 angles per field period and 120
  poloidal samples; accepted geometry modes require finite integer `m`, `n` with `n` divisible by `nfp`,
  `|m| < 60` and `|n/nfp| < 36`; `3 <= ns <= 4096`, `1 <= nfp <= 12`, at most 4096 modes and 2,000,000
  coefficients per geometry array, source ≤128 MiB, snapshot JSON ≤4 MiB and derivative VTP ≤32 MiB. Field
  evaluation additionally requires a uniform normalized flux grid, exact zero axis padding, unique sorted
  `(m, n)` Nyquist mode tables satisfying the sampling Nyquist limits, and a converter-matching geometry
  basename; it returns at most 72 × 120 × 3 magnitudes (≤1 MiB JSON). Unsupported files, missing packages,
  malformed data or high-order modes fail inside the tab with guidance and **Retry**; no partial geometry or stale
  chart is shown. The derivative VTP is an atomically written, content-keyed private cache artifact and is never
  used as the tab identity or reopened as the source. The viewed values are computed equilibrium diagnostics;
  no solver is run and no experimental or time-dependent field claim is made.

![Equilibrium viewer showing a three-period symmetric VMEC boundary, Field surface selector, spatial section sweep controls, equal-axis R–Z contours and rotational transform and pressure profiles](images/wout-viewer.png)

_The ring marks the 30° cut. At level 3 (s = 0.5), the fixture has rotational transform 0.75 and pressure 50,000 Pa. The side panel keeps the Field surface selector and the paused spatial section sweep beside the angle control._

![Narrow equilibrium viewer layout with stacked playback controls, field surface selector and full 3D viewport](images/wout-viewer-narrow.png)

_Narrow editors reserve space for the 3D view above the angle controls. Scroll down to inspect the field legend, profiles and tables. The viewport description identifies the boundary or the selected interior surface._

![Unsupported asymmetric VMEC file with an in-tab error and Retry button](images/wout-viewer-error.png)

_Unsupported files fail inside the tab with actionable guidance and **Retry**; no stale geometry or chart is shown._

Solver runs, time-dependent evolution, camera path authoring and console integration are outside this viewer's
scope. **Screenshot** captures the 3D viewport only; the controls and charts remain live in the pane.

## Headless Analysis Commands (advanced)

The base backend also exposes analysis commands for scripts and automation:

```bash
python server.py base.describe --file model.vtk --array cell:flux
python server.py base.integrate --file model.vtk --array cell:flux --volume
python server.py base.mesh-quality --file model.vtk --output quality.vtu --metric aspect
python server.py base.export --file model.vtk --format csv --output model.csv
python server.py base.probe --file model.vti --array cell:flux --path "0.5,0.5,0.5;3.5,0.5,0.5" --samples 100
python server.py base.convert-gmsh --file mesh.msh
python server.py base.convert-xdmf --file fields.xdmf
python server.py base.xdmf-series --file fields.xdmf --max-steps 50 --max-points 5000
python server.py base.xdmf-probe --file fields.xdmf --points "[[0.5,0.5,0.5],[1,0,0]]" --arrays H,T
python server.py base.wout --file wout.nc
python server.py base.wout-field --file wout.nc --artifact-basename wout_<64-hex>.vtp
```

- `base.describe` returns min/Q1/median/Q3/max/mean/std/count for one point or
  cell array.
- `base.integrate` returns the integral and mean of a scalar array over cell
  volumes or surface areas (use `--surface` for area integration).
- `base.mesh-quality` writes the same dataset with a quality cell array
  (`area`, `min-angle`, `aspect`, or `volume`) for color-by in the viewer and
  refuses to overwrite an existing output path.
- `base.export` writes CSV (one row per point/cell tuple), VTK, or glTF; use
  `--array cell:flux` to export one array and `--block N` to restrict a
  block/volume. It refuses an existing output path; `--stage` writes to a fresh
  private temporary directory instead and returns its path and staging
  directory. glTF is available only when the installed VTK provides the writer.
- `base.probe` samples one array at `--points "x,y,z;…"` or along a `--path`
  polyline (`--samples N`); it returns values plus a `dataRange`.
- `base.convert-gmsh` imports an existing Gmsh `.msh` mesh and writes ASCII
  VTK without remeshing; the result path and node/element counts are JSON.
- `base.convert-xdmf` converts an XDMF/VTKHDF/VTX field export to legacy
  ASCII VTK (latest step); the result path, format, blocks, species scalars,
  and step times are JSON.
- `base.xdmf-series` extracts the same field export as a time series (all
  steps by default, sorted by simulation time); `--max-steps` and
  `--max-points` bound the payload. The JSON matches the Exodus series shape
  the time-slider viewer consumes.
- `base.xdmf-probe` samples full-resolution point-data arrays at `--points`
  (a JSON array of up to 256 `[x, y, z]` triples) for every step; `--arrays`
  narrows the selection. Each point reads its nearest mesh node, the payload
  reports `findings` (skipped cell arrays, VTX latest-step limitation), and
  step values stay `null` when a sample is missing or non-finite.
- `base.wout --file <path>` reads one symmetric VMEC equilibrium read-only and
  prints one bounded JSON snapshot on stdout (`version`, backend-owned `vtkPath`,
  `nfp`, `ns`, `periodDeg`, `ierFlag`, `levels`, `anglesPerPeriod`, `thetaCount`,
  flattened `rz` buffer, optional full-grid `profiles` and `warnings`) while
  writing the neutral boundary VTP into the private content-keyed cache. No
  output-path argument or arbitrary command is accepted; failures emit one JSON
  error on stderr and exit 1 without a traceback or partial geometry.
- `base.wout-field --file <path> --artifact-basename <name>` validates the same
  symmetric input, rehashes the original NetCDF and requires the supplied
  geometry artifact basename to match the digest-derived converter key before
  returning bounded interior magnetic field magnitudes (`version`, `digest`, `ns`,
  `nfp`, `samples`, `rows`, `interpolation`, `unit: T`, `[angle][theta][interior]`
  `magnitudes`). It rehashes after reading, rejects stale sources or converter
  changes, returns no paths and limits the response to 1 MiB.

All print one JSON object and exit non-zero with `{"error": …}` on bad input;
heavy VTK imports are lazy, so the commands fail cleanly when `vtk` is not
installed.

---

## Preferences

Conversion commands (STEP, DAGMC, and Gmsh) time out based on file size:

- **Setting:** `nukeVisualizer.serverTimeout` / `nukeVisualizer.serverTimeoutPerMB`
- **Defaults:** 30 seconds + 0.5 seconds per MB (capped at 10 minutes)
- **Description:** How long a headless conversion may run before it is
  cancelled with an error. Raise either value for very large models.

---

## Troubleshooting

| Symptom                                          | Likely Cause                                    | Fix                                                                                                                    |
| ------------------------------------------------ | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| "Loading..." forever / conversion never finishes | Python/`vtk` missing                            | Run health check, install missing packages                                                                             |
| "Conversion failed" for .h5m                     | DAGMC packages missing                          | Install `pydagmc` and `moab` (`pymoab`), plus `vtk`; use the health check install action                               |
| VMEC `wout*.nc` error in tab                     | Missing package, asymmetric or unsupported file | Install `netCDF4`, `numpy` and `vtk`; use only symmetric files within the documented mode/order limits, then **Retry** |
| Blank 3D view after loading                      | Conversion crashed                              | Check **Nuke Visualizer** output channel for Python errors                                                             |
| Widget shows "No Visualization Loaded"           | No file selected                                | Click a supported file or use Browse                                                                                   |

See the full [Troubleshooting Guide](troubleshooting.md) for more.
