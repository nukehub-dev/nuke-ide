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

## Install the managed toolchain

The toolchain dialog's **Install in terminal** action runs the checked installer shipped with the OpenFOAM Studio extension in a live terminal; **Copy install command** copies the same command for a manual shell. It installs ESI OpenFOAM v2606, foamForNuclear, GeN-Foam, and OFFBEAT under NukeIDE's machine-local toolchain root. Nothing is cloned into your home root or the workspace, and `pip install` writes into the selected Python environment.

```bash
bash extensions/openfoam-studio/python/install_openfoam_toolchain.sh --python "/path/to/nuke/bin/python"
```

The copied command uses the extension-shipped installer's absolute path and the selected interpreter, so it works from any directory and before the first environment probe. Run the script with `git`, `curl`, `tar`, a C++ compiler, and `make` available. The script supports Linux, macOS, and WSL; native Windows is not supported because OpenFOAM source trees require a POSIX shell. A manual macOS run must pass `--allow-macos` to continue past the unqualified-build warning (the dashboard's **Install in terminal** action adds it automatically on macOS). Use `bash extensions/openfoam-studio/python/install_openfoam_toolchain.sh --help` for `--root`, `--openfoam-root`, `--jobs`, `--allow-macos`, and skip flags.

Everything installed by this flow lives under `~/.nuke-ide/toolchains/openfoam-studio` (or `NUKE_OPENFOAM_TOOLCHAIN_ROOT`). Removing that directory removes the managed OpenFOAM and foamForNuclear source trees; remove the Nuke Utils conda environment separately if you want to remove the Python packages too. Upstream declares `v2512` in `pythonapi/pyproject.toml` but publishes no Git release tags, so the installer pins the verified foamForNuclear commit for that version (override with `FFN_REF`), checks the OpenFOAM tarball against its pinned SHA-256 (override with `OPENFOAM_SHA256`; an empty value skips verification with a warning), and records the resolved commit and checksum in `toolchain-info.txt` under the toolchain root.

Use foamForNuclear and foamlib in the Python environment for guided nuclear templates. Use PyVista for saved field viewing, patch sampling and building a case with a spatial heat map. Build GeN-Foam and OFFBEAT against the same OpenFOAM installation. The source script makes its executables available to the selected Python process.

Use **Project runtime** in Case when a project needs a different interpreter or OpenFOAM installation. Set **Python environment** and **OpenFOAM bashrc** independently. The IDE remembers these selections locally by saved project path. Choose **Use default environment** or clear the source path to use the workspace settings. The OpenMC heating preview can select its own interpreter with OpenMC installed. FESTIM uses the interpreter configured in FESTIM Studio.

## Register the OpenFOAM toolchain

After the managed install, the tree under `~/.nuke-ide/toolchains/openfoam-studio/src/OpenFOAM-v2606` is detected. Open **Case → Environment → OpenFOAM toolchain → Manage toolchains** or **Nuke Tools → Environment → OpenFOAM Toolchains**, then select **Register** on the detected managed row (or **Register existing…** and choose its `etc/bashrc`). Registration validates the tree. Discovery also scans `~/openfoam` and `~/OpenFOAM`, so an older build can appear as a separate row; each row names its root and the managed tree carries a **Managed** badge. A ready toolchain can be pinned **Use for this project** or **Use globally**; project pins store only a logical id, never an absolute path. See [Toolchains](toolchains.md) for discovery, health states, updates, and cross-OS limits.

The manual source script preference remains available for advanced and legacy setups. An explicit project runtime selection still wins over the toolchain resolver.

## Point NukeIDE at the OpenFOAM source script

Set **OpenFOAM source script** (`openfoamStudio.bashrc`) in **Settings** to the absolute path of the ESI OpenFOAM `etc/bashrc`, for example `~/.nuke-ide/toolchains/openfoam-studio/src/OpenFOAM-v2606/etc/bashrc`. Toolchain probes and solver operations source the selected script in a login Bash shell so they can find OpenFOAM from a desktop launch.

Leave the setting empty to inherit the IDE process environment. In that case, start NukeIDE from a shell that has sourced the OpenFOAM `etc/bashrc`, or make sure the IDE process inherits `WM_PROJECT_DIR` and `WM_PROJECT_VERSION`; a desktop launch without that environment reports OpenFOAM as missing.

The maximum local run duration is the User-scope preference `openfoamStudio.runTimeoutSeconds` (Settings): it defaults to 3600 s (one hour), accepts 1–604800 s (seven days), and the backend revalidates and caps the value before terminating an over-running local run. A saved sweep freezes the timeout resolved when the plan was saved, so changing the preference afterwards does not rewrite existing plans.

The path must be an existing, non-empty file. A bad path is reported as an `openfoam.invalid-bashrc` finding in the environment checklist instead of starting a process, and the setting is unsupported on Windows.

## Open the workspace

1. Select the Python environment in **Settings → Nuke Utils**.
2. Open **Open OpenFOAM Studio Dashboard** from the Command Palette, or **Open Dashboard** under OpenFOAM Studio in Nuke Tools.
3. Create or open a project. An empty workspace opens on the **No OpenFOAM project** landing page:

   ![OpenFOAM Studio empty-project landing page](images/openfoam-landing.png)

   - **New project** opens the picker with a blank draft selected and the guided starter cases beside it.
   - **Open project or case** opens a `.nuke-openfoam` project, registers an OpenFOAM folder, or opens a `.foam` marker.
   - **Use template** on a Starter templates card creates an unsaved project with its default name.
   - **Reference templates** expands the read-only upstream tutorial cards.

   The five-tab workbench appears only after a project is created or opened.

4. In the **Case** tab, select **Check again** in the **Environment** card.

The setup checklist reports the selected interpreter, foamForNuclear, foamlib, ESI OpenFOAM `v2606`, the active template's solver, MPI, and OpenMC. Each row carries a status, the detected version or path, and a one-sentence fix. **Required to build**, **Required to run**, and **Optional** badges explain the checks. Run requires MPI for cases with more than one process. OpenMC is used for the nuclear-data handoff.

Use **Select environment** to switch the NukeIDE Python environment and **Manage toolchains** to install, register, validate, and pin an OpenFOAM tree. The toolchain dialog also offers **Copy install command** and an **Installation guide** link back to this page. While the dashboard is open, the Nuke Core status bar keeps the selected Python environment visible; select it to switch interpreters. OpenFOAM Studio adds its own status-bar item beside it: **OpenFOAM: Ready** or **OpenFOAM: Missing <component>**. Select that item to open the Case environment card, or run **Check Environment** under **OpenFOAM Studio → Environment** in Nuke Tools to re-probe the same snapshot. Raw probe findings stay under the collapsed **Probe details and raw findings** disclosure.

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
- **New project** offers a blank draft and the buildable templates.

Opening a project restores its completed run records in **Results → Attempt**. **Save As** starts a new run history at the new path. Move the project and its adjacent `<stem>.runs` folder together to retain the saved history and artifacts. A dirty project requests confirmation in the IDE's shared dialog before it is discarded.

## Start a blank project

1. Select **New project** on the landing page or in the header, keep the blank draft selected, name the project, and select **Create Project**.
2. Select **Save draft** at any point. A saved draft can reopen with incomplete inputs, including before a solver is selected.
3. In **Case**, choose **Laminar incompressible flow (icoFoam)**, **Turbulent heated flow (buoyantPimpleFoam)**, or **Conjugate fluid–solid heat transfer (chtMultiRegionFoam)**. Choose a rectangular block or **Gmsh / CAD mesh**. Set the patch roles, fluid inputs and time controls. **Use channel defaults** and **Use heated channel defaults** fill editable examples.
4. In **Case requirements**, expand a group marked **to review** and select a finding to jump to its input or group. A numbered **How to build and check the case** card summarizes the toolchain, mesh and patch roles, physics, and the Build/Run sequence. **Check custom tools** reports the solver, mesher and mesh checker needed by the selected case. **Build case** saves the case and runs the mesher and `checkMesh`. **Open mesh quality fields** opens the checked mesh with per-cell non-orthogonality, skewness, volume, and volume ratio. **Run → Run case** builds and streams a new attempt and displays the peak Courant number as the solver reports it.
5. Open **Results → Fields** to inspect the fields at a written time. Move the project with its `.runs` folder to preserve attempts.

For a single-region CAD mesh, choose a first-order Gmsh volume mesh with named physical surfaces, set **Mesh coordinate units**, and select **Read patches**. Assign every nonempty patch. The selected Python environment needs the Gmsh package for 4.x, binary, or coordinates supplied in centimetres or millimetres. ASCII Gmsh 2.2 in metres can go directly through `gmshToFoam`. The mesh is copied into each saved attempt.

![OpenFOAM Studio heated custom case setup](images/openfoam-custom-draft.png)

### Assign a boundary from the 3D preview

In **Case → Mesh and patches**, select a named Gmsh mesh and choose **Read patches**. New patches start unassigned. Select **Open boundary preview** to open the surface beside the project. Click a face to select its patch in the form, or use **Boundary patch** or **Pick boundary** with the keyboard. Choose its **Role** in the Case tab. The preview reports face counts and displays coordinates in metres. It uses PyVista and VTK from the project's Python environment. If the preview is unavailable, you can assign roles from the boundary list.

When a Gmsh source changes, use **Read patches** again. Studio keeps roles for matching geometry, marks changed patches for review, and lists missing patches beside their old assignments. Confirm the role of a changed patch, remove obsolete assignments, and assign new patches before building.

A built fluid–solid case lists both sides of the generated interface. Select either side to see its mate. Use **Isolate boundary** to see an interior face, or use the viewer's clipping controls. The generated interface and solid exterior are read-only.

### Check the runtime for each action

The action checks identify the effective Python interpreter, OpenFOAM source script, and detected version. When **Build mesh** is ready, expand **Runtime details** to see which tools passed. Missing dependencies are grouped by **Project Python**, **Local OpenFOAM shell**, or **IDE backend**. **Remote runs** shows the SSH or Slurm host, remote source script, and partition when configured. Each blocked action names its first requirement and offers a direct fix: **Choose Python environment**, **Review OpenFOAM source**, or **Edit remote profile**. **Test connection** runs the explicit remote check, and **Check again** reruns only that action's probe. Use **Project runtime** for the combined picker.

| Action       | Requirements                                                                                                                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build mesh   | The selected mesher and `checkMesh`. A fluid–solid case also needs `splitMeshRegions`. Gmsh formats that require conversion use the Gmsh Python package. Mapped tetrahedral heating uses PyVista, VTK and SciPy. |
| Run locally  | The mesh tools and selected solver. Multi-process runs also need `mpirun`, `decomposePar` and `reconstructPar`. A continuation uses the saved attempt's solver and process count.                                |
| Run remotely | The local mesh tools, the IDE backend's OpenSSH client, and a compatible runtime on the selected host. Use **Test connection** to see the remote tools.                                                          |
| View results | A saved written field and a Python environment with PyVista and VTK. Download a remote write in **Run** before opening it.                                                                                       |

### Add heat to a custom case

The heated solver uses constant density, heat capacity and conductivity with k–ω SST turbulence and zero gravity. A wall can be **Adiabatic**, use **Fixed temperature**, or take a signed **Imposed heat flux** in W/m², positive into the fluid. The inlet temperature profile can be constant or ramp linearly to a target, then hold it. Set absolute pressures in Pa, temperatures in K and uniform heating in W/m³. Saved output includes velocity, pressure, temperature and turbulent viscosity.

For spatial heating, open **OpenMC heating** after choosing a case mesh. Select a fixed-source statepoint with a three-dimensional regular mesh tally, enter its ID, choose `heating` or `heating-local`, and enter the source strength in particles per second. For a rectangular block, the tally mesh must cover the entire CFD block in the same coordinate frame. For a first-order tetrahedral Gmsh mesh, build the case first. The preview integrates overlapping tally bins, shows watts for named cell zones, and reports power outside the CFD mesh separately. **Open mapped heating field** opens the preview in the native viewer. The tetrahedral preview and build use PyVista and SciPy. **Preview heating transfer** reports source and mapped watts, cell count, coverage and the largest available relative tally error. Select **Use heating map** and save the project. The project keeps the normalized tally bins so later runs can use the map without opening the statepoint again. [OpenMC tally units and normalization](https://docs.openmc.org/en/stable/usersguide/tallies.html#normalization-of-tally-results)

### Model heat transfer between a fluid and a solid

Choose **Conjugate fluid–solid heat transfer (chtMultiRegionFoam)** and select **Use fluid–solid channel defaults** to start from a working example. The rectangular channel flows from X minimum to X maximum. A conducting layer above the fluid in the positive Z direction shares a mesh interface with it. In **Solid cover**, set the cover thickness, cells through the layer, material properties, and initial and exterior temperatures. The exterior temperature applies to all exposed solid faces.

Use **Build case** with `blockMesh`, `splitMeshRegions`, and `checkMesh` on the local OpenFOAM path. Open the two mesh check logs separately or view the fluid mesh quality fields. After solving, choose **Results → Fields → Open run in Visualizer** to inspect the selected region's temperature, then enable the other region to compare both sides. **Fluid–solid interface heat → Read interface heat history** shows signed watts entering each region and their sum at common writes. To continue, select the fluid region at a time where both regions wrote their fields.

![OpenFOAM Studio conjugate heat transfer case and solid cover inputs](images/openfoam-solid-cover.png)

### Use a named CAD mesh for fluid–solid heat transfer

From a saved CAD document, open the **OpenFOAM Case** panel and choose **Send fluid–solid mesh to OpenFOAM Studio**. The handoff opens a draft and carries the CAD document's coordinate units. You can also choose **Gmsh / CAD mesh** in an existing fluid–solid draft and supply a `.msh` file. Use a conformal mesh with first-order tetrahedra, two physical volume groups, named exterior patches, and one named surface covering the entire shared interface.

1. Save the draft when prompted and select **Read named groups**. Choose the **Fluid volume group**, **Solid volume group**, and **Interface surface group**, then select **Read patches**.
2. Assign the fluid inlet, outlet, and remaining patch roles. Use **Open boundary preview** to check the paired interface. **Solid material** supplies the density, heat capacity, conductivity, initial temperature, and exterior temperature for all exposed solid patches.
3. Select **Build case** to check both regions, then run locally with **MPI processes** set as needed (named meshes decompose per region). The project runtime needs the Gmsh Python package, `gmshToFoam`, `splitMeshRegions`, and `checkMesh`. Results provides regional fields, interface heat history, and continuation at a common write.

The draft keeps the source path, group selections, units, and verified mesh revision. Each attempt keeps its own mesh copy. Read the patches again after exporting a replacement mesh. [CAD mesh export](../../../nuke-cad/docs/user/getting-started.md#openfoam-case-scaffolding)

### Run with local MPI

Set **MPI processes** in Case to a number greater than one. The selected runtime needs `decomposePar`, `mpirun`, and `reconstructPar`. OpenFOAM Studio reconstructs the saved fields after the solver finishes, so completed snapshots use the same Results and FESTIM handoff as single-process runs. A complete written checkpoint can also be continued from the saved processor folders.

### Run on an SSH host or Slurm cluster

1. Save an authored custom project. In **Run → Remote runs**, choose **SSH** or **Slurm over SSH** and enter a configured SSH alias or `user@host`. Establish the host key and key-based login in your OpenSSH client first. The IDE backend needs the `ssh` executable and access to that configuration.
2. Enter the absolute **Remote OpenFOAM setup script** path if OpenFOAM is absent from the remote login environment. For Slurm, enter a **Slurm partition** if required and set the **Slurm time limit (minutes)**. **Save remote profile** remembers these settings on this IDE.
3. Select **Test connection** to check the remote setup, available solver and launcher commands, and the reported OpenFOAM version. The check needs no submission. After changing the host, launcher, setup script, solver, or process count, check the new selection again. You can submit an unchecked profile, or retest a profile with a reported failure after correcting it.
4. Select **Submit remote run**. Studio builds and checks the mesh using the local project runtime. The remote system needs a compatible OpenFOAM solver and its utilities. SSH launches directly on the selected Linux host. Slurm submits with `sbatch` and uses `srun` for parallel work. **MPI processes** sets the task count in either mode.
5. In **Remote attempt**, select a saved attempt and use **Refresh remote status** or **Follow progress**. Reopening the project restores the attempt list. Polling uses the original host and launcher. **Cancel remote job** stops a queued or running attempt.
6. After a job stops, choose **Written time to download** and select **Download selected time**. Studio downloads that field snapshot and available reports and logs. For an interrupted parallel job, it reconstructs the selected write on the remote host first. Open **Results** to inspect or continue locally from a complete checkpoint.

To download several writes, select them under **Batch downloads** or use **Select all remote**, **Select missing**, or a **Range from**/**Range to** pair with **Select range**. You can start a batch as soon as the remote job stops. Each exact write shows **Local**, **Remote**, **Queued**, **Downloading**, or **Failed**. **Local** means all required restart fields are present and complete. **Download selected times** transfers one write at a time and skips complete local writes. If a partial directory occupies the destination, move it aside before selecting **Retry failed**. **Stop downloads** lets the current transfer finish before it stops scheduling new times. The remote job keeps its recorded outcome.

Remote working files stay under `~/.cache/nuke-openfoam/` on the selected host. Downloads are verified against a SHA-256 manifest the remote worker generates per fetch, and a mismatch leaves the local destination untouched. The remote profile's **Transfer timeout (seconds)** bounds stage/fetch transfers (60–86,400 s, default 1800; the 10 s connection timeout is unchanged). **Clean up remote directory** removes the selected stopped attempt's remote working directory after confirmation; it refuses while a job is queued or running. Slurm status uses `squeue` and falls back to `sacct`. The remote setup script is evaluated by Bash. Interrupted parallel recovery uses `flock` and `reconstructPar`.

### Compare a heated case across meshes or time steps

Save a heated rectangular-block case with one inlet and one outlet. In **Sweeps**, use **Mesh refinement factor** with `1, 2, 3` to multiply the cell count on each axis, or choose **Time step** and supply values that divide the write interval. Choose a write interval that divides the end time. Save and run the sweep to compare pressure drop, mass-flux-weighted outlet temperature, and peak cell temperature at the sampled time. Export the comparison as CSV or JSON.

### Continue a stopped custom run

In **Results → Fields**, select the stopped attempt. **Find latest complete checkpoint** checks the locally written fields and offers the latest usable time. On a remote attempt it checks already downloaded writes. You can also pick a time and select **Continue from this time**. Enter a later end time, then use **Review continuation** to check the source write and proposed time change before selecting **Run continuation**. Studio creates a separate attempt from the original saved inputs.

## Open an existing OpenFOAM case

Choose **Open project or case** and select the OpenFOAM folder or `.foam` marker, or open the marker directly from the Explorer. Save the `.nuke-openfoam` reference and choose **Inspect case** to see the source logs and written fields in Results. The IDE reads the original output and writes derived viewer files beside the project under `<stem>.fields`.

**Patch time series** is available for custom cases, external cases, and the FFTF coolant region. Choose an inlet and outlet patch and select **Sample written times** for available pressure drop, outward volumetric flow, and temperature rise. Pressure and temperature use face-area averages. **Open CSV** opens the exported samples. Kinematic pressure stays in m²/s².

For a completed heated custom run, sampling adds the full-boundary mass inflow, outflow and imbalance, mass-weighted temperature rise, power input, outward sensible heat, and sensible heat inventory. The sampler uses the solver's face flux reports when present and adds signed mass and sensible heat for the selected patches and outlet backflow. It includes wall heat input when configured. With two written times, the CSV includes the storage rate and the residual from subtracting outward sensible heat and storage rate from total input power.

For an eligible single-region serial tetrahedral or hexahedral snapshot with `U`, `T`, and `nut`, **Send to FESTIM** prefills the selected time in the existing CFD import dialog. Open or create the target FESTIM project first. The FESTIM dialog controls mapping, preview, and Apply, and uses its configured Python environment. A saved attempt carries its ID, exact time folder, mesh checksum, and any OpenMC heating tally into the FESTIM project when applied.

## Build a case

On the empty-project landing page, select **Use template** for a default-named project or **New project** to compare a blank draft and the buildable templates and set a name. With a project open, use **New project** in the header. The picker groups buildable templates into **Guided**, **Reactor**, and **Fuel**, and previews their parameters.

![OpenFOAM Studio New Project picker with blank and template options](images/openfoam-new-project.png)

| Template           | Family  | Solver                            | Status    |
| ------------------ | ------- | --------------------------------- | --------- |
| `slab-1d-1g`       | Guided  | GeN-Foam `diffusionNeutronics`    | Buildable |
| `2d-fftf`          | Reactor | GeN-Foam diffusion + `onePhase`   | Buildable |
| `generic-pwr`      | Fuel    | OFFBEAT thermo-mechanics + burnup | Buildable |
| `3d-small-esfr`    | Reactor | GeN-Foam diffusion + `onePhase`   | Buildable |
| `msr`              | Reactor | GeN-Foam diffusion + `onePhase`   | Buildable |
| `htgr`             | Reactor | GeN-Foam diffusion + `onePhase`   | Buildable |
| `sfr`              | Reactor | GeN-Foam                          | Reference |
| `offbeat-fuel-pin` | Fuel    | OFFBEAT                           | Reference |
| `triso-benchmark`  | Fuel    | OFFBEAT                           | Reference |

Select a buildable card, enter the case name, and choose **Create Project**. The Case tab opens the new project's parameter form. The landing page's **Use template** creates the same unsaved project with its default name, `ffn-guided-slab`, `ffn-fftf`, `ffn-esfr`, `ffn-msfr`, `ffn-htgr`, or `ffn-pwr`. The landing page's **Reference templates** disclosure lists upstream tutorials, with each card explaining its build availability.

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

### 3D SmallESFR

`3d-small-esfr` is a fixed reduced SmallESFR sector with five named regions (`innerCore`, `outerCore`, `radialReflector`, `follower`, `upperReflector`), one-group diffusion using the tutorial reference cross sections, and sodium one-phase thermal hydraulics. The parameter surface is power (default 800 MW), inlet temperature (default 668 K), mass flow, steady/transient initialization, end time, time step, and MPI processes. It is not the full upstream 3D Gmsh assembly mesh: axial zones fold into the radial bands, control rods stay withdrawn, and there is no thermo-mechanical mesh expansion.

### Molten salt reactor

`msr` is a fixed reduced MSFR wedge sector with four named radial bands (`main_fd` core, `intermed`, `hx`, `pump`), six-group liquid-fuel diffusion with precursor drift using the tutorial reference cross sections, and Boussinesq molten-salt one-phase thermal hydraulics with a fixed-temperature heat exchanger. The parameter surface is power (default 20 MW), salt inlet and heat-exchanger temperatures (defaults 900 K), mass flow, steady/transient initialization, end time, time step, and MPI processes. It is not the closed tutorial loop: the loop zones become radial bands with through-flow, the pump momentum source is omitted (the pinned `Pump` wrapper cannot be constructed), perturbed cross-section states are omitted, and turbulence is laminar.

### HTGR pebble-bed core

`htgr` is a fixed reduced HTR-10 pebble-bed sector with two named radial bands (`core` pebble bed, `reflector` graphite side reflector), one-group diffusion, the steady-state pebble/TRISO power model using the tutorial radii, material coefficients, and 8335 TRISO particles per pebble, and helium one-phase thermal hydraulics. The parameter surface is power (default 10 MW), helium inlet temperature (default 523.15 K), mass flow (default 4.28 kg/s, a 450 K core rise at 10 MW), steady/transient initialization, end time, time step, and MPI processes. It is not the tutorial Gmsh pebble mesh: the Serpent pebble-wise power mapping, packing-fraction mapping, and defueling-chute upflow are omitted, the tutorial carries no neutronics cross sections so a representative one-group set stands in, helium is a constant-property fluid at the inlet state, and turbulence is laminar instead of porousKEpsilon. Results model metrics add the peak saved pebble-average fuel temperature.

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

Custom and guided cases also show **Run review** above the Run action. It names the reviewed solver, target, ranks, mesh, time and write settings, and groups findings under **Setup**, **Runtime**, **Mesh**, and **Solver**. A finding can open the exact Case field, log line, patch, or attempt-owned artifact. When a gate blocks the run, the review offers one next action that maps to the existing control. Cell and write estimates appear only when the retained build supports them; adaptive stepping and unknown geometry are labelled instead of guessed. Opening the review never saves, builds, or launches. [Run Review](run-review.md)

1. Select **Run case** in the Run tab or **Run** in the header.
2. The bridge snapshots the saved project, builds a separate case for the attempt, runs preprocessing, and launches the solver.
3. Live status streams phase, time, time step, the latest residuals, and k-eff and power when the solver reports them. The log tail is bounded and scrolls in a focusable panel.
4. Select **Cancel** to stop the running process group. The UI waits for the backend to confirm the stop.
5. **Run history** keeps the session's runs, including terminal k-eff, power, status, duration, and captured log. Selecting a row shows its log.

Transient dashboard outcomes — saved, opened, built, finished, failed, or cancelled — are reported as IDE notifications (info/error toasts), not as an inline message box in the dashboard. Notices inside docked sub-panels (run monitor, Results outline, mesh inspector, editable-copy and other sub-panels) stay panel-local.

If you reload the browser or close the dashboard, reopen the same saved project and select **Run** to reconnect to an active solver on the same IDE backend. The log replays the retained events. Use **Cancel** when you want to stop the solver. If the backend itself stops, inspect the saved attempt and its last complete checkpoint in Results. Older backends that lack streaming use the blocking run.

**Open run monitor** opens a dockable chart of the selected attempt's residuals and Courant number. Choose a saved attempt, switch between the proved iteration axis and solver time, overlay one compatible pinned attempt, and select a written sample to open the exact Visualizer frame. The chart marks gaps and incomplete log coverage instead of assuming the log ended. [Run monitor and outline](run-monitor.md)

A completed run writes its solver log (`log.GeN-Foam` or `log.offbeat`) and the configured outputs. GeN-Foam writes reactor state when the template saves that field. A missing solver log is a run failure.

## Results

The **Results** tab keeps one saved attempt and one project reference at the top, then switches among three views:

- **Overview** shows run outcomes, the attempt name and notes, status, solver, local or remote origin, write coverage in the solver's time units, summary metrics, residual bars, balance histories, artifacts, the Markdown report, the engineering report export, and the session run comparison. **Run outcomes** reports completion, convergence, conservation, and field availability independently; a missing criterion reads `unavailable` or `not evaluated`, never passed.
- **Fields** chooses the exact region, written time, and cell field. **Open in viewer** exports that one field; **Open run in Visualizer** starts playback at the same selection.
- **Sampling** saves point probes, line profiles, and cut planes. It also measures named boundary patches.

The header **Attempt** selector includes **Current case** plus every saved attempt. Expand **Find saved attempts** to search names, notes, or hosts and filter by outcome, solver, or origin. The current attempt stays selected if it falls outside the filter. **Rename** changes the display name only. **Pin as reference** stores one reference attempt in the project; the pinned attempt is the default for point comparison and model metrics. The **Overview** note editor stores optional notes on the attempt. Names and notes live in the attempt folder and never change its input snapshot, case, or solver record.

**Results outline** opens a dockable tree of attempts, regions, patches, writes, saved samples, and the saved comparison. Selecting a row changes the selection, not region visibility; the eye control owns visibility. **Open in Visualizer**, **Isolate patch**, and the sample and comparison actions are keyboard reachable, and closing an adjacent view returns focus to the selected row.

Use the attempt actions to open the input snapshot, reveal the run case, or open the solver log. **Compare inputs with reference** shows changes to the saved solver, mesh, boundary, and run settings against the pinned attempt. A missing reference is reported and falls back to another compatible attempt.

**Fields** lists the regions, written times, and cell fields present in a completed FFTF or generic PWR run or a stopped custom attempt. Choose a **Region**, **Time**, and **Field**, then select **Open in viewer** for one field or **Open run in Visualizer** for playback. Playback starts at exactly that written time, field, and region; the viewer's own controls stay independent afterwards. The picker shows each field's units. FFTF times are in seconds and OFFBEAT rod times are in hours. **Refresh fields** rechecks the saved files after a missing or changed field. A remote attempt with no downloaded writes keeps **Fields** available and links to **Run** for the missing checkpoints.

| Case                  | Region                      | Cell fields                                             |
| --------------------- | --------------------------- | ------------------------------------------------------- |
| 2D FFTF               | Coolant (`fluidRegion`)     | Coolant temperature `T` (K), coolant velocity `U` (m/s) |
| 2D FFTF               | Neutronics (`neutroRegion`) | Local power density `powerDensity` (W/m³)               |
| Generic PWR (OFFBEAT) | Fuel rod                    | Temperature `T` (K), displacement `D` (m)               |

![OpenFOAM Studio Results with the saved FFTF field picker](images/openfoam-fields.png)

The picker shows up to the newest 200 written times after initialization. PyVista in the selected Python environment reads serial and decomposed cases. The export preserves the volume cells and selected array in an ASCII VTK file under the saved attempt's `fields/` folder. The native viewer renders the exterior from that volume. Field errors leave the run summary, log, and other field choices available.

### Play saved fields in Nuke Visualizer

Select **Open run in Visualizer** to open the saved attempt at the Region, Time, and Field selected in **Fields**. When you open it from a source without an explicit selection, it starts at the latest written time with temperature when available. Use the **Time step** slider or **Play** to move through actual outputs. Region checkboxes control which meshes are shown. Choose **Run field** to change quantities, and use **Viewer Settings** to choose a vector component. The view identifies the rendered time, field, units, and regions. A region with no compatible data at that time is listed as unavailable.

Enable **Fixed color range** to hold the current color scale while stepping. Adjust the endpoints under **Viewer Settings → Range**. Camera and clip settings persist across steps. For the fluid–solid case, enable both regions, choose temperature, and use the clip control in the viewer's bottom bar to cut through the shared interface. See the [Nuke Visualizer guide](../../../nuke-visualizer/docs/user/base-visualizer.md#openfoam-run-playback).

A remote attempt shows the writes downloaded to this workspace. Use **Refresh fields** in Results and reopen the run viewer to include newly downloaded times. Playback reads the saved data in the project's Python environment with PyVista and VTK. The individual **Open in viewer** action is also available for a single field or an external case.

### Compare saved fields in Nuke Visualizer

In **Results → Fields**, select **Compare with saved attempt** and choose a second saved attempt from the same project. The pinned reference is offered first. Both panes start at the latest common written time when one is available. Otherwise, each starts at its own latest write. Scrub each pane independently or use **Match written time** when the other pane's time exists in this attempt. Each pane labels its actual written time and visible regions.

The pane cameras share their viewing direction. **Viewer Settings → Comparison** controls camera linking and the shared color range. To share a range, select the same field and vector component on both sides. For remote attempts, download the desired writes before opening the comparison.

The comparison reports whether the displayed regions share an unambiguous written time, field, and verified mesh and cell order. For vectors, change **Magnitude** to the same **X**, **Y**, or **Z** in each pane's header. Select **Show difference** to subtract the reference's saved cell values from the current attempt at solver precision. The current pane uses a zero-centered diverging scale. Select **Hide difference** to restore the original field view. [Nuke Visualizer comparison controls](../../../nuke-visualizer/docs/user/base-visualizer.md#openfoam-run-playback)

Once both panes display the fields you want, return to **Results → Saved attempt** and select **Save comparison view**. The project keeps one comparison with both attempts, their exact writes and visible regions, and each pane's quantity, component, camera, clip planes, and color range. Select **Reopen saved comparison** to restore it after reopening the project. Hide a field difference before saving the ordinary panes.

![Linked FFTF comparison showing a zero-centered current-minus-reference temperature field](images/openfoam-field-difference.png)

### Sample point probes, lines, and cut planes

Select an attempt, then open **Results → Sampling → Point probes, lines, and cut planes**. Choose a type, name, region, field, and coordinate units. Use the saved mesh's coordinate system. For a fluid–solid interface, choose the side you want to read. Select **Save sample** to reuse the definition after reopening the project or switching attempts.

**Pick point on mesh** or **Pick plane on mesh** opens the saved field in Nuke Visualizer with placement armed in the selected region. When the selected frame is ready, click the visible surface. A plane pick sets the origin and snaps the normal to the nearest axis. **Offset along normal** moves the plane along that axis and reports the adjusted origin to Sampling. Choose **New sample** to create a separate definition, or select a saved sample to reposition it. Review the draft in Sampling, then select **Save sample** or **Discard placement**. Changing coordinate units converts the entered coordinates. **Normal preset** sets an axis-aligned cut plane.

- **Point probe** reads the cell containing the point. Use **Preview point in Visualizer** to see the marker against the selected region's bounds. **Sample point history** charts the available writes and marks outside points and missing fields in **Written time values**. **Open point CSV** opens the measurements with their sample location and source attempt. Choose **Compare point with** to use the same location, region, and field in another saved attempt. **Point differences** shows current minus reference at exact common writes.
- **Line profile** samples evenly spaced **Line stations** between **Start** and **End** at one exact written time. **Sample line profile** charts distance in metres and marks outside or missing stations as gaps. **Compare line with** overlays another attempt at the same write. **Open line CSV** records the station distances, positions, statuses, and values with the attempt, region, exact time, field, units, and method.
- **Cut plane** uses an origin and a nonzero normal. Select a **Preview written time**, then choose **Open plane in Visualizer** to inspect the cross-section and step through compatible writes. **Export plane CSV** prepares one row per cut triangle and reports the intersection area, area-weighted mean, and signed volumetric flow when the region supplies a compatible cell velocity. Sampling displays a finding beside the measurement if the cut has no usable integral.
- **Named patch measurement** measures the selected patch at the current written time. It reports the area, area-weighted mean, and outward-signed flow, with the flow unit and the method used to obtain it.

Select **Measure plane history** or **Measure patch history** to chart area, area-weighted mean, or signed flow over the available writes. **Surface values by write** lists gaps and their findings. **Open history CSV** includes the attempt, surface, exact writes, units, flow method, and sign convention. A plane's positive flow follows its normal. A patch's positive flow points outward.

Sampling reads the newest 200 written times available in the saved case with PyVista and VTK. For remote attempts, download the desired writes first. Time labels stay in seconds for custom and FFTF cases and hours for OFFBEAT. CSV coordinates are in metres. Sampling uses the values written in the mesh cells, with no spatial or time interpolation.

### Compare model metrics

The model metrics section samples the latest written time shared by all processors in each completed run. **Reference run** defaults to the pinned project reference when it is compatible; choose another saved attempt for the same template instead. The table identifies each sampling time and calculates the selected run minus the reference. **Refresh metrics** rereads the saved output.

- **FFTF coolant and power** shows inlet and outlet temperatures as face-area-weighted averages of the saved `fluidRegion/T` boundary values, plus the outlet-minus-inlet temperature rise. **Full-core power input** is the project setting in watts. **Wedge target power** scales that setting by the saved wedge angle. **Wedge fuel-pin power** is the solver’s final reported fuel-pin power for that write.
- **OFFBEAT rod metrics** shows the highest cell temperature in the `fuel` cell zone (K) and the maximum displacement-vector magnitude over the fuel and cladding cells (mm).

![OpenFOAM Studio comparison of two saved FFTF runs](images/openfoam-model-metrics.png)

![OpenFOAM Studio Results tab with real k-eff, power, residual bars, artifacts, and the report and comparison cards](images/openfoam-results.png)

## Ask NukeAI

When NukeAI is part of the build, the header shows **Ask AI about this case** to the right of the project actions. The menu resolves against the visible dashboard and offers case, run, review, study, parameter, and project actions. Review finding, run, view, and study actions appear once the matching evidence is captured; the contextual **Explain with AI** action stays beside the selected mesh or thermal row. See [NukeAI](nukeai.md) for the current action list.

![OpenFOAM Studio Ask AI menu with the resolved case and evidence actions](images/openfoam-nukeai.png)

Summarize, validate, environment, and run inspection are read-only. Template-parameter edits use preview → confirm → apply: the preview shows a before/after diff, apply changes only the active unsaved project after explicit confirmation, marks it dirty, and can be undone once in the session. Create starts an unsaved project from a buildable template and never builds or runs it. No action authors raw dictionaries, runs shell commands, controls a solver process, or runs OpenMC transport.

**Nuke Tools → OpenFOAM Studio → NukeAI** has the same Validate, Explain Run, and Diagnose Run requests. On a saved attempt, **Diagnose this attempt** uses that attempt’s evidence. In Sampling, **Explain this measurement** uses the displayed result. See [NukeAI](nukeai.md) for the full action list, the preview/undo contract, and the boundary.

## Sweeps

The guided slab supports **Slab height**, **Fuel fraction**, and **End time**. Build the 2D FFTF case once to initialize its mesh and material regions, then sweep **Coolant inlet temperature** (K) or **Primary mass flow** (kg/s).

1. Save the base project. In **Sweeps**, pick a parameter and enter up to five unique comma-separated values.
2. Select **Plan sweep** to check the values, then **Save sweep** to freeze the project inputs and preserve the plan.
3. Select **Run sweep** when the environment is ready. Variants build and run in order. The dashboard stops on a failed or cancelled attempt and keeps every completed result.
4. After reopening the project, select the saved plan from **Sweep**. Use **Resume sweep** for queued work or **Retry variant** to start a fresh attempt for a failed, cancelled, or interrupted variant. A variant already running can finish while the IDE is closed if its backend stays running.
5. Open any **Attempt** from **Sweep comparison** to inspect that saved run in Results. **Export CSV** and **Export JSON** save and open the comparison, including statuses, units, and relative run links.

![OpenFOAM Studio Sweeps tab with a saved three-variant plan](images/openfoam-sweeps.png)

Deltas use the first successful variant with a reported k-eff. A saved sweep keeps its original inputs when you edit the project later. Move the project together with its `<stem>.runs` folder to retain both the plan and its attempts.

### Verification studies

For a heated or fluid–solid block case, save a **Mesh refinement factor** or **Time step** sweep and run the variants. Mesh refinement also refines the solid cover of a fluid–solid case. In **Verification study**, choose **Pressure drop**, **Interface heat on the fluid side** on a fluid–solid sweep, or **Saved point probe**. Save a point in **Results → Sampling** before selecting it for a study.

Use **Add measurement** to include up to five different quantities or saved probes at the same exact **Written time (s)**. An optional **Absolute tolerance** gives the maximum allowed difference from the finest measured mesh or smallest measured time step, in that quantity's units. For a vector probe, every component must meet the tolerance.

Select **Save verification**, then **Measure variants**. Each table reports the reference, values, differences, tolerance results, and gaps. **Inspect variant in Visualizer** opens the measured attempt at that write. Pressure drop opens pressure, interface heat opens fluid-side temperature, and a probe opens its recorded field and region. **Export verification report** writes the measurements, methods, exact time, units, tolerance results, and paths to the frozen inputs.

For a spatial **Mesh refinement factor** sweep with three realized refinements, **Mesh convergence (GCI)** adds an optional three-grid Richardson analysis at the same exact write. It reports the realized sizes, refinement ratios, measured values, observed order, extrapolated value, fine-grid uncertainty with the 1.25 safety factor, and the asymptotic-range check. The existing absolute-tolerance verification stays independent. Missing sizes, mismatched writes or units, a varying time step, or an anisotropic/regional family return a bounded reason instead of a number. [Benchmarks and reports](benchmarks.md)

### Channel benchmark

For a saved rectangular `icoFoam` channel, **Results → Benchmark** compares a written profile, section flow, and kinematic pressure gradient with the analytic plane Poiseuille solution. Choose **Evaluate benchmark** on a saved local attempt; the card reports the reference method, assumptions, limitations, exact write, units, measured-versus-reference rows, and errors. The definition is analytic evidence, not a solver regression pass, and a mismatched geometry or missing field returns an unavailable result.

### Engineering report

In **Results**, select a saved attempt and choose **Export engineering report**. One export writes `engineering-report.html` and `engineering-report.json` beside the attempt. The HTML is self-contained and offline-legible with inline styles and SVG; it records the case summary, runtime, mesh checks, outcomes, available benchmark or GCI evidence, methods, exact writes, and named gaps. Project names, comments, and log excerpts are escaped, and absolute operator paths are excluded. Re-exporting replaces the pair; reopening the report does not require the original project. [Benchmarks and reports](benchmarks.md)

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
