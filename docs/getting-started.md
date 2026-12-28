# Getting Started

Welcome to NukeIDE! This guide will help you get up and running quickly.

## What You'll Need

- **Node.js** >= 24.0.0
- **Yarn** >= 1.7.0 and < 2
- **Python** 3.13 for the tested backend profile (OpenMC 0.16 also runs on Python 3.12; OpenMC 0.15.3 supports older interpreters)

## Installation

1. **Clone the repository**

   ```bash
   git clone https://github.com/nukehub-dev/nuke-ide.git
   cd nuke-ide
   ```

2. **Install dependencies**

   ```bash
   yarn
   ```

   This installs root dependencies and uses Lerna to prepare all workspaces.

3. **Download Theia plugins**

   ```bash
   yarn download:plugins
   ```

   Standard `yarn download:plugins` installs only the pinned built-in Theia extension pack and icon theme — including the built-in `.ipynb` serializer, notebook renderers and Python grammar plugins — with no Microsoft Python/Jupyter providers or plugin profiles. Downloads verify the complete isolated plugin tree before atomically replacing `plugins/`; failed downloads leave the existing tree untouched.

See the [Installation](installation.md) page for detailed platform-specific instructions and troubleshooting.

## Running NukeIDE

![NukeIDE workbench with the Nuke Tools sidebar and an OpenMC Studio project](images/workbench.png)

### Browser Version

The start scripts serve the built application bundle, so bundle first (the extension compile from `yarn` alone is not enough):

```bash
yarn build:browser
yarn start:browser
```

Then open `http://localhost:3000` in your browser.

### Desktop (Electron) Version

```bash
yarn build:electron
yarn start:electron
```

## Notebooks

NukeIDE opens and creates standard Jupyter notebooks (`.ipynb`) with the **Jupyter Notebook** editor. Notebooks use the **Notebook Workbench** interface by default, and existing `.ipynb` files open without conversion.

1. Open an existing `.ipynb` file or choose **File → New → New Jupyter Notebook** (also available from the command palette, the **Welcome** page's **Start** section when Nuke Notebook is included, and the **Notebook** section of Nuke Tools). Saving an untitled notebook uses **Save As**.
2. Select a Python environment with **Select Kernel**.
3. Run a cell or **Run All** to execute cells. Saved outputs remain readable before a kernel starts: text and validated static images remain available without trust, while rich scientific rendering (Plotly figures, structured tables, animations and portable 3D meshes) and supported widget summaries require a trusted workspace. Live widget controls require explicit opt-in in a trusted live session. Saving stores standard nbformat 4 `.ipynb` files.
4. To use the stock Theia notebook layout instead, set `"nuke.notebook.interface": "classic"` in user settings or `.nuke-ide/settings.json` and reopen the notebook. Invalid preference values and Workbench render failures fall back safely to Classic.

Native notebook execution adds **Nuke Notebook: Choose Notebook Environment**. That picker shows the target path, Python version and notebook readiness before any kernel starts, and missing notebook support can be previewed and installed explicitly for that target. **Nuke Notebook: Use Workspace Environment** switches the notebook to the workspace environment; native execution is the only notebook execution route.

See [Notebooks](../extensions/nuke-notebook/docs/user/notebooks.md) for Workbench editing, execution, saving and keyboard shortcuts, [Scientific Results](../extensions/nuke-notebook/docs/user/results.md) for outline, pins and comparisons, and [Compatibility and Trust](../extensions/nuke-notebook/docs/user/compatibility.md) for Classic fallback, native execution and plugin inventory, personal plugin handling, unsupported Jupyter workflows and passive-output trust.

## Next Steps

- **Configure Python**: Use the status bar or command palette (`Nuke: Switch Environment`) to select your Python environment.
- **Run a Health Check**: Press `Ctrl+Shift+P` (or `Cmd+Shift+P`) and type `Nuke: Run Health Check`.
- **Open Nuke Tools**: Click the tools icon in the left activity bar (or run `Nuke: Focus Tools Sidebar`) to browse and search every NukeIDE command. Search **Run Python File**, **Run Selection**, **Ruff**, **pytest** or **Insert Analysis**, and use the **Python** or **Notebook** shortcuts for the selected editor.
- **Take a walkthrough**: open **Help → NukeAI Walkthrough...** for the NukeAI getting-started guide (the Welcome page lists it too). It walks through enabling AI, choosing a model, and asking a first question.
- **Explore Extensions**: Open the Explorer sidebar and look for the NukeIDE panels contributed by your installed extensions.

## Learn More

### Running the GUI smoke tests

The repo ships a Playwright smoke suite for the browser UI (`tests/ui/`). One-time setup: `npx playwright install chromium`. Then build the browser app once (`yarn build:browser`) and run `yarn test:ui` — it starts the app on `127.0.0.1:3000`, exercises the workbench, dashboard, and viewer windows in headless Chromium, and shuts everything down afterwards. Failures drop screenshots and traces into `test-results/`.

- [Nuke Core User Guide](../extensions/nuke-core/docs/user/getting-started.md) — Environment management and package installation
- [Nuke Visualizer User Guide](../extensions/nuke-visualizer/docs/user/getting-started.md) — Opening and visualizing nuclear data
- [OpenMC Studio User Guide](../extensions/openmc-studio/docs/user/getting-started.md) — Building and running simulations
- [Nuke CAD User Guide](../extensions/nuke-cad/docs/user/getting-started.md) — Parametric models, meshing, DAGMC export, and FEM
- [FESTIM Studio User Guide](../extensions/festim-studio/docs/user/getting-started.md) — Hydrogen and tritium transport workbench
- [OpenFOAM Studio User Guide](../extensions/openfoam-studio/docs/user/getting-started.md) — Guided foamForNuclear and custom OpenFOAM cases
