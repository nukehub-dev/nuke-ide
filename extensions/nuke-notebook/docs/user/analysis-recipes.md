# Analysis recipes

Domain extensions contribute reviewed analysis recipes that turn an explicitly selected workspace artifact into portable Markdown and Python cells. Insertion never executes cells, installs packages, launches a solver, rebuilds CAD geometry, or changes the source artifact.

## Available commands

| Command                                      | Command id                           | Recipe id                 | Artifact                         |
| -------------------------------------------- | ------------------------------------ | ------------------------- | -------------------------------- |
| **OpenMC: Analyze Statepoint in Notebook**   | `nuke.openmc.analyzeStatepoint`      | `openmc.statepoint`       | `.h5` / `.hdf5` statepoint       |
| **CAD: Analyze Model in Notebook**           | `nuke.cad.analyzeInNotebook`         | `nuke-cad.document`       | saved `.nuke-cad` document       |
| **FESTIM: Analyze Run CSV in Notebook**      | `nuke.festim.analyzeRunInNotebook`   | `festim.output-csv`       | CSV result export                |
| **OpenFOAM: Analyze Run Series in Notebook** | `nuke.openfoam.analyzeRunInNotebook` | `openfoam.monitor-series` | JSON or CSV monitor series       |
| **Insert Analysis**                          | `nuke.notebook.insertAnalysis`       | any registered recipe     | explicitly chosen workspace file |

All commands are in the Command Palette; **Insert Analysis** is also listed in the **Notebook** section of Nuke Tools and in the notebook **Active workbench** shortcuts. Domain commands use an explicit selection or a file dialog inside the open workspace; they never act on a path printed by a kernel, saved output text, or notebook metadata. **Insert Analysis** works without domain context by asking for a recipe and a workspace file; the selected recipe validates that file with the same domain rules as the direct command before preview, so supported FESTIM CSV and OpenFOAM monitor files reach the same review from both routes.

## Nuke Tools discovery and shortcuts

In Nuke Tools, **Insert Analysis** lives in the **Notebook** section and can be found by searching for `analysis`, `recipe`, `artifact`, or the supported artifact families: OpenMC statepoint/HDF5, CAD documents, FESTIM result CSV, and OpenFOAM series/monitor files. Pruned builds do not offer domain-specific analysis actions for extensions that are not installed.

The entry stays discoverable but disabled when the build has no registered analysis recipes, with a prerequisite explaining that a recipe-contributing domain extension must be enabled. Availability refreshes when recipe contributions register.

With a notebook editor selected in the main area (Classic or Workbench), the **Active workbench** shortcuts in Nuke Tools show **Choose Notebook Environment**, **Insert Analysis** when recipes are available, and **Toggle Notebook Outline** in that order. The shortcuts target the selected main-area notebook even when keyboard focus is in the Nuke Tools sidebar; a previously focused notebook or a split notebook with the same filename is never substituted. **Insert Analysis** still requires an explicitly selected workspace artifact, previews all cells and prerequisites, and only inserts cells on confirmation. It never runs cells, installs packages, or saves the notebook.

## What each recipe inserts

- **OpenMC Statepoint** — Markdown origin and metadata summary, an input/dependency check, an editable `openmc.StatePoint` context-manager discovery cell, a compact tally summary, and an optional plot cell for one compatible non-mesh tally. When the selected file is the loaded OpenMC statepoint (or the active Visualizer summary matches), the preview uses the actual run mode, batches, k-effective, tally names, scores, nuclides, and filter sizes from that state; otherwise the cells discover them at runtime. It never assumes eigenvalue mode or normalization.
- **CAD Model Report** — Markdown report with the saved document name, schema version, units, parameters, bodies, feature summary, and derived volume/area only when the clean active matching document has a completed build. The generated Python cell reads an explicitly exported dimensions/properties table; the preview checks `<stem>.properties.json`, `<stem>.dimensions.csv`, and `<stem>.properties.csv` beside the document. When none exists, the cell uses an editable placeholder path and explains that the file must exist; no export is claimed or created. A dirty active CAD document is refused instead of analyzing a stale saved snapshot, and the command never saves or rebuilds the model.
- **FESTIM Results CSV** — Markdown summary of the verified CSV header, observed row count, numeric columns derived from sampled values, and missing/ragged conditions; a standard-library `csv` reader that prints the header plus first and last samples; and an optional plot cell only when at least two numeric columns are verified. Units are not inferred when the header does not record them, and no normalization is applied.
- **OpenFOAM Monitored Series** — Markdown review of the artifact's actual variable, region, units, time unit, and convergence context (only when present), its columns or monitored history series, and an explicit data-completeness label. JSON history pages with incomplete coverage stay labelled incomplete. The code cells use the Python standard library `json`/`csv` modules, print actual headers/samples, and include an optional plot cell only for verified numeric data. Reading the artifact does not require OpenFOAM or start a solver.

## Preview and revalidation

Analysis confirmation opens a bounded **Review analysis** dialog before anything changes. It shows origin, recipe id/version, copyable relative artifact path, workspace root label (distinct labels for multiple roots), current destination, target notebook (a workspace-relative path such as `studies/study.ipynb` when nested, qualified by its workspace-root label in multi-root workspaces), confirmed notebook interpreter or suggested environment, expected dependencies, warnings, cell count, and expandable generated Markdown/code cells. The environment is labelled **Suggested environment** until a notebook target is confirmed, and a new-notebook destination uses the workspace-suggested environment rather than an existing notebook's confirmed interpreter. Long paths wrap; cells preserve whitespace and explicitly note preview truncation while insertion uses the complete validated source. The body scrolls between a fixed header and a wrapping action row, initial focus lands on **Cancel**, and focus returns when the dialog closes. Footer actions are **Cancel**, **New Jupyter Notebook**, and **Insert Below Selected Cell**, shown only when permitted. Choosing **New Jupyter Notebook** from an existing notebook regenerates the preview for the untitled destination before confirmation. Escape or **Cancel** leaves the notebook untouched.

Insertion validates that the artifact is a regular workspace file (no symlink or outside path), previews with the recipe, then rechecks the artifact fingerprint, recipe revalidation, target notebook anchor and interpreter target identity, revision and confirmation state before applying. If the artifact, recipe, notebook, selection, target or interpreter confirmation changed while review was open, insertion is refused as stale with a warning and the preview must be opened again. Confirmed insertion adds standard nbformat 4 cells with no outputs in one undoable cell edit, marks the notebook dirty, and adds optional namespaced provenance under `nuke-notebook` that contains relative paths and version metadata rather than absolute machine paths or credentials. Removing the optional provenance leaves the cells and analysis workflow intact.

## Portability and paths

Generated cells use a path relative to the notebook location when the notebook is saved in the workspace. If the notebook is unsaved, the preview uses a workspace-relative placeholder and adds a warning to adjust the path constant after choosing a save location. Saved cells and provenance never contain the local machine's absolute workspace path. Keep the artifact at the relative path, or edit the generated path constant in the cell, when moving a notebook.

## Dependencies

Dependencies are listed in the preview for transparency; insertion never installs them. The selected notebook environment must provide the packages the generated cells import.

| Recipe                    | Standard library                 | Optional / conditional dependencies                            |
| ------------------------- | -------------------------------- | -------------------------------------------------------------- |
| OpenMC Statepoint         | —                                | `openmc` and `numpy`; `matplotlib` when a plot is inserted     |
| CAD Model Report          | `pathlib`, `csv`, `json`         | None; `pandas`/`numpy` are mentioned only as optional comments |
| FESTIM Results CSV        | `pathlib`, `csv`                 | `matplotlib` when a plot is inserted                           |
| OpenFOAM Monitored Series | `pathlib`, `json`, `csv`, `math` | `matplotlib` when a plot is inserted                           |

Optional plot cells guard the `matplotlib` import and print a skip message when it is unavailable.

## Static metadata versus rerunnable cells

Preview metadata is a snapshot at insertion time: document structure, column names, loaded statepoint metadata, and warnings describe the artifact then. The inserted Python cells are rerunnable: each run reopens the current file at the relative path, so results change if the file changes. Nothing runs automatically when you open or insert into a notebook, and re-running a cell never starts a solver, runs a CAD script, rebuilds geometry, or installs packages.

## Verified Open in Visualizer

For the OpenMC Statepoint recipe, insertion offers **Open in Visualizer** through the verified artifact flow (`nuke.viz.openVerifiedArtifact`). The command is invoked only with a preview-issued single-use authorization bound to the workspace file fingerprint, rechecks workspace containment and file existence, and routes only supported statepoint/HDF5/data files through the existing OpenMC/Visualizer openers. It never runs arbitrary commands or shell commands.

## Limitations

- Generic **Insert Analysis** relies on each recipe's validation for the chosen file. Legacy third-party recipes without a resolver are accepted only when their exact recipe id matches the artifact kind; otherwise use their direct domain **Analyze … in Notebook** command.
- The optional notebook NukeAI prompt actions (**Explain Selected Cell**, **Explain Error**, **Suggest Fix**) are declarative actions registered with Core's neutral prompt-action registry and include only the selected cell source or bounded error text. They do not expose execution, install, or automatic edit targets; a suggested fix remains a manual edit, and no notebook toolbar host is provided for these actions.
- No generic Visualizer data-summary recipe is registered; supported OpenMC statepoints are analyzed through `openmc.statepoint`, and other viewer formats stay in the visualizer.
