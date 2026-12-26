# Getting started with Nuke CAD

Nuke CAD has two authoring modes: script-based `.py` files and GUI-edited
`.nuke-cad` documents. This guide covers scripts and STEP imports; the
[GUI parametric modeler guide](gui-modeler.md) covers the document workflow.

Reopen earlier work from the welcome card's **Recent models** list for the
current workspace. While a row shows **Opening…**, you can select another
model. Python models ask for confirmation each time, including on **Retry**.

For a ready-made starting point, run **New CAD Document** and pick the
**Pincell** parametric component, one of the six primitives (box, cylinder,
tube, sphere, cone, or plate with hole), one of the five mechanical starters
(L bracket, flange, stepped shaft, pipe with bore, or bolt-circle plate), one of
the three nuclear starters (hex cell, control-rod guide tube, or assembly grid
plate), or one of the **Example projects** (the
pincell demo, a 180° tokamak sector or the full 360° tokamak, the ARC blanket
sector (10°), the full W7-X stellarator via its external STEP, the parametric
W7-X generator, or the native W7-X coil shape study); each saves an editable copy you can modify. The external
W7-X cards download the MIT-licensed STEP (or take a local copy) and store it in a
`.parts` folder beside the saved document so the project folder stays
self-contained. The generator builds 15 imported bodies and 55 assembly
instances in the validated five-module/50-coil layout (about 25 s); see
[W7-X generator](gui-modeler.md#w7-x-generator-parametric). An experimental
**Create W7-X Coil Study…** command builds 4/5/6-module study layouts with
interference reporting and simulation export disabled; see
[W7-X coil-count study](gui-modeler.md#w7-x-coil-count-study-experimental).
The **W7-X coil shape study (native)** card needs no STEP and builds 10
editable coil sweeps × 5 modules; see
[native shape study](gui-modeler.md#w7-x-coil-shape-study-native-experimental).

## Quick start

### From a script

1. Create a new file `model.py` in your workspace.
2. Write a build123d model and assign it to a top-level variable called `model`:

```python
from build123d import *

model = Box(10, 10, 10) - Cylinder(3, 10)
```

3. Right-click `model.py` and choose **Open in CAD Viewport**, or run the
   **CAD Viewport** command from the Nuke Tools sidebar. (Double-clicking a
   `.py` file opens the text editor, not the viewport — use **Open With…** to
   pick the CAD Viewport.)
4. The geometry service builds a STEP file and a triangle stream beside your
   script (`model.step`, `model.tess.json`) and renders them in the viewport.
   Saving the script automatically triggers a rebuild; build failures appear
   in a dismissible error banner at the top of the viewport.

### From a STEP file

**View only (no document):**

1. Double-click any `.step`, `.stp`, or `.brep` file in the Explorer — it opens
   in nuke-cad by default.
2. Or open the **CAD Viewport** and click **Open CAD Model...** to browse for a
   `.py` script or `.step` / `.stp` file.
3. The file is read through OCP, tessellated, and displayed. DAGMC and FEM
   mesh export are skipped for STEP imports to keep loading fast — only
   script builds produce `.h5m`/`.msh` artifacts by default.

A view-only STEP/STP import is a display build: it does not create or modify a
`.nuke-cad` document, so it cannot be saved as a feature tree.

**Import into an assembly document:**

1. Open the **CAD Viewport** (the welcome card) or an existing `.nuke-cad`
   document, then click **Import CAD…**. The same action is in the Document
   ribbon as **Import CAD as Assembly…** and in the command search (bottom-left Search pill or `/`).
2. Pick a `.step`, `.stp`, `.iges`, `.igs`, or `.brep` file. Cancelling this
   picker changes nothing.
3. If the viewport has no saved document, choose where to save the
   `.nuke-cad` (the suggested name is the CAD file stem). Cancelling the save
   prompt changes nothing; with no document open, the document is created only
   after you confirm.
4. The file becomes a grounded assembly instance and the assembly rebuilds.
   An open document is saved in place; a new one is saved to the path you
   chose.

The assembly-imported CAD file is referenced, not converted into an editable
feature tree. The `.nuke-cad` stores a path relative to itself when the part
sits in the document folder or a subfolder (`./model.step`,
`./sub/model.step`); outside that folder it stores an absolute path. Keep the
external file alongside the `.nuke-cad` (or in a subfolder) when you move or
share the project, otherwise the assembly instance cannot resolve. The W7-X
cards copy their STEP into `<document-stem>.parts/` automatically, so those
sample projects are self-contained. H5M/DAGMC files are mesh datasets and can only be
inspected in the visualizer.

**Import as editable bodies:**

1. Click **Import CAD as Body…** (empty-state card, Document ribbon,
   **Tools → CAD → Geometry** menu, or command search) and pick a `.step`/`.stp`, `.iges`/`.igs`, or
   `.brep` file. With no saved document, choose where the `.nuke-cad` should
   live next.
2. In the dialog, select all source solids or individual rows, choose one body
   for the selection or one body per solid, name the body, and override the
   source unit if the file header is wrong.
3. Confirming creates the bodies and import features in one undo entry.

The result is a normal body: downstream booleans, dress-ups, Move, patterns,
mirror, lattices, and assembly instances work on it. The imported B-rep itself
is a frozen snapshot, so changing its raw surfaces requires replacing the
source and running **Refresh Import Sources**. See
[Importing CAD as a body](gui-modeler.md#importing-cad-as-a-body) for the full
dialog and limitations.

## Region manifest

Assign materials and names by creating a sidecar file named
`model.regions.json`:

```json
{
  "version": 1,
  "volumes": [{ "selector": "fuel", "name": "fuel", "material": "UO2" }],
  "surfaces": [{ "selector": "clad.outer", "name": "clad_outer", "role": "boundary" }]
}
```

The manifest is validated when the geometry rebuilds. Unknown selectors and
missing materials are reported as warnings.

Surface entries accept an optional `side` (`+x`, `-x`, `+y`, `-y`, `+z`,
`-z`) that turns the selector into a body selector and binds that body's outer
planar faces on the requested side. Use it to expose front/back boundary
targets from a GUI-authored document, which has no face-level selectors:

```json
{
  "version": 1,
  "volumes": [{ "selector": "tile", "name": "first_wall_tile" }],
  "surfaces": [
    { "selector": "tile", "side": "+z", "name": "front" },
    { "selector": "tile", "side": "-z", "name": "back" }
  ]
}
```

See [Named surfaces for boundary conditions](#named-surfaces-for-boundary-conditions)
for the FESTIM handoff behavior.

### Material property cards

A volume's `material` is just a name. The property payload behind the name
(an isotropic `{E, nu, rho, k, cp, alpha}` card, plus an optional `yield`
strength) comes from an additive top-level `materials` block:

```json
{
  "version": 1,
  "volumes": [{ "selector": "fuel", "material": "my_alloy" }],
  "materials": { "my_alloy": { "E": 200e9, "nu": 0.3, "rho": 7800.0, "yield": 250e6 } }
}
```

Units are `E` in Pa, `nu` dimensionless, `rho` in kg/m³, `k` in W/(m·K),
`cp` in J/(kg·K), `alpha` in 1/K, and `yield` (yield strength) in Pa; every
field is optional and unknown fields are rejected so typos fail loudly.
`yield` enables the FEM safety-factor result (`yield` over von Mises,
per node): materials without it simply omit the safety factor for their
blocks and the run warns about the omission instead of inventing a
strength. No built-in card sets `yield`. When the FEM service builds a
deck, a material name resolves manifest-first, then against the built-in
cards (`structural_steel`, `aluminum`, `copper`, `uo2`, `zircaloy`,
`concrete`); an unlisted name fails the run with a clear error instead of a
silent default. The thermal fields (`k`, `cp`) are additionally stored for
future coupled-physics coupling and are reserved for that use. The OpenMC
side is untouched: placeholder materials still flow from the name alone.

## Model Outline panel

The **Model Outline** panel gives a structured tree view of the active model:

- Open it with the **Open Model Outline** command, from the Nuke Tools
  sidebar under `CAD → Geometry`, or just open a CAD model — the
  panel (and the Feature Tree) reveal themselves automatically. It docks in
  the right panel area.
- Volumes are listed with their manifest name, material, and tags; surfaces
  with their name and role. Sections are collapsible and carry count badges,
  and build warnings appear in a box at the top. Models without a manifest
  fall back to positional `mat_<id>` rows.
- Picking is synced with the viewport in both directions: clicking a row
  highlights the whole solid in the viewport, and picking a face/solid in the
  viewport selects the matching row (scrolling it into view and expanding its
  section). `Ctrl`/`Cmd`-click a row (or a table row) to add it to a
  multi-selection — every selected solid highlights in the viewport, and the
  most recently clicked one drives the Properties section and fit-to-selection.
- **Hide / Isolate** — hovering a mapped row reveals two actions: the eye
  toggles the row's solids in the viewport, and the filter button **isolates**
  it (hides every other solid). Hidden rows stay listed, dimmed with an
  eye-closed marker, and a **Show all** button appears in the panel header
  while anything is hidden. Hiding is viewport-only — it never changes the
  document or exports, and it resets when a different model loads.
- **Properties** — when a solid is selected, a properties section shows its
  volume, area, bounding-box size (dx/dy/dz), center of mass, and face/edge/
  triangle counts (model units; em-dashes when a value is unavailable). The
  pin button freezes the current solid's data so it stays visible while the
  selection changes. Decimal places follow the **Precision** row in Document
  Settings.
- **Table view** — the header toggle switches the volume list to a sortable
  table (Solid, Body label, Volume, Area, Faces, Tris). Click a header to
  sort; click a row to select that solid in the viewport (`Ctrl`/`Cmd`-click
  multi-selects). Values are model units with SI suffixes at the same
  precision.
- **Build warnings** — cross-body overlap warnings (`bodies 'x' and 'y'
overlap … but are not merged by a boolean`) carry a **Fuse** button when the
  model was built from an open `.nuke-cad` document. Clicking it appends a
  `booleanFuse` feature that merges the overlapping pair and rebuilds, which
  clears that warning. Assemblies that overlap on purpose can keep the
  warnings — they never block a build. Script and STEP-imported models have no
  document to edit, so no button is offered.
- The panel is read-only. Its manifest button opens the model's
  `.regions.json` in the text editor (disabled when no manifest exists).

## Preferences

- `nukeCad.facetingTolerance` (default `0.001`) sets the faceting tolerance
  used for export builds, including DAGMC. Smaller values give finer meshes at
  the cost of build time. It applies to builds started after the change; an
  explicit per-build tolerance still wins.
- `nukeCad.displayFacetingTolerance` (default `0.01`) controls the coarser
  viewport preview for STEP imports and `.nuke-cad` documents. It never
  affects DAGMC or FEM exports. On automatic display builds, the tolerance is
  relaxed from the model bounding box to stay near `nukeCad.maxDisplayTriangles`,
  including the first open of a large STEP file; explicit document display
  tolerances are kept as written.
- `nukeCad.keepLocalRecovery` (default `false`, workspace-scoped) keeps local
  copies of unsaved CAD work in this workspace's device/browser-profile
  IndexedDB so an interrupted edit or sketch can be recovered after reload.
  Copies never overwrite source files or enter recent history; the welcome card
  shows **Recover unsaved work**, and **Recover CAD Drafts** / **Clear CAD
  Recovery Copies** in the Command Palette manage them explicitly. Turning the
  setting off asks whether to delete or keep existing copies. Without a
  workspace or with private/unavailable storage, Save As is the only durable
  path.

## Export artifacts

When the geometry service runs a script build it writes several files beside
`model.py` (STEP imports write only the STEP/tessellation pair):

| File                      | Purpose                                            |
| ------------------------- | -------------------------------------------------- |
| `model.step`              | Canonical B-rep exchange format                    |
| `model.tess.json`         | Viewport triangle stream                           |
| `model.h5m`               | DAGMC faceted geometry for OpenMC                  |
| `model.msh` / `model.e`   | FEM volume mesh (gmsh native / ExodusII)           |
| `model.inp` / `model.vtk` | CalculiX/Abaqus and VTK mesh exports               |
| `model.regions.json`      | Named volumes, materials, surfaces, and mesh sizes |
| `model.mesh.report.json`  | Mesh quality metrics                               |

### Analyze a CAD document in a notebook

Run **CAD: Analyze Model in Notebook** (`nuke.cad.analyzeInNotebook`) from the Command Palette. The same **CAD Model Report** recipe and saved-document validation are available through generic **Insert Analysis** in Nuke Notebook. A clean saved active `.nuke-cad` document is offered first (plus **Browse**); a document with unsaved edits is refused so the notebook never reads a stale saved snapshot, and the command never saves or rebuilds the model. The inserted Markdown report summarizes the saved file's units, parameters, bodies, and features, and the editable Python cell reads an explicitly exported dimensions/properties table when present; otherwise it leaves a placeholder path and warning. See [Analysis recipes](../../../nuke-notebook/docs/user/analysis-recipes.md).

### Mesh for FESTIM

**Tools → CAD → Analysis → Mesh for FESTIM (XDMF)** (also in Nuke Tools under **CAD → FESTIM**) opens a mesh-options dialog, then runs a full export build with FEM meshing and XDMF enabled for the active CAD document, script, or STEP model. It writes the volume pair (`model.xdmf` + `model.h5`), the facet pair (`model.facet.xdmf` + `model.facet.h5`), and a `model.festim-mesh.json` handoff manifest beside the volume file, then opens the result as a new FESTIM Studio project. The command and its Nuke Tools row appear only when FESTIM Studio is installed; when it is absent, both are hidden.

NukeAI's **Mesh this CAD for FESTIM** and **Create a FESTIM case from this CAD** actions run the same export as the explicit first step and stop at the handoff. Importing the handoff into a FESTIM project remains a separate confirmed step in FESTIM Studio; the two writes are never one atomic action. See [AI Workflows](../../../../docs/ai-workflows.md) for the shared review and confirmation rules.

![Mesh for FESTIM options dialog with document units, global and per-volume sizes, and the element-order picker](images/mesh-for-festim.png)

The dialog fields are:

- **Target size** — global characteristic element length. Leave blank for the backend default.
- **Minimum size** / **Maximum size** — optional bounds; when set, the target must sit between them and the minimum must not exceed the maximum.
- **Element order** — `1 (linear)` or `2 (quadratic)`. Quadratic elements produce tetra10 cells and resolve curved boundaries with more nodes.
- **Per-volume refinement** — one optional size per region-manifest volume (name shown, authored `meshSize` prefilled). Blank keeps the global size or the region's authored size. The section is hidden when the manifest declares no volumes.

All sizes are in the CAD document's model units (the document unit is shown beside each field); FESTIM receives the mesh in metres through the existing length scale, so a `cm` document is converted automatically. The last values are kept for the rest of the viewport session, not saved into the document.

After the build, a **Mesh Quality** dialog reports element and node counts, block and sideset counts, and min/max dihedral plus min/max/mean aspect ratio. Quality is advisory: minimum dihedral below 10° or maximum aspect ratio above 50 adds a warning and the primary action becomes **Mesh anyway**, because a coarse but valid mesh may still converge. A mesh with zero volume elements cannot be handed off. The handoff manifest carries the same quality summary and its `<stem>.mesh.report.json` path, plus CAD material tags and surface roles keyed by the emitted tag names.

![Mesh Quality dialog with element and node counts, blocks, sidesets, and element metrics](images/mesh-quality.png)

The handoff carries the mesh/tag dataset names and the 1-based volume/surface tag maps (sorted block/sideset names). FESTIM creates the `MeshFromXDMF` source, one volume and surface subdomain per tag, and region links; assign materials and boundary conditions before running. Manifest surfaces with `role: "interface"` become FESTIM `Interface` couplings instead of boundary surfaces (see below). The manifest can be imported later from **FESTIM Studio → Mesh → Import CAD mesh…**. Name the surfaces you need in the CAD region manifest before meshing; declared boundary groups become separate surface subdomains. When the manifest declares no surfaces, the FESTIM export writes one `exterior` group covering every boundary face, so a boundary condition is always authorable (untagged outer faces stay no-flux). A FESTIM domain is a component volume (monoblock, blanket module, first-wall tile); do not mesh a whole tokamak or stellarator assembly, its coils, or its plasma.

#### Named surfaces for boundary conditions

Give each boundary a manifest entry before meshing. A GUI-authored body has no
face-level selector map, so name the body in `selector` and pick the outer side
with `side` (`+x`, `-x`, `+y`, `-y`, `+z`, `-z`). The mesher binds that body's
planar outer faces on the requested side:

```json
{
  "version": 1,
  "volumes": [{ "selector": "tile", "name": "first_wall_tile", "material": "tungsten" }],
  "surfaces": [
    { "selector": "tile", "side": "+z", "name": "front", "role": "boundary" },
    { "selector": "tile", "side": "-z", "name": "back", "role": "boundary" }
  ]
}
```

`front` and `back` become two sidesets in the mesh and two surface subdomains
in FESTIM, so the plasma-facing side can take a fixed concentration while the
coolant side takes a particle flux or a Sievert condition. Script models can
keep using a face selector directly (no `side`); the optional field is
backward compatible and the manifest version does not change. A declared
surface that the mesher cannot resolve is reported as a warning instead of
silently widening the boundary to `exterior`; `exterior` is only written when
the facet map would otherwise be empty.

#### Internal interfaces

A surface between two volumes inside one component can be handed to FESTIM as
an interface instead of a boundary. Set `role` to `interface` and list the two
volumes it joins:

```json
{ "selector": "w_cu|cu", "name": "w_cu", "role": "interface", "volumes": ["w_cu", "cu"] }
```

Each entry in `volumes` may be a region-manifest volume `name` or its
`selector`; both must resolve to an emitted volume tag. The interface keeps
its facet tag in the mesh, but FESTIM couples the two volumes with an
`Interface` rather than treating the tag as a boundary surface. Script models
can name the shared internal faces with a face selector; the `side` shortcut
binds a GUI body's outer faces only. An interface whose facet tag or either
volume was not emitted is reported as a warning and skipped.

### Meshing engines

FEM volume meshing defaults to gmsh (HXT tetrahedral algorithm). Passing
`engine='netgen'` to the mesh service switches to netgen (`netgen.occ`), which
honors the same per-region `meshSize` refinement and named-surface boundary
conditions and produces the same `.msh` / `.e` / `.inp` / `.vtk` artifacts and
quality report. The netgen path imprints the geometry first (touching solids
share one face) and supports second-order meshes: `order=2` produces real
tetra10/triangle6 elements, `order > 2` clamps to 2 with a warning, and
curved-boundary mid-nodes are a best-effort projection (verified for
straight-edged geometry). Install netgen via conda (`conda install -c
conda-forge ngsolve`, preferred) or the `ngsolve` pip wheel; if netgen is not
installed you get a structured error, not a silent gmsh fallback.

### Mesh repair

A defective surface mesh (duplicate facets, pinholes, rough tessellation)
can be repaired in place before the quality report is written: pass
`--repair <op,...>` to the mesh service CLI (or `repairs=[...]` to
`mesh_step`). The ops run in the listed order after mesh generation, the
repaired mesh is rewritten to `model.msh`, and per-op counts land in
`model.mesh.report.json` under `repairs`, so the report certifies the
repaired mesh.

| Op                        | Effect                                                  |
| ------------------------- | ------------------------------------------------------- |
| `remove_duplicate_facets` | Drop exact-duplicate and degenerate (zero-area) facets  |
| `fill_holes`              | Fan-fill closed boundary loops (hole rims)              |
| `smooth_laplacian`        | Laplacian smoothing with boundary preservation          |
| `decimate`                | Reduce the triangle count toward a 50% target reduction |

`fill_holes` only fills closed rims of 32 or fewer edges; larger loops,
degenerate loops, and open (dangling/non-manifold) chains are left unfilled
and reported in the result warnings — never silently capped.
`smooth_laplacian` pins boundary nodes so seals never drift, caps iterations
at 100, and reports the deviation introduced as `max_deviation`.
`decimate` is surface-only: on a volume mesh it refuses loudly instead of
orphaning tetrahedra. Repairs are mesh-only (B-rep and documents are never
touched), and every op failure names the op instead of skipping silently.

## Use in OpenMC Studio

The fastest path from a Nuke CAD model to an OpenMC simulation is through the
DAGMC export:

1. Build your model and make sure `model.h5m` is produced.
2. In OpenMC Studio, choose `Tools → OpenMC Studio → Project → Import from nuke-cad...`.
3. Select `model.h5m`. OpenMC Studio reads the sibling `model.regions.json`
   manifest, sets the DAGMC geometry, and creates placeholder materials for
   each manifest material name.
4. Fill in nuclide compositions in the Materials tab and run.

## FEM analysis with CalculiX

1. Build or import a CAD model so that a `.msh` file exists beside it.
2. Open the **FEM Analysis** panel from the Nuke Tools sidebar
   (`CAD → FEM`).
3. Choose the analysis type (Static Structural, Steady-State Thermal, or
   Frequency).
4. Assign a material to each mesh block.
5. Add boundary conditions on named surfaces from the region manifest or mesh
   sidesets: fixed constraints, displacements, pressure, temperature, or heat
   flux.
6. Click **Run FEM**. The service writes a `<stem>.fem.inp` file, runs
   CalculiX, and produces `<stem>.fem.vtk`. While a run is in flight the
   panel shows a **Stop** button that cancels the ccx process. Runs time out
   after one hour by default (adjustable via the `ccxTimeout` request field),
   and ccx output is streamed to `<stem>.ccx.log` next to the input deck.
7. Click **Open VTK Result** to visualize displacements or temperatures in
   nuke-visualizer.

Load details: a `pressure` condition applies a uniform normal traction to
the named surface (element-face pressure loads — positive compresses,
negative pulls; any direction vector is ignored since traction follows
the face normal), and a `temperature` condition prescribes nodal
temperatures on the surface. Static Structural is the default analysis
type; Steady-State Thermal and Frequency are selected per run.
Stress runs additionally produce `von_mises` and `max_principal`
color-by arrays derived from the nodal stresses, plus a `safety_factor`
array (`yield` over von Mises) wherever the block's material card carries
a `yield` strength — nodes without one read as missing and the run warns
which materials were skipped.

CalculiX (`ccx`) must be available on `PATH` or pointed to with the `NUKE_CCX`
environment variable.

## OpenFOAM case scaffolding

To model fluid–solid heat transfer, save a CAD document with two conformal volumes. Name both volumes, their exterior surfaces, and their shared interface in the region manifest. Open **OpenFOAM Case** and select **Send fluid–solid mesh to OpenFOAM Studio**. CAD exports a first-order Gmsh volume mesh and passes the document's coordinate units. OpenFOAM Studio opens a draft for assigning the named volumes, shared interface, and fluid patches. [OpenFOAM Studio handoff workflow](../../../openfoam-studio/docs/user/getting-started.md#use-a-named-cad-mesh-for-fluidsolid-heat-transfer)

1. Build or import a CAD model so that a `model.step` file exists.
2. Create a region manifest with named surfaces for boundary patches
   (e.g., `inlet`, `outlet`, `walls`).
3. Open the **OpenFOAM Case** panel from the Nuke Tools sidebar
   (`CAD → CFD`).
4. Select a solver (icoFoam, simpleFoam, buoyantBoussinesqSimpleFoam, or
   chtMultiRegionSimpleFoam).
5. Edit boundary conditions: name, type, and value for each patch.
6. Click **Scaffold Case** to create a case directory with controlDict,
   fvSchemes, fvSolution, transportProperties, and field files.
7. Click **Export STL** to write one STL file per solid from `model.step` into
   `constant/triSurface` for surface-based OpenFOAM meshing.

The case can then be meshed with `blockMesh` / `snappyHexMesh` or the STL
patch geometry and run with the selected OpenFOAM solver.

## Next steps

- Add the CAD toolchain and CalculiX to your active Python environment (see
  the Environment section in Nuke Tools). The health check requires numpy, OCP,
  build123d, gmsh, and build123d's helper packages (`svgpathtools`,
  `svgelements`, `anytree`, `ezdxf`, `trianglesolver`, `ocpsvg`, `py-lib3mf`, `ipython`). CadQuery,
  meshio, netCDF4, MOAB, h5py, and netgen are optional.
- Refine mesh size per region with the optional `meshSize` field in the
  manifest.
- Generate a 2D grain / grain-boundary mesh for transport work with the
  [Voronoi microstructure generator](microstructure.md); it needs the optional
  `scipy` and `shapely` packages.
