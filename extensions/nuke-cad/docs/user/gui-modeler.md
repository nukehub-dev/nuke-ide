# GUI parametric modeler

Nuke CAD now has a second authoring mode alongside Python scripts: **`.nuke-cad`
documents** store parameters, datum planes, sketches, and a feature tree as JSON.
You edit them graphically in the CAD viewport and get the same STEP, DAGMC, and
FEM artifacts as a script build.

## Two authoring modes

| Mode                       | Source of truth                                                          | Best for                                                                 |
| -------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| **Script** (`.py`)         | A build123d script (CadQuery optional) with a top-level `model` variable | Complex programmatic geometry, reusable libraries, version-control diffs |
| **Document** (`.nuke-cad`) | A JSON feature tree edited through the GUI                               | Rapid parametric parts, design tables, visual sketch-driven modeling     |

Both modes end at the same geometry service: the viewport tessellation, STEP
export, region manifest, DAGMC `.h5m`, and FEM meshes are authoring-mode-agnostic.
You can open a `.nuke-cad` file, export the STEP, and import it into OpenMC
Studio the same way you would a script build.

## Creating a `.nuke-cad` document

### Build your first solid

1. Run **New CAD Document** and choose **Empty document**. In **Create Sketch**,
   leave **XY** selected, check **Guide me through my first solid** and choose
   **Start Sketch**.
2. Choose **Rectangle** in the guide or press `R`. Click two opposite corners
   on the grid, then choose **Finish Sketch**. If you finish before drawing
   the rectangle, choose **Edit Sketch** in the guide to reopen the same sketch.
3. In **Sketch saved in memory**, choose **Save…** and pick a name and location.
   **Not now** keeps your sketch in memory. Choose **Save document…** in
   the guide when you're ready.
4. Choose **Open Pad**. The guide selects your sketch for you. Enter a positive
   **Length**, keep **Sketch normal** and choose **Create**. In manual rebuild
   mode, choose **Rebuild**. Once the solid appears, choose **Done**.

**Skip guide** closes the instructions and keeps your work. The guide is
optional each time you start a blank model.

### Choosing a starting point

1. Run **New CAD Document** from the Command Palette or the Nuke Tools sidebar
   (`CAD → Geometry`). It stays available while another CAD document is open;
   choosing a replacement asks before discarding unsaved changes or leaving a
   live sketch or feature dialog, and cancelling leaves the current model intact.
   When no CAD document is active, the welcome card lists up to five **Recent
   models** below New Document, Open and Import (newest first, scoped to the
   current workspace). Each row shows the filename, parent path and format;
   choose **Remove from recent** or **Clear recent models** to hide entries
   without deleting files, or select a row to reopen it. While a row shows
   **Opening…**, select another model to switch to it or remove the pending
   row to keep it from opening. Cancelling **Open CAD Model…** leaves the
   current load running. If a file is missing or inaccessible, choose **Retry**
   or **Remove from recent**. Documents created from component templates and
   examples appear in the same recent list after their destination is written.
   Python models require **Open and Run Script** confirmation on every attempt,
   including retries.
2. In **New Document**, type a name or keyword, or use **Blank**, **Components**
   or **Examples** to narrow the list. **All** searches across the three sections.
   Try `nuclear guide` for the control-rod guide tube or `W7X` for the stellarator
   projects. **Reset filters** restores the full list if nothing matches.

   ![New Document with a search field, category counts, blank presets and component sketches](images/cad-templates.png)

   From search, press **Down** to focus the first match. Use **Tab** to move
   through choices and **Enter** to select one. **Esc** clears a search, then
   closes the picker when the field is empty. **Cancel** closes it directly.

   Choose a starting point based on what you want to build.
   - **Start blank** holds parameter presets that only pre-fill the document
     parameter table:
     - **Empty document** — the default, no preset parameters.
     - **Tokamak starter (cm)** — pre-fills `major_radius` and `minor_radius`.

   - **Parametric components** holds geometry-bearing templates. Selecting one
     saves a new `.nuke-cad` document with the template defaults, opens it, and
     starts the build:
     - **Box** — a `10 × 6 × 4 cm` rectangular box driven by `length`, `width`,
       and `height`.
     - **Cylinder** — a `5 cm` diameter, `8 cm` tall cylinder driven by
       `diameter` (or `radius`) and `height`.
     - **Tube** — a `6 cm` outside diameter, `4 cm` bore, `6 cm` tall tube
       driven by `outerDiameter`, `innerDiameter` (or the radius names), and
       `height`.
     - **Sphere** — a `6 cm` diameter sphere driven by `diameter` (or `radius`).
     - **Cone** — a `6 cm` bottom diameter, `3 cm` top diameter, `6 cm` tall
       conical frustum driven by `bottomDiameter`, `topDiameter` (or the radius
       names), and `height`.
     - **Plate with hole** — a `12 × 8 × 0.6 cm` plate with a `2 cm` through
       hole driven by `length`, `width`, `thickness`, `holeDiameter`,
       `holeOffsetX`, and `holeOffsetY`.
     - **Pincell** — a three-body PWR pin cell in `cm` with separate `fuel`
       (UO2), `clad` (Zircaloy-4), and `moderator` (H2O) bodies. It starts at
       `fuelRadius=0.4`, `cladRadius=0.5`, and `pitch=1.26`; the fuel and clad
       sketches are driven by those document parameters, so editing them
       reshapes the cell. Unlike the **Pincell demo** example project below, the
       component starts from the shipped component template, not a saved sample
       document.

     The six primitives are mechanical starters: their bodies carry no material
     tag. Radius/diameter pairs are interchangeable, so a request can use either
     vocabulary; a plate hole is a diameter parameter because a circle profile
     carries a diameter dimension.

     The **mechanical** starters add an L bracket, flange, stepped shaft, pipe
     with bore, and bolt-circle plate. The **nuclear** starters add a three-body
     hexagonal fuel cell, a Zircaloy control-rod guide tube, and a Zircaloy
     assembly grid plate with a default 3×3 cell array. Pattern counts
     (`holeCount`, `boltCount`, `cellCount`) are creation-time parameters: the
     New Document picker ships the default count, and an AI creation request
     with a different count rebuilds the pattern or hole array before the
     document is saved. Counts are not added to the editable parameter table.
     The guide-tube wall thickness must equal half the difference between its
     outer and inner diameters.

   - **Example projects** holds complete sample documents instead of presets:

   | Example project                    | What you get                                                                                                                                                                              | Badge       |
   | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
   | **Pincell demo**                   | Three labeled bodies (fuel, clad, moderator) with parametric sketch dimensions.                                                                                                           | Fast        |
   | **Tokamak sector (180°)**          | 23-body neutronics-friendly sector with PF/TF coils, blankets, first walls, plasma, and a lower divertor.                                                                                 | Large model |
   | **Tokamak (full 360°)**            | 22-body full torus with 12 TF coils, full-ring inner-leg patterns, and no symmetry wedge.                                                                                                 | Large model |
   | **ARC blanket sector (10°)**       | Five revolved layers from Paramak's ARC V3A profiles: FLiBe blanket, FLiBe first wall, tungsten wall, neutron shield, and outer blanket wall. Approximate; layers overlap and need trims. | Large model |
   | **Full W7-X stellarator**          | ~47 MB MIT-licensed reactor-scaled Proxima Fusion STEP, downloaded or chosen locally and stored in the project folder as one frozen assembly reference.                                   | External    |
   | **W7-X generator (parametric)**    | 15 editable imported bodies (10 exact coil shapes + 5 shells) placed as 55 assembly instances; needs the same external STEP and the validated five-module layout only.                    | External    |
   | **W7-X coil shape study (native)** | 10 editable native `coilSweep` bodies × 5 modules (50 instances) from committed centerlines; no STEP, approximate reference geometry, simulation export disabled.                         | Fast        |

   A component or bundled example first asks where to save the new `.nuke-cad`
   file, writes an editable copy there, and opens it. The two external W7-X
   cards open a choice instead: **Download 47 MB** first asks where to save the
   `.nuke-cad` project, then fetches the STEP through the NukeIDE backend (so
   browser CORS/proxy/content-blocker rules cannot block it) from
   `proximafusion/open_stellarator_models` (MIT); **Choose local STEP…** uses a
   file you already have. **Back** returns to the same card with your search
   and filter intact. Either route stores the STEP in a
   `<document-stem>.parts/` folder beside the saved `.nuke-cad` and records a
   relative reference, so the project folder is self-contained and portable.
   The full W7-X card imports that STEP as one frozen assembly instance; the
   generator card inspects it against the committed inventory and builds the
   parametric project instead. A stale `<document-stem>.regions.json` left by
   an older document at the same path is moved to trash, so its old selectors
   do not leak into the new sample. Cancelling any dialog creates nothing. The
   built-in samples are never modified; edits apply only to your copy (you can
   save it again anywhere).

   The tokamak samples' first builds can take a while: the sector's 23 bodies
   are revolved, patterned, and boolean-clipped, and the full 360° model's 22
   bodies complete the same geometry across the full torus (28 solids after the
   six inner-leg patterns, 12 TF coils). The full model uses `0.04` as its
   display tolerance because the doubled torus would otherwise exceed the
   viewport read budget; the sector uses `0.015`. Export/FEM tolerances are
   unaffected. The full W7-X STEP is deliberately not bundled: it is ~47 MB and
   not part of the repository. Both W7-X documents use a 0.1 display tolerance
   (55 solids) so their display meshes stay within the viewport read budget. The
   generator's first build takes about 25 s.

3. Save a preset-based document with **Save CAD Document As...** to give it a
   name and location (skipped for component templates and example projects,
   which are saved when you pick them).
4. A new empty document contains three canonical datum planes: XY, YZ, and XZ.

With **Nuke CAD: AI Authoring** on, you can also ask NukeAI for a component,
for example _make me a pin cell with a 0.45 cm fuel radius and a 1.3 cm pitch_.
NukeAI resolves the template parameters, re-solves the affected sketches, and
runs a real preview build, then shows the parameter rows and the build summary
in the chat card. There is no **CAD Edit Review** panel and no viewport ghost
because a new document has no before-model to diff or overlay. **Apply** asks
for a destination, writes a new `.nuke-cad`, and offers **Undo**. It refuses
while the active document has unsaved changes, and a clean open document needs
the explicit `replaceExisting` confirmation. Undo deletes the created file only
while it is still unchanged.

The tokamak samples re-author the Paramak
`tokamak_with_pf_tf_magnets_divertor` reference model as GUI features and trim
their known cross-body overlaps with four cleanup cuts. The sector keeps the
reference 180° half-torus; the full 360° card completes the same geometry with a
12-coil TF pattern and full-ring inner-leg patterns. The full W7-X reference and
generator cards download or copy the MIT-licensed Proxima Fusion STEP into the
saved project's `.parts` folder. See `src/common/samples/README.md` for
bundled-sample provenance, sizes, and attribution.

The CAD viewport starts on a centered **Start a model** launcher instead of a
blank canvas. Without a document its primary action is **New Document**; inside
an empty document it becomes **Create Sketch**. Choosing **Empty document** in
the New Document picker installs the document and opens the Create Sketch plane
picker immediately; cancelling that picker reveals the launcher. Both variants
offer compact **Open CAD Model…**, **Import CAD…**, and **Import CAD as Body…**
rows. The launcher stacks when the editor is narrow and drops its supporting
copy on very narrow widths.

![CAD viewport Start a model launcher with New Document, Open CAD Model, Import CAD, and Import CAD as Body](images/cad-start.png)

_Choose New Document to browse components and examples, or open an existing model or script. Use the import actions for STEP, IGES or BREP geometry._

The document toolbar carries a **Units** dropdown (`Unitless`, `mm`, `cm`,
`m`). Declared units tag future numeric inputs (curve expressions may then
carry unit syntax); changing units never rescales existing numbers. STEP and
IGES imports read the file's length unit: a new document adopts it, and a
mismatch against declared document units scales the geometry by the exact
factor (reported in the import message).

Click **Search** at the bottom left of the canvas or press `/` in document mode.
The shortcut stays out of the way while you type or use a task panel, feature
dialog, pick mode, measurement tool or shortcut bar.

With the field empty, **Favorites** shows your pinned commands in ribbon order.
**Recent** shows the last five distinct commands you ran from search, the ribbon
or its menus in this window, most recent first. A favorite appears only once.
Choose **Clear recent** to erase the history and keep your pins.

Type a name, short label or section name to search all ribbon commands,
including those in menus. Use `↑` and `↓` to highlight a result, then press
`Enter` or click the command to run it. Disabled commands explain what you
need to do first. For example, **Pad** needs a selected sketch. You can still
pin a disabled command.

Use `Tab` to reach the field controls and the highlighted command's pin.
Tabbing out closes search. Press `Esc` to return to **Search** without
clearing your selection.

Disabled toolbar actions stay visible and explain themselves: hover a disabled
button for `<action> — <reason>`, or open its section's caret menu to read that
reason as a muted second line under the action.

Click a section name such as **Sketch** or its arrow to see all the commands
in that section, including those already on the ribbon. Wide panes show names
under the icons. As the pane narrows, the ribbon switches to icons and then
section menus. In the smallest panes, some names shorten (for example,
**Document** becomes **Doc**) and the menus can wrap onto another row.
Turn off **Show text under ribbon icons** (`nukeCad.ribbonLabels`) to keep
compact icons even in a wide pane.

Use **Pin to toolbar** in search or a section menu to add a command to
**Favorites** and show it inline when space allows. **Unpin from toolbar**
removes it from Favorites. Default buttons stay on the ribbon. Pins persist
in `nukeCad.ribbonPins`. Each section shows up to eight inline buttons,
including defaults.

### Ask AI and context

The **NukeAI actions** button beside **Search** at the bottom-left of the
viewport opens a single menu when NukeAI is installed. Its **Context** group
lists **Ask About Context**, **Diagnose CAD Model**, **Explain Selection**, and
**Check Active CAD Model**. These read-only commands are also available in the
canvas right-click menu. If a command needs more context, it explains what to
open first.

The other groups offer prepared chat prompts such as **Ask about this
selection**, **Change this feature parameter**, **Create from template**,
**Mesh this CAD for FESTIM**, and **Create a FESTIM case from this CAD**.
Changes requested through chat still require confirmation. Meshing for FESTIM writes the
FEM/XDMF pair plus the `.festim-mesh.json` handoff; importing that handoff into a
FESTIM project remains a separate confirmed step in FESTIM Studio. FESTIM
Studio’s own **Create a 3D case from CAD** prompt instead uses one confirmed
`nuke.festim.createProjectFromCad` capability that calls this headless mesh step
and then saves the scaffold; it reports a mesh-only partial result if the FESTIM
save fails.

![CAD viewport with the NukeAI actions menu open above the Search launcher](images/ai-menu.png)

You can also create a `.nuke-cad` file directly in the Explorer; double-clicking
it opens it in the CAD viewport by default.

## Navigating the 3D viewport

- **Orbit**: left-drag.
- **Pan**: right-drag.
- **Zoom**: mouse wheel.
- **Navigation style** (`nukeCad.navigationStyle` setting): `orbit` as above;
  `solidworks` reserves left-drag for selection with middle-drag orbit;
  `tinkercad` orbits on right-drag with middle-drag pan; `touchpad` uses
  one-finger pan and two-finger dolly-rotate. Right-click context menus work
  in every style.
- **Viewer bottom bar** (bottom-right of the viewport, shared with the native VTK viewers): `ISO`, `T` (top),
  `F` (front), and `R` (right) snap to standard views; the remaining core buttons
  fit the view and zoom in/out. Shading, section, and Explode stay CAD-only tools on the same bar.
- **Selection filter** (bottom bar, **Select** menu): **Auto** keeps the normal
  click, Alt+click, Select Other, Ctrl/Cmd additive and box selection
  behavior. **Body** selects every visible solid of the clicked authoring
  body in that occurrence (unattributed geometry selects as **Solid**; Ctrl/Cmd
  adds and box selection stays available). **Face** selects one visible face
  (Alt+click still cycles overlapping faces and Select Other stays in the
  context menu). **Edge** picks the nearest visible tessellated edge under the
  pointer (8 px tolerance) with screen-space then depth ranking, and **Vertex**
  picks an actual topological vertex from the current mesh (disabled with
  **Vertex data unavailable** on older payloads without vertex data). Explicit
  modes make a single precise pick: the ordinary box gesture is off, a
  disallowed kind counts as a miss, the status pill shows e.g. **Edge · Body 2
  · Edge 7**, and `Esc` first dismisses a visible selection action bar, then
  clears the picked item. Filters are local to the
  current model, reset to Auto on document replacement, never change the
  document, dirty state, undo history or geometry, and suspend automatically
  while a tool pick mode is active.
- **Shading menu** (bottom bar): pick **Shaded**, **Shaded +
  Wireframe**, **Edges only**, or **X-ray**. In X-ray mode a **Ghost opacity**
  slider (15–60%) controls how transparent bodies render, so interior bodies
  show through. The active mode survives rebuilds. Edges only hides face
  fills for a technical-drawing look; face/solid picking is disabled while it
  is active (the viewport shows a hint).
- **Measure tool** (document toolbar Inspect group, also on the sketch
  toolbar): the Measurements popover selects the mode — **Distance** clicks
  two points, **Angle** clicks three (A, vertex B, then C; the overlay draws
  segments BA/BC and labels the angle at B), and **Radius** clicks a circular
  edge in the 3D view (radius and diameter come from the edge's geometric
  fingerprint, or a circle fit when no center is known; non-circular edges
  are rejected with a warning). 3D mode snaps to picked surface points,
  sketch mode always measures distance with the active snap settings.
  In the sketch palette, use **Inspect → Measure** to pick the points and
  **Measures** to open the list.
  Measurements live in a list popover where individual rows can be deleted;
  they are viewport-only annotations (never saved into the document) and are
  cleared when the model rebuilds. Pinning a row (3D measurements taken on the
  assembled model only) saves it into the document's `measurements` block
  instead: pinned rows survive rebuilds and re-render afterwards, ride snapshot
  undo/redo like any other edit, and never affect builds, exports, or the
  exported script. Unpinning keeps the row on screen as an ephemeral
  measurement; deleting a pinned row removes the saved copy too. While Explode
  is above zero, a warning explains that parts are spread apart and existing
  measurements use their original positions, with **Reset Explode** beside the
  warning and in the Measurements panel. Readings taken while exploded keep
  the exploded-view label and original explode percentage, are hidden on canvas
  at a different percentage or direction, and cannot be pinned. Changing the
  spread during a multi-point pick clears the pending points and asks you
  to pick the first point again. Label and popover values follow the
  Model Outline's **Document** section **Precision** row (default 2 length /
  1 angle decimal place, trimmed).
- **Section plane** (bottom bar): slices the model open along an X,
  Y, or Z plane. A popover offers axis buttons, **Flip**, and a slider that
  slides the plane across the model's bounding box. Sectioning is visual
  only — exports are unaffected. Clicks, hover, **Select Other**, Alt+click
  cycling, box selection, measuring, edges/vertices, and feature/sketch/
  drawing pick modes all use the geometry retained on the visible side of
  the cut: clipped-away foreground geometry neither wins a pick nor blocks a
  surface behind it, and the cut itself creates no cap face or synthetic
  vertex. Changing axis, flip, offset, or section state clears stale hover,
  menus, pending picks, and highlights. Click the button again or press `Esc`
  to exit. The shading and section popovers share one slot: opening one
  closes the other, and picking a mode, pressing `Esc`, or clicking the
  canvas closes it.
- **Explode view** (bottom bar) spreads assembly instances or bodies apart.
  Solids in the same instance or body move together with their edges. Solids
  without either assignment move individually.
  - Drag the slider to **100%** for full separation. **Auto** keeps a radial
    arrangement where possible and makes room for overlapping layers. Press
    `F` to refit and rotate the view if one body obscures another.
  - Open **Explode** beside the slider to choose **Auto**, **X**, **Y** or
    **Z**. For another direction, enter three components under **Custom vector**
    and choose **Apply vector**. At least one component must be nonzero.
  - Return the slider to **0%** to reassemble the model. Explode is
    a viewport-only transform. Reloading or rebuilding restores **Auto**
    at **0%**. Picking follows displaced solids. Return to **0%** to see
    measurements made on the assembled model. **Reset Explode** also
    reassembles the model from the warning strip, the Measurements panel
    or the context menu. It preserves every reading.
- **Canvas background** (`nukeCad.viewportBackground` setting): `theme`
  (default, follows the active Theia theme), `dark`, `light`, or `gradient`.
- **Origin axes** (Model Outline → **Origin**): the viewport draws the
  world-origin triad in X red, Y green, and Z blue, scaled to the model so it
  stays legible at any size. The **Show axes** master switch turns the whole
  triad on or off; below it, one compact row of three equal-width **X / Y / Z**
  chips hides or shows one axis at a time. A pressed chip is tinted in its
  triad color, and with the master switch off the chips are muted and disabled
  but remember their state until you switch the triad back on. Both the master
  and per-axis choices persist as user preferences
  (`nukeCad.showOriginAxes` plus `nukeCad.showOriginX` / `showOriginY` /
  `showOriginZ`, all on by default).
  The axes only appear once a model is loaded — the empty viewport, the
  welcome card, and an empty document show none — and are display-only: they
  never change geometry, builds, exports, or the exported script, and
  disappear while you sketch (setup or session).
- **Orientation cube** (top-right, below the toolbar, shared with the native VTK viewers): mirrors the current camera
  orientation; click an axis knob (or its opposite) to snap to that view.
- **View badge** (top-left, below the toolbar, shared with the native VTK viewers): shows the active view
  (`User view` after orbiting, `Top view` after snapping) or the active sketch.
- **Named views** (Model Outline → **Named Views**): **Save current view**
  (the `+` button) prompts for a name and stores the live camera pose in the
  document, so it survives save/reopen and rides undo/redo. Click a row to
  restore that camera; the hover trash button deletes it. Named views are
  display-only and never rebuild geometry.
- **Fit**: `F` or the fit button frames the whole model when nothing is
  selected, or the union of all visible selected solids (including a grouped
  **Body** selection) when something is selected — `.` and double-clicking a
  solid fit that solid directly. Framing keeps the current viewing direction,
  respects the active section's retained geometry plus exploded and posed
  positions, and leaves hidden solids and ghosts out. With no visible
  selected target, the view is unchanged and the viewport explains **No
  visible selected parts to fit**.
- **Previous View** (context menu, disabled with a reason when empty): restores
  the camera position, target, and up vector from before the last Fit, standard
  view, orientation-cube snap, or named-view recall. The viewport keeps up to
  10 poses in memory, clears them when the model/document is replaced, and
  never saves them, creates a named view, dirty the document, or consume Undo.
  Recalling a previous view does not push the current camera back onto the
  stack.
- **Context menu**: right-click the canvas (no pick mode or sketch session
  active) for a context menu instead of the browser default. On a solid it
  offers **Edit Feature…** (the solid is attributed to the latest feature that
  wrote its body — disabled when no feature matches, e.g. script/STEP models),
  **Find in Feature Tree** (selects the owning feature and opens the panel;
  omitted for unattributed solids), **Appearance…** (per-body display color
  and opacity, see [Bodies](#bodies)), **Measure Distance / Angle / Radius**,
  **Fit to Solid** (`F`) — or **Fit Selected (N)** and **Isolate Selected (N)**
  for a multi-selection — **Hide / Isolate Solid** plus bulk variants,
  **Previous View** (disabled with a reason when no pose is stored), and
  **Clear Selection** (`Esc`) while something is selected;
  on empty space it offers **Clear Selection** first when a selection exists,
  then **Fit All**, **Previous View**, **Show All Solids** (disabled when
  nothing is hidden; this also ends isolation), a **Section View** toggle,
  and **Reset Explode** (disabled at 0%). Shortcut
  hints appear only for real bindings. It closes on a click elsewhere or `Esc`;
  with no menu open, `Esc` clears the current selection.
- **Select Other**: when more than one face lies under the pointer (nested or
  overlapping solids), the context menu adds **Select Other…**. It opens a
  candidate list at the pointer with each face's body, face index, and ray
  distance (nearest first); picking a row selects that face. **Alt+click**
  cycles the same candidates without opening the menu — each Alt+click moves
  from the current face to the next one, starting at the nearest when the
  current selection is not under the pointer, and wrapping at the end.
  Candidates are distinct faces, so a ray that enters and exits the same shell
  is listed once. Alt+click applies only to normal document selection (not
  during sketch, measure, or a pick mode), and `Ctrl`/`Cmd`-click stays the
  additive multi-select gesture.
- **Multi-select**: `Ctrl`/`Cmd`-click solids in the viewport (or rows in the
  Model Outline BODIES section) to accumulate a selection; `Ctrl`/`Cmd`-click
  again to drop one, or `Ctrl`/`Cmd`-drag a rectangle to add every solid whose
  face centers fall inside it. While `Ctrl`/`Cmd` is held the camera stays frozen
  (three.js would otherwise pan on modifier-drag) and the cursor turns into a
  crosshair, so hover+click across the model never moves the view.
  Right-clicking a selected solid then offers **Hide /
  Isolate Selected (N)** for the whole set alongside the single-solid items;
  empty-space click clears (plain click only).
- **Isolation**: **Hide** hides the picked solid(s) or body, and **Isolate**
  hides everything else; both are available from the context menu, the Model
  Outline hover actions, and the selection action bar. While an isolation
  session is active, the viewport shows an **Isolated · Exit** status chip and
  the Model Outline shows **Exit Isolation**; choosing either restores the
  exact hidden set that was in effect before the first Isolate. Re-isolating
  replaces the temporary view while keeping that original starting set, and
  manual Hide/Show during isolation changes only the temporary view. **Show
  All Solids** reveals everything and ends the session. None of this changes
  the document, dirty flag, history, or exports, and a rebuilt/replaced model
  invalidates the saved set.
- **Selection actions**: after a deliberate viewport pick or box selection, a
  compact action bar appears beside the selection with up to three relevant
  actions plus **More** (the existing context menu). A planar face of an
  editable body offers **Sketch on Face**, **Measure**, and **Fit**; a curved
  face offers **Measure**, **Fit**, and **Hide**; a real edge offers
  **Fillet**, **Chamfer**, and **Measure** (the chosen edge is passed once
  into the editor, without adding tangent-chain edges); a vertex offers
  **Measure** and **Fit**; solids/bodies/multi-selections offer **Fit
  Selected (N)**, **Isolate**, and **Hide**; script/STEP models never invent
  feature IDs and offer only applicable view/measure actions. Choosing an
  action never edits the model just by showing the bar, and cancelling the
  editor leaves the selection unchanged. The bar hides during orbit/drag,
  active tools, sketch, dialogs, menus, search, **Q**, loading, or model
  replacement; `Esc` dismisses the bar first and keeps the selection, and the
  next `Esc` follows normal selection rules. A prefill is one-shot — it is
  never remembered by Repeat or command history.
- Press `Tab` to enter sketch mode and `Tab` again to leave it; the labeled
  **Finish Sketch** pill at the top-right does the same. The blue dot beside
  the pill marks unsaved document changes.

### Recovering from a build error

If a feature fails, the viewport shows its name and the builder's explanation.
Check this list even when part of the model is visible. Other bodies may have
built successfully.

- Choose **Find in Feature Tree** to select the failed row. If a filter hides
  it, choose **Return to results** afterward to restore your search.
- Choose **Edit** to reopen the feature's parameters. For example, if a Pad's
  direction conflicts with the sketch plane, set **Direction** to **Sketch
  normal** and choose **Save**. In manual rebuild mode, click **Rebuild**.
- Imported features offer **Find in Feature Tree** only. For a broken face
  or edge reference, use the row's [reference repair](#reference-repair) badge.

Errors without a matching feature show details only. Use **Dismiss build error**
to close the list. A new build reports any remaining failures.

### Build warnings

Build warnings (for example, intentional cross-body overlaps in assemblies)
appear as a compact badge near the top of the viewport, below the document
toolbar when one is open. Click **N build warnings** to open the full list in a
popover; click the count again, click elsewhere, or press `Escape` to close it.
The badge never stretches or covers the sketch constraint bar or **Finish
Sketch** pill, and its **X** dismisses the warnings until the next build. The
Model Outline's warnings box groups
DAGMC export diagnostics (overlap, seal, sense, imprint stages, inspection)
with per-group repair hints and adds a
one-click **Fuse** fix for overlap warnings in document mode — see
_Getting started → Model Outline panel_. Every imprint fallback is reported
with its stage; nothing is ever retried silently, and the model is never
modified to force an export.

## Sketch mode walkthrough

![A selected rectangle edge with suggested constraints, the sketch toolbar, grid and solver status](images/sketch-mode.png)

_Choose a tool in the floating palette, then follow the prompt at the bottom of the sketch. The top bar applies constraints. The badges show degrees of freedom, snap radius, and grid state._

### Enter sketch mode

1. Open the Feature Tree panel with **Open Feature Tree** (or `CAD →
Geometry` in the Nuke Tools sidebar).
2. Click **New Sketch** in the document toolbar to create a sketch. To edit an
   existing sketch, select its row in the Feature Tree and click **Edit
   Selected Sketch** — it reopens directly on its stored plane.
3. For a new sketch, the **Create Sketch** task panel appears at the top-right
   below the toolbar — the ribbon stays visible and **New Sketch** (or **Edit
   Selected Sketch** when editing) stays pressed. Choose `XY`, `YZ`, or `XZ`,
   optionally enter an offset, then click **Start Sketch**. To sketch on a face
   of an existing body, click **On Face…**, then click the desired face in the
   viewport. The panel also offers **3-Point** (plane through three
   coordinates), **Midplane** (midway between two picked faces), and
   **Line-2Pt** (an axis through two coordinates, for pattern axes only —
   sketches cannot be placed on it).
4. **Cancel**, the panel's close button, or `Esc` in the offset field closes
   the panel and returns to document mode without creating a sketch.

The viewport switches to an orthographic view looking straight at the datum,
grays out the 3D model, and shows a sketch grid (toggle it from the toolbar's
**Grid** button).

### Draw with snap and auto-constraints

Choose a tool under **Draw** and follow the next step in the status line.
For example, pick **Rectangle** and click one corner. The prompt changes to
**Click the opposite corner**. Press `Esc` to cancel the current placement.
Press `M` to switch rectangle modes.

The sketch toolbar has 21 tools (press the letter, or use the keyboard icon
on the toolbar header for the full cheat sheet — shortcuts apply while the
viewport has focus):

- **Select** (`S`) — select/drag primitives and dimension labels.
- **Point** (`P`) — place a standalone point.
- **Line** (`L`) — two clicks; near-horizontal or near-vertical lines
  automatically get a horizontal/vertical constraint (within the angle
  threshold).
- **Circle** (`C`) — center click, then radius click.
- **3-Point Arc** (`A`) — start, midpoint, end.
- **Rectangle** (`R`) — two opposite corners; creates four lines.
- **Ellipse** (`E`) — center click, major-axis endpoint click, then a third
  click whose perpendicular distance to the major axis sets the minor radius.
  An equal-radius third click is rejected with a hint (use the Circle tool
  instead); a minor radius above the major radius is clamped with a hint.
- **B-spline** (`B`) — click to place control polygon poles; the curve is
  drawn through the polygon (clamped, interpolating the first and last pole).
  Press **Enter** or **double-click** to finish (two or more poles; a lone
  pole is discarded), or **Escape** to cancel.
- **Slot** (`O`) — two center clicks plus a width click; creates two lines
  joined by tangent arcs with equal radii. A zero width is rejected with a
  hint.
- **Trim** (`T`) — click a segment to clip it back to the nearest
  intersections; constraints on removed portions are cleaned up.
- **Extend** (`X`) — click near an open line/arc end to extend it to the
  next curve.
- **Split** (`D`) — click a point on a curve to break it in two.
- **Sketch Fillet** (`J`) — click two lines, then a point setting the
  radius; **Sketch Chamfer** (`K`) works the same with a distance point.
- **Polyline** (`W`) — chained line/arc segments (`M` toggles line/arc),
  double-click or Enter finishes.
- **Polygon** (`Y`) — center and vertex clicks (`M` cycles sides 3–12);
  **Arc Slot** (`U`) — center, start, end, and width clicks.
- Rectangle modes (`M` while drawing): corner, center, or rounded.
- **Typed placement dimensions** — while placing a rectangle (corner or
  center), rounded rectangle, line, or circle, a live readout near the cursor
  shows the current width/height, length/angle, or radius in document units
  (angle in degrees). Type a digit or `.` to start entering values; the first
  key is kept. Use `Tab`/`Shift+Tab` between fields and `Enter` or **Apply**
  to finish, or **Enter dimensions** on the readout. For a rectangle the
  typed width and height lock the full outer spans as driving dimensions
  (rounded rectangles dimension the outer span, not the shortened straight
  edges); for a circle the radius is driving; for a line the length drives
  the point distance while the typed angle sets initial orientation only —
  it is marked **placement only** and does not become a persistent
  constraint. Literal numbers and existing local or inherited parameter
  names are accepted; partial input is preserved until you apply, and
  invalid/undefined/conflicting values keep the fields editable with the
  first issue focused. `Esc` leaves entry first, then cancels the placement
  on the next press. Typing disables the duplicate auto-dimension prompt so
  a typed gesture produces exactly one result.

### Transform selection

Select the geometry first, then choose a tool under **Transform**.

- **Move** (`V`) and **Copy** (`G`) take a base point and a destination.
- **Rotate** (`I`) takes a center and a point that sets the angle.
- **Mirror** (`N`) asks you to click a line to use as the mirror axis.
- **Scale**, **Array** and **Offset** open a settings panel. For a rectangular
  array, set rows, columns and spacing. For an offset, set the distance and
  choose whether to trim overlaps automatically (on by default).
- **Join** connects two selected open endpoints immediately.

The snap engine prioritizes endpoint → midpoint → center → quadrant →
on-curve → grid. Hovering shows a snap marker; clicks commit the snapped
position. When a click lands on an existing endpoint or curve, an auto-
coincident or point-on-object constraint is added automatically.

Under **Reference**, use **Construction** for new construction geometry or
**Convert** to switch selected entities between normal and construction geometry.
Toggle **Snap** off for free placement. **Radius** cycles through **S/M/L**
(6/12/24 px). **Grid** shows or hides the sketch grid.
The status line's snap and grid badges mirror both toggles (for example
`Snap 12px` and `Grid`).

### Constrain the sketch

Choose **Select** (`S`) and click a line. The top bar offers **Horizontal**,
**Vertical**, **Length** and **Block**. Hold `Ctrl` (or `Cmd` on macOS) and
click a second line to see **Parallel**, **Perpendicular** and **Equal**.
**Angle** is available when the lines share an endpoint. Check the status
line for guidance if the combination you want is missing.

Selecting geometry only shows suggestions. Choose a named relation to apply
it to the selection, or a dimension to enter its value. A checkmark identifies
a constraint already applied to those targets. Choose **All…** to start a
constraint manually and pick its targets. Press `Escape` to clear a selection.

With no selection, the top bar shows chips for Coincident, Horizontal,
Vertical, Parallel, Perpendicular, Tangent, Equal, Distance, Radius and Angle.
**More** holds Fix, Concentric, Symmetry, Point on Object, Distance X,
Distance Y and Block. Click a chip to start picking. The counter shows how
many targets you have picked. Click the active chip again, choose **None**
in **More**, or press `Escape` to cancel.

Most constraints are applied by selecting the required number of primitives.
`distance`, `radius`, and `angle` additionally ask for a numeric value or
parameter name. **Distance X** and **Distance Y** (in **More**, or on the
right-click menu for two points) are the signed horizontal/vertical variants
of Distance between two points. **Block** freezes the picked primitive in
place (recorded as ordinary Fix constraints on its points). The **More**
dropdown shows the active kind while one of its constraints is armed and falls
back to **More** otherwise.

- **Right-click menu** — right-click a sketch entity to see only the
  constraints that fit the current selection: Horizontal/Vertical and **Add
  Length Dimension…** on a line, Parallel/Perpendicular/Equal on two lines,
  **Add Angle Dimension…** on lines sharing an endpoint, Tangent on a line and circle/arc, Concentric/
  Equal/Tangent on two curves, Coincident and **Add Distance Dimension…** (plus
  the signed **Add Distance X/Y Dimension…**) on two points, Point on Object
  on a point plus curve, Fix on a point, and Block on any single primitive. The
  menu also offers **Make Construction/Normal**, **Delete**, and **Clear
  Selection**. Dimension actions open the value box with the targets already
  chosen. Right-click empty canvas for **Fit Sketch**, **Show/Hide Grid**, and
  **Finish Sketch**; right-click during a drawing or constraint gesture
  cancels it instead of opening the menu.

Curve-level constraints (horizontal/vertical, tangent, equal, concentric,
point-on-object, radius/diameter) apply to lines, circles, and arcs. Ellipses
and B-splines only accept point-level constraints on their points — the
ellipse center/focus and the B-spline poles are ordinary sketch points, so
coincident, fix, distance, and symmetry work on them.

### Dimension and parameters

Driving dimensions control geometry; reference dimensions just measure it.

- Click a dimension label to open the **Dimension** popover.
- Enter a literal number or a parameter name to bind the dimension.
- Toggle **Driving** to convert between driving and reference.

Open the **Parameters** panel from the toolbar to add, edit, or remove sketch-
local parameters. New parameters merge into the document parameter table when
you finish the sketch, so later features and sketches can reference them.
Parameters bound to a driving dimension cannot be removed until the dimension
is unbound.

### Select, drag, and delete

With the **Select** tool, click a primitive (or a dimension label) to select
it — Ctrl/Cmd+click adds to the selection, clicking empty space clears it, and
hovering outlines the primitive under the cursor. Drag a selected point to
reshape the sketch interactively: the solver applies temporary constraints
during the drag and re-solves, and the geometry updates live. Press
Delete/Backspace to remove the selection (deleting a point cascades to its
primitive). Escape works stepwise: it cancels the entity being drawn first,
then clears the selection, and finally returns you to the Select tool from
any drawing tool. The status line reminds you of these bindings while Select
is active, shows `N selected` and a `Construction` badge, and renders failed
gestures as warnings. Selection transforms (Move/Copy/Rotate/Mirror and
Scale/Array/Offset) stay disabled until something is selected; Carbon Copy
needs a Feature-Tree sketch and External Geometry needs a solid feature, with
the target named in the tooltip.

### Speed-modeling interactions

A few shortcuts speed up repetitive drawing and feature creation:

- **Context shortcut bar (`Q`)** — press `Q` anywhere in the viewport to open a
  small floating toolbar at the cursor. In sketch mode it lists the eight sketch
  tools plus the construction-geometry toggle; in document mode it lists
  feature-creation actions (New Sketch, Pad, Pocket, Revolve, Groove, Sweep,
  Pipe, Loft, Helical Sweep, Primitive, Fillet, Chamfer, Draft, Shell,
  Defeature, Move, Linear/Circular Pattern, Mirror, Multi-Transform, Lattice,
  Hole). Click an item
  to execute and close the bar; press `Escape` or move the pointer outside the
  viewport to close without action.
  Once a feature creation succeeds, the bar starts with **Repeat last
  feature** (for example **Repeat Fillet**), which opens a fresh dialog for
  that command against the current selection. It never replays old geometry or
  edge/face references, stays disabled with the current prerequisite reason
  when the command is unavailable, and disappears after you clear command
  history or replace the model.
- **Keyboard Shortcuts** — choose **Keyboard Shortcuts** in the Inspect menu
  or command search (or the keyboard icon in the sketch toolbar) to open a
  searchable, read-only reference of real document, sketch and shared
  bindings. Switch between **Current mode** and **All**, type an action or key
  such as `copy`, `Ctrl+Z`, `finish`, `/` or `Esc`; selecting a result runs
  nothing. `Esc` closes the panel and returns focus without changing selection
  or ending the sketch.
- **Auto-dimension on creation** — enable `nukeCad.sketchAutoDimension` in
  preferences. When active, finishing a line, circle, or 3-point arc opens a
  small inline input near the cursor. Type a value or parameter name and press
  `Enter` to create a driving dimension immediately; press `Escape` to skip it.
  Rectangle, point, ellipse, and B-spline are not auto-dimensioned.

### External geometry

You can project edges or faces from existing solid bodies into the active sketch
as construction geometry:

1. Click **External** under **Reference** in the sketch toolbar (it targets the
   most recent non-suppressed solid-producing feature).
2. Click a face or edge of the body in the viewport.
3. The picked entity is added to the sketch's **External Geometry** list and,
   after the next rebuild, is projected into the sketch plane as dashed
   construction geometry.

External geometry does not become part of the sketch's output wires or faces; it
is only a reference for snapping and constraints. You can remove a reference
from the list at any time. Sketch undo/redo covers adding and removing external
geometry and refreshes the projected dashed geometry immediately.

### Carbon copy

To reuse another sketch's content, select it in the Feature Tree, enter the
target sketch, and click the **Carbon Copy** toolbar button: the source
sketch's primitives, constraints, and dimensions are imported with fresh ids
(construction flags and parameter bindings preserved). Copying a sketch onto
itself is rejected.

### Diagnostics, pan, zoom, and exit

The status line shows the active tool and next step alongside shortcuts,
auto-constraints, and reference warnings. A failed gesture replaces the
prompt with a warning. The solver badges show
conflicting and redundant constraint counts when present, the remaining
degrees of freedom (`12 DOF`) or **Fully constrained**, and the snap/grid
state. When an issue appears, choose **Diagnostics** or click the status line
to open **Solver Diagnostics**.

- **Conflicting** constraints cannot all be satisfied together. Review the
  listed requirements and the dimensions on the same geometry. If two
  distances disagree, click a dimension label to edit its value or clear
  **Driving** to use it as a measurement.
- **Redundant** constraints repeat a requirement that is already satisfied.
  **Remove redundants** removes the redundant set in one undoable step.
- Choose **Highlight geometry** on a row to locate its targets, or
  **Highlight all** for a group. Your editing selection stays intact. Choose
  the highlighted row again or close the panel to clear the highlight.
- **References** lists ambiguous or unmatched external geometry when present.

- **Pan**: middle-drag or Shift+left-drag.
- **Zoom**: mouse wheel around the cursor.
- **Exit**: click the **Finish Sketch** pill at the top-right of the viewport,
  or run **Exit Sketch** from the Command Palette. The sketch is merged back
  into the document and the viewport returns to the 3D view. On an unsaved
  document, a **Sketch saved in memory** prompt asks whether to **Save…** (then
  build) or **Not now** (keep the sketch, defer the build, and warn once).

The sketch toolbar floats and can be dragged anywhere in the canvas by its
**SKETCH** header (the collapsed hamburger drags too). Right-click or
double-click it and choose **Reset Position** to put it back in the corner.
The other sketch panels — Parameters, Solver Diagnostics, External Geometry,
Keyboard Shortcuts, and Measurements — drag the same way: grab the panel
header to move it, right-click or double-click the header to reset it to its
default spot. Panels always stay inside the canvas. The palette groups buttons
under **Draw**, **Reference**, **Inspect**, and **Transform**. Scroll below
the fixed **SKETCH** header to reach the lower groups. The active tool is
highlighted. In narrow panes the palette switches to four columns of icons.
Hover over an icon to see the tool name and any keyboard shortcut.

Dimension labels shift apart automatically when they would overlap; drag a
label to pin it to a spot of your choosing — pinned labels keep their
placement while you zoom and pan, and unpinned labels keep auto-shifting.
Deleting the dimension clears its pin.

## Bodies

A `.nuke-cad` v3 document contains one or more solid **bodies**. Each body is an
independent accumulator of material; features target a body by id. New bodies are
created from the document toolbar or the **Add Body** command in the Feature
Tree. A body can be renamed and can carry an optional **Label** that maps to the
region manifest for DAGMC/mesh export.

Bodies let you model multi-part assemblies: for example, a pincell can have
separate `clad`, `fuel`, and `moderator` bodies that touch but remain distinct
solids. Bodies that overlap in space must be merged with a boolean feature; the
builder raises an error if two non-consumed bodies occupy the same volume.

### Importing CAD as a body

**Import CAD as Body…** turns a STEP/STP, IGES/IGS, or BREP file into editable
body features instead of a frozen assembly reference. Find it on the welcome
card, the empty-document card, in the Document ribbon group, in the
**Tools → CAD → Geometry** menu, or through command search.

1. Pick the exchange file; with no saved document, choose where the `.nuke-cad`
   should live next. Cancelling any dialog changes nothing.
2. The source is copied into `<document-stem>.parts/` when it lives outside the
   document folder, then inspected. The dialog lists each source solid with its
   index, product name, face count, volume, and bounding box.
3. Select all solids or individual rows, then choose **One body for selected
   solids** (default) or **One body per selected solid**. The footer previews
   how many bodies and import features the choice creates.
4. Name the body and, when the file header lies about its unit, override
   **Source unit**. Numbers scale to the document unit; a unitless document
   keeps the native source numbers.
5. **Import Body** commits the bodies and import features in one undo entry,
   saves, and rebuilds.

The import is a B-rep snapshot: downstream booleans, dress-ups
(fillet/chamfer/draft/shell), Move, patterns, mirror, lattices, suppression,
and assembly instances all work on the body, and imported bodies are valid
pattern/mirror sources. The raw source surfaces are not editable — replacing
the source file and refreshing is the way to change them; imported features
have no parameter-edit dialog and no ghost preview. The feature stores the
source's SHA-256 hash, so a changed file fails the build with a clear refresh
message instead of silently using new geometry. **Refresh Import Sources**
(**Tools → CAD → Geometry** or the Command Palette) re-hashes changed sources and
updates every feature sharing one source in one commit per source. Export
Python emits a runnable source reader that verifies the hash/size, selects the
same solids, and applies the import placement.

NukeAI can run the same import when **Nuke CAD: AI Authoring** is on. You still
choose the STEP/STP, IGES/IGS, or BREP file in the native picker: a path in the
chat is only a hint, and only a file already inside `<document-stem>.parts/`
can be inspected directly. The AI preview is a plan, not a ghost: it lists the
source format, size, hash, units, selected solids, one-body or per-solid choice,
label, and material in the **CAD Edit Review** panel, then apply re-inspects the
source, writes a backup, adds the bodies in one commit, rebuilds, and offers
**Undo**. The AI flow never downloads or copies the source; a file outside the
document folder makes the document non-self-contained, and NukeAI warns about
that. The interactive import above still has no ghost preview and no
parameter-edit dialog for imported features.

### Appearance

Right-click a solid and choose **Appearance…** to override that body's display
look without changing its geometry:

- **Color** — the solid fill color (`#rrggbb`, picked from the shared palette
  or typed as hex).
- **Opacity** — 0–100% in 5% steps, set with the slider or the number field.
- **Preset** — pick a saved appearance to fill the draft, **Save preset…** to
  store the current color/opacity under a name, or the trash button to delete
  the selected preset. Presets are user settings (they follow the IDE profile,
  not the document) and saving under an existing name replaces it.

With more than one body selected (Ctrl/Cmd-click solids), the dialog also
offers **Apply to all selected bodies**. Leave it off to change only the body
you opened the dialog for; check it to write the same color/opacity to every
selected body. The update is one undoable document change.

**OK** stores the override in the document (it survives save/reopen and rides
undo/redo); **Remove override** returns the body to the theme-adaptive default;
**Cancel** or closing the dialog discards the draft. The dialog previews the
active theme's body color when the body has no color override, and changing only
opacity keeps that theme-adaptive color instead of pinning the preview color. Overrides are
**display-only**: they never affect builds, exports, DAGMC/FEM output, or
Export Python. Selection highlighting still uses the shared focus color; in
X-ray mode the ghost opacity wins over the per-body value, and shaded-wireframe
/ edges-only modes keep bodies fully opaque.

When **Color by material** is on (the **Display** group in the Model Outline's
**Document** section, or the `nukeCad.colorByMaterial` setting), bodies without
an explicit appearance color take the deterministic palette color of their
material tag — the same color the native DAGMC viewer uses for that material,
including the muted grey graveyard swatch. The same group shows a compact
material legend (one swatch + tag per distinct body material). An explicit
appearance color always wins, and appearance opacity stays independent of the
material color. The switch is display-only: it never changes the document,
builds, or exports.

## Features

Sketches become solid features through the document toolbar or the **Add**
commands in the Feature Tree:

- **Pad** — extrude a sketch additively into a body. Besides a blind
  length, the end can terminate at the first/last face hit, at a picked
  face, at another body, or through the whole body. A blind pad can extend
  on both sides of the sketch.
  An optional **Draft angle** tapers the extrusion: positive angles shrink
  the profile along the extrusion direction, negative angles expand it
  (blank or `0` = straight walls).
- **Pocket** — extrude a sketch as a cut (requires an existing solid body),
  with the same end conditions and draft angle as pad.
- **Revolve** — revolve a sketch around `X`, `Y`, or `Z` by an angle in `(0, 360]`.
  Besides blind and through-all, the end can terminate at the first/last face
  hit, at a picked face, or at another body: the profile slab then extends
  along the sketch-plane normal to that measured extent.
- **Groove** — revolve-cut (requires an existing solid body), with the same
  end conditions as revolve.
- **Primitive** — place a box, cylinder, sphere, cone, or torus on a datum,
  no sketch required; optionally subtractive (cuts into an existing body).
  Find it in the **Additive** group, the `Q` shortcut bar, command search or
  the Command Palette (**Add Primitive Feature**), or the Feature Tree **Add**
  menu. An additive primitive can start a **New body**; a subtractive one
  needs an existing target body.
- **Sweep** — sweep a sketch section along a 3D curve; optionally
  subtractive (cuts the swept tool out of an existing body).
- **Pipe** — sweep a circular section of a given radius along a 3D curve (no
  sketch required); optionally subtractive.
- **Loft** — join two or more ordered sketch sections into a single solid;
  optionally subtractive.
- **Helical Sweep** — sweep a sketch section along an analytic helix (spring,
  coil, or twisted path); optionally subtractive.
- **Boolean Fuse** — union one or more tool bodies into a target body.
- **Boolean Cut** — subtract one or more tool bodies from a target body.
- **Boolean Common** — intersect a target body with one or more tool bodies.
- **Fillet** — round selected edges of a body.
- **Chamfer** — bevel selected edges with symmetric, two-distance, or
  distance-angle modes.
- **Draft** — taper selected faces by an angle along a pull direction, with
  an optional neutral plane.
- **Shell** — hollow a body by a uniform wall thickness, optionally leaving
  selected faces open.
- **Defeature** — delete selected faces (small holes, logos, and other
  detail to remove before meshing/export). Find it in the **Dress-up** group,
  the `Q` shortcut bar, command search or the Command Palette (**Add
  Defeature Feature**), or the Feature Tree **Add** menu; in its dialog, pick
  the target body and the faces to delete.
- **Move** — rigidly translate a body's accumulated shape by a non-zero
  `dx`/`dy`/`dz` in document units (e.g. lower a frame by entering a
  negative `dz`). Find it
  in the document toolbar's **Dress-up** group (no sketch or edit mode needed):
  the target body arrives pre-selected from the viewport selection, the dialog
  previews the move ghosted, and later features chain through it.
- **Linear Pattern** — replicate a solid-producing feature along `X`, `Y`, or
  `Z`.
- **Circular Pattern** — replicate a solid-producing feature around a global
  axis or a datum axis (including two-point line datums).
- **Mirror** — mirror a solid-producing feature across a coordinate plane or a
  datum plane.
- **Multi-Transform** — chain two pattern/mirror features on the same body.
  Find it in the **Pattern** group, the `Q` shortcut bar, command search or
  the Command Palette (**Add Multi-Transform Feature**), or the Feature Tree
  **Add** menu. It enables once two pattern/mirror features share a body; the
  dialog checks that both sources are on the target body, in document order.
- **Hole** — place a simple, counterbore, countersink, or counterdrill hole
  on a planar face, with optional taper, drill-point angle, a cosmetic
  thread flag, and additional centers on the same face cut with the same
  profile.

### Creating and editing a Pad

1. Select a closed sketch and choose **Pad** in the Additive ribbon section.
   Choose **New body** or an existing **Body** and check its **Body label**.
   When editing a Pad the target is fixed. Use the Feature Tree to rename a body.
2. Choose **Direction**. **Sketch normal** follows the sketch plane. An explicit
   X, Y or Z axis must align with the plane normal.
3. For **Blind**, enter a positive **Length** in the units shown. The diagram
   shows the extent from the sketch. Open **Extent and draft** for **Symmetric**
   or **Two-sided** (half the length on each side) and **Draft angle (°)**.
   Enter an angle strictly between −90° and 90°, or leave it blank for straight walls.
4. For a different **End**, the geometry sets the length. **Up to first** and
   **Up to last** offer an **Up-to body**. For **Up to face**, click **Pick face**
   and select the limiting face in the viewport.
5. For a blind pad, **Adjust in viewport** beside **Length** draws a drag
   handle anchored on the sketch plane normal (or the validated explicit axis)
   with the selected profile center; symmetric and two-sided pads show mirrored
   grips and drag the total length as twice the half-span delta. The handle
   updates the same draft text as typing, shows the unit suffix and precision,
   and is unavailable with a reason for non-blind ends, unresolved/unaligned
   datums, invalid drafts, or transformed instances. Drag updates the guide;
   release keeps the value for further editing, and `Esc` during a drag
   restores the exact pre-drag text, with a second `Esc` leaving adjustment.
   The editor stays visible (an untouched centered dialog moves aside if it
   would cover the handle; drag it back or use **Reset Position**). Only
   **Create** or **Save** commits one Undo entry.
6. For a valid blind pad, enable **Preview**. The status changes from **Building…**
   to **Ready** or explains why the build failed. Correct highlighted fields, then
   choose **Create** or **Save**. **Cancel** discards the draft and preview.

### Pocket, Revolve and Groove editors

**Pocket**, **Revolve** and **Groove** use the same editor layout as the Pad
dialog: a draggable header, the target and primary dimension first, a
schematic diagram with a text equivalent, advanced options below, and an
always-reachable footer with preview status plus **Create** or **Save** and
**Cancel**. **Pocket** shows the target body, sketch, length (blind only) and
direction; change **End** for **Through all**, **Up to first**, **Up to last**
or **Up to face** (pick a limiting face), and expand **Extent and draft** for
symmetric, two-sided and draft angle controls. Blind pockets offer **Adjust in
viewport** on their positive extrusion axis; **Through all** and up-to ends
derive their depth from geometry, so the control is disabled with a reason
rather than guessing a handle. **Revolve** and **Groove** show
the profile, target body (Groove stays on an existing body), axis, angle
(0–360° inclusive) and end condition; the diagram distinguishes a partial arc
from a full revolution. Entering an invalid field keeps the draft open,
focuses the first issue, expands its section, and clears any stale preview;
valid operations that cannot be previewed say why instead of sending a build
request.

### Feature previews

Where available, the **Preview** checkbox ghosts the tentative result in the viewport while
you edit (blind ends and valid inputs only; cuts and dress-ups preview
against the body's current geometry). While Preview is off the dialog shows
**Show the preview in the viewport.**; invalid fields show **Correct the
highlighted fields to preview.**, never a stale Building status. Existing
bodies keep their saved label — the **Label** field appears only when creating
a new body — and a refused creation leaves no temporary body or undo step. When a preview cannot build, its ghost
clears and the dialog says why: an invalid draft names its problem on the
dialog's preview-failure line, and shapes that need the live body (non-blind
ends, subtractive sweep/pipe/loft/helix/primitives, imported bodies) say so
beside the Preview control instead of offering a dead toggle. Dimension-handle drags
use the same draft setter and preview pipeline: input changes immediately cancel pending
ghost requests, pointer moves are coalesced to one update per animation frame, stale
preview results are discarded, and with **Preview** off the guide still follows the drag
without any backend request. A preview build that
fails or times out in the backend likewise clears its ghost. Boolean dialogs ask for a
target body, one or more tool bodies, and whether to keep the tool bodies after
the operation. Tool bodies can also be picked in the viewport: click **Pick in
viewport** in the dialog, then click a body to toggle it as a tool body (hover
highlights the face under the pointer; click it again to remove it). The target
body cannot be its own tool. **Done picking**, `Escape`, or right-click ends
the pick and returns to the dialog; the Tool bodies dropdown stays available
as a fallback and writes the same list. Labels are important because they map to the region manifest: a
labeled body or feature becomes a named volume in `selector_map`, and the
`.regions.json` sidecar can then assign it a material name such as `fuel` or
`clad`. Those material names flow into the DAGMC `.h5m` as `mat:<name>` groups
and into OpenMC Studio on import.

## Dress-up features

Dress-up features modify the existing B-rep of a body after its solid features.
They are available from the document toolbar and the Feature Tree **Add** menu.

### Fillet

1. Select the target body.
2. Click **Pick edges** and select one or more edges in the viewport. Hover
   highlights the candidate edge; click adds it to the list. Remove an edge
   with the button beside its row (keyboard accessible), or switch the target
   body to clear incompatible picks with an explanation. Enable **Tangent
   chain** before picking to add every edge of the same solid that continues
   tangent to the picked edge (15° tolerance), instead of only the clicked edge.
   `Esc` cancels an active pick before closing the editor.
3. Enter a **Radius**. The corner diagram shows the affected edge. **Adjust
   in viewport** draws a labelled radius ruler at the midpoint of the picked
   edge on the fixed pre-preview body with one shared value for all selected
   edges; dragging updates only the radius draft. It explains when preview is
   unavailable instead of offering a dead handle — for example an edit whose
   original pre-fillet edge was already consumed, an ambiguous occurrence, a
   degenerate edge, or a transformed instance.
4. Click **Create** to add the fillet feature. Invalid values focus the first
   field and keep every entered value; a refusal from the model keeps the
   dialog open.

### Chamfer

1. Select the target body and pick edges the same way as fillet, including the
   optional **Tangent chain** expansion for edge picks.
2. Choose a mode:
   - **Symmetric** — one **Distance** applied to both sides of the edge.
   - **Two distances** — two values (`distances[0]` and `distances[1]`).
   - **Distance-angle** — one **Distance** and an **Angle** in degrees
     (strictly between 0° and 90°).
     The diagram changes with the mode to show the two set-backs or the angle.
3. Click **Create**.

### Draft

1. Select the target body.
2. Click **Pick faces** and select the faces to taper.
3. Enter a **Draft angle** in degrees.
4. Set the **Pull direction** vector (the direction along which the faces are
   tapered; the default is `+Z`), and optionally pick a **Neutral plane**.
5. Click **Create**.

### Defeature

1. Select the target body.
2. Click **Pick faces** and select the faces to delete (heals the solid).
3. Click **Create**.

### Shell

1. Select the target body.
2. Choose whether to hollow the entire body or leave selected faces open:
   - **Hollow all faces** — uniform wall thickness everywhere.
   - **Pick faces** — select faces to remove; all remaining faces are offset
     inward by the thickness.
3. Enter a **Thickness**.
4. Click **Create**.

All dress-up targets are stored as `TopologyRef`s — geometric fingerprints of
edges or faces — so the feature remains parametric: if an earlier edit changes
the B-rep, the reference resolver attempts to find the matching entity again and
reports `ambiguous` or `unmatched` status in the Feature Tree if it cannot.

## Patterns

Patterns replicate an existing solid feature (`pad`, `pocket`, `revolve`,
`groove`, `sweep`, `pipe`, `loft`, `helicalSweep`, `primitive`, or an imported
body feature) on the same body. The source feature must be earlier in the
document order, and the pattern feature itself targets the source's body. A
per-instance **Scale** scales each copy about its own center (`1` = unchanged).

### Linear pattern

1. Select the target body.
2. Choose the **Source feature** (the solid-producing feature to replicate).
3. Enter **Count** (total number of occurrences, including the original) and
   **Spacing**.
4. Pick the **Axis** (`X`, `Y`, or `Z`) or a **Datum axis** (two-point line
   datum, or a plane datum normal).
5. Click **Create**.

The first instance is the original source feature; additional instances are
spaced at `k * spacing` along the chosen axis.

### Circular pattern

1. Select the target body and **Source feature**.
2. Enter **Count** and the total **Angle** in degrees (default `360`).
3. Choose the rotation axis:
   - **Global axis** — `X`, `Y`, or `Z` through the origin.
   - **Datum axis** — a datum plane whose normal defines the axis through its
     origin.
4. Click **Create**.

A full `360°` sweep places instances at `k * 360/count` with no duplicate at
`2π`. A partial sweep distributes instances evenly between the start angle and
the sweep angle and requires count ≥ 2.

### Multi-transform

Chain two pattern/mirror features on the same body (the first earlier in
document order): pick both sources and the body. The second transform applies
over the first transform's full instance set.

### Lattice

Replicate a solid feature over a **Rectangular** grid (`rows` × `cols`,
`pitch`, optional second pitch) or a **Hexagonal** ring (`rings`) for fuel
assemblies and blanket modules. Each cell gets a label
(`<prefix>_r<row>c<col>`, previewed live in the dialog) that becomes a DAGMC
group on export, so cells resolve to individual volumes. Overlapping cells
fuse like pattern instances; lattices can themselves be pattern/mirror
sources, but not nested inside another lattice.

## Mirror

1. Select the target body and the **Source feature** to mirror.
2. Choose the mirror plane:
   - **Coordinate plane** — `XY`, `YZ`, or `XZ`.
   - **Datum plane** — any datum in the document.
3. Click **Create**.

The mirrored copy is appended for additive sources
(`pad`/`revolve`/`sweep`/`pipe`/`loft`/`helicalSweep`/imported bodies) or cut for
subtractive sources
(`pocket`/`groove`). Overlapping mirror copies of additive
sources fail with the same clear overlap error as overlapping additive features.

## Hole wizard

The hole wizard places a cylindrical, counterbore, countersink, or
counterdrill hole on a planar face of an existing body.

1. Select the target body.
2. Click **Pick face**; the viewport enters hole face-pick mode. Hover
   highlights candidate faces and a click sets the hole center at the pointer
   position on the face. Right-click or Escape cancels the pick.
3. Choose the **Preset**:
   - **Simple** — straight cylinder.
   - **Counterbore** — cylinder with a larger cylindrical clearance at the top.
   - **Countersink** — cylinder with a conical clearance at the top.
   - **Counterdrill** — stepped cylinder with a flat seat.
4. Enter **Diameter**. For a blind hole, enter **Depth**; omit depth for a
   through-hole. A **Taper angle** widens the mouth; a **Drill-point angle**
   adds a conical tip to blind holes (blank = flat).
5. For counterbore, enter **Counterbore diameter** and **Counterbore depth**.
6. For countersink, enter **Countersink diameter** and **Countersink angle**.
7. For counterdrill, enter **Counterdrill diameter** and **Counterdrill depth**.
8. A **Thread** preset: **None**, **Cosmetic** (stored for downstream use
   without modeling threads), or **Modeled** (cuts a real ISO thread into a
   simple blind hole; counterbore/taper combinations are rejected).
9. Optionally add **Additional centers** on the same face: **Add center**
   appends an editable `[u, v]` row, or **Pick additional point** clicks the
   next center directly on the placement face. Every listed center is cut
   with the same diameter, depth, and expansions; a center that misses the
   body fails the feature naming its index.
10. Click **Create**.

The placement face is stored as a `TopologyRef`, so the hole survives parametric
edits that reshape the body as long as the resolver can still identify the face.

## Sweep and pipe

Sweep and pipe solidify a section swept along a 3D curve (see
[3D curves](#3d-curves)). By default they are additive: they can start a new
body or fuse into an existing one. With **Subtractive** checked, the swept
tool instead cuts an existing body (a disjoint tool fails like a pocket),
and patterns and mirror replicate them like any other solid feature —
subtractive instances cut.

### Sweep

1. Select a closed sketch — it becomes the section profile.
2. Choose the **Path curve** from the dropdown, or click **Pick in viewport**
   and click a curve directly. Hover highlights the candidate curve; right-click
   or Escape cancels the pick.
3. Choose the **Orientation**:
   - **Frenet** — the section frame follows the path (default).
   - **Fixed binormal** — locks the section's binormal to a fixed `[x, y, z]`
     vector you provide; useful when the Frenet frame would twist on planar or
     gently curving paths.
4. Optionally check **Subtractive** to cut the swept tool out of the target
   body instead of adding it (needs an existing body; no ghost preview).
5. Optionally enable **Preview** to ghost the swept solid in the viewport while
   you edit. The preview builds the tentative feature through the normal
   geometry pipeline, so it shows exactly the shape the feature adds.
6. Click **Create**.

The section is automatically repositioned to the path start, oriented by the
path tangent; the sketch plane itself only defines the section shape.

### Pipe

Pipe is a sweep with a circular section — no sketch needed.

1. Choose the **Path curve** (dropdown or viewport pick).
2. Enter the **Radius**.
3. Choose the **Orientation** as for sweep.
4. Optionally check **Subtractive** to cut instead of add.
5. Click **Create**.

### Coil sweep

**Add Coil Sweep Feature** (Additive ribbon or command search) sweeps a
rectangular section along a document curve. Pick the path curve, then set:

- **Width** and **height** of the rectangle.
- **Tilt** — rotates the section out of the tangent-normal plane (`-89..89°`).
- **Twist** — rotates the section progressively around the tangent from start
  to end.
- **Stations** — loft resolution (`8..720`, default 60).

Coil sweeps need no sketch and work as pattern, mirror, and lattice sources and
as assembly bodies. Optionally enable **Preview** to ghost the swept solid in
the viewport while you edit. For circular sections use **Pipe**; for a sketch
section use **Sweep**.

## Loft and helical sweep

Loft and helical sweep build solids without a document curve: a loft joins
ordered sketch sections, and a helical sweep derives its path from parameters.
Both are additive by default (they can start a new body or fuse into an
existing one) and can be replicated by patterns and mirror like any other
solid feature. Both also accept a **Subtractive** option that cuts the tool
out of an existing body instead.

### Loft

A loft joins two or more sketch sections into a single solid. Unlike sweep,
the sections are used **as positioned** on their datum planes — sketch on an
offset datum to place that section in space.

1. Click **Loft** in the Additive toolbar group (no sketch selection needed).
2. Build the ordered **Sections** list: pick document sketches from the
   **Add section…** dropdown, remove a row with its × button, and reorder
   sections with the up/down buttons. Sections are joined in list order.
3. Choose the skin:
   - unchecked (default) — a smooth skin blends between the sections.
   - **Ruled** — a straight skin runs between the sections; it requires
     compatible profiles (matching vertex counts) and fails with a clear
     error otherwise — try the smooth skin.
4. Optionally check **Subtractive** to cut the lofted tool out of the target
   body instead of adding it (needs an existing body; no ghost preview).
5. Choose the target body (**New body** or an existing one) and click
   **Create**.

Each section must be a single closed profile without inner loops (a sketch
with holes fails with a named error). A section-sketch edit dirties the loft
exactly like a sketch edit dirties a pad, and a sketch used as a section
cannot be deleted until the loft is removed.

Optionally enable **Preview** to ghost the lofted solid in the viewport while
you edit. The preview builds the tentative feature — all section sketches plus
the draft loft — through the normal geometry pipeline.

### Helical Sweep

A helical sweep sweeps a sketch section along an analytic helix — springs,
coils, or twisted paths — generated from parameters rather than a document
curve.

1. Select a closed sketch — it becomes the section profile.
2. Click **Helical Sweep** in the Additive toolbar group.
3. Choose the helix **Axis** (`X`, `Y`, or `Z` through the origin).
4. Enter **Start radius** (distance from the axis to the helix start),
   **Pitch** (axial rise per turn), and **Turns**. The swept height is
   `pitch × turns`.
5. Optionally check **Left-handed** to flip the winding direction.
6. Choose the **Orientation**:
   - **Fixed binormal** (default) — the section keeps its attitude like a
     stretched spring (no roll); the binormal vector is prefilled to the axis
     direction and can be edited.
   - **Frenet** — the section frame follows the helix, twisting the profile
     along the path.
7. Optionally enable **Preview** to ghost the swept solid while you edit.
8. Click **Create**.

The section is automatically repositioned to the helix start; like sweep, a
section wider than the coil radius fails with the self-intersection error.

## 3D curves

Curves are lightweight 3D polylines stored in the `.nuke-cad` document. They are
useful for centerlines, coil paths, or any geometry that is not a solid body but
needs to be visualized and exported.

### Adding and editing curves

1. Open the Feature Tree and click the **+** button in the **CURVES** section
   header.
2. In the curve dialog, choose the source type:
   - **Points** — paste or type an explicit list of `[x, y, z]` samples, or
     **Load from file** to read them from a CSV/whitespace-separated text file.
   - **Parametric** — enter expressions for `x(t)`, `y(t)`, and `z(t)`, plus the
     `t` range and sample count. The expression editor supports the same
     arithmetic, functions, and constants used elsewhere in Nuke CAD
     (`+ - * / ^`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `sqrt`, `abs`,
     `exp`, `log`, `min`, `max`, `pi`, `e`) and resolves document parameters by
     name. When the document declares `units` (`mm`/`cm`/`m`), expressions may
     carry units (`10mm`, `1cm`) and each coordinate coerces to the document
     unit; without declared units, unit syntax is rejected.
   - **Fourier** — enter the toroidal mode number `nfp`, harmonic order, and
     cos/sin coefficients for each spatial axis. The series is sampled uniformly
     over `[0, 2π)`.
3. Click **OK**. The curve is resampled from the source recipe and added to the
   document.

### Curve behavior

- Curves appear in the Feature Tree under the **CURVES** section. Selecting a
  curve highlights its polyline in the viewport.
- You can rename or delete a curve from its row in the Feature Tree.
- Curves are independent of solid bodies: they do not participate in boolean
  operations or feature dependencies.
- A curve whose last sample meets the first is built as a closed periodic
  wire; parametric and Fourier loops close automatically, while a points list
  closes by repeating the first point at the end.
- **Export as Python** writes each curve as a `bd.Spline` call over its sample
  points.
- The geometry service builds a B-spline wire for each curve and includes it in
  the tessellation output, so curves render in the viewport even when the
  document contains no solid bodies.

## Feature tree

Reopening the CAD viewport restores the active model and re-opens the Feature
Tree and Model Outline panels. Both panels are also available as **Feature
Tree** and **Model Outline** buttons in the Inspect ribbon and command search.
When the Feature Tree, Model Outline, or BOM has nothing to show, its empty
card offers **New CAD Document** and/or **Open CAD Viewport** so the next step
is one click away. Feature Tree and Model Outline rows and section headers
are keyboard-operable like the BOM's: Tab to a row and press Enter or Space
to activate it exactly like a click (in the Model Outline, Ctrl/Cmd+Enter or
Space adds to the selection), and section headers collapse/expand the same
way.

### Finding items in the Feature Tree

Use **Search tree…** to find a name, ID, feature type, target body or material
tag. For example, searching for `fuel` in the pincell finds its sketch, body
and Pad. Matching sections expand automatically. The count includes every
matching row. Filtering keeps your current selection and model unchanged.

Choose **Failed**, **Stale** or **Suppressed** to limit results to features.
The Built checkmark also covers geometry restored from the cache.
**Stale** includes features with no build result. Suppression is independent
of build status. Choose **All** to search every section. Press `Esc` in the
search field to clear the text or **Reset filters** to restore the full tree
and its previous section layout.

Right-click a solid and choose **Find in Feature Tree** to focus its feature.
If filters hide it, the tree pauses filtering. **Return to results** restores
the search. Links from Model Outline parameter uses also reveal the target
sketch, curve or feature by kind and ID, pausing filters without clearing them
and selecting the row; a missing target explains that the item is no longer in
the document. Use `↑` and `↓` to move focus between rows and headers, `←` and
`→` to close and open a section, and `Enter` or `Space` to activate a control.

The tree has five main sections. Assemblies also show **Instances** and **Mates**.

- **Datums** — XY, YZ, XZ, and any offset, midplane, three-point, or face datum planes.
- **Sketches** — one row per sketch; click to select, click the edit button to
  re-enter sketch mode.
- **Curves** — one row per standalone 3D curve; edit, rename, or delete curves here.
- **Bodies** — one row per body; click to select (the body's solids highlight
  in the viewport), double-click the name (or click the edit button) to
  rename. New bodies are added from the document toolbar.
- **Features** — one row per feature in build order, showing its target body and
  (for booleans) the target/tool bodies. Clicking a feature highlights its
  body's solids in the viewport. Status markers from the last rebuild
  (`built`, `stale`, or `failed`) and reference-resolution badges when
  topological references are ambiguous or unmatched. Use the pencil to edit
  parameters. Imported features show their source file instead. Open **More
  actions** (`…`) for **Rename**, **Suppress** or **Unsuppress**, **Move up**,
  **Move down** and **Delete**. Clear all filters before reordering. Press
  `Esc` to close the menu and return focus to its button.

### Editing a feature

To change an existing feature's parameters instead of deleting and recreating
it, use any of:

- The feature tree row's **edit parameters** pencil — the feature dialog
  reopens prefilled with the feature's current parameters (target/tool bodies
  for booleans, edges/faces for dress-ups, sections for lofts); confirming
  updates the feature and rebuilds.

![CAD Feature Tree with a built pincell body and the Edit Pad feature dialog open](images/feature-tree.png)

_The Feature Tree lists datums, sketches, curves, bodies, and features; the pencil on a feature row reopens its parameter dialog with the current values._

- The **Edit Feature** command in the Command Palette — it edits the feature
  currently selected in the Feature Tree (select a row first).
- The **viewport context menu** (below) — right-click the solid and choose
  **Edit Feature…**.

Feature dialogs float: drag them by their header to move them out of the
model's way, and double-click (or right-click) the header to snap them back to
the center.

Suppressed features are omitted from the build and mark downstream features as
stale. Deleting a feature with no dependents removes it immediately. Deleting a
feature with dependents shows **Delete N features?** with the selected feature
listed separately, then every affected dependent in document order with its
name, type, short ID and cause such as **Uses Pad A**; **Cancel** takes initial
focus, **Delete N features** performs the cascade, and the dialog explains
**Undo restores these features in this document.** If the document changes
before you confirm, the old confirmation is rejected with **The model changed.
Review the features again.** Reordering with the up/down arrows preserves the
`dependsOn` precedence rule; invalid moves are rejected with a clear error.

### AI edit review

When NukeAI proposes a feature-parameter change, a sketch-dimension change, a topology-impact change, an import, or an
assembly placement and **Nuke CAD: AI Authoring** is enabled, the **CAD Edit Review** panel opens beside the viewport.
It shows the target document, the before/after values, and the solid/face/triangle/bounding-box impact.
A sketch proposal also names the target sketch, the affected-sketch count, every parameter/dimension row, and the solver
status (DOF, conflicting and redundant constraints). A dimension bound to a document parameter cascades, so one row
updates the parameter and the panel lists every affected dimension; a literal dimension edits only its sketch.

A topology proposal adds a **Region impact** section with added, removed, and changed solids, named regions, and the
status of references from the saved active OpenMC project. Region impact follows DAGMC group and material identity, so
review it even when the build succeeds. Tick **I understand the solid and region impact** to enable **Apply**; a
removed region still referenced by OpenMC shows **Blocked by OpenMC** and keeps Apply disabled, and an unsaved project
is shown as not checked and still requires the acknowledgement. Apply changes only the CAD document and never rewrites
the OpenMC project.

An import proposal shows the source path, format, hash, size, units, selected solids, one-body or per-solid strategy,
label, material, and self-contained warning. It builds no candidate geometry, so there is no ghost for an import; the
plan is the review. Apply re-inspects the source, rejects a stale hash, size, selection, or plan, and adds the bodies in
one commit.

An assembly placement proposal lists each instance action (add, remove, or set placement) with its before and after
position, orientation, and matrix, plus the BOM count delta and exact overlap warnings. When the document sets
`overlapCheck: false`, the panel says overlap checks are disabled instead of reporting a clean result. A removal that
loses the last instance of a labeled embedded body adds the **Region impact** section and the acknowledgement checkbox;
a saved OpenMC reference to the removed group or material shows **Blocked by OpenMC**. Adding an instance or changing a
placement never requires acknowledgement. Repeated body ids make the ghost approximate, and the panel says so.

The viewport overlays a feature, sketch, topology, or assembly candidate as a translucent ghost; changed solids use a
warmer accent, and the real model is untouched. **Apply** confirms and writes the change, **Dismiss** discards it, and
**Undo** restores the previous parameters, the parameter plus all affected sketches, the exact previous feature
parameters, the previous assembly instances, or (for an import) removes the added bodies and import features for the
current session.
Open the panel manually with **Open CAD Edit Review** in the Command Palette, the **Tools → CAD → Panels** menu, or the Nuke Tools
sidebar.

Creating a new document from a parametric component is the exception. It has no
before-model, so it never opens **CAD Edit Review** and never draws a ghost.
NukeAI shows the resolved parameter rows and the preview build in the chat
card; **Apply** asks where to save the new `.nuke-cad`, writes it, and offers
**Undo**.

### AI script authoring

AI script authoring edits the active **saved `.py` model** and is default-off. Open the script in the editor and run
**Open Active Python Model in CAD** to load it into the viewport. NukeAI chat and the non-script CAD tools remain
cross-platform; this sandboxed script flow is Linux-only. It needs both **Nuke CAD: AI Authoring**
and the workspace setting **Nuke CAD: Script Authoring**, and it runs only on Linux with bubblewrap and libseccomp; macOS,
Windows, and environments without a working user namespace or libseccomp report script authoring unavailable. There is no
unsandboxed fallback.

1. NukeAI inspects the script first. Inspecting asks for confirmation and returns the text, hash, imports, and whether
   the script assigns a top-level `model`; the script text is sent to the configured model provider.
2. The preview sends the exact base hash and the complete replacement script. It runs in a sandbox with no network and
   no workspace access, a read-only source, and time, memory, process, and file-size limits. The **CAD Edit Review** panel
   shows the unified diff, imports, sandbox engine/version/userns/seccomp and limits, build counts, duration, exit code, and audit id. The
   preview publishes no ghost, writes nothing, and discards its sandbox artifacts. The chat card has no Apply action.
3. Apply is panel-only: the panel holds a hidden approval nonce, confirms that the script file will be overwritten, and
   keeps a hidden backup for **Undo**. NukeAI cannot apply a script from chat.

While both switches are on and a `.py` model is active, the viewport shows a persistent banner that preview is sandboxed
with no network or workspace access and that Apply overwrites the script with a backup.

After apply, the model is marked sandboxed: later `.py` rebuilds use the same sandbox, and DAGMC/FEM export stays blocked
until a later review removes the marking. Every build loads a libseccomp BPF denylist inside bubblewrap that blocks
network, namespace/mount, tracing, BPF, keyring, module, io_uring, process-memory, and `seccomp` syscalls, and forces
`clone3` to `ENOSYS`; a host without libseccomp reports script authoring unavailable. The filter is a denylist, so kernel
and bubblewrap correctness still matter. See [Safe Edits](../../../nuke-ai/docs/user/safe-edits.md) for the full warning list.

### Reference repair

Topological references sometimes become ambiguous or unmatched after a parametric
edit. The feature tree shows an **ambiguous** or **unmatched** badge; click the
badge to open the repair popover. It lists the current fingerprint and the top
scoring candidate(s) from the rebuilt B-rep — unmatched references also offer up
to three best candidates. Focusing or hovering a candidate (including by keyboard)
highlights its matched face or edge in the viewport with a distinct transient
overlay; moving between rows swaps the highlight, and leaving, pressing `Esc`,
closing the popover, hiding/sectioning the target, editing the document, or
rebuilding clears it. `Esc` closes the focused popover even when a workbench
keybinding would otherwise consume it. This preview never changes the selection
or document.
Picking a candidate updates the reference fingerprint in place and triggers a
rebuild so you can verify the repair; **Apply** rechecks the build/revision and
refuses a stale candidate. When the current tessellation cannot prove a unique
match, the popover says **Preview unavailable for this build** while textual
repair remains available; candidate IDs are never guessed from ordinals.

### Export as Python

The document toolbar and feature tree header both offer **Export as Python**.
This writes a one-way, deterministic build123d-style script from the current
`.nuke-cad` document: parameters become module-level variables, sketches become
builder functions, and features are emitted in dependency order. Topology-
reference-dependent items (face datums, external geometry, fillet/chamfer edges,
draft/shell faces, and hole placement faces) are emitted as clearly marked
`# TODO(manual):` comments so nothing is silently dropped. The export is not
round-trippable; it is intended as readable output for downstream editing.

Imported bodies are exported as runnable `_import_body(...)` /
`_place_import(...)` calls: the source is resolved beside the script, its
SHA-256 and size are checked, the same 1-based solids are selected, and the
source unit/placement is applied. Grounded assemblies always get the placement
helper and a final `model` compound, so a W7-X generator export runs directly
in the script pipeline.

### CAD and DAGMC export

Every document build also writes `<document>.step` beside the `.nuke-cad`
(assembly STEP keeps one product per instance), so `w7x-generator.step` is the
exact placed CAD export. A tessellation cache hit reuses an unchanged STEP
(matching its `.step.key` sidecar) instead of rewriting it. DAGMC `.h5m` is
an export build, not the viewport's
display build: run `geometry_service.py <document.nuke-cad> --from-document
--no-mesh --tolerance 0.01 --no-auto-tolerance` (DAGMC is enabled by default)
or use the script/export pipeline, then choose **Tools → OpenMC Studio →
Project → Import from nuke-cad...** and select the `.h5m` with its sibling
`.regions.json`.

Large W7-X assemblies take much longer to imprint than the display build; this
is a one-time export. Reuse a matching existing `.h5m` instead of re-running it
after every edit. The thin gap/firstwall/vessel shells need the fine tolerance:
the default auto-adjust would relax it to `diagonal/200` (about 0.12 m on
W7-X), which under-resolves those layers and makes a transport mesh lose
particles.

## Document section

The top of the **Model Outline** carries a collapsible **Document** section for
`.nuke-cad` documents (the gear header's hover title still reads "Document
settings"). It summarizes the open document and is read-only apart from the
units, display-precision, and display-only coloring choices:

- **Units** — the same `Unitless`/`mm`/`cm`/`m` choice as the document
  toolbar. Declared units tag future numeric inputs only; changing them never
  rescales existing parameters, curves, or sketch coordinates.
- **Precision** — maximum decimal places for readouts, split into length
  (default 2) and angle (default 1), each 0–6. Values are rounded and trailing
  zeros stay trimmed, so the defaults read `5` and `45.5°` rather than `5.00`
  and `45.50°`. The setting applies to viewport measurement labels, the
  Measurements popover, and the Model Outline's property/table readouts; it
  never changes geometry or exports. The same values live in the
  `nukeCad.lengthDecimals` / `nukeCad.angleDecimals` settings.
- **Parameters** — the number of document parameters. Edit them in the
  [Parameters spreadsheet](#parameters-spreadsheet) below.
- **Display** — a `DISPLAY` subhead for the display-only material coloring.
  **Color by material** colors each body from its material tag with the shared
  deterministic palette (the same swatch the native viewers use for DAGMC
  color-by). Untagged bodies keep the theme body color, and an explicit
  per-body appearance color still wins. The switch is display-only: no
  rebuild, no document or export change. The same setting is
  `nukeCad.colorByMaterial` (off by default). While the switch is on, a
  compact **material legend** lists each distinct body material (up to eight,
  case-insensitive duplicates collapsed to the first spelling) with its
  viewport swatch; with no tagged body it reads **No material tags yet**. The
  legend is hidden while the switch is off.
- **Design Properties** — the document **Name**, its **Source** (the model
  file, or `In-memory document` when unsaved), the **Bodies** count, and the
  **Schema** version.

## Parameters spreadsheet

The **Model Outline** panel carries a **Parameters** section for `.nuke-cad`
documents: a sortable table of `{name, value, unit, used-by}` rows over the
document parameters. The unit column shows the declared document unit (`—`
when the document is unit-less); parameters are plain numbers in that unit.

- Click a value to edit it in place. Values accept plain numbers or
  expressions over the other parameters (`width * 2 + 1`), evaluated with the
  same expression parser as curve sources — there is no new syntax to learn.
  Invalid input shows the validator reason inline (unknown name, syntax
  error, division by zero) and never commits. On documents with a declared
  unit, unit literals coerce to that unit (`10mm`→10 in a `mm` document);
  unit-less documents accept plain numbers only.
- The **Used by** column counts everything a rename-free edit would rebuild:
  sketches referencing the parameter (driving-dimension bindings and
  parameter-valued constraints), curve expressions naming it, the features
  consuming those sketches/curves, and their transitive dependents through
  the feature graph. Click or activate the count (for example **4 uses**) to
  expand an inline list below the row summarizing **4 uses in 3 items**,
  grouped once per sketch, curve or downstream feature with each dimension or
  expression beneath it. Each item offers **Show in Feature Tree**, which
  reveals and selects the target without editing, solving, committing or
  rebuilding anything; unused parameters keep a quiet `—`. Only one parameter
  expands at a time; `Esc` closes the list and returns focus to its trigger.
- Add rows with the name/value footer; delete rows with the per-row button.
  Adding a duplicate name is rejected, and deleting a referenced parameter is
  rejected with the referrer list — unbind the dimension, rewrite the curve
  expression, or delete the configuration that snapshots it first, the same
  way deleting a referenced sketch works.
- Editing a value re-solves every sketch referencing it and re-samples every
  parametric curve naming it, in the same single undo step as the value
  itself — geometry never lags the spreadsheet. If the new value cannot be
  solved or a curve cannot be re-sampled, nothing commits and the reason
  shows inline under the row.
- Edits write through the normal document mutation path: schema validation,
  snapshot undo/redo, and rebuild scheduling all behave exactly like any
  other edit (`auto` rebuilds immediately, `manual` marks the model stale
  until **Rebuild CAD Geometry** runs).

### Configurations

Below the parameter table, the **Configurations** block stores named sets of
parameter values in the document (for example `Small` and `Big` variants of
one part):

- **Save current as…** snapshots the current effective values under a name
  you type and makes the new set active. Saving changes no values by itself.
- The list marks the **active** configuration. While one is active, editing
  parameters in the spreadsheet updates the active set too, so it always
  tracks the values you are working with; switching away and back restores
  them.
- **Switch** applies another set over the current values (parameters the set
  does not name keep their values), re-solves referencing sketches, and
  re-samples referencing curves — all in one undo step, exactly like a
  spreadsheet edit. One **Undo** restores the previous values, geometry, and
  active set together.
- The trash button deletes a configuration. The active one cannot be deleted
  (switch to another set first; its tooltip says so). Deleting the last
  configuration removes the block entirely, leaving the plain parameter table
  you had before.
- A document with no configurations behaves exactly as before: the parameter
  table is the whole story.

The panel header's **BOM** button exports a bill of materials as CSV
(`instance/body, label, material, volume`): one row per built solid from the
per-solid summaries, joined with manifest labels and materials (in-CAD body
tags fill gaps until the next export picks them up). Assembly documents keep
their `<instance>/<label>` selector keys in the first column. This is a
spreadsheet export, not a stored object — the BOM always derives from the
current build.

## Assemblies

An assembly instantiates parts — bodies of the same document, other
`.nuke-cad` documents, or STEP/IGES/BREP files — and positions them with
mates between named connector frames.

**Import CAD…** on either empty-state card (and **Import CAD as Assembly…** in
the Document ribbon or command search) wraps an external STEP/STP/IGES/IGS/BREP
file in one step: pick the CAD file, confirm where the `.nuke-cad` lives when
needed, and the file appears as a grounded instance in the Assembly card. An
open document is saved in place; a new document is created at the chosen path.
The first instance is grounded automatically so the import builds and renders
immediately. The instance stores a document-relative path when the file is in
or below the document folder (`./model.step`, `./sub/model.step`) and an
absolute path otherwise, so keep external parts with the document when moving
or sharing it. The two W7-X examples are the exception: they download or copy
the STEP into `<document-stem>.parts/` first and store a relative path, making
the saved project folder self-contained. For editable bodies instead of a
frozen instance, use **Import CAD as Body…** (see [Bodies](#bodies)).

1. Add an **Instance** for each part (same-document body, document path, or
   CAD file path).
2. Add **Connectors** (named frames) on the instances to join.
3. Add a **Mate** between two connectors (one mate per part pair); the mate
   type sets which degrees of freedom stay free (shown as a hint).
4. **Ground** exactly one instance; mates solve outward from ground in
   closed form. Ungrounded, unmated instances keep their stored placement.

The **Assembly** card sits under the document toolbar. For a model with no
instances, choose **Add Instance** to open the card and focus **Part**. A
document with instances opens with the card expanded.

Enter a source such as `body:<id>` for a body in this document,
`./bracket.nuke-cad` for another document, or a STEP, IGES or BREP file path.
Press Enter or choose **Add Instance**. This button stays disabled until you
enter a source. **Mate…** appears after you add the first instance.

Use the chevron to collapse the card. Reopen it with the chevron or, when
empty, **Add Instance**. Collapsing preserves your typed source. Drag the
header to move the card. Double-click or right-click it to reset its position.

The **BOM** panel (`CAD → BOM` in the Nuke Tools sidebar) lists instance, part source, mate
type, and DOF contribution; clicking a row selects the instance in the
viewport. Rows are keyboard-selectable with Enter or Space. Assembly STEP
export keeps one product per instance; DAGMC export imprints the placed solids
(overlap stays a warning — assemblies overlap intentionally).

With **Nuke CAD: AI Authoring** on, NukeAI can place existing instances without
touching the assembly structure. On a saved, grounded assembly it can add an
instance from an existing `body:<id>` or reuse an existing part, remove a
non-grounded embedded instance that has no connector or mate while keeping at
least one instance, or set the position and unit quaternion of a grounded or
unmated instance. It cannot create an assembly from a single part, change
grounding, add or edit mates and connectors, add a new external source, replace
a part, change an existing instance's scale, or rename an instance. The preview
runs a real candidate build and reports placement rows, the BOM count delta,
exact overlap warnings, and the `overlapCheck: false` disclosure. Only removing
the last instance of a labeled embedded body requires a region acknowledgement,
and a saved OpenMC reference to its group or material blocks Apply. Apply commits
one assembly batch, rebuilds, and offers **Undo**; see [AI edit review](#ai-edit-review).

### W7-X generator (parametric)

The **W7-X generator (parametric)** example card and the **Create W7-X
Generator…** command build the validated five-module device from the same
MIT-licensed reference STEP. The card offers download or local copy; the command
opens the file picker. Both ask for a destination (default
`w7x-generator.nuke-cad`), verify the STEP against the committed inventory,
then create 15 imported bodies — 10 exact coil shapes plus plasma, gap,
firstwall, blanket, and vessel — and place 55 assembly instances: 50 coils
(10 shapes × 5 modules at 72° steps) plus 5 shells. The first build takes about
25 s at a 0.1 display tolerance.

The coil bodies are editable like any imported body, and editing one updates
all five of its module instances because they reference `body:<id>`. The
generator is valid-only: it always builds 5 modules / 50 coils and offers no
module-count control; that is the physically valid W7-X. The full W7-X
reference card remains the single frozen STEP assembly.

### W7-X coil-count study (experimental)

**Create W7-X Coil Study…** (Document ribbon or command search) builds the same
15 imported bodies as a 4-, 5-, or 6-module study, with 40/50/60 coil instances
plus the five shells. Pick a local reference STEP, choose the destination, then
choose the module count in the study dialog. The dialog reports the measured
module pitch, module span, uncovered sector or overlap, minimum adjacent coil
clearance, and coil/coil and coil/shell intersection volumes.

These layouts are design studies, not W7-X configurations. Four modules leave a
24.66° uncovered sector and drive the shifted coils through every shell; six
modules overlap adjacent modules by 5.34° and produce coil/coil interference.
Only five modules is valid. A study document carries a persistent banner with
the measured summary and **Simulation export disabled**; DAGMC and FEM mesh
export are rejected by the backend, while display builds and STEP export still
work. Use the valid five-module generator for simulation-ready geometry.

### W7-X coil shape study (native, experimental)

The **W7-X coil shape study (native)** card and **Create W7-X Coil Shape
Study…** command build a self-contained editable device without the 47 MB STEP:
10 native coil-sweep bodies across the five valid modules (50 instances). The
dialog sets section width/height (default 0.37 m), section tilt (8.6°), twist,
and stations (60). Each body is a normal **Coil Sweep** feature, so editing its
width, height, tilt, twist, or path updates all five module instances.

The native sweeps approximate the reference B-reps (about 0.55% total volume
at defaults, with per-coil deviations under ~1.1%). The document carries a
persistent **Approximate coils** banner and blocks DAGMC/FEM export. Use the
imported-body generator when exact reference geometry is required, and the
coil-count study when comparing 4/5/6 modules.

## Materials

A Feature Tree body row carries a **tag button**: enter a bare material name
(`UO2`, never `mat:`-prefixed) to tag the body. Tags merge into the region
manifest on every build and persist `<stem>.regions.json` beside the
document, so **Import from nuke-cad...** in OpenMC Studio resolves them to
placeholder materials automatically. An explicit sidecar entry for the same
body always wins over the tag. Tagging never triggers a rebuild and is fully
undo-covered. DAGMC group names stay label-based; the material travels
through the sidecar link.

## Drawings

**Open Drawing Sheet** (**Tools → CAD → Panels → Drawing Sheet**) opens the drawing workspace
for the current document:

1. Choose a sheet size (A5/A4/A3/A2, landscape or portrait) and a front/top/right
   base view on the empty workspace. The first sheet can also be created from
   the toolbar.
2. The toolbar groups sheet, view, dimension, and output actions: add base,
   projected, section, or detail views, **Pick in viewport** for dimensions,
   **Save**, **Refresh**, and **SVG**/**DXF**/**PDF** export.
3. The sheet is rendered as a framed drawing with a title block. Use the
   zoom controls, mouse wheel (zooms toward the pointer), or middle/Alt/Space
   left-drag to pan; **Fit sheet** resets the view. Grid and 5 mm snapping have
   their own toggles.
4. The right inspector lists the sheet, the selected view, its scale,
   hidden-line toggle, delete actions, all views, and all dimensions. Each
   dimension row has a show/hide eye: hiding keeps the dimension in the list and
   in the document but omits its annotation from SVG, DXF, and PDF output, so it
   is never a delete. The title block is a fixed template and is read-only. **Fit**
   chooses a standard scale for the selected view from its linework; a new
   base view that would sit as a dot at 1:1 auto-fits once. The status bar
   shows the selected view's kind, scale, and linework extent.
5. Drag views by their label or anywhere in their body area (5 mm snap when
   enabled); projected views stay aligned to their parent. Right-click a view
   for **Fit view**, hidden-line toggle, standard scales, **Scale…**, and
   **Delete view**; right-click blank paper for **Fit sheet**,
   **Add base view**, grid/frame/snap toggles, **Refresh linework**,
   **Export SVG/DXF/PDF**, and **Delete sheet**. Double-click a view to fit it.
   Dimensions stay associative — they recompute from the 3D model on every
   build and flag `stale` when their reference breaks.

Drawing edits are saved before the linework is rebuilt, so the HLR service
always reads the current sheet. A grounded assembly is drawn in its placed
configuration, not as the unplaced source bodies. If an imported source file
changed, the build reports the import hash error; use **Refresh imports** in the
error notice (or run **Refresh Import Sources**) before rebuilding the sheet.
Export SVG (native), DXF (visible/hidden/section/dimension layers), or PDF
from the sheet. The PDF is a single page at the sheet's true paper size —
landscape or portrait — with the same linework, hatching, center marks, and
dimension labels as the SVG. Switching a sheet between landscape and portrait
(or between paper sizes A5–A2) is available in the inspector's **Size** control; a switch that
would strand a view outside the new sheet is refused until the view moves.

NukeAI can adjust an existing sheet when **Nuke CAD: AI Authoring** is on:
switch the sheet size (A5/A4/A3/A2 in either orientation), change a view's scale or hidden-line
display, or hide/show a dimension. It never adds or deletes a sheet, view, or
dimension, never moves a view, never edits the title block, and never changes
geometry. Shrinking A3 to A4 is refused when a view would fall outside A4. The
preview is a plan in the **CAD Edit Review** panel, not a ghost; apply writes a
backup, commits one drawing batch, opens and refreshes this sheet, and offers
**Undo**. Hidden dimensions stay in the inspector list; both apply and undo
refresh the drawing without rebuilding the model.

## Undo and redo

The document toolbar offers **Undo** (`Ctrl+Z`) and **Redo** (`Ctrl+Shift+Z`
/ `Ctrl+Y`) over committed document changes (depth 100). The ribbon captions
stay short **Undo** and **Redo**, while their tooltips, menu labels, command
search results and accessible names name the next step — for example **Undo
Create Pad**, **Redo Change radius**, **Undo Move 3 sketch entities** or
**Undo Delete Pad A and 2 dependents**. A cascading delete is one step.
Creating an additive feature with a new body is also one step: Undo removes
the generated feature and body together while keeping the sketch; an
explicitly added body stays a separate undo step.
Inside sketch mode, undo/redo are session-local: the same chords (plus the
sketch toolbar's Undo/Redo buttons, named for the next sketch action) step
through individual tools, drags, constraints, dimensions, parameters, and
transforms without touching document history. Adding or
removing external geometry is also undoable, and the projected dashed geometry
refreshes with the restored state. Finishing the sketch is one document-level
step. Undo and redo rebuild exactly like a normal edit.

## Save and rebuild

- **Save CAD Document** writes the JSON file. Saving does not rebuild. Saves are
  snapshot-guarded: if the document changes while a Save As dialog or write is
  pending, the file may contain that earlier snapshot, but the newer edits,
  URI, dirty state, recent-model order, and build stay with the current
  document and you are told what happened. A failed or cancelled save changes
  nothing.
- **Switching models safely** — creating a blank/template/sample/component
  document, opening a native, STEP/BREP or Python model from the picker,
  welcome card, recent list, explorer, or command, importing, restoring a
  recovery copy, or replacing a built model all confirm before replacing work.
  If a sketch or feature editor is open, return to it or explicitly discard the
  live session first; if the document has unsaved edits, the dialog offers
  **Save and continue**, **Discard changes**, or **Cancel** (initial focus).
  Cancelling Save As or a cancelled/failed dialog cancels the switch and
  preserves Undo, history, camera, selection, and the current document.
  Malformed target documents fail validation before any prompt or replacement.
  Component and example documents write their destination before replacing the
  current model; a failed write keeps your current work unchanged. Closing the
  CAD viewport while a sketch or feature editor is open also prompts: return to
  it or discard the live session (the document itself stays available).
  Cancelled file pickers leave the current model and in-flight state intact.
  Reopening the same dirty file never silently reloads it; clean unchanged
  documents switch directly.
- **Local recovery copies** (opt-in): enable workspace setting **Nuke CAD: Keep
  local recovery** (`nukeCad.keepLocalRecovery`, default off) to store unsaved
  CAD drafts in this workspace's device/browser-profile IndexedDB. Captures
  cover committed unsaved document edits and stable completed sketch work, at
  a 1 s idle delay/5 s maximum interval, with 8 MiB per record, five drafts and
  32 MiB per workspace, and 7-day retention. Hidden sets, undo stacks, previews,
  tessellation, script text, credentials, and partial drags/field text are not
  stored, and recovery content never enters recent models, preferences, logs,
  or source files. When drafts exist, the no-document welcome card shows
  **Recover unsaved work** above recent models with the draft name, time,
  saved/untitled origin, and workspace scope; if a model has already reopened,
  a nonblocking notification points to **Recover CAD Drafts** instead of
  interrupting it. **Recover CAD Drafts** in the Command Palette opens the list
  at any time, and **Clear CAD Recovery Copies** clears this workspace's records. **Open copy** validates/migrates the draft,
  passes the normal replacement prompt, and opens a fresh dirty document with
  no backing file and no old history (named e.g. `Bracket recovered`, with
  source warnings and relative-asset notes); it never writes the source,
  builds, runs a script, or saves automatically. Save it yourself with **Save
  CAD Document As**; the draft stays until a matching save succeeds or you
  explicitly **Discard copy** / **Clear recovery copies**. **Later** leaves copies
  untouched and hides the welcome list until you open **Recover CAD Drafts**.
  Turning recovery off asks whether to delete existing copies or keep them. Private/incognito
  storage or no open workspace is reported honestly (use Save As) rather than
  claiming crash protection. Copies are per workspace and per writing window;
  simultaneous windows keep separate labelled drafts rather than overwriting
  each other. Automatic checkpoints notify once per draft set rather than on
  every save tick, saving a recovered copy removes only that exact draft, and
  completed sketch geometry is captured when it finishes even if another
  gesture starts before the checkpoint timer runs.
- **Rebuild CAD Geometry** runs the document builder, writes the STEP/tessellation
  artifacts, and refreshes the viewport. The document is also rebuilt when it is
  first opened.
- Build errors surface in a dismissible banner in the viewport and in the feature
  tree status markers.
- **Large documents:** every edit rebuilds the dirty feature closure by default
  (`nukeCad.rebuildOnEdit: auto`). For models where each edit is expensive
  (patterned assemblies), switch the setting to `manual`: edits then only mark
  the model stale until **Rebuild CAD Geometry** runs. Suppressing an expensive
  pattern/mirror feature in the Feature Tree has the same effect for that
  subtree and composes with either mode.
- **Per-document display detail:** a document may carry a positive
  `displayTolerance` to override the viewport faceting tolerance without
  changing export/FEM settings. The built-in tokamak sector uses 0.015 so its
  cut-trimmed tessellation remains under the browser read budget; the full 360°
  tokamak uses 0.04 for the doubled torus.
- **Result cache:** a full build stores per-feature B-reps plus a doc-level
  tessellation blob in a `<stem>.nuke-cache.zip` sidecar next to the document.
  Later edits rebuild only the dirty closure, and reopening a document restores
  it from the cache without re-meshing. The first build of a document (or one
  after the sidecar is evicted, deleted, or invalidated by a version change)
  executes every feature because the cache is cold; it primes the sidecar so the
  next edit is already partial. `nukeCad.resultCacheSizeMB` (default 1024 MB)
  caps the sidecar size before old entries are evicted.

## Demo models: tokamak sector and full 360°

Two complete `.nuke-cad` demo models are maintained at
`tests/e2e/assets/tokamak_with_divertor.nuke-cad` and
`tests/e2e/assets/tokamak_full.nuke-cad`, also available from **New CAD
Document → Example projects → Tokamak sector (180°)** and **Tokamak (full
360°)**. Both rebuild the Paramak
`tokamak_with_pf_tf_magnets_divertor` STEP as GUI-authored documents:

- 22 labeled bodies: TF coils, PF coils and cases, center column, inboard/outboard
  blankets and first walls, plasma, divertor, and six TF inner legs. The sector
  fixture carries a 23rd cutting wedge that its boolean common consumes, so the
  built sector also reports 22 solids.
- Revolved poloidal layers, a rectangular TF coil profile padded toroidally and
  patterned 7 times over 180° (12 times over 360° in the full model), boolean
  clipping to the half-model symmetry plane in the sector, and a lower divertor
  volume.
- The full model drops the symmetry wedge and patterns each inner-leg ribbon
  2× over 360° to complete the ring; the six inner-leg bodies then tessellate two
  disjoint solids each, for 28 solids total. It uses a 0.04 display tolerance.

The plasma-facing boundaries in the reference STEP are periodic BSplines. The
GUI modeler expresses them with dense polylines sampled from the STEP edges
(chordal approximation, up to 255 segments per boundary). DAGMC faceting is chordal
anyway, so this is at or below the pipeline's geometric resolution. The drift
test compares the rebuilt per-body volumes against the STEP reference; spline-
approximated bodies are held to a 1e-3 relative tolerance, while bodies with only
planar/cylindrical/conical faces are held to 1e-6 plus an exact face-count check.

Script mode is unaffected and remains the full-power path for any geometry that
exceeds the GUI modeler's current scope.
