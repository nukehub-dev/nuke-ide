# Run monitor and Results outline

The run monitor charts solver residuals and Courant number from a saved attempt's owned log. The Results outline is a separate optional tree for attempts, regions, patches, writes, saved samples, and the saved comparison. Both are dockable: keep the Visualizer, the dashboard, and either view open together.

## Open the monitor

- Run **Open OpenFOAM Run Monitor** from the Command Palette.
- From Results, the **Run monitor** action opens the same dockable view on the selected attempt.
- The monitor follows the active project. Opening another project clears the previous attempt and history.

The monitor needs a saved `.nuke-openfoam` project with at least one attempt. It reads the attempt-owned solver log and never starts a solver or writes case files.

![Run monitor with residual and Courant charts for a saved icoFoam attempt](images/openfoam-run-monitor.png)

## Select an attempt and compare

Use **Attempt** to follow the live attempt or any saved attempt. A live attempt shows **live** and keeps reading as the solver appends to its log. A completed attempt is read once and then marked complete.

**Comparison overlay** draws a second attempt with dashed lines. The overlay is accepted only when the quantity, region, unit, and evaluation basis match. The project's pinned Results reference is selected by default; choosing **No overlay** hides it.

The legend names the attempt, equation or measurement, unit, basis, and native time unit. Select a legend row to show or hide its series.

## Residuals and Courant number

- **Residuals** use a logarithmic vertical scale. The default series is the first initial residual per equation per time step; the separate final-residual series uses the last final residual in that step. The legend shows that basis.
- **Courant number** uses a separate linear chart. The maximum keeps the largest value reported in the step; the mean keeps the last reported value.
- Corrector rows inside one time step are folded into the step sample. A wrapped or split solver line is joined before parsing; a trailing partial line waits for the next read.

Choose **Solver time** or **Iteration** for the horizontal axis. Iteration is available when the log proves a global iteration or when the series has one sample per solver step. The axis and the zoom window stay in place while new samples arrive. Use **Zoom in**, **Zoom out**, and **Reset zoom** to inspect a window; both charts share the window.

OFFBEAT time keeps the log's native hours. It is never converted to seconds or silently compared with a seconds history.

## Link a chart sample to a written field

Select a written sample on a chart or in **Written samples**. The monitor resolves the sample's exact solver-time string against the selected attempt's field inventory:

- An exact directory name wins.
- A numeric alias is accepted only when exactly one write has that value.
- A different time unit, several aliases, or a missing region leaves the sample unlinked.

A linked residual sample opens the Visualizer at that exact attempt, write, region, and field. Courant samples mark the written time and select without opening a field because Courant is not a written field. An unlinked sample stays visible and reports **No local write** with the reason; it never opens a guessed time. The history remains readable when an older attempt has no local fields.

While the saved-run Visualizer is open, the monitor marks the plotted sample at the frame the Visualizer displays. Changing the displayed time updates the marker through the viewer's frame-settings event; the marker clears while a frame loads, when the viewer closes, and when the project or monitored attempt changes. The cursor never selects a chart sample or writes the project.

The history status line reports complete or incomplete coverage, bytes read, and the reason. Long logs are read in bounded pages; residual extrema and coverage come from the full inspected window, not only the plotted points. A partial trailing line has a temporary status while the solver writes. Skipped oversized lines remain flagged even after paging reaches the end of the file.

## Analyze monitor series in a notebook

Run **OpenFOAM: Analyze Run Series in Notebook** (`nuke.openfoam.analyzeRunInNotebook`) from the Command Palette and choose a workspace JSON or CSV monitor artifact (for example an exported history page with `series` and `samples`, or a simple `metadata` plus `series` document). The same **OpenFOAM Monitored Series** recipe and validation are available through generic **Insert Analysis** in Nuke Notebook. The preview preserves variable, region, units, time unit, and convergence context only when present and labels incomplete coverage explicitly. Inserted standard-library JSON/CSV cells read the file as stored and include an optional plot cell only for verified numeric data; reading a monitor artifact never requires the OpenFOAM toolchain or starts a solver. See [Analysis recipes](../../../nuke-notebook/docs/user/analysis-recipes.md).

## Navigate the Results outline

Run **Open OpenFOAM Results Outline** to open the outline in a dock. It groups:

- the saved comparison, with one row per pane;
- attempts, then their regions, named patches, writes, and the fields at the selected write;
- saved point, plane, and line samples.

Filter with the search field. Filtering keeps the matching rows and their ancestors.

Selection and visibility are separate:

- Selecting a row sets the outline selection and does not hide or show any region.
- The eye control changes that region’s visibility in the saved-attempt Visualizer while keeping the selection, field, and time. Keep at least one region visible.
- **Open in Visualizer** opens the selected attempt, write, and field with the outline’s visible regions. **Isolate patch** opens a separate surface view of the saved patch geometry at its region’s latest available write.
- **Reopen saved comparison** restores the project's saved two-pane comparison.
- **Open sample** opens Results on Sampling with that saved sample selected, scrolls the **Saved sample** control into view, and focuses it. It does not save or change the project.

Keyboard: use **Up** and **Down** to move, **Home** and **End** for the first and last row, **Right** to expand or enter a child, **Left** to collapse or return to the parent, and **Enter** or **Space** to select. **Focus** returns to the selected row; the **Focus OpenFOAM Results Outline** command does the same after an adjacent view closes.

The outline is optional. Run, Results, and the Visualizer keep working with both docks closed.
