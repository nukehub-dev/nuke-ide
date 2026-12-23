# Scientific results

Nuke Notebook keeps the default view focused on code and outputs and makes scientific results inspectable without turning every cell into a full viewer.

## Outline and execution state

- The **Outline** lists Markdown headings and cell labels with stable row identities. In Classic it opens as a keyboard picker; in Workbench **Outline** opens a filterable dock with nested sections/code cells, current-section highlight, execution badges, collapse/expand, **Jump to running/failure** and a **Run Section** footer for the current section. Collapsing a section changes the view only; jumping to a heading or error never runs code.
- Cells show distinct states: running, queued, failed, interrupted, changed since execution and saved output from an earlier session. Saved notebook error outputs count as failed even when runtime metadata is missing. Editing a cell marks its previous result as out of date; NukeIDE does not claim full dependency analysis.
- **Jump to Running**, **Jump to Failure**, **Next Error**, **Previous Error** and **Run Section** operate on the active notebook. **Run Section** snapshots the section at dispatch and skips cells that were removed or edited while queued. It never runs on navigation.
- Long output starts bounded with **Expand**, **Find** and **Copy**. Truncation during execution is shown separately from output hidden by the viewer.

## Rich outputs and safety

- Plain text, stdout/stderr, tracebacks, safe JSON, PNG/JPEG, HTML tables and markdown render through the built-in notebook renderers under host-owned policy.
- `application/vnd.plotly.v1+json` scatter, line, bar and small heatmap traces and structured `application/vnd.dataresource+json` tables can be viewed as bounded local SVG charts or tables with a plain data route. Charts show axes, ticks, present titles/units, log axes, legend entries distinguished by line dash styles as well as color, keyboard sample inspection and sampled/shortened labels. Error bars are not parsed or drawn.
- Numeric charts with an unambiguous table mapping can toggle between the chart and its data table without changing the output identity. Table views show at most 200 preview rows and state clearly whether search and sort cover the full data or only the preview rows. Nulls sort last, stable sorting preserves equal-value order, and numeric precision is preserved.
- Table cells support click/Shift selection, arrow-key navigation, Ctrl/Cmd+C range copy as TSV and explicit **Export CSV (raw numeric)** / **Export CSV (spreadsheet-safe)** actions through a host save dialog. Exports never modify the saved notebook output.
- The underlying saved MIME bundle is preserved unchanged; display projections, truncation and sampling never rewrite it.
- HTML, SVG, links, widgets and unknown MIME types are treated as untrusted passive content. Nothing in a saved output can execute scripts, start kernels, open arbitrary paths or trigger package installs. Malformed or oversized values fall back to a compact placeholder.
- **Copy Text**, **Clear Output** and **Open in Visualizer** appear as output actions. **Copy Text** copies only a safe plain-text/stream preview. **Open in Visualizer** accepts only a verified supported workspace artifact explicitly chosen by the user, never a path printed by a kernel or stored in inert metadata.

## Notebook Results dock

- **Toggle Notebook Results** opens or hides the **Notebook Results** dock for the active notebook. Its tabs show the current live output preview, **Pinned** snapshots and **Compare**.
- **Show Output in Results** (also in the Workbench cell **Cell** menu for cells with outputs) opens the dock focused on that exact output, revalidating the current output identity first; a stale or replaced output is refused with a bounded message.
- **Pin Output** freezes a completed output with its run label, timestamp, target display name, field, axes, units, normalization and source-cell link. Updates and later runs never mutate an existing pin; deleting the source marks the pin detached. Pins live in memory and are bounded by count and size.
- Pins can be removed with **Unpin Output**. Export is always an explicit action: **Export CSV (raw numeric)**, **Export CSV (spreadsheet-safe)**, **Export JSON** or **Copy Output Text**. Pinning and pin UI actions never dirty the notebook.
- **Compare Outputs** chooses a baseline and latest result from pins or current outputs. **Compare** overlays compatible series only when quantity, units, coordinate grid, bin edges, score, normalization and region match exactly. Unknown or incompatible data is shown side by side with a reason. Table results require explicit x and y column choices.
- Compatible comparisons show a signed difference and a relative difference (`(latest - baseline) / |baseline|`) with masked entries and reasons for zero/non-finite baselines or mismatched sample counts. Overlay series use line dash styles in addition to color, and sampled/shortened labels stay visible. NukeIDE reports descriptive differences only and does not infer statistical significance.
- **Copy Output Text** copies the safe plain-text/stream preview of a selected pin or output when the clipboard is available. **Open Verified Workspace Artifact** opens an explicitly authorized, allowlisted action only after rechecking the workspace file fingerprint; saved metadata or printed strings cannot invoke it.

## Analysis handoffs

- Domain extensions contribute reviewed analysis recipes. **Insert Analysis** previews a recipe's portable Markdown and Python cells for an explicitly selected workspace artifact before anything changes.
- The preview shows the exact file, origin, recipe/version, target notebook, interpreter, expected dependencies, warnings and bounded code/Markdown text. Confirm with **Insert Below Selected Cell**, **New Jupyter Notebook** or **Cancel**; cancelling changes nothing.
- If the artifact, notebook or selected insertion cell changes while the preview is open, insertion is refused as stale and the preview must be generated again. Insertion adds standard cells with no outputs in one undoable edit, marks the notebook dirty and never executes code, installs packages or starts simulations.
- Optional provenance metadata is namespaced, versioned, path-free and removable; removing it leaves the notebook cells and workflow intact. The new-notebook action opens an untitled standard notebook with the inserted cells marked dirty, and leaves saving to the normal **Save As** flow.
- When invoked without domain context, **Insert Analysis** lets you pick a registered recipe and workspace file; domain extensions normally pass the artifact kind explicitly.

## Static previews and Visualizer

Saved 3D or field outputs show an inline static preview, source label, field, units, approximate size and **Open in Visualizer** when a supported workspace artifact is available. A build without Visualizer keeps the passive image and file information; opening a notebook never loads a heavy 3D viewer or starts Python.
