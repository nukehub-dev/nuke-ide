# 2D unit-square mesh

Bundled volume/facet XDMF pair for 2D FESTIM starters. The heat and advection
templates copy these files into `<workspace>/festim-meshes/unit-square-2d/`
and point `MeshFromXDMF` at them.

- Geometry: the unit square `[0, 1] × [0, 1]` in metres.
- Mesh: 20 × 20 structured triangulation, 441 nodes, 800 triangles, 80
  boundary segments. Every triangle is split from a square along its
  lower-left to upper-right diagonal.
- Coordinates: 2D `XY` geometry (no z column), so the DOLFINx mesh is
  two-dimensional.
- Volume tag: `1` for the whole domain (XDMF attribute `Grid` in
  `volume.xdmf`).
- Facet tags (XDMF attribute `Grid` in `facet.xdmf`):

  | Name     | Id  | Location |
  | -------- | --- | -------- |
  | `bottom` | `1` | `y = 0`  |
  | `top`    | `2` | `y = 1`  |
  | `left`   | `3` | `x = 0`  |
  | `right`  | `4` | `x = 1`  |

- XDMF mesh/tag names: `Grid` in both files.
- Topology: `Triangle` for volume cells, `Polyline` for boundary segments.
  This is the meshio `line` cell type, and DOLFINx's `XDMFFile.read_meshtags`
  maps those segments onto the facet entities of the 2D mesh.

## Provenance

Generated for NukeIDE by [`generate.py`](generate.py) using `numpy` and
`meshio 5.3.5`. The mesh is authored data, not a copy of a workshop asset, so
no third-party license applies. `report.json` records the counts and tag
contract.

## Regeneration

From the repository root, in an environment with `numpy` and `meshio`:

```bash
python extensions/festim-studio/resources/unit-square-2d/generate.py
node scripts/generate-festim-template-mesh.js
```

The first command rewrites the four XDMF/HDF5 files deterministically for a
fixed meshio release. The second refreshes
`src/common/unit-square-2d-mesh.ts`, the embedded base64 payload the IDE
materializes through `FileService` before a Python environment is selected.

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
assert sorted(set(mesh.define_volume_meshtags().values.tolist())) == [1]
assert sorted(set(mesh.define_surface_meshtags().values.tolist())) == [1, 2, 3, 4]
```

A steady hydrogen case with `FixedConcentrationBC` on `left`/`right`, and a
steady heat case with `FixedTemperatureBC` on `left`/`right` on
`F.HeatTransferProblem`, both solve on this mesh; the facet topology is
readable as boundary facets.

`volume.xdmf` and `facet.xdmf` point at `volume.h5` and `facet.h5` in the same
directory. Keep all four files together when copying the fixture.
