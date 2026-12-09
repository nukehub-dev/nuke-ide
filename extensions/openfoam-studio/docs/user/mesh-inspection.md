# Mesh Inspection

Mesh inspection keeps the checked mesh in the editor and shows the quality distribution beside it. Open it from **Case → Build and check mesh → Inspect mesh** after a build, from a mesh-quality finding in Run Review, or by reopening a saved project whose build folder still contains a checked mesh.

The dock reads the bounded evidence retained with the build. It does not rebuild the case, rerun `checkMesh`, or start a solver.

## What the dock shows

- The selected region, metric, and unit.
- The exact analyzed cell count and the finite sample count. Non-finite samples are excluded from bounds and buckets and remain visible as a separate count.
- Metric bounds and a bounded histogram. Every bucket count is exact for the retained mesh.
- The selected-cell count for a bucket range, typed metric range, or named set.

The first delivery exposes four cell metrics written by the checked mesh:

| Metric            | Array             | Unit  | Meaning                                                                    |
| ----------------- | ----------------- | ----- | -------------------------------------------------------------------------- |
| Non-orthogonality | `nonOrthoAngle`   | `deg` | Angle between the face normal and the vector between adjacent cell centres |
| Skewness          | `skewness`        | —     | Face interpolation skewness                                                |
| Cell volume       | `cellVolume`      | `m³`  | Cell volume                                                                |
| Cell volume ratio | `cellVolumeRatio` | —     | Ratio of neighbouring cell volumes                                         |

All four are cell-associated. Face metrics need an explicit tested mapping before they can select cells, so they are not shown here.

## Select cells

- Click one histogram bar to select exactly that bucket. Shift-click a second bar to extend the range. A value on a shared bucket edge belongs to the higher bucket.
- Enter an inclusive lower and upper bound, then select **Apply range**. A bucket-aligned range counts locally; any other range asks the backend for the exact finite-cell count.
- Named sets appear for a named Gmsh mesh when the exported mesh carries the source cell zone. Selecting a set uses its exact cell count.

The selection summary names the metric or set and the selected range. **Show selected cells** uses the same bounds as the count and shows selected interior cells. **Fit selection** frames the visible cells without reloading the mesh. **Clear selection** removes the threshold and the selection.

The native viewer opens in the editor and is reused for later selections in the same build. Switching metrics or regions updates the active array and threshold without reloading the mesh, so the camera is not reset. Cell selection, boundary-patch selection, and region visibility stay independent: mesh inspection changes only the cell threshold described here.

## Failed and partial checks

A failed `checkMesh` still returns its owned log and any quality evidence that can be read independently. The dock marks the build **Mesh check failed**, keeps the histogram when the quality fields were written, and leaves **Open checkMesh log** beside the evidence. If only an aggregate warning is available, the histogram is shown with the filter identified as your selected range rather than as a `checkMesh` bad-cell set.

For a fluid–solid build this slice inspects the fluid region only. The solid row stays visible and reports why it is unavailable instead of substituting fluid values. The solid `checkMesh` log remains available from Case.

## Reopening and stale evidence

Reopening a project restores inspection from the newest checked mesh retained under `<project>.builds/`. Evidence keeps its build id, input revision, and mesh fingerprint. A rebuild, project switch, or region change rejects an earlier response, so an old selection cannot paint a new mesh. A retained failed build keeps its own label and revision.

## Limits

- The dock needs the same Python environment as the field reader, with PyVista and VTK available.
- The exported mesh must stay within the native viewer's 256 MiB artifact budget.
- The fluid region is the only region exported for a fluid–solid build in this slice.
- A typed range is a user-selected filter. It is not presented as an exact `checkMesh` bad-element set.

See [Getting Started](getting-started.md) for the build workflow, and [Run Review](run-review.md) for the findings that lead into mesh checks.
