# Nuke Notebook

Native scientific notebooks in NukeIDE. Nuke Notebook uses the existing **Jupyter Notebook** editor (`jupyter-notebook`), standard `.ipynb` files and stock Jupyter kernels. It adds target-aware local Python sessions, safe passive output, result navigation and domain analysis handoffs without a proprietary notebook format.

## Guides

- [Notebooks](user/notebooks.md) — creating, selecting an environment, running cells, saving and opening notebooks.
- [Scientific results](user/results.md) — outline navigation, output actions, pins and comparisons.
- [Analysis recipes](user/analysis-recipes.md) — Analyze in Notebook handoffs for OpenMC, CAD, FESTIM, OpenFOAM and Visualizer.
- [Compatibility and trust](user/compatibility.md) — plugin profiles, standard Jupyter interoperability and passive-output safety.
- [Migration guide](user/migration.md) — Classic/Workbench opt-in, `.nuke-ide` settings, profile rollback, personal plugin conflicts, launch.json, recovery copies and external JupyterLab fallback.
- [Native controller](dev/native-controller.md) — Theia kernel adapter, execution queue and document identity.
- [Runtime](dev/runtime.md) — Python helper framing, target execution, lifecycle and cleanup.
- [Files and trust](dev/files-and-trust.md) — standard nbformat contract, reliable saves and passive output policy.
- [Results and analysis](dev/results-and-analysis.md) — results dock, pins, comparisons, artifact handoff and analysis recipes.

## Quick start

1. Open or create a standard `.ipynb` file with **New Jupyter Notebook**. Notebooks use the Classic Theia toolbar by default; set `nuke.notebook.interface` to `workbench` to opt into the responsive Nuke Notebook toolbar on the next open.
2. Select a Python environment with **Select Kernel** (or **Nuke Notebook: Choose Environment**). NukeIDE shows the target path, Python version and notebook readiness before a process starts.
3. Run a cell or **Run All**. The notebook stays on its live interpreter until you explicitly switch; switching asks before losing variables.
4. Save and reopen the file in NukeIDE or JupyterLab. Code, Markdown, raw cells, cell IDs, metadata and saved outputs round-trip as standard nbformat 4.

Nuke Notebook is optional and can be excluded with `NUKE_EXCLUDE_EXTENSIONS=nuke-notebook`. Existing Jupyter servers and non-Python kernels stay editable; native execution is limited to verified local Python targets.
