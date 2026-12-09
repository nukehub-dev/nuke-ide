# Coverage and Limitations

OpenFOAM Studio is a constrained nuclear case workbench around foamForNuclear. It is not a general OpenFOAM editor.

## Supported line

| Component      | Supported version | Notes                                                 |
| -------------- | ----------------- | ----------------------------------------------------- |
| foamForNuclear | `v2512`           | Python API at `pythonapi/foamForNuclear`.             |
| OpenMC         | `0.15` or newer   | Optional; only the statepoint handoff reads it.       |
| OpenFOAM       | ESI `v2606`       | `WM_PROJECT_VERSION=v2606`; other lines are rejected. |
| GeN-Foam       | built from FFN    | Must be on `PATH` as `GeN-Foam`.                      |
| OFFBEAT        | built from FFN    | Must be on `PATH` as `offbeat`.                       |
| foamlib        | FFN dependency    | Reported by the environment probe.                    |
| MPI            | optional          | Parallel runs require `mpirun` and `decomposePar`.    |

## Covered workflow

- Empty-project landing page: a **No OpenFOAM project** onboarding card with Browse templates, Open project, and Create with AI, followed by the Starter templates gallery and the reference library. The five-tab workbench appears only after a project is created or opened. A dirty-project template switch uses the IDE confirmation dialog.
- First-run guidance: a session-dismissible **Quick start guide** above the Case environment checklist and active project form offers **Review environment**, **Save project**, and **Build and run**. The header **New project** action opens the template picker. The landing page offers **Use template** on each buildable card and **Create with AI** when NukeAI is available.
- Run guidance: a single **Next step** card leads the Run tab with **Environment missing**, **Build first**, **Ready to run**, or **Running** and one contextual action; the readiness checklist stays below it.
- Results guidance: the empty state names the exact next action, a **Report** card names the Markdown contents and the `<stem>-results.md` path beside the project, and **Compare runs** compares the latest two session runs after the second run exists.
- **Compare with saved attempt** displays two saved attempts from one project with linked cameras, compatible color scales, and independent time and region selection. **Show difference** renders current minus reference with a zero-centered scale when both panes share one write, region set, quantity, and verified cell order. Remote attempts use locally downloaded writes.
- **Results** keeps one project reference and switches among **Overview**, **Fields**, and **Sampling** over the same attempt, region, written time, and field selection. Attempt names and notes are editable display metadata; the reference ID is stored in the project.
- **Pick point on mesh** and **Pick plane on mesh** place a sample from the visible field in Nuke Visualizer, then return it to Sampling as an unsaved draft. A plane pick snaps its normal to an axis and keeps coordinate units editable.
- Readiness rows link to the affected project Python, OpenFOAM source script, or remote profile and offer a scoped recheck. They never submit a run or create an attempt.
- NukeAI inspection and authoring: the header **Ask AI about this case** menu resolves six structured actions (summarize, validate, explain the last run, diagnose the last run, edit template parameters, create a project) against the visible dashboard. Read actions never write; template-parameter edits preview a before/after diff, apply only on explicit confirmation, and keep a one-shot session undo; project creation starts unsaved with no build or run. Nuke Tools mirrors Validate, Explain, and Diagnose. The controls are absent when NukeAI is not part of the build.
- Project lifecycle: open, save, save as, new, recent paths, unsaved marker, validation, and `.nuke-openfoam` open handling.
- Environment checklist for foamForNuclear, foamlib, ESI OpenFOAM, the active template's GeN-Foam or OFFBEAT executable, MPI, and OpenMC.
- Blank custom projects save and reopen before choosing a solver. Structured authoring covers serial laminar incompressible `icoFoam`, rectangular blocks, and first-order Gmsh meshes with named patch assignments.
- Custom builds check the mesh and can open it in the native viewer. Named Gmsh patches can be picked and assigned before Build. The boundary preview also identifies both sides of generated fluid–solid interfaces. The runtime probe reports the chosen mesher, `checkMesh`, and the selected solver. Built meshes expose per-cell quality fields. Custom runs support local MPI and field reconstruction.
- Existing case folders and `.foam` markers open as read-only references. Supported scalar/vector volume fields, patch history, and logs are available from Results. A compatible serial single-region snapshot can prefill the FESTIM import.
- Buildable templates: guided `slab-1d-1g`, reduced 2D `2d-fftf`, and OFFBEAT `generic-pwr`, each with a fixed descriptor-driven parameter surface and a one-click **Use template** card on the landing page that creates an unsaved default-named project.
- Reference-only templates: `3d-small-esfr`, `msr`, `htgr`, `sfr`, `offbeat-fuel-pin`, and `triso-benchmark`.
- Guided case build through the FFN API: structured block mesh, one nuclear-data zone, flux field with boundary conditions, `diffusionNeutronics`, steady-state ddts, and `GeN-Foam` time controls.
- 2D FFTF build: fixed five-region wedge mesh, one-group diffusion, sodium one-phase thermal hydraulics, steady or transient initialization.
- Generic PWR build: fixed 2D r-z fuel rod, UO2/MOX and Zircaloy/SiC cards, ramp/constant power history, Lassmann/FBR burnup, and SCIANTIX fission-gas release.
- Run from `.nuke-openfoam`: rebuild, export, preprocessing, solve, streamed status/log/residuals, cancellation, and artifact collection.
- Results: GeN-Foam k-eff and power, OFFBEAT fission gas released when reported, residuals, session history, comparison, and artifact opening. The Markdown report `<project>-results.md` records the solver metrics, residuals, and artifacts beside the project file.
- Saved runs retain the input snapshot, case, solver log, and summary for each individual attempt. Completed FFTF and OFFBEAT runs expose supported cell fields by region and written time. Exports keep scalar or vector arrays and volume cells for the native viewer. **Open run in Visualizer** starts playback at the selected write, field, and region for saved custom, FFTF, and OFFBEAT attempts, with regional visibility, clipping, and a fixed color range.
- **Point probes, lines, and cut planes** keeps named sampling definitions in the project. Chart points and line profiles, compare exact common writes, preview placements and planes in Nuke Visualizer, or export CSVs from saved local and downloaded writes.
- Cut planes report intersection area, area-weighted means, and signed volumetric flow from the written cell velocity. Named patch measurements report area, means, and outward flow with the solver-flux or velocity-estimate source labelled.
- Model metrics compare saved FFTF coolant and wedge power values or OFFBEAT fuel temperature and rod displacement at each run’s latest complete write.
- Saved sweeps compare up to five values for guided-slab inputs, FFTF coolant conditions, or heated-block mesh refinements and time steps. Completed attempts remain available in Results. Retry a failed or interrupted variant and export the comparison as CSV or JSON.
- OpenMC to FFN nuclear-data handoff: auto-detect cells, materials, or universes from model XML, map them onto FFN zones, preview removal/nu-fission/diffusion ranges, then apply to a patched `.nuke-openfoam` copy with provenance. The apply never overwrites the original and never runs OpenFOAM.
- OpenMC Studio **Send to OpenFOAM Studio** seam from a completed run's statepoint.
- Project validation: solver and template identity, positive mesh/run values, matching group-vector lengths, unique patch names, supported boundary classes, and non-empty provenance paths when present.

## Template scope

- `2d-fftf` is a **fixed reduced 2D wedge core**, not the full FFTF LOFWOS loop model. Its representative one-group cross sections can be replaced through the OpenMC handoff.
- `generic-pwr` is a **fixed 2D r-z rod**. Its default 35,000-hour history is a full fuel-life case; use a short end time for a smoke run.
- The remaining reactor and fuel cards are catalog references only and cannot be built.
- Custom geometry is authored as a rectangular block or attached as a Gmsh mesh. Template geometry follows the selected template.

## Explicit limitations

- The OpenMC handoff requires the statepoint's foamForNuclear multi-group tallies and matching energy and delayed group vectors. It does not run OpenMC transport; it only reads an existing statepoint.
- OFFBEAT and GeN-Foam runtime behavior is only covered where the selected environment provides the built executables.
- No Docker image with FFN or ESI OpenFOAM; the supported path is a local source install.
- Structured custom builds target `icoFoam`, `buoyantPimpleFoam`, and `chtMultiRegionFoam`. Heated cases use constant fluid properties, k–ω SST, zero gravity, and configurable wall heat or inlet-temperature ramps.
- Conjugate authoring covers one fluid and one conformal isotropic solid with a fixed exterior temperature. Rectangular channels support local MPI. Named CAD and Gmsh tetrahedral meshes run in serial. Both support uniform fluid heating, regional results, and heat balance across the shared interface.
- Remote runs cover newly generated custom cases and one configured SSH host or Slurm cluster per submission. Checkpoint downloads require a stopped job and a complete written time. Continue a downloaded checkpoint locally from Results.
- Spatial heating accepts fixed-source OpenMC `heating` or `heating-local` on a regular 3D mesh matching the rectangular CFD block or overlapping a first-order tetrahedral CFD mesh. The tetrahedral preview reports unmapped watts. Results uses native solver reports when available.
- Continuation uses a complete written time from a stopped custom attempt. Runtime selections for saved projects live in local IDE settings.
- Sweep variants run sequentially. After reopening the project, let any running variant finish and select **Resume sweep** or **Retry variant** to continue.
- The Run tab's live-history table is session-scoped. Results and Sweeps read durable attempts from `<stem>.runs/`.
- NukeAI has no run control and no raw authoring: it cannot start, cancel, or reconfigure a solver, edit dictionaries or case files, run shell commands, pass arbitrary solver input, or run OpenMC transport. The guided slab keeps its guided form; AI parameter edits cover the descriptor-driven templates.
- The FFN Python API is beta. The bridge validates calls against the guided, FFTF, and generic PWR builders.

## Readiness rules

- Custom cases report separate requirements for **Build mesh**, **Run locally**, **Run remotely**, and **View results**. **Test connection** is an explicit read-only check of the proposed remote runtime. Results reads local written fields through the project's Python environment.

- **Environment ready** checks foamForNuclear, foamlib, ESI OpenFOAM `v2606`, `WM_PROJECT_DIR`, `blockMesh`, and the selected solver on `PATH`.
- **Build case**: requires foamForNuclear and a workspace. It does not require OpenFOAM, GeN-Foam, or MPI because it only exports the case.
- **Run case** requires a ready environment and a validated project. Multi-process runs also require `mpirun` and `decomposePar`.
- **Summarize results**: reads the case directory and log; it never launches the solver.
- **Run sweep**: requires a planned guided sweep, a ready environment, a valid guided form, and a workspace output directory.
- **OpenMC handoff**: requires foamForNuclear in the selected environment, a validated project, a readable statepoint, and a model XML matching that statepoint.
- **Run next step**: derives from live state only — an active run leads with Cancel, a missing or incomplete environment leads with Review environment, an unbuilt template leads with Go to Case, and a ready case leads with Run case.

## License boundary

The extension itself is BSD-2-Clause. foamForNuclear, GeN-Foam, OFFBEAT, and OpenFOAM are GPL-3.0. A distributed image that bundles them must carry the corresponding source, notices, and license text; the local source install documented in [Getting Started](getting-started.md) keeps that obligation with the user.
