# Voronoi microstructure

Generate a reproducible 2D polycrystalline microstructure — grains separated by
grain-boundary channels — and mesh it for FEM or hydrogen-transport work in
FESTIM Studio.

## Generate one

1. Open a workspace folder (outputs are written under
   `<workspace>/microstructures/`).
2. Run **CAD → Geometry → Generate Microstructure…**, the Nuke Tools
   **Generate Microstructure** row, or the Command Palette entry of the same
   name.
3. Confirm the six prompts:

| Prompt                   | Default                               | Meaning                                            |
| ------------------------ | ------------------------------------- | -------------------------------------------------- |
| Grain count              | 12                                    | Voronoi seeds (2–500; 10–20 is the teaching range) |
| Domain size (m)          | 1.0                                   | Side length of the square domain                   |
| Grain-boundary thickness | 1 % of the domain                     | Uniform gap between neighbouring grains            |
| Mesh size (m)            | `min(size/100, gap)`                  | Target triangle edge length                        |
| Random seed              | 1                                     | Fixed seed → identical polygons every run          |
| Artifact name            | `microstructure-<grains>g-seed<seed>` | File stem for the generated artifacts              |

The command writes its artifacts into `<workspace>/microstructures/` with the
file stem `microstructure-<grainCount>g-seed<seed>`. Rerunning with the same
parameters replaces the same files; change the seed or the name to keep both.

The command posts a start message and then a completion (or error) message with
the output path. On success it opens `<stem>.microstructure.json`, the report
that records the parameters, the seed, the per-grain polygons and areas, the
emitted tags, and any skipped grains.

### Headless use

The same command accepts a request object (used by integrations and tests):

```ts
await commands.executeCommand('nuke.cad.generateMicrostructure', {
  outputDirectory: '/path/to/output',
  name: 'my-microstructure',
  domainSize: 1.0,
  grainCount: 12,
  grainBoundaryThickness: 0.01,
  meshSize: 0.01,
  seed: 1
});
```

It returns the artifact paths, tag maps, counts, and warnings without opening
the report.

## Artifacts

| File                         | Contents                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------ |
| `<stem>.step`                | Planar STEP with one face per grain and the grain-boundary face (millimetre header)        |
| `<stem>.msh`                 | gmsh mesh: `triangle` cells plus tagged boundary lines                                     |
| `<stem>.xdmf` + `.h5`        | Volume XDMF: `triangle` cells tagged `grain` (1) and `grain_boundary` (2)                  |
| `<stem>.facet.xdmf` + `.h5`  | Facet XDMF: `line` cells tagged `left` (1) and `right` (2)                                 |
| `<stem>.regions.json`        | Version-1 region manifest with the two volumes and the named boundary surfaces             |
| `<stem>.microstructure.json` | Full report: parameters, seed, areas, per-grain selectors/polygons, tag maps, skipped list |
| `<stem>.festim-mesh.json`    | Neutral CAD → FESTIM mesh handoff (`Grid` mesh/tag names, `meshDimension: 2`)              |
| `<stem>.tess.json`           | Display tessellation stream in nuke-cad's per-solid shape                                  |

The volumetric tags are deliberately collapsed to two groups: every grain
shares the `grain` tag and one material, and every boundary channel shares the
`grain_boundary` tag. The report keeps one `grain_<index>` selector per grain for
editing and provenance.

## Use the mesh

- **FESTIM Studio:** open **Mesh → From CAD** and select
  `<stem>.festim-mesh.json`. The scaffold creates a `MeshFromXDMF` case, one
  volume subdomain per tag (1 = grain, 2 = grain boundary), one surface
  subdomain per facet tag (1 = left at x = 0, 2 = right at x = size), and
  name-only materials. Assign real D0/ED values and boundary conditions before
  running. The bundled **Microstructure 2D** starter is the six-grain seed-7
  teaching case with the same two volume tags and placeholder D0/ED values; use
  this command for a custom grain count, seed, or domain size.
- **Other FEM tools:** the volume XDMF uses `triangle` cells and integer cell
  tags; the facet XDMF uses `Polyline` (line) cells. Both grids and both tag
  datasets are named `Grid`, the spelling `dolfinx.io.XDMFFile` and FESTIM's
  `MeshFromXDMF` expect.
- **CAD editing:** the STEP is planar 2D geometry (faces, not solids), so the
  CAD viewport imports it as an empty 3D model. Open it in a 2D-capable CAD
  tool when you need to edit the polygons.

Top and bottom boundaries are untagged by default, so a diffusion solver sees
natural zero flux there. Pass `includeTopBottom: true` to tag them as `bottom`
and `top`; the tag ids stay name-sorted (1 = bottom, 2 = left, 3 = right,
4 = top), and the handoff records the actual map.

## Parameters

- `domainSize` is the side of the square in metres. The model, mesh, and XDMF
  coordinates are metres. The STEP writer declares millimetres and scales the
  coordinates by 1000, so a 1 m domain is 1000 mm in the STEP file.
- `grainBoundaryThickness` is the full gap between neighbouring grains. Each
  grain is shrunk by half the gap on every side, so the minimum grain spacing is
  the full thickness.
- `meshSize` should be no larger than the grain-boundary thickness; the
  generator warns when it is, because a thin boundary may get only one element
  across.
- `seed` uses NumPy's deterministic `default_rng` stream. The same seed, grain
  count, domain size, gap, and scipy/shapely versions reproduce the same
  polygons and report.

## Limitations

- 2D square domains only; there is no 3D Voronoi and no non-square outline yet.
- Every grain shares one material volume. The boundary is a separate volume
  material (continuous concentration), not an `F.Interface` with a segregation
  model.
- Grains that vanish or become invalid after shrinking are skipped and listed
  in the report. Lower the gap or increase the domain size to keep more grains.
- A 150-grain workshop-scale case produces many polygons and a large
  tessellation; the 10–20 grain range keeps the teaching case responsive.
- The generator needs `scipy`, `shapely`, `gmsh`, `meshio`, and `h5py` in the
  selected Python environment. The CAD health check lists missing optional
  packages.
- The neutral `.festim-mesh.json` handoff imports through FESTIM Studio's Mesh → **From CAD**; the bundled FESTIM **Microstructure 2D** starter is the six-grain seed-7 teaching case with the two-material boundary-condition scaffold.

## Provenance

The workflow follows the FESTIM workshop microstructure example
(`festim-dev/FESTIM-workshop`, `04_applications/09_microstructure.md`,
Apache-2.0): Voronoi cells from `scipy.spatial.Voronoi`, clipping and shrinking
with shapely, and gmsh OCC meshing. No workshop code is copied; the
implementation is original NukeIDE code under BSD-2-Clause.
