# ARC blanket sector template mesh

Bundled volume/facet XDMF pair for the **ARC blanket sector (3D)** starter.
The starter copies these files into
`<workspace>/festim-meshes/arc-blanket-sector/` and points `MeshFromXDMF` at
them.

- Geometry: Paramak ARC V3A 10° FLiBe blanket sector (toroidal angle
  `phi = atan2(y, x)` from 0° to 10°). Major radius `R = sqrt(x² + y²)`
  spans 2.77–7.20 m and the axial coordinate `Z` spans −4.68–4.68 m.
- Mesh: 3,228 nodes, 11,024 tetrahedra, 5,198 boundary triangles.
- Volume tags: `1` = blanket (FLiBe).
- Facet tags (XDMF attribute `Grid` in `facet.xdmf`):

  | Name            | Id  | Triangles | Area (m²) | Location                               |
  | --------------- | --- | --------- | --------- | -------------------------------------- |
  | `plasma_facing` | `1` | 1,216     | 14.404    | Inner surface facing the plasma cavity |
  | `wedge_cut`     | `2` | 2,164     | 28.123    | Both 10° sector cut planes             |
  | `outer`         | `3` | 1,818     | 23.648    | Outer blanket surface                  |

- Grid/tag dataset names: `Grid` (meshio spelling).

The wedge cuts are the sector periodicity (symmetry) planes, not physical
exterior surfaces: the starter gives them no boundary condition (natural
no-flux) and applies its zero-concentration condition only to the
plasma-facing and outer surfaces.

## Provenance and facet-tag classification

The geometry and topology are the previously committed single-tag mesh
(every facet tagged `1`): coordinates and connectivity are unchanged, and
the volume mesh is untouched. Only the facet tag dataset was re-derived by
`generate_facet_tags.py`, which classifies each triangle by its normal and
centroid geometry:

- `wedge_cut`: toroidal normal component `|n · e_phi| > 0.99`. Cut facets
  have all three nodes on one `phi = 0°` or `phi = 10°` plane (node-angle
  spread below 1e-6°); every other facet stays below 0.012.
- `plasma_facing` vs `outer`: sign of `n · (centroid − cavity centre)` in
  the `(R, Z)` plane, with the cavity centre derived from the volume mesh
  (largest empty centroid gap near the midplane; `R ≈ 4.61 m`, `Z ≈ 0`).
  Plasma-facing facets point into the cavity (dot ≤ −0.185); outer facets
  point away from it (dot ≥ +0.220). The script asserts both gaps, so a
  mesh that does not separate cleanly fails instead of being mis-tagged.

`report.json` records the counts, areas, extent, and classification values
from the last run. Regenerate with `numpy` + `h5py` available, then refresh
the embedded payload:

```bash
python extensions/festim-studio/resources/arc-blanket-sector/generate_facet_tags.py
node scripts/generate-festim-template-mesh.js
```

## Reader check

The committed pair reads in a FESTIM 2.2 / DOLFINx environment:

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
assert sorted(set(mesh.define_surface_meshtags().values.tolist())) == [1, 2, 3]
```
