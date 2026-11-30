# 2D microstructure mesh

Bundled volume/facet XDMF pair for the **Microstructure 2D** FESTIM starter.
The template copies these files into
`<workspace>/festim-meshes/microstructure-2d/` and points `MeshFromXDMF` at
them.

- Geometry: the unit square `[0, 1] × [0, 1]` in metres with six Voronoi
  grains separated by a 0.01 m grain-boundary channel.
- Parameters: domain 1.0 m, 6 grains, grain-boundary thickness 0.01 m, mesh
  size 0.01 m, random seed 7. The same seed and parameters reproduce the same
  polygons and the same mesh.
- Mesh: 12,350 nodes, 24,298 linear triangles, 200 boundary segments
  (gmsh OCC through the nuke-cad generator).
- Volume tags (XDMF attribute `Grid` in `volume.xdmf`):

  | Name             | Id  | Triangles | Area (m²) |
  | ---------------- | --- | --------- | --------- |
  | `grain`          | `1` | 22,774    | 0.951006  |
  | `grain_boundary` | `2` | 1,524     | 0.048994  |

- Facet tags (XDMF attribute `Grid` in `facet.xdmf`):

  | Name    | Id  | Location |
  | ------- | --- | -------- |
  | `left`  | `1` | `x = 0`  |
  | `right` | `2` | `x = 1`  |

- XDMF mesh/tag names: `Grid` in both files.
- Topology: `Triangle` for volume cells, `Polyline` for boundary segments.
  DOLFINx's `XDMFFile.read_meshtags` maps the segments onto the facet entities
  of the 2D mesh.
- Top and bottom are untagged, so a diffusion solver sees natural zero flux
  there. The grain/grain-boundary interface is a shared conforming boundary
  with continuous concentration, not a FESTIM `Interface`.

## Embedded payload tradeoff

The four files total about 520 kB and embed as roughly 700 kB of base64 in
`src/common/microstructure-2d-mesh.ts`, smaller than the bundled monoblock
mesh. The committed mesh keeps the verified 6-grain, 0.01 m case so the
template exercises the same sizes the nuke-cad generator was validated on.
For a smaller payload, regenerate with `--mesh-size 0.02` (about one quarter
of the triangles); the 0.01 m grain-boundary channel then has only one element
across, which the generator warns about because the boundary resolution
degrades. For a quantitative study, generate a custom microstructure with the
nuke-cad **Generate Microstructure** command and import its
`.festim-mesh.json` through FESTIM Studio's Mesh → **From CAD**.

## Provenance

Generated for NukeIDE by nuke-cad's deterministic 2D Voronoi microstructure
generator (`extensions/nuke-cad/python/microstructure_service.py`) using
`numpy`, `scipy`, `shapely`, `gmsh`, `meshio`, and `h5py`. The workflow follows
the FESTIM workshop microstructure example
(`festim-dev/FESTIM-workshop`, `04_applications/09_microstructure.md`,
Apache-2.0): Voronoi cells from `scipy.spatial.Voronoi`, clipping and shrinking
with shapely, and gmsh OCC meshing. No workshop files or code are copied; the
generator and this fixture are original NukeIDE data under BSD-2-Clause.
`report.json` records the parameters, counts, and tag contract.

## Regeneration

From the repository root, in an environment with `numpy`, `scipy`, `shapely`,
`gmsh`, `meshio`, and `h5py`:

```bash
python extensions/nuke-cad/python/microstructure_service.py \
  --output-dir /tmp/microstructure-2d \
  --name microstructure-2d \
  --domain-size 1.0 \
  --grain-count 6 \
  --grain-boundary-thickness 0.01 \
  --mesh-size 0.01 \
  --seed 7
```

Copy `microstructure-2d.xdmf` → `volume.xdmf`, `microstructure-2d.h5` →
`volume.h5`, `microstructure-2d.facet.xdmf` → `facet.xdmf`, and
`microstructure-2d.facet.h5` → `facet.h5`, rewriting the HDF5 references
inside the two XDMF documents to the new names. Then run:

```bash
node scripts/generate-festim-template-mesh.js
```

which refreshes `src/common/microstructure-2d-mesh.ts`, the embedded base64
payload the IDE materializes through `FileService` before a Python environment
is selected. `volume.xdmf`/`facet.xdmf` point at `volume.h5`/`facet.h5` in the
same directory; keep all four files together when copying the fixture.

## Reader check

The committed pair reads in the `festim-test` environment (FESTIM 2.2,
DOLFINx 0.11):

```python
import festim as F

mesh = F.MeshFromXDMF(
    volume_file="volume.xdmf",
    facet_file="facet.xdmf",
    mesh_name="Grid",
    volume_meshtags_name="Grid",
    surface_meshtags_name="Grid",
)
assert sorted(set(mesh.define_volume_meshtags().values.tolist())) == [1, 2]
assert sorted(set(mesh.define_surface_meshtags().values.tolist())) == [1, 2]
```

The full-profile e2e runs the shipped steady case on this mesh and checks the
finite `hydrogen.vtkhdf` field against the fixed-concentration boundaries.
