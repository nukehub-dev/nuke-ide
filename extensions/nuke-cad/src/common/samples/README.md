# Example-project samples

Ready-made entries for the **New Document → Example projects** picker. The
document samples are the JSON content of a `.nuke-cad` document, imported by
`src/common/sample-projects.ts`; created documents are deep copies, never the
shared module object.

| File                              | Size    | Source                                                                                                      |
| --------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `gui_pincell.json`                | 8.3 KB  | Generated from `tests/e2e/assets/gui_pincell.nuke-cad` (in-repo GUI-authored pincell fixture).              |
| `gui_box.json`                    | 6.3 KB  | Generated from `tests/e2e/assets/gui_box.nuke-cad` (primitive component-template fixture).                  |
| `gui_cylinder.json`               | 4.0 KB  | Generated from `tests/e2e/assets/gui_cylinder.nuke-cad` (primitive component-template fixture).             |
| `gui_tube.json`                   | 7.5 KB  | Generated from `tests/e2e/assets/gui_tube.nuke-cad` (primitive component-template fixture).                 |
| `gui_sphere.json`                 | 3.4 KB  | Generated from `tests/e2e/assets/gui_sphere.nuke-cad` (primitive component-template fixture).               |
| `gui_cone.json`                   | 4.5 KB  | Generated from `tests/e2e/assets/gui_cone.nuke-cad` (primitive component-template fixture).                 |
| `gui_plate_with_hole.json`        | 8.4 KB  | Generated from `tests/e2e/assets/gui_plate_with_hole.nuke-cad` (primitive component-template fixture).      |
| `gui_l_bracket.json`              | 10.2 KB | Generated from `tests/e2e/assets/gui_l_bracket.nuke-cad` (mechanical component-template fixture).           |
| `gui_flange.json`                 | 10.4 KB | Generated from `tests/e2e/assets/gui_flange.nuke-cad` (mechanical component-template fixture).              |
| `gui_stepped_shaft.json`          | 6.3 KB  | Generated from `tests/e2e/assets/gui_stepped_shaft.nuke-cad` (mechanical component-template fixture).       |
| `gui_pipe_with_bore.json`         | 7.5 KB  | Generated from `tests/e2e/assets/gui_pipe_with_bore.nuke-cad` (mechanical component-template fixture).      |
| `gui_bolt_circle_plate.json`      | 6.9 KB  | Generated from `tests/e2e/assets/gui_bolt_circle_plate.nuke-cad` (mechanical component-template fixture).   |
| `gui_hex_cell.json`               | 15.8 KB | Generated from `tests/e2e/assets/gui_hex_cell.nuke-cad` (nuclear component-template fixture).               |
| `gui_control_rod_guide_tube.json` | 5.7 KB  | Generated from `tests/e2e/assets/gui_control_rod_guide_tube.nuke-cad` (nuclear component-template fixture). |
| `gui_assembly_grid_plate.json`    | 19.0 KB | Generated from `tests/e2e/assets/gui_assembly_grid_plate.nuke-cad` (nuclear component-template fixture).    |
| `tokamak_with_divertor.json`      | 404 KB  | Generated from `tests/e2e/assets/tokamak_with_divertor.nuke-cad` (in-repo GUI-authored fixture).            |
| `tokamak_full.json`               | 404 KB  | Generated from `tests/e2e/assets/tokamak_full.nuke-cad` (in-repo GUI-authored full-360° fixture).           |
| `arc_sector.json`                 | 1.1 MB  | Generated from `tests/e2e/assets/arc_sector.nuke-cad` (Paramak ARC V3A 10° sector).                         |
| `w7x/w7x_geometry.json`           | 6.5 KB  | Committed W7-X inventory metadata (10 coil shapes, 5 shells, source hash); not generated.                   |
| `w7x/w7x_study.json`              | 2.5 KB  | Committed measured 4/5/6-module coil-study reports (same source hash); not generated.                       |
| `w7x/w7x_coils.json`              | 67 KB   | Committed 10 coil centerlines + reference metrics for the native shape study; not generated.                |

The `.nuke-cad`-derived JSON files are **generated, not committed**:
`scripts/copy-cad-samples.js` copies the canonical `.nuke-cad` fixtures here
during `yarn build` (and before `yarn test:ts`). The e2e assets remain the
single source of truth; edit the fixture and rebuild instead of editing the
generated JSON.

`w7x/w7x_geometry.json` is the exception: a small hand-maintained committed
asset, not a document and not generated from a fixture. It records the
reference STEP's file name, MIT license, SHA-256 hash, byte size, `m`
source/document units, display tolerance, and overlap gate, plus the expected
10 coil shapes × 5 module copies and 5 shell solids (indices, face counts,
volumes). The
generator uses it to validate the external STEP and plan 15 imported bodies and
55 assembly instances; the ~47 MB STEP itself is never bundled here.

`w7x/w7x_study.json` is the matching committed study report for the same pinned
STEP: measured module pitch/span, uncovered sector or overlap, minimum coil
clearance, and coil/coil + coil/shell intersection volumes for 4, 5, and 6
modules. **Create W7-X Coil Study…** uses it to mark each layout as a design
study; the report is a small metadata asset, never geometry.

`w7x/w7x_coils.json` holds the ten reference coil centerlines (121 samples
each, first point repeated at the end), reference volume/area/bbox/centre per
shape, the five module transforms, and the source hash/license. It is committed
metadata derived from the MIT-licensed STEP, never the STEP itself. The native
**W7-X coil shape study** card uses it to build 10 editable `coilSweep` bodies
and 50 assembly instances with no external download or `.parts` folder.

The **ARC blanket sector (10°)** document is generated from
`paramak.arc_from_2026_paper` profiles (MIT): five revolved layers (FLiBe
blanket, FLiBe first wall, tungsten first wall, neutron shield, outer blanket
wall) through a 10° sector. It is an approximate geometry, not the paper's
companion OpenFOAM mesh; the layers overlap and need trims for a clean
simulation export.

## Provenance and attribution

- **Pincell demo** — authored in this repository as a three-body GUI document
  (fuel, clad, moderator) for the nuke-cad e2e suite. No external asset is
  included.
- **Primitive component templates** — box, cylinder, tube, sphere, cone, and
  plate-with-hole are authored in this repository as GUI-path documents
  (`src/browser/document/gui-build-primitives.test.ts`). They are the
  geometry-bearing starters in the New Document picker, not example projects;
  no external asset is included.
- **Mechanical component templates** — L bracket, flange, stepped shaft, pipe
  with bore, and bolt-circle plate are authored by
  `src/browser/document/gui-build-mechanical.test.ts` from the same GUI-path
  APIs; no external asset is included.
- **Nuclear component templates** — hex cell, control-rod guide tube, and
  assembly grid plate are authored by
  `src/browser/document/gui-build-nuclear.test.ts`; no external asset is
  included.
- **ARC blanket sector (10°)** — generated from the Paramak ARC V3A model
  (`paramak.arc_from_2026_paper`, MIT); approximate FLiBe/tungsten layering with
  no coils, materials, or flow-path surfaces.
- **Tokamak sector (180°) / Tokamak (full 360°)** — both documents are authored
  in this repository (`src/browser/document/gui-build-tokamak.test.ts`) by
  rebuilding the Paramak `tokamak_with_pf_tf_magnets_divertor` reference model
  as GUI features. The sector keeps the 180-degree reference; the full variant
  turns every revolve and the TF pattern through 360 degrees, drops the
  symmetry wedge, and patterns the six inner-leg ribbons across the full ring.
  Paramak (fusion-energy/paramak, MIT) is the upstream reference for the
  geometry; only the derived JSON documents are shipped here, not the reference
  STEP.
- **Full W7-X stellarator / W7-X generator / native coil shape study** — the
  reference STEP is not bundled. The two external cards can download
  `scaled_w7x_stellarator.step` (~47 MB; Proxima Fusion, MIT) from
  <https://github.com/proximafusion/open_stellarator_models> or take a local
  copy. The reference card imports it through the CAD assembly path; the
  generator card validates it against `w7x/w7x_geometry.json` and builds 15
  imported bodies with 55 assembly instances (valid five-module layout only).
  The STEP is stored in the saved document's `<document-stem>.parts/` folder and
  referenced relatively, so the resulting project is self-contained. The
  download runs through the NukeIDE backend, avoiding renderer
  CORS/proxy/content-blocker failures. The download URL is pinned to commit
  `af86bcaee80301e02a099f9fcecaf5849b053231` so upstream model changes cannot
  silently swap the sample.

  The native shape-study card is self-contained: it builds 10 editable
  `coilSweep` bodies from the committed `w7x/w7x_coils.json` centerlines and
  places 50 instances across five modules, with no external source or `.parts`
  folder. Its sweeps approximate the reference B-reps and block simulation
  export. Cite `Proxima_Fusion_Open_Stellarator_Models_2025` when reusing the
  model. No reference STEP, tessellation, or cache is shipped in this
  repository.

The generated pincell JSON is byte-identical to its test fixture;
`sample-projects.ts` adds display-only body colors (red fuel, grey clad) and a
`0.22` moderator opacity so the nested cylinders are visible on first open. The
generated tokamak JSON files are byte-identical to their fixtures; the sample
decorators add four `booleanCut` features that trim the fixtures' known
cross-body overlaps while keeping both bodies and tool labels. The fixtures
themselves still carry the overlaps so the build-warning policy stays covered.
The sector sample uses `0.015` as its display tolerance; the full 360° sample
uses `0.04` because the doubled torus would otherwise exceed the viewport read
budget. The sector's first build is expensive (23 bodies, pattern and boolean
clipping) and the full model builds 22 bodies (28 solids after the six inner-leg
patterns) with 12 TF coils; both are labeled **Large model**.
