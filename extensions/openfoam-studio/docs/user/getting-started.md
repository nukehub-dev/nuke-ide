# Getting Started

OpenFOAM Studio targets the foamForNuclear `v2512` Python API on **ESI OpenFOAM `v2606`**. The toolchain is a source install, not a pip-only dependency.

## Prerequisites

- Python 3.10 or newer for the selected NukeIDE environment.
- ESI/OpenCFD OpenFOAM `v2606`, sourced so `WM_PROJECT_VERSION=v2606` and `WM_PROJECT_DIR` are set.
- foamForNuclear `v2512`, installed from source.
- GeN-Foam and OFFBEAT built and available on `PATH`.
- `foamlib` (installed with the foamForNuclear Python package).
- `blockMesh` from the OpenFOAM build. Parallel cases also need `mpirun` and `decomposePar`.
- OpenMC `0.15+` only for the statepoint handoff.

foamForNuclear, GeN-Foam, OFFBEAT, and OpenFOAM are GPL-3.0. Review the upstream license before redistributing a bundled runtime.

## Install foamForNuclear

Clone the pinned foamForNuclear source and install its Python API into the NukeIDE environment:

```bash
git clone https://gitlab.com/foamForNuclear/foamForNuclear.git
cd foamForNuclear
source ~/openfoam/OpenFOAM-v2606/etc/bashrc
python -m pip install ./pythonapi
./Allwmake -j"$(nproc)" --apps all
```

Use foamForNuclear and foamlib in the Python environment for guided nuclear templates. Use PyVista for saved field viewing, patch sampling and building a case with a spatial heat map. Build GeN-Foam and OFFBEAT against the same OpenFOAM installation. The source script makes its executables available to the selected Python process.

Use **Project runtime** in Case when a project needs a different interpreter or OpenFOAM installation. Set **Python environment** and **OpenFOAM bashrc** independently. The IDE remembers these selections locally by saved project path. Choose **Use default environment** or clear the source path to use the workspace settings. The OpenMC heating preview can select its own interpreter with OpenMC installed. FESTIM uses the interpreter configured in FESTIM Studio.

## Point NukeIDE at the OpenFOAM source script

Set **OpenFOAM source script** (`openfoamStudio.bashrc`) in **Settings** to the absolute path of the ESI OpenFOAM `etc/bashrc`, for example `/opt/openfoam/OpenFOAM-v2606/etc/bashrc`. Toolchain probes and solver operations source the selected script in a login Bash shell so they can find OpenFOAM from a desktop launch.

Leave the setting empty to inherit the IDE process environment. In that case, start NukeIDE from a shell that has sourced the OpenFOAM `etc/bashrc`, or make sure the IDE process inherits `WM_PROJECT_DIR` and `WM_PROJECT_VERSION`; a desktop launch without that environment reports OpenFOAM as missing.

The path must be an existing, non-empty file. A bad path is reported as an `openfoam.invalid-bashrc` finding in the environment checklist instead of starting a process, and the setting is unsupported on Windows.

## Open the workspace

1. Select the Python environment in **Settings → Nuke Utils**.
2. Open **Open OpenFOAM Studio Dashboard** from the Command Palette, or **Open Dashboard** under OpenFOAM Studio in Nuke Tools.
3. Create or open a project. An empty workspace opens on the **No OpenFOAM project** landing page:

   ![OpenFOAM Studio empty-project landing page](images/openfoam-landing.png)

   - **Blank project** opens the picker with an empty case selected. **Browse templates** shows the guided starter cases.
   - **Open project** opens an existing `.nuke-openfoam` file.
   - **Open case folder** registers an existing OpenFOAM folder or .foam file.
   - **Use template** on a Starter templates card creates an unsaved project with its default name.
   - **Reference templates** expands the read-only upstream tutorial cards.

   The five-tab workbench appears only after a project is created or opened.

4. In the **Case** tab, select **Check again** in the **Environment** card.

The setup checklist reports the selected interpreter, foamForNuclear, foamlib, ESI OpenFOAM `v2606`, the active template's solver, MPI, and OpenMC. Each row carries a status, the detected version or path, and a one-sentence fix. **Required to build**, **Required to run**, and **Optional** badges explain the checks. Run requires MPI for cases with more than one process. OpenMC is used for the nuclear-data handoff.

Use **Select environment** to switch the NukeIDE Python environment, **Copy install command** to copy the source-install commands, and **Open installation docs** to return to this page. While the dashboard is open, the Nuke Core status bar keeps the selected Python environment visible; select it to switch interpreters. OpenFOAM Studio adds its own status-bar item beside it: **OpenFOAM: Ready** or **OpenFOAM: Missing <component>**. Select that item to open the Case environment card, or run **Check Environment** under **OpenFOAM Studio → Environment** in Nuke Tools to re-probe the same snapshot. Raw probe findings stay under the collapsed **Probe details and raw findings** disclosure.

![OpenFOAM Studio environment checklist](images/openfoam-environment.png)

After a template project exists, the dashboard keeps its identity in the header and puts the workbench in five tabs: **Case**, **Materials & Nuclear Data**, **Run**, **Results**, and **Sweeps**. The environment checklist is an inline card at the top of the Case tab, so setup stays next to the case it gates instead of occupying its own tab. The header Environment stat on the landing page reveals the same checklist without creating a project.

The Case tab starts with a dismissible **Quick start guide** above the environment checklist and the active case parameters:

- **Review environment** opens the checklist and focuses the first row that needs attention.
- **Save project** saves your changes and asks for a path on the first save. Saved runs live beside the project file.
- **Build and run** jumps to **Build case** or opens **Run** when the case is built.

The guide stays dismissed for the current IDE session. To pick another template, use **New project** in the header.

![OpenFOAM Studio Case tab with the quick start guide and active case parameters](images/openfoam-dashboard.png)

## Projects

A project is a `*.nuke-openfoam` JSON file. The header shows the project title and description, active template or project type, case state, environment status, and an **Unsaved** marker. Select the title to edit the project name and description; template cases keep the case slug and output file in the **Output** group.

- **Open** loads and validates a project without changing the active state when the file is malformed.
- **Save** writes the current state back to its project file.
- **Save As** writes a new file and makes it the active project.
- **Recent** lists the last eight project paths.
- **New project** offers **Blank project** and the buildable templates.

Opening a project restores its completed run records in **Results → Saved runs**. **Save As** starts a new run history at the new path. Move the project and its adjacent `<stem>.runs` folder together to retain the saved history and artifacts. A dirty project requests confirmation in the IDE's shared dialog before it is discarded.

## Start a blank project

1. Select **Blank project** on the landing page or in the header’s **New project** picker. Name the project and select **Create Project**.
2. Select **Save draft** at any point. A saved draft can reopen with incomplete inputs, including before a solver is selected.
3. In **Case**, choose **Laminar incompressible flow (icoFoam)** or **Turbulent heated flow (buoyantPimpleFoam)**. Choose a rectangular block or **Gmsh / CAD mesh**, then set the patch roles, fluid inputs and time controls. **Use channel defaults** and **Use heated channel defaults** fill editable examples.
4. **Check custom tools** reports the solver, mesher and mesh checker needed by the selected case. **Build case** saves the case and runs the mesher and `checkMesh`. **Run → Run case** builds and streams a new serial attempt.
5. Open **Results → Saved run fields** to inspect the fields at a written time. Move the project with its `.runs` folder to preserve attempts.

For a CAD mesh, choose a first-order Gmsh volume mesh with named physical surfaces, set **Mesh coordinate units**, and select **Read patches**. Assign every nonempty patch. The selected Python environment needs the Gmsh package for 4.x, binary, or millimetre inputs. ASCII Gmsh 2.2 in metres can go directly through `gmshToFoam`. The mesh is copied into each saved attempt.

![OpenFOAM Studio heated custom case setup](images/openfoam-custom-draft.png)

### Add heat to a custom case

The heated solver uses constant density, heat capacity and conductivity with k–ω SST turbulence, zero gravity and adiabatic walls. Set absolute pressures in Pa, temperatures in K and uniform heating in W/m³. Saved output includes velocity, pressure, temperature and turbulent viscosity.

For spatial heating, open **OpenMC heating** after choosing a rectangular block. Select a fixed-source statepoint with a three-dimensional regular mesh tally, enter its ID, choose `heating` or `heating-local`, and enter the source strength in particles per second. The mesh must cover the entire CFD block in the same coordinate frame. **Preview heating transfer** reports source and mapped watts, cell count, coverage and the largest available relative tally error. Select **Use heating map** and save the project. The project keeps the normalized tally bins so later runs can use the map without opening the statepoint again. [OpenMC tally units and normalization](https://docs.openmc.org/en/stable/usersguide/tallies.html#normalization-of-tally-results)

### Continue a stopped custom run

In **Results → Saved run fields**, select a written time from a stopped custom attempt and choose **Continue from this time**. Enter a later end time. The continuation uses the selected attempt's snapshot and records the original attempt and start time in Results. The original attempt remains available for viewing and comparison.

## Open an existing OpenFOAM case

Choose **Open case folder**, or open a `.foam` marker directly from the Explorer. Save the `.nuke-openfoam` reference and choose **Inspect case** to see the source logs and written fields in Results. The IDE reads the original output and writes derived viewer files beside the project under `<stem>.fields`.

**Patch time series** is available for custom cases, external cases, and the FFTF coolant region. Choose an inlet and outlet patch and select **Sample written times** for available pressure drop, outward volumetric flow, and temperature rise. Pressure and temperature use face-area averages. **Open CSV** opens the exported samples. Kinematic pressure stays in m²/s².

For a completed heated custom run, sampling adds the full-boundary mass inflow, outflow and imbalance, mass-weighted temperature rise, power input, outward sensible heat, and sensible heat inventory. Once two written times are available, the CSV also includes the storage rate and the residual from subtracting outward sensible heat and storage rate from the input power.

For an eligible single-region serial tetrahedral or hexahedral snapshot with `U`, `T`, and `nut`, **Send to FESTIM** prefills the selected time in the existing CFD import dialog. Open or create the target FESTIM project first. The FESTIM dialog controls mapping, preview, and Apply, and uses its configured Python environment.

## Build a case

On the empty-project landing page, select **Use template** for a default-named project or **Browse templates** to compare templates and set a name. With a project open, use **New project** in the header. The picker groups buildable templates into **Guided**, **Reactor**, and **Fuel**, and previews their parameters.

![OpenFOAM Studio New Project picker with blank and template options](images/openfoam-new-project.png)

| Template           | Family  | Solver                            | Status    |
| ------------------ | ------- | --------------------------------- | --------- |
| `slab-1d-1g`       | Guided  | GeN-Foam `diffusionNeutronics`    | Buildable |
| `2d-fftf`          | Reactor | GeN-Foam diffusion + `onePhase`   | Buildable |
| `generic-pwr`      | Fuel    | OFFBEAT thermo-mechanics + burnup | Buildable |
| `3d-small-esfr`    | Reactor | GeN-Foam                          | Reference |
| `msr`              | Reactor | GeN-Foam                          | Reference |
| `htgr`             | Reactor | GeN-Foam                          | Reference |
| `sfr`              | Reactor | GeN-Foam                          | Reference |
| `offbeat-fuel-pin` | Fuel    | OFFBEAT                           | Reference |
| `triso-benchmark`  | Fuel    | OFFBEAT                           | Reference |

Select a buildable card, enter the case name, and choose **Create Project**. The Case tab opens the new project's parameter form. The landing page's **Use template** creates the same unsaved project with its default name, `ffn-guided-slab`, `ffn-fftf`, or `ffn-pwr`. The landing page's **Reference templates** disclosure lists upstream tutorials, with each card explaining its build availability.

### Guided slab

The guided `slab-1d-1g` template is a one-group neutron-diffusion slab:

| Setting          | Default                                     |
| ---------------- | ------------------------------------------- |
| Slab height      | 1.5 m                                       |
| Cross-section    | 0.1 m × 0.1 m                               |
| Axial cells      | 150                                         |
| Solver           | GeN-Foam, `diffusionNeutronics`             |
| Boundary patches | `walls` zero-gradient, `top`/`bottom` fixed |
| End time         | 1 s                                         |
| Time step        | 1e-9 s                                      |
| Write control    | `adjustableRunTime`, interval 1             |
| MPI processes    | 1                                           |

The form is grouped into **Mesh**, **Time**, **Physics**, and **Output**. It accepts height, cross-section, cell-count, end-time, time-step, write-interval, fuel-fraction, process, project-name, and output-directory overrides.

### 2D FFTF

`2d-fftf` is a fixed reduced 2D FFTF wedge core with five named regions (`DRI_IFU`, `DRI_OFU`, `DRI_CR`, `DRI_GPL`, `DRI_GEM`), one-group diffusion, and sodium one-phase thermal hydraulics. The parameter surface is power, inlet temperature, mass flow, steady/transient initialization, end time, time step, and MPI processes. It is not the full upstream LOFWOS loop geometry.

### Generic PWR fuel rod

`generic-pwr` is a fixed 2D r-z PWR fuel rod for OFFBEAT. Parameters are fuel material (`UO2`/`MOX`), cladding (`Zircaloy`/`SiC`), power history (`ramp`/`constant`), burnup model (`Lassmann`/`FBR`), linear heat rate, initial temperature, end time in hours, axial slices, and MPI processes. The default 35,000-hour history is a full fuel-life case. Set **End time (h)** to `1` for a short run. The one-hour case places the usual first-hour ramp point at the half-hour mark.

After a build, the **Built case** card lists the project file, case directory, and file count. **Open project** adopts the written `*.nuke-openfoam` file; **Reveal folder** selects the case directory in the Explorer. Building never starts the solver.

The project file stores structured values only. OpenFOAM dictionaries are generated by the bridge and are never edited by hand in the IDE.

## Materials & nuclear data

After a build or handoff, **Materials & Nuclear Data** is read-only. It shows the active project's nuclear-data name, zone names, energy-group and delayed-group counts, and one table row per zone with the fuel fraction and compact min / max / mean values for removal cross section, nu-fission cross section, and diffusion coefficient. The table scrolls horizontally in a narrow panel and never exposes raw dictionary text or the full cross-section vectors.

Before the first build the tab is a compact empty state with **Build** and **From OpenMC…** actions.

### Import OpenMC nuclear data

**From OpenMC…** opens the one-shot handoff dialog. It never edits a raw OpenFOAM dictionary and never runs OpenMC or GeN-Foam.

1. Set the statepoint `.h5`, the model directory (`model.xml` or the legacy `geometry.xml`/`materials.xml`/`settings.xml` set), and the nuclear-data state name.
2. Select **Auto-detect domains** to read the model XML or statepoint summary and replace the zone rows with named cells, materials, and universes.
3. Adjust the domain-to-zone mapping and fuel fractions. The rows stay editable after auto-detection.
4. Set the energy edges, delayed groups, scattering order, and prompt nu-fission option.
5. Select **Preview**. The preview is read-only: it reports converted zones with group counts and removal, nu-fission, and diffusion ranges, plus findings.
6. **Apply** writes `<stem>.openmc.nuke-openfoam` beside the original project, never overwrites the original, and does not start the solver. The dashboard switches to the patched project.

OpenMC Studio can open the same dialog from a completed run with **Send to OpenFOAM Studio**. That action passes the run's statepoint and model directory; conversion and apply remain explicit here.

If foamForNuclear or OpenMC is missing from the selected environment, the preview reports structured `openfoam.missing-*` findings instead of failing.

## Run

The **Run** tab leads with a **Next step** card for the environment, build, or run state, followed by the readiness checklist. Each missing step links back to the tab that fixes it.

1. Select **Run case** in the Run tab or **Run** in the header.
2. The bridge snapshots the saved project, builds a separate case for the attempt, runs preprocessing, and launches the solver.
3. Live status streams phase, time, time step, the latest residuals, and k-eff and power when the solver reports them. The log tail is bounded and scrolls in a focusable panel.
4. Select **Cancel** to stop the running process group. The UI waits for the backend to confirm the stop.
5. **Run history** keeps the session's runs, including terminal k-eff, power, status, duration, and captured log. Selecting a row shows its log.

If the backend does not support streaming, the dashboard falls back to the blocking run and says that live progress is unavailable.

A completed run writes its solver log (`log.GeN-Foam` or `log.offbeat`) and the configured outputs. GeN-Foam writes reactor state when the template saves that field. A missing solver log is a run failure.

## Results

The **Results** tab summarizes the active case without rerunning it:

- Latest k-eff and reported power for GeN-Foam. OFFBEAT shows the percentage of produced fission gas released when the solver reports it. Both show the session run count and residual-equation count.
- A residual bar chart for the latest initial residual per equation.
- Session k-eff and power history.
- Grouped log, CSV, and VTK/XDMF artifacts. Each row opens through the standard IDE opener; XDMF, VTKHDF, and VTX fields render in the native field viewer.
- **Export report** writes a portable Markdown report beside the saved project. The report uses basenames and relative paths.
- **Compare runs** compares the latest two session runs after the second run exists, and explains why it is disabled before that. The **Report** card names the output path before you export.

**Summarize results** reads the case directory again. **Go to Run** switches to the Run tab.

Use **Saved runs** to select a previous attempt, recover its summary, open its input or log, or reveal the case folder.

On a completed FFTF or generic PWR run, **Saved run fields** lists the regions, written times, and fields present in that attempt. Choose a **Region**, **Time**, and **Field**, then select **Open in viewer**. The picker starts at the latest available time for the first region and shows each field's units. FFTF times are in seconds and OFFBEAT rod times are in hours. **Refresh fields** rechecks the saved files after a missing or changed field.

| Case                  | Region                      | Cell fields                                             |
| --------------------- | --------------------------- | ------------------------------------------------------- |
| 2D FFTF               | Coolant (`fluidRegion`)     | Coolant temperature `T` (K), coolant velocity `U` (m/s) |
| 2D FFTF               | Neutronics (`neutroRegion`) | Local power density `powerDensity` (W/m³)               |
| Generic PWR (OFFBEAT) | Fuel rod                    | Temperature `T` (K), displacement `D` (m)               |

![OpenFOAM Studio Results with the saved FFTF field picker](images/openfoam-fields.png)

The picker shows up to the newest 200 written times after initialization. PyVista in the selected Python environment reads serial and decomposed cases. The export preserves the volume cells and selected array in an ASCII VTK file under the saved attempt's `fields/` folder. The native viewer renders the exterior from that volume. Field errors leave the run summary, log, and other field choices available.

### Compare model metrics

The model metrics section samples the latest written time shared by all processors in each completed run. Use **Reference run** to compare with another saved attempt for the same template. The table identifies each sampling time and calculates the selected run minus the reference. **Refresh metrics** rereads the saved output.

- **FFTF coolant and power** shows inlet and outlet temperatures as face-area-weighted averages of the saved `fluidRegion/T` boundary values, plus the outlet-minus-inlet temperature rise. **Full-core power input** is the project setting in watts. **Wedge target power** scales that setting by the saved wedge angle. **Wedge fuel-pin power** is the solver’s final reported fuel-pin power for that write.
- **OFFBEAT rod metrics** shows the highest cell temperature in the `fuel` cell zone (K) and the maximum displacement-vector magnitude over the fuel and cladding cells (mm).

![OpenFOAM Studio comparison of two saved FFTF runs](images/openfoam-model-metrics.png)

![OpenFOAM Studio Results tab with real k-eff, power, residual bars, artifacts, and the report and comparison cards](images/openfoam-results.png)

## Ask NukeAI

When NukeAI is part of the build, the header shows **Ask AI about this case** to the right of the project actions. The menu resolves against the visible dashboard and offers six actions: **Summarize the case**, **Validate the case**, **Explain the last run**, **Diagnose the last run**, **Edit template parameters with AI**, and **Create a project with AI**.

![OpenFOAM Studio Ask AI menu with the six case actions](images/openfoam-nukeai.png)

Summarize, validate, environment, and run inspection are read-only. Template-parameter edits use preview → confirm → apply: the preview shows a before/after diff, apply changes only the active unsaved project after explicit confirmation, marks it dirty, and can be undone once in the session. Create starts an unsaved project from a buildable template and never builds or runs it. No action authors raw dictionaries, runs shell commands, controls a solver process, or runs OpenMC transport.

**Nuke Tools → OpenFOAM Studio → NukeAI** has the same Validate, Explain Run, and Diagnose Run requests. See [NukeAI](nukeai.md) for the full action list, the preview/undo contract, and the boundary.

## Sweeps

The guided slab supports **Slab height**, **Fuel fraction**, and **End time**. Build the 2D FFTF case once to initialize its mesh and material regions, then sweep **Coolant inlet temperature** (K) or **Primary mass flow** (kg/s).

1. Save the base project. In **Sweeps**, pick a parameter and enter up to five unique comma-separated values.
2. Select **Plan sweep** to check the values, then **Save sweep** to freeze the project inputs and preserve the plan.
3. Select **Run sweep** when the environment is ready. Variants build and run in order. The dashboard stops on a failed or cancelled attempt and keeps every completed result.
4. After reopening the project, select the saved plan from **Sweep**. Use **Resume sweep** for queued work or **Retry variant** to start a fresh attempt for a failed, cancelled, or interrupted variant. A variant already running can finish while the IDE is closed if its backend stays running.
5. Open any **Attempt** from **Sweep comparison** to inspect that saved run in Results. **Export CSV** and **Export JSON** save and open the comparison, including statuses, units, and relative run links.

![OpenFOAM Studio Sweeps tab with a saved three-variant plan](images/openfoam-sweeps.png)

Deltas use the first successful variant with a reported k-eff. A saved sweep keeps its original inputs when you edit the project later. Move the project together with its `<stem>.runs` folder to retain both the plan and its attempts.

## Troubleshooting

| Finding                             | Action                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------- |
| `openfoam.missing-ffn`              | Install foamForNuclear `v2512` from its source tree into the selected Python environment.     |
| `openfoam.mismatch-ffn`             | Remove the other foamForNuclear version and install `v2512`.                                  |
| `openfoam.missing-openfoam`         | Set `openfoamStudio.bashrc` to ESI OpenFOAM `v2606` `etc/bashrc`, or source it before launch. |
| `openfoam.mismatch-openfoam`        | Switch to ESI OpenFOAM `v2606`; other OpenFOAM lines are not supported.                       |
| `openfoam.missing-solver`           | Build GeN-Foam and put `GeN-Foam` on `PATH`.                                                  |
| `openfoam.missing-offbeat`          | Build OFFBEAT and put `offbeat` on `PATH`.                                                    |
| `openfoam.invalid-bashrc`           | Point `openfoamStudio.bashrc` at an existing, non-empty ESI OpenFOAM `etc/bashrc`.            |
| `openfoam.missing-foamlib`          | Reinstall the foamForNuclear Python package with its dependencies.                            |
| `openfoam.missing-block-mesh`       | Make `blockMesh` available from the sourced OpenFOAM installation.                            |
| `openfoam.missing-mpi`              | Install an MPI runtime, or keep `processes` at 1.                                             |
| `openfoam.missing-decompose-par`    | Build `decomposePar` in the sourced OpenFOAM installation, or keep `processes` at 1.          |
| `openfoam.missing-openmc`           | Install OpenMC in the selected environment to read statepoints.                               |
| `openfoam.missing-project`          | Build a case, or open an existing `.nuke-openfoam` file.                                      |
| `openfoam.openmc-tallies`           | Run OpenMC with the foamForNuclear multi-group tallies and matching group structure.          |
| `openfoam.missing-keff`             | Check the solver log; the case may not have reached a k-eff write.                            |
| `openfoam.field-reader-unavailable` | Install PyVista with VTK in the selected Python environment.                                  |
| `openfoam.field-unavailable`        | Refresh the saved field inventory and choose an available written region, time, and field.    |
| `openfoam.incomplete-decomposition` | Restore all saved processor directories before opening fields.                                |
| `openfoam.field-export-failed`      | Check the field finding and choose another region or written time.                            |

## Next steps

- [Coverage and Limitations](coverage.md) for the supported physics and explicit boundaries.
