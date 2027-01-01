# Nuke Notebook

Native scientific notebooks in NukeIDE. Nuke Notebook uses the existing **Jupyter Notebook** editor (`jupyter-notebook`), standard `.ipynb` files and stock Jupyter kernels. It adds target-aware local Python sessions, safe passive output, result navigation and domain analysis handoffs without a proprietary notebook format.

## Guides

- [Notebooks](user/notebooks.md) — Workbench interface, creating and opening notebooks, selecting an environment, running cells, saving and keyboard shortcuts.
- [Scientific results](user/results.md) — outline navigation, images, Plotly figures, animated outputs, portable 3D meshes, tables, widgets, pins, output comparisons and reference data comparison.
- [Analysis recipes](user/analysis-recipes.md) — Analyze in Notebook handoffs for OpenMC, CAD, FESTIM, OpenFOAM and Visualizer.
- [Compatibility and trust](user/compatibility.md) — Classic fallback, native execution and plugin inventory, personal plugin handling, standard Jupyter interoperability, external JupyterLab fallback and passive-output safety.
- [Plugin inventory](dev/plugin-inventory.md) — single built-in plugin inventory, isolated download verification, per-launch staging, packaged runtime validation and minimal builds.
- [Native controller](dev/native-controller.md) — Theia kernel adapter, execution queue and document identity.
- [Runtime](dev/runtime.md) — Python helper framing, target execution, lifecycle and cleanup.
- [Files and trust](dev/files-and-trust.md) — standard nbformat contract, reliable saves and passive output policy.
- [Results and analysis](dev/results-and-analysis.md) — results dock, pins, comparisons, reference comparison, artifact handoff and analysis recipes.

## Quick start

1. Open an existing standard `.ipynb` file or create one with **New Jupyter Notebook**; existing notebooks open without conversion. Notebooks use the **Workbench** interface by default. Set `"nuke.notebook.interface": "classic"` in user settings or `.nuke-ide/settings.json` and reopen the notebook to keep the stock Theia toolbar. Invalid preference values and Workbench render failures fall back to Classic automatically.
2. Select a Python environment with **Select Kernel**. Native notebook execution is the only runtime route: **Nuke Notebook: Choose Notebook Environment** opens the Nuke target picker with target path, Python version, notebook readiness and explicit install preview; **Nuke Notebook: Use Workspace Environment** switches to the workspace environment.
3. Run a cell or **Run All**; `input()`/`getpass()` prompts appear explicitly and code cells provide target-aware completion, hover and signature help. The notebook stays on its live interpreter until you explicitly switch; switching asks before losing variables. Saved outputs remain readable before a kernel starts: text and validated static images remain available without trust, while rich scientific rendering (Plotly figures, structured tables, animations and portable 3D meshes) and supported widget summaries require a trusted workspace. Live widget controls require explicit opt-in in a trusted live session. Edit standard cell tags from the **Cell** menu and filter them in the Outline; validated recipe parameters offer literal-only Apply, scoped Run Section and bounded sweeps, while the inspector Variables tab previews idle-kernel values only on request. Non-Python notebooks and unsupported widgets stay readable/editable with saved content preserved and offer **Open in JupyterLab**.
4. Save (or use **Save As** for an untitled notebook) and reopen the file in NukeIDE or JupyterLab. Code, Markdown, raw cells, cell IDs, metadata and saved outputs round-trip as standard nbformat 4.

See [Notebooks](user/notebooks.md) for keyboard shortcuts and saving details, and [Compatibility and trust](user/compatibility.md) for fallback, plugin inventory, personal plugin handling and unsupported workflows.

Nuke Notebook is optional and can be excluded with `NUKE_EXCLUDE_EXTENSIONS=nuke-notebook`. Existing Jupyter servers and non-Python kernels stay editable; native execution is limited to verified local Python targets.
