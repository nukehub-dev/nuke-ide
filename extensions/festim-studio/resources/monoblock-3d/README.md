# FESTIM workshop task 08 monoblock mesh

Bundled volume/facet XDMF pair for the **3D monoblock** starter. The starter
copies these files into `<workspace>/festim-meshes/monoblock-3d/` and points
`MeshFromXDMF` at them.

- Source: [`festim-dev/FESTIM-workshop`](https://github.com/festim-dev/FESTIM-workshop)
  at `800b0b23f7fe9f45ad77dc24a7d4dfc2765d26fd`, Apache-2.0 (see
  [LICENSE](LICENSE)), `book/content/04_applications/monoblock_mesh/mesh.med`
  (task 08).
- Geometry: half of a W/Cu/CuCrZr monoblock. The tungsten armour wraps a
  1 mm copper interlayer and a 1.5 mm CuCrZr tube around a 12 mm coolant
  channel; the x = 0 half-plane is the symmetry cut.
- Coordinates: converted from mm to metres and swapped from SALOME's z-up
  ordering to the viewer/FESTIM z-up ordering.
- Mesh: 20,390 nodes, 95,616 tetrahedra, 13,079 named boundary triangles.
- Volume tags: `6` = tungsten, `7` = copper, `8` = CuCrZr.
- Facet tags: `9` top, `10` coolant, `11` poloidal tungsten, `12` poloidal
  copper, `13` poloidal CuCrZr, `14` toroidal, `15` bottom, `16` W/Cu
  interface, `17` Cu/CuCrZr interface.
- Facets carrying tag `0` in the source mesh are the x = 0 symmetry plane;
  they are omitted from the bundled facet file so the plane stays no-flux.
- Grid/tag dataset names: `Grid` (meshio spelling).

The material values used by the starter follow the same workshop case:
tungsten `D_0 = 4.1e-7 m²/s`, `E_D = 0.39 eV`, `K_S_0 = 1.87e24`,
`E_K_S = 1.04 eV`; copper `6.6e-7`, `0.387`, `3.14e24`, `0.572`; CuCrZr
`3.92e-7`, `0.418`, `4.28e23`, `0.387`. The starter runs task 08's steady heat
solve in `heat_model.py` with the 10 MW/m² top flux and the convective coolant
boundary, then hands `heat_model.u` to the hydrogen problem on the same mesh.
The top implantation boundary is temperature-dependent, matching the workshop
case.

Keep the fixture small enough for a one-click demo run. Regenerate the
embedded TypeScript payloads with
`node scripts/generate-festim-template-mesh.js` after replacing these files.
