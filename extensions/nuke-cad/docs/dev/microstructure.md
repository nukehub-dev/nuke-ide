# Microstructure generator

Deterministic 2D Voronoi grain / grain-boundary generation for nuke-cad. The
generator writes planar STEP, a display tessellation, a gmsh mesh, 2D XDMF
volume/facet pairs, a region manifest, a full report, and the neutral CAD →
FESTIM handoff.

## Contract

- **Entry point:** `nuke.cad.generateMicrostructure` (CAD → Geometry → Generate
  Microstructure…, Nuke Tools, Command Palette). No argument prompts for
  parameters; a request object runs headless and returns the result.
- **RPC:** `NukeCadBackendService.generateMicrostructure(request)` in
  `src/common/nuke-cad-protocol.ts`. Pure defaults and validation live in
  `src/common/microstructure.ts`; the Node backend validates again before it
  spawns Python.
- **Python:** `python/microstructure_service.py`, invoked as
  `--request <json>` in the selected nuke-core Python environment. It emits one
  `__NUKE_RESULT__` JSON line on stdout and progress on stderr.
- **Defaults:** 1 m square domain, 12 grains, grain-boundary thickness 1 % of
  the domain, mesh size `min(size/100, gap)`, seed 1.

## Algorithm

1. `numpy.random.default_rng(seed)` draws `grainCount` seed points in
   `[0, size]²`. The stream is fixed, so the same seed and parameters reproduce
   the same seeds.
2. Each seed is reflected across the four square edges and all reflections are
   added to the Voronoi input. A reflected point is never closer to a point
   inside the square than its original seed, so the cell inside the domain is
   unchanged, but every relevant cell becomes finite. scipy's Voronoi cells are
   then clipped to the square with shapely.
3. Each clipped cell is shrunk with `buffer(-gap/2)` (mitre joins) so grains
   never touch. Degenerate results are filtered: empty, non-polygon,
   invalid, or below `1e-9 × domain area`. Each skip is recorded with its
   original seed index and a reason; no invalid polygon reaches gmsh.
4. The grain boundary is `domain − union(shrunken grains)`, evaluated with
   shapely for its area and part count.
5. gmsh OCC builds one face for the domain with the grain loops as holes, plus
   one face per grain using the same curve loops. Shared edges make the 2D mesh
   conforming without a fragment/imprint pass. Surface physical groups are
   `grain` (tag 1, all grain faces) and `grain_boundary` (tag 2); curve groups
   are `left`/`right`, plus optional `bottom`/`top`.
6. gmsh meshes linear triangles. The generator verifies the gmsh boundary area
   against the shapely area (0.1 % relative tolerance) before exporting.

## Tags and file formats

- **Volume XDMF:** one combined `triangle` cell block. Tags are assigned from
  name-sorted groups (`_xdmf_tag_map`, shared with the FEM mesher):
  `grain` = 1, `grain_boundary` = 2.
- **Facet XDMF:** one `line` cell block tagged `left` = 1, `right` = 2 (default).
  With `includeTopBottom`, sorted names give `bottom` = 1, `left` = 2,
  `right` = 3, `top` = 4.
- Both XDMF grids and both tag datasets are named `Grid`. DOLFINx reads the
  volume as a 2D triangle mesh and the facet file as `Polyline` entities; this
  is the spelling FESTIM's `MeshFromXDMF` uses (`mesh_name`,
  `volume_meshtags_name`, `surface_meshtags_name` all `Grid`).
- Triangle winding is normalized to positive signed area so DOLFINx's 2D cell
  Jacobian is positive.
- **STEP:** planar faces (no solids). gmsh always writes a millimetre header, so
  the OCC geometry is rebuilt at 1000× and the model's metre values become
  correct millimetres. The report records `lengthScaleFromModel: 1000`.
- **Region manifest:** version 1 with two volume entries (`grain`,
  `grain_boundary`, material names equal to the tags) and the emitted boundary
  surfaces. Per-grain selectors (`grain_<index>`), polygons, areas, and the
  gmsh surface tags live in `<stem>.microstructure.json` instead, because the
  transport mesh collapses all grains to one tag.
- **Handoff:** `<stem>.festim-mesh.json` is the nuke-core neutral CAD → FESTIM
  payload: absolute volume/facet paths, `Grid` names, tag maps,
  `meshDimension: 2`, `regionMaterials`, `surfaceRoles`, and warnings. It is
  compatible with the existing FESTIM mesh import; the bundled **Microstructure
  2D** starter uses the same two volume tags and ships its own six-grain fixture.

## Dependencies

`numpy`, `scipy`, `shapely`, `gmsh`, `meshio`, and `h5py`. `scipy` and
`shapely` are reference/optional entries in `src/common/packages.json`
(`shapely >= 2.0,<3`), mirrored in the nuke-core package registry and
`applications/docker/environment.yml`. The module imports every heavy dependency
under a guard, so it stays importable in the minimal pytest profile; missing
dependencies return a structured error naming each one instead of a traceback.

## Tests

- `tests/python/test_microstructure_service.py` covers parameter validation,
  the forced missing-dependency guard, seed determinism, positive areas,
  degenerate-grain filtering, the report/manifest/handoff, and a DOLFINx 2D
  reader smoke (skipped without DOLFINx).
- `src/common/microstructure.test.ts` covers request defaults and rejection.
- `src/node/nuke-cad-backend-service.test.ts` covers the CLI wiring and result
  normalization.
- `src/browser/contributions/nuke-cad-command-contribution.test.ts` covers the
  headless request, the prompt flow, report opening, and cancellation;
  `nuke-cad-tools-contribution.test.ts` checks the Nuke Tools entry.

## Provenance

The workflow follows the FESTIM workshop microstructure example
(`festim-dev/FESTIM-workshop`, `04_applications/09_microstructure.md`,
Apache-2.0). The implementation is original NukeIDE code under BSD-2-Clause;
no workshop source is copied.
