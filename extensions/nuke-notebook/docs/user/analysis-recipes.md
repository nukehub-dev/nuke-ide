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

All commands are in the Command Palette. Domain commands use an explicit selection or a file dialog inside the open workspace; they never act on a path printed by a kernel, saved output text, or notebook metadata. **Insert Analysis** works without domain context by asking for a recipe and a workspace file, but a domain command passes the exact artifact kind.

## What each recipe inserts

- **OpenMC Statepoint** — Markdown origin and metadata summary, an input/dependency check, an editable `openmc.StatePoint` context-manager discovery cell, a compact tally summary, and an optional plot cell for one compatible non-mesh tally. When the selected file is the loaded OpenMC statepoint (or the active Visualizer summary matches), the preview uses the actual run mode, batches, k-effective, tally names, scores, nuclides, and filter sizes from that state; otherwise the cells discover them at runtime. It never assumes eigenvalue mode or normalization.
- **CAD Model Report** — Markdown report with the saved document name, schema version, units, parameters, bodies, feature summary, and derived volume/area only when the clean active matching document has a completed build. The generated Python cell reads an explicitly exported dimensions/properties table; the preview checks `<stem>.properties.json`, `<stem>.dimensions.csv`, and `<stem>.properties.csv` beside the document. When none exists, the cell uses an editable placeholder path and explains that the file must exist; no export is claimed or created. A dirty active CAD document is refused instead of analyzing a stale saved snapshot, and the command never saves or rebuilds the model.
- **FESTIM Results CSV** — Markdown summary of the verified CSV header, observed row count, numeric columns derived from sampled values, and missing/ragged conditions; a standard-library `csv` reader that prints the header plus first and last samples; and an optional plot cell only when at least two numeric columns are verified. Units are not inferred when the header does not record them, and no normalization is applied.
- **OpenFOAM Monitored Series** — Markdown review of the artifact's actual variable, region, units, time unit, and convergence context (only when present), its columns or monitored history series, and an explicit data-completeness label. JSON history pages with incomplete coverage stay labelled incomplete. The code cells use the Python standard library `json`/`csv` modules, print actual headers/samples, and include an optional plot cell only for verified numeric data. Reading the artifact does not require OpenFOAM or start a solver.

## Preview and revalidation

**Insert Analysis** shows the exact workspace file, origin, recipe id/version, target notebook, selected interpreter, expected dependencies, warnings, and the bounded Markdown/code cells before anything changes. Choose **Insert Below Selected Cell**, **New Jupyter Notebook**, or **Cancel**.

Insertion validates that the artifact is a regular workspace file (no symlink or outside path), previews with the recipe, then rechecks the artifact fingerprint, recipe revalidation, and target notebook anchor before applying. If the artifact or notebook changed while the preview was open, insertion is refused as stale and the preview must be opened again. Confirmed insertion adds standard nbformat 4 cells with no outputs in one undoable cell edit, marks the notebook dirty, and adds optional namespaced provenance under `nuke-notebook` that contains relative paths and version metadata rather than absolute machine paths or credentials. Removing the optional provenance leaves the cells and analysis workflow intact.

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

- The neutral notebook recipe picker cannot infer every domain artifact kind; use the domain **Analyze … in Notebook** command for explicit selection and kind.
- The optional notebook NukeAI prompt actions (**Explain Selected Cell**, **Explain Error**, **Suggest Fix**) are declarative actions registered with Core's neutral prompt-action registry and include only the selected cell source or bounded error text. They do not expose execution, install, or automatic edit targets; a suggested fix remains a manual edit, and no notebook toolbar host for these actions is wired in this change.
- No generic Visualizer data-summary recipe is registered; supported OpenMC statepoints are analyzed through `openmc.statepoint`, and other viewer formats stay in the visualizer.
