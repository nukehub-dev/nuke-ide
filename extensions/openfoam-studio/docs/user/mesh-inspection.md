# Mesh Inspection

Mesh inspection keeps the checked mesh in the editor and shows the quality distribution beside it. Open it from **Case → Build and check mesh → Inspect mesh** after a build, from a mesh-quality finding in Run Review, or by reopening a saved project whose build folder still contains a checked mesh.

The dock reads the bounded evidence retained with the build. It does not rebuild the case, rerun `checkMesh`, or start a solver.

## What the dock shows

- The selected region, metric, and unit.
- The exact analyzed cell count and the finite sample count. Non-finite samples are excluded from bounds and buckets and remain visible as a separate count.
- Metric bounds and a bounded histogram. Every bucket count is exact for the retained mesh.
- The selected-cell count for a bucket range, typed metric range, Gmsh zone, or checker cell set.
- The region's check state, mesh fingerprint, artifact size, and owned `checkMesh` log.

A supported fluid–solid build exposes both regions. Each region keeps its own artifact, fingerprint, metrics, named sets, check state, and log. An older single-artifact record still opens under its existing region. A partly failed build keeps the readable region inspectable and names why the other region is unavailable, with its log still reachable.

The inspector exposes four cell metrics written by the checked mesh:

| Metric            | Array             | Unit  | Meaning                                                                    |
| ----------------- | ----------------- | ----- | -------------------------------------------------------------------------- |
| Non-orthogonality | `nonOrthoAngle`   | `deg` | Angle between the face normal and the vector between adjacent cell centres |
| Skewness          | `skewness`        | —     | Face interpolation skewness                                                |
| Cell volume       | `cellVolume`      | `m³`  | Cell volume                                                                |
| Cell volume ratio | `cellVolumeRatio` | —     | Ratio of neighbouring cell volumes                                         |

All four are cell-associated. Face metrics need an explicit tested mapping before they can select cells, so they are not shown here.

## Checker cell sets

OpenFOAM v2606 `checkMesh` writes failed-check membership as OpenFOAM `cellSet` files under `constant[/<region>]/polyMesh/sets`. The inspector reads only `cellSet` membership. Face and point sets are named as unavailable instead of being presented as cell selections.

Each exported region carries the original OpenFOAM cell labels. A checker set is mapped through those labels, so the selected cells stay the same even when the VTK cell order differs from the OpenFOAM order. A set appears only when its exported mask matches the retained labels for that build and region. Duplicate, out-of-range, partial, stale, or missing membership stays unavailable with a named reason and the region's log link.

Checker cell sets appear under **Checker cell sets**, separate from **Gmsh zones** and from user-selected metric ranges. Selecting one shows its exact count.

## Select cells

- Click one histogram bar to select exactly that bucket. Shift-click a second bar to extend the range. A value on a shared bucket edge belongs to the higher bucket.
- Enter an inclusive lower and upper bound, then select **Apply range**. A bucket-aligned range counts locally; any other range asks the backend for the exact finite-cell count.
- Named Gmsh zones appear for a named Gmsh mesh when the exported mesh carries the source cell zone.
- Checker cell sets appear when v2606 wrote a verified cellSet for the checked region.

The selection summary names the metric or set and the selected range. **Show selected cells** uses the same bounds as the count and shows selected interior cells. **Fit selection** frames the visible cells without reloading the mesh. **Clear selection** removes the threshold and the selection.

The native viewer opens in the editor and is reused for later selections in the same build. Switching regions loads the other region into that same viewer instead of opening another editor tab. Switching metrics updates the active array and threshold without reloading the mesh, so the camera is not reset. Cell selection, boundary-patch selection, and region visibility stay independent: mesh inspection changes only the cell threshold described here.

## Failed and partial checks

A failed `checkMesh` still returns its owned log and any quality evidence that can be read independently. The dock marks the affected region **checkMesh failed**, keeps the histogram when the quality fields were written, and shows the structured error counts beside the log. If only an aggregate warning is available, the histogram is shown with the filter identified as your selected range rather than as a `checkMesh` bad-cell set.

For a fluid–solid build, one region can fail while the other stays readable. The failed region keeps its own log and check state; the readable region keeps its artifact, metrics, and sets. If a region artifact cannot be read at all, its row stays visible with the named reason.

## Run Review handoff

A mesh-quality finding from Run Review opens the inspector at the retained build and region. When the finding has verified checker membership, the inspector also selects that set and shows its count. A finding with only aggregate evidence keeps its owned log link and does not invent a cell selection. The receiver revalidates the build, region, and region mesh fingerprint before selecting anything. With NukeAI, a selected checker set or aggregate check row also offers **Explain with AI**; **Open evidence** rechecks the same build, region, fingerprint, and membership before reopening the inspector.

## Reopening and stale evidence

Reopening a project restores inspection from the newest checked mesh retained under `<project>.builds/`. Evidence keeps its build id, input revision, and per-region mesh fingerprint. A rebuild, project switch, or region change rejects an earlier response, so an old selection or a delayed region load cannot paint the current mesh. A retained failed build keeps its own labels and revisions.

## Limits

- The dock needs the same Python environment as the field reader, with PyVista and VTK available.
- Each exported region must stay within the native viewer's 256 MiB artifact budget.
- Checker cells are cell sets only; face-set overlays are not part of this delivery.
- A typed range is a user-selected filter. It is not presented as an exact `checkMesh` bad-element set.
- Checker membership is verified only for v2606 builds that retain original OpenFOAM cell labels.

See [Getting Started](getting-started.md) for the build workflow, and [Run Review](run-review.md) for the findings that lead into mesh checks.
