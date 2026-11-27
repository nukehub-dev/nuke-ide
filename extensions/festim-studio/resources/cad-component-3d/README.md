# 3D layered-slab template mesh

Bundled volume/facet XDMF pair for the **3D layered component** starter. The
starter copies these files into `<workspace>/festim-meshes/cad-component-3d/`
and points `MeshFromXDMF` at them.

- Geometry: 20 mm × 20 mm × 2 mm slab, 0.5 mm tungsten armour over 1.5 mm
  EUROFER97.
- Mesh: gmsh 4.15 HXT tetrahedra, 326 nodes, 1,092 tetrahedra, 516 exterior
  triangles.
- Volume tags: `1` = armour, `2` = substrate.
- Facet tags: `1` = front (`z = 0`), `2` = back (`z = 2 mm`); side facets carry
  `0` and stay no-flux.
- Grid/tag dataset names: `Grid` (meshio spelling).

The files were generated with gmsh + meshio; `report.json` records the counts
and tag maps. Regenerate with the same geometry and tag names if the starter
physics changes; keep the fixture small enough for a one-click demo run.
