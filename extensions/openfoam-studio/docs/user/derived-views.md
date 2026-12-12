# Derived views

Derived views add a computed temperature isosurface or inlet-seeded velocity streamlines to an exact saved OpenFOAM write. They reuse the same native Visualizer as ordinary run playback: the solved frame stays visible behind the overlay, region visibility, clipping, the camera, and the field legend keep working, and a saved view reopens at its exact write.

Derived geometry is available for owned saved attempts with a readable three-dimensional volume field. The first version draws one derived layer at a time.

## Generate a view

1. Open Results → **Fields** or the Results outline and select a saved attempt, an exact written time, and a region.
2. Open the run in Visualizer. The viewer shows **Add temperature isosurface** when the write has a scalar `T` cell field in the visible region, and **Add velocity streamlines** when it has a vector `U` cell field in `m/s`.
3. Name the view, then either enter an isovalue in the native temperature unit or choose a saved inlet patch and a seed count.
4. Select **Add isosurface** or **Add streamlines**. The current frame stays visible while the geometry loads.

The actions are hidden when the required field is missing at that exact write. A missing field, an empty contour, invalid seeds, and a geometry-budget failure each report a separate message.

## Temperature isosurface

The isosurface reads `T` from one exact written frame.

- Cell values become point values with the VTK `CellDataToPointData` rule: each point receives the unweighted arithmetic mean of its incident cells. Boundary points average only the cells that exist, so a reconstructed point field is offset inward by half a cell at a boundary for a linear cell field.
- Marching cubes interpolates that point field linearly at the requested value. The value and the reported range stay in the source temperature unit.
- The value must lie inside the field range shown in the form. The range is read once when the form opens if the field is not already displayed.
- The artifact is a bounded PolyData `.vtp` with the source array name (`T`) preserved. Surfaces above the preview budget report a limit instead of returning partial geometry.

## Velocity streamlines

Streamlines seed from a saved named patch at the same exact write.

- Seeds are placed deterministically on the patch faces. The area-weighted patch velocity must point into the mesh; an outlet or a stagnant patch is rejected as an invalid seed source.
- Each seed moves inward by a fraction of the adjacent cell size until the internal mesh contains it. Seeds that cannot be placed are skipped and counted.
- Velocity is sampled as the piecewise-constant value of the containing cell; no gradient reconstruction is applied. Trajectories advance with midpoint integration in fixed arc-length steps.
- A trajectory finishes at a mesh exit, an invalid or stagnant value, or the declared step, length, or point budget. Results report requested, accepted, completed, and skipped seeds, the termination counts, and whether any line was truncated.
- Lines are colored by speed in `m/s`; the legend shows the measured range. The artifact is a bounded PolyData `.vtp` with a scalar `speed` point array. Seed positions are rendered as markers.

The form offers 1 to 64 seeds. Larger seed counts and longer integrations stay inside the preview budget.

## Save and reopen

A named view stores:

- the project, attempt id, exact time directory label, time unit, region, field identity, and source fingerprint;
- the isosurface value or the inlet patch, seed count, step length, step budget, and length budget;
- the saved Visualizer camera, display, and clip state plus the selected quantity and region visibility;
- the artifact cache identity and measured geometry summary.

Opening the view restores the exact write, region visibility, quantity and component, camera and clip, then regenerates or reuses the cached artifact. Cache entries live beside the attempt. Eviction removes the cached geometry and its metadata. The saved definition stays available and regenerates the geometry on open. Renaming a view changes only its label.

Older projects without derived views and saved comparisons without derived layers continue to open. A view whose source write or field no longer exists reports an unavailable state instead of drawing stale geometry.

## Limits

- One region and one derived layer per viewer.
- Owned saved attempts only; read-only external cases keep ordinary field playback.
- Streamlines are steady within one exact frame; they do not advance across time steps.
- Pair-view comparison, arbitrary field calculators, streamlines across moving time steps, and movie export are not part of this view.
